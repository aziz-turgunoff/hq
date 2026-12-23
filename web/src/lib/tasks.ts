// Pure task rules (no React, no network): who may change what, form diffing, status columns,
// positions, and reading the imported notes. The UI mirrors RLS (002_rls.sql) and the
// tasks_guard trigger (001_schema.sql) here; the database stays the boundary.
import { tashkentDay } from '../../../shared/rank';
import {
  TASK_STATUSES,
  type Area,
  type MemberRole,
  type Task,
  type TaskStatus,
  type Uuid,
  type Visibility,
} from '../../../shared/types';
import type { MemberRef } from './data';
import { between, byPosition, placeAt, type Placement } from './position';

export type TaskField =
  | 'title'
  | 'notes'
  | 'project_id'
  | 'area'
  | 'status'
  | 'assignee_id'
  | 'visibility'
  | 'due_date'
  | 'due_time'
  | 'remind_minutes'
  | 'do_on'
  | 'repeat_rule'
  | 'money_flag'
  | 'waiting_flag'
  | 'position';

const ALL_FIELDS: readonly TaskField[] = [
  'title',
  'notes',
  'project_id',
  'area',
  'status',
  'assignee_id',
  'visibility',
  'due_date',
  'due_time',
  'remind_minutes',
  'do_on',
  'repeat_rule',
  'money_flag',
  'waiting_flag',
  'position',
];

/**
 * What an assignee who is not owner/cofounder may change on a task: tasks_guard's free columns. `do_on`
 * is listed because the task sheet and board treat it as a field of the task, but it is not a tasks
 * column: it is the viewer's private plan in task_plans (006), written through setDoOn.
 */
export const FRIEND_FIELDS = ['status', 'notes', 'position', 'do_on'] as const satisfies readonly TaskField[];

export interface Viewer {
  id: Uuid;
  is_owner: boolean;
}

export interface TaskAccess {
  /** Owner, or cofounder of the task's project: every field, move to another project, assign. */
  editAll: boolean;
  /** Fields the viewer may write. */
  fields: ReadonlySet<TaskField>;
  canDelete: boolean;
  /** task_comments insert policy: owner, cofounder of the project, or the assignee. */
  canComment: boolean;
}

/** do_on is the viewer's private plan (task_plans, 006): the assignee's own, and the owner also plans his personal tasks. Nobody plans someone else's task. */
export function canSetDoOn(task: Pick<Task, 'project_id' | 'assignee_id'>, viewer: Viewer | null): boolean {
  if (!viewer) return false;
  return task.assignee_id === viewer.id || (task.project_id === null && viewer.is_owner);
}

/**
 * The task sheet's "Do on" field (spec §5.1, §6.1): 'edit' when the viewer may plan the task as the
 * draft stands; 'moved' when he could, but the draft changes the saved project or assignee (the
 * database deletes the task's plans on that change, 006, so the field hides and nothing is sent);
 * 'hidden' otherwise. Nobody else is shown the value at all, not even read-only: it is the viewer's
 * own private plan.
 */
export function doOnField(input: {
  isNew: boolean;
  access: TaskAccess;
  saved: Pick<Task, 'project_id' | 'assignee_id'>;
  draft: Pick<Task, 'project_id' | 'assignee_id'>;
  viewer: Viewer | null;
}): 'edit' | 'moved' | 'hidden' {
  const { isNew, access, saved, draft, viewer } = input;
  const may = (isNew ? access.editAll : access.fields.has('do_on')) && canSetDoOn(draft, viewer);
  if (!may) return 'hidden';
  if (!isNew && (draft.project_id !== saved.project_id || draft.assignee_id !== saved.assignee_id)) return 'moved';
  return 'edit';
}

const NONE: TaskAccess = { editAll: false, fields: new Set(), canDelete: false, canComment: false };

export function isCofounderOf(members: readonly MemberRef[], personId: Uuid): boolean {
  return members.some((m) => m.person_id === personId && m.role === 'cofounder');
}

