// FPV camera application: look-around/zoom state, eye solving, pitch/bank
// smoothing, attitude HUD and the MapLibre camera updates. Extracted from
// app.js Dec 20 2026. initCamera(ctx) receives getters for app-owned state
// (and accessors for the G-bridged variables replay.js writes); FPV-local
// state lives here and is exported back for the rest of the app and the G
// bridge.

import { s3dWrapLon } from './geo.js';

export const FPV_ZOOM = 15.2;
// Level-cruise pitch: the view sits 5° below the horizon (90 − 5).
export const FPV_PITCH = 85;
// Eye sits a bit higher than a harness seat: at cockpit height the ground
// parallax made every track/ridge sweep past violently.
export const FPV_EYE_ABOVE_M = 20;
export const FPV_LOOK_AHEAD_M = 1200;
export const FPV_MAX_PITCH = 85;
export const FPV_MIN_PITCH = 65;
// Look-around gesture: drag offsets the view relative to the aircraft course
// and springs back on release. Offsets are relative, so the camera keeps
// tracking the aircraft while the glance renders live.
const FPV_LOOK_HOLD_MS = 600;        // offset held this long after the last drag move
const FPV_LOOK_SPRING_DELAY_MS = 150; // grace after release before the spring-back starts
const FPV_LOOK_BEARING_PER_PX = 0.22;
const FPV_LOOK_PITCH_PER_PX = 0.18;
const FPV_LOOK_BEARING_MAX = 180;
const FPV_LOOK_PITCH_MIN = -40;      // look up (pitch offset added to solved pitch)
const FPV_LOOK_PITCH_MAX = 30;       // look down
const FPV_LOOK_FREE_PITCH_MIN = 15;  // pitch band while a look offset is active
const FPV_LOOK_FREE_PITCH_MAX = 85;  // map3d maxPitch
const FPV_LOOK_TAU = 0.35;           // spring-back time constant (s)
// User zoom (wheel/pinch) rides on top of the terrain-solved zoom.
const FPV_ZOOM_OFFSET_MIN = -4;
const FPV_ZOOM_OFFSET_MAX = 4;
const FPV_ZOOM_DEADBAND = 0.04;      // ignore sub-deadband solver zoom drift
// Bank/roll: the horizon banks with the smoothed turn rate like a real cockpit.
const FPV_BANK_FACTOR = 0.6;         // deg of roll per deg/s of turn
const FPV_BANK_MAX_DEG = 25;
const FPV_BANK_TAU = 1.0;
// Unified camera smoothing: pitch and zoom share the eye-altitude time constant.
const FPV_CAM_TAU = 0.9;
const FPV_CLIMB_TAU = 2.5;           // slow climb EMA behind the pitch target

let ctx = null;

export let fpvSmoothedPitch = null;
let fpvSmoothedPitchAtMs = 0;
export let fpvLookOffset = { bearing: 0, pitch: 0, until: 0, atMs: 0 };
let fpvLookDrag = null;          // active FPV look pointer drag
let fpvPinchLastDist = null;     // last two-finger distance while FPV pinching
let fpvUserZoomOffset = 0;       // user zoom folded on top of the solved zoom
let fpvSmoothedZoom = null;
let fpvSmoothedZoomAtMs = 0;
let fpvLastZoomApplied = null;   // hysteresis anchor for solver zoom jitter
let fpvSmoothClimb = null;       // slow climb EMA behind the FPV pitch target
let fpvSmoothClimbAtMs = 0;
let fpvBankRollDeg = null;       // smoothed bank angle applied as camera roll
let fpvBankRollAtMs = 0;
let fpvBankRateSmooth = null;    // pre-smoothed turn rate feeding the bank target
let fpvLastRollDeg = 0;          // roll actually applied last frame (HUD uses it)
const fpvTurnRateState = { rate: null, prevCourse: null, prevTsMs: null };
let fpvLookLatched = false;      // double-tap free look: offset latches, no spring-back
let fpvLastTapAtMs = 0;
let _hudAttLastMs = 0;

/** FPV is active and the 3D camera can actually be driven right now. */
export function fpvCameraApplicable() {
  const active = ctx.replayActive() ? !!ctx.replayFpvActive : !!ctx.followFpvActive;
  return active && ctx.map3dReady() && ctx.map3dActive() && !ctx.map3dPaused() && !!ctx.activeFollowAddress();
}

export function fpvCameraMode() {
  if (ctx.replayActive()) return ctx.replayFpvActive ? 'fpv' : ctx.replayChaseActive ? 'cc' : 'off';
  return ctx.followFpvActive ? 'fpv' : ctx.followChaseActive ? 'cc' : 'off';
}

export function syncMap3dGroundClamp() {
  try {
    const map3d = ctx.map3d();
    if (!map3d || typeof map3d.setCenterClampedToGround !== 'function') return;
    // FPV needs clamping off so its solved elevation (and thus the eye) sticks;
    // CC needs it off because chase passes its own terrain-riding elevation.
    // Plain follow and free browsing keep the ground rule. Globe has no planar
    // DEM, so it always keeps clamping.
    const wantClamped = fpvCameraMode() === 'off' || ctx.autoGlobeActive();
    if (map3d.__ognGroundClamped !== wantClamped) {
      map3d.__ognGroundClamped = wantClamped;
      map3d.setCenterClampedToGround(wantClamped);
    }
  } catch {}
}

/** Estimated eye position/altitude implied by a center+elevation+zoom+pitch+bearing
 *  camera (inverse of MapLibre's model). The probe keeps its own copy so the
 *  measuring instrument stays frozen while production code evolves. */
export function camEyeFromCenter(centerLat, centerLng, elevation, zoom, pitchDeg, bearingDeg) {
  // Cached per-frame viewport size: canvas.clientHeight is a forced layout read
  // and this runs per chase-corridor resample (~20/s) plus the below-shot guard.
  // The profile showed the prologue guard as the hottest line in the function.
  const h = ctx.s3dViewportSize().height;
  if (!(h > 0) || !Number.isFinite(zoom) || !Number.isFinite(elevation) || !Number.isFinite(pitchDeg)) return null;
  let fovDeg = 36.87; // MapLibre default vertical FOV
  try {
    const f = ctx.map3d()?.getVerticalFieldOfView?.();
    if (Number.isFinite(f) && f > 0) fovDeg = f;
  } catch {}
  const distPx = (0.5 / Math.tan((fovDeg * Math.PI / 180) / 2)) * h;
  const mpp = (40075016.686 * Math.max(0.01, Math.cos(centerLat * Math.PI / 180))) /
    (512 * Math.pow(2, Math.max(0, Math.min(24, zoom))));
  const distM = mpp * distPx;
  const pitchRad = pitchDeg * Math.PI / 180;
  const alt = elevation + distM * Math.cos(pitchRad);
  const horizM = distM * Math.sin(pitchRad);
  let lat = centerLat, lng = centerLng;
  if (horizM > 1 && Number.isFinite(bearingDeg)) {
    try {
      const back = ctx.stationRangePointKm(centerLat, centerLng, (bearingDeg + 180) % 360, horizM / 1000);
      if (back && Number.isFinite(back[0]) && Number.isFinite(back[1])) { lat = back[0]; lng = back[1]; }
    } catch {}
  }
  return { lat, lng, alt };
}

