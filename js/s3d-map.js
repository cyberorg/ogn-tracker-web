// 3D map terrain sampling and DEM caches: MapLibre terrain queries with
// retryable-miss caching, the Terrarium tile decoder behind AGL estimates, the
// marker footprint sampler, and the degraded/refresh/retry state machine.
// Extracted from app.js Dec 20 2026 as the first slice of the 3D engine split.
// initS3dMap(ctx) receives getters for the live 3D state; caches are exported
// back for the rest of the app and the G bridge.

import { s3dWrapLon, distMeters } from './geo.js';
import { positionMeasure3D, updateMeasureReadout, measureMode, addMeasurePoint } from './measure.js';

let ctx = null;
const $ = id => document.getElementById(id);

const AGL_DEM_ZOOM = 12;
const AGL_DEM_TILE_SIZE = 512;
const AGL_DEM_ERROR_TTL_MS = 60000;
const AGL_DEM_TILE_LIMIT = 200;
const AGL_DEM_MAX_INFLIGHT = 6;
let aglDemInFlight = 0;
const aglDemTiles = new Map(); // z/x/y -> { status, data, at, promise }

const S3D_TERRAIN_SAMPLE_MIN_M = 20;

const S3D_TERRAIN_SAMPLE_MAX_M = 120;

const S3D_TERRAIN_SINGLE_SAMPLE_MAX_ZOOM = 11;

let s3dTerrainRefreshRaf = null;

let s3dTerrainVersion = 0;

const S3D_TERRAIN_NULL_TTL_MS = 15000;
const S3D_GROUND_CACHE_MAX = 20000;
let s3dTerrainDegraded = false;
let s3dTerrainErrorNotifiedAtMs = 0;
let s3dTerrainRetryTimer = null;
// key -> { value, at }. A null value is a retryable miss, not a permanent result.
const s3dTerrainElevationCache = new Map();
// key -> { value, at } for the ground footprint under a marker.
// Keyed by terrain version, zoom bucket and sample count so DEM arrivals,
// zoom changes and the low-zoom gate invalidate it without clearing unrelated
// sample results.
const s3dGroundElevationCache = new Map();

// Terrain DEM queries are cached per coordinate. A null result is cached only
// briefly so a failed/late tile can recover without a page reload; real numbers
// stay cached until DEM tiles arrive or the style changes.
function s3dQueryTerrainElevation(lng, lat) {
  if (!ctx.map3d || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const now = Date.now();
  const cached = s3dTerrainElevationCache.get(key);
  if (cached && (cached.value != null || now - cached.at < S3D_TERRAIN_NULL_TTL_MS)) {
    return cached.value;
  }
  let value = null;
  try {
    const queried = ctx.map3d.queryTerrainElevation?.([lng, lat]);
    if (typeof queried === 'number' && Number.isFinite(queried)) value = queried;
  } catch (err) {}
  if (s3dTerrainElevationCache.size > 60000) {
    for (const [k, entry] of s3dTerrainElevationCache) {
      if (entry.value == null && now - entry.at >= S3D_TERRAIN_NULL_TTL_MS) {
        s3dTerrainElevationCache.delete(k);
      }
    }
    // Evict oldest half instead of clear-all: a volume build mid-flight must
    // not lose every cached sample and re-query the same points repeatedly.
    let excess = s3dTerrainElevationCache.size - 30000;
    for (const k of s3dTerrainElevationCache.keys()) { if (excess-- <= 0) break; s3dTerrainElevationCache.delete(k); }
  }
  s3dTerrainElevationCache.set(key, { value, at: now });
  if (value != null) s3dMarkTerrainRecovered();
  else s3dScheduleTerrainRetry();
  return value;
}

// Approximate AGL helpers. These decode the same Terrarium PNG tiles MapLibre
// uses for 3D terrain, so the 2D popup gets a terrain sample without a server
// endpoint or a second DEM source.
function aglTileCoord(lng, lat, zoom = AGL_DEM_ZOOM) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = clampedLat * Math.PI / 180;
  const xFloat = ((lng + 180) / 360) * n;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const x = Math.max(0, Math.min(n - 1, Math.floor(xFloat)));
  const y = Math.max(0, Math.min(n - 1, Math.floor(yFloat)));
  const px = Math.max(0, Math.min(AGL_DEM_TILE_SIZE - 1, Math.floor((xFloat - x) * AGL_DEM_TILE_SIZE)));
  const py = Math.max(0, Math.min(AGL_DEM_TILE_SIZE - 1, Math.floor((yFloat - y) * AGL_DEM_TILE_SIZE)));
  return { x, y, px, py, zoom, key: `${zoom}/${x}/${y}` };
}

function aglTerrariumHeight(data, px, py) {
  const i = (py * AGL_DEM_TILE_SIZE + px) * 4;
  return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
}

function aglPruneTileCache() {
  if (aglDemTiles.size <= AGL_DEM_TILE_LIMIT) return;
  for (const [key, entry] of aglDemTiles) {
    if (entry.promise) continue;
    aglDemTiles.delete(key);
    if (aglDemTiles.size <= AGL_DEM_TILE_LIMIT) break;
  }
}

function aglLoadTile(x, y, zoom, key) {
  const zNow = Number(ctx.map3d?.getZoom?.());
  if (Number.isFinite(zNow) && zNow <= 8) return null;
  const now = Date.now();
  const cached = aglDemTiles.get(key);
  if (cached?.status === 'ok' && cached.data) return cached.data;
  if (cached?.status === 'loading') return null;
  if (cached?.status === 'error' && now - cached.at < AGL_DEM_ERROR_TTL_MS) return null;
  if (aglDemInFlight >= AGL_DEM_MAX_INFLIGHT) return null;

  const entry = { status: 'loading', data: null, at: now, promise: null };
  aglDemTiles.set(key, entry);
  aglPruneTileCache();
  const url = ctx.MAP3D_DEM_URL()
    .replace('{z}', String(zoom))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
  aglDemInFlight++;
  entry.promise = fetch(url, { mode: 'cors' })
    .then(res => {
      if (!res.ok) throw new Error(`Terrarium tile ${res.status}`);
      return res.blob();
    })
    .then(async blob => {
      let drawable;
      try { drawable = await createImageBitmap(blob); }
      catch (_) {
        // Older Safari lacks createImageBitmap WebP decode; <img> covers it.
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
          drawable = img;
        } finally { URL.revokeObjectURL(url); }
      }
      const canvas = document.createElement('canvas');
      canvas.width = AGL_DEM_TILE_SIZE;
      canvas.height = AGL_DEM_TILE_SIZE;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(drawable, 0, 0);
      drawable.close?.();
      entry.data = ctx.getImageData(0, 0, AGL_DEM_TILE_SIZE, AGL_DEM_TILE_SIZE).data;
      entry.status = 'ok';
      entry.at = Date.now();
      entry.promise = null;
      ctx.refreshAglPopupsForTile(key);
      return entry.data;
    })
    .catch(() => {
      entry.data = null;
      entry.status = 'error';
      entry.at = Date.now();
      entry.promise = null;
      return null;
    })
    .finally(() => { aglDemInFlight = Math.max(0, aglDemInFlight - 1); });
  return null;
}

function aglGroundElevation(lng, lat) {
  const zNow = Number(ctx.map3d?.getZoom?.());
  if (Number.isFinite(zNow) && zNow <= 8) return null;
  const c = aglTileCoord(lng, lat);
  if (!c) return null;
  const tile = aglLoadTile(c.x, c.y, c.zoom, c.key);
  if (tile) return aglTerrariumHeight(tile, c.px, c.py);
  if (ctx.map3dActive() && ctx.map3dReady) {
    const queried = s3dQueryTerrainElevation(lng, lat);
    if (Number.isFinite(queried)) return queried;
  }
  return null;
}

// Half-zoom buckets keep the sampled footprint stable enough to cache while
// still matching the visible marker size as the camera zooms.
function s3dTerrainZoomBucket() {
  const zoom = Number.isFinite(ctx.map3d?.getZoom?.()) ? ctx.map3d.getZoom() : 14;
  return Math.round(zoom * 2) / 2;
}

function s3dTerrainSingleSample() {
  const zoom = Number.isFinite(ctx.map3d?.getZoom?.()) ? ctx.map3d.getZoom() : 14;
  return zoom < S3D_TERRAIN_SINGLE_SAMPLE_MAX_ZOOM;
}

// The aircraft model is a fixed screen-space size, so its ground footprint grows as
// the map zooms out. Cap the sample radius to keep low-zoom markers reasonable.
function s3dTerrainSampleRadiusM(lat) {
  const metersPerPixel = 40075016.686 * Math.cos(lat * Math.PI / 180) /
    (512 * Math.pow(2, s3dTerrainZoomBucket()));
  return Math.min(S3D_TERRAIN_SAMPLE_MAX_M,
    Math.max(S3D_TERRAIN_SAMPLE_MIN_M, metersPerPixel * ctx.S3D_ARROW_PX() * 0.5));
}

// Exact DEM height at the point. Markers/aircraft use this (no footprint max),
// so they sit at the true ground instead of being lifted by a nearby peak.
// Cache by coordinate, zoom bucket and terrain version; null stays retryable.
// Key rounds to 4dp (~11 m cells): moving aircraft otherwise miss the cache
// on every poll as their coordinates change by metres. The footprint-max
// variant below (safety decisions) keeps full precision.
function s3dTerrainMaxM(lng, lat) {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}|1|${s3dTerrainZoomBucket()}|${s3dTerrainVersion}`;
  const now = Date.now();
  const cached = s3dGroundElevationCache.get(key);
  if (cached && (cached.value != null || now - cached.at < S3D_TERRAIN_NULL_TTL_MS)) {
    return cached.value;
  }
  const value = s3dQueryTerrainElevation(lng, lat);
  const max = (value == null || !Number.isFinite(value)) ? null : value;
  if (s3dGroundElevationCache.size > S3D_GROUND_CACHE_MAX) {
    for (const [k, entry] of s3dGroundElevationCache) {
      if (entry.value == null && now - entry.at >= S3D_TERRAIN_NULL_TTL_MS) {
        s3dGroundElevationCache.delete(k);
      }
    }
    if (s3dGroundElevationCache.size > S3D_GROUND_CACHE_MAX) {
      let excess = s3dGroundElevationCache.size - Math.floor(S3D_GROUND_CACHE_MAX / 2);
      for (const k of s3dGroundElevationCache.keys()) { if (excess-- <= 0) break; s3dGroundElevationCache.delete(k); }
    }
  }
  s3dGroundElevationCache.set(key, { value: max, at: now });
  return max;
}

// Footprint max (5 samples over the marker footprint). Kept for decisions where
// missing a nearby ridge is worse than a small over-estimate: airspace floors,
// obstruction/fade sight lines and FPV fallbacks.
function s3dTerrainFootprintMaxM(lng, lat) {
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}|5|${s3dTerrainZoomBucket()}|${s3dTerrainVersion}`;
  const now = Date.now();
  const cached = s3dGroundElevationCache.get(key);
  if (cached && (cached.value != null || now - cached.at < S3D_TERRAIN_NULL_TTL_MS)) {
    return cached.value;
  }
  const radius = s3dTerrainSampleRadiusM(lat);
  const dLat = radius / 111320;
  const dLon = radius / (111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
  const clampLat = x => Math.max(-89.9, Math.min(89.9, x));
  const samples = [
    [lng, lat],
    [lng, clampLat(lat + dLat)],
    [lng, clampLat(lat - dLat)],
    [s3dWrapLon(lng + dLon), lat],
    [s3dWrapLon(lng - dLon), lat]
  ];
  let max = null;
  for (const [x, y] of samples) {
    const value = s3dQueryTerrainElevation(x, y);
    if (value == null || !Number.isFinite(value)) continue;
    max = max == null ? value : Math.max(max, value);
  }
  if (s3dGroundElevationCache.size > S3D_GROUND_CACHE_MAX) {
    for (const [k, entry] of s3dGroundElevationCache) {
      if (entry.value == null && now - entry.at >= S3D_TERRAIN_NULL_TTL_MS) {
        s3dGroundElevationCache.delete(k);
      }
    }
    if (s3dGroundElevationCache.size > S3D_GROUND_CACHE_MAX) {
      let excess = s3dGroundElevationCache.size - Math.floor(S3D_GROUND_CACHE_MAX / 2);
      for (const k of s3dGroundElevationCache.keys()) { if (excess-- <= 0) break; s3dGroundElevationCache.delete(k); }
    }
  }
  s3dGroundElevationCache.set(key, { value: max, at: now });
  return max;
}

// Visual altitude only. The real aircraft altitude in the popup/list is never
// changed, so a below-terrain fix is still reported honestly.
function s3dRenderAltitude(lng, lat, altMSL, clearance = ctx.S3D_MARKER_CLEARANCE_M(), noLift = false) {
  const alt = Number.isFinite(altMSL) ? Number(altMSL) : null;
  // FPV-followed aircraft: the eye is AT the aircraft altitude, so the model
  // must render at exactly that altitude — terrain-clearance lift would
  // float it above/below the eye as terrain varies underneath.
  if (noLift && alt != null) return alt;
  const ground = s3dTerrainMaxM(lng, lat);
  if (alt == null) return ground ?? 0;
  if (ground == null) return alt;
  return Math.max(alt, ground + clearance);
}

function s3dScheduleTerrainRefresh() {
  if (s3dTerrainRefreshRaf !== null) return;
  s3dTerrainRefreshRaf = requestAnimationFrame(() => {
    s3dTerrainRefreshRaf = null;
    ctx.s3dInvalidateTerrainCaches();
    ctx.s3dScheduleLabelUpdate();
    if (ctx.map3dActive() && !ctx.map3dPaused()) {
      ctx.sync3DTracks();
      positionMeasure3D();
      updateMeasureReadout();
      ctx.s3dScheduleVolumeTerrainRebuild();
    }
  });
}

// DEM tiles arrive in bursts. Debounce the sourcedata-driven refresh so one
// burst clears the elevation caches and rebuilds tracks only once.
const S3D_TERRAIN_REFRESH_DEBOUNCE_MS = 200;
let s3dTerrainRefreshTimer = null;
function s3dScheduleTerrainRefreshDebounced() {
  if (s3dTerrainRefreshTimer !== null) clearTimeout(s3dTerrainRefreshTimer);
  s3dTerrainRefreshTimer = setTimeout(() => {
    s3dTerrainRefreshTimer = null;
    s3dScheduleTerrainRefresh();
  }, S3D_TERRAIN_REFRESH_DEBOUNCE_MS);
}

// A null DEM sample used to stay cached forever. Expire retryable misses in the
// background so a late or recovered tile is picked up even on a static camera.
function s3dScheduleTerrainRetry() {
  if (s3dTerrainRetryTimer !== null || ctx.map3dPaused() || !ctx.map3dActive()) return;
  s3dTerrainRetryTimer = setTimeout(() => {
    s3dTerrainRetryTimer = null;
    if (ctx.map3dPaused() || !ctx.map3dActive()) return;
    const now = Date.now();
    let hasExpired = false;
    for (const [key, entry] of s3dTerrainElevationCache) {
      if (entry.value == null && now - entry.at >= S3D_TERRAIN_NULL_TTL_MS) {
        s3dTerrainElevationCache.delete(key);
        hasExpired = true;
      }
    }
    if (!hasExpired) return;
    s3dScheduleTerrainRefresh();
    s3dScheduleTerrainRetry();
  }, S3D_TERRAIN_NULL_TTL_MS + 250);
}

function s3dIsDemErrorEvent(e) {
  if (!e) return false;
  if (e.sourceId === ctx.S3D_DEM() || e.error?.sourceId === ctx.S3D_DEM()) return true;
  const text = [e.error?.message, e.error?.url, e.tile?.url, e.url]
    .filter(Boolean).map(String).join(' ');
  return /elevation-tiles-prod|terrain-tiles|mapterhorn|\bDEM\b/i.test(text);
}

function s3dMarkTerrainDegraded() {
  const now = Date.now();
  const shouldNotify = !s3dTerrainDegraded || now - s3dTerrainErrorNotifiedAtMs > 60000;
  s3dTerrainDegraded = true;
  if (shouldNotify) {
    s3dTerrainErrorNotifiedAtMs = now;
    if (ctx.map3dActive()) ctx.showToast('3D terrain unavailable — elevation is approximate', 3500);
  }
  // Drop retryable misses so a later tile load is picked up immediately.
  s3dScheduleTerrainRefresh();
  s3dScheduleTerrainRetry();
}

function s3dMarkTerrainRecovered() {
  if (!s3dTerrainDegraded) return;
  s3dTerrainDegraded = false;
  s3dTerrainErrorNotifiedAtMs = 0;
  if (s3dTerrainRetryTimer !== null) {
    clearTimeout(s3dTerrainRetryTimer);
    s3dTerrainRetryTimer = null;
  }
  if (ctx.map3dActive()) ctx.showToast('3D terrain restored', 2500);
  s3dScheduleTerrainRefresh();
}

// Terrain queries include the current exaggeration. Camera math needs the true
// DEM height and must bypass the elevation caches.
function rawTerrainElevation(lng, lat) {
  try {
    const q = ctx.map3d?.queryTerrainElevation?.([lng, lat]);
    if (!Number.isFinite(q)) return null;
    let ex = Number(ctx.map3d.getTerrain?.()?.exaggeration);
    if (!Number.isFinite(ex)) ex = 1;
    return q / (ex > 0.02 ? ex : 1);
  } catch (_) { return null; }
}

function rawTerrainMaxM(lng, lat) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const single = s3dTerrainSingleSample();
  const samples = [[lng, lat]];
  if (!single) {
    const radius = s3dTerrainSampleRadiusM(lat);
    const dLat = radius / 111320;
    const dLon = radius / (111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
    const clampLat = x => Math.max(-89.9, Math.min(89.9, x));
    samples.push(
      [lng, clampLat(lat + dLat)],
      [lng, clampLat(lat - dLat)],
      [s3dWrapLon(lng + dLon), lat],
      [s3dWrapLon(lng - dLon), lat]
    );
  }
  let max = null;
  for (const [x, y] of samples) {
    const e = rawTerrainElevation(x, y);
    if (e != null) max = max == null ? e : Math.max(max, e);
  }
  return max;
}

async function aglGroundElevationAsync(lng, lat) {
  const ready = aglGroundElevation(lng, lat);
  if (Number.isFinite(ready)) return ready;
  const c = aglTileCoord(lng, lat);
  if (!c) return null;
  const entry = aglDemTiles.get(c.key);
  if (entry?.promise) {
    await entry.promise;
    return aglGroundElevation(lng, lat);
  }
  return null;
}

/** Drop every cached terrain sample (the 3D invalidation also clears marker
 *  signatures, which stay app-owned). */
export function invalidateTerrainSamples() {
  if (s3dTerrainRefreshTimer !== null) {
    clearTimeout(s3dTerrainRefreshTimer);
    s3dTerrainRefreshTimer = null;
  }
  s3dTerrainVersion++;
  s3dTerrainElevationCache.clear();
  s3dGroundElevationCache.clear();
}

export function initS3dMap(c) { ctx = c; }

// The z<=3 imagery base is a masking layer for zoom-out holes: visible only
// while the map is moving (or until the first idle after a style swap), so
// idle frames on weak GPUs pay no extra draped-raster draw.
function s3dSetLowBaseVisible(show) {
  const m = ctx.map3d;
  if (!m || !m.getLayer?.('esri-low')) return;
  const want = show ? 'visible' : 'none';
  let cur = 'none';
  try { cur = m.getLayoutProperty('esri-low', 'visibility') || 'none'; } catch (err) {}
  if (cur === want) return;
  try { m.setLayoutProperty('esri-low', 'visibility', want); } catch (err) {}
}

// Parent-level prefetch: zoom-out holes happen because the coarser level's
// tiles were never requested while zoomed in (MapLibre only retains loaded
// descendants within maxOverzooming levels and only complete sets; the
// satellite raster source gets no parent preload, unlike terrain DEM).
// Warming the next level into the HTTP cache costs no GPU memory and makes
// the next zoom-out paint immediately. Runs only after a zoom-out settles,
// capped, deduped, and aborted by the next zoom gesture.
const S3D_PREFETCH_MAX_TILES = 48;
const S3D_PREFETCH_CONCURRENCY = 4;
const s3dPrefetched = new Set();
let s3dPrefetchAbort = null;
let s3dPrefetchPrevZoom = null;
let s3dPrefetchTimer = null;

function s3dCancelPrefetch() {
  if (s3dPrefetchTimer) { clearTimeout(s3dPrefetchTimer); s3dPrefetchTimer = null; }
  if (s3dPrefetchAbort) { s3dPrefetchAbort.abort(); s3dPrefetchAbort = null; }
}

function s3dPrefetchCoarserLevel() {
  const m = ctx.map3d;
  if (!m) return;
  if (!ctx.map3dActive() || ctx.map3dPaused()) return;
  if (navigator.connection?.saveData) return;
  const zoom = m.getZoom();
  if (!Number.isFinite(zoom) || zoom < 2) return;
  const level = Math.max(0, Math.floor(zoom) - 1);
  if (level > 12) return; // nothing new beyond the DEM native maxzoom
  const sources = (m.getStyle?.() || {}).sources || {};
  // The 3D Esri source is rewritten to the esrisat:// protocol, which plain
  // fetch() cannot resolve: warm the real https template instead.
  const imagery = sources.esri ? ctx.ESRI_SAT_TEMPLATE() : null;
  const dem = level <= 5 ? ctx.MAP3D_DEM_URL() : null;
  if (!imagery && !dem) return;
  const n = 2 ** level;
  const b = m.getBounds();
  const lonToX = lon => Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n)));
  const latToY = lat => {
    const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    const rad = clamped * Math.PI / 180;
    const y = (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n;
    return Math.min(n - 1, Math.max(0, Math.floor(y)));
  };
  const x0 = lonToX(b.getWest()), x1 = lonToX(b.getEast());
  const y0 = latToY(b.getNorth()), y1 = latToY(b.getSouth());
  const jobs = [];
  for (let x = x0; x <= x1 && jobs.length < S3D_PREFETCH_MAX_TILES; x++) {
    for (let y = y0; y <= y1 && jobs.length < S3D_PREFETCH_MAX_TILES; y++) {
      const key = `${level}/${x}/${y}`;
      if (s3dPrefetched.has(key)) continue;
      s3dPrefetched.add(key);
      // Imagery loads as an <img> in MapLibre: no-cors matches that and an
      // opaque response still populates the HTTP cache. DEM is fetched with
      // CORS by MapLibre, so warm it the same way.
      if (imagery) jobs.push({ url: imagery.replace('{z}', level).replace('{x}', x).replace('{y}', y), mode: 'no-cors' });
      if (dem) jobs.push({ url: dem.replace('{z}', level).replace('{x}', x).replace('{y}', y), mode: 'cors' });
    }
  }
  if (s3dPrefetched.size > 4000) s3dPrefetched.clear();
  if (!jobs.length) return;
  const ctl = new AbortController();
  s3dPrefetchAbort = ctl;
  let idx = 0;
  const worker = async () => {
    while (idx < jobs.length && !ctl.signal.aborted) {
      const job = jobs[idx++];
      try { await fetch(job.url, { signal: ctl.signal, mode: job.mode }); } catch (err) {}
    }
  };
  Promise.allSettled(Array.from({ length: Math.min(S3D_PREFETCH_CONCURRENCY, jobs.length) }, worker))
    .then(() => { if (s3dPrefetchAbort === ctl) s3dPrefetchAbort = null; });
}

