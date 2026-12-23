import { describe, expect, it } from 'vitest';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { createBrainSearch, safeEnv, type BrainClientLike } from './brain';
import {
  TOOLS,
  HOSTED_TOOL_NAMES,
  HqError,
  addComment,
  addMoney,
  configFromEnv,
  createHqClient,
  deleteMoney,
  deleteProject,
  deleteTask,
  getProject,
  listPeople,
  listTasks,
  makeRateFetcher,
  upsertProject,
  moneySummary,
  moveTask,
  overdue,
  today,
  upsertTask,
  type HqContext,
} from './hq';
import { fakeDb, type Call, type Deny, type Row, type Uniques } from './fakeDb';

const OWNER ='11111111-1111-4111-8111-111111111111';
const SARDOR = '22222222-2222-4222-8222-222222222222';
const PROJ_PAYING = '33333333-3333-4333-8333-333333333333';
const PROJ_IDEA = '44444444-4444-4444-8444-444444444444';

const person = (id: string, name: string, is_owner = false): Row => ({
  id,
  name,
  telegram_username: name.toLowerCase(),
  language: 'ru',
  is_owner,
  active: true,
});

let n = 0;
const task = (over: Row): Row => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  project_id: null,
  title: 't',
  notes: null,
  area: 'other',
  status: 'todo',
  assignee_id: OWNER,
  visibility: 'task',
  due_date: null,
  money_flag: false,
  waiting_flag: false,
  position: 0,
  created_by: OWNER,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  done_at: null,
  repeat_rule: null,
  series_id: null,
  due_time: null,
  remind_minutes: null,
  source: 'owner',
  ...over,
});

function ctxOf(tables: Record<string, Row[]>, now = '2026-12-06T08:00:00Z', extra: Partial<HqContext> = {}, deny?: Deny, uniques?: Uniques) {
  const f = fakeDb(tables, deny, uniques);
  const ctx: HqContext = { db: f.db, now: () => new Date(now), rate: async () => 4200, viewer: { kind: 'service-owner' }, ...extra };
  return { ...f, ctx };
}

const plan = (task_id: string, person_id: string, do_on: string): Row => ({ task_id, person_id, do_on });
/** a person's plans as task id -> day (the owner's by default) */
const plansOf = (tables: Record<string, Row[]>, who = OWNER) =>
  Object.fromEntries((tables.task_plans ?? []).filter((p) => p.person_id === who).map((p) => [p.task_id as string, p.do_on as string]));
const planWrites = (calls: Call[]) => calls.filter((c) => c.table === 'task_plans' && c.op !== 'select');
/** the tasks / task_plans writes in order, as "table:op" */
const writeOrder = (calls: Call[]) => calls.filter((c) => (c.table === 'tasks' || c.table === 'task_plans') && c.op !== 'select').map((c) => `${c.table}:${c.op}`);

const basePeople = () => [person(OWNER, 'Azizbek', true), person(SARDOR, 'Sardor')];
const baseProjects = () => [
  { id: PROJ_PAYING, name: 'Uno', stage: 'paying' },
  { id: PROJ_IDEA, name: 'Side', stage: 'idea' },
];

// ---------------------------------------------------------------- tests

describe('hq_today', () => {
  it('today_returns_top3_ranked', async () => {
    const tasks = [
      task({ id: 'a', title: 'plain, undated' }),
      task({ id: 'b', title: 'due in 2 days', due_date: '2026-12-08' }),
      task({ id: 'c', title: 'money flag', money_flag: true, updated_at: '2026-11-10T00:00:00Z' }),
      task({ id: 'd', title: 'in a paying project', project_id: PROJ_PAYING, updated_at: '2026-11-05T00:00:00Z' }),
      task({ id: 'e', title: 'overdue', due_date: '2026-12-01' }),
      task({ id: 'f', title: 'done is never shown', status: 'done', money_flag: true }),
      task({ id: 'g', title: 'for Sardor, not mine', assignee_id: SARDOR }),
    ];
    const { ctx } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks });
    const r = await today(ctx);
    // tier 1 (money / paying) by oldest update: d (Nov 5) then c (Nov 10); then tier 3: overdue e.
    expect(r.top.map((t) => t.title)).toEqual(['in a paying project', 'money flag', 'overdue']);
    expect(r.top).toHaveLength(3);
    expect(r.day).toBe('2026-12-06');
    // R20: created by the owner, handed to someone else, not done
    expect(r.waiting.map((t) => [t.title, t.waiting_on])).toEqual([['for Sardor, not mine', 'Sardor']]);
  });
});

describe('hq_today board', () => {
  it('today_uses_plan_board', async () => {
    const tasks = [
      task({ id: 'm', title: 'pushed money', money_flag: true }),
      task({ id: 'p', title: 'plain' }),
      task({ id: 'x', title: 'later' }),
    ];
    const task_plans = [plan('m', OWNER, '2026-12-08'), plan('x', OWNER, '2026-12-30')];
    const { ctx } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks, task_plans });
    const r = await today(ctx);
    expect([...r.top, ...r.also].map((t) => t.title)).not.toContain('pushed money');
    expect(r.top.map((t) => t.title)).toEqual(['plain']);
    expect(r.days).toHaveLength(6);
    const d = r.days.find((x) => x.date === '2026-12-08')!;
    expect(d.items.map((t) => t.title)).toEqual(['pushed money']);
    expect(d.items[0].do_on).toBe('2026-12-08');
    expect(r.later.map((t) => t.title)).toEqual(['later']);
    expect(r.none).toEqual([]);
  });

  it('hq_today_returns_unassigned', async () => {
    const tasks = [
      task({ id: '00000000-0000-4000-8000-0000000000a1', title: 'unowned due today', project_id: PROJ_IDEA, assignee_id: null, due_date: '2026-12-06' }),
      task({ id: '00000000-0000-4000-8000-0000000000a2', title: 'unowned tomorrow', project_id: PROJ_IDEA, assignee_id: null, due_date: '2026-12-07' }),
      task({ id: '00000000-0000-4000-8000-0000000000a3', title: 'unowned undated', project_id: PROJ_IDEA, assignee_id: null }),
      task({ id: 'mine', title: 'mine tomorrow' }),
    ];
    const { ctx } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks, task_plans: [plan('mine', OWNER, '2026-12-07')] });
    const r = await today(ctx);
    expect(r.unassigned.map((t) => t.title).sort()).toEqual(['unowned due today', 'unowned tomorrow', 'unowned undated'].sort());
    expect(r.unassigned.find((t) => t.title === 'unowned tomorrow')!.day).toBe('2026-12-07');
    expect(r.unassigned.find((t) => t.title === 'unowned undated')!.day).toBeNull();
    expect(r.days.flatMap((d) => d.items).map((t) => t.title)).toEqual(['mine tomorrow']);
    expect(r.none).toEqual([]);
  });
});

