// Telegram Login Widget verification and invite matching for HQ360 (spec §6).
// WebCrypto only, so the same file runs in Deno (Edge Functions) and Node (vitest).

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
 * True only for an auth user that tg-login itself created for this Telegram id.
 * app_metadata is writable only with the service role, so a user who pre-registered the
 * predictable synthetic email through public signUp can never pass this check.
 */
export function isTelegramUser(
  user: { app_metadata?: Record<string, unknown> } | null | undefined,
  telegramId: number,
): boolean {
  const meta = user?.app_metadata;
  return !!meta && meta.provider === 'telegram' && meta.telegram_id === telegramId;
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
