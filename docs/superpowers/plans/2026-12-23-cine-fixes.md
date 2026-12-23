# Cine Camera Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix cinematic camera bugs (subject loss at viewport bottom, camera shake recovery, lack of directional coverage) and improve artistic shot variety without architectural changes.

**Architecture:** Targeted parameter adjustments and logic corrections in `cine.js` (shot scoring, subject loss handling) and `camera.js` (pitch trim, recovery guard, gimbal center easing). No new modules, no API changes. All changes are parameterized for future tuning.

**Tech Stack:** JavaScript (ES modules), MapLibre GL JS, Three.js. Test via `tools/checks/unit-cine.test.mjs` (director state machine) and manual headful probe.

**Spec:** This plan implements the findings from the cine code review (Dec 23 2026).

## Already Implemented (Dec 23 2026 — from AGENTS.md update)

The following fixes were **already completed** on Dec 23 2026 and are in the current codebase. They address several items in this plan:

| Fix | Files | Status | Relevance to Plan |
|-----|-------|--------|-------------------|
| **Ground track as native draped line** | `s3d-tracks.js`, `s3d-map.js` | ✅ Done | Replaces Three.js shadow ribbon; MapLibre GeoJSON source `ogn-3d-ground-track` + line layer. No altitude sampling → no zoom/pan position drift. |
| **Track spike filter / impossible-leg split / reversal repair / hairpin apexes** | `track-enrich.js` (pure), `markers.js`, `loadTrack` | ✅ Done | Drops impossible reversals (speed>100km/h, leg>40m, turn>150°), splits at 900km/h legs, repairs jitter reversals onto chord, drops hairpin apexes (turn≥165°, legs≤150m). Applied to live/replay display tracks. |
| **Anticipatory pitch trim fix** | `camera.js` (lines 2255-2261) | ✅ Done | Now derives proximity from `min(pos.y, pos.h - pos.y)` (edgeDistPx), not `vertOffPx` (clamped ≥0). Predictive turn term scales with proximity weight, fades to zero when centered. |
| **Wingtip Orbit phases fit CINE_MAX_SHOT_MS** | `cine.js` | ✅ Done | Approach runs 55°→95° (was 95→55 then 40° jump). |
| **God's Eye spiral driven by shot age** | `cine.js` | ✅ Done | Pitch/zoom ramp uses `CINE_MAX_SHOT_MS * 0.85`, not loop phase (fixed phase-wrap step). |
| **Paced min hold clamped to unpaced hard cap** | `cine.js` | ✅ Done | Unit-cine max-hold bound back to 25s (was relaxed to 55). |

**Impact on this plan:**
- Task 1 (pitch trim anticipatory weight) → **Partially done** — the `edgeDistPx` fix is in place; still need to enable trim for low-angle shots and add low-angle DOWN steering.
- Task 5 (wide budget clearing) → **Unaffected** — separate logic.
- Task 7 (banking fade) → **Unaffected** — separate constants.
- Task 8 (gaggle smoothing) → **Unaffected** — separate logic.

## Global Constraints

- All constants in `cine.js` top-level `const` block (lines 56-320) — never hardcode values in functions
- `camera.js` constants at lines 2268-2298 — same rule
- `CINE_MOTION_SCALE = 2`, `CINE_RELAXED_PACE = 1.8` — global pace knobs; new params must respect pace scaling
- Regression-locked unit tests in `unit-cine.test.mjs`: R5 (no fake glide), R6 (gaggle pre-seed), R7 (scrub resets milestones), R8 (final-glide latch heals), R10 (axial formation stats) — must stay passing
- No changes to `CINE_SHOTS` structure (shot defs) except parameter values; shot IDs stable for keyboard bindings
- `cineNoteSubjectLoss` signature unchanged (app.js calls it)

## Review Focus

