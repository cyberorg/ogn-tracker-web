import { G } from './globals.js';
import { enrichTrackPoints, enrichedCourseAt, filterTrackSpikes } from './track-enrich.js';
import { decodeReplayTransport } from './track-transport.js';
import { igcStorePut, igcStoreForget } from './igc-store.js';
import { trackStoreGet, trackStoreReset } from './track-store.js';

// Non-focused replay aircraft keep a per-pilot fix array so the whole field can
// be interpolated between samples every frame (the focus track already does
// this). Server tracks are fetched in aligned chunks around the playhead; IGC
// tracks already live in G.igcTracks.
const REPLAY_FIELD_MAX_TRACKS = 80;
const REPLAY_FIELD_CONCURRENCY = 6;
// One chunk of the fleet is far smaller than the whole replay window, so
// loading starts sooner and memory stays bounded while scrubbing.
const REPLAY_FIELD_CHUNK_SEC = 1800;
const REPLAY_FIELD_MAX_CHUNKS = 8; // per pilot, ~4 hours of history
export const replayFieldTracks = new Map();
const replayFieldChunks = new Map(); // id -> kept chunk indexes (oldest first)
// Chunks currently being fetched. Keyed per chunk (not a single flag) so a
// forward jump starts immediately instead of queueing behind a slow batch for
// the chunk the playhead just left.
const replayFieldLoadingChunks = new Set();
// `${id}|${chunk}` -> wall ms before which the chunk must not be re-requested,
// plus the consecutive failure count that produced the backoff.
const replayFieldRetryAt = new Map();
const replayFieldFailures = new Map();
const REPLAY_FIELD_RETRY_MIN_MS = 4000;
const REPLAY_FIELD_RETRY_MAX_MS = 45000;
let replayFieldWindowSec = -1;
let replayFieldAbort = null;
let replayFieldSeq = 0;
let replayFieldTooltipAtMs = 0;
// Wall time of the last replay-driven syncWatchHud call. syncWatchHud has its
// own 250 ms gate, but only for its text readouts — the DOM bookkeeping before
// that gate still runs on every call, and both updateReplayFocusMarker and the
// playback tick call it, so one tick used to pay it twice. Module-local on
// purpose: G.* writes to names outside app.js's defs list are dropped.
let replayLastHudSyncMs = 0;
function replaySyncWatchHud(wallNow) {
  if (wallNow - replayLastHudSyncMs < 250) return;
  replayLastHudSyncMs = wallNow;
  G.syncWatchHud?.();
}

export function trimReplayStationaryStart(points) {
  if (!Array.isArray(points) || points.length < 2) return points || [];
  let streak = 0;
  let streakMeters = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1], cur = points[i];
    const dt = cur[3] - prev[3];
    if (!(dt > 0) || dt > G.REPLAY_TRACK_GAP_S) break;
    const meters = G.distMeters(prev[0], prev[1], cur[0], cur[1]);
    const speed = meters / dt;
    if (!Number.isFinite(meters) || speed > G.REPLAY_MAX_INTERP_SPEED_MS) {
      streak = 0; streakMeters = 0;
      continue;
    }
    if (speed < G.REPLAY_MOVE_SPEED_MS) {
      streak = 0; streakMeters = 0;
      continue;
    }
    streak++;
    streakMeters += meters;
    if (streak >= G.REPLAY_MOVE_MIN_LEGS && streakMeters >= G.REPLAY_MOVE_DISTANCE_M) {
      // Keep the last fix before the sustained moving leg as the launch point.
      return points.slice(i - streak);
    }
  }
  return points;
}

/** Split an G.aircraft's 24h fixes into distinct tracks on reception gaps. */
export function computeReplayTrackSegments(points, trimStationaryStart = false) {
  const valid = (Array.isArray(points) ? points : [])
    .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]))
    .slice()
    .sort((a, b) => a[3] - b[3]);
  const segments = [];
  let current = [];
  const pushSegment = () => {
    if (!current.length) return;
    const pts = trimStationaryStart ? trimReplayStationaryStart(current) : current;
    if (!pts.length) return;
    segments.push({ startTs: pts[0][3], endTs: pts[pts.length - 1][3], points: pts });
  };
  for (const p of valid) {
    if (current.length && p[3] - current[current.length - 1][3] > G.REPLAY_TRACK_GAP_S) {
      pushSegment();
      current = [];
    }
    current.push(p);
  }
  pushSegment();
  return segments;
}

/** Drawing keeps one continuous line; recording gaps are bridged, not drawn as breaks. */
export function computeReplayRenderSegments(points) {
  const pts = thinReplayPoints(points);
  if (!pts.length) return [];
  return [{ startTs: pts[0][3], endTs: pts[pts.length - 1][3], points: pts }];
}

export function igcTimelineBounds() {
  if (G.replaySource !== 'igc' || !G.igcTracks.size) return null;
  let minStart = Infinity, maxEnd = -Infinity, maxDur = 0;
  for (const t of G.igcTracks.values()) {
    if (!t.visible) continue;
    if (t.startMs < minStart) minStart = t.startMs;
    if (t.endMs > maxEnd) maxEnd = t.endMs;
    maxDur = Math.max(maxDur, t.endMs - t.startMs);
  }
  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd)) return null;
  if (G.igcAlignMode === 'start') return { startMs: minStart, endMs: minStart + maxDur };
  return { startMs: minStart, endMs: maxEnd };
}

/** Effective replay bounds: a fixed duration starting at the replay slider's anchor time. */
export function replayWindow() {
  // Competition replay: fixed SSS -> task-end window (set by startCompReplay),
  // independent of the generic range/window-anchor machinery.
  const cw = G.replayCompWindow;
  if (cw && G.replaySource !== 'igc' && Number.isFinite(cw.startMs) && Number.isFinite(cw.endMs) && cw.endMs > cw.startMs) {
    return { start: cw.startMs, end: cw.endMs };
  }
  if (G.replaySource === 'igc') {
    const b = igcTimelineBounds();
    if (b) {
      const full = Math.max(1000, b.endMs - b.startMs);
      const span = Math.min(G.replaySpanMs(), full);
      const start = Number.isFinite(G.replayWindowStartMs)
        ? Math.max(b.startMs, Math.min(b.endMs - span, G.replayWindowStartMs))
        : b.startMs;
      return { start, end: Math.min(b.endMs, start + span) };
    }
  }
  const span = G.replaySpanMs();
  const start = Number.isFinite(G.replayWindowStartMs) ? G.replayWindowStartMs : G.serverNow() - span;
  return { start, end: start + span };
}

// Re-anchor a replay window so the current playhead stays in view when the
// range changes. The window is centred on the playhead, then clamped inside
// the server's 24-hour history so it cannot extend into the future.
const REPLAY_MAX_HISTORY_MS = 24 * 3600 * 1000;
export function replayWindowStartForAnchor(anchorMs, spanMs, nowMs) {
  if (G.replaySource === 'igc') {
    const b = igcTimelineBounds();
    if (b) {
      const full = Math.max(1000, b.endMs - b.startMs);
      const span = Math.min(Math.max(spanMs, 1), full);
      const minStart = b.startMs;
      const maxStart = b.endMs - span;
      const center = (Number.isFinite(anchorMs) ? anchorMs : b.startMs) - span / 2;
      return Math.max(minStart, Math.min(maxStart, center));
    }
  }
  const span = Math.min(Math.max(spanMs, 1), REPLAY_MAX_HISTORY_MS);
  const minStart = nowMs - REPLAY_MAX_HISTORY_MS;
  const maxStart = nowMs - span;
  const center = (Number.isFinite(anchorMs) ? anchorMs : nowMs) - span / 2;
  return Math.max(minStart, Math.min(maxStart, center));
}

export function currentReplayTrackIndex() {
  if (!G.replayTrackSegments.length) return -1;
  let idx = 0;
  for (let i = 0; i < G.replayTrackSegments.length; i++) {
    if (G.replayTsMs >= G.replayTrackSegments[i].startTs * 1000) idx = i;
    else break;
  }
  return idx;
}

export function syncReplayTrackMarks() {
  const box = G.$('replayTrackMarks');
  if (!box) return;
  const segs = G.replayFollowAddress ? G.replayTrackSegments : [];
  // Align-by-start shifts every track so their starts coincide; the marks are
  // raw focused-track timestamps, so they need the same shift as the window.
  let marksOffsetMs = 0;
  if (G.replaySource === 'igc' && G.igcAlignMode === 'start') {
    const b = igcTimeBounds();
    const ft = G.igcTracks.get(G.replayFollowAddress);
    if (b && ft) marksOffsetMs = b.startMs - (Number(ft.startMs) || 0);
  }
  // Cheap signature first: the mark titles below need Intl formatting, which
  // used to run for every mark on every frame.
  const sig = `${marksOffsetMs}:` + segs.map((seg, i) => `${i}:${seg.startTs}:${seg.endTs}`).join(',');
  if (box.dataset.sig !== sig) {
    const fmt = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    box.replaceChildren();
    segs.forEach((seg, i) => {
      const start = document.createElement('i');
      start.className = 'replay-track-mark start';
      start.title = `Track ${i + 1} start: ${fmt(seg.startTs)}`;
      box.appendChild(start);
      const end = document.createElement('i');
      end.className = 'replay-track-mark end';
      end.title = `Track ${i + 1} end: ${fmt(seg.endTs)}`;
      box.appendChild(end);
    });
    box.dataset.sig = sig;
    box.dataset.win = ''; // fresh ticks have no position yet
  }
  if (!segs.length) return;
  const { start, end } = replayWindow();
  // Positions only depend on the window (and the align offset), which is fixed
  // during playback.
  const winKey = `${start}|${end}|${marksOffsetMs}`;
  if (box.dataset.win === winKey) return;
  box.dataset.win = winKey;
  [...box.children].forEach((tick, i) => {
    const ts = i % 2 === 0 ? segs[(i / 2) | 0].startTs : segs[((i - 1) / 2) | 0].endTs;
    const ratio = ((ts * 1000) + marksOffsetMs - start) / Math.max(1, end - start);
    tick.hidden = ratio < 0 || ratio > 1;
    tick.style.left = `calc(8px + (100% - 16px) * ${ratio})`;
  });
}

export function syncReplayTrackUi() {
  if (G.replaySource === 'igc') {
    const tracks = [...G.igcTracks.values()].filter(t => t.visible);
    const count = tracks.length;
    const idx = Math.max(0, tracks.findIndex(t => t.id === G.replayFollowAddress));
    const label = `${idx + 1}/${count}`;
    const cycleBtn = G.$('replayTrackCycle');
    if (cycleBtn) {
      cycleBtn.hidden = count < 1;
      if (!cycleBtn.hidden) {
        cycleBtn.textContent = label;
        cycleBtn.title = `Next IGC track (${label} of ${count})`;
        cycleBtn.setAttribute('aria-label', cycleBtn.title);
      }
    }
    syncReplayTrackMarks();
    if (G.replayActive) updateReplayTimeReadout();
    return;
  }
  const count = G.replayTrackSegments.length;
  const hasTracks = !!G.replayFollowAddress && count > 0;
  const label = `${currentReplayTrackIndex() + 1}/${count}`;
  // One compact button cycles forward through tracks; jumpToReplayTrack wraps
  // at the end, so every track stays reachable without two separate controls.
  const cycleBtn = G.$('replayTrackCycle');
  if (cycleBtn) {
    cycleBtn.hidden = !hasTracks;
    if (!cycleBtn.hidden) {
      cycleBtn.textContent = label;
      cycleBtn.title = `Next track (${label} of ${count})`;
      cycleBtn.setAttribute('aria-label', cycleBtn.title);
    }
  }
  syncReplayTrackMarks();
  if (G.replayActive) updateReplayTimeReadout();
}

/** Move to an adjacent track's first fix, wrapping at either end. */
export function jumpToReplayTrack(delta) {
  if (G.replaySource === 'igc') {
    const tracks = [...G.igcTracks.values()].filter(t => t.visible);
    if (tracks.length < 1) return;
    const idx = Math.max(0, tracks.findIndex(t => t.id === G.replayFollowAddress));
    const next = tracks[(idx + delta + tracks.length) % tracks.length];
    G.replayFollowAddress = next.id;
    loadReplayTrack();
    updateReplayFocusMarker();
    syncReplayFollowLabel();
    G.syncReplayModeButton();
    updateReplayTrackLine(true);
    loadReplaySlice();
    syncIgcReplayUi();
    syncReplayTrackUi();
    return;
  }
  if (G.replayTrackSegments.length < 1) return;
  const idx = (currentReplayTrackIndex() + delta + G.replayTrackSegments.length) % G.replayTrackSegments.length;
  G.replayTsMs = G.replayTrackSegments[idx].startTs * 1000;
  G.replayWindowStartMs = G.replayTsMs;
  updateReplaySliderFromTs();
  G.lastReplaySliceMinute = null;
  G.followCenteringPaused = false;
  G.replayLeadCenter = null;
  G.clearReplayFollowOffset();
  G.syncRecenterButton();
  G.centerOnFollowed(true, true, 0.2, true, true);
  syncReplayTrackUi();
  loadReplaySlice();
}

export function syncReplayRangeButton() {
  const btn = G.$('replayRange');
  if (!btn) return;
  // Competition replay uses the fixed SSS->end window: hide the range
  // button (and its click handler ignores clicks while comp window is set).
  const compWin = G.replayCompWindow && G.replaySource !== 'igc';
  btn.hidden = !!compWin;
  if (compWin) return;
  const label = G.REPLAY_RANGE_LABELS[G.replayRangeIndex];
  const title = `Replay window: ${G.REPLAY_RANGE_TITLES[G.replayRangeIndex]} (click to cycle)`;
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

export function syncReplayDirectionButton() {
  const btn = G.$('replayReverse');
  if (!btn) return;
  const reversed = G.replayDirection < 0;
  btn.classList.toggle('active', reversed);
  btn.setAttribute('aria-pressed', String(reversed));
  btn.title = reversed ? 'Rewinding — click to play forward' : 'Rewind replay';
  btn.setAttribute('aria-label', reversed ? 'Rewind active, click to play forward' : 'Rewind replay');
}

export function replayCameraModeName() { return G.replayCameraModeState; }
export function followCameraModeName() { return G.followCameraModeState; }
export function noteCamTransition(scope, mode, reason, extra) {
  G.camDebugLast = { ts: Date.now(), scope, mode, reason: reason || '', ...(extra || {}) };
}
export function setReplayCameraModeVars(mode, reason) {
  G.replayCameraModeState = mode;
  // The active-mode booleans live in app.js; without these the CC/FPV camera
  // branches never run (mode state would show in the button, but the camera
  // stayed in normal follow and the FPV HUD never showed).
  G.replayChaseActive = mode === 'cc';
  G.replayFpvActive = mode === 'fpv';
  // FPV camera axes (smoothing, look offset, user zoom) must not survive a
  // mode change, and the FPV base-track dim needs a 3D line re-sync.
  G.resetFpvCameraState?.();
  if (G.map3dReady && G.map3dActive) G.s3dMarkLines?.({ tracks: true });
  G.noteCamTransition('replay', mode, reason);
  // Keep MapLibre's ground-elevation rule in step with the mode: FPV needs it
  // off (eye reconstructs from our solved elevation), everything else needs it
  // on (center rides the terrain). Runs before any exit camera ease.
  if (G.syncMap3dGroundClamp) { try { G.syncMap3dGroundClamp(); } catch {} }
}
export function setFollowCameraModeVars(mode, reason) {
  G.followCameraModeState = mode;
  G.followChaseActive = mode === 'cc';
  G.followFpvActive = mode === 'fpv';
  G.resetFpvCameraState?.();
  if (G.map3dReady && G.map3dActive) G.s3dMarkLines?.({ tracks: true });
  G.noteCamTransition('live', mode, reason);
  // Leaving live FPV (or live camera modes entirely) must silence the beeper;
  // the rAF loop that drove it stops as soon as the target changes.
  if (!G.replayActive) G.stopVarioAudio?.();
  if (G.syncMap3dGroundClamp) { try { G.syncMap3dGroundClamp(); } catch {} }
}
window.__camDebug = () => ({
  follow: { mode: G.followCameraModeState, unfollowNext: G.followUnfollowNext, followed: G.followedAddress },
  replay: { mode: G.replayCameraModeState, followed: G.replayFollowAddress, active: G.replayActive },
  map3d: { ready: G.map3dReady, active: G.map3dActive, paused: G.map3dPaused },
  last: G.camDebugLast
});

/**
 * Replay camera cycle: default follow(F) -> CC -> FP -> default follow(F).
 * The replay bar no longer has its own camera button; the map's follow button
 * drives both live and replay, so this just refreshes that shared control.
 */
export function syncReplayModeButton() {
  G.syncFollowModeButton();
}
export function syncReplayChaseButton() { G.syncReplayModeButton(); }

export function smoothChaseBearing(target, dtMs = 0, deadbandDeg = 1.0) {
  if (!Number.isFinite(target)) return null;
  const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const t = ((target % 360) + 360) % 360;
  if (!Number.isFinite(G.chaseSmoothedBearing)) {
    G.chaseSmoothedBearing = t;
    G.chaseSmoothedBearingAtMs = nowMs;
    return G.chaseSmoothedBearing;
  }
  const delta = ((t - G.chaseSmoothedBearing + 540) % 360) - 180;
  if (Math.abs(delta) < deadbandDeg) { G.chaseSmoothedBearingAtMs = nowMs; return G.chaseSmoothedBearing; }
  const dt = Math.min(0.1, Math.max(16, dtMs > 0 ? dtMs : (nowMs - (G.chaseSmoothedBearingAtMs || nowMs))) / 1000);
  G.chaseSmoothedBearingAtMs = nowMs;
  // Fluid exponential smoothing. Real turns stay responsive; one- or two-degree
  // course noise is damped heavily so the camera does not twitch with it.
  // Replay playback speed scales the constant: at 8x the course changes 8x
  // faster in wall-clock time and the camera would otherwise lag the turn.
  // Constant tau (no gain bands): band-switching made the follower hunt in
  // sustained turns — lag grew under the slow tau, snapped forward under the
  // fast one, and the chase/FPV bearing surged instead of rotating smoothly.
  let spd = 1;
  if (G.replayActive) {
    const s = Number(typeof replaySpeed === 'function' ? replaySpeed() : (G.replaySpeed?.() ?? 1));
    if (Number.isFinite(s) && s > 1) spd = s;
  }
  const tau = 1.1 / spd;
  const step = delta * (1 - Math.exp(-dt / tau));
  G.chaseSmoothedBearing = ((G.chaseSmoothedBearing + step) % 360 + 360) % 360;
  return G.chaseSmoothedBearing;
}

export function followModeTargetAddress() {
  if (G.replayActive) return G.replayFollowAddress || null;
  if (G.followedAddress) return G.followedAddress;
  // Several selected tracks leave no unambiguous camera target; the
  // follow/chase/FPV button must stay hidden until one is chosen explicitly.
  if (G.selectedTracks.size > 1) return null;
  return G.activeTrackAddress || (G.selectedTracks.size === 1 ? [...G.selectedTracks.keys()][0] : null);
}

/** Shared follow/CC/FPV button state for live follow and replay follow. */
// Re-entrancy guard: disableFollowCameraMode/disableReplayCameraMode call
// back into syncFollowChaseButton -> here; without the guard the
// target-lost branch below recursed until stack exhaustion.
let syncFollowModeBusy = false;
export function syncFollowModeButton() {
  if (syncFollowModeBusy) return;
  syncFollowModeBusy = true;
  try { syncFollowModeButtonInner(); } finally { syncFollowModeBusy = false; }
}
function syncFollowModeButtonInner() {
  const btn = G.$('followChaseBtn');
  if (!btn) return;
  const replay = !!G.replayActive;
  const use3D = G.map3dReady && G.map3dActive && !G.map3dPaused;
  let following = replay ? !!G.replayFollowAddress : !!G.followedAddress;
  // A live follow target can drop out of the feed; replay targets come from the
  // selected track and stay valid until replay exits.
  if (!replay && following && G.aircraft.length > 0 && !G.findAircraftByAddress(G.followedAddress)) {
    // Clear the target BEFORE disabling camera mode: disable...() re-enters
    // this sync via syncFollowChaseButton, and a still-set followedAddress
    // would re-enter the target-lost branch forever.
    G.followedAddress = null;
    G.followUnfollowNext = false;
    G.disableFollowCameraMode({ noCamera: true, reason: 'target-lost' });
    G.syncRecenterButton();
    G.syncFollowChaseButton();
    G.updateListHint();
    following = false;
  }
  // A camera mode without a target (or without 3D) is meaningless.
  const cameraActive = replay
    ? (!!G.replayChaseActive || !!G.replayFpvActive)
    : (!!G.followChaseActive || !!G.followFpvActive);
  if (cameraActive && (!following || !use3D)) {
    const opts = { noCamera: !use3D, reason: !use3D ? '3d-unavailable' : 'not-following' };
    if (replay) G.disableReplayCameraMode(opts);
    else G.disableFollowCameraMode(opts);
  }
  const m = replay ? replayCameraModeName() : followCameraModeName(); // off|cc|fpv
  const unfollowNext = replay ? !!G.replayUnfollowNext : !!G.followUnfollowNext;
  const target = replay ? (G.replayFollowAddress || null) : followModeTargetAddress();
  const show = replay ? !!G.replayFollowAddress : (!!target || following);
  btn.hidden = !show;
  btn.disabled = !show;
  const dots3 = on => '<span class="mode-btn-dots" aria-hidden="true">' +
    `<span class="mode-dot${on === 0 ? ' on' : ''}"></span>` +
    `<span class="mode-dot${on === 1 ? ' on' : ''}"></span>` +
    `<span class="mode-dot${on === 2 ? ' on fpv' : ''}"></span></span>`;
  const dots2 = on => '<span class="mode-btn-dots" aria-hidden="true">' +
    `<span class="mode-dot${on === 0 ? ' on' : ''}"></span>` +
    `<span class="mode-dot${on === 1 ? ' on' : ''}"></span></span>`;
  let icon = G.FOLLOW_MODE_ICON_F, label = 'Follow', active = false, fpv = false;
  let dots = '';
  if (!following) {
    icon = G.FOLLOW_MODE_ICON_F; label = 'Follow inactive — tap to follow'; active = false;
    dots = use3D ? dots3(-1) : dots2(-1);
  } else if (m === 'cc') {
    icon = G.FOLLOW_MODE_ICON_CC;
    label = replay
      ? (unfollowNext ? 'Chase cam active — tap to return to follow' : 'Chase cam active — tap for first person')
      : (unfollowNext ? 'Chase cam active — tap to unfollow' : 'Chase cam active — tap for first person');
    active = true;
    dots = dots3(1);
  } else if (m === 'fpv') {
    icon = G.FOLLOW_MODE_ICON_FP; label = 'First person active — tap for chase cam'; active = true; fpv = true;
    dots = dots3(2);
  } else {
    icon = G.FOLLOW_MODE_ICON_F;
    label = replay
      ? (use3D ? 'Follow active — tap for chase cam' : 'Follow active')
      : (use3D ? (unfollowNext ? 'Follow active — tap to unfollow' : 'Follow active — tap for chase cam') : 'Follow active — tap to unfollow');
    active = true;
    dots = use3D ? dots3(0) : dots2(0);
  }
  btn.innerHTML = `<span class="mode-btn-main">${icon}</span>${dots}`;
  btn.classList.toggle('active', active);
  btn.classList.toggle('fpv-active', fpv);
  btn.setAttribute('aria-pressed', String(active));
  btn.title = label;
  btn.setAttribute('aria-label', label);
}
export function syncFollowChaseButton() { G.syncFollowModeButton(); }

/** Bearing when chase opens, so the camera starts directly behind the G.aircraft. */
export function replayChaseStartBearing() {
  const pos = interpolateReplayFocusPosition(G.replayTsMs);
  const course = Number(pos?.course);
  if (!Number.isFinite(course) || pos?.noFix) return null;
  return ((course % 360) + 360) % 360;
}

/** Leave CC/FPV; reset-camera calls this with noCamera to avoid two eases. */
export function disableReplayCameraMode(opts = {}) {
  G.replayUnfollowNext = false;
  G.setReplayCameraModeVars('off', opts.reason || 'disable');
  G.chaseSmoothedBearing = null; G.chaseSmoothedBearingAtMs = 0; G.chaseCirclingUntilMs = 0; G.chaseLastCam = null; G.chaseUserZoom = null; G.chaseUserAdjusted = false; if (window.__replayCourseSmooth) { window.__replayCourseSmooth.course = NaN; window.__replayCourseSmooth.at = 0; }
  G.replayChaseOverTerrain = false;
  G.replayChaseBasePitch = G.REPLAY_CHASE_PITCH;
  G.replayChasePitchEaseUntil = 0;
  G.clearReplayFollowOffset();
  G.replayLeadCenter = null;
  G.followCenteringPaused = false;
  G.syncReplayChaseButton(); G.syncFollowChaseButton();
  G.syncRecenterButton();
  syncReplayFollowLabel();
  G.syncWatchHud();
  try { const dz = G.map3d?.doubleClickZoom || G.map3d?.dblclickZoom; G.map3d?.dragPan?.enable?.(); G.map3d?.touchZoomRotate?.enable?.(); dz?.enable?.(); } catch (e) {}
  if (!opts.noCamera && G.map3dReady && G.map3dActive) {
    const ll = G.focusLatLng();
    if (ll) {
      const alt = G.focusAltitude();
      const c = G.s3dCameraCenterForPoint(ll.lng, ll.lat, alt) || L.latLng(ll.lat, ll.lng);
      const z2d = opts.resetZoom ? G.FOLLOW_START_ZOOM : G.map.getZoom();
      const z3d = opts.resetZoom ? Math.max(2, Math.min(16, G.FOLLOW_START_ZOOM + 1)) : G.map3d.getZoom();
      G.armLeafletCameraStop(c.lat, c.lng, z2d);
      G.arm3DCameraStop(c.lng, c.lat, z3d);
      G.map3d.easeTo({ center: [c.lng, c.lat], zoom: z3d, pitch: 58, bearing: 0, duration: 350 });
      G.map.setView(c, z2d, { animate: false });
    } else {
      const cam = { pitch: 58, bearing: 0, duration: 350 };
      if (opts.resetZoom) cam.zoom = Math.max(2, Math.min(16, G.FOLLOW_START_ZOOM + 1));
      G.map3d.easeTo(cam);
    }
  }
  return true;
}
export function disableReplayChase(opts = {}) { return G.disableReplayCameraMode ? G.disableReplayCameraMode(opts) : false; }

export function setReplayCameraMode(mode, opts = {}) {
  if (!G.replayActive || !G.replayFollowAddress || !G.map3dReady || !G.map3dActive || G.map3dPaused) return false;
  const m = (mode === 'fpv' || mode === 'cc') ? mode : 'off';
  if (m === 'off') return G.disableReplayCameraMode(opts);
  G.setReplayCameraModeVars(m, opts.reason || 'set');
  G.replayUnfollowNext = false;
  G.replayChaseOverTerrain = false;
  G.replayChaseBasePitch = G.REPLAY_CHASE_PITCH;
  G.replayChasePitchEaseUntil = 0;
  G.followCenteringPaused = false;
  G.replayLeadCenter = null;
  G.clearReplayFollowOffset();
  try { const dz = G.map3d?.doubleClickZoom || G.map3d?.dblclickZoom; if (m === 'fpv') { G.map3d?.dragPan?.disable?.(); G.map3d?.touchZoomRotate?.disable?.(); dz?.disable?.(); } else { G.map3d?.dragPan?.enable?.(); G.map3d?.touchZoomRotate?.enable?.(); dz?.enable?.(); } } catch (e) {}
  G.syncReplayChaseButton(); G.syncFollowChaseButton();
  G.syncRecenterButton();
  G.syncWatchHud();
  if (G.map3dReady && G.map3dActive) {
    G.applyChaseEntryFraming?.(replayChaseStartBearing(), m === 'cc');
  } else {
    G.centerOnFollowed(true, true, 0.35, true);
  }
  return true;
}
export function setReplayChase(on) { return on ? setReplayCameraMode('cc') : setReplayCameraMode('off'); }
export function cycleReplayCameraMode() {
  if (!G.replayActive || !G.replayFollowAddress) return false;
  const use3D = G.map3dReady && G.map3dActive && !G.map3dPaused;
  const m = replayCameraModeName();
  if (m === 'cc') {
    if (G.replayUnfollowNext) { G.replayUnfollowNext = false; return setReplayCameraMode('off'); }
    G.replayUnfollowNext = false;
    return setReplayCameraMode('fpv');
  }
  if (m === 'fpv') {
    const r = setReplayCameraMode('cc');
    G.replayUnfollowNext = !!r;
    if (r) syncReplayModeButton();
    return r;
  }
  // m === off (default replay follow)
  if (use3D) { G.replayUnfollowNext = false; return setReplayCameraMode('cc'); }
  return false;
}

export function disableFollowCameraMode(opts = {}) {
  setFollowCameraModeVars('off', opts.reason || 'disable');
  G.followUnfollowNext = false;
  G.chaseSmoothedBearing = null; G.chaseSmoothedBearingAtMs = 0; G.chaseCirclingUntilMs = 0; G.chaseLastCam = null; G.chaseUserZoom = null; G.chaseUserAdjusted = false; if (window.__replayCourseSmooth) { window.__replayCourseSmooth.course = NaN; window.__replayCourseSmooth.at = 0; }
  G.followChaseOverTerrain = false;
  G.followChaseBasePitch = G.REPLAY_CHASE_PITCH;
  G.followChasePitchEaseUntil = 0;
  G.followCenteringPaused = false;
  G.syncFollowChaseButton();
  G.syncRecenterButton();
  G.syncWatchHud();
  try { const dz = G.map3d?.doubleClickZoom || G.map3d?.dblclickZoom; G.map3d?.dragPan?.enable?.(); G.map3d?.touchZoomRotate?.enable?.(); dz?.enable?.(); } catch (e) {}
  if (!opts.noCamera && G.map3dReady && G.map3dActive && G.followedAddress) {
    const a = G.findAircraftByAddress(G.followedAddress);
    if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
      const z2d = opts.resetZoom ? G.FOLLOW_START_ZOOM : G.map.getZoom();
      const z3d = opts.resetZoom ? Math.max(2, Math.min(16, G.FOLLOW_START_ZOOM + 1)) : G.map3d.getZoom();
      G.map.setView([a.lat, a.lon], z2d, { animate: false });
      G.unclusterFollowedMarker(G.followedAddress);
      const c = G.s3dCameraCenterForPoint(a.lon, a.lat, a.altitude ?? null) || L.latLng(a.lat, a.lon);
      G.armLeafletCameraStop(c.lat, c.lng, z2d);
      G.arm3DCameraStop(c.lng, c.lat, z3d);
      G.map3d.easeTo({ center: [c.lng, c.lat], zoom: z3d, pitch: 58, bearing: 0, duration: 350 });
      G.map.setView(c, z2d, { animate: false });
    } else {
      const cam = { pitch: 58, bearing: 0, duration: 350 };
      if (opts.resetZoom) cam.zoom = Math.max(2, Math.min(16, G.FOLLOW_START_ZOOM + 1));
      G.map3d.easeTo(cam);
    }
  } else if (!opts.noCamera && G.map3dReady && G.map3dActive) {
    const cam = { pitch: 58, bearing: 0, duration: 350 };
    if (opts.resetZoom) cam.zoom = Math.max(2, Math.min(16, G.FOLLOW_START_ZOOM + 1));
    G.map3d.easeTo(cam);
  }
  return true;
}
export function disableFollowChase(opts = {}) { return G.disableFollowCameraMode ? G.disableFollowCameraMode(opts) : false; }

