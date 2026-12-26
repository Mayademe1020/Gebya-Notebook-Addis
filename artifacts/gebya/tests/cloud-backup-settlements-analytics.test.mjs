// Cloud snapshot backup/restore data-loss regression.
//
// BACKUP_TABLES (used by createCloudSnapshot and the pre-restore safety copy)
// listed 8 tables, while restoreFromJSON cleared 14 and restored analytics too.
// Restoring a cloud snapshot therefore wiped settlements and analytics that the
// snapshot had never captured. Worse, any table cleared by restoreFromJSON but
// absent from BACKUP_TABLES is destroyed by the same bug.
//
// These tests walk the real chain: Dexie -> collectBackupTables ->
// buildBackupPayload -> server-shaped /backup/download payload ->
// validateSnapshotPayload -> restoreSnapshot / restoreFromJSON -> Dexie.
//
// Run: ./node_modules/.bin/vitest run tests/cloud-backup-settlements-analytics.test.mjs
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import db from '../src/db.js';
import {
  BACKUP_TABLES,
  collectBackupTables,
  cleanBackupRow,
} from '../src/utils/backupTables.js';
import {
  buildBackupPayload,
  validateRestoreTables,
  restoreProblem,
} from '../src/utils/backupPayload.js';
import {
  downloadCloudSnapshot,
  validateSnapshotPayload,
  restoreSnapshot,
} from '../src/utils/cloudBackups.js';
import { restoreFromJSON } from '../src/components/settings/backup/useBackupData.js';

const RESTORED_TABLES = [
  db.transactions, db.customers, db.customer_transactions, db.catalog_entries,
  db.suppliers, db.supplier_transactions, db.staff_members, db.settings,
  db.analytics, db.suggestion_log, db.cross_shop_unmatched, db.credit_records,
  db.credit_payment_logs, db.daily_closings, db.settlements,
];

function settlement(id = 1) {
  return {
    id,
    settlement_id: `settle-${id}`,
    staff_id: 3,
    status: 'reconciled',
    settled_at: 1763700000000,
    updated_at: 1763700001000,
    business_id: 1,
    device_id: 'device-1',
    period_start: 1763613600000,
    period_end: 1763700000000,
    expected_cash: 2500,
    actual_cash: 2450,
    cash_variance: -50,
    expected_transfer: 1200,
    actual_transfer: 1200,
    transfer_variance: 0,
    expected_total: 3700,
    actual_total: 3650,
    total_variance: -50,
    adjustments: [{ type: 'expense', amount: 50, note: 'Transport', addedBy: 'owner', addedAt: '2026-11-21' }],
    final_expected_cash: 2500,
    final_expected_total: 3700,
    final_variance: -50,
    settled_by: 7,
    reconciliation_status: 'confirmed',
    reconciliation_log: [{ stage: 'owner', actor: 'owner', at: 1763700001000, note: 'ok' }],
    created_at: 1763700000000,
  };
}

