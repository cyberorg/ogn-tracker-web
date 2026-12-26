// Precache (N4): code assets are network-first, so CACHE only needs a bump
// when something in SHELL must reach *offline* users fresh — icons, manifest,
// or offline-fallback-critical files. Index/code changes do NOT require it.
const CACHE = 'ogn-shell-v343-live';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './js/app.js',
  './js/cine.js',
  './js/track-enrich.js',
  './js/comp.js',
  './js/comp-scoring.js',
  './js/globals.js',
  './js/geo.js',
  './js/utils.js',
  './js/wind-flow.js',
  './js/basemaps.js',
  './js/overlays.js',
  './js/map-controls.js',
  './js/bookmarks.js',
  './js/camera.js',
  './js/measure.js',
  './js/export.js',
  './js/mediabunny-1.66.8.js',
  './js/hud.js',
  './js/igc-store.js',
  './js/mobile-ui.js',
  './js/s3d-map.js',
  './js/s3d-markers.js',
  './js/markers.js',
  './js/airspace.js',
  './js/prefs.js',
  './js/popups.js',
  './js/alerts.js',
  './js/weather.js',
  './js/skewt.js',
  './js/radio.js',
  './js/live-data.js',
  './js/replay-ui.js',
  './js/aircraft-list.js',
  './js/profile-chart.js',
  './js/activity.js',
  './js/tracks.js',
  './js/navigation.js',
  './js/s3d-tracks.js',
  './js/s3d-volumes.js',
  './js/replay.js',
  './js/track-transport.js',
  './js/live-transport.js',
  './js/profile.js',
  './js/build-id.js',
  './js/s3d-models.js',
  './js/tz-lookup.js',
  './js/leaflet-heat.js',
  // F7: guide.html precached (27 KB) so the guide opens offline. Its
  // screenshots (23 MB) are deliberately NOT precached — they ride the
  // stale-while-revalidate path once viewed, which makes the guide fully
  // offline-capable after one online visit.
  './guide.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon-180.png'
];

self.addEventListener('install', (event) => {
  // N5: no unconditional skipWaiting — a deploy must never hijack an open tab
  // (mid-replay/follow reloads lose the session). The waiting worker activates
  // only when the user taps the update banner's Refresh (SKIP_WAITING message)
  // or on the next natural reload once the old worker has no clients left.
  // Precache per file (not atomic addAll): one unavailable asset (404 icon,
  // CDN hiccup) must not block the whole update; a missing entry just falls
  // back to network later.
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(SHELL.map((u) => cache.add(u)));
  })());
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

  // Navigation: network-first, fall back to the cached shell. Only a
  // successful navigation of the app entry may refresh the shell cache:
  // caching every navigation under './index.html' once let opening the
  // guide overwrite the app shell, so the next offline app load booted the
  // guide (or a 5xx error page).
  if (req.mode === 'navigate') {
    const scopePath = new URL(self.registration.scope).pathname;
    const isAppNav = url.pathname === scopePath || url.pathname.endsWith('/index.html');
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (isAppNav && fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put('./index.html', fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (_) {
        // Offline: serve the matching cached page when there is one (the
        // guide is precached), else the app shell.
        if (!isAppNav) {
          const hit = await caches.match(req, { ignoreSearch: true });
          if (hit) return hit;
        }
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // Mediabunny: cache-first (large, versioned, no need to re-download).
  if (sameOrigin && /mediabunny[^/]*\.m?js$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
        return fresh;
      } catch (_) { return Response.error(); }
    })());
    return;
  }

  // App code and styles: network-first so a fix lands on the next load even if
  // this worker is still running an older cache. Fall back to cache offline.
  // Classify by pathname as well as destination: Safari reports an EMPTY
  // destination for dynamic import(), so comp.js previously missed this
  // branch, fell through to stale-while-revalidate, and a fresh app.js ran
  // against a stale cached comp.js (blank, dead PWA until reinstall).
  const isCode = req.destination === 'script' || req.destination === 'style' || req.destination === 'worker' ||
    /\.m?js$/i.test(url.pathname) || /\.css$/i.test(url.pathname);
  if (sameOrigin && isCode) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        // no-store: bypass the HTTP heuristic cache too. Unstamped imports
        // (build-id.js, comp-scoring.js) otherwise stay stale for hours under
        // a plain network-first fetch (bare Last-Modified freshness on this
        // host), splitting a fresh stamped app.js from stale modules.
        const fresh = await fetch(req, { cache: 'no-store' });
        if (fresh && fresh.ok) {
          // One entry per file: the offline fallback matches with
          // ignoreSearch, so the bare pathname key is enough. Storing the
          // ?v=<mtime> URL as well grew the cache by a copy of every code
          // file on every deploy, forever.
          cache.put(new URL(url.pathname, self.location.origin).href, fresh.clone()).catch(() => {});
        }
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
        if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
        return fresh;
      }).catch(() => null);
      // Keep the worker alive until the revalidation write lands; without
      // waitUntil it is best-effort and can be dropped on termination.
      event.waitUntil(refresh);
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
