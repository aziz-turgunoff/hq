// Project page (spec §5.1), pushed over the Board at #/project/<id>: name, stage, next step,
// description, members, tasks by status with drag between statuses, and (owner and co-founder
// only) the project's money (Task 10, components/ProjectMoney). #/project/personal is the owner's Personal
// bucket: tasks with no project. A friend who holds only "this task" in a project they cannot
// see gets the project's name (hq_my_task_projects) and only their own tasks.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Task, TaskStatus } from '../../../shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Members } from '../components/Members';
import { ProjectMoney } from '../components/ProjectMoney';
import { ProjectSheet, type ProjectDraft } from '../components/ProjectSheet';
import { TaskList } from '../components/TaskList';
import { TaskSheet } from '../components/TaskSheet';
import { t } from '../i18n';
import { useAuth } from '../lib/auth';
import { canEditProject, type ChangedFields } from '../lib/board';
import {
  allowPartial,
  createTask,
  deleteProject,
  deleteTask,
  getProject,
  listMyTaskProjects,
  listPeopleBasic,
  listProjects,
  listTasks,
  moveTask,
  subscribeProjects,
  subscribeTasks,
  updateProject,
  updateTask,
  type BoardProject,
  type PersonBasic,
  type ProjectPatch,
} from '../lib/data';
import { cancelPendingDelete, commitPendingDelete, schedulePendingDelete, usePendingDeletes } from '../lib/pendingDeletes';
import { between } from '../lib/position';
import { clearPendingTask, usePendingTask } from '../lib/openTask';
import { PERSONAL, goBack, isUuid, projectOrigin } from '../lib/router';
import { stageColor, stageLabel } from '../lib/stages';
import {
  canCreateTask,
  endPosition,
  groupByStatus,
  isCofounderOf,
  placeTask,
  restrictPatch,
  taskAccess,
  type TaskFormValues,
  type TaskPatch,
  type Viewer,
} from '../lib/tasks';
import { haptic } from '../lib/telegram';
import { Button, EmptyState, IconButton, ListGroup, ListRow, PageShell, Skeleton, Tag, useToast } from '../ui';

type LoadState = 'loading' | 'ready' | 'notFound' | 'error';

function ProjectSkeleton() {
  return (
    <div className="project-page">
      <div className="project-top">
        <Skeleton height={132} radius={12} />
        <Skeleton height={132} radius={12} />
      </div>
      <Skeleton height={48} radius={12} />
      <Skeleton height={48} radius={12} />
    </div>
  );
}

