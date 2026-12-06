// Today (spec 5.1, 5.4): the top 3 tasks for the signed-in person, then (owner) "waiting on others",
// then (owner) this month's goal. The ordering rules are pure and live in lib/today.ts and
// shared/rank.ts; this file loads, renders and wires the TaskSheet (same permission model as the
// Project page). A friend sees only their own open tasks by due date.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { tashkentDay } from '../../../shared/rank';
import type { Currency, Goal, Task } from '../../../shared/types';
import { TaskSheet } from '../components/TaskSheet';
import { getLang, t } from '../i18n';
import { useAuth } from '../lib/auth';
import { canEditProject } from '../lib/board';
import {
  createGoal,
  getGoal,
  listMyTaskProjects,
  listPeopleBasic,
  listProjects,
  listTasks,
  updateGoal,
  updateTask,
  type BoardProject,
  type GoalFields,
  type PersonBasic,
} from '../lib/data';
import { usePendingDeletes } from '../lib/pendingDeletes';
import { navigate } from '../lib/router';
import { shortDay } from '../lib/taskLabels';
import { endPosition, groupByStatus, restrictPatch, taskAccess, type TaskFormValues, type TaskPatch, type Viewer } from '../lib/tasks';
import { haptic } from '../lib/telegram';
import { isOverdue, monthStart, parseAmount, todayLists, waitingWho } from '../lib/today';
import { Button, Card, EmptyState, Icon, ListGroup, ListRow, PageShell, SegmentedControl, Skeleton, SkeletonText, TextField } from '../ui';

/** "Saturday, 6 December" in Tashkent time, in the UI language. */
export function todayLabel(now = new Date()): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Tashkent',
  }).format(now);
}

/** Loading placeholder for the Today list (Task 9 shows it while tasks load). */
export function TodaySkeleton() {
  return (
    <div className="today-skeleton" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <Card key={i}>
          <Skeleton width={22} height={22} radius={11} />
          <span style={{ flex: 1 }}>
            <SkeletonText lines={2} />
          </span>
        </Card>
      ))}
    </div>
  );
}

/** Tasks fetched per query: far above what one person holds, and a bound on the response. */
const TASK_CAP = 500;
const TOP = 3;

/** "December" for a YYYY-MM-01 key, in the UI language. */
function monthName(month: string): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(`${month}T12:00:00Z`));
}

function money(amount: number, currency: Currency | null): string {
  const n = new Intl.NumberFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 2 }).format(amount);
  return currency ? `${n} ${currency}` : n;
}

type LoadState = 'loading' | 'ready' | 'error';

interface Loaded {
  tasks: Task[];
  projects: BoardProject[];
  /** Projects of my tasks (names for task-only friends who cannot list projects). */
  myProjects: { id: string; name: string }[];
  now: Date;
}

