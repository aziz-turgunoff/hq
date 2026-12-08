import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { en } from '../i18n/en';
import { ru } from '../i18n/ru';
import { MCP_URL, consentId, decideConsent, loadConsent, redirectHost, type OAuthApi } from './connect';
import { parseHash } from './router';

const publicFile = (p: string) => readFileSync(new URL(`../../public/${p}`, import.meta.url), 'utf8');

/** Runs the forwarder page's inline script against a fake location; returns where it sends the browser. */
function forward(search: string): string | null {
  const html = publicFile('oauth/consent/index.html');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
  let target: string | null = null;
  const location = { search, replace: (u: string) => (target = u) };
  new Function('window', script)({ location });
  return target;
}

describe('consent forwarder (web/public/oauth/consent/index.html)', () => {
  it('forwards the authorization id to the app hash route', () => {
    expect(forward('?authorization_id=abc-123')).toBe('/hq/#/connect/consent?authorization_id=abc-123');
  });
  it('encodes the id and drops anything else', () => {
    expect(forward('?x=1&authorization_id=a%26b%3Dc&y=2')).toBe('/hq/#/connect/consent?authorization_id=a%26b%3Dc');
  });
  it('without an id it still opens the consent route (which then explains the link is bad)', () => {
    expect(forward('')).toBe('/hq/#/connect/consent');
  });
  it('the forwarded route parses back to the id', () => {
    const r = parseHash('#/connect/consent?authorization_id=a%26b%3Dc');
    expect(r).toEqual({ name: 'connect', params: ['consent'], query: { authorization_id: 'a&b=c' } });
    expect(consentId(r.query)).toBeNull(); // decoded faithfully, but not an id Supabase issues
    const ok = parseHash('#/connect/consent?authorization_id=b8a2e7c1-9d1f-4a3e-8f00-1234567890ab');
    expect(consentId(ok.query)).toBe('b8a2e7c1-9d1f-4a3e-8f00-1234567890ab');
  });
  it('other routes are unchanged and carry no query', () => {
    expect(parseHash('#/today')).toEqual({ name: 'today', params: [] });
    expect(parseHash('#/connect')).toEqual({ name: 'connect', params: [] });
  });
});

describe('consentId and redirectHost', () => {
  it('accepts an opaque id, rejects junk', () => {
    expect(consentId({ authorization_id: 'b8a2e7c1-9d1f-4a3e-8f00-1234567890ab' })).toBe('b8a2e7c1-9d1f-4a3e-8f00-1234567890ab');
    expect(consentId({ authorization_id: 'abc_DEF-123' })).toBe('abc_DEF-123');
    expect(consentId({ authorization_id: '' })).toBeNull();
    expect(consentId({ authorization_id: 'a b' })).toBeNull();
    expect(consentId({ authorization_id: 'x'.repeat(300) })).toBeNull();
    expect(consentId(undefined)).toBeNull();
  });
  it('shows only the host the AI app returns to', () => {
    expect(redirectHost('https://claude.ai/api/mcp/auth_callback')).toBe('claude.ai');
    expect(redirectHost('http://localhost:6274/oauth/callback')).toBe('localhost:6274');
    expect(redirectHost('not a url')).toBe('');
  });
});

