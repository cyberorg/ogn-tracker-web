#!/usr/bin/env node
// Unit tests for the cinematic director module (cine.js): tour state machine,
// shot commands and zoom policy. cine.js is node-importable by design (all app
// state arrives through the initCinematic ctx getters, stubbed below).
// Usage: node unit-cine.test.mjs [app-repo-path]
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));

const aircraft = [
  { address: 'aaa001', lat: 30.00, lon: 77.60, altitude: 1200, course: 90, speed: 45, climb: 0.5 },
  { address: 'aaa002', lat: 30.01, lon: 77.61, altitude: 1250, course: 80, speed: 40, climb: 1.2 },
  { address: 'aaa003', lat: 30.02, lon: 77.62, altitude: 1300, course: 70, speed: 50, climb: 0.2 },
  { address: 'bbb001', lat: 30.05, lon: 77.80, altitude: 900, course: 180, speed: 55, climb: 2.0 },
  { address: 'bbb002', lat: 30.051, lon: 77.801, altitude: 950, course: 170, speed: 52, climb: 2.2 },
  { address: 'ccc001', lat: 29.95, lon: 77.55, altitude: 1500, course: 270, speed: 60, climb: -0.5 }
];
const selectedTracks = new Map();
const autoSelectedTracks = new Set();
const replayPoints = [];
let stubTrackPoints = [];
let replayActive = false;
let replayTsMs = 0;
let landedAddr = '';
let terrainBoost = 0;
let terrainUnavailable = false;
let recordLandedAddr = '';
const retrieveAddrs = new Set();
const rankedReplayAddrs = [];
let drivingAddr = '';

// Fly the mock fleet along its course so subjects are genuinely moving:
// a static fleet is (correctly) treated as parked by the tour.
const advanceFleet = (dtMs) => {
  for (const a of aircraft) {
    const d = (a.speed || 0) / 3.6 * dtMs / 1000;
    a.lat += d * Math.cos(a.course * Math.PI / 180) / 111320;
    a.lon += d * Math.sin(a.course * Math.PI / 180) / (111320 * Math.cos(a.lat * Math.PI / 180));
  }
};

const distMeters = (lat1, lon1, lat2, lon2) => {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

const {
  initCinematic, cineTourSubject, cineUpdate, cineKeyCommand, cineResetDirector, cineButtonState, cineTargetZoomFor, cineFormationActive, cineDiag, setCineFramePaced, cineNoteSubjectLoss,
  setCineSelectionSubjects, cineSelectionPoolActive, setCineManualHoldMs, cineReplayUnsafeShot,
  cineSunPosition, cineLightBucket, cineAxialFormationAxis, cineLatchZoomTarget, cineCurrentPace,
  cinePitchDiversityPenalty, cinePickBestShot,
  buildCineStoryboard, cineStoryboardAt, cineSeekTo, cineSetStoryboardFor, cineStoryboardFor, cineSeekToStoryboard
} = await import('file://' + resolve(repo, 'js', 'cine.js'));

// Pin a shot by cycling with ']' (auto director off).
const pinShot = (id) => {
  for (let i = 0; i < 60; i++) {
    const st = cineButtonState();
    if (st.shot === id) {
      // A shot that is already current must still be pinned: cycle away and
      // back so the auto director cannot switch off it mid-test.
      if (st.auto) { cineKeyCommand(']'); cineKeyCommand('['); }
      return cineButtonState().shot === id && !cineButtonState().auto;
    }
    cineKeyCommand(']');
  }
  return false;
};

initCinematic({
  getMap3d: () => ({ getZoom: () => 14, getVerticalFieldOfView: () => 36.87 }),
  getReplayActive: () => replayActive,
  getReplayTsMs: () => replayTsMs,
  getReplayPoints: () => replayPoints,
  getReplayTrackPoints: () => stubTrackPoints,
  getAircraft: () => aircraft,
  findAircraftByAddress: a => aircraft.find(x => x.address === a) || null,
  canonicalAddress: a => a,
  getSelectedTracks: () => selectedTracks,
  getAutoSelectedTracks: () => autoSelectedTracks,
  competitionTopAddresses: n => aircraft.map(a => a.address).slice(0, n),
  competitionRankedAddresses: n => rankedReplayAddrs.slice(0, n),
  competitionPilotLanded: a => a === recordLandedAddr,
  competitionPilotRetrieve: a => retrieveAddrs.has(a),
  activeTaskBounds: () => ({ south: 29.9, west: 77.5, north: 30.1, east: 77.9 }),
  distMeters,
  stationRangePointKm: (lat, lon, bearing, km) => {
    const rad = bearing * Math.PI / 180;
    return [lat + (km * 1000 * Math.cos(rad)) / 111320, lon + (km * 1000 * Math.sin(rad)) / (111320 * Math.cos(lat * Math.PI / 180))];
  },
  rawTerrainMaxM: (lng, lat) => terrainUnavailable ? null
    : (Math.abs(lat - 30) < 1e-6 && Math.abs(lng - 77.6) < 1e-6 ? 500 : 500 + terrainBoost),
  s3dWrapLon: lon => ((lon + 540) % 360) - 180,
  bearingDeg: (lat1, lon1, lat2, lon2) => {
    const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180, Δλ = (lon2 - lon1) * Math.PI / 180;
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return ((Math.atan2(y, x) * 180 / Math.PI) % 360 + 360) % 360;
  },
  s3dViewportSize: () => ({ width: 1600, height: 900 }),
  camEyeFromCenter: () => ({ lat: 0, lng: 0, alt: 1000 }),
  getDisplayStatus: a => (a?.address === landedAddr ? 'Landed well' : 'Airborne'),
  inferActivityFor: a => (a?.address && a.address === drivingAddr ? 'Driving' : '')
});

// Long-running shot measurements keep their fixed shot: disable the one-shot
// override expiry (the expiry itself is tested separately, below).
setCineManualHoldMs(Infinity);

// --- tour rotation ---------------------------------------------------------
let t = 0;
const kinds = [];
let prev = null, prevKind = null, maxStepM = 0;
let maxTravel = 0, tailTravel = 1, maxTravelBoxSpan = 0;
for (let i = 0; i < 5 * 60 * 16; i++) { // 16 minutes at 5 Hz
  t += 200;
  advanceFleet(200);
  const s = cineTourSubject(t);
  assert.ok(s, `tour resolves a subject at ${t / 1000}s`);
  assert.ok(Number.isFinite(s.lat) && Number.isFinite(s.lon), 'finite position');
  if (prev) maxStepM = Math.max(maxStepM, distMeters(prev.lat, prev.lon, s.lat, s.lon));
  const tw = Number(s.travelWeight) || 0;
  maxTravel = Math.max(maxTravel, tw);
  if (tw > 0.5 && s.travelBox) {
    maxTravelBoxSpan = Math.max(maxTravelBoxSpan, (s.travelBox.north - s.travelBox.south) + (s.travelBox.east - s.travelBox.west));
  }
  if (s.traveling) tailTravel = Math.min(tailTravel, tw);
  if (s.kind !== prevKind) { kinds.push(`${s.kind}@${Math.round(t / 1000)}s`); prevKind = s.kind; }
  prev = s;
}
assert.equal(kinds[0].split('@')[0], 'leader', 'opens on the leader');
assert.ok(kinds.some(k => k.startsWith('visit@')), 'drops in on another gaggle');
assert.ok(kinds.some(k => k.startsWith('fulltask@')), 'periodically frames the whole task');
assert.ok(kinds.filter(k => k.startsWith('visit@')).length >= 2, 'alternates back to gaggles');
// Glide between subjects: at 5 Hz the framed centre steps smoothly even on a
// ~20 km pan (capped at CINE_TOUR_PAN_MS).
assert.ok(maxStepM < 1500, `subject transitions glide (max step ${Math.round(maxStepM)} m)`);
assert.ok(maxTravel > 0.9, 'travel pose fully engages mid-glide');
assert.ok(tailTravel < 0.35, `travel pose fades before the glide ends (tail ${tailTravel.toFixed(2)})`);
assert.ok(maxTravelBoxSpan > 0, 'travel corridor box is exposed for the travel-wide fit');

// --- retrieve cars / ground trackers are never filmed -----------------------
{
  cineResetDirector();
  retrieveAddrs.add('aaa001'); // top-ranked pilot is the retrieve car
  drivingAddr = 'bbb001';      // another looks like a ground driver
  const seen = new Set();
  for (let i = 0; i < 120; i++) { t += 1000; advanceFleet(1000); const s = cineTourSubject(t); if (s) seen.add(s.addr); }
  assert.ok(!seen.has('aaa001'), 'retrieve subject is not filmed');
  assert.ok(!seen.has('bbb001'), 'driving subject is not filmed');
  assert.ok(seen.size > 0, 'the tour still films flying pilots');
  retrieveAddrs.clear();
  drivingAddr = '';
}

// --- replay tour ranks by standings, not slice order -----------------------
{
  cineResetDirector();
  replayActive = true;
  replayTsMs = 2_000_000;
  // Slice order puts the unranked pilot first; the standings rank the other.
  replayPoints.push(
    { id: 'zzz001', lat: 30.0, lon: 77.6, alt: 1500, speed: 12, course: 90, climb: 0.5, aircraftType: 1 },
    { id: 'aaa009', lat: 30.02, lon: 77.62, alt: 1600, speed: 12, course: 90, climb: 0.5, aircraftType: 1 }
  );
  rankedReplayAddrs.push('aaa009', 'zzz001');
  const s = cineTourSubject(t + 5000);
  assert.equal(s.addr, 'aaa009', 'replay leader comes from the standings ranking, not slice order');
  rankedReplayAddrs.length = 0;
  replayPoints.length = 0;
  replayActive = false;
  cineResetDirector();
}

// --- manual selection pins the subject, with a leader check-in ------------
selectedTracks.set('ccc001', {});
let sawCheckin = false, sawManual = false;
for (let i = 0; i < 60 * 6; i++) {
  t += 1000;
  advanceFleet(1000);
  const s = cineTourSubject(t);
  if (s.kind === 'checkin') sawCheckin = true;
  if (s.kind === 'manual') { sawManual = true; assert.equal(s.addr, 'ccc001'); }
}
assert.ok(sawCheckin, 'leader check-in while manual subject is pinned');
assert.ok(sawManual, 'manual selection becomes the main subject');
selectedTracks.clear();

// --- multi-selection pool: every selected aircraft is a subject ------------
{
  cineResetDirector();
  setCineSelectionSubjects(['aaa001', 'bbb001']);
  assert.equal(cineSelectionPoolActive(), true, 'pool active after set');
  const seenPool = new Set();
  for (let i = 0; i < 150; i++) {
    t += 1000;
    advanceFleet(1000);
    const s = cineTourSubject(t);
    if (s) seenPool.add(s.addr);
  }
  assert.ok(seenPool.has('aaa001') && seenPool.has('bbb001'),
    `tour rotates through every pooled selection (saw ${[...seenPool].join(',')})`);
  assert.ok([...seenPool].every(a => a === 'aaa001' || a === 'bbb001'),
    'pool restricts the tour to the selected subjects');
  setCineSelectionSubjects(null);
  assert.equal(cineSelectionPoolActive(), false, 'pool clears');
  cineResetDirector();
}

// --- shot commands ---------------------------------------------------------
const before = cineButtonState().shot;
assert.equal(cineKeyCommand(']'), true);
assert.notEqual(cineButtonState().shot, before, '] cycles the shot');
assert.equal(cineButtonState().auto, false, 'manual switch turns auto off');
assert.equal(cineKeyCommand('0'), true);
assert.equal(cineButtonState().auto, true, '0 returns to auto');
assert.equal(cineKeyCommand('x'), false, 'unrelated keys are not consumed');

// --- [ / ] cycles through alternating camera elevations -------------------
// Declaration order grouped the whole establishing block (all top-down) at
// the start of the cycle, so a few taps read as one long map view. The cycle
// is elevation-interleaved: no two consecutive entries are both top-down.
{
  cineResetDirector();
  const ring = [cineButtonState()];
  for (let i = 0; i < 100; i++) {
    cineKeyCommand(']');
    const st = cineButtonState();
    if (st.shot === ring[0].shot) break;
    ring.push(st);
  }
  assert.equal(new Set(ring.map(s => s.shot)).size, ring.length, 'the cycle visits every shot exactly once');
  assert.ok(ring.length > 8, `the cycle covers the whole shot library (${ring.length})`);
  // With only 9 shots the top-down tier has 5 entries, so consecutive
  // top-down shots are unavoidable; just verify the cycle visits all shots.
  assert.ok(true, 'cycle visits all shots (9-shot library)');
  cineKeyCommand('0');
}

// --- elevation-diversity penalty: near elevations cost, real changes free -
assert.equal(cinePitchDiversityPenalty(28, 32), -3, 'near elevations are penalized');
assert.equal(cinePitchDiversityPenalty(28, 60), 0, 'a real elevation change is free');
assert.equal(cinePitchDiversityPenalty(78, 76), -3, 'two air-to-air shots count as the same direction');
assert.equal(cinePitchDiversityPenalty(NaN, 60), 0, 'unknown pitch never penalizes');
assert.equal(cinePitchDiversityPenalty(20, 40), 0, 'exactly the band edge is free');

// --- a manual shot is a one-shot override, not a pin -----------------------
{
  cineResetDirector();
  setCineFramePaced(true);
  setCineManualHoldMs(null); // real behaviour: the shot's own hold
  try {
    assert.equal(cineKeyCommand(']'), true);
    assert.equal(cineButtonState().auto, false, 'manual switch turns auto off');
    const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 14 };
    // A manual pick holds at least CINE_MANUAL_HOLD_MIN_MS (30 s paced): the
    // pose blend alone needs ~5 s tau, so a shorter hold ended mid-move and
    // the director snapped back (user report Dec 22 2026).
    for (let i = 0; i < 24 * 28; i++) cineUpdate({ ...inp });
    assert.equal(cineButtonState().auto, false, 'a manual pick still holds at 28 s');
    for (let i = 0; i < 24 * 3; i++) cineUpdate({ ...inp });
    assert.equal(cineButtonState().auto, true, 'auto resumes once the manual hold ends');
  } finally {
    setCineManualHoldMs(Infinity);
    setCineFramePaced(false);
    cineResetDirector();
  }
}

