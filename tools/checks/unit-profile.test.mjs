// Unit tests for the pure topographic-profile helpers.
import assert from 'node:assert/strict';
import { profileTransect, profileProject, profileScreenEndpoints, profileExtents, profileYAtAlt, profileAltAtY, profileClampAltLine, profileTerrainAt, profileClampDatumKm, profileDatumReadoutPos, trackProfileSeries, trackProfileDecimate, trackProfileAnalysis, trackProfileAltAt, trackProfileColor, trackProfileExtents, trackProfileCacheKey, trackProfileAlignOffsetMs } from '../../js/profile.js';

console.log('== unit tests (topographic profile) ==');

// Transect spans the full line and endpoints match.
{
  const t = profileTransect([28, -16], [29, -15], 33);
  assert.equal(t.length, 33);
  assert.deepEqual([t[0].lat, t[0].lon], [28, -16]);
  assert.deepEqual([t[32].lat, t[32].lon], [29, -15]);
  assert.ok(t[32].km > 100 && t[32].km < 200, `km span ${t[32].km}`);
  for (let i = 1; i < t.length; i++) assert.ok(t[i].km > t[i - 1].km);
}
{
  const t = profileTransect([0, 0], [0, 0], 5);
  assert.equal(t.length, 5);
  assert.equal(t[4].km, 0);
}
{
  assert.deepEqual(profileTransect(null, [0, 0], 5), []);
}

// Projection: on-line endpoints map to f=0/1, midpoint near 0.5, no lateral.
{
  const t = profileTransect([28, -16], [28, -14], 9);
  const s = profileProject(28, -16, t);
  assert.ok(Math.abs(s.f) < 1e-6 && s.lateralKm < 1e-6);
  const e = profileProject(28, -14, t);
  assert.ok(Math.abs(e.f - 1) < 1e-6 && e.lateralKm < 1e-6);
  const m = profileProject(28, -15, t);
  assert.ok(Math.abs(m.f - 0.5) < 1e-6, `mid f ${m.f}`);
  assert.ok(m.lateralKm < 1e-6);
  const off = profileProject(29, -15, t);
  assert.ok(off.lateralKm > 100, `lateral ${off.lateralKm}`);
}
{
  assert.equal(profileProject(28, -16, [[0, 0]]), null);
  assert.equal(profileProject(NaN, -16, profileTransect([28, -16], [28, -14], 5)), null);
}

// Screen endpoints: perpendicular to the viewing bearing through the centre,
// [screenLeft, screenRight]. Bearing 0 → west→east (2D behaviour).
{
  const [l0, r0] = profileScreenEndpoints(28, -16, 100, 0);
  assert.ok(l0[1] < -16 && r0[1] > -16, `b0 lon ${l0[1]} ${r0[1]}`);
  assert.ok(Math.abs(l0[0] - 28) < 0.01 && Math.abs(r0[0] - 28) < 0.01, `b0 lat ${l0[0]} ${r0[0]}`);
  // Looking east (north on the left): left end is north, right end is south.
  const [l90, r90] = profileScreenEndpoints(28, -16, 100, 90);
  assert.ok(l90[0] > 28 && r90[0] < 28, `b90 lat ${l90[0]} ${r90[0]}`);
  assert.ok(Math.abs(l90[1] + 16) < 0.01 && Math.abs(r90[1] + 16) < 0.01, `b90 lon ${l90[1]} ${r90[1]}`);
  // Looking south: flipped — left end is east, right end is west.
  const [l180, r180] = profileScreenEndpoints(28, -16, 100, 180);
  assert.ok(l180[1] > -16 && r180[1] < -16, `b180 lon ${l180[1]} ${r180[1]}`);
  // Looking west: left end is south, right end is north.
  const [l270, r270] = profileScreenEndpoints(28, -16, 100, 270);
  assert.ok(l270[0] < 28 && r270[0] > 28, `b270 lat ${l270[0]} ${r270[0]}`);
  // Negative/MapLibre-style bearings normalize the same way (-90 ≡ 270).
  assert.deepEqual(profileScreenEndpoints(28, -16, 100, -90), profileScreenEndpoints(28, -16, 100, 270));
  // End-to-end span equals the requested width at every bearing.
  for (const brg of [0, 45, 90, 180, 270]) {
    const ends = profileScreenEndpoints(28, -16, 100, brg);
    const t = profileTransect(ends[0], ends[1], 9);
    assert.ok(Math.abs(t[t.length - 1].km - 100) < 0.5, `brg ${brg} span ${t[t.length - 1].km}`);
    // Centre projects to the middle of the transect (lateral ~0.1 km is the
    // great-circle dip vs the parallel through the centre over a 100 km span).
    const p = profileProject(28, -16, t);
    assert.ok(Math.abs(p.f - 0.5) < 0.01 && p.lateralKm < 0.25, `brg ${brg} centre f ${p.f} lat ${p.lateralKm}`);
  }
  assert.deepEqual(profileScreenEndpoints(28, -16, 0, 0), []);
  assert.deepEqual(profileScreenEndpoints(null, -16, 100, 0), []);
  assert.deepEqual(profileScreenEndpoints(28, -16, 100, NaN), []);
}

