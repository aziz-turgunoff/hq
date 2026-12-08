// A running connector keeps the code it started with. When dist/index.js is rebuilt underneath it,
// every later call is refused with a clear message instead of running old code against a new schema.
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const STALE_MESSAGE =
  'The HQ connector was updated on disk after this session started. Restart this session (or Aziz SI) so it loads the new version; nothing was changed.';

export function staleGuard(selfPath: string = fileURLToPath(import.meta.url), stat: (p: string) => number = (p) => statSync(p).mtimeMs) {
  let started: number;
  try { started = stat(selfPath); } catch { return () => false; }
  return () => {
    try { return stat(selfPath) !== started; } catch { return false; }
  };
}
