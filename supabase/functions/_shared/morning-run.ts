// One run of the morning summary (docs/morning-summary.md): who gets one, claim, build, send, log.
// Everything that touches the outside world comes in as `deps`, so the rules are tested in vitest
// (morning-run.test.ts) and the Edge Function morning-summary only wires the real database and bot.

export interface MorningPerson {
  id: string;
  auth_user_id: string;
  telegram_user_id: number;
}

export interface MorningRequest {
  /** One person only (a test send or a dry run); otherwise everyone whose switch is on. */
  person_id?: string;
  /** Send now, marked as a test; does not use up the day's summary. */
  test?: boolean;
  /** Build the text and return it; nothing is sent or logged. Needs person_id. */
  dry_run?: boolean;
}

export interface MorningDeps {
  /** Active people with a bound login and a Telegram id; `onlySwitchedOn` = morning_summary is on. */
  people(filter: { personId?: string; onlySwitchedOn: boolean }): Promise<MorningPerson[]>;
  /** hq_morning_claim: the log row id, or null when today's summary is already sent or being sent. */
  claim(personId: string, date: string): Promise<string | null>;
  /** hq_morning_board() run as the person (their RLS, read-only); null when they are nobody in HQ. */
  board(person: MorningPerson): Promise<unknown | null>;
  build(board: unknown, now: Date, opts: { test: boolean }): { text: string; plain: string; count: number };
  /**
   * Sends the message to the person's Telegram (`text` is Telegram HTML, `plain` the same without markup, for
   * when Telegram refuses the HTML); returns the message id or throws a short, secret-free Error.
   */
  send(chatId: number, text: string, plain: string): Promise<number>;
  /** Final state of a daily log row (claimed) or a new test row. */
  log(entry: { id?: string; personId: string; date: string; kind: 'daily' | 'test'; ok: boolean; note: string | null; messageId: number | null }): Promise<void>;
  now(): Date;
}

export interface MorningResult {
  person_id: string;
  status: 'sent' | 'failed' | 'skipped' | 'dry_run';
  note?: string;
  text?: string;
}

/** YYYY-MM-DD in Asia/Tashkent (UTC+5, no daylight saving). */
export function tashkentDate(now: Date): string {
  return new Date(now.getTime() + 5 * 3600_000).toISOString().slice(0, 10);
}

const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export async function runMorning(req: MorningRequest, deps: MorningDeps): Promise<MorningResult[]> {
  if (req.dry_run && !req.person_id) throw new Error('dry_run needs person_id');
  const now = deps.now();
  const date = tashkentDate(now);
  const oneOff = !!(req.test || req.dry_run);
  // A daily run only reaches people who turned it on; a test or dry run names one person on purpose.
  const people = await deps.people({ personId: req.person_id, onlySwitchedOn: !oneOff });
  const results: MorningResult[] = [];

  for (const p of people) {
    const kind = req.test ? 'test' : 'daily';
    let claimId: string | undefined;
    if (!oneOff) {
      const id = await deps.claim(p.id, date);
      if (!id) {
        results.push({ person_id: p.id, status: 'skipped', note: 'already sent today' });
        continue;
      }
      claimId = id;
    }
    try {
      const board = await deps.board(p);
      if (!board) throw new Error('not an active person in HQ');
      const { text, plain } = deps.build(board, now, { test: !!req.test });
      if (req.dry_run) {
        results.push({ person_id: p.id, status: 'dry_run', text });
        continue;
      }
      const messageId = await deps.send(p.telegram_user_id, text, plain);
      await deps.log({ id: claimId, personId: p.id, date, kind, ok: true, note: null, messageId });
      results.push({ person_id: p.id, status: 'sent' });
    } catch (e) {
      const note = short(e);
      if (!req.dry_run) {
        await deps.log({ id: claimId, personId: p.id, date, kind, ok: false, note, messageId: null }).catch(() => {});
      }
      results.push({ person_id: p.id, status: 'failed', note });
    }
  }
  return results;
}

/** Telegram answered, but refused the message; `description` is its short reason (no token in it). */
export class TelegramRefused extends Error {
  constructor(message: string, readonly description: string) {
    super(message);
  }
}

/** Telegram's reasons for not reading the HTML (an unclosed or unknown tag, a bad entity). */
export const NOT_PARSEABLE = /can't parse entities|unsupported start tag|unmatched end tag|can't find end tag/i;

/**
 * Sends the HTML text; if Telegram says it cannot read the markup, sends `plain` instead, so nobody misses
 * the summary because of formatting. Any other failure is passed on unchanged (no second attempt).
 */
export async function sendHtmlOrPlain(
  post: (text: string, parseMode?: 'HTML') => Promise<number>,
  text: string,
  plain: string,
  onFallback: () => void = () => {},
): Promise<number> {
  try {
    return await post(text, 'HTML');
  } catch (e) {
    if (e instanceof TelegramRefused && NOT_PARSEABLE.test(e.description)) {
      onFallback();
      return await post(plain);
    }
    throw e;
  }
}

/** Constant-time string comparison for the scheduler's shared secret. */
export function sameSecret(a: string | null, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