export function setFollowCameraMode(mode, opts = {}) {
  if (G.replayActive || !G.followedAddress || !G.map3dReady || !G.map3dActive || G.map3dPaused) return false;
  const m = (mode === 'fpv' || mode === 'cc') ? mode : 'off';
  if (m === 'off') return G.disableFollowCameraMode(opts);
  setFollowCameraModeVars(m, opts.reason || 'set');
  G.followUnfollowNext = false;
  G.followChaseOverTerrain = false;
  G.followChaseBasePitch = G.REPLAY_CHASE_PITCH;
  G.followChasePitchEaseUntil = 0;
  G.followCenteringPaused = false;
  try { const dz = G.map3d?.doubleClickZoom || G.map3d?.dblclickZoom; if (m === 'fpv') { G.map3d?.dragPan?.disable?.(); G.map3d?.touchZoomRotate?.disable?.(); dz?.disable?.(); } else { G.map3d?.dragPan?.enable?.(); G.map3d?.touchZoomRotate?.enable?.(); dz?.enable?.(); } } catch (e) {}
  G.syncFollowChaseButton();
  G.syncRecenterButton();
  G.syncWatchHud();
  if (G.map3dReady && G.map3dActive) {
    const a = G.aircraft.find(x => x.address === G.followedAddress);
    const course = Number(a?.course);
    const bearing = Number.isFinite(course) ? ((course % 360) + 360) % 360 : null;
    G.applyChaseEntryFraming?.(bearing, m === 'cc');
  } else {
    G.centerOnFollowed(true, true, 0.35, true);
  }
  return true;
}
export function setFollowChase(on) { return on ? setFollowCameraMode('cc') : setFollowCameraMode('off'); }
export function cycleFollowMode() {
  if (G.replayActive) return false;
  const target = followModeTargetAddress();
  const following = !!G.followedAddress;
  const use3D = G.map3dReady && G.map3dActive && !G.map3dPaused;
  if (!following) {
    if (!target) return false;
    G.followUnfollowNext = false;
    G.toggleFollow(target);
    return true;
  }
  const m = followCameraModeName();
  if (m === 'cc') {
    if (G.followUnfollowNext) { G.followUnfollowNext = false; G.toggleFollow(G.followedAddress); return true; }
    G.followUnfollowNext = false;
    return setFollowCameraMode('fpv');
  }
  if (m === 'fpv') {
    const r = setFollowCameraMode('cc');
    G.followUnfollowNext = !!r;
    if (r) syncFollowModeButton();
    return r;
  }
  // m === off, currently following
  if (use3D) {
    G.followUnfollowNext = false;
    return setFollowCameraMode('cc');
  }
  // 2D: unfollow
  G.followUnfollowNext = false;
  G.toggleFollow(G.followedAddress);
  return true;
}
export function cycleFollowCameraMode() {
  // One camera button for both scopes: in replay it drives the replay camera,
  // otherwise the live follow camera.
  if (G.replayActive) return cycleReplayCameraMode();
  return cycleFollowMode();
}

const REPLAY_COLLAPSE_ICON_DOWN = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 6l5 5 5-5"/></svg>';
const REPLAY_COLLAPSE_ICON_UP = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 10l5-5 5 5"/></svg>';

/** Collapse only hides the replay chrome; playback and follow keep running. */
export function syncReplayCollapseButton() {
  const btn = G.$('replayCollapse');
  const bar = G.$('replayBar');
  if (!btn || !bar) return;
  btn.hidden = !G.replayActive;
  btn.innerHTML = G.replayBarCollapsed ? REPLAY_COLLAPSE_ICON_UP : REPLAY_COLLAPSE_ICON_DOWN;
  btn.setAttribute('aria-expanded', String(!G.replayBarCollapsed));
  const title = G.replayBarCollapsed ? 'Expand replay bar' : 'Collapse replay bar';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  bar.classList.toggle('collapsed', G.replayActive && G.replayBarCollapsed);
}

export function setReplayBarCollapsed(collapsed) {
  if (!G.replayActive) return false;
  G.replayBarCollapsed = !!collapsed;
  syncReplayCollapseButton();
  // Each state has its own placement: the pill returns to its remembered
  // spot, the expanded bar docks back at the bottom.
  G.applyReplayBarPosition?.();
  G.bringToFront(G.$('replayBar'));
  // Recompute desktop map space; the collapsed strip no longer reserves room.
  G.syncBottomBarOffset();
  return true;
}

export function syncReplayTimeToggle() {
  const btn = G.$('replayTime');
  if (!btn) return;
  btn.disabled = !G.replayFollowAddress;
  G.replayTimeReadoutSig = '';
  if (G.replayActive) updateReplayTimeReadout();
}

export function syncReplayFollowLabel() {
  const scopeBtn = G.$('replayClearFollow');
  const hasFocus = !!G.replayFollowAddress;
  if (scopeBtn) {
    scopeBtn.hidden = !hasFocus;
    scopeBtn.textContent = G.compactReplayUi()
      ? (G.replayOnlyFocus ? '👁' : '🎯')
      : (G.replayOnlyFocus ? '👁 All' : '🎯 Only');
    scopeBtn.title = G.replayOnlyFocus ? 'Show all aircraft while staying centered' : 'Show only this aircraft';
    scopeBtn.setAttribute('aria-label', scopeBtn.title);
  }
  syncReplayTimeToggle();
  syncReplayTrackUi();
}

export function replayTsFromSlider() {
  const slider = G.$('replaySlider');
  const ratio = Number(slider.value) / Math.max(1, Number(slider.max));
  const { start, end } = replayWindow();
  return start + (end - start) * ratio;
}

export function updateReplaySliderFromTs() {
  const slider = G.$('replaySlider');
  const max = Math.max(1, Number(slider.max));
  const { start, end } = replayWindow();
  const ratio = (G.replayTsMs - start) / Math.max(1, end - start);
  slider.value = String(Math.max(0, Math.min(max, ratio * max)));
  // Keep the duplicate-event guard armed for the next real user input.
  G.lastReplayScrubValue = slider.value;
}

export function wrapReplayLon(lon) {
  let v = lon % 360;
  if (v < -180) v += 360;
  else if (v > 180) v -= 360;
  return v;
}

/**
 * Course at a replay time: interpolated between the bracketing segment's
 * bearing and the next segment's, weighted by progress through the segment,
 * so the focus heading rotates continuously through turns instead of
 * stepping at each fix. Null on a jump/implausible hop.
 */
export function replayCourseAt(tsSec) {
  const pts = G.replayTrackPoints;
  const n = pts.length;
  if (!Number.isFinite(tsSec) || !n) return null;
  let i0 = 0, i1 = Math.min(1, n - 1);
  if (tsSec > pts[n - 1][3]) {
    i0 = Math.max(0, n - 2);
    i1 = n - 1;
  } else if (tsSec > pts[0][3]) {
    let lo = 0, hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (pts[mid][3] <= tsSec) lo = mid;
      else hi = mid;
    }
    i0 = lo;
    i1 = hi;
  }
  const a = pts[i0], b = pts[i1];
  if (a === b) return null;
  const dt = b[3] - a[3];
  // Recording gaps are bridged, so the pair still defines the travel course.
  if (!(dt > 0)) return null;
  const speed = G.distMeters(a[0], a[1], b[0], b[1]) / dt;
  if (!Number.isFinite(speed) || speed > G.REPLAY_MAX_INTERP_SPEED_MS) return null;
  const course0 = G.bearingDeg(a[0], a[1], b[0], b[1]);
  if (!Number.isFinite(course0)) return course0;
  const c = pts[i1 + 1];
  if (c) {
    const dt2 = c[3] - b[3];
    if (dt2 > 0) {
      const speed2 = G.distMeters(b[0], b[1], c[0], c[1]) / dt2;
      if (Number.isFinite(speed2) && speed2 <= G.REPLAY_MAX_INTERP_SPEED_MS) {
        const course1 = G.bearingDeg(b[0], b[1], c[0], c[1]);
        if (Number.isFinite(course1)) {
          const alpha = Math.max(0, Math.min(1, (tsSec - a[3]) / dt));
          const dCourse = ((course1 - course0 + 540) % 360) - 180;
          return ((course0 + dCourse * alpha) % 360 + 360) % 360;
        }
      }
    }
  }
  return course0;
}

// Enriched focused track (track-enrich.js): smoothed course/climb/cumDist
// precomputed once per points-array identity. Camera consumers only; HUD and
// scoring keep reading the raw replayTrackPoints.
const enrichedFocusByPoints = new WeakMap();
// Per-point terrain elevations filled in behind the corridor frontier
// (Task 4): parallel to the points array, nulls until sampled.
let enrichedGroundPts = null;
let enrichedGroundArr = null;
let enrichedGroundNextIdx = 0;
let enrichedGroundFillInFlight = false;
function enrichedGroundFor(pts) {
  if (enrichedGroundPts !== pts) {
    enrichedGroundPts = pts;
    enrichedGroundArr = new Array(pts.length).fill(null);
    enrichedGroundNextIdx = 0;
  }
  return enrichedGroundArr;
}
export function enrichedFocusPoints() {
  const pts = G.replayTrackPoints;
  if (!Array.isArray(pts) || pts.length < 2) return null;
  let enriched = enrichedFocusByPoints.get(pts);
  if (!enriched) {
    const ground = enrichedGroundPts === pts ? enrichedGroundArr : null;
    enriched = enrichTrackPoints(pts, ground ? { groundAltM: ground } : {});
    enrichedFocusByPoints.set(pts, enriched);
  }
  return enriched;
}
export { enrichedCourseAt };
// Best-effort ground fill up to content time throughMs (terrain-ready range):
// time-sliced (<=120 samples per call), never blocks playback.
async function fillEnrichedGround(throughMs) {
  if (enrichedGroundFillInFlight || typeof G.aglGroundElevationAsync !== 'function') return;
  const pts = G.replayTrackPoints;
  if (!Array.isArray(pts) || !pts.length) return;
  const arr = enrichedGroundFor(pts);
  enrichedGroundFillInFlight = true;
  try {
    let filled = 0;
    while (enrichedGroundNextIdx < pts.length && filled < 120) {
      const i = enrichedGroundNextIdx;
      const p = pts[i];
      const tsMs = Array.isArray(p) ? p[3] * 1000 : p?.tsMs;
      if (Number.isFinite(tsMs) && tsMs > throughMs) break;
      enrichedGroundNextIdx = i + 1;
      const lat = Array.isArray(p) ? p[0] : p?.lat, lon = Array.isArray(p) ? p[1] : p?.lon;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const g = await G.aglGroundElevationAsync(lon, lat);
        if (Number.isFinite(g)) {
          arr[i] = g;
          // Patch the cached enrichment in place: deleting the cache entry
          // forced a full synchronous re-enrich on the next camera tick for
          // every batch (review I7).
          const enr = enrichedFocusByPoints.get(pts);
          if (enr && enr[i]) {
            enr[i].groundAltM = g;
            enr[i].aglM = Number.isFinite(enr[i].alt) ? enr[i].alt - g : null;
          }
        }
      }
      filled++;
    }
  } catch (_) { /* best effort */ } finally { enrichedGroundFillInFlight = false; }
}

/**
 * Interpolate the focused replay G.aircraft between recorded fixes. Recording
 * gaps are bridged at constant progress, so the G.aircraft reaches the next fix
 * exactly at that fix's timestamp. Only implausible hops have no fix; the
 * antimeridian is crossed the short way.
 */
export function igcParseLatLon(dd, mm, mmm, hemi, isLon) {
  const deg = Number(dd);
  const min = Number(mm) + Number(mmm) / 1000;
  if (!Number.isFinite(deg) || !Number.isFinite(min)) return null;
  let v = deg + min / 60;
  const h = String(hemi || '').toUpperCase();
  if (isLon ? h === 'W' : h === 'S') v = -v;
  const maxAbs = isLon ? 180 : 90;
  if (Math.abs(v) > maxAbs) return null;
  return v;
}

export function igcParseDate(text) {
  // HFDTEddmmyy, HFDTE:ddmmyy, HFDTEDATE:ddmmyy,nn
  const m = text.match(/HFDTE(?:DATE)?[:\s]*([0-9]{2})([0-9]{2})([0-9]{2})/i);
  if (!m) return null;
  const dd = Number(m[1]), mm = Number(m[2]), yy = Number(m[3]);
  if (!(dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12)) return null;
  const year = yy >= 80 ? 1900 + yy : 2000 + yy;
  return { year, month: mm, day: dd };
}

export function igcHeaderValue(text, key) {
  const re = new RegExp(`^H[A-Z]${key}[^:]*:(.*)$`, 'im');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

export function igcGuessAircraftType(typeText) {
  const t = String(typeText || '').toLowerCase();
  if (!t) return 0;
  if (/(paraglid|paramotor|ppg|pgg|\(pg\)|\bpg\b|fai-3|nova\b|ozone\b|advance\b|gin\b|nivuk\b|skywalk\b|supair\b|u-turn\b|\bup\s+paraglid|swing\b|gradient\b|davinci\b|phi\b|bgd\b|airdesign\b|flow\s+paraglid|mentors?\b|factor\s*\d|enigma\b|icepeak\b|omega\b|sigma\b|buzz\b|hook\b|ion\b|rush\b)/.test(t)) return 7;
  if (/(hang\s*glid|hg\b|\(hg\)|fai-1|delta|moyes|wills\s*wing|icaro|aeros\b)/.test(t)) return 6;
  if (/(heli|gyro|rotor)/.test(t)) return 3;
  if (/(tow|tug|pawnee|dr400|robin|wilga)/.test(t)) return 2;
  if (/(ultralight|ul\b|trike|microlight|powered|motor|airplane|cessna|piper|cirrus|bonanza)/.test(t)) return 8;
  if (/(jet|airbus|boeing|turbine)/.test(t)) return 9;
  if (/(balloon)/.test(t)) return 11;
  if (/(sailplane|glider|asw|as[hkg]|ls\s*\d|dg\s*\d|ventus|discus|nimbus|duo|arcus|jantar|szd|swift|hp[h]|\b15m\b|\b18m\b|open class)/.test(t)) return 1;
  return 0;
}

export function igcTrackStats(points) {
  let distM = 0, maxAlt = -Infinity, minAlt = Infinity, maxClimb = -Infinity, maxSink = Infinity, maxSpeed = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const alt = Number(p[2]);
    if (Number.isFinite(alt)) { if (alt > maxAlt) maxAlt = alt; if (alt < minAlt) minAlt = alt; }
    if (i > 0) {
      const prev = points[i - 1];
      const dt = Number(p[3]) - Number(prev[3]);
      if (dt > 0) {
        const d = G.distMeters(prev[0], prev[1], p[0], p[1]);
        if (Number.isFinite(d)) distM += d;
        const speed = d / dt;
        if (Number.isFinite(speed) && speed > maxSpeed) maxSpeed = speed;
        if (Number.isFinite(prev[2]) && Number.isFinite(alt)) {
          const climb = (alt - prev[2]) / dt;
          if (climb > maxClimb) maxClimb = climb;
          if (climb < maxSink) maxSink = climb;
        }
      }
    }
  }
  return {
    distanceM: distM,
    maxAlt: Number.isFinite(maxAlt) ? maxAlt : null,
    minAlt: Number.isFinite(minAlt) ? minAlt : null,
    maxClimb: Number.isFinite(maxClimb) ? maxClimb : null,
    maxSink: Number.isFinite(maxSink) ? maxSink : null,
    maxSpeedMps: maxSpeed
  };
}

export function parseIgcText(text, filename = 'igc.igc') {
  const rawText = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = rawText.split('\n');
  const date = igcParseDate(rawText);
  const pilot = igcHeaderValue(rawText, 'PLT') || igcHeaderValue(rawText, 'PILOT') || '';
  const gliderType = igcHeaderValue(rawText, 'GTY') || igcHeaderValue(rawText, 'GLIDERTYPE') || '';
  const gliderId = igcHeaderValue(rawText, 'GID') || igcHeaderValue(rawText, 'GLIDERID') || '';
  const cid = igcHeaderValue(rawText, 'CID') || igcHeaderValue(rawText, 'COMPETITIONID') || '';
  const compClass = igcHeaderValue(rawText, 'CCL') || igcHeaderValue(rawText, 'COMPETITIONCLASS') || '';
  const label = (cid || gliderId || pilot || filename.replace(/\.igc$/i, '')).trim() || 'IGC';
  const aircraftType = igcGuessAircraftType(gliderType) || igcGuessAircraftType(compClass) || igcGuessAircraftType(label);

  const points = [];
  let prevSec = null;
  let dayOffset = 0;
  let baseDate = date ? Date.UTC(date.year, date.month - 1, date.day) : null;
  if (baseDate == null) {
    const now = new Date();
    baseDate = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  }

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line[0] !== 'B') continue;
    // B HHMMSS DDMMmmmN DDDMMmmmE A PPPPP GGGGG
    const m = line.match(/^B(\d{2})(\d{2})(\d{2})(\d{2})(\d{5})([NS])(\d{3})(\d{5})([EW])([AV])(\d{5})(\d{5})?/i);
    if (!m) continue;
    const hh = Number(m[1]), mi = Number(m[2]), ss = Number(m[3]);
    if (hh > 23 || mi > 59 || ss > 59) continue;
    const lat = igcParseLatLon(m[4], m[5].slice(0, 2), m[5].slice(2), m[6], false);
    const lon = igcParseLatLon(m[7], m[8].slice(0, 2), m[8].slice(2), m[9], true);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat === 0 && lon === 0) continue;
    const validAlt = String(m[10]).toUpperCase() === 'A';
    const pAlt = Number(m[11]);
    const gAlt = m[12] != null ? Number(m[12]) : NaN;
    let alt = Number.isFinite(gAlt) ? gAlt : (Number.isFinite(pAlt) ? pAlt : null);
    if (!validAlt && !Number.isFinite(gAlt)) alt = Number.isFinite(pAlt) ? pAlt : null;
    if (Number.isFinite(alt) && (alt < -500 || alt > 12000)) alt = null;

    const secOfDay = hh * 3600 + mi * 60 + ss;
    if (prevSec != null && secOfDay < prevSec - 3600) dayOffset += 86400; // midnight rollover
    prevSec = secOfDay;
    const ts = Math.floor((baseDate + (secOfDay + dayOffset) * 1000) / 1000);
    points.push([lat, lon, Number.isFinite(alt) ? alt : null, ts]);
  }

  points.sort((a, b) => a[3] - b[3]);
  return { label, pilot, gliderType, gliderId, cid, aircraftType, points, filename, date };
}