describe('loadConsent / decideConsent', () => {
  const api = (over: Partial<OAuthApi> = {}): OAuthApi => ({
    getAuthorizationDetails: vi.fn(async () => ({
      data: { authorization_id: 'id1', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', client: { id: 'c', name: 'Claude', uri: '', logo_uri: '' }, user: { id: 'u', email: '' }, scope: '' },
      error: null,
    })),
    approveAuthorization: vi.fn(async () => ({ data: { redirect_url: 'https://claude.ai/cb?code=1' }, error: null })),
    denyAuthorization: vi.fn(async () => ({ data: { redirect_url: 'https://claude.ai/cb?error=access_denied' }, error: null })),
    ...over,
  });

  it('asks with the app name and its host', async () => {
    expect(await loadConsent(api(), 'id1')).toEqual({ kind: 'ask', client: 'Claude', host: 'claude.ai' });
  });
  it('already approved: goes straight back to the app', async () => {
    const a = api({ getAuthorizationDetails: vi.fn(async () => ({ data: { redirect_url: 'https://claude.ai/cb?code=2' }, error: null })) as OAuthApi['getAuthorizationDetails'] });
    expect(await loadConsent(a, 'id1')).toEqual({ kind: 'redirect', url: 'https://claude.ai/cb?code=2' });
  });
  it('an error or a throw is an error state', async () => {
    expect(await loadConsent(api({ getAuthorizationDetails: vi.fn(async () => ({ data: null, error: new Error('x') })) as OAuthApi['getAuthorizationDetails'] }), 'id1')).toEqual({ kind: 'error' });
    expect(await loadConsent(api({ getAuthorizationDetails: vi.fn(async () => Promise.reject(new Error('net'))) as OAuthApi['getAuthorizationDetails'] }), 'id1')).toEqual({ kind: 'error' });
  });
  it('approve and deny return the redirect url, without letting the library navigate', async () => {
    const a = api();
    expect(await decideConsent(a, 'id1', true)).toBe('https://claude.ai/cb?code=1');
    expect(a.approveAuthorization).toHaveBeenCalledWith('id1', { skipBrowserRedirect: true });
    expect(await decideConsent(a, 'id1', false)).toBe('https://claude.ai/cb?error=access_denied');
    expect(a.denyAuthorization).toHaveBeenCalledWith('id1', { skipBrowserRedirect: true });
    const failing = api({ approveAuthorization: vi.fn(async () => ({ data: null, error: new Error('x') })) as OAuthApi['approveAuthorization'] });
    expect(await decideConsent(failing, 'id1', true)).toBeNull();
  });
});

describe('Connect your AI', () => {
  it('the URL is the hosted connector', () => {
    expect(MCP_URL).toBe('https://svqldsxelocvsslgifpn.supabase.co/functions/v1/mcp');
  });
  it('every connect string exists in both languages', () => {
    const keys = [
      'connect.title',
      'connect.hint',
      'connect.copy',
      'connect.copied',
      'connect.copyFailed',
      'connect.consentTitle',
      'connect.consentText',
      'connect.redirectsTo',
      'connect.approve',
      'connect.deny',
      'connect.unknownApp',
      'connect.notAvailableTitle',
      'connect.notAvailableText',
      'connect.errorTitle',
      'connect.errorText',
    ];
    for (const k of keys) {
      expect((en as Record<string, string>)[k], `en ${k}`).toBeTruthy();
      expect((ru as Record<string, string>)[k], `ru ${k}`).toBeTruthy();
    }
    expect(en['connect.consentTitle' as keyof typeof en]).toContain('{client}');
    expect(ru['connect.consentTitle' as keyof typeof ru]).toContain('{client}');
  });
});

describe('service worker', () => {
  /** Loads public/sw.js with a fake worker scope and returns its fetch handler. */
  function swFetch() {
    const handlers: Record<string, (e: unknown) => void> = {};
    const self = { addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h), location: { origin: 'https://x.github.io' } };
    new Function('self', publicFile('sw.js'))(self);
    return (url: string, mode = 'navigate') => {
      const respondWith = vi.fn();
      handlers.fetch({ request: { method: 'GET', url, mode }, respondWith, waitUntil: vi.fn() });
      return respondWith.mock.calls.length > 0;
    };
  }
  it('keeps the OAuth consent forwarder out of the cache', () => {
    const handled = swFetch();
    expect(handled('https://x.github.io/hq/oauth/consent/?authorization_id=a')).toBe(false);
    expect(handled('https://x.github.io/hq/oauth/consent?authorization_id=a')).toBe(false);
    expect(handled('https://x.github.io/hq/')).toBe(true); // the app shell is still handled
  });
});
