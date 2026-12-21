// 3D map terrain sampling and DEM caches: MapLibre terrain queries with
// retryable-miss caching, the Terrarium tile decoder behind AGL estimates, the
// marker footprint sampler, and the degraded/refresh/retry state machine.
// Extracted from app.js Dec 20 2026 as the first slice of the 3D engine split.
// initS3dMap(ctx) receives getters for the live 3D state; caches are exported
// back for the rest of the app and the G bridge.

import { s3dWrapLon } from './geo.js';
import { positionMeasure3D, updateMeasureReadout } from './measure.js';

let ctx = null;

const AGL_DEM_ZOOM = 12;
const AGL_DEM_TILE_SIZE = 512;
const AGL_DEM_ERROR_TTL_MS = 60000;
const AGL_DEM_TILE_LIMIT = 200;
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
  if (!ctx.map3d() || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const now = Date.now();
  const cached = s3dTerrainElevationCache.get(key);
  if (cached && (cached.value != null || now - cached.at < S3D_TERRAIN_NULL_TTL_MS)) {
    return cached.value;
  }
  let value = null;
  try {
    const queried = ctx.map3d().queryTerrainElevation?.([lng, lat]);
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
  const now = Date.now();
  const cached = aglDemTiles.get(key);
  if (cached?.status === 'ok' && cached.data) return cached.data;
  if (cached?.status === 'loading') return null;
  if (cached?.status === 'error' && now - cached.at < AGL_DEM_ERROR_TTL_MS) return null;

  const entry = { status: 'loading', data: null, at: now, promise: null };
  aglDemTiles.set(key, entry);
  aglPruneTileCache();
  const url = ctx.MAP3D_DEM_URL()
    .replace('{z}', String(zoom))
    .replace('{x}', String(x))
    .replace('{y}', String(y));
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
    });
  return null;
}

function aglGroundElevation(lng, lat) {
  const c = aglTileCoord(lng, lat);
  if (!c) return null;
  const tile = aglLoadTile(c.x, c.y, c.zoom, c.key);
  if (tile) return aglTerrariumHeight(tile, c.px, c.py);
  if (ctx.map3dActive() && ctx.map3dReady()) {
    const queried = s3dQueryTerrainElevation(lng, lat);
    if (Number.isFinite(queried)) return queried;
  }
  return null;
}

// Half-zoom buckets keep the sampled footprint stable enough to cache while
// still matching the visible marker size as the camera zooms.
function s3dTerrainZoomBucket() {
  const zoom = Number.isFinite(ctx.map3d()?.getZoom?.()) ? ctx.map3d().getZoom() : 14;
  return Math.round(zoom * 2) / 2;
}

