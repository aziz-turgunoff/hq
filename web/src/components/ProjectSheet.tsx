import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { STAGES, type Stage } from '../../../shared/types';
import { t } from '../i18n';
import { changedFields, type ChangedFields, type ProjectFormValues } from '../lib/board';
import { DataError, type BoardProject } from '../lib/data';
import { stageColor, stageLabel } from '../lib/stages';
import { Button, ListGroup, ListRow, Select, Sheet, Tag, TextArea, TextField } from '../ui';

/** The form's values; the board decides the position. */
export type ProjectDraft = ProjectFormValues;

export interface ProjectSheetProps {
  open: boolean;
  /** null = a new project. */
  project: BoardProject | null;
  /** Stage preselected for a new project. */
  defaultStage?: Stage;
  canEdit: boolean;
  onClose: () => void;
  /**
   * `changes` holds only what was edited since the sheet opened (for an update); `draft` is the
   * whole form (for a create). Rejects on failure; the sheet keeps the form and shows the error.
   */
  onSave: (draft: ProjectDraft, changes: ChangedFields) => Promise<void>;
  /** Asks for confirmation (the board owns the dialog and the undo). */
  onDelete?: () => void;
  /**
   * Sections below the details (Task 8: members, tasks, money). Rendered for existing projects
   * only, after the details form.
   */
  children?: ReactNode;
  /** A new project opened with these values (the Inbox's Edit: the card's payload). */
  prefill?: Partial<ProjectDraft>;
  /** The Inbox's Edit: no stage field (an accepted project lands in "To review"). */
  intake?: boolean;
  /** Replaces the sheet title and the save button's text. */
  heading?: string;
  saveLabel?: string;
}

function draftOf(p: BoardProject | null, stage: Stage, prefill?: Partial<ProjectDraft>): ProjectDraft {
  return {
    name: p?.name ?? '',
    stage: p?.stage ?? stage,
    description: p?.description ?? '',
    next_step: p?.next_step ?? '',
    ...(p ? {} : prefill),
  };
}

/** Project details: name, stage ("Move to…" without dragging), description and next step. */
export function ProjectSheet({ open, project, defaultStage = 'idea', canEdit, onClose, onSave, onDelete, children, prefill, intake, heading, saveLabel }: ProjectSheetProps) {
  const [draft, setDraft] = useState<ProjectDraft>(() => draftOf(project, defaultStage, prefill));
  // The values the form opened with: a save sends only what differs from these.
  const [initial, setInitial] = useState<ProjectDraft>(() => draftOf(project, defaultStage, prefill));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState(false);

  // A fresh form every time the sheet opens (or opens on another project).
  useEffect(() => {
    if (!open) return;
    const d = draftOf(project, defaultStage, prefill);
    setDraft(d);
    setInitial(d);
    setSaving(false);
    setError(null);
    setNameError(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project?.id]);

  const isNew = project === null;
  const set = <K extends keyof ProjectDraft>(k: K, v: ProjectDraft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    if (k === 'name' && String(v).trim()) setNameError(false);
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    if (!draft.name.trim()) {
      setNameError(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(draft, changedFields(initial, draft));
    } catch (err) {
      setError(err instanceof DataError && err.code === 'not_found' ? t('project.gone') : t('project.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const title = heading ?? (isNew ? t('project.new') : t('project.title'));

  if (!canEdit && project) {
    return (
      <Sheet open={open} onClose={onClose} title={title} closeLabel={t('common.close')}>
        <h3 className="project-readonly-name">{project.name}</h3>
        <ListGroup>
          <ListRow title={t('project.stage')} trailing={<Tag dot={stageColor(project.stage)}>{stageLabel(project.stage)}</Tag>} />
          <ListRow title={t('project.nextStep')} subtitle={project.next_step || t('project.empty')} />
          <ListRow title={t('project.description')} subtitle={project.description || t('project.empty')} />
        </ListGroup>
        <p className="project-note">{t('project.readOnly')}</p>
        {children}
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      closeLabel={t('common.close')}
      footer={
        <Button size="lg" block loading={saving} onClick={() => void submit()}>
          {saveLabel ?? (isNew ? t('project.create') : t('project.save'))}
        </Button>
      }
    >
      <form className="project-form" onSubmit={submit} noValidate>
        <TextField
          label={t('project.name')}
          value={draft.name}
          onChange={(e) => set('name', e.target.value)}
          error={nameError ? t('project.nameRequired') : undefined}
          autoComplete="off"
          enterKeyHint="done"
          maxLength={120}
          {...(isNew ? { 'data-autofocus': true } : {})}
        />
        {!intake && (
          <Select
            label={t('project.stage')}
            hint={isNew ? undefined : t('project.stageHint')}
            value={draft.stage}
            onChange={(e) => set('stage', e.target.value as Stage)}
          >
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {stageLabel(s)}
              </option>
            ))}
          </Select>
        )}
        <TextField
          label={t('project.nextStep')}
          placeholder={t('project.nextStepPlaceholder')}
          value={draft.next_step}
          onChange={(e) => set('next_step', e.target.value)}
          autoComplete="off"
          maxLength={200}
        />
        <TextArea
          label={t('project.description')}
          value={draft.description}
          onChange={(e) => set('description', e.target.value)}
          rows={3}
        />
        {error && (
          <p className="project-error" role="alert">
            {error}
          </p>
        )}
        {/* Enter in a single-line field submits. */}
        <button type="submit" hidden />
      </form>
      {!isNew && children}
      {!isNew && onDelete && (
        <Button variant="destructive" block icon="trash" className="project-delete" onClick={onDelete}>
          {t('project.delete')}
        </Button>
      )}
    </Sheet>
  );
}
