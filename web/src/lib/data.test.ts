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
  for (const op of ['select', 'insert', 'update', 'delete', 'eq', 'order', 'maybeSingle']) {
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

const { createProject, updateProject, subscribeProjects, DataError } = await import('./data');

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
