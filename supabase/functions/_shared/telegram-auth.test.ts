import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  authEmail,
  isTelegramUser,
  matchPerson,
  verifyTelegramAuth,
  verifyTelegramWebApp,
  type PersonRow,
} from './telegram-auth.ts';

const BOT_TOKEN = '123456:FAKE-test-token-not-real';
const NOW = 1_765_000_000;

// Signs a Telegram Login Widget payload with node:crypto, independently of the code under test.
function sign(fields: Record<string, string>, token = BOT_TOKEN): Record<string, string> {
  const check = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = createHash('sha256').update(token).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return { ...fields, hash };
}

function payload(over: Record<string, string> = {}): Record<string, string> {
  return sign({
    id: '987654321',
    first_name: 'Baha',
    username: 'Baha_Uz',
    photo_url: 'https://t.me/i/userpic/320/x.jpg',
    auth_date: String(NOW - 60),
    ...over,
  });
}

describe('verifyTelegramAuth', () => {
  it('verify_accepts_valid', async () => {
    expect(await verifyTelegramAuth(payload(), BOT_TOKEN, NOW)).toBe(true);
  });

  it('verify_rejects_tampered_field', async () => {
    const data = { ...payload(), username: 'someone_else' };
    expect(await verifyTelegramAuth(data, BOT_TOKEN, NOW)).toBe(false);
  });

  it('verify_rejects_stale', async () => {
    const data = payload({ auth_date: String(NOW - 2 * 86400) });
    expect(await verifyTelegramAuth(data, BOT_TOKEN, NOW)).toBe(false);
  });

  it('verify_rejects_wrong_token', async () => {
    const data = sign({ id: '987654321', auth_date: String(NOW - 60) }, '999:OTHER-token');
    expect(await verifyTelegramAuth(data, BOT_TOKEN, NOW)).toBe(false);
  });
});

const people: PersonRow[] = [
  { id: 'p-baha', telegram_username: 'baha_uz', telegram_user_id: null, active: true },
  { id: 'p-renamed', telegram_username: 'old_name', telegram_user_id: 555, active: true },
  { id: 'p-gone', telegram_username: 'gone_user', telegram_user_id: 777, active: false },
];

describe('matchPerson', () => {
  it('match_by_id_after_username_change', () => {
    expect(matchPerson(people, { id: 555, username: 'new_name' })).toBe('p-renamed');
  });

  it('match_username_case_and_at', () => {
    expect(matchPerson(people, { id: 1, username: '@Baha_Uz' })).toBe('p-baha');
  });

  it('match_inactive_never', () => {
    expect(matchPerson(people, { id: 777, username: 'gone_user' })).toBeNull();
  });

  it('match_unknown_null', () => {
    expect(matchPerson(people, { id: 42, username: 'stranger' })).toBeNull();
    expect(matchPerson(people, { id: 42 })).toBeNull();
  });
});

describe('isTelegramUser', () => {
  it('guard_accepts_user_created_by_tg_login', () => {
    expect(isTelegramUser({ app_metadata: { provider: 'telegram', telegram_id: 555 } }, 555)).toBe(true);
  });

  it('guard_rejects_self_signup_user', () => {
    // A public signUp gets provider 'email' and no telegram_id; users cannot write app_metadata.
    expect(isTelegramUser({ app_metadata: { provider: 'email', providers: ['email'] } }, 555)).toBe(false);
    expect(isTelegramUser({ app_metadata: {} }, 555)).toBe(false);
    expect(isTelegramUser({}, 555)).toBe(false);
    expect(isTelegramUser(null, 555)).toBe(false);
  });

  it('guard_accepts_tg_login_user_after_gotrue_rewrote_provider', () => {
    // Seen live (6 Dec, owner): after sign-in GoTrue sets provider 'email' and providers ['email']
    // but keeps telegram_id. A retry or re-check must still accept the user tg-login created.
    expect(isTelegramUser({ app_metadata: { provider: 'email', providers: ['email'], telegram_id: 555 } }, 555)).toBe(true);
  });

  it('guard_rejects_other_telegram_id', () => {
    expect(isTelegramUser({ app_metadata: { provider: 'telegram', telegram_id: 556 } }, 555)).toBe(false);
    expect(isTelegramUser({ app_metadata: { provider: 'telegram', telegram_id: '555' } }, 555)).toBe(false);
    expect(isTelegramUser({ app_metadata: { provider: 'telegram' } }, 555)).toBe(false);
  });
});

describe('authEmail', () => {
  it('email_default_domain', () => {
    expect(authEmail(555)).toBe('tg555@hq360.example.com');
    expect(authEmail(555, '')).toBe('tg555@hq360.example.com');
  });

  it('email_custom_domain', () => {
    expect(authEmail(555, ' Auth.HQ360.dev ')).toBe('tg555@auth.hq360.dev');
  });

  it('email_invalid_domain_falls_back', () => {
    expect(authEmail(555, 'not a domain')).toBe('tg555@hq360.example.com');
    expect(authEmail(555, 'x@evil.com')).toBe('tg555@hq360.example.com');
  });
});

