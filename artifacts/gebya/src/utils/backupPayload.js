// The shape of an auto-backup snapshot.
//
// The restore screen (settings/backup/DangerZoneSection) rejects any payload
// whose `gebya_backup_version` is not 1, and nothing used to write that field,
// so every snapshot the app uploaded was unrestorable by its own restore path.
// Keeping the version here, in one place, means the writer and the reader agree.
export const BACKUP_VERSION = 1;

export function buildBackupPayload(tables, count) {
  return JSON.stringify({ gebya_backup_version: BACKUP_VERSION, tables, count });
}

export function isRestorableBackup(data) {
  return data?.gebya_backup_version === BACKUP_VERSION
    && !!data.tables
    && typeof data.tables === 'object'
    && Array.isArray(data.tables.transactions);
}

// L4 — restore used to accept any array of rows, clear 13 tables and then
// bulk-add whatever was there. A malformed file (a table that is not a list, a
// row that is not an object, duplicate primary keys) aborted mid-restore with
// only a generic toast, so the owner could not tell why. Validate the whole
// payload BEFORE anything is cleared; a bad file now changes nothing.
// `settings` and `analytics` are keyed by `key` in Dexie, so a duplicate key
// would abort bulkAdd mid-restore. Every other backup table (including
// `settlements`, whose Dexie primary key is `++id`) is keyed by `id`, covered
// by the duplicate-id check below.
const KEYED_TABLES = ['settings', 'analytics'];

/**
 * Check the table map a restore would write.
 * @returns {{ ok: boolean, problems: string[] }} a few short, specific reasons.
 */
export function validateRestoreTables(tables) {
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) {
    return { ok: false, problems: ['backup has no tables object'] };
  }
  if (!Array.isArray(tables.transactions)) {
    return { ok: false, problems: ['backup has no transactions list'] };
  }

  const problems = [];
  for (const [name, rows] of Object.entries(tables)) {
    if (rows == null) continue; // an omitted table restores as empty, as before
    if (!Array.isArray(rows)) {
      problems.push(`${name} is not a list`);
      continue;
    }
    const ids = new Set();
    const keys = new Set();
    for (let i = 0; i < rows.length && problems.length < 5; i += 1) {
      const row = rows[i];
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        problems.push(`${name}[${i}] is not a row`);
        continue;
      }
      if (row.id != null) {
        const id = `${typeof row.id}:${row.id}`;
        if (ids.has(id)) problems.push(`${name} repeats id ${row.id}`);
        ids.add(id);
      }
      if (KEYED_TABLES.includes(name)) {
        if (typeof row.key !== 'string' || row.key === '') {
          problems.push(`${name}[${i}] has no key`);
        } else {
          if (keys.has(row.key)) problems.push(`${name} repeats key ${row.key}`);
          keys.add(row.key);
        }
      }
    }
    if (problems.length >= 5) break;
  }
  return { ok: problems.length === 0, problems };
}

/** The user-facing reason a restore was refused, or null when it can run. */
export function restoreProblem(tables) {
  const { ok, problems } = validateRestoreTables(tables);
  return ok ? null : problems[0] || 'backup is not valid';
}