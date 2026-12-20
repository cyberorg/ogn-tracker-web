#!/usr/bin/env node
// Unit test for the compact multi-pilot track decoder. The encoder here mirrors
// ogn-proxy.php?tracks_bin=1 so a one-sided change fails this check.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeTrackTransport, decodeReplayTransport } from '../../js/track-transport.js';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
let failures = 0;
const ok = (name, cond, extra = '') => {
  if (cond) console.log(`ok    ${name}`);
  else { console.error(`FAIL  ${name} ${extra}`); failures++; }
};

const KEYFRAME = 32767, NO_FIX = -32768;
function encode(pilots) {
  const header = { v: 1, pilots: [] };
  const plane = [[], [], [], []];
  for (const p of pilots) {
    const kf = [];
    let lat = 0, lon = 0, alt = null, ts = 0;
    for (let i = 0; i < p.points.length; i++) {
      const [la, lo, al, t] = p.points[i];
      const laE5 = Math.round(la * 1e5), loE5 = Math.round(lo * 1e5);
      const alM = al == null ? null : Math.round(al);
      const tS = Math.round(t);
      const need = i === 0 || Math.abs(laE5 - lat) > 30000 || Math.abs(loE5 - lon) > 30000 ||
        Math.abs(tS - ts) > 30000 || (alM == null) !== (alt == null) || (alM != null && Math.abs(alM - alt) > 30000);
      if (need) {
        kf.push([i, laE5, loE5, alM, tS]);
        lat = laE5; lon = loE5; alt = alM; ts = tS;
        for (const a of plane) a.push(KEYFRAME);
      } else {
        plane[0].push(laE5 - lat);
        plane[1].push(loE5 - lon);
        plane[2].push(alM == null ? NO_FIX : alM - alt);
        plane[3].push(tS - ts);
        lat = laE5; lon = loE5; ts = tS;
        if (alM != null) alt = alM;
      }
    }
    header.pilots.push({ id: p.id, n: p.points.length, keyframes: kf });
  }
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32LE(h.length, 0);
  return Buffer.concat([len, h, ...plane.map(a => {
    const b = Buffer.alloc(a.length * 2);
    a.forEach((v, i) => b.writeInt16LE(v, i * 2));
    return b;
  })]);
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

const p1 = [
  [28.1574, -16.7349, 1200, 1796800000],
  [28.1576, -16.7347, 1210, 1796800005],
  [28.1580, -16.7340, null, 1796800015],
  [28.1582, -16.7338, 1220, 1796800020],
  [28.2000, -16.7000, 1300, 1796800200] // gap > 127s => keyframe
];
const p2 = [[1.5, 2.5, 0, 1796800000], [1.50001, 2.50002, -12, 1796800009]];
const out = decodeTrackTransport(encode([{ id: 'abc123', points: p1 }, { id: 'flymaster_1', points: p2 }]));
ok('two pilots decoded', out.size === 2);
const d1 = out.get('abc123');
ok('sample count preserved', d1.length === p1.length);
let exact = true;
for (let i = 0; i < p1.length; i++) {
  const [la, lo, al, t] = p1[i], [a, b, c, d] = d1[i];
  if (!near(a, la) || !near(b, lo) || c !== al || d !== t) exact = false;
}
ok('lat/lon/alt/ts round-trip incl. null and keyframe', exact, JSON.stringify(d1));
const d2 = out.get('flymaster_1');
ok('second pilot round-trips', d2.length === 2 && near(d2[1][2], -12) && d2[1][3] === 1796800009);

// Edge cases: empty track and a corrupted header must not throw on valid input.
const empty = decodeTrackTransport(encode([{ id: 'empty', points: [] }]));
ok('empty pilot decodes to empty array', empty.get('empty')?.length === 0);
let threw = false;
try { decodeTrackTransport(new Uint8Array([1, 2, 3])); } catch (_) { threw = true; }
ok('short buffer rejected', threw);

// Replay slice transport (?replay_bin=1): JSON header + absolute Int32 planes.
const NO_ALT32 = -2147483648;
function encodeReplay(ts, aircraft) {
  const header = { v: 1, ts, aircraft: aircraft.map(a => ({ id: a.id, label: a.label, type: a.type })) };
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32LE(h.length, 0);
  const planes = [[], [], [], []];
  for (const a of aircraft) {
    planes[0].push(Math.round(a.lat * 1e6));
    planes[1].push(Math.round(a.lon * 1e6));
    planes[2].push(a.alt == null ? NO_ALT32 : Math.round(a.alt));
    planes[3].push(Math.round(a.ts));
  }
  return Buffer.concat([len, h, ...planes.map(pl => {
    const b = Buffer.alloc(pl.length * 4);
    pl.forEach((v, i) => b.writeInt32LE(v, i * 4));
    return b;
  })]);
}
const rIn = [
  { id: 'aabbcc', label: 'Pilot One', type: 7, lat: 52.101333, lon: 20.9665, alt: 202, ts: 1796895287 },
  { id: 'ddeeff', label: 'Pilot Two', type: 1, lat: -16.7349, lon: 28.1574, alt: null, ts: 1796800000 }
];
const rOut = decodeReplayTransport(encodeReplay(1796895240, rIn));
ok('replay header ts', rOut.ts === 1796895240);
ok('replay aircraft count', rOut.aircraft.length === 2);
const r1 = rOut.aircraft[0], r2 = rOut.aircraft[1];
ok('replay fields round-trip', r1.id === 'aabbcc' && r1.label === 'Pilot One' && r1.type === 7 &&
  near(r1.lat, 52.101333) && near(r1.lon, 20.9665) && r1.alt === 202 && r1.ts === 1796895287, JSON.stringify(r1));
ok('replay null altitude + negative coords', r2.alt === null && near(r2.lat, -16.7349) && near(r2.lon, 28.1574), JSON.stringify(r2));
let rThrew = false;
try { decodeReplayTransport(new Uint8Array([1, 2, 3])); } catch (_) { rThrew = true; }
ok('replay short buffer rejected', rThrew);

if (failures) { console.error(`unit-track-transport: ${failures} failure(s)`); process.exit(1); }
console.log('unit-track-transport: OK');
