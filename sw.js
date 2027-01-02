// PWA shell/service worker.
// CACHE name is rewritten by tools/checks/build-id.mjs on every bump so sw.js
// bytes change per deploy and installed PWAs detect an update (N5 flow).
const CACHE = 'ogn-shell-270102b-live';
const MANIFEST_URL = './js/asset-manifest.json';

function isCodeAsset(pathname) {
  return /\.m?js$/i.test(pathname) || /\.css$/i.test(pathname);
}
function isVersioned(url) {
  return url.searchParams.has('v');
}

async function precache() {
  const cache = await caches.open(CACHE);
  // Always cache the app entry points.
  const base = ['./', './index.html', MANIFEST_URL];
  let versioned = [];
  try {
    const res = await fetch(MANIFEST_URL, { cache: 'no-store' });
    if (res.ok) {
      const copy = res.clone();
      const manifest = await res.json();
      const files = manifest && manifest.files && typeof manifest.files === 'object' ? manifest.files : {};
      versioned = Object.entries(files).map(([rel, hash]) => `./${rel}?v=${encodeURIComponent(hash)}`);
      // Cache the manifest too (offline/install reference).
      cache.put(MANIFEST_URL, copy).catch(() => {});
    }
  } catch (_) {
    // Manifest unavailable: fall back to bare URLs (network will fill cache).
    versioned = [
      './style.css', './js/app.js', './js/leaflet-heat.js', './js/tz-lookup.js',
      './manifest.json', './favicon.ico'
    ];
  }
  await Promise.allSettled([...base, ...versioned].map((u) => cache.add(u)));
}

self.addEventListener('install', (event) => {
  // N5: no unconditional skipWaiting — a deploy must never hijack an open tab
  // (mid-replay/follow reloads lose the session). The waiting worker activates
  // only when the user taps the update banner's Refresh (SKIP_WAITING message)
  // or on the next natural reload once the old worker has no clients left.
  event.waitUntil(precache());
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

  // Navigation: network-first, fall back to cached shell.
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
        if (!isAppNav) {
          const hit = await caches.match(req, { ignoreSearch: true });
          if (hit) return hit;
        }
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // Versioned same-origin static assets (content-hashed ?v=): cache-first.
  // The URL changes when content changes, so a cached hit is always correct and
  // revalidation is unnecessary — this is the fast repeat-boot path.
  if (sameOrigin && isVersioned(url) && (isCodeAsset(url.pathname) || req.destination === 'style' || req.destination === 'script' || req.destination === 'font' || req.destination === 'image' || req.destination === 'manifest')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
        return fresh;
      } catch (_) {
        // Fallback: try bare pathname for assets cached by an older SW.
        return (await cache.match(req, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // Asset manifest: network-first so a new deploy is discovered promptly.
  if (sameOrigin && url.pathname.endsWith('/js/asset-manifest.json')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const fresh = await fetch(req, { cache: 'no-store' });
        if (fresh && fresh.ok) cache.put(MANIFEST_URL, fresh.clone()).catch(() => {});
        return fresh;
      } catch (_) {
        return (await cache.match(MANIFEST_URL)) || (await cache.match(req, { ignoreSearch: true })) || Response.error();
      }
    })());
    return;
  }

  // Other same-origin static assets (guide screenshots, unversioned icons):
  // stale-while-revalidate. Cached copy answers instantly; refresh runs in the
  // background. ignoreSearch keeps old ?v=-less entries reachable.
  if (sameOrigin) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      const refresh = fetch(req).then((fresh) => {
        if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
        return fresh;
      }).catch(() => null);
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