/** `members` are the memberships of the task's project (empty for personal tasks). */
export function taskAccess(
  task: Pick<Task, 'project_id' | 'assignee_id'>,
  viewer: Viewer | null,
  members: readonly MemberRef[],
): TaskAccess {
  if (!viewer) return NONE;
  const full = viewer.is_owner || (task.project_id !== null && isCofounderOf(members, viewer.id));
  if (full) {
    const fields = new Set(ALL_FIELDS);
    if (!canSetDoOn(task, viewer)) fields.delete('do_on');
    return { editAll: true, fields, canDelete: true, canComment: true };
  }
  if (task.project_id !== null && task.assignee_id === viewer.id) {
    return { editAll: false, fields: new Set(FRIEND_FIELDS), canDelete: false, canComment: true };
  }
  return NONE;
}

/** tasks insert policy: owner anywhere (incl. personal), cofounder in their project. */
export function canCreateTask(projectId: Uuid | null, viewer: Viewer | null, members: readonly MemberRef[]): boolean {
  if (!viewer) return false;
  if (viewer.is_owner) return true;
  return projectId !== null && isCofounderOf(members, viewer.id);
}

export type TaskPatch = Partial<Pick<Task, TaskField>>;

/** Only the keys the viewer may write (a friend's save can never trip tasks_guard). */
export function restrictPatch(patch: TaskPatch, access: TaskAccess): TaskPatch {
  const out: TaskPatch = {};
  for (const [k, v] of Object.entries(patch) as [TaskField, unknown][]) {
    if (access.fields.has(k)) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** The sheet's view of a task: optional text and the date are '' when empty. */
export interface TaskFormValues {
  title: string;
  notes: string;
  project_id: Uuid | null;
  assignee_id: Uuid | null;
  visibility: Visibility;
  due_date: string;
  /** 'HH:MM' Asia/Tashkent, '' when the task has a date only. */
  due_time: string;
  /** Minutes before due_time to remind, null when none. */
  remind_minutes: number | null;
  /** Day the assignee plans to do it, '' when none. */
  do_on: string;
  /** Stored repeat rule text (formatRepeat), '' when it does not repeat. */
  repeat_rule: string;
  area: Area;
  status: TaskStatus;
  money_flag: boolean;
  waiting_flag: boolean;
}

export function formOf(t: Task): TaskFormValues {
  return {
    title: t.title,
    notes: t.notes ?? '',
    project_id: t.project_id,
    assignee_id: t.assignee_id,
    visibility: t.visibility,
    due_date: t.due_date ?? '',
    due_time: formatDueTime(t.due_time),
    remind_minutes: t.remind_minutes ?? null,
    do_on: t.do_on ?? '',
    repeat_rule: t.repeat_rule ?? '',
    area: t.area,
    status: t.status,
    money_flag: t.money_flag,
    waiting_flag: t.waiting_flag,
  };
}

const opt = (s: string) => s.trim() || null;

/** The database's 'HH:MM:SS' as the 'HH:MM' shown and edited; '' for none. */
export function formatDueTime(time: string | null | undefined): string {
  return time ? time.slice(0, 5) : '';
}

/** The lead choices of the task sheet, in minutes (null = no reminder). */
export const REMIND_CHOICES: readonly (number | null)[] = [null, 0, 10, 30, 60, 1440];

/** Only what changed since the sheet opened, normalised the way it is stored. */
export function taskChanges(initial: TaskFormValues, draft: TaskFormValues): TaskPatch {
  const out: TaskPatch = {};
  if (draft.title.trim() !== initial.title.trim()) out.title = draft.title.trim();
  if (opt(draft.notes) !== opt(initial.notes)) out.notes = opt(draft.notes);
  if (draft.project_id !== initial.project_id) out.project_id = draft.project_id;
  if (draft.assignee_id !== initial.assignee_id) out.assignee_id = draft.assignee_id;
  if (draft.visibility !== initial.visibility) out.visibility = draft.visibility;
  if (opt(draft.due_date) !== opt(initial.due_date)) out.due_date = opt(draft.due_date);
  if (opt(draft.due_time) !== opt(initial.due_time)) out.due_time = opt(draft.due_time);
  if (draft.remind_minutes !== initial.remind_minutes) out.remind_minutes = draft.remind_minutes;
  if (opt(draft.do_on) !== opt(initial.do_on)) out.do_on = opt(draft.do_on);
  if (opt(draft.repeat_rule) !== opt(initial.repeat_rule)) out.repeat_rule = opt(draft.repeat_rule);
  if (draft.area !== initial.area) out.area = draft.area;
  if (draft.status !== initial.status) out.status = draft.status;
  if (draft.money_flag !== initial.money_flag) out.money_flag = draft.money_flag;
  if (draft.waiting_flag !== initial.waiting_flag) out.waiting_flag = draft.waiting_flag;
  return out;
}

type Sortable = Pick<Task, 'status' | 'position' | 'created_at'>;
export type StatusGroups<T extends Sortable = Task> = Record<TaskStatus, T[]>;

/** Tasks per status, each column in position order (then created_at). */
export function groupByStatus<T extends Sortable>(tasks: readonly T[]): StatusGroups<T> {
  const g = Object.fromEntries(TASK_STATUSES.map((s) => [s, [] as T[]])) as StatusGroups<T>;
  for (const t of tasks) (g[t.status] ?? g.todo).push(t);
  for (const s of TASK_STATUSES) g[s].sort(byPosition);
  return g;
}

/** Position after the last task of a column (a new or re-statused task goes to the end). */
export function endPosition(column: readonly { position: number }[]): number {
  return between(column.length ? column[column.length - 1].position : null, null);
}

/**
 * Where a task dropped at `index` goes (`column` without the moved task). Renumbering writes
 * other tasks' positions, which only owner/cofounder may do; for anyone else a tie keeps the
 * moved task level with its neighbours and the order falls back to created_at.
 */
export function placeTask(column: { id: string; position: number }[], index: number, canRenumber: boolean): Placement {
  const p = placeAt(column, index);
  if (canRenumber || p.renumber.length === 0) return p;
  const i = Math.max(0, Math.min(index, column.length));
  const prev = i > 0 ? column[i - 1].position : null;
  const next = i < column.length ? column[i].position : null;
  return { position: between(prev, next), renumber: [] };
}

/**
 * The "whole board / only this task" choice matters only for someone who would not see the
 * board anyway: shown when the task has a project and an assignee who is neither the owner nor
 * a cofounder of that project.
 */
export function showVisibility(
  projectId: Uuid | null,
  assigneeId: Uuid | null,
  members: readonly MemberRef[],
  ownerId: Uuid | null,
): boolean {
  if (!projectId || !assigneeId) return false;
  if (assigneeId === ownerId) return false;
  return !isCofounderOf(members, assigneeId);
}

/** Roles the viewer may give on this project: owner any, cofounder plain members only. */
export function memberRoleChoices(viewer: Viewer | null, members: readonly MemberRef[]): MemberRole[] {
  if (!viewer) return [];
  if (viewer.is_owner) return ['cofounder', 'member'];
  return isCofounderOf(members, viewer.id) ? ['member'] : [];
}

export function canRemoveMember(viewer: Viewer | null, role: MemberRole, members: readonly MemberRef[]): boolean {
  if (!viewer) return false;
  if (viewer.is_owner) return true;
  return role === 'member' && isCofounderOf(members, viewer.id);
}

const WAITING = /^[ \t]*Waiting on:[ \t]*(\S.*?)[ \t]*$/im;

/** "Waiting on: <name>" from imported notes, or null. */
export function waitingOn(notes: string | null): string | null {
  return notes?.match(WAITING)?.[1] ?? null;
}

/** First line worth showing on a card: skips "Waiting on:" and the "[v1] …" import trail. */
export function notePreview(notes: string | null): string | null {
  for (const line of (notes ?? '').split('\n')) {
    const s = line.trim();
    if (!s || WAITING.test(s) || s.startsWith('[v1]')) continue;
    return s;
  }
  return null;
}

const DAY_MS = 86_400_000;
const dayNum = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

/** Due date against today in Asia/Tashkent: overdue (before today), soon (within 3 days), later. */
export function dueState(due: string | null, now: Date): 'overdue' | 'soon' | 'later' | null {
  if (!due) return null;
  const diff = dayNum(due) - dayNum(tashkentDay(now));
  if (diff < 0) return 'overdue';
  return diff <= 3 ? 'soon' : 'later';
}
