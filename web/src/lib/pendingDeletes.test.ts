import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelPendingDelete,
  commitPendingDelete,
  flushPendingDeletes,
  getPendingSnapshot,
  resetPendingDeletes,
  schedulePendingDelete,
} from './pendingDeletes';

beforeEach(() => resetPendingDeletes());

describe('pending deletes', () => {
  it('schedule_hides_without_sending', () => {
    const commit = vi.fn(async () => {});
    schedulePendingDelete('a', { commit });
    expect(getPendingSnapshot().hidden.has('a')).toBe(true);
    expect(commit).not.toHaveBeenCalled();
  });

  it('undo_shows_again_and_never_sends', async () => {
    const commit = vi.fn(async () => {});
    schedulePendingDelete('a', { commit });
    expect(cancelPendingDelete('a')).toBe(true);
    await commitPendingDelete('a'); // the toast closing after Undo
    expect(commit).not.toHaveBeenCalled();
    expect(getPendingSnapshot().hidden.has('a')).toBe(false);
  });

  it('commit_sends_once_and_stays_hidden', async () => {
    const commit = vi.fn(async () => {});
    schedulePendingDelete('a', { commit });
    const settled = getPendingSnapshot().settled;
    await Promise.all([commitPendingDelete('a'), commitPendingDelete('a')]);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(getPendingSnapshot().hidden.has('a')).toBe(true); // a stale list cannot bring it back
    expect(getPendingSnapshot().settled).toBe(settled + 1);
    expect(cancelPendingDelete('a')).toBe(false); // too late for Undo
  });

  it('failed_commit_shows_the_row_again_and_reports', async () => {
    const onError = vi.fn();
    schedulePendingDelete('a', { commit: async () => Promise.reject(new Error('boom')), onError });
    await commitPendingDelete('a');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(getPendingSnapshot().hidden.has('a')).toBe(false);
  });

  it('flush_commits_all_and_calls_onFlush', async () => {
    const c1 = vi.fn(async () => {});
    const c2 = vi.fn(async () => {});
    const onFlush = vi.fn(() => commitPendingDelete('a')); // like toast.dismiss() → onClose → commit
    schedulePendingDelete('a', { commit: c1, onFlush });
    schedulePendingDelete('b', { commit: c2 });
    await flushPendingDeletes();
    expect(c1).toHaveBeenCalledTimes(1);
    expect(c2).toHaveBeenCalledTimes(1);
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect([...getPendingSnapshot().hidden].sort()).toEqual(['a', 'b']);
  });
});
