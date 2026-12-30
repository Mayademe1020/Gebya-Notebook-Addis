# Pre-pilot Postgres migrations (P0-A)

`bootstrap.ts` only runs its `ensureSchema` SQL when the `users` table is missing. On an **existing** deployment, the three pending migration files in `lib/db/drizzle/` must be applied explicitly before the pilot phones sync. `scripts/apply-pilot-migrations.mjs` does that in one command: dump first, then apply in order with `ON_ERROR_STOP=1`, then verify.

The three SQL files are documented idempotent / safe to re-run:

| Order | File | What it changes |
| --- | --- | --- |
| 1 | `0007_settlements_sync_key.sql` | Adds `settlements_id_seq`, sets `settlements.id` default to `nextval`, and adds `UNIQUE (device_id, local_id)` as `settlements_device_local`. Fixes offline settlement pushes failing 23502 / rolling back the whole `/sync/push`. |
| 2 | `0008_business_scoped_kv.sql` | Re-keys `settings` and `analytics` by `(business_id, device_id, key)` (drops the two old `*_device_key` unique constraints, adds `*_business_device_key`). No rows are deleted; existing rows already belong to one business. |
| 3 | `0009_money_exact.sql` | Converts 10 money columns from `real` to `numeric(12,2)` with `round(col::numeric, 2)`. Guarded on current type; a no-op once converted. |

No tables, rows, or columns are dropped or deleted. The only `DROP` in the three files is `DROP CONSTRAINT IF EXISTS` on the two old unique constraints in 0008.

## Preconditions

- `DATABASE_URL` for the **live** Postgres database, pointing at the same DB the API server uses (a `postgres://` or `postgresql://` URL).
- `psql` and `pg_dump` on `PATH`, with permission to run `pg_dump` (schema + data) and `ALTER TABLE` on the tables above.
- A short maintenance window: stop writes to the app (or pause the phones' sync) so the dump and the migration see one consistent state, and so no writes are lost if you need to roll back.
- Writable backup directory. The default `.local/pilot-backups/` is gitignored; pass `--backup-dir` to put dumps somewhere outside the repo (recommended for real shop data).
- Run the commands from the repository root. Check the connection first:

```bash
export DATABASE_URL='postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require'
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -tAc 'SELECT current_database(), version();'
```

## Run it

```bash
cd /path/to/Gebya-Notebook-Addis
export DATABASE_URL='postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require'
node scripts/apply-pilot-migrations.mjs --backup-dir /path/to/secure-backups
```

Or with the gitignored default backup directory (`.local/pilot-backups/`):

```bash
node scripts/apply-pilot-migrations.mjs
```

`node scripts/apply-pilot-migrations.mjs --help` prints usage. The script:

1. Checks `DATABASE_URL`, `psql --version` and `pg_dump --version`. Passes credentials as `PG*` environment variables, never in command-line arguments, and never prints them.
2. Runs `pg_dump -Fp -f <backup-dir>/gebya-pre-pilot-<timestamp>.sql` and renames it into place only on success (empty or failed dump aborts before any migration; no partial `.tmp` file is left behind).
3. Runs `psql -X -v ON_ERROR_STOP=1 -f` on 0007, 0008, 0009 in that exact order, stopping at the first error.
4. Prints and runs three read-only `SELECT` checks: `settlements_device_local` exists, `settlements.id` has a `nextval('settlements_id_seq'...)` default, and all 10 money columns are `numeric(12,2)`.

Keep the printed backup path. If any step fails, nothing is silently skipped and the script exits non-zero.

## Rollback

Restore the dump produced by this run (plain SQL format):

```bash
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f /path/to/secure-backups/gebya-pre-pilot-<timestamp>.sql
```

This restores the whole database to the moment of the dump — including the old `real` columns and old constraints — so any writes made after the dump are lost. Keep the app/phones paused until you have decided whether to restore or re-run the (idempotent) helper. Never run a restore against the wrong `DATABASE_URL`; verify with `SELECT current_database()` first.

## What to check on the first phone sync

1. **Sign-in and pull succeed.** No 500s in the API logs, no unexpected sign-out, and both `settings` and `analytics` rows remain separated per business (`SELECT business_id, device_id, key FROM settings LIMIT 20;`).
2. **An offline settlement pushes.** Create a credit settlement on one phone while offline, then sync. Confirm it appears on the second phone and in `settlements`, with a database-generated `id` and no `23502` / `23505` errors; re-delivering the same push does not duplicate it (`settlements_device_local`).
3. **Money is exact.** Check `SELECT pg_typeof(amount), SUM(amount) FROM transactions;` → `numeric`, two fractional digits, no drift versus the phone's ledger totals for the same period.
4. **No constraint surprises.** Check `SELECT conname FROM pg_constraint WHERE conname IN ('settlements_device_local','settings_business_device_key','analytics_business_device_key');` → all 3 rows.

## Honest scope of verification

The helper's argument handling, environment handling, SQL ordering, dump-before-apply ordering, and failure paths are covered by mocked-child-process tests (`pnpm --filter @workspace/scripts test`). There is **no Postgres server, `psql`, or `pg_dump` on the development machine used to write this**, so neither the three SQL migration files nor a real dump/restore could be executed here — only the real deployment run can prove them. Take the dump and run the checks on production Postgres before letting the pilot phones sync.
