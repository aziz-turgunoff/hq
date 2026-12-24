// Small pure helpers for the "My money" screen: the fixed starter categories, the second currency of a card, a new
// account's fields, and what is really held in each currency. No I/O here.
import { CURRENCIES, type AccountKind, type Currency, type MoneyAccount } from '../../../shared/types';
import type { TKey } from '../i18n';
import type { BalanceView } from './finance';

/**
 * One fixed stored value per starter category (English, as the database keeps it; "Fees" is what migration 015 writes
 * for a transfer fee) and the i18n key of its label. Only the label is translated, so switching the language never
 * makes a second category.
 */
export const STARTER_CATEGORIES: readonly { value: string; label: TKey }[] = [
  { value: 'Groceries', label: 'fin.cat.groceries' },
  { value: 'Cafes', label: 'fin.cat.cafes' },
  { value: 'Transport and taxi', label: 'fin.cat.transport' },
  { value: 'Utilities', label: 'fin.cat.utilities' },
  { value: 'Phone and internet', label: 'fin.cat.phone' },
  { value: 'Health', label: 'fin.cat.health' },
  { value: 'Clothes', label: 'fin.cat.clothes' },
  { value: 'Home', label: 'fin.cat.home' },
  { value: 'Family', label: 'fin.cat.family' },
  { value: 'Gifts', label: 'fin.cat.gifts' },
  { value: 'Education', label: 'fin.cat.education' },
  { value: 'Subscriptions', label: 'fin.cat.subscriptions' },
  { value: 'Travel', label: 'fin.cat.travel' },
  { value: 'Fees', label: 'fin.cat.fees' },
  { value: 'Other', label: 'fin.cat.other' },
];

/** The i18n key for a stored category value when it is a starter one; null for his own categories. */
export function starterLabelKey(value: string): TKey | null {
  return STARTER_CATEGORIES.find((c) => c.value === value)?.label ?? null;
}

/** His own used categories first (as typed), then every starter not used yet. No duplicates, case ignored. */
export function categoryChoices(used: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of [...used, ...STARTER_CATEGORIES.map((s) => s.value)]) {
    const k = c.trim().toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(c.trim());
  }
  return out;
}

/** What he really holds in each currency, no conversion (estimates count, accounts without a balance do not). */
export function holdingsOf(views: readonly (BalanceView | null)[]): { uzs: number; usd: number } {
  let uzs = 0;
  let usd = 0;
  for (const v of views) {
    if (!v) continue;
    if (v.currency === 'UZS') uzs += v.amount;
    else usd += v.amount;
  }
  return { uzs: Math.round(uzs * 100) / 100, usd: Math.round(usd * 100) / 100 };
}

/** The tracked currencies a card has no account in yet (the list of currencies is CURRENCIES, nothing here counts to two). */
export const missingCurrencies = (accounts: readonly Pick<MoneyAccount, 'currency'>[]): Currency[] => CURRENCIES.filter((c) => !accounts.some((a) => a.currency === c));

/** "15 Dec, 18:59" in Tashkent time (the bank's own clock), whatever zone the browser is in. */
export function whenText(iso: string, lang: string): string {
  return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-GB', { timeZone: 'Asia/Tashkent', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

export interface NewAccountFields {
  name: string;
  bank: string | null;
  bank_name: string | null;
  kind: AccountKind;
  currency: Currency;
  last4: string | null;
  tracking: MoneyAccount['tracking'];
}

/** Another currency's account of the same card: same bank, bank name, name, last four, kind and tracking. */
export function siblingFields(a: Pick<MoneyAccount, 'name' | 'bank' | 'bank_name' | 'kind' | 'last4' | 'tracking'>, currency: Currency) {
  return { name: a.name, bank: a.bank, bank_name: a.bank_name ?? null, kind: a.kind, currency, last4: a.last4, tracking: a.tracking };
}

/** Form values to account fields: trimmed name, last four only when exactly four digits, tracked by hand. */
export function newAccountFields(f: { name: string; kind: AccountKind; currency: Currency; last4: string }):
  | { ok: true; fields: NewAccountFields }
  | { ok: false; error: 'name' | 'last4' } {
  const name = f.name.trim();
  if (!name) return { ok: false, error: 'name' };
  const last4 = f.last4.trim();
  if (last4 && !/^[0-9]{4}$/.test(last4)) return { ok: false, error: 'last4' };
  return { ok: true, fields: { name, kind: f.kind, currency: f.currency, last4: last4 || null, bank: null, bank_name: null, tracking: 'hand' } };
}
