// Shared roster logic for competitions and aircraft groups: stable
// per-pilot colours, member-colour precedence, membership predicates,
// only-roster filtering, keep-alive and notify matching. Competitions
// (comp.js task data/overrides/standings) and groups (groups.js state/UI)
// each plug in through a thin adapter; neither duplicates colour/filter
// logic. Membership alone NEVER selects, focuses or halos an aircraft —
// only manual selection does.
import { canonicalAddress } from './utils.js';

export const TRACK_COLORS = ['#38bdf8', '#f97316', '#a855f7', '#22c55e', '#f43f5e', '#eab308', '#ec4899', '#14b8a6', '#818cf8', '#84cc16'];

const COMP_FLEET_COLOR_KEY = 'ogn_comp_fleet_color';
const COMP_AUTO_COLORS_KEY = 'ogn_comp_auto_colors_v1';
const COMP_AUTO_COLORS_MAX = 400;
const CUSTOM_AIRCRAFT_COLORS_KEY = 'ogn_aircraft_colors_v1';

function storageGet(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (_) {}
}
function storageRemove(key) {
  try { localStorage.removeItem(key); } catch (_) {}
}

// --- ctx (live app state reached through getters, set by initRoster) ---
let rosterCtx = null;
const emptySet = () => new Set();
const emptyMap = () => new Map();
function selectedTracksMap() {
  try { return rosterCtx?.selectedTracks?.() || emptyMap(); } catch (_) { return emptyMap(); }
}
function autoSelectedSet() {
  try { return rosterCtx?.autoSelectedTracks?.() || emptySet(); } catch (_) { return emptySet(); }
}
function compIsMemberSafe(addr) {
  try { return !!(rosterCtx?.compIsMember?.(addr)); } catch (_) { return false; }
}

export function initRoster(c) {
  rosterCtx = c || null;
}

// --- Competition fleet colour (optional one-colour override) ---
let fleetColorState = (() => {
  const saved = storageGet(COMP_FLEET_COLOR_KEY) || '';
  return /^#[0-9a-f]{6}$/i.test(saved) ? saved.toLowerCase() : null;
})();

export function compFleetColor() {
  return fleetColorState;
}

export function setCompFleetColor(color) {
  if (color == null || color === '') {
    fleetColorState = null;
    storageRemove(COMP_FLEET_COLOR_KEY);
    return true;
  }
  const c = String(color).toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c)) return false;
  fleetColorState = c;
  storageSet(COMP_FLEET_COLOR_KEY, c);
  return true;
}

