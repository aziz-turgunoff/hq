// Shared data layer: typed Supabase queries for the screens (Task 7 starts it; Tasks 8–10 add
// to it). Screens call these helpers and never build PostgREST queries themselves.
//
// Rules every helper follows:
// - RLS decides what a caller sees and may change. A write that RLS silently filters out
//   (0 rows: not allowed, or the row is gone) throws DataError with code 'not_found'; it is
//   never reported as success.
// - Inserts never ask for the row back (no `.select()` after `.insert()`): a non-owner's
//   INSERT ... RETURNING fails RLS (see 002_rls.sql). New rows get a client-generated id and
//   are read back by id afterwards.
// - Updates send only the columns that changed, so an edit never writes back a stale stage,
//   position or text that another device changed meanwhile.
// - Every helper throws `DataError` on failure; callers show a toast and roll back.
//
// Projects
//   listProjects()                     every project the caller can see, with its members
//   getProject(id)                     one project with members, or null
//   createProject(input)               new project (client uuid, no RETURNING); resolves to the row
//   updateProject(id, patch)           changed columns only; resolves to the saved row
//   moveProject(id, stage, position)   stage and/or order change from the board
//   deleteProject(id)                  real delete; members, tasks and money cascade
//   restoreRow(table, row)             re-insert a deleted row as it was (undo for leaf rows)
//   subscribeProjects(onChange)        realtime refresh hook (off until REALTIME_PROJECTS);
//                                      returns an unsubscribe function
// People
//   listPeopleBasic()                  id and name of everyone in HQ (people_basic view)
// Members (no UPDATE grant on project_members: a role change is delete + insert)
//   setMember(projectId, personId, role | null)   add, change role, or remove (null)
// Tasks (Task 8)
//   listTasks({ projectId?, personal?, assignee?, createdBy?, open?, limit? })
//                                      visible tasks, position order; filters compose (AND);
//                                      open = status is not done
//   listAllTasks()                     every visible task, read 1000 rows at a time (search)
//   listMyPlans()                      my own task_plans as a task id -> day map
//   getTask(id)                        one task, or null
//   setDoOn(id, day | null)            my plan for a task lives in task_plans, not on the task
//   createTask(input)                  client uuid, no RETURNING (cofounders insert under RLS)
//   updateTask(id, patch)              changed columns only; resolves to the saved row
//   (do_on is never a tasks column: reads merge my task_plans row in, writes go to task_plans)
//   moveTask(id, status, position, projectId?)   drag between statuses / to another project
//   deleteTask(id)                     real delete (comments cascade); Undo via pendingDeletes
//   listMyTaskProjects()               id + name of projects holding my tasks (task-only friends)
//   subscribeTasks(onChange)           off until REALTIME_TASKS, unique topic per call
// Goals (Task 9; owner only under RLS)
//   getGoal(month)                     this month's goal (month = YYYY-MM-01), or null
//   createGoal(month, fields)          client key, no RETURNING; resolves to the row
//   updateGoal(month, patch)           changed columns only; 'not_found' when no row
//   saveGoal(month, fields, existing)  create or update by what changed; an insert that loses a
//                                      race (23505) falls back to update
// Comments
//   listComments(taskId)               oldest first
//   addComment(taskId, body, authorId) client uuid, no RETURNING; author must be the caller
// Money (Task 10; owner, or co-founder of the entry's project, under RLS; friends have no path)
//   fetchUsdRate(date)                 CBU rate via the usd-rate Edge Function (GET, user JWT);
//                                      null on 503 / any failure / a future date; cached per session
//   listMoney({ projectId?, personal?, limit? })   newest first; amount/usd_rate as numbers
//   getMoney(id)                       one entry, or null
//   createMoney(fields)                rate for entry_date (or null), client uuid, no RETURNING
//   updateMoney(id, patch)             changed columns only; a new entry_date brings its rate
//   upsertMoney(fields, existing)      create, or update only what changed (a missing rate is
//                                      retried); nothing is sent when nothing changed
//   deleteMoney(id)                    real delete; Undo via pendingDeletes
//   backfillRates()                    Money open: fills null rates of past-dated entries; today,
//                                      future dates and dates usd-rate cannot answer are skipped.
//                                      0 rows on a date is fine here (another device filled it).
// People (owner only under RLS; Task 10)
//   listPeople()                       every person, by name
//   createPerson / updatePerson / upsertPerson(fields, existing)
//                                      username stored lowercase without "@"; 23505 = taken
//   setPersonActive(id, active)        remove / give back access (no delete)
//   openTaskCounts()                   open tasks per assignee
//
// Pending deletes with Undo live in lib/pendingDeletes.ts (app-wide, not per screen). Task
// deletes use the same store: ids are uuids, so projects and tasks never collide.

