// Unit tests for groups state (js/groups.js): migration, CRUD, paste
// parsing, share merge-by-name, JSON import/export atomicity.
import assert from 'node:assert/strict';

let caseSeq = 0;
async function freshGroups({ storage = {}, ctx: ctxExtra = {} } = {}) {
  const store = new Map(Object.entries(storage));
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  // Fresh roster too (migration seeds custom colours into it).
  await import(`../../js/roster.js?gcase=${++caseSeq}`);
  const roster = await import(`../../js/roster.js?gcase=${caseSeq}`);
  roster.initRoster({
    selectedTracks: () => new Map(),
    autoSelectedTracks: () => new Set(),
    compIsMember: () => false,
  });
  const groups = await import(`../../js/groups.js?gcase=${caseSeq}`);
  const calls = { notifyEnabled: 0 };
  groups.initGroups({
    $: () => null,
    legacyNotifyGroupsEnabled: () => ctxExtra.legacyNotify === true,
    onGroupNotifyEnabled: () => { calls.notifyEnabled += 1; },
    onGroupsChanged: () => {},
    ...ctxExtra.ctx,
  });
  return { groups, roster, store, calls };
}

console.log('== unit tests (groups) ==');

// Migration: fake ogn_buddies -> one Starred group, colours seeded only
// where absent, notify from legacy pref, collapsed seeded, idempotent,
// legacy key untouched.
{
  const buddies = JSON.stringify([
    { address: 'FNT66E4F5', color: '#AABBCC', name: 'Alice' },
    { address: 'pgp66e4f5', color: '#112233', name: 'Alice alias' },
    { address: 'bircom:node42', color: '#445566', name: 'Bircom node' },
    { address: 'fly7197_746823x', color: 'bogus', name: 'Fly' },
  ]);
  const { groups, roster, store } = await freshGroups({
    storage: {
      ogn_buddies: buddies,
      ogn_buddies_collapsed: '1',
      ogn_aircraft_colors_v1: JSON.stringify({ '66e4f5': '#999999' }),
    },
    ctx: { legacyNotify: true },
  });
  assert.equal(groups.groupsList().length, 1);
  const migrated = groups.groupsList()[0];
  assert.equal(migrated.name, 'Starred');
  assert.deepEqual(migrated.members, ['66e4f5', 'bircom:node42', 'fly7197_746823x']);
  assert.equal(migrated.notify, true, 'legacy notify pref seeds the bell');
  const savedColors = JSON.parse(store.get('ogn_aircraft_colors_v1') || '{}');
  assert.equal(savedColors['66e4f5'], '#999999', 'existing custom colour never overwritten');
  assert.equal(savedColors['bircom:node42'], '#445566', 'member colour seeded');
  assert.equal(store.get('ogn_buddies'), buddies, 'legacy key read-only');
  assert.ok(store.has('ogn_groups_v1'), 'groups store written');

  // Second init (fresh module, same storage) is a no-op: still one group.
  const again = await freshGroups({
    storage: Object.fromEntries(store),
    ctx: { legacyNotify: true },
  });
  assert.equal(again.groups.groupsList().length, 1, 'migration idempotent');
  assert.deepEqual(again.groups.groupsList()[0].members, migrated.members);
}

// Empty legacy list -> no group created.
{
  const { groups } = await freshGroups({ storage: { ogn_buddies: '[]' } });
  assert.equal(groups.groupsList().length, 0);
}

// CRUD + dedupe of alias forms; long ids kept whole.
{
  const { groups } = await freshGroups();
  const g = groups.createGroup('  Race Team  ', { members: ['FNT66E4F5', 'pgp66e4f5', '66E4F5'] });
  assert.ok(g);
  assert.equal(g.name, 'Race Team');
  assert.deepEqual(g.members, ['66e4f5'], 'alias forms dedupe to one canonical member');
  assert.equal(groups.addGroupMember(g.id, '66e4f5'), false, 'duplicate add is a no-op');
  assert.equal(groups.addGroupMember(g.id, 'BIRCOM:node42'), true);
  assert.equal(groups.addGroupMember(g.id, 'AABBCCDD'), true, '8-hex kept whole');
  assert.deepEqual(g.members, ['66e4f5', 'bircom:node42', 'aabbccdd']);
  assert.equal(groups.setGroupMember(g.id, 'aabbccdd', false), true);
  assert.equal(groups.setGroupMember(g.id, 'aabbccdd', false), false);
  assert.equal(groups.createGroup('race team'), null, 'duplicate name (case-insensitive) rejected');
  assert.equal(groups.createGroup(''), null);
  assert.equal(groups.renameGroup(g.id, 'Team B'), true);
  assert.equal(groups.renameGroup(g.id, 'team b'), true, 'own-name rename is fine');
  assert.equal(groups.setGroupColor(g.id, '#FFAA00'), true);
  assert.equal(g.color, '#ffaa00');
  assert.equal(groups.setGroupColor(g.id, 'red'), false);

  const dup = groups.duplicateGroup(g.id);
  assert.ok(dup && dup.id !== g.id, 'duplicate gets a fresh id');
  assert.deepEqual(dup.members, g.members);
  assert.equal(dup.notify, false);

  const other = groups.createGroup('Others', { members: ['zz9999' /* invalid-ish hex? canonical keeps */] });
  assert.ok(other);
  assert.equal(groups.mergeGroupInto(other.id, g.id), true);
  assert.equal(groups.groupById(other.id), null, 'merge deletes the source');
  assert.ok(g.members.includes('zz9999'));
  assert.equal(groups.moveGroup(g.id, 1), true);
  assert.equal(groups.deleteGroup(dup.id), true);
  assert.equal(groups.groupsList().length, 1);
}

