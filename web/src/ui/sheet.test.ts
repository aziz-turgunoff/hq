import { describe, expect, it } from 'vitest';
import { sheetTransition } from './Sheet';

describe('sheetTransition', () => {
  it('closing an open sheet starts the exit', () => {
    expect(sheetTransition(false, false)).toBe('exit');
  });
  it('re-opening during the exit reverses it instead of letting the exit unmount an open sheet', () => {
    expect(sheetTransition(true, true)).toBe('enter');
  });
  it('a close after drag-to-dismiss already started the exit does nothing more', () => {
    expect(sheetTransition(false, true)).toBe('none');
  });
  it('an open sheet that stays open does nothing', () => {
    expect(sheetTransition(true, false)).toBe('none');
  });
});
