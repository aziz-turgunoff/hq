import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

function gitSha(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'dev';
  }
}

/**
 * Fills the service worker's placeholders after the build: the precache list (every emitted
 * JS/CSS asset plus the shell files) and a cache version derived from that list, so each deploy
 * gets a fresh cache and old caches are deleted on activate.
 */
function serviceWorkerManifest(base: string): Plugin {
  let assets: string[] = [];
  let outDir = 'dist';
  return {
    name: 'hq360-sw-manifest',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    generateBundle(_opts, bundle) {
      assets = Object.keys(bundle)
        .filter((f) => /\.(js|css)$/.test(f))
        .map((f) => base + f)
        .sort();
    },
    closeBundle() {
      const file = join(outDir, 'sw.js');
      const shell = [base, `${base}manifest.webmanifest`, `${base}icons/favicon.svg`, `${base}icons/icon-192.png`, `${base}icons/apple-touch-icon.png`];
      const list = [...shell, ...assets];
      const version = createHash('sha256').update(list.join('\n')).digest('hex').slice(0, 10);
      const src = readFileSync(file, 'utf8')
        .replace("'__SW_VERSION__'", JSON.stringify(version))
        .replace("['__SW_PRECACHE__']", JSON.stringify(list));
      if (src.includes('__SW_')) throw new Error('sw.js placeholders not replaced');
      writeFileSync(file, src);
    },
  };
}

export default defineConfig({
  base: '/hq/',
  plugins: [react(), serviceWorkerManifest('/hq/')],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD__: JSON.stringify(gitSha()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  server: { fs: { allow: ['..', '../shared'] } },
  preview: { port: 4173, strictPort: true },
});
