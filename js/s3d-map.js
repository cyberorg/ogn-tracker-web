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

function setup3DLayers() {
  // The initial load handler and a base-style swap can both finish after the
  // first 3D activation; add the custom sources only once per style.
  ctx.apply3DProjectionAndSky();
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
  ctx.map3d.setTerrain({ source: ctx.S3D_DEM() });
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
async function ensure3DMap() {
  if (ctx.map3d) return true;
  if (!window.maplibregl || !window.THREE) {
    if (window.__load3DLibs) {
      try {
        _ensure3DMapPromise ||= window.__load3DLibs();
        await _ensure3DMapPromise;
      } catch (err) {
        console.warn('3D libraries failed to load:', err);
        ctx.showToast('3D map could not load.');
        return false;
      } finally {
        _ensure3DMapPromise = null;
      }
    }
  }
  if (!window.maplibregl) {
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
      maxCanvasSize: [8192, 8192]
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
  ctx.map3d.on('click', e => {
    ctx.s3dCloseTaskPopup();
    const origEvent = e?.originalEvent;
    const domTarget = origEvent?.target;
    // A tap on a full 3D DOM marker: on touch/MapLibre gesture paths the
    // element click listener may not fire, so handle it here too.
    const domMarkerEl = domTarget && typeof domTarget.closest === 'function' ? domTarget.closest('.ogn-3d-dom-marker') : null;
    if (domMarkerEl) {
      origEvent.stopPropagation?.();
      const domKey = domMarkerEl.dataset?.s3dKey;
      const domItem = domKey ? ctx.map3dDomMarkers().get(domKey) : null;
      if (domItem) {
        const currentLat = Number.isFinite(domItem.lat) ? domItem.lat : e.lngLat.lat;
        const currentLon = Number.isFinite(domItem.lon) ? domItem.lon : e.lngLat.lng;
        const isReplayMarker = typeof domKey === 'string' && (domKey.startsWith('rpts:') || domKey.startsWith('rfocus:'));
        if (typeof ctx.replayActive() !== 'undefined' && ctx.replayActive() && isReplayMarker) {
          if (domKey.startsWith('rpts:')) ctx.focusReplayAircraft(domItem?.popupData?.address || domKey.slice(5));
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
    const hit = ctx.map3d.queryRenderedFeatures(e.point, {
      layers: ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters']
    })[0];
    const hitLayer = hit?.layer?.id;
    if (hitLayer === 'ogn-3d-bulk-clusters') {
      if (measureMode) {
        const ll = s3dUnproject3DPoint(e.point.x, e.point.y);
        if (ll) addMeasurePoint(ll.lat, ll.lng);
        return;
      }
      const clusterId = hit.properties?.cluster_id;
      const source = ctx.map3d.getSource(ctx.S3D_BULK());
      if (!source || clusterId == null) return;
      Promise.resolve(source.getClusterExpansionZoom(clusterId)).then(zoom => {
        if (!ctx.map3d || !ctx.map3dActive()) return;
        const center = hit.geometry?.coordinates || [e.lngLat.lng, e.lngLat.lat];
        const nextZoom = Number.isFinite(zoom) ? Math.min(zoom, 18) : Math.min(ctx.map3d.getZoom() + 1, 18);
        ctx.map3d.easeTo({ center, zoom: nextZoom, duration: 300 });
      }).catch(() => {});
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
      for (const [markerKey, candidate] of ctx.map3dDomMarkers()) {
        if (!Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lon)) continue;
        const cpos = ctx.s3dEffectiveMarkerPos(candidate);
        const pt = s3dProject3DPoint(cpos.lon, cpos.lat, cpos.alt, ctx.s3dMarkerClearanceForItem(candidate));
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
        const dx = pt.x - e.point.x, dy = pt.y - e.point.y;
        const dist2 = dx * dx + dy * dy;
        const r = Math.max(18, ((candidate.s3dMarkerPx || ctx.s3dMarkerPxForType(candidate.s3dType || 0)) || 30) * 0.9);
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
      if (key.startsWith('rpts:')) ctx.focusReplayAircraft(item?.popupData?.address || key.slice(5));
      return;
    }
    if (!item?.popupData) {
      const airspaceHit = ctx.map3d.queryRenderedFeatures(e.point, {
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
      const renderedAir = ctx.map3d.queryRenderedFeatures(e.point, {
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
        const html = show.ctx.map()(ctx.airspacePopupHtml).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">') +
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
      for (const h of ctx.map3d.queryRenderedFeatures(e.point, { layers: ['ogn-3d-task-fill', 'ogn-3d-task-line', 'ogn-3d-task-course', 'ogn-3d-task-point'].filter(id => ctx.map3d.getLayer(id)) })) addTaskHit(h?.properties, h?.layer?.id === 'ogn-3d-task-point');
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
        const html = show.ctx.map()(p => (p.isPoint && p.tpIndex != null ? (ctx.taskTpPopupHtmlForIndex?.(p.tpIndex) || ctx.taskTpPopupHtml(p)) : ctx.taskTpPopupHtml(p))).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">');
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
    const popupAddress = ctx.canonicalAddress(item.popupData.address);
    if (popupAddress && !ctx.selectedTracks().has(popupAddress)) {
      ctx.toggleSelection(popupAddress, false);
    }
    ctx.s3dOpenPopupForKey(key, item.popupData);
  });
  // setup3DLayers() also runs after every base-style swap; bind the hover/zoom/
  // render listeners once so style changes do not stack duplicate handlers.
  if (!ctx.s3dLayerEventsBound) {
    ctx.s3dLayerEventsBound = true;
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
  if (!Number.isFinite(clipW) || clipW <= 1e-7) return null;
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
