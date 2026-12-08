import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { createHostedHandler, publicKeyFrom } from './hosted';
import { HOSTED_BUNDLE_OPTIONS } from '../build-hosted.mjs';
import { HOSTED_TOOL_NAMES } from './hq';

// ---------------------------------------------------------------- a fake Supabase (auth JWKS + PostgREST)

const URL_ = 'https://proj.supabase.co';
const ANON = 'anon-public-key';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PERSON = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const META = `${URL_}/functions/v1/mcp/.well-known/oauth-protected-resource`;

const b64url = (b: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof b === 'string' ? b : b instanceof Uint8Array ? b : new Uint8Array(b)).toString('base64url');

async function keyPair(kid: string) {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', k.publicKey)), kid, alg: 'ES256', use: 'sig' };
  return { privateKey: k.privateKey, jwk };
}

async function sign(privateKey: CryptoKey, kid: string, claims: Record<string, unknown>) {
  const head = b64url(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

const now = () => Math.floor(Date.now() / 1000);
const userClaims = (over: Record<string, unknown> = {}) => ({ sub: USER, role: 'authenticated', aud: 'authenticated', exp: now() + 3600, client_id: 'c1', ...over });

async function world(opts: { personRow?: boolean } = {}) {
  const kid = `k-${crypto.randomUUID()}`; // auth-js caches JWKS per project URL across clients: a fresh kid per world
  const good = await keyPair(kid);
  const seen: { url: string; auth: string | null; apikey: string | null }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const url = String(req?.url ?? input);
    const h = new Headers(init?.headers ?? req?.headers);
    seen.push({ url, auth: h.get('authorization'), apikey: h.get('apikey') });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.startsWith(`${URL_}/auth/v1/.well-known/jwks.json`)) return json({ keys: [good.jwk] });
    if (url.startsWith(`${URL_}/rest/v1/people`)) return json(opts.personRow === false ? [] : [{ id: PERSON, is_owner: false }]);
    if (url.startsWith(`${URL_}/rest/v1/`)) return json([]);
    return json({ message: 'unexpected' }, 500);
  }) as typeof fetch;
  const handler = createHostedHandler({ url: URL_, anonKey: ANON, fetch: fetchImpl });
  const token = await sign(good.privateKey, kid, userClaims());
  return { handler, seen, token, good, kid };
}

