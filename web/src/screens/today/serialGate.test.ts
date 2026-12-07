import { describe, expect, it } from 'vitest';
import { createSerialGate } from './serialGate';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createSerialGate', () => {
  it('skips a second job for the same key while the first is in flight', async () => {
    const gate = createSerialGate();
    const first = deferred();
    let ran = 0;
    const a = gate.run('t1', async () => {
      ran++;
      await first.promise;
    });
    expect(gate.busy('t1')).toBe(true);
    expect(await gate.run('t1', async () => void ran++)).toBe(false);
    expect(ran).toBe(1);
    first.resolve();
    expect(await a).toBe(true);
    expect(gate.busy('t1')).toBe(false);
  });

  it('lets other keys run at the same time', async () => {
    const gate = createSerialGate();
    const first = deferred();
    const a = gate.run('t1', () => first.promise);
    let ran = false;
    expect(await gate.run('t2', async () => void (ran = true))).toBe(true);
    expect(ran).toBe(true);
    first.resolve();
    await a;
  });

  it('runs the key again once the job has settled', async () => {
    const gate = createSerialGate();
    await gate.run('t1', async () => {});
    let ran = false;
    expect(await gate.run('t1', async () => void (ran = true))).toBe(true);
    expect(ran).toBe(true);
  });

  it('clears the marker when the job throws', async () => {
    const gate = createSerialGate();
    await expect(gate.run('t1', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(gate.busy('t1')).toBe(false);
    expect(await gate.run('t1', async () => {})).toBe(true);
  });
});
