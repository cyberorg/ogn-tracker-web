#!/usr/bin/env node
// Unit tests for the climb framing guard in camera.js (climbFrameStep).
// camera.js is node-importable: it imports geo.js only and touches Leaflet
// inside functions, never at module scope.
// Usage: node unit-camera.test.mjs [app-repo-path]  (default: this repo's root)
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const { climbFrameStep, cineDesiredCourse, fpvRollForTurn, cineCenterShiftM, cineMinSubjectDistanceM, cineReplayZoomOutLevels, cineGimbalVelocityStep, cineGimbalPredOffsetM, cineEyeLiftStep, cineZoomSmoothStep, cineShiftSlewStep, cineTrimSlewStep, initCamera, ccChaseElevation } = await import('file://' + resolve(repo, 'js', 'camera.js'));

const SAFE = 14, PITCH = 60, FLOOR = 8, HORIZ = 1500;
const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;
// Subject angle below the horizon as the camera really sees it: the aim lift
// raises the eye, so it adds to theta.
const thetaReal = (dv, lift) => deg(Math.atan2(lift - dv, HORIZ));

// --- 1) Subject inside the frame: nothing moves ---
{
  // At pitch 60 with a ~18 deg half-FOV the frame covers ~42..78 deg below the
  // horizon; 55 deg sits comfortably inside it.
  let st = { cut: 0, lift: 0 };
  for (let i = 0; i < 50; i++) st = climbFrameStep(st, { pitch: PITCH, thetaDeg: 55, horizM: HORIZ, dvM: 0, dtS: 0.1 });
  assert.equal(st.cut, 0, 'framed subject: no pitch cut');
  assert.equal(st.lift, 0, 'framed subject: no aim lift');
}

// --- 2) Sustained climb at replay speed: subject kept inside the frame ---
{
  // 30x playback of a 3 m/s climb: the subject rises 90 m per wall second.
  let st = { cut: 0, lift: 0 };
  let dv = 0;
  let worstGapSettled = -Infinity;
  let prevCut = 0;
  let cutDecreased = 0;
  for (let i = 0; i < 300; i++) { // 30 s
    dv += 9; // 90 m/s at 10 steps/s
    const thetaRaw = thetaReal(dv, 0);
    // capM like the caller's span-aware cap at a mid zoom (~6 km visible).
    const next = climbFrameStep(st, { pitch: PITCH, thetaDeg: thetaRaw, horizM: HORIZ, dvM: dv, dtS: 0.1, capM: 6000 });
    // Rate limits: cut moves at most 3 deg per step (30 deg/s).
    assert.ok(Math.abs(next.cut - st.cut) <= 3.01, `cut rate step ${Math.abs(next.cut - st.cut)}`);
    // Pitch floor: the cut can never take the pitch below 8.
    assert.ok(next.cut <= PITCH - FLOOR + 1e-9, `cut ${next.cut} past the pitch floor`);
    assert.ok(next.lift <= 6000 + 1e-9, `lift ${next.lift} past the cap`);
    if (next.cut < prevCut - 1e-9) cutDecreased++;
    prevCut = next.cut;
    st = next;
    if (i >= 100) { // settled phase (the lift needs seconds to catch the climb)
      const gap = (PITCH - st.cut) - thetaReal(dv, st.lift) - SAFE;
      worstGapSettled = Math.max(worstGapSettled, gap);
    }
  }
  assert.ok(st.cut >= PITCH - FLOOR - 1e-9, `pitch flattened to the floor (cut ${st.cut})`);
  assert.ok(st.lift > 0, 'aim lift engaged once the pitch was at the floor');
  assert.ok(worstGapSettled <= 0.5, `subject inside the safe band once settled (worst gap ${worstGapSettled.toFixed(2)})`);
  assert.equal(cutDecreased, 0, 'cut never reverses while the subject keeps climbing (no oscillation)');
}

// --- 3) Climb ends and the subject descends: the guard releases ---
{
  let st = { cut: 0, lift: 0 };
  let dv = 0;
  for (let i = 0; i < 200; i++) { dv += 9; st = climbFrameStep(st, { pitch: PITCH, thetaDeg: thetaReal(dv, 0), horizM: HORIZ, dvM: dv, dtS: 0.1 }); }
  const held = { ...st };
  // Level off: dv constant - the lift is still needed, so it holds.
  for (let i = 0; i < 100; i++) st = climbFrameStep(st, { pitch: PITCH, thetaDeg: thetaReal(dv, 0), horizM: HORIZ, dvM: dv, dtS: 0.1 });
  assert.ok(Math.abs(st.lift - held.lift) < 2, 'level at altitude: lift holds (still needed)');
  // Descend well below the eye: only then is the subject back inside a
  // pitch-60 frame (theta >= pitch - safe = 46 deg) and the guard releases.
  for (let i = 0; i < 600; i++) {
    dv -= 10;
    st = climbFrameStep(st, { pitch: PITCH, thetaDeg: thetaReal(dv, 0), horizM: HORIZ, dvM: Math.max(0, dv), dtS: 0.1, capM: 6000 });
  }
  assert.ok(st.cut < 1, `cut released (${st.cut})`);
  assert.ok(st.lift < 50, `lift released (${st.lift})`);
}

