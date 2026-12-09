// Data layer and pure helpers of the Inbox (HQ360 auto-intake). Design: docs/2026-12-09-hq360-auto-intake-design.md
// (section 5); the database side is supabase/migrations/007_intake.sql.
//
// Everything here runs as the signed-in user under RLS (the anon client): the intake tables are
// owner-only, so for anyone else every read is empty and Accept answers 'forbidden'. No service key.
//
// Errors are DataError with a CODE, never prose, so the screen can pick its own translated text:
//   already_decided | not_found | already_done | changed_since | bad_override   Accept's named errors
//   forbidden                                                                    42501, not the owner
//   failed                                                                       anything else from Accept
//                                                                                (raw 22P02 / 22007 / 23514 ...)
// Reads and Dismiss pass the Postgres code through like the rest of data.ts; 'not_found' when 0 rows.
//
//   listOpenProposals()                         open cards, newest first_seen first
//   countOpenProposals()                        how many are open (head count; the Today chip)
//   acceptProposal(id, overrides?, confirm?)    one rpc hq_intake_accept; resolves to what it made or changed
//   dismissProposal(id, reason?)                open -> dismissed; 0 rows -> 'not_found'
//   lastRun()                                   latest ok or failed run, or null
//   decisionStats(sinceIso)                     accepted / dismissed counts decided since a time
// Pure: audienceOf, lastRunState, overridesFromTask.

import { STALE_RUN_HOURS, type DismissReason, type IntakeProposal, type IntakeRun } from '../../../shared/intake';
import { DataError } from './data';
import { supabase } from './supabase';

const lc = (v: string): string => v.toLowerCase();

const ACCEPT_ERRORS = ['already_decided', 'not_found', 'already_done', 'changed_since', 'bad_override'] as const;

function fail(error: { message?: string; code?: string } | null, what: string, code?: string): never {
  throw new DataError(error?.message ? `${what}: ${error.message}` : what, error?.code ?? code);
}

/** The named Postgres messages of hq_intake_accept become their own code; 42501 is 'forbidden'; the rest 'failed'. */
function acceptCode(error: { message?: string; code?: string }): string {
  const message = (error.message ?? '').trim();
  const named = ACCEPT_ERRORS.find((n) => message === n);
  if (named) return named;
  if (error.code === '42501') return 'forbidden';
  return 'failed';
}

// ---------------------------------------------------------------- reads and writes

/** Open cards, newest first_seen first. */
export async function listOpenProposals(): Promise<IntakeProposal[]> {
  const { data, error } = await supabase
    .from('intake_proposals')
    .select('*')
    .eq('status', 'open')
    .order('first_seen', { ascending: false });
  if (error) fail(error, 'list inbox');
  return (data ?? []) as IntakeProposal[];
}

/** How many cards are open (the "Inbox · N" chip on Today): a head count, no rows. */
export async function countOpenProposals(): Promise<number> {
  const { count, error } = await supabase.from('intake_proposals').select('id', { count: 'exact', head: true }).eq('status', 'open');
  if (error) fail(error, 'count open');
  return count ?? 0;
}

/**
 * Applies one open card as one atomic step in the database. `overrides` are the Edit sheet's values
 * (see overridesFromTask); `confirmChanged` is the owner's yes after a 'changed_since' answer.
 */
export async function acceptProposal(
  id: string,
  overrides: Record<string, unknown> = {},
  confirmChanged = false,
): Promise<{ table: 'tasks' | 'projects'; id: string }> {
  const { data, error } = await supabase.rpc('hq_intake_accept', {
    p_id: id,
    p_overrides: overrides,
    p_confirm_changed: confirmChanged,
  });
  if (error) throw new DataError(`accept: ${error.message}`, acceptCode(error));
  const out = data as { table?: unknown; id?: unknown } | null;
  if (!out || (out.table !== 'tasks' && out.table !== 'projects') || typeof out.id !== 'string') {
    throw new DataError('accept: no result', 'failed');
  }
  return { table: out.table, id: out.id };
}

/** Open -> dismissed. 0 rows: already decided, gone, or not allowed -> 'not_found'. */
export async function dismissProposal(id: string, reason?: DismissReason): Promise<void> {
  const { data, error } = await supabase
    .from('intake_proposals')
    .update({ status: 'dismissed', decided_at: new Date().toISOString(), dismiss_reason: reason ?? null })
    .eq('id', id)
    .eq('status', 'open')
    .select('id');
  if (error) fail(error, 'dismiss');
  if (!data?.length) fail(null, 'dismiss: not allowed or not found', 'not_found');
}

/** The latest finished run (ok or failed) by started_at; a run still 'running' is not a result yet. */
export async function lastRun(): Promise<IntakeRun | null> {
  const { data, error } = await supabase
    .from('intake_runs')
    .select('*')
    .in('status', ['ok', 'failed'])
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) fail(error, 'last run');
  return (data as IntakeRun | null) ?? null;
}

/** How many cards were accepted / dismissed since `sinceIso` (by decided_at): the Inbox's precision line. */
export async function decisionStats(sinceIso: string): Promise<{ accepted: number; dismissed: number }> {
  const count = async (status: 'accepted' | 'dismissed'): Promise<number> => {
    const { count: n, error } = await supabase
      .from('intake_proposals')
      .select('id', { count: 'exact', head: true })
      .eq('status', status)
      .gte('decided_at', sinceIso);
    if (error) fail(error, `count ${status}`);
    return n ?? 0;
  };
  const [accepted, dismissed] = await Promise.all([count('accepted'), count('dismissed')]);
  return { accepted, dismissed };
}

// ---------------------------------------------------------------- pure helpers

export type Audience = { kind: 'only_you' } | { kind: 'people'; names: string[] } | { kind: 'unknown' };

