// Words for the focus screen's numbers (minutes until a task, how long before a reminder fires).
// Pure apart from t(): the arithmetic is in focus.ts.
import { t } from '../i18n';
import type { ReminderInfo } from './focus';

/** "in 25 min", "in 1 h 55 min", "in 3 h" (the caller only asks for a positive number of minutes). */
export function untilText(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const when = h === 0 ? t('focus.inMin', { m }) : m === 0 ? t('focus.inH', { h }) : t('focus.inHMin', { h, m });
  return t('focus.in', { when });
}

/** "10 min before", "1 h before", "1 day before", "at the time". */
export function beforeText(minutes: number): string {
  if (minutes === 0) return t('focus.before0');
  if (minutes % 1440 === 0) return minutes === 1440 ? t('focus.beforeDay') : t('focus.beforeDays', { d: minutes / 1440 });
  if (minutes % 60 === 0) return t('focus.beforeH', { h: minutes / 60 });
  return t('focus.beforeMin', { m: minutes });
}

/** The sentence under the next action: "Reminder 30 min before · sent 14:00" or "... · at 15:50". */
export function reminderSentence(r: ReminderInfo): string {
  const at = r.daysAgo > 0 ? t('focus.reminderYesterday', { at: r.at }) : r.at;
  return t(r.sent ? 'focus.reminderSent' : 'focus.reminderAt', { before: beforeText(r.minutesBefore), at });
}
