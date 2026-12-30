import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  MIGRATIONS,
  MONEY_COLUMNS,
  VERIFICATION_CHECKS,
  USAGE,
  parseArgs,
  buildPgEnv,
  run,
} from '../apply-pilot-migrations.mjs';

const TEST_URL = 'postgres://owner:s3cr3t@db.example.com:5432/gebya?sslmode=require';

function makeDeps(overrides = {}) {
  const calls = [];
  const logs = [];
  const warns = [];
  const sizes = new Map();
  const renames = [];
  const unlinks = [];
  const dirs = [];

  const defaultQuery = (sql) => {
    if (sql.includes('pg_constraint')) return '1\n';
    if (sql.includes('column_default')) return "nextval('settlements_id_seq'::regclass)\n";
    if (sql.includes('numeric_precision = 12')) return `${MONEY_COLUMNS.length}\n`;
    return '';
  };

  const deps = {
    env: { DATABASE_URL: TEST_URL },
    calls,
    logs,
    warns,
    renames,
    unlinks,
    dirs,
    exec(cmd, args, options) {
      calls.push({ cmd, args, env: options.env });
      if (args[0] === '--version') {
        return overrides.versionStatus
          ? { status: overrides.versionStatus, stderr: `${cmd}: not found` }
          : { status: 0, stdout: `${cmd} (PostgreSQL) 16.0` };
      }
      if (cmd === 'pg_dump') {
        if (overrides.dumpStatus) {
          return { status: overrides.dumpStatus, stderr: 'pg_dump: connection to server failed' };
        }
        const file = args[args.indexOf('-f') + 1];
        sizes.set(file, overrides.dumpSize ?? 1234);
        return { status: 0, stdout: '' };
      }
      if (cmd === 'psql') {
        if (args.includes('-f')) {
          const file = args[args.indexOf('-f') + 1];
          const status =
            typeof overrides.applyStatus === 'function'
              ? overrides.applyStatus(file)
              : (overrides.applyStatus ?? 0);
          return { status, stderr: status ? 'ERROR: migration failed' : '' };
        }
        const sql = args[args.indexOf('-c') + 1];
        const query = overrides.queryOutput ?? defaultQuery;
        return { status: 0, stdout: typeof query === 'function' ? query(sql) : query };
      }
      return { status: 1, stderr: `unexpected command ${cmd}` };
    },
    mkdirSync(dir, opts) {
      dirs.push({ dir, opts });
    },
    statSync(file) {
      if (!sizes.has(file)) throw new Error(`ENOENT: ${file}`);
      return { size: sizes.get(file) };
    },
    renameSync(from, to) {
      renames.push({ from, to });
      sizes.set(to, sizes.get(from));
    },
    unlinkSync(file) {
      unlinks.push(file);
    },
    existsSync(file) {
      return true;
    },
    now: () => new Date('2026-12-30T14:37:12.345Z'),
    log: (...parts) => logs.push(parts.join(' ')),
    warn: (...parts) => warns.push(parts.join(' ')),
    ...overrides,
  };
  return deps;
}

test('parseArgs: default, explicit, equals, help and invalid arguments', () => {
  assert.equal(parseArgs([]).backupDir, '.local/pilot-backups');
  assert.equal(parseArgs(['--backup-dir', '/tmp/gebya-dumps']).backupDir, '/tmp/gebya-dumps');
  assert.equal(parseArgs(['--backup-dir=/var/backups/gebya']).backupDir, '/var/backups/gebya');
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
  assert.throws(() => parseArgs(['--backup-dir']), /requires a directory path/);
  assert.throws(() => parseArgs(['--backup-dir=']), /requires a directory path/);
  assert.throws(() => parseArgs(['--drop-tables']), /Unknown argument/);
});

