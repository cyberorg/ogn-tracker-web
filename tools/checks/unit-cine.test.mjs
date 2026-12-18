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
let replayActive = false;
let replayTsMs = 0;
let landedAddr = '';
let terrainBoost = 0;
let terrainUnavailable = false;
let recordLandedAddr = '';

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
  initCinematic, cineTourSubject, cineUpdate, cineKeyCommand, cineResetDirector, cineButtonState, cineTargetZoomFor, cineFormationActive, cineDiag, setCineFramePaced,
  cineSunPosition, cineLightBucket
} = await import('file://' + resolve(repo, 'cine.js'));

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
const CINE_STATIC = new Set(['godseye', 'touchdown']);

initCinematic({
  getMap3d: () => ({ getZoom: () => 14, getVerticalFieldOfView: () => 36.87 }),
  getReplayActive: () => replayActive,
  getReplayTsMs: () => replayTsMs,
  getReplayPoints: () => replayPoints,
  getAircraft: () => aircraft,
  findAircraftByAddress: a => aircraft.find(x => x.address === a) || null,
  canonicalAddress: a => a,
  getSelectedTracks: () => selectedTracks,
  getAutoSelectedTracks: () => autoSelectedTracks,
  competitionTopAddresses: n => aircraft.map(a => a.address).slice(0, n),
  competitionPilotLanded: a => a === recordLandedAddr,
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
  inferActivityFor: () => ''
});

// --- tour rotation ---------------------------------------------------------
let t = 0;
const kinds = [];
let prev = null, prevKind = null, maxStepM = 0;
let maxTravel = 0, tailTravel = 1;
for (let i = 0; i < 5 * 60 * 16; i++) { // 16 minutes at 5 Hz
  t += 200;
  advanceFleet(200);
  const s = cineTourSubject(t);
  assert.ok(s, `tour resolves a subject at ${t / 1000}s`);
  assert.ok(Number.isFinite(s.lat) && Number.isFinite(s.lon), 'finite position');
  if (prev) maxStepM = Math.max(maxStepM, distMeters(prev.lat, prev.lon, s.lat, s.lon));
  const tw = Number(s.travelWeight) || 0;
  maxTravel = Math.max(maxTravel, tw);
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

// --- shot commands ---------------------------------------------------------
const before = cineButtonState().shot;
assert.equal(cineKeyCommand(']'), true);
assert.notEqual(cineButtonState().shot, before, '] cycles the shot');
assert.equal(cineButtonState().auto, false, 'manual pin turns auto off');
assert.equal(cineKeyCommand('0'), true);
assert.equal(cineButtonState().auto, true, '0 returns to auto');
assert.equal(cineKeyCommand('x'), false, 'unrelated keys are not consumed');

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
  const parked = { address: 'ddd001', lat: 31.0, lon: 78.0, altitude: 1300, course: 0, speed: 60, climb: 0 };
  aircraft.unshift(parked); // ranked first and looks fast, but never moves
  let firstMs = null, lastMs = null;
  for (let i = 0; i < 90; i++) {
    t += 1000;
    const s = cineTourSubject(t);
    if (s && s.addr === 'ddd001') { if (firstMs == null) firstMs = t; lastMs = t; }
  }
  assert.ok(firstMs != null, 'stagnant subject is framed first');
  assert.ok(lastMs - firstMs <= 20000, `stagnant subject is dropped (held ${(lastMs - firstMs) / 1000}s)`);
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
  for (let i = 0; i < 700 && !changed; i++) {
    cineUpdate({ ...inp, course: 0 });
    if (cineButtonState().shot !== weak) changed = true;
  }
  assert.ok(changed, 'director switches after the DEM grace period');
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

// --- the camera never comes to rest (continuous motion layer) --------------
{
  cineResetDirector();
  setCineFramePaced(true);
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 40, climbMps: 0, course: 90, baseZoom: 14 };
  let prev = null, acc = 0, ticks = 0, minPerSec = Infinity, staticTick = false;
  for (let i = 0; i < 1200; i++) {
    const p = cineUpdate({ ...inp });
    if (CINE_STATIC.has(cineButtonState().shot)) staticTick = true;
    if (prev) acc += Math.abs(p.orbit - prev.orbit) + Math.abs(p.zoom - prev.zoom);
    prev = { orbit: p.orbit, zoom: p.zoom };
    // Static shots are deliberately still, so only moving shots are required
    // to keep the camera alive in every ~1 s window.
    if (++ticks % 24 === 0) { if (!staticTick) minPerSec = Math.min(minPerSec, acc); acc = 0; staticTick = false; }
  }
  assert.ok(minPerSec > 0.01, `held shot keeps moving (min move per second ${minPerSec.toFixed(3)})`);
  setCineFramePaced(false);
}

