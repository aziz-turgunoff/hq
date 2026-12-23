import { describe, expect, it } from 'vitest';
import type { MoneyAccount, MoneyBalance, MoneyEntry, MoneyTransfer } from '../../../shared/types';
import { ageParts, balanceOf, changePct, changeTone, groupAccounts, kindTotals, operations, previousMonth, spendingByCategory, toSort, totalsOf } from './finance';

const acc = (id: string, o: Partial<MoneyAccount> = {}): MoneyAccount => ({
  id, name: id, bank: 'Demo Bank', kind: 'card', currency: 'UZS', last4: null, tracking: 'hand', archived_at: null, created_at: '2026-12-01T00:00:00Z', ...o,
});
const bal = (account_id: string, amount: number, as_of: string, source: 'bank' | 'hand' = 'bank'): MoneyBalance => ({ id: `${account_id}-${as_of}-${source}`, account_id, amount, as_of, source });
const ent = (o: Partial<MoneyEntry>): MoneyEntry => ({
  id: 'e' + Math.random(), project_id: null, kind: 'spend', amount: 1000, currency: 'UZS', category: null, entry_date: '2026-12-10', usd_rate: null, paid_by: null, note: null,
  account_id: 'a1', occurred_at: '2026-12-10T10:00:00Z', created_by: null, created_at: '2026-12-10T10:00:00Z', ...o,
} as MoneyEntry);
const tr = (o: Partial<MoneyTransfer>): MoneyTransfer => ({
  id: 't' + Math.random(), from_account_id: 'a1', to_account_id: 'a2', from_amount: 500, to_amount: 500, occurred_at: '2026-12-10T12:00:00Z', entry_date: '2026-12-10', note: null, ...o,
});

describe('balanceOf', () => {
  it('no snapshot: no balance, never a guess', () => {
    expect(balanceOf(acc('a1'), [], [ent({})], [])).toBeNull();
  });
  it('a snapshot with nothing after it keeps its own source', () => {
    expect(balanceOf(acc('a1'), [bal('a1', 5000, '2026-12-10T09:00:00Z', 'bank')], [], [])).toMatchObject({ amount: 5000, kind: 'bank', movedSince: 0 });
    expect(balanceOf(acc('a1'), [bal('a1', 5000, '2026-12-10T09:00:00Z', 'hand')], [], [])).toMatchObject({ kind: 'hand' });
  });
  it('later entries and transfers make it an estimate, at the snapshot time', () => {
    const v = balanceOf(
      acc('a1'),
      [bal('a1', 10000, '2026-12-10T09:00:00Z')],
      [ent({ amount: 300 }), ent({ kind: 'income', amount: 50 }), ent({ amount: 999, occurred_at: '2026-12-10T08:00:00Z' })],
      [tr({ from_amount: 500, to_amount: 500 })],
    );
    expect(v).toMatchObject({ amount: 10000 - 300 + 50 - 500, kind: 'estimate', movedSince: 3, asOf: '2026-12-10T09:00:00Z' });
  });
  it('the receiving side of a transfer adds its own amount (cross currency)', () => {
    const t = tr({ from_account_id: 'u', to_account_id: 'd', from_amount: 1_210_000, to_amount: 100 });
    expect(balanceOf(acc('d', { currency: 'USD' }), [bal('d', 20, '2026-12-01T00:00:00Z')], [], [t])).toMatchObject({ amount: 120, kind: 'estimate' });
    expect(balanceOf(acc('u'), [bal('u', 2_000_000, '2026-12-01T00:00:00Z')], [], [t])).toMatchObject({ amount: 790_000 });
  });
  it('uses the newest snapshot; at the same time the bank figure wins', () => {
    const rows = [bal('a1', 1, '2026-12-01T00:00:00Z'), bal('a1', 2, '2026-12-05T00:00:00Z', 'hand'), bal('a1', 3, '2026-12-05T00:00:00Z', 'bank')];
    expect(balanceOf(acc('a1'), rows, [], [])).toMatchObject({ amount: 3, kind: 'bank' });
  });
  it('entries of another account do not move it', () => {
    expect(balanceOf(acc('a1'), [bal('a1', 100, '2026-12-01T00:00:00Z')], [ent({ account_id: 'zz', amount: 50 })], [])).toMatchObject({ amount: 100, kind: 'bank' });
  });
});

