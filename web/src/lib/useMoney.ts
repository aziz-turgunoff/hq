// Money entries for a screen (Money, or one project's money section): load, refetch on focus and
// after writes, save through upsertMoney, delete with Undo through pendingDeletes. Same loading
// rules as Today: a write in flight holds loads, and an older response never replaces a newer one.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MoneyEntry } from '../../../shared/types';
import { t } from '../i18n';
import { useToast } from '../ui';
import { backfillRates, deleteMoney, listMoney, upsertMoney } from './data';
import type { MoneyFields } from './money';
import { cancelPendingDelete, commitPendingDelete, schedulePendingDelete, usePendingDeletes } from './pendingDeletes';
import { haptic } from './telegram';

export type MoneyLoadState = 'loading' | 'ready' | 'error';

const newestFirst = (a: MoneyEntry, b: MoneyEntry) =>
  a.entry_date === b.entry_date ? (a.created_at < b.created_at ? 1 : -1) : a.entry_date < b.entry_date ? 1 : -1;

export function useMoneyEntries(opts: { projectId?: string; backfill?: boolean } = {}) {
  const { projectId, backfill } = opts;
  const toast = useToast();
  const { hidden, settled } = usePendingDeletes();
  const [entries, setEntries] = useState<MoneyEntry[]>([]);
  const [state, setState] = useState<MoneyLoadState>('loading');

  const pending = useRef(0);
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);

  const load = useCallback(
    async (force = false) => {
      if (pending.current > 0) return; // mutate() reloads when the write settles
      const at = Date.now();
      if (!force && at - lastLoad.current < 1500) return;
      lastLoad.current = at;
      const seq = ++loadSeq.current;
      try {
        const rows = await listMoney(projectId ? { projectId } : {});
        if (seq !== loadSeq.current) return;
        hasData.current = true;
        setEntries(rows);
        setState('ready');
      } catch {
        if (seq === loadSeq.current && !hasData.current) setState('error');
      }
    },
    [projectId],
  );

  const mutate = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      pending.current += 1;
      loadSeq.current += 1; // a load already in flight is now stale
      try {
        return await fn();
      } finally {
        pending.current -= 1;
        if (pending.current === 0) void load(true);
      }
    },
    [load],
  );

  useEffect(() => {
    void load(true);
    const onBack = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [load]);

  // Money open: fill rates of past entries saved while the CBU was unreachable. It does not hold
  // the first load (the list shows at once); a fill triggers one fresh load.
  const backfilled = useRef(false);
  useEffect(() => {
    if (!backfill || backfilled.current || state !== 'ready') return;
    backfilled.current = true;
    backfillRates()
      .then((r) => {
        if (r.filled > 0) void load(true);
      })
      .catch(() => {}); // tried again next time Money opens
  }, [backfill, state, load]);

  const firstSettled = useRef(settled);
  useEffect(() => {
    if (settled !== firstSettled.current) void load(true);
  }, [settled, load]);

  const live = useMemo(() => entries.filter((e) => !hidden.has(e.id)), [entries, hidden]);

  /** Saves the sheet; resolves to the saved row. Says so when the rate is not known yet. */
  const save = useCallback(
    async (fields: MoneyFields, existing: MoneyEntry | null): Promise<MoneyEntry> => {
      const saved = await mutate(() => upsertMoney(fields, existing));
      if (saved !== existing) {
        setEntries((es) => {
          const rest = es.filter((e) => e.id !== saved.id);
          const keep = !projectId || saved.project_id === projectId;
          return (keep ? [...rest, saved] : rest).sort(newestFirst);
        });
      }
      haptic('success');
      if (saved.usd_rate === null) toast.show({ message: t('money.savedNoRate'), icon: 'clock', duration: 5000 });
      return saved;
    },
    [mutate, projectId, toast],
  );

  /** Hide now, Undo for 5 s, DELETE when the toast closes or the page is left. */
  const remove = useCallback(
    (entry: MoneyEntry) => {
      haptic('success');
      schedulePendingDelete(entry.id, {
        commit: () => deleteMoney(entry.id),
        onError: () => toast.show({ message: t('money.deleteFailed'), tone: 'error', icon: 'alert' }),
        onFlush: () => toast.dismiss(),
      });
      toast.show({
        message: t('money.deleted'),
        icon: 'trash',
        duration: 5000,
        action: { label: t('common.undo'), onAction: () => void cancelPendingDelete(entry.id) },
        onClose: (reason) => {
          if (reason !== 'action') void commitPendingDelete(entry.id);
        },
      });
    },
    [toast],
  );

  return { entries: live, state, load, save, remove };
}
