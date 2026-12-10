// Is the built connector older than the code it is built from? Used by run.mjs at launch.
import { readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

// The folders esbuild bundles into dist/index.js (see tsconfig.json "include").
export const SOURCE_DIRS = ['mcp/src', 'shared', 'web/src/lib'];

export function newestSourceMtime(root, dirs = SOURCE_DIRS) {
  let newest = 0;
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  for (const d of dirs) walk(join(root, d));
  return newest;
}

export function distMtime(distPath) {
  try { return statSync(distPath).mtimeMs; } catch { return 0; }
}

export function needsBuild(root, distPath) {
  const dist = distMtime(distPath);
  return dist === 0 || newestSourceMtime(root) > dist;
}

// Bundles mcp/src/index.ts into distPath with esbuild only (about half a second). The type-check of
// `npm run build` is left out on purpose: the launcher runs before the MCP handshake, and a tsc run
// (about 20 s warm, more when cold) can outlast the client's 30 s connect timeout. The bundle goes to a
// temp file and is renamed into place, so two launchers starting at once never serve a half-written file.
// A bundle that has not finished after timeoutMs (a hung esbuild) is abandoned: rebuild rejects, the caller
// starts the existing build, and a late finish only renames a complete file into place.
export const REBUILD_TIMEOUT_MS = 10_000;

async function bundleWithEsbuild(entry, outfile) {
  const { build } = await import('esbuild');
  await build({ entryPoints: [entry], bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node20', outfile, logLevel: 'silent' });
}

export async function rebuild(root, distPath, { timeoutMs = REBUILD_TIMEOUT_MS, bundle = bundleWithEsbuild } = {}) {
  const tmp = `${distPath}.${process.pid}.tmp`;
  let timer;
  try {
    await Promise.race([
      bundle(join(root, 'mcp', 'src', 'index.ts'), tmp),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`rebuild timed out after ${timeoutMs} ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
    renameSync(tmp, distPath);
  } finally {
    clearTimeout(timer);
    rmSync(tmp, { force: true });
  }
}
