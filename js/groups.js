// Aircraft groups: named, multi-membership pilot groups replacing the old
// flat favourites list. State + validation here; colours/membership predicates
// live in roster.js (shared with competitions). Group membership NEVER
// selects, focuses or halos an aircraft — rows only open on a manual tap.
//
// Storage: ogn_groups_v1 {version:1, groups:[{id,name,color,notify,archived,
// members:[canonicalAddress...]}]}. Legacy ogn_buddies is read once for the
// one-time migration into a "Starred" group (the key itself is never deleted
// or rewritten).
import { canonicalAddress, aircraftHexId } from './utils.js';
import { esc, NAME_COLLATOR } from './utils.js';
import { setGroupProvider, seedCustomAircraftColor, rosterMemberColor, groupsFor } from './roster.js';

const GROUPS_STORAGE_KEY = 'ogn_groups_v1';
const LEGACY_BUDDIES_STORAGE_KEY = 'ogn_buddies';
const LEGACY_COLLAPSED_STORAGE_KEY = 'ogn_buddies_collapsed';
const COLLAPSED_STORAGE_KEY = 'ogn_groups_collapsed_v1';
const MAX_GROUPS = 100;
const MAX_MEMBERS_PER_GROUP = 5000;
const MAX_GROUP_NAME_LEN = 40;
const SIDEBAR_ROW_CAP = 120;

let ctx = null;
let groups = [];
let groupsVersion = 0;

// Sidebar UI state (session-only, except the migrated legacy group collapsed seed).
const collapsedGroupIds = new Set();
let archivedCollapsed = true; // Archived subsection starts collapsed (session-only).

const showAllGroupIds = new Set();
let sectionsSig = '';

let storageWriteFailed = false;

function storageGet(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch (_) { return false; }
}

function bumpVersion() {
  groupsVersion += 1;
}

function saveGroups() {
  bumpVersion();
  let ok = false;
  try {
    ok = storageSet(GROUPS_STORAGE_KEY, JSON.stringify({
      version: 1,
      groups: groups.map(g => ({
        id: g.id, name: g.name, color: g.color, notify: g.notify,
        archived: g.archived, members: [...g.members],
      })),
    }));
  } catch (_) { ok = false; }
  if (!ok && !storageWriteFailed) {
    storageWriteFailed = true;
    try { ctx?.showToast?.('Could not save groups — browser storage is full.', 3200); } catch (_) {}
  } else if (ok) {
    storageWriteFailed = false;
  }
}

function notifyGroupsChanged() {
  try { ctx?.onGroupsChanged?.(); } catch (_) {}
}

function saveCollapsed() {
  storageSet(COLLAPSED_STORAGE_KEY, JSON.stringify([...collapsedGroupIds]));
}
function loadCollapsed() {
  try {
    const arr = JSON.parse(storageGet(COLLAPSED_STORAGE_KEY) || '[]');
    if (Array.isArray(arr)) for (const id of arr) if (typeof id === 'string' && groups.some(g => g.id === id)) collapsedGroupIds.add(id);
  } catch (_) {}
}

function touch() {
  sectionsSig = '';
  saveGroups();
  saveCollapsed();
  notifyGroupsChanged();
}

// Resolve a stored/seeded id to the live aircraft's canonical address when
// the device is currently known (Flymaster fly…x roster keys -> CRC hex).
function resolveLiveAddress(value) {
  try {
    const live = ctx?.findAircraftByAddress?.(value);
    if (live?.address) return live.address;
  } catch (_) {}
  return value;
}
function memberFormKeys(value) {
  const keys = new Set();
  const clean = cleanMemberId(value);
  if (clean) keys.add(clean);
  try {
    const live = ctx?.findAircraftByAddress?.(value);
    if (live) for (const f of [live.address, live.liveLabel, live.ddbId, live.id]) { const c = cleanMemberId(f); if (c) keys.add(c); }
  } catch (_) {}
  return keys;
}
function memberMatches(stored, keys) {
  if (keys.has(stored)) return true;
  for (const k of memberFormKeys(stored)) if (keys.has(k)) return true;
  return false;
}

// --- validation (pure) ---
export function cleanGroupName(value) {
  const s = String(value ?? '').replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Match the PHP share validator's mb_strlen(): count Unicode code points,
  // not UTF-16 code units, so emoji/multibyte names round-trip consistently.
  if (!s || [...s].length > MAX_GROUP_NAME_LEN) return null;
  return s;
}

export function cleanGroupColor(value) {
  if (value == null || value === '') return null;
  const s = String(value).toLowerCase();
  return /^#[0-9a-f]{6}$/.test(s) ? s : undefined; // undefined = invalid
}

