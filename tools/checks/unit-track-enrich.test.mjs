#!/usr/bin/env node
// Unit tests for track enrichment (js/track-enrich.js): smoothed course
// (multi-segment circular mean), Kalman-equivalent altitude EMA, ±10 s climb,
// cumulative distance, gap breaks. Pure module, node-importable.
// Usage: node unit-track-enrich.test.mjs [app-repo-path]
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const { enrichTrackPoints, enrichedCourseAt, filterTrackSpikes, trimTrackSpikeTail, isTrackSpike, splitTrackOnImpossibleLegs, repairTrackReversals, dropHairpinApexes } = await import(`file://${repo}/js/track-enrich.js`);

const wrap180 = d => ((d + 540) % 360) - 180;
const finiteOrNull = v => v === null || Number.isFinite(v);

// (a) straight glide east: course ~90, cumDist monotonic, input untouched
{
  const pts = [];
  for (let i = 0; i < 20; i++) pts.push({ lat: 30, lon: 77.6 + i * 0.0001, alt: 1200 + i * 0.5, tsMs: i * 1000 });
  const out = enrichTrackPoints(pts);
  assert.equal(out.length, pts.length);
  assert.equal(pts[0].courseDeg, undefined, 'raw points not mutated');
  for (const p of out) assert.ok(Math.abs(wrap180(p.courseDeg - 90)) < 2, `course ~90 (got ${p.courseDeg})`);
  for (let i = 1; i < out.length; i++) assert.ok(out[i].cumDistM > out[i - 1].cumDistM, 'cumDist monotonic');
  assert.ok(Math.abs(out[19].cumDistM - 19 * 9.63) < 5, `cumDist ~183m (got ${out[19].cumDistM.toFixed(1)})`);
  assert.equal(out[0].groundAltM, null);
  assert.equal(out[0].aglM, null);
}

// (b) thermal: 20 deg/s circle, noisy altitude -> smoothed course tracks, alt ripple damped
{
  const pts = [];
  const R = 100, omega = 20 * Math.PI / 180;
  for (let i = 0; i < 37; i++) {
    const a = omega * i;
    const lat = 30 + (R * Math.cos(a)) / 111320;
    const lon = 77.6 + (R * Math.sin(a)) / (111320 * Math.cos(30 * Math.PI / 180));
    const alt = 1200 + 8 * Math.sin(i * 0.5) + (i % 2 ? 3 : -3);
    pts.push({ lat, lon, alt, tsMs: i * 1000 });
  }
  const out = enrichTrackPoints(pts);
  let okCourse = 0;
  for (let i = 2; i < 35; i++) {
    const trueCourse = (90 + 20 * i) % 360; // tangent, turning right
    if (Math.abs(wrap180(out[i].courseDeg - trueCourse)) < 5) okCourse++;
  }
  assert.ok(okCourse >= 28, `smoothed course within 5deg of tangent on ${okCourse}/33 samples`);
  const rawRipple = Math.max(...pts.slice(5).map(p => p.alt)) - Math.min(...pts.slice(5).map(p => p.alt));
  const smRipple = Math.max(...out.slice(5).map(p => p.altSmM)) - Math.min(...out.slice(5).map(p => p.altSmM));
  assert.ok(smRipple < rawRipple * 0.7, `altSm ripple ${smRipple.toFixed(1)}m < 70% of raw ${rawRipple.toFixed(1)}m`);
  for (const p of out) assert.ok(finiteOrNull(p.climbMps), 'climb finite or null');
}

// (c) 400 s gap: course/climb null at gap edges, no NaN anywhere
{
  const pts = [];
  for (let i = 0; i <= 10; i++) pts.push({ lat: 30, lon: 77.6 + i * 0.0001, alt: 1200, tsMs: i * 1000 });
  for (let i = 0; i <= 10; i++) pts.push({ lat: 30, lon: 77.601 + i * 0.0001, alt: 1200, tsMs: 410000 + i * 1000 });
  const out = enrichTrackPoints(pts);
  assert.equal(out[10].courseDeg, null, 'course null before gap');
  assert.equal(out[11].courseDeg, null, 'course null after gap');
  // Climb at a gap edge uses its own-side window only (never crosses the gap):
  // constant-altitude fixture -> 0, and never a value spanning the gap.
  assert.equal(out[10].climbMps, 0, 'climb before gap is own-side only');
  assert.equal(out[11].climbMps, 0, 'climb after gap is own-side only');
  assert.ok(Number.isFinite(out[5].courseDeg), 'course finite mid-run');
  for (const p of out) {
    assert.ok(finiteOrNull(p.courseDeg) && finiteOrNull(p.climbMps) && finiteOrNull(p.altSmM), 'no NaN fields across gap');
    assert.ok(Number.isFinite(p.cumDistM), 'cumDist finite across gap');
  }
}