/** Fold a user zoom delta (wheel tick or pinch) into the FPV solved zoom. */
export function applyFpvZoomOffset(dz) {
  fpvUserZoomOffset = Math.max(FPV_ZOOM_OFFSET_MIN, Math.min(FPV_ZOOM_OFFSET_MAX, fpvUserZoomOffset + dz));
}

/** Reset the FPV-owned camera axes (chase/HUD resets stay with their owners). */
export function resetFpvState() {
  fpvSmoothedPitch = null;
  fpvSmoothedPitchAtMs = 0;
  fpvLookOffset = { bearing: 0, pitch: 0, until: 0, atMs: 0 };
  fpvLookDrag = null;
  fpvPinchLastDist = null;
  fpvUserZoomOffset = 0;
  fpvSmoothedZoom = null;
  fpvSmoothedZoomAtMs = 0;
  fpvLastZoomApplied = null;
  fpvSmoothClimb = null;
  fpvSmoothClimbAtMs = 0;
  fpvBankRollDeg = null;
  fpvBankRollAtMs = 0;
  fpvBankRateSmooth = null;
  fpvLastRollDeg = 0;
  fpvTurnRateState.rate = null;
  fpvTurnRateState.prevCourse = null;
  fpvTurnRateState.prevTsMs = null;
  fpvLookLatched = false;
  fpvLastTapAtMs = 0;
}

// Replay playback speed multiplies how fast the camera target moves in
// wall-clock time; scale the smoothing time constants so 8x replay does not
// leave the camera lagging behind the interpolated aircraft.
function fpvTauSec(base) {
  if (!ctx.replayActive()) return base;
  let speed = 1;
  try {
    const s = Number(ctx.replaySpeed());
    if (Number.isFinite(s) && s > 1) speed = s;
  } catch (_) {}
  return base / speed;
}

function smoothFpvPitch(target) {
  if (!Number.isFinite(target)) return FPV_PITCH;
  const t = Math.max(FPV_MIN_PITCH, Math.min(FPV_MAX_PITCH, target));
  const now = performance.now();
  if (!Number.isFinite(fpvSmoothedPitch)) {
    fpvSmoothedPitch = t;
    fpvSmoothedPitchAtMs = now;
    return t;
  }
  const dt = fpvSmoothedPitchAtMs ? Math.min(0.2, Math.max(0.016, (now - fpvSmoothedPitchAtMs) / 1000)) : 0.016;
  fpvSmoothedPitchAtMs = now;
  const delta = t - fpvSmoothedPitch;
  // Ignore sub-degree pitch noise and ease real changes over one shared time
  // constant (FPV_CAM_TAU, same as eye altitude and zoom) so a climb-rate step
  // at a fix cannot make one camera axis nod ahead of the others.
  if (Math.abs(delta) < 0.05) return fpvSmoothedPitch;
  fpvSmoothedPitch += delta * (1 - Math.exp(-dt / fpvTauSec(FPV_CAM_TAU)));
  return fpvSmoothedPitch;
}

// Zoom smoothing shares the pitch/eye-altitude time constant; the terrain
// solver otherwise re-derives zoom every frame and DEM tile changes read as
// vertical lurches.
function fpvSmoothZoom(target, dtSec = null) {
  if (!Number.isFinite(target)) return null;
  const now = performance.now();
  if (!Number.isFinite(fpvSmoothedZoom)) {
    fpvSmoothedZoom = target;
    fpvSmoothedZoomAtMs = now;
    return target;
  }
  const dt = Number.isFinite(dtSec) ? dtSec
    : Math.min(0.2, Math.max(0.016, (now - fpvSmoothedZoomAtMs) / 1000));
  fpvSmoothedZoomAtMs = now;
  const delta = target - fpvSmoothedZoom;
  if (Math.abs(delta) < 0.01) return fpvSmoothedZoom;
  fpvSmoothedZoom += delta * (1 - Math.exp(-dt / fpvTauSec(FPV_CAM_TAU)));
  return fpvSmoothedZoom;
}

// --- FPV input gestures -----------------------------------------------------
// dragPan and touchZoomRotate are disabled in FPV, so these own the gestures.
// The camera follow keeps running - the offset is relative, so the glance
// renders live.
const fpvGestureUiHit = (e) => {
  const t = e.target;
  return !!(t && typeof t.closest === 'function' && t.closest('#watchHud, .maplibregl-ctrl'));
};
export function fpvLookStart(e) {
  if (!fpvCameraApplicable() || ctx.measureMode()) return;
  if (fpvGestureUiHit(e)) return;
  const mouse = e.pointerType === 'mouse';
  if (mouse && e.button !== 0) return; // right button = native rotate
  if ((e.touches && e.touches.length > 1) || (typeof e.isPrimary === 'boolean' && !e.isPrimary)) {
    fpvLookDrag = null; // second finger: pinch takes over
    return;
  }
  // Touchstart fires after pointerdown for the same touch; keep the drag
  // the pointer handler already created.
  if (fpvLookDrag && typeof e.pointerId !== 'number') return;
  if (fpvLookDrag && fpvLookDrag.id !== e.pointerId) { fpvLookDrag = null; return; }
  fpvLookDrag = {
    id: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastY: e.clientY,
    moved: false,
    touch: !mouse
  };
  fpvLookOffset.until = Date.now() + FPV_LOOK_HOLD_MS;
}
export function fpvLookMove(e) {
  if (!fpvLookDrag || e.pointerId !== fpvLookDrag.id) return;
  if (!fpvCameraApplicable()) { fpvLookDrag = null; return; }
  if (e.touches && e.touches.length > 1) { fpvLookDrag = null; fpvPinchLastDist = null; return; }
  const dx = e.clientX - fpvLookDrag.lastX;
  const dy = e.clientY - fpvLookDrag.lastY;
  if (!dx && !dy) return;
  if (!fpvLookDrag.moved && Math.hypot(e.clientX - fpvLookDrag.startX, e.clientY - fpvLookDrag.startY) < 3) return;
  fpvLookDrag.moved = true;
  fpvLookDrag.lastX = e.clientX;
  fpvLookDrag.lastY = e.clientY;
  fpvLookOffset.bearing = Math.max(-FPV_LOOK_BEARING_MAX, Math.min(FPV_LOOK_BEARING_MAX, fpvLookOffset.bearing - dx * FPV_LOOK_BEARING_PER_PX));
  fpvLookOffset.pitch = Math.max(FPV_LOOK_PITCH_MIN, Math.min(FPV_LOOK_PITCH_MAX, fpvLookOffset.pitch - dy * FPV_LOOK_PITCH_PER_PX));
  fpvLookOffset.until = Date.now() + FPV_LOOK_HOLD_MS;
  if (typeof e.preventDefault === 'function') e.preventDefault();
  if (typeof e.stopPropagation === 'function') e.stopPropagation();
}
export function fpvLookEnd(e) {
  if (!fpvLookDrag) return;
  if (e && e.pointerId !== undefined && e.pointerId !== fpvLookDrag.id) return;
  const wasTap = !fpvLookDrag.moved;
  fpvLookDrag = null;
  if (wasTap) {
    // Double-tap latches free look: the offset stays where dragged until a
    // second double-tap unlatches and springs back onto course.
    const nowMs = Date.now();
    if (nowMs - (fpvLastTapAtMs || 0) < 350) {
      fpvLookLatched = !fpvLookLatched;
      fpvLastTapAtMs = 0;
      if (!fpvLookLatched) fpvLookOffset.until = nowMs + FPV_LOOK_SPRING_DELAY_MS;
    } else {
      fpvLastTapAtMs = nowMs;
    }
    return;
  }
  // Spring back: after the grace window applyFpvCamera eases the residual
  // offset to zero instead of snapping the bearing back onto course.
  fpvLookOffset.until = Date.now() + FPV_LOOK_SPRING_DELAY_MS;
}
// FPV pinch zoom: touchZoomRotate is disabled in FPV, so fold the pinch
// into the same user zoom offset the wheel uses. Uses raw touch events for
// the full multi-touch distance.
export function fpvPinchMove(e) {
  if (!fpvCameraApplicable()) { fpvPinchLastDist = null; return; }
  if (fpvGestureUiHit(e)) return;
  if (!e.touches || e.touches.length !== 2) { fpvPinchLastDist = null; return; }
  const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  if (Number.isFinite(fpvPinchLastDist) && fpvPinchLastDist > 0 && d > 0) {
    applyFpvZoomOffset(Math.log2(d / fpvPinchLastDist));
    if (typeof e.preventDefault === 'function') e.preventDefault();
  }
  fpvPinchLastDist = d;
}
export function fpvEndPinch() { fpvPinchLastDist = null; }

