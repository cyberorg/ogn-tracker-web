// Replay UI: the replay bar placement, speed controls, labels toggles and
// keyboard scrubbing. Extracted from app.js Dec 21 2026. Live state stays in
// app.js and is reached through ctx accessors.

let ctx = null;

function replayBarActivePos() {
  return ctx.$('replayBar')?.classList.contains('collapsed') ? ctx.replayBarPosPill : ctx.replayBarPos;
}
function setReplayBarActivePos(pos) {
  if (ctx.$('replayBar')?.classList.contains('collapsed')) ctx.replayBarPosPill = pos;
  else ctx.replayBarPos = pos;
}
function applyReplayBarPosition() {
  const bar = ctx.$('replayBar');
  const wrap = ctx.$('mapWrap');
  if (!bar || !wrap) return;
  const raw = replayBarActivePos();
  if (!raw) {
    bar.style.left = '';
    bar.style.top = '';
    bar.style.bottom = '';
    bar.style.right = '';
    bar.style.transform = '';
    return;
  }
  // Re-anchor from the closest edge recorded at save time: fullscreen grows
  // the wrap and an absolute offset would drift toward the middle.
  const pos = ctx.reanchorPanelPos(raw, wrap.clientWidth, wrap.clientHeight) || raw;
  const maxLeft = Math.max(4, wrap.clientWidth - bar.offsetWidth - 4);
  const maxTop = Math.max(4, wrap.clientHeight - bar.offsetHeight - 4);
  pos.left = Math.min(maxLeft, Math.max(4, Number(pos.left) || 4));
  pos.top = Math.min(maxTop, Math.max(4, Number(pos.top) || 4));
  bar.style.left = `${pos.left}px`;
  bar.style.top = `${pos.top}px`;
  // Both top and bottom would stretch the box; the transform must go too.
  bar.style.bottom = 'auto';
  bar.style.right = 'auto';
  bar.style.transform = 'none';
}
function persistReplayBarPosition() {
  try {
    // Stamp the wrap size so a restore can re-anchor from the closest edge
    // (fullscreen/resize changes the wrap size).
    const wrap = ctx.$('mapWrap');
    const w = wrap?.clientWidth, h = wrap?.clientHeight;
    const stamp = p => p ? { left: p.left, top: p.top, w, h } : p;
    if (ctx.replayBarPos) localStorage.setItem(ctx.REPLAY_BAR_POS_KEY(), JSON.stringify(stamp(ctx.replayBarPos)));
    if (ctx.replayBarPosPill) localStorage.setItem(ctx.REPLAY_BAR_POS_PILL_KEY(), JSON.stringify(stamp(ctx.replayBarPosPill)));
  } catch (_) {}
}
function replayRangeIndexForActiveWindow(value) {
  const minutes = Number(value) / 60;
  const idx = ctx.REPLAY_RANGE_MINUTES().indexOf(minutes);
  return idx >= 0 ? idx : ctx.REPLAY_RANGE_MINUTES().length - 1;
}
function adjustReplaySpeed(delta) {
  // +/- step through the same presets as the speed button (1, 2, 5, 10, 20, 30, 50).
  const cur = ctx.replaySpeed();
  const next = delta > 0
    ? (ctx.REPLAY_SPEED_STEPS().find(s => s > cur) ?? ctx.REPLAY_SPEED_STEPS()[ctx.REPLAY_SPEED_STEPS().length - 1])
    : ([...ctx.REPLAY_SPEED_STEPS()].reverse().find(s => s < cur) ?? ctx.REPLAY_SPEED_STEPS()[0]);
  ctx.replaySpeedValue = next;
  syncReplaySpeedUi();
}
function syncReplaySpeedUi() {
  const speed = ctx.replaySpeed();
  const out = ctx.$('replaySpeedValue');
  if (out) {
    out.textContent = `${speed}×`;
    out.title = `Replay speed: ${speed}× — tap to cycle 1× / 2× / 5× / 10× / 20× / 30× / 50×`;
    out.setAttribute('aria-label', `Replay speed: ${speed}×, tap to cycle speeds`);
  }
  for (const id of ['replaySpeedDown', 'replaySpeedUp']) {
    ctx.$(id)?.setAttribute('aria-valuetext', `${speed} times normal speed`);
  }
}
function handleReplayScrub() {
  const slider = ctx.$('replaySlider');
  // Some mobile browsers only fire change at the end of a drag; input fires
  // continuously. Ignore the duplicate event for the same slider position.
  if (slider.value === ctx.lastReplayScrubValue) return;
  ctx.lastReplayScrubValue = slider.value;
  ctx.replayTsMs = ctx.replayTsFromSlider();
  ctx.lastReplaySliceMinute = null;
  ctx.noteReplaySeek(ctx.replayTsMs);
  ctx.updateReplayTimeReadout(ctx.replayTsMs);
  ctx.updateReplayFocusMarker();
  ctx.updateReplayTrackLine();
  ctx.syncReplayTrackUi();
  ctx.loadReplaySlice();
  // F1: keep the URL in step with the scrubbed moment (debounced — a drag
  // coalesces into one write and the released position lands within 1 s).
  ctx.updateUrlHash();
}
function syncReplayLabelsToggle() {
  document.body.classList.toggle('replay-labels-hidden', ctx.labelsMode === 'none');
  document.querySelectorAll('.labels-mode-btn').forEach(btn => {
    const active = btn.dataset.labelsMode === ctx.labelsMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
function setReplayLabelsMode(mode) {
  if (!['none', 'declutter', 'all'].includes(mode) || ctx.labelsMode === mode) return;
  ctx.labelsMode = mode;
  ctx.savedLabelsMode = mode;
  ctx.replayLabelsHidden = mode === 'none';
  ctx.savedReplayLabelsHidden = ctx.replayLabelsHidden;
  ctx.saveMenuPrefs();
  try { localStorage.removeItem('ogn_replay_labels_hidden'); } catch (_) {}
  syncReplayLabelsToggle();
  ctx.scheduleMarkerLabelUpdate(true);
  if (ctx.map3dActive()) ctx.s3dUpdateDomLabelsCollision();
}
function setReplayLabelsHidden(on) {
  setReplayLabelsMode(on ? 'none' : 'declutter');
}
// Explicit seek to an absolute replay time (keyboard scrub and the track
// profile chart's drag share this): clamp to the replay window, re-anchor
// the slice buffer, and refresh focus/track/UI. Playback stopping is the
// caller's job (keyboard path stops first; the chart stops on drag start).
function seekReplayToMs(tsMs) {
  const w = ctx.replayWindow();
  const ts = Math.max(w.start, Math.min(w.end, tsMs));
  if (ts === ctx.replayTsMs) return;
  ctx.replayTsMs = ts;
  ctx.lastReplaySliceMinute = null;
  ctx.noteReplaySeek(ctx.replayTsMs);
  ctx.updateReplaySliderFromTs();
  ctx.updateReplayTimeReadout(ctx.replayTsMs);
  ctx.updateReplayFocusMarker();
  ctx.updateReplayTrackLine();
  ctx.syncReplayTrackUi();
  ctx.loadReplaySlice();
  ctx.updateUrlHash();
}
function keyboardScrubReplay(deltaMs) {
  ctx.stopReplayPlayback();
  seekReplayToMs(ctx.replayTsMs + deltaMs);
}
function bindReplaySpeedHold(id, delta) {
  const btn = ctx.$(id);
  if (!btn) return;
  let timer = null;
  let period = 0;
  let lastPointerTs = 0;
  const blockSelection = e => e.preventDefault();

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    period = 0;
    document.removeEventListener('selectstart', blockSelection, true);
    document.removeEventListener('dragstart', blockSelection, true);
  };
  const tick = () => {
    adjustReplaySpeed(delta);
    period = Math.max(35, period ? period - 8 : 80);
    timer = setTimeout(tick, period);
  };

  btn.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault(); // block drag/selection and the touch callout on long press
    lastPointerTs = Date.now();
    stop();
    // Selection is hit-tested outside the button while dragging, so guard it globally.
    document.addEventListener('selectstart', blockSelection, true);
    document.addEventListener('dragstart', blockSelection, true);
    adjustReplaySpeed(delta);
    timer = setTimeout(tick, 300);
    try { btn.setPointerCapture(e.pointerId); } catch (_) { /* older browsers */ }
  });
  btn.addEventListener('selectstart', blockSelection);
  btn.addEventListener('contextmenu', blockSelection);
  for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture']) btn.addEventListener(evt, stop);
  btn.addEventListener('click', e => {
    // Pointer-driven clicks were handled on pointerdown; only keyboard activation needs this.
    if (Date.now() - lastPointerTs > 600) adjustReplaySpeed(delta);
  });
  btn.addEventListener('wheel', e => {
    e.preventDefault();
    const wheelDelta = e.deltaY < 0 ? 1 : (e.deltaY > 0 ? -1 : 0);
    if (wheelDelta) adjustReplaySpeed(wheelDelta);
  }, { passive: false });
}

export function initReplayUi(c) {
  ctx = c;
}

export { replayBarActivePos, setReplayBarActivePos, applyReplayBarPosition, persistReplayBarPosition, replayRangeIndexForActiveWindow, adjustReplaySpeed, syncReplaySpeedUi, handleReplayScrub, syncReplayLabelsToggle, setReplayLabelsMode, setReplayLabelsHidden, keyboardScrubReplay, seekReplayToMs, bindReplaySpeedHold };