// (d) duplicate timestamps / stationary points: no NaN, course holds previous
{
  const pts = [
    { lat: 30, lon: 77.6, alt: 1200, tsMs: 0 },
    { lat: 30, lon: 77.6001, alt: 1201, tsMs: 1000 },
    { lat: 30, lon: 77.6001, alt: 1201, tsMs: 1000 },
    { lat: 30, lon: 77.6001, alt: 1201, tsMs: 2000 },
    { lat: 30, lon: 77.6002, alt: 1202, tsMs: 3000 },
  ];
  const out = enrichTrackPoints(pts);
  for (const p of out) {
    assert.ok(finiteOrNull(p.courseDeg) && finiteOrNull(p.climbMps), 'no NaN on duplicates');
  }
  assert.ok(Math.abs(wrap180(out[2].courseDeg - 90)) < 5, `duplicate holds course (got ${out[2].courseDeg})`);
}

// (e) antimeridian: eastward crossing keeps course ~90 and small cumDist step
{
  const pts = [
    { lat: -22, lon: 179.9995, alt: 6000, tsMs: 0 },
    { lat: -22, lon: -179.9995, alt: 6000, tsMs: 1000 },
    { lat: -22, lon: -179.9985, alt: 6000, tsMs: 2000 },
  ];
  const out = enrichTrackPoints(pts);
  assert.ok(Math.abs(wrap180(out[1].courseDeg - 90)) < 10, `antimeridian course ~90 (got ${out[1].courseDeg})`);
  assert.ok(out[1].cumDistM - out[0].cumDistM < 200, `antimeridian step small (got ${(out[1].cumDistM - out[0].cumDistM).toFixed(1)}m)`);
}

// (f) groundAlt pass-through + enrichedCourseAt lookup incl. gap
{
  const pts = [];
  for (let i = 0; i < 10; i++) pts.push({ lat: 30, lon: 77.6 + i * 0.0001, alt: 1500, tsMs: i * 1000 });
  pts.push({ lat: 30, lon: 77.601, alt: 1500, tsMs: 500000 });
  const ground = pts.map((_, i) => (i === 3 ? null : 500));
  const out = enrichTrackPoints(pts, { groundAltM: ground });
  assert.equal(out[0].aglM, 1000);
  assert.equal(out[3].aglM, null, 'null ground -> null agl');
  assert.ok(Math.abs(wrap180(enrichedCourseAt(out, 4500) - 90)) < 2, 'enrichedCourseAt mid-run');
  assert.equal(enrichedCourseAt(out, 250000), null, 'enrichedCourseAt null inside gap');
  assert.equal(enrichedCourseAt(out, NaN), null, 'enrichedCourseAt null on NaN ts');
}

// (g) array-form replay points [lat, lon, alt, tsSec] (IGC + server tracks)
{
  const pts = [];
  for (let i = 0; i < 15; i++) pts.push([30, 77.6 + i * 0.0001, 1200, 1700000000 + i]);
  const out = enrichTrackPoints(pts);
  assert.equal(out[7].tsMs, 1700000007000, 'array tsSec -> tsMs');
  assert.ok(Math.abs(wrap180(out[7].courseDeg - 90)) < 2, `array-form course ~90 (got ${out[7].courseDeg})`);
  assert.ok(Math.abs(wrap180(enrichedCourseAt(out, 1700000007000) - 90)) < 2, 'array-form enrichedCourseAt');
  assert.equal(pts[7].courseDeg, undefined, 'array input not mutated');
}

