// FPV camera application: look-around/zoom state, eye solving, pitch/bank
// smoothing, attitude HUD and the MapLibre camera updates. Extracted from
// app.js Dec 20 2026. initCamera(ctx) receives getters for app-owned state
// (and accessors for the G-bridged variables replay.js writes); FPV-local
// state lives here and is exported back for the rest of the app and the G
// bridge.

import { s3dWrapLon, bearingDeg } from './geo.js';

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
// Bank/roll (STL pattern): roll from the heading change over a 1 s window,
// heavily damped (delta/64, cap 11.25 deg, deadband + reversal zero below) so
// the FPV horizon stays near level through thermals instead of coupling to
// every turn-rate wiggle (previous: 0.6 deg roll per deg/s, cap 25 deg).
const FPV_BANK_DELTA_WINDOW_S = 1.0;
const FPV_ROLL_MAX_DEG = 11.25;
const FPV_ROLL_DEADBAND_DEG = 2.0;   // course-delta (deg) below which no roll is applied
const FPV_BANK_TAU = 1.0;
const FPV_ROLL_DIVISOR = 64;   // deg of course-delta per deg of roll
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
let fpvBankPrevRateSmooth = null; // previous sample's smoothed rate (reversal detection)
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

// --- Climb framing guard --------------------------------------------------
// The chase aims at a GROUND point with a shot/base pitch: the subject's
// ALTITUDE never enters the aim, so a sustained climb walks it out of the
// frame top - worst at replay speed, where an hour of climb passes in two
// minutes of playback (user video Dec 22 2026). MapLibre cannot look above
// the horizon, so flatten the pitch toward the horizon first and, only once
// that is not enough, ease the aim elevation up toward the subject. Targets
// are recomputed from raw geometry each apply but the STATE persists across
// applies and moves at bounded rates: a clamp recomputed from scratch every
// frame never accumulates (the documented framing-guard lesson).
const CLIMB_GUARD_SAFE_DEG = 14;      // subject kept this far inside the view axis
const CLIMB_GUARD_FLOOR_PITCH = 8;    // never flatten past this (horizon grazing)
const CLIMB_GUARD_CUT_UP_DEG_S = 30;  // flatten rate while the subject is out
const CLIMB_GUARD_CUT_DOWN_DEG_S = 6; // relax rate once it is back inside
const CLIMB_GUARD_LIFT_UP_M_S = 200;  // aim-lift engage rate
const CLIMB_GUARD_LIFT_DOWN_M_S = 40; // aim-lift release rate
const CLIMB_GUARD_LIFT_CAP_M = 2500;  // never chase a subject farther than this
let climbGuardCutDeg = 0, climbGuardLiftM = 0, climbGuardAtMs = 0;
let cineEyeLiftM = 0, cineEyeLiftAtMs = 0;  // subject-relative eye lift (see eye-lift lever below)
let cineEyeLiftWantSmooth = 0;  // smoothed want target (prevents lift/solver feedback oscillation)
let cineZoomSmooth = null, cineZoomSmoothAtMs = 0;  // eased applied zoom (see dolly zoom below)
let cineTrimAppliedDeg = null, cineTrimAppliedAtMs = 0;  // slewed applied frame trim (see cineTrimSlewStep)
let cineBelowElevSmooth = null, cineBelowElevAtMs = 0;  // smoothed below-shot centre elevation (see below-shot block)
let cineApplySmoothBearing = null, cineApplySmoothPitch = null, cineApplySmoothElev = null, cineApplySmoothAtMs = 0;  // final applied slew limiter state
// Last centre elevation WE applied (jumpTo/easeTo). MapLibre's
// getCenterElevation() stays frozen at its pre-clamp-off value while
// setCenterClampedToGround(false) is active (probe Dec 25 2026: pinned at
// 4714 m over 100 samples while requested elevation ranged 4474-6771 m),
// so Ec consumers must read this tracked value, falling back to the getter
// only before the first tracked apply.
let lastAppliedCenterElevationM = null;
export function lastAppliedCenterElevation() { return lastAppliedCenterElevationM; }
/** One rate-limited step of the climb guard. `thetaDeg` is the subject's
 *  angle BELOW the horizon seen from the eye (negative = above it), `dvM` how
 *  far the subject is above the eye, `horizM` their horizontal distance. */
