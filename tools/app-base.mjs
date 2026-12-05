// Where tools/dev-login.mjs points its one-time sign-in link. The link carries a live token, so
// only the live app and local previews are allowed: a typo must not send it to someone else's host.
export const LIVE_APP_URL = 'https://aziz-turgunoff.github.io/hq/';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const LIVE_ORIGIN = new URL(LIVE_APP_URL).origin;

/** `{ url }` for an allowed base (query and hash stripped), or `{ error }`. Undefined → the live app. */
export function appBase(raw) {
  if (raw === undefined) return { url: LIVE_APP_URL };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { error: '--base needs an absolute URL, e.g. http://localhost:4173/hq/' };
  }
  if (u.username || u.password) return { error: '--base must not contain a user name or password.' };
  const local = LOCAL_HOSTS.has(u.hostname) && (u.protocol === 'http:' || u.protocol === 'https:');
  if (!local && u.origin !== LIVE_ORIGIN) {
    return { error: `--base must be http://localhost, http://127.0.0.1 or ${LIVE_ORIGIN} (got ${u.origin}).` };
  }
  u.search = '';
  u.hash = '';
  return { url: u.toString() };
}
