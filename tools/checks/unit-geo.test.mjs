// Unit tests for the pure geographic helpers in geo.js.
import assert from 'node:assert/strict';
import { haversineKm, bearingDeg, distMeters, s3dWrapLon, thermalNormLon } from '../../js/geo.js';

console.log('== unit tests (geo helpers) ==');

// Known distances (spherical earth, R = 6371 km).
{
  const birToDelhi = haversineKm(32.037, 76.708, 28.6139, 77.209);
  assert.ok(Math.abs(birToDelhi - 383.655) < 0.01, `BIR-Delhi ${birToDelhi}`);
  const oneDegEquator = haversineKm(0, 0, 0, 1);
  assert.ok(Math.abs(oneDegEquator - 111.195) < 0.01, `1deg equator ${oneDegEquator}`);
  const poleToPole = haversineKm(90, 0, -90, 0);
  assert.ok(Math.abs(poleToPole - 20015.087) < 0.01, `pole-pole ${poleToPole}`);
  assert.equal(haversineKm(10, 20, 10, 20), 0);
}

// Bearing: the four cardinal directions and an arbitrary pair.
{
  assert.equal(bearingDeg(0, 0, 10, 0), 0);
  assert.ok(Math.abs(bearingDeg(0, 0, 0, 10) - 90) < 1e-9);
  assert.ok(Math.abs(bearingDeg(0, 0, -10, 0) - 180) < 1e-9);
  assert.ok(Math.abs(bearingDeg(0, 0, 0, -10) - 270) < 1e-9);
  assert.ok(Math.abs(bearingDeg(32.037, 76.708, 28.6139, 77.209) - 172.672) < 0.01);
  // Always in [0, 360).
  for (const [a, b, c, d] of [[0, 0, 0, 0], [-45, 170, 45, -170], [10, 10, -10, -10]]) {
    const v = bearingDeg(a, b, c, d);
    assert.ok(v >= 0 && v < 360, `bearing ${v}`);
  }
}

// Metres are exactly km * 1000.
assert.equal(distMeters(32.037, 76.708, 28.6139, 77.209), haversineKm(32.037, 76.708, 28.6139, 77.209) * 1000);

// Longitude wrapping.
for (const [inp, out] of [[0, 0], [190, -170], [-190, 170], [360, 0], [-180, -180]]) {
  assert.equal(s3dWrapLon(inp), out, `s3dWrapLon(${inp})`);
  assert.equal(thermalNormLon(inp), out, `thermalNormLon(${inp})`);
}
// The helpers differ on the +180 boundary: s3dWrapLon folds it to -180,
// thermalNormLon keeps +180.
assert.equal(s3dWrapLon(180), -180);
assert.equal(thermalNormLon(180), 180);
assert.equal(s3dWrapLon(540), -180);
assert.equal(thermalNormLon(540), 180);
