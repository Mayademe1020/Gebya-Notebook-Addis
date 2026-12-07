// One-time, idempotent DB schema bootstrap.
//
// The committed Drizzle migrations (lib/db/drizzle + lib/db/migrations) were
// never applied to the live production database, so tables were missing and
// sign-in/sync 500'd. We apply them here at request time, where DATABASE_URL
// and network are available (Vercel build-time push is unreliable because the
// env var is not present during the build).
//
// Two layers:
//   * BOOTSTRAP_FILES  - the migration SQL, made idempotent (CREATE TABLE IF
//     NOT EXISTS). Creates tables that don't exist yet.
//   * BOOTSTRAP_ALTERS - one ADD COLUMN IF NOT EXISTS per declared column.
//     Converges an existing-but-incomplete table (e.g. a table that was
//     already present but missing columns a later migration should have added,
//     which is exactly what broke sign-in: the users table existed without
//     the telegram_link_token column).
//
// NOTE: drizzle db.execute funnels through client.query(text, params). When a
// params array is supplied (even empty) node-postgres uses the extended
// protocol, which rejects multiple statements. So we run ONE statement per
// db.execute call. Failures are logged and swallowed so the API stays up.
//
// Schema convergence check: we verify the notification_preferences table has
// a known column before running ALTERs. If it does, the schema is already
// converged and we skip all ~400 ALTER statements, cutting cold-start latency
// by several seconds.
import { db } from "@workspace/db";
import { BOOTSTRAP_FILES, BOOTSTRAP_ALTERS } from "./bootstrap";
import { sql } from "drizzle-orm";

let pending: Promise<void> | null = null;

let schemaConverged = false;

// ---------------------------------------------------------------------------
// Gate B (Ruling B): purge legacy Armenian structured-code fields.
// Written by historical client versions; read by NOTHING (queries, UI, sync
// merge — see the Gate B readers report in R2-PLAN). Owner target: NULL.
// Idempotent: batched via primary-key subquery (UPDATE ... LIMIT is not valid
// Postgres), loops until 0 affected; the logged row count IS the count.
// ---------------------------------------------------------------------------
// Legacy codes built from codepoints (kept out of literals for consistency
// with the gebya-side matcher). They represent, byte-exactly:
//   LEGACY_CATEGORY_CODE = '2 ' + '\u0555\u054F\u0551\u0546'  (Armenian capitals)
//   LEGACY_LABEL_CODE    = '\u0533.\u0546'
// DO NOT "simplify" these into literals or constants-elsewhere: they must
// match the exact bytes persisted by historical writers or the purge
// silently matches nothing. See the Gate B readers report in R2-PLAN.md.
const LEGACY_CATEGORY_CODE = "2 " + String.fromCharCode(0x0555, 0x054f, 0x0551, 0x0546);
const LEGACY_LABEL_CODE = String.fromCharCode(0x0533, 0x2e, 0x0546);
const PURGE_BATCH_SIZE = 1000;
const PURGE_MAX_BATCHES = 10_000; // safety net; unreachable in practice

async function purgeLegacyTransactionCodes(client: NonNullable<typeof db>): Promise<number> {
  let total = 0;
  for (let batch = 0; batch < PURGE_MAX_BATCHES; batch++) {
    const res: any = await client.execute(sql`
      UPDATE "customer_transactions" SET "categoryCode" = NULL, "labelCode" = NULL
      WHERE "id" IN (
        SELECT "id" FROM "customer_transactions"
        WHERE "categoryCode" = ${LEGACY_CATEGORY_CODE} OR "labelCode" = ${LEGACY_LABEL_CODE}
        LIMIT ${PURGE_BATCH_SIZE} FOR UPDATE SKIP LOCKED
      )`);
    const n = Number(res?.rowCount ?? 0);
    if (n === 0) break;
    total += n;
    console.log(`[migrate] legacy codes: customer_transactions batch ${batch + 1}: ${n} row(s) cleared`);
  }
  for (let batch = 0; batch < PURGE_MAX_BATCHES; batch++) {
    const res: any = await client.execute(sql`
      UPDATE "transactions" SET "labelCode" = NULL
      WHERE "id" IN (
        SELECT "id" FROM "transactions"
        WHERE "labelCode" = ${LEGACY_LABEL_CODE}
        LIMIT ${PURGE_BATCH_SIZE} FOR UPDATE SKIP LOCKED
      )`);
    const n = Number(res?.rowCount ?? 0);
    if (n === 0) break;
    total += n;
    console.log(`[migrate] legacy codes: transactions batch ${batch + 1}: ${n} row(s) cleared`);
  }
  return total;
}

