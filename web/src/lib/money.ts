// Pure rules behind the Money screen, the money sheet and the project money section (spec §5.1,
// Task 10). No React, no network. Conversion and totals come from shared/money.ts (Task 4) and
// are used unchanged; this file prepares their input and shapes their output for screens.
import { byPerson, totals } from '../../../shared/money';
import type { Currency, DateString, Language, MemberRole, MoneyEntry, MoneyKind, Uuid } from '../../../shared/types';
import { translate } from '../i18n';
import { MONEY_MASK, isMoneyHidden } from './moneyMask';
import { parseAmount } from './today';

/** Rows the money UI can work with (amount/usd_rate already numbers, see moneyFromRow). */
type Row = Pick<MoneyEntry, 'kind' | 'currency' | 'paid_by' | 'amount' | 'usd_rate'>;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** PostgREST row → MoneyEntry. numeric columns may arrive as strings; a missing rate stays null. */
export function moneyFromRow(row: Record<string, unknown>): MoneyEntry {
  return { ...(row as unknown as MoneyEntry), amount: num(row.amount) ?? 0, usd_rate: num(row.usd_rate), account_amount: num(row.account_amount), account_gap: num(row.account_gap) };
}

/**
 * Entries whose USD rate is still missing and whose date is before `today` (Asia/Tashkent),
 * grouped by date, oldest first. Today and future dates are left for later: the CBU publishes a
 * day's rate once, and usd-rate refuses future dates.
 */
export function backfillPlan(rows: readonly Pick<MoneyEntry, 'id' | 'entry_date' | 'usd_rate'>[], today: DateString): { date: DateString; ids: Uuid[] }[] {
  const byDate = new Map<string, Uuid[]>();
  for (const r of rows) {
    if (r.usd_rate !== null && r.usd_rate !== undefined) continue;
    if (!(r.entry_date < today)) continue;
    const list = byDate.get(r.entry_date) ?? [];
    list.push(r.id);
    byDate.set(r.entry_date, list);
  }
  return [...byDate.keys()].sort().map((date) => ({ date, ids: byDate.get(date)! }));
}

// ------------------------------------------------------------------ form

/** What the money sheet edits, as typed. */
export interface MoneyFormValues {
  amount: string;
  currency: Currency;
  kind: MoneyKind;
  project_id: Uuid | null;
  paid_by: Uuid | null;
  category: string;
  entry_date: DateString;
  note: string;
}

/** Columns a person sets on an entry (id, rate, authorship come from elsewhere). */
export interface MoneyFields {
  project_id: Uuid | null;
  kind: MoneyKind;
  amount: number;
  currency: Currency;
  category: string | null;
  entry_date: DateString;
  paid_by: Uuid | null;
  note: string | null;
}

export interface MoneyFormErrors {
  amount?: 'required' | 'invalid';
  date?: 'invalid';
}

export function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function blankMoneyForm(d: { project_id: Uuid | null; paid_by: Uuid | null; today: DateString; currency?: Currency }): MoneyFormValues {
  return { amount: '', currency: d.currency ?? 'UZS', kind: 'spend', project_id: d.project_id, paid_by: d.paid_by, category: '', entry_date: d.today, note: '' };
}

export function formOfEntry(e: MoneyEntry): MoneyFormValues {
  return {
    amount: String(e.amount),
    currency: e.currency,
    kind: e.kind,
    project_id: e.project_id,
    paid_by: e.paid_by,
    category: e.category ?? '',
    entry_date: e.entry_date,
    note: e.note ?? '',
  };
}

/** Validates and converts the form. `fields` is set only when there are no errors. */
export function readMoneyForm(v: MoneyFormValues): { fields?: MoneyFields; errors: MoneyFormErrors } {
  const errors: MoneyFormErrors = {};
  const amount = parseAmount(v.amount);
  if (amount === null) errors.amount = 'required';
  else if (Number.isNaN(amount) || amount <= 0) errors.amount = 'invalid';
  if (!validDate(v.entry_date)) errors.date = 'invalid';
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    fields: {
      project_id: v.project_id,
      kind: v.kind,
      amount: Math.round((amount as number) * 100) / 100,
      currency: v.currency,
      category: v.category.trim() || null,
      entry_date: v.entry_date,
      paid_by: v.paid_by,
      note: v.note.trim() || null,
    },
  };
}

