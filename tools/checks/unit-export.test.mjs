#!/usr/bin/env node
// Unit tests for the export composite framing (js/export.js): the cover crop
// that fills a chosen output size from the map canvas, centred on the subject.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const { exportCropRect, captureEndReached, trackPointTsMs, renderVarioSamples, varioSampleAudible } = await import('file://' + resolve(repo, 'js', 'export.js'));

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


// trackPointTsMs: array points carry epoch seconds in slot 3; object points
// carry tsMs or ts (seconds).
{
  assert.equal(trackPointTsMs([0, 0, 0, 1797798155]), 1797798155000, 'array seconds -> ms');
  assert.equal(trackPointTsMs({ tsMs: 123 }), 123, 'object tsMs');
  assert.equal(trackPointTsMs({ ts: 45 }), 45000, 'object ts seconds -> ms');
  assert.equal(trackPointTsMs({}), null, 'no ts -> null');
  assert.equal(trackPointTsMs(null), null, 'null pt -> null');
  assert.equal(trackPointTsMs([0, 0, 0]), null, 'short array -> null');
}

// captureEndReached: crossing-based detection (a tolerance band is jumped
// straight over at 50x - this is the regression it guards).
{
  const START = 1_000_000, END = START + 9_060_000; // 2.52 h track
  // Mid-track: never fires.
  assert.equal(captureEndReached(START, START + 60_000, END, 1, START), false, 'mid-track forward');
  assert.equal(captureEndReached(null, START + 60_000, END, 1, START), false, 'first sample mid-track');
  // Forward crossing in one 50x step (12.5 s of content): fires.
  assert.equal(captureEndReached(END - 20_000, END - 7_500, END, 1, START), false, 'before crossing');
  assert.equal(captureEndReached(END - 7_500, END + 5_000, END, 1, START), true, 'crossing step fires');
  assert.equal(captureEndReached(null, END, END, 1, START), true, 'exact end, first sample');
  // Wrap: playhead jumps to window start without ever reading >= end.
  assert.equal(captureEndReached(END - 7_500, START, END, 1, START), true, 'wrap to start fires');
  assert.equal(captureEndReached(END - 7_500, START + 25_000, END, 1, START), true, 'late wrap detection (prev within 10 min of end)');
  assert.equal(captureEndReached(END - 600_001, START + 25_000, END, 1, START), false, 'backward jump far from end is not a wrap');
  assert.equal(captureEndReached(END - 600_000, START + 25_000, END, 1, START), true, 'prev exactly 10 min before end counts');
  // Scrubbing backwards mid-track does not stop capture.
  assert.equal(captureEndReached(START + 3_600_000, START + 3_000_000, END, 1, START), false, 'mid-track scrub back');
  // Degenerate inputs.
  assert.equal(captureEndReached(0, NaN, END, 1, START), false, 'NaN ts');
  assert.equal(captureEndReached(0, START, NaN, 1, START), false, 'NaN end');
  assert.equal(captureEndReached(END - 7_500, START, END, 1, null), false, 'wrap needs the far edge');
  // Reverse playback: end is the track start; wrap lands on the window end.
  const REND = START;
  assert.equal(captureEndReached(START + 60_000, START + 7_500, REND, -1, END), false, 'reverse before crossing');
  assert.equal(captureEndReached(START + 7_500, START - 5_000, REND, -1, END), true, 'reverse crossing fires');
  assert.equal(captureEndReached(START + 7_500, END, REND, -1, END), true, 'reverse wrap fires');
  assert.equal(captureEndReached(START + 3_600_000, START + 3_700_000, REND, -1, END), false, 'reverse scrub forward mid-track');
  // Threaded simulation at 50x (250 ms frames = 12.5 s steps) from end-20s:
  // must fire on the crossing step, not drift into a second loop.
  {
    let prev = null, ts = END - 20_000, firedAt = null;
    for (let i = 0; i < 10 && firedAt === null; i++) {
      if (captureEndReached(prev, ts, END, 1, START)) firedAt = ts;
      prev = ts;
      ts += 12_500;
      if (ts > END) ts = START; // replay wrap
    }
    assert.ok(firedAt !== null, '50x simulation fires');
    assert.ok(firedAt >= END || firedAt === START, 'fires at crossing/wrap, not early: ' + firedAt);
  }
}