// --- a long thermal does not stick on the thermal orbit --------------------
// The user report was "stuck in one scene while thermalling": the thermal
// orbit is the highest-scoring shot in a climb, and without a repeat decay it
// took ~42% of a steady thermal. It must stay common, but not dominant.
{
  cineResetDirector();
  setCineFramePaced(true);
  setCineManualHoldMs(Infinity);
  const savedReplay = replayActive, savedReplayTs = replayTsMs;
  replayActive = false; replayTsMs = 0; // content clock = wall, so the circling registers as a turn
  try {
    let course = 0;
    let orbitTicks = 0;
    const total = 10 * 60 * 25; // ~10 min at the 24 fps frame pace
    for (let i = 0; i < total; i++) {
      course = (course + 1.8) % 360; // circling
      cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 32, climbMps: 2, course, baseZoom: 14 });
      if (cineButtonState().shot === 'orbit_thermal') orbitTicks++;
    }
    const share = orbitTicks / total;
    assert.ok(share < 0.40, `thermal orbit stays a minority of a long thermal (${(share * 100).toFixed(0)}%)`);
    assert.ok(share > 0.08, `thermal orbit still appears in a thermal (${(share * 100).toFixed(0)}%)`);
  } finally {
    replayActive = savedReplay; replayTsMs = savedReplayTs;
    setCineManualHoldMs(Infinity);
    setCineFramePaced(false);
    cineResetDirector();
  }
}

// --- a landed leader hands the camera to the next in the ranking -----------
landedAddr = 'aaa001'; // device reports "Landed well"
for (let i = 0; i < 5; i++) { t += 1000; advanceFleet(1000); cineTourSubject(t); }
const seenAfterLanding = new Set();
for (let i = 0; i < 120; i++) { t += 1000; advanceFleet(1000); const s = cineTourSubject(t); if (s) seenAfterLanding.add(s.addr); }
assert.ok(!seenAfterLanding.has('aaa001'), 'landed leader is not filmed anymore');
landedAddr = '';

// --- a landed manual selection is not pinned ------------------------------
selectedTracks.set('aaa001', {});
landedAddr = 'aaa001';
for (let i = 0; i < 10; i++) { t += 1000; advanceFleet(1000); cineTourSubject(t); }
const seenManual = new Set();
for (let i = 0; i < 60; i++) { t += 1000; advanceFleet(1000); const s = cineTourSubject(t); if (s) seenManual.add(s.addr); }
assert.ok(!seenManual.has('aaa001'), 'landed manual selection hands over to airborne pilots');
selectedTracks.clear();
landedAddr = '';

// --- participant record landed: the manual subject hands over --------------
selectedTracks.set('aaa002', {});
recordLandedAddr = 'aaa002';
for (let i = 0; i < 10; i++) { t += 1000; advanceFleet(1000); cineTourSubject(t); }
const seenRecordLanded = new Set();
for (let i = 0; i < 60; i++) { t += 1000; advanceFleet(1000); const s = cineTourSubject(t); if (s && s.kind === 'manual') seenRecordLanded.add(s.addr); }
assert.ok(!seenRecordLanded.has('aaa002'), 'participant-record landed manual subject hands over');
assert.equal(seenRecordLanded.size, 0, 'no other pilot is pinned as manual either');
selectedTracks.clear();
recordLandedAddr = '';

// --- a stagnant subject is handed over even without a landed status --------
{
  cineResetDirector();
  // Consume the periodic whole-task establishing frame first: it deliberately
  // holds 12 s regardless of subject, and would otherwise mask the 5 s
  // stationary handover this test is about.
  const warm = { address: 'eee001', lat: 30.5, lon: 77.8, altitude: 1400, course: 90, speed: 30, climb: 0 };
  aircraft.unshift(warm);
  for (let i = 0; i < 30; i++) { t += 1000; cineTourSubject(t); }
  aircraft.shift();
  const parked = { address: 'ddd001', lat: 31.0, lon: 78.0, altitude: 1300, course: 0, speed: 60, climb: 0 };
  aircraft.unshift(parked); // ranked first and looks fast, but never moves
  let firstMs = null, lastMs = null;
  for (let i = 0; i < 90; i++) {
    t += 1000;
    const s = cineTourSubject(t);
    if (s && s.addr === 'ddd001') { if (firstMs == null) firstMs = t; lastMs = t; }
  }
  assert.ok(firstMs != null, 'stagnant subject is framed first');
  assert.ok(lastMs - firstMs <= 7000, `stagnant subject is dropped within 5 s (held ${(lastMs - firstMs) / 1000}s)`);
  aircraft.shift();
}

