// The currency every money total is shown in (UZS / USD toggle, spec §5.1). One app-wide choice,
// kept on this device, so Money and the project money section always agree.
import { useSyncExternalStore } from 'react';
import type { Currency } from '../../../shared/types';

const KEY = 'hq360.currency';
const listeners = new Set<() => void>();

function read(): Currency {
  try {
    return localStorage.getItem(KEY) === 'USD' ? 'USD' : 'UZS';
  } catch {
    return 'UZS';
  }
}

let current: Currency = typeof window !== 'undefined' ? read() : 'UZS';

export function setDisplayCurrency(c: Currency): void {
  current = c;
  try {
    localStorage.setItem(KEY, c);
  } catch {
    /* private mode: keep it for this session */
  }
  listeners.forEach((l) => l());
}

export function useDisplayCurrency(): [Currency, (c: Currency) => void] {
  const c = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
  return [c, setDisplayCurrency];
}
