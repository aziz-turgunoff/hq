// Add / edit a person (owner only, spec §5.1 People): name, Telegram @username (stored lowercase
// without "@"), language, may create projects, access on/off, and their open tasks.
import { useEffect, useState, type FormEvent } from 'react';
import type { Language, Person, Task } from '../../../shared/types';
import { t } from '../i18n';
import { DataError, listTasks } from '../lib/data';
import { readPersonForm, type PersonFields, type PersonFormValues } from '../lib/people';
import { navigate } from '../lib/router';
import { shortDay } from '../lib/taskLabels';
import { Button, ListGroup, ListRow, SegmentedControl, Sheet, Skeleton, TextField } from '../ui';
import { ToggleRow } from './TaskSheet';

export interface PersonSheetProps {
  open: boolean;
  /** null = a new person. */
  person: Person | null;
  meId: string;
  projectName: (id: string | null) => string;
  onClose: () => void;
  /** Rejects on failure (DataError 23505 = username taken); the sheet keeps the form. */
  onSave: (fields: PersonFields, existing: Person | null) => Promise<void>;
  onActive: (person: Person, active: boolean) => void;
}

const formOf = (p: Person | null): PersonFormValues => ({
  name: p?.name ?? '',
  telegram_username: p?.telegram_username ?? '',
  language: p?.language ?? 'ru',
  can_create_projects: p?.can_create_projects ?? false,
});

export function PersonSheet({ open, person, meId, projectName, onClose, onSave, onActive }: PersonSheetProps) {
  const [draft, setDraft] = useState<PersonFormValues>(() => formOf(person));
  const [errors, setErrors] = useState<{ name?: string; username?: string }>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[] | 'error' | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(formOf(person));
    setErrors({});
    setSaving(false);
    setError(null);
    setTasks(null);
    if (!person) return;
    let alive = true;
    listTasks({ assignee: person.id, open: true, limit: 200 })
      .then((ts) => alive && setTasks(ts))
      .catch(() => alive && setTasks('error'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, person?.id]);

  const isNew = person === null;
  const isMe = person?.id === meId;
  const set = <K extends keyof PersonFormValues>(k: K, v: PersonFormValues[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    if (k === 'name') setErrors((e) => ({ ...e, name: undefined }));
    if (k === 'telegram_username') setErrors((e) => ({ ...e, username: undefined }));
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    const { fields, errors: errs } = readPersonForm(draft);
    setErrors({
      name: errs.name ? t('people.nameRequired') : undefined,
      username: errs.username === 'required' ? t('people.usernameRequired') : errs.username === 'invalid' ? t('people.usernameInvalid') : undefined,
    });
    if (!fields) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(fields, person);
    } catch (err) {
      if (err instanceof DataError && err.code === '23505') setErrors((x) => ({ ...x, username: t('people.usernameTaken') }));
      else setError(t('people.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={isNew ? t('people.new') : t('people.edit')}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={saving} onClick={() => void submit()}>
          {isNew ? t('people.create') : t('people.save')}
        </Button>
      }
    >
      <form className="person-form" onSubmit={submit} noValidate>
        <TextField
          label={t('people.name')}
          value={draft.name}
          autoComplete="off"
          maxLength={80}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          {...(isNew ? { 'data-autofocus': true } : {})}
        />
        <TextField
          label={t('people.username')}
          value={draft.telegram_username}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="@username"
          maxLength={64}
          hint={t('people.usernameHint')}
          onChange={(e) => set('telegram_username', e.target.value)}
          error={errors.username}
        />
        <div className="field">
          <span className="field-label">{t('people.language')}</span>
          <SegmentedControl<Language>
            label={t('people.language')}
            value={draft.language}
            options={[
              { value: 'ru', label: t('lang.ru') },
              { value: 'en', label: t('lang.en') },
            ]}
            onChange={(v) => set('language', v)}
          />
        </div>
        {!person?.is_owner && (
          <ListGroup>
            <ToggleRow label={t('people.canCreate')} checked={draft.can_create_projects} onChange={(v) => set('can_create_projects', v)} />
          </ListGroup>
        )}
        {error && (
          <p className="project-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>

      {person && !isMe && !person.is_owner && (
        <ListGroup footer={t('people.accessHint')}>
          <ToggleRow label={t('people.access')} checked={person.active} onChange={(v) => onActive(person, v)} />
        </ListGroup>
      )}
      {person && (isMe || person.is_owner) && <p className="project-note">{t('people.ownerNote')}</p>}

      {person && (
        <ListGroup header={t('people.openTasksTitle')} className="person-tasks">
          {tasks === null ? (
            <ListRow title={<Skeleton width="60%" height={12} />} />
          ) : tasks === 'error' ? (
            <ListRow title={<span className="secondary">{t('people.tasksLoadFailed')}</span>} />
          ) : tasks.length === 0 ? (
            <ListRow title={<span className="secondary">{t('people.noOpen')}</span>} />
          ) : (
            tasks.map((task) => (
              <ListRow
                key={task.id}
                title={task.title}
                subtitle={[projectName(task.project_id), task.due_date ? shortDay(task.due_date) : null].filter(Boolean).join(' · ')}
                chevron
                onClick={() => {
                  onClose();
                  navigate(`project/${task.project_id ?? 'personal'}`);
                }}
              />
            ))
          )}
        </ListGroup>
      )}
    </Sheet>
  );
}
