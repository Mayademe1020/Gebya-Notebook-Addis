-- Money correctness (M1): store amounts exactly.
--
-- The amount columns were `real` (Postgres float4, ~7 significant digits).
-- Summing or allocating them drifted at the cent level (0.1 + 0.2), and a
-- year of SUM(real) accumulated error. Money is now `numeric(12,2)` — exact
-- decimal with 2 fractional digits — so a stored amount reads back identical
-- and SUM() is exact.
--
-- `USING round(col::numeric, 2)` re-reads each float4 as its exact decimal
-- expansion and rounds to the nearest cent: no cents are lost, and a value
-- that was already a whole cent is unchanged. Rows written before this
-- migration keep their cents (to the nearest cent); only sub-cent float noise
-- is dropped.
--
-- Each block is guarded on the current column type so this file is safe to
-- re-run (a no-op once the columns are numeric). The API also converges these
-- columns idempotently at boot (ensureSchema.ensureMoneyExactColumns).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'transactions' AND column_name = 'amount' AND data_type = 'real') THEN
    ALTER TABLE "transactions" ALTER COLUMN "amount" TYPE numeric(12,2) USING round("amount"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'transactions' AND column_name = 'cost_price' AND data_type = 'real') THEN
    ALTER TABLE "transactions" ALTER COLUMN "cost_price" TYPE numeric(12,2) USING round("cost_price"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'transactions' AND column_name = 'profit' AND data_type = 'real') THEN
    ALTER TABLE "transactions" ALTER COLUMN "profit" TYPE numeric(12,2) USING round("profit"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'transactions' AND column_name = 'paid_amount' AND data_type = 'real') THEN
    ALTER TABLE "transactions" ALTER COLUMN "paid_amount" TYPE numeric(12,2) USING round("paid_amount"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'transactions' AND column_name = 'remaining_amount' AND data_type = 'real') THEN
    ALTER TABLE "transactions" ALTER COLUMN "remaining_amount" TYPE numeric(12,2) USING round("remaining_amount"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'customer_transactions' AND column_name = 'amount' AND data_type = 'real') THEN
    ALTER TABLE "customer_transactions" ALTER COLUMN "amount" TYPE numeric(12,2) USING round("amount"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'supplier_transactions' AND column_name = 'amount' AND data_type = 'real') THEN
    ALTER TABLE "supplier_transactions" ALTER COLUMN "amount" TYPE numeric(12,2) USING round("amount"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'catalog_entries' AND column_name = 'default_price' AND data_type = 'real') THEN
    ALTER TABLE "catalog_entries" ALTER COLUMN "default_price" TYPE numeric(12,2) USING round("default_price"::numeric, 2);
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'catalog_entries' AND column_name = 'default_cost' AND data_type = 'real') THEN
    ALTER TABLE "catalog_entries" ALTER COLUMN "default_cost" TYPE numeric(12,2) USING round("default_cost"::numeric, 2);
  END IF;
END $$;