import type { RealtimeChannel } from '@supabase/supabase-js';
import { tashkentDay } from '../../../shared/rank';
import type { Currency, DateString, Goal, MemberRole, MoneyEntry, Person, Project, Stage, Task, TaskComment, TaskStatus, Uuid } from '../../../shared/types';
import { backfillPlan, changedMoneyFields, moneyFromRow, validDate, type MoneyFields } from './money';
import { changedPersonFields, normalizeUsername, usernameError, type PersonFields, type PersonPatch } from './people';
import type { TaskPatch } from './tasks';
import { supabase } from './supabase';

/**
 * Realtime for projects needs `projects` and `project_members` in the `supabase_realtime`
 * publication. Today the publication is empty (checked 6 Dec 2026), so a subscription would
 * open a socket that the server refuses. Flip to true once the tables are added:
 *   alter publication supabase_realtime add table public.projects, public.project_members;
 * Until then screens refetch on focus / visibility and after their own writes.
 */
export const REALTIME_PROJECTS = false;

/** Same as REALTIME_PROJECTS, for `tasks` and `task_comments` (also not in the publication). */
export const REALTIME_TASKS = false;

export class DataError extends Error {
  constructor(
    message: string,
    /**
     * PostgREST/Postgres code, 'not_found' when RLS or a missing row left 0 rows, or 'partial'
     * when a two-step write stopped half way (setMember: old role removed, not restored;
     * createTask / updateTask: the task is saved, its plan was not).
     */
    readonly code?: string,
    /** For 'partial': the code of the failure of the second step (42501 = refused by RLS). */
    readonly causeCode?: string,
    /** For a task 'partial': the task as saved, so a caller keeps it and never retries a create. */
    readonly saved?: Task | null,
  ) {
    super(message);
    this.name = 'DataError';
  }
}

/** Runs a task save; a 'partial' failure (task saved, plan not) resolves with partial = true. */
export async function allowPartial(save: Promise<Task>): Promise<{ saved: Task | null; partial: boolean }> {
  try {
    return { saved: await save, partial: false };
  } catch (e) {
    if (e instanceof DataError && e.code === 'partial') return { saved: e.saved ?? null, partial: true };
    throw e;
  }
}

export interface MemberRef {
  person_id: Uuid;
  role: MemberRole;
}

/** A project as the board shows it: the row plus who it is shared with. */
export interface BoardProject extends Project {
  members: MemberRef[];
}

/** Columns a person edits on a project. */
export interface ProjectFields {
  name: string;
  stage: Stage;
  description: string | null;
  next_step: string | null;
  position: number;
}

export type ProjectPatch = Partial<ProjectFields>;

export interface PersonBasic {
  id: Uuid;
  name: string;
}

const PROJECT_SELECT = '*, members:project_members(person_id, role)';

/** Postgres invalid_text_representation: a malformed uuid in a filter. Reads treat it as no row. */
const MALFORMED_ID = '22P02';

function fail(error: { message: string; code?: string } | null, what: string, code?: string): never {
  throw new DataError(error ? `${what}: ${error.message}` : what, error?.code ?? code);
}

/** Trims text; empty optional text becomes null. Only the keys present are returned. */
function clean<T extends ProjectPatch>(p: T): T {
  const out = { ...p };
  if (out.name !== undefined) out.name = out.name.trim();
  if (out.description !== undefined) out.description = out.description?.trim() || null;
  if (out.next_step !== undefined) out.next_step = out.next_step?.trim() || null;
  return out;
}

export async function listProjects(): Promise<BoardProject[]> {
  const { data, error } = await supabase.from('projects').select(PROJECT_SELECT).order('position');
  if (error) fail(error, 'list projects');
  return (data ?? []) as BoardProject[];
}

export async function getProject(id: Uuid): Promise<BoardProject | null> {
  const { data, error } = await supabase.from('projects').select(PROJECT_SELECT).eq('id', id).maybeSingle();
  if (error?.code === MALFORMED_ID) return null;
  if (error) fail(error, 'get project');
  return (data as BoardProject | null) ?? null;
}

/** New project: client-generated uuid, INSERT without RETURNING (R7), then read back by id. */
export async function createProject(input: ProjectFields): Promise<BoardProject> {
  const id = crypto.randomUUID();
  const { error } = await supabase.from('projects').insert({ id, ...clean(input) });
  if (error) fail(error, 'create project');
  const saved = await getProject(id);
  if (!saved) fail(null, 'project created but not visible', 'not_found');
  return saved;
}

/**
 * Writes only the given columns (pass just what changed). Throws 'not_found' when the project
 * is gone (deleted elsewhere) or the caller may not change it; it never creates a row.
 */
