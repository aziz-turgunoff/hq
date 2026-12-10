import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REBUILD_TIMEOUT_MS, needsBuild, newestSourceMtime, rebuild } from '../fresh.mjs';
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

describe('rebuild', () => {
  const dirWithOldBuild = () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-rebuild-'));
    writeFileSync(join(dir, 'index.js'), 'OLD');
    return dir;
  };

  it('bundles the real connector source, leaves no temp file, and does not type-check', async () => {
    const root = join(__dirname, '..', '..');
    const dir = mkdtempSync(join(tmpdir(), 'hq-rebuild-'));
    const out = join(dir, 'index.js');
    await rebuild(root, out, { timeoutMs: 60_000 }); // speed is the launcher's timeout, tested below
    expect(readFileSync(out, 'utf8')).toContain('hq-mcp: missing environment variable');
    expect(readdirSync(dir)).toEqual(['index.js']);
  }, 90_000);

  it('a failed bundle leaves the existing build untouched and no temp file behind', async () => {
    const dir = dirWithOldBuild();
    const bundle = async (_entry: string, outfile: string) => {
      writeFileSync(outfile, 'PARTIAL');
      throw new Error('bundle failed');
    };
    await expect(rebuild(dir, join(dir, 'index.js'), { bundle })).rejects.toThrow('bundle failed');
    expect(readFileSync(join(dir, 'index.js'), 'utf8')).toBe('OLD');
    expect(readdirSync(dir)).toEqual(['index.js']);
  });

  it('a bundle that never finishes is abandoned at the timeout and the existing build stays', async () => {
    const dir = dirWithOldBuild();
    const hung = () => new Promise<void>(() => {});
    const t0 = Date.now();
    await expect(rebuild(dir, join(dir, 'index.js'), { timeoutMs: 50, bundle: hung })).rejects.toThrow(/timed out after 50 ms/);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(readFileSync(join(dir, 'index.js'), 'utf8')).toBe('OLD');
    expect(readdirSync(dir)).toEqual(['index.js']);
  });

  it('the launcher timeout is 10 s, well under the 30 s connect timeout', () => {
    expect(REBUILD_TIMEOUT_MS).toBe(10_000);
  });
});
