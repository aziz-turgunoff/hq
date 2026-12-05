// Telegram Mini App support. HQ360 is also opened as the Mini App of @aziz_brain_bot; there the
// Login Widget cannot work, so sign-in uses the signed initData instead (spec §6, Task 6b).
// telegram-web-app.js is loaded only when the page was launched inside Telegram.

export type ThemeParams = Partial<
  Record<
    | 'bg_color'
    | 'secondary_bg_color'
    | 'section_bg_color'
    | 'text_color'
    | 'hint_color'
    | 'subtitle_text_color'
    | 'link_color'
    | 'button_color'
    | 'button_text_color'
    | 'destructive_text_color'
    | 'section_separator_color'
    | 'header_bg_color'
    | 'bottom_bar_bg_color',
    string
  >
>;

export interface TelegramWebApp {
  initData: string;
  version: string;
  platform: string;
  colorScheme: 'light' | 'dark';
  themeParams: ThemeParams;
  ready(): void;
  expand(): void;
  isVersionAtLeast(version: string): boolean;
  setHeaderColor(color: string): void;
  setBackgroundColor(color: string): void;
  setBottomBarColor?(color: string): void;
  disableVerticalSwipes?(): void;
  onEvent(event: 'themeChanged', cb: () => void): void;
  HapticFeedback?: {
    impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
    notificationOccurred(type: 'error' | 'success' | 'warning'): void;
    selectionChanged(): void;
  };
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

const SCRIPT_URL = 'https://telegram.org/js/telegram-web-app.js';
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * True when the page was opened as a Mini App: Telegram passes `tgWebAppData` in the URL hash on
 * launch, and telegram-web-app.js keeps the launch params in sessionStorage across reloads.
 */
export function isTelegramLaunch(hash: string, storedInitParams: string | null): boolean {
  if (/[#&]tgWebAppData=/.test(hash)) return true;
  if (!storedInitParams) return false;
  try {
    const p = JSON.parse(storedInitParams) as Record<string, unknown>;
    return typeof p.tgWebAppData === 'string' && p.tgWebAppData.length > 0;
  } catch {
    return false;
  }
}

/** Telegram theme colours mapped onto HQ360 colour tokens. Invalid or missing colours are skipped. */
export function telegramThemeVars(p: ThemeParams): Record<string, string> {
  const ok = (c: string | undefined) => (c && HEX.test(c) ? c : undefined);
  const pairs: [string, string | undefined][] = [
    ['--bg', ok(p.secondary_bg_color) ?? ok(p.bg_color)],
    ['--surface', ok(p.section_bg_color) ?? ok(p.bg_color)],
    ['--elevated', ok(p.bg_color)],
    ['--label', ok(p.text_color)],
    ['--label-2', ok(p.hint_color) ?? ok(p.subtitle_text_color)],
    ['--destructive', ok(p.destructive_text_color)],
    ['--separator', ok(p.section_separator_color)],
  ];
  const out: Record<string, string> = {};
  for (const [k, v] of pairs) if (v) out[k] = v;
  // Translucent bars over the page colour (#rrggbb + alpha keeps old webviews happy).
  const bg = out['--bg'];
  if (bg && bg.length === 7) out['--bar'] = `${bg}d9`;
  return out;
}

let webApp: TelegramWebApp | null = null;

/** The Mini App handle once `initTelegram` succeeded, else null (normal browser). */
export function getTelegram(): TelegramWebApp | null {
  return webApp;
}

function storedParams(): string | null {
  try {
    return sessionStorage.getItem('__telegram__initParams');
  } catch {
    return null;
  }
}

function loadScript(src: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    const timer = window.setTimeout(() => reject(new Error('timeout')), timeoutMs);
    s.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    s.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error('load'));
    };
    document.head.appendChild(s);
  });
}

function applyTheme(wa: TelegramWebApp): void {
  const root = document.documentElement;
  root.dataset.theme = wa.colorScheme === 'dark' ? 'dark' : 'light';
  const vars = telegramThemeVars(wa.themeParams ?? {});
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  const bg = vars['--bg'];
  if (bg && wa.isVersionAtLeast('6.1')) {
    try {
      wa.setHeaderColor(bg);
      wa.setBackgroundColor(bg);
      if (wa.isVersionAtLeast('7.10')) wa.setBottomBarColor?.(bg);
    } catch {
      /* older clients */
    }
  }
}

/**
 * Inside Telegram: loads telegram-web-app.js, calls ready()/expand(), applies the Telegram theme
 * and returns the WebApp with non-empty initData. Outside Telegram: resolves null at once and
 * loads nothing. Must run before the router rewrites the URL hash (main.tsx awaits it).
 */
export async function initTelegram(): Promise<TelegramWebApp | null> {
  if (!isTelegramLaunch(window.location.hash, storedParams())) return null;
  try {
    await loadScript(SCRIPT_URL, 8000);
  } catch {
    return null;
  }
  const wa = window.Telegram?.WebApp;
  if (!wa || !wa.initData) return null;
  webApp = wa;
  document.documentElement.dataset.telegram = '';
  try {
    wa.ready();
    wa.expand();
    // Sheets are dragged down to dismiss; keep that gesture from closing the Mini App.
    if (wa.isVersionAtLeast('7.7')) wa.disableVerticalSwipes?.();
  } catch {
    /* older clients */
  }
  applyTheme(wa);
  wa.onEvent('themeChanged', () => applyTheme(wa));
  return wa;
}

/** Light haptic tick inside Telegram; a no-op elsewhere. */
export function haptic(kind: 'selection' | 'success' | 'error' | 'light' = 'selection'): void {
  const h = webApp?.HapticFeedback;
  if (!h) return;
  try {
    if (kind === 'selection') h.selectionChanged();
    else if (kind === 'light') h.impactOccurred('light');
    else h.notificationOccurred(kind);
  } catch {
    /* ignore */
  }
}
