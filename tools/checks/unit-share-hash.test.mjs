import assert from 'node:assert/strict';
import { encodeShareState, decodeShareState, SHARE_DEFAULTS, normalizeShareOptions } from '../../js/navigation.js';

function roundTrip(state, opts = SHARE_DEFAULTS) {
  const hash = encodeShareState(state, opts);
  assert.ok(hash.startsWith('#s='));
  return decodeShareState(hash);
}

{
  const state = {
    lat: 31.1048, lon: 77.1734, zoom: 12,
    addr: 'abc123',
    view: 'sat3d',
    replay: { ts: 1718900000, range: 2, cam: 'cc', comp: 'task-1', speed: 50 },
    cine: { on: true, shot: 'orbit' },
    layers: { base: 'satellite', overlays: ['atmosphere', 'task', 'radio', 'windFlow'] },
    track: { visible: true, vario: false, window: '43200' },
    comp: { id: 'abc123' },
    radio: { uuid: 'st-1', name: 'Test FM', url: 'https://example.com/stream', playing: true }
  };
  const out = roundTrip(state);
  assert.equal(out.v, 1);
  assert.equal(out.lat, 31.1048);
  assert.equal(out.lon, 77.1734);
  assert.equal(out.zoom, 12);
  assert.equal(out.addr, 'abc123');
  assert.equal(out.view, 'sat3d');
  assert.deepEqual(out.replay, { ts: 1718900000, range: 2, cam: 'cc', comp: 'task-1', speed: 50 });
  assert.deepEqual(out.cine, { on: true, shot: 'orbit' });
  assert.equal(out.layers.base, 'satellite');
  assert.deepEqual(out.layers.overlays, ['atmosphere', 'windFlow', 'task', 'radio']); // canonical order
  assert.deepEqual(out.track, { visible: true, vario: false, window: '43200' });
  assert.deepEqual(out.comp, { id: 'abc123' });
  assert.deepEqual(out.radio, { uuid: 'st-1', name: 'Test FM', url: 'https://example.com/stream', playing: true });
}

{
  const state = {
    lat: 1, lon: 2, zoom: 5, addr: 'x', view: 'osm',
    replay: { ts: 10, range: 0, cam: '' },
    cine: { on: true },
    layers: { base: 'osm', overlays: ['atmosphere'] },
    radio: { uuid: 'r', name: 'N', url: 'u', playing: true }
  };
  const opts = { position: true, aircraft: false, replay: false, cine: false, layers: false, track: false, comp: false, radio: false };
  const out = roundTrip(state, opts);
  assert.equal(out.addr, undefined);
  assert.equal(out.replay, undefined);
  assert.equal(out.cine, undefined);
  assert.equal(out.layers, undefined);
  assert.equal(out.radio, undefined);
  assert.equal(out.lat, 1);
  assert.equal(out.view, 'osm');
}

{
  // radio not playing => omitted
  const out = roundTrip({ radio: { uuid: 'r', name: 'N', url: 'u', playing: false } }, SHARE_DEFAULTS);
  assert.equal(out.radio, undefined);
}

{
  assert.equal(decodeShareState('#abc,1,2'), null);
  assert.equal(decodeShareState('garbage'), null);
  assert.equal(decodeShareState('#s=!!!'), null);
}

{
  const n = normalizeShareOptions({ position: false, nope: true });
  assert.equal(n.position, false);
  assert.equal(n.aircraft, true);
  assert.equal(n.radio, true);
}

console.log('unit-share-hash: ok');
