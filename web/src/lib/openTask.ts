// A hand-off from the search palette to a project page: "open this task's sheet once that
// project's page has its tasks". Only the page whose key matches consumes it, so a project page
// that is still mounted while the palette navigates elsewhere cannot wipe it. It expires if the
// target page never shows up.
import { useSyncExternalStore } from 'react';

export interface PendingTask {
  taskId: string;
  /** The project id, or 'personal' (the route param of the page that must open it). */
  projectKey: string;
}

export const PENDING_TTL_MS = 8000;

let pending: PendingTask | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function requestOpenTask(taskId: string, projectKey: string): void {
  const mine: PendingTask = { taskId, projectKey };
  pending = mine;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    if (pending === mine) clearPendingTask();
  }, PENDING_TTL_MS);
  emit();
}

export function clearPendingTask(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (pending === null) return;
  pending = null;
  emit();
}

export function getPendingTask(): PendingTask | null {
  return pending;
}

export function usePendingTask(): PendingTask | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => pending,
  );
}
