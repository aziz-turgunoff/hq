import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { cardNumbers, invented, luhn, scanText, scanTracked } from './privacy-scan.mjs';

describe('privacy scan (public repository)', () => {
  it('finds a Luhn-valid card number in any spacing, and nothing in ordinary numbers', () => {
    const n = invented(); // built at run time: no card-like literal in this file
    const group = (sep) => n.replace(/(\d{4})(?=\d)/g, `$1${sep}`);
    expect(luhn(n)).toBe(true);
    expect(cardNumbers(`pay ${n} now`)).toHaveLength(1);
    expect(cardNumbers(group(' '))).toHaveLength(1);
    expect(cardNumbers(group('-'))).toHaveLength(1);
    expect(cardNumbers(`card ${group(' ')}.`)).toHaveLength(1);
    for (const fine of ['1284.37', '1,284.37', 'last four 4417', '12000', '1700000000000', '2026-12-24T10:00:00+05:00', ['4242', '4242', '4242', '4242'].join(' '), '1'.repeat(16), "id: '11111111-1111-4111-8111-111111111111'", 'uuid 11000000-0000-4000-8000-000000000012']) {
      expect(cardNumbers(fine)).toHaveLength(0);
    }
  });
  it('reports where and why but never the matched value or the list entry', () => {
    const secret = 'zz-private-token-zz';
    const hits = scanText(`line one\nthe ${secret} is here`, [(l) => l.includes(secret)]);
    expect(hits).toEqual([{ line: 2, why: 'private list entry #1' }]);
    expect(JSON.stringify(hits)).not.toContain(secret);
  });
  it('no tracked file in this repository carries a card number', () => {
    const hits = scanTracked([]);
    expect(hits.map((h) => `${h.where} ${h.why}`)).toEqual([]);
  });
  it('the command line self-test passes', () => {
    expect(execFileSync('node', ['tools/privacy-scan.mjs', '--self-test'], { encoding: 'utf8' })).toContain('ok');
  });
});
