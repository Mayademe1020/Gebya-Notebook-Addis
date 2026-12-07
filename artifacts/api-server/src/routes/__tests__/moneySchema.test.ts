/**
 * @vitest-environment node
 *
 * M1 schema/DDL assertions (no live Postgres).
 *
 * Pins the two facts the money fix depends on:
 *   1. every money column is drizzle numeric(12,2) in `number` mode, so pg's
 *      numeric-returns-string hazard is absorbed at the drizzle boundary
 *      (mapFromDriverValue -> number, mapToDriverValue -> string) and the sync
 *      payload shape stays a JSON number; and
 *   2. the committed migration (0009) converts each real column to numeric(12,2)
 *      with a round(...,2) USING clause so no cents are lost.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { getTableColumns } from "drizzle-orm";
import { transactions, customerTransactions, supplierTransactions, catalogEntries } from "@workspace/db/schema";

const MONEY_COLUMNS: { tbl: any; table: string; tsKey: string; column: string }[] = [
  { tbl: transactions, table: "transactions", tsKey: "amount", column: "amount" },
  { tbl: transactions, table: "transactions", tsKey: "costPrice", column: "cost_price" },
  { tbl: transactions, table: "transactions", tsKey: "profit", column: "profit" },
  { tbl: transactions, table: "transactions", tsKey: "paidAmount", column: "paid_amount" },
  { tbl: transactions, table: "transactions", tsKey: "remainingAmount", column: "remaining_amount" },
  { tbl: customerTransactions, table: "customer_transactions", tsKey: "amount", column: "amount" },
  { tbl: supplierTransactions, table: "supplier_transactions", tsKey: "amount", column: "amount" },
  { tbl: catalogEntries, table: "catalog_entries", tsKey: "defaultPrice", column: "default_price" },
  { tbl: catalogEntries, table: "catalog_entries", tsKey: "defaultCost", column: "default_cost" },
];

describe("money columns are numeric(12,2) in number mode (M1)", () => {
  for (const { tbl, table, tsKey, column } of MONEY_COLUMNS) {
    it(`${table}.${column} is numeric(12,2), not real`, () => {
      const col: any = getTableColumns(tbl)[tsKey];
      expect(col, `${table}.${tsKey} column missing`).toBeTruthy();
      // Not float4: a real column would be PgReal and carry no precision/scale.
      expect(col.columnType).not.toBe("PgReal");
      expect(col.dataType).toBe("number");
      expect(col.precision).toBe(12);
      expect(col.scale).toBe(2);
    });
  }

  it("maps pg numeric strings <-> JS numbers at the driver boundary", () => {
    const col: any = getTableColumns(transactions).amount;
    expect(col.mapFromDriverValue("12.34")).toBe(12.34);
    expect(col.mapFromDriverValue("0.30")).toBe(0.3);
    expect(col.mapToDriverValue(12.34)).toBe("12.34");
  });
});

describe("0009 migration converts real -> numeric(12,2) without losing cents", () => {
  const sql = readFileSync(
    new URL("../../../../../lib/db/drizzle/0009_money_exact.sql", import.meta.url),
    "utf8",
  );

  for (const { table, column } of MONEY_COLUMNS) {
    it(`alters ${table}.${column} with round(...,2)`, () => {
      expect(sql).toContain(`table_name = '${table}' AND column_name = '${column}'`);
      expect(sql).toContain(`ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE numeric(12,2) USING round("${column}"::numeric, 2)`);
    });
  }

  it("guards every ALTER on data_type = 'real' so re-runs are safe", () => {
    const guardCount = (sql.match(/data_type = 'real'/g) || []).length;
    expect(guardCount).toBe(MONEY_COLUMNS.length);
  });
});