export default function Today() {
  const { me, isOwner } = useAuth();
  const { hidden, settled } = usePendingDeletes();
  const [data, setData] = useState<Loaded | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [people, setPeople] = useState<PersonBasic[]>([]);
  const [goal, setGoal] = useState<{ month: string; row: Goal | null } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [sheet, setSheet] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });

  // ---- loading: writes in flight hold loads; an older response never replaces a newer one ----
  const pending = useRef(0);
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);
  const meId = me?.id;

  const load = useCallback(
    async (force = false) => {
      if (!meId) return;
      if (pending.current > 0) return; // mutate() reloads when the write settles
      const at = Date.now();
      if (!force && at - lastLoad.current < 1500) return;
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
              ]).then(([own, made]) => [...own, ...made.filter((x) => !own.some((o) => o.id === x.id))])
            : listTasks({ assignee: meId, open: true, limit: TASK_CAP }),
          // The owner's ranking needs every project's stage, so a failure fails the load; for
          // others the project list only adds names and is optional.
          isOwner ? listProjects() : listProjects().catch(() => [] as BoardProject[]),
          isOwner ? Promise.resolve([]) : listMyTaskProjects().catch(() => []),
          // A goal that cannot be read hides its section instead of failing the screen.
          isOwner ? getGoal(month).then((row) => ({ month, row })).catch(() => null) : Promise.resolve(null),
        ]);
        if (seq !== loadSeq.current) return;
        hasData.current = true;
        setData({ tasks, projects, myProjects, now });
        setGoal(g);
        setState('ready');
      } catch {
        if (seq === loadSeq.current && !hasData.current) setState('error');
      }
    },
    [meId, isOwner],
  );

  const mutate = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      pending.current += 1;
      try {
        return await fn();
      } finally {
        pending.current -= 1;
        if (pending.current === 0) void load(true);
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
  const projectName = useCallback(
    (pid: string | null): string | null => {
      if (pid === null) return t('board.personal');
      return projectById.get(pid)?.name ?? data?.myProjects.find((p) => p.id === pid)?.name ?? null;
    },
    [projectById, data],
  );
  const lists = useMemo(() => {
    if (!data || !meId) return null;
    const live = data.tasks.filter((x) => !hidden.has(x.id));
    return todayLists({ tasks: live, meId, isOwner, stageOf: (pid) => (pid ? (projectById.get(pid)?.stage ?? null) : null), now: data.now });
  }, [data, hidden, meId, isOwner, projectById]);

  const viewer: Viewer | null = me ? { id: me.id, is_owner: me.is_owner } : null;
  const membersOf = useCallback((pid: string | null) => (pid ? (projectById.get(pid)?.members ?? []) : []), [projectById]);
  const byId = useMemo(() => new Map((data?.tasks ?? []).map((x) => [x.id, x])), [data]);
  const accessOf = useCallback((task: Task) => taskAccess(task, viewer, membersOf(task.project_id)), [viewer?.id, viewer?.is_owner, membersOf]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sheet keeps its last task during the exit animation.
  const sheetTask = sheet.id ? (byId.get(sheet.id) ?? null) : null;
  const lastSheetTask = useRef<Task | null>(null);
  if (sheetTask) lastSheetTask.current = sheetTask;
  const shownTask = sheet.id ? (sheetTask ?? lastSheetTask.current) : null;
  const sheetAccess = shownTask ? accessOf(shownTask) : taskAccess({ project_id: null, assignee_id: null }, viewer, []);
  const targets = useMemo(
    () => (data?.projects ?? []).filter((p) => canEditProject(p, me)).sort((a, b) => a.name.localeCompare(b.name)),
    [data, me],
  );

  const closeSheet = () => setSheet((s) => ({ ...s, open: false }));
  /** Pushed with from='today', so the project page's back control returns here. */
  const openProject = (pid: string | null) => navigate(`project/${pid ?? 'personal'}`, false, 'today');

  /** Position at the end of `status` in a project (or the personal bucket), as the Project page does. */
  async function endIn(projectId: string | null, status: Task['status'], exclude: string): Promise<number> {
    const ts = await listTasks(projectId ? { projectId } : { personal: true });
    return endPosition(groupByStatus(ts.filter((x) => x.id !== exclude))[status]);
  }

  async function saveTask(_draft: TaskFormValues, changes: TaskPatch) {
    const task = shownTask;
    if (!task) throw new Error('task not loaded');
    // A friend's save can only carry status, notes and position (tasks_guard).
    const patch = restrictPatch(changes, accessOf(task));
    if (Object.keys(patch).length === 0) {
      closeSheet();
      return;
    }
    if (patch.project_id !== undefined) {
      if (patch.project_id === null) patch.assignee_id = me?.id ?? null; // personal = the owner's own
      patch.position = await endIn(patch.project_id, patch.status ?? task.status, task.id);
    } else if (patch.status) {
      patch.position = await endIn(task.project_id, patch.status, task.id);
    }
    const saved = await mutate(() => updateTask(task.id, patch));
    setData((d) => (d ? { ...d, tasks: d.tasks.map((x) => (x.id === saved.id ? saved : x)) } : d));
    haptic('success');
    closeSheet();
  }

  // ---- render ----
  let body: JSX.Element;
  if (state === 'error') {
    body = (
      <EmptyState
        icon="alert"
        title={t('today.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (!lists || !data) {
    body = <TodaySkeleton />;
  } else {
    const top = lists.mine.slice(0, TOP);
    const rest = lists.mine.slice(TOP);
    const row = (task: Task, rank?: number) => (
      <TaskRow
        key={task.id}
        task={task}
        now={data.now}
        rank={rank}
        project={projectName(task.project_id)}
        onOpen={() => setSheet({ open: true, id: task.id })}
        onProject={() => openProject(task.project_id)}
      />
    );
    body = (
      <div className="today-page">
        {lists.mine.length === 0 ? (
          <EmptyState icon="check" title={t('today.emptyTitle')} message={t('today.noTasks')} />
        ) : (
          <>
            <ListGroup header={t('today.top')} className="today-list">
              {top.map((task, i) => row(task, i + 1))}
            </ListGroup>
            {rest.length > 0 && (
              <ListGroup className="today-list today-rest">
                {expanded && rest.map((task) => row(task))}
                <ListRow
                  center
                  title={<span className="today-toggle">{expanded ? t('today.showLess') : t('today.seeAll', { n: lists.mine.length })}</span>}
                  onClick={() => setExpanded((v) => !v)}
                />
              </ListGroup>
            )}
          </>
        )}

        {isOwner && lists.waiting.length > 0 && (
          <ListGroup header={t('today.waiting')} className="today-list today-waiting">
            {lists.waiting.map((task) => (
              <WaitingRow
                key={task.id}
                task={task}
                now={data.now}
                who={waitingWho(task, names)}
                project={projectName(task.project_id)}
                onOpen={() => setSheet({ open: true, id: task.id })}
                onProject={() => openProject(task.project_id)}
              />
            ))}
          </ListGroup>
        )}

        {isOwner && goal && <GoalSection month={goal.month} goal={goal.row} onSaved={(row) => setGoal({ month: goal.month, row })} />}
      </div>
    );
  }

  return (
    <PageShell title={t('nav.today')} eyebrow={todayLabel()}>
      {body}
      {me && (
        <TaskSheet
          open={sheet.open}
          task={shownTask}
          defaults={{ project_id: shownTask?.project_id ?? null, status: shownTask?.status ?? 'todo' }}
          access={sheetAccess}
          members={membersOf(shownTask?.project_id ?? null)}
          ownerId={isOwner ? me.id : null}
          meId={me.id}
          isOwner={me.is_owner}
          people={people}
          names={names}
          projects={targets}
          projectName={shownTask ? projectName(shownTask.project_id) : null}
          onClose={closeSheet}
          onSave={saveTask}
        />
      )}
    </PageShell>
  );
}

interface RowProps {
  task: Task;
  now: Date;
  project: string | null;
  onOpen: () => void;
  onProject: () => void;
}

/** Project name as a link: a second tap target beside the row's own "open the task" action. */
function ProjectLink({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button type="button" className="today-project" aria-label={t('today.openProject', { name })} onClick={onClick}>
      {name}
    </button>
  );
}

function DueText({ due, now }: { due: string; now: Date }) {
  const over = isOverdue(due, now);
  return <span className={over ? 'today-due is-overdue' : 'today-due'}>{over ? t('tasks.overdue', { date: shortDay(due) }) : shortDay(due)}</span>;
}

function TaskRow({ task, now, rank, project, onOpen, onProject }: RowProps & { rank?: number }) {
  return (
    <ListRow
      leading={
        rank ? (
          <span className="today-rank tnum" aria-hidden="true">
            {rank}
          </span>
        ) : undefined
      }
      title={
        <button type="button" className="today-open" onClick={onOpen}>
          {task.title}
        </button>
      }
      subtitle={
        <span className="today-meta">
          {project && <ProjectLink name={project} onClick={onProject} />}
          {task.money_flag && (
            <span className="today-money">
              <Icon name="money" size={12} weight={2.2} />
              {t('tasks.money')}
            </span>
          )}
          {task.due_date && <DueText due={task.due_date} now={now} />}
        </span>
      }
    />
  );
}

function WaitingRow({ task, now, who, project, onOpen, onProject }: RowProps & { who: string | null }) {
  const overdue = isOverdue(task.due_date, now);
  const since = shortDay(tashkentDay(new Date(task.created_at)));
  return (
    <ListRow
      leading={
        <span className={overdue ? 'today-wait-icon is-overdue' : 'today-wait-icon'} aria-hidden="true">
          <Icon name="clock" size={16} weight={2.1} />
        </span>
      }
      title={
        <button type="button" className={overdue ? 'today-open is-overdue' : 'today-open'} onClick={onOpen}>
          {task.title}
        </button>
      }
      subtitle={
        <span className="today-meta">
          <span>{who ? t('tasks.waitingOn', { name: who }) : t('tasks.waiting')}</span>
          {project && <ProjectLink name={project} onClick={onProject} />}
          <span>{t('today.since', { date: since })}</span>
          {task.due_date && <DueText due={task.due_date} now={now} />}
        </span>
      }
    />
  );
}

// ------------------------------------------------------------------ monthly goal (owner)

const CURRENCIES: { value: Currency; label: string }[] = [
  { value: 'UZS', label: 'UZS' },
  { value: 'USD', label: 'USD' },
];

function GoalSection({ month, goal, onSaved }: { month: string; goal: Goal | null; onSaved: (g: Goal) => void }) {
  const [editing, setEditing] = useState(false);
  const label = monthName(month);
  const [text, setText] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<Currency>('UZS');
  const [textError, setTextError] = useState(false);
  const [amountError, setAmountError] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);

  function start() {
    setText(goal?.text ?? '');
    setAmount(goal?.amount != null ? String(goal.amount) : '');
    setCurrency(goal?.currency ?? 'UZS');
    setTextError(false);
    setAmountError(false);
    setError(false);
    setEditing(true);
  }

  async function save() {
    const trimmed = text.trim();
    const amt = parseAmount(amount);
    setTextError(!trimmed);
    setAmountError(Number.isNaN(amt));
    if (!trimmed || Number.isNaN(amt)) return;
    const fields: GoalFields = { text: trimmed, amount: amt, currency: amt === null ? null : currency };
    setSaving(true);
    setError(false);
    try {
      let saved: Goal;
      if (goal) {
        // Only what changed (data.ts convention).
        const patch: Partial<GoalFields> = {};
        if (fields.text !== goal.text) patch.text = fields.text;
        if (fields.amount !== goal.amount) patch.amount = fields.amount;
        if (fields.currency !== goal.currency) patch.currency = fields.currency;
        if (Object.keys(patch).length === 0) {
          setEditing(false);
          return;
        }
        saved = await updateGoal(month, patch);
      } else {
        saved = await createGoal(month, fields);
      }
      haptic('success');
      onSaved(saved);
      setEditing(false);
    } catch {
      haptic('error');
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <section className="today-goal" aria-label={t('today.goal', { month: label })}>
        <h2 className="list-header">{t('today.goal', { month: label })}</h2>
        <Card className="today-goal-form">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <TextField
              label={t('today.goalText')}
              value={text}
              onChange={(e) => setText(e.target.value)}
              error={textError ? t('today.goalTextRequired') : undefined}
              autoFocus
            />
            <TextField
              label={t('today.goalAmount')}
              value={amount}
              inputMode="decimal"
              onChange={(e) => setAmount(e.target.value)}
              error={amountError ? t('today.goalAmountInvalid') : undefined}
            />
            <div className="field">
              <span className="field-label">{t('today.goalCurrency')}</span>
              <SegmentedControl label={t('today.goalCurrency')} value={currency} options={CURRENCIES} onChange={setCurrency} />
            </div>
            {error && (
              <p className="field-error" role="alert">
                {t('today.goalFailed')}
              </p>
            )}
            <div className="today-goal-actions">
              <Button variant="plain" type="button" onClick={() => setEditing(false)} disabled={saving}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" type="submit" loading={saving}>
                {t('task.save')}
              </Button>
            </div>
          </form>
        </Card>
      </section>
    );
  }

  return (
    <ListGroup header={t('today.goal', { month: label })} className="today-list today-goal">
      {goal ? (
        <ListRow
          icon="flag"
          iconColor="var(--tint)"
          title={goal.text}
          subtitle={goal.amount != null ? money(goal.amount, goal.currency) : undefined}
          onClick={start}
          chevron
        />
      ) : (
        <ListRow icon="flag" iconColor="var(--tint)" title={<span className="today-goal-empty">{t('today.goalEmpty', { month: label })}</span>} onClick={start} chevron />
      )}
    </ListGroup>
  );
}