export function igcTrackColor(index) {
  const palette = [G.THEME.accent, G.THEME.yellow, G.THEME.red, '#60a5fa', '#f97316', '#a78bfa', '#34d399', '#f472b6'];
  return G.resolveCssColor(palette[index % palette.length], G.THEME.accent);
}

// Random track-dot colour for a newly imported IGC track, drawn from the same
// palette the track dots use and avoiding colours already taken by loaded
// IGC tracks so every imported flight stays distinguishable.
function randomIgcTrackColor() {
  const palette = G.TRACK_COLORS || [];
  const used = new Set([...G.igcTracks.values()].map(t => t.color));
  const free = palette.filter(c => !used.has(c));
  const pool = free.length ? free : palette;
  return G.resolveCssColor(pool[Math.floor(Math.random() * pool.length)], G.THEME.accent);
}

export function buildIgcReplayTrack(parsed, index) {
  const pts = (parsed.points || []).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]));
  if (pts.length < 2) return null;
  const id = `igc:${index}:${(parsed.filename || 'track').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const segments = computeReplayTrackSegments(pts, true);
  if (!segments.length) return null;
  const allPts = segments.flatMap(s => s.points);
  const stats = igcTrackStats(allPts);
  const startMs = allPts[0][3] * 1000;
  const endMs = allPts[allPts.length - 1][3] * 1000;
  const aircraftType = parsed.aircraftType || 1;
  return {
    id,
    label: parsed.label || parsed.filename || `IGC ${index + 1}`,
    pilot: parsed.pilot || '',
    gliderType: parsed.gliderType || '',
    gliderId: parsed.gliderId || '',
    cid: parsed.cid || '',
    guessedType: aircraftType,
    aircraftType,
    color: randomIgcTrackColor(),
    points: allPts,
    segments,
    startMs,
    endMs,
    visible: true,
    filename: parsed.filename || '',
    stats
  };
}

export function igcAllPoints() {
  const out = [];
  for (const t of G.igcTracks.values()) {
    if (t.visible) out.push(t);
  }
  return out;
}

export function igcTimeBounds() {
  let min = Infinity, max = -Infinity;
  for (const t of G.igcTracks.values()) {
    if (!t.visible) continue;
    if (t.startMs < min) min = t.startMs;
    if (t.endMs > max) max = t.endMs;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { startMs: min, endMs: max };
}

export function igcEffectivePoint(track, tsMs, opts) {
  if (!track || !Array.isArray(track.points) || !track.points.length) return null;
  // Callers that run this per point per frame precompute the global IGC bounds
  // once (igcTimeBounds scans every visible track).
  const alignOffset = opts?.igcBoundsStartMs !== undefined
    ? (G.igcAlignMode === 'start' ? (opts.igcBoundsStartMs - track.startMs) : 0)
    : (G.igcAlignMode === 'start' ? (igcTimeBounds()?.startMs - track.startMs) : 0);
  // When aligning by start, shift this track's time so all starts coincide.
  const localTsMs = tsMs - (alignOffset || 0);
  return interpolateTrackPointsAt(track.points, localTsMs, opts);
}

function replaySegmentMetrics(a, b, skipMetrics) {
  if (skipMetrics) return { speed: null, climb: null };
  const dt = b[3] - a[3];
  if (!(dt > 0)) return { speed: null, climb: null };
  const meters = G.distMeters(a[0], a[1], b[0], b[1]);
  return { speed: Number.isFinite(meters) ? meters / dt : null, climb: (a[2] != null && b[2] != null) ? (b[2] - a[2]) / dt : null };
}
function replayPointAt(p, m) {
  return { lat: p[0], lon: p[1], alt: p[2] ?? null, ts: p[3], interpolated: false, ...m };
}
function replayEndpointMetrics(a, b, status, skipMetrics) {
  if (skipMetrics) return { speed: null, climb: null, course: null, noFix: status !== 'fix', status };
  const m = replaySegmentMetrics(a, b, skipMetrics);
  const bad = m.speed != null && m.speed > G.REPLAY_MAX_INTERP_SPEED_MS;
  const course = (Number.isFinite(a[0]) && Number.isFinite(b[0])) ? G.bearingDeg(a[0], a[1], b[0], b[1]) : null;
  return { ...m, course: bad ? null : course, noFix: bad || status !== 'fix', status: bad ? 'implausible' : status };
}

export function interpolateTrackPointsAt(pts, tsMs, opts) {
  const n = pts.length;
  if (!n) return null;
  // Field markers only need position most frames; skip the haversine/bearing
  // metrics unless the caller asks (focus HUD always gets full metrics).
  const skipMetrics = !!opts?.skipMetrics;
  const t = tsMs / 1000;
  if (t < pts[0][3] - 1 || t > pts[n - 1][3] + 1) return null;
  if (t <= pts[0][3]) return replayPointAt(pts[0], replayEndpointMetrics(pts[0], pts[1] || pts[0], 'before', skipMetrics));
  if (t >= pts[n - 1][3]) return replayPointAt(pts[n - 1], replayEndpointMetrics(pts[n - 2] || pts[n - 1], pts[n - 1], 'after', skipMetrics));
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (pts[mid][3] <= t) lo = mid; else hi = mid; }
  const p0 = pts[lo], p1 = pts[hi];
  const dt = p1[3] - p0[3];
  const m = replaySegmentMetrics(p0, p1, skipMetrics);
  if (!(dt > 0)) return replayPointAt(p0, { speed: null, climb: null, course: null, noFix: true, status: 'implausible' });
  if (m.speed != null && m.speed > G.REPLAY_MAX_INTERP_SPEED_MS) return replayPointAt(p0, { speed: null, climb: null, course: null, noFix: true, status: 'implausible' });
  const alpha = (t - p0[3]) / dt;
  const alt = (p0[2] != null && p1[2] != null) ? p0[2] + (p1[2] - p0[2]) * alpha : (p0[2] ?? p1[2] ?? null);
  // Heading interpolated toward the next segment's bearing by alpha, so yaw
  // rotates continuously through turns instead of stepping at each fix.
  let course = skipMetrics ? null : G.bearingDeg(p0[0], p0[1], p1[0], p1[1]);
  if (!skipMetrics && Number.isFinite(course)) {
    const p2 = pts[hi + 1];
    if (p2) {
      const dt2 = p2[3] - p1[3];
      if (dt2 > 0) {
        const speed2 = G.distMeters(p1[0], p1[1], p2[0], p2[1]) / dt2;
        if (Number.isFinite(speed2) && speed2 <= G.REPLAY_MAX_INTERP_SPEED_MS) {
          const course1 = G.bearingDeg(p1[0], p1[1], p2[0], p2[1]);
          if (Number.isFinite(course1)) {
            const dCourse = ((course1 - course + 540) % 360) - 180;
            course = ((course + dCourse * alpha) % 360 + 360) % 360;
          }
        }
      }
    }
  }
  return {
    lat: p0[0] + (p1[0] - p0[0]) * alpha,
    lon: wrapReplayLon(p0[1] + wrapReplayLon(p1[1] - p0[1]) * alpha),
    alt, ts: t, ...m,
    course,
    noFix: false, status: 'fix', interpolated: alpha > 0 && alpha < 1
  };
}

// Resolve a replay id to its selected-track entry, alias-aware (raw key,
// canonical hex, live aircraft address). Comp replay soft-focus intentionally
// does not reload G.replayTrackPoints, so selected-track points are the
// fallback source for HUD metrics/position until/without a focus track load.
function replaySelectedEntryFor(address) {
  const selected = G.selectedTracks;
  if (!selected || typeof selected.get !== 'function') return null;
  const raw = String(address || '').trim().toLowerCase();
  if (!raw) return null;
  const canon = G.canonicalAddress ? String(G.canonicalAddress(raw) || raw).toLowerCase() : raw;
  let entry = selected.get(raw) || (canon && canon !== raw ? selected.get(canon) : null);
  if (!entry) {
    const live = G.findAircraftByAddress?.(raw);
    if (live?.address) {
      const lk = String(G.canonicalAddress?.(live.address) || live.address).toLowerCase();
      entry = selected.get(lk) || null;
    }
  }
  return entry || null;
}

function replaySelectedTrackPointsFor(address) {
  const pts = replaySelectedEntryFor(address)?.points;
  return Array.isArray(pts) && pts.length >= 2 ? pts : null;
}

export function interpolateReplayFocusPosition(tsMs) {
  if (!G.replayFollowAddress || !Number.isFinite(tsMs)) return null;
  if (G.replaySource === 'igc') {
    const track = G.igcTracks.get(G.replayFollowAddress);
    if (!track) return null;
    const pos = igcEffectivePoint(track, tsMs);
    if (!pos) return null;
    // keep ts as global replay time for UI; course from interpolation is fine
    return { ...pos, ts: tsMs / 1000 };
  }
  const selPts = replaySelectedTrackPointsFor(G.replayFollowAddress);
  let pts;
  if (G.replayCompWindow) {
    // Comp soft-focus switches between selected pilots without reloading
    // G.replayTrackPoints; always use the current focus's selected track so a
    // previous pilot's track can never leak into the HUD/camera.
    pts = selPts || [];
  } else {
    pts = (Array.isArray(G.replayTrackPoints) && G.replayTrackPoints.length) ? G.replayTrackPoints : (selPts || []);
  }
  const n = pts.length;
  if (!n) return null;
  const metrics = (a, b) => {
    const dt = b[3] - a[3];
    if (!(dt > 0)) return { speed: null, climb: null };
    const meters = G.distMeters(a[0], a[1], b[0], b[1]);
    return {
      speed: Number.isFinite(meters) ? meters / dt : null,
      climb: (a[2] != null && b[2] != null) ? (b[2] - a[2]) / dt : null
    };
  };
  const at = (p, m) => ({ lat: p[0], lon: p[1], alt: p[2] ?? null, ts: p[3], interpolated: false, ...m });
  const endpointMetrics = (a, b, status) => {
    const m = metrics(a, b);
    const bad = m.speed != null && m.speed > G.REPLAY_MAX_INTERP_SPEED_MS;
    return {
      ...m,
      course: bad ? null : replayCourseAt(b[3]),
      noFix: bad || status !== 'fix',
      status: bad ? 'implausible' : status
    };
  };
  const t = tsMs / 1000;
  if (t <= pts[0][3]) return at(pts[0], endpointMetrics(pts[0], pts[1] || pts[0], 'before'));
  if (t >= pts[n - 1][3]) return at(pts[n - 1], endpointMetrics(pts[n - 2] || pts[n - 1], pts[n - 1], 'after'));

  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid][3] <= t) lo = mid;
    else hi = mid;
  }
  const p0 = pts[lo], p1 = pts[hi];
  const dt = p1[3] - p0[3];
  const m = metrics(p0, p1);
  if (!(dt > 0)) {
    return at(p0, { speed: null, climb: null, course: null, noFix: true, status: 'implausible' });
  }
  if (m.speed != null && m.speed > G.REPLAY_MAX_INTERP_SPEED_MS) {
    return at(p0, { speed: null, climb: null, course: null, noFix: true, status: 'implausible' });
  }

  const alpha = (t - p0[3]) / dt;
  const alt = (p0[2] != null && p1[2] != null)
    ? p0[2] + (p1[2] - p0[2]) * alpha
    : (p0[2] ?? p1[2] ?? null);
  return {
    lat: p0[0] + (p1[0] - p0[0]) * alpha,
    lon: wrapReplayLon(p0[1] + wrapReplayLon(p1[1] - p0[1]) * alpha),
    alt,
    ts: t,
    ...m,
    course: replayCourseAt(t),
    noFix: false,
    status: 'fix',
    interpolated: alpha > 0 && alpha < 1
  };
}

// Display name for the focused replay aircraft. Live displayName alone
// misses offline pilots (past Airtribune/Flymaster comp replays have no live
// record, so the label fell back to e.g. "AIR6994_586X"): also consult the
// replay slice entry (server-resolved roster/DDB label) and comp's known
// pilot names. Address-like values (synthetic ids, hex, "Unknown") are
// never accepted as names at any step.
// The slice scans are O(slice) with a string allocation per element, and this
// runs per frame: cache the resolved label per (address, slice identities).
let replayFocusLabelCache = { addr: '', pointsRef: null, allRef: null, label: '' };
export function replayFocusLabel() {
  if (G.replaySource === 'igc' && G.replayFollowAddress && G.igcTracks.has(G.replayFollowAddress)) {
    return G.igcTracks.get(G.replayFollowAddress).label;
  }
  const addr = String(G.replayFollowAddress || '');
  if (!addr) return '';
  const addrKey = G.canonicalAddress?.(addr) || addr.toLowerCase();
  const realName = (v) => {
    const s = String(v || '').trim();
    if (!s || s.toLowerCase() === addr.toLowerCase()) return '';
    if (/^((?:fly|air)\d+_[a-z0-9]+x|[0-9a-f]{6}|unknown)$/i.test(s)) return '';
    return s;
  };
  const live = G.findAircraftByAddress?.(addr);
  const liveName = live ? realName(G.displayName?.(live)) : '';
  if (liveName) return liveName;
  const c = replayFocusLabelCache;
  if (c.addr === addr && c.pointsRef === G.replayPoints && c.allRef === G.replayAllPoints) return c.label;
  let label = '';
  for (const list of [G.replayPoints || [], G.replayAllPoints || []]) {
    const addrLower = addr.toLowerCase();
    let entry = list.find(p => p && String(p.id || '').toLowerCase() === addrLower);
    if (!entry && G.canonicalAddress) entry = list.find(p => p && G.canonicalAddress(p.id) === addrKey);
    const sliceName = realName(entry?.label);
    if (sliceName) { label = sliceName; break; }
  }
  if (!label) {
    try {
      label = realName(G.compNameForAddress?.(addr));
    } catch (_) {}
  }
  if (!label) label = addr.toUpperCase();
  replayFocusLabelCache = { addr, pointsRef: G.replayPoints, allRef: G.replayAllPoints, label };
  return label;
}

export function formatReplayClock(sec, compact, tz = null) {
  return new Date(sec * 1000).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: !compact,
    ...(tz ? { timeZone: tz } : {})
  });
}

/** IANA timezone at a lat/lon, cached by rounded position. */
export function locationTimeZone(lat, lon) {
  const tzlookupFn = globalThis.tzlookup;
  if (typeof tzlookupFn !== 'function' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (G.locationTzCache.has(key)) return G.locationTzCache.get(key) || null;
  let tz = null;
  try { tz = tzlookupFn(lat, lon) || null; } catch (e) {}
  if (G.locationTzCache.size > 200) {
    // Evict the oldest entry, not the whole map: a wholesale clear forces a
    // burst of tzlookup() trie walks right after.
    const oldest = G.locationTzCache.keys().next().value;
    if (oldest !== undefined) G.locationTzCache.delete(oldest);
  }
  G.locationTzCache.set(key, tz);
  return tz;
}

export function formatClockAtZone(ms, tz = null) {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    ...(tz ? { timeZone: tz } : {})
  });
}

/** Canonical IANA zone name so aliases (Asia/Kolkata vs Asia/Calcutta) compare equal. */
export function canonicalTimeZone(tz) {
  if (!tz) return '';
  try {
    const name = Intl.DateTimeFormat([], { timeZone: tz }).resolvedOptions().timeZone || tz;
    return /^(UTC|Etc\/GMT|Etc\/UTC|GMT)$/i.test(name) ? 'UTC' : name;
  } catch (e) { return tz; }
}

/** Append the regional clock only when the G.aircraft's zone differs from the browser's. */
export function lastSeenClockText(ms, lat, lon, localClock) {
  if (!localClock || !Number.isFinite(ms) || ms <= 0) return localClock || '';
  const tz = locationTimeZone(lat, lon);
  if (!tz) return localClock;
  let browserTz = '';
  try { browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
  if (canonicalTimeZone(tz) === canonicalTimeZone(browserTz)) return localClock;
  return `${localClock} Local · ${formatClockAtZone(ms, tz)} ${tzShortLabel(tz, ms)}`;
}

/** Position used for the replay clock's regional timezone. */
export function replayTimeZonePosition() {
  const pos = interpolateReplayFocusPosition(G.replayTsMs) || replayFocusFallbackPosition();
  if (pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) return pos;
  const slice = G.replayPoints.find(p => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (slice) return slice;
  const c = G.map.getCenter();
  return Number.isFinite(c.lat) && Number.isFinite(c.lng) ? { lat: c.lat, lon: c.lng } : null;
}

export function replayTimeZone() {
  // Without a focused G.aircraft there is no meaningful "trackpoint" position;
  // the whole replay bar then stays on browser local time.
  if (G.replayTimeMode !== 'track' || !G.replayFollowAddress) return null;
  const pos = replayTimeZonePosition();
  if (!pos) return null;
  return locationTimeZone(pos.lat, pos.lon);
}

export function tzShortLabel(tz, ms = Date.now()) {
  if (!tz) return 'UTC';
  try {
    const parts = new Intl.DateTimeFormat([], { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms));
    const name = parts.find(p => p.type === 'timeZoneName');
    if (name && name.value && name.value.length <= 8) return name.value;
  } catch (e) {}
  return String(tz).split('/').pop().replace(/_/g, ' ');
}

export function focusMetricText(speedKmh, climbMps, altM) {
  const parts = [];
  if (Number.isFinite(speedKmh)) parts.push(G.fmtWindSpeed(speedKmh));
  if (Number.isFinite(climbMps)) parts.push(G.fmtClimb(climbMps));
  if (Number.isFinite(altM)) parts.push(G.fmtAltCompact(altM));
  return parts.join(' · ');
}

// Live G.aircraft already carry km/h; replay trackpoints carry m/s.
export function liveFocusHudText(a) {
  if (!a) return '';
  return focusMetricText(
    Number.isFinite(a.speed) ? a.speed : NaN,
    Number.isFinite(a.climb) ? a.climb : NaN,
    Number.isFinite(a.altitude) ? a.altitude : NaN
  );
}

export function replayFocusHudText(pos) {
  if (!pos) return '';
  const metrics = focusMetricText(
    Number.isFinite(pos.speed) ? pos.speed * 3.6 : NaN,
    Number.isFinite(pos.climb) ? pos.climb : NaN,
    Number.isFinite(pos.alt) ? pos.alt : NaN
  );
  if (!pos.noFix) return metrics;
  const label = pos.status === 'gap' ? 'No fix · track gap'
    : pos.status === 'implausible' ? 'No fix · position jump'
    : pos.status === 'slice' ? 'No fix · nearby slice fix'
    : 'No fix at this time';
  return metrics ? `${label} · ${metrics}` : label;
}

export function focusHudHtml(text) {
  return `<div class="replay-hud focus-hud"><div class="hud-line">${G.esc(text || '—')}</div></div>`;
}

export function replayFocusMetricsText(pos) {
  return replayFocusHudText(pos);
}

export function applyReplayHud(marker, text) {
  const line = marker.getElement?.()?.querySelector('.hud-line');
  if (line && line.textContent !== text) line.textContent = text || '—';
}

let replayTimeReadoutBaseSig = '';
export function updateReplayTimeReadout(tsMs = G.replayTsMs) {
  const sec = Math.floor((tsMs || replayTsFromSlider()) / 1000);
  const compact = G.compactReplayUi();
  const hasFocus = !!G.replayFollowAddress;
  // Cheap part of the signature first: replayTimeZone() interpolates the
  // focus position, and this runs every frame while the readout changes
  // once per second.
  const baseSig = `${sec}:${compact}:${G.replayTimeMode}:${hasFocus ? 'focus' : 'nofocus'}`;
  if (baseSig === replayTimeReadoutBaseSig) return;
  replayTimeReadoutBaseSig = baseSig;
  const tz = replayTimeZone();
  const track = G.replayTimeMode === 'track' && hasFocus && !!tz;
  const sig = `${baseSig}:${tz || ''}`;
  if (sig === G.replayTimeReadoutSig) return;
  G.replayTimeReadoutSig = sig;
  const label = formatReplayClock(sec, compact, tz);
  G.$('replayTimeValue').textContent = label;
  G.$('replayTimeTag').textContent = track
    ? (compact ? 'T' : tzShortLabel(tz, sec * 1000))
    : (compact ? 'L' : 'Local');
  const btn = G.$('replayTime');
  btn.disabled = !hasFocus;
  btn.classList.toggle('track-time', track);
  if (!hasFocus) {
    const why = 'Trackpoint time needs a focused aircraft';
    btn.setAttribute('aria-label', `Replay time ${label} (browser local). ${why}.`);
    btn.title = `Replay time: ${label} (browser local). ${why}.`;
    return;
  }
  const where = track ? `at ${tz}` : 'browser local';
  const next = track ? 'browser local time' : 'time at the trackpoint location';
  btn.setAttribute('aria-label', `Replay time ${label} (${where}). Click to show ${next}.`);
  btn.title = `Replay time: ${label} (${where}). Click to show ${next}.`;
}

// The replay slice query returns the newest fix in a ±60 s window, which can
// be the *next* trackpoint. Before the full track loads, use that as a fallback
// so the focused G.aircraft is still represented; once track data exists the
// interpolated position is authoritative.
export function replayFocusFallbackPosition() {
  const p = G.replayPoints.find(x => x.id === G.replayFollowAddress &&
    Number.isFinite(x.lat) && Number.isFinite(x.lon));
  if (!p) return null;
  return {
    lat: p.lat,
    lon: p.lon,
    alt: p.alt ?? null,
    ts: Number.isFinite(p.ts) ? p.ts : G.replayTsMs / 1000,
    noFix: true,
    status: 'slice'
  };
}

// Throttled-tick field pass: interpolating + syncing the whole replay field
// every playback tick cost ~84 ms/tick on iPhone (2026-12-19 diag:
// focus=83.7ms), starving the same rAF loop that applies the cinematic
// camera (apply=6/s — every pan steppified). Adapt to the measured cost:
// cheap devices run the pass every tick; slow ones skip ticks so the camera
// subject stays display-rate while field markers refresh at a bounded
// cadence. Safe because the cine tour subject eases its target read from
// these same replayPoints (tau 1200 ms wall) and the focused pilot always
// interpolates every tick above. Non-throttled calls (slice load, scrub,
// fresh chunk landing) always run immediately and still feed the EMA.
let replayFieldTickEmaMs = 0;
let replayFieldTickLastWallMs = 0;
const REPLAY_FIELD_TICK_FAST_MS = 4;
const REPLAY_FIELD_TICK_MIN_MS = 16;
const REPLAY_FIELD_TICK_MAX_MS = 50;
function maybeUpdateReplayFieldMarkers(opts) {
  if (opts?.throttled && replayFieldTickEmaMs > REPLAY_FIELD_TICK_FAST_MS) {
    const interval = Math.max(REPLAY_FIELD_TICK_MIN_MS,
      Math.min(REPLAY_FIELD_TICK_MAX_MS, replayFieldTickEmaMs * 6));
    if (performance.now() - replayFieldTickLastWallMs < interval) return;
  }
  const t0 = performance.now();
  updateReplayFieldMarkers(G.replayTsMs);
  const dur = performance.now() - t0;
  replayFieldTickEmaMs = replayFieldTickEmaMs ? replayFieldTickEmaMs * 0.8 + dur * 0.2 : dur;
  replayFieldTickLastWallMs = performance.now();
}

// The focused G.aircraft gets its own marker so it can move smoothly even when
// the 1-minute slice has no fix for it yet. G.replayPoints still carries one
// synthetic entry so G.centerOnFollowed() can track it.
export function updateReplayFocusMarker(opts = {}) {
  if (!G.replayActive || !G.replayFollowAddress || !G.replayTsMs) {
    if (G.replayFocusMarker) {
      G.replayFocusGroup.clearLayers();
      G.replayFocusMarker = null;
    }
    G.sync3DReplayFocus(null);
    // The auto-subject tour has nothing followed, so this early path is the
    // one that runs on the device - time its two heavy parts too.
    let t0 = performance.now();
    G.evaluateCompetitionReplay?.(opts);
    t0 = markStat('fcomp', t0);
    maybeUpdateReplayFieldMarkers(opts);
    markStat('ffield', t0);
    // No focus: the track profile must still clear its playhead/hint.
    G.renderTrackProfile?.();
    return;
  }
  const pos = interpolateReplayFocusPosition(G.replayTsMs) || replayFocusFallbackPosition();
  if (!pos) {
    if (G.replayFocusMarker) {
      G.replayFocusGroup.clearLayers();
      G.replayFocusMarker = null;
    }
    G.sync3DReplayFocus(null);
    maybeUpdateReplayFieldMarkers(opts);
    G.renderTrackProfile?.();
    return;
  }
  let tMark = performance.now();
  G.sync3DReplayFocus(pos);
  tMark = markStat('f3d', tMark);
  const alt = pos.alt != null ? Math.round(pos.alt) : null;
  const ts = Math.floor(pos.ts);
  // Alias-aware lookup: the slice may carry the device under a relay id
  // (fnt07b5f5) while the focus/URL uses the hex (07b5f5). An exact match
  // missed and pushed a synthetic SECOND entry for the same aircraft.
  const focusKey = G.canonicalAddress?.(G.replayFollowAddress) || String(G.replayFollowAddress || '').toLowerCase();
  let entry = G.replayPoints.find(p => (G.canonicalAddress?.(p.id) || String(p.id || '').toLowerCase()) === focusKey);
  if (entry) {
    entry.lat = pos.lat;
    entry.lon = pos.lon;
    if (alt != null) entry.alt = alt;
    entry.ts = ts;
  } else {
    entry = {
      id: G.replayFollowAddress, label: replayFocusLabel(), lat: pos.lat, lon: pos.lon,
      alt, ts
    };
    G.replayPoints.push(entry);
  }
  entry.course = pos.course ?? null;
  entry.noFix = !!pos.noFix;

  // replayFocusLabel() consults the slice entry itself; using it directly
  // avoids a stale synthetic entry label (uppercase id minted before the
  // slice landed) shadowing the resolved pilot name.
  const label = replayFocusLabel();
  const metricsText = replayFocusMetricsText(pos);
  const igcStats = (G.replaySource === 'igc' && G.igcTracks.has(G.replayFollowAddress)) ? G.igcTracks.get(G.replayFollowAddress).stats : null;
  const statsText = igcStats ? ` · ${(igcStats.distanceM/1000).toFixed(1)}km` : '';
  const tooltip = `${G.esc(label)}${metricsText ? ' · ' + metricsText : ''}${statsText}`;
  const hudSig = metricsText;
  const replayColor = (G.replaySource === 'igc' && G.igcTracks.has(G.replayFollowAddress)) ? G.igcTracks.get(G.replayFollowAddress).color : (G.selectedTracks.get(G.canonicalAddress?.(G.replayFollowAddress) || G.replayFollowAddress)?.color || G.replayColorFor(G.replayFollowAddress));
  const replayColorStyle = G.markerColorStyle(replayColor);
  const isNew = !G.replayFocusMarker;
  if (isNew) {
    G.replayFocusMarker = L.marker([pos.lat, pos.lon], {
      icon: L.divIcon({
        className: `glider-icon replay-icon focused${pos.noFix ? ' no-replay-fix' : ''}`,
        html: `<div class="replay-dot focused" style="${replayColorStyle}"></div><div class="glider-label" style="${replayColorStyle}" title="${G.esc(label)}">` +
          `<span class="label-name">${G.esc(label)}</span></div>${focusHudHtml(metricsText)}`,
        iconSize: [16, 16], iconAnchor: [8, 8]
      }),
      zIndexOffset: 1000
    }).bindTooltip(tooltip);
    G.replayFocusMarker._replayId = G.replayFollowAddress;
    G.replayFocusMarker._tooltipSig = tooltip;
    G.replayFocusMarker._labelSig = label;
    G.replayFocusMarker._hudSig = '';
    G.replayFocusGroup.addLayer(G.replayFocusMarker);
    const elNew = G.replayFocusMarker.getElement?.();
    G.replayFocusMarker._dotEl = elNew?.querySelector('.replay-dot.focused') || null;
    G.replayFocusMarker._dotColorSig = replayColorStyle;
    G.replayFocusMarker._noFixSig = !!pos.noFix;
    G.replayFocusMarker._interpSig = !!pos.interpolated;
    elNew?.classList.toggle('replay-interpolated', !!pos.interpolated);
    applyReplayHud(G.replayFocusMarker, metricsText);
    G.replayFocusMarker._hudSig = hudSig;
  } else {
    G.replayFocusMarker.setLatLng([pos.lat, pos.lon]);
    const el = G.replayFocusMarker.getElement?.();
    const dot = G.replayFocusMarker._dotEl || (G.replayFocusMarker._dotEl = el?.querySelector('.replay-dot.focused') || null);
    if (dot && G.replayFocusMarker._dotColorSig !== replayColorStyle) {
      dot.setAttribute('style', replayColorStyle);
      G.replayFocusMarker._dotColorSig = replayColorStyle;
    }
    if (el) {
      if (G.replayFocusMarker._noFixSig !== !!pos.noFix) {
        el.classList.toggle('no-replay-fix', !!pos.noFix);
        G.replayFocusMarker._noFixSig = !!pos.noFix;
      }
      if (G.replayFocusMarker._interpSig !== !!pos.interpolated) {
        el.classList.toggle('replay-interpolated', !!pos.interpolated);
        G.replayFocusMarker._interpSig = !!pos.interpolated;
      }
    }
    if (G.replayFocusMarker._tooltipSig !== tooltip) {
      G.replayFocusMarker.setTooltipContent(tooltip);
      G.replayFocusMarker._tooltipSig = tooltip;
    }
    // The label span is baked into the icon HTML at creation; refresh it when
    // the resolved label improves (e.g. uppercase id -> pilot name once the
    // slice/comp name lands), or the tag keeps the stale fallback forever.
    if (G.replayFocusMarker._labelSig !== label) {
      const labelEl = G.replayFocusMarker.getElement?.()?.querySelector('.glider-label');
      const nameEl = labelEl?.querySelector('.label-name');
      if (nameEl && nameEl.textContent !== label) nameEl.textContent = label;
      if (labelEl) labelEl.title = label;
      G.replayFocusMarker._labelSig = label;
      G.scheduleMarkerLabelUpdate?.(true);
    }
    if (G.replayFocusMarker._hudSig !== hudSig) {
      applyReplayHud(G.replayFocusMarker, metricsText);
      G.replayFocusMarker._hudSig = hudSig;
    }
  }
  tMark = markStat('fdom', tMark);
  if (isNew) G.scheduleMarkerLabelUpdate(true);
  G.syncRecenterButton();
  // The watch HUD gates on the followed address, but nothing on the plain
  // replay-follow path re-synced it — its values used to freeze at the last
  // focus/camera-mode event (VAR stuck at the track-start "--"). Shares the
  // replay-wide 250 ms gate with the playback tick so one tick never pays for
  // two syncWatchHud calls.
  replaySyncWatchHud(performance.now());
  // Track profile panel: cache-hit path only moves its playhead (full
  // rebuilds are signature-gated inside renderTrackProfile).
  G.renderTrackProfile?.();
  tMark = markStat('fhud', tMark);
  G.evaluateCompetitionReplay?.(opts);
  tMark = markStat('fcomp', tMark);
  maybeUpdateReplayFieldMarkers(opts);
  markStat('ffield', tMark);
}

function resetReplayFieldTracks() {
  replayFieldSeq++;
  if (replayFieldAbort) replayFieldAbort.abort();
  replayFieldAbort = null;
  replayFieldTracks.clear();
  replayFieldChunks.clear();
  replayFieldLoadingChunks.clear();
  replayFieldRetryAt.clear();
  replayFieldFailures.clear();
  replayFieldWindowSec = -1;
}

// A chunk fetch that FAILED must leave the chunk uncovered. Recording it as
// covered (what used to happen) makes ensureReplayFieldTracks skip that pilot
// for the rest of the 30-minute chunk: its marker then sits frozen at the last
// slice position while the clock keeps running. Retry with a bounded backoff
// instead, so a transient 503/timeout heals within seconds.
function noteReplayFieldChunkFailure(id, chunk) {
  const key = `${id}|${chunk}`;
  const fails = (replayFieldFailures.get(key) || 0) + 1;
  replayFieldFailures.set(key, fails);
  const delay = Math.min(REPLAY_FIELD_RETRY_MAX_MS,
    REPLAY_FIELD_RETRY_MIN_MS * 2 ** Math.min(4, fails - 1));
  replayFieldRetryAt.set(key, performance.now() + delay);
}

function replayFieldRetryBlocked(id, chunk, nowMs) {
  const at = replayFieldRetryAt.get(`${id}|${chunk}`);
  if (at == null) return false;
  if (nowMs < at) return true;
  replayFieldRetryAt.delete(`${id}|${chunk}`);
  return false;
}

// Fallback for a host without the binary endpoint: one JSON request per pilot,
// bounded concurrency, merged into the same chunked cache shape.
async function fetchFieldTrackJson(id, signal, seq, startSec, endSec) {
  const chunk = Math.floor(startSec / REPLAY_FIELD_CHUNK_SEC);
  try {
    const res = await G.proxyFetch(
      `ogn-proxy.php?track=1&id=${encodeURIComponent(id)}&since=${startSec}&until=${endSec}`,
      { signal, timeoutMs: G.PROXY_TIMEOUT_MS.fullTrack }
    );
    if (!res.ok) { noteReplayFieldChunkFailure(id, chunk); return; }
    const data = await res.json();
    if (seq !== replayFieldSeq || !G.replayActive) return;
    const pts = (Array.isArray(data.points) ? data.points : [])
      .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]) &&
        p[3] >= startSec && p[3] <= endSec)
      .sort((a, b) => a[3] - b[3]);
    mergeReplayFieldChunk(id, chunk, pts);
  } catch (e) {
    if (e?.name !== 'AbortError') noteReplayFieldChunkFailure(id, chunk);
  }
}

/** Fetch fix arrays for the field in one compact binary request. */
// Merge one fetched chunk into a pilot's fix array, dropping the oldest chunk
// once the per-pilot budget is full. Only called for a RESPONSE (even an empty
// one) — never for a failed fetch.
function mergeReplayFieldChunk(id, chunk, pts) {
  const key = `${id}|${chunk}`;
  replayFieldRetryAt.delete(key);
  replayFieldFailures.delete(key);
  const lo = chunk * REPLAY_FIELD_CHUNK_SEC;
  const hi = lo + REPLAY_FIELD_CHUNK_SEC;
  const chunks = replayFieldChunks.get(id) || [];
  if (!chunks.includes(chunk)) chunks.push(chunk);
  let kept = replayFieldTracks.get(id) || [];
  while (chunks.length > REPLAY_FIELD_MAX_CHUNKS) {
    const drop = chunks.shift();
    const dlo = drop * REPLAY_FIELD_CHUNK_SEC;
    const dhi = dlo + REPLAY_FIELD_CHUNK_SEC;
    kept = kept.filter(p => !(p[3] >= dlo && p[3] < dhi));
  }
  replayFieldChunks.set(id, chunks);
  if (Array.isArray(pts) && pts.length) {
    const fresh = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p[3] >= lo && p[3] < hi) fresh.push(p);
    }
    if (fresh.length) {
      const lastKept = kept[kept.length - 1];
      // Fast path: sequential append (new chunk after tail) — avoids full copy/sort/dedup.
      if (!lastKept || fresh[0][3] >= lastKept[3]) {
        let start = 0;
        if (lastKept && fresh[0][3] === lastKept[3]) { kept[kept.length - 1] = fresh[0]; start = 1; }
        for (let i = start; i < fresh.length; i++) {
          const p = fresh[i];
          const prev = kept[kept.length - 1];
          if (prev && prev[3] === p[3]) kept[kept.length - 1] = p;
          else kept.push(p);
        }
        kept = filterTrackSpikes(kept);
      } else {
        // Out-of-order merge: linear merge of two sorted arrays, fetched data
        // wins on equal timestamps (same rule as the sequential fast path).
        const out = [];
        const push = p => {
          if (out.length && out[out.length - 1][3] === p[3]) out[out.length - 1] = p;
          else out.push(p);
        };
        let i = 0, j = 0;
        while (i < kept.length || j < fresh.length) {
          const a = kept[i], b = fresh[j];
          if (!b || (a && a[3] < b[3])) { out.push(a); i++; }
          else if (!a || b[3] < a[3]) { push(b); j++; }
          else { push(b); i++; j++; } // same ts: fetched data wins
        }
        kept = filterTrackSpikes(out);
      }
    }
  }
  replayFieldTracks.set(id, kept);
}

/** Fetch fix arrays for the field, one aligned time chunk at a time. */
function ensureReplayFieldTracks() {
  if (!G.replayActive || G.replaySource === 'igc' || G.replayOnlyFocus) return;
  const startSec = Math.floor(replayWindow().start / 1000);
  if (startSec !== replayFieldWindowSec) {
    resetReplayFieldTracks();
    replayFieldWindowSec = startSec;
  }
  // Drop cached chunks for pilots no longer in the slice: entries otherwise
  // accumulate for the whole replay session (each up to 8 chunks of fixes).
  const sliceIds = new Set();
  for (const p of G.replayPoints || []) {
    if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)) sliceIds.add(String(p.id).toLowerCase());
  }
  for (const id of replayFieldTracks.keys()) {
    if (sliceIds.has(id)) continue;
    replayFieldTracks.delete(id);
    replayFieldChunks.delete(id);
  }
  if (!Number.isFinite(G.replayTsMs)) return;
  const chunk = Math.floor((G.replayTsMs / 1000) / REPLAY_FIELD_CHUNK_SEC);
  if (replayFieldLoadingChunks.has(chunk)) return;
  const chunkStart = chunk * REPLAY_FIELD_CHUNK_SEC;
  const chunkEnd = chunkStart + REPLAY_FIELD_CHUNK_SEC - 1;
  if (!replayFieldAbort) replayFieldAbort = new AbortController();
  const signal = replayFieldAbort.signal;
  const seq = replayFieldSeq;
  const retryNow = performance.now();
  const focusId = G.replayFollowAddress
    ? (G.canonicalAddress ? G.canonicalAddress(G.replayFollowAddress) : String(G.replayFollowAddress || '').toLowerCase())
    : null;
  const ids = [];
  const seen = new Set();
  for (const p of G.replayPoints || []) {
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const id = String(p.id).toLowerCase();
    if (!id || (focusId != null && (G.canonicalAddress ? G.canonicalAddress(id) : id) === focusId) || seen.has(id)) continue;
    seen.add(id);
    if (!replayFieldChunks.get(id)?.includes(chunk) && !replayFieldRetryBlocked(id, chunk, retryNow)) ids.push(id);
    if (ids.length >= REPLAY_FIELD_MAX_TRACKS) break;
  }
  if (!ids.length) return;
  replayFieldLoadingChunks.add(chunk);
  // Older host / failed batch: per-pilot JSON fallback for just the ids the
  // shared store could not supply, with bounded concurrency. Resolves when the
  // whole batch has settled so the chunk stays single-flight meanwhile.
  const fallback = (list) => new Promise((resolve) => {
    if (!list.length) return resolve();
    let running = 0;
    let next = 0;
    let settled = 0;
    const pump = () => {
      while (running < REPLAY_FIELD_CONCURRENCY && next < list.length) {
        const id = list[next++];
        running++;
        fetchFieldTrackJson(id, signal, seq, chunkStart, chunkEnd).finally(() => {
          running--;
          settled++;
          pump();
          if (settled >= list.length) resolve();
        });
      }
    };
    pump();
  });
  (async () => {
    try {
      // Shared with comp scoring: fixes already fetched for the task window
      // need no second download here; only the missing ids use the fallback.
      const byId = await trackStoreGet(ids, chunkStart, chunkEnd, { timeoutMs: G.PROXY_TIMEOUT_MS.fullTrack });
      if (seq !== replayFieldSeq || !G.replayActive) return;
      const missing = [];
      for (const id of ids) {
        const pts = byId.get(id);
        if (pts && pts.length) mergeReplayFieldChunk(id, chunk, pts);
        else missing.push(id);
      }
      if (missing.length) await fallback(missing);
      if (seq !== replayFieldSeq || !G.replayActive) return;
      updateReplayFieldMarkers(G.replayTsMs);
    } catch (e) {
      // The shared store already isolates per-batch failures; a throw here is
      // unexpected, so back off instead of firing a per-pilot request storm.
      if (e?.name !== 'AbortError') for (const id of ids) noteReplayFieldChunkFailure(id, chunk);
    } finally {
      // resetReplayFieldTracks() bumps the sequence; a stale response from the
      // previous sequence must not delete the chunk key of a newer request.
      if (seq === replayFieldSeq) replayFieldLoadingChunks.delete(chunk);
    }
  })();
}

/** Move every non-focused replay marker to its interpolated position. */
export function updateReplayFieldMarkers(tsMs) {
  if (!G.replayActive || !Number.isFinite(tsMs)) return;
  let tMark = performance.now();
  if (G.replaySource !== 'igc') ensureReplayFieldTracks();
  tMark = markStat('fensure', tMark);
  const wall = performance.now();
  const refreshTooltip = wall - replayFieldTooltipAtMs >= 250;
  if (refreshTooltip) replayFieldTooltipAtMs = wall;
  // Null focus (the auto-subject tour follows nobody): comparing against it is
  // pointless, and canonicalAddress() per point per run is not free.
  const focusId = G.replayFollowAddress
    ? (G.canonicalAddress ? G.canonicalAddress(G.replayFollowAddress) : String(G.replayFollowAddress || '').toLowerCase())
    : null;
  // In 3D the Leaflet markers sit hidden under the canvas: skip building the
  // layer map and all setLatLng/tooltip writes (3D positions still sync below).
  const markers = new Map();
  if (!G.map3dActive) G.replayGroup?.eachLayer?.(l => { if (l._replayId) markers.set(l._replayId, l); });
  // Aligned IGC mode needs the global bounds; igcTimeBounds() scans every
  // visible track, so resolve it once per frame instead of per replay point.
  const igcBoundsStartMs = (G.replaySource === 'igc' && G.igcAlignMode === 'start')
    ? (igcTimeBounds()?.startMs ?? undefined) : undefined;
  const updates = [];
  for (const p of G.replayPoints || []) {
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const id = String(p.id).toLowerCase();
    if (focusId != null && (G.canonicalAddress ? G.canonicalAddress(id) : id) === focusId) continue;
    const selEntry = replaySelectedEntryFor(p.id);
    const isSelected = !!selEntry;
    const interpOpts = (refreshTooltip || isSelected) ? { igcBoundsStartMs } : { skipMetrics: true, igcBoundsStartMs };
    let pos = null;
    if (G.replaySource === 'igc') {
      const track = G.igcTracks.get(p.id);
      if (track) pos = igcEffectivePoint(track, tsMs, interpOpts);
    } else {
      const pts = replayFieldTracks.get(id);
      if (pts?.length) pos = interpolateTrackPointsAt(pts, tsMs, interpOpts);
      if (!pos && Array.isArray(selEntry?.points) && selEntry.points.length >= 2) {
        pos = interpolateTrackPointsAt(selEntry.points, tsMs, interpOpts);
      }
    }
    if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) continue;
    const alt = Number.isFinite(pos.alt) ? pos.alt : null;
    p.lat = pos.lat;
    p.lon = pos.lon;
    p.alt = alt;
    p.noFix = !!pos.noFix;
    p.replayStatus = pos.status || '';
    if (Number.isFinite(pos.ts)) p.ts = Math.floor(pos.ts);
    if (Number.isFinite(pos.speed)) p.speed = pos.speed;
    if (Number.isFinite(pos.climb)) p.climb = pos.climb;
    if (Number.isFinite(pos.course)) p.course = pos.course;
    const hudText = isSelected ? replayFocusHudText(pos) : null;
    updates.push({ id: p.id, lat: p.lat, lon: p.lon, alt, speed: p.speed, climb: p.climb, course: p.course, ts: p.ts, hudText });
    if (!G.map3dActive) {
      const marker = markers.get(p.id);
      if (marker) {
        marker.setLatLng([p.lat, p.lon]);
        if (hudText != null) {
          const hudLine = marker.getElement?.()?.querySelector?.('.hud-line');
          if (hudLine && hudLine.textContent !== hudText) hudLine.textContent = hudText || '—';
        }
        if (refreshTooltip) {
          const tip = `${G.esc(p.label)}${alt != null ? ' · ' + G.fmtAlt(alt) : ''}${Number.isFinite(p.ts) ? ' · ' + new Date(p.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`;
          if (marker._tooltipSig !== tip) { marker.setTooltipContent(tip); marker._tooltipSig = tip; }
        }
      }
    }
  }
  if (updates.length) G.sync3DReplayFieldPositions?.(updates);
  tMark = markStat('fmark', tMark);
  // Keep the terrain profile in step with the replayed field (throttled: it
  // redraws an SVG, so once per second is plenty).
  const profileNow = performance.now();
  if (profileNow - (updateReplayFieldMarkers._profileAt || 0) >= 900) {
    updateReplayFieldMarkers._profileAt = profileNow;
    G.renderProfile?.();
  }
  markStat('fprof', tMark);
}

export function stopReplayPlayback() {
  if (G.replayRafId !== null) {
    cancelAnimationFrame(G.replayRafId);
    G.replayRafId = null;
  }
  G.replayLastTickMs = 0;
  G.replayLastPanAtMs = 0;
  terrainHoldSinceMs = 0;
  terrainGaveUp = false;
  terrainHasAdvanced = false;
  showReplayBufferPill(false);
  G.stopVarioAudio?.();
  G.$('replayPlay').textContent = '▶';
  G.$('replayPlay').setAttribute('aria-label', 'Play replay');
}

/**
 * Replay slices are minute-indexed, but at high speed the playhead can cross
 * that boundary faster than the network can usefully refresh. Gate automatic
 * refreshes by wall time as well; explicit slider/range actions still call
 * loadReplaySlice() directly.
 */
export function maybeLoadReplaySlice(wallNow) {
  if (G.replaySource === 'igc') {
    // 120 ms (~8 Hz), not 50: the tick already refreshes the focus marker and
    // this path re-renders the field markers plus the 3D points, which cost
    // ~25 ms per call on a phone - at 20 Hz that was half the replay tick and
    // the camera applied only 6x/s. The marker glide loop smooths positions
    // between refreshes, so 8 Hz is invisible.
    if (wallNow - G.lastReplaySliceFetchAtMs < 120) return;
    G.lastReplaySliceFetchAtMs = wallNow;
    // Auto refresh: do not force the progress rebuild (explicit seeks still
    // do). Forcing bypassed both the 100 ms throttle and the unchanged-key
    // check, so every 50 ms tick cleared and rebuilt every IGC polyline.
    // tickDriven also skips the duplicate focus update: the playback tick
    // calls updateReplayFocusMarker() right before this.
    loadReplaySlice(false, { tickDriven: true });
    return;
  }
  if (wallNow - G.lastReplaySliceFetchAtMs < G.REPLAY_SLICE_MIN_INTERVAL_MS) return;
  if (wallNow < replaySliceRetryAtMs) return;
  const minute = Math.floor(G.replayTsMs / 60000);
  if (minute === G.lastReplaySliceMinute) return;
  loadReplaySlice();
}

// Playback buffer frontier: the clock never runs past the last slice that
// actually landed. Without it, at high speed the playhead outran the network
// and the markers froze while the clock kept going. The hold is bounded so a
// dead server cannot freeze the replay forever, and an explicit seek
// re-anchors the frontier at the new position.
let replayBufferedUntilMs = -Infinity;
let replayBufferHoldSinceMs = 0;
let replayBufferGaveUp = false;
// Diagnostics: which path re-armed the buffer hold (a hold that is re-armed
// forever never gives up and the playhead freezes).
const replayBufferResetCounts = { seek: 0, slice: 0, wrap: 0 };
const REPLAY_BUFFER_MAX_HOLD_MS = 5000;
// Terrain frontier (STL preflight pattern): the playhead may not outrun the
// DEM-ready corridor while chase/cinematic drives the 3D camera. Same bounded
// hold semantics as the slice frontier above; the pre-first-advance hold is
// the shorter preflight timeout. ?replayPreflight=0 disables the whole gate
// (corridor prefetch still runs). Live/2D/plain-follow never gate.
let terrainBufferedUntilMs = -Infinity;
let terrainHoldSinceMs = 0;
let terrainGaveUp = false;
let terrainHasAdvanced = false;
let terrainFrontierAtMs = 0;
const REPLAY_PREFLIGHT_TIMEOUT_MS = 4000;
const REPLAY_PREFLIGHT_DISABLED = (() => {
  try { return new URLSearchParams(globalThis.location?.search || '').get('replayPreflight') === '0'; }
  catch (_) { return false; }
})();
export function terrainHoldDecision(s) {
  if (s.nextTs < s.frontierMs) return { hold: false, holdSinceMs: 0, gaveUp: false };
  if (s.gaveUp) return { hold: false, holdSinceMs: s.holdSinceMs, gaveUp: true };
  if (!s.holdSinceMs) return { hold: true, holdSinceMs: s.nowMs, gaveUp: false };
  if (s.nowMs - s.holdSinceMs < s.maxHoldMs) return { hold: true, holdSinceMs: s.holdSinceMs, gaveUp: false };
  return { hold: false, holdSinceMs: s.holdSinceMs, gaveUp: true };
}
function terrainGateActive() {
  if (REPLAY_PREFLIGHT_DISABLED) return false;
  // Mirror the corridor prefetch guards: on saveData/2g the prefetch never
  // runs, so the frontier could never advance and every entry/seek would pay
  // the full preflight hold for nothing (review I8).
  const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
  if (conn?.saveData || conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') return false;
  return G.map3dActive && (G.cinematicMode || G.replayChaseActive);
}
function updateTerrainFrontier(wallNow) {
  if (wallNow - terrainFrontierAtMs < 1000) return;
  terrainFrontierAtMs = wallNow;
  if (!terrainGateActive()) return;
  const through = G.s3dCorridorReadyThrough?.(G.replayTrackPoints, G.replayTsMs);
  if (through > terrainBufferedUntilMs) {
    terrainBufferedUntilMs = through;
    fillEnrichedGround(through === Infinity ? Infinity : through);
  }
}
function advanceReplayTo(nextTs, wallNow) {
  if (!terrainGateActive()) {
    terrainHoldSinceMs = 0; terrainGaveUp = false;
    G.replayTsMs = nextTs;
    return true;
  }
  const d = terrainHoldDecision({
    nextTs, frontierMs: terrainBufferedUntilMs, holdSinceMs: terrainHoldSinceMs,
    nowMs: wallNow, gaveUp: terrainGaveUp,
    maxHoldMs: terrainHasAdvanced ? REPLAY_BUFFER_MAX_HOLD_MS : REPLAY_PREFLIGHT_TIMEOUT_MS,
  });
  terrainHoldSinceMs = d.holdSinceMs;
  terrainGaveUp = d.gaveUp;
  if (d.hold) { showReplayBufferPill(true, 'Loading terrain…'); return false; }
  terrainHasAdvanced = true;
  showReplayBufferPill(false);
  G.replayTsMs = nextTs;
  return true;
}
// A response body can stall after the fetch itself resolved; proxyFetch's
// timeout only covers the fetch. Race the body read so a hung slice rejects
// into the retry path instead of wedging the playback frontier forever.
function replayBodyWithTimeout(promise, ms) {
  const timeoutMs = Number(ms) > 0 ? Number(ms) : 15000;
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Replay body timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)),
  ]);
}
let replayBufferPillEl = null;
function showReplayBufferPill(on, title) {
  if (!on) { if (replayBufferPillEl) replayBufferPillEl.hidden = true; return; }
  if (title && replayBufferPillEl) replayBufferPillEl.title = title;
  if (!replayBufferPillEl) {
    // Thin vertical charge bar hugging the replay bar's left edge (styled in
    // style.css): visible at a glance, takes no horizontal room on a phone.
    const el = document.createElement('div');
    el.id = 'replayBufferPill';
    el.title = 'Buffering replay…';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-label', 'Buffering replay');
    (G.$('replayBar') || document.body || document.documentElement).appendChild(el);
    replayBufferPillEl = el;
  }
  replayBufferPillEl.hidden = false;
}
// Re-anchor the buffer (explicit seek, focus load, replay exit).
export function noteReplaySeek(tsMs) {
  saveIgcSession(true);
  const ts = Number(tsMs);
  replayBufferedUntilMs = Number.isFinite(ts) ? ts : -Infinity;
  replayBufferHoldSinceMs = 0;
  replayBufferGaveUp = false;
  replayBufferResetCounts.seek++;
  terrainBufferedUntilMs = Number.isFinite(ts) ? ts : -Infinity;
  terrainHoldSinceMs = 0;
  terrainGaveUp = false;
  terrainHasAdvanced = false;
  // Storyboard seek seeding (single choke point: slider, keyboard and
  // track-profile seeks all funnel through noteReplaySeek).
  if (Number.isFinite(ts)) G.cineSeekToStoryboard?.(ts);
  replayPrefetchDone.clear();
  showReplayBufferPill(false);
}

// Shared query shape for the replay slice (real request and warm-ahead).
function replaySliceParams(ts) {
  const filtering = !!G.replayFollowAddress && G.replayOnlyFocus;
  // Comp replay slices span the whole task area, not just the viewport:
  // the race opens at the SSS/start area, which a shared link's framing
  // often excludes — an empty slice there leaves map and cine idle.
  const tb = (!filtering && G.replayCompWindow && typeof G.activeTaskBounds === 'function') ? G.activeTaskBounds() : null;
  const b = filtering
    ? { getSouth: () => -90, getNorth: () => 90, getWest: () => -180, getEast: () => 180 }
    : (tb && [tb.south, tb.west, tb.north, tb.east].every(Number.isFinite)
      ? { getSouth: () => tb.south, getNorth: () => tb.north, getWest: () => tb.west, getEast: () => tb.east }
      : G.map.getBounds());
  const params = new URLSearchParams({
    ts: String(ts),
    // 3 decimals: at high zoom a 1-decimal bbox collapses (west === east) and
    // the slice comes back empty (BUGS.md B1). The server floor/ceil-expands
    // outward to 0.1°, so precise bounds are always safe to send.
    south: b.getSouth().toFixed(3), north: b.getNorth().toFixed(3),
    west: b.getWest().toFixed(3), east: b.getEast().toFixed(3)
  });
  if (filtering) params.set('id', G.replayFollowAddress);
  return params;
}

// Warm-ahead slices: at Nx a minute of content lasts 60/N s, so a fetch started
// only when the playhead arrives has no margin. Prefetch the next minutes with
// the same query shape as the real request (so the server cache key matches),
// scaled by speed and deduped per minute.
const replayPrefetchDone = new Set();
let replayPrefetchAtMs = 0;
const REPLAY_PREFETCH_MAX_MINUTES = 4;
function prefetchReplaySlices(wallNow) {
  if (!G.replayActive || G.replaySource === 'igc' || !G.replayTsMs) return;
  if (wallNow - replayPrefetchAtMs < 1000) return;
  replayPrefetchAtMs = wallNow;
  const speed = Math.abs(Number(typeof G.replaySpeed === 'function' ? G.replaySpeed() : G.replaySpeed)) || 1;
  const ahead = Math.max(1, Math.min(REPLAY_PREFETCH_MAX_MINUTES, Math.ceil(speed / 12)));
  const curMinute = Math.floor(G.replayTsMs / 60000);
  for (const m of replayPrefetchDone) if (m < curMinute) replayPrefetchDone.delete(m);
  for (let k = 1; k <= ahead; k++) {
    const minute = curMinute + k;
    if (replayPrefetchDone.has(minute)) continue;
    replayPrefetchDone.add(minute);
    const params = replaySliceParams(minute * 60 + 30);
    params.set('replay_bin', '1');
    G.proxyFetch(`ogn-proxy.php?${params}`, { timeoutMs: G.PROXY_TIMEOUT_MS.default })
      .then(r => (r && r.ok) ? replayBodyWithTimeout(r.arrayBuffer(), G.PROXY_TIMEOUT_MS.default) : null)
      .then(buf => {
        if (!buf || !G.replayActive) return;
        // The warm-ahead minute is in hand: let the playback frontier cross into
        // it instead of holding at the boundary. Bounded to the minutes just
        // ahead of the playhead; Math.max never regresses the frontier.
        const nowMinute = Math.floor(G.replayTsMs / 60000);
        if (minute >= nowMinute && minute <= nowMinute + REPLAY_PREFETCH_MAX_MINUTES) {
          replayBufferedUntilMs = Math.max(replayBufferedUntilMs, (minute + 1) * 60000);
          replayBufferGaveUp = false;
        }
      })
      .catch(() => {});
  }
}

// Per-section cost of the replay tick (EMA, ms). The cinematic camera is
// applied from inside this callback, so its cadence IS the step rate: when the
// step is slow the camera stutters no matter how fast WebGL renders.
const replayStepStats = {};
// Shared sub-timer: the focus step is one big bucket in the diag, and on an
// iPhone it dominated the tick (45 ms). Fine-grained marks say which part.
function markStat(name, t0) {
  const t = performance.now();
  const s = replayStepStats[name] || (replayStepStats[name] = { ema: t - t0 });
  s.ema += (t - t0 - s.ema) * 0.1;
  return t;
}
export function replayStepTiming() {
  const out = {};
  for (const [k, v] of Object.entries(replayStepStats)) out[k] = Math.round(v.ema * 10) / 10;
  return out;
}

// Playback-frontier state (diagnostics only): why the playhead is or is not
// advancing - slice buffer vs terrain corridor.
export function replayBufferState() {
  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  return {
    ts: Math.round(G.replayTsMs || 0),
    speed: Number(G.replaySpeed?.() ?? 1),
    bufferHoldMs: replayBufferHoldSinceMs ? Math.round(now - replayBufferHoldSinceMs) : 0,
    bufferGaveUp: replayBufferGaveUp ? 1 : 0,
    bufferFrontier: Number.isFinite(replayBufferedUntilMs) ? Math.round(replayBufferedUntilMs) : null,
    terrainHoldMs: terrainHoldSinceMs ? Math.round(now - terrainHoldSinceMs) : 0,
    terrainGaveUp: terrainGaveUp ? 1 : 0,
    terrainFrontier: Number.isFinite(terrainBufferedUntilMs) ? Math.round(terrainBufferedUntilMs) : null,
    resets: { ...replayBufferResetCounts },
    lastSliceMinute: G.lastReplaySliceMinute,
    sliceSeq: G.replaySliceSeq,
  };
}

export function startReplayPlayback() {
  if (G.replayRafId !== null) return;
  if (!G.replayTsMs) G.replayTsMs = replayTsFromSlider();
  G.replayLastTickMs = performance.now();
  G.$('replayPlay').textContent = '⏸';
  G.$('replayPlay').setAttribute('aria-label', 'Pause replay');
  const step = wallNow => {
    if (!G.replayActive || G.replayRafId === null) return;
    let markPrev = performance.now();
    const mark = name => {
      const t = performance.now();
      const s = replayStepStats[name] || (replayStepStats[name] = { ema: t - markPrev });
      s.ema += (t - markPrev - s.ema) * 0.1;
      markPrev = t;
    };
    // Clamp so a backgrounded tab does not jump forward by its whole hidden time.
    const elapsedMs = Math.min(250, Math.max(0, wallNow - G.replayLastTickMs));
    G.replayLastTickMs = wallNow;
    const prevTs = G.replayTsMs;
    // Cinematic slow-motion: the director caps the speed at 1x while the
    // framed subject climbs hard (eased, so the drop/return is never abrupt).
    // It only ever slows down - a 1x or slower setting is untouched.
    let playbackSpeed = G.replaySpeed();
    const slowmo = Math.max(0, Math.min(1, Number(G.cineSlowmoFactor?.()) || 0));
    if (slowmo > 0 && playbackSpeed > 1) playbackSpeed = playbackSpeed - (playbackSpeed - 1) * slowmo;
    let nextTs = prevTs + elapsedMs * playbackSpeed * G.replayDirection;
    const { start, end } = replayWindow();
    let wrapped = false;
    if (nextTs > end) { nextTs = start; wrapped = true; }
    else if (nextTs < start) { nextTs = end; wrapped = true; }
    if (wrapped) {
      replayBufferResetCounts.wrap++;
      // A wrap is a deliberate re-anchor, not a frontier stall: move the
      // playhead now. The old code only re-armed the hold (frontier = the new
      // ts), so at the window end every frame held with a fresh timer and the
      // playhead never moved again (diagnosed Dec 23 2026: hundreds of wraps
      // per second of log, effective speed 0x, "Buffering replay…" forever).
      G.replayTsMs = nextTs;
      replayBufferHoldSinceMs = 0;
      replayBufferGaveUp = false;
      terrainHoldSinceMs = 0;
      terrainGaveUp = false;
      terrainHasAdvanced = false;
    }
    // Buffer frontier: hold at the current position instead of advancing into
    // a minute whose slice has not landed (never rewind - the clamp happens
    // BEFORE the move). Bounded hold, then play anyway; once the cap was spent
    // for a stalled frontier, keep playing (and keep warming ahead) instead of
    // re-holding in 5 s chunks - a hung request used to freeze the replay that
    // way. The hold is re-armed when a slice lands, on seek, and on wrap.
    updateTerrainFrontier(wallNow);
    if (G.replaySource !== 'igc' && nextTs >= replayBufferedUntilMs) {
      if (replayBufferGaveUp) {
        showReplayBufferPill(false);
        advanceReplayTo(nextTs, wallNow);
        prefetchReplaySlices(wallNow);
      } else {
        if (!replayBufferHoldSinceMs) replayBufferHoldSinceMs = wallNow;
        if (wallNow - replayBufferHoldSinceMs < REPLAY_BUFFER_MAX_HOLD_MS) {
          showReplayBufferPill(true, 'Buffering replay…');
          maybeLoadReplaySlice(wallNow);
        } else {
          replayBufferGaveUp = true;
          showReplayBufferPill(false);
          advanceReplayTo(nextTs, wallNow);
        }
      }
    } else {
      replayBufferGaveUp = false;
      replayBufferHoldSinceMs = 0;
      showReplayBufferPill(false);
      advanceReplayTo(nextTs, wallNow);
      prefetchReplaySlices(wallNow);
    }
    updateReplaySliderFromTs();
    updateReplayTimeReadout(G.replayTsMs);
    saveIgcSession(false);
    mark('bar');
    maybeUpdateReplayTrackLine(wallNow);
    mark('track');
    updateReplayFocusMarker({ throttled: true });
    mark('focus');
    G.updateVarioAudio?.(wallNow);
    G.syncRecenterButton();
    // render() is a no-op during replay: the unselect-all control's
    // visibility (tracks / replay focus / roster replay) is kept exact here.
    G.syncUnselectAllButton?.();
    mark('misc');
    // Chase/FPV: near display rate; normal replay throttled. On >4GB /
    // high-refresh devices (G.windFlowHighSpec) both step faster.
    // The cinematic auto-subject tour (nothing followed) also drives a
    // continuously-moving camera — centerOnFollowed forces the chase path for
    // it — so it must run at the camera-mode cadence too: the plain-follow
    // 50 ms gate halved the apply rate to ~12/s on a ~23 fps display and
    // every pan read as visible steps (user-reported steppy replay, Dec 18).
    const cineDrive = !!G.cinematicMode && !G.activeFollowAddress();
    const chaseCam = G.replayChaseActive || G.replayFpvActive || cineDrive;
    const cameraInterval = chaseCam ? (G.windFlowHighSpec ? 8 : 16) : (G.windFlowHighSpec ? 16 : 50);
    if (wallNow - G.replayLastPanAtMs >= cameraInterval) {
      const panDur = (G.replayChaseActive || G.replayFpvActive) ? 0.4 : 0.35;
      G.centerOnFollowed(false, true, panDur, false);
      G.replayLastPanAtMs = wallNow;
    }
    mark('cam');
    // Instrument HUD (follow/CC/FPV) — syncWatchHud has an internal 250 ms gate
    // but that gate sits AFTER its DOM bookkeeping, so the call still costs a
    // style invalidation every tick on a phone. Gate it here too, on a plain
    // module variable (G.* assignments to names that are not in app.js's defs
    // list are silently dropped by the eval bridge, which is how the first
    // version of this throttle became a no-op).
    replaySyncWatchHud(wallNow);
    mark('hud');
    syncReplayTrackUi();
    mark('ui');
    maybeLoadReplaySlice(wallNow);
    mark('slice');
    G.replayRafId = requestAnimationFrame(step);
  };
  G.replayRafId = requestAnimationFrame(step);
}

function replayProgressColor() {
  return G.selectedTracks.get(G.canonicalAddress?.(G.replayFollowAddress) || G.replayFollowAddress)?.color || G.replayColorFor(G.replayFollowAddress) || G.THEME.accent;
}

export function replayTrackLayers(points, weight, opacity, dashed = false, colorOverride = null) {
  if (points.length < 2) return [];
  const smooth = G.roundedTrackPoints(points);
  const pane = G.trackPaneName();
  if (!G.varioTrackMode) {
    const color = colorOverride || replayProgressColor();
    return [L.polyline(smooth.map(p => [p[0], p[1]]), { pane, color, weight, opacity, dashArray: dashed ? '3 6' : null })];
  }
  return G.varioPolylineRuns(smooth, {
    pane, weight, opacity, dashArray: dashed ? '3 6' : null
  });
}

// Full-resolution fixes drive interpolation; drawing stays capped so vario
// mode does not create one polyline per fix for a 24h track.
export function thinReplayPoints(points, max = 1500) {
  if (points.length <= max) return points;
  const step = Math.ceil(points.length / max);
  const out = [];
  for (let i = 0; i < points.length; i += step) out.push(points[i]);
  const last = points[points.length - 1];
  if (out[out.length - 1][3] !== last[3]) out.push(last);
  return out;
}

/** Only fixes inside the active replay window are drawn behind the G.aircraft. */
export function replayWindowTrackPoints() {
  if (!G.replayActive || !G.replayTrackPoints.length) return [];
  const { start, end } = replayWindow();
  return G.replayTrackPoints.filter(p =>
    Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]) &&
    p[3] * 1000 >= start && p[3] * 1000 <= end);
}

let replayRenderCacheKey = '';
let replayRenderCachePts = [];

function replayTrackDataKey() {
  const pts = G.replayTrackPoints;
  const first = pts.length ? pts[0][3] : '';
  const last = pts.length ? pts[pts.length - 1][3] : '';
  return `${G.replaySource}|${G.replayFollowAddress||''}|${pts.length}|${first}|${last}|${G.replayTrackSegments.length}|${G.varioTrackMode ? 1 : 0}`;
}

function replayWindowKey() {
  const { start, end } = replayWindow();
  return `${Math.floor(start / 1000)}|${Math.floor(end / 1000)}`;
}

export function syncReplayRenderWindow(force = false) {
  const dataKey = replayTrackDataKey();
  const winKey = replayWindowKey();
  const key = `${dataKey}|${winKey}`;
  if (!force && key === replayRenderCacheKey && G.replayRenderSegments) return replayRenderCachePts;
  const pts = replayWindowTrackPoints();
  G.replayRenderSegments = computeReplayRenderSegments(pts);
  replayRenderCachePts = pts;
  replayRenderCacheKey = key;
  return pts;
}

export function replayTrackLineSignature() {
  // Geometry-only key: changes when rendered track data/window/visual mode changes.
  // Excludes replayTsMs/camera/focus-point movement so scrub/playback does not rebuild.
  syncReplayRenderWindow();
  const pts = replayRenderCachePts;
  const color = G.selectedTracks.get(G.canonicalAddress?.(G.replayFollowAddress) || G.replayFollowAddress)?.color || G.replayColorFor(G.replayFollowAddress) || G.THEME.accent;
  const first = pts.length ? pts[0][3] : '';
  const last = pts.length ? pts[pts.length - 1][3] : '';
  const winKey = replayWindowKey();
  return `${G.varioTrackMode ? 1 : 0}|${color}|${pts.length}|${G.replayTrackSegments.length}|${G.replayRenderSegments.length}|${first}|${last}|${winKey}`;
}

// Shared incremental replay-progress renderer state (all replay clients).
const replayProgressTracks = new Map(); // id -> state
function resetReplayProgressAppendState() {
  replayProgressTracks.clear();
}

function replayProgressCutoffCount(points, tsMs) {
  // Binary search: number of points with p[3]*1000 <= tsMs.
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const t = Number(points[mid]?.[3]);
    if (Number.isFinite(t) && t * 1000 <= tsMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function replayProgressBuildFlatLayer(points, style) {
  const smooth = G.roundedTrackPoints(points);
  return L.polyline(smooth.map(p => [p[0], p[1]]), style);
}

function replayProgressBuildVarioLayers(points, style) {
  const smooth = G.roundedTrackPoints(points);
  return G.varioPolylineRuns(smooth, style);
}

function replayProgressPointColor(prev, next, fallbackColor) {
  try {
    if (typeof G.varioSegmentColor === 'function') return G.varioSegmentColor(prev, next) || fallbackColor;
  } catch (_) {}
  return fallbackColor;
}

function replayProgressEnsureTrackState(id) {
  let st = replayProgressTracks.get(id);
  if (!st) {
    st = { id, layers: [], realCount: 0, hadFocus: false, ptsRef: null, mode: '', color: '', layerSig: '', varioRuns: [], tipLayer: null };
    replayProgressTracks.set(id, st);
  }
  return st;
}

function replayProgressRemoveVarioTip(st) {
  if (!st || !st.tipLayer) return;
  try { G.replayProgressGroup.removeLayer(st.tipLayer); } catch (_) {}
  st.tipLayer = null;
}

function replayProgressUpdateVarioTip(st, points, cutoff, tip, tipExtra, tipStyle, fallbackColor) {
  if (!tipExtra || !tip || cutoff <= 0) { replayProgressRemoveVarioTip(st); return; }
  const last = points[cutoff - 1];
  if (!last) { replayProgressRemoveVarioTip(st); return; }
  const segColor = replayProgressPointColor(last, tip, fallbackColor);
  const latlngs = [[last[0], last[1]], [tip[0], tip[1]]];
  if (!st.tipLayer) {
    st.tipLayer = L.polyline(latlngs, { ...tipStyle, color: segColor });
    st.tipLayer.addTo(G.replayProgressGroup);
  } else {
    st.tipLayer.setLatLngs(latlngs);
    try { st.tipLayer.setStyle({ ...tipStyle, color: segColor }); } catch (_) {}
  }
}

function replayProgressRemoveTrackState(id) {
  const st = replayProgressTracks.get(id);
  if (!st) return;
  replayProgressRemoveVarioTip(st);
  for (const l of st.layers || []) { try { G.replayProgressGroup.removeLayer(l); } catch (_) {} }
  replayProgressTracks.delete(id);
}

function replayProgressSetFlatLatLngs(layer, points) {
  const smooth = G.roundedTrackPoints(points);
  layer.setLatLngs(smooth.map(p => [p[0], p[1]]));
}

function replayProgressAppendFlat(state, allPts, prevRealCount, newRealCount, hadFocus, hasFocus, focusPt) {
  const layer = state.layers[0];
  if (!layer || typeof layer.getLatLngs !== 'function' || typeof layer.addLatLng !== 'function') return false;
  const existing = layer.getLatLngs();
  if (state.hadFocus && existing.length > 0) existing.pop();
  for (let j = Math.max(0, prevRealCount); j < newRealCount; j++) {
    const p = allPts[j];
    if (p) existing.push(L.latLng(p[0], p[1]));
  }
  if (hasFocus && focusPt) existing.push(L.latLng(focusPt[0], focusPt[1]));
  layer.setLatLngs(existing);
  return true;
}

function replayProgressBuildVarioState(points, style) {
  // Build colored runs and keep run metadata for incremental append.
  const smooth = G.roundedTrackPoints(points);
  const runs = [];
  const layers = [];
  const segments = (typeof G.splitTrackSegments === 'function') ? G.splitTrackSegments(smooth) : [smooth];
  for (const segment of segments) {
    let runColor = null;
    let runCoords = null;
    let runStart = null;
    let runEnd = null;
    for (let i = 1; i < segment.length; i++) {
      const a = segment[i - 1], b = segment[i];
      const color = replayProgressPointColor(a, b, style.color);
      if (runCoords && color === runColor) {
        runCoords.push([b[0], b[1]]);
        runEnd = b;
        continue;
      }
      if (runCoords) {
        const layer = L.polyline(runCoords, { ...style, color: runColor });
        runs.push({ color: runColor, coords: runCoords, lastPoint: runEnd, layer });
        layers.push(layer);
      }
      runColor = color;
      runCoords = [[a[0], a[1]], [b[0], b[1]]];
      runStart = a;
      runEnd = b;
    }
    if (runCoords) {
      const layer = L.polyline(runCoords, { ...style, color: runColor });
      runs.push({ color: runColor, coords: runCoords, lastPoint: runEnd, layer });
      layers.push(layer);
    }
  }
  return { runs, layers, smooth };
}

function replayProgressRenderTrack(spec, tsMs, focus, force) {
  const points = Array.isArray(spec.pointsRef) ? spec.pointsRef : (Array.isArray(spec.points) ? spec.points : []);
  const id = spec.id || '';
  if (points.length < 2) {
    replayProgressRemoveTrackState(id);
    return { id, points: null, pointsRef: points, realCount: 0, cutoff: 0, hasFocus: false, tip: null, color: spec.color };
  }
  const isFocus = !!spec.isFocus;
  const hasCutoffOverride = Number.isFinite(spec.cutoff);
  let cutoff = hasCutoffOverride ? Math.max(0, Math.min(points.length, spec.cutoff)) : replayProgressCutoffCount(points, tsMs);
  let hasFocus = !!spec.hasFocus;
  let tip = spec.tip !== undefined ? spec.tip : null;
  if (!hasCutoffOverride && spec.tip === undefined) {
    hasFocus = !!(isFocus && focus && !focus.noFix && cutoff > 0 && points.length &&
      tsMs >= points[0][3] * 1000 && tsMs <= points[points.length - 1][3] * 1000);
    if (hasFocus) {
      const last = points[cutoff - 1];
      if (!last || focus.lat !== last[0] || focus.lon !== last[1]) {
        tip = [focus.lat, focus.lon, focus.alt, Number.isFinite(focus.ts) ? focus.ts : tsMs / 1000];
      } else {
        tip = last;
      }
    } else {
      tip = cutoff > 0 ? points[cutoff - 1] : null;
    }
  } else if (spec.tip === undefined) {
    tip = cutoff > 0 ? points[cutoff - 1] : null;
  }
  // Normalize tip shape
  if (tip && !Array.isArray(tip)) tip = [tip.lat, tip.lon, tip.alt, tip.ts];
  const tipExtra = !!(tip && cutoff > 0 && points[cutoff - 1] && (tip[0] !== points[cutoff - 1][0] || tip[1] !== points[cutoff - 1][1]));

  const mode = G.varioTrackMode ? 'vario' : 'flat';
  const color = spec.color || replayProgressColor();
  const weight = spec.weight ?? 3;
  const opacity = spec.opacity ?? 0.9;
  const style = { pane: G.trackPaneName(), weight, opacity };
  const sourcePoints = points;
  const ptsKey = `${sourcePoints.length}:${sourcePoints[0]?.[3] ?? ''}:${sourcePoints[sourcePoints.length - 1]?.[3] ?? ''}`;
  const layerSig = `${mode}|${color}|${weight}|${opacity}|${ptsKey}|src`;
  const st = replayProgressEnsureTrackState(id);
  const ptsRefChanged = st.ptsRef !== points || st.ptsKey !== ptsKey;
  const needRebuild = force || ptsRefChanged || st.layerSig !== layerSig;
  const buildRevealed = () => {
    const out = [];
    for (let i = 0; i < cutoff; i++) { const p = points[i]; if (p) out.push([p[0], p[1], p[2], p[3]]); }
    if (tipExtra && tip) out.push([tip[0], tip[1], tip[2], tip[3]]);
    return out;
  };

  if (mode === 'flat') {
    replayProgressRemoveVarioTip(st);
    const flatStyle = { ...style, color, dashArray: spec.dashed ? '3 6' : null };
    if (needRebuild || st.layers.length !== 1) {
      for (const l of st.layers || []) { try { G.replayProgressGroup.removeLayer(l); } catch (_) {} }
      const revealed = buildRevealed();
      const layer = replayProgressBuildFlatLayer(revealed.length ? revealed : [sourcePoints[0]], flatStyle);
      layer.addTo(G.replayProgressGroup);
      st.layers = [layer];
      st.varioRuns = [];
      st.realCount = cutoff;
      st.hadFocus = tipExtra;
    } else {
      const canAppend = !force && !ptsRefChanged && cutoff >= st.realCount;
      if (canAppend) {
        const layer = st.layers[0];
        if (layer && typeof layer.getLatLngs === 'function' && typeof layer.addLatLng === 'function') {
          const existing = layer.getLatLngs();
          if (st.hadFocus && existing.length > 0) existing.pop();
          for (let j = Math.max(0, st.realCount); j < cutoff; j++) {
            const p = sourcePoints[j];
            if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) existing.push(L.latLng(p[0], p[1]));
          }
          if (tipExtra && tip) existing.push(L.latLng(tip[0], tip[1]));
          layer.setLatLngs(existing);
        } else {
          replayProgressSetFlatLatLngs(st.layers[0], buildRevealed());
        }
      } else {
        replayProgressSetFlatLatLngs(st.layers[0], buildRevealed());
      }
      try { st.layers[0].setStyle(flatStyle); } catch (_) {}
      st.realCount = cutoff;
      st.hadFocus = tipExtra;
    }
  } else {
    // Vario: incremental forward append by color runs; rebuild on seek/reset/
    // mode change. The focus tip is a separate 2-point layer so a moving head
    // never forces the whole prefix to rebuild.
    const varioStyle = { ...style, dashArray: spec.dashed ? '3 6' : null, color };
    const canAppend = !needRebuild && cutoff >= st.realCount && st.layers.length > 0 && Array.isArray(st.varioRuns);
    if (!canAppend) {
      for (const l of st.layers || []) { try { G.replayProgressGroup.removeLayer(l); } catch (_) {} }
      replayProgressRemoveVarioTip(st);
      const realRevealed = [];
      for (let i = 0; i < cutoff; i++) {
        const p = points[i];
        if (p) realRevealed.push([p[0], p[1], p[2], p[3]]);
      }
      // Only revealed points may build the vario prefix. With 0/1 revealed
      // points there is no polyline yet; a focus tip (when present) is drawn
      // separately by replayProgressUpdateVarioTip below.
      const built = realRevealed.length >= 2
        ? replayProgressBuildVarioState(realRevealed, varioStyle)
        : { runs: [], layers: [] };
      st.layers = built.layers;
      st.varioRuns = built.runs;
      for (const l of st.layers) l.addTo(G.replayProgressGroup);
      st.realCount = cutoff;
      st.hadFocus = tipExtra;
    } else {
      let prev = st.realCount > 0 ? points[st.realCount - 1] : null;
      for (let j = st.realCount; j < cutoff; j++) {
        const next = points[j];
        if (!prev || !next) { prev = next; continue; }
        const dt = Number(next[3]) - Number(prev[3]);
        if (Number.isFinite(dt) && dt > 600) {
          st.varioRuns.push({ gap: true });
          prev = next;
          continue;
        }
        const segColor = replayProgressPointColor(prev, next, color);
        const lastRun = st.varioRuns.length ? st.varioRuns[st.varioRuns.length - 1] : null;
        if (lastRun && !lastRun.gap && lastRun.color === segColor && lastRun.layer) {
          lastRun.coords.push([next[0], next[1]]);
          lastRun.lastPoint = next;
          try { lastRun.layer.addLatLng([next[0], next[1]]); } catch (_) { lastRun.layer.setLatLngs(lastRun.coords); }
        } else {
          const coords = [[prev[0], prev[1]], [next[0], next[1]]];
          const layer = L.polyline(coords, { ...varioStyle, color: segColor });
          layer.addTo(G.replayProgressGroup);
          st.varioRuns.push({ color: segColor, coords, lastPoint: next, layer });
          st.layers.push(layer);
        }
        prev = next;
      }
      st.realCount = cutoff;
      st.hadFocus = tipExtra;
    }
    replayProgressUpdateVarioTip(st, points, cutoff, tip, tipExtra, varioStyle, color);
  }

  st.ptsRef = points;
  st.ptsKey = ptsKey;
  st.layerSig = layerSig;
  st.mode = mode;
  st.color = color;

  return {
    id,
    pointsRef: points,
    points: null,
    realCount: cutoff,
    cutoff,
    hasFocus: !!(hasFocus || tipExtra),
    tip: tip ? [tip[0], tip[1], tip[2], tip[3]] : (cutoff > 0 ? [points[cutoff - 1][0], points[cutoff - 1][1], points[cutoff - 1][2], points[cutoff - 1][3]] : null),
    color,
    opacity: spec.opacity ?? 1,
    widthPx: spec.widthPx ?? (isFocus ? G.S3D_PROGRESS_PX : 2)
  };
}

function renderIncrementalReplayProgress(specs, tsMs, focus, opts = {}) {
  const force = !!opts.force;
  const wanted = new Set((specs || []).map(s => s.id).filter(Boolean));
  for (const id of [...replayProgressTracks.keys()]) {
    if (!wanted.has(id)) replayProgressRemoveTrackState(id);
  }
  const perSegment = [];
  let focusTip = null;
  for (const spec of (specs || [])) {
    const out = replayProgressRenderTrack(spec, tsMs, focus, force);
    const hasData = (out.cutoff >= 2) || (Array.isArray(out.points) && out.points.length >= 2) || (out.cutoff >= 1 && out.tip);
    if (hasData) {
      perSegment.push({
        id: out.id,
        points: out.points || null,           // only for precomputed revealed mode (IGC)
        pointsRef: out.pointsRef || null,     // original points, no copy
        cutoff: out.cutoff || 0,
        tip: out.tip || null,
        hasFocus: !!out.hasFocus,
        stripOwned: !!spec.stripOwned,
        color: spec.color || out.color,
        opacity: spec.opacity ?? (spec.isFocus ? 1 : 0.6),
        widthPx: spec.widthPx ?? (spec.isFocus ? G.S3D_PROGRESS_PX : 2),
      });
      if (spec.isFocus && out.tip) focusTip = { pt: out.tip, color: spec.color || out.color };
    }
  }
  if (focusTip) {
    replayHeadAnchor = { lat: focusTip.pt[0], lon: focusTip.pt[1], alt: focusTip.pt[2], color: focusTip.color || replayProgressColor() };
  } else {
    let last = null;
    for (let i = perSegment.length - 1; i >= 0 && !last; i--) {
      const s = perSegment[i];
      const tip = s.tip || (Array.isArray(s.points) && s.points.length ? s.points[s.points.length - 1] : null);
      if (tip) last = { pt: tip, color: s.color };
    }
    replayHeadAnchor = last ? { lat: last.pt[0], lon: last.pt[1], alt: last.pt[2], color: last.color || replayProgressColor() } : null;
  }
  return perSegment;
}

function resetReplayRenderCache() {
  replayRenderCacheKey = '';
  replayRenderCachePts = [];
}

// Per-frame head glide: the progress line body updates at ~10 Hz (it is the
// expensive part) while the marker glides every tick, so at high replay speed
// the line tip advanced in visible steps. A cheap 2-point segment bridges the
// gap each frame; the body keeps its own cadence.
let replayHeadAnchor = null; // { lat, lon, alt, color } - last drawn progress tip
let replayHeadLayer = null;
let replayHeadGlideSig = '';
function resetReplayHeadGlide() {
  replayHeadAnchor = null;
  replayHeadGlideSig = '';
  if (replayHeadLayer) replayHeadLayer.setLatLngs([]);
}
function glideReplayProgressHead() {
  if (!replayHeadLayer) {
    replayHeadLayer = L.polyline([], { pane: G.trackPaneName(), color: G.THEME.accent, weight: 3, opacity: 0.9 });
  }
  const anchor = replayHeadAnchor;
  const focus = (G.replayActive && G.replayTsMs) ? interpolateReplayFocusPosition(G.replayTsMs) : null;
  const empty = () => { if (replayHeadGlideSig !== 'empty') { replayHeadGlideSig = 'empty'; if (replayHeadLayer.getLatLngs().length) replayHeadLayer.setLatLngs([]); } };
  if (!anchor || !focus || focus.noFix) { empty(); return; }
  if (Math.abs(anchor.lat - focus.lat) < 1e-7 && Math.abs(anchor.lon - focus.lon) < 1e-7) { empty(); return; }
  const color = anchor.color || G.THEME.accent;
  const key = `${anchor.lat},${anchor.lon},${focus.lat},${focus.lon},${color}`;
  if (replayHeadGlideSig === key) return;
  replayHeadGlideSig = key;
  if (replayHeadLayer.options.color !== color) replayHeadLayer.setStyle({ color });
  replayHeadLayer.setLatLngs([[anchor.lat, anchor.lon], [focus.lat, focus.lon]]);
  if (!G.replayTrackGroup.hasLayer(replayHeadLayer)) G.replayTrackGroup.addLayer(replayHeadLayer);
}

export function clearReplayTrackLayers() {
  G.replayTrackBaseGroup.clearLayers();
  G.replayProgressGroup.clearLayers();
  G.replayTrackLineSig = '';
  G.replayProgressCutoff = -1;
  G.replayProgressKey = '';
  resetReplayProgressAppendState();
  resetReplayRenderCache();
  resetReplayHeadGlide();
  G.sync3DReplayTrack();
  G.sync3DReplayProgress([]);
  G.syncVarioLegend();
}

export function rebuildReplayTrackBase() {
  syncReplayRenderWindow();
  G.replayTrackBaseGroup.clearLayers();
  G.replayProgressGroup.clearLayers();
  G.replayProgressCutoff = -1;
  G.replayProgressKey = '';
  resetReplayProgressAppendState();
  resetReplayHeadGlide();
  G.replayTrackLineSig = replayTrackLineSignature();
  if (G.replaySource === 'igc') {
    // In IGC mode, progress lines are drawn in updateReplayProgressLine.
    G.sync3DReplayTrack();
    G.syncVarioLegend();
    return;
  }
  if (!G.replayFollowAddress || !G.replayTrackPoints.length) {
    G.syncVarioLegend();
    return;
  }
  // Keep future track ahead of the replay G.aircraft hidden; only progress is drawn.
  G.sync3DReplayTrack();
  G.syncVarioLegend();
}

export function replayProgressPoints(valid, focus, cutoff = null) {
  const endIdx = Number.isFinite(cutoff) ? Math.max(0, Math.min(valid.length, cutoff)) : null;
  const pts = [];
  if (endIdx != null) {
    for (let i = 0; i < endIdx; i++) {
      const p = valid[i];
      pts.push([p[0], p[1], p[2], p[3]]);
    }
  } else {
    for (const p of valid) {
      if (Number.isFinite(p[3]) && p[3] * 1000 <= G.replayTsMs) pts.push([p[0], p[1], p[2], p[3]]);
    }
  }
  if (focus && !focus.noFix && pts.length) {
    const segStart = valid[0][3] * 1000, segEnd = valid[valid.length - 1][3] * 1000;
    if (G.replayTsMs >= segStart && G.replayTsMs <= segEnd) {
      pts.push([focus.lat, focus.lon, focus.alt, focus.ts]);
    }
  }
  return pts;
}

export function igcTrackProgressPoints(track, tsMs) {
  const bounds = igcTimeBounds();
  const alignOffset = (G.igcAlignMode === 'start' && bounds) ? (bounds.startMs - track.startMs) : 0;
  const localTs = (tsMs - alignOffset) / 1000;
  const pts = (track.points || []).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]) && p[3] <= localTs);
  const out = pts.map(p => [p[0], p[1], p[2], p[3]]);
  const focus = (G.replayFollowAddress === track.id) ? interpolateReplayFocusPosition(tsMs)
    : igcEffectivePoint(track, tsMs, G.igcAlignMode === 'start' ? { igcBoundsStartMs: bounds?.startMs } : undefined);
  if (focus && !focus.noFix && out.length) {
    const last = out[out.length - 1];
    if (focus.lat !== last[0] || focus.lon !== last[1]) out.push([focus.lat, focus.lon, focus.alt, localTs]);
  }
  return out;
}

export function updateReplayProgressLine(wallNow, force = false) {
  if (G.replaySource === 'igc') {
    if (!G.replayTsMs) {
      G.replayProgressGroup.clearLayers();
      replayProgressTracks.clear();
      G.sync3DReplayProgress([]);
      G.replayProgressKey = '';
      resetReplayHeadGlide();
      return;
    }
    if (!force && wallNow - G.replayTrackLineAtMs < 100) return;
    G.replayTrackLineAtMs = wallNow;
    // Only the progress line is drawn (user request): the faint full-length
    // base line under it was clutter. The signature stays because it keys the
    // progress cache - track changes (visibility, colour, focus) must still
    // refresh the progress line.
    const baseSig = [...G.igcTracks.values()].map(t => `${t.id}:${t.visible?1:0}:${t.color}:${t.points.length}:${G.replayFollowAddress===t.id?1:0}`).join('|');
    const focus = interpolateReplayFocusPosition(G.replayTsMs);
    const focusKey = focus ? `${focus.lat.toFixed(5)},${focus.lon.toFixed(5)},${Math.round(G.replayTsMs/1000)}` : String(Math.round(G.replayTsMs/1000));
    const progressKey = `${baseSig}|${focusKey}|${G.igcAlignMode}|${G.varioTrackMode ? 1 : 0}`;
    if (!force && progressKey === G.replayProgressKey) return;
    G.replayProgressKey = progressKey;
    const bounds = igcTimeBounds();
    const specs = [];
    for (const t of G.igcTracks.values()) {
      if (!t.visible) continue;
      const isFocus = t.id === G.replayFollowAddress;
      const points = Array.isArray(t.points) ? t.points : [];
      const alignOffset = (G.igcAlignMode === 'start' && bounds) ? (bounds.startMs - t.startMs) : 0;
      const localTs = (G.replayTsMs - alignOffset) / 1000;
      let lo = 0, hi = points.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const ts = Number(points[mid]?.[3]);
        if (Number.isFinite(ts) && ts <= localTs) lo = mid + 1;
        else hi = mid;
      }
      const cutoff = lo;
      let tip = null;
      let hasFocusTip = false;
      const focusPt = isFocus ? interpolateReplayFocusPosition(G.replayTsMs)
        : igcEffectivePoint(t, G.replayTsMs, G.igcAlignMode === 'start' ? { igcBoundsStartMs: bounds?.startMs } : undefined);
      if (focusPt && !focusPt.noFix && cutoff > 0) {
        const last = points[cutoff - 1];
        if (!last || focusPt.lat !== last[0] || focusPt.lon !== last[1]) {
          tip = [focusPt.lat, focusPt.lon, focusPt.alt, localTs];
          hasFocusTip = true;
        } else {
          tip = last;
        }
      } else {
        tip = cutoff > 0 ? points[cutoff - 1] : null;
      }
      if (cutoff >= 2 || (cutoff >= 1 && tip)) {
        specs.push({
          id: t.id,
          pointsRef: points,
          cutoff,
          tip,
          hasFocus: hasFocusTip,
          color: t.color,
          isFocus,
          opacity: isFocus ? 1 : 0.6,
          widthPx: isFocus ? G.S3D_PROGRESS_PX : 2,
          weight: isFocus ? 3 : 2,
        });
      }
    }
    const perSegment = renderIncrementalReplayProgress(specs, G.replayTsMs, focus, { force });
    G.sync3DReplayProgress(perSegment);
    G.syncVarioLegend();
    return;
  }

  // Server replay multi-track progress (comp replay / multiple selected tracks).
  // Hides reliance on static selected-track layers; renders revealed portions only.
  if (G.replaySource !== 'igc' && G.replayActive && (G.replayCompWindow || (!G.replayFollowAddress && G.selectedTracks?.size > 0))) {
    if (!G.replayTsMs) {
      G.replayProgressGroup.clearLayers();
      replayProgressTracks.clear();
      G.sync3DReplayProgress([]);
      G.replayProgressKey = '';
      resetReplayHeadGlide();
      return;
    }
    if (!force && wallNow - G.replayTrackLineAtMs < 100) return;
    G.replayTrackLineAtMs = wallNow;
    const focus = interpolateReplayFocusPosition(G.replayTsMs);
    let selected = (typeof G.selectedTracks?.entries === 'function') ? [...G.selectedTracks.entries()] : [];
    // Comp replay is roster-only: pre-existing live selections of pilots outside
    // the task must not draw progress tracks during the roster replay.
    if (G.replayCompWindow) {
      const roster = G.compReplayRosterIds?.();
      if (roster && roster.size) selected = selected.filter(([addr]) => roster.has(addr));
    }
    const baseSig = selected.map(([addr, e]) => `${addr}:${e?.points?.length||0}:${e?.color||''}:${G.replayFollowAddress===addr?1:0}`).join('|');
    // Build explicit revealed specs (cutoff/tip/hasFocus) per track once, then
    // dedupe by the rendered state (cutoff + focus tip), never the raw clock:
    // keying on replayTsMs defeated the cache on every tick during playback.
    const specs = [];
    const stateParts = [];
    for (const [addr, entry] of selected) {
      if (!addr || !entry || !Array.isArray(entry.points) || entry.points.length < 2) continue;
      const points = entry.points;
      const isFocus = G.replayFollowAddress === addr;
      const color = entry.color || G.replayColorFor(addr) || G.THEME.accent;
      const cutoff = replayProgressCutoffCount(points, G.replayTsMs);
      let tip = null;
      let hasFocusTip = false;
      if (isFocus && focus && !focus.noFix && cutoff > 0) {
        const last = points[cutoff - 1];
        if (!last || focus.lat !== last[0] || focus.lon !== last[1]) {
          tip = [focus.lat, focus.lon, focus.alt, Number.isFinite(focus.ts) ? focus.ts : G.replayTsMs / 1000];
          hasFocusTip = true;
        } else {
          tip = last;
        }
      } else {
        tip = cutoff > 0 ? points[cutoff - 1] : null;
      }
      const tipSig = hasFocusTip && tip ? `${tip[0].toFixed(5)},${tip[1].toFixed(5)}` : '';
      stateParts.push(`${addr}:${cutoff}:${color}:${isFocus ? 1 : 0}:${tipSig}`);
      specs.push({
        id: addr,
        points,
        cutoff,
        tip,
        hasFocus: hasFocusTip,
        color,
        isFocus,
        opacity: isFocus ? 1 : 0.6,
        weight: isFocus ? 3 : 2,
        widthPx: isFocus ? G.S3D_PROGRESS_PX : 2,
      });
    }
    const progressKey = `srvsel|${baseSig}|${stateParts.join(';')}|${G.varioTrackMode?1:0}`;
    if (!force && progressKey === G.replayProgressKey) return;
    G.replayProgressKey = progressKey;

    const perSegment = renderIncrementalReplayProgress(specs, G.replayTsMs, focus, { force });
    G.sync3DReplayProgress(perSegment);
    G.syncVarioLegend();
    return;
  }

  if (!G.replayFollowAddress || !G.replayTsMs) {
    if (G.replayProgressCutoff !== -1) {
      G.replayProgressGroup.clearLayers();
      G.replayProgressCutoff = -1;
      G.replayProgressKey = '';
    }
    replayProgressTracks.clear();
    resetReplayHeadGlide();
    G.sync3DReplayProgress([]);
    return;
  }
  // The rAF loop calls this often; geometry is cached and the head is capped at ~10 Hz.
  if (!force && wallNow - G.replayTrackLineAtMs < 100) return;
  G.replayTrackLineAtMs = wallNow;
  const segments = G.replayRenderSegments;
  const focus = interpolateReplayFocusPosition(G.replayTsMs);
  let cutoffTotal = 0;
  const specs = [];
  for (let i = 0; i < segments.length; i++) {
    const valid = segments[i].points || [];
    cutoffTotal += replayProgressCutoffCount(valid, G.replayTsMs);
    specs.push({
      id: `focus-seg:${i}`,
      points: valid,
      color: replayProgressColor(),
      isFocus: true, // renderer gates by in-range/focus validity
      opacity: 0.9,
      weight: 3,
      widthPx: G.S3D_PROGRESS_PX,
      stripOwned: true,
    });
  }
  const focusKey = focus ? `${focus.lat.toFixed(5)},${focus.lon.toFixed(5)}` : '';
  const key = `${G.replayTrackLineSig}|${cutoffTotal}|${focusKey}|${G.varioTrackMode ? 1 : 0}`;
  if (!force && key === G.replayProgressKey) return;
  G.replayProgressKey = key;
  G.replayProgressCutoff = cutoffTotal;
  const rendered = renderIncrementalReplayProgress(specs, G.replayTsMs, focus, { force });
  G.sync3DReplayProgress(rendered);
  G.syncVarioLegend();
}

/** Full rebuild for non-animated callers. The rAF loop uses updateReplayTrackLine(false). */
export function updateReplayTrackLine(force = true) {
  const sig = replayTrackLineSignature();
  if (sig !== G.replayTrackLineSig) rebuildReplayTrackBase();
  updateReplayProgressLine(performance.now(), force);
}

export function maybeUpdateReplayTrackLine(wallNow) {
  // The head glide is per frame (a 2-point segment), independent of the body
  // cadence below - that is what keeps the line tip on the marker.
  glideReplayProgressHead();
  // Same bridge for the 3D progress ribbon: move its clipped tip per frame
  // while the strip body only rebuilds at the throttled cadence.
  G.s3dUpdateReplayStripTip?.(G.replayTsMs);
  // The signature filters the whole focus track and rebuilds the render
  // segments: O(track) work that only changes on data/window/zoom edits, not
  // per frame. Recompute at ~10 Hz; the progress line still updates below.
  if (wallNow - (maybeUpdateReplayTrackLine.lastSigMs || 0) >= 100) {
    maybeUpdateReplayTrackLine.lastSigMs = wallNow;
    const sig = replayTrackLineSignature();
    if (sig !== G.replayTrackLineSig) {
      rebuildReplayTrackBase();
      updateReplayProgressLine(wallNow, true);
      G.refreshReplaySelectedTrackLayers?.();
      return;
    }
  }
  updateReplayProgressLine(wallNow);
  G.refreshReplaySelectedTrackLayers?.();
}

// N3: replay fetch failures used to be swallowed with an empty catch, making
// "the request failed" look exactly like "no aircraft in the sky". Log them,
// and tell the user (throttled — scrubbing can retry every few seconds).
let replayFetchWarnAt = 0;
// Slice-fetch retry state: a failed minute used to stay marked loaded, so the
// replay showed frozen markers until the playhead left it (up to a minute at
// 1x). Retry the same minute behind an exponential backoff instead.
let replaySliceRetryAtMs = 0;
let replaySliceBackoffMs = 0;
function resetReplaySliceRetry() { replaySliceBackoffMs = 0; replaySliceRetryAtMs = 0; }
let replayFetchIssueEl = null;
let replayFetchIssueTimer = 0;
function showReplayFetchIssue(busy) {
  if (!replayFetchIssueEl) {
    const el = document.createElement('div');
    el.id = 'replayFetchIssue';
    Object.assign(el.style, {
      position: 'fixed', bottom: '76px', left: '50%', transform: 'translateX(-50%)',
      zIndex: '1200', padding: '6px 10px', borderRadius: '8px',
      background: busy ? 'rgba(140,40,30,.94)' : 'rgba(90,90,90,.94)',
      color: '#fff', fontSize: '12px', pointerEvents: 'none', boxShadow: '0 2px 10px rgba(0,0,0,.4)',
    });
    (document.body || document.documentElement).appendChild(el);
    replayFetchIssueEl = el;
  }
  replayFetchIssueEl.style.background = busy ? 'rgba(140,40,30,.94)' : 'rgba(90,90,90,.94)';
  replayFetchIssueEl.textContent = busy ? 'Server busy — retrying replay data…' : 'Replay data failed — retrying…';
  replayFetchIssueEl.hidden = false;
  clearTimeout(replayFetchIssueTimer);
  replayFetchIssueTimer = setTimeout(() => { replayFetchIssueEl.hidden = true; }, 6000);
}
function clearReplayFetchIssue() {
  clearTimeout(replayFetchIssueTimer);
  if (replayFetchIssueEl) replayFetchIssueEl.hidden = true;
}
function warnReplayFetch(kind, err) {
  // Supersede aborts (scrub/focus races replacing the in-flight request) are
  // not failures: proxyFetch turns timeouts into a plain Error, so any
  // AbortError reaching here is a supersede — skip the log/toast for those.
  if (err?.name === 'AbortError') return;
  console.warn(`replay ${kind} failed`, err);
  const message = String(err?.message || err || '');
  const busy = /timed out|timeout|503|502|504|service unavailable|bad gateway|gateway timeout|http 5\d\d/i.test(message);
  const now = Date.now();
  if (now - replayFetchWarnAt > 30000) {
    replayFetchWarnAt = now;
    showReplayFetchIssue(busy);
    try { G.showToast?.(busy ? 'Server busy — replay data will retry.' : 'Replay data failed to load — retrying on the next update', 2600); } catch {}
  }
}

export async function loadReplayTrack() {
  G.replayTrackPoints = [];
  G.replayTrackSegments = [];
  G.replayRenderSegments = [];
  clearReplayTrackLayers();
  syncReplayTrackUi();
  if (!G.replayFollowAddress) return;
  const addrAtRequest = G.replayFollowAddress;

  if (G.replaySource === 'igc') {
    const track = G.igcTracks.get(G.replayFollowAddress);
    if (!track) return;
    G.replayTrackSegments = track.segments || computeReplayTrackSegments(track.points, true);
    // Display-only spike fold: the imported file is untouched, only the
    // replay drawing drops impossible alternations.
    G.replayTrackPoints = filterTrackSpikes(track.points.slice());
    G.replayRenderSegments = computeReplayRenderSegments(G.replayTrackPoints);
    updateReplayTrackLine();
    syncReplayTrackUi();
    return;
  }

  // Always load the full 24h so every distinct track is available, regardless
  // of the replay window selected with the range button.
  const since = Math.floor(G.serverNow() / 1000) - 86400;
  if (G.replayTrackAbort) G.replayTrackAbort.abort();
  G.replayTrackAbort = new AbortController();
  const signal = G.replayTrackAbort.signal;
  const seq = ++G.replayTrackSeq;
  try {
    let fixes = [];
    if (G.isBircomAddress(G.replayFollowAddress)) {
      const pts = await G.fetchBircomTrackPoints(G.replayFollowAddress, { sinceSec: since, full: true });
      if (signal.aborted || seq !== G.replayTrackSeq || !G.replayActive || G.replayFollowAddress !== addrAtRequest) return;
      fixes = pts
        .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]))
        .slice()
        .sort((a, b) => a[3] - b[3]);
    } else {
      const params = new URLSearchParams({ track: '1', id: G.replayFollowAddress, since: String(since), full: '1' });
      const res = await G.proxyFetch(`ogn-proxy.php?${params}`, { signal, timeoutMs: G.PROXY_TIMEOUT_MS.fullTrack });
      if (!res.ok || seq !== G.replayTrackSeq || !G.replayActive || G.replayFollowAddress !== addrAtRequest) return;
      const data = await res.json();
      if (seq !== G.replayTrackSeq || !G.replayActive || G.replayFollowAddress !== addrAtRequest) return;
      fixes = (Array.isArray(data.points) ? data.points : [])
        .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[3]))
        .slice()
        .sort((a, b) => a[3] - b[3]);
    }
    clearReplayFetchIssue();
    // Display-only spike fold (scoring uses replayAllPoints, untouched):
    // interleaved foreign positions made the marker flip back and forth.
    fixes = filterTrackSpikes(fixes);
    G.replayTrackSegments = computeReplayTrackSegments(fixes, true);
    G.replayTrackPoints = G.replayTrackSegments.flatMap(s => s.points);
    G.replayRenderSegments = computeReplayRenderSegments(G.replayTrackPoints);
    updateReplayTrackLine();
    syncReplayTrackUi();
    if (seq === G.replayTrackSeq) G.replayTrackAbort = null;
  } catch (e) {
    // Superseded by a newer focus/track request (or replay exit): not a
    // failure, even when proxyFetch surfaced the abort as a timeout Error.
    if (seq === G.replayTrackSeq && G.replayActive) warnReplayFetch('track load', e);
  }
}

// Display identity for one replayed aircraft. OGN addresses can carry a
// callsign prefix in front of the 24-bit device hex (pgp66e4f5 vs 66e4f5);
// canonicalAddress only knows the flr|fnt|ogn|ica relay prefixes, so the same
// device arrived twice in one slice (focused marker + field marker), visibly
// splitting while the aircraft turns. Group by the trailing hex instead: a
// match needs the 6 hex chars to start the string or follow a non-hex char,
// so a longer hex id is never truncated.
export function replayDeviceKey(id) {
  const raw = String(id || '').trim().toLowerCase();
  const m = raw.match(/(?:^|[^0-9a-f])([0-9a-f]{6})$/);
  if (m) return 'hex:' + m[1];
  return 'id:' + (G.canonicalAddress?.(raw) || raw);
}

export async function loadReplaySlice(forceProgress = true, opts = {}) {
  if (!G.replayActive) return;
  const ts = G.replayTsMs
    ? Math.floor(G.replayTsMs / 1000)
    : Math.floor(replayTsFromSlider() / 1000);
  if (!G.replayTsMs) G.replayTsMs = ts * 1000;
  G.lastReplaySliceMinute = Math.floor(ts / 60);
  updateReplayTimeReadout(ts * 1000);
  updateReplayProgressLine(performance.now(), forceProgress);
  const seq = ++G.replaySliceSeq;
  const hasFocus = !!G.replayFollowAddress;

  if (G.replaySource === 'igc') {
    const seen = new Set();
    G.replayPoints = [];
    const existingById = new Map();
    G.replayGroup.eachLayer(l => { if (l._replayId) existingById.set(l._replayId, l); });
    for (const t of G.igcTracks.values()) {
      if (!t.visible) continue;
      const pos = igcEffectivePoint(t, G.replayTsMs);
      if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) continue;
      const pt = {
        id: t.id, label: t.label, lat: pos.lat, lon: pos.lon,
        alt: Number.isFinite(pos.alt) ? pos.alt : null,
        ts: Math.floor(pos.ts || ts),
        speed: Number.isFinite(pos.speed) ? pos.speed : null,
        climb: Number.isFinite(pos.climb) ? pos.climb : null,
        course: Number.isFinite(pos.course) ? pos.course : null,
        aircraftType: t.aircraftType || 0,
        igc: true
      };
      G.replayPoints.push(pt);
      seen.add(pt.id);
      if (hasFocus && replayDeviceKey(pt.id) === replayDeviceKey(G.replayFollowAddress)) continue;
      const name = G.esc(pt.label);
      const color = t.color || G.THEME.accent;
      const tooltip = `${G.esc(pt.label)}${pt.alt != null ? ' · ' + G.fmtAlt(pt.alt) : ''}${Number.isFinite(pt.speed) ? ' · ' + G.fmtWindSpeed(pt.speed * 3.6) : ''}${Number.isFinite(pt.climb) ? ' · ' + G.fmtClimb(pt.climb) : ''}`;
      let marker = existingById.get(pt.id);
      if (marker) {
        marker.setLatLng([pt.lat, pt.lon]);
        if (marker._tooltipSig !== tooltip) { marker.setTooltipContent(tooltip); marker._tooltipSig = tooltip; }
      } else {
        marker = L.marker([pt.lat, pt.lon], {
          icon: L.divIcon({
            className: 'glider-icon replay-icon',
            html: `<div class="replay-dot" style="${G.markerColorStyle(color)}"></div><div class="glider-label" style="${G.markerColorStyle(color)}" title="${name}"><span class="label-name">${name}</span></div>${focusHudHtml('')}`,
            iconSize: [16, 16], iconAnchor: [8, 8]
          })
        }).bindTooltip(tooltip);
        marker._replayId = pt.id;
        marker._tooltipSig = tooltip;
        marker.on('click', () => focusReplayAircraft(pt.id));
        marker.addTo(G.replayGroup);
      }
      // The labels toggle keeps labels only for selected aircraft.
      marker.getElement?.()?.classList.toggle('selected', G.selectedTracks.has(G.canonicalAddress?.(pt.id) || pt.id));
    }
    G.replayGroup.eachLayer(l => { if (l._replayId && !seen.has(l._replayId)) G.replayGroup.removeLayer(l); });
    G.scheduleMarkerLabelUpdate();
    // The playback tick already updated the focus marker before calling this
    // (tickDriven); explicit seeks/scrubs and focus loads still need it here.
    if (!opts.tickDriven) updateReplayFocusMarker();
    G.sync3DReplayPoints();
    if (hasFocus && !G.replayChaseActive && !G.replayFpvActive) G.centerOnFollowed(false, true, 0.2, false);
    return;
  }

  const params = replaySliceParams(ts);
  params.set('replay', '1');
  if (G.replaySliceAbort) G.replaySliceAbort.abort();
  G.replaySliceAbort = new AbortController();
  const signal = G.replaySliceAbort.signal;
  G.lastReplaySliceFetchAtMs = performance.now();
  // Only the fetch/decode section is a data-load failure. Errors from marker
  // reconciliation or comp scoring below must not be reported as one.
  let data = null;
  try {
    // Binary slice first (same payload, far smaller); fall back to JSON when
    // the host predates ?replay_bin=1 or the payload is unreadable.
    const binParams = new URLSearchParams(params);
    binParams.delete('replay');
    binParams.set('replay_bin', '1');
    const res = await G.proxyFetch(`ogn-proxy.php?${binParams}`, { signal, timeoutMs: G.PROXY_TIMEOUT_MS.default });
    if (seq !== G.replaySliceSeq || !G.replayActive) return;
    // Server-busy failures must not be retried as a full JSON request: that
    // doubles load exactly when the server is shedding it. The fallback below
    // is for hosts without the binary endpoint or an undecodable payload.
    if (!res.ok && [429, 502, 503, 504].includes(res.status)) {
      const err = new Error(`Replay slice HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    if (res.ok) {
      // The body read is raced with the timeout: a stalled body used to leave
      // this await pending forever (no retry, frontier never advanced).
      const buf = await replayBodyWithTimeout(res.arrayBuffer(), G.PROXY_TIMEOUT_MS.default);
      try { data = decodeReplayTransport(buf); } catch (_) { data = null; }
    }
    if (seq !== G.replaySliceSeq || !G.replayActive) return;
    if (!data) {
      const jsonRes = await G.proxyFetch(`ogn-proxy.php?${params}`, { signal, timeoutMs: G.PROXY_TIMEOUT_MS.default });
      if (!jsonRes.ok || seq !== G.replaySliceSeq || !G.replayActive) return;
      data = await replayBodyWithTimeout(jsonRes.json(), G.PROXY_TIMEOUT_MS.default);
    }
    if (seq !== G.replaySliceSeq || !G.replayActive) return;
    clearReplayFetchIssue();
    resetReplaySliceRetry();
    // This minute's data landed: extend the playback frontier and re-arm a
    // hold that had given up waiting for it.
    replayBufferedUntilMs = Math.max(replayBufferedUntilMs, (Math.floor(ts / 60) + 1) * 60000);
    replayBufferGaveUp = false;
    replayBufferHoldSinceMs = 0;
    replayBufferResetCounts.slice++;
  } catch (e) {
    // A newer scrub/focus request (or replay exit) superseded this one; its
    // abort can surface as a timeout plain Error, which is not a failure.
    if (seq !== G.replaySliceSeq || !G.replayActive) return;
    warnReplayFetch('slice load', e);
    // Retry this minute after a backoff (3 s doubling to 30 s) instead of
    // waiting for the playhead to leave it: a busy server used to freeze the
    // replay for up to a minute. Explicit seeks bypass this gate.
    G.lastReplaySliceMinute = null;
    replaySliceBackoffMs = Math.min(30000, replaySliceBackoffMs ? replaySliceBackoffMs * 2 : 3000);
    replaySliceRetryAtMs = performance.now() + replaySliceBackoffMs;
    return;
  }
  // Reconcile instead of clearing: a slice reload (focus change, scrub)
  // must not make every aircraft blink out until the response lands.
  const existingById = new Map();
  G.replayGroup.eachLayer(l => { if (l._replayId) existingById.set(l._replayId, l); });
  const allPoints = data.aircraft || [];
  G.replayAllPoints = allPoints;
  // Roster-only competition replay: display/field/3D use the filtered set
  // (G.replayPoints); scoring keeps the full slice (G.replayAllPoints) so
  // pilots can still join the roster mid-replay by crossing the SSS.
  let points = allPoints;
  try {
    const roster = G.compReplayRosterIds?.();
    if (roster && roster.size) {
      points = allPoints.filter(p => roster.has(G.canonicalAddress?.(p.id) || String(p.id || '').toLowerCase()));
    }
  } catch (_) {}
  // One device can arrive under several relay ids (FNT07B5F5 + 07b5f5): the
  // map must show one marker per aircraft (live collapses the same way).
  // Prefer the id that is already canonical so focus/URL hex keys match.
  {
    const byDev = new Map();
    const pref = x => {
      const id = String(x?.id || '').toLowerCase();
      return G.canonicalAddress?.(id) === id ? 1 : 0;
    };
    for (const pt of points) {
      const devKey = replayDeviceKey(pt?.id);
      const prev = byDev.get(devKey);
      if (!prev || pref(pt) > pref(prev)
        || (pref(pt) === pref(prev) && (Number(pt.ts) || 0) >= (Number(prev.ts) || 0))) {
        byDev.set(devKey, pt);
      }
    }
    points = [...byDev.values()];
  }
  G.replayPoints = points;
  const seenIds = new Set();
  points.forEach(p => {
    // The slice can contain a future fix (query window is ts ±60 s). The
    // focused G.aircraft is drawn only by the interpolated focus marker.
    if (hasFocus && replayDeviceKey(p.id) === replayDeviceKey(G.replayFollowAddress)) return;
    seenIds.add(p.id);
    const name = G.esc(p.label);
    const dotColor = G.selectedTracks.get(G.findAircraftByAddress?.(p.id)?.address || G.canonicalAddress?.(p.id) || p.id)?.color || G.replayColorFor(p.id);
    const tooltip = `${G.esc(p.label)}${p.alt != null ? ' · ' + G.fmtAlt(p.alt) : ''}${p.ts ? ' · ' + new Date(p.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`;
    let marker = existingById.get(p.id);
    if (marker) {
      marker.setLatLng([p.lat, p.lon]);
      if (marker._tooltipHtml !== tooltip) { marker.setTooltipContent(tooltip); marker._tooltipHtml = tooltip; }
    } else {
      marker = L.marker([p.lat, p.lon], {
        icon: L.divIcon({
          className: 'glider-icon replay-icon',
          html: `<div class="replay-dot" style="${G.markerColorStyle(dotColor)}"></div><div class="glider-label" style="${G.markerColorStyle(dotColor)}" title="${name}"><span class="label-name">${name}</span></div>${focusHudHtml('')}`,
          iconSize: [16, 16], iconAnchor: [8, 8]
        })
      }).bindTooltip(tooltip);
      marker._tooltipHtml = tooltip;
      marker._replayId = p.id;
      // In replay a tap toggles manual selection (halo + track). Focus is
      // controlled separately by the replay bar's Only/All scope button.
      // Comp replay: never toggle a track off (static top-3 / roster) — focus only.
      marker.on('click', () => {
        if (G.replayCompWindow) {
          G.handleReplayMarkerTap?.(p.id);
        } else {
          G.toggleSelection(p.id, false);
        }
        marker.getElement?.()?.classList.toggle('selected', G.selectedTracks.has(G.findAircraftByAddress?.(p.id)?.address || G.canonicalAddress?.(p.id) || p.id));
        G.sync3DReplayPoints();
      });
      marker.addTo(G.replayGroup);
    }
    // The labels toggle keeps labels only for selected aircraft.
    marker.getElement?.()?.classList.toggle('selected', G.selectedTracks.has(G.findAircraftByAddress?.(p.id)?.address || G.canonicalAddress?.(p.id) || p.id));
  });
  G.replayGroup.eachLayer(l => { if (l._replayId && !seenIds.has(l._replayId)) G.replayGroup.removeLayer(l); });
  G.scheduleMarkerLabelUpdate(true);
  updateReplayFocusMarker();
  G.sync3DReplayPoints();
  if (hasFocus && !G.replayChaseActive && !G.replayFpvActive) G.centerOnFollowed(false, true, 0.2, false);
  if (seq === G.replaySliceSeq) G.replaySliceAbort = null;
}

