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
    try { ll = (ctx.map3dActive() && ctx.map3d()) ? m.unproject([sx, sy]) : m.containerPointToLatLng([sx, sy]); } catch (_) {}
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
        const [bu, bv] = bs;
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
function windFlowProject(lat, lon) {
  try {
    // 3D: drape onto the DEM surface (summits included). A plain
    // map3d.project([lon, lat]) puts the point on the sea-level plane,
    // which pitched over relief displaces downhill toward the viewer —
    // streaks then sit on near slopes instead of the surface at their
    // lat/lon and skew along the view direction (up/down on screen).
    if (ctx.map3dActive() && ctx.map3d()) return ctx.projectGroundPoint(lon, lat);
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
    const [u, v] = s;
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
    const pts = [];
    for (const entry of p.trail) {
      if (!entry[2] || entry[3] !== windFlowCamEpoch) {
        entry[2] = windFlowProject(entry[0], entry[1]);
        entry[3] = windFlowCamEpoch;
      }
      const pt = entry[2];
      if (!pt || pt.x < -24 || pt.x > W + 24 || pt.y < -24 || pt.y > H + 24) continue;
      pts.push(pt);
    }
    if (!pts.length) continue;
    // Extend the streak backwards along its travel direction so light
    // winds still read as flow (single-frame segments have no texture
    // accumulation like Forsyth's persistent trails).
    {
      const ext = Math.min(12, Math.max(2, spd * 2));
      let extended = false;
      if (pts.length >= 2) {
        const dx = pts[0].x - pts[1].x, dy = pts[0].y - pts[1].y;
        const len = Math.hypot(dx, dy);
        if (len >= 0.01) {
          pts.unshift({ x: pts[0].x + dx / len * ext, y: pts[0].y + dy / len * ext });
          extended = true;
        }
      }
      if (!extended && spd > 0.01) {
        // Degenerate/single-point trail: extend from a ground point a
        // short way upwind of the head and project it. (A screen-space
        // u/v extension assumed north-up flat and broke under pitch.)
        const backM = ext * mPerPx;
        const bp = windFlowProject(
          p.lat - (v / spd) * backM / 111320,
          p.lon - (u / spd) * backM / (111320 * cosLat));
        if (bp) pts.unshift(bp);
      }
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
      continue;
    }
    const headW = 1.0 + 0.45 * sm;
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
  const w = parent.clientWidth || 0, h = parent.clientHeight || 0;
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
    windFlowCanvas.style.zIndex = in3d ? '1' : '0';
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
