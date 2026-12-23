// A project's tasks grouped by status (To do, Doing, Blocked, Done), with drag between statuses.
// Same drag feel as the stage Board (lib/dnd.ts): phones stack the statuses as sections and the
// drop decides; laptops show four columns and the card moves between them live. The status
// field in the TaskSheet is the non-drag path.
import {
  DndContext,
  DragOverlay,
  defaultDropAnimationSideEffects,
  useDroppable,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useCallback, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { TASK_STATUSES, type Task, type TaskStatus } from '../../../shared/types';
import { t } from '../i18n';
import { AUTO_SCROLL, columnCollision, isBelow, useDragSensors } from '../lib/dnd';
import { dueState, formatDueTime, groupByStatus, notePreview, waitingOn } from '../lib/tasks';
import { areaLabel, firstName, shortDay, statusColor, statusLabel } from '../lib/taskLabels';
import { haptic } from '../lib/telegram';
import { Avatar, Icon, IconButton, useIsDesktop, useReducedMotion } from '../ui';

type Items = Record<TaskStatus, string[]>;
const COL = 'tcol:';
const colId = (s: TaskStatus) => `${COL}${s}`;
const collision = columnCollision(COL);

function containerOf(items: Items, id: string): TaskStatus | null {
  if (id.startsWith(COL)) return id.slice(COL.length) as TaskStatus;
  return TASK_STATUSES.find((s) => items[s].includes(id)) ?? null;
}

interface CardProps {
  task: Task;
  /** people_basic names by id. */
  names: Map<string, string>;
  now: Date;
  overlay?: boolean;
  placeholder?: boolean;
}

/** Title, one line of notes, then the signals that matter: waiting, money, due, area, assignee. */
export function TaskCard({ task, names, now, overlay, placeholder }: CardProps) {
  const preview = notePreview(task.notes);
  const waitName = waitingOn(task.notes);
  const due = dueState(task.due_date, now);
  const assignee = task.assignee_id ? names.get(task.assignee_id) : undefined;
  const done = task.status === 'done';
  const meta =
    task.waiting_flag || waitName || task.money_flag || task.due_date || task.area !== 'other' || assignee;
  return (
    <div className={['tcard', done && 'is-done', overlay && 'is-overlay', placeholder && 'is-placeholder'].filter(Boolean).join(' ')}>
      <div className="tcard-title">{task.title}</div>
      {preview && <div className="tcard-line">{preview}</div>}
      {meta && (
        <div className="tcard-meta">
          {(task.waiting_flag || waitName) && (
            <span className="tcard-chip is-waiting">
              <Icon name="clock" size={13} weight={2.2} />
              {waitName ? t('tasks.waitingOn', { name: waitName }) : t('tasks.waiting')}
            </span>
          )}
          {task.money_flag && (
            <span className="tcard-chip is-money">
              <Icon name="money" size={13} weight={2.2} />
              {t('tasks.money')}
            </span>
          )}
          {task.due_date && (
            <span className={['tcard-chip', !done && due === 'overdue' && 'is-overdue', !done && due === 'soon' && 'is-soon'].filter(Boolean).join(' ')}>
              <Icon name="calendar" size={13} weight={2.2} />
              {!done && due === 'overdue' ? t('tasks.overdue', { date: shortDay(task.due_date) }) : shortDay(task.due_date)}
              {task.due_time ? ` ${formatDueTime(task.due_time)}` : ''}
            </span>
          )}
          {task.area !== 'other' && <span className="tcard-chip">{areaLabel(task.area)}</span>}
          {assignee && (
            <span className="tcard-assignee">
              <Avatar name={assignee} size={18} />
              {firstName(assignee)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

interface SortableProps extends CardProps {
  canDrag: boolean;
  onOpen: (t: Task) => void;
  suppressClick: () => boolean;
  dropHint?: 'before' | 'after' | null;
}

function SortableTaskCard({ task, names, now, canDrag, onOpen, suppressClick, dropHint }: SortableProps) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { status: task.status },
    disabled: !canDrag,
  });
  const style: CSSProperties = {
    transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined,
    transition,
  };
  const open = (e: MouseEvent) => {
    if (suppressClick()) {
      e.preventDefault();
      return;
    }
    onOpen(task);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(task);
    }
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={['tcard-slot', canDrag && 'is-draggable', dropHint && `is-drop-${dropHint}`].filter(Boolean).join(' ')}
      data-id={task.id}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-label={task.title}
      onClick={open}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        const touch = (e.nativeEvent as PointerEvent).pointerType === 'touch' || window.matchMedia('(pointer: coarse)').matches;
        if (canDrag && touch) e.preventDefault();
      }}
    >
      <TaskCard task={task} names={names} now={now} placeholder={isDragging} />
    </div>
  );
}

interface DropHint {
  status: TaskStatus;
  overId: string | null;
  after: boolean;
}

function StatusColumn({
  status,
  ids,
  dragging,
  hint,
  onAdd,
  children,
}: {
  status: TaskStatus;
  ids: string[];
  dragging: boolean;
  hint: DropHint | null;
  onAdd?: (s: TaskStatus) => void;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: colId(status), data: { status } });
  const targeted = hint ? hint.status === status : isOver;
  return (
    <section
      ref={setNodeRef}
      className={['task-column', ids.length === 0 && 'is-empty', dragging && targeted && 'is-target'].filter(Boolean).join(' ')}
      aria-label={statusLabel(status)}
      data-status={status}
    >
      <header className="task-column-head">
        <span className="board-dot" style={{ background: statusColor(status) }} />
        <h3 className="task-column-name">{statusLabel(status)}</h3>
        <span className="board-count">{ids.length}</span>
        {onAdd && (
          <IconButton icon="plus" label={`${t('tasks.new')}: ${statusLabel(status)}`} size="sm" className="task-column-add" onClick={() => onAdd(status)} />
        )}
      </header>
      <div className="task-column-body">
        <SortableContext id={status} items={ids} strategy={verticalListSortingStrategy}>
          {children}
        </SortableContext>
        {ids.length === 0 && <p className="board-column-empty">{dragging ? t('tasks.dropHere') : t('tasks.emptyColumn')}</p>}
      </div>
    </section>
  );
}

export interface TaskListProps {
  tasks: Task[];
  names: Map<string, string>;
  canDrag: (t: Task) => boolean;
  onOpen: (t: Task) => void;
  /** A drop: `list` is the target status's ids in their new order, with `id` in place. */
  onMove: (id: string, to: TaskStatus, list: string[]) => void;
  /** Adds a task in a status (shown to people who may create tasks). */
  onAdd?: (s: TaskStatus) => void;
}

export function TaskList({ tasks, names, canDrag, onOpen, onMove, onAdd }: TaskListProps) {
  const desktop = useIsDesktop();
  const reduced = useReducedMotion();
  const sensors = useDragSensors();
  const now = useMemo(() => new Date(), [tasks]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x])), [tasks]);
  const baseItems = useMemo(() => {
    const g = groupByStatus(tasks);
    return Object.fromEntries(TASK_STATUSES.map((s) => [s, g[s].map((x) => x.id)])) as Items;
  }, [tasks]);
  const [dragItems, setDragItems] = useState<Items | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const items = dragItems ?? baseItems;

  const justDropped = useRef(0);
  const suppressClick = useCallback(() => performance.now() - justDropped.current < 300, []);
  const crossMoved = useRef(false);
  const lastOver = useRef<TaskStatus | null>(null);

  const dropAnimation = useMemo<DropAnimation | null>(() => {
    if (reduced) return null;
    const cs = getComputedStyle(document.documentElement);
    return {
      duration: parseFloat(cs.getPropertyValue('--spring-dur')) || 450,
      easing: cs.getPropertyValue('--spring').trim() || 'cubic-bezier(0.22, 1, 0.36, 1)',
      sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0.35' } } }),
    };
  }, [reduced]);

  function endDrag() {
    justDropped.current = performance.now();
    lastOver.current = null;
    setActiveId(null);
    setDragItems(null);
    setHint(null);
  }

  function onDragStart({ active }: DragStartEvent) {
    setActiveId(String(active.id));
    setDragItems(baseItems);
    lastOver.current = containerOf(baseItems, String(active.id));
    haptic('light');
  }

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over || !dragItems) return;
    const to = containerOf(dragItems, String(over.id));
    if (to && to !== lastOver.current) {
      lastOver.current = to;
      haptic('selection');
    }
    if (!desktop || crossMoved.current) return; // phones: the drop decides (see Board)
    const from = containerOf(dragItems, String(active.id));
    if (!from || !to || from === to) return;
    const toIds = dragItems[to];
    const overIndex = toIds.indexOf(String(over.id));
    const idx = overIndex >= 0 ? overIndex + (isBelow(active, over) ? 1 : 0) : toIds.length;
    crossMoved.current = true;
    requestAnimationFrame(() => (crossMoved.current = false));
    setDragItems({
      ...dragItems,
      [from]: dragItems[from].filter((x) => x !== active.id),
      [to]: [...toIds.slice(0, idx), String(active.id), ...toIds.slice(idx)],
    });
  }

  function onDragMove({ active, over }: DragMoveEvent) {
    if (desktop || !dragItems) return;
    const from = containerOf(dragItems, String(active.id));
    const to = over ? containerOf(dragItems, String(over.id)) : null;
    const next: DropHint | null =
      over && to && to !== from
        ? { status: to, overId: String(over.id).startsWith(COL) ? null : String(over.id), after: isBelow(active, over) }
        : null;
    if (next?.status !== hint?.status || next?.overId !== hint?.overId || next?.after !== hint?.after) setHint(next);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const id = String(active.id);
    const snapshot = dragItems;
    endDrag();
    if (!over || !snapshot) return;
    let to = containerOf(snapshot, id);
    const overStatus = containerOf(snapshot, String(over.id));
    if (!to || !overStatus) return;
    let list: string[];
    if (overStatus !== to) {
      const target = snapshot[overStatus].filter((x) => x !== id);
      const oi = target.indexOf(String(over.id));
      const idx = oi >= 0 ? oi + (isBelow(active, over) ? 1 : 0) : target.length;
      list = [...target.slice(0, idx), id, ...target.slice(idx)];
      to = overStatus;
    } else {
      list = snapshot[to];
      const oi = list.indexOf(String(over.id));
      const ai = list.indexOf(id);
      if (oi >= 0 && ai >= 0 && oi !== ai) list = arrayMove(list, ai, oi);
    }
    onMove(id, to, list);
  }

  const active = activeId ? byId.get(activeId) : null;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={endDrag}
      autoScroll={AUTO_SCROLL}
      accessibility={{ screenReaderInstructions: { draggable: t('tasks.dragHelp') } }}
    >
      <div className={activeId ? 'task-board is-dragging' : 'task-board'}>
        {TASK_STATUSES.map((s) => (
          <StatusColumn key={s} status={s} ids={items[s]} dragging={!!activeId} hint={hint} onAdd={onAdd}>
            {items[s].map((id) => {
              const task = byId.get(id);
              if (!task) return null;
              const h = hint && hint.status === s && hint.overId === id ? (hint.after ? 'after' : 'before') : null;
              return (
                <SortableTaskCard
                  key={id}
                  task={task}
                  names={names}
                  now={now}
                  canDrag={canDrag(task)}
                  onOpen={onOpen}
                  suppressClick={suppressClick}
                  dropHint={h}
                />
              );
            })}
          </StatusColumn>
        ))}
      </div>
      <DragOverlay dropAnimation={dropAnimation}>{active ? <TaskCard task={active} names={names} now={now} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}