/** Only the columns that differ from the saved entry (amount compared as a number). */
export function changedMoneyFields(e: MoneyEntry, f: MoneyFields): Partial<MoneyFields> {
  const out: Partial<MoneyFields> = {};
  if (num(e.amount) !== f.amount) out.amount = f.amount;
  for (const k of ['project_id', 'kind', 'currency', 'category', 'entry_date', 'paid_by', 'note'] as const) {
    if ((e[k] ?? null) !== f[k]) (out as Record<string, unknown>)[k] = f[k];
  }
  return out;
}

// ------------------------------------------------------------------ filters and totals

/** 'all', 'personal' (no project), or a project id. */
export type ProjectScope = 'all' | 'personal' | Uuid;

export const monthOf = (date: DateString) => date.slice(0, 7);

export function filterEntries<T extends Pick<MoneyEntry, 'project_id' | 'entry_date'>>(rows: readonly T[], f: { project: ProjectScope; month: string }): T[] {
  return rows.filter((r) => {
    if (f.project === 'personal' ? r.project_id !== null : f.project !== 'all' && r.project_id !== f.project) return false;
    return f.month === 'all' || monthOf(r.entry_date) === f.month;
  });
}

/** Months that hold entries, newest first ('YYYY-MM'). */
export function monthsOf(rows: readonly Pick<MoneyEntry, 'entry_date'>[]): string[] {
  return [...new Set(rows.map((r) => monthOf(r.entry_date)))].sort().reverse();
}

export interface PersonShare {
  id: Uuid;
  name: string;
  spent: number;
  earned: number;
}

export interface Summary {
  spent: number;
  earned: number;
  net: number;
  /** Entries left out because converting them needs a rate that is not known yet. */
  skipped: number;
  /** Who put in what (paid_by), largest spend first. */
  people: PersonShare[];
}

export function summarize(rows: readonly Row[], currency: Currency, names: ReadonlyMap<string, string>): Summary {
  const t = totals(rows as Row[], currency);
  const people = Object.entries(byPerson(rows as Row[], currency))
    .map(([id, v]) => ({ id, name: names.get(id) ?? '?', spent: v.spent, earned: v.earned }))
    .sort((a, b) => b.spent - a.spent || b.earned - a.earned);
  return { ...t, people };
}

export interface Group {
  spent: number;
  earned: number;
  net: number;
  skipped: number;
  count: number;
}

function groupBy<K>(rows: readonly MoneyEntry[], key: (r: MoneyEntry) => K, currency: Currency): Map<K, Group & { rows: MoneyEntry[] }> {
  const buckets = new Map<K, MoneyEntry[]>();
  for (const r of rows) {
    const k = key(r);
    const list = buckets.get(k) ?? [];
    list.push(r);
    buckets.set(k, list);
  }
  const out = new Map<K, Group & { rows: MoneyEntry[] }>();
  for (const [k, list] of buckets) out.set(k, { ...totals(list, currency), count: list.length, rows: list });
  return out;
}

/** Totals per month, newest first. */
export function byMonth(rows: readonly MoneyEntry[], currency: Currency): (Group & { month: string })[] {
  return [...groupBy(rows, (r) => monthOf(r.entry_date), currency)]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([month, g]) => ({ month, spent: g.spent, earned: g.earned, net: g.net, skipped: g.skipped, count: g.count }));
}

/** Totals per project (null = personal), largest spend first; `rows` for a per-person line. */
export function byProject(rows: readonly MoneyEntry[], currency: Currency): (Group & { projectId: Uuid | null; rows: MoneyEntry[] })[] {
  return [...groupBy(rows, (r) => r.project_id, currency)]
    .map(([projectId, g]) => ({ projectId, ...g }))
    .sort((a, b) => b.spent - a.spent || b.earned - a.earned);
}

