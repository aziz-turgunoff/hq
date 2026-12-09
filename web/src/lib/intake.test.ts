import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IntakeProposal, IntakeRun } from '../../../shared/intake';

// A recording stand-in for the supabase client (same style as data.test.ts): each query chain logs
// its calls and resolves to the next queued reply for that table or rpc.
type Call = { table: string; ops: [string, unknown[]][] };
const calls: Call[] = [];
const replies: Record<string, { data?: unknown; error?: unknown; count?: number | null }[]> = {};
// A reply computed from the finished call (its filters), for tests that must not rely on call order.
let replyBy: ((call: Call) => { data?: unknown; error?: unknown; count?: number | null }) | null = null;

function chain(table: string, initial: [string, unknown[]][] = []) {
  const call: Call = { table, ops: [...initial] };
  calls.push(call);
  const reply = () => (replyBy ? replyBy(call) : (replies[table]?.shift() ?? { data: [], error: null }));
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'update', 'eq', 'in', 'gte', 'order', 'limit', 'maybeSingle']) {
    q[op] = (...args: unknown[]) => {
      call.ops.push([op, args]);
      return q;
    };
  }
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(reply()).then(res, rej);
  return q;
}

vi.mock('./supabase', () => ({
  supabase: {
    from: (t: string) => chain(t),
    rpc: (fn: string, args: unknown) => chain(`rpc:${fn}`, [['rpc', [fn, args]]]),
  },
}));

const {
  listOpenProposals,
  acceptProposal,
  dismissProposal,
  lastRun,
  decisionStats,
  audienceOf,
  lastRunState,
  overridesFromTask,
} = await import('./intake');
const { DataError } = await import('./data');

beforeEach(() => {
  calls.length = 0;
  replyBy = null;
  for (const k of Object.keys(replies)) delete replies[k];
});

const ops = (c: Call) => c.ops.map(([op]) => op);

function card(over: Partial<IntakeProposal> = {}): IntakeProposal {
  return {
    id: 'c1',
    run_id: null,
    kind: 'new_task',
    status: 'open',
    fingerprint: 'fp',
    summary: 's',
    reason: 'r',
    confidence: 'high',
    project_guess: false,
    payload: {},
    baseline: null,
    evidence: [],
    first_seen: '2026-12-09T00:00:00Z',
    last_seen: '2026-12-09T00:00:00Z',
    decided_at: null,
    dismiss_reason: null,
    applied_table: null,
    applied_id: null,
    ...over,
  };
}

function run(over: Partial<IntakeRun> = {}): IntakeRun {
  return {
    id: 'r1',
    trigger: 'schedule',
    started_at: '2026-12-09T07:00:00Z',
    finished_at: '2026-12-09T07:05:00Z',
    window_from: '2026-12-08T07:00:00Z',
    window_to: '2026-12-09T07:00:00Z',
    status: 'ok',
    counts: {},
    held_back: null,
    error: null,
    actor: 'aziz-si',
    ...over,
  };
}

describe('listOpenProposals', () => {
  it('reads open cards, newest first_seen first', async () => {
    const rows = [card({ id: 'a' }), card({ id: 'b' })];
    replies.intake_proposals = [{ data: rows, error: null }];
    expect(await listOpenProposals()).toBe(rows);
    expect(calls[0].table).toBe('intake_proposals');
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['eq', ['status', 'open']],
      ['order', ['first_seen', { ascending: false }]],
    ]);
  });

  it('throws DataError with the Postgres code on failure', async () => {
    replies.intake_proposals = [{ data: null, error: { message: 'boom', code: '42P01' } }];
    const err = await listOpenProposals().catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('42P01');
  });
});

