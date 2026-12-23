#!/usr/bin/env node
// Local Postgres harness for the SQL tests, so migrations and supabase/tests/rls.sql can be run
// without touching the live Supabase project.
//   node tools/local-db.mjs up     start (or reuse) the container and wait until it accepts queries
//   node tools/local-db.mjs rls    fresh database: shim, every migration in name order, then rls.sql
//   node tools/local-db.mjs down   remove the container
// rls.sql ends with `raise exception 'TESTS_OK'`, so a pass is psql failing with exactly that message.
// Exit 0 only in that case. The password is a fixed throwaway; the port is bound to localhost only.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const CONTAINER = 'hq-local-pg';
const IMAGE = 'postgres:16-alpine';
const PORT = '54329';
const PASSWORD = 'local';
const DB = 'hqtest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHIM = join(ROOT, 'supabase', 'tests', 'local-shim.sql');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const RLS = join(ROOT, 'supabase', 'tests', 'rls.sql');

function docker(args, opts = {}) {
  // A page of exported rows can be larger than spawnSync's 1 MiB default.
  return spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...opts });
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function containerState() {
  const r = docker(['inspect', '-f', '{{.State.Running}}', CONTAINER]);
  if (r.status !== 0) return 'missing';
  return r.stdout.trim() === 'true' ? 'running' : 'stopped';
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function up() {
  const state = containerState();
  if (state === 'missing') {
    execFileSync('docker', [
      'run', '-d', '--name', CONTAINER,
      '-e', `POSTGRES_PASSWORD=${PASSWORD}`,
      '-p', `127.0.0.1:${PORT}:5432`,
      IMAGE,
    ], { stdio: ['ignore', 'ignore', 'inherit'] });
  } else if (state === 'stopped') {
    execFileSync('docker', ['start', CONTAINER], { stdio: ['ignore', 'ignore', 'inherit'] });
  }
  // The image's init restarts the server once; ask over TCP so we only pass on the final start.
  for (let i = 0; i < 60; i++) {
    const r = docker(['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
    if (r.status === 0) return;
    sleep(1000);
  }
  fail(`${CONTAINER} did not become ready within 60s`);
}

function down() {
  docker(['rm', '-f', CONTAINER]);
}

// Run SQL text through psql inside the container; returns the spawnSync result.
// singleTx wraps the script in one transaction, like the Management API does for a whole query.
function psql(db, sql, singleTx = false, extraArgs = []) {
  const args = ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  if (singleTx) args.push('--single-transaction');
  args.push(...extraArgs);
  return docker(args, { input: sql });
}

function applyFile(label, path, db = DB) {
  const sql = readFileSync(path, 'utf8');
  // Files that manage their own begin/commit are left alone; the rest (e.g. 006's LOCK TABLE)
  // need the implicit transaction the live API gives them.
  const r = psql(db, sql, !/^begin;/im.test(sql));
  if (r.status !== 0) fail(`FAILED applying ${label}:\n${(r.stderr || r.stdout).trim()}`);
}

// A fresh database `db` with the shim and every migration in name order (the schema of the live
// project, as the repo defines it). Roles are cluster-wide and the shim creates them only if missing.
function buildDatabase(db) {
  up();
  for (const sql of [`drop database if exists ${db} with (force)`, `create database ${db}`]) {
    const r = psql('postgres', sql);
    if (r.status !== 0) fail(`FAILED preparing database:\n${(r.stderr || r.stdout).trim()}`);
  }
  applyFile('supabase/tests/local-shim.sql', SHIM, db);
  const migrations = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const f of migrations) applyFile(`supabase/migrations/${f}`, join(MIGRATIONS_DIR, f), db);
}

function dropDatabase(db) {
  psql('postgres', `drop database if exists ${db} with (force)`);
}

function rls() {
  // Fresh database every run so migrations never see leftovers.
  buildDatabase(DB);

  const r = psql(DB, readFileSync(RLS, 'utf8'));
  const out = `${r.stderr || ''}${r.stdout || ''}`;
  const m = out.match(/^ERROR:\s+(.*)$/m);
  if (m && m[1].trim() === 'TESTS_OK') {
    console.log('TESTS_OK');
    return;
  }
  fail(m ? `FAILED: ${m[1].trim()}\n${out.trim()}` : `rls.sql did not end with TESTS_OK:\n${out.trim()}`);
}

// Used by tools/backup.mjs. Importing this file runs nothing; running it does.
export { CONTAINER, MIGRATIONS_DIR, ROOT, buildDatabase, dropDatabase, psql, up };

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const cmd = process.argv[2];
  if (cmd === 'up') up();
  else if (cmd === 'down') down();
  else if (cmd === 'rls') rls();
  else fail('Usage: node tools/local-db.mjs <up|rls|down>');
}
