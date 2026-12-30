#!/usr/bin/env node
// One-command pre-pilot Postgres migration helper for an existing deployment.
//
// `bootstrap.ts` only runs its ensureSchema SQL when the `users` table is missing,
// so an already-live database needs 0007/0008/0009 applied explicitly. This helper
// takes a plain-SQL pg_dump first, aborts before any migration if that fails,
// applies the three idempotent migration files in order with ON_ERROR_STOP=1,
// and runs read-only verification queries.
//
// It never drops tables, truncates tables, or deletes rows. (0008 drops two old
// unique constraints as part of re-keying; no data is removed.)
//
// Exported `run(argv, deps)` allows tests to inject a fake child process and fs.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DRIZZLE_DIR = path.join(REPO_ROOT, 'lib', 'db', 'drizzle');
const DEFAULT_BACKUP_DIR = '.local/pilot-backups';

export const MIGRATIONS = Object.freeze([
  '0007_settlements_sync_key.sql',
  '0008_business_scoped_kv.sql',
  '0009_money_exact.sql',
]);

export const MONEY_COLUMNS = Object.freeze([
  ['transactions', 'amount'],
  ['transactions', 'cost_price'],
  ['transactions', 'profit'],
  ['transactions', 'paid_amount'],
  ['transactions', 'remaining_amount'],
  ['customer_transactions', 'amount'],
  ['supplier_transactions', 'amount'],
  ['catalog_entries', 'default_price'],
  ['catalog_entries', 'default_cost'],
]);

const MONEY_TUPLES = MONEY_COLUMNS.map(([t, c]) => `('${t}', '${c}')`).join(', ');
const MONEY_WHERE = `(table_name, column_name) IN (${MONEY_TUPLES})`;

export const VERIFICATION_CHECKS = Object.freeze([
  {
    label: 'settlements_device_local unique constraint exists',
    sql: "SELECT count(*) FROM pg_constraint WHERE conname = 'settlements_device_local' AND conrelid = 'settlements'::regclass AND contype = 'u';",
    expected: (out) =>
      out.trim() === '1' ? null : `expected 1 constraint, got ${out.trim() || '(empty)'}`,
  },
  {
    label: 'settlements.id has a nextval default on settlements_id_seq',
    sql: "SELECT COALESCE(column_default, '') FROM information_schema.columns WHERE table_name = 'settlements' AND column_name = 'id';",
    expected: (out) =>
      /^nextval\(.*settlements_id_seq/.test(out.trim())
        ? null
        : `expected nextval('settlements_id_seq'), got ${out.trim() || '(empty)'}`,
  },
  {
    label: `${MONEY_COLUMNS.length} money columns are numeric(12,2)`,
    sql:
      `SELECT count(*) FROM information_schema.columns WHERE ${MONEY_WHERE} ` +
      `AND data_type = 'numeric' AND numeric_precision = 12 AND numeric_scale = 2;`,
    expected: (out) =>
      out.trim() === String(MONEY_COLUMNS.length)
        ? null
        : `expected ${MONEY_COLUMNS.length} numeric(12,2) columns, got ${out.trim() || '(empty)'}; ` +
          `inspect with: SELECT table_name, column_name, data_type, numeric_precision, numeric_scale ` +
          `FROM information_schema.columns WHERE ${MONEY_WHERE};`,
  },
]);

export const USAGE = `Usage: node scripts/apply-pilot-migrations.mjs [--backup-dir <dir>]

Requires DATABASE_URL pointing at the target Postgres database, and psql + pg_dump on PATH.

  1. pg_dump (plain SQL) -> <backup-dir>/gebya-pre-pilot-<timestamp>.sql
  2. psql -v ON_ERROR_STOP=1 -f lib/db/drizzle/0007_settlements_sync_key.sql
  3. psql -v ON_ERROR_STOP=1 -f lib/db/drizzle/0008_business_scoped_kv.sql
  4. psql -v ON_ERROR_STOP=1 -f lib/db/drizzle/0009_money_exact.sql
  5. read-only verification queries

Default backup dir: ${DEFAULT_BACKUP_DIR} (relative to the working directory; gitignored).
No tables or rows are dropped or deleted. To roll back, restore the dump with:
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <backup-file>
`;

export function parseArgs(argv = []) {
  let backupDir = DEFAULT_BACKUP_DIR;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--backup-dir') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) {
        throw new Error('--backup-dir requires a directory path');
      }
      backupDir = value;
    } else if (arg.startsWith('--backup-dir=')) {
      const value = arg.slice('--backup-dir='.length);
      if (!value) throw new Error('--backup-dir requires a directory path');
      backupDir = value;
    } else {
      throw new Error(`Unknown argument: ${arg} (try --help)`);
    }
  }
  return { help: false, backupDir };
}

