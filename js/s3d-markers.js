// 3D markers: DOM marker projection, effective (dead-reckoned) positions,
// terrain clearance and halo scaling. Extracted from app.js Dec 20 2026 as the
// first slice of s3d-markers.js. initS3dMarkers(ctx) receives getters for the
// live state; the helpers are exported back for the rest of the app.

import { s3dProjectMercatorWithMatrix, s3dViewportSize } from './s3d-map.js';

let ctx = null;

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
    try { ctx.map3d().triggerRepaint?.(); } catch (_) {}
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

export { isFollowedLiveMarker, s3dEffectiveMarkerPos, s3dMarkerClearanceForItem, s3dSetCachedScreenProjection, s3dUpdateHaloScale, s3dInspectAddr, s3dInspectAt, s3dInspectFocusedGlider };
