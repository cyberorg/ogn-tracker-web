// 3D markers: DOM marker projection, effective (dead-reckoned) positions,
// terrain clearance and halo scaling. Extracted from app.js Dec 20 2026 as the
// first slice of s3d-markers.js. initS3dMarkers(ctx) receives getters for the
// live state; the helpers are exported back for the rest of the app.

import { s3dProjectMercatorWithMatrix, s3dViewportSize, s3dProjectGroundPoint, s3dProject3DPoint, s3dQueryTerrainElevation, s3dTerrainMaxM, s3dGlobePointOnFront } from './s3d-map.js';
import { measureMode, addMeasurePoint } from './measure.js';

let ctx = null;
const $ = id => document.getElementById(id);
// Marker-motion throttle: ~30fps instead of display-refresh (~60fps). Replay
// aircraft glide slowly; 30fps is smooth enough and cuts the per-frame
// projection + DOM update cost nearly in half.
let s3dLastMarkerMotionMs = 0;
let s3dLastMarkerLabelCollisionMs = 0;
const S3D_MARKER_MOTION_INTERVAL_MS = 66;
const S3D_MARKER_LABEL_COLLISION_INTERVAL_MS = 300;

let s3dMarkerPosDirty = true;
function s3dMarkPositionsDirty() { s3dMarkerPosDirty = true; }

function s3dUpdateMarkerStateClasses(item) {
  if (!item?.el) return;
  // Replay markers (rpts:/rfocus:) have no live staleness. Their popupData
  // spreads the live record, whose receivedAtMs is usually hours old during a
  // replay — the stale/landed dim used to hit the wrap, and with the WebGL
  // model shown the wrap's only visible 3D content is the name chip and the
  // HUD line, so exactly those muted. Replay's own no-data state is the
  // deliberate no-replay-fix dim, handled separately.
  const s3dKey = String(item.el.dataset.s3dKey || '');
  if (s3dKey.startsWith('rpts:') || s3dKey.startsWith('rfocus:')) {
    item.el.classList.remove('stale', 'landed');
    return;
  }
  const a = item.popupData || {};
  const type = ctx.getResolvedType(a);
  const seenMs = ctx.displaySeenMs(a);
  const age = seenMs > 0 ? ctx.serverNow() - seenMs : NaN;
  const stale = Number.isFinite(age) && age > ctx.liveSeenDotFreshMs(a);
  const speed = Number(a.speed);
  const landed = !stale && type !== 15 && Number.isFinite(speed) && speed < 5;
  const lastKnown = !!(item._offlineLastKnown || a.__lastKnown || a.__offlineLastKnown);
  item.el.classList.toggle('stale', stale);
  item.el.classList.toggle('landed', landed);
  item.el.classList.toggle('offline-last-known', lastKnown);
  item.el.querySelector('.glider-wrap')?.classList.toggle('offline-last-known', lastKnown);
}

function s3dUpdateMarkerFx(item, px, py, pos = null) {
  if (!item?.el) return;
  const line = item.el.querySelector('.s3d-alt-line');
  if (!line) return;
  if (item.onScreen === false) {
    line.style.display = 'none';
    return;
  }
  const priority = item.el.classList.contains('selected') ||
    item.el.classList.contains('focused') ||
    ctx.isEmergency(item.popupData || {});
  if (!(priority && ctx.s3dAltitudeLine())) {
    line.style.display = 'none';
    return;
  }
  // Ground anchor must belong to the same position the marker is drawn at, or
  // the altitude line skews while the followed aircraft is dead-reckoned.
  const fxLat = Number.isFinite(pos?.lat) ? pos.lat : item.lat;
  const fxLon = Number.isFinite(pos?.lon) ? pos.lon : item.lon;
  const ground = s3dProjectGroundPoint(fxLon, fxLat) ||
    (ctx.map3d()?.project ? ctx.map3d().project([fxLon, fxLat]) : null);
  if (!ground || !Number.isFinite(ground.x) || !Number.isFinite(ground.y)) {
    line.style.display = 'none';
    return;
  }
  const dx = ground.x - px;
  const dy = ground.y - py;
  line.style.display = 'block';
  line.style.height = `${Math.hypot(dx, dy)}px`;
  line.style.transform = `rotate(${Math.atan2(dx, dy)}rad)`;
}

function s3dLerpDomMarkerToTarget(item) {
  if (!item || item._s3dTargetX == null || item._s3dTargetY == null) return;
  const now = performance.now();
  const cameraMoving = !!$('map3d')?.classList.contains('ogn-3d-camera-moving');
  if (!Number.isFinite(item._s3dDispX) || !Number.isFinite(item._s3dDispY) || cameraMoving) {
    item._s3dDispX = item._s3dTargetX; item._s3dDispY = item._s3dTargetY; item._s3dDispAt = now;
  } else {
    const dt = Math.max(0, Math.min(0.2, (now - (item._s3dDispAt || now)) / 1000));
    item._s3dDispAt = now;
    // Smooth between render-frame projections (fixes steppy vertical/horizontal
    // motion when render FPS < display FPS) while keeping projection authoritative.
    const k = 1 - Math.exp(-dt / 0.085);
    item._s3dDispX += (item._s3dTargetX - item._s3dDispX) * k;
    item._s3dDispY += (item._s3dTargetY - item._s3dDispY) * k;
    // Snap when very close to avoid endless tiny updates.
    if (Math.abs(item._s3dTargetX - item._s3dDispX) < 0.05) item._s3dDispX = item._s3dTargetX;
    if (Math.abs(item._s3dTargetY - item._s3dDispY) < 0.05) item._s3dDispY = item._s3dTargetY;
  }
  const css = `translate(-50%, -50%) translate(${item._s3dDispX.toFixed(1)}px, ${item._s3dDispY.toFixed(1)}px)`;
  if (item.s3dLastTransform !== css) {
    item.el.style.transform = css;
    item.s3dLastTransform = css;
  }
}

function s3dUpdateDomMarkerPosition(item, project = true) {
  if (!item || !item.el || !ctx.map3d()) return;
  if (!project) {
    if (item.onScreen && item.s3dLastDisplay !== 'none') s3dLerpDomMarkerToTarget(item);
    return;
  }
  // Globe view shows only the native bulk cluster layer: hide every full DOM
  // marker (SVG icon + name + halo), including priority/selected aircraft.
  // (The WebGL marker layer does not render in globe projection anyway.)
  if (ctx.autoGlobeActive()) {
    item.onScreen = false;
    if (item.s3dLastDisplay !== 'none') { item.el.style.display = 'none'; item.s3dLastDisplay = 'none'; }
    return;
  }
  // Clustered bulk hides ordinary full markers, but priority aircraft
  // (selected/followed/pinned/emergency) keep their real 3D marker.
  if (ctx.s3dBulkZoomActive() && !ctx.s3dIsBulkPriority(item.popupData || {})) {
    item.onScreen = false;
    if (item.s3dLastDisplay !== 'none') { item.el.style.display = 'none'; item.s3dLastDisplay = 'none'; }
    return;
  }
  let px, py;
  // Replay field markers: interpolate position from the track every frame so
  // they glide smoothly instead of stepping at the playback-loop rate.
  let pos = s3dEffectiveMarkerPos(item);
  if (ctx.replayActive() && item._replayId != null && ctx.replayFieldTracks && typeof ctx.interpolateTrackPointsAt === 'function') {
    const pts = ctx.replayFieldTracks().get(String(item._replayId).toLowerCase());
    if (pts?.length) {
      const ip = ctx.interpolateTrackPointsAt(pts, ctx.replayTsMs(), { skipMetrics: true });
      if (ip && Number.isFinite(ip.lat) && Number.isFinite(ip.lon)) {
        pos = { lat: ip.lat, lon: ip.lon, alt: Number.isFinite(ip.alt) ? ip.alt : pos.alt };
      }
    }
  }
  const cameraMoving = !!$('map3d')?.classList.contains('ogn-3d-camera-moving');
  // Low-zoom perf: camera stationary + non-priority + moved less than ~0.8px => skip.
  if (!cameraMoving && item.onScreen !== false) {
    const isPriority = item.el.classList.contains('selected') || item.el.classList.contains('focused')
      || ctx.isEmergency(item.popupData || {}) || (typeof ctx.s3dIsBulkPriority === 'function' && ctx.s3dIsBulkPriority(item.popupData || {}));
    const key = String(item.key || '');
    const isReplayMarker = key.startsWith('rpts:') || key.startsWith('rfocus:');
    if (!isPriority && !isReplayMarker && !item._isCarMarker && !item._isWalkingMarker
        && Number.isFinite(item._s3dProjLat) && Number.isFinite(item._s3dProjLon)
        && Number.isFinite(pos?.lat) && Number.isFinite(pos?.lon)) {
      const z = Number(ctx.map3d()?.getZoom?.());
      const cosLat = Math.max(0.2, Math.cos(pos.lat * Math.PI / 180));
      const mpp = Number.isFinite(z) ? (40075016.686 * cosLat / (512 * Math.pow(2, z))) : 100;
      const threshM = mpp * 0.8;
      const dLatM = (pos.lat - item._s3dProjLat) * 111320;
      const dLonM = (pos.lon - item._s3dProjLon) * 111320 * cosLat;
      if ((dLatM * dLatM + dLonM * dLonM) < (threshM * threshM)) return;
    }
  }
  // Ground pictograms (car/walker) stick to the terrain surface: never
  // float at the reported altitude or the terrain-clearance lift. The
  // WebGL-layer cached projection is altitude-based, so bypass it here.
  const groundStick = !!(item._isCarMarker || item._isWalkingMarker);
  if (!groundStick && item.s3dProjFrame === ctx.s3dProjectionFrame() &&
      Number.isFinite(item.s3dProjX) && Number.isFinite(item.s3dProjY)) {
    // Same render frame: the WebGL layer already projected it.
    px = item.s3dProjX;
    py = item.s3dProjY;
  } else {
    const qGround = groundStick ? s3dQueryTerrainElevation(pos.lon, pos.lat) : null;
    const tGround = groundStick ? s3dTerrainMaxM(pos.lon, pos.lat) : null;
    // 0 means "tile not loaded yet" here, not sea level: fall back to the
    // reported altitude (normal clearance path) until DEM data arrives.
    const groundAlt = groundStick
      ? ((qGround != null && qGround !== 0) ? qGround : (tGround != null && tGround !== 0 ? tGround : null))
      : null;
    const pt = ctx.autoGlobeActive()
      ? ctx.map3d().project?.([pos.lon, pos.lat])
      : s3dProject3DPoint(pos.lon, pos.lat, groundAlt != null ? groundAlt : pos.alt,
          groundAlt != null ? 0 : s3dMarkerClearanceForItem(item), ctx.s3dFpvLiftSkip(item));
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      item.onScreen = false;
      if (item.s3dLastDisplay !== 'none') {
        item.el.style.display = 'none';
        item.s3dLastDisplay = 'none';
      }
      return;
    }
    if (ctx.autoGlobeActive() && !s3dGlobePointOnFront(pos.lon, pos.lat, pt)) {
      item.onScreen = false;
      if (item.s3dLastDisplay !== 'none') {
        item.el.style.display = 'none';
        item.s3dLastDisplay = 'none';
      }
      return;
    }
    px = pt.x;
    py = pt.y;
  }
  if (item._carSpiderOffset) { px += item._carSpiderOffset.dx; py += item._carSpiderOffset.dy; }
  if (Number.isFinite(pos?.lat) && Number.isFinite(pos?.lon)) { item._s3dProjLat = pos.lat; item._s3dProjLon = pos.lon; }
  // Leaflet culls outside markers in 2D. The 3D custom layer positions DOM and
  // WebGL markers itself, so cull them by projected screen position here too.
  // The margin covers the marker plus its name/HUD before hiding it.
  const { width, height } = s3dViewportSize();
  const margin = ctx.S3D_MARKER_CULL_MARGIN_PX();
  item.onScreen = !width || !height ||
    (px >= -margin && px <= width + margin && py >= -margin && py <= height + margin);
  const fpvHide = (ctx.replayActive() && ctx.replayFpvActive() && item.key === 'rfocus:active') ||
    (!ctx.replayActive() && ctx.followFpvActive() && ctx.followedAddress() && item.key === `live:${ctx.followedAddress()}`);
  const display = (item.onScreen && !fpvHide) ? '' : 'none';
  if (item.s3dLastDisplay !== display) {
    item.el.style.display = display;
    item.s3dLastDisplay = display;
  }
  // The arrowhead itself is rotated in WebGL. Keep the DOM hit target and its
  // name screen-aligned so the label always reads below the marker, whatever
  // the map bearing or pitch.
  // Store render-frame projection as target; lerp displayed position for
  // smooth motion between render frames (dead-reckoned pose stays smooth).
  item._s3dTargetX = px; item._s3dTargetY = py;
  if (display !== 'none') {
    s3dLerpDomMarkerToTarget(item);
  } else {
    item._s3dDispX = px; item._s3dDispY = py;
  }
  // Ground pictograms (car/walker DOM markers) point along their travel
  // direction on screen: bearing-compensate every frame (this runs per
  // render, incl. rotation gestures). Label/HUD are siblings of the svg
  // inside the wrap and stay screen-aligned untouched.
  if (item._isCarMarker || item._isWalkingMarker) {
    const gt = ctx.groundPictogramTransform(item.popupData || {}, ctx.map3d().getBearing?.() || 0);
    if (gt) {
      const svgEl = (item._s3dIconSvgEl && item._s3dIconSvgEl.isConnected)
        ? item._s3dIconSvgEl
        : (item._s3dIconSvgEl = item.el.querySelector('.glider-wrap svg'));
      if (svgEl) {
        if (item._s3dSvgRot !== gt) { item._s3dSvgRot = gt; svgEl.style.transform = gt; }
      }
    }
  }
  s3dUpdateMarkerFx(item, px, py, pos);
}