export async function updateProject(id: Uuid, patch: ProjectPatch): Promise<BoardProject> {
  const { data, error } = await supabase.from('projects').update(clean(patch)).eq('id', id).select('id');
  if (error) fail(error, 'update project');
  if (!data?.length) fail(null, 'update project: not allowed or not found', 'not_found');
  const saved = await getProject(id);
  if (!saved) fail(null, 'project updated but not visible', 'not_found');
  return saved;
}

/** Moves a project on the board. Only `stage` and `position` change. */
export async function moveProject(id: Uuid, stage: Stage, position: number): Promise<void> {
  const { data, error } = await supabase.from('projects').update({ stage, position }).eq('id', id).select('id');
  if (error) fail(error, 'move project');
  if (!data?.length) fail(null, 'move project: not allowed or not found', 'not_found');
}

/** Deletes a project for real. Its members, tasks and money entries cascade. */
export async function deleteProject(id: Uuid): Promise<void> {
  const { data, error } = await supabase.from('projects').delete().eq('id', id).select('id');
  if (error) fail(error, 'delete project');
  if (!data?.length) fail(null, 'delete project: not allowed or not found', 'not_found');
}

/** Tables whose rows can be restored after a delete. */
export type RestorableTable = 'projects' | 'project_members' | 'tasks' | 'money_entries' | 'task_comments';

/**
 * Re-inserts a deleted row exactly as it was (same id), without RETURNING. Meant for undo of
 * rows with no dependants. A project delete is undone before it is sent instead (see
 * lib/pendingDeletes.ts), because its tasks and money cascade and re-inserting the project
 * alone would not bring them back.
 */
export async function restoreRow(table: RestorableTable, row: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from(table).insert(row);
  if (error) fail(error, `restore ${table}`);
}

/**
 * Calls `onChange` when any visible project or membership changes, through Supabase realtime.
 * Off (a no-op, no socket) unless REALTIME_PROJECTS is true. Each call gets its own channel
 * topic: realtime-js returns the existing channel for a topic it already has, so a shared
 * topic would leave a second subscriber without events and let either one's unsubscribe tear
 * down the other's channel (StrictMode, a fast remount). A channel error stops that
 * subscription quietly (no reconnect loop).
 */