// Pass connection parameters as PG* environment variables rather than putting
// DATABASE_URL in argv, so the password does not appear in `ps` or command logs.
export function buildPgEnv(databaseUrl) {
  if (typeof databaseUrl !== 'string' || !databaseUrl.trim()) {
    throw new Error('DATABASE_URL is required (export DATABASE_URL=postgres://...)');
  }
  let url;
  try {
    url = new URL(databaseUrl.trim());
  } catch {
    throw new Error('DATABASE_URL is not a valid URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql://');
  }
  const env = {};
  if (url.hostname) env.PGHOST = decodeURIComponent(url.hostname);
  if (url.port) env.PGPORT = url.port;
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  const database = url.pathname.replace(/^\//, '');
  if (database) env.PGDATABASE = decodeURIComponent(database);
  for (const [key, value] of url.searchParams) {
    const name = key.toUpperCase();
    if (/^[A-Z0-9_]+$/.test(name)) env[`PG${name}`] = value;
  }
  return env;
}

function scrub(secret, text) {
  const s = String(text ?? '').trim();
  return secret && s ? s.split(secret).join('***') : s;
}

function formatResult(result, secret) {
  const status = result?.error ? result.error.message : `exit ${result?.status}`;
  const detail = scrub(secret, result?.stderr || result?.stdout || '');
  return detail ? `${status}: ${detail}` : status;
}

export function run(argv = [], deps = {}) {
  const {
    env = process.env,
    exec = spawnSync,
    mkdirSync = fs.mkdirSync,
    statSync = fs.statSync,
    renameSync = fs.renameSync,
    unlinkSync = fs.unlinkSync,
    existsSync = fs.existsSync,
    now = () => new Date(),
    log = console.log,
    warn = console.warn,
  } = deps;

  const { help, backupDir } = parseArgs(argv);
  if (help) {
    log(USAGE);
    return 0;
  }

  const pgEnv = buildPgEnv(env.DATABASE_URL);
  const secret = pgEnv.PGPASSWORD;
  const childEnv = { ...env, ...pgEnv };
  delete childEnv.DATABASE_URL;

  log('== Pre-pilot Postgres migrations ==');

  for (const cmd of ['psql', 'pg_dump']) {
    const res = exec(cmd, ['--version'], { env: childEnv, encoding: 'utf8' });
    if (res?.error || res?.status !== 0) {
      throw new Error(`${cmd} is required on PATH (could not run "${cmd} --version"): ${formatResult(res, secret)}`);
    }
  }

  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.resolve(backupDir, `gebya-pre-pilot-${stamp}.sql`);
  const tmpPath = `${backupPath}.tmp`;

  mkdirSync(path.dirname(backupPath), { recursive: true });
  log(`[1/3] Backing up to ${backupPath} ...`);
  const dump = exec('pg_dump', ['-Fp', '-f', tmpPath], { env: childEnv, encoding: 'utf8' });
  if (dump?.error || dump?.status !== 0) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // leave any partial file if cleanup is not possible
    }
    throw new Error(`pg_dump failed; no migrations were applied. ${formatResult(dump, secret)}`);
  }
  let size;
  try {
    size = statSync(tmpPath).size;
  } catch (e) {
    throw new Error(`pg_dump reported success but ${tmpPath} was not written: ${e.message}`);
  }
  if (!size || size <= 0) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw new Error('pg_dump produced an empty backup; no migrations were applied.');
  }
  renameSync(tmpPath, backupPath);
  log(`      Backup written (${size} bytes).`);

  log('[2/3] Applying migrations in order (ON_ERROR_STOP=1) ...');
  for (const file of MIGRATIONS) {
    const abs = path.join(DRIZZLE_DIR, file);
    if (!existsSync(abs)) throw new Error(`Missing migration file: ${abs}`);
    log(`      ${file}`);
    const res = exec('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-f', abs], {
      env: childEnv,
      encoding: 'utf8',
    });
    if (res?.error || res?.status !== 0) {
      throw new Error(
        `Migration ${file} failed (${formatResult(res, secret)}). ` +
          `Migrations before it are idempotent. Dump is at ${backupPath}; restore it to roll back.`,
      );
    }
  }

  log('[3/3] Read-only verification ...');
  const failures = [];
  for (const check of VERIFICATION_CHECKS) {
    log(`      CHECK: ${check.label}`);
    log(`        SQL: ${check.sql}`);
    const res = exec('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', check.sql], {
      env: childEnv,
      encoding: 'utf8',
    });
    if (res?.error || res?.status !== 0) {
      failures.push(`${check.label}: query failed (${formatResult(res, secret)})`);
      continue;
    }
    const problem = check.expected(String(res.stdout ?? ''));
    if (problem) failures.push(`${check.label}: ${problem}`);
    else log(`        OK: ${check.label}`);
  }

  if (failures.length) {
    throw new Error(
      `Verification failed:\n  - ${failures.join('\n  - ')}\n` +
        `Dump is at ${backupPath}. Inspect the database before retrying (the migrations are idempotent).`,
    );
  }

  log(`Done. Backup: ${backupPath}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (e) {
    console.error(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
