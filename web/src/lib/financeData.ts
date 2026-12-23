// Reads for "My money" (finance v1, migration 015). Owner only under RLS: anyone else gets empty lists.
// Writes (set a category, turn an entry into a transfer, type a balance) come after the screens are approved.
import type { Currency, MoneyAccount, MoneyBalance, MoneyEntry, MoneyTransfer } from '../../../shared/types';
import { moneyFromRow } from './money';
import { supabase } from './supabase';

const CAP = 3000;

export interface FinanceData {
  accounts: MoneyAccount[];
  balances: MoneyBalance[];
  transfers: MoneyTransfer[];
  entries: MoneyEntry[];
  /** so'm per $1, the newest CBU rate we hold; null when none */
  rate: number | null;
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadFinance(): Promise<FinanceData> {
  const [acc, bal, tr, ent, rate] = await Promise.all([
    supabase.from('money_accounts').select('*').order('created_at'),
    supabase.from('money_balances').select('*').order('as_of', { ascending: false }).limit(CAP),
    supabase.from('money_transfers').select('*').order('occurred_at', { ascending: false }).limit(CAP),
    supabase.from('money_entries').select('*').not('account_id', 'is', null).order('occurred_at', { ascending: false }).limit(CAP),
    supabase.from('usd_rates').select('rate').order('rate_date', { ascending: false }).limit(1),
  ]);
  for (const r of [acc, bal, tr, ent, rate]) if (r.error) throw new Error(`finance: ${r.error.message}`);
  const rows = (x: { data: unknown }) => (x.data ?? []) as Record<string, unknown>[];
  return {
    accounts: rows(acc) as unknown as MoneyAccount[],
    balances: rows(bal).map((b) => ({ ...(b as unknown as MoneyBalance), amount: Number(b.amount) })),
    transfers: rows(tr).map((t) => ({ ...(t as unknown as MoneyTransfer), from_amount: Number(t.from_amount), to_amount: Number(t.to_amount) })),
    entries: rows(ent).map(moneyFromRow),
    rate: num(rows(rate)[0]?.rate),
  };
}

export type { Currency };