// Replay corridor prefetch: a replay knows the subject's whole track up front,
// so the levels the follow/chase camera will use can be warmed into the HTTP
// cache while the playhead is still minutes behind. Same mechanism as the
// parent prefetch above (opaque no-cors imagery responses populate the cache;
// MapLibre later reuses them), driven by the track instead of a zoom-out.
// Best-effort: capped, deduped through the shared set, aborted when the replay
// ends or the track changes, and skipped on metered/slow links. Field pilots
// and cine tour hops to other subjects are not covered (their tracks are not
// all known ahead); low zooms for whole-task frames are cheap parents anyway.
const S3D_CORRIDOR_MAX_TILES = 900;
const S3D_CORRIDOR_CONCURRENCY = 3;
const S3D_CORRIDOR_PAD_M = 1200;          // camera corridor half-width around the track
const S3D_CORRIDOR_STEP_M = 400;          // track sampling for the tile walk
const S3D_CORRIDOR_LEVELS = [13, 14, 15]; // framing zooms of the 3D follow camera
const S3D_CORRIDOR_DEM_LEVEL = 12;        // Mapterhorn native maxzoom
// Corridor prefetch state: one object per variant (live replay / export).
// The replay variant never disturbs the live one and vice versa.
function makeCorridorState() {
  return { abort: null, key: '', fingerprint: '', buckets: [], jobs: { total: 0, done: 0 } };
}
const s3dCorridorState = makeCorridorState();
const s3dExportState = makeCorridorState();
// Exported live view of the replay variant's job counters (mutated in place).
const s3dCorridorJobs = s3dCorridorState.jobs;
const S3D_CORRIDOR_EXPORT_MAX_TILES = 4000;

function cancelCorridorState(st) {
  if (st.abort) { st.abort.abort(); st.abort = null; }
  st.key = '';
  st.buckets = [];
  st.fingerprint = '';
}

function s3dCancelReplayCorridor() {
  cancelCorridorState(s3dCorridorState);
}

const s3dCorridorTile = (level, lat, lon) => {
  const n = 2 ** level;
  const rad = Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI / 180;
  return {
    x: Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n))),
    y: Math.min(n - 1, Math.max(0, Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n)))
  };
};

const S3D_CORRIDOR_BUCKET_MS = 120000; // content-time bucket for ready-frontier queries
// Per-bucket fetch state for the current corridor (parallel to its buckets):
// [{startMs, demTotal, demDone, imgTotal, imgDone}]. Reset on cancel/re-key.

// Decimated track walk grouped into content-time buckets. Points may be
// {lat, lon, tsMs} objects or [lat, lon, alt, tsSec] arrays; points without
// timestamps land in a single startMs=null bucket. Bucket = floor(ts/bucketMs).
function corridorBuckets(points, bucketMs = S3D_CORRIDOR_BUCKET_MS) {
  if (!Array.isArray(points)) return [];
  const tsOf = pt => Array.isArray(pt)
    ? (Number.isFinite(pt[3]) ? pt[3] * 1000 : null)
    : (Number.isFinite(pt?.tsMs) ? pt.tsMs : (Number.isFinite(pt?.ts) ? pt.ts * 1000 : null));
  const stepDeg = S3D_CORRIDOR_STEP_M / 111320;
  const byStart = new Map();
  let lastPt = null;
  for (const raw of points) {
    const pt = Array.isArray(raw) ? { lat: raw[0], lon: raw[1] } : { lat: raw?.lat, lon: raw?.lon };
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) continue;
    if (lastPt && Math.abs(pt.lat - lastPt.lat) + Math.abs(pt.lon - lastPt.lon) < stepDeg) continue;
    lastPt = pt;
    const tsMs = tsOf(raw);
    const startMs = tsMs == null ? null : Math.floor(tsMs / bucketMs) * bucketMs;
    if (!byStart.has(startMs)) byStart.set(startMs, { startMs, pts: [] });
    byStart.get(startMs).pts.push({ lat: pt.lat, lon: pt.lon, tsMs });
  }
  // Buckets span the track's whole time range even where the decimated walk
  // has no point (tight circling: one walk point covers 400 m+ of pads, so
  // empty buckets ride on neighbours' tiles and are ready by definition).
  let minTs = Infinity, maxTs = -Infinity;
  for (const raw of points) {
    const tsMs = tsOf(raw);
    if (tsMs != null) { if (tsMs < minTs) minTs = tsMs; if (tsMs > maxTs) maxTs = tsMs; }
  }
  if (Number.isFinite(minTs) && Number.isFinite(maxTs)) {
    for (let s = Math.floor(minTs / bucketMs) * bucketMs; s <= Math.floor(maxTs / bucketMs) * bucketMs; s += bucketMs) {
      if (!byStart.has(s)) byStart.set(s, { startMs: s, pts: [] });
    }
  }
  return [...byStart.values()].sort((a, b) => (a.startMs ?? -Infinity) - (b.startMs ?? -Infinity));
}

function corridorFingerprint(points) {
  const ll = pt => Array.isArray(pt) ? { lat: pt[0], lon: pt[1] } : { lat: pt?.lat, lon: pt?.lon };
  const first = ll(points[0]), last = ll(points[points.length - 1]);
  return `${points.length}:${first.lat?.toFixed(4)},${first.lon?.toFixed(4)}:${last.lat?.toFixed(4)},${last.lon?.toFixed(4)}`;
}

// True when every bucket overlapping [tsMs, tsMs+aheadMs] has its DEM tiles.
// Fingerprint mismatch (different track than the running prefetch) -> false.
function s3dCorridorReadyAt(points, tsMs, aheadMs = S3D_CORRIDOR_BUCKET_MS) {
  const st = s3dCorridorState;
  if (!Array.isArray(points) || points.length < 2 || !st.buckets.length) return false;
  if (corridorFingerprint(points) !== st.fingerprint) return false;
  const end = tsMs + aheadMs;
  for (const b of st.buckets) {
    const overlaps = b.startMs == null || (b.startMs < end && b.startMs + S3D_CORRIDOR_BUCKET_MS > tsMs);
    if (overlaps && b.demTotal > 0 && b.demDone < b.demTotal) return false;
  }
  return true;
}

// Furthest content time (ms) terrain is DEM-ready through, scanning forward
// from tsMs: the end of the last consecutive ready bucket, or the start of
// the first not-ready bucket (>= tsMs; tsMs itself when its bucket is not
// ready). Fingerprint mismatch / no state -> tsMs (no advance granted).
function s3dCorridorReadyThrough(points, tsMs) {
  const st = s3dCorridorState;
  if (!Array.isArray(points) || points.length < 2 || !st.buckets.length) return tsMs;
  if (corridorFingerprint(points) !== st.fingerprint) return tsMs;
  let through = tsMs;
  for (const b of st.buckets) {
    if (b.startMs == null) {
      if (b.demTotal > 0 && b.demDone < b.demTotal) return through;
      return Infinity;
    }
    if (b.startMs + S3D_CORRIDOR_BUCKET_MS <= tsMs) continue; // entirely behind
    if (b.demTotal > 0 && b.demDone < b.demTotal) return b.startMs <= tsMs ? tsMs : Math.max(through, b.startMs);
    through = Math.max(through, b.startMs + S3D_CORRIDOR_BUCKET_MS);
  }
  return through;
}

// Shared corridor prefetch. Replay variant: best-effort with link checks and
// the small cap. Export variant (skipLinkChecks): user explicitly asked for
// the export, higher cap, own state/abort so it never disturbs the live one.
function prefetchCorridor(points, st, { maxTiles, tkeyPrefix, keySuffix, skipLinkChecks }) {
  const m = ctx.map3d;
  if (!m) return;
  let eff = '';
  if (!skipLinkChecks) {
    if (!ctx.map3dActive() || ctx.map3dPaused()) return;
    if (navigator.connection?.saveData) return;
    eff = navigator.connection?.effectiveType || '';
    if (eff === 'slow-2g' || eff === '2g') return;
  }
  if (!Array.isArray(points) || points.length < 2) return;
  const sources = (m.getStyle?.() || {}).sources || {};
  const imagery = sources.esri ? ctx.ESRI_SAT_TEMPLATE() : null;
  const dem = ctx.MAP3D_DEM_URL();
  if (!imagery && !dem) return;
  // Same corridor + same sources -> same jobs: key on the ends, the count and
  // which sources were available (a base-style swap to satellite later must be
  // able to add the imagery pass; the shared dedupe set skips repeats).
  // Track points come as {lat, lon, ...} objects (IGC) or [lat, lon, ...]
  // arrays (server tracks): normalise once.
  const fingerprint = corridorFingerprint(points);
  // Decimate to a fixed spacing (local metres) grouped into content-time
  // buckets: a 100 km flight walks a few hundred samples, not tens of
  // thousands of fixes, and readiness can be queried per bucket ahead.
  const buckets = corridorBuckets(points);
  if (!buckets.length) return;
  const key = `${fingerprint}:${imagery ? 'i' : ''}${dem ? 'd' : ''}:b${buckets.length}${keySuffix}`;
  if (key === st.key) return;
  cancelCorridorState(st);
  st.key = key;
  st.fingerprint = fingerprint;
  st.buckets = buckets.map(b => ({ startMs: b.startMs, demTotal: 0, demDone: 0, imgTotal: 0, imgDone: 0 }));
  const jobs = [];
  const pushBox = (level, pt, urlTemplate, mode, cap, bucketIdx, kind) => {
    const bst = st.buckets[bucketIdx];
    const dLat = S3D_CORRIDOR_PAD_M / 111320;
    const dLon = S3D_CORRIDOR_PAD_M / (111320 * Math.max(0.1, Math.cos(pt.lat * Math.PI / 180)));
    const a = s3dCorridorTile(level, pt.lat - dLat, pt.lon - dLon);
    const b = s3dCorridorTile(level, pt.lat + dLat, pt.lon + dLon);
    // Mercator y DECREASES as latitude rises: normalise the box range.
    const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
    for (let x = a.x; x <= b.x; x++) {
      for (let y = y0; y <= y1; y++) {
        // Count every examined tile BEFORE the cap check (review I9): tiles
        // skipped at the cap must stay un-ready, never silently "done".
        if (bst) { if (kind === 'dem') bst.demTotal++; else bst.imgTotal++; }
        if (jobs.length >= cap) continue;
        const tkey = `${tkeyPrefix}${level}/${x}/${y}`;
        if (s3dPrefetched.has(tkey)) { if (bst) { if (kind === 'dem') bst.demDone++; else bst.imgDone++; } continue; }
        s3dPrefetched.add(tkey);
        jobs.push({ url: urlTemplate.replace('{z}', level).replace('{x}', x).replace('{y}', y), mode, bucketIdx, kind });
      }
    }
  };
  // DEM first (terrain mesh + camera elevation, cheap at z12), then imagery
  // levels ascending - wide framings are the first warmed. Buckets ascend in
  // content time so the playhead's neighbourhood warms first.
  buckets.forEach((bucket, bi) => {
    if (dem) for (const pt of bucket.pts) pushBox(S3D_CORRIDOR_DEM_LEVEL, pt, dem, 'cors', maxTiles, bi, 'dem');
  });
  if (imagery) {
    for (const level of S3D_CORRIDOR_LEVELS) {
      for (let bi = 0; bi < buckets.length; bi++) {
        if (jobs.length >= maxTiles) break;
        for (const pt of buckets[bi].pts) pushBox(level, pt, imagery, 'no-cors', maxTiles, bi, 'img');
      }
    }
  }
  if (s3dPrefetched.size > 8000) s3dPrefetched.clear();
  st.jobs.total = jobs.length; st.jobs.done = 0;
  if (!jobs.length) return;
  const ctl = new AbortController();
  st.abort = ctl;
  let idx = 0;
  const conc = skipLinkChecks ? 3 : (eff.endsWith('3g') ? 2 : S3D_CORRIDOR_CONCURRENCY);
  const worker = async () => {
    while (idx < jobs.length && !ctl.signal.aborted) {
      const job = jobs[idx++];
      let fetched = false;
      try {
        const res = await fetch(job.url, { signal: ctl.signal, mode: job.mode });
        // Opaque (no-cors) responses report ok=false even on success; only
        // CORS DEM responses can be verified. Aborts/failures stay not-done.
        fetched = job.mode === 'no-cors' || !res || res.ok;
      } catch (err) { fetched = false; }
      if (!fetched) continue;
      st.jobs.done++;
      const bst = st.buckets[job.bucketIdx];
      if (bst) { if (job.kind === 'dem') bst.demDone++; else bst.imgDone++; }
    }
  };
  Promise.allSettled(Array.from({ length: Math.min(conc, jobs.length) }, worker))
    .then(() => { if (st.abort === ctl) st.abort = null; });
}

function s3dPrefetchReplayCorridor(points) {
  prefetchCorridor(points, s3dCorridorState, { maxTiles: S3D_CORRIDOR_MAX_TILES, tkeyPrefix: '', keySuffix: '', skipLinkChecks: false });
}

// --- Export corridor pre-warm -------------------------------------------------
// Video-export variant of the corridor prefetch: no connection/saveData
// checks (the user explicitly asked for this export), a higher tile cap, and
// its own abort/state so it never disturbs the live corridor prefetch. The
// caller must ensure map3d is active (we reuse the live instance). Fetch
// jobs are fire-and-forget; readiness is polled via s3dExportTilesReady.
export function s3dCancelExportCorridor() {
  cancelCorridorState(s3dExportState);
}

export function s3dPrefetchExportCorridor(points) {
  prefetchCorridor(points, s3dExportState, { maxTiles: S3D_CORRIDOR_EXPORT_MAX_TILES, tkeyPrefix: 'exp/', keySuffix: ':export', skipLinkChecks: true });
}

// True when every DEM bucket for the export corridor is fully fetched.
// Imagery is best-effort (DEM is the hard requirement for terrain rendering).
export function s3dExportTilesReady(points) {
  const st = s3dExportState;
  if (!Array.isArray(points) || points.length < 2 || !st.buckets.length) return false;
  if (corridorFingerprint(points) !== st.fingerprint) return false;
  for (const b of st.buckets) {
    if (b.demTotal > 0 && b.demDone < b.demTotal) return false;
  }
  return true;
}

export function s3dExportDebugState() {
  const st = s3dExportState;
  return { key: st.key, jobs: { ...st.jobs }, buckets: st.buckets.map(b => ({ ...b })) };
}

export { s3dPrefetchReplayCorridor, s3dCancelReplayCorridor, s3dCorridorJobs, corridorBuckets, s3dCorridorReadyAt, s3dCorridorReadyThrough, S3D_CORRIDOR_BUCKET_MS };
// Diagnostics snapshot (bucket counters never otherwise leave the module).
export function s3dCorridorDebugState() {
  const st = s3dCorridorState;
  return { key: st.key, jobs: { ...st.jobs }, buckets: st.buckets.map(b => ({ ...b })) };
}