describe('acceptProposal', () => {
  it('accept_calls_rpc_once', async () => {
    replies['rpc:hq_intake_accept'] = [{ data: { table: 'tasks', id: 't9' }, error: null }];
    const out = await acceptProposal('c1', { title: 'X' }, true);
    expect(out).toEqual({ table: 'tasks', id: 't9' });
    expect(calls).toHaveLength(1);
    expect(calls[0].ops[0]).toEqual([
      'rpc',
      ['hq_intake_accept', { p_id: 'c1', p_overrides: { title: 'X' }, p_confirm_changed: true }],
    ]);
  });

  it('defaults: no overrides, no confirmation', async () => {
    replies['rpc:hq_intake_accept'] = [{ data: { table: 'projects', id: 'p1' }, error: null }];
    await acceptProposal('c1');
    expect(calls[0].ops[0][1]).toEqual(['hq_intake_accept', { p_id: 'c1', p_overrides: {}, p_confirm_changed: false }]);
  });

  it('accept_maps_errors', async () => {
    for (const code of ['already_decided', 'not_found', 'already_done', 'changed_since', 'bad_override']) {
      replies['rpc:hq_intake_accept'] = [{ data: null, error: { message: code, code: 'P0001' } }];
      const err = await acceptProposal('c1').catch((e) => e);
      expect(err).toBeInstanceOf(DataError);
      expect(err.code).toBe(code);
    }
  });

  it('accept_maps_forbidden_and_unknown_errors_to_codes', async () => {
    replies['rpc:hq_intake_accept'] = [{ data: null, error: { message: 'not allowed', code: '42501' } }];
    expect(((await acceptProposal('c1').catch((e) => e)) as InstanceType<typeof DataError>).code).toBe('forbidden');
    // raw Postgres errors for bad values (invalid uuid, date, check) all become one generic code
    for (const pg of ['22P02', '22007', '23514']) {
      replies['rpc:hq_intake_accept'] = [{ data: null, error: { message: 'invalid input syntax', code: pg } }];
      const err = await acceptProposal('c1').catch((e) => e);
      expect(err).toBeInstanceOf(DataError);
      expect(err.code).toBe('failed');
    }
    // a network-style error with no code is generic too
    replies['rpc:hq_intake_accept'] = [{ data: null, error: { message: 'Failed to fetch' } }];
    expect(((await acceptProposal('c1').catch((e) => e)) as InstanceType<typeof DataError>).code).toBe('failed');
  });

  it('an empty answer is a generic failure, never success', async () => {
    replies['rpc:hq_intake_accept'] = [{ data: null, error: null }];
    const err = await acceptProposal('c1').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('failed');
  });
});

describe('dismissProposal', () => {
  it('updates status, decided_at, reason, only while open', async () => {
    replies.intake_proposals = [{ data: [{ id: 'c1' }], error: null }];
    await dismissProposal('c1', 'later');
    const [call] = calls;
    expect(ops(call)).toEqual(['update', 'eq', 'eq', 'select']);
    const patch = call.ops[0][1][0] as Record<string, unknown>;
    expect(patch).toMatchObject({ status: 'dismissed', dismiss_reason: 'later' });
    expect(typeof patch.decided_at).toBe('string');
    expect(Number.isNaN(Date.parse(patch.decided_at as string))).toBe(false);
    expect(call.ops[1][1]).toEqual(['id', 'c1']);
    expect(call.ops[2][1]).toEqual(['status', 'open']);
  });

  it('no reason sends null', async () => {
    replies.intake_proposals = [{ data: [{ id: 'c1' }], error: null }];
    await dismissProposal('c1');
    expect((calls[0].ops[0][1][0] as Record<string, unknown>).dismiss_reason).toBeNull();
  });

  it('dismiss_zero_rows_is_not_found', async () => {
    replies.intake_proposals = [{ data: [], error: null }];
    const err = await dismissProposal('c1').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('not_found');
  });

  it('passes a Postgres error through with its code', async () => {
    replies.intake_proposals = [{ data: null, error: { message: 'x', code: '23514' } }];
    expect(((await dismissProposal('c1').catch((e) => e)) as InstanceType<typeof DataError>).code).toBe('23514');
  });
});

describe('lastRun and decisionStats', () => {
  it('lastRun reads the latest ok or failed run by started_at', async () => {
    const r = run();
    replies.intake_runs = [{ data: r, error: null }];
    expect(await lastRun()).toBe(r);
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['in', ['status', ['ok', 'failed']]],
      ['order', ['started_at', { ascending: false }]],
      ['limit', [1]],
      ['maybeSingle', []],
    ]);
  });

  it('lastRun is null when there is none', async () => {
    replies.intake_runs = [{ data: null, error: null }];
    expect(await lastRun()).toBeNull();
  });

  it('decisionStats counts accepted and dismissed since a time, each reply tied to its status filter', async () => {
    const since = '2026-11-09T00:00:00Z';
    const byStatus: Record<string, number> = { accepted: 18, dismissed: 6 };
    replyBy = (call) => {
      const status = call.ops.find(([op, a]) => op === 'eq' && a[0] === 'status')?.[1][1] as string;
      return { count: byStatus[status] ?? -1, error: null };
    };
    const out = await decisionStats(since);
    expect(out).toEqual({ accepted: 18, dismissed: 6 });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.table).toBe('intake_proposals');
      expect(c.ops[0]).toEqual(['select', ['id', { count: 'exact', head: true }]]);
      expect(c.ops.find(([op]) => op === 'gte')?.[1]).toEqual(['decided_at', since]);
    }
    const statuses = calls.map((c) => c.ops.find(([op]) => op === 'eq')?.[1]);
    expect(statuses).toContainEqual(['status', 'accepted']);
    expect(statuses).toContainEqual(['status', 'dismissed']);
  });

  it('decisionStats treats a null count as 0', async () => {
    replies.intake_proposals = [{ count: null, error: null }, { count: null, error: null }];
    expect(await decisionStats('2026-11-09T00:00:00Z')).toEqual({ accepted: 0, dismissed: 0 });
  });
});

