// Watch HUD: instrument panel sync, airspace proximity warning, vario beeper
// and the collapsed-HUD restore control. Extracted from app.js Dec 20 2026.
// initHud(ctx) receives getters for the live app state; HUD-local state lives
// here and is exported back for the rest of the app.

import { syncFpvAttitude } from './camera.js';
import { reanchorPanelPos } from './utils.js';

let ctx = null;

// Eye icon for the collapsed-FPV-HUD restore button (stroke style, like the
// other map-corner controls). Declared early: the restore control is
// instantiated at module-eval time, before the FPV HUD section below.
const WATCH_HUD_RESTORE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
  '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
  '<circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '</svg>';
// Collapse chevron shown in the instrument HUD's top-right corner: same
// down-pointing glyph and style as the wind aloft chip's collapse button.
// Compact vario control next to it: speaker + red climb arrow + blue sink
// arrow; only the arrows for the current sound mode are shown.
const HUD_SOUND_ICON =
  '<svg class="hud-sound-speaker" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
  '<path d="M4 9.5h3.5L13 5v14l-5.5-4.5H4z" fill="currentColor"/>' +
  '<path class="hud-sound-wave" d="M16 8.8a4.5 4.5 0 0 1 0 6.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
  '</svg>' +
  '<span class="hud-sound-arrows" aria-hidden="true">' +
  '<span class="hud-sound-up">▲</span><span class="hud-sound-down">▼</span>' +
  '</span>';

const FPV_AVG_TAU = 30;              // HUD AVG climb average (s)
const FPV_AGL_WARN_M = 150;
const FPV_AGL_CRIT_M = 50;
const FPV_AIRSPACE_CHECK_MS = 1500;
const FPV_AIRSPACE_LOOKAHEAD_S = [30, 90];
const FPV_AIRSPACE_ALT_MARGIN_M = 50;
const FPV_VARIO_SOUND_KEY = 'ogn_fpv_vario_sound_v1';

let hudAvgClimb = null;          // ~30 s climb average for the HUD AVG row
let hudAvgClimbAtMs = 0;
export let hudVarioSoundOn = false;     // live vario beeper toggle (HUD button; any live camera mode)
let hudVarioSoundSink = false;          // second tap: sink tone added on top of climb beeps
export let watchHudCollapsed = false;     // FPV HUD collapsed into the map-corner button
export let watchHudRestoreControl = null; // Leaflet corner button that re-expands the HUD
let _hudAirspaceLastMs = 0;

// Selection, not a single focus address, drives the marker HUD. Follow keeps
// its aircraft highlighted even if its track was cleared, but there is no
// longer a separate focus mode that suppresses other selected aircraft.
export function isLiveHudActive(address) {
  return !!address && !ctx.replayActive() && (ctx.selectedTracks().has(address) || ctx.followedAddress() === address);
}

// Stations keep the selected/followed marker styling and track colour, but they
// have no useful live speed/climb/altitude HUD to show.
export function shouldShowLiveHud(a) {
  return !!a && ctx.getResolvedType(a) !== 15;
}

// Collapsed-FPV-HUD restore button sits directly above the wind-aloft launcher
// in the bottom-right corner stack. Visible only while FPV is active and the
// HUD is collapsed.
const FpvHudRestoreControl = L.Control.extend({
  options: { position: 'bottomright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-watch-hud');
    const button = L.DomUtil.create('button', 'leaflet-control-watch-hud-btn', container);
    button.type = 'button';
    button.id = 'watchHudRestore';
    button.innerHTML = WATCH_HUD_RESTORE_ICON;
    const label = 'Show instrument HUD';
    button.setAttribute('aria-label', label);
    button.title = label;
    container.hidden = true;
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(button, 'click', event => {
      L.DomEvent.preventDefault(event);
      watchHudCollapsed = false;
      try { localStorage.setItem(WATCH_HUD_COLLAPSED_KEY, '0'); } catch (_) {}
      syncWatchHud(true);
    });
    this._container = container;
    this._button = button;
    return container;
  }
});

