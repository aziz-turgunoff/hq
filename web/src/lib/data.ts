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
//   getTask(id)                        one task, or null
//   createTask(input)                  client uuid, no RETURNING (cofounders insert under RLS)
//   updateTask(id, patch)              changed columns only; resolves to the saved row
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
//
// Pending deletes with Undo live in lib/pendingDeletes.ts (app-wide, not per screen). Task
// deletes use the same store: ids are uuids, so projects and tasks never collide.

import type { RealtimeChannel } from '@supabase/supabase-js';
import type { Currency, Goal, MemberRole, Project, Stage, Task, TaskComment, TaskStatus, Uuid } from '../../../shared/types';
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
     * when a two-step write stopped half way (setMember: old role removed, not restored).
     */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'DataError';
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
>;

/** Every key is optional and narrows the result (AND). No keys: everything the caller can see. */
export interface TaskQuery {
  projectId?: Uuid;
  /** true = tasks without a project (the owner's personal bucket). */
  personal?: boolean;
  assignee?: Uuid;
  createdBy?: Uuid;
  /** true = status is not done. */
  open?: boolean;
  limit?: number;
}

/** Trims text; empty notes become null, an empty date null. Only the keys present. */
function cleanTask<T extends TaskPatch>(p: T): T {
  const out = { ...p };
  if (out.title !== undefined) out.title = out.title.trim();
  if (out.notes !== undefined) out.notes = out.notes?.trim() || null;
  if (out.due_date !== undefined) out.due_date = out.due_date || null;
  return out;
}

export async function listTasks(q: TaskQuery = {}): Promise<Task[]> {
  let query = supabase.from('tasks').select('*');
  if (q.projectId !== undefined) query = query.eq('project_id', q.projectId);
  if (q.personal) query = query.is('project_id', null);
  if (q.assignee !== undefined) query = query.eq('assignee_id', q.assignee);
  if (q.createdBy !== undefined) query = query.eq('created_by', q.createdBy);
  if (q.open) query = query.neq('status', 'done');
  query = query.order('position');
  if (q.limit !== undefined) query = query.limit(q.limit);
  const { data, error } = await query;
  if (error) fail(error, 'list tasks');
  return (data ?? []) as Task[];
}

export async function getTask(id: Uuid): Promise<Task | null> {
  const { data, error } = await supabase.from('tasks').select('*').eq('id', id).maybeSingle();
  if (error?.code === MALFORMED_ID) return null;
  if (error) fail(error, 'get task');
  return (data as Task | null) ?? null;
}

/** New task: client uuid, INSERT without RETURNING (R7), then read back by id. */
export async function createTask(input: TaskInput): Promise<Task> {
  const id = crypto.randomUUID();
  const { error } = await supabase.from('tasks').insert({ id, ...cleanTask(input) });
  if (error) fail(error, 'create task');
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
  const body = cleanTask(patch);
  if (Object.keys(body).length > 0) {
    const { data, error } = await supabase.from('tasks').update(body).eq('id', id).select('id');
    if (error) fail(error, 'update task');
    if (!data?.length) fail(null, 'update task: not allowed or not found', 'not_found');
  }
  const saved = await getTask(id);
  if (!saved) fail(null, 'task updated but not visible', 'not_found');
  return saved;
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

/** Projects of tasks assigned to me (hq_my_task_projects): names for task-only friends. */
export async function listMyTaskProjects(): Promise<{ id: Uuid; name: string }[]> {
  const { data, error } = await supabase.rpc('hq_my_task_projects');
  if (error) fail(error, 'list my task projects');
  return (data ?? []) as { id: Uuid; name: string }[];
}

/** Realtime refresh for tasks and comments; same contract as subscribeProjects. */
export function subscribeTasks(onChange: () => void, opts: { enabled?: boolean } = {}): () => void {
  if (!(opts.enabled ?? REALTIME_TASKS)) return () => {};
  let channel: RealtimeChannel | null = supabase
    .channel(`tasks-${crypto.randomUUID()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => onChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'task_comments' }, () => onChange())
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
