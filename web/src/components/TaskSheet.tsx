// Add / edit a task (spec §5.1): title, notes, project (movable), assignee, visibility (only when
// the assignee would not see the board anyway), due date, area, status, the two ranking flags,
// and the comment thread. What is editable mirrors RLS and tasks_guard (lib/tasks.ts): a friend
// who holds the task changes only its status and notes; everything else is shown read-only.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { registerSheetGuard } from '../lib/sheetGuard';
import { AREAS, TASK_STATUSES, type Area, type Task, type TaskStatus, type Uuid, type Visibility } from '../../../shared/types';
import { t, useLang } from '../i18n';
import { parseRepeat, repeatLabel } from '../lib/repeat';
import { DataError, type BoardProject, type MemberRef, type PersonBasic } from '../lib/data';
import { REMIND_CHOICES, doOnField, formOf, formatDueTime, showVisibility, taskChanges, type TaskAccess, type TaskFormValues, type TaskPatch } from '../lib/tasks';
import { areaLabel, remindLabel, shortDay, statusColor, statusLabel } from '../lib/taskLabels';
import { Button, Chip, ListGroup, ListRow, SegmentedControl, Select, Sheet, Tag, TextArea, TextField } from '../ui';
import { Comments } from './Comments';
import { RepeatField } from './RepeatField';

const NONE = '';

export interface TaskSheetProps {
  open: boolean;
  /** null = a new task. */
  task: Task | null;
  /** For a new task: where it goes (and, from a Today board column, the day it is planned for). */
  defaults: { project_id: Uuid | null; status: TaskStatus; do_on?: string };
  access: TaskAccess;
  /** Memberships of the task's current project. */
  members: MemberRef[];
  /** Owner's people.id when known (the viewer is the owner); used by the visibility rule. */
  ownerId: Uuid | null;
  meId: Uuid;
  isOwner: boolean;
  people: PersonBasic[];
  names: Map<string, string>;
  /** Projects the task may move to (owner: all; cofounder: the ones they cofound). */
  projects: BoardProject[];
  /** Name of the task's project for read-only display (task-only friends cannot list projects). */
  projectName: string | null;
  onClose: () => void;
  /** Rejects on failure; the sheet keeps the form and shows the error. */
  onSave: (draft: TaskFormValues, changes: TaskPatch) => Promise<void>;
  onDelete?: () => void;
  /** A new task opened with these values (the Inbox's Edit: the card's payload). */
  prefill?: Partial<TaskFormValues>;
  /**
   * The Inbox's Edit: only what Accept can apply is shown (no status, visibility, repeat, day or
   * money flag), and turning on "waiting" clears the assignee (a waiting task is unassigned).
   */
  intake?: boolean;
  /** Replaces the sheet title and the save button's text. */
  heading?: string;
  saveLabel?: string;
  /** A line under the project and assignee fields, from the current draft (who will see the task). */
  note?: (draft: TaskFormValues) => string | null;
}

function blank(d: TaskSheetProps['defaults'], meId: Uuid, prefill?: Partial<TaskFormValues>): TaskFormValues {
  return {
    title: '',
    notes: '',
    project_id: d.project_id,
    // Personal tasks belong to the owner (they count in his Today ranking).
    assignee_id: d.project_id === null ? meId : null,
    visibility: 'task',
    due_date: '',
    due_time: '',
    remind_minutes: null,
    do_on: d.do_on ?? '',
    repeat_rule: '',
    area: 'other',
    status: d.status,
    money_flag: false,
    waiting_flag: false,
    ...prefill,
  };
}

export function ToggleRow({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={disabled ? 'list-row toggle-row is-disabled' : 'list-row toggle-row'}>
      <span className="row-main">
        <span className="row-text">
          <span className="row-title">{label}</span>
        </span>
        <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      </span>
    </label>
  );
}