export const WATCH_HUD_POS_KEY = 'ogn_fpv_hud_pos_v1';
const WATCH_HUD_COLLAPSED_KEY = 'ogn_fpv_hud_collapsed_v1';
export function restoreWatchHudPos(_attempt = 0) {
  const el = document.getElementById('watchHud');
  if (!el) return;
  try {
    const raw = localStorage.getItem(WATCH_HUD_POS_KEY);
    if (!raw) return;
    const pos = JSON.parse(raw);
    if (!Number.isFinite(pos?.left) || !Number.isFinite(pos?.top)) return;
    // Re-anchor from the closest edge the user placed it at: fullscreen makes
    // the container much bigger and an absolute offset would drift inside.
    const parent = el.offsetParent;
    const pw = parent?.clientWidth, ph = parent?.clientHeight;
    // No usable container yet (mobile boot before layout, or the HUD is
    // display:none with no target): applying the raw saved offset would
    // strand the HUD off-screen with no way to grab it back. Stay at the
    // CSS default and retry until the parent has a real size (Dec 25 2026:
    // saved left=1788 on a desktop window, phone viewport 930px).
    if (!(pw > 0) || !(ph > 0)) {
      if (_attempt < 60) setTimeout(() => restoreWatchHudPos(_attempt + 1), 50);
      return;
    }
    const rp = reanchorPanelPos(pos, pw, ph, el.offsetWidth, el.offsetHeight);
    el.style.left = `${rp.left}px`;
    el.style.top = `${rp.top}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  } catch (e) {}
}
export function initWatchHudDrag() {
  const el = document.getElementById('watchHud');
  if (!el || el._fpvDragInit) return;
  el._fpvDragInit = true;
  restoreWatchHudPos();
  // Viewport changes (fullscreen, rotation) re-anchor the saved placement.
  window.addEventListener('resize', () => { if (el.style.left) restoreWatchHudPos(); });
  initHudSoundButton();
  try { watchHudCollapsed = localStorage.getItem(WATCH_HUD_COLLAPSED_KEY) === '1'; } catch (_) {}
  const collapseBtn = document.getElementById('hudCollapseBtn');
  if (collapseBtn) {
    if (!collapseBtn.innerHTML.trim()) collapseBtn.innerHTML = ctx.PANEL_CHEVRON_ICON;
    if (!collapseBtn._fpvCollapseInit) {
      collapseBtn._fpvCollapseInit = true;
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        watchHudCollapsed = true;
        try { localStorage.setItem(WATCH_HUD_COLLAPSED_KEY, '1'); } catch (_) {}
        syncWatchHud(true);
      });
    }
  }
  let drag = null;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // The sound and collapse buttons keep their own clicks; don't start a drag.
    if (e.target && typeof e.target.closest === 'function' &&
        e.target.closest('#hudSoundBtn, #hudCollapseBtn')) return;
    const rect = el.getBoundingClientRect();
    const parent = el.offsetParent?.getBoundingClientRect?.() || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    drag = { id: e.pointerId, ox: e.clientX - rect.left, oy: e.clientY - rect.top, pw: parent.width, ph: parent.height };
    el.classList.add('dragging');
    el.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const parent = el.offsetParent?.getBoundingClientRect?.() || { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const maxL = Math.max(0, parent.width - el.offsetWidth - 4);
    const maxT = Math.max(0, parent.height - el.offsetHeight - 4);
    const left = clamp(e.clientX - parent.left - drag.ox, 4, maxL);
    const top = clamp(e.clientY - parent.top - drag.oy, 4, maxT);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  });
  const end = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const { pw, ph } = drag;
    drag = null;
    el.classList.remove('dragging');
    try {
      const left = parseFloat(el.style.left);
      const top = parseFloat(el.style.top);
      // Record the container size too: the position is re-anchored from the
      // closest edge later (fullscreen/resize).
      if (Number.isFinite(left) && Number.isFinite(top)) localStorage.setItem(WATCH_HUD_POS_KEY, JSON.stringify({ left, top, w: pw, h: ph }));
    } catch (_) {}
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

let _watchHudLastMs = 0;
// The instrument HUD serves every watching mode: FPV, CC chase, live follow
// and a focused selection — anything with a target in the 3D view.
function watchHudTargetActive() {
  // Replay stays 3D-only: its HUD is driven by the playback loop's camera.
  if (ctx.replayActive()) {
    if (!ctx.map3dReady() || !ctx.map3dActive() || ctx.map3dPaused()) return false;
    return !!ctx.replayFollowAddress();
  }
  // Live HUD works in 2D too. Follow and a single focused selection read the
  // same live aircraft state the 3D view uses, and syncWatchHud is driven from
  // both render() and the follow rAF. Only the 3D mobile-list pause suppresses
  // it (map3dPaused is also true whenever 3D is simply inactive).
  if (ctx.map3dActive() && ctx.map3dPaused()) return false;
  if (ctx.followedAddress()) return true;
  // Several selected tracks have no single owner for the instrument HUD; only
  // an explicit follow target makes it unambiguous.
  if (ctx.selectedTracks().size > 1) return false;
  return !!(ctx.activeTrackAddress() && ctx.selectedTracks().has(ctx.activeTrackAddress()));
}

// True only for first-person camera modes; FPV-exclusive HUD extras (attitude
// ball, vario beeper toggle) key off this.
function fpvModeActive() {
  return ctx.replayActive() ? !!ctx.replayFpvActive() : !!ctx.followFpvActive();
}

function syncWatchHudRestoreButton() {
  const container = watchHudRestoreControl?.getContainer?.();
  if (!container) return;
  container.hidden = !(watchHudTargetActive() && watchHudCollapsed);
}

export function syncWatchHud(force) {
  const el = document.getElementById('watchHud');
  if (!el) return;
  initWatchHudDrag();
  const active = watchHudTargetActive();
  const wasActive = !el.hidden && !watchHudCollapsed;
  const wantHidden = !active || watchHudCollapsed;
  if (el.hidden !== wantHidden) el.hidden = wantHidden;
  syncWatchHudRestoreButton();
  // The vario control stays visible; when no sound can be driven (live
  // without a followed target) it renders disabled instead of promising beeps.
  syncHudSoundButton();
  syncFpvAttitude(force || wasActive !== active);
  if (wasActive !== active) {
    ctx.sync3DTracks();
    if (ctx.replayActive()) ctx.updateReplayProgressLine(undefined, true);
    hudAirspaceWarning(true);
  }
  if (!active) return;
  const now = performance.now();
  // The attitude ball above is synced on every call; this gate covers only the
  // text readouts, which no one reads faster than ~4 Hz. The old high-spec
  // 0 ms branch updated them every replay tick (23x/s on a phone, 28 ms per
  // update in the field diag) for no visible gain - and on the phone the tick
  // is the bottleneck, so only a flat gate actually cuts the cost.
  if (!force && now - _watchHudLastMs < 250) return;
  _watchHudLastMs = now;
  let course = ctx.focusCourseRaw();
  let speedKmh = null, alt = null, agl = null, climb = focusClimbRate();
  if (ctx.replayActive()) {
    const pos = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
    const p = pos || ctx.replayPoints().find(x => x.id === ctx.replayFollowAddress());
    if (p) {
      // interpolated pos.speed is m/s; replayPoints.speed is km/h
      speedKmh = pos ? (Number.isFinite(pos.speed) ? pos.speed * 3.6 : null) : (Number.isFinite(p.speed) ? p.speed : null);
      alt = Number.isFinite(p.alt) ? p.alt : null;
      const type = p.type ?? (ctx.replaySource() === 'igc' ? ctx.igcTracks().get(ctx.replayFollowAddress())?.aircraftType : null);
      agl = ctx.approximateAglFor({ lat: p.lat, lon: p.lon, altitude: p.alt, type });
    }
  } else {
    // Plain selection (no follow mode): the HUD target is the focused
    // aircraft. focusCourseRaw/focusClimbRate are followed-centric and return
    // null here, so course/climb are filled from the selected aircraft's
    // latest packet.
    const hudAddr = ctx.canonicalAddress(ctx.followedAddress() || ctx.activeTrackAddress() || '');
    const a = hudAddr ? ctx.findAircraftByAddress(hudAddr) : null;
    if (a) {
      speedKmh = a.speed;
      alt = a.altitude;
      agl = ctx.approximateAglFor(a);
      if (!Number.isFinite(course)) {
        const c = Number(a.course);
        course = Number.isFinite(c) ? ((c % 360) + 360) % 360 : null;
      }
      if (!Number.isFinite(climb)) {
        const c = Number(a.climb);
        climb = Number.isFinite(c) ? c : null;
      }
    }
  }
  const set = (id, v) => { const n = document.getElementById(id); if (n && n.textContent !== v) n.textContent = v; };
  const hdg = Number.isFinite(course) ? Math.round(((course%360)+360)%360) : null;
  set('hudHdg', hdg != null ? `${hdg}°` : '--');
  const arrow = document.getElementById('hudHdgArrow');
  if (arrow) {
    const rot = hdg != null ? `rotate(${hdg - 90}deg)` : 'rotate(-90deg)';
    if (arrow.style.transform !== rot) arrow.style.transform = rot;
  }
  set('hudSpd', Number.isFinite(speedKmh) ? ctx.fmtWindSpeed(speedKmh) : '--');
  set('hudAlt', Number.isFinite(alt) ? ctx.fmtAlt(alt) : '--');
  set('hudAgl', Number.isFinite(agl) ? ctx.fmtAlt(agl) : '--');
  const aglEl = document.getElementById('hudAgl');
  if (aglEl) {
    aglEl.classList.toggle('warn', Number.isFinite(agl) && agl < FPV_AGL_WARN_M);
    aglEl.classList.toggle('crit', Number.isFinite(agl) && agl < FPV_AGL_CRIT_M);
  }
  set('hudVar', Number.isFinite(climb) ? `${climb > 0 ? '+' : ''}${ctx.fmtClimb(climb)}` : '--');
  // ~30 s climb average: replay gets the fix-segment average (gap-aware), live
  // an EMA — what a pilot reads off the vario after centering a thermal.
  let avg = null;
  if (ctx.replayActive()) {
    avg = replayClimbAverage(ctx.replayTsMs(), FPV_AVG_TAU * 1000);
  } else if (Number.isFinite(climb)) {
    const dt = Math.min(2, Math.max(0.05, (now - (hudAvgClimbAtMs || now)) / 1000));
    hudAvgClimbAtMs = now;
    if (!Number.isFinite(hudAvgClimb)) hudAvgClimb = climb;
    else hudAvgClimb += (climb - hudAvgClimb) * (1 - Math.exp(-dt / FPV_AVG_TAU));
    avg = hudAvgClimb;
  }
  set('hudAvg', Number.isFinite(avg) ? `${avg > 0 ? '+' : ''}${ctx.fmtClimb(avg)}` : '--');
  // Vario arrow: ABSOLUTE climb/sink direction (Dec 24 2026). The previous
  // trend-vs-10s-EMA arrow showed ▲ during weakening sink and ▼ during
  // weakening climb, contradicting the VAR number beside it (user report).
  const trend = document.getElementById('hudVarTrend');
  if (trend) {
    const mark = Number.isFinite(climb) ? (climb > 0.15 ? '▲' : climb < -0.15 ? '▼' : '') : '';
    if (trend.textContent !== mark) trend.textContent = mark;
    trend.classList.toggle('up', Number.isFinite(climb) && climb > 0.15);
    trend.classList.toggle('down', Number.isFinite(climb) && climb < -0.15);
  }
  hudAirspaceWarning();
}

// Airspace proximity flash: sample the flight corridor ahead (now, +30 s,
// +90 s at current speed) and warn when an enabled airspace overlaps the
// projected altitude band. Throttled well below the HUD cadence because the
// point-in-polygon test walks every airspace feature.
function hudAirspaceWarning(force) {
  const el = document.getElementById('hudAirspace');
  if (!el) return;
  const active = watchHudTargetActive();
  if (!active || !ctx.airspaceLayer()) {
    if (!el.hidden) el.hidden = true;
    return;
  }
  const now = performance.now();
  if (!force && now - _hudAirspaceLastMs < FPV_AIRSPACE_CHECK_MS) return;
  _hudAirspaceLastMs = now;
  let lat, lon, alt = null, course = null, climb = null, speedMps = null;
  if (ctx.replayActive()) {
    const pos = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
    if (pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
      lat = pos.lat; lon = pos.lon;
      alt = Number.isFinite(pos.alt) ? pos.alt : null;
      course = ctx.focusCourseRaw();
      climb = focusClimbRate();
      speedMps = Number.isFinite(pos.speed) ? pos.speed : null;
    }
  } else if (ctx.followedAddress()) {
    const s = (ctx.liveFollowSmooth() && ctx.liveFollowSmooth().addr === ctx.canonicalAddress(ctx.followedAddress())) ? ctx.liveFollowSmooth() : null;
    const a = ctx.findAircraftByAddress(ctx.followedAddress());
    const src = (s && Number.isFinite(s.lat)) ? s : a;
    if (src && Number.isFinite(src.lat) && Number.isFinite(src.lon)) {
      lat = src.lat; lon = src.lon;
      alt = Number.isFinite(s?.alt) ? s.alt : (a?.altitude ?? null);
      course = Number.isFinite(s?.courseDeg) ? s.courseDeg : (Number.isFinite(a?.course) ? a.course : null);
      climb = Number.isFinite(s?.climbMps) ? s.climbMps : (Number.isFinite(a?.climb) ? a.climb : null);
      speedMps = Number.isFinite(s?.speedMps) ? s.speedMps : (Number.isFinite(a?.speed) ? a.speed / 3.6 : null);
    }
  }
  let hit = null;
  if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(course) && Number.isFinite(speedMps) && speedMps > 2) {
    for (const tSec of [0, ...FPV_AIRSPACE_LOOKAHEAD_S]) {
      const pt = tSec > 0 ? ctx.stationRangePointKm(lat, lon, course, speedMps * tSec / 1000) : [lat, lon];
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
      const pAlt = (Number.isFinite(alt) ? alt : 0) + (Number.isFinite(climb) ? climb * tSec : 0);
      for (const p of ctx.airspaceFeaturesAtLatLng(L.latLng(pt[0], pt[1]))) {
        if (!ctx.airspaceFeatureVisible(p)) continue;
        const floor = ctx.airspaceAltMeters(p, 'floorM', 0);
        const ceil = ctx.airspaceAltMeters(p, 'ceilingM', 3000);
        if (pAlt < floor - FPV_AIRSPACE_ALT_MARGIN_M || pAlt > ceil + FPV_AIRSPACE_ALT_MARGIN_M) continue;
        const label = p.name || p.title || 'Airspace';
        const cls = ctx.airspaceClassRaw(p);
        hit = `${tSec > 0 ? `≈${tSec}s ` : ''}⚠ ${cls ? cls + ' ' : ''}${label}`;
        break;
      }
      if (hit) break;
    }
  }
  const text = hit || '';
  if (el.textContent !== text) el.textContent = text;
  el.hidden = !text;
}

export function focusClimbRate() {
  if (ctx.replayActive()) {
    const pos = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
    const p = pos || ctx.replayPoints().find(x => x.id === ctx.replayFollowAddress());
    const c = Number(p?.climb);
    return Number.isFinite(c) ? c : null;
  }
  if (!ctx.followedAddress()) return null;
  const a = ctx.aircraft().find(x => x.address === ctx.followedAddress());
  const c = Number(a?.climb);
  return Number.isFinite(c) ? c : null;
}

// Time-weighted average climb over the last `windowMs` of replay time, using
// the fix segments (not wall-clock samples) so playback speed/scrubbing cannot
// skew it. Long recording gaps are ignored.
export function replayClimbAverage(tsMs, windowMs = 2000) {
  if (!ctx.replayActive() || !Number.isFinite(tsMs)) return null;
  let segments = null;
  let offsetMs = 0;
  if (ctx.replaySource() === 'igc') {
    const track = ctx.igcTracks().get(ctx.replayFollowAddress());
    if (!track) return null;
    segments = track.segments || ctx.computeReplayTrackSegments(track.points, true);
    if (ctx.igcAlignMode() === 'start') {
      const b = ctx.igcTimelineBounds();
      offsetMs = b ? (b.startMs - track.startMs) : 0;
    }
  } else {
    segments = ctx.replayTrackSegments() && ctx.replayTrackSegments().length
      ? ctx.replayTrackSegments()
      : [{ points: ctx.replayTrackPoints() }];
  }
  const endSec = (tsMs - offsetMs) / 1000;
  const startSec = endSec - windowMs / 1000;
  let sum = 0;
  let covered = 0;
  for (const seg of segments || []) {
    const pts = Array.isArray(seg) ? seg : (seg?.points || []);
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const firstTs = Number(pts[0]?.[3]);
    const lastTs = Number(pts[pts.length - 1]?.[3]);
    if (!Number.isFinite(firstTs) || !Number.isFinite(lastTs)) continue;
    if (lastTs <= startSec || firstTs >= endSec) continue;
    // Binary-search the first pair that can overlap the window.
    let lo = 1, hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (Number(pts[mid]?.[3]) < startSec) lo = mid + 1;
      else hi = mid;
    }
    for (let i = Math.max(1, lo); i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const t0 = Number(a?.[3]), t1 = Number(b?.[3]);
      if (!(t1 > t0)) continue;
      const dt = t1 - t0;
      if (dt > 60) continue; // ignore long gaps between flights
      const lo = Math.max(t0, startSec);
      const hi = Math.min(t1, endSec);
      if (hi <= lo) continue;
      const alt0 = Number(a?.[2]), alt1 = Number(b?.[2]);
      if (!Number.isFinite(alt0) || !Number.isFinite(alt1)) continue;
      const w = hi - lo;
      sum += ((alt1 - alt0) / dt) * w;
      covered += w;
    }
  }
  if (!(covered > 0.2)) return null;
  return sum / covered;
}

// Replay vario beeper. Short oscillator bursts: cadence and pitch rise with
// climb, slow low tones for sink, silence in the neutral band.
export const varioAudio = { ctx: null, osc: null, gain: null, climb: 0, atMs: 0, nextBeepAt: 0, cat: 'off' };

export function ensureVarioAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!varioAudio.ctx) {
    try {
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      varioAudio.ctx = ctx;
      varioAudio.osc = osc;
      varioAudio.gain = gain;
    } catch (e) { return null; }
  }
  if (varioAudio.ctx.state === 'suspended') varioAudio.ctx.resume().catch(() => {});
  return varioAudio;
}

function varioBeepProfile(climb) {
  if (!Number.isFinite(climb) || climb < 0.2) return null;
  // Pitch scales ~650 Hz at +0.2 m/s up to ~1750 Hz at +8 m/s. Cadence is
  // exponential (~22% shorter per m/s, floored at 85 ms) so a 2-4 m/s thermal
  // already chirps quickly instead of staying slow until high climb, and beeps
  // stay short at high rates (<=120 ms) so they read as distinct fast ticks
  // instead of fusing into a warble. Sink is silent.
  const rate = Math.min(climb, 8.0);
  const cycle = Math.max(0.085, 0.62 * Math.pow(0.78, rate));
  return {
    interval: cycle,
    freq: 650 + rate * 140,
    duration: Math.min(0.12, cycle * 0.5),
    volume: 0.4
  };
}

// XC Tracer style sink: one low ~200 Hz tick, slow near the deadband (2 s
// cycle) and quicker in strong sink (0.8 s), 10% duty - a sparse low pulse,
// never a drone. Silent above the sink threshold.
const SINK_TONE_START = -0.5; // m/s
function varioSinkProfile(climb) {
  if (!Number.isFinite(climb) || climb > SINK_TONE_START) return null;
  const depth = Math.min(4.0, SINK_TONE_START - climb); // 0 at -0.5, 4 at -4.5
  const cycle = 2.0 - depth * 0.3; // 2.0 s -> 0.8 s
  return { interval: cycle, freq: 200, duration: Math.max(0.04, cycle * 0.1), volume: 0.3 };
}

export function updateVarioAudio(nowMs = performance.now()) {
  // Replay beeps when the replay vario sound is on; live beeps in chase/FPV
  // when the HUD sound toggle is on — the toggle click doubles as the user
  // gesture AudioContext needs. The camera-mode check keeps any stray call
  // from plain live follow/select inert (their drive site never fires).
  // Live vario rides the follow rAF loop, so it works in follow, chase and
  // FPV alike; in replay the playback loop drives it.
  const liveOn = !ctx.replayActive() && hudVarioSoundOn && !!ctx.followedAddress();
  if (ctx.replayActive() ? !ctx.varioSoundOn : !liveOn) return;
  const a = ensureVarioAudio();
  if (!a) return;
  let raw;
  if (ctx.replayActive()) {
    const avg = replayClimbAverage(ctx.replayTsMs(), 2000);
    raw = Number.isFinite(avg) ? avg : focusClimbRate();
  } else {
    raw = focusClimbRate();
  }
  if (!Number.isFinite(raw)) return;
  const now = Number.isFinite(nowMs) ? nowMs : performance.now();
  a.atMs = now;
  a.climb = raw;
  const sinkOn = ctx.replayActive() ? !!ctx.varioSoundSinkOn : hudVarioSoundSink;
  const climbProfile = varioBeepProfile(a.climb);
  const profile = climbProfile || (sinkOn ? varioSinkProfile(a.climb) : null);
  if (!profile) { a.cat = 'off'; return; }
  const cat = climbProfile ? 'climb' : 'sink';
  // Regime change: drop a pending slow sink tick so lift beeps immediately.
  if (cat !== a.cat) a.nextBeepAt = 0;
  a.cat = cat;
  if (now < a.nextBeepAt) return;
  a.nextBeepAt = now + profile.interval * 1000;
  try {
    const t = a.ctx.currentTime;
    a.osc.frequency.setTargetAtTime(profile.freq, t, 0.015);
    // Smooth attack, flat top, exponential release (click-free piezo beep).
    a.gain.gain.cancelScheduledValues(t);
    a.gain.gain.setValueAtTime(0.0001, t);
    a.gain.gain.exponentialRampToValueAtTime(Math.max(0.001, profile.volume), t + 0.012);
    a.gain.gain.setValueAtTime(Math.max(0.001, profile.volume), t + profile.duration - 0.015);
    a.gain.gain.exponentialRampToValueAtTime(0.0001, t + profile.duration);
  } catch (e) {}
}

// Restore + persist the vario sound toggle for the HUD button. In replay the
// HUD toggle drives the replay vario beeper; outside replay it drives the
// live beeper in every camera mode (follow, chase, FPV) — one control,
// contextual behaviour.
// One button, three states: climb beeps -> climb + sink tone -> off.
function nextVarioMode(on, sink) {
  if (!on) return { on: true, sink: false };
  if (!sink) return { on: true, sink: true };
  return { on: false, sink: false };
}
function saveHudVarioPref() {
  const v = !hudVarioSoundOn ? 'off' : (hudVarioSoundSink ? 'sink' : 'climb');
  try { localStorage.setItem(FPV_VARIO_SOUND_KEY, v); } catch (_) {}
}
export function syncHudSoundButton() {
  const btn = document.getElementById('hudSoundBtn');
  if (!btn) return;
  const replay = ctx.replayActive();
  const on = replay ? !!ctx.varioSoundOn : hudVarioSoundOn;
  const sink = on && (replay ? !!ctx.varioSoundSinkOn : hudVarioSoundSink);
  const mode = !on ? 'off' : (sink ? 'sink' : 'climb');
  // Sound can only be driven while replaying or while following (the live
  // beeper rides the follow rAF loop); elsewhere the control is deactivated.
  const available = replay || !!ctx.followedAddress();
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.disabled = !available;
  btn.dataset.mode = mode;
  const up = btn.querySelector('.hud-sound-up');
  if (up) up.hidden = !on;
  const down = btn.querySelector('.hud-sound-down');
  if (down) down.hidden = !sink;
  const label = !available ? 'Vario sound unavailable'
    : mode === 'off' ? 'Vario sound off — click for climb beeps'
    : mode === 'sink' ? 'Climb + sink sound — click to mute'
    : 'Climb beeps — click to add sink sound';
  btn.title = label;
  btn.setAttribute('aria-label', label);
}
function initHudSoundButton() {
  const btn = document.getElementById('hudSoundBtn');
  if (!btn || btn._fpvSoundInit) return;
  btn._fpvSoundInit = true;
  btn.innerHTML = HUD_SOUND_ICON;
  try {
    // 'off' | 'climb' | 'sink'; legacy boolean values migrate ('1' = climb).
    const v = localStorage.getItem(FPV_VARIO_SOUND_KEY);
    hudVarioSoundOn = v === '1' || v === 'climb' || v === 'sink';
    hudVarioSoundSink = v === 'sink';
  } catch (_) {}
  syncHudSoundButton();
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (ctx.replayActive()) {
      const m = nextVarioMode(!!ctx.varioSoundOn, !!ctx.varioSoundSinkOn);
      ctx.varioSoundOn = m.on;
      ctx.varioSoundSinkOn = m.sink;
      if (m.on) ensureVarioAudio();
      else stopVarioAudio();
      ctx.saveMenuPrefs();
      ctx.syncVarioSoundState();
    } else {
      const m = nextVarioMode(hudVarioSoundOn, hudVarioSoundSink);
      hudVarioSoundOn = m.on;
      hudVarioSoundSink = m.sink;
      saveHudVarioPref();
      if (m.on) ensureVarioAudio();
      else stopVarioAudio();
    }
    syncHudSoundButton();
  });
}

export function stopVarioAudio() {
  varioAudio.nextBeepAt = 0;
  varioAudio.atMs = 0;
  varioAudio.climb = 0;
  varioAudio.cat = 'off';
  if (varioAudio.gain && varioAudio.ctx) {
    try {
      const t = varioAudio.ctx.currentTime;
      varioAudio.gain.gain.cancelScheduledValues(t);
      // Short fade so stopping mid-beep does not click.
      varioAudio.gain.gain.setTargetAtTime(0.0001, t, 0.02);
    } catch (_) {}
  }
}

/** Drop the HUD climb averages (also feeds the trend arrow) on a camera reset. */
export function resetHudClimbState() {
  hudAvgClimb = null;
  hudAvgClimbAtMs = 0;
}

export function initHud(c) {
  ctx = c;
  watchHudRestoreControl = new FpvHudRestoreControl().addTo(ctx.map());
}
