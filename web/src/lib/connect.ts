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

/** Host (and port) the AI app returns to, shown on the consent screen; '' when it does not parse. */
export function redirectHost(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return '';
  }
}

export type ConsentState = { kind: 'redirect'; url: string } | { kind: 'ask'; client: string; host: string } | { kind: 'error' };

/** Asks Supabase about the request: consent needed (app name and host), already approved (redirect), or an error. */
export async function loadConsent(api: OAuthApi, id: string): Promise<ConsentState> {
  try {
    const { data, error } = await api.getAuthorizationDetails(id);
    if (error || !data) return { kind: 'error' };
    if ('redirect_url' in data) return { kind: 'redirect', url: data.redirect_url };
    return { kind: 'ask', client: data.client?.name?.trim() ?? '', host: redirectHost(data.redirect_uri) };
  } catch {
    return { kind: 'error' };
  }
}

/** Approves or denies; returns the URL to send the browser back to the AI app, or null on failure. */
export async function decideConsent(api: OAuthApi, id: string, approve: boolean): Promise<string | null> {
  try {
    const opts = { skipBrowserRedirect: true };
    const { data, error } = approve ? await api.approveAuthorization(id, opts) : await api.denyAuthorization(id, opts);
    return !error && data?.redirect_url ? data.redirect_url : null;
  } catch {
    return null;
  }
}
