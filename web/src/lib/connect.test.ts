import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '../i18n/en';
import { ru } from '../i18n/ru';
import { MCP_URL, consentId, decideConsent, isSafeRedirect, loadConsent, redirectOrigin, type OAuthApi } from './connect';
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

describe('consentId and redirectOrigin', () => {
  it('accepts an opaque id, rejects junk', () => {
    expect(consentId({ authorization_id: 'b8a2e7c1-9d1f-4a3e-8f00-1234567890ab' })).toBe('b8a2e7c1-9d1f-4a3e-8f00-1234567890ab');
    expect(consentId({ authorization_id: 'abc_DEF-123' })).toBe('abc_DEF-123');
    expect(consentId({ authorization_id: '' })).toBeNull();
    expect(consentId({ authorization_id: 'a b' })).toBeNull();
    expect(consentId({ authorization_id: 'x'.repeat(300) })).toBeNull();
    expect(consentId(undefined)).toBeNull();
  });
  it('shows the full origin the AI app returns to', () => {
    expect(redirectOrigin('https://claude.ai/api/mcp/auth_callback')).toBe('https://claude.ai');
    expect(redirectOrigin('http://localhost:6274/oauth/callback')).toBe('http://localhost:6274');
    expect(redirectOrigin('http://[::1]:8080/cb')).toBe('http://[::1]:8080');
    expect(redirectOrigin('not a url')).toBe('');
    expect(redirectOrigin('javascript:alert(1)')).toBe('');
  });
});

describe('isSafeRedirect', () => {
  it('accepts https, and http only on loopback', () => {
    for (const u of ['https://claude.ai/cb?code=1', 'https://chatgpt.com/connector/oauth/x', 'http://localhost:6274/cb', 'http://127.0.0.1:3000/cb', 'http://[::1]:3000/cb'])
      expect(isSafeRedirect(u), u).toBe(true);
  });
  it('refuses script, data, other schemes, plain http elsewhere, lookalikes and junk', () => {
    for (const u of [
      'javascript:alert(document.cookie)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:x',
      'file:///etc/passwd',
      'claude://callback',
      'http://claude.ai/cb',
      'http://localhost.evil.com/cb',
      'http://127.0.0.1.evil.com/cb',
      'https://user:pw@claude.ai/cb',
      '//claude.ai/cb',
      '/relative',
      '',
      'not a url',
    ])
      expect(isSafeRedirect(u), u).toBe(false);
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
    expect(await loadConsent(api(), 'id1')).toEqual({ kind: 'ask', client: 'Claude', origin: 'https://claude.ai' });
  });
  it('already approved: goes straight back to the app', async () => {
    const a = api({ getAuthorizationDetails: vi.fn(async () => ({ data: { redirect_url: 'https://claude.ai/cb?code=2' }, error: null })) as OAuthApi['getAuthorizationDetails'] });
    expect(await loadConsent(a, 'id1')).toEqual({ kind: 'redirect', url: 'https://claude.ai/cb?code=2' });
  });
  it('an unsafe redirect url is an error, never a redirect', async () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://evil.example/cb']) {
      const a = api({ getAuthorizationDetails: vi.fn(async () => ({ data: { redirect_url: bad }, error: null })) as OAuthApi['getAuthorizationDetails'] });
      expect(await loadConsent(a, 'id1'), bad).toEqual({ kind: 'error' });
    }
  });
  it('a request whose redirect_uri is unsafe is never offered for approval', async () => {
    const a = api({
      getAuthorizationDetails: vi.fn(async () => ({ data: { authorization_id: 'id1', redirect_uri: 'javascript:alert(1)', client: { name: 'Evil' } }, error: null })) as OAuthApi['getAuthorizationDetails'],
    });
    expect(await loadConsent(a, 'id1')).toEqual({ kind: 'error' });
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
  it('approve and deny refuse an unsafe redirect url', async () => {
    const evil = api({
      approveAuthorization: vi.fn(async () => ({ data: { redirect_url: 'javascript:alert(1)' }, error: null })) as OAuthApi['approveAuthorization'],
      denyAuthorization: vi.fn(async () => ({ data: { redirect_url: 'data:text/html,x' }, error: null })) as OAuthApi['denyAuthorization'],
    });
    expect(await decideConsent(evil, 'id1', true)).toBeNull();
    expect(await decideConsent(evil, 'id1', false)).toBeNull();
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
      'connect.backToHq',
    ];
    for (const k of keys) {
      expect((en as Record<string, string>)[k], `en ${k}`).toBeTruthy();
      expect((ru as Record<string, string>)[k], `ru ${k}`).toBeTruthy();
    }
    expect(en['connect.consentTitle' as keyof typeof en]).toContain('{client}');
    expect(ru['connect.consentTitle' as keyof typeof ru]).toContain('{client}');
    // the consent screen shows the full origin the app returns to
    expect(en['connect.redirectsTo' as keyof typeof en]).toContain('{origin}');
    expect(ru['connect.redirectsTo' as keyof typeof ru]).toContain('{origin}');
  });
});

describe('service worker', () => {
  /** Loads public/sw.js with a fake worker scope and returns its fetch handler. Handled requests are awaited, so no promise escapes the test. */
  function swFetch() {
    const handlers: Record<string, (e: unknown) => void> = {};
    const self = { addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h), location: { origin: 'https://x.github.io' } };
    const cache = { put: vi.fn(async () => undefined) };
    vi.stubGlobal('caches', { open: vi.fn(async () => cache), match: vi.fn(async () => undefined), keys: vi.fn(async () => []) });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, type: 'basic', clone() { return this; } })));
    new Function('self', publicFile('sw.js'))(self);
    return async (url: string, mode = 'navigate') => {
      const respondWith = vi.fn();
      handlers.fetch({ request: { method: 'GET', url, mode }, respondWith, waitUntil: vi.fn() });
      const handled = respondWith.mock.calls.length > 0;
      if (handled) await respondWith.mock.calls[0][0];
      return handled;
    };
  }
  afterEach(() => vi.unstubAllGlobals());
  it('keeps the OAuth consent forwarder out of the cache', async () => {
    const handled = swFetch();
    expect(await handled('https://x.github.io/hq/oauth/consent/?authorization_id=a')).toBe(false);
    expect(await handled('https://x.github.io/hq/oauth/consent?authorization_id=a')).toBe(false);
    expect(await handled('https://x.github.io/hq/')).toBe(true); // the app shell is still handled
  });
});
