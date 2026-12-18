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
  initCinematic, cineTourSubject, cineUpdate, cineKeyCommand, cineResetDirector, cineButtonState, cineTargetZoomFor, cineFormationActive, cineDiag, setCineFramePaced
} = await import('file://' + resolve(repo, 'cine.js'));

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
  let prev = null, acc = 0, ticks = 0, minPerSec = Infinity;
  for (let i = 0; i < 1200; i++) {
    const p = cineUpdate({ ...inp });
    if (prev) acc += Math.abs(p.orbit - prev.orbit) + Math.abs(p.zoom - prev.zoom);
    prev = { orbit: p.orbit, zoom: p.zoom };
    if (++ticks % 24 === 0) { minPerSec = Math.min(minPerSec, acc); acc = 0; } // ~1 s windows
  }
  assert.ok(minPerSec > 0.01, `held shot keeps moving (min move per second ${minPerSec.toFixed(3)})`);
  setCineFramePaced(false);
}

// --- zoom policy -----------------------------------------------------------
assert.equal(cineTargetZoomFor(14, -2.2, null), 11.8, 'wide dolly is base-relative');
assert.equal(cineTargetZoomFor(11, -2.2, null), 8.8, 'wide dolly may leave z10 (artistic liberty)');
assert.equal(cineTargetZoomFor(8, -2.2, null), 7, 'absolute wide floor');
assert.equal(cineTargetZoomFor(14, -8, null), 7, 'normal dolly floor');
assert.equal(cineTargetZoomFor(14, -8, 9.5), 6, 'whole-task fit may go wider than the dolly floor');
assert.equal(cineTargetZoomFor(NaN, 0, null), null, 'no base zoom, no target');

console.log('unit-cine: OK');
