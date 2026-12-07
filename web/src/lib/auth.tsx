import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { Language, Person } from '../../../shared/types';
import { configError, supabase } from './supabase';
import { saveMyLanguage, type LangDb } from './langSync';
import { adoptLang, langEpoch, setLangPersister } from '../i18n';

/**
 * Profile (people row) state for the signed-in user:
 * idle (signed out) → loading → ready (me may be null = not invited) | error (query failed).
 * "Not invited" is shown only for `ready` with no row, never for a failed or unfinished query.
 */
export type MeStatus = 'idle' | 'loading' | 'ready' | 'error';

interface AuthValue {
  session: Session | null;
  me: Person | null;
  isOwner: boolean;
  /** Cofounder of at least one project (sees Money for those). */
  isCofounder: boolean;
  /** True until the stored session is known and, when signed in, the first profile load ends. */
  loading: boolean;
  meStatus: MeStatus;
  signOut: () => Promise<void>;
  /** Re-reads the profile (Retry). Keeps the current `me` if it fails. */
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

/** Set on explicit sign-out so the Telegram Mini App does not sign straight back in. */
export const SIGNED_OUT_KEY = 'hq360.signedOut';

/** One-time dev sign-in: ?dev_token=<token_hash> from tools/dev-login.mjs. Always stripped from the URL. */
async function consumeDevToken(): Promise<void> {
  const url = new URL(window.location.href);
  const token = url.searchParams.get('dev_token');
  if (!token) return;
  url.searchParams.delete('dev_token');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  await supabase.auth.verifyOtp({ token_hash: token, type: 'magiclink' });
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Person | null>(null);
  const [isCofounder, setIsCofounder] = useState(false);
  const [meStatus, setMeStatus] = useState<MeStatus>('idle');
  const [authReady, setAuthReady] = useState(false);

  /** User id the current profile belongs to (or is being loaded for). */
  const userIdRef = useRef<string | null>(null);
  /** Bumped per load; a result is applied only if it is still the latest request. */
  const reqRef = useRef(0);
  const meRef = useRef<Person | null>(null);
  meRef.current = me;

  const loadMe = useCallback(async (userId: string, req: number) => {
    const epoch = langEpoch();
    const { data, error } = await supabase.from('people').select('*').eq('auth_user_id', userId).maybeSingle();
    if (req !== reqRef.current) return; // superseded (sign-out, another user, newer retry)
    if (error) {
      setMeStatus('error'); // keep the previous me
      return;
    }
    const person = (data as Person | null) ?? null;
    let cofounder = false;
    if (person) {
      const { count, error: cErr } = await supabase
        .from('project_members')
        .select('project_id', { count: 'exact', head: true })
        .eq('person_id', person.id)
        .eq('role', 'cofounder');
      if (req !== reqRef.current) return;
      if (cErr) {
        setMeStatus('error');
        return;
      }
      cofounder = (count ?? 0) > 0;
      // A language the user just picked (or has not saved yet) wins over the stored one.
      adoptLang(person.language, epoch);
    }
    setMe(person);
    setIsCofounder(cofounder);
    setMeStatus('ready');
  }, []);

  /** Applies a session from getSession or an auth event. Refetches only when the user changes. */
  const applySession = useCallback(
    (s: Session | null) => {
      setSession(s);
      const uid = s?.user.id ?? null;
      if (uid === userIdRef.current) return; // e.g. TOKEN_REFRESHED for the same user: no refetch
      userIdRef.current = uid;
      const req = ++reqRef.current;
      if (!uid) {
        setMe(null);
        setIsCofounder(false);
        setMeStatus('idle');
        return;
      }
      try {
        sessionStorage.removeItem(SIGNED_OUT_KEY);
      } catch {
        /* ignore */
      }
      // Loading starts in the same render as the new session, so "Not invited" can never flash.
      if (meRef.current?.auth_user_id !== uid) setMe(null);
      setMeStatus('loading');
      // Deferred: calling supabase inside onAuthStateChange can deadlock the auth lock.
      window.setTimeout(() => void loadMe(uid, req), 0);
    },
    [loadMe],
  );

  useEffect(() => {
    if (configError) {
      setAuthReady(true);
      return;
    }
    let alive = true;
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      if (alive) applySession(s);
    });
    (async () => {
      await consumeDevToken();
      const { data } = await supabase.auth.getSession();
      if (!alive) return;
      applySession(data.session);
      setAuthReady(true);
    })();
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [applySession]);

  // Language picks persist to people.language while someone is signed in (fix 4).
  const personId = me?.id ?? null;
  useEffect(() => {
    if (!personId) {
      setLangPersister(null);
      return;
    }
    setLangPersister(async (lang: Language) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (await saveMyLanguage(supabase as unknown as LangDb, personId, lang)) {
          setMe((cur) => (cur && cur.id === personId ? { ...cur, language: lang } : cur));
          return true;
        }
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1200)); // one quiet retry
      }
      return false;
    });
    return () => setLangPersister(null);
  }, [personId]);

  const refreshMe = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid) return;
    const req = ++reqRef.current;
    // With a profile on screen, show it as refreshing. Without one (the error screen), stay on
    // 'error' so that screen keeps its Retry spinner instead of jumping to the launch screen.
    if (meRef.current) setMeStatus('loading');
    await loadMe(uid, req);
  }, [loadMe]);

  const signOut = useCallback(async () => {
    try {
      sessionStorage.setItem(SIGNED_OUT_KEY, '1');
    } catch {
      /* ignore */
    }
    await supabase.auth.signOut();
  }, []);

  const loading = !authReady || (!!session && !me && (meStatus === 'loading' || meStatus === 'idle'));

  const value = useMemo<AuthValue>(
    () => ({
      session,
      me,
      isOwner: !!me?.is_owner,
      isCofounder,
      loading,
      meStatus,
      signOut,
      refreshMe,
    }),
    [session, me, isCofounder, loading, meStatus, signOut, refreshMe],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