function setup3DLayers() {
  // The initial load handler and a base-style swap can both finish after the
  // first 3D activation; add the custom sources only once per style.
  ctx.apply3DProjectionAndSky();
  s3dSetLowBaseVisible(true);
  ctx.s3dInvalidateTerrainCaches();
  cancelTerrainRetry();
  if (ctx.map3d.getSource(ctx.S3D_DEM())) return;
  ctx.s3dArrowLayer = null;
  ctx.map3d.addSource(ctx.S3D_DEM(), {
    type: 'raster-dem',
    tiles: [ctx.MAP3D_DEM_URL()],
    encoding: 'terrarium',
    // Declared 256 despite Mapterhorn's 512px images: MapLibre sizes its
    // per-tile render-to-texture targets from the DECLARED tileSize
    // (x2^deltaZoom x qualityFactor), so declaring 512 quadrupled resident
    // GPU memory in the DEM tile cache and killed weak GPUs on pitch
    // (freeze/exit, Dec 16). The terrain mesh is a fixed 128x128 grid per
    // tile regardless, so 256 costs only slightly more tiles.
    tileSize: 256,
    maxzoom: 12,
    attribution: 'Terrain &copy; <a href="https://mapterhorn.com/attribution">Mapterhorn</a>'
  });
  for (const id of [ctx.S3D_TRACKS(), ctx.S3D_STATION_RANGE(), ctx.S3D_CURTAINS(), ctx.S3D_AIRSPACE(), ctx.S3D_TASK(), ctx.S3D_THERMALS(), ctx.S3D_WIND(), ctx.S3D_REPLAY_TRACK(), ctx.S3D_REPLAY_PROGRESS(), ctx.S3D_MARKERS()]) {
    ctx.map3d.addSource(id, { type: 'geojson', data: ctx.S3D_EMPTY_FC() });
  }
  ctx.map3d.addSource(ctx.S3D_BULK(), {
    type: 'geojson',
    data: ctx.S3D_EMPTY_FC(),
    cluster: true,
    clusterRadius: 50,
    clusterMaxZoom: ctx.S3D_BULK_CLUSTER_MAX_ZOOM()
  });
  {
    const _z = Number(ctx.map3d.getZoom?.());
    const wantTerrain = !(Number.isFinite(_z) && _z <= 6);
    ctx.map3d.setTerrain(wantTerrain ? { source: ctx.S3D_DEM() } : null);
  }
  ctx.syncClouds3D();
  ctx.syncRadar3D();

  ctx.map3d.addLayer({
    id: 'ogn-3d-thermals-heat', type: 'heatmap', source: ctx.S3D_THERMALS(),
    paint: {
      'heatmap-weight': ['coalesce', ['get', 'intensity'], 0.5],
      'heatmap-intensity': 1.1,
      'heatmap-radius': 18,
      'heatmap-opacity': 0.65,
      'heatmap-color': [
        'interpolate', ['linear'], ['heatmap-density'],
        0, 'rgba(56,189,248,0)',
        0.2, '#38bdf8',
        0.5, ctx.THEME().yellow,
        0.8, '#f97316',
        1.0, '#ef4444'
      ]
    }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-airspace-fill', type: 'fill', source: ctx.S3D_AIRSPACE(),
    paint: { 'fill-color': ['coalesce', ['get', '__color'], ctx.THEME().yellow], 'fill-opacity': 0.12 }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-airspace-line', type: 'line', source: ctx.S3D_AIRSPACE(),
    paint: { 'line-color': ['coalesce', ['get', '__color'], ctx.THEME().yellow], 'line-width': 2, 'line-opacity': 0.7 }
  });
  // Task: cylinders are the ONLY geometry allowed to fill. Course legs must
  // stay hollow even when the route closes back on itself — a MapLibre fill
  // layer otherwise shades the enclosed loop.
  ctx.map3d.addLayer({
    id: 'ogn-3d-task-fill', type: 'fill', source: ctx.S3D_TASK(),
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': ['coalesce', ['get', '__color'], '#22c55e'], 'fill-opacity': 0.18 }
  });
  // Cylinder outlines stay solid.
  ctx.map3d.addLayer({
    id: 'ogn-3d-task-line', type: 'line', source: ctx.S3D_TASK(),
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'line-color': ['coalesce', ['get', '__color'], '#22c55e'], 'line-width': 2, 'line-opacity': 0.9 }
  });
  // Legs (course): dashed, so a closed loop reads as a route, not an area.
  ctx.map3d.addLayer({
    id: 'ogn-3d-task-course', type: 'line', source: ctx.S3D_TASK(),
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: {
      'line-color': ['coalesce', ['get', '__color'], '#38bdf8'],
      'line-width': 2.4,
      'line-opacity': 0.95,
      'line-dasharray': [3, 2]
    }
  });
  // Direction-of-flight arrows, one per route segment midpoint, rotated to the
  // next turnpoint's bearing (the `arrow` Point features of taskToGeoJSON).
  if (!ctx.map3d.hasImage('ogn-task-arrow')) {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 32;
    const g = c.getContext('2d');
    g.translate(16, 16);
    g.beginPath();
    g.moveTo(0, -12); g.lineTo(8.5, 10); g.lineTo(0, 5); g.lineTo(-8.5, 10);
    g.closePath();
    g.fillStyle = '#38bdf8';
    g.strokeStyle = 'rgba(8,15,22,.9)';
    g.lineWidth = 2;
    g.fill(); g.stroke();
    ctx.map3d.addImage('ogn-task-arrow', g.getImageData(0, 0, 32, 32));
  }
  ctx.map3d.addLayer({
    id: 'ogn-3d-task-arrow', type: 'symbol', source: ctx.S3D_TASK(),
    filter: ['==', ['get', '__featureType'], 'arrow'],
    layout: {
      'icon-image': 'ogn-task-arrow',
      'icon-rotate': ['get', '__bearingDeg'],
      'icon-rotation-alignment': 'map',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.55, 12, 0.8, 15, 1],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
  // TP diamonds (native symbols, icons rasterised by s3dEnsureTaskPointImage
  // from comp.js): placed with the other task layers, i.e. BELOW the track
  // lines, bulk clusters and the custom Three.js aircraft layer added later —
  // turnpoint markers must never draw over aircraft or tracks (Dec 2026).
  ctx.map3d.addLayer({
    id: 'ogn-3d-task-point', type: 'symbol', source: ctx.S3D_TASK(),
    filter: ['==', ['get', '__featureType'], 'point'],
    layout: {
      'icon-image': ['get', '__icon'],
      'icon-anchor': 'center',
      'icon-size': 0.5,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
  // Bulk/cluster zoom task spots: one coloured circle per visible task (the
  // ctx.S3D_TASK() source carries only bulkspot features while bulk is active;
  // the count text is a DOM label, like the bulk cluster counts).
  ctx.map3d.addLayer({
    id: 'ogn-3d-task-bulk', type: 'circle', source: ctx.S3D_TASK(),
    filter: ['==', ['get', '__featureType'], 'bulkspot'],
    paint: {
      'circle-radius': 11,
      'circle-color': ['coalesce', ['get', '__color'], '#38bdf8'],
      'circle-opacity': 0.95,
      'circle-stroke-width': 2,
      'circle-stroke-color': ctx.THEME().bg,
      'circle-stroke-opacity': 0.95
    }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-wind-fill', type: 'fill', source: ctx.S3D_WIND(),
    paint: { 'fill-color': ['coalesce', ['get', 'fillColor'], ctx.THEME().accent], 'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.07] }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-wind-line', type: 'line', source: ctx.S3D_WIND(),
    paint: {
      'line-color': ['coalesce', ['get', 'lineColor'], ctx.THEME().accent],
      'line-width': ['coalesce', ['get', 'lineWidth'], 1.2],
      'line-opacity': ['coalesce', ['get', 'lineOpacity'], 0.55]
    }
  });
  // Fallback station reception circle / farthest-heard line for browsers
  // without the three.js custom layer. The custom layer draws these instead.
  ctx.map3d.addLayer({
    id: 'ogn-3d-station-range-line', type: 'line', source: ctx.S3D_STATION_RANGE(),
    paint: {
      'line-color': ['coalesce', ['get', 'color'], ctx.THEME().accent],
      'line-width': 2,
      'line-opacity': 0.8,
      'line-dasharray': [3, 3]
    }
  });
  // Ground track: the track path drawn ON the terrain by MapLibre's own drape
  // (a native line over lng/lat only - no altitude sampling, so it cannot move
  // with zoom/pan or DEM LOD changes). Fed from s3d-tracks.js; kept below the
  // track lines.
  // Colour: the old Three.js shadow was a ShaderMaterial writing LINEAR-space
  // values into an sRGB framebuffer, so its declared #2a3a4a displayed as
  // #060b11 (near-black navy). MapLibre composites in sRGB, so the literal
  // value is used here to keep the exact previous on-screen colour.
  ctx.map3d.addSource('ogn-3d-ground-track', { type: 'geojson', data: ctx.S3D_EMPTY_FC() });
  ctx.map3d.addLayer({
    id: 'ogn-3d-ground-track-line', type: 'line', source: 'ogn-3d-ground-track',
    paint: { 'line-color': '#060b11', 'line-width': 1.5, 'line-opacity': 1 }
  });
  // Moving tail of the ground track: the body above is flushed at ~10 Hz (the
  // worker re-indexes whole lines on every setData), so its end lagged the
  // gliding ground dot at high replay speed. This tiny source carries only the
  // short segment from the body's tip to the dot, refreshed per frame.
  ctx.map3d.addSource('ogn-3d-ground-track-head', { type: 'geojson', data: ctx.S3D_EMPTY_FC() });
  ctx.map3d.addLayer({
    id: 'ogn-3d-ground-track-head-line', type: 'line', source: 'ogn-3d-ground-track-head',
    paint: { 'line-color': '#060b11', 'line-width': 1.5, 'line-opacity': 1 }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-track-line', type: 'line', source: ctx.S3D_TRACKS(),
    paint: {
      'line-color': ['coalesce', ['get', 'color'], ctx.THEME().accent],
      'line-width': ctx.S3D_TRACK_PX(),
      'line-opacity': 0.95
    }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-replay-track-line', type: 'line', source: ctx.S3D_REPLAY_TRACK(),
    paint: {
      'line-color': ['coalesce', ['get', 'color'], ctx.THEME().accent],
      'line-width': ctx.S3D_TRACK_PX(),
      'line-opacity': 0.5
    }
  });
  ctx.map3d.addLayer({
    id: 'ogn-3d-replay-progress-line', type: 'line', source: ctx.S3D_REPLAY_PROGRESS(),
    paint: {
      'line-color': ['coalesce', ['get', 'color'], ctx.THEME().accent],
      'line-width': ctx.S3D_PROGRESS_PX(),
      'line-opacity': 0.98
    }
  });
  // Low-zoom bulk aircraft: native clustered circles replace hundreds of DOM
  // markers. Individual points stay tiny; clusters grow with their count.
  // A bad paint/layout expression must not abort the rest of this style's
  // layers (ground circles and the custom 3D arrow layer come next).
  try {
    ctx.map3d.addLayer({
      id: 'ogn-3d-bulk-points', type: 'circle', source: ctx.S3D_BULK(),
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': 4,
        'circle-color': ['coalesce', ['get', 'color'], ctx.THEME().accent],
        'circle-opacity': 0.9,
        'circle-stroke-width': 1,
        'circle-stroke-color': ctx.THEME().bg,
        'circle-stroke-opacity': 0.9
      }
    });
    ctx.map3d.addLayer({
      id: 'ogn-3d-bulk-clusters', type: 'circle', source: ctx.S3D_BULK(),
      filter: ['has', 'point_count'],
      paint: {
        'circle-radius': ['step', ['get', 'point_count'], 10, 10, 13, 25, 16, 50, 21],
        'circle-color': ctx.THEME().yellow,
        'circle-opacity': 0.92,
        'circle-stroke-width': 2,
        'circle-stroke-color': ctx.THEME().bg,
        'circle-stroke-opacity': 0.95
      }
    });
    // No symbol/count layer here: an external glyph dependency can leave the
    // whole style unloaded (and therefore every native layer invisible).
  } catch (err) {
    console.warn('3D bulk cluster layers could not be added:', err);
  }
  ctx.map3d.addLayer({
    id: 'ogn-3d-marker-ground', type: 'circle', source: ctx.S3D_MARKERS(),
    filter: ['==', ['get', 'role'], 'ground'],
    paint: {
      'circle-radius': 4,
      'circle-color': ['coalesce', ['get', 'color'], ctx.THEME().accent],
      'circle-opacity': 0.35,
      'circle-stroke-width': 1,
      'circle-stroke-color': '#0b121a',
      'circle-stroke-opacity': 0.8
    }
  });
  // Real 3D aircraft models and elevated track lines are drawn by a custom
  // WebGL layer; the plain circle above only marks the ground position.
  // The DOM marker hides its svg in CSS while the WebGL model draws; if three.js
  // is unavailable (ctx.s3dThree() null) no `s3dArrowLayer` is added, so flag the
  // container and let CSS un-hide the DOM icon as a visible fallback.
  const map3dEl = $('map3d');
  if (ctx.s3dThree()) {
    ctx.s3dArrowLayer = ctx.s3dCreateArrowLayer();
    if (ctx.s3dArrowLayer) {
      ctx.map3d.addLayer(ctx.s3dArrowLayer);
      if (map3dEl) map3dEl.classList.remove('no-3d-webgl');
    } else if (map3dEl) {
      map3dEl.classList.add('no-3d-webgl');
    }
  } else if (map3dEl) {
    map3dEl.classList.add('no-3d-webgl');
  }
  ctx.bindWebglContextRecovery(ctx.map3d.getCanvas());
  // Keep the availability outline visible above dense marker/cluster layers;
  // the translucent fill stays below them.
  if (ctx.map3d.getLayer('ogn-3d-wind-line')) {
    try { ctx.map3d.moveLayer('ogn-3d-wind-line'); } catch (err) {}
  }
  ctx.s3dMarkerGeoJsonSig = '';
  ctx.s3dBulkSig = 'empty';
}

let _ensure3DMapPromise = null;
// One-time WebGL2 capability probe. MapLibre GL v4+ requires WebGL2; boot
// paths use this to fall back to 2D before paying the 3D library/tile cost.
let _s3dWebGL2Supported = null;
function s3dHasWebGL2() {
  if (_s3dWebGL2Supported !== null) return _s3dWebGL2Supported;
  try {
    if (typeof document === 'undefined') return (_s3dWebGL2Supported = false);
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    _s3dWebGL2Supported = !!gl;
    if (gl) { try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch (_) {} }
  } catch (_) {
    _s3dWebGL2Supported = false;
  }
  return _s3dWebGL2Supported;
}
async function ensure3DMap() {
  if (ctx.map3d) return true;
  if (!s3dHasWebGL2()) {
    ctx.note3DError?.('WebGL2 unavailable');
    try { ctx.showToast('3D view is not supported on this device.'); } catch (_) {}
    return false;
  }
  if (!window.maplibregl || !window.THREE) {
    if (window.__load3DLibs) {
      try {
        _ensure3DMapPromise ||= window.__load3DLibs();
        await _ensure3DMapPromise;
      } catch (err) {
        console.warn('3D libraries failed to load:', err);
        ctx.note3DError?.('3D libraries: ' + (err?.message || err));
        ctx.showToast('3D map could not load.');
        return false;
      } finally {
        _ensure3DMapPromise = null;
      }
    }
  }
  if (!window.maplibregl) {
    ctx.note3DError?.('maplibre missing after library load');
    ctx.showToast('3D map could not load.');
    return false;
  }
  ctx.registerEsriSatProtocol();
  if (ctx.map3d) return true;
  try { await ctx.ensureS3DModels(); } catch (err) { console.warn('3D models failed to load:', err); }
  const c = ctx.map().getCenter();
  const initialZoom3D = Number.isFinite(ctx.pending3DFocusZoom)
    ? Math.max(2, Math.min(18, ctx.pending3DFocusZoom))
    : Math.max(2, Math.min(18, ctx.map().getZoom() + 1));
  if (ctx.map3dBaseKey() === 'satellite' && !ctx.s3dSatVectorStyleBuilt()) {
    try {
      // Bounded wait: a stalled OFM fetch must not block 3D creation (the
      // inline raster-label style is fully usable; the vector upgrade then
      // lands on the next satellite selection instead of a late style swap).
      ctx.MAP3D_BASE_STYLES().satellite = await Promise.race([
        ctx.buildSatelliteVectorStyle(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('sat-vector budget')), ctx.S3D_SAT_VECTOR_BUDGET_MS())),
      ]);
    } catch (_) {}
  }
  try {
    ctx.s3dFollowInputBound = false;
    ctx.s3dLayerEventsBound = false;
    ctx.map3d = new maplibregl.Map({
      container: 'map3d',
      style: ctx.MAP3D_BASE_STYLES()[ctx.map3dBaseKey()] || ctx.MAP3D_BASE_STYLES().liberty,
      center: [c.lng, c.lat],
      zoom: initialZoom3D,
      pitch: 58,
      bearing: 0,
      maxPitch: 85,
      minZoom: 2,
      maxZoom: 18,
      attributionControl: false,
      antialias: true,
      // Native-resolution rendering so the focused 3D model stays sharp when
      // zoomed in close (see s3dDesiredPixelRatio / S3D_PANEL_LINE_MAX_PX).
      pixelRatio: ctx.s3dDesiredPixelRatio(),
      maxCanvasSize: [8192, 8192],
      // Tile URLs are effectively immutable (versioned paths): don't burn
      // requests re-fetching them just because HTTP headers say they expired.
      refreshExpiredTiles: false,
      // High-spec devices get extra in-view cache headroom so a zoom-out can
      // keep the finer fallback tiles longer (the dynamic cache is viewport
      // tiles x this count). Weak devices must stay on the default 5 - the
      // same GPU-memory constraint documented on the DEM tileSize below.
      ...(ctx.windFlowHighSpec() ? { maxTileCacheZoomLevels: 7 } : {})
    });
  } catch (err) {
    console.warn('3D map init failed:', err);
    ctx.map3d = null;
    ctx.showToast('3D map could not start.');
    return false;
  }
  // Bind context-loss recovery NOW, not at 'load' (setup3DLayers): a loss
  // during startup (Android PWA cold launch) must be preventDefault'ed or
  // the context can never be restored and the canvas stays black until a
  // manual refresh. This runs in the same task as the constructor, so no
  // loss event can slip past it.
  ctx.bindWebglContextRecovery(ctx.map3d.getCanvas());
  // A fresh canvas starts healthy: clear any lost state left over from the
  // previous (recreated) map. A genuinely lost new context re-sets the flag
  // via its own identity-guarded listener above.
  ctx.s3dContextLost = false;
  ctx.s3dContextLostAtMs = 0;
  ctx.s3dMapCreatedAtMs = Date.now();
  ctx.s3dNotReadySinceMs = ctx.s3dMapCreatedAtMs;
  ctx.s3dStyleRetryAtMs = 0;
  ctx.s3dScheduleStartupWatchdog();
  // Keep MapLibre's native compass, but host it in the Leaflet control stack so
  // it sits directly under the 2D/3D toggle instead of at the map's bottom-left.
  const compassControl = new maplibregl.NavigationControl({ visualizePitch: true, showCompass: true, showZoom: false });
  ctx.compass3DControl().getContainer().appendChild(compassControl.onAdd(ctx.map3d));
  ctx.map3d.on('style.load', () => {
    ctx.apply3DProjectionAndSky();
  });
  ctx.map3d.on('load', () => {
    setup3DLayers();
    ctx.map3dReady = true;
    ctx.s3dClearStartupWatchdog();
    // Only a healthy load resets the recreation budget (mirrors the health
    // check): resetting while lost let lost->recreate->load(lost) loop
    // forever, blanking the map every ~15-20s without ever hitting the cap.
    if (!ctx.s3dContextIsLost()) ctx.s3dRecreate3DCount = 0;
    ctx.s3dNotReadySinceMs = 0;
    if (ctx.s3dContextIsLost()) ctx.s3dScheduleHealthRecheck(4000);
    ctx.resize3D();
    ctx.syncAll3DData();
    ctx.syncReplayChaseButton(); ctx.syncFollowChaseButton();
    if (ctx.map3dActive()) {
      const c = ctx.map().getCenter();
      const leafletZoom = ctx.map().getZoom();
      if (ctx.s3dRecreatedCamera) {
        // Watchdog recreation: restore the captured camera instead of the
        // Leaflet-mirrored framing.
        const cam = ctx.s3dRecreatedCamera;
        ctx.s3dRecreatedCamera = null;
        ctx.pending3DFocusZoom = null;
        ctx.pending3DFocusAddress = null;
        ctx.arm3DCameraStop(cam.center[0], cam.center[1], cam.zoom, true);
        ctx.map3d.jumpTo({ center: cam.center, zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing });
      } else if (!ctx.applyPending3DFocus()) {
        const zoom = ctx.consume3DActivationZoom();
        ctx.arm3DCameraStop(c.lng, c.lat, zoom, true);
        ctx.map3d.jumpTo({ center: [c.lng, c.lat], zoom });
      }
      ctx.restoreLeafletZoomFor3DActivation(leafletZoom);
      ctx.maybeResetNorthPitchForLowZoom();
      ctx.syncAutoGlobeProjection();
    } else {
      ctx.s3dRecreatedCamera = null;
      ctx.pending3DFocusZoom = null;
      ctx.pending3DFocusAddress = null;
    }
  });
  ctx.map().on('moveend', () => {
    if (ctx.consumeLeafletCameraStop()) return;
    if (ctx.map3dPaused() || !ctx.map3dActive()) return;
    ctx.sync3DFromLeaflet();
  });
  ctx.map().on('zoomend', () => {
    if (Date.now() < ctx.suppressFollowZoomSaveUntil()) return;
    if (!ctx.replayActive() && ctx.followedAddress() && !ctx.followChaseActive() && !ctx.followFpvActive()) {
      const z = ctx.map().getZoom();
      if (Number.isFinite(z)) ctx.followPreferredZoom2D = z;
    }
  });
  ctx.map3d.on('moveend', () => {
    if (ctx.consume3DCameraStop()) return;
    if (ctx.map3dPaused() || !ctx.map3dActive()) return;
    ctx.syncLeafletFrom3D();
  });
  // Mask zoom-out holes with the low-zoom imagery base while moving; idle
  // hides it again (see s3dSetLowBaseVisible).
  ctx.map3d.on('zoomstart', () => { s3dSetLowBaseVisible(true); s3dCancelPrefetch(); });
  ctx.map3d.on('idle', () => s3dSetLowBaseVisible(false));
  // After a zoom-out settles, warm the next coarser level into the HTTP cache
  // (see s3dPrefetchCoarserLevel). Debounced so a wheel storm issues one batch.
  ctx.map3d.on('zoomend', () => {
    const z = ctx.map3d.getZoom();
    const prev = s3dPrefetchPrevZoom;
    s3dPrefetchPrevZoom = z;
    if (prev == null || !(z < prev - 0.05)) return;
    s3dCancelPrefetch();
    s3dPrefetchTimer = setTimeout(() => { s3dPrefetchTimer = null; s3dPrefetchCoarserLevel(); }, 350);
  });
  ctx.map3d.on('zoomend', () => {
    // Crossing the bulk threshold swaps task geometry for bulk spots (and
    // back) at the end of the gesture instead of on the next sync.
    // Volume syncs are signature-guarded: no-ops unless inputs, terrain
    // version or the cull-bounds bucket actually changed.
    ctx.sync3DTask();
    ctx.sync3DAirspace();
    if (Date.now() < ctx.suppressFollowZoomSaveUntil()) return;
    if (!ctx.replayActive() && ctx.followedAddress() && !ctx.followChaseActive() && !ctx.followFpvActive()) {
      const z = ctx.map3d.getZoom();
      if (Number.isFinite(z)) ctx.followPreferredZoom3D = z;
    }
  });
  // The cinematic toggle's competition branch is viewport-gated (task area):
  // re-evaluate after every camera move in both maps.
  ctx.map().on('moveend zoomend', ctx.syncCineButton);
  ctx.map3d.on('moveend zoomend', ctx.syncCineButton);
  // Always flush label/collision work at the end of a camera move, including
  // expected sync moves that the handler above deliberately ignores.
  ctx.map3d.on('moveend', () => {
    ctx.s3dSetCameraMoving(false);
    ctx.flushDeferredRender();
    ctx.s3dRunDeferredLabelSync();
    ctx.s3dBulkScheduleLabels();
    // Refresh volume culling when the view moved far enough to change the
    // culled set (signature-guarded inside both syncs).
    if (!ctx.map3dPaused() && ctx.map3dActive()) {
      ctx.sync3DAirspace();
      ctx.sync3DTask();
    }
  });
  ctx.map3d.on('move', () => {
    ctx.s3dSetCameraMoving(true);
    // No marker-motion rAF here: the custom WebGL layer's render() already
    // projects and positions every DOM marker on each MapLibre frame during
    // the gesture, so a second full pass only re-projects the same markers.
    // (s3dScheduleLabelUpdate keeps the motion pass for non-render paths
    // such as terrain refresh.)
    ctx.s3dScheduleDeferredLabelSync();
  });
  ctx.map3d.on('sourcedata', e => {
    if (e.sourceId !== ctx.S3D_DEM()) return;
    if (e.isSourceLoaded) s3dMarkTerrainRecovered();
    s3dScheduleTerrainRefreshDebounced();
  });
  ctx.map3d.on('error', e => {
    if (s3dIsDemErrorEvent(e)) s3dMarkTerrainDegraded();
  });
  // setup3DLayers() also runs after every base-style swap; bind the pick and
  // hover/zoom/render listeners once so style changes do not stack handlers.
  if (!ctx.s3dLayerEventsBound) {
    ctx.s3dLayerEventsBound = true;
    // Jitter-proof tap: track last real click / synthesized pick for dedup
    // when MapLibre suppresses click after a finger drag. (Dec 28 2026)
    let s3dLastClickPoint = null; // {x, y, t}
    let s3dLastSyntheticPick = null; // {x, y, t}
    const s3dIsCoarsePointer = (orig) => !!(orig && (
      orig.pointerType === 'touch' ||
      (typeof orig.type === 'string' && /^touch/.test(orig.type)) ||
      (typeof TouchEvent !== 'undefined' && orig instanceof TouchEvent)
    ));
    // Pick radius for the nearest-marker fallback: coarse (touch) pointers get
    // a touch-sized floor (56px) and a wider factor (0.75x) so a real finger's
    // aim drift still lands inside the pick area; fine (mouse) pointers keep
    // the 22px / 0.5x design.
    const s3dPickRadius = (candidate, isCoarse) => {
      const rFloor = isCoarse ? 56 : 22;
      const rFactor = isCoarse ? 0.75 : 0.5;
      if (Number.isFinite(candidate._s3dApparentPx) && candidate._s3dApparentPx > 0) {
        return Math.max(rFloor, candidate._s3dApparentPx * rFactor);
      }
      let rectW = 0;
      try { rectW = candidate.el?.getBoundingClientRect?.().width || 0; } catch (_) {}
      const markerPx = (candidate.s3dMarkerPx || ctx.s3dMarkerPxForType?.(candidate.s3dType || 0) || 30);
      return rectW > 0
        ? Math.max(rFloor, rectW * rFactor)
        : Math.max(isCoarse ? 32 : 18, markerPx * (isCoarse ? 0.7 : 0.45));
    };
    // One pick path for real clicks and synthesized taps: both honor
    // measureMode, onClick-only markers, _suppressNextPopup and cluster/bulk
    // /airspace/task hits.
    const s3dHandleMapPick = (e, isCoarse) => {
      ctx.noteMapClick?.(e.point);
      ctx.s3dCloseTaskPopup();
      const origEvent = e?.originalEvent;
      const domTarget = e?.domTarget || origEvent?.target;
      // queryRenderedFeatures only treats a Point instance or an [x, y] array
      // as a point query; a plain {x, y} object falls back to a whole-viewport
      // query in MapLibre. Always pass the array form (the synthetic touchend
      // pick has no Point instance, and real clicks accept it too).
      const ptArr = [e.point.x, e.point.y];
      // A tap on a full 3D DOM marker: on touch/MapLibre gesture paths the
      // element click listener may not fire, so handle it here too.
      const domMarkerEl = domTarget && typeof domTarget.closest === 'function' ? domTarget.closest('.ogn-3d-dom-marker') : null;
      if (domMarkerEl) {
        origEvent?.stopPropagation?.();
        // Synthetic touchend pick: the browser still fires a compatibility
        // click on the marker element after this, which would run the marker's
        // own click handler and double-handle the tap (select/popup/measure).
        if (!origEvent) {
          try { domMarkerEl._s3dSyntheticPickAt = performance.now(); } catch (_) {}
        }
        const domKey = domMarkerEl.dataset?.s3dKey;
        const domItem = domKey ? ctx.map3dDomMarkers().get(domKey) : null;
        if (domItem) {
          const currentLat = Number.isFinite(domItem.lat) ? domItem.lat : e.lngLat.lat;
          const currentLon = Number.isFinite(domItem.lon) ? domItem.lon : e.lngLat.lng;
          const isReplayMarker = typeof domKey === 'string' && (domKey.startsWith('rpts:') || domKey.startsWith('rfocus:'));
          if (typeof ctx.replayActive() !== 'undefined' && ctx.replayActive() && isReplayMarker) {
            if (domKey.startsWith('rpts:')) {
              const addr = domItem?.popupData?.address || domKey.slice(5);
              // One policy for all replay marker taps (comp: add-track-if-missing
              // + soft focus; plain replay: focus only).
              ctx.replayMarkerTap?.(addr);
            }
            return;
          }
          if (measureMode) { addMeasurePoint(currentLat, currentLon); return; }
          if (domItem?.onClick) domItem.onClick();
          const currentPopup = domItem?.popupData;
          if (currentPopup) {
            const popupAddress = ctx.canonicalAddress(currentPopup.address);
            if (popupAddress && !ctx.selectedTracks().has(popupAddress)) ctx.toggleSelection(popupAddress, false);
            ctx.s3dOpenPopupForKey(domKey, currentPopup);
          }
        }
        return;
      }
      // Popup targets the 3D marker, NOT the separate ground shadow
      // (ogn-3d-marker-ground). Query only bulk layers here; full markers
      // come from ctx.map3dDomMarkers() + altitude-aware s3dProject3DPoint.
      const hit = ctx.map3d.queryRenderedFeatures(ptArr, {
        layers: ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters']
      })[0];
      const hitLayer = hit?.layer?.id;
      if (hitLayer === 'ogn-3d-bulk-clusters') {
        if (measureMode) {
          const ll = s3dUnproject3DPoint(e.point.x, e.point.y);
          if (ll) addMeasurePoint(ll.lat, ll.lng);
          return;
        }
        const center = hit.geometry?.coordinates || [e.lngLat.lng, e.lngLat.lat];
        const curZoom = Number(ctx.map3d.getZoom());
        // The clustered source stops clustering at S3D_BULK_CLUSTER_MAX_ZOOM and
        // bulk mode only exits ABOVE S3D_BULK_EXIT_ZOOM, so a cluster tap has one
        // useful destination: the first zoom past the exit, where the tapped
        // cluster's contents are individual markers. Asking the source for the
        // expansion zoom added a worker round-trip that can hang forever on a
        // stale cluster id (the live source re-indexes every few seconds) - the
        // tap was then a silent no-op - and its value is bounded by the cluster
        // max anyway.
        const targetZoom = Math.min(18, Math.max(curZoom + 1, ctx.S3D_BULK_EXIT_ZOOM() + 1));
        ctx.map3d.easeTo({ center, zoom: targetZoom, duration: 300 });
        return;
      }
      if (hitLayer === 'ogn-3d-bulk-points') {
        if (measureMode) {
          const ll = s3dUnproject3DPoint(e.point.x, e.point.y);
          if (ll) addMeasurePoint(ll.lat, ll.lng);
          return;
        }
        // Extra dot `ogn-3d-bulk-points` should not be there / should not open popup.
        // Don't reset bulk data for single points - just select the aircraft.
        // The bulk layer will be refreshed on next sync.
        const address = String(hit.properties?.address || '').toLowerCase();
        if (address) ctx.toggleSelection(address, true);
        return;   // never fall through to ctx.s3dOpenPopupForKey / never open popup here
      }
      let key = hit?.properties?.id;
      let item = key ? ctx.map3dDomMarkers().get(key) : null;
      if (!measureMode && !item) {
        // The ground circle is small and sits below elevated 3D models. Fall back
        // to the nearest projected marker in screen space so clicks on the model
        // still select/open it. Use marker size for pick radius (paragliders are wider).
        let bestDist2 = Infinity;
        const pickPitch = Math.max(0, Number(ctx.map3d?.getPitch?.() || 0));
        const pickPitchK = Math.min(1, pickPitch / 60);
        for (const [markerKey, candidate] of ctx.map3dDomMarkers()) {
          if (!Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lon)) continue;
          if (candidate.onScreen === false || candidate.s3dLastDisplay === 'none') continue;
          const cpos = ctx.s3dEffectiveMarkerPos(candidate);
          const pt = s3dProject3DPoint(cpos.lon, cpos.lat, cpos.alt, ctx.s3dMarkerClearanceForItem(candidate), ctx.s3dFpvLiftSkip?.(candidate));
          if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
          const dx = pt.x - e.point.x, dy = pt.y - e.point.y;
          // Pick radius: coarse (touch) pointers get a 44px floor / 0.6x span;
          // fine (mouse) pointers keep 20px / 0.5x. (Dec 28 2026 tap fix)
          const r = s3dPickRadius(candidate, isCoarse);
          // PG/HG canopy sits above the anchor when pitched; extend hit area upward.
          const t = candidate.s3dType || 0;
          const upExtra = (t === 6 || t === 7) ? (Math.max(r * 1.8, 40) * pickPitchK) : 0;
          const dyHit = (dy < 0 && upExtra > 0) ? dy * (r / (r + upExtra)) : dy;
          const dist2 = dx * dx + dyHit * dyHit;
          if (dist2 <= r * r && dist2 < bestDist2) {
            bestDist2 = dist2;
            key = markerKey;
            item = candidate;
          }
        }
      }
      if (measureMode) {
        const ll = item && Number.isFinite(item.lat) && Number.isFinite(item.lon)
          ? L.latLng(item.lat, item.lon)
          : s3dUnproject3DPoint(e.point.x, e.point.y);
        if (ll) addMeasurePoint(ll.lat, ll.lng);
        return;
      }
      if (typeof ctx.replayActive() !== 'undefined' && ctx.replayActive() && typeof key === 'string' &&
          (key.startsWith('rpts:') || key.startsWith('rfocus:'))) {
        if (key.startsWith('rpts:')) {
          const addr = item?.popupData?.address || key.slice(5);
          ctx.replayMarkerTap?.(addr || key.slice(5));
        } else if (item?.onClick) item.onClick();
        return;
      }
      // Model-visible DOM wraps are pointer-events:none (style.css), so canvas
      // taps reach here instead of the element handler. Honor onClick-only
      // markers (e.g. the last-known alert pin, popupData null by design)
      // exactly as the DOM handler does.
      if (item?.onClick && !item?.popupData) {
        item.onClick();
        return;
      }
      if (!item?.popupData) {
        const airspaceHit = ctx.map3d.queryRenderedFeatures(ptArr, {
          layers: ['ogn-3d-airspace-fill', 'ogn-3d-airspace-line'].filter(id => ctx.map3d.getLayer(id))
        })[0];
        const airHits = [];
        const seenAir = new Set();
        const addAirHit = (p) => {
          if (!p) return;
          const name = p.name || p.title;
          if (!name) return;
          const k = `${name}|${ctx.airspaceClassRaw(p)}|${p.floorLabel||p.floorM||''}|${p.ceilingLabel||p.ceilingM||''}`;
          if (seenAir.has(k)) return;
          seenAir.add(k);
          airHits.push(p);
        };
        const renderedAir = ctx.map3d.queryRenderedFeatures(ptArr, {
          layers: ['ogn-3d-airspace-fill', 'ogn-3d-airspace-line'].filter(id => ctx.map3d.getLayer(id))
        });
        for (const h of renderedAir) addAirHit(h?.properties);
        if (!airHits.length && ctx.airspacePrefs().mode3d !== 'flat' && ctx.s3dArrowLayer?.airspaceGroup?.children?.length) {
          try {
            const THREE = ctx.s3dThree();
            const canvas = ctx.map3d.getCanvas();
            const rect = canvas.getBoundingClientRect();
            const x = ((e.point.x) / rect.width) * 2 - 1;
            const y = -((e.point.y) / rect.height) * 2 + 1;
            if (THREE && s3dLastMainMatrix) {
              // Inverse of the layer's VP matrix maps NDC back to mercator world
              // space. Do NOT use THREE's unproject() with the layer camera: the
              // arrow layer keeps camera.matrixWorld at inv(VP) with an identity
              // projection for its own rendering (re-set every frame), so
              // unproject's extra matrixWorld application collapsed near and far
              // into the same point — a zero-length ray that hit nothing.
              const invVP = new THREE.Matrix4().fromArray(s3dLastMainMatrix).invert();
              const near = new THREE.Vector3(x, y, -1).applyMatrix4(invVP);
              const far = new THREE.Vector3(x, y, 1).applyMatrix4(invVP);
              const ray = new THREE.Raycaster();
              ray.params.Line.threshold = 0.00005;
              ray.set(near, far.sub(near).normalize());
              const targets = ctx.s3dArrowLayer.airspaceGroup.children.filter(c => c.isMesh);
              const hits = ray.intersectObjects(targets, false);
              for (const hit of hits) addAirHit(hit?.object?.userData?.airspaceProps);
            }
          } catch (_) {}
        }
        if (airHits.length) {
          for (const [otherKey, st] of ctx.map3dDomPopupState().entries()) {
            if (st.popup && st.popup.isOpen()) st.popup.remove();
          }
          const aKey = '__airspace__';
          let st = ctx.map3dDomPopupState().get(aKey) || { popup: null, detailsOpen: false, data: null };
          if (!st.popup) st.popup = ctx.s3dCreatePopupController(aKey);
          st.data = { lat: e.lngLat.lat, lon: e.lngLat.lng };
          const show = airHits.slice(0, 5);
          // show is a plain array of airspace properties — do NOT route through
          // show.ctx.map() (the pre-module-split expression crashed the click).
          const html = show.map(p => ctx.airspacePopupHtml(p)).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">') +
            (airHits.length > show.length ? `<div style="color:var(--muted);font-size:11px">+${airHits.length - show.length} more</div>` : '');
          st.popup.setHTML(html, html);
          st.popup.addTo(ctx.map3d);
          ctx.map3dDomPopupState().set(aKey, st);
          requestAnimationFrame(() => ctx.s3dPositionPopup(st.popup.getElement()));
          return;
        }
        // Competition task 3D hit (flat layers or volume group)
        const taskHits = [];
        const seenTask = new Set();
        const addTaskHit = (p, isPoint = false) => {
          if (!p) return;
          const kind = String(p.kind || p.__kind || '').toUpperCase();
          const name = p.name || kind;
          if (!name) return;
          const k = `${kind}|${name}|${p.tpIndex ?? ''}|${p.radiusM ?? ''}|${isPoint ? 'pt' : ''}`;
          if (seenTask.has(k)) return;
          seenTask.add(k);
          taskHits.push({ kind, name, radiusM: p.radiusM, altM: p.altM, num: p.num ?? null, tpNum: p.tpNum ?? null, tpIndex: p.tpIndex != null ? Number(p.tpIndex) : null, isPoint: !!isPoint });
        };
        for (const h of ctx.map3d.queryRenderedFeatures(ptArr, { layers: ['ogn-3d-task-fill', 'ogn-3d-task-line', 'ogn-3d-task-course', 'ogn-3d-task-point'].filter(id => ctx.map3d.getLayer(id)) })) addTaskHit(h?.properties, h?.layer?.id === 'ogn-3d-task-point');
        if (!taskHits.length && ctx.compTaskMode3d() !== 'flat' && ctx.s3dArrowLayer?.taskGroup?.children?.length) {
          try {
            const THREE = ctx.s3dThree();
            const canvas = ctx.map3d.getCanvas();
            const rect = canvas.getBoundingClientRect();
            const x = ((e.point.x) / rect.width) * 2 - 1;
            const y = -((e.point.y) / rect.height) * 2 + 1;
            if (THREE && s3dLastMainMatrix) {
              const invVP = new THREE.Matrix4().fromArray(s3dLastMainMatrix).invert();
              const near = new THREE.Vector3(x, y, -1).applyMatrix4(invVP);
              const far = new THREE.Vector3(x, y, 1).applyMatrix4(invVP);
              const ray = new THREE.Raycaster();
              ray.params.Line.threshold = 0.00005;
              ray.set(near, far.sub(near).normalize());
              const hits = ray.intersectObjects(ctx.s3dArrowLayer.taskGroup.children.filter(c => c.isMesh), false);
              for (const hit of hits) addTaskHit(hit?.object?.userData?.taskProps);
            }
          } catch (_) {}
        }
        if (taskHits.length) {
          for (const [otherKey, st] of ctx.map3dDomPopupState().entries()) {
            if (st.popup && st.popup.isOpen()) st.popup.remove();
          }
          const tKey = '__task__';
          let st = ctx.map3dDomPopupState().get(tKey) || { popup: null, detailsOpen: false, data: null };
          if (!st.popup) st.popup = ctx.s3dCreatePopupController(tKey);
          st.data = { lat: e.lngLat.lat, lon: e.lngLat.lng };
          // A diamond (point-symbol) hit wins over the cylinder/course hits at
          // the same spot: its popup already lists every grouped turnpoint.
          const pointHit = taskHits.find(h => h.isPoint && h.tpIndex != null);
          const show = pointHit ? [pointHit] : taskHits.slice(0, 5);
          // One shared TP popup builder (comp.js): TPn titles for TP-kind
          // hits, #diamondnum prefix otherwise. Point hits rebuild the
          // group-aware popup from the task (rendered features can't carry
          // the __group member list). app.js only dedupes/stacks.
          const html = show.map(p => (p.isPoint && p.tpIndex != null ? (ctx.taskTpPopupHtmlForIndex?.(p.tpIndex) || ctx.taskTpPopupHtml(p)) : ctx.taskTpPopupHtml(p))).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">');
          st.popup.setHTML(html, html);
          st.popup.addTo(ctx.map3d);
          ctx.map3dDomPopupState().set(tKey, st);
          requestAnimationFrame(() => ctx.s3dPositionPopup(st.popup.getElement()));
          return;
        }
        if (ctx.airspacePrefs().mode3d !== 'flat' && ctx.map().hasLayer(ctx.airspaceLayer())) {
          console.debug('[airspace3d] no hit', { children: ctx.s3dArrowLayer?.airspaceGroup?.children?.length || 0, hasMatrix: !!s3dLastMainMatrix });
        }
        return;
      }
      if (item.onClick) item.onClick();
      if (item._suppressNextPopup) { delete item._suppressNextPopup; return; }
      const popupAddress = ctx.canonicalAddress(item.popupData.address);
      if (popupAddress && !ctx.selectedTracks().has(popupAddress)) {
        ctx.toggleSelection(popupAddress, false);
      }
      ctx.s3dOpenPopupForKey(key, item.popupData);
    };
    ctx.map3d.on('click', e => {
      s3dLastClickPoint = { x: e.point.x, y: e.point.y, t: performance.now() };
      // A synthesized touchend pick already handled this tap; MapLibre's
      // click can still arrive later (compatibility click delay / jank on
      // mobile), so keep the dedup window generous enough to cover it.
      if (s3dLastSyntheticPick &&
          Math.hypot(e.point.x - s3dLastSyntheticPick.x, e.point.y - s3dLastSyntheticPick.y) <= 24 &&
          performance.now() - s3dLastSyntheticPick.t <= 700) {
        s3dLastSyntheticPick = null;
        return;
      }
      s3dHandleMapPick(e, s3dIsCoarsePointer(e?.originalEvent));
    });
    // Jitter-proof tap: on touchend, if the finger moved little and fast and
    // MapLibre suppressed its click (drag threshold breached), synthesize the
    // same pick path so a jittered tap still selects the marker.
    const map3dContainer = ctx.map3d.getContainer();
    let s3dTouchStartPt = null; // {x, y, t, id}
    map3dContainer.addEventListener('touchstart', ev => {
      s3dLastSyntheticPick = null;
      if ((ev.touches?.length || 0) > 1) { s3dTouchStartPt = null; return; }
      const t = ev.changedTouches?.[0];
      if (!t) return;
      const rect = map3dContainer.getBoundingClientRect();
      s3dTouchStartPt = { x: t.clientX - rect.left, y: t.clientY - rect.top, t: performance.now(), id: t.identifier };
    }, { passive: true });
    map3dContainer.addEventListener('touchcancel', () => { s3dTouchStartPt = null; }, { passive: true });
    map3dContainer.addEventListener('touchend', ev => {
      if (!s3dTouchStartPt || (ev.touches?.length || 0) > 0) { s3dTouchStartPt = null; return; }
      const t = Array.from(ev.changedTouches || []).find(tt => tt.identifier === s3dTouchStartPt.id);
      const start = s3dTouchStartPt;
      s3dTouchStartPt = null;
      if (!t) return;
      const rect = map3dContainer.getBoundingClientRect();
      const ex = t.clientX - rect.left, ey = t.clientY - rect.top;
      const drift = Math.hypot(ex - start.x, ey - start.y);
      const dur = performance.now() - start.t;
      // A tap: little drift, quick. Ignore long presses / drags.
      if (drift > 24 || dur > 600) return;
      // Dedup: a real click already fired at this spot - don't double-pick.
      if (s3dLastClickPoint && Math.hypot(ex - s3dLastClickPoint.x, ey - s3dLastClickPoint.y) <= 24 &&
          performance.now() - s3dLastClickPoint.t <= 100) return;
      let lngLat = null;
      try { lngLat = s3dUnproject3DPoint(ex, ey) || ctx.map3d.unproject([ex, ey]); } catch (_) {}
      if (!lngLat) return;
      // The synthesized event has no originalEvent.target, so resolve the DOM
      // marker under the finger explicitly or DOM-marker taps lose the exact
      // element hit and fall back to nearest-projection only.
      let domTarget = null;
      try { domTarget = document.elementFromPoint(t.clientX, t.clientY)?.closest?.('.ogn-3d-dom-marker') || null; } catch (_) {}
      try {
        s3dHandleMapPick({ point: { x: ex, y: ey }, lngLat, originalEvent: null, domTarget }, true);
      } catch (_) { return; } // not handled: let the real click retry below
      // Mark handled only after a successful pick, so a throwing synthetic
      // pick cannot swallow the real click via the dedup check above.
      s3dLastSyntheticPick = { x: ex, y: ey, t: performance.now() };
    }, { passive: true });
    for (const layerId of ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters', 'ogn-3d-task-point']) {
      ctx.map3d.on('mouseenter', layerId, () => { ctx.map3d.getCanvas().style.cursor = 'pointer'; });
      ctx.map3d.on('mouseleave', layerId, () => { ctx.map3d.getCanvas().style.cursor = ''; });
    }
    // Crossing the LOD threshold must rebuild the marker set; a plain render()
    // may not run again until the next live packet arrives.
    ctx.map3d.on('zoom', () => {
      if (!ctx.map3dActive() || ctx.map3dPaused()) return;
      ctx.syncAutoGlobeProjection();
      if (ctx.replayActive()) return;
      const active = ctx.s3dBulkZoomActive();
      if (active === ctx.s3dBulkModeActive) return;
      ctx.s3dBulkModeActive = active;
      const list = ctx.s3dBulkLastList() || filtered();
      ctx.sync3DLive(list);
    });
    ctx.map3d.on('zoomend', () => {
      ctx.syncAutoGlobeProjection();
      ctx.maybeResetNorthPitchForLowZoom();
      ctx.maybeAutoOffCineAtLowZoom?.();
      ctx.syncLabelsForZoom?.();
      try {
        const _z = Number(ctx.map3d.getZoom?.());
        if (Number.isFinite(_z)) {
          const wantTerrain = _z > 6;
          const hasTerrain = !!ctx.map3d.getTerrain?.();
          if (wantTerrain !== hasTerrain) ctx.map3d.setTerrain(wantTerrain ? { source: ctx.S3D_DEM() } : null);
        }
      } catch (_) {}
      ctx.syncWindFlow();
      if (!ctx.map3dPaused()) ctx.sync3DTracks();
      if (!ctx.replayActive()) setTimeout(() => { if (!ctx.replayActive()) ctx.s3dInspectFocusedGlider(); }, 260);
    });
    ctx.map3d.on('render', () => {
      if (ctx.map3dPaused()) return;
      if (ctx.s3dCameraMoving()) {
        // During active camera motion, keep markers attached but skip expensive
        // collision/bulk-label work; moveend performs the full sync.
        ctx.s3dScheduleMarkerMotion();
        positionMeasure3D();
      } else {
        ctx.s3dScheduleLabelUpdate();
        ctx.s3dBulkScheduleLabels();
        positionMeasure3D();
      }
    });
  }
  // Base-style swaps rebuild the style and re-run setup3DLayers(); keep the
  // input listeners single-bound so wheel/drag gestures do not stack up and
  // zoom (or tilt) twice as fast after each style change.
  if (!ctx.s3dFollowInputBound) {
    ctx.s3dFollowInputBound = true;
    ctx.map3d.on('dragstart', () => { ctx.pauseFollowCentering(); });
    ctx.map3d.on('dragend', () => { ctx.endReplayManualPan(); });
    // User input must win over follow easing. Stop the 3D alignment loop in the
    // capture phase, before MapLibre starts its own drag/zoom handlers; otherwise
    // a queued panBy() can cancel the pointer and the map feels dead.
    const pause3DFollow = () => { ctx.pauseFollowCentering(); };
    // CC owns the wheel so the per-frame drone jumpTo() cannot cancel MapLibre's
    // scroll-zoom easing. Zoom is applied instantly and remembered as an override.
    // FPV also owns the wheel: the delta rides on the solved zoom as a user
    // offset instead of fighting the per-frame solver.
    const wheel3DFollow = (e) => {
      if (ctx.fpvCameraApplicable() && e) {
        const unit = e.deltaMode === 1 ? 1 / 300 : 1 / 450;
        const dz = -Number(e.deltaY || 0) * unit;
        if (dz) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          ctx.applyFpvZoomOffset(dz);
        }
        return;
      }
      if (ctx.ccCameraApplicable() && e) {
        const unit = e.deltaMode === 1 ? 1 / 300 : 1 / 450;
        const dz = -Number(e.deltaY || 0) * unit;
        if (dz) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          const cur = Number.isFinite(ctx.chaseUserZoom()) ? ctx.chaseUserZoom() : (Number(ctx.map3d.getZoom?.()) || 0);
          ctx.setCcManualZoom(cur + dz);
        }
        return;
      }
      ctx.pauseFollowCentering();
      ctx.scheduleReplayPanEnd();
    };
    const end3DFollowPan = () => { ctx.endReplayManualPan(); };
    // CC tilt: mouse left-drag changes pitch. dragPan is disabled in CC, so this
    // does not fight panning, and the value is remembered for the flight.
    const ccTiltStart = (e) => {
      if (!ctx.ccCameraApplicable() || measureMode) return;
      if (e.pointerType !== 'mouse') return;
      if (e.button !== 0) return; // right button = native rotate
      if (ctx.ccTiltDrag && ctx.ccTiltDrag.id !== e.pointerId) { ctx.ccTiltDrag = null; return; }
      ctx.ccTiltDrag = {
        id: e.pointerId,
        startY: e.clientY,
        startPitch: Number(ctx.map3d.getPitch?.()) || 0,
        moved: false
      };
    };
    const ccTiltMove = (e) => {
      if (!ctx.ccTiltDrag || e.pointerId !== ctx.ccTiltDrag.id) return;
      if (!ctx.ccCameraApplicable()) { ctx.ccTiltDrag = null; return; }
      const dy = e.clientY - ctx.ccTiltDrag.startY;
      if (!ctx.ccTiltDrag.moved && Math.abs(dy) < 3) return;
      ctx.ccTiltDrag.moved = true;
      ctx.setCcManualPitch(ctx.ccTiltDrag.startPitch + dy * 0.45);
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
    };
    const ccTiltEnd = (e) => {
      if (!ctx.ccTiltDrag) return;
      if (e && e.pointerId !== undefined && e.pointerId !== ctx.ccTiltDrag.id) return;
      ctx.ccTiltDrag = null;
    };

    // CC single-finger touch pan: dragPan is disabled in CC (mouse left-drag is
    // reserved for pitch tilt), so provide an explicit touch-pan gesture. During
    // the gesture follow updates are paused (ctx.pauseFollowCentering already set the
    // gesture flag); after release CC resumes and reframes behind the aircraft.
    const ccTouchPanStart = (e) => {
      if (!ctx.ccCameraApplicable() || measureMode) return;
      if (e.pointerType !== 'touch') return;
      // Second finger means pinch/rotate; let MapLibre touchZoomRotate handle it.
      if ((e.touches && e.touches.length > 1) || (typeof e.isPrimary === 'boolean' && !e.isPrimary)) {
        ctx.ccTouchPan = null;
        return;
      }
      if (ctx.ccTouchPan && ctx.ccTouchPan.id !== e.pointerId) return;
      if (!ctx.replayPanStartTarget) ctx.replayPanStartTarget = ctx.replayCameraCenterNow();
      ctx.ccTouchPan = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false
      };
    };
    const ccTouchPanMove = (e) => {
      if (!ctx.ccTouchPan || e.pointerId !== ctx.ccTouchPan.id) return;
      if (!ctx.ccCameraApplicable()) { ctx.ccTouchPan = null; return; }
      const dx = e.clientX - ctx.ccTouchPan.lastX;
      const dy = e.clientY - ctx.ccTouchPan.lastY;
      if (!dx && !dy) return;
      const totalX = e.clientX - ctx.ccTouchPan.startX;
      const totalY = e.clientY - ctx.ccTouchPan.startY;
      if (!ctx.ccTouchPan.moved && Math.hypot(totalX, totalY) < 3) return;
      ctx.ccTouchPan.moved = true;
      ctx.ccTouchPan.lastX = e.clientX;
      ctx.ccTouchPan.lastY = e.clientY;
      // panBy honors the current bearing/pitch, so the map follows the finger
      // direction even when the chase camera is rotated. Positive offset pans
      // the view in the drag direction (not inverted).
      try { ctx.map3d.panBy([dx, dy], { duration: 0 }); } catch (_) {}
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
    };
    const ccTouchPanEnd = (e) => {
      if (!ctx.ccTouchPan) return;
      if (e && e.pointerId !== undefined && e.pointerId !== ctx.ccTouchPan.id) return;
      ctx.ccTouchPan = null;
    };

    const map3dContainer = ctx.map3d.getContainer();
    for (const type of ['pointerdown', 'touchstart']) {
      map3dContainer.addEventListener(type, pause3DFollow, { capture: true, passive: true });
    }
    map3dContainer.addEventListener('pointerdown', ccTiltStart, { capture: true, passive: true });
    map3dContainer.addEventListener('pointerdown', ccTouchPanStart, { capture: true, passive: true });
    map3dContainer.addEventListener('touchstart', ccTouchPanStart, { capture: true, passive: true });
    map3dContainer.addEventListener('pointerdown', ctx.fpvLookStart, { capture: true, passive: true });
    map3dContainer.addEventListener('touchstart', ctx.fpvLookStart, { capture: true, passive: true });
    map3dContainer.addEventListener('wheel', wheel3DFollow, { capture: true, passive: false });
    window.addEventListener('pointermove', ccTiltMove, { capture: true });
    window.addEventListener('pointermove', ccTouchPanMove, { capture: true, passive: false });
    window.addEventListener('touchmove', ccTouchPanMove, { capture: true, passive: false });
    window.addEventListener('pointermove', ctx.fpvLookMove, { capture: true, passive: false });
    window.addEventListener('touchmove', ctx.fpvLookMove, { capture: true, passive: false });
    map3dContainer.addEventListener('touchmove', ctx.fpvPinchMove, { capture: true, passive: false });
    // Pointer/touch release commits the manual offset; wheel has no end event,
    // so ctx.scheduleReplayPanEnd() supplies one after the last wheel tick.
    for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) {
      window.addEventListener(type, end3DFollowPan, { passive: true });
      window.addEventListener(type, ccTiltEnd, { passive: true });
      window.addEventListener(type, ccTouchPanEnd, { passive: true });
      window.addEventListener(type, ctx.fpvLookEnd, { passive: true });
      window.addEventListener(type, ctx.fpvEndPinch, { passive: true });
    }
  }
  return true;
}