// ------------------------------------------------------------------ payers

/** A shared project is one with a co-founder (spec §4): it gets a "who put in what" line. */
export function isShared(members: readonly { person_id?: Uuid; role: MemberRole }[] | undefined): boolean {
  return !!members?.some((m) => m.role === 'cofounder');
}

/**
 * Who can be picked as "paid by" (spec §5.1: Azizbek or the co-founder; defaults to me).
 * Me first, then the project's creator, its co-founders, and anyone already paying on it
 * (people_basic has no is_owner, so a co-founder finds Azizbek this way). Personal: me only.
 */
export function payerOptions(a: {
  meId: Uuid;
  project: { created_by: Uuid | null; members: readonly { person_id: Uuid; role: MemberRole }[] } | null;
  entries: readonly Pick<MoneyEntry, 'paid_by'>[];
}): Uuid[] {
  if (!a.project) return [a.meId];
  const ids = [a.meId, a.project.created_by, ...a.project.members.filter((m) => m.role === 'cofounder').map((m) => m.person_id), ...a.entries.map((e) => e.paid_by)];
  return [...new Set(ids.filter((x): x is Uuid => !!x))];
}

// ------------------------------------------------------------------ formatting

/** The so‘m unit in `lang` (i18n key money.som): formatMoney appends it, SummaryCard splits it off. */
export function somUnit(lang: Language): string {
  return translate(lang, 'money.som');
}

/** "$99.30", "1,200,000 so‘m" / "1 200 000 сум"; compact "4.2M so‘m"; sign '-' uses a real minus. */
/**
 * Like formatMoney, but so'm keep their tiyin where they are not zero (1,284.37 so'm; whole sums stay whole). For the
 * "My money" screen only: the database holds two decimals and the owner wants to see them. Compact figures stay short
 * (they delegate to formatMoney). The Projects screen keeps formatMoney.
 */
export function formatMoneyExact(n: number, currency: Currency, lang: Language, opts: { compact?: boolean; sign?: '-' | '+' } = {}): string {
  if (isMoneyHidden()) return MONEY_MASK; // the eye button (lib/moneyMask.ts)
  if (currency === 'USD' || opts.compact) return formatMoney(n, currency, lang, opts);
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  const digits = new Intl.NumberFormat(locale, { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Math.abs(n));
  const s = `${digits} ${somUnit(lang)}`;
  const sign = opts.sign ?? (n < 0 ? '-' : undefined);
  return sign === '-' ? `−${s}` : sign === '+' ? `+${s}` : s;
}

export function formatMoney(n: number, currency: Currency, lang: Language, opts: { compact?: boolean; sign?: '-' | '+' } = {}): string {
  if (isMoneyHidden()) return MONEY_MASK; // the eye button (lib/moneyMask.ts)
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  const abs = Math.abs(n);
  let s: string;
  if (currency === 'USD') {
    s = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
      currencyDisplay: 'narrowSymbol',
      ...(opts.compact ? { notation: 'compact', maximumFractionDigits: 1 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    }).format(abs);
  } else {
    const digits = new Intl.NumberFormat(locale, opts.compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 0 }).format(abs);
    s = `${digits} ${somUnit(lang)}`;
  }
  const sign = opts.sign ?? (n < 0 ? '-' : undefined);
  return sign === '-' ? `−${s}` : sign === '+' ? `+${s}` : s;
}

/** The month goal on Today: "1,284.37 UZS" or just the number; the mask while amounts are hidden. */
export function formatGoalAmount(amount: number, currency: Currency | null, lang: Language): string {
  if (isMoneyHidden()) return MONEY_MASK;
  const n = new Intl.NumberFormat(lang === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 2 }).format(amount);
  return currency ? `${n} ${currency}` : n;
}