function s3dUpdateDomMarkerPositions() {
  if (!ctx.map3dActive()) return;
  const replayMoving = ctx.replayActive() && (ctx.replayChaseActive() || ctx.replayFpvActive() || ctx.cinematicMode?.());
  const cameraMoving = !!$('map3d')?.classList.contains('ogn-3d-camera-moving');
  const z = Number(ctx.map3d()?.getZoom?.());
  if (!cameraMoving && !replayMoving && Number.isFinite(z) && z <= 8 && !s3dMarkerPosDirty) return;
  s3dMarkerPosDirty = false;
  if (ctx.map3dDomMarkers().size) {
    for (const item of ctx.map3dDomMarkers().values()) s3dUpdateDomMarkerPosition(item);
  }
  s3dUpdateMarkerGroundSpots();
}

// ---------------------------------------------------------------------------
// Ground spots: a small dot under each 3D marker, drawn as one dynamic
// THREE.Points cloud in the WebGL layer so it glides with the marker every
// frame. The native MapLibre circle (`ogn-3d-marker-ground`) remains only as
// the no-WebGL fallback: a GeoJSON source can only move by setData(), and a
// per-frame setData -> render -> sync loop is exactly what pinned the
// renderer once, so the smooth loop deliberately never touches it.
const S3D_GROUND_SPOT_PX = 7;
// The ground track is draped on the terrain by MapLibre itself; the dot keeps
// a small lift so it reads as a spot sitting on that line, not inside it.
const S3D_GROUND_SPOT_LIFT_M = 30;
const S3D_GROUND_SPOT_ELEV_MAX_AGE_MS = 1000;
const S3D_GROUND_SPOT_ELEV_MAX_MOVE_M = 300;

let s3dGroundSpotTex = null;

function s3dGroundSpotTexture(THREE) {
  if (s3dGroundSpotTex) return s3dGroundSpotTex;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const g = canvas.getContext('2d');
  g.beginPath();
  g.arc(16, 16, 13, 0, Math.PI * 2);
  g.fillStyle = '#fff';
  g.fill();
  s3dGroundSpotTex = new THREE.CanvasTexture(canvas);
  return s3dGroundSpotTex;
}

function s3dGroundSpotGeometry(THREE, cap) {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geom.setDrawRange(0, 0);
  return geom;
}

function ensureMarkerGroundSpots() {
  const layer = ctx.s3dArrowLayer();
  const THREE = ctx.s3dThree();
  if (!layer?.lines?.tracks || !THREE) return null;
  if (layer.markerGround) return layer.markerGround;
  const cap = 256;
  const mat = new THREE.PointsMaterial({
    size: S3D_GROUND_SPOT_PX * (ctx.map3d()?.getPixelRatio?.() || 1),
    sizeAttenuation: false,
    vertexColors: true,
    map: s3dGroundSpotTexture(THREE),
    transparent: false,
    opacity: 1.0,
    alphaTest: 0.1,
    depthWrite: false,
    // Depth-tested (user, Dec 31 2026): terrain occludes the spot like tracks
    // and models, instead of showing through ridges on the far side. The
    // earlier depthTest:false (Dec 22) avoided pop-in/out at 6 m lift; the
    // lift is now 30 m over a footprint-max sample (raised 12→20 Dec 31,
    // 20→30 Jan 1), and if ridge flicker shows up the fix is raising
    // S3D_GROUND_SPOT_LIFT_M further, not disabling the test.
    depthTest: true
  });
  const pts = new THREE.Points(s3dGroundSpotGeometry(THREE, cap), mat);
  pts.frustumCulled = false;
  // Under every marker model and track tube.
  pts.renderOrder = -4;
  pts.userData.capacity = cap;
  layer.lines.tracks.add(pts);
  layer.markerGround = pts;
  // The native circle fallback must stop drawing now.
  ctx.s3dMarkerGeometryDirty = true;
  s3dScheduleDeferredLabelSync();
  return pts;
}

function s3dUpdateMarkerGroundSpots() {
  const items = ctx.map3dDomMarkers();
  const pts = items.size ? ensureMarkerGroundSpots() : ctx.s3dArrowLayer()?.markerGround;
  if (!pts) return;
  const THREE = ctx.s3dThree();
  let need = 0;
  for (const item of items.values()) if (item.onScreen !== false) need++;
  if (need > pts.userData.capacity) {
    const cap = Math.max(need, pts.userData.capacity * 2);
    pts.geometry.dispose();
    pts.geometry = s3dGroundSpotGeometry(THREE, cap);
    pts.userData.capacity = cap;
  }
  const posAttr = pts.geometry.getAttribute('position');
  const colAttr = pts.geometry.getAttribute('color');
  const now = performance.now();
  let i = 0;
  for (const [key, item] of items.entries()) {
    if (item.onScreen === false || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
    // Ground spots belong under 3D model markers only (user directive Dec 30
    // 2026): stale-extrapolated, landed/stationary, car/walking, retrieve and
    // below-model-gate markers are SVG icons - the arrow layer gates them out
    // of the model loop and clears 's3d-model-visible' (js/s3d-map.js), the
    // same check wind-flow.js uses. No dot under them, at any zoom.
    if (!item.el?.classList?.contains('s3d-model-visible')) continue;
    const spot = s3dEffectiveMarkerPos(item);
    // Elevation is re-sampled at most once a second (or after a 300 m move):
    // the horizontal position glides every frame, the height does not need to.
    let ge = item._groundElev;
    const movedM = ge
      ? Math.hypot((spot.lat - ge.lat) * 111320, (spot.lon - ge.lon) * 111320 * Math.cos(spot.lat * Math.PI / 180))
      : Infinity;
    if (!ge || now - ge.atMs > S3D_GROUND_SPOT_ELEV_MAX_AGE_MS || movedM > S3D_GROUND_SPOT_ELEV_MAX_MOVE_M) {
      // Footprint max, same process as the track shadow and the airspace
      // volume bases: the rendered terrain mesh is coarser than the point
      // sample and overshoots on ridges, which made the dot dip under it and
      // flicker while panning. Sampled from the zoom-independent z12 cache
      // (fixed 90 m taps) like the shadow/tube centres — the live footprint
      // query follows DEM LOD, so the dot's height (and projected position)
      // shifted on every zoom change. Live query remains the fallback until
      // a z12 tile has loaded.
      let elev = null, resolved = 0, total = 0;
      if (typeof ctx.aglGroundElevation === 'function') {
        const dLat = 90 / 111320;
        const dLon = 90 / (111320 * Math.max(0.2, Math.cos(spot.lat * Math.PI / 180)));
        for (const [lng, lat] of [
          [spot.lon, spot.lat],
          [spot.lon + dLon, spot.lat], [spot.lon - dLon, spot.lat],
          [spot.lon, spot.lat + dLat], [spot.lon, spot.lat - dLat],
        ]) {
          total++;
          const e = ctx.aglGroundElevation(lng, lat);
          // 0 from the z12 cache is real sea-level ground (null = missing tile).
          if (Number.isFinite(e)) { resolved++; elev = elev == null ? e : Math.max(elev, e); }
        }
      }
      // Fall back to the footprint query when z12 samples are partial/missing
      // so the spot never under-reports the terrain height.
      if (resolved < total || elev == null) {
        const fb = ctx.s3dTerrainFootprintMaxM
          ? ctx.s3dTerrainFootprintMaxM(spot.lon, spot.lat)
          : ctx.s3dQueryTerrainElevation(spot.lon, spot.lat);
        if (Number.isFinite(fb) && fb !== 0) elev = elev == null ? fb : Math.max(elev, fb);
      }
      // A finite z12 sample is trusted even at 0 (sea level); the live query
      // uses 0 for "tile not loaded", so it never counts as known.
      const known = resolved > 0 && Number.isFinite(elev);
      const fallback = ge ? ge.value : (Number.isFinite(spot.alt) ? spot.alt : 0);
      ge = { lat: spot.lat, lon: spot.lon, atMs: now, value: known ? elev : fallback };
      item._groundElev = ge;
    }
    const elevation = ge.value + S3D_GROUND_SPOT_LIFT_M;
    const mc = window.maplibregl?.MercatorCoordinate?.fromLngLat([spot.lon, spot.lat], elevation);
    if (!mc) continue;
    posAttr.array[i * 3] = mc.x;
    posAttr.array[i * 3 + 1] = mc.y;
    posAttr.array[i * 3 + 2] = mc.z;
    let rgb = item._groundRgb;
    if (!rgb || item._groundRgbSrc !== item.s3dColor) {
      const c = new THREE.Color(ctx.s3dResolveColor(item.s3dColor, ctx.THEME.accent));
      rgb = item._groundRgb = [c.r, c.g, c.b];
      item._groundRgbSrc = item.s3dColor;
    }
    colAttr.array[i * 3] = rgb[0];
    colAttr.array[i * 3 + 1] = rgb[1];
    colAttr.array[i * 3 + 2] = rgb[2];
    // No track->ground-spot bridge: the track ends at the last real fix and
    // must not stretch to the gliding marker's ground spot (Dec 31 2026).
    i++;
  }
  pts.geometry.setDrawRange(0, i);
  posAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
}

function s3dMarkerColor(item) {
  // The inline marker colour (set by markerColorStyle on the glider-wrap) wins
  // when present: replay markers carry their assigned track-dot colour there.
  // Live markers inline the same type colour, so live models are unaffected;
  // the per-track colour stays reserved for halo rings and selected overrides.
  const inline = item?.el?.querySelector('.glider-wrap')?.style.getPropertyValue('--marker-color');
  const typeColor = item?.popupData ? ctx.typeStripeColor(item.popupData) : null;
  return ctx.s3dResolveColor(inline, ctx.s3dResolveColor(typeColor, ctx.THEME.accent));
}

function s3dMarkerPxForType(type) {
  if (type === ctx.S3D_STATION_TYPE()) return ctx.S3D_STATION_PX();
  if (type === 7 || type === 20) return ctx.S3D_PARAGLIDER_PX(); // Bircom are paragliders
  if (type === 1) return ctx.S3D_GLIDER_PX();
  if (type === 6) return ctx.S3D_HANG_GLIDER_PX();
  if (type === 3) return ctx.S3D_HELICOPTER_PX();
  if (type === 9) return ctx.S3D_JET_PX();
  if (type === 2 || type === 5 || type === 8) return ctx.S3D_POWERED_PX();
  if (type === 13) return ctx.S3D_DRONE_PX();
  return ctx.S3D_ARROW_PX();
}

// Maximum bank per type for the coordinated-turn attitude. The caps are
// visual as much as physical: at marker scale a fully edge-on wing is
// unreadable, so fast types stop short of the 90° the formula allows.
function s3dBankCapRad(type) {
  const deg = (d) => d * Math.PI / 180;
  if (type === 6 || type === 7 || type === 20) return deg(50); // paraglider/hang glider/Bircom
  if (type === 1) return deg(40);                               // sailplane
  if (type === 9) return deg(45);                               // jet
  if (type === 2 || type === 5 || type === 8) return deg(45);   // powered/tow/drop
  if (type === 3 || type === 13) return deg(35);                // helicopter/drone
  return deg(35);                                              // dart/default
}

function s3dRefreshMarkerStyle(item) {
  if (!item) return;
  const prevStyleColor = item.s3dColor, prevStyleType = item.s3dType;
  // popupData is the type source for live/replay markers. Markers without it
  // (the alert:last pin) keep the type their upsert passed via opts.s3dType.
  const type = item.popupData
    ? ctx.getResolvedType(item.popupData)
    : (Number(item.s3dType) > 0 ? item.s3dType : 0);
  const color = ctx.s3dResolveColor(s3dMarkerColor(item), ctx.THEME.accent);
  item.s3dType = type;
  item.s3dColor = color;
  item.s3dTemplateKey = s3dTemplateKey(type, color);
  if (item.s3dColor !== prevStyleColor || item.s3dType !== prevStyleType) ctx.s3dMarkerGeometryDirty = true;
  const markerPx = s3dMarkerPxForType(type);
  item.s3dMarkerPx = markerPx;
  item.el?.style?.setProperty('--marker-px', markerPx + 'px');
}

function s3dMarkerGeometry() {
  const features = [];
  if (!ctx.map3d() || !ctx.map3dActive()) return ctx.s3dFeatureCollection(features);
  // Ground shadow (ogn-3d-marker-ground) must be visible. Do NOT clear it when
  // clustered bulk is active. Clear only the separate extra dot, which is
  // ogn-3d-bulk-points on S3D_BULK, not this ctx.S3D_MARKERS() ground shadow.
  if (!ctx.map3dDomMarkers().size) return ctx.s3dFeatureCollection(features);
  // The WebGL layer draws the ground spots itself (gliding every frame) once
  // it exists; the native circles are only the no-WebGL fallback.
  if (ctx.s3dArrowLayer()?.markerGround) return ctx.s3dFeatureCollection(features);
  // Only a small ground shadow is native MapLibre geometry. The aircraft model
  // itself is drawn in the three.js custom layer at its true 3D altitude.
  for (const [key, item] of ctx.map3dDomMarkers().entries()) {
    if (!Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
    if (item.onScreen === false) continue;
    // Same rule as the WebGL spot loop: only markers drawing a 3D model get
    // a ground dot - never the SVG-icon states (stale/landed/below gate).
    if (!item.el?.classList?.contains('s3d-model-visible')) continue;
    // Ground spot must sit under the drawn model, including dead reckoning.
    const spot = s3dEffectiveMarkerPos(item);
    const ground = s3dQueryTerrainElevation(spot.lon, spot.lat) ?? 0;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [spot.lon, spot.lat, ground] },
      properties: {
        id: key,
        color: ctx.s3dResolveColor(s3dMarkerColor(item), ctx.THEME.accent),
        label: item.el?.querySelector('.glider-label')?.textContent || '',
        role: 'ground'
      }
    });
  }
  return ctx.s3dFeatureCollection(features);
}

