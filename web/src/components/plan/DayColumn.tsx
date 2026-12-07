// A column of the Today board (spec §5.1): name, small date, count, its cards, and "+ Add" for
// Today and the coming days. The whole column is one drop target: the groups inside Today (top 3,
// also open, unassigned, waiting) are not targets of their own; a dropped card lands where the
// rules put it.
import { useDroppable } from '@dnd-kit/core';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { Icon } from '../../ui';

export const COL_PREFIX = 'col:';

export interface DayColumnProps {
  colKey: string;
  name: string;
  sub: string;
  count: number;
  /** The Today column (orange tint). */
  today?: boolean;
  /** A drag is in progress (empty columns show a drop hint). */
  dragging: boolean;
  /** Shown when the column has no cards and nothing is being dragged. */
  emptyText?: string;
  /** "+ Add" a personal task planned for this column's day. */
  onAdd?: () => void;
  children?: ReactNode;
}

export function DayColumn({ colKey, name, sub, count, today, dragging, emptyText, onAdd, children }: DayColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: `${COL_PREFIX}${colKey}`, data: { key: colKey } });
  return (
    <section
      ref={setNodeRef}
      className={['plan-col', today && 'is-today', dragging && isOver && 'is-over'].filter(Boolean).join(' ')}
      data-col={colKey}
      aria-label={sub ? `${name} ${sub}` : name}
    >
      <header className="plan-col-head">
        <h2 className="plan-col-name">{name}</h2>
        {sub && <span className="plan-col-sub">{sub}</span>}
        <span className="plan-col-count tnum" aria-label={t('plan.count', { n: count })}>
          {count}
        </span>
      </header>
      <div className="plan-col-body">
        {children}
        {count === 0 && (dragging ? <p className="plan-ghost">{t('tasks.dropHere')}</p> : emptyText ? <p className="plan-empty">{emptyText}</p> : null)}
      </div>
      {onAdd && (
        <button type="button" className="plan-add" aria-label={t('plan.addFor', { day: sub ? `${name} ${sub}` : name })} onClick={onAdd}>
          <Icon name="plus" size={14} weight={2.2} />
          {t('plan.add')}
        </button>
      )}
    </section>
  );
}

/** A labelled group inside the Today column. */
export function PlanSection({ id, label, children }: { id: string; label?: string; children: ReactNode }) {
  return (
    <div className="plan-section" data-section={id}>
      {label && <h3 className="plan-section-label">{label}</h3>}
      {children}
    </div>
  );
}
