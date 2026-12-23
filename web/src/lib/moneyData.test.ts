import { beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';

// Recording stand-in for the supabase client (as in data.test.ts), plus functions.invoke for the
// usd-rate Edge Function. Nothing here reaches a network.
type Call = { table: string; ops: [string, unknown[]][] };
const calls: Call[] = [];
const replies: Record<string, { data: unknown; error: unknown }[]> = {};
const invokes: { name: string; opts: unknown }[] = [];
/** Replies for usd-rate by date: a number (200) or an HTTP status (error). */
const rates: Record<string, number | { status: number }> = {};

function chain(table: string) {
  const call: Call = { table, ops: [] };
  calls.push(call);
  const reply = () => replies[table]?.shift() ?? { data: [], error: null };
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'is', 'in', 'lt', 'order', 'limit', 'maybeSingle']) {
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
    functions: {
      invoke: async (name: string, opts: unknown) => {
        invokes.push({ name, opts });
        const date = new URL(`https://x/${name}`).searchParams.get('date') ?? '';
        const r = rates[date];
        if (typeof r === 'number') return { data: { rate_date: date, rate: r }, error: null };
        const status = r?.status ?? 503;
        return { data: null, error: { name: 'FunctionsHttpError', message: 'non-2xx', context: new Response('{}', { status }) } };
      },
    },
  },
}));

const {
  fetchUsdRate,
  clearRateCache,
  listMoney,
  createMoney,
  updateMoney,
  upsertMoney,
  deleteMoney,
  backfillRates,
  listPeople,
  createPerson,
  updatePerson,
  setPersonActive,
  openTaskCounts,
  DataError,
} = await import('./data');

beforeEach(() => {
  calls.length = 0;
  invokes.length = 0;
  for (const k of Object.keys(replies)) delete replies[k];
  for (const k of Object.keys(rates)) delete rates[k];
  clearRateCache();
});

const ops = (c: Call) => c.ops.map(([op]) => op);
const arg = (c: Call, op: string) => c.ops.find(([o]) => o === op)?.[1];

const ROW = {
  id: 'm1',
  project_id: 'proj',
  kind: 'spend',
  amount: '1200000.00',
  currency: 'UZS',
  category: null,
  entry_date: '2026-12-05',
  usd_rate: '12084.4700',
  paid_by: 'p-owner',
  note: null,
  created_by: 'p-owner',
  created_at: '2026-12-05T10:00:00Z',
};
const FIELDS = {
  project_id: 'proj',
  kind: 'spend' as const,
  amount: 1_200_000,
  currency: 'UZS' as const,
  category: null,
  entry_date: '2026-12-05',
  paid_by: 'p-owner',
  note: null,
};
const NOW = new Date('2026-12-06T09:00:00Z');

describe('fetchUsdRate (usd-rate Edge Function)', () => {
  it('calls usd-rate with GET and the date, and caches the answer', async () => {
    rates['2026-12-05'] = 12084.47;
    expect(await fetchUsdRate('2026-12-05', NOW)).toBe(12084.47);
    expect(await fetchUsdRate('2026-12-05', NOW)).toBe(12084.47);
    expect(invokes).toHaveLength(1);
    expect(invokes[0].name).toBe('usd-rate?date=2026-12-05');
    expect(invokes[0].opts).toMatchObject({ method: 'GET' });
  });

  it('is null on 503 (no rate) and does not cache the miss', async () => {
    rates['2026-12-04'] = { status: 503 };
    expect(await fetchUsdRate('2026-12-04', NOW)).toBeNull();
    rates['2026-12-04'] = 12000;
    expect(await fetchUsdRate('2026-12-04', NOW)).toBe(12000);
  });

  it('does not ask for a future date (the function refuses it)', async () => {
    expect(await fetchUsdRate('2026-12-07', NOW)).toBeNull();
    expect(invokes).toHaveLength(0);
  });
});