// --- FPV solving ------------------------------------------------------------
/** Ground speed (m/s) of the followed aircraft, replay or live, for the lift margin. */
export function focusSpeedMs() {
  if (ctx.replayActive()) {
    const pos = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
    if (pos && Number.isFinite(pos.speed)) return pos.speed; // already m/s
    const p = ctx.replayPoints().find(x => x.id === ctx.replayFollowAddress());
    const s = Number(p?.speed);
    return Number.isFinite(s) ? s / 3.6 : null;
  }
  if (!ctx.followedAddress()) return null;
  const a = ctx.aircraft().find(x => x.address === ctx.followedAddress());
  const s = Number(a?.speed);
  return Number.isFinite(s) ? s / 3.6 : null;
}

export function fpvPitchForFocus() {
  const speed = focusSpeedMs();
  let climb = ctx.focusClimbRate();
  // Glide angle is a slow quantity; instantaneous climb steps at fixes used to
  // pitch the camera even with smoothing. Replay gets a time-weighted average
  // over the last few seconds of flight time, live gets an EMA.
  if (ctx.replayActive()) {
    const avg = ctx.replayClimbAverage(ctx.replayTsMs(), 3000);
    if (Number.isFinite(avg)) climb = avg;
  } else {
    const now = performance.now();
    if (Number.isFinite(climb)) {
      if (!Number.isFinite(fpvSmoothClimb)) {
        fpvSmoothClimb = climb;
        fpvSmoothClimbAtMs = now;
      } else {
        const dt = Math.min(1, Math.max(0.016, (now - (fpvSmoothClimbAtMs || now)) / 1000));
        fpvSmoothClimbAtMs = now;
        fpvSmoothClimb += (climb - fpvSmoothClimb) * (1 - Math.exp(-dt / FPV_CLIMB_TAU));
      }
      climb = fpvSmoothClimb;
    }
  }
  // View depression below the horizon: 5° in level cruise, bounded to ±8° of
  // glide-angle coupling with the swapped pairing - climbing eases the view
  // toward the horizon and sinking steepens it. Note MapLibre's hard 85°
  // pitch cap (5° below horizon), so the climb side saturates at the level
  // view while the glide side gets the full swing.
  let depression = 5;
  if (Number.isFinite(climb) && Number.isFinite(speed) && speed > 2) {
    const climbDeg = Math.atan2(climb, speed) * 180 / Math.PI;
    depression -= Math.max(-8, Math.min(8, climbDeg));
  }
  return smoothFpvPitch(90 - depression);
}

/** Turn rate (deg/s, positive = right) for the FPV bank indicator. */
function fpvTurnRateNow() {
  if (ctx.replayActive()) {
    const c = ctx.replayCourseSmoothed();
    if (!Number.isFinite(c)) return null;
    const st = fpvTurnRateState;
    const ts = ctx.replayTsMs();
    if (!Number.isFinite(st.prevCourse) || !Number.isFinite(st.prevTsMs) || !Number.isFinite(ts)) {
      st.prevCourse = c;
      st.prevTsMs = ts;
      return Number.isFinite(st.rate) ? st.rate : null;
    }
    const d = ((c - st.prevCourse + 540) % 360) - 180;
    const dtSec = (ts - st.prevTsMs) / 1000;
    st.prevCourse = c;
    st.prevTsMs = ts;
    if (dtSec > 0.02) st.rate = d / dtSec;
    return Number.isFinite(st.rate) ? st.rate : null;
  }
  const followed = ctx.followedAddress();
  const s = (ctx.liveFollowSmooth() && ctx.liveFollowSmooth().addr === ctx.canonicalAddress(followed)) ? ctx.liveFollowSmooth() : null;
  // Bank must reflect the pilot's sustained turn, i.e. the feed-forward rate
  // from packet course deltas. turnRateDps additionally carries steering
  // (our extrapolation correcting itself) and fed the roll a closed loop that
  // made the horizon vibrate while banking.
  const feed = s?.tFeedTurnDps;
  if (Number.isFinite(feed)) {
    // The feed is only refreshed by packets; fade it out over a gap instead
    // of holding the last turn's bank forever.
    const ageMs = Number.isFinite(s.lastPacketMs) ? Math.max(0, ctx.serverNow() - s.lastPacketMs) : 0;
    return ageMs <= 6000 ? feed : feed * Math.max(0, 1 - (ageMs - 6000) / 6000);
  }
  const r = s?.turnRateDps;
  return Number.isFinite(r) ? r : null;
}

/**
 * Smoothed bank angle for the camera roll. A right turn (positive rate) banks
 * right: the horizon rotates counterclockwise on screen, which is a negative
 * MapLibre roll. Flip the sign if a MapLibre build rolls the other way.
 */
function fpvBankRoll() {
  const rate = fpvTurnRateNow();
  const now = performance.now();
  // Pre-smooth the rate (tau 1.2 s) ahead of the bank output smoothing
  // (tau 1.0 s): packet course-delta spikes at sparse coverage otherwise
  // step straight into the target and shiver through the horizon.
  const dtR = Math.min(0.2, Math.max(0.016, ((now - (fpvBankRollAtMs || now)) / 1000)));
  if (Number.isFinite(rate)) {
    fpvBankRateSmooth = fpvBankRateSmooth == null
      ? rate
      : fpvBankRateSmooth + (rate - fpvBankRateSmooth) * (1 - Math.exp(-dtR / 1.2));
  } else {
    fpvBankRateSmooth = fpvBankRateSmooth == null ? 0 : fpvBankRateSmooth * Math.exp(-dtR / 1.2);
  }
  const effRate = fpvBankRateSmooth;
  const target = Number.isFinite(effRate)
    ? Math.max(-FPV_BANK_MAX_DEG, Math.min(FPV_BANK_MAX_DEG, effRate * FPV_BANK_FACTOR))
    : 0;
  if (!Number.isFinite(fpvBankRollDeg)) {
    fpvBankRollDeg = target;
    fpvBankRollAtMs = now;
    fpvLastRollDeg = target;
    return target;
  }
  const dt = Math.min(0.2, Math.max(0.016, (now - fpvBankRollAtMs) / 1000));
  fpvBankRollAtMs = now;
  fpvBankRollDeg += (target - fpvBankRollDeg) * (1 - Math.exp(-dt / FPV_BANK_TAU));
  if (Math.abs(fpvBankRollDeg) < 0.05) fpvBankRollDeg = 0;
  fpvLastRollDeg = fpvBankRollDeg;
  return fpvBankRollDeg;
}