export function subscribeProjects(onChange: () => void, opts: { enabled?: boolean } = {}): () => void {
  if (!(opts.enabled ?? REALTIME_PROJECTS)) return () => {};
  let channel: RealtimeChannel | null = supabase
    .channel(`projects-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'projects' }, () => onChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'project_members' }, () => onChange())
    .subscribe((status) => {
      if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && channel) {
        void supabase.removeChannel(channel);
        channel = null;
      }
    });
  return () => {
    if (channel) void supabase.removeChannel(channel);
    channel = null;
  };
}

export async function listPeopleBasic(): Promise<PersonBasic[]> {
  const { data, error } = await supabase.from('people_basic').select('id, name');
  if (error) fail(error, 'list people');
  return (data ?? []) as PersonBasic[];
}

// ---------------------------------------------------------------- members

/**
 * Gives `personId` the role on the project, or removes them (role null). There is no UPDATE
 * grant on project_members, so a role change deletes the old row and inserts the new one; if
 * the insert is refused, the old row is put back and the error is thrown. If putting it back
 * fails too, throws DataError 'partial': the person is no longer on the project.
 */
export async function setMember(projectId: Uuid, personId: Uuid, role: MemberRole | null): Promise<void> {
  if (role === null) {
    await deleteMember(projectId, personId);
    return;
  }
  const { data: current, error: readErr } = await supabase
    .from('project_members')
    .select('role')
    .eq('project_id', projectId)
    .eq('person_id', personId)
    .maybeSingle();
  if (readErr) fail(readErr, 'read member');
  const was = (current as { role: MemberRole } | null)?.role ?? null;
  if (was === role) return;
  if (was) await deleteMember(projectId, personId);
  const { error } = await supabase.from('project_members').insert({ project_id: projectId, person_id: personId, role });
  if (error) {
    if (was) {
      const { error: restoreErr } = await supabase.from('project_members').insert({ project_id: projectId, person_id: personId, role: was });
      // The old row is gone and could not be put back: say so, the person lost their membership.
      if (restoreErr) fail(null, `set member: ${error.message}; restoring the old role failed: ${restoreErr.message}`, 'partial');
    }
    fail(error, 'set member');
  }
}

async function deleteMember(projectId: Uuid, personId: Uuid): Promise<void> {
  const { data, error } = await supabase
    .from('project_members')
    .delete()
    .eq('project_id', projectId)
    .eq('person_id', personId)
    .select('person_id');
  if (error) fail(error, 'remove member');
  if (!data?.length) fail(null, 'remove member: not allowed or not found', 'not_found');
}

// ---------------------------------------------------------------- tasks

/** Columns a person sets on a new task (id, authorship and timestamps come from elsewhere). */
export type TaskInput = Pick<
  Task,
  | 'project_id'
  | 'title'
  | 'notes'
  | 'area'
  | 'status'
  | 'assignee_id'
  | 'visibility'
  | 'due_date'
  | 'money_flag'
  | 'waiting_flag'
  | 'position'
> &
  Partial<Pick<Task, 'do_on' | 'repeat_rule' | 'due_time' | 'remind_minutes'>>;

/** Every key is optional and narrows the result (AND). No keys: everything the caller can see. */
export interface TaskQuery {
  projectId?: Uuid;
  /** true = tasks without a project (the owner's personal bucket). */
  personal?: boolean;
  assignee?: Uuid;
  /** true = tasks nobody holds (assignee_id is null). */
  unassigned?: boolean;
  createdBy?: Uuid;
  /** true = status is not done. */
  open?: boolean;
  limit?: number;
}

/**
 * Trims text; empty notes become null, an empty date null. Only the keys present. do_on is not
 * a tasks column (006 moved it to task_plans), so it is split off: `body` goes to tasks, `day`
 * to task_plans (undefined = not given, null = clear).
 */
function cleanTask<T extends TaskPatch>(p: T): { body: Omit<T, 'do_on'>; day: DateString | null | undefined } {
  const { do_on, ...body } = p;
  if (body.title !== undefined) body.title = body.title.trim();
  if (body.notes !== undefined) body.notes = body.notes?.trim() || null;
  if (body.due_date !== undefined) body.due_date = body.due_date || null;
  if (body.repeat_rule !== undefined) body.repeat_rule = body.repeat_rule || null;
  if (body.due_time !== undefined) body.due_time = body.due_time || null;
  return { body: body as Omit<T, 'do_on'>, day: do_on === undefined ? undefined : do_on || null };
}

const PAGE = 1000;

/** Reads every row of a query, PAGE rows at a time, until a page comes back short. */
async function readAll<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) fail(error, what);
    const got = (data ?? []) as T[];
    rows.push(...got);
    if (got.length < PAGE) return rows;
  }
}

/** My own plans (RLS shows a person only their own task_plans rows): task id -> planned day. */
export async function listMyPlans(): Promise<Map<Uuid, DateString>> {
  const rows = await readAll<{ task_id: Uuid; do_on: DateString }>('list plans', (from, to) =>
    supabase.from('task_plans').select('task_id, do_on').order('task_id').range(from, to),
  );
  return new Map(rows.map((r) => [r.task_id, r.do_on]));
}

/** The viewer's plan wins: whatever do_on the tasks select returned is replaced. */
function withPlans(tasks: Task[], plans: Map<Uuid, DateString>): Task[] {
  return tasks.map((t) => ({ ...t, do_on: plans.get(t.id) ?? null }));
}

export async function listTasks(q: TaskQuery = {}): Promise<Task[]> {
  let query = supabase.from('tasks').select('*');
  if (q.projectId !== undefined) query = query.eq('project_id', q.projectId);
  if (q.personal) query = query.is('project_id', null);
  if (q.assignee !== undefined) query = query.eq('assignee_id', q.assignee);
  if (q.unassigned) query = query.is('assignee_id', null);
  if (q.createdBy !== undefined) query = query.eq('created_by', q.createdBy);
  if (q.open) query = query.neq('status', 'done');
  query = query.order('position');
  if (q.limit !== undefined) query = query.limit(q.limit);
  const [{ data, error }, plans] = await Promise.all([query, listMyPlans()]);
  if (error) fail(error, 'list tasks');
  return withPlans((data ?? []) as Task[], plans);
}

/** Every task the caller can see (for search): PostgREST caps one response, so page through. */
export async function listAllTasks(): Promise<Task[]> {
  const [tasks, plans] = await Promise.all([
    readAll<Task>('list all tasks', (from, to) =>
      supabase.from('tasks').select('*').order('position').order('id').range(from, to),
    ),
    listMyPlans(),
  ]);
  return withPlans(tasks, plans);
}

export async function getTask(id: Uuid): Promise<Task | null> {
  const { data, error } = await supabase.from('tasks').select('*').eq('id', id).maybeSingle();
  if (error?.code === MALFORMED_ID) return null;
  if (error) fail(error, 'get task');
  if (!data) return null;
  const { data: plan, error: planErr } = await supabase
    .from('task_plans')
    .select('do_on')
    .eq('task_id', id)
    .maybeSingle();
  if (planErr) fail(planErr, 'get task plan');
  return { ...(data as Task), do_on: (plan as { do_on: DateString } | null)?.do_on ?? null };
}

/**
 * The plan write that follows a successful tasks write. If it fails, the task is already saved:
 * report 'partial' (with the saved task and the original code) rather than a plain failure, so a
 * caller never treats the task as unsaved and a retried create never makes a duplicate.
 */
async function writePlanAfterTask(id: Uuid, day: DateString | null, what: string): Promise<void> {
  try {
    await writePlan(id, day);
  } catch (e) {
    if (!(e instanceof DataError)) throw e;
    const saved = await getTask(id).catch(() => null);
    throw new DataError(`${what}: saved, but the plan was not: ${e.message}`, 'partial', e.code, saved);
  }
}

/** My plan for a task: a day upserts my task_plans row (person_id is the column default), null deletes it. */
async function writePlan(id: Uuid, day: DateString | null): Promise<void> {
  if (day) {
    const { error } = await supabase.from('task_plans').upsert({ task_id: id, do_on: day }, { onConflict: 'task_id,person_id' });
    if (error) fail(error, 'plan task');
  } else {
    const { error } = await supabase.from('task_plans').delete().eq('task_id', id);
    if (error) fail(error, 'clear plan');
  }
}

/** New task: client uuid, INSERT without RETURNING (R7), then read back by id. */
export async function createTask(input: TaskInput): Promise<Task> {
  const id = crypto.randomUUID();
  const { body, day } = cleanTask(input);
  const { error } = await supabase.from('tasks').insert({ id, ...body });
  if (error) fail(error, 'create task');
  if (day) await writePlanAfterTask(id, day, 'create task');
  const saved = await getTask(id);
  if (!saved) fail(null, 'task created but not visible', 'not_found');
  return saved;
}

/**
 * Writes only the given columns. Throws 'not_found' when RLS filtered the update out (gone, or
 * not allowed). A friend's patch must hold only status, notes and position (restrictPatch), or
 * tasks_guard rejects it with 42501.
 */
export async function updateTask(id: Uuid, patch: TaskPatch): Promise<Task> {
  const { body, day } = cleanTask(patch);
  const wroteTask = Object.keys(body).length > 0;
  if (wroteTask) {
    const { data, error } = await supabase.from('tasks').update(body).eq('id', id).select('id');
    if (error) fail(error, 'update task');
    if (!data?.length) fail(null, 'update task: not allowed or not found', 'not_found');
  }
  if (day !== undefined) {
    // Nothing written to tasks yet (a do_on-only patch): a refused plan is a plain failure.
    if (wroteTask) await writePlanAfterTask(id, day, 'update task');
    else await writePlan(id, day);
  }
  const saved = await getTask(id);
  if (!saved) fail(null, 'task updated but not visible', 'not_found');
  return saved;
}

/** Assign a task to me (the Today board's "take it"). 0 rows: gone or not allowed -> 'not_found'. */
export async function takeTask(id: Uuid, meId: Uuid): Promise<Task> {
  return updateTask(id, { assignee_id: meId });
}

/** The day I plan to do a task (null clears it). Only my task_plans row is written, never tasks. */
export async function setDoOn(id: Uuid, day: DateString | null): Promise<Task> {
  return updateTask(id, { do_on: day });
}

/** Status column and order (and, from the sheet, project). Nothing else is written. */
export async function moveTask(id: Uuid, status: TaskStatus, position: number, projectId?: Uuid | null): Promise<void> {
  const body: Record<string, unknown> = { status, position };
  if (projectId !== undefined) body.project_id = projectId;
  const { data, error } = await supabase.from('tasks').update(body).eq('id', id).select('id');
  if (error) fail(error, 'move task');
  if (!data?.length) fail(null, 'move task: not allowed or not found', 'not_found');
}

export async function deleteTask(id: Uuid): Promise<void> {
  const { data, error } = await supabase.from('tasks').delete().eq('id', id).select('id');
  if (error) fail(error, 'delete task');
  if (!data?.length) fail(null, 'delete task: not allowed or not found', 'not_found');
}

/** Turns the caller's own morning summary in Telegram on or off (hq_set_my_morning_summary, 012). */
export async function setMyMorningSummary(on: boolean): Promise<void> {
  const { error } = await supabase.rpc('hq_set_my_morning_summary', { p_on: on });
  if (error) fail(error, 'set morning summary');
}

/** Projects of tasks assigned to me (hq_my_task_projects): names for task-only friends. */
export async function listMyTaskProjects(): Promise<{ id: Uuid; name: string }[]> {
  const { data, error } = await supabase.rpc('hq_my_task_projects');
  if (error) fail(error, 'list my task projects');
  return (data ?? []) as { id: Uuid; name: string }[];
}

/** Realtime refresh for tasks, comments and plans; same contract as subscribeProjects. */
export function subscribeTasks(onChange: () => void, opts: { enabled?: boolean } = {}): () => void {
  if (!(opts.enabled ?? REALTIME_TASKS)) return () => {};
  let channel: RealtimeChannel | null = supabase
    .channel(`tasks-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => onChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'task_comments' }, () => onChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'task_plans' }, () => onChange())
    .subscribe((status) => {
      if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && channel) {
        void supabase.removeChannel(channel);
        channel = null;
      }
    });
  return () => {
    if (channel) void supabase.removeChannel(channel);
    channel = null;
  };
}

