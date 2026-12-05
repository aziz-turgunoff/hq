// Shared data layer: typed Supabase queries for the screens (Task 7 starts it; Tasks 8–10 add
// to it). Screens call these helpers and never build PostgREST queries themselves.
//
// Rules every helper follows:
// - RLS decides what a caller sees and may change. A write that RLS silently filters out
//   (0 rows) is reported as an error, never as success.
// - Inserts never ask for the row back (no `.select()` after `.insert()`): a non-owner's
//   INSERT ... RETURNING fails RLS (see 002_rls.sql). New rows get a client-generated id and
//   are read back by id afterwards.
// - Every helper throws `DataError` on failure; callers show a toast and roll back.
//
// Projects
//   listProjects()                     every project the caller can see, with its members
//   getProject(id)                     one project with members, or null
//   upsertProject(p)                   create (no id) or update (id); resolves to the saved row
//   moveProject(id, stage, position)   stage and/or order change from the board
//   deleteProject(id)                  real delete; members, tasks and money cascade
//   restoreRow(table, row)             re-insert a deleted row as it was (undo for leaf rows)
//   subscribeProjects(onChange)        realtime refresh hook; returns an unsubscribe function
// People
//   listPeopleBasic()                  id and name of everyone in HQ (people_basic view)

import type { RealtimeChannel } from '@supabase/supabase-js';
import type { MemberRole, Project, Stage, Uuid } from '../../../shared/types';
import { supabase } from './supabase';

export class DataError extends Error {
  constructor(
    message: string,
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

/** Editable fields of a project. Without `id` it is a new project. */
export interface ProjectInput {
  id?: Uuid;
  name: string;
  stage: Stage;
  description: string | null;
  next_step: string | null;
  position: number;
}

export interface PersonBasic {
  id: Uuid;
  name: string;
}

const PROJECT_SELECT = '*, members:project_members(person_id, role)';

function fail(error: { message: string; code?: string } | null, what: string): never {
  throw new DataError(error ? `${what}: ${error.message}` : what, error?.code);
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

/**
 * Creates a project (no `id`: a client-generated uuid, INSERT without RETURNING, then read
 * back) or updates one (PATCH by id). Resolves to the saved row with members.
 */
export async function upsertProject(p: ProjectInput): Promise<BoardProject> {
  const fields = {
    name: p.name.trim(),
    stage: p.stage,
    description: p.description?.trim() || null,
    next_step: p.next_step?.trim() || null,
    position: p.position,
  };
  let id = p.id;
  if (!id) {
    id = crypto.randomUUID();
    const { error } = await supabase.from('projects').insert({ id, ...fields });
    if (error) fail(error, 'create project');
  } else {
    const { data, error } = await supabase.from('projects').update(fields).eq('id', id).select('id');
    if (error) fail(error, 'update project');
    if (!data?.length) fail(null, 'update project: not allowed or not found');
  }
  const saved = await getProject(id);
  if (!saved) fail(null, 'project saved but not visible');
  return saved;
}

/** Moves a project on the board. Only `stage` and `position` change. */
export async function moveProject(id: Uuid, stage: Stage, position: number): Promise<void> {
  const { data, error } = await supabase.from('projects').update({ stage, position }).eq('id', id).select('id');
  if (error) fail(error, 'move project');
  if (!data?.length) fail(null, 'move project: not allowed or not found');
}

/** Deletes a project for real. Its members, tasks and money entries cascade. */
export async function deleteProject(id: Uuid): Promise<void> {
  const { data, error } = await supabase.from('projects').delete().eq('id', id).select('id');
  if (error) fail(error, 'delete project');
  if (!data?.length) fail(null, 'delete project: not allowed or not found');
}

/** Tables whose rows can be restored after a delete. */
export type RestorableTable = 'projects' | 'project_members' | 'tasks' | 'money_entries' | 'task_comments';

/**
 * Re-inserts a deleted row exactly as it was (same id), without RETURNING. Meant for undo of
 * rows with no dependants. A project delete is undone before it is sent instead (the board
 * commits the DELETE only when the Undo toast closes), because its tasks and money cascade
 * and re-inserting the project alone would not bring them back.
 */
export async function restoreRow(table: RestorableTable, row: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from(table).insert(row);
  if (error) fail(error, `restore ${table}`);
}

/**
 * Calls `onChange` when any visible project changes, through Supabase realtime. Needs
 * `projects` in the `supabase_realtime` publication; without it the channel subscribes but
 * gets no events, so screens also refetch on focus and after their own writes. A channel
 * error stops the subscription quietly (no reconnect loop).
 */
export function subscribeProjects(onChange: () => void): () => void {
  let channel: RealtimeChannel | null = supabase
    .channel('board-projects')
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
