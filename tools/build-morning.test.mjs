import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { MORNING_BUNDLE_OPTIONS, ROOT } from './build-morning.mjs';

const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

describe('morning summary bundle', () => {
  it('the committed bundle matches the source (node tools/build-morning.mjs)', async () => {
    const out = await build({ ...MORNING_BUNDLE_OPTIONS, absWorkingDir: ROOT, write: false });
    expect(out.outputFiles[0].text).toBe(read(MORNING_BUNDLE_OPTIONS.outfile));
  });

  it('has no imports at all (the Edge Function loads it as is)', () => {
    expect(read(MORNING_BUNDLE_OPTIONS.outfile)).not.toMatch(/^import /m);
  });
});
