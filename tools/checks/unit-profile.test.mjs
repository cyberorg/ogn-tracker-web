// Unit tests for the pure topographic-profile helpers.
import assert from 'node:assert/strict';
import { profileTransect, profileProject, profileExtents } from '../../profile.js';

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

// Extents include aircraft, tolerate nulls, and never collapse to zero span.
{
  const e = profileExtents([100, null, 900], [1200, 50]);
  assert.equal(e.min, 50 - 92);
  assert.equal(e.max, 1200 + 92);
  assert.ok(e.span > 0);
}
{
  const flat = profileExtents([500, 500], []);
  assert.ok(flat.span >= 1000);
  const empty = profileExtents([], []);
  assert.equal(empty.min, 0);
  assert.equal(empty.max, 1000);
}

console.log('unit-profile: OK');
