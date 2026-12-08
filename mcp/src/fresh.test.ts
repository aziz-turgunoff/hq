import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { needsBuild, newestSourceMtime } from '../fresh.mjs';
import { STALE_MESSAGE, staleGuard } from './fresh';

function tree() {
  const root = mkdtempSync(join(tmpdir(), 'hq-fresh-'));
  for (const d of ['mcp/src', 'shared', 'web/src/lib', 'mcp/dist']) mkdirSync(join(root, d), { recursive: true });
  return root;
}
const at = (p: string, s: number) => utimesSync(p, s, s);

describe('needsBuild', () => {
  it('builds when dist is missing', () => {
    const root = tree();
    writeFileSync(join(root, 'mcp/src/index.ts'), '');
    expect(needsBuild(root, join(root, 'mcp/dist/index.js'))).toBe(true);
  });
  it('builds when a bundled source (shared, web/src/lib) is newer than dist', () => {
    const root = tree();
    const dist = join(root, 'mcp/dist/index.js');
    writeFileSync(dist, ''); at(dist, 1000);
    writeFileSync(join(root, 'mcp/src/index.ts'), ''); at(join(root, 'mcp/src/index.ts'), 900);
    writeFileSync(join(root, 'web/src/lib/today.ts'), ''); at(join(root, 'web/src/lib/today.ts'), 1100);
    expect(needsBuild(root, dist)).toBe(true);
  });
  it('does not build when dist is newer than every source, and ignores test files', () => {
    const root = tree();
    const dist = join(root, 'mcp/dist/index.js');
    writeFileSync(dist, ''); at(dist, 1000);
    writeFileSync(join(root, 'shared/rank.ts'), ''); at(join(root, 'shared/rank.ts'), 900);
    writeFileSync(join(root, 'shared/rank.test.ts'), ''); at(join(root, 'shared/rank.test.ts'), 2000);
    expect(needsBuild(root, dist)).toBe(false);
    expect(newestSourceMtime(root)).toBe(900 * 1000);
  });
});

describe('staleGuard', () => {
  it('is fresh until the file it started from changes', () => {
    let m = 5;
    const stale = staleGuard('/x/dist/index.js', () => m);
    expect(stale()).toBe(false);
    m = 6;
    expect(stale()).toBe(true);
    expect(STALE_MESSAGE).toMatch(/Restart this session/);
  });
  it('never blocks when the file cannot be read', () => {
    const stale = staleGuard('/missing', () => { throw new Error('ENOENT'); });
    expect(stale()).toBe(false);
  });
});
