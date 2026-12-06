// Money quick add / edit (spec §5.1): amount, currency UZS or USD, spend or income, project or
// personal, paid by (defaults to the person entering it), category, date, note. The CBU rate is
// fetched on save by the data layer (upsertMoney) and shown here once known.
import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import type { Currency, MoneyEntry, MoneyKind, Uuid } from '../../../shared/types';
import { getLang, t } from '../i18n';
import { DataError, type BoardProject } from '../lib/data';
import { blankMoneyForm, formOfEntry, payerOptions, readMoneyForm, type MoneyFields, type MoneyFormErrors, type MoneyFormValues } from '../lib/money';
import { shortDay } from '../lib/taskLabels';
import { Button, ListGroup, ListRow, SegmentedControl, Select, Sheet, TextArea, TextField } from '../ui';

const NONE = '';

export interface MoneySheetProps {
  open: boolean;
  /** null = a new entry. */
  entry: MoneyEntry | null;
  /** Preselected for a new entry. */
  defaults: { project_id: Uuid | null; currency: Currency };
  /** Projects the caller may put money on (owner: all; co-founder: the ones they co-found). */
  projects: readonly BoardProject[];
  /** Owner only: personal money (no project). */
  canPersonal: boolean;
  meId: Uuid;
  names: ReadonlyMap<string, string>;
  /** Known entries: earlier payers of a project are offered as "paid by". */
  entries: readonly MoneyEntry[];
  /** Suggestions for the category field. */
  categories: readonly string[];
  today: string;
  onClose: () => void;
  /** Rejects on failure; the sheet keeps the form and shows the error. */
  onSave: (fields: MoneyFields, existing: MoneyEntry | null) => Promise<void>;
  onDelete?: () => void;
}

export function MoneySheet(p: MoneySheetProps) {
  const { open, entry, defaults, projects, canPersonal, meId, names, entries, categories, today, onClose, onSave, onDelete } = p;
  const fresh = (): MoneyFormValues =>
    entry ? formOfEntry(entry) : blankMoneyForm({ project_id: defaults.project_id, paid_by: meId, today, currency: defaults.currency });
  const [draft, setDraft] = useState<MoneyFormValues>(fresh);
  const [errors, setErrors] = useState<MoneyFormErrors>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    setDraft(fresh());
    setErrors({});
    setSaving(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.id]);

  const isNew = entry === null;
  const project = draft.project_id ? (projects.find((x) => x.id === draft.project_id) ?? null) : null;
  const payers = useMemo(() => {
    const ids = payerOptions({
      meId,
      project: project ?? (draft.project_id ? { created_by: null, members: [] } : null),
      entries: entries.filter((e) => e.project_id === draft.project_id && draft.project_id !== null),
    });
    if (draft.paid_by && !ids.includes(draft.paid_by)) ids.push(draft.paid_by);
    return ids;
  }, [meId, project, draft.project_id, draft.paid_by, entries]);

  const set = <K extends keyof MoneyFormValues>(k: K, v: MoneyFormValues[K]) => {
    setDraft((d) => {
      const next = { ...d, [k]: v };
      // Moving to a project where the payer is not an option: back to me.
      if (k === 'project_id') {
        const proj = v ? projects.find((x) => x.id === v) : null;
        const opts = payerOptions({ meId, project: proj ?? (v ? { created_by: null, members: [] } : null), entries: entries.filter((e) => e.project_id === v && v !== null) });
        if (!next.paid_by || !opts.includes(next.paid_by)) next.paid_by = meId;
      }
      return next;
    });
    if (k === 'amount') setErrors((e) => ({ ...e, amount: undefined }));
    if (k === 'entry_date') setErrors((e) => ({ ...e, date: undefined }));
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    const { fields, errors: errs } = readMoneyForm(draft);
    setErrors(errs);
    if (!fields) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(fields, entry);
    } catch (err) {
      setError(err instanceof DataError && err.code === 'not_found' ? t('money.gone') : t('money.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const nameOf = (id: Uuid) => (id === meId ? `${names.get(id) ?? ''} (${t('people.you')})`.trim() : (names.get(id) ?? '?'));
  const rateText =
    entry && entry.usd_rate !== null
      ? t('money.rateValue', {
          rate: new Intl.NumberFormat(getLang() === 'ru' ? 'ru-RU' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(entry.usd_rate),
          date: shortDay(entry.entry_date),
        })
      : t('money.ratePending');

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={isNew ? t('money.new') : t('money.edit')}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={saving} onClick={() => void submit()}>
          {isNew ? t('money.create') : t('money.save')}
        </Button>
      }
    >
      <form className="money-form" onSubmit={submit} noValidate>
        <SegmentedControl<MoneyKind>
          label={t('money.kind')}
          value={draft.kind}
          block
          options={[
            { value: 'spend', label: t('money.spend') },
            { value: 'income', label: t('money.income') },
          ]}
          onChange={(v) => set('kind', v)}
        />
        <div className="money-amount-row">
          <TextField
            label={t('money.amount')}
            value={draft.amount}
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            placeholder="0"
            className="money-amount-input tnum"
            onChange={(e) => set('amount', e.target.value)}
            error={errors.amount === 'required' ? t('money.amountRequired') : errors.amount === 'invalid' ? t('money.amountInvalid') : undefined}
            {...(isNew ? { 'data-autofocus': true } : {})}
          />
          <div className="field money-currency">
            <span className="field-label">{t('money.currency')}</span>
            <SegmentedControl<Currency>
              label={t('money.currency')}
              value={draft.currency}
              options={[
                { value: 'UZS', label: 'UZS' },
                { value: 'USD', label: 'USD' },
              ]}
              onChange={(v) => set('currency', v)}
            />
          </div>
        </div>
        <Select label={t('money.project')} value={draft.project_id ?? NONE} onChange={(e) => set('project_id', e.target.value || null)}>
          {(canPersonal || draft.project_id === null) && <option value={NONE}>{t('money.personal')}</option>}
          {draft.project_id && !project && <option value={draft.project_id}>{t('money.project')}</option>}
          {projects.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </Select>
        {payers.length > 1 ? (
          <Select label={draft.kind === 'spend' ? t('money.paidBy') : t('money.receivedBy')} value={draft.paid_by ?? meId} onChange={(e) => set('paid_by', e.target.value)}>
            {payers.map((id) => (
              <option key={id} value={id}>
                {nameOf(id)}
              </option>
            ))}
          </Select>
        ) : null}
        <TextField
          label={t('money.category')}
          value={draft.category}
          placeholder={t('money.categoryPlaceholder')}
          list={listId}
          autoComplete="off"
          maxLength={60}
          onChange={(e) => set('category', e.target.value)}
        />
        <datalist id={listId}>
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <TextField
          label={t('money.date')}
          type="date"
          value={draft.entry_date}
          onChange={(e) => set('entry_date', e.target.value)}
          error={errors.date ? t('money.dateInvalid') : undefined}
        />
        <TextArea label={t('money.note')} value={draft.note} rows={2} onChange={(e) => set('note', e.target.value)} />
        {!isNew && (
          <ListGroup>
            <ListRow title={t('money.rate')} detail={rateText} />
          </ListGroup>
        )}
        {error && (
          <p className="project-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>
      {!isNew && onDelete && (
        <Button variant="destructive" block icon="trash" className="project-delete" onClick={onDelete}>
          {t('money.delete')}
        </Button>
      )}
    </Sheet>
  );
}