// Notify bell callback fires only on off->on transition.
{
  const { groups, calls } = await freshGroups();
  const g = groups.createGroup('Alerts', { members: ['aa0001'] });
  assert.equal(groups.setGroupNotify(g.id, true), true);
  assert.equal(calls.notifyEnabled, 1, 'bell-on fires master-pref callback');
  assert.equal(groups.setGroupNotify(g.id, true), true);
  assert.equal(calls.notifyEnabled, 1, 'already-on does not refire');
  assert.equal(groups.setGroupNotify(g.id, false), true);
  assert.equal(g.notify, false);
}

// Paste parsing: resolver for names, id-shaped kept, junk dropped + reported.
{
  const { groups } = await freshGroups();
  const resolve = token => (token === 'Alice' ? 'FNT66E4F5' : token === 'Bob' ? 'bircom:b1' : null);
  const { ids, dropped } = groups.membersFromPaste('66e4f5, Alice; bircom:b1  Bob\nNotAPilot fly7197_746823x', resolve);
  assert.deepEqual(ids, ['66e4f5', 'bircom:node42'.replace('node42', 'b1'), 'fly7197_746823x']);
  assert.deepEqual(dropped, ['NotAPilot']);
}

// Share build/import: merge-by-name, fresh ids, notify preserved, diff label.
{
  const { groups } = await freshGroups();
  groups.createGroup('Shared', { members: ['aa0001'], color: '#111111' });
  const before = groups.buildShareGroups(null);
  assert.equal(before.length, 1);
  assert.equal('id' in before[0], false, 'share payloads carry no local ids');
  assert.equal(groups.buildShareGroups([]).length, 0);

  const res1 = groups.importSharedGroups([
    { name: 'shared', color: '#222222', notify: true, members: ['aa0001', 'bb0002'] },
    { name: 'Fresh', color: null, notify: false, members: ['cc0003'] },
  ]);
  assert.deepEqual(res1, { added: 1, merged: 1, skipped: 0 });
  const shared = groups.groupsList().find(g => g.name === 'Shared');
  assert.deepEqual(shared.members, ['aa0001', 'bb0002']);
  assert.equal(shared.color, '#111111', 'existing colour kept on merge');
  assert.equal(shared.notify, true, 'incoming notify adopted on merge');

  assert.equal(groups.groupsShareDiffLabel(before), null, 'identical groups produce no diff');
  const label = groups.groupsShareDiffLabel([{ name: 'Newbies', members: ['dd0004'] }]);
  assert.match(label, /Newbies \(1 members\) — added/);
}

// Text export: name + one id per line.
{
  const { groups } = await freshGroups();
  const g = groups.createGroup('Exportos', { members: ['aa0001', 'bircom:x9'] });
  assert.equal(groups.exportGroupText(g.id), 'Exportos\naa0001\nbircom:x9');
  assert.equal(groups.exportGroupText('nope'), '');
}

