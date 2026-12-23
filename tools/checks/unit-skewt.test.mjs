// Unit tests for the Skew-T pure core (js/skewt.js): dew point from RH,
// profile building from a proxy day payload, parcel/cloudbase maths.
import assert from 'node:assert/strict';
import { dewPointFromRH, buildProfile, skewtParcel, skewtSnapTrigger, interpAt, interpWind, SKT_MODELS, SKT_LEVELS } from '../../js/skewt.js';

console.log('== unit tests (skew-t) ==');

// Models: Best match default, then GFS / ECMWF.
assert.deepEqual(SKT_MODELS.map(m => m.id), ['best_match', 'gfs_seamless', 'ecmwf_ifs025']);
assert.ok(SKT_LEVELS.includes(850) && SKT_LEVELS.includes(200) && SKT_LEVELS[0] > SKT_LEVELS[SKT_LEVELS.length - 1]);

// Dew point from RH (Magnus, same constants as app dewPointC).
assert.ok(Math.abs(dewPointFromRH(20, 50) - 9.3) < 0.2, `Td(20,50)=${dewPointFromRH(20, 50)}`);
assert.ok(Math.abs(dewPointFromRH(20, 100) - 20) < 0.01);
assert.equal(dewPointFromRH(20, 0), null);
assert.equal(dewPointFromRH(null, 50), null);

// buildProfile: levels at/below model elevation drop out (Bir ~2400 m:
// the 850 hPa height is underground), surface point comes first.
{
  const day = {
    elevation: 2400,
    surface: { t2: [18], d2: [10], ws10: [3], wd10: [270] },
    levels: [
      { p: 850, t: [14], rh: [60], z: [2100], ws: [6], wd: [280] },
      { p: 700, t: [8], rh: [40], z: [3200], ws: [8], wd: [290] },
      { p: 500, t: [-8], rh: [30], z: [5600], ws: [12], wd: [300] },
    ],
  };
  const prof = buildProfile(day, 0);
  assert.equal(prof[0].z, 2400);
  assert.equal(prof[0].t, 18);
  assert.equal(prof[0].d, 10);
  assert.deepEqual(prof.map(q => q.z), [2400, 3200, 5600]);
  assert.ok(Math.abs(prof[1].d - dewPointFromRH(8, 40)) < 1e-9);
  assert.ok(prof[0].p > 700 && prof[0].p < 800, `surface p ${prof[0].p}`);
  assert.equal(buildProfile(day, 5), null);
  assert.equal(buildProfile(null, 0), null);
}

// Blue day: parcel (+2) cools to ambient well below its LCL.
{
  const prof = [
    { z: 0, p: 1000, t: 20, d: 5, ws: 2, wd: 270 },
    { z: 1000, p: 850, t: 13.5, d: 0, ws: 3, wd: 270 },
    { z: 2000, p: 700, t: 7, d: -4, ws: 4, wd: 270 },
    { z: 3000, p: 600, t: 0.5, d: -9, ws: 5, wd: 270 },
  ];
  const cu = skewtParcel(prof);
  assert.equal(cu.cu, false);
  assert.ok(cu.dryTop > 500 && cu.dryTop < 750, `dryTop ${cu.dryTop}`);
  assert.ok(cu.base > cu.dryTop, `base ${cu.base} should be above dryTop (never reached)`);
}

// Cumulus day: steep low lapse rate keeps the parcel warmer to its LCL,
// then an inversion aloft caps it.
{
  const prof = [
    { z: 0, p: 1000, t: 20, d: 10, ws: 2, wd: 270 },
    { z: 500, p: 950, t: 13, d: 6, ws: 3, wd: 270 },
    { z: 1000, p: 900, t: 7.5, d: 3, ws: 4, wd: 270 },
    { z: 1500, p: 850, t: 2, d: 0, ws: 5, wd: 270 },
    { z: 2000, p: 800, t: -3, d: -3, ws: 6, wd: 270 },
    { z: 2500, p: 750, t: 3, d: -2, ws: 7, wd: 270 },
    { z: 3000, p: 700, t: 2, d: -5, ws: 8, wd: 270 },
  ];
  const cu = skewtParcel(prof);
  assert.equal(cu.cu, true, JSON.stringify(cu.path.slice(-3)));
  assert.ok(Math.abs(cu.base - 1500) < 125, `base ${cu.base}`);
  assert.ok(cu.top > cu.base && cu.top < 3000, `top ${cu.top}`);
  assert.equal(cu.capped, false);
  assert.ok(cu.path[0].t === 22 && cu.path[0].z === 0);
}

// Warmer trigger: each extra degree lifts the cloudbase and the top.
{
  const prof = [
    { z: 0, p: 1000, t: 20, d: 10, ws: 2, wd: 270 },
    { z: 500, p: 950, t: 13, d: 6, ws: 3, wd: 270 },
    { z: 1000, p: 900, t: 7.5, d: 3, ws: 4, wd: 270 },
    { z: 1500, p: 850, t: 2, d: 0, ws: 5, wd: 270 },
    { z: 2000, p: 800, t: -3, d: -3, ws: 6, wd: 270 },
    { z: 2500, p: 750, t: 3, d: -2, ws: 7, wd: 270 },
    { z: 3000, p: 700, t: 2, d: -5, ws: 8, wd: 270 },
  ];
  const cu1 = skewtParcel(prof, 1), cu2 = skewtParcel(prof, 2), cu3 = skewtParcel(prof, 3);
  assert.ok(cu3.base > cu2.base && cu2.base > cu1.base, `bases ${cu1.base} ${cu2.base} ${cu3.base}`);
  assert.ok(cu3.top > cu2.top && cu2.top > cu1.top, `tops ${cu1.top} ${cu2.top} ${cu3.top}`);
}

// Preset snap on release: near a preset snaps, elsewhere keeps the 0.1° value.
assert.equal(skewtSnapTrigger(2.1), 2);
assert.equal(skewtSnapTrigger(2.9), 3);
assert.equal(skewtSnapTrigger(2.6), 2.6);
assert.equal(skewtSnapTrigger(4.4), 4.4);
assert.equal(skewtSnapTrigger(0.97), 1);

// Capped: parcel still warmer than the air at the highest level.
{
  const prof = [
    { z: 0, p: 1000, t: 20, d: 10, ws: 2, wd: 270 },
    { z: 500, p: 950, t: 13, d: 6, ws: 3, wd: 270 },
    { z: 1000, p: 900, t: 7.5, d: 3, ws: 4, wd: 270 },
    { z: 1500, p: 850, t: 2, d: 0, ws: 5, wd: 270 },
    { z: 2000, p: 800, t: -3, d: -3, ws: 6, wd: 270 },
  ];
  const cu = skewtParcel(prof);
  assert.equal(cu.cu, true);
  assert.equal(cu.capped, true);
  assert.equal(cu.top, 2000);
}

// Interpolation: linear in height, clamps at the ends, null dew point gaps.
{
  const prof = [
    { z: 0, p: 1000, t: 20, d: 10, ws: 10, wd: 270 },
    { z: 1000, p: 850, t: 10, d: null, ws: 10, wd: 90 },
  ];
  assert.equal(interpAt(prof, 500, 't'), 15);
  assert.equal(interpAt(prof, -100, 't'), 20);
  assert.equal(interpAt(prof, 5000, 't'), 10);
  assert.equal(interpAt(prof, 500, 'd'), null);
  const mid = interpWind(prof, 500);
  assert.ok(mid.ws < 0.5, `opposite winds cancel, ws=${mid.ws}`);
}

console.log('skew-t unit tests passed');