| Input / Condition | Expected Behavior |
|-------------------|-------------------|
| Low-angle shot (`belowM > 0`) with subject at 90% screen height | Pitch trim gently steers DOWN to bring subject up; no sudden moves |
| Subject exits viewport bottom edge during low-angle shot | Recovery guard engages at ~10px out, widens at ~50px, gimbal tau 0.35s brings back smoothly |
| Thermal circling (turn > 8°/s sustained) | Thermal lock engages at 270° accumulated, holds pivot on core, orbit continues looping |
| Straight glide > 25 km/h, turn < 8°/s | `orbit_cruise` scores competitively (front-quarter view), `flyby` available |
| Manual shot pick (`]` key) on thermal orbit | Blends to new shot at base pace (~3°/s pitch), holds 30s minimum, then auto resumes |

---

### Task 1: Fix Pitch Trim for Low-Angle Shots (Anticipatory Weight ✅ Already Fixed)

**Files:**
- Modify: `js/camera.js` (lines 2242-2280)
- Test: `tools/checks/unit-cine.test.mjs` (existing; verify no regression)

**Interfaces:**
- Consumes: `cine` object (has `belowM`, `turnRateDegS`), `pos` (screen position), `cineFrameTrimDeg` state
- Produces: Updated `cineFrameTrimDeg` per frame

**Already Done (Dec 23 2026):** Anticipatory proximity weight now uses `edgeDistPx = Math.min(pos.y, pos.h - pos.y)` (line 2260) instead of clamped `vertOffPx`. Predictive turn term scales with proximity and fades when centered.

**Remaining:** Enable trim for low-angle shots (`belowM > 0`) and add DOWN steering when subject in lower half.

- [ ] **Step 1: Write failing test for low-angle pitch trim**

