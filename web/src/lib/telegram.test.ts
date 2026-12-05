import { describe, expect, it } from 'vitest';
import { isTelegramLaunch, telegramThemeVars } from './telegram';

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