// Attitude reference in the HUD: horizon line banks with the roll and shifts
// with pitch, like a minimal artificial-horizon ball. Runs at ~10 Hz.
export function syncFpvAttitude(force) {
  const horizon = document.getElementById('hudAttHorizon');
  const wrap = document.getElementById('hudAtt');
  if (!horizon || !wrap) return;
  const active = (ctx.replayActive() ? ctx.replayFpvActive : ctx.followFpvActive) && ctx.map3dReady() && ctx.map3dActive() && !ctx.map3dPaused();
  wrap.hidden = !active;
  if (!active) return;
  const now = performance.now();
  if (!force && now - _hudAttLastMs < 100) return;
  _hudAttLastMs = now;
  const pitchNow = Number(ctx.map3d().getPitch?.()) || FPV_PITCH;
  // Nose down (steeper camera pitch) raises the horizon on the indicator.
  const dy = Math.max(-12, Math.min(12, (pitchNow - FPV_PITCH) * 0.9));
  const roll = Number.isFinite(fpvLastRollDeg) ? fpvLastRollDeg : 0;
  const tf = `rotate(${(-roll).toFixed(1)} 18 18) translate(0 ${(-dy).toFixed(1)})`;
  if (horizon.getAttribute('transform') !== tf) horizon.setAttribute('transform', tf);
}

export function fpvStandardCameraForEye(eyeLat, eyeLng, eyeAlt, bearing, pitch) {
  const map3d = ctx.map3d();
  if (!map3d) return null;
  const canvas = map3d.getCanvas?.();
  const heightPx = canvas?.clientHeight || canvas?.height || 0;
  if (!(heightPx > 0)) return null;
  const pitchDeg = Math.max(0, Math.min(85, Number(pitch) || 0));
  const pitchRad = pitchDeg * Math.PI / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  if (!(cosP > 0.05)) return null;
  const halfFovTan = Math.tan(Math.atan(3 / 4)); // 0.75, MapLibre default vertical FOV
  const cameraToCenterDistancePx = (0.5 / halfFovTan) * heightPx;

  let centerLat = eyeLat, centerLng = s3dWrapLon(eyeLng), targetElev = 0;
  for (let i = 0; i < 2; i++) {
    const ground = ctx.rawTerrainMaxM(centerLng, centerLat);
    targetElev = Number.isFinite(ground) ? ground : 0;
    let cameraToCenterM = (eyeAlt - targetElev) / cosP;
    if (!Number.isFinite(cameraToCenterM) || cameraToCenterM < 10) cameraToCenterM = 10;
    const horizM = cameraToCenterM * sinP;
    const shifted = ctx.stationRangePointKm(eyeLat, eyeLng, bearing, horizM / 1000);
    if (shifted && Number.isFinite(shifted[0]) && Number.isFinite(shifted[1])) {
      centerLat = shifted[0];
      centerLng = s3dWrapLon(shifted[1]);
    }
  }
  const ground = ctx.rawTerrainMaxM(centerLng, centerLat);
  targetElev = Number.isFinite(ground) ? ground : 0;
  let cameraToCenterM = (eyeAlt - targetElev) / cosP;
  if (!Number.isFinite(cameraToCenterM) || cameraToCenterM < 10) cameraToCenterM = 10;
  const metersPerPixel = cameraToCenterM / cameraToCenterDistancePx;
  const cosLat = Math.max(0.01, Math.cos(centerLat * Math.PI / 180));
  const zoom = Math.log2(40075016.686 * cosLat / (512 * Math.max(1e-6, metersPerPixel)));
  if (!Number.isFinite(zoom)) return null;
  // elevation is the plane the zoom was solved against; the caller must pass it
  // with the camera update or MapLibre's ground rule substitutes the DEM under
  // the center and the reconstructed eye leaves the flight path.
  return { center: [centerLng, centerLat], zoom: Math.max(0, Math.min(24, zoom)), pitch: pitchDeg, bearing: ((Number(bearing) || 0) + 360) % 360, elevation: targetElev };
}

