// Today (v2 spec §5): a board of days. Today (top 3 · auto, also open, unassigned, waiting on
// others), Tomorrow, the next 5 days by weekday, Later and No date; each task exactly once
// (lib/plan.ts). Laptops scroll the columns sideways; phones show one column under a day strip,
// with long-press "Move to…". Dragging a card sets only its "do on" day. The month goal is a slim
// line above the board (owner only). Data, load guards and writes: today/useBoard.ts.
// Two views of the same data: Focus (default: the next action, the morning plan, overdue, the schedule;
// components/focus/TodayFocus.tsx) and Plan (this day board, where cards are dragged to a day).
import { DndContext, DragOverlay, pointerWithin, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core';
import { useEffect, useRef, useState } from 'react';
import type { Task } from '../../../shared/types';
import { DayColumn, PlanSection } from '../components/plan/DayColumn';
import { DayStrip } from '../components/plan/DayStrip';
import { MoveSheet } from '../components/plan/MoveSheet';
import { PlanCard, PlanCardFace, type CardKind } from '../components/plan/PlanCard';
import { InboxChip } from '../components/inbox/InboxChip';
import { GoalLine } from '../components/plan/GoalLine';
import '../components/plan/plan.css';
import { TaskSheet } from '../components/TaskSheet';
import { getLang, t } from '../i18n';
import { AUTO_SCROLL, useDragSensors } from '../lib/dnd';
import type { BoardItem } from '../lib/plan';
import { haptic } from '../lib/telegram';
import { waitingWho } from '../lib/today';
import { Button, EmptyState, PageShell, SegmentedControl, Skeleton, useIsDesktop } from '../ui';
import { TodayFocus } from '../components/focus/TodayFocus';
import { LATER, NONE, TODAY, addDays, colKeys, colName, colSub, placeOf, type ColKey } from './today/columns';
import { createSerialGate } from './today/serialGate';
import { useBoard } from './today/useBoard';

/** "Monday, 7 December" in Tashkent time, in the UI language. */
export function todayLabel(now = new Date()): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Tashkent',
  }).format(now);
}