export function cleanMemberId(value) {
  const key = canonicalAddress(value);
  if (!key || key.length > 64 || /[\s,",]/.test(key)) return null;
  return key;
}

function cleanMembers(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const key = cleanMemberId(resolveLiveAddress(raw));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function newGroupId() {
  let id = '';
  do {
    id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  } while (groups.some(g => g.id === id));
  return id;
}

function nameTaken(name, exceptId = null) {
  const folded = name.toLowerCase();
  return groups.some(g => g.id !== exceptId && g.name.toLowerCase() === folded);
}

// --- state accessors ---
export function groupsList() {
  return groups;
}

export function groupById(id) {
  return groups.find(g => g.id === id) || null;
}

export function hasShareableGroups() {
  return groups.some(g => !g.archived);
}

export function groupNamesFor(addr) {
  return groupsFor(addr).map(g => g.name);
}

export function groupMemberAddresses() {
  const out = [];
  for (const g of groups) {
    if (g.archived) continue;
    out.push(...g.members);
  }
  return out;
}

// --- migration + load ---
function loadGroups() {
  const raw = storageGet(GROUPS_STORAGE_KEY);
  if (raw != null) {
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.groups) ? parsed.groups : [];
      groups = [];
      const usedIds = new Set();
      for (const item of list.slice(0, MAX_GROUPS)) {
        const name = cleanGroupName(item?.name);
        if (!name || nameTaken(name)) continue;
        const color = cleanGroupColor(item?.color);
        let id = typeof item?.id === 'string' && item.id ? item.id : newGroupId();
        if (usedIds.has(id)) id = newGroupId();
        usedIds.add(id);
        groups.push({
          id,
          name,
          color: color === undefined ? null : color,
          notify: item?.notify === true,
          archived: item?.archived === true,
          members: cleanMembers(item?.members).slice(0, MAX_MEMBERS_PER_GROUP),
        });
      }
    } catch (_) {
      groups = [];
    }
    loadCollapsed();
    return;
  }
  // No groups store yet: migrate the legacy favourites list once, if present.
  groups = [];
  try {
    const saved = JSON.parse(storageGet(LEGACY_BUDDIES_STORAGE_KEY) || '[]');
    if (Array.isArray(saved) && saved.length) {
      const members = [];
      const seen = new Set();
      for (const item of saved) {
        const addr = cleanMemberId(item?.address);
        if (!addr || seen.has(addr)) continue;
        seen.add(addr);
        members.push(addr);
        const color = cleanGroupColor(item?.color);
        if (color) seedCustomAircraftColor(addr, color);
      }
      if (members.length) {
        let notify = false;
        try { notify = ctx?.legacyNotifyGroupsEnabled?.() === true; } catch (_) {}
        const g = {
          id: newGroupId(), name: 'Starred', color: null,
          notify, archived: false, members: members.slice(0, MAX_MEMBERS_PER_GROUP),
        };
        groups = [g];
        if (storageGet(LEGACY_COLLAPSED_STORAGE_KEY) !== '0') collapsedGroupIds.add(g.id);
        loadCollapsed();
        saveCollapsed();
      }
    }
  } catch (_) {}
  saveGroups();
}

// --- CRUD ---
export function createGroup(name, { members = [], color = null, notify = false } = {}) {
  const cleanName = cleanGroupName(name);
  if (!cleanName || nameTaken(cleanName)) return null;
  if (groups.length >= MAX_GROUPS) return null;
  const cleanColor = cleanGroupColor(color);
  if (cleanColor === undefined) return null;
  const g = {
    id: newGroupId(),
    name: cleanName,
    color: cleanColor,
    notify: notify === true,
    archived: false,
    members: cleanMembers(members).slice(0, MAX_MEMBERS_PER_GROUP),
  };
  groups.push(g);
  touch();
  return g;
}

export function addGroupMember(id, addr) {
  const g = groupById(id);
  const keys = memberFormKeys(addr);
  if (!g || !keys.size) return false;
  if (g.members.some(m => memberMatches(m, keys))) return false;
  if (g.members.length >= MAX_MEMBERS_PER_GROUP) return false;
  g.members.push(cleanMemberId(resolveLiveAddress(addr)) || [...keys][0]);
  touch();
  return true;
}

export function removeGroupMember(id, addr) {
  const g = groupById(id);
  const keys = memberFormKeys(addr);
  if (!g || !keys.size) return false;
  const kept = g.members.filter(m => !memberMatches(m, keys));
  if (kept.length === g.members.length) return false;
  g.members = kept;
  touch();
  return true;
}

export function setGroupMember(id, addr, on) {
  return on ? addGroupMember(id, addr) : removeGroupMember(id, addr);
}

export function renameGroup(id, name) {
  const g = groupById(id);
  const cleanName = cleanGroupName(name);
  if (!g || !cleanName || nameTaken(cleanName, id)) return false;
  if (g.name === cleanName) return true;
  g.name = cleanName;
  touch();
  return true;
}

export function setGroupColor(id, color) {
  const g = groupById(id);
  const cleanColor = cleanGroupColor(color);
  if (!g || cleanColor === undefined) return false;
  if (g.color === cleanColor) return true;
  g.color = cleanColor;
  touch();
  return true;
}

export function setGroupNotify(id, on) {
  const g = groupById(id);
  if (!g) return false;
  const next = on === true;
  const changed = g.notify !== next;
  g.notify = next;
  if (changed) {
    touch();
    if (next) {
      try { ctx?.onGroupNotifyEnabled?.(); } catch (_) {}
    }
  }
  return true;
}

export function deleteGroup(id) {
  const idx = groups.findIndex(g => g.id === id);
  if (idx === -1) return false;
  groups.splice(idx, 1);
  collapsedGroupIds.delete(id);
  showAllGroupIds.delete(id);
  touch();
  return true;
}

export function duplicateGroup(id) {
  const src = groupById(id);
  if (!src || groups.length >= MAX_GROUPS) return null;
  let name = null;
  for (let n = 1; n < 1000 && !name; n += 1) {
    const suffix = n === 1 ? ' copy' : ` copy ${n}`;
    const avail = MAX_GROUP_NAME_LEN - suffix.length;
    if (avail < 1) break;
    const candidate = src.name.slice(0, avail).trimEnd() + suffix;
    if (!nameTaken(candidate) && cleanGroupName(candidate)) name = candidate;
  }
  if (!name) return null;
  const g = {
    id: newGroupId(),
    name,
    color: src.color,
    notify: false, // a copy never silently arms notifications
    archived: false,
    members: [...src.members],
  };
  groups.splice(groups.indexOf(src) + 1, 0, g);
  touch();
  return g;
}

export function mergeGroupInto(srcId, dstId) {
  const src = groupById(srcId);
  const dst = groupById(dstId);
  if (!src || !dst || src === dst || dst.archived) return false; // never merge into an invisible archived group
  const have = new Set(dst.members);
  for (const m of src.members) {
    if (!have.has(m)) { dst.members.push(m); have.add(m); }
  }
  if (dst.members.length > MAX_MEMBERS_PER_GROUP) dst.members.length = MAX_MEMBERS_PER_GROUP;
  groups = groups.filter(g => g !== src);
  collapsedGroupIds.delete(src.id);
  showAllGroupIds.delete(src.id);
  touch();
  return true;
}

export function clearAllGroupNotify() {
  let changed = false;
  for (const g of groups) {
    if (g.notify) { g.notify = false; changed = true; }
  }
  if (changed) touch();
  return changed;
}

export function setGroupArchived(id, on) {
  const g = groupById(id);
  if (!g) return false;
  const next = on === true;
  if (g.archived === next) return true;
  g.archived = next;
  touch();
  return true;
}

export function moveGroup(id, dir) {
  const idx = groups.findIndex(g => g.id === id);
  if (idx === -1) return false;
  const step = dir < 0 ? -1 : 1;
  // Move among groups of the same archived state so moving an active group
  // never silently swaps with an invisible archived neighbour.
  const peers = [];
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].archived === groups[idx].archived) peers.push(i);
  }
  const pos = peers.indexOf(idx);
  const targetPos = pos + step;
  if (targetPos < 0 || targetPos >= peers.length) return false;
  const target = peers[targetPos];
  [groups[idx], groups[target]] = [groups[target], groups[idx]];
  touch();
  return true;
}

// --- text roster export / paste import ---
export function exportGroupText(id) {
  const g = groupById(id);
  if (!g) return '';
  return [g.name, ...g.members].join('\n');
}

function isIdShapedToken(token) {
  const key = cleanMemberId(token);
  if (!key) return false;
  if (aircraftHexId(token)) return true;
  if (key.startsWith('bircom:')) return true;
  // 6+ hex device IDs (including 8-hex); require length so ordinary names
  // like "Cafe"/"dead" are not mistaken for hex addresses.
  if (key.length >= 6 && /^[0-9a-f]+$/.test(key)) return true;
  // Synthetic feeder addresses: fly7197_746823x / air<race>_<n>x.
  if (/^(?:fly|air)\d+_\d+x$/.test(key)) return true;
  if (key.includes('_') && /\d/.test(key) && key.length >= 5 && /^[a-z0-9:_-]+$/.test(key)) return true;
  return false;
}

export function membersFromPaste(text, resolve) {
  const ids = [];
  const dropped = [];
  const seenIds = new Set();
  const seenDropped = new Set();
  const tokens = String(text || '').split(/[\s,;]+/).filter(Boolean);
  for (const token of tokens) {
    let key = null;
    let resolved = null;
    try { resolved = typeof resolve === 'function' ? resolve(token) : null; } catch (_) { resolved = null; }
    if (resolved) key = cleanMemberId(resolved);
    if (!key && isIdShapedToken(token)) key = cleanMemberId(token);
    if (key) {
      if (!seenIds.has(key)) { seenIds.add(key); ids.push(key); }
    } else if (!seenDropped.has(token)) {
      seenDropped.add(token);
      dropped.push(token);
    }
  }
  return { ids, dropped };
}

// --- share payloads (short links only; never the long/extended hash) ---
export function buildShareGroups(selectedIds = null) {
  let list;
  if (selectedIds == null) {
    list = groups.filter(g => !g.archived);
  } else {
    const wanted = new Set(selectedIds);
    list = groups.filter(g => !g.archived && wanted.has(g.id));
  }
  return list.map(g => ({
    name: g.name,
    color: g.color,
    // Bell preferences are personal: shared links carry the roster only, so a
    // recipient never gets a silent armed notification bell.
    members: [...g.members],
  }));
}

export function groupsShareDiffLabel(sharedGroups) {
  if (!Array.isArray(sharedGroups) || !sharedGroups.length) return null;
  const parts = [];
  for (const incoming of sharedGroups) {
    const name = cleanGroupName(incoming?.name);
    if (!name) continue;
    const members = cleanMembers(incoming?.members);
    const local = groups.find(g => g.name.toLowerCase() === name.toLowerCase() && !g.archived)
      || groups.find(g => g.name.toLowerCase() === name.toLowerCase());
    if (!local) {
      parts.push(`${name} (${members.length} members) — added`);
      continue;
    }
    const have = new Set(local.members);
    const fresh = members.filter(m => !have.has(m)).length;
    const changes = [];
    if (fresh > 0) changes.push(`+${fresh} new`);
    if (local.archived) changes.push('unarchived');
    const incomingColor = cleanGroupColor(incoming?.color);
    if (local.color == null && incomingColor) changes.push('colour added');
    if (!changes.length) continue;
    parts.push(`${name} — merged (${changes.join(', ')})`);
  }
  if (!parts.length) return null;
  const shown = parts.slice(0, 4).join('; ');
  const extra = parts.length > 4 ? `; +${parts.length - 4} more` : '';
  return `Groups: ${shown}${extra} (yours kept)`;
}

