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
const { climbFrameStep, cineDesiredCourse, fpvRollForTurn } = await import('file://' + resolve(repo, 'js', 'camera.js'));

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

console.log('camera climb guard: all assertions passed');