export function applyFpvCamera(lat, lon, alt, opts = {}) {
  const map3d = ctx.map3d();
  if (!ctx.map3dReady() || !ctx.map3dActive() || ctx.map3dPaused() || !map3d) return false;
  // Idempotent per-frame: guarantees the clamp state matches the mode even if
  // it was entered before the 3D map existed or something else touched it.
  syncMap3dGroundClamp();
  const course = ctx.replayActive() ? (ctx.replayCourseSmoothed() ?? ctx.focusCourseRaw()) : ctx.focusCourseRaw();
  const fallbackBearing = Number(map3d.getBearing?.()) || 0;
  const bearing = Number.isFinite(course) ? ctx.smoothChaseBearing(course) : (Number.isFinite(ctx.chaseSmoothedBearing) ? ctx.chaseSmoothedBearing : fallbackBearing);
  if (Number.isFinite(bearing)) ctx.chaseSmoothedBearing = ((bearing % 360) + 360) % 360;
  // Look-around handling: while the gesture is live the offset applies as held
  // (a double-tap latches free look); after release the residual offset decays
  // smoothly to zero (spring-back) instead of snapping, which used to jerk the
  // camera back onto course.
  const now = performance.now();
  if (fpvLookDrag) fpvLookOffset.until = Date.now() + FPV_LOOK_HOLD_MS;
  const lookHeld = fpvLookLatched || Date.now() < (fpvLookOffset.until || 0);
  if (!lookHeld && (Math.abs(fpvLookOffset.bearing) > 0.2 || Math.abs(fpvLookOffset.pitch) > 0.05)) {
    const dt = Math.min(0.2, Math.max(0.016, (now - (fpvLookOffset.atMs || now)) / 1000));
    const k = 1 - Math.exp(-dt / FPV_LOOK_TAU);
    fpvLookOffset.bearing *= (1 - k);
    fpvLookOffset.pitch *= (1 - k);
  }
  if (Math.abs(fpvLookOffset.bearing) < 0.05) fpvLookOffset.bearing = 0;
  if (Math.abs(fpvLookOffset.pitch) < 0.05) fpvLookOffset.pitch = 0;
  fpvLookOffset.atMs = now;
  const lookBearing = Number(fpvLookOffset.bearing) || 0;
  const lookPitch = Number(fpvLookOffset.pitch) || 0;
  const lookFree = Math.abs(lookBearing) > 0.01 || Math.abs(lookPitch) > 0.01;
  // A look offset widens the pitch band so the pilot can glance up/down past
  // the normal glide-angle pitch; without one the band stays as tuned.
  const pitchMin = lookFree ? FPV_LOOK_FREE_PITCH_MIN : FPV_MIN_PITCH;
  const pitchMax = lookFree ? FPV_LOOK_FREE_PITCH_MAX : FPV_MAX_PITCH;
  let pitch = Math.max(pitchMin, Math.min(pitchMax, fpvPitchForFocus() + lookPitch));
  const finalBearing = ((Number(bearing) || 0) + lookBearing + 360) % 360;
  const roll = fpvBankRoll();
  if (opts.force) fpvUserZoomOffset = 0; // explicit recenter/mode set resets the user zoom
  const duration = opts.force ? 350 : 0;
  // Per-frame updates go through jumpTo: pitch, zoom, eye altitude, bearing and
  // roll are all smoothed upstream with one shared time constant, so the ease
  // that used to filter solver jitter now only adds lag. Explicit recenters and
  // mode entries keep a short ease for a smooth transition.
  const animate = opts.animate !== false;
  const easeEntry = animate && !!opts.force;
  const minZoom = Number(map3d.getMinZoom?.());
  const maxZoom = Number(map3d.getMaxZoom?.());
  const clampZoom = z => {
    let v = z;
    if (Number.isFinite(minZoom)) v = Math.max(minZoom, v);
    if (Number.isFinite(maxZoom)) v = Math.min(maxZoom, v);
    return Math.max(0, Math.min(24, v));
  };
  // Zoom pipeline: the terrain-solved zoom is hysteresis-held against sub-band
  // DEM drift and passed through the shared smoothing, then the user offset
  // (wheel/pinch) is added raw so manual zoom feels instant, like CC.
  const fpvZoomOf = solvedZoom => {
    let base = Number.isFinite(solvedZoom) ? solvedZoom : FPV_ZOOM;
    if (Number.isFinite(fpvLastZoomApplied) && Math.abs(base - fpvLastZoomApplied) < FPV_ZOOM_DEADBAND) {
      base = fpvLastZoomApplied;
    } else {
      base = fpvSmoothZoom(base) ?? base;
    }
    fpvLastZoomApplied = base;
    return clampZoom(base + fpvUserZoomOffset);
  };

  // Globe projection has no planar DEM terrain; skip DEM checks and center
  // directly on the aircraft.
  if (ctx.autoGlobeActive()) {
    const camOpts = { center: [s3dWrapLon(lon), lat], zoom: fpvZoomOf(Number(map3d.getZoom?.()) || FPV_ZOOM), pitch, bearing: finalBearing, roll };
    if (easeEntry) map3d.easeTo({ ...camOpts, duration });
    else map3d.jumpTo(camOpts);
    syncFpvAttitude();
    return true;
  }

  const hudAltKey = `${ctx.replayActive() ? 'r' : 'l'}:fpv:${ctx.replayActive() ? (ctx.replayFollowAddress() || '') : (ctx.followedAddress() || '')}`;
  const rawEyeAlt = Number.isFinite(alt)
    ? Number(alt) + FPV_EYE_ABOVE_M
    : ((ctx.s3dTerrainFootprintMaxM(lon, lat) ?? 0) + FPV_EYE_ABOVE_M);
  // Eye altitude stays exactly on the aircraft's reported altitude (+ the eye
  // offset) - no terrain clearance lift. The camera may pass through terrain
  // when the flight goes low; that is the honest view of the flight path.
  // No second smoothing here: the followed pose altitude (sm.alt) is already
  // eased via corrAltM, and re-smoothing only for the eye made the model bob
  // vertically against the eye on every altitude step.
  const eyeAlt = ctx.smoothCameraAltitude(hudAltKey, rawEyeAlt, 0);

  const lookAheadM = FPV_LOOK_AHEAD_M;

  // MapLibre v6: compute camera options from eye position + rotation.
  if (typeof map3d.calculateCameraOptionsFromCameraLngLatAltRotation === 'function') {
    try {
      const cam = map3d.calculateCameraOptionsFromCameraLngLatAltRotation([s3dWrapLon(lon), lat], eyeAlt, finalBearing, pitch, roll);
      if (cam && cam.center && Number.isFinite(cam.zoom)) {
        const camOpts = { center: cam.center, zoom: fpvZoomOf(cam.zoom), pitch: cam.pitch, bearing: cam.bearing, roll };
        if (Number.isFinite(cam.elevation)) camOpts.elevation = cam.elevation;
        if (easeEntry) map3d.easeTo({ ...camOpts, duration });
        else {
          map3d.jumpTo(camOpts);
          camProbeNote('fpv', {
            eyeLat: lat, eyeLng: s3dWrapLon(lon), eyeAlt,
            zoom: camOpts.zoom, pitch: camOpts.pitch, bearing: camOpts.bearing,
            elevation: Number.isFinite(cam.elevation) ? cam.elevation : null,
            centerLat: cam.center[1], centerLng: cam.center[0]
          });
        }
        syncFpvAttitude();
        return true;
      }
    } catch (e) {}
  }

  // Fallback: compute standard camera center/zoom from the same camera model.
  const fpvCam = fpvStandardCameraForEye(lat, lon, eyeAlt, finalBearing, pitch);
  if (fpvCam) {
    const camOpts = { center: fpvCam.center, zoom: fpvZoomOf(fpvCam.zoom), pitch: fpvCam.pitch, bearing: fpvCam.bearing, roll };
    if (Number.isFinite(fpvCam.elevation)) camOpts.elevation = fpvCam.elevation;
    if (easeEntry) map3d.easeTo({ ...camOpts, duration });
    else {
      map3d.jumpTo(camOpts);
      camProbeNote('fpv-fb', {
        eyeLat: lat, eyeLng: s3dWrapLon(lon), eyeAlt,
        zoom: camOpts.zoom, pitch: camOpts.pitch, bearing: camOpts.bearing,
        elevation: Number.isFinite(fpvCam.elevation) ? fpvCam.elevation : null,
        centerLat: fpvCam.center[1], centerLng: fpvCam.center[0]
      });
    }
    syncFpvAttitude();
    return true;
  }
  const ahead = ctx.stationRangePointKm(lat, lon, finalBearing, Math.min(0.12, lookAheadM / 10000));
  const center = [s3dWrapLon(ahead[1]), ahead[0]];
  const lastResort = { center, zoom: fpvZoomOf(FPV_ZOOM), pitch, bearing: finalBearing, roll };
  if (easeEntry) map3d.easeTo({ ...lastResort, duration });
  else map3d.jumpTo(lastResort);
  syncFpvAttitude();
  return true;
}

export function initCamera(c) { ctx = c; }

