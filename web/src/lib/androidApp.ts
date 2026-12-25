// The Android app (HQ360, a Trusted Web Activity) opens this site with ?app=android&pkg=<applicationId>.
// The page remembers that for the session, so that screens can show the one row that opens the app's own
// native setup screen ("Read payments from bank apps"). A browser tab or the installed web icon never sees it.
// The website cannot read the app's data and the app cannot read the website's: the only link is the intent
// address built below, which opens the app's own screen and carries nothing.

const KEY = 'hq360.androidApp';
/** A reverse-domain application id, as Android allows it. Anything else is ignored. */
const PKG = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/i;

interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** Reads the launch address once; remembers a valid app id for the rest of the session. */
export function detectAndroidApp(search: string, store?: Store): string | null {
  let pkg: string | null = null;
  try {
    const p = new URLSearchParams(search);
    const cand = p.get('pkg');
    if (p.get('app') === 'android' && cand && PKG.test(cand)) pkg = cand;
  } catch {
    /* a malformed address is just "not the app" */
  }
  try {
    if (pkg) store?.setItem(KEY, pkg);
    else pkg = store?.getItem(KEY) ?? null;
  } catch {
    /* storage can be blocked */
  }
  return pkg && PKG.test(pkg) ? pkg : null;
}

/** The Android app id when this page was opened from the app, else null. */
export function androidAppId(): string | null {
  if (typeof window === 'undefined') return null;
  let store: Store | undefined;
  try {
    store = window.sessionStorage;
  } catch {
    store = undefined;
  }
  return detectAndroidApp(window.location.search, store);
}

/** The address that opens the app's native setup screen (an Android intent: link; no data is carried). */
export function readerIntentUrl(pkg: string): string {
  return `intent://reader#Intent;scheme=hq360;package=${pkg};end`;
}
