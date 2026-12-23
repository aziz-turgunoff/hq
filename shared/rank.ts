import type { Stage, TaskStatus } from './types';

export interface RankTask {
  id: string;
  title: string;
  status: TaskStatus;
  /** YYYY-MM-DD */
  due_date: string | null;
  money_flag: boolean;
  waiting_flag: boolean;
  updated_at: string;
  created_at: string;
  /** null = personal task, the stage rule is skipped */
  project_stage: Stage | null;
}

const TZ = 'Asia/Tashkent';
const DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const DAY_MS = 86_400_000;
const SOON_DAYS = 3;

/** YYYY-MM-DD of the given instant in Asia/Tashkent. */
export function tashkentDay(d: Date): string {
  return DAY_FMT.format(d);
}

/**
 * Sort key for a task's time of day within one day: 'HH:MM', and a task with no time sorts after the
 * timed ones. Date-only tasks all share the same key, so their order does not change.
 */
export function timeSortKey(time: string | null | undefined): string {
  return time ? time.slice(0, 5) : '99:99';
}

function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

/** 1 money / paying / scaling, 2 waiting, 3 due within 3 days or overdue, 4 the rest. */
function tier(t: RankTask, today: number): number {
  if (t.money_flag || t.project_stage === 'paying' || t.project_stage === 'scaling') return 1;
  if (t.waiting_flag) return 2;
  if (t.due_date && dayNumber(t.due_date) - today <= SOON_DAYS) return 3;
  return 4;
}

const dueKey = (t: RankTask) => (t.due_date ? dayNumber(t.due_date) : Infinity);

/** Open tasks ordered per spec 5.4; returns the first `limit`. */
export function rankToday(tasks: RankTask[], now: Date, limit = 3): RankTask[] {
  const today = dayNumber(tashkentDay(now));
  return tasks
    .filter((t) => t.status !== 'done')
    .map((t) => ({ t, tier: tier(t, today) }))
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      // in the deadline tier, overdue first = earliest due date first
      if (a.tier === 3 && dueKey(a.t) !== dueKey(b.t)) return dueKey(a.t) - dueKey(b.t);
      const upd = Date.parse(a.t.updated_at) - Date.parse(b.t.updated_at);
      if (upd !== 0) return upd;
      if (dueKey(a.t) !== dueKey(b.t)) return dueKey(a.t) < dueKey(b.t) ? -1 : 1;
      return Date.parse(a.t.created_at) - Date.parse(b.t.created_at);
    })
    .slice(0, limit)
    .map((x) => x.t);
}