describe('do_on and repeat_rule', () => {
  const existing = (over: Row, plans: Row[] = []) => {
    const t = task(over);
    return { t, ...ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [t], task_plans: plans }) };
  };

  it('upsert_task_repeat_validated', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [] });
    await expect(upsertTask(ctx, { title: 'x', repeat_rule: 'weekly:9' })).rejects.toThrow(/daily.*weekly:1,4.*monthly:N.*every:N/);
    await upsertTask(ctx, { title: 'x', repeat_rule: 'weekly:1,4' });
    expect(tables.tasks[0].repeat_rule).toBe('weekly:1,4');
    await upsertTask(ctx, { title: 'y', repeat_rule: 'weekly:4,1,4' });
    expect(tables.tasks[1].repeat_rule).toBe('weekly:1,4'); // canonical form is sent
  });

  it('repeat_rule null clears; series_id is never written', async () => {
    const { t, ctx, tables, calls } = existing({ repeat_rule: 'daily' });
    await upsertTask(ctx, { id: t.id as string, repeat_rule: null });
    expect(tables.tasks[0].repeat_rule).toBeNull();
    await upsertTask(ctx, { id: t.id as string, repeat_rule: 'every:3', ...({ series_id: 'zzz' } as object) });
    expect(JSON.stringify(calls.filter((c) => c.op !== 'select'))).not.toContain('series_id');
  });

  it('do_on is validated as a real date', async () => {
    const { ctx } = ctxOf({ people: basePeople(), tasks: [] });
    await expect(upsertTask(ctx, { title: 'x', do_on: '2026-02-31' })).rejects.toThrow(/real YYYY-MM-DD/);
  });

  it('do_on_rejected_on_friend_task', async () => {
    const { t, ctx, tables, calls } = existing({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    await expect(upsertTask(ctx, { id: t.id as string, do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
    expect(plansOf(tables)).toEqual({});
    // also on create, and for an unassigned project task
    await expect(upsertTask(ctx, { title: 'n', project_id: PROJ_PAYING, assignee_id: SARDOR, do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
    await expect(upsertTask(ctx, { title: 'n', project_id: PROJ_PAYING, do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
    await expect(moveTask(ctx, { id: t.id as string, status: 'doing', do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
    expect(writeOrder(calls)).toEqual([]);
  });

  it('do_on accepted on owner tasks and personal tasks; null always allowed', async () => {
    const { t, ctx, tables, calls } = existing({ project_id: PROJ_PAYING, assignee_id: OWNER });
    await upsertTask(ctx, { id: t.id as string, do_on: '2026-12-10' });
    expect(plansOf(tables)[t.id as string]).toBe('2026-12-10');
    // the owner id is sent explicitly: the service role has no hq_me()
    expect(planWrites(calls)[0]).toMatchObject({
      op: 'upsert',
      values: { task_id: t.id, person_id: OWNER, do_on: '2026-12-10' },
      options: { onConflict: 'task_id,person_id' },
    });
    await upsertTask(ctx, { id: t.id as string, do_on: '2026-12-11' }); // replaces, never a second row
    expect(tables.task_plans.filter((p) => p.task_id === t.id)).toHaveLength(1);
    expect(plansOf(tables)[t.id as string]).toBe('2026-12-11');
    await upsertTask(ctx, { title: 'personal', do_on: '2026-12-11' }); // personal -> owner
    expect(plansOf(tables)[tables.tasks[1].id as string]).toBe('2026-12-11');
    await moveTask(ctx, { id: t.id as string, status: 'doing', do_on: null });
    expect(plansOf(tables)[t.id as string]).toBeUndefined();
    await moveTask(ctx, { id: t.id as string, status: 'doing', do_on: '2026-12-12' });
    expect(plansOf(tables)[t.id as string]).toBe('2026-12-12');
  });

  it('do_on is judged on the task after the change (reassign in the same call)', async () => {
    const { t, ctx } = existing({ project_id: PROJ_PAYING, assignee_id: OWNER });
    await expect(upsertTask(ctx, { id: t.id as string, assignee_id: SARDOR, do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
  });

  it('do_on never goes into a tasks write', async () => {
    const { t, ctx, calls } = existing({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    await upsertTask(ctx, { id: t.id as string, assignee_id: OWNER, do_on: '2026-12-10', title: 'renamed' });
    await upsertTask(ctx, { title: 'created', do_on: '2026-12-11' });
    await moveTask(ctx, { id: t.id as string, status: 'doing', project_id: null, do_on: '2026-12-12' });
    await moveTask(ctx, { id: t.id as string, status: 'done', do_on: null });
    const bodies = calls.filter((c) => c.table === 'tasks' && (c.op === 'insert' || c.op === 'update')).map((c) => c.values);
    expect(bodies.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(bodies)).not.toContain('do_on');
  });

  it('do_on null on a friend task leaves their plan', async () => {
    const t = task({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    const { ctx, tables, calls } = ctxOf({
      people: basePeople(),
      projects: baseProjects(),
      tasks: [t],
      task_plans: [plan(t.id as string, SARDOR, '2026-12-08')],
    });
    await expect(upsertTask(ctx, { id: t.id as string, do_on: null })).resolves.toMatchObject({ id: t.id, do_on: null });
    // no tasks write at all: the body is empty apart from do_on
    expect(calls.filter((c) => c.table === 'tasks' && c.op !== 'select')).toEqual([]);
    // the only plan write deletes the owner's own row (a no-op here), never Sardor's
    const writes = planWrites(calls);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ op: 'delete', eq: { task_id: t.id, person_id: OWNER } });
    expect(plansOf(tables, SARDOR)[t.id as string]).toBe('2026-12-08');
  });

  it('do_on alone writes the plan only, and an empty update is still "nothing to change"', async () => {
    const { t, ctx, tables, calls } = existing({ project_id: PROJ_PAYING, assignee_id: OWNER });
    const r = (await upsertTask(ctx, { id: t.id as string, do_on: '2026-12-10' })) as Row;
    expect(r.do_on).toBe('2026-12-10');
    expect(writeOrder(calls)).toEqual(['task_plans:upsert']);
    expect(plansOf(tables)[t.id as string]).toBe('2026-12-10');
    await expect(upsertTask(ctx, { id: t.id as string })).rejects.toThrow(/nothing to change/);
  });

  it('a plan-only update of an unknown task is not_found, and writes nothing', async () => {
    const { ctx, calls } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [], task_plans: [] });
    const unknown = '00000000-0000-4000-8000-0000000000ee';
    for (const do_on of [null, '2026-12-10']) {
      const err = await upsertTask(ctx, { id: unknown, do_on }).then(
        () => null,
        (e: unknown) => e as HqError,
      );
      expect(err).toBeInstanceOf(HqError);
      expect(err?.code).toBe('not_found');
      expect(err?.message).toMatch(/no task with id/);
      expect(err?.message).not.toMatch(/saved but not readable/);
    }
    expect(calls.filter((c) => c.op !== 'select')).toEqual([]);
  });

  it('a new task with do_on is inserted first, then planned', async () => {
    const { ctx, tables, calls } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [] });
    const r = (await upsertTask(ctx, { title: 'fresh', do_on: '2026-12-10' })) as Row;
    expect(writeOrder(calls)).toEqual(['tasks:insert', 'task_plans:upsert']);
    expect(plansOf(tables)[r.id as string]).toBe('2026-12-10');
    expect(r.do_on).toBe('2026-12-10');
  });
});

describe('plans survive the DB plan trigger (R-v2-11)', () => {
  const setup = (over: Row) => {
    const t = task(over);
    return { t, ...ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [t] }) };
  };

  it('move with a project change keeps the requested plan, written after the task', async () => {
    const { t, ctx, tables, calls } = setup({ project_id: null, assignee_id: OWNER });
    const r = await moveTask(ctx, { id: t.id as string, status: 'doing', project_id: PROJ_PAYING, do_on: '2026-12-10' });
    expect(r.do_on).toBe('2026-12-10');
    expect(plansOf(tables)[t.id as string]).toBe('2026-12-10');
    expect(writeOrder(calls)).toEqual(['tasks:update', 'task_plans:upsert']);
  });

  it('moveTask to personal with do_on', async () => {
    const { t, ctx, tables, calls } = setup({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    const r = await moveTask(ctx, { id: t.id as string, status: 'doing', project_id: null, do_on: '2026-12-12' });
    expect(writeOrder(calls)).toEqual(['tasks:update', 'task_plans:upsert']);
    expect(planWrites(calls)[0].values).toEqual({ task_id: t.id, person_id: OWNER, do_on: '2026-12-12' });
    expect(tables.tasks[0].assignee_id).toBe(OWNER);
    expect(r.do_on).toBe('2026-12-12');
  });

  it('move without a project change plans after one task write', async () => {
    const { t, ctx, calls } = setup({ project_id: PROJ_PAYING, assignee_id: OWNER });
    const r = await moveTask(ctx, { id: t.id as string, status: 'doing', do_on: '2026-12-11' });
    expect(r.do_on).toBe('2026-12-11');
    expect(writeOrder(calls)).toEqual(['tasks:update', 'task_plans:upsert']);
  });

  it('a move that gives no do_on writes no plan, and returns null when none exists', async () => {
    const { t, ctx, calls } = setup({ project_id: PROJ_PAYING, assignee_id: OWNER });
    const r = await moveTask(ctx, { id: t.id as string, status: 'doing' });
    expect(r.do_on).toBeNull();
    expect(writeOrder(calls)).toEqual(['tasks:update']);
  });

  it('do_on with reassignment writes the plan after the task', async () => {
    const { t, ctx, tables, calls } = setup({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    const r = (await upsertTask(ctx, { id: t.id as string, assignee_id: OWNER, do_on: '2026-12-12' })) as Row;
    expect(writeOrder(calls)).toEqual(['tasks:update', 'task_plans:upsert']);
    expect(calls.find((c) => c.table === 'tasks' && c.op === 'update')!.values).toEqual({ assignee_id: OWNER });
    expect(planWrites(calls)[0].values).toEqual({ task_id: t.id, person_id: OWNER, do_on: '2026-12-12' });
    expect(plansOf(tables)[t.id as string]).toBe('2026-12-12');
    expect(r.do_on).toBe('2026-12-12');
  });

  it('upsert to personal with do_on keeps it', async () => {
    const { t, ctx } = setup({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    const r = (await upsertTask(ctx, { id: t.id as string, project_id: null, do_on: '2026-12-10' })) as Row;
    expect(r.do_on).toBe('2026-12-10');
  });

  it('a task change that clears plans drops the old plan from what is returned', async () => {
    const t = task({ project_id: PROJ_PAYING, assignee_id: OWNER });
    const { ctx, tables } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [t], task_plans: [plan(t.id as string, OWNER, '2026-12-09')] });
    const r = (await upsertTask(ctx, { id: t.id as string, assignee_id: null })) as Row;
    expect(r.do_on).toBeNull();
    expect(plansOf(tables)).toEqual({});
  });

  // A db whose task_plans write fails: the task write before it has been saved.
  const failingPlans = (ctx: HqContext, op: 'upsert' | 'delete'): HqContext => {
    const real = ctx.db;
    const err = Promise.resolve({ data: null, error: { message: 'boom' } });
    const db = {
      from: (table: string) => {
        const b = real.from(table) as unknown as Record<string, unknown>;
        if (table !== 'task_plans') return b;
        return new Proxy(b, {
          get: (target, k) => (k === op ? (op === 'upsert' ? () => err : () => ({ eq: () => ({ eq: () => err }) })) : target[k as string]),
        });
      },
    } as unknown as typeof real;
    return { ...ctx, db };
  };

  it('a failing plan write after a saved task change says the change was already saved', async () => {
    const { t, ctx, tables } = setup({ project_id: PROJ_PAYING, assignee_id: SARDOR });
    const c2 = failingPlans(ctx, 'upsert');
    await expect(upsertTask(c2, { id: t.id as string, assignee_id: OWNER, do_on: '2026-12-10' })).rejects.toThrow(/the change was saved; setting do_on failed: .*boom/);
    expect(tables.tasks[0].assignee_id).toBe(OWNER);
    await expect(moveTask(c2, { id: t.id as string, status: 'doing', project_id: null, do_on: '2026-12-10' })).rejects.toThrow(/the change was saved; setting do_on failed/);
    await expect(moveTask(failingPlans(ctx, 'delete'), { id: t.id as string, status: 'done', do_on: null })).rejects.toThrow(/the change was saved; setting do_on failed: .*boom/);
    await expect(upsertTask(failingPlans(ctx, 'upsert'), { title: 'new', do_on: '2026-12-10' })).rejects.toThrow(/the change was saved; setting do_on failed/);
  });

  it('a plan-only change that fails does not claim anything was saved', async () => {
    const { t, ctx } = setup({ project_id: PROJ_PAYING, assignee_id: OWNER });
    const err = await upsertTask(failingPlans(ctx, 'upsert'), { id: t.id as string, do_on: '2026-12-10' }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/boom/);
    expect((err as Error).message).not.toMatch(/saved/);
  });

  it('a rejected do_on writes nothing', async () => {
    const { t, ctx, calls } = setup({ project_id: PROJ_PAYING, assignee_id: OWNER });
    await expect(upsertTask(ctx, { id: t.id as string, assignee_id: SARDOR, do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
    expect(writeOrder(calls)).toEqual([]);
  });
});

describe("only the owner's plans are read (spec 6.1)", () => {
  // Sardor holds w (owner made it: waiting) and planned it for the 8th; u is unassigned with a stale
  // plan of Sardor's; m is the owner's own, p his personal one, both planned by him.
  const rows = () => [
    task({ id: 'w', title: 'held by Sardor', project_id: PROJ_PAYING, assignee_id: SARDOR, due_date: '2026-12-01' }),
    task({ id: 'u', title: 'nobody holds it', project_id: PROJ_IDEA, assignee_id: null, due_date: '2026-12-09' }),
    task({ id: 'm', title: 'mine', project_id: PROJ_IDEA, assignee_id: OWNER, due_date: '2026-12-05' }),
    task({ id: 'p', title: 'personal', project_id: null, assignee_id: OWNER }),
  ];
  const plans = () => [plan('w', SARDOR, '2026-12-08'), plan('u', SARDOR, '2027-03-03'), plan('m', OWNER, '2026-12-08'), plan('p', OWNER, '2026-12-10')];
  const world = () => ({ people: basePeople(), projects: baseProjects(), tasks: rows(), task_plans: plans() });
  const doOnOf = (list: { id: unknown; do_on?: unknown }[], id: string) => list.find((t) => t.id === id)?.do_on;

  it("today shows only the owner's plans", async () => {
    const { ctx } = ctxOf({
      people: basePeople(),
      projects: baseProjects(),
      tasks: [
        // three money tasks fill the auto top 3, so the two below are placed by day, not ranked into it
        ...['a', 'b', 'c'].map((id) => task({ id, title: `money ${id}`, money_flag: true })),
        task({ id: 't1', title: 'planned by me', due_date: '2026-12-06' }),
        task({ id: 't2', title: 'planned by f1', due_date: '2026-12-08' }),
      ],
      task_plans: [plan('t1', OWNER, '2026-12-09'), plan('t2', SARDOR, '2026-12-06')],
    });
    const r = await today(ctx);
    // t1 is placed by his plan (the 9th), not by its due date (today)
    expect([...r.top, ...r.also].map((t) => t.title)).not.toContain('planned by me');
    const d9 = r.days.find((d) => d.date === '2026-12-09')!;
    expect(d9.items.map((t) => [t.title, t.do_on])).toEqual([['planned by me', '2026-12-09']]);
    // t2 shows no do_on and is placed by its due date (the 8th), not by f1's plan (today)
    const d8 = r.days.find((d) => d.date === '2026-12-08')!;
    expect(d8.items.map((t) => [t.title, t.do_on])).toEqual([['planned by f1', null]]);
    expect([...r.top, ...r.also].map((t) => t.title)).not.toContain('planned by f1');
  });

  it('hq_today: waiting and unassigned carry no do_on and are not placed by it', async () => {
    const { ctx } = ctxOf(world());
    const r = await today(ctx);
    expect(r.waiting.map((t) => [t.title, t.do_on])).toEqual([['held by Sardor', null]]);
    const u = r.unassigned.find((t) => t.title === 'nobody holds it')!;
    expect(u.do_on).toBeNull();
    expect(u.day).toBe('2026-12-09'); // its due date, not the stale plan
    const mine = r.days.flatMap((d) => d.items);
    expect(doOnOf(mine, 'm')).toBe('2026-12-08');
    expect(doOnOf(mine, 'p')).toBe('2026-12-10');
    expect(JSON.stringify(r)).not.toContain('2027-03-03'); // the stale plan of another appears nowhere
  });

  it('hq_overdue shows only the owner plan', async () => {
    const { ctx } = ctxOf(world());
    const r = await overdue(ctx);
    expect(r.overdue.map((t) => [t.id, t.do_on])).toEqual([['w', null], ['m', '2026-12-08']]);
  });

  it('hq_list_tasks and hq_get_project show only the owner plan', async () => {
    const { ctx } = ctxOf(world());
    const all = (await listTasks(ctx, {})) as { id: string; do_on: string | null }[];
    expect(Object.fromEntries(all.map((t) => [t.id, t.do_on]))).toEqual({ w: null, u: null, m: '2026-12-08', p: '2026-12-10' });
    const proj = await getProject(ctx, { id: PROJ_PAYING });
    expect((proj.tasks as { id: string; do_on: string | null }[]).map((t) => [t.id, t.do_on])).toEqual([['w', null]]);
  });

  it('plans are always read filtered by the owner id', async () => {
    const { ctx, calls } = ctxOf(world());
    await listTasks(ctx, {});
    const reads = calls.filter((c) => c.table === 'task_plans');
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((c) => c.op === 'select' && c.eq.person_id === OWNER)).toBe(true);
  });

  it('upsert and move return the row without the holder plan, and do not touch it', async () => {
    const w = task({ id: '00000000-0000-4000-8000-0000000000a1', project_id: PROJ_PAYING, assignee_id: SARDOR });
    const { ctx, tables, calls } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [w], task_plans: [plan(w.id as string, SARDOR, '2026-12-08')] });
    const r = (await upsertTask(ctx, { id: w.id as string, title: 'renamed' })) as Row;
    expect(r.title).toBe('renamed');
    expect(r.do_on).toBeNull();
    const m = await moveTask(ctx, { id: w.id as string, status: 'doing' });
    expect(m.do_on).toBeNull();
    // Sardor's plan itself is untouched: nothing wrote task_plans
    expect(plansOf(tables, SARDOR)[w.id as string]).toBe('2026-12-08');
    expect(planWrites(calls)).toEqual([]);
  });

  it('no tasks means no plan query', async () => {
    const { ctx, calls } = ctxOf({ tasks: [] });
    expect(await listTasks(ctx, {})).toHaveLength(0);
    expect(calls.map((c) => c.table)).toEqual(['tasks']);
  });

  it('plans are paged: one past the first page is still found', async () => {
    const filler = Array.from({ length: 1500 }, (_, i) => plan(`a${String(i).padStart(5, '0')}`, OWNER, '2026-12-20'));
    const { ctx, calls } = ctxOf({ people: basePeople(), tasks: [task({ id: 'zzz' })], task_plans: [...filler, plan('zzz', OWNER, '2026-12-09')] });
    const [t] = (await listTasks(ctx, {})) as { do_on: string | null }[];
    expect(t.do_on).toBe('2026-12-09');
    expect(calls.filter((c) => c.table === 'task_plans')).toHaveLength(2);
  });
});

describe('actor header', () => {
  it('actor_header_sent', async () => {
    const seen: { url: string; method: string; actor: string | null }[] = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : null;
      const headers = new Headers(init?.headers ?? req?.headers);
      seen.push({ url: String(req?.url ?? input), method: init?.method ?? req?.method ?? 'GET', actor: headers.get('x-hq-actor') });
      return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const db = createHqClient({ url: 'https://example.supabase.co', serviceKey: 'sb_secret_test', actor: 'aziz-si' }, fakeFetch);
    await listPeople({ db, now: () => new Date(), rate: async () => null, viewer: { kind: 'service-owner' } });
    await db.from('tasks').delete().eq('id', 'x').select('id');
    expect(seen.length).toBe(2);
    expect(seen.every((s) => s.actor === 'aziz-si')).toBe(true);
    expect(seen.map((s) => s.method)).toEqual(['GET', 'DELETE']);
  });
});

describe('hq_overdue', () => {
  it('overdue_uses_tashkent', async () => {
    // 20:00 UTC on 6 Dec is already 01:00 on 7 Dec in Tashkent.
    const tasks = [
      task({ id: 'yest', title: 'due the 6th', due_date: '2026-12-06', assignee_id: SARDOR }),
      task({ id: 'tod', title: 'due the 7th', due_date: '2026-12-07' }),
      task({ id: 'old', title: 'due the 1st', due_date: '2026-12-01', project_id: PROJ_IDEA }),
      task({ id: 'done', title: 'done and late', due_date: '2026-11-01', status: 'done' }),
      task({ id: 'none', title: 'undated' }),
    ];
    const { ctx } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks }, '2026-12-06T20:00:00Z');
    const r = await overdue(ctx);
    expect(r.day).toBe('2026-12-07');
    expect(r.overdue.map((t) => t.title)).toEqual(['due the 1st', 'due the 6th']);
    expect(r.overdue[1].assignee).toBe('Sardor');
    expect(r.overdue[0].project).toBe('Side');
    // same instant, one hour earlier (19:00 UTC = 00:00 on the 7th in Tashkent is the boundary; 18:59 is still the 6th)
    const early = ctxOf({ people: basePeople(), projects: baseProjects(), tasks }, '2026-12-06T18:59:00Z').ctx;
    expect((await overdue(early)).overdue.map((t) => t.title)).toEqual(['due the 1st']);
  });

  it('only_reads_never_writes', async () => {
    const { ctx, calls } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [task({ due_date: '2026-01-01' })] });
    await overdue(ctx);
    expect(calls.every((c) => c.op === 'select')).toBe(true);
  });
});

describe('delete tools', () => {
  it('delete_project_requires_id', async () => {
    const tool = TOOLS.find((t) => t.name === 'hq_delete_project')!;
    const { z } = await import('zod');
    const schema = z.object(tool.schema);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ id: '' }).success).toBe(false);
    expect(schema.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
    expect(schema.safeParse({ id: PROJ_IDEA }).success).toBe(true);
    const { ctx, calls } = ctxOf({ projects: baseProjects() });
    await expect(deleteProject(ctx, {} as { id: string })).rejects.toThrow(/explicit id/);
    await expect(deleteProject(ctx, { id: '' })).rejects.toThrow(/explicit id/);
    expect(calls).toEqual([]); // nothing reached the database
    expect(tool.description).toMatch(/PERMANENTLY/);
  });

  it('every_delete_tool_says_permanent_and_needs_an_id', () => {
    for (const name of ['hq_delete_project', 'hq_delete_task', 'hq_delete_money']) {
      const t = TOOLS.find((x) => x.name === name)!;
      expect(t.description).toMatch(/PERMANENTLY/);
      expect(Object.keys(t.schema)).toEqual(['id']);
      expect(t.destructive).toBe(true);
    }
  });

  it('delete_removes_one_row_and_zero_rows_is_an_error', async () => {
    const { ctx, tables } = ctxOf({ projects: baseProjects(), tasks: [task({ id: '00000000-0000-4000-8000-0000000000aa' })], money_entries: [] });
    expect(await deleteProject(ctx, { id: PROJ_IDEA })).toEqual({ deleted: PROJ_IDEA });
    expect(tables.projects.map((p) => p.id)).toEqual([PROJ_PAYING]);
    await expect(deleteProject(ctx, { id: PROJ_IDEA })).rejects.toThrow(/0 rows/);
    await expect(deleteTask(ctx, { id: '00000000-0000-4000-8000-0000000000bb' })).rejects.toThrow(/0 rows/);
    await expect(deleteMoney(ctx, { id: '00000000-0000-4000-8000-0000000000cc' })).rejects.toThrow(/0 rows/);
  });
});

describe('writes', () => {
  it('new task is authored by the owner and read back', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [] });
    const t = (await upsertTask(ctx, { title: '  Call Sardor ', due_date: '2026-12-10', assignee_id: SARDOR })) as Row;
    expect(t.title).toBe('Call Sardor');
    expect(tables.tasks[0].created_by).toBe(OWNER);
    await expect(upsertTask(ctx, { title: 'x', due_date: '2026-02-31' })).rejects.toThrow(/real YYYY-MM-DD/);
    await expect(upsertTask(ctx, {})).rejects.toThrow(/title is required/);
  });

  it('update of a missing task fails instead of reporting success', async () => {
    const { ctx } = ctxOf({ people: basePeople(), tasks: [] });
    await expect(upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000dd', title: 'x' })).rejects.toThrow(/0 rows/);
  });

  it('a personal task created without an assignee goes to the owner', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [] });
    await upsertTask(ctx, { title: 'Pay rent' });
    await upsertTask(ctx, { title: 'Pay tax', project_id: null });
    expect(tables.tasks.map((t) => t.assignee_id)).toEqual([OWNER, OWNER]);
  });

  it('a personal task keeps an explicit assignee; a project task is not forced to the owner', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [] });
    const pid = '00000000-0000-4000-8000-0000000000aa';
    await upsertTask(ctx, { title: 'a', assignee_id: SARDOR });
    await upsertTask(ctx, { title: 'b', project_id: pid });
    await upsertTask(ctx, { title: 'c', project_id: pid, assignee_id: SARDOR });
    expect(tables.tasks.map((t) => t.assignee_id)).toEqual([SARDOR, undefined, SARDOR]);
  });

  it('updating a task to personal reassigns it to the owner unless an assignee is given', async () => {
    const a = task({ id: '00000000-0000-4000-8000-0000000000f1', project_id: 'p1', assignee_id: SARDOR });
    const b = task({ id: '00000000-0000-4000-8000-0000000000f2', project_id: 'p1', assignee_id: SARDOR });
    const c = task({ id: '00000000-0000-4000-8000-0000000000f3', project_id: 'p1', assignee_id: SARDOR });
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [a, b, c] });
    await upsertTask(ctx, { id: a.id as string, project_id: null });
    await upsertTask(ctx, { id: b.id as string, project_id: null, assignee_id: SARDOR });
    await upsertTask(ctx, { id: c.id as string, title: 'renamed' });
    expect(tables.tasks.map((t) => t.assignee_id)).toEqual([OWNER, SARDOR, SARDOR]);
  });

  it('move_task to personal reassigns to the owner; a move between columns leaves the assignee', async () => {
    const a = task({ id: '00000000-0000-4000-8000-0000000000e3', project_id: 'p1', assignee_id: SARDOR, status: 'todo' });
    const b = task({ id: '00000000-0000-4000-8000-0000000000e4', project_id: 'p1', assignee_id: SARDOR, status: 'todo' });
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [a, b] });
    await moveTask(ctx, { id: a.id as string, status: 'doing', project_id: null });
    await moveTask(ctx, { id: b.id as string, status: 'doing' });
    expect(tables.tasks.find((t) => t.id === a.id)).toMatchObject({ project_id: null, assignee_id: OWNER });
    expect(tables.tasks.find((t) => t.id === b.id)).toMatchObject({ assignee_id: SARDOR });
  });

  it('move_task puts the task at the end of the column', async () => {
    const a = task({ id: '00000000-0000-4000-8000-0000000000e1', status: 'doing', position: 1000 });
    const b = task({ id: '00000000-0000-4000-8000-0000000000e2', status: 'todo', position: 5 });
    const { ctx, tables } = ctxOf({ people: basePeople(), tasks: [a, b] });
    await moveTask(ctx, { id: b.id as string, status: 'doing' });
    expect(tables.tasks.find((t) => t.id === b.id)).toMatchObject({ status: 'doing', position: 2000 });
  });

  it('add_money saves the rate when the function answers', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, '2026-12-06T08:00:00Z', { rate: async () => 12100 });
    await addMoney(ctx, { kind: 'spend', amount: 150000.456, currency: 'UZS', note: ' lunch ' });
    expect(tables.money_entries[0]).toMatchObject({ amount: 150000.46, entry_date: '2026-12-06', usd_rate: 12100, note: 'lunch', created_by: OWNER });
  });

  it('add_money falls back to a null rate when the rate service fails (R3)', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, '2026-12-06T08:00:00Z', { rate: async () => null });
    await addMoney(ctx, { kind: 'income', amount: 100, currency: 'USD', entry_date: '2026-12-01' });
    expect(tables.money_entries[0].usd_rate).toBeNull();
  });

  it('add_money never asks for a rate for a future date', async () => {
    let asked = 0;
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, '2026-12-06T08:00:00Z', {
      rate: async () => (asked++, 1),
    });
    await addMoney(ctx, { kind: 'spend', amount: 5, currency: 'USD', entry_date: '2026-12-30' });
    expect(asked).toBe(0);
    expect(tables.money_entries[0].usd_rate).toBeNull();
    await expect(addMoney(ctx, { kind: 'spend', amount: 0, currency: 'USD' })).rejects.toThrow(/greater than 0/);
  });
});

