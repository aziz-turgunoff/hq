// The three small write sheets of "My money": a category for an entry (remembered per shop), an entry
// that is really a transfer between own accounts (and a transfer that is really spending or income),
// and a balance typed by hand. Each one rejects on failure and keeps what was typed.
import { useEffect, useMemo, useState } from 'react';
import type { AccountKind, Currency, MoneyAccount, MoneyBalance, MoneyEntry, MoneySortLine, MoneyTransfer, Uuid } from '../../../shared/types';
import { getLang, t } from '../i18n';
import { FinanceWriteError, createAccount, entryToTransfer, setEntryCategory, setHandBalance, sortAsEntry, sortAsExchange, transferToEntry } from '../lib/financeData';
import { lastBankConfirmed } from '../lib/finance';
import { categoryChoices, missingCurrencies, newAccountFields, siblingFields, starterLabelKey, whenText } from '../lib/financeUi';
// My money shows tiyin; the Projects screen keeps whole so'm (formatMoney)
import { formatMoneyExact as formatMoney } from '../lib/money';
import { parseAmount } from '../lib/today';
import { Button, ListGroup, ListRow, SegmentedControl, Select, Sheet, TextField } from '../ui';

const label = (a: MoneyAccount) => [a.name, a.last4 ? `·${a.last4}` : null, a.currency].filter(Boolean).join(' ');

/** A calm sentence for a failed write; a half-made account is always named. */
function writeErrorText(e: unknown): string {
  if (e instanceof FinanceWriteError) {
    if (e.code === 'duplicate') return t('fin.dupAccount');
    if (e.code === 'balance_failed') return e.cleaned ? t('fin.balanceFailedClean') : t('fin.balanceFailedLeft');
  }
  return t('fin.saveFailed');
}

const catLabel = (value: string) => {
  const k = starterLabelKey(value);
  return k ? t(k) : value;
};