// renderVarioSamples: pure vario synthesis shared with the live HUD profiles.
{
  const SR = 44100;
  const seg = (from, to, climb) => {
    const out = [];
    for (let t = from; t <= to; t += 0.1) out.push({ tsSec: Math.round(t * 10) / 10, climb });
    return out;
  };
  const anyIn = (data, aSec, bSec) => {
    let peak = 0;
    for (let i = Math.floor(aSec * SR); i < Math.min(data.length, Math.floor(bSec * SR)); i++) peak = Math.max(peak, Math.abs(data[i]));
    return peak;
  };
  // Climb beeps in lift, silence in glide, sink ticks in sink.
  const data = await renderVarioSamples([...seg(0, 0.9, 3), ...seg(1, 1.9, 0), ...seg(2, 2.9, -2), { tsSec: 3, climb: -2 }], SR);
  assert.ok(data instanceof Float32Array, 'renders Float32Array');
  assert.equal(data.length, Math.ceil((3 + 1 / 30) * SR), 'length covers last sample + frame');
  const climbPeak = anyIn(data, 0, 0.9);
  assert.ok(climbPeak > 0.2 && climbPeak <= 0.41, 'climb beeps audible, bounded by profile volume: ' + climbPeak);
  assert.equal(anyIn(data, 1.2, 1.9), 0, 'glide is silent');
  assert.ok(anyIn(data, 2, 3) > 0.05, 'sink ticks present');
  let peakAll = 0;
  for (const v of data) peakAll = Math.max(peakAll, Math.abs(v));
  assert.ok(peakAll <= 0.41, 'never exceeds beep volume: ' + peakAll);
  // All-zero climb -> digital silence; sinkOn:false kills sink ticks.
  const silent = await renderVarioSamples(seg(0, 1, 0), SR);
  assert.ok(silent.every(v => v === 0), 'zero climb is silent');
  const noSink = await renderVarioSamples(seg(0, 1, -2), SR, { sinkOn: false });
  assert.ok(noSink.every(v => v === 0), 'sinkOn:false silences sink');
  // Per-sample gating: the exported track matches the live beeper spans —
  // vario on at <=5x beeps, vario off is silent, slow-mo spans beep even at
  // a 50x selected speed, plain >5x spans stay silent.
  const gated = (from, to, extra) => {
    const out = [];
    for (let t = from; t <= to; t += 0.1) out.push({ tsSec: Math.round(t * 10) / 10, climb: 3, ...extra });
    return out;
  };
  const gdata = await renderVarioSamples([
    ...gated(0, 0.9, { on: true, slomo: 0, speed: 2 }),
    ...gated(1, 1.9, { on: false, slomo: 0, speed: 2 }),
    ...gated(2, 2.9, { on: true, slomo: 1, speed: 50 }),
    ...gated(3, 3.9, { on: true, slomo: 0, speed: 50 }),
    { tsSec: 4, climb: 3, on: true, slomo: 0, speed: 50 },
  ], SR);
  assert.ok(anyIn(gdata, 0, 0.9) > 0.2, 'vario on at <=5x beeps');
  assert.equal(anyIn(gdata, 1.4, 1.9), 0, 'vario off span silent');
  assert.ok(anyIn(gdata, 2, 2.9) > 0.2, 'slow-mo span beeps even at 50x selected');
  assert.equal(anyIn(gdata, 3.4, 3.9), 0, 'plain >5x span silent');
  assert.equal(varioSampleAudible({ on: false, slomo: 1, speed: 50 }), true, 'slomo wins over vario off');
  assert.equal(varioSampleAudible({ on: true, slomo: 0.5, speed: 50 }), true, 'slomo factor >0 audible');
  assert.equal(varioSampleAudible({ on: false, slomo: 0, speed: 50 }), false, 'no slomo, vario off, >5x silent');
  assert.equal(varioSampleAudible({ climb: 3 }), true, 'flagless sample audible (back-compat)');
  // Per-sample sink flag: sink ticks only where the sample sink state is on.
  const sdata = await renderVarioSamples([
    ...seg(0, 0.9, -2).map(e => ({ ...e, on: true, sink: true })),
    ...seg(1, 1.9, -2).map(e => ({ ...e, on: true, sink: false })),
    { tsSec: 2, climb: -2, on: true, sink: false },
  ], SR);
  assert.ok(anyIn(sdata, 0, 0.9) > 0.05, 'sink ticks when sample sink on');
  assert.equal(anyIn(sdata, 1.4, 1.9), 0, 'sink silent when sample sink off');
  // Degenerate input.
  assert.equal(await renderVarioSamples([], SR), null, 'empty -> null');
  assert.equal(await renderVarioSamples([{ tsSec: 0, climb: 3 }], SR), null, 'single sample -> null');
  assert.equal(await renderVarioSamples(null, SR), null, 'null -> null');
}

console.log('unit-export: OK');
