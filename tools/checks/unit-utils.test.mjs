// Unit tests for the pure text helpers in utils.js.
import assert from 'node:assert/strict';
import { esc, NAME_COLLATOR, HMS_FORMAT, cleanName, extractStreamName, cleanAlertStatus, reanchorAxis, reanchorPanelPos } from '../../js/utils.js';

console.log('== unit tests (text utils) ==');

// HTML escaping covers every special character and nullish input.
assert.equal(esc('a&b<c>"d\''), 'a&amp;b&lt;c&gt;&quot;d&#39;');
assert.equal(esc(null), '');
assert.equal(esc(undefined), '');
assert.equal(esc(0), '0');
assert.equal(esc('plain'), 'plain');

// Names: whitespace folded, control/replacement characters rejected.
assert.equal(cleanName('  Foo\t Bar  '), 'Foo Bar');
assert.equal(cleanName('Ivan\tAnissimov'), 'Ivan Anissimov');
assert.equal(cleanName('bad\u0001name'), '');
assert.equal(cleanName('bad\uFFFDname'), '');
assert.equal(cleanName(''), '');
assert.equal(cleanName(null), '');

// The APRS Name="..." field wins; it is cleaned like any other name.
assert.equal(extractStreamName('id1abc Name="Foo  Bar" other'), 'Foo Bar');
assert.equal(extractStreamName('no name field'), '');
assert.equal(extractStreamName('Name="bad\u0002name"'), '');

// Alert status keeps only the part before the first colon.
assert.equal(cleanAlertStatus('Emergency: engine out'), 'Emergency');
assert.equal(cleanAlertStatus('  Landed well  '), 'Landed well');
assert.equal(cleanAlertStatus(null), '');

// Panel placement re-anchors from the closest edge across viewport changes.
assert.equal(reanchorAxis(300, 1000, 1600), 300, 'left-half offset keeps its left distance');
assert.equal(reanchorAxis(900, 1000, 1600), 1500, 'right-half offset keeps its right distance');
assert.equal(reanchorAxis(100, 1000, 400), 100, 'clamped when the new viewport is smaller than the offset');
assert.equal(reanchorAxis(50, 0, 1600), 50, 'legacy entry without a saved size stays absolute');
assert.equal(reanchorAxis(NaN, 1000, 1600), null, 'missing value resolves to null');
assert.deepEqual(reanchorPanelPos({ left: 900, top: 700, w: 1000, h: 800 }, 1600, 1200), { left: 1500, top: 1100 }, 'panel keeps its bottom-right offsets');
assert.deepEqual(reanchorPanelPos({ left: 20, top: 30 }, 1600, 1200), { left: 20, top: 30 }, 'legacy panel position is untouched');
assert.equal(reanchorPanelPos(null, 1600, 1200), null, 'no position, nothing to resolve');
// Panel-size-aware clamp (Dec 25 2026 stranded-HUD fix): with the panel size
// known, a stale wide-screen position must never resolve outside the current
// container — legacy absolute entries included (phone viewport 930px, HUD
// saved at left=1788 on a desktop window was parked off-screen).
assert.equal(reanchorAxis(1788, 0, 930, 124), 806, 'legacy absolute clamped to container minus panel');
assert.equal(reanchorAxis(1900, 1920, 930, 124), 806, 're-anchored right offset clamped to container minus panel');
assert.equal(reanchorAxis(100, 0, 930, 124), 100, 'in-range legacy offset untouched');
assert.deepEqual(reanchorPanelPos({ left: 1788, top: 690 }, 930, 698, 124, 150), { left: 806, top: 548 }, 'panel clamped inside smaller container');

// Shared formatters exist and behave.
assert.equal(NAME_COLLATOR.compare('a', 'A'), 0);
assert.equal(typeof HMS_FORMAT.format(new Date()), 'string');
