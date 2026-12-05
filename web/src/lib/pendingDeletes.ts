// App-wide pending deletes (delete with Undo, spec §5.1). A delete is scheduled when the person
// confirms it and committed when its Undo toast closes without Undo, or at once when the page
// is hidden or unloaded. The state lives here, not in a screen, so it survives the screen
// unmounting (a tab switch) and every screen hides the same rows.
//
//   schedulePendingDelete(id, { commit, onError, onFlush })   hide `id`; nothing is sent yet
//   cancelPendingDelete(id)        Undo: show it again; returns false if already committed
//   commitPendingDelete(id)        send it now (once); on failure the row shows again
//   flushPendingDeletes()          commit everything (page hidden / pagehide)
//   usePendingDeletes()            { hidden, settled }: ids to hide, and a counter bumped
//                                  after every commit (success or failure) to refetch on

import { useSyncExternalStore } from 'react';

export interface PendingDelete {
  /** Sends the delete. */
  commit: () => Promise<void>;
  /** The delete failed; the row is visible again. */
  onError?: (e: unknown) => void;
  /** Called after a flush committed this delete (e.g. dismiss its Undo toast). */
  onFlush?: () => void;
}

export interface PendingSnapshot {
  /** Scheduled, committing, or committed ids: never show these. */
  hidden: ReadonlySet<string>;
  /** Bumped when a commit settles. */
  settled: number;
}

const pending = new Map<string, PendingDelete>();
const inFlight = new Set<string>();
/** Committed this session. Kept so a list fetched before the DELETE landed cannot show it again. */
const gone = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: PendingSnapshot = { hidden: new Set(), settled: 0 };

function emit(settledBump = 0): void {
  snapshot = { hidden: new Set([...pending.keys(), ...inFlight, ...gone]), settled: snapshot.settled + settledBump };
  listeners.forEach((l) => l());
}

export function schedulePendingDelete(id: string, p: PendingDelete): void {
  pending.set(id, p);
  emit();
}

export function cancelPendingDelete(id: string): boolean {
  if (!pending.delete(id)) return false;
  emit();
  return true;
}

export async function commitPendingDelete(id: string): Promise<void> {
  const p = pending.get(id);
  if (!p) return; // undone, or already committing
  pending.delete(id);
  inFlight.add(id);
  emit();
  try {
    await p.commit();
    gone.add(id);
  } catch (e) {
    p.onError?.(e);
  } finally {
    inFlight.delete(id);
    emit(1);
  }
}

export function flushPendingDeletes(): Promise<void> {
  const items = [...pending.entries()];
  const done = items.map(([id]) => commitPendingDelete(id));
  items.forEach(([, p]) => p.onFlush?.());
  return Promise.all(done).then(() => {});
}

export function subscribePendingDeletes(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getPendingSnapshot(): PendingSnapshot {
  return snapshot;
}

export function usePendingDeletes(): PendingSnapshot {
  return useSyncExternalStore(subscribePendingDeletes, getPendingSnapshot);
}

/** Test helper: forget everything. */
export function resetPendingDeletes(): void {
  pending.clear();
  inFlight.clear();
  gone.clear();
  snapshot = { hidden: new Set(), settled: 0 };
}

// The person is leaving (tab hidden, app backgrounded, page closing): send now, while the page
// can still make requests, instead of losing the delete with the Undo timer.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushPendingDeletes();
  });
  window.addEventListener('pagehide', () => void flushPendingDeletes());
}
