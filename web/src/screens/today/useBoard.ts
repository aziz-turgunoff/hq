// Data and actions behind the Today board (spec §5.2–§5.5). Keeps the v1 Today load guards: writes
// in flight hold loads (mutate), an older response never replaces a newer one (loadSeq), refetch
// on focus / visibility and after a pending delete settles, and tasks hidden by a pending delete
// are filtered out. Placement is planBoard (lib/plan.ts); writes go through setDoOn / takeTask /
// createTask / updateTask, then the refetch.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { tashkentDay } from '../../../../shared/rank';
import type { DateString, Goal, Task } from '../../../../shared/types';
import { t } from '../../i18n';
import { useAuth } from '../../lib/auth';
import { canEditProject } from '../../lib/board';
import {
  allowPartial,
  createTask,
  getGoal,
  listMyTaskProjects,
  listPeopleBasic,
  listProjects,
  listTasks,
  setDoOn,
  takeTask,
  updateTask,
  type BoardProject,
  type PersonBasic,
} from '../../lib/data';
import { usePendingDeletes } from '../../lib/pendingDeletes';
import { planBoard, type PlanBoard } from '../../lib/plan';
import { canSetDoOn, endPosition, groupByStatus, restrictPatch, taskAccess, type TaskFormValues, type TaskPatch, type Viewer } from '../../lib/tasks';
import { haptic } from '../../lib/telegram';
import { monthStart } from '../../lib/today';
import { useToast } from '../../ui';
import { LATER, NONE, TODAY, colKeys, colName, dayOf, dropKeepsPlace, neighbourDay, placeOf, type ColKey } from './columns';

/** Tasks fetched per query: far above what one person holds, and a bound on the response. */
const TASK_CAP = 500;

export type LoadState = 'loading' | 'ready' | 'error';

export interface Loaded {
  tasks: Task[];
  projects: BoardProject[];
  /** Projects of my tasks (names for task-only friends who cannot list projects). */
  myProjects: { id: string; name: string }[];
  now: Date;
}

const uniq = (lists: Task[][]): Task[] => {
  const seen = new Map<string, Task>();
  for (const l of lists) for (const x of l) if (!seen.has(x.id)) seen.set(x.id, x);
  return [...seen.values()];
};

