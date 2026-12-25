// "My money" (finance v1): everything on the owner's own cards, cash and savings. Totals in so'm and
// dollars, one row per card with its balance and how old it is, where the month's money went, the
// entries that still need a category, and the operations list with filters. Tapping a row opens a small
// sheet: a category (remembered per shop), an entry that is really a transfer (and back), a typed balance.
// Owner only (RLS); the Money screen shows it only to the owner.
import { useMemo, useState } from 'react';
import type { Currency, MoneyAccount, MoneyEntry, MoneyTransfer, Uuid } from '../../../shared/types';
import { tashkentDay } from '../../../shared/rank';
import { getLang, t } from '../i18n';
import { androidAppId, readerIntentUrl } from '../lib/androidApp';
import {
  ageParts,
  balanceOf,
  changePct,
  changeTone,
  accountEffect,
  exchangeCandidates,
  groupAccounts,
  kindTotals,
  lastBankConfirmed,
  monthOf,
  operations,
  spendingByCategory,
  toSort,
  totalsOf,
  entryAt,
  type BalanceView,
  type CardGroup,
  type OpFilter,
} from '../lib/finance';
import type { FinanceData } from '../lib/financeData';
import { holdingsOf, whenText } from '../lib/financeUi';
// My money shows tiyin; the Projects screen keeps whole so'm
import { formatMoneyExact as formatMoney, somUnit } from '../lib/money';
import { shortDay } from '../lib/taskLabels';
import { monthLabel } from '../screens/Money';
import { Button, Card, Icon, ListGroup, ListRow, SegmentedControl, Select, Tag, useToast } from '../ui';
import type { MoneySortLine } from '../../../shared/types';
import { AddAccountSheet, BalanceSheet, EntrySheet, SortSheet, TransferSheet } from './FinanceSheets';

const OPS_SHOWN = 5;
const SORT_SHOWN = 5;
const CATS_SHOWN = 5;

function ageText(asOf: string, now: Date): string {
  const a = ageParts(asOf, now);
  return a.unit === 'now' ? t('fin.ageNow') : t(a.unit === 'min' ? 'fin.ageMin' : a.unit === 'h' ? 'fin.ageHour' : 'fin.ageDay', { n: a.n });
}

/** "Kapitalbank Visa ·4417 UZS" when the card has several currencies, else without the code. */
function cardLabel(a: MoneyAccount, multi: boolean): string {
  return [a.name, a.last4 ? `·${a.last4}` : null, multi ? a.currency : null].filter(Boolean).join(' ');
}

function BalanceLine({ account, view, now, confirmed }: { account: MoneyAccount; view: BalanceView | null; now: Date; confirmed: string | null }) {
  const lang = getLang();
  if (!view) {
    return (
      <span className="money-amount">
        <span className="money-amount-sub">{t('fin.noBalance')}</span>
      </span>
    );
  }
  const estimate = view.kind === 'estimate';
  const tag = estimate ? t('fin.tagEstimate') : view.kind === 'bank' ? t('fin.tagBank') : t('fin.tagHand');
  return (
    <span className="money-amount fin-bal">
      <span className="money-amount-main tnum">
        {estimate ? '≈ ' : ''}
        {formatMoney(view.amount, view.currency, lang)}
      </span>
      <span className="money-amount-sub">
        {tag} · {ageText(view.asOf, now)}
      </span>
      {view.kind !== 'bank' && account.tracking === 'auto' && (
        <span className="money-amount-sub">{confirmed ? t('fin.confirmedBank', { when: ageText(confirmed, now) }) : t('fin.neverConfirmed')}</span>
      )}
    </span>
  );
}

