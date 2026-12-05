import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import type { Person } from '../../../shared/types';
import { supabase } from './supabase';
import { setLang } from '../i18n';

interface AuthValue {
  session: Session | null;
  me: Person | null;
  isOwner: boolean;
  /** Cofounder of at least one project (sees Money for those). */
  isCofounder: boolean;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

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
  const [loading, setLoading] = useState(true);

  const loadMe = useCallback(async (s: Session | null) => {
    if (!s) {
      setMe(null);
      setIsCofounder(false);
      return;
    }
    const { data } = await supabase.from('people').select('*').eq('auth_user_id', s.user.id).maybeSingle();
    const person = (data as Person | null) ?? null;
    setMe(person);
    if (person) {
      setLang(person.language);
      const { count } = await supabase
        .from('project_members')
        .select('project_id', { count: 'exact', head: true })
        .eq('person_id', person.id)
        .eq('role', 'cofounder');
      setIsCofounder((count ?? 0) > 0);
    } else {
      setIsCofounder(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      await consumeDevToken();
      const { data } = await supabase.auth.getSession();
      if (!alive) return;
      setSession(data.session);
      await loadMe(data.session);
      if (alive) setLoading(false);
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      // Deferred: calling supabase inside this callback can deadlock the auth lock.
      setTimeout(() => void loadMe(s), 0);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [loadMe]);

  const value = useMemo<AuthValue>(
    () => ({
      session,
      me,
      isOwner: !!me?.is_owner,
      isCofounder,
      loading,
      signOut: async () => {
        await supabase.auth.signOut();
      },
      refreshMe: () => loadMe(session),
    }),
    [session, me, isCofounder, loading, loadMe],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
