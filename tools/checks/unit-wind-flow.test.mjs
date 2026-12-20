// Unit tests for the pure Wind Flow grid helpers in wind-flow.js.
import assert from 'node:assert/strict';
import { windFlowSampleGrid, windFlowGridCoversBounds } from '../../js/wind-flow.js';

console.log('== unit tests (wind flow grid) ==');

// 3x3 grid: west=0, north=1, 0.5 deg steps, u increasing eastward, v zero.
const grid = {
  west: 0, north: 1, stepX: 0.5, stepY: 0.5, nx: 3, ny: 3,
  u: [0, 10, 20, 0, 10, 20, 0, 10, 20],
  v: [0, 0, 0, 0, 0, 0, 0, 0, 0],
};

// Corners and centre.
assert.deepEqual(windFlowSampleGrid(grid, 1, 0), [0, 0]);
assert.deepEqual(windFlowSampleGrid(grid, 1, 1), [20, 0]);
assert.deepEqual(windFlowSampleGrid(grid, 0, 0), [0, 0]);
assert.deepEqual(windFlowSampleGrid(grid, 0.5, 0.5), [10, 0]);
// Mid-cell bilinear interpolation: lat 0.75, lon 0.25 -> between 0 and 10.
assert.deepEqual(windFlowSampleGrid(grid, 0.75, 0.25), [5, 0]);
// Outside the grid (or no grid) reads null.
assert.equal(windFlowSampleGrid(grid, 2, 0), null);
assert.equal(windFlowSampleGrid(grid, 1, 2), null);
assert.equal(windFlowSampleGrid(null, 1, 0), null);

// Coverage: the grid's own bbox is covered, small overlaps are not.
const bbox = { south: 0, north: 1, west: 0, east: 1 };
assert.equal(windFlowGridCoversBounds(grid, bbox), true);
assert.equal(windFlowGridCoversBounds(grid, { south: 0, north: 1, west: 0.8, east: 2.8 }), false);
assert.equal(windFlowGridCoversBounds(grid, { south: 0, north: 1, west: 0.3, east: 1.3 }), true);
assert.equal(windFlowGridCoversBounds(grid, { south: 2, north: 3, west: 0, east: 1 }), false);
assert.equal(windFlowGridCoversBounds(null, bbox), false);
assert.equal(windFlowGridCoversBounds(grid, null), false);
