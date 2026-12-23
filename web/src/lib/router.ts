// Minimal hash router: #/today, #/board, ... Hash routes work on GitHub Pages without 404 tricks
// and give the back button and deep links. #/project/<id> (or #/project/personal) is a page
// pushed over the Board tab. #/connect/consent?authorization_id=… is the OAuth consent screen
// (lib/connect.ts), shown outside the tabs.
import { useSyncExternalStore } from 'react';

export const TABS = ['today', 'board', 'inbox', 'money', 'more', 'people', 'settings'] as const;
export type Tab = (typeof TABS)[number];
export type RouteName = Tab | 'gallery' | 'project' | 'connect';

export interface Route {
  name: RouteName;
  /** Path segments after the route name. */
  params: string[];
  /** The hash's own query (`#/connect/consent?authorization_id=…`), present only when it has one. */
  query?: Record<string, string>;
}

/** The id in #/project/<id> for the personal bucket (tasks with no project). */
export const PERSONAL = 'personal';

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '');
  const q = raw.indexOf('?');
  const path = q < 0 ? raw : raw.slice(0, q);
  const search = q < 0 ? '' : raw.slice(q + 1);
  const parts = path.split('/').filter(Boolean);
  const name = parts[0];
  if (name === 'connect') {
    const query = search ? Object.fromEntries(new URLSearchParams(search)) : {};
    return Object.keys(query).length ? { name, params: parts.slice(1), query } : { name, params: parts.slice(1) };
  }
  if (name === 'gallery') return { name, params: parts.slice(1) };
  if (name === 'project') return parts[1] ? { name, params: parts.slice(1, 2) } : { name: 'board', params: [] };
  if ((TABS as readonly string[]).includes(name)) return { name: name as Tab, params: parts.slice(1) };
  // empty, unknown, or Telegram launch params (#tgWebAppData=...)
  return { name: 'today', params: [] };
}

/** The tab a route highlights: a project page sits under Board (the consent screen has no tabs). */
export function tabOf(route: Route): Tab | 'gallery' {
  return route.name === 'project' ? 'board' : route.name === 'connect' ? 'settings' : route.name;
}

let current = typeof window !== 'undefined' ? parseHash(window.location.hash) : { name: 'today' as const, params: [] };
let currentKey = typeof window !== 'undefined' ? window.location.hash : '';

function read(): Route {
  if (window.location.hash !== currentKey) {
    currentKey = window.location.hash;
    current = parseHash(currentKey);
  }
  return current;
}

/**
 * Goes to `#/<path>`. `replace` swaps the current history entry instead of adding one. `from`
 * marks the new entry with the route it was opened from, so its back control can pop back to
 * it (`goBack`) instead of stacking another entry that system back would walk through.
 */
export function navigate(path: string, replace = false, from?: string): void {
  const hash = `#/${path.replace(/^\/+/, '')}`;
  if (hash === window.location.hash) return;
  if (replace) {
    window.history.replaceState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else if (from) {
    window.history.pushState({ hqFrom: from }, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = hash;
  }
  window.scrollTo(0, 0);
}

/**
 * The back control of a pushed page. When this entry was opened from `to` (see `navigate`'s
 * `from`), pop it, so Android/system back does not land on this page again. Otherwise (deep
 * link, or opened from elsewhere) replace this entry with `to`, so system back skips it too.
 */
export function goBack(to: string): void {
  const state = window.history.state as { hqFrom?: string } | null;
  if (state?.hqFrom === to) window.history.back();
  else navigate(to, true);
}

/**
 * Where the current project page was opened from: 'today' when pushed from Today (`navigate`'s
 * `from`), otherwise 'board' (the Board, a deep link). Its back control and tab highlight follow it.
 */
export function projectOrigin(): 'today' | 'board' {
  const state = window.history.state as { hqFrom?: string } | null;
  return state?.hqFrom === 'today' ? 'today' : 'board';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a well-formed uuid (route params are checked before they reach PostgREST). */
export function isUuid(s: string): boolean {
  return UUID_RE.test(s);
}

export function useRoute(): Route {
  return useSyncExternalStore((cb) => {
    window.addEventListener('hashchange', cb);
    return () => window.removeEventListener('hashchange', cb);
  }, read);
}