// Money correctness (M1): the amount columns were `real` (float4) and are now
// `numeric(12,2)` (exact decimal). This runs on every cold boot, independent of
// the BOOTSTRAP_ALTERS convergence gate (which an already-converged database
// skips), and is a no-op once the columns are numeric. Each DO block checks
// information_schema and only then ALTERs, so re-runs are safe.
//
// `USING round(col::numeric, 2)` re-reads the float4 value as its exact decimal
// expansion and rounds to the nearest cent — no cents are lost, and a value
// that was already a whole cent is unchanged.
const MONEY_COLUMNS: { table: string; column: string }[] = [
  { table: "transactions", column: "amount" },
  { table: "transactions", column: "cost_price" },
  { table: "transactions", column: "profit" },
  { table: "transactions", column: "paid_amount" },
  { table: "transactions", column: "remaining_amount" },
  { table: "customer_transactions", column: "amount" },
  { table: "supplier_transactions", column: "amount" },
  { table: "catalog_entries", column: "default_price" },
  { table: "catalog_entries", column: "default_cost" },
];

function moneyColumnAlterSql(table: string, column: string): string {
  return (
    `DO $$\n` +
    `BEGIN\n` +
    `  IF EXISTS (\n` +
    `    SELECT 1 FROM information_schema.columns\n` +
    `    WHERE table_name = '${table}' AND column_name = '${column}' AND data_type = 'real'\n` +
    `  ) THEN\n` +
    `    ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE numeric(12,2) USING round("${column}"::numeric, 2);\n` +
    `  END IF;\n` +
    `END $$`
  );
}

async function ensureMoneyExactColumns(client: NonNullable<typeof db>): Promise<number> {
  let checked = 0;
  for (const { table, column } of MONEY_COLUMNS) {
    try {
      await client.execute(sql.raw(moneyColumnAlterSql(table, column)));
      checked++;
    } catch (e) {
      console.error(`[migrate] money column ${table}.${column} failed:`, e instanceof Error ? e.message : String(e));
    }
  }
  return checked;
}

async function checkSchemaConverged(): Promise<boolean> {
  try {
    if (!db) return false;
    const res: any = await db.execute(
      sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'notification_preferences' AND column_name = 'quiet_hours_start'`,
    );
    return (res?.rows ?? []).length > 0;
  } catch {
    return false;
  }
}

function splitSqlStatements(source: string): string[] {
  const dollarSegments: string[] = [];
  let s = source.replace(/\$\$([\s\S]*?)\$\$/g, (m) => {
    dollarSegments.push(m);
    return " D" + (dollarSegments.length - 1) + " ";
  });
  s = s
    .split("\n")
    .map((line) => line.replace(/(^|\s)--.*$/g, "$1"))
    .join("\n");
  return s
    .split(";")
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
    .map((stmt) => stmt.replace(/ D(\d+) /g, (_match, i) => dollarSegments[Number(i)]));
}

async function runStatement(
  client: NonNullable<typeof db>,
  stmt: string,
  ok: { n: number },
  fail: { n: number },
  label: string,
): Promise<void> {
  try {
    await client.execute(sql.raw(stmt.replace(/;\s*$/, "")));
    ok.n++;
  } catch (e) {
    fail.n++;
    console.error("[migrate] " + label + " failed:", e instanceof Error ? e.message : String(e));
  }
}

export function ensureSchema(): Promise<void> {
  if (pending) return pending;
  pending = (async () => {
    if (!db) {
      console.warn("[migrate] db not configured; skipping ensureSchema");
      return;
    }
    try {
      const ok = { n: 0 };
      const fail = { n: 0 };

      // Schema convergence check: skip ~400 ALTERs if already converged
      if (!schemaConverged) {
        schemaConverged = await checkSchemaConverged();
      }
      if (!schemaConverged) {
        // Column convergence: always run (idempotent, cheap once applied). This
        // guarantees every column the app expects exists, even if a prior
        // bootstrap left a table incomplete.
        for (const stmt of BOOTSTRAP_ALTERS) {
          await runStatement(db, stmt, ok, fail, "alter");
        }
        schemaConverged = true;
      }

      // Full table creation, only when the core table is missing.
      let needsBootstrap = false;
      try {
        await db.execute(sql`SELECT 1 FROM "users" LIMIT 1`);
      } catch {
        needsBootstrap = true;
      }

      if (needsBootstrap) {
        for (const fileSql of BOOTSTRAP_FILES) {
          for (const stmt of splitSqlStatements(fileSql)) {
            await runStatement(db, stmt, ok, fail, "bootstrap statement");
          }
        }
      }

      // Gate B (Ruling B): one-time data migration. Runs on every cold boot
      // but is a no-op (one zero-row batch) once clean; the logged total is
      // the authoritative count.
      const purged = await purgeLegacyTransactionCodes(db);
      if (purged > 0) {
        console.log("[migrate] legacy transaction codes cleared: " + purged + " row(s) total");
      }

      // Money exactness (M1): converge real -> numeric(12,2) on every boot.
      const moneyCols = await ensureMoneyExactColumns(db);
      if (moneyCols > 0) {
        console.log("[migrate] money columns checked for numeric(12,2): " + moneyCols);
      }

      console.log("[migrate] schema ensure complete: " + ok.n + " ok, " + fail.n + " failed" + (schemaConverged ? " (skipped ALTERs)" : ""));
    } catch (e) {
      console.error("[migrate] ensureSchema failed:", e instanceof Error ? e.message : String(e));
    }
  })();
  return pending;
}