/** Loading placeholder: the dark board with a few card-shaped blocks. */
export function TodaySkeleton() {
  return (
    <div className="plan-board is-loading" aria-hidden="true">
      <div className="plan-cols">
        {[3, 1, 2].map((n, i) => (
          <div key={i} className={i === 0 ? 'plan-col is-today' : 'plan-col'}>
            <div className="plan-col-head">
              <Skeleton width={72} height={14} radius={4} />
            </div>
            <div className="plan-col-body">
              {Array.from({ length: n }, (_, j) => (
                <Skeleton key={j} height={52} radius={8} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

interface Move {
  open: boolean;
  id: string | null;
  mode: 'targets' | 'date';
}

type TodayView = 'focus' | 'plan';
const VIEW_KEY = 'hq360.todayView';

function readView(): TodayView {
  try {
    return localStorage.getItem(VIEW_KEY) === 'plan' ? 'plan' : 'focus';
  } catch {
    return 'focus'; // no storage (private mode, tests)
  }
}

export default function Today() {
  const b = useBoard();
  const [view, setViewState] = useState<TodayView>(readView);
  const setView = (v: TodayView) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* the choice just does not persist */
    }
  };
  const desktop = useIsDesktop();
  const sensors = useDragSensors();
  const [activeCol, setActiveCol] = useState<ColKey>(TODAY);
  const [dragId, setDragId] = useState<string | null>(null);
  const [move, setMove] = useState<Move>({ open: false, id: null, mode: 'targets' });
  const droppedAt = useRef(0);
  const suppressClick = () => Date.now() - droppedAt.current < 350;

  // Alt+Arrow moves a card to another column, so React mounts it under a new parent and focus drops
  // to the body. While a keyboard move is pending, put focus back on that task's card after every
  // render (the optimistic move and the refetch each re-render), and once more when the move settles.
  // One keyboard move per task at a time: a press while that task's move is in flight is ignored.
  const pendingFocus = useRef<string | null>(null);
  const moveSeq = useRef(0);
  const [keyMoves] = useState(createSerialGate);
  const focusCard = (id: string) => {
    const el = document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`);
    if (el && el !== document.activeElement) el.focus();
  };
  useEffect(() => {
    if (pendingFocus.current) focusCard(pendingFocus.current);
  });
  async function moveByKey(task: Task, dir: -1 | 1) {
    await keyMoves.run(task.id, async () => {
      const seq = ++moveSeq.current;
      pendingFocus.current = task.id;
      try {
        await b.moveByKey(task, dir);
      } finally {
        requestAnimationFrame(() => {
          focusCard(task.id);
          if (moveSeq.current === seq) pendingFocus.current = null;
        });
      }
    });
  }

  const { board, data, today } = b;
  const keys = board ? colKeys(board) : [];
  const nameOf = (k: ColKey) => (today ? colName(k, today) : '');
  const subOf = (k: ColKey) => (today ? colSub(k, today) : '');

  function onDragStart({ active }: DragStartEvent) {
    setDragId(String(active.id));
    haptic('selection');
  }

  function onDragEnd({ active, over, delta }: DragEndEvent) {
    droppedAt.current = Date.now();
    setDragId(null);
    const task = b.byId.get(String(active.id));
    if (!task) return;
    // Phone: a long press released in place opens "Move to…".
    if (!desktop && Math.hypot(delta.x, delta.y) < 8) {
      setMove({ open: true, id: task.id, mode: 'targets' });
      return;
    }
    const key = over?.data.current?.key as ColKey | undefined;
    if (!key) return;
    if (key === LATER) setMove({ open: true, id: task.id, mode: 'date' });
    else void b.moveTo(task, key);
  }

  const card = (task: Task, kind: CardKind, extra: { rank?: number } = {}) => {
    const canDrag = kind === 'mine' && b.canDrag(task);
    return (
      <PlanCard
        key={task.id}
        task={task}
        kind={kind}
        now={data!.now}
        project={b.projectName(task.project_id)}
        who={kind === 'waiting' ? waitingWho(task, b.names) : undefined}
        rank={extra.rank}
        canDrag={canDrag}
        onOpen={(x) => b.openTask(x.id)}
        onTake={kind === 'unassigned' ? (x) => void b.take(x) : undefined}
        onMoveKey={canDrag ? (dir) => void moveByKey(task, dir) : undefined}
        suppressClick={suppressClick}
      />
    );
  };
  const items = (list: BoardItem[]) => list.map((i) => card(i.task, i.kind));

  function itemsOf(k: ColKey): BoardItem[] {
    if (!board) return [];
    if (k === LATER) return board.later;
    if (k === NONE) return board.none;
    return board.days.find((d) => d.date === k)?.items ?? [];
  }
  const countOf = (k: ColKey) => {
    if (!board) return 0;
    if (k !== TODAY) return itemsOf(k).length;
    const x = board.today;
    return x.top.length + x.also.length + x.unassigned.length + x.waiting.length;
  };

  function column(k: ColKey) {
    if (!board || !today) return null;
    const plannable = b.isOwner && k !== LATER && k !== NONE;
    const common = {
      colKey: k,
      name: nameOf(k),
      sub: subOf(k),
      count: countOf(k),
      dragging: !!dragId,
      onAdd: plannable ? () => b.openNew(k === TODAY ? today : k) : undefined,
    };
    if (k !== TODAY) {
      return (
        <DayColumn key={k} {...common} emptyText={desktop ? undefined : t('plan.emptyDay')}>
          {items(itemsOf(k))}
        </DayColumn>
      );
    }
    const x = board.today;
    return (
      <DayColumn key={k} {...common} today emptyText={t('today.emptyTitle')}>
        {x.top.length > 0 && (
          <PlanSection id="top" label={t('plan.top')}>
            {x.top.map((task, i) => card(task, 'mine', { rank: i + 1 }))}
          </PlanSection>
        )}
        {x.also.length > 0 && (
          <PlanSection id="also" label={b.isOwner ? t('plan.also') : undefined}>
            {x.also.map((task) => card(task, 'mine'))}
          </PlanSection>
        )}
        {x.unassigned.length > 0 && (
          <PlanSection id="unassigned" label={t('plan.unassigned')}>
            {x.unassigned.map((task) => card(task, 'unassigned'))}
          </PlanSection>
        )}
        {x.waiting.length > 0 && (
          <PlanSection id="waiting" label={t('today.waiting')}>
            {x.waiting.map((task) => card(task, 'waiting'))}
          </PlanSection>
        )}
      </DayColumn>
    );
  }

  // ---- render ----
  let body: JSX.Element;
  if (view === 'focus' && b.state !== 'error') {
    body = <TodayFocus b={b} />;
  } else if (b.state === 'error') {
    body = (
      <EmptyState
        icon="alert"
        title={t('today.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void b.load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (!board || !data || !today) {
    body = <TodaySkeleton />;
  } else {
    const dragged = dragId ? b.byId.get(dragId) : null;
    const draggedPlace = dragged ? placeOf(board, dragged.id) : null;
    body = (
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragId(null)}
        autoScroll={AUTO_SCROLL}
        accessibility={{ screenReaderInstructions: { draggable: t('plan.dragHelp') } }}
      >
        <div className={dragId ? 'plan-board is-dragging' : 'plan-board'} aria-label={t('plan.board')} role="region">
          {!desktop && (
            <DayStrip days={keys.map((k) => ({ key: k, label: nameOf(k), count: countOf(k) }))} active={activeCol} dragging={!!dragId} onSelect={setActiveCol} />
          )}
          <div className="plan-cols">{desktop ? keys.map(column) : column(keys.includes(activeCol) ? activeCol : TODAY)}</div>
          <DragOverlay dropAnimation={null}>
            {dragged ? (
              <PlanCardFace
                task={dragged}
                kind="mine"
                now={data.now}
                project={b.projectName(dragged.project_id)}
                rank={draggedPlace?.section === 'top' ? board.today.top.findIndex((x) => x.id === dragged.id) + 1 : undefined}
                overlay
              />
            ) : null}
          </DragOverlay>
        </div>
      </DndContext>
    );
  }

  const moving = move.id ? b.byId.get(move.id) : null;
  const closeMove = () => setMove((m) => ({ ...m, open: false }));
  return (
    <PageShell title={t('nav.today')} eyebrow={todayLabel()} wide>
      <div className="fc-view-switch">
        <SegmentedControl
          touch
          label={t('focus.view')}
          value={view}
          onChange={setView}
          options={[
            { value: 'focus', label: t('focus.viewFocus') },
            { value: 'plan', label: t('focus.viewPlan') },
          ]}
        />
      </div>
      {b.isOwner && view === 'plan' && <InboxChip />}
      {b.isOwner && b.goal && <GoalLine month={b.goal.month} goal={b.goal.row} mutate={b.mutate} onSaved={(row) => b.setGoal((g) => (g ? { ...g, row } : g))} />}
      {body}
      {today && (
        <MoveSheet
          open={move.open}
          mode={move.mode}
          taskTitle={moving?.title ?? ''}
          targets={keys.map((k) => ({ key: k, name: nameOf(k), sub: subOf(k) }))}
          current={moving && board ? (placeOf(board, moving.id)?.col ?? null) : null}
          minDate={today}
          defaultDate={moving?.do_on && moving.do_on > addDays(today, 6) ? moving.do_on : addDays(today, 7)}
          onPick={(k) => {
            closeMove();
            if (moving) void b.moveTo(moving, k);
          }}
          onPickDate={(day) => {
            closeMove();
            if (moving) void b.moveTo(moving, LATER, day);
          }}
          onClose={closeMove}
        />
      )}
      {b.me && (
        <TaskSheet
          open={b.sheet.open}
          task={b.shownTask}
          defaults={b.sheetDefaults}
          access={b.sheetAccess}
          members={b.membersOf(b.shownTask?.project_id ?? null)}
          ownerId={b.isOwner ? b.me.id : null}
          meId={b.me.id}
          isOwner={b.me.is_owner}
          people={b.people}
          names={b.names}
          projects={b.targets}
          projectName={b.shownTask ? (b.projectName(b.shownTask.project_id) ?? t('board.personal')) : null}
          onClose={b.closeSheet}
          onSave={b.saveTask}
        />
      )}
    </PageShell>
  );
}
