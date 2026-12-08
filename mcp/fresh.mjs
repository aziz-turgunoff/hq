// Is the built connector older than the code it is built from? Used by run.mjs at launch.
import { readdirSync, statSync } from 'node:fs';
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
