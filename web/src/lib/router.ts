// Minimal hash router: #/today, #/board, ... Hash routes work on GitHub Pages without 404 tricks
// and give the back button and deep links. #/project/<id> (or #/project/personal) is a page
// pushed over the Board tab.
import { useSyncExternalStore } from 'react';

export const TABS = ['today', 'board', 'money', 'people', 'settings'] as const;
export type Tab = (typeof TABS)[number];
export type RouteName = Tab | 'gallery' | 'project';

export interface Route {
  name: RouteName;
  /** Path segments after the route name. */
  params: string[];
}

/** The id in #/project/<id> for the personal bucket (tasks with no project). */
export const PERSONAL = 'personal';

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const name = parts[0];
  if (name === 'gallery') return { name, params: parts.slice(1) };
  if (name === 'project') return parts[1] ? { name, params: parts.slice(1, 2) } : { name: 'board', params: [] };
  if ((TABS as readonly string[]).includes(name)) return { name: name as Tab, params: parts.slice(1) };
  // empty, unknown, or Telegram launch params (#tgWebAppData=...)
  return { name: 'today', params: [] };
}

/** The tab a route highlights: a project page sits under Board. */
export function tabOf(route: Route): Tab | 'gallery' {
  return route.name === 'project' ? 'board' : route.name;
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

export function navigate(path: string, replace = false): void {
  const hash = `#/${path.replace(/^\/+/, '')}`;
  if (hash === window.location.hash) return;
  if (replace) {
    window.history.replaceState(null, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = hash;
  }
  window.scrollTo(0, 0);
}

export function useRoute(): Route {
  return useSyncExternalStore((cb) => {
    window.addEventListener('hashchange', cb);
    return () => window.removeEventListener('hashchange', cb);
  }, read);
}