export function importSharedGroups(shared, opts = {}) {
  let added = 0;
  let merged = 0;
  let skipped = 0;
  let changed = false;
  if (!Array.isArray(shared)) return { added, merged, skipped };
  const adoptNotify = opts?.adoptNotify !== false;
  for (const incoming of shared) {
    // Merges into existing groups are allowed even at the group cap.
    const name = cleanGroupName(incoming?.name);
    if (!name) continue;
    const color = cleanGroupColor(incoming?.color);
    const members = cleanMembers(incoming?.members).slice(0, MAX_MEMBERS_PER_GROUP);
    const folded = name.toLowerCase();
    const existing = groups.find(g => !g.archived && g.name.toLowerCase() === folded)
      || groups.find(g => g.name.toLowerCase() === folded);
    if (existing) {
      merged += 1;
      if (existing.archived) { existing.archived = false; changed = true; }
      const have = new Set(existing.members);
      for (const m of members) {
        if (!have.has(m)) {
          if (existing.members.length >= MAX_MEMBERS_PER_GROUP) { skipped += 1; continue; }
          existing.members.push(m); have.add(m); changed = true;
        }
      }
      if (existing.color == null && color) { existing.color = color; changed = true; }
      if (adoptNotify && incoming?.notify === true && !existing.notify) { existing.notify = true; changed = true; }
    } else {
      if (groups.length >= MAX_GROUPS) { skipped += 1; continue; }
      groups.push({
        id: newGroupId(),
        name,
        color: color === undefined ? null : color,
        notify: adoptNotify && incoming?.notify === true,
        archived: incoming?.archived === true,
        members,
      });
      added += 1;
      changed = true;
    }
  }
  if (changed) touch();
  return { added, merged, skipped };
}

// --- JSON import/export (device-local file transfer) ---
export function groupsJsonExport(ids = null) {
  let list;
  if (ids == null) list = groups;
  else {
    const wanted = new Set(ids);
    list = groups.filter(g => wanted.has(g.id));
  }
  return JSON.stringify({
    format: 'ogn-groups',
    version: 1,
    exportedAt: new Date().toISOString(),
    groups: list.map(g => ({
      name: g.name,
      color: g.color,
      notify: g.notify === true,
      archived: g.archived === true,
      members: [...g.members],
    })),
  }, null, 2);
}

export function parseGroupsJson(text) {
  let data;
  try {
    data = JSON.parse(String(text || ''));
  } catch (_) {
    return { groups: [], error: 'Invalid JSON' };
  }
  let list = null;
  if (Array.isArray(data)) {
    list = data;
  } else if (data && typeof data === 'object') {
    if (data.format != null && data.format !== 'ogn-groups') {
      return { groups: [], error: 'Unsupported groups file format' };
    }
    if (data.version !== 1) return { groups: [], error: 'Unsupported groups file version' };
    list = data.groups;
  }
  if (!Array.isArray(list)) return { groups: [], error: 'Invalid groups file' };
  if (list.length > MAX_GROUPS) return { groups: [], error: 'Too many groups' };
  const out = [];
  const byName = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object') return { groups: [], error: 'Invalid group entry' };
    const name = cleanGroupName(item.name);
    if (!name) return { groups: [], error: 'Invalid group name' };
    const color = cleanGroupColor(item.color);
    if (color === undefined) return { groups: [], error: 'Invalid group colour' };
    if (!Array.isArray(item.members)) return { groups: [], error: 'Invalid group members' };
    if (item.members.length > MAX_MEMBERS_PER_GROUP) return { groups: [], error: 'Too many members' };
    const members = [];
    const seen = new Set();
    for (const raw of item.members) {
      const key = cleanMemberId(raw);
      if (!key) return { groups: [], error: 'Invalid member id' };
      if (!seen.has(key)) { seen.add(key); members.push(key); }
    }
    const folded = name.toLowerCase();
    const prior = byName.get(folded);
    if (prior) {
      const have = new Set(prior.members);
      for (const m of members) {
        if (have.has(m)) continue;
        if (prior.members.length >= MAX_MEMBERS_PER_GROUP) return { groups: [], error: 'Too many members' };
        prior.members.push(m); have.add(m);
      }
      prior.notify = prior.notify || item.notify === true;
      prior.archived = prior.archived || item.archived === true;
      if (prior.color == null) prior.color = color;
      continue;
    }
    const entry = {
      name,
      color,
      notify: Boolean(item.notify),
      archived: Boolean(item.archived),
      members,
    };
    byName.set(folded, entry);
    out.push(entry);
  }
  return { groups: out, error: null };
}

function slugForFilename(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'group';
}

export function exportGroupJsonFile(ids, filename) {
  const text = groupsJsonExport(ids);
  try {
    ctx?.downloadBlob?.(new Blob([text], { type: 'application/json' }), filename);
  } catch (_) {}
}

function groupsExportFilename(selected) {
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return selected ? `paratracker-groups-selected-${stamp}.json` : `paratracker-groups-${stamp}.json`;
}

// Export chooser (shown when there is more than one group): checkboxes start
// all-ticked; "Export all" ignores the ticks, "Export selected" takes them.
export function openGroupExportPopover(anchorEl) {
  if (typeof document === 'undefined') return;
  const el = document.createElement('div');
  el.className = 'group-popover group-export-popover';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Export groups');
  el.innerHTML = `<div class="group-popover-title">Export groups</div>`
    + `<div class="group-picker-rows">`
    + groups.map(g => `<label class="group-picker-row"><input type="checkbox" data-group-export-check="${esc(g.id)}" checked>`
      + `<span class="group-filter-dot" style="background:${g.color ? esc(g.color) : 'var(--muted)'}" aria-hidden="true"></span>`
      + `<span class="group-picker-name">${esc(g.name)}${g.archived ? ' <span class="muted">(archived)</span>' : ''}</span>`
      + `<span class="muted">${g.members.length}</span></label>`).join('')
    + `</div>`
    + `<div class="group-picker-new group-export-actions">`
    + `<button type="button" class="comp-btn" data-export-all>Export all</button>`
    + `<button type="button" class="comp-btn" data-export-selected>Export selected</button></div>`;
  showGroupPopover(el, anchorEl);
  const selectedBtn = el.querySelector('[data-export-selected]');
  const syncSelectedBtn = () => {
    const n = el.querySelectorAll('[data-group-export-check]:checked').length;
    if (selectedBtn) {
      selectedBtn.disabled = n === 0;
      selectedBtn.textContent = `Export selected (${n})`;
    }
  };
  el.addEventListener('change', event => {
    if (event.target.closest?.('[data-group-export-check]')) syncSelectedBtn();
  });
  syncSelectedBtn();
  el.querySelector('[data-export-all]')?.addEventListener('click', () => {
    closeGroupPopovers();
    exportGroupJsonFile(null, groupsExportFilename(false));
  });
  selectedBtn?.addEventListener('click', () => {
    const ids = [...el.querySelectorAll('[data-group-export-check]:checked')].map(cb => cb.dataset.groupExportCheck);
    if (!ids.length) { ctx?.showToast?.('No groups selected'); return; }
    closeGroupPopovers();
    exportGroupJsonFile(ids, groupsExportFilename(ids.length < groups.length));
  });
}

export async function importGroupsJsonFile(file) {
  if (!file) return null;
  if (Number(file.size) > 1_000_000) {
    ctx?.showToast?.('Groups file too large');
    return null;
  }
  let text = null;
  try {
    text = typeof file.text === 'function' ? await file.text() : null;
  } catch (_) { text = null; }
  if (text == null) {
    ctx?.showToast?.('Could not read that file');
    return null;
  }
  const parsed = parseGroupsJson(text);
  if (parsed.error) {
    ctx?.showToast?.(parsed.error);
    return null;
  }
  const totalMembers = parsed.groups.reduce((n, g) => n + g.members.length, 0);
  const message = `Import ${parsed.groups.length} groups (${totalMembers} members)? Same-name groups will be merged.`;
  let confirmed = true;
  try {
    if (typeof ctx?.confirmDialog === 'function') confirmed = await ctx.confirmDialog(message);
    else if (typeof window !== 'undefined' && typeof window.confirm === 'function') confirmed = window.confirm(message);
  } catch (_) { confirmed = true; }
  if (!confirmed) return null;
  const result = importSharedGroups(parsed.groups);
  ctx?.showToast?.(`Imported: ${result.added} added, ${result.merged} merged${result.skipped ? ` (${result.skipped} skipped — limits)` : ''}`);
  return result;
}