export { aglStationaryFromPoints, AGL_DEM_ZOOM, AGL_DEM_TILE_SIZE, AGL_DEM_ERROR_TTL_MS, AGL_DEM_TILE_LIMIT, aglDemTiles, S3D_TERRAIN_SAMPLE_MIN_M, S3D_TERRAIN_SAMPLE_MAX_M, S3D_TERRAIN_SINGLE_SAMPLE_MAX_ZOOM, s3dTerrainRefreshRaf, s3dTerrainVersion, S3D_TERRAIN_NULL_TTL_MS, S3D_GROUND_CACHE_MAX, s3dTerrainDegraded, s3dTerrainErrorNotifiedAtMs, s3dTerrainRetryTimer, s3dTerrainElevationCache, s3dGroundElevationCache, S3D_TERRAIN_REFRESH_DEBOUNCE_MS, s3dTerrainRefreshTimer, s3dQueryTerrainElevation, aglTileCoord, aglTerrariumHeight, aglPruneTileCache, aglLoadTile, aglGroundElevation, aglGroundElevationAsync, s3dTerrainZoomBucket, s3dTerrainSingleSample, s3dTerrainSampleRadiusM, s3dTerrainMaxM, s3dTerrainFootprintMaxM, s3dRenderAltitude, s3dScheduleTerrainRefresh, s3dScheduleTerrainRefreshDebounced, s3dScheduleTerrainRetry, s3dIsDemErrorEvent, s3dMarkTerrainDegraded, s3dMarkTerrainRecovered, rawTerrainElevation, rawTerrainMaxM, S3D_MERCATOR_CIRCUMFERENCE, s3dMercatorX, s3dMercatorY, s3dMercatorUnit, s3dLastMainMatrix, s3dViewportSizeCache, s3dViewportSizeDirty, s3dInvalidateViewportSize, s3dViewportSize, s3dGetMainProjectionMatrix, s3dProjectMercatorWithMatrix, s3dGlobePointOnFront, s3dProject3DPoint, s3dUnprojectAtElevation, s3dUnproject3DPoint, s3dProjectGroundPoint, setup3DLayers, ensure3DMap, _ensure3DMapPromise };

