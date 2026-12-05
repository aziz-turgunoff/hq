import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { en } from './en';
import { ru } from './ru';
import { adoptLang, detectLang, getLang, langEpoch, pickLang, setLang, setLangPersister, t } from './index';
import type { Language } from '../../../shared/types';

// Every test leaves the module-level language exactly as it found it.
let saved: Language;
beforeEach(() => {
  saved = getLang();
});
afterEach(() => {
  setLangPersister(null);
  setLang(saved);
});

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

describe('detectLang', () => {
  it('detect_ru', () => {
    expect(detectLang('ru-RU')).toBe('ru');
    expect(detectLang('ru')).toBe('ru');
  });

  it('detect_other_is_en', () => {
    expect(detectLang('uz')).toBe('en');
    expect(detectLang('en-US')).toBe('en');
    expect(detectLang(undefined)).toBe('en');
    expect(detectLang('')).toBe('en');
  });
});

describe('language persistence', () => {
  it('pick_applies_now_and_persists', async () => {
    setLang('en');
    const calls: Language[] = [];
    setLangPersister(async (l) => {
      calls.push(l);
      return true;
    });
    const done = pickLang('ru');
    expect(getLang()).toBe('ru'); // instant, before the write finishes
    expect(await done).toBe(true);
    expect(calls).toEqual(['ru']);
  });

  it('pick_reports_failed_write_and_keeps_choice', async () => {
    setLang('en');
    setLangPersister(async () => false);
    expect(await pickLang('ru')).toBe(false);
    expect(getLang()).toBe('ru');
  });

  it('pick_without_persister_is_local', async () => {
    setLang('en');
    expect(await pickLang('ru')).toBe(true);
    expect(getLang()).toBe('ru');
  });

  it('adopt_applies_server_language_when_untouched', () => {
    setLang('en');
    expect(adoptLang('ru', langEpoch())).toBe(true);
    expect(getLang()).toBe('ru');
  });

  it('adopt_does_not_revert_a_pick_made_during_the_load', async () => {
    setLang('en');
    setLangPersister(async () => true);
    const epochAtLoadStart = langEpoch();
    await pickLang('ru'); // user picks while the people query is in flight
    expect(adoptLang('en', epochAtLoadStart)).toBe(false); // stale server value
    expect(getLang()).toBe('ru');
  });

  it('adopt_does_not_revert_an_unsaved_pick', async () => {
    setLang('en');
    setLangPersister(async () => false);
    await pickLang('ru'); // the write failed: the server still says en
    expect(adoptLang('en', langEpoch())).toBe(false);
    expect(getLang()).toBe('ru');
    // Once a later write succeeds, server values are trusted again.
    setLangPersister(async () => true);
    await pickLang('ru');
    expect(adoptLang('ru', langEpoch())).toBe(true);
  });
});