```javascript
// In unit-cine.test.mjs - add test case
test('low-angle shot: pitch trim steers DOWN when subject near bottom', () => {
  const cine = { belowM: 70, turnRateDegS: 0 };
  const pos = { x: 500, y: 650, w: 1000, h: 700 }; // y=650 of 700 = 93% down
  // Call the trim logic (extract to testable fn or simulate frame)
  // Assert trimWant < 0 (negative = steer down in MapLibre pitch)
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (trim disabled for low-angle shots)

- [ ] **Step 3: Implement fix in `js/camera.js`**

Changes at lines 2242-2280:
1. Remove `isLowAngle` guard (line 2242, 2277-2279) — enable trim for all shots
2. For low-angle shots, steer DOWN when subject in lower half:
   ```javascript
   const isLowAngle = !!(cine && cine.belowM > 0);
   const belowPx = Math.max(0, pos.y - pos.h); // distance past bottom
   const trimMax = belowPx > 0 ? CINE_FRAME_TRIM_MAX_DEG() * 1.7 : CINE_FRAME_TRIM_MAX_DEG();
   const reactive = vertOffPx > 0
     ? -Math.min(trimMax, 4 + (vertOffPx / Math.max(1, pos.h)) * 12)
     : (isLowAngle && pos.y > pos.h * 0.6 ? -Math.min(trimMax * 0.5, 2 + (pos.y / pos.h) * 6) : 0);
   ```
3. Ensure `predPitch` (predictive turn coupling) still works for low-angle (uses `edgeDistPx` proximity)

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS (all existing R5-R10 + new assertion)

- [ ] **Step 5: Commit**

```bash
git add js/camera.js tools/checks/unit-cine.test.mjs
git commit -m "cine: enable pitch trim for low-angle shots with DOWN steering"
```

---

### Task 2: Strengthen Viewport Recovery Guard

**Files:**
- Modify: `js/camera.js` (lines 2234-2238)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Consumes: `pos` (screen position), `cineSubjectGuardOn` state, `cineFrameWidenUntilMs`
- Produces: Updated guard state, widen trigger

- [ ] **Step 1: Write failing test for recovery guard thresholds**

```javascript
test('recovery guard: engages at 10px out, widens at 50px out for low-angle', () => {
  // Subject at bottom edge, 10px outside
  const pos = { x: 500, y: 710, w: 1000, h: 700 };
  // guard should engage (cineSubjectGuardOn = true)
  // widen should trigger at y > 750 (50px out)
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (current: engages at 20px, widens at 80px)

- [ ] **Step 3: Implement fix in `js/camera.js`**

At line 2235:
```javascript
// OLD: margin > (cineSubjectGuardOn ? -20 : 20)
// NEW: tighter for low-angle, standard for others
const isLowAngle = !!(cine && cine.belowM > 0);
const engageMargin = isLowAngle ? 10 : 20;
const releaseMargin = isLowAngle ? -10 : -20;
followCtx.cineSubjectGuardOn = margin > (followCtx.cineSubjectGuardOn ? releaseMargin : engageMargin);
```

At line 2238:
```javascript
// OLD: margin > -80
// NEW: earlier widen for low-angle
const widenMargin = isLowAngle ? -50 : -80;
if (margin > widenMargin) followCtx.cineFrameWidenUntilMs = nowW + 8000;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add js/camera.js tools/checks/unit-cine.test.mjs
git commit -m "cine: tighten viewport recovery guard thresholds for low-angle shots"
```

---

### Task 3: Increase Orbit Diversity Penalty for Directional Coverage

**Files:**
- Modify: `js/cine.js` (line 1484)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Consumes: `cineShot` (current), `CINE_SHOTS[id].orbit` (candidate)
- Produces: Score penalty in `cineScoreShots`

- [ ] **Step 1: Write failing test for orbit diversity**

```javascript
test('orbit diversity: front shots favored when current is behind', () => {
  cineShot = 'orbit_thermal'; // orbit -35
  const scoreObj = cineScoreShots(inp, nowMs, aglM, gaggle);
  // lead_approach (orbit 160) diff = 195° > 45° → no penalty
  // trail_classic (orbit 0) diff = 35° < 45° → penalty applied
  assert(scoreObj.scores.lead_approach > scoreObj.scores.trail_classic);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (current threshold 25°)

- [ ] **Step 3: Implement fix in `js/cine.js`**

At line 1484:
```javascript
// OLD: if (diff < 25) scores[id] = (scores[id] || 0) - 2;
// NEW: wider threshold, stronger penalty
const ORBIT_DIVERSITY_DEG = 45;
const ORBIT_DIVERSITY_PENALTY = 3;
if (diff < ORBIT_DIVERSITY_DEG) scores[id] = (scores[id] || 0) - ORBIT_DIVERSITY_PENALTY;
```
Add constants to top-level block (near line 139):
```javascript
const CINE_ORBIT_DIVERSITY_DEG = 45;
const CINE_ORBIT_DIVERSITY_PENALTY = 3;
```
Export for diagnostics if needed.

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add js/cine.js tools/checks/unit-cine.test.mjs
git commit -m "cine: increase orbit diversity penalty to 45deg/3pts for better directional coverage"
```

---

### Task 4: Boost Front-Shot Scores & Availability

**Files:**
- Modify: `js/cine.js` (lines 1417, 1440, 1419-1420, 1435)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Consumes: flight state (speed, turn, thermalling), replayOn()
- Produces: Shot scores in `cineScoreShots`

- [ ] **Step 1: Write failing tests for front shots**

```javascript
test('flyby: scores 6+ on straight glide, available live', () => {
  inp = { thermalling: false, speed: 40, turn: 5 };
  const scoreObj = cineScoreShots(inp, nowMs, aglM, gaggle);
  assert(scoreObj.scores.flyby >= 6);
});

test('lead_approach: available in live mode, scores 5+ at speed>40', () => {
  inp = { thermalling: false, speed: 50, turn: 5 };
  // Mock replayOn() = false
  const scoreObj = cineScoreShots(inp, nowMs, aglM, gaggle);
  assert(scoreObj.scores.lead_approach >= 5);
});

test('orbit_cruise: scores on gentle turns (turn<15), not just straight', () => {
  inp = { thermalling: false, speed: 30, turn: 10 };
  const scoreObj = cineScoreShots(inp, nowMs, aglM, gaggle);
  assert(scoreObj.scores.orbit_cruise > 0);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (flyby=4, lead_approach replay-only, orbit_cruise turn<8 only)

- [ ] **Step 3: Implement fixes in `js/cine.js`**

1. Line 1440 — `flyby` score:
   ```javascript
   // OLD: scores.flyby = (!thermalling && speed > 30 && turn < 8) ? 4 : 0;
   // NEW: higher base, available live
   scores.flyby = (!thermalling && speed > 25 && turn < 12) ? 6 : 0;
   ```

2. Line 1417 — `lead_approach`:
   ```javascript
   // OLD: scores.lead_approach = (replayOn() && speed > 40) ? 5 : 2;
   // NEW: live too, lower speed threshold
   scores.lead_approach = (speed > 35) ? 5 : 2;
   ```

3. Lines 1419-1420 / shot def — `orbit_cruise` condition:
   ```javascript
   // In cineScoreShots, add scoring for orbit_cruise (not in CINE_SHOTS yet)
   scores.orbit_cruise = (!thermalling && speed > 25 && turn < 15) ? 5 : 0;
   ```
   Note: `orbit_cruise` shot def exists (lines 91-98) but not scored — add scoring line.

4. Line 1435 — `below_glider` (also front-ish):
   ```javascript
   // OLD: scores.below_glider = (agl > 300 && speed > 25) ? 5 : 1;
   // NEW: slight boost
   scores.below_glider = (agl > 300 && speed > 25) ? 6 : 1;
   ```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add js/cine.js tools/checks/unit-cine.test.mjs
git commit -m "cine: boost front-shot scores (flyby 6, lead_approach live, orbit_cruise on gentle turns)"
```

---

### Task 5: Reduce Thermal Orbit Dominance & Fix Wide Budget Clearing

**Files:**
- Modify: `js/cine.js` (lines 1429-1432, 287-291)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Consumes: `cineShotHistory`, `cineZoomLatch`, `cineWideSinceMs`, `cineWideSpent`
- Produces: `orbit_thermal` score, wide budget state

- [ ] **Step 1: Write failing tests**

```javascript
test('thermal orbit: recent pick decay 3/shot, floor 1', () => {
  cineShotHistory = ['orbit_thermal', 'orbit_thermal', 'orbit_thermal'];
  const scoreObj = cineScoreShots(inp, nowMs, aglM, { n: 2 });
  // base 7 + gaggle 2 - 3*3 = 7+2-9=0 → floor 1
  assert(scoreObj.scores.orbit_thermal === 1);
});

test('wide budget: clears when zoom latch <= 13.5, not pose zoom', () => {
  cineZoomLatch = 13.4; // pose may be 13.6 asymptoting
  cineWideSinceMs = nowMs - 10000;
  cineWideSpent = true;
  // call wide budget check logic
  // should clear wide budget
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL

- [ ] **Step 3: Implement fixes in `js/cine.js`**

1. Lines 1429-1432 — thermal orbit decay:
   ```javascript
   const recentThermalOrbits = cineShotHistory.slice(-6).filter(s => s === 'orbit_thermal').length;
   scores.orbit_thermal = thermalling
     ? Math.max(1, 7 + Math.min(4, gaggle.n) - recentThermalOrbits * 3)  // 3 per pick, floor 1
     : 0;
   ```

2. Lines 287-291 — wide budget clearing:
   ```javascript
   // OLD: checks pose zoom (asymptotes inside threshold)
   // NEW: checks cineZoomLatch (stable target)
   const CINE_WIDE_CLEAR_ZOOM = 13.5;  // was 14.5
   // In cineUpdate where wide budget cleared:
   if (cineZoomLatch != null && cineZoomLatch <= CINE_WIDE_CLEAR_ZOOM && cinePacedMs - cineWideCloseSinceMs >= CINE_WIDE_CLEAR_MS) {
     cineWideSpent = false; cineWideSinceMs = 0; cineWideCloseSinceMs = 0;
   }
   ```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add js/cine.js tools/checks/unit-cine.test.mjs
git commit -m "cine: reduce thermal orbit dominance (decay 3, floor 1), fix wide budget clearing on latch"
```

---

### Task 6: High Replay Speed Fixes — Gimbal Center Tau + Thermal Lock Blend

**Files:**
- Modify: `js/camera.js` (lines 2042-2043, 2270), `js/cine.js` (line 372 + usage)
- Test: `tools/checks/unit-cine.test.mjs` + manual headful probe at 50x

**Interfaces:**
- Consumes: `spd` (replay speed), `cineSubjectGuardOn`, tau constants, `cineLockW` easing
- Produces: `tauEff` for gimbal center, `cineLockW` blend (now wall time)

**Problem:** At 50× replay, thermal lock blend (2.5s content time = 50ms wall) and gimbal center ease (0.9/50 = 18ms → floored to 120ms) still cause snapping.

- [ ] **Step 1: Write failing tests**

```javascript
test('thermal lock: blend tau is wall time at 50x', () => {
  // Simulate 50x: content dt = 1000ms, wall dt = 20ms
  // Lock weight should ease over ~2.5s WALL (125 frames at 50ms/frame)
  // not 2.5s CONTENT (2.5 frames)
});

test('gimbal center: tau >= 300ms at 50x', () => {
  const spd = 50;
  const tauEff = Math.max(0.9 / spd, CINE_GIMBAL_CENTER_TAU_MIN_S);
  assert(tauEff >= 0.30);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (thermal lock uses content time; TAU_MIN_S=0.12)

- [ ] **Step 3: Implement fixes**

**A. Thermal lock blend → wall time** (`cine.js` line 372):
```javascript
// OLD: content time
const CINE_LOCK_BLEND_TAU_S = 2.5;      // engage/release weight ease (content time)
// NEW: wall time (same value, interpreted as wall seconds)
const CINE_LOCK_BLEND_TAU_S = 2.5;      // engage/release weight ease (WALL seconds)
```
In `cineUpdate` where `cineLockW` is eased, use `dtWall` (paced clock delta) not content dt.

**B. Raise gimbal center tau floor** (`camera.js` line 2270):
```javascript
// OLD: 120ms floor
const CINE_GIMBAL_CENTER_TAU_MIN_S = 0.12;
// NEW: 300ms floor (slow helicopter feel even at 50×)
const CINE_GIMBAL_CENTER_TAU_MIN_S = 0.30;
```
Also raise guard tau floor:
```javascript
const CINE_GIMBAL_CENTER_TAU_GUARD_S = 0.50; // was 0.35
```

**C. Verify no content-time easing in pose channels** (`cine.js` lines 203-227) — already correct (rate caps are per wall second).

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Manual headful probe at 50x replay**

Run: `node probes/cine-high-speed-probe.mjs` (create if needed)
Verify: no single-frame bearing jumps > 2° at 50x; thermal lock engages/releases smoothly over ~2.5s wall time

- [ ] **Step 6: Commit**

```bash
git add js/camera.js js/cine.js tools/checks/unit-cine.test.mjs
git commit -m "cine: thermal lock blend to wall time, gimbal center tau floor 300ms for high-speed stability"
```

---

### Task 7: Banking Roll Fade Threshold Adjustment

**Files:**
- Modify: `js/cine.js` (lines 264-265)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Consumes: applied pitch, `CINE_BANK_TOPDOWN_FADE`, `CINE_BANK_TOPDOWN_ZERO`
- Produces: Roll fade weight

- [ ] **Step 1: Write failing test for banking fade**

```javascript
test('banking: fades out by pitch 70, gone by 76', () => {
  // orbit_thermal pitch 76 → should have minimal banking
  // trail_classic pitch 60 → full banking
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (current fade starts at 80, gone at 86)

- [ ] **Step 3: Implement fix in `js/cine.js`**

At lines 264-265:
```javascript
// OLD:
const CINE_BANK_TOPDOWN_FADE = 80;
const CINE_BANK_TOPDOWN_ZERO = 86;
// NEW: lower so banking doesn't persist into air-to-air shots
const CINE_BANK_TOPDOWN_FADE = 70;
const CINE_BANK_TOPDOWN_ZERO = 76;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add js/cine.js tools/checks/unit-cine.test.mjs
git commit -m "cine: lower banking fade threshold (70->76) to remove roll from air-to-air shots"
```

---

### Task 8: Gaggle Smoothing in Scoring

**Files:**
- Modify: `js/cine.js` (line 1399, 1438)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Consumes: `cineGaggleSmooth` (eased), `gaggle.n` (raw)
- Produces: `thermal_stack` score, `orbit_thermal` gaggle bonus

- [ ] **Step 1: Write failing test**

```javascript
test('gaggle scoring: uses smoothed count, not raw', () => {
  cineGaggleSmooth = 2.5; // eased
  gaggle = { n: 4 };      // raw spike
  const scoreObj = cineScoreShots(inp, nowMs, aglM, gaggle);
  // thermal_stack uses gaggle.n > 2 → should use smoothed
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (scoring uses raw `gaggle.n`)

- [ ] **Step 3: Implement fix in `js/cine.js`**

At line 1399:
```javascript
// OLD: const gaggle = gaggleArg || { n: 0 };
// NEW: use smoothed for scoring
const gaggle = { n: cineGaggleSmooth };
```

At line 1438:
```javascript
// OLD: scores.thermal_stack = (thermalling && gaggle.n > 2) ? 7 : 0;
// NEW: uses smoothed gaggle.n (now from cineGaggleSmooth)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add js/cine.js tools/checks/unit-cine.test.mjs
git commit -m "cine: use eased gaggle count (cineGaggleSmooth) in scoring to prevent pitch jog"
```

---

### Task 9: Add Constants to Top-Level Block & Export Diagnostics

**Files:**
- Modify: `js/cine.js` (constants block lines 124-145)
- Test: `tools/checks/unit-cine.test.mjs`

**Interfaces:**
- Produces: New exported constants for external tuning/debugging

- [ ] **Step 1: Add new constants to top-level block**

```javascript
// Add after line 145 (after CINE_PITCH_DIVERSITY_PENALTY)
const CINE_ORBIT_DIVERSITY_DEG = 45;
const CINE_ORBIT_DIVERSITY_PENALTY = 3;
const CINE_WIDE_CLEAR_ZOOM = 13.5;  // was 14.5 in logic
```

- [ ] **Step 2: Export for diagnostics (optional)**

```javascript
export const CINE_TUNING = {
  ORBIT_DIVERSITY_DEG: CINE_ORBIT_DIVERSITY_DEG,
  ORBIT_DIVERSITY_PENALTY: CINE_ORBIT_DIVERSITY_PENALTY,
  WIDE_CLEAR_ZOOM: CINE_WIDE_CLEAR_ZOOM,
};
```

- [ ] **Step 3: Run tests**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add js/cine.js
git commit -m "cine: add new tuning constants to top-level block, export for diagnostics"
```

---

### Task 10: Integration Verification & Manual Probe

**Files:**
- None (verification only)
- Probe: `probes/cine-subject-frame-probe.mjs` (existing), `probes/cine-thermal-lock-probe.mjs` (existing)

**Interfaces:**
- Full cine pipeline: `cineUpdate` → `camera.js: centerOnFollowed` → render

- [ ] **Step 1: Run full unit test suite**

Run: `node tools/checks/run-all.sh`
Expected: All PASS (including scoring-parity, unit-cine, etc.)

- [ ] **Step 2: Manual headful probe - low-angle recovery**

Run: `node probes/cine-subject-frame-probe.mjs`
Verify:
- Hero Low shot: subject stays in frame, no bottom-edge loss
- Below Glider: same
- Recovery guard engages smoothly, no shake

- [ ] **Step 3: Manual headful probe - directional coverage**

Run: `node probes/cine-thermal-lock-probe.mjs` (or create new)
Verify:
- Thermal: orbit_thermal still appears but rotates with side_profile, lead_approach, flyby
- Straight glide: orbit_cruise appears (front-quarter), flyby appears
- No 5+ minute stuck on single shot

- [ ] **Step 4: Manual headful probe - high replay speed (50x)**

Run replay at 50x with cinematic on
Verify:
- Gimbal center doesn't snap (tau floor works)
- No bearing jumps > 2°/frame
- Subject stays framed

- [ ] **Step 5: Commit verification**

```bash
git commit --allow-empty -m "cine: integration verified - low-angle recovery, directional coverage, high-speed stability"
```

---

### Task 11: Continuous 3D Marker Motion During Replay

**Files:**
- Modify: `js/s3d-markers.js` (lines 1471-1477)
- Test: `tools/checks/unit-cine.test.mjs` + manual headful probe

**Interfaces:**
- Consumes: `ctx.replayActive()`, `ctx.replayChaseActive()`, `ctx.replayFpvActive()`, `ctx.cinematicMode?.()`
- Produces: Continuous `s3dDomMarkerSyncRaf` scheduling during replay

**Problem:** Marker motion rAF only fires when `s3dCameraMoving=true` (MapLibre `move` event). During replay with `jumpTo` (instant), flag is false → field markers don't update projection every frame.

- [ ] **Step 1: Write failing test for continuous replay motion**

```javascript
test('marker motion rAF: schedules continuously during replay chase/cine', () => {
  // Mock replayActive=true, replayChaseActive=true
  // Call s3dScheduleMarkerMotion
  // Verify rAF scheduled and re-schedules after callback
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: FAIL (only schedules when s3dCameraMoving)

- [ ] **Step 3: Implement fix in `js/s3d-markers.js`**

At lines 1471-1477:
```javascript
function s3dScheduleMarkerMotion() {
  if (ctx.map3dPaused()) return;
  // During replay, markers move continuously via interpolation
  const isReplayMoving = ctx.replayActive() && (ctx.replayChaseActive() || ctx.replayFpvActive() || ctx.cinematicMode?.());
  if (ctx.s3dDomMarkerSyncRaf !== null && !isReplayMoving) return;
  ctx.s3dDomMarkerSyncRaf = requestAnimationFrame(() => {
    ctx.s3dDomMarkerSyncRaf = null;
    s3dUpdateDomMarkerPositions();
    // Re-schedule if still replaying
    if (isReplayMoving) s3dScheduleMarkerMotion();
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node tools/checks/unit-cine.test.mjs`
Expected: PASS

- [ ] **Step 5: Manual headful probe at 50x replay**

Run replay at 50x with cinematic on
Verify: field markers glide smoothly, no stepping at 16ms camera interval

- [ ] **Step 6: Commit**

```bash
git add js/s3d-markers.js tools/checks/unit-cine.test.mjs
git commit -m "cine: continuous 3D marker motion rAF during replay chase/cine"
```

---

### Task 12: Use easeTo for Replay Camera to Keep s3dCameraMoving True

**Files:**
- Modify: `js/camera.js` (line 2087)
- Test: Manual headful probe

**Interfaces:**
- Consumes: `followCtx.replayActive()`, `chaseActive`, `cine`
- Produces: `ease3D` boolean for `map3d.easeTo` vs `jumpTo`

**Problem:** Replay camera uses `jumpTo` (instant) for chase/cine, which doesn't fire continuous `move` events → `s3dCameraMoving` stays false → marker rAF not scheduled.

- [ ] **Step 1: Write test/verify behavior**

```javascript
// Manual: verify move events fire continuously during replay chase
```

- [ ] **Step 2: Implement fix in `js/camera.js`**

At line 2087:
```javascript
// OLD:
const ease3D = animate && !(chaseActive && !force);
// NEW: For replay chase/cine, always ease to keep move events firing
const ease3D = animate || (followCtx.replayActive() && (chaseActive || cine));
```

Also adjust duration for replay (shorter ease so it lands before next tick):
```javascript
const duration3D = force
  ? Math.round(panDuration * 1000)
  : (followCtx.replayActive() ? Math.round(panDuration * 400) : Math.round(panDuration * 600));
```

- [ ] **Step 3: Manual headful probe at 50x replay**

Run replay at 50x with chase/cine
Verify: `s3dCameraMoving` stays true, markers update every frame, no stepping

- [ ] **Step 4: Commit**

```bash
git add js/camera.js
git commit -m "cine: replay camera uses easeTo for continuous move events"
```

---

### Task 13: Server-Side Track Thinning - 1500 Points Per Hour

**Files:**
- Modify: `ogn-proxy.php` (lines 1612-1621, 1786-1791)
- Test: Manual verification + payload size check

**Interfaces:**
- Consumes: `$points` array, `$metaWindow` (requested window), actual point timestamps
- Produces: Thinned point array with max 1500 points per hour of actual flight time

**Problem:** Current 1500-point cap across entire track regardless of duration. 12-hour flight → 1 point per 29s → visible steps at 50×.

- [ ] **Step 1: Verify current behavior**

```bash
# Request track for 12h flight, check point count
curl "ogn-proxy.php?track=1&id=HEX&window=43200" | jq '.points | length'
# Expected: ~1500 (current cap)
```

- [ ] **Step 2: Implement fix in `ogn-proxy.php` (JSON endpoint, lines 1612-1621)**

```php
// OLD:
$total = count($points);
if (!$full && $total > 1500) {
    $step = (int)ceil($total / 1500);

// NEW:
$total = count($points);
if (!$full && $total > 1500) {
    // 1500 points per hour of ACTUAL flight time (from point timestamps)
    $firstTs = $points[0][3] ?? $now;
    $lastTs  = $points[$total - 1][3] ?? $now;
    $flightHours = max(1, ($lastTs - $firstTs) / 3600);
    $maxPoints = 1500 * $flightHours;
    if ($total > $maxPoints) {
        $step = (int)ceil($total / $maxPoints);
```

- [ ] **Step 3: Implement fix in `ogn-proxy.php` (binary endpoint, lines 1786-1791)**

Same logic for binary `tracks_bin` endpoint.

- [ ] **Step 4: Verify fix**

```bash
# Request track for 12h flight
curl "ogn-proxy.php?track=1&id=HEX&window=43200" | jq '.points | length'
# Expected: ~18000 (1500 * 12 hours)

# Verify payload size reasonable
curl -s "ogn-proxy.php?tracks_bin=1&ids=HEX1,HEX2&window=43200" | wc -c
# Expected: ~200-400KB binary for 12h multi-track
```

- [ ] **Step 5: Manual headful probe at 50x replay**

Run replay at 50x for 12h flight
Verify: field markers glide smoothly (48ms wall between points at 1Hz = 20fps glide)

- [ ] **Step 6: Commit**

```bash
git add ogn-proxy.php
git commit -m "track: 1500 points per hour of flight time (not total) for smooth high-speed replay"
```

---

## Execution Order

**Phase 1: Viewport Recovery (highest user impact)**
- Tasks 1-2: Pitch trim + recovery guard — independent, do first

**Phase 2: Directional Coverage**
- Task 3: Orbit diversity constants → Task 4: Front-shot scores (depends on 3)

**Phase 3: High-Speed Stability (cine + replay)**
- Task 6: Thermal lock wall-time + gimbal tau floor — after 1-2
- Task 11: Continuous marker motion rAF during replay — independent, high impact
- Task 12: Replay camera easeTo for move events — after 11 (same pipeline)

**Phase 4: Shot Variety**
- Tasks 5, 7, 8: Thermal decay, banking fade, gaggle smoothing — independent, parallelize

**Phase 5: Server-Side Track Resolution**
- Task 13: 1500 pts/hour thinning — independent, enables Phase 3 smoothness

**Phase 6: Polish**
- Task 9: Constants export
- Task 10: Integration verification — last

## Estimated Effort

| Task | Complexity | Risk |
|------|------------|------|
| 1. Pitch trim fix (low-angle enable) | Medium | Low |
| 2. Recovery guard | Low | Low |
| 3. Orbit diversity | Low | Medium |
| 4. Front-shot scores | Low | Medium |
| 5. Thermal orbit decay | Low | Low |
| 6. High-speed fixes (thermal lock + gimbal tau) | Medium | Low |
| 7. Banking fade | Low | Low |
| 8. Gaggle smoothing | Low | Low |
| 9. Constants export | Trivial | None |
| 10. Integration | Medium | Medium |
| 11. Continuous marker motion rAF (replay) | Medium | Low |
| 12. Replay camera easeTo | Low | Low |
| 13. Server 1500 pts/hour thinning | Medium | Low |

Total: ~13 focused commits, each independently testable.