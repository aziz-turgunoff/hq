// The health check of HQ360 (GET /functions/v1/health, verify_jwt = false). Pure logic, so it is
// unit-tested without Deno or a database: the caller passes `probe`, which says whether the
// database answers.
//
// What it reveals: whether the service is up. Nothing else: no counts, names, versions, timings,
// error text or configuration. The body is exactly {"ok":true} (200) or {"ok":false} (503).
// The answer is cached for a few seconds, so a client hitting it in a loop does not become load
// on the database.

export interface HealthOptions {
  /** true when the database answered a trivial query. A throw or a timeout counts as false. */
  probe: () => Promise<boolean>;
  /** How long an answer is reused, in ms. */
  ttlMs?: number;
  /** How long the probe may take before the answer is "down", in ms. */
  timeoutMs?: number;
  now?: () => number;
}

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function createHealthHandler({ probe, ttlMs = 10_000, timeoutMs = 4_000, now = Date.now }: HealthOptions) {
  let cached: { at: number; ok: boolean } | null = null;
  let inflight: Promise<boolean> | null = null;

  async function check(): Promise<boolean> {
    if (cached && now() - cached.at < ttlMs) return cached.ok;
    // One probe at a time: concurrent requests share it.
    inflight ??= (async () => {
      let ok = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        ok = await Promise.race([
          probe(),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs);
          }),
        ]);
      } catch {
        ok = false;
      } finally {
        if (timer) clearTimeout(timer);
      }
      cached = { at: now(), ok };
      return ok;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  return async function handle(req: Request): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response(JSON.stringify({ ok: false }), { status: 405, headers: { ...HEADERS, Allow: 'GET, HEAD' } });
    }
    const ok = await check();
    const body = req.method === 'HEAD' ? null : JSON.stringify({ ok });
    return new Response(body, { status: ok ? 200 : 503, headers: HEADERS });
  };
}
