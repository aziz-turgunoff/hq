import { describe, expect, it } from 'vitest';
import { formatRepeat } from './repeat';
import { ruleOfDraft, type Draft } from './repeatDraft';

const DB = /^(daily|weekly:[1-7](,[1-7]){0,6}|monthly:([1-9]|[12][0-9]|3[01])|every:[1-9][0-9]{0,2})$/;
const d = (over: Partial<Draft>): Draft => ({ kind: 'none', days: [], day: '', n: '', ...over });

describe('ruleOfDraft never produces an invalid rule', () => {
  it('incomplete_or_out_of_range_is_null', () => {
    const bad: Draft[] = [
      d({ kind: 'weekly', days: [] }),
      d({ kind: 'weekly', days: [0, 8] }),
      d({ kind: 'monthly', day: '' }),
      d({ kind: 'monthly', day: '0' }),
      d({ kind: 'monthly', day: '32' }),
      d({ kind: 'monthly', day: '007' }),
      d({ kind: 'monthly', day: '1a' }),
      d({ kind: 'every', n: '0' }),
      d({ kind: 'every', n: '1000' }),
      d({ kind: 'every', n: '007' }),
      d({ kind: 'every', n: '-5' }),
      d({ kind: 'every', n: '1.5' }),
      d({ kind: 'every', n: 'abc' }),
    ];
    for (const x of bad) expect(ruleOfDraft(x), JSON.stringify(x)).toBeNull();
  });

  it('valid_drafts_format_to_db_strings', () => {
    const cases: [Draft, string][] = [
      [d({ kind: 'daily' }), 'daily'],
      [d({ kind: 'weekly', days: [4, 1] }), 'weekly:1,4'],
      [d({ kind: 'monthly', day: '31' }), 'monthly:31'],
      [d({ kind: 'monthly', day: '1' }), 'monthly:1'],
      [d({ kind: 'every', n: '14' }), 'every:14'],
      [d({ kind: 'every', n: '999' }), 'every:999'],
    ];
    for (const [x, want] of cases) {
      const r = ruleOfDraft(x);
      expect(r).not.toBeNull();
      expect(r).not.toBe('');
      const s = formatRepeat(r as Exclude<typeof r, '' | null>);
      expect(s).toBe(want);
      expect(s).toMatch(DB);
    }
  });

  it('none_is_empty_string', () => {
    expect(ruleOfDraft(d({ kind: 'none' }))).toBe('');
  });
});