// --- filter options (#type checklist lives in app.js/prefs.js) ---
export function rebuildGroupFilterOptions() {
  if (typeof document === 'undefined') return;
  let box = null;
  try { box = ctx?.$?.('groupFilterOptions'); } catch (_) { box = null; }
  if (!box) return;
  const checked = new Set();
  for (const input of box.querySelectorAll('input[type="checkbox"]:checked')) checked.add(input.value);
  box.innerHTML = groups
    .filter(g => !g.archived)
    .map(g => `<label class="type-option group-filter-option"><input type="checkbox" value="group:${esc(g.id)}"${checked.has(`group:${g.id}`) ? ' checked' : ''}>`
      + `<span class="group-filter-dot" style="background:${g.color ? esc(g.color) : 'var(--muted)'}" aria-hidden="true"></span>`
      + `<span>${esc(g.name)}</span></label>`)
    .join('');
}

// --- popover plumbing (one at a time) ---
let activePopover = null;
let activePopoverAnchor = null;
let popoverOutsideHandler = null;
let popoverKeyHandler = null;
let popoverReflowHandler = null;

function closeGroupPopovers() {
  if (popoverOutsideHandler) document.removeEventListener('pointerdown', popoverOutsideHandler, true);
  if (popoverKeyHandler) document.removeEventListener('keydown', popoverKeyHandler, true);
  if (popoverReflowHandler) {
    document.removeEventListener('scroll', popoverReflowHandler, true);
    window.removeEventListener('resize', popoverReflowHandler);
  }
  popoverOutsideHandler = null;
  popoverKeyHandler = null;
  popoverReflowHandler = null;
  if (activePopover) {
    try { activePopover.remove(); } catch (_) {}
    activePopover = null;
  }
  const anchor = activePopoverAnchor;
  activePopoverAnchor = null;
  if (anchor && typeof anchor.focus === 'function' && anchor.isConnected) {
    try { anchor.focus(); } catch (_) {}
  }
}

function positionPopover(el, anchorEl) {
  const rect = anchorEl?.getBoundingClientRect?.();
  el.style.position = 'fixed';
  el.style.zIndex = '3000';
  if (!rect) { el.style.left = '12px'; el.style.top = '12px'; return; }
  const vw = window.innerWidth || 360;
  const vh = window.innerHeight || 640;
  const width = 288;
  let left = Math.max(8, Math.min(rect.left, vw - width - 8));
  let top = rect.bottom + 6;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  // Flip above the anchor when there is no room below.
  requestAnimationFrame(() => {
    const h = el.offsetHeight || 0;
    if (top + h > vh - 8 && rect.top - h - 6 > 8) {
      el.style.top = `${Math.max(8, rect.top - h - 6)}px`;
    }
    left = Math.max(8, Math.min(rect.left, vw - (el.offsetWidth || width) - 8));
    el.style.left = `${left}px`;
  });
}

function showGroupPopover(el, anchorEl) {
  closeGroupPopovers();
  activePopover = el;
  activePopoverAnchor = anchorEl || null;
  document.body.appendChild(el);
  positionPopover(el, anchorEl);
  popoverOutsideHandler = event => {
    if (el.contains(event.target)) return;
    if (activePopoverAnchor && activePopoverAnchor.contains?.(event.target)) return;
    closeGroupPopovers();
  };
  popoverKeyHandler = event => {
    if (event.key === 'Escape') closeGroupPopovers();
  };
  popoverReflowHandler = event => {
    if (!activePopover) return;
    if (event?.type === 'scroll' && activePopover.contains?.(event.target)) return;
    if (activePopoverAnchor && !activePopoverAnchor.isConnected) { closeGroupPopovers(); return; }
    if (activePopoverAnchor) positionPopover(activePopover, activePopoverAnchor);
  };
  document.addEventListener('pointerdown', popoverOutsideHandler, true);
  document.addEventListener('keydown', popoverKeyHandler, true);
  document.addEventListener('scroll', popoverReflowHandler, true);
  window.addEventListener('resize', popoverReflowHandler);
  const focusTarget = el.querySelector('[data-autofocus]') || el.querySelector('input, textarea, button');
  try { focusTarget?.focus(); } catch (_) {}
}

function displayNameFor(addr) {
  const live = (() => { try { return ctx?.findAircraftByAddress?.(addr); } catch (_) { return null; } })();
  if (live) {
    try { return ctx?.displayName?.(live) || addr.toUpperCase(); } catch (_) { return addr.toUpperCase(); }
  }
  try {
    const cached = ctx?.nameForAddress?.(addr);
    if (cached) return cached;
  } catch (_) {}
  return String(addr || '').toUpperCase();
}

function afterMembershipChanged(addr) {
  try { ctx?.afterGroupMembershipChange?.(addr); } catch (_) {}
  try { ctx?.render?.(); } catch (_) {}
}

// --- group picker (list row ★ / popup Groups button) ---
export function openGroupPicker(anchorEl, addr) {
  if (typeof document === 'undefined') return;
  const key = cleanMemberId(addr);
  if (!key) return;
  const el = document.createElement('div');
  el.className = 'group-popover group-picker-popover';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', `Groups for ${displayNameFor(key)}`);
  const visibleGroups = groups.filter(g => !g.archived);
  const memberGroupIds = new Set(groupsFor(key).map(g => g.id));
  const hasCustom = (() => { try { return ctx?.hasCustomAircraftColor?.(key) === true; } catch (_) { return false; } })();
  el.innerHTML = `<div class="group-popover-title">Add ${esc(displayNameFor(key))} to…</div>`
    + `<div class="group-picker-rows">`
    + (visibleGroups.length
      ? visibleGroups.map(g => {
        const checked = memberGroupIds.has(g.id);
        return `<label class="group-picker-row"><input type="checkbox" data-group-check="${esc(g.id)}"${checked ? ' checked' : ''}>`
          + `<span class="group-filter-dot" style="background:${g.color ? esc(g.color) : 'var(--muted)'}" aria-hidden="true"></span>`
          + `<span class="group-picker-name">${esc(g.name)}</span>`
          + `<span class="muted group-picker-count" data-group-count="${esc(g.id)}">${g.members.length}</span></label>`;
      }).join('')
      : '<div class="muted group-picker-empty">No groups yet — create one below.</div>')
    + `</div>`
    + `<div class="group-picker-new"><input type="text" class="group-new-name" placeholder="New group name" maxlength="40" aria-label="New group name">`
    + `<button type="button" class="comp-btn group-create-btn">Create</button></div>`
    + (hasCustom ? `<div class="group-picker-new"><button type="button" class="comp-btn" data-reset-custom-color>Reset custom colour</button></div>` : '');
  showGroupPopover(el, anchorEl);

  el.addEventListener('change', event => {
    const cb = event.target.closest?.('[data-group-check]');
    if (!cb) return;
    // Set-from-checked semantics (touch-safe: sync events can double-fire).
    setGroupMember(cb.dataset.groupCheck, key, cb.checked);
    const g = groupById(cb.dataset.groupCheck);
    const countEl = el.querySelector(`[data-group-count="${CSS.escape(cb.dataset.groupCheck)}"]`);
    if (g && countEl) countEl.textContent = String(g.members.length);
    afterMembershipChanged(key);
  });
  const createFromInput = () => {
    const input = el.querySelector('.group-new-name');
    const name = cleanGroupName(input?.value);
    if (!name) { ctx?.showToast?.('Enter a group name'); input?.focus(); return; }
    let g = groups.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (g && g.archived) setGroupArchived(g.id, false);
    if (!g) g = createGroup(name, { members: [key] });
    if (!g) { ctx?.showToast?.('Could not create that group'); return; }
    setGroupMember(g.id, key, true);
    const rows = el.querySelector('.group-picker-rows');
    const emptyNote = el.querySelector('.group-picker-empty');
    if (emptyNote) emptyNote.remove();
    if (!el.querySelector(`[data-group-check="${CSS.escape(g.id)}"]`)) {
      const label = document.createElement('label');
      label.className = 'group-picker-row';
      label.innerHTML = `<input type="checkbox" data-group-check="${esc(g.id)}" checked>`
        + `<span class="group-filter-dot" style="background:${g.color ? esc(g.color) : 'var(--muted)'}" aria-hidden="true"></span>`
        + `<span class="group-picker-name">${esc(g.name)}</span>`
        + `<span class="muted group-picker-count" data-group-count="${esc(g.id)}">${g.members.length}</span>`;
      rows?.appendChild(label);
    } else {
      const cb = el.querySelector(`[data-group-check="${CSS.escape(g.id)}"]`);
      if (cb) cb.checked = true;
      const countEl = el.querySelector(`[data-group-count="${CSS.escape(g.id)}"]`);
      if (countEl) countEl.textContent = String(g.members.length);
    }
    if (input) { input.value = ''; input.focus(); }
    afterMembershipChanged(key);
  };
  el.querySelector('[data-reset-custom-color]')?.addEventListener('click', () => {
    try { ctx?.clearCustomAircraftColor?.(key); } catch (_) {}
    ctx?.showToast?.('Custom colour cleared');
    closeGroupPopovers();
    afterMembershipChanged(key);
  });
  el.querySelector('.group-create-btn')?.addEventListener('click', createFromInput);
  el.querySelector('.group-new-name')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); createFromInput(); }
  });
}

