// Wind Flow particle overlay (Open-Meteo surface-wind grid via ?windgrid=1).
// Opt-in overlay, zoom-gated at >= 11 (the same threshold where wind-aloft
// detailed readings kick in). One canvas overlay for both maps: particles
// advect in lat/lon and their short trails are reprojected fresh each frame,
// so pans/tilts stay correct; in 3D the trail points are draped on the DEM
// surface and particles spawn at random screen points. Self-throttling
// (adaptive particle count, pauses hidden/off/below-zoom/replay/paused-3D) so
// it never makes the app sluggish; reduced-motion draws one static frame.
// Extracted from app.js Dec 20 2026: initWindFlow(ctx) installs getters for
// app-owned live state (map, 3D map, layers, fetch, projection); no DOM is
// touched at module load, so node can import the pure helpers.

import { reanchorPanelPos } from './utils.js';

const WIND_FLOW_MIN_ZOOM = 11;
const WIND_FLOW_PX_PER_MS = 6.5; // screen px/s per (m/s), Forsyth tuning

let ctx = null;
let windFlowCanvas = null;
let windFlowCtx = null;
let windFlowGrid = null; // {west,north,stepX,stepY,nx,ny,u[],v[]}
let windFlowParticles = [];
// Camera epoch for cached trail-point projections (see windFlowStepDraw).
let windFlowCamKey = '';
let windFlowCamEpoch = 0;
let windFlowRaf = 0;
let windFlowLastMs = 0;
let windFlowCoverCheckAt = 0;
let windFlowFetchTimer = 0;
let windFlowFetchSeq = 0;
let windFlowAbort = null;
let windFlowPerfScale = 1;
let windFlowCostEma = 0;
let windFlowReducedMotion = false;
let windFlowSpecProbed = false;
let windFlowMaskSprite = null;

