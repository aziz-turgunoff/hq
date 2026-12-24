// Pure rules behind "My money" (finance v1, migration 015): balances with their age, totals in so'm and
// dollars, spending by category against last month, the To sort list and the operations list.
// No React, no network. A balance is never presented as the bank's figure when it is an estimate.
import type { Currency, DateString, MoneyAccount, MoneyBalance, MoneyEntry, MoneySortLine, MoneyTransfer, Uuid } from '../../../shared/types';

export type BalanceKind = 'bank' | 'hand' | 'estimate';

export interface BalanceView {
  accountId: Uuid;
  currency: Currency;
  amount: number;
  /** Time of the snapshot the figure starts from (the bank's own time, or when it was typed). */
  asOf: string;
  kind: BalanceKind;
  /** Movements recorded after the snapshot (only > 0 for an estimate). */
  movedSince: number;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const ts = (s: string) => Date.parse(s);

/** When an entry happened: the bank's time if known, else when it was saved. */
export function entryAt(e: Pick<MoneyEntry, 'occurred_at' | 'created_at' | 'entry_date'>): string {
  return e.occurred_at ?? e.created_at ?? `${e.entry_date}T12:00:00Z`;
}

/** Newest snapshot first; at the same time the bank's figure wins over a typed one. */
function newestSnapshot(rows: readonly MoneyBalance[]): MoneyBalance | null {
  let best: MoneyBalance | null = null;
  for (const b of rows) {
    if (!best || ts(b.as_of) > ts(best.as_of) || (ts(b.as_of) === ts(best.as_of) && b.source === 'bank' && best.source !== 'bank')) best = b;
  }
  return best;
}

/**
 * The balance to show for one account, or null when no snapshot exists yet.
 * Snapshot with nothing recorded after it: its own source (bank / typed). Otherwise snapshot plus later
 * entries and transfers, labelled 'estimate'.
 */
export function balanceOf(
  account: Pick<MoneyAccount, 'id' | 'currency'>,
  balances: readonly MoneyBalance[],
  entries: readonly MoneyEntry[],
  transfers: readonly MoneyTransfer[],
): BalanceView | null {
  const snap = newestSnapshot(balances.filter((b) => b.account_id === account.id));
  if (!snap) return null;
  const since = ts(snap.as_of);
  let delta = 0;
  let moved = 0;
  for (const e of entries) {
    if (e.account_id !== account.id || ts(entryAt(e)) <= since) continue;
    // a so'm payment taken from a dollar account moves the account by account_amount, not by the so'm figure
    const own = Number(e.account_amount ?? e.amount);
    delta += e.kind === 'income' ? own : -own;
    moved += 1;
  }
  for (const t of transfers) {
    if (ts(t.occurred_at) <= since) continue;
    if (t.from_account_id === account.id && t.from_amount !== null) {
      delta -= Number(t.from_amount);
      moved += 1;
    } else if (t.to_account_id === account.id && t.to_amount !== null) {
      delta += Number(t.to_amount);
      moved += 1;
    }
  }
  const base = Number(snap.amount);
  return {
    accountId: account.id,
    currency: account.currency,
    amount: round2(base + delta),
    asOf: snap.as_of,
    kind: moved > 0 || snap.settled === false ? 'estimate' : snap.source,
    movedSince: moved,
  };
}

/** "just now", "5 min", "3 h", "2 d": how old a figure is. Pure: `now` is passed in. */
export function ageParts(asOf: string, now: Date): { unit: 'now' | 'min' | 'h' | 'd'; n: number } {
  const mins = Math.max(0, Math.floor((now.getTime() - ts(asOf)) / 60000));
  if (mins < 2) return { unit: 'now', n: 0 };
  if (mins < 60) return { unit: 'min', n: mins };
  if (mins < 48 * 60) return { unit: 'h', n: Math.floor(mins / 60) };
  return { unit: 'd', n: Math.floor(mins / 1440) };
}

// ------------------------------------------------------------------ cards

export interface CardGroup {
  key: string;
  name: string;
  bank: string | null;
  last4: string | null;
  kind: MoneyAccount['kind'];
  /** One account per currency, UZS first. */
  accounts: MoneyAccount[];
}

/** Display name of the bank: the stored name, else the id with a capital. */
function bankLabel(a: Pick<MoneyAccount, 'bank' | 'bank_name'>): string | null {
  if (a.bank_name) return a.bank_name;
  return a.bank ? a.bank.charAt(0).toUpperCase() + a.bank.slice(1) : null;
}

const KIND_ORDER: Record<MoneyAccount['kind'], number> = { card: 0, savings: 1, cash: 2 };

/** One card = one group, even with several currencies (matched by bank + last four digits). Archived are left out. */
export function groupAccounts(accounts: readonly MoneyAccount[]): CardGroup[] {
  const map = new Map<string, CardGroup>();
  for (const a of accounts) {
    // archived cards and cards we only meet as the end of a transfer are not on the list
    if (a.archived_at || a.tracking === 'none') continue;
    const key = a.last4 ? `${(a.bank ?? '').toLowerCase()}|${a.last4}` : a.id;
    const g = map.get(key);
    if (g) g.accounts.push(a);
    else map.set(key, { key, name: a.name, bank: bankLabel(a), last4: a.last4, kind: a.kind, accounts: [a] });
  }
  const groups = [...map.values()];
  for (const g of groups) g.accounts.sort((x, y) => (x.currency === y.currency ? 0 : x.currency === 'UZS' ? -1 : 1));
  return groups.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name));
}

