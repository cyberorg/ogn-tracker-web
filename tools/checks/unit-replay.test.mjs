#!/usr/bin/env node
// F4 unit tests for the node-importable pure parsers in replay.js
// (IGC parse/date/latlon/type, track stats, segment splitting, window math).
// replay.js imports globals.js only; G.* deps of the tested functions are
// stubbed below. app.js is NOT importable in node (top-level Leaflet init).
// Usage: node unit-replay.test.mjs [app-repo-path]  (default: this repo's root)
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../../..', import.meta.url)));

// replay.js's only import-time browser touch is `window.__camDebug = ...`;
// alias window to globalThis so the module evaluates under node.
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;

const G = (await import('file://' + resolve(repo, 'js', 'globals.js'))).G;
const { renormalizeTaskDistances } = await import('file://' + resolve(repo, 'js', 'comp-scoring.js'));

// --- G stubs the tested functions rely on ---
G.REPLAY_TRACK_GAP_S = 20 * 60;                       // 20 min gap → new segment
G.replaySpanMs = () => 3_600_000;
G.serverNow = () => 1_000_000_000_000;
G.replayWindowStartMs = undefined;                    // exercise the serverNow path
const R = 6371000;
const rad = d => d * Math.PI / 180;
G.distMeters = (lat1, lon1, lat2, lon2) => {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};

const m = await import('file://' + resolve(repo, 'js', 'replay.js'));
const { igcParseLatLon, igcParseDate, igcGuessAircraftType, igcTrackStats,
  parseIgcText, computeReplayTrackSegments, replayWindow, replayWindowStartForAnchor,
  replayDeviceKey } = m;

let n = 0, ok = 0;
const t = (name, fn) => { n++; try { fn(); ok++; } catch (e) { console.error(`FAIL ${name}: ${e.message.split('\n')[0]}`); } };

t('igcParseLatLon: 45°12.345\'N = 45.20575', () =>
  assert.equal(igcParseLatLon('45', '12', '345', 'N', false).toFixed(5), '45.20575'));
t('igcParseLatLon: S is negative', () =>
  assert.ok(igcParseLatLon('33', '56', '000', 'S', false) < 0));
t('igcParseLatLon: >90 invalid', () =>
  assert.equal(igcParseLatLon('95', '00', '000', 'N', false), null));

t('igcParseDate: HFDTE070726 → 2026-07-07 (ddmmyy)', () =>
  assert.deepEqual(igcParseDate('HFDTE070726'), { day: 7, month: 7, year: 2026 }));
t('igcParseDate: HFDTEDATE:311299 → 1999-12-31 (yy>=80 → 19xx)', () =>
  assert.equal(igcParseDate('HFDTEDATE:311299').year, 1999));
t('igcParseDate: bad month → null', () =>
  assert.equal(igcParseDate('HFDTE071326'), null));

t('igcGuessAircraftType: Paraglider → 7', () => assert.equal(igcGuessAircraftType('Paraglider'), 7));
t('igcGuessAircraftType: Hang Glider → 6', () => assert.equal(igcGuessAircraftType('Hang Glider'), 6));
t('igcGuessAircraftType: ASW 20 → 1 (sailplane)', () => assert.equal(igcGuessAircraftType('ASW 20'), 1));
t('igcGuessAircraftType: empty → 0', () => assert.equal(igcGuessAircraftType(''), 0));

// 7 B-records: 5 valid (10:00, 10:01, 20:01, 23:59, 00:00:30 next day),
// one bad lat (99°), one null-island fix — both must be skipped.
// pAlt 5 digits then gAlt 5 digits (GNSS wins in the parsed point).
const IGC = [
  'AFLY001 SOME FLIGHT RECORDER',
  'HFPLTPILOTINCHARGE: Test Pilot',
  'HFGTYGLIDERTYPE: Paraglider',
  'HFDTE070726',
  'B1000004512000N00612000EA0100000980',
  'B1001004513200N00613200EA0105001030',
  'B1002009900000N00613200EA0106001040',
  'B1003000000000N00000000EA0107001050',
  'B2001004514000N00614000EA0110001100',
  'B2359004514200N00614200EA0112001120',
  'B0000304514400N00614400EA0114001140'
].join('\n');