export function initWindFlow(c) {
  ctx = c;
  windFlowCanvas = document.createElement('canvas');
  windFlowCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none;';
  windFlowCtx = windFlowCanvas.getContext('2d');
  windFlowReducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  windFlowSpecProbed = Number(navigator.deviceMemory) > 0;
  ctx.map().on('zoomend moveend', () => syncWindFlow());
  window.addEventListener('resize', () => { if (windFlowOverlayOn()) syncWindFlow(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncWindFlow(); });
}

async function windFlowProbeDisplayRate() {
  if (windFlowSpecProbed) return;
  windFlowSpecProbed = true;
  const stamps = [];
  await new Promise(res => {
    const tick = (t) => { stamps.push(t); if (stamps.length < 25) requestAnimationFrame(tick); else res(); };
    requestAnimationFrame(tick);
  });
  if (stamps.length < 10) return;
  const span = stamps[stamps.length - 1] - stamps[0];
  const hz = span > 0 ? (stamps.length - 1) * 1000 / span : 0;
  if (hz >= 90 && (Number(navigator.hardwareConcurrency) || 0) >= 6) ctx.setHighSpec(true);
}

function windFlowOverlayOn() { return ctx.map().hasLayer(ctx.layer()); }
function windFlowActiveMap() { const m3 = ctx.map3d(); return (ctx.map3dActive() && m3) ? m3 : ctx.map(); }
function windFlowZoom() { const z = Number(windFlowActiveMap()?.getZoom?.()); return Number.isFinite(z) ? z : 0; }
function windFlowIsActive() {
  return windFlowOverlayOn() && !ctx.replayActive() && !(ctx.map3dActive() && ctx.map3dPaused())
    && windFlowZoom() >= WIND_FLOW_MIN_ZOOM && !!windFlowGrid && !document.hidden;
}
function windFlowBounds() {
  const m = windFlowActiveMap(); if (!m) return null;
  let b; try { b = m.getBounds(); } catch (_) { return null; }
  if (!b) return null;
  const sw = b.getSouthWest(), ne = b.getNorthEast();
  if (!sw || !ne || !(ne.lng > sw.lng) || !(ne.lat > sw.lat)) return null; // antimeridian-wrapped: skip
  return { south: sw.lat, north: ne.lat, west: sw.lng, east: ne.lng };
}
// Pure: does the fetched grid cover enough of the viewport?
export function windFlowGridCoversBounds(g, bounds) {
  if (!g || !bounds) return false;
  const gEast = g.west + (g.nx - 1) * g.stepX;
  const gSouth = g.north - (g.ny - 1) * g.stepY;
  const ow = Math.min(bounds.east, gEast) - Math.max(bounds.west, g.west);
  const oh = Math.min(bounds.north, g.north) - Math.max(bounds.south, gSouth);
  if (ow <= 0 || oh <= 0) return false;
  return ow * oh >= 0.55 * (bounds.east - bounds.west) * (bounds.north - bounds.south);
}
function windFlowGridCovers(bounds) { return windFlowGridCoversBounds(windFlowGrid, bounds); }
function windFlowScheduleFetch() {
  clearTimeout(windFlowFetchTimer);
  windFlowFetchTimer = setTimeout(fetchWindFlowGrid, 400);
}
async function fetchWindFlowGrid() {
  if (!windFlowOverlayOn() || ctx.replayActive() || windFlowZoom() < WIND_FLOW_MIN_ZOOM) return;
  const raw = windFlowBounds(); if (!raw) return;
  const padX = (raw.east - raw.west) * 0.25, padY = (raw.north - raw.south) * 0.25;
  const bounds = {
    west: raw.west - padX, east: raw.east + padX,
    south: Math.max(-85, raw.south - padY), north: Math.min(85, raw.north + padY)
  };
  if (windFlowGridCovers(bounds)) return;
  const seq = ++windFlowFetchSeq;
  try { windFlowAbort?.abort(); } catch (_) {}
  const ac = new AbortController(); windFlowAbort = ac;
  const qs = new URLSearchParams({
    north: bounds.north.toFixed(4), south: bounds.south.toFixed(4),
    east: bounds.east.toFixed(4), west: bounds.west.toFixed(4)
  });
  try {
    const res = await ctx.proxyFetch('ogn-proxy.php?windgrid=1&' + qs, { signal: ac.signal, cache: 'no-store' });
    if (!res.ok || seq !== windFlowFetchSeq) return;
    const data = await res.json();
    if (!data || !Array.isArray(data.u) || !data.nx || !data.ny || seq !== windFlowFetchSeq) return;
    windFlowGrid = data;
    windDeflTurns.clear(); // deflection angles are relative to the flow field
    seedWindFlowParticles(true);
    if (windFlowReducedMotion) {
      if (windFlowIsActive()) windFlowStepDraw(0.5);
    } else if (windFlowIsActive()) {
      windFlowStartLoop();
    }
  } catch (_) { /* superseded or failed: keep any previous grid */ }
}
function windFlowParticleTarget() {
  const w = windFlowCanvas.clientWidth || 0, h = windFlowCanvas.clientHeight || 0;
  const coarse = !!window.matchMedia?.('(pointer: coarse)').matches;
  const highSpec = ctx.highSpec();
  // Further reduced density (Dec 17 2026, user: too many particles) —
  // ~40% fewer particles than the previous reduced state; EMA shed still applies.
  const density = coarse ? (highSpec ? 3000 : 4500) : (highSpec ? 2800 : 3500);
  const base = Math.round(w * h / density);
  const cap = coarse ? (highSpec ? 550 : 450) : (highSpec ? 800 : 550);
  const floor = coarse ? 150 : 230;
  return Math.max(floor, Math.min(cap, Math.round(base * windFlowPerfScale)));
}
function windFlowSpawn(p, randomAge) {
  const g = windFlowGrid;
  if (!g) return null;
  const m = windFlowActiveMap(); if (!m) return null;
  const cont = m.getContainer?.();
  const W = windFlowCanvas.clientWidth || cont?.clientWidth || 0;
  const H = windFlowCanvas.clientHeight || cont?.clientHeight || 0;
  if (!W || !H) return null;
  // Spawn at a random screen point unprojected to the ground: uniform
  // on-screen density in both modes, and in pitched 3D no particles
  // start in the bbox corners outside the visible trapezoid (strays
  // in the sky / beyond the horizon). Sky-row unprojections and points
  // outside the grid are retried.
  for (let tries = 0; tries < 8; tries++) {
    const sx = Math.random() * W, sy = Math.random() * H;
    let ll = null;
    try { ll = (ctx.map3dActive() && ctx.map3d()) ? (ctx.unproject3DPoint?.(sx, sy) || m.unproject([sx, sy])) : m.containerPointToLatLng([sx, sy]); } catch (_) {}
    const lat = Number(ll?.lat), lon = Number(ll?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85) continue;
    if (!windFlowSample(lat, lon)) continue;
    p.lat = lat; p.lon = lon;
    p.life = 2.5 + Math.random() * 4; // long enough for trails to develop
    p.age = randomAge ? Math.random() * p.life : 0;
    p.trail = [[p.lat, p.lon]];
    // Pre-fill the trail upwind (0.1s steps following the sampled flow
    // backwards) so seeded/respawned particles show full curved
    // streaks immediately instead of growing them over ~2s.
    {
      const tilePx2 = (ctx.map3dActive() && ctx.map3d()) ? 512 : 256;
      const cosLat2 = Math.max(0.05, Math.cos(lat * Math.PI / 180));
      const warp2 = WIND_FLOW_PX_PER_MS * (40075016.686 * cosLat2 / (tilePx2 * Math.pow(2, windFlowZoom())));
      let la = lat, lo = lon;
      const back = [];
      for (let i = 0; i < 19; i++) {
        const bs = windFlowSample(la, lo);
        if (!bs) break;
        const [bu, bv] = windFlowDeflect(bs[0], bs[1], la, lo);
        if (Math.hypot(bu, bv) < 0.05) break;
        la -= (bv * warp2 * 0.1) / 111320;
        lo -= (bu * warp2 * 0.1) / (111320 * cosLat2);
        back.push([la, lo]);
      }
      if (back.length) p.trail = [...back.reverse(), [lat, lon]];
    }
    p.trailTimer = 0;
    p.speed = 0;
    return p;
  }
  return null;
}
function seedWindFlowParticles(reset) {
  if (!windFlowGrid) return;
  windDeflBudget = 128; // per-frame node budget for terrain deflection
  const target = windFlowParticleTarget();
  if (reset) windFlowParticles = [];
  while (windFlowParticles.length > target) windFlowParticles.pop();
  while (windFlowParticles.length < target) {
    const p = {};
    if (!windFlowSpawn(p, true)) break;
    windFlowParticles.push(p);
  }
}
// Pure: bilinear u/v sample of a wind grid at a lat/lon (null outside it).
export function windFlowSampleGrid(g, lat, lon) {
  if (!g) return null;
  const fx = (lon - g.west) / g.stepX, fy = (g.north - lat) / g.stepY;
  if (!(fx >= 0 && fy >= 0 && fx <= g.nx - 1 && fy <= g.ny - 1)) return null;
  const x0 = Math.min(g.nx - 2, Math.floor(fx)), y0 = Math.min(g.ny - 2, Math.floor(fy));
  const tx = fx - x0, ty = fy - y0;
  const i00 = y0 * g.nx + x0, i10 = i00 + 1, i01 = i00 + g.nx, i11 = i01 + 1;
  const bil = arr => arr[i00] * (1 - tx) * (1 - ty) + arr[i10] * tx * (1 - ty) + arr[i01] * (1 - tx) * ty + arr[i11] * tx * ty;
  return [bil(g.u), bil(g.v)];
}
function windFlowSample(lat, lon) {
  return windFlowSampleGrid(windFlowGrid, lat, lon);
}
// Terrain deflection (modelled on forsyth.live's terrain-wind): rotate the
// sampled flow by a cached per-node angle so streaks bend along contours and
// steer around rising ground instead of climbing straight over ridges. Two
// cues are combined: the local DEM gradient (flow turns downhill along the
// contour) and a look-ahead fan (rays that rise steeply ahead are down-
// weighted, steering flow toward passes/valleys). Angles are cached per
// grid node (level from zoom) with a per-frame compute budget; nodes beyond
// budget (or without DEM) deflect 0, so the field fills in progressively.
const WIND_DEFL_FAN = [-45, -22.5, 0, 22.5, 45].map(deg => {
  const a = deg * Math.PI / 180;
  return { along: Math.cos(a), left: Math.sin(a), weight: Math.exp(-2 * a * a) };
});
const windDeflTurns = new Map(); // "i,j" -> angle (rad) at current level/grid
let windDeflLevel = -1;
let windDeflBudget = 0;
function windDeflCompute(lat, lon, cellM) {
  const elevAt = (la, lo) => {
    const e = ctx.terrainElevation?.(lo, la);
    return (e == null || e === 0) ? NaN : e; // 0 = MapLibre no-data sentinel
  };
  const h = elevAt(lat, lon);
  if (!Number.isFinite(h)) return 0;
  const s = windFlowSample(lat, lon);
  if (!s) return 0;
  const speed = Math.hypot(s[0], s[1]);
  if (speed < 0.1) return 0;
  const east = s[0] / speed, north = s[1] / speed;
  const cosLat = Math.max(0.05, Math.cos(lat * Math.PI / 180));
  const dLat = cellM / 111320, dLon = cellM / (111320 * cosLat);
  const eE = elevAt(lat, lon + dLon), eW = elevAt(lat, lon - dLon);
  const eN = elevAt(lat + dLat, lon), eS = elevAt(lat - dLat, lon);
  if (!Number.isFinite(eE + eW + eN + eS)) return 0;
  const gx = (eE - eW) / (2 * cellM), gy = (eN - eS) / (2 * cellM);
  const uphill = east * gx + north * gy, left = east * gy - north * gx;
  if (!Number.isFinite(uphill)) return 0;
  const k = 0.85 * Math.max(0, uphill) / (0.015 + gx * gx + gy * gy);
  const tangent = Math.atan2(-k * left, 1 - k * uphill);
  let turn = 0, fanN = 0;
  for (const dist of [500, 1200, 3000]) {
    if (dist < cellM) continue;
    let side = 0, ahead = 0, ok = true;
    for (const ray of WIND_DEFL_FAN) {
      const dx = east * ray.along - north * ray.left;
      const dy = north * ray.along + east * ray.left;
      const rise = elevAt(lat + dy * dist / 111320, lon + dx * dist / (111320 * cosLat)) - h;
      if (!Number.isFinite(rise)) { ok = false; break; }
      const w = ray.weight * Math.exp(-14 * Math.max(0, rise) / dist);
      side += ray.left * w; ahead += ray.along * w;
    }
    if (ok && Number.isFinite(side)) { turn += Math.atan2(side, ahead); fanN++; }
  }
  const angle = 0.65 * tangent + (fanN ? 0.95 * turn / fanN : 0);
  return Math.max(-0.85, Math.min(0.85, angle)) / (1 + (speed / 12) ** 2);
}
function windDeflNode(i, j, n) {
  const key = i + ',' + j;
  let a = windDeflTurns.get(key);
  if (a !== undefined) return a;
  if (windDeflBudget <= 0 || windDeflTurns.size > 100000) return 0;
  windDeflBudget--;
  const lon = -180 + (i + 0.5) / n * 360, lat = 90 - (j + 0.5) / n * 180;
  const cellM = 40075017 * Math.cos(lat * Math.PI / 180) / n;
  a = windDeflCompute(lat, lon, cellM);
  windDeflTurns.set(key, a);
  return a;
}
function windFlowDeflectAngle(lat, lon) {
  if (!ctx?.terrainElevation) return 0;
  const level = Math.min(17, Math.floor(windFlowZoom()) + 5);
  if (level !== windDeflLevel) { windDeflLevel = level; windDeflTurns.clear(); }
  const n = 2 ** level;
  const xf = (lon + 180) / 360 * n, yf = (90 - lat) / 180 * n;
  const i = Math.floor(xf), j = Math.floor(yf), a = xf - i, b = yf - j;
  const v = (windDeflNode(i, j, n) * (1 - a) + windDeflNode(i + 1, j, n) * a) * (1 - b)
    + (windDeflNode(i, j + 1, n) * (1 - a) + windDeflNode(i + 1, j + 1, n) * a) * b;
  return Number.isFinite(v) ? v : 0;
}
function windFlowDeflect(u, v, lat, lon) {
  const ang = windFlowDeflectAngle(lat, lon);
  if (!ang) return [u, v];
  const c = Math.cos(ang), s = Math.sin(ang);
  return [u * c - v * s, v * c + u * s];
}
function windFlowProject(lat, lon) {
  try {
    // 3D: drape onto the DEM surface (summits included). A plain
    // map3d.project([lon, lat]) puts the point on the sea-level plane,
    // which pitched over relief displaces downhill toward the viewer —
    // streaks then sit on near slopes instead of the surface at their
    // lat/lon and skew along the view direction (up/down on screen).
    if (ctx.map3dActive() && ctx.map3d()) {
      // No DEM yet (null) or MapLibre's 0 no-data sentinel: skip the point
      // (the caller breaks the streak there) instead of projecting it onto
      // the sea-level plane, where it floats/displaces over relief.
      const elev = ctx.terrainElevation?.(lon, lat);
      if (ctx.terrainElevation && (elev == null || elev === 0)) return null;
      return ctx.projectGroundPoint(lon, lat);
    }
    return ctx.map().latLngToContainerPoint([lat, lon]);
  } catch (_) { return null; }
}
// 3D aircraft models are drawn into the WebGL canvas beneath this overlay;
// clear a soft zone around each model so the trails never cover it. DOM-icon
// markers are already above the canvas and need no mask. The sprite is built
// once and reused so this stays cheap at the wind loop's display rate.
function windFlowMask3DModels(W, H) {
  const domMarkers = ctx.map3dDomMarkers?.();
  if (!ctx.map3dActive() || !ctx.map3d() || !domMarkers?.size) return;
  if (!windFlowMaskSprite) {
    const size = 96;
    const c = document.createElement('canvas'); c.width = c.height = size;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(size / 2, size / 2, size * 0.18, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0, 0, size, size);
    windFlowMaskSprite = c;
  }
  const g2d = windFlowCtx;
  let any = false;
  for (const item of domMarkers.values()) {
    if (!item.onScreen || !item.el?.classList.contains('s3d-model-visible')) continue;
    const x = item.s3dProjX, y = item.s3dProjY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < -48 || y < -48 || x > W + 48 || y > H + 48) continue;
    if (!any) { g2d.save(); g2d.globalCompositeOperation = 'destination-out'; any = true; }
    const scale = parseFloat(item.el.style.getPropertyValue('--marker-scale')) || 1;
    const px = parseFloat(item.el.style.getPropertyValue('--marker-px')) || 72;
    const r = Math.max(24, Math.min(110, px * scale * 0.8));
    g2d.drawImage(windFlowMaskSprite, x - r, y - r, r * 2, r * 2);
  }
  if (any) g2d.restore();
}
function windFlowStepDraw(dt) {
  const g = windFlowGrid; if (!g) return;
  seedWindFlowParticles(false);
  const zoom = windFlowZoom();
  const activeMap = windFlowActiveMap();
  const centre = activeMap?.getCenter?.() || { lat: 0 };
  const centreLat = Number(centre.lat) || 0;
  // Trail points are stored in lat/lon but drawn in screen space: their
  // projection is only invalidated by a camera change. Re-projecting every
  // trail point of every particle each frame (a DEM sample per point in 3D)
  // was pure waste while the camera is still.
  const camKey = activeMap
    ? `${zoom}|${centreLat}|${Number(centre.lng) || 0}|${Number(activeMap.getBearing?.()) || 0}|${Number(activeMap.getPitch?.()) || 0}`
    : '';
  if (camKey !== windFlowCamKey) { windFlowCamKey = camKey; windFlowCamEpoch++; }
  const cosLat = Math.max(0.05, Math.cos(centreLat * Math.PI / 180));
  // MapLibre zoom is 512-based, Leaflet 256-based: using 256 in 3D
  // doubled mPerPx, so particles moved 2x too fast on screen.
  const tilePx = (ctx.map3dActive() && ctx.map3d()) ? 512 : 256;
  const mPerPx = 40075016.686 * cosLat / (tilePx * Math.pow(2, zoom));
  const warp = WIND_FLOW_PX_PER_MS * mPerPx; // metres travelled per (m/s * s)
  const satBase = (() => { try { return ctx.currentBaseLayer?.() === 'satellite'; } catch (_) { return false; } })();
  const rgb = (satBase || ctx.colorSchemeQuery?.()?.matches) ? '255,255,255' : '28,40,64';
  const fadeZoom = Math.max(0, Math.min(1, zoom - WIND_FLOW_MIN_ZOOM));
  const g2d = windFlowCtx;
  const W = windFlowCanvas.clientWidth || 0, H = windFlowCanvas.clientHeight || 0;
  g2d.clearRect(0, 0, W, H);
  g2d.lineWidth = 2;
  g2d.lineCap = 'round';
  g2d.lineJoin = 'round';
  const spanX = Math.max(1e-9, (g.nx - 1) * g.stepX), spanY = Math.max(1e-9, (g.ny - 1) * g.stepY);
  for (const p of windFlowParticles) {
    const s = windFlowSample(p.lat, p.lon);
    if (!s) { windFlowSpawn(p, false); continue; }
    const [u, v] = windFlowDeflect(s[0], s[1], p.lat, p.lon);
    const spd = Math.hypot(u, v);
    p.speed = spd;
    p.lon += (u * warp * dt) / (111320 * cosLat);
    p.lat += (v * warp * dt) / 111320;
    p.age += dt;
    // Trail points are time-spaced (not per-frame): at 30fps a per-frame
    // trail spans <1px. 0.1s spacing over up to 20 points (~2s) gives
    // long streaks that curve along the flow, so even light winds read
    // as flow lines rather than short rain-like dashes.
    p.trailTimer = (p.trailTimer || 0) + dt;
    if (p.trailTimer >= 0.1) {
      p.trailTimer = 0;
      // [lat, lon, projectedPoint, cameraEpoch] — the projection is reused
      // until the camera moves (see windFlowCamEpoch above).
      p.trail.push([p.lat, p.lon, null, -1]);
      if (p.trail.length > 20) p.trail.shift();
    }
    if (p.age >= p.life) { windFlowSpawn(p, false); continue; }
    const t = Math.min(1, spd / 12);
    const sm = t * t * (3 - 2 * t);
    const fx = (p.lon - g.west) / spanX, fy = (g.north - p.lat) / spanY;
    const edge = Math.max(0, Math.min(1, Math.min(fx, fy, 1 - fx, 1 - fy) / 0.08));
    const a = (0.16 + 0.34 * sm) * Math.min(1, p.age / 0.6, (p.life - p.age) / 0.6) * fadeZoom * edge;
    if (a <= 0.01) continue;
    // Project into runs of consecutive valid points. A point that fails to
    // project (behind the camera, off-screen, or no DEM yet) breaks the
    // streak instead of being skipped: joining across it draws a giant
    // chord, which is what rotation produced. Each run is extended and
    // tapered independently.
    const runs = [];
    let run = null;
    for (const entry of p.trail) {
      if (!entry[2] || entry[3] !== windFlowCamEpoch) {
        entry[2] = windFlowProject(entry[0], entry[1]);
        entry[3] = windFlowCamEpoch;
      }
      const pt = entry[2];
      if (!pt || pt.x < -24 || pt.x > W + 24 || pt.y < -24 || pt.y > H + 24) { run = null; continue; }
      if (!run) { run = []; runs.push(run); }
      run.push(pt);
    }
    if (!runs.length) continue;
    const ext = Math.min(12, Math.max(2, spd * 2));
    const headW = 1.0 + 0.45 * sm;
    runs.forEach((pts, runIdx) => {
      // Extend the streak backwards along its travel direction so light
      // winds still read as flow (single-frame segments have no texture
      // accumulation like Forsyth's persistent trails).
      let extended = false;
      if (pts.length >= 2) {
        const dx = pts[0].x - pts[1].x, dy = pts[0].y - pts[1].y;
        const len = Math.hypot(dx, dy);
        if (len >= 0.01) {
          pts.unshift({ x: pts[0].x + dx / len * ext, y: pts[0].y + dy / len * ext });
          extended = true;
        }
      }
      if (!extended && runIdx === runs.length - 1 && spd > 0.01) {
        // Degenerate/single-point head run: extend from a ground point a
        // short way upwind of the head and project it. (A screen-space
        // u/v extension assumed north-up flat and broke under pitch.)
        const backM = ext * mPerPx;
        const bp = windFlowProject(
          p.lat - (v / spd) * backM / 111320,
          p.lon - (u / spd) * backM / (111320 * cosLat));
        if (bp) pts.unshift(bp);
      }
      // Tapered segments: bright wide head fading to a thin faint tail
      // (Forsyth's texture trails taper the same way). Calm air (near-zero
      // polyline length) draws a small dot instead of an invisible streak.
      let totalLen = 0;
      for (let i = 1; i < pts.length; i++) totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      if (totalLen < 2.5) {
        const hp = pts[pts.length - 1];
        g2d.fillStyle = `rgba(${rgb},${(a * 0.7).toFixed(3)})`;
        g2d.beginPath();
        g2d.arc(hp.x, hp.y, 1.0, 0, 6.2832);
        g2d.fill();
        return;
      }
      for (let i = 1; i < pts.length; i++) {
        const f = i / (pts.length - 1); // 0 at tail -> 1 at head
        const segA = a * (0.22 + 0.78 * Math.pow(f, 1.2));
        if (segA < 0.015) continue;
        g2d.strokeStyle = `rgba(${rgb},${segA.toFixed(3)})`;
        g2d.lineWidth = headW * (0.75 + 0.25 * f);
        g2d.beginPath();
        g2d.moveTo(pts[i - 1].x, pts[i - 1].y);
        g2d.lineTo(pts[i].x, pts[i].y);
        g2d.stroke();
      }
    });
  }
  windFlowMask3DModels(W, H);
}
function windFlowStopLoop() {
  if (windFlowRaf) cancelAnimationFrame(windFlowRaf);
  windFlowRaf = 0;
  windFlowLastMs = 0;
}
// Display-rate steps on >4GB/high-refresh devices; ~30fps throttle on
// <=4GB. Either way the EMA sheds particles if step+draw stays expensive.
function windFlowLoop(tms) {
  windFlowRaf = requestAnimationFrame(windFlowLoop);
  if (!windFlowIsActive()) { windFlowStopLoop(); return; }
  if (tms >= windFlowCoverCheckAt) {
    windFlowCoverCheckAt = tms + 2000;
    const b = windFlowBounds();
    if (b && !windFlowGridCovers(b)) windFlowScheduleFetch();
  }
  const highSpec = ctx.highSpec();
  if (!highSpec && windFlowLastMs && tms - windFlowLastMs < 33) return;
  const dt = windFlowLastMs ? Math.min(0.05, (tms - windFlowLastMs) / 1000) : 0.016;
  windFlowLastMs = tms;
  const t0 = performance.now();
  windFlowStepDraw(dt);
  const cost = performance.now() - t0;
  windFlowCostEma = windFlowCostEma ? windFlowCostEma * 0.92 + cost * 0.08 : cost;
  const costLimit = highSpec ? 10 : 6;
  const scaleFloor = highSpec ? 0.5 : 0.25;
  if (windFlowCostEma > costLimit && windFlowPerfScale > scaleFloor) {
    windFlowPerfScale = Math.max(scaleFloor, windFlowPerfScale * 0.6);
    seedWindFlowParticles(false);
    windFlowCostEma = 0;
  }
}
function windFlowStartLoop() {
  if (!windFlowRaf && !windFlowReducedMotion) windFlowRaf = requestAnimationFrame(windFlowLoop);
}
function windFlowResizeCanvas() {
  const parent = windFlowCanvas.parentNode; if (!parent) return;
  // Measure the active map's container, not the canvas parent: in 3D the
  // parent is MapLibre's canvas-container, whose clientHeight is 0 (its
  // canvas child is absolutely positioned), so measuring it early-returned
  // forever and left the backing store at the default 300x150 while drawing
  // in full CSS pixels — streaks clipped/stretched. The wind canvas itself
  // (inset:0) also reports the true layout size as a fallback.
  const cont = windFlowActiveMap()?.getContainer?.();
  const w = cont?.clientWidth || windFlowCanvas.clientWidth || parent.clientWidth || 0;
  const h = cont?.clientHeight || windFlowCanvas.clientHeight || parent.clientHeight || 0;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
  if (windFlowCanvas.width !== cw || windFlowCanvas.height !== ch) {
    windFlowCanvas.width = cw;
    windFlowCanvas.height = ch;
  }
  windFlowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
export function syncWindFlow() {
  if (!ctx) return;
  const m = windFlowActiveMap();
  const container = m?.getContainer?.();
  // In 3D, attach to the canvas container (same parent as the DOM markers):
  // z-index 1 puts the trails above the WebGL terrain canvas but below marker
  // layers. Using the map container with z-index -1 previously hid the trails
  // behind the terrain mesh. 3D aircraft models are covered by soft clear
  // zones punched into the canvas after each draw (see windFlowStepDraw).
  const in3d = !!(ctx.map3dActive() && ctx.map3d());
  const parent3d = in3d ? (ctx.map3d().getCanvasContainer?.() || container) : container;
  if (parent3d && windFlowCanvas.parentNode !== parent3d) {
    parent3d.appendChild(windFlowCanvas);
    // 2D: 450 sits above Leaflet's tile (200) and overlay (400) panes but
    // below the popup pane — '0' left the canvas occluded under the tiles.
    windFlowCanvas.style.zIndex = in3d ? '1' : '450';
  }
  windFlowCanvas.style.visibility = 'visible';
  const active = windFlowOverlayOn() && !ctx.replayActive() && !(ctx.map3dActive() && ctx.map3dPaused())
    && windFlowZoom() >= WIND_FLOW_MIN_ZOOM;
  if (!active) {
    windFlowCanvas.style.display = 'none';
    windFlowStopLoop();
    return;
  }
  windFlowCanvas.style.display = 'block';
  if (!windFlowSpecProbed) windFlowProbeDisplayRate();
  windFlowResizeCanvas();
  const b = windFlowBounds();
  if (!windFlowGrid || (b && !windFlowGridCovers(b))) windFlowScheduleFetch();
  if (windFlowReducedMotion) {
    if (windFlowGrid) { seedWindFlowParticles(false); windFlowStepDraw(0.5); }
    return;
  }
  if (windFlowGrid) windFlowStartLoop();
}

// Wind aloft: the wind chip (readings, drag position, collapse), its launcher and
// the wind-aloft map layer/grid aggregation. Extracted from app.js Dec 21 2026.
// Live state stays in app.js and is reached through aloftCtx accessors.

let aloftCtx = null;

function windAloftSoundingKeyForView() {
  const c = aloftCtx.map().getCenter();
  return aloftCtx.soundingPointKey(c.lat, c.lng, aloftCtx.windAloftLastPointRadius);
}
function windAloftSpoke(lat, lon, bearingDeg, km) {
  const rad = bearingDeg * Math.PI / 180;
  const cosLat = Math.max(0.01, Math.cos(lat * Math.PI / 180));
  const dLat = (km / 111.32) * Math.cos(rad);
  const dLon = (km / (111.32 * cosLat)) * Math.sin(rad);
  return [Math.max(-85, Math.min(85, lat + dLat)), aloftCtx.thermalNormLon(lon + dLon)];
}
async function windAloftTerrainForPoint(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { radiusKm: 10, mountainous: null, reliefM: null };
  }
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = aloftCtx.windAloftTerrainCache().get(key);
  if (cached) return cached;
  const points = [[lat, lon]];
  for (let i = 0; i < 8; i++) {
    points.push(windAloftSpoke(lat, lon, i * 45, aloftCtx.WIND_TERRAIN_SAMPLE_KM()));
  }
  const elevations = await Promise.all(points.map(p => aloftCtx.aglGroundElevationAsync(p[1], p[0])));
  const valid = elevations.filter(v => Number.isFinite(v));
  const reliefM = valid.length ? Math.max(...valid) - Math.min(...valid) : null;
  const mountainous = reliefM === null ? null : reliefM >= aloftCtx.WIND_LOCAL_RELIEF_M();
  const result = { radiusKm: mountainous === false ? 25 : 10, mountainous, reliefM };
  // An unknown result is retryable: DEM tiles may still be loading. Only a
  // definite classification is cached, so a later refresh can widen flat land.
  if (mountainous !== null) {
    if (aloftCtx.windAloftTerrainCache().size > 256) aloftCtx.windAloftTerrainCache().clear();
    aloftCtx.windAloftTerrainCache().set(key, result);
  }
  return result;
}
function windAloftCircleRing(lat, lon, radiusKm, steps = 48) {
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const p = windAloftSpoke(lat, lon, i * 360 / steps, radiusKm);
    ring.push([p[1], p[0]]);
  }
  return ring;
}
function windAloftBoundsArea(bounds) {
  const s = bounds.getSouth(), n = bounds.getNorth(), w = bounds.getWest(), e = bounds.getEast();
  const spanLat = Math.max(0, n - s);
  const spanLon = (e - w) >= 360 ? 360 : ((e - w + 360) % 360);
  return spanLat * spanLon;
}
function windAloftBoundsContainsPoint(bounds, lat, lon) {
  if (!bounds || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const latOk = lat >= bounds.south && lat <= bounds.north;
  if (!latOk) return false;
  const w = bounds.west, e = bounds.east;
  const nlon = aloftCtx.thermalNormLon(lon);
  if (w <= e) return nlon >= w && nlon <= e;
  return nlon >= w || nlon <= e;
}
function windAloftHasCenterCell() {
  const zoom = aloftCtx.map().getZoom();
  if (zoom < 9) return false;
  const center = aloftCtx.map().getCenter();
  const lat = center.lat, lon = center.lng;
  const cells = Array.isArray(aloftCtx.windAloftGridData?.cells) ? aloftCtx.windAloftGridData.cells : [];
  const inCell = cells.some(cell =>
    cell &&
    Number.isFinite(cell.south) && Number.isFinite(cell.west) &&
    Number.isFinite(cell.north) && Number.isFinite(cell.east) &&
    windAloftBoundsContainsPoint(cell, lat, lon)
  );
  if (inCell) return true;
  // At local zoom, allow on-demand point sounding even when grid has no cell.
  return zoom >= 11;
}
function windAloftBoundsIntersects(a, b) {
  const latOk = a.south < b.north && a.north > b.south;
  if (!latOk) return false;
  const aWrap = a.west > a.east;
  const bWrap = b.west > b.east;
  if (!aWrap && !bWrap) return a.west < b.east && a.east > b.west;
  if (aWrap && !bWrap) return b.west <= a.east || b.east >= a.west;
  if (!aWrap && bWrap) return a.west <= b.east || a.east >= b.west;
  return true;
}
async function fetchWindAloftGrid(force = false) {
  if (!force && aloftCtx.windAloftGridData && Date.now() - aloftCtx.windAloftGridFetchAt < 5 * 60 * 1000) return;
  // Share one in-flight request so overlayadd and the first render cannot race
  // ahead of the grid fetch and leave the availability regions blank.
  if (aloftCtx.windAloftGridPromise) return aloftCtx.windAloftGridPromise;
  aloftCtx.windAloftGridPending = true;
  aloftCtx.windAloftGridPromise = (async () => {
    try {
      const res = await aloftCtx.proxyFetch('ogn-proxy.php?sounding_grid=1', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      aloftCtx.windAloftGridData = data && Array.isArray(data.cells) ? data : { cells: [] };
      aloftCtx.windAloftGridFetchAt = Date.now();
    } catch (e) {
      if (!aloftCtx.windAloftGridData) aloftCtx.windAloftGridData = { cells: [] };
    }
  })();
  try {
    await aloftCtx.windAloftGridPromise;
  } finally {
    aloftCtx.windAloftGridPending = false;
    aloftCtx.windAloftGridPromise = null;
  }
}
function windAloftGridStepForZoom(zoom) {
  const z = Number(zoom);
  if (!Number.isFinite(z)) return 0.5;
  if (z <= 6) return 2;
  if (z <= 8) return 1;
  return 0.5;
}
function windAloftAggregateCells(cells, step) {
  const groups = new Map();
  for (const cell of cells) {
    if (!cell || !Number.isFinite(cell.south) || !Number.isFinite(cell.west) || !Number.isFinite(cell.north) || !Number.isFinite(cell.east)) continue;
    const southIdx = Math.floor(Math.min(cell.south, cell.north) / step);
    const westIdx = Math.floor(cell.west / step);
    const key = `${southIdx}|${westIdx}`;
    let group = groups.get(key);
    if (!group) {
      const south = Math.max(-90, southIdx * step);
      const west = Math.max(-180, westIdx * step);
      group = {
        south, west, north: Math.min(90, south + step), east: Math.min(180, west + step),
        bands: [], _latSum: 0, _lonSum: 0, _count: 0
      };
      groups.set(key, group);
    }
    if (Array.isArray(cell.bands)) group.bands.push(...cell.bands);
    group._latSum += (cell.south + cell.north) / 2;
    group._lonSum += (cell.west + cell.east) / 2;
    group._count += 1;
  }
  return [...groups.values()].map(group => {
    // Jump links should target the actual data cells, not the centre of the
    // snapped display rectangle (which can be mostly empty at low zoom).
    const center = group._count
      ? { lat: group._latSum / group._count, lon: group._lonSum / group._count }
      : { lat: (group.south + group.north) / 2, lon: (group.west + group.east) / 2 };
    delete group._latSum;
    delete group._lonSum;
    delete group._count;
    return { ...group, center };
  });
}
function windAloftCellStyle(cell, step = 0.5) {
  const bands = Array.isArray(cell?.bands) ? cell.bands : [];
  const lowOnly = bands.length > 0 && bands.every(b => b.confidence === 'low');
  const lineWidth = step >= 2 ? 2.2 : step === 1 ? 1.8 : 1.2;
  const lineOpacity = step >= 2 ? 0.75 : step === 1 ? 0.65 : 0.5;
  return lowOnly
    ? { color: '#d97706', weight: 1, opacity: 0.45, fillColor: '#d97706', fillOpacity: 0.045, dashArray: '4 4', lineWidth, lineOpacity }
    : { color: '#38bdf8', weight: 1, opacity: 0.35, fillColor: '#38bdf8', fillOpacity: 0.05, lineWidth, lineOpacity };
}
function windAloftChipActionsHtml() {
  const expanded = aloftCtx.windAloftChipInfoOpen ? 'true' : 'false';
  return `<span class="wind-aloft-chip-actions">` +
    `<button type="button" class="wind-aloft-chip-info-btn${aloftCtx.windAloftChipInfoOpen ? ' active' : ''}" data-chip-action="info" aria-expanded="${expanded}" aria-label="About these wind aloft estimates" title="About these estimates">${aloftCtx.CHIP_INFO_ICON()}</button>` +
    `<button type="button" class="wind-aloft-chip-collapse" data-chip-action="collapse" aria-label="Collapse wind aloft chip" title="Collapse">${aloftCtx.CHIP_COLLAPSE_ICON_DOWN()}</button>` +
    `</span>`;
}
function windAloftChipIconHtml() {
  return `<span class="wind-aloft-chip-title-icon">${aloftCtx.WIND_ALOFT_ICON()}</span>`;
}
function windAloftBuildSurfaceHtml(surface) {
  if (!surface) return '';
  const bits = [];
  const station = typeof surface.station === 'string' && surface.station ? surface.station : '';
  const stationId = String(surface?.station_id || '').trim().toLowerCase();
  const stationLat = Number(surface?.station_lat);
  const stationLon = Number(surface?.station_lon);
  const stationAttrs = `data-station-id="${aloftCtx.esc(stationId)}"` +
    (Number.isFinite(stationLat) ? ` data-station-lat="${aloftCtx.esc(stationLat.toFixed(6))}"` : '') +
    (Number.isFinite(stationLon) ? ` data-station-lon="${aloftCtx.esc(stationLon.toFixed(6))}"` : '');
  if (station) {
    bits.push(stationId && /^[a-z0-9]+$/.test(stationId)
      ? `<button type="button" class="wind-aloft-chip-station" ${stationAttrs} title="Select station on tracker">${aloftCtx.esc(station)}</button>`
      : `<span class="wind-aloft-chip-station">${aloftCtx.esc(station)}</span>`);
  }
  const distance = aloftCtx.fmtDistanceKm(surface.distance_km);
  if (distance) bits.push(distance);
  const temp = aloftCtx.fmtTemp(surface.temp_c);
  if (temp) bits.push(temp);
  if (Number.isFinite(surface.humidity_pct) && surface.humidity_pct > 1 && surface.humidity_pct <= 100) {
    bits.push(`${Math.round(surface.humidity_pct)}% RH`);
  }
  if (Number.isFinite(surface.wind_dir) && Number.isFinite(surface.wind_kmh)) {
    const spd = aloftCtx.fmtWindSpeed(surface.wind_kmh);
    if (spd) bits.push(`${aloftCtx.soundingWindArrow(surface.wind_dir)} ${Math.round(surface.wind_dir)}° ${spd}`);
  }
  return bits.length ? `<div class="wind-aloft-chip-surface">${bits.join(' · ')}</div>` : '';
}
function windAloftBuildInfoHtml(data, surface, wide = false) {
  const notes = [
    aloftCtx.SOUNDING_WIND_TIP(),
    aloftCtx.SOUNDING_CEILING_TIP(),
    aloftCtx.SOUNDING_CLOUD_TIP(),
    '"low" means the estimate comes from a single aircraft with sparse turns and no independent cross-check; treat the direction and speed as rough guidance only. Low rows are dashed and marked "low".',
    'Radar/Clouds times in the chip are approximate imagery update times, not observation times.',
    'Estimates only — not a forecast. The chip refreshes every 5 minutes while Wind Aloft is on.'
  ];
  if (wide) {
    notes.push('Links jump to an area with recent wind evidence at zoom 9; shaded regions are coarse availability, not exact flight paths.');
  } else {
    const radiusKm = Number.isFinite(data?.radius_km) ? data.radius_km : aloftCtx.windAloftLastPointRadius;
    if (Number.isFinite(radiusKm)) {
      notes.push(`Wind rows use only turn and climb samples within ${Math.round(radiusKm)} km of the map centre. Mountain terrain uses 10 km, flat terrain 25 km; shaded boxes are coarse availability only.`);
    }
    if (!surface) notes.push('No recent station weather in view for cloud base.');
  }
  return `<div class="wind-aloft-chip-info"${aloftCtx.windAloftChipInfoOpen ? '' : ' hidden'}>` +
    `<strong>About these estimates</strong>${notes.map(note => `<p>${aloftCtx.esc(note)}</p>`).join('')}</div>`;
}
function windAloftBuildReadingsHtml(data, reason) {
  const layers = Array.isArray(data?.layers) ? data.layers : [];
  const hasSounding = !!data && data.available !== false;
  const headBits = [];
  if (hasSounding && Number.isFinite(data.thermal_ceiling_m)) {
    headBits.push(`Thermal top ≈ ${aloftCtx.fmtAltValue(data.thermal_ceiling_m)}`);
  }
  const surface = hasSounding ? data.surface || null : null;
  const cloudAgl = surface && Number.isFinite(surface.lcl_agl_m) ? aloftCtx.fmtAltValue(surface.lcl_agl_m) : null;
  const cloudMsl = surface && Number.isFinite(surface.lcl_msl_m) ? aloftCtx.fmtAltValue(surface.lcl_msl_m) : null;
  if (cloudAgl || cloudMsl) {
    const detail = cloudAgl && cloudMsl
      ? `${cloudAgl} AGL / ${cloudMsl} MSL`
      : cloudAgl ? `${cloudAgl} AGL` : `${cloudMsl} MSL`;
    headBits.push(`Cu base ≈ ${detail}`);
  }
  const head = headBits.length ? `<div class="wind-aloft-chip-meta">${aloftCtx.esc(headBits.join(' · '))}</div>` : '';
  const radiusKm = Number.isFinite(data?.radius_km) ? data.radius_km : aloftCtx.windAloftLastPointRadius;
  const scope = hasSounding && Number.isFinite(radiusKm)
    ? `last hour (${aloftCtx.useImperialDistanceUnits() ? aloftCtx.fmtDistanceKm(radiusKm) : `${Math.round(radiusKm)} km`})`
    : 'last hour';
  const winEndSec = Number.isFinite(data?.window_end) ? data.window_end : (aloftCtx.windAloftAtSec > 0 ? aloftCtx.windAloftAtSec : 0);
  const winLabel = winEndSec > 0
    ? new Date(winEndSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : 'latest';
  const nowSec = Math.floor((typeof aloftCtx.serverNow === 'function' ? aloftCtx.serverNow() : Date.now()) / 1000);
  const canStepBack = (aloftCtx.windAloftAtSec === 0 || aloftCtx.windAloftAtSec > nowSec - 3600) && aloftCtx.windPrevSliceAvail !== false;
  const canStepFwd = aloftCtx.windAloftAtSec > 0;
  const timeCtl = (canStepBack || canStepFwd)
    ? `<span class="wind-aloft-chip-time">${canStepBack ? '<button type="button" data-chip-action="wind-time-back" title="Earlier window (15 min steps)" aria-label="Earlier wind window">‹</button>' : ''}<span>${aloftCtx.esc(winLabel)}</span>${canStepFwd ? '<button type="button" data-chip-action="wind-time-now" title="Latest window" aria-label="Latest wind window">›</button>' : ''}</span>`
    : '';
  const shell = `<div class="wind-aloft-chip-title"><span>${windAloftChipIconHtml()}Wind aloft <span>${aloftCtx.esc(scope)}</span></span>${timeCtl}${windAloftChipActionsHtml()}</div>` +
    `${head}${windAloftBuildSurfaceHtml(surface)}`;
  const info = windAloftBuildInfoHtml(data, surface, false);
  if (!hasSounding || !layers.length) {
    const msg = reason || data?.reason || 'No wind aloft data for this area yet.';
    return `${shell}${aloftCtx.windAloftOwmHtml()}<div class="wind-aloft-chip-empty">${aloftCtx.esc(msg)}</div>${info}`;
  }
  const rows = layers.map(l => {
    const low = l.confidence === 'low' || l.single_aircraft === true;
    const arrow = Number.isFinite(l.dir_deg) ? aloftCtx.soundingWindArrow(l.dir_deg) : '·';
    const dir = Number.isFinite(l.dir_deg) ? `${Math.round(l.dir_deg)}°` : '—';
    const spd = Number.isFinite(l.spd_kmh) ? aloftCtx.fmtWindSpeed(l.spd_kmh) : '—';
    const alt = Number.isFinite(l.alt_m) ? aloftCtx.fmtAltCompact(l.alt_m) : '—';
    const aircraft = Math.max(0, Math.round(l.aircraft || 0));
    const samples = Math.max(0, Math.round(l.samples || 0));
    const q = low
      ? `<span class="wind-aloft-low">low · ${aircraft}ac</span>`
      : `${aircraft}ac · ${samples}t`;
    return `<div class="wind-aloft-row${low ? ' low' : ''}">` +
      `<span class="wind-aloft-alt">${aloftCtx.esc(alt)}</span>` +
      `<span class="wind-aloft-arrow" aria-hidden="true">${aloftCtx.esc(arrow)}</span>` +
      `<span class="wind-aloft-dir">${aloftCtx.esc(dir)}</span>` +
      `<span class="wind-aloft-spd">${aloftCtx.esc(spd)}</span>` +
      `<span class="wind-aloft-q">${q}</span></div>`;
  }).join('');
  return `${shell}${aloftCtx.windAloftOwmHtml()}<div class="wind-aloft-chip-meta">Wind sounding:</div><div class="wind-aloft-rows">${rows}</div>${info}`;
}
function syncWindAloftChipLauncher(show) {
  const container = aloftCtx.windAloftChipLauncherControl()?.getContainer?.();
  if (container) container.hidden = !show;
}
function applyWindAloftChipPosition(el, pos) {
  const wrap = aloftCtx.windAloftChipMapWrap();
  if (!wrap || !pos) return;
  // Re-anchor from the closest edge recorded at save time: fullscreen grows
  // the wrap and an absolute offset would drift toward the middle.
  const anchored = reanchorPanelPos(pos, wrap.clientWidth, wrap.clientHeight) || pos;
  const maxLeft = Math.max(4, wrap.clientWidth - el.offsetWidth - 4);
  const maxTop = Math.max(4, wrap.clientHeight - el.offsetHeight - 4);
  aloftCtx.windAloftChipPos = {
    left: Math.min(maxLeft, Math.max(4, Number(anchored.left) || 0)),
    top: Math.min(maxTop, Math.max(4, Number(anchored.top) || 0))
  };
  el.style.left = `${aloftCtx.windAloftChipPos.left}px`;
  el.style.top = `${aloftCtx.windAloftChipPos.top}px`;
  el.style.transform = 'none';
}
function persistWindAloftChipPosition() {
  if (!aloftCtx.windAloftChipPos) return;
  try {
    const wrap = aloftCtx.windAloftChipMapWrap();
    localStorage.setItem(aloftCtx.WIND_CHIP_POS_STORAGE_KEY(), JSON.stringify({
      ...aloftCtx.windAloftChipPos, w: wrap?.clientWidth, h: wrap?.clientHeight
    }));
  } catch (e) {}
}
function wrapWindAloftChipScroll(el) {
  let infoBtn = el.querySelector('.wind-aloft-chip-info-btn');
  if (infoBtn) infoBtn.remove();
  let scroller = el.querySelector(':scope > .wind-aloft-chip-scroll');
  if (!scroller) {
    scroller = document.createElement('div');
    scroller.className = 'wind-aloft-chip-scroll';
  }
  let footer = el.querySelector(':scope > .wind-aloft-chip-footer');
  if (!footer) {
    footer = document.createElement('div');
    footer.className = 'wind-aloft-chip-footer';
  }
  while (el.firstChild && el.firstChild !== scroller && el.firstChild !== footer && el.firstChild !== infoBtn) {
    scroller.appendChild(el.firstChild);
  }
  if (!scroller.parentNode) el.appendChild(scroller);
  if (infoBtn) footer.replaceChildren(infoBtn);
  if (!footer.parentNode) el.appendChild(footer);
}
function setWindAloftChipCollapsed(collapsed) {
  aloftCtx.windAloftChipCollapsed = !!collapsed;
  try {
    localStorage.setItem('ogn_wind_aloft_chip_collapsed', aloftCtx.windAloftChipCollapsed ? '1' : '0');
  } catch (e) {}
  const el = ensureWindAloftChip();
  if (el) el.hidden = aloftCtx.windAloftChipCollapsed || !aloftCtx.windAloftOverlayEnabled();
  syncWindAloftChipLauncher(aloftCtx.windAloftChipCollapsed && aloftCtx.windAloftOverlayEnabled());
  if (!aloftCtx.windAloftChipCollapsed && aloftCtx.windAloftOverlayEnabled()) {
    updateWindAloftChip(null, aloftCtx.windAloftChipLastData);
    fetchWindAloftGrid(true).then(() => updateWindAloftLayer(true));
  }
}
function ensureWindAloftChip() {
  let el = document.getElementById('windAloftChip');
  if (!el) {
    const wrap = aloftCtx.$('mapWrap');
    if (!wrap) return null;
    el = document.createElement('div');
    el.id = 'windAloftChip';
    el.className = 'wind-aloft-chip';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Wind aloft readings and region links');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    wrap.appendChild(el);
  }
  if (!aloftCtx.windAloftChipEventsBound) {
    el.addEventListener('click', event => {
      const stationBtn = event.target.closest?.('.wind-aloft-chip-station[data-station-id]');
      if (stationBtn && el.contains(stationBtn)) {
        event.preventDefault();
        event.stopPropagation();
        aloftCtx.selectAircraftFromList(stationBtn.dataset.stationId, true, aloftCtx.windAloftChipStationFallback(stationBtn));
        return;
      }
      const btn = event.target.closest?.('[data-chip-action]');
      if (!btn || !el.contains(btn)) return;
      if (btn.dataset.chipAction === 'wind-time-back' || btn.dataset.chipAction === 'wind-time-now') {
        const nowSec = Math.floor((typeof aloftCtx.serverNow === 'function' ? aloftCtx.serverNow() : Date.now()) / 1000);
        if (btn.dataset.chipAction === 'wind-time-now') {
          aloftCtx.windAloftAtSec = 0;
        } else {
          const cur = aloftCtx.windAloftAtSec > 0 ? aloftCtx.windAloftAtSec : nowSec;
          aloftCtx.windAloftAtSec = Math.max(nowSec - 3600, cur - 900);
        }
        aloftCtx.windPrevSliceAvail = null;
        aloftCtx.windPrevSliceKey = '';
        aloftCtx.lastSoundingData = null;
        if (typeof updateWindAloftLayer === 'function') updateWindAloftLayer();
        return;
      }
      if (btn.dataset.chipAction === 'info') {
        aloftCtx.windAloftChipInfoOpen = !aloftCtx.windAloftChipInfoOpen;
        const info = el.querySelector('.wind-aloft-chip-info');
        if (info) info.hidden = !aloftCtx.windAloftChipInfoOpen;
        btn.classList.toggle('active', aloftCtx.windAloftChipInfoOpen);
        btn.setAttribute('aria-expanded', String(aloftCtx.windAloftChipInfoOpen));
        if (aloftCtx.windAloftChipPos) applyWindAloftChipPosition(el, aloftCtx.windAloftChipPos);
      } else if (btn.dataset.chipAction === 'wind-wx') {
        aloftCtx.windAloftWxOpen = !aloftCtx.windAloftWxOpen;
        const body = el.querySelector('.wind-aloft-wx-body');
        if (body) body.hidden = !aloftCtx.windAloftWxOpen;
        btn.classList.toggle('collapsed', !aloftCtx.windAloftWxOpen);
        btn.setAttribute('aria-expanded', String(aloftCtx.windAloftWxOpen));
        if (aloftCtx.windAloftChipPos) applyWindAloftChipPosition(el, aloftCtx.windAloftChipPos);
      } else if (btn.dataset.chipAction === 'skewt-open') {
        aloftCtx.openSkewt?.();
      } else if (btn.dataset.chipAction === 'collapse') {
        setWindAloftChipCollapsed(true);
      }
    });
    // Drag from anywhere on the chip — including the readings area when it
    // isn't actually scrolling. Only controls and open info keep their own gestures.
    el.addEventListener('pointerdown', event => {
      if (!el.contains(event.target)) return;
      if (event.target.closest?.('button,a,[data-chip-action],.wind-aloft-chip-info')) return;
      const scroller = event.target.closest?.('.wind-aloft-chip-scroll');
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const wrap = aloftCtx.windAloftChipMapWrap();
      if (!wrap) return;
      event.preventDefault();
      event.stopPropagation();
      const wrapRect = wrap.getBoundingClientRect();
      const chipRect = el.getBoundingClientRect();
      aloftCtx.windAloftChipDrag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: chipRect.left - wrapRect.left,
        startTop: chipRect.top - wrapRect.top,
        width: chipRect.width,
        height: chipRect.height,
        handle: el
      };
      try { el.setPointerCapture(event.pointerId); } catch (e) {}
    });
    el.addEventListener('pointermove', event => {
      const drag = aloftCtx.windAloftChipDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const wrap = aloftCtx.windAloftChipMapWrap();
      if (!wrap) return;
      const maxLeft = Math.max(4, wrap.clientWidth - drag.width - 4);
      const maxTop = Math.max(4, wrap.clientHeight - drag.height - 4);
      aloftCtx.windAloftChipPos = {
        left: Math.min(maxLeft, Math.max(4, drag.startLeft + event.clientX - drag.startX)),
        top: Math.min(maxTop, Math.max(4, drag.startTop + event.clientY - drag.startY))
      };
      el.style.left = `${aloftCtx.windAloftChipPos.left}px`;
      el.style.top = `${aloftCtx.windAloftChipPos.top}px`;
      el.style.transform = 'none';
    });
    const stopChipDrag = event => {
      const drag = aloftCtx.windAloftChipDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      try { drag.handle.releasePointerCapture(event.pointerId); } catch (e) {}
      aloftCtx.windAloftChipDrag = null;
      persistWindAloftChipPosition();
    };
    window.addEventListener('pointerup', stopChipDrag);
    window.addEventListener('pointercancel', stopChipDrag);
    el.addEventListener('lostpointercapture', stopChipDrag);
    // Keep wheel/touch gestures wholly inside the chip. Even when the readings
    // fit, scrolling here must never chain to the page or open the aircraft list
    // on compact layouts.
    el.addEventListener('wheel', event => {
      event.preventDefault();
      event.stopPropagation();
      const scroller = el.querySelector('.wind-aloft-chip-scroll') || el;
      if (scroller.scrollHeight <= scroller.clientHeight + 1) return;
      const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollTop += event.deltaY * step;
    }, { passive: false });
    let chipTouchY = 0;
    el.addEventListener('touchstart', event => {
      if (event.target.closest?.('.wind-aloft-chip-title')) return;
      chipTouchY = event.touches[0]?.clientY ?? 0;
    }, { passive: true });
    el.addEventListener('touchmove', event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.target.closest?.('.wind-aloft-chip-title')) return;
      const scroller = el.querySelector('.wind-aloft-chip-scroll') || el;
      if (scroller.scrollHeight <= scroller.clientHeight + 1) return;
      const y = event.touches[0]?.clientY ?? chipTouchY;
      scroller.scrollTop += chipTouchY - y;
      chipTouchY = y;
    }, { passive: false });
    window.addEventListener('resize', () => {
      const chip = document.getElementById('windAloftChip');
      if (chip && !chip.hidden && aloftCtx.windAloftChipPos) applyWindAloftChipPosition(chip, aloftCtx.windAloftChipPos);
    });
    aloftCtx.windAloftChipEventsBound = true;
  }
  return el;
}
function updateWindAloftChip(regions = null, data = undefined) {
  const el = ensureWindAloftChip();
  if (!el) return;
  if (!aloftCtx.windAloftOverlayEnabled()) {
    el.hidden = true;
    syncWindAloftChipLauncher(false);
    return;
  }
  if (data !== undefined) aloftCtx.windAloftChipLastData = data;
  if (aloftCtx.windAloftChipCollapsed) {
    el.hidden = true;
    syncWindAloftChipLauncher(true);
    return;
  }
  syncWindAloftChipLauncher(false);
  const bounds = aloftCtx.map().getBounds();
  const zoomedIn = windAloftHasCenterCell();
  // Once we are in a region, show its readings instead of jump links/hints.
  if (zoomedIn) {
    el.classList.add('has-readings');
    el.setAttribute('aria-label', 'Wind aloft readings');
    aloftCtx.fetchOwmWeather();
    aloftCtx.probeWindPrevSlice();
    el.innerHTML = windAloftBuildReadingsHtml(data, data?.reason || null);
    wrapWindAloftChipScroll(el);
    el.hidden = false;
    if (aloftCtx.windAloftChipPos) applyWindAloftChipPosition(el, aloftCtx.windAloftChipPos);
    return;
  }
  el.classList.remove('has-readings');
  el.setAttribute('aria-label', 'Wind aloft region links');
  let list = regions;
  if (!Array.isArray(list)) {
    const view = { south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() };
    const cells = Array.isArray(aloftCtx.windAloftGridData?.cells) ? aloftCtx.windAloftGridData.cells : [];
    list = windAloftAggregateCells(cells.filter(cell => cell && windAloftBoundsIntersects(view, cell)), windAloftGridStepForZoom(aloftCtx.map().getZoom()));
  }
  if (!list.length) { el.hidden = true; el.innerHTML = ''; return; }
  const links = list.map(region => {
    const label = aloftCtx.windAloftRegionLabel(region);
    const href = aloftCtx.windAloftRegionHash(region);
    return `<a class="wind-aloft-chip-link" href="${aloftCtx.esc(href)}" title="Jump to ${aloftCtx.esc(label)} at zoom 9">${aloftCtx.esc(label)} ↗</a>`;
  }).join('');
  el.innerHTML = `<div class="wind-aloft-chip-title"><span>${windAloftChipIconHtml()}Wind aloft · ${list.length} region${list.length === 1 ? '' : 's'} <span>zoom in for readings</span></span>${windAloftChipActionsHtml()}</div>` +
    `<div class="wind-aloft-chip-links">${links}</div>${aloftCtx.windAloftImageryHtml()}${windAloftBuildInfoHtml(null, null, true)}`;
  wrapWindAloftChipScroll(el);
  el.hidden = false;
  if (aloftCtx.windAloftChipPos) applyWindAloftChipPosition(el, aloftCtx.windAloftChipPos);
}
async function updateWindAloftLayer(force = false) {
  if (!aloftCtx.windAloftOverlayEnabled()) return;
  await fetchWindAloftGrid(force);
  const bounds = aloftCtx.map().getBounds();
  const zoomedIn = windAloftHasCenterCell();
  const view = { south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() };

  // Local readings are anchored at the map centre. Terrain relief picks the
  // radius: 10 km in mountains, 25 km in flat land, 10 km if DEM is missing.
  let point = null;
  let skey = '';
  if (zoomedIn) {
    point = aloftCtx.map().getCenter();
    const terrain = await windAloftTerrainForPoint(point.lat, point.lng);
    aloftCtx.windAloftLastPointRadius = terrain.radiusKm;
    skey = aloftCtx.soundingPointKey(point.lat, point.lng, aloftCtx.windAloftLastPointRadius);
  }
  const key = [view.south.toFixed(2), view.west.toFixed(2), view.north.toFixed(2), view.east.toFixed(2), Math.round(aloftCtx.map().getZoom()), aloftCtx.windAloftGridData?.generated_at || 0, skey].join('|');
  const detailStale = zoomedIn && !aloftCtx.soundingDataIsFresh(aloftCtx.lastSoundingData, skey, 5 * 60 * 1000);
  if (!force && !detailStale && key === aloftCtx.windAloftRenderKey) { aloftCtx.sync3DWindAloft(); return; }
  aloftCtx.windAloftRenderKey = key;

  aloftCtx.windAloftLayer().clearLayers();
  const features = [];
  const cells = Array.isArray(aloftCtx.windAloftGridData?.cells) ? aloftCtx.windAloftGridData.cells : [];
  const step = windAloftGridStepForZoom(aloftCtx.map().getZoom());
  const visibleCells = cells.filter(cell => cell &&
    Number.isFinite(cell.south) && Number.isFinite(cell.west) && Number.isFinite(cell.north) && Number.isFinite(cell.east) &&
    windAloftBoundsIntersects(view, cell));
  const regions = windAloftAggregateCells(visibleCells, step);
  // At local zoom the chip waits for the detailed sounding so it can show
  // readings instead of jump links/hints.
  if (!zoomedIn) updateWindAloftChip(regions);
  // Coarse grid boxes stay as a faint availability cue only. The local reading
  // itself is drawn as a circle below, not painted across the whole box.
  if (regions.length) {
    for (const region of regions) {
      if (!windAloftBoundsIntersects(view, region)) continue;
      const c = region;
      const style = windAloftCellStyle(c, step);
      if (zoomedIn) {
        // The grid is only a coarse availability cue once a local point
        // reading is shown; keep it visually behind the circle.
        style.opacity *= 0.5;
        style.fillOpacity *= 0.5;
        style.lineOpacity *= 0.5;
      }
      const rectBounds = [[c.south, c.west], [c.north, c.east]];
      L.rectangle(rectBounds, { ...style, interactive: false }).addTo(aloftCtx.windAloftLayer());
      L.rectangle(rectBounds, {
        color: style.color, weight: style.lineWidth, opacity: style.lineOpacity,
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: aloftCtx.windAloftOutlinePaneName()
      }).addTo(aloftCtx.windAloftLayer());
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [[[c.west,c.south],[c.east,c.south],[c.east,c.north],[c.west,c.north],[c.west,c.south]]] },
        properties: {
          fillColor: style.fillColor, fillOpacity: style.fillOpacity,
          lineColor: style.color, lineWidth: style.lineWidth, lineOpacity: style.lineOpacity
        }
      });
    }
  }

  const drawGridCircles = aloftCtx.map().getZoom() >= 11;
  if (drawGridCircles) {
    for (const cell of visibleCells) {
      const bands = Array.isArray(cell?.bands) ? cell.bands : [];
      if (!bands.length) continue;
      const lat = (Number(cell.south) + Number(cell.north)) / 2;
      const lon = (Number(cell.west) + Number(cell.east)) / 2;
      const radiusKm = 20;
      const lowOnly = bands.every(b => b?.confidence === 'low' || b?.single_aircraft === true);
      const style = lowOnly
        ? { color: '#d97706', weight: 1.1, opacity: 0.5, fillColor: '#d97706', fillOpacity: 0.05, dashArray: '5 4' }
        : { color: '#38bdf8', weight: 1.1, opacity: 0.42, fillColor: '#38bdf8', fillOpacity: 0.06 };
      L.circle([lat, lon], { radius: radiusKm * 1000, ...style, interactive: false }).addTo(aloftCtx.windAloftLayer());
      L.circle([lat, lon], {
        radius: radiusKm * 1000,
        color: style.color, weight: Math.max(2, style.weight || 1.1), opacity: Math.max(0.55, style.opacity || 0.4),
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: aloftCtx.windAloftOutlinePaneName()
      }).addTo(aloftCtx.windAloftLayer());
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [windAloftCircleRing(lat, lon, radiusKm)] },
        properties: { fillColor: style.fillColor, fillOpacity: Math.max(style.fillOpacity, 0.08), lineColor: style.color }
      });
    }
  }

  if (zoomedIn) {
    const params = aloftCtx.soundingPointParams(point.lat, point.lng, aloftCtx.windAloftLastPointRadius);
    let data = detailStale ? null : aloftCtx.lastSoundingData;
    if (!data) {
      try {
        const res = await aloftCtx.proxyFetch(`ogn-proxy.php?${params}`, { cache: 'no-store' });
        if (res.ok) {
          data = await res.json();
          aloftCtx.lastSoundingData = { ...data, _key: skey };
          aloftCtx.refreshOpenSoundingPopups();
        }
      } catch (e) {}
    }
    const drawGridCircles = aloftCtx.map().getZoom() >= 11;
    let chipData = data || { available: false, reason: 'Could not load wind aloft right now.', layers: [] };
    if ((!chipData?.available || !Array.isArray(chipData.layers) || !chipData.layers.length)) {
      const centerCell = visibleCells.find(c => windAloftBoundsContainsPoint(c, point.lat, point.lng));
      const bands = Array.isArray(centerCell?.bands) ? centerCell.bands : [];
      if (bands.length) {
        chipData = {
          ...chipData,
          available: true,
          reason: null,
          radius_km: 20,
          layers: bands.map(b => ({ ...b }))
        };
      }
    }
    updateWindAloftChip(regions, chipData);

    const circleData = (data?.available && Array.isArray(data.layers) && data.layers.length) ? data : chipData;
    if (!drawGridCircles && circleData?.available && Array.isArray(circleData.layers) && circleData.layers.length) {
      const lat = Number.isFinite(circleData.center_lat) ? circleData.center_lat : point.lat;
      const lon = Number.isFinite(circleData.center_lon) ? circleData.center_lon : point.lng;
      const radiusKm = Number.isFinite(circleData.radius_km) ? circleData.radius_km : aloftCtx.windAloftLastPointRadius;
      const lowOnly = circleData.layers.every(l => l.confidence === 'low' || l.single_aircraft === true);
      const style = lowOnly
        ? { color: '#d97706', weight: 1.2, opacity: 0.55, fillColor: '#d97706', fillOpacity: 0.06, dashArray: '5 4' }
        : { color: '#38bdf8', weight: 1.2, opacity: 0.45, fillColor: '#38bdf8', fillOpacity: 0.07 };
      L.circle([lat, lon], {
        radius: radiusKm * 1000, ...style, interactive: false
      }).addTo(aloftCtx.windAloftLayer());
      L.circle([lat, lon], {
        radius: radiusKm * 1000,
        color: style.color, weight: Math.max(2, style.lineWidth || 1.2), opacity: Math.max(0.6, style.opacity || 0.4),
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: aloftCtx.windAloftOutlinePaneName()
      }).addTo(aloftCtx.windAloftLayer());
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [windAloftCircleRing(lat, lon, radiusKm)] },
        properties: { fillColor: style.fillColor, fillOpacity: Math.max(style.fillOpacity, 0.08), lineColor: style.color }
      });
    }
  }

  window._windAloft3DGeoJSON = { type: 'FeatureCollection', features };
  aloftCtx.sync3DWindAloft();
}
function maybeRefreshWindAloft() {
  if (!aloftCtx.windAloftOverlayEnabled() || document.hidden || aloftCtx.replayActive()) return;
  if (!aloftCtx.windAloftGridFetchAt || Date.now() - aloftCtx.windAloftGridFetchAt >= 5 * 60 * 1000) {
    fetchWindAloftGrid(true).then(() => updateWindAloftLayer(true));
    return;
  }
  // The chip's detailed sounding has its own 5-minute clock, independent of
  // the coarse grid refresh, so an open local view keeps its readings current.
  const bounds = aloftCtx.map().getBounds();
  if (!aloftCtx.windAloftChipCollapsed && windAloftHasCenterCell() &&
      !aloftCtx.soundingDataIsFresh(aloftCtx.lastSoundingData, windAloftSoundingKeyForView(), 5 * 60 * 1000)) {
    updateWindAloftLayer();
  }
}