export function TaskSheet(props: TaskSheetProps) {
  const { open, task, defaults, access, members, ownerId, meId, isOwner, people, names, projects, projectName, onClose, onSave, onDelete, prefill, intake, heading, saveLabel, note } = props;
  const [draft, setDraft] = useState<TaskFormValues>(() => (task ? formOf(task) : blank(defaults, meId, prefill)));
  const [initial, setInitial] = useState<TaskFormValues>(draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState(false);
  // False while the repeat control holds an incomplete rule (weekly without a day, day out of range).
  const [repeatValid, setRepeatValid] = useState(true);
  // Bumped in the same effect that replaces the draft, so RepeatField remounts with it (never earlier).
  const [formEpoch, setFormEpoch] = useState(0);
  const { lang } = useLang();

  useEffect(() => {
    if (!open) return;
    const d = task ? formOf(task) : blank(defaults, meId, prefill);
    setDraft(d);
    setInitial(d);
    setSaving(false);
    setError(null);
    setTitleError(false);
    setRepeatValid(true);
    setFormEpoch((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, task?.id]);

  // While open, let Ctrl+K ask whether there are unsaved edits. The ref keeps the guard current
  // with the latest draft without re-registering on every keystroke.
  const guardRef = useRef({ draft, initial, onClose });
  guardRef.current = { draft, initial, onClose };
  useEffect(() => {
    if (!open) return;
    return registerSheetGuard({
      isDirty: () => JSON.stringify(guardRef.current.draft) !== JSON.stringify(guardRef.current.initial),
      close: () => guardRef.current.onClose(),
    });
  }, [open]);

  const isNew = task === null;
  const set = <K extends keyof TaskFormValues>(k: K, v: TaskFormValues[K]) => {
    setDraft((d) => {
      const next = { ...d, [k]: v };
      // Personal tasks are the owner's own; moving into a project leaves the assignee as it was.
      if (k === 'project_id' && v === null) next.assignee_id = meId;
      if (intake && k === 'waiting_flag' && v === true) next.assignee_id = null;
      if (intake && k === 'assignee_id' && v) next.waiting_flag = false;
      // A time needs a date and a reminder needs a time (the database enforces the same).
      if (k === 'due_date' && !v) {
        next.due_time = '';
        next.remind_minutes = null;
      }
      if (k === 'due_time' && !v) next.remind_minutes = null;
      return next;
    });
    if (k === 'title' && String(v).trim()) setTitleError(false);
  };

  const can = (f: Parameters<TaskAccess['fields']['has']>[0]) => access.fields.has(f);
  // Only someone who may plan this task sees "Do on" (it is, or would be, his own or his personal
  // one), and never while the draft moves or reassigns it: the database clears do_on on that save.
  const doOn = doOnField({ isNew, access, saved: initial, draft, viewer: { id: meId, is_owner: isOwner } });
  const showDoOn = doOn === 'edit' && !intake;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    if (!repeatValid) {
      setError(t('repeat.invalid'));
      return;
    }
    if (access.editAll && !draft.title.trim()) {
      setTitleError(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // A hidden do_on (moved, reassigned, not mine) is never sent; the database clears it on a move.
      const sent = showDoOn ? draft : { ...draft, do_on: initial.do_on };
      await onSave(sent, taskChanges(initial, sent));
    } catch (err) {
      setError(err instanceof DataError && err.code === 'not_found' ? t('task.gone') : t('task.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const editable = access.fields.size > 0;
  const targetMembers = draft.project_id === task?.project_id ? members : (projects.find((p) => p.id === draft.project_id)?.members ?? []);
  const showVis = !intake && can('visibility') && showVisibility(draft.project_id, draft.assignee_id, targetMembers, ownerId);
  const nameOf = (id: Uuid | null) => (id ? (names.get(id) ?? t('comments.someone')) : t('task.nobody'));
  const projectLabel = draft.project_id === null ? t('task.personal') : (projects.find((p) => p.id === draft.project_id)?.name ?? projectName ?? '');

  const repeatText = (s: string) => {
    const r = parseRepeat(s);
    return r ? repeatLabel(r, lang) : s;
  };

  const statusControl = (
    <SegmentedControl<TaskStatus>
      label={t('task.status')}
      value={draft.status}
      size="sm"
      block
      options={TASK_STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))}
      onChange={(v) => set('status', v)}
    />
  );

  const footer = editable ? (
    <Button size="lg" block loading={saving} disabled={!repeatValid} onClick={() => void submit()}>
      {saveLabel ?? (isNew ? t('task.create') : t('task.save'))}
    </Button>
  ) : undefined;

  return (
    <Sheet open={open} onClose={onClose} title={heading ?? (isNew ? t('task.new') : t('task.title'))} closeLabel={t('common.close')} footer={footer}>
      <form className="task-form" onSubmit={submit} noValidate>
        {can('title') ? (
          <TextField
            label={t('task.name')}
            value={draft.title}
            onChange={(e) => set('title', e.target.value)}
            error={titleError ? t('task.nameRequired') : undefined}
            autoComplete="off"
            enterKeyHint="done"
            maxLength={200}
            {...(isNew ? { 'data-autofocus': true } : {})}
          />
        ) : (
          <h3 className="task-readonly-title">{draft.title}</h3>
        )}

        {intake ? null : can('status') ? (
          <div className="field">
            <span className="field-label">{t('task.status')}</span>
            {statusControl}
          </div>
        ) : (
          <ListGroup>
            <ListRow title={t('task.status')} trailing={<Tag dot={statusColor(draft.status)}>{statusLabel(draft.status)}</Tag>} />
          </ListGroup>
        )}

        {can('notes') ? (
          <TextArea label={t('task.notes')} value={draft.notes} onChange={(e) => set('notes', e.target.value)} rows={3} />
        ) : (
          draft.notes && (
            <ListGroup>
              <ListRow title={t('task.notes')} subtitle={<span className="task-notes-text">{draft.notes}</span>} />
            </ListGroup>
          )
        )}

        {access.editAll ? (
          <>
            <Select label={t('task.project')} value={draft.project_id ?? NONE} onChange={(e) => set('project_id', e.target.value || null)}>
              {isOwner && <option value={NONE}>{t('task.personal')}</option>}
              {draft.project_id && !projects.some((p) => p.id === draft.project_id) && <option value={draft.project_id}>{projectLabel}</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            {draft.project_id !== null && (
              <Select label={t('task.assignee')} value={draft.assignee_id ?? NONE} onChange={(e) => set('assignee_id', e.target.value || null)}>
                <option value={NONE}>{t('task.nobody')}</option>
                {draft.assignee_id && !people.some((p) => p.id === draft.assignee_id) && (
                  <option value={draft.assignee_id}>{nameOf(draft.assignee_id)}</option>
                )}
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
            {showVis && (
              <div className="field">
                <span className="field-label">{t('task.visibility')}</span>
                <SegmentedControl<Visibility>
                  label={t('task.visibility')}
                  value={draft.visibility}
                  size="sm"
                  block
                  options={[
                    { value: 'task', label: t('task.visTask') },
                    { value: 'board', label: t('task.visBoard') },
                  ]}
                  onChange={(v) => set('visibility', v)}
                />
                <p className="field-hint">{t('task.visHint')}</p>
              </div>
            )}
            {note && note(draft) && <p className="field-hint intake-note">{note(draft)}</p>}
            <TextField label={t('task.due')} type="date" value={draft.due_date} onChange={(e) => set('due_date', e.target.value)} />
            {!intake && draft.due_date && (
              <TextField label={t('task.dueTime')} hint={t('task.dueTimeHint')} type="time" value={draft.due_time} onChange={(e) => set('due_time', e.target.value)} />
            )}
            {!intake && draft.due_date && draft.due_time && (
              <div className="field">
                <span className="field-label">{t('task.remind')}</span>
                <div className="task-areas" role="group" aria-label={t('task.remind')}>
                  {REMIND_CHOICES.map((m) => (
                    <Chip key={String(m)} selected={draft.remind_minutes === m} onClick={() => set('remind_minutes', m)}>
                      {remindLabel(m)}
                    </Chip>
                  ))}
                </div>
              </div>
            )}
            {!intake && <RepeatField key={formEpoch} value={draft.repeat_rule} onChange={(rule, valid) => { set('repeat_rule', rule); setRepeatValid(valid); }} />}
            <div className="field">
              <span className="field-label">{t('task.area')}</span>
              <div className="task-areas" role="group" aria-label={t('task.area')}>
                {AREAS.map((a: Area) => (
                  <Chip key={a} selected={draft.area === a} onClick={() => set('area', a)}>
                    {areaLabel(a)}
                  </Chip>
                ))}
              </div>
            </div>
            <ListGroup header={t('task.flags')}>
              {!intake && <ToggleRow label={t('task.flagMoney')} checked={draft.money_flag} onChange={(v) => set('money_flag', v)} />}
              <ToggleRow label={t('task.flagWaiting')} checked={draft.waiting_flag} onChange={(v) => set('waiting_flag', v)} />
            </ListGroup>
          </>
        ) : (
          <ListGroup>
            <ListRow title={t('task.project')} detail={projectLabel || t('project.empty')} />
            <ListRow title={t('task.assignee')} detail={nameOf(draft.assignee_id)} />
            <ListRow title={t('task.due')} detail={draft.due_date ? shortDay(draft.due_date) : t('project.empty')} />
            {draft.due_date && draft.due_time && <ListRow title={t('task.dueTime')} detail={formatDueTime(draft.due_time)} />}
            {draft.repeat_rule && <ListRow title={t('repeat.title')} detail={repeatText(draft.repeat_rule)} />}
            <ListRow title={t('task.area')} detail={areaLabel(draft.area)} />
            {draft.money_flag && <ListRow title={t('task.flagMoney')} detail="✓" />}
            {draft.waiting_flag && <ListRow title={t('task.flagWaiting')} detail="✓" />}
          </ListGroup>
        )}

        {showDoOn && (
          <TextField label={t('task.doOn')} hint={t('task.doOnHint')} type="date" value={draft.do_on} onChange={(e) => set('do_on', e.target.value)} />
        )}
        {doOn === 'moved' && !intake && (
          <div className="field">
            <span className="field-label">{t('task.doOn')}</span>
            <p className="field-hint">{t('task.doOnMoved')}</p>
          </div>
        )}

        {!access.editAll && <p className="project-note">{editable ? t('task.friendNote') : t('task.readOnly')}</p>}

        {error && (
          <p className="project-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden />
      </form>

      {!isNew && task && <Comments taskId={task.id} meId={meId} canComment={access.canComment} names={names} />}

      {!isNew && access.canDelete && onDelete && (
        <Button variant="destructive" block icon="trash" className="project-delete" onClick={onDelete}>
          {t('task.delete')}
        </Button>
      )}
    </Sheet>
  );
}
