import assert from 'node:assert/strict';
import { encodeShareState, decodeShareState, buildExtendedHash, parseExtendedHash, SHARE_DEFAULTS, normalizeShareOptions } from '../../js/navigation.js';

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

{
  // Aircraft type filter is its own share option (default on): with App
  // settings off, only tps rides along; with both off it is omitted; with
  // settings on the full block is kept (back-compat with pre-types links).
  assert.equal(SHARE_DEFAULTS.types, true);
  const off = { position: true, aircraft: false, replay: false, cine: false, layers: false, track: false, comp: false, radio: false, settings: false };
  const state = { lat: 1, lon: 2, zoom: 5, view: 'osm', settings: { tps: ['glider', 'pg'], u: { a: 'ft' }, mw: '900' } };
  assert.deepEqual(roundTrip(state, { ...off, types: true }).settings, { tps: ['glider', 'pg'] });
  assert.equal(roundTrip(state, { ...off, types: false }).settings, undefined);
  assert.deepEqual(roundTrip(state, { ...off, types: true, settings: true }).settings, state.settings);
  // Extended-hash form carries the same types-only block.
  const parsed = parseExtendedHash(buildExtendedHash(state, { ...off, types: true }));
  assert.deepEqual(parsed.settings, { tps: ['glider', 'pg'] });
}

{
  // Groups travel ONLY in server short links: the compact (#s=) and extended
  // hash encoders must never contain group/member data, even when the state
  // carries a groups block (buildShareState includes it for share_put).
  assert.equal(SHARE_DEFAULTS.groups, false, 'groups are opt-in for short links');
  const state = {
    lat: 1, lon: 2, zoom: 5, view: 'osm',
    groups: [{ name: 'Race Team', color: '#abcdef', notify: true, members: ['aa0001', 'bircom:node42'] }],
  };
  const compact = encodeShareState(state, SHARE_DEFAULTS);
  assert.equal(decodeShareState(compact).groups, undefined, 'compact hash carries no groups');
  assert.equal(compact.includes('aa0001'), false);
  const extended = buildExtendedHash(state, SHARE_DEFAULTS);
  assert.equal(extended.includes('aa0001'), false, 'extended hash carries no group members');
  assert.equal(extended.includes('Race'), false, 'extended hash carries no group names');
  assert.equal(parseExtendedHash(extended).groups, undefined);
}

console.log('unit-share-hash: ok');
