// Unit tests for the pure topographic-profile helpers.
import assert from 'node:assert/strict';
import { profileTransect, profileProject, profileScreenEndpoints, profileExtents, profileYAtAlt, profileAltAtY, profileClampAltLine, profileTerrainAt, profileClampDatumKm, profileDatumReadoutPos } from '../../js/profile.js';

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

console.log('unit-profile: OK');