/** Cancel a pending null-sample retry (style swaps invalidate it). */
export function cancelTerrainRetry() {
  if (s3dTerrainRetryTimer !== null) {
    clearTimeout(s3dTerrainRetryTimer);
    s3dTerrainRetryTimer = null;
  }
}

// --- Projection and viewport -----------------------------------------------
// WebGL clip-space projection from MapLibre's own mainMatrix, the per-frame
// canvas size cache, and screen <-> ground unprojection against the DEM.

const S3D_MERCATOR_CIRCUMFERENCE = 2 * Math.PI * 6371008.8;
function s3dMercatorX(lon) { return (180 + lon) / 360; }
function s3dMercatorY(lat) {
  return (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI / 180) / 2))) / 360;
}
function s3dMercatorUnit(lat) { return 1 / (S3D_MERCATOR_CIRCUMFERENCE * Math.cos(lat * Math.PI / 180)); }


function aglStationaryFromPoints(points) {
  if (!Array.isArray(points)) return false;
  const valid = points
    .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]))
    .slice()
    .sort((a, b) => a[3] - b[3]);
  if (valid.length < ctx.AGL_STATIONARY_MIN_POINTS()) return false;
  const newest = valid[valid.length - 1];
  const recent = valid.filter(p => newest[3] - p[3] <= ctx.AGL_STATIONARY_WINDOW_S());
  if (recent.length < ctx.AGL_STATIONARY_MIN_POINTS()) return false;
  if (newest[3] - recent[0][3] < ctx.AGL_STATIONARY_MIN_SPAN_S()) return false;
  const base = recent[recent.length - 1];
  for (const p of recent) {
    if (ctx.distMeters(p[0], p[1], base[0], base[1]) > ctx.AGL_STATIONARY_JITTER_M()) return false;
  }
  return true;
}

let s3dLastMainMatrix = null;

// The projection matrix, markers and labels all need the canvas size in the
// same WebGL frame. Reading clientWidth/clientHeight hundreds of times per
// frame forces layout, so cache it for the frame and invalidate on resize.
let s3dViewportSizeCache = null;
let s3dViewportSizeDirty = true;
function s3dInvalidateViewportSize() { s3dViewportSizeDirty = true; }
function s3dViewportSize() {
  if (!s3dViewportSizeDirty && s3dViewportSizeCache &&
      (s3dViewportSizeCache.width || s3dViewportSizeCache.height)) return s3dViewportSizeCache;
  const canvas = ctx.map3d?.getCanvas?.();
  s3dViewportSizeCache = {
    width: canvas?.clientWidth || canvas?.width || 0,
    height: canvas?.clientHeight || canvas?.height || 0
  };
  s3dViewportSizeDirty = false;
  return s3dViewportSizeCache;
}

// Return the current 4x4 WebGL clip-space projection matrix MapLibre passes to
// the custom layer: `args.defaultProjectionData.mainMatrix`, cached in
// s3dLastMainMatrix. MapLibre GL JS v6 has no public `getFreeCameraOptions()`
// (nor internal `map.transform`), so the matrix cannot be rebuilt by hand; use
// exactly what the renderer used. `s3dProjectMercatorWithMatrix()` then projects
// Mercator [0..1] + z-in-mercator-units to screen pixels. Null until the first
// render; callers fall back to `ctx.map3d.project`.
function s3dGetMainProjectionMatrix() {
  if (!ctx.map3d) return null;
  return s3dLastMainMatrix;
}

// Project Mercator [mx, my, mz] through a 4x4 WebGL clip-space matrix to screen pixels.
function s3dProjectMercatorWithMatrix(mx, my, mz, m) {
  if (!m || m.length < 16) return null;
  const { width, height } = s3dViewportSize();
  if (!width || !height) return null;
  const clipX = m[0] * mx + m[4] * my + m[8] * mz + m[12];
  const clipY = m[1] * mx + m[5] * my + m[9] * mz + m[13];
  const clipW = m[3] * mx + m[7] * my + m[11] * mz + m[15];
  // Reject points at or behind the camera plane (clipW <= 0). A negative
  // clipW means the point is behind the camera; after the ndc division the
  // sign flip can map it to valid on-screen coordinates, leaking distant
  // aircraft into the viewport test when the camera is pitched.
  if (!Number.isFinite(clipW) || clipW <= 0) return null;
  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  const x = (ndcX + 1) * 0.5 * width;
  const y = (1 - ndcY) * 0.5 * height;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function s3dGlobePointOnFront(lng, lat, pt) {
  if (!ctx.autoGlobeActive() || !ctx.map3d || !pt) return true;
  try {
    const c = ctx.map3d.getCenter?.();
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return true;
    const toRad = Math.PI / 180;
    const lat1 = c.lat * toRad, lat2 = lat * toRad;
    const dLat = (lat - c.lat) * toRad;
    const dLon = s3dWrapLon(lng - c.lng) * toRad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    const ang = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))); // radians, center angle
    const R = 6371008.8;
    const zoom = Number(ctx.map3d.getZoom?.());
    if (!Number.isFinite(zoom)) return ang <= Math.PI / 2;
    // Visible horizon from camera distance above a sphere: cos(h)=R/(R+h).
    // Derive camera distance from the same perspective projection used for 3D.
    const canvas = ctx.map3d.getCanvas?.();
    const heightPx = canvas?.clientHeight || canvas?.height || 0;
    const pitchRad = ((Number(ctx.map3d.getPitch?.()) || 0) * toRad);
    const metersPerPixel = 40075016.686 * Math.max(0.01, Math.cos(c.lat * toRad)) / (512 * Math.pow(2, zoom));
    const halfFovTan = Math.tan(Math.atan(3 / 4));
    const cameraToCenterDistancePx = (0.5 / halfFovTan) * heightPx;
    const cameraToCenterM = cameraToCenterDistancePx * metersPerPixel;
    // Approx eye distance from globe center (ignore target elevation for the
    // horizon test; small vs R and only makes the guard slightly conservative).
    const h = Math.max(0, Math.cos(pitchRad) * cameraToCenterM);
    const horizon = Math.acos(Math.min(1, R / (R + h)));
    // Small margin: keep points just at the limb from flickering.
    return ang <= (horizon + 0.035);
  } catch (err) {
    return true;
  }
}

function s3dProject3DPoint(lng, lat, altMSL, clearance = ctx.S3D_MARKER_CLEARANCE_M(), noLift = false) {
  if (!ctx.map3d || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (!ctx.autoGlobeActive()) {
    const m = s3dGetMainProjectionMatrix();
    if (m) {
      const elevation = s3dRenderAltitude(lng, lat, altMSL, clearance, noLift);
      // Project at AIRCRAFT altitude (mercator z = elevation * units-per-metre).
      const pt = s3dProjectMercatorWithMatrix(
        s3dMercatorX(lng), s3dMercatorY(lat), elevation * s3dMercatorUnit(lat), m);
      if (pt) return pt;
    }
    // Do NOT fall back to ctx.map3d.project([lng,lat]) ground here: halo, DOM hit-target
    // and popup must sit on the 3D marker (altitude), not the marker's ground spot.
    // Return null; s3dUpdateDomMarkerPosition hides/culls rather than mis-placing.
    return null;
  }
  // Globe projection has no altitude-aware mainMatrix; use MapLibre project().
  const pt = ctx.map3d.project?.([lng, lat]) || null;
  if (!pt || !s3dGlobePointOnFront(lng, lat, pt)) return null;
  return pt;
}

/** Inverse of s3dProject3DPoint for one fixed rendered altitude (in metres). */
function s3dUnprojectAtElevation(px, py, elevation) {
  if (!ctx.map3d) return null;
  const Mc = window.maplibregl?.MercatorCoordinate;
  const m = s3dGetMainProjectionMatrix();
  const { width, height } = s3dViewportSize();
  if (!Mc || !m || m.length < 16 || !width || !height) return null;
  try {
    const ndcX = (px / width) * 2 - 1;
    const ndcY = 1 - (py / height) * 2;
    // Approximate Mercator z from elevation at current map latitude
    const centerLat = ctx.map3d.getCenter?.()?.lat ?? 0;
    const mz = elevation * Mc.fromLngLat([0, centerLat]).meterInMercatorCoordinateUnits();
    const a11 = m[0] - ndcX * m[3];
    const a12 = m[4] - ndcX * m[7];
    const a21 = m[1] - ndcY * m[3];
    const a22 = m[5] - ndcY * m[7];
    const b1 = ndcX * (m[11] * mz + m[15]) - (m[8] * mz + m[12]);
    const b2 = ndcY * (m[11] * mz + m[15]) - (m[9] * mz + m[13]);
    const det = a11 * a22 - a12 * a21;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
    const x = (b1 * a22 - a12 * b2) / det;
    const y = (a11 * b2 - b1 * a21) / det;
    const ll = new Mc(x, y, 0).toLngLat();
    if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
      return L.latLng(ll.lat, s3dWrapLon(ll.lng));
    }
  } catch (err) {
    // Fall through; the flat unprojection is still usable as a fallback.
  }
  return null;
}

/**
 * Screen point to ground coordinate in the 3D view. MapLibre's plain unproject
 * lands on the sea-level plane, so refine against the DEM elevation at that
 * coordinate to hit the terrain the user actually clicked.
 */
