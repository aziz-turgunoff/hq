import { describe, expect, it } from 'vitest';
import type { MoneyEntry } from '../../../shared/types';
import { en } from '../i18n/en';
import { ru } from '../i18n/ru';
import {
  backfillPlan,
  byMonth,
  byProject,
  changedMoneyFields,
  filterEntries,
  formatMoney,
  somUnit,
  isShared,
  monthsOf,
  moneyFromRow,
  payerOptions,
  readMoneyForm,
  summarize,
  type MoneyFormValues,
} from './money';

const ME = 'p-owner';
const ISLOM = 'p-islom';
const P_SHARED = 'proj-shared';
const P_SOLO = 'proj-solo';

let seq = 0;
const entry = (extra: Partial<MoneyEntry> = {}): MoneyEntry => ({
  id: `m-${++seq}`,
  project_id: P_SHARED,
  kind: 'spend',
  amount: 1_200_000,
  currency: 'UZS',
  category: null,
  entry_date: '2026-12-05',
  usd_rate: 12084.47,
  paid_by: ME,
  note: null,
  created_by: ME,
  created_at: '2026-12-05T10:00:00Z',
  ...extra,
});

const names = new Map([
  [ME, 'Azizbek Turgunov'],
  [ISLOM, 'Islom Karimov'],
]);

describe('moneyFromRow (data mapper)', () => {
  it('turns numeric strings from PostgREST into numbers', () => {
    const row = moneyFromRow({ ...entry(), amount: '1200000.00', usd_rate: '12084.4700' });
    expect(row.amount).toBe(1_200_000);
    expect(row.usd_rate).toBe(12084.47);
  });

  it('keeps a missing rate as null (never 0)', () => {
    expect(moneyFromRow({ ...entry(), usd_rate: null }).usd_rate).toBeNull();
    expect(moneyFromRow({ ...entry(), usd_rate: '' }).usd_rate).toBeNull();
  });
});

describe('backfillPlan', () => {
  const today = '2026-12-06';
  it('picks null rates for past dates only, grouped by date, oldest first', () => {
    const rows = [
      entry({ id: 'a', entry_date: '2026-12-05', usd_rate: null }),
      entry({ id: 'b', entry_date: '2026-12-01', usd_rate: null }),
      entry({ id: 'c', entry_date: '2026-12-05', usd_rate: null }),
      entry({ id: 'd', entry_date: '2026-12-04', usd_rate: 12000 }), // has a rate
      entry({ id: 'e', entry_date: today, usd_rate: null }), // today: skipped
      entry({ id: 'f', entry_date: '2026-12-20', usd_rate: null }), // future: skipped
    ];
    expect(backfillPlan(rows, today)).toEqual([
      { date: '2026-12-01', ids: ['b'] },
      { date: '2026-12-05', ids: ['a', 'c'] },
    ]);
  });

  it('is empty when every rate is known', () => {
    expect(backfillPlan([entry(), entry()], today)).toEqual([]);
  });
});

describe('readMoneyForm', () => {
  const form = (extra: Partial<MoneyFormValues> = {}): MoneyFormValues => ({
    amount: '1 200 000',
    currency: 'UZS',
    kind: 'spend',
    project_id: P_SHARED,
    paid_by: ME,
    category: '  Ads ',
    entry_date: '2026-12-05',
    note: '',
    ...extra,
  });

  it('parses the amount and trims text (empty text becomes null)', () => {
    const { fields, errors } = readMoneyForm(form());
    expect(errors).toEqual({});
    expect(fields).toEqual({
      project_id: P_SHARED,
      kind: 'spend',
      amount: 1_200_000,
      currency: 'UZS',
      category: 'Ads',
      entry_date: '2026-12-05',
      paid_by: ME,
      note: null,
    });
  });

  it('accepts a decimal comma', () => {
    expect(readMoneyForm(form({ amount: '99,3', currency: 'USD' })).fields?.amount).toBe(99.3);
  });

  it('rejects an empty, zero, negative or junk amount', () => {
    expect(readMoneyForm(form({ amount: '' })).errors.amount).toBe('required');
    expect(readMoneyForm(form({ amount: '0' })).errors.amount).toBe('invalid');
    expect(readMoneyForm(form({ amount: '-5' })).errors.amount).toBe('invalid');
    expect(readMoneyForm(form({ amount: '12abc' })).errors.amount).toBe('invalid');
    expect(readMoneyForm(form({ amount: '0' })).fields).toBeUndefined();
  });

  it('rejects a missing or impossible date', () => {
    expect(readMoneyForm(form({ entry_date: '' })).errors.date).toBe('invalid');
    expect(readMoneyForm(form({ entry_date: '2026-02-30' })).errors.date).toBe('invalid');
  });
});

describe('changedMoneyFields', () => {
  it('returns only what differs; a numeric string amount equals the number', () => {
    const e = { ...entry(), amount: '1200000.00' as unknown as number };
    const fields = { project_id: P_SHARED, kind: 'spend' as const, amount: 1_200_000, currency: 'UZS' as const, category: 'Ads', entry_date: '2026-12-05', paid_by: ME, note: null };
    expect(changedMoneyFields(e, fields)).toEqual({ category: 'Ads' });
    expect(changedMoneyFields({ ...e, category: 'Ads' }, fields)).toEqual({});
    expect(changedMoneyFields({ ...e, category: 'Ads' }, { ...fields, amount: 1_300_000, entry_date: '2026-12-04' })).toEqual({
      amount: 1_300_000,
      entry_date: '2026-12-04',
    });
  });
});

