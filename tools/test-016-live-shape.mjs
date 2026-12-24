#!/usr/bin/env node
// Upgrade test for migration 016 on a database shaped like the live one, plus the calls the mail reader will really send.
//   node tools/test-016-live-shape.mjs
// Local Postgres only (tools/local-db.mjs, container hq-local-pg). All data is invented (Demo Bank, last four 4417).
// 1. build a database from migrations 001..015 only (the live schema before 016)
// 2. seed it the way live looks: one card with a so'm and a dollar account (source bank), one balance on each, one
//    payment with an external id (all written through the 015 functions, as the connector did)
// 3. apply 016 and check: no second account, both balances kept, the entry untouched, a waiting payment whose balance
//    time equals a stored balance is recorded once
// 4. the mail reader's calls: repeats, a balance older or newer than the payment, a payment in the other currency
// 5. two calls at the same moment (a transaction that holds the lock while the second call arrives)
// Exit 0 only when every check passed. The database is dropped at the end unless KEEP_DB=1.
import { readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { CONTAINER, MIGRATIONS_DIR, ROOT, psql, up } from './local-db.mjs';

const DB = 'hqlive016';
const SHIM = join(ROOT, 'supabase', 'tests', 'local-shim.sql');
const M016 = join(MIGRATIONS_DIR, '016_money_foreign_payments.sql');

function fail(msg) { console.error(`FAIL: ${msg}`); process.exit(1); }
function ok(msg) { console.log(`ok   ${msg}`); }

function run(sql, label, tx = true) {
  const r = psql(DB, sql, tx, ['-At']);
  if (r.status !== 0) fail(`${label}\n${(r.stderr || r.stdout).trim()}`);
  return (r.stdout || '').trim();
}

function applyFile(path, label) {
  const sql = readFileSync(path, 'utf8');
  const r = psql(DB, sql, !/^begin;/im.test(sql));
  if (r.status !== 0) fail(`applying ${label}\n${(r.stderr || r.stdout).trim()}`);
}

// \gset keeps the claims line out of the printed output
const AS_SERVICE = `set local role service_role;\nselect set_config('request.jwt.claims', '{"role":"service_role"}', true) as _c \\gset\n`;
const AS_SERVICE_PL = `set local role service_role; perform set_config('request.jwt.claims', '{"role":"service_role"}', true);`;
const UZS = `{"bank":"demobank","last4":"4417","currency":"UZS"}`;
const USD = `{"bank":"demobank","last4":"4417","currency":"USD"}`;

// ---- 1. the schema live has today: shim + migrations before 016
up();
for (const sql of [`drop database if exists ${DB} with (force)`, `create database ${DB}`]) {
  const r = psql('postgres', sql);
  if (r.status !== 0) fail(`preparing database\n${(r.stderr || r.stdout).trim()}`);
}
applyFile(SHIM, 'local-shim.sql');
for (const f of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql')).sort()) {
  if (f >= '016') continue;
  applyFile(join(MIGRATIONS_DIR, f), f);
}
ok('schema of migrations 001..015 built');

// ---- 2. seed like live (through the 015 functions)
run(`
insert into auth.users (id, aud, role, email) values ('a0000000-0000-4000-8000-0000000000aa', 'authenticated', 'authenticated', 'owner@demo.test');
insert into public.people (auth_user_id, name, telegram_username, telegram_user_id, language, is_owner, can_create_projects)
  values ('a0000000-0000-4000-8000-0000000000aa', 'Demo Owner', 'demo_owner', 999999990001, 'en', true, false);
insert into public.usd_rates (rate_date, rate) values ('2026-12-24', 12100), ('2026-12-25', 12100);
${AS_SERVICE}
select public.hq_fin_set_balance('${UZS}'::jsonb, 4903999.75, '2026-12-24T19:00:00+05:00', 'bank');
select public.hq_fin_set_balance('${USD}'::jsonb, 1284.37, '2026-12-24T21:00:00+05:00', 'bank');
select public.hq_fin_record_payment('{"external_id":"demo-mail-0427","kind":"spend","amount":50000,"currency":"UZS","occurred_at":"2026-12-24T04:27:00+05:00","shop":"Corner Market","account":${UZS}}'::jsonb);
`, 'seed');
const before = run(`select (select count(*) from public.money_accounts), (select count(*) from public.money_balances), (select count(*) from public.money_entries), (select count(*) from public.money_transfers)`, 'count before');
if (before !== '2|2|1|0') fail(`live-shape seed is not 2|2|1|0 accounts|balances|entries|transfers: ${before}`);
ok('live-shape seed: 2 accounts (UZS + USD, one card), 2 balances, 1 entry with external id');

// ---- 3. apply 016 over it
applyFile(M016, '016_money_foreign_payments.sql');
ok('016 applied over the seeded database');

const checks = run(`
do $$
declare v jsonb; n int; r record; e1 uuid; acc_u uuid; acc_d uuid; bal_n int;
begin
  -- nothing was created or lost by the migration itself
  select count(*) into n from public.money_accounts; if n <> 2 then raise exception 'FAIL accounts after 016 = %', n; end if;
  select count(*) into n from public.money_accounts where currency = 'USD'; if n <> 1 then raise exception 'FAIL USD accounts = %', n; end if;
  select count(*) into n from public.money_balances; if n <> 2 then raise exception 'FAIL balances after 016 = %', n; end if;
  select count(*) into n from public.money_balances where source = 'bank' and settled; if n <> 2 then raise exception 'FAIL balances not settled bank = %', n; end if;
  select count(*) into n from public.money_entries where external_id = 'demo-mail-0427' and account_amount is null and account_basis is null and account_gap is null;
  if n <> 1 then raise exception 'FAIL the old entry changed'; end if;
  select id into acc_u from public.money_accounts where currency = 'UZS';
  select id into acc_d from public.money_accounts where currency = 'USD';
  if (select amount from public.money_balances where account_id = acc_u) <> 4903999.75 or (select amount from public.money_balances where account_id = acc_d) <> 1284.37 then
    raise exception 'FAIL balance amounts changed';
  end if;
  ${AS_SERVICE_PL}

  -- the old call shape works as before and a repeat is a repeat
  v := public.hq_fin_record_payment('{"external_id":"demo-mail-0427","kind":"spend","amount":50000,"currency":"UZS","occurred_at":"2026-12-24T04:27:00+05:00","shop":"Corner Market","account":${UZS}}'::jsonb);
  if (v->>'already_existed')::boolean is not true or v ? 'balance_applied' then raise exception 'FAIL repeat of the old entry: %', v; end if;

  -- the waiting so'm payment: balance time equals the stored balance, sent twice
  v := public.hq_fin_record_payment('{"external_id":"demo-mail-1900","kind":"spend","amount":96000.25,"currency":"UZS","occurred_at":"2026-12-24T19:00:00+05:00","shop":"Corner Market","account":${UZS},"balance_after":{"amount":4903999.75}}'::jsonb);
  if (v->>'already_existed')::boolean is not false or (v->>'balance_applied')::boolean is not true then raise exception 'FAIL waiting payment first call: %', v; end if;
  v := public.hq_fin_record_payment('{"external_id":"demo-mail-1900","kind":"spend","amount":96000.25,"currency":"UZS","occurred_at":"2026-12-24T19:00:00+05:00","shop":"Corner Market","account":${UZS},"balance_after":{"amount":4903999.75}}'::jsonb);
  if (v->>'already_existed')::boolean is not true or (v->>'balance_applied')::boolean is not true then raise exception 'FAIL waiting payment repeat: %', v; end if;
  select count(*) into n from public.money_entries where external_id = 'demo-mail-1900'; if n <> 1 then raise exception 'FAIL waiting payment recorded % times', n; end if;
  select count(*) into n from public.money_accounts; if n <> 2 then raise exception 'FAIL accounts after waiting payment = %', n; end if;
  select count(*) into n from public.money_balances where account_id = acc_u; if n <> 1 then raise exception 'FAIL so''m balance rows = % (must stay 1)', n; end if;
  reset role;
  raise notice 'LIVE-SHAPE-OK';
end $$;
`, 'live-shape checks');
ok('016 over the live shape: no second USD account, both balances kept, old entry untouched, the waiting 19:00 payment recorded once');

// ---- 4. the calls the mail reader will send (results printed so a person can read them)
const pay = (o) => JSON.stringify(o).replace(/'/g, "''");
const call = (o) => `select jsonb_pretty(jsonb_build_object('basis', (r->'entry'->>'account_basis'), 'account_amount', r->'entry'->'account_amount', 'gap', r->'entry'->'account_gap', 'applied', r->'balance_applied', 'reason', r->'balance_reason', 'existed', r->'already_existed')) from (select public.hq_fin_record_payment('${pay(o)}'::jsonb) r) q`;

const flow = run(`
${AS_SERVICE}
-- (a) a so'm payment paid from the dollar account, with the bank's balance: bank_delta
${call({ external_id: 'demo-fx-1', kind: 'spend', amount: 96000.25, currency: 'UZS', occurred_at: '2026-12-24T22:00:00+05:00', shop: 'Corner Market', account: JSON.parse(USD), balance_after: { amount: 1276.44 } })};
-- (b) the same mail again, three times: nothing changes
${call({ external_id: 'demo-fx-1', kind: 'spend', amount: 96000.25, currency: 'UZS', occurred_at: '2026-12-24T22:00:00+05:00', shop: 'Corner Market', account: JSON.parse(USD), balance_after: { amount: 1276.44 } })};
${call({ external_id: 'demo-fx-1', kind: 'spend', amount: 96000.25, currency: 'UZS', occurred_at: '2026-12-24T22:00:00+05:00', shop: 'Corner Market', account: JSON.parse(USD), balance_after: { amount: 1276.44 } })};
${call({ external_id: 'demo-fx-1', kind: 'spend', amount: 96000.25, currency: 'UZS', occurred_at: '2026-12-24T22:00:00+05:00', shop: 'Corner Market', account: JSON.parse(USD), balance_after: { amount: 1276.44 } })};
-- (c) a balance NEWER than the payment's own time (as_of five minutes later): still a bank_delta
${call({ external_id: 'demo-fx-2', kind: 'spend', amount: 96000.25, currency: 'UZS', occurred_at: '2026-12-24T22:30:00+05:00', shop: 'Corner Market', account: JSON.parse(USD), balance_after: { amount: 1268.50, as_of: '2026-12-24T22:35:00+05:00' } })};
-- (d) a mail that arrives late (its time is before every stored dollar balance): its balance is OLDER than the one stored,
-- so the stored balances stay and the payment is an estimate
${call({ external_id: 'demo-fx-3', kind: 'spend', amount: 48000, currency: 'UZS', occurred_at: '2026-12-24T20:00:00+05:00', shop: 'Demo Cafe', account: JSON.parse(USD), balance_after: { amount: 1290.00 } })};
`, 'mail reader calls', true);
console.log(flow.split('\n').join('\n     '));

const after = run(`
${AS_SERVICE}
do $$
declare n int; b numeric; x record;
begin
  select count(*) into n from public.money_accounts; if n <> 2 then raise exception 'FAIL accounts = %', n; end if;
  -- (a)(b): one entry, bank_delta 7.93
  select count(*) into n from public.money_entries where external_id = 'demo-fx-1'; if n <> 1 then raise exception 'FAIL demo-fx-1 recorded % times', n; end if;
  select * into x from public.money_entries where external_id = 'demo-fx-1';
  if x.account_basis <> 'bank_delta' or x.account_amount <> 7.93 then raise exception 'FAIL demo-fx-1 basis %, amount %', x.account_basis, x.account_amount; end if;
  -- (c): bank_delta 7.94 (1276.44 - 1268.50)
  select * into x from public.money_entries where external_id = 'demo-fx-2';
  if x.account_basis <> 'bank_delta' or x.account_amount <> 7.94 then raise exception 'FAIL demo-fx-2 basis %, amount %', x.account_basis, x.account_amount; end if;
  -- (d): estimate only, the newest balance is still the one from (c), and the entries of (a) and (c) keep their bank_delta
  select * into x from public.money_entries where external_id = 'demo-fx-3';
  if x.account_basis <> 'rate_estimate' then raise exception 'FAIL demo-fx-3 must be an estimate, is %', x.account_basis; end if;
  select count(*) into n from public.money_entries where external_id in ('demo-fx-1', 'demo-fx-2') and account_basis = 'bank_delta'; if n <> 2 then raise exception 'FAIL a late mail changed an earlier bank_delta (% left)', n; end if;
  select count(*) into n from public.money_balances where account_id = (select id from public.money_accounts where currency = 'USD'); if n <> 3 then raise exception 'FAIL USD balance rows = % (expected 3: 1284.37, 1276.44, 1268.50)', n; end if;
  select amount into b from public.money_balances where account_id = (select id from public.money_accounts where currency = 'USD') order by as_of desc limit 1;
  if b <> 1268.50 then raise exception 'FAIL newest USD balance = %', b; end if;
  -- (e): EUR is refused with its reason
  begin
    perform public.hq_fin_record_payment('{"external_id":"demo-eur","kind":"spend","amount":10,"currency":"EUR","occurred_at":"2026-12-24T23:00:00+05:00","account":${USD}}'::jsonb);
    raise exception 'FAIL EUR was accepted';
  exception when others then
    if sqlerrm <> 'bad_currency' then raise exception 'FAIL EUR refusal gave %', sqlerrm; end if;
  end;
  raise notice 'FLOW-OK';
end $$;
`, 'flow checks');
ok('repeats x3, a newer balance, a late older balance and EUR behave as designed');

// ---- 5. two calls at the same moment: A holds its transaction open, B arrives while A is inside
function session(sql) {
  return new Promise((resolve) => {
    const p = spawn('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', DB, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim() }));
    p.stdin.end(sql);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const payJson = (o) => `'${pay(o)}'::jsonb`;
const held = (o, sleep) => `begin;\n${AS_SERVICE}select public.hq_fin_record_payment(${payJson(o)})->>'already_existed'; select pg_sleep(${sleep}); commit;`;
const quick = (o) => `begin;\n${AS_SERVICE}select public.hq_fin_record_payment(${payJson(o)})->>'already_existed'; commit;`;

async function race(a, b, label) {
  const first = session(held(a, 3));
  await wait(700);
  const t0 = Date.now();
  const second = session(quick(b));
  const [ra, rb] = await Promise.all([first, second]);
  const waited = Date.now() - t0;
  // B was sent while A still held its transaction (A sleeps 3 s): if B returned at once the two did not overlap
  if (waited < 1500) fail(`${label}: the second call returned after ${waited} ms, so it did not wait for the first (no real overlap)`);
  console.log(`     (${label}: the second call waited ${waited} ms for the first)`);
  if (ra.code !== 0 || rb.code !== 0) fail(`${label}: a call failed\nA: ${ra.err || ra.out}\nB: ${rb.err || rb.out}`);
  return [ra.out.split('\n').pop(), rb.out.split('\n').pop()];
}

// base balances for two fresh cards
for (const last4 of ['4420', '4421', '4422']) {
  run(`${AS_SERVICE}select public.hq_fin_set_balance('{"bank":"demobank","last4":"${last4}","currency":"UZS"}'::jsonb, 4000000, '2026-12-25T10:00:00+05:00', 'bank');`, `base ${last4}`);
}
const c4420 = { bank: 'demobank', last4: '4420', currency: 'UZS' };
const same = { external_id: 'demo-conc-1', kind: 'spend', amount: 10000, currency: 'UZS', occurred_at: '2026-12-25T10:30:00+05:00', shop: 'Corner Market', account: c4420, balance_after: { amount: 3990000 } };
const [s1, s2] = await race(same, same, 'same payment twice at once');
if (!(s1 === 'false' && s2 === 'true')) fail(`the same payment at once: expected first false then true (already_existed), got ${s1} / ${s2}`);
const nSame = run(`select count(*) from public.money_entries where external_id = 'demo-conc-1'`, 'count same');
if (nSame !== '1') fail(`the same payment at once was recorded ${nSame} times`);
ok('the same payment sent twice at once: recorded once (first answer new, second answer repeat)');

async function twoPayments(last4, olderFirst, tag) {
  const card = { bank: 'demobank', last4, currency: 'UZS' };
  const p1 = { external_id: `demo-${tag}-1`, kind: 'spend', amount: 20000, currency: 'UZS', occurred_at: '2026-12-25T10:30:00+05:00', shop: 'Corner Market', account: card, balance_after: { amount: 3980000 } };
  const p2 = { external_id: `demo-${tag}-2`, kind: 'spend', amount: 30000, currency: 'UZS', occurred_at: '2026-12-25T10:31:00+05:00', shop: 'Corner Market', account: card, balance_after: { amount: 3950000 } };
  await race(olderFirst ? p1 : p2, olderFirst ? p2 : p1, `${tag} two payments at once`);
  const out = run(`
    select (select count(*) from public.money_entries where external_id like 'demo-${tag}-%')
        || '|' || (select amount from public.money_balances where account_id = (select id from public.money_accounts where last4 = '${last4}') order by as_of desc limit 1)
        || '|' || (select count(*) from public.money_entries where external_id like 'demo-${tag}-%' and account_basis = 'bank_delta')`, `${tag} result`);
  if (!out.startsWith('2|3950000')) fail(`${tag}: expected 2 entries and newest balance 3950000, got ${out}`);
  const sort = run(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-0000000000aa","role":"authenticated"}', true); select count(*) from public.hq_money_to_sort() t join public.money_accounts a on a.id = t.account_id where a.last4 = '${last4}'`, `${tag} to sort`);
  if (sort.split('\n').pop() !== '0') fail(`${tag}: ${sort} line(s) to sort remained`);
  ok(`two different payments on one card at once, ${olderFirst ? 'older' : 'newer'} one inside first: 2 entries, newest balance kept, nothing to sort (${out})`);
}
await twoPayments('4421', true, 'conc-a');
await twoPayments('4422', false, 'conc-b');

// ---- 6. the way back: 016_down.sql, then 015 again; nothing is lost but the new columns; and 016 can go on again
const DOWN = join(ROOT, 'supabase', 'rollback', '016_down.sql');
const M015 = join(MIGRATIONS_DIR, '015_money_accounts.sql');
const counts = () => run(`select (select count(*) from public.money_accounts), (select count(*) from public.money_balances), (select count(*) from public.money_entries), (select count(*) from public.money_transfers)`, 'counts');
const beforeDown = counts();
applyFile(DOWN, '016_down.sql');
applyFile(M015, '015_money_accounts.sql (after the way back)');
if (counts() !== beforeDown) fail(`the way back changed the data: ${beforeDown} -> ${counts()}`);
const gone = run(`select count(*) from information_schema.columns where table_schema = 'public' and ((table_name = 'money_entries' and column_name in ('account_amount', 'account_basis', 'account_gap')) or (table_name = 'money_balances' and column_name = 'settled'))`, 'columns gone');
if (gone !== '0') fail(`the way back left ${gone} new column(s)`);
const left = run(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('hq_fin_rate', 'hq_fin_rate_band', 'hq_money_to_sort', 'hq_money_sort_as_entry', 'hq_money_sort_as_exchange', 'hq_money_downgrade_deltas', 'hq_money_after_movement')`, 'functions gone');
if (left !== '0') fail(`the way back left ${left} 016 function(s)`);
// the old rules are back: another currency on the card is refused as in 015, a repeat of an old payment still repeats, a same-currency payment works
const old = psql(DB, `begin;\n${AS_SERVICE}select public.hq_fin_record_payment('{"external_id":"demo-mail-0427","kind":"spend","amount":50000,"currency":"UZS","occurred_at":"2026-12-24T04:27:00+05:00","account":${UZS}}'::jsonb)->>'already_existed'; commit;`, false, ['-At', '-q']);
if (old.status !== 0 || old.stdout.trim().split('\n')[0] !== 'true') fail(`after the way back a repeat of an old payment failed: ${old.stderr || old.stdout}`);
const mismatch = psql(DB, `begin;\n${AS_SERVICE}select public.hq_fin_record_payment('{"external_id":"demo-after-down","kind":"spend","amount":96000.25,"currency":"UZS","occurred_at":"2026-12-26T10:00:00+05:00","account":${USD}}'::jsonb); commit;`, false, ['-At', '-q']);
if (mismatch.status === 0 || !/currency_mismatch/.test(mismatch.stderr)) fail(`after the way back a payment in the other currency must be refused (currency_mismatch): ${mismatch.stderr || mismatch.stdout}`);
ok('the way back (016_down.sql, then 015 again): data unchanged, new columns and functions gone, 015 rules back');
applyFile(M016, '016 again after the way back');
if (counts() !== beforeDown) fail('016 applied again changed the data');
ok('016 applied again after the way back: data unchanged');

if (process.env.KEEP_DB !== '1') psql('postgres', `drop database if exists ${DB} with (force)`);
console.log('LIVE_SHAPE_TESTS_OK');