// Extents include aircraft, tolerate nulls, and never collapse to zero span.
{
  const e = profileExtents([100, null, 900], [1200, 50]);
  assert.equal(e.min, 50 - 92);
  assert.equal(e.max, 1200 + 92);
  assert.ok(e.span > 0);
}
{
  const flat = profileExtents([500, 500], []);
  assert.equal(flat.span, 500);
  assert.equal((flat.min + flat.max) / 2, 500);
  // Near-flat terrain keeps the 500 m span floor (centred on the real range):
  // a 15 m undulation must not be stretched across the whole panel height.
  const nearlyFlat = profileExtents([1230, 1240, 1225], []);
  assert.ok(Math.abs(nearlyFlat.span - 500) < 1e-6, `span ${nearlyFlat.span}`);
  assert.equal((nearlyFlat.min + nearlyFlat.max) / 2, 1232.5);
  // Real relief (or aircraft above it) is untouched by the floor.
  const relief = profileExtents([1000, 1800], []);
  assert.ok(relief.span > 500 && relief.max > 1800 && relief.min < 1000);
  const empty = profileExtents([], []);
  assert.equal(empty.min, 0);
  assert.equal(empty.max, 1000);
}

// Datum-line conversions: y<->alt round-trip, clamping, bad input -> null.
{
  const ext = { min: 1000, max: 3000, span: 2000 };
  assert.equal(profileYAtAlt(2000, ext, 10, 14, 110), 53);
  assert.equal(profileAltAtY(53, ext, 10, 14, 110), 2000);
  assert.equal(profileAltAtY(profileYAtAlt(1234, ext, 10, 14, 110), ext, 10, 14, 110), 1234);
  assert.equal(profileClampAltLine(null, ext), 2000);
  assert.equal(profileClampAltLine(NaN, ext), 2000);
  assert.equal(profileClampAltLine(500, ext), 1000);
  assert.equal(profileClampAltLine(9999, ext), 3000);
  assert.equal(profileClampAltLine(2100, ext), 2100);
  assert.equal(profileYAtAlt(NaN, ext, 10, 14, 110), null);
  assert.equal(profileAltAtY(50, null, 10, 14, 110), null);
}

// Vertical datum line: terrain interpolation by signed km from centre.
{
  const tr = [{ km: 0 }, { km: 10 }];
  assert.equal(profileTerrainAt(tr, [100, 300], 0), 200);
  assert.equal(profileTerrainAt(tr, [100, 300], -5), 100);
  assert.equal(profileTerrainAt(tr, [100, 300], 5), 300);
  assert.equal(profileTerrainAt(tr, [100, 300], 6), null);
  assert.equal(profileTerrainAt(tr, [100, null], 0), null);
  assert.equal(profileTerrainAt(tr, [null, 300], 5), 300);
  assert.equal(profileTerrainAt(null, [100], 0), null);
  assert.equal(profileClampDatumKm(null, 10), 0);
  assert.equal(profileClampDatumKm(99, 10), 5);
  assert.equal(profileClampDatumKm(-99, 10), -5);
  assert.equal(profileClampDatumKm(1.5, 10), 1.5);
}

