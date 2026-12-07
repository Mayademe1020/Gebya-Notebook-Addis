// Money correctness (M1).
//
// Money is stored as PostgreSQL numeric(12,2) — exact decimal, 2 fractional
// digits — instead of float4 (`real`), which only carries ~7 significant digits
// and drifts at the cent level once amounts are summed or allocated. The client
// still sends and receives JSON numbers; drizzle's numeric({ mode: "number" })
// column maps the pg string <-> JS number at the driver boundary, so the sync
// payload shape is unchanged and an old client cannot corrupt data.
//
// This module is the single server-side write boundary for money: it rounds
// each amount to 2 decimals exactly once and rejects (400) anything that is
// non-finite, out of the sane range, or negative where the domain forbids it.
// It never silently clamps — a bad row fails the whole push so the client sees
// the error and can fix the source, rather than the server guessing.

/** Fractional digits every money column keeps. */
export const MONEY_SCALE = 2;

/**
 * Sane absolute upper bound for a single amount (1,000,000,000 ETB). The
 * column is numeric(12,2) — 10 integer digits, max 9,999,999,999.99 — so this
 * is well inside the column and far above any real notebook transaction. It
 * exists to reject absurd / runaway values (e.g. a client bug multiplying by
 * 1e6) before they reach storage.
 */
export const MONEY_MAX_ABS = 1_000_000_000;

/** Settlement columns are integer minor units (cents), not 2-dp decimals. */
export const SETTLEMENT_INT_MAX_ABS = 1_000_000_000_000;

type FieldKind = "money" | "integer";

export interface MoneyFieldSpec {
  field: string;
  kind: FieldKind;
  /** Reject values < 0. Set where the domain requires a non-negative amount. */
  nonNegative?: boolean;
}

// Per-table money columns validated on the /sync/push write path. Field names
// are the mapped (camelCase) keys the mappers in syncHelpers produce, which is
// what pushTable hands to drizzle.
export const MONEY_FIELDS_BY_TABLE: Record<string, MoneyFieldSpec[]> = {
  transactions: [
    { field: "amount", kind: "money" },
    { field: "costPrice", kind: "money", nonNegative: true },
    { field: "profit", kind: "money" },
    { field: "paidAmount", kind: "money", nonNegative: true },
    { field: "remainingAmount", kind: "money", nonNegative: true },
  ],
  customer_transactions: [{ field: "amount", kind: "money", nonNegative: true }],
  supplier_transactions: [{ field: "amount", kind: "money", nonNegative: true }],
  catalog_entries: [
    { field: "defaultPrice", kind: "money", nonNegative: true },
    { field: "defaultCost", kind: "money", nonNegative: true },
  ],
  settlements: [
    { field: "expectedCash", kind: "integer", nonNegative: true },
    { field: "actualCash", kind: "integer", nonNegative: true },
    { field: "cashVariance", kind: "integer" },
    { field: "expectedTransfer", kind: "integer", nonNegative: true },
    { field: "actualTransfer", kind: "integer", nonNegative: true },
    { field: "transferVariance", kind: "integer" },
    { field: "expectedTotal", kind: "integer", nonNegative: true },
    { field: "actualTotal", kind: "integer", nonNegative: true },
    { field: "totalVariance", kind: "integer" },
    { field: "finalExpectedCash", kind: "integer", nonNegative: true },
    { field: "finalExpectedTotal", kind: "integer", nonNegative: true },
    { field: "finalVariance", kind: "integer" },
    { field: "carryForward", kind: "integer" },
    { field: "staffReportedCash", kind: "integer", nonNegative: true },
    { field: "staffReportedTransfer", kind: "integer", nonNegative: true },
    { field: "ownerConfirmedCash", kind: "integer", nonNegative: true },
    { field: "ownerConfirmedTransfer", kind: "integer", nonNegative: true },
  ],
};

export interface MoneyFieldError {
  table: string;
  localId: unknown;
  field: string;
  reason: string;
}

/** Thrown by normalizeRowMoney; the /sync/push handler turns it into a 400. */
export class MoneyValidationError extends Error {
  readonly errors: MoneyFieldError[];
  constructor(errors: MoneyFieldError[]) {
    super(`Invalid money amount: ${errors.map((e) => `${e.table}.${e.field} (${e.reason})`).join("; ")}`);
    this.name = "MoneyValidationError";
    this.errors = errors;
  }
}

/**
 * Round a finite number to 2 decimals, half away from zero. Non-finite input
 * is returned unchanged (the caller validates finiteness separately).
 */
export function roundMoney2(value: number): number {
  if (!Number.isFinite(value)) return value;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  return sign * (Math.round((abs + Number.EPSILON) * 100) / 100);
}

/**
 * Validate and normalize one mapped row's money fields.
 *
 * Returns a new row with money fields rounded to 2 dp (integer settlement
 * fields passed through) and a list of errors. An empty error list means the
 * row is safe to store. `null`/`undefined` fields are left untouched (columns
 * are nullable or defaulted) — only present values are validated.
 */
export function normalizeRowMoney(
  table: string,
  row: Record<string, any>,
): { row: Record<string, any>; errors: MoneyFieldError[] } {
  const specs = MONEY_FIELDS_BY_TABLE[table];
  if (!specs || !row || typeof row !== "object") return { row, errors: [] };

  const next: Record<string, any> = { ...row };
  const errors: MoneyFieldError[] = [];
  const localId = row.localId;

  for (const spec of specs) {
    const value = row[spec.field];
    if (value === null || value === undefined) continue;

    const n = Number(value);
    if (!Number.isFinite(n)) {
      errors.push({ table, localId, field: spec.field, reason: "must be a finite number" });
      continue;
    }

    if (spec.kind === "integer") {
      if (!Number.isInteger(n)) {
        errors.push({ table, localId, field: spec.field, reason: "must be an integer (minor units)" });
        continue;
      }
      if (Math.abs(n) > SETTLEMENT_INT_MAX_ABS) {
        errors.push({ table, localId, field: spec.field, reason: "exceeds sane range" });
        continue;
      }
      if (spec.nonNegative && n < 0) {
        errors.push({ table, localId, field: spec.field, reason: "must be non-negative" });
        continue;
      }
      next[spec.field] = n;
      continue;
    }

    // money
    if (Math.abs(n) > MONEY_MAX_ABS) {
      errors.push({ table, localId, field: spec.field, reason: "exceeds sane range" });
      continue;
    }
    if (spec.nonNegative && n < 0) {
      errors.push({ table, localId, field: spec.field, reason: "must be non-negative" });
      continue;
    }
    next[spec.field] = roundMoney2(n);
  }

  return { row: next, errors };
}