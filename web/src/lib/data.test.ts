import { beforeEach, describe, expect, it, vi } from 'vitest';

// A recording stand-in for the supabase client: each query chain logs its calls and resolves
// to the next queued reply for that table.
type Call = { table: string; ops: [string, unknown[]][] };
const calls: Call[] = [];
const replies: Record<string, { data: unknown; error: unknown }[]> = {};
const channels: string[] = [];
const removed: string[] = [];

function chain(table: string) {
  const call: Call = { table, ops: [] };
  calls.push(call);
  const reply = () => replies[table]?.shift() ?? { data: [], error: null };
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'insert', 'update', 'upsert', 'delete', 'range', 'eq', 'neq', 'is', 'order', 'limit', 'maybeSingle']) {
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
    rpc: (fn: string) => chain(`rpc:${fn}`),
    channel: (topic: string) => {
      channels.push(topic);
      const ch = { topic, on: () => ch, subscribe: () => ch };
      return ch;
    },
    removeChannel: async (ch: { topic: string }) => {
      removed.push(ch.topic);
    },
  },
}));

const {
  createProject,
  updateProject,
  subscribeProjects,
  DataError,
  listTasks,
  listAllTasks,
  allowPartial,
  listMyPlans,
  getGoal,
  createGoal,
  updateGoal,
  saveGoal,
  createTask,
  updateTask,
  takeTask,
  setDoOn,
  moveTask,
  deleteTask,
  listComments,
  addComment,
  setMember,
  subscribeTasks,
  listMyTaskProjects,
  getProject,
  getTask,
} = await import('./data');

beforeEach(() => {
  calls.length = 0;
  channels.length = 0;
  removed.length = 0;
  for (const k of Object.keys(replies)) delete replies[k];
});

const ops = (c: Call) => c.ops.map(([op]) => op);

describe('data layer', () => {
  it('create_inserts_client_uuid_without_returning_then_reads_by_id', async () => {
    const row = { id: 'x', name: 'New', members: [] };
    replies.projects = [{ data: null, error: null }, { data: row, error: null }];
    const saved = await createProject({ name: ' New ', stage: 'idea', description: '', next_step: null, position: 2000 });
    expect(saved).toBe(row);
    const [insert, read] = calls;
    expect(ops(insert)).toEqual(['insert']); // no .select() after .insert()
    const body = insert.ops[0][1][0] as Record<string, unknown>;
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).toMatchObject({ name: 'New', stage: 'idea', description: null, next_step: null, position: 2000 });
    expect(ops(read)).toEqual(['select', 'eq', 'maybeSingle']);
    expect(read.ops[1][1]).toEqual(['id', body.id]);
  });

  it('update_sends_only_the_patch', async () => {
    replies.projects = [{ data: [{ id: 'p1' }], error: null }, { data: { id: 'p1', members: [] }, error: null }];
    await updateProject('p1', { name: 'Renamed ' });
    expect(calls[0].ops[0]).toEqual(['update', [{ name: 'Renamed' }]]);
    expect(calls[0].ops[1]).toEqual(['eq', ['id', 'p1']]);
  });

  it('update_of_a_project_deleted_elsewhere_throws_not_found_and_never_inserts', async () => {
    replies.projects = [{ data: [], error: null }];
    const err = await updateProject('gone', { name: 'X' }).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('not_found');
    expect(calls.flatMap(ops)).not.toContain('insert');
  });

  it('realtime_is_off_by_default_and_opens_no_channel', () => {
    const off = subscribeProjects(() => {});
    off();
    expect(channels).toEqual([]);
  });

  it('realtime_subscriptions_get_unique_topics_and_unsubscribe_only_their_own', () => {
    const a = subscribeProjects(() => {}, { enabled: true });
    const b = subscribeProjects(() => {}, { enabled: true });
    expect(channels).toHaveLength(2);
    expect(channels[0]).not.toBe(channels[1]);
    a();
    expect(removed).toEqual([channels[0]]);
    b();
    expect(removed).toEqual([channels[0], channels[1]]);
  });
});

const TASK_INPUT = {
  project_id: 'p1',
  title: ' Call Sardor ',
  notes: '  ',
  area: 'sales' as const,
  status: 'todo' as const,
  assignee_id: 'friend',
  visibility: 'task' as const,
  due_date: null,
  money_flag: false,
  waiting_flag: true,
  position: 3000,
};