function s3dUnproject3DPoint(px, py) {
  if (!ctx.map3d || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  let ll = null;
  try { ll = ctx.map3d.unproject?.([px, py]); } catch (err) {}
  if (!ll || !Number.isFinite(ll.lat) || !Number.isFinite(ll.lng)) return null;
  ll = L.latLng(ll.lat, s3dWrapLon(ll.lng));

  for (let iteration = 0; iteration < 4; iteration++) {
    const elevation = s3dQueryTerrainElevation(ll.lng, ll.lat) ?? 0;
    const next = s3dUnprojectAtElevation(px, py, elevation);
    if (!next) break;
    let dLon = next.lng - ll.lng;
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    const metersPerLng = 111320 * Math.max(0.2, Math.cos(next.lat * Math.PI / 180));
    const shiftM = Math.hypot((next.lat - ll.lat) * 111320, dLon * metersPerLng);
    ll = next;
    if (shiftM < 0.5) break;
  }
  return ll;
}

// Like s3dQueryTerrainElevation but never returns a cached miss. One-shot
// repairs (e.g. dropping track shadows onto fresh DEM) run exactly because new
// terrain data may have arrived, so they must not re-read the 15 s null cache.
export function s3dQueryTerrainElevationStrict(lng, lat) {
  if (!ctx.map3d || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const cached = s3dTerrainElevationCache.get(key);
  if (cached && cached.value != null) return cached.value;
  let value = null;
  try {
    const queried = ctx.map3d.queryTerrainElevation?.([lng, lat]);
    if (typeof queried === 'number' && Number.isFinite(queried)) value = queried;
  } catch (err) {}
  if (value != null) s3dTerrainElevationCache.set(key, { value, at: Date.now() });
  return value;
}

/** Project a ground coordinate at its exact DEM elevation for overlay lines. */
function s3dProjectGroundPoint(lng, lat) {
  if (!ctx.map3d || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const Mc = window.maplibregl?.MercatorCoordinate;
  const m = s3dGetMainProjectionMatrix();
  if (Mc && m) {
    const elevation = s3dQueryTerrainElevation(lng, lat) ?? 0;
    const mc = Mc.fromLngLat([lng, lat], elevation);
    const pt = s3dProjectMercatorWithMatrix(mc.x, mc.y, mc.z, m);
    if (pt) return pt;
  }
  return ctx.map3d.project?.([lng, lat]) || null;
}

/** Record the mainMatrix MapLibre passed to the custom layer this frame. */
export function setMainMatrix(m) { s3dLastMainMatrix = m; }

// 3D arrowheads layer: the custom MapLibre layer that hosts the Three.js marker
// scene (models, tracks, airspace/task groups, lighting and sky environment).
// Extracted from app.js Dec 21 2026. Live state stays in app.js and is reached
// through arrowCtx accessors.

let arrowCtx = null;

function s3dCreateArrowLayer() {
  const THREE = arrowCtx.s3dThree();
  if (!THREE) return null;
  const lines = {
    tracks: new THREE.Group(),
    replay: new THREE.Group(),
    progress: new THREE.Group(),
    stations: new THREE.Group()
  };
  const airspaceGroup = new THREE.Group();
  airspaceGroup.name = 'airspace';
  const taskGroup = new THREE.Group();
  taskGroup.name = 'task';
  return {
    id: arrowCtx.S3D_ARROWHEADS(),
    type: 'custom',
    renderingMode: '3d',
    models: new Map(),
    lines,
    airspaceGroup,
    taskGroup,
    // Reused every frame: MapLibre renders continuously, so allocating these
    // per marker/frame is avoidable garbage collection pressure.
    _scratchMatrix: new THREE.Matrix4(),
    _scratchScale: new THREE.Vector3(),
    _scratchRotation: new THREE.Matrix4(),
    _scratchRotation2: new THREE.Matrix4(),
    _scratchRotation3: new THREE.Matrix4(),
    _seenKeys: new Set(),
    lastLineZoom: null,
    onAdd(map, gl) {
      this.map = map;
      this.camera = new THREE.Camera();
      this.scene = new THREE.Scene();
      // World-space lighting for the hi-detail selected model. The other marker
      // models use MeshBasicMaterial, so these lights do not change them. The
      // sun light is driven from the real solar position every frame
      // (s3dUpdateSceneSun); these values are just the pre-first-frame state.
      // The hemisphere sky axis MUST be +z: this scene is Z-up, and the default
      // (0,1,0) points along the north/south horizontal, giving horizontal
      // wing surfaces a 50/50 sky/ground mix instead of the white sky fill.
      const hemi = new THREE.HemisphereLight(0xffffff, 0x2a3542, 0.55);
      hemi.position.set(0, 0, 1);
      const sun = new THREE.DirectionalLight(0xffffff, 2.0);
      sun.position.set(-0.45, -0.7, 1.0);
      const fill = new THREE.DirectionalLight(0xffffff, 0.25);
      fill.position.set(0.75, 0.45, 0.35);
      this.scene.add(hemi, sun, fill);
      this._sun = sun; this._hemi = hemi; this._fill = fill;
      this.scene.add(lines.tracks, lines.replay, lines.progress, lines.stations, airspaceGroup, taskGroup);
      this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      this._gl = gl;
      this.renderer.autoClear = false;
      // Procedural sky environment for the hi-detail model's clearcoat and
      // canopy (unlit marker materials ignore it). Painted per pixel to this
      // scene's axes and repainted whenever the real sun moves; the generator
      // is kept alive for those throttled regenerations.
      try {
        const sky = document.createElement('canvas');
        // 512x256 equirect feeds PMREM's ~256-px face resolution, keeping the
        // horizon and the few-degree sun disc crisp in reflections.
        sky.width = 512; sky.height = 256;
        this._sky = { canvas, arrowCtx: sky.getContext('2d') };
        this._pmrem = new THREE.PMREMGenerator(this.renderer);
        arrowCtx.s3dPaintSkyEnv(this, Math.PI * 0.75, 40 * arrowCtx.S3D_RAD(), 1);
        const tex = new THREE.CanvasTexture(sky);
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        this.scene.environment = this._pmrem.fromEquirectangular(tex).texture;
        tex.dispose();
      } catch (_) {}
    },
    render(gl, args) {
      if (arrowCtx.map3dPaused()) return;
      // Clustered bulk and full 3D markers are mutually exclusive; never render both.
      if (arrowCtx.s3dBulkZoomActive()) {
        // In bulk mode only priority markers exist as full DOM/WebGL markers.
        // Render their models (e.g. the selected sailplane) instead of hiding
        // everything; the rest of the fleet stays in the clustered source.
        const hasPriority = [...arrowCtx.map3dDomMarkers().values()].some(it =>
          it.el && (it.el.classList.contains('selected') ||
            it.el.classList.contains('focused') ||
            arrowCtx.isEmergency(it.popupData || {})));
        if (!hasPriority) {
          for (const m of this.models.values()) m.visible = false;
          arrowCtx.s3dUpdateDomMarkerPositions();
          return;
        }
      }

      const matrix = args?.defaultProjectionData?.mainMatrix;
      if (!matrix || !this.renderer || !this.scene || !arrowCtx.map3dDomMarkers()) return;
      const _rtNow = performance.now();
      if (arrowCtx.s3dRenderLastEndMs()) {
        const _gap = _rtNow - arrowCtx.s3dRenderLastEndMs();
        arrowCtx.s3dRenderGapEmaMs = arrowCtx.s3dRenderGapEmaMs ? arrowCtx.s3dRenderGapEmaMs * 0.9 + _gap * 0.1 : _gap;
      }
      const _rt0 = _rtNow;
      let _rtDomMs = 0;
      arrowCtx.s3dCountFrame();
      // Solar-real lighting rig: the fixed "summer afternoon" sun (see
      // s3dUpdateSceneSun). Trig per frame is trivial; the env repaint inside
      // is throttled by a quantized signature.
      try {
        arrowCtx.s3dUpdateSceneSun(this, this.map.getCenter().lat);
      } catch (_) {}
      arrowCtx.s3dResizeThreeLines(this.map.getZoom());
      const seen = this._seenKeys;
      seen.clear();
      // One frame token for every marker projected by this WebGL render, so the
      // DOM marker pass can reuse the exact same screen points.
      const projectionFrame = ++arrowCtx.s3dProjectionFrame;
      // Canvas size is read once per WebGL frame; every marker projection and
      // DOM-position pass below reuses it instead of forcing layout per marker.
      arrowCtx.s3dInvalidateViewportSize();
      arrowCtx.s3dViewportSize();
      arrowCtx.setMainMatrix(matrix);

      // Render identical 3D WebGL models in both 3D terrain and globe modes.
      for (const [key, item] of arrowCtx.map3dDomMarkers().entries()) {
        if (!Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
        seen.add(key);
        let rLon = item.lon, rLat = item.lat, rAlt = item.alt;
        const smooth = arrowCtx.isFollowedLiveMarker(item) ? arrowCtx.liveFollowSmooth() : null;
        const replaySmooth = (arrowCtx.replayActive() && arrowCtx.replayFollowAddress() && (key === `rfocus:active` || key === `rpts:${arrowCtx.replayFollowAddress()}`))
          ? (window.__replayCourseSmooth ||= {}) : null;
        {
          const pos = arrowCtx.s3dEffectiveMarkerPos(item);
          if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
            rLat = pos.lat; rLon = pos.lon; if (pos.alt != null) rAlt = pos.alt;
          }
        }
        // At close zoom the marker model is large in world units. Lift moving
        // aircraft a little further above the terrain so low-altitude gliders
        // do not clip into hillsides. Stationary/landed aircraft must stay on
        // the ground instead of floating above it. The DOM overlay projects
        // through s3dMarkerClearanceForItem() so both agree on the altitude.
        const markerClearance = arrowCtx.s3dMarkerClearanceForItem(item);
        const elevation = arrowCtx.autoGlobeActive() ? 0 : arrowCtx.s3dRenderAltitude(rLon, rLat, rAlt, markerClearance, arrowCtx.s3dFpvLiftSkip(item));
        let projectedPt = null;
        if (arrowCtx.autoGlobeActive()) {
          projectedPt = arrowCtx.map3d().project?.([rLon, rLat]);
          if (projectedPt && Number.isFinite(projectedPt.x) && Number.isFinite(projectedPt.y) && arrowCtx.s3dGlobePointOnFront(rLon, rLat, projectedPt)) {
            arrowCtx.s3dSetCachedScreenProjection(item, projectedPt, null, projectionFrame);
          } else {
            projectedPt = null;
            item.s3dProjFrame = -1;
            item.s3dProjX = undefined;
            item.s3dProjY = undefined;
          }
        } else if (matrix) {
          const pt = arrowCtx.s3dProjectMercatorWithMatrix(
            arrowCtx.s3dMercatorX(rLon), arrowCtx.s3dMercatorY(rLat), elevation * arrowCtx.s3dMercatorUnit(rLat), matrix);
          if (pt) {
            projectedPt = pt;
            arrowCtx.s3dSetCachedScreenProjection(item, pt, matrix, projectionFrame);
          }
        }
        // Reuses the cached point above; falls back to its own projection if
        // the WebGL projection matrix is unavailable on this frame. The DOM
        // pass reads s3dEffectiveMarkerPos() itself, so the model and its
        // halo/label/HUD always come from one position source.
        { const _domT0 = performance.now(); arrowCtx.s3dUpdateDomMarkerPosition(item); _rtDomMs += performance.now() - _domT0; }
        // Refreshed once per marker upsert, not once per render frame.
        const type = item.s3dType || arrowCtx.getResolvedType(item.popupData || {});
        let color = item.s3dColor || arrowCtx.s3dResolveColor(arrowCtx.s3dMarkerColor(item), arrowCtx.THEME().accent);
        const zoomNow = Number(this.map.getZoom()) || 14;
        const liveAddr = key.startsWith('live:') ? arrowCtx.canonicalAddress(key.slice(5)) : null;
        const emphasized = !!item.el?.classList?.contains('selected') ||
          !!item.el?.classList?.contains('focused') ||
          (liveAddr && (arrowCtx.selectedTracks().has(liveAddr) ||
            arrowCtx.inAnyGroup?.(liveAddr) ||
            arrowCtx.pinnedAircraft().has(liveAddr) ||
            arrowCtx.followedAddress() === liveAddr ||
            arrowCtx.isLiveHudActive(liveAddr)));
        // Off-screen non-emphasized markers keep their old lazy behaviour;
        // emphasized markers get their model built even when the cached
        // projection is stale so the focused aircraft never loses its model.
        if (item.onScreen === false && !emphasized) continue;
        // Focused gliders, paragliders and hang gliders use their track-dot
        // colour so the 3D wing/body matches the list/track marker. Group
        // aircraft without a selected track fall back to the roster colour.
        // Emergency aircraft are the exception: they keep the red from
        // --marker-color.
        const trackDotType = type === 1 || type === 6 || type === 7 || type === 20;
        if (trackDotType && emphasized && liveAddr && !arrowCtx.isEmergency(item.popupData || {})) {
          const track = arrowCtx.selectedTracks().get(liveAddr);
          const trackColor = track?.color
            || (arrowCtx.inAnyGroup?.(liveAddr) ? arrowCtx.rosterMemberColor?.(liveAddr) : '');
          if (trackColor) color = arrowCtx.s3dResolveColor(trackColor, color);
        }
        // Gate: unselected aircraft get no WebGL model below the zoom gate,
        // and stationary (landed) aircraft get none at any zoom — the DOM
        // vector icon replaces the model in both cases, so a wide view or a
        // full ground lineup never builds or draws 3D meshes. Ground stations
        // are landmarks and stay modeled; emphasized aircraft are never gated.
        const gSpeed = Number(item.popupData?.speed);
        const gSeenMs = arrowCtx.displaySeenMs(item.popupData || {});
        const gAgeM = gSeenMs > 0 ? arrowCtx.serverNow() - gSeenMs : NaN;
        const gStale = Number.isFinite(gAgeM) && gAgeM > arrowCtx.liveSeenDotFreshMs(item.popupData || {});
        // Parked Airtribune trackers go quiet for minutes: a stale fix must
        // not resurrect the model for a pilot the device itself reports as
        // landed (FNT79), so device-landed counts even when stale (slow
        // reported speed in the same packet still required).
        const gDeviceLanded = gStale && Number.isFinite(gSpeed) && gSpeed < 5 && arrowCtx.getDisplayStatus(item.popupData || {}) === 'Landed well';
        // A single sub-5 km/h fix is NOT landed: ground speed is airspeed ±
        // wind, and circling in a thermal (or flying upwind) dips under it
        // while clearly airborne. Use the same history-based inference as the
        // 2D icons (sustained low speed + AGL evidence) and veto with a known
        // high AGL, so only genuinely parked aircraft lose their model.
        const gAgl = arrowCtx.rawAglFor(item.popupData || {});
        const gSpeedLow = !gStale && Number.isFinite(gSpeed) && gSpeed < 5;
        let lowSpeedSamples = gSpeedLow ? 1 : 0;
        const aglSamples = (typeof arrowCtx.lastAglPosCache === 'function' && item?.popupData?.address)
          ? arrowCtx.lastAglPosCache().get(item.popupData.address)
          : null;
        if (gSpeedLow && Array.isArray(aglSamples) && aglSamples.length) {
          lowSpeedSamples = 0;
          for (let i = aglSamples.length - 1; i >= 0 && lowSpeedSamples < 2; i--) {
            const sp = aglSamples[i]?.speed;
            if (Number.isFinite(sp) && sp < 5) lowSpeedSamples++;
            else break;
          }
        }
        const gInferredStationary = (gSpeedLow && lowSpeedSamples >= 2)
          ? arrowCtx.inferActivityFor(item.popupData || {}) === 'Stationary'
          : false;
        const gLandedNow = gDeviceLanded || (gInferredStationary && Number.isFinite(gAgl) && gAgl <= 40);
        // Hysteresis: brief slow/thermalling dips must not flip an airborne
        // marker to the small landed DOM icon; require sustained landed state.
        // Ungate immediately when it moves again.
        const gNowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (gLandedNow) { if (!item._gLandedSince) item._gLandedSince = gNowMs; }
        else item._gLandedSince = 0;
        const gLanded = gLandedNow && (gNowMs - item._gLandedSince) >= 15000;
        const isRetrieveMarker = !!(item?.popupData?.address && typeof arrowCtx.compIsRetrieve === 'function' && arrowCtx.compIsRetrieve(item.popupData.address));
        // Car markers (inferred Driving / device Vehicle) and walking markers
        // (FANET/inferred Walking) are DOM markers by design: the van/walker
        // SVG is the 3D marker, so the aircraft model must never cover it -
        // emphasized or not. Retrieve markers stay DOM-only too.
        const isCarMarker = !!item._isCarMarker;
        const isWalkingMarker = !!item._isWalkingMarker;
        // Extrapolation-stale live markers: ground/landed ones lose the 3D model
        // (DOM icon replaces it) so a silent parked aircraft doesn't hang as a
        // live-looking model. Airborne (flying) stale markers keep their 3D model;
        // staleness is shown via the label/seen dot (s3dUpdateMarkerStateClasses).
        // The followed aircraft is exempt — its pose comes from liveFollowSmooth.
        const gStaleExtrap = !!item._liveExtrap?.stale &&
          !(liveAddr && arrowCtx.followedAddress() === liveAddr);
        const gated = isRetrieveMarker || isCarMarker || isWalkingMarker ||
          (gStaleExtrap && type !== arrowCtx.S3D_STATION_TYPE() && gLanded) ||
          (!emphasized && type !== arrowCtx.S3D_STATION_TYPE() &&
            (zoomNow < arrowCtx.S3D_MODEL_ZOOM_GATE() || gLanded));
        if (gated) {
          const hiddenModel = this.models.get(key);
          if (hiddenModel) hiddenModel.visible = false;
          if (item.el) {
            // Only signal on an actual change: the ground-spot cloud must
            // drop this marker's dot even at low zoom with a still camera.
            if (item.el.classList.contains('s3d-model-visible')) {
              item.el.classList.remove('s3d-model-visible');
              arrowCtx.s3dModelClassChanged?.();
            }
            // Size the icon like the model would be: the same zoom shrink as
            // the WebGL marker plus the landed and stale states.
            const gatedScale =
              Math.max(0.62, Math.min(1.12, 0.72 + (zoomNow - 10) * 0.055)) *
              (gLanded && !isCarMarker && !isWalkingMarker ? 0.5 : 1) *
              (gStale ? 0.78 : 1) *
              (emphasized ? 1 : arrowCtx.S3D_UNSELECTED_MARKER_SCALE()) * arrowCtx.s3dMarkerSizeFactor();
            item.el.style.setProperty('--marker-scale', gatedScale.toFixed(3));
            // Apparent on-screen span (px) for the click picker: the DOM wrap
            // is base-px × gatedScale, so half of that is the pick radius.
            // (Inside this block: gatedScale is block-scoped — referencing it
            // outside threw ReferenceError per gated marker, aborting the
            // whole arrow-layer render and freezing SVG marker positions
            // while panning/zooming. Regression from the pick-radius fix.)
            item._s3dApparentPx = (Number(item.s3dMarkerPx) > 0 ? Number(item.s3dMarkerPx) : 30) * gatedScale;
          }
          continue;
        }
        // Selected/focused/followed aircraft always use their high-detail
        // model; it scales up with zoom so the extra geometry and PBR shading
        // are available at every zoom level. Unselected sailplanes use the
        // same sailplane family at mid quality, flattened into a single unlit
        // mesh (baked shading, two draw calls); every other type uses its own
        // flattened low template above the gate and no model below it or when
        // stationary.
        const lod = emphasized ? 'selectedHi' : 'low';
        const templateKey = arrowCtx.s3dTemplateKey(type, color, lod);
        let model = this.models.get(key);
        if (!model || model.userData.templateKey !== templateKey) {
          if (model) { this.scene.remove(model); arrowCtx.s3dDisposeObject(model); }
          model = arrowCtx.s3dCreateMarkerInstance(type, color, lod);
          if (!model && lod !== 'low') model = arrowCtx.s3dCreateMarkerInstance(type, color, 'low');
          if (!model) continue;
          this.models.set(key, model);
          this.scene.add(model);
          // Fresh children: force the panel-line visibility decision to re-run.
          item._s3dLinesHidden = null;
        }
        model.visible = true;
        // Only signal on an actual change: the ground-spot cloud must pick
        // this marker up even at low zoom with a still camera.
        if (item.el && !item.el.classList.contains('s3d-model-visible')) {
          item.el.classList.add('s3d-model-visible');
          arrowCtx.s3dModelClassChanged?.();
        }
        const fpvHide = (arrowCtx.replayActive() && arrowCtx.replayFpvActive() && key === 'rfocus:active') ||
          (!arrowCtx.replayActive() && arrowCtx.followFpvActive() && arrowCtx.followedAddress() && key === `live:${arrowCtx.followedAddress()}`);
        if (fpvHide) {
          const hiddenModel = this.models.get(key);
          if (hiddenModel) hiddenModel.visible = false;
          if (item.el) { item.el.style.display = 'none'; item.s3dLastDisplay = 'none'; }
          continue;
        }
        if (item.onScreen === false) {
          const hiddenModel = this.models.get(key);
          if (hiddenModel) hiddenModel.visible = false;
          continue;
        }
        const mcX = arrowCtx.s3dMercatorX(rLon), mcY = arrowCtx.s3dMercatorY(rLat);
        // Convert the model to a fixed on-screen size at every zoom. The
        // template's bounding size and per-model pixel size keep each marker
        // consistent while its origin stays at lat/lon/alt.
        const metersPerPixel = 40075016.686 * Math.cos(rLat * Math.PI / 180) /
          (512 * Math.pow(2, this.map.getZoom()));
        const unit = arrowCtx.s3dMercatorUnit(rLat);
        const mcZ = elevation * unit;
        const baseMarkerPx = model.userData.markerPx ?? arrowCtx.S3D_ARROW_PX();
        // Keep the model readable without letting it dominate: modest zoom
        // scaling plus a slight boost for the selected/followed aircraft.
        const zoomScale = Math.max(0.62, Math.min(1.12, 0.72 + (zoomNow - 10) * 0.055));
        const nowS = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        // Unselected traffic eases to 90% of the selected marker size; the
        // eased scale also gives a smooth grow/shrink on selection changes.
        // Ground stations are not aircraft and keep their full marker.
        const unselectedScale = type === arrowCtx.S3D_STATION_TYPE() ? 1 : arrowCtx.S3D_UNSELECTED_MARKER_SCALE();
        const sizeFactor = type === arrowCtx.S3D_STATION_TYPE() ? 1 : arrowCtx.s3dMarkerSizeFactor();
        const targetSel = emphasized ? arrowCtx.S3D_SELECTED_MARKER_SCALE() : unselectedScale;
        if (!Number.isFinite(item._sizeScale)) item._sizeScale = targetSel;
        else {
          const dtS = Math.max(0.016, Math.min(0.2, (nowS - (item._sizeAt || nowS)) / 1000));
          item._sizeScale += (targetSel - item._sizeScale) * (1 - Math.exp(-dtS / 0.12));
        }
        item._sizeAt = nowS;
        const modelSeenMs = arrowCtx.displaySeenMs(item.popupData || {});
        const ageM = modelSeenMs > 0 ? arrowCtx.serverNow() - modelSeenMs : NaN;
        const staleModel = Number.isFinite(ageM) && ageM > arrowCtx.liveSeenDotFreshMs(item.popupData || {});
        const speedModel = Number(item.popupData?.speed);
        // Landed/stationary aircraft are drawn at half size in 3D so they do not
        // read as airborne traffic; ground stations keep their full marker.
        // A replay point with no fix at the playhead carries the last known
        // speed (often 0) - a data gap, not a landed aircraft. Halving there
        // made the marker flicker at half size on every gap, several times a
        // second at 20x.
        const landedModel = type !== arrowCtx.S3D_STATION_TYPE() && !staleModel && !item._replayNoFix && gLanded;
        const landedScale = landedModel ? 0.5 : 1;
        const dimModel = staleModel ? 0.78 : 1;
        // Both branches share the fleet zoomScale; emphasized keeps a constant
        // 1.34x ratio vs unselected (1.206 vs 0.9 eased scales) at every zoom.
        // Emphasized sizing uses the type base px (the selectedHi template's
        // hardcoded 72 would shrink sailplanes); stations keep template sizing.
        const emphBasePx = type === arrowCtx.S3D_STATION_TYPE() ? baseMarkerPx
          : type === 1 ? arrowCtx.S3D_GLIDER_PX()
          : type === 6 ? arrowCtx.S3D_HANG_GLIDER_PX()
          : (type === 7 || type === 20) ? arrowCtx.S3D_PARAGLIDER_PX()
          : type === 3 ? arrowCtx.S3D_HELICOPTER_PX()
          : type === 9 ? arrowCtx.S3D_JET_PX()
          : (type === 2 || type === 5 || type === 8) ? arrowCtx.S3D_POWERED_PX()
          : type === 13 ? arrowCtx.S3D_DRONE_PX() : arrowCtx.S3D_ARROW_PX();
        let markerPx = emphasized
          ? emphBasePx * zoomScale * item._sizeScale * landedScale
          : baseMarkerPx * zoomScale * item._sizeScale * dimModel * landedScale;
        markerPx *= sizeFactor;
        // True scale: physical size only (template span -> typical real span),
        // bypassing emphasis/landed/stale size modifiers. Stations exempt;
        // bulk-clustered aircraft use native dots, not models, so exempt too.
        if (arrowCtx.s3dTrueScaleEnabled() && type !== arrowCtx.S3D_STATION_TYPE()) {
          // Fall back to type-derived span/modelId if the cached s3d-models
          // module predates spanX/modelId (stale SW pair) so true scale
          // still applies instead of silently skipping.
          const spanX = Number(model.userData.spanX) || Number(model.userData.modelSize);
          const fallbackId = type === 1 ? 'glider' : type === 6 ? 'hangglider'
            : (type === 7 || type === 20) ? 'paraglider' : type === 3 ? 'helicopter'
            : type === 9 ? 'jet' : (type === 2 || type === 5 || type === 8) ? 'powered'
            : type === 13 ? 'drone' : null;
          const realSpan = arrowCtx.S3D_TRUE_SPAN_M()[model.userData.modelId || fallbackId];
          if (Number.isFinite(spanX) && spanX > 0 && Number.isFinite(realSpan) && metersPerPixel > 0) {
            markerPx = realSpan / metersPerPixel;
          }
        } else {
          // Shrink markers with camera distance (also shrinks on zoom-out as
          // camera pulls away); labels stay fixed via domScale.
          const cam = this.camera?.position;
          if (cam) {
            const dx = mcX - cam.x, dy = mcY - cam.y, dz = mcZ - cam.z;
            const distM = Math.sqrt(dx * dx + dy * dy + dz * dz) / Math.max(1e-9, unit);
            markerPx *= Math.max(0.35, Math.min(1, 1600 / Math.max(1, distM)));
          }
        }
        // The DOM halo/label follow the same half-size state and scale ratio.
        // CSS scales from --marker-scale so a routine style refresh cannot undo it.
        const domScale = landedScale * (emphasized ? arrowCtx.S3D_SELECTED_MARKER_SCALE() : unselectedScale) * sizeFactor;
        if (item._s3dDomScale !== domScale) {
          item._s3dDomScale = domScale;
          item.el?.style?.setProperty('--marker-scale', String(domScale));
        }
        const scaleFactor = metersPerPixel * markerPx / model.userData.modelSize;
        // Ease the applied world scale toward its target (same tau as the
        // selection _sizeScale ease above): raw zoom / terrain eye-altitude
        // swings during pan/zoom animations otherwise overshoot for a few
        // frames and markers visibly swell, then settle back.
        let appliedScale = scaleFactor;
        if (Number.isFinite(item._s3dScaleSmooth)) {
          const dtF = Math.max(0.016, Math.min(0.2, (nowS - (item._s3dScaleAt || nowS)) / 1000));
          item._s3dScaleSmooth += (scaleFactor - item._s3dScaleSmooth) * (1 - Math.exp(-dtF / 0.12));
          appliedScale = item._s3dScaleSmooth;
        } else {
          item._s3dScaleSmooth = scaleFactor;
        }
        item._s3dScaleAt = nowS;
        // Apparent on-screen span (px) of the applied (smoothed) model for
        // the click picker: back out of scaleFactor's definition.
        item._s3dApparentPx = metersPerPixel > 0 && Number.isFinite(appliedScale)
          ? appliedScale * model.userData.modelSize / metersPerPixel
          : markerPx;
        // WebGL line width is always 1 px, so panel/outline lines cannot scale
        // with the model. Once the marker is large they only alias and shimmer,
        // so drop them above this size instead of pretending they scale.
        const hidePanelLines = markerPx >= arrowCtx.S3D_PANEL_LINE_MAX_PX();
        const hideSuspensionLines = markerPx < arrowCtx.S3D_PG_LINES_MIN_PX();
        if (item._s3dLinesHidden !== hidePanelLines || item._s3dSuspHidden !== hideSuspensionLines) {
          item._s3dLinesHidden = hidePanelLines;
          item._s3dSuspHidden = hideSuspensionLines;
          for (const child of model.children) {
            if (!child.isLineSegments) continue;
            child.visible = !hidePanelLines &&
              !(hideSuspensionLines && child.userData?.s3dSuspensionLines);
          }
        }
        let smoothCourse = (smooth && Number.isFinite(smooth.courseDeg)) ? smooth.courseDeg : null;
        // Non-followed live markers already have a turn-rate-limited course in
        // their extrapolation state; using it avoids re-easing the raw packet
        // bearing (which read as a sharp tug on each poll).
        if (smoothCourse == null && !arrowCtx.replayActive() && typeof item.key === 'string' && item.key.startsWith('live:')) {
          const ex = item._liveExtrap;
          if (ex && Number.isFinite(ex.courseDeg)) smoothCourse = ex.courseDeg;
        }
        if (smoothCourse == null && replaySmooth) {
          const target = Number(item.popupData?.course);
          if (Number.isFinite(target)) {
            const t = ((target % 360) + 360) % 360;
            const nowR = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            if (!Number.isFinite(replaySmooth.course)) { replaySmooth.course = t; replaySmooth.at = nowR; }
            else {
              const dtR = Math.max(0.016, Math.min(0.2, (nowR - (replaySmooth.at || nowR)) / 1000));
              replaySmooth.at = nowR;
              let d = ((t - replaySmooth.course + 540) % 360) - 180;
              const step = d * (1 - Math.exp(-dtR / 0.08)); // fluid turning
              replaySmooth.course = ((replaySmooth.course + step) % 360 + 360) % 360;
            }
            smoothCourse = replaySmooth.course;
          }
        }
        let course = smoothCourse;
        const targetCourse = Number(item.popupData?.course);
        if (!Number.isFinite(course) && Number.isFinite(targetCourse)) {
          // Smooth the model heading for every live marker (not just the
          // followed one); raw per-packet course jitters at low speed.
          const nowC = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          if (!Number.isFinite(item._courseSmooth)) {
            item._courseSmooth = targetCourse;
            item._courseAt = nowC;
          } else {
            const dtC = Math.max(0.016, Math.min(0.4, (nowC - (item._courseAt || nowC)) / 1000));
            item._courseAt = nowC;
            const dC = ((targetCourse - item._courseSmooth + 540) % 360) - 180;
            if (Math.abs(dC) > 0.25) {
              item._courseSmooth = ((item._courseSmooth + dC * (1 - Math.exp(-dtC / 0.55))) % 360 + 360) % 360;
            }
          }
          course = item._courseSmooth;
        }
        const rot = Number.isFinite(course) ? -course * Math.PI / 180 : 0;

        // Attitude: nose up/down from climb vs ground speed, bank from the
        // turn rate estimated over a trailing heading window. The window is
        // in track time (replayTsMs in replay, wall time live) so it always
        // spans several fixes at any playback speed: replay heading is
        // piecewise-constant between fixes, and differentiating it frame by
        // frame pulsed the bank between the cap and flat while circling.
        // The windowed rate is pre-smoothed (like the FPV bank) and the
        // output smoothed again, so entry/exit rolls in over ~1-2 s while a
        // sustained turn holds a steady bank.
        const climbMs = Number(item.popupData?.climb);
        const speedKmh = Number(item.popupData?.speed);
        const speedMs = Number.isFinite(speedKmh) ? Math.max(1, speedKmh / 3.6) : null;
        const nowA = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const dtAtt = Math.max(0.016, Math.min(0.2, (nowA - (item._attAt || nowA)) / 1000));
        item._attAt = nowA;
        // The bank history is a REPLAY-time window and the turn rate is a
        // replay-time signal, so the smoothers must advance in replay time
        // too: with wall-time constants a 30x turn is over before the bank
        // has moved (measured: 12 deg/s turn -> 0.2 deg bank).
        const replayTimeScale = (arrowCtx.replayActive() && Number.isFinite(arrowCtx.replaySpeed())) ? Math.max(1, arrowCtx.replaySpeed()) : 1;
        const dtAttEff = dtAtt * replayTimeScale;
        let pitchTarget = 0;
        if (Number.isFinite(climbMs) && Number.isFinite(speedMs)) {
          pitchTarget = Math.max(-0.22, Math.min(0.22, Math.atan2(climbMs, speedMs)));
        }
        const BANK_WINDOW_MS = 6000;
        const bankStamp = arrowCtx.replayActive() ? arrowCtx.replayTsMs() : nowA;
        let rateTrackDegS = 0;
        if (Number.isFinite(course) && Number.isFinite(bankStamp)) {
          const gapWallMs = Number.isFinite(item._bankSampleAt) ? nowA - item._bankSampleAt : Infinity;
          let resetBank = !Array.isArray(item._bankHist) || !item._bankHist.length || !Number.isFinite(item._bankSampleCourse) || gapWallMs > 1500;
          if (!resetBank && arrowCtx.replayActive() && Number.isFinite(item._bankSampleStamp)) {
            const expected = arrowCtx.replayRafId() !== null ? gapWallMs * arrowCtx.replaySpeed() * arrowCtx.replayDirection() : 0;
            if (Math.abs((bankStamp - item._bankSampleStamp) - expected) > 2500) resetBank = true;
          }
          const stampDelta = Number.isFinite(item._bankSampleStamp) ? Math.abs(bankStamp - item._bankSampleStamp) : Infinity;
          // Sample every 100 ms of the SAME clock as the history: the old wall
          // gate was 3 s of replay at 30x, aliasing the rate inside the 6 s
          // window. (Live: bankStamp is wall time, so this is unchanged.)
          if (resetBank || stampDelta >= 100) {
            if (resetBank) {
              item._bankHist = [[bankStamp, course]];
              item._bankUnwrapped = course;
            } else {
              const dU = ((course - item._bankSampleCourse + 540) % 360) - 180;
              item._bankUnwrapped = (Number.isFinite(item._bankUnwrapped) ? item._bankUnwrapped : course) + dU;
              const h = item._bankHist;
              const lastEntry = h[h.length - 1];
              if (lastEntry && lastEntry[0] === bankStamp) lastEntry[1] = item._bankUnwrapped;
              else h.push([bankStamp, item._bankUnwrapped]);
              while (h.length > 1 && Math.abs(bankStamp - h[0][0]) > BANK_WINDOW_MS) h.shift();
              while (h.length > 300) h.shift();
            }
            item._bankSampleCourse = course;
            item._bankSampleAt = nowA;
            item._bankSampleStamp = bankStamp;
          }
          const hNow = item._bankHist;
          if (Array.isArray(hNow) && hNow.length > 1) {
            const spanSec = (hNow[hNow.length - 1][0] - hNow[0][0]) / 1000;
            if (Math.abs(spanSec) >= 0.3) rateTrackDegS = (hNow[hNow.length - 1][1] - hNow[0][1]) / spanSec;
          }
          const dtRate = Math.max(0.016, Math.min(0.2, (nowA - (item._bankRateAt || nowA)) / 1000));
          item._bankRateSmooth = (item._bankRateSmooth || 0) + (rateTrackDegS - (item._bankRateSmooth || 0)) * (1 - Math.exp(-dtRate * replayTimeScale / 1.2));
        } else {
          item._bankRateSmooth = (item._bankRateSmooth || 0) * Math.exp(-dtAttEff / 1.2);
        }
        item._bankRateAt = nowA;
        // Coordinated turn: tan φ = v·ω / g. Tighter turns and higher
        // speeds bank steeper, exactly like a real aircraft; atan
        // saturates instead of snapping and slow aircraft stay flat.
        // The ×1.5 gain on tan φ is visual: paragliders/hang gliders bank
        // well past the coordinated φ in a thermal (brake + pendulum), and
        // at ~10 m/s the pure formula only reaches ~20° — too flat to read.
        // Fast types are already near their caps, so the gain just
        // saturates them smoothly instead of exaggerating.
        const turnRateRad = (item._bankRateSmooth || 0) * Math.PI / 180;
        const vBank = Number.isFinite(speedMs) ? speedMs : 0;
        const bankCap = arrowCtx.s3dBankCapRad(type);
        const bankTarget = Math.max(-bankCap, Math.min(bankCap, Math.atan2(vBank * turnRateRad * 1.5, 9.81)));
        item._pitchSmooth = (item._pitchSmooth || 0) + (pitchTarget - (item._pitchSmooth || 0)) * (1 - Math.exp(-dtAttEff / 0.45));
        item._bankSmooth = (item._bankSmooth || 0) + (bankTarget - (item._bankSmooth || 0)) * (1 - Math.exp(-dtAttEff / 0.8));

        const m = this._scratchMatrix
          .makeTranslation(mcX, mcY, mcZ)
          .scale(this._scratchScale.set(unit * appliedScale, -unit * appliedScale, unit * appliedScale))
          .multiply(this._scratchRotation.makeRotationZ(rot))
          .multiply(this._scratchRotation2.makeRotationX(item._pitchSmooth || 0))
          .multiply(this._scratchRotation3.makeRotationY(item._bankSmooth || 0));
        model.matrixAutoUpdate = false;
        model.matrix.copy(m);
        // Size --halo-px for every modeled marker (not only haloed ones): the
        // name tag's offset derives from it, and the static CSS fallback
        // misplaces tags whenever the apparent model size differs from the
        // base marker px (zoom/pitch). The ring itself stays selected-only
        // via CSS opacity; the variable is harmless on other markers.
        if (!arrowCtx.autoGlobeActive()) {
          arrowCtx.s3dUpdateHaloScale(item, projectedPt, elevation, matrix, mcX, mcY, mcZ, metersPerPixel, unit, markerPx);
        }
      }
      for (const [key, model] of this.models) {
        if (seen.has(key)) continue;
        this.scene.remove(model);
        arrowCtx.s3dDisposeObject(model);
        this.models.delete(key);
      }
      // Fold the map's mercator->clip matrix into the camera's view matrix so
      // three.js computes every object's modelViewMatrix on the CPU in double
      // precision, with the large mercator translation (~0.5) already applied.
      // Uploading the per-object mercator matrix on its own instead makes the
      // vertex shader add tiny local offsets (a scaled marker is ~1e-6) to a
      // ~0.5-magnitude translation in float32, quantising every vertex to a
      // ~2 m grid that visibly warped the sailplane's wings at close zoom.
      // With the combined matrix the per-vertex float32 error is ~1e-7 clip
      // units (well under 0.001 px). Lighting and env reflections stay
      // world-anchored: view-space normals and light directions transform
      // consistently through the same matrix.
      this.camera.matrixAutoUpdate = false;
      this.camera.matrix.fromArray(matrix).invert();
      this.camera.updateMatrixWorld(true);
      this.camera.projectionMatrix.identity();
      this.camera.projectionMatrixInverse.identity();
      this.renderer.resetState();
      this.renderer.render(this.scene, this.camera);
      arrowCtx.s3dNoteRenderTiming(performance.now() - _rt0, _rtDomMs, this.renderer);
    },
    onRemove() {
      // setStyle({ diff: false }) tears this layer down and recreates it. The
      // tube geometries/materials live in the line groups, not in models, so
      // they must be disposed here or every style swap leaks GPU memory.
      for (const group of Object.values(this.lines || {})) {
        arrowCtx.s3dDisposeObject(group);
        group.clear?.();
      }
      if (this.airspaceGroup) { arrowCtx.s3dDisposeObject(this.airspaceGroup); this.airspaceGroup.clear?.(); }
      if (this.taskGroup) { arrowCtx.s3dDisposeObject(this.taskGroup); this.taskGroup.clear?.(); }
      for (const model of this.models.values()) arrowCtx.s3dDisposeObject(model);
      this.models.clear();
      this.scene?.clear?.();
      this.renderer?.dispose();
    }
  };
}

export function initS3dArrowLayer(c) {
  arrowCtx = c;
}

export { s3dCreateArrowLayer };

// WebGL recovery: context-loss recovery, resume handling and the 3D health
// watchdog with its recreation budget. Extracted from app.js Dec 21 2026. Live
// state stays in app.js and is reached through webglCtx accessors.

let webglCtx = null;

function bindWebglContextRecovery(canvas) {
  if (!canvas || canvas._ognCtxRecoveryBound) return;
  canvas._ognCtxRecoveryBound = true;
  // The lost/restored state is global, but listeners live per-canvas: a stale
  // canvas from a recreated map must not poison the new map's state (its
  // removal can fire a late webglcontextlost). Only the current map's canvas
  // reports.
  const isCurrentCanvas = () => { try { return webglCtx.map3d?.getCanvas?.() === canvas; } catch (_) { return false; } };
  canvas.addEventListener('webglcontextlost', e => {
    if (!isCurrentCanvas()) return;
    e.preventDefault();
    webglCtx.s3dContextLost = true;
    webglCtx.s3dContextLostAtMs = Date.now();
    // Escalation check in case the browser never restores this context.
    s3dScheduleHealthRecheck(16000);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!isCurrentCanvas()) return;
    webglCtx.s3dContextLost = false;
    webglCtx.s3dContextLostAtMs = 0;
    recoverAfterResume();
  });
}
function s3dContextIsLost() {
  // Once the arrow layer exists its GL context is the shared MapLibre context:
  // trust the ground truth over the event flag (which can be stale).
  try { const gl = webglCtx.s3dArrowLayer?._gl; if (gl) return !!gl.isContextLost?.(); } catch (_) {}
  return webglCtx.s3dContextLost;
}
function s3dScheduleHealthRecheck(delayMs) {
  if (webglCtx.s3dHealthRecheckTimer) clearTimeout(webglCtx.s3dHealthRecheckTimer);
  webglCtx.s3dHealthRecheckTimer = setTimeout(() => {
    webglCtx.s3dHealthRecheckTimer = null;
    s3dCheck3DHealth('recheck');
  }, delayMs);
}
function s3dCheck3DHealth(source) {
  if (!webglCtx.map3d || !webglCtx.map3dActive() || webglCtx._s3dRecreating3D) return;
  const now = Date.now();
  const lost = s3dContextIsLost();
  let canvas = null;
  try { canvas = webglCtx.map3d.getCanvas?.(); } catch (_) {}
  if (webglCtx.map3dReady && !lost) {
    if (canvas && (canvas.width === 0 || canvas.height === 0)) {
      if (!webglCtx.s3dZeroSizeSinceMs) webglCtx.s3dZeroSizeSinceMs = now;
      try { webglCtx.resize3D(); } catch (_) {}
      try { webglCtx.map3d.triggerRepaint?.(); } catch (_) {}
      if (now - webglCtx.s3dZeroSizeSinceMs > 10000) s3dRecreate3DMap('zero-size canvas');
      else s3dScheduleHealthRecheck(5000);
      return;
    }
    if (webglCtx.s3dHealthRecheckTimer) { clearTimeout(webglCtx.s3dHealthRecheckTimer); webglCtx.s3dHealthRecheckTimer = null; }
    webglCtx.s3dZeroSizeSinceMs = 0;
    webglCtx.s3dNotReadySinceMs = 0;
    webglCtx.s3dStyleRetryAtMs = 0;
    webglCtx.s3dRecreate3DCount = 0;
    return;
  }
  if (lost) {
    const lostFor = now - (webglCtx.s3dContextLostAtMs || webglCtx.s3dNotReadySinceMs || webglCtx.s3dMapCreatedAtMs() || now);
    if (lostFor > 15000) s3dRecreate3DMap('context lost');
    else s3dScheduleHealthRecheck(4000);
    return;
  }
  const stuckFor = now - (webglCtx.s3dNotReadySinceMs || webglCtx.s3dMapCreatedAtMs() || now);
  if (!webglCtx.s3dStyleRetryAtMs && stuckFor > 15000) webglCtx.s3dRetry3DStyleLoad();
  else if (stuckFor > 45000) {
    let styleLoaded = false;
    try { styleLoaded = !!webglCtx.map3d.isStyleLoaded?.(); } catch (_) {}
    s3dRecreate3DMap(`style never loaded (${Math.round(stuckFor / 1000)}s, styleLoaded=${styleLoaded})`);
  }
  else s3dScheduleHealthRecheck(4000);
}
async function s3dRecreate3DMap(reason) {
  if (webglCtx._s3dRecreating3D || !webglCtx.map3d || !webglCtx.map3dActive()) return;
  if (webglCtx.s3dRecreate3DCount >= 2) {
    if (!webglCtx.s3dRecreateToastShown) {
      webglCtx.s3dRecreateToastShown = true;
      webglCtx.showToast('3D map could not start. Refresh the page to recover.');
    }
    return;
  }
  webglCtx._s3dRecreating3D = true;
  webglCtx.s3dRecreate3DCount++;
  if (webglCtx.s3dHealthRecheckTimer) { clearTimeout(webglCtx.s3dHealthRecheckTimer); webglCtx.s3dHealthRecheckTimer = null; }
  console.warn(`Recreating 3D map (${reason})`);
  let cam = null;
  try {
    const c = webglCtx.map3d.getCenter?.();
    if (c) cam = { center: [c.lng, c.lat], zoom: webglCtx.map3d.getZoom?.(), pitch: webglCtx.map3d.getPitch?.(), bearing: webglCtx.map3d.getBearing?.() };
  } catch (_) {}
  webglCtx.s3dRecreatedCamera = cam;
  webglCtx.s3dStyleSwapSeq++;
  webglCtx.s3dClearStartupWatchdog();
  const oldMap = webglCtx.map3d;
  webglCtx.map3d = null;
  webglCtx.map3dReady = false;
  webglCtx.s3dArrowLayer = null;
  webglCtx.s3dContextLost = false;
  webglCtx.s3dContextLostAtMs = 0;
  webglCtx.s3dStyleRetryAtMs = 0;
  webglCtx.s3dZeroSizeSinceMs = 0;
  try { oldMap.remove?.(); } catch (_) {}
  try { webglCtx.compass3DControl().getContainer()?.replaceChildren?.(); } catch (_) {}
  try { webglCtx.s3dInvalidateTerrainCaches(); } catch (_) {}
  const el3d = webglCtx.$('map3d');
  if (el3d) el3d.hidden = false;
  try {
    await webglCtx.ensure3DMap();
    webglCtx.sync3DMapVisibility();
    webglCtx.resize3D();
  } catch (err) {
    console.warn('3D map recreation failed:', err);
  } finally {
    webglCtx._s3dRecreating3D = false;
  }
}
function recoverAfterResume() {
  try { webglCtx.map().invalidateSize({ pan: false }); } catch (_) {}
  try { webglCtx.resize3D(); } catch (_) {}
  try { webglCtx.s3dInvalidateViewportSize(); } catch (_) {}
  try { webglCtx.s3dMarkerGeoJsonSig = ''; } catch (_) {}
  for (const item of webglCtx.map3dDomMarkers().values()) {
    item.s3dProjFrame = -1;
    item.s3dProjX = undefined;
    item.s3dProjY = undefined;
    item.s3dLastDisplay = null;
  }
  webglCtx.s3dProjectionFrame++;
  try { webglCtx.syncAll3DData(); } catch (_) {}
  try { webglCtx.s3dUpdateDomMarkerPositions(); } catch (_) {}
  try { webglCtx.map3d?.triggerRepaint?.(); } catch (_) {}
  try { webglCtx.ensureMarkerSmoothRaf(); } catch (_) {}
  try { s3dCheck3DHealth('resume'); } catch (_) {}
}

export function initWebglRecovery(c) {
  webglCtx = c;
}

export { bindWebglContextRecovery, s3dContextIsLost, s3dScheduleHealthRecheck, s3dCheck3DHealth, s3dRecreate3DMap, recoverAfterResume };

// View mode: 2D/3D/globe switching, the auto-globe projection blend, the 3D base
// style (satellite/terrain vector) and the view-mode control. Extracted from
// app.js Dec 21 2026. Live state stays in app.js and is reached through viewCtx
// accessors.

let viewCtx = null;

function buildSatelliteVectorStyle() {
  if (viewCtx.s3dSatVectorStyleBuilt) return Promise.resolve(viewCtx.MAP3D_BASE_STYLES().satellite);
  if (!viewCtx.s3dSatVectorStylePromise) {
    if (viewCtx.s3dSatVectorFailedAtMs && Date.now() - viewCtx.s3dSatVectorFailedAtMs < viewCtx.S3D_SAT_VECTOR_FAIL_COOLDOWN_MS()) {
      return Promise.reject(new Error('OFM dark style recently failed'));
    }
    viewCtx.s3dSatVectorStatus = 'pending';
    viewCtx.s3dSatVectorStylePromise = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), viewCtx.S3D_SAT_VECTOR_FETCH_TIMEOUT_MS());
      try {
        // Same extraction as the 2D label overlay (basemaps.js): one label set
        // for both views, hidden here until the Satellite Labels switch is on.
        // basemaps.js is browser-only (Leaflet global at eval) while this module
        // must stay node-importable for the unit checks, so load it lazily here.
        const { ofmSatLabelLayers, OFM_DARK_STYLE_URL } = await import('./basemaps.js');
        const res = await fetch(OFM_DARK_STYLE_URL, { signal: ctrl.signal });
        if (!res.ok) throw new Error('OFM dark style ' + res.status);
        const dark = await res.json();
        const omt = dark.sources?.openmaptiles;
        if (!omt?.url || !Array.isArray(dark.layers)) throw new Error('OFM dark style shape');
        const labelLayers = ofmSatLabelLayers(dark, { visibility: 'none' });
        if (!labelLayers.length) throw new Error('OFM dark style has no label layers');
        viewCtx.s3dSatLabelLayerIds = labelLayers.map(l => l.id);
        viewCtx.s3dSatVectorStyleBuilt = true;
        viewCtx.s3dSatVectorStatus = 'built';
        return viewCtx.decorateSatelliteStyle({
          version: 8,
          glyphs: dark.glyphs,
          ...(dark.sprite ? { sprite: dark.sprite } : {}),
          sources: {
            esri: viewCtx.MAP3D_BASE_STYLES().satellite.sources.esri,
            openmaptiles: omt
          },
          layers: [
            { id: 'esri-sat', type: 'raster', source: 'esri' },
            ...labelLayers
          ]
        });
      } finally { clearTimeout(timer); }
    })().catch(err => { console.warn('Satellite vector style build failed:', err); viewCtx.s3dSatVectorStylePromise = null; viewCtx.s3dSatVectorStatus = 'failed'; viewCtx.s3dSatVectorFailedAtMs = Date.now(); throw err; });
  }
  return viewCtx.s3dSatVectorStylePromise;
}
function syncAutoGlobeProjection(zoomVal = null) {
  if (!viewCtx.map3d() || !viewCtx.map3dActive || viewCtx.map3dPaused()) return;
  // `zoomVal` should be a number; null means use current zoom from map.
  // Number(null) === 0, which would incorrectly force globe mode at zoom 0.
  const z = zoomVal != null ? Number(zoomVal) : Number(viewCtx.map3d().getZoom?.());
  if (!Number.isFinite(z)) return;
  try { viewCtx.syncLabelsForZoom?.(); } catch (_) {}
  // Pure function of zoom (no hysteresis): autoGlobeActive means "not
  // fully mercator". The projection expression itself morphs the basemap
  // between z3 and z5; this boolean only gates the discrete behaviours
  // (bulk reset, sky, model/task-label projection paths, button globe
  // dot) on the flip across GLOBE_BLEND_MERCATOR_ZOOM.
  const nextGlobe = z < viewCtx.GLOBE_BLEND_MERCATOR_ZOOM();
  const enteringGlobe = nextGlobe && !viewCtx.autoGlobeActive;
  const exitingGlobe = !nextGlobe && viewCtx.autoGlobeActive;
  if (enteringGlobe) {
    // Snapshot orientation for the zoom-coupled correction blend below
    // (replaces the old instant north reset at the flip).
    viewCtx.globeEntryOrient = {
      pitch: Number(viewCtx.map3d().getPitch?.()) || 0,
      bearing: Number(viewCtx.map3d().getBearing?.()) || 0,
      roll: Number(viewCtx.map3d().getRoll?.()) || 0
    };
  }
  if (nextGlobe !== viewCtx.autoGlobeActive) {
    viewCtx.autoGlobeActive = nextGlobe;
    viewCtx.s3dBulkFallback = false;
    viewCtx.s3dBulkModeActive = false;
    viewCtx.s3dBulkReset();
    viewCtx.apply3DProjectionAndSky();
    // The zoom-coupled blend below owns the entering-globe correction;
    // keep maybeResetNorthPitchForLowZoom from also easing on zoomend.
    if (enteringGlobe) viewCtx.lowZoomNorthPitchApplied = true;
    viewCtx.s3dInvalidateTerrainCaches();
    viewCtx.$('mapWrap')?.classList.toggle('view-globe', viewCtx.autoGlobeActive);
    syncViewModeControl();
    if (viewCtx.map3dReady) {
      viewCtx.syncAll3DData();
      viewCtx.positionMeasure3D();
      viewCtx.updateMeasureReadout();
    }
  }
  if (exitingGlobe) viewCtx.globeEntryOrient = null;
  // Zoom-coupled pitch/orientation correction: blend the entry orientation
  // to north-upright as globeness rises z5 -> z3, completing exactly at
  // full globe. Zooming back in does not restore the entry orientation
  // (same semantics as the old reset); the snapshot clears at g>=1 so
  // manual rotation at full-globe zoom is free again.
  if (viewCtx.autoGlobeActive && viewCtx.globeEntryOrient) {
    const g = Math.max(0, Math.min(1,
      (viewCtx.GLOBE_BLEND_MERCATOR_ZOOM() - z) / (viewCtx.GLOBE_BLEND_MERCATOR_ZOOM() - viewCtx.GLOBE_BLEND_FULL_ZOOM())));
    if (g > 0) {
      const { pitch, bearing, roll } = viewCtx.globeEntryOrient;
      const bearingDelta = (((0 - bearing) % 360) + 540) % 360 - 180;
      const normBearing = (b) => ((b + 540) % 360) - 180;
      try {
        viewCtx.map3d().jumpTo?.({
          pitch: pitch * (1 - g),
          bearing: normBearing(bearing + bearingDelta * g),
          roll: roll * (1 - g)
        });
      } catch (err) {}
      if (g >= 1) viewCtx.globeEntryOrient = null;
    }
  }
}
function set3DBaseStyle(key) {
  const styles = viewCtx.MAP3D_BASE_STYLES();
  if (!styles[key]) return;
  if (viewCtx.map3dBaseKey === key) {
    // Re-selecting satellite must still land the vector label style: the
    // first entry races the build with a budget and applies the raster
    // fallback when it misses, and a same-key selection used to return
    // early - so the upgrade could never apply at all.
    const appliedVector = !!viewCtx.map3d()?.getStyle()?.layers?.some(l => /^satlabel-/.test(l.id));
    if (!(key === 'satellite' && viewCtx.s3dSatVectorStyleBuilt && viewCtx.map3dReady && !appliedVector)) return;
  }
  const seq = ++viewCtx.s3dStyleSwapSeq;
  const prevKey = viewCtx.map3dBaseKey;
  const prevStyle = viewCtx.MAP3D_BASE_STYLES()[prevKey] || viewCtx.MAP3D_BASE_STYLES().liberty;
  viewCtx.map3dBaseKey = key;
  viewCtx.savedBaseLayer = viewCtx.VIEW3D_TO_BASE()[key] || viewCtx.savedBaseLayer;
  viewCtx.updateMapAttribution();
  if (!viewCtx.map3d()) return;
  viewCtx.map3dReady = false;
  viewCtx.s3dNotReadySinceMs = Date.now();
  viewCtx.s3dStyleRetryAtMs = 0;
  // Clear terrain before swapping styles; MapLibre cannot recompile the DEM
  // shader while its source is being removed by setStyle().
  try { viewCtx.map3d().setTerrain(null); } catch (err) {}
  let recovering = false;
  const sourceFor = k => (k === 'topo' ? 'opentopo' : k === 'satellite' ? 'esri' : 'openmaptiles');

  const waitForStyle = (targetKey, allowRecovery) => {
    const expectedSource = sourceFor(targetKey);
    let attempts = 0;
    const finish = () => {
      if (seq !== viewCtx.s3dStyleSwapSeq || !viewCtx.map3d()) return;
      let style = null;
      try { style = viewCtx.map3d().getStyle(); } catch (err) {
        if (allowRecovery && !recovering) recover('getStyle failed', err);
        return;
      }
      let loaded = false;
      try { loaded = !!viewCtx.map3d().isStyleLoaded?.(); } catch (err) {}
      if (!loaded || !style?.sources?.[expectedSource]) {
        // A stalled style must not leave map3dReady false forever.
        if (++attempts >= 60) {
          if (allowRecovery && !recovering) recover('style did not finish loading');
          else viewCtx.showToast('Could not switch 3D map style. Reload the page to restore 3D.');
          return;
        }
        setTimeout(finish, 100);
        return;
      }
      try {
        viewCtx.setup3DLayers();
      } catch (err) {
        if (allowRecovery && !recovering) recover('layer setup failed', err);
        else viewCtx.showToast('Could not set up 3D map layers. Reload the page to restore 3D.');
        return;
      }
      viewCtx.map3dReady = true;
      viewCtx.syncAll3DData();
    };
    setTimeout(finish, 100);
  };

  const recover = (reason, err) => {
    if (seq !== viewCtx.s3dStyleSwapSeq || !viewCtx.map3d() || recovering) return;
    recovering = true;
    console.warn('3D base style swap failed:', reason, err || '');
    viewCtx.map3dBaseKey = prevKey;
    let retries = 0;
    const applyRecovery = () => {
      if (seq !== viewCtx.s3dStyleSwapSeq || !viewCtx.map3d()) return;
      try { viewCtx.map3d().setTerrain(null); } catch (e) {}
      try {
        // Force a clean rebuild of the previous style, including custom layers.
        viewCtx.map3d().setStyle(prevStyle, { diff: false });
      } catch (restoreErr) {
        if (++retries < 5) {
          setTimeout(applyRecovery, 200);
          return;
        }
        console.warn('3D style recovery failed:', restoreErr);
        viewCtx.showToast('Could not restore the 3D map style. Reload the page to recover.');
        // Last chance: if the previous style is actually loaded, keep 3D usable.
        try {
          const style = viewCtx.map3d().getStyle();
          if (viewCtx.map3d().isStyleLoaded?.() && style?.sources?.[sourceFor(prevKey)]) {
            viewCtx.setup3DLayers();
            viewCtx.map3dReady = true;
            viewCtx.syncAll3DData();
          }
        } catch (e) {}
        return;
      }
      waitForStyle(prevKey, false);
    };
    applyRecovery();
  };

  // Force a clean rebuild instead of a diff: the old style still contains the
  // custom DEM/GeoJSON sources that would otherwise collide with setup3DLayers().
  const applyStyle = () => {
    if (seq !== viewCtx.s3dStyleSwapSeq || !viewCtx.map3d()) return;
    try {
      viewCtx.map3d().setStyle(viewCtx.MAP3D_BASE_STYLES()[key], { diff: false });
    } catch (err) {
      recover('setStyle threw', err);
      return;
    }
    waitForStyle(key, true);
  };
  if (key === 'satellite') {
    // Upgrade sat3d labels to vector before applying. The constructed style is
    // stored even when the budget race is lost - the fetch keeps running and a
    // later satellite selection (same-key re-selection included, above)
    // applies it. No automatic mid-session swap: it tore down terrain and left
    // 3D blank while the vector style loaded.
    Promise.race([
      buildSatelliteVectorStyle().then(constructed => { viewCtx.MAP3D_BASE_STYLES().satellite = constructed; }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('sat-vector budget')), viewCtx.S3D_SAT_VECTOR_BUDGET_MS())),
    ])
      .catch(() => {})
      .finally(applyStyle);
  } else {
    applyStyle();
  }
}
function syncViewModeControl() {
  const button = viewCtx.view3DModeControl()?._button;
  if (!button) return;
  const is3D = viewCtx.map3dActive;
  const isGlobe = is3D && viewCtx.autoGlobeActive;
  const label = is3D ? '3D' : '2D';
  button.innerHTML = `<span class="mode-btn-main">${label}</span>` +
    `<span class="mode-btn-dots" aria-hidden="true">` +
    `<span class="mode-dot${!is3D ? ' on' : ''}"></span>` +
    `<span class="mode-dot${is3D && !isGlobe ? ' on' : ''}"></span>` +
    `<span class="mode-dot globe${isGlobe ? ' on' : ''}"></span>` +
    `</span>`;
  button.title = isGlobe
    ? 'Globe view (auto) active — tap for 2D map'
    : is3D ? '3D terrain view active — tap for 2D map' : '2D map active — tap for 3D terrain';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(is3D ? '3d' : '2d'));
  button.classList.toggle('active', is3D);
  button.classList.toggle('globe', isGlobe);

  const compass = viewCtx.compass3DControl().getContainer();
  if (compass) compass.hidden = !is3D;
}
// Latest mode requested while an async 3D activation is in flight. The busy
// guard used to drop it, so a 2D request during 3D startup was lost and the
// activation still landed in 3D. The last request wins and is applied after
// activation settles.
let pendingViewModeRequest = null;
function drainPendingViewMode() {
  const pending = pendingViewModeRequest;
  if (pending == null) return;
  pendingViewModeRequest = null;
  setViewMode(pending);
}
async function setViewMode(nextMode) {
  // No manually-settable globe mode: a stray 'globe' request just turns
  // 3D on, and auto-globe follows from zoom alone.
  const normalizedMode = (nextMode === '3d' || nextMode === 'globe' || nextMode === true) ? '3d' : '2d';
  const turningOn = normalizedMode === '3d';
  // Queue before the no-op check: during 3D activation map3dActive/viewMode3D
  // still read 2D, so an explicit 2D request would otherwise return as a
  // no-op and let the activation win.
  if (viewCtx._setViewModeBusy) { pendingViewModeRequest = normalizedMode; return; }
  if (turningOn === viewCtx.map3dActive && viewCtx.viewMode3D === normalizedMode) return;
  const el3d = viewCtx.$('map3d');

  // MapLibre measures its container on init, so reveal it before creating the map.
  if (turningOn && !viewCtx.map3d()) el3d.hidden = false;
  if (turningOn) {
    viewCtx._setViewModeBusy = true;
    let activated = false;
    try {
      activated = await viewCtx.ensure3DMap();
    } catch (err) {
      // Phones have no console: surface why 3D activation died (also lands in
      // the diagnostics report).
      viewCtx.note3DError?.('3d activation: ' + (err?.message || err));
      try { viewCtx.showToast('3D view failed: ' + (err?.message || err)); } catch (_) {}
    } finally {
      viewCtx._setViewModeBusy = false;
    }
    if (!activated) {
      // 3D is unavailable: keep the current view, restore the Leaflet base
      // layer if it was deferred for a 3D boot, and drop any retry.
      if (!viewCtx.map3dActive) el3d.hidden = true;
      pendingViewModeRequest = null;
      viewCtx.ensure2DBaseLayer?.();
      return;
    }
    // The user asked to go back to 2D while activation was in flight: keep
    // the 2D view (the 3D map stays built for a later toggle).
    if (pendingViewModeRequest === '2d') {
      pendingViewModeRequest = null;
      if (!viewCtx.map3dActive) {
        el3d.hidden = true;
        viewCtx.ensure2DBaseLayer?.();
        return;
      }
    }
  }

  const was3D = viewCtx.map3dActive;
  viewCtx.viewMode3D = normalizedMode;
  viewCtx.map3dActive = turningOn;
  viewCtx.savedViewMode = viewCtx.viewMode3D;
  viewCtx.saveMenuPrefs();

  el3d.hidden = !viewCtx.map3dActive;
  viewCtx.$('mapWrap').classList.toggle('view3d', viewCtx.map3dActive);
  viewCtx.syncTrackLayersOnMap();
  viewCtx.sync3DMapVisibility();
  if (viewCtx.map3dActive) viewCtx.s3dCheck3DHealth('activate');
  viewCtx.syncReplayChaseButton(); viewCtx.syncFollowChaseButton();
  viewCtx.syncMeasureCursor();
  viewCtx.renderMeasure();

  if (viewCtx.map3dActive) {
    if (!was3D) {
      // Leaflet's popup pane is reparented above the map, so hiding the map pane
      // alone would leave 2D popups floating over the 3D canvas.
      for (const popup of [...viewCtx.openPopups()]) {
        try { viewCtx.map().closePopup(popup); } catch (err) {}
      }
      viewCtx.openPopups().clear();
      viewCtx.popupMoveSnapshot = null;
      set3DBaseStyle(viewCtx.BASE_TO_3D()[viewCtx.currentLayerSelection().baseLayer] || 'liberty');
      viewCtx.resize3D();
    }
    let activeZoom = Number.isFinite(Number(viewCtx.pending3DFocusZoom()))
      ? Math.max(2, Math.min(18, Number(viewCtx.pending3DFocusZoom())))
      : (Number.isFinite(Number(viewCtx.map3d()?.getZoom?.()))
          ? Number(viewCtx.map3d().getZoom())
          : Math.max(2, Math.min(18, viewCtx.map().getZoom() + 1)));
    if (viewCtx.map3dReady && !was3D) {
      const c = viewCtx.map().getCenter();
      const leafletZoom = viewCtx.map().getZoom();
      if (!viewCtx.applyPending3DFocus(true)) {
        const zoom = viewCtx.consume3DActivationZoom();
        activeZoom = zoom;
        viewCtx.arm3DCameraStop(c.lng, c.lat, zoom, true);
        viewCtx.map3d().jumpTo({ center: [c.lng, c.lat], zoom });
      } else {
        activeZoom = viewCtx.map3d().getZoom?.() ?? activeZoom;
      }
      viewCtx.restoreLeafletZoomFor3DActivation(leafletZoom);
      viewCtx.maybeResetNorthPitchForLowZoom();
    }
    viewCtx.autoGlobeActive = Number.isFinite(Number(activeZoom)) &&
      Number(activeZoom) < viewCtx.GLOBE_BLEND_MERCATOR_ZOOM();
    viewCtx.s3dBulkFallback = false;
    viewCtx.s3dBulkModeActive = false;
    viewCtx.s3dBulkReset();
    viewCtx.s3dInvalidateTerrainCaches();
    viewCtx.$('mapWrap').classList.toggle('view-globe', viewCtx.autoGlobeActive);
    syncViewModeControl();
    viewCtx.apply3DProjectionAndSky();
    // Defer expensive operations to avoid UI lag during rapid toggling
    if (viewCtx.viewModeSwitchTimer) {
      clearTimeout(viewCtx.viewModeSwitchTimer);
    }
    viewCtx.viewModeSwitchPending = true;
    viewCtx.viewModeSwitchTimer = setTimeout(() => {
      viewCtx.viewModeSwitchPending = false;
      if (viewCtx.map3dActive && viewCtx.map3dReady) {
        viewCtx.syncAll3DData();
        viewCtx.positionMeasure3D();
        viewCtx.updateMeasureReadout();
      }
      viewCtx.s3dInvalidateTerrainCaches();
    }, 100);  // Debounce by 100ms
  } else {
    // Leaving 3D while CC/FPV was driving: do one final Leaflet sync so the 2D
    // map resumes at the last 3D view (the live sync is guarded in chase modes).
    if (was3D && viewCtx.map3dReady) {
      try {
        const c = viewCtx.map3d().getCenter();
        if (c) viewCtx.map().setView([c.lat, c.lng], Math.max(1, Math.min(18, Math.round(viewCtx.map3d().getZoom() - 1))), { animate: false });
      } catch (_) {}
    }
    viewCtx.autoGlobeActive = false;
    viewCtx.$('mapWrap').classList.remove('view-globe');
    syncViewModeControl();
    viewCtx.apply3DProjectionAndSky();
    for (const st of viewCtx.map3dDomPopupState().values()) {
      if (st.popup && st.popup.isOpen()) st.popup.remove();
    }
    viewCtx.disableReplayCameraMode({ noCamera: true });
    viewCtx.disableFollowCameraMode({ noCamera: true });
    viewCtx.syncWatchHud();
    // 2D task layer must re-evaluate the bulk-spot state for the restored
    // Leaflet zoom (the moveend from setView above is not guaranteed).
    viewCtx.syncTaskLayer()?.();
    viewCtx.syncReplayChaseButton(); viewCtx.syncFollowChaseButton();
    if (viewCtx.replayActive()) {
      if (!viewCtx.map().hasLayer(viewCtx.replayGroup())) viewCtx.replayGroup().addTo(viewCtx.map());
      if (!viewCtx.map().hasLayer(viewCtx.replayFocusGroup())) viewCtx.replayFocusGroup().addTo(viewCtx.map());
      if (viewCtx.tracksVisible() && !viewCtx.map().hasLayer(viewCtx.replayTrackGroup())) viewCtx.replayTrackGroup().addTo(viewCtx.map());
      viewCtx.updateReplayFocusMarker();
    } else if (viewCtx.followedAddress()) {
      const fa = viewCtx.findAircraftByAddress(viewCtx.followedAddress());
      if (fa && Number.isFinite(fa.lat) && Number.isFinite(fa.lon)) {
        viewCtx.map().setView([fa.lat, fa.lon], Math.max(viewCtx.map().getZoom(), viewCtx.FOLLOW_START_ZOOM()), { animate: false });
      }
    }
    viewCtx.ensure2DBaseLayer?.();
    requestAnimationFrame(() => viewCtx.map().invalidateSize({ pan: false, animate: false }));
  }
  viewCtx.syncWindFlow();
  drainPendingViewMode();
}