// --- Chase elevation and the camera-terrain probe -------------------------
const CC_TERRAIN_MARGIN_M = 25;         // base clearance above the corridor max
const CC_TERRAIN_MARGIN_SPEED_S = 1.5;  // + this many seconds of ground speed
const CC_TERRAIN_ATTACK_TAU_S = 2.0;    // exponential attack: clears any crest demand in ~2× this
const CC_TERRAIN_DECAY_MPS = 10;        // sink back after the crest, plus a
const CC_TERRAIN_DECAY_LIFT_RATE = 0.05;// proportional term so big lifts settle
const CC_TERRAIN_MAX_LIFT_M = 1800;     // covers big-relief crossings (lift is bounded by the terrain the drone's own path crosses)
const CC_TERRAIN_CORRIDOR_MS = 48;      // corridor re-sample cadence (replay-speed scaled)
const CC_TERRAIN_CORRIDOR_STEPS = 6;    // samples along the drone-eye → lead line
const CC_TERRAIN_LOOKAHEAD_S = 8;       // forward probe beyond the lead point
const CC_DEM_SMOOTH_TAU_S = 2.0;        // eased base-DEM term: short tau made the view ride every terrain bump (vertical wobble)
// Replay-speed scaling lets the camera keep up at high playback rates, but it
// also lets per-frame terrain-sampling noise straight through (the corridor max
// is spiky as the lead point sweeps). Cap that scaling and add a fixed wall-time
// output filter: crest anticipation lives in the forward probe + margin, not in
// a zero-lag output.
const CC_DEM_SMOOTH_SCALE_MAX = 8;
const CC_ELEV_OUTPUT_TAU_S = 0.1;
// Deadband on the output stage: the corridor max (and therefore the target)
// dithers by a few metres as the lead point sweeps terrain samples, and a
// phone diag showed the applied elevation reversing direction ~20 times per
// minute (rev20 over a 122 m span). Sub-3 m dither must never move the eye -
// the lift's margin (25 m + speed) dwarfs it, so holding costs no clearance.
const CC_ELEV_OUTPUT_HOLD_M = 2.5;
// Cinematic damps the elevation channel harder: big pitch moves swing the
// implied eye altitude by kilometres, and the output filter + lift decay are
// what turn that into a visible hunt. Normal chase keeps the fast response.
const CC_ELEV_OUTPUT_TAU_CINE_S = 0.5;
const CC_TERRAIN_DECAY_CINE_SCALE = 0.3;
const CC_TERRAIN_TARGET_TAU_S = 1.5;    // low-pass on the corridor target
const CC_TERRAIN_HOLD_M = 8;            // hysteresis band: hold instead of hunting
let ccDemCenterSmooth = null;           // eased DEM at the lead point (m)
let ccDemCenterAtMs = 0;
let ccTerrainLift = 0;                  // current eased lift (m)
let ccTerrainLiftAtMs = 0;
let ccTerrainCorridorAtMs = 0;
let ccTerrainCorridorTarget = 0;
let ccTerrainTargetSmooth = null;       // low-passed corridor target (m)
let ccTerrainTargetAtMs = 0;
let ccTerrainCorridorMax = 0;           // last corridor sample max (probe telemetry)
let ccTerrainDemCenter = 0;              // last DEM at the lead point (probe telemetry)
let ccElevAtMs = 0;                     // output filter state
let ccElevSmooth = null;

/** Ground speed (m/s) of the followed aircraft, replay or live, for the lift margin. */
function ccFocusSpeedMs() {
  try {
    if (ctx.replayActive()) {
      const pos = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
      if (pos && Number.isFinite(pos.speed)) return Math.max(0, pos.speed);
    } else if (ctx.followedAddress()) {
      const a = ctx.findAircraftByAddress(ctx.followedAddress());
      if (a && Number.isFinite(a.speed)) return Math.max(0, a.speed);
    }
  } catch {}
  const v = focusSpeedMs();
  return Number.isFinite(v) ? Math.max(0, v) : 0;
}

/** Chase elevation = DEM at the lead point + anticipatory slew-limited lift over
 *  the swept corridor (drone eye → lead point). Pure feed-forward on the
 *  elevation channel: no closed loop on the rendered pose, so it cannot
 *  oscillate the way the old CC pitch-lift did. */
