// Lets the global Ctrl+K handler ask the open task sheet whether it holds unsaved edits.
// At most one sheet is open at a time; the latest registration is the active one.

export interface SheetGuard {
  isDirty(): boolean;
  close(): void;
}

let active: SheetGuard | null = null;

/** Registers a guard and returns its unregister function (a no-op if a newer guard replaced it). */
export function registerSheetGuard(g: SheetGuard): () => void {
  active = g;
  return () => {
    if (active === g) active = null;
  };
}

export function searchShortcutAction(): 'open' | 'close-then-open' | 'confirm' {
  if (!active) return 'open';
  return active.isDirty() ? 'confirm' : 'close-then-open';
}

export function closeGuardedSheet(): void {
  active?.close();
}