export function syncIgcReplayUi() {
  const panel = G.$('replayIgcPanel');
  const alignBtn = G.$('replayIgcAlign');
  const importBtn = G.$('replayIgcImport');
  if (!panel) return;
  const tracks = [...G.igcTracks.values()];
  panel.hidden = tracks.length === 0;
  if (alignBtn) {
    alignBtn.hidden = tracks.length < 2;
    alignBtn.classList.toggle('active', G.igcAlignMode === 'start');
    alignBtn.textContent = G.igcAlignMode === 'start' ? 'Aligned' : 'Align';
    alignBtn.title = G.igcAlignMode === 'start' ? 'IGC tracks aligned by start (click to use actual times)' : 'Align IGC tracks by start';
  }
  if (importBtn) importBtn.classList.toggle('active', G.replaySource === 'igc' && tracks.length > 0);
  panel.innerHTML = '';
  if (tracks.length) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'replay-igc-chip';
    clear.textContent = 'Clear IGC';
    clear.title = 'Remove all imported IGC tracks';
    clear.addEventListener('click', () => {
      G.igcTracks.clear();
      G.replaySource = 'server';
      if (G.replayActive) setReplayMode(false);
      syncIgcReplayUi();
    });
    panel.appendChild(clear);
  }
  tracks.forEach((t, idx) => {
    const chip = document.createElement('div');
    chip.className = 'replay-igc-chip' + (t.visible ? '' : ' off');
    const s = t.stats || {};
    const statText = [
      s.distanceM ? (s.distanceM / 1000).toFixed(1) + ' km' : '',
      s.maxAlt != null ? 'max ' + G.fmtAlt(s.maxAlt) : '',
      s.maxClimb != null ? '↑' + G.fmtClimb(s.maxClimb) : ''
    ].filter(Boolean).join(' · ');
    chip.innerHTML = `<span class="igc-dot" style="background:${G.esc(G.resolveCssColor(t.color, G.THEME.accent))}"></span>` +
      `<button type="button" data-igc-act="focus" title="${G.esc((t.label || 'IGC') + (t.gliderType ? ' — ' + t.gliderType : '') + (statText ? '\n' + statText : ''))}">${G.esc(t.label)}</button>` +
      `<button type="button" data-igc-act="vis" title="${t.visible ? 'Hide track' : 'Show track'}">${t.visible ? '👁' : '·'}</button>` +
      `<button type="button" data-igc-act="remove" title="Remove track">×</button>`;
    chip.querySelector('[data-igc-act="focus"]').addEventListener('click', () => {
      if (!G.igcTracks.has(t.id)) return;
      G.replayFollowAddress = t.id;
      if (G.replaySource === 'igc') loadReplayTrack();
      updateReplayFocusMarker();
      syncReplayFollowLabel();
      G.syncReplayModeButton();
      loadReplaySlice();
      const pos = interpolateReplayFocusPosition(G.replayTsMs);
      if (pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) G.map.panTo([pos.lat, pos.lon]);
      syncIgcReplayUi();
    });
    chip.querySelector('[data-igc-act="vis"]').addEventListener('click', () => {
      t.visible = !t.visible;
      if (!t.visible && G.replayFollowAddress === t.id) {
        const next = [...G.igcTracks.values()].find(x => x.visible);
        G.replayFollowAddress = next ? next.id : null;
        if (G.replaySource === 'igc') loadReplayTrack();
      }
      if (G.replaySource === 'igc') { updateReplayTrackLine(true); loadReplaySlice(); }
      syncIgcReplayUi();
    });
    // Aircraft-type override: IGC headers rarely say what flew, and the wrong
    // guess draws the wrong 3D model with full-body tinting. Default is the
    // header guess; the pilot can pin the type (e.g. paraglider) explicitly.
    // Icon trigger opens a dropdown styled like the app's other select menus
    // (.custom-select-* classes used by enhanceSelect in app.js).
    const typeOrder = [['', 'Auto'], ['7', 'Paraglider'], ['1', 'Glider'], ['6', 'Hang glider'], ['2', 'Tow plane'], ['8', 'Powered'], ['9', 'Jet'], ['3', 'Helicopter'], ['11', 'Balloon'], ['13', 'Drone']];
    function typeIcon(val) {
      const icons = G.ICONS || {};
      // Auto is not a generic plane: show the aircraft the app actually
      // detected from the IGC header, so the icon matches what will be flown.
      const n = Number(val || t.guessedType || 1);
      if (n === 1) return icons.airplane;
      if (n === 2 || n === 5 || n === 8 || n === 9 || n === 16) return icons.airplane;
      if (n === 3) return icons.heli;
      if (n === 4 || n === 7) return icons.para;
      if (n === 6) return icons.hang;
      if (n === 13) return icons.drone;
      if (n === 11 || n === 12) return icons.balloon;
      return icons.airplane;
    }
    function typeLabel(val) {
      if (!val) return 'Auto';
      const n = Number(val);
      if (n === 1) return 'Glider';
      if (n === 2) return 'Tow plane';
      if (n === 3) return 'Helicopter';
      if (n === 4 || n === 7) return 'Paraglider';
      if (n === 5) return 'Airplane';
      if (n === 6) return 'Hang glider';
      if (n === 8) return 'Powered';
      if (n === 9) return 'Jet';
      if (n === 11 || n === 12) return 'Balloon';
      if (n === 13) return 'Drone';
      if (n === 16) return 'Airplane';
      return 'Auto';
    }
    function typeSelVal() {
      // Only an explicit choice counts as a selection; the header guess leaves
      // the control in Auto (whose icon still shows the detected aircraft).
      return t.typeOverride ? String(t.typeOverride) : '';
    }
    const typeWrap = document.createElement('div');
    typeWrap.className = 'custom-select igc-type-select-wrap';
    const typeTrigger = document.createElement('button');
    typeTrigger.type = 'button';
    typeTrigger.className = 'custom-select-trigger igc-type-btn';
    typeTrigger.setAttribute('aria-haspopup', 'listbox');
    typeTrigger.setAttribute('aria-expanded', 'false');
    typeTrigger.title = 'Aircraft type — drives the 3D model and its colour';
    typeTrigger.setAttribute('aria-label', `Aircraft type for ${t.label || 'IGC track'}`);
    const typeMenu = document.createElement('div');
    typeMenu.className = 'custom-select-menu';
    typeMenu.setAttribute('role', 'listbox');
    typeMenu.hidden = true;
    typeTrigger.setAttribute('aria-controls', `igc-type-menu-${idx}`);
    typeMenu.id = `igc-type-menu-${idx}`;
    function renderTypeTrigger() {
      const val = typeSelVal();
      typeTrigger.innerHTML = `<span class="igc-type-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${typeIcon(val)}"/></svg></span>` +
        `<svg class="custom-select-arrow" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      typeTrigger.title = val
        ? `Aircraft type: ${typeLabel(val)}`
        : `Aircraft type: Auto — ${typeLabel(String(t.guessedType || 1))}`;
    }
    function renderTypeMenu() {
      typeMenu.innerHTML = '';
      const cur = typeSelVal();
      typeOrder.forEach(([val, name]) => {
        const opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'custom-select-option';
        opt.setAttribute('role', 'option');
        const sel = val === cur;
        opt.classList.toggle('selected', sel);
        opt.setAttribute('aria-selected', String(sel));
        const check = document.createElement('span');
        check.className = 'custom-select-check';
        check.textContent = '✓';
        const icon = document.createElement('span');
        icon.className = 'igc-type-icon';
        icon.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${typeIcon(val)}"/></svg>`;
        const label = document.createElement('span');
        label.textContent = name;
        opt.append(check, icon, label);
        opt.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          t.typeOverride = val === '' ? null : Number(val);
          t.aircraftType = t.typeOverride ?? t.guessedType;
          if (G.replaySource === 'igc') { updateReplayTrackLine(true); loadReplaySlice(); }
          syncIgcReplayUi();
        });
        typeMenu.appendChild(opt);
      });
    }
    function closeTypeMenu() {
      typeMenu.hidden = true;
      typeWrap.classList.remove('open');
      typeTrigger.setAttribute('aria-expanded', 'false');
    }
    typeTrigger.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      try { G.closeAllCustomSelects?.(typeWrap); } catch (_) {}
      const open = typeMenu.hidden;
      if (open) { renderTypeMenu(); }
      typeMenu.hidden = !open;
      typeWrap.classList.toggle('open', open);
      typeTrigger.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (e) => {
      if (!typeWrap.contains(e.target)) closeTypeMenu();
    });
    renderTypeTrigger();
    typeWrap.append(typeTrigger, typeMenu);
    chip.appendChild(typeWrap);
    chip.querySelector('[data-igc-act="remove"]').addEventListener('click', () => {
      G.igcTracks.delete(t.id);
      igcStoreForget(t.id, t.filename).catch(() => {});
      if (G.replayFollowAddress === t.id) {
        const next = [...G.igcTracks.values()].find(x => x.visible);
        G.replayFollowAddress = next ? next.id : null;
      }
      if (G.igcTracks.size === 0 && G.replaySource === 'igc') {
        setReplayMode(false);
      } else if (G.replaySource === 'igc') {
        syncIgcReplayWindow();
        loadReplayTrack();
        updateReplayTrackLine(true);
        loadReplaySlice();
      }
      syncIgcReplayUi();
    });
    panel.appendChild(chip);
  });
}