export function ccChaseElevation(dest, orientation) {
  try {
    if (!ctx.map3d()) return null;
    const zoom = ctx.map3d().getZoom();
    const pitchDeg = Number.isFinite(orientation?.pitch) ? orientation.pitch : Number(ctx.map3d().getPitch());
    const bearing = Number.isFinite(orientation?.bearing) ? orientation.bearing : Number(ctx.map3d().getBearing());
    const demCenter = ctx.rawTerrainMaxM(dest.lng, dest.lat);
    if (!Number.isFinite(demCenter)) {
      // No DEM under the lead point yet: hold the current elevation. Passing
      // nothing would freeze stale state once tiles load, because clamping is
      // off during chase.
      const cur = ctx.map3d().getCenterElevation?.();
      return Number.isFinite(cur) ? cur : null;
    }
    const now = performance.now();
    const speedScale = ctx.replayActive() ? Math.max(1, ctx.replaySpeed()) : 1;
    // Smooth the base DEM term as well: returning raw demCenter made the eye
    // altitude jump tick-to-tick as the lead point swept terrain samples
    // (fastest in turns, where the lead point sweeps laterally) — visible as
    // whole-view shaking despite the slew-smoothed lift on top.
    const dtDem = Math.min(0.4, Math.max(0.016, (now - (ccDemCenterAtMs || now)) / 1000));
    ccDemCenterAtMs = now;
    const smoothScale = Math.min(speedScale, CC_DEM_SMOOTH_SCALE_MAX);
    if (ccDemCenterSmooth == null || !Number.isFinite(ccDemCenterSmooth)) ccDemCenterSmooth = demCenter;
    else ccDemCenterSmooth += (demCenter - ccDemCenterSmooth) * (1 - Math.exp(-dtDem * smoothScale / CC_DEM_SMOOTH_TAU_S));
    const demCenterSmooth = ccDemCenterSmooth;
    if (now - ccTerrainCorridorAtMs >= CC_TERRAIN_CORRIDOR_MS / speedScale) {
      ccTerrainCorridorAtMs = now;
      const eye = camEyeFromCenter(dest.lat, dest.lng, demCenterSmooth, zoom, pitchDeg, bearing);
      let corridorMax = demCenterSmooth;
      if (eye) {
        // Dense samples along the drone-eye → lead line: the 3-point corridor
        // could step over a narrow crest and the guard popped on first
        // contact (post-P1.0 probe: 69 corrected frames at the ridge).
        const dLng = ((dest.lng - eye.lng + 540) % 360) - 180;
        for (let i = 0; i <= CC_TERRAIN_CORRIDOR_STEPS; i++) {
          const f = i / CC_TERRAIN_CORRIDOR_STEPS;
          const y = eye.lat + (dest.lat - eye.lat) * f;
          const x = s3dWrapLon(eye.lng + dLng * f);
          const e = ctx.rawTerrainMaxM(x, y);
          if (Number.isFinite(e) && e > corridorMax) corridorMax = e;
        }
        // Forward probe beyond the lead point: terrain the drone is about to
        // cross, so the lift starts rising before the corridor reaches it.
        const spd = ccFocusSpeedMs();
        if (spd > 1 && Number.isFinite(bearing)) {
          try {
            const ahead = ctx.stationRangePointKm(dest.lat, dest.lng, bearing, (spd * CC_TERRAIN_LOOKAHEAD_S) / 1000);
            if (ahead && Number.isFinite(ahead[0]) && Number.isFinite(ahead[1])) {
              const e = ctx.rawTerrainMaxM(ahead[1], ahead[0]);
              if (Number.isFinite(e) && e > corridorMax) corridorMax = e;
            }
          } catch {}
        }
        // Speed-aware margin also covers the guard's near-clipping-plane trigger,
        // which fires before the eye itself is below the surface.
        const margin = CC_TERRAIN_MARGIN_M + spd * CC_TERRAIN_MARGIN_SPEED_S;
        const naturalEyeAlt = eye.alt;
        ccTerrainCorridorMax = corridorMax;
        const rawTarget = Math.min(CC_TERRAIN_MAX_LIFT_M, Math.max(0, corridorMax + margin - naturalEyeAlt));
        // The corridor max steps as the swept line crosses ridges; chasing the
        // raw target made the lift (and the whole view) hunt around it.
        const tdt = Math.min(0.5, Math.max(0.016, (now - (ccTerrainTargetAtMs || now)) / 1000));
        ccTerrainTargetAtMs = now;
        ccTerrainTargetSmooth = ccTerrainTargetSmooth == null || !Number.isFinite(ccTerrainTargetSmooth)
          ? rawTarget
          : ccTerrainTargetSmooth + (rawTarget - ccTerrainTargetSmooth) * (1 - Math.exp(-tdt / CC_TERRAIN_TARGET_TAU_S));
        ccTerrainCorridorTarget = ccTerrainTargetSmooth;
      } else {
        ccTerrainCorridorTarget = 0;
      }
      ccTerrainDemCenter = demCenterSmooth;
    }
    // Slew toward the corridor target. Attack is exponential (time-constant):
    // a big crest demand clears in ~CC_TERRAIN_ATTACK_TAU_S regardless of its
    // size while small bumps stay gentle — the fixed-rate version could not
    // climb 1400 m in the ~10 s a big wall gives (probe: lift lagged tgt by
    // 700 m at the crest). Decay keeps the rate + proportional form so a big
    // post-crest lift settles as a glide. Replay playback scales both. The dt
    // clamp must cover the real chase tick cadence (~0.25-0.33 s) or it
    // silently throttles the slew.
    const dt = Math.min(0.4, Math.max(0.016, (now - (ccTerrainLiftAtMs || now)) / 1000));
    ccTerrainLiftAtMs = now;
    const deficit = ccTerrainCorridorTarget - ccTerrainLift;
    // Hysteresis: inside the hold band do nothing, so small target wobble can
    // no longer flip the lift between attack and decay every couple of ticks.
    if (deficit > CC_TERRAIN_HOLD_M) {
      ccTerrainLift += deficit * (1 - Math.exp(-dt * speedScale / CC_TERRAIN_ATTACK_TAU_S));
    } else if (deficit < -CC_TERRAIN_HOLD_M) {
      const decayScale = ctx.cinematicMode() ? CC_TERRAIN_DECAY_CINE_SCALE : 1;
      const rate = (CC_TERRAIN_DECAY_MPS + CC_TERRAIN_DECAY_LIFT_RATE * ccTerrainLift) * speedScale * decayScale;
      const step = Math.max(0, rate) * dt;
      ccTerrainLift += Math.max(-step, Math.min(step, deficit));
    }
    if (Math.abs(ccTerrainLift) < 0.05) ccTerrainLift = 0;
    const targetElev = demCenterSmooth + ccTerrainLift;
    // Fixed wall-time output filter (not speed-scaled): kills the residual
    // frame-to-frame steps while lagging the target by at most ~tau.
    const dtOut = Math.min(0.4, Math.max(0.008, (now - (ccElevAtMs || now)) / 1000));
    ccElevAtMs = now;
    if (!Number.isFinite(ccElevSmooth)) ccElevSmooth = targetElev;
    else if (Math.abs(targetElev - ccElevSmooth) > CC_ELEV_OUTPUT_HOLD_M) {
      ccElevSmooth += (targetElev - ccElevSmooth) * (1 - Math.exp(-dtOut / (ctx.cinematicMode() ? CC_ELEV_OUTPUT_TAU_CINE_S : CC_ELEV_OUTPUT_TAU_S)));
    }
    if (Math.abs(ccElevSmooth - targetElev) < 0.05) ccElevSmooth = targetElev;
    return ccElevSmooth;
  } catch { return null; }
}

