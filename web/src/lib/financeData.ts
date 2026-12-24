// Reads for "My money" (finance v1, migration 015). Owner only under RLS: anyone else gets empty lists.
// Writes go through the owner functions of migration 015 (RLS still decides; anyone else is refused).
import type { Currency, MoneyAccount, MoneyBalance, MoneyEntry, MoneySortLine, MoneyTransfer, Uuid } from '../../../shared/types';
import type { NewAccountFields } from './financeUi';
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
  /** Balance changes the recorded movements do not explain (migration 016); [] before that migration exists */
  sort: MoneySortLine[];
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
  // the "to sort" function comes with migration 016: until then (or if it fails) the page simply has no such lines
  let sort: MoneySortLine[] = [];
  try {
    const s = await supabase.rpc('hq_money_to_sort');
    if (!s.error && Array.isArray(s.data)) {
      sort = (s.data as Record<string, unknown>[]).map((r) => ({ ...(r as unknown as MoneySortLine), expected: Number(r.expected), actual: Number(r.actual), diff: Number(r.diff) }));
    }
  } catch {
    sort = [];
  }
  const rows = (x: { data: unknown }) => (x.data ?? []) as Record<string, unknown>[];
  return {
    accounts: rows(acc) as unknown as MoneyAccount[],
    balances: rows(bal).map((b) => ({ ...(b as unknown as MoneyBalance), amount: Number(b.amount) })),
    transfers: rows(tr).map((t) => ({ ...(t as unknown as MoneyTransfer), from_amount: num(t.from_amount), to_amount: num(t.to_amount) })),
    entries: rows(ent).map(moneyFromRow),
    rate: num(rows(rate)[0]?.rate),
    sort,
  };
}

/** A write that failed: the sheet shows a calm message and keeps what was typed. */
export class FinanceWriteError extends Error {
  constructor(message: string, readonly code?: string, readonly cleaned?: boolean) {
    super(message);
    this.name = 'FinanceWriteError';
  }
}

async function call(fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new FinanceWriteError(`${fn}: ${error.message}`, error.code);
  return data;
}

/** Sets an entry's category; the database remembers it for the shop and fills the shop's other uncategorised entries. Returns how many entries changed. */
export async function setEntryCategory(entryId: Uuid, category: string): Promise<number> {
  return Number(await call('hq_money_set_category', { p_entry: entryId, p_category: category }));
}

/** Turns a card entry into a transfer to another of the owner's accounts. `otherAmount` is needed only across currencies. */
export async function entryToTransfer(entryId: Uuid, otherAccountId: Uuid, otherAmount: number | null): Promise<void> {
  await call('hq_entry_to_transfer', { p_entry: entryId, p_other: otherAccountId, p_other_amount: otherAmount });
}

/** Turns one side of a transfer back into a plain entry (the other side is dropped). */
export async function transferToEntry(transferId: Uuid, side: 'from' | 'to', category: string | null, payee: string | null): Promise<void> {
  await call('hq_transfer_to_entry', { p_transfer: transferId, p_side: side, p_category: category, p_payee: payee });
}

/** Turns one "to sort" line into income or spending (a rise can only be income, a fall only spending). */
export async function sortAsEntry(line: Pick<MoneySortLine, 'account_id' | 'to_as_of'>, kind: 'spend' | 'income', category: string | null): Promise<void> {
  await call('hq_money_sort_as_entry', { p_account: line.account_id, p_to_as_of: line.to_as_of, p_kind: kind, p_category: category });
}

/** Marks two "to sort" lines of one card (one falls, one rises, two currencies) as ONE exchange between its currencies. */
export async function sortAsExchange(a: Pick<MoneySortLine, 'account_id' | 'to_as_of'>, b: Pick<MoneySortLine, 'account_id' | 'to_as_of'>): Promise<void> {
  await call('hq_money_sort_as_exchange', { p_a: a.account_id, p_a_as_of: a.to_as_of, p_b: b.account_id, p_b_as_of: b.to_as_of });
}

/** The owner's own typed balance (source 'hand'); the bank's figure only ever comes from the agent. */
export async function setHandBalance(accountId: Uuid, amount: number, asOf: Date): Promise<void> {
  await call('hq_money_set_balance', { p_account: accountId, p_amount: amount, p_as_of: asOf.toISOString(), p_source: 'hand' });
}

/**
 * Adds an account (a card's second currency, or a new card, cash or savings) and, when given, its typed balance.
 * If the balance write fails the new account is removed again; the error says whether that cleanup worked, so no
 * half-made account stays behind without a message. A duplicate (same bank, last four, currency) is code 'duplicate'.
 */
export async function createAccount(fields: NewAccountFields, balance: number | null, asOf: Date): Promise<Uuid> {
  const { data, error } = await supabase.from('money_accounts').insert(fields).select('id').single();
  if (error || !data) {
    throw new FinanceWriteError(`create account: ${error?.message ?? 'no row'}`, error?.code === '23505' ? 'duplicate' : error?.code);
  }
  const id = (data as { id: Uuid }).id;
  if (balance === null) return id;
  try {
    await setHandBalance(id, balance, asOf);
  } catch (e) {
    const { error: delError } = await supabase.from('money_accounts').delete().eq('id', id);
    throw new FinanceWriteError(`save balance: ${(e as Error).message}`, 'balance_failed', !delError);
  }
  return id;
}

export type { Currency };