export function climbFrameStep(prev, inp) {
  const st = { cut: Math.max(0, Number(prev?.cut) || 0), lift: Math.max(0, Number(prev?.lift) || 0) };
  const dtS = Math.max(0, Math.min(0.25, Number(inp?.dtS) || 0));
  const pitch = Number(inp?.pitch);
  const theta = Number(inp?.thetaDeg);
  if (!(dtS > 0) || !Number.isFinite(pitch) || !Number.isFinite(theta)) return st;
  const safe = Number.isFinite(inp.safeDeg) ? inp.safeDeg : CLIMB_GUARD_SAFE_DEG;
  const floor = Math.min(pitch, Number.isFinite(inp.floorDeg) ? inp.floorDeg : CLIMB_GUARD_FLOOR_PITCH);
  const horizM = Math.max(1, Number(inp?.horizM) || 0);
  const dvM = Math.max(0, Number(inp?.dvM) || 0);
  const liftCapM = Math.max(500, Number(inp?.capM) || CLIMB_GUARD_LIFT_CAP_M);
  const move = (v, target, up, down) => v + Math.max(-down * dtS, Math.min(up * dtS, target - v));
  // Flatten until the subject sits inside the safe band above the view axis
  // (axis `pitch` below the horizon, subject `theta`; safe needs pitch-theta<=safe).
  const cutTarget = Math.max(0, Math.min(pitch - floor, pitch - theta - safe));
  st.cut = move(st.cut, cutTarget, CLIMB_GUARD_CUT_UP_DEG_S, CLIMB_GUARD_CUT_DOWN_DEG_S);
  // Still outside after the flatten? Raise the aim toward the subject: the eye
  // rises 1:1 with the centre elevation, so the lift putting the subject on the
  // safe edge is dv + horiz*tan(pitch - cut - safe).
  const gapWithCut = pitch - st.cut - theta - safe;
  let liftTarget = 0;
  if (gapWithCut > 0 && dvM > 0) {
    const wantRad = Math.max(-80, Math.min(80, pitch - st.cut - safe)) * Math.PI / 180;
    liftTarget = Math.max(0, Math.min(Math.min(dvM, liftCapM), dvM + horizM * Math.tan(wantRad)));
  }
  st.lift = move(st.lift, liftTarget, CLIMB_GUARD_LIFT_UP_M_S, CLIMB_GUARD_LIFT_DOWN_M_S);
  return st;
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
  fpvBankPrevRateSmooth = null;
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
// Replay-cine desired course (Task 7): the enriched multi-segment course at
// the playhead when available, else the chase follower's output (held-value
// semantics preserved by the caller on null).
export function cineDesiredCourse(enrichedCourse, fallbackCourse) {
  if (Number.isFinite(enrichedCourse)) return enrichedCourse;
  return Number.isFinite(fallbackCourse) ? fallbackCourse : null;
}

// STL FPV roll: heading delta over the window / 64 (deg), capped ±11.25 deg,
// zero inside the ±11.25 deg deadband and on turn-direction reversal.
export function fpvRollForTurn(turnRateDegS, courseDeltaDeg, prevTurnRateDegS = null) {
  if (!Number.isFinite(courseDeltaDeg) || Math.abs(courseDeltaDeg) <= FPV_ROLL_DEADBAND_DEG) return 0;
  if (Number.isFinite(prevTurnRateDegS) && prevTurnRateDegS !== 0 &&
      Number.isFinite(turnRateDegS) && Math.sign(turnRateDegS) !== Math.sign(prevTurnRateDegS)) return 0;
  return Math.max(-FPV_ROLL_MAX_DEG, Math.min(FPV_ROLL_MAX_DEG, courseDeltaDeg / FPV_ROLL_DIVISOR));
}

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
  const prevRate = fpvBankPrevRateSmooth;
  fpvBankPrevRateSmooth = effRate;
  const target = Number.isFinite(effRate)
    ? fpvRollForTurn(effRate, effRate * FPV_BANK_DELTA_WINDOW_S, prevRate)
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
        if (Number.isFinite(camOpts.elevation)) lastAppliedCenterElevationM = camOpts.elevation;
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
    if (Number.isFinite(camOpts.elevation)) lastAppliedCenterElevationM = camOpts.elevation;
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
const CC_TERRAIN_CORRIDOR_MS = 280;     // corridor re-sample cadence (replay-speed scaled); slew-smoothing bridges gaps
const CC_TERRAIN_CORRIDOR_STEPS = 4;    // samples along the drone-eye → lead line (coarse is enough with margin + smoothing)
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
let ccTerrainSamplePos = null;           // last (lat,lng) a corridor sample was taken for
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
    const now = performance.now();
    const speedScale = ctx.replayActive() ? Math.max(1, ctx.replaySpeed()) : 1;
    // Camera-safety terrain read: single DEM sample (not the 5-sample marker
    // footprint) to keep the cine/follow RAF loop cheap on mobile. Cached per
    // quantized coord inside s3dQueryTerrainElevation; fall back to rawTerrainMaxM.
    const terrainAt = (lng, lat) => {
      const e = typeof ctx.rawTerrainElevation === 'function' ? ctx.rawTerrainElevation(lng, lat) : null;
      return Number.isFinite(e) ? e : (typeof ctx.rawTerrainMaxM === 'function' ? ctx.rawTerrainMaxM(lng, lat) : null);
    };
    // Throttle terrain measurement (demCenter + corridor) — the per-frame slew
    // smoothing below bridges gaps, so this doesn't jolt the camera. Resample on a
    // fixed cadence (much cheaper than the old per-frame/48ms cadence); force an
    // immediate resample when we have no sample yet.
    const interval = CC_TERRAIN_CORRIDOR_MS / Math.max(1, speedScale);
    const due = !ccTerrainCorridorAtMs || (now - ccTerrainCorridorAtMs >= interval);
    const force = !ccTerrainSamplePos;
    let demCenterSmooth = Number.isFinite(ccDemCenterSmooth) ? ccDemCenterSmooth : null;
    if (due || force) {
      ccTerrainCorridorAtMs = now;
      ccTerrainSamplePos = { lat: dest.lat, lng: dest.lng };
      const demCenter = terrainAt(dest.lng, dest.lat);
      if (Number.isFinite(demCenter)) {
        const zoom = ctx.map3d().getZoom();
        const pitchDeg = Number.isFinite(orientation?.pitch) ? orientation.pitch : Number(ctx.map3d().getPitch());
        const bearing = Number.isFinite(orientation?.bearing) ? orientation.bearing : Number(ctx.map3d().getBearing());
        // Smooth the base DEM term: raw demCenter jumps as the lead point sweeps
        // terrain samples (fastest in turns) — visible as whole-view shaking.
        const dtDem = Math.min(0.6, Math.max(0.016, (now - (ccDemCenterAtMs || now)) / 1000));
        ccDemCenterAtMs = now;
        const smoothScale = Math.min(speedScale, CC_DEM_SMOOTH_SCALE_MAX);
        if (ccDemCenterSmooth == null || !Number.isFinite(ccDemCenterSmooth)) ccDemCenterSmooth = demCenter;
        else ccDemCenterSmooth += (demCenter - ccDemCenterSmooth) * (1 - Math.exp(-dtDem * smoothScale / CC_DEM_SMOOTH_TAU_S));
        demCenterSmooth = ccDemCenterSmooth;
        const eye = camEyeFromCenter(dest.lat, dest.lng, demCenterSmooth, zoom, pitchDeg, bearing);
        let corridorMax = demCenterSmooth;
        if (eye) {
          // Coarse samples along the drone-eye → lead line (corridor max) with a
          // conservative margin; keeps mountain clearance without per-frame query storms.
          const dLng = ((dest.lng - eye.lng + 540) % 360) - 180;
          for (let i = 0; i <= CC_TERRAIN_CORRIDOR_STEPS; i++) {
            const f = i / CC_TERRAIN_CORRIDOR_STEPS;
            const y = eye.lat + (dest.lat - eye.lat) * f;
            const x = s3dWrapLon(eye.lng + dLng * f);
            const e = terrainAt(x, y);
            if (Number.isFinite(e) && e > corridorMax) corridorMax = e;
          }
          // Forward probe beyond the lead point: terrain the drone is about to
          // cross, so the lift starts rising before the corridor reaches it.
          const spd = ccFocusSpeedMs();
          if (spd > 1 && Number.isFinite(bearing)) {
            try {
              const ahead = ctx.stationRangePointKm(dest.lat, dest.lng, bearing, (spd * CC_TERRAIN_LOOKAHEAD_S) / 1000);
              if (ahead && Number.isFinite(ahead[0]) && Number.isFinite(ahead[1])) {
                const e = terrainAt(ahead[1], ahead[0]);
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
          const tdt = Math.min(0.8, Math.max(0.016, (now - (ccTerrainTargetAtMs || now)) / 1000));
          ccTerrainTargetAtMs = now;
          ccTerrainTargetSmooth = ccTerrainTargetSmooth == null || !Number.isFinite(ccTerrainTargetSmooth)
            ? rawTarget
            : ccTerrainTargetSmooth + (rawTarget - ccTerrainTargetSmooth) * (1 - Math.exp(-tdt / CC_TERRAIN_TARGET_TAU_S));
          ccTerrainCorridorTarget = ccTerrainTargetSmooth;
        } else {
          ccTerrainCorridorTarget = 0;
        }
        ccTerrainDemCenter = demCenterSmooth;
      } else {
        // No DEM under lead point yet: hold current elevation.
        const cur = lastAppliedCenterElevationM ?? ctx.map3d().getCenterElevation?.();
        if (!Number.isFinite(ccDemCenterSmooth) && Number.isFinite(cur)) ccDemCenterSmooth = cur;
        if (Number.isFinite(ccDemCenterSmooth)) demCenterSmooth = ccDemCenterSmooth;
      }
    }
    // No terrain sample yet at all: hold current elevation.
    if (!Number.isFinite(ccDemCenterSmooth)) {
      const cur = lastAppliedCenterElevationM ?? ctx.map3d().getCenterElevation?.();
      return Number.isFinite(cur) ? cur : null;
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
  ccTerrainSamplePos = null;
  ccTerrainCorridorTarget = 0;
  ccTerrainTargetSmooth = null;
  ccTerrainTargetAtMs = 0;
  ccTerrainCorridorMax = 0;
  ccTerrainDemCenter = 0;
  ccElevAtMs = 0;
  ccElevSmooth = null;
}

// Follow camera: the follow/chase camera hub, framing zoom, chase pitch and
// terrain handling, and the smooth live-follow loop. Extracted from app.js Dec
// 21 2026. Live state stays in app.js and is reached through followCtx accessors.

let followCtx = null;

function followFramingRadiusM(addr) {
  const a = followCtx.replayActive()
    ? (followCtx.replayPoints().find(x => x.id === (addr || followCtx.replayFollowAddress())) || null)
    : (followCtx.findAircraftByAddress(addr || followCtx.followedAddress()) || null);
  const speedKmh = Number(a?.speed ?? a?.gs);
  const speedMps = Number.isFinite(speedKmh) ? Math.max(0, speedKmh / 3.6) : NaN;
  const type = typeof followCtx.getResolvedType === 'function' ? followCtx.getResolvedType(a || {}) : Number(a?.type);
  let minR = 1500, maxR = 10000, fallback = 4000;
  if (type === 7 || type === 20 || type === 6) { minR = 1200; maxR = 4500; fallback = 2200; } // paraglider/hang glider/bircom
  else if (type === 1) { minR = 2500; maxR = 8000; fallback = 4500; } // glider
  else if (type === 9) { minR = 5000; maxR = 18000; fallback = 9000; } // jet
  else if (type === 2 || type === 3 || type === 5 || type === 8) { minR = 3000; maxR = 12000; fallback = 6000; } // powered/helicopter
  if (Number.isFinite(speedMps) && speedMps > 0.5) return Math.max(minR, Math.min(maxR, speedMps * 45));
  return fallback;
}
function followFramingZoom2D(lat, addr) {
  if (Number.isFinite(followCtx.followPreferredZoom2D())) {
    return Math.max(followCtx.FOLLOW_FRAME_MIN_ZOOM_2D(), Math.min(followCtx.FOLLOW_FRAME_MAX_ZOOM_2D(), followCtx.followPreferredZoom2D()));
  }
  const container = followCtx.map()?.getContainer?.();
  const w = container?.clientWidth || 0, h = container?.clientHeight || 0;
  const minDim = Math.max(200, Math.min(w || 800, h || 600));
  const radiusM = followFramingRadiusM(addr);
  const targetPx = minDim * followCtx.FOLLOW_FRAME_RATIO() * 0.5; // radius in px
  const cosLat = Math.max(0.2, Math.cos((Number(lat) || 0) * Math.PI / 180));
  const metersPerPixelNeeded = radiusM / Math.max(80, targetPx);
  const z = Math.log2((156543.03392 * cosLat) / metersPerPixelNeeded);
  return Math.max(followCtx.FOLLOW_FRAME_MIN_ZOOM_2D(), Math.min(followCtx.FOLLOW_FRAME_MAX_ZOOM_2D(), Math.round(z)));
}
function followFramingZoom3D(lat, addr) {
  if (Number.isFinite(followCtx.followPreferredZoom3D())) {
    return Math.max(followCtx.FOLLOW_FRAME_MIN_ZOOM_2D(), Math.min(18, followCtx.followPreferredZoom3D()));
  }
  return Math.max(followCtx.FOLLOW_FRAME_MIN_ZOOM_2D() + 1, Math.min(18, followFramingZoom2D(lat, addr) + 1));
}
function activeFollowAddress() {
  return followCtx.replayActive() ? followCtx.replayFollowAddress() : followCtx.followedAddress();
}
function followChasePitchTarget() {
  return followCtx.followChaseOverTerrain ? followCtx.REPLAY_CHASE_OVER_TERRAIN_PITCH() : (followCtx.followChaseBasePitch() || followCtx.REPLAY_CHASE_PITCH());
}
function syncChaseTerrainPitch() {
  followCtx.chaseTerrainPitchValue = null;
  followCtx.chaseTerrainPitchMode = null;
  followCtx.chaseTerrainClearSince = 0;
  if (followCtx.replayActive()) followCtx.replayChaseOverTerrain = false; else followCtx.followChaseOverTerrain = false;
  return followCtx.replayActive()
    ? (followCtx.replayChaseBasePitch() || followCtx.REPLAY_CHASE_PITCH())
    : (followCtx.followChaseBasePitch() || followCtx.REPLAY_CHASE_PITCH());
}
function smoothCameraAltitude(key, raw, tauSec = 0.9) {
  if (!Number.isFinite(raw)) {
    return Number.isFinite(followCtx.camAltSmooth().value) ? followCtx.camAltSmooth().value : raw;
  }
  // Replay altitude is already interpolated from fixes; use it verbatim.
  if (!(tauSec > 0)) {
    followCtx.camAltSmooth().key = key;
    followCtx.camAltSmooth().value = raw;
    followCtx.camAltSmooth().atMs = performance.now();
    return raw;
  }
  const now = performance.now();
  if (followCtx.camAltSmooth().key !== key || !Number.isFinite(followCtx.camAltSmooth().value)) {
    followCtx.camAltSmooth().key = key;
    followCtx.camAltSmooth().value = raw;
    followCtx.camAltSmooth().atMs = now;
    return raw;
  }
  const dt = Math.min(1.5, Math.max(0.016, (now - followCtx.camAltSmooth().atMs) / 1000));
  followCtx.camAltSmooth().atMs = now;
  const tau = Math.max(0.05, tauSec);
  followCtx.camAltSmooth().value += (raw - followCtx.camAltSmooth().value) * (1 - Math.exp(-dt / tau));
  return followCtx.camAltSmooth().value;
}
function pointOutsideFollowBand(lat, lon, alt = null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (followCtx.map3dReady() && followCtx.map3dActive()) {
    const { width, height } = followCtx.s3dViewportSize();
    if (width && height) {
      // Projected coordinates keep working after the marker element is hidden
      // off-screen, so Recenter and auto-recenter still see the edge crossing.
      // Fall back to ground projection when altitude-aware matrix is unavailable.
      const pt = followCtx.s3dProject3DPoint(lon, lat, alt)
        || followCtx.s3dProjectGroundPoint(lon, lat)
        || followCtx.map3d().project?.([lon, lat])
        || null;
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return true;
      return pt.x < width * followCtx.FOLLOW_EDGE_MARGIN() ||
        pt.x > width * (1 - followCtx.FOLLOW_EDGE_MARGIN()) ||
        pt.y < height * followCtx.FOLLOW_EDGE_MARGIN() ||
        pt.y > height * (1 - followCtx.FOLLOW_EDGE_MARGIN());
    }
  }
  const size = followCtx.map().getSize?.();
  if (!size || !size.x || !size.y) return false;
  const p = followCtx.map().latLngToContainerPoint(L.latLng(lat, lon));
  return p.x < size.x * followCtx.FOLLOW_EDGE_MARGIN() ||
    p.x > size.x * (1 - followCtx.FOLLOW_EDGE_MARGIN()) ||
    p.y < size.y * followCtx.FOLLOW_EDGE_MARGIN() ||
    p.y > size.y * (1 - followCtx.FOLLOW_EDGE_MARGIN());
}
function pauseFollowCentering() {
  if (!activeFollowAddress()) return;
  const cameraModeActive = followCtx.replayActive() ? (!!followCtx.replayChaseActive() || !!followCtx.replayFpvActive()) : ((!!followCtx.followChaseActive() || !!followCtx.followFpvActive()) && !!followCtx.followedAddress());
  const chaseActive = cameraModeActive;
  if (chaseActive) {
    // FPV look-around: the camera keeps updating while the user drags — the
    // look offset is relative to the aircraft course, so follow must stay live
    // for the glance to render. Only the alignment loop stops.
    const fpvOnly = followCtx.replayActive() ? !!followCtx.replayFpvActive() : !!followCtx.followFpvActive();
    if (fpvOnly) {
      stop3DFollowAlign();
      followCtx.syncRecenterButton();
      return;
    }
    // Chase keeps the aircraft in frame during the gesture by suppressing
    // camera updates, but preserve any user pan offset so manual look-around
    // persists across follow ticks until Recenter clears it.
    if (followCtx.replayPanEndTimer !== null) {
      clearTimeout(followCtx.replayPanEndTimer);
      followCtx.replayPanEndTimer = null;
    }
    if (!followCtx.replayPanGestureActive) {
      followCtx.replayPanStartPitch = Number(followCtx.map3d()?.getPitch?.());
      followCtx.replayPanStartZoom = Number(followCtx.map3d()?.getZoom?.());
      followCtx.replayPanGestureActive = true;
    }
    stop3DFollowAlign();
    return;
  }
  followCtx.beginReplayManualPan();
  if (followCtx.followCenteringPaused) return;
  followCtx.followCenteringPaused = true;
  stop3DFollowAlign();
  followCtx.syncRecenterButton();
}
function stop3DFollowAlign() {
  if (followCtx.follow3DAlignTimer !== null) clearTimeout(followCtx.follow3DAlignTimer);
  followCtx.follow3DAlignTimer = null;
  followCtx.follow3DAlignAddress = null;
  followCtx.follow3DAlignSteps = 0;
}
function align3DFollowedMarker(address) {
  followCtx.follow3DAlignTimer = null;
  if (followCtx.map3dPaused() || !followCtx.map3dReady() || !followCtx.map3dActive() || activeFollowAddress() !== address || followCtx.followCenteringPaused) {
    if (followCtx.follow3DAlignAddress === address) stop3DFollowAlign();
    return;
  }
  // Replay only corrects terrain projection during an edge-triggered pan. Once
  // the aircraft is back inside the band, stop instead of following it again.
  // Chase keeps aligning only in replay chase (legacy); for smooth chase camera,
  // skip continuous alignment and rely on eased center updates.
  const cameraModeActive = followCtx.replayActive() ? (!!followCtx.replayChaseActive() || !!followCtx.replayFpvActive()) : ((!!followCtx.followChaseActive() || !!followCtx.followFpvActive()) && !!followCtx.followedAddress());
  const chaseActive = cameraModeActive;
  if (chaseActive) {
    stop3DFollowAlign();
    followCtx.syncLeafletFrom3D();
    return;
  }
  if (followCtx.replayActive() && !followCtx.replayChaseActive() && !followCtx.replayFpvActive() && !followCtx.focusNearMapEdge()) {
    stop3DFollowAlign();
    followCtx.syncLeafletFrom3D();
    return;
  }
  const key = followCtx.replayActive() ? 'rfocus:active' : `live:${address}`;
  const item = followCtx.map3dDomMarkers().get(key);
  if (!item || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) {
    stop3DFollowAlign();
    return;
  }
  const alignPos = followCtx.s3dEffectiveMarkerPos(item);
  const pt = followCtx.s3dProject3DPoint(alignPos.lon, alignPos.lat, alignPos.alt, followCtx.s3dMarkerClearanceForItem(item), followCtx.s3dFpvLiftSkip(item));
  const { width, height } = followCtx.s3dViewportSize();
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !width || !height) {
    stop3DFollowAlign();
    return;
  }
  // Replay alignment lands on the lead point rather than the viewport centre.
  // Live follow keeps centring the aircraft exactly as before.
  const target = followCtx.replayActive()
    ? followCtx.replayLeadScreenTarget(followCtx.replayFocusCourse(), width, height, Number(followCtx.map3d().getBearing?.()) || 0)
    : { x: width / 2, y: height / 2 };
  const dx = pt.x - target.x;
  const dy = pt.y - target.y;
  // Damped corrections with a small dead zone: a full pan on every tick can
  // oscillate by a few pixels as MapLibre recalculates terrain elevation, which
  // is visible as camera shake during replay.
  if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) {
    stop3DFollowAlign();
    followCtx.syncLeafletFrom3D();
    return;
  }
  // Register the camera state this pan will reach so its moveend is ignored
  // without suppressing a real drag that ends during the same animation.
  let nextLng = null, nextLat = null;
  try {
    const c0 = followCtx.map3d().getCenter();
    const p0 = followCtx.map3d().project?.([c0.lng, c0.lat]);
    const ll = p0 && followCtx.map3d().unproject?.([p0.x + dx * 0.65, p0.y + dy * 0.65]);
    if (ll && Number.isFinite(ll.lng) && Number.isFinite(ll.lat)) {
      nextLng = followCtx.s3dWrapLon(ll.lng);
      nextLat = ll.lat;
    }
  } catch (err) {}
  followCtx.arm3DCameraStop(nextLng, nextLat, followCtx.map3d().getZoom(), nextLng === null);
  followCtx.map3d().panBy([dx * 0.65, dy * 0.65], { duration: 0 });
  if (++followCtx.follow3DAlignSteps >= 16) {
    stop3DFollowAlign();
    followCtx.syncLeafletFrom3D();
    return;
  }
  followCtx.follow3DAlignTimer = setTimeout(() => align3DFollowedMarker(address), 100);
}
function start3DFollowAlign(address, delay = 0) {
  if (followCtx.map3dPaused() || !followCtx.map3dReady() || !followCtx.map3dActive() || !address) return;
  if (followCtx.follow3DAlignAddress === address && followCtx.follow3DAlignTimer !== null) return;
  stop3DFollowAlign();
  followCtx.follow3DAlignAddress = address;
  followCtx.follow3DAlignTimer = setTimeout(() => align3DFollowedMarker(address), delay);
}
function unclusterFollowedMarker(address) {
  const m = followCtx.markers().get(address);
  if (!m || !followCtx.clusterGroup().hasLayer(m)) return;
  const parent = followCtx.clusterGroup().getVisibleParent(m);
  if (parent && parent !== m && typeof parent.spiderfy === 'function') parent.spiderfy();
}
function ensureFollowTrackSelected(address) {
  if (!address) return;
  if (followCtx.selectedTracks().has(address)) {
    if (followCtx.activeTrackAddress !== address) {
      followCtx.activeTrackAddress = address;
      followCtx.updateUrlHash();
    }
    // Re-sort immediately so the followed aircraft moves to the top.
    followCtx.render();
    return;
  }
  followCtx.toggleSelection(address, false);
}
// Single chase-start framing (Dec 31 2026 dedup): zoom
// REPLAY_CHASE_START_ZOOM, pitch REPLAY_CHASE_PITCH, Leaflet mirror at
// zoom-1, camera stops armed so the jump's moveends read as programmatic.
// Used by plain chase engagement (replay.js setFollowCameraMode /
// setReplayCameraMode 'cc', via the G bridge) and by cine entry framing in
// app.js. A finite bearingOverride wins (chase passes course / replay start
// bearing); otherwise the current bearing is kept. Returns false when the
// 3D map is not usable yet so deferred callers can retry.
export function jumpToChaseStartFraming(bearingOverride = null) {
  if (!followCtx.map3dReady() || !followCtx.map3dActive() || followCtx.map3dPaused() || !followCtx.map3d()) return false;
  const zoom = followCtx.REPLAY_CHASE_START_ZOOM();
  const bearing = bearingOverride != null && Number.isFinite(Number(bearingOverride))
    ? Number(bearingOverride)
    : (Number(followCtx.map3d().getBearing?.()) || 0);
  try {
    const before3D = followCtx.map3d().getCenter?.() || followCtx.map().getCenter();
    followCtx.arm3DCameraStop(before3D.lng, before3D.lat, zoom);
    followCtx.map3d().jumpTo({ zoom, pitch: followCtx.REPLAY_CHASE_PITCH(), bearing });
    const before2D = followCtx.map().getCenter();
    followCtx.armLeafletCameraStop(before2D.lat, before2D.lng, zoom - 1);
    followCtx.map().setZoom(zoom - 1, { animate: false });
  } catch (_) { return false; }
  return true;
}

// Full cc entry framing (canonical): identical sequence used by plain chase
// activation and cine activation. Sets chaseSmoothedBearing, performs the
// chase-start jump (when doJump is true and 3D map is ready), then centers
// on the followed subject. Bearing is normalized; a non-finite bearing leaves
// chaseSmoothedBearing null and lets the jump keep the current bearing.
export function applyChaseEntryFraming(bearingOverride = null, doJump = true) {
  const hasMap3d = followCtx.map3dReady() && followCtx.map3dActive();
  const bearing = bearingOverride != null && Number.isFinite(Number(bearingOverride))
    ? ((Number(bearingOverride) % 360) + 360) % 360
    : null;
  if (hasMap3d) followCtx.chaseSmoothedBearing = bearing;
  if (doJump && !hasMap3d) return false;
  // Surface a failed jump (paused/not-ready map makes jumpTo... return false)
  // so deferred cine callers can retry; centring still runs either way.
  const jumpOk = doJump ? jumpToChaseStartFraming(bearing) : true;
  centerOnFollowed(true, true, 0.35, true);
  return jumpOk;
}
function focusFollowedOnMap(address) {
  const a = followCtx.findAircraftByAddress(address);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  // Activation zoom: frame aircraft and surrounding context once; normal follow
  // preserves the user's zoom and only pans by edge band.
  followCtx.suppressFollowZoomSaveUntil = Date.now() + 800;
  const z2d = followFramingZoom2D(a.lat, address);
  followCtx.map().setView([a.lat, a.lon], z2d, { animate: false });
  unclusterFollowedMarker(address);
  // In 3D this also corrects the camera for the aircraft's rendered altitude.
  centerOnFollowed(true, false, 0, true, true);
  return true;
}
function liveFollowExtrapMaxAgeMs(a) {
  const type = typeof followCtx.getResolvedType === 'function' ? followCtx.getResolvedType(a || {}) : Number(a?.type);
  // Sparse-coverage regions (e.g. Namibia FLARM) routinely gap 15-30 s. At a
  // 10 s confidence limit the followed pose froze, then snapped on the next
  // packet — in FPV that reads as slide-back / hammer-forward. Dead-reckoning
  // through the gap (and easing the eventual correction) looks far better
  // than freezing, so gliders/unknowns get 30 s.
  if (type === 1) return 30000; // glider
  if (type === 7 || type === 20 || type === 6) return 12000; // paraglider/hang
  if (type === 9) return 8000; // jet
  if (type === 2 || type === 3 || type === 5 || type === 8) return 12000; // powered/heli/tow/drop
  return 30000;
}
function liveFollowTurnRateCap(a) {
  const type = typeof followCtx.getResolvedType === 'function' ? followCtx.getResolvedType(a || {}) : Number(a?.type);
  if (type === 1) return 25; // glider
  if (type === 7 || type === 20 || type === 6) return 35; // paraglider/hang can turn tight
  if (type === 3) return 40; // helicopter
  return 25;
}
function resetLiveFollowSmooth(addr) {
  followCtx.liveFollowSmooth = null;
  if (!addr) return;
  const a = followCtx.findAircraftByAddress(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  const nowMs = performance.now();
  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : followCtx.serverNow();
  const course = Number(a.course);
  const speedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  followCtx.liveFollowSmooth = {
    addr: followCtx.canonicalAddress(addr),
    lat: a.lat, lon: a.lon,
    alt: Number.isFinite(a.altitude) ? a.altitude : null,
    speedMps,
    courseDeg: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    climbMps: Number.isFinite(a.climb) ? a.climb : 0,
    turnRateDps: 0, tTurnRateDps: 0,
    lastPacketMs: pktMs,
    recvWallMs: followCtx.serverNow(),
    lastPacketLat: a.lat, lastPacketLon: a.lon,
    lastPacketAlt: Number.isFinite(a.altitude) ? a.altitude : null,
    lastPacketCourse: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    corrAlongM: 0, corrLateralM: 0, corrAltM: 0, confidence: 1,
    speedFactor: 1,
    targetLat: a.lat, targetLon: a.lon,
    tSpeedMps: speedMps, tClimbMps: Number.isFinite(a.climb) ? a.climb : 0,
    tCourseDeg: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    tFeedTurnDps: 0, tTurnRateDps: 0,
    lastStepMs: nowMs,
    packetCount: 1
  };
}
function stepLiveFollowSmooth(nowMs) {
  if (followCtx.replayActive() || !followCtx.followedAddress()) { followCtx.liveFollowSmooth = null; return null; }
  const addr = followCtx.canonicalAddress(followCtx.followedAddress());
  const a = followCtx.findAircraftByAddress(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return followCtx.liveFollowSmooth;

  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : 0;
  const pktLat = a.lat, pktLon = a.lon;
  const pktAlt = Number.isFinite(a.altitude) ? a.altitude : null;
  const pktCourse = Number.isFinite(a.course) ? ((a.course % 360) + 360) % 360 : null;
  const pktSpeedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  const pktClimbMps = Number.isFinite(a.climb) ? a.climb : 0;

  if (!followCtx.liveFollowSmooth || followCtx.liveFollowSmooth.addr !== addr) {
    resetLiveFollowSmooth(addr);
    return followCtx.liveFollowSmooth;
  }

  const s = followCtx.liveFollowSmooth;

  // New packet: update velocity/turn rate and correct display position.
  if (pktMs > (s.lastPacketMs || 0)) {
    const dtPkt = Math.max(0.5, (pktMs - (s.lastPacketMs || pktMs)) / 1000);
    // Teleport guard: an implausible jump on a fresh packet is bad data and
    // re-anchors. A jump after a genuine coverage gap is NOT: the catch-up
    // speed below closes it smoothly. The old guard ran before the glide and
    // reset the pose every time the lag crossed 5 km (the hammer).
    const jumpM = followCtx.distMeters(s.lat, s.lon, pktLat, pktLon);
    if (Number.isFinite(jumpM) && jumpM > 5000 && dtPkt < 15) {
      resetLiveFollowSmooth(addr);
      return followCtx.liveFollowSmooth;
    }
    if (s.lastPacketLat != null && dtPkt < 120) {
      if (Number.isFinite(s.lastPacketCourse) && Number.isFinite(pktCourse) && pktSpeedMps > 0.5) {
        let dCourse = ((pktCourse - s.lastPacketCourse + 540) % 360) - 180;
        const rawTurn = dCourse / dtPkt;
        const cap = liveFollowTurnRateCap(a);
        s.tFeedTurnDps = Math.max(-cap, Math.min(cap, rawTurn));
      } else {
        s.tFeedTurnDps = (s.tFeedTurnDps || 0) * 0.5;
      }
    } else {
      s.tFeedTurnDps = 0;
    }
    s.lastPacketMs = pktMs;
    s.recvWallMs = followCtx.serverNow();
    const altTarget = followCtx.smoothPacketAlt(s.pktAltSmooth, s.lastPacketAlt, pktAlt, s.pktAltDelta, s.lastPacketAlt2);
    s.pktAltSmooth = altTarget.smoothed;
    s.pktAltDelta = altTarget.delta ?? null;
    s.lastPacketAlt2 = s.lastPacketAlt;
    s.lastPacketLat = pktLat; s.lastPacketLon = pktLon; s.lastPacketAlt = pktAlt;
    s.lastPacketCourse = pktCourse;
    s.packetCount = (s.packetCount || 0) + 1;

    // Predict with the AIRCRAFT's own smoothed speed/course, never the display
    // state: feeding the corrected pose speed back into the target made the
    // target run away from the pose (grow-while-ahead loop).
    const kPkt = 1 - Math.exp(-dtPkt / 3);
    s.pktAgeMs = Math.max(0, followCtx.serverNow() - pktMs);
    if (!Number.isFinite(s.pktSpeedMps)) s.pktSpeedMps = pktSpeedMps;
    else s.pktSpeedMps += (pktSpeedMps - s.pktSpeedMps) * kPkt;
    if (!Number.isFinite(s.pktCourseDeg)) s.pktCourseDeg = pktCourse;
    else if (Number.isFinite(pktCourse)) s.pktCourseDeg = followCtx.s3dWrapLon(s.pktCourseDeg + followCtx.s3dWrapLon(pktCourse - s.pktCourseDeg) * kPkt);
    const maxAgeSec = liveFollowExtrapMaxAgeMs(a) / 1000;
    const ageSec = Math.max(0, (followCtx.serverNow() - pktMs) / 1000);
    let targetLat = pktLat, targetLon = pktLon, targetAlt = pktAlt;
    if (ageSec < maxAgeSec && s.pktSpeedMps > 0.5 && Number.isFinite(s.pktCourseDeg)) {
      const dist = s.pktSpeedMps * ageSec;
      const rad = s.pktCourseDeg * Math.PI / 180;
      targetLat = pktLat + (dist / 111320) * Math.cos(rad);
      targetLon = followCtx.s3dWrapLon(pktLon + (dist / (111320 * Math.max(0.2, Math.cos(pktLat * Math.PI / 180)))) * Math.sin(rad));
      // Keep the packet altitude as the target; climb is integrated per frame.
      // Extrapolating it over the underestimated packet age made the followed
      // marker rise and fall once per update.
    }
    s.targetLat = targetLat; s.targetLon = targetLon;
    s.targetCourseDeg = Number.isFinite(s.pktCourseDeg) ? s.pktCourseDeg : s.courseDeg;
    {
      const latM = 111320;
      const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
      const rad = (Number.isFinite(s.courseDeg) ? s.courseDeg : (Number.isFinite(pktCourse) ? pktCourse : 0)) * Math.PI / 180;
      const north = (targetLat - s.lat) * latM;
      const east = followCtx.s3dWrapLon(targetLon - s.lon) * lonM;
      // Signed seed, refreshed live against the advancing target below. A pose
      // ahead of the target must be able to slow down: the old max(0, …) clamp
      // could only speed up, so an overshoot never recovered.
      s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad) + east * Math.sin(rad)));
      s.corrLateralM = -north * Math.sin(rad) + east * Math.cos(rad);
      // Snap a null pose alt (follow started on an altitude-less packet) to
      // the first finite packet altitude; corrAltM alone would stay 0 and
      // the marker would render at the ground indefinitely.
      if (s.alt == null && altTarget.targetAlt != null) s.alt = altTarget.targetAlt;
      s.corrAltM = followCtx.altCorrectionM(s.alt, altTarget.targetAlt);
    }
  }

  // Store raw packet values as targets; the step loop eases toward them so the
  // dead-reckoning rate never jumps on a new packet.
  s.tSpeedMps = pktSpeedMps;
  s.tClimbMps = pktClimbMps;
  s.tCourseDeg = pktCourse;

  const dt = Math.max(0, Math.min(200, nowMs - (s.lastStepMs || nowMs))) / 1000;
  s.lastStepMs = nowMs;
  if (dt <= 0) return s;
  // The packet correction is not a snapshot to chase: advance the target with
  // the aircraft's own smoothed motion and re-measure the along error live.
  // Chasing a frozen target made the gap saw-tooth (close for a few seconds,
  // jump forward on the next packet) and the pose overshoot into the turn
  // controller. corrLateralM is not read: steering is the bearing loop.
  if (Number.isFinite(s.corrAltM) && s.corrAltM !== 0) {
    // Slower than the horizontal correction: at FPV's near-vertical pitch an
    // altitude step re-solves the zoom, so a fast ease reads as the whole
    // world surging. 2.5 s makes it a continuous climb instead.
    const k = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / 2500);
    s.alt += s.corrAltM * k; s.corrAltM *= (1 - k);
  }

  // Ease the dead-reckoning rate toward raw packet values.
  const vAlpha = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / followCtx.LIVE_CORRECTION_TAU_MS());
  if (Number.isFinite(s.tSpeedMps)) s.speedMps += (s.tSpeedMps - s.speedMps) * vAlpha;
  if (Number.isFinite(s.tClimbMps)) s.climbMps += (s.tClimbMps - s.climbMps) * vAlpha;
  if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;

  const eventAgeMs = Math.max(0, followCtx.serverNow() - (s.lastPacketMs || followCtx.serverNow()));
  // Delayed-feed packets (Flymaster play_delay) have a constant large event
  // age while arriving regularly: gate motion on receipt cadence instead.
  const recvAgeMs = Number.isFinite(s.recvWallMs) ? Math.max(0, followCtx.serverNow() - s.recvWallMs) : eventAgeMs;
  const ageMs = Math.min(eventAgeMs, recvAgeMs);
  const maxAge = liveFollowExtrapMaxAgeMs(a);
  const fadeMs = Math.min(1500, maxAge / 2);
  const targetConfidence = ageMs <= maxAge - fadeMs
    ? 1 : Math.max(0, (maxAge - ageMs) / fadeMs);
  s.confidence = Number.isFinite(s.confidence)
    ? s.confidence + (targetConfidence - s.confidence) * vAlpha : targetConfidence;
  const confidence = s.confidence;
  const motionFrozen = ageMs > maxAge * 3;
  // Visual staleness deferred to the seen-fresh window (3 min aircraft, 10 min
  // station/Bircom) so followed markers are not marked stale before 3 minutes
  // of silence. Motion still freezes at the existing cutoff.
  const seenFreshMs = (typeof followCtx.liveSeenDotFreshMs === 'function')
    ? followCtx.liveSeenDotFreshMs(a) : 180000;
  s.stale = ageMs > seenFreshMs;
  // Motion is NOT scaled by confidence: fading it made the pose fall behind the
  // aircraft and then lurch when a packet restored it (the wall/hammer cycle).
  // A stale target only stops the steering correction; travel continues at the
  // aircraft's own speed until the data is truly gone.
  const moving = s.speedMps > 0.5 && Number.isFinite(s.courseDeg) && !motionFrozen;

  if (moving) {
    // Advance the target with the aircraft's own smoothed motion and
    // re-measure the along error live (shared with the marker extrapolator).
    followCtx.advanceExtrapTarget(s, dt, ageMs, maxAge);
    {
      const latM = 111320;
      const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
      const rad0 = s.courseDeg * Math.PI / 180;
      const north = (s.targetLat - s.lat) * latM;
      const east = followCtx.s3dWrapLon(s.targetLon - s.lon) * lonM;
      if (Number.isFinite(north) && Number.isFinite(east)) {
        s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad0) + east * Math.sin(rad0)));
      }
    }
    // One integrated turn-rate path: packet feed-forward + bearing correction
    // (the correction only while the target is still trustworthy).
    if (confidence > 0.05) followCtx.s3dSteerCrossTrack(s, s.courseDeg);
    else s.tTurnRateDps = Number.isFinite(s.tFeedTurnDps) ? s.tFeedTurnDps : 0;
    if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;
    s.courseDeg = followCtx.s3dWrapLon(s.courseDeg + s.turnRateDps * dt);
    // Along-track error adjusts forward speed, never position or direction.
    // Symmetric and bounded: behind the target speeds up (catch-up), ahead
    // slows down. Never backwards and never a kilometre-scale lurch.
    const alongErr = Number.isFinite(s.corrAlongM) ? s.corrAlongM : 0;
    // Deadband: run at the aircraft's own speed while the pose is on track and
    // correct gently only when it is genuinely off. Full-authority correction
    // was felt as surge/stall; no correction at all never catches up.
    const excess = Math.max(0, Math.abs(alongErr) - 150);
    const targetFactor = 1 + Math.sign(alongErr) * Math.min(1, excess / 500) * 0.6;
    const kFactor = 1 - Math.exp(-dt / 1.2);
    s.speedFactor = Number.isFinite(s.speedFactor)
      ? s.speedFactor + (targetFactor - s.speedFactor) * kFactor : targetFactor;
    const dist = s.speedMps * s.speedFactor * dt;
    const rad = s.courseDeg * Math.PI / 180;
    const dLat = (dist / 111320) * Math.cos(rad);
    const dLng = (dist / (111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180)))) * Math.sin(rad);
    s.lat += dLat;
    s.lon = followCtx.s3dWrapLon(s.lon + dLng);
    // Do not integrate climb into the display pose: packet altitude already
    // arrives delayed by the feed, so adding climb every frame lifted the
    // marker above it and the next packet yanked it back down. Altitude eases
    // only toward the newest packet via corrAltM.
  } else {
    // Stale/slow: hold the last pose instead of easing back to the packet.
    s.turnRateDps *= Math.exp(-dt / 1.5);
  }

  return s;
}
function liveFollowDisplayPos(addr) {
  if (followCtx.replayActive()) return null;
  const key = followCtx.canonicalAddress(addr || followCtx.followedAddress());
  if (!key) return null;
  const s = followCtx.liveFollowSmooth;
  if (s && s.addr === key && Number.isFinite(s.lat) && Number.isFinite(s.lon)) return s;
  const a = followCtx.findAircraftByAddress(key);
  if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
    return { addr: key, lat: a.lat, lon: a.lon, alt: Number.isFinite(a.altitude) ? a.altitude : null, courseDeg: Number.isFinite(a.course) ? a.course : null };
  }
  return null;
}
let liveFollowDriveSession = 0;
let liveFollowStopSession = null;
let liveFollowBoundMap = null;
let liveFollowRenderHandler = null;
function unbindLiveFollowRender() {
  if (liveFollowBoundMap && liveFollowRenderHandler) {
    try { liveFollowBoundMap.off?.('render', liveFollowRenderHandler); } catch (_) {}
  }
  liveFollowBoundMap = null;
  liveFollowRenderHandler = null;
}
function ensureLiveFollowSmoothRaf() {
  if (followCtx.liveFollowSmoothRaf != null) return;
  const session = ++liveFollowDriveSession;
  let lastCamMs = 0;
  let lastLineMs = 0;
  let lastFollowRepaintMs = 0;
  let lastAppliedRenderFrame = -1;
  let lastForceUpdateMs = 0;
  let lastProjectedRenderFrame = -1;
  const alive = () => session === liveFollowDriveSession;
  const stopSession = () => {
    if (!alive()) return;
    liveFollowDriveSession++;
    unbindLiveFollowRender();
    if (liveFollowStopSession === stopSession) liveFollowStopSession = null;
    if (followCtx.liveFollowSmoothRaf != null) { cancelAnimationFrame(followCtx.liveFollowSmoothRaf); followCtx.liveFollowSmoothRaf = null; }
  };
  liveFollowStopSession = stopSession;
  // One drive = step the dead-reckoned pose + apply the camera for the NEXT
  // rendered frame. Returns false when the loop must stop (replay started or
  // nothing followed).
  const drive = (nowMs) => {
    // Cinematic auto-subject tour: drive the camera with nothing followed.
    if (!followCtx.followedAddress() && followCtx.cinematicMode() && !followCtx.replayActive() && (followCtx.activeTask()?.() || followCtx.cineSelectionPoolActive())) {
      if (!followCtx.map3dActive() || !followCtx.map3dReady() || followCtx.map3dPaused()) return true;
      if (nowMs - lastCamMs >= 16) {
        lastCamMs = nowMs;
        centerOnFollowed(false, true, 0.28, false);
      }
      // Same 100 ms repaint throttle as the follow branch (per-frame requests
      // pinned the renderer at display rate).
      if (nowMs - lastFollowRepaintMs >= 100) {
        lastFollowRepaintMs = nowMs;
        try { followCtx.map3d()?.triggerRepaint?.(); } catch (_) {}
      }
      followCtx.syncWatchHud();
      return true;
    }
    if (followCtx.replayActive() || !followCtx.followedAddress()) { followCtx.liveFollowSmooth = null; return false; }
    const smoothed = stepLiveFollowSmooth(nowMs);
    // Keep the DOM marker item's own lat/lon in step with the dead-reckoned
    // state so hit testing, popups and the ground spot agree with the model,
    // and so unfollowing does not snap the aircraft back to a stale packet.
    let followItem = null;
    if (smoothed && Number.isFinite(smoothed.lat) && Number.isFinite(smoothed.lon)) {
      followItem = followCtx.map3dDomMarkers().get(`live:${followCtx.canonicalAddress(followCtx.followedAddress())}`);
      if (followItem) {
        followItem.lat = smoothed.lat;
        followItem.lon = smoothed.lon;
        if (smoothed.alt != null) followItem.alt = smoothed.alt;
      }
    }
    // 3D map is hidden/paused (2D mode or mobile list). Keep driving the pose
    // (heartbeat cadence below) so we resume smoothly, but skip camera work.
    if (followCtx.map3dActive() && followCtx.map3dPaused()) return true;
    // Dead reckoning advances even when camera centring is paused (manual pan).
    // Keep requesting frames so the WebGL model and its DOM overlay still glide
    // instead of freezing between live packets — throttled to ~10 fps like
    // the marker smooth loop (unthrottled per-frame requests pinned the
    // renderer at full display rate while following).
    if (followCtx.map3dActive() && followCtx.map3dReady() && followCtx.followedAddress() && nowMs - lastFollowRepaintMs >= 100) {
      lastFollowRepaintMs = nowMs;
      try { followCtx.map3d()?.triggerRepaint?.(); } catch (_) {}
    }
    // Live vario beeper rides the same cadence as the replay playback loop in
    // every follow-driven camera mode (follow, chase, FPV).
    if (followCtx.hudVarioSoundOn()) followCtx.updateVarioAudio(nowMs);
    else if (!followCtx.replayActive() && followCtx.varioAudio().nextBeepAt) followCtx.stopVarioAudio();
    // Gate camera applies to render frames: MapLibre only consumes a new
    // camera state when it renders, which on GPU-bound devices can be far
    // slower than rAF (~8 fps on this Android vs 16 ms rAF). Calling jumpTo
    // more often than renders wastes CPU. Marker positions still step at rAF
    // via smooth3dOne; their screen projection happens once per render below.
    const curFrame = followCtx.s3dProjectionFrame ? followCtx.s3dProjectionFrame() : -1;
    const frameAdvanced = curFrame !== lastAppliedRenderFrame;
    const interval = (followCtx.followFpvActive() || followCtx.followChaseActive()) ? 16 : (followCtx.map3dActive() && followCtx.map3dReady() ? 66 : 100);
    if ((frameAdvanced || (curFrame < 0 && nowMs - lastCamMs >= interval)) && nowMs - lastCamMs >= 8) {
      lastCamMs = nowMs;
      if (frameAdvanced) lastAppliedRenderFrame = curFrame;
      else lastForceUpdateMs = nowMs;
      if (followCtx.followChaseActive() || followCtx.followFpvActive()) {
        // Continuous updates: jumpTo/short apply avoids overlapping easeTo animations.
        centerOnFollowed(false, !followCtx.followFpvActive(), followCtx.followFpvActive() ? 0 : 0.28, false);
      } else {
        centerOnFollowed(false, true, 0.25, false);
      }
      // FPV only: its ahead-of-cockpit trim is computed from the eye, so it
      // must refresh as the eye advances or the dim track juts in front. In
      // other modes the tube rebuilds on new data alone (re-fitting its head
      // to the gliding marker made it wiggle every 200 ms).
      if (followCtx.followFpvActive() && followCtx.map3dActive() && followCtx.map3dReady() && !followCtx.replayActive() && followCtx.tracksVisible() && followCtx.followedAddress() &&
          nowMs - lastLineMs >= 200) {
        lastLineMs = nowMs;
        followCtx.s3dMarkLines({ tracks: true });
      }
    }
    // Safety net: if renders stall entirely (tab hidden, MapLibre stuck),
    // force a camera apply at most once per second so the follow doesn't freeze.
    if (curFrame < 0 || curFrame === lastAppliedRenderFrame) {
      if (nowMs - lastForceUpdateMs > 1000) {
        lastForceUpdateMs = nowMs;
        lastCamMs = nowMs;
        if (followCtx.followChaseActive() || followCtx.followFpvActive()) {
          centerOnFollowed(false, !followCtx.followFpvActive(), followCtx.followFpvActive() ? 0 : 0.28, false);
        } else {
          centerOnFollowed(false, true, 0.25, false);
        }
      }
    }
    // Project the followed marker when a new render frame has a fresh
    // projection matrix; between renders the logical position (set by
    // smooth3dOne above) stays current for hit testing / popups.
    if (followItem && followCtx.map3dActive() && !followCtx.map3dPaused()) {
      const projFrame = followCtx.s3dProjectionFrame ? followCtx.s3dProjectionFrame() : -1;
      if (projFrame !== lastProjectedRenderFrame) {
        lastProjectedRenderFrame = projFrame;
        followItem.s3dProjFrame = -1; followItem.s3dProjX = undefined; followItem.s3dProjY = undefined;
        try { followCtx.s3dUpdateDomMarkerPosition(followItem); } catch (_) {}
      }
    }
    // Instrument HUD (FPV/CC/follow) rides the same tick; throttled internally.
    followCtx.syncWatchHud();
    return true;
  };
  // Drive every animation frame (display rate) so the camera and the gliding
  // markers advance smoothly instead of being locked to MapLibre's render
  // cadence (which can drop to ~25 fps on GPU-bound devices, making marker
  // movement look steppy and the camera shaky). Camera apply is still
  // rate-limited by the `interval` inside `drive` (16 ms chase/FPV), so we
  // never issue jumpTo faster than the display consumes it. MapLibre renders
  // consume the synchronously-set camera state on its own cadence; the
  // followed marker is projected at display rate by drive() above.
  const tick = (nowMs) => {
    followCtx.liveFollowSmoothRaf = null;
    if (!alive()) return;
    if (!drive(nowMs)) { stopSession(); return; }
    if (alive()) followCtx.liveFollowSmoothRaf = requestAnimationFrame(tick);
  };
  followCtx.liveFollowSmoothRaf = requestAnimationFrame(tick);
}
function stopLiveFollowSmoothRaf() {
  if (liveFollowStopSession) { const stop = liveFollowStopSession; liveFollowStopSession = null; stop(); return; }
  if (followCtx.liveFollowSmoothRaf != null) { cancelAnimationFrame(followCtx.liveFollowSmoothRaf); followCtx.liveFollowSmoothRaf = null; }
}
function chaseCourseForMode() {
  if (followCtx.replayActive()) {
    const smooth = followCtx.replayCourseSmoothed();
    if (Number.isFinite(smooth)) return smooth;
    const p = followCtx.replayPoints().find(x => x.id === followCtx.replayFollowAddress());
    const c = Number(p?.course);
    if (Number.isFinite(c) && !p?.noFix) return ((c % 360) + 360) % 360;
    return null;
  }
  if (followCtx.followChaseActive()) {
    const s = (followCtx.liveFollowSmooth && followCtx.liveFollowSmooth.addr === followCtx.canonicalAddress(followCtx.followedAddress())) ? followCtx.liveFollowSmooth : null;
    const c = Number.isFinite(s?.courseDeg) ? s.courseDeg : Number(followCtx.aircraft().find(x => x.address === followCtx.followedAddress())?.course);
    if (Number.isFinite(c)) return ((c % 360) + 360) % 360;
  }
  return null;
}
// Minimum eye-to-subject distance, speed-adaptive (Dec 24 2026, user
// directive): ~90 s of travel at the subject's speed, clamped [5000, 9000] m
// (floor raised 2000->3000 same day after axis traces: side_profile/flyby
// settled at ~2.8-3.4 km where subject visibility goes unstable; prevent
// getting that close; raised to 5000 Dec 29 2026). At 200 km/h (55 m/s) that is
// ~5 km; the previous fixed 2 km floor passed the subject in ~2 s of angular
// travel and the camera chased point-blank.
export function cineMinSubjectDistanceM(speedMps, replaySpeed = 1) {
  const base = Number.isFinite(speedMps) ? Math.max(5000, Math.min(9000, speedMps * 90)) : 5000;
  const rsp = Number.isFinite(replaySpeed) ? Math.max(1, replaySpeed) : 1;
  return Math.max(5000, Math.min(15000, base * Math.sqrt(rsp)));
}
// Replay zoom-out (Dec 24 2026, user directive): at high replay speed pull
// the framing zoom back - more in fast-panning scenes - so the subject's
// angular travel across the frame slows enough for the (deliberately
// slow) pan caps to hold it. Pure; locked by unit-camera.
export function cineReplayZoomOutLevels(fastPan, replaySpeed) {
  const rsp = Number(replaySpeed);
  if (!Number.isFinite(rsp) || rsp < 10) return 0;
  const k = fastPan ? 0.9 : 0.45;
  const cap = fastPan ? 2.2 : 1.2;
  return Math.min(cap, Math.log2(rsp / 10) * k);
}
// Eye-aware centre-shift solver (Dec 24 2026, replaces the servo attempt):
// the old shift `(subjectAlt - terrainAtSubject) * tan(pitch)` (capped
// 75deg/9000m) ignores the centre elevation the chase elevation channel
// actually applies, so at high AGL/high pitch the eye ends up BELOW the
// subject and the on-axis shift places the subject behind the eye (42-90%
// of frames in the Dec 24 traces). This solver uses the intended centre
// elevation and the eye model in camEyeFromCenter (same D from zoom/FOV):
// eyeAlt = Ec + D*cos(P), eye behind centre by H = D*sin(P). If the eye is
// above the subject, the subject can sit on the axis ahead of the eye
// (shift == (subjectAlt - Ec)*tan(P), the old formula with Ec in place of
// terrain-at-subject). If the eye is at/below the subject, no centred
// solution exists ahead of the eye: aim the subject at a top-of-frame
// anchor (elevation angle just above the eye horizon) instead, which keeps
// it visible at high pitch where the axis is near-horizontal. Returns the
// along-bearing centre shift in metres (negative = centre behind the
// subject ground point), or null when inputs are unusable (caller falls
// back to the legacy capped shift). Pure; locked by unit-camera.
export function cineCenterShiftM(inp) {
  const subjectAltM = Number(inp?.subjectAltM);
  const centerElevationM = Number(inp?.centerElevationM);
  const pitchDeg = Number(inp?.pitchDeg);
  const zoom = Number(inp?.zoom);
  const latDeg = Number(inp?.latDeg);
  const viewportH = Number(inp?.viewportH);
  const fovDeg = Number.isFinite(inp?.fovDeg) && inp.fovDeg > 0 ? inp.fovDeg : 36.87;
  if (![subjectAltM, centerElevationM, pitchDeg, zoom, latDeg, viewportH].every(Number.isFinite) || viewportH <= 0) return null;
  const P = Math.max(1, Math.min(85, pitchDeg));
  const pRad = P * Math.PI / 180;
  const distPx = (0.5 / Math.tan((fovDeg * Math.PI / 180) / 2)) * viewportH;
  const mpp = (40075016.686 * Math.max(0.01, Math.cos(latDeg * Math.PI / 180))) / (512 * Math.pow(2, Math.max(0, Math.min(24, zoom))));
  const D = distPx * mpp;
  if (!(D > 0) || !Number.isFinite(D)) return null;
  const H = D * Math.sin(pRad);
  const eyeAltM = centerElevationM + D * Math.cos(pRad);
  const dxMinM = cineMinSubjectDistanceM(Number(inp?.speedMps), Number(inp?.replaySpeed));
  let dxM;
  if (eyeAltM > subjectAltM + 50) {
    dxM = (eyeAltM - subjectAltM) * Math.tan(pRad);
    if (dxM < dxMinM) {
      // Raise the eye-to-subject distance toward dxMinM, but never so far
      // that the subject leaves the viewport top (angle above axis <= ~16deg).
      // Angle above axis = depression - atan(dv/dx), depression = 90-P: when
      // depression <= 16deg the limit holds for EVERY dx (the angle tends to
      // the depression itself), so there is no frame cap at high pitch -
      // the old 2deg floor on the slack capped dx at dv/tan(2deg) and held
      // side_profile/below/orbit shots (pitch 76-78) closer than dxMin
      // whenever the eye-subject height gap was small (Dec 24 2026 trace).
      const slackDeg = (90 - P) - 16;
      dxM = slackDeg <= 0 ? dxMinM
        : Math.min(dxMinM, (eyeAltM - subjectAltM) / Math.tan(slackDeg * Math.PI / 180));
    }
  } else {
    const halfFovTan = Math.tan((fovDeg * Math.PI / 180) / 2);
    const betaTopDeg = Math.atan(2 * (0.5 - 0.12) * halfFovTan) * 180 / Math.PI;
    let thetaDeg = betaTopDeg - (90 - P);
    if (!(thetaDeg >= 2)) thetaDeg = 2;
    dxM = (subjectAltM - eyeAltM) / Math.tan(thetaDeg * Math.PI / 180);
    if (!(dxM > 0)) dxM = dxMinM;
  }
  if (!Number.isFinite(dxM)) return null;
  if (dxM < dxMinM && eyeAltM <= subjectAltM + 50) dxM = dxMinM;
  const shiftM = Math.max(-28000, Math.min(28000, H - dxM));
  return Number.isFinite(shiftM) ? shiftM : null;
}
// Gimbal-ease feedforward + eye-lift helpers (Dec 24 2026): the eye-aware
// centre solver can swing dest by km/s during orbit/pitch transitions
// (shift rotating with bearing), and an exponential ease trails a moving
// target by velocity*tau - measured Dec 24: out-of-frame samples had ~2x
// the centre velocity of in-frame ones. Feedforward aims the ease at
// dest + vel*tau to cancel the lag. Pure; locked by unit-camera.
export function cineGimbalVelocityStep(curE, curN, vE, vN, dtS) {
  const cE = Number.isFinite(curE) ? curE : 0;
  const cN = Number.isFinite(curN) ? curN : 0;
  if (!(dtS > 0) || !Number.isFinite(vE) || !Number.isFinite(vN)) return { eastMps: cE, northMps: cN };
  const clampV = (v) => Math.max(-4000, Math.min(4000, v));
  const a = 1 - Math.exp(-dtS / 0.5);
  return { eastMps: clampV(cE + (clampV(vE) - cE) * a), northMps: clampV(cN + (clampV(vN) - cN) * a) };
}
export function cineGimbalPredOffsetM(velE, velN, tauS) {
  const e = (Number.isFinite(velE) ? velE : 0) * (Number.isFinite(tauS) ? tauS : 0);
  const n = (Number.isFinite(velN) ? velN : 0) * (Number.isFinite(tauS) ? tauS : 0);
  const len = Math.hypot(e, n);
  if (!(len > 0) || !Number.isFinite(len)) return { eastM: 0, northM: 0 };
  const cap = 3000;
  const f = len > cap ? cap / len : 1;
  return { eastM: e * f, northM: n * f };
}
// Eye-lift slew: move toward the wanted lift at <=300 m/s (both ways).
export function cineEyeLiftStep(currentM, wantM, dtS, rateMps = 300) {
  const cur = Number.isFinite(currentM) ? currentM : 0;
  const want = Number.isFinite(wantM) ? Math.max(0, wantM) : 0;
  if (!(dtS > 0)) return cur;
  const maxStep = Math.max(0, Number(rateMps) || 300) * dtS;
  return cur + Math.max(-maxStep, Math.min(maxStep, want - cur));
}
// Applied-zoom smoothing + centre-shift slew (Dec 24 2026, "slight lag /
// low-fps motion" follow-up): axis traces showed 17-34% zero zoom steps
// (latch deadband quantising the target into bursts) and dest swinging
// km/s during transitions (tile-stream churn + ease lag). Both helpers are
// pure rate limiters; the state lives at the call sites.
export function cineZoomSmoothStep(current, target, dtS) {
  const cur = Number.isFinite(current) ? current : target;
  if (!Number.isFinite(target) || !(dtS > 0)) return cur;
  const next = cur + (target - cur) * (1 - Math.exp(-dtS / 0.5));
  return Math.abs(target - next) < 0.002 ? target : next;
}
export function cineShiftSlewStep(prevM, targetM, dtS, maxRateMps = 3000) {
  if (!Number.isFinite(targetM)) return Number.isFinite(prevM) ? prevM : 0;
  if (!Number.isFinite(prevM) || !(dtS > 0)) return targetM;
  const maxStep = maxRateMps * dtS;
  return prevM + Math.max(-maxStep, Math.min(maxStep, targetM - prevM));
}
// Applied frame-trim slew (Dec 24 2026, pitch-jump fix): the trim term is
// added to the director pitch AFTER the director's own accel-limited easing,
// so a trim change lands 1:1 in the applied pitch. Axis traces showed
// single-apply pitch jumps of 1.7deg (35deg/s) when the trim unwound after
// its block was skipped for a few ticks (its dt accumulated). Slewing the
// APPLIED trim toward the computed trim at a bounded rate makes any such
// unwind a ramp instead of a snap; the director channels are untouched.
// A null current seeds from the target (engagement never snaps).
export function cineTrimSlewStep(currentDeg, targetDeg, dtS, maxRateDegS = 6) {
  if (!Number.isFinite(targetDeg)) return Number.isFinite(currentDeg) ? currentDeg : 0;
  if (!Number.isFinite(currentDeg)) return targetDeg;
  if (!(dtS > 0)) return currentDeg;
  const maxStep = Math.max(0, Number(maxRateDegS) || 6) * dtS;
  return currentDeg + Math.max(-maxStep, Math.min(maxStep, targetDeg - currentDeg));
}
function chaseLeadCameraCenter(dest, course) {
  if (!dest || !followCtx.map3d()) return dest;
  const heading = Number.isFinite(course) ? course : (Number(followCtx.map3d().getBearing?.()) || 0);
  const zoom = Number(followCtx.map3d().getZoom?.()) || 14;
  const { height } = followCtx.s3dViewportSize();
  if (!height) return dest;
  const groundMpp = 40075016.686 * Math.max(0.05, Math.cos(dest.lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
  const pitchRad = Math.max(0.2, (Number(followCtx.map3d().getPitch?.()) || 0) * Math.PI / 180);
  const leadM = Math.min(900, Math.max(30, (height * followCtx.CHASE_LEAD_SCREEN_FRACTION() * groundMpp) / Math.sin(pitchRad)));
  const ahead = followCtx.stationRangePointKm(dest.lat, dest.lng, heading, leadM / 1000);
  if (!ahead || !Number.isFinite(ahead[0]) || !Number.isFinite(ahead[1])) return dest;
  return L.latLng(ahead[0], followCtx.s3dWrapLon(ahead[1]));
}
function centerOnFollowed(force = false, animate = true, panDuration = 0.2, align3D = true, frameZoom = false) {
  // A paused 3D map is hidden (2D mode or mobile list view); do not queue new
  // eases into it. Leaflet following still works when 3D is simply inactive.
  if (followCtx.map3dActive() && followCtx.map3dPaused()) return false;
  // Cinematic auto-subject tour (competitions): with nothing followed, the
  // director supplies its own subject. Follow/selection state is untouched.
  const tourSubj = (!force && followCtx.cinematicMode() && followCtx.map3dReady() && followCtx.map3dActive() &&
      !activeFollowAddress() && !followCtx.replayPanGestureActive)
    ? followCtx.cineTourSubject()
    : null;
  const addr = activeFollowAddress() || tourSubj?.addr || null;
  if (!addr) {
    stop3DFollowAlign();
    return false;
  }
  let lat, lon, alt = null, subject = null;
  if (tourSubj) {
    lat = tourSubj.lat; lon = tourSubj.lon; alt = tourSubj.alt ?? null; subject = tourSubj.subject;
  } else if (followCtx.replayActive()) {
    const pos = followCtx.interpolateReplayFocusPosition(followCtx.replayTsMs());
    const p = pos || followCtx.replayPoints().find(x => x.id === addr);
    if (!p) return false;
    subject = p;
    lat = p.lat; lon = p.lon; alt = p.alt ?? null;
  } else {
    const a = followCtx.aircraft().find(x => x.address === addr);
    if (!a) return false;
    subject = a;
    const sm = liveFollowDisplayPos(addr);
    if (sm && !force) { lat = sm.lat; lon = sm.lon; alt = sm.alt ?? (a.altitude ?? null); }
    else { lat = a.lat; lon = a.lon; alt = a.altitude ?? null; }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

  // Live and replay without chase keep the map fixed inside the central 60%:
  // panning resumes only after the aircraft enters the outer 20% band. Chase
  // instead re-frames on every update so the aircraft can never leave view,
  // without rotating the bearing toward its course. A manual gesture suspends
  // camera updates until it ends; chase discards the gesture's offset so
  // follow resumes from a centred frame.
  const cameraModeActive = followCtx.replayActive() ? (!!followCtx.replayChaseActive() || !!followCtx.replayFpvActive()) : ((!!followCtx.followChaseActive() || !!followCtx.followFpvActive()) && !!followCtx.followedAddress());
  const chaseActive = cameraModeActive || !!tourSubj;
  const ccOnlyActive = chaseActive && !(followCtx.replayActive() ? !!followCtx.replayFpvActive() : !!followCtx.followFpvActive());
  // In CC mode keep following during user pitch/zoom gestures; only suppress for
  // normal follow panning or FPV gestures where programmatic updates would fight.
  if (activeFollowAddress() && !force && followCtx.replayPanGestureActive && !ccOnlyActive) return false;
  const use3D = followCtx.map3dReady() && followCtx.map3dActive();
  if (use3D && force) {
    followCtx.s3dReplayCenterSig = '';
    followCtx.s3dReplayCenterRatio = null;
    followCtx.s3dReplaySmoothSig = '';
    followCtx.s3dReplaySmoothAlt = null;
  }
  const ground = L.latLng(lat, lon);
  let chasePitch = use3D && !force && (followCtx.replayChaseActive() || followCtx.followChaseActive() || tourSubj)
    ? (tourSubj ? followCtx.REPLAY_CHASE_PITCH() : syncChaseTerrainPitch(lat, lon, alt, followCtx.replayChaseActive() ? 'replay' : 'follow'))
    : null;
  const fpvOnly = followCtx.replayActive() ? !!followCtx.replayFpvActive() : !!followCtx.followFpvActive();
  // Heading BEFORE the camera centre: the centre correction is derived from
  // the camera's bearing/pitch, and computing it from the previous frame's
  // bearing while applying a new one made the aircraft pop sideways on every
  // smoothing step (measured: lateral residual grows with replay speed).
  let chaseHeading = (chaseActive && addr && !fpvOnly)
    ? followCtx.smoothChaseBearing(tourSubj
        ? (Number.isFinite(tourSubj.course) ? tourSubj.course : (Number(followCtx.map3d().getBearing?.()) || 0))
        : chaseCourseForMode())
    : null;
  // A transient missing course (track gap / segment without course) makes the
  // follower return null. Skipping the bearing channel for those frames is a
  // trap: the cinematic orbit keeps easing underneath, and when the course
  // returns the whole accumulated pose lands in ONE frame (measured: 8-18 deg
  // bearing snaps at ~1000 deg/s - the visible vibration, far above the
  // gimbal's 18 deg/s cap). Hold the current heading as the base instead; the
  // gimbal then has zero error and the orbit still applies smoothly.
  if (chaseActive && !fpvOnly && chaseHeading == null) {
    chaseHeading = Number.isFinite(followCtx.cineGimbalHeading) ? followCtx.cineGimbalHeading : Number(followCtx.map3d().getBearing?.());
    if (!Number.isFinite(chaseHeading)) chaseHeading = null;
  }
  // Replay-cine desired course (Task 7): the enriched multi-segment course at
  // the playhead — a pure function of content time, pre-smoothed at load —
  // replaces the chase follower output as gimbal/director input. Plain chase,
  // FPV and live keep the follower instrument byte-identical. Gaps fall back
  // to the follower (held-value semantics above preserved).
  let cineCourse = chaseHeading;
  if (followCtx.cinematicMode() && followCtx.replayActive() && !fpvOnly &&
      typeof followCtx.enrichedCourseAt === 'function' && typeof followCtx.enrichedFocusPoints === 'function') {
    const enriched = followCtx.enrichedFocusPoints();
    // Predictive bearing tried Dec 24 2026 (course at playhead+3000ms):
    // measured much worse at 20x (33.6% in-view, all top exits - the lead
    // permanently offsets the bearing in turns, rotating the solver shift
    // off-axis). Reverted same day; playhead course it is.
    const ec = enriched ? followCtx.enrichedCourseAt(enriched, followCtx.replayTsMs()) : null;
    cineCourse = cineDesiredCourse(ec, chaseHeading);
  }
  // Cinematic layer: shape the chase pose only (orbit, pitch, forward lead,
  // bank, Dutch angle, elevation, zoom). It never selects a track or changes
  // the follow target, and it is skipped in FPV where the eye path owns the camera.
  // Capture the framing zoom before the director runs so a whole-task fit can
  // be expressed as an eased delta from it.
  if (followCtx.cinematicMode() && !followCtx.chaseUserAdjusted() && followCtx.cineBaseZoom == null && followCtx.map3d()) {
    followCtx.cineBaseZoom = Number(followCtx.map3d().getZoom?.()) || null;
  }
  // The cinematic layer must apply on every camera tick: gating it on a finite
  // heading dropped the orbit/dolly offsets whenever the course was briefly
  // unknown (slow fixes, no course yet), so the offsets toggled on and off at
  // the apply rate and the bearing zig-zagged. A null course is handled by the
  // director (turn rate and sun framing simply skip it).
  const cine = (followCtx.cinematicMode() && use3D && chaseActive && !fpvOnly && !force)
    ? followCtx.cineUpdate({
        course: Number.isFinite(cineCourse) ? cineCourse : null,
        lat, lon,
        altM: Number.isFinite(alt) ? alt : null,
        speedKmh: tourSubj
          ? tourSubj.speedKmh
          : (followCtx.replayActive() ? Number(subject?.speed) * 3.6 : Number(subject?.speed)),
        climbMps: tourSubj ? tourSubj.climbMps : Number(subject?.climb),
        manualPitchSet: followCtx.chaseUserPitchSet(),
        manualPitch: followCtx.chaseUserPitch(),
        fullTask: tourSubj?.kind === 'fulltask',
        fullTaskZoom: tourSubj?.fitZoom,
        baseZoom: followCtx.cineBaseZoom,
        replaySpeed: followCtx.replayActive() ? Math.max(1, Number(followCtx.replaySpeed()) || 1) : 1,
        replaySpeed: followCtx.replayActive() ? Math.max(1, Number(followCtx.replaySpeed()) || 1) : 1,
        tourSubject: !!tourSubj,
        // Storyboard (focused replay only): segment shot at the playhead, a
        // pure function of content time. Tour subjects stay reactive.
        storyboardShot: tourSubj ? null : (typeof followCtx.cineStoryboardShotAt === 'function' ? followCtx.cineStoryboardShotAt() : null),
        tourVisit: tourSubj?.kind === 'visit',
        tourTravel: Number(tourSubj?.travelWeight) || 0,
        travelBox: tourSubj?.travelBox || null
      })
    : null;
  const fullTaskFrame = !!cine && tourSubj?.kind === 'fulltask';
  let cineTargetZoom = null;
  if (cine) {
    if (Number.isFinite(chaseHeading)) {
      // Cinematic gimbal — pointing. The chase instrument's follower (which
      // produced this heading) tracks the course closely and divides its tau
      // by replay speed so it never lags the turn; the movie camera instead
      // rejects course noise (deadband), pans real maneuvers through a slow
      // wall tau, and is slew-capped so no replay speed spins it. The
      // director already consumed the UNCAPPED course above (turn rate is
      // per content second — sun-side/formation framing read the true
      // flight); its own orbit/whip offsets ride on top uncapped.
      const nowW = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      // Relaxed shots pan slower (user directive Dec 20 2026: no snappy camera
      // movements): the cinematic pace scales the course-follow caps, so the
      // movie camera never matches a course swing 1:1 on a slow scene. Action
      // shots keep the helicopter-slow baseline.
      const cinePace = Math.max(1, Number(followCtx.cineCurrentPace()) || 1);
      // The base bearing follows the subject's COURSE at content pace, not wall
      // pace: at Nx replay the course swings Nx faster in wall time, and a base
      // matching it spun the whole view with every thermal (user directive Dec
      // 22 2026: "view should not keep spinning with the subject, it should do
      // what the scene is supposed to do"). Dividing the caps by speed leaves
      // 1x/live byte-identical and lets the shot's own orbit be the motion.
      // Full-speed division retained (Dec 24 2026): capping the divisor at
      // 6 (faster pan ceiling at high replay speed) was tried and measured
      // WORSE (50x in-view 80.6% -> 22.6%): the bearing chased the content
      // course and whipped dest around; the slow movie-camera pan plus the
      // replay distance scaling (cineMinSubjectDistanceM sqrt) is what
      // actually holds the subject. 1x/live unchanged either way.
      const spinScale = followCtx.replayActive() ? Math.max(1, Number(followCtx.replaySpeed()) || 1) : 1;
      const shotDamp = (Number(cine?.belowM) > 0 || cine?.terrainFollow) ? 0.5 : 1;
      const gimbalTauS = followCtx.CINE_GIMBAL_TAU_S() * Math.min(1.4, cinePace) / shotDamp;
      const extraDeadband = (Number(cine?.belowM) > 0 || cine?.terrainFollow) ? 4 : 0;
      const gimbalDeadband = followCtx.CINE_GIMBAL_DEADBAND_DEG() + (cinePace > 1 ? 1 : 0) + extraDeadband;
      const gimbalCorrMaxRate = followCtx.CINE_COURSE_MAX_RATE_DEG_S() / cinePace / spinScale * shotDamp;
      const gimbalTrackMaxRate = followCtx.CINE_COURSE_TRACK_MAX_DEG_S() / cinePace / spinScale * shotDamp;
      const gimbalTargetRaw = ((Number.isFinite(cineCourse) ? cineCourse : chaseHeading) % 360 + 360) % 360;
      const dtTarget = Math.max(0, Math.min(0.25, (nowW - (followCtx.cineGimbalTargetAtMs || nowW)) / 1000));
      followCtx.cineGimbalTargetAtMs = nowW;
      const prevTargetSm = followCtx.cineGimbalTargetSm;
      if (!Number.isFinite(followCtx.cineGimbalTargetSm)) followCtx.cineGimbalTargetSm = gimbalTargetRaw;
      else followCtx.cineGimbalTargetSm += (((gimbalTargetRaw - followCtx.cineGimbalTargetSm + 540) % 360) - 180) * (1 - Math.exp(-dtTarget / followCtx.CINE_GIMBAL_TARGET_TAU_S()));
      const gimbalTarget = ((followCtx.cineGimbalTargetSm % 360) + 360) % 360;
      // Wall-clock turn rate of the smoothed subject course (the target is
      // unwrapped, so this is a plain derivative). Fed forward below.
      const targetRate = Number.isFinite(prevTargetSm) && dtTarget > 0
        ? (followCtx.cineGimbalTargetSm - prevTargetSm) / dtTarget
        : 0;
      let gimbalErr = 0;
      // Thermal lock (cine.js): while the subject circles, the course-following
      // base freezes so the background sweeps with the shot's orbit instead of
      // swinging with every direction change. Blended by the lock weight; the
      // target tracker keeps running underneath so release resumes tracking
      // without an unwrap (both angles live mod 360).
      const lockW = Math.max(0, Math.min(1, Number(cine.lock) || 0));
      if (!Number.isFinite(followCtx.cineGimbalHeading)) {
        followCtx.cineGimbalHeading = gimbalTarget; // seed on engagement: no snap
      } else {
        const dtS = Math.max(0, Math.min(0.25, (nowW - followCtx.cineGimbalHeadingAtMs) / 1000));
        const d = ((gimbalTarget - followCtx.cineGimbalHeading + 540) % 360) - 180;
        gimbalErr = d;
        if (dtS > 0) {
          // Feed-forward the subject's turn plus the deadbanded error
          // correction. The total is capped at a watchable rate, so no replay
          // speed can spin the camera; the correction alone keeps its slow
          // helicopter cap so a shot change still pans calmly.
          // Hysteresis deadband (Dec 28 2026 reversal fix): the old gate
          // zeroed only the correction inside the deadband while feed-forward
          // kept pushing, so the heading overshot, exited on the far side and
          // the correction reversed — a limit cycle that dithered the applied
          // bearing ±2° at ~5Hz during packet-stepped courses (measured on PC:
          // 104 eps-reversals/182s, subject course constant). Gate BOTH terms
          // behind one hysteretic state: enter at half the deadband, exit at
          // the full deadband, so boundary chatter cannot restart the cycle.
          const absD = Math.abs(d);
          let inDeadband = !!followCtx.cineGimbalInDeadband;
          if (inDeadband && absD > gimbalDeadband * 1.15) inDeadband = false;
          else if (!inDeadband && absD < gimbalDeadband * 0.35) inDeadband = true;
          followCtx.cineGimbalInDeadband = inDeadband;
          const ff = inDeadband ? 0 : Math.max(-gimbalTrackMaxRate, Math.min(gimbalTrackMaxRate, targetRate)) * dtS * 0.5;
          const corrMax = gimbalCorrMaxRate * dtS;
          const corr = inDeadband
            ? 0
            : Math.max(-corrMax, Math.min(corrMax, d * (1 - Math.exp(-dtS / gimbalTauS))));
          const maxStep = gimbalTrackMaxRate * dtS;
          // Thermal lock: bleed the step to zero with lockW so the base
          // freezes in a turn and the orbit owns the motion. Squared for a
          // sharper hold on partial lock (thermal circling).
          const lockFreeze = Math.max(0, Math.min(1, 1 - lockW));
          followCtx.cineGimbalHeading = ((followCtx.cineGimbalHeading + Math.max(-maxStep, Math.min(maxStep, (ff + corr) * lockFreeze * lockFreeze))) + 360) % 360;
        }
      }
      followCtx.cineGimbalHeadingAtMs = nowW;
      // Subject-keeping safety net: at high replay speed even a full-rate track
      // cannot keep up (the subject turns Nx faster than the camera may spin),
      // so widen the framing while the heading error stays large. Hysteresis
      // and an eased value keep it from pumping; it releases once re-centred.
      // A locked frame is circling on purpose - the heading error IS the
      // circle there, not a lost subject - so the widen fades out with the lock
      // (the out-of-viewport guard below still protects a genuinely lost one).
      // Deliberately NOT divided by the replay speed: the pan caps are (a slow
      // movie camera at 20x is the intent), but this is the safety re-frame -
      // dividing it made a real 100 deg error read as 5 deg, so at 20x the
      // widen never fired and the subject stayed outside the frame.
      const errAbs = Math.abs(gimbalErr) * (1 - lockW);
      if (errAbs > followCtx.CINE_SUBJECT_ERR_ZOOM_IN_DEG()) followCtx.cineSubjectErrLatched = true;
      else if (errAbs < followCtx.CINE_SUBJECT_ERR_ZOOM_OUT_DEG()) followCtx.cineSubjectErrLatched = false;
      // Widen either for a big heading error or while the subject is off-frame
      // (the guard keeps that latched a few seconds so it cannot pump).
      const wantErrZoom = Math.max(
        followCtx.cineSubjectErrLatched && !fullTaskFrame
          ? Math.min(followCtx.CINE_SUBJECT_ERR_ZOOM_MAX(), Math.max(0.25, (errAbs - followCtx.CINE_SUBJECT_ERR_ZOOM_OUT_DEG()) / 12))
          : 0,
        nowW < followCtx.cineFrameWidenUntilMs && !fullTaskFrame
          // While the subject is out of the comfortable area, the pull-back is
          // the guaranteed re-frame: use the full widen instead of the reduced
          // shot-zoom-aware one.
          ? (followCtx.cineSubjectGuardOn
            ? followCtx.CINE_FRAME_WIDEN_ZOOM()
            : Math.min(followCtx.CINE_FRAME_WIDEN_ZOOM(), Math.max(0.5, -(cine.zoom || 0) * 0.6)))
          : 0);
      // No snappy zooms: widen and re-tighten at the same unhurried rate.
      const errTau = 3.0;
      followCtx.cineSubjectErrZoom += (wantErrZoom - followCtx.cineSubjectErrZoom) * (1 - Math.exp(-dtTarget / errTau));
      if (Math.abs(followCtx.cineSubjectErrZoom) < 0.01) followCtx.cineSubjectErrZoom = 0;
      chaseHeading = followCtx.cineGimbalHeading;
      chaseHeading = ((chaseHeading + cine.orbit) % 360 + 360) % 360;
    }
    if (!followCtx.chaseUserPitchSet()) {
      // Slew the applied trim (see cineTrimSlewStep): the computed trim can
      // change abruptly when its block resumes after skipped ticks, and it
      // rides on top of the director pitch with no other rate limit.
      const trimWantDeg = Number(followCtx.cineFrameTrimDeg) || 0;
      const nowTrimSlew = performance.now();
      const rawDtTrimSlew = cineTrimAppliedAtMs ? (nowTrimSlew - cineTrimAppliedAtMs) / 1000 : 0;
      cineTrimAppliedAtMs = nowTrimSlew;
      if (cineTrimAppliedDeg == null || rawDtTrimSlew > 1) cineTrimAppliedDeg = trimWantDeg;
      else {
        const trimSlewRate = 6 * (followCtx.replayActive()
          ? Math.min(3, Math.sqrt(Math.max(1, Number(followCtx.replaySpeed()) || 1))) : 1);
        cineTrimAppliedDeg = cineTrimSlewStep(cineTrimAppliedDeg, trimWantDeg,
          Math.max(0, Math.min(0.25, rawDtTrimSlew)), trimSlewRate);
      }
      chasePitch = Math.max(8, Math.min(78, cine.pitch + cineTrimAppliedDeg));
    }
    // Cinematic dolly: zoom in/out around the zoom the user had when
    // cinematic started. A manual zoom gesture wins and disables it. The
    // whole-task frame allows the wider fit range instead of the z10 floor.
    if (!followCtx.chaseUserAdjusted() && Number.isFinite(followCtx.cineBaseZoom)) {
      cineTargetZoom = followCtx.cineTargetZoomFor(followCtx.cineBaseZoom, cine.zoom - followCtx.cineSubjectErrZoom, tourSubj?.fitZoom);
      // Replay distance scaling (Dec 24 2026): at >=10x pull the framing
      // back - more in fast-panning scenes - so angular travel slows enough
      // for the deliberate /speed pan caps to hold the subject.
      if (followCtx.replayActive() && cineTargetZoom != null && !Number.isFinite(tourSubj?.fitZoom)) {
        const zoomOut = cineReplayZoomOutLevels(!!cine.fastPan, Number(followCtx.replaySpeed()));
        if (zoomOut > 0) cineTargetZoom = Math.max(7, cineTargetZoom - zoomOut);
      }
      followCtx.cineZoomApplied = true;
    }
  } else if (followCtx.cineZoomApplied) {
    // Leaving cinematic (toggle off or chase exited): put the user's zoom back.
    if (Number.isFinite(followCtx.cineBaseZoom) && !followCtx.chaseUserAdjusted()) {
      try { followCtx.map3d().setZoom(followCtx.cineBaseZoom); } catch (_) {}
    }
    followCtx.cineZoomApplied = false;
    followCtx.cineBaseZoom = null;
    followCtx.cineStopLoop();
    // Drop the gimbal states with the mode: the chase/follow instrument
    // resumes its own (tighter) tracking without inheriting eased position.
    followCtx.cineGimbalHeading = null; followCtx.cineGimbalHeadingAtMs = 0;
    followCtx.cineGimbalCenter = null;
    followCtx.cineGimbalTargetSm = null; followCtx.cineGimbalTargetAtMs = 0;
    followCtx.cineGimbalInDeadband = false;
    followCtx.cineSubjectErrZoom = 0; followCtx.cineSubjectErrLatched = false;
    followCtx.cineSubjectGuardOn = false;
    followCtx.cineFrameTrimDeg = 0; followCtx.cineFrameTrimAtMs = 0; followCtx.cineFrameWidenUntilMs = 0;
    cineZoomSmooth = null; cineZoomSmoothAtMs = 0;
    cineTrimAppliedDeg = null; cineTrimAppliedAtMs = 0;
    cineBelowElevSmooth = null; cineBelowElevAtMs = 0;
    cineEyeLiftWantSmooth = 0;
    cineApplySmoothBearing = null; cineApplySmoothPitch = null; cineApplySmoothElev = null; cineApplySmoothAtMs = 0;
  }
  const camAltKey = `${followCtx.replayActive() ? 'r' : 'l'}:cc:${addr}`;
  const camAlt = use3D
    ? smoothCameraAltitude(camAltKey, Number.isFinite(alt) ? Number(alt) : null, followCtx.replayActive() ? 0 : 0.8)
    : alt;
  const destSpeedMps = tourSubj ? Number(tourSubj.speedKmh) / 3.6
    : (followCtx.replayActive() ? Number(subject?.speed) : Number(subject?.speed) / 3.6);
  const destReplaySpeed = followCtx.replayActive() ? Math.max(1, Number(followCtx.replaySpeed()) || 1) : 1;
  // Proactive framing (trajectory known): aim camera at a short look-ahead so
  // it eases into turns instead of reacting late with jerky corrections.
  let frameLat = lat, frameLon = lon, frameAlt = camAlt;
  if (cine && !force && !fullTaskFrame) {
    const speedKmhF = Number(followCtx.replayActive() ? Number(subject?.speed) * 3.6 : (subject?.speed ?? subject?.gs ?? 0));
    const speedMpsF = Number.isFinite(speedKmhF) ? speedKmhF / 3.6 : 0;
    const courseDegF = Number(subject?.course);
    const leadS = Math.max(0.4, Math.min(1.8, 0.8 + speedMpsF / 50));
    if (followCtx.replayActive() && !tourSubj && typeof followCtx.interpolateReplayFocusPosition === 'function') {
      const future = followCtx.interpolateReplayFocusPosition(followCtx.replayTsMs() + leadS * 1000);
      if (future && Number.isFinite(future.lat) && Number.isFinite(future.lon)) {
        frameLat = future.lat; frameLon = followCtx.s3dWrapLon(future.lon);
        if (Number.isFinite(future.alt)) frameAlt = future.alt; // replay alt is already interpolated
      }
    } else if (speedMpsF > 1 && Number.isFinite(courseDegF)) {
      frameLat = lat + (speedMpsF * leadS * Math.cos(courseDegF * Math.PI / 180)) / 111000;
      frameLon = followCtx.s3dWrapLon(lon + (speedMpsF * leadS * Math.sin(courseDegF * Math.PI / 180)) / (111000 * Math.max(0.2, Math.cos(lat * Math.PI / 180))));
    }
  }
  const baseCenter = use3D
    ? ((followCtx.replayActive() && !force && !tourSubj
        ? followCtx.s3dReplayCameraCenter(frameLon, frameLat, frameAlt, chaseHeading, chasePitch, destSpeedMps, destReplaySpeed)
        : followCtx.s3dCameraCenterForPoint(frameLon, frameLat, frameAlt, chaseHeading, chasePitch, cineTargetZoom ?? undefined, destSpeedMps, destReplaySpeed)) || ground)
    : ground;
  let dest = baseCenter;
  // Whole-task frame: the task centroid is the subject, no altitude correction.
  if (fullTaskFrame) dest = ground;
  // Gaggle formation: shift the framed centre to the centroid when in a formation shot.
  if (!fullTaskFrame && cine && followCtx.cineFormationActive() && cine.gaggle?.n > 1 && cine.gaggle?.lat != null) {
    dest = L.latLng(cine.gaggle.lat, followCtx.s3dWrapLon(cine.gaggle.lon));
  }
  if (!force && !chaseActive && !pointOutsideFollowBand(lat, lon, alt)) {
    // A ridge can appear while the replay map is intentionally fixed; update
    // only the pitch so the camera lifts over it without starting a pan.
    if (chasePitch != null && typeof followCtx.map3d().easeTo === 'function') {
      const current = Number(followCtx.map3d().getPitch?.());
      if (!Number.isFinite(current) || Math.abs(current - chasePitch) > 0.5) {
        followCtx.map3d().easeTo({ pitch: chasePitch, duration: 220 });
      }
    }
    // Replay keeps the lead reference from its last actual pan; that anchor is
    // what makes manual offsets stay with the user's framing when the next
    // edge crossing finally pans the camera again.
    if (!followCtx.replayActive() && followCtx.followCenteringPaused) stop3DFollowAlign();
    followCtx.syncRecenterButton();
    return false;
  }
  // Replay manual pan: leave the camera where the user put it. Auto-recentering
  // at the 20% edge would immediately clear the paused state and hide the
  // Recenter button; let the button (or exiting replay) restore following.
  if (!force && !chaseActive && followCtx.replayActive() && followCtx.followCenteringPaused) {
    followCtx.syncRecenterButton();
    return false;
  }
  followCtx.followCenteringPaused = false;
  followCtx.syncRecenterButton();
  if (force) {
    followCtx.clearReplayFollowOffset();
    followCtx.replayLeadCenter = null;
    // A recenter is an explicit snap: drop the gimbal states so the next
    // apply seeds from the recomposed target instead of easing across it.
    followCtx.cineGimbalHeading = null; followCtx.cineGimbalHeadingAtMs = 0;
    followCtx.cineGimbalCenter = null;
    followCtx.cineGimbalTargetSm = null; followCtx.cineGimbalTargetAtMs = 0;
    followCtx.cineGimbalInDeadband = false;
    followCtx.cineSubjectErrZoom = 0; followCtx.cineSubjectErrLatched = false;
    followCtx.cineSubjectGuardOn = false;
    followCtx.cineFrameTrimDeg = 0; followCtx.cineFrameTrimAtMs = 0; followCtx.cineFrameWidenUntilMs = 0;
    cineTrimAppliedDeg = null; cineTrimAppliedAtMs = 0;
    climbGuardCutDeg = 0; climbGuardLiftM = 0; climbGuardAtMs = 0;
    cineBelowElevSmooth = null; cineBelowElevAtMs = 0;
    cineEyeLiftWantSmooth = 0;
    cineApplySmoothBearing = null; cineApplySmoothPitch = null; cineApplySmoothElev = null; cineApplySmoothAtMs = 0;
  }
  if (force && frameZoom && !chaseActive) {
    followCtx.suppressFollowZoomSaveUntil = Date.now() + 800;
    const z2d = followFramingZoom2D(lat, addr);
    const z3d = followFramingZoom3D(lat, addr);
    if (use3D) {
      const c3 = (followCtx.s3dCameraCenterForPoint(lon, lat, camAlt) || ground);
      followCtx.armLeafletCameraStop(c3.lat, c3.lng, z2d);
      followCtx.arm3DCameraStop(c3.lng, c3.lat, z3d);
      followCtx.map().setView(c3, z2d, { animate: false });
      if (typeof followCtx.map3d().jumpTo === 'function') followCtx.map3d().jumpTo({ center: [c3.lng, c3.lat], zoom: z3d });
    } else {
      followCtx.map().setView(ground, z2d, { animate: false });
    }
  }
  // Smooth the heading once per update and use it for both the look-ahead
  // shift and the camera bearing; otherwise the raw course wiggles the lead
  // point and the camera reacts to every small course change.
  // Explicit Recenter must place the aircraft at the viewport centre; look-ahead
  // lead is for normal following only.
  if (!force && addr && chaseActive && !fullTaskFrame) {
    // The tour frames a specific subject: the chase look-ahead only pushes it
    // off-centre (an empty frame at high zoom). Follow keeps it.
    if (!tourSubj && !followCtx.cineSubjectGuardOn) dest = chaseLeadCameraCenter(dest, chaseHeading);
    // Cinematic forward lead: shifts the framed centre along the (cinematic)
    // heading without moving the follow target.
    if (cine && Math.abs(cine.forwardM) > 1 && !followCtx.cineSubjectGuardOn) {
      const ahead = followCtx.stationRangePointKm(dest.lat, dest.lng, chaseHeading, cine.forwardM / 1000);
      if (ahead && Number.isFinite(ahead[0]) && Number.isFinite(ahead[1])) {
        dest = L.latLng(ahead[0], followCtx.s3dWrapLon(ahead[1]));
      }
    }
  } else if (!force && activeFollowAddress()) {
    const leadTarget = followCtx.replayLeadCameraCenter(dest, followCtx.replayFocusCourse());
    dest = followCtx.replaySmoothedLeadCenter(leadTarget || dest) || dest;
    if (followCtx.replayFollowOffset()) {
      dest = L.latLng(
        dest.lat + followCtx.replayFollowOffset().lat,
        followCtx.s3dWrapLon(dest.lng + followCtx.replayFollowOffset().lng)
      );
    }
  }
  // Cinematic gimbal — frame isolation: the composed target (raw subject
  // position + screen lead + cine forward lead) carries fix-boundary kinks
  // and course-wobble lead swings. Ease the camera centre toward it so the
  // subject's micro-jitter stays INSIDE the frame instead of shaking the
  // camera. The tau scales with 1/replaySpeed: the rejected noise is
  // content-synchronous, so the filter runs on the content clock and the
  // subject stays framed at any speed (a wall tau at 50x would lag it by
  // hundreds of metres).
  if (cine && !force && !fullTaskFrame && Number.isFinite(dest.lat) && Number.isFinite(dest.lng)) {
    // Thermal lock: pivot on the thermal core (blended by the lock weight) so
    // the subject circles INSIDE the frame while the terrain holds still.
    if (cine.core && Number.isFinite(cine.core.lat) && Number.isFinite(cine.core.lon)) {
      const w = Math.max(0, Math.min(1, Number(cine.lock) || 0));
      dest = L.latLng(
        dest.lat + (cine.core.lat - dest.lat) * w,
        followCtx.s3dWrapLon(dest.lng + (cine.core.lon - dest.lng) * w)
      );
    }
    const nowC = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const spd = followCtx.replayActive() ? Math.max(1, Number(followCtx.replaySpeed()) || 1) : 1;
    if (!followCtx.cineGimbalCenter || !Number.isFinite(followCtx.cineGimbalCenter.lat) || !Number.isFinite(followCtx.cineGimbalCenter.lng)) {
      followCtx.cineGimbalCenter = { lat: dest.lat, lng: dest.lng, atMs: nowC, prevLat: dest.lat, prevLng: dest.lng, velEastMps: 0, velNorthMps: 0 };
    } else {
      const gc = followCtx.cineGimbalCenter;
      const dtS = Math.max(0, Math.min(0.25, (nowC - (gc.atMs || nowC)) / 1000));
      // The recovery guard tightens the tau but keeps it an ease: bringing a
      // lost subject back must never teleport the camera (no sudden moves).
      const tauBase = followCtx.cineSubjectGuardOn ? followCtx.CINE_GIMBAL_CENTER_TAU_GUARD_S() : followCtx.CINE_GIMBAL_CENTER_TAU_S();
      const tauEff = Math.max(tauBase / spd, followCtx.CINE_GIMBAL_CENTER_TAU_MIN_S());
      // Velocity feedforward: an exponential ease trails a moving target by
      // vel*tau; dest swings km/s during orbit/pitch transitions (solver
      // shift rotating with bearing), so aim at dest + vel*tauEff instead.
      const lonMgc = 111320 * Math.max(0.2, Math.cos(dest.lat * Math.PI / 180));
      if (dtS > 0.001 && Number.isFinite(gc.prevLat) && Number.isFinite(gc.prevLng)) {
        const vE = (followCtx.s3dWrapLon(dest.lng - gc.prevLng) * lonMgc) / dtS;
        const vN = ((dest.lat - gc.prevLat) * 111320) / dtS;
        const nv = cineGimbalVelocityStep(gc.velEastMps, gc.velNorthMps, vE, vN, dtS);
        gc.velEastMps = nv.eastMps; gc.velNorthMps = nv.northMps;
      }
      gc.prevLat = dest.lat; gc.prevLng = dest.lng;
      const pred = cineGimbalPredOffsetM(gc.velEastMps, gc.velNorthMps, tauEff);
      const tgtLat = dest.lat + pred.northM / 111320;
      const tgtLng = followCtx.s3dWrapLon(dest.lng + pred.eastM / lonMgc);
      const k = dtS > 0 ? 1 - Math.exp(-dtS / tauEff) : 0;
      gc.lat += (tgtLat - gc.lat) * k;
      gc.lng = followCtx.s3dWrapLon(gc.lng + (followCtx.s3dWrapLon(tgtLng - gc.lng)) * k);
      gc.atMs = nowC;
    }
    dest = L.latLng(followCtx.cineGimbalCenter.lat, followCtx.cineGimbalCenter.lng);
  }
  // Leaflet is hidden in 3D. Move its state only when the mirror is meaningfully
  // off (syncing a hidden map every tick just churns its move handlers) and tag
  // the moveend with the expected camera so the two maps do not ping-pong.
  // During the cinematic the 3D camera moves every tick, so a full setView on
  // the invisible 2D map (every marker repositioned) is pure per-frame
  // overhead: throttle it, and let the next normal tick re-sync exactly.
  // FPV syncs its own mirror below.
  const mirrorThrottled = !!cine && use3D && performance.now() - followCtx.lastLeafletMirrorMs < 500;
  if (!mirrorThrottled) followCtx.lastLeafletMirrorMs = performance.now();
  const mirrorMoved = !mirrorThrottled && followCtx.map().getCenter().distanceTo(dest) > followCtx.FOLLOW_MIRROR_MIN_M();
  if (use3D) {
    if (!fpvOnly && mirrorMoved) followCtx.armLeafletCameraStop(dest.lat, dest.lng, followCtx.map().getZoom());
    followCtx.arm3DCameraStop(dest.lng, dest.lat, cineTargetZoom != null ? cineTargetZoom : followCtx.map3d().getZoom());
  }
  if (!fpvOnly && mirrorMoved) {
    followCtx.map().setView(dest, followCtx.map().getZoom(), { animate: use3D ? false : animate, duration: panDuration });
  }
  if (use3D) {
    if (fpvOnly) {
      // Eye altitude and the ground-clearance lift are applied inside
      // applyFpvCamera (smoothed + eased there); Leaflet mirror stays in sync
      // near the aircraft.
      if (followCtx.map().getCenter().distanceTo(ground) > followCtx.FOLLOW_MIRROR_MIN_M()) {
        followCtx.armLeafletCameraStop(lat, lon, followCtx.map().getZoom());
        followCtx.map().setView(ground, followCtx.map().getZoom(), { animate: false });
      }
      followCtx.arm3DCameraStop(lon, lat, followCtx.map3d().getZoom());
      followCtx.applyFpvCamera(lat, lon, alt, { animate, force, durationMs: force ? 350 : 180 });
      followCtx.syncWatchHud();
      if (align3D) start3DFollowAlign(addr, 80);
      return true;
    }
    // Edge corrections now ease exactly like explicit recenters; non-chase
    // replay keeps a shorter duration so the animation lands before its next
    // 200 ms update, while chase overlaps 240 ms eases for smooth sliding.
    // Chase/CC updates every tick; jumpTo avoids overlapping ease lag during circling.
    // Cine (live and replay) uses jumpTo like chase: the director already
    // rate-limits/eases every pose channel, while a restarted per-frame easeTo never
    // reaches a new shot's target pose (Dec 30 2026). s3dSetCameraMoving holds across
    // the synchronous jumpTo move/moveend pair so DOM SVG markers stay glued to 3D
    // projections. Non-cine replay chase still eases to keep move events firing.
    const isReplayChaseEase = followCtx.replayActive() && chaseActive && !cine;
    const ease3D = isReplayChaseEase || (animate && !(chaseActive && !force) && !cine);
    const duration3D = force
      ? Math.round(panDuration * 1000)
      : (isReplayChaseEase ? Math.max(140, Math.round(panDuration * 500)) : Math.round(panDuration * 600));
    const orientation = {};
    if (chaseActive) {
      if (!(followCtx.replayPanGestureActive && ccOnlyActive)) {
        orientation.pitch = chasePitch != null
          ? chasePitch
          : (Number.isFinite(followCtx.chaseTerrainPitchValue) ? followCtx.chaseTerrainPitchValue : followCtx.REPLAY_CHASE_PITCH());
      }
      if (Number.isFinite(chaseHeading)) orientation.bearing = chaseHeading;
      // Cinematic roll (bank) and Dutch angle (tilted horizon for tension)
      if (cine && Math.abs(cine.roll) > 0.05) {
        orientation.roll = cine.roll;
        followCtx.cineRollApplied = true;
      } else if (followCtx.cineRollApplied) {
        orientation.roll = 0;
        followCtx.cineRollApplied = false;
      }
      if (cine && Math.abs(cine.dutch) > 0.05) {
        // Dutch angle: combine with roll for tilted horizon effect
        orientation.roll = (orientation.roll || 0) + cine.dutch;
      }
      // Cinematic dolly zoom, smoothed (Dec 24 2026): ease the APPLIED zoom
      // toward the target (tau 0.35 s wall) - applying the latch-quantised
      // target directly made zoom move in bursts (17-34% zero zoom steps in
      // axis traces) while bearing/pitch moved continuously. Reseeds after
      // >1 s gaps (pause/seek) so it never crawls back from a stale value.
      if (cineTargetZoom != null) {
        const zoomNowApplied = Number(followCtx.map3d().getZoom?.()) || cineTargetZoom;
        const nowZ = performance.now();
        const rawDtZ = cineZoomSmoothAtMs ? (nowZ - cineZoomSmoothAtMs) / 1000 : 0;
        if (cineZoomSmooth == null || !Number.isFinite(cineZoomSmooth)) cineZoomSmooth = zoomNowApplied;
        else if (rawDtZ > 1) cineZoomSmooth = cineTargetZoom;
        cineZoomSmoothAtMs = nowZ;
        cineZoomSmooth = cineZoomSmoothStep(cineZoomSmooth, cineTargetZoom, Math.max(0, Math.min(0.25, rawDtZ)));
        if (Math.abs(cineZoomSmooth - zoomNowApplied) > 0.001) orientation.zoom = cineZoomSmooth;
      }
      // Cinematic elevation (crane, low shots, landing descent, etc.)
      if (cine && Math.abs(cine.elevation) > 1) {
        const baseElev = Number.isFinite(orientation.elevation) ? orientation.elevation : 0;
        orientation.elevation = baseElev + cine.elevation;
      }
      // Chase owns its elevation: the anticipatory terrain-riding lift keeps
      // the drone above the corridor DEM so MapLibre's collision raise stays
      // dormant (it re-solves pitch abruptly — the pre-P1 chase bounce).
      const chaseElev = followCtx.ccChaseElevation(dest, orientation);
      if (Number.isFinite(chaseElev)) orientation.elevation = chaseElev;
      // Low shot: aim the eye below the subject (MapLibre can't look up, so
      // this is the grazing-angle approximation of a from-below view), never
      // below the terrain under the camera. Zoom breathing makes it dolly.
      // The offset is capped by cineUpdate's framing guard, and the
      // terrain-riding lift still wins whenever it would put the eye into the
      // corridor DEM (otherwise low shots lost the subject into the ground).
      const belowM = cine ? Math.max(0, Number(cine.belowM) || 0) : 0;
      if (belowM > 0 && Number.isFinite(alt)) {
        const ref = followCtx.camEyeFromCenter(dest.lat, dest.lng, 0, Number(followCtx.map3d().getZoom?.()),
          Number.isFinite(orientation.pitch) ? orientation.pitch : 14,
          Number.isFinite(orientation.bearing) ? orientation.bearing : 0);
        const offsetM = ref && Number.isFinite(ref.alt) ? ref.alt : 0;
        let eyeAlt = alt - belowM;
        // Keep the eye above the terrain ahead too, or MapLibre's collision
        // correction re-solves the camera abruptly.
        let floor = followCtx.rawTerrainMaxM(dest.lng, dest.lat);
        if (Number.isFinite(orientation.bearing)) {
          for (const dM of [300, 800]) {
            const pt = followCtx.stationRangePointKm(dest.lat, dest.lng, orientation.bearing, dM / 1000);
            const e = pt ? followCtx.rawTerrainMaxM(pt[1], pt[0]) : null;
            if (e != null && (floor == null || e > floor)) floor = e;
          }
        }
        if (Number.isFinite(floor)) eyeAlt = Math.max(eyeAlt, floor + 40);
        const centreElev = eyeAlt - offsetM;
        if (Number.isFinite(centreElev)) {
          // Smooth the below-shot elevation (Dec 25 2026 trace): raw centreElev
          // steps by >1 km in one apply when a DEM tile lands under the floor
          // samples, bypassing every ccChaseElevation filter — a visible
          // eye-height pop. Exp-ease it with the cine output tau, seeded from
          // the chase elevation so (re-)entry never snaps either.
          const nowB = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          const dtB = cineBelowElevAtMs ? Math.min(0.25, Math.max(0, (nowB - cineBelowElevAtMs) / 1000)) : 0;
          cineBelowElevAtMs = nowB;
          // Seed from the last APPLIED elevation, never chaseElev: the cine-exit
          // reset block can null this state on a single terrain-gate-flicker tick
          // mid-flight, and reseeding to chaseElev then pops by the full
          // below-offset in one apply (Dec 25 2026 re-trace: 1644 m step).
          if (!Number.isFinite(cineBelowElevSmooth)) cineBelowElevSmooth = Number.isFinite(lastAppliedCenterElevationM) ? lastAppliedCenterElevationM : (Number.isFinite(chaseElev) ? chaseElev : centreElev);
          else cineBelowElevSmooth += (centreElev - cineBelowElevSmooth) * (1 - Math.exp(-dtB / CC_ELEV_OUTPUT_TAU_CINE_S));
          orientation.elevation = Number.isFinite(chaseElev)
            ? Math.max(cineBelowElevSmooth, chaseElev)
            : cineBelowElevSmooth;
        }
      }
      // NOTE: no state reset when belowM == 0 — the smoother stays warm across
      // shot blends and terrain-gate flicker ticks (see seed note above).
      // Crane lift rides on top of the terrain-safe elevation: the old path
      // fed it into cinePose.elevation, which chase elevation always
      // overwrote, so crane shots never actually lifted.
      if (cine && Math.abs(cine.crane) > 1) {
        orientation.elevation = (Number.isFinite(orientation.elevation) ? orientation.elevation : 0) + cine.crane;
      }
      // Eye-lift lever: when the eye sits below the subject and the shot does
      // not intend that (belowM), no centre shift can frame the subject at
      // moderate pitch (the axis is too depressed). Raise the applied centre
      // elevation toward subject level (rate-limited 300 m/s) so the next
      // tick's centre solver sees an above-subject eye and centres the shot.
      // Terrain-safe: raising the eye only adds clearance. Dec 24 2026.
      if (!cine) { cineEyeLiftM = 0; cineEyeLiftAtMs = 0; cineEyeLiftWantSmooth = 0; }
      const frameAlt = Number.isFinite(camAlt) ? camAlt : alt;
      if (cine && !(Number(cine.belowM) > 60) && Number.isFinite(frameAlt)) {
        const zoomEL = Number.isFinite(cineTargetZoom) ? cineTargetZoom : Number(followCtx.map3d().getZoom?.());
        const pitchEL = Number.isFinite(orientation.pitch) ? orientation.pitch : chasePitch;
        const bearingEL = Number.isFinite(orientation.bearing) ? orientation.bearing : chaseHeading;
        const ecPrevEL = Number(lastAppliedCenterElevationM ?? followCtx.map3d().getCenterElevation?.());
        const baseElevEL = Number.isFinite(orientation.elevation) ? orientation.elevation
          : (Number.isFinite(ecPrevEL) ? ecPrevEL - cineEyeLiftM : NaN);
        const eye0EL = (Number.isFinite(baseElevEL) && Number.isFinite(zoomEL) && Number.isFinite(pitchEL))
          ? followCtx.camEyeFromCenter(dest.lat, dest.lng, 0, zoomEL, pitchEL, bearingEL) : null;
        if (eye0EL && Number.isFinite(eye0EL.alt)) {
          const nowEL = performance.now();
          const dtEL = cineEyeLiftAtMs ? Math.max(0, Math.min(0.5, (nowEL - cineEyeLiftAtMs) / 1000)) : 0;
          cineEyeLiftAtMs = nowEL;
          // Size the margin for a speed-adaptive eye-to-subject distance on
          // axis (dx = margin*tan(P) in the centred branch), clamped [400,2600]m.
          const spdMpsEL = tourSubj ? Number(tourSubj.speedKmh) / 3.6
            : (followCtx.replayActive() ? Number(subject?.speed) : Number(subject?.speed) / 3.6);
          const dxMinEL = cineMinSubjectDistanceM(spdMpsEL, followCtx.replayActive() ? Number(followCtx.replaySpeed()) : 1);
          const tanEL = Math.tan(Math.max(0.05, Math.min(85, pitchEL)) * Math.PI / 180);
          const marginEL = Math.max(400, Math.min(2600, dxMinEL / Math.max(tanEL, 0.05)));
          let wantLiftEL = Math.max(0, (frameAlt + marginEL) - (baseElevEL + eye0EL.alt));
          // Anticipatory lift (Dec 24 2026): also satisfy the eye margin at
          // the director's TARGET pitch, so the eye is already raised when
          // the pitch ease crosses the infeasible band (68-74deg at high
          // replay speed the subject exits top for the remaining transition).
          if (Number.isFinite(cine.pitchTarget) && Math.abs(cine.pitchTarget - pitchEL) > 1) {
            const eye0T = followCtx.camEyeFromCenter(dest.lat, dest.lng, 0, zoomEL, cine.pitchTarget, bearingEL);
            if (eye0T && Number.isFinite(eye0T.alt)) {
              const tanT = Math.tan(Math.max(0.05, Math.min(85, cine.pitchTarget)) * Math.PI / 180);
              const marginT = Math.max(400, Math.min(2600, dxMinEL / Math.max(tanT, 0.05)));
              wantLiftEL = Math.max(wantLiftEL, (frameAlt + marginT) - (baseElevEL + eye0T.alt));
            }
          }
          // Smooth the want target to prevent lift<->solver/elevation feedback
          // oscillation (diag: elev rev52/rev15). Rise promptly, drop slowly.
          const wantTau = wantLiftEL > cineEyeLiftWantSmooth ? 0.6 : 2.2;
          cineEyeLiftWantSmooth += (wantLiftEL - cineEyeLiftWantSmooth) * (1 - Math.exp(-dtEL / Math.max(0.05, wantTau)));
          if (!Number.isFinite(cineEyeLiftWantSmooth)) cineEyeLiftWantSmooth = wantLiftEL;
          const liftRateEL = 180 * (followCtx.replayActive() ? Math.min(3, Math.sqrt(Math.max(1, Number(followCtx.replaySpeed()) || 1))) : 1);
          cineEyeLiftM = cineEyeLiftStep(cineEyeLiftM, cineEyeLiftWantSmooth, dtEL, liftRateEL);
          if (cineEyeLiftM > 0.5) orientation.elevation = baseElevEL + cineEyeLiftM;
        }
      }
      // Climb framing guard (see climbFrameStep): flatten the pitch and, if
      // that is not enough, raise the aim so a climbing subject stays in
      // frame. Runs last so it sees the final pitch/elevation of this apply.
      // Skipped in cinematic mode: it flattens toward top-down whenever the
      // subject is above the eye (which below/offset shots do on purpose), so
      // every scene collapsed to the same top view with the aircraft at the
      // screen bottom. The director has its own subject-keeping (gimbal,
      // widen, trim); this guard stays a plain-chase instrument.
      if (!force && !fullTaskFrame && !cine && Number.isFinite(alt)) {
        const zoomNow = Number(followCtx.map3d().getZoom?.()) || 0;
        const bearingNow = Number.isFinite(orientation.bearing) ? orientation.bearing : 0;
        const pitchBefore = Number.isFinite(orientation.pitch) ? orientation.pitch : followCtx.REPLAY_CHASE_PITCH();
        const elevBefore = Number.isFinite(orientation.elevation) ? orientation.elevation : 0;
        const eyeNow = followCtx.camEyeFromCenter(dest.lat, dest.lng, elevBefore, zoomNow, pitchBefore, bearingNow);
        if (eyeNow && Number.isFinite(eyeNow.alt)) {
          const horizM = followCtx.distMeters(eyeNow.lat, eyeNow.lng, lat, lon);
          const thetaBelowDeg = horizM > 30 ? Math.atan2(eyeNow.alt - alt, horizM) * 180 / Math.PI : 90;
          const nowCg = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          const dtCg = climbGuardAtMs ? Math.max(0, Math.min(0.25, (nowCg - climbGuardAtMs) / 1000)) : 0;
          climbGuardAtMs = nowCg;
          // The aim may lift by up to one visible ground span (same idea as
          // the forward-lead cap): a fixed cap loses a long climb.
          const vhCg = Number(followCtx.s3dViewportSize()?.height) || 0;
          const mppCg = (40075016.686 * Math.max(0.05, Math.cos(lat * Math.PI / 180))) / (512 * Math.pow(2, Math.max(0, Math.min(24, zoomNow))));
          const spanCg = vhCg > 0 ? mppCg * vhCg / Math.max(0.25, Math.sin(Math.max(8, Math.min(78, pitchBefore)) * Math.PI / 180)) : 0;
          const liftCapM = Math.max(1500, Math.min(6000, spanCg));
          const cg = climbFrameStep({ cut: climbGuardCutDeg, lift: climbGuardLiftM },
            { pitch: pitchBefore, thetaDeg: thetaBelowDeg, horizM, dvM: Math.max(0, alt - eyeNow.alt), dtS: dtCg, capM: liftCapM });
          climbGuardCutDeg = cg.cut; climbGuardLiftM = cg.lift;
          if (climbGuardCutDeg > 0.01) orientation.pitch = Math.max(CLIMB_GUARD_FLOOR_PITCH, pitchBefore - climbGuardCutDeg);
          if (climbGuardLiftM > 0.5) orientation.elevation = elevBefore + climbGuardLiftM;
        }
      }
    }
    // Final applied slew limiter (cine only, Dec 25 2026 trace): the landing
    // whip measured 75-85 deg/s bearing and 40-48 deg/s pitch sustained at the
    // landing_approach switch (transition warp x noisy low-speed course),
    // past every director ease cap's intent. Cap the APPLIED pose change in
    // wall time — legitimate moves (shot eases, manual blends) stay far below
    // these rates; only whip-class motion is clipped. Seeds on engagement and
    // reseeds after >1 s gaps (pause/seek), mirroring the zoom smooth.
    if (cine) {
      const nowApply = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const rawDtApply = cineApplySmoothAtMs ? (nowApply - cineApplySmoothAtMs) / 1000 : 0;
      if (cineApplySmoothBearing == null || cineApplySmoothPitch == null || cineApplySmoothElev == null || rawDtApply > 1) {
        cineApplySmoothBearing = Number.isFinite(orientation.bearing) ? orientation.bearing : null;
        cineApplySmoothPitch = Number.isFinite(orientation.pitch) ? orientation.pitch : null;
        cineApplySmoothElev = Number.isFinite(orientation.elevation) ? orientation.elevation : null;
      } else {
        const dtApply = Math.min(0.25, Math.max(0, rawDtApply));
        if (Number.isFinite(orientation.bearing) && cineApplySmoothBearing != null) {
          const dB = ((orientation.bearing - cineApplySmoothBearing + 540) % 360) - 180;
          const maxB = 24 * dtApply;
          cineApplySmoothBearing = ((cineApplySmoothBearing + Math.max(-maxB, Math.min(maxB, dB))) % 360 + 360) % 360;
          orientation.bearing = cineApplySmoothBearing;
        }
        if (Number.isFinite(orientation.pitch) && cineApplySmoothPitch != null) {
          const dP = orientation.pitch - cineApplySmoothPitch;
          const maxP = 12 * dtApply;
          cineApplySmoothPitch += Math.max(-maxP, Math.min(maxP, dP));
          orientation.pitch = cineApplySmoothPitch;
        }
        // Elevation channel (Dec 25 2026 re-traces): >1 km single-apply steps
        // persisted through source smoothing via branch switches between the
        // below-shot and chase elevations. Bound the APPLIED elevation:
        // falls are capped harder (the jarring direction); rises keep a
        // generous rate so terrain-clearance climbs are never meaningfully
        // delayed (MapLibre's own collision raise remains the backstop).
        if (Number.isFinite(orientation.elevation) && cineApplySmoothElev != null) {
          const dE = orientation.elevation - cineApplySmoothElev;
          const maxUp = 500 * dtApply;
          const maxDown = 220 * dtApply;
          const stepE = Math.max(-maxDown, Math.min(maxUp, dE));
          cineApplySmoothElev += stepE;
          orientation.elevation = cineApplySmoothElev;
        }
      }
      cineApplySmoothAtMs = nowApply;
    }
    if (Number.isFinite(orientation.elevation)) lastAppliedCenterElevationM = orientation.elevation;
    if (cine) {
      followCtx.cineTracePush({
        t: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
        pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : NaN,
        bearing: Number.isFinite(orientation.bearing) ? orientation.bearing : NaN,
        zoom: Number.isFinite(cineTargetZoom) ? cineTargetZoom : Number(followCtx.map3d().getZoom?.()),
        elev: Number.isFinite(orientation.elevation) ? orientation.elevation : NaN,
        below: Number(cine.belowM) || 0,
        travel: Number(tourSubj?.travelWeight) || 0
      });
    }
    if (ease3D) followCtx.map3d().easeTo({ center: [dest.lng, dest.lat], duration: duration3D, ...orientation });
    else {
      const reqZoom = followCtx.map3d().getZoom();
      followCtx.map3d().jumpTo({ center: [dest.lng, dest.lat], ...orientation });
      followCtx.camProbeNote(chaseActive ? 'cc' : 'follow3d', {
        zoom: reqZoom,
        pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : null,
        bearing: Number.isFinite(orientation.bearing) ? orientation.bearing : null,
        elevation: Number.isFinite(orientation.elevation) ? orientation.elevation : null,
        centerLat: dest.lat, centerLng: dest.lng
      });
    }
    if (align3D && !(chaseActive && !force)) start3DFollowAlign(addr, ease3D ? Math.round(panDuration * 1000) + 60 : 60);
    // Subject-loss counter + recovery guard (diagnostics): measured after the
    // camera pose is applied. Whole-task frames deliberately centre the task,
    // not the pilot, so they never count. The guard uses hysteresis (engage
    // 60 px outside, release 20 px inside); while engaged the next tick drops
    // the chase/cine lead and snaps the gimbal centre, so a lost subject is
    // brought back instead of staying lost for the whole lag.
    if (cine && !fullTaskFrame) {
      const pos = followCtx.cineSubjectScreenPos(lat, lon, alt);
      const nowW = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      // Loss counter (diagnostic): measured on the ACTUAL position against the
      // real viewport, as documented. A null position is "unknown", never a loss.
      if (pos) {
        const inView = !pos.behind && pos.x >= 0 && pos.x <= pos.w && pos.y >= 0 && pos.y <= pos.h;
        followCtx.cineNoteSubjectLoss(inView, nowW, {
          pitch: Number(followCtx.map3d().getPitch?.()), zoom: Number(followCtx.map3d().getZoom?.()),
          x: pos.x, y: pos.y, w: pos.w, h: pos.h, behind: !!pos.behind,
        });
      } else {
        followCtx.cineNoteSubjectLoss(null, nowW, {});
        // Keep the trim clock current on skipped ticks too: otherwise the
        // resume step integrates seconds of wall time into one apply (the
        // Dec 24 pitch-jump mechanism); the applied-trim slew above is the
        // second guard.
        followCtx.cineFrameTrimAtMs = nowW;
      }
      if (pos) {
        const isLowAngleGuard = !!(cine && cine.belowM > 0);
        const isIntentionalOffset = cine && Math.abs(cine.forwardM) > 1;
        // Intentional-offset shots (Side Profile, Wide Establish, etc.) never
        // get their authored forwardM offset defeated by a stale guard from a
        // previous non-offset shot.
        if (isIntentionalOffset) { followCtx.cineSubjectGuardOn = false; followCtx.cineFrameTrimDeg = 0; followCtx.cineFrameTrimAtMs = nowW; }

        // Predictive framing (user directive Dec 23 2026): the subject's path
        // is known (replay) or inferable from course and speed (live), so the
        // comfortable area is held by steering on where the subject WILL be,
        // smoothly, rather than reacting after it has left.
        // subject.speed is m/s in replay and km/h live (see the cine input above).
        const speedKmh = Number(followCtx.replayActive()
          ? Number(subject?.speed) * 3.6
          : (subject?.speed ?? subject?.gs ?? 0));
        const speedMps = Number.isFinite(speedKmh) ? speedKmh / 3.6 : 0;
        const courseDeg = Number(subject?.course);
        const predTime = 1.5; // seconds ahead to predict
        let predPos = pos;
        let predicted = false;
        if (followCtx.replayActive() && !tourSubj && typeof followCtx.interpolateReplayFocusPosition === 'function') {
          // Replay: the trajectory is known up front - use the real future
          // position instead of a straight-line extrapolation.
          const future = followCtx.interpolateReplayFocusPosition(followCtx.replayTsMs() + predTime * 1000);
          if (future) {
            predPos = followCtx.cineSubjectScreenPos(future.lat, future.lon, future.alt ?? alt) || pos;
            predicted = true;
          }
        }
        if (!predicted && speedMps > 0.5 && Number.isFinite(courseDeg)) {
          const dLat = (speedMps * predTime * Math.cos(courseDeg * Math.PI / 180)) / 111000;
          const dLon = (speedMps * predTime * Math.sin(courseDeg * Math.PI / 180)) /
            (111000 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
          predPos = followCtx.cineSubjectScreenPos(lat + dLat, lon + dLon, alt) || pos;
        }
        const p = predPos;
        // Comfortable area: the central 60% (20% margin all sides, same as
        // follow). Positive = predicted OUTSIDE that area.
        const edge = followCtx.FOLLOW_EDGE_MARGIN();
        const deadLeft = pos.w * edge;
        const deadRight = pos.w * (1 - edge);
        const deadTop = pos.h * edge;
        const deadBottom = pos.h * (1 - edge);
        const margin = Math.max(deadLeft - p.x, p.x - deadRight, deadTop - p.y, p.y - deadBottom);
        // Pull back before leaving: widening re-frames the subject without a
        // pitch guess and is the gentlest correction available. Applies even to
        // intentional-offset shots. Trigger early (well inside 60% box) so
        // correction is smooth/proactive.
        if (margin > -140) followCtx.cineFrameWidenUntilMs = nowW + 8000;
        if (!isIntentionalOffset) {
          // The guard engages proactively inside the comfortable 60% area
          // and releases only when clearly back inside (hysteresis avoids pump).
          // It drops the chase lead and cinematic forward offset so the frame
          // can be re-acquired.
          followCtx.cineSubjectGuardOn = margin > (followCtx.cineSubjectGuardOn ? -90 : -60);
          // Gentle pitch trim near the vertical edge (rate-limited below):
          // a nudge, not a snap.
          const vertOffPx = Math.max(0, deadTop - p.y, p.y - deadBottom);
          const belowPx = Math.max(0, p.y - deadBottom);
          const trimMax = belowPx > 0 ? followCtx.CINE_FRAME_TRIM_MAX_DEG() * 1.7 : followCtx.CINE_FRAME_TRIM_MAX_DEG();
          const edgeDistPx = Math.min(p.y - deadTop, deadBottom - p.y); // + = inside the comfortable area
          const proxW = vertOffPx > 0 ? 0 : Math.max(0, Math.min(1, 1 - Math.max(0, edgeDistPx) / 100));
          const turnRate = Number.isFinite(cine?.turnRateDegS) ? cine.turnRateDegS : 0;
          const predPitch = proxW * Math.max(-4, Math.min(4, -turnRate * 0.2));
          const reactive = vertOffPx > 0
            ? -Math.min(trimMax, 4 + (vertOffPx / Math.max(1, p.h)) * 12)
            : (isLowAngleGuard && p.y > p.h * 0.6 ? -Math.min(trimMax * 0.5, 2 + (p.y / p.h) * 6) : 0);
          // Anticipate only while the subject is actually closing on an edge:
          // a constant bias whenever it sits near one just fought the shot.
          const closing = vertOffPx > 0 ||
            (p.y < deadTop && p.y < pos.y) || (p.y > deadBottom && p.y > pos.y);
          const anticipatory = closing ? -Math.min(trimMax * 0.5, proxW * 4) : 0;
          const trimWant = reactive + anticipatory + predPitch;
          // Clamp to ~2 ticks: a skipped-block gap must never integrate into
          // one multi-degree step (Dec 24 jump). Steady ticks run at the
          // apply cadence, far below this.
          const dtT = Math.max(0, Math.min(0.1, (nowW - (followCtx.cineFrameTrimAtMs || nowW)) / 1000));
          followCtx.cineFrameTrimAtMs = nowW;
          const distFactor = Math.min(3, 1 + Math.max(0, margin) / 60);
          const trimRate = followCtx.CINE_FRAME_TRIM_RATE_DEG_S() * distFactor * (belowPx > 0 ? 2 : 1);
          const step = trimRate * dtT;
          followCtx.cineFrameTrimDeg += Math.max(-step, Math.min(step, trimWant - followCtx.cineFrameTrimDeg));
          if (Math.abs(followCtx.cineFrameTrimDeg) < 0.05) followCtx.cineFrameTrimDeg = 0;
        }
      }
    }
  }
  return true;
}
function isFollowedMapMarker(marker) {
  if (!marker || followCtx.replayActive()) return false;
  const addr = marker._data?.address;
  return !!addr && followCtx.followedAddress() === addr;
}

export function initFollowCamera(c) {
  followCtx = c;
}

export { followFramingRadiusM, followFramingZoom2D, followFramingZoom3D, activeFollowAddress, followChasePitchTarget, syncChaseTerrainPitch, smoothCameraAltitude, pointOutsideFollowBand, pauseFollowCentering, stop3DFollowAlign, align3DFollowedMarker, start3DFollowAlign, unclusterFollowedMarker, ensureFollowTrackSelected, focusFollowedOnMap, liveFollowExtrapMaxAgeMs, liveFollowTurnRateCap, resetLiveFollowSmooth, stepLiveFollowSmooth, liveFollowDisplayPos, ensureLiveFollowSmoothRaf, stopLiveFollowSmoothRaf, chaseCourseForMode, chaseLeadCameraCenter, centerOnFollowed, isFollowedMapMarker };

// Replay camera: centre/lead/smoothed camera math, manual pan, chase pose and
// terrain pitch for the replay camera. Extracted from app.js Dec 21 2026. Live
// state stays in app.js and is reached through replayCtx accessors.

let replayCtx = null;

function s3dReplayCameraCenter(lng, lat, altMSL, bearingOverride = null, pitchOverride = null, speedMps = null, replaySpeed = null) {
  const ground = L.latLng(lat, lng);
  if (!replayCtx.map3dReady() || !replayCtx.map3d() || !Number.isFinite(lng) || !Number.isFinite(lat)) return ground;
  // Camera positioning uses the reported altitude as-is; the marker/line
  // clearance rule (ground + 12 m) must not lift the camera.
  const renderAlt = Number.isFinite(altMSL)
    ? Number(altMSL)
    : (replayCtx.s3dTerrainMaxM(lng, lat) ?? 0);
  if (!(renderAlt > 0)) return replayCtx.s3dCameraCenterForPoint(lng, lat, altMSL, bearingOverride, pitchOverride, undefined, speedMps, replaySpeed) || ground;
  const pitchDeg = Number.isFinite(pitchOverride) ? pitchOverride : (Number(replayCtx.map3d().getPitch?.()) || 0);
  const bearingDeg = Number.isFinite(bearingOverride) ? bearingOverride : (Number(replayCtx.map3d().getBearing?.()) || 0);
  const sig = [
    replayCtx.replayFollowAddress() || '',
    replayCtx.map3d().getZoom?.(),
    pitchDeg,
    bearingDeg,
    // Centre-elevation bucket (Dec 24 2026): the eye-aware solver offset is
    // not altitude-proportional (Ec term + distance floor), so a ratio
    // cached at one elevation misplaces dest by ~km after descent/climb.
    // Recompute the ratio when the applied elevation moves ~250 m.
    Math.round((Number(lastAppliedCenterElevationM ?? replayCtx.map3d().getCenterElevation?.()) || 0) / 250)
  ].map(v => typeof v === 'string' ? v : Math.round((Number(v) || 0) * 100)).join(':');
  if (replayCtx.s3dReplayCenterSig !== sig || !replayCtx.s3dReplayCenterRatio) {
    const corrected = replayCtx.s3dCameraCenterForPoint(lng, lat, altMSL, bearingDeg, pitchDeg, undefined, speedMps, replaySpeed);
    if (!corrected || !Number.isFinite(corrected.lat) || !Number.isFinite(corrected.lng)) return ground;
    const metersPerLng = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
    replayCtx.s3dReplayCenterRatio = {
      northPerM: (corrected.lat - lat) * 111320 / renderAlt,
      eastPerM: (corrected.lng - lng) * metersPerLng / renderAlt
    };
    replayCtx.s3dReplayCenterSig = sig;
  }
  // A DEM tile can finish loading mid-replay and change the rendered altitude
  // by tens of metres. Ease the correction instead of snapping the camera.
  if (replayCtx.s3dReplaySmoothSig !== sig || replayCtx.s3dReplaySmoothAlt == null) {
    replayCtx.s3dReplaySmoothAlt = renderAlt;
    replayCtx.s3dReplaySmoothSig = sig;
  } else {
    replayCtx.s3dReplaySmoothAlt += (renderAlt - replayCtx.s3dReplaySmoothAlt) * 0.25;
  }
  const metersPerLng = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
  return L.latLng(
    lat + replayCtx.s3dReplayCenterRatio.northPerM * replayCtx.s3dReplaySmoothAlt / 111320,
    replayCtx.s3dWrapLon(lng + replayCtx.s3dReplayCenterRatio.eastPerM * replayCtx.s3dReplaySmoothAlt / metersPerLng)
  );
}
function replayCameraCenterNow() {
  if (replayCtx.map3dReady() && replayCtx.map3dActive() && !replayCtx.map3dPaused()) {
    const c = replayCtx.map3d()?.getCenter?.();
    if (c) {
      const lng = Array.isArray(c) ? c[0] : c.lng;
      const lat = Array.isArray(c) ? c[1] : c.lat;
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        return L.latLng(lat, replayCtx.s3dWrapLon(lng));
      }
    }
  }
  return replayCtx.map().getCenter?.() || null;
}
function clearReplayFollowOffset() {
  if (replayCtx.replayPanEndTimer !== null) {
    clearTimeout(replayCtx.replayPanEndTimer);
    replayCtx.replayPanEndTimer = null;
  }
  replayCtx.replayPanGestureActive = false;
  replayCtx.replayPanStartTarget = null;
  replayCtx.replayPanStartPitch = null;
  replayCtx.replayPanStartZoom = null;
  replayCtx.replayFollowOffset = null;
  // Manual CC zoom/pitch overrides are part of replay framing; clear them on
  // recenter/mode transitions so the camera returns to default chase framing.
  replayCtx.chaseUserAdjusted = false;
  replayCtx.chaseUserZoom = null;
  replayCtx.chaseUserPitch = null;
  replayCtx.chaseUserPitchSet = false;
}
function beginReplayManualPan() {
  if (!replayCtx.activeFollowAddress()) return false;
  // A new pointer gesture supersedes a pending wheel timeout; otherwise the
  // timer could commit the offset in the middle of a drag.
  if (replayCtx.replayPanEndTimer !== null) {
    clearTimeout(replayCtx.replayPanEndTimer);
    replayCtx.replayPanEndTimer = null;
  }
  if (!replayCtx.replayPanGestureActive) {
    replayCtx.replayPanStartTarget = replayCtx.replayLeadCenter || replayCameraCenterNow();
    replayCtx.replayPanStartPitch = Number(replayCtx.map3d()?.getPitch?.());
    replayCtx.replayPanStartZoom = Number(replayCtx.map3d()?.getZoom?.());
    replayCtx.replayPanGestureActive = true;
  }
  replayCtx.stop3DFollowAlign();
  replayCtx.syncRecenterButton();
  return true;
}
function endReplayManualPan() {
  if (!replayCtx.replayPanGestureActive) return false;
  const actual = replayCameraCenterNow();
  if (actual && replayCtx.replayPanStartTarget) {
    const deltaLat = actual.lat - replayCtx.replayPanStartTarget.lat;
    const deltaLng = replayCtx.s3dWrapLon(actual.lng - replayCtx.replayPanStartTarget.lng);
    const prev = replayCtx.replayFollowOffset;
    replayCtx.replayFollowOffset = L.latLng((prev?.lat || 0) + deltaLat, replayCtx.s3dWrapLon((prev?.lng || 0) + deltaLng));
  }
  replayCtx.replayPanGestureActive = false;
  replayCtx.replayPanStartTarget = null;
  if (replayCtx.replayPanEndTimer !== null) {
    clearTimeout(replayCtx.replayPanEndTimer);
    replayCtx.replayPanEndTimer = null;
  }
  // In CC mode, preserve user-changed pitch/zoom as the new chase baseline.
  // Terrain safety may temporarily override pitch, but the base is restored
  // once the sight line is clear. Only commit values the user actually moved so
  // a plain tap does not freeze the geometry-driven default framing.
  const ccActive = replayCtx.replayActive()
    ? (!!replayCtx.replayChaseActive() && !replayCtx.replayFpvActive())
    : (!!replayCtx.followChaseActive() && !replayCtx.followFpvActive() && !!replayCtx.followedAddress());
  if (ccActive && replayCtx.map3d() && replayCtx.map3dReady() && replayCtx.map3dActive()) {
    const p = Number(replayCtx.map3d().getPitch?.());
    const startP = Number(replayCtx.replayPanStartPitch);
    if (Number.isFinite(p) && (!Number.isFinite(startP) || Math.abs(p - startP) > 0.5)) {
      const clamped = Math.max(0, Math.min(85, p));
      if (replayCtx.replayActive()) {
        replayCtx.replayChaseBasePitch = clamped;
        replayCtx.replayChaseOverTerrain = false;
      } else {
        replayCtx.followChaseBasePitch = clamped;
        replayCtx.followChaseOverTerrain = false;
      }
      replayCtx.chaseUserPitch = clamped;
      replayCtx.chaseUserPitchSet = true;
    }
    const z = Number(replayCtx.map3d().getZoom?.());
    const startZ = Number(replayCtx.replayPanStartZoom);
    if (Number.isFinite(z) && (!Number.isFinite(startZ) || Math.abs(z - startZ) > 0.02)) {
      replayCtx.chaseUserZoom = Math.max(1, Math.min(24, z));
      replayCtx.chaseUserAdjusted = true;
    }
  }
  replayCtx.replayPanStartPitch = null;
  replayCtx.replayPanStartZoom = null;
  replayCtx.syncRecenterButton();
  return true;
}
function scheduleReplayPanEnd() {
  if (!replayCtx.activeFollowAddress()) return;
  if (replayCtx.replayPanEndTimer !== null) clearTimeout(replayCtx.replayPanEndTimer);
  replayCtx.replayPanEndTimer = setTimeout(() => {
    replayCtx.replayPanEndTimer = null;
    endReplayManualPan();
  }, 260);
}
function replayFocusCourse() {
  if (replayCtx.replayActive()) {
    // Chase/FPV keep camera control; no lead framing.
    if ((typeof replayCtx.replayChaseActive() !== 'undefined' && replayCtx.replayChaseActive()) || (typeof replayCtx.replayFpvActive() !== 'undefined' && replayCtx.replayFpvActive())) return null;
    return replayCtx.focusCourseRaw();
  }
  if ((typeof replayCtx.followChaseActive() !== 'undefined' && replayCtx.followChaseActive()) || (typeof replayCtx.followFpvActive() !== 'undefined' && replayCtx.followFpvActive())) return null;
  return replayCtx.focusCourseRaw();
}
function replayLeadScreenTarget(course, width, height, bearing = 0) {
  const cx = width / 2, cy = height / 2;
  const target = { x: cx, y: cy, leadPx: 0 };
  if (!Number.isFinite(course) || !width || !height) return target;
  const delta = (course - bearing) * Math.PI / 180;
  target.leadPx = Math.min(width, height) * replayCtx.REPLAY_LEAD_FRACTION();
  target.x = cx - Math.sin(delta) * target.leadPx;
  target.y = cy + Math.cos(delta) * target.leadPx;
  return target;
}
function replayLeadCameraCenter(base, course) {
  if (!replayCtx.activeFollowAddress() || !base || !Number.isFinite(course)) return base;
  if (!Number.isFinite(base.lat) || !Number.isFinite(base.lng)) return base;
  const use3D = replayCtx.map3dReady() && replayCtx.map3dActive() && !replayCtx.map3dPaused();
  const bearing = use3D ? (Number(replayCtx.map3d().getBearing?.()) || 0) : 0;
  const size = use3D
    ? replayCtx.s3dViewportSize()
    : (replayCtx.map().getSize?.() || {});
  const width = size.width || size.x || 0;
  const height = size.height || size.y || 0;
  const lead = replayLeadScreenTarget(course, width, height, bearing);
  if (!lead.leadPx) return base;
  const delta = (course - bearing) * Math.PI / 180;
  const fx = Math.sin(delta), fy = -Math.cos(delta);
  // Keep the lead point inside the viewport. Unprojecting a point near or past
  // the horizon (subject at a viewport edge, common on the short landscape map
  // strip) yields a ground point kilometres away - the camera then runs away
  // from the subject and the 3D marker is culled off-screen until the next
  // orientation change.
  const clampLead = (x, y) => {
    const mx = Math.max(12, width * 0.08), my = Math.max(12, height * 0.08);
    return [Math.max(mx, Math.min(width - mx, x)), Math.max(my, Math.min(height - my, y))];
  };
  try {
    if (use3D) {
      const p0 = replayCtx.map3d().project?.([base.lng, base.lat]);
      if (p0 && Number.isFinite(p0.x) && Number.isFinite(p0.y)) {
        const mx = Math.max(12, width * 0.08), my = Math.max(12, height * 0.08);
        // No look-ahead while the subject itself is off-screen (or at the very
        // edge): the lead point would unproject toward the horizon and the
        // camera would chase a target that keeps running away, leaving the
        // subject culled. Targeting the subject pulls the camera back to it.
        if (p0.x < -mx || p0.y < -my || p0.x > width + mx || p0.y > height + my) return base;
        const [tx, ty] = clampLead(p0.x + fx * lead.leadPx, p0.y + fy * lead.leadPx);
        const ahead = replayCtx.map3d().unproject?.([tx, ty]);
        if (ahead && Number.isFinite(ahead.lng) && Number.isFinite(ahead.lat)) {
          return L.latLng(ahead.lat, replayCtx.s3dWrapLon(ahead.lng));
        }
      }
    }
    const cpx = replayCtx.map().latLngToContainerPoint(base);
    const [tx, ty] = clampLead(cpx.x + fx * lead.leadPx, cpx.y + fy * lead.leadPx);
    const ahead = replayCtx.map().containerPointToLatLng([tx, ty]);
    if (ahead && Number.isFinite(ahead.lat) && Number.isFinite(ahead.lng)) return ahead;
  } catch (err) {}
  return base;
}
function replaySmoothedLeadCenter(target) {
  if (!target || !Number.isFinite(target.lat) || !Number.isFinite(target.lng)) {
    replayCtx.replayLeadCenter = null;
    return null;
  }
  if (!replayCtx.replayLeadCenter) {
    replayCtx.replayLeadCenter = L.latLng(target.lat, target.lng);
    return replayCtx.replayLeadCenter;
  }
  const lat = replayCtx.replayLeadCenter.lat + (target.lat - replayCtx.replayLeadCenter.lat) * 0.45;
  const dLon = replayCtx.s3dWrapLon(target.lng - replayCtx.replayLeadCenter.lng) * 0.45;
  replayCtx.replayLeadCenter = L.latLng(lat, replayCtx.s3dWrapLon(replayCtx.replayLeadCenter.lng + dLon));
  return replayCtx.replayLeadCenter;
}
function replayChaseCameraPose(pitchOverrideDeg = null) {
  if (!replayCtx.map3d()) return null;
  try {
    const c = replayCtx.map3d().getCenter?.();
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return null;
    const pitchDeg = Number.isFinite(pitchOverrideDeg)
      ? pitchOverrideDeg
      : (Number(replayCtx.map3d().getPitch?.()) || 0);
    const bearingDeg = Number(replayCtx.map3d().getBearing?.()) || 0;
    const zoom = Number(replayCtx.map3d().getZoom?.()) || 0;
    const canvas = replayCtx.map3d().getCanvas?.();
    const heightPx = canvas?.clientHeight || canvas?.height || 0;
    let targetElev = null;
    if (typeof replayCtx.map3d().getCameraTargetElevation === 'function') targetElev = replayCtx.map3d().getCameraTargetElevation();
    if (!Number.isFinite(targetElev)) targetElev = 0;
    const halfFovTan = Math.tan(Math.atan(3 / 4));
    const cameraToCenterDistancePx = (0.5 / halfFovTan) * heightPx;
    const metersPerPixel = 40075016.686 * Math.max(0.01, Math.cos(c.lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
    const cameraToCenterM = cameraToCenterDistancePx * metersPerPixel;
    const pitchRad = pitchDeg * Math.PI / 180;
    const alt = targetElev + Math.cos(pitchRad) * cameraToCenterM;
    const shiftM = Math.sin(pitchRad) * cameraToCenterM;
    let lat = c.lat, lng = replayCtx.s3dWrapLon(c.lng);
    if (shiftM > 0 && typeof replayCtx.stationRangePointKm === 'function') {
      const shifted = replayCtx.stationRangePointKm(c.lat, c.lng, (bearingDeg + 180) % 360, shiftM / 1000);
      if (shifted && Number.isFinite(shifted[0]) && Number.isFinite(shifted[1])) {
        lat = shifted[0]; lng = replayCtx.s3dWrapLon(shifted[1]);
      }
    }
    if (!Number.isFinite(alt)) return null;
    return { lat, lng, alt };
  } catch (err) { return null; }
}
function replayChaseTerrainObstructed(lat, lon, alt) {
  if (!replayCtx.replayChaseActive() || !replayCtx.map3dReady() || !replayCtx.map3dActive() || replayCtx.map3dPaused()) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(alt)) return false;
  const camera = replayChaseCameraPose();
  if (!camera) return false;
  return replayCtx.cameraTerrainObstructed(camera, lat, lon, alt, { samples: replayCtx.REPLAY_CHASE_TERRAIN_SAMPLES(), clearanceM: replayCtx.REPLAY_CHASE_TERRAIN_CLEARANCE_M() });
}
function replayChasePitchTarget() {
  return replayCtx.replayChaseOverTerrain ? replayCtx.REPLAY_CHASE_OVER_TERRAIN_PITCH() : (replayCtx.replayChaseBasePitch || replayCtx.REPLAY_CHASE_PITCH());
}
function syncReplayChaseTerrainPitch(lat, lon, alt) { return replayCtx.syncChaseTerrainPitch(lat, lon, alt, 'replay'); }
function replayCourseSmoothed(windowSec = 1.2) {
  if (!replayCtx.replayActive() || !Number.isFinite(replayCtx.replayTsMs())) return null;
  const wMs = Math.max(150, windowSec * 1000);
  const a = replayCtx.interpolateReplayFocusPosition(replayCtx.replayTsMs() - wMs);
  const b = replayCtx.interpolateReplayFocusPosition(replayCtx.replayTsMs() + wMs);
  if (a && b && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Number.isFinite(b.lat) && Number.isFinite(b.lon)) {
    const span = replayCtx.distMeters(a.lat, a.lon, b.lat, b.lon);
    if (Number.isFinite(span) && span > 8) {
      const heading = bearingDeg(a.lat, a.lon, b.lat, b.lon);
      if (Number.isFinite(heading)) return ((heading % 360) + 360) % 360;
    }
  }
  const mid = replayCtx.interpolateReplayFocusPosition(replayCtx.replayTsMs());
  const c = Number(mid?.course);
  return Number.isFinite(c) && !mid?.noFix ? ((c % 360) + 360) % 360 : null;
}

export function initReplayCamera(c) {
  replayCtx = c;
}

export { s3dReplayCameraCenter, replayCameraCenterNow, clearReplayFollowOffset, beginReplayManualPan, endReplayManualPan, scheduleReplayPanEnd, replayFocusCourse, replayLeadScreenTarget, replayLeadCameraCenter, replaySmoothedLeadCenter, replayChaseCameraPose, replayChaseTerrainObstructed, replayChasePitchTarget, syncReplayChaseTerrainPitch, replayCourseSmoothed };
