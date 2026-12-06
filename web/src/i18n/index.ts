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

/** Bumped on every user pick, so a profile load that started earlier cannot revert it. */
let epoch = 0;
/** True from a user pick until its write to people.language succeeds. */
let unsynced = false;

/** Writes a picked language to the signed-in person's row; resolves false on failure. */
export type LangPersister = (lang: Language) => Promise<boolean>;
let persister: LangPersister | null = null;

export function getLang(): Language {
  return current;
}

function apply(lang: Language): void {
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

/** Local switch only (no write). Prefer `pickLang` for a user choice. */
export function setLang(lang: Language): void {
  apply(lang);
}

/**
 * Registered by AuthProvider while someone is signed in (keeps i18n free of an import cycle).
 * Pass null on sign-out.
 */
export function setLangPersister(fn: LangPersister | null): void {
  persister = fn;
  if (!fn) unsynced = false;
}

/** A user's choice: applies at once, then persists through the registered persister. */
export async function pickLang(lang: Language): Promise<boolean> {
  epoch += 1;
  apply(lang);
  if (!persister) return true;
  unsynced = true;
  const mine = epoch;
  let ok = false;
  try {
    ok = await persister(lang);
  } catch {
    ok = false;
  }
  if (ok && mine === epoch) unsynced = false;
  return ok;
}

export function langEpoch(): number {
  return epoch;
}

/**
 * Applies the language stored on the person's row unless the user picked one after the load
 * started (`epochAtStart`) or a pick has not been saved yet. Returns whether it was applied.
 */
export function adoptLang(serverLang: Language, epochAtStart: number): boolean {
  if (epochAtStart !== epoch || unsynced) return false;
  apply(serverLang);
  return true;
}

export function t(key: TKey, vars?: Record<string, string | number>): string {
  return translate(current, key, vars);
}

/** `t` in a given language (for pure helpers that take `lang` as an argument). */
export function translate(lang: Language, key: TKey, vars?: Record<string, string | number>): string {
  const text = dictionaries[lang][key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** Re-renders on language change. `setLang` here is a user pick: it persists when signed in. */
export function useLang(): { lang: Language; setLang: (l: Language) => Promise<boolean> } {
  const lang = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getLang,
  );
  return { lang, setLang: pickLang };
}
