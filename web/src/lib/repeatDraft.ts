// Pure state of the repeat control: what the user has typed and the rule it stands for.
// Kept out of the component so the "never produce an invalid rule" invariant is unit-tested.
import { parseRepeat, type RepeatRule } from './repeat';

export type Kind = 'none' | RepeatRule['kind'];

export interface Draft {
  kind: Kind;
  days: number[];
  day: string;
  n: string;
}

export function draftOf(value: string): Draft {
  const r = parseRepeat(value || null);
  return {
    kind: r?.kind ?? 'none',
    days: r?.kind === 'weekly' ? r.days : [],
    day: r?.kind === 'monthly' ? String(r.day) : '',
    n: r?.kind === 'every' ? String(r.n) : '',
  };
}

/** Plain digits without a leading zero, within lo..hi. */
export const inRange = (s: string, lo: number, hi: number) => /^[1-9]\d{0,2}$/.test(s) && Number(s) >= lo && Number(s) <= hi;

/** The rule a draft stands for: '' for none, null while it is incomplete or out of range. */
export function ruleOfDraft(d: Draft): RepeatRule | '' | null {
  switch (d.kind) {
    case 'none':
      return '';
    case 'daily':
      return { kind: 'daily' };
    case 'weekly': {
      const days = [...new Set(d.days)].filter((x) => Number.isInteger(x) && x >= 1 && x <= 7);
      return days.length > 0 ? { kind: 'weekly', days } : null;
    }
    case 'monthly':
      return inRange(d.day, 1, 31) ? { kind: 'monthly', day: Number(d.day) } : null;
    case 'every':
      return inRange(d.n, 1, 999) ? { kind: 'every', n: Number(d.n) } : null;
  }
}