// ---- Telegram Mini App initData (verifyTelegramWebApp) ----

// Signs Mini App initData the documented way with node:crypto, independently of the code under test:
// secret = HMAC_SHA256(key "WebAppData", bot_token); hash = hex HMAC_SHA256(secret, data-check-string).
// `excludeFromHash` lists fields that are sent but left out of the data-check-string.
function signInitData(
  fields: Record<string, string>,
  token = BOT_TOKEN,
  excludeFromHash: string[] = [],
): string {
  const check = Object.keys(fields)
    .filter((k) => !excludeFromHash.includes(k))
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

const TG_USER = JSON.stringify({
  id: 987654321,
  first_name: 'Baha',
  last_name: 'Ünal',
  username: 'Baha_Uz',
  language_code: 'ru',
  allows_write_to_pm: true,
});

function initFields(over: Record<string, string> = {}): Record<string, string> {
  return {
    query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
    user: TG_USER,
    auth_date: String(NOW - 60),
    ...over,
  };
}

describe('verifyTelegramWebApp', () => {
  it('webapp_accepts_valid', () => {
    expect(verifyTelegramWebApp(signInitData(initFields()), BOT_TOKEN, NOW)).toEqual({
      id: 987654321,
      username: 'Baha_Uz',
      first_name: 'Baha',
    });
  });

  it('webapp_rejects_tampered_field', () => {
    const params = new URLSearchParams(signInitData(initFields()));
    params.set('user', TG_USER.replace('987654321', '111111111'));
    expect(verifyTelegramWebApp(params.toString(), BOT_TOKEN, NOW)).toBeNull();
  });

  it('webapp_rejects_wrong_token', () => {
    expect(verifyTelegramWebApp(signInitData(initFields(), '999:OTHER-token'), BOT_TOKEN, NOW)).toBeNull();
  });

  it('webapp_rejects_login_widget_scheme', () => {
    // A hash made with the Login Widget secret (SHA-256 of the token) must not pass as Mini App data.
    const fields = initFields();
    const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
    const hash = createHmac('sha256', createHash('sha256').update(BOT_TOKEN).digest()).update(check).digest('hex');
    expect(verifyTelegramWebApp(new URLSearchParams({ ...fields, hash }).toString(), BOT_TOKEN, NOW)).toBeNull();
  });

  it('webapp_rejects_stale', () => {
    const data = signInitData(initFields({ auth_date: String(NOW - 86400 - 1) }));
    expect(verifyTelegramWebApp(data, BOT_TOKEN, NOW)).toBeNull();
    expect(verifyTelegramWebApp(signInitData(initFields({ auth_date: String(NOW - 600) })), BOT_TOKEN, NOW, 300)).toBeNull();
  });

  it('webapp_rejects_future', () => {
    expect(verifyTelegramWebApp(signInitData(initFields({ auth_date: String(NOW + 301) })), BOT_TOKEN, NOW)).toBeNull();
    expect(verifyTelegramWebApp(signInitData(initFields({ auth_date: String(NOW + 120) })), BOT_TOKEN, NOW)).not.toBeNull();
  });

  it('webapp_rejects_missing_user', () => {
    const fields = initFields();
    delete fields.user;
    expect(verifyTelegramWebApp(signInitData(fields), BOT_TOKEN, NOW)).toBeNull();
  });

  it('webapp_rejects_bad_user', () => {
    expect(verifyTelegramWebApp(signInitData(initFields({ user: '{not json' })), BOT_TOKEN, NOW)).toBeNull();
    expect(verifyTelegramWebApp(signInitData(initFields({ user: '{"id":-5}' })), BOT_TOKEN, NOW)).toBeNull();
    expect(verifyTelegramWebApp(signInitData(initFields({ user: '{"id":"12"}' })), BOT_TOKEN, NOW)).toBeNull();
  });

  it('webapp_ignores_extra_signature_field', () => {
    // Bot API 8.0 adds an Ed25519 `signature`; a hash computed without it must still verify.
    const data = signInitData(initFields({ signature: 'abc-ed25519_sig' }), BOT_TOKEN, ['signature']);
    expect(verifyTelegramWebApp(data, BOT_TOKEN, NOW)?.id).toBe(987654321);
  });

  it('webapp_accepts_hash_that_covers_signature', () => {
    // Telegram clients may also include `signature` in the hashed fields; both forms are HMACs of the token.
    const data = signInitData(initFields({ signature: 'abc-ed25519_sig' }));
    expect(verifyTelegramWebApp(data, BOT_TOKEN, NOW)?.id).toBe(987654321);
  });

  it('webapp_rejects_garbage', () => {
    expect(verifyTelegramWebApp('', BOT_TOKEN, NOW)).toBeNull();
    expect(verifyTelegramWebApp('hash=zz&user=%7B%7D', BOT_TOKEN, NOW)).toBeNull();
    expect(verifyTelegramWebApp(signInitData(initFields()), '', NOW)).toBeNull();
  });
});
