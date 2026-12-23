import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { HOSTED_TOOL_NAMES, HqError, TOOLS, type HqContext } from './hq';
import { LOCAL_TOOLS } from './localTools';
import { QUESTION_TOOLS } from './questionTools';

const ID = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';

type Call = { kind: 'from' | 'rpc'; name: string; ops: [string, unknown[]][] };

/** Recording stand-in for the Supabase client: every chain is logged, and the final await returns what the script says. */
function recorder(script: { table?: Record<string, { data?: unknown; error?: { message: string; code?: string } | null }>; rpc?: Record<string, { data?: unknown; error?: { message: string; code?: string } | null }> }) {
  const calls: Call[] = [];
  const chain = (call: Call, result: { data?: unknown; error?: unknown }) => {
    const p: Record<string, unknown> = {};
    const step = new Proxy(p, {
      get(_t, prop: string) {
        if (prop === 'then') return (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: result.data ?? null, error: result.error ?? null }).then(ok, bad);
        return (...args: unknown[]) => {
          call.ops.push([prop, args]);
          return step;
        };
      },
    });
    return step;
  };
  const db = {
    from: (name: string) => {
      const call: Call = { kind: 'from', name, ops: [] };
      calls.push(call);
      return chain(call, script.table?.[name] ?? {});
    },
    rpc: (name: string, args?: unknown) => {
      const call: Call = { kind: 'rpc', name, ops: [['args', [args]]] };
      calls.push(call);
      return chain(call, script.rpc?.[name] ?? {});
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

const ctxOf = (db: SupabaseClient, over: Partial<HqContext> = {}): HqContext => ({
  db,
  viewer: { kind: 'service-owner' },
  now: () => new Date('2026-12-23T10:00:00.000Z'),
  rate: async () => null,
  actor: 'aziz-si',
  ...over,
});
const tool = (name: string) => {
  const t = QUESTION_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};
const shape = (name: string) => z.object(tool(name).schema);
const rpcArgs = (calls: Call[], name: string) => calls.find((c) => c.kind === 'rpc' && c.name === name)?.ops[0][1][0];
const opArgs = (c: Call, op: string) => c.ops.find((o) => o[0] === op)?.[1];

describe('registry', () => {
  it('has the names the contract fixes, and only local', () => {
    expect(QUESTION_TOOLS.map((t) => t.name).sort()).toEqual([
      'hq_answer_question',
      'hq_ask_question',
      'hq_expire_questions',
      'hq_list_questions',
      'hq_question_ack',
      'hq_question_cancel',
      'hq_question_set_telegram',
      'hq_questions_nudges',
      'hq_save_daily_plan',
    ]);
    for (const t of QUESTION_TOOLS) {
      expect((HOSTED_TOOL_NAMES as readonly string[]).includes(t.name)).toBe(false);
      expect(TOOLS.some((x) => x.name === t.name)).toBe(false);
      expect(LOCAL_TOOLS.some((x) => x.name === t.name)).toBe(false);
    }
  });

  it('is absent from the committed hosted bundle', () => {
    const bundle = readFileSync(fileURLToPath(new URL('../../supabase/functions/mcp/_gen/hosted.js', import.meta.url)), 'utf8');
    for (const s of ['hq_ask_question', 'hq_question_ack', 'agent_questions', 'hq_save_daily_plan']) expect(bundle.includes(s)).toBe(false);
  });

  it('refuses every tool for a person viewer (the hosted connector)', async () => {
    const { db, calls } = recorder({});
    const ctx = ctxOf(db, { viewer: { kind: 'person', personId: OWNER, isOwner: true } });
    const inputs: Record<string, Record<string, unknown>> = {
      hq_ask_question: { kind: 'confirm', question: 'q', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
      hq_list_questions: {},
      hq_answer_question: { id: ID, option: 'a' },
      hq_question_ack: { id: ID },
      hq_question_cancel: { id: ID },
      hq_expire_questions: {},
      hq_questions_nudges: {},
      hq_question_set_telegram: { id: ID, chat_id: 1, message_id: 2 },
      hq_save_daily_plan: { date: '2026-12-23', status: 'ready', body: 'x' },
    };
    for (const t of QUESTION_TOOLS) {
      await expect(t.run(ctx, inputs[t.name]), t.name).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(calls).toHaveLength(0);
  });
});

describe('hq_ask_question', () => {
  const ask = { kind: 'choice', question: 'Move the demo?', options: [{ id: 'move', label: 'Move' }, { id: 'keep', label: 'Keep' }] };

  it('inserts with the 24 h reminder and 48 h expiry from now, actor name as the asker, and returns the row', async () => {
    const { db, calls } = recorder({ table: { agent_questions: { data: { id: ID, status: 'waiting' } } } });
    const out = await tool('hq_ask_question').run(ctxOf(db), shape('hq_ask_question').parse(ask));
    expect(out).toEqual({ id: ID, status: 'waiting' });
    const row = opArgs(calls[0], 'insert')![0] as Record<string, unknown>;
    expect(row).toMatchObject({ agent: 'Aziz SI', kind: 'choice', question: 'Move the demo?', allow_text: false, nudge_at: '2026-12-24T10:00:00.000Z', expires_at: '2026-12-25T10:00:00.000Z' });
    expect(row).not.toHaveProperty('status');
    expect(row).not.toHaveProperty('context');
  });

  it('passes optional fields, custom hours and a custom asker; never status or answer columns', async () => {
    const { db, calls } = recorder({ table: { agent_questions: { data: { id: ID } } } });
    await tool('hq_ask_question').run(
      ctxOf(db, { actor: 'claude' }),
      shape('hq_ask_question').parse({ ...ask, agent: 'Claude (HQ repo)', context: 'two guests', recommended: 'move', allow_text: true, nudge_hours: 2, expire_hours: 6 }),
    );
    const row = opArgs(calls[0], 'insert')![0] as Record<string, unknown>;
    expect(row).toMatchObject({ agent: 'Claude (HQ repo)', context: 'two guests', recommended: 'move', allow_text: true, nudge_at: '2026-12-23T12:00:00.000Z', expires_at: '2026-12-23T16:00:00.000Z' });
    expect(Object.keys(row).filter((k) => /^(status|answer|answered|agent_ack|nudged)/.test(k))).toEqual([]);
  });

  it('refuses a reminder after expiry before touching the database', async () => {
    const { db, calls } = recorder({});
    await expect(tool('hq_ask_question').run(ctxOf(db), shape('hq_ask_question').parse({ ...ask, nudge_hours: 10, expire_hours: 5 }))).rejects.toMatchObject({ code: 'bad_input' });
    expect(calls).toHaveLength(0);
  });

  it('input shape: 2 to 6 options, bounded text, no bad kind', () => {
    const s = shape('hq_ask_question');
    expect(s.safeParse(ask).success).toBe(true);
    expect(s.safeParse({ ...ask, options: [{ id: 'a', label: 'A' }] }).success).toBe(false);
    expect(s.safeParse({ ...ask, options: Array.from({ length: 7 }, (_, i) => ({ id: `o${i}`, label: 'x' })) }).success).toBe(false);
    expect(s.safeParse({ ...ask, question: 'x'.repeat(401) }).success).toBe(false);
    expect(s.safeParse({ ...ask, kind: 'poll' }).success).toBe(false);
  });

  it("passes the database's refusal on, with the code", async () => {
    const { db } = recorder({ table: { agent_questions: { error: { message: 'a confirm question has exactly 2 options', code: '23514' } } } });
    await expect(tool('hq_ask_question').run(ctxOf(db), shape('hq_ask_question').parse({ ...ask, kind: 'confirm', options: ask.options }))).rejects.toMatchObject({ code: '23514' });
  });
});

describe('hq_list_questions', () => {
  it('unacknowledged answers = answered with no ack', async () => {
    const { db, calls } = recorder({ table: { agent_questions: { data: [{ id: ID }] } } });
    const out = await tool('hq_list_questions').run(ctxOf(db), shape('hq_list_questions').parse({ unacknowledged_answers: true }));
    expect(out).toEqual([{ id: ID }]);
    const ops = calls[0].ops;
    expect(ops).toContainEqual(['eq', ['status', 'answered']]);
    expect(ops).toContainEqual(['is', ['agent_ack_at', null]]);
    expect(ops).toContainEqual(['limit', [50]]);
  });

  it('overdue waiting = waiting and expires_at not after now', async () => {
    const { db, calls } = recorder({ table: { agent_questions: { data: [] } } });
    await tool('hq_list_questions').run(ctxOf(db), shape('hq_list_questions').parse({ overdue_waiting: true, limit: 5 }));
    expect(calls[0].ops).toContainEqual(['eq', ['status', 'waiting']]);
    expect(calls[0].ops).toContainEqual(['lte', ['expires_at', '2026-12-23T10:00:00.000Z']]);
    expect(calls[0].ops).toContainEqual(['limit', [5]]);
  });

  it('one by id', async () => {
    const { db, calls } = recorder({ table: { agent_questions: { data: [] } } });
    await tool('hq_list_questions').run(ctxOf(db), shape('hq_list_questions').parse({ id: ID }));
    expect(calls[0].ops).toContainEqual(['eq', ['id', ID]]);
  });

  it('is read-only and a read error is reported', async () => {
    expect(tool('hq_list_questions').readOnly).toBe(true);
    const { db } = recorder({ table: { agent_questions: { error: { message: 'boom' } } } });
    await expect(tool('hq_list_questions').run(ctxOf(db), {})).rejects.toThrow('list questions: boom');
  });
});

describe('hq_answer_question', () => {
  it("always sends via 'telegram' and returns the database's result, success or conflict", async () => {
    const win = { ok: true, status: 'answered', row: { id: ID } };
    const lose = { ok: false, reason: 'already_answered', row: { id: ID, answered_via: 'hq' } };
    for (const result of [win, lose]) {
      const { db, calls } = recorder({ rpc: { hq_answer_question: { data: result } } });
      const out = await tool('hq_answer_question').run(ctxOf(db), shape('hq_answer_question').parse({ id: ID, option: 'move' }));
      expect(out).toEqual(result);
      expect(rpcArgs(calls, 'hq_answer_question')).toEqual({ p_id: ID, p_option: 'move', p_text: null, p_via: 'telegram' });
    }
  });

  it('sends free text and cannot send a via of its own', async () => {
    const { db, calls } = recorder({ rpc: { hq_answer_question: { data: { ok: true } } } });
    const parsed = shape('hq_answer_question').parse({ id: ID, text: 'Tuesday', via: 'hq' });
    expect(parsed).not.toHaveProperty('via');
    await tool('hq_answer_question').run(ctxOf(db), parsed);
    expect(rpcArgs(calls, 'hq_answer_question')).toEqual({ p_id: ID, p_option: null, p_text: 'Tuesday', p_via: 'telegram' });
  });

  it('raises the database error (bad option, text not allowed)', async () => {
    const { db } = recorder({ rpc: { hq_answer_question: { error: { message: 'bad_option', code: 'P0001' } } } });
    await expect(tool('hq_answer_question').run(ctxOf(db), { id: ID, option: 'zzz' })).rejects.toThrow('answer question: bad_option');
  });

  it('a refused caller says not available', async () => {
    const { db } = recorder({ rpc: { hq_answer_question: { error: { message: 'not allowed', code: '42501' } } } });
    await expect(tool('hq_answer_question').run(ctxOf(db), { id: ID, option: 'a' })).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('ack, cancel, expire', () => {
  it('ack calls hq_question_ack', async () => {
    const { db, calls } = recorder({});
    expect(await tool('hq_question_ack').run(ctxOf(db), { id: ID })).toEqual({ ok: true, id: ID });
    expect(rpcArgs(calls, 'hq_question_ack')).toEqual({ p_id: ID });
  });

  it('cancel returns the database result and is marked destructive', async () => {
    const { db } = recorder({ rpc: { hq_question_cancel: { data: { ok: false, reason: 'already_answered', row: { id: ID } } } } });
    expect(await tool('hq_question_cancel').run(ctxOf(db), { id: ID })).toMatchObject({ ok: false, reason: 'already_answered' });
    expect(tool('hq_question_cancel').destructive).toBe(true);
  });

  it('expire returns the count, also when it is a string', async () => {
    expect(await tool('hq_expire_questions').run(ctxOf(recorder({ rpc: { hq_expire_questions: { data: 3 } } }).db), {})).toEqual({ expired: 3 });
    expect(await tool('hq_expire_questions').run(ctxOf(recorder({ rpc: { hq_expire_questions: { data: '2' } } }).db), {})).toEqual({ expired: 2 });
    expect(await tool('hq_expire_questions').run(ctxOf(recorder({ rpc: { hq_expire_questions: { data: null } } }).db), {})).toEqual({ expired: 0 });
  });
});

describe('hq_questions_nudges', () => {
  it('with no input only reads what is due, and marks nothing', async () => {
    const { db, calls } = recorder({ rpc: { hq_questions_due_nudge: { data: [{ id: ID }] } } });
    expect(await tool('hq_questions_nudges').run(ctxOf(db), {})).toEqual([{ id: ID }]);
    expect(calls.map((c) => c.name)).toEqual(['hq_questions_due_nudge']);
  });

  it('mark_sent marks each id first, then returns what is still due', async () => {
    const other = '33333333-3333-4333-8333-333333333333';
    const { db, calls } = recorder({ rpc: { hq_questions_due_nudge: { data: [] } } });
    await tool('hq_questions_nudges').run(ctxOf(db), shape('hq_questions_nudges').parse({ mark_sent: [ID, other] }));
    expect(calls.map((c) => c.name)).toEqual(['hq_question_mark_nudged', 'hq_question_mark_nudged', 'hq_questions_due_nudge']);
    expect(calls.slice(0, 2).map((c) => c.ops[0][1][0])).toEqual([{ p_id: ID }, { p_id: other }]);
  });

  it('a failed mark stops before the read, so nothing is reported as sent that was not recorded', async () => {
    const { db, calls } = recorder({ rpc: { hq_question_mark_nudged: { error: { message: 'boom' } } } });
    await expect(tool('hq_questions_nudges').run(ctxOf(db), { mark_sent: [ID] })).rejects.toThrow('mark question nudged: boom');
    expect(calls.map((c) => c.name)).toEqual(['hq_question_mark_nudged']);
  });
});

describe('hq_question_set_telegram', () => {
  it('updates both ids on the row', async () => {
    const { db, calls } = recorder({ table: { agent_questions: { data: [{ id: ID }] } } });
    expect(await tool('hq_question_set_telegram').run(ctxOf(db), { id: ID, chat_id: 123, message_id: 77 })).toEqual({ ok: true, id: ID });
    expect(opArgs(calls[0], 'update')![0]).toEqual({ telegram_chat_id: 123, telegram_message_id: 77 });
    expect(calls[0].ops).toContainEqual(['eq', ['id', ID]]);
  });

  it('zero rows touched is an error, not success', async () => {
    const { db } = recorder({ table: { agent_questions: { data: [] } } });
    await expect(tool('hq_question_set_telegram').run(ctxOf(db), { id: ID, chat_id: 1, message_id: 2 })).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('hq_save_daily_plan', () => {
  it('resolves the owner and sends a ready plan', async () => {
    const { db, calls } = recorder({ table: { people: { data: [{ id: OWNER }] } }, rpc: { hq_save_daily_plan: { data: { id: ID, status: 'ready' } } } });
    const out = await tool('hq_save_daily_plan').run(ctxOf(db), shape('hq_save_daily_plan').parse({ date: '2026-12-23', status: 'ready', body: 'Light day.\n\nShip the proposal.', error: 'ignored', sources: ['tasks', 'calendar'] }));
    expect(out).toEqual({ id: ID, status: 'ready' });
    expect(rpcArgs(calls, 'hq_save_daily_plan')).toEqual({ p_person: OWNER, p_date: '2026-12-23', p_status: 'ready', p_body: 'Light day.\n\nShip the proposal.', p_error: null, p_sources: ['tasks', 'calendar'], p_by: 'aziz-si' });
  });

  it('a failed plan sends the reason and no body', async () => {
    const { db, calls } = recorder({ rpc: { hq_save_daily_plan: { data: { status: 'failed' } } } });
    await tool('hq_save_daily_plan').run(ctxOf(db), shape('hq_save_daily_plan').parse({ date: '2026-12-23', status: 'failed', body: 'x', error: 'calendar did not answer', person_id: OWNER, by: 'claude' }));
    expect(rpcArgs(calls, 'hq_save_daily_plan')).toEqual({ p_person: OWNER, p_date: '2026-12-23', p_status: 'failed', p_body: null, p_error: 'calendar did not answer', p_sources: [], p_by: 'claude' });
    expect(calls.some((c) => c.kind === 'from')).toBe(false); // an explicit person needs no owner lookup
  });

  it('rejects a bad date, an unknown status and an oversized body at the schema', () => {
    const s = shape('hq_save_daily_plan');
    expect(s.safeParse({ date: '23-12-2026', status: 'ready', body: 'x' }).success).toBe(false);
    expect(s.safeParse({ date: '2026-12-23', status: 'draft' }).success).toBe(false);
    expect(s.safeParse({ date: '2026-12-23', status: 'ready', body: 'x'.repeat(4001) }).success).toBe(false);
  });

  it('no owner row is an error', async () => {
    const { db } = recorder({ table: { people: { data: [] } } });
    await expect(tool('hq_save_daily_plan').run(ctxOf(db), { date: '2026-12-23', status: 'ready', body: 'x' })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('an error from the database comes through as HqError', async () => {
    const { db } = recorder({ table: { people: { data: [{ id: OWNER }] } }, rpc: { hq_save_daily_plan: { error: { message: 'person_not_owner', code: 'P0001' } } } });
    const p = tool('hq_save_daily_plan').run(ctxOf(db), { date: '2026-12-23', status: 'ready', body: 'x' });
    await expect(p).rejects.toBeInstanceOf(HqError);
  });
});
