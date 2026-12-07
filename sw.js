const CACHE = 'ogn-shell-v326-igc';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './globals.js',
  './replay.js',
  './s3d-models.js',
  './tz-lookup.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon-180.png'
];

self.addEventListener('install', (event) => {
  // Activate this build immediately instead of waiting for every tab to close.
  // The old service worker used to keep serving its cached app.js/s3d-models.js
  // until then, so model fixes never appeared on a normal refresh.
  event.waitUntil(Promise.all([
    self.skipWaiting(),
    caches.open(CACHE).then((cache) => cache.addAll(SHELL))
  ]));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // Never cache live API/proxy data.
  if (sameOrigin && (url.pathname.endsWith('/ogn-proxy.php') || url.searchParams.has('action'))) {
    event.respondWith(fetch(req));
    return;
  }

  // Navigation: network-first, fall back to cached app shell.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(CACHE);
        cache.put('./index.html', fresh.clone());
        return fresh;
      } catch (_) {
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // App code and styles: network-first so a fix lands on the next load even if
  // this worker is still running an older cache. Fall back to cache offline.
  const isCode = req.destination === 'script' || req.destination === 'style' || req.destination === 'worker';
  if (sameOrigin && isCode) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch (_) {
        return (await cache.match(req, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // Other same-origin static assets (icons, guide screenshots, manifest):
  // stale-while-revalidate ignoring query (?v=). The cached copy answers
  // instantly while a fresh copy updates the cache in the background, so
  // changed images land on the next load without a cache-version bump.
  if (sameOrigin) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      const refresh = fetch(req).then((fresh) => {
        if (fresh && fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      }).catch(() => null);
      if (cached) return cached;
      try {
        return (await refresh) || Response.error();
      } catch (_) {
        return Response.error();
      }
    })());
    return;
  }

  // Cross-origin (CDN tiles/libs): pass through.
});