export interface Totals {
  uzs: number | null;
  usd: number | null;
  /** True when at least one counted balance is an estimate. */
  includesEstimate: boolean;
  /** Accounts that have no balance yet and are therefore not counted. */
  missing: number;
  rate: number | null;
}

/**
 * Everything the owner holds, in so'm and in dollars, at one rate (so'm per $1). Without a rate each total
 * counts only its own currency (the other one stays null-free but incomplete is shown by `rate: null`).
 */
export function totalsOf(views: readonly (BalanceView | null)[], rate: number | null): Totals {
  let uzs = 0;
  let usd = 0;
  let est = false;
  let missing = 0;
  for (const v of views) {
    if (!v) {
      missing += 1;
      continue;
    }
    if (v.kind === 'estimate') est = true;
    if (v.currency === 'UZS') uzs += v.amount;
    else usd += v.amount;
  }
  const ok = rate !== null && rate > 0;
  return {
    uzs: ok ? round2(uzs + usd * rate!) : round2(uzs),
    usd: ok ? round2(usd + uzs / rate!) : round2(usd),
    includesEstimate: est,
    missing,
    rate: ok ? rate : null,
  };
}

/** What is held on cards, in cash and in savings, all in so'm at one rate. Without a rate only so'm balances count. */
export function kindTotals(
  accounts: readonly Pick<MoneyAccount, 'id' | 'kind' | 'currency'>[],
  views: ReadonlyMap<Uuid, BalanceView | null>,
  rate: number | null,
): Record<MoneyAccount['kind'], number> {
  const out = { card: 0, cash: 0, savings: 0 };
  for (const a of accounts) {
    const v = views.get(a.id);
    if (!v) continue;
    if (v.currency === 'USD') {
      if (rate && rate > 0) out[a.kind] += v.amount * rate;
    } else out[a.kind] += v.amount;
  }
  return { card: Math.round(out.card), cash: Math.round(out.cash), savings: Math.round(out.savings) };
}

// ------------------------------------------------------------------ where it goes

export const monthOf = (d: DateString) => d.slice(0, 7);

export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Entry amount in so'm: own rate of the day, else the fallback rate; null when neither is known. */
function inSom(e: MoneyEntry, fallbackRate: number | null): number | null {
  const amount = Number(e.amount);
  if (e.currency === 'UZS') return amount;
  const r = e.usd_rate !== null && e.usd_rate !== undefined && Number(e.usd_rate) > 0 ? Number(e.usd_rate) : fallbackRate;
  return r && r > 0 ? amount * r : null;
}

export interface CategoryRow {
  category: string | null;
  amount: number;
  /** Same days of last month (or the whole month when this one is over). */
  previous: number;
  /** The whole of last month. */
  previousFull: number;
}

export interface Spending {
  month: string;
  previousMonth: string;
  total: number;
  /** Last month up to the same day of the month. */
  previousTotal: number;
  previousFullTotal: number;
  /** The day of the month the comparison runs to; null = both months are whole. */
  throughDay: number | null;
  rows: CategoryRow[];
  /** Entries left out because no dollar rate is known. */
  skipped: number;
}

/**
 * Spending of a month by category (so'm), biggest first. `throughDay` = how far the running month has got: last
 * month is then compared up to the same day (and its full total is given too). null = the month is over, compare whole
 * months. Only card entries count (account_id set); transfers are not entries, so they never show up here. A transfer's
 * fee is a normal spend.
 */
export function spendingByCategory(entries: readonly MoneyEntry[], month: string, fallbackRate: number | null, throughDay: number | null = null): Spending {
  const prev = previousMonth(month);
  const cur = new Map<string | null, number>();
  const same = new Map<string | null, number>();
  const full = new Map<string | null, number>();
  let skipped = 0;
  for (const e of entries) {
    if (!e.account_id || e.kind !== 'spend') continue;
    const m = monthOf(e.entry_date);
    if (m !== month && m !== prev) continue;
    const v = inSom(e, fallbackRate);
    if (v === null) {
      skipped += 1;
      continue;
    }
    const cat = e.category?.trim() || null;
    const add = (b: Map<string | null, number>) => b.set(cat, (b.get(cat) ?? 0) + v);
    if (m === month) add(cur);
    else {
      add(full);
      if (throughDay === null || Number(e.entry_date.slice(8, 10)) <= throughDay) add(same);
    }
  }
  const keys = new Set<string | null>([...cur.keys(), ...full.keys()]);
  const rows = [...keys]
    .map((category) => ({
      category,
      amount: Math.round(cur.get(category) ?? 0),
      previous: Math.round(same.get(category) ?? 0),
      previousFull: Math.round(full.get(category) ?? 0),
    }))
    .filter((r) => r.amount > 0 || r.previousFull > 0)
    .sort((a, b) => b.amount - a.amount || b.previousFull - a.previousFull);
  const sum = (m: Map<string | null, number>) => Math.round([...m.values()].reduce((s, v) => s + v, 0));
  return { month, previousMonth: prev, total: sum(cur), previousTotal: sum(same), previousFullTotal: sum(full), throughDay, rows, skipped };
}

