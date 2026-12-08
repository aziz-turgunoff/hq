// "Connect your AI": the hosted MCP connector's URL and the OAuth consent flow (Supabase Auth's
// OAuth 2.1 server). Supabase sends the browser to /hq/oauth/consent?authorization_id=…, a static
// page (web/public/oauth/consent/index.html) that forwards to #/connect/consent?authorization_id=….

/** What people paste into their AI app as a custom connector. */
export const MCP_URL = 'https://svqldsxelocvsslgifpn.supabase.co/functions/v1/mcp';

type Result<T> = Promise<{ data: T | null; error: unknown }>;
type Details = { authorization_id: string; redirect_uri: string; client: { name: string } } | { redirect_url: string };

/** The part of `supabase.auth.oauth` the consent screen uses. */
export interface OAuthApi {
  getAuthorizationDetails(id: string): Result<Details>;
  approveAuthorization(id: string, options: { skipBrowserRedirect: boolean }): Result<{ redirect_url: string }>;
  denyAuthorization(id: string, options: { skipBrowserRedirect: boolean }): Result<{ redirect_url: string }>;
}

const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

/** The authorization id from the consent route's query, or null when it is missing or malformed. */
export function consentId(query: Record<string, string> | undefined): string | null {
  const id = query?.authorization_id ?? '';
  return ID_RE.test(id) ? id : null;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Where the browser may be sent back to the AI app: https, or http on this computer (loopback, for desktop
 * apps). Anything else (javascript:, data:, plain http elsewhere, embedded credentials) is refused: with
 * dynamic client registration an app picks its own redirect URI, and location.assign would run script on
 * the HQ origin for a javascript: URL.
 */
export function isSafeRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
}

/** Full origin (scheme, host, port) the AI app returns to, shown on the consent screen; '' when unsafe or unparsable. */
export function redirectOrigin(uri: string): string {
  return isSafeRedirect(uri) ? new URL(uri).origin : '';
}

export type ConsentState = { kind: 'redirect'; url: string } | { kind: 'ask'; client: string; origin: string } | { kind: 'error' };

/** Asks Supabase about the request: consent needed (app name and host), already approved (redirect), or an error. */
export async function loadConsent(api: OAuthApi, id: string): Promise<ConsentState> {
  try {
    const { data, error } = await api.getAuthorizationDetails(id);
    if (error || !data) return { kind: 'error' };
    if ('redirect_url' in data) return isSafeRedirect(data.redirect_url) ? { kind: 'redirect', url: data.redirect_url } : { kind: 'error' };
    const origin = redirectOrigin(data.redirect_uri);
    return origin ? { kind: 'ask', client: data.client?.name?.trim() ?? '', origin } : { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

/** Approves or denies; returns the URL to send the browser back to the AI app, or null on failure or an unsafe URL. */
export async function decideConsent(api: OAuthApi, id: string, approve: boolean): Promise<string | null> {
  try {
    const opts = { skipBrowserRedirect: true };
    const { data, error } = approve ? await api.approveAuthorization(id, opts) : await api.denyAuthorization(id, opts);
    return !error && data?.redirect_url && isSafeRedirect(data.redirect_url) ? data.redirect_url : null;
  } catch {
    return null;
  }
}
