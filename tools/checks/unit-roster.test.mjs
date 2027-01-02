// Unit tests for the shared roster helper (js/roster.js): colour precedence,
// membership predicates, only-roster filtering, reverse-index rebuild.
import assert from 'node:assert/strict';

let caseSeq = 0;
async function freshRoster({ storage = {}, ctx: ctxOpts = {} } = {}) {
  const store = new Map(Object.entries(storage));
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  const mod = await import(`../../js/roster.js?case=${++caseSeq}`);
  const selectedTracks = ctxOpts.selectedTracks || new Map();
  const autoSelectedTracks = ctxOpts.autoSelectedTracks || new Set();
  const compSet = ctxOpts.compSet || new Set();
  mod.initRoster({
    selectedTracks: () => selectedTracks,
    autoSelectedTracks: () => autoSelectedTracks,
    compIsMember: addr => compSet.has(addr),
    liveAddressForms: ctxOpts.liveAddressForms,
  });
  return { mod, store, selectedTracks, autoSelectedTracks, compSet };
}

console.log('== unit tests (roster) ==');

// Stable colour: first-free palette assignment, persisted, identical across
// comp/group contexts (same function/map).
{
  const { mod } = await freshRoster();
  const c1 = mod.stableRosterColor('ABC123');
  assert.equal(mod.TRACK_COLORS.includes(c1), true);
  assert.equal(mod.stableRosterColor('abc123'), c1, 'same pilot, same stable colour');
  const c2 = mod.stableRosterColor('def456');
  assert.notEqual(c2, c1, 'second pilot gets the next free palette colour');
  assert.equal(mod.stableRosterColor(''), mod.TRACK_COLORS[0]);
}

// Precedence: custom > comp fleet > first coloured group (skipping a
// null-colour first group) > selected-track colour > stable random.
{
  const groups = [
    { id: 'g1', name: 'Randoms', color: null, notify: false, archived: false, members: ['aa0001'] },
    { id: 'g2', name: 'Blues', color: '#0000ff', notify: true, archived: false, members: ['aa0001', 'bb0002'] },
    { id: 'g3', name: 'Old', color: '#00ff00', notify: false, archived: true, members: ['cc0003'] },
  ];
  let version = 1;
  const { mod, selectedTracks, compSet } = await freshRoster({
    storage: { ogn_aircraft_colors_v1: JSON.stringify({ dd0004: '#123456' }) },
    ctx: { compSet: new Set(['ee0005', 'aa0001']) },
  });
  mod.setGroupProvider(() => ({ version, groups }));

  // Group fleet skipping the null-colour first group.
  assert.equal(mod.rosterMemberColor('aa0001'), '#0000ff', 'comp member without fleet set uses group fleet');
  assert.equal(mod.fleetColorFor('aa0001'), '#0000ff', 'first coloured group wins, null group skipped, archived ignored');
  assert.deepEqual(mod.groupIdsFor('aa0001'), ['g1', 'g2']);
  assert.equal(mod.isInAnyGroup('aa0001'), true);
  assert.equal(mod.inMultipleGroups('aa0001'), true);
  assert.equal(mod.inMultipleGroups('bb0002'), false);
  assert.equal(mod.isInAnyGroup('cc0003'), false, 'archived group membership is inactive');
  assert.equal(mod.notifyGroupMatch('aa0001'), true, 'g2 notify on');
  assert.equal(mod.notifyGroupMatch('bb0002'), true);
  assert.equal(mod.rosterMemberColor('bb0002'), '#0000ff', 'group fleet colour applies');

  // Custom override beats group fleet.
  mod.customAircraftColors.set('bb0002', '#ff0000');
  assert.equal(mod.rosterMemberColor('bb0002'), '#ff0000');

  // Comp fleet beats group fleet for comp members; non-members unaffected.
  assert.equal(mod.setCompFleetColor('#abcdef'), true);
  assert.equal(mod.rosterMemberColor('aa0001'), '#abcdef', 'comp fleet > group fleet');
  assert.equal(mod.rosterMemberColor('bb0002'), '#ff0000', 'custom still beats comp fleet');

  // Track colour beats stable when no fleet/custom applies.
  selectedTracks.set('ff0006', { color: '#fedcba' });
  groups.push({ id: 'g4', name: 'Plain', color: null, notify: false, archived: false, members: ['ff0006'] });
  version = 2;
  assert.equal(mod.rosterMemberColor('ff0006'), '#fedcba', 'selected-track colour > stable');
  mod.setCompFleetColor(null);
  assert.equal(mod.rosterMemberColor('aa0001'), '#0000ff', 'clearing comp fleet restores group fleet');

  // Reverse index rebuilds on version bump.
  groups[1].members = ['bb0002'];
  version = 3;
  assert.deepEqual(mod.groupIdsFor('aa0001'), ['g1'], 'index rebuilt after version bump');
  assert.equal(mod.notifyGroupMatch('aa0001'), false);

  // Keep-alive: comp member or any group member.
  assert.equal(mod.rosterKeepsAlive('aa0001'), true, 'group member kept alive');
  assert.equal(mod.rosterKeepsAlive('ee0005'), true, 'comp member kept alive');
  assert.equal(mod.rosterKeepsAlive('999999'), false);
}

