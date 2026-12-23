#!/usr/bin/env node
// Morning summary helper (docs/morning-summary.md). Needs SUPABASE_ACCESS_TOKEN. Never prints a secret.
//   node tools/morning.mjs secret            new scheduler secret: function secret MORNING_CRON_SECRET and
//                                            vault secret hq_morning_cron_secret get the same random value
//   node tools/morning.mjs dry-run <person>  prints the summary text that person would get; sends nothing
//   node tools/morning.mjs test <person>     sends that person a test summary now (does not use up the day)
//   node tools/morning.mjs run               the daily run now (skips whoever already got today's)
// <person> is a people.id.
import { randomBytes } from 'node:crypto';

const REF = 'svqldsxelocvsslgifpn';
const API = `https://api.supabase.com/v1/projects/${REF}`;
const FUNCTION_URL = `https://${REF}.supabase.co/functions/v1/morning-summary`;
const VAULT_NAME = 'hq_morning_cron_secret';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function finish(code, msg) {
  (code === 0 ? console.log : console.error)(msg);
  process.exitCode = code;
}

const token = process.env.SUPABASE_ACCESS_TOKEN;

async function sql(query) {
  const res = await fetch(`${API}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  // An error body could echo the query, which may hold the secret: report the status only.
  if (!res.ok) throw new Error(`SQL failed (HTTP ${res.status})`);
  return res.json();
}

async function setSecret() {
  const value = randomBytes(32).toString('hex');
  const res = await fetch(`${API}/secrets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ name: 'MORNING_CRON_SECRET', value }]),
  });
  if (!res.ok) throw new Error(`setting the function secret failed (HTTP ${res.status})`);
  await sql(`do $$
begin
  if exists (select 1 from vault.secrets where name = '${VAULT_NAME}') then
    perform vault.update_secret((select id from vault.secrets where name = '${VAULT_NAME}'), '${value}');
  else
    perform vault.create_secret('${value}', '${VAULT_NAME}', 'morning-summary scheduler (tools/morning.mjs)');
  end if;
end $$;`);
  return 'Set MORNING_CRON_SECRET and the vault secret (same value, not shown).';
}

async function call(body) {
  const rows = await sql(`select decrypted_secret as s from vault.decrypted_secrets where name = '${VAULT_NAME}'`);
  const secret = rows[0]?.s;
  if (!secret) throw new Error('No scheduler secret yet: run `node tools/morning.mjs secret` first.');
  const res = await fetch(FUNCTION_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hq-cron': secret },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`morning-summary answered HTTP ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function main() {
  if (!token) return finish(1, 'SUPABASE_ACCESS_TOKEN is not set.');
  const [cmd, person] = process.argv.slice(2);
  if ((cmd === 'dry-run' || cmd === 'test') && !UUID.test(person ?? '')) return finish(1, `Usage: node tools/morning.mjs ${cmd} <people.id>`);
  if (cmd === 'secret') return finish(0, await setSecret());
  if (cmd === 'dry-run') {
    const out = await call({ person_id: person, dry_run: true });
    const r = out.results?.[0];
    if (!r) return finish(1, 'No such person, or not bound to a Telegram login.');
    return finish(r.status === 'dry_run' ? 0 : 1, r.text ?? `${r.status}: ${r.note ?? ''}`);
  }
  if (cmd === 'test') return finish(0, JSON.stringify(await call({ person_id: person, test: true })));
  if (cmd === 'run') return finish(0, JSON.stringify(await call({})));
  return finish(1, 'Usage: node tools/morning.mjs secret | dry-run <person> | test <person> | run');
}

main().catch((e) => finish(1, e.message));
