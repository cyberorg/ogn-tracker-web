#!/usr/bin/env node
// Unit tests for APRS packet type resolution (parseAprsLine + getResolvedType).
// Regression cover for the Dec 2026 glider<->powered flip: Flymaster stamps
// id05 (glider) while SafeSky stamps id20 (powered) for the same device
// (3D04B3), and newest-packet-wins dedupe made the marker flip every poll.
// app.js is not node-importable (window at module scope), so the functions
// under test are extracted by source markers - the same pattern ctx-check.mjs
// and defs-check.mjs use for app.js.
// Usage: node unit-aprs-type.test.mjs [app-repo-path]  (default: this repo's root)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const src = readFileSync(resolve(repo, 'js', 'app.js'), 'utf8');

function sliceBetween(startMarker, endMarker, what) {
  const i = src.indexOf(startMarker);
  const j = src.indexOf(endMarker, i + 1);
  assert.ok(i > -1 && j > i, `cannot locate ${what} in js/app.js (markers: "${startMarker}" .. "${endMarker}")`);
  return src.slice(i, j);
}

const parseSrc = sliceBetween('function parseAprsLine(line, timestampMs) {', 'const BIRCOM_TYPE = 20;', 'parseAprsLine');
const ognTypesSrc = sliceBetween('const OGN_TYPES = {', 'const TYPE_COLORS = {', 'OGN_TYPES');
const resolvedSrc = sliceBetween('function getResolvedType(a) {', 'function typeName(a) {', 'getResolvedType');

const OGN_TYPES = new Function(ognTypesSrc + '\nreturn OGN_TYPES;')();
const { parseAprsLine, getResolvedType } = new Function(
  'parseAprsWeather', 'getDisplayStatus', 'OGN_TYPES',
  parseSrc + '\n' + resolvedSrc + '\nreturn { parseAprsLine, getResolvedType };'
)(() => null, () => '', OGN_TYPES);

const parse = (line) => {
  const a = parseAprsLine(line, 1798638045000);
  assert.ok(a, 'packet should parse: ' + line.slice(0, 60));
  return a;
};

// --- The two real-world 3D04B3 packets must agree (the flip regression) ---
const flymaster = "ICA3D04B3>OGFLR,qAS,dl4mea-8:/134144h4814.73N/01135.68E'253/082/A=002130 !W20! id053D04B3 -930fpm +0.0rot 18.2dB +5.8kHz gps1x2";
const safeSky = "ICA3D04B3>OGNSKY,qAS,SafeSky:/134047h4815.24N/01137.46E'232/087/A=002582 !W21! id203D04B3 -003fpm gps2x3";
{
  const pFly = parse(flymaster);
  const pSky = parse(safeSky);
  assert.equal(pFly.type, 1, 'Flymaster id05 + glider symbol -> glider');
  assert.equal(pFly.typeFromSafeSky, false, 'Flymaster packet is not SafeSky');
  assert.equal(pSky.type, 1, 'SafeSky id20 + glider symbol -> symbol wins (was 8, the flip)');
  assert.equal(pSky.typeFromSafeSky, true, 'SafeSky packet is flagged');
  assert.equal(pFly.type, pSky.type, 'both feeds resolve to the same type');
  assert.equal(getResolvedType(pFly), 1);
  assert.equal(getResolvedType(pSky), 1, 'resolved type is stable across feeds');
}

// --- SafeSky demotion below a curated DDB type ---
assert.equal(getResolvedType({ type: 1, typeFromSafeSky: true, ddbAircraftType: '8' }), 8,
  'DDB outranks SafeSky-derived type');
assert.equal(getResolvedType({ type: 1, typeFromSafeSky: true }), 1,
  'SafeSky type stands when DDB has nothing');
assert.equal(getResolvedType({ type: 8, ddbAircraftType: '1' }), 8,
  'non-SafeSky packet keeps packet-over-DDB precedence');
assert.equal(getResolvedType({ type: 0, ddbAircraftType: '4' }), 4, 'DDB fallback unchanged');
assert.equal(getResolvedType({ type: 21 }), 21, 'vehicle type unchanged');