// --- Stable per-pilot random colours (persisted; first-free palette) ---
const rosterAutoColors = new Map();
try {
  const savedAuto = JSON.parse(storageGet(COMP_AUTO_COLORS_KEY) || '{}');
  if (savedAuto && typeof savedAuto === 'object') {
    for (const [k, v] of Object.entries(savedAuto)) {
      if (/^#[0-9a-f]{6}$/i.test(v)) rosterAutoColors.set(canonicalAddress(k), String(v).toLowerCase());
    }
  }
} catch (_) {}

function saveRosterAutoColors() {
  try {
    // Bound storage: drop the oldest assignments (Map keeps insertion order).
    while (rosterAutoColors.size > COMP_AUTO_COLORS_MAX) {
      const oldest = rosterAutoColors.keys().next().value;
      if (oldest == null) break;
      rosterAutoColors.delete(oldest);
    }
    storageSet(COMP_AUTO_COLORS_KEY, JSON.stringify(Object.fromEntries(rosterAutoColors)));
  } catch (_) {}
}

// Coalesce persistence of newly assigned pilot colours: a first competition
// render can assign hundreds of pilots in one synchronous pass, and writing
// localStorage per pilot caused avoidable main-thread jank.
let rosterAutoColorsSaveScheduled = false;
function scheduleRosterAutoColorsSave() {
  if (rosterAutoColorsSaveScheduled) return;
  rosterAutoColorsSaveScheduled = true;
  const flush = () => { rosterAutoColorsSaveScheduled = false; saveRosterAutoColors(); };
  if (typeof queueMicrotask === 'function') queueMicrotask(flush);
  else setTimeout(flush, 0);
}

export function stableRosterColor(addr) {
  const key = canonicalAddress(addr);
  if (!key) return TRACK_COLORS[0];
  let c = rosterAutoColors.get(key);
  if (!c) {
    const used = new Set(rosterAutoColors.values());
    c = TRACK_COLORS.find(col => !used.has(col)) || TRACK_COLORS[rosterAutoColors.size % TRACK_COLORS.length];
    rosterAutoColors.set(key, c);
    scheduleRosterAutoColorsSave();
  }
  return c;
}

// --- Per-aircraft explicit colour overrides ---
export const customAircraftColors = new Map();
try {
  const savedCustom = JSON.parse(storageGet(CUSTOM_AIRCRAFT_COLORS_KEY) || '{}');
  if (savedCustom && typeof savedCustom === 'object') {
    for (const [key, value] of Object.entries(savedCustom)) {
      if (/^#[0-9a-f]{6}$/i.test(value)) customAircraftColors.set(canonicalAddress(key), String(value).toLowerCase());
    }
  }
} catch (_) {}

export function saveCustomAircraftColors() {
  storageSet(CUSTOM_AIRCRAFT_COLORS_KEY, JSON.stringify(Object.fromEntries(customAircraftColors)));
}

// Auto-selected tracks keep their random palette colour; an explicit choice
// (manual selection or a stored override) wins everywhere, including replay.
export function aircraftColorOverride(addr) {
  if (!addr) return null;
  const key = canonicalAddress(addr);
  return autoSelectedSet().has(key) ? null : (customAircraftColors.get(key) || null);
}

export function clearCustomAircraftColor(addr) {
  const key = canonicalAddress(addr);
  if (!key || !customAircraftColors.has(key)) return false;
  customAircraftColors.delete(key);
  saveCustomAircraftColors();
  return true;
}

export function seedCustomAircraftColor(addr, color) {
  const key = canonicalAddress(addr);
  const c = String(color || '').toLowerCase();
  if (!key || !/^#[0-9a-f]{6}$/.test(c)) return false;
  if (customAircraftColors.has(key)) return false;
  customAircraftColors.set(key, c);
  saveCustomAircraftColors();
  return true;
}

// --- Group provider (groups.js registers its state here) ---
let groupProvider = null;
export function setGroupProvider(fn) {
  groupProvider = typeof fn === 'function' ? fn : null;
  indexVersion = null; // force rebuild on next lookup
}

let indexVersion = null;
let indexByAddr = new Map(); // canonical addr -> Group[] (provider order, non-archived)
let indexGroupsById = new Map();

function ensureGroupIndex() {
  let data = null;
  try { data = groupProvider?.() || null; } catch (_) { data = null; }
  const version = data?.version ?? 0;
  if (indexVersion === version && data) return;
  indexVersion = version;
  indexByAddr = new Map();
  indexGroupsById = new Map();
  const list = Array.isArray(data?.groups) ? data.groups : [];
  for (const g of list) {
    if (!g || g.archived) continue; // archived groups are inactive everywhere
    indexGroupsById.set(g.id, g);
    for (const raw of g.members || []) {
      const key = canonicalAddress(raw);
      if (!key) continue;
      let arr = indexByAddr.get(key);
      if (!arr) { arr = []; indexByAddr.set(key, arr); }
      if (!arr.some(x => x.id === g.id)) arr.push(g);
    }
  }
}

export function groupsFor(addr) {
  const key = canonicalAddress(addr);
  if (!key) return [];
  ensureGroupIndex();
  // Some feeds address the same device by its CRC hex while rosters key it
  // by a synthetic form (Flymaster fly<group>_<sn>x via liveLabel). The app
  // supplies liveAddressForms so a member stored under either form matches.
  let forms = [key];
  try {
    const extra = rosterCtx?.liveAddressForms?.(key);
    if (Array.isArray(extra) && extra.length) {
      forms = [...new Set(extra.map(a => canonicalAddress(a)).filter(Boolean))];
      if (!forms.includes(key)) forms.unshift(key);
    }
  } catch (_) {}
  if (forms.length <= 1) return indexByAddr.get(key) || [];
  const found = new Set();
  for (const f of forms) for (const g of indexByAddr.get(f) || []) found.add(g.id);
  return [...indexGroupsById.values()].filter(g => found.has(g.id));
}

export function groupIdsFor(addr) {
  return groupsFor(addr).map(g => g.id);
}

export function isInAnyGroup(addr) {
  return groupsFor(addr).length > 0;
}

export function inMultipleGroups(addr) {
  return groupsFor(addr).length > 1;
}

export function fleetColorFor(addr) {
  const key = canonicalAddress(addr);
  if (!key) return null;
  if (compIsMemberSafe(key) && fleetColorState) return fleetColorState;
  for (const g of groupsFor(key)) {
    if (g.color) return g.color;
  }
  return null;
}

// Deterministic palette colour for non-competition members of random-colour
// groups: no storage write and no eviction pressure on the competition
// stable-colour map, and the same colour on every device for a shared group.
function hashRosterColor(key) {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
  return TRACK_COLORS[h % TRACK_COLORS.length];
}

// Member colour precedence: explicit per-aircraft custom > competition
// fleet > first coloured group (sidebar order; a random/null group is
// skipped) > selected-track colour > stable (competition) / hash (others).
export function rosterMemberColor(addr) {
  const key = canonicalAddress(addr);
  if (!key) return TRACK_COLORS[0];
  if (!autoSelectedSet().has(key) && customAircraftColors.has(key)) return customAircraftColors.get(key);
  const fleet = fleetColorFor(key);
  if (fleet) return fleet;
  const trackColor = selectedTracksMap().get(key)?.color;
  if (trackColor) return trackColor;
  return compIsMemberSafe(key) ? stableRosterColor(key) : hashRosterColor(key);
}

// Colour for a competition participant row/card. Like rosterMemberColor but
// the competition fleet override applies to any participant the caller hands
// us (saved-task rows may not be in the visible-task union), as before groups.
export function compParticipantColor(addr) {
  const key = canonicalAddress(addr);
  if (!key) return TRACK_COLORS[0];
  if (!autoSelectedSet().has(key) && customAircraftColors.has(key)) return customAircraftColors.get(key);
  if (fleetColorState) return fleetColorState;
  for (const g of groupsFor(key)) {
    if (g.color) return g.color;
  }
  const trackColor = selectedTracksMap().get(key)?.color;
  if (trackColor) return trackColor;
  return stableRosterColor(key);
}

export function notifyGroupMatch(addr) {
  return groupsFor(addr).some(g => g.notify === true);
}

export function rosterKeepsAlive(addr) {
  const key = canonicalAddress(addr);
  if (!key) return false;
  return compIsMemberSafe(key) || isInAnyGroup(key);
}

export function parseOnlyRosterValues(values) {
  const groupIds = new Set();
  let comp = false;
  for (const v of values || []) {
    const s = String(v || '');
    if (s === 'comp') comp = true;
    else if (s.startsWith('group:') && s.length > 'group:'.length) groupIds.add(s.slice('group:'.length));
  }
  return { comp, groupIds };
}

// Checked groups are a union; the group restriction ANDs with competition.
export function passesOnlyRosters(addr, active) {
  if (!active) return true;
  if (active.comp && !compIsMemberSafe(addr)) return false;
  if (active.groupIds && active.groupIds.size) {
    const ids = groupIdsFor(addr);
    if (!ids.some(id => active.groupIds.has(id))) return false;
  }
  return true;
}
