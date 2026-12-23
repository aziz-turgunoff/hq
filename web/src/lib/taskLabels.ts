// Status and area names, status colours and short dates for task screens.
import type { Area, TaskStatus } from '../../../shared/types';
import { getLang, t, type TKey } from '../i18n';

export const statusLabel = (s: TaskStatus) => t(`status.${s}` as TKey);
export const areaLabel = (a: Area) => t(`area.${a}` as TKey);
/** The reminder lead choices of the task sheet: null, 0, 10, 30, 60, 1440 minutes. */
export const remindLabel = (m: number | null) => t(`remind.${m === null ? 'none' : m}` as TKey);

const STATUS_COLORS: Record<TaskStatus, string> = {
  todo: 'var(--label-3)',
  doing: 'var(--stage-building)',
  blocked: 'var(--warning)',
  done: 'var(--success)',
};
export const statusColor = (s: TaskStatus) => STATUS_COLORS[s];

/** "7 Dec" / "7 дек." for a YYYY-MM-DD date (no time zone shift: read as a calendar day). */
export function shortDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
}

/** "7 Dec, 14:05" for a timestamp, in Asia/Tashkent. */
export function shortTime(ts: string): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Tashkent',
  }).format(new Date(ts));
}

export function firstName(name: string | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}