describe('tasks', () => {
  it('list_by_project_filters_project_id_in_position_order', async () => {
    await listTasks({ projectId: 'p1' });
    expect(calls[0].table).toBe('tasks');
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['eq', ['project_id', 'p1']],
      ['order', ['position']],
    ]);
  });

  it('list_personal_asks_for_project_id_null', async () => {
    await listTasks({ personal: true });
    expect(calls[0].ops).toContainEqual(['is', ['project_id', null]]);
  });

  it('list_by_assignee', async () => {
    await listTasks({ assignee: 'friend' });
    expect(calls[0].ops).toContainEqual(['eq', ['assignee_id', 'friend']]);
  });

  it('list_unassigned_open_with_limit', async () => {
    await listTasks({ unassigned: true, open: true, limit: 500 });
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['is', ['assignee_id', null]],
      ['neq', ['status', 'done']],
      ['order', ['position']],
      ['limit', [500]],
    ]);
  });

  it('list_filters_compose_created_by_open_and_limit', async () => {
    await listTasks({ createdBy: 'me', open: true, limit: 500 });
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['eq', ['created_by', 'me']],
      ['neq', ['status', 'done']],
      ['order', ['position']],
      ['limit', [500]],
    ]);
  });

  it('list_assignee_and_open_compose', async () => {
    await listTasks({ assignee: 'friend', open: true });
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['eq', ['assignee_id', 'friend']],
      ['neq', ['status', 'done']],
      ['order', ['position']],
    ]);
  });

  it('list_project_and_assignee_compose', async () => {
    await listTasks({ projectId: 'p1', assignee: 'friend' });
    expect(calls[0].ops).toContainEqual(['eq', ['project_id', 'p1']]);
    expect(calls[0].ops).toContainEqual(['eq', ['assignee_id', 'friend']]);
  });

  it('list_without_filters_reads_everything_visible_and_open_false_adds_nothing', async () => {
    await listTasks({});
    await listTasks({ open: false });
    const taskCalls = calls.filter((c) => c.table === 'tasks');
    expect(taskCalls).toHaveLength(2);
    for (const c of taskCalls) expect(c.ops).toEqual([['select', ['*']], ['order', ['position']]]);
  });

  it('list_failure_is_a_data_error', async () => {
    replies.tasks = [{ data: null, error: { message: 'boom', code: '500' } }];
    await expect(listTasks({ open: true })).rejects.toBeInstanceOf(DataError);
  });

  it('create_task_inserts_client_uuid_without_returning_then_reads_by_id', async () => {
    const row = { id: 'x' };
    replies.tasks = [{ data: null, error: null }, { data: row, error: null }];
    const saved = await createTask(TASK_INPUT);
    expect(saved).toEqual({ ...row, do_on: null });
    const [insert, read] = calls;
    expect(ops(insert)).toEqual(['insert']);
    const body = insert.ops[0][1][0] as Record<string, unknown>;
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).toMatchObject({ title: 'Call Sardor', notes: null, project_id: 'p1', assignee_id: 'friend', waiting_flag: true });
    expect(body).not.toHaveProperty('created_by'); // the database sets authorship
    expect(ops(read)).toEqual(['select', 'eq', 'maybeSingle']);
    expect(read.ops[1][1]).toEqual(['id', body.id]);
  });

  it('create_task_that_is_not_visible_after_insert_is_an_error', async () => {
    replies.tasks = [{ data: null, error: null }, { data: null, error: null }];
    const err = await createTask(TASK_INPUT).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('not_found');
  });

  it('update_task_sends_only_the_patch_trimmed', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: { id: 't1' }, error: null }];
    await updateTask('t1', { status: 'doing', notes: ' n ' });
    expect(calls[0].ops[0]).toEqual(['update', [{ status: 'doing', notes: 'n' }]]);
    expect(calls[0].ops[1]).toEqual(['eq', ['id', 't1']]);
  });

  it('update_task_filtered_by_rls_throws_not_found_and_never_inserts', async () => {
    replies.tasks = [{ data: [], error: null }];
    const err = await updateTask('t1', { title: 'X' }).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('not_found');
    expect(calls.flatMap(ops)).not.toContain('insert');
  });

  it('update_task_with_empty_patch_sends_nothing', async () => {
    replies.tasks = [{ data: { id: 't1' }, error: null }];
    await updateTask('t1', {});
    expect(calls.flatMap(ops)).not.toContain('update');
  });

  it('take_task_sends_only_assignee_id', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: { id: 't1', assignee_id: 'me' }, error: null }];
    const saved = await takeTask('t1', 'me');
    expect(calls[0].ops[0]).toEqual(['update', [{ assignee_id: 'me' }]]);
    expect(calls[0].ops[1]).toEqual(['eq', ['id', 't1']]);
    expect(saved.assignee_id).toBe('me');
  });

  it('take_task_of_zero_rows_is_not_found', async () => {
    replies.tasks = [{ data: [], error: null }];
    const err = await takeTask('t1', 'me').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('not_found');
  });

  it('set_do_on_writes_task_plans_only', async () => {
    replies.tasks = [{ data: { id: 't1' }, error: null }];
    await setDoOn('t1', '2026-12-10');
    const writes = calls.filter((c) => c.table === 'task_plans' && ops(c).includes('upsert'));
    expect(writes).toHaveLength(1);
    expect(writes[0].ops).toEqual([
      ['upsert', [{ task_id: 't1', do_on: '2026-12-10' }, { onConflict: 'task_id,person_id' }]],
    ]);
    expect(calls.filter((c) => c.table === 'tasks').flatMap(ops)).not.toContain('update');

    calls.length = 0;
    replies.tasks = [{ data: { id: 't1' }, error: null }];
    await setDoOn('t1', null);
    const clear = calls.filter((c) => c.table === 'task_plans' && ops(c).includes('delete'));
    expect(clear).toHaveLength(1);
    expect(clear[0].ops).toEqual([
      ['delete', []],
      ['eq', ['task_id', 't1']],
    ]);
    expect(calls.filter((c) => c.table === 'tasks').flatMap(ops)).not.toContain('update');
  });

  it('set_do_on_surfaces_an_rls_refusal', async () => {
    replies.task_plans = [{ data: null, error: { message: 'denied', code: '42501' } }];
    const err = await setDoOn('t1', '2026-12-10').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('42501');
  });

  it('set_do_on_returns_the_task_with_the_new_plan_merged', async () => {
    replies.tasks = [{ data: { id: 't1', title: 'A' }, error: null }];
    replies.task_plans = [{ data: null, error: null }, { data: { do_on: '2026-12-10' }, error: null }];
    const saved = await setDoOn('t1', '2026-12-10');
    expect(saved).toMatchObject({ id: 't1', do_on: '2026-12-10' });
  });

  it('list_tasks_merges_my_plans', async () => {
    replies.tasks = [{ data: [{ id: 't1', do_on: '1999-01-01' }, { id: 't2' }], error: null }];
    replies.task_plans = [{ data: [{ task_id: 't1', do_on: '2026-12-10' }], error: null }];
    const ts = await listTasks({});
    expect(ts.find((t) => t.id === 't1')?.do_on).toBe('2026-12-10');
    expect(ts.find((t) => t.id === 't2')?.do_on).toBeNull();
    const plan = calls.find((c) => c.table === 'task_plans');
    expect(plan?.ops[0]).toEqual(['select', ['task_id, do_on']]);
  });

  it('get_task_merges_my_plan_and_a_missing_task_reads_no_plan', async () => {
    replies.tasks = [{ data: { id: 't1' }, error: null }];
    replies.task_plans = [{ data: { do_on: '2026-12-12' }, error: null }];
    expect(await getTask('t1')).toMatchObject({ id: 't1', do_on: '2026-12-12' });
    const plan = calls.find((c) => c.table === 'task_plans');
    expect(plan?.ops).toContainEqual(['eq', ['task_id', 't1']]);

    calls.length = 0;
    replies.tasks = [{ data: null, error: null }];
    expect(await getTask('gone')).toBeNull();
    expect(calls.some((c) => c.table === 'task_plans')).toBe(false);
  });

  it('get_task_without_a_plan_has_do_on_null', async () => {
    replies.tasks = [{ data: { id: 't1', do_on: '1999-01-01' }, error: null }];
    replies.task_plans = [{ data: null, error: null }];
    expect((await getTask('t1'))?.do_on).toBeNull();
  });

  it('update_task_splits_do_on', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: { id: 't1' }, error: null }];
    await updateTask('t1', { title: 'X', do_on: '2026-12-11' });
    const writes = calls.filter((c) => c.ops.some(([op]) => op === 'update' || op === 'upsert'));
    expect(writes.map((c) => c.table)).toEqual(['tasks', 'task_plans']);
    expect(writes[0].ops[0]).toEqual(['update', [{ title: 'X' }]]);
    expect(writes[1].ops[0]).toEqual([
      'upsert',
      [{ task_id: 't1', do_on: '2026-12-11' }, { onConflict: 'task_id,person_id' }],
    ]);
  });

  it('update_task_with_only_do_on_skips_the_tasks_update', async () => {
    replies.tasks = [{ data: { id: 't1' }, error: null }];
    await updateTask('t1', { do_on: '2026-12-11' });
    expect(calls.filter((c) => c.table === 'tasks').flatMap(ops)).not.toContain('update');
    expect(calls.filter((c) => c.table === 'task_plans').flatMap(ops)).toContain('upsert');
  });

  it('update_task_with_do_on_null_clears_the_plan', async () => {
    replies.tasks = [{ data: { id: 't1' }, error: null }];
    await updateTask('t1', { do_on: null });
    expect(calls.filter((c) => c.table === 'task_plans').flatMap(ops)).toContain('delete');
  });

  it('update_task_without_do_on_does_not_write_plans', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: { id: 't1' }, error: null }];
    await updateTask('t1', { title: 'X' });
    const planOps = calls.filter((c) => c.table === 'task_plans').flatMap(ops);
    expect(planOps).not.toContain('upsert');
    expect(planOps).not.toContain('delete');
  });

  it('create_task_splits_do_on', async () => {
    replies.tasks = [{ data: null, error: null }, { data: { id: 'x' }, error: null }];
    await createTask({ ...TASK_INPUT, do_on: '2026-12-11' });
    const insert = calls[0];
    expect(insert.table).toBe('tasks');
    const body = insert.ops[0][1][0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('do_on');
    const plan = calls.find((c) => c.table === 'task_plans' && ops(c).includes('upsert'));
    expect(plan?.ops[0]).toEqual([
      'upsert',
      [{ task_id: body.id, do_on: '2026-12-11' }, { onConflict: 'task_id,person_id' }],
    ]);
    expect(calls.indexOf(plan!)).toBeGreaterThan(0);
  });

  it('create_task_without_do_on_writes_no_plan', async () => {
    replies.tasks = [{ data: null, error: null }, { data: { id: 'x' }, error: null }];
    await createTask({ ...TASK_INPUT, do_on: null });
    const body = calls[0].ops[0][1][0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('do_on');
    const planOps = calls.filter((c) => c.table === 'task_plans').flatMap(ops);
    expect(planOps).not.toContain('upsert');
    expect(planOps).not.toContain('delete');
  });

  it('create_task_whose_plan_is_refused_is_partial_and_carries_the_saved_task', async () => {
    replies.tasks = [{ data: null, error: null }, { data: { id: 'x', title: 'Call Sardor' }, error: null }];
    replies.task_plans = [{ data: null, error: { message: 'denied', code: '42501' } }];
    const err = await createTask({ ...TASK_INPUT, do_on: '2026-12-11' }).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('partial');
    expect(err.causeCode).toBe('42501');
    expect(err.saved).toMatchObject({ id: 'x', do_on: null });
    expect(calls[0].table).toBe('tasks');
    expect(ops(calls[0])).toEqual(['insert']); // the task was written, once
    expect(calls.filter((c) => c.table === 'tasks' && ops(c).includes('insert'))).toHaveLength(1);
  });

  it('update_task_whose_plan_is_refused_is_partial_after_the_task_write', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: { id: 't1', title: 'X' }, error: null }];
    replies.task_plans = [{ data: null, error: { message: 'denied', code: '42501' } }];
    const err = await updateTask('t1', { title: 'X', do_on: '2026-12-11' }).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('partial');
    expect(err.causeCode).toBe('42501');
    expect(err.saved).toMatchObject({ id: 't1', title: 'X' });
    expect(calls[0].ops[0]).toEqual(['update', [{ title: 'X' }]]);
  });

  it('partial_still_resolves_the_caller_when_the_read_back_fails_too', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: null, error: { message: 'boom', code: '500' } }];
    replies.task_plans = [{ data: null, error: { message: 'denied', code: '42501' } }];
    const r = await allowPartial(updateTask('t1', { title: 'X', do_on: '2026-12-11' }));
    expect(r).toEqual({ saved: null, partial: true });
  });

  it('allow_partial_passes_a_clean_save_and_rethrows_other_errors', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }, { data: { id: 't1' }, error: null }];
    const ok = await allowPartial(updateTask('t1', { title: 'X' }));
    expect(ok.partial).toBe(false);
    expect(ok.saved).toMatchObject({ id: 't1' });
    replies.tasks = [{ data: [], error: null }];
    await expect(allowPartial(updateTask('t1', { title: 'X' }))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('update_task_with_only_do_on_refused_stays_a_plain_error', async () => {
    replies.task_plans = [{ data: null, error: { message: 'denied', code: '42501' } }];
    const err = await updateTask('t1', { do_on: '2026-12-11' }).catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('42501');
  });

  it('list_all_tasks_pages_past_1000', async () => {
    const page = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: `t${from + i}` }));
    replies.tasks = [
      { data: page(1000, 0), error: null },
      { data: page(5, 1000), error: null },
    ];
    replies.task_plans = [{ data: [{ task_id: 't1004', do_on: '2026-12-10' }], error: null }];
    const ts = await listAllTasks();
    expect(ts).toHaveLength(1005);
    expect(ts[1004].do_on).toBe('2026-12-10');
    expect(ts[0].do_on).toBeNull();
    const taskCalls = calls.filter((c) => c.table === 'tasks');
    expect(taskCalls).toHaveLength(2);
    expect(taskCalls.map((c) => c.ops.find(([op]) => op === 'range'))).toEqual([
      ['range', [0, 999]],
      ['range', [1000, 1999]],
    ]);
    expect(taskCalls[0].ops).toEqual([
      ['select', ['*']],
      ['order', ['position']],
      ['order', ['id']],
      ['range', [0, 999]],
    ]);
  });

  it('list_all_tasks_stops_after_one_short_page', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }];
    expect(await listAllTasks()).toHaveLength(1);
    expect(calls.filter((c) => c.table === 'tasks')).toHaveLength(1);
  });

  it('list_my_plans_pages_and_builds_a_map', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ task_id: `t${i}`, do_on: '2026-12-10' }));
    replies.task_plans = [
      { data: rows, error: null },
      { data: [{ task_id: 'last', do_on: '2026-12-11' }], error: null },
    ];
    const m = await listMyPlans();
    expect(m.size).toBe(1001);
    expect(m.get('last')).toBe('2026-12-11');
    expect(calls.filter((c) => c.table === 'task_plans').flatMap((c) => c.ops.filter(([op]) => op === 'range'))).toEqual([
      ['range', [0, 999]],
      ['range', [1000, 1999]],
    ]);
  });

  it('list_my_plans_failure_is_a_data_error', async () => {
    replies.task_plans = [{ data: null, error: { message: 'boom', code: '500' } }];
    await expect(listMyPlans()).rejects.toBeInstanceOf(DataError);
  });

  it('move_task_writes_status_and_position_only', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }];
    await moveTask('t1', 'blocked', 1500);
    expect(calls[0].ops[0]).toEqual(['update', [{ status: 'blocked', position: 1500 }]]);
  });

  it('move_task_to_another_project_adds_project_id', async () => {
    replies.tasks = [{ data: [{ id: 't1' }], error: null }];
    await moveTask('t1', 'todo', 1000, 'p2');
    expect(calls[0].ops[0]).toEqual(['update', [{ status: 'todo', position: 1000, project_id: 'p2' }]]);
  });

  it('move_task_of_zero_rows_throws', async () => {
    replies.tasks = [{ data: [], error: null }];
    expect((await moveTask('t1', 'done', 1).catch((e) => e)).code).toBe('not_found');
  });

  it('delete_task_of_zero_rows_throws', async () => {
    replies.tasks = [{ data: [], error: null }];
    expect((await deleteTask('t1').catch((e) => e)).code).toBe('not_found');
  });

  it('realtime_tasks_off_by_default', () => {
    subscribeTasks(() => {})();
    expect(channels).toEqual([]);
  });

  it('realtime_tasks_unique_topics_when_enabled', () => {
    const a = subscribeTasks(() => {}, { enabled: true });
    const b = subscribeTasks(() => {}, { enabled: true });
    expect(channels[0]).not.toBe(channels[1]);
    a();
    b();
    expect(removed).toEqual(channels);
  });

  it('my_task_projects_calls_the_rpc', async () => {
    replies['rpc:hq_my_task_projects'] = [{ data: [{ id: 'p1', name: 'CRM' }], error: null }];
    expect(await listMyTaskProjects()).toEqual([{ id: 'p1', name: 'CRM' }]);
  });
});