// --- 4) Zero dt / missing input: state unchanged ---
{
  const st = climbFrameStep({ cut: 3, lift: 100 }, { pitch: PITCH, thetaDeg: -20, horizM: HORIZ, dvM: 500, dtS: 0 });
  assert.deepEqual(st, { cut: 3, lift: 100 });
}

// --- 5) cine desired course: enriched wins, fallback holds, gaps hold last ---
{
  assert.equal(cineDesiredCourse(90, 45), 90, 'enriched course wins over follower');
  assert.equal(cineDesiredCourse(null, 45), 45, 'gap in enriched data falls back to follower');
  assert.equal(cineDesiredCourse(NaN, 45), 45, 'NaN enriched falls back');
  assert.equal(cineDesiredCourse(null, null), null, 'both missing -> null (caller holds last)');
  assert.equal(cineDesiredCourse(undefined, undefined), null, 'undefined both -> null');
}

// --- 6) FPV roll (STL pattern): heading delta / 64, deadband, reversal zero ---
{
  assert.equal(fpvRollForTurn(0, 0, 0), 0, 'no turn -> level horizon');
  assert.equal(fpvRollForTurn(20, 1, 20), 0, 'delta inside the 2deg deadband -> 0');
  const r20 = fpvRollForTurn(20, 20, 20);
  assert.ok(Math.abs(r20) < 1 && r20 > 0, `steady 20deg/s turn banks <1deg (got ${r20.toFixed(2)})`);
  assert.ok(Math.abs(fpvRollForTurn(18, -180, 18)) <= 11.25, 'roll capped at 11.25deg');
  assert.ok(fpvRollForTurn(18, 180, 18) > 0, 'right turn banks right');
  assert.ok(fpvRollForTurn(-18, -180, -18) < 0, 'left turn banks left');
  assert.equal(fpvRollForTurn(-18, 20, 18), 0, 'turn reversal zeroes the roll sample');
  assert.equal(fpvRollForTurn(NaN, NaN, null), 0, 'NaN inputs -> level');
}