/** Change against last month in whole percent; null when there was nothing last month. */
export function changePct(now: number, before: number): number | null {
  return before > 0 ? Math.round(((now - before) / before) * 100) : null;
}

/** Only a real move is coloured: 10 % or more. Smaller changes stay neutral. */
export function changeTone(pct: number | null): 'up' | 'down' | 'flat' {
  if (pct === null) return 'flat';
  return pct >= 10 ? 'up' : pct <= -10 ? 'down' : 'flat';
}

/** Entries with no category yet, newest first. Transfer fees are ordinary spending, so they are included. */
export function toSort(entries: readonly MoneyEntry[]): MoneyEntry[] {
  return entries
    .filter((e) => e.account_id && !e.category?.trim())
    .sort((a, b) => (entryAt(a) < entryAt(b) ? 1 : -1));
}

// ------------------------------------------------------------------ operations

export type OpFilter = 'all' | 'spend' | 'income' | 'transfer';

export type Operation =
  | { type: 'spend' | 'income'; id: Uuid; at: string; entry: MoneyEntry }
  | { type: 'transfer'; id: Uuid; at: string; transfer: MoneyTransfer };

/** Entries and transfers of the chosen cards, newest first. `accountIds` null = every card. */
export function operations(
  entries: readonly MoneyEntry[],
  transfers: readonly MoneyTransfer[],
  filter: { accountIds: ReadonlySet<Uuid> | null; type: OpFilter },
): Operation[] {
  const has = (id: Uuid | null | undefined) => !!id && (filter.accountIds === null || filter.accountIds.has(id));
  const out: Operation[] = [];
  if (filter.type !== 'transfer') {
    for (const e of entries) {
      if (!e.account_id || !has(e.account_id)) continue;
      if (filter.type !== 'all' && e.kind !== filter.type) continue;
      out.push({ type: e.kind, id: e.id, at: entryAt(e), entry: e });
    }
  }
  if (filter.type === 'all' || filter.type === 'transfer') {
    for (const t of transfers) {
      if (!has(t.from_account_id) && !has(t.to_account_id)) continue;
      out.push({ type: 'transfer', id: t.id, at: t.occurred_at, transfer: t });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

// ------------------------------------------------------------------ foreign-currency payments, to sort, confirmation (016)

/** When the bank last confirmed this account's balance (newest bank snapshot), or null when it never did. */
export function lastBankConfirmed(accountId: Uuid, balances: readonly MoneyBalance[]): string | null {
  let best: string | null = null;
  for (const b of balances) {
    if (b.account_id !== accountId || b.source !== 'bank') continue;
    if (best === null || ts(b.as_of) > ts(best)) best = b.as_of;
  }
  return best;
}

/**
 * What an entry did to ITS ACCOUNT when that is another figure than the one on the entry: a so'm payment taken from
 * a dollar account. `bank` = known from the bank's own balance change, `estimate` = converted at the rate (never
 * to be shown as a bank figure). null for an entry in the account's own currency.
 */
export function accountEffect(e: Pick<MoneyEntry, 'account_amount' | 'account_basis'>, accountCurrency: Currency): { amount: number; currency: Currency; basis: 'bank' | 'estimate' } | null {
  if (e.account_amount === null || e.account_amount === undefined || !e.account_basis) return null;
  return { amount: Number(e.account_amount), currency: accountCurrency, basis: e.account_basis === 'bank_delta' ? 'bank' : 'estimate' };
}

/**
 * Lines of the "to sort" list that can be paired as ONE exchange with `line`: same card (bank + last four), another
 * currency, the opposite direction, and the two windows overlap. An exchange looks like a minus on one currency and
 * a plus on the other; it is neither spending nor income.
 */
export function exchangeCandidates(line: MoneySortLine, lines: readonly MoneySortLine[], accounts: readonly MoneyAccount[]): MoneySortLine[] {
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const mine = acc.get(line.account_id);
  if (!mine || !mine.last4) return [];
  const card = `${(mine.bank ?? '').toLowerCase()}|${mine.last4}`;
  return lines.filter((o) => {
    if (o === line || o.account_id === line.account_id || o.currency === line.currency) return false;
    const a = acc.get(o.account_id);
    if (!a || !a.last4 || `${(a.bank ?? '').toLowerCase()}|${a.last4}` !== card) return false;
    if (Math.sign(o.diff) === Math.sign(line.diff)) return false;
    return Math.min(ts(o.to_as_of), ts(line.to_as_of)) > Math.max(ts(o.from_as_of), ts(line.from_as_of));
  });
}
