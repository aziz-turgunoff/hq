import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { matchPerson, verifyTelegramAuth, type PersonRow } from './telegram-auth.ts';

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
