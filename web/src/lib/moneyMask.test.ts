// Hide amounts (eye button): the switch lives in lib/moneyMask.ts and every money formatter obeys it.
// Invented data only (the repo is public): Demo Bank, 4417, 1284.37, 96000.25.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MONEY_HIDDEN_KEY, MONEY_MASK, isMoneyHidden, maskMoney, setMoneyHidden, subscribeMoneyHidden } from './moneyMask';
import { formatGoalAmount, formatMoney, formatMoneyExact } from './money';

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    data,
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', fakeStorage());
  setMoneyHidden(false);
});
afterEach(() => {
  setMoneyHidden(false);
  vi.unstubAllGlobals();
});

describe('the mask', () => {
  it('is one fixed string with no digits, so the size of an amount is not given away', () => {
    expect(MONEY_MASK).toBe('••••');
    expect(MONEY_MASK).not.toMatch(/\d/);
  });

  it('maskMoney passes text through while amounts are shown and returns the mask while hidden', () => {
    expect(maskMoney('1,284.37 so‘m')).toBe('1,284.37 so‘m');
    setMoneyHidden(true);
    expect(maskMoney('1,284.37 so‘m')).toBe(MONEY_MASK);
    expect(maskMoney('$96,000.25')).toBe(MONEY_MASK);
  });
});

describe('every money formatter obeys the switch', () => {
  const cases: [string, () => string][] = [
    ['formatMoney so‘m', () => formatMoney(1284.37, 'UZS', 'en')],
    ['formatMoney usd', () => formatMoney(96000.25, 'USD', 'en')],
    ['formatMoney compact', () => formatMoney(5284210.55, 'UZS', 'en', { compact: true })],
    ['formatMoney negative sign', () => formatMoney(96000.25, 'UZS', 'ru', { sign: '-' })],
    ['formatMoney positive sign', () => formatMoney(96000.25, 'USD', 'ru', { sign: '+' })],
    ['formatMoneyExact so‘m', () => formatMoneyExact(1284.37, 'UZS', 'en')],
    ['formatMoneyExact usd', () => formatMoneyExact(1284.37, 'USD', 'ru')],
    ['formatMoneyExact compact', () => formatMoneyExact(5284210.55, 'UZS', 'ru', { compact: true })],
    ['formatMoneyExact sign', () => formatMoneyExact(96000.25, 'UZS', 'en', { sign: '+' })],
    ['goal amount with currency', () => formatGoalAmount(96000.25, 'UZS', 'en')],
    ['goal amount without currency', () => formatGoalAmount(1284.37, null, 'ru')],
  ];

  it.each(cases)('%s shows the digits normally', (_name, f) => {
    expect(f()).toMatch(/\d/);
  });

  it.each(cases)('%s returns exactly the mask when hidden: no digits, no sign, no unit', (_name, f) => {
    setMoneyHidden(true);
    expect(f()).toBe(MONEY_MASK);
  });

  it('all amounts have the same length when hidden', () => {
    setMoneyHidden(true);
    const lengths = new Set(cases.map(([, f]) => f().length));
    expect(lengths.size).toBe(1);
  });

  it('switching back shows the real figures again (nothing is cached)', () => {
    setMoneyHidden(true);
    expect(formatMoneyExact(1284.37, 'UZS', 'en')).toBe(MONEY_MASK);
    setMoneyHidden(false);
    expect(formatMoneyExact(1284.37, 'UZS', 'en')).toBe('1,284.37 so\u2018m');
  });
});

describe('the choice is remembered on this device only', () => {
  it('writes to local storage and notifies listeners once per change', () => {
    const store = fakeStorage();
    vi.stubGlobal('localStorage', store);
    const seen = vi.fn();
    const off = subscribeMoneyHidden(seen);
    setMoneyHidden(true);
    setMoneyHidden(true); // no change, no noise
    expect(store.data.get(MONEY_HIDDEN_KEY)).toBe('1');
    expect(isMoneyHidden()).toBe(true);
    setMoneyHidden(false);
    expect(store.data.get(MONEY_HIDDEN_KEY)).toBe('0');
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    setMoneyHidden(true);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('is applied when the module loads, before anything renders (no flash of amounts)', async () => {
    vi.stubGlobal('localStorage', fakeStorage({ [MONEY_HIDDEN_KEY]: '1' }));
    vi.resetModules();
    const fresh = await import('./moneyMask');
    expect(fresh.isMoneyHidden()).toBe(true);
    const money = await import('./money');
    expect(money.formatMoney(1284.37, 'UZS', 'en')).toBe(fresh.MONEY_MASK);
  });

  it('starts shown when nothing is stored or storage is not available', async () => {
    vi.stubGlobal('localStorage', fakeStorage());
    vi.resetModules();
    expect((await import('./moneyMask')).isMoneyHidden()).toBe(false);
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    vi.resetModules();
    const fresh = await import('./moneyMask');
    expect(fresh.isMoneyHidden()).toBe(false);
    expect(() => fresh.setMoneyHidden(true)).not.toThrow(); // still hides for this visit
    expect(fresh.isMoneyHidden()).toBe(true);
  });
});
