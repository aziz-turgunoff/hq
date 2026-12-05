#!/usr/bin/env node
// Development sign-in for a person without the Telegram widget.
// Usage: node tools/dev-login.mjs <telegram_username> [--base <app url>]
//   --base  where the one-time link points (default: the live app). For a local check use the
//           preview origin, e.g. --base http://localhost:4173/hq/ (verifyOtp and RLS reads work
//           there; tg-login does not, because its CORS allows only the live origin).
// Needs SUPABASE_ACCESS_TOKEN. Fetches the service-role key in memory only (never printed or stored),
// ensures the auth user the same way tg-login does, and prints a one-time URL the app consumes
// (?dev_token=...) and then strips from the address bar. Treat the printed URL like a password.
import { createClient } from '@supabase/supabase-js';
import { authEmail, isTelegramUser } from '../supabase/functions/_shared/telegram-auth.ts';

const REF = 'svqldsxelocvsslgifpn';
const SUPABASE_URL = `https://${REF}.supabase.co`;
const APP_URL = 'https://aziz-turgunoff.github.io/hq/';

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const args = process.argv.slice(2);
const baseAt = args.indexOf('--base');
let appUrl = APP_URL;
if (baseAt >= 0) {
  const raw = args[baseAt + 1] ?? '';
  let u;
  try {
    u = new URL(raw);
  } catch {
    fail('--base needs an absolute http(s) URL, e.g. http://localhost:4173/hq/');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') fail('--base must be http or https.');
  u.search = '';
  u.hash = '';
  appUrl = u.toString();
  args.splice(baseAt, 2);
}
const username = (args[0] ?? '').replace(/^@+/, '').toLowerCase();
if (!username) fail('Usage: node tools/dev-login.mjs <telegram_username> [--base <app url>]');
const accessToken = process.env.SUPABASE_ACCESS_TOKEN;
if (!accessToken) fail('SUPABASE_ACCESS_TOKEN is not set.');

const keysRes = await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, {
  headers: { Authorization: `Bearer ${accessToken}` },
});
if (!keysRes.ok) fail(`api-keys request failed: HTTP ${keysRes.status}`);
const keys = await keysRes.json();
const serviceKey = keys.find((k) => k.name === 'service_role' || k.type === 'secret')?.api_key;
if (!serviceKey) fail('No service-role key found.');

const admin = createClient(SUPABASE_URL, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const { data: person, error: personErr } = await admin
  .from('people')
  .select('id, telegram_username, telegram_user_id, active, auth_user_id')
  .eq('telegram_username', username)
  .eq('active', true)
  .maybeSingle();
if (personErr) fail(`load person: ${personErr.message}`);
if (!person) fail(`No active people row for @${username}.`);
if (person.telegram_user_id === null) fail('This row has no telegram_user_id yet; dev-login needs it for the synthetic email.');
const telegramId = Number(person.telegram_user_id);

let email = null;
let synthetic = false;
if (person.auth_user_id) {
  const { data, error } = await admin.auth.admin.getUserById(person.auth_user_id);
  if (error && error.status !== 404) fail(`get user: ${error.code ?? error.message}`);
  if (!error && data.user?.email) email = data.user.email;
}
if (!email) {
  synthetic = true;
  email = authEmail(telegramId, process.env.HQ_AUTH_EMAIL_DOMAIN);
  const { error } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    app_metadata: { provider: 'telegram', telegram_id: telegramId },
  });
  if (error && error.code !== 'email_exists') fail(`create user: ${error.code ?? error.message}`);
}

const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
if (linkErr || !link?.properties?.hashed_token || !link.user?.id) {
  fail(`generate link: ${linkErr?.code ?? linkErr?.message ?? 'empty'}`);
}
if (synthetic && !isTelegramUser(link.user, telegramId)) {
  fail('The synthetic email belongs to an auth user not created by this flow; refusing.');
}

if (!person.auth_user_id) {
  const { error } = await admin.from('people').update({ auth_user_id: link.user.id }).eq('id', person.id);
  if (error) fail(`bind: ${error.code ?? error.message}`);
}

console.error(`auth user ok (synthetic=${synthetic}, app_metadata telegram: ${isTelegramUser(link.user, telegramId)})`);
console.log(`${appUrl}?dev_token=${link.properties.hashed_token}`);