// JSON export -> parse round-trip (ids absent, order + flags preserved),
// single-group export, bare-array acceptance.
{
  const { groups } = await freshGroups();
  const a = groups.createGroup('Alpha', { members: ['FNT66E4F5', 'bircom:n1'], color: '#abcdef', notify: true });
  const b = groups.createGroup('Beta', { members: ['bb0002'] });
  groups.setGroupArchived(b.id, true);

  const all = groups.groupsJsonExport(null);
  const parsed = groups.parseGroupsJson(all);
  assert.equal(parsed.error, null);
  assert.equal(parsed.groups.length, 2);
  assert.equal('id' in parsed.groups[0], false);
  assert.deepEqual(parsed.groups[0], {
    name: 'Alpha', color: '#abcdef', notify: true, archived: false,
    members: ['66e4f5', 'bircom:n1'],
  });
  assert.equal(parsed.groups[1].archived, true, 'archived flag preserved');

  const single = groups.parseGroupsJson(groups.groupsJsonExport([b.id]));
  assert.equal(single.groups.length, 1);
  assert.equal(single.groups[0].name, 'Beta');

  const bare = groups.parseGroupsJson(JSON.stringify([{ name: 'Bare', members: ['aa0001', 'AA0001'] }]));
  assert.equal(bare.error, null);
  assert.deepEqual(bare.groups[0].members, ['aa0001'], 'bare array accepted, duplicates deduped');
}

// JSON parse failures are atomic: error + zero groups.
{
  const { groups } = await freshGroups();
  const cases = [
    ['{nope', /Invalid JSON/],
    [JSON.stringify({ format: 'ogn-groups', version: 2, groups: [] }), /Unsupported groups file version/],
    [JSON.stringify({ format: 'ogn-groups', version: 1, groups: [{ name: 'X', color: 'red', members: [] }] }), /Invalid group colour/],
    [JSON.stringify({ format: 'ogn-groups', version: 1, groups: [{ name: '', members: [] }] }), /Invalid group name/],
    [JSON.stringify([{ name: 'X', members: Array.from({ length: 5001 }, (_, i) => `id${i}`) }]), /Too many members/],
    [JSON.stringify([{ name: 'X', members: ['bad member'] }]), /Invalid member id/],
  ];
  for (const [text, pattern] of cases) {
    const parsed = groups.parseGroupsJson(text);
    assert.match(parsed.error || '', pattern);
    assert.deepEqual(parsed.groups, [], 'failed parse returns no groups');
  }
}

// JSON import file flow: size guard, confirm gate, merge counts.
{
  let confirmed = false;
  const { groups, store } = await freshGroups({
    ctx: {
      ctx: {
        showToast: () => {},
        confirmDialog: async () => confirmed,
      },
    },
  });
  groups.createGroup('Keepers', { members: ['aa0001'] });
  const file = {
    size: 200,
    text: async () => JSON.stringify({
      format: 'ogn-groups', version: 1,
      groups: [
        { name: 'Keepers', members: ['aa0001', 'bb0002'], notify: false },
        { name: 'Newbies', members: ['cc0003'], archived: true },
      ],
    }),
  };
  assert.equal(await groups.importGroupsJsonFile(file), null, 'declined confirm imports nothing');
  assert.equal(groups.groupsList().length, 1);
  confirmed = true;
  const res = await groups.importGroupsJsonFile(file);
  assert.deepEqual(res, { added: 1, merged: 1, skipped: 0 });
  const keepers = groups.groupsList().find(g => g.name === 'Keepers');
  assert.deepEqual(keepers.members, ['aa0001', 'bb0002']);
  assert.equal(groups.groupsList().find(g => g.name === 'Newbies').archived, true);
  assert.ok(store.has('ogn_groups_v1'));

  const tooBig = { size: 1_000_001, text: async () => '{}' };
  assert.equal(await groups.importGroupsJsonFile(tooBig), null, 'oversized file rejected before parse');
}

// Duplicate of a long name: " copy" suffix truncates the base to fit the cap.
{
  const { groups } = await freshGroups();
  const g = groups.createGroup('A'.repeat(36), { members: ['aa0001'] });
  const dup = groups.duplicateGroup(g.id);
  assert.ok(dup, 'long-name duplicate created');
  assert.ok(dup.name.length <= 40 && dup.name.startsWith('A'.repeat(35)), 'copy name fits cap');
}

// Import merge into an archived same-name group unarchives it (visible again).
{
  const { groups } = await freshGroups();
  const g = groups.createGroup('Vault', { members: ['aa0001'] });
  groups.setGroupArchived(g.id, true);
  const res = groups.importSharedGroups([{ name: 'Vault', members: ['aa0001', 'bb0002'] }]);
  assert.deepEqual(res, { added: 0, merged: 1, skipped: 0 });
  assert.equal(g.archived, false, 'merged archived group is unarchived');
  assert.match(groups.groupsShareDiffLabel([{ name: 'Vault', members: ['cc0003'] }]) || '', /unarchived|merged/);
}