// --- manage menu (⋯ in a group header) ---
function openGroupManageMenu(anchorEl, id) {
  const g = groupById(id);
  if (!g || typeof document === 'undefined') return;
  const el = document.createElement('div');
  el.className = 'group-popover group-menu-popover';
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', `Manage ${g.name}`);
  const others = groups.filter(x => x.id !== id && !x.archived);
  el.innerHTML = `<div class="group-popover-title">${esc(g.name)}</div>`
    + `<div class="group-menu-actions">`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="rename">Rename…</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="random">Random colours</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="up">Move up</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="down">Move down</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="duplicate">Duplicate</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="merge">Merge into…</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="archive">${g.archived ? 'Unarchive' : 'Archive'}</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="export-text">Export roster</button>`
    + `<button type="button" class="group-menu-item" role="menuitem" data-menu-act="export-json">Export JSON</button>`
    + `<button type="button" class="group-menu-item group-menu-danger" role="menuitem" data-menu-act="delete">Delete…</button>`
    + `</div>`
    + `<div class="group-menu-sub" hidden></div>`;
  showGroupPopover(el, anchorEl);

  const confirm = async message => {
    try {
      if (typeof ctx?.confirmDialog === 'function') return await ctx.confirmDialog(message);
      if (typeof window !== 'undefined' && typeof window.confirm === 'function') return window.confirm(message);
    } catch (_) {}
    return true;
  };
  const closeAfter = fn => async () => { await fn(); closeGroupPopovers(); };

  el.addEventListener('click', async event => {
    const btn = event.target.closest?.('[data-menu-act]');
    const mergeBtn = event.target.closest?.('[data-merge-target]');
    if (mergeBtn) {
      if (g.members.length && !(await confirm(`Merge “${g.name}” (${g.members.length} members) into “${groupById(mergeBtn.dataset.mergeTarget)?.name}”? The source group will be deleted.`))) return;
      mergeGroupInto(id, mergeBtn.dataset.mergeTarget);
      closeAfter(async () => {})();
      try { ctx?.render?.(); } catch (_) {}
      return;
    }
    if (!btn) return;
    const act = btn.dataset.menuAct;
    if (act === 'rename') {
      const sub = el.querySelector('.group-menu-sub');
      sub.hidden = false;
      sub.innerHTML = `<div class="group-picker-new"><input type="text" class="group-rename-input" data-autofocus maxlength="40" value="${esc(g.name)}" aria-label="Group name">`
        + `<button type="button" class="comp-btn group-rename-save">Save</button></div>`;
      const input = sub.querySelector('.group-rename-input');
      input?.focus(); input?.select?.();
      const save = () => {
        if (renameGroup(id, input?.value)) { closeGroupPopovers(); try { ctx?.render?.(); } catch (_) {} }
        else ctx?.showToast?.('That name is taken or invalid');
      };
      sub.querySelector('.group-rename-save')?.addEventListener('click', save);
      input?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
      return;
    }
    if (act === 'random') { setGroupColor(id, null); closeGroupPopovers(); }
    else if (act === 'up') { moveGroup(id, -1); closeGroupPopovers(); }
    else if (act === 'down') { moveGroup(id, 1); closeGroupPopovers(); }
    else if (act === 'duplicate') { duplicateGroup(id); closeGroupPopovers(); }
    else if (act === 'archive') { setGroupArchived(id, !g.archived); closeGroupPopovers(); }
    else if (act === 'export-text') {
      try { ctx?.copyTextToClipboard?.(exportGroupText(id), 'Roster copied'); } catch (_) {}
      closeGroupPopovers();
    } else if (act === 'export-json') {
      exportGroupJsonFile([id], `paratracker-${slugForFilename(g.name)}.json`);
      closeGroupPopovers();
    } else if (act === 'delete') {
      if (await confirm(`Delete group “${g.name}” with ${g.members.length} members?`)) {
        deleteGroup(id);
        closeGroupPopovers();
      }
    } else if (act === 'merge') {
      const sub = el.querySelector('.group-menu-sub');
      sub.hidden = false;
      sub.innerHTML = others.length
        ? others.map(x => `<button type="button" class="group-menu-item" data-merge-target="${esc(x.id)}">Merge into ${esc(x.name)} (${x.members.length})</button>`).join('')
        : '<div class="muted">No other groups.</div>';
    }
    try { ctx?.render?.(); } catch (_) {}
  });
}

// --- new group / bulk seeding popover ---
export function openNewGroupPopover(anchorEl) {
  if (typeof document === 'undefined') return;
  const el = document.createElement('div');
  el.className = 'group-popover group-new-popover';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'New group');
  const selectedCount = (() => { try { return ctx?.selectedTracks?.().size || 0; } catch (_) { return 0; } })();
  let compCount = 0;
  try { compCount = ctx?.compParticipantAddresses?.()?.length || 0; } catch (_) { compCount = 0; }
  el.innerHTML = `<div class="group-popover-title">New group</div>`
    + `<input type="text" class="group-bulk-name" data-autofocus maxlength="40" placeholder="Group name" aria-label="Group name">`
    + `<textarea class="group-bulk-paste" rows="5" placeholder="Paste aircraft IDs or names, one per line…" aria-label="Paste aircraft IDs or names"></textarea>`
    + `<div class="group-bulk-seeds">`
    + `<button type="button" class="comp-btn" data-seed="selected"${selectedCount ? '' : ' disabled'}>From selected tracks (${selectedCount})</button>`
    + `<button type="button" class="comp-btn" data-seed="comp"${compCount ? '' : ' disabled'}>From competition participants</button>`
    + `</div>`
    + `<div class="group-bulk-report muted" aria-live="polite"></div>`
    + `<div class="group-picker-new"><button type="button" class="comp-btn group-bulk-create">Create group</button></div>`;
  showGroupPopover(el, anchorEl);

  let seedMembers = [];
  const report = el.querySelector('.group-bulk-report');
  el.addEventListener('click', event => {
    const seedBtn = event.target.closest?.('[data-seed]');
    if (seedBtn) {
      try {
        if (seedBtn.dataset.seed === 'selected') seedMembers = [...(ctx?.selectedTracks?.().keys() || [])];
        else seedMembers = [...(ctx?.compParticipantAddresses?.() || [])];
      } catch (_) { seedMembers = []; }
      seedMembers = cleanMembers(seedMembers);
      if (report) report.textContent = `${seedMembers.length} aircraft queued from ${seedBtn.dataset.seed === 'selected' ? 'selected tracks' : 'competition participants'}.`;
      return;
    }
    if (!event.target.closest?.('.group-bulk-create')) return;
    const name = cleanGroupName(el.querySelector('.group-bulk-name')?.value);
    if (!name) { if (report) report.textContent = 'Enter a group name.'; return; }
    if (nameTaken(name)) {
      const arch = groups.some(g => g.archived && g.name.toLowerCase() === name.toLowerCase());
      if (report) report.textContent = arch
        ? `A group named “${name}” already exists (archived — unarchive it from the Archived section).`
        : `A group named “${name}” already exists.`;
      return;
    }
    const paste = el.querySelector('.group-bulk-paste')?.value || '';
    const resolver = token => { try { return ctx?.resolveAddressToken?.(token); } catch (_) { return null; } };
    const { ids, dropped } = membersFromPaste(paste, resolver);
    const all = cleanMembers([...seedMembers, ...ids]);
    const g = createGroup(name, { members: all });
    if (!g) { if (report) report.textContent = 'Could not create that group.'; return; }
    const dropNote = dropped.length ? ` (${dropped.length} unmatched: ${dropped.slice(0, 6).join(', ')}${dropped.length > 6 ? '…' : ''})` : '';
    ctx?.showToast?.(`Group “${g.name}” created with ${g.members.length} members${dropNote}`);
    closeGroupPopovers();
    try { ctx?.render?.(); } catch (_) {}
  });
}

// --- sidebar sections ---
function buildGroupRowHtml(group, addr, nowMs, liveHint = null, lastKnownHint = null) {
  const candidate = liveHint || (() => { try { return ctx?.findAircraftByAddress?.(addr); } catch (_) { return null; } })();
  // __lastKnown entries are materialized into aircraft by live-data.js, but
  // they are not live — keep them in the Offline row branch.
  const live = candidate && !candidate.__lastKnown ? candidate : null;
  let lastKnown = live ? null : (lastKnownHint || (() => { try { return ctx?.lastKnownForAddress?.(addr) || null; } catch (_) { return null; } })());
  const lastKnownAircraft = lastKnown?.aircraft || (!live && candidate?.__lastKnown ? candidate : null);
  let name = '';
  if (live) {
    try { name = ctx?.displayName?.(live) || addr.toUpperCase(); } catch (_) { name = displayNameFor(addr); }
  } else if (lastKnownAircraft) {
    try { const n = ctx?.displayName?.(lastKnownAircraft); if (n && n !== 'Unknown') name = n; } catch (_) {}
  }
  if (!name) name = displayNameFor(addr);

  // Identical card to the main aircraft list. Live members render as the real
  // aircraft row; offline members render the same row shape from a stub plus an
  // explicit Offline status line.
  let rowObj = live;
  let offlineMeta = '';
  if (!live) {
    const seenMs = Number(lastKnown?.seenMs)
      || (lastKnownAircraft ? (Number(ctx?.displaySeenMs?.(lastKnownAircraft)) || Number(lastKnownAircraft.receiptAtMs) || Number(lastKnownAircraft.receivedAtMs) || 0) : 0);
    const posLat = Number.isFinite(lastKnownAircraft?.lat)
      ? lastKnownAircraft.lat
      : (Number.isFinite(lastKnown?.lat) ? lastKnown.lat : undefined);
    const posLon = Number.isFinite(lastKnownAircraft?.lon)
      ? lastKnownAircraft.lon
      : (Number.isFinite(lastKnown?.lon) ? lastKnown.lon : undefined);
    const hasPos = Number.isFinite(posLat) && Number.isFinite(posLon);
    rowObj = lastKnownAircraft || {
      address: addr,
      lat: posLat,
      lon: posLon,
      altitude: null,
      speed: null,
      climb: null,
      receivedAtMs: seenMs || 0,
      callsign: lastKnown?.callsign || '',
      registration: lastKnown?.registration || '',
      model: lastKnown?.model || '',
      type: lastKnown?.type || lastKnown?.aircraftType || null,
      typeName: lastKnown?.typeName || '',
    };
    if (rowObj && !rowObj.address) {
      try { rowObj = { ...rowObj, address: addr }; } catch (_) {}
    }
    if (rowObj && !rowObj.receivedAtMs && seenMs) {
      try { rowObj = { ...rowObj, receivedAtMs: seenMs }; } catch (_) {}
    }
    const posNote = hasPos ? '' : '<span style="color:var(--muted)"> · No saved position</span>';
    // Age is already shown by the normal card's age column; only mark status.
    offlineMeta = `<br><span style="color:var(--muted);font-weight:600">Offline</span>${posNote}`;
  }

  try {
    if (typeof ctx?.buildRowHtml === 'function' && rowObj) {
      let html = ctx.buildRowHtml(rowObj, nowMs, offlineMeta);
      // Tag row for group-section click handling (open last-known/live) and keep
      // group identity. Keep data-key from buildRowHtml for age refresh/selection.
      html = html.replace(
        '<div class="aircraft',
        `<div data-group-addr="${esc(addr)}" data-group-id="${esc(group.id)}" class="aircraft group-member`
      );
      // Normal rows carry action buttons (pin/group/comp) which are identical to
      // the main list; no extra remove button is added so the card stays identical.
      return html;
    }
  } catch (_) { /* fall back to card-shaped markup below */ }

  let fallbackMeta = offlineMeta;
  let fallbackAlt = '—';
  let fallbackAge = '—';
  let fallbackTs = '';
  try {
    const parts = rowObj
      ? [ctx?.displayRegistration?.(rowObj), ctx?.displayModel?.(rowObj), ctx?.typeName?.(rowObj)].filter(Boolean)
      : [];
    if (live) {
      const status = ctx?.getDisplayStatus?.(live);
      fallbackMeta = (parts.length ? esc(parts.join(' · ')) : '')
        + (status ? `<br><span style="color:var(--accent);font-weight:600">${esc(status)}</span>` : '');
    } else {
      const baseMeta = parts.length ? esc(parts.join(' · ')) : (offlineMeta ? '' : 'No saved position');
      fallbackMeta = baseMeta + offlineMeta;
    }
    if (rowObj && Number.isFinite(rowObj.altitude)) fallbackAlt = ctx?.fmtAlt?.(rowObj.altitude) || '—';
    const seenMs = rowObj ? (Number(ctx?.displaySeenMs?.(rowObj)) || Number(rowObj.receivedAtMs) || 0) : 0;
    if (seenMs > 0) {
      fallbackTs = ` data-ts="${seenMs}"`;
      if (Number.isFinite(nowMs)) {
        fallbackAge = ctx?.fmtAge?.(Math.max(0, Math.floor((nowMs - seenMs) / 1000))) || '—';
      }
    }
  } catch (_) {}
  const color = rosterMemberColor(addr);
  return `<div class="aircraft group-member" data-group-addr="${esc(addr)}" data-group-id="${esc(group.id)}" data-key="${esc(addr)}" tabindex="0" role="option" aria-selected="false" aria-label="${esc(name)}">`
    + `<div class="stripe" style="background:${esc(color)}" title="${esc(group.name)}"></div>`
    + `<div><div class="callsign"><span class="track-dot" style="background:${esc(color)}" title="${esc(group.name)} track"></span>${esc(name)}</div>`
    + `<div class="meta">${fallbackMeta}</div></div>`
    + `<div class="alt group-alt"><span>${esc(fallbackAlt)}</span><div class="age-row"><span class="age"${fallbackTs}>${esc(fallbackAge)}</span></div></div>`
    + `</div>`;
}

