#!/usr/bin/env node
// Unit tests for the export composite framing (js/export.js): the cover crop
// that fills a chosen output size from the map canvas, centred on the subject.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const { exportCropRect } = await import('file://' + resolve(repo, 'js', 'export.js'));

// 16:9 from a wide canvas: full width, vertically centred by default.
{
  const c = exportCropRect(1600, 900, 1280, 720);
  assert.deepEqual(c, { sx: 0, sy: 0, sw: 1600, sh: 900 }, 'same aspect keeps the whole canvas');
  const c2 = exportCropRect(1600, 1200, 1280, 720);
  assert.equal(c2.sw, 1600, 'wide target keeps full width');
  assert.equal(Math.round(c2.sh), 900, 'and crops the height to the aspect');
  assert.equal(Math.round(c2.sy), 150, 'centred vertically');
}

// 9:16 portrait from a landscape canvas: height-limited, narrow slice.
{
  const c = exportCropRect(1600, 900, 720, 1280);
  assert.equal(c.sh, 900, 'portrait target keeps full height');
  assert.equal(Math.round(c.sw), Math.round(900 * 720 / 1280), 'width follows the aspect');
  assert.equal(Math.round(c.sx), Math.round((1600 - 900 * 720 / 1280) / 2), 'centred horizontally');
}

// Focus centring: the subject lands mid-frame...
{
  const c = exportCropRect(1600, 900, 720, 1280, 400, 450);
  assert.equal(Math.round(c.sx + c.sw / 2), 400, 'crop centred on the focus x');
  assert.equal(Math.round(c.sy + c.sh / 2), 450, 'crop centred on the focus y');
}
// ...and clamps at the edges instead of leaving the canvas.
{
  const c = exportCropRect(1600, 900, 720, 1280, 0, 0);
  assert.equal(c.sx, 0, 'left edge clamps');
  assert.equal(c.sy, 0, 'top edge clamps');
  const c2 = exportCropRect(1600, 900, 720, 1280, 1600, 900);
  assert.ok(Math.abs(c2.sx + c2.sw - 1600) < 1e-6, 'right edge clamps');
  assert.ok(Math.abs(c2.sy + c2.sh - 900) < 1e-6, 'bottom edge clamps');
}

// Degenerate inputs never produce a zero/NaN rect (drawImage would throw).
{
  for (const c of [exportCropRect(0, 0, 0, 0), exportCropRect(NaN, 100, 720, 1280), exportCropRect(100, 100, 0, 0, NaN, NaN)]) {
    assert.ok(c.sw > 0 && c.sh > 0 && Number.isFinite(c.sx) && Number.isFinite(c.sy), 'sane rect');
  }
}

console.log('unit-export: OK');