const rpc = (method: string, id = 1, params: unknown = {}) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const post = (body: string, token?: string) =>
  new Request(`${URL_}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body,
  });

// ---------------------------------------------------------------- tests

describe('hosted connector (Edge Function mcp)', () => {
  it('no token: 401 with a WWW-Authenticate header pointing at the metadata', async () => {
    const { handler } = await world();
    const res = await handler(post(rpc('tools/list')));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${META}"`);
  });

  it('an invalid, forged or expired token: 401', async () => {
    const { handler, kid } = await world();
    expect((await handler(post(rpc('tools/list'), 'not-a-jwt'))).status).toBe(401);
    const forger = await keyPair(kid); // same kid, different key: the signature does not verify
    expect((await handler(post(rpc('tools/list'), await sign(forger.privateKey, kid, userClaims())))).status).toBe(401);
    const { good } = await world();
    const h2 = createHostedHandler({ url: URL_, anonKey: ANON, fetch: (async () => new Response(JSON.stringify({ keys: [good.jwk] }))) as typeof fetch });
    const expired = await sign(good.privateKey, kid, userClaims({ exp: now() - 60 }));
    expect((await h2(post(rpc('tools/list'), expired))).status).toBe(401);
    const anonRole = await sign(good.privateKey, kid, userClaims({ role: 'anon' }));
    expect((await h2(post(rpc('tools/list'), anonRole))).status).toBe(401);
  });

  it('a plain web-app session token (no client_id claim) is refused: only tokens issued by the OAuth server pass', async () => {
    const { good, kid } = await world();
    const h = createHostedHandler({ url: URL_, anonKey: ANON, fetch: (async () => new Response(JSON.stringify({ keys: [good.jwk] }))) as typeof fetch });
    const session = await sign(good.privateKey, kid, userClaims({ client_id: undefined }));
    const res = await h(post(rpc('tools/list'), session));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${META}"`);
    for (const bad of ['', 42, null]) {
      const t = await sign(good.privateKey, kid, userClaims({ client_id: bad }));
      expect((await h(post(rpc('tools/list'), t))).status, String(bad)).toBe(401);
    }
  });

  it('a missing public key fails when the handler is built, with a clear message', () => {
    expect(() => createHostedHandler({ url: URL_, anonKey: '' })).toThrow(/public.*key/i);
  });

  it('the public key comes from SUPABASE_PUBLISHABLE_KEY, falling back to SUPABASE_ANON_KEY', () => {
    const env = (m: Record<string, string>) => (k: string) => m[k];
    expect(publicKeyFrom(env({ SUPABASE_PUBLISHABLE_KEY: 'pub', SUPABASE_ANON_KEY: 'anon' }))).toBe('pub');
    expect(publicKeyFrom(env({ SUPABASE_ANON_KEY: 'anon' }))).toBe('anon');
    expect(publicKeyFrom(env({ SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_ANON_KEY: 'anon' }))).toBe('anon');
    expect(() => publicKeyFrom(env({}))).toThrow(/SUPABASE_PUBLISHABLE_KEY.*SUPABASE_ANON_KEY/);
  });

  it('serves the protected-resource metadata without a token', async () => {
    const { handler } = await world();
    for (const path of ['/mcp/.well-known/oauth-protected-resource', '/functions/v1/mcp/.well-known/oauth-protected-resource']) {
      const res = await handler(new Request(`${URL_}${path}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ resource: `${URL_}/functions/v1/mcp`, authorization_servers: [`${URL_}/auth/v1`] });
    }
  });

  it('a valid token whose user is not in people: 403 not available to you', async () => {
    const { handler, token } = await world({ personRow: false });
    const res = await handler(post(rpc('tools/list'), token));
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/not available to you/);
  });

  it('tools/list returns the hosted tools only, and every query carries the caller token and the anon key', async () => {
    const { handler, token, seen } = await world();
    const res = await handler(post(rpc('tools/list'), token));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { tools: { name: string; description: string }[] } };
    const names = body.result.tools.map((t) => t.name).sort();
    expect(names).toEqual([...HOSTED_TOOL_NAMES].sort());
    expect(names.some((n) => n.startsWith('hq_delete') || n === 'hq_brain_search')).toBe(false);
    expect(body.result.tools.find((t) => t.name === 'hq_today')!.description).toMatch(/^Your Today board/);
    const rest = seen.filter((s) => s.url.includes('/rest/v1/'));
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.every((s) => s.auth === `Bearer ${token}` && s.apikey === ANON)).toBe(true);
  });

  it('a tool call runs as the caller (initialize, then tools/call)', async () => {
    const { handler, token } = await world();
    const init = await handler(
      post(rpc('initialize', 1, { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }), token),
    );
    expect(init.status).toBe(200);
    const res = await handler(post(rpc('tools/call', 2, { name: 'hq_money_summary', arguments: {} }), token));
    const body = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/not available to you/); // a friend has no money
  });

  it('CORS preflight is answered without a token', async () => {
    const { handler } = await world();
    const res = await handler(new Request(`${URL_}/mcp`, { method: 'OPTIONS' }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toMatch(/authorization/i);
    expect(res.headers.get('access-control-expose-headers')).toMatch(/www-authenticate/i);
  });
});

describe('hosted function source', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const read = (p: string) => readFileSync(`${root}${p}`, 'utf8');

  it('never reads the service-role key or an sb_secret_ key', () => {
    for (const p of ['supabase/functions/mcp/index.ts', 'supabase/functions/mcp/_gen/hosted.js', 'mcp/src/hosted.ts']) {
      const src = read(p);
      expect(src, p).not.toMatch(/SERVICE_ROLE/i);
      expect(src, p).not.toMatch(/sb_secret_/);
      expect(src, p).not.toMatch(/SERVICE_KEY/);
    }
  });

  it('the committed bundle matches the source (npm run build:hosted -w mcp)', async () => {
    const out = await build({ ...HOSTED_BUNDLE_OPTIONS, absWorkingDir: `${root}mcp`, write: false });
    expect(out.outputFiles[0].text).toBe(read('supabase/functions/mcp/_gen/hosted.js').replace(/\r\n/g, '\n'));
  });

  it('every bare import of the bundle is mapped by deno.json (Deno cannot resolve it otherwise)', () => {
    const map = (JSON.parse(read('supabase/functions/mcp/deno.json')) as { imports: Record<string, string> }).imports;
    const bare = [...read('supabase/functions/mcp/_gen/hosted.js').matchAll(/^import .* from "([^".][^"]*)";$/gm)].map((m) => m[1]);
    expect(bare.length).toBeGreaterThan(0);
    for (const spec of bare) {
      const ok = spec in map || Object.keys(map).some((k) => k.endsWith('/') && spec.startsWith(k));
      expect(ok, spec).toBe(true);
    }
    // pinned to the versions the tests ran against
    const installed = (name: string) => (JSON.parse(read(`node_modules/${name}/package.json`)) as { version: string }).version;
    expect(map['@modelcontextprotocol/sdk/']).toBe(`npm:/@modelcontextprotocol/sdk@${installed('@modelcontextprotocol/sdk')}/`);
    expect(map['@supabase/supabase-js']).toBe(`npm:@supabase/supabase-js@${installed('@supabase/supabase-js')}`);
    expect(map.zod).toBe(`npm:zod@${installed('zod')}`);
  });

  it('verify_jwt is off for mcp, so discovery and the 401 challenge reach the function', () => {
    expect(read('supabase/config.toml')).toMatch(/\[functions\.mcp\]\s*\nverify_jwt = false/);
  });
});
