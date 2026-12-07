// The month goal as a slim line above the Today board (spec §5.1), owner only, edited in place.
// Same fields and save rules as v1: text required, optional amount (parseAmount), UZS or USD, and
// an unchanged save sends nothing (saveGoal returns the existing row).
import { useState } from 'react';
import type { Currency, Goal } from '../../../../shared/types';
import { getLang, t } from '../../i18n';
import { saveGoal, type GoalFields } from '../../lib/data';
import { haptic } from '../../lib/telegram';
import { parseAmount } from '../../lib/today';
import { Button, Card, Icon, SegmentedControl, TextField } from '../../ui';

const CURRENCIES: { value: Currency; label: string }[] = [
  { value: 'UZS', label: 'UZS' },
  { value: 'USD', label: 'USD' },
];

/** "December" for a YYYY-MM-01 key, in the UI language. */
function monthName(month: string): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}T12:00:00Z`));
}

function money(amount: number, currency: Currency | null): string {
  const n = new Intl.NumberFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 2 }).format(amount);
  return currency ? `${n} ${currency}` : n;
}

export function GoalLine({
  month,
  goal,
  mutate,
  onSaved,
}: {
  month: string;
  goal: Goal | null;
  /** Holds loads while the write runs and discards any load already in flight. */
  mutate: <T>(fn: () => Promise<T>) => Promise<T>;
  onSaved: (g: Goal) => void;
}) {
  const [editing, setEditing] = useState(false);
  const label = monthName(month);
  const [text, setText] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<Currency>('UZS');
  const [textError, setTextError] = useState(false);
  const [amountError, setAmountError] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);

  function start() {
    setText(goal?.text ?? '');
    setAmount(goal?.amount != null ? String(goal.amount) : '');
    setCurrency(goal?.currency ?? 'UZS');
    setTextError(false);
    setAmountError(false);
    setError(false);
    setEditing(true);
  }

  async function save() {
    const trimmed = text.trim();
    const amt = parseAmount(amount);
    setTextError(!trimmed);
    setAmountError(Number.isNaN(amt));
    if (!trimmed || Number.isNaN(amt)) return;
    const fields: GoalFields = { text: trimmed, amount: amt, currency: amt === null ? null : currency };
    setSaving(true);
    setError(false);
    try {
      const saved = await mutate(() => saveGoal(month, fields, goal));
      if (saved !== goal) {
        haptic('success');
        onSaved(saved);
      }
      setEditing(false);
    } catch {
      haptic('error');
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <section className="plan-goal is-editing" aria-label={t('today.goal', { month: label })}>
        <Card className="plan-goal-form">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <TextField
              label={t('today.goalText')}
              value={text}
              onChange={(e) => setText(e.target.value)}
              error={textError ? t('today.goalTextRequired') : undefined}
              autoFocus
            />
            <TextField
              label={t('today.goalAmount')}
              value={amount}
              inputMode="decimal"
              onChange={(e) => setAmount(e.target.value)}
              error={amountError ? t('today.goalAmountInvalid') : undefined}
            />
            <div className="field">
              <span className="field-label">{t('today.goalCurrency')}</span>
              <SegmentedControl label={t('today.goalCurrency')} value={currency} options={CURRENCIES} onChange={setCurrency} />
            </div>
            {error && (
              <p className="field-error" role="alert">
                {t('today.goalFailed')}
              </p>
            )}
            <div className="plan-goal-actions">
              <Button variant="plain" type="button" onClick={() => setEditing(false)} disabled={saving}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" type="submit" loading={saving}>
                {t('task.save')}
              </Button>
            </div>
          </form>
        </Card>
      </section>
    );
  }

  return (
    <section className="plan-goal" aria-label={t('today.goal', { month: label })}>
      <button type="button" className="plan-goal-line" onClick={start} title={goal ? t('today.goalEdit') : undefined}>
        <Icon name="flag" size={16} weight={2} />
        {goal ? (
          <>
            <span className="plan-goal-month">{t('today.goal', { month: label })}</span>
            <span className="plan-goal-text">{goal.text}</span>
            {goal.amount != null && <span className="plan-goal-amount tnum">{money(goal.amount, goal.currency)}</span>}
          </>
        ) : (
          <span className="plan-goal-empty">{t('today.goalEmpty', { month: label })}</span>
        )}
        <Icon name="chevronRight" size={14} />
      </button>
    </section>
  );
}