export function FinanceView({ data, now, onChanged }: { data: FinanceData; now: Date; onChanged: () => void }) {
  const lang = getLang();
  const toast = useToast();
  const [editEntry, setEditEntry] = useState<MoneyEntry | null>(null);
  const [editTransfer, setEditTransfer] = useState<MoneyTransfer | null>(null);
  const [editBalance, setEditBalance] = useState<readonly MoneyAccount[] | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const androidPkg = useMemo(() => androidAppId(), []); // set only when this page was opened from the Android app
  const [editSort, setEditSort] = useState<MoneySortLine | null>(null);
  const saved = (message: string) => {
    setEditEntry(null);
    setEditTransfer(null);
    setEditBalance(null);
    toast.show({ message, icon: 'check' });
    onChanged();
  };
  const [card, setCard] = useState<string>('all');
  const [type, setType] = useState<OpFilter>('all');
  const [showAllOps, setShowAllOps] = useState(false);
  const [showAllSort, setShowAllSort] = useState(false);
  const [showAllCats, setShowAllCats] = useState(false);

  const groups = useMemo(() => groupAccounts(data.accounts), [data.accounts]);
  const accountById = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);
  const views = useMemo(() => {
    const m = new Map<Uuid, BalanceView | null>();
    for (const a of data.accounts) m.set(a.id, balanceOf(a, data.balances, data.entries, data.transfers));
    return m;
  }, [data]);
  const shown = useMemo(() => groups.flatMap((g) => g.accounts), [groups]);
  const totals = useMemo(() => totalsOf(shown.map((a) => views.get(a.id) ?? null), data.rate), [shown, views, data.rate]);

  const month = monthOf(tashkentDay(now));
  // the month is still running: last month is compared up to the same day of the month
  const throughDay = Number(tashkentDay(now).slice(8, 10));
  const spending = useMemo(() => spendingByCategory(data.entries, month, data.rate, throughDay), [data.entries, month, data.rate, throughDay]);
  const kinds = useMemo(() => kindTotals(shown, views, data.rate), [shown, views, data.rate]);
  const sortList = useMemo(() => toSort(data.entries), [data.entries]);
  // categories already in use, most used first: offered when sorting
  const categories = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of data.entries) if (e.category) n.set(e.category, (n.get(e.category) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
  }, [data.entries]);
  const ids = useMemo(() => {
    if (card === 'all') return null;
    const g = groups.find((x) => x.key === card);
    return new Set(g?.accounts.map((a) => a.id) ?? []);
  }, [card, groups]);
  const ops = useMemo(() => operations(data.entries, data.transfers, { accountIds: ids, type }), [data.entries, data.transfers, ids, type]);

  if (groups.length === 0) {
    return (
      <div className="fin-empty">
        <p className="fin-empty-title">{t('fin.emptyTitle')}</p>
        <p className="fin-empty-text">{t('fin.emptyText')}</p>
        <Button onClick={() => setAddOpen(true)}>{t('fin.addAccount')}</Button>
        <AddAccountSheet open={addOpen} onClose={() => setAddOpen(false)} onSaved={saved} />
      </div>
    );
  }

  const multi = (a: MoneyAccount) => (groups.find((g) => g.accounts.includes(a))?.accounts.length ?? 1) > 1;
  const unitSom = somUnit(lang);
  const split = (v: number, c: Currency) => {
    const full = formatMoney(v, c, lang);
    return c === 'UZS' && full.endsWith(` ${unitSom}`) ? { num: full.slice(0, -unitSom.length - 1), unit: unitSom } : { num: full, unit: null };
  };
  const som = split(totals.uzs ?? 0, 'UZS');
  const usd = split(totals.usd ?? 0, 'USD');
  // what he really holds in each currency, no conversion
  const held = holdingsOf([...views.values()]);

  const maxCat = Math.max(1, ...spending.rows.map((r) => Math.max(r.amount, 0)));
  const pct = changePct(spending.total, spending.previousTotal);
  const tone = changeTone(pct);
  const catsShown = showAllCats ? spending.rows : spending.rows.slice(0, CATS_SHOWN);
  const prevName = monthLabel(spending.previousMonth);

  const money = (e: MoneyEntry) => formatMoney(e.amount, e.currency, lang, { sign: e.kind === 'spend' ? '-' : '+' });
  const opRow = (o: ReturnType<typeof operations>[number]) => {
    if (o.type === 'transfer') {
      const tr: MoneyTransfer = o.transfer;
      const from = tr.from_account_id ? accountById.get(tr.from_account_id) : undefined;
      const to = tr.to_account_id ? accountById.get(tr.to_account_id) : undefined;
      const fromAmt = tr.from_amount !== null ? formatMoney(tr.from_amount, from?.currency ?? 'UZS', lang) : null;
      const toAmt = tr.to_amount !== null ? formatMoney(tr.to_amount, to?.currency ?? 'UZS', lang) : null;
      return (
        <ListRow
          key={o.id}
          onClick={() => setEditTransfer(tr)}
          leading={
            <span className="money-kind is-transfer" aria-hidden="true">
              <Icon name="refresh" size={15} weight={2.3} />
            </span>
          }
          title={tr.note || t('fin.transfer')}
          subtitle={[`${from ? cardLabel(from, multi(from)) : t('fin.unknownSide')} → ${to ? cardLabel(to, multi(to)) : t('fin.unknownSide')}`, shortDay(tr.entry_date), !from || !to ? t('fin.waitingSide') : null]
            .filter(Boolean)
            .join(' · ')}
          trailing={
            <span className="money-amount">
              <span className="money-amount-main tnum">{fromAmt ?? toAmt}</span>
              {fromAmt && toAmt && from?.currency !== to?.currency && <span className="money-amount-sub tnum">→ {toAmt}</span>}
            </span>
          }
        />
      );
    }
    const e = o.entry;
    const a = e.account_id ? accountById.get(e.account_id) : undefined;
    const spend = e.kind === 'spend';
    const fee = !!e.transfer_id;
    // a so'm payment taken from a dollar account: what it did to that account, and whether the bank said so
    const effect = a ? accountEffect(e, a.currency) : null;
    return (
      <ListRow
        key={o.id}
        onClick={fee ? undefined : () => setEditEntry(e)}
        leading={
          <span className={spend ? 'money-kind is-spend' : 'money-kind is-income'} aria-hidden="true">
            <Icon name={spend ? 'arrowUp' : 'arrowDown'} size={15} weight={2.3} />
          </span>
        }
        title={e.payee || e.category || e.note || (spend ? t('money.spend') : t('money.income'))}
        subtitle={[fee ? t('fin.fee') : e.category, a ? cardLabel(a, multi(a)) : null, shortDay(e.entry_date)].filter(Boolean).join(' · ')}
        trailing={
          <span className="money-amount">
            <span className={spend ? 'money-amount-main tnum' : 'money-amount-main is-income tnum'}>{money(e)}</span>
            {effect && (
              <span className="money-amount-sub tnum">
                {effect.basis === 'estimate'
                  ? t('fin.effectEstimate', { amount: formatMoney(effect.amount, effect.currency, lang) })
                  : t('fin.effectBank', { amount: formatMoney(effect.amount, effect.currency, lang) })}
              </span>
            )}
          </span>
        }
      />
    );
  };

  const groupRow = (g: CardGroup) => {
    const first = g.accounts[0];
    const kind = g.kind === 'card' ? t('fin.kindCard') : g.kind === 'cash' ? t('fin.kindCash') : t('fin.kindSavings');
    const auto = g.accounts.every((a) => a.tracking === 'auto');
    const sub = [g.bank, g.last4 ? `·${g.last4}` : kind, auto ? t('fin.auto') : t('fin.byHand')].filter(Boolean).join(' · ');
    return (
      <ListRow
        key={g.key}
        onClick={() => setEditBalance(g.accounts)}
        icon={g.kind === 'cash' ? 'money' : g.kind === 'savings' ? 'inbox' : 'money'}
        iconColor={g.kind === 'cash' ? 'var(--success)' : g.kind === 'savings' ? 'var(--stage-paying, var(--tint))' : 'var(--tint)'}
        title={first.name}
        subtitle={sub}
        trailing={
          <span className="fin-bals">
            {g.accounts.map((a) => (
              <BalanceLine key={a.id} account={a} view={views.get(a.id) ?? null} now={now} confirmed={lastBankConfirmed(a.id, data.balances)} />
            ))}
          </span>
        }
      />
    );
  };

  const sortShown = showAllSort ? sortList : sortList.slice(0, SORT_SHOWN);
  const opsShown = showAllOps ? ops : ops.slice(0, OPS_SHOWN);

  return (
    <div className="money-columns fin-page">
      <div className="money-side">
        <Card className="money-summary fin-total">
          <div className="money-summary-head">
            <span className="money-summary-title">{t('fin.total')}</span>
          </div>
          <div className="fin-total-grid">
            <div className="money-stat">
              <span className="money-stat-label">{totals.rate ? t('fin.totalConverted') : t('fin.totalSom')}</span>
              <span className="fin-total-value tnum">
                {som.num}
                {som.unit && <span className="money-stat-unit"> {som.unit}</span>}
                {totals.rate && <span className="money-stat-unit"> ≈ {usd.num}</span>}
              </span>
            </div>
          </div>
          <p className="fin-kinds tnum">{t('fin.held', { som: formatMoney(held.uzs, 'UZS', lang), usd: formatMoney(held.usd, 'USD', lang) })}</p>
          <p className="fin-kinds tnum">
            {t('fin.kinds', {
              card: formatMoney(kinds.card, 'UZS', lang, { compact: true }),
              cash: formatMoney(kinds.cash, 'UZS', lang, { compact: true }),
              savings: formatMoney(kinds.savings, 'UZS', lang, { compact: true }),
            })}
          </p>
          <p className="money-skipped fin-note" role="note">
            <Icon name="info" size={14} weight={2.1} />
            {totals.rate ? t('fin.rateNote', { rate: new Intl.NumberFormat(lang === 'ru' ? 'ru-RU' : 'en-US').format(totals.rate) }) : t('fin.noRate')}
            {totals.includesEstimate ? ` · ${t('fin.includesEstimate')}` : ''}
            {totals.missing > 0 ? ` · ${t('fin.missing', { n: totals.missing })}` : ''}
          </p>
        </Card>

        <ListGroup header={t('fin.cards')} className="money-groups fin-cards">
          {groups.map(groupRow)}
          <ListRow onClick={() => setAddOpen(true)} icon="plus" iconColor="var(--tint)" title={t('fin.addAccount')} />
          {androidPkg && (
            <ListRow
              href={readerIntentUrl(androidPkg)}
              icon="inbox"
              iconColor="var(--tint)"
              title={t('fin.readBankApps')}
              subtitle={t('fin.readBankAppsHint')}
              chevron
            />
          )}
        </ListGroup>
      </div>

      <div className="money-main">
        {data.sort.length > 0 && (
          <ListGroup header={`${t('fin.unexplained')} · ${data.sort.length}`} footer={t('fin.unexplainedHint')} className="money-entries fin-sort">
            {data.sort.map((l) => {
              const a = accountById.get(l.account_id);
              return (
                <ListRow
                  key={`${l.account_id}|${l.to_as_of}`}
                  onClick={() => setEditSort(l)}
                  icon="info"
                  iconColor="var(--warning, var(--tint))"
                  title={a ? cardLabel(a, multi(a)) : t('fin.unknownSide')}
                  subtitle={t('fin.unexplainedWhen', { from: whenText(l.from_as_of, lang), to: whenText(l.to_as_of, lang) })}
                  trailing={<span className="money-amount-main tnum">{formatMoney(l.diff, l.currency, lang, { sign: l.diff < 0 ? '-' : '+' })}</span>}
                />
              );
            })}
          </ListGroup>
        )}

        {sortList.length > 0 && (
          <ListGroup header={`${t('fin.toSort')} · ${sortList.length}`} footer={t('fin.toSortHint')} className="money-entries fin-sort">
            {sortShown.map((e) => {
              const a = e.account_id ? accountById.get(e.account_id) : undefined;
              const spend = e.kind === 'spend';
              return (
                <ListRow
                  key={e.id}
                  onClick={() => setEditEntry(e)}
                  leading={
                    <span className={spend ? 'money-kind is-spend' : 'money-kind is-income'} aria-hidden="true">
                      <Icon name={spend ? 'arrowUp' : 'arrowDown'} size={15} weight={2.3} />
                    </span>
                  }
                  title={e.payee || e.note || (spend ? t('money.spend') : t('money.income'))}
                  subtitle={[a ? cardLabel(a, multi(a)) : null, shortDay(entryAt(e).slice(0, 10))].filter(Boolean).join(' · ')}
                  trailing={
                    <span className="money-amount">
                      <span className={spend ? 'money-amount-main tnum' : 'money-amount-main is-income tnum'}>{money(e)}</span>
                      <Tag tone="warning">{t('fin.uncategorised')}</Tag>
                    </span>
                  }
                  chevron
                />
              );
            })}
            {!showAllSort && sortList.length > SORT_SHOWN && (
              <ListRow center title={t('fin.showAll', { n: sortList.length })} onClick={() => setShowAllSort(true)} />
            )}
          </ListGroup>
        )}

        <Card className="fin-where">
          <div className="money-summary-head">
            <span className="money-summary-title">{t('fin.whereTitle')}</span>
            <span className="fin-month">{monthLabel(month)}</span>
          </div>
          {spending.rows.length === 0 ? (
            <p className="fin-muted">{t('fin.whereEmpty')}</p>
          ) : (
            <>
              <div className="fin-where-head">
                <span className="fin-where-total tnum">{formatMoney(spending.total, 'UZS', lang)}</span>
                <span className="fin-where-sub">{t('fin.spentIn', { month: monthLabel(month) })}</span>
                <span className={`fin-delta ${tone === 'up' ? 'is-up' : tone === 'down' ? 'is-down' : ''}`}>
                  {pct === null
                    ? t('fin.noLast', { month: prevName })
                    : t('fin.vsLast', { pct: `${pct > 0 ? '+' : ''}${pct}%`, day: throughDay, month: prevName })}
                </span>
                {spending.previousFullTotal > 0 && (
                  <span className="fin-delta fin-full tnum">{t('fin.lastFull', { month: prevName, amount: formatMoney(spending.previousFullTotal, 'UZS', lang, { compact: true }) })}</span>
                )}
              </div>
              <ul className="fin-cats">
                {catsShown.map((r) => {
                  const d = changePct(r.amount, r.previous);
                  return (
                    <li key={r.category ?? '∅'} className="fin-cat">
                      <div className="fin-cat-line">
                        <span className={r.category ? 'fin-cat-name' : 'fin-cat-name is-none'}>{r.category ?? t('fin.uncategorised')}</span>
                        <span className="fin-cat-amount tnum">{formatMoney(r.amount, 'UZS', lang, { compact: true })}</span>
                      </div>
                      <div className="fin-bar" aria-hidden="true">
                        <span className={r.category ? 'fin-bar-fill' : 'fin-bar-fill is-none'} style={{ width: `${Math.round((r.amount / maxCat) * 100)}%` }} />
                      </div>
                      {r.previous > 0 && (
                        <div className="fin-cat-meta tnum">{`${t('fin.catPrev', { day: throughDay, month: prevName, amount: formatMoney(r.previous, 'UZS', lang, { compact: true }) })}${d === null ? '' : ` (${d > 0 ? '+' : ''}${d}%)`}`}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!showAllCats && spending.rows.length > CATS_SHOWN && (
                <button type="button" className="fin-more" onClick={() => setShowAllCats(true)}>
                  {t('fin.showAllCats', { n: spending.rows.length })}
                </button>
              )}
            </>
          )}
        </Card>

        <div className="fin-filters">
          <Select label={t('fin.filterCard')} value={card} onChange={(e) => setCard(e.target.value)}>
            <option value="all">{t('fin.allCards')}</option>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.name}
                {g.last4 ? ` ·${g.last4}` : ''}
              </option>
            ))}
          </Select>
          <SegmentedControl<OpFilter>
            label={t('fin.ops')}
            value={type}
            size="sm"
            options={[
              { value: 'all', label: t('fin.fAll') },
              { value: 'spend', label: t('fin.fSpend') },
              { value: 'income', label: t('fin.fIncome') },
              { value: 'transfer', label: t('fin.fTransfer') },
            ]}
            onChange={(v) => {
              setType(v);
              setShowAllOps(false);
            }}
          />
        </div>
        {ops.length === 0 ? (
          <p className="fin-muted fin-noops">{t('fin.noOps')}</p>
        ) : (
          <ListGroup header={t('fin.ops')} className="money-entries fin-ops">
            {opsShown.map(opRow)}
            {!showAllOps && ops.length > OPS_SHOWN && <ListRow center title={t('fin.showAll', { n: ops.length })} onClick={() => setShowAllOps(true)} />}
          </ListGroup>
        )}
      </div>
      <EntrySheet entry={editEntry} accounts={data.accounts} categories={categories} onClose={() => setEditEntry(null)} onSaved={saved} />
      <TransferSheet transfer={editTransfer} accounts={data.accounts} onClose={() => setEditTransfer(null)} onSaved={saved} />
      <BalanceSheet accounts={editBalance} balances={data.balances} now={now} onClose={() => setEditBalance(null)} onSaved={saved} />
      <AddAccountSheet open={addOpen} onClose={() => setAddOpen(false)} onSaved={saved} />
      <SortSheet
        line={editSort}
        accounts={data.accounts}
        candidates={editSort ? exchangeCandidates(editSort, data.sort, data.accounts) : []}
        onClose={() => setEditSort(null)}
        onSaved={saved}
      />
    </div>
  );
}
