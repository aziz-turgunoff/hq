// One job at a time per key. A keyboard move (Alt+Arrow) on a card reads the card's column from the
// board it was rendered with; while the move is in flight that board is optimistic or stale, so a
// second press would step from the wrong column and its commit could land out of order. The gate
// drops the second press instead of queueing it.

export interface SerialGate {
  /** True while a job for `key` is running. */
  busy(key: string): boolean;
  /**
   * Runs `job` unless one for `key` is already running, and clears the marker when it settles,
   * whether it resolved or threw. Resolves true when the job ran, false when it was skipped.
   */
  run(key: string, job: () => Promise<void>): Promise<boolean>;
}

export function createSerialGate(): SerialGate {
  const running = new Set<string>();
  return {
    busy: (key) => running.has(key),
    async run(key, job) {
      if (running.has(key)) return false;
      running.add(key);
      try {
        await job();
        return true;
      } finally {
        running.delete(key);
      }
    },
  };
}
