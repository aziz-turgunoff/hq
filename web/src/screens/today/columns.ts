// Pure helpers for the Today board's columns (spec §5.1–§5.3): column keys and names, where a task
// sits on a PlanBoard, whether a drop changes anything, and the due chip text. Placement itself is
// lib/plan.ts. No React.
import { tashkentDay } from '../../../../shared/rank';
import type { DateString, Task } from '../../../../shared/types';
import { getLang, t } from '../../i18n';
import type { PlanBoard } from '../../lib/plan';
import { shortDay } from '../../lib/taskLabels';
import { formatDueTime } from '../../lib/tasks';
import { isOverdue } from '../../lib/today';

/** 'today', a future day (YYYY-MM-DD, tomorrow .. today+6), 'later' or 'none'. */
export type ColKey = string;
export type TodaySection = 'top' | 'also' | 'unassigned' | 'waiting';
/** How a card is drawn: the viewer's own (plannable), an unassigned project task, or one he waits on. */
export type CardKind = 'mine' | 'unassigned' | 'waiting';
export interface Placement {
  col: ColKey;
  /** The group inside the Today column; null elsewhere. */
  section: TodaySection | null;
}

export const TODAY = 'today';
export const LATER = 'later';
export const NONE = 'none';

/** `day` plus `n` calendar days (UTC date math, no DST effects). */
export function addDays(day: DateString, n: number): DateString {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Every column in board order: Today, the 6 following days, Later, No date. */
export function colKeys(board: PlanBoard): ColKey[] {
  return [TODAY, ...board.days.map((d) => d.date), LATER, NONE];
}

/**
 * The day column one step `dir` from `from`, over the day strip only (Today and the dated columns,
 * in colKeys order). Null past either end, and for Later, No date or no source column.
 */
export function neighbourDay(keys: ColKey[], from: ColKey | null, dir: -1 | 1): ColKey | null {
  if (from === null || from === LATER || from === NONE) return null;
  const days = keys.filter((k) => k !== LATER && k !== NONE);
  const i = days.indexOf(from);
  if (i < 0) return null;
  return days[i + dir] ?? null;
}

/**
 * Roving-focus arithmetic for a menu of `count` items: ArrowDown / ArrowUp step with wrap-around,
 * Home and End jump to the ends. Returns the new index (0 for an empty menu).
 */
export function nextMenuIndex(current: number, count: number, key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End'): number {
  if (count <= 0) return 0;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const step = key === 'ArrowDown' ? 1 : -1;
  return (((current + step) % count) + count) % count;
}

/** Where task `id` is shown, or null when it is not on the board. */
export function placeOf(board: PlanBoard, id: string): Placement | null {
  for (const section of ['top', 'also', 'unassigned', 'waiting'] as const) {
    if (board.today[section].some((x) => x.id === id)) return { col: TODAY, section };
  }
  for (const d of board.days) if (d.items.some((i) => i.task.id === id)) return { col: d.date, section: null };
  if (board.later.some((i) => i.task.id === id)) return { col: LATER, section: null };
  if (board.none.some((i) => i.task.id === id)) return { col: NONE, section: null };
  return null;
}

/**
 * A drop on the column the card already sits in (Today included) is a no-op: writing do_on again
 * would bump updated_at, and rankToday breaks ties by the oldest update, so a top-3 card could drop
 * out with no visible reason. No date and Later are judged by value (Later always picks a new date).
 */
export function dropKeepsPlace(from: Placement | null, key: ColKey): boolean {
  return key !== NONE && key !== LATER && from?.col === key;
}

/** The do_on value a drop on `key` writes ('later' has no value of its own: it asks for a date). */
export function dayOf(key: ColKey, today: DateString): DateString | null {
  if (key === NONE) return null;
  if (key === TODAY) return today;
  return key;
}

const locale = () => (getLang() === 'ru' ? 'ru-RU' : 'en-GB');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Wed" / "Ср" for a YYYY-MM-DD day. */
export function weekdayShort(day: DateString): string {
  return cap(new Intl.DateTimeFormat(locale(), { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`)).replace('.', ''));
}

function dayNum(day: DateString): string {
  return String(Number(day.slice(8, 10)));
}

/** Column name: Today, Tomorrow, the weekday, Later, No date. */
export function colName(key: ColKey, today: DateString): string {
  if (key === TODAY) return t('plan.colToday');
  if (key === LATER) return t('plan.colLater');
  if (key === NONE) return t('plan.colNone');
  if (key === addDays(today, 1)) return t('plan.colTomorrow');
  return weekdayShort(key);
}

/** Small text beside the name: "Mon 7" for Today and Tomorrow, "9" for the other days. */
export function colSub(key: ColKey, today: DateString): string {
  if (key === LATER || key === NONE) return '';
  const day = key === TODAY ? today : key;
  return key === TODAY || key === addDays(today, 1) ? `${weekdayShort(day)} ${dayNum(day)}` : dayNum(day);
}

/** A day as a word relative to today: "today", the weekday within the coming week, else "9 Dec". */
function dayWord(day: DateString, today: DateString): string {
  if (day === today) return t('plan.todayWord');
  if (day > today && day <= addDays(today, 6)) return weekdayShort(day);
  return shortDay(day);
}

export interface DueChip {
  text: string;
  overdue: boolean;
  /** The task is planned for a day other than its due date ("due Fri"). */
  moved: boolean;
}

/**
 * A card's due chip. do_on is the holder's own plan (spec §6.1): only the viewer's own cards read it;
 * a waiting card (a friend holds it) or an unassigned one shows its plain due date, never "due Fri".
 */
export function cardDueChip(task: DueChipTask, kind: CardKind, now: Date): DueChip | null {
  return dueChip(kind === 'mine' ? task : { due_date: task.due_date, due_time: task.due_time, do_on: null }, now);
}

/** What a due chip reads: the date, the viewer's plan, and the optional time of day (009). */
export type DueChipTask = Pick<Task, 'due_date' | 'do_on'> & Partial<Pick<Task, 'due_time'>>;

/**
 * The due chip of a card; null without a due date. A task with a time reads "Today 14:30"; overdue
 * stays a matter of the date alone, so a date-only task reads exactly as before.
 */
export function dueChip(task: DueChipTask, now: Date): DueChip | null {
  const due = task.due_date;
  if (!due) return null;
  const today = tashkentDay(now);
  const at = formatDueTime(task.due_time);
  const withTime = (text: string) => (at ? `${text} ${at}` : text);
  if (isOverdue(due, now)) return { text: withTime(t('tasks.overdue', { date: shortDay(due) })), overdue: true, moved: false };
  const moved = !!task.do_on && task.do_on !== due;
  if (moved) return { text: withTime(t('plan.dueOn', { day: dayWord(due, today) })), overdue: false, moved: true };
  return { text: withTime(due === today ? t('plan.dueToday') : shortDay(due)), overdue: false, moved: false };
}
