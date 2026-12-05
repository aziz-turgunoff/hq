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
//
// Pending deletes with Undo live in lib/pendingDeletes.ts (app-wide, not per screen).

import type { RealtimeChannel } from '@supabase/supabase-js';
import type { MemberRole, Project, Stage, Uuid } from '../../../shared/types';
import { supabase } from './supabase';

/**
 * Realtime for projects needs `projects` and `project_members` in the `supabase_realtime`
 * publication. Today the publication is empty (checked 6 Dec 2026), so a subscription would
 * open a socket that the server refuses. Flip to true once the tables are added:
 *   alter publication supabase_realtime add table public.projects, public.project_members;
 * Until then screens refetch on focus / visibility and after their own writes.
 */
export const REALTIME_PROJECTS = false;

export class DataError extends Error {
  constructor(
    message: string,
    /** PostgREST/Postgres code, or 'not_found' when RLS or a missing row left 0 rows. */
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