function s3dSyncMarkerGeometry() {
  if (!ctx.map3dReady() || !ctx.map3dActive()) return;
  const source = ctx.map3d().getSource(ctx.S3D_MARKERS());
  if (!source) return;
  // Clean + already synced: glide-only coordinate drift (smooth loop) does
  // not rebuild the ground-shadow source — shadows refresh on the next
  // dirty sync (poll upserts change labels/colours or snap positions).
  if (!ctx.s3dMarkerGeometryDirty && ctx.s3dMarkerGeoJsonSig) return;
  // Ground shadow (ogn-3d-marker-ground) must be visible. Only clear it when
  // there are no full markers; never clear it because clustered bulk is active.
  if (!ctx.map3dDomMarkers().size) {
    if (ctx.s3dMarkerGeoJsonSig !== 'empty') {
      ctx.s3dMarkerGeoJsonSig = 'empty';
      source.setData(ctx.S3D_EMPTY_FC());
    }
    ctx.s3dMarkerGeometryDirty = false;
    return;
  }
  const data = s3dMarkerGeometry();
  const sig = JSON.stringify(data.features.map(f => [f.geometry.type, f.geometry.coordinates, f.properties]));
  if (sig === ctx.s3dMarkerGeoJsonSig) { ctx.s3dMarkerGeometryDirty = false; return; }
  ctx.s3dMarkerGeoJsonSig = sig;
  source.setData(data);
  ctx.s3dMarkerGeometryDirty = false;
}

// Coalesce repaint requests: a live poll upserts hundreds of markers and each
// upsert used to call triggerRepaint(). MapLibre merges them, but only one call
// per frame is needed.
let s3dRepaintQueued = false;
function s3dRequestRepaint() {
  if (s3dRepaintQueued) return;
  s3dRepaintQueued = true;
  requestAnimationFrame(() => {
    s3dRepaintQueued = false;
    try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
  });
}