function s3dTerrainSingleSample() {
  const zoom = Number.isFinite(ctx.map3d()?.getZoom?.()) ? ctx.map3d().getZoom() : 14;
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
    const q = ctx.map3d()?.queryTerrainElevation?.([lng, lat]);
    if (!Number.isFinite(q)) return null;
    let ex = Number(ctx.map3d().getTerrain?.()?.exaggeration);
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

export { AGL_DEM_ZOOM, AGL_DEM_TILE_SIZE, AGL_DEM_ERROR_TTL_MS, AGL_DEM_TILE_LIMIT, aglDemTiles, S3D_TERRAIN_SAMPLE_MIN_M, S3D_TERRAIN_SAMPLE_MAX_M, S3D_TERRAIN_SINGLE_SAMPLE_MAX_ZOOM, s3dTerrainRefreshRaf, s3dTerrainVersion, S3D_TERRAIN_NULL_TTL_MS, S3D_GROUND_CACHE_MAX, s3dTerrainDegraded, s3dTerrainErrorNotifiedAtMs, s3dTerrainRetryTimer, s3dTerrainElevationCache, s3dGroundElevationCache, S3D_TERRAIN_REFRESH_DEBOUNCE_MS, s3dTerrainRefreshTimer, s3dQueryTerrainElevation, aglTileCoord, aglTerrariumHeight, aglPruneTileCache, aglLoadTile, aglGroundElevation, aglGroundElevationAsync, s3dTerrainZoomBucket, s3dTerrainSingleSample, s3dTerrainSampleRadiusM, s3dTerrainMaxM, s3dTerrainFootprintMaxM, s3dRenderAltitude, s3dScheduleTerrainRefresh, s3dScheduleTerrainRefreshDebounced, s3dScheduleTerrainRetry, s3dIsDemErrorEvent, s3dMarkTerrainDegraded, s3dMarkTerrainRecovered, rawTerrainElevation, rawTerrainMaxM, S3D_MERCATOR_CIRCUMFERENCE, s3dMercatorX, s3dMercatorY, s3dMercatorUnit, s3dLastMainMatrix, s3dViewportSizeCache, s3dViewportSizeDirty, s3dInvalidateViewportSize, s3dViewportSize, s3dGetMainProjectionMatrix, s3dProjectMercatorWithMatrix, s3dGlobePointOnFront, s3dProject3DPoint, s3dUnprojectAtElevation, s3dUnproject3DPoint, s3dProjectGroundPoint };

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
  if (valid.length < AGL_STATIONARY_MIN_POINTS) return false;
  const newest = valid[valid.length - 1];
  const recent = valid.filter(p => newest[3] - p[3] <= AGL_STATIONARY_WINDOW_S);
  if (recent.length < AGL_STATIONARY_MIN_POINTS) return false;
  if (newest[3] - recent[0][3] < AGL_STATIONARY_MIN_SPAN_S) return false;
  const base = recent[recent.length - 1];
  for (const p of recent) {
    if (distMeters(p[0], p[1], base[0], base[1]) > AGL_STATIONARY_JITTER_M) return false;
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
  const canvas = ctx.map3d()?.getCanvas?.();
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
// render; callers fall back to `ctx.map3d().project`.
function s3dGetMainProjectionMatrix() {
  if (!ctx.map3d()) return null;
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
  if (!Number.isFinite(clipW) || clipW <= 1e-7) return null;
  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  const x = (ndcX + 1) * 0.5 * width;
  const y = (1 - ndcY) * 0.5 * height;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function s3dGlobePointOnFront(lng, lat, pt) {
  if (!ctx.autoGlobeActive() || !ctx.map3d() || !pt) return true;
  try {
    const c = ctx.map3d().getCenter?.();
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return true;
    const toRad = Math.PI / 180;
    const lat1 = c.lat * toRad, lat2 = lat * toRad;
    const dLat = (lat - c.lat) * toRad;
    const dLon = s3dWrapLon(lng - c.lng) * toRad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    const ang = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))); // radians, center angle
    const R = 6371008.8;
    const zoom = Number(ctx.map3d().getZoom?.());
    if (!Number.isFinite(zoom)) return ang <= Math.PI / 2;
    // Visible horizon from camera distance above a sphere: cos(h)=R/(R+h).
    // Derive camera distance from the same perspective projection used for 3D.
    const canvas = ctx.map3d().getCanvas?.();
    const heightPx = canvas?.clientHeight || canvas?.height || 0;
    const pitchRad = ((Number(ctx.map3d().getPitch?.()) || 0) * toRad);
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
  if (!ctx.map3d() || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (!ctx.autoGlobeActive()) {
    const m = s3dGetMainProjectionMatrix();
    if (m) {
      const elevation = s3dRenderAltitude(lng, lat, altMSL, clearance, noLift);
      // Project at AIRCRAFT altitude (mercator z = elevation * units-per-metre).
      const pt = s3dProjectMercatorWithMatrix(
        s3dMercatorX(lng), s3dMercatorY(lat), elevation * s3dMercatorUnit(lat), m);
      if (pt) return pt;
    }
    // Do NOT fall back to ctx.map3d().project([lng,lat]) ground here: halo, DOM hit-target
    // and popup must sit on the 3D marker (altitude), not the marker's ground spot.
    // Return null; s3dUpdateDomMarkerPosition hides/culls rather than mis-placing.
    return null;
  }
  // Globe projection has no altitude-aware mainMatrix; use MapLibre project().
  const pt = ctx.map3d().project?.([lng, lat]) || null;
  if (!pt || !s3dGlobePointOnFront(lng, lat, pt)) return null;
  return pt;
}

/** Inverse of s3dProject3DPoint for one fixed rendered altitude (in metres). */
function s3dUnprojectAtElevation(px, py, elevation) {
  if (!ctx.map3d()) return null;
  const Mc = window.maplibregl?.MercatorCoordinate;
  const m = s3dGetMainProjectionMatrix();
  const { width, height } = s3dViewportSize();
  if (!Mc || !m || m.length < 16 || !width || !height) return null;
  try {
    const ndcX = (px / width) * 2 - 1;
    const ndcY = 1 - (py / height) * 2;
    // Approximate Mercator z from elevation at current map latitude
    const centerLat = ctx.map3d().getCenter?.()?.lat ?? 0;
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
  if (!ctx.map3d() || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  let ll = null;
  try { ll = ctx.map3d().unproject?.([px, py]); } catch (err) {}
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

/** Project a ground coordinate at its exact DEM elevation for overlay lines. */
function s3dProjectGroundPoint(lng, lat) {
  if (!ctx.map3d() || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const Mc = window.maplibregl?.MercatorCoordinate;
  const m = s3dGetMainProjectionMatrix();
  if (Mc && m) {
    const elevation = s3dQueryTerrainElevation(lng, lat) ?? 0;
    const mc = Mc.fromLngLat([lng, lat], elevation);
    const pt = s3dProjectMercatorWithMatrix(mc.x, mc.y, mc.z, m);
    if (pt) return pt;
  }
  return ctx.map3d().project?.([lng, lat]) || null;
}

/** Record the mainMatrix MapLibre passed to the custom layer this frame. */
export function setMainMatrix(m) { s3dLastMainMatrix = m; }
