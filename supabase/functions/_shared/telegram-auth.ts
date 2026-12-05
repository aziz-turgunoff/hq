// Telegram sign-in verification (Login Widget and Mini App) and invite matching for HQ360 (spec §6).
// Runs unchanged in Deno (Edge Functions) and Node (vitest, tools): WebCrypto for the widget,
// node:crypto (supported by the Supabase Edge Runtime) for the synchronous Mini App check.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PersonRow {
  id: string;
  telegram_username: string;
  telegram_user_id: number | null;
  active: boolean;
}

export interface TelegramIdentity {
  id: number;
  username?: string;
}

// Allowed clock skew for an auth_date slightly in the future.
const FUTURE_SKEW_SEC = 300;

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * True when `data` is a genuine, recent Telegram Login Widget payload for `botToken`.
 * Data-check string: every field except `hash`, sorted by key, `key=value` joined by '\n'.
 * Secret key: SHA-256(botToken). Signature: hex HMAC-SHA256(secret, data-check string).
 */
export async function verifyTelegramAuth(
  data: Record<string, string>,
  botToken: string,
  nowSec: number,
  maxAgeSec = 86400,
): Promise<boolean> {
  if (!botToken) return false;
  const hash = data.hash;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return false;

  const authDate = Number(data.auth_date);
  if (!Number.isFinite(authDate)) return false;
  if (nowSec - authDate > maxAgeSec) return false;
  if (authDate - nowSec > FUTURE_SKEW_SEC) return false;

  const checkString = Object.keys(data)
    .filter((k) => k !== 'hash')
    .sort()
    .map((k) => `${k}=${data[k]}`)
    .join('\n');

  const secret = await crypto.subtle.digest('SHA-256', encoder.encode(botToken));
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(checkString));
  return constantTimeEqual(toHex(sig), hash);
}

export interface WebAppUser {
  id: number;
  username?: string;
  first_name?: string;
}

function hmacSha256(key: string | Uint8Array, msg: string): Uint8Array {
  return createHmac('sha256', key).update(msg).digest();
}

function hashMatches(expected: Uint8Array, hexHash: string): boolean {
  const got = Uint8Array.from(hexHash.match(/../g)!.map((b) => parseInt(b, 16)));
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/**
 * The Telegram user of a genuine, recent Mini App `initData` string for `botToken`, or null.
 * Telegram's documented algorithm: secret_key = HMAC_SHA256(key "WebAppData", msg bot_token);
 * data-check-string = every field except `hash`, URL-decoded, sorted by key, `key=value` joined by
 * '\n'; hash = hex HMAC_SHA256(key secret_key, msg data-check-string), compared in constant time.
 * Bot API 8.0 added an Ed25519 `signature` field. The check accepts a hash computed without it
 * (as specified for HQ360) and, for clients that hash it too, one computed with it; both are HMACs
 * keyed by the bot token, so neither can be forged without it.
 * The initData itself is never logged.
 */
export function verifyTelegramWebApp(
  initData: string,
  botToken: string,
  nowSec: number,
  maxAgeSec = 86400,
): WebAppUser | null {
  if (!botToken || typeof initData !== 'string' || !initData) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return null;
  }
  const hash = params.get('hash') ?? '';
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;

  const fields = new Map<string, string>();
  for (const [k, v] of params) {
    if (k === 'hash') continue;
    if (fields.has(k)) return null; // duplicate keys make the check string ambiguous
    fields.set(k, v);
  }

  const authDate = Number(fields.get('auth_date'));
  if (!Number.isFinite(authDate)) return null;
  if (nowSec - authDate > maxAgeSec) return null;
  if (authDate - nowSec > FUTURE_SKEW_SEC) return null;

  const checkString = (keys: string[]) =>
    keys
      .sort()
      .map((k) => `${k}=${fields.get(k)}`)
      .join('\n');
  const secret = hmacSha256('WebAppData', botToken);
  const withoutSignature = [...fields.keys()].filter((k) => k !== 'signature');
  let ok = hashMatches(hmacSha256(secret, checkString(withoutSignature)), hash);
  if (!ok && fields.has('signature')) ok = hashMatches(hmacSha256(secret, checkString([...fields.keys()])), hash);
  if (!ok) return null;

  let user: unknown;
  try {
    user = JSON.parse(fields.get('user') ?? '');
  } catch {
    return null;
  }
  if (!user || typeof user !== 'object') return null;
  const u = user as Record<string, unknown>;
  if (typeof u.id !== 'number' || !Number.isSafeInteger(u.id) || u.id <= 0) return null;
  const out: WebAppUser = { id: u.id };
  if (typeof u.username === 'string' && u.username) out.username = u.username;
  if (typeof u.first_name === 'string' && u.first_name) out.first_name = u.first_name;
  return out;
}

export const DEFAULT_AUTH_EMAIL_DOMAIN = 'hq360.example.com';
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * Synthetic, never-mailed auth email for a Telegram-only user: tg<id>@<domain>.
 * `domain` comes from the optional HQ_AUTH_EMAIL_DOMAIN env var; blank or malformed → default.
 */
export function authEmail(telegramId: number, domain?: string): string {
  const d = (domain ?? '').trim().toLowerCase();
  return `tg${telegramId}@${DOMAIN_RE.test(d) ? d : DEFAULT_AUTH_EMAIL_DOMAIN}`;
}

/**
 * True only for an auth user that tg-login (or dev-login) created for this Telegram id.
 * app_metadata is writable only with the service role, so a user who pre-registered the
 * predictable synthetic email through public signUp can never carry a telegram_id.
 * Only telegram_id is checked: GoTrue rewrites app_metadata.provider to 'email' (and adds
 * providers ['email']) once the user signs in, but keeps telegram_id (seen live, 6 Dec).
 */
export function isTelegramUser(
  user: { app_metadata?: Record<string, unknown> } | null | undefined,
  telegramId: number,
): boolean {
  const meta = user?.app_metadata;
  return !!meta && meta.telegram_id === telegramId;
}

/**
 * The id of the invited person for a verified Telegram identity, or null.
 * Bound Telegram user id wins (survives username changes). Otherwise the username,
 * lowercased with '@' stripped, matches a row that is not yet bound to any Telegram id,
 * so a recycled username can never take over someone else's row. Inactive rows never match.
 */
export function matchPerson(people: PersonRow[], tg: TelegramIdentity): string | null {
  const byId = people.find((p) => p.telegram_user_id !== null && Number(p.telegram_user_id) === tg.id);
  if (byId) return byId.active ? byId.id : null;

  const username = (tg.username ?? '').trim().replace(/^@+/, '').toLowerCase();
  if (!username) return null;
  const byName = people.find(
    (p) => p.active && p.telegram_user_id === null && p.telegram_username === username,
  );
  return byName ? byName.id : null;
}
