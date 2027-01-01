#!/usr/bin/env node
// Unit tests for live-track append dedupe and 2D leg reveal overlap handling.
// markers.js / tracks.js are dynamic-imported after minimal browser globals are
// stubbed; the tested helpers are pure and do not touch DOM/map state.
// Usage: node unit-live-track.test.mjs [app-repo-path]  (default: repo root)
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const markers = await import('file://' + resolve(repo, 'js', 'markers.js'));
const { liveTrackFixTs, liveTrackFixIsDuplicate } = markers;

// --- 1) Consecutive 1 Hz fixes must all append ---
{
  let recvMs = 1700000000000;
  let lat = 32, lon = 76;
  const pts = [];
  for (let i = 0; i < 5; i++) {
    recvMs += 1000;
    lat += 0.0001;
    const ts = liveTrackFixTs(recvMs);
    if (!liveTrackFixIsDuplicate(pts[pts.length - 1], lat, lon, ts)) pts.push([lat, lon, 1000, ts]);
  }
  assert.equal(pts.length, 5, 'five 1 Hz fixes append');
  // Same fix re-delivered from another relay a few ms later is a duplicate.
  const last = pts[pts.length - 1];
  assert.equal(liveTrackFixIsDuplicate(last, lat, lon, liveTrackFixTs(1700000005000 + 10)), true, 'redelivery is duplicate');
  // A real fix one second later at the same position is still accepted.
  assert.equal(liveTrackFixIsDuplicate(last, lat, lon, liveTrackFixTs(1700000006000)), false, 'same pos next second accepted');
  // Different position inside the same second is accepted (fractional timestamps).
  assert.equal(liveTrackFixIsDuplicate([32, 76, 1000, 1000.1], 32.0002, 76, 1000.6), false, 'sub-second move accepted');
}

// --- 2) revealTrackLeg finalizes the previous animated head on overlap ---
{
  let now = 0;
  let rafId = 0;
  const rafs = new Map();
  globalThis.L = { latLng: (lat, lng) => ({ lat, lng }) };
  globalThis.performance = { now: () => now };
  globalThis.requestAnimationFrame = cb => { const id = ++rafId; rafs.set(id, cb); return id; };
  globalThis.cancelAnimationFrame = id => { rafs.delete(id); };
  const tracks = await import('file://' + resolve(repo, 'js', 'tracks.js'));
  tracks.initTracks({ varioTrackMode: () => false });
  const lls = [{ lat: 0, lng: 0 }];
  const poly = {
    getLatLngs: () => lls,
    addLatLng: p => { lls.push(p); },
    spliceLatLngs: (i, del, ...items) => { lls.splice(i, del, ...items); },
  };
  const entry = { layer: poly };
  assert.equal(tracks.revealTrackLeg(entry, [0, 0.001], 1000), true, 'first leg starts');
  now = 500;
  const first = [...rafs.entries()][0];
  rafs.delete(first[0]);
  first[1](now);
  assert.ok(Math.abs(lls[lls.length - 1].lng - 0.0005) < 1e-9, 'mid-animation head is interpolated');
  // New fix before previous leg finishes: previous real target must be kept.
  assert.equal(tracks.revealTrackLeg(entry, [0, 0.002], 1000), true, 'second leg starts');
  assert.ok(Math.abs(lls[1].lng - 0.001) < 1e-9, 'previous fix finalized to its real target');
  now = 1600;
  while (rafs.size) {
    const kv = [...rafs.entries()][0];
    rafs.delete(kv[0]);
    kv[1](now);
  }
  const out = lls.map(p => Number(p.lng.toFixed(4)));
  assert.deepEqual(out, [0, 0.001, 0.002], 'track preserves both real fixes');
}

console.log('live track append dedupe + reveal overlap: all assertions passed');