// --- H1 regression: whip pan swings once and settles (no runaway orbit) ----
{
  cineResetDirector();
  setCineFramePaced(true);
  assert.ok(pinShot('whip_pan'), 'whip_pan is pinnable');
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 14 };
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < 240; i++) { // 10 s at 24 fps
    const p = cineUpdate({ ...inp });
    if (i >= 120) { min = Math.min(min, p.orbit); max = Math.max(max, p.orbit); }
  }
  assert.ok(max - min < 12, `whip pan settles after its 70 deg swing (range ${(max - min).toFixed(1)} deg)`);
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

// --- stillness is deliberate: static shots do not drift --------------------
{
  cineResetDirector();
  setCineFramePaced(true);
  assert.ok(pinShot('godseye'), 'godseye is pinnable');
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 14 };
  let last = null, moved = 0;
  for (let i = 0; i < 1200; i++) {
    const p = cineUpdate({ ...inp });
    if (i > 1080 && last) moved += Math.abs(p.orbit - last.orbit) + Math.abs(p.zoom - last.zoom);
    last = { orbit: p.orbit, zoom: p.zoom };
  }
  assert.equal(moved, 0, 'static shot holds a perfectly still frame (no drift sway)');
  setCineFramePaced(false);
}

// --- auto zoom stays on the action; establishing shots are pulled in too ---
{
  cineResetDirector();
  setCineFramePaced(true);
  const inp = { lat: 30, lon: 77.6, altM: 1200, speedKmh: 45, climbMps: 0.5, course: 90, baseZoom: 8 };
  // A normal shot from a z8 framing is lifted to the action floor at once.
  assert.ok(pinShot('gaggle_wide'), 'gaggle_wide is pinnable');
  for (let i = 0; i < 24 * 4; i++) cineUpdate({ ...inp });
  const earlyAbs = 8 + cineUpdate({ ...inp }).zoom;
  assert.ok(earlyAbs > 12, `normal shots never sit wide (z${earlyAbs.toFixed(1)})`);
  // An establishing shot may open wide, but only for 10 s: then it is pulled in.
  assert.ok(pinShot('wide_establishing'), 'wide_establishing is pinnable');
  for (let i = 0; i < 24 * 4; i++) cineUpdate({ ...inp });
  const openAbs = 8 + cineUpdate({ ...inp }).zoom;
  assert.ok(openAbs < 9, `establishing framing is allowed briefly (z${openAbs.toFixed(1)})`);
  for (let i = 0; i < 24 * 12; i++) cineUpdate({ ...inp });
  const pulledAbs = 8 + cineUpdate({ ...inp }).zoom;
  assert.ok(pulledAbs > 13.5, `establishing framing is pulled in after 10 s (z${pulledAbs.toFixed(1)})`);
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

// --- R2 regression: a stopped aircraft can still score a touchdown --------
{
  cineResetDirector();
  setCineFramePaced(true);
  cineKeyCommand('5'); cineKeyCommand('0');
  // 5 m AGL, 0 km/h: the `|| 30` coercion made speed 30 and blocked touchdown.
  cineUpdate({ lat: 30, lon: 77.6, altM: 505, speedKmh: 0, climbMps: 0.1, course: 0, baseZoom: 14 });
  assert.equal(cineButtonState().family, 'landing', 'zero speed is not coerced to 30 km/h');
  setCineFramePaced(false);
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
  assert.ok(pinShot('touchdown'), 'touchdown is pinnable');
  const before1 = cineUpdate({ ...inp });
  const before2 = cineUpdate({ ...inp });
  const preStep = Math.abs(before2.orbit - before1.orbit);
  cineResetDirector();
  const after = cineUpdate({ ...inp });
  const postStep = Math.abs(after.orbit - before2.orbit);
  // The first tick after reset must use a normal frame delta, not the 400 ms
  // clamp from a stale wall anchor: its step stays in the range of the frame
  // steps just before it (the old code jumped ~8x further).
  assert.ok(postStep < Math.max(1.5 * preStep, 1),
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

console.log('unit-cine: OK');
