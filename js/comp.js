'use strict';
// Competitions feature — moved out of app.js (task model, 2D/3D rendering,
// participant engine, panel + thin shared store). App-owned internals arrive
// through the ctx object passed to initCompetitions(); app.js keeps only the
// thin integration hooks (overlay keys, popup buttons, map-click sync, G).
import { G } from './globals.js';
// Dynamic import resolved through the index.html import map to a per-file
// hashed URL (no manual ?v= copy: copying the parent's hash would defeat
// per-file versioning). comp-scoring is stateless, so a fresh instance is
// safe; globals.js/track-store.js stay static imports (shared identity).
const __compSelfUrl = new URL(import.meta.url);
const __compScoringUrl = new URL('./comp-scoring.js', __compSelfUrl);
const { compEpochMs, compElapsedHours, compPlausibleKmh, taskEarthRadiusKm, taskHaversineKm, taskPointDistanceM, taskBearingDeg, taskPointOnCircle, taskTouchPoint, taskNearestRimPoint, taskRoutePoints, renormalizeTaskDistances, taskTpIsLine, TP_TAG_TOLERANCE_M, tpUnitVector, taskTpAllowanceM, taskTpReached, taskTpRemainingM, taskSegmentDistanceM, taskTpSegmentOutsideM, taskTpLateReached, taskGrazePromotionOk, taskTotalDistanceKm, taskEssGoalSliceKm, computeTaskProgress, taskSssTurnpoint, taskStartDirection, taskLocalToEpochMs, taskSssEpochMs, taskStartWindowMs, compResultsSummary } = await import(__compScoringUrl.href);
import { trackStoreGet, trackStoreReset } from './track-store.js';
import { reanchorPanelPos } from './utils.js';

const $ = (id) => document.getElementById(id);

const TASKS_STORAGE_KEY = 'ogn_competition_tasks';
const TASK_ACTIVE_STORAGE_KEY = 'ogn_competition_task_active';
const TASK_PREFS_STORAGE_KEY = 'ogn_competition_task_prefs';

// Live app context (getters on the app side keep map/map3d/theme current).
let ctx = null;

// --- Competition task (Phase 1 MVP: local import, 2D/3D, no server) ---
const TASK_DEFAULT_PREFS = { mode3d: 'flat', fillOpacity: 0.18, showLabels: true };
let taskPrefs = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(TASK_PREFS_STORAGE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { ...TASK_DEFAULT_PREFS };
    return {
      mode3d: raw.mode3d === 'volumes' ? 'volumes' : 'flat',
      fillOpacity: Number.isFinite(Number(raw.fillOpacity)) ? Math.max(0, Math.min(1, Number(raw.fillOpacity))) : TASK_DEFAULT_PREFS.fillOpacity,
      showLabels: raw.showLabels !== false
    };
  } catch (_) { return { ...TASK_DEFAULT_PREFS }; }
})();
function saveTaskPrefs() { try { localStorage.setItem(TASK_PREFS_STORAGE_KEY, JSON.stringify(taskPrefs)); } catch (_) {} }
// Client-side task retention: final results are kept 24 h after publication
// (server results.final built_at); otherwise a saved competition is cleared
// once its task end is more than 24h past — the same basis as the server's
// shared-task expiry. Future tasks are never cleared; tasks with no
// determinable end fall back to SSS+6h (or now+6h) via taskEndMs.
function compTaskExpired(task, nowMs = Date.now(), cachedResults = null) {
  if (!task) return false;
  const finalBuiltSec = cachedResults?.final ? Number(cachedResults.built_at) || 0 : 0;
  if (finalBuiltSec > 0) return nowMs >= finalBuiltSec * 1000 + 86400000;
  const end = taskEndMs(task);
  return Number.isFinite(end) && nowMs > end + 86400000;
}
function readSavedTasks() {
  try {
    const raw = JSON.parse(localStorage.getItem(TASKS_STORAGE_KEY) || 'null');
    if (!Array.isArray(raw)) return [];
    const nowMs = Date.now();
    return raw.map((t, i) => {
      if (!t || typeof t !== 'object' || !t.task) return null;
      const task = renormalizeTaskDistances(t.task);
      repairTaskStartFromGate(task);
      return { id: String(t.id || ('task' + i)), serverId: t.serverId || null, serverExpiresAt: Number(t.serverExpiresAt) || null, name: String(t.name || 'Task').slice(0, 80), task, enabled: t.enabled !== false, cachedResults: t.cachedResults || null, pilotOverrides: t.pilotOverrides || null, visible: t.visible === true, color: (typeof t.color === 'string' && /^#[0-9a-f]{6}$/i.test(t.color)) ? t.color : null };
    }).filter(e => e && !compTaskExpired(e.task, nowMs, e.cachedResults));
  } catch (_) { return []; }
}
let savedTasks = readSavedTasks();
// cachedResults rows carry tpReachedAtMs (one timestamp per turnpoint) — the
// fattest field per row. The leaderboard table renders only the top 30 rows
// and details splits come from a clicked (rendered) row, so the per-TP
// timestamps are stripped beyond that depth when persisting. Seeding from
// results only needs status/times/made, which stay on every row; in-memory
// entries keep the full results for the session.
const COMP_CACHED_TP_DEPTH = 30;
function slimCachedResults(results) {
  if (!results || typeof results !== 'object' || !Array.isArray(results.rows)) return results || null;
  let slimmed = false;
  const rows = results.rows.map((r, i) => {
    if (i < COMP_CACHED_TP_DEPTH || !r || typeof r !== 'object' || !('tpReachedAtMs' in r)) return r;
    slimmed = true;
    const { tpReachedAtMs, ...rest } = r;
    return rest;
  });
  return slimmed ? { ...results, rows } : results;
}
let lastSavedTasksJson = null;
function saveSavedTasks() { try { lastSavedTasksJson = JSON.stringify(savedTasks.map(t => ({ id: t.id, serverId: t.serverId || null, serverExpiresAt: t.serverExpiresAt || null, name: t.name, task: t.task, enabled: t.enabled, cachedResults: slimCachedResults(t.cachedResults), pilotOverrides: t.pilotOverrides || null, visible: t.visible === true, color: t.color || null }))); localStorage.setItem(TASKS_STORAGE_KEY, lastSavedTasksJson); } catch (_) {} }
// Persist the one-time distance renormalisation for tasks from older builds.
try { saveSavedTasks(); } catch (_) {}
function readActiveTaskId() {
  // autoload the previously active task (data itself is restored above)
  try {
    const id = localStorage.getItem(TASK_ACTIVE_STORAGE_KEY);
    return (id && savedTasks.some(t => t.id === id)) ? id : null;
  } catch (_) { return null; }
}
let activeTaskId = readActiveTaskId();
// Last activated task (survives deactivation via the map Layers toggle so
// re-checking "Competition Task" can reactivate it); updated on every
// saveActiveTaskId() with a non-null id.
let lastActiveTaskId = null;
try { lastActiveTaskId = localStorage.getItem('ogn_comp_last_task') || null; } catch (_) {}
if (activeTaskId && !lastActiveTaskId) {
  lastActiveTaskId = activeTaskId;
  try { localStorage.setItem('ogn_comp_last_task', activeTaskId); } catch (_) {}
}
let mapLayerTaskSnapshot = null; // {activeId, visibleIds} captured on map-layer uncheck
applyPrimaryOnlyVisibility();
// Multi-tab sync: another tab's saves used to be silently overwritten by
// this tab's stale in-memory savedTasks on its next save (new tasks created
// in tab B vanished when tab A next saved). Re-read on storage events;
// identical-content guard prevents ping-pong (ensurePrimaryVisible may
// re-save once, then both sides converge).
function applyExternalSavedTasks() {
  savedTasks = readSavedTasks();
  activeTaskId = readActiveTaskId();
  if (activeTaskId) { lastActiveTaskId = activeTaskId; try { localStorage.setItem('ogn_comp_last_task', activeTaskId); } catch (_) {} }
  const entry = getActiveTaskEntry();
  competitionPilotOverrides = normalizeCompOverrides(entry?.pilotOverrides || { add: [], remove: [], retrieve: [] });
  resetCompetitionParticipants();
  syncTaskLayer();
  renderSavedTasks();
  renderTaskSummary();
  if (entry?.serverId) refreshSharedTaskState(entry);
}
try {
  window.addEventListener('storage', e => {
    if (!ctx) return;
    if (e.key === TASKS_STORAGE_KEY) {
      if (e.newValue === lastSavedTasksJson) return;
      applyExternalSavedTasks();
    } else if (e.key === TASK_ACTIVE_STORAGE_KEY) {
      const id = readActiveTaskId();
      if (id === activeTaskId) return;
      activeTaskId = id;
      if (id) { lastActiveTaskId = id; try { localStorage.setItem('ogn_comp_last_task', id); } catch (_) {} }
      applyPrimaryOnlyVisibility();
      const entry = getActiveTaskEntry();
      competitionPilotOverrides = normalizeCompOverrides(entry?.pilotOverrides || { add: [], remove: [], retrieve: [] });
      resetCompetitionParticipants();
      syncTaskLayer();
      if (entry?.serverId) refreshSharedTaskState(entry);
    }
  });
} catch (_) {}
function saveActiveTaskId() {
  try {
    if (activeTaskId) {
      localStorage.setItem(TASK_ACTIVE_STORAGE_KEY, activeTaskId);
      lastActiveTaskId = activeTaskId;
      localStorage.setItem('ogn_comp_last_task', activeTaskId);
    } else localStorage.removeItem(TASK_ACTIVE_STORAGE_KEY);
  } catch (_) {}
}
// Map Layers toggle for "Competition Task": unchecking deactivates the
// active task (and hides every variant so syncTaskLayer cannot resurrect
// the layer); re-checking restores the snapshot taken at uncheck, or
// sole-activates the last active task if it is still saved/unexpired.
function deactivateTasksFromMapLayer() {
  const prevActiveId = activeTaskId;
  if (!prevActiveId && !savedTasks.some(t => t.visible === true)) return;
  mapLayerTaskSnapshot = {
    activeId: prevActiveId || null,
    visibleIds: savedTasks.filter(t => t.visible === true).map(t => t.id),
  };
  if (prevActiveId) {
    if (compReplayTaskId === prevActiveId) {
      try { if (G.replayActive) G.setReplayMode(false); } catch (_) {}
    }
    activeTaskId = null;
    saveActiveTaskId();
    competitionPilotOverrides = normalizeCompOverrides({ add: [], remove: [], retrieve: [] });
    compDetailAddr = null;
    resetCompetitionParticipants(prevActiveId);
  }
  for (const t of savedTasks) t.visible = false;
  saveSavedTasks();
  syncTaskLayer();
  syncFlymasterConfig();
  syncAirtribuneConfig();
  scheduleAutoTopSync();
  if (prevActiveId) ctx.showToast('Task cleared from map.', 2000);
}
function reactivateTaskFromMapLayer() {
  if (activeTaskId || visibleTaskEntries().length) return;
  const snap = mapLayerTaskSnapshot;
  const targetId = snap?.activeId || lastActiveTaskId;
  if (!targetId) return;
  const entry = savedTasks.find(t => t.id === targetId);
  if (!entry || compTaskExpired(entry.task, Date.now(), entry.cachedResults)) return;
  activeTaskId = targetId;
  saveActiveTaskId();
  if (snap && Array.isArray(snap.visibleIds) && snap.visibleIds.length) {
    const vis = new Set(snap.visibleIds.filter(id => savedTasks.some(t => t.id === id)));
    for (const t of savedTasks) t.visible = vis.has(t.id);
    entry.visible = true;
    saveSavedTasks();
  } else {
    deactivateOtherEntries(targetId);
  }
  mapLayerTaskSnapshot = null;
  competitionPilotOverrides = normalizeCompOverrides(entry.pilotOverrides || { add: [], remove: [], retrieve: [] });
  resetCompetitionParticipants();
  syncTaskLayer();
  refreshSharedTaskState(entry);
  syncFlymasterConfig();
  syncAirtribuneConfig();
  scheduleAutoTopSync();
}
// --- MT-1: simultaneous task variants (visible set + primary) ----------------
// The primary (activeTaskId) drives scoring/labels/panel exactly as before;
// additional saved tasks can be marked visible and drawn alongside (course +
// cylinders only, no TP labels/arrows — those stay primary-only). Legacy
// saves with no explicit flags show just the primary.
const MT1_TASK_COLORS = ['#38bdf8', '#f97316', '#a855f7', '#22c55e', '#f43f5e', '#eab308', '#ec4899', '#14b8a6', '#818cf8', '#84cc16'];
function visibleTaskEntries() {
  const marked = savedTasks.filter(t => t && t.visible === true);
  if (marked.length) return marked;
  const primary = savedTasks.find(t => t.id === activeTaskId);
  return primary ? [primary] : [];
}
function ensurePrimaryVisible() {
  const p = savedTasks.find(t => t.id === activeTaskId);
  if (p && p.visible !== true) { p.visible = true; saveSavedTasks(); }
}
function entryCourseColor(entry, isPrimary, visIndex) {
  if (entry?.color) return entry.color;
  if (isPrimary) return MT1_TASK_COLORS[0];
  return MT1_TASK_COLORS[1 + (Math.max(0, visIndex) % (MT1_TASK_COLORS.length - 1))];
}
function setEntryVisible(id, on) {
  const entry = savedTasks.find(t => t.id === id);
  if (!entry) return;
  if (!on && id === activeTaskId) return; // primary always visible (drives labels/scoring UI)
  // Materialise the legacy implicit state (primary-only) before toggling.
  const current = new Set(visibleTaskEntries().map(t => t.id));
  if (on) current.add(id); else current.delete(id);
  for (const t of savedTasks) t.visible = current.has(t.id);
  saveSavedTasks();
  syncTaskLayer();
}
// Panel selection (saved/shared pill): the picked competition becomes the
// sole visible task; every other entry is deactivated (visible=false) until
// re-checked in Display.
function deactivateOtherEntries(selectedId) {
  for (const t of savedTasks) t.visible = (t.id === selectedId);
  saveSavedTasks();
}
// Primary-only by default (user decision Dec 15 2026): the map draws only
// the active/primary task unless the user explicitly re-checks a variant in
// Display. Boot/import/link-load activation paths previously left a prior
// primary's persisted visible=true in place, drawing yesterday's task
// underneath today's. Clears visible on every non-primary entry; Display
// re-checks (setEntryVisible) re-show a variant until the next primary
// change/boot. No-op without a valid active entry.
function applyPrimaryOnlyVisibility() {
  if (!activeTaskId || !savedTasks.some(t => t.id === activeTaskId)) return;
  let changed = false;
  for (const t of savedTasks) {
    const should = t.id === activeTaskId;
    if (!!t.visible !== should) { t.visible = should; changed = true; }
  }
  if (changed) saveSavedTasks();
}
let pendingTaskImport = null; // { task, nameMissing, timeMissing }

function taskColor(kind) {
  if (kind === 'SSS' || kind === 'START') return '#4ade80';
  if (kind === 'ESS') return '#fb923c';
  if (kind === 'GOAL' || kind === 'FINISH' || kind === 'GO') return '#ef4444';
  if (kind === 'TAKEOFF' || kind === 'LAUNCH') return '#4ade80';
  return '#f5c451';
}
// Sequential numbering among TP-kind turnpoints (TP1, TP2, … in list order),
// for every place a bare "TP" kind label would otherwise be shown.
function taskTpSequence(task) {
  const seq = new Map();
  let n = 0;
  (task?.turnpoints || []).forEach((tp, i) => {
    if (String(tp?.kind || 'TP').toUpperCase() === 'TP') seq.set(i, ++n);
  });
  return seq;
}
function taskTpKindLabel(kind, tpNum) {
  const k = String(kind || 'TP').toUpperCase();
  return k === 'TP' && tpNum != null ? `TP${tpNum}` : k;
}
// Turnpoint numbering for markers (user decision Dec 12 2026): numbers match
// the TP sequence (TP1, TP2, …); takeoff shows "TO", SSS shows 0, ESS/GOAL
// show "ES"/"GO". All turnpoints sharing (nearly) the same location —
// consecutive or repeated later in the task — collapse into ONE marker
// labelled with every member, e.g. "TO-0", "1-3" or "ES-GO".
const taskTpGroupsCache = new WeakMap();
function taskTpGroups(task) {
  const tps = task?.turnpoints || [];
  // Grouping is O(n²) haversine and this is re-entered several times per task
  // render (labels, GeoJSON, popups): memoise per task + TP signature.
  const sig = tps.map(tp => `${Number(tp?.lat)}|${Number(tp?.lon)}|${tp?.kind || ''}`).join(';');
  const cached = task ? taskTpGroupsCache.get(task) : null;
  if (cached && cached.sig === sig) return cached.groups;
  const base = [];
  let tpN = 0;
  for (const tp of tps) {
    if (!Number.isFinite(tp?.lat) || !Number.isFinite(tp?.lon)) { base.push('?'); continue; }
    const kind = String(tp?.kind || 'TP').toUpperCase();
    if (kind === 'TAKEOFF' || kind === 'LAUNCH') base.push('TO');
    else if (kind === 'SSS' || kind === 'START') base.push('0');
    else if (kind === 'ESS') base.push('ES');
    else if (kind === 'GOAL' || kind === 'FINISH' || kind === 'GO') base.push('GO');
    else base.push(String(++tpN));
  }
  const groups = [];
  tps.forEach((tp, i) => {
    if (!Number.isFinite(tp?.lat) || !Number.isFinite(tp?.lon)) return;
    let g = groups.find(gr => ctx.haversineKm(gr.lat, gr.lon, tp.lat, tp.lon) < 0.05);
    if (!g) { g = { indices: [], lat: tp.lat, lon: tp.lon, label: '', baseLabels: [] }; groups.push(g); }
    g.indices.push(i);
  });
  for (const g of groups) {
    g.baseLabels = g.indices.map(i => base[i]);
    g.label = g.baseLabels.join('-');
  }
  if (task) taskTpGroupsCache.set(task, { sig, groups });
  return groups;
}
function taskTpNumberLabels(task) {
  const labels = new Array(task?.turnpoints?.length || 0).fill('?');
  for (const g of taskTpGroups(task)) for (const i of g.indices) labels[i] = g.label;
  return labels;
}
// Popup rows for every turnpoint sharing one marker point.
function taskTpGroupMembers(task, group) {
  const seq = taskTpSequence(task);
  return group.indices.map((mi, pos) => {
    const tp = task.turnpoints[mi];
    const kind = String(tp?.kind || 'TP').toUpperCase();
    return { kind, tpIndex: mi, num: group.baseLabels[pos], tpNum: seq.get(mi) ?? null, name: tp?.name || kind, radiusM: tp?.radiusM || 0, altM: Number.isFinite(tp?.altM) ? tp.altM : null, __startLabel: kind === 'SSS' ? compSssStartLabel(task) : null };
  });
}
// Numbered diamond waypoint marker — sized to its label so grouped labels
// ("1-3", "ES-GO", …) fit inside the diamond.
function taskTpMarkerSize(label) {
  const len = String(label ?? '').length;
  return { w: Math.min(68, 30 + Math.max(0, len - 1) * 10), h: 30 };
}
function taskTpMarkerSvg(num, color) {
  const label = ctx.esc(String(num ?? ''));
  const { w, h } = taskTpMarkerSize(num);
  const cx = w / 2, cy = h / 2;
  const fs = label.length > 4 ? 9 : (label.length > 2 ? 10 : 11);
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg"><path d="M ${cx} 1.5 L ${w - 1.5} ${cy} L ${cx} ${h - 1.5} L 1.5 ${cy} Z" fill="rgba(13,20,28,.92)" stroke="${color}" stroke-width="2.6" stroke-linejoin="round"/><text x="${cx}" y="${cy + 0.5}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="${fs}" font-weight="800" fill="#fff">${label}</text></svg>`;
}
function taskPointIconId(label, color) {
  const slug = String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'x';
  return `ogn-tp-${slug}-${String(color || '').replace(/[^0-9a-f]/gi, '').toLowerCase() || 'f5c451'}`;
}
function taskPointFeature(tp, index, num, tpNum) {
  const kind = String(tp.kind || 'TP').toUpperCase();
  const color = taskColor(kind);
  return { type:'Feature', properties:{ kind, tpIndex:index, num: num ?? String(index), tpNum: tpNum ?? null, name:tp.name||kind, radiusM:tp.radiusM||0, altM:Number.isFinite(tp.altM)?tp.altM:null, __color: color, __icon: taskPointIconId(num ?? String(index), color), __featureType:'point' }, geometry:{ type:'Point', coordinates:[tp.lon, tp.lat] } };
}
function taskCircleCoords(lat, lon, radiusM, steps = 48) {
  const out = [];
  const R = 6371000;
  const lat0 = lat * Math.PI / 180;
  const lon0 = lon * Math.PI / 180;
  const d = Math.max(1, radiusM) / R;
  for (let i = 0; i <= steps; i++) {
    const br = (i / steps) * Math.PI * 2;
    const lat1 = Math.asin(Math.sin(lat0) * Math.cos(d) + Math.cos(lat0) * Math.sin(d) * Math.cos(br));
    const lon1 = lon0 + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(lat0), Math.cos(d) - Math.sin(lat0) * Math.sin(lat1));
    out.push([lon1 * 180 / Math.PI, lat1 * 180 / Math.PI]);
  }
  return out;
}
function taskCylinderFeature(tp, index, num, tpNum) {
  const kind = String(tp.kind || 'TP').toUpperCase();
  const radiusM = Math.max(1, Number(tp.radiusM) || 1);
  const ring = taskCircleCoords(tp.lat, tp.lon, radiusM);
  return { type:'Feature', properties:{ kind, tpIndex:index, num: num ?? String(index), tpNum: tpNum ?? null, name:tp.name||kind, radiusM, altM:Number.isFinite(tp.altM)?tp.altM:null, __color: taskColor(kind), __featureType:'cylinder' }, geometry:{ type:'Polygon', coordinates:[ring] } };
}
function taskCourseFeature(task, color) {
  const pts = taskRoutePoints(task) ||
    (task?.turnpoints || []).filter(tp => Number.isFinite(tp.lat) && Number.isFinite(tp.lon)).map(tp => ({ lon: tp.lon, lat: tp.lat }));
  return { type:'Feature', properties:{ kind:'COURSE', name:task.name||'Task', __color: color || '#38bdf8', __featureType:'course' }, geometry:{ type:'LineString', coordinates: pts.map(p => [p.lon, p.lat]) } };
}
// Start-procedure label for SSS popups, in the task summary's wording
// (Fixed gate / Regatta/window / Elapsed time) with gate/window times in the
// task zone. Exported for probes; stamped onto SSS features by taskToGeoJSON.
export function compSssStartLabel(task) {
  if (!task) return '';
  const mode = String(task.startMode || 'regatta').toLowerCase();
  if (mode === 'elapsed') return 'Elapsed time';
  const tz = compTaskLocationTz(task) || task.tz || null;
  const fmtT = (ms) => Number.isFinite(Number(ms)) ? localTimeForEpoch(Number(ms), tz) : '';
  const win = taskStartWindowMs(task);
  if (mode === 'fixed') {
    const gateMs = (task.timeGatesMs || []).map(Number).find(v => Number.isFinite(v) && v > 0) || win?.sss || Number(task.sssEpochMs) || NaN;
    const t = fmtT(gateMs);
    return `Fixed gate${t ? ' · ' + t : ''}`;
  }
  const gates = (task.timeGatesMs || []).filter(v => Number.isFinite(Number(v)) && Number(v) > 0).length;
  const w = win ? `${fmtT(win.start)}–${fmtT(win.end)}` : '';
  return `Regatta/window${gates > 1 ? ` · ${gates} gates` : ''}${w ? ' · ' + w : ''}`;
}
// Shared TP details popup (2D layer click + 3D marker click)
export function taskTpPopupHtml(p) {
  if (Array.isArray(p?.__group) && p.__group.length > 1) {
    return p.__group.map(m => taskTpPopupHtml({ ...m, __group: null })).join('<div style="border-top:1px solid rgba(255,255,255,.18);margin:6px 0"></div>');
  }
  const kindRaw = String(p.kind || 'Task').toUpperCase();
  const isTp = kindRaw === 'TP' && p.tpNum != null;
  const kind = ctx.esc(isTp ? `TP${p.tpNum}` : kindRaw);
  const nameRaw = String(p.name || '');
  const name = ctx.esc(nameRaw);
  const radius = Number(p.radiusM);
  const alt = Number(p.altM);
  const num = (!isTp && p.num && /^\d+(-\d+)?$/.test(String(p.num))) ? `#${ctx.esc(String(p.num))} ` : '';
  const showName = nameRaw && nameRaw !== kindRaw && !(isTp && nameRaw === `TP${p.tpNum}`);
  const startLabel = kindRaw === 'SSS' && p.__startLabel ? String(p.__startLabel) : '';
  return `<b>${num}${kind}${showName ? `: ${name}` : ''}</b>`
    + (startLabel ? `<br><span style="color:var(--muted)">Start:</span> ${ctx.esc(startLabel)}` : '')
    + (Number.isFinite(radius) && radius > 0 ? `<br><span style="color:var(--muted)">Radius:</span> ${ctx.esc(fmtM(radius))}` : '')
    + (Number.isFinite(alt) ? `<br><span style="color:var(--muted)">Alt:</span> ${ctx.esc(fmtM(alt))}` : '');
}
// Group-aware popup for a primary-task turnpoint index (3D symbol-layer click
// in app.js): rendered MapLibre feature properties cannot carry the __group
// member list, so the click handler rebuilds the popup from the task itself.
export function taskTpPopupHtmlForIndex(tpIndex) {
  const task = activeTask();
  const tp = task?.turnpoints?.[tpIndex];
  if (!tp) return '';
  const p = { kind: String(tp.kind || 'TP').toUpperCase(), num: taskTpNumberLabels(task)[tpIndex], tpNum: taskTpSequence(task).get(tpIndex) ?? null, name: tp.name, radiusM: tp.radiusM, altM: tp.altM, __startLabel: String(tp.kind || '').toUpperCase() === 'SSS' ? compSssStartLabel(task) : null };
  const grp = taskTpGroups(task).find(g => g.indices.includes(tpIndex));
  if (grp && grp.indices.length > 1) p.__group = taskTpGroupMembers(task, grp);
  return taskTpPopupHtml(p);
}
function taskToGeoJSON(task, opts = {}) {
  if (!task || !Array.isArray(task.turnpoints)) return { type:'FeatureCollection', features: [] };
  const features = [];
  if (task.turnpoints.length >= 2) features.push(taskCourseFeature(task, opts.courseColor));
  const numLabels = taskTpNumberLabels(task);
  const tpSeq = taskTpSequence(task);
  // direction-of-flight arrows on each drawn route segment (outside cylinders).
  // Non-primary visible tasks (MT-1) draw course + cylinders only.
  if (opts.arrows !== false) {
    const routePts = taskRoutePoints(task) || [];
    for (let i = 0; i + 1 < routePts.length; i++) {
      const A = routePts[i], B = routePts[i + 1];
      if (ctx.haversineKm(A.lat, A.lon, B.lat, B.lon) < 0.05) continue;
      features.push({ type:'Feature', properties:{ __featureType:'arrow', __bearingDeg: ctx.bearingDeg(A.lat, A.lon, B.lat, B.lon), __color:'#38bdf8' }, geometry:{ type:'Point', coordinates:[(A.lon + B.lon) / 2, (A.lat + B.lat) / 2] } });
    }
  }
  // zero-scored legs (a cylinder swallowing the next — launch->SSS, ESS->finish)
  // have no route geometry to draw and would draw INSIDE a cylinder: skip them
  const showPoints = opts.labels !== undefined ? !!opts.labels : taskPrefs.showLabels !== false;
  task.turnpoints.forEach((tp, i) => {
    if (!Number.isFinite(tp.lat) || !Number.isFinite(tp.lon)) return;
    features.push(taskCylinderFeature(tp, i, numLabels[i], tpSeq.get(i) ?? null));
  });
  // One point marker per shared location (group representative carries the
  // whole group for its popup), even when a point repeats later in the task.
  if (showPoints) for (const g of taskTpGroups(task)) {
    const i = g.indices[0];
    const f = taskPointFeature(task.turnpoints[i], i, g.label, tpSeq.get(i) ?? null);
    if (g.indices.length > 1) f.properties.__group = taskTpGroupMembers(task, g);
    features.push(f);
  }
  const sssLabel = compSssStartLabel(task);
  if (sssLabel) for (const f of features) {
    if (f.properties?.kind === 'SSS') f.properties.__startLabel = sssLabel;
  }
  if (opts.taskId != null) for (const f of features) f.properties.__taskId = opts.taskId;
  return { type:'FeatureCollection', features };
}
// Volumes mode renders cylinders as Three.js meshes; legs, direction arrows
// and TP diamond points stay on the flat MapLibre layers (dashed course +
// rotated symbol arrows + the ogn-3d-task-point symbol layer), so a closed
// loop stays a route and only cylinders wear volume. Point features ride
// along here so the symbol layer sits below tracks/aircraft in both modes.
function taskCourseGeoJSON(task, opts) {
  const fc = taskToGeoJSON(task, opts);
  return { type:'FeatureCollection', features: fc.features.filter(f => f.geometry?.type === 'LineString' || f.properties?.__featureType === 'arrow' || f.properties?.__featureType === 'point') };
}
function taskBounds(task) {
  const pts = (task?.turnpoints || []).filter(tp => Number.isFinite(tp.lat) && Number.isFinite(tp.lon)).map(tp => [tp.lat, tp.lon]);
  return pts.length ? L.latLngBounds(pts) : null;
}

function normalizeTaskTurnpoint(raw, index) {
  const wp = raw?.waypoint || raw || {};
  const lat = Number(wp.lat ?? wp.latitude);
  const lon = Number(wp.lon ?? wp.lng ?? wp.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const radiusM = Math.max(1, Number(raw?.radius ?? raw?.radiusM ?? wp.radius ?? 400) || 400);
  const altM = Number(wp.altSmoothed ?? wp.alt ?? wp.elevation ?? wp.altitude);
  let kind = String(raw?.type || raw?.kind || wp.type || '').trim().toUpperCase();
  if (kind === 'GO') kind = 'GOAL'; // Volandoo XCTSK exports spell the goal type "GO"
  if (!kind) kind = 'TP';
  const name = String(wp.name || wp.description || raw?.name || kind || ('TP' + (index+1))).trim().slice(0, 60);
  // Explicit per-TP tag direction when the source carries one (Airtribune
  // checked_on via the proxy converter); renormalizeTaskDistances derives
  // the enter→exit sequence for repeated same-waypoint TPs on top of this.
  const rawDir = String(raw?.direction || raw?.dir || raw?.checkedOn || raw?.checked_on || wp.direction || wp.checkedOn || wp.checked_on || '').toUpperCase();
  const direction = rawDir === 'EXIT' ? 'EXIT' : rawDir === 'ENTER' ? 'ENTER'
    : (raw?.exit === true || wp.exit === true ? 'EXIT' : raw?.enter === true || wp.enter === true ? 'ENTER' : null);
  return { kind, name, lat, lon, radiusM, altM: Number.isFinite(altM) ? altM : null, ...(direction ? { direction } : {}) };
}
function deriveTaskKind(tps) {
  // Ensure sensible kinds if missing: first TAKEOFF, last GOAL, keep SSS/ESS where present.
  if (!tps.length) return tps;
  const hasSSS = tps.some(tp => tp.kind === 'SSS' || tp.kind === 'START');
  // Tag the final TP as GOAL unless the final TP itself is already a terminal kind
  // (ESS/GOAL/FINISH on the same TP) or an explicit GOAL/FINISH exists earlier.
  const lastKind = String(tps[tps.length - 1]?.kind || '').toUpperCase();
  const lastIsEnd = lastKind === 'ESS' || lastKind === 'GOAL' || lastKind === 'FINISH' || lastKind === 'GO';
  const hasExplicitGoal = tps.some(tp => tp.kind === 'GOAL' || tp.kind === 'FINISH' || tp.kind === 'GO');
  return tps.map((tp, i) => {
    let kind = tp.kind === 'GO' ? 'GOAL' : tp.kind;
    if (kind === 'TP' || !kind) {
      if (i === 0) kind = 'TAKEOFF';
      else if (i === tps.length - 1 && !lastIsEnd && !hasExplicitGoal) kind = 'GOAL';
      else kind = 'TP';
    }
    return { ...tp, kind };
  });
}
function movePointAlongBearing(lat, lon, bearingDegVal, distM) {
  const R=6371000;
  const br = bearingDegVal * Math.PI/180;
  const lat1 = lat * Math.PI/180;
  const lon1 = lon * Math.PI/180;
  const dr = distM / R;
  const lat2 = Math.asin(Math.sin(lat1)*Math.cos(dr) + Math.cos(lat1)*Math.sin(dr)*Math.cos(br));
  const lon2 = lon1 + Math.atan2(Math.sin(br)*Math.sin(dr)*Math.cos(lat1), Math.cos(dr)-Math.sin(lat1)*Math.sin(lat2));
  return [lat2*180/Math.PI, ((lon2*180/Math.PI+540)%360)-180];
}
function computeTaskMeta(task) {
  const tps = task.turnpoints || [];
  // Stored tasks from older builds may carry the Volandoo "GO" goal spelling.
  for (const tp of tps) if (String(tp?.kind || '').toUpperCase() === 'GO') tp.kind = 'GOAL';
  const legs = [];
  let distKm = 0;
  for (let i = 0; i < tps.length - 1; i++) {
    const a = tps[i], b = tps[i+1];
    const centerKm = taskHaversineKm(a, b, task);
    const brg = ctx.bearingDeg(a.lat, a.lon, b.lat, b.lon);
    const r1 = Math.max(0, Number(a.radiusM)||0) / 1000;
    const r2 = Math.max(0, Number(b.radiusM)||0) / 1000;
    const d = Math.max(0, centerKm - r1 - r2);
    // edge-to-edge route points: exit/entry where the center line crosses each
    // cylinder rim — clamped only so the point cannot land past the other
    // cylinder (pathological overlap), making each drawn segment exactly the
    // scored leg distance (centerDist − rA − rB)
    const aOut = movePointAlongBearing(a.lat, a.lon, brg, Math.min(Number(a.radiusM)||0, centerKm*1000 + (Number(b.radiusM)||0)));
    const bIn = movePointAlongBearing(b.lat, b.lon, (brg+180)%360, Math.min(Number(b.radiusM)||0, centerKm*1000 + (Number(a.radiusM)||0)));
    legs.push({ from:i, to:i+1, distKm:d, centerKm, bearingDeg:brg, start:[aOut[1],aOut[0]], end:[bIn[1],bIn[0]] });
    distKm += d;
  }
  task.legs = legs;
  task.distanceKm = distKm;
  task.sssIndex = tps.findIndex(tp => tp.kind === 'SSS' || tp.kind === 'START');
  task.essIndex = tps.findIndex(tp => tp.kind === 'ESS' || tp.kind === 'FINISH');
  task.goalIndex = tps.findIndex(tp => tp.kind === 'GOAL');
  if (task.goalIndex < 0) task.goalIndex = task.essIndex >= 0 ? task.essIndex : (tps.length - 1);
  if (task.essIndex < 0) task.essIndex = task.goalIndex;
  const b = taskBounds(task);
  task.bounds = b ? { south:b.getSouth(), west:b.getWest(), north:b.getNorth(), east:b.getEast() } : null;
  // FAI CIVL convention: the task distance is SSS -> Goal (edge-to-edge,
  // cylinders excluded). Legs before the SSS (launch -> start) and after the
  // goal are not part of the task.
  const sIdx = (Number.isInteger(task.sssIndex) && task.sssIndex >= 0) ? task.sssIndex : 0;
  const gIdx = (Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : (tps.length - 1);
  renormalizeTaskDistances(task);
  return task;
}
// XCTrack QR format 2 uses Google's polyline encoding: lon/lat are scaled by
// 1e5, altitude and radius are plain integers (see XCTrack's PolyLine snippet).
function decodePolylineNumbers(str) {
  const out = [];
  let value = 0, shift = 0;
  for (let i = 0; i < String(str || '').length; i++) {
    const c = str.charCodeAt(i) - 63;
    value |= (c & 0x1f) << shift; shift += 5;
    if (c <= 0x1f) {
      let n = value >>> 1;
      if (value & 1) n = ~n;
      out.push(n | 0); value = 0; shift = 0;
    }
  }
  return out;
}
function normalizeV2Task(raw, fileName) {
  const waypoints = String(raw.T || raw.taskType || '').toUpperCase() === 'W';
  const name = (fileName || '').replace(/\.(xctsk|json|txt)$/i, '') || (waypoints ? 'Waypoints' : 'XCTrack task');
  const tps = (Array.isArray(raw.t) ? raw.t : []).map((tp, i) => {
    const nums = decodePolylineNumbers(tp?.z);
    if (nums.length < 2) return null;
    const type = Number(tp?.t);
    const kind = waypoints ? '' : (type === 2 ? 'SSS' : type === 3 ? 'ESS' : type === 1 ? 'TAKEOFF' : '');
    return {
      type: kind,
      radius: Number.isFinite(nums[3]) ? Math.abs(nums[3]) : undefined,
      waypoint: { name: String(tp?.n || `TP${i + 1}`).slice(0, 60), description: String(tp?.d || ''),
        lat: nums[1] / 1e5, lon: nums[0] / 1e5, altSmoothed: Number.isFinite(nums[2]) ? nums[2] : 0 }
    };
  }).filter(Boolean);
  if (waypoints) return { taskType: 'WAYPOINTS', version: 2, name, turnpoints: tps,
    date: String(fileName || '').match(/(\d{4}-\d{2}-\d{2})/)?.[1] || null, sourceVersion: 2, sourceFormat: 'qr' };
  const s = raw.s || {}, g = raw.g || {};
  const gates = Array.isArray(s.g) ? s.g.filter(v => typeof v === 'string' && v.trim()) : [];
  return {
    taskType: 'CLASSIC', version: 2, name, turnpoints: tps,
    earthModel: Number(raw.e) === 1 ? 'FAI_SPHERE' : 'WGS84',
    sss: { type: Number(s.t) === 2 ? 'ELAPSED-TIME' : 'RACE',
      direction: Number(s.d) === 1 ? 'ENTER' : (Number(s.d) === 2 ? 'EXIT' : null), timeGates: gates },
    goal: { type: Number(g.t) === 1 ? 'LINE' : 'CYLINDER', deadline: g.d || null, finishAltitude: g.fa },
    takeoff: { timeOpen: raw.to || null, timeClose: raw.tc || null },
    extensions: raw.x || null, sssTime: gates[0] || null,
    date: String(fileName || '').match(/(\d{4}-\d{2}-\d{2})/)?.[1] || null,
    sourceVersion: 2, sourceFormat: 'qr',
  };
}
async function parseTaskText(text, fileName) {
  const s = String(text || '').trim();
  if (s.startsWith('XCTSKZ:')) {
    if (typeof DecompressionStream !== 'function') throw new Error('Compressed task needs DecompressionStream');
    const bin = Uint8Array.from(atob(s.slice(7).replace(/\s+/g, '')), c => c.charCodeAt(0));
    const json = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).text();
    return parseXcTrackTask(json, fileName);
  }
  return parseXcTrackTask(s.startsWith('XCTSK:') ? s.slice(6).trim() : s, fileName);
}
function parseXcTrackTask(input, fileName) {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== 'object') throw new Error('Not a task JSON object');
  const raw = (Number(parsed.version) === 2 || Array.isArray(parsed.t) || parsed.T === 'W') && !Array.isArray(parsed.turnpoints)
    ? normalizeV2Task(parsed, fileName) : parsed;
  const tpsRaw = Array.isArray(raw.turnpoints) ? raw.turnpoints : (Array.isArray(raw.points) ? raw.points : null);
  if (!tpsRaw || !tpsRaw.length) throw new Error('No turnpoints found');
  let tps = tpsRaw.map((tp, i) => normalizeTaskTurnpoint(tp, i)).filter(Boolean);
  if (tps.length < 2) throw new Error('Task needs at least 2 valid turnpoints');
  tps = deriveTaskKind(tps);
  const name = String(raw.name || raw.taskName || raw.title || (fileName || '').replace(/\.(xctsk|json)$/i,'') || 'Competition task').trim().slice(0, 80) || 'Competition task';
  // sss/ess direction hints
  const sss = raw.sss || raw.sSS || null;
  const ess = raw.ess || raw.eSS || null;
  const rawSssDir = (sss && (sss.direction || sss.dir)) || raw.sssDirection || raw.startDirection || (sss && sss.exit === true ? 'EXIT' : (sss && sss.enter === true ? 'ENTER' : '')) || null;
  const sssDir = String(rawSssDir || 'EXIT').toUpperCase();
  const sssType = String((sss && (sss.type || sss.kind)) || 'CYLINDER').toUpperCase();
  // auto date/time: explicit fields, then XCTrack timeGates/deadline, then filename
  const fileDate = dateFromFileName(fileName);
  const rawDate = raw.date || raw.startDate || fileDate || null;
  const timeGate = Array.isArray(sss?.timeGates) ? sss.timeGates.find(v => typeof v === 'string' && v.trim()) : null;
  const rawTime = raw.sssTime || raw.startTime || raw.gateTime || timeGate || null;
  const deadline = (typeof raw?.goal?.deadline === 'string' && raw.goal.deadline) || (typeof raw?.deadline === 'string' && raw.deadline) || null;
  const task = {
    version: 1,
    sourceVersion: Number(raw.sourceVersion || raw.version) || null,
    sourceFormat: raw.sourceFormat || 'file',
    name,
    taskType: String(raw.taskType || raw.type || '').toUpperCase(),
    earthModel: raw.earthModel || raw.earth_model || 'WGS84',
    takeoff: raw.takeoff && typeof raw.takeoff === 'object' ? { ...raw.takeoff } : null,
    takeoffUtc: raw.takeoff && typeof raw.takeoff === 'object' ? { ...raw.takeoff } : null,
    timeGates: Array.isArray(sss?.timeGates) ? sss.timeGates.filter(v => typeof v === 'string' && v.trim()) : [],
    timeGatesUtc: Array.isArray(sss?.timeGates) ? sss.timeGates.filter(v => typeof v === 'string' && v.trim()) : [],
    finishAltitudeM: Number(raw?.goal?.finishAltitude) || null,
    extensions: raw.extensions || null,
    turnpoints: tps,
    sss: { type: sssType || 'CYLINDER', direction: (sssDir === 'ENTER' ? 'ENTER' : 'EXIT'), directionSource: rawSssDir ? 'file' : 'default', timeClose: sss?.timeClose || null },
    ess: ess ? { type: ess.type || ess.kind || 'CYLINDER', direction: String(ess.direction || '').toUpperCase() } : null,
    goal: raw.goal && typeof raw.goal === 'object' ? { ...raw.goal } : null,
    date: rawDate,
    sssTime: rawTime,
    tz: raw.tz || raw.timezone || raw.timeZone || null,
    startMode: 'regatta', // regatta vs fixed-gate start is not encoded in the XCTrack format; user-editable in Rules
    startModeSource: 'default',
    windowHoursAfter: 6,
    windowHoursAfterSource: 'default',
    windowBeforeMin: 90,
    windowBeforeMinSource: 'default',
    sourceFile: String(fileName || '')
  };
  // Parse absolute UTC/Z gate times when provided.
  const parsedSss = parseTaskDateTime(task.date, task.sssTime);
  if (parsedSss.epochMs != null) {
    task.sssEpochMs = parsedSss.epochMs;
    task.date = parsedSss.localDate;
    task.sssTime = parsedSss.localTime;
    task.tz = parsedSss.tz || task.tz;
  }
  const parsedOpen = parseTaskDateTime(task.date, task.takeoff?.timeOpen);
  const parsedClose = parseTaskDateTime(task.date, task.takeoff?.timeClose);
  if (parsedOpen.epochMs != null) task.takeoffOpenMs = parsedOpen.epochMs;
  if (parsedClose.epochMs != null) task.takeoffCloseMs = parsedClose.epochMs;
  task.timeGatesMs = (task.timeGates || []).map(g => parseTaskDateTime(task.date, g).epochMs).filter(Number.isFinite);
  const parsedDeadline = parseTaskDateTime(task.date, deadline);
  if (parsedDeadline.epochMs != null) task.endEpochMs = parsedDeadline.epochMs;
  if (parsedDeadline.epochMs != null && Number.isFinite(task.sssEpochMs)) {
    const hrs = (parsedDeadline.epochMs - task.sssEpochMs) / 3600000;
    if (hrs > 0 && hrs < 48) { task.windowHoursAfter = Math.round(hrs * 100) / 100; task.windowHoursAfterSource = 'file'; }
  } else if (deadline && task.sssTime) {
    // No absolute date yet (e.g. filename has none): derive the length from
    // the UTC times of day alone.
    const s = taskTimeSeconds(task.sssTime), d = taskTimeSeconds(deadline);
    let hrs = (d - s) / 3600;
    if (hrs <= 0) hrs += 24;
    if (Number.isFinite(hrs) && hrs > 0 && hrs < 48) {
      task.windowHoursAfter = Math.round(hrs * 100) / 100;
      task.windowHoursAfterSource = 'file';
    }
  }
  // XCTrack start procedure: RACE with one time gate is a fixed gate; several
  // time gates make a regatta window; ELAPSED-TIME starts on each pilot's own
  // crossing, so the common-clock window is disabled.
  const sssStartType = String((sss && (sss.type || sss.kind)) || '').toUpperCase();
  const gates = Array.isArray(sss?.timeGates) ? sss.timeGates.filter(v => typeof v === 'string' && v.trim()) : [];
  if (sssStartType === 'ELAPSED-TIME') {
    task.startMode = 'elapsed'; task.startModeSource = 'file';
    task.windowBeforeMin = 0; task.windowBeforeMinSource = 'file-elapsed';
  } else if (sssStartType === 'RACE' && gates.length) {
    task.startMode = gates.length === 1 ? 'fixed' : 'regatta';
    task.startModeSource = 'file';
    task.windowBeforeMin = 0; task.windowBeforeMinSource = 'file';
    if (gates.length > 1) {
      // Only an explicit timeClose defines the window from the gates. When
      // it is absent (e.g. Volandoo xctsk exports), keep the deadline-derived
      // or default window above — deriving from the bare gate spread would
      // shrink the start window to minutes and clobber the deadline value.
      const gateSecs = gates.map(taskTimeSeconds).filter(Number.isFinite);
      const firstSec = gateSecs.length ? Math.min(...gateSecs) : NaN;
      let endSec = taskTimeSeconds(sss?.timeClose);
      if (Number.isFinite(endSec) && Number.isFinite(firstSec)) {
        if (endSec < firstSec) endSec += 24 * 3600; // past-midnight window
        if (endSec > firstSec) {
          task.windowHoursAfter = Math.round((endSec - firstSec) / 3600 * 100) / 100;
          task.windowHoursAfterSource = 'file';
        }
      }
    }
  }
  computeTaskMeta(task);
  if (Number.isInteger(task.sssIndex) && task.sssIndex >= 0 && /LINE/.test(String(sss?.type || ''))) {
    task.turnpoints[task.sssIndex].shape = 'line';
  }
  // Gate shapes per FAI/XCTrack convention: a LINE type ESS/Goal is crossed as
  // a line perpendicular to the inbound leg; everything else is a cylinder.
  const essTp = tps.find(tp => tp.kind === 'ESS');
  if (essTp) essTp.shape = (String(ess?.type || '').toUpperCase() === 'LINE') ? 'line' : 'cylinder';
  const goalTp = tps.find(tp => tp.kind === 'GOAL');
  if (goalTp) goalTp.shape = (String(task.goal?.type || '').toUpperCase() === 'LINE') ? 'line' : 'cylinder';
  return task;
}
function taskRequiresMeta(task) {
  const nameMissing = !String(task?.name || '').trim();
  const timeMissing = String(task?.taskType || '') !== 'WAYPOINTS'
    && !(String(task?.date || '').trim() && String(task?.sssTime || '').trim());
  return { nameMissing, timeMissing };
}
export function activeTaskBounds() {
  const t = activeTask();
  if (!t) return null;
  const b = t.bounds;
  if (b && [b.south,b.west,b.north,b.east].every(Number.isFinite)) return b;
  const bb = taskBounds(t);
  if (!bb) return null;
  return { south:bb.getSouth(), west:bb.getWest(), north:bb.getNorth(), east:bb.getEast() };
}

export function activeCompServerId() {
  const e = getActiveTaskEntry();
  const id = e?.serverId || null;
  return id ? String(id) : null;
}
function aircraftInActiveTaskArea(a) {
  const b = activeTaskBounds();
  if (!b || !a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  const pad = 0.2; // deg padding
  return a.lat >= b.south-pad && a.lat <= b.north+pad && a.lon >= b.west-pad && a.lon <= b.east+pad;
}
function activeTask() {
  if (!activeTaskId) return null;
  return savedTasks.find(t => t.id === activeTaskId)?.task || null;
}

// MT-2: participants/overrides are per task. Each task has two ISOLATED
// participant stores: `live` (live scoring + server seeds, read by the
// Competition sidebar and Pilots panel) and `replay` (replay scoring, read by
// the Top-10 panel). Replay must never overwrite the live standings (user
// decision Dec 15 2026), and the live feed keeps updating the sidebar while a
// replay plays. Ambient helpers resolve against compStoreScope, which is
// 'live' except inside replay scoring/rebuild blocks, and against compTaskCtx
// (the entry id currently being scored/seeded/rendered), falling back to the
// primary task.
const liveCompStore = { participants: new Map(), prevSightings: new Map(), evalLast: new Map() };
const replayCompStore = { participants: new Map(), prevSightings: new Map(), evalLast: new Map() };
let compStoreScope = 'live';
function compStoreFor(scope) { return scope === 'replay' ? replayCompStore : liveCompStore; }
function withCompStoreScope(scope, fn) {
  const prev = compStoreScope;
  compStoreScope = scope === 'replay' ? 'replay' : 'live';
  try { return fn(); } finally { compStoreScope = prev; }
}
let compTaskCtx = null;
function participantsFor(taskId, scope) {
  const id = taskId ?? compTaskCtx ?? activeTaskId ?? '__none__';
  const store = compStoreFor(scope || compStoreScope);
  let m = store.participants.get(id);
  if (!m) { m = new Map(); store.participants.set(id, m); }
  return m;
}
function withCompTask(taskId, fn) {
  const prev = compTaskCtx;
  compTaskCtx = taskId;
  try { return fn(); } finally { compTaskCtx = prev; }
}
// Roster-only replay (section banner button): entry id whose participants
// the replay slice is filtered to. Cleared on replay exit (compReplayClear,
// called from replay.js setReplayMode(false)).
let compReplayTaskId = null;
// Stable roster used to filter the displayed replay slice. rebuild resets the
// replay participants map on every slider jump, so a filter derived only from
// that map would blank the field whenever a pilot had no manual 🏁 flag.
let compReplayRosterSnapshot = null;
let competitionPilotOverrides = { add: [], remove: [], retrieve: [] };
function overridesFor(taskId) {
  const id = taskId ?? compTaskCtx ?? activeTaskId;
  const entry = id ? savedTasks.find(t => t.id === id) : null;
  if (!entry) return competitionPilotOverrides;
  if (entry.id === activeTaskId) { entry._ov = competitionPilotOverrides; return competitionPilotOverrides; }
  if (!entry._ov) entry._ov = normalizeCompOverrides(entry.pilotOverrides || { add: [], remove: [], retrieve: [] });
  return entry._ov;
}
function setOverridesFor(taskId, obj) {
  const normalized = normalizeCompOverrides(obj || {});
  const entry = taskId ? savedTasks.find(t => t.id === taskId) : null;
  if (entry) { entry._ov = normalized; entry.pilotOverrides = normalized; }
  if (!entry || entry.id === activeTaskId) competitionPilotOverrides = normalized;
  return normalized;
}
function persistTaskOverrides(taskId) {
  const entry = taskId ? savedTasks.find(t => t.id === taskId) : getActiveTaskEntry();
  if (!entry) return;
  entry.pilotOverrides = normalizeCompOverrides(overridesFor(entry.id));
  saveSavedTasks();
}
let compDetailAddr = null;
let compListCollapsed = true;
let compSearchQuery = ''; // sidebar participant-card filter (session-only, lowercased)
try {
  const savedCompListCollapsed = localStorage.getItem('ogn_competition_list_collapsed');
  if (savedCompListCollapsed === '0') compListCollapsed = false;
  else if (savedCompListCollapsed === '1') compListCollapsed = true;
} catch (_) {}
// Per-competition collapsed sections inside the outer Competition section
// (user decision Dec 13 2026): each saved competition's group collapses
// independently; ALL start collapsed by default (like Emergency/Groups),
// toggles persist per entry id.
const COMP_GROUP_COLLAPSED_KEY = 'ogn_competition_group_collapsed_v1';
let compGroupCollapsed = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(COMP_GROUP_COLLAPSED_KEY) || 'null');
    return (raw && typeof raw === 'object') ? raw : {};
  } catch (_) { return {}; }
})();
function saveCompGroupCollapsed() { try { localStorage.setItem(COMP_GROUP_COLLAPSED_KEY, JSON.stringify(compGroupCollapsed)); } catch (_) {} }
function compGroupIsCollapsed(taskId) { return compGroupCollapsed[taskId] !== false; }
// Multi-task (user decision Dec 14 2026): expanding the outer Competition
// section always expands the active (primary) subsection once per expand
// cycle; a manual collapse afterwards sticks until the next cycle.
let compActiveAutoExpandArmed = true;
// All membership keys use app.js's canonical form (lower-case hex, prefixes
// stripped) so overrides, server seeds and live aircraft addresses match.
const flyKeyByHex = new Map();
// Negative resolutions (pilot not in the live list — the common case during
// replay of a past event) were never cached: every compAddr call rescanned
// the whole aircraft array (up to 4 passes per findAircraftByAddress), and
// evaluateTask calls compAddr many times per sample — an 80-pilot rebuild
// scan took tens of seconds. Cache misses per aircraft-array generation:
// app.js reassigns `aircraft` on every live rebuild, so a miss cached
// against the previous array is dropped as soon as a new pilot appears.
let compAddrNegGen = null;
const compAddrNegCache = new Set();
// Units-preference formatters via ctx (metric fallback for older app.js).
const fmtKm = km => ctx.fmtDistanceKm ? ctx.fmtDistanceKm(km) : `${Number(km).toFixed(1)} km`;
const fmtM = m => ctx.fmtAlt ? ctx.fmtAlt(m) : `${Math.round(Number(m) || 0)}m`;
function compAddr(value) {
  const direct = ctx?.canonicalAddress ? ctx.canonicalAddress(value) : String(value || '').trim().toLowerCase();
  // Flymaster live aircraft are addressed by CRC hex while roster/server
  // participant keys use fly<group>_<sn>x (and vice versa): resolve hex back
  // to the fly key via the live aircraft's callsign when known. Cached after
  // the first resolution — compAddr runs in hot loops, so no per-call scans.
  if (!direct || /^(?:fly\d+_\d+|air\d+_\d+)x$/i.test(direct)) return direct;
  const cachedFly = flyKeyByHex.get(direct);
  if (cachedFly) return cachedFly;
  const acGen = ctx?.aircraft;
  if (acGen !== compAddrNegGen) {
    compAddrNegGen = acGen;
    compAddrNegCache.clear();
    // Positive resolutions are generation-scoped too: the map otherwise grows
    // with every address ever seen and can go stale after a device change.
    flyKeyByHex.clear();
  }
  if (compAddrNegCache.has(direct)) return direct;
  const foundAircraft = ctx?.findAircraftByAddress?.(direct);
  const ll = foundAircraft?.liveLabel || '';
  if (/^(?:fly\d+_\d+|air\d+_\d+)x$/i.test(ll)) {
    const fk = ctx.canonicalAddress(ll);
    flyKeyByHex.set(direct, fk);
    return fk;
  }
  // Definitive non-fly resolution: cache the identity so hot loops do not
  // rescan the aircraft list for ordinary OGN hex addresses on every call.
  // Misses cache per aircraft generation (see compAddrNegCache above).
  if (foundAircraft) flyKeyByHex.set(direct, direct);
  else compAddrNegCache.add(direct);
  return direct;
}
function normalizeCompOverrides(o) {
  const obj = (o && typeof o === 'object') ? o : {};
  const clean = k => Array.from(new Set((Array.isArray(obj[k]) ? obj[k] : [])
    .map(v => compAddr(v)).filter(Boolean)));
  return { add: clean('add'), remove: clean('remove'), retrieve: clean('retrieve') };
}
function compOverrideHas(list, addr) { return (list||[]).includes(compAddr(addr)); }
function compIsRemoved(addr) { return compOverrideHas(overridesFor().remove, addr); }
function compIsRetrieve(addr) { return compOverrideHas(overridesFor().retrieve, addr); }
function applyCompetitionOverrides() {
  // ensure added pilots exist
  for (const addr of (overridesFor().add || [])) {
    if (compIsRemoved(addr)) continue;
    if (!participantsFor().has(addr)) {
      const a = ctx.findAircraftByAddress(addr);
      upsertCompetitionParticipant(addr, { name: aircraftNameForComp(a) || addr, status:'armed', source:'manual', lastSeenMs: ctx.serverNow(), retrieve: compIsRetrieve(addr) });
    }
  }
  // apply flags/removals
  for (const [addr, p] of participantsFor().entries()) {
    if (compIsRemoved(addr)) { participantsFor().delete(addr); continue; }
    p.retrieve = compIsRetrieve(addr);
    if (compOverrideHas(overridesFor().add, addr) && p.source !== 'auto' && p.source !== 'roster') p.source = 'manual';
  }
}
// Keep/prune roster membership and overrides against the fetched authoritative
// roster. Manual imports preserve manually-added non-roster pilots/overrides;
// strict auto imports keep only roster entries (plus remove/retrieve flags).
function reconcileRosterMembership(rosterSet, preserveManual) {
  const keptManual = new Set();
  const keptOv = { add: new Set(), remove: new Set(), retrieve: new Set() };
  if (preserveManual) {
    const ov = overridesFor();
    for (const [addr, p] of participantsFor().entries()) {
      const k = compAddr(addr);
      if (!k || rosterSet.has(k)) continue;
      const manualAdd = p && (p.source === 'manual' || (p.source === 'auto' && compOverrideHas(ov.add, k)));
      if (manualAdd) keptManual.add(k);
    }
    for (const k of (ov.add || []).map(compAddr)) { if (k && !rosterSet.has(k)) keptOv.add.add(k); }
    for (const k of (ov.remove || []).map(compAddr)) { if (k && !rosterSet.has(k)) keptOv.remove.add(k); }
    for (const k of (ov.retrieve || []).map(compAddr)) {
      if (k && !rosterSet.has(k)) { keptOv.retrieve.add(k); keptOv.add.add(k); }
    }
  }
  for (const [addr] of [...participantsFor().entries()]) {
    const k = compAddr(addr);
    if (!rosterSet.has(k) && !keptManual.has(k)) participantsFor().delete(addr);
  }
  overridesFor().add = (overridesFor().add || []).filter(a => rosterSet.has(compAddr(a)) || keptOv.add.has(compAddr(a)));
  overridesFor().remove = (overridesFor().remove || []).filter(a => rosterSet.has(compAddr(a)) || keptOv.remove.has(compAddr(a)));
  overridesFor().retrieve = (overridesFor().retrieve || []).filter(a => rosterSet.has(compAddr(a)) || keptOv.retrieve.has(compAddr(a)));
}

// The task's own zone (derived from its SSS coordinates) is authoritative for
// SSS/end-time display and entry; the browser zone is only a fallback.
async function detectTaskTimezone(task) {
  return compTaskLocationTz(task) || Intl.DateTimeFormat().resolvedOptions().timeZone || null;
}
async function ensureTaskTimezone(task) {
  if (!task) return null;
  task.tz = await detectTaskTimezone(task);
  const el = $('taskTzInput'); if (el) el.value = task.tz || '';
  return task.tz;
}
// Task files from Telegram/browser downloads often carry the date in the name
// in several formats. Return a normalised YYYY-MM-DD string when recognisable.
function dateFromFileName(fileName) {
  const s = String(fileName || '');
  let m = s.match(/(20\d{2})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{2})[-._](\d{2})[-._](20\d{2})/);
  if (m) {
    const d = `${m[3]}-${m[2]}-${m[1]}`;
    const dt = new Date(d + 'T00:00:00Z');
    if (Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === d) return d;
  }
  m = s.match(/(20\d{2})(\d{2})(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}
// Accept either a bare group id or the full lt.flymaster.net/bs.php?grp=NN URL.
function flymasterGroupFromInput(value) {
  const s = String(value || '').trim();
  const m = s.match(/[?&]grp=(\d{1,8})/i) || s.match(/\b(\d{1,8})\b/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function taskFlymasterConfig(task) {
  const f = task?.flymaster || {};
  const group = Number(f.group);
  const valid = Number.isFinite(group) && group > 0;
  // `groups` array form (MT-4a): single active task sends just its group;
  // a multi-task union push lands with MT-2.
  return { enabled: !!f.enabled && valid, group: valid ? group : null, groups: valid ? [group] : [] };
}
// The task's Airtribune race identity for scoring/marker filtering. Expiry
// nulls airtribune.group (feed off), so an ended roster task would otherwise
// look like a plain OGN task and its air… pilots would be skipped by the
// same-event A/B guard — derive the race from roster keys in that case.
function compTaskAirRace(task, entryId) {
  const direct = Number(task?.airtribune?.group);
  if (direct > 0) return direct;
  const id = entryId || activeTaskId;
  const pools = [...(overridesFor(id).add || []), ...participantsFor(id).keys()];
  for (const k of pools) {
    const m = String(k).match(/^air(\d+)_/i);
    if (m) return Number(m[1]);
  }
  return 0;
}
// Task end: uploaded deadline first, then the Rules field, else 6 h after SSS.
function taskEndMs(task) {
  const explicit = Number(task?.endEpochMs);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const sss = Number(task?.sssEpochMs) || Number(taskSssEpochMs(task)) || Date.now();
  return sss + 6 * 3600000;
}
function localTimeForEpoch(ms, tz) {
  if (!Number.isFinite(Number(ms))) return '';
  const hm = tz ? compTimeHm(Number(ms), tz) : '';
  if (hm) return hm;
  const d = new Date(Number(ms)), pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// The file's UTC time gate is authoritative for auto start detection. Older
// saves could drift when a delayed local time was converted back to an epoch
// (e.g. 06:00Z became 06:04Z). Repair only when the user has not explicitly
// edited the start rules, and only for a plausible small divergence.
function repairTaskStartFromGate(task) {
  if (!task || task.startModeSource === 'edited') return false;
  const gate = Number((Array.isArray(task.timeGatesMs) ? task.timeGatesMs : [])[0]);
  if (!Number.isFinite(gate)) return false;
  const sss = Number(task.sssEpochMs);
  if (Number.isFinite(sss) && Math.abs(sss - gate) < 60 * 1000) return false;
  if (Number.isFinite(sss) && Math.abs(sss - gate) > 6 * 3600 * 1000) return false;
  task.sssEpochMs = gate;
  task.sssTime = localTimeForEpoch(gate, task.tz);
  return true;
}
function readTaskEndInput(task) {
  const value = String($('taskEndTimeInput')?.value || '').trim();
  if (!value) return null;
  let ms = taskLocalToEpochMs(task?.date, value, task?.tz);
  if (!Number.isFinite(ms)) return null;
  const start = Number(task?.sssEpochMs) || Number(taskSssEpochMs(task)) || 0;
  if (start && ms < start) ms += 86400000; // past-midnight deadline
  return ms;
}
// A group is valid for 24 h from the moment it was saved; after that both the
// task JSON and the server config are cleared so the feed stops silently.
function expireFlymasterConfig(task) {
  const fm = task?.flymaster;
  if (!fm?.enabled || !Number.isFinite(Number(fm.savedAtMs))) return false;
  if (Date.now() - Number(fm.savedAtMs) < 86400000) return false;
  // Stop the feed window only; keep rosterOnly (scoring setting) for the
  // task's lifetime — Airtribune preserves it the same way.
  task.flymaster = { enabled: false, group: null, savedAtMs: null, rosterOnly: !!fm.rosterOnly };
  return true;
}
function checkFlymasterExpiry() {
  const primary = activeTask();
  if (!primary) return;
  let changed = false;
  let primaryEnded = false;
  let primaryExpired = false;
  for (const e of visibleTaskEntries()) {
    const task = e.task;
    if (!task) continue;
    const expired = expireFlymasterConfig(task);
    const ended = !!task.flymaster?.enabled && Date.now() > taskEndMs(task);
    if (!expired && !ended) continue;
    if (ended) task.flymaster = { enabled: false, group: null, savedAtMs: null, rosterOnly: !!task.flymaster?.rosterOnly };
    changed = true;
    if (e.id === activeTaskId) { primaryEnded = ended; primaryExpired = expired; }
  }
  if (!changed) return;
  saveSavedTasks();
  syncFlymasterConfig();
  syncFlymasterHint();
  if (primaryEnded || primaryExpired) {
    ctx.showToast(primaryEnded ? 'Task ended — Flymaster feed stopped.' : 'Flymaster group expired after 24 hours.', 3600);
  }
}
function syncFlymasterHint() {
  // Tip visibility is owned by syncFeedSourceUI (single source-aware tip).
  feedSourceOverride = null;
  syncFeedSourceUI();
}
$('taskFlymasterEnabled')?.addEventListener('change', syncFlymasterHint);

async function syncFlymasterStatus() {
  const el = $('taskFlymasterStatus');
  const dot = $('flymasterDot');
  const task = activeTask();
  try {
    const j = await fetch('ogn-proxy.php?flymaster_status=1', { cache: 'no-store' }).then(r => r.json());
    const h = j.health;
    const admin = j.admin;
    const state = String(h?.state || 'unknown');
    const lastMs = Number(h?.last_write_ms) || 0;
    const ageSec = lastMs ? Math.max(0, Math.round((Date.now() - lastMs) / 1000)) : null;
    const stalled = state === 'error' || state === 'disabled' || (state === 'connected' && ageSec != null && ageSec > 120);
    // Blue dot in the aircraft-list status bar whenever the feeder is live —
    // independent of whether a competition task is loaded.
    if (dot) dot.hidden = !h || stalled;
    maybeAutoImportFlymasterRoster();
    if (admin) {
      flymasterAdminStatusText(`Override: ${admin.enabled ? `feed ON (group ${admin.group})` : 'feed STOPPED'}${admin.ends_at ? ` · ends ${new Date(admin.ends_at * 1000).toLocaleString()}` : ''}`);
    }
    // The override can be active with no task config, so show the line then too.
    const showDetail = !!el && !!task && (!!task?.flymaster?.enabled || !!admin || taskFlymasterConfig(task).group != null);
    if (!showDetail) { if (el) el.hidden = true; return; }
    el.hidden = false;
    if (!task?.flymaster?.enabled && taskFlymasterConfig(task).group != null) {
      el.textContent = `Flymaster: stopped · group ${taskFlymasterConfig(task).group} kept — switch on to resume.`;
      el.classList.remove('comp-warn');
      return;
    }
    if (!h) { el.textContent = 'Flymaster: no feeder status yet.'; return; }
    const ago = ageSec == null ? '' : ` · last tick ${ctx.fmtAge(ageSec)}`;
    const adminTxt = admin ? ` · admin override ${admin.enabled ? 'ON' : 'STOPPED'}` : '';
    const bfList = Array.isArray(j.backfills) ? j.backfills : [];
    const bf = bfList.find(b => Number(b?.group_id) === Number(task?.flymaster?.group)) || bfList[0] || null;
    const bfTxt = bf?.done_at ? ` · backfill ${Number(bf.group_id) || ''} done ${new Date(Number(bf.done_at) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const fmSavedAt = Number(task?.flymaster?.savedAtMs) || 0;
    const fmEndMs = Math.min(fmSavedAt ? fmSavedAt + 86400000 : Infinity, taskEndMs(task) || Infinity);
    const stopTxt = task?.flymaster?.enabled && Number.isFinite(fmEndMs) ? ` · stops ${new Date(fmEndMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    el.textContent = `Flymaster: ${state}${ago}${stalled ? ' · stalled' : ''}${adminTxt}${bfTxt}${stopTxt}`;
    el.classList.toggle('comp-warn', !!stalled);
  } catch (_) { if (el) el.hidden = true; if (dot) dot.hidden = true; }
}

async function syncFlymasterConfig() {
  const task = activeTask();
  const cfg = taskFlymasterConfig(task);
  // MT-2: union of the visible tasks' Flymaster groups (Flymaster stays
  // optional per task — tasks without a group contribute nothing).
  const visEntries = visibleTaskEntries().filter(e => e?.task);
  if (visEntries.length > 1) {
    const groups = [];
    let enabled = false;
    let endsAt = 0;
    let startsAt = Infinity;
    // Per-group backfill windows: the global min-start/max-end union let an
    // older visible task starve today's backfill (its window always won the
    // spawn and the completion record then blocked every later push).
    const winByGroup = new Map();
    for (const e of visEntries) {
      repairTaskStartFromGate(e.task);
      const c = taskFlymasterConfig(e.task);
      if (c.group != null && !groups.includes(c.group)) groups.push(c.group);
      if (c.enabled) enabled = true;
      const eEnd = Math.floor(taskEndMs(e.task) / 1000);
      endsAt = Math.max(endsAt, eEnd);
      const w = taskStartWindowMs(e.task);
      const st = Math.floor((Number(e.task?.sssEpochMs) || (w && w.start) || Date.now()) / 1000);
      if (st < startsAt) startsAt = st;
      if (c.group != null) {
        const cur = winByGroup.get(c.group);
        if (!cur) winByGroup.set(c.group, { group: c.group, starts_at: st, ends_at: eEnd });
        else { cur.starts_at = Math.min(cur.starts_at, st); cur.ends_at = Math.max(cur.ends_at, eEnd); }
      }
    }
    cfg.groups = groups;
    cfg.group = groups[0] ?? null;
    cfg.enabled = enabled && groups.length > 0;
    cfg.ends_at = endsAt;
    cfg.starts_at = Number.isFinite(startsAt) ? startsAt : Math.floor(Date.now() / 1000);
    cfg.windows = [...winByGroup.values()];
  } else {
    cfg.ends_at = Math.floor(taskEndMs(task) / 1000);
    // The proxy passes this to the one-shot backfill so a task published after
    // takeoff can still replay the earlier fixes.
    const win = taskStartWindowMs(task);
    repairTaskStartFromGate(task);
    cfg.starts_at = Math.floor((Number(task?.sssEpochMs) || (win && win.start) || Date.now()) / 1000);
    cfg.windows = cfg.group != null ? [{ group: cfg.group, starts_at: cfg.starts_at, ends_at: cfg.ends_at }] : [];
  }
  // Identify the task so the server can require the uploader/admin token for
  // this write: viewers without one can no longer change the global config.
  const entry = getActiveTaskEntry();
  if (entry?.serverId) {
    cfg.id = entry.serverId;
    const token = compCurrentAuthToken(entry.serverId);
    if (token) cfg.token = token;
  }
  try {
    await fetch('ogn-proxy.php?flymaster_config=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg)
    });
  } catch (_) {}
  syncFlymasterStatus();
}

// --- Flymaster feed controls -------------------------------------------------
// The live-feed switch applies immediately (no separate Save needed); the
// group field next to it is the single group source for feed, import and the
// admin override default.
$('taskFlymasterEnabled')?.addEventListener('change', () => {
  const task = activeTask();
  if (!task) return;
  const on = !!$('taskFlymasterEnabled')?.checked;
  const group = flymasterGroupFromInput($('taskFlymasterGroup')?.value) ?? taskFlymasterConfig(task).group;
  if (on && group == null) {
    ctx.showToast('Enter a Flymaster group first.', 2800);
    $('taskFlymasterGroup')?.focus();
    if ($('taskFlymasterEnabled')) $('taskFlymasterEnabled').checked = false;
    return;
  }
  const prevFmSavedAt = Number(task.flymaster?.savedAtMs) || 0;
  task.flymaster = {
    enabled: on, group: on ? group : taskFlymasterConfig(task).group,
    // Stop/resume keeps the 24 h clock: stopping preserves savedAtMs, and
    // resuming inside the window keeps it (only an expired clock restarts).
    savedAtMs: on ? (prevFmSavedAt && prevFmSavedAt + 86400000 > Date.now() ? prevFmSavedAt : Date.now()) : (prevFmSavedAt || null),
    rosterOnly: !!task.flymaster?.rosterOnly
  };
  saveSavedTasks();
  syncFlymasterHint();
  syncFlymasterConfig();
});

// Single-class roster import: populate participants from the Flymaster
// pilot_list accumulated for this task's group, then score only those
// pilots (task.flymaster.rosterOnly — enforced in evaluateCompetitionStarts
// and in the server results builder). The daemon must already be fetching
// the group (feed toggle above) so pilot_list rows exist server-side.
async function fetchFlymasterRosterRows(group) {
  const j = await fetch('ogn-proxy.php?flymaster_roster=1', { cache: 'no-store' }).then(r => r.json());
  const pilots = Array.isArray(j?.pilots) ? j.pilots : [];
  // Entered pilots only: a real (non-numeric) profile name or a
  // race-assigned competition number (comp_no, from pilot_list "ci").
  // Anonymous devices sharing the group feed (empty name, ci=0) are not
  // competitors — nor are pool trackers whose device profile name is a bare
  // number ("1177", ci=0; Porterville 8106, 2026-12-14) — exclude them here
  // exactly as the server builder's roster filter does.
  return pilots.filter(p => {
    const nm = String(p?.name || '').trim();
    return (Number(p?.group_id) === group
      || String(p?.address || '').toLowerCase().startsWith(`fly${group}_`))
      && ((nm !== '' && !/^\d+$/.test(nm)) || Number(p?.comp_no) > 0);
  });
}
async function applyFlymasterRoster(rows, group, opts = {}) {
  const task = activeTask();
  if (!task) return 0;
  if (!Array.isArray(rows) || !rows.length) return 0; // never purge on an empty roster
  const preserveManual = !!opts.preserveManual;
  const prevCtx = compTaskCtx;
  compTaskCtx = activeTaskId; // primary-scoped import (sync part below)
  const rosterSet = new Set();
  for (const p of rows) {
    const addr = compAddr(p?.address);
    if (addr) rosterSet.add(addr);
  }
  // Flymaster-sourced comp: roster is authoritative — keep only pilots fetched
  // from Flymaster for this group. Manual import preserves manually-added
  // pilots/overrides that are not in the roster; auto import stays strict.
  reconcileRosterMembership(rosterSet, preserveManual);
  let imported = 0;
  for (const p of rows) {
    const addr = compAddr(p?.address);
    if (!addr || compIsRemoved(addr)) continue;
    if (!overridesFor().add.includes(addr)) overridesFor().add.push(addr);
    const prev = participantsFor().get(addr);
    // Never let a numeric/address-like roster name (device-form pilot_list
    // frame) overwrite a real participant name, and vice versa: prefer
    // whichever side has the real name.
    const rosterName = String(p?.name || '').trim();
    const name = (!compAddressLike(rosterName) && rosterName) ? rosterName
      : (String(prev?.name || '').trim() || rosterName || addr);
    const rowType = Number(p?.type) || (String(p?.icon || '').toLowerCase().includes('hang') ? 6 : 7);
    const patch = { name, source: 'roster', lastSeenMs: prev?.lastSeenMs || ctx.serverNow(), type: rowType };
    if (!prev) patch.status = 'armed';
    upsertCompetitionParticipant(addr, patch);
    compRememberName(addr, name);
    imported++;
  }
  task.flymaster = {
    ...(task.flymaster || {}),
    enabled: !!task.flymaster?.enabled, group,
    rosterOnly: true
  };
  const entry = getActiveTaskEntry();
  if (entry) entry.pilotOverrides = competitionPilotOverrides;
  saveSavedTasks();
  // The ctx was only needed for the synchronous participant/override work:
  // restore it before the network push so a task switch during the request
  // cannot route a later render or toggle to this task's store.
  compTaskCtx = prevCtx;
  // Plant rosterOnly server-side (the results builder reads it from
  // task_json) and push overrides+participants with it, when we hold the
  // uploader/admin token for this published task.
  if (entry?.serverId) {
    // Hold the overrides poll off this task until the push below is
    // acknowledged: without this, a browser holding no publish token lets
    // the 15 s poll restore the server overrides (no Flymaster adds) over
    // the local import every cycle, and the 30 s auto-import re-adds +
    // re-toasts forever. The roster-signature guard in
    // maybeAutoImportFlymasterRoster is the backstop if this clears early.
    compOverridesDirtyTasks.add(entry.id);
    const token = compCurrentAuthToken(entry.serverId);
    if (token) {
      const participants = [...participantsFor(entry.id).values()]
        .map(p => ({ ...p, name: compBestName(p.address, p.name, compResultNameFor(p.address)) }));
      try {
        const res = await fetch('ogn-proxy.php?competition_update=1', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: entry.serverId, token, task, participants, pilot_overrides: competitionPilotOverrides })
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) compOverridesDirtyTasks.delete(entry.id);
      } catch (_) { compOverridesDirtyTasks.delete(entry.id); } // let the poll restore server truth
    }
  }
  renderCompetitionParticipants();
  return imported;
}
async function importFlymasterRoster() {
  const task = activeTask();
  if (!task) { ctx.showToast('Load a competition task first.', 2200); return; }
  const group = flymasterGroupFromInput($('taskFlymasterGroup')?.value) ?? taskFlymasterConfig(task).group;
  if (group == null) {
    ctx.showToast('Enter a Flymaster group first.', 2800);
    $('taskFlymasterGroup')?.focus();
    return;
  }
  let rows;
  try {
    rows = await fetchFlymasterRosterRows(group);
  } catch (_) {
    ctx.showToast('Flymaster roster fetch failed.', 2600);
    return;
  }
  if (!rows.length) {
    ctx.showToast(`No Flymaster pilot list yet for group ${group} — enable the feed first, then retry.`, 3400);
    return;
  }
  const imported = await applyFlymasterRoster(rows, group, { preserveManual: true });
  fmRosterLastSig = fmRosterSig(rows, group);
  ctx.showToast(`Imported ${imported} pilot${imported === 1 ? '' : 's'} from Flymaster group ${group}.`, 3000);
}
// Automatic import (called from the Flymaster status poll): while the feed
// is enabled for the active task, import any pilot_list pilots not yet in
// the overrides/participants (or imported under a numeric placeholder name
// that the roster has since resolved to a real name). Silent when there is
// nothing new; the manual button above remains the force-retry.
let fmRosterAutoInFlight = false;
// Signature of the roster as last applied this session. A browser without
// the publish token cannot make its import stick server-side, so the 15 s
// overrides poll keeps restoring overrides without the Flymaster adds;
// without this guard every 30 s poll looks "missing" again and re-toasts.
let fmRosterLastSig = '';
function fmRosterSig(rows, group) {
  const parts = rows.map(p => `${compAddr(p?.address) || ''}|${String(p?.name || '').trim()}|${Number(p?.type) || 0}`).sort();
  return `${activeTaskId}|${group}|${parts.join(',')}`;
}
async function maybeAutoImportFlymasterRoster() {
  if (fmRosterAutoInFlight) return;
  const task = activeTask();
  if (!task?.flymaster?.enabled) return;
  const group = taskFlymasterConfig(task).group;
  if (group == null) return;
  fmRosterAutoInFlight = true;
  try {
    const rows = await fetchFlymasterRosterRows(group);
    if (!rows.length) return; // transient empty/error response: never purge roster
    const sig = fmRosterSig(rows, group);
    const rosterChanged = sig !== fmRosterLastSig;
    const missing = rows.filter(p => {
      const addr = compAddr(p?.address);
      if (!addr || compIsRemoved(addr)) return false;
      const cur = participantsFor().get(addr);
      // Also refresh when the roster now carries a real name for a pilot
      // imported earlier under a numeric/address-like placeholder (the
      // device-form pilot_list frame arrived first; Porterville 8106).
      const rosterName = String(p?.name || '').trim();
      // Judge the CURRENT display name (best-known incl. remembered), not
      // the raw record: a live tick may have rewritten the raw name back to
      // a numeric placeholder while the remembered real name already healed
      // the display — that must not retrigger an import (toast loop).
      const needsName = !!cur && rosterName !== '' && !compAddressLike(rosterName)
        && compAddressLike(compBestName(addr, cur.name));
      return needsName || !overridesFor().add.includes(addr) || !participantsFor().has(addr)
        || !cur?.type;
    });
    if (!rosterChanged) {
      // Same roster: repair missing roster rows/adds/names silently without
      // purging manually-added non-roster pilots/overrides. Strict purge
      // still runs when the roster signature actually changes below.
      if (!missing.length) return;
      await applyFlymasterRoster(rows, group, { preserveManual: true });
      return;
    }
    if (!missing.length) {
      // Roster changed but all rows are present: purge lingering non-roster
      // participants/overrides (strict Flymaster roster).
      const rosterSet = new Set(rows.map(p => compAddr(p?.address)).filter(Boolean));
      const hasStale = [...participantsFor().keys()].some(a => !rosterSet.has(compAddr(a)))
        || (overridesFor().add || []).some(a => !rosterSet.has(compAddr(a)))
        || (overridesFor().remove || []).some(a => !rosterSet.has(compAddr(a)));
      if (!hasStale) { fmRosterLastSig = sig; return; }
    }
    // Toast only for genuinely new pilots — a pure name/type refresh of
    // already-imported pilots applies silently.
    const hasNew = missing.some(p => {
      const addr = compAddr(p?.address);
      return !!addr && (!participantsFor().has(addr) || !overridesFor().add.includes(addr));
    });
    const imported = await applyFlymasterRoster(rows, group);
    fmRosterLastSig = sig;
    if (imported > 0 && hasNew) ctx.showToast(`Imported ${imported} pilot${imported === 1 ? '' : 's'} from Flymaster group ${group}.`, 3000);
  } catch (_) {}
  finally { fmRosterAutoInFlight = false; }
}
$('btnFlymasterRoster')?.addEventListener('click', () => { importFlymasterRoster(); });

// Admin override controls. The token is typed by an admin and remembered in
// this browser (it is never shipped in the page).
const COMP_ADMIN_TOKEN_KEY = 'ogn_comp_admin_token';
try {
  const savedAdminToken = localStorage.getItem(COMP_ADMIN_TOKEN_KEY);
  if (savedAdminToken && $('compAdminToken')) $('compAdminToken').value = savedAdminToken;
} catch (_) {}
$('compAdminToken')?.addEventListener('input', () => {
  try { localStorage.setItem(COMP_ADMIN_TOKEN_KEY, String($('compAdminToken')?.value || '')); } catch (_) {}
});
$('btnCompAdminForget')?.addEventListener('click', () => {
  try { localStorage.removeItem(COMP_ADMIN_TOKEN_KEY); } catch (_) {}
  if ($('compAdminToken')) $('compAdminToken').value = '';
  flymasterAdminStatusText('Admin token forgotten on this device.');
  airtribuneAdminStatusText('Admin token forgotten on this device.');
});
function flymasterAdminStatusText(text, warn = false) {
  const el = $('flymasterAdminStatus');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('comp-warn', !!warn);
}
async function postFlymasterAdmin(body) {
  const token = String($('compAdminToken')?.value || '').trim();
  if (!token) { flymasterAdminStatusText('Admin token required.', true); $('compAdminToken')?.focus(); return null; }
  try {
    const res = await fetch('ogn-proxy.php?flymaster_admin=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, ...body })
    });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.ok) { flymasterAdminStatusText(j?.error || `Request failed (${res.status}).`, true); return null; }
    return j;
  } catch (_) { flymasterAdminStatusText('Admin request failed.', true); return null; }
}
$('btnFlymasterAdminEnable')?.addEventListener('click', async () => {
  const group = flymasterGroupFromInput($('flymasterAdminGroup')?.value);
  if (group == null) { flymasterAdminStatusText('Enter a valid Flymaster group.', true); return; }
  const j = await postFlymasterAdmin({ group, enabled: true, hours: 24 });
  if (j) { flymasterAdminStatusText(`Override: feed ON for group ${j.group}${j.ends_at ? ` until ${new Date(j.ends_at * 1000).toLocaleString()}` : ''}.`); syncFlymasterStatus(); }
});
$('btnFlymasterAdminStop')?.addEventListener('click', async () => {
  if (!confirm('Stop the Flymaster feeder? This overrides the task config until cleared.')) return;
  const group = flymasterGroupFromInput($('flymasterAdminGroup')?.value)
    ?? taskFlymasterConfig(activeTask()).group ?? 8104;
  const j = await postFlymasterAdmin({ group, enabled: false });
  if (j) { flymasterAdminStatusText('Override: feed STOPPED (all groups).'); syncFlymasterStatus(); }
});
$('btnFlymasterAdminClear')?.addEventListener('click', async () => {
  const j = await postFlymasterAdmin({ clear: true });
  if (j) { flymasterAdminStatusText('Override cleared — task config is back in control.'); syncFlymasterStatus(); }
});

// --- Airtribune feed controls (twin of the Flymaster workflow above) --------
// The only identity needed is the race id from airtribune.com/play/<id>/2d;
// the daemon resolves the contest and polls participants + last_points, and
// the proxy merges its DB into the live stream like flymaster_positions.
function airtribuneRaceFromInput(value) {
  const s = String(value || '').trim();
  const m = s.match(/airtribune\.com\/play\/(\d{1,8})/i) || s.match(/\/play\/(\d{1,8})/i) || s.match(/\b(\d{1,8})\b/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function taskAirtribuneConfig(task) {
  const f = task?.airtribune || {};
  const group = Number(f.group);
  const valid = Number.isFinite(group) && group > 0;
  return { enabled: !!f.enabled && valid, group: valid ? group : null, groups: valid ? [group] : [] };
}
function expireAirtribuneConfig(task) {
  const at = task?.airtribune;
  if (!at?.enabled || !Number.isFinite(Number(at.savedAtMs))) return false;
  if (Date.now() - Number(at.savedAtMs) < 86400000) return false;
  task.airtribune = { enabled: false, group: null, savedAtMs: null, rosterOnly: !!at.rosterOnly };
  return true;
}
function checkAirtribuneExpiry() {
  const primary = activeTask();
  if (!primary) return;
  let changed = false;
  let primaryEnded = false;
  let primaryExpired = false;
  for (const e of visibleTaskEntries()) {
    const task = e.task;
    if (!task) continue;
    const expired = expireAirtribuneConfig(task);
    const ended = !!task.airtribune?.enabled && Date.now() > taskEndMs(task);
    if (!expired && !ended) continue;
    if (ended) task.airtribune = { enabled: false, group: null, savedAtMs: null, rosterOnly: !!task.airtribune?.rosterOnly };
    changed = true;
    if (e.id === activeTaskId) { primaryEnded = ended; primaryExpired = expired; }
  }
  if (!changed) return;
  saveSavedTasks();
  syncAirtribuneConfig();
  syncAirtribuneHint();
  if (primaryEnded || primaryExpired) {
    ctx.showToast(primaryEnded ? 'Task ended — Airtribune feed stopped.' : 'Airtribune race expired after 24 hours.', 3600);
  }
}
// Periodic counterpart to the readSavedTasks() filter: catches tasks that
// cross end+24h while the page stays open. An expired active task is
// cleared with a full reset (user decision Dec 2026); the task currently
// being replayed (roster replay) is deferred until replay exits.
function pruneExpiredSavedTasks() {
  if (!savedTasks.length) return;
  const replayingTaskId = (compReplayTaskId && ctx?.replayActive) ? compReplayTaskId : null;
  const nowMs = Date.now();
  const kept = savedTasks.filter(e => e && (!compTaskExpired(e.task, nowMs, e.cachedResults) || e.id === replayingTaskId));
  if (kept.length === savedTasks.length) return;
  const activePruned = !!(activeTaskId && !kept.some(e => e.id === activeTaskId));
  savedTasks = kept;
  if (activePruned) {
    activeTaskId = null;
    saveActiveTaskId();
    competitionPilotOverrides = normalizeCompOverrides({ add: [], remove: [], retrieve: [] });
    resetCompetitionParticipants();
  }
  saveSavedTasks();
  syncTaskLayer();
  renderSavedTasks();
  if (activePruned) ctx?.showToast?.('Expired competition task cleared.', 3000);
}
function syncAirtribuneHint() {
  feedSourceOverride = null;
  syncFeedSourceUI();
}
// Live-feed source (Dec 14 2026): one Source control at the top of the panel
// (None / Flymaster / Airtribune — mutually exclusive per task; same-event
// A/B coverage stays separate tasks). It drives everything source-specific:
// which Live feed block shows, which task-import panel shows in the Task
// section, and the per-feed switches (their change handlers keep
// validation/auto-publish semantics). A configured source's feed is on
// unless explicitly stopped via its switch (stop keeps id + 24 h clock).
// feedSourceOverride keeps the chosen source visible while its id is not
// entered yet; the hint syncs clear it on manual toggle/task sync.
let feedSourceOverride = null;
function syncFeedSourceUI() {
  const seg = $('feedSourceSeg');
  if (!seg) return;
  const task = activeTask();
  const flyOn = !!$('taskFlymasterEnabled')?.checked;
  const airOn = !!$('taskAirtribuneEnabled')?.checked;
  const flyCfgd = taskFlymasterConfig(task).group != null || !!$('taskFlymasterGroup')?.value?.trim();
  const airCfgd = taskAirtribuneConfig(task).group != null || !!$('taskAirtribuneGroup')?.value?.trim();
  const src = feedSourceOverride || (airOn ? 'air' : flyOn ? 'fly' : airCfgd ? 'air' : flyCfgd ? 'fly' : 'none');
  seg.querySelectorAll('[data-feed-source]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.feedSource === src)));
  const fb = $('flymasterBlock'), ab = $('airtribuneBlock');
  if (fb) fb.hidden = src !== 'fly';
  if (ab) ab.hidden = src !== 'air';
  // Single source-aware tip (consistent structure, relevant to the selected
  // source and its on/stopped state); hidden for None.
  const tip = $('feedSourceTip');
  if (tip) {
    const stopped = src === 'fly' ? (!flyOn && flyCfgd) : src === 'air' ? (!airOn && airCfgd) : false;
    const txt = src === 'fly'
      ? (stopped
        ? 'Feed stopped — group kept. Switch on to resume; the pilot list imports automatically.'
        : 'Enter the group, then enable after this task is published on lt.flymaster.net for it — saving publishes this task so the feed can start, and the pilot list imports automatically.')
      : src === 'air'
        ? (stopped
          ? 'Feed stopped — race kept. Switch on to resume; the pilot list imports automatically.'
          : 'Enter the race id from the play URL — it is the only identity needed. Positions trail the event by a few minutes, like the Airtribune player itself.')
        : '';
    tip.textContent = txt;
    tip.hidden = !txt;
  }
}
$('feedSourceSeg')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-feed-source]');
  if (!btn) return;
  const src = btn.dataset.feedSource;
  const setToggle = (id, on) => { const el = $(id); if (el && el.checked !== on) { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); } };
  setToggle('taskAirtribuneEnabled', src === 'air');
  setToggle('taskFlymasterEnabled', src === 'fly');
  feedSourceOverride = src;
  syncFeedSourceUI();
  if (src === 'fly') $('taskFlymasterGroup')?.focus();
  if (src === 'air') $('taskAirtribuneGroup')?.focus();
});
$('taskAirtribuneEnabled')?.addEventListener('change', syncAirtribuneHint);
async function syncAirtribuneStatus() {
  const el = $('taskAirtribuneStatus');
  const dot = $('airtribuneDot');
  const task = activeTask();
  try {
    const j = await fetch('ogn-proxy.php?airtribune_status=1', { cache: 'no-store' }).then(r => r.json());
    const h = j.health;
    const admin = j.admin;
    const state = String(h?.state || 'unknown');
    const pollMs = Number(h?.last_write_ms) || 0;
    const pollAgeSec = pollMs ? Math.max(0, Math.round((Date.now() - pollMs) / 1000)) : null;
    const dataSec = Number(h?.last_tick_fm) || 0;
    const dataAgeSec = dataSec ? Math.max(0, Math.round(Date.now() / 1000 - dataSec)) : null;
    const stalled = state === 'error' || state === 'disabled' || (state === 'connected' && pollAgeSec != null && pollAgeSec > 180);
    if (dot) dot.hidden = !h || stalled;
    maybeAutoImportAirtribuneRoster();
    if (admin) {
      airtribuneAdminStatusText(`Override: ${admin.enabled ? `feed ON (race ${admin.race ?? admin.group})` : 'feed STOPPED'}${admin.ends_at ? ` · ends ${new Date(admin.ends_at * 1000).toLocaleString()}` : ''}`);
    }
    const showDetail = !!el && !!task && (!!task?.airtribune?.enabled || !!admin || taskAirtribuneConfig(task).group != null);
    if (!showDetail) { if (el) el.hidden = true; return; }
    el.hidden = false;
    if (!task?.airtribune?.enabled && taskAirtribuneConfig(task).group != null) {
      el.textContent = `Airtribune: stopped · race ${taskAirtribuneConfig(task).group} kept — switch on to resume.`;
      el.classList.remove('comp-warn');
      return;
    }
    if (!h) { el.textContent = 'Airtribune: no feeder status yet.'; return; }
    const pollAgo = pollAgeSec == null ? '' : ` · last poll ${ctx.fmtAge(pollAgeSec)}`;
    const dataAgo = dataAgeSec == null ? '' : ` · data ${ctx.fmtAge(dataAgeSec)}`;
    const raceTxt = Number(task?.airtribune?.group) > 0 ? ` · race ${Number(task.airtribune.group)}` : '';
    const adminTxt = admin ? ` · admin override ${admin.enabled ? 'ON' : 'STOPPED'}` : '';
    const bfList = Array.isArray(j.backfills) ? j.backfills : [];
    const bf = bfList.find(b => Number(b?.race_id) === Number(task?.airtribune?.group)) || bfList[0] || null;
    const bfTxt = bf?.done_at ? ` · backfill ${Number(bf.race_id) || ''} done ${new Date(Number(bf.done_at) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const atSavedAt = Number(task?.airtribune?.savedAtMs) || 0;
    const atEndMs = Math.min(atSavedAt ? atSavedAt + 86400000 : Infinity, taskEndMs(task) || Infinity);
    const stopTxt = task?.airtribune?.enabled && Number.isFinite(atEndMs) ? ` · stops ${new Date(atEndMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    el.textContent = `Airtribune: ${state}${raceTxt}${pollAgo}${dataAgo}${stalled ? ' · stalled' : ''}${adminTxt}${bfTxt}${stopTxt}`;
    el.classList.toggle('comp-warn', !!stalled);
  } catch (_) { if (el) el.hidden = true; if (dot) dot.hidden = true; }
}
async function syncAirtribuneConfig() {
  const task = activeTask();
  const cfg = taskAirtribuneConfig(task);
  // Same-event A/B: the daemon config is ONE global server switch. Union
  // races from ALL saved tasks in this browser (not just visible ones, so
  // sole-activating the FANET task doesn't drop the Airtribune race), and
  // never push at all when this browser has no Airtribune race saved — a
  // FANET-only browser must not stomp another browser's feed off at boot.
  // A deliberate toggle-off (race saved, enabled=false) still pushes
  // disabled via the raceEntries fallback below.
  const raceEntries = savedTasks.filter(e => e?.task && taskAirtribuneConfig(e.task).group != null);
  if (!raceEntries.length) { syncAirtribuneStatus(); return; }
  const enabledEntries = raceEntries.filter(e => taskAirtribuneConfig(e.task).enabled);
  const unionEntries = enabledEntries.length ? enabledEntries : raceEntries;
  const groups = [];
  let endsAt = 0;
  let startsAt = Infinity;
  for (const e of unionEntries) {
    repairTaskStartFromGate(e.task);
    const c = taskAirtribuneConfig(e.task);
    if (c.group != null && !groups.includes(c.group)) groups.push(c.group);
    endsAt = Math.max(endsAt, Math.floor(taskEndMs(e.task) / 1000));
    const w = taskStartWindowMs(e.task);
    const st = Math.floor((Number(e.task?.sssEpochMs) || (w && w.start) || Date.now()) / 1000);
    if (st < startsAt) startsAt = st;
  }
  cfg.groups = groups;
  cfg.group = groups[0] ?? null;
  cfg.race = groups[0] ?? null;
  cfg.enabled = enabledEntries.length > 0 && groups.length > 0;
  cfg.ends_at = endsAt;
  cfg.starts_at = Number.isFinite(startsAt) ? startsAt : Math.floor(Date.now() / 1000);
  const entry = getActiveTaskEntry();
  if (entry?.serverId) {
    cfg.id = entry.serverId;
    const token = compCurrentAuthToken(entry.serverId);
    if (token) cfg.token = token;
  }
  try {
    await fetch('ogn-proxy.php?airtribune_config=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cfg)
    });
  } catch (_) {}
  syncAirtribuneStatus();
}
$('taskAirtribuneEnabled')?.addEventListener('change', () => {
  const task = activeTask();
  if (!task) return;
  const on = !!$('taskAirtribuneEnabled')?.checked;
  const group = airtribuneRaceFromInput($('taskAirtribuneGroup')?.value) ?? taskAirtribuneConfig(task).group;
  if (on && group == null) {
    ctx.showToast('Enter an Airtribune race id first.', 2800);
    $('taskAirtribuneGroup')?.focus();
    if ($('taskAirtribuneEnabled')) $('taskAirtribuneEnabled').checked = false;
    return;
  }
  const prevAtSavedAt = Number(task.airtribune?.savedAtMs) || 0;
  task.airtribune = {
    enabled: on, group: on ? group : taskAirtribuneConfig(task).group,
    savedAtMs: on ? (prevAtSavedAt && prevAtSavedAt + 86400000 > Date.now() ? prevAtSavedAt : Date.now()) : (prevAtSavedAt || null),
    rosterOnly: !!task.airtribune?.rosterOnly
  };
  saveSavedTasks();
  syncAirtribuneHint();
  syncAirtribuneConfig();
});
async function fetchAirtribuneRosterRows(race) {
  const j = await fetch(`ogn-proxy.php?airtribune_roster=1&race=${race}`, { cache: 'no-store' }).then(r => r.json());
  const pilots = Array.isArray(j?.pilots) ? j.pilots : [];
  return pilots.filter(p => (Number(p?.race_id) === race
    || String(p?.address || '').toLowerCase().startsWith(`air${race}_`))
    && (String(p?.name || '').trim() !== '' || Number(p?.contest_number) > 0));
}
async function applyAirtribuneRoster(rows, race, opts = {}) {
  const task = activeTask();
  if (!task) return 0;
  if (!Array.isArray(rows) || !rows.length) return 0; // never purge on an empty roster
  const preserveManual = !!opts.preserveManual;
  const prevCtx = compTaskCtx;
  compTaskCtx = activeTaskId;
  const rosterSet = new Set();
  for (const p of rows) {
    const addr = compAddr(p?.address);
    if (addr) rosterSet.add(addr);
  }
  // Airtribune-sourced comp: roster is authoritative — keep only pilots fetched
  // from Airtribune for this race. Manual import preserves manually-added
  // pilots/overrides that are not in the roster; auto import stays strict.
  reconcileRosterMembership(rosterSet, preserveManual);
  let imported = 0;
  for (const p of rows) {
    const addr = compAddr(p?.address);
    if (!addr || compIsRemoved(addr)) continue;
    if (!overridesFor().add.includes(addr)) overridesFor().add.push(addr);
    const prev = participantsFor().get(addr);
    const name = String(p?.name || prev?.name || addr).trim() || addr;
    const rowType = Number(p?.type) || 7;
    const patch = { name, source: 'roster', lastSeenMs: prev?.lastSeenMs || ctx.serverNow(), type: rowType };
    if (!prev) patch.status = 'armed';
    upsertCompetitionParticipant(addr, patch);
    compRememberName(addr, name);
    imported++;
  }
  task.airtribune = {
    ...(task.airtribune || {}),
    enabled: !!task.airtribune?.enabled, group: race,
    rosterOnly: true
  };
  const entry = getActiveTaskEntry();
  if (entry) entry.pilotOverrides = competitionPilotOverrides;
  saveSavedTasks();
  // Restore before the network push (see applyFlymasterRoster).
  compTaskCtx = prevCtx;
  if (entry?.serverId) {
    const token = compCurrentAuthToken(entry.serverId);
    if (token) {
      const participants = [...participantsFor().values()]
        .map(p => ({ ...p, name: compBestName(p.address, p.name, compResultNameFor(p.address)) }));
      try {
        await fetch('ogn-proxy.php?competition_update=1', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: entry.serverId, token, task, participants, pilot_overrides: competitionPilotOverrides })
        });
      } catch (_) {}
    }
  }
  renderCompetitionParticipants();
  return imported;
}
async function importAirtribuneRoster() {
  const task = activeTask();
  if (!task) { ctx.showToast('Load a competition task first.', 2200); return; }
  const race = airtribuneRaceFromInput($('taskAirtribuneGroup')?.value) ?? taskAirtribuneConfig(task).group;
  if (race == null) {
    ctx.showToast('Enter an Airtribune race id first.', 2800);
    $('taskAirtribuneGroup')?.focus();
    return;
  }
  let rows;
  try {
    rows = await fetchAirtribuneRosterRows(race);
  } catch (_) {
    ctx.showToast('Airtribune roster fetch failed.', 2600);
    return;
  }
  if (!rows.length) {
    ctx.showToast(`No Airtribune pilot list yet for race ${race} — enable the feed first, then retry.`, 3400);
    return;
  }
  const imported = await applyAirtribuneRoster(rows, race, { preserveManual: true });
  atRosterLastSig = atRosterSig(rows, race);
  ctx.showToast(`Imported ${imported} pilot${imported === 1 ? '' : 's'} from Airtribune race ${race}.`, 3000);
}
let atRosterAutoInFlight = false;
let atRosterLastSig = '';
function atRosterSig(rows, race) {
  const parts = rows.map(p => `${compAddr(p?.address) || ''}|${String(p?.name || '').trim()}|${Number(p?.type) || 0}`).sort();
  return `${activeTaskId}|${race}|${parts.join(',')}`;
}
async function maybeAutoImportAirtribuneRoster() {
  if (atRosterAutoInFlight) return;
  const task = activeTask();
  if (!task?.airtribune?.enabled) return;
  const race = taskAirtribuneConfig(task).group;
  if (race == null) return;
  atRosterAutoInFlight = true;
  try {
    const rows = await fetchAirtribuneRosterRows(race);
    if (!rows.length) return; // transient empty/error response: never purge roster
    const sig = atRosterSig(rows, race);
    const rosterChanged = sig !== atRosterLastSig;
    const missing = rows.filter(p => {
      const addr = compAddr(p?.address);
      return addr && !compIsRemoved(addr)
        && (!overridesFor().add.includes(addr) || !participantsFor().has(addr)
          || !participantsFor().get(addr)?.type);
    });
    if (!rosterChanged) {
      // Same roster: silent repair only; manual non-roster additions persist
      // until the roster signature actually changes.
      if (!missing.length) return;
      await applyAirtribuneRoster(rows, race, { preserveManual: true });
      return;
    }
    if (!missing.length) {
      // Roster changed but all rows are present: purge lingering non-roster
      // participants/overrides (strict Airtribune roster).
      const rosterSet = new Set(rows.map(p => compAddr(p?.address)).filter(Boolean));
      const hasStale = [...participantsFor().keys()].some(a => !rosterSet.has(compAddr(a)))
        || (overridesFor().add || []).some(a => !rosterSet.has(compAddr(a)))
        || (overridesFor().remove || []).some(a => !rosterSet.has(compAddr(a)));
      if (!hasStale) { atRosterLastSig = sig; return; }
    }
    const imported = await applyAirtribuneRoster(rows, race);
    atRosterLastSig = sig;
    if (imported > 0) ctx.showToast(`Imported ${imported} pilot${imported === 1 ? '' : 's'} from Airtribune race ${race}.`, 3000);
  } catch (_) {}
  finally { atRosterAutoInFlight = false; }
}
$('btnAirtribuneRoster')?.addEventListener('click', () => { importAirtribuneRoster(); });
function airtribuneAdminStatusText(text, warn = false) {
  const el = $('airtribuneAdminStatus');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('comp-warn', !!warn);
}
async function postAirtribuneAdmin(body) {
  const token = String($('compAdminToken')?.value || '').trim();
  if (!token) { airtribuneAdminStatusText('Admin token required.', true); $('compAdminToken')?.focus(); return null; }
  try {
    const res = await fetch('ogn-proxy.php?airtribune_admin=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, ...body })
    });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.ok) { airtribuneAdminStatusText(j?.error || `Request failed (${res.status}).`, true); return null; }
    return j;
  } catch (_) { airtribuneAdminStatusText('Admin request failed.', true); return null; }
}
$('btnAirtribuneAdminEnable')?.addEventListener('click', async () => {
  const race = airtribuneRaceFromInput($('airtribuneAdminGroup')?.value);
  if (race == null) { airtribuneAdminStatusText('Enter a valid Airtribune race id.', true); return; }
  const j = await postAirtribuneAdmin({ race, enabled: true, hours: 24 });
  if (j) { airtribuneAdminStatusText(`Override: feed ON for race ${j.race}${j.ends_at ? ` until ${new Date(j.ends_at * 1000).toLocaleString()}` : ''}.`); syncAirtribuneStatus(); }
});
$('btnAirtribuneAdminStop')?.addEventListener('click', async () => {
  if (!confirm('Stop the Airtribune feeder? This overrides the task config until cleared.')) return;
  const race = airtribuneRaceFromInput($('airtribuneAdminGroup')?.value)
    ?? taskAirtribuneConfig(activeTask()).group;
  if (race == null) { airtribuneAdminStatusText('Enter a valid Airtribune race id.', true); return; }
  const j = await postAirtribuneAdmin({ race, enabled: false });
  if (j) { airtribuneAdminStatusText('Override: feed STOPPED (all races).'); syncAirtribuneStatus(); }
});
$('btnAirtribuneAdminClear')?.addEventListener('click', async () => {
  const j = await postAirtribuneAdmin({ clear: true });
  if (j) { airtribuneAdminStatusText('Override cleared — task config is back in control.'); syncAirtribuneStatus(); }
});
// HTML time inputs accept HH:MM or HH:MM:SS only — not XCTrack's HH:MM:SSZ.
function taskTimeInputValue(value) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}
// XCTrack gate times are HH:MM:SSZ (UTC time of day); the window length can be
// derived from them even when the task has no absolute date yet.
function taskTimeSeconds(value) {
  const m = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}
function parseTaskDateTime(dateStr, timeStr) {
  const ds = String(dateStr || '').trim();
  let ts = String(timeStr || '').trim();
  if (!ds || !ts) return { epochMs: null, localDate: ds || '', localTime: ts || '', tz: null };
  // Absolute time (UTC/Z or explicit offset)
  if (/[zZ]$/.test(ts) || /[+\-]\d{2}:?\d{2}$/.test(ts)) {
    const iso = `${ds}T${ts}`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) {
      const d = new Date(ms);
      const pad = n => String(n).padStart(2,'0');
      return {
        epochMs: ms,
        localDate: `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`,
        localTime: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null
      };
    }
  }
  // Plain local time (interpreted as browser local on save)
  const ms = taskLocalToEpochMs(ds, ts, null);
  if (Number.isFinite(ms)) {
    const d = new Date(ms);
    const pad = n => String(n).padStart(2,'0');
    return { epochMs: ms, localDate: ds, localTime: ts.replace(/^(\d{2}:\d{2}).*$/, '$1'), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || null };
  }
  return { epochMs: null, localDate: ds, localTime: ts, tz: null };
}
function aircraftNameForComp(a) { return a?.displayName || a?.name || a?.cn || a?.registration || a?.address || ''; }
function isAircraftAirborneForComp(a) {
  const speed = Number(a?.speed); const alt = Number(a?.altitude); const agl = Number(a?.agl);
  if (Number.isFinite(speed) && speed >= 5) return true;
  if (Number.isFinite(agl) && agl >= 40) return true;
  if (Number.isFinite(alt) && alt >= 100) return true;
  return false;
}
function isAircraftLandedForComp(a, prev, now) {
  const speed = Number(a?.speed);
  const seen = Number(a?.lastSeen || a?.seen || now);
  const age = now - seen;
  const slow = Number.isFinite(speed) ? speed < 2 : false;
  const agl = Number(a?.agl);
  const low = Number.isFinite(agl) ? agl < 60 : false;
  // landed heuristic: seen recently but slow/low for a while (tracked via prev)
  return slow && (low || !Number.isFinite(agl)) && age < 10*60*1000;
}
function resetCompStoreScope(scope, taskId) {
  const store = compStoreFor(scope);
  const id = taskId ?? activeTaskId;
  if (id) {
    store.participants.delete(id);
    store.evalLast.delete(id);
    // Sightings are keyed `${taskId}|${task.name}|...`: a task switch or SSS
    // edit creates a new key, so drop this task's old ones with the rest.
    for (const k of store.prevSightings.keys()) if (k.startsWith(`${id}|`)) store.prevSightings.delete(k);
  }
  else { store.participants.clear(); store.evalLast.clear(); store.prevSightings.clear(); }
}
function resetCompetitionParticipants(taskId) {
  // Task lifecycle reset (load/delete/clear): drop both stores for the id so a
  // stale replay map can never leak into a later replay.
  const id = taskId ?? activeTaskId;
  resetCompStoreScope('live', id);
  resetCompStoreScope('replay', id);
  if (!id) { liveCompStore.prevSightings.clear(); replayCompStore.prevSightings.clear(); }
  compLiveSummarySig = '';
  renderCompetitionParticipants();
}
function resetReplayCompetitionParticipants(taskId) {
  const id = taskId ?? compTaskCtx ?? activeTaskId;
  resetCompStoreScope('replay', id);
  replayCompStore.prevSightings.clear();
  renderCompetitionParticipants();
}
function resetAllCompetitionParticipants() {
  // Replay rebuild: only the replay store resets; live standings stay live.
  replayCompStore.participants.clear(); replayCompStore.evalLast.clear(); replayCompStore.prevSightings.clear();
  renderCompetitionParticipants();
}
function upsertCompetitionParticipant(address, patch) {
  const addr = compAddr(address);
  const prev = participantsFor().get(addr) || { address: addr, status: 'armed', source: 'auto' };
  participantsFor().set(addr, { ...prev, ...patch, address: addr });
}
function evaluateTask(entry, list, nowMs, opts = {}) {
  const task = entry?.task || null;
  if (!task) return false;
  if (String(task.taskType || '') === 'WAYPOINTS') return false; // navigation-only task
  const sss = taskSssTurnpoint(task);
  if (!sss || !Number.isFinite(sss.tp.lat) || !Number.isFinite(sss.tp.lon) || !Number.isFinite(sss.tp.radiusM)) return false;
  const dir = taskStartDirection(task);
  const win = taskStartWindowMs(task);
  const now = Number.isFinite(nowMs) ? nowMs : ctx.serverNow();
  const replayMode = !!opts.replay;
  // A task flown yesterday is outside today's live start window. Keep the
  // server-seeded standings instead of letting live data re-score them with a
  // bogus elapsed time. Replay uses task-relative timestamps and is unaffected.
  if (win && !replayMode && now > win.end) return false;
  const sightingsTaskKey = `${entry.id}|${task.name || ''}|${task.sssEpochMs || ''}|${sss.tp.lat},${sss.tp.lon},${sss.tp.radiusM}`;
  // Goal-area promotion (mirrored in ogn-proxy.php's builder + parity
  // driver): independent airborne ESS/goal entries plus per-TP graze minima
  // let a pilot whose sequential tagging stalled on a rim graze still count
  // goal — only when every untagged TP was within the graze window. See
  // TP_GRAZE_TOLERANCE_M in comp-scoring.js.
  const tpsAllL = task.turnpoints || [];
  const essIdxL = Number.isInteger(task.essIndex) && task.essIndex >= 0 ? task.essIndex
    : (Number.isInteger(task.goalIndex) && task.goalIndex >= 0 ? task.goalIndex : tpsAllL.length - 1);
  const goalIdxL = Number.isInteger(task.goalIndex) && task.goalIndex >= 0 ? task.goalIndex : tpsAllL.length - 1;
  const applyGoalPromotion = (cur, name) => {
    const totalKmL = Number(task.scoringKm) > 0 ? Number(task.scoringKm) : taskTotalDistanceKm(task);
    if (!cur.tpReachedAtMs) cur.tpReachedAtMs = {};
    if (!cur.tpReachedAtMs[essIdxL]) cur.tpReachedAtMs[essIdxL] = cur._lateEssMs;
    if (!cur.tpReachedAtMs[goalIdxL]) cur.tpReachedAtMs[goalIdxL] = cur._lateGoalMs;
    cur.tpIndexReached = goalIdxL;
    cur.essAtMs = cur.essAtMs || cur._lateEssMs;
    cur.finishedAtMs = cur.finishedAtMs || cur.essAtMs;
    cur.status = 'goal';
    cur.madeKm = totalKmL;
    cur.bestMadeKm = Math.max(Number(cur.bestMadeKm) || 0, totalKmL + taskEssGoalSliceKm(task));
    cur.frozenMadeKm = totalKmL;
    const elH = compElapsedHours(cur.startedAtMs, cur.finishedAtMs);
    if (elH) cur.frozenAvgKmh = compPlausibleKmh(cur.frozenMadeKm / elH);
    changed = true;
    if (!replayMode) ctx.showToast(`Goal: ${name}`, 3200);
  };
  const updateLateGraze = (cur, a, prevSample, seenMs, airborneEvidence) => {
    if (!prevSample) return;
    // Only gates that can still matter are evaluated: taskGrazePromotionOk
    // skips indices already reached, so their minima are never read. This
    // loop used to run over every gate from SSS to goal for every sample of
    // every pilot (millions of calls in a rebuild scan).
    const reached = Number.isInteger(cur.tpIndexReached) ? cur.tpIndexReached : sss.index;
    if (reached < goalIdxL) {
      if (!cur._tpGrazeMin) cur._tpGrazeMin = {};
      for (let gi = Math.max(sss.index + 1, reached + 1); gi <= goalIdxL; gi++) {
        const o = taskTpSegmentOutsideM(a, tpsAllL[gi], tpsAllL[gi - 1], task, prevSample);
        if (Number.isFinite(o) && (cur._tpGrazeMin[gi] === undefined || o < cur._tpGrazeMin[gi])) cur._tpGrazeMin[gi] = o;
      }
    }
    if (essIdxL < goalIdxL && airborneEvidence && !(cur._lateEssMs && cur._lateGoalMs)) {
      // Keep the LATEST ESS tag, not the first: on tasks where the ESS centre
      // sits at the launch/landing field, everyone clips ESS early while en
      // route (Porterville Task 6: ESS tagged 81 min before the real final
      // glide, avg 188-225 km/h). The real ESS is the one right before the
      // goal entry, so snapshot the last ESS tag when the goal entry lands.
      if (taskTpLateReached(task, essIdxL, a, prevSample)) cur._lateEssSeenMs = seenMs;
      if (cur._lateEssSeenMs && !cur._lateGoalMs && seenMs >= cur._lateEssSeenMs && taskTpLateReached(task, goalIdxL, a, prevSample)) {
        // Airborne evidence at the goal entry (same rule as the false-freeze
        // rescue): altitude gained over the running minimum + a moving step.
        // Ground wander into a small goal cylinder never promotes.
        const stepM = prevSample ? ctx.haversineKm(prevSample.lat, prevSample.lon, a.lat, a.lon) * 1000 : NaN;
        const stepDt = prevSample ? (seenMs - Number(prevSample.receivedAtMs)) / 1000 : NaN;
        const stepSpd = Number.isFinite(stepM) && Number.isFinite(stepDt) && stepDt > 0 && stepDt <= 120 ? stepM / stepDt : 0;
        const minAltL = Number(cur._minAlt);
        const altGain = Number.isFinite(minAltL) && Number.isFinite(Number(a.altitude)) ? Number(a.altitude) - minAltL : Infinity;
        // Require the untagged TPs to already be within the graze window at
        // this entry. Otherwise a start-field pass on a task with SSS/ESS/GOAL
        // at the same point captures stale ESS/goal times before the course is
        // flown, and a later graze completion promotes with those old times.
        if (altGain > 50 && stepSpd > 1.5 && taskGrazePromotionOk(task, reached, cur._tpGrazeMin)) {
          cur._lateGoalMs = seenMs;
          cur._lateEssMs = cur._lateEssSeenMs;
        }
      }
    }
  };
  const store = compStoreFor(compStoreScope);
  const lastTs = store.evalLast.get(entry.id) || 0;  if (replayMode && lastTs && now < lastTs - 5000) {
    // scrub backward: reset derived state so standings reflect "as it happened"
    participantsFor(entry.id).clear();
    store.prevSightings.delete(sightingsTaskKey);
  }
  store.evalLast.set(entry.id, now);
  const prevSightings = store.prevSightings.get(sightingsTaskKey) || null;
  const sightingsNow = new Map();
  const taskAirRace = compTaskAirRace(task, entry.id);
  let changed = false;
  // Cheap area gate: a fix far outside the task bounds (padded past the SSS
  // radius) cannot touch any gate. Antimeridian-crossing bounds are skipped.
  const taskB = (task.bounds && [task.bounds.south, task.bounds.west, task.bounds.north, task.bounds.east].every(Number.isFinite))
    ? task.bounds : null;
  const areaPadDeg = 0.2 + Math.max(0, Number(sss.tp?.radiusM) || 0) / 111000;
  const areaGate = taskB && taskB.west <= taskB.east ? {
    south: taskB.south - areaPadDeg, north: taskB.north + areaPadDeg,
    west: taskB.west - areaPadDeg, east: taskB.east + areaPadDeg
  } : null;
  for (const a of (list || [])) {
    if (!a || !a.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    // A pilot removed via the 🏁 button must stay out — detection would
    // otherwise re-add them on the very next live tick from an SSS crossing.
    if (compIsRemoved(a.address)) continue;
    // Single-class roster mode: only imported Flymaster pilot_list pilots
    // (and manual flags) are scored — everyone else in the SSS is ignored.
    if (((task.flymaster?.rosterOnly || task.airtribune?.rosterOnly)) && !compPilotIsInListFor(entry.id, a.address)) continue;
    // Same-event A/B: a task naming no Airtribune race scores OGN/FANET
    // only — synthetic air... packets (merged live for every client when
    // the daemon is on) are ignored here. Server builder mirrors this.
    if (!taskAirRace
      && (/^air\d+_\d+x$/i.test(String(a.address || '')) || /^air\d+_\d+x$/i.test(String(a.liveLabel || '')) || /^air\d+_\d+x$/i.test(compAddr(a.address)))) continue;
    const type = ctx.getResolvedType(a);
    if (type === 15 || type === 16) continue;
    // Live packets carry lastSeen in epoch seconds; internal timestamps are ms.
    // Normalise once here so crossing interpolation and lastSeenMs agree.
    const seenMs = compEpochMs(a.lastSeen || a.seen || a.timestamp || a.receivedAtMs) || now;
    if (areaGate && (a.lat < areaGate.south || a.lat > areaGate.north
      || a.lon < areaGate.west || a.lon > areaGate.east)) {
      // Keep the sighting (it is the wasInside baseline for a later crossing)
      // but skip the per-gate scoring for a fix that cannot touch a gate.
      const kFar = compAddr(a.address);
      sightingsNow.set(kFar, { inside: false, tsMs: seenMs, distM: Infinity });
      if (participantsFor().has(kFar)) upsertCompetitionParticipant(a.address, { lastInside: false, lastSeenMs: seenMs });
      continue;
    }
    const sssPrev = (task.turnpoints || [])[sss.index - 1] || null;
    const lineStart = taskTpIsLine(sss.tp);
    const distM = lineStart ? taskTpRemainingM(a, sss.tp, sssPrev, task) : taskPointDistanceM(a, sss.tp, task);
    const inside = lineStart ? taskTpReached(a, sss.tp, sssPrev, task) : distM <= Number(sss.tp.radiusM);
    const prev = participantsFor().get(compAddr(a.address));
    const prevSight = prevSightings?.get(compAddr(a.address)) || null;
    const wasInside = prev ? !!prev.lastInside : (prevSight ? !!prevSight.inside : null);
    const airborne = isAircraftAirborneForComp(a);
    // A landed/goal pilot stays frozen: a later gate crossing must never
    // resurrect them with a new start newer than their landing (that produced
    // 10000+ km/h averages and poisoned the shared snapshot).
    const frozenStart = !!prev && (prev.status === 'goal' || prev.status === 'landed' || !!prev.frozen);
    sightingsNow.set(compAddr(a.address), { inside, tsMs: seenMs, distM });
    const liveName = aircraftNameForComp(a);
    // Never let an address-like live name (numeric Flymaster device-form
    // frame or synthetic address) overwrite a real participant name — that
    // revert looped the roster auto-import into re-importing + toasting on
    // every status poll (Porterville 8106).
    const name = (prev && String(prev.name || '').trim() !== '' && !compAddressLike(prev.name)
      && (String(liveName || '').trim() === '' || compAddressLike(liveName))) ? prev.name : liveName;
    // Carry the latest raw packet + resolved type on the participant record
    // so offline cards/popups (synthetic aircraft) can show them too.
    if (prev && a.aprsPacket) prev.aprsPacket = a.aprsPacket;
    if (prev && type) prev.type = type;
    // Receipt time for display ages on offline cards (lastSeenMs stays event).
    if (prev && Number(a.receiptAtMs) > 0) prev.lastReceiptMs = Number(a.receiptAtMs);

    if (inside && airborne) {
      if (!prev || prev.status === 'outside') {
        upsertCompetitionParticipant(a.address, { name, status: 'armed', armedAtMs: prev?.armedAtMs || now, lastInside: true, lastSeenMs: seenMs, source:'auto', tpIndexReached: sss.index });
        changed = true;
      } else {
        const patch = { name, lastInside: true, lastSeenMs: seenMs };
        if (prev.status !== 'started' && prev.status !== 'goal' && prev.status !== 'landed') { patch.status = 'armed'; patch.armedAtMs = prev.armedAtMs || now; }
        upsertCompetitionParticipant(a.address, patch);
      }
    } else if (prev && prev.status !== 'started' && prev.status !== 'goal' && prev.status !== 'landed') {
      upsertCompetitionParticipant(a.address, { name, lastInside: inside, lastSeenMs: seenMs });
    } else if (prev) {
      upsertCompetitionParticipant(a.address, { name, lastInside: inside, lastSeenMs: seenMs });
    }

    let canStartNow = !frozenStart && (!win || (now >= win.start && now <= win.end));
    // Multiple regatta gates: a crossing counts only inside one gate's window.
    const gatesMs = task.timeGatesMs || [];
    if (canStartNow && gatesMs.length > 1) {
      const afterMs = Math.max(0.5, Number(task.windowHoursAfter) || 6) * 3600000;
      canStartNow = gatesMs.some(ms => now >= ms && now <= ms + afterMs);
    }
    if (task.takeoffOpenMs && now < task.takeoffOpenMs) canStartNow = false;
    if (task.takeoffCloseMs && now > task.takeoffCloseMs) canStartNow = false;
    const gateAfterMs = Math.max(0.5, Number(task.windowHoursAfter) || 6) * 3600000;
    const gateIndexFor = (ms) => gatesMs.findIndex(g => ms >= g && ms <= g + gateAfterMs);
    const fixedGateMs = String(task.startMode || 'regatta') === 'fixed' && gatesMs.length === 1 ? Number(gatesMs[0]) : 0;
    // A fixed single time gate starts everyone at the gate instant once they
    // are seen airborne inside the (often very large) start cylinder — waiting
    // for an exit would credit the start hours later, after the pilot has
    // already left the start area.
    if (!frozenStart && fixedGateMs && !prev?.startedAtMs && now >= fixedGateMs && (inside ? airborne : (Number.isFinite(Number(a.speed)) && Number(a.speed) >= 5))) {
      // Already inside the start area at the gate -> start at the gate
      // instant; otherwise start at the first moving fix after the gate.
      const alreadyInside = prev?.lastInside === true;
      upsertCompetitionParticipant(a.address, {
        name, status: 'started', startedAtMs: alreadyInside ? fixedGateMs : now, lastInside: true, lastSeenMs: seenMs,
        startLat: a.lat, startLon: a.lon, startAltM: Number.isFinite(a.altitude) ? a.altitude : null,
        startSpeedMs: Number.isFinite(a.speed) ? a.speed : null, rule: 'fixed-gate', source: 'auto',
        outsideSinceMs: 0, pendingStartMs: 0,
        tpIndexReached: sss.index, tpReachedAtMs: {}, essAtMs: null, finishedAtMs: null,
        _lateEssMs: null, _lateGoalMs: null, _lateEssSeenMs: null, _tpGrazeMin: {},
      });
      changed = true;
      if (!replayMode) ctx.showToast(`Start: ${name}`, 3200);
    }
    const startEligible = (ms, cur) => {
      const prevStart = Number(cur?.startedAtMs) || 0;
      if (!prevStart) return true;
      // Single/fixed gate: the FIRST valid crossing wins — later in/out jitter
      // must not reset a pilot whose real start was at the gate time.
      if (gatesMs.length <= 1) return false;
      return gateIndexFor(ms) > gateIndexFor(prevStart);
    };
    if (canStartNow && wasInside !== null && airborne) {
      const crossed = (dir === 'EXIT') ? (wasInside === true && inside === false) : (wasInside === false && inside === true);
      const live = participantsFor().get(compAddr(a.address));
      if (crossed && startEligible(now, live)) {
        // interpolate crossing time when we have previous sample — against
        // the packet's event time (seenMs), not wall now: delayed feeds
        // (Airtribune/Flymaster) lag wall by minutes and would shift the
        // interpolated crossing late by up to the whole delay.
        let startAtMs = seenMs;
        const prevTs = Number(prev?.lastSampleMs ?? prevSight?.tsMs);
        const prevDist = Number(prev?.lastDistM ?? prevSight?.distM);
        if (Number.isFinite(prevTs) && prevTs > 0 && prevTs < seenMs && Number.isFinite(prevDist)) {
          const gateR = lineStart ? 0 : (Number(sss.tp.radiusM) || 0);
          const d1 = prevDist - gateR;
          const d2 = distM - gateR;
          const denom = (d1 - d2);
          if (denom !== 0) {
            const f = Math.max(0, Math.min(1, d1 / denom));
            startAtMs = Math.round(prevTs + f * (seenMs - prevTs));
          }
        }
        // Do not accept a single noisy exit: hold outside for a short window,
        // then backdate the start to the actual crossing instant.
        upsertCompetitionParticipant(a.address, {
          name, outsideSinceMs: now, pendingStartMs: startAtMs,
          pendingStartLat: a.lat, pendingStartLon: a.lon,
          pendingStartAltM: Number.isFinite(a.altitude) ? a.altitude : null,
          pendingStartSpeedMs: Number.isFinite(a.speed) ? a.speed : null,
          pendingFixCount: 1, pendingLastSeenMs: seenMs,
        });
      } else if (live?.pendingStartMs && (dir === 'EXIT' ? inside : !inside)) {
        // Back on the origin side before two-fix confirmation — the single
        // crossed-side fix was noise (or a sub-fix graze), not a real start.
        upsertCompetitionParticipant(a.address, { outsideSinceMs: 0, pendingStartMs: 0, pendingFixCount: 0, pendingLastSeenMs: 0 });
      }
    }
    const pending = participantsFor().get(compAddr(a.address));
    // Two-fix confirmation (both directions): a second DISTINCT fix on the
    // crossed side confirms the start (backdated to the crossing instant).
    // Replaces the 60 s sustained hold, which missed genuine brief transits
    // through the start cylinder edge; a single-fix crossing is still noise.
    if (!frozenStart && pending?.pendingStartMs && (dir === 'EXIT' ? !inside : inside) && airborne) {
      if (seenMs !== pending.pendingLastSeenMs) {
        pending.pendingFixCount = (Number(pending.pendingFixCount) || 1) + 1;
        pending.pendingLastSeenMs = seenMs;
      }
      if (pending.pendingFixCount >= 2 && startEligible(pending.pendingStartMs, pending)) {
      upsertCompetitionParticipant(a.address, {
        name, status: 'started', startedAtMs: pending.pendingStartMs, lastInside: inside, lastSeenMs: seenMs,
        startLat: pending.pendingStartLat, startLon: pending.pendingStartLon,
        startAltM: pending.pendingStartAltM, startSpeedMs: pending.pendingStartSpeedMs,
        rule: dir, source: 'auto', outsideSinceMs: 0, pendingStartMs: 0, pendingFixCount: 0, pendingLastSeenMs: 0,
        tpIndexReached: sss.index, tpReachedAtMs: {}, essAtMs: null, finishedAtMs: null,
        _lateEssMs: null, _lateGoalMs: null, _lateEssSeenMs: null, _tpGrazeMin: {},
      });
      changed = true;
      if (!replayMode) ctx.showToast(`Start: ${name}`, 3200);
      }
    }

    const cur = participantsFor().get(compAddr(a.address));
    if (cur) {
      // Capture the previous sample before overwriting it — the gap allowance
      // needs the real previous position/timestamp.
      const prevSample = Number.isFinite(cur.lastLat) && Number.isFinite(cur.lastLon)
        ? { lat: cur.lastLat, lon: cur.lastLon, receivedAtMs: Number(cur.lastSampleMs) }
        : null;
      // A low speed + low AGL alone is not proof of landing: a device can
      // briefly report 0 km/h / 0 m AGL while still airborne. Require the
      // position to have barely moved between fixes too (≤30 m and ≤1.5 m/s
      // over ≤15 s), matching the server's stationary rule.
      let stoppedForLanding = Number.isFinite(a.speed) && a.speed <= 0.5;
      if (stoppedForLanding) {
        const movedM = prevSample ? ctx.haversineKm(prevSample.lat, prevSample.lon, a.lat, a.lon) * 1000 : NaN;
        const dtSec = prevSample ? (seenMs - prevSample.receivedAtMs) / 1000 : NaN;
        stoppedForLanding = Number.isFinite(movedM) && Number.isFinite(dtSec) &&
          dtSec > 0 && dtSec <= 120 && movedM <= 30 && movedM / dtSec <= 1.5;
      }
      cur.lastInside = inside; cur.lastSeenMs = seenMs; cur.name = name;
      if (a.aprsPacket) cur.aprsPacket = a.aprsPacket;
      if (type) cur.type = type;
      // Frozen pilots keep their last known position and score; live packets
      // only refresh the age indicator, never the card/marker position.
      const frozenPilot = cur.status === 'landed' || cur.status === 'goal' || cur.frozen;
      // Derived climb fallback for cards/HUD parity: many OGN/FANET packets
      // carry no fpm vario, so estimate climb from successive altitude fixes
      // (event-time dt, EMA τ≈10 s like the HUD average). Packet climb still
      // wins on the card; this only fills the gap. Distinct fixes only
      // (seenMs must advance), frozen pilots excluded.
      if (!frozenPilot) {
        const altNow = Number(a.altitude);
        const prevAlt = Number(cur.lastAltM);
        const prevMs = Number(cur.lastSampleMs);
        if (Number.isFinite(altNow) && Number.isFinite(prevAlt) && Number.isFinite(prevMs) && prevMs > 0 && seenMs > prevMs) {
          const dtSec = (seenMs - prevMs) / 1000;
          if (dtSec >= 2 && dtSec <= 120) {
            const rawClimb = (altNow - prevAlt) / dtSec;
            if (Number.isFinite(rawClimb) && Math.abs(rawClimb) <= 15) {
              const prevDerived = Number(cur.derivedClimbMps);
              cur.derivedClimbMps = Number.isFinite(prevDerived)
                ? prevDerived + (rawClimb - prevDerived) * (dtSec / (dtSec + 10))
                : rawClimb;
            }
          }
        }
      }
      if (!frozenPilot) {
        cur.lastSampleMs = seenMs; cur.lastDistM = distM; cur.lastLat = a.lat; cur.lastLon = a.lon;
        if (Number.isFinite(Number(a.altitude))) {
          cur.lastAltM = Number(a.altitude);
          // Running altitude minimum (mirrors the builder's $minAlt): the
          // goal-area promotion's airborne gate needs the altitude gained
          // over the lowest point seen so far.
          const prevMin = Number(cur._minAlt);
          cur._minAlt = Number.isFinite(prevMin) ? Math.min(prevMin, cur.lastAltM) : cur.lastAltM;
        }
      }
      // A grounded pilot stays frozen: no further progress, no clock, no
      // unfreeze on a later moving packet (user decision). Landing before
      // entering the goal cylinder therefore ends the task — a later ground
      // entry does not count as goal. Sole exception: a false freeze must
      // not block a genuine airborne goal entry after ESS (AGL evidence).
      // Landed pilots stay frozen at their last moving fix. Rows seeded from
      // server results are a baseline only — live detection keeps re-scoring
      // them so the leaderboard order continues to move between syncs.
      if ((cur.status === 'landed' || cur.status === 'goal' || cur.frozen) && Number.isFinite(cur.frozenMadeKm)) {
        if (cur.status === 'landed' && Number.isInteger(task.essIndex) && Number(cur.tpIndexReached) === task.essIndex
            && Number.isFinite(a.agl) && a.agl >= 40) {
          const progL = computeTaskProgress(task, a, cur, prevSample);
          if (progL && progL.finished) {
            cur.tpIndexReached = progL.tpIndexReached;
            if (!cur.tpReachedAtMs) cur.tpReachedAtMs = {};
            if (!cur.tpReachedAtMs[progL.goalIdx]) cur.tpReachedAtMs[progL.goalIdx] = seenMs;
            cur.status = 'goal';
            cur.finishedAtMs = cur.finishedAtMs || cur.essAtMs || cur.tpReachedAtMs[progL.essIdx] || seenMs;
            cur.madeKm = progL.totalKm;
            cur.bestMadeKm = Math.max(Number(cur.bestMadeKm) || 0, progL.goalMadeKm);
            cur.frozenMadeKm = progL.totalKm;
            const elH = compElapsedHours(cur.startedAtMs, cur.finishedAtMs);
            if (elH) cur.frozenAvgKmh = compPlausibleKmh(cur.frozenMadeKm / elH);
            changed = true;
            if (!replayMode) ctx.showToast(`Goal: ${name}`, 3200);
          }
        }
        // No post-freeze goal-area promotion: ESS/goal entries first seen
        // after the landed freeze are retrieval movement (driving/walking
        // to goal), never promotion credit. Promotion entries count only
        // from the unfrozen branch (recorded while still racing). The
        // ESS-gated false-freeze rescue above remains the sole post-freeze
        // goal path.
        cur.madeKm = cur.frozenMadeKm;
        cur.bestMadeKm = Math.max(Number(cur.bestMadeKm) || 0, cur.madeKm);
        cur.avgKmh = compPlausibleKmh(cur.frozenAvgKmh);
        if (cur.avgKmh == null) {
          const elapsedHr = compElapsedHours(cur.startedAtMs,
            cur.finishedAtMs || cur.landedAtMs || a.receivedAtMs || now);
          cur.avgKmh = elapsedHr ? compPlausibleKmh(cur.frozenMadeKm / elapsedHr) : null;
        }
      } else if (cur.status === 'started' || cur.status === 'goal') {
        // A grounded pilot's stationary fixes would otherwise tag ESS/goal
        // (often co-located with the landing field) and inflate the distance
        // high-water long after the flight ended. Freeze before re-scoring.
        const stoppedNow = stoppedForLanding;
        const onGroundNow = Number.isFinite(a.agl) && a.agl <= 10;
        if (!stoppedNow) cur.lastMoveAtMs = now;
        const stillForNow = now - (cur.lastMoveAtMs || cur.startedAtMs || now);
        if (cur.status !== 'goal' && stoppedNow && onGroundNow && stillForNow >= 60 * 1000) {
          cur.status = 'landed';
          cur.landedAtMs = compEpochMs(cur.lastMoveAtMs) || now;
          cur.frozenMadeKm = Number.isFinite(cur.madeKm) ? cur.madeKm : 0;
          cur.bestMadeKm = Math.max(Number(cur.bestMadeKm) || 0, cur.frozenMadeKm);
          changed = true;
        } else {
        const prevReached = Number(cur.tpIndexReached) || 0;
        const prog = computeTaskProgress(task, a, cur, prevSample);
        if (prog) {
          // record newly reached TP times (interpolated when possible)
          if (!cur.tpReachedAtMs) cur.tpReachedAtMs = {};
          if (prog.tpIndexReached > prevReached) {
            for (let ti = prevReached + 1; ti <= prog.tpIndexReached; ti++) {
              const tp = (task.turnpoints || [])[ti];
              if (!tp) continue;
              let hitMs = seenMs;
              // prevSample is the fix before this one (captured before the
              // last-sample state was overwritten): interpolate the actual
              // crossing instant instead of stamping the sample time.
              const prevTs = Number(prevSample?.receivedAtMs);
              if (Number.isFinite(prevTs) && prevTs < seenMs && Number.isFinite(prevSample?.lat) && Number.isFinite(prevSample?.lon)) {
                const prevDist = ctx.haversineKm(prevSample.lat, prevSample.lon, tp.lat, tp.lon) * 1000;
                const curDist = taskPointDistanceM(a, tp, task);
                const r = Math.max(1, Number(tp.radiusM) || 400);
                const d1 = prevDist - r;
                const d2 = curDist - r;
                const denom = d1 - d2;
                if (denom !== 0) hitMs = Math.round(prevTs + Math.max(0, Math.min(1, d1 / denom)) * (seenMs - prevTs));
              }
              if (!cur.tpReachedAtMs[ti]) cur.tpReachedAtMs[ti] = hitMs;
            }
          }
          cur.tpIndexReached = prog.tpIndexReached;
          cur.madeKm = prog.madeKm;
          // High-water mark: the furthest distance covered toward goal on any
          // fix, kept even if the pilot later turns away from the course.
          // Goal-makers include the ESS→goal slice in km (time stops at ESS).
          cur.bestMadeKm = Math.max(Number(cur.bestMadeKm) || 0, prog.finished ? prog.goalMadeKm : prog.madeKm);
          cur.remainingKm = prog.remainingKm;
          cur.totalKm = prog.totalKm;
          cur.nextIdx = prog.nextIdx;
          cur.goalIdx = prog.goalIdx;
          cur.essIdx = prog.essIdx;
          if (prog.essReached && !cur.essAtMs) cur.essAtMs = cur.tpReachedAtMs?.[prog.essIdx] || now;
          // goal.finishAltitude is metres AGL; only enforce it when the live
          // fix actually carries AGL (tracks/older packets may not).
          const altOk = !task.finishAltitudeM || !Number.isFinite(a.agl) || a.agl >= task.finishAltitudeM;
          if (prog.finished && altOk && cur.status !== 'goal') {
            cur.status = 'goal';
            // Clock stops at ESS; goal shares the centre with a smaller
            // radius, so the later goal crossing is not scored time.
            cur.finishedAtMs = cur.finishedAtMs || cur.tpReachedAtMs?.[prog.essIdx] || cur.essAtMs || now;
            changed = true;
            if (!replayMode) ctx.showToast(`Goal: ${name}`, 3200);
          }
          // Goal-area promotion tracking (pre-freeze path: pilot still
          // racing in this branch, so independent ESS/goal entries count
          // on engine state alone; graze minima accumulate per TP).
          updateLateGraze(cur, a, prevSample, seenMs, true);
          if (cur._lateEssMs && cur._lateGoalMs && Number(cur.tpIndexReached) < goalIdxL
              && taskGrazePromotionOk(task, Number(cur.tpIndexReached) || 0, cur._tpGrazeMin)) {
            applyGoalPromotion(cur, name);
          }
          // Landing: speed ~0 (km/h) and AGL ~0 with a small tolerance,
          // sustained for a short confirmation window. The clock is frozen at
          // the last moving fix, not at the confirmation time.
          if (!prog.finished && cur.status !== 'goal') {
            const stopped = stoppedForLanding;
            const onGround = Number.isFinite(a.agl) && a.agl <= 10;
            if (!stopped) cur.lastMoveAtMs = now;
            const stillFor = now - (cur.lastMoveAtMs || cur.startedAtMs || now);
            if (stopped && onGround && stillFor >= 60 * 1000) {
              cur.status = 'landed';
              cur.landedAtMs = compEpochMs(cur.lastMoveAtMs) || now;
              cur.frozenMadeKm = Number.isFinite(cur.madeKm) ? cur.madeKm : (prog.madeKm || 0);
              changed = true;
            }
          }
          // Stop the clock at the pilot's last observation, not at "now": a
          // still-flying pilot from an earlier task must keep the average they
          // actually achieved rather than dividing by hours of silence.
          const elapsedHr = compElapsedHours(cur.startedAtMs,
            cur.finishedAtMs || cur.landedAtMs || a.receivedAtMs || now);
          cur.avgKmh = elapsedHr ? compPlausibleKmh(cur.madeKm / elapsedHr) : null;
        }
        }
      }
    } else if (inside) {
      upsertCompetitionParticipant(a.address, { name, status:'armed', armedAtMs: now, lastInside: inside, lastSeenMs: seenMs, source:'auto', tpIndexReached: sss.index });
      changed = true;
    }
  }

  // One sightings map per task: a task/SSS edit creates a new key, and the old
  // one would keep a full address map alive for the whole session.
  for (const k of store.prevSightings.keys()) {
    if (k !== sightingsTaskKey && k.startsWith(`${entry.id}|`)) store.prevSightings.delete(k);
  }
  store.prevSightings.set(sightingsTaskKey, sightingsNow);

  // Competition members stay in the standings regardless of how long ago they
  // were seen — the Active-window preference must not expire their cards.
  // Removal is handled by applyCompetitionOverrides(), not by an age cutoff.
  for (const [addr, p] of participantsFor(entry.id).entries()) {
    const rosterOnly = !!(task?.flymaster?.rosterOnly || task?.airtribune?.rosterOnly);
    if (rosterOnly) {
      if (compRosterBlocks(task, entry.id, addr)) { participantsFor(entry.id).delete(addr); changed = true; }
      continue;
    }
    if (p.status === 'started' || p.status === 'goal' || p.status === 'landed') continue;
    if (!compPilotIsInListFor(entry.id, addr)) { participantsFor(entry.id).delete(addr); changed = true; }
  }
  applyCompetitionOverrides();
  return changed;
}
function evaluateCompetitionStarts(list, nowMs, opts = {}) {
  const scope = opts.replay ? 'replay' : 'live';
  return withCompStoreScope(scope, () => {
    const entries = visibleTaskEntries().filter(e => e?.task);
    if (!entries.length) {
      if (participantsFor().size) { participantsFor().clear(); renderCompetitionParticipants(); }
      return;
    }
    let changed = false;
    for (const entry of entries) {
      const prevCtx = compTaskCtx;
      compTaskCtx = entry.id;
      try { if (evaluateTask(entry, list, nowMs, opts)) changed = true; } finally { compTaskCtx = prevCtx; }
    }
    compTaskCtx = null;
    // Render gate must not key on the primary alone: with an empty (pre-start)
    // primary and a populated secondary, participantsFor() falls back to the
    // primary and would skip the render, leaving the secondary group stale.
    if (compRebuildScanDepth > 0) {
      // Rebuild scan in progress: standings render once when the scan lands.
      // Rendering per sample re-renders the whole sidebar/Top-10 thousands of
      // times (measured 71s for an 80-pilot scrub-back) and blocks marker paint.
    } else if (changed || entries.some(e => participantsFor(e.id).size)) renderCompetitionParticipants();
    else { const c = $('compParticipantsCount'); if (c) c.textContent = ''; const el = $('compParticipantsList'); if (el) { compHtmlSig.delete(el); el.innerHTML = '<span class="airspace-empty">No participants detected yet.</span>'; } }
    // Replay scoring must never publish a shared live snapshot.
    if (compRebuildScanDepth === 0 && compStoreScope === 'live') scheduleCompetitionSnapshotPush(changed);
  });
}

function replayIgcTracksForComp() {
  const out = [];
  if (!G.igcTracks || typeof G.igcTracks.values !== 'function') return out;
  for (const t of G.igcTracks.values()) {
    if (!t || !t.visible || !Array.isArray(t.points) || !t.points.length) continue;
    out.push(t);
  }
  return out;
}
function evaluateIgcTrackAgainstTask(task, track, untilMs) {
  // coarse forward scan for "rewatch as it happened" (IGC basic)
  const pts = track.points || [];
  if (pts.length < 2) return;
  const addr = track.id;
  const name = track.label || track.name || addr;
  // step through points in order; sample every N points but always include last <= untilMs
  const step = Math.max(1, Math.floor(pts.length / 1500));
  let last = null;
  for (let i = 0; i < pts.length; i += step) {
    const p = pts[i]; if (!p) continue;
    const tms = Number(p.ts) * 1000;
    if (!Number.isFinite(tms) || tms > untilMs) break;
    last = p;
    evaluateCompetitionStarts([{ address: addr, displayName: name, lat: p.lat, lon: p.lon, altitude: p.alt, speed: p.speed, course: p.course, lastSeen: tms, receivedAtMs: tms, type: track.aircraftType || 1 }], tms, { replay: true, silent: true });
  }
  // ensure exact final position at untilMs
  const pos = (typeof G.interpolateTrackPointsAt === 'function') ? G.interpolateTrackPointsAt(pts, untilMs) : last;
  if (pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
    evaluateCompetitionStarts([{ address: addr, displayName: name, lat: pos.lat, lon: pos.lon, altitude: pos.alt, speed: pos.speed, course: pos.course, lastSeen: untilMs, receivedAtMs: untilMs, type: track.aircraftType || 1 }], untilMs, { replay: true, silent: true });
  }
}

// Backward-scrub rebuild for server replay: after the participants reset,
// every roster/previously-participating pilot (not just the focused one) is
// rescored by forward-scanning their merged track (OGN + Flymaster +
// Airtribune via ?tracks_bin=1) from the task window start to the playhead,
// so Top-10/sidebar standings after a mid-race scrub-back match the moment.
// The fetch is async: scoring defers (markers keep moving) until it lands;
// a newer backward scrub aborts and supersedes it. Fetched tracks are cached
// per window+candidate set, so repeated scrub steps rescan synchronously
// (via a 0ms defer that coalesces rapid steps).
let compRebuildSeq = 0;
let compRebuildAbort = null;
let compRebuildPendingTsMs = 0;
const COMP_REBUILD_MAX_PILOTS = 240;
const COMP_REBUILD_MAX_SAMPLES = 150;
let compRebuildScanDepth = 0;
function withCompRebuildRenderSuppressed(fn) {
  compRebuildScanDepth++;
  try { return fn(); } finally { compRebuildScanDepth--; }
}

// evaluateTask clears all participants when a replay sample arrives earlier
// than the last evaluated timestamp (backward scrub). A multi-pilot rebuild
// scans pilots sequentially, each restarting at the window start — without
// clearing the eval clock between pilots, each pilot's first sample would
// wipe the pilots scanned before it. Call before every pilot scan.
function compRebuildResetEvalClock() { replayCompStore.evalLast.clear(); }

function compRebuildCandidates(skipKey) {
  const byKey = new Map(); // canonical compAddr -> {fetchId,label,type}
  const prevByKey = new Map();
  for (const m of [...replayCompStore.participants.values(), ...liveCompStore.participants.values()]) {
    for (const [addr, p] of m.entries()) {
      const k = compAddr(addr);
      if (k && !prevByKey.has(k)) prevByKey.set(k, p);
    }
  }
  const add = (rawId, label, type) => {
    const fetchId = String(rawId || '').trim().toLowerCase();
    if (!fetchId || !/^[a-z0-9_-]{1,20}$/.test(fetchId)) return;
    const key = compAddr(fetchId);
    if (!key || key === skipKey || byKey.has(key)) return;
    const prev = prevByKey.get(key);
    const cleanLabel = [label, prev?.name].find(x => x && !compAddressLike(x)) || label || prev?.name || fetchId;
    byKey.set(key, { fetchId, label: cleanLabel, type: Number(type) || Number(prev?.type) || 1 });
  };
  const addPrev = (id) => { const p = prevByKey.get(compAddr(id)); add(id, p?.name, p?.type); };
  // Roster/flagged/previous participants only (the pilots standings can
  // show): every pilot who started before the scrub moment is a previous
  // participant, so slice-only extras add fetch/scan cost for no standings.
  // One fetch id per canonical address: alias duplicates would double-scan.
  const roster = compReplayRosterIds?.();
  if (roster) for (const id of roster) addPrev(id);
  for (const entry of visibleTaskEntries()) for (const id of (overridesFor(entry.id).add || [])) addPrev(id);
  const activeEntry = getActiveTaskEntry();
  if (activeEntry) for (const id of (overridesFor(activeEntry.id).add || [])) addPrev(id);
  for (const k of prevByKey.keys()) add(k, prevByKey.get(k)?.name, prevByKey.get(k)?.type);
  if (G.replayFollowAddress) add(G.replayFollowAddress, G.replayFocusLabel?.(), 0);
  return [...byKey.values()].slice(0, COMP_REBUILD_MAX_PILOTS);
}

function compRebuildWindow(tsMs) {
  let anchorMs = tsMs;
  let hasAnchor = false;
  for (const entry of visibleTaskEntries()) {
    const a = taskStartWindowMs(entry.task)?.start || Number(entry.task?.sssEpochMs) || 0;
    if (a > 0) { anchorMs = Math.min(anchorMs, a); hasAnchor = true; }
  }
  if (Number(G.replayCompWindow?.startMs) > 0) { anchorMs = Math.min(anchorMs, G.replayCompWindow.startMs); hasAnchor = true; }
  return { fromSec: Math.max(0, Math.floor(anchorMs / 1000) - 1800), toSec: Math.ceil(tsMs / 1000) + 60, anchorMs, hasAnchor };
}

async function scanCompRebuildTracks(candidates, byId, untilMs, alive) {
  for (const c of candidates) {
    if (alive && !alive()) return false;
    const raw = byId.get(c.fetchId) || [];
    if (raw.length < 2) continue;
    let pts = raw;
    if (raw.length > COMP_REBUILD_MAX_SAMPLES) {
      const stride = Math.ceil(raw.length / COMP_REBUILD_MAX_SAMPLES);
      pts = raw.filter((_, i) => i % stride === 0);
    }
    const points = pts.map(pt => ({ lat: pt[0], lon: pt[1], alt: pt[2], ts: pt[3] }));
    // Suppression is per pilot (render changes are skipped, not the whole
    // scan): the yield between pilots lets the UI paint again.
    withCompRebuildRenderSuppressed(() => {
      compRebuildResetEvalClock();
      evaluateIgcTrackAgainstTask(activeTask(), { id: c.fetchId, label: c.label, aircraftType: c.type || 1, points }, untilMs);
    });
    await new Promise(r => setTimeout(r, 0));
  }
  return true;
}

// The shared store deduplicates against the replay field's own track fetches
// and only downloads uncovered time gaps. `signal` is kept for call-site
// compatibility; shared in-flight jobs are not aborted by one superseding
// caller (another path may still need them) — callers check their own seq.
async function fetchCompRebuildTracks(candidates, fromSec, toSec, signal, timeoutMs) {
  return trackStoreGet(candidates.map(c => c.fetchId), fromSec, toSec, { timeoutMs });
}

// Per-minute (30s bucket) snapshot store for roster-replay Top-10: built
// once in the background at replay start by forward-scanning the candidates'
// merged tracks through the same evaluateTask engine, recording per-bucket
// madeKm/tpIndex/status plus scalar start/ESS/finish times. Top-10 then
// becomes a lookup by playhead bucket — independent of slice-fetch timing,
// so 20x-50x playback cannot skip minutes or lag Top-10. Live slice scoring
// continues until the store is ready (and if the build fails). The scan runs
// against swapped-out comp state (capture/restore around each yielded pilot)
// so live playback scoring is never polluted by the background scan.
let compSnapSeq = 0;
let compSnapAbort = null;
let compSnapBuilding = false;
let compSnapFailedKey = '';
let compSnapFailedAtMs = 0;
let compSnapStore = null;
// Server-generated snapshot (ogn-proxy competition_snapshot): tried once per
// entry+results_hash; any failure falls back to the client-side build below.
const compSnapServerTried = new Set();
let compSnapServerInFlight = false;
let compSnapServerSeq = 0;
const COMP_SNAP_BUCKET_MS = 30000;
// Yield to the event loop once per batch of pilots, not per pilot: the
// capture/restore around each yield clones every participant record, so a
// per-pilot yield made an 80-pilot build O(N²) in object copies. Batch of 3
// pilots ≈ 4500 sample evaluations (~0.5 s) at full server density.
const COMP_SNAP_YIELD_BATCH = 3;

function compStateCapture() {
  const store = replayCompStore;
  return {
    byTask: new Map([...store.participants].map(([k, m]) => [k, new Map([...m].map(([a, p]) => [a, { ...p }]))])),
    evalLast: new Map(store.evalLast),
    sightings: new Map([...store.prevSightings].map(([k, m]) => [k, new Map(m)])),
  };
}
function compStateRestore(state) {
  const store = replayCompStore;
  store.participants.clear();
  for (const [k, m] of state.byTask) store.participants.set(k, new Map([...m].map(([a, p]) => [a, { ...p }])));
  store.evalLast.clear();
  for (const [k, v] of state.evalLast) store.evalLast.set(k, v);
  store.prevSightings.clear();
  for (const [k, m] of state.sightings) store.prevSightings.set(k, new Map(m));
}
function compSnapStatusCode(status) {
  return status === 'goal' ? 2 : status === 'landed' ? 3 : status === 'started' ? 1 : 0;
}

function scanPilotSnapshots(entry, c, raw, toMs, flaggedSet, store) {
  const key = compAddr(c.fetchId);
  if (!key) return;
  // Represent every candidate in the store up front, even with no usable
  // fixes (roster pilots who never flew, phantom serials): the snapshot
  // completeness gate requires every flagged candidate to be present, and
  // an absent entry would block snapshot Top-10 for the whole task forever
  // (Porterville Task 2: three flagged pilots with zero track points).
  // Empty entries read as armed/0 km in compSnapshotMembersAt.
  let sp = {
    address: key, name: c.label, type: c.type || 1, flagged: flaggedSet.has(key),
    made: new Float32Array(store.buckets), tp: new Uint8Array(store.buckets), status: new Uint8Array(store.buckets),
    lastFilled: -1, prevMade: 0, prevTp: 0, prevStatus: 0,
    startedAtMs: null, essAtMs: null, finishedAtMs: null, landedAtMs: null, bestMadeKm: 0,
  };
  store.pilots.set(key, sp);
  if (!Array.isArray(raw) || raw.length < 2) return;
  // Use every fetched point up to the server's own thinning density
  // (non-full tracks_bin returns <=1500/pilot, ~12 s spacing on a 6 h
  // flight). The former second decimation to ~200-600 samples (~60 s
  // spacing) broke sequential TP tagging — segment chords at that spacing
  // miss cylinders and stall goal pilots mid-course (measured on
  // Porterville Task 2: Charly Pons stalled at 8.3 km decimated vs GOAL
  // 75.8 km at full server density).
  const target = 1500;
  let pts = raw;
  if (raw.length > target) {
    const stride = Math.ceil(raw.length / target);
    pts = raw.filter((_, i) => i % stride === 0);
  }
  compRebuildResetEvalClock();
  withCompRebuildRenderSuppressed(() => {
    let prevPt = null;
    for (const pt of pts) {
      const tms = pt[3] * 1000;
      if (tms > toMs) break;
      // Carry speed (km/h, derived from the step) and receivedAtMs like live
      // packets: without them the fixed-gate outside-start path never fires
      // and taskTpAllowanceM sees NaN dt (75 m base tolerance only, never
      // the sparse-gap allowance).
      const sample = { address: c.fetchId, displayName: c.label, lat: pt[0], lon: pt[1], altitude: pt[2], lastSeen: tms, receivedAtMs: tms, type: c.type || 1 };
      if (prevPt) {
        const dtSec = pt[3] - prevPt[3];
        if (dtSec > 0) sample.speed = ctx.haversineKm(prevPt[0], prevPt[1], pt[0], pt[1]) * 1000 / dtSec * 3.6;
      }
      prevPt = pt;
      evaluateCompetitionStarts([sample], tms, { replay: true, silent: true });
      const part = participantsFor(entry.id, 'replay').get(key);
      if (!part) continue;
      const bi = Math.min(store.buckets - 1, Math.max(0, Math.floor(tms / COMP_SNAP_BUCKET_MS) - store.startBucket));
      for (let m = sp.lastFilled + 1; m < bi; m++) { sp.made[m] = sp.prevMade; sp.tp[m] = sp.prevTp; sp.status[m] = sp.prevStatus; }
      let madeVal = Number(part.madeKm) || 0;
      if (!(madeVal > 0)) {
        // Pre-confirmation samples (crossed but awaiting the second distinct
        // fix) carry no madeKm yet, though the start is backdated to the
        // crossing — record position-based progress so just-started pilots
        // don't read 0.0 for the first buckets after their start.
        try {
          const prog = computeTaskProgress(entry.task, { lat: pt[0], lon: pt[1], altitude: pt[2], receivedAtMs: tms }, part, null);
          if (prog && Number.isFinite(prog.madeKm)) madeVal = prog.madeKm;
        } catch (_) {}
      }
      sp.made[bi] = madeVal;
      sp.tp[bi] = Number(part.tpIndexReached) || 0;
      sp.status[bi] = compSnapStatusCode(part.status);
      sp.prevMade = sp.made[bi]; sp.prevTp = sp.tp[bi]; sp.prevStatus = sp.status[bi];
      sp.lastFilled = bi;
      if (part.name && !compAddressLike(part.name)) sp.name = part.name;
    }
  });
  if (sp) {
    const part = participantsFor(entry.id, 'replay').get(key);
    if (part) {
      sp.startedAtMs = part.startedAtMs || null;
      sp.essAtMs = part.essAtMs || null;
      sp.finishedAtMs = part.finishedAtMs || null;
      sp.landedAtMs = part.landedAtMs || null;
      sp.bestMadeKm = Number(part.bestMadeKm) || 0;
      if (part.type) sp.type = part.type;
    }
  }
}

const compSnapQueued = new Set();
const compSnapExtraFailed = new Map(); // canonical addr -> fail ts (retry after 60s)

function compSnapFlaggedSet(entry) {
  const set = new Set();
  const roster = compReplayRosterIds?.();
  if (roster) for (const id of roster) set.add(id);
  for (const id of (overridesFor(entry.id).add || [])) { const k = compAddr(id); if (k) set.add(k); }
  return set;
}

function compSnapshotCandidates(entry) {
  const byKey = new Map();
  const sliceByKey = new Map();
  for (const p of (G.replayAllPoints || G.replayPoints || [])) {
    const fetchId = String(p.id || '').trim().toLowerCase();
    if (!fetchId || !/^[a-z0-9_-]{1,20}$/.test(fetchId)) continue;
    const t = Number(p.type ?? p.aircraftType) || 0;
    if (t === 15 || t === 16) continue;
    const k = compAddr(fetchId);
    if (k && !sliceByKey.has(k)) sliceByKey.set(k, { fetchId, label: p.label, type: t });
  }
  const add = (rawId) => {
    const fetchId = String(rawId || '').trim().toLowerCase();
    if (!fetchId || !/^[a-z0-9_-]{1,20}$/.test(fetchId)) return;
    const key = compAddr(fetchId);
    if (!key || byKey.has(key)) return;
    const slice = sliceByKey.get(key);
    const part = participantsFor(entry.id, 'replay').get(key) || participantsFor(entry.id, 'live').get(key);
    const label = [slice?.label, part?.name].find(x => x && !compAddressLike(x)) || slice?.label || part?.name || fetchId;
    byKey.set(key, { fetchId: slice?.fetchId || fetchId, label, type: slice?.type || Number(part?.type) || 1 });
  };
  const roster = compReplayRosterIds?.();
  if (roster) for (const id of roster) add(id);
  for (const id of (overridesFor(entry.id).add || [])) add(id);
  for (const store of [replayCompStore, liveCompStore]) {
    for (const [addr, p] of (store.participants.get(entry.id) || new Map()).entries()) {
      if (p.startedAtMs || p.status === 'goal' || p.status === 'landed') add(addr);
    }
  }
  if (G.replayFollowAddress) add(G.replayFollowAddress);
  for (const [k, s] of sliceByKey) {
    if (byKey.size >= COMP_REBUILD_MAX_PILOTS) break;
    if (!byKey.has(k)) byKey.set(k, { fetchId: s.fetchId, label: s.label || k, type: s.type || 1 });
  }
  return [...byKey.values()].slice(0, COMP_REBUILD_MAX_PILOTS);
}

async function buildCompSnapshots(entry, candidates, flaggedSet, fromSec, toSec, anchorMs, key, existingStore = null) {
  const seq = ++compSnapSeq;
  compSnapBuilding = true;
  compSnapAbort?.abort();
  const ac = new AbortController();
  compSnapAbort = ac;
  // Full-window snapshot fetch: a cold 40-pilot batch measured 29s on prod
  // (> the 25s fullTrack budget), so allow 60s here; rebuild fetches
  // (shorter windows) keep the default budget. The shared store reuses any
  // fixes already fetched by the replay field path.
  const byId = await fetchCompRebuildTracks(candidates, fromSec, toSec, ac.signal, 60000);
  if (seq !== compSnapSeq) return;
  const startBucket = Math.floor(anchorMs / COMP_SNAP_BUCKET_MS);
  const endMs = taskEndMs(entry.task);
  const buckets = Math.floor(endMs / COMP_SNAP_BUCKET_MS) - startBucket + 1;
  if (!(buckets > 0) || buckets > 3000) throw new Error('snapshot window out of range');
  if (existingStore && (existingStore.startBucket !== startBucket || existingStore.buckets !== buckets)) throw new Error('snapshot window mismatch');
  const store = existingStore || { key, entryId: entry.id, startBucket, buckets, pilots: new Map(), ready: false };
  let liveState = compStateCapture();
  let scanState = { byTask: new Map(), evalLast: new Map(), sightings: new Map() };
  let inScan = false;
  try {
    for (let i = 0; i < candidates.length; i += COMP_SNAP_YIELD_BATCH) {
      if (seq !== compSnapSeq || ac.signal.aborted) throw new Error('superseded');
      compStateRestore(scanState);
      inScan = true;
      const batchEnd = Math.min(i + COMP_SNAP_YIELD_BATCH, candidates.length);
      for (let j = i; j < batchEnd; j++) {
        if (seq !== compSnapSeq || ac.signal.aborted) throw new Error('superseded');
        scanPilotSnapshots(entry, candidates[j], byId.get(candidates[j].fetchId) || [], toSec * 1000, flaggedSet, store);
      }
      scanState = compStateCapture();
      compStateRestore(liveState);
      inScan = false;
      await new Promise(r => setTimeout(r, 0));
      liveState = compStateCapture();
      if (seq !== compSnapSeq) return;
    }
  } finally {
    if (inScan) compStateRestore(liveState);
    if (seq === compSnapSeq) compSnapBuilding = false;
    if (compSnapAbort === ac) compSnapAbort = null;
  }
  if (seq !== compSnapSeq) return;
  store.ready = true;
  if (!existingStore) compSnapStore = store;
  compForceTop10Refresh();
}

// Decode a server snapshot blob (uint32 header len + JSON header +
// per-pilot Float32 made / Uint8 tp / Uint8 status planes) into the same
// store shape buildCompSnapshots produces, so compSnapshotMembersAt and the
// incremental-add path work unchanged on adopted stores.
function decodeCompSnapshot(buf) {
  try {
    if (!buf || buf.byteLength < 4) return null;
    const dv = new DataView(buf);
    const hlen = dv.getUint32(0, true);
    if (!(hlen > 0) || 4 + hlen > buf.byteLength) return null;
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hlen)));
    const buckets = Number(header?.buckets) || 0;
    const pilotsHead = Array.isArray(header?.pilots) ? header.pilots : null;
    if (header?.v !== 1 || !(buckets > 0) || buckets > 3000 || !pilotsHead) return null;
    const P = pilotsHead.length;
    const base = 4 + hlen;
    const tpBase = base + P * buckets * 4;
    const stBase = tpBase + P * buckets;
    if (stBase + P * buckets > buf.byteLength) return null;
    const pilots = new Map();
    for (let i = 0; i < P; i++) {
      const h = pilotsHead[i] || {};
      const key = String(h.k || '').trim().toLowerCase();
      if (!key) continue;
      const made = new Float32Array(buckets);
      const mo = base + i * buckets * 4;
      for (let b = 0; b < buckets; b++) made[b] = dv.getFloat32(mo + b * 4, true);
      const tp = new Uint8Array(buf.slice(tpBase + i * buckets, tpBase + (i + 1) * buckets));
      const status = new Uint8Array(buf.slice(stBase + i * buckets, stBase + (i + 1) * buckets));
      const lf = Number.isFinite(Number(h.lf))
        ? Math.max(-1, Math.min(buckets - 1, Math.trunc(Number(h.lf))))
        : -1;
      pilots.set(key, {
        address: key, name: h.n || key, type: Number(h.t) || 0, flagged: !!h.f,
        made, tp, status, lastFilled: lf,
        prevMade: lf >= 0 ? made[lf] : 0, prevTp: lf >= 0 ? tp[lf] : 0, prevStatus: lf >= 0 ? status[lf] : 0,
        startedAtMs: h.s || null, essAtMs: h.e || null, finishedAtMs: h.g || null, landedAtMs: h.l || null,
        bestMadeKm: Number(h.b) || 0,
      });
    }
    return { header, pilots };
  } catch (_) { return null; }
}
// The completeness gate requires every flagged pilot present in the store;
// the server excludes never-started devices from its rows, so seed empty
// (armed/0 km) entries for flagged pilots the blob does not carry.
function compSnapFillFlagged(store, entryId) {
  const addEmpty = raw => {
    const k = compAddr(raw);
    if (!k || store.pilots.has(k)) return;
    store.pilots.set(k, {
      address: k, name: k, type: 0, flagged: true,
      made: new Float32Array(store.buckets), tp: new Uint8Array(store.buckets), status: new Uint8Array(store.buckets),
      lastFilled: -1, prevMade: 0, prevTp: 0, prevStatus: 0,
      startedAtMs: null, essAtMs: null, finishedAtMs: null, landedAtMs: null, bestMadeKm: 0,
    });
  };
  for (const a of (overridesFor(entryId).add || [])) addEmpty(a);
  for (const a of (store.flaggedKeys || [])) addEmpty(a);
}
// Fetch the server-generated snapshot once per entry+results_hash. Returns
// true when a fetch was launched (caller waits); on any failure the next
// evaluate falls through to the client-side build.
function compSnapshotFetchServer(entry) {
  const srvKey = entry.id + '|' + (entry.cachedResults?.results_hash || '');
  if (compSnapServerTried.has(srvKey) || compSnapServerInFlight) return false;
  if (compSnapStore?.ready && compSnapStore.entryId === entry.id) return false;
  compSnapServerTried.add(srvKey);
  compSnapServerInFlight = true;
  const seq = ++compSnapServerSeq;
  (async () => {
    try {
      const res = await G.proxyFetch(`ogn-proxy.php?competition_snapshot=${encodeURIComponent(entry.serverId)}`, { timeoutMs: G.PROXY_TIMEOUT_MS?.fullTrack || 25000 });
      if (!res?.ok) throw new Error('snapshot http ' + (res?.status || 0));
      const dec = decodeCompSnapshot(await res.arrayBuffer());
      if (!dec) throw new Error('snapshot decode');
      if (seq !== compSnapServerSeq || typeof G === 'undefined' || !G.replayActive || compReplayTaskId !== entry.id) return;
      const wantHash = entry.cachedResults?.results_hash;
      if (wantHash && dec.header.hash && dec.header.hash !== wantHash) return; // stale vs results: client build below
      compSnapSeq++;
      compSnapBuilding = false;
      compSnapAbort?.abort();
      compSnapAbort = null;
      const store = {
        key: entry.id + '|server|' + (dec.header.hash || ''),
        entryId: entry.id, startBucket: Number(dec.header.startBucket) || 0, buckets: dec.header.buckets,
        pilots: dec.pilots, ready: true, flaggedKeys: Array.isArray(dec.header.flagged) ? dec.header.flagged : [],
      };
      compSnapFillFlagged(store, entry.id);
      compSnapStore = store;
      compForceTop10Refresh();
    } catch (_) {
      // Fall through: next evaluate starts the client-side build.
    } finally {
      if (seq === compSnapServerSeq) compSnapServerInFlight = false;
    }
  })();
  return true;
}
function compSnapshotMaybeStart() {
  if (typeof G === 'undefined' || !G.replayActive || !compReplayTaskId || G.replaySource === 'igc' || compSnapBuilding) return;
  const entry = savedTasks.find(t => t.id === compReplayTaskId);
  if (!entry?.task || typeof G.proxyFetch !== 'function') return;
  // Server snapshot first (published tasks); wait for its outcome before
  // spending a client-side build, then fall back to it on any failure.
  if (entry.serverId && compSnapshotFetchServer(entry)) return;
  if (compSnapServerInFlight) return;
  const playhead = Number(G.replayTsMs) || 0;
  const { fromSec, anchorMs, hasAnchor } = compRebuildWindow(playhead);
  if (!hasAnchor) return;
  const toSec = Math.ceil(taskEndMs(entry.task) / 1000) + 60;
  // Incremental adds: live scoring may enrol pilots who were not candidates
  // at build start (unflagged auto-starters). Queue their snapshot scan so
  // the store stays complete; Top-10 falls back to live members until the
  // completeness gate in compSnapshotMembersAt passes again.
  if (compSnapStore?.ready && compSnapStore.entryId === entry.id) {
    const missing = [];
    const ovSet = new Set((overridesFor(entry.id).add || []).map(x => compAddr(x)));
    for (const [addr, p] of participantsFor(entry.id, 'replay').entries()) {
      const k = compAddr(addr);
      const momentStarter = p.startedAtMs && p.startedAtMs <= playhead;
      const extraCooling = k && compSnapExtraFailed.has(k) && Date.now() - compSnapExtraFailed.get(k) < 60000;
      if (k && (momentStarter || ovSet.has(k)) && !compSnapStore.pilots.has(k) && !compSnapQueued.has(k) && !extraCooling) {
        missing.push({ fetchId: k, label: p.name || k, type: p.type || 1 });
      }
    }
    if (missing.length) {
      for (const m of missing) compSnapQueued.add(compAddr(m.fetchId));
      buildCompSnapshots(entry, missing, compSnapFlaggedSet(entry), fromSec, toSec, anchorMs, compSnapStore.key, compSnapStore)
        .catch((err) => {
          if (err?.name !== 'AbortError' && err?.message !== 'superseded') {
            for (const m of missing) compSnapExtraFailed.set(compAddr(m.fetchId), Date.now());
          }
        })
        .finally(() => { for (const m of missing) compSnapQueued.delete(compAddr(m.fetchId)); });
    }
    return;
  }
  const candidates = compSnapshotCandidates(entry);
  if (!candidates.length) return;
  const key = entry.id + '|' + fromSec + '|' + toSec + '|' + candidates.map(c => c.fetchId).sort().join(',');
  if (compSnapStore?.ready && compSnapStore.key === key) return;
  if (compSnapFailedKey === key && Date.now() - compSnapFailedAtMs < 60000) return;
  compSnapQueued.clear();
  compSnapExtraFailed.clear();
  buildCompSnapshots(entry, candidates, compSnapFlaggedSet(entry), fromSec, toSec, anchorMs, key).catch((err) => {
    // Aborts/supersedes from a priority live rebuild are not failures: the
    // build restarts lazily on the next evaluation frame.
    if (err?.name === 'AbortError' || err?.message === 'superseded') return;
    compSnapFailedKey = key;
    compSnapFailedAtMs = Date.now();
    compSnapBuilding = false;
  });
}

function compSnapshotMembersAt(playhead) {
  const s = compSnapStore;
  if (!s?.ready || s.entryId !== compReplayTaskId || !Number.isFinite(playhead)) return null;
  const entry = savedTasks.find(t => t.id === s.entryId);
  const task = entry?.task;
  if (!task) return null;
  const gb = Math.floor(playhead / COMP_SNAP_BUCKET_MS) - s.startBucket;
  if (gb < 0) return null;
  // Completeness gate: while any pilot who is a starter *at the playhead*
  // (or flagged) is missing from the store (e.g. a just-started pilot queued
  // for an incremental add), fall back to live Top-10 rather than silently
  // dropping them. Live-only future starters (startedAtMs after the
  // playhead, from today's live flying during a past replay) don't block.
  // Scan the raw records instead of competitionListMembers(): that sorts the
  // whole field and resolves every display name on each Top-10 render, just
  // to answer a yes/no membership question.
  const flagged = new Set((overridesFor(entry.id).add || []).map(x => compAddr(x)).filter(Boolean));
  for (const [addr, part] of participantsFor(entry.id, 'replay').entries()) {
    const k = compAddr(addr);
    const momentStarter = part.startedAtMs && part.startedAtMs <= playhead;
    if ((momentStarter || flagged.has(k)) && !s.pilots.has(k)) return null;
  }
  for (const k of flagged) if (!s.pilots.has(k)) return null;
  const statusNames = ['armed', 'started', 'goal', 'landed'];
  const out = [];
  for (const sp of s.pilots.values()) {
    if (sp.lastFilled < 0 && !sp.flagged) continue;
    const idx = Math.min(gb, Math.max(0, sp.lastFilled));
    // Snapshot builds can start before replay scoring has learnt the pilot's
    // real name (candidates fall back to the address); prefer any real name
    // known now (replay participant / cached results) over the stored label.
    const curPart = participantsFor(entry.id, 'replay').get(sp.address);
    const p = {
      address: sp.address,
      name: compBestName(sp.address, curPart?.name, sp.name, compResultNameFor(sp.address)),
      type: sp.type,
      status: statusNames[sp.status[idx]] || 'armed',
      madeKm: sp.made[idx], bestMadeKm: sp.bestMadeKm, tpIndexReached: sp.tp[idx],
      startedAtMs: sp.startedAtMs, essAtMs: sp.essAtMs, finishedAtMs: sp.finishedAtMs, landedAtMs: sp.landedAtMs,
    };
    const startedOk = !p.startedAtMs || p.startedAtMs <= playhead;
    const goal = startedOk && compGoalReached(p, task) && (!p.finishedAtMs || p.finishedAtMs <= playhead);
    const ess = startedOk && compEssReached(p) && (!p.essAtMs || p.essAtMs <= playhead);
    const starter = startedOk && (p.status === 'goal' || p.status === 'landed' || !!p.startedAtMs);
    if (!starter && !sp.flagged) continue;
    out.push({ m: { address: sp.address, participant: p, flagged: sp.flagged }, p, goal, ess, starter, km: startedOk ? Math.max(0, p.madeKm || 0) : 0 });
  }
  return out;
}

// Reset + synchronous rebuilds (IGC tracks in memory; focused aircraft from
// its loaded full track), then either scan the remaining server pilots from
// cache/fetch ('async' — caller defers the slice evaluation until the scan
// lands) or report 'done' and let the caller score the current slice.
function startCompReplayRebuild(ts) {
  const seq = ++compRebuildSeq;
  compRebuildPendingTsMs = 0;
  compRebuildAbort?.abort();
  compRebuildAbort = null;
  // Serialize against the snapshot build: it swaps the same global comp
  // state in/out around yields, so a concurrent live rebuild would have its
  // results clobbered (and vice versa). The live rebuild wins: abort the
  // snapshot build (it restarts lazily via compSnapshotMaybeStart once the
  // rebuild lands; server-side tracks cache usually makes the refetch fast).
  if (compSnapBuilding) {
    compSnapSeq++;
    compSnapBuilding = false;
    compSnapAbort?.abort();
    compSnapAbort = null;
  }
  const isServer = G.replaySource !== 'igc';
  const { fromSec, toSec, anchorMs, hasAnchor } = compRebuildWindow(ts);
  // At the replay-start anchor (window opening) there is nothing to rescore
  // yet: no scan can credit a start before the window, so skip the fetch and
  // scans entirely — the slice evaluation at the playhead establishes the
  // armed/sighting baseline, and playback scores starts as they happen.
  const atWindowStart = hasAnchor && ts <= anchorMs + 60000;
  const syncFocused = isServer && Array.isArray(G.replayTrackPoints) && G.replayTrackPoints.length > 1 && G.replayFollowAddress;
  const candidates = isServer && !atWindowStart ? compRebuildCandidates(syncFocused ? compAddr(G.replayFollowAddress) : null) : [];
  resetAllCompetitionParticipants();
  if (atWindowStart) return 'done';
  const alive = () => seq === compRebuildSeq && G.replayActive;
  compRebuildPendingTsMs = ts;
  // Fetch in parallel with the local scan: the network is independent of the
  // in-memory scoring, and the final scan needs both.
  let byIdPromise = null;
  if (isServer && candidates.length && typeof G.proxyFetch === 'function') {
    const ac = new AbortController();
    compRebuildAbort = ac;
    // trackStoreGet resolves immediately when the window is already covered, so
    // repeated scrub steps cost no network without needing a second cache here.
    byIdPromise = fetchCompRebuildTracks(candidates, fromSec, toSec, ac.signal);
  }
  (async () => {
    // Local scan first (IGC tracks in memory, then the focused aircraft's
    // loaded track), yielding between tracks so a stack of long tracks cannot
    // block the UI thread for its whole duration.
    for (const t of replayIgcTracksForComp()) {
      if (!alive()) return;
      withCompRebuildRenderSuppressed(() => {
        compRebuildResetEvalClock();
        evaluateIgcTrackAgainstTask(activeTask(), t, ts);
      });
      await new Promise(r => setTimeout(r, 0));
    }
    if (syncFocused && alive()) {
      const pseudo = { id: G.replayFollowAddress, label: (G.replayFocusLabel ? G.replayFocusLabel() : G.replayFollowAddress), aircraftType: 1, points: G.replayTrackPoints.map(p => ({ lat:p.lat, lon:p.lon, alt:p.alt, ts:p.ts, speed:p.speed, climb:p.climb, course:p.course })) };
      withCompRebuildRenderSuppressed(() => {
        compRebuildResetEvalClock();
        evaluateIgcTrackAgainstTask(activeTask(), pseudo, ts);
      });
      await new Promise(r => setTimeout(r, 0));
    }
    let byId = null;
    if (byIdPromise) {
      try { byId = await byIdPromise; }
      catch (err) {
        if (!alive()) return;
        compRebuildPendingTsMs = 0;
        compRebuildAbort = null;
        if (err?.name === 'AbortError') return; // superseded; the newer rebuild owns state
        // Fetch failed (e.g. older host without tracks_bin): fall back to the
        // previous behaviour — current slice only, on top of IGC/focused rebuilds.
        const nowTs = Number(G.replayTsMs) || ts;
        evaluateCompetitionStarts(compReplaySliceList(nowTs), nowTs, { replay: true });
        return;
      }
      if (!alive()) return;
    }
    if (byId && !(await scanCompRebuildTracks(candidates, byId, ts, alive))) return;
    if (!alive()) return;
    compRebuildPendingTsMs = 0;
    compRebuildAbort = null;
    const nowTs = Number(G.replayTsMs) || ts;
    evaluateCompetitionStarts(compReplaySliceList(nowTs), nowTs, { replay: true });
    compForceTop10Refresh();
  })().catch(err => console.warn('comp replay rebuild failed', err));
  return 'async';
}

function compReplaySliceList(ts) {
  const list = [];
  // IGC / replay points (all visible replay aircraft)
  for (const p of (G.replayAllPoints || G.replayPoints || [])) {
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    list.push({
      address: p.id, displayName: p.label || p.id, lat: p.lat, lon: p.lon,
      altitude: Number.isFinite(p.alt) ? p.alt : null,
      speed: Number.isFinite(p.speed) ? p.speed : null,
      course: Number.isFinite(p.course) ? p.course : null,
      lastSeen: ts, receivedAtMs: ts,
      type: p.aircraftType || 0
    });
  }
  // fallback to focused replay marker if replayPoints empty
  if (!list.length && G.replayFollowAddress && G.replayFocusMarker) {
    const ll = G.replayFocusMarker.getLatLng?.();
    if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) {
      list.push({ address: G.replayFollowAddress, displayName: G.replayFocusLabel ? G.replayFocusLabel() : G.replayFollowAddress, lat: ll.lat, lon: ll.lng, lastSeen: ts, receivedAtMs: ts, type: 0 });
    }
  }
  // include visible IGC tracks even when no replayPoints entry was created
  if (G.replaySource === 'igc') {
    for (const t of replayIgcTracksForComp()) {
      if (list.some(x => x.address === t.id)) continue;
      const pos = (typeof G.igcEffectivePoint === 'function') ? G.igcEffectivePoint(t, ts) : null;
      if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) continue;
      list.push({ address: t.id, displayName: t.label || t.name || t.id, lat: pos.lat, lon: pos.lon, altitude: pos.alt ?? null, speed: pos.speed ?? null, course: pos.course ?? null, lastSeen: ts, receivedAtMs: ts, type: t.aircraftType || 1 });
    }
  }
  return list;
}

// The replay rAF calls this on every frame (~60Hz on hardware). Standings only
// need scoring at the bucket cadence the snapshot store already uses; explicit
// callers (slice load, scrub, rebuild landing) pass no options and stay exact.
const COMP_REPLAY_EVAL_MIN_MS = 250;
let compReplayLastEvalWallMs = 0;
let compReplayLastBucket = -1;
function evaluateCompetitionReplay(opts = {}) {
  if (!G.replayActive) return;
  const ts = Number(G.replayTsMs);
  if (!Number.isFinite(ts)) return;
  if (opts.throttled) {
    const wall = performance.now();
    const bucket = Math.floor(ts / COMP_SNAP_BUCKET_MS);
    if (wall - compReplayLastEvalWallMs < COMP_REPLAY_EVAL_MIN_MS && bucket === compReplayLastBucket) return;
    compReplayLastEvalWallMs = wall;
    compReplayLastBucket = bucket;
  }
  compSnapshotMaybeStart();

  // Backward scrub: reset and rebuild by scanning forward to this moment.
  // Per-task eval timestamps: any visible task scrubbed backward resets all.
  // A pending async rebuild counts as the last evaluated moment too, so a
  // further backward step supersedes it instead of scoring stale state.
  const wentBackward = [...replayCompStore.evalLast.values()].some(lastTs => lastTs && ts < lastTs - 5000)
    || (!!compRebuildPendingTsMs && ts < compRebuildPendingTsMs - 5000);
  // Forward jump: sequential slice scoring cannot credit starts/TPs that
  // happened inside the jumped-over gap (pilots first seen outside the SSS,
  // empty slices outside the viewport, dropped slice fetches at speed), so
  // Top-10 freezes at pre-jump state while the slider sits at the new time.
  // A >5min gap since the last evaluation rescores by forward-scanning
  // tracks to the playhead, exactly like a backward scrub — unless the
  // snapshot store already covers this moment (Top-10 lookup is then
  // already correct and needs no rebuild).
  const lastEvalTs = Math.max(0, ...replayCompStore.evalLast.values());
  const snapCovers = compSnapStore?.ready && compSnapStore.entryId === compReplayTaskId
    && ts >= compSnapStore.startBucket * COMP_SNAP_BUCKET_MS
    && ts < (compSnapStore.startBucket + compSnapStore.buckets) * COMP_SNAP_BUCKET_MS;
  const forwardGap = !!lastEvalTs && ts > lastEvalTs + 300000 && !snapCovers;
  const needsRebuild = wentBackward || forwardGap;
  if (compRebuildPendingTsMs && !needsRebuild) {
    // Rebuild in flight; scoring resumes when it lands, but Top-10 must
    // still track the slider — render from the snapshot lookup now.
    updateCompReplayTop10();
    return;
  }
  if (needsRebuild && startCompReplayRebuild(ts) === 'async') return;
  evaluateCompetitionStarts(compReplaySliceList(ts), ts, { replay: true });
  if (needsRebuild) compForceTop10Refresh();
}

// The rebuild scans render standings per sample; Top-10's 250ms throttle can
// leave the panel showing a mid-scan snapshot once playback is paused at the
// scrub moment (no later tick flushes it). Force one final render.
function compForceTop10Refresh() {
  compTop10Sig = '';
  compTop10LastMs = 0;
  updateCompReplayTop10();
}
// Canonical member addresses of the roster-replay task (participants ∪
// flagged), or null when no roster replay is active. replay.js filters the
// displayed slice with this set; scoring keeps the full slice.
export function compReplayRosterIds() {
  if (!compReplayTaskId || typeof G === 'undefined' || !G.replayActive) return null;
  const entry = savedTasks.find(t => t.id === compReplayTaskId);
  if (!entry) return null;
  // Monotonic: the snapshot survives rebuild resets; newly detected pilots
  // are added as scoring enrols them during playback.
  const set = new Set(compReplayRosterSnapshot || []);
  for (const a of participantsFor(entry.id, 'replay').keys()) { const k = compAddr(a); if (k) set.add(k); }
  for (const a of (overridesFor(entry.id).add || [])) { const k = compAddr(a); if (k) set.add(k); }
  return set;
}
// Addresses selected before the current comp-replay session started. Exit
// cleanup removes only tracks the replay itself added (static top-3 / marker
// taps), preserving the user's pre-existing selection. null = no session.
let compReplayPreSelection = null;
export function compReplayClear() {
  const replayEntryId = compReplayTaskId;
  if (compReplayPreSelection && typeof G !== 'undefined' && G.selectedTracks) {
    for (const addr of [...G.selectedTracks.keys()]) {
      if (!compReplayPreSelection.has(addr)) {
        try { G.removeTrack?.(addr); } catch (_) {}
      }
    }
  }
  compReplayPreSelection = null;
  compReplayTaskId = null;
  compReplayRosterSnapshot = null;
  trackStoreReset();
  compReplayLastEvalWallMs = 0;
  compReplayLastBucket = -1;
  compRebuildSeq++;
  compRebuildPendingTsMs = 0;
  compRebuildAbort?.abort();
  compRebuildAbort = null;
  compSnapSeq++;
  compSnapBuilding = false;
  compSnapFailedKey = '';
  compSnapFailedAtMs = 0;
  compSnapQueued.clear();
  compSnapExtraFailed.clear();
  compSnapAbort?.abort();
  compSnapAbort = null;
  compSnapServerSeq++;
  compSnapServerInFlight = false;
  compSnapServerTried.clear();
  if (typeof G !== 'undefined') G.replayCompWindow = null;
  // Replay-only store is dropped; the live store was never touched, so the
  // sidebar keeps its realtime standings on exit (no restore/re-seed needed).
  resetReplayCompetitionParticipants(replayEntryId);
}
// Start a server replay anchored at the task's SSS, showing only that
// task's roster. The task becomes primary first so scoring, labels and the
// task timer all refer to the replayed task. opts.tsMs restores a shared
// scrub moment (shared comp-replay links); without it the replay always
// starts at the SSS anchor. Returns true when replay started.
export function startCompReplay(taskId, opts = {}) {
  const entry = (taskId ? savedTasks.find(t => t.id === taskId || t.serverId === taskId) : null) || getActiveTaskEntry();
  if (!entry?.task) { ctx.showToast('Load a competition task first.', 2200); return false; }
  // Snapshot the user's track selection once per comp-replay session (not on
  // a task-to-task switch within one): compReplayClear uses it to avoid
  // deleting tracks that pre-date the replay.
  if (!compReplayTaskId) {
    compReplayPreSelection = new Set(
      (typeof G !== 'undefined' && G.selectedTracks) ? G.selectedTracks.keys() : []
    );
  }
  // Capture the display roster before the replay reset below. Server-seeded or
  // auto-detected pilots have no 🏁 flag, so the live participants map alone
  // would leave the replay with an empty filter after the first jump.
  const roster = new Set();
  for (const r of (entry.cachedResults?.rows || [])) { const k = compAddr(r?.address); if (k) roster.add(k); }
  for (const a of participantsFor(entry.id, 'live').keys()) { const k = compAddr(a); if (k) roster.add(k); }
  for (const a of (overridesFor(entry.id).add || [])) { const k = compAddr(a); if (k) roster.add(k); }
  compReplayRosterSnapshot = roster;
  if (activeTaskId !== entry.id) {
    activeTaskId = entry.id;
    saveActiveTaskId();
    applyPrimaryOnlyVisibility();
    competitionPilotOverrides = normalizeCompOverrides(entry.pilotOverrides || { add: [], remove: [], retrieve: [] });
    entry._ov = competitionPilotOverrides;
    // Only the replay store resets: live standings stay realtime.
    resetReplayCompetitionParticipants(entry.id);
    syncTaskLayer();
  } else {
    // Same-entry replay start: replay scoring always starts from a clean
    // replay slate (seeded finals/live progress never leak into Top-10).
    resetReplayCompetitionParticipants(entry.id);
  }
  const task = entry.task;
  repairTaskStartFromGate(task);
  // Anchor at the SSS window start (when the start gate opens), so the
  // replay slider/thumb starts at the beginning of the SSS period.
  const anchorMs = taskStartWindowMs(task)?.start || Number(task.sssEpochMs) || ctx.serverNow();
  const durMs = Math.max(3600000, taskEndMs(task) - anchorMs);
  const ranges = (typeof G !== 'undefined' && Array.isArray(G.REPLAY_RANGE_MINUTES)) ? G.REPLAY_RANGE_MINUTES : [15, 60, 360, 720, 1440];
  let rangeIdx = ranges.findIndex(m => m * 60000 >= durMs);
  if (rangeIdx < 0) rangeIdx = ranges.length - 1;
  if (Number.isInteger(opts.rangeIndex)) rangeIdx = Math.max(0, Math.min(ranges.length - 1, opts.rangeIndex));
  const explicitTs = Number.isFinite(Number(opts.tsMs)) && Number(opts.tsMs) > 0 ? Number(opts.tsMs) : null;
  if (typeof G === 'undefined' || !G.setReplayMode) { ctx.showToast('Replay unavailable.', 2200); return false; }
  if (G.replayActive) {
    const snap = compReplayPreSelection;
    G.setReplayMode(false); // calls compReplayClear() which nulls the session snapshot
    if (snap) compReplayPreSelection = snap;
  }
  G.replaySource = 'server';
  const winStartMs = explicitTs && typeof G.replayWindowStartForAnchor === 'function'
    ? G.replayWindowStartForAnchor(explicitTs, ranges[rangeIdx] * 60000, ctx.serverNow())
    : anchorMs;
  // Fixed comp window: slider spans SSS window start -> task end exactly;
  // replayWindow() honors it and the range button hides/ignores clicks.
  const compEndMs = taskEndMs(task);
  G.replayCompWindow = compEndMs > anchorMs ? { startMs: anchorMs, endMs: compEndMs } : null;
  G.setReplayMode(true);
  compReplayTaskId = entry.id;
  // Replay is now active: sidebar stays live, Top-10 repaints from the empty
  // replay store at the anchor.
  renderCompetitionParticipants();
  G.replayWindowStartMs = winStartMs;
  G.replayRangeIndex = rangeIdx;
  G.syncReplayRangeButton?.();
  // Start at the first credited start (not the bare window anchor, where
  // the field is still empty) unless the caller pinned a timestamp.
  let firstStartMs = (entry.cachedResults?.rows || []).reduce((m, r) => {
    const v = Number(r?.startedAtMs) || 0;
    return v > 0 && (m === null || v < m) ? v : m;
  }, null);
  if (firstStartMs == null) {
    // Hash-restore starts can run before cached results land; the seeded
    // live participants carry the same start times.
    for (const p of participantsFor(entry.id, 'live').values()) {
      const v = Number(p?.startedAtMs) || 0;
      if (v > 0 && (firstStartMs === null || v < firstStartMs)) firstStartMs = v;
    }
  }
  // A shared link stamped exactly at the window anchor carries no real
  // moment intent — treat it like no explicit ts (advance to first start).
  const effectiveTs = explicitTs && explicitTs > anchorMs ? explicitTs : null;
  const startPlayheadMs = effectiveTs || (firstStartMs && firstStartMs > anchorMs ? firstStartMs : anchorMs);
  G.replayTsMs = G.replayCompWindow
    ? Math.max(anchorMs, Math.min(compEndMs, startPlayheadMs))
    : startPlayheadMs;
  G.updateReplaySliderFromTs?.();
  G.syncReplayTrackUi?.();
  G.lastReplaySliceMinute = null;
  G.loadReplaySlice?.();
  if (opts.autoplay !== false) G.startReplayPlayback?.();
  // Leave any list/panel overlay so the replay is actually visible (mobile
  // list mode especially); a shared moment keeps the link's framing, a fresh
  // SSS start zooms in on the start cylinder.
  closeCompetitions(false);
  ctx.revealMapForListAction?.();
  if (!effectiveTs) {
    const sssTp = taskSssTurnpoint(task)?.tp;
    let bounds = null, maxZoom = 13;
    // Frame the SSS cylinder: the playhead sits at the first credited
    // start (or the anchor when none is known yet), where the field is.
    if (sssTp && Number.isFinite(sssTp.lat) && Number.isFinite(sssTp.lon)) {
      const rKm = Math.max(0.2, (Number(sssTp.radiusM) || 400) / 1000);
      const dLat = rKm / 111.32;
      const dLon = rKm / (111.32 * Math.max(0.05, Math.cos(sssTp.lat * Math.PI / 180)));
      const sb = L.latLngBounds([sssTp.lat - dLat, sssTp.lon - dLon], [sssTp.lat + dLat, sssTp.lon + dLon]);
      if (sb.isValid()) { bounds = sb.pad(0.35); maxZoom = 14; }
    }
    if (!bounds) {
      const b = taskBounds(task);
      if (b?.isValid()) bounds = b.pad(0.12);
    }
    if (bounds?.isValid()) {
      const frame = () => ctx.map.fitBounds(bounds, { maxZoom });
      frame();
      // 3D init / list-exit can override the initial fitBounds (setViewMode
      // is async and jumps the camera on activation). Re-assert once 3D is
      // ready; also covers the paused-3D list-exit case.
      setTimeout(() => { if (typeof G !== 'undefined' && G.replayActive && compReplayTaskId === entry.id) frame(); }, 320);
      setTimeout(() => { if (typeof G !== 'undefined' && G.replayActive && compReplayTaskId === entry.id && G.map3dReady) frame(); }, 1400);
    }
  }
  if (entry.serverId) refreshSharedTaskState(entry);
  compSnapshotMaybeStart();
  const topIds = applyReplayTop3(entry, { setFollow: false });
  // Re-trigger cine activation now that replay top3 selections exist (cine was
  // enabled on replay enter before top3/selection context was ready). Clear a
  // stale pre-replay follow once so the cine subject resolver decides.
  if (G.cinematicMode) {
    try { G.replayFollowAddress = null; G.syncReplayFollowLabel?.(); } catch (_) {}
    G.setCinematicEnabled?.(true);
  }
  // Single follow writer: when cine did not pick a subject (or is off), focus
  // the top-1 selected pilot so HUD metrics interpolate real track data.
  if (!G.replayFollowAddress && topIds?.length) {
    const k = String(topIds[0] || '').toLowerCase();
    const c = String(G.canonicalAddress?.(k) || k).toLowerCase();
    const live = c && c !== k ? G.findAircraftByAddress?.(c) : null;
    const liveKey = live?.address ? String(G.canonicalAddress?.(live.address) || live.address).toLowerCase() : '';
    const focusKey = G.selectedTracks?.has?.(k) ? k : (G.selectedTracks?.has?.(c) ? c : (liveKey && G.selectedTracks?.has?.(liveKey) ? liveKey : k));
    G.replayFollowAddress = focusKey;
    try { G.loadReplayTrack?.(); } catch (_) {}
  }
  const n = compReplayRosterIds()?.size || 0;
  ctx.showToast(`Replaying ${entry.name} — participants only (${n})`, 2800);
  return true;
}
// Server id of the task whose roster replay is active ('' when none/local).
// app.js writes it as the comp token in shared replay URLs.
export function compReplayShareServerId() {
  if (!compReplayTaskId) return '';
  return savedTasks.find(t => t.id === compReplayTaskId)?.serverId || '';
}
function applyReplayTop3(entry, opts = {}) {
  // Static "replay top3": preselect top 3 from comp standing at comp replay start.
  // Comp replay only, not dynamic, and not based on live aircraft.
  if (typeof G?.toggleSelection !== 'function') return [];
  const e = entry || (compReplayTaskId && (savedTasks.find(t => t.id === compReplayTaskId) || getActiveTaskEntry())) || null;
  if (!e) return;
  // Only meaningful during comp replay (start path passes entry explicitly).
  if (!entry && !G.replayCompWindow) return;
  const ids = [];
  const push = (raw) => {
    const k = compAddr(raw);
    if (!k || ids.includes(k)) return;
    ids.push(k);
  };
  for (const row of (e.cachedResults?.rows || [])) {
    push(row?.address || row?.id);
    if (ids.length >= 3) break;
  }
  if (ids.length < 3) {
    for (const m of competitionListMembers(e, participantsFor(e.id, 'live'))) {
      push(m?.address);
      if (ids.length >= 3) break;
    }
  }
  const topIds = ids.slice(0, 3);
  const canon = (v) => String(G.canonicalAddress?.(v) || v || '').toLowerCase();
  for (const addr of topIds) {
    const k = String(addr || '').toLowerCase();
    const c = canon(addr);
    const live = c && c !== k ? G.findAircraftByAddress?.(c) : null;
    const liveKey = live?.address ? canon(live.address) : '';
    const already = !!(G.selectedTracks?.has?.(k) || (c && G.selectedTracks?.has?.(c)) || (liveKey && G.selectedTracks?.has?.(liveKey)));
    if (already) continue;
    try { G.toggleSelection(addr, false); } catch (_) {}
  }
  // Standalone callers (clear-all restore) want the top-1 focus set here;
  // startCompReplay opts out so it can resolve the subject once after cine.
  if (opts.setFollow !== false && topIds.length > 0) {
    const first = topIds[0];
    const k = String(first || '').toLowerCase();
    const c = canon(first);
    const live = c && c !== k ? G.findAircraftByAddress?.(c) : null;
    const liveKey = live?.address ? canon(live.address) : '';
    const focusKey = G.selectedTracks?.has?.(k) ? k : (G.selectedTracks?.has?.(c) ? c : (G.selectedTracks?.has?.(liveKey) ? liveKey : k));
    G.replayFollowAddress = focusKey;
    try { G.loadReplayTrack?.(); } catch (_) {}
  }
  return topIds;
}
G.applyReplayTop3 = applyReplayTop3;

// Open a shared comp-replay link: load the published task by server id when
// needed, then start its roster replay. Without opts.tsMs it starts at SSS.
export async function openCompReplayByServerId(serverId, opts = {}) {
  if (!serverId) return false;
  let entry = savedTasks.find(t => t.serverId === serverId || t.id === serverId);
  if (!entry) {
    await loadSharedCompetitionById(serverId);
    entry = savedTasks.find(t => t.serverId === serverId || t.id === serverId);
  }
  if (!entry?.task) { ctx.showToast(`Shared competition not found (may have expired): ${serverId}`, 3200); return false; }
  return startCompReplay(entry.id, opts);
}
function setTaskActionStatus(msg) { const el=$('taskActionStatus'); if (el) el.textContent = msg || ''; }
function renderCachedCompetitionResults(results) {
  const el = $('compPilotDetails');
  if (!el || !results || !Array.isArray(results.rows)) return;
  const rows = results.rows.slice(0, 30);
  const meta = `${results.final ? 'Final results' : 'Cached results (unofficial)'} · built ${results.built_at ? new Date(results.built_at*1000).toLocaleString() : '—'} · tracks ${results.track_count ?? 0}`;
  const body = rows.map((r,i)=>`<tr><td>${i+1}</td><td>${ctx.esc(r.name||r.address||'')}</td><td>${ctx.esc(r.status||'')}</td><td>${Number.isFinite(r.bestMadeKm)?r.bestMadeKm.toFixed(1)+'km':(Number.isFinite(r.madeKm)?r.madeKm.toFixed(1)+'km':'')}</td><td>${r.startedAtMs?new Date(r.startedAtMs).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):''}</td><td>${r.finishedAtMs?new Date(r.finishedAtMs).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):''}</td></tr>`).join('');
  el.innerHTML = `<div style="margin-bottom:6px">${ctx.esc(meta)}</div><div style="overflow:auto"><table class="ins-table" style="width:100%;font-size:11px"><thead><tr><th>#</th><th>Pilot</th><th>Status</th><th>Made</th><th>SSS</th><th>Goal</th></tr></thead><tbody>${body || '<tr><td colspan="6">No results</td></tr>'}</tbody></table></div>`;
}
// A reload drops the in-memory live cache, so members whose last packet is
// older than the Active window would have no card. Fetch their last-known
// position once per membership change (app.js puts it in lastKnownCache).
let restoredMembersKey = '';
function maybeRestoreCompetitionMembers() {
  if (!ctx?.restoreCompMemberPositions) return;
  const addrSet = new Set();
  for (const e of visibleTaskEntries()) {
    for (const a of participantsFor(e.id, 'live').keys()) addrSet.add(compAddr(a));
    for (const a of (overridesFor(e.id).add || [])) addrSet.add(compAddr(a));
  }
  const addrs = [...addrSet].filter(a => a && compPilotIsInList(a)).map(String).sort();
  const key = addrs.join('|');
  if (key === restoredMembersKey) return;
  restoredMembersKey = key;
  ctx.restoreCompMemberPositions(addrs);
}

let compPilotSearchVal = '';
// The standings table and pilot list are rebuilt on every scoring tick (4x/s
// during replay), which resets their scroll and destroys hover/focus even when
// nothing changed. Cache what was last written per element and skip identical
// writes; writers that bypass the helper must clear the entry.
const compHtmlSig = new WeakMap();
function writeCompHtml(el, html) {
  if (!el) return;
  if (compHtmlSig.get(el) === html) return;
  compHtmlSig.set(el, html);
  el.innerHTML = html;
}
function renderCompPilots() {
  const sec = $('pilotsSection');
  const el = $('compPilotList');
  if (!sec || !el) return;
  const entry = getActiveTaskEntry();
  sec.hidden = !entry?.task;
  if (!entry?.task) return;
  const q = compPilotSearchVal.trim().toLowerCase();
  const ov = overridesFor(entry.id);
  const rows = competitionListMembers(entry, participantsFor(entry.id, 'live')).filter(m =>
    !q || compDisplayName(m).toLowerCase().includes(q) || m.address.includes(q));
  writeCompHtml(el, rows.map(m => {
    const p = m.participant || {};
    const inList = compPilotIsInListFor(entry.id, m.address);
    const isRet = (ov.retrieve || []).includes(compAddr(m.address));
    const km = Number(p.bestMadeKm) > 0 ? ` · ${Number(p.bestMadeKm).toFixed(1)} km` : '';
    const nm = compDisplayName(m);
    return `<div class="comp-pilot-row"><span class="comp-pilot-name">${ctx.esc(nm)}</span>`
      + `<span class="comp-muted">${ctx.esc(p.status || 'armed')}${km}</span>`
      + `<button type="button" class="roster-toggle-btn${inList ? ' active' : ''}" data-pilot-flag="${ctx.esc(m.address)}" title="Toggle competition membership" aria-label="Toggle competition membership for ${ctx.esc(nm)}">🏁</button>`
      + `<button type="button" class="roster-toggle-btn comp-retrieve-btn${isRet ? ' active' : ''}" data-pilot-retrieve="${ctx.esc(m.address)}" title="Retrieve vehicle" aria-label="Toggle retrieve vehicle for ${ctx.esc(nm)}">🚐</button></div>`;
  }).join('') || '<span class="airspace-empty">No pilots match.</span>');
}
// Same camera-move deferral as app.js render(): the live summary rebuild is
// one of the expensive renders and must not land mid-pan. A 1.5 s timer
// bounds staleness under continuous camera motion (chase/FPV/replay follow).
let compParticipantsPending = false;
let compParticipantsTimer = null;
let compParticipantsForce = false;
function flushCompParticipantsRender(force = false) {
  if (!compParticipantsPending) return;
  compParticipantsPending = false;
  if (force) compParticipantsForce = true;
  renderCompetitionParticipants();
}
function renderCompetitionParticipants() {
  if (!compParticipantsForce && ctx?.cameraMoving) {
    compParticipantsPending = true;
    if (compParticipantsTimer == null) {
      compParticipantsTimer = setTimeout(() => {
        compParticipantsTimer = null;
        flushCompParticipantsRender(true);
      }, 1500);
    }
    return;
  }
  compParticipantsForce = false;
  compParticipantsPending = false;
  if (compParticipantsTimer != null) {
    clearTimeout(compParticipantsTimer);
    compParticipantsTimer = null;
  }
  renderCompLiveSummary();
  updateCompReplayTop10();
  syncCompTaskTimer();
  renderCompPilots();
  scheduleAutoTopSync();
  maybeRestoreCompetitionMembers();
  const el = $('compParticipantsList');
  const count = $('compParticipantsCount');
  const rows = [...participantsFor(undefined, 'live').values()];
  const sortTask = activeTask();
  rows.sort((a,b) => {
    const ga = compGoalReached(a, sortTask), gb = compGoalReached(b, sortTask);
    if (ga !== gb) return ga ? -1 : 1;
    if (ga && gb) {
      const df = (a.finishedAtMs||0) - (b.finishedAtMs||0);
      if (df) return df;
    }
    const ea = compEssReached(a), eb = compEssReached(b);
    if (ea !== eb) return ea ? -1 : 1;
    if (ea && eb) {
      const de = (a.essAtMs||0) - (b.essAtMs||0);
      if (de) return de;
    }
    const dm = (Number(b.bestMadeKm)||0) - (Number(a.bestMadeKm)||0);
    if (Math.abs(dm) > 0.01) return dm;
    return (a.startedAtMs || a.armedAtMs || 0) - (b.startedAtMs || b.armedAtMs || 0);
  });
  if (count) {
    const started = rows.filter(r => r.status === 'started' || r.status === 'goal' || r.status === 'landed').length;
    const armed = rows.filter(r => r.status === 'armed').length;
    const replayTag = (G.replayActive && G.replayTsMs) ? ' · replay' : '';
    count.textContent = rows.length ? `(${started} started, ${armed} armed${replayTag})` : (replayTag ? `(replay)` : '');
  }
  const dash = $('compDashboard');
  if (dash) {
    const goals = rows.filter(r => r.status === 'goal').length;
    const racing = rows.filter(r => r.status === 'started').length;
    const leader = rows.find(r => r.status === 'goal' || r.status === 'started' || r.status === 'landed');
    const leadTxt = leader ? `Leader: ${leader.name || leader.address} (${Number.isFinite(leader.madeKm)?leader.madeKm.toFixed(1)+'km':'—'})` : '';
    const bits = ['Live estimate (not official scoring)', racing ? `${racing} racing` : '', goals ? `${goals} in goal` : '', leadTxt].filter(Boolean);
    dash.textContent = bits.join(' · ');
  }
  if (!el) return;
  const pSigTime = (G.replayActive && G.replayTsMs)
    ? Math.floor(G.replayTsMs / 60000)
    : Math.floor((ctx.serverNow?.() ?? Date.now()) / 1000);
  const pSig = rows.map(p=>`${p.address}|${p.name||''}|${p.status}|${Math.round((Number(p.madeKm)||0)*100)}|${Math.round((Number(p.bestMadeKm)||0)*100)}|${Math.round((Number(p.totalKm)||0)*100)}|${p.startedAtMs||0}|${p.finishedAtMs||0}|${p.essAtMs||0}|${p.armedAtMs||0}|${p.retrieve?'1':'0'}|${Number(p.avgKmh)||0}|${JSON.stringify(p.tpReachedAtMs||null)}`).join(';') + `|${compDetailAddr}|${pSigTime}|${activeTaskId}|${rows.length}|${sortTask?.scoringKm||0}|${taskEssGoalSliceKm(sortTask)}`;
  if (el.dataset.pSig === pSig) return;
  el.dataset.pSig = pSig;
  if (!rows.length) {
    const entry = getActiveTaskEntry();
    if (entry?.cachedResults) {
      // Removed pilots must not reappear via the server-results fallback.
      const filteredResults = { ...entry.cachedResults,
        rows: (entry.cachedResults.rows || []).filter(r => !compIsRemoved(String(r.address || ''))) };
      renderCachedCompetitionResults(filteredResults);
    }
    const task = activeTask();
    const msg = !task ? 'Load a task to detect competitors.' : 'No participants yet. Tap 🏁 on an aircraft in the task area, or wait for an SSS crossing.';
    el.innerHTML = `<span class="airspace-empty">${ctx.esc(msg)}</span>`;
    return;
  }
  writeCompHtml(el, `<div style="overflow:auto"><table class="ins-table" style="width:100%;font-size:11px"><thead><tr><th>#</th><th>Pilot</th><th>Status</th><th>Made</th><th>Start</th><th>Time/Avg</th></tr></thead><tbody>${
    rows.map((p, i) => {
      let label = 'ARMED', cls = 'is-armed';
      if (p.status === 'goal') { label = 'GOAL'; cls = 'is-goal'; }
      else if (p.status === 'started') { label = 'RACE'; cls = 'is-started'; }
      else if (p.status === 'landed') { label = 'LAND'; cls = 'is-landed'; }
      const madeKmShown = p.status === 'goal' && Number.isFinite(p.bestMadeKm) ? p.bestMadeKm : p.madeKm;
      const made = Number.isFinite(madeKmShown) ? `${madeKmShown.toFixed(1)}km` : (p.status==='armed'?'in SSS':'—');
      const avg = (Number.isFinite(p.avgKmh) && p.status !== 'armed') ? `${p.avgKmh.toFixed(0)}km/h` : '';
      const startedTxt = p.startedAtMs ? new Date(compEpochMs(p.startedAtMs) || p.startedAtMs).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '';
      const finishedTxt = p.finishedAtMs ? new Date(compEpochMs(p.finishedAtMs) || p.finishedAtMs).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) : '';
      const meta = p.status === 'goal' && p.finishedAtMs && p.startedAtMs
        ? `${ctx.fmtAge(Math.max(0, Math.round((p.finishedAtMs - p.startedAtMs)/1000)))}${avg?` · ${avg}`:''}`
        : (p.status === 'started' || p.status === 'landed') && p.startedAtMs
          ? `${ctx.fmtAge(Math.max(0, Math.round(((G.replayActive&&G.replayTsMs)?G.replayTsMs:ctx.serverNow()) - p.startedAtMs)/1000))}${avg?` · ${avg}`:''}`
          : (p.armedAtMs ? 'in SSS' : '');
      const tip = [p.name||p.address, startedTxt?`Start ${startedTxt}`:'', finishedTxt?`Goal ${finishedTxt}`:'', Number.isFinite(p.madeKm)?`Made ${p.madeKm.toFixed(1)}km`:'', avg].filter(Boolean).join(' · ');
      return `<tr class="comp-lb-row" data-comp-focus="${ctx.esc(p.address)}" title="${ctx.esc(tip)}" style="cursor:pointer"><td>${i+1}</td><td>${ctx.esc(p.name||p.address)}${p.retrieve?' <span title="Marked for retrieve">🚐</span>':''} <button type="button" class="comp-btn${p.retrieve?' active':''}" data-comp-retrieve="${ctx.esc(p.address)}" aria-pressed="${p.retrieve?'true':'false'}" title="${p.retrieve?'Remove retrieve flag':'Mark for retrieve'}" style="padding:1px 6px;margin-left:4px">🚐</button></td><td><span class="tp-kind ${cls}">${label}</span></td><td>${ctx.esc(made)}</td><td>${ctx.esc(startedTxt)}</td><td>${ctx.esc(meta)}</td></tr>`;
    }).join('')
  }</tbody></table></div>`);

  const detailEl = $('compPilotDetails');
  if (detailEl) {
    const detail = rows.find(r => r.address === compDetailAddr) || rows[0] || null;
    if (!detail) { writeCompHtml(detailEl, ''); }
    else {
      const t = activeTask();
      const tps = t?.turnpoints || [];
      const hits = detail.tpReachedAtMs || {};
      const lines = [];
      lines.push(`Pilot: ${detail.name || detail.address}`);
      if (detail.startedAtMs) lines.push(`SSS: ${new Date(compEpochMs(detail.startedAtMs) || detail.startedAtMs).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}`);
      if (detail.essAtMs && detail.essAtMs !== detail.finishedAtMs) lines.push(`ESS: ${new Date(compEpochMs(detail.essAtMs) || detail.essAtMs).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}`);
      if (detail.finishedAtMs) lines.push(`Goal: ${new Date(compEpochMs(detail.finishedAtMs) || detail.finishedAtMs).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}`);
      if (Number.isFinite(detail.madeKm)) lines.push(`Made: ${(detail.status === 'goal' && Number.isFinite(detail.bestMadeKm) ? detail.bestMadeKm : detail.madeKm).toFixed(2)} km / ${((Number(detail.totalKm)||0) + taskEssGoalSliceKm(t)).toFixed(2)} km`);
      if (Number.isFinite(detail.avgKmh)) lines.push(`Avg: ${detail.avgKmh.toFixed(1)} km/h`);

      const splitRows = [];
      const splitSeq = taskTpSequence({ turnpoints: tps });
      for (let i=0;i<tps.length;i++) {
        if (!hits[i]) continue;
        const tp = tps[i];
        const label = taskTpKindLabel(tp.kind, splitSeq.get(i));
        const tm = new Date(compEpochMs(hits[i]) || hits[i]).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
        const prevT = (i>0 && hits[i-1]) ? hits[i-1] : (detail.startedAtMs || null);
        const split = prevT ? ctx.fmtAge(Math.max(0, Math.round((hits[i]-prevT)/1000))) : '';
        splitRows.push(`<tr><td>${ctx.esc(label)}</td><td>${ctx.esc(tm)}</td><td>${ctx.esc(split)}</td></tr>`);
      }
      const shownKm = r => (r.status === 'goal' && Number.isFinite(r.bestMadeKm)) ? Number(r.bestMadeKm) : (Number(r.madeKm)||0);
      const maxKm = Math.max(1, ...rows.map(r => shownKm(r)));
      const chart = rows.slice(0,6).map(r => {
        const km = shownKm(r);
        const pct = Math.max(0, Math.min(100, (km / maxKm) * 100));
        return `<div style="display:flex;gap:6px;align-items:center;margin:2px 0"><span style="width:72px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${ctx.esc((r.name||r.address).slice(0,12))}</span><span style="flex:1;background:rgba(255,255,255,.08);border-radius:4px;overflow:hidden"><span style="display:block;height:8px;width:${pct.toFixed(1)}%;background:var(--accent)"></span></span><span style="width:52px;text-align:right">${km.toFixed(1)}km</span></div>`;
      }).join('');
      writeCompHtml(detailEl, `<div style="margin-bottom:6px">${ctx.esc(lines.join(' · '))}</div>` +
        (splitRows.length ? `<div style="overflow:auto"><table class="ins-table" style="width:100%;font-size:11px"><thead><tr><th>TP</th><th>Time</th><th>Split</th></tr></thead><tbody>${splitRows.join('')}</tbody></table></div>` : '') +
        (chart ? `<div style="margin-top:8px"><div style="margin-bottom:4px">Progress</div>${chart}</div>` : ''));
    }
  }
}

// Task geometry (course, cylinders, TP diamonds, arrows) renders in its own
// pane BELOW the track pane (350) and the marker pane (600): turnpoint
// markers must never draw over aircraft markers or tracks (user decision
// Dec 2026). The pane is created lazily in ensureTaskPane() because comp.js
// evaluates before app.js creates the map.
const TASK_PANE_NAME = 'ognTaskPane';
function ensureTaskPane() {
  const map = ctx?.map;
  if (!map?.createPane) return TASK_PANE_NAME;
  if (!map.getPane(TASK_PANE_NAME)) {
    const pane = map.createPane(TASK_PANE_NAME);
    pane.style.zIndex = '330';
  }
  return TASK_PANE_NAME;
}
const taskLayer = L.geoJSON(null, {
  pane: TASK_PANE_NAME,
  markersInheritOptions: true,
  style: f => {
    const p = f?.properties || {};
    if (p.__featureType === 'course') return { color: p.__color || '#38bdf8', weight: 3, opacity: 0.95, dashArray: '8 5', pane: TASK_PANE_NAME };
    if (p.__featureType === 'cylinder') return { color: p.__color || '#f5c451', weight: 2, opacity: 0.9, fillColor: p.__color || '#f5c451', fillOpacity: taskPrefs.fillOpacity, pane: TASK_PANE_NAME };
    return { color: p.__color || '#fff', weight: 1, opacity: 0.8, pane: TASK_PANE_NAME };
  },
  pointToLayer: (f, latlng) => {
    const p = f?.properties || {};
    if (p.__featureType === 'arrow') {
      const b = Number(p.__bearingDeg) || 0;
      return L.marker(latlng, {
        icon: L.divIcon({ className: 'task-arrow-icon', html: `<svg width="14" height="14" viewBox="0 0 14 14" style="transform:rotate(${b.toFixed(1)}deg)"><path d="M7 1.5 L12 11.5 L7 8.8 L2 11.5 Z" fill="#38bdf8" stroke="#0b1116" stroke-width="1"/></svg>`, iconSize: [14, 14], iconAnchor: [7, 7] }),
        interactive: false, keyboard: false, pane: TASK_PANE_NAME
      });
    }
    if (p.__featureType === 'point') {
      // numbered diamond waypoint marker (launch = 0); click opens the TP popup
      if (!taskPrefs.showLabels) return L.circleMarker(latlng, { radius: 4, color: '#0b1116', weight: 1.5, fillColor: p.__color || '#f5c451', fillOpacity: 1, pane: TASK_PANE_NAME });
      const msz = taskTpMarkerSize(p.num);
      return L.marker(latlng, {
        icon: L.divIcon({ className: 'task-tp-marker', html: taskTpMarkerSvg(p.num, p.__color || '#f5c451'), iconSize: [msz.w, msz.h], iconAnchor: [msz.w / 2, msz.h / 2] }),
        keyboard: false, pane: TASK_PANE_NAME
      });
    }
    return L.circleMarker(latlng, { radius: 4, color: '#0b1116', weight: 1.5, fillColor: p.__color || '#f5c451', fillOpacity: 1, pane: TASK_PANE_NAME });
  },
  onEachFeature: (f, l) => {
    const p = f?.properties || {};
    if (p.__featureType === 'arrow') return;
    l.on('click', (e) => {
      L.DomEvent.stopPropagation(e.originalEvent || e);
      L.popup({ ...ctx.POPUP_OPTIONS }).setLatLng(e.latlng).setContent(taskTpPopupHtml(p)).openOn(ctx.map);
    });
  }
});
function getActiveTaskEntry() { return savedTasks.find(t => t.id === activeTaskId) || null; }
function renderSavedTasks() {
  const list = $('savedTaskList');
  if (!list) return;
  if (!savedTasks.length) { list.innerHTML = '<span class="airspace-empty">No saved tasks</span>'; syncSharedActivePill(); renderDisplayTaskList(); return; }
  list.innerHTML = savedTasks.map(t =>
    `<span class="bookmark-item airspace-item${t.id === activeTaskId ? '' : ' is-disabled'}">` +
    `<button type="button" class="bookmark-pill" data-task="${ctx.esc(t.id)}" title="Show ${ctx.esc(t.name)}">${ctx.esc(t.name)}</button>` +
    `<button type="button" class="bookmark-eye${t.id === activeTaskId ? ' is-primary' : (t.visible === false ? ' is-off' : '')}" data-task-eye="${ctx.esc(t.id)}" title="${t.id === activeTaskId ? 'Primary task is always shown' : 'Toggle visibility of ' + ctx.esc(t.name)}" aria-label="Toggle visibility of ${ctx.esc(t.name)}"${t.id === activeTaskId ? ' disabled' : ''}>👁</button>` +
    `<button type="button" class="bookmark-delete icon-close" data-task-delete="${ctx.esc(t.id)}" title="Delete ${ctx.esc(t.name)}" aria-label="Delete ${ctx.esc(t.name)}">×</button>` +
    `</span>`
  ).join('');
  syncSharedActivePill();
  renderDisplayTaskList();
}
// Shared pills carry no active state of their own at fetch time; mark the
// pill whose server id belongs to the active (primary) entry, and keep it
// in sync on every saved-list render (loads, pill clicks, deletes, expiry
// prune). The active shared task itself lives in the Saved list as a srv_
// entry — this just makes the Shared row match it.
function syncSharedActivePill() {
  const activeSid = getActiveTaskEntry()?.serverId || null;
  document.querySelectorAll('#sharedTaskList [data-shared-task]').forEach(btn => {
    const isActive = !!activeSid && btn.dataset.sharedTask === activeSid;
    btn.closest('.bookmark-item')?.classList.toggle('is-active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'true'); else btn.removeAttribute('aria-current');
  });
}
function renderDisplayTaskList() {
  const box = $('compVisibleTasks');
  if (!box) return;
  if (savedTasks.length < 2) { box.innerHTML = ''; return; }
  const vis = new Set(visibleTaskEntries().map(t => t.id));
  const colors = new Map();
  let vi = 0;
  for (const t of savedTasks) {
    const isPrimary = t.id === activeTaskId;
    if (isPrimary) colors.set(t.id, entryCourseColor(t, true, vi));
    else if (vis.has(t.id)) colors.set(t.id, entryCourseColor(t, false, vi++));
    else colors.set(t.id, t.color || MT1_TASK_COLORS[1 + (vi % (MT1_TASK_COLORS.length - 1))]);
  }
  box.innerHTML = savedTasks.map(t => {
    const isPrimary = t.id === activeTaskId;
    return `<label class="comp-check comp-visible-row"><input type="checkbox" data-task-visible="${ctx.esc(t.id)}"${vis.has(t.id) ? ' checked' : ''}${isPrimary ? ' disabled' : ''}><span class="comp-visible-dot" style="background:${ctx.esc(colors.get(t.id) || MT1_TASK_COLORS[0])}"></span><span>${ctx.esc(t.name)}${isPrimary ? ' (primary)' : ''}</span></label>`;
  }).join('');
}
function syncTaskRulesUI() {
  const task = activeTask();
  const dir = $('taskDirSelect');
  const mode = $('taskStartModeSelect');
  const wh = $('taskWindowHoursInput');
  const bm = $('taskBeforeMinInput');
  const essSel = $('taskEssSelect');
  const goalSel = $('taskGoalSelect');
  if (dir) dir.value = String(task?.sss?.direction || 'EXIT').toUpperCase() === 'ENTER' ? 'ENTER' : 'EXIT';
  if (mode) {
    const sm = String(task?.startMode || 'regatta').toLowerCase();
    mode.value = (sm === 'fixed' || sm === 'elapsed') ? sm : 'regatta';
  }
  const endEl = $('taskEndTimeInput');
  if (endEl) endEl.value = Number(task?.endEpochMs) > 0 ? localTimeForEpoch(task.endEpochMs, task.tz) : '';
  if (wh) wh.value = String(Number.isFinite(Number(task?.windowHoursAfter)) ? Number(task.windowHoursAfter) : 6);
  if (bm) bm.value = String(Number.isFinite(Number(task?.windowBeforeMin)) ? Number(task.windowBeforeMin) : 90);
  const tps = task?.turnpoints || [];
  const tpSeq = taskTpSequence({ turnpoints: tps });
  const opts = tps.map((tp, i) => `<option value="${i}">${i+1} ${ctx.esc(taskTpKindLabel(tp.kind, tpSeq.get(i)))} ${ctx.esc(tp.name||'')}</option>`).join('');
  if (essSel) { essSel.innerHTML = opts; essSel.value = String(Number.isInteger(task?.essIndex) ? task.essIndex : Math.max(0,tps.length-1)); essSel.disabled = !task; }
  if (goalSel) { goalSel.innerHTML = opts; goalSel.value = String(Number.isInteger(task?.goalIndex) ? task.goalIndex : Math.max(0,tps.length-1)); goalSel.disabled = !task; }
  for (const id of ['taskDirSelect','taskStartModeSelect','taskWindowHoursInput','taskBeforeMinInput']) { const el=$(id); if (el) el.disabled = !task; }
  const hint = $('taskRulesHint');
  if (hint) {
    if (!task) { hint.textContent = 'Load a task to edit rules.'; }
    else {
      const srcLabel = (s, defNote) => s === 'file' ? 'from file' : s === 'edited' ? 'edited' : `default${defNote || ''}`;
      hint.textContent = `Direction ${dir?.value || 'EXIT'} (${srcLabel(task?.sss?.directionSource)})`
        + ` · procedure ${mode?.value === 'fixed' ? 'fixed gate (no starts before SSS)' : 'regatta/window'} (${srcLabel(task?.startModeSource, ' — not in .xctsk')})`
        + ` · window -${bm?.value || 0} min (${srcLabel(task?.windowBeforeMinSource)}) to +${wh?.value || 6} h (${srcLabel(task?.windowHoursAfterSource)})`
        + ` · task-local time.`;
      const win = taskStartWindowMs(task);
      const fmtT = (ms) => Number.isFinite(ms) ? localTimeForEpoch(ms, task.tz) : '';
      if (win) hint.textContent += ` Start window ${fmtT(win.start)}–${fmtT(win.end)}.`;
      hint.textContent += ` Feeds stop ${fmtT(taskEndMs(task))}.`;
    }
  }
}
function applyTaskRulesFromUI() {
  const task = activeTask();
  if (!task) return;
  task.sss = task.sss || {};
  task.sss.direction = ($('taskDirSelect')?.value === 'ENTER') ? 'ENTER' : 'EXIT';
  const mode = String($('taskStartModeSelect')?.value || 'regatta');
  task.startMode = (mode === 'fixed' || mode === 'elapsed') ? mode : 'regatta';
  task.windowHoursAfter = Math.max(0.5, Number($('taskWindowHoursInput')?.value) || 6);
  task.windowBeforeMin = Math.max(0, Number($('taskBeforeMinInput')?.value) || 0);
  const endInput = String($('taskEndTimeInput')?.value || '').trim();
  if (!endInput) task.endEpochMs = null;
  else {
    const entered = readTaskEndInput(task);
    const shown = localTimeForEpoch(task.endEpochMs, task.tz);
    task.endEpochMs = (endInput === shown && Number(task.endEpochMs) > 0) ? Number(task.endEpochMs) : entered;
  }
  task.sss.directionSource = 'edited';
  task.startModeSource = 'edited';
  task.windowHoursAfterSource = 'edited';
  task.windowBeforeMinSource = 'edited';
  const ess = parseInt($('taskEssSelect')?.value || '', 10);
  const goal = parseInt($('taskGoalSelect')?.value || '', 10);
  if (Number.isInteger(ess)) task.essIndex = ess;
  if (Number.isInteger(goal)) task.goalIndex = goal;
  if (Array.isArray(task.turnpoints)) {
    // Demote the previous ESS/GOAL markers first: computeTaskMeta re-derives
    // the indices from the FIRST turnpoint carrying each kind, so a stale
    // earlier ESS would silently win over the user's new choice.
    const essIdx = Number.isInteger(ess) ? ess : task.essIndex;
    const goalIdx = Number.isInteger(goal) ? goal : task.goalIndex;
    task.turnpoints.forEach((tp, i) => {
      if (!tp) return;
      if ((tp.kind === 'ESS' || tp.kind === 'FINISH') && i !== essIdx) tp.kind = 'TP';
      if (tp.kind === 'GOAL' && i !== goalIdx) tp.kind = 'TP';
    });
    if (Number.isInteger(essIdx) && task.turnpoints[essIdx]) task.turnpoints[essIdx].kind = 'ESS';
    if (Number.isInteger(goalIdx) && task.turnpoints[goalIdx]) task.turnpoints[goalIdx].kind = 'GOAL';
  }
  computeTaskMeta(task);
  // preserve explicit choices
  if (Number.isInteger(ess)) task.essIndex = ess;
  if (Number.isInteger(goal)) task.goalIndex = goal;
  saveSavedTasks();
  resetCompetitionParticipants();
  syncTaskLayer();
  renderTaskSummary();
  syncTaskRulesUI();
  setTaskActionStatus('Rules applied. Participant detection restarted for this task.');
  syncFlymasterConfig();
  syncAirtribuneConfig();
  ctx.showToast('Task rules applied.', 1800);
}
function renderTaskSummary() {
  const el = $('taskSummary');
  const tpList = $('taskTpList');
  const zoomBtn = $('btnTaskZoom');
  const clearBtn = $('btnTaskClear');
  const publishBtn = $('btnTaskPublish');
  const buildBtn = $('btnTaskBuildResults');
  const finalChk = $('btnTaskForceFinal');
  const qrBtn = $('btnTaskQr');
  const dlBtn = $('btnTaskDownload');
  const pubEl = $('taskPublishState');
  const resEl = $('taskResultsHint');
  const task = activeTask();
  if (zoomBtn) zoomBtn.disabled = !task;
  if (clearBtn) clearBtn.disabled = !task;
  if (publishBtn) publishBtn.disabled = !task;
  if (buildBtn) buildBtn.disabled = !task || !getActiveTaskEntry()?.serverId;
  if (finalChk) finalChk.disabled = !task || !getActiveTaskEntry()?.serverId;
  if (qrBtn) qrBtn.disabled = !task;
  if (dlBtn) dlBtn.disabled = !task;
  if (!task) {
    if (el) el.textContent = 'No task loaded. Import an XCTrack .xctsk file to get started.';
    if (tpList) tpList.innerHTML = '';
    const st = $('taskActionStatus'); if (st) st.textContent = '';
    if (pubEl) pubEl.textContent = '';
    if (resEl) resEl.textContent = '';
    syncTaskRulesUI();
    if (!pendingTaskImport?.task) syncActiveTaskDetails(null);
    return;
  }
  const dist = Number(task.distanceKm);
  const tpCount = (task.turnpoints || []).length;
  let when = [task.date, task.sssTime].filter(Boolean).join(' ');
  const epoch = taskSssEpochMs(task);
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const tz = compTaskLocationTz(task) || task.tz || browserTz;
  let tzAlt = '';
  if (Number.isFinite(epoch)) {
    const d = new Date(epoch);
    try {
      when = d.toLocaleString([], {year:'numeric',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit', timeZone: tz || undefined});
    } catch (_) {
      when = d.toLocaleString([], {year:'numeric',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit'});
    }
    if (tz && tz !== browserTz) {
      const browserClock = compTimeHm(epoch, browserTz);
      if (browserClock && browserClock !== compTimeHm(epoch, tz)) tzAlt = ` · ${browserClock} your time`;
    }
  }
  const mode = String(task.startMode||'regatta') === 'fixed' ? 'Fixed gate'
    : (String(task.startMode) === 'elapsed' ? 'Elapsed time' : 'Regatta/window');
  const dir = String(task?.sss?.direction||'EXIT').toUpperCase();
  const rules = `${dir} · ${mode}`;
  if (el) el.innerHTML = `<b>${ctx.esc(task.name || 'Task')}</b><br><span style="color:var(--muted)">${tpCount} TPs${Number.isFinite(Number(task.scoringKm)) && task.scoringKm > 0 ? ` · ${task.scoringKm.toFixed(1)} km (SSS→goal)` : (Number.isFinite(dist) ? ` · ${dist.toFixed(1)} km (radius-reduced)` : '')}${when ? ` · ${ctx.esc(when)}${tz ? ` (${ctx.esc(tz)})` : ''}${ctx.esc(tzAlt)}` : ''}<br>${ctx.esc(rules)}</span>`;
  if (pubEl) {
    const entry = getActiveTaskEntry();
    const expMs = Number(entry?.serverExpiresAt) * 1000;
    pubEl.textContent = entry?.serverId
      ? (expMs > Date.now() ? `Published · expires ${new Date(expMs).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : 'Local only (server copy expired)')
      : 'Local only — Publish to share';
  }
  if (resEl) {
    const builtAt = Number(getActiveTaskEntry()?.cachedResults?.built_at) || 0;
    resEl.textContent = `Standings auto-refresh every ~10 min once published${builtAt ? ` · last built ${new Date(builtAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}.`;
  }
  if (tpList) {
    const tpSeq = taskTpSequence(task);
    tpList.innerHTML = (task.turnpoints || []).map((tp, i) => {
      const kind = taskTpKindLabel(tp.kind, tpSeq.get(i));
      const cls = kind === 'SSS' ? 'is-sss' : (kind === 'ESS' || kind === 'FINISH' ? 'is-ess' : (kind === 'GOAL' ? 'is-goal' : ''));

      const cum = (task.legs || []).slice(0, i).reduce((s, l) => s + (Number(l.distKm)||0), 0);
      const leg = (task.legs || []).find(l => l.from === i);
      const legTxt = leg ? ` · next ${fmtKm(leg.distKm)}` : '';
      const meta = `${fmtM(Number(tp.radiusM)||0)}${Number.isFinite(tp.altM) ? ` · ${fmtM(tp.altM)}` : ''}${i>0 ? ` · ${fmtKm(cum)}` : ''}${legTxt}`;
      const label = tp.name || kind;
      return `<div class="comp-tp ${cls}" data-task-tp="${i}" title="Zoom to ${ctx.esc(label)}"><span class="tp-kind">${ctx.esc(kind)}</span><span class="tp-name" title="${ctx.esc(label)}">${ctx.esc(label)}</span><span class="tp-meta">${ctx.esc(meta)}</span></div>`;
    }).join('');
  }
  syncTaskRulesUI();
  if (!pendingTaskImport?.task) syncActiveTaskDetails(task);
}
// Visible entries in draw order: non-primary variants first (saved order),
// primary last so its cylinders/labels sit on top. Each entry carries its
// course colour; labels/arrows are primary-only (MT-1/D3).
function orderedVisibleEntries() {
  ensurePrimaryVisible();
  const vis = visibleTaskEntries().filter(e => e?.task);
  const ordered = [];
  let visIdx = 0;
  for (const e of vis) {
    if (e.id === activeTaskId) continue;
    ordered.push({ entry: e, isPrimary: false, color: entryCourseColor(e, false, visIdx++) });
  }
  const primary = vis.find(e => e.id === activeTaskId) || null;
  if (primary) ordered.push({ entry: primary, isPrimary: true, color: entryCourseColor(primary, true, visIdx) });
  return ordered;
}
function taskGeoJSONOpts(item) {
  return {
    taskId: item.entry.id,
    courseColor: item.color,
    labels: item.isPrimary && taskPrefs.showLabels !== false,
    arrows: item.isPrimary,
  };
}
// Bulk/cluster zoom: task geometry (legs, cylinders, volumes, TP diamonds)
// is hidden and each visible task gets ONE coloured spot at its bounds
// centre, labelled with the number of live aircraft inside its bounds.
// 3D uses the existing bulk predicate (map3d zoom <= S3D_BULK_MAX_ZOOM, never
// in replay); 2D mirrors it at Leaflet zoom <= S3D_BULK_MAX_ZOOM.
const taskBulkLayer = L.layerGroup();
let lastTaskBulk2d = null;
let taskBulkSpotSig = '';
// Signature guard for sync3DTask: rebuilds only when inputs actually change
// (entries/geometry, prefs, terrain version + cull bucket in volumes mode,
// arrow-layer identity for style-swap recreation). Zoom changes alone are
// handled by tube rescaling + the bulk-spot path above.
let task3dSyncSig = '';
let task3dSyncLayer = null;
// Volumes rebuild coalescing (mirrors app.js airspace): terrain-version
// bursts during DEM streaming defer to >=1200ms after the last build with
// one trailing rebuild, instead of rebuilding all cylinders per burst.
let taskVolLastBuildMs = 0;
let taskVolRetryTimer = null;
let taskVolForce = false;
function task3dEntrySig(item) {
  const t = item?.entry?.task || {};
  const tps = (t.turnpoints || []).map(tp => [tp.lat, tp.lon, tp.radiusM, tp.kind, tp.altM, tp.shape, tp.name].map(v => v ?? '').join(',')).join(' ');
  return [item?.entry?.id, item?.color, t.name, tps].join(':');
}
function taskBulkBounds(task) {
  const b = taskBounds(task);
  if (b) return b;
  const sb = task?.bounds;
  if (sb && [sb.south, sb.west, sb.north, sb.east].every(Number.isFinite)) {
    return L.latLngBounds([[sb.south, sb.west], [sb.north, sb.east]]);
  }
  return null;
}
function fmtTaskBulkCount(n) { return n > 999 ? '999+' : String(n); }
function taskBulkTextColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return '#0b121a';
  const n = parseInt(m[1], 16);
  const lum = 0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255);
  return lum > 150 ? '#0b121a' : '#ffffff';
}
function taskBulkSpots() {
  const list = ctx.aircraft || [];
  const spots = [];
  for (const item of orderedVisibleEntries()) {
    const b = taskBulkBounds(item.entry.task);
    if (!b) continue;
    let count = 0;
    for (const a of list) {
      if (!a || a.type === 15 || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
      if (b.contains([a.lat, a.lon])) count++;
    }
    const c = b.getCenter();
    spots.push({ entry: item.entry, taskId: item.entry.id, color: item.color, lat: c.lat, lon: c.lng, count });
  }
  return spots;
}
function taskBulk2dActive() {
  if (!ctx.map || ctx.map3dActive || ctx.replayActive) return false;
  const maxZ = Number(ctx.S3D_BULK_MAX_ZOOM);
  return Number(ctx.map.getZoom()) <= (Number.isFinite(maxZ) ? maxZ : 5);
}
function taskBulk3dActive() {
  return !!(ctx.map3dActive && ctx.s3dBulkZoomActive?.());
}
function syncTaskBulkSpots() {
  ensureTaskPane();
  taskBulkLayer.clearLayers();
  if (!taskBulk2dActive()) {
    if (ctx.map.hasLayer(taskBulkLayer)) ctx.map.removeLayer(taskBulkLayer);
    return;
  }
  const spots = taskBulkSpots();
  for (const s of spots) {
    L.marker([s.lat, s.lon], {
      icon: L.divIcon({
        className: 'task-bulk-spot-icon',
        html: `<div class="task-bulk-spot" style="background:${s.color};color:${taskBulkTextColor(s.color)}">${fmtTaskBulkCount(s.count)}</div>`,
        iconSize: [34, 34], iconAnchor: [17, 17]
      }),
      interactive: false, keyboard: false, pane: TASK_PANE_NAME
    }).addTo(taskBulkLayer);
  }
  if (spots.length && !ctx.map.hasLayer(taskBulkLayer)) taskBulkLayer.addTo(ctx.map);
  else if (!spots.length && ctx.map.hasLayer(taskBulkLayer)) ctx.map.removeLayer(taskBulkLayer);
}
// Called from the app live tick: swaps geometry/spots when the 2D bulk state
// flips (zoom threshold, 2D↔3D, replay on/off) and refreshes spot counts
// while bulk is active. Steady state in bulk only rebuilds the spot markers.
function refreshTaskBulk() {
  const bulk2d = taskBulk2dActive();
  if (bulk2d !== lastTaskBulk2d) { syncTaskLayer(); return; }
  if (bulk2d) syncTaskBulkSpots();
}
function syncTaskLayer() {
  ensureTaskPane();
  taskLayer.clearLayers();
  const ordered = orderedVisibleEntries();
  lastTaskBulk2d = taskBulk2dActive();
  if (!ordered.length) {
    if (ctx.map.hasLayer(taskLayer)) ctx.map.removeLayer(taskLayer);
    taskBulkLayer.clearLayers();
    if (ctx.map.hasLayer(taskBulkLayer)) ctx.map.removeLayer(taskBulkLayer);
    sync3DTask();
    renderTaskSummary();
    renderSavedTasks();
    renderCompetitionParticipants();
    return;
  }
  if (lastTaskBulk2d) {
    // Bulk/cluster zoom: no geometry; taskLayer stays on the map (emptied)
    // because sync3DTask/s3dUpdateTaskLabels gate on hasLayer(taskLayer).
    if (!ctx.map.hasLayer(taskLayer)) taskLayer.addTo(ctx.map);
    syncTaskBulkSpots();
  } else {
    taskBulkLayer.clearLayers();
    if (ctx.map.hasLayer(taskBulkLayer)) ctx.map.removeLayer(taskBulkLayer);
    for (const item of ordered) {
      computeTaskMeta(item.entry.task); // ensure distances/edge route are up to date
      taskLayer.addData(taskToGeoJSON(item.entry.task, taskGeoJSONOpts(item)));
    }
    if (!ctx.map.hasLayer(taskLayer)) taskLayer.addTo(ctx.map);
  }
  sync3DTask();
  renderTaskSummary();
  renderSavedTasks();
  renderCompetitionParticipants();
}
function s3dClearTaskGroup() {
  const g = ctx.s3dArrowLayer?.taskGroup;
  if (!g) return;
  while (g.children.length) { const c = g.children.pop(); ctx.s3dDisposeObject(c); }
}
// Turnpoint diamonds in 3D are native MapLibre symbols (ogn-3d-task-point,
// added in app.js setup3DLayers among the other task layers, i.e. BELOW track
// lines, bulk clusters and the Three.js aircraft layer) — DOM diamonds sat in
// a pane above the WebGL canvas and drew over aircraft models/track tubes
// (user decision Dec 2026). The functions below only clear legacy DOM els
// from older builds; clicks go through app.js's task-hit handler, which
// rebuilds group-aware popups via taskTpPopupHtmlForIndex.
const s3dTaskLabelEls = [];
function s3dTaskLabelPane() {
  const host = ctx.map3d?.getCanvasContainer?.() || $('map3d') || ctx.map3d?.getContainer();
  return host?.querySelector('.ogn-3d-task-label-pane') || null;
}
function s3dTaskClearLabels() {
  for (const el of s3dTaskLabelEls) el?.remove();
  s3dTaskLabelEls.length = 0;
  s3dTaskLabelPane()?.querySelectorAll('.ogn-3d-task-label').forEach(el => el.remove());
}
function s3dUpdateTaskLabels() {
  s3dTaskClearLabels();
  s3dCloseTaskPopup();
}
// Bulk-mode task spot counts: DOM numbers centred on the ogn-3d-task-bulk
// circles, following the bulk-cluster label pattern (hidden while the
// camera moves via the shared .ogn-3d-camera-moving pane rule).
const s3dTaskBulkLabelEls = [];
function s3dTaskBulkLabelPane() {
  const host = ctx.map3d?.getCanvasContainer?.() || $('map3d') || ctx.map3d?.getContainer();
  if (!host) return null;
  let pane = host.querySelector('.ogn-3d-task-bulk-label-pane');
  if (!pane) {
    pane = document.createElement('div');
    pane.className = 'ogn-3d-task-bulk-label-pane';
    host.appendChild(pane);
  }
  return pane;
}
function s3dTaskBulkClearLabels() {
  for (const el of s3dTaskBulkLabelEls) el?.remove();
  s3dTaskBulkLabelEls.length = 0;
}
function s3dUpdateTaskBulkLabels() {
  const active = !!(ctx.map3d && ctx.map3dReady && ctx.map3dActive && !ctx.map3dPaused &&
    ctx.map.hasLayer(taskLayer) && taskBulk3dActive());
  if (!active) { s3dTaskBulkClearLabels(); return; }
  const spots = taskBulkSpots();
  const pane = s3dTaskBulkLabelPane();
  if (!pane) return;
  const canvas = ctx.map3d.getCanvas();
  const w = canvas.clientWidth, h = canvas.clientHeight;
  for (let i = 0; i < spots.length; i++) {
    const s = spots[i];
    let el = s3dTaskBulkLabelEls[i];
    if (!el) {
      el = document.createElement('div');
      el.className = 'ogn-3d-task-bulk-label';
      pane.appendChild(el);
      s3dTaskBulkLabelEls[i] = el;
    }
    const text = fmtTaskBulkCount(s.count);
    if (el.textContent !== text) el.textContent = text;
    const tc = taskBulkTextColor(s.color);
    if (el.style.color !== tc) el.style.color = tc;
    const pt = ctx.autoGlobeActive ? ctx.map3d.project?.([s.lon, s.lat]) : ctx.s3dProject3DPoint(s.lon, s.lat, 0);
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || pt.x < -20 || pt.y < -20 || pt.x > w + 20 || pt.y > h + 20) {
      el.style.display = 'none';
      continue;
    }
    if (ctx.autoGlobeActive) {
      try {
        const back = ctx.map3d.unproject([pt.x, pt.y]);
        let dl = back ? back.lng - s.lon : 999;
        if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
        if (!back || !Number.isFinite(back.lat) || !Number.isFinite(back.lng) ||
            Math.abs(back.lat - s.lat) > 8 || Math.abs(dl) > 8) {
          el.style.display = 'none';
          continue;
        }
      } catch (_) {}
    }
    el.style.display = '';
    el.style.transform = `translate(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px) translate(-50%, -50%)`;
  }
  for (let i = spots.length; i < s3dTaskBulkLabelEls.length; i++) s3dTaskBulkLabelEls[i]?.remove();
  s3dTaskBulkLabelEls.length = spots.length;
}
// 3D turnpoint popup: diamond clicks now hit the MapLibre task popup in
// app.js (anchored at the click lngLat). This only dismisses any legacy DOM
// popup element left by older builds.
function s3dCloseTaskPopup() {
  const el = s3dTaskLabelPane()?.querySelector('.ogn-3d-task-popup');
  if (el) el.remove();
}
function s3dBuildTaskVolumes(task, taskId, orderIdx) {
  const THREE = ctx.s3dThree();
  const Mc = window.maplibregl?.MercatorCoordinate;
  const group = ctx.s3dArrowLayer?.taskGroup;
  if (!THREE || !Mc || !group) return;
  if (!task) return;
  ctx.s3dVolumeBuildBegin?.();
  // One subgroup per visible task (MT-1); caller clears the parent group.
  // renderOrder offsets keep nested variant cylinders sorting consistently.
  const sub = new THREE.Group();
  sub.name = 'task-' + (taskId ?? 'primary');
  group.add(sub);
  const roOff = (Number(orderIdx) || 0) * 0.02;
  const cullBounds = ctx.s3dVolumeCullBounds?.() || null;
  const tps = (task.turnpoints || []).filter(tp => Number.isFinite(tp.lat) && Number.isFinite(tp.lon));
  const tpSeq = taskTpSequence(task);
  const tpNumLabels = taskTpNumberLabels(task);
  // Honest 0-100%: cap takes the fill value verbatim (1 = fully opaque);
  // walls interpolate their factor so 100% is opaque there too while the
  // default 18% keeps the previous faint-wall look (0.18*0.549 ≈ 0.099).
  const baseAlpha = Math.max(0.02, Math.min(1, Number(taskPrefs.fillOpacity) || 0.18));
  const firstTp = tps[0] || null;
  const firstAltMsl = Number.isFinite(firstTp?.altM) ? Number(firstTp.altM) : 0;
  const taskCeilMsl = firstAltMsl + 5500; // +5500m AGL of first turnpoint, normalized to MSL for equal cylinder heights
  // Per-build densified-point budget across this task's cylinders (mirrors
  // S3D_VOLUME_BUILD_MAX_PTS in app.js); shared densify also caps per-ring
  // points by view span.
  let ptsBudget = 16000;
  for (let i = 0; i < tps.length; i++) {
    const tp = tps[i];
    const kind = String(tp.kind || 'TP').toUpperCase();
    const origIndex = task.turnpoints.indexOf(tp);
    const tpNum = tpSeq.get(origIndex) ?? null;
    const numLabel = tpNumLabels[origIndex] ?? null;
    const color = new THREE.Color(ctx.s3dResolveColor(taskColor(kind), ctx.THEME.yellow));
    const radiusM = Math.max(1, Number(tp.radiusM) || 400);
    // Viewport culling: skip cylinders outside the expanded view bounds
    // (course legs/arrows in the flat layers are unaffected).
    if (cullBounds) {
      const dLatC = radiusM / 111320;
      const dLonC = radiusM / (111320 * Math.max(0.2, Math.cos(tp.lat * Math.PI / 180)));
      if (tp.lon + dLonC < cullBounds.west || tp.lon - dLonC > cullBounds.east || tp.lat + dLatC < cullBounds.south || tp.lat - dLatC > cullBounds.north) continue;
    }
    // cylinder polygon ring (128 segments: smooth silhouette, no facet chords)
    let ring = taskCircleCoords(tp.lat, tp.lon, radiusM, 128);
    const floorRef = 'GND';
    const floorM = 0;
    // Drape the base onto terrain (same densification as airspace volumes):
    // large-radius cylinders otherwise cut straight through ridges between
    // ring vertices and the bottom rim breaks up against the terrain.
    ring = ctx.s3dDensifyVolumeRing?.(ring, floorM, floorRef, ptsBudget) || ring;
    ptsBudget -= ring.length;
    const tpProps = { kind, name: tp.name, radiusM, altM: tp.altM, tpIndex: i, num: numLabel, tpNum, taskId: taskId ?? null };
    ctx.s3dBuildVolumeRingMeshes?.({
      parent: sub,
      ring,
      floorM, floorRef,
      ceilM: taskCeilMsl,
      ceilGapM: 100,
      color,
      wallAlpha: baseAlpha * (0.45 + 0.55 * baseAlpha),
      capAlpha: baseAlpha,
      outlineAlpha: 0.95,
      orderOff: roOff,
      userData: {
        wall: { taskProps: { kind, name: tp.name, radiusM, altM: tp.altM, tpIndex: i, num: numLabel, tpNum, taskId: taskId ?? null }, taskKind: 'wall' },
        cap: { taskProps: { kind, name: tp.name, radiusM, altM: tp.altM, tpIndex: i, num: numLabel, tpNum, taskId: taskId ?? null }, taskKind: 'cap' },
        top: { taskProps: tpProps },
        base: { taskProps: tpProps },
        baseLine: { taskProps: tpProps },
      },
    });
  }
  ctx.s3dVolumeBuildEnd?.();
}
function sync3DTask() {
  if (!ctx.map3dReady) return;
  const ordered = orderedVisibleEntries();
  const active = ordered.length > 0 && ctx.map.hasLayer(taskLayer);
  if (!active) {
    task3dSyncSig = '';
    task3dSyncLayer = null;
    ctx.s3dSetData(ctx.S3D_TASK, ctx.S3D_EMPTY_FC);
    s3dClearTaskGroup();
    s3dTaskClearLabels();
    taskBulkSpotSig = '';
    return;
  }
  // Bulk/cluster zoom: no task geometry at all — one coloured spot per
  // visible task at its bounds centre (count = live aircraft in bounds),
  // drawn by the ogn-3d-task-bulk circle layer + DOM count labels.
  if (taskBulk3dActive()) {
    const spots = taskBulkSpots();
    const sig = JSON.stringify(spots.map(s => [s.taskId, s.color, s.lat.toFixed(4), s.lon.toFixed(4), s.count]));
    if (sig !== taskBulkSpotSig) {
      taskBulkSpotSig = sig;
      ctx.s3dSetData(ctx.S3D_TASK, {
        type: 'FeatureCollection',
        features: spots.map(s => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
          properties: { __featureType: 'bulkspot', __taskId: s.taskId, __color: s.color, count: s.count }
        }))
      });
    }
    s3dClearTaskGroup();
    s3dTaskClearLabels();
    s3dCloseTaskPopup();
    task3dSyncSig = '';
    return;
  }
  taskBulkSpotSig = '';
  {
    const modeNow = taskPrefs.mode3d === 'flat' ? 'flat' : 'volumes';
    const layerNow = ctx.s3dArrowLayer || null;
    const sigParts = [modeNow, taskPrefs.fillOpacity, taskPrefs.showLabels, ctx.autoGlobeActive ? 1 : 0, ordered.map(task3dEntrySig).join(';')];
    if (modeNow === 'volumes') sigParts.push(ctx.s3dTerrainVersion ?? 0, ctx.s3dVolumeBoundsKey?.() || 'all');
    const sigNow = sigParts.join('|');
    if (sigNow === task3dSyncSig && layerNow === task3dSyncLayer) return;
    if (modeNow === 'volumes' && layerNow === task3dSyncLayer && !taskVolForce) {
      const nowMs = Date.now();
      if (nowMs - taskVolLastBuildMs < 1200) {
        if (!taskVolRetryTimer) {
          taskVolRetryTimer = setTimeout(() => {
            taskVolRetryTimer = null;
            taskVolForce = true;
            sync3DTask();
          }, 1200 - (nowMs - taskVolLastBuildMs));
        }
        return;
      }
    }
    taskVolForce = false;
    if (modeNow === 'volumes') taskVolLastBuildMs = Date.now();
    task3dSyncSig = sigNow;
    task3dSyncLayer = layerNow;
  }
  // MT-1: merge every visible task into the one flat source (features carry
  // __taskId; course __color is per-task). Primary is ordered last (on top).
  // TP diamond points ride the same source for the ogn-3d-task-point symbol
  // layer (below tracks/aircraft); globe suppresses them like the old DOM
  // labels. Their raster icons are registered with app.js before setData.
  const mergedFC = (courseOnly) => {
    let features = [];
    for (const item of ordered) {
      const fc = courseOnly ? taskCourseGeoJSON(item.entry.task, taskGeoJSONOpts(item)) : taskToGeoJSON(item.entry.task, taskGeoJSONOpts(item));
      features.push(...fc.features);
    }
    if (ctx.autoGlobeActive) features = features.filter(f => f.properties?.__featureType !== 'point');
    const ensureImg = ctx.s3dEnsureTaskPointImage;
    if (ensureImg) {
      for (const f of features) {
        if (f.properties?.__featureType !== 'point') continue;
        const { w, h } = taskTpMarkerSize(f.properties.num);
        try { ensureImg(f.properties.__icon, f.properties.num, f.properties.__color, w, h); } catch (_) {}
      }
    }
    return { type: 'FeatureCollection', features };
  };
  // paint per-feature __color is used; opacity from prefs
  const mode = taskPrefs.mode3d === 'flat' ? 'flat' : 'volumes';
  if (mode === 'flat') {
    s3dClearTaskGroup();
    ctx.s3dSetData(ctx.S3D_TASK, mergedFC(false));
    try { if (ctx.map3d.getLayer('ogn-3d-task-fill')) ctx.map3d.setPaintProperty('ogn-3d-task-fill', 'fill-opacity', Math.max(0, taskPrefs.fillOpacity)); } catch(_) {}
    try { if (ctx.map3d.getLayer('ogn-3d-task-line')) ctx.map3d.setPaintProperty('ogn-3d-task-line', 'line-opacity', 0.9); } catch(_) {}
  } else {
    const canBuild = !!(ctx.s3dThree() && window.maplibregl?.MercatorCoordinate && ctx.s3dArrowLayer?.taskGroup);
    if (!canBuild) {
      task3dSyncSig = '';
      ctx.s3dSetData(ctx.S3D_TASK, mergedFC(false));
    } else {
      // Cylinders become Three.js volumes; legs/arrows/TP points keep the
      // flat dashed course + symbol layers (only cylinders carry volume).
      ctx.s3dSetData(ctx.S3D_TASK, mergedFC(true));
      s3dClearTaskGroup();
      ordered.forEach((item, idx) => s3dBuildTaskVolumes(item.entry.task, item.entry.id, idx));
    }
  }
  s3dUpdateTaskLabels();
}

// Competitions modal (Phase 1 MVP)
const competitionsModal = $('competitionsModal');
const btnCompetitions = $('btnCompetitions');
function openCompetitions(restoreFocus = false) {
  if (!competitionsModal || !competitionsModal.hidden) return;
  ctx.closeToolbarMenu(false);
  competitionsModal.hidden = false;
  btnCompetitions?.setAttribute('aria-expanded', 'true');
  renderSavedTasks();
  renderTaskSummary();
  renderCompetitionParticipants();
  syncTaskSettingsUI();
  loadSharedCompetitions();
  if (restoreFocus) $('competitionsClose')?.focus();
}
function closeCompetitions(restoreFocus = false) {
  if (!competitionsModal || competitionsModal.hidden) return;
  competitionsModal.hidden = true;
  btnCompetitions?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) btnCompetitions?.focus();
}
function toggleCompetitions(restoreFocus = false) {
  if (!competitionsModal) return;
  if (competitionsModal.hidden) openCompetitions(restoreFocus);
  else closeCompetitions(restoreFocus);
}
btnCompetitions?.addEventListener('click', e => { e.stopPropagation(); toggleCompetitions(true); });
$('competitionsClose')?.addEventListener('click', e => { e.stopPropagation(); closeCompetitions(true); });
competitionsModal?.addEventListener('click', e => e.stopPropagation());

function syncTaskSettingsUI() {
  const flat = $('taskModeFlat');
  const vol = $('taskModeVolumes');
  if (flat) { flat.classList.toggle('active', taskPrefs.mode3d === 'flat'); flat.setAttribute('aria-pressed', String(taskPrefs.mode3d === 'flat')); }
  if (vol) { vol.classList.toggle('active', taskPrefs.mode3d !== 'flat'); vol.setAttribute('aria-pressed', String(taskPrefs.mode3d !== 'flat')); }
  const op = $('taskOpacity');
  if (op) op.value = String(Math.round((taskPrefs.fillOpacity || 0.18) * 100));
  const lbl = $('taskShowLabels');
  if (lbl) lbl.checked = taskPrefs.showLabels !== false;
  const at3 = $('compAutoTop3');
  if (at3) at3.checked = compAutoTop3Enabled;
}
function syncActiveTaskDetails(task) {
  const box = $('taskImportMeta');
  if (!box || pendingTaskImport?.task) return;
  if (!task) { box.hidden = true; box.open = false; return; }
  box.hidden = false; // visible but collapsed by default
  const nameEl = $('taskNameInput');
  const dateEl = $('taskDateInput');
  const timeEl = $('taskTimeInput');
  const tzEl = $('taskTzInput');
  if (nameEl) nameEl.value = String(task.name || '');
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  task.tz = compTaskLocationTz(task) || task.tz || browserTz;
  let dateVal = String(task.date || '');
  let timeVal = taskTimeInputValue(task.sssTime);
  const epoch = Number(task.sssEpochMs);
  if (Number.isFinite(epoch)) {
    dateVal = compDateInZone(epoch, task.tz) || dateVal;
    timeVal = compTimeHm(epoch, task.tz) || timeVal;
  }
  if (dateEl) dateEl.value = dateVal;
  if (timeEl) timeEl.value = timeVal;
  if (tzEl) { tzEl.value = task.tz || browserTz; tzEl.readOnly = true; }
  syncSssLocalHint();
  const fmCfg = taskFlymasterConfig(task);
  const fmGroupEl = $('taskFlymasterGroup'), fmEnabledEl = $('taskFlymasterEnabled');
  if (fmGroupEl) fmGroupEl.value = fmCfg.group != null ? String(fmCfg.group) : '';
  if (fmEnabledEl) fmEnabledEl.checked = fmCfg.enabled;
  const adminGroupEl = $('flymasterAdminGroup');
  if (adminGroupEl && !adminGroupEl.value && fmCfg.group != null) adminGroupEl.value = String(fmCfg.group);
  syncFlymasterHint();
  const atCfg = taskAirtribuneConfig(task);
  const atGroupEl = $('taskAirtribuneGroup'), atEnabledEl = $('taskAirtribuneEnabled');
  if (atGroupEl) atGroupEl.value = atCfg.group != null ? String(atCfg.group) : '';
  if (atEnabledEl) atEnabledEl.checked = atCfg.enabled;
  const atAdminGroupEl = $('airtribuneAdminGroup');
  if (atAdminGroupEl && !atAdminGroupEl.value && atCfg.group != null) atAdminGroupEl.value = String(atCfg.group);
  syncAirtribuneHint();
  const hint = $('taskImportHint');
  if (hint) hint.textContent = 'Edit and save to update the active competition.';
}
function showTaskImportMeta(task, opts = {}) {
  pendingTaskImport = task ? { task, ...opts } : null;
  const box = $('taskImportMeta');
  if (box) { box.hidden = !task; if (task) box.open = true; }
  if (!task) { syncActiveTaskDetails(activeTask()); return; }
  const nameEl = $('taskNameInput');
  const dateEl = $('taskDateInput');
  const timeEl = $('taskTimeInput');
  const tzEl = $('taskTzInput');
  if (nameEl) nameEl.value = String(task.name || '');
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  task.tz = compTaskLocationTz(task) || browserTz;
  let dateVal = String(task.date || '');
  let timeVal = taskTimeInputValue(task.sssTime);
  const epoch = Number(task.sssEpochMs);
  if (Number.isFinite(epoch)) {
    dateVal = compDateInZone(epoch, task.tz) || dateVal;
    timeVal = compTimeHm(epoch, task.tz) || timeVal;
  }
  if (dateEl) dateEl.value = dateVal;
  if (timeEl) timeEl.value = timeVal;
  if (tzEl) { tzEl.value = task.tz || browserTz; tzEl.readOnly = true; }
  syncSssLocalHint();
  const fmCfg = taskFlymasterConfig(task);
  const fmGroupEl = $('taskFlymasterGroup'), fmEnabledEl = $('taskFlymasterEnabled');
  if (fmGroupEl) fmGroupEl.value = fmCfg.group != null ? String(fmCfg.group) : '';
  if (fmEnabledEl) fmEnabledEl.checked = fmCfg.enabled;
  syncFlymasterHint();
  const atCfg = taskAirtribuneConfig(task);
  const atGroupEl = $('taskAirtribuneGroup'), atEnabledEl = $('taskAirtribuneEnabled');
  if (atGroupEl) atGroupEl.value = atCfg.group != null ? String(atCfg.group) : '';
  if (atEnabledEl) atEnabledEl.checked = atCfg.enabled;
  syncAirtribuneHint();
  const hint = $('taskImportHint');
  const needs = taskRequiresMeta(task);
  const msgs = [];
  if (needs.nameMissing) msgs.push('Name is required.');
  if (needs.timeMissing) msgs.push('Date and SSS time are required if missing from the task file.');
  if (hint) hint.textContent = msgs.join(' ') || 'Review and save the task.';
}
function finalizeTaskImport() {
  const editingActive = !pendingTaskImport?.task && !!activeTask();
  const task = pendingTaskImport?.task || activeTask();
  if (!task) return;
  const importedEpoch = Number(task.sssEpochMs);
  const importedTime = taskTimeInputValue(task.sssTime);
  const importedDate = String(task.date || '').trim();
  task.name = String($('taskNameInput')?.value || task.name || '').trim().slice(0, 80);
  task.date = String($('taskDateInput')?.value || '').trim();
  task.sssTime = String($('taskTimeInput')?.value || '').trim();
  task.tz = compTaskLocationTz(task) || Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  // UTC-only time-of-day (Flymaster tasks): resolve the gate instant from the
  // date and keep the field in task-local time while it is unedited.
  if (task.sssTime === importedTime) {
    const gateUtc = Array.isArray(task.timeGatesUtc) ? task.timeGatesUtc[0] : null;
    const gateMs = gateUtc ? parseTaskDateTime(task.date, gateUtc).epochMs : null;
    if (Number.isFinite(gateMs)) {
      task.sssEpochMs = gateMs;
      task.sssTime = compTimeHm(gateMs, task.tz) || task.sssTime;
    }
  }
  const endInput = String($('taskEndTimeInput')?.value || '').trim();
  if (endInput) {
    const enteredEnd = readTaskEndInput(task);
    if (enteredEnd) task.endEpochMs = enteredEnd;
  }
  const fmEnabled = !!$('taskFlymasterEnabled')?.checked;
  const fmGroup = flymasterGroupFromInput($('taskFlymasterGroup')?.value);
  if (fmEnabled && fmGroup == null) {
    ctx.showToast('Flymaster group is required when the live feed is enabled.', 3600);
    $('taskFlymasterGroup')?.focus();
    return;
  }
  const prevFm = task.flymaster || {};
  task.flymaster = { enabled: fmEnabled && fmGroup != null, group: fmGroup,
    savedAtMs: fmEnabled && fmGroup != null ? (Number(prevFm.savedAtMs) || Date.now()) : null };
  const atEnabled = !!$('taskAirtribuneEnabled')?.checked;
  const atGroup = airtribuneRaceFromInput($('taskAirtribuneGroup')?.value);
  if (atEnabled && atGroup == null) {
    ctx.showToast('Airtribune race id is required when the live feed is enabled.', 3600);
    $('taskAirtribuneGroup')?.focus();
    return;
  }
  const prevAt = task.airtribune || {};
  task.airtribune = { enabled: atEnabled && atGroup != null, group: atGroup,
    savedAtMs: atEnabled && atGroup != null ? (Number(prevAt.savedAtMs) || Date.now()) : null,
    rosterOnly: !!prevAt.rosterOnly };
  // Keep the UTC instant from the file when the UI still shows its local time;
  // only recompute when the user actually changed the field. The date counts
  // too: editing only the date must move the epoch to the new day.
  task.sssEpochMs = (Number.isFinite(importedEpoch) && importedTime && task.sssTime === importedTime
    && task.date === importedDate)
    ? importedEpoch : taskLocalToEpochMs(task.date, task.sssTime, task.tz);
  // QR/XCTrack task files carry UTC time-of-day only; keep the originals for
  // epoch math, then store display-friendly HH:MM values on the task.
  const takeoffUtc = task.takeoffUtc || task.takeoff;
  for (const [key, field] of [['timeOpen', 'takeoffOpenMs'], ['timeClose', 'takeoffCloseMs']]) {
    const parsed = parseTaskDateTime(task.date, takeoffUtc?.[key]);
    if (parsed.epochMs != null) task[field] = parsed.epochMs;
  }
  const gatesUtc = task.timeGatesUtc || task.timeGates;
  task.timeGatesMs = (gatesUtc || []).map(g => parseTaskDateTime(task.date, g).epochMs).filter(Number.isFinite);
  // If the SSS field is still the auto-detected local time, let the file's
  // UTC gate win so the stored epoch and the displayed time stay in sync.
  if (task.sssTime === importedTime) repairTaskStartFromGate(task);
  const needs = taskRequiresMeta(task);
  if (needs.nameMissing) { ctx.showToast('Competition name is required.', 2600); $('taskNameInput')?.focus(); return; }
  if (needs.timeMissing) { ctx.showToast('Date and SSS time are required.', 2600); ($('taskDateInput')?.value ? $('taskTimeInput') : $('taskDateInput'))?.focus(); return; }
  task.sssTime = taskTimeInputValue(task.sssTime);
  if (task.takeoff) for (const k of ['timeOpen', 'timeClose']) if (task.takeoff[k]) task.takeoff[k] = taskTimeInputValue(task.takeoff[k]);
  task.timeGates = (task.timeGates || []).map(taskTimeInputValue);
  computeTaskMeta(task);
  if (pendingTaskImport?.task) {
    const id = (globalThis.crypto && typeof crypto.randomUUID === 'function') ? crypto.randomUUID() : `task${Date.now()}`;
    const entry = { id, name: task.name, task, enabled: true, visible: true, color: null };
    savedTasks.push(entry);
    activeTaskId = id;
    saveActiveTaskId();
    applyPrimaryOnlyVisibility();
    competitionPilotOverrides = normalizeCompOverrides(entry.pilotOverrides || { add: [], remove: [], retrieve: [] });
    saveSavedTasks();
    showTaskImportMeta(null);
    resetCompetitionParticipants();
    syncTaskLayer();
    renderSavedTasks();
    renderTaskSummary();
    const b = taskBounds(task);
    if (b?.isValid()) ctx.map.fitBounds(b.pad(0.15), { maxZoom: 13 });
    ctx.showToast(`Task "${task.name}" loaded.`, 2600);
    syncFlymasterConfig();
    syncAirtribuneConfig();
    const autoPubFeeder = task.flymaster?.enabled ? 'Flymaster' : (task.airtribune?.enabled ? 'Airtribune' : null);
    if (autoPubFeeder && !entry.serverId) {
      setTaskActionStatus(`Publishing task for ${autoPubFeeder}…`);
      publishActiveTask();
    }
    return;
  }
  const entry = getActiveTaskEntry();
  if (entry) { entry.name = task.name; entry.task = task; }
  saveSavedTasks();
  resetCompetitionParticipants();
  syncTaskLayer();
  renderTaskSummary();
  ctx.showToast('Competition details saved.', 1800);
  syncFlymasterConfig();
  syncAirtribuneConfig();
  const autoPubFeeder2 = task.flymaster?.enabled ? 'Flymaster' : (task.airtribune?.enabled ? 'Airtribune' : null);
  if (autoPubFeeder2 && !getActiveTaskEntry()?.serverId) {
    setTaskActionStatus(`Publishing task for ${autoPubFeeder2}…`);
    publishActiveTask();
  }
}

async function importTaskText(text, sourceName) {
  // parseTaskText is async (compressed XCTSKZ needs DecompressionStream);
  // awaiting it here is what both the file and Flymaster paths depend on.
  const task = await parseTaskText(text, sourceName);
  if (task.taskType === 'WAYPOINTS') ctx.showToast('Waypoint task imported — navigation only, no competition start.', 3400);
  const needs = taskRequiresMeta(task);
  if (needs.nameMissing || needs.timeMissing) {
    showTaskImportMeta(task);
    ctx.showToast('Please confirm task name, date and SSS time.', 2800);
  } else {
    pendingTaskImport = { task };
    showTaskImportMeta(task);
    finalizeTaskImport();
  }
}

async function loadFlymasterTaskList() {
  const hint = $('flymasterImportHint');
  const list = $('flymasterTaskList');
  if (!list) return;
  const group = flymasterGroupFromInput($('taskFlymasterGroup')?.value);
  if (group == null) { ctx.showToast('Enter a valid Flymaster group.', 2800); return; }
  if (hint) hint.textContent = 'Loading tasks…';
  try {
    const j = await fetch(`ogn-proxy.php?flymaster_tasks=1&group=${group}`, { cache: 'no-store' }).then(r => r.json());
    if (!j.ok || !Array.isArray(j.tasks)) throw new Error('bad response');
    if (!j.tasks.length) { if (hint) hint.textContent = 'No tasks published for this group yet.'; list.innerHTML = ''; return; }
    list.innerHTML = j.tasks.map(t => {
      const label = `${ctx.esc(t.date || '')} — ${ctx.esc(t.name || ('Task ' + t.id))} · ${t.distance_km != null ? t.distance_km.toFixed(2) + ' km' : '—'}`;
      return `<button type="button" class="comp-btn fm-task-btn" data-task-id="${t.id}" data-date="${ctx.esc(t.date || '')}" data-name="${ctx.esc(t.name || '')}" title="${label}">${label}</button>`;
    }).join('');
    const listEl = $('flymasterTaskList');
    if (listEl) listEl.dataset.compName = String(j.name || '');
    if (hint) hint.textContent = `${j.name ? j.name + ' — ' : ''}${j.tasks.length} task(s) in group ${group}. Select one to import.`;
  } catch (err) {
    console.warn('Flymaster task list failed', err);
    if (hint) hint.textContent = 'Could not load Flymaster tasks. Check the group and try again.';
    list.innerHTML = '';
  }
}

$('btnFlymasterList')?.addEventListener('click', loadFlymasterTaskList);
$('flymasterTaskList')?.addEventListener('click', async e => {
  const btn = e.target.closest('.fm-task-btn');
  if (!btn) return;
  const id = Number(btn.dataset.taskId);
  const group = flymasterGroupFromInput($('taskFlymasterGroup')?.value);
  if (!Number.isFinite(id) || group == null) return;
  const hint = $('flymasterImportHint');
  if (hint) hint.textContent = `Importing task ${id}…`;
  try {
    const j = await fetch(`ogn-proxy.php?flymaster_task=1&group=${group}&task_id=${id}`, { cache: 'no-store' }).then(r => r.json());
    if (!j.ok || typeof j.text !== 'string') throw new Error('bad response');
    await importTaskText(j.text, `flymaster-${id}.xctsk`);
    // Carry the group and competition name into the import form.
    const g = $('taskFlymasterGroup');
    if (g) g.value = String(group);
    // The Flymaster task text has UTC gates but no date: prefill the date the
    // task list already knows so the SSS field can show task-local time.
    const dateEl = $('taskDateInput');
    if (dateEl && !dateEl.value && btn.dataset.date) {
      dateEl.value = btn.dataset.date;
      dateEl.dispatchEvent(new Event('input', { bubbles: true }));
      refreshTaskImportHint();
    }
    const compName = $('flymasterTaskList')?.dataset.compName || '';
    const taskName = $('taskNameInput');
    if (compName && taskName) taskName.value = `${compName} — ${btn.dataset.name || ('Task ' + id)}`.slice(0, 80);
    ctx.showToast(`Flymaster task ${id} imported.`, 2800);
  } catch (err) {
    console.warn('Flymaster task import failed', err);
    ctx.showToast('Could not import that Flymaster task.', 3200);
    if (hint) hint.textContent = 'Import failed. Try another task.';
  }
});

async function loadAirtribuneTask() {
  const hint = $('airtribuneImportHint');
  const race = airtribuneRaceFromInput($('taskAirtribuneGroup')?.value);
  if (race == null) { ctx.showToast('Enter an Airtribune race id first.', 2800); $('taskAirtribuneGroup')?.focus(); return; }
  if (hint) hint.textContent = `Fetching race ${race} from Airtribune…`;
  try {
    const j = await fetch(`ogn-proxy.php?airtribune_task=1&race=${race}`, { cache: 'no-store' }).then(r => r.json());
    if (!j.ok || typeof j.text !== 'string') throw new Error('bad response');
    // Carry the race id (and the enabled feed) into the import, so the saved
    // task is Airtribune-fed from the start.
    const g = $('taskAirtribuneGroup');
    if (g) g.value = String(race);
    const en = $('taskAirtribuneEnabled');
    if (en) en.checked = true;
    const prevTask = activeTask();
    await importTaskText(j.text, `airtribune-${race}.xctsk`);
    // showTaskImportMeta repopulates the panel fields from the parsed task
    // (which carries no airtribune block), so restore the race + enabled
    // switch afterwards; when finalize already saved the task (a new active
    // task appeared), patch the created entry directly — the meta-form path
    // instead reads the restored fields on Save.
    if (g) g.value = String(race);
    if (en) en.checked = true;
    const created = activeTask();
    if (created && created !== prevTask) {
      created.airtribune = { enabled: true, group: race, savedAtMs: Date.now(), rosterOnly: !!created.airtribune?.rosterOnly };
      saveSavedTasks();
      syncAirtribuneConfig();
    }
    if (hint) hint.textContent = '';
    ctx.showToast(`Airtribune race ${race} imported.`, 2800);
  } catch (err) {
    console.warn('Airtribune task import failed', err);
    ctx.showToast('Could not import that Airtribune task.', 3200);
    if (hint) hint.textContent = 'Import failed. Check the race id and try again.';
  }
}
$('btnAirtribuneTaskLoad')?.addEventListener('click', () => { loadAirtribuneTask(); });

$('btnTaskImport')?.addEventListener('click', () => $('taskFile')?.click());
$('taskFile')?.addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { ctx.showToast(`"${file.name}" is too large.`, 3200); e.target.value = ''; return; }
  try {
    const text = await file.text();
    await importTaskText(text, file.name);
  } catch (err) {
    console.warn('Task import failed', err);
    ctx.showToast('Could not parse task file. Use a valid XCTrack .xctsk/.json task.', 3600);
  }
  e.target.value = '';
});
$('btnTaskSave')?.addEventListener('click', finalizeTaskImport);
// Rules auto-apply on change (no separate Apply click): selects/numbers/time
// fire change on commit; applyTaskRulesFromUI persists + restarts detection.
for (const id of ['taskDirSelect','taskStartModeSelect','taskWindowHoursInput','taskBeforeMinInput','taskEndTimeInput','taskEssSelect','taskGoalSelect']) {
  $(id)?.addEventListener('change', () => { if (activeTask()) applyTaskRulesFromUI(); });
}
$('taskTpList')?.addEventListener('click', e => {
  const row = e.target.closest('[data-task-tp]');
  if (!row) return;
  const task = activeTask(); if (!task) return;
  const idx = parseInt(row.dataset.taskTp, 10);
  const tp = task.turnpoints?.[idx];
  if (!tp || !Number.isFinite(tp.lat) || !Number.isFinite(tp.lon)) return;
  ctx.map.setView([tp.lat, tp.lon], Math.max(ctx.map.getZoom(), 13), { animate: true });
});
$('btnTaskCancelImport')?.addEventListener('click', () => { showTaskImportMeta(null); });
$('btnTaskZoom')?.addEventListener('click', () => {
  const task = activeTask();
  const b = taskBounds(task);
  if (!b?.isValid()) return;
  closeCompetitions(false);
  ctx.revealMapForListAction?.();
  ctx.map.fitBounds(b.pad(0.15), { maxZoom: 13 });
  // Same paused-3D re-frame as startCompReplay (list-mode start in 3D view).
  if (ctx.map3dActive && ctx.map3dPaused) {
    setTimeout(() => ctx.map.fitBounds(b.pad(0.15), { maxZoom: 13 }), 320);
  }
});
$('btnTaskClear')?.addEventListener('click', () => {
  if (!confirm('Clear the active task from the map? Saved tasks are kept.')) return;
  const prevPrimaryId = activeTaskId;
  activeTaskId = null;
  saveActiveTaskId();
  competitionPilotOverrides = { add: [], remove: [], retrieve: [] };
  compDetailAddr = null;
  resetCompetitionParticipants(prevPrimaryId);
  syncTaskLayer();
  ctx.showToast('Task cleared from map.', 2000);
  syncFlymasterConfig();
  syncAirtribuneConfig();
});
$('btnTaskDownload')?.addEventListener('click', downloadActiveTask);
$('btnTaskQr')?.addEventListener('click', async () => {
  const url = activeTaskShareUrl();
  if (!url) { ctx.showToast('Publish the task first to get a share link.', 2600); return; }
  if (navigator.share) { try { await navigator.share({ title: activeTask()?.name || 'Competition task', url }); } catch (_) {} }
  else { try { await navigator.clipboard.writeText(url); ctx.showToast('Task link copied.', 2000); } catch (_) { prompt('Copy task link:', url); } }
});
$('btnTaskPublish')?.addEventListener('click', () => { publishActiveTask(); });
$('btnTaskRefreshShared')?.addEventListener('click', () => { loadSharedCompetitions(); });
// Paste-a-link loader for installed PWAs: iOS never routes links into the
// home-screen app (they open Safari), so the user pastes the shared/replay
// URL (or bare task ID) here instead. Navigating to the canonical
// in-origin URL makes boot apply ?task= + replay hash exactly like a cold
// browser open.
function parseSharedTaskLinkInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s, location.href);
    const id = u.searchParams.get('task') || (u.hash.match(/(?:^#|&)task=([^&]+)/) || [])[1] || null;
    const bare = !id ? (s.match(/[0-9a-f]{16}/i) || [])[0] : null;
    const taskId = id ? decodeURIComponent(id) : bare;
    return taskId ? { id: taskId, hash: u.hash || '' } : null;
  } catch (_) {
    const bare2 = (s.match(/[0-9a-f]{16}/i) || [])[0];
    return bare2 ? { id: bare2.toLowerCase(), hash: '' } : null;
  }
}
function loadSharedTaskFromInput() {
  const input = $('sharedTaskLinkInput');
  const parsed = parseSharedTaskLinkInput(input?.value);
  if (!parsed) { ctx.showToast('Paste a shared task link or ID first.', 2600); input?.focus(); return; }
  const hash = parsed.hash && parsed.hash.startsWith('#') ? parsed.hash : '';
  window.location.href = `${location.origin}${location.pathname}?task=${encodeURIComponent(parsed.id)}${hash}`;
}
$('btnSharedTaskLoad')?.addEventListener('click', loadSharedTaskFromInput);
$('sharedTaskLinkInput')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); loadSharedTaskFromInput(); } });

// Standings tiers: goal (earliest finish) > ESS (earliest ESS crossing) >
// everyone else by the furthest distance covered. bestMadeKm is a high-water
// mark, so flying back away from goal cannot demote a pilot.
function compGoalReached(p, task) {
  if (!p) return false;
  if (String(p.status || '') === 'goal' || Number(p.finishedAtMs) > 0) return true;
  const goalIndex = Number.isInteger(task?.goalIndex) ? task.goalIndex : null;
  const reached = Number(p.tpIndexReached);
  return goalIndex !== null && Number.isFinite(reached) && reached >= goalIndex;
}
function compEssReached(p) {
  if (!p) return false;
  if (Number(p.essAtMs) > 0) return true;
  if (p.essIdx == null) return false;
  const reached = Number(p.tpIndexReached), essIdx = Number(p.essIdx);
  return Number.isFinite(reached) && Number.isFinite(essIdx) && reached >= essIdx;
}
// Server-seeded results may carry a synthetic address as the name (older
// builds did for every Flymaster pilot), and Flymaster device-form
// pilot_list frames carry a bare-number profile name ("1177"). Prefer a
// real name and fall back to the live aircraft's over-the-air display name
// before showing an address.
function compAddressLike(value) {
  return /^((?:fly|air)\d+_[a-z0-9]+x|[0-9a-f]{6}|\d+|unknown)$/i.test(String(value || ''));
}
// Persistent best-known pilot names (address -> name). A real name is stored
// once seen and only replaced by another real name; an address-like fallback
// never overwrites it, so an offline pilot keeps the name from an earlier
// session instead of dropping back to the ID.
const COMP_NAMES_STORAGE_KEY = 'ogn_comp_names_v1';
let compKnownNames = null;
function compLoadKnownNames() {
  if (compKnownNames) return compKnownNames;
  try { compKnownNames = JSON.parse(localStorage.getItem(COMP_NAMES_STORAGE_KEY) || '{}') || {}; }
  catch (_) { compKnownNames = {}; }
  return compKnownNames;
}
function compKnownName(address) {
  const addr = compAddr(address);
  if (!addr) return '';
  const name = compLoadKnownNames()[addr];
  return (name && !compAddressLike(name)) ? String(name) : '';
}
function compRememberName(address, name) {
  const addr = compAddr(address);
  const clean = String(name || '').trim();
  if (!addr || !clean || compAddressLike(clean)) return '';
  const names = compLoadKnownNames();
  if (names[addr] !== clean) {
    names[addr] = clean;
    try { localStorage.setItem(COMP_NAMES_STORAGE_KEY, JSON.stringify(names)); } catch (_) {}
  }
  return clean;
}
// Name from the task's cached server results (the authoritative standings).
function compResultNameFor(address) {
  const addr = compAddr(address);
  if (!addr) return '';
  const seenEntries = new Set();
  const entries = [getActiveTaskEntry(), ...visibleTaskEntries()].filter(e => e && !seenEntries.has(e.id) && seenEntries.add(e.id));
  for (const entry of entries) {
    const rows = entry.cachedResults?.rows;
    if (!Array.isArray(rows)) continue;
    for (const r of rows) {
      if (compAddr(r?.address) !== addr) continue;
      const name = String(r?.name || '').trim();
      if (name && !compAddressLike(name)) return name;
    }
  }
  return '';
}
// First real name wins and is remembered; stored names are the fallback of
// last resort so a known pilot never shows as an address.
function compBestName(address, ...candidates) {
  const addr = compAddr(address);
  for (const c of candidates) {
    const clean = String(c || '').trim();
    if (clean && !compAddressLike(clean)) return compRememberName(addr, clean);
  }
  return compKnownName(addr) || (addr ? addr.toUpperCase() : '');
}
function compDisplayName(m) {
  const p = m?.participant;
  const live = ctx.findAircraftByAddress(m.address);
  return compBestName(m.address,
    p?.name,
    compResultNameFor(m.address),
    live ? ctx.displayName(live) : '');
}
// Real pilot name for an address from comp state (participant records across
// tasks, cached server results, remembered names), or '' when none is known.
// Address-like values (synthetic ids, hex, "Unknown") never count as names.
// Used by replay.js focus labels (G.compNameForAddress): an offline
// Airtribune/Flymaster pilot has no live aircraft for displayName() to find.
export function compNameForAddress(address) {
  const addr = compAddr(address);
  if (!addr) return '';
  const candidates = [];
  const seenEntries = new Set();
  for (const entry of [getActiveTaskEntry(), ...visibleTaskEntries()]) {
    if (!entry || seenEntries.has(entry.id)) continue;
    seenEntries.add(entry.id);
    const p = participantsFor(entry.id, 'live').get(addr) || participantsFor(entry.id, 'replay').get(addr);
    if (p?.name) candidates.push(p.name);
  }
  candidates.push(compResultNameFor(addr));
  const name = compBestName(addr, ...candidates);
  return name && !compAddressLike(name) ? name : '';
}

function competitionListMembers(entry, partsOverride) {
  const ent = entry || getActiveTaskEntry();
  const task = ent?.task;
  if (!task) return [];
  if (compTaskCtx !== ent.id) return withCompTask(ent.id, () => competitionListMembers(ent, partsOverride));
  // Sidebar replay freeze passes the pre-replay copy; scoring/Top-10 use the
  // live map.
  const parts = partsOverride || participantsFor(undefined, 'live');
  const seen = new Set();
  const out = [];
  const push = (address, flagged) => {
    const addr = compAddr(address);
    if (!addr || seen.has(addr) || compIsRemoved(addr)) return;
    seen.add(addr);
    out.push({ address: addr, participant: parts.get(addr) || null, flagged });
  };
  // Curated (flagged) and auto-detected pilots share one list, ordered by live
  // competition standing with the same keys as the panel leaderboard.
  for (const addr of (overridesFor().add || [])) push(addr, true);
  for (const addr of parts.keys()) push(addr, compOverrideHas(overridesFor().add, addr));
  // Sort comparators call this O(n log n) times per rebuild; cache names for
  // one pass (compDisplayName can scan cached results + the live list).
  const nameMemo = new Map();
  const nameOf = (m) => {
    let n = nameMemo.get(m.address);
    if (n === undefined) { n = compDisplayName(m); nameMemo.set(m.address, n); }
    return n;
  };
  const validStarter = m => {
    const p = m.participant;
    if (!p) return false;
    if (p.status === 'goal' || p.status === 'landed') return true;
    return !!p.startedAtMs;
  };
  out.sort((a, b) => {
    const pa = a.participant || {}, pb = b.participant || {};
    const ga = compGoalReached(pa, task), gb = compGoalReached(pb, task);
    if (ga !== gb) return ga ? -1 : 1;
    if (ga && gb) {
      const df = (Number(pa.finishedAtMs) || 0) - (Number(pb.finishedAtMs) || 0);
      if (df) return df;
    }
    const ea = compEssReached(pa), eb = compEssReached(pb);
    if (ea !== eb) return ea ? -1 : 1;
    if (ea && eb) {
      const de = (Number(pa.essAtMs) || 0) - (Number(pb.essAtMs) || 0);
      if (de) return de;
    }
    // Flagged-but-not-started pilots rank below every valid starter.
    const va = validStarter(a), vb = validStarter(b);
    if (va !== vb) return va ? -1 : 1;
    const dm = (Number(pb.bestMadeKm) || 0) - (Number(pa.bestMadeKm) || 0);
    if (Math.abs(dm) > 0.01) return dm;
    const dt = (pa.startedAtMs || pa.armedAtMs || 0) - (pb.startedAtMs || pb.armedAtMs || 0);
    if (dt) return dt;
    return nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base', numeric: true });
  });
  // Starters always list; flagged (🏁/roster-added) pilots list even while
  // armed so the added list is visible before their start is credited.
  return out.filter(m => validStarter(m) || m.flagged);
}

// Rank + distance-to-goal progress for the Competition sidebar cards. The bar
// fills with km made of the task total, so the unfilled part is what's still
// left to goal; made/total is printed underneath the other card metrics.
// Per-pilot turnpoint info from the sequential progress model. The bar marks
// are placed at each TP's edge-to-edge distance fraction along the scored
// route; the pillboxes below repeat the same states in a compact legend.
// Progress-bar notch names are functional, not the XCTrack waypoint names:
// SSS, TP1, TP2 …, ESS, Goal. Map diamond numbering is left untouched.
function compTpNotchLabels(task, startIdx, goalIdx) {
  const tps = task?.turnpoints || [];
  const essIdx = Number.isInteger(task?.essIndex) ? task.essIndex : -1;
  const out = new Map();
  let tpNum = 0;
  for (let i = startIdx; i <= goalIdx && i < tps.length; i++) {
    if (i === startIdx) out.set(i, 'SSS');
    else if (i === goalIdx) out.set(i, 'Goal');
    else if (i === essIdx && i !== goalIdx) out.set(i, 'ESS');
    else out.set(i, `TP${++tpNum}`);
  }
  return out;
}

function compTpInfo(p, task) {
  const tps = task?.turnpoints || [];
  if (tps.length < 2) return [];
  const sss = taskSssTurnpoint(task);
  const startIdx = Number.isInteger(p?.startIdx) ? p.startIdx : (sss?.index ?? 0);
  const goalIdx = Number.isInteger(p?.goalIdx) ? p.goalIdx
    : (Number.isInteger(task?.goalIndex) ? task.goalIndex
      : (Number.isInteger(task?.essIndex) ? task.essIndex : tps.length - 1));
  const notchLabels = compTpNotchLabels(task, startIdx, goalIdx);
  const reachedIdx = Number.isFinite(Number(p?.tpIndexReached)) ? Number(p.tpIndexReached) : startIdx;
  const nextIdx = Number.isInteger(p?.nextIdx) ? p.nextIdx : Math.min(goalIdx, reachedIdx + 1);
  const hits = p?.tpReachedAtMs || {};
  // Cumulative edge-to-edge distance from SSS to each TP (same basis as scoringKm).
  const cumulative = new Map([[startIdx, 0]]);
  let dist = 0;
  for (const leg of (task?.legs || [])) {
    if (leg.from < startIdx || leg.to > goalIdx) continue;
    dist += Number(leg.distKm) || 0;
    cumulative.set(leg.to, dist);
  }
  // Ticks sit on the goal-distance basis (scoringKm + ESS→goal slice):
  // ESS tick at ~97%, GOAL at 100%, matching the card figures.
  const totalKm = Math.max(0.001, (Number(task?.scoringKm) || 0) + taskEssGoalSliceKm(task) || dist || 1);
  const span = Math.max(1, goalIdx - startIdx);
  const out = [];
  for (let i = startIdx; i <= goalIdx && i < tps.length; i++) {
    const hit = hits[i];
    const state = (hit || i <= reachedIdx) ? ' reached' : (i === nextIdx ? ' next' : '');
    const when = hit ? new Date(hit).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const label = notchLabels.get(i) || `TP${i}`;
    const tip = `${ctx.esc(label)}${when ? ` · ${when}` : (state === ' next' ? ' · next' : '')}`;
    const frac = cumulative.has(i) ? (cumulative.get(i) / totalKm)
      : (i === goalIdx ? 1 : (i - startIdx) / span);
    const pct = Math.max(0, Math.min(100, Math.round(frac * 100)));
    out.push({ label: ctx.esc(label), pct, state, tip });
  }
  return out;
}

// Current live leaderboard top N, using the same standings order as the
// Competition sidebar. The app mirrors these addresses into selectedTracks.
export function competitionTopAddresses(n = 3) {
  if (!activeTask()) return [];
  const seen = new Set();
  const out = [];
  for (const m of competitionListMembers()) {
    const a = ctx.findAircraftByAddress(m.address);
    if (!a || seen.has(a.address)) continue;
    seen.add(a.address);
    out.push(a.address);
    if (out.length >= n) break;
  }
  return out;
}
// A participant record's landed verdict: status landed, or a recorded landing
// time. `landedAtMs` may be absent/null (Number(null) is 0, so never coerce a
// bare null through Number()).
function compParticipantLanded(p) {
  if (!p) return false;
  if (p.status === 'landed') return true;
  return p.landedAtMs != null && Number.isFinite(Number(p.landedAtMs));
}

// Participant-record landed verdict for one address, for the cinematic tour's
// manual subject: a parked pilot whose last packet still looks airborne hands
// the camera on exactly like the ranked list does.
export function competitionPilotLanded(address) {
  if (!address || !activeTask()) return false;
  const key = compAddr(address);
  if (!key) return false;
  const m = competitionListMembers().find(x => x.address === key);
  return compParticipantLanded(m?.participant);
}

// Standings-ordered addresses of pilots still flying, for the cinematic tour:
// a pilot whose participant record says landed (landedAtMs, or status landed)
// is skipped even while their last packet still looks fast/airborne. Goal
// finishers still airborne stay in.
export function competitionTourAddresses(n = 80) {
  if (!activeTask()) return [];
  const seen = new Set();
  const out = [];
  for (const m of competitionListMembers()) {
    if (compParticipantLanded(m.participant)) continue;
    const a = ctx.findAircraftByAddress(m.address);
    if (!a || seen.has(a.address)) continue;
    seen.add(a.address);
    out.push(a.address);
    if (out.length >= n) break;
  }
  return out;
}
// Standings-ordered participant addresses with NO liveness or landed
// requirement: the replay tour matches these against the replay slice's own
// points, where findAircraftByAddress (live NOW) and the participant's final
// landed record say nothing about who was flying at the replayed moment. A
// finished race otherwise ranks every replay point equally and the camera
// films arbitrary pilots (retrieve drivers included).
export function competitionRankedAddresses(n = 80) {
  if (!activeTask()) return [];
  const seen = new Set();
  const out = [];
  for (const m of competitionListMembers()) {
    const key = m.address;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= n) break;
  }
  return out;
}
// Auto-selection hysteresis: the leaderboard stays exact, but the three
// auto-selected tracks do not flicker when pilots are circling in a gaggle.
const AUTO_TOP_MARGIN_KM = 0.15;
const AUTO_TOP_HOLD_MS = 20000;
let autoTopScheduled = false;
let autoTopStable = [];
let autoTopSeedEpoch = 0;
let autoTopSeenSeedEpoch = -1;
let autoTopPendingKey = '';
let autoTopPendingSinceMs = 0;
let autoTopTaskKey = '';
let autoTopSuppressed = false;
// Persistent Display-section switch (separate from the session suppression
// above): when off, auto-selection never runs and previously auto-selected
// tracks are removed (manual selections untouched) across reloads/tasks.
let compAutoTop3Enabled = true;
try { compAutoTop3Enabled = localStorage.getItem('ogn_comp_auto_top3') !== '0'; } catch (_) {}

function stabilizedAutoTopAddresses(n = 3) {
  // Only live pilots can be auto-selected (armed flagged pilots may not be
  // transmitting yet — selecting them draws nothing and blocks the top 3).
  const members = competitionListMembers().filter(m => ctx.findAircraftByAddress(m.address));
  const result = members.slice(0, n).map(m => m.address);
  const last = result[n - 1];
  const outsider = members[n];
  // A currently selected pilot that slipped one place stays selected while it
  // is within MARGIN of the last selected pilot — the usual gaggle case.
  if (last && outsider && autoTopStable.includes(outsider.address)) {
    const a = Number(outsider.participant?.bestMadeKm) || 0;
    const b = Number(members[n - 1].participant?.bestMadeKm) || 0;
    if (b - a <= AUTO_TOP_MARGIN_KM) result[n - 1] = outsider.address;
  }
  return result;
}
// Once a task has ended its standings are final: stop driving the live top-3
// selection. Manual selections are untouched — syncAutoTracks([]) removes only
// addresses it previously auto-selected.
function autoTopTaskEnded(task) {
  if (!task) return true;
  const win = taskStartWindowMs(task);
  const deadline = Number(taskEndMs(task));
  const end = Math.max(Number.isFinite(deadline) ? deadline : 0, win?.end || 0);
  return end > 0 && Date.now() > end;
}
// Before the start window opens no valid start exists yet: keep the
// auto-selection off (mirror of autoTopTaskEnded). Elapsed-time tasks have
// no common-clock window (null) and stay ungated, as do dateless tasks.
function autoTopTaskNotStarted(task) {
  if (!task) return false;
  const win = taskStartWindowMs(task);
  return !!win && Date.now() < win.start;
}

// Called on explicit unselect-all: suppress auto-selection until the task
// changes or the page reloads (see scheduleAutoTopSync).
export function suppressAutoTopSync() {
  autoTopSuppressed = true;
}
function viewportOutsideActiveTask(task) {
  if (!task) return false;
  const tb = activeTaskBounds();
  if (!tb) return false;
  const m = ctx?.map;
  if (!m || typeof m.getBounds !== 'function') return false;
  const b = m.getBounds();
  if (!b || typeof b.getSouth !== 'function') return false;
  // No intersection between viewport and task area (small pad).
  return b.getNorth() < tb.south - 0.2 || b.getSouth() > tb.north + 0.2 || b.getEast() < tb.west - 0.2 || b.getWest() > tb.east + 0.2;
}
function scheduleAutoTopSync() {
  if (typeof ctx.syncAutoTracks !== 'function' || autoTopScheduled) return;
  autoTopScheduled = true;
  // Defer so toggleSelection -> render() -> evaluateCompetitionStarts() cannot
  // recurse back into the sync within the same tick.
  setTimeout(() => {
    autoTopScheduled = false;
    try {
      const task = activeTask();
      // Fresh seed landed: adopt its standings immediately instead of
      // holding the pre-seed (armed/arbitrary) selection for AUTO_TOP_HOLD_MS.
      if (autoTopSeedEpoch !== autoTopSeenSeedEpoch) {
        autoTopSeenSeedEpoch = autoTopSeedEpoch;
        autoTopStable = []; autoTopPendingKey = ''; autoTopPendingSinceMs = 0;
      }
      const taskKey = task ? [task.name, task.sssEpochMs, task.scoringKm].join('|') : '';
      if (taskKey !== autoTopTaskKey) {
        autoTopTaskKey = taskKey;
        autoTopStable = []; autoTopPendingKey = ''; autoTopPendingSinceMs = 0; autoTopSuppressed = false;
      }
      if (autoTopTaskEnded(task)) {
        autoTopStable = []; autoTopPendingKey = '';
        ctx.syncAutoTracks([]);
        return;
      }
      if (autoTopTaskNotStarted(task)) {
        autoTopStable = []; autoTopPendingKey = '';
        ctx.syncAutoTracks([]);
        return;
      }
      if (viewportOutsideActiveTask(task)) {
        autoTopStable = []; autoTopPendingKey = ''; autoTopPendingSinceMs = 0;
        ctx.syncAutoTracks([]);
        return;
      }
      // Gate before the standings sort: with the Display switch off (or after
      // unselect-all) the full top-3 computation ran several times a second
      // during replay for nothing.
      if (!compAutoTop3Enabled || autoTopSuppressed) { ctx.syncAutoTracks([]); return; }
      const desired = stabilizedAutoTopAddresses(3);
      const key = [...desired].sort().join('|');
      // syncAutoTracks stays idempotent and runs every tick: it re-adds a
      // top-3 pilot the user manually unselected (existing behaviour).
      if (key === [...autoTopStable].sort().join('|')) {
        autoTopPendingKey = '';
        ctx.syncAutoTracks(autoTopStable);
        return;
      }
      if (autoTopStable.length) {
        if (key !== autoTopPendingKey) {
          autoTopPendingKey = key; autoTopPendingSinceMs = Date.now();
          ctx.syncAutoTracks(autoTopStable);
          return;
        }
        if (Date.now() - autoTopPendingSinceMs < AUTO_TOP_HOLD_MS) {
          ctx.syncAutoTracks(autoTopStable);
          return;
        }
      }
      autoTopStable = desired.slice();
      autoTopPendingKey = ''; autoTopPendingSinceMs = 0;
      ctx.syncAutoTracks(autoTopStable);
    } catch (_) {}
  }, 0);
}
function compRankHtml(rank, participant = null, task = null) {
  // Plain text, no pillbox: the callsign flex gap handles spacing to the name.
  return `#${rank}` + (compGoalReached(participant, task) ? ' GOAL' : '') + ' ';
}
// Gap to the leaderboard leader, XCstats-style: finish-time gap when both
// pilots have finished (or both reached ESS), otherwise distance behind the
// leader's best distance. Returns '' for the leader / when unknown.
function compGapToLeaderHtml(rank, p, leader) {
  if (rank <= 1 || !p || !leader || leader === p) return '';
  const task = activeTask();
  // Compact gap format with the unit at the back so the magnitude is
  // never ambiguous: +40s / +3:22m / +1:30h (seconds dropped in the
  // hours form). Only applied to plausible diffs (<24 h) — a seconds/ms
  // unit mix in seeded state otherwise renders as a five-figure hour
  // count (session bug 2026-12-15).
  const fmtGap = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const pad = n => String(n).padStart(2, '0');
    const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
    return hh > 0 ? `+${hh}:${pad(mm)}h` : (mm > 0 ? `+${mm}:${pad(ss)}m` : `+${ss}s`);
  };
  const plausibleGapMs = (a, b) => {
    const d = Number(a) - Number(b);
    return Number.isFinite(d) && d > 0 && d < 24 * 3600 * 1000 ? d : null;
  };
  let txt = '', tip = '';
  const finGap = (compGoalReached(p, task) && compGoalReached(leader, task))
    ? plausibleGapMs(p.finishedAtMs, leader.finishedAtMs) : null;
  const essGap = (!finGap && compEssReached(p) && compEssReached(leader))
    ? plausibleGapMs(p.essAtMs, leader.essAtMs) : null;
  if (finGap != null || essGap != null) {
    txt = fmtGap(finGap ?? essGap);
    tip = 'Behind leader at ESS';
  } else {
    // Distance behind the leader is measured to the GOAL when the leader
    // has made goal (their bestMadeKm in some seeds is still on the
    // SSS→ESS basis) — an ESS-only pilot then shows the ESS→goal slice
    // as still behind, not zero.
    const leaderKm = compGoalReached(leader, task)
      ? Math.max(Number(leader.bestMadeKm) || 0, (Number(leader.totalKm) || 0) + taskEssGoalSliceKm(task))
      : (Number(leader.bestMadeKm) || 0);
    const dKm = leaderKm - (Number(p.bestMadeKm) || 0);
    if (dKm > 0.05) { txt = `-${dKm.toFixed(1)} km`; tip = 'Distance behind leader'; }
  }
  return txt ? `<span class="comp-gap" title="${ctx.esc(tip)}">${ctx.esc(txt)}</span>` : '';
}
function compCardStatsHtml(rank, p, leader = null, aircraft = null, task = null) {
  const total = Math.max(0, Number(p?.totalKm) || 0);
  // Show the same high-water mark the sidebar sorts by: current madeKm can
  // drop when a pilot turns away from the course, while the rank does not.
  const made = Math.max(0, Number(p?.bestMadeKm) || 0);
  // Denominator is the distance up to GOAL tagging (scoringKm + ESS→goal
  // slice), not SSS→ESS: an ESS finisher reads 50.7/52.3/1.6 and only a
  // goal-maker reads 52.3/52.3/0 — while their time still stops at ESS.
  // Unscored/armed records (roster placeholders before their first started
  // tick) carry no totalKm: fall back to the task distance so the card still
  // reads made / total / remaining instead of a lone "0.0 km".
  const taskTotal = Math.max(0, Number((task || activeTask())?.scoringKm) || 0);
  const effTotal = Math.max((total > 0 ? total : taskTotal) + taskEssGoalSliceKm(task || activeTask()), made);
  const pct = effTotal > 0 ? Math.max(0, Math.min(100, Math.round(made / effTotal * 100))) : 0;
  // Third figure: distance still to goal on the same best-made basis, so the
  // three numbers always add up (made / total / remaining).
  const remaining = Math.max(0, effTotal - made);
  const label = effTotal > 0 ? `${made.toFixed(1)} / ${effTotal.toFixed(1)} / ${remaining.toFixed(1)} km` : `${made.toFixed(1)} km`;
  // No climb readout here (removed Dec 16 2026): the meta line above already
  // shows packet speed · climb; this row is progress + km + gap + avg only.
  const avg = Number(p?.avgKmh);
  const avgTxt = (p?.avgKmh != null && p?.avgKmh !== '' && Number.isFinite(avg)) ? `${avg.toFixed(0)} km/h` : '—';
  const tpInfo = compTpInfo(p, task || activeTask());
  const marks = tpInfo.map(t => `<span class="comp-tp-mark${t.state}" style="left:${t.pct}%" data-num="${t.label}" title="${t.tip}"></span>`).join('');
  return `<span class="comp-card-stats${tpInfo.length > 5 ? ' comp-tp-dense' : ''}" title="Rank ${rank} · best ${made.toFixed(1)}/${effTotal.toFixed(1)} km · avg ${avgTxt}">`
    + `<span class="comp-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Distance to goal">`
    + `<span class="comp-progress-fill" style="width:${pct}%"></span>${marks}</span>`
    + `<span class="comp-km">${ctx.esc(label)}</span>`
    + compGapToLeaderHtml(rank, p, leader)

    + `<span class="comp-avg" title="Average speed from start">${ctx.esc(avgTxt)}</span></span>`;
}

// Small floating clock on the map, visible only while the active task area is
// in view. Counts down to SSS, then counts up from it.
function fmtCompClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = n => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}
// Compact top-10 standings panel during replay: reuses the live standings
// order (participants are rescored per replay tick, reset on backward scrub).
let compTop10LastMs = 0;
let compTop10Sig = '';
let compTop10Bound = false;
let compTop10Collapsed = false;
try { compTop10Collapsed = localStorage.getItem('ogn_competition_top10_collapsed') === '1'; } catch (_) {}
let compTop10LauncherControl = null;
function expandCompTop10() {
  compTop10Collapsed = false;
  try { localStorage.setItem('ogn_competition_top10_collapsed', '0'); } catch (_) {}
  const toggle = $('compTop10Toggle');
  if (toggle) { toggle.textContent = '▾'; toggle.setAttribute('aria-expanded', 'true'); toggle.setAttribute('aria-label', 'Collapse top-10 panel'); }
  compTop10Sig = '';
  compTop10LastMs = 0;
  updateCompReplayTop10();
}
// Collapsed launcher: a Leaflet corner button (bottom-right stack, like the
// wind-aloft/HUD restore buttons), shown only while the panel is collapsed
// during replay. Fixed placement — no drag needed.
function syncCompTop10Launcher(show) {
  if (show && !compTop10LauncherControl && ctx.map) {
    const Ctl = L.Control.extend({
      options: { position: 'bottomright' },
      onAdd: function () {
        const container = L.DomUtil.create('div', 'leaflet-control-watch-hud');
        const button = L.DomUtil.create('button', 'leaflet-control-watch-hud-btn', container);
        button.type = 'button';
        button.id = 'compReplayTop10Launcher';
        button.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4" cy="18" r="1" fill="currentColor" stroke="none"/></svg>';
        button.setAttribute('aria-label', 'Show top-10 panel');
        button.title = 'Show top-10 panel';
        container.hidden = true;
        L.DomEvent.disableClickPropagation(container);
        L.DomEvent.on(button, 'click', event => {
          L.DomEvent.preventDefault(event);
          expandCompTop10();
        });
        this._container = container;
        return container;
      }
    });
    compTop10LauncherControl = new Ctl();
    compTop10LauncherControl.addTo(ctx.map);
  }
  const c = compTop10LauncherControl?.getContainer?.();
  if (c) c.hidden = !show;
}
// Share the current comp-replay moment: force the URL hash (carries ts /
// range / cam / comp serverId while a roster replay is active), pin
// ?task=<serverId>, then native-share with clipboard fallback.
async function shareCompReplayLink() {
  const entry = savedTasks.find(t => t.id === compReplayTaskId);
  if (!entry?.serverId) { ctx.showToast('Publish the task first to share its replay.', 2600); return; }
  try { G.updateUrlHash?.(true); } catch (_) {}
  const url = new URL(location.href);
  url.searchParams.set('task', entry.serverId);
  const link = url.toString();
  if (navigator.share) { try { await navigator.share({ title: entry.name || 'Competition replay', url: link }); } catch (_) {} return; }
  try { await navigator.clipboard.writeText(link); ctx.showToast('Comp replay link copied.', 2200); } catch (_) { prompt('Copy comp replay link:', link); }
}
function bindCompTop10Panel(el) {
  if (compTop10Bound) return;
  compTop10Bound = true;
  const head = $('compTop10Head'), toggle = $('compTop10Toggle');
  try {
    const pos = JSON.parse(localStorage.getItem('ogn_competition_top10_pos') || 'null');
    if (pos && Number.isFinite(Number(pos.left)) && Number.isFinite(Number(pos.top))) {
      // Re-anchor from the closest edge recorded at save time: fullscreen
      // grows the map and an absolute offset would drift toward the middle.
      const wrap = el.offsetParent;
      const rp = reanchorPanelPos(pos, wrap?.clientWidth, wrap?.clientHeight) || pos;
      el.style.left = `${Number(rp.left)}px`; el.style.top = `${Number(rp.top)}px`;
      el.style.right = 'auto'; el.style.bottom = 'auto';
    }
  } catch (_) {}
  const applyCollapsed = () => {
    if (toggle) { toggle.textContent = compTop10Collapsed ? '▸' : '▾'; toggle.setAttribute('aria-expanded', String(!compTop10Collapsed)); toggle.setAttribute('aria-label', compTop10Collapsed ? 'Expand top-10 panel' : 'Collapse top-10 panel'); }
    if (compTop10Collapsed) el.hidden = true;
    syncCompTop10Launcher(compTop10Collapsed && typeof G !== 'undefined' && G.replayActive && !!compReplayTaskId && !!activeTask());
  };
  applyCollapsed();
  toggle?.addEventListener('click', e => {
    e.stopPropagation();
    if (!compTop10Collapsed) {
      compTop10Collapsed = true;
      try { localStorage.setItem('ogn_competition_top10_collapsed', '1'); } catch (_) {}
      applyCollapsed();
    } else {
      expandCompTop10();
    }
  });
  $('compTop10Share')?.addEventListener('click', e => {
    e.stopPropagation();
    try { G.updateUrlHash?.(true); } catch (_) {}
    G.openShareViewModal?.();
  });
  $('compTop10List')?.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
  head?.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    const wrap = el.offsetParent;
    if (!wrap) return;
    const wr = wrap.getBoundingClientRect(), r = el.getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY, startL = r.left - wr.left, startT = r.top - wr.top;
    try { head.setPointerCapture?.(e.pointerId); } catch (_) {}
    const move = ev => {
      const nl = Math.min(Math.max(4, startL + ev.clientX - startX), Math.max(4, wr.width - r.width - 4));
      const nt = Math.min(Math.max(4, startT + ev.clientY - startY), Math.max(4, wr.height - r.height - 4));
      el.style.left = `${nl}px`; el.style.top = `${nt}px`; el.style.right = 'auto'; el.style.bottom = 'auto';
    };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      head.removeEventListener('pointercancel', up);
      try { localStorage.setItem('ogn_competition_top10_pos', JSON.stringify({ left: parseFloat(el.style.left) || startL, top: parseFloat(el.style.top) || startT, w: wr.width, h: wr.height })); } catch (_) {}
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    head.addEventListener('pointercancel', up);
    e.preventDefault();
  });
}
function clampCompTop10ToView(el) {
  const wrap = el?.offsetParent;
  if (!wrap || !el || el.hidden) return;
  const r = el.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
  if (!r.width || !r.height || !wr.width || !wr.height) return;
  const l = parseFloat(el.style.left);
  const t = parseFloat(el.style.top);
  if (!Number.isFinite(l) || !Number.isFinite(t)) return;
  const nl = Math.min(Math.max(4, l), Math.max(4, wr.width - r.width - 4));
  const nt = Math.min(Math.max(4, t), Math.max(4, wr.height - r.height - 4));
  if (Math.abs(nl - l) > 0.5 || Math.abs(nt - t) > 0.5) { el.style.left = `${nl}px`; el.style.top = `${nt}px`; el.style.right = 'auto'; el.style.bottom = 'auto'; }
}
function updateCompReplayTop10() {
  const el = $('compReplayTop10');
  if (!el) return;
  bindCompTop10Panel(el);
  // Top-10 is for roster comp replays only: a normal aircraft replay (no
  // compReplayTaskId) must not show another task's standings.
  if (typeof G === 'undefined' || !G.replayActive || !compReplayTaskId || !activeTask()) {
    if (!el.hidden) { el.hidden = true; compTop10Sig = ''; }
    syncCompTop10Launcher(false);
    return;
  }
  el.hidden = compTop10Collapsed;
  syncCompTop10Launcher(compTop10Collapsed);
  if (!compTop10Collapsed) clampCompTop10ToView(el);
  // Cheap gates first: a collapsed panel and the 250ms render throttle used to
  // sit AFTER the full member computation (sort + name lookups), so a hidden
  // or throttled panel still rebuilt the standings on every scoring tick.
  if (compTop10Collapsed) return;
  const nowMs = performance.now();
  if (nowMs - compTop10LastMs < 250) return;
  // Ranking at the replay moment: current madeKm at the playhead (not the
  // best-ever high-water), with goal/ESS tiers by their moment times. Seed
  // fields dated after the playhead (final standings loaded before the
  // backward-reset rebuild) do not count yet.
  const task = activeTask();
  const playhead = Number(G.replayTsMs) || 0;
  const momentOf = m => {
    const p = m.participant || {};
    const startedOk = !p.startedAtMs || !playhead || p.startedAtMs <= playhead;
    const rawKm = Number(p.madeKm);
    return {
      p,
      goal: startedOk && compGoalReached(p, task) && (!p.finishedAtMs || !playhead || p.finishedAtMs <= playhead),
      ess: startedOk && compEssReached(p) && (!p.essAtMs || !playhead || p.essAtMs <= playhead),
      starter: startedOk && (p.status === 'goal' || p.status === 'landed' || !!p.startedAtMs),
      km: startedOk && Number.isFinite(rawKm) ? Math.max(0, rawKm) : 0,
    };
  };
  const replayTaskEntry = savedTasks.find(t => t.id === compReplayTaskId) || null;
  const replayParts = participantsFor(compReplayTaskId || activeTaskId, 'replay');
  const members = compSnapshotMembersAt(playhead)
    || competitionListMembers(replayTaskEntry, replayParts).map(m => ({ m, ...momentOf(m) }));
  const nameCache = new Map();
  const nameOf = (m) => {
    let n = nameCache.get(m.address);
    if (n === undefined) { n = compDisplayName(m); nameCache.set(m.address, n); }
    return n;
  };
  members.sort((a, b) => {
    if (a.goal !== b.goal) return a.goal ? -1 : 1;
    if (a.goal && b.goal) { const d = (a.p.finishedAtMs || 0) - (b.p.finishedAtMs || 0); if (d) return d; }
    if (a.ess !== b.ess) return a.ess ? -1 : 1;
    if (a.ess && b.ess) { const d = (a.p.essAtMs || 0) - (b.p.essAtMs || 0); if (d) return d; }
    if (a.starter !== b.starter) return a.starter ? -1 : 1;
    const dm = b.km - a.km;
    if (Math.abs(dm) > 0.01) return dm;
    const dt = (a.p.startedAtMs || a.p.armedAtMs || 0) - (b.p.startedAtMs || b.p.armedAtMs || 0);
    if (dt) return dt;
    return nameOf(a.m).localeCompare(nameOf(b.m), undefined, { sensitivity: 'base', numeric: true });
  });
  const sig = members.map(x => `${x.m.address}|${x.km.toFixed(1)}|${x.p.status || ''}|${x.p.finishedAtMs || 0}|${x.p.essAtMs || 0}`).join(';');
  if (sig === compTop10Sig && nowMs - compTop10LastMs < 1000) return;
  compTop10Sig = sig; compTop10LastMs = nowMs;
  const unitEl = $('compTop10Unit');
  if (unitEl) unitEl.textContent = fmtKm(1).split(' ').pop() || 'km';
  const listEl = $('compTop10List');
  if (!listEl) return;
  listEl.innerHTML = members.slice(0, 10).map((x, i) => {
    const p = x.p;
    const bestKm = Number(p.bestMadeKm);
    const km = x.goal && Number.isFinite(bestKm) ? bestKm.toFixed(1) : (x.m.participant ? x.km.toFixed(1) : '—');
    const goal = x.goal ? ' GOAL' : '';
    return `<div class="comp-top10-row"><span class="comp-top10-rank">${i + 1}</span><span class="comp-top10-name">${ctx.esc(compDisplayName(x.m))}${goal}</span><span class="comp-top10-km">${km}</span></div>`;
  }).join('') || '<div class="comp-top10-row"><span class="comp-top10-name">No pilots yet</span></div>';
}
function syncCompTaskTimer() {
  const el = $('compTaskTimer');
  if (!el) return;
  const task = activeTask();
  const start = Number(task?.sssEpochMs);
  const b = task ? activeTaskBounds() : null;
  const view = ctx?.map?.getBounds?.();
  const zoom = Number(ctx?.map?.getZoom?.());
  const inView = !!b && !!view && zoom >= 9 &&
    view.intersects(L.latLngBounds([[b.south, b.west], [b.north, b.east]]));
  // Elapsed-time tasks have no common start instant, so there is nothing to count.
  if (!task || !Number.isFinite(start) || start <= 0 || String(task.startMode || 'regatta') === 'elapsed' || !inView) {
    el.hidden = true;
    return;
  }
  const delta = start - ctx.serverNow();
  const label = $('compTaskTimerLabel');
  const value = $('compTaskTimerValue');
  if (label) label.textContent = delta > 0 ? 'T−' : 'T+';
  if (value) value.textContent = fmtCompClock(Math.abs(delta));
  el.hidden = false;
}

// Offline participants have no live object to resolve a type from: use the
// type carried on the participant record (roster import / live ticks), else
// decode it from the stored raw packet's OGN id token, else paraglider.
function compParticipantType(p) {
  if (Number(p?.type) > 0) return Number(p.type);
  const m = String(p?.aprsPacket || '').match(/\bid([0-9a-fA-F]{2})[0-9a-fA-F]{6,8}\b/);
  if (m) {
    const t = (parseInt(m[1], 16) >> 2) & 0x0F;
    if (t > 0) return t;
  }
  return 7;
}
const offlineCompAircraftCache = new Map();
function offlineCompAircraft(m, taskOverride) {
  const p = m?.participant;
  if (!p) return null;
  const task = taskOverride || activeTask();
  const tp = task?.turnpoints?.[Number.isInteger(task.sssIndex) && task.sssIndex >= 0 ? task.sssIndex : 0] || task?.turnpoints?.[0] || null;
  const fallbackLat = Number.isFinite(p.lastLat) ? p.lastLat : (Number.isFinite(tp?.lat) ? tp.lat : 0);
  const fallbackLon = Number.isFinite(p.lastLon) ? p.lastLon : (Number.isFinite(tp?.lon) ? tp.lon : 0);
  const name = compDisplayName(m);
  const seenMs = Number(p.lastSeenMs) || 0;
  const key = `${m.address}|${seenMs}|${Number(p.lastReceiptMs)||0}|${fallbackLat}|${fallbackLon}|${name}|${p.type||0}|${p.aprsPacket||''}`;
  const cached = offlineCompAircraftCache.get(key);
  if (cached) return cached;
  const obj = {
    address: m.address,
    lat: fallbackLat,
    lon: fallbackLon,
    receivedAtMs: seenMs,
    receiptAtMs: Number(p.lastReceiptMs) || 0,
    liveLabel: name,
    streamName: name,
    type: compParticipantType(p),
    ddbAircraftType: compParticipantType(p),
    aprsPacket: p.aprsPacket || '',
    aprsReceivedAt: Number.isFinite(seenMs) && seenMs > 0
      ? new Date(seenMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '',
    __offline: true,
  };
  if (offlineCompAircraftCache.size > 2000) offlineCompAircraftCache.clear();
  offlineCompAircraftCache.set(key, obj);
  return obj;
}

// Browser-local time is the primary display; the second time is the task
// location's local time, derived once from the SSS coordinates by tz-lookup.js.
// task.tz is the browser zone on shared-task loads, so it cannot be used here.
const compTaskTzCache = new Map();
function compTaskLocationTz(task) {
  const sss = taskSssTurnpoint(task);
  const lat = Number(sss?.tp?.lat), lon = Number(sss?.tp?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || typeof tzlookup !== 'function') return null;
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (compTaskTzCache.has(key)) return compTaskTzCache.get(key);
  let tz = null;
  try { tz = tzlookup(lat, lon) || null; } catch (_) {}
  compTaskTzCache.set(key, tz);
  return tz;
}
function compTimeHm(ms, tz) {
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz || undefined,
    }).formatToParts(new Date(ms));
    return `${parts.find(p => p.type === 'hour')?.value || ''}:${parts.find(p => p.type === 'minute')?.value || ''}`;
  } catch (_) {
    return '';
  }
}
function compTaskLocalTime(ms, tz) {
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz, timeZoneName: 'short',
    }).formatToParts(new Date(ms));
    const zone = parts.find(p => p.type === 'timeZoneName')?.value || '';
    return `${compTimeHm(ms, tz)}${zone ? ` ${zone}` : ''}`;
  } catch (_) {
    return '';
  }
}
function compDateInZone(ms, tz) {
  if (!Number.isFinite(Number(ms))) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', day: '2-digit', timeZone: tz || undefined,
    }).formatToParts(new Date(Number(ms)));
    const g = k => parts.find(p => p.type === k)?.value || '';
    return g('year') && g('month') && g('day') ? `${g('year')}-${g('month')}-${g('day')}` : '';
  } catch (_) { return ''; }
}
// SSS is entered in the task location's zone; show the browser-local clock in
// brackets when the two differ so the user can relate it to their own time.
function syncSssLocalHint() {
  const el = $('taskSssLocalHint');
  if (!el) return;
  const task = pendingTaskImport?.task || activeTask();
  const date = String($('taskDateInput')?.value || task?.date || '');
  const time = taskTimeInputValue($('taskTimeInput')?.value || task?.sssTime || '');
  const zone = compTaskLocationTz(task) || task?.tz || '';
  const ms = taskLocalToEpochMs(date, time, zone);
  if (!Number.isFinite(ms)) { el.textContent = ''; return; }
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const browserClock = compTimeHm(ms, browserTz);
  if (!browserClock) { el.textContent = ''; return; }
  const taskClock = zone ? compTimeHm(ms, zone) : '';
  if (zone && taskClock === browserClock) { el.textContent = ''; return; }
  el.textContent = `= ${browserClock} your time${browserTz ? ` (${browserTz})` : ''}`;
}
// A task file may carry only UTC time-of-day (Flymaster tasks do): once a date
// is known, resolve the gate instant and show it in the task zone instead of
// presenting the UTC clock as task-local time (06:00Z is 13:00 in Thailand).
function syncSssFromUtcGate() {
  const task = pendingTaskImport?.task || activeTask();
  if (!task) return;
  const gateUtc = Array.isArray(task.timeGatesUtc) ? task.timeGatesUtc[0] : null;
  const date = String($('taskDateInput')?.value || '');
  if (!gateUtc || !date) return;
  const gateMs = parseTaskDateTime(date, gateUtc).epochMs;
  if (!Number.isFinite(gateMs)) return;
  const timeEl = $('taskTimeInput');
  const current = taskTimeInputValue(timeEl?.value || '');
  // Respect a manually edited time: only rewrite the untouched imported value.
  if (current && current !== taskTimeInputValue(task.sssTime)) return;
  const zone = compTaskLocationTz(task) || task.tz || '';
  const shown = zone ? compTimeHm(gateMs, zone) : '';
  if (shown && timeEl) timeEl.value = shown;
  if (shown) task.sssTime = shown;
  task.sssEpochMs = gateMs;
}
function refreshTaskImportHint() {
  const hint = $('taskImportHint');
  if (!hint) return;
  if (!(pendingTaskImport?.task || activeTask())) { hint.textContent = ''; return; }
  const msgs = [];
  if (!String($('taskNameInput')?.value || '').trim()) msgs.push('Name is required.');
  if (!String($('taskDateInput')?.value || '').trim() || !String($('taskTimeInput')?.value || '').trim()) {
    msgs.push('Date and SSS time are required if missing from the task file.');
  }
  hint.textContent = msgs.join(' ') || 'Review and save the task.';
}
$('taskDateInput')?.addEventListener('input', () => { syncSssFromUtcGate(); syncSssLocalHint(); refreshTaskImportHint(); });
$('taskTimeInput')?.addEventListener('input', () => { syncSssLocalHint(); refreshTaskImportHint(); });
// Participant race block for the shared aircraft popup (app.js popup()
// inserts it under the actions when present). Returns {rank, taskName,
// offline, live, html} for the first task (primary first) whose live store
// or flag list contains the address, else null. Feed identity is NOT
// re-derived here — Receiver/raw packet in Details already carry it.
export function compParticipantPopupInfo(address) {
  const addr = compAddr(address);
  if (!addr) return null;
  const primary = getActiveTaskEntry();
  const entries = primary ? [primary, ...savedTasks.filter(e => e?.task && e.id !== primary.id)] : savedTasks.filter(e => e?.task);
  for (const entry of entries) {
    const liveMap = participantsFor(entry.id, 'live');
    const p = liveMap.get(addr);
    const flagged = (overridesFor(entry.id)?.add || []).includes(addr);
    if (!p && !flagged) continue;
    const task = entry.task;
    const members = competitionListMembers(entry, liveMap);
    const mi = members.findIndex(m => compAddr(m.address) === addr);
    if (mi < 0 && !p) continue;
    const liveA = ctx.findAircraftByAddress(addr) || null;
    const rank = mi >= 0 ? mi + 1 : null;
    const leader = members[0]?.participant || null;
    const tz = compTaskLocationTz(task);
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    const fmtT = (ms) => {
      const v = compEpochMs(ms) || ms;
      if (!Number.isFinite(v) || !v) return '';
      const t = new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const bracket = tz && tz !== browserTz && compTimeHm(v, tz) !== compTimeHm(v, null) ? ` (${ctx.esc(compTaskLocalTime(v, tz))})` : '';
      return `${ctx.esc(t)}${bracket}`;
    };
    const times = [];
    if (p?.startedAtMs) times.push(`Started ${fmtT(p.startedAtMs)}`);
    if (p?.essAtMs) times.push(`ESS ${fmtT(p.essAtMs)}`);
    if (p?.status === 'goal' && p.finishedAtMs) times.push(`Goal ${fmtT(p.finishedAtMs)}`);
    if (p?.landedAtMs) times.push(`Landed ${fmtT(p.landedAtMs)}`);
    const statusLabel = p?.status === 'goal' ? 'Goal' : p?.status === 'landed' ? 'Landed' : p?.status === 'started' ? 'Racing' : 'Armed';
    const made = Math.max(0, Number(p?.bestMadeKm) || 0);
    const totalBase = Math.max(0, Number(p?.totalKm) || 0) || Math.max(0, Number(task.scoringKm) || 0);
    const effTotal = Math.max(totalBase + taskEssGoalSliceKm(task), made);
    const progress = effTotal > 0 ? `${made.toFixed(1)} / ${effTotal.toFixed(1)} / ${Math.max(0, effTotal - made).toFixed(1)} km` : `${made.toFixed(1)} km`;
    let nextLine = '';
    if (p?.status === 'goal') nextLine = 'Goal reached';
    else if (p?.status === 'landed') nextLine = 'Landed';
    else if (p?.status === 'started') {
      const pos = liveA && Number.isFinite(liveA.lat) ? liveA : (Number.isFinite(p?.lastLat) ? { lat: p.lastLat, lon: p.lastLon } : null);
      const goalIdx = Number.isInteger(task.goalIndex) ? task.goalIndex : (Number.isInteger(task.essIndex) ? task.essIndex : task.turnpoints.length - 1);
      const ni = Number.isInteger(p.nextIdx) ? p.nextIdx : Math.min(goalIdx, (Number(p.tpIndexReached) || 0) + 1);
      const tp = task.turnpoints?.[ni];
      if (pos && tp && Number.isFinite(tp.lat)) {
        const remKm = taskTpRemainingM(pos, tp, task.turnpoints[ni - 1] || null, task) / 1000;
        const lbl = taskTpKindLabel(tp.kind, taskTpSequence(task).get(ni));
        nextLine = `Next: ${lbl}${tp.name && tp.name !== lbl ? ' ' + tp.name : ''} · ${remKm.toFixed(1)} km`;
      }
    }
    const gapHtml = rank && leader && leader !== p ? compGapToLeaderHtml(rank, p, leader) : '';
    const avgV = compPlausibleKmh(p?.avgKmh);
    const valueRow = (label, inner) => `<div class="popup-value"><span>${label}</span><br>${inner}</div>`;
    const html = `<div class="popup-comp">`
      + `<div class="popup-value popup-full"><span>Race</span><br><b>${ctx.esc(statusLabel)}${rank ? ` · #${rank}` : ''}</b>${times.length ? `<br>${times.join(' · ')}` : ''}</div>`
      + valueRow('Progress', `<b>${ctx.esc(progress)}</b>`)
      + (nextLine ? valueRow('Next gate', `<b>${ctx.esc(nextLine)}</b>`) : '')
      + (gapHtml ? valueRow('Gap to leader', gapHtml) : '')
      + (avgV != null ? valueRow('Avg speed', `<b>${ctx.esc(`${Math.round(avgV)} km/h`)}</b>`) : '')
      + `</div>`;
    return { rank, taskName: task.name || entry.name || '', offline: !liveA, live: !!liveA, html };
  }
  return null;
}
function compFinishMetaHtml(p) {
  if (!p) return '';
  const tz = compTaskLocationTz(activeTask());
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  const taskLocal = (ms) => {
    // No bracket when it's the same zone — or the same clock time (e.g. a UTC
    // browser viewing a Canary task in winter, where the IANA names differ).
    if (!tz || tz === browserTz || compTimeHm(ms, tz) === compTimeHm(ms, null)) return '';
    const v = compTaskLocalTime(ms, tz);
    return v ? ` (${ctx.esc(v)})` : '';
  };
  const status = String(p.status || '');
  // Display-layer unit guard: a seconds-valued timestamp seeded before
  // the seed-time normalisation (or pushed by an old client) must not
  // render as a 1970 time-of-day.
  if (status === 'goal' && p.finishedAtMs) {
    const finMs = compEpochMs(p.finishedAtMs) || p.finishedAtMs;
    const t = new Date(finMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `<span class="comp-finish">Finish ${ctx.esc(t)}${taskLocal(finMs)}</span>`;
  }
  if (status === 'landed' && p.landedAtMs) {
    const landMs = compEpochMs(p.landedAtMs) || p.landedAtMs;
    const t = new Date(landMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `<span class="comp-finish">Landed ${ctx.esc(t)}${taskLocal(landMs)}</span>`;
  }
  return '';
}

let lastCompOrderSig = '';
let lastCompRowSigs = new Map();

function compRowSig(a, member, offline, task, leader = null) {
  const p = member?.participant || {};
  return [
    a.address,
    p.status || '',
    Number(p.tpIndexReached) || 0,
    Number(p.madeKm) || 0,
    Number(p.bestMadeKm) || 0,
    compIsRetrieve(a.address) ? 1 : 0,
    Number(p.avgKmh) || 0,
    // Live packet climb shown in the stats row ('' vs 0 matters: null omits
    // the span, a real 0.0 renders it).
    (a.climb == null || a.climb === '') ? '' : Number(a.climb),
    // Derived-climb fallback shown when the packet has no vario.
    Math.round((Number(p.derivedClimbMps) || 0) * 10) / 10,
    p.finishedAtMs || 0,
    p.landedAtMs || 0,
    p.lastSeenMs || 0,
    p.name || '',
    offline ? 1 : 0,
    task?.scoringKm || 0,
    // The gap-to-leader text depends on the leader's own values.
    leader?.finishedAtMs || 0,
    leader?.essAtMs || 0,
    Number(leader?.bestMadeKm) || 0,
    // Selected-track state (dot + colour): without it the incremental path
    // keeps stale dots when only the selection changes (3D rebuilds live).
    ctx.selectedTracks?.get(a.address)?.color || ctx.selectedTracks?.get(compAddr(a.address))?.color || (a.liveLabel ? ctx.selectedTracks?.get(compAddr(a.liveLabel))?.color : '') || '',
    // Effective competition colour (per-pilot random / explicit / fleet
    // override) so the incremental comp row rebuilds its stripe and dot.
    ctx.compMemberColor?.(a.address) || '',
  ].join('|');
}

// Per-group replay affordance (user decision Dec 13 2026, revised same day):
// every competition group — single or multi saved task — gets the same
// labelled full-width replay bar inside its section (visible when the comp
// list is uncollapsed), directly under the group head (colour dot,
// `Name · count`). Same button on every device regardless of saved count.
// Both paths share the [data-comp-replay] click handler ->
// startCompReplay(taskId). Single-group exception (Dec 14 2026, user
// decision): with exactly one competition there is no nested subsection —
// the bar + cards sit directly under the outer Competition head, which
// already carries the task name + total count.
function makeCompGroupHead(group, isPrimary, dotIdx) {
  const collapsed = compGroupIsCollapsed(group.entry.id);
  const gh = document.createElement('button');
  gh.type = 'button';
  gh.className = 'comp-group-head';
  gh.dataset.compGroupTask = group.entry.id;
  gh.setAttribute('aria-expanded', String(!collapsed));
  const dot = document.createElement('span');
  dot.className = 'comp-visible-dot';
  dot.style.background = entryCourseColor(group.entry, isPrimary, dotIdx);
  gh.appendChild(dot);
  const caret = document.createElement('span');
  caret.className = 'comp-group-caret';
  caret.setAttribute('aria-hidden', 'true');
  caret.textContent = collapsed ? '▸' : '▾';
  gh.appendChild(caret);
  const title = document.createElement('span');
  title.className = 'comp-group-title';
  title.textContent = `${group.entry.name} · ${group.rows.length}`;
  gh.appendChild(title);
  return gh;
}
// Replay is a post-race view: offer it only once the FINAL server result
// exists. The builder stamps `final:true` on a lazy build in which every
// scored starter is goal/landed (ogn-proxy.php $final; armed/DNS pilots are
// not valid results and never block it), then freezes rebuilds. Publish-time
// and manual builds never stamp final, so the button stays hidden mid-race
// even though results already exist.
function compReplayReady(entry) {
  return entry?.cachedResults?.final === true;
}
function makeCompReplayBar(group) {
  const wrap = document.createElement('div');
  wrap.className = 'comp-replay-bar-row';
  wrap.style.display = 'flex';
  wrap.style.alignItems = 'center';
  wrap.style.gap = '10px';
  wrap.style.padding = '0 2px';

  const bar = document.createElement('button');
  bar.type = 'button';
  bar.className = 'comp-btn comp-replay-bar';
  bar.dataset.compReplay = group.entry.id;
  const ready = compReplayReady(group.entry);
  wrap.hidden = !ready;
  wrap.style.display = ready ? 'flex' : 'none';
  bar.title = 'Replay task';
  bar.setAttribute('aria-label', `Replay ${group.entry.name}`);
  bar.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg> Replay task';
  wrap.appendChild(bar);

  const insights = document.createElement('a');
  insights.href = 'insights.php#race';
  insights.target = '_blank';
  insights.rel = 'noopener';
  insights.className = 'comp-replay-insights-link';
  insights.style.fontSize = '12px';
  insights.style.whiteSpace = 'nowrap';
  insights.textContent = '📊 Insights';
  insights.title = 'Open race insights';
  wrap.appendChild(insights);

  return wrap;
}
// One competition's collapsible section: toggle head + body (replay bar
// first, then placeholder or cards). Body starts hidden when collapsed.
function makeCompGroupContainer(group, isPrimary, dotIdx) {
  const box = document.createElement('div');
  box.className = 'comp-group';
  box.dataset.compGroupTask = group.entry.id;
  box.appendChild(makeCompGroupHead(group, isPrimary, dotIdx));
  const bodyEl = document.createElement('div');
  bodyEl.className = 'comp-group-body';
  bodyEl.hidden = compGroupIsCollapsed(group.entry.id);
  bodyEl.appendChild(makeCompReplayBar(group));
  box.appendChild(bodyEl);
  return { box, bodyEl };
}
function makeCompSearchPlaceholder() {
  const el = makeCompEmptyPlaceholder();
  el.textContent = `No participants match “${compSearchQuery}”.`;
  return el;
}
function makeCompEmptyPlaceholder() {
  const empty = document.createElement('span');
  empty.className = 'airspace-empty';
  empty.style.cssText = 'padding:6px 14px;display:block';
  empty.textContent = 'No competition aircraft in live view. Use the 🏁 button on an aircraft inside the task area.';
  return empty;
}
// Live outcome counts for the section-head strip: goal/landed/airborne/
// pending partition the live participants; driving overlaps (landed or
// goal pilots whose live aircraft currently infers as Driving).
function compOutcomeCounts(entry) {
  const counts = { goal: 0, airborne: 0, landed: 0, driving: 0, pending: 0, total: 0 };
  if (!entry) return counts;
  for (const p of participantsFor(entry.id, 'live').values()) {
    counts.total++;
    const goal = p.status === 'goal' || !!p.finishedAtMs;
    const landed = !goal && (p.status === 'landed' || !!p.landedAtMs);
    if (goal) counts.goal++;
    else if (landed) counts.landed++;
    else if (p.status === 'started') counts.airborne++;
    else counts.pending++;
    if (goal || landed) {
      const a = ctx.findAircraftByAddress?.(p.address);
      if (a && ctx.getInferredStatus?.(a) === 'Driving') counts.driving++;
    }
  }
  return counts;
}
let compOutcomeStripSig = '';
let compLiveSummarySig = '';
function syncCompOutcomeStrip(entry) {
  const el = $('compOutcomeStrip');
  if (!el) return;
  if (!entry?.task) { el.hidden = true; compOutcomeStripSig = ''; return; }
  // Frozen final results: once the server build is final, the strip locks
  // to its summary instead of following live counts (the driving chip is
  // live inference, so it drops out when frozen).
  const frozen = entry.cachedResults?.final ? compResultsSummary(entry.cachedResults.rows) : null;
  const c = frozen
    ? { goal: frozen.goal, airborne: frozen.started, landed: frozen.landed, driving: 0, pending: frozen.armed, total: frozen.total }
    : compOutcomeCounts(entry);
  if (!c.total) { el.hidden = true; compOutcomeStripSig = ''; return; }
  const parts = [];
  if (c.goal) parts.push(`🏁 ${c.goal} goal`);
  if (c.airborne) parts.push(`🪂 ${c.airborne} in air`);
  if (c.landed) parts.push(`🛬 ${c.landed} landed`);
  if (c.driving) parts.push(`🚗 ${c.driving} driving`);
  if (c.pending) parts.push(`⏳ ${c.pending} pending`);
  const text = parts.join(' · ');
  const sig = `${entry.id}|${frozen ? 'final' : 'live'}|${text}`;
  if (sig === compOutcomeStripSig) return;
  compOutcomeStripSig = sig;
  el.textContent = text;
  el.title = frozen
    ? 'Final results — counts from the server results build'
    : 'Live outcome counts for the active task (driving = landed/goal pilots currently driving, by activity inference)';
  el.hidden = !text;
}
function renderCompLiveSummary() {
  const head = $('compSectionHead');
  const body = $('compLiveSummary');
  const title = $('compListTitle');
  const count = $('compListCount');
  const primaryEntry = getActiveTaskEntry();
  const task = primaryEntry?.task || null;
  // Freeze sidebar standings after final results (user request): once final
  // results are shown for a task, skip live-data rebuilds until the task /
  // results or a UI interaction (search, collapse, follow) changes.
  const finalSig = (primaryEntry?.cachedResults?.final)
    ? `${primaryEntry.serverId || primaryEntry.id}|${primaryEntry.cachedResults?.results_hash || primaryEntry.cachedResults?.built_at || 1}`
    : '';
  // CPU: skip heavy rows/DOM rebuild while hidden (collapsed section, or the
  // desktop sidebar hidden). Mobile non-list-mode is still the normal scroll
  // layout (sidebar below map), so don't force-hide an explicitly expanded list.
  const root = document.documentElement;
  const standingsUiHidden = compListCollapsed || root.classList.contains('sidebar-hidden');
  if (standingsUiHidden) {
    if (title) title.textContent = task?.name ? `Competition · ${task.name}` : 'Competition';
    if (count) {
      // Keep the badge honest while collapsed/hidden (it previously stayed
      // at its initial "0" until the section was first expanded). Same
      // member + search counting as the expanded build below.
      let total = 0;
      if (task) {
        const countEntries = [primaryEntry, ...savedTasks.filter(e => e?.task && e.id !== primaryEntry.id)];
        for (const entry of countEntries) {
          const seenLive = new Set();
          for (const m of competitionListMembers(entry, participantsFor(entry.id, 'live'))) {
            const live = ctx.findAircraftByAddress(m.address);
            const key = live?.address || m.address;
            if (seenLive.has(key)) continue;
            seenLive.add(key);
            if (compSearchQuery) {
              const hay = `${compBestName(m.address, m.participant?.name || '')} ${m.address}`.toLowerCase();
              if (!hay.includes(compSearchQuery)) continue;
            }
            total++;
          }
        }
      }
      const txt = String(total);
      if (count.textContent !== txt) count.textContent = txt;
    }
    if (!compListCollapsed) syncCompOutcomeStrip(primaryEntry);
    if (head) head.hidden = !task;
    if (body) body.hidden = true;
    const caret = head?.querySelector('.section-caret');
    if (caret) caret.textContent = compListCollapsed ? '▸' : '▾';
    const btn = $('compListToggle');
    if (btn) btn.setAttribute('aria-expanded', String(!compListCollapsed));
    syncCompReplayBanner();
    return;
  }
  // MT-2 + inactive sections (user decision Dec 13 2026): one standings
  // group per SAVED competition — primary first, then every other saved
  // task in saved order. Display-visible variants score live (the evaluate
  // loop still keys on visibleTaskEntries); panel-deactivated tasks
  // (visible=false) keep their section frozen at last status. Single saved
  // task keeps the existing incremental path below.
  const sidebarEntries = primaryEntry
    ? [primaryEntry, ...savedTasks.filter(e => e?.task && e.id !== primaryEntry.id)]
    : [];
  // Dirty-signature gate (CPU): skip expensive rebuild when visible state unchanged.
  {
    const followed = ctx.followedAddress?.() || '';
    // Participant count + cached-results identity stay in the signature even
  // when final results freeze the per-pilot details below: load/reset/seed
  // must still invalidate an empty first render (e.g. resetCompetitionParticipants
  // before seedCompetitionParticipants populates the server results).
  const sidebarMeta = sidebarEntries.map(e => {
    const cr = e.cachedResults || null;
    const resKey = cr ? `${cr.final ? 'F' : 'L'}:${cr.results_hash || ''}:${cr.built_at || 0}` : '';
    return `${e.id}:${compReplayReady(e)?1:0}:${JSON.stringify(overridesFor(e.id))}:${participantsFor(e.id, 'live').size}:${resKey}`;
  }).join(',');
    let sig = `${primaryEntry?.id||''}|${compSearchQuery}|${JSON.stringify(compGroupCollapsed)}|${followed}|${activeTaskId||''}|${task?.name||''}|${task?.scoringKm||0}|${task ? taskEssGoalSliceKm(task) : 0}|${finalSig}|${sidebarMeta}`;
    if (!finalSig) {
      for (const entry of sidebarEntries) {
        const pmap = participantsFor(entry.id, 'live');
        sig += `|${entry.id}:${pmap.size}`;
        for (const [addr, p] of pmap) {
          const color = ctx.compMemberColor?.(addr) || ctx.selectedTracks?.get?.(addr)?.color || '';
          sig += `;${addr}:${p?.status||''}:${p?.name||''}:${Math.round((Number(p?.madeKm)||0)*100)}:${Math.round((Number(p?.bestMadeKm)||0)*100)}:${p?.startedAtMs||0}:${p?.finishedAtMs||0}:${p?.essAtMs||0}:${p?.landedAtMs||0}:${p?.armedAtMs||0}:${p?.tpIndexReached||0}:${Math.round((Number(p?.avgKmh)||0)*10)}:${Math.round((Number(p?.derivedClimbMps)||0)*10)}:${p?.goal?'1':'0'}:${p?.retrieve?'1':'0'}:${p?.lastSeenMs||0}:${p?.lastReceiptMs||0}:${ctx.selectedTracks?.has?.(addr)?1:0}:${ctx.isLiveHudActive?.(addr)?1:0}:${color}:${ctx.findAircraftByAddress?.(addr)?1:0}`;
        }
      }
    }
    if (sig === compLiveSummarySig) {
      syncCompOutcomeStrip(primaryEntry);
      if (head) head.hidden = !task;
      if (body) body.hidden = !task || compListCollapsed;
      const caret = head?.querySelector('.section-caret');
      if (caret) caret.textContent = compListCollapsed ? '▸' : '▾';
      const btn = $('compListToggle');
      if (btn) btn.setAttribute('aria-expanded', String(!compListCollapsed));
      syncCompReplayBanner();
      return;
    }
    compLiveSummarySig = sig;
  }
  // Every competition member in the database gets a card: live aircraft use
  // their live object, offline members fall back to their last known position
  // (or the task centre when no fix exists) so landed or dropped pilots stay
  // in the standings instead of disappearing.
  const groups = sidebarEntries.map(entry => {
    const seenLive = new Set();
    const rows = [];
    let rawIdx = 0;
    let leaderP = null;
    // Sidebar cards always render the live store (realtime data); replay
    // scoring lives in its isolated store and only drives the Top-10 panel.
    for (const m of competitionListMembers(entry, participantsFor(entry.id, 'live'))) {
      const live = ctx.findAircraftByAddress(m.address);
      const a = live || offlineCompAircraft(m, entry.task);
      if (!a || seenLive.has(a.address)) continue;
      seenLive.add(a.address);
      const idx = rawIdx++;
      if (!leaderP) leaderP = m.participant || null;
      if (compSearchQuery) {
        const hay = `${compBestName(m.address, m.participant?.name || '')} ${m.address}`.toLowerCase();
        if (!hay.includes(compSearchQuery)) continue;
      }
      rows.push({ a, member: m, offline: !live, entry, idx });
    }
    return { entry, task: entry.task, rows, leaderP };
  });
  const totalRows = groups.reduce((n, g) => n + g.rows.length, 0);
  if (title) title.textContent = task?.name
    ? (groups.length > 1 ? `Competition · ${task.name} +${groups.length - 1}` : `Competition · ${task.name}`)
    : 'Competition';
  if (count) count.textContent = String(totalRows);
  syncCompOutcomeStrip(primaryEntry);
  if (head) head.hidden = !task;
  if (body) body.hidden = !task || compListCollapsed;
  const caret = head?.querySelector('.section-caret');
  if (caret) caret.textContent = compListCollapsed ? '▸' : '▾';
  const btn = $('compListToggle');
  if (btn) btn.setAttribute('aria-expanded', String(!compListCollapsed));
  syncCompReplayBanner();
  if (!body || !task) return;
  if (!compListCollapsed && groups.length > 1 && compActiveAutoExpandArmed) {
    compActiveAutoExpandArmed = false;
    if (primaryEntry && compGroupIsCollapsed(primaryEntry.id)) {
      compGroupCollapsed[primaryEntry.id] = false;
      saveCompGroupCollapsed();
    }
  } else if (compListCollapsed) {
    compActiveAutoExpandArmed = true;
  }
  // Empty groups render header + placeholder in both paths below (no generic
  // early return): every competition section exists even pre-start.
  // The three sidebar sections share one scroll container; keep its position
  // stable across the 5-second rebuilds.
  const scroller = body.closest('.sidebar-sections');
  const scrollTop = scroller ? scroller.scrollTop : 0;
  // The incremental single-task path only replaces changed rows, so keep the
  // post-race replay bars in sync here as results/task end become available.
  body.querySelectorAll('[data-comp-replay]').forEach(el => {
    const entry = savedTasks.find(t => t.id === el.dataset.compReplay);
    if (!entry) return;
    const ready = compReplayReady(entry);
    el.hidden = !ready;
    el.style.display = ready ? '' : 'none';
  });
  const now = ctx.serverNow();
  const makeRow = (group, { a, member, offline, idx }, i, leader) => {
    const rank = (Number.isInteger(idx) ? idx : i) + 1;
    const html = ctx.buildRowHtml(a, now,
      compCardStatsHtml(rank, member.participant, leader, offline ? null : a, group.task) + compFinishMetaHtml(member.participant),
      compRankHtml(rank, member.participant, group.task),
      { compactAge: true, afterAgeHtml: offline ? `<span class="comp-offline" role="img" aria-label="Offline" title="Offline — last known position"></span>` : '' });
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const el = tmp.firstElementChild;
    el.dataset.rowSig = compRowSig(a, member, offline, group.task, leader);
    // Offline members have no live aircraft object; keep the last-known one on
    // the row so clicking it can still open a popup. __compTaskId scopes the
    // row's 🏁 toggle to this standings group (MT-2).
    el.__compAircraft = a;
    el.__compTaskId = group.entry.id;
    return el;
  };
  if (groups.length > 1) {
    // Multi-task: full rebuild per tick (groups are small; the incremental
    // single-task path below stays the hot path for the common case).
    body.innerHTML = '';
    let dotIdx = 0;
    for (const group of groups) {
      if (compSearchQuery && !group.rows.length) continue;
      const isPrimary = group.entry.id === primaryEntry?.id;
      const { box, bodyEl } = makeCompGroupContainer(group, isPrimary, dotIdx++);
      if (!group.rows.length) {
        bodyEl.appendChild(makeCompEmptyPlaceholder());
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'aircraft-list competition-list';
        wrap.setAttribute('role', 'listbox');
        wrap.setAttribute('aria-label', group.entry.name);
        const leader = group.leaderP || group.rows[0]?.member?.participant || null;
        group.rows.forEach((r, i) => wrap.appendChild(makeRow(group, r, i, leader)));
        bodyEl.appendChild(wrap);
      }
      body.appendChild(box);
    }
    if (compSearchQuery && !totalRows) body.appendChild(makeCompSearchPlaceholder());
    lastCompOrderSig = '';
    lastCompRowSigs.clear();
    if (scroller) scroller.scrollTop = scrollTop;
    return;
  }
  const rows = groups[0]?.rows || [];
  const orderSig = rows.map(r => r.a.address).join('|');
  const leader = groups[0]?.leaderP || rows[0]?.member?.participant || null;
  const rowSigs = new Map(rows.map(({ a, member, offline }) => [a.address, compRowSig(a, member, offline, task, leader)]));
  const buildRow = (r, i) => makeRow(groups[0], r, i, leader);
  // Fast path only when the DOM is really this single group's flat layout
  // (no group box, replay bar for this entry) — otherwise fall through to
  // rebuild (covers multi->single transitions and first render). The outer
  // head (title/count/caret) is already synced above on every call.
  const singleFlatOk = !!groups[0]
    && !body.querySelector(':scope > .comp-group')
    && body.querySelector(':scope > [data-comp-replay], :scope > .comp-replay-bar-row > [data-comp-replay], :scope > .comp-replay-bar')?.dataset.compReplay === groups[0].entry.id;
  if (orderSig === lastCompOrderSig && singleFlatOk) {
    // Same order: only rows whose signature changed are touched.
    let changed = 0;
    for (let i = 0; i < rows.length; i++) {
      const { a } = rows[i];
      if (rowSigs.get(a.address) === lastCompRowSigs.get(a.address)) continue;
      const el = body.querySelector(`.aircraft[data-key="${CSS.escape(a.address)}"]`);
      if (!el) continue;
      el.replaceWith(buildRow(rows[i], i));
      changed++;
    }
    if (!changed) { lastCompRowSigs = rowSigs; return; }
  } else {
    body.innerHTML = '';
    if (groups[0]) {
      body.appendChild(makeCompReplayBar(groups[0]));
      if (!rows.length) {
        body.appendChild(compSearchQuery ? makeCompSearchPlaceholder() : makeCompEmptyPlaceholder());
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'aircraft-list competition-list';
        wrap.setAttribute('role', 'listbox');
        wrap.setAttribute('aria-label', groups[0].entry.name);
        rows.forEach((r, i) => wrap.appendChild(buildRow(r, i)));
        body.appendChild(wrap);
      }
    }
  }
  lastCompOrderSig = orderSig;
  lastCompRowSigs = rowSigs;
  if (scroller) scroller.scrollTop = scrollTop;
}

$('compLiveSummary')?.addEventListener('click', e => {
  const btn = e.target.closest?.('[data-comp-replay]');
  if (btn) { e.stopPropagation(); startCompReplay(btn.dataset.compReplay); return; }
  const gh = e.target.closest?.('.comp-group-head');
  if (gh) {
    const id = gh.dataset.compGroupTask;
    if (!id) return;
    const collapsed = !compGroupIsCollapsed(id);
    compGroupCollapsed[id] = collapsed;
    saveCompGroupCollapsed();
    const bodyEl = gh.closest('.comp-group')?.querySelector(':scope > .comp-group-body');
    if (bodyEl) bodyEl.hidden = collapsed;
    gh.setAttribute('aria-expanded', String(!collapsed));
    const caret = gh.querySelector('.comp-group-caret');
    if (caret) caret.textContent = collapsed ? '▸' : '▾';
  }
});
$('compListToggle')?.addEventListener('click', () => {
  compListCollapsed = !compListCollapsed;
  try { localStorage.setItem('ogn_competition_list_collapsed', compListCollapsed ? '1' : '0'); } catch (_) {}
  renderCompLiveSummary();
});

// Shared search (sidebar cards): the aircraft-list search input also filters
// participant cards by best-known name/address. Ranks keep their unfiltered
// positions (row.idx); the query is session-only. The magnifier/input live in
// the Competition head while a competition is shown (app.js moves them).
export function setCompSearchQuery(q) {
  const next = String(q || '').trim().toLowerCase();
  if (next === compSearchQuery) return;
  compSearchQuery = next;
  if (next && compListCollapsed) {
    compListCollapsed = false;
    try { localStorage.setItem('ogn_competition_list_collapsed', '0'); } catch (_) {}
  }
  renderCompLiveSummary();
}

$('btnTaskBuildResults')?.addEventListener('click', async () => {
  const entry = getActiveTaskEntry();
  const serverId = entry?.serverId;
  if (!serverId) { ctx.showToast('Publish/load a shared competition first.', 2600); return; }
  const token = String($('compAdminToken')?.value || '').trim() || getTaskPublishToken(serverId);
  if (!token) { ctx.showToast('Admin token required to generate results.', 3000); return; }
  const forceFinal = !!$('btnTaskForceFinal')?.checked;
  if (!confirm(forceFinal
    ? 'Generate final standings? Silent starters (no fix for 45+ min after everyone else landed) will be marked landed at their last fix. (admin action)'
    : 'Generate standings from last 24h tracks on server? (admin action)')) return;
  try {
    ctx.showToast('Generating results…', 2000); setTaskActionStatus('Generating cached results from 24h tracks…');
    const res = await fetch('ogn-proxy.php?competition_build_results=1', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id: serverId, token, force_final: forceFinal ? 1 : 0 }) });
    const data = await res.json().catch(()=>null);
    if (!res.ok || !data?.ok) { ctx.showToast('Generate failed: ' + (data?.error || res.status), 3500); return; }
    if (entry) { entry.cachedResults = data.results || null; saveSavedTasks(); }
    // Manual generate wins over live detection: show the server-built rows
    // immediately; subsequent live ticks keep re-scoring them.
    seedCompetitionFromResults(data.results?.rows || [], true);
    renderCachedCompetitionResults(data.results || null);
    if ($('btnTaskForceFinal')) $('btnTaskForceFinal').checked = false; // one-shot override
    const closed = Number(data.results?.closed_silent) || 0;
    const suffix = data.results?.final ? ' · FINAL' : ' · unofficial';
    ctx.showToast(`Results generated (${(data.results?.rows||[]).length} pilots${closed ? `, ${closed} silent closed` : ''})${suffix}.`, 2800);
    setTaskActionStatus(`Cached results ready (${(data.results?.rows||[]).length} pilots${closed ? `, ${closed} silent closed` : ''}${suffix}).`);
  } catch (_) { ctx.showToast('Generate failed.', 2600); }
});
$('sharedTaskList')?.addEventListener('click', e => {
  const del = e.target.closest('[data-shared-delete]');
  if (del) { e.stopPropagation(); deleteSharedCompetition(del.dataset.sharedDelete); return; }
  const pill = e.target.closest('[data-shared-task]');
  if (!pill) return;
  e.stopPropagation();
  loadSharedCompetitionById(pill.dataset.sharedTask, { sole: true });
});

function compPilotAddrInput() { return String($('compPilotAddr')?.value || '').trim(); }
function setCompPilotAddrInput(v) { const el = $('compPilotAddr'); if (el) el.value = v || ''; }
function compCurrentAuthToken(serverId) { return getTaskPublishToken(serverId) || String($('compAdminToken')?.value || '').trim() || null; }
$('btnCompPilotPick')?.addEventListener('click', () => {
  const addr = Array.from(ctx.selectedTracks.keys())[0];
  if (addr) setCompPilotAddrInput(addr);
  else ctx.showToast('Select an aircraft first.', 2000);
});
function persistActiveTaskOverrides() { persistTaskOverrides(activeTaskId); }
function toggleCompetitionPilot(addr, taskId) {
  const entry = (taskId ? savedTasks.find(t => t.id === taskId) : null) || getActiveTaskEntry();
  if (!entry?.task) { ctx.showToast('Load a competition task first.', 2200); return; }
  addr = compAddr(addr); if (!addr) return;
  withCompTask(entry.id, () => {
    const ov = overridesFor(entry.id);
    const exists = ov.add.includes(addr) || (!!participantsFor(entry.id).get(addr) && !ov.remove.includes(addr));
    mutateCompOverrides(o => {
      if (exists) { o.add = o.add.filter(x=>x!==addr); if (!o.remove.includes(addr)) o.remove.push(addr); o.retrieve = o.retrieve.filter(x=>x!==addr); }
      else { if (!o.add.includes(addr)) o.add.push(addr); o.remove = o.remove.filter(x=>x!==addr); }
    }, entry.id);
    ctx.render();
    ctx.showToast(exists ? 'Removed from competition list' : 'Added to competition list', 1600);
  });
}
function mutateCompOverrides(mutator, taskId) {
  const id = taskId ?? compTaskCtx ?? activeTaskId;
  const run = () => {
    let ov = normalizeCompOverrides(overridesFor(id));
    mutator(ov);
    ov = normalizeCompOverrides(ov);
    setOverridesFor(id, ov);
    if (id) compOverridesDirtyTasks.add(id);
    applyCompetitionOverrides();
    renderCompetitionParticipants();
    persistTaskOverrides(id);
    scheduleCompetitionSnapshotPush(true);
  };
  if (id && compTaskCtx !== id) return withCompTask(id, run);
  return run();
}
export function toggleCompetitionRetrieve(addr, taskId) {
  const entry = (taskId ? savedTasks.find(t => t.id === taskId) : null) || getActiveTaskEntry();
  if (!entry?.task) { ctx.showToast('Load a competition task first.', 2200); return; }
  addr = compAddr(addr); if (!addr) return;
  withCompTask(entry.id, () => {
    const on = compIsRetrieve(addr);
    mutateCompOverrides(o => {
      if (on) o.retrieve = o.retrieve.filter(x => x !== addr);
      else {
        if (!o.retrieve.includes(addr)) o.retrieve.push(addr);
        if (!o.add.includes(addr)) o.add.push(addr);
        o.remove = o.remove.filter(x => x !== addr);
      }
    }, entry.id);
    ctx.render();
    ctx.showToast(on ? 'Retrieve vehicle removed' : 'Marked as retrieve vehicle', 1600);
  });
}
$('btnCompPilotAdd')?.addEventListener('click', () => {
  const addr = compPilotAddrInput(); if (!addr) return;
  mutateCompOverrides(o => { if (!o.add.includes(addr)) o.add.push(addr); o.remove = o.remove.filter(x=>x!==addr); });
  ctx.showToast(`Pilot added: ${addr}`, 1800);
});
$('btnCompPilotRemove')?.addEventListener('click', () => {
  const addr = compPilotAddrInput(); if (!addr) return;
  mutateCompOverrides(o => { if (!o.remove.includes(addr)) o.remove.push(addr); o.add = o.add.filter(x=>x!==addr); o.retrieve = o.retrieve.filter(x=>x!==addr); });
  ctx.showToast(`Pilot removed: ${addr}`, 1800);
});
$('btnCompPilotRetrieve')?.addEventListener('click', () => {
  const addr = compPilotAddrInput(); if (!addr) return;
  toggleCompetitionRetrieve(addr);
});
$('compPilotList')?.addEventListener('click', e => {
  const flag = e.target.closest('[data-pilot-flag]');
  if (flag) { toggleCompetitionPilot(flag.dataset.pilotFlag); renderCompPilots(); return; }
  const ret = e.target.closest('[data-pilot-retrieve]');
  if (ret) { toggleCompetitionRetrieve(ret.dataset.pilotRetrieve); renderCompPilots(); }
});
$('compPilotSearch')?.addEventListener('input', e => { compPilotSearchVal = e.target.value || ''; renderCompPilots(); });
$('btnCompSaveOverrides')?.addEventListener('click', async () => {
  const entry = getActiveTaskEntry();
  const serverId = entry?.serverId;
  if (!serverId) { ctx.showToast('Publish/load a shared competition first.', 2600); return; }
  const token = compCurrentAuthToken(serverId);
  if (!token) { ctx.showToast('Uploader token (this browser) or admin token required.', 3000); return; }
  try {
    const res = await fetch('ogn-proxy.php?competition_update=1', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id: serverId, token, pilot_overrides: competitionPilotOverrides }) });
    const data = await res.json().catch(()=>null);
    if (!res.ok || !data?.ok) { ctx.showToast('Save failed: ' + (data?.error || res.status), 3000); return; }
    ctx.showToast('Pilot overrides saved.', 2200);
  } catch (_) { ctx.showToast('Save failed.', 2400); }
});
$('taskModeFlat')?.addEventListener('click', () => { taskPrefs.mode3d = 'flat'; saveTaskPrefs(); syncTaskSettingsUI(); sync3DTask(); });
$('taskModeVolumes')?.addEventListener('click', () => { taskPrefs.mode3d = 'volumes'; saveTaskPrefs(); syncTaskSettingsUI(); sync3DTask(); });
// Opacity slider live update without rebuilding volume geometry (the
// sig-guarded sync3DTask rebuilds once on the next structural sync).
function applyTaskOpacityLive() {
  const baseAlpha = Math.max(0.02, Math.min(1, Number(taskPrefs.fillOpacity) || 0.18));
  const wallAlpha = baseAlpha * (0.45 + 0.55 * baseAlpha);
  const walk = o => (o?.children || []).forEach(c => {
    if (c.isMesh && c.material) {
      if (c.userData.taskKind === 'wall') c.material.opacity = wallAlpha;
      else if (c.userData.taskKind === 'cap') c.material.opacity = baseAlpha;
    }
    walk(c);
  });
  try { walk(ctx.s3dArrowLayer?.taskGroup); } catch (_) {}
  try { if (ctx.map3d?.getLayer('ogn-3d-task-fill')) ctx.map3d.setPaintProperty('ogn-3d-task-fill', 'fill-opacity', Math.max(0, taskPrefs.fillOpacity)); } catch (_) {}
}
$('taskOpacity')?.addEventListener('input', e => {
  taskPrefs.fillOpacity = Math.max(0, Math.min(1, Number(e.target.value) / 100));
  saveTaskPrefs();
  // update 2D styles
  taskLayer.setStyle(f => {
    const p = f?.properties || {};
    if (p.__featureType === 'course') return { color: p.__color || '#38bdf8', weight: 3, opacity: 0.95, dashArray: '8 5' };
    if (p.__featureType === 'cylinder') return { color: p.__color || '#f5c451', weight: 2, opacity: 0.9, fillColor: p.__color || '#f5c451', fillOpacity: taskPrefs.fillOpacity };
    return { color: p.__color || '#fff', weight: 1, opacity: 0.8 };
  });
  applyTaskOpacityLive();
});
$('taskShowLabels')?.addEventListener('change', e => { taskPrefs.showLabels = !!e.target.checked; saveTaskPrefs(); syncTaskLayer(); });
const compAutoTop3El = $('compAutoTop3');
if (compAutoTop3El) {
  compAutoTop3El.checked = compAutoTop3Enabled;
  compAutoTop3El.addEventListener('change', e => {
    compAutoTop3Enabled = !!e.target.checked;
    try { localStorage.setItem('ogn_comp_auto_top3', compAutoTop3Enabled ? '1' : '0'); } catch (_) {}
    scheduleAutoTopSync();
  });
}
$('compVisibleTasks')?.addEventListener('change', e => {
  const cb = e.target.closest?.('[data-task-visible]');
  if (cb) setEntryVisible(cb.dataset.taskVisible, !!cb.checked);
});

$('savedTaskList')?.addEventListener('click', e => {
  const eye = e.target.closest('[data-task-eye]');
  if (eye) {
    e.stopPropagation();
    const id = eye.dataset.taskEye;
    const entry = savedTasks.find(t => t.id === id);
    if (entry && id !== activeTaskId) {
      entry.visible = entry.visible === false;
      saveSavedTasks();
      syncTaskLayer();
      renderSavedTasks();
    }
    return;
  }
  const del = e.target.closest('[data-task-delete]');
  if (del) {
    e.stopPropagation();
    const id = del.dataset.taskDelete;
    const entry = savedTasks.find(t => t.id === id);
    savedTasks = savedTasks.filter(t => t.id !== id);
    if (activeTaskId === id) { activeTaskId = null; saveActiveTaskId(); competitionPilotOverrides = { add: [], remove: [], retrieve: [] }; resetCompetitionParticipants(id); }
    saveSavedTasks();
    syncTaskLayer();
    if (entry) ctx.showToast(`Removed task "${entry.name}"`, 2000);
    return;
  }
  const pill = e.target.closest('[data-task]');
  if (!pill) return;
  e.stopPropagation();
  const id = pill.dataset.task;
  const entry = savedTasks.find(t => t.id === id);
  if (!entry) return;
  activeTaskId = id;
  saveActiveTaskId();
  deactivateOtherEntries(id);
  competitionPilotOverrides = normalizeCompOverrides(entry.pilotOverrides || { add: [], remove: [], retrieve: [] });
  resetCompetitionParticipants();
  syncTaskLayer();
  refreshSharedTaskState(entry);
  const b = taskBounds(entry.task);
  if (b?.isValid()) ctx.map.fitBounds(b.pad(0.15), { maxZoom: 13 });
});

$('compParticipantsList')?.addEventListener('click', e => {
  const ret = e.target.closest('[data-comp-retrieve]');
  if (ret) {
    e.stopPropagation();
    const addr = ret.dataset.compRetrieve;
    if (!addr) return;
    setCompPilotAddrInput(addr);
    toggleCompetitionRetrieve(addr);
    return;
  }
  const row = e.target.closest('[data-comp-focus]');
  if (!row) return;
  e.stopPropagation();
  const addr = row.dataset.compFocus;
  if (!addr) return;
  compDetailAddr = addr;
  renderCompetitionParticipants();
  const a = ctx.findAircraftByAddress(addr);
  if (a) ctx.openAircraftOnMap(addr, a);
  else ctx.showToast('Pilot not currently in live view.', 2200);
});

function taskPublishTokens() {
  try { return JSON.parse(localStorage.getItem('ogn_comp_pub_tokens') || '{}') || {}; } catch (_) { return {}; }
}
function saveTaskPublishToken(id, token) {
  try { const m = taskPublishTokens(); m[id] = token; localStorage.setItem('ogn_comp_pub_tokens', JSON.stringify(m)); } catch (_) {}
}
function getTaskPublishToken(id) { return taskPublishTokens()[id] || null; }

function activeTaskShareUrl() {
  const entry = getActiveTaskEntry();
  const id = entry?.serverId;
  if (!id) return null;
  const u = new URL(window.location.href);
  u.searchParams.set('task', id);
  return u.toString();
}
function downloadActiveTask() {
  const task = activeTask();
  if (!task) return;
  const name = (task.name || 'task').replace(/[^a-z0-9._-]+/gi, '_').slice(0, 60) || 'task';
  const blob = new Blob([JSON.stringify(task, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name + '.xctsk';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function publishActiveTask(retryAfterDelete = false) {
  const entry = getActiveTaskEntry();
  const task = entry?.task;
  if (!entry || !task) return;
  const needs = taskRequiresMeta(task);
  if (needs.nameMissing || needs.timeMissing) { ctx.showToast('Name, date and SSS time are required before publish.', 3200); return; }
  try {
    // The file gate is the single source of truth for starts_at (unless the
    // user edited the start rules): recomputing from the displayed sssTime
    // can bake in a drifted clock (e.g. gate+240 s) — repair first, then
    // prefer timeGatesMs[0]. The server applies the same rule on publish.
    repairTaskStartFromGate(task);
    const gateMs0 = Number((Array.isArray(task.timeGatesMs) ? task.timeGatesMs : [])[0]);
    const startsAtMs = (task.startModeSource !== 'edited' && Number.isFinite(gateMs0) && gateMs0 > 0)
      ? gateMs0
      : ((task.date && task.sssTime) ? taskLocalToEpochMs(task.date, task.sssTime, task.tz || null) : NaN);
    const startsAt = Number.isFinite(startsAtMs) ? Math.floor(startsAtMs / 1000) : 0;
    const res = await fetch('ogn-proxy.php?competition_publish=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: task.name, task, starts_at: startsAt,
        ends_at: Number(task.endEpochMs) > 0 ? Math.floor(Number(task.endEpochMs) / 1000) : null,
        date: task.date, sss_time: task.sssTime, tz: task.tz || null })
    });
    const data = await res.json().catch(() => null);
    if (res.status === 409 && data?.error === 'task_exists') {
      const existingId = String(data.id || '');
      // An admin (or the original uploader) can replace the shared record.
      const authToken = String($('compAdminToken')?.value || '').trim()
        || (existingId ? getTaskPublishToken(existingId) : '');
      if (authToken && existingId && !retryAfterDelete && confirm('An identical task is already published. Delete it and upload this task as new?')) {
        try {
          const delRes = await fetch('ogn-proxy.php?competition_delete=1', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: existingId, token: authToken })
          });
          const delData = await delRes.json().catch(() => null);
          if (delRes.ok && delData?.ok) {
            for (const t of savedTasks) { if (t.serverId === existingId) t.serverId = null; }
            saveSavedTasks();
            ctx.showToast('Existing task deleted. Publishing again…', 1800);
            return publishActiveTask(true);
          }
          ctx.showToast('Could not delete the existing task: ' + (delData?.error || delRes.status), 3400);
        } catch (_) { ctx.showToast('Could not delete the existing task.', 2800); }
        setTaskActionStatus('Publish blocked: existing task could not be deleted.');
        return;
      }
      ctx.showToast('Identical task already published on the server.', 3600);
      setTaskActionStatus(authToken ? 'Publish cancelled: existing task kept.' : 'Publish denied: admin token needed to replace it.');
      return;
    }
    if (!res.ok || !data || data.error) { ctx.showToast('Publish failed: ' + (data?.error || res.status), 3200); return; }
    if (data.deduped) { ctx.showToast('Task already published (same task).', 2600); }
    if (data.competition?.id) {
      entry.serverId = data.competition.id;
      entry.serverExpiresAt = Number(data.competition.expires_at) || null;
      if (data.delete_token) saveTaskPublishToken(data.competition.id, data.delete_token);
      saveSavedTasks(); renderSavedTasks(); renderTaskSummary();
      const url = activeTaskShareUrl();
      if (url) { try { await navigator.clipboard.writeText(url); ctx.showToast('Published. Share link copied.', 3200); } catch(_) { ctx.showToast('Published. Task ID: ' + data.competition.id, 3200); } }
      else ctx.showToast('Published.', 2200);
      setTaskActionStatus(data.results_error ? 'Published · standings generation failed'
        : `Published · ${data.results?.rows || 0} pilots in server standings`);
      loadSharedCompetitions();
    }
  } catch (err) { console.warn('publish failed', err); ctx.showToast('Publish failed.', 2600); setTaskActionStatus('Publish failed.'); }
}
async function deleteSharedCompetition(id) {
  const token = getTaskPublishToken(id) || String($('compAdminToken')?.value || '').trim();
  if (!token) { ctx.showToast('Uploader token (this browser) or admin token required.', 2800); return; }
  if (!confirm('Delete this shared competition?')) return;
  try {
    const res = await fetch('ogn-proxy.php?competition_delete=1', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({id, token}) });
    const data = await res.json().catch(()=>null);
    if (!res.ok || !data?.ok) { ctx.showToast('Delete failed: ' + (data?.error || res.status), 2800); return; }
    for (const t of savedTasks) { if (t.serverId === id) t.serverId = null; }
    saveSavedTasks();
    ctx.showToast('Competition deleted.', 2000);
    loadSharedCompetitions();
  } catch (_) { ctx.showToast('Delete failed.', 2400); }
}

function fmtSharedTimer(startsSec, nowSec) {
  const d = Math.round((Number(startsSec) || 0) - nowSec);
  const s = Math.abs(d);
  const pad = n => String(n).padStart(2, '0');
  return `${d >= 0 ? 'T−' : 'T+'}${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}
const COMP_SHARED_END_FALLBACK_SEC = 6 * 3600;
const COMP_FINAL_RETENTION_SEC = 24 * 3600;
// Shared rows carry ends_at only when the task has an explicit deadline; the
// client scores the task until taskEndMs = explicit end or SSS + 6h, so the
// shared dot uses the same window.
function sharedTaskEndSec(startsSec, endsSec) {
  const starts = Number(startsSec) || 0;
  const ends = Number(endsSec) || 0;
  if (ends > 0) return ends;
  return starts > 0 ? starts + COMP_SHARED_END_FALLBACK_SEC : 0;
}
function sharedTaskIsLive(startsSec, endsSec, nowSec) {
  const starts = Number(startsSec) || 0;
  const end = sharedTaskEndSec(starts, endsSec);
  return starts > 0 && end > 0 && nowSec >= starts && nowSec < end;
}
function sharedTaskHasEnded(startsSec, endsSec, nowSec) {
  const starts = Number(startsSec) || 0;
  const end = sharedTaskEndSec(starts, endsSec);
  return starts > 0 && end > 0 && nowSec >= end;
}
// Final results are published once the server stamps results_final_at
// (results.built_at with final:true); keep the shared row 24 h after that.
function sharedFinalExpired(row, nowSec) {
  const finalAt = Number(row?.final_at) || 0;
  return finalAt > 0 && nowSec >= finalAt + COMP_FINAL_RETENTION_SEC;
}
// New-competition banner (mirrors the emergency banner): shown for the
// newest published task that has not ended, is not already active, and was
// not dismissed/loaded in this browser before. Detection runs on every
// shared-list fetch (panel open / manual refresh / the 60 s poll below);
// the seen set persists in localStorage so × or Jump silences it on reload.
const COMP_BANNER_SEEN_KEY = 'ogn_comp_banner_seen_v1';
let compBannerTasks = []; // [{id, starts, name}] tasks shown in new-comp banner
let sharedListSig = ''; // signature of the rows renderSharedTaskList last painted
let sharedTaskRows = []; // last fetched shared rows (used to re-render on expiry)
function compBannerSeenIds() {
  try { const v = JSON.parse(localStorage.getItem(COMP_BANNER_SEEN_KEY) || '[]'); return new Set(Array.isArray(v) ? v.map(String) : []); } catch (_) { return new Set(); }
}
function markCompBannerSeen(id) {
  if (!id) return;
  try {
    const seen = compBannerSeenIds();
    if (seen.has(String(id))) return;
    seen.add(String(id));
    localStorage.setItem(COMP_BANNER_SEEN_KEY, JSON.stringify([...seen].slice(-50)));
  } catch (_) {}
}
// Replay-ready banner (user request Dec 16 2026): top-of-map announcement
// that the primary task's final results exist, with a Play button into the
// roster replay. Shown only while results are final, replay is not already
// running, and this exact results build (serverId|results_hash) was not
// dismissed/played before (persisted seen set, same pattern as above).
const COMP_REPLAY_BANNER_SEEN_KEY = 'ogn_comp_replay_banner_seen_v1';
let compReplayBannerKey = null;
function compReplayBannerSeenIds() {
  try { const v = JSON.parse(localStorage.getItem(COMP_REPLAY_BANNER_SEEN_KEY) || '[]'); return new Set(Array.isArray(v) ? v.map(String) : []); } catch (_) { return new Set(); }
}
function markCompReplayBannerSeen(key) {
  if (!key) return;
  try {
    const seen = compReplayBannerSeenIds();
    if (seen.has(String(key))) return;
    seen.add(String(key));
    localStorage.setItem(COMP_REPLAY_BANNER_SEEN_KEY, JSON.stringify([...seen].slice(-50)));
  } catch (_) {}
}
function compReplayBannerKeyFor(entry) {
  if (!entry || !compReplayReady(entry)) return null;
  return `${entry.serverId || entry.id}|${entry.cachedResults?.results_hash || entry.cachedResults?.built_at || 0}`;
}
function syncCompReplayBanner() {
  const banner = $('compReplayBanner');
  if (!banner) return;
  const entry = getActiveTaskEntry();
  const key = entry ? compReplayBannerKeyFor(entry) : null;
  const replaying = typeof G !== 'undefined' && G.replayActive;
  if (replaying && key) markCompReplayBannerSeen(key);
  if (!key || replaying || compReplayBannerSeenIds().has(key)) {
    banner.classList.remove('show');
    compReplayBannerKey = null;
    return;
  }
  const taskName = entry.task?.name || entry.name || 'Task';
  const resultSummary = entry.cachedResults?.summary || compResultsSummary(entry.cachedResults?.rows);
  const rosterTotal = (overridesFor(entry.id).add || []).length || resultSummary.total;
  const tally = resultSummary.goal > 0 && rosterTotal > 0 ? ` · ${resultSummary.goal}/${rosterTotal} made goal` : '';
  const msg = `🏁 Replay final results — ${taskName}${tally}`;
  const txt = $('compReplayBannerText');
  if (txt && txt.textContent !== msg) txt.textContent = msg;
  banner.classList.add('show');
  compReplayBannerKey = key;
}
function syncCompBannerHeight() {
  const b = $('compBanner');
  if (!b) return;
  const host = b.closest?.('.map-wrap') || document.documentElement;
  const h = b.classList.contains('show') ? Math.ceil(b.offsetHeight || 0) : 0;
  host.style.setProperty('--comp-banner-h', `${h > 0 ? h : 34}px`);
}
function hideCompBanner() {
  compBannerTasks = [];
  const b = $('compBanner');
  if (b) { b.classList.remove('show'); const items = $('compBannerItems'); if (items) items.innerHTML = ''; }
  syncCompBannerHeight();
}
function compBannerLocalDayKey(startsSec) {
  const d = new Date((Number(startsSec) || 0) * 1000);
  if (!Number.isFinite(d.getTime()) || !startsSec) return '';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function renderCompBannerItems() {
  const items = $('compBannerItems');
  if (!items) return;
  const nowSec = Math.floor(Date.now() / 1000);
  items.innerHTML = compBannerTasks.map(t => {
    const name = ctx.esc(t.name || 'Task');
    const timer = t.starts ? `<span class="comp-banner-timer" data-banner-starts="${t.starts}">${fmtSharedTimer(t.starts, nowSec)}</span>` : '';
    return `<div class="comp-banner-item"><span class="comp-banner-text">🏁 New competition: ${name}</span>${timer}<button type="button" class="comp-banner-jump" data-banner-jump="${ctx.esc(t.id)}">Jump</button></div>`;
  }).join('');
  syncCompBannerHeight();
}
function updateCompNewBanner(rows) {
  const banner = $('compBanner');
  if (!banner || !Array.isArray(rows)) return;
  const activeServerId = getActiveTaskEntry()?.serverId || null;
  const nowSec = Math.floor(Date.now() / 1000);
  const candidates = rows.filter(r => {
    if (!r?.id || r.id === activeServerId) return false;
    if (sharedFinalExpired(r, nowSec)) return false;
    const starts = Number(r.starts_at) || 0;
    const ends = Number(r.ends_at) || 0;
    if (starts > 0) return !sharedTaskHasEnded(starts, ends, nowSec);
    return !(ends && nowSec > ends);
  });
  if (!candidates.length) { hideCompBanner(); return; }
  const tsOf = r => Number(r.starts_at) || Number(r.created_at) || 0;
  const seen = compBannerSeenIds();
  const unseen = candidates.filter(r => !seen.has(String(r.id)));
  if (!unseen.length) { hideCompBanner(); return; }
  unseen.sort((a, b) => tsOf(b) - tsOf(a));
  // Latest unseen by SSS/start time; show all unseen tasks from that same local day.
  const latest = unseen[0];
  const latestTs = tsOf(latest);
  const latestDay = compBannerLocalDayKey(latestTs);
  const dayTasks = latestDay ? unseen.filter(r => compBannerLocalDayKey(tsOf(r)) === latestDay) : [latest];
  const shown = dayTasks.slice();
  // Silence unseen tasks outside the shown day group so they never surface later.
  for (const r of unseen) {
    if (!shown.some(s => s.id === r.id)) markCompBannerSeen(r.id);
  }
  if (!shown.length) { hideCompBanner(); return; }
  shown.sort((a, b) => tsOf(a) - tsOf(b));
  compBannerTasks = shown.map(r => ({ id: String(r.id), starts: Number(r.starts_at) || 0, name: r.name || 'Task' }));
  renderCompBannerItems();
  banner.classList.add('show');
  syncCompBannerHeight();
}
async function jumpToBannerTask(id) {
  id = id || compBannerTasks[0]?.id;
  if (!id) return;
  markCompBannerSeen(id);
  compBannerTasks = compBannerTasks.filter(t => t.id !== id);
  if (!compBannerTasks.length) hideCompBanner(); else renderCompBannerItems();
  closeCompetitions(false);
  ctx.revealMapForListAction?.();
  await loadSharedCompetitionById(id, { sole: true });
  // Re-frame in case the map was still paused (mobile list exit) during the
  // load's own fitBounds — the same retry btnTaskZoom does, gated on this
  // task actually becoming active so a failed load never zooms the old task.
  if (getActiveTaskEntry()?.serverId === id) {
    const b = taskBounds(activeTask());
    if (b?.isValid()) ctx.map.fitBounds(b.pad(0.15), { maxZoom: 13 });
  }
}
$('compBannerItems')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-banner-jump]');
  if (btn) { e.stopPropagation(); jumpToBannerTask(btn.dataset.bannerJump); }
});
$('compBannerClose')?.addEventListener('click', () => {
  for (const t of compBannerTasks) markCompBannerSeen(t.id);
  hideCompBanner();
});
if (typeof ResizeObserver !== 'undefined') {
  const compBannerEl = $('compBanner');
  if (compBannerEl) new ResizeObserver(syncCompBannerHeight).observe(compBannerEl);
}
$('compReplayBannerPlay')?.addEventListener('click', () => {
  const entry = getActiveTaskEntry();
  if (!entry) return;
  if (compReplayBannerKey) markCompReplayBannerSeen(compReplayBannerKey);
  syncCompReplayBanner();
  startCompReplay(entry.id);
});
$('compReplayBannerClose')?.addEventListener('click', () => {
  if (compReplayBannerKey) markCompReplayBannerSeen(compReplayBannerKey);
  syncCompReplayBanner();
});
function tickSharedTimers() {
  const nowSec = Math.floor(Date.now() / 1000);
  let headerExpired = false;
  document.querySelectorAll('#sharedTaskList [data-shared-task]').forEach(btn => {
    const starts = Number(btn.dataset.starts) || 0;
    const finalAt = Number(btn.dataset.finalAt) || 0;
    if (finalAt > 0 && nowSec >= finalAt + COMP_FINAL_RETENTION_SEC) { headerExpired = true; return; }
    const timerEl = btn.querySelector('.comp-shared-timer');
    if (timerEl) {
      const txt = fmtSharedTimer(starts, nowSec);
      if (timerEl.textContent !== txt) timerEl.textContent = txt;
    }
    const dot = btn.querySelector('.comp-live-dot');
    if (dot) {
      const ends = Number(btn.dataset.ends) || 0;
      const live = sharedTaskIsLive(starts, ends, nowSec);
      const ended = sharedTaskHasEnded(starts, ends, nowSec);
      dot.hidden = !(live || ended);
      dot.classList.toggle('is-ended', ended);
    }
  });
  if (headerExpired && sharedTaskRows.length) renderSharedTaskList(sharedTaskRows);
  document.querySelectorAll('#compBanner [data-banner-starts]').forEach(el => {
    const starts = Number(el.dataset.bannerStarts) || 0;
    if (!starts) return;
    const txt = fmtSharedTimer(starts, nowSec);
    if (el.textContent !== txt) el.textContent = txt;
  });
}
async function fetchSharedCompetitionRows() {
  const res = await fetch('ogn-proxy.php?competitions=1', { cache: 'no-store' });
  const data = await res.json().catch(() => null);
  return Array.isArray(data?.competitions) ? data.competitions : [];
}
function renderSharedTaskList(rows) {
  const list = $('sharedTaskList');
  const block = $('sharedBlock');
  if (!list) return;
  sharedTaskRows = Array.isArray(rows) ? rows : [];
  sharedListSig = sharedTaskRows.map(r => `${r.id}|${r.created_at || 0}|${r.starts_at || 0}|${r.ends_at || 0}`).join(',');
  const nowSec = Math.floor(Date.now() / 1000);
  const shownRows = sharedTaskRows.filter(r => !sharedFinalExpired(r, nowSec));
  if (!shownRows.length) {
      // Always-visible block, but an empty list stays compact: the block
      // collapses to just its (non-toggle) title + loader row.
      list.innerHTML = '<span class="airspace-empty">No shared competitions (24h).</span>';
      if (block) block.hidden = true;
      return;
    }
    if (block) block.hidden = false;
    list.innerHTML = shownRows.map(r => {
      const starts = Number(r.starts_at) || 0;
      const ends = Number(r.ends_at) || 0;
      const finalAt = Number(r.final_at) || 0;
      const timer = starts ? `<span class="comp-shared-timer" data-starts="${starts}">${fmtSharedTimer(starts, nowSec)}</span>` : '';
      const meta = [timer, r.distance_km ? (Number(r.distance_km).toFixed(1)+'km') : ''].filter(Boolean).join(' · ');
      const canDelete = !!getTaskPublishToken(r.id) || !!String($('compAdminToken')?.value||'').trim();
      const live = sharedTaskIsLive(starts, ends, nowSec);
      const ended = sharedTaskHasEnded(starts, ends, nowSec);
      const isActiveShared = getActiveTaskEntry()?.serverId === r.id;
      // Name shrinks/ellipsizes; meta (T± timer + km) never clips — the old
      // single-text pill capped at 150px hid the timer on long-named tasks.
      return `<span class="bookmark-item airspace-item${isActiveShared ? ' is-active' : ''}"><button type="button" class="bookmark-pill" data-shared-task="${ctx.esc(r.id)}" data-starts="${starts}" data-ends="${ends}" data-expires="${Number(r.expires_at) || 0}" data-final-at="${finalAt}" title="Load ${ctx.esc(r.name||'Task')}"${isActiveShared ? ' aria-current="true"' : ''}><span class="comp-live-dot${ended ? ' is-ended' : ''}" ${live || ended ? '' : 'hidden'}></span><span class="comp-shared-name">${ctx.esc(r.name||'Task')}</span>${meta?`<span class="comp-shared-meta">· ${meta}</span>`:''}</button>${canDelete?`<button type="button" class="bookmark-delete icon-close" data-shared-delete="${ctx.esc(r.id)}" title="Delete shared competition" aria-label="Delete">×</button>`:''}</span>`;
    }).join('');
}
async function loadSharedCompetitions() {
  const list = $('sharedTaskList');
  const block = $('sharedBlock');
  if (list) list.innerHTML = '<span class="airspace-empty">Loading…</span>';
  if (block) block.hidden = false;
  try {
    const rows = await fetchSharedCompetitionRows();
    renderSharedTaskList(rows);
    updateCompNewBanner(rows);
  } catch (err) {
    if (list) list.innerHTML = '<span class="airspace-empty">Could not load shared competitions.</span>';
    if (block) block.hidden = true;
  }
}
let compBannerPollInFlight = false;
async function pollSharedNewCompetitions() {
  if (compBannerPollInFlight) return;
  compBannerPollInFlight = true;
  try {
    const rows = await fetchSharedCompetitionRows();
    const sig = rows.map(r => `${r.id}|${r.created_at || 0}|${r.starts_at || 0}|${r.ends_at || 0}`).join(',');
    if (sig !== sharedListSig && $('sharedTaskList')) renderSharedTaskList(rows);
    updateCompNewBanner(rows);
  } catch (_) { /* silent: auxiliary banner poll */ }
  finally { compBannerPollInFlight = false; }
}
let compSharedLoadSeq = 0;
export async function loadSharedCompetitionById(id, opts = {}) {
  if (!id) return;
  const seq = ++compSharedLoadSeq;
  try {
    const res = await fetch('ogn-proxy.php?competition_id=' + encodeURIComponent(id), { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    // A newer load (another pill or a banner jump) superseded this one:
    // applying this response would overwrite it with older state.
    if (seq !== compSharedLoadSeq) return;
    const comp = data?.competition;
    if (!res.ok || !comp || !comp.task) { ctx.showToast(`Competition not found (may have expired): ${id}`, 3200); return; }
    const task = comp.task;
    task.name = comp.name || task.name || 'Competition task';
    if (comp.starts_at) {
      // Upload/SSS instant as the date fallback, shown in the task zone (the
      // old code mixed a UTC date with a browser-local time).
      const upMs = Number(comp.starts_at) * 1000;
      const zone = compTaskLocationTz(task) || task.tz || null;
      task.date = task.date || compDateInZone(upMs, zone);
      task.sssTime = task.sssTime || compTimeHm(upMs, zone);
    }
    computeTaskMeta(task);
    task.tz = compTaskLocationTz(task) || task.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    const entry = { id: 'srv_' + comp.id, serverId: comp.id, serverExpiresAt: Number(comp.expires_at) || null, name: task.name, task, enabled: true, cachedResults: comp.results || null, pilotOverrides: normalizeCompOverrides(comp.pilot_overrides), visible: true, color: null };
    // replace existing same serverId
    savedTasks = savedTasks.filter(t => t.serverId !== comp.id);
    savedTasks.push(entry);
    activeTaskId = entry.id;
    saveActiveTaskId();
    applyPrimaryOnlyVisibility();
    competitionPilotOverrides = normalizeCompOverrides(comp.pilot_overrides);
    saveSavedTasks();
    // Panel pill selection only (opts.sole): deactivate every other task.
    if (opts.sole) deactivateOtherEntries(entry.id);
    resetCompetitionParticipants();
    seedCompetitionParticipants(comp.participants, entry.id);
    // The pushed snapshot can be hours/days old (e.g. no GOAL rows at all).
    // Server-built results and their seed summary are authoritative — apply
    // them here too, as refreshSharedTaskState() does on the autoload path.
    // Roster-only tasks seed from results too: the builder roster-filters
    // rows when flymaster.rosterOnly is set, so this restores standings
    // after a reload instead of leaving only the armed snapshot behind.
    if (comp.results?.rows?.length) seedCompetitionFromResults(comp.results.rows, true, entry.id);
    if (comp.results?.seed) applyCompetitionSeed(comp.results.seed, entry.id);
    syncTaskLayer();
    renderSavedTasks();
    renderTaskSummary();
    if (comp.results) renderCachedCompetitionResults(comp.results);
    renderCompetitionParticipants();
    const b = taskBounds(task);
    if (b?.isValid()) ctx.map.fitBounds(b.pad(0.15), { maxZoom: 13 });
    ctx.showToast(`Loaded competition "${task.name}"`, 2600);
    checkFlymasterExpiry();
    syncFlymasterConfig();
    checkAirtribuneExpiry();
    syncAirtribuneConfig();
  } catch (err) { console.warn('load competition failed', err); ctx.showToast('Could not load competition.', 2600); }
}
// Seed the LIVE participants store from server-built result rows (backfill for
// a task published mid-race). Only started/goal/landed rows; 'armed' is live
// territory. Replay scoring has its own isolated store (replayCompStore), so
// seeding the live store during a replay can never overwrite the replay moment
// (Top-10 reads only the replay store; the sidebar reads live).
function seedCompetitionFromResults(rows, force = false, entryId = null) {
  if (entryId != null && compTaskCtx !== entryId) return withCompStoreScope('live', () => withCompTask(entryId, () => seedCompetitionFromResults(rows, force, null)));
  if (compStoreScope !== 'live') return withCompStoreScope('live', () => seedCompetitionFromResults(rows, force, entryId));
  if (!Array.isArray(rows)) return 0;
  const entryIdNow = compTaskCtx ?? activeTaskId;
  const task = (entryIdNow ? savedTasks.find(t => t.id === entryIdNow)?.task : null) || activeTask();
  let n = 0;
  for (const r of rows) {
    const addr = compAddr(r?.address);
    if (!addr || compIsRemoved(addr)) continue;
    if (compRosterBlocks(task, entryIdNow, addr)) continue;
    if (r.status !== 'started' && r.status !== 'goal' && r.status !== 'landed') continue;
    const prev = participantsFor().get(addr);
    if (prev && !force) {
      // Monotonic merge: live state wins UNLESS the server row is strictly
      // ahead — higher status rank, or same rank with more TPs / more km.
      // A browser whose live scoring froze a pilot early (feed gap missed a
      // cylinder) otherwise never converges to builder state without a
      // reload, while a browser ahead of a stale builder must not be
      // downgraded by it. Landed/goal-frozen locals only upgrade to a
      // server goal; force paths (reload/Generate) remain the escape hatch.
      const rankOf = s => s === 'goal' ? 3 : s === 'landed' ? 2 : s === 'started' ? 1 : 0;
      const localRank = rankOf(prev.status), srvRank = rankOf(r.status);
      const localFrozen = prev.status === 'landed' || prev.status === 'goal' || !!prev.frozen;
      let ahead = false;
      if (!localFrozen && srvRank > localRank) ahead = true;
      else if (!localFrozen && srvRank === localRank && srvRank >= 1) {
        const stp = Number(r.tpIndexReached) || 0, ltp = Number(prev.tpIndexReached) || 0;
        if (stp > ltp) ahead = true;
        else if (stp === ltp && (Number(r.bestMadeKm) || 0) > (Number(prev.bestMadeKm) || 0) + 0.01) ahead = true;
      } else if (localFrozen && prev.status === 'landed' && r.status === 'goal') ahead = true;
      if (!ahead) continue;
    }
    participantsFor().set(addr, {
      ...compNormaliseSeedTimes({ ...r }),
      name: compBestName(addr, r.name, prev?.name),
      // Preserve live-resolved type/packet when the row lacks them (older
      // server builds emit typeless rows; wiping type reset every seeded
      // hang glider to the paraglider fallback).
      type: Number(r.type) > 0 ? Number(r.type) : prev?.type,
      aprsPacket: r.aprsPacket || prev?.aprsPacket || '',
      lastInside: prev ? (prev.lastInside ?? null) : null,
      lastSeenMs: prev ? Math.max(prev.lastSeenMs || 0, r.startedAtMs || 0) : (r.finishedAtMs || r.essAtMs || r.startedAtMs || Date.now()),
      retrieve: prev ? (prev.retrieve || compIsRetrieve(addr)) : compIsRetrieve(addr),
      address: addr,
      source: 'server',
    });
    n++;
  }
  if (n) { autoTopSeedEpoch++; applyCompetitionOverrides(); renderCompetitionParticipants(); }
  return n;
}
// Re-score a seeded participant from its last known position using the current
// progress model — snapshots/results pushed by older builds carry stale made/avg.
function recomputeSeededProgress(task, p) {
  if (!task || !p || !Number.isFinite(p.lastLat) || !Number.isFinite(p.lastLon)) return p;
  // A landed pilot's distance/time are frozen; never re-score them from the
  // last position (which may now be stale or a resumed-but-still-landed fix).
  if ((p.status === 'landed' || p.status === 'goal' || p.frozen) && Number.isFinite(p.frozenMadeKm)) {
    p.madeKm = p.frozenMadeKm;
    p.bestMadeKm = Math.max(Number(p.bestMadeKm) || 0, p.madeKm);
    p.avgKmh = compPlausibleKmh(p.frozenAvgKmh);
    if (p.avgKmh == null) {
      const elapsedHr = compElapsedHours(p.startedAtMs, p.landedAtMs || p.finishedAtMs);
      p.avgKmh = elapsedHr ? compPlausibleKmh(p.frozenMadeKm / elapsedHr) : null;
    }
    return p;
  }
  try {
    const prog = computeTaskProgress(task, { lat: p.lastLat, lon: p.lastLon }, p);
    if (prog) {
      p.tpIndexReached = prog.tpIndexReached;
      p.madeKm = prog.madeKm;
      p.bestMadeKm = Math.max(Number(p.bestMadeKm) || 0, prog.finished ? prog.goalMadeKm : prog.madeKm);
      p.remainingKm = prog.remainingKm;
      p.totalKm = prog.totalKm;
      p.nextIdx = prog.nextIdx; p.goalIdx = prog.goalIdx; p.essIdx = prog.essIdx;
      const elapsedHr = compElapsedHours(p.startedAtMs,
        p.finishedAtMs || p.lastSeenMs || ctx.serverNow());
      p.avgKmh = (elapsedHr && Number.isFinite(p.madeKm))
        ? compPlausibleKmh(p.madeKm / elapsedHr)
        : null;
    }
  } catch (_) {}
  return p;
}
// Seed payloads mix epoch seconds (older snapshot pushes) and ms —
// normalise every timestamp field once at the seeding boundary so
// displays/comparisons never subtract seconds from ms (the +498761h
// gap-to-leader bug, Porterville Task 3 on a phone client 2026-12-15).
function compNormaliseSeedTimes(p) {
  if (!p || typeof p !== 'object') return p;
  for (const f of ['startedAtMs', 'essAtMs', 'finishedAtMs', 'landedAtMs', 'armedAtMs', 'lastSeenMs', 'lastReceiptMs']) {
    if (p[f] != null && Number(p[f]) > 0) p[f] = compEpochMs(p[f]) || p[f];
  }
  if (p.tpReachedAtMs && typeof p.tpReachedAtMs === 'object') {
    for (const k of Object.keys(p.tpReachedAtMs)) {
      const v = Number(p.tpReachedAtMs[k]);
      if (v > 0) p.tpReachedAtMs[k] = compEpochMs(v) || v;
    }
  }
  return p;
}
// Seed participants from a server snapshot (last-writer-wins baseline for refresh).
function seedCompetitionParticipants(list, entryId = null) {
  if (entryId != null && compTaskCtx !== entryId) return withCompStoreScope('live', () => withCompTask(entryId, () => seedCompetitionParticipants(list, null)));
  if (compStoreScope !== 'live') return withCompStoreScope('live', () => seedCompetitionParticipants(list, entryId));
  if (!Array.isArray(list)) return 0;
  const seedTask = (entryId ? savedTasks.find(t => t.id === entryId)?.task : null) || activeTask();
  const entryIdNow = compTaskCtx ?? entryId ?? activeTaskId;
  let n = 0;
  for (const p of list) {
    const addr = compAddr(p?.address);
    if (!addr || compIsRemoved(addr)) continue;
    if (compRosterBlocks(seedTask, entryIdNow, addr)) continue;
    const existing = participantsFor().get(addr);
    if (existing) {
      // Upgrade an address-like name with a real one (never the reverse).
      const name = compBestName(addr, existing.name, p.name);
      if (name !== existing.name) { existing.name = name; n++; }
      // An armed placeholder (e.g. just created from overrides above) must
      // not shadow the snapshot's started/progress state — otherwise
      // snapshot-started pilots stay invisible in the standings after reload.
      if (existing.status === 'armed' && p.status && p.status !== 'armed') {
        const row = recomputeSeededProgress(seedTask, compNormaliseSeedTimes({ ...p, name: compBestName(addr, p.name), address: addr, lastInside: p.lastInside ?? null, source: p.source || existing.source }));
        participantsFor().set(addr, row);
        n++;
      }
      continue;
    }
    const row = recomputeSeededProgress(seedTask, compNormaliseSeedTimes({ ...p, name: compBestName(addr, p.name), address: addr, lastInside: p.lastInside ?? null, source: p.source || 'auto' }));
    participantsFor().set(addr, row);
    n++;
  }
  if (n) { autoTopSeedEpoch++; applyCompetitionOverrides(); renderCompetitionParticipants(); }
  return n;
}
// Push the live standings snapshot to the shared store so refreshes and other
// viewers can seed from it. Uploader-token gated; throttled, best-effort.
const compSnapshotLastPushByTask = new Map(); // taskId -> last push ms
let compSnapshotPushTimer = null;
// Local override edits not yet acknowledged by the server, per task.
const compOverridesDirtyTasks = new Set();
function compOverridesDirtyFor(taskId) { return compOverridesDirtyTasks.has(taskId ?? activeTaskId); }
const compSnapshotSessionStartMs = Date.now();
function scheduleCompetitionSnapshotPush(soon = false) {
  // Pushes read the live store only (replay scoring has its own isolated
  // store), so live snapshots may publish while a replay is playing.
  const pushable = visibleTaskEntries().filter(e => e?.serverId && participantsFor(e.id, 'live').size);
  if (!pushable.length) return;
  if (compSnapshotPushTimer) return;
  // Only anchors of tasks that can still push count: the anchor of a removed
  // task would pin the minimum in the past forever and degrade the 30 s
  // throttle to its 500 ms floor.
  const pushableIds = new Set(pushable.map(e => e.id));
  for (const id of compSnapshotLastPushByTask.keys()) {
    if (!pushableIds.has(id)) compSnapshotLastPushByTask.delete(id);
  }
  const anchors = [...compSnapshotLastPushByTask.values()];
  const anchor = anchors.length ? Math.min(...anchors) : compSnapshotSessionStartMs;
  const wait = Math.max(500, anchor + (soon ? 5000 : 30000) - Date.now());
  compSnapshotPushTimer = setTimeout(() => {
    compSnapshotPushTimer = null;
    pushCompetitionSnapshot();
  }, Math.min(wait, 30000));
}
async function pushCompetitionSnapshot() {
  // MT-2: push every visible published task's live snapshot under its token.
  const entries = visibleTaskEntries().filter(e => e?.serverId);
  for (const entry of entries) {
    const serverId = entry.serverId;
    const token = compCurrentAuthToken(serverId);
    if (!token) { compOverridesDirtyTasks.delete(entry.id); continue; } // viewer: server stays authoritative
    const captured = withCompStoreScope('live', () => withCompTask(entry.id, () => ({
      participants: [...participantsFor(entry.id).values()]
        .map(p => ({ ...p, name: compBestName(p.address, p.name, compResultNameFor(p.address)) })),
      pilot_overrides: overridesFor(entry.id),
    })));
    if (!captured.participants.length) { compOverridesDirtyTasks.delete(entry.id); continue; }
    compSnapshotLastPushByTask.set(entry.id, Date.now());
    try {
      // Overrides travel with the snapshot so flag/retrieve changes reach other
      // viewers without the manual "Save overrides" step.
      const res = await fetch('ogn-proxy.php?competition_update=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: serverId, token, participants: captured.participants, pilot_overrides: captured.pilot_overrides }) });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) compOverridesDirtyTasks.delete(entry.id);
    } catch (_) { compOverridesDirtyTasks.delete(entry.id); } // let the poll restore server truth
  }
}
// Compare overrides without depending on array order (normalization preserves
// insertion order, which differs between clients).
function compOverridesSig(o) {
  const n = normalizeCompOverrides(o || {});
  return ['add', 'remove', 'retrieve'].map(k => (n[k] || []).slice().sort().join(',')).join('|');
}
// Lightweight shared-state poll: apply only remote overrides, never force-reseed
// standings from results (live re-scoring stays authoritative between syncs).
const ovrSeenBuiltAt = new Map(); // entryId -> results_built_at that last triggered a full refresh
async function pollSharedCompOverrides() {
  let applied = false;
  for (const entry of visibleTaskEntries().filter(e => e?.serverId)) {
    if (compOverridesDirtyFor(entry.id)) continue;
    if (compServerIdExpired(entry)) { clearCompServerId(entry); continue; }
    try {
      const res = await fetch('ogn-proxy.php?competition_id=' + encodeURIComponent(entry.serverId) + '&ovr=1', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      const comp = data?.competition;
      if (!res.ok || !comp) {
        if (res.status === 404 || data?.error === 'not_found') clearCompServerId(entry);
        continue;
      }
      if (comp.expires_at) entry.serverExpiresAt = Number(comp.expires_at) || null;
      // A new server build landed (results_built_at moved): pull full state
      // once so the monotonic seed merge can advance frozen local records.
      // The seen-marker prevents retriggering while that refresh is in
      // flight; a claim-stamp built_at seen mid-build fires again when the
      // builder restamps at completion, which is harmless (one extra read).
      const remoteBuiltAt = Number(comp.results_built_at) || 0;
      if (remoteBuiltAt && remoteBuiltAt !== ovrSeenBuiltAt.get(entry.id)
        && remoteBuiltAt !== (Number(entry.cachedResults?.built_at) || 0)) {
        ovrSeenBuiltAt.set(entry.id, remoteBuiltAt);
        // forceResults:false is essential: the default force path would
        // overwrite locally-ahead pilots with (possibly staler) builder
        // rows. Non-force seeding is where the monotonic upgrade rule lives.
        refreshSharedTaskState(entry, { forceResults: false }).catch(() => {});
      }
      const remote = normalizeCompOverrides(comp.pilot_overrides || {});
      if (compOverridesSig(remote) === compOverridesSig(overridesFor(entry.id))) continue;
      setOverridesFor(entry.id, remote);
      withCompTask(entry.id, () => applyCompetitionOverrides());
      applied = true;
    } catch (_) {}
  }
  if (applied) {
    saveSavedTasks();
    renderCompetitionParticipants();
    ctx.render();
  }
}
// Apply the server's cached seed tracks (history since the SSS crossing) to the
// participants map. The server is authoritative for starts/progress; the client
// continues live scoring from this baseline.
function applyCompetitionSeed(seed, entryId = null) {
  if (entryId != null && compTaskCtx !== entryId) return withCompStoreScope('live', () => withCompTask(entryId, () => applyCompetitionSeed(seed, null)));
  if (compStoreScope !== 'live') return withCompStoreScope('live', () => applyCompetitionSeed(seed, entryId));
  const pilots = seed?.pilots;
  if (!pilots || typeof pilots !== 'object') return 0;
  const entryIdNow = compTaskCtx ?? entryId ?? activeTaskId;
  const task = (entryIdNow ? savedTasks.find(t => t.id === entryIdNow)?.task : null) || activeTask();
  let n = 0;
  for (const [addrKey, s] of Object.entries(pilots)) {
    const addr = compAddr(addrKey);
    if (!addr || compIsRemoved(addr)) continue;
    if (compRosterBlocks(task, entryIdNow, addr)) continue;
    const prev = participantsFor().get(addr) || {};
    const patch = {
      ...prev,
      address: addr,
      name: prev.name || s.name || addr,
      status: s.status || prev.status || 'started',
      type: Number(s.type) > 0 ? Number(s.type) : prev.type,
      startedAtMs: s.startedAtMs ?? prev.startedAtMs ?? null,
      landedAtMs: s.landedAtMs ?? prev.landedAtMs ?? null,
      madeKm: Number.isFinite(Number(s.madeKm)) ? Number(s.madeKm) : (prev.madeKm ?? 0),
      bestMadeKm: Number.isFinite(Number(s.bestMadeKm))
        ? Number(s.bestMadeKm)
        : Math.max(Number(s.madeKm) || 0, Number(prev.bestMadeKm) || 0),
      avgKmh: compPlausibleKmh(s.avgKmh) ?? compPlausibleKmh(prev.avgKmh),
      frozenMadeKm: Number.isFinite(Number(s.madeKm)) ? Number(s.madeKm) : (prev.frozenMadeKm ?? prev.madeKm ?? 0),
      frozenAvgKmh: compPlausibleKmh(s.avgKmh) ?? compPlausibleKmh(prev.frozenAvgKmh) ?? compPlausibleKmh(prev.avgKmh),
      frozen: !!s.frozen,
      source: 'server',
    };
    if (Number.isFinite(Number(s.lastLat)) && Number.isFinite(Number(s.lastLon))) {
      patch.lastLat = Number(s.lastLat);
      patch.lastLon = Number(s.lastLon);
      patch.lastSampleMs = Number(s.lastSeenMs) || patch.lastSeenMs || Date.now();
      patch.lastSeenMs = Math.max(prev.lastSeenMs || 0, patch.lastSampleMs);
    }
    compNormaliseSeedTimes(patch);
    participantsFor().set(addr, patch);
    n++;
  }
  if (n) { autoTopSeedEpoch++; applyCompetitionOverrides(); renderCompetitionParticipants(); }
  return n;
}
// Shared tasks expire server-side after 24h; a stale serverId would
// otherwise be re-fetched on every autoload and every 15 s overrides poll.
// Clearing it (keeping the local task) makes the entry local-only and stops
// the requests permanently.
function compServerIdExpired(entry) {
  const exp = Number(entry?.serverExpiresAt);
  return !!entry?.serverId && Number.isFinite(exp) && exp > 0 && Date.now() / 1000 >= exp;
}
function clearCompServerId(entry) {
  if (!entry?.serverId) return;
  entry.serverId = null;
  entry.serverExpiresAt = null;
  saveSavedTasks();
}
// Pull latest overrides/results/participants snapshot for a shared task
// (used on task load and after browser refresh / autoload).
async function refreshSharedTaskState(entry, opts = {}) {
  const forceResults = opts.forceResults !== false;
  const serverId = entry?.serverId;
  if (!serverId) return;
  if (compServerIdExpired(entry)) { clearCompServerId(entry); return; }
  let persisted = false;
  try {
    const res = await fetch('ogn-proxy.php?competition_id=' + encodeURIComponent(serverId), { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    const comp = data?.competition;
    if (!res.ok || !comp) {
      if (res.status === 404 || data?.error === 'not_found') clearCompServerId(entry);
      return;
    }
    if (comp.expires_at) {
      const nextExp = Number(comp.expires_at) || null;
      if (nextExp !== entry.serverExpiresAt) { entry.serverExpiresAt = nextExp; persisted = true; }
    }
    if (comp.pilot_overrides && !compOverridesDirtyFor(entry.id)) {
      if (compOverridesSig(comp.pilot_overrides) !== compOverridesSig(overridesFor(entry.id))) persisted = true;
      setOverridesFor(entry.id, comp.pilot_overrides);
      withCompStoreScope('live', () => withCompTask(entry.id, () => applyCompetitionOverrides()));
    }
    if (comp.results) {
      const newHash = String(comp.results.results_hash || '');
      const oldHash = String(entry.cachedResults?.results_hash || '');
      // built_at orders responses: a slow older poll must not overwrite newer
      // cached standings (the autoload refresh and the override poll overlap).
      const newBuilt = Number(comp.results.built_at) || 0;
      const oldBuilt = Number(entry.cachedResults?.built_at) || 0;
      const notOlder = !entry.cachedResults || newBuilt === 0 || newBuilt >= oldBuilt;
      const finalChanged = !!entry.cachedResults?.final !== !!comp.results?.final;
      if (notOlder && ((!newHash || !oldHash || newHash !== oldHash) || finalChanged || newBuilt > oldBuilt)) {
        entry.cachedResults = comp.results;
        persisted = true;
        if (entry.id === activeTaskId) renderTaskSummary();
      }
    }
    withCompStoreScope('live', () => withCompTask(entry.id, () => {
    if (Array.isArray(comp.participants) && comp.participants.length) {
      if (!participantsFor(entry.id).size) {
        seedCompetitionParticipants(comp.participants, entry.id);
      } else {
        // Live detection already ran: merge only terminal statuses (started/
        // goal/landed) so a refresh race can't lose pilots who already started.
        let merged = 0;
        for (const p of comp.participants) {
          const addr = compAddr(p?.address);
          if (!addr || compIsRemoved(addr)) continue;
          if (compRosterBlocks(entry.task, entry.id, addr)) continue;
          const existing = participantsFor().get(addr);
          if (existing) {
            // An armed placeholder (e.g. just created from overrides above)
            // must not shadow the snapshot's started state.
            if (existing.status === 'armed' && (p.status === 'started' || p.status === 'goal' || p.status === 'landed')) {
              const row = recomputeSeededProgress(entry.task, { ...p, name: compBestName(addr, p.name), address: addr, lastInside: p.lastInside ?? null, source: p.source || existing.source });
              participantsFor().set(addr, row);
              merged++;
            }
            continue;
          }
          if (p.status !== 'started' && p.status !== 'goal' && p.status !== 'landed') continue;
          const row = recomputeSeededProgress(entry.task, { ...p, address: addr, lastInside: p.lastInside ?? null, source: p.source || 'auto' });
          participantsFor().set(addr, row);
          merged++;
        }
        if (merged) { applyCompetitionOverrides(); renderCompetitionParticipants(); }
      }
      // A snapshot pushed before any start holds only 'armed' rows; backfill
      // terminal statuses from the (newer) server-built results. Roster-only
      // tasks seed too: builder rows are roster-filtered when the flag is
      // set, so reloads restore starters instead of clearing the list.
      if (comp.results?.rows?.length) seedCompetitionFromResults(comp.results.rows, forceResults, entry.id);
      // The seed is a frozen summary; only the explicit load/Generate-Results
      // paths may overwrite live terminal states with it.
      if (forceResults && comp.results?.seed) applyCompetitionSeed(comp.results.seed, entry.id);
    } else if (comp.results?.rows?.length) {
      // No live snapshot yet (e.g. task published mid-race): backfill the
      // leaderboard from server-built results.
      seedCompetitionFromResults(comp.results.rows, true, entry.id);
      if (comp.results?.seed) applyCompetitionSeed(comp.results.seed, entry.id);
    }
    }));
    if (persisted) saveSavedTasks();
    renderTaskSummary();
    renderCompetitionParticipants();
  } catch (_) {}
}
let _lastReconnectRefreshMs = 0;
/** Re-pull the shared leaderboard when the live feed reconnects. The merge in
 *  refreshSharedTaskState only takes terminal statuses over local live rows,
 *  so this cannot roll back standings the client scored while offline. */
export function refreshCompetitionOnReconnect() {
  const now = Date.now();
  if (now - _lastReconnectRefreshMs < 20000) return;
  _lastReconnectRefreshMs = now;
  // All saved tasks, not just visible: inactive sections re-seed their last
  // status from the server (merge-only, no client scoring runs for them).
  for (const entry of savedTasks) {
    if (entry?.task && entry?.serverId) refreshSharedTaskState(entry, { forceResults: false });
  }
}

let _loadedTaskFromUrl = null;
function maybeLoadTaskFromHash() {
  const m = (location.hash || '').match(/(?:^#|&)task=([^&]+)/);
  const qp = new URLSearchParams(location.search).get('task');
  const id = (qp || (m && m[1])) ? decodeURIComponent(qp || m[1]) : null;
  if (id && _loadedTaskFromUrl !== id) { _loadedTaskFromUrl = id; loadSharedCompetitionById(id); }
}

// One-time wiring, called from app.js at the position the inline block used to
// occupy (layer + OVERLAY_KEYS + startup autoload keep their boot ordering).
export function initCompetitions(context) {
  ctx = context;
  ctx.map?.on?.('moveend zoomend', syncCompTaskTimer);
  // Auto-selected top 3 is only meaningful while viewing the task area.
  ctx.map?.on?.('moveend', () => { if (activeTask()) scheduleAutoTopSync(); });
  // Map Layers "Competition Task" toggle: uncheck deactivates the active
  // task (snapshot kept for restore); re-check reactivates the last task.
  ctx.map?.on?.('overlayremove', e => { if (e.layer === taskLayer) deactivateTasksFromMapLayer(); });
  ctx.map?.on?.('overlayadd', e => { if (e.layer === taskLayer) reactivateTaskFromMapLayer(); });
  // Swap task geometry <-> bulk spots promptly when a zoom gesture crosses
  // the bulk threshold (refreshTaskBulk on the live tick covers the rest).
  ctx.map?.on?.('zoomend', () => { if (taskBulk2dActive() !== lastTaskBulk2d) syncTaskLayer(); });
  setInterval(syncCompTaskTimer, 1000);
  renderSavedTasks();

  // Autoload the previously active competition task (refresh survival) and
  // refresh its shared server state (overrides, results, standings snapshot).
  if (activeTaskId) {
    const autoloadEntry = getActiveTaskEntry();
    if (autoloadEntry) {
      competitionPilotOverrides = normalizeCompOverrides(autoloadEntry.pilotOverrides || { add: [], remove: [], retrieve: [] });
      // Defer the first layer/render pass past module evaluation: taskLayer.addTo
      // fires overlayadd → saveMenuPrefs, which reads UI state declared later in
      // app.js (e.g. varioTrackMode). The task layer itself exists at import.
      setTimeout(syncTaskLayer, 0);
      setTimeout(() => {
        checkFlymasterExpiry(); syncFlymasterConfig(); checkAirtribuneExpiry(); syncAirtribuneConfig(); refreshSharedTaskState(autoloadEntry);
        // Seed inactive sections at their last server status (boot survival
        // for visible=false tasks; scoring remains visible-only).
        for (const e of savedTasks) {
          if (e?.task && e.serverId && e.id !== autoloadEntry.id) refreshSharedTaskState(e, { forceResults: false });
        }
      }, 2500);
    } else {
      activeTaskId = null;
      saveActiveTaskId();
    }
  } else {
    // No valid active task (none saved, or pruned as expired): clear any
    // stale stored id so storage matches the in-memory state.
    saveActiveTaskId();
  }

  // Expire a Flymaster group while the page stays open past its 24 h window.
  setInterval(checkFlymasterExpiry, 60000);
  syncFlymasterStatus();
  setInterval(syncFlymasterStatus, 30000);
  setInterval(checkAirtribuneExpiry, 60000);
  setInterval(pruneExpiredSavedTasks, 60000);
  syncAirtribuneStatus();
  setInterval(syncAirtribuneStatus, 30000);
  setInterval(tickSharedTimers, 1000);
  // New-competition banner: catch tasks published while the page is open.
  setTimeout(pollSharedNewCompetitions, 1200);
  setInterval(pollSharedNewCompetitions, 60000);
  // Overrides are now pushed with the standings snapshot; poll them so other
  // viewers see flag/vehicle changes without reloading the task.
  setInterval(pollSharedCompOverrides, 15000);
  // Share links: #task=<id> (legacy) and ?task=<id>.
window.addEventListener('hashchange', maybeLoadTaskFromHash);
setTimeout(maybeLoadTaskFromHash, 1200);
}

export function getTaskLayer() { return taskLayer; }
export function compTaskMode3d() { return taskPrefs.mode3d === 'flat' ? 'flat' : 'volumes'; }
export function compPilotIsInListFor(taskId, addr) {
  const key = compAddr(addr);
  if (!key || !taskId) return false;
  const ov = overridesFor(taskId);
  if (compOverrideHas(ov.remove, key)) return false;
  return participantsFor(taskId).has(key) || compOverrideHas(ov.add, key);
}
// Roster-only tasks (Flymaster/Airtribune rosterOnly): only roster/flagged
// members may enter the participant list. Gates live seeding/refresh too so
// stale server snapshots/results cannot resurrect non-roster pilots after a
// roster import. Allowlist is overrides.add (roster import + manual 🏁
// flags); participants-map membership alone is not enough (stale seeded rows).
function compRosterBlocks(task, entryId, addr) {
  if (!task?.flymaster?.rosterOnly && !task?.airtribune?.rosterOnly) return false;
  const key = compAddr(addr);
  const ov = overridesFor(entryId);
  if (compOverrideHas(ov.remove, key)) return true;
  return !compOverrideHas(ov.add, key);
}
// Union over visible tasks (app.js stripe colour, prune exemptions, track
// auto-expand). Falls back to the primary map when nothing is marked visible.
export function compPilotIsInList(addr) {
  const key = compAddr(addr);
  if (!key) return false;
  const vis = visibleTaskEntries();
  if (vis.length) return vis.some(e => compPilotIsInListFor(e.id, key));
  return compPilotIsInListFor(activeTaskId, key);
}
// Earliest SSS epoch among visible tasks this pilot is a member of (track
// auto-expand window), or null.
export function compTrackSinceSecFor(address) {
  const key = compAddr(address);
  if (!key) return null;
  let best = null;
  for (const e of visibleTaskEntries()) {
    if (!compPilotIsInListFor(e.id, key)) continue;
    const ms = Number(e.task?.sssEpochMs) || 0;
    if (ms > 0) { const sec = Math.floor(ms / 1000); if (best == null || sec < best) best = sec; }
  }
  return best;
}
export function isCompetitionsOpen() { return !!competitionsModal && !competitionsModal.hidden; }

export {
  activeTask,
  aircraftInActiveTaskArea,
  compIsRetrieve,
  evaluateCompetitionStarts,
  evaluateCompetitionReplay,
  sync3DTask,
  syncTaskLayer,
  refreshTaskBulk,
  s3dUpdateTaskLabels,
  s3dUpdateTaskBulkLabels,
  s3dTaskClearLabels,
  s3dCloseTaskPopup,
  toggleCompetitionPilot,
  closeCompetitions,
};
