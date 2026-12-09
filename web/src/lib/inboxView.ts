// Pure view rules of the Inbox screen (HQ360 auto-intake, design section 5): which label a card
// gets, which link is safe to render, how the audience reads, what the Edit sheet starts with and
// what it sends back, and which toast each Accept error gets. No React, no network.
import { AREAS, type Area } from '../../../shared/types';
import { EXPIRE_DAYS, type DismissReason, type IntakeProposal } from '../../../shared/intake';
import type { TKey } from '../i18n';
import type { Audience } from './intake';
import { overridesFromTask } from './intake';
import { isUuid } from './router';
import { shortDay, shortTime } from './taskLabels';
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

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * "8 Dec, 21:40" in Tashkent time, "8 Dec" for a date with no time (shortTime would invent a 05:00), or ''
 * for something that is not a date.
 */
export function whenOf(ts: unknown): string {
  if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) return '';
  return DATE_ONLY.test(ts) ? shortDay(ts) : shortTime(ts);
}

/** The host a safe link goes to, shown next to "Open source" so the destination is not a surprise (null for an unsafe link). */
export function hostOf(link: unknown): string | null {
  const href = safeHref(link);
  if (!href) return null;
  return new URL(href).hostname.replace(/^www\./, '') || null;
}

/** A card that was first seen more than EXPIRE_DAYS ago and is still open: the check that expires old cards has not run. */
export function isOldCard(card: Pick<IntakeProposal, 'first_seen'>, now: Date): boolean {
  const seen = Date.parse(card.first_seen);
  return !Number.isNaN(seen) && now.getTime() - seen > EXPIRE_DAYS * 86_400_000;
}

export interface PayloadRow {
  label: TKey;
  value: string;
}

/**
 * What Accept will write, as label and value rows (the card's summary is the model's one-liner; the payload is
 * what becomes the task or project). A title or name that only repeats the summary, and any empty field, is left
 * out. An assignee with no row in `names` shows as "someone", never as an id.
 */
export function payloadRows(card: Pick<IntakeProposal, 'kind' | 'payload' | 'summary'>, names: ReadonlyMap<string, string>, tr: Tr): PayloadRow[] {
  const p = card.payload !== null && typeof card.payload === 'object' ? card.payload : {};
  const rows: PayloadRow[] = [];
  const add = (label: TKey, value: unknown) => {
    const v = typeof value === 'string' ? value.trim() : '';
    if (v) rows.push({ label, value: v });
  };
  const summary = str(card.summary).trim();
  const differs = (v: unknown) => (typeof v === 'string' && v.trim() !== summary ? v : '');
  const nameOf = (id: string) => {
    const k = id.toLowerCase();
    for (const [pid, name] of names) if (pid.toLowerCase() === k) return name;
    return tr('inbox.someone');
  };
  switch (card.kind) {
    case 'new_task':
      add('task.name', differs(p.title));
      add('task.notes', p.notes);
      if (typeof p.due_date === 'string' && p.due_date) add('task.due', DATE_ONLY.test(p.due_date) ? shortDay(p.due_date) : p.due_date);
      if (typeof p.assignee_id === 'string' && p.assignee_id) add('task.assignee', nameOf(p.assignee_id));
      break;
    case 'new_project':
      add('project.name', differs(p.name));
      add('project.description', p.description);
      add('project.nextStep', p.next_step);
      break;
    case 'set_status':
      if (p.status === 'todo' || p.status === 'doing' || p.status === 'blocked') add('task.status', tr(`status.${p.status}` as TKey));
      break;
    case 'mark_done':
      break;
  }
  return rows;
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
