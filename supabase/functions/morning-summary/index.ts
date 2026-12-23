// POST /functions/v1/morning-summary  (verify_jwt = false; the caller proves itself with x-hq-cron)
// Sends each person who turned it on their own Today board in Telegram, through the HQ bot
// (@aziz_brain_bot, the tg-login token). Called by pg_cron at 09:00 and 09:30 Asia/Tashkent (013).
// Body: {} for the daily run, or { person_id, test: true } / { person_id, dry_run: true }.
// The board is read AS the person: a read-only transaction with role authenticated and their JWT
// claims, so their RLS decides what is in it (hq_morning_board, migration 012). Rules: _shared/morning-run.ts.
// Text: web/src/lib/morning.ts, bundled to ./_gen/summary.js (node tools/build-morning.mjs).
// Logs never hold the message text, the bot token or the secret.
import { createClient } from 'npm:@supabase/supabase-js@2';
import postgres from 'npm:postgres@3.4.5';
import { runMorning, sameSecret, sendHtmlOrPlain, TelegramRefused, type MorningPerson, type MorningRequest } from '../_shared/morning-run.ts';
import { buildMorningSummary } from './_gen/summary.js';

const APP_URL = 'https://aziz-turgunoff.github.io/hq/';

function reply(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function parseRequest(body: unknown): MorningRequest | null {
  if (body === null || body === undefined) return {};
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['person_id', 'test', 'dry_run'].includes(k)) return null;
  if (b.person_id !== undefined && (typeof b.person_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.person_id))) return null;
  if (b.test !== undefined && typeof b.test !== 'boolean') return null;
  if (b.dry_run !== undefined && typeof b.dry_run !== 'boolean') return null;
  if ((b.test || b.dry_run) && !b.person_id) return null;
  return { person_id: b.person_id as string | undefined, test: b.test as boolean | undefined, dry_run: b.dry_run as boolean | undefined };
}

async function sendTelegram(token: string, chatId: number, text: string, plain: string, lang: 'ru' | 'en'): Promise<number> {
  return await sendHtmlOrPlain(
    (body, parseMode) => postMessage(token, chatId, body, parseMode, lang),
    text,
    plain,
    () => console.error('morning-summary: telegram refused the HTML, sending plain text'),
  );
}

async function postMessage(token: string, chatId: number, text: string, parseMode: 'HTML' | undefined, lang: 'ru' | 'en'): Promise<number> {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...(parseMode ? { parse_mode: parseMode } : {}),
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: lang === 'ru' ? 'Открыть HQ' : 'Open HQ', web_app: { url: APP_URL } }]] },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // The URL holds the token, so the fetch error is never passed on.
    throw new Error('telegram did not answer');
  }
  const out = (await res.json().catch(() => null)) as { ok?: boolean; result?: { message_id?: number }; description?: string } | null;
  if (!res.ok || !out?.ok || typeof out.result?.message_id !== 'number') {
    const description = String(out?.description ?? 'no answer').slice(0, 200);
    throw new TelegramRefused(`telegram ${res.status}: ${description}`, description);
  }
  return out.result.message_id;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);

  const secret = Deno.env.get('MORNING_CRON_SECRET') ?? '';
  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN');
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const dbUrl = Deno.env.get('SUPABASE_DB_URL');
  // Fail closed: no secret configured means nobody may start a run.
  if (!secret || !botToken || !url || !serviceKey || !dbUrl) return reply({ error: 'not_configured' }, 500);
  if (!sameSecret(req.headers.get('x-hq-cron'), secret)) return reply({ error: 'unauthorized' }, 401);

  const parsed = parseRequest(await req.json().catch(() => null));
  if (!parsed) return reply({ error: 'bad_request' }, 400);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const sql = postgres(dbUrl, { prepare: false, max: 1, idle_timeout: 5, connect_timeout: 10 });
  const langOf = new Map<number, 'ru' | 'en'>();

  try {
    const results = await runMorning(parsed, {
      async people({ personId, onlySwitchedOn }) {
        let q = admin
          .from('people')
          .select('id, auth_user_id, telegram_user_id, language')
          .eq('active', true)
          .not('auth_user_id', 'is', null)
          .not('telegram_user_id', 'is', null);
        if (personId) q = q.eq('id', personId);
        if (onlySwitchedOn) q = q.eq('morning_summary', true);
        const { data, error } = await q;
        if (error) throw new Error(`load people: ${error.code}`);
        return (data ?? []).map((p) => {
          langOf.set(Number(p.telegram_user_id), p.language === 'en' ? 'en' : 'ru');
          return { id: p.id, auth_user_id: p.auth_user_id, telegram_user_id: Number(p.telegram_user_id) } as MorningPerson;
        });
      },
      async claim(personId, date) {
        const { data, error } = await admin.rpc('hq_morning_claim', { p_person: personId, p_date: date });
        if (error) throw new Error(`claim: ${error.code}`);
        return (data as string | null) ?? null;
      },
      async board(person) {
        const claims = JSON.stringify({ sub: person.auth_user_id, role: 'authenticated' });
        // Read-only, as the person: RLS applies exactly as in their own HQ session.
        return await sql.begin('read only', async (tx) => {
          await tx.unsafe('set local role authenticated');
          await tx`select set_config('request.jwt.claims', ${claims}, true)`;
          const rows = await tx`select public.hq_morning_board() as board`;
          return rows[0]?.board ?? null;
        });
      },
      build: (board, now, opts) => buildMorningSummary(board as Parameters<typeof buildMorningSummary>[0], now, opts),
      send: (chatId, text, plain) => sendTelegram(botToken, chatId, text, plain, langOf.get(chatId) ?? 'ru'),
      async log({ id, personId, date, kind, ok, note, messageId }) {
        const fields = { status: ok ? 'sent' : 'failed', error_note: note, telegram_message_id: messageId };
        const { error } = id
          ? await admin.from('morning_summary_sends').update(fields).eq('id', id)
          : await admin.from('morning_summary_sends').insert({ person_id: personId, send_date: date, kind, ...fields });
        if (error) console.error(`morning-summary: log ${personId}: ${error.code}`);
      },
      now: () => new Date(),
    });
    for (const r of results) {
      if (r.status === 'failed') console.error(`morning-summary: ${r.person_id} failed: ${r.note}`);
    }
    const count = (s: string) => results.filter((r) => r.status === s).length;
    return reply({ sent: count('sent'), skipped: count('skipped'), failed: count('failed'), results }, 200);
  } catch (e) {
    console.error(`morning-summary: ${e instanceof Error ? e.message : String(e)}`);
    return reply({ error: 'server_error' }, 500);
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
});