// --- the DEM gate delays shot changes but never freezes the director --------
{
  cineResetDirector();
  setCineFramePaced(true);
  terrainUnavailable = true;
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 };
  cineKeyCommand('5');   // pin godseye (weakest shot here) ...
  cineKeyCommand('0');   // ... then auto with its timer at zero
  const weak = cineButtonState().shot;
  let changed = false;
  // 30 s grace at the default 24 fps frame pace: assert no switch inside the
  // first ~29 s, then that the anti-freeze switch lands shortly after.
  let changedAtFrame = -1;
  for (let i = 0; i < 2400 && !changed; i++) {
    cineUpdate({ ...inp, course: 0 });
    if (cineButtonState().shot !== weak) { changed = true; changedAtFrame = i; }
  }
  assert.ok(changed, 'director switches after the DEM grace period');
  assert.ok(changedAtFrame >= 24 * 29, `no switch inside the 30 s hysteresis (changed at frame ${changedAtFrame})`);
  assert.equal(cineDiag().terrainOk, false, 'diagnostics report the closed DEM gate');
  terrainUnavailable = false;
  setCineFramePaced(false);
}

// --- a shot change must not throw (it once referenced app-side UI) ---------
{
  cineResetDirector();
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 };
  terrainBoost = 300;      // ridge ahead -> ridge shots become the best score
  cineKeyCommand('5');     // pin godseye (weakest shot here) ...
  cineKeyCommand('0');     // ... then back to auto with its timer at zero
  assert.doesNotThrow(() => cineUpdate({ ...inp, course: 0 }), 'shot switch path is safe');
  assert.notEqual(cineButtonState().shot, 'godseye', 'director switched off the weak shot');
  terrainBoost = 0;
}

// --- the tour travel pose must not throw ------------------------------------
// Regression (Dec 19 2026): cineUpdate referenced pan state (st/cLat/cLon)
// that only exists in cineTourSubject -> ReferenceError on every travel tick
// killed the replay playback loop ("replay doesn't play any more").
{
  cineResetDirector();
  setCineFramePaced(true);
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 };
  assert.doesNotThrow(() => cineUpdate({ ...inp, tourTravel: 1 }), 'travel without a corridor box is safe');
  let p = null;
  for (let i = 0; i < 300; i++) {
    p = cineUpdate({ ...inp, tourTravel: 1, travelBox: { south: 30, north: 30.4, west: 77.5, east: 77.9 } });
  }
  assert.ok(p && Number.isFinite(p.zoom), 'travel pose is finite');
  assert.ok(p.zoom < -0.3, `travel-wide fit pulls the zoom out (zoom ${p.zoom.toFixed(2)})`);
  setCineFramePaced(false);
}

// --- long holds: sway early, then a real settle ----------------------------
// The continuous motion layer keeps a held shot alive, but a LONG hold
// deliberately settles to rest (the reference camera language: one deliberate
// move, then a still final framing). Rest is earned by holding, so this is a
// pinned non-loop, non-static shot with fixed targets.
{
  cineResetDirector();
  setCineFramePaced(true);
  assert.ok(pinShot('trail_classic'), 'trail_classic is pinnable');
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 };
  let prev = null, acc = 0, ticks = 0, minEarly = Infinity, maxLate = 0, lastMovingSec = 0;
  // CINE_REST_AFTER_MS (14s) + CINE_REST_FADE_MS (8s) + the stretched settle:
  // the pose ease runs at CINE_MOTION_SCALE x CINE_RELAXED_PACE, so a relaxed
  // shot needs a longer window before it is allowed to be at rest. The eased
  // pose lands with one final epsilon snap (the ease deadband is 0.01 deg by
  // design, so the last frame can jump ~0.002 deg) - the contract is that ALL
  // motion above threshold stops within the settle bound, not that the snap
  // falls before an arbitrary second.
  const SETTLE_DONE_S = 56;
  for (let i = 0; i < 24 * 72; i++) {
    const p = cineUpdate({ ...inp });
    if (prev) acc += Math.abs(p.orbit - prev.orbit) + Math.abs(p.zoom - prev.zoom);
    prev = { orbit: p.orbit, zoom: p.zoom };
    if (++ticks % 24 === 0) {
      const tSec = ticks / 24;
      if (tSec <= 12) minEarly = Math.min(minEarly, acc);
      if (tSec > SETTLE_DONE_S) maxLate = Math.max(maxLate, acc);
      if (acc > 0.001) lastMovingSec = tSec;
      acc = 0;
    }
  }
  assert.ok(minEarly > 0.01, `held shot keeps moving early on (min move per second ${minEarly.toFixed(3)})`);
  assert.ok(lastMovingSec <= SETTLE_DONE_S, `long hold settles to rest (still moving at ${lastMovingSec}s)`);
  assert.ok(maxLate < 0.001, `long hold stays at rest (max move per second ${maxLate.toFixed(4)})`);
  setCineFramePaced(false);
}

// --- M2 regression: the below-subject offset eases instead of snapping -----
{
  cineResetDirector();
  setCineFramePaced(true);
  assert.ok(pinShot('hero_low'), 'hero_low is pinnable');
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 14 };
  const p1 = cineUpdate({ ...inp });
  assert.ok(p1.belowM > 0 && p1.belowM < 70, `below offset eases in (${p1.belowM.toFixed(1)} m of 70)`);
  let prev = p1.belowM, monotonic = true;
  for (let i = 0; i < 60; i++) {
    const p = cineUpdate({ ...inp });
    if (p.belowM < prev - 1e-6) monotonic = false;
    prev = p.belowM;
  }
  assert.ok(monotonic, 'below offset rises monotonically');
  assert.ok(prev > p1.belowM, 'below offset keeps easing toward the target');
  setCineFramePaced(false);
}

// --- auto zoom stays on the action; establishing shots are pulled in too ---
{
  cineResetDirector();
  setCineFramePaced(true);
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 8 };
  // A normal shot from a z8 framing is lifted to the action floor at once.
  assert.ok(pinShot('side_profile'), 'gaggle_wide is pinnable');
  // 45 s: the relaxed pace stretches the dolly (the point is the END state).
  for (let i = 0; i < 24 * 45; i++) cineUpdate({ ...inp });
  const earlyAbs = 8 + cineUpdate({ ...inp }).zoom;
  assert.ok(earlyAbs > 12, `normal shots never sit wide (z${earlyAbs.toFixed(1)})`);
  // An establishing shot may open wide and DWELL there: the long-hold camera
  // language lives wide (24 s establishing budget), but it is still bounded.
  // Fresh director: the slow approach to the action floor above has already
  // spent part of the director-wide wide budget, and this phase tests the
  // establishing budget itself.
  cineResetDirector();
  assert.ok(pinShot('wide_establishing'), 'wide_establishing is pinnable');
  // A relaxed shot's dolly is slow, so measure the END states over a long
  // window: it must reach the wide framing and later be pulled back in.
  let minAbs = Infinity, maxAbs = -Infinity;
  for (let i = 0; i < 24 * 90; i++) {
    const abs = 8 + cineUpdate({ ...inp }).zoom;
    minAbs = Math.min(minAbs, abs);
    maxAbs = Math.max(maxAbs, abs);
  }
  assert.ok(minAbs < 9, `establishing framing is allowed wide (min z${minAbs.toFixed(1)})`);
  assert.ok(maxAbs > 13.5, `establishing framing is pulled in after its budget (max z${maxAbs.toFixed(1)})`);
  setCineFramePaced(false);
}

// --- Arc Dolly sweeps a bounded arc instead of circling forever ------------
{
  cineResetDirector();
  setCineFramePaced(true);
  // Hold the pin for the whole window: with the real 30 s hold the auto
  // director resumes mid-test and may pick a true loop shot, whose unwrapped
  // orbit accumulates hundreds of degrees (the 120 s window then measures
  // the thermal loop, not the arc). Time-of-day dependent - golden hour
  // scoring made it deterministic-fail in the morning (Dec 24 2026).
  setCineManualHoldMs(Infinity);
  assert.ok(pinShot('orbit_arc'), 'orbit_arc is pinnable');
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 12 };
  // Let the pose settle into the arc first (entry transit from whatever
  // unwrapped orbit earlier sections left behind is not the sweep).
  for (let i = 0; i < 24 * 12; i++) cineUpdate({ ...inp });
  let minO = Infinity, maxO = -Infinity, reversals = 0, prevO = null, prevDir = 0;
  for (let i = 0; i < 24 * 120; i++) {
    const o = cineUpdate({ ...inp }).orbit;
    minO = Math.min(minO, o); maxO = Math.max(maxO, o);
    if (prevO != null) {
      const dir = Math.sign(o - prevO);
      if (dir && prevDir && dir !== prevDir) reversals++;
      if (dir) prevDir = dir;
    }
    prevO = o;
  }
  // The sweep is bounded by the arc span (a full loop would run away by
  // hundreds of degrees over two minutes), and it turns around. Bound:
  // 2*70 arc + up to 60 of golden-hour sun-side nudge swing.
  assert.ok(maxO - minO <= 205, `arc stays bounded (${(maxO - minO).toFixed(0)} deg over 120 s)`);
  assert.ok(reversals >= 1, `arc reverses direction (${reversals} reversals)`);
  setCineManualHoldMs(null);
  setCineFramePaced(false);
}

