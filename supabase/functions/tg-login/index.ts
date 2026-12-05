// POST /functions/v1/tg-login  (verify_jwt = false)
// Body: either the Telegram Login Widget user object (browser), or { init_data } with the raw
// Telegram Mini App initData string (inside Telegram). Verifies the signature with the bot token,
// matches an invited person, ensures their Supabase auth user, binds the Telegram id, and
// returns a one-time magic-link token hash that the app exchanges for a session (spec §6).
// Both bodies share the same matching, guard, bind path and error codes. initData is never logged.
import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  authEmail,
  isTelegramUser,
  matchPerson,
  verifyTelegramAuth,
  verifyTelegramWebApp,
  type PersonRow,
  type TelegramIdentity,
} from '../_shared/telegram-auth.ts';
import { corsHeaders, json } from '../_shared/http.ts';

const CORS = corsHeaders('POST');

interface PersonRecord extends PersonRow {
  auth_user_id: string | null;
}

// Keeps the scalar widget fields as strings; drops null/undefined (the widget omits absent fields).
function toFields(body: unknown): Record<string, string> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    else return null;
  }
  return out;
}

/** The verified Telegram identity for either body shape, or null. */
async function verifyBody(body: unknown, botToken: string, nowSec: number): Promise<TelegramIdentity | null> {
  if (body && typeof body === 'object' && !Array.isArray(body) && 'init_data' in body) {
    // Mini App: only { init_data: string } is accepted, nothing mixed in.
    const keys = Object.keys(body);
    const initData = (body as { init_data: unknown }).init_data;
    if (keys.length !== 1 || typeof initData !== 'string') return null;
    const user = verifyTelegramWebApp(initData, botToken, nowSec);
    return user ? { id: user.id, username: user.username } : null;
  }
  const fields = toFields(body);
  if (!fields) return null;
  if (!(await verifyTelegramAuth(fields, botToken, nowSec))) return null;
  const id = Number(fields.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return { id, username: fields.username };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, CORS);

  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN');
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  // Fail closed: without the bot token no login can be verified, so none is accepted.
  if (!botToken || !url || !serviceKey) return json({ error: 'not_configured' }, 500, CORS);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const tg = await verifyBody(body, botToken, Math.floor(Date.now() / 1000));
  if (!tg) return json({ error: 'bad_login' }, 401, CORS);
  const telegramId = tg.id;
  const username = (tg.username ?? '').replace(/^@+/, '').toLowerCase();

  try {
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: people, error: peopleErr } = await admin
      .from('people')
      .select('id, telegram_username, telegram_user_id, active, auth_user_id');
    if (peopleErr) throw new Error(`load people: ${peopleErr.message}`);
    const rows = (people ?? []) as PersonRecord[];

    const personId = matchPerson(rows, { id: telegramId, username });
    if (!personId) return json({ error: 'not_invited' }, 403, CORS);
    const person = rows.find((p) => p.id === personId)!;

    // Ensure the auth user. A person already bound to an auth user keeps it (whatever its email).
    let email: string | null = null;
    let synthetic = false;
    if (person.auth_user_id) {
      const { data, error } = await admin.auth.admin.getUserById(person.auth_user_id);
      // A transient lookup failure must not silently re-bind the person to a new auth user.
      if (error && error.status !== 404) throw new Error(`get user: ${error.code ?? error.message}`);
      if (!error && data.user?.email) email = data.user.email;
    }
    if (!email) {
      synthetic = true;
      // Synthetic, never-mailed address; domain overridable via HQ_AUTH_EMAIL_DOMAIN.
      email = authEmail(telegramId, Deno.env.get('HQ_AUTH_EMAIL_DOMAIN'));
      const { error } = await admin.auth.admin.createUser({
        email,
        email_confirm: true,
        app_metadata: { provider: 'telegram', telegram_id: telegramId },
      });
      if (error && error.code !== 'email_exists') throw new Error(`create user: ${error.code ?? error.message}`);
    }

    const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    if (linkErr || !link?.properties?.hashed_token || !link.user?.id) {
      throw new Error(`generate link: ${linkErr?.code ?? linkErr?.message ?? 'empty'}`);
    }

    // The synthetic email is predictable (Telegram ids are public), so someone could pre-register
    // it through public signUp. Only a user that tg-login created for this Telegram id (service-role
    // app_metadata) may be bound and handed a token; anything else is refused before any write.
    if (synthetic && !isTelegramUser(link.user, telegramId)) {
      console.error(`tg-login: ${email} belongs to auth user ${link.user.id} not created by tg-login; refusing (person ${person.id})`);
      return json({ error: 'server_error' }, 500, CORS);
    }

    // Bind the auth user and the Telegram id to the invited row.
    const { error: bindErr } = await admin
      .from('people')
      .update({ auth_user_id: link.user.id, telegram_user_id: telegramId })
      .eq('id', person.id);
    if (bindErr) throw new Error(`bind: ${bindErr.code ?? bindErr.message}`);

    // Follow a Telegram username change; a clash with another row's username is logged, not fatal.
    if (username && username !== person.telegram_username) {
      const { error: nameErr } = await admin
        .from('people')
        .update({ telegram_username: username })
        .eq('id', person.id);
      if (nameErr) console.warn(`tg-login: username not updated for ${person.id}: ${nameErr.code}`);
    }

    return json({ token_hash: link.properties.hashed_token }, 200, CORS);
  } catch (e) {
    console.error(`tg-login: ${e instanceof Error ? e.message : String(e)}`);
    return json({ error: 'server_error' }, 500, CORS);
  }
});