// (h) replay line strip plan: stride decimation + reveal vertex counts
{
  const { replayLineStripPlan, replayLineVertexCountAt, replayLineDistAt, REPLAY_LINE_MAX_POINTS } = await import(`file://${repo}/js/track-enrich.js`);
  const pts = [];
  for (let i = 0; i < 20000; i++) pts.push({ lat: 30 + i * 1e-5, lon: 77.6, alt: 1200, tsMs: i * 1000, cumDistM: i * 12 });
  const plan = replayLineStripPlan(pts);
  assert.ok(plan.count <= REPLAY_LINE_MAX_POINTS, `plan capped at ${REPLAY_LINE_MAX_POINTS} (got ${plan.count})`);
  assert.equal(plan.indices[0], 0, 'first point preserved');
  assert.equal(plan.indices[plan.indices.length - 1], 19999, 'last point preserved');
  assert.equal(plan.cumDistM.length, plan.count);
  for (let i = 1; i < plan.cumDistM.length; i++) assert.ok(plan.cumDistM[i] >= plan.cumDistM[i - 1], 'cumDist monotonic');
  assert.equal(replayLineVertexCountAt(plan, 0), 1, 'count at start');
  assert.equal(replayLineVertexCountAt(plan, 19999000), plan.count, 'count at end');
  const mid = replayLineVertexCountAt(plan, 10000000);
  assert.ok(mid > 1 && mid < plan.count, 'mid count strictly inside');
  assert.equal(replayLineVertexCountAt(plan, NaN), 0, 'NaN ts -> 0');
  const dMid = replayLineDistAt(plan, 10000000);
  assert.ok(dMid > plan.cumDistM[0] && dMid < plan.cumDistM[plan.count - 1], 'interpolated distance inside range');
  assert.equal(replayLineDistAt(plan, NaN), null, 'NaN ts -> null distance');
  assert.equal(replayLineStripPlan([]), null, 'empty -> null plan');
  assert.equal(replayLineStripPlan([{ lat: 30, lon: 77.6, tsMs: 0, cumDistM: 0 }]), null, 'single point -> null plan');
}

// (i) epoch timestamps: Float32 ms would smear reveal by ~65 s — must be exact
{
  const { replayLineStripPlan: plan2, replayLineVertexCountAt: count2, replayLineDistAt: dist2 } = await import(`file://${repo}/js/track-enrich.js`);
  const pts = [];
  for (let i = 0; i < 200; i++) pts.push({ lat: 30 + i * 1e-4, lon: 77.6, alt: 1200, tsMs: 1700000000000 + i * 1000, cumDistM: i * 10 });
  const plan = plan2(pts);
  assert.equal(count2(plan, 1700000000000 + 50000), 51, 'epoch vertex count exact');
  assert.ok(Math.abs(dist2(plan, 1700000000000 + 50000) - 500) < 1, 'epoch distance exact');
}

// (j) Chaikin smoothing for the strip: corners cut, endpoints kept, monotonic ts/dist
{
  const { smoothStripPoints } = await import(`file://${repo}/js/track-enrich.js`);
  const pts = [
    { lat: 30, lon: 77.6, alt: 1200, altSmM: 1200, tsMs: 0, cumDistM: 0, groundAltM: 500 },
    { lat: 30, lon: 77.61, alt: 1200, altSmM: 1200, tsMs: 60000, cumDistM: 960, groundAltM: 500 },
    { lat: 30.01, lon: 77.61, alt: 1500, altSmM: 1500, tsMs: 120000, cumDistM: 2070, groundAltM: 500 },
  ];
  const out = smoothStripPoints(pts);
  assert.ok(out.length > pts.length, 'smoothing densifies');
  assert.deepEqual([out[0].lat, out[0].lon], [30, 77.6], 'start endpoint preserved');
  assert.deepEqual([out[out.length - 1].lat, out[out.length - 1].lon], [30.01, 77.61], 'end endpoint preserved');
  // The sharp corner at (30, 77.61) is cut: no smoothed point sits exactly on it.
  assert.ok(!out.some(p => p.lat === 30 && p.lon === 77.61), 'corner point removed by smoothing');
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].tsMs >= out[i - 1].tsMs, 'ts monotonic');
    assert.ok(out[i].cumDistM >= out[i - 1].cumDistM, 'cumDist monotonic');
  }
  assert.ok(out.every(p => Number.isFinite(p.alt)), 'alt finite throughout');
  // Straight run stays on the line (collinear points unchanged latitudes).
  const straight = smoothStripPoints([
    { lat: 30, lon: 77.6, alt: 1000, altSmM: 1000, tsMs: 0, cumDistM: 0 },
    { lat: 30, lon: 77.61, alt: 1000, altSmM: 1000, tsMs: 60000, cumDistM: 960 },
  ]);
  assert.ok(straight.every(p => p.lat === 30), 'collinear run stays collinear');
  // Antimeridian: smoothed points stay near ±180, never streak across lon 0.
  const am = smoothStripPoints([
    { lat: -22, lon: 179.999, alt: 6000, altSmM: 6000, tsMs: 0, cumDistM: 0 },
    { lat: -22, lon: -179.999, alt: 6000, altSmM: 6000, tsMs: 60000, cumDistM: 200 },
  ]);
  assert.ok(am.every(p => Math.abs(p.lon) > 179), 'antimeridian smoothing stays at the seam');
}