export function initWindAloft(c) {
  aloftCtx = c;
}

export { windAloftSoundingKeyForView, windAloftSpoke, windAloftTerrainForPoint, windAloftCircleRing, windAloftBoundsArea, windAloftBoundsContainsPoint, windAloftHasCenterCell, windAloftBoundsIntersects, fetchWindAloftGrid, windAloftGridStepForZoom, windAloftAggregateCells, windAloftCellStyle, windAloftChipActionsHtml, windAloftChipIconHtml, windAloftBuildSurfaceHtml, windAloftBuildInfoHtml, windAloftBuildReadingsHtml, syncWindAloftChipLauncher, applyWindAloftChipPosition, persistWindAloftChipPosition, wrapWindAloftChipScroll, setWindAloftChipCollapsed, ensureWindAloftChip, updateWindAloftChip, updateWindAloftLayer, maybeRefreshWindAloft };

// windAloftOwmHtml: renders the point-weather section of the wind-aloft chip.
// Extracted from app.js Dec 21 2026. Live state stays in app.js and is reached
// through owmCtx accessors.

let owmCtx = null;

function windAloftOwmHtml() {
  const parts = [];
  parts.push(`<div class="wind-aloft-chip-meta"><button type="button" class="wind-aloft-chip-station" data-chip-action="skewt-open" title="Open the forecast Skew-T sounding for the crosshair spot">📈 Skew-T sounding</button></div>`);
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const windWordFor = ms => !Number.isFinite(ms) ? null
    : ms < 0.5 ? 'calm' : ms < 3.3 ? 'light' : ms < 5.5 ? 'gentle' : ms < 8 ? 'moderate' : ms < 10.7 ? 'fresh' : 'strong';
  const cur = owmCtx.wxCurrent();
  if (cur?.main) {
    const sentences = [];
    const desc = String(cur.weather?.[0]?.description || '').trim();
    const t = owmCtx.fmtTemp(cur.main.temp);
    const headBits = [desc, t].filter(Boolean).join(desc && t ? ', ' : ' ');
    if (headBits) sentences.push(cap(headBits));
    const spdMs = cur.wind?.speed, gustMs = cur.wind?.gust, deg = cur.wind?.deg;
    const word = windWordFor(spdMs);
    if (word) {
      const dirs = ['northerly', 'north-easterly', 'easterly', 'south-easterly', 'southerly', 'south-westerly', 'westerly', 'north-westerly'];
      const dirAdj = Number.isFinite(deg) ? dirs[Math.round(deg / 45) % 8] : null;
      let s = word === 'calm' ? 'Calm' : cap(dirAdj ? `${word} ${dirAdj} wind` : `${word} wind`);
      if (Number.isFinite(gustMs) && gustMs > spdMs + 1) s += `, gusting ${owmCtx.fmtWindSpeed(gustMs * 3.6)}`;
      sentences.push(s);
    }
    const clauses = [];
    const dew = owmCtx.dewPointC(cur.main.temp, cur.main.humidity);
    if (Number.isFinite(dew)) clauses.push('cloud base about ' + owmCtx.fmtAltValue(Math.max(0, Math.round(125 * (cur.main.temp - dew)))));
    const cloudPct = Number(cur.clouds?.all);
    if (Number.isFinite(cloudPct)) clauses.push(`${Math.round(cloudPct)}% cloud cover`);
    const rainMm = cur.rain?.['1h'];
    if (Number.isFinite(rainMm) && rainMm > 0) clauses.push(owmCtx.useImperialDistanceUnits() ? `${(rainMm / 25.4).toFixed(rainMm >= 25.4 ? 1 : 2)} in of rain in the last hour` : `${rainMm >= 10 ? Math.round(rainMm) : Math.round(rainMm * 10) / 10} mm of rain in the last hour`);
    if (clauses.length) sentences.push(cap(clauses.join('; ')));
    if (sentences.length) parts.push(`<div class="wind-aloft-chip-meta">${owmCtx.esc('Current: ' + sentences.join('. ') + '.')}</div>`);
  }
  const list = Array.isArray(owmCtx.wxForecast()?.list) ? owmCtx.wxForecast().list.slice(0, 6) : [];
  if (list.length) {
    const bits = [];
    // Expect = what to expect in the next few hours (first hourly slot vs ~2h ahead).
    const soon = list.slice(0, 3);
    const soonLast = soon[soon.length - 1];
    const pop0 = list[0]?.pop, popN = soonLast?.pop;
    const rainNow = owmCtx.wxCurrent()?.rain?.['1h'];
    if (Number.isFinite(pop0) && Number.isFinite(popN)) {
      if (pop0 >= 0.5 && popN < pop0 - 0.25) bits.push('rain easing');
      else if (popN >= 0.5 && popN > pop0 + 0.25) bits.push('rain arriving');
      else if (pop0 >= 0.5) bits.push('rain continuing');
      else if ((rainNow || 0) > 0.1) bits.push('light rain now');
    } else if ((rainNow || 0) > 0.1) bits.push('light rain now');
    const baseOf = e => (Number.isFinite(e?.main?.temp) && Number.isFinite(e?.main?.dew_point)) ? Math.max(0, Math.round(125 * (e.main.temp - e.main.dew_point))) : NaN;
    const b0 = baseOf(list[0]), bN = baseOf(soonLast);
    if (Number.isFinite(b0) && Number.isFinite(bN)) {
      if (bN > b0 + 100) bits.push('cloud base rising to ~' + owmCtx.fmtAltValue(bN));
      else if (bN < b0 - 100) bits.push('cloud base lowering to ~' + owmCtx.fmtAltValue(bN));
      else bits.push('cloud base ~' + owmCtx.fmtAltValue(Math.round((b0 + bN) / 2)));
    }
    const c0 = Number(list[0]?.clouds?.all), cN = Number(soonLast?.clouds?.all);
    if (Number.isFinite(c0) && Number.isFinite(cN)) {
      if (cN > c0 + 20) bits.push(`cloud increasing to ~${Math.round(cN)}%`);
      else if (cN < c0 - 20) bits.push(`cloud decreasing to ~${Math.round(cN)}%`);
      else bits.push(`cloud ~${Math.round((c0 + cN) / 2)}%`);
    }
    let maxSpd = NaN, maxGust = NaN;
    for (const e of soon) {
      if (Number.isFinite(e.wind?.speed)) maxSpd = Math.max(maxSpd || 0, e.wind.speed);
      if (Number.isFinite(e.wind?.gust)) maxGust = Math.max(maxGust || 0, e.wind.gust);
    }
    const windWord = !Number.isFinite(maxSpd) ? null : maxSpd < 0.5 ? 'calm' : maxSpd < 3.3 ? 'light winds' : maxSpd < 5.5 ? 'gentle winds' : maxSpd < 8 ? 'moderate winds' : 'fresh winds';
    if (windWord) bits.push(windWord + (Number.isFinite(maxGust) && maxGust > maxSpd + 1 ? ', gusts ' + owmCtx.fmtWindSpeed(maxGust * 3.6) : ''));
    if (bits.length) {
      parts.push(`<div class="wind-aloft-chip-meta">${owmCtx.esc('Expect: ' + bits.join(', ') + '.')}</div>`);
    }
  }
  if (list.length) {
    const head = `<div class="wind-aloft-wx-head"><span>Time</span><span>Temp</span><span>Base</span><span>Cloud</span><span>Wind</span><span>Rain</span></div>`;
    const rows = list.map(e => {
      const time = owmCtx.fmtBrowserLocalTime(e.dt * 1000);
      const temp = owmCtx.fmtTemp(e.main?.temp);
      const spread = (Number.isFinite(e.main?.temp) && Number.isFinite(e.main?.dew_point)) ? e.main.temp - e.main.dew_point : NaN;
      const base = Number.isFinite(spread) ? owmCtx.fmtAltValue(Math.max(0, Math.round(125 * spread))) : '—';
      const arrow = Number.isFinite(e.wind?.deg) ? owmCtx.soundingWindArrow(e.wind.deg) : '·';
      const spd = owmCtx.fmtWindSpeed(e.wind?.speed * 3.6);
      const gustTxt = Number.isFinite(e.wind?.gust) ? owmCtx.fmtWindSpeed(e.wind.gust * 3.6) : '';
      const gustNum = gustTxt ? parseInt(gustTxt, 10) : NaN;
      const cloud = Number.isFinite(Number(e.clouds?.all)) ? Math.round(Number(e.clouds.all)) + '%' : '—';
      const rain = Math.round((e.pop || 0) * 100) + '%';
      return `<div class="wind-aloft-wx-row"><span>${owmCtx.esc(time)}</span><span>${owmCtx.esc(temp)}</span><span>${owmCtx.esc(base)}</span><span>${owmCtx.esc(cloud)}</span><span>${owmCtx.esc(`${arrow} ${spd}${Number.isFinite(gustNum) ? ` (${gustNum})` : ''}`)}</span><span>${owmCtx.esc(rain)}</span></div>`;
    }).join('');
    parts.push(`<div class="wind-aloft-chip-meta">Forecast:</div><div class="wind-aloft-wx">${head}${rows}</div>`);
  }
  const imageryHtml = owmCtx.windAloftImageryHtml();
  if (imageryHtml) parts.push(imageryHtml);
  const inner = parts.join('');
  if (!inner) return '';
  return `<div class="wind-aloft-wx-section"><button type="button" class="wind-aloft-wx-toggle section-head${owmCtx.windAloftWxOpen() ? '' : ' collapsed'}" data-chip-action="wind-wx" aria-expanded="${owmCtx.windAloftWxOpen()}" title="Weather from Open-Meteo"><span>Weather</span><span class="section-caret" aria-hidden="true">▾</span></button><div class="wind-aloft-wx-body"${owmCtx.windAloftWxOpen() ? '' : ' hidden'}>${inner}</div></div>`;
}

export function initWindOwm(c) {
  owmCtx = c;
}

export { windAloftOwmHtml };