// --- 7) Eye-aware centre shift solver (cineCenterShiftM) ---
{
  // Reference geometry: portrait 637px, VFOV 36.87, lat -44, zoom 12.2.
  // D = distPx*mpp ~ 954 * 11.97 ~ 11.4km (recomputed loosely below).
  const base = { zoom: 12.2, latDeg: -44, viewportH: 637, fovDeg: 36.87 };
  const D = (0.5 / Math.tan((36.87 * Math.PI / 180) / 2)) * 637
    * (40075016.686 * Math.cos(-44 * Math.PI / 180)) / (512 * Math.pow(2, 12.2));
  // Eye above subject: shift == (subjectAlt - Ec) * tan(P) exactly.
  {
    const s = cineCenterShiftM({ ...base, subjectAltM: 3000, centerElevationM: 1000, pitchDeg: 60 });
    const eyeAlt = 1000 + D * Math.cos(60 * Math.PI / 180);
    assert.ok(eyeAlt > 3000, 'precondition: eye above subject');
    assert.ok(Math.abs(s - 2000 * Math.tan(Math.PI / 3)) < 60, `centred shift == (A-Ec)tanP (got ${s.toFixed(0)})`);
  }
  {
    const s = cineCenterShiftM({ ...base, subjectAltM: 2500, centerElevationM: 800, pitchDeg: 55 });
    assert.ok(Math.abs(s - 1700 * Math.tan(55 * Math.PI / 180)) < 60, `pitch55 centred shift (got ${s.toFixed(0)})`);
  }
  // Eye below subject at pitch 78 (the Dec 24 wave-flight regime): the
  // centred solution is behind the eye, so the solver must put the subject
  // far AHEAD of the eye (large/negative shift), subject >=600m ahead.
  {
    const s = cineCenterShiftM({ ...base, subjectAltM: 5500, centerElevationM: 800, pitchDeg: 78 });
    const H = D * Math.sin(78 * Math.PI / 180);
    const eyeAlt = 800 + D * Math.cos(78 * Math.PI / 180);
    assert.ok(eyeAlt < 5500, 'precondition: eye below subject');
    assert.ok(s < -15000, `below-eye shift far backward (got ${s.toFixed(0)})`);
    const dx = H - s;
    assert.ok(dx >= 600, 'subject kept ahead of the eye');
    // Resulting screen offset: elevation angle of subject + axis depression
    // must stay inside the viewport half-FOV (~18.4deg).
    const theta = Math.atan2(5500 - eyeAlt, dx) * 180 / Math.PI;
    const beta = theta + (90 - 78);
    assert.ok(beta <= 18.4, `subject inside viewport top (beta ${beta.toFixed(1)}deg)`);
  }
  // Eye just above subject (within the 50m margin band): keep >=600m ahead.
  {
    const eyeAlt = 800 + D * Math.cos(60 * Math.PI / 180);
    const s = cineCenterShiftM({ ...base, subjectAltM: eyeAlt - 25, centerElevationM: 800, pitchDeg: 60 });
    const H = D * Math.sin(60 * Math.PI / 180);
    assert.ok(H - s >= 5000 - 1e-9, `margin band keeps subject >=5000m ahead (dx ${(H - s).toFixed(0)})`);
  }
  // Speed-adaptive minimum distance: 90 s of travel, clamped [5000, 9000].
  assert.equal(cineMinSubjectDistanceM(55), 5000, '55 m/s -> 5 km floor');
  assert.equal(cineMinSubjectDistanceM(10), 5000, 'slow: 5 km floor');
  assert.equal(cineMinSubjectDistanceM(100), 9000, 'fast: 9 km cap');
  assert.equal(cineMinSubjectDistanceM(NaN), 5000, 'unknown speed: 5 km default');
  // Replay scaling: sqrt(speed) on the base distance, 15 km cap.
  assert.equal(cineMinSubjectDistanceM(55, 50), 15000, 'fast replay: 15 km cap');
  assert.ok(Math.abs(cineMinSubjectDistanceM(100, 4) - 15000) < 1, '100 m/s at 4x scales by sqrt (capped at 15km)');
  assert.equal(cineMinSubjectDistanceM(55, 1), 5000, '1x unchanged');
  // Replay zoom-out levels: fast-pan scenes pull back more.
  assert.equal(cineReplayZoomOutLevels(true, 5), 0, 'below 10x: no zoom-out');
  assert.ok(Math.abs(cineReplayZoomOutLevels(true, 20) - 0.9) < 1e-9, 'fast-pan 20x: 0.9 levels');
  assert.ok(Math.abs(cineReplayZoomOutLevels(true, 50) - Math.min(2.2, Math.log2(5) * 0.9)) < 1e-9, 'fast-pan 50x: capped curve');
  assert.ok(Math.abs(cineReplayZoomOutLevels(false, 50) - Math.log2(5) * 0.45) < 1e-9, 'normal 50x: half the pull-back');
  // Centred branch with a small natural margin (eye ~370 m above a 3 km
  // subject at pitch 78: dx ~1.7 km) is raised toward the adaptive
  // distance; a slow subject uses the 5 km floor, a faster one the 9 km cap
  // (both framing-capped when needed).
  {
    const sFast = cineCenterShiftM({ ...base, subjectAltM: 3000, centerElevationM: 1000, pitchDeg: 78, speedMps: 100 });
    const sSlow = cineCenterShiftM({ ...base, subjectAltM: 3000, centerElevationM: 1000, pitchDeg: 78, speedMps: 10 });
    const H = D * Math.sin(78 * Math.PI / 180);
    assert.ok(H - sFast >= 5000 - 1e-9, `fast centred dx raised toward 9km floor/cap (dx ${(H - sFast).toFixed(0)})`);
    assert.ok(Math.abs((H - sSlow) - 5000) < 150, `slow centred dx at 5km floor (dx ${(H - sSlow).toFixed(0)})`);
  }
  // Garbage in: null out (caller falls back to the legacy shift).
  assert.equal(cineCenterShiftM(null), null, 'null input');
  assert.equal(cineCenterShiftM({ ...base, subjectAltM: NaN, centerElevationM: 800, pitchDeg: 60 }), null, 'NaN subject alt');
  assert.equal(cineCenterShiftM({ ...base, subjectAltM: 3000, centerElevationM: undefined, pitchDeg: 60 }), null, 'missing elevation');
  assert.equal(cineCenterShiftM({ ...base, subjectAltM: 3000, centerElevationM: 800, pitchDeg: 60, viewportH: 0 }), null, 'zero viewport');
}

