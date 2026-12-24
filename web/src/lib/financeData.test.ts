import { beforeEach, describe, expect, it, vi } from 'vitest';
import { balanceOf } from './finance';

// The new page against a database WITHOUT migration 016: rows have none of the new columns, hq_money_to_sort does not exist.
// Recording stand-in for the supabase client; nothing reaches a network.
const tables: Record<string, Record<string, unknown>[]> = {};
let rpcReply: { data: unknown; error: unknown } | 'throw' = { data: null, error: null };
const selected: string[] = [];

function chain(table: string) {
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'order', 'limit', 'not']) {
    q[op] = (...args: unknown[]) => {
      if (op === 'select') selected.push(`${table}:${String(args[0])}`);
      return q;
    };
  }
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(res, rej);
  return q;
}
vi.mock('./supabase', () => ({
  supabase: {
    from: (t: string) => chain(t),
    rpc: () => (rpcReply === 'throw' ? Promise.reject(new Error('network')) : Promise.resolve(rpcReply)),
  },
}));

const { loadFinance } = await import('./financeData');

// rows exactly as the 015 database returns them: no account_amount, account_basis, account_gap, settled
const ACC_UZS = { id: 'a-uzs', name: 'Demo Bank', bank: 'demobank', bank_name: 'Demo Bank', kind: 'card', currency: 'UZS', last4: '4417', tracking: 'auto', archived_at: null, created_at: '2026-12-01T00:00:00Z' };
const ACC_USD = { ...ACC_UZS, id: 'a-usd', currency: 'USD' };
const BAL = [
  { id: 'b1', account_id: 'a-uzs', amount: '4903999.75', as_of: '2026-12-24T14:00:00Z', source: 'bank', created_at: '2026-12-24T14:01:00Z' },
  { id: 'b2', account_id: 'a-usd', amount: '1284.37', as_of: '2026-12-24T16:00:00Z', source: 'bank', created_at: '2026-12-24T16:01:00Z' },
];
const ENT = [
  { id: 'e1', kind: 'spend', amount: '50000.00', currency: 'UZS', category: null, entry_date: '2026-12-25', usd_rate: null, account_id: 'a-uzs', payee: 'Corner Market', occurred_at: '2026-12-25T10:00:00Z', transfer_id: null, external_id: 'demo-1', created_at: '2026-12-25T10:01:00Z' },
];

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  selected.length = 0;
  tables.money_accounts = [ACC_UZS, ACC_USD];
  tables.money_balances = BAL;
  tables.money_transfers = [];
  tables.money_entries = ENT;
  tables.usd_rates = [{ rate: '12100.0000' }];
});

describe('the page against a database without migration 016', () => {
  it('a missing hq_money_to_sort (PostgREST says the function is not found) leaves the page with no lines to sort', async () => {
    rpcReply = { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.hq_money_to_sort without parameters in the schema cache' } };
    const d = await loadFinance();
    expect(d.sort).toEqual([]);
    expect(d.accounts).toHaveLength(2);
    expect(d.entries).toHaveLength(1);
  });
  it('a rejected rpc (network, 404) is the same: no lines, no error', async () => {
    rpcReply = 'throw';
    const d = await loadFinance();
    expect(d.sort).toEqual([]);
  });
  it('select * only: nothing names a column that 016 adds, so the reads cannot fail on an older schema', async () => {
    rpcReply = { data: null, error: { code: '42883', message: 'function does not exist' } };
    await loadFinance();
    for (const s of selected) expect(s.endsWith(':*') || s.endsWith(':rate')).toBe(true);
    expect(selected.some((s) => /account_amount|account_basis|account_gap|settled/.test(s))).toBe(false);
  });
  it('rows without the new fields read as "none": entries have no account_amount, balances count as settled', async () => {
    rpcReply = { data: null, error: { code: 'PGRST202', message: 'not found' } };
    const d = await loadFinance();
    expect(d.entries[0].account_amount).toBeNull();
    expect(d.entries[0].account_gap).toBeNull();
    expect(d.balances[0].settled).toBeUndefined();
    const uzs = balanceOf(d.accounts[0], d.balances, d.entries, d.transfers);
    // 4903999.75 at 19:00 (+05) and a 50000 spend after it: an estimate of 4853999.75, exactly as before 016
    expect(uzs).toMatchObject({ amount: 4853999.75, kind: 'estimate', movedSince: 1 });
    const usd = balanceOf(d.accounts[1], d.balances, d.entries, d.transfers);
    expect(usd).toMatchObject({ amount: 1284.37, kind: 'bank', movedSince: 0 });
  });
});