// Readout placement: first clear candidate wins; all blocked -> top-left.
{
  const P = (obs) => profileDatumReadoutPos(100, 13, 200, 50, 80, 400, 110, 10, obs);
  assert.deepEqual(P([]), { x: 92, y: 32 });
  assert.deepEqual(P([{ x: 142, y: 38, r: 10 }]), { x: 208, y: 32 });
  const allBlocked = [[142, 38], [258, 38], [142, 61], [258, 61], [258, 86], [142, 86]].map(([x, y]) => ({ x, y, r: 6 }));
  assert.deepEqual(P(allBlocked), { x: 4, y: 23 });
}

// Track profile: series normalisation from [lat, lon, alt, tsSec] points.
{
  const pts = [[0, 0, 100, 10], [0, 0, null, 20], [0, 0, 130, 0], [0, 0, 110, 10], [0, 0, 'x', 30], null];
  assert.deepEqual(trackProfileSeries(pts), [{ t: 0, alt: 130, lat: 0, lon: 0 }, { t: 10000, alt: 110, lat: 0, lon: 0 }]);
  assert.deepEqual(trackProfileSeries(pts, 5000), [{ t: 5000, alt: 130, lat: 0, lon: 0 }, { t: 15000, alt: 110, lat: 0, lon: 0 }]);
  assert.deepEqual(trackProfileSeries(null), []);
  assert.deepEqual(trackProfileSeries([]), []);
}

// Track profile analysis: circling climbs become thermal columns, sparse
// feeds report unreliable (the panel draws no columns for them), straight
// lift bands are counted apart from thermals.
{
  // A 16-point circle (100 deg per 10 s step, 2 m/s climb): one T thermal.
  const circ = [];
  const R = 0.0008; // ~89 m
  for (let i = 0; i < 16; i++) {
    const ang = i * 100 * Math.PI / 180;
    circ.push([Math.cos(ang) * R, Math.sin(ang) * R, 1000 + i * 20, i * 10]);
  }
  const an = trackProfileAnalysis(trackProfileSeries(circ));
  assert.equal(an.reliable, true);
  assert.equal(an.thermals.length, 1);
  assert.equal(an.thermals[0].kind, 'T');
  assert.equal(an.stats.thermalCount, 1);
  assert.equal(an.stats.maxAlt, 1300);
  assert.ok(an.stats.trackKm > 1.9 && an.stats.trackKm < 2.2, `trackKm ${an.stats.trackKm}`);

  // One fix a minute: stats still honest, but no columns and no thermal count.
  const sparse = [];
  for (let i = 0; i < 20; i++) sparse.push([0.0002 * i, 0, 1000 + i * 30, i * 60]);
  const an2 = trackProfileAnalysis(trackProfileSeries(sparse));
  assert.equal(an2.reliable, false);
  assert.equal(an2.thermals.length, 0);
  assert.equal(an2.stats.thermalCount, 0);
  assert.equal(an2.stats.maxAlt, 1570);
  assert.ok(an2.medianDtS > 20);

  // Straight, level, fast: no thermal, but a lift band is counted.
  const line = [];
  for (let i = 0; i < 26; i++) line.push([0, 0.0005 * i, 1200 + i, i * 5]);
  const an3 = trackProfileAnalysis(trackProfileSeries(line));
  assert.equal(an3.reliable, true);
  assert.equal(an3.thermals.length, 0);
  assert.ok(an3.bands.length >= 1, `bands ${an3.bands.length}`);
  assert.equal(an3.stats.liftCount, an3.bands.length);

  assert.deepEqual(trackProfileAnalysis([]), { reliable: false, medianDtS: null, stats: null, thermals: [], bands: [] });
}

