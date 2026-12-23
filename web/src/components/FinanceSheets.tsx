// The three small write sheets of "My money": a category for an entry (remembered per shop), an entry
// that is really a transfer between own accounts (and a transfer that is really spending or income),
// and a balance typed by hand. Each one rejects on failure and keeps what was typed.
import { useEffect, useMemo, useState } from 'react';
import type { MoneyAccount, MoneyEntry, MoneyTransfer, Uuid } from '../../../shared/types';
import { getLang, t } from '../i18n';
import { entryToTransfer, setEntryCategory, setHandBalance, transferToEntry } from '../lib/financeData';
import { formatMoney } from '../lib/money';
import { parseAmount } from '../lib/today';
import { Button, ListGroup, ListRow, SegmentedControl, Select, Sheet, TextField } from '../ui';

const label = (a: MoneyAccount) => [a.name, a.last4 ? `·${a.last4}` : null, a.currency].filter(Boolean).join(' ');

function useBusy() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>, done: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      done();
    } catch {
      setError(t('fin.saveFailed'));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

type Mode = 'category' | 'transfer';

export function EntrySheet(p: {
  entry: MoneyEntry | null;
  accounts: readonly MoneyAccount[];
  categories: readonly string[];
  onClose: () => void;
  /** after a successful write: the screen reloads */
  onSaved: (message: string) => void;
}) {
  const { entry, accounts, categories, onClose, onSaved } = p;
  const lang = getLang();
  const { busy, error, run, clear } = useBusy();
  const [mode, setMode] = useState<Mode>('category');
  const [category, setCategory] = useState('');
  const [other, setOther] = useState('');
  const [otherAmount, setOtherAmount] = useState('');
  useEffect(() => {
    setMode('category');
    setCategory(entry?.category ?? '');
    setOther('');
    setOtherAmount('');
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.id]);

  const own = entry?.account_id ? accounts.find((a) => a.id === entry.account_id) : undefined;
  const choices = useMemo(() => accounts.filter((a) => a.id !== entry?.account_id && !a.archived_at), [accounts, entry?.account_id]);
  const target = choices.find((a) => a.id === other);
  const crossCurrency = !!entry && !!target && target.currency !== entry.currency;
  const amountNum = otherAmount.trim() === '' ? null : parseAmount(otherAmount);
  const amountBad = crossCurrency && (amountNum === null || Number.isNaN(amountNum) || amountNum <= 0);
  const canSaveCategory = category.trim().length > 0;
  const canSaveTransfer = !!target && !amountBad;
  const spend = entry?.kind === 'spend';

  const save = () => {
    if (!entry) return;
    if (mode === 'category') {
      void run(
        async () => void (await setEntryCategory(entry.id, category.trim())),
        () => onSaved(t('fin.savedCategory')),
      );
    } else if (target) {
      void run(
        () => entryToTransfer(entry.id, target.id, crossCurrency ? (amountNum as number) : null),
        () => onSaved(t('fin.savedTransfer')),
      );
    }
  };

  return (
    <Sheet
      open={!!entry}
      onClose={onClose}
      title={entry ? entry.payee || entry.note || (spend ? t('money.spend') : t('money.income')) : ''}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={busy} disabled={mode === 'category' ? !canSaveCategory : !canSaveTransfer} onClick={save}>
          {mode === 'category' ? t('fin.saveCategory') : t('fin.makeTransfer')}
        </Button>
      }
    >
      {entry && (
        <div className="fin-sheet">
          <p className="fin-sheet-amount tnum">
            {formatMoney(entry.amount, entry.currency, lang, { sign: spend ? '-' : '+' })}
            {own ? <span className="fin-sheet-card"> · {label(own)}</span> : null}
          </p>
          <SegmentedControl<Mode>
            label={t('fin.sheetMode')}
            value={mode}
            size="sm"
            options={[
              { value: 'category', label: t('fin.modeCategory') },
              { value: 'transfer', label: t('fin.modeTransfer') },
            ]}
            onChange={(m) => {
              setMode(m);
              clear();
            }}
          />
          {mode === 'category' ? (
            <>
              <TextField
                label={t('fin.category')}
                value={category}
                maxLength={60}
                list="fin-categories"
                onChange={(e) => setCategory(e.target.value)}
                hint={entry.payee ? t('fin.categoryHint', { shop: entry.payee }) : undefined}
                autoFocus
              />
              <datalist id="fin-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {categories.length > 0 && (
                <div className="fin-chips" role="group" aria-label={t('fin.category')}>
                  {categories.slice(0, 8).map((c) => (
                    <button key={c} type="button" className={c === category ? 'fin-chip is-on' : 'fin-chip'} onClick={() => setCategory(c)}>
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : choices.length === 0 ? (
            <p className="fin-muted">{t('fin.noOtherAccount')}</p>
          ) : (
            <>
              <Select label={spend ? t('fin.sentTo') : t('fin.cameFrom')} value={other} onChange={(e) => setOther(e.target.value)}>
                <option value="">{t('fin.pickAccount')}</option>
                {choices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {label(a)}
                  </option>
                ))}
              </Select>
              {crossCurrency && target && (
                <TextField
                  label={t('fin.otherAmount', { currency: target.currency })}
                  inputMode="decimal"
                  value={otherAmount}
                  onChange={(e) => setOtherAmount(e.target.value)}
                  error={otherAmount !== '' && amountBad ? t('fin.amountBad') : undefined}
                  hint={t('fin.otherAmountHint')}
                />
              )}
              <p className="fin-muted">{t('fin.transferHint')}</p>
            </>
          )}
          {error && (
            <p className="fin-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}

export function TransferSheet(p: {
  transfer: MoneyTransfer | null;
  accounts: readonly MoneyAccount[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { transfer, accounts, onClose, onSaved } = p;
  const lang = getLang();
  const { busy, error, run, clear } = useBusy();
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  useEffect(() => clear(), [transfer?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!transfer) return <Sheet open={false} onClose={onClose} closeLabel={t('common.close')}>{null}</Sheet>;

  const sides = (['from', 'to'] as const).flatMap((side) => {
    const id = side === 'from' ? transfer.from_account_id : transfer.to_account_id;
    const amount = side === 'from' ? transfer.from_amount : transfer.to_amount;
    const a = id ? byId.get(id) : undefined;
    return a && amount !== null ? [{ side, a, amount }] : [];
  });
  const back = (side: 'from' | 'to') =>
    void run(
      () => transferToEntry(transfer.id, side, null, null),
      () => onSaved(t('fin.savedBack')),
    );

  return (
    <Sheet open onClose={onClose} title={transfer.note || t('fin.transfer')} closeLabel={t('common.close')}>
      <div className="fin-sheet">
        <p className="fin-muted">{t('fin.backHint')}</p>
        <ListGroup>
          {sides.map(({ side, a, amount }) => (
            <ListRow
              key={side}
              title={side === 'from' ? t('fin.backSpend', { card: label(a) }) : t('fin.backIncome', { card: label(a) })}
              subtitle={formatMoney(amount, a.currency, lang)}
              onClick={busy ? undefined : () => back(side)}
              chevron
            />
          ))}
        </ListGroup>
        {sides.length === 0 && <p className="fin-muted">{t('fin.backNone')}</p>}
        {busy && <p className="fin-muted">…</p>}
        {error && (
          <p className="fin-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** `accounts` = the rows of one card (one per currency); null = closed. */
export function BalanceSheet(p: {
  accounts: readonly MoneyAccount[] | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { accounts, onClose, onSaved } = p;
  const { busy, error, run, clear } = useBusy();
  const [value, setValue] = useState('');
  const [pick, setPick] = useState<Uuid | null>(null);
  const first = accounts?.[0]?.id ?? null;
  useEffect(() => {
    setValue('');
    setPick(null);
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);
  const account = accounts?.find((a) => a.id === pick) ?? accounts?.[0] ?? null;
  const n = value.trim() === '' ? null : parseAmount(value);
  const bad = value.trim() !== '' && (n === null || Number.isNaN(n));
  const save = () => {
    if (!account || n === null || Number.isNaN(n)) return;
    void run(
      () => setHandBalance(account.id, n, new Date()),
      () => onSaved(t('fin.savedBalance')),
    );
  };
  return (
    <Sheet
      open={!!account}
      onClose={onClose}
      title={account ? t('fin.balanceTitle', { card: label(account) }) : ''}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={busy} disabled={n === null || Number.isNaN(n)} onClick={save}>
          {t('fin.saveBalance')}
        </Button>
      }
    >
      {account && (
        <div className="fin-sheet">
          {accounts && accounts.length > 1 && (
            <SegmentedControl<Uuid>
              label={t('fin.currency')}
              value={account.id}
              size="sm"
              options={accounts.map((a) => ({ value: a.id, label: a.currency }))}
              onChange={(v) => {
                setPick(v);
                setValue('');
                clear();
              }}
            />
          )}
          <TextField
            label={t('fin.balanceNow', { currency: account.currency })}
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            error={bad ? t('fin.amountBad') : undefined}
            hint={t('fin.balanceHint')}
            autoFocus
          />
          {error && (
            <p className="fin-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}

export type { Uuid };
