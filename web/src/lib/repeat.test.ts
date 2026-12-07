import { describe, expect, it } from 'vitest';
import { formatRepeat, parseRepeat, repeatLabel, type RepeatRule } from './repeat';

describe('repeat rule', () => {
  it('round_trips_every_kind', () => {
    for (const s of ['daily', 'weekly:1,4', 'monthly:31', 'every:14']) {
      const r = parseRepeat(s);
      expect(r).not.toBeNull();
      expect(formatRepeat(r as RepeatRule)).toBe(s);
    }
    expect(parseRepeat('weekly:1,4')).toEqual({ kind: 'weekly', days: [1, 4] });
    expect(parseRepeat('monthly:31')).toEqual({ kind: 'monthly', day: 31 });
    expect(parseRepeat('every:14')).toEqual({ kind: 'every', n: 14 });
  });

  it('formats_weekly_days_sorted_and_unique', () => {
    expect(formatRepeat({ kind: 'weekly', days: [4, 1, 1] })).toBe('weekly:1,4');
    expect(parseRepeat('weekly:4,1,1')).toEqual({ kind: 'weekly', days: [1, 4] });
  });

  it('returns_null_for_null_and_invalid', () => {
    for (const s of [null, '', 'hourly', 'weekly:', 'weekly:0', 'weekly:8', 'monthly:0', 'monthly:32', 'every:0', 'every:1000', 'every:x', 'daily ']) {
      expect(parseRepeat(s)).toBeNull();
    }
  });

  it('labels_in_both_languages', () => {
    expect(repeatLabel({ kind: 'daily' }, 'en')).toBe('Every day');
    expect(repeatLabel({ kind: 'weekly', days: [4, 1] }, 'en')).toBe('Every Mon, Thu');
    expect(repeatLabel({ kind: 'monthly', day: 31 }, 'en')).toBe('Monthly on day 31');
    expect(repeatLabel({ kind: 'every', n: 14 }, 'en')).toBe('Every 14 days');
    expect(repeatLabel({ kind: 'daily' }, 'ru')).toBe('Каждый день');
    expect(repeatLabel({ kind: 'weekly', days: [1, 4] }, 'ru')).toBe('Каждый пн, чт');
    expect(repeatLabel({ kind: 'monthly', day: 31 }, 'ru')).toBe('Ежемесячно, 31-го числа');
    expect(repeatLabel({ kind: 'every', n: 14 }, 'ru')).toBe('Каждые 14 дн.');
  });
});