export default function Project({ id }: { id: string }) {
  const { me, isOwner } = useAuth();
  const toast = useToast();
  const personal = id === PERSONAL;
  // Opened from Today (pushed with from='today'): back returns there instead of to the Board.
  const [origin] = useState(projectOrigin);
  const { hidden, settled } = usePendingDeletes();

  const [project, setProject] = useState<BoardProject | null>(null);
  const [taskOnlyName, setTaskOnlyName] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [people, setPeople] = useState<PersonBasic[]>([]);
  /** Projects a task may move to; loaded when an editable task sheet first opens. */
  const [targets, setTargets] = useState<BoardProject[] | null>(null);
  const [taskSheet, setTaskSheet] = useState<{ open: boolean; id: string | null; status: TaskStatus }>({ open: false, id: null, status: 'todo' });
  const [projectSheet, setProjectSheet] = useState(false);
  const [confirm, setConfirm] = useState(false);

  // ---- loading (same rules as the Board: writes in flight hold loads; older loads are dropped) ----
  const pending = useRef(0);
  const epoch = useRef(0);
  const stale = useRef(false);
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);

  const load = useCallback(
    async (force = false) => {
      if (pending.current > 0) {
        stale.current = true;
        return;
      }
      const now = Date.now();
      if (!force && now - lastLoad.current < 1500) return;
      lastLoad.current = now;
      stale.current = false;
      const seq = ++loadSeq.current;
      const at = epoch.current;
      const current = () => seq === loadSeq.current;
      try {
        if (personal) {
          if (!me?.is_owner) {
            setState('notFound');
            return;
          }
          const ts = await listTasks({ personal: true });
          if (!current()) return;
          if (at !== epoch.current) return void (stale.current = true);
          hasData.current = true;
          setTasks(ts);
          setState('ready');
          return;
        }
        if (!isUuid(id)) {
          // A malformed id in a link: PostgREST would answer 22P02, which is "no such project".
          setState('notFound');
          return;
        }
        const [p, ts] = await Promise.all([getProject(id), listTasks({ projectId: id })]);
        if (!current()) return;
        if (at !== epoch.current) return void (stale.current = true);
        if (!p && ts.length === 0) {
          setState('notFound');
          return;
        }
        if (!p) {
          const mine = await listMyTaskProjects().catch(() => []);
          if (!current()) return;
          setTaskOnlyName(mine.find((x) => x.id === id)?.name ?? null);
        }
        hasData.current = true;
        setProject(p);
        setTasks(ts);
        setState('ready');
      } catch {
        if (current() && !hasData.current) setState('error');
      }
    },
    [id, personal, me?.is_owner],
  );

  const settle = useCallback(() => {
    if (pending.current === 0) void load(true);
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
    const offTasks = subscribeTasks(() => void load(true));
    const offProjects = subscribeProjects(() => void load(true));
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
      offTasks();
      offProjects();
    };
  }, [load]);

  const firstSettled = useRef(settled);
  useEffect(() => {
    if (settled !== firstSettled.current) void load(true);
  }, [settled, load]);

  useEffect(() => {
    listPeopleBasic()
      .then((ps) => setPeople([...ps].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {}); // names label assignees and comments; the page works without them
  }, []);

  // ---- derived ----
  const viewer: Viewer | null = me ? { id: me.id, is_owner: me.is_owner } : null;
  const members = project?.members ?? [];
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  const live = useMemo(() => tasks.filter((x) => !hidden.has(x.id)), [tasks, hidden]);
  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x])), [tasks]);
  const here = personal ? null : id;
  const canEditP = !!project && canEditProject(project, me);
  const canCreate = canCreateTask(here, viewer, members) && (personal || !!project);
  const ownerId = isOwner && me ? me.id : null;
  const showMoney = !!project && !!me && (me.is_owner || isCofounderOf(members, me.id));
  const openCount = live.filter((x) => x.status !== 'done').length;
  const projectGone = !personal && hidden.has(id);

  const accessOf = useCallback((task: Task) => taskAccess(task, viewer, members), [viewer?.id, viewer?.is_owner, members]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search palette hand-off: open the asked-for task once this page has its tasks.
  const pendingTask = usePendingTask();
  useEffect(() => {
    // Only the page the hit belongs to consumes it; another project page leaves it alone.
    if (!pendingTask || pendingTask.projectKey !== id || state !== 'ready') return;
    const x = tasks.find((y) => y.id === pendingTask.taskId);
    if (x) setTaskSheet({ open: true, id: x.id, status: x.status });
    clearPendingTask();
  }, [pendingTask, state, tasks, id]);

  // The sheet keeps its last task during the exit animation.
  const sheetTask = taskSheet.id ? (byId.get(taskSheet.id) ?? null) : null;
  const lastSheetTask = useRef<Task | null>(null);
  if (sheetTask) lastSheetTask.current = sheetTask;
  const shownTask = taskSheet.id ? (sheetTask ?? lastSheetTask.current) : null;
  // A new task: owner / co-founder rights here (the + is shown only to them).
  const sheetAccess = shownTask ? accessOf(shownTask) : taskAccess({ project_id: here, assignee_id: null }, viewer, members);

  // Move targets: owner all projects; a co-founder only the ones they co-found (tasks UPDATE policy).
  useEffect(() => {
    if (!taskSheet.open || targets !== null || !sheetAccess.editAll) return;
    listProjects()
      .then((ps) => setTargets(ps.filter((p) => canEditProject(p, me)).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setTargets([]));
  }, [taskSheet.open, targets, sheetAccess.editAll, me]);
  const targetList = targets ?? (project ? [project] : []);

  // ---- tasks: drag, save, delete ----
  function onMove(taskId: string, to: TaskStatus, list: string[]) {
    const task = byId.get(taskId);
    if (!task) return;
    const access = accessOf(task);
    if (!access.fields.has('status')) return;
    const groups = groupByStatus(live);
    const column = groups[to].filter((x) => x.id !== taskId);
    // Place between the neighbours it was dropped between (as on the Board).
    const i = list.indexOf(taskId);
    const prevId = list[i - 1];
    const nextId = list[i + 1];
    const at = prevId
      ? column.findIndex((x) => x.id === prevId) + 1
      : nextId
        ? Math.max(0, column.findIndex((x) => x.id === nextId))
        : column.length;
    if (task.status === to && groups[to].findIndex((x) => x.id === taskId) === at) return; // dropped where it was
    const { position, renumber } = placeTask(
      column.map((x) => ({ id: x.id, position: x.position })),
      at,
      access.editAll,
    );
    const changes = new Map<string, number>([[taskId, position], ...renumber.map((r) => [r.id, r.position] as const)]);
    const before = tasks;
    setTasks(tasks.map((x) => (changes.has(x.id) ? { ...x, status: to, position: changes.get(x.id)! } : x)));
    if (to === 'done' && task.status !== 'done') haptic('success');
    void mutate(() => Promise.all([...changes].map(([tid, pos]) => moveTask(tid, to, pos)))).catch(() => {
      setTasks(before);
      haptic('error');
      toast.show({ message: t('tasks.moveFailed'), tone: 'error', icon: 'alert' });
    });
  }

  const closeTaskSheet = () => setTaskSheet((s) => ({ ...s, open: false }));

  /** Position at the end of `status` in another project (or the personal bucket). */
  async function endIn(projectId: string | null, status: TaskStatus, exclude?: string): Promise<number> {
    const ts = projectId === here ? live : await listTasks(projectId ? { projectId } : { personal: true });
    return endPosition(groupByStatus(ts.filter((x) => x.id !== exclude))[status]);
  }

  const projectNameOf = (pid: string | null) =>
    pid === null ? t('board.personal') : (targetList.find((p) => p.id === pid)?.name ?? project?.name ?? '');

  async function saveTask(draft: TaskFormValues, changes: TaskPatch) {
    const sid = taskSheet.id;
    if (sid === null) {
      const position = await endIn(draft.project_id, draft.status);
      // A 'partial' result means the task is saved but its day was refused: keep it, say so.
      const { saved, partial } = await allowPartial(
        mutate(() =>
          createTask({
            project_id: draft.project_id,
            title: draft.title,
            notes: draft.notes,
            area: draft.area,
            status: draft.status,
            assignee_id: draft.project_id === null ? (me?.id ?? null) : draft.assignee_id,
            visibility: draft.visibility,
            due_date: draft.due_date || null,
            // Only when a time is chosen, so a date-only task sends exactly what it always did.
            ...(draft.due_date && draft.due_time ? { due_time: draft.due_time, remind_minutes: draft.remind_minutes } : {}),
            do_on: draft.do_on || null,
            repeat_rule: draft.repeat_rule || null,
            money_flag: draft.money_flag,
            waiting_flag: draft.waiting_flag,
            position,
          }),
        ),
      );
      if (partial) toast.show({ message: t('task.savedNoDay'), icon: 'alert' });
      if (saved) {
        // (when the read-back failed too, mutate()'s reload brings the task in)
        if (saved.project_id === here) setTasks((ts) => [...ts, saved]);
        else if (!partial) toast.show({ message: t('tasks.movedTo', { name: projectNameOf(saved.project_id) }), icon: 'check' });
      }
      haptic('success');
      closeTaskSheet();
      return;
    }
    const task = byId.get(sid);
    if (!task) throw new Error('task not loaded');
    // A friend's save can only carry status, notes and position (tasks_guard).
    const patch = restrictPatch(changes, accessOf(task));
    if (Object.keys(patch).length === 0) {
      closeTaskSheet();
      return;
    }
    if (patch.project_id !== undefined) {
      if (patch.project_id === null) patch.assignee_id = me?.id ?? null; // personal = the owner's own
      patch.position = await endIn(patch.project_id, patch.status ?? task.status, sid);
    } else if (patch.status) {
      patch.position = await endIn(here, patch.status, sid);
    }
    const { saved, partial } = await allowPartial(mutate(() => updateTask(sid, patch)));
    if (partial) toast.show({ message: t('task.savedNoDay'), icon: 'alert' });
    if (saved) {
      if (saved.project_id !== here) {
        setTasks((ts) => ts.filter((x) => x.id !== sid));
        if (!partial) toast.show({ message: t('tasks.movedTo', { name: projectNameOf(saved.project_id) }), icon: 'check' });
      } else {
        setTasks((ts) => ts.map((x) => (x.id === sid ? saved : x)));
      }
    }
    haptic('success');
    closeTaskSheet();
  }

  /** Hide now, Undo for 5 s, DELETE when the toast closes or the page is left (pendingDeletes). */
  function removeTask() {
    const task = shownTask;
    if (!task) return;
    closeTaskSheet();
    haptic('success');
    schedulePendingDelete(task.id, {
      commit: () => deleteTask(task.id),
      onError: () => toast.show({ message: t('tasks.deleteFailed'), tone: 'error', icon: 'alert' }),
      onFlush: () => toast.dismiss(),
    });
    toast.show({
      message: t('tasks.deleted', { name: task.title }),
      icon: 'trash',
      duration: 5000,
      action: { label: t('common.undo'), onAction: () => void cancelPendingDelete(task.id) },
      onClose: (reason) => {
        if (reason !== 'action') void commitPendingDelete(task.id);
      },
    });
  }

  // ---- project: edit, delete ----
  async function saveProject(_draft: ProjectDraft, changes: ChangedFields) {
    if (!project) return;
    const patch: ProjectPatch = { ...changes };
    if (Object.keys(patch).length === 0) {
      setProjectSheet(false);
      return;
    }
    if (changes.stage) {
      // End of the new stage on the board.
      const col = (await listProjects()).filter((p) => p.stage === changes.stage && p.id !== project.id);
      patch.position = between(col.length ? Math.max(...col.map((p) => p.position)) : null, null);
    }
    const saved = await mutate(() => updateProject(project.id, patch));
    setProject(saved);
    setProjectSheet(false);
  }

  function confirmDeleteProject() {
    const p = project;
    setConfirm(false);
    if (!p) return;
    setProjectSheet(false);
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
    // Pop back to the Board (or replace this entry): system back must not reopen the deleted page.
    goBack(origin);
  }

  // ---- render ----
  const back = (
    <Button variant="plain" icon="chevronLeft" className="nav-back" onClick={() => goBack(origin)}>
      {origin === 'today' ? t('project.backToday') : t('project.back')}
    </Button>
  );
  const title = personal ? t('board.personal') : (project?.name ?? taskOnlyName ?? (state === 'loading' ? '' : t('project.title')));
  const actions = (
    <>
      {canEditP && (
        <Button variant="plain" aria-label={t('project.edit')} onClick={() => setProjectSheet(true)}>
          {t('common.edit')}
        </Button>
      )}
      {canCreate && <IconButton icon="plus" label={t('tasks.new')} variant="tinted" onClick={() => setTaskSheet({ open: true, id: null, status: 'todo' })} />}
    </>
  );

  let body: JSX.Element;
  if (state === 'loading') {
    body = <ProjectSkeleton />;
  } else if (state === 'error') {
    body = (
      <EmptyState
        icon="alert"
        title={t('projectPage.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (state === 'notFound' || projectGone) {
    body = (
      <EmptyState
        icon="board"
        title={t('projectPage.notFound')}
        action={
          <Button variant="secondary" onClick={() => goBack(origin)}>
            {origin === 'today' ? t('project.backToday') : t('project.back')}
          </Button>
        }
      />
    );
  } else {
    body = (
      <div className="project-page">
        {project && (
          <div className="project-top">
            <ListGroup header={t('projectPage.details')} className="project-details">
              <ListRow
                title={t('project.stage')}
                trailing={<Tag dot={stageColor(project.stage)}>{stageLabel(project.stage)}</Tag>}
                onClick={canEditP ? () => setProjectSheet(true) : undefined}
              />
              <ListRow
                title={t('project.nextStep')}
                subtitle={project.next_step || t('project.empty')}
                onClick={canEditP ? () => setProjectSheet(true) : undefined}
              />
              {project.description && (
                <ListRow
                  title={t('project.description')}
                  subtitle={<span className="project-desc">{project.description}</span>}
                  onClick={canEditP ? () => setProjectSheet(true) : undefined}
                />
              )}
            </ListGroup>
            <Members project={project} viewer={viewer} people={people} names={names} onChanged={() => void load(true)} mutate={mutate} />
          </div>
        )}
        {!project && !personal && <p className="project-note project-scope">{t('projectPage.taskOnly')}</p>}
        {personal && <p className="project-note project-scope">{t('projectPage.personalHint')}</p>}

        <section className="project-tasks" aria-label={t('tasks.title')}>
          <h2 className="list-header project-tasks-head">
            {t('tasks.title')}
            {live.length > 0 && <span className="project-tasks-count">{t('tasks.openCount', { n: openCount })}</span>}
          </h2>
          {live.length === 0 ? (
            <EmptyState
              compact
              icon="check"
              title={t('tasks.empty')}
              action={
                canCreate ? (
                  <Button variant="secondary" icon="plus" onClick={() => setTaskSheet({ open: true, id: null, status: 'todo' })}>
                    {t('tasks.new')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <TaskList
              tasks={live}
              names={names}
              canDrag={(x) => accessOf(x).fields.has('status')}
              onOpen={(x) => setTaskSheet({ open: true, id: x.id, status: x.status })}
              onMove={onMove}
              onAdd={canCreate ? (s) => setTaskSheet({ open: true, id: null, status: s }) : undefined}
            />
          )}
        </section>

        {showMoney && me && project && (
          // Task 10: the project's money. Owner and co-founder only; friends never mount this (and
          // have no money_entries policy at all).
          <ProjectMoney project={project} meId={me.id} names={names} />
        )}
      </div>
    );
  }

  return (
    <PageShell title={title} leading={back} actions={state === 'ready' && !projectGone ? actions : undefined} wide>
      {body}
      {me && (
        <TaskSheet
          open={taskSheet.open}
          task={shownTask}
          defaults={{ project_id: here, status: taskSheet.status }}
          access={sheetAccess}
          members={members}
          ownerId={ownerId}
          meId={me.id}
          isOwner={me.is_owner}
          people={people}
          names={names}
          projects={targetList}
          projectName={project?.name ?? taskOnlyName}
          onClose={closeTaskSheet}
          onSave={saveTask}
          onDelete={removeTask}
        />
      )}
      {project && (
        <ProjectSheet
          open={projectSheet}
          project={project}
          canEdit={canEditP}
          onClose={() => setProjectSheet(false)}
          onSave={saveProject}
          onDelete={() => setConfirm(true)}
        />
      )}
      <ConfirmDialog
        open={confirm}
        title={t('project.confirmTitle', { name: project?.name ?? '' })}
        message={t('project.confirmText')}
        confirmLabel={t('project.confirmDelete')}
        onConfirm={confirmDeleteProject}
        onCancel={() => setConfirm(false)}
      />
    </PageShell>
  );
}