describe('age', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  it('buckets', () => {
    expect(ageParts('2026-12-10T11:59:00Z', now)).toEqual({ unit: 'now', n: 0 });
    expect(ageParts('2026-12-10T11:30:00Z', now)).toEqual({ unit: 'min', n: 30 });
    expect(ageParts('2026-12-10T07:00:00Z', now)).toEqual({ unit: 'h', n: 5 });
    expect(ageParts('2026-12-05T12:00:00Z', now)).toEqual({ unit: 'd', n: 5 });
  });
});

describe('groupAccounts', () => {
  it('one card with two currencies is one group, UZS first; archived are hidden; cash last', () => {
    const g = groupAccounts([
      acc('cash', { kind: 'cash', name: 'Cash' }),
      acc('usd', { currency: 'USD', last4: '4417', name: 'Visa' }),
      acc('uzs', { currency: 'UZS', last4: '4417', name: 'Visa' }),
      acc('old', { archived_at: '2026-01-01T00:00:00Z', last4: '1111' }),
    ]);
    expect(g.map((x) => x.key)).toHaveLength(2);
    expect(g[0].accounts.map((a) => a.id)).toEqual(['uzs', 'usd']);
    expect(g[1].kind).toBe('cash');
  });
  it('the same last four at another bank is another card', () => {
    expect(groupAccounts([acc('x', { last4: '1234', bank: 'A' }), acc('y', { last4: '1234', bank: 'B' })])).toHaveLength(2);
  });
});

describe('kindTotals', () => {
  it('splits cards, cash and savings in so\u2019m at one rate', () => {
    const accounts = [acc('c', { kind: 'card' }), acc('d', { kind: 'cash', currency: 'USD' }), acc('s', { kind: 'savings' })];
    const view = (id: string, currency: 'UZS' | 'USD', amount: number) => [id, { accountId: id, currency, amount, asOf: '', kind: 'bank' as const, movedSince: 0 }] as const;
    const views = new Map([view('c', 'UZS', 1_000_000), view('d', 'USD', 100), view('s', 'UZS', 5_000_000)]);
    expect(kindTotals(accounts, views, 12_000)).toEqual({ card: 1_000_000, cash: 1_200_000, savings: 5_000_000 });
    expect(kindTotals(accounts, views, null).cash).toBe(0);
  });
});

describe('transfers with one side', () => {
  it('a half transfer moves only the side we know, and a card we only meet as an end is not listed', () => {
    const half = tr({ from_account_id: 'a1', to_account_id: null, to_amount: null, from_amount: 700 });
    expect(balanceOf(acc('a1'), [bal('a1', 1000, '2026-12-01T00:00:00Z')], [], [half])).toMatchObject({ amount: 300, kind: 'estimate' });
    expect(balanceOf(acc('a2'), [bal('a2', 1000, '2026-12-01T00:00:00Z')], [], [half])).toMatchObject({ amount: 1000, kind: 'bank' });
    expect(groupAccounts([acc('x', { tracking: 'none', last4: '9999' }), acc('y')]).map((g) => g.key)).toEqual(['y']);
  });
});

describe('totalsOf', () => {
  const v = (currency: 'UZS' | 'USD', amount: number, kind: 'bank' | 'estimate' = 'bank') => ({ accountId: 'x', currency, amount, asOf: '', kind, movedSince: 0 }) as const;
  it('converts both ways at one rate and flags estimates and missing', () => {
    const t = totalsOf([v('UZS', 1_210_000), v('USD', 100, 'estimate'), null], 12_100);
    expect(t).toMatchObject({ uzs: 2_420_000, usd: 200, includesEstimate: true, missing: 1, rate: 12_100 });
  });
  it('without a rate each total is only its own currency', () => {
    expect(totalsOf([v('UZS', 500), v('USD', 7)], null)).toMatchObject({ uzs: 500, usd: 7, rate: null });
  });
});