// Track profile: decimation keeps min/max per bucket and breaks runs at gaps.
{
  const s = [];
  for (let i = 0; i <= 100; i++) s.push({ t: i * 1000, alt: 1000 + (i === 50 ? 500 : i) });
  const runs = trackProfileDecimate(s, 20);
  assert.equal(runs.length, 1);
  const flat = runs[0];
  assert.ok(flat.length <= 42, `decimated length ${flat.length}`);
  assert.ok(flat.some(p => p.alt === 1500), 'spike preserved');
  assert.equal(flat[0].alt, 1000);
  assert.equal(flat[flat.length - 1].alt, 1100);
  // Steady +1 m/s climb reads back positive; no climb crosses the gap below.
  assert.ok(flat[2].climb > 0.9 && flat[2].climb < 1.1, `climb ${flat[2].climb}`);
  const gapped = [...s, { t: 500000, alt: 2000 }, { t: 501000, alt: 2010 }];
  const gruns = trackProfileDecimate(gapped, 200);
  assert.equal(gruns.length, 2);
  assert.ok(gruns[0].every(p => p.alt < 2000));
  assert.ok(gruns[1].every(p => p.climb == null || Math.abs(p.climb) < 20));
  assert.deepEqual(trackProfileDecimate([], 20), []);
  assert.deepEqual(trackProfileDecimate([{ t: 0, alt: 5 }], 20), [[{ t: 0, alt: 5, climb: null }]]);
}

// Track profile: altitude interpolation, null in gaps / outside.
{
  const s = [{ t: 0, alt: 100 }, { t: 10000, alt: 200 }, { t: 700000, alt: 300 }];
  assert.equal(trackProfileAltAt(s, 5000), 150);
  assert.equal(trackProfileAltAt(s, 0), 100);
  assert.equal(trackProfileAltAt(s, 700000), 300);
  assert.equal(trackProfileAltAt(s, 100000), null);
  assert.equal(trackProfileAltAt(s, -1), null);
  assert.equal(trackProfileAltAt(s, 800000), null);
  assert.equal(trackProfileAltAt([], 0), null);
}

// Track profile: climb colours run cool (sink) to warm (climb) over the vario hexes.
{
  assert.equal(trackProfileColor(-4), 'rgb(59,130,246)');
  assert.equal(trackProfileColor(4), 'rgb(239,68,68)');
  assert.equal(trackProfileColor(null), null);
  assert.equal(trackProfileColor(NaN), null);
  const mid = trackProfileColor(0).match(/\d+/g).map(Number);
  assert.ok(mid[1] > mid[0] && mid[1] > mid[2], `zero climb greenish ${mid}`);
  const warm = trackProfileColor(2).match(/\d+/g).map(Number);
  assert.ok(warm[0] > 200 && warm[2] < 120, `strong climb warm ${warm}`);
  const cool = trackProfileColor(-3).match(/\d+/g).map(Number);
  assert.ok(cool[2] > 180 && cool[0] < 120, `sink cool ${cool}`);
}

// Track profile: extents pad 6% with a 50 m span floor; cache key tracks mutations.
{
  const ex = trackProfileExtents([[{ t: 0, alt: 1000 }, { t: 1000, alt: 2000 }], [{ t: 0, alt: 1500 }]]);
  assert.equal(ex.t0, 0);
  assert.equal(ex.t1, 1000);
  assert.ok(Math.abs(ex.min - 940) < 1e-6 && Math.abs(ex.max - 2060) < 1e-6, JSON.stringify(ex));
  const flat = trackProfileExtents([[{ t: 0, alt: 1000 }, { t: 1, alt: 1010 }]]);
  assert.ok(flat.span >= 50, `span floor ${flat.span}`);
  assert.equal(trackProfileExtents([[]]), null);
  assert.equal(trackProfileExtents([]), null);

  const pts = [[0, 0, 1, 10], [0, 0, 2, 20]];
  const k1 = trackProfileCacheKey('abc', pts);
  assert.equal(trackProfileCacheKey('abc', pts), k1);
  // A reload replaces the array: same length/end ts must still bust the cache.
  assert.notEqual(trackProfileCacheKey('abc', pts.slice()), k1);
  pts.push([0, 0, 3, 30]);
  assert.notEqual(trackProfileCacheKey('abc', pts), k1);
  assert.notEqual(trackProfileCacheKey('xyz', pts), trackProfileCacheKey('abc', pts));
  assert.equal(trackProfileAlignOffsetMs('start', 1000, 4000), 3000);
  assert.equal(trackProfileAlignOffsetMs('none', 1000, 4000), 0);
  assert.equal(trackProfileAlignOffsetMs('start', NaN, 4000), 0);
}

console.log('unit-profile: OK');
