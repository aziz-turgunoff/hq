import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FINANCE_TOOLS, shopKey } from './financeTools';
import { HOSTED_TOOL_NAMES, TOOLS, type HqContext } from './hq';
import { LOCAL_TOOLS } from './localTools';
import { QUESTION_TOOLS } from './questionTools';

type Call = { kind: 'from' | 'rpc'; name: string; ops: [string, unknown[]][] };
type Reply = { data?: unknown; error?: { message: string; code?: string } | null };

/** Recording stand-in for the Supabase client: every chain is logged; the final await returns what the script says. */
function recorder(script: { table?: Record<string, Reply>; rpc?: Record<string, Reply> }) {
  const calls: Call[] = [];
  const chain = (call: Call, result: Reply) => {
    const step: unknown = new Proxy({}, {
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
  const t = FINANCE_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};
const shape = (name: string) => z.object(tool(name).schema);
const rpcArgs = (calls: Call[], name: string) => calls.find((c) => c.kind === 'rpc' && c.name === name)?.ops[0][1][0] as Record<string, unknown>;

const CARD = { bank: 'kapitalbank', last4: '4417', currency: 'UZS' as const };
const AT = '2026-12-23T13:42:00+05:00';

describe('registry', () => {
  it('has exactly the agreed names, only local', () => {
    expect(FINANCE_TOOLS.map((t) => t.name).sort()).toEqual([
      'hq_exchange', 'hq_list_accounts', 'hq_record_payment', 'hq_record_transfer', 'hq_set_balance', 'hq_set_category', 'hq_shop_category',
    ]);
    for (const t of FINANCE_TOOLS) {
      expect((HOSTED_TOOL_NAMES as readonly string[]).includes(t.name)).toBe(false);
      for (const list of [TOOLS, LOCAL_TOOLS, QUESTION_TOOLS]) expect(list.some((x) => x.name === t.name)).toBe(false);
      expect(t.destructive).toBeFalsy();
    }
  });

  it('is absent from the committed hosted bundle', () => {
    const bundle = readFileSync(fileURLToPath(new URL('../../supabase/functions/mcp/_gen/hosted.js', import.meta.url)), 'utf8');
    for (const s of ['hq_record_payment', 'hq_fin_', 'money_accounts', 'hq_record_transfer']) expect(bundle.includes(s)).toBe(false);
  });

  it('hq.ts and hosted.ts never import it', () => {
    for (const f of ['./hq.ts', './hosted.ts']) expect(readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')).not.toMatch(/financeTools/);
  });

  it('refuses every tool for a person viewer (the hosted connector) before touching the database', async () => {
    const { db, calls } = recorder({});
    const ctx = ctxOf(db, { viewer: { kind: 'person', personId: '22222222-2222-4222-8222-222222222222', isOwner: true } });
    const inputs: Record<string, Record<string, unknown>> = {
      hq_record_payment: {}, hq_set_balance: { account: CARD, amount: 1, as_of: AT }, hq_record_transfer: {}, hq_exchange: {},
      hq_shop_category: { shop: 'x' }, hq_set_category: { shop: 'x', category: 'y' }, hq_list_accounts: {},
    };
    for (const t of FINANCE_TOOLS) await expect(t.run(ctx, inputs[t.name]), t.name).rejects.toMatchObject({ code: 'forbidden' });
    expect(calls).toHaveLength(0);
  });
});

describe('input shapes', () => {
  it('a card needs a lower-case bank id and four digits, and a currency', () => {
    const s = shape('hq_set_balance');
    expect(s.safeParse({ account: CARD, amount: 5, as_of: AT }).success).toBe(true);
    expect(s.safeParse({ account: { last4: '4417', currency: 'UZS' }, amount: 5, as_of: AT }).success).toBe(true); // digits only is allowed
    expect(s.safeParse({ account: { ...CARD, bank: 'Kapitalbank' }, amount: 5, as_of: AT }).success).toBe(false);
    expect(s.safeParse({ account: { ...CARD, last4: '44170' }, amount: 5, as_of: AT }).success).toBe(false);
    expect(s.safeParse({ account: { bank: 'x' }, amount: 5, as_of: AT }).success).toBe(false);
  });
  it('times need an offset, amounts are positive, kind is spend or income', () => {
    const s = shape('hq_record_payment');
    const ok = { external_id: 'm1', account: CARD, kind: 'spend', amount: 1000, occurred_at: AT };
    expect(s.safeParse(ok).success).toBe(true);
    expect(s.safeParse({ ...ok, occurred_at: '2026-12-23T13:42:00' }).success).toBe(false);
    expect(s.safeParse({ ...ok, amount: -5 }).success).toBe(false);
    expect(s.safeParse({ ...ok, kind: 'transfer' }).success).toBe(false);
    expect(s.safeParse({ ...ok, external_id: '' }).success).toBe(false);
  });
  it('a so\u2019m payment on a dollar account carries balance_after and goes to the database as given (migration 016)', async () => {
    const s = shape('hq_record_payment');
    const usdCard = { bank: 'demobank', last4: '4417', currency: 'USD' };
    const pay = { external_id: 'm9', account: usdCard, kind: 'spend', amount: 120000, currency: 'UZS', occurred_at: AT, shop: 'Demo Shop', balance_after: { amount: 990, as_of: AT } };
    expect(s.safeParse(pay).success).toBe(true);
    expect(s.safeParse({ ...pay, balance_after: { as_of: AT } }).success).toBe(false); // the amount is needed
    expect(s.safeParse({ ...pay, balance_after: { amount: Number.NaN } }).success).toBe(false);
    const { db, calls } = recorder({ rpc: { hq_fin_record_payment: { data: { ok: 1 } } } });
    await tool('hq_record_payment').run(ctxOf(db), s.parse(pay));
    expect(rpcArgs(calls, 'hq_fin_record_payment')).toEqual({ p: pay });
  });
  it('another currency is not cut off by the schema: the database refuses it with a reason', async () => {
    const s = shape('hq_record_payment');
    const eur = { external_id: 'm10', account: CARD, kind: 'spend', amount: 10, currency: 'EUR', occurred_at: AT };
    expect(s.safeParse(eur).success).toBe(true);
    expect(s.safeParse({ ...eur, currency: 'euro' }).success).toBe(false);
    const { db } = recorder({ rpc: { hq_fin_record_payment: { error: { message: 'bad_currency', code: 'P0001', details: 'currency EUR is not tracked; only UZS and USD accounts exist' } } } });
    await expect(tool('hq_record_payment').run(ctxOf(db), s.parse(eur))).rejects.toThrow(/bad_currency/);
  });
  it('a transfer may carry one side only, a fee with an optional currency', () => {
    const s = shape('hq_record_transfer');
    expect(s.safeParse({ external_id: 't', from: CARD, from_amount: 100500, occurred_at: AT }).success).toBe(true);
    expect(s.safeParse({ external_id: 't', to: { last4: '6262', currency: 'UZS' }, to_amount: 100000, occurred_at: AT, fee: { amount: 500 } }).success).toBe(true);
  });
});

describe('calls', () => {
  it('payment, balance, transfer and exchange go to the database functions with the input as given', async () => {
    const { db, calls } = recorder({ rpc: { hq_fin_record_payment: { data: { ok: 1 } }, hq_fin_set_balance: { data: { applied: true } }, hq_fin_record_transfer: { data: { complete: false } }, hq_fin_exchange: { data: { complete: true } } } });
    const ctx = ctxOf(db);
    const pay = { external_id: 'm1', account: CARD, kind: 'spend', amount: 48000, occurred_at: AT, shop: 'Korzinka' };
    expect(await tool('hq_record_payment').run(ctx, shape('hq_record_payment').parse(pay))).toEqual({ ok: 1 });
    expect(rpcArgs(calls, 'hq_fin_record_payment')).toEqual({ p: pay });
    await tool('hq_set_balance').run(ctx, shape('hq_set_balance').parse({ account: CARD, amount: 4820500, as_of: AT }));
    expect(rpcArgs(calls, 'hq_fin_set_balance')).toEqual({ p_account: CARD, p_amount: 4820500, p_as_of: AT, p_source: 'bank' });
    const tr = { external_id: 't1', from: CARD, from_amount: 100500, occurred_at: AT, fee: { amount: 500 } };
    await tool('hq_record_transfer').run(ctx, shape('hq_record_transfer').parse(tr));
    expect(rpcArgs(calls, 'hq_fin_record_transfer')).toEqual({ p: tr, p_tracking: 'none' }); // a far card is never promoted to tracked by a transfer
    const ex = { external_id: 'x1', account: { bank: 'kapitalbank', last4: '4417' }, from: { amount: 1215000, currency: 'UZS' }, to: { amount: 100, currency: 'USD' }, occurred_at: AT };
    await tool('hq_exchange').run(ctx, shape('hq_exchange').parse(ex));
    expect(rpcArgs(calls, 'hq_fin_exchange')).toEqual({ p: ex });
  });

  it('a named refusal from the database reaches the caller', async () => {
    const { db } = recorder({ rpc: { hq_fin_record_payment: { error: { message: 'conflict', code: '23505' } } } });
    await expect(tool('hq_record_payment').run(ctxOf(db), {})).rejects.toThrow(/conflict/);
  });

  it('set category needs exactly one of entry and shop', async () => {
    const { db, calls } = recorder({ rpc: { hq_fin_set_category: { data: 3 } } });
    const ctx = ctxOf(db);
    await expect(tool('hq_set_category').run(ctx, { category: 'Food' })).rejects.toMatchObject({ code: 'bad_input' });
    await expect(tool('hq_set_category').run(ctx, { category: 'Food', shop: 's', entry_id: '11111111-1111-4111-8111-111111111111' })).rejects.toMatchObject({ code: 'bad_input' });
    expect(calls).toHaveLength(0);
    expect(await tool('hq_set_category').run(ctx, { shop: 'Korzinka', category: 'Food' })).toEqual({ changed: 3 });
    expect(rpcArgs(calls, 'hq_fin_set_category')).toEqual({ p_entry: null, p_shop: 'Korzinka', p_category: 'Food' });
  });

  it('shop category: the key is the lower-cased, space-collapsed shop; none gives null', async () => {
    expect(shopKey('  KORZINKA   Mini ')).toBe('korzinka mini');
    const { db, calls } = recorder({ table: { money_shop_categories: { data: [{ category: 'Groceries' }] } } });
    expect(await tool('hq_shop_category').run(ctxOf(db), { shop: ' Korzinka ' })).toEqual({ category: 'Groceries' });
    expect(calls[0].ops.find((o) => o[0] === 'eq')?.[1]).toEqual(['shop_key', 'korzinka']);
    const none = recorder({});
    expect(await tool('hq_shop_category').run(ctxOf(none.db), { shop: 'Nowhere' })).toEqual({ category: null });
  });

  it('list accounts: the balance is the one the app shows (bank figure, or an estimate after later operations)', async () => {
    const acc = { id: 'a1', name: 'Visa', bank: 'kapitalbank', bank_name: 'Kapitalbank', kind: 'card', currency: 'UZS', last4: '4417', tracking: 'auto', archived_at: null, created_at: '2026-12-01T00:00:00Z' };
    const old = { ...acc, id: 'a0', archived_at: '2026-01-01T00:00:00Z' };
    const { db } = recorder({
      table: {
        money_accounts: { data: [acc, old] },
        money_balances: { data: [{ id: 'b', account_id: 'a1', amount: '1000000.00', as_of: '2026-12-23T08:00:00Z', source: 'bank' }] },
        money_transfers: { data: [] },
        money_entries: { data: [{ id: 'e', kind: 'spend', amount: '25000.00', currency: 'UZS', account_id: 'a1', occurred_at: '2026-12-23T09:00:00Z', created_at: '2026-12-23T09:00:00Z', entry_date: '2026-12-23', usd_rate: null }] },
      },
    });
    const out = (await tool('hq_list_accounts').run(ctxOf(db), {})) as { id: string; balance: { amount: number; kind: string } | null }[];
    expect(out.map((a) => a.id)).toEqual(['a1']);
    expect(out[0].balance).toMatchObject({ amount: 975000, kind: 'estimate' });
  });
});