describe('money entries', () => {
  it('listMoney maps numeric strings and filters by project', async () => {
    replies.money_entries = [{ data: [ROW], error: null }];
    const rows = await listMoney({ projectId: 'proj' });
    expect(rows[0].amount).toBe(1_200_000);
    expect(rows[0].usd_rate).toBe(12084.47);
    expect(arg(calls[0], 'eq')).toEqual(['project_id', 'proj']);
    // card entries (migration 015) are never part of project money: always filtered out
    expect(ops(calls[0])).toEqual(['select', 'is', 'eq', 'order', 'order', 'limit']);
    expect(arg(calls[0], 'is')).toEqual(['account_id', null]);
  });

  it('listMoney personal filters project_id is null', async () => {
    await listMoney({ personal: true });
    const isCalls = calls[0].ops.filter(([o]) => o === 'is').map(([, a]) => a);
    expect(isCalls).toEqual([['account_id', null], ['project_id', null]]);
  });

  it('createMoney fetches the rate for entry_date, inserts with a client uuid and no RETURNING, then reads back', async () => {
    rates['2026-12-05'] = 12084.47;
    replies.money_entries = [{ data: null, error: null }, { data: ROW, error: null }];
    const saved = await createMoney(FIELDS, NOW);
    expect(invokes.map((i) => i.name)).toEqual(['usd-rate?date=2026-12-05']);
    const [insert, read] = calls;
    expect(ops(insert)).toEqual(['insert']);
    const body = (arg(insert, 'insert') as [Record<string, unknown>])[0];
    expect(body).toMatchObject({ ...FIELDS, usd_rate: 12084.47 });
    expect(String(body.id)).toMatch(/^[0-9a-f-]{36}$/);
    expect(body).not.toHaveProperty('created_by');
    expect(arg(read, 'eq')).toEqual(['id', body.id]);
    expect(saved.amount).toBe(1_200_000);
  });

  it('createMoney saves with a null rate when usd-rate answers 503', async () => {
    rates['2026-12-05'] = { status: 503 };
    replies.money_entries = [{ data: null, error: null }, { data: { ...ROW, usd_rate: null }, error: null }];
    const saved = await createMoney(FIELDS, NOW);
    expect((arg(calls[0], 'insert') as [Record<string, unknown>])[0].usd_rate).toBeNull();
    expect(saved.usd_rate).toBeNull();
  });

  it('updateMoney sends only the changed columns; a new date brings its own rate', async () => {
    rates['2026-12-01'] = 12010;
    replies.money_entries = [{ data: [{ id: 'm1' }], error: null }, { data: ROW, error: null }];
    await updateMoney('m1', { entry_date: '2026-12-01' }, NOW);
    expect(arg(calls[0], 'update')).toEqual([{ entry_date: '2026-12-01', usd_rate: 12010 }]);
    expect(arg(calls[0], 'eq')).toEqual(['id', 'm1']);
  });

  it('updateMoney without a date change does not call usd-rate', async () => {
    replies.money_entries = [{ data: [{ id: 'm1' }], error: null }, { data: ROW, error: null }];
    await updateMoney('m1', { note: 'x' }, NOW);
    expect(invokes).toHaveLength(0);
    expect(arg(calls[0], 'update')).toEqual([{ note: 'x' }]);
  });

  it('updateMoney touching 0 rows is not_found', async () => {
    replies.money_entries = [{ data: [], error: null }];
    await expect(updateMoney('m1', { note: 'x' }, NOW)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('upsertMoney creates without an existing row, updates only changes with one, and sends nothing when unchanged', async () => {
    rates['2026-12-05'] = 12084.47;
    replies.money_entries = [{ data: null, error: null }, { data: ROW, error: null }];
    await upsertMoney(FIELDS, null, NOW);
    expect(ops(calls[0])).toEqual(['insert']);

    calls.length = 0;
    const existing = (await import('./money')).moneyFromRow(ROW);
    expect(await upsertMoney(FIELDS, existing, NOW)).toBe(existing);
    expect(calls).toHaveLength(0);

    replies.money_entries = [{ data: [{ id: 'm1' }], error: null }, { data: ROW, error: null }];
    await upsertMoney({ ...FIELDS, category: 'Ads' }, existing, NOW);
    expect(arg(calls[0], 'update')).toEqual([{ category: 'Ads' }]);
  });

  it('upsertMoney retries the rate for an existing entry that has none', async () => {
    rates['2026-12-05'] = 12084.47;
    const existing = (await import('./money')).moneyFromRow({ ...ROW, usd_rate: null });
    replies.money_entries = [{ data: [{ id: 'm1' }], error: null }, { data: ROW, error: null }];
    await upsertMoney({ ...FIELDS, note: 'n' }, existing, NOW);
    expect(arg(calls[0], 'update')).toEqual([{ note: 'n', usd_rate: 12084.47 }]);
  });

  it('deleteMoney touching 0 rows is not_found', async () => {
    replies.money_entries = [{ data: [], error: null }];
    await expect(deleteMoney('m1')).rejects.toBeInstanceOf(DataError);
    replies.money_entries = [{ data: [{ id: 'm1' }], error: null }];
    await deleteMoney('m1');
    expect(ops(calls[1])).toEqual(['delete', 'eq', 'select']);
  });
});

describe('backfillRates', () => {
  it('fills null rates for past dates only and skips today, future dates and 503s', async () => {
    rates['2026-12-01'] = 12010;
    rates['2026-12-03'] = { status: 503 };
    replies.money_entries = [
      {
        data: [
          { ...ROW, id: 'a', entry_date: '2026-12-01', usd_rate: null },
          { ...ROW, id: 'b', entry_date: '2026-12-01', usd_rate: null },
          { ...ROW, id: 'c', entry_date: '2026-12-03', usd_rate: null },
          // the query already excludes these; the client checks again
          { ...ROW, id: 'd', entry_date: '2026-12-06', usd_rate: null },
          { ...ROW, id: 'e', entry_date: '2026-12-09', usd_rate: null },
        ],
        error: null,
      },
      { data: [{ id: 'a' }, { id: 'b' }], error: null },
    ];
    const res = await backfillRates(NOW);
    expect(res).toEqual({ filled: 2, skipped: 1 });
    const [query, patch] = calls;
    expect(arg(query, 'is')).toEqual(['usd_rate', null]);
    expect(arg(query, 'lt')).toEqual(['entry_date', '2026-12-06']);
    expect(invokes.map((i) => i.name)).toEqual(['usd-rate?date=2026-12-01', 'usd-rate?date=2026-12-03']);
    expect(calls).toHaveLength(2); // one PATCH: 12-03 had no rate
    expect(arg(patch, 'update')).toEqual([{ usd_rate: 12010 }]);
    expect(arg(patch, 'in')).toEqual(['id', ['a', 'b']]);
    expect(arg(patch, 'is')).toEqual(['usd_rate', null]); // never overwrites a rate set meanwhile
  });

  it('does not re-ask a date that had no rate in the last 10 minutes; asks again after', async () => {
    rates['2026-12-03'] = { status: 503 };
    const missing = { data: [{ ...ROW, id: 'c', entry_date: '2026-12-03', usd_rate: null }], error: null };
    replies.money_entries = [missing, missing, missing];
    expect(await backfillRates(NOW)).toEqual({ filled: 0, skipped: 1 });
    // Money remounts (tab switch) 5 minutes later: no second call to usd-rate
    expect(await backfillRates(new Date(NOW.getTime() + 5 * 60_000))).toEqual({ filled: 0, skipped: 1 });
    expect(invokes).toHaveLength(1);
    // 11 minutes later it asks again
    expect(await backfillRates(new Date(NOW.getTime() + 11 * 60_000))).toEqual({ filled: 0, skipped: 1 });
    expect(invokes).toHaveLength(2);
  });

  it('a save still asks for a date backfill recently missed', async () => {
    rates['2026-12-03'] = { status: 503 };
    replies.money_entries = [{ data: [{ ...ROW, id: 'c', entry_date: '2026-12-03', usd_rate: null }], error: null }];
    await backfillRates(NOW);
    rates['2026-12-03'] = 12030;
    expect(await fetchUsdRate('2026-12-03', new Date(NOW.getTime() + 60_000))).toBe(12030);
    expect(invokes).toHaveLength(2);
  });

  it('does nothing when no entry lacks a rate', async () => {
    replies.money_entries = [{ data: [], error: null }];
    expect(await backfillRates(NOW)).toEqual({ filled: 0, skipped: 0 });
    expect(invokes).toHaveLength(0);
  });
});

describe('people', () => {
  const PERSON = { id: 'p1', auth_user_id: null, name: 'Islom', telegram_username: 'islom_k', telegram_user_id: null, language: 'ru', is_owner: false, can_create_projects: false, active: true, created_at: '2026-12-01T00:00:00Z' };

  it('listPeople reads people ordered by name', async () => {
    replies.people = [{ data: [PERSON], error: null }];
    expect(await listPeople()).toEqual([PERSON]);
    expect(arg(calls[0], 'order')).toEqual(['name']);
  });

  it('createPerson stores the username lowercase without @, client uuid, no RETURNING', async () => {
    replies.people = [{ data: null, error: null }, { data: PERSON, error: null }];
    await createPerson({ name: ' Islom ', telegram_username: '@Islom_K', language: 'ru', can_create_projects: false });
    const body = (arg(calls[0], 'insert') as [Record<string, unknown>])[0];
    expect(ops(calls[0])).toEqual(['insert']);
    expect(body).toMatchObject({ name: 'Islom', telegram_username: 'islom_k', language: 'ru', can_create_projects: false });
    expect(body).not.toHaveProperty('is_owner');
  });

  it('createPerson refuses an invalid username before any request', async () => {
    await expect(createPerson({ name: 'X', telegram_username: 'a b', language: 'en', can_create_projects: false })).rejects.toMatchObject({ code: 'invalid_username' });
    expect(calls).toHaveLength(0);
  });

  it('createPerson passes a duplicate username through as 23505', async () => {
    replies.people = [{ data: null, error: { message: 'duplicate key', code: '23505' } }];
    await expect(createPerson({ name: 'X', telegram_username: 'islom_k', language: 'en', can_create_projects: false })).rejects.toMatchObject({ code: '23505' });
  });

  it('updatePerson normalises a changed username and sends only the patch', async () => {
    replies.people = [{ data: [{ id: 'p1' }], error: null }, { data: PERSON, error: null }];
    await updatePerson('p1', { telegram_username: '@NEW_name' });
    expect(arg(calls[0], 'update')).toEqual([{ telegram_username: 'new_name' }]);
  });

  it('setPersonActive writes only active; 0 rows is not_found', async () => {
    replies.people = [{ data: [{ id: 'p1' }], error: null }];
    await setPersonActive('p1', false);
    expect(arg(calls[0], 'update')).toEqual([{ active: false }]);
    replies.people = [{ data: [], error: null }];
    await expect(setPersonActive('p1', true)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('openTaskCounts counts open tasks per assignee', async () => {
    replies.tasks = [{ data: [{ assignee_id: 'a' }, { assignee_id: 'a' }, { assignee_id: 'b' }, { assignee_id: null }], error: null }];
    const counts = await openTaskCounts();
    expect([...counts]).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    expect(arg(calls[0], 'neq')).toEqual(['status', 'done']);
  });
});
