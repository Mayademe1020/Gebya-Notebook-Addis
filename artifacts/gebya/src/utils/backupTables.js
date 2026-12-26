// Tables that make up the user's local ledger (excludes server-managed
// auth/sync metadata: sync_queue, sync_outbox, sync_bases, local_backups,
// identity). Shared by the cloud-backup writer (useAutoBackup) and the local
// safety copy taken before a restore, so the two can never drift.
//
// This MUST cover every table that restoreFromJSON clears — otherwise a restore
// wipes rows the snapshot never captured (the settlements/analytics data-loss
// bug). settlements uses Dexie's `++id` and analytics its string `key`; both
// are preserved as-is by cleanBackupRow below and checked by restoreProblem.
export const BACKUP_TABLES = [
  'transactions',
  'customers',
  'customer_transactions',
  'catalog_entries',
  'suppliers',
  'supplier_transactions',
  'staff_members',
  'settlements',
  'settings',
  'analytics',
  'suggestion_log',
  'cross_shop_unmatched',
  'credit_records',
  'credit_payment_logs',
  'daily_closings',
];

// Strip IndexedDB internal keys & server shadow columns before persisting or
// sending a row. Keep the exact set the backup uploader has always stripped.
export function cleanBackupRow(row) {
  const { lid, sync_version, created_locally, pending_sync, ...rest } = row;
  return rest;
}

/**
 * Read every backup table from a Dexie-like source (`db[table].toArray()`).
 * A missing table yields an empty array, matching the uploader's old
 * behaviour.
 * @returns {Promise<{ tables: Record<string, object[]>, recordCount: number }>}
 */
export async function collectBackupTables(source) {
  const tables = {};
  let recordCount = 0;

  for (const table of BACKUP_TABLES) {
    try {
      const rows = await source[table].toArray();
      const clean = rows.map(cleanBackupRow);
      tables[table] = clean;
      recordCount += clean.length;
    } catch {
      tables[table] = [];
    }
  }

  return { tables, recordCount };
}
