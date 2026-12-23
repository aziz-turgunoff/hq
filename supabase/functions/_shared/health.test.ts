import { describe, expect, it } from 'vitest';
import { createHealthHandler } from './health.ts';

const get = (method = 'GET') => new Request('https://example.invalid/functions/v1/health', { method });

describe('health handler', () => {
  it('answers exactly {"ok":true} with 200 when the database answers', async () => {
    const h = createHealthHandler({ probe: async () => true });
    const res = await h(get());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers exactly {"ok":false} with 503 when the probe says no, throws, or hangs', async () => {
    for (const probe of [async () => false, async () => { throw new Error('secret connection string postgres://u:p@host'); }, () => new Promise<boolean>(() => {})]) {
      const h = createHealthHandler({ probe, timeoutMs: 20 });
      const res = await h(get());
      expect(res.status).toBe(503);
      expect(await res.text()).toBe('{"ok":false}');
    }
  });

  it('never puts anything but ok in the body, whatever the probe or the error says', async () => {
    const h = createHealthHandler({ probe: async () => { throw new Error('people: 42 rows'); } });
    const text = await (await h(get())).text();
    expect(Object.keys(JSON.parse(text))).toEqual(['ok']);
    expect(text).not.toMatch(/people|rows|secret|postgres/);
  });

  it('HEAD has the status and no body; other methods are refused without probing', async () => {
    let probes = 0;
    const h = createHealthHandler({ probe: async () => (probes++, true) });
    const head = await h(get('HEAD'));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    probes = 0;
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await h(get(m));
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('GET, HEAD');
    }
    expect(probes).toBe(0);
  });

  it('reuses an answer for the ttl, shares one probe between concurrent calls, then probes again', async () => {
    let t = 1_000;
    let probes = 0;
    const h = createHealthHandler({ probe: async () => (probes++, true), ttlMs: 10_000, now: () => t });
    await Promise.all([h(get()), h(get()), h(get())]);
    expect(probes).toBe(1);
    t += 9_999;
    await h(get());
    expect(probes).toBe(1);
    t += 2;
    await h(get());
    expect(probes).toBe(2);
  });

  it('recovers: a failed answer is also cached, and the next one after the ttl can be ok', async () => {
    let t = 0;
    let up = false;
    const h = createHealthHandler({ probe: async () => up, ttlMs: 5_000, now: () => t });
    expect((await h(get())).status).toBe(503);
    up = true;
    expect((await h(get())).status).toBe(503);
    t += 5_001;
    expect((await h(get())).status).toBe(200);
  });
});