function s3dUpsertDomMarker(key, lat, lon, alt, iconHtml, popupData, opts = {}) {
  if (!ctx.map3d() || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  let item = ctx.map3dDomMarkers().get(key);
  if (!item) {
    const el = document.createElement('div');
    el.className = `ogn-3d-dom-marker${opts.focused ? ' focused' : ''}${opts.selected ? ' selected' : ''}${opts.multiGroup ? ' multi-group' : ''}${opts.offlineLastKnown ? ' offline-last-known' : ''}`;
    el.dataset.s3dKey = key;
    el.innerHTML = iconHtml;
    el.insertAdjacentHTML('beforeend', '<div class="s3d-alt-line"></div>');
    // Positioned directly from MapLibre's 3D projection each render. Using a
    // normal MapLibre Marker would clamp the icon to the terrain surface, not
    // to the aircraft's MSL altitude in the pitched 3D view. The element must
    // live inside MapLibre's canvas container: its gesture manager ignores
    // touches whose target is outside that container, which made two-finger
    // zoom fail when fingers landed on the dense marker layer.
    (ctx.map3d().getCanvasContainer?.() || $('ctx.map3d()') || ctx.map3d().getContainer()).appendChild(el);
    el.addEventListener('click', ev => {
      // A synthetic touchend pick already handled this tap on touch (the map
      // container synthesizes picks for jitter-proof taps, then the browser's
      // compatibility click lands on the marker). Consume it once instead of
      // double-handling select/popup/measure.
      if (el._s3dSyntheticPickAt && performance.now() - el._s3dSyntheticPickAt <= 700) {
        el._s3dSyntheticPickAt = 0;
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      // 3D marker owns the tap: don't let it fall through to the map/ground
      // handler (ogn-3d-marker-ground), which would open popup on the ground spot.
      ev.preventDefault();
      ev.stopPropagation();
      const currentLat = item && Number.isFinite(item.lat) ? item.lat : lat;
      const currentLon = item && Number.isFinite(item.lon) ? item.lon : lon;
      const isReplayMarker = typeof key === 'string' &&
        (key.startsWith('rpts:') || key.startsWith('rfocus:'));
      if (typeof ctx.replayActive() !== 'undefined' && ctx.replayActive() && isReplayMarker) {
        // Tapping another aircraft in replay changes the replay focus; it must
        // never open a live popup on top of the replay HUD.
        if (key.startsWith('rpts:')) {
          const addr = item?.popupData?.address || key.slice(5);
          // Shared replay tap policy (comp: add-track-if-missing + soft focus).
          ctx.replayMarkerTap?.(addr);
        }
        return;
      }
      if (measureMode) {
        addMeasurePoint(currentLat, currentLon);
        return;
      }
      if (item?.onClick) item.onClick();
      if (item?._suppressNextPopup) { delete item._suppressNextPopup; return; }
      const currentPopup = item?.popupData || popupData;
      if (currentPopup) {
        const popupAddress = ctx.canonicalAddress(currentPopup.address);
        if (popupAddress && !ctx.selectedTracks().has(popupAddress)) {
          ctx.toggleSelection(popupAddress, false);
        }
        ctx.s3dOpenPopupForKey(key, currentPopup);
      }
    });
    item = {
      el, key, lat, lon, alt, html: iconHtml || '', _iconSig: opts.iconSig || '',
      popupData, onClick: opts.onClick, s3dType: opts.s3dType ?? null, s3dShowName: false, _isCarMarker: !!opts.isCarMarker, _isWalkingMarker: !!opts.isWalkingMarker,
      _offlineLastKnown: !!opts.offlineLastKnown,
      replaySig: opts.replaySig || '', _carSpiderOffset: opts.carSpiderOffset || null,
      haloed: !!(opts.selected || opts.focused), _haloScale: 1
    };

    el.classList.toggle('s3d-car-marker', !!opts.isCarMarker);
    el.classList.toggle('s3d-walking-marker', !!opts.isWalkingMarker);
    el.classList.toggle('offline-last-known', !!opts.offlineLastKnown);
    item.el.querySelector('.glider-wrap')?.classList.toggle('offline-last-known', !!opts.offlineLastKnown);
    ctx.map3dDomMarkers().set(key, item);
    ctx.s3dMarkerGeometryDirty = true;
    ctx.s3dTriggerJustSelectedFx(item);
  } else {
    item.key = key;
    item.popupData = popupData;
    if (opts.s3dType != null) item.s3dType = opts.s3dType;
    if (opts.replaySig != null) item.replaySig = opts.replaySig;
    // The callback captures the address/payload from the upsert that created the
    // marker. Refresh it on every update so a reused key cannot act on stale data.
    item.onClick = opts.onClick;
    if (opts.isCarMarker != null) {
      item._isCarMarker = !!opts.isCarMarker;
      item.el?.classList.toggle('s3d-car-marker', !!opts.isCarMarker);
    }
    if (opts.isWalkingMarker != null) {
      item._isWalkingMarker = !!opts.isWalkingMarker;
      item.el?.classList.toggle('s3d-walking-marker', !!opts.isWalkingMarker);
    }
    if ('carSpiderOffset' in opts) item._carSpiderOffset = opts.carSpiderOffset || null;
    if (opts.iconSig != null) {
      // Live sync passes a signature so we can skip markerIcon() and innerHTML
      // entirely when only position/popup data changed.
      if (item._iconSig !== opts.iconSig) {
        item._iconSig = opts.iconSig;
        item.html = iconHtml || '';
        if (item.html) item.el.innerHTML = item.html;
        ctx.ensureS3dMarkerFx(item);
        ctx.s3dMarkerGeometryDirty = true; // label/colour may have changed

      }
    } else if (iconHtml && item.html !== iconHtml) {
      item.html = iconHtml;
      item.el.innerHTML = iconHtml;
      ctx.ensureS3dMarkerFx(item);
      ctx.s3dMarkerGeometryDirty = true;
    }
    if (opts.focused != null) item.el.classList.toggle('focused', !!opts.focused);
    if (opts.selected != null) item.el.classList.toggle('selected', !!opts.selected);
    if (opts.multiGroup != null) {
      item.el.classList.toggle('multi-group', !!opts.multiGroup);
      item.el.querySelector('.glider-wrap')?.classList.toggle('multi-group', !!opts.multiGroup);
    }
    if (opts.offlineLastKnown != null) {
      item._offlineLastKnown = !!opts.offlineLastKnown;
      item.el.classList.toggle('offline-last-known', !!opts.offlineLastKnown);
      item.el.querySelector('.glider-wrap')?.classList.toggle('offline-last-known', !!opts.offlineLastKnown);
    }
    item.haloed = item.el.classList.contains('selected') || item.el.classList.contains('focused');
    ctx.s3dTriggerJustSelectedFx(item);
  }
  const isLive = typeof key === 'string' && key.startsWith('live:');
  const isReplay = typeof key === 'string' && (key.startsWith('rpts:') || key.startsWith('rfocus:'));
  let targetLat = lat, targetLon = lon, targetAlt = alt;
  let posChanged = item.lat !== targetLat || item.lon !== targetLon || item.alt !== targetAlt;
  if (isLive && !ctx.replayActive() && Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
    let dLon = targetLon - item.lon;
    if (dLon > 180) dLon -= 360; if (dLon < -180) dLon += 360;
    const dist = Math.hypot(targetLat - item.lat, dLon * Math.cos(item.lat * Math.PI / 180));
    // Smooth small/normal moves; snap teleports/bad jumps.
    if (Number.isFinite(dist) && dist > 0.00001 && dist <= 0.05) {
      item._s3dTargetLat = targetLat;
      item._s3dTargetLon = item.lon + dLon;
      item._s3dTargetAlt = targetAlt;
      item._s3dSmoothStart = item._s3dSmoothStart || performance.now();
      ctx.s3dSeedLiveExtrapolation(item, targetLat, targetLon, targetAlt);
      posChanged = false; // will be animated
      ctx.ensureMarkerSmoothRaf();
    } else {
      item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
      item.lat = targetLat; item.lon = targetLon; item.alt = targetAlt;
      ctx.s3dMarkerGeometryDirty = true; // snapped position: shadow must jump too
      ctx.s3dSeedLiveExtrapolation(item, targetLat, targetLon, targetAlt, true);
      item.el.classList.remove('s3d-extrapolated');
      posChanged = item.s3dProjFrame !== -1;
    }
  } else {
    item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
    item.lat = targetLat; item.lon = targetLon; item.alt = targetAlt;
    ctx.s3dMarkerGeometryDirty = true;
    item._liveExtrap = null;
    item.el.classList.remove('s3d-extrapolated');
  }
  if (posChanged) {
    item.s3dProjFrame = -1;
    item.s3dProjX = undefined;
    item.s3dProjY = undefined;
  }
  s3dRefreshMarkerStyle(item);
  ctx.ensureS3dMarkerFx(item);
  s3dUpdateMarkerStateClasses(item);
  s3dUpdateDomMarkerPosition(item);
  // Live ticks usually produce identical popup HTML; ctx.refresh3DPopup() skips
  // the DOM rebuild when the signature is unchanged.
  ctx.refresh3DPopup(key, popupData);
  // Always request a frame: icon/selection changes (not just position changes)
  // must re-run the custom layer so a previously culled/hidden DOM marker is
  // shown immediately. Without this, selecting an aircraft in 3D left only the
  // halo until the next camera/zoom move forced a render.
  if (ctx.map3dActive() && !ctx.map3dPaused()) {
    s3dRequestRepaint();
  }
  // Data churn must survive the low-zoom stationary-camera throttle in
  // s3dUpdateDomMarkerPositions: mark positions dirty so one scheduled pass
  // per poll batch refreshes DOM positions, the ground-spot cloud and the
  // model gating. Without it, markers arriving at zoom <= 8 with a still
  // camera never got spots or positions (probe: drawRange 12 vs 90
  // model-visible at z7). The rAF guard coalesces a poll's hundreds of
  // upserts into a single pass; idle (no poll, no camera move) stays free.
  s3dMarkPositionsDirty();
  s3dScheduleMarkerMotion();
}

function s3dClearDomMarkers(prefix = '') {
  ctx.s3dMarkerGeometryDirty = true;
  let removed = false;
  for (const [key, item] of [...ctx.map3dDomMarkers().entries()]) {
    if (!prefix || key.startsWith(prefix)) {
      item.el.remove();
      ctx.map3dDomMarkers().delete(key);
      removed = true;
    }
  }
  if (removed) {
    // Empty the spot cloud for the cleared family even at low zoom with a
    // still camera (same throttle as the upsert path).
    s3dMarkPositionsDirty();
    s3dScheduleMarkerMotion();
  }
}

// Remove a single 3D DOM marker without touching the rest of its family.
function s3dRemoveDomMarker(key) {
  const item = ctx.map3dDomMarkers().get(key);
  if (!item) return;
  item.el.remove();
  ctx.map3dDomMarkers().delete(key);
  ctx.s3dMarkerGeometryDirty = true;
  // Removed marker's spot must leave the cloud even at low zoom with a still
  // camera (same throttle as the upsert path above).
  s3dMarkPositionsDirty();
  s3dScheduleMarkerMotion();
}

let s3dInspectAddr = '';
let s3dInspectAt = 0;

// When the user zooms in on a selected/followed glider, the pitched 3D camera
// targets the ground and a high-altitude aircraft can drift off the top of the
// viewport. Re-frame top-down on the aircraft so the detailed model stays in
// view while it is being inspected.
function s3dInspectFocusedGlider() {
  if (!ctx.map3dActive() || !ctx.map3dReady() || ctx.map3dPaused() || ctx.replayActive()) return;
  const zoom = Number(ctx.map3d().getZoom?.());
  if (!Number.isFinite(zoom) || zoom < 15) {
    s3dInspectAddr = '';
    return;
  }
  if (ctx.followChaseActive() || ctx.followFpvActive()) return;
  const addr = ctx.followedAddress()
    ? ctx.canonicalAddress(ctx.followedAddress())
    : (ctx.activeTrackAddress() && ctx.selectedTracks().has(ctx.activeTrackAddress())
      ? ctx.activeTrackAddress()
      : (ctx.selectedTracks().size === 1 ? [...ctx.selectedTracks().keys()][0] : ''));
  if (!addr) return;
  const item = ctx.map3dDomMarkers().get(`live:${addr}`);
  if (!item || !Number.isFinite(item.lat) || !Number.isFinite(item.lon)) return;
  // Only reframe when the user is following this aircraft or the aircraft's
  // ground position is already near the middle of the current view. Zooming
  // somewhere else must not snap the camera back to a distant selection.
  const groundPt = ctx.map3d().project?.([item.lon, item.lat]);
  const view = s3dViewportSize();
  const nearCenter = !!(groundPt && view.width && view.height &&
    Math.abs(groundPt.x - view.width / 2) < view.width * 0.35 &&
    Math.abs(groundPt.y - view.height / 2) < view.height * 0.35);
  if (!nearCenter && ctx.canonicalAddress(ctx.followedAddress() || '') !== addr) return;
  const onScreen = item.onScreen !== false;
  // Never override the user's camera while the focused marker is already
  // visible. Re-framing here was resetting the zoom and viewing angle during
  // manual inspection, which made the model look distorted.
  if (onScreen) {
    s3dInspectAddr = addr;
    return;
  }
  const now = Date.now();
  if (s3dInspectAddr === addr && now - s3dInspectAt < 2500) return;
  s3dInspectAddr = addr;
  s3dInspectAt = now;
  // A high-altitude glider can sit above the ground-based camera at this zoom.
  // The chase camera puts the eye above/behind the aircraft and keeps it in
  // frame, which is the reliable way to inspect the detailed model.
  if (!onScreen) {
    try {
      if (ctx.canonicalAddress(ctx.followedAddress() || '') !== addr) {
        ctx.toggleFollow(addr, { noFocus: true });
      }
      ctx.setFollowChase(true);
    } catch (_) {}
    return;
  }
  try {
    // Stop follow from re-framing while the inspect view settles.
    ctx.followCenteringPaused = true;
    setTimeout(() => { ctx.followCenteringPaused = false; }, 1600);
    const alt = Number.isFinite(item.alt) ? Number(item.alt) : 0;
    const bearing = Number(ctx.map3d().getBearing?.()) || 0;
    const distM = 160;
    const eyeAlt = alt + 130;
    const behind = ctx.stationRangePointKm(item.lat, item.lon, (bearing + 180) % 360, distM / 1000);
    let applied = false;
    if (behind && Number.isFinite(behind[0]) && Number.isFinite(behind[1]) &&
        typeof ctx.map3d().calculateCameraOptionsFromCameraLngLatAltRotation === 'function') {
      // Put the camera above/behind the aircraft so a high-altitude glider is
      // actually inside the viewport instead of above the ground-based camera.
      const pitch = Math.atan2(eyeAlt - alt, distM) * 180 / Math.PI;
      const cam = ctx.map3d().calculateCameraOptionsFromCameraLngLatAltRotation(
        [behind[1], behind[0]], eyeAlt, bearing, pitch, 0);
      if (cam && cam.center && Number.isFinite(cam.zoom)) {
        const opts = {
          center: cam.center, zoom: cam.zoom,
          pitch: cam.pitch, bearing: cam.bearing
        };
        if (Number.isFinite(cam.elevation)) opts.elevation = cam.elevation;
        ctx.arm3DCameraStop(cam.center.lng ?? cam.center[0], cam.center.lat ?? cam.center[1], cam.zoom);
        ctx.map3d().jumpTo(opts);
        applied = true;
      }
    }
    if (!applied) {
      const center = ctx.s3dCameraCenterForPoint(item.lon, item.lat, item.alt) ||
        { lat: item.lat, lng: item.lon };
      ctx.arm3DCameraStop(center.lng, center.lat, zoom);
      ctx.map3d().jumpTo({
        center: [center.lng, center.lat],
        zoom,
        pitch: ctx.map3d().getPitch(),
        bearing: ctx.map3d().getBearing()
      });
    }
  } catch (_) {}
  setTimeout(() => {
    if (!ctx.map3dActive() || ctx.map3dPaused()) return;
    s3dUpdateDomMarkerPositions();
    s3dRequestRepaint();
  }, 140);
}

function isFollowedLiveMarker(item) {
  if (!item || ctx.replayActive() || !ctx.followedAddress()) return false;
  return item.key === `live:${ctx.canonicalAddress(ctx.followedAddress())}`;
}

// The followed live aircraft is drawn from ctx.liveFollowSmooth() (dead reckoning),
// not from the raw packet fields on the DOM marker item. Every layer that
// positions it - the WebGL model, the CSS halo, the name label and the HUD -
// must read this same position. When the DOM overlay used `item.lat/lon`
// instead, it was dragged to the packet position and yanked back to the
// dead-reckoned one on the next render, which read as the halo/name/HUD
// jumping ahead and snapping back.
function s3dEffectiveMarkerPos(item) {
  // Per-item scratch: this runs twice per marker per frame in the 3D render
  // loop; a fresh object each call was pure young-gen garbage. Every caller
  // reads the result immediately, so reusing the item's own slot is safe.
  const out = item._effPos || (item._effPos = { lat: 0, lon: 0, alt: null });
  if (!isFollowedLiveMarker(item)) {
    out.lat = item?.lat; out.lon = item?.lon; out.alt = item?.alt;
    return out;
  }
  const s = ctx.liveFollowSmooth();
  if (!s || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) {
    out.lat = item.lat; out.lon = item.lon; out.alt = item.alt;
    return out;
  }
  out.lat = s.lat; out.lon = s.lon; out.alt = s.alt != null ? s.alt : item.alt;
  return out;
}

// The WebGL renderer lifts markers above terrain by a zoom-scaled clearance so
// the model never clips into hillsides. The DOM fallback must use the identical
// clearance or the halo/label/HUD lands a few pixels below the aircraft and
// snaps up whenever the render re-positions it.
function s3dMarkerClearanceForItem(item) {
  const zoom = Number(ctx.map3d()?.getZoom?.()) || 14;
  const speed = Number(item?.popupData?.speed);
  const stationary =
    (Number.isFinite(speed) && speed < 5) ||
    !!item?.el?.classList?.contains('landed');
  const target = stationary ? ctx.S3D_MARKER_CLEARANCE_M()
    : (zoom >= 15 ? Math.min(180, 30 + (zoom - 15) * 30) : ctx.S3D_MARKER_CLEARANCE_M());
  if (!item) return target;
  // Ease the terrain lift: a speed hovering around the landed threshold used
  // to switch clearance by up to ~150 m in one frame. Both the WebGL render
  // and the DOM projection call this each frame, so share one value per 16 ms
  // bucket to keep their altitudes identical.
  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const bucket = Math.floor(now / 16);
  if (item._clearanceBucket === bucket && Number.isFinite(item._clearanceValue)) return item._clearanceValue;
  const dt = Number.isFinite(item._clearanceAt) ? Math.max(0, now - item._clearanceAt) : 0;
  const prev = Number.isFinite(item._clearanceValue) ? item._clearanceValue : target;
  item._clearanceValue = prev + (target - prev) * (1 - Math.exp(-dt / 500));
  item._clearanceAt = now;
  item._clearanceBucket = bucket;
  return item._clearanceValue;
}

// The custom 3D layer already projects every marker for its WebGL transform.
// Store that screen point so the DOM marker pass can reuse it instead of
// recomputing s3dRenderAltitude() and matrix projection a second time per frame.
function s3dSetCachedScreenProjection(item, pt, matrix, frame) {
  if (!item || !pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
  item.s3dProjX = pt.x;
  item.s3dProjY = pt.y;
  item.s3dProjFrame = frame;
  item.s3dProjMatrix = matrix;
}

// Scale the CSS halo from the same 3D projection used by the WebGL marker. A
// second east/north sample measures how many screen pixels the marker's nominal
// 30px world span covers at this position, pitch and altitude. Only haloed
// markers pay for the extra projections, and the result is quantised so a
// stable camera does not keep rewriting styles.
function s3dUpdateHaloScale(item, centerPt, elevation, matrix, mx, my, mz, metersPerPixel, unit, markerPx) {
  if (!item || !centerPt || !matrix || !Number.isFinite(mx) || !Number.isFinite(my) ||
      !Number.isFinite(elevation) || !Number.isFinite(metersPerPixel) ||
      !Number.isFinite(unit) || !Number.isFinite(markerPx) || markerPx <= 0) return;
  // Static camera + static marker: projected center and size are unchanged,
  // so the cached halo size still holds — skip the projection work.
  if (item._haloCenterX === centerPt.x && item._haloCenterY === centerPt.y && item._haloMarkerPx === markerPx) return;
  item._haloCenterX = centerPt.x; item._haloCenterY = centerPt.y; item._haloMarkerPx = markerPx;
  const span = unit * metersPerPixel * markerPx;
  if (!Number.isFinite(span) || span <= 0) return;
  const mzUse = Number.isFinite(mz) ? mz : elevation * unit;
  const eastPt = s3dProjectMercatorWithMatrix(mx + span, my, mzUse, matrix);
  const northPt = s3dProjectMercatorWithMatrix(mx, my - span, mzUse, matrix);
  // Vertical span too: with a pitched camera the model's up-axis projects
  // larger than a ground-parallel span, and ignoring it made the halo smaller
  // than the model at close zoom.
  const upPt = s3dProjectMercatorWithMatrix(mx, my, mzUse + span, matrix);
  if (!eastPt || !northPt || !upPt) return;
  const eastPx = Math.hypot(eastPt.x - centerPt.x, eastPt.y - centerPt.y);
  const northPx = Math.hypot(northPt.x - centerPt.x, northPt.y - centerPt.y);
  const upPx = Math.hypot(upPt.x - centerPt.x, upPt.y - centerPt.y);
  const apparentPx = Math.max(eastPx, northPx, upPx);
  if (!Number.isFinite(apparentPx) || apparentPx <= 0) return;
  const scale = Math.max(1, Math.min(4, Math.round((apparentPx / markerPx) * 20) / 20));
  // The halo ring must hug the model at every zoom: size it from the model's
  // projected on-screen extent (which grows with the zoom-growth of the
  // selected model), not from the fixed base marker size.
  const haloPx = Math.round(apparentPx * 1.45);
  if (item._haloScale === scale && item._haloPx === haloPx) return;
  item._haloScale = scale;
  item._haloPx = haloPx;
  item.el?.style?.setProperty('--halo-scale', String(scale));
  item.el?.style?.setProperty('--halo-px', `${haloPx}px`);
  item.el?.style?.setProperty('--halo-margin', `${(-haloPx / 2).toFixed(1)}px`);
}

export function initS3dMarkers(c) { ctx = c; }

function replayMarkerType(address, baseAc, replayType, igcTrack) {
  if (igcTrack) return igcTrack.aircraftType || 0;
  const fromReplay = Number(replayType);
  if (Number.isFinite(fromReplay) && fromReplay > 0) return fromReplay;
  const live = ctx.getResolvedType(baseAc || {});
  if (live) return live;
  const hex = ctx.aircraftHexId(address) || String(address || '').toLowerCase();
  const cachedType = Number(ctx.ddbCache().get(hex)?.ddbAircraftType);
  return Number.isFinite(cachedType) && cachedType > 0 ? cachedType : 0;
}

function sync3DReplayPoints() {
  s3dMarkerPosDirty = true;
  if (ctx.map3dPaused() || !ctx.map3d() || !ctx.map3dActive() || !ctx.replayActive()) return;
  const seen = new Set();
  let changed = false;
  for (const p of ctx.replayPoints() || []) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    if (ctx.replayFollowAddress() && ctx.replayDeviceKey(p.id) === ctx.replayDeviceKey(ctx.replayFollowAddress())) continue;
    const key = `rpts:${p.id}`;
    seen.add(key);
    const addr = String(p.id).toLowerCase();
    const selAddr = ctx.findAircraftByAddress(addr)?.address || ctx.canonicalAddress(addr);
    const baseAc = ctx.findAircraftByAddress(addr);
    const igcTrack = (ctx.replaySource() === 'igc') ? ctx.igcTracks().get(p.id) : null;
    const selectedColor = igcTrack ? igcTrack.color : (ctx.aircraftColorOverride(selAddr) || ctx.selectedTracks().get(selAddr)?.color || ctx.replayColorFor(addr));
    // Selection is manual in replay: only aircraft the user actually selected
    // get the halo, always-on label and full model. Others use the normal
    // unselected treatment.
    const selected = ctx.selectedTracks().has(selAddr);
    const course = Number.isFinite(p.course) ? p.course : (baseAc?.course ?? null);
    const iconSig = `${p.id}|${p.label ?? ''}|${selectedColor}`;
    // Identity/appearance only: lat/lon/alt/ts/course are mutated in place
    // every frame by updateReplayFieldMarkers() and moved by
    // sync3DReplayFieldPositions(), so including them here made every marker
    // re-upsert (popup rebuild + label re-schedule) on every single frame.
    const replaySig = [
      p.id, p.label ?? '',
      selectedColor, selected ? '1' : '0',
      baseAc?.type ?? '', p.type ?? '', baseAc?.snr ?? '', baseAc?.receiver ?? '',
      igcTrack ? `igc${igcTrack.aircraftType}` : ''
    ].join('|');
    const existing = ctx.map3dDomMarkers().get(key);
    if (existing && existing.replaySig === replaySig) continue;
    changed = true;
    const name = ctx.esc(p.label);
    const initialHud = selected
      ? ctx.replayFocusMetricsText({ speed: p.speed, climb: p.climb, alt: p.alt, noFix: !!p.noFix, status: p.replayStatus })
      : '';
    const hudHtml = ctx.focusHudHtml(initialHud);
    const iconHtml = selectedColor
      ? `<div class="glider-wrap" style="${ctx.markerColorStyle(selectedColor)}"><div class="glider-label" title="${name}"><span class="label-name">${name}</span></div>${hudHtml}</div>`
      : `<div class="glider-wrap" style="${ctx.markerColorStyle(ctx.THEME.yellow)}"><div class="glider-label" title="${name}"><span class="label-name">${name}</span></div>${hudHtml}</div>`;
    const popupObj = {
      lat: p.lat,
      lon: p.lon,
      id: p.id,
      liveLabel: p.label,
      address: addr,
      altitude: p.alt ?? null,
      speed: Number.isFinite(p.speed) ? p.speed * 3.6 : null,
      course,
      climb: p.climb ?? null,
      snr: baseAc?.snr ?? null,
      weather: baseAc?.weather ?? null,
      type: replayMarkerType(addr, baseAc, p.type, igcTrack),
      receiver: baseAc?.receiver ?? '',
      aprsPacket: baseAc?.aprsPacket || '',
      aprsReceivedAt: p.ts || '',
      receivedAtMs: (Number(p.ts) || 0) * 1000,
      selected
    };
    s3dUpsertDomMarker(key, p.lat, p.lon, p.alt, iconHtml, popupObj, {
      iconSig,
      replaySig,
      selected,
      onClick: () => {
        // Tap toggles manual selection (halo + track), even in IGC replay.
        ctx.toggleSelection(igcTrack ? (igcTrack.id || addr) : addr, false);
        sync3DReplayPoints();
      }
    });
    // Replay markers carry their own class so the always-on label rule can
    // target them without touching the shared show-name/collision logic.
    const rpItem = ctx.map3dDomMarkers().get(key);
    if (rpItem) { rpItem.el.classList.add('s3d-replay-point'); rpItem._replayId = p.id; }
  }
  for (const [key, item] of [...ctx.map3dDomMarkers().entries()]) {
    if (key.startsWith('rpts:') && !seen.has(key)) {
      item.el.remove();
      ctx.map3dDomMarkers().delete(key);
      ctx.s3dMarkerGeometryDirty = true;
      changed = true;
    }
  }
  if (changed) ctx.s3dScheduleLabelUpdate();
}

// Per-frame pose update for the non-focused replay fleet. sync3DReplayPoints()
// still owns creation/labels/colours on slice loads; this path only moves
// existing markers, so it skips markerIcon(), innerHTML and popup rebuilds.
function sync3DReplayFieldPositions(entries) {
  s3dMarkerPosDirty = true;
  if (ctx.map3dPaused() || !ctx.map3dActive() || !ctx.replayActive() || !Array.isArray(entries)) return;
  let changed = false;
  for (const e of entries) {
    if (!e || !Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    const item = ctx.map3dDomMarkers().get(`rpts:${e.id}`);
    if (!item) continue;
    const alt = Number.isFinite(e.alt) ? e.alt : null;
    const hudText = typeof e.hudText === 'string' ? e.hudText : null;
    const hudChanged = hudText != null && item._replayHudText !== hudText;
    if (item.lat === e.lat && item.lon === e.lon && item.alt === alt && !hudChanged) continue;
    item.lat = e.lat;
    item.lon = e.lon;
    item.alt = alt;
    // Force the projection cache to re-project this marker on the next frame.
    item.s3dProjFrame = -1;
    if (hudChanged) {
      item._replayHudText = hudText;
      const hudLine = item.el?.querySelector?.('.hud-line');
      if (hudLine && hudLine.textContent !== hudText) hudLine.textContent = hudText || '—';
    }
    if (item.popupData) {
      const p = item.popupData;
      p.lat = e.lat;
      p.lon = e.lon;
      p.altitude = alt;
      if (Number.isFinite(e.course)) p.course = e.course;
      if (Number.isFinite(e.speed)) p.speed = e.speed * 3.6;
      if (Number.isFinite(e.climb)) p.climb = e.climb;
      if (Number.isFinite(e.ts)) p.receivedAtMs = e.ts * 1000;
    }
    changed = true;
  }
  if (changed) {
    s3dRequestRepaint();
  }
}

function sync3DReplayFocus(pos) {
  s3dMarkerPosDirty = true;
  if (ctx.map3dPaused() || !ctx.map3d() || !ctx.map3dActive()) return;
  const key = 'rfocus:active';
  if (!pos || !ctx.replayActive() || !ctx.replayFollowAddress()) {
    const existing = ctx.map3dDomMarkers().get(key);
    if (existing) { existing.el.remove(); ctx.map3dDomMarkers().delete(key); ctx.s3dMarkerGeometryDirty = true; }
    return;
  }
  const label = ctx.esc(ctx.replayFocusLabel());
  const baseAc = ctx.findAircraftByAddress(ctx.replayFollowAddress());
  const igcTrack = (ctx.replaySource() === 'igc') ? ctx.igcTracks().get(ctx.replayFollowAddress()) : null;
  const replayEntry = (ctx.replayPoints() || []).find(p => p.id === ctx.replayFollowAddress());
  const addr = ctx.replayFollowAddress().toLowerCase();
  const selAddr = ctx.canonicalAddress(addr);
  const selected = ctx.selectedTracks().has(selAddr);
  const course = Number.isFinite(pos.course) ? pos.course : (baseAc?.course ?? null);
  const metricsText = ctx.replayFocusMetricsText(pos);
  const replayColor = igcTrack ? igcTrack.color : (ctx.aircraftColorOverride(selAddr) || ctx.selectedTracks().get(selAddr)?.color || ctx.replayColorFor(ctx.replayFollowAddress()));
  // metricsText changes every tick (speed/alt/climb) — keep it OUT of iconSig so
  // s3dUpsertDomMarker doesn't reset innerHTML on every frame. It is updated
  // via DOM text content below instead.
  const iconSig = `${label}|${replayColor}|${selected ? '1' : '0'}|${pos.noFix ? '1' : '0'}`;
  const iconHtml = `<div class="glider-wrap focused" style="${ctx.markerColorStyle(replayColor)}"><div class="glider-label" title="${label}"><span class="label-name">${label}</span></div>${ctx.focusHudHtml(metricsText)}</div>`;
  const popupObj = {
    ...(baseAc || {}),
    lat: pos.lat,
    lon: pos.lon,
    id: ctx.replayFollowAddress(),
    liveLabel: baseAc?.liveLabel || ctx.replayFocusLabel(),
    address: addr,
    altitude: pos.alt ?? baseAc?.altitude ?? null,
    speed: pos.speed != null ? pos.speed * 3.6 : (baseAc?.speed ?? null),
    climb: pos.climb != null ? Number(pos.climb.toFixed(1)) : (baseAc?.climb ?? null),
    course,
    snr: baseAc?.snr ?? null,
    receiver: baseAc?.receiver ?? '',
    type: replayMarkerType(addr, baseAc, replayEntry?.type, igcTrack),
    selected,
    receivedAtMs: (Number(pos.ts) || Math.floor(ctx.replayTsMs() / 1000)) * 1000
  };
  s3dUpsertDomMarker(key, pos.lat, pos.lon, pos.alt, iconHtml, popupObj, {
    focused: true,
    selected,
    iconSig,
    onClick: () => {
      if (igcTrack) {
        ctx.focusReplayAircraft(igcTrack.id || addr, { pan: true });
      } else {
        if (!ctx.selectedTracks().has(addr)) ctx.toggleSelection(addr, false);
      }
    }
  });
  const item = ctx.map3dDomMarkers().get(key);
  if (item) {
    item.el.classList.toggle('no-replay-fix', !!pos.noFix);
    item.el.classList.toggle('replay-interpolated', !!pos.interpolated);
    // Read by the marker-scale pass: a gap point carries the last known speed
    // (often 0) and must not be mistaken for a landed aircraft.
    item._replayNoFix = !!pos.noFix;
    // Update the metrics readout via DOM text content (fast) instead of
    // resetting innerHTML (slow). metricsText changes every tick as the
    // aircraft moves; updating just the text node avoids HTML parsing and
    // style recalculation on every frame.
    const hudLine = item.el.querySelector?.('.hud-line');
    if (hudLine && hudLine.textContent !== metricsText) hudLine.textContent = metricsText || '—';
  }
  ctx.s3dScheduleLabelUpdate();
  if (ctx.map3dActive()) s3dRequestRepaint();
}

// Coalesce 3D line geometry rebuilds into one pass per frame. Several
// independent callers (live data ticks, follow smoothing, zoom, terrain
// refresh) can mark dirty for the same frame; without this they each rebuild
// the same tubes.

function sync3DLive(aircraftList) {
  s3dMarkerPosDirty = true;
  if (ctx.map3dPaused() || !ctx.map3d() || !ctx.map3dActive()) return;
  const list = aircraftList || [];
  const srcList = list;
  ctx.s3dBulkLastList = srcList;
  const bulkMode = ctx.s3dBulkZoomActive();
  ctx.s3dBulkModeActive = bulkMode;
  // Attribute groups (car + pilot; full-marker mode only, bulk dots are
  // unchanged): grouped members share the representative's DOM marker +
  // count badge.
  const carGroups = bulkMode ? { reps: new Map(), members: new Set() } : ctx.allMarkerGroups(srcList);
  if (ctx.carGroupExpandedRep && !carGroups.reps.has(ctx.carGroupExpandedRep)) ctx.carGroupExpandedRep = null;
  if (ctx.carGroupExpandedRep && ctx.carSpiderZoom != null && ctx.map3d()?.getZoom?.() != null && Math.abs(ctx.map3d().getZoom() - ctx.carSpiderZoom) > 0.01) ctx.carGroupExpandedRep = null;
  let spiderOffsets = null;
  if (ctx.carGroupExpandedRep && carGroups.byRep?.has(ctx.carGroupExpandedRep)) {
    const mem = carGroups.byRep.get(ctx.carGroupExpandedRep).filter(x => x !== ctx.carGroupExpandedRep);
    const R = mem.length <= 2 ? 30 : mem.length <= 5 ? 40 : 48;
    spiderOffsets = new Map();
    mem.forEach((addr, i) => {
      const ang = (-90 + i * (360 / Math.max(1, mem.length))) * Math.PI / 180;
      spiderOffsets.set(addr, { dx: R * Math.cos(ang), dy: R * Math.sin(ang) });
    });
  }
  const seen = new Set();
  const upsertLiveAircraft = (a) => {
    if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
    const key = `live:${a.address}`;
    // Below the LOD threshold only priority aircraft get an expensive DOM
    // marker; the rest go into the clustered native source below.
    const focused = ctx.isLiveHudActive(a.address);
    const selected = ctx.selectedTracks().has(a.address);
    // Group membership colours the marker (via markerIcon) but never halos
    // or selects it; the '+' badge shows for multi-group aircraft.
    const multiGroup = !!ctx.inMultipleGroups?.(a.address);
    const groupCount = carGroups.reps.get(a.address) || 1;
    const iconSig = `${ctx.liveMarkerIconSig(a, focused)}_cargrp${groupCount}`;
    const existing = ctx.map3dDomMarkers().get(key);
    // markerIcon() serializes SVG + label + HUD. Only rebuild it when the
    // signature changed; otherwise pass null and let the upsert update only
    // position/popup data.
    const iconHtml = existing && existing._iconSig === iconSig
      ? null
      : ctx.markerIcon(a, { count: groupCount }).options.html;
    // Stationary-freeze display position (popupData stays raw).
    s3dUpsertDomMarker(key,
      Number.isFinite(a.displayLat) ? a.displayLat : a.lat,
      Number.isFinite(a.displayLon) ? a.displayLon : a.lon,
      a.altitude, iconHtml, a, {
      focused,
      selected,
      multiGroup,
      offlineLastKnown: !!(a.__lastKnown || a.__offlineLastKnown),
      iconSig,
      // Car markers gate off the WebGL model in the arrow layer (see the
      // isRetrieveMarker gate there) so the DOM car SVG is the 3D marker.
      isCarMarker: ctx.carMarkerEligible(a),
      // Walking markers gate off the model the same way (see above).
      isWalkingMarker: ctx.walkingMarkerEligible(a),
      carSpiderOffset: spiderOffsets?.get(a.address) || null,
      onClick: () => {
        if (groupCount > 1) {
          if (ctx.carGroupExpandedRep === a.address) {
            ctx.carGroupExpandedRep = null;
            // fall through: select + popup for the representative itself
          } else {
            ctx.carGroupExpandedRep = a.address;
            ctx.carSpiderZoom = ctx.map3d()?.getZoom?.() ?? null;
            const itNow = ctx.map3dDomMarkers().get(key);
            if (itNow) itNow._suppressNextPopup = true;
            ctx.syncAll3DData();
            return;
          }
        }
        if (!ctx.selectedTracks().has(a.address)) ctx.toggleSelection(a.address, false);
      }
    });
    seen.add(key);
    return true;
  };
  for (const a of srcList) {
    if (bulkMode && !ctx.s3dIsBulkPriority(a)) continue;
    if (carGroups.members.has(a.address) && !spiderOffsets?.has(a.address)) continue;
    // One malformed aircraft must not abort the pass: an exception here used to
    // strand every later aircraft without markers until the next zoom change
    // rebuilt the set.
    try { upsertLiveAircraft(a); }
    catch (err) { console.warn('sync3DLive: marker upsert failed for', a?.address, err); }
  }
  // Safety net: priority aircraft (selected/followed/group/pinned) must always
  // own a DOM marker, even when a caller passed a stale or filtered list —
  // syncAll3DData and the bulk-transition handler feed sync3DLive filtered()
  // lists that lack the "selected aircraft stay in the sync" guarantee render()
  // applies. Without this, selecting from the list during a globe/bulk pass
  // could leave the aircraft without a 3D marker until the next zoom change.
  const priorityAddrs = new Set();
  for (const addr of ctx.selectedTracks().keys()) priorityAddrs.add(addr);
  if (ctx.followedAddress()) priorityAddrs.add(ctx.canonicalAddress(ctx.followedAddress()));
  try { for (const addr of ctx.pinnedAircraft()) priorityAddrs.add(addr); } catch (_) {}
  try { for (const addr of ctx.groupMemberAddresses?.() || []) priorityAddrs.add(addr); } catch (_) {}
  for (const addr of priorityAddrs) {
    const key = `live:${addr}`;
    if (seen.has(key)) continue;
    const a = ctx.findAircraftByAddress(addr);
    if (a) {
      try {
        if (upsertLiveAircraft(a)) continue;
      } catch (err) { console.warn('sync3DLive: priority marker upsert failed for', addr, err); }
    }
    // No live fix for this priority aircraft right now: keep an existing
    // marker alive rather than letting the removal loop below delete it.
    if (ctx.map3dDomMarkers().has(key)) seen.add(key);
  }
  for (const [key, item] of [...ctx.map3dDomMarkers().entries()]) {
    if (key.startsWith('live:') && !seen.has(key)) {
      item.el.remove();
      ctx.map3dDomMarkers().delete(key);
      ctx.s3dMarkerGeometryDirty = true;
    }
  }
  ctx.sync3DBulk(srcList, bulkMode);
  ctx.s3dScheduleLabelUpdate();
}

function s3dBulkZoomActive() {
  if (!ctx.map3d() || !ctx.map3dActive() || ctx.map3dPaused() || ctx.replayActive()) return false;
  // Never drop full markers unless the replacement layers actually exist.
  let hasBulkLayers = false;
  try {
    hasBulkLayers = !!ctx.map3d().getLayer('ogn-3d-bulk-points') && !!ctx.map3d().getLayer('ogn-3d-bulk-clusters');
  } catch (err) {
    hasBulkLayers = false;
  }
  if (!hasBulkLayers) return false;
  if (ctx.s3dBulkFallback) return false;
  // Full 3D markers must always be present at zoom 10 and higher.
  if (Number.isFinite(Number(ctx.map3d().getZoom?.())) && Number(ctx.map3d().getZoom()) >= ctx.S3D_FULL_MARKER_MIN_ZOOM()) return false;
  const threshold = ctx.s3dBulkModeActive ? ctx.S3D_BULK_EXIT_ZOOM() : ctx.S3D_BULK_MAX_ZOOM();
  return ctx.map3d().getZoom() <= threshold;
}

function s3dIsBulkPriority(a) {
  const address = String(a?.address || '').toLowerCase();
  if (!address) return false;
  return ctx.isEmergency(a) ||
    ctx.selectedTracks().has(address) ||
    (ctx.groupBulkPriority?.(address) ?? ctx.inAnyGroup?.(address)) ||
    ctx.pinnedAircraft().has(address) ||
    ctx.followedAddress() === address ||
    ctx.isLiveHudActive(address) ||
    ctx.activeTrackAddress() === address ||
    ctx.hashSelectAddress === address ||
    ctx.oneTimeSearchBypass().has(address);
}

function s3dBulkReset() {
  ctx.s3dBulkSig = 'empty';
  s3dBulkClearLabels();
  // Clear extra dot `ogn-3d-bulk-points` (non-clustered bulk on S3D_BULK).
  // This is separate from `ogn-3d-marker-ground` on S3D_MARKERS.
  ctx.s3dSetData(ctx.S3D_BULK(), ctx.S3D_EMPTY_FC());
}

function sync3DBulk(aircraftList, bulkMode = s3dBulkZoomActive()) {
  if (!ctx.map3d() || !ctx.map3dReady() || !ctx.map3dActive()) return;
  if (ctx.map3dPaused() || ctx.replayActive() || !bulkMode) {
    if (ctx.s3dBulkSig !== 'empty') s3dBulkReset();
    return;
  }
  const features = [];
  const seen = new Set();
  for (const a of aircraftList || []) {
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    if (s3dIsBulkPriority(a)) continue;
    const address = String(a.address || '').toLowerCase();
    if (!address || seen.has(address)) continue;
    seen.add(address);
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
      properties: {
        id: `live:${address}`,
        address,
        color: ctx.s3dResolveColor(ctx.typeStripeColor(a), ctx.THEME.accent),
        label: ctx.cleanName(a.liveLabel || a.registration || a.callsign || a.id || '')
      }
    });
  }
  const sig = JSON.stringify(features.map(f => [
    f.geometry.coordinates[0], f.geometry.coordinates[1],
    f.properties.color, f.properties.label
  ]));
  if (sig === ctx.s3dBulkSig) return;
  ctx.s3dBulkSig = sig;
  ctx.s3dSetData(ctx.S3D_BULK(), ctx.s3dFeatureCollection(features));
  if (features.length) {
    s3dBulkScheduleVerify();
    s3dBulkScheduleLabels();
  }
}

function s3dRefreshBulkLayerColors() {
  if (!ctx.map3dReady() || !ctx.map3d().getLayer('ogn-3d-bulk-clusters')) return;
  try {
    ctx.map3d().setPaintProperty('ogn-3d-bulk-clusters', 'circle-color', ctx.THEME.yellow);
    ctx.map3d().setPaintProperty('ogn-3d-bulk-clusters', 'circle-stroke-color', ctx.THEME.bg);
    ctx.map3d().setPaintProperty('ogn-3d-bulk-points', 'circle-stroke-color', ctx.THEME.bg);
  } catch (err) {}
  if (ctx.s3dBulkLastList.length) sync3DBulk(ctx.s3dBulkLastList);
}

// Defensive check: if the native clustered replacement somehow renders nothing,
// restore the full 3D markers instead of leaving the map empty.
function s3dBulkScheduleVerify() {
  if (!ctx.map3dReady() || !ctx.map3dActive() || !ctx.s3dBulkModeActive || ctx.s3dBulkFallback) return;
  if (ctx.s3dBulkVerifyTimer !== null) clearTimeout(ctx.s3dBulkVerifyTimer);
  ctx.s3dBulkVerifyTimer = setTimeout(() => {
    ctx.s3dBulkVerifyTimer = null;
    if (!ctx.map3d() || !ctx.map3dReady() || !ctx.map3dActive() || ctx.map3dPaused() || ctx.replayActive()) return;
    if (!ctx.s3dBulkModeActive || ctx.s3dBulkFallback || !ctx.s3dBulkLastList.length) return;
    let rendered = 0;
    try {
      const canvas = ctx.map3d().getCanvas();
      rendered = ctx.map3d().queryRenderedFeatures(
        [[0, 0], [canvas.clientWidth, canvas.clientHeight]],
        { layers: ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters'] }
      ).length;
    } catch (err) {
      rendered = 0;
    }
    if (rendered > 0) {
      ctx.s3dBulkVerifyRetries = 0;
      return;
    }
    if (ctx.s3dBulkVerifyRetries < 5) {
      ctx.s3dBulkVerifyRetries++;
      s3dBulkScheduleVerify();
      return;
    }
    ctx.s3dBulkVerifyRetries = 0;
    // Check if style is still loading before giving up
    if (ctx.map3d().isStyleLoaded && !ctx.map3d().isStyleLoaded()) {
      ctx.s3dBulkVerifyRetries++;
      s3dBulkScheduleVerify();
      return;
    }
    // Nothing native rendered after the style settled: restore full markers.
    ctx.s3dBulkVerifyRetries = 0;
    ctx.s3dBulkFallback = true;
    ctx.s3dBulkModeActive = false;
    s3dBulkReset();
    sync3DLive(ctx.s3dBulkLastList);
  }, 700);
}

// Cluster counts are drawn as DOM text instead of a MapLibre symbol layer:
// symbol layers need external glyph PBFs, and a stalled glyph request leaves
// every native 3D layer unloaded and invisible.
function s3dBulkLabelPane() {
  const host = ctx.map3d()?.getCanvasContainer?.() || $('map3d') || ctx.map3d()?.getContainer();
  if (!host) return null;
  let pane = host.querySelector('.ogn-3d-bulk-label-pane');
  if (!pane) {
    pane = document.createElement('div');
    pane.className = 'ogn-3d-bulk-label-pane';
    host.appendChild(pane);
  }
  return pane;
}

function s3dBulkClearLabels() {
  if (ctx.s3dBulkLabelRaf !== null) {
    cancelAnimationFrame(ctx.s3dBulkLabelRaf);
    ctx.s3dBulkLabelRaf = null;
  }
  for (const el of ctx.s3dBulkLabelEls()) el?.remove();
  ctx.s3dBulkLabelEls().length = 0;
}

function s3dBulkScheduleLabels() {
  if (!ctx.map3dReady() || !ctx.map3dActive() || ctx.map3dPaused() || ctx.replayActive() ||
      !ctx.s3dBulkModeActive || ctx.s3dBulkFallback || !s3dBulkZoomActive()) {
    s3dBulkClearLabels();
    return;
  }
  if (ctx.s3dBulkLabelRaf !== null) return;
  ctx.s3dBulkLabelRaf = requestAnimationFrame(() => {
    ctx.s3dBulkLabelRaf = null;
    s3dBulkUpdateLabels();
  });
}

function s3dBulkUpdateLabels() {
  if (!ctx.map3d() || !ctx.map3dReady() || !ctx.map3dActive() || ctx.map3dPaused() || ctx.replayActive() ||
      !ctx.s3dBulkModeActive || ctx.s3dBulkFallback || !s3dBulkZoomActive()) {
    s3dBulkClearLabels();
    return;
  }
  let clusters = [];
  try {
    const canvas = ctx.map3d().getCanvas();
    clusters = ctx.map3d().queryRenderedFeatures(
      [[0, 0], [canvas.clientWidth, canvas.clientHeight]],
      { layers: ['ogn-3d-bulk-clusters'] }
    );
  } catch (err) {
    s3dBulkClearLabels();
    return;
  }
  // Globe projection can omit cluster features from queryRenderedFeatures at low zoom.
  if (ctx.autoGlobeActive() && clusters.length === 0) {
    try {
      const seen = new Set();
      clusters = ctx.map3d().querySourceFeatures(ctx.S3D_BULK())
        .filter(f => f?.properties?.cluster && !seen.has(f.properties.cluster_id) && seen.add(f.properties.cluster_id));
    } catch (err) {}
  }
  const pane = s3dBulkLabelPane();
  if (!pane) return;
  for (let i = 0; i < clusters.length; i++) {
    const f = clusters[i];
    const count = f.properties?.point_count_abbreviated ?? f.properties?.point_count ?? '';
    let el = ctx.s3dBulkLabelEls()[i];
    if (!el) {
      el = document.createElement('div');
      el.className = 'ogn-3d-bulk-label';
      pane.appendChild(el);
      ctx.s3dBulkLabelEls()[i] = el;
    }
    const text = String(count);
    if (el.textContent !== text) el.textContent = text;
    const coords = f.geometry?.coordinates;
    const pt = Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1])
      ? (ctx.autoGlobeActive() ? ctx.map3d().project?.([coords[0], coords[1]]) : s3dProject3DPoint(coords[0], coords[1], 0))
      : null;
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      el.style.display = 'none';
      continue;
    }
    if (ctx.autoGlobeActive()) {
      const w = ctx.map3d().getCanvas().clientWidth, h = ctx.map3d().getCanvas().clientHeight;
      if (pt.x < -20 || pt.y < -20 || pt.x > w + 20 || pt.y > h + 20) { el.style.display = 'none'; continue; }
      try {
        const back = ctx.map3d().unproject([pt.x, pt.y]);
        if (!back || !Number.isFinite(back.lat) || !Number.isFinite(back.lng) ||
            Math.abs(back.lat - coords[1]) > 8 ||
            Math.abs(ctx.s3dWrapLon(back.lng - coords[0])) > 8) {
          el.style.display = 'none';
          continue;
        }
      } catch (err) {}
    }
    el.style.display = '';
    el.style.transform = `translate(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px) translate(-50%, -50%)`;
  }
  for (let i = clusters.length; i < ctx.s3dBulkLabelEls().length; i++) {
    ctx.s3dBulkLabelEls()[i]?.remove();
    ctx.s3dBulkLabelEls()[i] = undefined;
  }
  ctx.s3dBulkLabelEls().length = clusters.length;
}

