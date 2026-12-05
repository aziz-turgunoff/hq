#!/usr/bin/env node
// Run SQL against the HQ360 Supabase project via the Management API.
// Usage: node tools/sql.mjs --file <path> | --query "<sql>"
import { readFileSync } from 'node:fs';

const REF = 'svqldsxelocvsslgifpn';
const URL = `https://api.supabase.com/v1/projects/${REF}/database/query`;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!token) fail('SUPABASE_ACCESS_TOKEN is not set. Run tools/set-env-secret.ps1 -Name SUPABASE_ACCESS_TOKEN, then open a new terminal.');

const file = flag('--file');
const queryArg = flag('--query');
if (!file && !queryArg) fail('Usage: node tools/sql.mjs --file <path> | --query "<sql>"');

let query;
try {
  query = file ? readFileSync(file, 'utf8') : queryArg;
} catch (e) {
  fail(`Cannot read ${file}: ${e.message}`);
}

let res;
try {
  res = await fetch(URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
} catch (e) {
  fail(`Request failed: ${e.message}`);
}

const text = await res.text();
if (!res.ok) fail(`HTTP ${res.status}: ${text}`);
console.log(text);