t('parseIgcText: header extraction', () => {
  const p = parseIgcText(IGC, 'test.igc');
  assert.equal(p.pilot, 'Test Pilot');
  assert.equal(p.gliderType, 'Paraglider');
  assert.equal(p.label, 'Test Pilot');            // cid/gid absent → pilot
  assert.equal(p.aircraftType, 7);
});
t('parseIgcText: 5 valid fixes, junk skipped, sorted by ts', () => {
  const p = parseIgcText(IGC, 'test.igc');
  assert.equal(p.points.length, 5);
  assert.ok(p.points.every((pt, i) => i === 0 || pt[3] >= p.points[i - 1][3]));
  assert.equal(p.points[0][0].toFixed(1), '45.2');
  assert.equal(p.points[0][1].toFixed(1), '6.2');
});
t('parseIgcText: GNSS alt wins over pressure alt', () => {
  assert.equal(parseIgcText(IGC, 'test.igc').points[0][2], 980);
});
t('parseIgcText: midnight rollover adds 86400s', () => {
  const base = Date.UTC(2026, 6, 7) / 1000;
  const pts = parseIgcText(IGC, 'test.igc').points;
  assert.equal(pts[0][3], base + 10 * 3600);
  assert.equal(pts[4][3], base + 86400 + 30);
});

t('igcTrackStats: distance/alt/climb over the first leg', () => {
  const pts = parseIgcText(IGC, 'test.igc').points;
  const s = igcTrackStats([pts[0], pts[1]]);
  assert.ok(s.distanceM > 2000 && s.distanceM < 3500, `dist ${s.distanceM}`);
  assert.equal(s.maxAlt, 1030);
  assert.equal(s.minAlt, 980);
  assert.ok(s.maxClimb > 0.5 && s.maxClimb < 1.5, `climb ${s.maxClimb}`);
});

t('computeReplayTrackSegments: gaps >20 min split; short hops stay joined', () => {
  const pts = parseIgcText(IGC, 'test.igc').points;
  const segs = computeReplayTrackSegments(pts, false);
  assert.equal(segs.length, 3);               // 10:00-10:01 | 20:01 | 23:59-00:00:30
  assert.equal(segs[0].points.length, 2);
  assert.equal(segs[1].points.length, 1);
  assert.equal(segs[2].points.length, 2);
});
t('computeReplayTrackSegments: unsorted input still sorts', () => {
  const pts = parseIgcText(IGC, 'test.igc').points.slice().reverse();
  assert.equal(computeReplayTrackSegments(pts, false).length, 3);
});

const SPAN = 3_600_000, NOW = 1_000_000_000_000;
t('replayWindow: falls back to serverNow anchor when none set', () => {
  const w = replayWindow();
  assert.equal(w.end - w.start, SPAN);
  assert.equal(w.end, NOW);
});
t('replayWindow: honours replayWindowStartMs anchor', () => {
  G.replayWindowStartMs = 999_000_000_000;
  const w = replayWindow();
  assert.equal(w.start, 999_000_000_000);
  assert.equal(w.end, 999_000_000_000 + SPAN);
  G.replayWindowStartMs = undefined;
});
t('replayWindowStartForAnchor: window centred on the anchor', () => {
  // anchor far enough in the past that centring is inside the clamp band
  assert.equal(replayWindowStartForAnchor(NOW - 2 * SPAN, SPAN, NOW), NOW - 2.5 * SPAN);
});
t('replayWindowStartForAnchor: recent anchor clamps to now-span', () => {
  assert.equal(replayWindowStartForAnchor(NOW - 1000, SPAN, NOW), NOW - SPAN);
});
t('replayWindowStartForAnchor: far-past anchor clamps to 24h history', () => {
  assert.equal(replayWindowStartForAnchor(0, SPAN, NOW), NOW - 24 * 3600 * 1000);
});
t('replayWindowStartForAnchor: future anchor clamps to now-span', () => {
  assert.equal(replayWindowStartForAnchor(NOW + 5000, SPAN, NOW), NOW - SPAN);
});