// Replay session persistence: restored IGC tracks must be reachable again,
// so the last IGC session (followed file, playhead, active) is kept in
// localStorage and re-applied on boot - the files themselves live in
// igc-store.js (IndexedDB: an IGC is far past the localStorage quota). One
// week of age is the cutoff; a removed/renamed file simply does not match.
const IGC_SESSION_KEY = 'ogn_igc_session';
const IGC_SESSION_MAX_AGE_MS = 7 * 86400000;
let igcSessionSavedAt = 0;

function saveIgcSession(force) {
  if (G.replaySource !== 'igc') return;
  const now = Date.now();
  if (!force && now - igcSessionSavedAt < 5000) return;
  igcSessionSavedAt = now;
  try {
    const t = G.igcTracks.get(G.replayFollowAddress);
    localStorage.setItem(IGC_SESSION_KEY, JSON.stringify({
      followFile: t?.filename || '',
      tsMs: Math.round(Number(G.replayTsMs) || 0),
      active: !!G.replayActive,
      savedAtMs: now
    }));
  } catch (_) {}
}

function clearIgcSession() {
  try { localStorage.removeItem(IGC_SESSION_KEY); } catch (_) {}
}

// Re-open the remembered IGC replay (paused at the same playhead). Called at
// boot after restoreIgcTracks(); returns whether a replay was reopened.
export function restoreIgcSession() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(IGC_SESSION_KEY) || 'null'); } catch (_) {}
  if (!s || !s.active) return false;
  if (Date.now() - (Number(s.savedAtMs) || 0) > IGC_SESSION_MAX_AGE_MS) { clearIgcSession(); return false; }
  const tracks = [...G.igcTracks.values()];
  if (!tracks.length) return false;
  const followed = s.followFile ? tracks.find(t => t.filename === s.followFile) : null;
  G.replaySource = 'igc';
  G.replayFollowAddress = (followed || tracks[0]).id;
  if (Number.isFinite(s.tsMs)) G.replayTsMs = s.tsMs;
  // Reopen paused at the remembered moment: never auto-play on boot.
  setReplayMode(true);
  syncIgcReplayUi();
  return true;
}

