import { afterEach, describe, expect, it, vi } from 'vitest';
import { PENDING_TTL_MS, clearPendingTask, getPendingTask, requestOpenTask } from './openTask';

afterEach(() => {
  clearPendingTask();
  vi.useRealTimers();
});

describe('openTask hand-off', () => {
  it('keeps the task and the page that must open it', () => {
    requestOpenTask('t1', 'p-b');
    expect(getPendingTask()).toEqual({ taskId: 't1', projectKey: 'p-b' });
  });
  it('a newer request replaces the older one', () => {
    requestOpenTask('t1', 'p-a');
    requestOpenTask('t2', 'p-b');
    expect(getPendingTask()).toEqual({ taskId: 't2', projectKey: 'p-b' });
  });
  it('expires when the target page never consumes it', () => {
    vi.useFakeTimers();
    requestOpenTask('t1', 'p-b');
    vi.advanceTimersByTime(PENDING_TTL_MS + 1);
    expect(getPendingTask()).toBeNull();
  });
  it('an old expiry does not clear a newer request', () => {
    vi.useFakeTimers();
    requestOpenTask('t1', 'p-a');
    vi.advanceTimersByTime(PENDING_TTL_MS - 100);
    requestOpenTask('t2', 'p-b');
    vi.advanceTimersByTime(200);
    expect(getPendingTask()?.taskId).toBe('t2');
  });
});
