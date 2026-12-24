import { describe, expect, it } from 'vitest';
import type { MoneyAccount } from '../../../shared/types';
import { formatMoney, formatMoneyExact } from './money';
import { STARTER_CATEGORIES, categoryChoices, holdingsOf, siblingFields, missingCurrencies, newAccountFields, whenText } from './financeUi';
import type { BalanceView } from './finance';
import { parseAmount } from './today';

describe('formatMoneyExact (My money only)', () => {
  it('shows tiyin for so\u2018m where they are not zero, in both languages', () => {
    expect(formatMoneyExact(1284.37, 'UZS', 'en')).toBe('1,284.37 so\u2018m');
    expect(formatMoneyExact(1284.5, 'UZS', 'en')).toBe('1,284.5 so\u2018m');
    expect(formatMoneyExact(1284.37, 'UZS', 'ru')).toMatch(/^1\u00a0284,37 /);
  });
  it('whole so\u2018m stay whole, dollars keep two decimals, negatives and signs work', () => {
    expect(formatMoneyExact(1250000, 'UZS', 'en')).toBe('1,250,000 so\u2018m');
    expect(formatMoneyExact(1284.37, 'USD', 'en')).toBe('$1,284.37');
    expect(formatMoneyExact(-96000.25, 'UZS', 'en')).toBe('\u221296,000.25 so\u2018m');
    expect(formatMoneyExact(500.1, 'UZS', 'en', { sign: '+' })).toBe('+500.1 so\u2018m');
  });
  it('compact figures stay short and the Projects formatter still rounds', () => {
    expect(formatMoneyExact(5284210.55, 'UZS', 'en', { compact: true })).toBe(formatMoney(5284210.55, 'UZS', 'en', { compact: true }));
    expect(formatMoney(1284.37, 'UZS', 'en')).toBe('1,284 so\u2018m');
  });
});

describe('parseAmount for typed balances', () => {
  it('reads 1284.37, 1,284.37 and 1284,37 as the same number', () => {
    expect(parseAmount('1284.37')).toBe(1284.37);
    expect(parseAmount('1,284.37')).toBe(1284.37);
    expect(parseAmount('1284,37')).toBe(1284.37);
    expect(parseAmount('1.284,37')).toBe(1284.37);
    expect(parseAmount('1 284,37')).toBe(1284.37);
  });
  it('refuses what it cannot read instead of guessing', () => {
    for (const bad of ['1284.375', '1.2.3', '1,23,4', '1284,', 'abc', '12,34.56,7', '1..5']) expect(parseAmount(bad), bad).toBeNaN();
    expect(parseAmount('')).toBeNull();
  });
});

describe('starter categories', () => {
  it('are the fifteen fixed values, Fees included exactly as migration 015 writes it', () => {
    expect(STARTER_CATEGORIES.map((c) => c.value)).toEqual([
      'Groceries', 'Cafes', 'Transport and taxi', 'Utilities', 'Phone and internet', 'Health', 'Clothes', 'Home', 'Family', 'Gifts', 'Education', 'Subscriptions', 'Travel', 'Fees', 'Other',
    ]);
  });
  it('his own used categories come first, then every starter not yet used, no duplicates', () => {
    const out = categoryChoices(['Pets', 'groceries', 'Cafes']);
    expect(out.slice(0, 3)).toEqual(['Pets', 'groceries', 'Cafes']);
    expect(out).toHaveLength(3 + STARTER_CATEGORIES.length - 2); // Groceries (any case) and Cafes already there
    expect(new Set(out.map((x) => x.toLowerCase())).size).toBe(out.length);
    expect(out).toContain('Fees');
  });
  it('on day one all fifteen are offered', () => {
    expect(categoryChoices([])).toHaveLength(15);
  });
});

const view = (currency: 'UZS' | 'USD', amount: number): BalanceView => ({ accountId: 'x', currency, amount, asOf: '2026-12-24T00:00:00Z', kind: 'bank', movedSince: 0 });

describe('holdingsOf: what he really holds in each currency', () => {
  it('sums each currency on its own, no conversion, nulls skipped', () => {
    expect(holdingsOf([view('UZS', 1000.5), view('USD', 1284.37), view('UZS', 2000), null, view('USD', 0.63)])).toEqual({ uzs: 3000.5, usd: 1285 });
  });
  it('is zero for a currency he holds none in', () => {
    expect(holdingsOf([view('UZS', 5)])).toEqual({ uzs: 5, usd: 0 });
  });
});

const card: MoneyAccount = { id: 'a1', name: 'Demo Card', bank: 'demobank', bank_name: 'Demo Bank', kind: 'card', currency: 'UZS', last4: '4417', tracking: 'auto', archived_at: null, created_at: '2026-12-24T00:00:00Z' } as MoneyAccount;

describe('the second currency of a card', () => {
  it('is offered for every tracked currency the card has no account in', () => {
    expect(missingCurrencies([{ currency: 'UZS' }])).toEqual(['USD']);
    expect(missingCurrencies([{ currency: 'USD' }])).toEqual(['UZS']);
    expect(missingCurrencies([{ currency: 'UZS' }, { currency: 'USD' }])).toEqual([]);
    expect(missingCurrencies([])).toEqual(['UZS', 'USD']);
  });
  it('shows the bank time in Tashkent, whatever the browser zone', () => {
    expect(whenText('2030-01-10T12:00:00+05:00', 'en')).toMatch(/10 Jan.*12:00/);
    expect(whenText('2030-01-10T07:00:00Z', 'en')).toMatch(/10 Jan.*12:00/);
  });
  it('copies bank, bank name, name, last four, kind and tracking, changes only the currency', () => {
    expect(siblingFields(card, 'USD')).toEqual({ name: 'Demo Card', bank: 'demobank', bank_name: 'Demo Bank', kind: 'card', currency: 'USD', last4: '4417', tracking: 'auto' });
  });
});

describe('a new card, cash or savings', () => {
  it('trims, keeps last four digits only when valid, tracks by hand', () => {
    expect(newAccountFields({ name: '  My wallet ', kind: 'cash', currency: 'UZS', last4: '' })).toEqual({ ok: true, fields: { name: 'My wallet', kind: 'cash', currency: 'UZS', last4: null, bank: null, bank_name: null, tracking: 'hand' } });
    expect(newAccountFields({ name: 'Uzum', kind: 'card', currency: 'UZS', last4: '5530' })).toMatchObject({ ok: true, fields: { last4: '5530' } });
  });
  it('refuses an empty name and a last four that is not four digits', () => {
    expect(newAccountFields({ name: ' ', kind: 'cash', currency: 'UZS', last4: '' })).toEqual({ ok: false, error: 'name' });
    expect(newAccountFields({ name: 'x', kind: 'card', currency: 'UZS', last4: '55' })).toEqual({ ok: false, error: 'last4' });
    expect(newAccountFields({ name: 'x', kind: 'card', currency: 'UZS', last4: '55a0' })).toEqual({ ok: false, error: 'last4' });
  });
});