export function renderGroupSections(nowMs) {
  if (typeof document === 'undefined') return;
  let container = null;
  let listEl = null;
  try {
    container = ctx?.$?.('groupSections');
    listEl = ctx?.$?.('groupList');
  } catch (_) { return; }
  if (!container || !listEl) return;
  // The header (New / Export / Import) stays visible even with no groups so
  // a fresh device can import a shared JSON file; Export disables when empty.
  container.hidden = false;
  try {
    const exportBtn = ctx?.$?.('btnExportGroupsJson');
    if (exportBtn) exportBtn.disabled = groups.length === 0;
  } catch (_) {}
  const visible = groups.filter(g => !g.archived);
  const archivedGroups = groups.filter(g => g.archived);
  if (!visible.length && !archivedGroups.length) {
    sectionsSig = '';
    listEl.innerHTML = '';
    return;
  }

  // One pass over the live list indexing every address form, instead of a
  // findAircraftByAddress scan per member per render (matters at 1000s of
  // members, and this runs on the 1s tick).
  const liveForms = new Map();
  const offlineForms = new Map();
  try {
    for (const a of (ctx?.aircraftList?.() || [])) {
      if (!a) continue;
      const target = a.__lastKnown ? offlineForms : liveForms;
      for (const f of [a.address, a.liveLabel, a.ddbId, a.id]) {
        const k = f ? canonicalAddress(f) : '';
        if (k && !target.has(k)) target.set(k, a);
      }
    }
  } catch (_) {}
  const lastKnownForRow = addr => { try { return ctx?.lastKnownForAddress?.(addr) || null; } catch (_) { return null; } };
  const offlineLastKnownFor = (addr, offlineCand) => {
    const known = lastKnownForRow(addr);
    if (known || !offlineCand) return known;
    let registration = '', model = '', typeName = '';
    try { registration = ctx?.displayRegistration?.(offlineCand) || ''; } catch (_) {}
    try { model = ctx?.displayModel?.(offlineCand) || ''; } catch (_) {}
    try { typeName = ctx?.typeName?.(offlineCand) || ''; } catch (_) {}
    return {
      raw: String(offlineCand.aprsPacket || ''),
      seenMs: Number(ctx?.displaySeenMs?.(offlineCand)) || Number(offlineCand.receivedAtMs) || null,
      aircraft: offlineCand,
      registration,
      model,
      typeName,
    };
  };
  const rowNameFor = (addr, live, lastKnown) => {
    if (live) { try { return ctx?.displayName?.(live) || addr.toUpperCase(); } catch (_) {} }
    const lkA = lastKnown?.aircraft;
    if (lkA) { try { const n = ctx?.displayName?.(lkA); if (n && n !== 'Unknown') return n; } catch (_) {} }
    try { return ctx?.nameForAddress?.(addr) || String(addr).toUpperCase(); } catch (_) { return String(addr).toUpperCase(); }
  };

  let masterOn = false;
  try { masterOn = ctx?.notifyGroupsEnabled?.() === true; } catch (_) { masterOn = false; }
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const perGroup = visible.map(g => {
    const collapsed = collapsedGroupIds.has(g.id);
    let emergency = false;
    if (collapsed) {
      // Collapsed sections only show the header count + emergency dot: avoid
      // last-known parsing, name lookups and sorting hidden rows.
      let liveCount = 0;
      for (const addr of g.members) {
        const live = liveForms.get(canonicalAddress(addr)) || null;
        if (!live) continue;
        liveCount += 1;
        try { if (!emergency && ctx?.isEmergency?.(live)) emergency = true; } catch (_) {}
      }
      return { group: g, collapsed: true, liveRows: [], offlineRows: [], liveCount, emergency };
    }
    const liveRows = [];
    const offlineRows = [];
    for (const addr of g.members) {
      const key = canonicalAddress(addr);
      const live = liveForms.get(key) || null;
      const offlineCand = live ? null : (offlineForms.get(key) || null);
      const lastKnown = live ? null : offlineLastKnownFor(addr, offlineCand);
      const row = { addr, live, lastKnown, name: rowNameFor(addr, live, lastKnown) };
      if (live) {
        liveRows.push(row);
        try { if (!emergency && ctx?.isEmergency?.(live)) emergency = true; } catch (_) {}
      } else offlineRows.push(row);
    }
    return { group: g, collapsed: false, liveRows, offlineRows, liveCount: liveRows.length, emergency };
  });

  // No time bucket here: ages tick in place via the 1 s [data-ts] updater, so
  // identical data must not rebuild the whole sidebar (and destroy focus).
  const sigParts = [`v${groupsVersion}`, `m${masterOn ? 1 : 0}`,
    `c${[...collapsedGroupIds].join(',')}`, `a${[...showAllGroupIds].join(',')}`];
  for (const pg of perGroup) {
    const g = pg.group;
    sigParts.push(`${g.id}|${g.name}|${g.color || ''}|${g.notify ? 1 : 0}|${g.members.length}|${pg.liveCount}|${pg.emergency ? 1 : 0}`);
    if (pg.collapsed) continue;
    for (const r of [...pg.liveRows, ...pg.offlineRows]) {
      const live = r.live;
      if (live) {
        sigParts.push(`${r.addr}|${r.name}|${ctx?.getDisplayStatus?.(live) || ''}|${live.altitude ?? ''}|${ctx?.displaySeenMs?.(live) || live.receivedAtMs || ''}|${rosterMemberColor(r.addr)}`);
      } else {
        const lk = r.lastKnown;
        const lkA = lk?.aircraft;
        sigParts.push(`${r.addr}|${r.name}|-|${lk?.seenMs || ''}|${lk?.registration || ''}|${lk?.model || ''}|${lk?.typeName || ''}|${lkA?.altitude ?? ''}|${lkA?.streamName || ''}`);
      }
    }
  }
  sigParts.push(`arch${archivedCollapsed ? 1 : 0}|` + archivedGroups.map(g => `${g.id}|${g.name}|${g.members.length}|${g.color || ''}|${g.notify ? 1 : 0}`).join(';'));
  const sig = sigParts.join(';');
  if (sig === sectionsSig) return;
  sectionsSig = sig;

  // Sort only when something actually changed; the 1 s ticker must stay cheap.
  const byName = (a, b) => NAME_COLLATOR.compare(a.name, b.name);
  for (const pg of perGroup) {
    if (pg.collapsed) continue;
    pg.liveRows.sort(byName);
    pg.offlineRows.sort(byName);
  }

  listEl.innerHTML = perGroup.map(pg => {
    const g = pg.group;
    const collapsed = pg.collapsed;
    const showAll = showAllGroupIds.has(g.id);
    const bellTitle = g.notify
      ? (masterOn ? 'Notifications on for this group' : 'Groups preference off — bell still armed')
      : 'Notify for this group';
    let shownRows = collapsed ? [] : [...pg.liveRows, ...pg.offlineRows];
    let hiddenCount = 0;
    if (!collapsed && !showAll && shownRows.length > SIDEBAR_ROW_CAP) {
      hiddenCount = shownRows.length - SIDEBAR_ROW_CAP;
      shownRows = shownRows.slice(0, SIDEBAR_ROW_CAP);
    }
    const panelHtml = collapsed ? '' : `<div class="aircraft-list alerts-list groups-list" role="listbox" aria-label="${esc(g.name)}">`
      + shownRows.map(r => buildGroupRowHtml(g, r.addr, now, r.live, r.lastKnown)).join('')
      + `</div>`
      + (hiddenCount ? `<button type="button" class="comp-btn group-show-all" data-group-show-all="${esc(g.id)}">Show all (${g.members.length})</button>` : '');
    return `<div class="group-section" data-group-section="${esc(g.id)}">`
      + `<div class="section-head section-head-toggle group-head${collapsed ? ' collapsed' : ''}">`
      + `<input type="color" class="comp-stripe-picker group-color-picker${g.color ? '' : ' is-random'}" data-group-color="${esc(g.id)}" value="${g.color ? esc(g.color) : '#38bdf8'}" title="${g.color ? 'Group fleet colour — click to change' : 'Random colours — click to paint the group one colour'}" aria-label="${esc(g.name)} fleet colour">`
      + (g.color ? `<span class="comp-stripe-reset group-color-reset" role="button" tabindex="0" data-group-color-reset="${esc(g.id)}" aria-label="Restore random colours for ${esc(g.name)}" title="Restore random colours">↺</span>` : '')
      + `<button type="button" class="section-toggle-btn group-toggle" data-group-toggle="${esc(g.id)}" aria-expanded="${String(!collapsed)}" aria-controls="group-panel-${esc(g.id)}">`
      + `<span class="group-title"><span class="group-name">${esc(g.name)}</span>`
      + (pg.emergency ? '<span class="group-emergency-dot" title="Emergency member live" aria-label="Emergency member live"></span>' : '')
      + `</span>`
      + `<span class="section-meta"><span class="muted">${pg.liveCount}/${g.members.length}</span><span class="section-caret" aria-hidden="true">▾</span></span>`
      + `</button>`
      + `<span class="group-bell${g.notify ? ' active' : ''}" role="button" tabindex="0" data-group-bell="${esc(g.id)}" aria-pressed="${String(g.notify)}" aria-label="Notifications for ${esc(g.name)}" title="${esc(bellTitle)}">🔔</span>`
      + `<span class="group-menu-btn" role="button" tabindex="0" data-group-menu="${esc(g.id)}" aria-label="Manage ${esc(g.name)}" title="Manage group">⋯</span>`
      + `</div>`
      + `<div class="group-panel alerts-panel" id="group-panel-${esc(g.id)}" ${collapsed ? 'hidden' : ''}>`
      + panelHtml
      + `</div></div>`;
  }).join('') + (archivedGroups.length ? `<div class="group-section group-archived-section">
      <div class="section-head section-head-toggle group-head${archivedCollapsed ? ' collapsed' : ''}">
        <button type="button" class="section-toggle-btn" data-group-archived-toggle aria-expanded="${String(!archivedCollapsed)}">
          <span class="group-title"><span class="group-name">Archived</span></span>
          <span class="section-meta"><span class="muted">${archivedGroups.length}</span><span class="section-caret" aria-hidden="true">▾</span></span>
        </button>
      </div>
      ${archivedCollapsed ? '' : `<div class="group-panel group-archived-panel">` + archivedGroups.map(g => `<div class="group-archived-row"><span class="group-filter-dot" style="background:${g.color ? esc(g.color) : 'var(--muted)'}" aria-hidden="true"></span><span class="group-archived-name">${esc(g.name)}</span><span class="muted">${g.members.length} members</span><button type="button" class="comp-btn" data-group-unarchive="${esc(g.id)}">Unarchive</button><span class="group-menu-btn" role="button" tabindex="0" data-group-menu="${esc(g.id)}" aria-label="Manage ${esc(g.name)}" title="Manage group">⋯</span></div>`).join('') + `</div>`}
    </div>` : '');
}

