#!/usr/bin/env node
// Launcher for the HQ connector: rebuilds dist/index.js when the source is newer, then starts it.
// Point Claude and Aziz SI at this file, not at dist/index.js, so a merged change can never leave a
// freshly started connector on old code. stdout is the MCP channel: the build writes to stderr only.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { needsBuild } from './fresh.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dist = join(here, 'dist', 'index.js');

if (needsBuild(root, dist)) {
  process.stderr.write('hq: source is newer than dist/index.js, rebuilding\n');
  const r = spawnSync('npm', ['run', 'build', '-w', 'mcp'], { cwd: root, stdio: ['ignore', 2, 2], shell: true });
  if (r.status !== 0) process.stderr.write('hq: rebuild failed, starting the existing build\n');
}
await import(pathToFileURL(dist).href);