// ---------------------------------------------------------------- comments

export async function listComments(taskId: Uuid): Promise<TaskComment[]> {
  const { data, error } = await supabase.from('task_comments').select('*').eq('task_id', taskId).order('created_at');
  if (error) fail(error, 'list comments');
  return (data ?? []) as TaskComment[];
}

/** `authorId` must be the caller's people.id (the insert policy checks author_id = hq_me()). */
export async function addComment(taskId: Uuid, body: string, authorId: Uuid): Promise<TaskComment> {
  const text = body.trim();
  if (!text) fail(null, 'empty comment', 'empty');
  const id = crypto.randomUUID();
  const { error } = await supabase.from('task_comments').insert({ id, task_id: taskId, author_id: authorId, body: text });
  if (error) fail(error, 'add comment');
  const { data, error: readErr } = await supabase.from('task_comments').select('*').eq('id', id).maybeSingle();
  if (readErr) fail(readErr, 'read comment');
  if (!data) fail(null, 'comment added but not visible', 'not_found');
  return data as TaskComment;
}

// ---------------------------------------------------------------- goals

/** Columns a person sets on a goal; `month` is the key. */
export interface GoalFields {
  text: string;
  amount: number | null;
  currency: Currency | null;
}
export type GoalPatch = Partial<GoalFields>;

