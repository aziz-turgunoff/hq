// A hand-off from the search palette to the project page: "open this task's sheet once the page
// has its tasks". The page consumes it (`takePendingTask`); nothing else reads it.
import { useSyncExternalStore } from "react";

let pending: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function requestOpenTask(id: string): void {
  pending = id;
  emit();
}

export function clearPendingTask(): void {
  if (pending === null) return;
  pending = null;
  emit();
}

export function usePendingTask(): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => pending,
  );
}