describe('spendingByCategory', () => {
  const rate = 12_000;
  const rows = [
    ent({ category: 'Food', amount: 100_000, entry_date: '2026-12-03' }),
    ent({ category: 'Food', amount: 50_000, entry_date: '2026-12-09' }),
    ent({ category: 'Food', amount: 90_000, entry_date: '2026-11-20' }),
    ent({ category: 'Taxi', amount: 10, currency: 'USD', usd_rate: 12_500, entry_date: '2026-12-04' }),
    ent({ category: null, amount: 20_000, entry_date: '2026-12-05' }),
    ent({ kind: 'income', amount: 9_999_999, entry_date: '2026-12-05', category: 'Salary' }),
    ent({ account_id: null, project_id: 'p1', category: 'Ads', amount: 777_000, entry_date: '2026-12-05' }),
    ent({ category: 'Fun', amount: 5, currency: 'USD', usd_rate: null, entry_date: '2026-12-06' }),
  ];
  it('sums per category, compares with last month, ignores income and project entries', () => {
    const s = spendingByCategory(rows, '2026-12', rate);
    expect(s.previousMonth).toBe('2026-11');
    expect(s.rows[0]).toEqual({ category: 'Food', amount: 150_000, previous: 90_000, previousFull: 90_000 });
    expect(s.rows.find((r) => r.category === 'Taxi')?.amount).toBe(125_000);
    expect(s.rows.find((r) => r.category === null)?.amount).toBe(20_000);
    expect(s.rows.find((r) => r.category === 'Fun')?.amount).toBe(60_000); // fallback rate
    expect(s.rows.some((r) => r.category === 'Ads' || r.category === 'Salary')).toBe(false);
    expect(s.total).toBe(150_000 + 125_000 + 20_000 + 60_000);
    expect(s.previousTotal).toBe(90_000);
  });
  it('a running month is compared with the same days of last month, the full month is kept beside it', () => {
    const s = spendingByCategory(rows, '2026-12', rate, 10);
    const food = s.rows.find((r) => r.category === 'Food')!;
    expect(food).toMatchObject({ amount: 150_000, previous: 0, previousFull: 90_000 }); // the November entry is on the 20th
    expect(s.previousTotal).toBe(0);
    expect(s.previousFullTotal).toBe(90_000);
    expect(spendingByCategory(rows, '2026-12', rate, 25).rows.find((r) => r.category === 'Food')?.previous).toBe(90_000);
  });
  it('only a move of 10 % or more is coloured', () => {
    expect([changeTone(null), changeTone(9), changeTone(-9), changeTone(10), changeTone(-10), changeTone(1)]).toEqual(['flat', 'flat', 'flat', 'up', 'down', 'flat']);
  });
  it('a dollar entry with no rate and no fallback is skipped and counted', () => {
    const s = spendingByCategory(rows, '2026-12', null);
    expect(s.skipped).toBe(1);
    expect(s.rows.some((r) => r.category === 'Fun')).toBe(false);
  });
  it('previousMonth wraps the year; changePct is null with no base', () => {
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(changePct(150, 100)).toBe(50);
    expect(changePct(50, 0)).toBeNull();
  });
});

describe('toSort and operations', () => {
  it('toSort: card entries without a category, newest first', () => {
    const a = ent({ id: 'a', occurred_at: '2026-12-01T00:00:00Z' });
    const b = ent({ id: 'b', occurred_at: '2026-12-02T00:00:00Z' });
    const c = ent({ id: 'c', category: 'Food' });
    const d = ent({ id: 'd', account_id: null, project_id: 'p' });
    expect(toSort([a, b, c, d]).map((e) => e.id)).toEqual(['b', 'a']);
  });
  it('operations: filter by card and by type; a transfer shows for either side', () => {
    const e1 = ent({ id: 'e1', account_id: 'a1' });
    const e2 = ent({ id: 'e2', account_id: 'a2', kind: 'income', occurred_at: '2026-12-10T11:00:00Z' });
    const t1 = tr({ id: 't1', from_account_id: 'a1', to_account_id: 'a3' });
    const all = operations([e1, e2], [t1], { accountIds: null, type: 'all' });
    expect(all.map((o) => o.id)).toEqual(['t1', 'e2', 'e1']);
    expect(operations([e1, e2], [t1], { accountIds: new Set(['a3']), type: 'all' }).map((o) => o.id)).toEqual(['t1']);
    expect(operations([e1, e2], [t1], { accountIds: null, type: 'transfer' }).map((o) => o.id)).toEqual(['t1']);
    expect(operations([e1, e2], [t1], { accountIds: null, type: 'income' }).map((o) => o.id)).toEqual(['e2']);
    expect(operations([e1, e2], [t1], { accountIds: new Set(['a2']), type: 'spend' })).toEqual([]);
  });
});