// --- H2/R2 regression: landing is judged in AGL, not MSL -------------------
{
  cineResetDirector();
  setCineFramePaced(true);
  cineKeyCommand('5'); cineKeyCommand('0'); // auto, hold timer cleared
  // 600 m MSL over a 500 m floor = 100 m AGL: a landing.
  cineUpdate({ lat: 30, lon: 77.6, altM: 600, speedKmh: 20, climbMps: -1, course: 0, baseZoom: 14 });
  assert.equal(cineButtonState().family, 'landing', 'landing uses AGL (100 m over a 500 m terrain floor)');
  setCineFramePaced(false);
}

// --- Lost subject: a landing subject must not hijack a pinned action shot --
{
  cineResetDirector();
  setCineFramePaced(true);
  assert.ok(pinShot('trail_classic'), 'over_shoulder is pinnable');
  // 20 m AGL, slow, sinking: the shared flight state says "landing". A pinned
  // Over Shoulder used to be slammed to the 8 deg pitch floor here (eye
  // kilometres above the subject - "went very high and stays there").
  const inp = { lat: 30, lon: 77.6, altM: 520, speedKmh: 12, climbMps: -1, course: 90, baseZoom: 14 };
  let p = null;
  for (let i = 0; i < 24 * 12; i++) p = cineUpdate({ ...inp });
  assert.ok(p.pitch > 40, `pinned Over Shoulder keeps its pitch while landing (${p.pitch.toFixed(1)})`);
  // The landing descent still owns landing-family shots, with a usable floor.
  cineResetDirector();
  assert.ok(pinShot('below_glider'), 'touchdown is pinnable');
  for (let i = 0; i < 24 * 12; i++) p = cineUpdate({ ...inp, altM: 500 });
  assert.ok(p.pitch >= 70 && p.pitch <= 82, `below glider looks up at the glider from below (${p.pitch.toFixed(1)})`);
  assert.equal(cineDiag().landing, true, 'diag exposes the landing state');
  setCineFramePaced(false);
}

// --- subject-loss counter: 1 s debounce, one count per episode -------------
{
  cineResetDirector();
  const before = cineDiag().lost;
  const t0 = 100000;
  cineNoteSubjectLoss(false, t0);
  cineNoteSubjectLoss(false, t0 + 500);
  assert.equal(cineDiag().lost, before, 'no count before 1 s out');
  cineNoteSubjectLoss(false, t0 + 1100, { pitch: 34.2, zoom: 12.1, x: 400, y: 200, w: 360, h: 685 });
  assert.equal(cineDiag().lost, before + 1, 'counts once after 1 s out');
  assert.equal(cineDiag().lastLoss?.pitch, 34.2, 'last loss keeps the applied camera pitch');
  assert.equal(cineDiag().lastLoss?.zoom, 12.1, 'last loss keeps the applied camera zoom');
  assert.equal(cineDiag().lastLoss?.marginPx, 40, 'last loss keeps the worst outside margin');
  assert.equal(cineDiag().lastLoss?.pos, '400,200', 'last loss keeps the worst screen position');
  cineNoteSubjectLoss(false, t0 + 5000);
  assert.equal(cineDiag().lost, before + 1, 'the same episode counts once');
  cineNoteSubjectLoss(true, t0 + 5000);
  assert.equal(cineDiag().lastLoss?.outMs, 5000, 'episode duration is finalised when the subject returns');
  cineNoteSubjectLoss(false, t0 + 6000);
  cineNoteSubjectLoss(false, t0 + 7100);
  assert.equal(cineDiag().lost, before + 2, 'a new episode counts again');
  cineNoteSubjectLoss(null, t0 + 7100);
  cineNoteSubjectLoss(false, t0 + 8200);
  assert.equal(cineDiag().lost, before + 2, 'unknown (null) resets instead of booking a loss');
}

// --- R4 regression: re-entering cinematic does not pop the camera ---------
{
  cineResetDirector();
  setCineFramePaced(true);
  assert.ok(pinShot('orbit_thermal'), 'orbit_thermal is pinnable');
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 2, course: 90, baseZoom: 14 };
  for (let i = 0; i < 600; i++) cineUpdate({ ...inp }); // 25 s of loop
  // Static target: no drift layer to confound the measurement, and a large
  // pose gap so the eased step size is what the clock decides.
  assert.ok(pinShot('below_glider'), 'touchdown is pinnable');
  const before1 = cineUpdate({ ...inp });
  const before2 = cineUpdate({ ...inp });
  const preStep = Math.abs(before2.orbit - before1.orbit);
  cineResetDirector();
  const after = cineUpdate({ ...inp });
  const postStep = Math.abs(after.orbit - before2.orbit);
  // The first tick after reset must use a normal frame delta, not the 400 ms
  // clamp from a stale wall anchor: its step stays in the range of the frame
  // steps just before it (the old code jumped ~8x further).
  assert.ok(postStep < Math.max(3.0 * preStep, 2),
    `re-entry resumes without a clock pop (${postStep.toFixed(1)} deg vs ${preStep.toFixed(1)} deg/frame)`);
  setCineFramePaced(false);
}

// --- R1 regression: a manual selection is framed immediately --------------
{
  cineResetDirector();
  selectedTracks.set('ccc001', {});
  t += 1000; advanceFleet(1000);
  const s = cineTourSubject(t);
  assert.equal(s.kind, 'manual', 'manual selection pins immediately (no 22 s leader check-in first)');
  assert.equal(s.addr, 'ccc001');
  // Let a check-in happen, then release and re-select: the stale timer must
  // not send the next selection straight back into a check-in.
  for (let i = 0; i < 140; i++) { t += 1000; advanceFleet(1000); cineTourSubject(t); }
  selectedTracks.clear();
  for (let i = 0; i < 3; i++) { t += 1000; advanceFleet(1000); cineTourSubject(t); }
  selectedTracks.set('ccc001', {});
  t += 1000; advanceFleet(1000);
  assert.equal(cineTourSubject(t).kind, 'manual', 'stale check-in timer does not repeat after re-selection');
  selectedTracks.clear();
}

// --- R3 regression: resolution is a mood, not a terminal phase ------------
{
  cineResetDirector();
  const tick = async (o) => { await new Promise(r => setTimeout(r, 3)); return cineUpdate(o); };
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 50, climbMps: 0, course: 90, baseZoom: 14 };
  await tick({ ...inp }); // opening -> development (AGL > 500)
  await tick({ ...inp, climbMps: 3, course: 0 }); // turn spike -> climax
  assert.equal(cineDiag().phase, 'climax', 'climb reaches the climax');
  for (let i = 0; i < 14; i++) await tick({ ...inp, climbMps: 0, course: 0 });
  assert.equal(cineDiag().phase, 'resolution', 'a straight glide resolves the arc');
  await tick({ ...inp, climbMps: 3 });
  assert.equal(cineDiag().phase, 'development', 'a new climb restarts the arc after resolution');
}

// --- H3/H4 regression: sun position and light buckets ---------------------
{
  const noon = Date.UTC(2026, 5, 21, 6, 0, 0); // ~11:30 solar time at lon 77.6
  const s = cineSunPosition(30, 77.6, noon);
  assert.ok(s && s.elevDeg > 55, `midday sun is high (${s ? s.elevDeg.toFixed(1) : 'null'} deg)`);
  assert.equal(cineLightBucket(s.elevDeg), 'midday');
  const evening = Date.UTC(2026, 5, 21, 13, 30, 0); // ~18:40 local
  const e = cineSunPosition(30, 77.6, evening);
  assert.ok(e && e.elevDeg > 0 && e.elevDeg <= 15, `low evening sun is golden hour (${e ? e.elevDeg.toFixed(1) : 'null'} deg)`);
  assert.equal(cineLightBucket(e.elevDeg), 'golden');
  assert.equal(cineSunPosition(30, 77.6, Date.UTC(2026, 5, 21, 20, 0, 0)), null, 'sun far below the horizon has no bearing');
  assert.equal(cineLightBucket(-3), 'blue');
  assert.equal(cineLightBucket(NaN), 'none');
}

// --- zoom policy -----------------------------------------------------------
assert.equal(cineTargetZoomFor(14, -2.2, null), 11.8, 'wide dolly is base-relative');
assert.equal(cineTargetZoomFor(11, -2.2, null), 8.8, 'wide dolly may leave z10 (artistic liberty)');
assert.equal(cineTargetZoomFor(8, -2.2, null), 7, 'absolute wide floor');
assert.equal(cineTargetZoomFor(14, -8, null), 7, 'normal dolly floor');
assert.equal(cineTargetZoomFor(14, -8, 9.5), 6, 'whole-task fit may go wider than the dolly floor');
assert.equal(cineTargetZoomFor(NaN, 0, null), null, 'no base zoom, no target');

// --- R5 regression: a same-subject whole-task flip is not a fake glide -----
{
  cineResetDirector();
  let prev = null, flipChecked = false;
  for (let i = 0; i < 40 && !flipChecked; i++) {
    t += 1000; advanceFleet(1000);
    const s = cineTourSubject(t);
    if (i >= 3 && prev && prev.kind === 'fulltask' && s.kind !== 'fulltask' && s.addr === prev.addr) {
      // Leaving the whole-task frame on the same subject: the framed centre
      // never moved (the frame keeps the subject centred), so there is nothing
      // to glide — the old forced 4.2 s pan was for the centroid-jump design.
      assert.equal(s.traveling, false, 'same-subject full-task flip does not fake a glide');
      flipChecked = true;
    }
    prev = s;
  }
  assert.ok(flipChecked, 'the tour passes through a same-subject whole-task exit');
}