function cleanGoal<T extends GoalPatch>(p: T): T {
  const out = { ...p };
  if (out.text !== undefined) out.text = out.text.trim();
  return out;
}

/** The goal for `month` (YYYY-MM-01), or null. RLS: owner only (anyone else reads nothing). */
export async function getGoal(month: string): Promise<Goal | null> {
  const { data, error } = await supabase.from('goals').select('*').eq('month', month).maybeSingle();
  if (error) fail(error, 'get goal');
  return (data as Goal | null) ?? null;
}

/** First goal of a month. The key is the month itself, so no id and no RETURNING; read back after. */
export async function createGoal(month: string, input: GoalFields): Promise<Goal> {
  const { error } = await supabase.from('goals').insert({ month, ...cleanGoal(input) });
  if (error) fail(error, 'create goal');
  const saved = await getGoal(month);
  if (!saved) fail(null, 'goal created but not visible', 'not_found');
  return saved;
}

/** Writes only the given columns. 'not_found' when there is no row for the month (never creates). */
export async function updateGoal(month: string, patch: GoalPatch): Promise<Goal> {
  const { data, error } = await supabase.from('goals').update(cleanGoal(patch)).eq('month', month).select('month');
  if (error) fail(error, 'update goal');
  if (!data?.length) fail(null, 'update goal: not allowed or not found', 'not_found');
  const saved = await getGoal(month);
  if (!saved) fail(null, 'goal updated but not visible', 'not_found');
  return saved;
}

/**
 * Saves a goal from the form. With `existing`: updates only the changed columns (nothing is sent
 * when nothing changed). Without: creates it; if that insert loses a race (23505, e.g. another
 * tab created the month first) it falls back to an update with all fields.
 */
export async function saveGoal(month: string, fields: GoalFields, existing: Goal | null): Promise<Goal> {
  if (existing) {
    const patch: GoalPatch = {};
    if (fields.text !== existing.text) patch.text = fields.text;
    if (fields.amount !== existing.amount) patch.amount = fields.amount;
    if (fields.currency !== existing.currency) patch.currency = fields.currency;
    return Object.keys(patch).length === 0 ? existing : updateGoal(month, patch);
  }
  try {
    return await createGoal(month, fields);
  } catch (e) {
    if (e instanceof DataError && e.code === '23505') return updateGoal(month, fields);
    throw e;
  }
}

// ---------------------------------------------------------------- money (Task 10)

/** Entries fetched per list: far above what HQ holds, and a bound on the response. */
const MONEY_CAP = 2000;

const rateCache = new Map<string, number>();
/** Dates usd-rate had no rate for (503 or failure) -> when, in ms. Backfill skips them a while. */
const rateMisses = new Map<string, number>();
/** How long backfill leaves a date without a rate alone (Money remounts on every tab switch). */
const RATE_MISS_TTL_MS = 10 * 60_000;

/** Test helper: forget cached rates and remembered misses. */
export function clearRateCache(): void {
  rateCache.clear();
  rateMisses.clear();
}

/**
 * The CBU USD rate for `date` from the usd-rate Edge Function (GET, the caller's JWT; the
 * function refuses anon). null when it answers 503 (no rate), on any other failure, or for a
 * future date (refused by the function, so not asked). Only real rates are cached; a miss is
 * remembered so backfill leaves the date alone for RATE_MISS_TTL_MS.
 */