// (spike filter) A point alternating away and back is dropped; straight fast
// legs, real turns and short thermal legs are kept. Timestamps are epoch-like
// seconds (0 means "missing" to the helper, like the app's track points).
{
  const T = 1700000000;
  const A = [30, 77.6, 1000, T], B = [30.01, 77.6, 1000, T + 1], C = [30, 77.6, 1000, T + 2];
  assert.ok(isTrackSpike(A, B, C), 'alternate-and-back is a spike');
  const spiked = [A, B, C];
  assert.deepEqual(filterTrackSpikes(spiked), [A, C]);
  assert.equal(filterTrackSpikes(spiked)[0], A);
  // Chained alternation folds to the anchor positions.
  const chain = [A, B, [30, 77.6, 1000, T + 3], [30.01, 77.6, 1000, T + 4], [30, 77.6, 1000, T + 5]];
  assert.equal(filterTrackSpikes(chain).length, 3);
  // Fast but straight (jet): detour ~1, kept.
  const jet = [[30, 77.6, 9000, T], [30, 77.7, 9000, T + 10], [30, 77.8, 9000, T + 20]];
  assert.equal(filterTrackSpikes(jet), jet, 'straight fast leg untouched (same array)');
  // Real turn: fast, but the corner is not a reversal.
  const turn = [[30, 77.6, 1000, T], [30.002, 77.602, 1000, T + 2], [29.999, 77.605, 1000, T + 4]];
  assert.equal(filterTrackSpikes(turn), turn, 'real turn untouched');
  // Thermal legs are short - below the minimum leg length.
  const therm = [[30, 77.6, 1000, T], [30.0005, 77.6005, 1000, T + 1], [30, 77.601, 1000, T + 2]];
  assert.equal(filterTrackSpikes(therm), therm, 'short circling legs untouched');
  // Missing timestamps can never prove a spike.
  const noTs = [[30, 77.6], [30.01, 77.6], [30, 77.6]];
  assert.equal(filterTrackSpikes(noTs), noTs, 'no timestamps -> untouched');
  // Online form for the append path.
  const tail = [A.slice(), B.slice(), C.slice()];
  assert.equal(trimTrackSpikeTail(tail), true);
  assert.deepEqual(tail, [A, C]);
  const straightTail = [A.slice(), [30, 77.61, 1000, T + 10], [30, 77.62, 1000, T + 20]];
  assert.equal(trimTrackSpikeTail(straightTail), false);
}

// (impossible legs) A teleport leg splits the polyline instead of drawing it;
// slow zigzags never split; a jet survives its own cap only.
{
  const T = 1700000000;
  const pt = (lat, lon, t) => [lat, lon, 1000, T + t];
  const pts = [pt(30, 77.600, 0), pt(30, 77.601, 10), pt(30.002, 77.602, 20), pt(30.5, 77.9, 25), pt(30.501, 77.901, 35), pt(30.502, 77.902, 45)];
  const segs = splitTrackOnImpossibleLegs(pts, 400);
  assert.equal(segs.length, 2, 'teleport leg splits the line');
  assert.equal(segs[0].length, 3);
  assert.equal(segs[1].length, 3);
  const therm = [];
  for (let i = 0; i < 20; i++) therm.push(pt(30 + 0.0003 * Math.cos(i), 77.6 + 0.0003 * Math.sin(i), i * 5));
  assert.equal(splitTrackOnImpossibleLegs(therm, 400).length, 1, 'thermal circle never splits');
  const jet = [pt(30, 77.6, 0), pt(30.002, 77.6, 1), pt(30.004, 77.6, 2)]; // ~800 km/h
  assert.equal(splitTrackOnImpossibleLegs(jet, 900).length, 1, 'jet cruise survives its cap');
  assert.equal(splitTrackOnImpossibleLegs(jet, 400).length, 0, 'glider cap cuts every leg');
}