/**
 * Who will see the task a card makes or changes. The safe direction is "more people than will
 * actually see it, never fewer", so nothing is guessed away:
 *  - new_task: the card's own project_id and assignee_id. Project members come first (co-founders,
 *    then members), then an assignee who is not already listed (an assignee outside the project sees
 *    the task too). No project and no other person -> 'only_you'.
 *  - mark_done / set_status: the payload only carries task_id, so the caller passes `tasks` (id,
 *    project_id, assignee_id of tasks it has loaded) and the target's project and assignee are used.
 *    A target that is not in `tasks` is 'unknown': the screen must say so rather than claim 'only_you'.
 *  - new_project: 'only_you'.
 * In a project, everyone who holds a task of visibility 'board' in it sees the whole board (hq_can_see_board,
 * 001_schema.sql), so they see the card's task as well: the assignees of such tasks in `tasks` are listed after the
 * members and the assignee. A task passed without `visibility` counts as board-visible (more people, never fewer).
 * The caller must pass the project's tasks for a new_task in a project too, not only for mark_done / set_status.
 * The owner never counts as "someone else": a person with is_owner is left out when `people` carries
 * the flag (without it the owner is listed, which is the safe side). An id with no row in `people`
 * is shown by its id.
 * Ids (project, person, task) are compared case-insensitively.
 * It takes ONE card: after Edit the screen must pass a merged card `{...card, payload: {...payload, ...overrides}}`.
 * An `assignee_id` key (even null) in overrides means "assignee decided" in SQL, so the Edit sheet must
 * initialise the assignee to the owner when the payload has none.
 * `names` may contain a raw id for an unknown person: the screen must mask or localise it.
 */
export function audienceOf(
  card: IntakeProposal,
  projects: { id: string; name: string }[],
  members: { project_id: string; person_id: string; role: 'cofounder' | 'member' }[],
  people: { id: string; name: string; is_owner?: boolean }[],
  tasks: { id: string; project_id: string | null; assignee_id: string | null; visibility?: string }[] = [],
): Audience {
  void projects; // kept in the signature (project names are the screen's concern); membership is what decides
  if (card.kind === 'new_project') return { kind: 'only_you' };

  const p = card.payload ?? {};
  let projectId: string | null;
  let assigneeId: string | null;
  if (card.kind === 'new_task') {
    projectId = typeof p.project_id === 'string' ? p.project_id : null;
    assigneeId = typeof p.assignee_id === 'string' ? p.assignee_id : null;
  } else {
    const target = typeof p.task_id === 'string' ? lc(p.task_id) : null;
    const task = target ? tasks.find((t) => lc(t.id) === target) : undefined;
    if (!task) return { kind: 'unknown' };
    projectId = task.project_id;
    assigneeId = task.assignee_id;
  }

  // Ids compare case-insensitively: validatePayload accepts uppercase uuids and Postgres casts them
  // at Accept time, so an uppercase project_id must still find its members.
  const ids: string[] = [];
  const add = (personId: string) => {
    const k = lc(personId);
    if (!ids.includes(k)) ids.push(k);
  };
  if (projectId) {
    const inProject = members.filter((m) => lc(m.project_id) === lc(projectId));
    for (const m of inProject.filter((x) => x.role === 'cofounder')) add(m.person_id);
    for (const m of inProject.filter((x) => x.role !== 'cofounder')) add(m.person_id);
  }
  if (assigneeId) add(assigneeId);
  if (projectId) {
    for (const t of tasks) {
      if (t.assignee_id && t.project_id && lc(t.project_id) === lc(projectId) && t.visibility !== 'task') add(t.assignee_id);
    }
  }

  const byId = new Map(people.map((x) => [lc(x.id), x]));
  const names = ids.filter((id) => !byId.get(id)?.is_owner).map((id) => byId.get(id)?.name ?? id);
  return names.length === 0 ? { kind: 'only_you' } : { kind: 'people', names };
}

/**
 * The Inbox's one-line state of the check: 'none' (never ran), 'failed' (the latest run failed),
 * 'stale' (older than STALE_RUN_HOURS), else 'ok'. A run's age is counted from when it finished.
 */
export function lastRunState(run: IntakeRun | null, now: Date): 'none' | 'ok' | 'stale' | 'failed' {
  if (!run) return 'none';
  if (run.status === 'failed') return 'failed';
  const at = Date.parse(run.finished_at ?? run.started_at);
  if (Number.isNaN(at)) return 'stale';
  return now.getTime() - at > STALE_RUN_HOURS * 3_600_000 ? 'stale' : 'ok';
}

// The keys hq_intake_accept reads for a new_task (007_intake.sql). task_id is not among them: an
// override cannot point a card at another task.
const OVERRIDE_KEYS = ['title', 'notes', 'project_id', 'area', 'due_date', 'assignee_id', 'waiting_flag'] as const;

// '' (a cleared text or select field) is sent as null; the assignee_id key itself is always present.
const NULLABLE_EMPTY = new Set<string>(['notes', 'project_id', 'due_date', 'assignee_id']);

/**
 * The Edit sheet's values as Accept overrides: exactly the whitelisted keys, undefined left out.
 * An explicit null (no assignee) and false (not waiting) are kept: Accept reads a present
 * assignee_id key, even null, as "assignee decided".
 */
export function overridesFromTask(values: {
  title: string;
  notes: string | null;
  project_id: string | null;
  area: string;
  due_date: string | null;
  assignee_id: string | null;
  waiting_flag: boolean;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of OVERRIDE_KEYS) {
    const v = (values as Record<string, unknown>)[key];
    if (v === undefined) continue;
    out[key] = v === '' && NULLABLE_EMPTY.has(key) ? null : v;
  }
  return out;
}
