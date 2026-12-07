// Pure helpers for the Today board's columns (spec §5.1–§5.3): column keys and names, where a task
// sits on a PlanBoard, and the due chip text. Placement itself is lib/plan.ts. No React.
import { tashkentDay } from '../../../../shared/rank';
import type { DateString, Task } from '../../../../shared/types';
import { getLang, t } from '../../i18n';
import type { PlanBoard } from '../../lib/plan';
import { shortDay } from '../../lib/taskLabels';
import { isOverdue } from '../../lib/today';

/** 'today', a future day (YYYY-MM-DD, tomorrow .. today+6), 'later' or 'none'. */
export type ColKey = string;
export type TodaySection = 'top' | 'also' | 'unassigned' | 'waiting';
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

/** The due chip of a card; null without a due date. */
export function dueChip(task: Pick<Task, 'due_date' | 'do_on'>, now: Date): DueChip | null {
  const due = task.due_date;
  if (!due) return null;
  const today = tashkentDay(now);
  if (isOverdue(due, now)) return { text: t('tasks.overdue', { date: shortDay(due) }), overdue: true, moved: false };
  const moved = !!task.do_on && task.do_on !== due;
  if (moved) return { text: t('plan.dueOn', { day: dayWord(due, today) }), overdue: false, moved: true };
  return { text: due === today ? t('plan.dueToday') : shortDay(due), overdue: false, moved: false };
}
