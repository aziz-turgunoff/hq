#!/usr/bin/env node
// Run supabase/tests/rls.sql against the HQ360 Supabase project via the Management API.
// The SQL ends with `raise exception 'TESTS_OK'`, so a passing run is an HTTP error whose
// Postgres message is exactly TESTS_OK, and every row the test wrote is rolled back.
// Exit 0 only in that case. Usage: node tools/test-rls.mjs [--with <file.sql>]
// --with prepends that SQL file (plus a newline) to rls.sql in the same query, so one implicit
// transaction holds both and the TESTS_OK exception rolls the file's changes back too (a dry run
// of a migration). The file must contain no begin/commit/rollback.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REF = 'svqldsxelocvsslgifpn';
const API_URL = `https://api.supabase.com/v1/projects/${REF}/database/query`;
const SQL_FILE = fileURLToPath(new URL('../supabase/tests/rls.sql', import.meta.url));

// Set exitCode instead of calling process.exit(): on Windows, exiting while fetch's handles
// are closing trips a libuv assertion and garbles the exit code.
function finish(code, msg) {
  (code === 0 ? console.log : console.error)(msg);
  process.exitCode = code;
}

function withPath() {
  const i = process.argv.indexOf('--with');
  if (i === -1) return null;
  const path = process.argv[i + 1];
  if (!path || path.startsWith('--')) throw new Error('--with needs a SQL file path');
  return path;
}

async function main() {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) return finish(1, 'SUPABASE_ACCESS_TOKEN is not set.');

  let query = readFileSync(SQL_FILE, 'utf8');
  try {
    const path = withPath();
    if (path) query = `${readFileSync(path, 'utf8')}\n${query}`;
  } catch (e) {
    return finish(1, e.message);
  }
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
  } catch (e) {
    return finish(1, `Request failed: ${e.message}`);
  }
  const text = await res.text();
  if (res.ok) return finish(1, `FAIL: the test block finished without raising TESTS_OK (and was committed?): ${text}`);

  let message = text;
  try {
    message = JSON.parse(text).message ?? text;
  } catch {
    // keep raw text
  }
  // Format: "Failed to run sql query: ERROR:  P0001: TESTS_OK\nCONTEXT: ..."
  const m = /ERROR:\s+(?:[0-9A-Z]{5}:\s+)?([^\n]*)/.exec(message);
  const pgMessage = m ? m[1].trim() : null;
  if (pgMessage === 'TESTS_OK') return finish(0, 'TESTS_OK');
  return finish(1, pgMessage ?? `HTTP ${res.status}: ${message}`);
}

await main();