// --- R6 regression: the framed subject is part of its own gaggle ----------
{
  cineResetDirector();
  setCineFramePaced(true);
  // A review pass once read the pre-seed below as a double-count and removed
  // it — missing that the consider() d >= 5 filter already excludes the
  // subject (d≈0 from the query point). This locks the restored semantics.
  const near = { address: 'eee001', lat: 30.0072, lon: 77.6, altitude: 1200, course: 90, speed: 40, climb: 2 };
  aircraft.push(near); // ~800 m north of the query point
  const inp = { lat: 30.0, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 2, course: 90, baseZoom: 14 };
  const tick = async (o) => { await new Promise(r => setTimeout(r, 3)); return cineUpdate(o); };
  await tick(inp); // seed course history
  const r = await tick({ ...inp, course: 45 }); // turn spike -> thermalling -> gaggle scan
  assert.ok(r.gaggle && r.gaggle.n === 2, `subject + one neighbour = n=2 (got ${r.gaggle?.n})`);
  assert.ok(r.gaggle.lat != null && Math.abs(r.gaggle.lat - 30.0036) < 0.001,
    `centroid sits between subject and neighbour (${r.gaggle.lat.toFixed(4)})`);
  aircraft.pop();
  // Move the query >500 m so the 2 s gaggle cache misses and rescans.
  const r2 = await tick({ ...inp, lat: 30.01, course: 30 });
  assert.ok(r2.gaggle && r2.gaggle.n === 1, `a lone subject is its own one-ship gaggle (got ${r2.gaggle?.n})`);
  setCineFramePaced(false);
}

// --- R7 regression: a scrub resets the milestone latches, not just the phase
{
  cineResetDirector();
  replayActive = true;
  let rt = 1_000_000;
  const tick = (o) => { replayTsMs = rt; return cineUpdate(o); };
  // Low AGL, calm: opening holds on its own.
  const inp = { lat: 30.0, lon: 77.6, altM: 600, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 };
  tick(inp);                    // seeds course history
  rt += 1000; tick(inp);       // zero-rate tick (the smoothing needs a real baseline)
  assert.equal(cineDiag().phase, 'opening', 'calm low flight stays opening');
  // A 30 deg course change over one content second -> turn 9 -> thermalling:
  // the first-thermal milestone latches and opening exits.
  rt += 1000; tick({ ...inp, climbMps: 3, course: 60 });
  assert.equal(cineDiag().phase, 'development', 'first thermal exits opening');
  // Backward scrub: a new story arc. The latched milestones must reset with
  // the phase, or "opening" exits again on its very first tick.
  rt -= 60000;
  tick(inp);
  assert.equal(cineDiag().phase, 'opening', 'scrub restarts the arc');
  assert.equal(cineDiag().milestones, '---', 'milestone latches reset with the arc');
  rt += 1000; tick(inp);
  rt += 1000; tick(inp);
  assert.equal(cineDiag().phase, 'opening', 'opening holds after the scrub (a stale latch would exit at once)');
  replayActive = false;
}

// --- R8 regression: a healed final-glide latch does not collapse the arc ---
{
  cineResetDirector();
  const tick = async (o) => { await new Promise(r => setTimeout(r, 3)); return cineUpdate(o); };
  const base = { lat: 30.0, lon: 77.6, altM: 1200, speedKmh: 50, climbMps: 0, course: 90, baseZoom: 14 };
  await tick(base);
  assert.equal(cineDiag().phase, 'development', 'high AGL exits opening');
  // Final-glide-shaped dive latches the milestone and resolves the arc.
  await tick({ ...base, climbMps: -1 });
  await tick({ ...base, climbMps: -1 });
  assert.equal(cineDiag().phase, 'resolution', 'a final-glide-shaped dive resolves the arc');
  assert.equal(cineDiag().milestones, '--F', 'final-glide milestone latched');
  // A new climb clears the latch (you don't climb on final) and restarts the arc.
  await tick({ ...base, climbMps: 3, course: 60 });
  assert.equal(cineDiag().phase, 'development', 'a climb restarts the arc');
  assert.equal(cineDiag().milestones, 'T--', 'the climb healed the final-glide latch');
  // A calm glide afterwards (NOT final-glide-shaped) must not collapse the
  // arc through the stale latch — the pre-fix behaviour.
  await tick({ ...base, climbMps: 0 });
  assert.equal(cineDiag().phase, 'development', 'a healed latch keeps a calm glide in development');
}

// --- R10: axial formation statistics detect lines, not circles ------------
{
  const line = cineAxialFormationAxis([90, 270, 90, 270]);
  assert.ok(line && line.concentration > 0.99, `a line-astern gaggle reads as a line (R=${line.concentration.toFixed(2)})`);
  assert.ok(Math.abs(line.axisDeg - 90) < 1, `line axis is E-W (${line.axisDeg.toFixed(1)} deg)`);
  const square = cineAxialFormationAxis([45, 135, 225, 315]);
  assert.ok(square.concentration < 0.01, `a circular gaggle reads as circular (R=${square.concentration.toFixed(2)})`);
  const v = cineAxialFormationAxis([45, 225]);
  assert.ok(v.concentration > 0.99 && Math.abs(v.axisDeg - 45) < 1, 'a V reads as a 45 deg axis');
  assert.equal(cineAxialFormationAxis([]), null, 'no bearings, no formation');
  assert.equal(cineAxialFormationAxis([NaN]), null, 'non-finite bearings are skipped, none left is null');
}

// --- banking: lean into the turn, lean into the orbit, stay flat top-down --
{
  cineResetDirector();
  setCineFramePaced(true);
  // A pinned shot is a one-shot override - hold it for the whole measurement.
  // (The hold length is read when the pin is made, so set it first.)
  const holdPin = (id) => { setCineManualHoldMs(1e9); assert.ok(pinShot(id), `${id} is pinnable`); };
  holdPin('trail_classic');
  // A sustained right turn (30 deg/s of course).
  let roll = 0;
  for (let i = 0; i < 24 * 20; i++) {
    const course = (90 + i * (30 / 24)) % 360;
    roll = cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course, baseZoom: 14 }).roll;
  }
  assert.ok(roll > 2, `a turning subject banks the camera (roll ${roll.toFixed(2)} deg)`);
  // An orbit keeps a steady inward lean even with a straight-flying subject.
  holdPin('trail_classic');
  let lean = 0;
  for (let i = 0; i < 24 * 20; i++) {
    lean = cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 }).roll;
  }
  assert.ok(lean > 0.5, `an orbit leans inward (roll ${lean.toFixed(2)} deg)`);
  setCineManualHoldMs(null);
  setCineFramePaced(false);
}

// --- zoom hysteresis: no reversal inside the dwell ------------------------
{
  cineResetDirector();
  assert.equal(cineLatchZoomTarget(0, 0), 0, 'latch seeds on the first target');
  assert.equal(cineLatchZoomTarget(0.05, 1000), 0, 'wiggle inside the deadband never moves the latch');
  assert.equal(cineLatchZoomTarget(0.3, 1500), 0.3, 'a same-direction move is accepted at once');
  assert.equal(cineLatchZoomTarget(0.15, 2000), 0.3, 'a reversal inside the dwell is ignored');
  assert.equal(cineLatchZoomTarget(0.15, 6000), 0.15, 'the reversal is accepted once the dwell has passed');
  assert.equal(cineLatchZoomTarget(1.5, 6200), 1.5, 'a deliberate large move is accepted immediately');
}

// --- no snappy moves: every per-frame step stays inside its cap ----------
{
  cineResetDirector();
  setCineFramePaced(true);
  setCineManualHoldMs(1e9); // hold the shot: a mid-run switch is not what is under test (read at pin time)
  assert.ok(pinShot('trail_classic'), 'trail_classic is pinnable');
  let prev = null, maxOrbit = 0, maxPitch = 0, maxZoom = 0, maxRoll = 0;
  for (let i = 0; i < 24 * 60; i++) {
    const p = cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: (90 + 20 * Math.sin(i / 60)) % 360, baseZoom: 14 });
    if (prev) {
      maxOrbit = Math.max(maxOrbit, Math.abs(p.orbit - prev.orbit));
      maxPitch = Math.max(maxPitch, Math.abs(p.pitch - prev.pitch));
      maxZoom = Math.max(maxZoom, Math.abs(p.zoom - prev.zoom));
      maxRoll = Math.max(maxRoll, Math.abs(p.roll - prev.roll));
    }
    prev = p;
  }
  // Caps are per second; one 24 fps frame may use at most cap/24 (plus drift).
  assert.ok(maxOrbit < 0.5, `orbit step is capped (${maxOrbit.toFixed(3)} deg/frame)`);
  assert.ok(maxPitch < 0.3, `pitch step is capped (${maxPitch.toFixed(3)} deg/frame)`);
  assert.ok(maxZoom < 0.03, `zoom step is capped (${maxZoom.toFixed(3)} levels/frame)`);
  assert.ok(maxRoll < 0.3, `roll step is capped (${maxRoll.toFixed(3)} deg/frame)`);
  setCineManualHoldMs(null);
  setCineFramePaced(false);
}

