import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardNumbers, invented, listProblems, loadList, luhn, scanRange, scanText, scanTracked } from './privacy-scan.mjs';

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

describe('every commit of a push is scanned, and the hook cannot pass silently', () => {
  const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  const commit = (cwd, file, text, msg) => {
    writeFileSync(join(cwd, file), text);
    sh(cwd, 'add', '-A');
    sh(cwd, 'commit', '-q', '-m', msg);
  };
  const secret = 'zz-planted-secret-zz';
  const list = [(l) => l.includes(secret)];

  it('finds a value added in the middle commit and removed in the last one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'privscan-'));
    try {
      sh(dir, 'init', '-q');
      commit(dir, 'a.txt', 'one\n', 'first');
      const base = sh(dir, 'rev-parse', 'HEAD').trim();
      commit(dir, 'a.txt', `one\ntwo ${secret}\n`, 'middle');
      commit(dir, 'a.txt', 'one\n', 'last: removed again');
      // the net diff of the two ends is empty, the middle commit is still public
      expect(sh(dir, 'diff', base, 'HEAD')).toBe('');
      const hits = scanRange(`${base}..HEAD`, list, dir);
      expect(hits).toHaveLength(1);
      expect(hits[0].where).toMatch(/a\.txt:2 \(added\)/);
      expect(JSON.stringify(hits)).not.toContain(secret);
      // a new branch: every commit that is not on a remote yet
      expect(scanRange('HEAD --not --remotes=origin', list, dir)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('finds the value in a commit message, and in an added line that looks like a file header', () => {
    const dir = mkdtempSync(join(tmpdir(), 'privscan-'));
    try {
      sh(dir, 'init', '-q');
      commit(dir, 'a.txt', 'one\n', 'first');
      const base = sh(dir, 'rev-parse', 'HEAD').trim();
      commit(dir, 'a.txt', `one\n++ ${secret}\n`, `message with ${secret}`);
      const hits = scanRange(`${base}..HEAD`, list, dir);
      expect(hits.some((h) => /message/.test(h.where))).toBe(true);
      expect(hits.some((h) => /a\.txt:2 \(added\)/.test(h.where))).toBe(true);
      expect(hits).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('a clean push is clean, and git failing to resolve the range throws (the hook then refuses)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'privscan-'));
    try {
      sh(dir, 'init', '-q');
      commit(dir, 'a.txt', 'one\n', 'first');
      commit(dir, 'a.txt', 'one\ntwo\n', 'second');
      expect(scanRange('HEAD~1..HEAD', list, dir)).toEqual([]);
      expect(() => scanRange('0000000000000000000000000000000000000001..HEAD', list, dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('the private list must exist, have entries and have no broken re: line; problems never show content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'privscan-'));
    try {
      const missing = loadList(join(dir, 'nope.txt'));
      expect(listProblems(missing)[0]).toMatch(/no private list/);
      writeFileSync(join(dir, 'empty.txt'), '# only a comment\n\n');
      expect(listProblems(loadList(join(dir, 'empty.txt')))).toEqual(['the private list has no entries']);
      writeFileSync(join(dir, 'broken.txt'), `fine ${secret}\nre:([unclosed\n`);
      const broken = loadList(join(dir, 'broken.txt'));
      expect(broken.entries).toHaveLength(1);
      const problems = listProblems(broken);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/1 invalid "re:" line\(s\), line number\(s\): 2/);
      expect(problems.join()).not.toContain('unclosed');
      expect(problems.join()).not.toContain(secret);
      writeFileSync(join(dir, 'ok.txt'), `${secret}\nre:^abc\\d+$\n`);
      expect(listProblems(loadList(join(dir, 'ok.txt')))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
