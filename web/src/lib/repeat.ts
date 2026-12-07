// Repeat rules stored as text in tasks.repeat_rule (migration 005 check). Pure; no React.
import type { Language } from '../../../shared/types';
import { translate, type TKey } from '../i18n';

export type RepeatRule =
  | { kind: 'daily' }
  | { kind: 'weekly'; days: number[] } // ISO weekdays 1 (Mon) .. 7 (Sun), sorted, unique
  | { kind: 'monthly'; day: number } // 1..31
  | { kind: 'every'; n: number }; // 1..999 days

/** Null for null or anything the DB check would reject. */
export function parseRepeat(s: string | null): RepeatRule | null {
  if (s === null) return null;
  if (s === 'daily') return { kind: 'daily' };
  let m = /^weekly:([1-7](?:,[1-7]){0,6})$/.exec(s);
  if (m) return { kind: 'weekly', days: [...new Set(m[1].split(',').map(Number))].sort((a, b) => a - b) };
  m = /^monthly:([1-9]|[12][0-9]|3[01])$/.exec(s);
  if (m) return { kind: 'monthly', day: Number(m[1]) };
  m = /^every:([1-9][0-9]{0,2})$/.exec(s);
  if (m) return { kind: 'every', n: Number(m[1]) };
  return null;
}

/** The DB string; weekly days sorted ascending and unique. */
export function formatRepeat(r: RepeatRule): string {
  switch (r.kind) {
    case 'daily':
      return 'daily';
    case 'weekly':
      return `weekly:${[...new Set(r.days)].sort((a, b) => a - b).join(',')}`;
    case 'monthly':
      return `monthly:${r.day}`;
    case 'every':
      return `every:${r.n}`;
  }
}

const WEEKDAY_KEYS: TKey[] = ['repeat.d1', 'repeat.d2', 'repeat.d3', 'repeat.d4', 'repeat.d5', 'repeat.d6', 'repeat.d7'];

export function repeatLabel(r: RepeatRule, lang: Language): string {
  switch (r.kind) {
    case 'daily':
      return translate(lang, 'repeat.daily');
    case 'weekly': {
      const days = [...new Set(r.days)].sort((a, b) => a - b).map((d) => translate(lang, WEEKDAY_KEYS[d - 1]));
      return translate(lang, 'repeat.weekly', { days: days.join(', ') });
    }
    case 'monthly':
      return translate(lang, 'repeat.monthly', { day: r.day });
    case 'every':
      return translate(lang, 'repeat.every', { n: r.n });
  }
}
