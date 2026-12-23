import { describe, expect, it, vi } from 'vitest';
import { runMorning, sameSecret, sendHtmlOrPlain, TelegramRefused, tashkentDate, type MorningDeps, type MorningPerson } from './morning-run';

const ISLAM: MorningPerson = { id: 'p-islam', auth_user_id: 'u-islam', telegram_user_id: 8406469822 };
const UBA: MorningPerson = { id: 'p-uba', auth_user_id: 'u-uba', telegram_user_id: 8727767463 };
// 24 Dec 2026, 09:00 in Tashkent
const NOW = new Date('2026-12-24T04:00:00Z');

function deps(over: Partial<MorningDeps> = {}) {
  const d = {
    people: vi.fn(async () => [ISLAM, UBA]),
    claim: vi.fn(async (id: string) => `claim-${id}`),
    board: vi.fn(async (p: MorningPerson) => ({ me: p.id })),
    build: vi.fn((b: unknown, _now: Date, o: { test: boolean }) => ({ text: `${o.test ? 'TEST ' : ''}for ${(b as { me: string }).me}`, plain: `plain ${(b as { me: string }).me}`, count: 1 })),
    send: vi.fn(async () => 42),
    log: vi.fn(async () => {}),
    now: () => NOW,
    ...over,
  };
  return d;
}

describe('runMorning', () => {
  it('sends_each_switched_on_person_their_own_board', async () => {
    const d = deps();
    const r = await runMorning({}, d);
    expect(d.people).toHaveBeenCalledWith({ personId: undefined, onlySwitchedOn: true });
    expect(d.claim).toHaveBeenCalledWith('p-islam', '2026-12-24');
    expect(d.send).toHaveBeenCalledWith(8406469822, 'for p-islam', 'plain p-islam');
    expect(d.send).toHaveBeenCalledWith(8727767463, 'for p-uba', 'plain p-uba');
    expect(d.log).toHaveBeenCalledWith({ id: 'claim-p-islam', personId: 'p-islam', date: '2026-12-24', kind: 'daily', ok: true, note: null, messageId: 42 });
    expect(r.map((x) => x.status)).toEqual(['sent', 'sent']);
  });

  it('skips_a_person_already_sent_today', async () => {
    const d = deps({ claim: vi.fn(async (id: string) => (id === 'p-islam' ? null : 'c')) });
    const r = await runMorning({}, d);
    expect(r).toEqual([
      { person_id: 'p-islam', status: 'skipped', note: 'already sent today' },
      { person_id: 'p-uba', status: 'sent' },
    ]);
    expect(d.send).toHaveBeenCalledTimes(1);
    expect(d.board).toHaveBeenCalledTimes(1);
  });

  it('logs_a_failed_send_and_goes_on_with_the_next_person', async () => {
    const d = deps({
      send: vi.fn(async (chat: number) => {
        if (chat === ISLAM.telegram_user_id) throw new Error("telegram 403: Forbidden: bot can't initiate conversation with a user");
        return 7;
      }),
    });
    const r = await runMorning({}, d);
    expect(r[0]).toMatchObject({ person_id: 'p-islam', status: 'failed' });
    expect(r[1]).toMatchObject({ person_id: 'p-uba', status: 'sent' });
    expect(d.log).toHaveBeenCalledWith(expect.objectContaining({ id: 'claim-p-islam', ok: false, note: expect.stringContaining('403') }));
  });

  it('a_test_send_names_one_person_ignores_the_switch_and_does_not_claim_the_day', async () => {
    const d = deps({ people: vi.fn(async () => [ISLAM]) });
    const r = await runMorning({ person_id: 'p-islam', test: true }, d);
    expect(d.people).toHaveBeenCalledWith({ personId: 'p-islam', onlySwitchedOn: false });
    expect(d.claim).not.toHaveBeenCalled();
    expect(d.send).toHaveBeenCalledWith(8406469822, 'TEST for p-islam', 'plain p-islam');
    expect(d.log).toHaveBeenCalledWith(expect.objectContaining({ id: undefined, kind: 'test', ok: true }));
    expect(r).toEqual([{ person_id: 'p-islam', status: 'sent' }]);
  });

  it('a_dry_run_returns_the_text_and_sends_nothing', async () => {
    const d = deps({ people: vi.fn(async () => [ISLAM]) });
    const r = await runMorning({ person_id: 'p-islam', dry_run: true }, d);
    expect(r).toEqual([{ person_id: 'p-islam', status: 'dry_run', text: 'for p-islam' }]);
    expect(d.send).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalled();
    expect(d.claim).not.toHaveBeenCalled();
    await expect(runMorning({ dry_run: true }, deps())).rejects.toThrow('person_id');
  });

  it('a_person_without_a_board_is_failed_not_sent', async () => {
    const d = deps({ people: vi.fn(async () => [ISLAM]), board: vi.fn(async () => null) });
    const r = await runMorning({}, d);
    expect(r[0]).toMatchObject({ status: 'failed', note: 'not an active person in HQ' });
    expect(d.send).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  it('tashkent_date_rolls_over_at_19_utc', () => {
    expect(tashkentDate(new Date('2026-12-23T18:59:00Z'))).toBe('2026-12-23');
    expect(tashkentDate(new Date('2026-12-23T19:00:00Z'))).toBe('2026-12-24');
  });

  it('same_secret_needs_an_exact_match', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abd', 'abc')).toBe(false);
    expect(sameSecret('ab', 'abc')).toBe(false);
    expect(sameSecret(null, 'abc')).toBe(false);
    expect(sameSecret('', '')).toBe(false);
  });
});

describe('sendHtmlOrPlain', () => {
  const refuse = (description: string) => new TelegramRefused(`telegram 400: ${description}`, description);

  it('sends_the_html_once_when_telegram_accepts_it', async () => {
    const post = vi.fn(async () => 7);
    const fallback = vi.fn();
    expect(await sendHtmlOrPlain(post, '<b>x</b>', 'x', fallback)).toBe(7);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('<b>x</b>', 'HTML');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('sends_the_same_text_plain_when_telegram_cannot_read_the_html', async () => {
    const post = vi
      .fn<(text: string, mode?: 'HTML') => Promise<number>>()
      .mockRejectedValueOnce(refuse("Bad Request: can't parse entities: Unsupported start tag \"x\" at byte offset 3"))
      .mockResolvedValueOnce(8);
    const fallback = vi.fn();
    expect(await sendHtmlOrPlain(post, '<b>x</b>', 'x', fallback)).toBe(8);
    expect(post).toHaveBeenNthCalledWith(2, 'x');
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('does_not_retry_other_failures_like_a_person_who_never_opened_the_bot', async () => {
    const post = vi.fn().mockRejectedValue(refuse("Forbidden: bot can't initiate conversation with a user"));
    await expect(sendHtmlOrPlain(post, '<b>x</b>', 'x')).rejects.toThrow('bot can');
    expect(post).toHaveBeenCalledTimes(1);
    const down = vi.fn().mockRejectedValue(new Error('telegram did not answer'));
    await expect(sendHtmlOrPlain(down, '<b>x</b>', 'x')).rejects.toThrow('did not answer');
    expect(down).toHaveBeenCalledTimes(1);
  });

  it('passes_on_a_failure_of_the_plain_retry', async () => {
    const post = vi.fn().mockRejectedValue(refuse("can't parse entities"));
    await expect(sendHtmlOrPlain(post, '<b>x</b>', 'x')).rejects.toThrow('parse entities');
    expect(post).toHaveBeenCalledTimes(2);
  });
});