describe('hq_add_money external_id (migration 014)', () => {
  const UNIQ = { money_entries: ['created_by', 'external_id'] };
  const ISLOM = '66666666-6666-4666-8666-666666666666';
  const spend = { kind: 'spend' as const, amount: 10000, currency: 'UZS' as const };

  it('saves_the_outside_id_and_says_it_was_new', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, undefined, {}, undefined, UNIQ);
    const r = (await addMoney(ctx, { ...spend, external_id: ' bank-abc123 ' })) as Record<string, unknown>;
    expect(tables.money_entries).toHaveLength(1);
    expect(tables.money_entries[0]).toMatchObject({ external_id: 'bank-abc123', created_by: OWNER });
    expect(r).toMatchObject({ external_id: 'bank-abc123', already_existed: false });
  });

  it('the_same_id_again_returns_the_first_entry_and_adds_nothing', async () => {
    let rates = 0;
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, undefined, { rate: async () => (rates++, 4200) }, undefined, UNIQ);
    const first = (await addMoney(ctx, { ...spend, external_id: 'bank-1' })) as Record<string, unknown>;
    const again = (await addMoney(ctx, { ...spend, amount: 99, note: 'changed', external_id: 'bank-1' })) as Record<string, unknown>;
    expect(tables.money_entries).toHaveLength(1);
    expect(again).toMatchObject({ id: first.id, amount: 10000, already_existed: true });
    expect(again.note).toBeNull();
    expect(rates).toBe(1); // the retry did not fetch a rate
  });

  it('two_calls_at_the_same_time_make_one_entry', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, undefined, {}, undefined, UNIQ);
    const [a, b] = (await Promise.all([addMoney(ctx, { ...spend, external_id: 'race' }), addMoney(ctx, { ...spend, external_id: 'race' })])) as Record<string, unknown>[];
    expect(tables.money_entries).toHaveLength(1);
    expect(a.id).toBe(b.id);
    expect([a.already_existed, b.already_existed].sort()).toEqual([false, true]);
  });

  it('a_lost_race_is_recovered_through_the_unique_violation_not_the_first_lookup', async () => {
    // The lookup finds nothing (the other call has not committed), the insert then hits the unique index.
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, undefined, {}, undefined, UNIQ);
    const real = ctx.db.from.bind(ctx.db);
    ctx.db.from = ((t: string) => {
      const b = real(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (t === 'money_entries') {
        const ins = b.insert.bind(b);
        b.insert = (...a: unknown[]) => {
          tables.money_entries.push({ id: 'won', external_id: 'late', created_by: OWNER, amount: 1 }); // the winner commits just before our insert
          return ins(...a);
        };
      }
      return b;
    }) as typeof ctx.db.from;
    const r = (await addMoney(ctx, { ...spend, external_id: 'late' })) as Record<string, unknown>;
    expect(r).toMatchObject({ id: 'won', already_existed: true });
    expect(tables.money_entries).toHaveLength(1);
  });

  it('different_ids_and_entries_without_an_id_all_get_their_own_row', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] }, undefined, {}, undefined, UNIQ);
    await addMoney(ctx, { ...spend, external_id: 'one' });
    await addMoney(ctx, { ...spend, external_id: 'two' });
    await addMoney(ctx, { ...spend });
    await addMoney(ctx, { ...spend });
    await addMoney(ctx, { ...spend, external_id: '   ' }); // blank = no id
    expect(tables.money_entries).toHaveLength(5);
  });

  it('is_unique_per_creator_so_another_person_never_collides_or_probes', async () => {
    const rows: Row[] = [{ id: 'theirs', external_id: 'shared', created_by: SARDOR, project_id: null, amount: 5 }];
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: rows }, undefined, {}, undefined, UNIQ);
    const r = (await addMoney(ctx, { ...spend, external_id: 'shared' })) as Record<string, unknown>;
    expect(r.already_existed).toBe(false);
    expect(tables.money_entries).toHaveLength(2);
    expect(r.id).not.toBe('theirs');
  });

  it('a_hosted_caller_is_matched_on_their_own_person_id', async () => {
    const islom = { kind: 'person' as const, personId: ISLOM, isOwner: false };
    const { ctx, tables } = ctxOf(
      { people: [...basePeople(), person(ISLOM, 'Islom')], projects: baseProjects(), project_members: [{ project_id: PROJ_PAYING, person_id: ISLOM, role: 'cofounder' }], money_entries: [] },
      undefined,
      { viewer: islom },
    );
    const a = (await addMoney(ctx, { ...spend, project_id: PROJ_PAYING, external_id: 'mine' })) as Record<string, unknown>;
    expect(tables.money_entries[0]).toMatchObject({ external_id: 'mine' });
    expect(a.already_existed).toBe(false);
  });

  it('rejects_an_id_longer_than_200_characters_and_describes_the_field', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] });
    await expect(addMoney(ctx, { ...spend, external_id: 'x'.repeat(201) })).rejects.toThrow(/at most 200/);
    expect(tables.money_entries).toHaveLength(0);
    expect(TOOLS.find((t) => t.name === 'hq_add_money')!.schema.external_id).toBeDefined();
  });

  it('an_entry_without_an_outside_id_looks_exactly_as_before', async () => {
    const { ctx } = ctxOf({ people: basePeople(), money_entries: [] });
    const r = (await addMoney(ctx, { ...spend })) as Record<string, unknown>;
    expect('already_existed' in r).toBe(false);
  });
});