// Long/non-hex canonical ids pass through whole (bircom:, fly…x, 8-hex).
{
  const groups = [{
    id: 'g1', name: 'Long', color: '#111111', notify: false, archived: false,
    members: ['bircom:node42', 'fly7197_746823x', 'aabbccdd'],
  }];
  const { mod } = await freshRoster({ ctx: { compSet: new Set() } });
  mod.setGroupProvider(() => ({ version: 1, groups }));
  assert.equal(mod.isInAnyGroup('BIRCOM:node42'), true);
  assert.equal(mod.isInAnyGroup('fly7197_746823x'), true);
  assert.equal(mod.isInAnyGroup('AABBCCDD'), true);
  assert.equal(mod.isInAnyGroup('bbccdd'), false, '8-hex id is not truncated to 6');
}

// Only-roster parsing + union-within-groups ANDed with comp.
{
  const groups = [
    { id: 'g1', name: 'One', color: null, notify: false, archived: false, members: ['aa0001'] },
    { id: 'g2', name: 'Two', color: null, notify: false, archived: false, members: ['bb0002'] },
  ];
  const { mod } = await freshRoster({ ctx: { compSet: new Set(['aa0001']) } });
  mod.setGroupProvider(() => ({ version: 1, groups }));
  const parsed = mod.parseOnlyRosterValues(['comp', 'group:g1', 'group:g2', 'para', 'group:']);
  assert.equal(parsed.comp, true);
  assert.deepEqual([...parsed.groupIds].sort(), ['g1', 'g2']);
  assert.equal(mod.passesOnlyRosters('aa0001', parsed), true, 'comp AND g1');
  assert.equal(mod.passesOnlyRosters('bb0002', parsed), false, 'in g2 but not comp');
  const groupsOnly = mod.parseOnlyRosterValues(['group:g1', 'group:g2']);
  assert.equal(mod.passesOnlyRosters('bb0002', groupsOnly), true, 'union within groups');
  assert.equal(mod.passesOnlyRosters('cc0003', groupsOnly), false);
  assert.equal(mod.passesOnlyRosters('cc0003', mod.parseOnlyRosterValues(['para'])), true, 'no roster restriction passes');
}

// Custom colour seeding: never overwrites an existing override; invalid
// colours rejected.
{
  const { mod } = await freshRoster({
    storage: { ogn_aircraft_colors_v1: JSON.stringify({ aa0001: '#111111' }) },
  });
  assert.equal(mod.seedCustomAircraftColor('aa0001', '#222222'), false);
  assert.equal(mod.customAircraftColors.get('aa0001'), '#111111');
  assert.equal(mod.seedCustomAircraftColor('bb0002', '#222222'), true);
  assert.equal(mod.seedCustomAircraftColor('cc0003', 'not-a-colour'), false);
  assert.equal(mod.aircraftColorOverride('bb0002'), '#222222');
}

// Alias forms: a member stored under the Flymaster fly-key form matches a
// lookup by the live CRC-hex form (and vice versa) via liveAddressForms.
{
  const groups = [{ id: 'g1', name: 'Fly', color: '#111111', notify: false, archived: false, members: ['fly7197_746823x'] }];
  const { mod } = await freshRoster({
    ctx: {
      compSet: new Set(),
      liveAddressForms: addr => (addr === 'a1b2c3' ? ['a1b2c3', 'fly7197_746823x'] : [addr]),
    },
  });
  mod.setGroupProvider(() => ({ version: 1, groups }));
  assert.equal(mod.isInAnyGroup('a1b2c3'), true, 'hex lookup matches fly-keyed member');
  assert.deepEqual(mod.groupIdsFor('a1b2c3'), ['g1']);
}

// Random-colour fallback for non-comp members is deterministic and does NOT
// persist into the competition stable-colour map.
{
  const groups = [{ id: 'g1', name: 'Randoms', color: null, notify: false, archived: false, members: ['cc0007'] }];
  const { mod, store } = await freshRoster({ ctx: { compSet: new Set() } });
  mod.setGroupProvider(() => ({ version: 1, groups }));
  const c1 = mod.rosterMemberColor('cc0007');
  assert.equal(mod.rosterMemberColor('cc0007'), c1, 'hash colour stable across calls');
  await new Promise(r => setTimeout(r, 5));
  const saved = JSON.parse(store.get('ogn_comp_auto_colors_v1') || '{}');
  assert.equal('cc0007' in saved, false, 'group lookup does not pollute comp auto colours');
}

// compParticipantColor: fleet override applies to any participant row.
{
  const { mod } = await freshRoster({ ctx: { compSet: new Set() } });
  mod.setGroupProvider(() => ({ version: 1, groups: [] }));
  mod.setCompFleetColor('#abcdef');
  assert.equal(mod.compParticipantColor('dd0009'), '#abcdef', 'fleet applies in comp context without visible-task membership');
  assert.notEqual(mod.rosterMemberColor('dd0009'), '#abcdef', 'fleet stays gated in plain roster context');
}

console.log('unit-roster: ok');
