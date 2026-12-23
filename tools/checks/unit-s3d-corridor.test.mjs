#!/usr/bin/env node
// Unit tests for replay-corridor bucketing (js/s3d-map.js): content-time
// buckets over the decimated track walk used by s3dPrefetchReplayCorridor.
// Usage: node unit-s3d-corridor.test.mjs [app-repo-path]
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis;
const { corridorBuckets, distMeters } = await import(`file://${repo}/js/s3d-map.js`)
  .then(async m => ({ corridorBuckets: m.corridorBuckets, distMeters: (await import(`file://${repo}/js/geo.js`)).distMeters }));
assert.equal(typeof corridorBuckets, 'function', 'corridorBuckets exported');

// Object-form points, 1 pt / 10 s over 10 min, moving east ~35 m/pt.
{
  const pts = [];
  for (let i = 0; i < 60; i++) pts.push({ lat: 30, lon: 77.6 + i * 0.00035, tsMs: i * 10000 });
  const buckets = corridorBuckets(pts, 120000);
  assert.equal(buckets.length, 5, `5 buckets over 10 min (got ${buckets.length})`);
  assert.deepEqual(buckets.map(b => b.startMs), [0, 120000, 240000, 360000, 480000]);
  for (const b of buckets) {
    for (const p of b.pts) assert.ok(p.tsMs >= b.startMs && p.tsMs < b.startMs + 120000, 'walk pts inside bucket range');
  }
}

// Array-form points [lat, lon, alt, tsSec] bucket identically.
{
  const pts = [];
  for (let i = 0; i < 60; i++) pts.push([30, 77.6 + i * 0.00035, 1200, 1700000000 + i * 10]);
  const buckets = corridorBuckets(pts, 120000);
  const expectStart0 = Math.floor(1700000000000 / 120000) * 120000;
  assert.equal(buckets[0].startMs, expectStart0);
  // 590 s span starting 80 s into a bucket touches 6 buckets.
  assert.equal(buckets.length, 6);
}

// Decimation: dense input collapses to >=~250 m walk spacing, count << input.
{
  const pts = [];
  for (let i = 0; i < 600; i++) pts.push({ lat: 30 + i * 0.00001, lon: 77.6 + i * 0.0001, tsMs: i * 1000 });
  const buckets = corridorBuckets(pts, 120000);
  const walk = buckets.flatMap(b => b.pts);
  assert.ok(walk.length < 60, `decimated walk ${walk.length} << 600 input`);
  for (let i = 1; i < walk.length; i++) {
    const d = distMeters(walk[i - 1].lat, walk[i - 1].lon, walk[i].lat, walk[i].lon);
    assert.ok(d >= 250, `walk spacing >=250m (got ${d.toFixed(0)}m at ${i})`);
  }
}

// No timestamps: single bucket, startMs null, points preserved.
{
  const pts = [{ lat: 30, lon: 77.6 }, { lat: 30.01, lon: 77.61 }, { lat: 30.02, lon: 77.62 }];
  const buckets = corridorBuckets(pts);
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].startMs, null);
  assert.ok(buckets[0].pts.length >= 2);
}

// Tight circling (radius ~120 m): the 400 m walk yields ~1 point for the
// whole track, but buckets must still span the full time range (empty
// buckets are ready by definition - their tiles ride on neighbours' pads).
{
  const pts = [];
  for (let i = 0; i < 720; i++) {
    const a = i * (18 * Math.PI / 180);
    pts.push({
      lat: 30 + (120 * Math.cos(a)) / 111320,
      lon: 77.6 + (120 * Math.sin(a)) / (111320 * Math.cos(30 * Math.PI / 180)),
      tsMs: i * 1000,
    });
  }
  const buckets = corridorBuckets(pts, 120000);
  assert.equal(buckets.length, 6, `tight circle spans 6 buckets (got ${buckets.length})`);
  assert.deepEqual(buckets.map(b => b.startMs), [0, 120000, 240000, 360000, 480000, 600000]);
}

console.log('unit-s3d-corridor: all assertions passed');