// --- Symbol rule is narrow: only the glider/powered family flips ---
{
  // Non-SafeSky powered: id byte and symbol agree.
  const powered = parse("ICAABCDEF>OGNRAD,qAS,Y:/134144h4814.73N/01135.68E^253/082/A=002130 id20ABCDEF");
  assert.equal(powered.type, 8, 'id20 + ^ -> powered');
  assert.equal(powered.typeFromSafeSky, false);
  // Mirror case: glider id byte with a powered symbol -> symbol wins.
  const mirrored = parse("ICAABCDEF>OGFLR,qAS,dl4mea-8:/134144h4814.73N/01135.68E^253/082/A=002130 id05ABCDEF");
  assert.equal(mirrored.type, 8, 'id05 + ^ -> powered (symmetric rule)');
}
{
  // Towplane: shares the "'" symbol, must keep its id-byte type.
  const tow = parse("ICAABCDEF>OGNRAD,qAS,Y:/134144h4814.73N/01135.68E'253/082/A=002130 id08ABCDEF");
  assert.equal(tow.type, 2, 'towplane id08 + \' stays towplane');
  // SafeSky hang glider: type-correct id byte, generic "'" symbol.
  const hang = parse("ICAABCDEF>OGNSKY,qAS,SafeSky:/134144h4814.73N/01135.68E'253/082/A=002130 id18ABCDEF");
  assert.equal(hang.type, 6, 'SafeSky hang glider id18 + \' stays hang glider');
  assert.equal(hang.typeFromSafeSky, true);
  // Drone: also uses "'".
  const drone = parse("ICAABCDEF>OGNRAD,qAS,Y:/134144h4814.73N/01135.68E'253/082/A=002130 id34ABCDEF");
  assert.equal(drone.type, 13, 'drone id34 + \' stays drone');
  // Paraglider: id byte 7 wins over either symbol.
  const paraG = parse("ICAABCDEF>OGNRAD,qAS,Y:/134144h4814.73N/01135.68Eg253/082/A=002130 id1cABCDEF");
  assert.equal(paraG.type, 7, 'paraglider id1c + g -> paraglider');
  const paraQ = parse("ICAABCDEF>OGNRAD,qAS,Y:/134144h4814.73N/01135.68E'253/082/A=002130 id1cABCDEF");
  assert.equal(paraQ.type, 7, 'paraglider id1c + \' stays paraglider (outside family)');
}

// --- Special cases untouched ---
{
  // FNT7 paraglider override (id byte 15 + FNT7 token).
  const fnt7 = parse("ICAABCDEF>OGNFNT,qAS,X:/134144h4814.73N/01135.68E'253/082/A=002130 FNT7A id3fABCDEF");
  assert.equal(fnt7.type, 7, 'FNT7 override -> paraglider');
  // OGADSB ultralight override (id byte 0x1c -> type 7, + OGADSB relay).
  const adsb = parse("ICAABCDEF>OGADSB,qAS,Y:/134144h4814.73N/01135.68E^253/082/A=002130 id1cABCDEF");
  assert.equal(adsb.type, 16, 'OGADSB override -> ultralight');
  // FNT72 vehicle status.
  const veh = parse("ICAABCDEF>OGNFNT,qAS,X:/134144h4814.73N/01135.68E'253/082/A=002130 FNT72 id05ABCDEF");
  assert.equal(veh.type, 21, 'FNT72 -> vehicle');
  // Station symbols keep priority over the id byte.
  const station = parse("ICAABCDEF>OGNRAD,qAS,Y:/134144h4814.73N/01135.68E_253/082/A=002130 id05ABCDEF");
  assert.equal(station.type, 15, 'station symbol -> station');
}

// --- Symbol-only fallback (no id field) unchanged ---
{
  const noId = parse("OGNRAD>ABCDEF,qAS,Y:/134144h4814.73N/01135.68E'253/082/A=002130");
  assert.equal(noId.type, 1, 'glider symbol without id field -> glider');
  assert.equal(noId.typeFromSafeSky, false);
}

console.log('unit-aprs-type: all assertions passed');