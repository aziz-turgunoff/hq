import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = { table: string; ops: [string, unknown[]][] };
const calls: Call[] = [];
const replies: Record<string, { data?: unknown; error?: unknown; count?: number | null }[]> = {};

function chain(table: string, initial: [string, unknown[]][] = []) {
  const call: Call = { table, ops: [...initial] };
  calls.push(call);
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'eq', 'gt', 'order', 'limit']) {
    q[op] = (...args: unknown[]) => {
      call.ops.push([op, args]);
      return q;
    };
  }
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(replies[table]?.shift() ?? { data: [], error: null }).then(res, rej);
  return q;
}
vi.mock('./supabase', () => ({
  supabase: { from: (t: string) => chain(t), rpc: (fn: string, args: unknown) => chain(`rpc:${fn}`, [['rpc', [fn, args]]]) },
}));

const { listQuestions, countWaitingQuestions, answerQuestion, listRecentPlans } = await import('./questionsData');

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(replies)) delete replies[k];
});

describe('questionsData', () => {
  it('listQuestions reads agent_questions newest first, bounded', async () => {
    replies.agent_questions = [{ data: [{ id: 'q' }], error: null }];
    expect(await listQuestions()).toEqual([{ id: 'q' }]);
    expect(calls[0].ops).toEqual([['select', ['*']], ['order', ['asked_at', { ascending: false }]], ['limit', [60]]]);
  });

  it('countWaitingQuestions counts waiting rows that have not expired', async () => {
    replies.agent_questions = [{ count: 3, error: null }];
    const now = new Date('2026-12-23T09:00:00Z');
    expect(await countWaitingQuestions(now)).toBe(3);
    expect(calls[0].ops).toContainEqual(['eq', ['status', 'waiting']]);
    expect(calls[0].ops).toContainEqual(['gt', ['expires_at', '2026-12-23T09:00:00.000Z']]);
  });

  it('answerQuestion sends via hq and trims the text; empty text becomes null', async () => {
    replies['rpc:hq_answer_question'] = [{ data: { ok: true, status: 'answered', row: { id: 'q' } }, error: null }];
    const r = await answerQuestion('q', 'pay', '  ');
    expect(r).toEqual({ ok: true, status: 'answered', row: { id: 'q' } });
    expect(calls[0].ops[0]).toEqual(['rpc', ['hq_answer_question', { p_id: 'q', p_option: 'pay', p_text: null, p_via: 'hq' }]]);
  });

  it('a lost race is a result, not an error', async () => {
    replies['rpc:hq_answer_question'] = [{ data: { ok: false, reason: 'already_answered', row: { id: 'q', answer_option: 'later' } }, error: null }];
    const r = await answerQuestion('q', 'pay', '');
    expect(r).toMatchObject({ ok: false, reason: 'already_answered', row: { answer_option: 'later' } });
  });

  it('a database error becomes a DataError with a code; 42501 is forbidden', async () => {
    replies['rpc:hq_answer_question'] = [{ data: null, error: { message: 'nope', code: '42501' } }];
    await expect(answerQuestion('q', 'pay', '')).rejects.toMatchObject({ code: 'forbidden' });
    replies['rpc:hq_answer_question'] = [{ data: { ok: false, reason: 'weird', row: {} }, error: null }];
    await expect(answerQuestion('q', 'pay', '')).rejects.toMatchObject({ code: 'failed' });
  });

  it('listRecentPlans reads the newest four', async () => {
    replies.daily_plans = [{ data: [{ id: 'p' }], error: null }];
    expect(await listRecentPlans()).toEqual([{ id: 'p' }]);
    expect(calls[0].ops).toContainEqual(['limit', [4]]);
  });
});
