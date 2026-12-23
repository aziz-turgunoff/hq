// React hooks of the focus screens: the morning plan, and the Inbox counts (Today line, tab badge).
// Both are owner-only reads under RLS; for anyone else `enabled` is false and nothing is requested.
// They refresh on mount, when the tab comes back into focus, and (counts) on INBOX_CHANGED.
import { useCallback, useEffect, useState } from 'react';
import type { DailyPlan } from '../../../shared/questions';
import { countOpenProposals } from './intake';
import { countWaitingQuestions, listRecentPlans } from './questionsData';

/** Fired by the Inbox after an answer, accept or dismiss, so the badge and the Today line update at once. */
export const INBOX_CHANGED = 'hq:inbox-changed';
export const announceInboxChange = (): void => {
  window.dispatchEvent(new Event(INBOX_CHANGED));
};

function useRefreshing(enabled: boolean, load: () => void, extra?: string) {
  useEffect(() => {
    if (!enabled) return;
    load();
    const back = () => {
      if (document.visibilityState === 'visible') load();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    if (extra) window.addEventListener(extra, load);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
      if (extra) window.removeEventListener(extra, load);
    };
  }, [enabled, load, extra]);
}

export type PlanLoad = { status: 'loading' } | { status: 'error' } | { status: 'ready'; plans: DailyPlan[] };

/** The latest daily plans; `retry` for the "try again" button. */
export function useMorningPlan(enabled: boolean): { load: PlanLoad; retry: () => void } {
  const [load, setLoad] = useState<PlanLoad>({ status: 'loading' });
  const fetchPlans = useCallback(() => {
    listRecentPlans().then(
      (plans) => setLoad({ status: 'ready', plans }),
      () => setLoad((cur) => (cur.status === 'ready' ? cur : { status: 'error' })), // a failed refresh keeps what is shown
    );
  }, []);
  useRefreshing(enabled, fetchPlans);
  const retry = useCallback(() => {
    setLoad({ status: 'loading' });
    fetchPlans();
  }, [fetchPlans]);
  return { load, retry };
}

export interface InboxCounts {
  questions: number;
  proposals: number;
}

/** Waiting questions and open proposals; null until the first read, and null again if it cannot be read. */
export function useInboxCounts(enabled: boolean): InboxCounts | null {
  const [counts, setCounts] = useState<InboxCounts | null>(null);
  const fetchCounts = useCallback(() => {
    Promise.all([countWaitingQuestions(), countOpenProposals()]).then(
      ([questions, proposals]) => setCounts({ questions, proposals }),
      () => setCounts((cur) => cur), // keep the last known numbers; the line and badge never break a screen
    );
  }, []);
  useRefreshing(enabled, fetchCounts, INBOX_CHANGED);
  return enabled ? counts : null;
}