export function initViewMode(c) {
  viewCtx = c;
}

export { buildSatelliteVectorStyle, syncAutoGlobeProjection, set3DBaseStyle, syncViewModeControl, setViewMode, s3dHasWebGL2 };

// 3D helpers: painting the procedural sky environment and the 3D popup
// controller. Extracted from app.js Dec 21 2026. Live state stays in app.js and
// is reached through skyCtx accessors.

let skyCtx = null;

function s3dPaintSkyEnv(layer, sunAz, sunEl, dayF) {
  const { canvas, skyCtx } = layer._sky;
  const W = canvas.width, H = canvas.height;
  const img = skyCtx.createImageData(W, H);
  const data = img.data;
  const sunX = Math.cos(sunEl) * Math.sin(sunAz);
  const sunY = -Math.cos(sunEl) * Math.cos(sunAz); // scene +y is south
  const sunZ = Math.sin(sunEl);
  const mix = (a, b, t) => a + (b - a) * t;
  for (let py = 0; py < H; py++) {
    const dirY = Math.sin(((py + 0.5) / H - 0.5) * Math.PI);
    const cosP = Math.sqrt(Math.max(0, 1 - dirY * dirY));
    for (let px = 0; px < W; px++) {
      const long = ((px + 0.5) / W - 0.5) * Math.PI * 2;
      // Three.js samples this texture with u = atan2(dir.z, dir.x), so the
      // column angle maps to (dx, dz) = (cos long, sin long) - NOT the reverse.
      // Getting this backwards mirrors the whole env in elevation: up-facing
      // surfaces would sample the horizon band and the sun disc would reflect
      // from the wrong sky position.
      const dx = Math.cos(long) * cosP;
      const dz = Math.sin(long) * cosP;
      const elD = Math.asin(Math.max(-1, Math.min(1, dz))) / skyCtx.S3D_RAD();
      let r, g, b;
      if (elD >= 0) {
        const k = Math.pow(Math.min(1, elD / 60), 0.65); // horizon -> zenith
        r = mix(0xdc, 0x8f, k); g = mix(0xea, 0xc7, k); b = mix(0xf7, 0xff, k);
      } else {
        const k = Math.min(1, -elD / 20); // ground haze -> dark ground
        r = mix(0x7b, 0x1a, k); g = mix(0x8b, 0x22, k); b = mix(0x99, 0x2a, k);
      }
      // Night falls toward dark navy.
      r = mix(0x10, r, dayF); g = mix(0x16, g, dayF); b = mix(0x28, b, dayF);
      // Sun disc + soft halo, matched to the directional light direction.
      const cosSun = dx * sunX + dirY * sunY + dz * sunZ;
      const sunAng = Math.acos(Math.max(-1, Math.min(1, cosSun)));
      if (sunAng < 3.5 * skyCtx.S3D_RAD()) {
        const core = Math.max(0, 1 - sunAng / (3.5 * skyCtx.S3D_RAD()));
        r = mix(r, 255, core); g = mix(g, 250, core); b = mix(b, 230, core);
      } else if (sunAng < 9 * skyCtx.S3D_RAD() && elD > -6) {
        const halo = (1 - (sunAng - 3.5 * skyCtx.S3D_RAD()) / (5.5 * skyCtx.S3D_RAD())) * 0.5 * dayF;
        r = mix(r, 255, halo); g = mix(g, 244, halo); b = mix(b, 214, halo);
      }
      const idx = (py * W + px) * 4;
      data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
    }
  }
  skyCtx.putImageData(img, 0, 0);
}
function s3dCreatePopupController(key) {
  const el = document.createElement('div');
  // Same markup as Leaflet's popup, so 2D and 3D share all .leaflet-popup styles.
  el.className = 'leaflet-popup ogn-2d-in-3d-popup ogn-3d-leaflet-popup';
  el.innerHTML = `
    <a class="leaflet-popup-close-button" href="#close" aria-label="Close popup">&times;</a>
    <div class="leaflet-popup-content-wrapper"><div class="leaflet-popup-content"></div></div>
    <div class="leaflet-popup-tip-container"><div class="leaflet-popup-tip"></div></div>
  `;
  const contentEl = el.querySelector('.leaflet-popup-content');
  el.querySelector('.leaflet-popup-close-button').addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    skyCtx.map3dDomPopupState().get(key)?.popup?.remove();
  });
  const controller = {
    el,
    htmlSig: null,
    isOpen: () => el.isConnected,
    getElement: () => el,
    addTo: () => {
      skyCtx.s3dPopupPane().appendChild(el);
      skyCtx.s3dPositionPopup(el);
      return controller;
    },
    // A matching signature skips the DOM teardown/rebuild. Callers without a
    // signature (e.g. the Track action replacing the popup body) always write.
    setHTML: (html, sig = null) => {
      if (sig !== null && sig === controller.htmlSig && el.isConnected) return false;
      const st = skyCtx.map3dDomPopupState().get(key);
      const detailsEl = el.querySelector('[data-popup-details]');
      if (detailsEl && st) st.detailsOpen = detailsEl.open;
      if (st) skyCtx.s3dUnbindPopupDetails(st);
      contentEl.innerHTML = html;
      controller.htmlSig = sig;
      skyCtx.s3dPositionPopup(el);
      return true;
    },
    remove: () => {
      const st = skyCtx.map3dDomPopupState().get(key);
      const detailsEl = el.querySelector('[data-popup-details]');
      if (detailsEl && st) st.detailsOpen = detailsEl.open;
      if (st) skyCtx.s3dUnbindPopupDetails(st);
      el.remove();
    }
  };
  return controller;
}

export function initS3dExtra(c) {
  skyCtx = c;
}

export { s3dPaintSkyEnv, s3dCreatePopupController };