// --- Camera–terrain interaction probe (diagnostics only; no behavior change) ---
// Per FPV/CC camera frame, records the camera update the app requests vs the
// camera MapLibre actually renders (read back immediately after each jumpTo),
// plus the DEM under the rendered eye. MapLibre v6's camera–terrain collision
// ("raise") re-solves pitch and zoom when it finds the camera inside loaded
// terrain — if it engages here, the rendered zoom/pitch differ from the request
// and the rendered eye sits at/above the DEM while the requested eye was below.
// Console: __OGN_CAM_PROBE.dump() · .log · .reset()
const camProbe = (() => {
  const MAX_ENTRIES = 240;
  const buf = [];
  const stats = {
    frames: 0, byKind: {},
    corrected: 0, correctedReqBelow: 0,
    reqBelow: 0, actBelow: 0,
    maxDZoom: 0, maxDPitch: 0, maxDElev: 0,
    minClearanceM: Infinity, maxLiftM: 0
  };
  let tick = 0;
  const TOL_ZOOM = 0.01, TOL_PITCH = 0.05;
  // Diagnostic only: recording costs a DEM query + canvas layout read per
  // camera frame, so it stays off unless enabled for a session
  // (localStorage 'ogn_cam_probe' = '1', then reload).
  let enabled = false;
  try { enabled = localStorage.getItem('ogn_cam_probe') === '1'; } catch (_) {}

  // Inverse of MapLibre's center/zoom/pitch camera model: pixel distance from
  // camera to center, in meters at the center's latitude.
  function camDistM(centerLat, zoom) {
    const canvas = ctx.map3d()?.getCanvas?.();
    const h = canvas?.clientHeight || canvas?.height || 0;
    if (!(h > 0) || !Number.isFinite(zoom)) return null;
    let fovDeg = 36.87; // MapLibre default vertical FOV
    try {
      const f = ctx.map3d()?.getVerticalFieldOfView?.();
      if (Number.isFinite(f) && f > 0) fovDeg = f;
    } catch {}
    const distPx = (0.5 / Math.tan((fovDeg * Math.PI / 180) / 2)) * h;
    const mpp = (40075016.686 * Math.max(0.01, Math.cos(centerLat * Math.PI / 180))) /
      (512 * Math.pow(2, Math.max(0, Math.min(24, zoom))));
    return mpp * distPx;
  }

  /** Estimated eye position/altitude implied by a center+elevation+zoom+pitch+bearing camera. */
  function eyeFromCenter(centerLat, centerLng, elevation, zoom, pitchDeg, bearingDeg) {
    const distM = camDistM(centerLat, zoom);
    if (!Number.isFinite(distM) || !Number.isFinite(elevation) || !Number.isFinite(pitchDeg)) return null;
    const alt = elevation + distM * Math.cos(pitchDeg * Math.PI / 180);
    const horizM = distM * Math.sin(pitchDeg * Math.PI / 180);
    let lat = centerLat, lng = centerLng;
    if (horizM > 1 && Number.isFinite(bearingDeg)) {
      try {
        const back = ctx.stationRangePointKm(centerLat, centerLng, (bearingDeg + 180) % 360, horizM / 1000);
        if (back && Number.isFinite(back[0]) && Number.isFinite(back[1])) { lat = back[0]; lng = back[1]; }
      } catch {}
    }
    return { lat, lng, alt };
  }

  function note(kind, req) {
    try {
      if (!enabled) return;
      if (!ctx.map3d() || !ctx.map3dReady() || !ctx.map3dActive()) return;
      stats.frames++;
      stats.byKind[kind] = (stats.byKind[kind] || 0) + 1;

      // Rendered camera, read back immediately after the update. These getters
      // return MapLibre's rendered state, i.e. including any terrain correction.
      const c = ctx.map3d().getCenter();
      const elevRaw = ctx.map3d().getCenterElevation?.();
      const act = {
        centerLat: c.lat, centerLng: c.lng,
        elev: Number.isFinite(elevRaw) ? elevRaw : null,
        zoom: ctx.map3d().getZoom(), pitch: ctx.map3d().getPitch(), bearing: ctx.map3d().getBearing()
      };
      const actEye = eyeFromCenter(act.centerLat, act.centerLng, act.elev, act.zoom, act.pitch, act.bearing);
      // Requested eye: exact for FPV callers, estimated for center-based (CC) ones.
      const reqEye = (req && Number.isFinite(req.eyeLat) && Number.isFinite(req.eyeLng) && Number.isFinite(req.eyeAlt))
        ? { lat: req.eyeLat, lng: req.eyeLng, alt: req.eyeAlt }
        : (req && eyeFromCenter(req.centerLat, req.centerLng, req.elevation, req.zoom, req.pitch, req.bearing));

      // DEM under the rendered eye, from MapLibre's own terrain (read-only).
      const terrM = actEye ? ctx.rawTerrainMaxM(actEye.lng, actEye.lat) : null;
      const dZoom = req && Number.isFinite(req.zoom) ? act.zoom - req.zoom : 0;
      const dPitch = req && Number.isFinite(req.pitch) ? act.pitch - req.pitch : 0;
      const dElev = req && Number.isFinite(req.elevation) && act.elev != null ? act.elev - req.elevation : 0;
      const corrected = Math.abs(dZoom) > TOL_ZOOM || Math.abs(dPitch) > TOL_PITCH;
      const reqBelow = !!(actEye && reqEye && Number.isFinite(terrM) && reqEye.alt < terrM);
      const actBelow = !!(actEye && Number.isFinite(terrM) && actEye.alt < terrM);
      const clearance = (actEye && Number.isFinite(terrM)) ? actEye.alt - terrM : null;
      const lift = (actEye && reqEye) ? actEye.alt - reqEye.alt : null;

      if (corrected) {
        stats.corrected++;
        if (reqBelow) stats.correctedReqBelow++;
        stats.maxDZoom = Math.max(stats.maxDZoom, Math.abs(dZoom));
        stats.maxDPitch = Math.max(stats.maxDPitch, Math.abs(dPitch));
      }
      if (reqBelow) stats.reqBelow++;
      if (actBelow) stats.actBelow++;
      if (Number.isFinite(dElev)) stats.maxDElev = Math.max(stats.maxDElev, Math.abs(dElev));
      if (Number.isFinite(clearance)) stats.minClearanceM = Math.min(stats.minClearanceM, clearance);
      if (Number.isFinite(lift) && lift > stats.maxLiftM) stats.maxLiftM = lift;

      tick++;
      if (corrected || reqBelow || actBelow || (tick % 30) === 0) {
        const ctrl = kind === 'cc' ? {
          lift: Math.round(ccTerrainLift),
          tgt: Math.round(ccTerrainCorridorTarget),
          corr: Number.isFinite(ccTerrainCorridorMax) ? Math.round(ccTerrainCorridorMax) : null,
          demc: Number.isFinite(ccTerrainDemCenter) ? Math.round(ccTerrainDemCenter) : null
        } : null;
        buf.push({
          t: Math.round(performance.now()), kind,
          reqEyeAlt: reqEye ? Math.round(reqEye.alt) : null,
          actEyeAlt: actEye ? Math.round(actEye.alt) : null,
          terrM: Number.isFinite(terrM) ? Math.round(terrM) : null,
          dZoom: +dZoom.toFixed(3), dPitch: +dPitch.toFixed(2), dElev: Number.isFinite(dElev) ? Math.round(dElev) : null,
          clearanceM: clearance != null ? Math.round(clearance) : null,
          ...(ctrl || {}),
          flags: [corrected ? 'corrected' : '', reqBelow ? 'reqBelow' : '', actBelow ? 'ACT_BELOW' : ''].filter(Boolean).join(',')
        });
        while (buf.length > MAX_ENTRIES) buf.shift();
      }
    } catch (_) { /* diagnostics must never disturb the camera */ }
  }

  function dump() {
    const s = stats;
    const out = {
      frames: s.frames,
      byKind: s.byKind,
      corrections: { total: s.corrected, whileReqBelow: s.correctedReqBelow, maxDZoom: +s.maxDZoom.toFixed(3), maxDPitch: +s.maxDPitch.toFixed(2), maxDElev: Math.round(s.maxDElev) },
      terrain: { reqBelowFrames: s.reqBelow, renderedBelowFrames: s.actBelow, minClearanceM: Number.isFinite(s.minClearanceM) ? Math.round(s.minClearanceM) : null, maxLiftM: Math.round(s.maxLiftM) },
      reading: s.correctedReqBelow > 0
        ? 'MapLibre RAISED the camera on frames whose requested eye was below the DEM — terrain collision is active on this path.'
        : (s.corrected > 0
          ? 'MapLibre corrected some frames (guard engaged) — inspect .log entries for terrain correlation.'
          : (s.actBelow > 0
            ? 'Rendered eye went below the DEM with NO correction — pass-through / blind-spot territory.'
            : (s.frames > 0
              ? 'Healthy: no corrections fired and the rendered eye never went below the DEM.'
              : 'No camera frames recorded yet — engage FPV or chase and re-dump.'))),
      last: buf.slice(-24)
    };
    try { console.log('[camProbe]', out); } catch {}
    return out;
  }

  function reset() {
    buf.length = 0;
    stats.frames = 0; stats.byKind = {};
    stats.corrected = 0; stats.correctedReqBelow = 0;
    stats.reqBelow = 0; stats.actBelow = 0;
    stats.maxDZoom = 0; stats.maxDPitch = 0; stats.maxDElev = 0;
    stats.minClearanceM = Infinity; stats.maxLiftM = 0;
  }

  const handle = { note, dump, reset, enabled, get log() { return buf; } };
  try { Object.defineProperty(globalThis, '__OGN_CAM_PROBE', { value: handle, configurable: true }); } catch {}
  return handle;
})();
export function camProbeNote(kind, req) { try { camProbe.note(kind, req); } catch {} }

/** Drop the chase terrain-lift filter state on a camera mode change. */
export function resetChaseTerrainState() {
  ccDemCenterSmooth = null;
  ccDemCenterAtMs = 0;
  ccTerrainLift = 0;
  ccTerrainLiftAtMs = 0;
  ccTerrainCorridorAtMs = 0;
  ccTerrainCorridorTarget = 0;
  ccTerrainTargetSmooth = null;
  ccTerrainTargetAtMs = 0;
  ccTerrainCorridorMax = 0;
  ccTerrainDemCenter = 0;
  ccElevAtMs = 0;
  ccElevSmooth = null;
}