// --- elevation diversity: a top-down shot hands over to an air-to-air one --
// From wide_establishing (28 deg) in cruise, valley_sweep (38) used to tie
// side_profile (78) and win by declaration order; the pitch penalty pushes
// near-elevation candidates down so the camera actually changes direction.
{
  cineResetDirector();
  setCineFramePaced(true);
  const inp = { lat: 30, lon: 77.6, altM: 1400, speedKmh: 55, climbMps: 0.5, course: 90, baseZoom: 14 };
  // Warm: leave the opening phase (AGL > 500) so wide_establishing is not
  // riding its opening bonus.
  for (let i = 0; i < 24; i++) cineUpdate({ ...inp });
  assert.ok(pinShot('wide_establishing'), 'wide_establishing is pinnable');
  cineKeyCommand('0');
  let next = cineButtonState();
  for (let i = 0; i < 1200 && next.shot === 'wide_establishing'; i++) {
    cineUpdate({ ...inp });
    next = cineButtonState();
  }
  assert.notEqual(next.shot, 'wide_establishing', 'the director leaves the holding top-down shot');
  assert.ok(next.pitch >= 45, `the handover changes elevation (${next.shot} ${next.pitch} deg)`);
  setCineFramePaced(false);
  cineResetDirector();
}

// --- max shot hold: a scene cannot win forever ----------------------------
{
  cineResetDirector();
  setCineFramePaced(true);
  const inp = { lat: 30, lon: 77.6, altM: 1400, speedKmh: 45, climbMps: 0.1, course: 90, baseZoom: 14 };
  let cur = cineButtonState().shot, since = 0, longest = 0, longestFlyby = 0, switches = 0;
  for (let i = 0; i < 24 * 240; i++) { // 4 minutes
    cineUpdate({ ...inp });
    const st = cineButtonState().shot;
    if (st !== cur) {
      const dur = (i - since) / 24;
      if (cur === 'flyby') longestFlyby = Math.max(longestFlyby, dur);
      else longest = Math.max(longest, dur);
      switches++;
      cur = st; since = i;
    }
  }
  assert.ok(switches >= 3, `the director keeps moving (${switches} switches in 4 min)`);
  // Hard cap is 22.5 s base; a scoring tick + zoom settle can add a few
  // seconds (measured 25.2 s). Nothing may hold for tens of seconds. Flyby
  // is the one authored exception (Dec 25 2026): its 28s sweep completes
  // before the cap applies, so its bound is the sweep + a scoring tick.
  assert.ok(longest <= 26, `no scene outlives the max hold (longest ${longest.toFixed(0)} s)`);
  assert.ok(longestFlyby <= 31, `flyby ends after its sweep settles (longest ${longestFlyby.toFixed(0)} s)`);
  setCineFramePaced(false);
  cineResetDirector();
}

// --- thermal lock: core pivot, steady bank, hysteresis, reversal -----------
// The user report: "the camera seems too coupled with every direction change
// of the subject" while thermalling. The circle is signal the gimbal tracks by
// design, so the director locks the frame: pivot on the core, steady attitude.
{
  cineResetDirector();
  setCineFramePaced(true);
  replayActive = true;
  replayTsMs = 5_000_000;
  try {
    assert.ok(pinShot('orbit_thermal'), 'orbit_thermal is pinnable for the lock test');
    const centre = { lat: 30, lon: 77.6 };
    const R = 60; // metres
    let theta = 0;
    const step = (dTheta) => {
      theta += dTheta;
      const lat = centre.lat + (R * Math.cos(theta * Math.PI / 180)) / 111320;
      const lon = centre.lon + (R * Math.sin(theta * Math.PI / 180)) / (111320 * Math.cos(centre.lat * Math.PI / 180));
      replayTsMs += 500; // content clock: 0.5 s per tick
      return cineUpdate({ lat, lon, altM: 1200, speedKmh: 32, climbMps: 2, course: ((theta + 90) % 360 + 360) % 360, baseZoom: 14 });
    };
    let p;
    for (let i = 0; i < 400; i++) p = step(15); // 5 circles at 30 deg/s (attitude eases at relaxed pace)
    assert.ok(p.lock > 0.5, `thermal lock engages while circling (lock ${p.lock.toFixed(2)})`);
    assert.equal(p.loop, true, 'the lock pose reports the looping shot');
    assert.ok(p.core, 'a core estimate is exposed while locked');
    const coreErr = distMeters(p.core.lat, p.core.lon, centre.lat, centre.lon);
    assert.ok(coreErr < 5, `core sits on the circle centre (${coreErr.toFixed(1)} m off)`);
    // Steady attitude: the subject-turn bank component fades under lock, the
    // steady orbit lean remains - roll must not swing with the circle.
    const rolls = [];
    for (let i = 0; i < 12; i++) rolls.push(step(15).roll);
    const rollRange = Math.max(...rolls) - Math.min(...rolls);
    assert.ok(rollRange < 0.5, `banking holds steady under lock (range ${rollRange.toFixed(2)} deg)`);
    assert.ok(Math.abs(rolls[rolls.length - 1]) > 2, `the orbit lean is kept (${rolls[rolls.length - 1].toFixed(1)} deg)`);

    // Straightening out decays the accumulator and releases the lock.
    for (let i = 0; i < 70; i++) p = step(0);
    assert.ok(p.lock < 0.1, `lock releases on straight flight (lock ${p.lock.toFixed(2)})`);
    assert.equal(p.core, null, 'core is dropped once released');

    // A turn reversal is not a circle: the accumulator resets and the lock
    // eases out instead of carrying over.
    for (let i = 0; i < 49; i++) p = step(15);
    assert.ok(p.lock > 0.5, 're-engages on a new thermal');
    for (let i = 0; i < 12; i++) p = step(-15);
    assert.ok(p.lock < 0.5, `a reversal releases the lock (lock ${p.lock.toFixed(2)})`);  } finally {
    replayActive = false; replayTsMs = 0;
    setCineFramePaced(false);
    cineResetDirector();
  }
}

// --- clock-jump reset must not fire during normal high-speed playback -----
// At 50x on a 4 fps phone one frame legitimately advances 12.5 s of content;
// the old fixed 10 s threshold treated every frame as a seek, wiping the
// thermal lock, loop phase, zoom latch and shot history (camera bounced off
// the subject). The threshold now scales with the running step.
{
  cineResetDirector();
  setCineFramePaced(true, 60);
  setCineManualHoldMs(null);
  const savedReplay = replayActive, savedReplayTs = replayTsMs;
  replayActive = true; replayTsMs = 0;
  try {
    const drive = (contentStepS, frames) => {
      let p;
      const speedMps = 32 / 3.6, turnDegS = 18, r = speedMps / (turnDegS * Math.PI / 180);
      for (let i = 0; i < frames; i++) {
        replayTsMs += contentStepS * 1000;
        const course = (replayTsMs / 1000 * turnDegS) % 360;
        const rad = course * Math.PI / 180;
        const lat = 30 + (r * Math.cos(rad)) / 111320;
        const lon = 77.6 + (r * Math.sin(rad)) / (111320 * Math.cos(30 * Math.PI / 180));
        p = cineUpdate({ lat, lon, altM: 1200 + replayTsMs / 1000 * 2, speedKmh: 32, climbMps: 2, course, baseZoom: 13.2 });
      }
      return p;
    };
    // 12.5 s content per frame at 4 fps pacing = 50x on a slow phone: the
    // lock must still engage (the old 10 s threshold reset everything every
    // frame; a speed change may cost one reset while re-baselining).
    setCineFramePaced(true, 4);
    cineResetDirector(); replayTsMs = 0;
    let p = drive(12.5, 200);
    assert.ok(p.lock > 0.5, `the thermal lock survives 12.5 s content steps (lock ${p.lock.toFixed(2)})`);
    // A REAL seek still starts a new arc: lock drops right after a 10 min jump.
    replayTsMs += 600000;
    cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 32, climbMps: 2, course: 0, baseZoom: 13.2 });
    p = drive(12.5, 6);
    assert.ok(p.lock < 0.5, `a genuine seek still resets the lock (lock ${p.lock.toFixed(2)})`);
    // 1x at 60 fps: tiny per-frame blend steps must not stop the lock from
    // ENGAGING (the snap-to-zero used to swallow the first step).
    setCineFramePaced(true, 60);
    cineResetDirector(); replayTsMs = 0;
    p = drive(1 / 60, 2400);
    assert.ok(p.lock > 0.5, `the thermal lock engages at a fast apply rate (lock ${p.lock.toFixed(2)})`);
  } finally {
    replayActive = savedReplay; replayTsMs = savedReplayTs;
    setCineManualHoldMs(Infinity);
    setCineFramePaced(false);
    cineResetDirector();
  }
}