describe('hq_money_summary', () => {
  it('uses the shared totals and names people', async () => {
    const rows: Row[] = [
      { kind: 'income', amount: 1_000_000, currency: 'UZS', usd_rate: 12000, paid_by: SARDOR, project_id: null, entry_date: '2026-12-02' },
      { kind: 'spend', amount: 100, currency: 'USD', usd_rate: 12000, paid_by: null, project_id: null, entry_date: '2026-12-03' },
      { kind: 'spend', amount: 100, currency: 'USD', usd_rate: null, paid_by: null, project_id: null, entry_date: '2026-12-04' },
      { kind: 'spend', amount: 9, currency: 'UZS', usd_rate: null, paid_by: null, project_id: null, entry_date: '2026-11-30' },
    ];
    const { ctx } = ctxOf({ people: basePeople(), money_entries: rows });
    const r = await moneySummary(ctx, { currency: 'UZS', month: '2026-12' });
    expect(r).toMatchObject({ entries: 3, earned: 1_000_000, spent: 1_200_000, net: -200_000, skipped: 1 });
    expect(r.by_person).toEqual([{ person_id: SARDOR, name: 'Sardor', spent: 0, earned: 1_000_000 }]);
  });

  it('never counts card entries (account_id set, migration 015): they are Azizbek\'s own cards, not project or personal money', async () => {
    const rows: Row[] = [
      { kind: 'spend', amount: 1000, currency: 'UZS', usd_rate: null, paid_by: null, project_id: null, entry_date: '2026-12-02' },
      { kind: 'spend', amount: 999_000, currency: 'UZS', usd_rate: null, paid_by: null, project_id: null, entry_date: '2026-12-02', account_id: 'acc-1' },
    ];
    const { ctx } = ctxOf({ people: basePeople(), money_entries: rows });
    const r = await moneySummary(ctx, { currency: 'UZS', personal: true });
    expect(r).toMatchObject({ entries: 1, spent: 1000 });
  });
});