function analytics(key = 'session_count', value = '42') {
  return {
    key,
    value,
    count: 42,
    last_seen_at: 1763700000000,
    created_at: 1763600000000,
    device_id: 'device-1',
  };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function snapshotFromPayload(payload, tables) {
  return {
    id: 7,
    name: 'Auto-backup 2026-11-21',
    tables: Object.keys(tables),
    recordCount: Object.values(tables).reduce((n, rows) => n + rows.length, 0),
    checksum: createHash('sha256').update(payload).digest('hex'),
    payload,
  };
}

let storedSnapshot = null;
const fetchImpl = async () => jsonResponse({ ok: true, snapshot: storedSnapshot });

beforeEach(async () => {
  await Promise.all(RESTORED_TABLES.map((table) => table.clear().catch(() => null)));
  await db.local_backups.clear().catch(() => null);
  storedSnapshot = null;
});

describe('backup capture', () => {
  it('captures settlements and analytics with their exact Dexie columns', async () => {
    const row = settlement(1);
    const event = analytics('event:session_start', '{"session_id":"s1"}');
    await db.settlements.add(row);
    await db.analytics.put(event);

    const { tables, recordCount } = await collectBackupTables(db);

    expect(BACKUP_TABLES).toContain('settlements');
    expect(BACKUP_TABLES).toContain('analytics');
    expect(tables.settlements).toEqual([row]);
    expect(tables.analytics).toEqual([event]);
    expect(recordCount).toBe(2);
  });

  it('strips only sync metadata, keeping settlement id and analytics key intact', () => {
    expect(cleanBackupRow({ id: 7, key: 'k', settlement_id: 's-7', lid: 99, sync_version: 3, created_locally: true, pending_sync: 1 }))
      .toEqual({ id: 7, key: 'k', settlement_id: 's-7' });
  });

  it('captures every table that restoreFromJSON clears', () => {
    const src = readFileSync(
      fileURLToPath(new URL('../src/components/settings/backup/useBackupData.js', import.meta.url)),
      'utf8',
    );
    const restoreBody = src.slice(src.indexOf('export const restoreFromJSON'));
    const cleared = [...restoreBody.matchAll(/db\.([a-z_]+)\??\.clear\??\.?\(\)/g)].map((m) => m[1]);
    expect(cleared.length).toBeGreaterThan(0);
    for (const table of cleared) {
      expect(BACKUP_TABLES, `${table} is cleared on restore but never captured`).toContain(table);
    }
  });
});

describe('cloud snapshot backup -> restore', () => {
  it('preserves settlements and analytics across /backup/download -> restoreSnapshot', async () => {
    const originalSettlement = settlement(1);
    const originalAnalytics = [analytics('session_count'), analytics('event:session_start', '{"count":1}')];
    await db.settlements.add(originalSettlement);
    for (const row of originalAnalytics) await db.analytics.put(row);
    await db.transactions.add({ id: 1, amount: 100, item_name: 'Teff' });
    await db.customers.add({ id: 1, display_name: 'Tigist' });

    // createCloudSnapshot() path: collect + serialize into a version-1 payload.
    const { tables, recordCount } = await collectBackupTables(db);
    const payload = buildBackupPayload(tables, recordCount);
    storedSnapshot = snapshotFromPayload(payload, tables);

    const downloaded = await downloadCloudSnapshot(7, { fetchImpl, token: 'token-1' });
    expect(downloaded.ok).toBe(true);

    // Simulate a replacement phone (or a phone restored over its own old data):
    // stale rows must be replaced, not left alongside the snapshot.
    await Promise.all(RESTORED_TABLES.map((table) => table.clear().catch(() => null)));
    await db.settlements.add(settlement(99));
    await db.analytics.put(analytics('stale_key', '0'));
    await db.transactions.add({ id: 99, amount: 1 });

    const result = await restoreSnapshot(downloaded.snapshot, { now: 1_000 });
    expect(result.ok).toBe(true);

    expect(await db.settlements.toArray()).toEqual([originalSettlement]);
    expect((await db.analytics.toArray()).sort((a, b) => a.key.localeCompare(b.key)))
      .toEqual(originalAnalytics.sort((a, b) => a.key.localeCompare(b.key)));
    expect(await db.transactions.toArray()).toEqual([{ id: 1, amount: 100, item_name: 'Teff' }]);
    // The pre-restore safety copy must be able to undo this too.
    const safetyTables = JSON.parse(result.safety.payload).tables;
    expect(safetyTables.settlements).toEqual([settlement(99)]);
    expect(safetyTables.analytics).toEqual([analytics('stale_key', '0')]);
  });

  it('round-trips one row in every restored table without column mismatch', async () => {
    const seed = {
      transactions: [{ id: 1, amount: 100, item_name: 'Teff' }],
      customers: [{ id: 1, display_name: 'Tigist' }],
      customer_transactions: [{ id: 1, customer_id: 1, type: 'credit', amount: 50 }],
      catalog_entries: [{ id: 1, name: 'Teff', kind: 'item' }],
      suppliers: [{ id: 1, display_name: 'Addis Mill' }],
      supplier_transactions: [{ id: 1, supplier_id: 1, type: 'purchase', amount: 200 }],
      staff_members: [{ id: 1, display_name: 'Abebe', role: 'cashier' }],
      settlements: [settlement(1)],
      settings: [{ key: 'shop_name', value: 'Tigist Shop' }],
      analytics: [analytics('session_count')],
      suggestion_log: [{ id: 1, catalog_entry_id: 1, shown_at: 1, accepted: true }],
      cross_shop_unmatched: [{ id: 1, shop_id: 1, item_name: 'Buna' }],
      credit_records: [{ id: 1, customer_id: 1, original_amount: 100 }],
      credit_payment_logs: [{ id: 1, credit_record_id: 1, amount: 50 }],
      daily_closings: [{ id: 1, closed_at: 1, finalized: true }],
    };

    for (const [name, rows] of Object.entries(seed)) {
      await db[name].bulkAdd(rows);
    }

    const { tables, recordCount } = await collectBackupTables(db);
    const payload = buildBackupPayload(tables, recordCount);
    expect(validateSnapshotPayload(payload).tables).toEqual(seed);
    await restoreFromJSON({ tables: validateSnapshotPayload(payload).tables });

    for (const [name, rows] of Object.entries(seed)) {
      expect(await db[name].toArray(), `${name} did not survive restore`).toEqual(rows);
    }
  });

  it('replaces stale settlements and analytics on a direct restoreFromJSON', async () => {
    await db.settlements.add(settlement(99));
    await db.analytics.put(analytics('stale', '0'));

    const tables = {
      transactions: [],
      settlements: [settlement(1)],
      analytics: [analytics('session_count')],
    };
    expect(restoreProblem(tables)).toBeNull();
    await restoreFromJSON({ tables });

    expect(await db.settlements.toArray()).toEqual([settlement(1)]);
    expect(await db.analytics.toArray()).toEqual([analytics('session_count')]);
  });
});

describe('validation of settlements and analytics', () => {
  it('accepts a snapshot carrying settlements and analytics', () => {
    const tables = {
      transactions: [],
      settlements: [settlement(1), settlement(2)],
      analytics: [analytics('session_count'), analytics('streak_days', '3')],
    };
    expect(validateRestoreTables(tables)).toEqual({ ok: true, problems: [] });
  });

  it('rejects duplicate settlement ids before a restore wipes anything', async () => {
    await db.customers.add({ id: 42, display_name: 'Keep me' });
    const tables = {
      transactions: [],
      settlements: [settlement(1), settlement(1)],
    };
    expect(validateRestoreTables(tables).problems[0]).toMatch(/settlements repeats id 1/);
    await expect(restoreFromJSON({ tables })).rejects.toThrow(/settlements repeats id 1/);
    expect(await db.customers.toArray()).toEqual([{ id: 42, display_name: 'Keep me' }]);
  });

  it('rejects duplicate analytics keys before a restore wipes anything', async () => {
    const tables = {
      transactions: [],
      analytics: [analytics('session_count'), analytics('session_count', '99')],
    };
    expect(validateRestoreTables(tables).problems[0]).toMatch(/analytics repeats key session_count/);
    await expect(restoreFromJSON({ tables })).rejects.toThrow(/analytics repeats key session_count/);
  });
});
