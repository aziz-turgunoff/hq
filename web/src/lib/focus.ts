// Pure rules behind the Today focus screen (design decisions 2 to 4). No React, no network, no clock:
// `today` is a Tashkent date 'YYYY-MM-DD' (shared/rank.tashkentDay) and `nowMin` the minutes after
// midnight in Tashkent. A task is only ever described, never changed, here.
import type { Task } from '../../../shared/types';

/** 'HH:MM' or 'HH:MM:SS' to minutes after midnight. */
export function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/** Minutes after midnight in Asia/Tashkent (UTC+5, no daylight saving). */
export function tashkentMinutes(now: Date): number {
  return (now.getUTCHours() * 60 + now.getUTCMinutes() + 5 * 60) % 1440;
}

/** 'HH:MM' for display from a stored 'HH:MM:SS'. */
export const clock = (time: string): string => time.slice(0, 5);

const dayNumber = (date: string): number => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/** A timed task is "late today" (not overdue) once its time passed by more than this. */
export const GRACE_MIN = 30;
/** A timed task further away than this is not the hero while something untimed is ranked first. */
export const SOON_MIN = 120;

type Plannable = Pick<Task, 'id' | 'due_date' | 'due_time' | 'remind_minutes'>;

export interface NextPick<T extends Plannable> {
  task: T;
  /** soon = a timed task coming up; now = timed, started less than GRACE_MIN ago; top = the ranked first. */
  kind: 'soon' | 'now' | 'top';
  /** Minutes from now to the task's time (negative once it started); null for an untimed task. */
  minutesUntil: number | null;
}

/**
 * The one next action over `ranked` (open tasks of the viewer, best first). 1) The earliest timed task
 * of today that starts within SOON_MIN or began less than GRACE_MIN ago. 2) Otherwise the first open
 * untimed task, else the next timed one, else the first ranked. 3) Nothing: all clear. A task dated
 * before today never takes the hero; it has its own overdue block.
 */
export function nextAction<T extends Plannable>(ranked: readonly T[], today: string, nowMin: number): NextPick<T> | null {
  const live = ranked.filter((x) => x.due_date === null || x.due_date >= today);
  const timedToday = live
    .filter((x) => x.due_date === today && x.due_time)
    .sort((a, b) => minutesOf(a.due_time!) - minutesOf(b.due_time!));
  const soon = timedToday.find((x) => minutesOf(x.due_time!) >= nowMin - GRACE_MIN && minutesOf(x.due_time!) <= nowMin + SOON_MIN);
  const until = (x: T) => (x.due_date === today && x.due_time ? minutesOf(x.due_time) - nowMin : null);
  if (soon) return { task: soon, kind: minutesOf(soon.due_time!) <= nowMin ? 'now' : 'soon', minutesUntil: until(soon) };
  const later = timedToday.find((x) => minutesOf(x.due_time!) > nowMin);
  const untimed = live.find((x) => !(x.due_date === today && x.due_time));
  const top = untimed ?? later ?? live[0];
  if (!top) return null;
  return { task: top, kind: 'top', minutesUntil: until(top) };
}

export type Lateness = 'overdue' | 'late_today' | null;

/** overdue = the date has passed; late_today = timed, today, and the time passed more than GRACE_MIN ago. */
export function lateness(task: Pick<Task, 'due_date' | 'due_time'>, today: string, nowMin: number): Lateness {
  if (!task.due_date) return null;
  if (task.due_date < today) return 'overdue';
  if (task.due_date === today && task.due_time && minutesOf(task.due_time) + GRACE_MIN < nowMin) return 'late_today';
  return null;
}

/** For an overdue task: whole days since its date, and (when timed) whether it was yesterday. */
export function daysLate(task: Pick<Task, 'due_date'>, today: string): number {
  return task.due_date ? Math.max(0, dayNumber(today) - dayNumber(task.due_date)) : 0;
}

export interface ReminderInfo {
  minutesBefore: number;
  /** 'HH:MM' the reminder fires. */
  at: string;
  /** Whole days before today the reminder fires on (0 = today, 1 = yesterday, -1 = a later day). */
  daysAgo: number;
  /** The reminder time has already passed. */
  sent: boolean;
}

/** When the reminder fires and whether it already did; null for a task with no reminder. */
export function reminderOf(task: Plannable, today: string, nowMin: number): ReminderInfo | null {
  if (task.remind_minutes === null || task.due_time === null || task.due_date === null) return null;
  const dueAbs = dayNumber(task.due_date) * 1440 + minutesOf(task.due_time);
  const at = dueAbs - task.remind_minutes;
  const nowAbs = dayNumber(today) * 1440 + nowMin;
  const day = Math.floor(at / 1440);
  const inDay = at - day * 1440;
  return {
    minutesBefore: task.remind_minutes,
    at: `${String(Math.floor(inDay / 60)).padStart(2, '0')}:${String(inDay % 60).padStart(2, '0')}`,
    daysAgo: dayNumber(today) - day,
    sent: at <= nowAbs,
  };
}

export interface Schedule<T> {
  timed: T[];
  anytime: T[];
}

/**
 * Today's schedule from the tasks planned for today (the caller passes the board's Today column, minus
 * what is overdue): the ones due today at a time, by time; every other one under "anytime", in the given
 * (ranked) order.
 */
export function scheduleOf<T extends Pick<Task, 'due_date' | 'due_time'>>(tasks: readonly T[], today: string): Schedule<T> {
  const isTimed = (x: T) => x.due_date === today && !!x.due_time;
  return {
    timed: tasks.filter(isTimed).sort((a, b) => minutesOf(a.due_time!) - minutesOf(b.due_time!)),
    anytime: tasks.filter((x) => !isTimed(x)),
  };
}