describe('summarize: totals wiring with the UZS/USD toggle', () => {
  it('1,200,000 UZS dated 2026-12-05 shows as about $99.30, with the payer on the person line', () => {
    const rows = [entry()];
    const usd = summarize(rows, 'USD', names);
    expect(usd.spent).toBe(99.3); // 1,200,000 / 12,084.47 = 99.301…
    expect(usd.net).toBe(-99.3);
    expect(usd.skipped).toBe(0);
    expect(usd.people).toEqual([{ id: ME, name: 'Azizbek Turgunov', spent: 99.3, earned: 0 }]);

    const uzs = summarize(rows, 'UZS', names);
    expect(uzs.spent).toBe(1_200_000);
    expect(uzs.people[0].spent).toBe(1_200_000);
  });

  it('counts an entry without a rate in its own currency and skips it in the other (skipped N)', () => {
    const rows = [entry(), entry({ amount: 500_000, usd_rate: null, paid_by: ISLOM })];
    const uzs = summarize(rows, 'UZS', names);
    expect(uzs.spent).toBe(1_700_000);
    expect(uzs.skipped).toBe(0);
    const usd = summarize(rows, 'USD', names);
    expect(usd.spent).toBe(99.3);
    expect(usd.skipped).toBe(1);
    expect(usd.people.map((p) => p.id)).toEqual([ME]); // Islom's only entry has no rate
  });

  it('lists people by amount put in, largest first; unknown names fall back', () => {
    const rows = [entry({ paid_by: ISLOM, amount: 2_000_000 }), entry(), entry({ paid_by: 'p-gone', amount: 10 })];
    const s = summarize(rows, 'UZS', names);
    expect(s.people.map((p) => p.name)).toEqual(['Islom Karimov', 'Azizbek Turgunov', '?']);
  });

  it('income adds to earned and net', () => {
    const s = summarize([entry({ kind: 'income', amount: 100, currency: 'USD' }), entry({ amount: 50, currency: 'USD' })], 'USD', names);
    expect(s).toMatchObject({ spent: 50, earned: 100, net: 50 });
  });
});

describe('filters and groups', () => {
  const rows = [
    entry({ id: 'x1', entry_date: '2026-12-05' }),
    entry({ id: 'x2', entry_date: '2026-11-20', project_id: P_SOLO }),
    entry({ id: 'x3', entry_date: '2026-11-02', project_id: null, kind: 'income', amount: 10, currency: 'USD' }),
  ];

  it('filters by project scope and month', () => {
    expect(filterEntries(rows, { project: 'all', month: 'all' }).map((r) => r.id)).toEqual(['x1', 'x2', 'x3']);
    expect(filterEntries(rows, { project: 'personal', month: 'all' }).map((r) => r.id)).toEqual(['x3']);
    expect(filterEntries(rows, { project: P_SOLO, month: 'all' }).map((r) => r.id)).toEqual(['x2']);
    expect(filterEntries(rows, { project: 'all', month: '2026-11' }).map((r) => r.id)).toEqual(['x2', 'x3']);
  });

  it('lists months newest first', () => {
    expect(monthsOf(rows)).toEqual(['2026-12', '2026-11']);
  });

  it('totals per month and per project in the chosen currency', () => {
    expect(byMonth(rows, 'UZS').map((m) => [m.month, m.spent])).toEqual([
      ['2026-12', 1_200_000],
      ['2026-11', 1_200_000],
    ]);
    const proj = byProject(rows, 'USD');
    expect(proj.map((p) => [p.projectId, p.spent, p.earned])).toEqual([
      [P_SHARED, 99.3, 0],
      [P_SOLO, 99.3, 0],
      [null, 0, 10],
    ]);
  });
});

describe('payers', () => {
  it('a project is shared when it has a co-founder', () => {
    expect(isShared([{ person_id: ISLOM, role: 'cofounder' }])).toBe(true);
    expect(isShared([{ person_id: ISLOM, role: 'member' }])).toBe(false);
  });

  it('owner: me plus the project co-founders; personal money is mine only', () => {
    const project = { created_by: ME, members: [{ person_id: ISLOM, role: 'cofounder' as const }, { person_id: 'p-friend', role: 'member' as const }] };
    expect(payerOptions({ meId: ME, project, entries: [] })).toEqual([ME, ISLOM]);
    expect(payerOptions({ meId: ME, project: null, entries: [] })).toEqual([ME]);
  });

  it('co-founder: me first, then the project creator, other co-founders and anyone who already paid', () => {
    const project = { created_by: ME, members: [{ person_id: ISLOM, role: 'cofounder' as const }] };
    expect(payerOptions({ meId: ISLOM, project, entries: [entry({ paid_by: 'p-other' })] })).toEqual([ISLOM, ME, 'p-other']);
  });
});

describe('formatMoney', () => {
  it('shows dollars with cents and so‘m without', () => {
    expect(formatMoney(99.3, 'USD', 'en')).toBe('$99.30');
    expect(formatMoney(1_200_000, 'UZS', 'en')).toBe('1,200,000 so‘m');
    expect(formatMoney(1_200_000, 'UZS', 'ru').replace(/\s/g, ' ')).toBe('1 200 000 сум');
  });

  it('takes the so‘m unit from i18n (money.som), one source for formatMoney and the summary card', () => {
    expect(somUnit('en')).toBe(en['money.som']);
    expect(somUnit('ru')).toBe(ru['money.som']);
    expect(formatMoney(5, 'UZS', 'en').endsWith(` ${en['money.som']}`)).toBe(true);
    expect(formatMoney(5, 'UZS', 'ru').endsWith(` ${ru['money.som']}`)).toBe(true);
  });

  it('signs and compact forms', () => {
    expect(formatMoney(99.3, 'USD', 'en', { sign: '-' })).toBe('−$99.30');
    expect(formatMoney(4_200_000, 'UZS', 'en', { compact: true })).toBe('4.2M so‘m');
  });
});