// Import merge respects the member cap and reports skips.
{
  const { groups } = await freshGroups();
  const members = Array.from({ length: 5000 }, (_, i) => i.toString(16).padStart(6, '0'));
  const g = groups.createGroup('Big', { members });
  const res = groups.importSharedGroups([{ name: 'Big', members: ['ffffff', 'eeeeee'] }]);
  assert.equal(g.members.length, 5000, 'merge does not exceed cap');
  assert.equal(res.skipped, 2, 'overflow members counted as skipped');
}

// JSON parse: duplicate names merging past the member cap is an atomic error.
{
  const { groups } = await freshGroups();
  const mk = off => Array.from({ length: 3000 }, (_, i) => (i + off).toString(16).padStart(6, '0'));
  const parsed = groups.parseGroupsJson(JSON.stringify([
    { name: 'Dup', members: mk(0) }, { name: 'dup', members: mk(3000) },
  ]));
  assert.match(parsed.error || '', /Too many members/);
  assert.deepEqual(parsed.groups, []);
}

// clearAllGroupNotify disarms every bell (defaults-restore path).
{
  const { groups } = await freshGroups();
  const a = groups.createGroup('N1', { members: ['aa0001'] });
  const b = groups.createGroup('N2', { members: ['bb0002'] });
  groups.setGroupNotify(a.id, true);
  groups.setGroupNotify(b.id, true);
  assert.equal(groups.clearAllGroupNotify(), true);
  assert.equal(a.notify, false);
  assert.equal(b.notify, false);
}

// Move up/down skips archived groups so an active move is never a visual no-op.
{
  const { groups } = await freshGroups();
  const a = groups.createGroup('ActiveA', { members: ['aa0001'] });
  const b = groups.createGroup('ArchivedB', { members: ['bb0002'] });
  const c = groups.createGroup('ActiveC', { members: ['cc0003'] });
  groups.setGroupArchived(b.id, true);
  assert.equal(groups.moveGroup(c.id, -1), true);
  const vis = groups.groupsList().filter(g => !g.archived).map(g => g.name);
  assert.deepEqual(vis, ['ActiveC', 'ActiveA'], 'active C moves above active A across archived B');
  assert.equal(groups.moveGroup(c.id, -1), false, 'already first active group');
  assert.equal(groups.groupsList().find(g => g.id === b.id).archived, true);
  assert.ok(a && c && b);
}

// Paste: realistic names containing digits are not silently accepted as IDs.
{
  const { groups } = await freshGroups();
  const { ids, dropped } = groups.membersFromPaste(
    'Pilot123 Team2027 Cafe dead fly7197_746823x bircom:b1',
    () => null,
  );
  assert.deepEqual(ids, ['fly7197_746823x', 'bircom:b1']);
  assert.deepEqual(dropped, ['Pilot123', 'Team2027', 'Cafe', 'dead']);
  assert.equal(groups.cleanGroupName('🚀'.repeat(40)) !== null, true, '40 code points accepted (matches PHP mb_strlen)');
  assert.equal(groups.cleanGroupName('🚀'.repeat(41)), null);
}

// Share payloads omit personal notification preferences; shared imports can
// explicitly refuse to adopt notify while local JSON import keeps it.
{
  const { groups } = await freshGroups();
  const g = groups.createGroup('Notify Team', { members: ['aa0001'], notify: true });
  const payload = groups.buildShareGroups(null);
  assert.equal(payload.length, 1);
  assert.equal('notify' in payload[0], false, 'shared roster carries no bell preference');
  const res = groups.importSharedGroups(
    [{ name: 'Incoming', notify: true, members: ['bb0002'] }],
    { adoptNotify: false },
  );
  assert.deepEqual(res, { added: 1, merged: 0, skipped: 0 });
  const incoming = groups.groupsList().find(x => x.name === 'Incoming');
  assert.equal(incoming.notify, false, 'shared import does not arm a bell');
  const merged = groups.importSharedGroups(
    [{ name: 'Notify Team', notify: true, members: ['cc0003'] }],
    { adoptNotify: false },
  );
  assert.deepEqual(merged, { added: 0, merged: 1, skipped: 0 });
  assert.equal(g.notify, true, 'existing local bell is preserved');
}

// Diff labels mention unarchive and colour-only merges (fresh members 0).
{
  const { groups } = await freshGroups();
  const g = groups.createGroup('Vault', { members: ['aa0001'], color: null });
  groups.setGroupArchived(g.id, true);
  const label = groups.groupsShareDiffLabel([{ name: 'Vault', color: '#112233', members: ['aa0001'] }]);
  assert.match(label || '', /unarchived/);
  assert.match(label || '', /colour added/);
}

console.log('unit-groups: ok');
