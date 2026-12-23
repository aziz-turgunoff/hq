#!/usr/bin/env node
// HQ360 data export and restore test. See docs/backup.md.
//
//   node tools/backup.mjs export [--out <folder>]
//        Reads every table of the LIVE project (read-only SELECTs through the Management API,
//        SUPABASE_ACCESS_TOKEN as for tools/sql.mjs) into a new folder, default backups/hq-<UTC time>.
//        Prints table names and row counts only, never row content. Writes nothing to the project.
//   node tools/backup.mjs restore-local <folder>
//        Restores a backup into a fresh database in the local Docker Postgres (built from the repo's
//        migrations), then proves it: every table read back from the restored database must have the
//        same rows and the same checksum as the backup. Prints RESTORE_OK, or fails. Never touches
//        anything but the local container.
//   node tools/backup.mjs verify <folder>
//        Checks a backup folder against its own manifest (files present, checksums, row counts).
//   node tools/backup.mjs selftest
//        The whole round trip on synthetic data, local Docker only, no network and no live data:
//        fixture -> export -> verify -> restore -> compare. Prints SELFTEST_OK. (npm run test:backup:local)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONTAINER, MIGRATIONS_DIR, ROOT, buildDatabase, dropDatabase, psql, up } from './local-db.mjs';
import { TZ, assertReadOnly, columnsSql, dollarQuote, exportAll, ident, loadOrder, loadSql, readTable, sha256, verifyDir } from './backup-lib.mjs';

const REF = 'svqldsxelocvsslgifpn';
const API = `https://api.supabase.com/v1/projects/${REF}/database/query`;
const FIXTURE = join(ROOT, 'supabase', 'tests', 'backup-fixture.sql');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const migrationNames = () => readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

// ------------------------------------------------------------------ the two ways to run a read

/** The live project through the Management API. Every statement is checked read-only first. */
function apiRunner(token) {
  return async (sql) => {
    assertReadOnly(sql);
    let res;
    try {
      res = await fetch(API, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: sql }) });
    } catch (e) {
      throw new Error(`request failed: ${e.message}`);
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    const body = JSON.parse(text);
    if (!Array.isArray(body)) throw new Error('unexpected answer from the Management API');
    return body;
  };
}