// Rebuild the IGC tracks remembered by igc-store.js (boot restore). Silently
// adds them to the list without entering replay or re-persisting; returns the
// number restored. A record whose text no longer parses is skipped.
export function restoreIgcTracks(records) {
  if (!Array.isArray(records) || !records.length) return 0;
  let restored = 0;
  for (const rec of records) {
    if (!rec || typeof rec.text !== 'string') continue;
    try {
      const parsed = parseIgcText(rec.text, rec.filename || '');
      const track = buildIgcReplayTrack(parsed, G.igcTracks.size);
      if (!track) continue;
      let id = rec.id || track.id;
      let n = 1;
      while (G.igcTracks.has(id)) id = `${rec.id || track.id}-${n++}`;
      track.id = id;
      if (rec.color) track.color = rec.color;
      G.igcTracks.set(track.id, track);
      restored++;
    } catch (_) {}
  }
  return restored;
}

export function syncIgcReplayWindow() {
  const b = igcTimelineBounds();
  if (!b) return;
  const full = Math.max(1000, b.endMs - b.startMs);
  G.replayWindowStartMs = b.startMs;
  G.replayRangeIndex = G.REPLAY_RANGE_MINUTES.length - 1;
  // pick a range that covers the full duration if possible
  for (let i = 0; i < G.REPLAY_RANGE_MINUTES.length; i++) {
    if (G.REPLAY_RANGE_MINUTES[i] * 60000 >= full) { G.replayRangeIndex = i; break; }
  }
  syncReplayRangeButton();
  if (!Number.isFinite(G.replayTsMs) || G.replayTsMs < b.startMs || G.replayTsMs > b.endMs) G.replayTsMs = b.startMs;
  updateReplaySliderFromTs();
  updateReplayTimeReadout(G.replayTsMs);
}

