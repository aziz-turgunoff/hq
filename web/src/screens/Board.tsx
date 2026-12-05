import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  closestCorners,
  defaultDropAnimationSideEffects,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
  type Over,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { STAGES, type Stage } from '../../../shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ProjectCard, SortableProjectCard } from '../components/ProjectCard';
import { ProjectSheet, type ProjectDraft } from '../components/ProjectSheet';
import type { ChangedFields } from '../lib/board';
import { t } from '../i18n';
import { useAuth } from '../lib/auth';
import {
  canEditProject,
  groupByStage,
  matchesFilter,
  sharedCofounder,
  topCofounder,
  visibleStages,
  type BoardFilter,
  type StageGroups,
} from '../lib/board';
import {
  createProject,
  deleteProject,
  listPeopleBasic,
  listProjects,
  moveProject,
  subscribeProjects,
  updateProject,
  type BoardProject,
  type ProjectPatch,
} from '../lib/data';
import { cancelPendingDelete, commitPendingDelete, schedulePendingDelete, usePendingDeletes } from '../lib/pendingDeletes';
import { between, placeAt } from '../lib/position';
import { stageColor, stageLabel } from '../lib/stages';
import { haptic } from '../lib/telegram';
import { Button, Chip, EmptyState, IconButton, PageShell, Skeleton, useIsDesktop, useReducedMotion, useToast } from '../ui';

export { stageColor, stageLabel };

type Items = Record<Stage, string[]>;
const COL = 'col:';
const colId = (s: Stage) => `${COL}${s}`;

/**
 * Mouse and pen only: a short drag (6 px) picks a card up. Touch goes to the TouchSensor
 * (long-press), so a finger can still scroll the page; a plain PointerSensor would also claim
 * touch pointers and fight the scroll.
 */
class MousePointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: e }: ReactPointerEvent) => e.isPrimary && e.button === 0 && e.pointerType !== 'touch',
    },
  ];
}

/** Cards win over the column they sit in; outside every droppable, the closest one. */
const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  if (within.length) {
    const card = within.find((c) => !String(c.id).startsWith(COL) && c.id !== args.active.id);
    if (card) return [card];
    const col = within.find((c) => String(c.id).startsWith(COL));
    return col ? [col] : within.slice(0, 1);
  }
  return closestCorners(args);
};

function isBelow(active: Active, over: Over): boolean {
  const r = active.rect.current.translated;
  return !!r && r.top + r.height / 2 > over.rect.top + over.rect.height / 2;
}

function firstName(name: string | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}

interface DropHint {
  stage: Stage;
  overId: string | null;
  after: boolean;
}

function Column({
  stage,
  ids,
  byId,
  dragging,
  hint,
  renderCard,
}: {
  stage: Stage;
  ids: string[];
  byId: Map<string, BoardProject>;
  dragging: boolean;
  hint: DropHint | null;
  renderCard: (p: BoardProject, hint: 'before' | 'after' | null) => JSX.Element;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: colId(stage), data: { stage } });
  const targeted = hint ? hint.stage === stage : isOver;
  return (
    <section
      ref={setNodeRef}
      className={['board-column', ids.length === 0 && 'is-empty', dragging && targeted && 'is-target'].filter(Boolean).join(' ')}
      aria-label={stageLabel(stage)}
      data-stage={stage}
    >
      <header className="board-column-head">
        <span className="board-dot" style={{ background: stageColor(stage) }} />
        <h2 className="board-column-name">{stageLabel(stage)}</h2>
        <span className="board-count">{ids.length}</span>
      </header>
      <div className="board-column-body">
        <SortableContext id={stage} items={ids} strategy={verticalListSortingStrategy}>
          {ids.map((id) => {
            const p = byId.get(id);
            if (!p) return null;
            const h = hint && hint.stage === stage && hint.overId === id ? (hint.after ? 'after' : 'before') : null;
            return renderCard(p, h);
          })}
        </SortableContext>
        {ids.length === 0 && <p className="board-column-empty">{dragging ? t('board.dropEmpty') : t('board.noProjects')}</p>}
      </div>
    </section>
  );
}

