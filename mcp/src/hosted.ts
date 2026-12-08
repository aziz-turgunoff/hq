// HQ360 hosted MCP connector: the logic of the Edge Function `mcp` (supabase/functions/mcp).
// Bundled by `npm run build:hosted -w mcp` to supabase/functions/mcp/_gen/hosted.js; npm imports
// stay external and are mapped by supabase/functions/mcp/deno.json.
//
// Remote MCP over Streamable HTTP, stateless: a fresh server per request, JSON responses, only the
// hosted tools (HOSTED_TOOL_NAMES). Supabase Auth is the OAuth 2.1 authorization server; its access
// tokens are ordinary user JWTs. Every query runs with the anon key plus the caller's own token, so
// RLS decides what they see and change. This file never reads a privileged key.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { HOSTED_TOOL_NAMES, HOSTED_WORDING, NOT_AVAILABLE, TOOLS, type HqContext } from './hq';

export interface HostedConfig {
  /** The public project URL, e.g. https://svqldsxelocvsslgifpn.supabase.co (no trailing slash). */
  url: string;
  /** The public anon / publishable key. */
  anonKey: string;
  /** Tests inject a fake; the Edge runtime uses the global fetch. */
  fetch?: typeof fetch;
}

const CORS: Record<string, string> = {
  // Bearer tokens only (no cookies), so any origin may call it, e.g. a browser-based MCP inspector.
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id',
  'Access-Control-Expose-Headers': 'www-authenticate, mcp-session-id',
  'Access-Control-Max-Age': '86400',
};

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
  });
}

const rpcError = (message: string) => ({ jsonrpc: '2.0', error: { code: -32001, message }, id: null });

const bearer = (req: Request) => {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '');
  return m ? m[1] : null;
};

/**
 * The project's public key from the function's environment: SUPABASE_PUBLISHABLE_KEY (new-style
 * sb_publishable_ key) first, SUPABASE_ANON_KEY (legacy anon JWT) as the fallback. Throws when neither is set.
 */
export function publicKeyFrom(env: (name: string) => string | undefined): string {
  const key = env('SUPABASE_PUBLISHABLE_KEY') || env('SUPABASE_ANON_KEY');
  if (!key) throw new Error('mcp: no public key. Set SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY) for the function.');
  return key;
}

/** Builds the request handler. The verifying auth client lives as long as the isolate, so the JWKS stays cached. */
export function createHostedHandler(cfg: HostedConfig): (req: Request) => Promise<Response> {
  if (!cfg.anonKey) throw new Error('mcp: no public key. Pass the publishable (or anon) key as anonKey.');
  const url = cfg.url.replace(/\/+$/, '');
  const resource = `${url}/functions/v1/mcp`;
  const metadataUrl = `${resource}/.well-known/oauth-protected-resource`;
  const challenge = { 'WWW-Authenticate': `Bearer resource_metadata="${metadataUrl}"` };
  const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  const fetchOpt = cfg.fetch ? { fetch: cfg.fetch } : {};
  const verifier = createClient(url, cfg.anonKey, { ...opts, global: { ...fetchOpt } });

  /** The verified user id of an access token the OAuth server issued to a client, or null. */
  async function userOf(token: string): Promise<string | null> {
    try {
      const { data, error } = await verifier.auth.getClaims(token);
      const claims = data?.claims as { sub?: unknown; role?: unknown; client_id?: unknown } | undefined;
      if (error || !claims || claims.role !== 'authenticated' || typeof claims.sub !== 'string') return null;
      // Supabase's OAuth server puts the registered client's id in `client_id` (documented for RLS as
      // auth.jwt() ->> 'client_id'). A plain web-app session has none, so it cannot be used here.
      if (typeof claims.client_id !== 'string' || !claims.client_id) return null;
      return claims.sub;
    } catch {
      return null;
    }
  }

  /** CBU rate through the usd-rate function, as the caller (verify_jwt there accepts a user token). */
  const rateAs =
    (token: string) =>
    async (date: string): Promise<number | null> => {
      try {
        const res = await (cfg.fetch ?? fetch)(`${url}/functions/v1/usd-rate?date=${date}`, {
          headers: { Authorization: `Bearer ${token}`, apikey: cfg.anonKey },
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { rate_date?: unknown; rate?: unknown };
        const r = Number(body.rate);
        return body.rate_date === date && Number.isFinite(r) && r > 0 ? r : null;
      } catch {
        return null;
      }
    };

  function server(ctx: HqContext): McpServer {
    const s = new McpServer({ name: 'hq', version: '1.0.0' });
    for (const name of HOSTED_TOOL_NAMES) {
      const t = TOOLS.find((x) => x.name === name);
      if (!t) throw new Error(`hosted tool ${name} is missing from TOOLS`);
      const wording = HOSTED_WORDING[name] ?? {};
      s.registerTool(
        t.name,
        {
          description: wording.description ?? t.description,
          inputSchema: { ...t.schema, ...wording.schema },
          annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false },
        },
        async (args: Record<string, unknown>) => {
          try {
            const out = await t.run(ctx, args);
            return { content: [{ type: 'text' as const, text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] };
          } catch (e) {
            return { isError: true, content: [{ type: 'text' as const, text: (e as Error).message }] };
          }
        },
      );
    }
    return s;
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const path = new URL(req.url).pathname;
    if (path.endsWith('/.well-known/oauth-protected-resource')) {
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
      return json({ resource, authorization_servers: [`${url}/auth/v1`] }, 200);
    }

    const token = bearer(req);
    const userId = token ? await userOf(token) : null;
    if (!token || !userId) return json({ error: 'unauthorized' }, 401, challenge);

    // Stateless JSON mode: no standalone SSE stream (GET) and no sessions to end (DELETE).
    if (req.method !== 'POST') return json(rpcError('method not allowed'), 405, { Allow: 'POST' });

    const db: SupabaseClient = createClient(url, cfg.anonKey, {
      ...opts,
      global: { headers: { Authorization: `Bearer ${token}` }, ...fetchOpt },
    });
    // Only people in HQ: a signed-in Auth user without an active people row gets nothing.
    const { data: me, error } = await db.from('people').select('id, is_owner').eq('auth_user_id', userId).eq('active', true).maybeSingle();
    if (error) return json(rpcError('could not check who you are, try again'), 503);
    if (!me) return json(rpcError(NOT_AVAILABLE), 403);
    const row = me as { id: string; is_owner: boolean };

    const ctx: HqContext = {
      db,
      viewer: { kind: 'person', personId: row.id, isOwner: !!row.is_owner },
      now: () => new Date(),
      rate: rateAs(token),
    };
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const mcp = server(ctx);
    await mcp.connect(transport);
    try {
      const res = await transport.handleRequest(req);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    } finally {
      // JSON mode: the response is complete once handleRequest resolves.
      void mcp.close();
    }
  };
}
