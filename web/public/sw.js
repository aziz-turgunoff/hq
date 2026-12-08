// HQ360 service worker: app shell only (spec §5.1: online-only, no offline queue).
// Never touches *.supabase.co or any other origin. The build (vite.config.ts) replaces the two
// placeholders with a content-derived version and the list of emitted JS/CSS files.
const VERSION = '__SW_VERSION__';
const PRECACHE = ['__SW_PRECACHE__'];
const PREFIX = 'hq360-';
const CACHE = PREFIX + VERSION;
const BASE = '/hq/';
const NAV_TIMEOUT_MS = 3000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Navigations are stored under the path alone: a query string (e.g. ?dev_token=) is never cached. */
function navKey(url) {
  return url.origin + url.pathname;
}

async function putOk(key, response) {
  if (!response || !response.ok || response.type === 'opaque') return;
  const cache = await caches.open(CACHE);
  await cache.put(key, response);
}

// Network first with a timeout, falling back to the cached shell so the app opens on a bad link.
async function navigation(event, url) {
  const network = fetch(event.request).then((res) => {
    if (res.ok) {
      const saving = putOk(navKey(url), res.clone());
      try {
        event.waitUntil(saving); // still within the event's lifetime unless the timeout already answered
      } catch {
        /* the cached shell already answered; the save still completes */
      }
    }
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, NAV_TIMEOUT_MS, null));
  const first = await Promise.race([network.catch(() => null), timeout]);
  if (first) return first;
  const cached = (await caches.match(navKey(url))) || (await caches.match(BASE));
  if (cached) return cached;
  return network; // nothing cached yet: wait for the network after all
}

// Hashed build assets never change: cache first, filled on first fetch.
async function asset(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  await putOk(request, res.clone());
  return res;
}

// Icons and manifest: serve the cached copy at once, refresh it in the background.
async function staleWhileRevalidate(event) {
  const cached = await caches.match(event.request);
  const refresh = fetch(event.request)
    .then((res) => putOk(event.request, res.clone()).then(() => res))
    .catch(() => null);
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  return (await refresh) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
  if (url.pathname === BASE + 'sw.js') return;
  // The OAuth consent forwarder must always come from the network, never from a cache.
  if (url.pathname.startsWith(BASE + 'oauth/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(navigation(event, url));
  } else if (url.pathname.startsWith(BASE + 'assets/')) {
    event.respondWith(asset(req));
  } else {
    event.respondWith(staleWhileRevalidate(event));
  }
});