function SkeletonColumn({ stage }: { stage: Stage }) {
  return (
    <section className="board-column" aria-label={stageLabel(stage)}>
      <header className="board-column-head">
        <span className="board-dot" style={{ background: stageColor(stage) }} />
        <h2 className="board-column-name">{stageLabel(stage)}</h2>
      </header>
      <div className="board-column-body">
        <Skeleton height={64} radius={12} />
        <Skeleton height={64} radius={12} />
      </div>
    </section>
  );
}

/** Loading layout: stacked sections on phones, horizontal columns from 900 px (CSS only). */
export function BoardColumns() {
  return (
    <div className="board">
      <div className="board-scroller">
        {STAGES.filter((s) => s !== 'review').map((s) => (
          <SkeletonColumn key={s} stage={s} />
        ))}
      </div>
    </div>
  );
}

const itemsOf = (g: StageGroups): Items => Object.fromEntries(STAGES.map((s) => [s, g[s].map((p) => p.id)])) as Items;

function containerOf(items: Items, id: string): Stage | null {
  if (id.startsWith(COL)) return id.slice(COL.length) as Stage;
  return STAGES.find((s) => items[s].includes(id)) ?? null;
}

export default function Board() {
  const { me, isOwner } = useAuth();
  const toast = useToast();
  const desktop = useIsDesktop();
  const reduced = useReducedMotion();

  const [projects, setProjects] = useState<BoardProject[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [filter, setFilter] = useState<BoardFilter>('all');
  // App-wide, so a delete waiting for its Undo stays hidden when the board remounts.
  const { hidden, settled } = usePendingDeletes();
  const [sheet, setSheet] = useState<{ open: boolean; id: string | null; stage: Stage }>({ open: false, id: null, stage: 'idea' });
  const [confirm, setConfirm] = useState<BoardProject | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dragItems, setDragItems] = useState<Items | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);

  // ---- loading: on mount, on focus / visible, on realtime events, after our own writes ----
  const pending = useRef(0); // writes in flight; a load waits for them
  const epoch = useRef(0); // bumped per write; a load that started before it is discarded
  const stale = useRef(false); // a load was skipped and should run when writes/drag finish
  const dragging = useRef(false);
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);

  const load = useCallback(async (force = false) => {
    if (pending.current > 0 || dragging.current) {
      stale.current = true;
      return;
    }
    const now = Date.now();
    if (!force && now - lastLoad.current < 1500) return; // focus + visibilitychange arrive together
    lastLoad.current = now;
    stale.current = false;
    const seq = ++loadSeq.current;
    const at = epoch.current;
    try {
      const rows = await listProjects();
      if (seq !== loadSeq.current) return;
      if (at !== epoch.current || dragging.current) {
        stale.current = true; // a write or drag began meanwhile; reload once it settles
        return;
      }
      hasData.current = true;
      setProjects(rows);
      setLoadError(false);
    } catch {
      if (seq === loadSeq.current && !hasData.current) setLoadError(true);
    }
  }, []);

  const settle = useCallback(() => {
    if (pending.current === 0 && !dragging.current) void load(true);
  }, [load]);

  const mutate = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      pending.current += 1;
      epoch.current += 1;
      try {
        return await fn();
      } finally {
        pending.current -= 1;
        settle();
      }
    },
    [settle],
  );

  useEffect(() => {
    void load(true);
    const onBack = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    const unsubscribe = subscribeProjects(() => void load(true));
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
      unsubscribe();
    };
  }, [load]);

  // A delete was sent (or failed): refetch so the board matches the database.
  const firstSettled = useRef(settled);
  useEffect(() => {
    if (settled !== firstSettled.current) void load(true);
  }, [settled, load]);

  useEffect(() => {
    listPeopleBasic()
      .then((ps) => setNames(new Map(ps.map((p) => [p.id, p.name]))))
      .catch(() => {}); // names only label the shared marker; the board works without them
  }, []);

  // ---- derived board ----
  const ownerId = isOwner && me ? me.id : null;
  const live = useMemo(() => (projects ?? []).filter((p) => !hidden.has(p.id)), [projects, hidden]);
  const byId = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p])), [projects]);
  const full = useMemo(() => groupByStage(live), [live]);
  const shown = useMemo(
    () => groupByStage(ownerId ? live.filter((p) => matchesFilter(p, filter, ownerId)) : live),
    [live, filter, ownerId],
  );
  const baseItems = useMemo(() => itemsOf(shown), [shown]);
  const items = dragItems ?? baseItems;
  // From the board at rest, so a column never appears or vanishes mid-drag.
  const stages = visibleStages(shown);

  const top = ownerId ? topCofounder(live, ownerId) : null;
  const topName = top ? firstName(names.get(top)) : '';
  const sharedWith = (p: BoardProject): string | null => {
    if (!ownerId) return null;
    const c = sharedCofounder(p, ownerId);
    return c === null ? null : firstName(names.get(c));
  };
  const canCreate = !!me && (me.is_owner || me.can_create_projects);

  // ---- drag and drop ----
  const sensors = useSensors(
    useSensor(MousePointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );
  const justDropped = useRef(0);
  const suppressClick = useCallback(() => performance.now() - justDropped.current < 300, []);
  const crossMoved = useRef(false);
  const lastOverStage = useRef<Stage | null>(null);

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
    dragging.current = false;
    justDropped.current = performance.now();
    lastOverStage.current = null;
    setActiveId(null);
    setDragItems(null);
    setHint(null);
    if (stale.current) settle();
  }

  function onDragStart({ active }: DragStartEvent) {
    dragging.current = true;
    setActiveId(String(active.id));
    setDragItems(baseItems);
    lastOverStage.current = containerOf(baseItems, String(active.id));
    haptic('light');
  }

  function onDragOver({ active, over }: DragOverEvent) {
    if (!over || !dragItems) return;
    const to = containerOf(dragItems, String(over.id));
    if (to && to !== lastOverStage.current) {
      lastOverStage.current = to;
      haptic('selection');
    }
    // Phones: cards stay put across sections (moving one would shift every section below it
    // under the finger); the target section lights up and the drop decides. Laptops: the card
    // moves between columns live.
    if (!desktop || crossMoved.current) return;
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
        ? { stage: to, overId: String(over.id).startsWith(COL) ? null : String(over.id), after: isBelow(active, over) }
        : null;
    if (next?.stage !== hint?.stage || next?.overId !== hint?.overId || next?.after !== hint?.after) setHint(next);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    const id = String(active.id);
    const snapshot = dragItems;
    endDrag();
    if (!over || !snapshot) return;
    let to = containerOf(snapshot, id);
    const overStage = containerOf(snapshot, String(over.id));
    if (!to || !overStage) return;
    let list: string[];
    if (overStage !== to) {
      // Phone drop into another section: before/after the card under the finger, else at the end.
      const target = snapshot[overStage].filter((x) => x !== id);
      const oi = target.indexOf(String(over.id));
      const idx = oi >= 0 ? oi + (isBelow(active, over) ? 1 : 0) : target.length;
      list = [...target.slice(0, idx), id, ...target.slice(idx)];
      to = overStage;
    } else {
      list = snapshot[to];
      const oi = list.indexOf(String(over.id));
      const ai = list.indexOf(id);
      if (oi >= 0 && ai >= 0 && oi !== ai) list = arrayMove(list, ai, oi);
    }
    commitMove(id, to, list);
  }

  /** Writes a drop: the card gets a position between its visible neighbours in `list`. */
  function commitMove(id: string, to: Stage, list: string[]) {
    const p = byId.get(id);
    if (!p || !projects) return;
    const i = list.indexOf(id);
    const prevId = list[i - 1];
    const nextId = list[i + 1];
    // Place against the whole column (a filter may hide some cards), not just the visible ones.
    const column = full[to].filter((x) => x.id !== id);
    const at = prevId
      ? column.findIndex((x) => x.id === prevId) + 1
      : nextId
        ? Math.max(0, column.findIndex((x) => x.id === nextId))
        : column.length;
    const original = full[p.stage].findIndex((x) => x.id === id);
    if (p.stage === to && at === original) return; // dropped where it was

    const { position, renumber } = placeAt(
      column.map((x) => ({ id: x.id, position: x.position })),
      at,
    );
    const changes = new Map<string, number>([[id, position], ...renumber.map((r) => [r.id, r.position] as const)]);
    const before = projects;
    setProjects(projects.map((x) => (changes.has(x.id) ? { ...x, stage: to, position: changes.get(x.id)! } : x)));
    void mutate(() => Promise.all([...changes].map(([pid, pos]) => moveProject(pid, to, pos)))).catch(() => {
      setProjects(before);
      haptic('error');
      toast.show({ message: t('board.moveFailed'), tone: 'error', icon: 'alert' });
    });
  }

  // ---- sheet, save, delete ----
  // The sheet and the dialog keep showing their last content during their exit animation.
  const sheetProject = sheet.id ? (byId.get(sheet.id) ?? null) : null;
  const lastSheetProject = useRef<BoardProject | null>(null);
  if (sheetProject) lastSheetProject.current = sheetProject;
  const shownInSheet = sheet.id ? (sheetProject ?? lastSheetProject.current) : null;
  const lastConfirm = useRef<BoardProject | null>(null);
  if (confirm) lastConfirm.current = confirm;

  const openProject = useCallback((p: BoardProject) => setSheet({ open: true, id: p.id, stage: p.stage }), []);
  const closeSheet = () => setSheet((s) => ({ ...s, open: false }));

  /** Create vs update is decided by the sheet, never by whether the row is still loaded. */
  async function save(draft: ProjectDraft, changes: ChangedFields) {
    const id = sheet.id;
    if (id === null) {
      const col = full[draft.stage];
      const saved = await mutate(() =>
        createProject({
          name: draft.name,
          stage: draft.stage,
          description: draft.description,
          next_step: draft.next_step,
          position: between(col.length ? col[col.length - 1].position : null, null), // end of the stage
        }),
      );
      setProjects((ps) => (ps ? [...ps, saved] : [saved]));
      closeSheet();
      return;
    }
    const patch: ProjectPatch = { ...changes };
    if (Object.keys(patch).length === 0) {
      closeSheet(); // nothing edited: nothing to write
      return;
    }
    if (changes.stage) {
      const col = full[changes.stage].filter((x) => x.id !== id);
      patch.position = between(col.length ? col[col.length - 1].position : null, null); // end of the new stage
    }
    // Throws 'not_found' if it was deleted elsewhere; the sheet says so, nothing is recreated.
    const saved = await mutate(() => updateProject(id, patch));
    setProjects((ps) => ps?.map((x) => (x.id === saved.id ? saved : x)) ?? ps);
    closeSheet();
  }

  /**
   * Hides the project at once and offers Undo. The DELETE is sent when the toast closes without
   * Undo, or straight away if the page is hidden or closed (lib/pendingDeletes.ts). The state is
   * app-wide, so switching tabs during the 5 s neither shows a ghost card nor loses the delete.
   */
  function confirmDelete() {
    const p = confirm;
    setConfirm(null);
    if (!p) return;
    closeSheet();
    haptic('success');
    schedulePendingDelete(p.id, {
      commit: () => deleteProject(p.id),
      onError: () => toast.show({ message: t('board.deleteFailed'), tone: 'error', icon: 'alert' }),
      onFlush: () => toast.dismiss(),
    });
    toast.show({
      message: t('board.deleted', { name: p.name }),
      icon: 'trash',
      duration: 5000,
      action: { label: t('common.undo'), onAction: () => void cancelPendingDelete(p.id) },
      onClose: (reason) => {
        if (reason !== 'action') void commitPendingDelete(p.id);
      },
    });
  }

  // ---- render ----
  const total = live.length;
  const header = {
    title: t('nav.board'),
    subtitle: projects && total > 0 ? t('board.count', { n: total }) : t('board.emptyHint'),
    actions: canCreate ? (
      <IconButton icon="plus" label={t('board.new')} variant="tinted" onClick={() => setSheet({ open: true, id: null, stage: 'idea' })} />
    ) : undefined,
  };

  let body: JSX.Element;
  if (projects === null && loadError) {
    body = (
      <EmptyState
        icon="alert"
        title={t('board.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (projects === null) {
    body = <BoardColumns />;
  } else {
    const active = activeId ? byId.get(activeId) : null;
    body = (
      <>
        {ownerId && total > 0 && (
          <div className="board-filters" role="group" aria-label={t('board.filterLabel')}>
            <Chip selected={filter === 'all'} onClick={() => setFilter('all')}>
              {t('board.filterAll')}
            </Chip>
            <Chip selected={filter === 'shared'} onClick={() => setFilter('shared')}>
              {topName ? t('board.filterShared', { name: topName }) : t('board.filterSharedAny')}
            </Chip>
            <Chip selected={filter === 'mine'} onClick={() => setFilter('mine')}>
              {t('board.filterMine')}
            </Chip>
          </div>
        )}
        {total > 0 && filter !== 'all' && stages.every((s) => shown[s].length === 0) && (
          <p className="board-filter-empty">{t('board.filterEmpty')}</p>
        )}
        <DndContext
          sensors={sensors}
          collisionDetection={collision}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragMove={onDragMove}
          onDragEnd={onDragEnd}
          onDragCancel={endDrag}
          autoScroll={{ threshold: { x: 0.15, y: 0.12 }, acceleration: 14 }}
          accessibility={{ screenReaderInstructions: { draggable: t('board.dragHelp') } }}
        >
          <div className={activeId ? 'board is-dragging' : 'board'}>
            <div className="board-scroller">
              {stages.map((s) => (
                <Column
                  key={s}
                  stage={s}
                  ids={items[s]}
                  byId={byId}
                  dragging={!!activeId}
                  hint={hint}
                  renderCard={(p, h) => (
                    <SortableProjectCard
                      key={p.id}
                      project={p}
                      sharedWith={sharedWith(p)}
                      canDrag={canEditProject(p, me)}
                      onOpen={openProject}
                      suppressClick={suppressClick}
                      dropHint={h}
                    />
                  )}
                />
              ))}
            </div>
          </div>
          <DragOverlay dropAnimation={dropAnimation}>
            {active ? <ProjectCard project={active} sharedWith={sharedWith(active)} overlay /> : null}
          </DragOverlay>
        </DndContext>
        {total === 0 && <p className="board-foot">{t('board.emptyFoot')}</p>}
      </>
    );
  }

  return (
    <PageShell {...header} wide>
      {body}
      <ProjectSheet
        open={sheet.open}
        project={shownInSheet}
        defaultStage={sheet.stage}
        canEdit={shownInSheet ? canEditProject(shownInSheet, me) : canCreate}
        onClose={closeSheet}
        onSave={save}
        onDelete={() => shownInSheet && setConfirm(shownInSheet)}
      />
      <ConfirmDialog
        open={confirm !== null}
        title={t('project.confirmTitle', { name: (confirm ?? lastConfirm.current)?.name ?? '' })}
        message={t('project.confirmText')}
        confirmLabel={t('project.confirmDelete')}
        onConfirm={confirmDelete}
        onCancel={() => setConfirm(null)}
      />
    </PageShell>
  );
}
