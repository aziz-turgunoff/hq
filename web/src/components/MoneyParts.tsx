// Pieces shared by the Money screen and the project money section (Task 10): the UZS/USD toggle,
// the totals card (spent / earned / net, "who put in what", the skipped-N note) and one entry row.
import { toCurrency } from '../../../shared/money';
import type { Currency, MoneyEntry } from '../../../shared/types';
import { getLang, t } from '../i18n';
import { formatMoney, type PersonShare, type Summary } from '../lib/money';
import { firstName, shortDay } from '../lib/taskLabels';
import { Card, Icon, ListRow, SegmentedControl } from '../ui';

const CURRENCIES = [
  { value: 'UZS' as const, label: 'UZS' },
  { value: 'USD' as const, label: 'USD' },
];

export function CurrencyToggle({ value, onChange }: { value: Currency; onChange: (c: Currency) => void }) {
  return <SegmentedControl<Currency> label={t('money.show')} value={value} options={CURRENCIES} onChange={onChange} size="sm" />;
}

/** "Azizbek 4.2M so‘m · Islom 1.8M so‘m": money put in (spent) per payer. */
export function personLine(people: readonly PersonShare[], currency: Currency): string {
  const lang = getLang();
  return people
    .filter((p) => p.spent > 0 || p.earned > 0)
    .map((p) => `${firstName(p.name) || p.name} ${formatMoney(p.spent > 0 ? p.spent : p.earned, currency, lang, { compact: p.spent >= 100_000 })}`)
    .join(' · ');
}

export function SummaryCard({
  summary,
  currency,
  shared,
  title,
  onCurrency,
}: {
  summary: Summary;
  currency: Currency;
  shared: boolean;
  /** What the totals cover ("All projects · December 2026"). */
  title: string;
  onCurrency: (c: Currency) => void;
}) {
  const lang = getLang();
  // So'm totals are long: the unit sits under the number as a caption instead of wrapping.
  const unit = currency === 'UZS' ? (lang === 'ru' ? 'сум' : 'so‘m') : null;
  const stat = (label: string, value: number, cls: string, sign?: '-' | '+') => {
    const full = formatMoney(value, currency, lang, { sign });
    const num = unit && full.endsWith(` ${unit}`) ? full.slice(0, -unit.length - 1) : full;
    return (
      <div className={`money-stat ${cls}`}>
        <span className="money-stat-label">{label}</span>
        <span className="money-stat-value tnum">
          {num}
          {num !== full && <span className="money-stat-unit"> {unit}</span>}
        </span>
      </div>
    );
  };
  const line = shared ? personLine(summary.people, currency) : '';
  return (
    <Card className="money-summary">
      <div className="money-summary-head">
        <span className="money-summary-title">{title}</span>
        <CurrencyToggle value={currency} onChange={onCurrency} />
      </div>
      <div className="money-stats">
        {stat(t('money.spent'), summary.spent, 'is-spent')}
        {stat(t('money.earned'), summary.earned, 'is-earned')}
        {stat(t('money.net'), summary.net, summary.net < 0 ? 'is-net is-negative' : 'is-net', summary.net > 0 ? '+' : undefined)}
      </div>
      {line && (
        <p className="money-people">
          <span className="money-people-label">{t('money.whoPutIn')}</span>
          <span className="money-people-line tnum">{line}</span>
        </p>
      )}
      {summary.skipped > 0 && (
        <p className="money-skipped" role="note">
          <Icon name="info" size={14} weight={2.1} />
          {t('money.skipped', { n: summary.skipped })}
        </p>
      )}
    </Card>
  );
}

/** One entry: kind glyph, category / note, project · date · payer, amount and its conversion. */
export function EntryRow({
  entry,
  currency,
  projectName,
  payerName,
  onOpen,
}: {
  entry: MoneyEntry;
  currency: Currency;
  /** Omitted inside a project page. */
  projectName?: string | null;
  payerName: string | null;
  onOpen?: () => void;
}) {
  const lang = getLang();
  const spend = entry.kind === 'spend';
  const title = entry.category || entry.note || (spend ? t('money.spend') : t('money.income'));
  const payer = payerName ? (spend ? t('money.paidByName', { name: firstName(payerName) }) : t('money.receivedByName', { name: firstName(payerName) })) : null;
  const converted = entry.currency === currency ? null : toCurrency(entry, currency);
  const meta = [projectName, shortDay(entry.entry_date), payer].filter(Boolean).join(' · ');
  return (
    <ListRow
      leading={
        <span className={spend ? 'money-kind is-spend' : 'money-kind is-income'} aria-hidden="true">
          <Icon name={spend ? 'arrowUp' : 'arrowDown'} size={15} weight={2.3} />
        </span>
      }
      title={title}
      subtitle={meta}
      trailing={
        <span className="money-amount">
          <span className={spend ? 'money-amount-main tnum' : 'money-amount-main is-income tnum'}>
            {formatMoney(entry.amount, entry.currency, lang, { sign: spend ? '-' : '+' })}
          </span>
          {entry.currency !== currency && (
            <span className={converted === null ? 'money-amount-sub is-missing' : 'money-amount-sub tnum'}>
              {converted === null ? t('money.noRate') : `≈ ${formatMoney(converted, currency, lang)}`}
            </span>
          )}
        </span>
      }
      onClick={onOpen}
    />
  );
}