function s3dUpdateDomLabelsCollision() {
  if (!ctx.map3dActive() || !ctx.map3dDomMarkers().size) return;
  const mapRect = $('map3d')?.getBoundingClientRect();
  if (!mapRect) return;
  const candidates = [];
  // Read all rects before writing any show-name class. Visibility/opacity do
  // not affect layout, so the old clear-everything pass was only forcing style
  // recalculation; here classes change only when the desired state changes.
  for (const [key, item] of ctx.map3dDomMarkers().entries()) {
    const el = item.el;
    if (!el) continue;
    // Use the .glider-wrap rect as the "icon rect" so the label's vertical
    // offset (halo + padding) does not inflate the blocking area.
    const wrap = el.querySelector('.glider-wrap');
    if (!wrap) continue;
    const iconRect = wrap.getBoundingClientRect();
    if (iconRect.width <= 0 || iconRect.height <= 0) continue;
    const label = el.querySelector('.glider-label');
    if (!label) continue;
    const labelRect = label.getBoundingClientRect();
    if (labelRect.width <= 0 || labelRect.height <= 0) continue;
    if (labelRect.left < mapRect.left + 2 || labelRect.right > mapRect.right - 2 ||
        labelRect.top < mapRect.top + 2 || labelRect.bottom > mapRect.bottom - 2) continue;
    const isTracked = ctx.selectedTracks().has(key.replace(/^live:/, ''));
    const isFocus = el.classList.contains('focused') || key.startsWith('rfocus:');
    const priority = (isFocus ? 5 : 0) + (isTracked ? 2 : 0);
    candidates.push({ el, iconRect, labelRect, priority });
  }
  candidates.sort((a, b) => b.priority - a.priority ||
    a.labelRect.left - b.labelRect.left || a.labelRect.top - b.labelRect.top);

  const showEls = new Set();
  // Aircraft labels pref = All: skip overlap declutter entirely (the
  // viewport-edge guard above still applies). Force off at low zoom.
  const z = Number(ctx.map3d()?.getZoom?.());
  const labelsMode = (Number.isFinite(z) && z <= 8) ? 'none' : ctx.labelsMode();
  if (labelsMode === 'all') {
    for (const c of candidates) showEls.add(c.el);
  } else if (labelsMode !== 'none') {
  const iconGrid = new Map();
  const shownGrid = new Map();
  for (const c of candidates) ctx.s3dGridAdd(iconGrid, c.iconRect, c, 1);
  for (const c of candidates) {
    const stamp = ++ctx.s3dCollisionStamp;
    let blocked = false;
    for (const other of ctx.s3dGridQuery(iconGrid, c.labelRect, 1, stamp)) {
      if (other !== c && ctx.markerRectsOverlap(c.labelRect, other.iconRect, 1)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    for (const rect of ctx.s3dGridQuery(shownGrid, c.labelRect, 1, stamp)) {
      if (ctx.markerRectsOverlap(c.labelRect, rect, 1)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    showEls.add(c.el);
    ctx.s3dGridAdd(shownGrid, c.labelRect, c.labelRect, 1);
  }
  }
  for (const item of ctx.map3dDomMarkers().values()) {
    const el = item.el;
    if (!el) continue;
    const desired = showEls.has(el);
    if (!!item.s3dShowName !== desired) {
      el.classList.toggle('show-name', desired);
      item.s3dShowName = desired;
    }
  }
}

function s3dScheduleMarkerMotion() {
  if (ctx.map3dPaused()) return;
  // One rAF chain only. While replaying/cine is moving the camera, a second call
  // used to overwrite the pending id and start an extra self-perpetuating chain
  // (each render event added one more) - unbounded rAF callbacks per frame.
  if (ctx.s3dDomMarkerSyncRaf !== null) return;
  // Keep DOM marker positions in sync while the camera is moving continuously
  // (replay chase/FPV/cine, and live cine). Without this, live cine leaves
  // DOM labels/halos at stale screen rects so "in viewport" label checks fail.
  const cameraMoving = () => (ctx.replayActive() && (ctx.replayChaseActive() || ctx.replayFpvActive() || ctx.cinematicMode?.()))
    || (!ctx.replayActive() && !!ctx.cinematicMode?.());
  const isCameraMoving = cameraMoving();
  ctx.s3dDomMarkerSyncRaf = requestAnimationFrame(() => {
    ctx.s3dDomMarkerSyncRaf = null;
    const moving = cameraMoving();
    const now = performance.now();
    if (now - s3dLastMarkerMotionMs >= S3D_MARKER_MOTION_INTERVAL_MS || !moving) {
      s3dLastMarkerMotionMs = now;
      s3dUpdateDomMarkerPositions();
      // Refresh label visibility/collision while the camera moves (cine/chase):
      // positions update continuously, but deferred label sync is one-shot.
      // Collision layout is heavier than projection, so run it at ~3 Hz.
      if (moving && now - s3dLastMarkerLabelCollisionMs >= S3D_MARKER_LABEL_COLLISION_INTERVAL_MS) {
        s3dLastMarkerLabelCollisionMs = now;
        s3dUpdateDomLabelsCollision();
      }
    }
    // Re-schedule while the camera keeps moving.
    if (moving) s3dScheduleMarkerMotion();
  });
}

function s3dRunDeferredLabelSync() {
  if (ctx.s3dDeferredSyncTimer !== null) {
    clearTimeout(ctx.s3dDeferredSyncTimer);
    ctx.s3dDeferredSyncTimer = null;
  }
  if (ctx.map3dPaused() || !ctx.map3dActive()) return;
  ctx.s3dCloseOffscreenPopups();
  s3dSyncMarkerGeometry();
  s3dUpdateDomLabelsCollision();
  ctx.s3dUpdateTaskLabels();
  ctx.s3dUpdateTaskBulkLabels?.();
}

function s3dScheduleDeferredLabelSync() {
  if (ctx.map3dPaused() || !ctx.map3dActive() || ctx.s3dDeferredSyncTimer !== null) return;
  ctx.s3dDeferredSyncTimer = setTimeout(() => {
    ctx.s3dDeferredSyncTimer = null;
    s3dRunDeferredLabelSync();
  }, ctx.S3D_LABEL_DEFER_MS());
}

function s3dScheduleLabelUpdate() {
  s3dScheduleMarkerMotion();
  s3dScheduleDeferredLabelSync();
}

// Only promote DOM markers to their own compositing layers while the camera is
// actually moving; static markers otherwise pay for hundreds of layers.
// jumpTo (live cine/chase) fires move + moveend synchronously in one call, so
// clearing on moveend would toggle the class off before the next WebGL render:
// the stationary-marker skip and DOM-position lerp would then treat a moving
// camera as static and SVG markers would float/lag over the terrain. Hold the
// moving state for a short idle window after the last camera event instead.
const S3D_CAMERA_MOVING_IDLE_MS = 300;
let s3dCameraMovingTimer = null;
function s3dApplyCameraMoving(on) {
  ctx.s3dCameraMoving = on;
  const el = $('map3d');
  // When motion stops, force one final position pass so markers settle.
  if (!on) s3dMarkerPosDirty = true;
  if (!el) return;
  if (el.classList.contains('ogn-3d-camera-moving') === on) return;
  el.classList.toggle('ogn-3d-camera-moving', on);
}
function s3dSetCameraMoving(moving, immediate = false) {
  const on = !!moving;
  if (s3dCameraMovingTimer !== null) {
    clearTimeout(s3dCameraMovingTimer);
    s3dCameraMovingTimer = null;
  }
  if (on || immediate) { s3dApplyCameraMoving(on); return; }
  s3dCameraMovingTimer = setTimeout(() => {
    s3dCameraMovingTimer = null;
    s3dApplyCameraMoving(false);
  }, S3D_CAMERA_MOVING_IDLE_MS);
}

export { isFollowedLiveMarker, s3dMarkPositionsDirty, s3dEffectiveMarkerPos, s3dMarkerClearanceForItem, s3dSetCachedScreenProjection, s3dUpdateHaloScale, s3dInspectAddr, s3dInspectAt, s3dInspectFocusedGlider, s3dUpdateMarkerStateClasses, s3dUpdateMarkerFx, s3dUpdateDomMarkerPosition, s3dUpdateDomMarkerPositions, s3dMarkerColor, s3dMarkerPxForType, s3dBankCapRad, s3dRefreshMarkerStyle, s3dMarkerGeometry, s3dSyncMarkerGeometry, s3dRepaintQueued, s3dRequestRepaint, s3dUpsertDomMarker, s3dClearDomMarkers, s3dRemoveDomMarker, replayMarkerType, sync3DReplayPoints, sync3DReplayFieldPositions, sync3DReplayFocus, sync3DLive, s3dBulkZoomActive, s3dIsBulkPriority, s3dBulkReset, sync3DBulk, s3dRefreshBulkLayerColors, s3dBulkScheduleVerify, s3dBulkLabelPane, s3dBulkClearLabels, s3dBulkScheduleLabels, s3dBulkUpdateLabels, s3dUpdateDomLabelsCollision, s3dScheduleMarkerMotion, s3dRunDeferredLabelSync, s3dScheduleDeferredLabelSync, s3dScheduleLabelUpdate, s3dSetCameraMoving };

// Marker model factory: s3d-models.js loads lazily, templates are cached per
// type|colour|lod by the model module. State lives here; app.js reads it back
// for the G bridge.
let _s3dModels = null;
let _s3dModelsPromise = null;
async function ensureS3DModels() {
  if (_s3dModels) return _s3dModels;
  if (!_s3dModelsPromise) {
    _s3dModelsPromise = import('./s3d-models.js').then(m => {
      m.initS3DModels({
        three: ctx.s3dThree, resolveColor: ctx.s3dResolveColor, theme: () => ctx.THEME,
        sizes: {
          S3D_ARROW_LEN: ctx.S3D_ARROW_LEN(), S3D_ARROW_WIDTH: ctx.S3D_ARROW_WIDTH(), S3D_ARROW_HEIGHT: ctx.S3D_ARROW_HEIGHT(),
          S3D_ARROW_PX: ctx.S3D_ARROW_PX(), S3D_STATION_PX: ctx.S3D_STATION_PX(),
          S3D_PARAGLIDER_PX: ctx.S3D_PARAGLIDER_PX(), S3D_GLIDER_PX: ctx.S3D_GLIDER_PX(),
          S3D_HANG_GLIDER_PX: ctx.S3D_HANG_GLIDER_PX(), S3D_HELICOPTER_PX: ctx.S3D_HELICOPTER_PX(),
          S3D_JET_PX: ctx.S3D_JET_PX(), S3D_POWERED_PX: ctx.S3D_POWERED_PX(), S3D_DRONE_PX: ctx.S3D_DRONE_PX(),
          S3D_TRACK_PX: ctx.S3D_TRACK_PX(), S3D_PROGRESS_PX: ctx.S3D_PROGRESS_PX(),
          S3D_MARKER_CULL_MARGIN_PX: ctx.S3D_MARKER_CULL_MARGIN_PX(),
          S3D_STATION_TYPE: ctx.S3D_STATION_TYPE(),
        }
      });
      _s3dModels = m;
      return m;
    }).catch(err => { _s3dModelsPromise = null; throw err; });
  }
  return _s3dModelsPromise;
}
function s3dTemplateKey(type, colorHex, lod = 'low') {
  if (_s3dModels) return _s3dModels.s3dTemplateKey(type, colorHex, lod);
  const color = ctx.s3dResolveColor(colorHex, ctx.THEME.accent) || '#38bdf8';
  const sfx = lod === 'selected' ? '|s' : lod === 'selectedHi' ? '|s2' : lod === 'high' ? '|h' : '';
  if (type === ctx.S3D_STATION_TYPE) return `station|${color}${sfx}`;
  if (type === 7 || type === 20) return `paraglider|${color}${sfx}`;
  if (type === 1) return `glider|${color}${sfx}`;
  if (type === 6) return `hangglider|${color}${sfx}`;
  if (type === 3) return `helicopter|${color}${sfx}`;
  if (type === 9) return `jet|${color}${sfx}`;
  if (type === 2 || type === 4 || type === 5 || type === 8) return `powered|${color}${sfx}`;
  if (type === 13) return `drone|${color}${sfx}`;
  return `dart|${color}${sfx}`;
}
function s3dBuildMarkerTemplate(type, colorHex) {
  return _s3dModels ? _s3dModels.s3dBuildMarkerTemplate(type, colorHex) : null;
}
function s3dCreateMarkerInstance(type, colorHex, lod = 'low') {
  return _s3dModels ? _s3dModels.s3dCreateMarkerInstance(type, colorHex, lod) : null;
}
export { _s3dModels, _s3dModelsPromise, ensureS3DModels, s3dTemplateKey, s3dBuildMarkerTemplate, s3dCreateMarkerInstance };
