// Pure view rules of the Inbox screen (HQ360 auto-intake, design section 5): which label a card
// gets, which link is safe to render, how the audience reads, what the Edit sheet starts with and
// what it sends back, and which toast each Accept error gets. No React, no network.
import { AREAS, type Area } from '../../../shared/types';
import type { DismissReason, IntakeProposal } from '../../../shared/intake';
import type { TKey } from '../i18n';
import type { Audience } from './intake';
import { overridesFromTask } from './intake';
import { isUuid } from './router';
import { shortTime } from './taskLabels';
import type { TaskFormValues } from './tasks';

type Tr = (key: TKey, vars?: Record<string, string | number>) => string;

/** The card's kind label. A new_task filed as "waiting on someone" has its own label. */
export function kindKey(card: Pick<IntakeProposal, 'kind' | 'payload'>): TKey {
  switch (card.kind) {
    case 'new_task':
      return card.payload?.waiting_flag === true ? 'inbox.kind.waiting' : 'inbox.kind.newTask';
    case 'mark_done':
      return 'inbox.kind.looksDone';
    case 'set_status':
      return 'inbox.kind.statusChange';
    case 'new_project':
      return 'inbox.kind.newProject';
  }
}

export function reasonKey(reason: DismissReason): TKey {
  return `inbox.reason.${reason}`;
}

/** Only http and https become links; anything else (javascript:, data:, a relative path) is not one. */
export function safeHref(link: unknown): string | null {
  if (typeof link !== 'string' || link.trim() === '') return null;
  try {
    const url = new URL(link);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** "8 Dec, 21:40" in Tashkent time, or '' for a timestamp that is not a date. */
export function whenOf(ts: unknown): string {
  if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) return '';
  return shortTime(ts);
}

/**
 * The audience as one line. An id in `names` (a person with no row) is shown as "someone", once.
 * 'unknown' never reads as "Only you". A card that changes a task someone else holds says they
 * will see the change; a new task says it is visible to them.
 */
export function audienceText(audience: Audience, kind: IntakeProposal['kind'], tr: Tr): string {
  if (audience.kind === 'unknown') return tr('inbox.audience.unknown');
  if (audience.kind === 'only_you') return tr('inbox.audience.onlyYou');
  const shown: string[] = [];
  for (const n of audience.names) {
    const label = isUuid(n) ? tr('inbox.someone') : n;
    if (!shown.includes(label)) shown.push(label);
  }
  const names = shown.join(', ');
  const changes = kind === 'mark_done' || kind === 'set_status';
  return tr(changes ? 'inbox.audience.willSee' : 'inbox.audience.visibleTo', { names });
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * What the task Edit sheet starts with. The assignee follows hq_intake_accept: with an
 * assignee_id key (even null) in the payload it is taken as given; without one a waiting task
 * stays unassigned and any other task goes to the owner. The sheet must start there, because
 * saving always sends an assignee_id key.
 */
export function taskPrefill(payload: Record<string, unknown> | null | undefined, ownerId: string): Partial<TaskFormValues> {
  const p = payload ?? {};
  const waiting = p.waiting_flag === true;
  const decided = Object.prototype.hasOwnProperty.call(p, 'assignee_id');
  const assignee = decided ? (typeof p.assignee_id === 'string' ? p.assignee_id : null) : waiting ? null : ownerId;
  return {
    title: str(p.title),
    notes: str(p.notes),
    project_id: typeof p.project_id === 'string' ? p.project_id : null,
    assignee_id: assignee,
    due_date: str(p.due_date),
    area: (AREAS as readonly unknown[]).includes(p.area) ? (p.area as Area) : 'other',
    waiting_flag: waiting,
  };
}

/**
 * The Edit sheet's values as Accept overrides (only for the Edit save path and its audience
 * preview: overridesFromTask always sends the assignee_id key). A waiting task is unassigned.
 */
export function taskOverrides(d: Pick<TaskFormValues, 'title' | 'notes' | 'project_id' | 'area' | 'due_date' | 'assignee_id' | 'waiting_flag'>): Record<string, unknown> {
  return overridesFromTask({
    title: d.title.trim(),
    notes: d.notes.trim(),
    project_id: d.project_id,
    area: d.area,
    due_date: d.due_date,
    assignee_id: d.waiting_flag ? null : d.assignee_id,
    waiting_flag: d.waiting_flag,
  });
}

export function projectPrefill(payload: Record<string, unknown> | null | undefined): { name: string; description: string; next_step: string } {
  const p = payload ?? {};
  return { name: str(p.name), description: str(p.description), next_step: str(p.next_step) };
}

/** The new-project Edit sheet's values as Accept overrides (a stage cannot be overridden). */
export function projectOverrides(d: { name: string; description: string; next_step: string }): Record<string, unknown> {
  return { name: d.name.trim(), description: d.description.trim() || null, next_step: d.next_step.trim() || null };
}

/** The card as it will be once the overrides are applied (feed it to audienceOf after an Edit). */
export function mergedCard(card: IntakeProposal, overrides: Record<string, unknown>): IntakeProposal {
  return { ...card, payload: { ...card.payload, ...overrides } };
}

/** The toast for an Accept DataError code. */
export function acceptErrorKey(code: string | undefined): TKey {
  switch (code) {
    case 'already_decided':
      return 'inbox.toast.alreadyDecided';
    case 'not_found':
      return 'inbox.toast.notFound';
    case 'already_done':
      return 'inbox.toast.alreadyDone';
    case 'bad_override':
      return 'inbox.toast.badOverride';
    case 'forbidden':
      return 'inbox.toast.forbidden';
    default:
      return 'inbox.toast.failed';
  }
}

/** After these the card is gone or decided already: refresh the list. */
export const GONE_CODES: readonly string[] = ['already_decided', 'not_found', 'already_done'];
