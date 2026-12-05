import { describe, expect, it } from 'vitest';
import { byPerson, toCurrency, totals, type MoneyRow } from './money';

function row(over: Partial<MoneyRow> = {}): MoneyRow {
  return { amount: 100, currency: 'UZS', kind: 'spend', usd_rate: null, paid_by: null, ...over };
}

describe('toCurrency', () => {
  it('convert_uzs_to_usd', () => {
    expect(toCurrency(row({ amount: 12084.47, currency: 'UZS', usd_rate: 12084.47 }), 'USD')).toBe(1);
  });
  it('convert_usd_to_uzs', () => {
    expect(toCurrency(row({ amount: 2, currency: 'USD', usd_rate: 12084.47 }), 'UZS')).toBe(24168.94);
  });
  it('accepts numeric strings', () => {
    expect(toCurrency(row({ amount: '24168.94', currency: 'UZS', usd_rate: '12084.47' }), 'USD')).toBe(2);
  });
  it('returns null without a needed rate', () => {
    expect(toCurrency(row({ currency: 'USD', usd_rate: null }), 'UZS')).toBeNull();
    expect(toCurrency(row({ currency: 'UZS', usd_rate: 0 }), 'USD')).toBeNull();
  });
});

describe('totals', () => {
  it('totals_skip_missing_rate', () => {
    const r = totals(
      [row({ amount: 500, currency: 'UZS' }), row({ amount: 10, currency: 'USD', usd_rate: null }), row({ kind: 'income', amount: 200 })],
      'UZS',
    );
    expect(r).toEqual({ spent: 500, earned: 200, net: -300, skipped: 1 });
    expect(Number.isNaN(r.net)).toBe(false);
  });
  it('totals_same_currency_needs_no_rate', () => {
    const r = totals([row({ amount: 10, currency: 'USD', kind: 'income' }), row({ amount: 4, currency: 'USD' })], 'USD');
    expect(r).toEqual({ spent: 4, earned: 10, net: 6, skipped: 0 });
  });
});

describe('byPerson', () => {
  it('by_person_split', () => {
    const r = byPerson(
      [
        row({ amount: 4_200_000, paid_by: 'azizbek' }),
        row({ amount: 1_800_000, paid_by: 'islom' }),
        row({ amount: 50, kind: 'income', paid_by: 'islom' }),
        row({ amount: 99, paid_by: null }),
      ],
      'UZS',
    );
    expect(r).toEqual({
      azizbek: { spent: 4_200_000, earned: 0 },
      islom: { spent: 1_800_000, earned: 50 },
    });
  });
});
