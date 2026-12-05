import { useSyncExternalStore } from 'react';
import type { Language } from '../../../shared/types';
import { en } from './en';
import { ru } from './ru';

export type TKey = keyof typeof en;
const dictionaries: Record<Language, Record<TKey, string>> = { en, ru };
const STORAGE_KEY = 'hq360.lang';

/** `ru*` gives ru, anything else en. */
export function detectLang(navLang?: string): Language {
  return (navLang ?? '').toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

function initialLang(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    /* no storage (tests, private mode) */
  }
  return detectLang(typeof navigator !== 'undefined' ? navigator.language : undefined);
}

let current: Language = initialLang();
const listeners = new Set<() => void>();

export function getLang(): Language {
  return current;
}

export function setLang(lang: Language): void {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function t(key: TKey, vars?: Record<string, string | number>): string {
  const text = dictionaries[current][key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** Re-renders on language change. Persisting to people.language is done by the caller (Settings). */
export function useLang(): { lang: Language; setLang: (l: Language) => void } {
  const lang = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getLang,
  );
  return { lang, setLang };
}