function useBusy() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, done: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      done();
    } catch (e) {
      setError(writeErrorText(e));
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

  // his own used categories first, then every starter one: all of them, wrapped, never cut
  const chips = useMemo(() => categoryChoices(categories), [categories]);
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
              <div className="fin-chips" role="group" aria-label={t('fin.category')}>
                {chips.map((c) => (
                  <button key={c} type="button" className={c.toLowerCase() === category.trim().toLowerCase() ? 'fin-chip is-on' : 'fin-chip'} onClick={() => setCategory(c)}>
                    {catLabel(c)}
                  </button>
                ))}
              </div>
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
  balances: readonly MoneyBalance[];
  now: Date;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { accounts, balances, onClose, onSaved } = p;
  const { busy, error, run, clear } = useBusy();
  const [value, setValue] = useState('');
  const [pick, setPick] = useState<Uuid | null>(null);
  const [adding, setAdding] = useState(false);
  const first = accounts?.[0]?.id ?? null;
  useEffect(() => {
    setValue('');
    setPick(null);
    setAdding(false);
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);
  const account = accounts?.find((a) => a.id === pick) ?? accounts?.[0] ?? null;
  // a card can get an account in every tracked currency it has none in (the bank may mail only about one of them)
  const addable: Currency | null = accounts && account && account.kind === 'card' ? (missingCurrencies(accounts)[0] ?? null) : null;
  const n = value.trim() === '' ? null : parseAmount(value);
  const bad = value.trim() !== '' && (n === null || Number.isNaN(n));
  const save = () => {
    if (!account || n === null || Number.isNaN(n)) return;
    if (adding && addable) {
      void run(
        () => createAccount(siblingFields(account, addable), n, new Date()),
        () => onSaved(t('fin.savedAccount')),
      );
      return;
    }
    void run(
      () => setHandBalance(account.id, n, new Date()),
      () => onSaved(t('fin.savedBalance')),
    );
  };
  return (
    <Sheet
      open={!!account}
      onClose={onClose}
      title={account ? (adding && addable ? t('fin.addCurrencyTitle', { card: account.name, currency: addable }) : t('fin.balanceTitle', { card: label(account) })) : ''}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={busy} disabled={n === null || Number.isNaN(n)} onClick={save}>
          {adding ? t('fin.addCurrencySave', { currency: addable ?? '' }) : t('fin.saveBalance')}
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
          {account.tracking === 'auto' && (
            <p className="fin-confirmed">
              {(() => {
                const c = lastBankConfirmed(account.id, balances);
                return c ? t('fin.confirmedAt', { when: whenText(c, getLang()) }) : t('fin.neverConfirmed');
              })()}
            </p>
          )}
          <TextField
            label={t('fin.balanceNow', { currency: adding && addable ? addable : account.currency })}
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            error={bad ? t('fin.amountBad') : undefined}
            hint={adding ? t('fin.addCurrencyHint', { card: account.name }) : t('fin.balanceHint')}
            autoFocus
          />
          {addable && (
            <button
              type="button"
              className="fin-more"
              onClick={() => {
                setAdding(!adding);
                setValue('');
                clear();
              }}
            >
              {adding ? t('fin.backToBalance') : addable === 'USD' ? t('fin.addDollars') : t('fin.addSom')}
            </button>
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

/** One "to sort" line: the bank balance changed and no payment explains it. Never spending until he says so. */
export function SortSheet(p: {
  line: MoneySortLine | null;
  accounts: readonly MoneyAccount[];
  candidates: readonly MoneySortLine[];
  categories: readonly string[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { line, accounts, candidates, onClose, onSaved } = p;
  const { busy, error, run, clear } = useBusy();
  const lang = getLang();
  useEffect(() => {
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line?.account_id, line?.to_as_of]);
  const account = line ? accounts.find((a) => a.id === line.account_id) : undefined;
  const kind: 'income' | 'spend' = line && line.diff > 0 ? 'income' : 'spend';
  const cardOf = (id: Uuid) => accounts.find((a) => a.id === id);
  return (
    <Sheet open={line !== null} onClose={onClose} title={t('fin.unexplained')} closeLabel={t('common.close')}>
      {line && (
        <div className="fin-sheet">
          <p className="fin-explain">
            {t('fin.sortExplain', {
              amount: formatMoney(line.diff, line.currency, lang, { sign: line.diff < 0 ? '-' : '+' }),
              card: account?.name ?? '',
              from: whenText(line.from_as_of, lang),
              to: whenText(line.to_as_of, lang),
            })}
          </p>
          <ListGroup>
            <ListRow
              title={kind === 'income' ? t('fin.sortIncome') : t('fin.sortSpend')}
              onClick={busy ? undefined : () => void run(() => sortAsEntry(line, kind, null), () => onSaved(t('fin.savedSort')))}
            />
            {candidates.map((c) => {
              const other = cardOf(c.account_id);
              return (
                <ListRow
                  key={`${c.account_id}|${c.to_as_of}`}
                  title={t('fin.sortExchange', { currency: c.currency })}
                  subtitle={`${other?.name ?? ''} · ${formatMoney(c.diff, c.currency, lang, { sign: c.diff < 0 ? '-' : '+' })}`}
                  onClick={busy ? undefined : () => void run(() => sortAsExchange(line, c), () => onSaved(t('fin.savedSort')))}
                />
              );
            })}
          </ListGroup>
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

/** A new card, cash or savings: name, kind, currency, optional last four digits and a typed balance. */
export function AddAccountSheet(p: { open: boolean; onClose: () => void; onSaved: (message: string) => void }) {
  const { open, onClose, onSaved } = p;
  const { busy, error, run, clear } = useBusy();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AccountKind>('card');
  const [currency, setCurrency] = useState<Currency>('UZS');
  const [last4, setLast4] = useState('');
  const [value, setValue] = useState('');
  useEffect(() => {
    if (!open) return;
    setName('');
    setKind('card');
    setCurrency('UZS');
    setLast4('');
    setValue('');
    clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const parsed = newAccountFields({ name, kind, currency, last4: kind === 'card' ? last4 : '' });
  const n = value.trim() === '' ? null : parseAmount(value);
  const balanceBad = value.trim() !== '' && (n === null || Number.isNaN(n));
  const save = () => {
    if (!parsed.ok || balanceBad) return;
    void run(
      () => createAccount(parsed.fields, n === null || Number.isNaN(n) ? null : n, new Date()),
      () => onSaved(t('fin.savedAccount')),
    );
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('fin.addAccount')}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={busy} disabled={!parsed.ok || balanceBad} onClick={save}>
          {t('fin.addAccountSave')}
        </Button>
      }
    >
      <div className="fin-sheet">
        <TextField label={t('fin.accountName')} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
        <SegmentedControl<AccountKind>
          label={t('fin.accountKind')}
          value={kind}
          size="sm"
          options={[
            { value: 'card', label: t('fin.kindCard') },
            { value: 'cash', label: t('fin.kindCash') },
            { value: 'savings', label: t('fin.kindSavings') },
          ]}
          onChange={setKind}
        />
        <SegmentedControl<Currency>
          label={t('fin.currency')}
          value={currency}
          size="sm"
          options={[
            { value: 'UZS', label: 'UZS' },
            { value: 'USD', label: 'USD' },
          ]}
          onChange={setCurrency}
        />
        {kind === 'card' && (
          <TextField
            label={t('fin.last4')}
            inputMode="numeric"
            maxLength={4}
            value={last4}
            onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))}
            error={last4 !== '' && last4.length !== 4 ? t('fin.last4Bad') : undefined}
            hint={t('fin.last4Hint')}
          />
        )}
        <TextField
          label={t('fin.balanceNow', { currency })}
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          error={balanceBad ? t('fin.amountBad') : undefined}
          hint={t('fin.balanceOptional')}
        />
        {error && (
          <p className="fin-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