export async function fetchUsdRate(date: string, now: Date = new Date()): Promise<number | null> {
  if (!validDate(date) || date > tashkentDay(now)) return null;
  const hit = rateCache.get(date);
  if (hit !== undefined) return hit;
  let rate: number | null = null;
  try {
    const { data, error } = await supabase.functions.invoke(`usd-rate?date=${date}`, { method: 'GET', timeout: 10000 });
    const r = Number((data as { rate?: unknown } | null)?.rate);
    if (!error && data && (data as { rate_date?: unknown }).rate_date === date && Number.isFinite(r) && r > 0) rate = r;
  } catch {
    rate = null;
  }
  if (rate === null) {
    rateMisses.set(date, now.getTime());
    return null;
  }
  rateMisses.delete(date);
  rateCache.set(date, rate);
  return rate;
}

/** usd-rate had no rate for `date` less than RATE_MISS_TTL_MS before `now` (session memory). */
function missedRecently(date: string, now: Date): boolean {
  const at = rateMisses.get(date);
  return at !== undefined && now.getTime() - at < RATE_MISS_TTL_MS;
}

export interface MoneyQuery {
  projectId?: Uuid;
  /** true = personal money (no project; owner only under RLS). */
  personal?: boolean;
  limit?: number;
}

export type MoneyPatch = Partial<MoneyFields> & { usd_rate?: number | null };

function cleanMoney<T extends MoneyPatch>(p: T): T {
  const out = { ...p };
  if (out.category !== undefined) out.category = out.category?.trim() || null;
  if (out.note !== undefined) out.note = out.note?.trim() || null;
  return out;
}

