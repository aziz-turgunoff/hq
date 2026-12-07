// One compact card on the Today board (spec §5.3): title, project tag, due chip (red when overdue,
// "due Fri" when the viewer planned his own task for another day, never from someone else's
// plan), repeat icon, and for unassigned project tasks an "Unassigned" tag with a one-tap
// "Take it". Tapping opens the task sheet. Cards the viewer may not plan (waiting, unassigned,
// someone else's) stay tappable but do not drag.
import { useDraggable } from '@dnd-kit/core';
import type { KeyboardEvent, MouseEvent } from 'react';
import type { Task } from '../../../../shared/types';
import { t, useLang } from '../../i18n';
import { parseRepeat, repeatLabel } from '../../lib/repeat';
import { cardDueChip, type CardKind } from '../../screens/today/columns';
import { Icon } from '../../ui';

export type { CardKind };

export interface PlanCardProps {
  task: Task;
  kind: CardKind;
  now: Date;
  /** Project name; null for personal tasks (no tag). */
  project: string | null;
  /** Waiting cards: who it waits on. */
  who?: string | null;
  /** 1..3 for the automatic top 3. */
  rank?: number;
  /** The floating copy under the pointer while dragging. */
  overlay?: boolean;
}

/** The card's face (also used for the drag overlay). */
export function PlanCardFace({ task, kind, now, project, who, rank, overlay, onTake, onOpenTitle }: PlanCardProps & { onTake?: () => void; onOpenTitle?: () => void }) {
  const { lang } = useLang();
  const due = cardDueChip(task, kind, now);
  const rule = parseRepeat(task.repeat_rule);
  const overdue = !!due?.overdue;
  return (
    <div className={['plan-card-face', overlay && 'is-overlay'].filter(Boolean).join(' ')}>
      <div className="plan-card-head">
        {rank !== undefined && (
          <span className="plan-rank tnum" aria-hidden="true">
            {rank}
          </span>
        )}
        {onOpenTitle ? (
          <button type="button" className="plan-card-title plan-card-title-btn" onClick={onOpenTitle}>
            {task.title}
          </button>
        ) : (
          <span className={kind === 'waiting' && overdue ? 'plan-card-title is-overdue' : 'plan-card-title'}>{task.title}</span>
        )}
      </div>
      <div className="plan-meta">
        {kind === 'waiting' && <span className="plan-tag plan-tag-waiting">{who ? t('tasks.waitingOn', { name: who }) : t('tasks.waiting')}</span>}
        {project && <span className="plan-tag plan-tag-project">{project}</span>}
        {due && <span className={['plan-due', due.overdue && 'is-overdue', due.moved && 'is-moved'].filter(Boolean).join(' ')}>{due.text}</span>}
        {rule && (
          <span className="plan-repeat" role="img" aria-label={t('plan.repeats', { rule: repeatLabel(rule, lang) })} title={repeatLabel(rule, lang)}>
            <Icon name="refresh" size={12} weight={2.2} />
          </span>
        )}
        {kind === 'unassigned' && <span className="plan-tag plan-tag-unassigned">{t('plan.unassigned')}</span>}
        {kind === 'unassigned' && onTake && (
          <button
            type="button"
            className="plan-take"
            aria-label={t('plan.takeLabel', { name: task.title })}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onTake();
            }}
          >
            {t('plan.take')}
          </button>
        )}
      </div>
    </div>
  );
}

export interface DraggablePlanCardProps extends PlanCardProps {
  canDrag: boolean;
  onOpen: (task: Task) => void;
  onTake?: (task: Task) => void;
  /** Alt+ArrowLeft / Alt+ArrowRight on the focused card: one day earlier / later. Passed only for draggable cards. */
  onMoveKey?: (dir: -1 | 1) => void;
  /** True for a moment after a drag, so the drop's click does not open the sheet. */
  suppressClick: () => boolean;
}

export function PlanCard({ canDrag, onOpen, onTake, onMoveKey, suppressClick, ...face }: DraggablePlanCardProps) {
  const { task } = face;
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: task.id, disabled: !canDrag });
  // A card that cannot be dragged still opens (and may hold "Take it"): never aria-disabled.
  const { 'aria-disabled': _disabled, ...dragAttributes } = attributes;
  const open = (e: MouseEvent) => {
    if (suppressClick()) {
      e.preventDefault();
      return;
    }
    onOpen(task);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (onMoveKey && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      onMoveKey(e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(task);
    }
  };
  const className = ['plan-card', `is-${face.kind}`, canDrag && 'is-draggable', isDragging && 'is-dragging'].filter(Boolean).join(' ');
  // An unassigned card holds the "Take it" button, so it cannot itself be a button: it is a group
  // with the title button and "Take it" side by side. Such cards are never draggable.
  if (face.kind === 'unassigned') {
    return (
      <div
        ref={setNodeRef}
        className={className}
        data-id={task.id}
        data-task-id={task.id}
        data-draggable="false"
        role="group"
        aria-label={task.title}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          open(e);
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <PlanCardFace {...face} onOpenTitle={() => onOpen(task)} onTake={onTake ? () => onTake(task) : undefined} />
      </div>
    );
  }
  return (
    <div
      ref={setNodeRef}
      className={className}
      data-id={task.id}
      data-task-id={task.id}
      data-draggable={canDrag ? 'true' : 'false'}
      {...dragAttributes}
      {...(canDrag ? listeners : {})}
      role="button"
      tabIndex={0}
      aria-roledescription={canDrag ? attributes['aria-roledescription'] : undefined}
      onClick={open}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      <PlanCardFace {...face} onTake={onTake ? () => onTake(task) : undefined} />
    </div>
  );
}