describe('comments', () => {
  it('list_comments_oldest_first', async () => {
    await listComments('t1');
    expect(calls[0].table).toBe('task_comments');
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['eq', ['task_id', 't1']],
      ['order', ['created_at']],
    ]);
  });

  it('add_comment_inserts_client_uuid_with_author_without_returning_then_reads', async () => {
    replies.task_comments = [{ data: null, error: null }, { data: { id: 'c' }, error: null }];
    await addComment('t1', ' Hello ', 'me');
    const body = calls[0].ops[0][1][0] as Record<string, unknown>;
    expect(ops(calls[0])).toEqual(['insert']);
    expect(body).toMatchObject({ task_id: 't1', body: 'Hello', author_id: 'me' });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls[1].ops[1][1]).toEqual(['id', body.id]);
  });

  it('empty_comment_is_rejected_without_a_request', async () => {
    const err = await addComment('t1', '   ', 'me').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(calls).toHaveLength(0);
  });
});

describe('members', () => {
  it('set_member_new_inserts_without_returning', async () => {
    replies.project_members = [{ data: null, error: null }, { data: null, error: null }];
    await setMember('p1', 'friend', 'member');
    const [read, insert] = calls;
    expect(ops(read)).toEqual(['select', 'eq', 'eq', 'maybeSingle']);
    expect(insert.ops).toEqual([['insert', [{ project_id: 'p1', person_id: 'friend', role: 'member' }]]]);
  });

  it('set_member_same_role_writes_nothing', async () => {
    replies.project_members = [{ data: { role: 'member' }, error: null }];
    await setMember('p1', 'friend', 'member');
    expect(calls).toHaveLength(1);
  });

  it('set_member_role_change_deletes_then_inserts_no_update_grant', async () => {
    replies.project_members = [
      { data: { role: 'member' }, error: null },
      { data: [{ person_id: 'friend' }], error: null },
      { data: null, error: null },
    ];
    await setMember('p1', 'friend', 'cofounder');
    expect(calls.map(ops)).toEqual([['select', 'eq', 'eq', 'maybeSingle'], ['delete', 'eq', 'eq', 'select'], ['insert']]);
    expect(calls[2].ops[0][1][0]).toEqual({ project_id: 'p1', person_id: 'friend', role: 'cofounder' });
  });

  it('set_member_role_change_whose_insert_fails_restores_the_old_role', async () => {
    replies.project_members = [
      { data: { role: 'member' }, error: null },
      { data: [{ person_id: 'friend' }], error: null },
      { data: null, error: { message: 'denied', code: '42501' } },
      { data: null, error: null },
    ];
    const err = await setMember('p1', 'friend', 'cofounder').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(calls[3].ops[0][1][0]).toEqual({ project_id: 'p1', person_id: 'friend', role: 'member' });
  });

  it('remove_member_deletes_and_zero_rows_is_an_error', async () => {
    replies.project_members = [{ data: [], error: null }];
    const err = await setMember('p1', 'islom', null).catch((e) => e);
    expect(calls[0].ops).toEqual([
      ['delete', []],
      ['eq', ['project_id', 'p1']],
      ['eq', ['person_id', 'islom']],
      ['select', ['person_id']],
    ]);
    expect(err.code).toBe('not_found');
  });
  it('set_member_failed_restore_throws_partial_so_the_loss_is_not_silent', async () => {
    replies.project_members = [
      { data: { role: 'member' }, error: null },
      { data: [{ person_id: 'friend' }], error: null },
      { data: null, error: { message: 'denied', code: '42501' } },
      { data: null, error: { message: 'network', code: '' } },
    ];
    const err = await setMember('p1', 'friend', 'cofounder').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
    expect(err.code).toBe('partial');
    expect(calls).toHaveLength(4);
  });

  it('malformed_id_22P02_reads_as_not_found', async () => {
    const bad = { data: null, error: { message: 'invalid input syntax for type uuid: "nope"', code: '22P02' } };
    replies.projects = [bad];
    replies.tasks = [bad];
    expect(await getProject('nope')).toBeNull();
    expect(await getTask('nope')).toBeNull();
  });

  it('other_read_errors_still_throw', async () => {
    replies.projects = [{ data: null, error: { message: 'boom', code: '500' } }];
    const err = await getProject('00000000-0000-4000-a000-000000000001').catch((e) => e);
    expect(err).toBeInstanceOf(DataError);
  });
});