export async function listMoney(q: MoneyQuery = {}): Promise<MoneyEntry[]> {
  // Card entries (account_id set, migration 015) are "My money", never part of project or personal-project money.
  let query = supabase.from('money_entries').select('*').is('account_id', null);
  if (q.projectId !== undefined) query = query.eq('project_id', q.projectId);
  if (q.personal) query = query.is('project_id', null);
  const { data, error } = await query
    .order('entry_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(q.limit ?? MONEY_CAP);
  if (error) fail(error, 'list money');
  return ((data ?? []) as Record<string, unknown>[]).map(moneyFromRow);
}

export async function getMoney(id: Uuid): Promise<MoneyEntry | null> {
  const { data, error } = await supabase.from('money_entries').select('*').eq('id', id).maybeSingle();
  if (error?.code === MALFORMED_ID) return null;
  if (error) fail(error, 'get money');
  return data ? moneyFromRow(data as Record<string, unknown>) : null;
}

/** New entry: the rate for its date (or null, filled later), client uuid, no RETURNING (R7). */
export async function createMoney(fields: MoneyFields, now: Date = new Date()): Promise<MoneyEntry> {
  const usd_rate = await fetchUsdRate(fields.entry_date, now);
  const id = crypto.randomUUID();
  const { error } = await supabase.from('money_entries').insert({ id, ...cleanMoney(fields), usd_rate });
  if (error) fail(error, 'create money');
  const saved = await getMoney(id);
  if (!saved) fail(null, 'money entry created but not visible', 'not_found');
  return saved;
}

/** Writes only the given columns; a changed entry_date also writes that date's rate (or null). */
export async function updateMoney(id: Uuid, patch: MoneyPatch, now: Date = new Date()): Promise<MoneyEntry> {
  const body = cleanMoney(patch);
  if (patch.entry_date !== undefined && patch.usd_rate === undefined) body.usd_rate = await fetchUsdRate(patch.entry_date, now);
  if (Object.keys(body).length > 0) {
    const { data, error } = await supabase.from('money_entries').update(body).eq('id', id).select('id');
    if (error) fail(error, 'update money');
    if (!data?.length) fail(null, 'update money: not allowed or not found', 'not_found');
  }
  const saved = await getMoney(id);
  if (!saved) fail(null, 'money entry updated but not visible', 'not_found');
  return saved;
}

/**
 * Saves the money sheet. No `existing`: creates. With one: sends only the changed columns, and
 * retries the rate of an entry that still has none (past or today's date). Unchanged: returns
 * `existing` without a request.
 */
export async function upsertMoney(fields: MoneyFields, existing: MoneyEntry | null, now: Date = new Date()): Promise<MoneyEntry> {
  if (!existing) return createMoney(fields, now);
  const patch: MoneyPatch = changedMoneyFields(existing, fields);
  if (patch.entry_date === undefined && existing.usd_rate === null) {
    const rate = await fetchUsdRate(existing.entry_date, now);
    if (rate !== null) patch.usd_rate = rate;
  }
  if (Object.keys(patch).length === 0) return existing;
  return updateMoney(existing.id, patch, now);
}

export async function deleteMoney(id: Uuid): Promise<void> {
  const { data, error } = await supabase.from('money_entries').delete().eq('id', id).select('id');
  if (error) fail(error, 'delete money');
  if (!data?.length) fail(null, 'delete money: not allowed or not found', 'not_found');
}

/**
 * Runs when Money opens: entries the caller can see with no rate and a date before today
 * (Asia/Tashkent) get their date's CBU rate. Dates usd-rate cannot answer are skipped and tried
 * again next time. The PATCH keeps `usd_rate is null`, so a rate set meanwhile is never replaced.
 */
export async function backfillRates(now: Date = new Date()): Promise<{ filled: number; skipped: number }> {
  const today = tashkentDay(now);
  const { data, error } = await supabase
    .from('money_entries')
    .select('id, entry_date, usd_rate')
    .is('usd_rate', null)
    .lt('entry_date', today)
    .limit(MONEY_CAP);
  if (error) fail(error, 'list missing rates');
  let filled = 0;
  let skipped = 0;
  for (const { date, ids } of backfillPlan((data ?? []) as Pick<MoneyEntry, 'id' | 'entry_date' | 'usd_rate'>[], today)) {
    // A date usd-rate just had no rate for is not asked again on every Money open; a save
    // (createMoney/updateMoney) still asks, and the miss expires after RATE_MISS_TTL_MS.
    const rate = missedRecently(date, now) ? null : await fetchUsdRate(date, now);
    if (rate === null) {
      skipped += ids.length;
      continue;
    }
    const { data: done, error: upErr } = await supabase.from('money_entries').update({ usd_rate: rate }).in('id', ids).is('usd_rate', null).select('id');
    if (upErr) fail(upErr, 'fill rates');
    filled += done?.length ?? 0;
  }
  return { filled, skipped };
}

// ---------------------------------------------------------------- people (owner, Task 10)

export async function listPeople(): Promise<Person[]> {
  const { data, error } = await supabase.from('people').select('*').order('name');
  if (error) fail(error, 'list people');
  return (data ?? []) as Person[];
}

async function getPerson(id: Uuid): Promise<Person | null> {
  const { data, error } = await supabase.from('people').select('*').eq('id', id).maybeSingle();
  if (error) fail(error, 'get person');
  return (data as Person | null) ?? null;
}

function cleanPerson<T extends PersonPatch>(p: T): T {
  const out = { ...p };
  if (out.name !== undefined) out.name = out.name.trim();
  if (out.telegram_username !== undefined) {
    if (usernameError(out.telegram_username)) fail(null, 'invalid telegram username', 'invalid_username');
    out.telegram_username = normalizeUsername(out.telegram_username);
  }
  return out;
}

/** New person (never owner). Client uuid, no RETURNING. A taken username throws DataError 23505. */
export async function createPerson(fields: PersonFields): Promise<Person> {
  const body = cleanPerson(fields);
  const id = crypto.randomUUID();
  const { error } = await supabase.from('people').insert({ id, ...body });
  if (error) fail(error, 'create person');
  const saved = await getPerson(id);
  if (!saved) fail(null, 'person created but not visible', 'not_found');
  return saved;
}

export async function updatePerson(id: Uuid, patch: PersonPatch): Promise<Person> {
  const body = cleanPerson(patch);
  if (Object.keys(body).length > 0) {
    const { data, error } = await supabase.from('people').update(body).eq('id', id).select('id');
    if (error) fail(error, 'update person');
    if (!data?.length) fail(null, 'update person: not allowed or not found', 'not_found');
  }
  const saved = await getPerson(id);
  if (!saved) fail(null, 'person updated but not visible', 'not_found');
  return saved;
}

/** Create, or update only what changed (nothing sent when nothing changed). */
export async function upsertPerson(fields: PersonFields, existing: Person | null): Promise<Person> {
  if (!existing) return createPerson(fields);
  const patch = changedPersonFields(existing, fields);
  return Object.keys(patch).length === 0 ? existing : updatePerson(existing.id, patch);
}

/** Removes (false) or gives back (true) access. Only `active` is written. */
export async function setPersonActive(id: Uuid, active: boolean): Promise<void> {
  const { data, error } = await supabase.from('people').update({ active }).eq('id', id).select('id');
  if (error) fail(error, 'set person active');
  if (!data?.length) fail(null, 'set person active: not allowed or not found', 'not_found');
}

/** Open (not done) tasks per assignee. */
export async function openTaskCounts(): Promise<Map<Uuid, number>> {
  const { data, error } = await supabase.from('tasks').select('assignee_id').neq('status', 'done').limit(5000);
  if (error) fail(error, 'count open tasks');
  const out = new Map<Uuid, number>();
  for (const r of (data ?? []) as { assignee_id: Uuid | null }[]) {
    if (r.assignee_id) out.set(r.assignee_id, (out.get(r.assignee_id) ?? 0) + 1);
  }
  return out;
}
