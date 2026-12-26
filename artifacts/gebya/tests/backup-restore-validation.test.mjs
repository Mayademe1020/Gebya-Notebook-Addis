// L4 — restore must validate the whole backup before it clears anything.
//
// The old path checked only that `tables` existed, cleared 13 tables, then
// bulk-added arrays. A malformed file aborted mid-restore with a generic toast,
// so the owner could not tell what was wrong. These tests pin the validator and
// prove a bad payload leaves the phone's data untouched.
//
// Run: ./node_modules/.bin/vitest run tests/backup-restore-validation.test.mjs
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import db from '../src/db.js';
import { validateRestoreTables, restoreProblem } from '../src/utils/backupPayload.js';
import { restoreFromJSON } from '../src/components/settings/backup/useBackupData.js';

function tables(overrides = {}) {
  return {
    transactions: [{ id: 1, amount: 100, item_name: 'Teff' }],
    customers: [{ id: 1, display_name: 'Tigist' }],
    ...overrides,
  };
}

beforeEach(async () => {
  const all = [
    db.transactions, db.customers, db.customer_transactions, db.catalog_entries,
    db.suppliers, db.supplier_transactions, db.staff_members, db.settings,
    db.analytics, db.suggestion_log, db.cross_shop_unmatched, db.credit_records,
    db.credit_payment_logs, db.daily_closings, db.settlements,
  ];
  await Promise.all(all.map((table) => table.clear().catch(() => null)));
});

describe('validateRestoreTables', () => {
  it('accepts a well-formed backup', () => {
    expect(validateRestoreTables(tables())).toEqual({ ok: true, problems: [] });
    expect(restoreProblem(tables())).toBeNull();
  });

  it('rejects a table that is not a list', () => {
    const result = validateRestoreTables(tables({ customers: { id: 1 } }));
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/customers is not a list/);
  });

  it('rejects a row that is not an object', () => {
    const result = validateRestoreTables(tables({ transactions: [{ id: 1 }, 'nope'] }));
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/transactions\[1\] is not a row/);
  });

  it('rejects duplicate ids inside one table', () => {
    const result = validateRestoreTables(tables({
      customers: [{ id: 4, display_name: 'A' }, { id: 4, display_name: 'B' }],
    }));
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/repeats id 4/);
  });

  it('rejects a settings row without a key', () => {
    const result = validateRestoreTables(tables({ settings: [{ id: 1, value: 'x' }] }));
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/settings\[0\] has no key/);
  });

  it('rejects duplicate settings keys', () => {
    const result = validateRestoreTables(tables({
      settings: [{ key: 'currency', value: 'ETB' }, { key: 'currency', value: 'USD' }],
    }));
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toMatch(/repeats key currency/);
  });

  it('rejects a backup with no transactions list', () => {
    expect(validateRestoreTables({ customers: [] }).ok).toBe(false);
    expect(validateRestoreTables(null).ok).toBe(false);
  });
});

describe('restoreFromJSON with a malformed backup', () => {
  it('refuses before clearing anything', async () => {
    await db.customers.put({ id: 99, display_name: 'Live customer' });
    await db.settings.put({ key: 'live_setting', value: '1', business_id: 1 });

    await expect(restoreFromJSON({
      tables: { transactions: [{ id: 1 }], customers: 'not a list' },
    })).rejects.toThrow(/customers is not a list/);

    expect(await db.customers.count()).toBe(1);
    expect((await db.customers.get(99))?.display_name).toBe('Live customer');
    expect((await db.settings.get('live_setting'))?.value).toBe('1');
  });

  it('still restores a valid backup', async () => {
    await restoreFromJSON({ tables: tables() });
    expect(await db.transactions.count()).toBe(1);
    expect((await db.customers.get(1))?.display_name).toBe('Tigist');
  });
});