describe('goals', () => {
  it('get_goal_reads_the_month_row_or_null', async () => {
    replies.goals = [{ data: { month: '2026-12-01', text: 'x' }, error: null }, { data: null, error: null }];
    expect(await getGoal('2026-12-01')).toEqual({ month: '2026-12-01', text: 'x' });
    expect(await getGoal('2026-11-01')).toBeNull();
    expect(calls[0].table).toBe('goals');
    expect(calls[0].ops).toEqual([
      ['select', ['*']],
      ['eq', ['month', '2026-12-01']],
      ['maybeSingle', []],
    ]);
  });

  it('create_goal_inserts_without_returning_then_reads_back', async () => {
    const row = { month: '2026-12-01', text: 'Ship HQ360', amount: 5000000, currency: 'UZS' };
    replies.goals = [{ data: null, error: null }, { data: row, error: null }];
    const saved = await createGoal('2026-12-01', { text: '  Ship HQ360 ', amount: 5000000, currency: 'UZS' });
    expect(saved).toBe(row);
    expect(calls[0].ops).toEqual([['insert', [{ month: '2026-12-01', text: 'Ship HQ360', amount: 5000000, currency: 'UZS' }]]]);
    expect(calls[1].ops.map((o) => o[0])).toEqual(['select', 'eq', 'maybeSingle']);
  });

  it('update_goal_sends_only_the_given_columns', async () => {
    const row = { month: '2026-12-01', text: 'New' };
    replies.goals = [{ data: [{ month: '2026-12-01' }], error: null }, { data: row, error: null }];
    await updateGoal('2026-12-01', { text: ' New ' });
    expect(calls[0].ops).toEqual([
      ['update', [{ text: 'New' }]],
      ['eq', ['month', '2026-12-01']],
      ['select', ['month']],
    ]);
  });

  it('update_goal_that_matches_no_row_is_not_found', async () => {
    replies.goals = [{ data: [], error: null }];
    await expect(updateGoal('2026-12-01', { text: 'x' })).rejects.toMatchObject({ code: 'not_found' });
  });

  const FIELDS = { text: 'Close', amount: 5, currency: 'UZS' as const };
  const EXISTING = { month: '2026-12-01', text: 'Old', amount: 5, currency: 'UZS' as const };

  it('save_goal_with_existing_row_patches_only_changes_and_sends_nothing_when_equal', async () => {
    replies.goals = [{ data: [{ month: 'm' }], error: null }, { data: { ...EXISTING, text: 'Close' }, error: null }];
    await saveGoal('2026-12-01', FIELDS, EXISTING);
    expect(calls[0].ops[0]).toEqual(['update', [{ text: 'Close' }]]);
    calls.length = 0;
    const same = await saveGoal('2026-12-01', { text: 'Old', amount: 5, currency: 'UZS' }, EXISTING);
    expect(same).toBe(EXISTING);
    expect(calls).toHaveLength(0);
  });

  it('save_goal_insert_that_loses_a_race_falls_back_to_update_with_all_fields', async () => {
    const row = { month: '2026-12-01', ...FIELDS };
    replies.goals = [
      { data: null, error: { message: 'duplicate key', code: '23505' } },
      { data: [{ month: '2026-12-01' }], error: null },
      { data: row, error: null },
    ];
    expect(await saveGoal('2026-12-01', FIELDS, null)).toBe(row);
    expect(ops(calls[0])).toEqual(['insert']);
    expect(calls[1].ops[0]).toEqual(['update', [FIELDS]]);
    expect(calls[1].ops).toContainEqual(['eq', ['month', '2026-12-01']]);
  });

  it('save_goal_other_insert_errors_are_not_swallowed', async () => {
    replies.goals = [{ data: null, error: { message: 'denied', code: '42501' } }];
    await expect(saveGoal('2026-12-01', FIELDS, null)).rejects.toMatchObject({ code: '42501' });
    expect(calls).toHaveLength(1);
  });
});