t('renormalizeTaskDistances: overlapping SSS is not subtracted as a scoring leg', () => {
  const task = {
    turnpoints: [
      { kind: 'TAKEOFF', lat: 16.94665, lon: 101.12882, radiusM: 100 },
      { kind: 'SSS', lat: 16.94665, lon: 101.12882, radiusM: 2500 },
      { kind: 'TP', lat: 16.97268, lon: 101.28443, radiusM: 2500 },
      { kind: 'GOAL', lat: 16.90245, lon: 101.20845, radiusM: 400 },
    ],
    legs: [{ from: 0, to: 1, distKm: 0 }, { from: 1, to: 2, distKm: 11.8 }, { from: 2, to: 3, distKm: 3.8 }],
    sssIndex: 1, goalIndex: 3, earthModel: 'WGS84',
  };
  renormalizeTaskDistances(task);
  // Speed section starts after the overlapping SSS: positive but shorter than
  // the full takeoff→goal route.
  assert.ok(task.scoringKm > 0 && task.scoringKm < task.totalTaskKm,
    `scoring ${task.scoringKm} should be inside full route ${task.totalTaskKm}`);
});

// --- replay display identity -------------------------------------------------
t('replayDeviceKey: callsign prefix groups with the device hex', () =>
  assert.equal(replayDeviceKey('pgp66e4f5'), replayDeviceKey('66e4f5')));
t('replayDeviceKey: relay prefixes group too', () => {
  assert.equal(replayDeviceKey('FNT66E4F5'), replayDeviceKey('66e4f5'));
  assert.equal(replayDeviceKey('ogn66e4f5'), replayDeviceKey('66e4f5'));
});
t('replayDeviceKey: a longer hex id is never truncated', () =>
  assert.notEqual(replayDeviceKey('aabbccdd'), replayDeviceKey('bbccdd')));
t('replayDeviceKey: feeder ids keep their own key', () =>
  assert.equal(replayDeviceKey('air6999_9749x'), 'id:air6999_9749x'));

// --- enriched focus points (Task 2: WeakMap cache over G.replayTrackPoints) -
t('enrichedFocusPoints: enriches array-form focus track, identity-cached', () => {
  const pts = [];
  for (let i = 0; i < 15; i++) pts.push([30, 77.6 + i * 0.0001, 1200, 1700000000 + i]);
  G.replayTrackPoints = pts;
  const { enrichedFocusPoints } = m;
  const a = enrichedFocusPoints();
  assert.ok(a && a.length === 15 && Math.abs(((a[7].courseDeg - 90 + 540) % 360) - 180) < 2, 'course ~90');
  assert.equal(enrichedFocusPoints(), a, 'same array -> same enriched reference');
  G.replayTrackPoints = [];
  assert.equal(enrichedFocusPoints(), null, 'empty -> null');
  G.replayTrackPoints = pts;
});

// --- terrain frontier hold decision (Task 4, pure) --------------------------
t('terrainHoldDecision: play/hold/give-up/seek-reset semantics', () => {
  const { terrainHoldDecision } = m;
  const base = { frontierMs: 100000, maxHoldMs: 4000 };
  // before frontier -> play, state cleared (even if previously gave up)
  assert.deepEqual(terrainHoldDecision({ ...base, nextTs: 50000, holdSinceMs: 999, nowMs: 2000, gaveUp: true }),
    { hold: false, holdSinceMs: 0, gaveUp: false });
  // at frontier, first encounter -> hold, stamp now
  assert.deepEqual(terrainHoldDecision({ ...base, nextTs: 100000, holdSinceMs: 0, nowMs: 2000, gaveUp: false }),
    { hold: true, holdSinceMs: 2000, gaveUp: false });
  // within max hold -> still hold, stamp preserved
  assert.deepEqual(terrainHoldDecision({ ...base, nextTs: 110000, holdSinceMs: 2000, nowMs: 5000, gaveUp: false }),
    { hold: true, holdSinceMs: 2000, gaveUp: false });
  // beyond max hold -> play anyway, gaveUp latched
  assert.deepEqual(terrainHoldDecision({ ...base, nextTs: 110000, holdSinceMs: 2000, nowMs: 6001, gaveUp: false }),
    { hold: false, holdSinceMs: 2000, gaveUp: true });
  // gaveUp latched -> play without re-holding
  assert.deepEqual(terrainHoldDecision({ ...base, nextTs: 110000, holdSinceMs: 2000, nowMs: 100000, gaveUp: true }),
    { hold: false, holdSinceMs: 2000, gaveUp: true });
});

console.log(`unit-replay: ${ok}/${n} passed`);
process.exit(ok === n ? 0 : 1);