export function useBoard() {
  const { me, isOwner } = useAuth();
  const toast = useToast();
  const { hidden, settled } = usePendingDeletes();
  const [data, setData] = useState<Loaded | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [people, setPeople] = useState<PersonBasic[]>([]);
  const [goal, setGoal] = useState<{ month: string; row: Goal | null } | null>(null);
  const [sheet, setSheet] = useState<{ open: boolean; id: string | null; day: DateString | null }>({ open: false, id: null, day: null });

  // ---- loading: writes in flight hold loads; an older response never replaces a newer one ----
  const pending = useRef(0);
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);
  /** The refetch started when the last write settled (null while other writes are in flight). */
  const reload = useRef<Promise<Loaded | null> | null>(null);
  const meId = me?.id;

  const load = useCallback(
    async (force = false): Promise<Loaded | null> => {
      if (!meId) return null;
      if (pending.current > 0) return null; // mutate() reloads when the write settles
      const at = Date.now();
      if (!force && at - lastLoad.current < 1500) return null;
      lastLoad.current = at;
      const seq = ++loadSeq.current;
      try {
        const now = new Date();
        const month = monthStart(now);
        const [tasks, projects, myProjects, g] = await Promise.all([
          isOwner
            ? Promise.all([
                listTasks({ assignee: meId, open: true, limit: TASK_CAP }),
                listTasks({ createdBy: meId, open: true, limit: TASK_CAP }),
                // Unassigned project tasks anyone made go on his board (spec §5.2).
                listTasks({ unassigned: true, open: true, limit: TASK_CAP }),
              ]).then(uniq)
            : listTasks({ assignee: meId, open: true, limit: TASK_CAP }),
          // The owner's ranking needs every project's stage, so a failure fails the load; for
          // others the project list only adds names and is optional.
          isOwner ? listProjects() : listProjects().catch(() => [] as BoardProject[]),
          isOwner ? Promise.resolve([]) : listMyTaskProjects().catch(() => []),
          // A goal that cannot be read hides its line instead of failing the screen.
          isOwner ? getGoal(month).then((row) => ({ month, row })).catch(() => null) : Promise.resolve(null),
        ]);
        if (seq !== loadSeq.current) return null;
        hasData.current = true;
        const loaded = { tasks, projects, myProjects, now };
        setData(loaded);
        setGoal(g);
        setState('ready');
        return loaded;
      } catch {
        if (seq === loadSeq.current && !hasData.current) setState('error');
        return null;
      }
    },
    [meId, isOwner],
  );

  const mutate = useCallback(
    async <T>(fn: () => Promise<T>): Promise<T> => {
      pending.current += 1;
      loadSeq.current += 1; // a load already in flight is now stale: its response is dropped
      try {
        return await fn();
      } finally {
        pending.current -= 1;
        reload.current = pending.current === 0 ? load(true) : null;
      }
    },
    [load],
  );

  useEffect(() => {
    void load(true);
    const onBack = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [load]);

  const firstSettled = useRef(settled);
  useEffect(() => {
    if (settled !== firstSettled.current) void load(true);
  }, [settled, load]);

  useEffect(() => {
    listPeopleBasic()
      .then((ps) => setPeople([...ps].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {}); // names label assignees; the screen works without them
  }, []);

  // ---- derived ----
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  const projectById = useMemo(() => new Map((data?.projects ?? []).map((p) => [p.id, p])), [data]);
  /** Project tag text; null for personal tasks (no tag). */
  const projectName = useCallback(
    (pid: string | null): string | null => (pid === null ? null : (projectById.get(pid)?.name ?? data?.myProjects.find((p) => p.id === pid)?.name ?? null)),
    [projectById, data],
  );
  const viewer: Viewer | null = useMemo(() => (me ? { id: me.id, is_owner: me.is_owner } : null), [me]);
  const stageOf = useCallback((pid: string | null) => (pid ? (projectById.get(pid)?.stage ?? null) : null), [projectById]);
  const boardOf = useCallback(
    (tasks: readonly Task[], now: Date): PlanBoard | null =>
      meId ? planBoard({ tasks: tasks.filter((x) => !hidden.has(x.id)), meId, isOwner, stageOf, now }) : null,
    [meId, isOwner, stageOf, hidden],
  );
  const board = useMemo(() => (data ? boardOf(data.tasks, data.now) : null), [data, boardOf]);
  const today = data ? tashkentDay(data.now) : null;

  const membersOf = useCallback((pid: string | null) => (pid ? (projectById.get(pid)?.members ?? []) : []), [projectById]);
  const byId = useMemo(() => new Map((data?.tasks ?? []).map((x) => [x.id, x])), [data]);
  const accessOf = useCallback((task: Task) => taskAccess(task, viewer, membersOf(task.project_id)), [viewer, membersOf]);
  const canDrag = useCallback((task: Task) => canSetDoOn(task, viewer), [viewer]);
  const targets = useMemo(() => (data?.projects ?? []).filter((p) => canEditProject(p, me)).sort((a, b) => a.name.localeCompare(b.name)), [data, me]);

  const dataRef = useRef(data);
  dataRef.current = data;
  const patchLocal = (id: string, patch: Partial<Task>) =>
    setData((d) => (d ? { ...d, tasks: d.tasks.map((x) => (x.id === id ? { ...x, ...patch } : x)) } : d));

  // ---- moving: drag, "Move to…", Later's date ----
  /**
   * Plans `task` for column `key` (spec §5.4): a day sets do_on, No date clears it, Later uses
   * `pickedDay`. Only do_on is written, and nothing at all when the card is dropped on the column it
   * already sits in, Today included (dropKeepsPlace). Afterwards (on the refetched board) a top-3
   * card dropped on Today or No date that is still ranked says so; a No-date drop that lands in a
   * dated column by its due date names that column.
   */
  async function moveTo(task: Task, key: ColKey, pickedDay?: DateString) {
    const d = dataRef.current;
    if (!d || !canSetDoOn(task, viewer)) return;
    if (key === LATER && !pickedDay) return;
    const todayDay = tashkentDay(d.now);
    const from = board ? placeOf(board, task.id) : null;
    const day = key === LATER ? pickedDay! : dayOf(key, todayDay);
    const sameDay = dropKeepsPlace(from, key);
    let tasks = d.tasks;
    let now = d.now;
    if (task.do_on !== day && !sameDay) {
      const prev = task.do_on;
      patchLocal(task.id, { do_on: day });
      try {
        const saved = await mutate(() => setDoOn(task.id, day));
        patchLocal(saved.id, saved);
        const fresh = reload.current ? await reload.current : null;
        tasks = fresh?.tasks ?? d.tasks.map((x) => (x.id === saved.id ? saved : x));
        now = fresh?.now ?? d.now;
        haptic('success');
      } catch {
        patchLocal(task.id, { do_on: prev });
        haptic('error');
        toast.show({ message: t('plan.moveFailed'), tone: 'error', icon: 'alert' });
        return;
      }
    }
    const after = boardOf(tasks, now);
    const at = after ? placeOf(after, task.id) : null;
    if ((key === TODAY || key === NONE) && from?.section === 'top' && at?.section === 'top') {
      toast.show({ message: t('plan.staysTop3'), icon: 'info', duration: 4000 });
    } else if (key === NONE && at && at.col !== NONE) {
      toast.show({ message: t('plan.backTo', { column: colName(at.col, tashkentDay(now)) }), icon: 'calendar', duration: 4000 });
    }
  }

  /** Alt+Arrow on a card: one day earlier or later. Past the ends of the day strip it does nothing. */
  async function moveByKey(task: Task, dir: -1 | 1) {
    if (!board) return;
    const key = neighbourDay(colKeys(board), placeOf(board, task.id)?.col ?? null, dir);
    if (key) await moveTo(task, key);
  }

  /** "Take it": the unassigned project task becomes mine and behaves like my other tasks. */
  async function take(task: Task) {
    if (!meId) return;
    patchLocal(task.id, { assignee_id: meId });
    try {
      const saved = await mutate(() => takeTask(task.id, meId));
      patchLocal(saved.id, saved);
      haptic('success');
    } catch {
      patchLocal(task.id, { assignee_id: task.assignee_id });
      haptic('error');
      toast.show({ message: t('plan.takeFailed'), tone: 'error', icon: 'alert' });
    }
  }

  // ---- the task sheet: open a card, or "+ Add" a personal task planned for a day ----
  const openTask = (id: string) => setSheet({ open: true, id, day: null });
  const openNew = (day: DateString) => setSheet({ open: true, id: null, day });
  const closeSheet = () => setSheet((s) => ({ ...s, open: false }));

  // The sheet keeps its last task during the exit animation.
  const sheetTask = sheet.id ? (byId.get(sheet.id) ?? null) : null;
  const lastSheetTask = useRef<Task | null>(null);
  if (sheetTask) lastSheetTask.current = sheetTask;
  const shownTask = sheet.id ? (sheetTask ?? lastSheetTask.current) : null;
  const sheetAccess = shownTask ? accessOf(shownTask) : taskAccess({ project_id: null, assignee_id: null }, viewer, []);
  const sheetDefaults = shownTask
    ? { project_id: shownTask.project_id, status: shownTask.status }
    : { project_id: null, status: 'todo' as const, do_on: sheet.day ?? '' };

  /** Position at the end of `status` in a project (or the personal bucket), as the Project page does. */
  async function endIn(projectId: string | null, status: Task['status'], exclude: string | null): Promise<number> {
    const ts = await listTasks(projectId ? { projectId } : { personal: true });
    return endPosition(groupByStatus(ts.filter((x) => x.id !== exclude))[status]);
  }

  async function saveTask(draft: TaskFormValues, changes: TaskPatch) {
    if (sheet.id === null) {
      const assignee = draft.project_id === null ? (meId ?? null) : draft.assignee_id;
      // do_on only when the new task is one I may plan (mine, or my personal one).
      const plannable = canSetDoOn({ project_id: draft.project_id, assignee_id: assignee }, viewer);
      const position = await endIn(draft.project_id, draft.status, null);
      // A 'partial' result means the task is saved but its day was refused: keep it, say so.
      const { saved, partial } = await allowPartial(
        mutate(() =>
          createTask({
            project_id: draft.project_id,
            title: draft.title,
            notes: draft.notes,
            area: draft.area,
            status: draft.status,
            assignee_id: assignee,
            visibility: draft.visibility,
            due_date: draft.due_date || null,
            // Only when a time is chosen, so a date-only task sends exactly what it always did.
            ...(draft.due_date && draft.due_time ? { due_time: draft.due_time, remind_minutes: draft.remind_minutes } : {}),
            do_on: plannable ? draft.do_on || null : null,
            repeat_rule: draft.repeat_rule || null,
            money_flag: draft.money_flag,
            waiting_flag: draft.waiting_flag,
            position,
          }),
        ),
      );
      if (partial) toast.show({ message: t('task.savedNoDay'), icon: 'alert' });
      if (saved) setData((d) => (d ? { ...d, tasks: [...d.tasks, saved] } : d)); // else mutate()'s reload brings it
      haptic('success');
      closeSheet();
      return;
    }
    const task = shownTask;
    if (!task) throw new Error('task not loaded');
    // A friend's save can only carry what tasks_guard lets them write.
    const patch = restrictPatch(changes, accessOf(task));
    if (Object.keys(patch).length === 0) {
      closeSheet();
      return;
    }
    if (patch.project_id !== undefined) {
      if (patch.project_id === null) patch.assignee_id = meId ?? null; // personal = the owner's own
      patch.position = await endIn(patch.project_id, patch.status ?? task.status, task.id);
    } else if (patch.status) {
      patch.position = await endIn(task.project_id, patch.status, task.id);
    }
    const { saved, partial } = await allowPartial(mutate(() => updateTask(task.id, patch)));
    if (partial) toast.show({ message: t('task.savedNoDay'), icon: 'alert' });
    if (saved) setData((d) => (d ? { ...d, tasks: d.tasks.map((x) => (x.id === saved.id ? saved : x)) } : d));
    haptic('success');
    closeSheet();
  }

  /**
   * Moves a task to `to` from the focus screen (the done circle and its Undo). The change shows at once
   * and is rolled back if the write fails; the refetch after the write brings the next occurrence of a
   * repeating task.
   */
  async function setStatus(task: Task, to: Task['status']): Promise<boolean> {
    patchLocal(task.id, { status: to });
    try {
      const position = await endIn(task.project_id, to, task.id);
      const saved = await mutate(() => updateTask(task.id, { status: to, position }));
      patchLocal(saved.id, saved);
      haptic('success');
      return true;
    } catch {
      patchLocal(task.id, { status: task.status });
      haptic('error');
      toast.show({ message: t('focus.doneFailed'), tone: 'error', icon: 'alert' });
      return false;
    }
  }

  /** Ticks a task done and offers Undo, which puts it back to the status it had. */
  async function completeTask(task: Task) {
    const before = task.status;
    if (before === 'done') return;
    if (!(await setStatus(task, 'done'))) return;
    toast.show({
      message: t('focus.completed'),
      icon: 'check',
      duration: 6000,
      action: { label: t('focus.undo'), onAction: () => void setStatus({ ...task, status: 'done' }, before) },
    });
  }

  return {
    me,
    isOwner,
    state,
    data,
    board,
    today,
    goal,
    setGoal,
    people,
    names,
    targets,
    projectName,
    membersOf,
    byId,
    canDrag,
    load,
    mutate,
    moveTo,
    moveByKey,
    take,
    sheet,
    shownTask,
    sheetAccess,
    sheetDefaults,
    openTask,
    openNew,
    closeSheet,
    saveTask,
    completeTask,
  };
}
