import { describe, expect, it, vi } from 'vitest';
import { closeGuardedSheet, registerSheetGuard, searchShortcutAction } from './sheetGuard';

describe('sheetGuard', () => {
  it('no sheet opens directly', () => {
    expect(searchShortcutAction()).toBe('open');
  });

  it('clean sheet closes then opens', () => {
    const close = vi.fn();
    const off = registerSheetGuard({ isDirty: () => false, close });
    expect(searchShortcutAction()).toBe('close-then-open');
    closeGuardedSheet();
    expect(close).toHaveBeenCalledTimes(1);
    off();
  });

  it('dirty sheet asks first', () => {
    const off = registerSheetGuard({ isDirty: () => true, close: vi.fn() });
    expect(searchShortcutAction()).toBe('confirm');
    off();
  });

  it('cancel keeps the sheet', () => {
    const close = vi.fn();
    const off = registerSheetGuard({ isDirty: () => true, close });
    if (searchShortcutAction() === 'confirm') {
      // the user cancels: the caller does nothing
    }
    expect(close).not.toHaveBeenCalled();
    expect(searchShortcutAction()).toBe('confirm');
    off();
  });

  it('unregister clears', () => {
    const off = registerSheetGuard({ isDirty: () => true, close: vi.fn() });
    off();
    expect(searchShortcutAction()).toBe('open');
  });

  it('only the latest registration is active, and a stale unregister does not clear it', () => {
    const offA = registerSheetGuard({ isDirty: () => true, close: vi.fn() });
    const offB = registerSheetGuard({ isDirty: () => false, close: vi.fn() });
    expect(searchShortcutAction()).toBe('close-then-open');
    offA();
    expect(searchShortcutAction()).toBe('close-then-open');
    offB();
    expect(searchShortcutAction()).toBe('open');
  });
});
