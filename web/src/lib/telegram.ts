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
  /** Bot API 6.9+: asks the user to let the bot message them (the morning summary needs it). */
  requestWriteAccess?(cb?: (granted: boolean) => void): void;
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

/** Our own copy of the launch initData, so a reload or a tab change keeps working without the SDK. */
const SAVED_KEY = 'hq360.tgInitData';

/**
 * The raw, signed initData of a Mini App launch, or null outside Telegram. Telegram puts it in the
 * `tgWebAppData` hash param on launch (URL-encoded once); telegram-web-app.js keeps the launch
 * params in sessionStorage across reloads; `saved` is our own copy for when neither is there.
 * Reading it here means sign-in does not depend on telegram-web-app.js loading.
 */
export function launchInitData(hash: string, storedInitParams: string | null, saved: string | null): string | null {
  if (/^#?(?:[^/].*&)?tgWebAppData=/.test(hash)) {
    const fromHash = new URLSearchParams(hash.replace(/^#/, '')).get('tgWebAppData');
    if (fromHash) return fromHash;
  }
  if (storedInitParams) {
    try {
      const p = JSON.parse(storedInitParams) as Record<string, unknown>;
      if (typeof p.tgWebAppData === 'string' && p.tgWebAppData.length > 0) return p.tgWebAppData;
    } catch {
      /* ignore */
    }
  }
  return saved || null;
}

/** True when the page was opened as a Mini App (see `launchInitData`). */
export function isTelegramLaunch(hash: string, storedInitParams: string | null, saved: string | null = null): boolean {
  return launchInitData(hash, storedInitParams, saved) !== null;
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
let launchData: string | null = null;

/** The Mini App handle once telegram-web-app.js loaded, else null (normal browser, or SDK failed). */
export function getTelegram(): TelegramWebApp | null {
  return webApp;
}

/** True when the page runs as a Telegram Mini App, whether or not telegram-web-app.js loaded. */
export function inTelegram(): boolean {
  return launchData !== null;
}

/** The signed initData to send to tg-login inside Telegram, else null. */
export function telegramInitData(): string | null {
  return webApp?.initData || launchData;
}

function session(op: (s: Storage) => string | null | void): string | null {
  try {
    return op(sessionStorage) ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads the launch initData synchronously, before the first render (main.tsx), and keeps a copy
 * in sessionStorage. Safe outside Telegram: it finds nothing and stores nothing.
 */
export function captureTelegramLaunch(): void {
  launchData = launchInitData(
    window.location.hash,
    session((s) => s.getItem('__telegram__initParams')),
    session((s) => s.getItem(SAVED_KEY)),
  );
  if (launchData) {
    const data = launchData;
    session((s) => s.setItem(SAVED_KEY, data));
    document.documentElement.dataset.telegram = '';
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
 * Inside Telegram (after `captureTelegramLaunch`): loads telegram-web-app.js in the background,
 * calls ready()/expand() and applies the Telegram theme. Sign-in does not wait for it: the
 * initData was already read from the launch URL. Outside Telegram it loads nothing.
 */
export async function initTelegram(): Promise<TelegramWebApp | null> {
  if (!launchData) return null;
  try {
    await loadScript(SCRIPT_URL, 8000);
  } catch {
    return null; // sign-in still works with the captured initData; only theme and haptics are lost
  }
  const wa = window.Telegram?.WebApp;
  if (!wa) return null;
  webApp = wa;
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
