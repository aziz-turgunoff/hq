import { describe, expect, it } from 'vitest';
import { en } from './en';
import { ru } from './ru';
import { t, setLang } from './index';

describe('i18n', () => {
  it('i18n_keys_match', () => {
    const enKeys = Object.keys(en).sort();
    const ruKeys = Object.keys(ru).sort();
    expect(ruKeys).toEqual(enKeys);
    for (const [k, v] of [...Object.entries(en), ...Object.entries(ru)]) {
      expect(v.trim(), `empty string for ${k}`).not.toBe('');
    }
  });

  it('t_interpolates', () => {
    setLang('en');
    expect(t('offline.banner')).toBe(en['offline.banner']);
    expect(t('login.hello', { name: 'Aziz' })).toContain('Aziz');
    setLang('ru');
    expect(t('login.hello', { name: 'Азиз' })).toContain('Азиз');
    expect(t('login.hello', { name: 'Азиз' })).not.toContain('{name}');
  });
});