async function handleBellClick(id) {
  const g = groupById(id);
  if (!g) return;
  if (!g.notify) {
    try { await ctx?.ensureNotifyPermission?.(); } catch (_) {}
    setGroupNotify(id, true); // fires onGroupNotifyEnabled -> master pref on
  } else {
    setGroupNotify(id, false);
  }
  try { ctx?.render?.(); } catch (_) {}
}

function openGroupRow(addr) {
  if (ctx?.replayActive?.()) {
    try { ctx?.showToast?.('Exit replay to open an aircraft on the map.', 2200); } catch (_) {}
    return;
  }
  let live = null;
  try { live = ctx?.findAircraftByAddress?.(addr); } catch (_) { live = null; }
  if (live && !live.__lastKnown) {
    try { ctx?.revealMapForListAction?.(); } catch (_) {}
    // Same selection as the main aircraft list: select the member (track + HUD),
    // centre the 2D/3D marker with the altitude correction and open the popup.
    // Live Flymaster/alias members may be stored under a synthetic key: pass the
    // resolved live address so marker/popup lookups hit the real marker.
    try { ctx?.selectAircraftFromList?.(live.address || addr, false, live); } catch (_) {}
    return;
  }
  try {
    if (typeof ctx?.openLastKnownGroupMember === 'function') {
      void Promise.resolve(ctx.openLastKnownGroupMember(addr)).catch(() => {});
      return;
    }
  } catch (_) {}
  try { ctx?.showToast?.('No last known position available.', 2600); } catch (_) {}
}