const projects = [
  { id: 'p1', name: 'Kadr' },
  { id: 'p2', name: 'HQ' },
];
const people = [
  { id: 'me', name: 'Azizbek', is_owner: true },
  { id: 'isl', name: 'Islombek' },
  { id: 'bob', name: 'Bobur' },
  { id: 'zed', name: 'Zafar' },
];
const members = [
  { project_id: 'p1', person_id: 'bob', role: 'member' as const },
  { project_id: 'p1', person_id: 'isl', role: 'cofounder' as const },
  { project_id: 'p1', person_id: 'me', role: 'cofounder' as const },
  { project_id: 'p2', person_id: 'zed', role: 'member' as const },
];

describe('audienceOf', () => {
  it('audience_only_you_without_project', () => {
    expect(audienceOf(card({ payload: { title: 'T' } }), projects, members, people)).toEqual({ kind: 'only_you' });
    expect(audienceOf(card({ payload: { title: 'T', project_id: null } }), projects, members, people)).toEqual({ kind: 'only_you' });
  });

  it('only_you for new_project and for a task assigned to the owner or nobody', () => {
    expect(audienceOf(card({ kind: 'new_project', payload: { name: 'N' } }), projects, members, people)).toEqual({ kind: 'only_you' });
    expect(audienceOf(card({ payload: { title: 'T', assignee_id: null, waiting_flag: true } }), projects, members, people)).toEqual({ kind: 'only_you' });
    expect(audienceOf(card({ payload: { title: 'T', assignee_id: 'me' } }), projects, members, people)).toEqual({ kind: 'only_you' });
  });

  it('audience_lists_members_cofounder_first', () => {
    const out = audienceOf(card({ payload: { title: 'T', project_id: 'p1' } }), projects, members, people);
    expect(out).toEqual({ kind: 'people', names: ['Islombek', 'Bobur'] });
  });

  it('project with no other members is only_you', () => {
    const out = audienceOf(card({ payload: { title: 'T', project_id: 'p3' } }), projects, members, people);
    expect(out).toEqual({ kind: 'only_you' });
  });

  it('audience_includes_assignee_outside_project', () => {
    const out = audienceOf(card({ payload: { title: 'T', project_id: 'p1', assignee_id: 'zed' } }), projects, members, people);
    expect(out).toEqual({ kind: 'people', names: ['Islombek', 'Bobur', 'Zafar'] });
  });

  it('assignee already a member is not listed twice', () => {
    const out = audienceOf(card({ payload: { title: 'T', project_id: 'p1', assignee_id: 'bob' } }), projects, members, people);
    expect(out).toEqual({ kind: 'people', names: ['Islombek', 'Bobur'] });
  });

  it('assignee outside the project with no project at all is still shown', () => {
    const out = audienceOf(card({ payload: { title: 'T', assignee_id: 'zed' } }), projects, members, people);
    expect(out).toEqual({ kind: 'people', names: ['Zafar'] });
  });

  it('an unknown person is shown by id, never dropped', () => {
    const out = audienceOf(card({ payload: { title: 'T', assignee_id: 'ghost' } }), projects, members, people);
    expect(out).toEqual({ kind: 'people', names: ['ghost'] });
  });

  it('without is_owner info the owner is listed too (more, never fewer)', () => {
    const noFlags = people.map(({ id, name }) => ({ id, name }));
    const out = audienceOf(card({ payload: { title: 'T', project_id: 'p1' } }), projects, members, noFlags);
    expect(out).toEqual({ kind: 'people', names: ['Islombek', 'Azizbek', 'Bobur'] });
  });

  it('uppercase project_id still lists the project members, cofounder first', () => {
    const out = audienceOf(card({ payload: { title: 'T', project_id: 'P1' } }), projects, members, people);
    expect(out).toEqual({ kind: 'people', names: ['Islombek', 'Bobur'] });
  });

  it('uppercase member, assignee and people ids match case-insensitively; no duplicates; owner excluded', () => {
    const upMembers = [
      { project_id: 'P1', person_id: 'BOB', role: 'member' as const },
      { project_id: 'p1', person_id: 'ISL', role: 'cofounder' as const },
      { project_id: 'p1', person_id: 'Me', role: 'cofounder' as const },
    ];
    const upPeople = [
      { id: 'ME', name: 'Azizbek', is_owner: true },
      { id: 'Isl', name: 'Islombek' },
      { id: 'bob', name: 'Bobur' },
    ];
    // assignee in another case than the member row: listed once
    expect(audienceOf(card({ payload: { title: 'T', project_id: 'p1', assignee_id: 'bob' } }), projects, upMembers, upPeople)).toEqual({
      kind: 'people',
      names: ['Islombek', 'Bobur'],
    });
    // uppercase owner assignee is excluded on the lowercased match
    expect(audienceOf(card({ payload: { title: 'T', assignee_id: 'ME' } }), projects, upMembers, upPeople)).toEqual({ kind: 'only_you' });
    // uppercase assignee next to a lowercase member row is not listed twice
    expect(audienceOf(card({ payload: { title: 'T', project_id: 'p1', assignee_id: 'BOB' } }), projects, members, people)).toEqual({
      kind: 'people',
      names: ['Islombek', 'Bobur'],
    });
  });

  // hq_can_see_board (001): the owner, a project member, or anyone assigned a visibility='board' task in the
  // project sees every task of it, so such a holder sees a card's task too.
  describe('holders of a board-visibility task in the project see it as well', () => {
    const board = (id: string, project_id: string | null, assignee_id: string | null, visibility: string) => ({ id, project_id, assignee_id, visibility });

    it('a new task in a project lists them after the members', () => {
      const tasks = [board('t1', 'p2', 'bob', 'board')];
      const c = card({ payload: { title: 'T', project_id: 'p2' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Zafar', 'Bobur'] });
    });

    it('a holder who is already a member is not listed twice', () => {
      const tasks = [board('t1', 'p1', 'bob', 'board'), board('t2', 'p1', 'isl', 'board')];
      const c = card({ payload: { title: 'T', project_id: 'p1' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Islombek', 'Bobur'] });
    });

    it('only visibility board counts, only in this project, only with an assignee, never the owner', () => {
      const tasks = [
        board('t1', 'p2', 'bob', 'task'), // sees that one task only
        board('t2', 'p1', 'bob', 'board'), // another project
        board('t3', 'p2', null, 'board'), // nobody holds it
        board('t4', 'p2', 'me', 'board'), // the owner is never "someone else"
        board('t5', null, 'bob', 'board'), // no project
      ];
      const c = card({ payload: { title: 'T', project_id: 'p2' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Zafar'] });
    });

    it('a project with no members but a board holder is not only_you', () => {
      const tasks = [board('t1', 'p3', 'bob', 'board')];
      const c = card({ payload: { title: 'T', project_id: 'p3' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Bobur'] });
    });

    it('matches ids case-insensitively and counts a done task too', () => {
      const tasks = [{ id: 'T1', project_id: 'P3', assignee_id: 'BOB', visibility: 'board', status: 'done' }];
      const c = card({ payload: { title: 'T', project_id: 'p3' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Bobur'] });
    });

    it('applies to mark_done and set_status through the target task project', () => {
      const tasks = [board('t1', 'p2', 'zed', 'task'), board('t2', 'p2', 'bob', 'board')];
      const c = card({ kind: 'mark_done', payload: { task_id: 't1' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Zafar', 'Bobur'] });
    });

    it('a card with no project is unaffected by board holders elsewhere', () => {
      const tasks = [board('t1', 'p1', 'bob', 'board')];
      expect(audienceOf(card({ payload: { title: 'T' } }), projects, members, people, tasks)).toEqual({ kind: 'only_you' });
    });

    it('a task passed without visibility is treated as board-visible (more people, never fewer)', () => {
      const tasks = [{ id: 't1', project_id: 'p2', assignee_id: 'bob' }];
      const c = card({ payload: { title: 'T', project_id: 'p2' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Zafar', 'Bobur'] });
    });
  });

  describe('mark_done and set_status take project and assignee from the target task', () => {
    const tasks = [
      { id: 't1', project_id: 'p1', assignee_id: 'zed' },
      { id: 't2', project_id: null, assignee_id: null },
      { id: 't3', project_id: null, assignee_id: 'bob' },
    ];

    it('uses the target task', () => {
      const c = card({ kind: 'mark_done', payload: { task_id: 't1' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Islombek', 'Bobur', 'Zafar'] });
    });

    it('matches the task id case-insensitively and works for set_status', () => {
      const c = card({ kind: 'set_status', payload: { task_id: 'T3', status: 'doing' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Bobur'] });
    });

    it('an uppercase target task_id resolves against tasks', () => {
      const c = card({ kind: 'mark_done', payload: { task_id: 'T1' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'people', names: ['Islombek', 'Bobur', 'Zafar'] });
      const upTasks = [{ id: 'T2', project_id: 'P1', assignee_id: null }];
      const c2 = card({ kind: 'set_status', payload: { task_id: 't2', status: 'todo' } });
      expect(audienceOf(c2, projects, members, people, upTasks)).toEqual({ kind: 'people', names: ['Islombek', 'Bobur'] });
    });

    it('a personal unassigned task is only_you', () => {
      const c = card({ kind: 'mark_done', payload: { task_id: 't2' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'only_you' });
    });

    it('a target task that is not in the list is unknown, never only_you', () => {
      const c = card({ kind: 'mark_done', payload: { task_id: 'nope' } });
      expect(audienceOf(c, projects, members, people, tasks)).toEqual({ kind: 'unknown' });
      expect(audienceOf(c, projects, members, people)).toEqual({ kind: 'unknown' });
    });
  });
});

describe('lastRunState', () => {
  const now = new Date('2026-12-09T12:00:00Z');
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

  it('last_run_state_cases', () => {
    expect(lastRunState(null, now)).toBe('none');
    expect(lastRunState(run({ started_at: hoursAgo(5), finished_at: hoursAgo(5) }), now)).toBe('ok');
    expect(lastRunState(run({ started_at: hoursAgo(37), finished_at: hoursAgo(37) }), now)).toBe('stale');
    expect(lastRunState(run({ status: 'failed', started_at: hoursAgo(1), finished_at: hoursAgo(1) }), now)).toBe('failed');
  });

  it('36 hours exactly is still ok; just over is stale', () => {
    expect(lastRunState(run({ started_at: hoursAgo(36), finished_at: hoursAgo(36) }), now)).toBe('ok');
    expect(lastRunState(run({ started_at: hoursAgo(36.01), finished_at: hoursAgo(36.01) }), now)).toBe('stale');
  });

  it('a run with no finished_at is aged by started_at', () => {
    expect(lastRunState(run({ started_at: hoursAgo(40), finished_at: null }), now)).toBe('stale');
  });
});

describe('overridesFromTask', () => {
  it('overrides_only_whitelisted', () => {
    const out = overridesFromTask({
      title: 'T',
      notes: null,
      project_id: 'p1',
      area: 'other',
      due_date: null,
      assignee_id: null,
      waiting_flag: false,
      // extra keys a sheet might hand over must never leak through
      ...({ status: 'done', id: 'x', task_id: 'evil', position: 1 } as object),
    });
    expect(Object.keys(out).sort()).toEqual(['area', 'assignee_id', 'due_date', 'notes', 'project_id', 'title', 'waiting_flag']);
    expect(out).toEqual({
      title: 'T',
      notes: null,
      project_id: 'p1',
      area: 'other',
      due_date: null,
      assignee_id: null,
      waiting_flag: false,
    });
  });

  it('omits undefined values but keeps explicit null and false', () => {
    const out = overridesFromTask({ title: 'T', assignee_id: null, waiting_flag: false } as never);
    expect(out).toEqual({ title: 'T', assignee_id: null, waiting_flag: false });
    expect('notes' in out).toBe(false);
  });

  it("coerces '' to null for notes, due_date, project_id and assignee_id; the assignee key stays explicit", () => {
    const out = overridesFromTask({
      title: 'T',
      notes: '',
      project_id: '',
      area: 'other',
      due_date: '',
      assignee_id: '',
      waiting_flag: true,
    });
    expect(out).toEqual({ title: 'T', notes: null, project_id: null, area: 'other', due_date: null, assignee_id: null, waiting_flag: true });
    expect('assignee_id' in out).toBe(true);
  });
});