describe('config and secrets', () => {
  it('fails clearly without leaking values', () => {
    expect(() => configFromEnv({ HQ_ACTOR: 'claude' })).toThrow(/HQ_SUPABASE_URL, HQ_SUPABASE_SERVICE_KEY/);
    expect(() => configFromEnv({ HQ_SUPABASE_URL: 'u', HQ_SUPABASE_SERVICE_KEY: 'sb_secret_SHOULD_NOT_LEAK', HQ_ACTOR: 'bob' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('SHOULD_NOT_LEAK') }),
    );
    // a host that did not expand ${VAR} hands the text over as is: refuse it at start-up, with the variable named and no value
    expect(() => configFromEnv({ HQ_SUPABASE_URL: 'u', HQ_SUPABASE_SERVICE_KEY: '${HQ_SUPABASE_SERVICE_KEY}', HQ_ACTOR: 'aziz-si' })).toThrow(/HQ_SUPABASE_SERVICE_KEY is an unexpanded placeholder/);
    expect(configFromEnv({ HQ_SUPABASE_URL: 'https://x.co/', HQ_SUPABASE_SERVICE_KEY: 'k', HQ_ACTOR: 'claude' }).url).toBe('https://x.co');
  });

  it('the brain child never receives HQ_* variables', () => {
    const env = safeEnv({ PATH: 'p', SystemRoot: 'C:\\Windows', HQ_SUPABASE_SERVICE_KEY: 'secret', HQ_ACTOR: 'claude', OPENAI_API_KEY: 'x' });
    expect(env).toEqual({ PATH: 'p', SystemRoot: 'C:\\Windows' });
  });
});

describe('hq_brain_search', () => {
  const okResult = { content: [{ type: 'text', text: '1. hit' }] };

  it('spawns lazily, reuses the child, calls search', async () => {
    let spawned = 0;
    const calls: unknown[] = [];
    const brain = createBrainSearch(async () => {
      spawned++;
      return { callTool: async (r) => (calls.push(r), okResult), close: async () => {} } as BrainClientLike;
    });
    expect(spawned).toBe(0);
    expect(await brain.search('Uno', 5)).toBe('1. hit');
    await brain.search('Uno again', 5);
    expect(spawned).toBe(1);
    expect(calls[0]).toEqual({ name: 'search', arguments: { query: 'Uno', limit: 5 } });
  });

  it('respawns once when the child is dead', async () => {
    let spawned = 0;
    const brain = createBrainSearch(async () => {
      const gen = ++spawned;
      return {
        callTool: async () => {
          if (gen === 1) throw new Error('Connection closed');
          return okResult;
        },
        close: async () => {},
      } as BrainClientLike;
    });
    expect(await brain.search('x', 3)).toBe('1. hit');
    expect(spawned).toBe(2);
  });

  it('gives up after one respawn', async () => {
    let spawned = 0;
    const brain = createBrainSearch(async () => {
      spawned++;
      return {
        callTool: async () => {
          throw new Error('Connection closed');
        },
        close: async () => {},
      } as BrainClientLike;
    });
    await expect(brain.search('x', 3)).rejects.toThrow(/Connection closed/);
    expect(spawned).toBe(2);
  });

  it('a tool-level error is reported without respawning', async () => {
    let spawned = 0;
    const brain = createBrainSearch(async () => {
      spawned++;
      return { callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'qdrant down' }] }), close: async () => {} } as BrainClientLike;
    });
    await expect(brain.search('x', 3)).rejects.toThrow(/qdrant down/);
    expect(spawned).toBe(1);
  });
});