function registerSectionsDom() {
  if (typeof document === 'undefined') return;
  let container = null;
  try { container = ctx?.$?.('groupSections'); } catch (_) { container = null; }
  if (container && !container.dataset.groupsWired) {
    container.dataset.groupsWired = '1';
    container.addEventListener('click', event => {
      const bell = event.target.closest?.('[data-group-bell]');
      if (bell) { event.stopPropagation(); void handleBellClick(bell.dataset.groupBell); return; }
      const menu = event.target.closest?.('[data-group-menu]');
      if (menu) { event.stopPropagation(); openGroupManageMenu(menu, menu.dataset.groupMenu); return; }
      const reset = event.target.closest?.('[data-group-color-reset]');
      if (reset) { event.stopPropagation(); setGroupColor(reset.dataset.groupColorReset, null); try { ctx?.render?.(); } catch (_) {} return; }
      if (event.target.closest?.('[data-group-color]')) return; // picker click never toggles
      const unarchiveBtn = event.target.closest?.('[data-group-unarchive]');
      if (unarchiveBtn) {
        event.stopPropagation();
        setGroupArchived(unarchiveBtn.dataset.groupUnarchive, false);
        try { ctx?.render?.(); } catch (_) {}
        return;
      }
      if (event.target.closest?.('[data-group-archived-toggle]')) {
        archivedCollapsed = !archivedCollapsed;
        sectionsSig = '';
        try { ctx?.render?.(); } catch (_) {}
        return;
      }
      const showAllBtn = event.target.closest?.('[data-group-show-all]');
      if (showAllBtn) {
        showAllGroupIds.add(showAllBtn.dataset.groupShowAll);
        sectionsSig = '';
        try { ctx?.render?.(); } catch (_) {}
        return;
      }
      const toggle = event.target.closest?.('[data-group-toggle]');
      if (toggle) {
        const id = toggle.dataset.groupToggle;
        if (collapsedGroupIds.has(id)) collapsedGroupIds.delete(id); else collapsedGroupIds.add(id);
        saveCollapsed();
        sectionsSig = '';
        try { ctx?.render?.(); } catch (_) {}
        return;
      }
      // Normal aircraft-row action buttons (identical card). Handle them here
      // because this container is outside #aircraftList's click handler.
      const trackColor = event.target.closest?.('.track-color-input');
      if (trackColor) { event.stopPropagation(); return; }
      const pinBtn = event.target.closest?.('.pin-btn');
      if (pinBtn) { event.stopPropagation(); try { ctx?.togglePin?.(pinBtn.dataset.pin); } catch (_) {} return; }
      const compAddBtn = event.target.closest?.('[data-comp-add]');
      if (compAddBtn) { event.stopPropagation(); try { ctx?.toggleCompetitionPilot?.(compAddBtn.dataset.compAdd, event.target.closest('.aircraft')?.__compTaskId || undefined); } catch (_) {} return; }
      const retrieveBtn = event.target.closest?.('[data-comp-retrieve]');
      if (retrieveBtn) { event.stopPropagation(); try { ctx?.toggleCompetitionRetrieve?.(retrieveBtn.dataset.compRetrieve, event.target.closest('.aircraft')?.__compTaskId || undefined); } catch (_) {} return; }
      const groupBtn = event.target.closest?.('[data-group]');
      if (groupBtn) { event.stopPropagation(); try { ctx?.openGroupPicker?.(groupBtn, groupBtn.dataset.group); } catch (_) {} return; }
      const row = event.target.closest?.('[data-group-addr]');
      if (row) openGroupRow(row.dataset.groupAddr);
    });
    container.addEventListener('keydown', event => {
      const interactive = event.target.closest?.('[data-group-bell], [data-group-menu], [data-group-color-reset]');
      if (interactive && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        event.stopPropagation();
        if (interactive.dataset.groupBell) void handleBellClick(interactive.dataset.groupBell);
        else if (interactive.dataset.groupMenu) openGroupManageMenu(interactive, interactive.dataset.groupMenu);
        else if (interactive.dataset.groupColorReset) setGroupColor(interactive.dataset.groupColorReset, null);
        try { ctx?.render?.(); } catch (_) {}
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const row = event.target.closest?.('[data-group-addr]');
        if (!row) return;
        const panel = row.closest('.group-panel');
        if (!panel) return;
        const rows = [...panel.querySelectorAll('[data-group-addr]')];
        const idx = rows.indexOf(row);
        const next = rows[idx + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) { event.preventDefault(); next.focus(); }
        return;
      }
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target.closest?.('.pin-btn, [data-comp-add], [data-comp-retrieve], [data-group], .track-color-input')) return; // native button handles it
      const row = event.target.closest?.('[data-group-addr]');
      if (!row) return;
      event.preventDefault();
      openGroupRow(row.dataset.groupAddr);
    });
    container.addEventListener('change', event => {
      const input = event.target.closest?.('[data-group-color]');
      if (!input) return;
      setGroupColor(input.dataset.groupColor, input.value);
      try { ctx?.render?.(); } catch (_) {}
    });
  }

  // Sections-header actions (static markup in index.html).
  try {
    const newBtn = ctx?.$?.('btnNewGroup');
    if (newBtn && !newBtn.dataset.groupsWired) {
      newBtn.dataset.groupsWired = '1';
      newBtn.addEventListener('click', () => openNewGroupPopover(newBtn));
    }
    const exportBtn = ctx?.$?.('btnExportGroupsJson');
    if (exportBtn && !exportBtn.dataset.groupsWired) {
      exportBtn.dataset.groupsWired = '1';
      exportBtn.addEventListener('click', () => {
        if (!groups.length) { ctx?.showToast?.('No groups to export'); return; }
        if (groups.length > 1) openGroupExportPopover(exportBtn);
        else exportGroupJsonFile(null, groupsExportFilename(false));
      });
    }
    const importBtn = ctx?.$?.('btnImportGroupsJson');
    const fileInput = ctx?.$?.('groupJsonInput');
    if (importBtn && fileInput && !importBtn.dataset.groupsWired) {
      importBtn.dataset.groupsWired = '1';
      importBtn.addEventListener('click', () => fileInput.click());
    }
    if (fileInput && !fileInput.dataset.groupsWired) {
      fileInput.dataset.groupsWired = '1';
      fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (file) void importGroupsJsonFile(file);
      });
    }
  } catch (_) {}
}

// --- init ---
export function initGroups(c) {
  ctx = c || null;
  loadGroups();
  setGroupProvider(() => ({ version: groupsVersion, groups }));
  registerSectionsDom();
}

export const GROUPS_CONSTANTS = {
  GROUPS_STORAGE_KEY,
  LEGACY_BUDDIES_STORAGE_KEY,
  LEGACY_COLLAPSED_STORAGE_KEY,
  MAX_GROUPS,
  MAX_MEMBERS_PER_GROUP,
};
