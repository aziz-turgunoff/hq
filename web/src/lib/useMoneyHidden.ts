// React side of lib/moneyMask.ts: re-renders the caller when the eye button is tapped (also from another tab).
// Shell (App.tsx) calls it once, so every screen redraws; the formatters themselves already return the mask.
import { useSyncExternalStore } from 'react';
import { isMoneyHidden, setMoneyHidden, subscribeMoneyHidden } from './moneyMask';

export function useMoneyHidden(): readonly [boolean, (hidden: boolean) => void] {
  const hidden = useSyncExternalStore(subscribeMoneyHidden, isMoneyHidden, isMoneyHidden);
  return [hidden, setMoneyHidden] as const;
}