describe('fix round 1', () => {
  it('add_money defaults paid_by to the owner, explicit null stays null, explicit id is kept', async () => {
    const { ctx, tables } = ctxOf({ people: basePeople(), money_entries: [] });
    await addMoney(ctx, { kind: 'spend', amount: 1, currency: 'UZS' });
    await addMoney(ctx, { kind: 'spend', amount: 2, currency: 'UZS', paid_by: null });
    await addMoney(ctx, { kind: 'income', amount: 3, currency: 'UZS', paid_by: SARDOR });
    expect(tables.money_entries.map((r) => r.paid_by)).toEqual([OWNER, null, SARDOR]);
    expect(TOOLS.find((t) => t.name === 'hq_add_money')!.schema.paid_by.description).toMatch(/default: Azizbek/);
  });

  it('whitespace-only name or title is rejected on update and create', async () => {
    const { ctx } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [] });
    await expect(upsertProject(ctx, { id: PROJ_IDEA, name: '   ' })).rejects.toThrow(/cannot be empty/);
    await expect(upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000dd', title: ' ' })).rejects.toThrow(/cannot be empty/);
  });

  it('month must be a real month', async () => {
    const { z } = await import('zod');
    const m = z.object(TOOLS.find((t) => t.name === 'hq_money_summary')!.schema).shape.month;
    expect(m.safeParse('2026-12').success).toBe(true);
    expect(m.safeParse('2026-13').success).toBe(false);
    expect(m.safeParse('2026-00').success).toBe(false);
    const { ctx } = ctxOf({ people: basePeople(), money_entries: [] });
    await expect(moneySummary(ctx, { month: '2026-13' })).rejects.toThrow(/YYYY-MM/);
  });

  it('delete descriptions state what the log keeps', () => {
    expect(TOOLS.find((t) => t.name === 'hq_delete_project')!.description).toMatch(/members and comments are not logged/);
    expect(TOOLS.find((t) => t.name === 'hq_delete_task')!.description).toMatch(/comments are not logged/);
  });
});

describe('makeRateFetcher', () => {
  const cfg = { url: 'https://x.supabase.co', serviceKey: 'sb_secret_test', actor: 'claude' as const };
  const ok = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('returns the rate for a matching date and sends bearer + actor', async () => {
    let seen: { url: string; h: Headers } | null = null;
    const f = (async (u: string, init: RequestInit) => ((seen = { url: u, h: new Headers(init.headers) }), new Response(JSON.stringify({ rate_date: '2026-12-01', rate: 12100 })))) as unknown as typeof fetch;
    expect(await makeRateFetcher(cfg, f)('2026-12-01')).toBe(12100);
    expect(seen!.url).toBe('https://x.supabase.co/functions/v1/usd-rate?date=2026-12-01');
    expect(seen!.h.get('authorization')).toBe('Bearer sb_secret_test');
    expect(seen!.h.get('x-hq-actor')).toBe('claude');
  });
  it('null on a non-OK response', async () => expect(await makeRateFetcher(cfg, ok({ error: 'x' }, 401))('2026-12-01')).toBeNull());
  it('null when fetch throws', async () => {
    const f = (async () => {
      throw new Error('boom');
    }) as unknown as typeof fetch;
    expect(await makeRateFetcher(cfg, f)('2026-12-01')).toBeNull();
  });
  it('null when rate_date does not match', async () => expect(await makeRateFetcher(cfg, ok({ rate_date: '2026-11-30', rate: 1 }))('2026-12-01')).toBeNull());
  it('null on a bad rate', async () => expect(await makeRateFetcher(cfg, ok({ rate_date: '2026-12-01', rate: 0 }))('2026-12-01')).toBeNull());
});

describe('brain child lifecycle', () => {
  const okResult = { content: [{ type: 'text', text: 'ok' }] };

  it('a protocol error or timeout from a live child is rethrown without a respawn', async () => {
    let spawned = 0;
    const brain = createBrainSearch(async () => {
      spawned++;
      return { callTool: async () => { throw new McpError(ErrorCode.RequestTimeout, 'timed out'); }, close: async () => {} } as BrainClientLike;
    });
    await expect(brain.search('x', 1)).rejects.toThrow(/timed out/);
    expect(spawned).toBe(1);
  });

  it('ConnectionClosed from the SDK respawns once', async () => {
    let spawned = 0;
    const brain = createBrainSearch(async () => {
      const gen = ++spawned;
      return { callTool: async () => { if (gen === 1) throw new McpError(ErrorCode.ConnectionClosed, 'closed'); return okResult; }, close: async () => {} } as BrainClientLike;
    });
    expect(await brain.search('x', 1)).toBe('ok');
    expect(spawned).toBe(2);
  });

  it('two searches on one dead child do not close the respawned child', async () => {
    let spawned = 0;
    const closed: number[] = [];
    const brain = createBrainSearch(async () => {
      const gen = ++spawned;
      return {
        callTool: async () => {
          await new Promise((r) => setTimeout(r, 5));
          if (gen === 1) throw new Error('Connection closed');
          return okResult;
        },
        close: async () => { closed.push(gen); },
      } as BrainClientLike;
    });
    const [a, b] = await Promise.all([brain.search('a', 1), brain.search('b', 1)]);
    expect([a, b]).toEqual(['ok', 'ok']);
    expect(spawned).toBe(2);
    expect(closed).toEqual([1, 1].slice(0, closed.length)); // only the dead child is ever closed
    expect(closed.includes(2)).toBe(false);
  });
});

// ---------------------------------------------------------------- hosted: tools run as the caller

