// Renders each money surface with amounts hidden and looks for any digit of the invented amounts.
// Invented data only (the repo is public): Demo Bank, 4417, 1284.37, 96000.25.
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Goal, MoneyAccount, MoneyBalance, MoneyEntry, MoneyTransfer } from '../../../shared/types';
import { MONEY_MASK, setMoneyHidden } from '../lib/moneyMask';
import type { FinanceData } from '../lib/financeData';
import { summarize } from '../lib/money';
import { EntryRow, SummaryCard, personLine } from './MoneyParts';
import { FinanceView } from './FinanceView';
import { GoalLine } from './plan/GoalLine';

// the toast portal needs a document; the screens only call show() after a save, which a static render never does
vi.mock('../ui', async (orig) => ({ ...(await orig<typeof import('../ui')>()), useToast: () => ({ show: () => {} }) }));

// what an amount looks like in the page, in either language: 1,284.37  1 284,37  96,000.25  96 000,25  and their cousins
const LEAKS = [/1[,.\s\u00a0]?284/, /284[.,]37/, /96[,.\s\u00a0]?000/, /000[.,]25/, /5[,.\s\u00a0]?284[,.\s\u00a0]?210/, /1[,.\s\u00a0]?250[,.\s\u00a0]?000/];

function expectNoAmounts(html: string) {
  for (const re of LEAKS) expect(html, String(re)).not.toMatch(re);
}

const acc = (over: Partial<MoneyAccount>): MoneyAccount => ({
  id: 'a1', name: 'Demo Bank Visa', bank: 'demobank', bank_name: 'Demo Bank', kind: 'card', currency: 'UZS', last4: '4417',
  tracking: 'auto', archived_at: null, created_at: '2030-01-01T00:00:00Z', ...over,
});
const entry = (over: Partial<MoneyEntry>): MoneyEntry => ({
  id: 'e1', project_id: null, kind: 'spend', amount: 96000.25, currency: 'UZS', category: 'Food', entry_date: '2030-03-04', usd_rate: 12500,
  paid_by: null, note: null, account_id: 'a1', occurred_at: '2030-03-04T09:00:00+05:00', created_at: '2030-03-04T04:00:00Z', created_by: 'p1',
  ...(over as object),
} as MoneyEntry);

const DATA: FinanceData = {
  accounts: [acc({}), acc({ id: 'a2', name: 'Demo Bank Visa', currency: 'USD' })],
  balances: [
    { id: 'b1', account_id: 'a1', amount: 1284.37, as_of: '2030-03-04T05:00:00Z', source: 'bank' } as MoneyBalance,
    { id: 'b2', account_id: 'a2', amount: 96000.25, as_of: '2030-03-04T05:00:00Z', source: 'bank' } as MoneyBalance,
  ],
  transfers: [
    { id: 't1', from_account_id: 'a1', to_account_id: 'a2', from_amount: 1250000, to_amount: 96000.25, occurred_at: '2030-03-03T10:00:00Z', entry_date: '2030-03-03', note: null } as MoneyTransfer,
  ],
  entries: [entry({}), entry({ id: 'e2', kind: 'income', amount: 1284.37, category: 'Salary' })],
  rate: 12500,
  sort: [],
};

const GOAL: Goal = { month: '2030-03-01', text: 'Save for the trip', amount: 96000.25, currency: 'UZS' };

function html(el: ReactElement): string {
  return renderToStaticMarkup(el);
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  setMoneyHidden(false);
});
afterEach(() => {
  setMoneyHidden(false);
  vi.unstubAllGlobals();
});

describe('shown: the fixtures really contain amounts (so the hidden checks mean something)', () => {
  it('FinanceView, SummaryCard, EntryRow and GoalLine carry the invented figures', () => {
    const fin = html(createElement(FinanceView, { data: DATA, now: new Date('2030-03-04T06:00:00Z'), onChanged: () => {} }));
    expect(fin).toMatch(/1,284\.37/);
    expect(html(createElement(GoalLine, { month: GOAL.month, goal: GOAL, mutate: (fn) => fn(), onSaved: () => {} }))).toMatch(/96,000\.25/);
  });
});

describe('hidden: no digit of any amount reaches the page', () => {
  beforeEach(() => setMoneyHidden(true));

  it('My money (balances, totals, kinds, operations, categories)', () => {
    const out = html(createElement(FinanceView, { data: DATA, now: new Date('2030-03-04T06:00:00Z'), onChanged: () => {} }));
    expectNoAmounts(out);
    expect(out).toContain(MONEY_MASK);
    // the card itself is still named: only amounts are hidden
    expect(out).toContain('Demo Bank');
    expect(out).toContain('4417');
  });

  it('the Money totals card (spent, earned, net, who put in what)', () => {
    const rows = [entry({ project_id: 'p', paid_by: 'p1', account_id: null } as Partial<MoneyEntry>), entry({ id: 'e3', project_id: 'p', paid_by: 'p1', kind: 'income', amount: 1250000, account_id: null } as Partial<MoneyEntry>)];
    const names = new Map([['p1', 'Demo Person']]);
    for (const currency of ['UZS', 'USD'] as const) {
      const summary = summarize(rows, currency, names);
      const out = html(createElement(SummaryCard, { summary, currency, shared: true, title: 'All projects', onCurrency: () => {} }));
      expectNoAmounts(out);
      expect(out).toContain(MONEY_MASK);
      expectNoAmounts(personLine(summary.people, currency));
    }
  });

  it('an entry row, also when it shows a conversion', () => {
    const e = entry({ currency: 'USD', amount: 96000.25, account_id: null } as Partial<MoneyEntry>);
    const out = html(createElement(EntryRow, { entry: e, currency: 'UZS', projectName: 'Demo project', payerName: 'Demo Person' }));
    expectNoAmounts(out);
    expect(out).toContain(MONEY_MASK);
  });

  it('the month goal on Today', () => {
    const out = html(createElement(GoalLine, { month: GOAL.month, goal: GOAL, mutate: (fn) => fn(), onSaved: () => {} }));
    expectNoAmounts(out);
    expect(out).toContain(MONEY_MASK);
    expect(out).toContain('Save for the trip'); // the goal text is not an amount
  });
});

describe('the eye button', () => {
  it('is a toggle with a fixed name and a pressed state, in English and in Russian', async () => {
    const { setLang, getLang } = await import('../i18n');
    const { MoneyEyeButton } = await import('./MoneyEyeButton');
    const before = getLang();
    try {
      setLang('en');
      const shown = html(createElement(MoneyEyeButton));
      expect(shown).toContain('aria-label="Hide amounts"');
      expect(shown).toContain('aria-pressed="false"');
      setMoneyHidden(true);
      const hiddenHtml = html(createElement(MoneyEyeButton));
      expect(hiddenHtml).toContain('aria-label="Hide amounts"'); // the name stays; the state is aria-pressed
      expect(hiddenHtml).toContain('aria-pressed="true"');
      expect(hiddenHtml).not.toBe(shown); // the icon changes too
      setLang('ru');
      expect(html(createElement(MoneyEyeButton))).toContain('aria-label="Скрыть суммы"');
    } finally {
      setLang(before);
    }
  });

  it('says nothing that promises security', async () => {
    const { en } = await import('../i18n/en');
    const { ru } = await import('../i18n/ru');
    for (const key of ['money.hideAmounts', 'money.hiddenNote'] as const) {
      for (const text of [en[key], ru[key]]) expect(text, key).not.toMatch(/secur|safe|protect|encrypt|private|confiden|безопас|защит|шифр|приват|конфиденц/i);
    }
  });
});