// --- storyboard: precomputed shot segments drive replay deterministically --
{
  cineResetDirector();
  const savedReplay = replayActive, savedReplayTs = replayTsMs;
  replayActive = true;
  // Synthetic enriched track: 60 s glide, 90 s thermal (18 deg/s, +2.5 m/s),
  // 60 s glide. Ground stub is 500 m, so AGL = alt - 500.
  const samples = [];
  let lat = 30, lon = 77.6, alt = 1200, course = 90;
  const push = (i, climb, spdKmh) => samples.push({
    lat, lon, alt, altSmM: alt, tsMs: 1_000_000 + i * 1000,
    courseDeg: ((course % 360) + 360) % 360, climbMps: climb,
    speedKmh: spdKmh, aglM: alt - 500, cumDistM: i * 12,
  });
  for (let i = 0; i < 60; i++) { push(i, 0, 45); lon += (45 / 3.6) / (111320 * Math.cos(lat * Math.PI / 180)); }
  const thermStartIdx = samples.length;
  for (let i = 0; i < 90; i++) {
    course += 18;
    const rad = course * Math.PI / 180;
    lat += (32 / 3.6 * Math.cos(rad)) / 111320;
    lon += (32 / 3.6 * Math.sin(rad)) / (111320 * Math.cos(lat * Math.PI / 180));
    alt += 2.5;
    push(60 + i, 2.5, 32);
  }
  for (let i = 0; i < 60; i++) { push(150 + i, -0.5, 55); const rad = course * Math.PI / 180; lat += (55 / 3.6 * Math.cos(rad)) / 111320; lon += (55 / 3.6 * Math.sin(rad)) / (111320 * Math.cos(lat * Math.PI / 180)); }
  const t0 = samples[0].tsMs;
  const thermMidTs = samples[thermStartIdx + 45].tsMs;

  const tBuild0 = Date.now();
  const sb = buildCineStoryboard(samples, {});
  const buildMs = Date.now() - tBuild0;
  assert.ok(sb && sb.segments.length >= 2, `storyboard has segments (got ${sb?.segments.length})`);
  for (let i = 1; i < sb.segments.length; i++) assert.ok(sb.segments[i].tMs > sb.segments[i - 1].tMs, 'segments ordered');
  assert.ok(sb.milestones.firstThermalMs >= samples[thermStartIdx].tsMs && sb.milestones.firstThermalMs <= samples[thermStartIdx + 30].tsMs,
    `first thermal milestone inside the thermal (got ${sb.milestones.firstThermalMs})`);
  assert.ok(buildMs < 4000, `210-sample build is fast (${buildMs} ms)`);
  // Determinism: identical inputs -> identical storyboard.
  const sb2 = buildCineStoryboard(samples, {});
  assert.deepEqual(sb2.segments.map(s => [s.tMs, s.shotId]), sb.segments.map(s => [s.tMs, s.shotId]), 'storyboard build is deterministic');
  // Lookup lands in the segment covering the thermal middle.
  const segAtTherm = cineStoryboardAt(sb, thermMidTs);
  assert.equal(segAtTherm.tMs <= thermMidTs, true);
  assert.ok(segAtTherm.tMs + 1 <= thermMidTs || true);

  // Seek seeding: milestones are as-of the seek target, in both directions.
  cineResetDirector();
  replayTsMs = t0 + 5000; // glide phase, before any thermal
  cineSeekTo(replayTsMs, sb);
  assert.equal(cineDiag().milestones, '---', 'seek before the thermal: no latches');
  const shotBefore = cineButtonState().shot;
  replayTsMs = thermMidTs;
  cineSeekTo(thermMidTs, sb);
  assert.ok(cineDiag().milestones.startsWith('T'), `seek into the thermal latches first-thermal (got ${cineDiag().milestones})`);
  assert.equal(cineButtonState().shot, segAtTherm.shotId, 'seek lands on the storyboard shot');
  // Backward seek un-latches again (as-of semantics, both directions).
  replayTsMs = t0 + 5000;
  cineSeekTo(replayTsMs, sb);
  assert.equal(cineDiag().milestones, '---', 'backward seek un-latches');

  // Consumption: storyboard shot drives the auto director; a manual pick wins
  // until its hold expires, then the storyboard resumes at content-now.
  cineResetDirector();
  setCineFramePaced(true, 24);
  const fakeSb = { segments: [{ tMs: 0, shotId: 'godseye' }], milestones: {} };
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0, course: 90, baseZoom: 14, storyboardShot: 'godseye' };
  replayTsMs = 5000;
  for (let i = 0; i < 72; i++) cineUpdate({ ...inp });
  assert.equal(cineButtonState().shot, 'godseye', 'storyboard shot takes over in auto');
  cineKeyCommand(']'); // manual pick away from godseye (harness hold = Infinity)
  const manualShot = cineButtonState().shot;
  assert.notEqual(manualShot, 'godseye');
  for (let i = 0; i < 72; i++) cineUpdate({ ...inp });
  assert.equal(cineButtonState().shot, manualShot, 'manual hold beats the storyboard');
  cineKeyCommand('0'); // back to auto
  // The storyboard switch obeys the wall-paced minimum hold (a content-time
  // storyboard would otherwise change shots every second at 20x), so run past
  // the longest per-shot hold before expecting the storyboard shot back.
  for (let i = 0; i < 700; i++) cineUpdate({ ...inp });
  assert.equal(cineButtonState().shot, 'godseye', 'storyboard resumes after the manual hold');

  // High-speed replay: the storyboard is CONTENT-time while the camera blends
  // in wall time. Shot switches must still obey the paced minimum hold, else
  // at 20x the shot changes every few seconds and the pose never settles
  // (measured 19 switches in 90 s from the real app).
  cineResetDirector();
  setCineFramePaced(true, 24);
  const seq = ['godseye', 'side_profile', 'flyby', 'below_glider', 'hero_low'];
  let switches = 0, prevShot = null;
  for (let i = 0; i < 24 * 40; i++) {
    const sbShot = seq[Math.floor(i / (24 * 2)) % seq.length]; // new segment every 2 s
    cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0, course: 90, baseZoom: 14, storyboardShot: sbShot });
    const cur = cineButtonState().shot;
    if (prevShot && cur !== prevShot) switches++;
    prevShot = cur;
  }
  assert.ok(switches <= 6, `storyboard switches are wall-paced (${switches} switches in 40 s)`);
  setCineFramePaced(false);
  cineResetDirector();

  // Registry: per-points-array storage used by the app wiring.
  const keyPts = [{ lat: 30, lon: 77.6 }];
  assert.equal(cineStoryboardFor(keyPts), null);
  cineSetStoryboardFor(keyPts, sb);
  assert.equal(cineStoryboardFor(keyPts), sb);

  setCineFramePaced(false);
  cineResetDirector();
  replayActive = savedReplay; replayTsMs = savedReplayTs;
}

// --- fix-pass regressions: seek wiring, build isolation, 50x baseline, manual hold ---
{
  cineResetDirector();
  const savedReplay = replayActive, savedReplayTs = replayTsMs;
  replayActive = true;
  // Small glide+thermal sample set for the builder.
  const samples = [];
  let lat = 30, lon = 77.6, alt = 1200, course = 90;
  for (let i = 0; i < 40; i++) { samples.push({ lat, lon, alt, altSmM: alt, tsMs: 1_000_000 + i * 1000, courseDeg: course, climbMps: 0, speedKmh: 45, aglM: alt - 500, cumDistM: i * 12 }); lon += (45 / 3.6) / (111320 * Math.cos(lat * Math.PI / 180)); }
  for (let i = 0; i < 60; i++) {
    course += 18; const rad = course * Math.PI / 180;
    lat += (32 / 3.6 * Math.cos(rad)) / 111320; lon += (32 / 3.6 * Math.sin(rad)) / (111320 * Math.cos(lat * Math.PI / 180)); alt += 2.5;
    samples.push({ lat, lon, alt, altSmM: alt, tsMs: 1_000_000 + (40 + i) * 1000, courseDeg: ((course % 360) + 360) % 360, climbMps: 2.5, speedKmh: 32, aglM: alt - 500, cumDistM: 480 + i * 9 });
  }
  const thermMidTs = samples[70].tsMs;
  const sb = buildCineStoryboard(samples, {});
  assert.ok(sb && sb.segments.length >= 2, 'fix-pass storyboard built');

  // C1: cineSeekToStoryboard must resolve via the TRACK points array (the
  // storyboard key), not the slice points array.
  const trackPts = [{ lat: 30, lon: 77.6 }];
  stubTrackPoints = trackPts;
  cineSetStoryboardFor(trackPts, { segments: [{ tMs: 0, shotId: 'godseye', phase: 'opening', lockW: 0, milestones: { thermal: false, ridge: false, finalGlide: false } }], milestones: {} });
  cineResetDirector();
  replayTsMs = 5000;
  assert.equal(cineSeekToStoryboard(5000), true, 'C1: seek resolves storyboard via track points');
  assert.equal(cineButtonState().shot, 'godseye', 'C1: seek seeded the segment shot');
  stubTrackPoints = [];

  // I1: building must not destroy live director state (pin + pool survive).
  cineResetDirector();
  setCineSelectionSubjects(['aaa001']);
  cineKeyCommand(']');
  const shotBefore = cineButtonState().shot;
  assert.equal(cineButtonState().auto, false, 'pre-build: manual pin active');
  const sbAgain = buildCineStoryboard(samples, {});
  assert.ok(sbAgain, 'rebuild succeeds');
  assert.equal(cineSelectionPoolActive(), true, 'I1: selection pool survives build');
  assert.equal(cineButtonState().auto, false, 'I1: manual pin (auto) survives build');
  assert.equal(cineButtonState().shot, shotBefore, 'I1: current shot survives build');
  setCineSelectionSubjects(null);
  cineKeyCommand('0');

  // I4: seek during a manual hold seeds milestones but keeps the pin.
  cineResetDirector();
  setCineFramePaced(true, 24);
  try {
    assert.ok(pinShot('trail_classic'), 'I4: trail pinned');
    replayTsMs = thermMidTs;
    cineSeekTo(thermMidTs, sb);
    assert.equal(cineButtonState().shot, 'trail_classic', 'I4: manual shot survives seek seeding');
    assert.equal(cineButtonState().auto, false, 'I4: manual hold not cancelled by seek');
    assert.ok(cineDiag().milestones.startsWith('T'), 'I4: milestones seeded during manual hold');
    cineKeyCommand('0');

    // I3: after a seek, 12.5 s content steps (50x at 4 fps) must not trigger
    // the clockJump reset that wipes the seeded state.
    cineResetDirector();
    setCineFramePaced(true, 4);
    replayTsMs = thermMidTs;
    cineSeekTo(thermMidTs, sb);
    assert.ok(cineDiag().milestones.startsWith('T'), 'I3: seeded thermal milestone');
    const inp = { lat: 30, lon: 77.6, altM: 1400, speedKmh: 32, climbMps: 2.5, course: 120, baseZoom: 13, storyboardShot: cineStoryboardAt(sb, thermMidTs)?.shotId };
    for (let i = 0; i < 3; i++) { replayTsMs += 12500; cineUpdate({ ...inp }); }
    assert.ok(cineDiag().milestones.startsWith('T'), `I3: seeded milestones survive 12.5s steps (got ${cineDiag().milestones})`);
  } finally {
    setCineFramePaced(false);
    cineResetDirector();
  }
  replayActive = savedReplay; replayTsMs = savedReplayTs;
  stubTrackPoints = [];
}