describe('person viewer (hosted connector)', () => {
  const FRIEND = '55555555-5555-4555-8555-555555555555';
  const ISLOM = '66666666-6666-4666-8666-666666666666';
  const friendViewer = { kind: 'person' as const, personId: FRIEND, isOwner: false };
  const ownerViewer = { kind: 'person' as const, personId: OWNER, isOwner: true };
  const people = () => [...basePeople(), person(FRIEND, 'Friend'), person(ISLOM, 'Islom')];
  const T_OWNER = '00000000-0000-4000-8000-00000000f001';
  const T_FRIEND_DUE = '00000000-0000-4000-8000-00000000f002';
  const T_FRIEND_LATER = '00000000-0000-4000-8000-00000000f003';
  const T_SARDOR = '00000000-0000-4000-8000-00000000f004';
  const world = (): Record<string, Row[]> => ({
    people: people(),
    people_basic: people().map((p) => ({ id: p.id, name: p.name, language: p.language })),
    projects: baseProjects(),
    project_members: [{ project_id: PROJ_PAYING, person_id: ISLOM, role: 'cofounder' }],
    tasks: [
      task({ id: T_OWNER, title: 'owner money task', money_flag: true }),
      task({ id: T_FRIEND_DUE, title: 'logo', project_id: PROJ_PAYING, assignee_id: FRIEND, due_date: '2026-12-05' }),
      task({ id: T_FRIEND_LATER, title: 'banner', project_id: PROJ_PAYING, assignee_id: FRIEND }),
      task({ id: T_SARDOR, title: 'sardor work', project_id: PROJ_PAYING, assignee_id: SARDOR, due_date: '2026-12-06' }),
    ],
    task_plans: [plan(T_FRIEND_LATER, FRIEND, '2026-12-09'), plan(T_FRIEND_LATER, OWNER, '2026-12-07'), plan(T_OWNER, OWNER, '2026-12-08')],
    task_comments: [],
    money_entries: [
      { id: 'm1', kind: 'spend', amount: 100, currency: 'UZS', usd_rate: null, paid_by: OWNER, project_id: null, entry_date: '2026-12-01' },
      { id: 'm2', kind: 'income', amount: 500, currency: 'UZS', usd_rate: null, paid_by: ISLOM, project_id: PROJ_PAYING, entry_date: '2026-12-02' },
    ],
  });
  const as = (viewer: HqContext['viewer'], deny?: Deny, tables: Record<string, Row[]> = world()) => ctxOf(tables, '2026-12-06T08:00:00Z', { viewer }, deny);
  const allTitles = (r: Awaited<ReturnType<typeof today>>) =>
    [...r.top, ...r.also, ...r.waiting, ...r.unassigned, ...r.days.flatMap((d) => d.items), ...r.later, ...r.none].map((t) => t.title);

  it("a friend's today shows only their own tasks, with their own plans", async () => {
    const { ctx, calls } = as(friendViewer);
    const r = await today(ctx);
    expect(allTitles(r).sort()).toEqual(['banner', 'logo']);
    expect(r.top).toEqual([]); // the friend view has no auto top 3
    expect(r.also.map((t) => t.title)).toEqual(['logo']);
    const banner = r.days.flatMap((d) => d.items).find((t) => t.title === 'banner')!;
    expect(banner.do_on).toBe('2026-12-09'); // the friend's plan, never the owner's 2026-12-07
    // plans are read for the caller only, and the owner is never looked up
    const planReads = calls.filter((c) => c.table === 'task_plans' && c.op === 'select');
    expect(planReads.length).toBeGreaterThan(0);
    expect(planReads.every((c) => c.eq.person_id === FRIEND)).toBe(true);
    expect(calls.some((c) => c.table === 'people' && c.eq.is_owner === true)).toBe(false);
  });

  it("the owner's hosted today keeps the owner view (waiting, his own plans)", async () => {
    const { ctx } = as(ownerViewer);
    const r = await today(ctx);
    expect(r.waiting.map((t) => t.title)).toContain('logo');
    const d8 = r.days.find((d) => d.date === '2026-12-08')!;
    expect(d8.items.map((t) => [t.title, t.do_on])).toEqual([['owner money task', '2026-12-08']]);
  });

  it("a friend's do_on writes only their own plan row", async () => {
    const { ctx, tables, calls } = as(friendViewer);
    const r = (await upsertTask(ctx, { id: T_FRIEND_DUE, do_on: '2026-12-10' })) as Row;
    expect(r.do_on).toBe('2026-12-10');
    expect(planWrites(calls).map((c) => (c.values as Row).person_id)).toEqual([FRIEND]);
    expect(plansOf(tables, FRIEND)).toEqual({ [T_FRIEND_LATER]: '2026-12-09', [T_FRIEND_DUE]: '2026-12-10' });
    expect(plansOf(tables, OWNER)).toEqual({ [T_FRIEND_LATER]: '2026-12-07', [T_OWNER]: '2026-12-08' });

    const m = await moveTask(ctx, { id: T_FRIEND_LATER, status: 'doing', do_on: null });
    expect(m.do_on).toBeNull();
    expect(plansOf(tables, FRIEND)).toEqual({ [T_FRIEND_DUE]: '2026-12-10' });
    expect(plansOf(tables, OWNER)).toEqual({ [T_FRIEND_LATER]: '2026-12-07', [T_OWNER]: '2026-12-08' });
  });

  it('a friend cannot plan a task they do not hold', async () => {
    const { ctx, calls } = as(friendViewer);
    await expect(upsertTask(ctx, { id: T_SARDOR, do_on: '2026-12-10' })).rejects.toThrow(/do_on/);
    expect(planWrites(calls)).toEqual([]);
  });

  it('a friend reading or changing money is not available to them', async () => {
    const { ctx, tables } = as(friendViewer);
    await expect(moneySummary(ctx, {})).rejects.toThrow(/not available to you/);
    await expect(addMoney(ctx, { kind: 'spend', amount: 1, currency: 'UZS', project_id: PROJ_PAYING })).rejects.toThrow(/not available to you/);
    expect(tables.money_entries).toHaveLength(2);
  });

  it("a cofounder gets money for their own project, not the owner's personal money", async () => {
    const islom = { kind: 'person' as const, personId: ISLOM, isOwner: false };
    const { ctx, tables } = as(islom);
    const s = await moneySummary(ctx, { project_id: PROJ_PAYING });
    expect(s.entries).toBe(1);
    await expect(moneySummary(ctx, { personal: true })).rejects.toThrow(/not available to you/);
    await expect(moneySummary(ctx, { project_id: PROJ_IDEA })).rejects.toThrow(/not available to you/);
    await expect(addMoney(ctx, { kind: 'spend', amount: 1, currency: 'UZS' })).rejects.toThrow(/not available to you/);
    const row = (await addMoney(ctx, { kind: 'spend', amount: 7, currency: 'UZS', project_id: PROJ_PAYING })) as Row;
    expect(row.paid_by).toBe(ISLOM); // paid by defaults to the caller
    expect(tables.money_entries.at(-1)).not.toHaveProperty('created_by'); // the database sets authorship
  });

  it('attribution: a non-owner caller never acts as the owner (create, done, personal, comment)', async () => {
    const { ctx, calls, tables } = as(friendViewer);
    const created = (await upsertTask(ctx, { title: 'friend made this', project_id: PROJ_PAYING, assignee_id: FRIEND })) as Row;
    await moveTask(ctx, { id: T_FRIEND_DUE, status: 'done' });
    await moveTask(ctx, { id: T_FRIEND_LATER, status: 'doing' });
    const personal = (await upsertTask(ctx, { title: 'friend personal' })) as Row;
    await addComment(ctx, { task_id: T_FRIEND_DUE, body: 'done from my AI' });

    // the owner is never looked up: that is the only way an owner id could reach a write
    expect(calls.some((c) => c.table === 'people' && c.eq.is_owner === true)).toBe(false);
    // and no write payload names the owner as author, creator or (unasked) assignee
    const writes = calls.filter((c) => c.op !== 'select');
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) {
      const v = (w.values ?? {}) as Row;
      expect(v.author_id ?? FRIEND).toBe(FRIEND);
      expect(v.created_by).toBeUndefined(); // the database sets it from the caller
      expect(v.assignee_id ?? FRIEND).toBe(FRIEND);
    }
    expect(created.assignee_id).toBe(FRIEND);
    expect(personal.assignee_id).toBe(FRIEND); // a personal task of a friend stays with the friend, not the owner
    expect(tables.task_comments.map((c) => c.author_id)).toEqual([FRIEND]);
    // the status writes carry no actor field at all: the activity log takes it from the caller's JWT
    const done = writes.find((w) => w.op === 'update' && (w.values as Row).status === 'done')!;
    expect(Object.keys(done.values as Row).sort()).toEqual(['position', 'status']);
  });

  it('add comment: the caller is the author', async () => {
    const f = as(friendViewer);
    const c = (await addComment(f.ctx, { task_id: T_FRIEND_DUE, body: '  blocked on the brief  ' })) as Row;
    expect(c).toMatchObject({ task_id: T_FRIEND_DUE, author_id: FRIEND, body: 'blocked on the brief' });
    expect(f.tables.task_comments).toHaveLength(1);
    await expect(addComment(f.ctx, { task_id: T_FRIEND_DUE, body: '   ' })).rejects.toThrow(/body/);

    const o = ctxOf(world());
    const oc = (await addComment(o.ctx, { task_id: T_OWNER, body: 'note' })) as Row;
    expect(oc.author_id).toBe(OWNER);
  });

  it('a refused comment (RLS) is not available, never a raw database error', async () => {
    const { ctx } = as(friendViewer, (table) => table === 'task_comments');
    const err = (await addComment(ctx, { task_id: T_SARDOR, body: 'hi' }).catch((e: Error) => e)) as HqError;
    expect(err.message).toMatch(/not available to you/);
    expect(err.message).not.toMatch(/row-level security/);
  });

  it('Postgres 42501 from a write becomes "not available to you"', async () => {
    const { ctx } = as(friendViewer, (table, op) => table === 'tasks' && op === 'update');
    const err = (await upsertTask(ctx, { id: T_FRIEND_DUE, title: 'renamed' }).catch((e: Error) => e)) as HqError;
    expect(err.message).toMatch(/not available to you/);
    expect(err.message).not.toMatch(/row-level security/);
    await expect(upsertProject(as(friendViewer, (t) => t === 'projects').ctx, { name: 'Mine' })).rejects.toThrow(/not available to you/);
  });

  it('a write or read on an id the caller cannot see is not available, not an empty success', async () => {
    const hidden = world();
    hidden.tasks = hidden.tasks.filter((t) => t.id !== T_SARDOR); // RLS hides it from the friend
    hidden.projects = hidden.projects.filter((p) => p.id !== PROJ_IDEA);
    const { ctx } = as(friendViewer, undefined, hidden);
    await expect(moveTask(ctx, { id: T_SARDOR, status: 'done' })).rejects.toThrow(/not available to you/);
    await expect(upsertTask(ctx, { id: T_SARDOR, title: 'x' })).rejects.toThrow(/not available to you/);
    await expect(getProject(ctx, { id: PROJ_IDEA })).rejects.toThrow(/not available to you/);
    // the local connector keeps its own wording
    const local = ctxOf({ people: basePeople(), tasks: [] });
    await expect(moveTask(local.ctx, { id: T_SARDOR, status: 'done' })).rejects.toThrow(/not found \(0 rows\)/);
  });

  it('person mode sends no created_by: the database sets authorship', async () => {
    const { ctx, tables } = as(ownerViewer);
    await upsertTask(ctx, { title: 'via AI' });
    await upsertProject(ctx, { name: 'New' });
    const t = tables.tasks.find((r) => r.title === 'via AI')!;
    expect(t).not.toHaveProperty('created_by');
    expect(t.assignee_id).toBe(OWNER); // a personal task is the caller's (only the owner may make one)
    expect(tables.projects.find((r) => r.name === 'New')).not.toHaveProperty('created_by');
  });

  it('a friend sees names through people_basic and project names of their own tasks', async () => {
    const tables = world();
    tables.projects = []; // a task-only friend cannot read the board
    tables['rpc:hq_my_task_projects'] = [{ id: PROJ_PAYING, name: 'Uno' }];
    const { ctx, calls } = as(friendViewer, undefined, tables);
    const ppl = await listPeople(ctx);
    expect(ppl.map((p) => p.name)).toContain('Sardor');
    expect(calls.some((c) => c.table === 'people_basic')).toBe(true);
    expect(calls.some((c) => c.table === 'people')).toBe(false);
    const r = await today(ctx);
    expect(r.also[0].project).toBe('Uno');
  });

  it('a friend gets only the people fields they can read: id, name, language', async () => {
    const { ctx } = as(friendViewer, undefined, world());
    const ppl = await listPeople(ctx);
    expect(ppl.length).toBeGreaterThan(0);
    for (const p of ppl) expect(Object.keys(p).sort()).toEqual(['id', 'language', 'name']);
  });

  it('the owner still gets the full people record', async () => {
    const { ctx } = as({ kind: 'service-owner' }, undefined, world());
    const ppl = await listPeople(ctx);
    for (const p of ppl) expect(Object.keys(p).sort()).toEqual(['active', 'id', 'is_owner', 'language', 'name', 'telegram_username']);
  });

  it('HOSTED_TOOL_NAMES is exactly the hosted list, all real tools, no brain search or deletes', () => {
    expect([...HOSTED_TOOL_NAMES].sort()).toEqual(
      [
        'hq_today',
        'hq_list_projects',
        'hq_get_project',
        'hq_list_tasks',
        'hq_list_people',
        'hq_overdue',
        'hq_money_summary',
        'hq_upsert_task',
        'hq_move_task',
        'hq_add_comment',
        'hq_upsert_project',
        'hq_move_project',
        'hq_add_money',
      ].sort(),
    );
    const names = new Set(TOOLS.map((t) => t.name));
    for (const n of HOSTED_TOOL_NAMES) expect(names.has(n)).toBe(true);
  });
});

