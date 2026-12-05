import { describe, expect, it } from 'vitest';
import { isTelegramLaunch, launchInitData, telegramThemeVars } from './telegram';

describe('isTelegramLaunch', () => {
  it('detects_launch_params_in_hash', () => {
    expect(isTelegramLaunch('#tgWebAppData=query_id%3DAA&tgWebAppVersion=8.0', null)).toBe(true);
    expect(isTelegramLaunch('#/board', null)).toBe(false);
    expect(isTelegramLaunch('', null)).toBe(false);
  });

  it('detects_reload_inside_telegram', () => {
    // telegram-web-app.js keeps the launch params in sessionStorage across reloads.
    expect(isTelegramLaunch('#/today', '{"tgWebAppData":"query_id=AA","tgWebAppVersion":"8.0"}')).toBe(true);
    expect(isTelegramLaunch('#/today', '{"tgWebAppVersion":"8.0"}')).toBe(false);
  });
});

describe('launchInitData', () => {
  // Telegram puts the raw initData, URL-encoded once, in the tgWebAppData hash param.
  const raw = 'query_id=AA&user=%7B%22id%22%3A1%7D&auth_date=1&hash=ab';
  const hash = `#tgWebAppData=${encodeURIComponent(raw)}&tgWebAppVersion=8.0&tgWebAppPlatform=ios`;

  it('reads_raw_init_data_from_the_launch_hash_without_the_sdk', () => {
    expect(launchInitData(hash, null, null)).toBe(raw);
  });

  it('falls_back_to_the_sdk_params_kept_in_session_storage', () => {
    expect(launchInitData('#/today', JSON.stringify({ tgWebAppData: raw }), null)).toBe(raw);
  });

  it('falls_back_to_our_own_saved_copy_after_the_hash_changed', () => {
    expect(launchInitData('#/board', null, raw)).toBe(raw);
  });

  it('prefers_the_fresh_hash_over_stored_copies', () => {
    expect(launchInitData(hash, JSON.stringify({ tgWebAppData: 'old=1' }), 'older=1')).toBe(raw);
  });

  it('is_null_outside_telegram_or_for_empty_or_broken_values', () => {
    expect(launchInitData('', null, null)).toBeNull();
    expect(launchInitData('#/today', null, null)).toBeNull();
    expect(launchInitData('#tgWebAppData=&tgWebAppVersion=8.0', null, null)).toBeNull();
    expect(launchInitData('#/today', '{not json', '')).toBeNull();
    expect(launchInitData('#/today', JSON.stringify({ tgWebAppVersion: '8.0' }), null)).toBeNull();
  });
});

describe('telegramThemeVars', () => {
  it('maps_theme_params_to_tokens', () => {
    const vars = telegramThemeVars({
      bg_color: '#ffffff',
      secondary_bg_color: '#efeff4',
      section_bg_color: '#ffffff',
      text_color: '#000000',
      hint_color: '#999999',
      destructive_text_color: '#ff3b30',
      section_separator_color: '#c8c7cc',
    });
    expect(vars['--bg']).toBe('#efeff4');
    expect(vars['--surface']).toBe('#ffffff');
    expect(vars['--label']).toBe('#000000');
    expect(vars['--label-2']).toBe('#999999');
    expect(vars['--destructive']).toBe('#ff3b30');
    expect(vars['--separator']).toBe('#c8c7cc');
  });

  it('skips_missing_or_invalid_colors', () => {
    const vars = telegramThemeVars({ bg_color: '#111111', text_color: 'red; background:url(x)' });
    expect(vars['--bg']).toBe('#111111'); // falls back to bg_color when there is no secondary_bg_color
    expect(vars['--label']).toBeUndefined();
    expect(Object.keys(telegramThemeVars({}))).toEqual([]);
  });
});