test('buildPgEnv: requires a postgres URL and maps credentials/params to PG* vars', () => {
  assert.throws(() => buildPgEnv(''), /DATABASE_URL is required/);
  assert.throws(() => buildPgEnv(undefined), /DATABASE_URL is required/);
  assert.throws(() => buildPgEnv('not a url'), /not a valid URL/);
  assert.throws(() => buildPgEnv('mysql://localhost/db'), /must use postgres:\/\//);

  const env = buildPgEnv(TEST_URL);
  assert.equal(env.PGHOST, 'db.example.com');
  assert.equal(env.PGPORT, '5432');
  assert.equal(env.PGUSER, 'owner');
  assert.equal(env.PGPASSWORD, 's3cr3t');
  assert.equal(env.PGDATABASE, 'gebya');
  assert.equal(env.PGSSLMODE, 'require');
});

test('--help prints usage without touching env or child processes', () => {
  const deps = makeDeps({ env: {} });
  assert.equal(run(['--help'], deps), 0);
  assert.equal(deps.calls.length, 0);
  assert.ok(deps.logs.join('\n').includes(USAGE.trim()));
});

test('requires DATABASE_URL and psql/pg_dump on PATH before any dump or migration', () => {
  assert.throws(() => run([], makeDeps({ env: {} })), /DATABASE_URL is required/);
  const deps = makeDeps({ versionStatus: 127 });
  assert.throws(() => run([], deps), /psql is required on PATH/);
  assert.equal(deps.calls.filter((c) => c.cmd === 'pg_dump' && c.args[0] !== '--version').length, 0);
});

test('dump runs before any migration, in the requested backup dir, with secrets out of argv', () => {
  const backupDir = '/tmp/opencode/gebya-backups';
  const deps = makeDeps();
  assert.equal(run(['--backup-dir', backupDir], deps), 0);

  const meaningful = deps.calls.filter((c) => c.args[0] !== '--version');
  assert.equal(meaningful[0].cmd, 'pg_dump');
  assert.ok(meaningful[0].args[0] === '-Fp' && meaningful[0].args[1] === '-f');
  const tmpDumpFile = meaningful[0].args[2];
  const expectedDump = path.resolve(backupDir, 'gebya-pre-pilot-2026-12-30T14-37-12-345Z.sql');
  assert.equal(tmpDumpFile, `${expectedDump}.tmp`);
  assert.equal(deps.renames.length, 1);
  assert.deepEqual(deps.renames[0], { from: tmpDumpFile, to: expectedDump });
  assert.equal(deps.dirs[0].dir, path.dirname(expectedDump));
  assert.deepEqual(deps.dirs[0].opts, { recursive: true });

  const applied = meaningful.filter((c) => c.cmd === 'psql' && c.args.includes('-f'));
  assert.deepEqual(
    applied.map((c) => path.basename(c.args[c.args.indexOf('-f') + 1])),
    MIGRATIONS,
  );
  for (const call of applied) {
    assert.ok(call.args.includes('ON_ERROR_STOP=1'));
    assert.ok(call.args.includes('-v'));
  }
  // No secret in argv or logs, and DATABASE_URL is not forwarded to child processes.
  const allArgv = meaningful.map((c) => c.args.join(' ')).join('\n');
  assert.ok(!allArgv.includes('s3cr3t'));
  assert.ok(!deps.logs.join('\n').includes('s3cr3t'));
  for (const call of meaningful) {
    assert.equal(call.env.DATABASE_URL, undefined);
    assert.equal(call.env.PGPASSWORD, 's3cr3t');
  }
});

test('verification checks are read-only SELECTs and all three required facts are checked', () => {
  const deps = makeDeps();
  assert.equal(run([], deps), 0);
  const queries = deps.calls.filter((c) => c.cmd === 'psql' && c.args.includes('-c'));
  assert.equal(queries.length, VERIFICATION_CHECKS.length);
  assert.ok(queries.length >= 3);
  for (const [i, call] of queries.entries()) {
    assert.match(VERIFICATION_CHECKS[i].sql, /^\s*SELECT\b/i);
    assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE)\b/i.test(VERIFICATION_CHECKS[i].sql));
    assert.equal(call.args[call.args.indexOf('-c') + 1], VERIFICATION_CHECKS[i].sql);
    assert.ok(call.args.includes('ON_ERROR_STOP=1'));
    assert.ok(deps.logs.join('\n').includes(VERIFICATION_CHECKS[i].sql));
  }
  const allSql = queries.map((q) => q.args[q.args.indexOf('-c') + 1]).join('\n');
  assert.match(allSql, /settlements_device_local/);
  assert.match(allSql, /column_default/);
  assert.match(allSql, /numeric_precision = 12/);
});

test('failed or empty pg_dump aborts before any migration', () => {
  for (const opts of [{ dumpStatus: 1 }, { dumpSize: 0 }]) {
    const deps = makeDeps(opts);
    assert.throws(() => run([], deps), /no migrations were applied/);
    assert.equal(deps.calls.filter((c) => c.cmd === 'psql' && c.args.includes('-f')).length, 0);
    assert.equal(deps.renames.length, 0);
    assert.equal(deps.unlinks.length, 1);
  }
});

test('migration failure aborts remaining migrations and points at the dump', () => {
  const deps = makeDeps({ applyStatus: (file) => (file.includes('0008') ? 3 : 0) });
  assert.throws(() => run([], deps), /Migration 0008_business_scoped_kv.sql failed/);
  const applied = deps.calls.filter((c) => c.cmd === 'psql' && c.args.includes('-f'));
  assert.deepEqual(
    applied.map((c) => path.basename(c.args[c.args.indexOf('-f') + 1])),
    MIGRATIONS.slice(0, 2),
  );
  assert.ok(deps.logs.join('\n').includes('gebya-pre-pilot-'));
});

test('verification failure surfaces the problem and the backup path', () => {
  const deps = makeDeps({ queryOutput: () => '0\n' });
  assert.throws(() => run([], deps), /Verification failed:[\s\S]*Dump is at/);
  assert.equal(deps.calls.filter((c) => c.cmd === 'psql' && c.args.includes('-f')).length, 3);
});