// N7: refuse oversized imports before reading them into memory. An IGC with
// 1 Hz fixes for a 10-hour flight is ~1.5 MB, so 10 MB is generous headroom;
// the old filter's trailing `|| f.name` also accepted literally any file.
const IGC_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export async function importIgcFiles(fileList) {
  const files = [];
  for (const f of Array.from(fileList || [])) {
    if (!/\.igc$/i.test(f.name) && f.type !== 'application/octet-stream' && f.type !== '') continue;
    if (f.size > IGC_IMPORT_MAX_BYTES) {
      console.warn('IGC import skipped (too large):', f.name, f.size);
      try { G.showToast?.(`${f.name} is too large to import (over ${IGC_IMPORT_MAX_BYTES >> 20} MB)`, 3200); } catch {}
      continue;
    }
    files.push(f);
  }
  if (!files.length) { G.showToast('No IGC files selected', 2200); return; }
  let added = 0;
  let firstNewId = null;
  const baseIndex = G.igcTracks.size;
  const failures = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      const text = await f.text();
      const parsed = parseIgcText(text, f.name);
      const track = buildIgcReplayTrack(parsed, baseIndex + added);
      if (!track) {
        const bCount = (String(text).match(/^B[\d]/gm) || []).length;
        console.warn('IGC parse produced no track:', f.name, { bRecords: bCount, points: parsed.points?.length });
        failures.push(`${f.name} (no valid B records)`);
        continue;
      }
      // avoid id collisions
      let id = track.id; let n = 1;
      while (G.igcTracks.has(id)) { id = `${track.id}-${n++}`; }
      track.id = id;
      G.igcTracks.set(track.id, track);
      // Remember the file across reloads/reconnects (IndexedDB, see
      // igc-store.js). Best-effort: storage failures never block the import.
      igcStorePut({ id: track.id, filename: f.name, text, color: track.color, savedAtMs: Date.now() }).catch(() => {});
      if (!firstNewId) firstNewId = track.id;
      added++;
    } catch (err) {
      console.warn('IGC import failed:', f.name, err);
      failures.push(f.name);
    }
  }
  if (!added) {
    G.showToast(`Could not import IGC: ${failures[0] || 'unknown error'}`, 3500);
    return;
  }
  if (G.replayActive && G.replaySource === 'igc') {
    const hadFollow = !!(G.replayFollowAddress && G.igcTracks.has(G.replayFollowAddress));
    if (!hadFollow) G.replayFollowAddress = firstNewId;
    syncIgcReplayWindow();
    const trackPromise = loadReplayTrack();
    updateReplayTrackLine(true);
    loadReplaySlice();
    syncIgcReplayUi();
    if (!hadFollow && firstNewId) {
      trackPromise.then(() => {
        if (!G.replayActive || G.replaySource !== 'igc') return;
        const first = G.replayTrackSegments?.[0]?.points?.[0];
        const lat = Number(Array.isArray(first) ? first[0] : first?.lat);
        const lon = Number(Array.isArray(first) ? first[1] : (first?.lon ?? first?.lng));
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          try { G.map.panTo([lat, lon], { animate: false }); } catch (_) {}
        }
        // Frame the aircraft with the same adaptive focus zoom as a live list selection.
        G.centerOnFollowed?.(true, false, 0.2, true, true);
      });
    }
    G.showToast(`${added} IGC track${added > 1 ? 's' : ''} loaded`, 2200);
    return;
  }
  const startId = firstNewId || G.replayFollowAddress;
  if (G.replayActive) setReplayMode(false);
  // After the exit: setReplayMode(false) forces replaySource to 'server'.
  G.replaySource = 'igc';
  G.replayFollowAddress = startId;
  setReplayMode(true, { startAtTrackStart: true, play: true });
  syncIgcReplayUi();
  G.showToast(`${added} IGC track${added > 1 ? 's' : ''} loaded`, 2200);
}

