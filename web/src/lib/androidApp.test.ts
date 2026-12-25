import { describe, expect, it } from 'vitest';
import { detectAndroidApp, readerIntentUrl } from './androidApp';

function memory(initial: Record<string, string> = {}) {
  const m = { ...initial };
  return {
    getItem: (k: string) => (k in m ? m[k] : null),
    setItem: (k: string, v: string) => {
      m[k] = v;
    },
    dump: () => m,
  };
}

describe('detectAndroidApp', () => {
  it('is null in a normal browser tab', () => {
    expect(detectAndroidApp('', memory())).toBeNull();
    expect(detectAndroidApp('?foo=1', memory())).toBeNull();
  });
  it('reads the app id from the launch address and remembers it', () => {
    const s = memory();
    expect(detectAndroidApp('?app=android&pkg=com.example.hq360.testonly', s)).toBe('com.example.hq360.testonly');
    // a later screen has lost the query string: the remembered id is used
    expect(detectAndroidApp('', s)).toBe('com.example.hq360.testonly');
  });
  it('needs both app=android and a well-formed id', () => {
    expect(detectAndroidApp('?pkg=com.example.app', memory())).toBeNull();
    expect(detectAndroidApp('?app=ios&pkg=com.example.app', memory())).toBeNull();
    expect(detectAndroidApp('?app=android&pkg=nodots', memory())).toBeNull();
  });
  it('refuses ids that could change the intent address', () => {
    for (const bad of ['com.example;end', 'com.example.app/../x', 'com.example.app end', 'a.b#Intent', '']) {
      expect(detectAndroidApp(`?app=android&pkg=${encodeURIComponent(bad)}`, memory())).toBeNull();
    }
  });
  it('ignores a bad remembered value and survives blocked storage', () => {
    expect(detectAndroidApp('', memory({ 'hq360.androidApp': 'bad id;x' }))).toBeNull();
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(detectAndroidApp('?app=android&pkg=com.example.hq360.testonly', broken)).toBe('com.example.hq360.testonly');
    expect(detectAndroidApp('', broken)).toBeNull();
  });
});

describe('readerIntentUrl', () => {
  it('builds an intent: link that opens only the reader screen and carries no data', () => {
    expect(readerIntentUrl('com.example.hq360.testonly')).toBe('intent://reader#Intent;scheme=hq360;package=com.example.hq360.testonly;end');
  });
});