/** A database in the local container. The statement runs in one transaction, so `set local` holds. */
function dockerRunner(db) {
  return async (sql) => {
    assertReadOnly(sql);
    const m = sql.match(/^(\s*set local time zone 'UTC';\s*)?([\s\S]*)$/i);
    const wrapped = `${m[1] ?? ''}select coalesce(json_agg(q), '[]'::json) from (${m[2]}) q;`;
    const r = psql(db, wrapped, true, ['-At']);
    if (r.status !== 0) throw new Error(`local query failed: ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return JSON.parse(r.stdout.trim());
  };
}

// ------------------------------------------------------------------ restore

function sqlOut(db, sql) {
  const r = psql(db, sql, true, ['-At']);
  if (r.status !== 0) throw new Error(`${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  return r.stdout.trim();
}

/**
 * Builds a fresh database `db` from the migrations and loads the backup into it. Constraints stay on
 * (a row that breaks one fails the load); only the user triggers are off while loading, so nothing
 * is logged or recomputed: the rows go in exactly as exported.
 */
export function restoreInto(db, dir) {
  const manifest = verifyDir(dir);
  const known = new Set(migrationNames());
  const missing = (manifest.migrations ?? []).filter((m) => !known.has(m));
  if (missing.length) throw new Error(`the backup is from a newer schema than this checkout (unknown migrations: ${missing.join(', ')})`);

  buildDatabase(db);
  const have = new Set(sqlOut(db, `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).split('\n').filter(Boolean));
  const names = Object.keys(manifest.tables);
  for (const t of names) if (!have.has(t)) throw new Error(`the backup has a table "${t}" that the migrations do not create`);

  const fkRows = sqlOut(
    db,
    `select c.conrelid::regclass::text || '|' || c.confrelid::regclass::text from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
  )
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('|').map((x) => x.replace(/^public\./, '').replace(/"/g, '')));
  const order = loadOrder(names, fkRows);

  // Placeholder rows for the auth accounts the people rows point at: the accounts themselves are not
  // part of a backup (people sign in again through Telegram), but the link must have something to
  // point at for the restored database to be consistent.
  const parts = ['begin;'];
  for (const t of names) parts.push(`alter table public.${ident(t)} disable trigger user;`);
  if (manifest.tables.people && manifest.tables.people.columns.includes('auth_user_id')) {
    const people = readFileSync(join(dir, manifest.tables.people.file), 'utf8').trimEnd();
    const array = `[${people.split('\n').join(',')}]`;
    parts.push(`insert into auth.users (id) select distinct (x ->> 'auth_user_id')::uuid from jsonb_array_elements(${dollarQuote(array)}::jsonb) x where x ->> 'auth_user_id' is not null;`);
  }
  for (const t of order) parts.push(loadSql(t, manifest.tables[t].columns, readFileSync(join(dir, manifest.tables[t].file), 'utf8')));
  // Sequences continue after the restored rows.
  parts.push(
    `do $$ declare r record; begin
       for r in select c.table_name, c.column_name, pg_get_serial_sequence('public.' || quote_ident(c.table_name), c.column_name) as seq
                  from information_schema.columns c where c.table_schema = 'public'
                   and pg_get_serial_sequence('public.' || quote_ident(c.table_name), c.column_name) is not null loop
         execute format('select setval(%L, coalesce((select max(%I) from public.%I), 0) + 1, false)', r.seq, r.column_name, r.table_name);
       end loop;
     end $$;`,
  );
  for (const t of names) parts.push(`alter table public.${ident(t)} enable trigger user;`);
  parts.push('commit;');
  const r = psql(db, parts.join('\n'), false);
  if (r.status !== 0) throw new Error(`load failed: ${(r.stderr || r.stdout).trim().slice(0, 600)}`);
  return manifest;
}

/** Reads every table back out of `db` and compares rows and checksum with the manifest. Returns a report. */
export async function compareWithManifest(db, manifest) {
  const run = dockerRunner(db);
  const report = [];
  for (const [name, t] of Object.entries(manifest.tables)) {
    // Columns a later migration added are not in an older backup: leave them out of the read-back.
    const now = (await run(columnsSql(name))).map((r) => r.c);
    const added = now.filter((c) => !t.columns.includes(c));
    const { text, rows } = await readTable(run, name, t.primary_key, added);
    const ok = rows === t.rows && sha256(text) === t.sha256;
    report.push({ table: name, rows, expected: t.rows, ok, added });
  }
  return report;
}

async function restoreLocal(dir) {
  const db = 'hqrestore';
  up();
  const manifest = restoreInto(db, dir);
  const report = await compareWithManifest(db, manifest);
  for (const r of report) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.table}: ${r.rows}/${r.expected} rows${r.added?.length ? ` (newer columns not in the backup, left out: ${r.added.join(', ')})` : ''}`);
  if (report.some((r) => !r.ok)) fail('RESTORE_FAILED: a restored table differs from the backup');
  console.log('RESTORE_OK');
}

// ------------------------------------------------------------------ commands

async function exportLive(args) {
  const i = args.indexOf('--out');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = resolve(i >= 0 ? args[i + 1] : join('backups', `hq-${stamp}`));
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) fail('SUPABASE_ACCESS_TOKEN is not set. Run tools/set-env-secret.ps1 -Name SUPABASE_ACCESS_TOKEN, then open a new terminal.');
  const m = await exportAll(apiRunner(token), out, { source: 'live', projectRef: REF, migrations: migrationNames() });
  for (const [name, t] of Object.entries(m.tables)) console.log(`${name}: ${t.rows} rows`);
  console.log(`EXPORT_OK ${out}`);
  console.log('This folder holds private data (money, tasks, comments). Keep it off GitHub and out of shared drives.');
}

async function selftest() {
  up();
  const work = mkdtempSync(join(tmpdir(), 'hq-backup-selftest-'));
  try {
    buildDatabase('hqsource');
    const fx = psql('hqsource', readFileSync(FIXTURE, 'utf8'), true);
    if (fx.status !== 0) throw new Error(`fixture failed: ${(fx.stderr || fx.stdout).trim().slice(0, 600)}`);

    const dir = join(work, 'backup');
    const m = await exportAll(dockerRunner('hqsource'), dir, { source: 'local-selftest', migrations: migrationNames() });
    const total = Object.values(m.tables).reduce((n, t) => n + t.rows, 0);
    if (total < 20) throw new Error(`the fixture produced only ${total} rows: the self-test would prove little`);
    for (const must of ['people', 'projects', 'tasks', 'task_comments', 'money_entries', 'goals', 'usd_rates', 'activity_log', 'task_plans', 'intake_runs', 'intake_proposals']) {
      if (!m.tables[must]) throw new Error(`the export has no table ${must}`);
      if (m.tables[must].rows === 0) throw new Error(`the fixture left ${must} empty`);
    }
    verifyDir(dir);

    const manifest = restoreInto('hqrestore', dir);
    const report = await compareWithManifest('hqrestore', manifest);
    for (const r of report) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.table}: ${r.rows}/${r.expected} rows${r.added?.length ? ` (newer columns not in the backup, left out: ${r.added.join(', ')})` : ''}`);
    if (report.some((r) => !r.ok)) throw new Error('a restored table differs from the backup');

    // The restored database must be usable, not just equal: triggers are back on and the id sequence continues.
    const maxId = Number(sqlOut('hqrestore', `select max(id) from public.activity_log`));
    const logged = Number(sqlOut('hqrestore', `select count(*) from public.activity_log`));
    sqlOut('hqrestore', `update public.tasks set title = title || ' (edited after restore)' where id = (select id from public.tasks order by id limit 1)`);
    if (Number(sqlOut('hqrestore', `select count(*) from public.activity_log`)) <= logged) throw new Error('the activity trigger is not back on after restore');
    if (Number(sqlOut('hqrestore', `select max(id) from public.activity_log`)) <= maxId) throw new Error('the activity_log sequence did not continue after the restored rows');

    // A damaged backup is refused before anything is loaded.
    const file = join(dir, 'tasks.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"', '\u201c'), 'utf8');
    let refused = false;
    try {
      verifyDir(dir);
    } catch {
      refused = true;
    }
    if (!refused) throw new Error('a damaged backup was accepted');

    console.log(`SELFTEST_OK ${total} rows in ${Object.keys(m.tables).length} tables, ${TZ} timestamps, container ${CONTAINER}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    dropDatabase('hqsource');
    dropDatabase('hqrestore');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (cmd === 'export') await exportLive(args);
    else if (cmd === 'restore-local') {
      if (!args[0]) fail('Usage: node tools/backup.mjs restore-local <backup folder>');
      await restoreLocal(resolve(args[0]));
    } else if (cmd === 'verify') {
      if (!args[0]) fail('Usage: node tools/backup.mjs verify <backup folder>');
      const m = verifyDir(resolve(args[0]));
      console.log(`VERIFY_OK ${Object.keys(m.tables).length} tables, created ${m.created_at}, source ${m.source}`);
    } else if (cmd === 'selftest') await selftest();
    else fail('Usage: node tools/backup.mjs <export|restore-local|verify|selftest>');
  } catch (e) {
    fail(`${cmd} failed: ${e.message}`);
  }
}