/** Replay never shows popups, so clear any that were open when it was entered. */
export function closeReplayPopups() {
  for (const popup of [...(G.openPopups || [])]) {
    try { G.map.closePopup(popup); } catch (err) {}
  }
  if (G.openPopups?.clear) G.openPopups.clear();
  G.popupMoveSnapshot = null;
  for (const st of (G.map3dDomPopupState?.values?.() || [])) {
    if (st.popup?.isOpen()) st.popup.remove();
  }
}

/**
 * Single policy for taps on replay field markers (2D DOM, 3D DOM, canvas hit).
 * Plain replay: focus only. Comp roster replay: also ensure the track is
 * selected so its progress line renders — but selection is a pure toggle, so
 * an already-selected marker (e.g. one of the static top-3) must NOT be
 * toggled off by the same tap that is meant to focus it.
 */
export function handleReplayMarkerTap(addressRaw) {
  const raw = String(addressRaw || '').trim();
  if (!raw) return;
  if (!G.replayCompWindow) { focusReplayAircraft(raw); return; }
  let selected = false;
  try {
    if (G.selectedTracks?.has?.(raw)) selected = true;
    const canon = G.canonicalAddress ? String(G.canonicalAddress(raw) || '').toLowerCase() : '';
    if (canon && G.selectedTracks?.has?.(canon)) selected = true;
    // toggleSelection resolves fly/air aliases through the live aircraft map;
    // mirror that so an alias-keyed selection is recognised too.
    const live = G.findAircraftByAddress?.(raw);
    if (live?.address && G.selectedTracks?.has?.(live.address)) selected = true;
  } catch (_) {}
  if (!selected) { try { G.toggleSelection?.(raw, false); } catch (_) {} }
  focusReplayAircraft(raw);
}

/** Switch the replay focus to another G.aircraft without opening a G.popup. */
export function focusReplayAircraft(address, opts = {}) {
  if (!G.replayActive || !address) return false;
  const addr = String(address).toLowerCase();
  if (!addr) return false;
  // Comp replay is multi-track: soft-focus only (no marker removal, no seek/reload,
  // no camera reframe) so markers stay visible and zoom doesn't jump.
  if (G.replayCompWindow) {
    G.replayFollowAddress = addr;
    G.syncClearTracksButton?.();
    G.syncWatchHud?.();
    G.syncTrackLayersOnMap?.();
    G.sync3DTracks?.();
    closeReplayPopups();
    G.clearReplayFollowOffset?.();
    syncReplayDirectionButton();
    syncReplayFollowLabel();
    G.syncRecenterButton?.();
    syncReplayTrackUi();
    return true;
  }
  const wasPlaying = G.replayRafId !== null;
  // B2 fix: a mid-replay dot tap must keep the user's chosen moment. Capture
  // it before the reset; the track-load callback below keeps it when the
  // newly focused track actually covers that time. No prevTs (fresh replay
  // entry) or an uncovered moment falls back to the track start, and the
  // explicit popup-Replay path (setReplayMode startAtTrackStart) never comes
  // through here.
  const prevTsMs = G.replayActive && Number.isFinite(G.replayTsMs) ? G.replayTsMs : null;
  G.replayFollowAddress = addr;
  // The map unselect-all control shows on a replay focus: re-evaluate now.
  G.syncClearTracksButton?.();
  // The instrument HUD (and its vario sound button) gates on the followed
  // address — a plain replay focus used to leave it hidden until some later
  // camera-mode event happened to call syncWatchHud.
  G.syncWatchHud();
  // Restore the previous replay G.aircraft's live track and hide the new one.
  G.syncTrackLayersOnMap();
  G.sync3DTracks();
  closeReplayPopups();
  // Drop only the markers tied to the new focus target: clearing the whole
  // replay marker set made every aircraft vanish until the slice reloaded.
  G.s3dRemoveDomMarker?.(`rfocus:active`);
  G.s3dRemoveDomMarker?.(`rpts:${addr}`);
  G.replayLeadCenter = null;
  G.clearReplayFollowOffset();
  G.replayDirection = 1;
  G.followCenteringPaused = false;
  syncReplayDirectionButton();
  syncReplayFollowLabel();
  G.syncRecenterButton();
  // B2: without a moment to keep, zero the slider for the load as before;
  // with one, leave it in place — a zero-flash followed by a jump back is
  // its own visible glitch. replayTsFromSlider() re-reads the unchanged
  // slider, which equals the preserved moment either way.
  if (prevTsMs == null) G.$('replaySlider').value = '0';
  G.lastReplayScrubValue = null;
  stopReplayPlayback();
  G.replayTsMs = replayTsFromSlider();
  G.lastReplaySliceMinute = null;
  resetReplaySliceRetry();
  noteReplaySeek(G.replayTsMs);
  syncReplayTrackUi();
  G.replayTrackPromise = loadReplayTrack();
  // Capture the request token: in an A→B→A focus sequence the address check
  // alone can pass on A's first, superseded load and then read B's segments.
  const focusSeq = G.replayTrackSeq;
  G.replayTrackPromise.then(() => {
    if (!G.replayActive || G.replayFollowAddress !== addr || focusSeq !== G.replayTrackSeq) return;
    if (G.replayTrackSegments.length) {
      const startMs = G.replayTrackSegments[0].startTs * 1000;
      const endMs = G.replayTrackSegments[G.replayTrackSegments.length - 1].endTs * 1000;
      // Keep the scrubbed moment when this track covers it (±60 s: slice
      // fixes arrive in ±60 s windows anyway). Otherwise the aircraft wasn't
      // flying then and its track start is the honest answer.
      if (prevTsMs != null && prevTsMs >= startMs - 60000 && prevTsMs <= endMs + 60000) {
        G.replayTsMs = Math.max(startMs, Math.min(endMs, prevTsMs));
        // Re-anchor the window around the preserved moment (B6 helper, which
        // clamps server windows inside the 24 h history and IGC inside the
        // track bounds) so the slider keeps mapping correctly.
        G.replayWindowStartMs = replayWindowStartForAnchor(G.replayTsMs, G.replaySpanMs(), G.serverNow());
      } else {
        G.replayTsMs = startMs;
        G.replayWindowStartMs = startMs;
      }
      updateReplaySliderFromTs();
    }
    G.lastReplaySliceMinute = null;
    resetReplaySliceRetry();
    noteReplaySeek(G.replayTsMs);
    loadReplaySlice();
    // Frame the newly focused aircraft with the same adaptive zoom as a live
    // list selection (at the preserved replay moment).
    G.centerOnFollowed?.(true, false, 0.2, true, true);
    syncReplayTrackUi();
    if (opts.play || wasPlaying) startReplayPlayback();
  });
  return true;
}

let cineStateBeforeReplay = null;

export function setReplayMode(on, opts = {}) {
  const prevReplayFollowAddress = G.replayFollowAddress;
  const hadReplayCameraMode = G.replayChaseActive || G.replayFpvActive;
  const enteringReplay = !!on && !G.replayActive;
  const leavingReplay = !on && !!G.replayActive;
  if (enteringReplay) {
    cineStateBeforeReplay = !!G.cinematicMode;
  }
  G.replayActive = on;
  if (enteringReplay) {
    G.setCinematicEnabled?.(true); // replay starts with cine on by default
  }
  // Replay owns its own focused marker; live selection/HUD is gated by G.replayActive.
  G.renderFeedStatusBanner();
  G.$('btnReplay').classList.toggle('active', on);
  G.$('btnReplay').setAttribute('aria-pressed', String(on));
  G.$('replayBar').classList.toggle('show', on);
  if (on) G.applyReplayBarPosition?.();
  if (!on) G.replayBarCollapsed = false;
  syncReplayCollapseButton();
  G.$('mapWrap').classList.toggle('replay-open', on);
  if (on) G.bringToFront(G.$('replayBar'));
  G.syncBottomBarOffset();
  if (on) {
    // Cleanly suspend live 3D follow camera mode before replay takes over.
    G.disableFollowCameraMode({ noCamera: true });
    G.stopLiveFollowSmoothRaf();
    G.syncWatchHud();
    // Hide only the replay G.aircraft's live track; other selections stay as-is.
    G.syncTrackLayersOnMap();
    if (G.replaySource !== 'igc') G.redrawAllTracks?.(); // server replay: reveal flown track only
    closeReplayPopups();

    const startAddr = G.replayFollowAddress;

    if (G.replaySource === 'igc' && G.igcTracks.size > 0) {
      syncIgcReplayWindow();
      G.map.removeLayer(G.clusterGroup); G.map.removeLayer(G.emergencyGroup);
      G.replayTrackGroup.addLayer(G.replayTrackBaseGroup).addLayer(G.replayProgressGroup);
      if (G.tracksVisible) G.replayTrackGroup.addTo(G.map);
      G.replayGroup.addTo(G.map);
      G.replayFocusGroup.addTo(G.map);
      if (!G.replayFollowAddress || !G.igcTracks.has(G.replayFollowAddress)) {
        const first = [...G.igcTracks.values()].find(t => t.visible) || G.igcTracks.values().next().value;
        G.replayFollowAddress = first ? first.id : null;
      }
      G.replayTrackPromise = loadReplayTrack();
      loadReplaySlice();
      syncReplayFollowLabel();
      G.syncReplayChaseButton(); G.syncFollowChaseButton();
      syncIgcReplayUi();
      // startAtTrackStart: center camera on the IGC track's start (like server replay)
      if (opts.startAtTrackStart && G.replayFollowAddress) {
        G.replayTrackPromise.then(() => {
          if (!G.replayActive || G.replayFollowAddress !== startAddr) return;
          if (G.replayTrackSegments.length) {
            G.replayTsMs = G.replayTrackSegments[0].startTs * 1000;
            G.replayWindowStartMs = G.replayTsMs;
            updateReplaySliderFromTs();
            syncReplayTrackUi();
          }
          G.lastReplaySliceMinute = null;
          loadReplaySlice();
          // Pan viewport to the IGC track start immediately (2D + 3D follow path).
          const first = G.replayTrackSegments?.[0]?.points?.[0];
          const lat = Number(Array.isArray(first) ? first[0] : first?.lat);
          const lon = Number(Array.isArray(first) ? first[1] : (first?.lon ?? first?.lng));
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            try { G.map.panTo([lat, lon], { animate: false }); } catch (_) {}
          }
          // Frame the aircraft with the same adaptive focus zoom as a live list selection.
          G.centerOnFollowed?.(true, false, 0.2, true, true);
          if (opts.play) startReplayPlayback();
        });
      }
    } else {
      G.replaySource = 'server';
      if (G.replayFollowAddress && String(G.replayFollowAddress).startsWith('igc:')) G.replayFollowAddress = null;
      // Keep one stable window anchor so the drawn window does not drift with
      // server time between progress updates.
      if (!Number.isFinite(G.replayWindowStartMs)) G.replayWindowStartMs = G.serverNow() - G.replaySpanMs();
      // Start each replay session at the currently selected Active window.
      G.replayRangeIndex = G.replayRangeIndexForActiveWindow(G.$('markerWindow').value);
      syncReplayRangeButton();
      G.map.removeLayer(G.clusterGroup); G.map.removeLayer(G.emergencyGroup);
      G.replayTrackGroup.addLayer(G.replayTrackBaseGroup).addLayer(G.replayProgressGroup);
      if (G.tracksVisible) G.replayTrackGroup.addTo(G.map);
      G.replayGroup.addTo(G.map);
      G.replayFocusGroup.addTo(G.map);
      G.replayTsMs = replayTsFromSlider();
      syncReplayFollowLabel();
      G.syncReplayChaseButton(); G.syncFollowChaseButton();
      const startAddr = G.replayFollowAddress;
      G.replayTrackPromise = loadReplayTrack();
      if (opts.startAtTrackStart && G.replayFollowAddress) {
        G.replayTrackPromise.then(() => {
          if (!G.replayActive || G.replayFollowAddress !== startAddr) return;
          if (G.replayTrackSegments.length) {
            G.replayTsMs = G.replayTrackSegments[0].startTs * 1000;
            G.replayWindowStartMs = G.replayTsMs;
            updateReplaySliderFromTs();
            syncReplayTrackUi();
          }
          G.lastReplaySliceMinute = null;
          loadReplaySlice();
          if (opts.play) startReplayPlayback();
        });
      } else {
        loadReplaySlice();
      }
    }
    // Replay defaults to cinematic on; restore prior cine state on exit.
    G.setCinematicEnabled?.(true);
  } else {
    stopReplayPlayback();
    if (G.replaySliceAbort) { G.replaySliceAbort.abort(); G.replaySliceAbort = null; }
    if (G.replayTrackAbort) { G.replayTrackAbort.abort(); G.replayTrackAbort = null; }
    clearReplayFetchIssue();
    G.replaySliceSeq++;
    G.replayTrackSeq++;
    resetReplayFieldTracks();
    G.lastReplaySliceFetchAtMs = 0;
    resetReplaySliceRetry();
    noteReplaySeek(-Infinity);
    G.replayTsMs = 0;
    G.replayWindowStartMs = null;
    G.replayCompWindow = null;
    G.replaySource = 'server';
    syncReplayRangeButton();
    G.lastReplaySliceMinute = null;
    G.replayFollowAddress = null;
    G.clear3DReplayFollowMarkers();
    G.disableReplayCameraMode({ noCamera: true });
    G.syncWatchHud();
    if (leavingReplay) {
      const prevCine = cineStateBeforeReplay;
      cineStateBeforeReplay = null;
      G.setCinematicEnabled?.(!!prevCine);
    }
    G.replayLeadCenter = null;
    G.clearReplayFollowOffset();
    G.syncReplayChaseButton(); G.syncFollowChaseButton();
    G.replayPoints = [];
    G.replayAllPoints = [];
    // compReplayClear removes only tracks the comp replay itself added
    // (static top-3 / taps), preserving selections that pre-date the replay.
    try { G.compReplayClear?.(); } catch (_) {}
    G.replayOnlyFocus = false;
    G.replayDirection = 1;
    G.followCenteringPaused = false;
    syncReplayDirectionButton();
    syncReplayFollowLabel();
    G.syncRecenterButton();
    G.replayTrackGroup.clearLayers();
    clearReplayTrackLayers();
    G.map.removeLayer(G.replayGroup); G.replayGroup.clearLayers();
    G.map.removeLayer(G.replayFocusGroup); G.replayFocusGroup.clearLayers(); G.replayFocusMarker = null;
    G.map.removeLayer(G.replayTrackGroup);
    // Restore the replay G.aircraft's live track now that replay has exited.
    G.syncTrackLayersOnMap();
    G.redrawAllTracks?.(); // rebuild selected tracks to full (server replay showed flown-only)
    G.replayTrackPoints = [];
    G.replayTrackSegments = [];
    G.replayRenderSegments = [];
    G.replayTrackPromise = null;
    syncReplayTrackUi();
    G.clusterGroup.addTo(G.map); G.emergencyGroup.addTo(G.map);
    G.fetchLive(true);
    // Return cleanly to live follow or a normal selected G.aircraft view.
    const returnAddr = G.followedAddress ||
      (prevReplayFollowAddress && G.selectedTracks.has(prevReplayFollowAddress) ? prevReplayFollowAddress : null) ||
      G.activeTrackAddress ||
      (G.selectedTracks.size === 1 ? [...G.selectedTracks.keys()][0] : null);
    if (G.followedAddress) {
      G.followUnfollowNext = false;
      G.resetLiveFollowSmooth(G.followedAddress);
      G.ensureLiveFollowSmoothRaf();
      G.syncFollowModeButton();
      G.focusFollowedOnMap(G.followedAddress);
    } else if (returnAddr) {
      G.focusSelectedAircraftOnMap(returnAddr, null, false);
    } else if (hadReplayCameraMode && G.map3dReady && G.map3dActive) {
      G.map3d.easeTo({ pitch: 58, bearing: 0, duration: 350 });
    }
  }
  G.sync3DReplayMode(on);
  G.syncVarioLegend();
  saveIgcSession(true);
}
