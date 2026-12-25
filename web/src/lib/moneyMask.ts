// "Hide amounts" (the eye button): ONE switch for the whole app, remembered on this device only (local storage, no
// database). Pure TypeScript, no React, so lib/money.ts can import it (the connector bundle imports money.ts too).
// Every money formatter returns MONEY_MASK while the switch is on; a new screen that formats money through
// formatMoney / formatMoneyExact / formatGoalAmount cannot forget it. The hook and the button are in useMoneyHidden.ts
// and components/MoneyEyeButton.tsx. This hides amounts from people looking at the screen; it encrypts nothing.

/** Same string for every amount, so its length gives nothing away. */
export const MONEY_MASK = '••••';
export const MONEY_HIDDEN_KEY = 'hq360.moneyHidden';

function readStored(): boolean {
  try {
    return localStorage.getItem(MONEY_HIDDEN_KEY) === '1';
  } catch {
    return false; // no storage (tests, private mode): amounts are shown
  }
}

// Read when the module loads, i.e. before the first render: amounts never flash on opening.
let hidden = readStored();
const listeners = new Set<() => void>();

export const isMoneyHidden = (): boolean => hidden;

export function setMoneyHidden(value: boolean): void {
  if (value === hidden) return;
  hidden = value;
  try {
    localStorage.setItem(MONEY_HIDDEN_KEY, value ? '1' : '0');
  } catch {
    /* still hidden for this visit */
  }
  listeners.forEach((l) => l());
}

export function subscribeMoneyHidden(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The text as it is, or the mask while amounts are hidden. */
export function maskMoney(text: string): string {
  return hidden ? MONEY_MASK : text;
}

// Another tab of this app on the same device changed the choice.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (e) => {
    if (e.key !== MONEY_HIDDEN_KEY) return;
    const next = e.newValue === '1';
    if (next !== hidden) {
      hidden = next;
      listeners.forEach((l) => l());
    }
  });
}