describe('due_time, remind_minutes and source (009)', () => {
  const fresh = () => ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [] });

  it('upsert_task_time_validated', async () => {
    const { ctx } = fresh();
    for (const bad of ['9:00', '24:00', '12:60', '12', 'noon', '12:00:61']) {
      await expect(upsertTask(ctx, { title: 'x', due_date: '2026-12-10', due_time: bad })).rejects.toThrow(/due_time must be HH:MM/);
    }
    for (const bad of [-1, 10081, 1.5]) {
      await expect(upsertTask(ctx, { title: 'x', due_date: '2026-12-10', due_time: '09:00', remind_minutes: bad })).rejects.toThrow(/remind_minutes must be a whole number/);
    }
  });

  it('upsert_task_time_needs_date_and_lead_needs_time', async () => {
    const { ctx, calls } = fresh();
    await expect(upsertTask(ctx, { title: 'x', due_time: '09:00' })).rejects.toThrow(/due_time needs a due_date/);
    await expect(upsertTask(ctx, { title: 'x', due_date: '2026-12-10', remind_minutes: 5 })).rejects.toThrow(/remind_minutes needs a due_time/);
    expect(calls.filter((c) => c.op !== 'select')).toEqual([]); // refused before any write
  });

  it('upsert_task_writes_time_and_lead', async () => {
    const { ctx, tables } = fresh();
    await upsertTask(ctx, { title: 'Call', due_date: '2026-12-10', due_time: '14:30', remind_minutes: 15 });
    expect(tables.tasks[0]).toMatchObject({ due_date: '2026-12-10', due_time: '14:30', remind_minutes: 15 });
  });

  it('upsert_task_repeating_with_time_and_no_date_is_allowed', async () => {
    // the database gives a repeating task its first date
    const { ctx, tables } = fresh();
    await upsertTask(ctx, { title: 'Stand-up', due_time: '09:00', repeat_rule: 'daily' });
    expect(tables.tasks[0]).toMatchObject({ due_time: '09:00', repeat_rule: 'daily' });
  });

  it('upsert_task_clears_time_and_lead_with_null', async () => {
    const t = task({ due_date: '2026-12-10', due_time: '14:30:00', remind_minutes: 15 });
    const { ctx, tables } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [t] });
    await upsertTask(ctx, { id: t.id as string, due_time: null, remind_minutes: null });
    expect(tables.tasks[0]).toMatchObject({ due_time: null, remind_minutes: null, due_date: '2026-12-10' });
    await expect(upsertTask(ctx, { id: t.id as string, due_date: null, due_time: '10:00' })).rejects.toThrow(/due_time needs a due_date/);
    await expect(upsertTask(ctx, { id: t.id as string, due_time: null, remind_minutes: 5 })).rejects.toThrow(/remind_minutes needs a due_time/);
  });

  it('update_task_says_when_a_time_or_lead_cannot_be_kept', async () => {
    const dateless = task({ id: '00000000-0000-4000-8000-0000000000a1' });
    const timeless = task({ id: '00000000-0000-4000-8000-0000000000a2', due_date: '2026-12-10' });
    const repeating = task({ id: '00000000-0000-4000-8000-0000000000a3', repeat_rule: 'daily' });
    const timed = task({ id: '00000000-0000-4000-8000-0000000000a4', due_date: '2026-12-10', due_time: '14:30:00' });
    const { ctx, calls, tables } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [dateless, timeless, repeating, timed] });
    // a time on a task with no stored date: refused with the reason, nothing written
    await expect(upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a1', due_time: '09:00' })).rejects.toThrow(/this task has none, so the time would be dropped.*Nothing was saved/);
    // a lead on a task with no stored time
    await expect(upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a2', remind_minutes: 15 })).rejects.toThrow(/this task has none, so the reminder would be dropped.*Nothing was saved/);
    await expect(upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a1', remind_minutes: 15 })).rejects.toThrow(/remind_minutes needs a due_time/);
    // the date is cleared in the same call as a lead for a stored time
    await expect(upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a4', due_date: null, remind_minutes: 15 })).rejects.toThrow(/date is being cleared/);
    expect(calls.filter((c) => c.op !== 'select')).toEqual([]); // every one refused before a write
    // what is allowed still goes through
    await upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a1', due_date: '2026-12-10', due_time: '09:00' });
    await upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a2', due_time: '10:00', remind_minutes: 15 });
    await upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a4', remind_minutes: 5 });
    await upsertTask(ctx, { id: '00000000-0000-4000-8000-0000000000a3', due_time: '08:00' }); // a repeating task gets its date from the database
    expect(tables.tasks.find((x) => x.id === '00000000-0000-4000-8000-0000000000a1')).toMatchObject({ due_date: '2026-12-10', due_time: '09:00' });
    expect(tables.tasks.find((x) => x.id === '00000000-0000-4000-8000-0000000000a2')).toMatchObject({ due_time: '10:00', remind_minutes: 15 });
    expect(tables.tasks.find((x) => x.id === '00000000-0000-4000-8000-0000000000a4')).toMatchObject({ remind_minutes: 5 });
    expect(tables.tasks.find((x) => x.id === '00000000-0000-4000-8000-0000000000a3')).toMatchObject({ due_time: '08:00' });
  });

  it('the tool descriptions say source is provenance only', () => {
    const up = TOOLS.find((x) => x.name === 'hq_upsert_task')!;
    const list = TOOLS.find((x) => x.name === 'hq_list_tasks')!;
    expect(list.description).toMatch(/never a reason to close or change a task/);
    expect(up.description).toMatch(/Never close or change a task because of its source alone/);
  });

  it('a date-only task sends exactly what it did before', async () => {
    const { ctx, calls } = fresh();
    await upsertTask(ctx, { title: 'Plain', due_date: '2026-12-10' });
    const insert = calls.find((c) => c.table === 'tasks' && c.op === 'insert');
    expect(JSON.stringify(insert)).not.toMatch(/due_time|remind_minutes|source/);
  });

  it('source is never written by the connector', async () => {
    const { ctx, calls } = fresh();
    await upsertTask(ctx, { title: 'x', ...({ source: 'agent' } as object) });
    const t = task({});
    const g = ctxOf({ people: basePeople(), projects: baseProjects(), tasks: [t] });
    await upsertTask(g.ctx, { id: t.id as string, title: 'y', ...({ source: 'agent' } as object) });
    expect(JSON.stringify([...calls, ...g.calls].filter((c) => c.op !== 'select'))).not.toContain('source');
  });

  it('list_tasks_filters_by_source', async () => {
    const tasks = [task({ id: 'o1', source: 'owner' }), task({ id: 'a1', source: 'agent', due_date: '2026-12-10', due_time: '08:00:00', remind_minutes: 0 })];
    const { ctx } = ctxOf({ people: basePeople(), projects: baseProjects(), tasks });
    expect((await listTasks(ctx, { source: 'agent' })).map((t) => t.id)).toEqual(['a1']);
    expect((await listTasks(ctx, { source: 'owner' })).map((t) => t.id)).toEqual(['o1']);
    const all = await listTasks(ctx, {});
    expect(all.find((t) => t.id === 'a1')).toMatchObject({ due_time: '08:00:00', remind_minutes: 0, source: 'agent' });
  });

  it('tool schemas expose the new fields', () => {
    const up = TOOLS.find((t) => t.name === 'hq_upsert_task')!;
    const list = TOOLS.find((t) => t.name === 'hq_list_tasks')!;
    expect(Object.keys(up.schema)).toEqual(expect.arrayContaining(['due_time', 'remind_minutes']));
    expect(Object.keys(up.schema)).not.toContain('source');
    expect(Object.keys(list.schema)).toContain('source');
  });
});