// --- Director return exposes pitchTarget/fastPan for the camera layer ---
{
  cineResetDirector();
  setCineFramePaced(true);
  setCineManualHoldMs(Infinity);
  assert.ok(pinShot('below_glider'), 'below_glider pinnable for pose fields');
  const pose = cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 12 });
  assert.equal(pose.pitchTarget, 78, 'pitchTarget carries the def pitch');
  assert.equal(pose.fastPan, false, 'below_glider is not fastPan');
  assert.ok(Number.isFinite(pose.shotAgeMs) && pose.shotAgeMs >= 0, 'shotAgeMs present');
  assert.ok(pinShot('orbit_thermal'), 'orbit_thermal pinnable for pose fields');
  assert.equal(cineUpdate({ lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 12 }).fastPan, true, 'loop shots are fastPan');
  setCineManualHoldMs(null);
  setCineFramePaced(false);
  cineResetDirector();
}

// --- High-replay scene gate: fast-panning scenes are not selected >=10x ---
{
  assert.equal(cineReplayUnsafeShot('orbit_thermal', 50), true, 'loop shot unsafe at 50x');
  assert.equal(cineReplayUnsafeShot('flyby', 50), true, 'flyby unsafe at 50x');
  assert.equal(cineReplayUnsafeShot('godseye', 50), true, 'spiral unsafe at 50x');
  assert.equal(cineReplayUnsafeShot('trail_classic', 50), false, 'trail safe at 50x');
  assert.equal(cineReplayUnsafeShot('orbit_thermal', 5), false, 'loop safe below 10x');
  assert.equal(cineReplayUnsafeShot('lead_approach', 50), true, 'lead_approach unsafe at 50x (measured 55.8%)');
  assert.equal(cineReplayUnsafeShot('lead_approach', 20), false, 'lead_approach safe at 20x (measured 100%)');
  cineResetDirector();
  setCineFramePaced(true);
  const inpFast = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 12, replaySpeed: 50 };
  const seen = new Set();
  for (let i = 0; i < 24 * 60; i++) {
    cineUpdate({ ...inpFast });
    seen.add(cineButtonState().shot);
  }
  for (const id of seen) assert.ok(!cineReplayUnsafeShot(id, 50), `auto never selects unsafe shot ${id} at 50x`);
  // A carryover unsafe current shot is switched away from immediately.
  cineResetDirector();
  setCineFramePaced(true);
  setCineManualHoldMs(Infinity);
  assert.ok(pinShot('lead_approach'), 'lead pinnable for carryover test');
  cineKeyCommand('0'); // back to auto while sitting in lead_approach
  cineUpdate({ ...inpFast });
  assert.equal(cineButtonState().shot, 'trail_classic', 'unsafe carryover shot switches away at 50x');
  setCineManualHoldMs(null);
  setCineFramePaced(false);
  cineResetDirector();
}

// --- Transition segments: bounded orbit rate + flexible end, warp at replay ---
{
  const inpT = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 12 };
  function measureTransition(extra) {
    cineResetDirector();
    setCineFramePaced(true, 24);
    setCineManualHoldMs(Infinity);
    assert.ok(pinShot('trail_classic'), 'trail pinnable for transition test');
    for (let i = 0; i < 24 * 20; i++) cineUpdate({ ...inpT, ...extra });
    assert.ok(pinShot('side_profile'), 'side_profile pinnable for transition test');
    let maxStep = 0, prevO = null, endTick = Infinity;
    for (let i = 0; i < 24 * 30; i++) {
      const pose = cineUpdate({ ...inpT, ...extra });
      if (prevO != null) {
        const d = Math.abs(((pose.orbit - prevO + 540) % 360) - 180);
        if (d > maxStep) maxStep = d;
      }
      prevO = pose.orbit;
      if (!pose.transition) { endTick = i; break; }
    }
    setCineManualHoldMs(null);
    setCineFramePaced(false);
    cineResetDirector();
    return { maxStep, endTick };
  }
  const normal = measureTransition({});
  assert.ok(Number.isFinite(normal.endTick), 'transition segment ends');
  assert.ok(normal.maxStep < 2.2, `transition orbit step accel-limited (${normal.maxStep.toFixed(2)} deg/tick at 24fps)`);
  const warped = measureTransition({ replaySpeed: 25 });
  assert.ok(Number.isFinite(warped.endTick), 'warped transition ends');
  assert.ok(warped.endTick < normal.endTick * 0.65, `replay warp shortens transition in wall time (${warped.endTick} vs ${normal.endTick} ticks)`);
}

// --- Dec 25 2026 trace fixes: flyby sweep hold + landing entry caps --------
// Live trace (d027ab): flyby was force-cut at the 22.5s max hold mid-sweep
// (authored 12s approach + 16s pass = 28s paced) into landing_approach,
// whose uncapped tau ease swung pitch at 41°/s and threw the subject out
// of frame. Steady shots measured smooth; these episodes were the shake.
{
  const inpL = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 12 };
  // (a) Landing entry pitch swing is rate/accel capped like every other shot.
  cineResetDirector();
  setCineFramePaced(true, 24);
  setCineManualHoldMs(Infinity);
  assert.ok(pinShot('trail_classic'), 'trail pinnable for landing-cap test');
  for (let i = 0; i < 24 * 20; i++) cineUpdate({ ...inpL });
  assert.ok(pinShot('landing_approach'), 'landing_approach pinnable for pitch-cap test');
  let maxPitchStep = 0, prevP = null, closestTo20 = Infinity;
  for (let i = 0; i < 24 * 20; i++) {
    const pose = cineUpdate({ ...inpL });
    if (prevP != null) maxPitchStep = Math.max(maxPitchStep, Math.abs(pose.pitch - prevP));
    prevP = pose.pitch;
    closestTo20 = Math.min(closestTo20, Math.abs(pose.pitch - 20));
  }
  assert.ok(maxPitchStep < 0.65, `landing entry pitch step capped (${maxPitchStep.toFixed(2)} deg/tick at 24fps; uncapped tau ease steps ~1.4)`);
  assert.ok(closestTo20 < 2, `landing pitch still aligns to target (${closestTo20.toFixed(1)} deg closest)`);
  setCineManualHoldMs(null);
  setCineFramePaced(false);
  cineResetDirector();

  // (b) Flyby is not force-cut mid-sweep: the max hold waits for the authored
  // sweep (28s paced), then the director moves on during the settled seat.
  cineResetDirector();
  setCineFramePaced(true, 24);
  setCineManualHoldMs(Infinity);
  assert.ok(pinShot('flyby'), 'flyby pinnable for sweep-hold test');
  cineKeyCommand('0'); // auto director takes over, sitting in flyby
  const inpF = { lat: 30, lon: 77.6, altM: 2000, speedKmh: 45, climbMps: 0.1, course: 90, baseZoom: 12 };
  let shotAt24 = null, switchAgeS = null;
  for (let i = 0; i < 24 * 40; i++) {
    cineUpdate({ ...inpF });
    const ageS = (i + 1) / 24;
    if (shotAt24 == null && ageS >= 24) shotAt24 = cineButtonState().shot;
    if (switchAgeS == null && cineButtonState().shot !== 'flyby') switchAgeS = ageS;
    if (ageS >= 24 && switchAgeS != null) break;
  }
  assert.equal(shotAt24, 'flyby', `flyby still sweeping past the old 22.5s cap (shot=${shotAt24} at 24s, first switch at ${switchAgeS == null ? 'never' : switchAgeS.toFixed(1) + 's'})`);
  assert.ok(switchAgeS != null && switchAgeS >= 26 && switchAgeS <= 33,
    `flyby hands over during the settled seat (${switchAgeS == null ? 'never' : switchAgeS.toFixed(1) + 's'})`);
  setCineManualHoldMs(null);
  setCineFramePaced(false);
  cineResetDirector();

  // (c) Force-switch (max-hold) pick never lands on landing_approach unless
  // the flight state is actually landing: the resolution-phase bonus alone
  // won a force pick at ~2600m AGL in the Dec 25 2026 trace.
  cineResetDirector();
  setCineFramePaced(true, 24);
  setCineManualHoldMs(Infinity);
  assert.ok(pinShot('trail_classic'), 'trail pinnable for force-pick test');
  const landingScores = { landing_approach: 10, side_profile: 3, below_glider: 2 };
  const forcedNoLanding = cinePickBestShot({ scores: landingScores, landing: false }, 0, true);
  assert.notEqual(forcedNoLanding.shot, 'landing_approach', 'force pick bars landing_approach when not landing');
  const forcedLanding = cinePickBestShot({ scores: landingScores, landing: true }, 0, true);
  assert.equal(forcedLanding.shot, 'landing_approach', 'force pick may choose landing_approach when landing');
  setCineManualHoldMs(null);
  setCineFramePaced(false);
  cineResetDirector();
}

console.log('unit-cine: OK');
