// "My money" data for the screen: load, refetch when the app comes back to the front.
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadFinance, type FinanceData } from './financeData';

export type FinanceState = 'loading' | 'ready' | 'error';

export function useFinance(enabled: boolean) {
  const [data, setData] = useState<FinanceData | null>(null);
  const [state, setState] = useState<FinanceState>('loading');
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const d = await loadFinance();
      if (mine !== seq.current) return;
      setData(d);
      setState('ready');
    } catch {
      if (mine === seq.current && !data) setState('error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const onBack = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [enabled, load]);

  return { data, state, reload: load };
}
