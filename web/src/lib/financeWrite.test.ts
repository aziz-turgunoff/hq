import { beforeEach, describe, expect, it, vi } from 'vitest';

// Recording stand-in for the supabase client. Nothing reaches a network.
type Call = { table?: string; fn?: string; ops: [string, unknown[]][] };
const calls: Call[] = [];
const replies: Record<string, { data: unknown; error: unknown }[]> = {};

function chain(key: string, call: Call) {
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'insert', 'delete', 'eq', 'single']) {
    q[op] = (...args: unknown[]) => {
      call.ops.push([op, args]);
      return q;
    };
  }
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(replies[key]?.shift() ?? { data: null, error: null }).then(res, rej);
  return q;
}
vi.mock('./supabase', () => ({
  supabase: {
    from: (t: string) => {
      const call: Call = { table: t, ops: [] };
      calls.push(call);
      return chain(`from:${t}`, call);
    },
    rpc: (fn: string, args: unknown) => {
      const call: Call = { fn, ops: [['args', [args]]] };
      calls.push(call);
      return chain(`rpc:${fn}`, call);
    },
  },
}));

const { createAccount, FinanceWriteError } = await import('./financeData');

const FIELDS = { name: 'Demo Card', bank: 'demobank', bank_name: 'Demo Bank', kind: 'card' as const, currency: 'USD' as const, last4: '4417', tracking: 'auto' as const };

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(replies)) delete replies[k];
});

describe('createAccount', () => {
  it('inserts the account, then saves the typed balance as a hand balance', async () => {
    replies['from:money_accounts'] = [{ data: { id: 'new-1' }, error: null }];
    const id = await createAccount(FIELDS, 1284.37, new Date('2026-12-24T00:00:00Z'));
    expect(id).toBe('new-1');
    expect(calls[0].table).toBe('money_accounts');
    expect(calls[0].ops.find((o) => o[0] === 'insert')?.[1][0]).toEqual(FIELDS);
    expect(calls[1].fn).toBe('hq_money_set_balance');
    expect(calls[1].ops[0][1][0]).toEqual({ p_account: 'new-1', p_amount: 1284.37, p_as_of: '2026-12-24T00:00:00.000Z', p_source: 'hand' });
  });
  it('without a balance it writes the account only', async () => {
    replies['from:money_accounts'] = [{ data: { id: 'new-2' }, error: null }];
    await createAccount(FIELDS, null, new Date());
    expect(calls.map((c) => c.table ?? c.fn)).toEqual(['money_accounts']);
  });
  it('if the balance fails, the new account is removed again and the error says so', async () => {
    replies['from:money_accounts'] = [{ data: { id: 'new-3' }, error: null }, { data: null, error: null }];
    replies['rpc:hq_money_set_balance'] = [{ data: null, error: { message: 'boom', code: 'XX000' } }];
    await expect(createAccount(FIELDS, 5, new Date())).rejects.toMatchObject({ name: 'FinanceWriteError', code: 'balance_failed', cleaned: true });
    const del = calls.find((c) => c.ops.some((o) => o[0] === 'delete'));
    expect(del?.table).toBe('money_accounts');
    expect(del?.ops.find((o) => o[0] === 'eq')?.[1]).toEqual(['id', 'new-3']);
  });
  it('if the balance fails and the removal fails too, the error says an account was left behind', async () => {
    replies['from:money_accounts'] = [{ data: { id: 'new-4' }, error: null }, { data: null, error: { message: 'no' } }];
    replies['rpc:hq_money_set_balance'] = [{ data: null, error: { message: 'boom' } }];
    await expect(createAccount(FIELDS, 5, new Date())).rejects.toMatchObject({ code: 'balance_failed', cleaned: false });
  });
  it('a duplicate card (same bank, last four, currency) is reported as such, nothing else is written', async () => {
    replies['from:money_accounts'] = [{ data: null, error: { message: 'duplicate key', code: '23505' } }];
    await expect(createAccount(FIELDS, 5, new Date())).rejects.toMatchObject({ code: 'duplicate' });
    expect(calls).toHaveLength(1);
    expect(FinanceWriteError).toBeTypeOf('function');
  });
});
