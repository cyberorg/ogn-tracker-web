// Replay camera: centre/lead/smoothed camera math, manual pan, chase pose and
// terrain pitch for the replay camera. Extracted from app.js Dec 21 2026. Live
// state stays in app.js and is reached through ctx accessors.

let ctx = null;

function s3dReplayCameraCenter(lng, lat, altMSL, bearingOverride = null, pitchOverride = null) {
  const ground = L.latLng(lat, lng);
  if (!ctx.map3dReady() || !ctx.map3d() || !Number.isFinite(lng) || !Number.isFinite(lat)) return ground;
  // Camera positioning uses the reported altitude as-is; the marker/line
  // clearance rule (ground + 12 m) must not lift the camera.
  const renderAlt = Number.isFinite(altMSL)
    ? Number(altMSL)
    : (ctx.s3dTerrainMaxM(lng, lat) ?? 0);
  if (!(renderAlt > 0)) return ctx.s3dCameraCenterForPoint(lng, lat, altMSL, bearingOverride, pitchOverride) || ground;
  const pitchDeg = Number.isFinite(pitchOverride) ? pitchOverride : (Number(ctx.map3d().getPitch?.()) || 0);
  const bearingDeg = Number.isFinite(bearingOverride) ? bearingOverride : (Number(ctx.map3d().getBearing?.()) || 0);
  const sig = [
    ctx.replayFollowAddress() || '',
    ctx.map3d().getZoom?.(),
    pitchDeg,
    bearingDeg
  ].map(v => typeof v === 'string' ? v : Math.round((Number(v) || 0) * 100)).join(':');
  if (ctx.s3dReplayCenterSig !== sig || !ctx.s3dReplayCenterRatio) {
    const corrected = ctx.s3dCameraCenterForPoint(lng, lat, altMSL, bearingDeg, pitchDeg);
    if (!corrected || !Number.isFinite(corrected.lat) || !Number.isFinite(corrected.lng)) return ground;
    const metersPerLng = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
    ctx.s3dReplayCenterRatio = {
      northPerM: (corrected.lat - lat) * 111320 / renderAlt,
      eastPerM: (corrected.lng - lng) * metersPerLng / renderAlt
    };
    ctx.s3dReplayCenterSig = sig;
  }
  // A DEM tile can finish loading mid-replay and change the rendered altitude
  // by tens of metres. Ease the correction instead of snapping the camera.
  if (ctx.s3dReplaySmoothSig !== sig || ctx.s3dReplaySmoothAlt == null) {
    ctx.s3dReplaySmoothAlt = renderAlt;
    ctx.s3dReplaySmoothSig = sig;
  } else {
    ctx.s3dReplaySmoothAlt += (renderAlt - ctx.s3dReplaySmoothAlt) * 0.25;
  }
  const metersPerLng = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
  return L.latLng(
    lat + ctx.s3dReplayCenterRatio.northPerM * ctx.s3dReplaySmoothAlt / 111320,
    ctx.s3dWrapLon(lng + ctx.s3dReplayCenterRatio.eastPerM * ctx.s3dReplaySmoothAlt / metersPerLng)
  );
}
function replayCameraCenterNow() {
  if (ctx.map3dReady() && ctx.map3dActive() && !ctx.map3dPaused()) {
    const c = ctx.map3d()?.getCenter?.();
    if (c) {
      const lng = Array.isArray(c) ? c[0] : c.lng;
      const lat = Array.isArray(c) ? c[1] : c.lat;
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        return L.latLng(lat, ctx.s3dWrapLon(lng));
      }
    }
  }
  return ctx.map().getCenter?.() || null;
}
function clearReplayFollowOffset() {
  if (ctx.replayPanEndTimer !== null) {
    clearTimeout(ctx.replayPanEndTimer);
    ctx.replayPanEndTimer = null;
  }
  ctx.replayPanGestureActive = false;
  ctx.replayPanStartTarget = null;
  ctx.replayPanStartPitch = null;
  ctx.replayPanStartZoom = null;
  ctx.replayFollowOffset = null;
  // Manual CC zoom/pitch overrides are part of replay framing; clear them on
  // recenter/mode transitions so the camera returns to default chase framing.
  ctx.chaseUserAdjusted = false;
  ctx.chaseUserZoom = null;
  ctx.chaseUserPitch = null;
  ctx.chaseUserPitchSet = false;
}
function beginReplayManualPan() {
  if (!ctx.activeFollowAddress()) return false;
  // A new pointer gesture supersedes a pending wheel timeout; otherwise the
  // timer could commit the offset in the middle of a drag.
  if (ctx.replayPanEndTimer !== null) {
    clearTimeout(ctx.replayPanEndTimer);
    ctx.replayPanEndTimer = null;
  }
  if (!ctx.replayPanGestureActive) {
    ctx.replayPanStartTarget = ctx.replayLeadCenter || replayCameraCenterNow();
    ctx.replayPanStartPitch = Number(ctx.map3d()?.getPitch?.());
    ctx.replayPanStartZoom = Number(ctx.map3d()?.getZoom?.());
    ctx.replayPanGestureActive = true;
  }
  ctx.stop3DFollowAlign();
  ctx.syncRecenterButton();
  return true;
}
function endReplayManualPan() {
  if (!ctx.replayPanGestureActive) return false;
  const actual = replayCameraCenterNow();
  if (actual && ctx.replayPanStartTarget) {
    const deltaLat = actual.lat - ctx.replayPanStartTarget.lat;
    const deltaLng = ctx.s3dWrapLon(actual.lng - ctx.replayPanStartTarget.lng);
    const prev = ctx.replayFollowOffset;
    ctx.replayFollowOffset = L.latLng((prev?.lat || 0) + deltaLat, ctx.s3dWrapLon((prev?.lng || 0) + deltaLng));
  }
  ctx.replayPanGestureActive = false;
  ctx.replayPanStartTarget = null;
  if (ctx.replayPanEndTimer !== null) {
    clearTimeout(ctx.replayPanEndTimer);
    ctx.replayPanEndTimer = null;
  }
  // In CC mode, preserve user-changed pitch/zoom as the new chase baseline.
  // Terrain safety may temporarily override pitch, but the base is restored
  // once the sight line is clear. Only commit values the user actually moved so
  // a plain tap does not freeze the geometry-driven default framing.
  const ccActive = ctx.replayActive()
    ? (!!ctx.replayChaseActive() && !ctx.replayFpvActive())
    : (!!ctx.followChaseActive() && !ctx.followFpvActive() && !!ctx.followedAddress());
  if (ccActive && ctx.map3d() && ctx.map3dReady() && ctx.map3dActive()) {
    const p = Number(ctx.map3d().getPitch?.());
    const startP = Number(ctx.replayPanStartPitch);
    if (Number.isFinite(p) && (!Number.isFinite(startP) || Math.abs(p - startP) > 0.5)) {
      const clamped = Math.max(0, Math.min(85, p));
      if (ctx.replayActive()) {
        ctx.replayChaseBasePitch = clamped;
        ctx.replayChaseOverTerrain = false;
      } else {
        ctx.followChaseBasePitch = clamped;
        ctx.followChaseOverTerrain = false;
      }
      ctx.chaseUserPitch = clamped;
      ctx.chaseUserPitchSet = true;
    }
    const z = Number(ctx.map3d().getZoom?.());
    const startZ = Number(ctx.replayPanStartZoom);
    if (Number.isFinite(z) && (!Number.isFinite(startZ) || Math.abs(z - startZ) > 0.02)) {
      ctx.chaseUserZoom = Math.max(1, Math.min(24, z));
      ctx.chaseUserAdjusted = true;
    }
  }
  ctx.replayPanStartPitch = null;
  ctx.replayPanStartZoom = null;
  ctx.syncRecenterButton();
  return true;
}
function scheduleReplayPanEnd() {
  if (!ctx.activeFollowAddress()) return;
  if (ctx.replayPanEndTimer !== null) clearTimeout(ctx.replayPanEndTimer);
  ctx.replayPanEndTimer = setTimeout(() => {
    ctx.replayPanEndTimer = null;
    endReplayManualPan();
  }, 260);
}
function replayFocusCourse() {
  if (ctx.replayActive()) {
    // Chase/FPV keep camera control; no lead framing.
    if ((typeof ctx.replayChaseActive() !== 'undefined' && ctx.replayChaseActive()) || (typeof ctx.replayFpvActive() !== 'undefined' && ctx.replayFpvActive())) return null;
    return ctx.focusCourseRaw();
  }
  if ((typeof ctx.followChaseActive() !== 'undefined' && ctx.followChaseActive()) || (typeof ctx.followFpvActive() !== 'undefined' && ctx.followFpvActive())) return null;
  return ctx.focusCourseRaw();
}
function replayLeadScreenTarget(course, width, height, bearing = 0) {
  const cx = width / 2, cy = height / 2;
  const target = { x: cx, y: cy, leadPx: 0 };
  if (!Number.isFinite(course) || !width || !height) return target;
  const delta = (course - bearing) * Math.PI / 180;
  target.leadPx = Math.min(width, height) * ctx.REPLAY_LEAD_FRACTION();
  target.x = cx - Math.sin(delta) * target.leadPx;
  target.y = cy + Math.cos(delta) * target.leadPx;
  return target;
}
function replayLeadCameraCenter(base, course) {
  if (!ctx.activeFollowAddress() || !base || !Number.isFinite(course)) return base;
  if (!Number.isFinite(base.lat) || !Number.isFinite(base.lng)) return base;
  const use3D = ctx.map3dReady() && ctx.map3dActive() && !ctx.map3dPaused();
  const bearing = use3D ? (Number(ctx.map3d().getBearing?.()) || 0) : 0;
  const size = use3D
    ? ctx.s3dViewportSize()
    : (ctx.map().getSize?.() || {});
  const width = size.width || size.x || 0;
  const height = size.height || size.y || 0;
  const lead = replayLeadScreenTarget(course, width, height, bearing);
  if (!lead.leadPx) return base;
  const delta = (course - bearing) * Math.PI / 180;
  const fx = Math.sin(delta), fy = -Math.cos(delta);
  try {
    if (use3D) {
      const p0 = ctx.map3d().project?.([base.lng, base.lat]);
      if (p0 && Number.isFinite(p0.x) && Number.isFinite(p0.y)) {
        const ahead = ctx.map3d().unproject?.([p0.x + fx * lead.leadPx, p0.y + fy * lead.leadPx]);
        if (ahead && Number.isFinite(ahead.lng) && Number.isFinite(ahead.lat)) {
          return L.latLng(ahead.lat, ctx.s3dWrapLon(ahead.lng));
        }
      }
    }
    const cpx = ctx.map().latLngToContainerPoint(base);
    const ahead = ctx.map().containerPointToLatLng([cpx.x + fx * lead.leadPx, cpx.y + fy * lead.leadPx]);
    if (ahead && Number.isFinite(ahead.lat) && Number.isFinite(ahead.lng)) return ahead;
  } catch (err) {}
  return base;
}
function replaySmoothedLeadCenter(target) {
  if (!target || !Number.isFinite(target.lat) || !Number.isFinite(target.lng)) {
    ctx.replayLeadCenter = null;
    return null;
  }
  if (!ctx.replayLeadCenter) {
    ctx.replayLeadCenter = L.latLng(target.lat, target.lng);
    return ctx.replayLeadCenter;
  }
  const lat = ctx.replayLeadCenter.lat + (target.lat - ctx.replayLeadCenter.lat) * 0.45;
  const dLon = ctx.s3dWrapLon(target.lng - ctx.replayLeadCenter.lng) * 0.45;
  ctx.replayLeadCenter = L.latLng(lat, ctx.s3dWrapLon(ctx.replayLeadCenter.lng + dLon));
  return ctx.replayLeadCenter;
}
function replayChaseCameraPose(pitchOverrideDeg = null) {
  if (!ctx.map3d()) return null;
  try {
    const c = ctx.map3d().getCenter?.();
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return null;
    const pitchDeg = Number.isFinite(pitchOverrideDeg)
      ? pitchOverrideDeg
      : (Number(ctx.map3d().getPitch?.()) || 0);
    const bearingDeg = Number(ctx.map3d().getBearing?.()) || 0;
    const zoom = Number(ctx.map3d().getZoom?.()) || 0;
    const canvas = ctx.map3d().getCanvas?.();
    const heightPx = canvas?.clientHeight || canvas?.height || 0;
    let targetElev = null;
    if (typeof ctx.map3d().getCameraTargetElevation === 'function') targetElev = ctx.map3d().getCameraTargetElevation();
    if (!Number.isFinite(targetElev)) targetElev = 0;
    const halfFovTan = Math.tan(Math.atan(3 / 4));
    const cameraToCenterDistancePx = (0.5 / halfFovTan) * heightPx;
    const metersPerPixel = 40075016.686 * Math.max(0.01, Math.cos(c.lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
    const cameraToCenterM = cameraToCenterDistancePx * metersPerPixel;
    const pitchRad = pitchDeg * Math.PI / 180;
    const alt = targetElev + Math.cos(pitchRad) * cameraToCenterM;
    const shiftM = Math.sin(pitchRad) * cameraToCenterM;
    let lat = c.lat, lng = ctx.s3dWrapLon(c.lng);
    if (shiftM > 0 && typeof ctx.stationRangePointKm === 'function') {
      const shifted = ctx.stationRangePointKm(c.lat, c.lng, (bearingDeg + 180) % 360, shiftM / 1000);
      if (shifted && Number.isFinite(shifted[0]) && Number.isFinite(shifted[1])) {
        lat = shifted[0]; lng = ctx.s3dWrapLon(shifted[1]);
      }
    }
    if (!Number.isFinite(alt)) return null;
    return { lat, lng, alt };
  } catch (err) { return null; }
}
function replayChaseTerrainObstructed(lat, lon, alt) {
  if (!ctx.replayChaseActive() || !ctx.map3dReady() || !ctx.map3dActive() || ctx.map3dPaused()) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(alt)) return false;
  const camera = replayChaseCameraPose();
  if (!camera) return false;
  return ctx.cameraTerrainObstructed(camera, lat, lon, alt, { samples: ctx.REPLAY_CHASE_TERRAIN_SAMPLES(), clearanceM: ctx.REPLAY_CHASE_TERRAIN_CLEARANCE_M() });
}
function replayChasePitchTarget() {
  return ctx.replayChaseOverTerrain ? ctx.REPLAY_CHASE_OVER_TERRAIN_PITCH() : (ctx.replayChaseBasePitch || ctx.REPLAY_CHASE_PITCH());
}
function syncReplayChaseTerrainPitch(lat, lon, alt) { return ctx.syncChaseTerrainPitch(lat, lon, alt, 'replay'); }
function replayCourseSmoothed(windowSec = 1.2) {
  if (!ctx.replayActive() || !Number.isFinite(ctx.replayTsMs())) return null;
  const wMs = Math.max(150, windowSec * 1000);
  const a = ctx.interpolateReplayFocusPosition(ctx.replayTsMs() - wMs);
  const b = ctx.interpolateReplayFocusPosition(ctx.replayTsMs() + wMs);
  if (a && b && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Number.isFinite(b.lat) && Number.isFinite(b.lon)) {
    const span = ctx.distMeters(a.lat, a.lon, b.lat, b.lon);
    if (Number.isFinite(span) && span > 8) {
      const heading = bearingDeg(a.lat, a.lon, b.lat, b.lon);
      if (Number.isFinite(heading)) return ((heading % 360) + 360) % 360;
    }
  }
  const mid = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
  const c = Number(mid?.course);
  return Number.isFinite(c) && !mid?.noFix ? ((c % 360) + 360) % 360 : null;
}

export function initReplayCamera(c) {
  ctx = c;
}

export { s3dReplayCameraCenter, replayCameraCenterNow, clearReplayFollowOffset, beginReplayManualPan, endReplayManualPan, scheduleReplayPanEnd, replayFocusCourse, replayLeadScreenTarget, replayLeadCameraCenter, replaySmoothedLeadCenter, replayChaseCameraPose, replayChaseTerrainObstructed, replayChasePitchTarget, syncReplayChaseTerrainPitch, replayCourseSmoothed };
