// Pure rules behind the Today screen (spec 5.1, 5.4; controller ruling R20). No React, no network.
// Ranking itself is shared/rank.ts (also used by the MCP connector); this file only prepares its
// input and builds the "waiting on others" list.
import { rankToday, tashkentDay, type RankTask } from '../../../shared/rank';
import type { Stage, Task, Uuid } from '../../../shared/types';
import { dueState, waitingOn } from './tasks';

const byCreated = (a: Task, b: Task) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1);

/**
 * R20: tasks the owner is waiting on others for. Created by `meId`, not done, and either handed
 * to someone else, or unassigned with the "someone is waiting" flag. Oldest first.
 */
export function waitingOnOthers(tasks: readonly Task[], meId: Uuid): Task[] {
  return tasks
    .filter(
      (t) =>
        t.created_by === meId &&
        t.status !== 'done' &&
        (t.assignee_id !== null ? t.assignee_id !== meId : t.waiting_flag),
    )
    .sort(byCreated);
}

/** Who a waiting task is waiting on: the assignee's name, else the "Waiting on: <name>" note line. */
export function waitingWho(task: Task, names: ReadonlyMap<string, string>): string | null {
  return (task.assignee_id && names.get(task.assignee_id)) || waitingOn(task.notes);
}

/** A due date before today's date in Asia/Tashkent (tashkentDay), not the device's own day. */
export function isOverdue(due: string | null, now: Date): boolean {
  return dueState(due, now) === 'overdue';
}

/** A friend's Today: their open tasks by due date, undated last (oldest first within a tie). */
export function friendOrder(tasks: readonly Task[]): Task[] {
  return tasks
    .filter((t) => t.status !== 'done')
    .sort((a, b) => {
      if (a.due_date !== b.due_date) {
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return a.due_date < b.due_date ? -1 : 1;
      }
      return byCreated(a, b);
    });
}

export interface TodayInput {
  /** Every open task the caller can see. */
  tasks: readonly Task[];
  meId: Uuid;
  isOwner: boolean;
  /** Stage of a task's project (null for personal tasks or when the project is not visible). */
  stageOf: (projectId: string | null) => Stage | null;
  now: Date;
}

export interface TodayLists {
  /** The caller's own open tasks, best first. The top 3 are `mine.slice(0, 3)`. */
  mine: Task[];
  /** Owner only: R20 list. */
  waiting: Task[];
}

export function todayLists({ tasks, meId, isOwner, stageOf, now }: TodayInput): TodayLists {
  const own = tasks.filter((t) => t.assignee_id === meId && t.status !== 'done');
  if (!isOwner) return { mine: friendOrder(own), waiting: [] };
  const byId = new Map(own.map((t) => [t.id, t]));
  const ranked: RankTask[] = own.map((t) => ({ ...t, project_stage: stageOf(t.project_id) }));
  const mine = rankToday(ranked, now, Infinity).map((r) => byId.get(r.id)!);
  return { mine, waiting: waitingOnOthers(tasks, meId) };
}

/** First day of the current month in Asia/Tashkent (goals.month is a date on the 1st). */
export function monthStart(now: Date): string {
  return `${tashkentDay(now).slice(0, 7)}-01`;
}

/**
 * Amount typed by a person. Spaces (also NBSP and the narrow NBSP ru-RU prints) group
 * thousands: "1 500 000". A comma followed by groups of exactly 3 digits groups thousands, as
 * the app itself prints en amounts: "1,200" is 1200, "1,200,000.50" is 1200000.5. A comma is a
 * decimal point only with 1-2 digits after it at the end: "2,5", "99,30", "1 200,50".
 * A dot mirrors that: groups of exactly 3 digits after it group thousands ("150.000" is 150000,
 * "1.200.000,50" is 1200000.5); a dot is a decimal point only with 1-2 digits after it at the
 * end ("2.5", "99.30"). Anything else ("1,2345", "1200,000", "1200.000", "1.2345") is NaN rather
 * than a guess, so an amount is never silently 1000 times too small.
 * Empty is null; junk or a negative is NaN.
 */
export function parseAmount(raw: string): number | null {
  const s = raw.replace(/\s/g, '');
  if (!s) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) return Number(s.replace(/,/g, ''));
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d{1,2})?$/.test(s)) return Number(s.replace(/\./g, '').replace(',', '.'));
  if (/^\d+,\d{1,2}$/.test(s)) return Number(s.replace(',', '.'));
  return /^\d+(\.\d{1,2})?$/.test(s) ? Number(s) : NaN;
}