// (reversal repair) A reversal vertex is moved onto the chord between its
// neighbours instead of cutting the track; clean circles, fast straight legs
// and short thermal legs stay untouched; object form supported; no mutation.
{
  const T = 1700000000;
  const pt = (lat, lon, t) => [lat, lon, 1000, T + t];
  const A = pt(30, 77.6, 0), B = pt(30.01, 77.6, 5), C = pt(30, 77.6002, 10);
  const rep = repairTrackReversals([A, B, C]);
  assert.equal(rep.length, 3, 'reversal repair keeps every point');
  assert.ok(Math.abs(rep[1][0] - 30) < 1e-9, 'middle point moved onto the chord');
  assert.ok(Math.abs(rep[1][1] - 77.6001) < 1e-9, 'chord interpolated by time fraction');
  assert.ok(!isTrackSpike(rep[0], rep[1], rep[2]), 'no reversal left after repair');
  assert.deepEqual([B[0], B[1]], [30.01, 77.6], 'input not mutated');
  // A clean thermal circle is untouched and returned as the same array.
  const circle = [];
  for (let i = 0; i < 20; i++) circle.push(pt(30 + 0.0003 * Math.cos(i), 77.6 + 0.0003 * Math.sin(i), i * 5));
  assert.equal(repairTrackReversals(circle), circle, 'clean circle untouched');
  // A fast straight leg (jet) is untouched.
  const jet = [pt(30, 77.6, 0), pt(30.002, 77.6, 1), pt(30.004, 77.6, 2)];
  assert.equal(repairTrackReversals(jet), jet, 'straight fast leg untouched');
  // Object form: lat/lon replaced, every other field kept.
  const obj = [{ lat: 30, lon: 77.6, tsMs: 1700000000000 }, { lat: 30.01, lon: 77.6, tsMs: 1700000005000 }, { lat: 30, lon: 77.6002, tsMs: 1700000010000 }];
  const orep = repairTrackReversals(obj);
  assert.ok(Math.abs(orep[1].lat - 30) < 1e-9 && orep[1].tsMs === 1700000005000, 'object form repaired, ts kept');
  assert.equal(obj[1].lat, 30.01, 'object input not mutated');
  // Repaired tracks no longer fragment: the repaired polyline splits 0 times.
  assert.equal(splitTrackOnImpossibleLegs(repairTrackReversals([A, B, C])).length, 1, 'no fragment after repair');
}

// (hairpin apexes) A short leave-and-return vertex is dropped before Chaikin
// (which cannot remove a 180° reversal); a real U-turn keeps its apex.
{
  const T = 1700000000;
  const pt = (lat, lon, t) => [lat, lon, 1000, T + t];
  // ~20 m out and back: jitter-scale hairpin.
  const hair = [pt(30, 77.6, 0), pt(30.0002, 77.6, 1), pt(30, 77.60001, 2), pt(30.0001, 77.60002, 3)];
  const out = dropHairpinApexes(hair);
  assert.ok(out.length < hair.length, 'hairpin apex dropped');
  assert.equal(out[0], hair[0]);
  assert.equal(out[out.length - 1], hair[hair.length - 1]);
  assert.equal(hair.length, 4, 'input not mutated');
  // A real U-turn: 300 m out and back keeps its apex.
  const uTurn = [pt(30, 77.6, 0), pt(30.0027, 77.6, 30), pt(30, 77.6001, 60)];
  assert.equal(dropHairpinApexes(uTurn), uTurn, 'long U-turn untouched');
  // Thermal circle untouched (turns are ~30°, not reversals).
  const circle = [];
  for (let i = 0; i < 20; i++) circle.push(pt(30 + 0.0003 * Math.cos(i), 77.6 + 0.0003 * Math.sin(i), i));
  assert.equal(dropHairpinApexes(circle), circle, 'thermal circle untouched');
  // Object form.
  const obj = [{ lat: 30, lon: 77.6, tsMs: T }, { lat: 30.0002, lon: 77.6, tsMs: T + 1 }, { lat: 30, lon: 77.60001, tsMs: T + 2 }];
  assert.equal(dropHairpinApexes(obj).length, 2, 'object-form hairpin apex dropped');
}

console.log('unit-track-enrich: all assertions passed');