// --- 8) Gimbal feedforward + eye-lift helpers ---
{
  // Velocity EMA converges to a steady ramp; garbage dt holds state.
  let v = { eastMps: 0, northMps: 0 };
  for (let i = 0; i < 200; i++) v = cineGimbalVelocityStep(v.eastMps, v.northMps, 2000, -1000, 0.1);
  assert.ok(Math.abs(v.eastMps - 2000) < 5 && Math.abs(v.northMps + 1000) < 5, `velocity EMA converges (${v.eastMps.toFixed(0)},${v.northMps.toFixed(0)})`);
  assert.deepEqual(cineGimbalVelocityStep(100, -50, 9999, 9999, 0), { eastMps: 100, northMps: -50 }, 'zero dt holds');
  const clampedV = cineGimbalVelocityStep(0, 0, 99999, -99999, 1);
  assert.ok(Math.abs(clampedV.eastMps) <= 4000 && Math.abs(clampedV.northMps) <= 4000, 'velocity clamped to 4000 m/s');
  // Pred offset = vel*tau, magnitude clamped to 3000m.
  const p1 = cineGimbalPredOffsetM(2000, 0, 0.9);
  assert.ok(Math.abs(p1.eastM - 1800) < 1e-9 && p1.northM === 0, `pred = vel*tau (got ${p1.eastM})`);
  const p2 = cineGimbalPredOffsetM(4000, 4000, 0.9);
  assert.ok(Math.abs(Math.hypot(p2.eastM, p2.northM) - 3000) < 1e-9, 'pred clamped to 3000m');
  assert.deepEqual(cineGimbalPredOffsetM(0, 0, 0.9), { eastM: 0, northM: 0 }, 'no velocity: no prediction');
  // Eye-lift slew: 300 m/s both directions, never negative from a 0 want.
  assert.ok(Math.abs(cineEyeLiftStep(0, 2000, 1) - 300) < 1e-9, 'lift slews up at 300 m/s');
  assert.ok(Math.abs(cineEyeLiftStep(2000, 0, 1) - 1700) < 1e-9, 'lift slews down at 300 m/s');
  assert.equal(cineEyeLiftStep(500, 2000, 0), 500, 'zero dt holds lift');
  assert.equal(cineEyeLiftStep(0, -100, 1), 0, 'negative want clamps to 0');
}

// --- 9) Zoom smoothing + shift slew helpers ---
{
  // Zoom ease converges without overshoot; zero dt holds; snap threshold.
  let z = 10;
  for (let i = 0; i < 200; i++) z = cineZoomSmoothStep(z, 12, 0.1);
  assert.ok(Math.abs(z - 12) < 0.01, `zoom ease converges (${z.toFixed(3)})`);
  assert.equal(cineZoomSmoothStep(10, 12, 0), 10, 'zero dt holds zoom');
  assert.ok(Math.abs(cineZoomSmoothStep(11.9995, 12, 0.016) - 12) < 1e-9, 'snap threshold lands exact');
  // Shift slew: 3000 m/s both directions, null prev adopts target.
  assert.equal(cineShiftSlewStep(0, 10000, 1), 3000, 'slew up at 3000 m/s');
  assert.equal(cineShiftSlewStep(0, -10000, 1), -3000, 'slew down at 3000 m/s');
  assert.equal(cineShiftSlewStep(null, 5000, 0.016), 5000, 'null prev adopts target');
  assert.equal(cineShiftSlewStep(100, 200, 0), 200, 'zero dt adopts target');
  // Trim slew: 6 deg/s, null current adopts target, zero dt holds.
  assert.equal(cineTrimSlewStep(null, 5, 0.1), 5, 'null current adopts target');
  assert.equal(cineTrimSlewStep(0, 5, 1), 5, 'slews up capped at 6 deg/s (target 5)');
  assert.equal(cineTrimSlewStep(5, 0, 1), 0, 'slews down capped at 6 deg/s (target 0)');
  assert.equal(cineTrimSlewStep(2, 7, 0), 2, 'zero dt holds trim');
  assert.equal(cineTrimSlewStep(2, NaN, 0.1), 2, 'NaN target holds');
}

// --- 10) ccChaseElevation: finite DEM returns a finite elevation (R2 regression) ---
{
  initCamera({
    map3d: () => ({
      getZoom: () => 12,
      getPitch: () => 60,
      getBearing: () => 90,
      getCenterElevation: () => 1000,
    }),
    replayActive: () => false,
    replaySpeed: () => 1,
    replayTsMs: () => 0,
    interpolateReplayFocusPosition: () => null,
    followedAddress: () => null,
    findAircraftByAddress: () => null,
    cinematicMode: () => false,
    rawTerrainElevation: () => 1000,
    rawTerrainMaxM: () => 1000,
    s3dViewportSize: () => ({ width: 1200, height: 800 }),
    stationRangePointKm: () => null,
  });
  const out = ccChaseElevation({ lat: 46.5, lng: 8.1 }, { pitch: 60, bearing: 90 });
  assert.equal(Number.isFinite(out), true, `ccChaseElevation should return finite number, got ${out}`);
  assert.ok(out >= 1000, `elevation should be >= DEM center (got ${out})`);
}

console.log('camera climb guard + centre-shift solver + gimbal/eye-lift/zoom/shift helpers: all assertions passed');
