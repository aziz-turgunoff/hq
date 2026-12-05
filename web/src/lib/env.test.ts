import { describe, expect, it } from 'vitest';
import { cleanAnonKey } from './env';

describe('cleanAnonKey', () => {
  it('strips_bom_and_whitespace', () => {
    expect(cleanAnonKey('﻿sb_publishable_abc')).toBe('sb_publishable_abc');
    expect(cleanAnonKey('  ﻿ eyJhbGciOi.x.y \r\n')).toBe('eyJhbGciOi.x.y');
  });

  it('missing_is_empty', () => {
    expect(cleanAnonKey(undefined)).toBe('');
    expect(cleanAnonKey('﻿  \n')).toBe('');
  });
});
