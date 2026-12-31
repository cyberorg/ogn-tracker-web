// Replay video export: realtime capture of the map, like a screen recorder.
// Every painted map frame is composited with the DOM overlays that belong in
// the video (focused name tag, watch HUD, terrain profile) and handed to the
// recorder with its real timestamp - so the video keeps the playback speed you
// watched (including 50x time-lapse and pauses) and the UI buttons never enter
// it. Runs in the foreground (background tabs throttle rAF/paints); a Wake Lock
// keeps the screen on. Click again to stop and save the video. Extracted from
// app.js Dec 20 2026; initExport(ctx) receives getters for the live app state.

import { varioBeepProfile, varioSinkProfile } from './utils.js';

const $ = id => document.getElementById(id);

// Cover-crop source rect for a target size: the largest rect of the target's
// aspect inside the source canvas, centred on the focus point when one is
// given (clamped so the crop never leaves the canvas). Pure, so the framing
// math is unit-tested without a browser.
export function exportCropRect(srcW, srcH, outW, outH, focusX = null, focusY = null) {
  const sw0 = Math.max(1, Number(srcW) || 1), sh0 = Math.max(1, Number(srcH) || 1);
  const ow = Math.max(1, Number(outW) || 1), oh = Math.max(1, Number(outH) || 1);
  const aspect = ow / oh;
  let sw = sw0, sh = sw0 / aspect;
  if (sh > sh0) { sh = sh0; sw = sh0 * aspect; }
  const cx = Number.isFinite(focusX) ? Math.max(0, Math.min(sw0, focusX)) : sw0 / 2;
  const cy = Number.isFinite(focusY) ? Math.max(0, Math.min(sh0, focusY)) : sh0 / 2;
  return {
    sx: Math.max(0, Math.min(sw0 - sw, cx - sw / 2)),
    sy: Math.max(0, Math.min(sh0 - sh, cy - sh / 2)),
    sw, sh
  };
}

// --- Export progress / ETA (pure) --------------------------------
// Target output frames = content duration (s) x target fps. Progress and
// estimated time remaining are derived from captured frames vs wall time so
// the progress bar is honest even when frame capture stalls (background tab,
// tile waits).
// Content-time (ms) of a track point: server/IGC arrays carry seconds in
// slot 3; object points carry tsMs, or ts in seconds. Pure.
export function trackPointTsMs(pt) {
  if (Array.isArray(pt)) return Number.isFinite(pt[3]) ? pt[3] * 1000 : null;
  if (pt && typeof pt === 'object') {
    if (Number.isFinite(pt.tsMs)) return pt.tsMs;
    if (Number.isFinite(pt.ts)) return pt.ts * 1000;
  }
  return null;
}

// End-of-track detection for capture auto-stop (pure): crossing-based, not
// tolerance-based (a 50x playhead jumps straight over any tolerance band).
// `wrapTs` is the far window edge the playhead wraps to (window start going
// forward, window end in reverse); a backward jump counts as a wrap when it
// lands near that edge or when the previous sample was within 10 min of the
// end. The caller threads prevTs (previous sample) between calls.
export function captureEndReached(prevTs, tsMs, endTs, dir = 1, wrapTs = null) {
  if (!Number.isFinite(tsMs) || !Number.isFinite(endTs)) return false;
  const hasPrev = prevTs !== null && prevTs !== undefined && Number.isFinite(prevTs);
  if (dir >= 0) {
    if (tsMs >= endTs) return true;
    return hasPrev && prevTs < endTs && tsMs < prevTs && wrapTs != null &&
      (Math.abs(tsMs - wrapTs) < 5000 || prevTs >= endTs - 600000);
  }
  if (tsMs <= endTs) return true;
  return hasPrev && prevTs > endTs && tsMs > prevTs && wrapTs != null &&
    (Math.abs(tsMs - wrapTs) < 5000 || prevTs <= endTs + 600000);
}

export const EXPORT_TARGET_FPS = 30;

// Export quality presets: explicit bitrate instead of auto-selected.
const EXPORT_QUALITY = {
  draft:    { bitrate: 4e6,  label: 'Draft (4 Mbps)' },
  standard: { bitrate: 8e6,  label: 'Standard (8 Mbps)' },
  high:     { bitrate: 12e6, label: 'High (12 Mbps)' },
};
const EXPORT_QUALITY_KEY = 'ogn_export_quality';

const exportBeforeUnload = (e) => { e.preventDefault(); e.returnValue = 'Export in progress — closing will cancel it.'; return e.returnValue; };

// Synthesize vario audio from climb data collected during export.
// Beep/sink profiles are shared with the live HUD (utils.js) so the exported
// tones match the live vario exactly.
// Pure vario synthesis core (no DOM/AudioContext): renders climb samples to
// mono Float32 PCM at the given rate, yielding periodically so long exports
// do not freeze the UI. Returns null for degenerate input.
// Whether one captured climb sample carries vario sound in the export:
// the live beeper state at that instant (sample.on — replay vario, which
// cinematic slow-mo forces on during strong climbs), except that plain
// high-speed replay stays silent (selected speed > 5x with no slow-mo),
// exactly as before. Samples without on/speed fields (direct callers)
// keep the historic always-audible behaviour.
export function varioSampleAudible(entry) {
  if (!entry) return false;
  if (entry.slomo > 0) return true;
  if (entry.on === false) return false;
  return !(entry.speed > 5);
}

export async function renderVarioSamples(climbData, sampleRate = 44100, opts = {}) {
  if (!climbData || climbData.length < 2) return null;
  const lastTs = climbData[climbData.length - 1].tsSec;
  const duration = Math.max(1, lastTs + 1 / 30);
  const numSamples = Math.ceil(duration * sampleRate);
  const data = new Float32Array(numSamples);
  const sinkOn = opts.sinkOn !== false;
  let nextBeepAt = 0;
  let cat = 'off';
  for (let i = 0; i < climbData.length; i++) {
    if (i % 4000 === 3999) await new Promise(r => setTimeout(r, 0));
    const entry = climbData[i];
    const now = entry.tsSec;
    const climb = entry.climb;
    if (!varioSampleAudible(entry)) { cat = 'off'; nextBeepAt = 0; continue; }
    const sinkOnEntry = typeof entry.sink === 'boolean' ? entry.sink : sinkOn;
    const climbProfile = varioBeepProfile(climb);
    const profile = climbProfile || (sinkOnEntry ? varioSinkProfile(climb) : null);
    if (!profile) { cat = 'off'; continue; }
    const newCat = climbProfile ? 'climb' : 'sink';
    if (newCat !== cat) nextBeepAt = 0;
    cat = newCat;
    if (now < nextBeepAt) continue;
    nextBeepAt = now + profile.interval;
    const startSample = Math.floor(now * sampleRate);
    const beepDur = profile.duration;
    const endSample = Math.min(numSamples, startSample + Math.ceil(beepDur * sampleRate));
    const freq = profile.freq;
    const vol = profile.volume;
    for (let j = startSample; j < endSample; j++) {
      const t = (j - startSample) / sampleRate;
      let env = 0;
      const attackEnd = 0.012;
      const releaseStart = beepDur - 0.015;
      if (t < attackEnd) {
        env = 0.0001 + (vol - 0.0001) * (t / attackEnd);
      } else if (t < releaseStart) {
        env = vol;
      } else {
        const releaseT = (t - releaseStart) / (beepDur - releaseStart);
        env = vol * Math.pow(0.0001 / vol, releaseT);
      }
      data[j] += Math.sin(2 * Math.PI * freq * t) * env;
    }
  }
  return data;
}

async function synthesizeVarioAudio(climbData, startedAt, opts = {}) {
  const AC = (typeof window !== 'undefined') ? (window.AudioContext || window.webkitAudioContext) : null;
  if (!AC) return null;
  const sampleRate = 44100;
  const samples = await renderVarioSamples(climbData, sampleRate, opts);
  if (!samples) return null;
  const audioCtx = new AC();
  const buffer = audioCtx.createBuffer(1, samples.length, sampleRate);
  buffer.getChannelData(0).set(samples);
  try { audioCtx.close(); } catch (_) {}
  return buffer;
}

export function initExport(ctx) {
  const btn = $('replayExport');
  if (!btn) return;
  // Check for interrupted export from a previous session
  try {
    const state = JSON.parse(localStorage.getItem('ogn_export_state') || 'null');
    if (state?.startedAt) {
      const ago = Math.round((Date.now() - state.startedAt) / 1000);
      if (ago < 3600) {
        ctx.showToast(`Previous export was interrupted ${Math.floor(ago / 60)}m ago. Start a new export to retry.`, 5000);
      }
      localStorage.removeItem('ogn_export_state');
    }
  } catch (_) {}
  // Haptic feedback helper (mobile)
  const haptic = (pattern) => { try { navigator.vibrate?.(pattern); } catch (_) {} };
  // Completion chime (Web Audio, respects mute)
  const playCompletionChime = () => {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const notes = [523.25, 659.25, 783.99]; // C5, E5, G5
      notes.forEach((freq, i) => {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.15, ac.currentTime + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + i * 0.12 + 0.3);
        osc.connect(gain).connect(ac.destination);
        osc.start(ac.currentTime + i * 0.12);
        osc.stop(ac.currentTime + i * 0.12 + 0.35);
      });
      setTimeout(() => { try { ac.close(); } catch (_) {} }, 800);
    } catch (_) {}
  };
  // Export resolution policy: phones target a 1080-class short side (720 on
  // low-memory Androids), desktop 1920 wide, always under a ~2.5 MP budget.
  // The capture canvas must actually have those pixels - raising only the
  // encoder size would upscale blur (the old code forced pixel ratio 1, so a
  // phone exported at its CSS width, ~390 px).
  const EXPORT_MAX_MP = 2.5;
  // Realtime (manual) capture: if the device cannot render the raised export
  // ratio at this rate, the ratio costs more (choppy playback) than it buys
  // (sharpness), so capture falls back to the device's own pixel ratio.
  const MANUAL_CAPTURE_MIN_FPS = 25;
  const exportPixelRatio = (canvas) => {
    const cssW = Math.max(1, canvas.clientWidth || canvas.width || 1280);
    const cssH = Math.max(1, canvas.clientHeight || canvas.height || 720);
    const isMobile = (window.innerWidth || 0) <= 800;
    const mem = Number(navigator.deviceMemory);
    const targetW = isMobile ? (mem > 0 && mem <= 4 ? 720 : 1080) : 1920;
    const budgetRatio = Math.sqrt((EXPORT_MAX_MP * 1e6) / (cssW * cssH));
    return {
      targetW,
      ratio: Math.max(1, Math.min(targetW / cssW, 3, budgetRatio)),
    };
  };
  // Output size follows the device orientation at export start: 16:9
  // (1280x720) held landscape, 9:16 (720x1280) held portrait - the two share
  // formats. The composite is a COVER CROP of the map canvas at the target
  // aspect, centred on the followed subject, so the subject stays in frame
  // and nothing is ever squeezed. No upscale promise: the source canvas
  // bounds sharpness (matching orientation gives the most pixels to fill).
  const exportSizeForViewport = () => (window.innerHeight > window.innerWidth ? { w: 720, h: 1280 } : { w: 1280, h: 720 });
  // MP4/H.264 first: streamed MediaRecorder WebM carries no duration (players
  // show an endless slider), and plain 'video/mp4' is VP9-in-MP4 in Chrome, so
  // the avc1 variants come first and plain mp4 (e.g. Safari) after them.
  const pickMime = () => ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm']
    .find(m => { try { return MediaRecorder.isTypeSupported(m); } catch (_) { return false; } });
  // Wake Lock must never block export start (it can hang in headless/denied
  // contexts): race it with a short timeout; a late lock is released if the
  // recording has already ended by then.
  const requestWakeLock = async () => {
    try {
      const p = navigator.wakeLock?.request('screen');
      if (!p) return null;
      const lock = await Promise.race([p, new Promise(res => setTimeout(() => res(null), 1200))]);
      if (lock) return lock;
      p.then(l => {
        if (!manualRec) { try { l.release(); } catch (_) {} }
        else manualWakeLock = l;
      }).catch(() => {});
      return null;
    } catch (_) { return null; }
  };
  const downloadChunks = (chunks, mime, startTs) => {
    const ext = mime.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mime.split(';')[0] });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `replay-${new Date(startTs).toISOString().replace(/[:.]/g, '-')}.${ext}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  const exportOverlayPainter = (c2d, canvas, outW, outH, cropRef) => {
    const cssScale = () => {
      const cRect = canvas.getBoundingClientRect?.();
      if (!cRect) return { s: 1, ox: 0, oy: 0, cRect: null };
      const dpr = (canvas.width || outW) / Math.max(1, cRect.width || canvas.clientWidth || outW);
      const k = outW / Math.max(1, cropRef.sw);
      return { s: dpr * k, ox: -cropRef.sx * k, oy: -cropRef.sy * k, cRect };
    };
    // Focused aircraft's vertical name tag: the DOM label is not part of the
    // WebGL canvas, so redraw it at the exact rect the real label occupies
    // (same place, same size) instead of guessing an offset from the marker.
    const drawTag = () => {
      try {
        if (!ctx.replayFollowAddress()) return;
        const labelEl = document.querySelector('.ogn-3d-dom-marker.focused .glider-label');
        const markerEl = document.querySelector('.ogn-3d-dom-marker.focused');
        const { s, ox, oy, cRect } = cssScale();
        if (!cRect) return;
        let lr = labelEl?.getBoundingClientRect();
        if (!(lr && lr.width > 0 && lr.height > 0)) {
          // Label declutter/culling can leave the label unlaid-out (0x0) while
          // the marker and its model are on screen - the tag then vanished from
          // the recording. Anchor it above the marker box instead; the text is
          // drawn from the name, not from the DOM.
          const mr = markerEl?.getBoundingClientRect();
          if (!(mr && mr.width > 0 && mr.height > 0)) return;
          const name0 = ctx.replayFocusLabel() || ctx.replayFollowAddress() || '';
          const tw = 18, th = Math.max(46, Math.min(150, 12 + name0.length * 6.2));
          lr = { left: mr.left + mr.width / 2 - tw / 2, top: mr.top - th - 4, width: tw, height: th };
        }
        const x = (lr.left - cRect.left) * s + ox;
        const y = (lr.top - cRect.top) * s + oy;
        const w = Math.max(2, lr.width * s);
        const h = Math.max(2, lr.height * s);
        if (x + w < 0 || x > outW || y > outH) return;
        const name = ctx.replayFocusLabel() || ctx.replayFollowAddress();
        const accent = ctx.THEME.accent;
        const markerColor = labelEl?.closest('.glider-wrap')?.style.getPropertyValue('--marker-color')?.trim()
          || markerEl?.querySelector('.glider-wrap')?.style.getPropertyValue('--marker-color')?.trim() || accent;
        c2d.save();
        // Same recipe as .glider-label: 50% panel fill, focus-tinted border.
        c2d.globalAlpha = 0.5;
        c2d.fillStyle = ctx.THEME.panel;
        c2d.beginPath();
        if (c2d.roundRect) c2d.roundRect(x, y, w, h, 7 * s); else c2d.rect(x, y, w, h);
        c2d.fill();
        c2d.globalAlpha = 0.65;
        c2d.strokeStyle = accent;
        c2d.lineWidth = Math.max(1, s);
        c2d.stroke();
        c2d.globalAlpha = 1;
        // Marker-colored bar along the top and pointer triangle at the bottom.
        c2d.fillStyle = markerColor;
        if (c2d.roundRect) { c2d.beginPath(); c2d.roundRect(x, y, w, 3 * s, [7 * s, 7 * s, 0, 0]); c2d.fill(); }
        else c2d.fillRect(x, y, w, 3 * s);
        const cx = x + w / 2, tipY = y + h;
        c2d.beginPath();
        c2d.moveTo(cx - 6 * s, tipY); c2d.lineTo(cx + 6 * s, tipY); c2d.lineTo(cx, tipY + 8 * s); c2d.closePath();
        c2d.fill();
        // Name reading bottom-to-top, as the CSS writing-mode does.
        c2d.fillStyle = '#e2e8f0';
        c2d.font = `600 ${Math.max(8, Math.round(9 * s * 10) / 10)}px system-ui, sans-serif`;
        c2d.textAlign = 'center'; c2d.textBaseline = 'middle';
        c2d.save();
        c2d.translate(cx, y + h / 2); c2d.rotate(-Math.PI / 2);
        c2d.fillText(name, 0, 0, Math.max(10, h - 12 * s));
        c2d.restore();
        c2d.restore();
      } catch (_) {}
    };
    // Metrics line under the focused marker (the replay focus HUD): it lives
    // in the marker DOM, so like the name tag it never reaches the WebGL
    // canvas capture - redraw it at its real rect through the same crop map.
    const drawFocusHud = () => {
      try {
        if (!ctx.replayFollowAddress()) return;
        const lineEl = document.querySelector('.ogn-3d-dom-marker.focused .focus-hud .hud-line');
        const markerEl = document.querySelector('.ogn-3d-dom-marker.focused');
        const { s, ox, oy, cRect } = cssScale();
        if (!lineEl || !cRect) return;
        const text = (lineEl.textContent || '').trim();
        if (!text || text === '—') return;
        let lr = lineEl.getBoundingClientRect();
        if (!(lr.width > 0 && lr.height > 0)) {
          // Same unlaid-out-label case as the name tag: hang the line under the
          // marker box.
          const mr = markerEl?.getBoundingClientRect();
          if (!(mr && mr.width > 0 && mr.height > 0)) return;
          const tw = Math.max(60, Math.min(280, text.length * 6.4 + 8));
          lr = { left: mr.left + mr.width / 2 - tw / 2, top: mr.bottom + 4, width: tw, height: 14 };
        }
        const w = Math.max(2, lr.width * s), h = Math.max(2, lr.height * s);
        const x = (lr.left - cRect.left) * s + ox;
        const y = (lr.top - cRect.top) * s + oy;
        if (x + w < 0 || x > outW || y + h < 0 || y > outH) return;
        c2d.save();
        c2d.globalAlpha = 0.72;
        c2d.fillStyle = ctx.THEME.panel;
        c2d.beginPath();
        if (c2d.roundRect) c2d.roundRect(x, y, w, h, 3 * s); else c2d.rect(x, y, w, h);
        c2d.fill();
        c2d.globalAlpha = 1;
        c2d.fillStyle = '#cbd5e1';
        c2d.font = `600 ${Math.max(8, Math.round(10 * s * 10) / 10)}px system-ui, sans-serif`;
        c2d.textAlign = 'center'; c2d.textBaseline = 'middle';
        c2d.fillText(text, x + w / 2, y + h / 2, Math.max(10, w - 6 * s));
        c2d.restore();
      } catch (_) {}
    };
    // Watch HUD, only while it is actually on screen.
    const drawHud = () => {
      try {
        const el = $('watchHud');
        if (!el || el.hidden || ctx.watchHudCollapsed()) return;
        const rect = el.getBoundingClientRect?.();
        const { s, ox, oy, cRect } = cssScale();
        if (!rect || !cRect || !rect.width || !rect.height) return;
        const rows = [...el.querySelectorAll('.hud-row')].map(r => {
          const k = r.querySelector('.hud-k')?.textContent?.trim() || '';
          if (k === 'FPS') return null;
          const v = (r.querySelector('.hud-hdg-wrap') || r.lastElementChild)?.textContent?.trim() || '';
          return [k, v.replace(/[➤▲▼]/g, '').trim()];
        }).filter((row) => row && row[0] && row[1] && row[1] !== '--');
        if (!rows.length) return;
        const pad = 8 * s, lh = 15 * s, keyW = 36 * s;
        const textW = Math.max(0, ...rows.map(([, v]) => keyW + v.length * 6.4 * s));
        const w = Math.max(120 * s, pad * 2 + textW), h = pad * 2 + rows.length * lh;
        // Clamped into the output: with a cropped frame the panel's CSS corner
        // can fall outside, but the HUD is information and stays visible.
        const x = Math.max(0, Math.min(outW - w, (rect.left - cRect.left) * s + ox));
        const y = Math.max(0, Math.min(outH - h, (rect.top - cRect.top) * s + oy));
        c2d.save();
        c2d.fillStyle = 'rgba(10,20,30,.72)';
        c2d.strokeStyle = 'rgba(87,211,176,.35)';
        c2d.lineWidth = Math.max(1, s);
        c2d.beginPath();
        if (c2d.roundRect) c2d.roundRect(x, y, w, h, 5 * s); else c2d.rect(x, y, w, h);
        c2d.fill(); c2d.stroke();
        c2d.textBaseline = 'top';
        rows.forEach(([k, v], i) => {
          const ry = y + pad + i * lh;
          c2d.font = `600 ${Math.max(9, Math.round(11 * s))}px system-ui, sans-serif`;
          c2d.fillStyle = '#8fa6b8';
          c2d.fillText(k, x + pad, ry);
          c2d.fillStyle = '#e2e8f0';
          c2d.fillText(v, x + pad + keyW, ry);
        });
        c2d.restore();
      } catch (_) {}
    };
    // Comp replay top-10 panel, when visible on screen.
    const drawTop10 = () => {
      try {
        const el = $('compReplayTop10');
        if (!el || el.hidden) return;
        const rect = el.getBoundingClientRect?.();
        const { s, ox, oy, cRect } = cssScale();
        if (!rect || !cRect || rect.width < 10 || rect.height < 10) return;
        const w = rect.width * s, h = rect.height * s;
        const x = Math.max(0, Math.min(outW - w, (rect.left - cRect.left) * s + ox));
        const y = Math.max(0, Math.min(outH - h, (rect.top - cRect.top) * s + oy));
        const padX = 8 * s;
        c2d.save();
        c2d.fillStyle = 'rgba(15,23,42,.62)';
        c2d.strokeStyle = 'rgba(148,163,184,.35)';
        c2d.lineWidth = Math.max(1, s);
        c2d.beginPath();
        if (c2d.roundRect) c2d.roundRect(x, y, w, h, 9 * s); else c2d.rect(x, y, w, h);
        c2d.fill(); c2d.stroke();
        c2d.font = `800 ${Math.max(8, Math.round(10 * s))}px system-ui, sans-serif`;
        c2d.fillStyle = '#ffb300';
        c2d.textBaseline = 'top';
        c2d.textAlign = 'left';
        c2d.fillText('TOP 10', x + padX, y + 6 * s);
        const unit = ($('compTop10Unit')?.textContent || 'km').trim();
        c2d.font = `700 ${Math.max(8, Math.round(10 * s))}px system-ui, sans-serif`;
        c2d.fillStyle = '#cbd5e1';
        c2d.textAlign = 'right';
        c2d.fillText(unit, x + w - padX, y + 6 * s);
        c2d.textAlign = 'left';
        const rows = [...el.querySelectorAll('.comp-top10-row')];
        const rowH = 14.85 * s;
        let ry = y + 24 * s;
        const maxRy = y + h - 4 * s;
        for (let i = 0; i < rows.length && ry + rowH <= maxRy + 1; i++) {
          const row = rows[i];
          const rank = row.querySelector('.comp-top10-rank')?.textContent?.trim() || String(i + 1);
          const name = row.querySelector('.comp-top10-name')?.textContent?.trim() || '';
          const km = row.querySelector('.comp-top10-km')?.textContent?.trim() || '';
          c2d.font = `800 ${Math.max(8, Math.round(11 * s))}px system-ui, sans-serif`;
          c2d.fillStyle = '#57d3b0';
          c2d.fillText(rank, x + padX, ry);
          c2d.font = `400 ${Math.max(8, Math.round(11 * s))}px system-ui, sans-serif`;
          c2d.fillStyle = '#e2e8f0';
          const nameX = x + padX + 20 * s;
          const kmW = km ? (c2d.font = `400 ${Math.max(8, Math.round(11 * s))}px system-ui, sans-serif`, c2d.measureText(km).width) : 0;
          const nameMax = Math.max(10, w - padX - 20 * s - kmW - 10 * s);
          let nameDraw = name;
          while (nameDraw.length > 1 && c2d.measureText(nameDraw).width > nameMax) nameDraw = nameDraw.slice(0, -1);
          if (nameDraw !== name && nameDraw.length > 1) nameDraw = nameDraw.slice(0, -1) + '…';
          c2d.fillText(nameDraw, nameX, ry);
          if (km) {
            c2d.fillStyle = '#cbd5e1';
            c2d.textAlign = 'right';
            c2d.fillText(km, x + w - padX, ry);
            c2d.textAlign = 'left';
          }
          ry += rowH;
        }
        c2d.restore();
      } catch (_) {}
    };
    // Terrain profile panel, only while it is on screen.
    const drawProfile = () => {
      try {
        const panel = $('profilePanel');
        const g = ctx.profileGeom();
        if (!panel || panel.hidden || ctx.profileCollapsed() || !g) return;
        const rect = panel.getBoundingClientRect?.();
        const { s, ox, oy, cRect } = cssScale();
        if (!rect || !cRect || !rect.width || !rect.height) return;
        const w = rect.width * s, h = rect.height * s;
        const x = Math.max(0, Math.min(outW - w, (rect.left - cRect.left) * s + ox));
        const y = Math.max(0, Math.min(outH - h, (rect.top - cRect.top) * s + oy));
        const padX = 8 * s, padTop = 7 * s, padBottom = 7 * s;
        const plotW = Math.max(10, w - padX * 2), plotH = Math.max(10, h - padTop - padBottom);
        const span = Math.max(1, Number(g.span) || 1);
        const terrain = Array.isArray(g.terrain) ? g.terrain : [];
        c2d.save();
        c2d.fillStyle = 'rgba(10,20,30,.78)';
        c2d.fillRect(x, y, w, h);
        const pts = [];
        terrain.forEach((alt, i) => {
          if (!Number.isFinite(alt)) return;
          pts.push([
            x + padX + (i / Math.max(1, terrain.length - 1)) * plotW,
            y + padTop + (1 - (alt - g.min) / span) * plotH,
          ]);
        });
        if (pts.length > 1) {
          const baseY = y + padTop + plotH;
          c2d.beginPath();
          c2d.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) c2d.lineTo(pts[i][0], pts[i][1]);
          c2d.lineTo(pts[pts.length - 1][0], baseY);
          c2d.lineTo(pts[0][0], baseY);
          c2d.closePath();
          c2d.fillStyle = 'rgba(87,211,176,.20)';
          c2d.fill();
          c2d.beginPath();
          c2d.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) c2d.lineTo(pts[i][0], pts[i][1]);
          c2d.strokeStyle = '#57d3b0';
          c2d.lineWidth = Math.max(1, 1.2 * s);
          c2d.stroke();
        }
        c2d.restore();
      } catch (_) {}
    };
    return { drawTag, drawFocusHud, drawHud, drawTop10, drawProfile };
  };
  // Manual interactive capture: realtime recording of the map while the user
  // drives playback and camera freely (any 3D camera). Clicking the button
  // again stops and saves; replay exit or leaving 3D view auto-stops+saves.
  let manualRec = null, manualTimer = null, manualWakeLock = null, manualChunks = null,
    manualStopped = null, manualMime = null, manualStartedAt = 0, manualStartTs = 0, manualPrevRatio = null,
    manualRatioUsed = 1, manualOnRender = null, manualStream = null,
    manualStarting = false, manualStartCancel = false,
    manualMediabunny = null, manualUseMediabunny = false,
    manualWasCine = null, manualWasChase = false, manualWasFpv = false,
    manualComp = null, captureLastFrameTs = 0, captureAddPending = false, manualCaptureStartPerf = 0, manualDisk = null, manualMrWrite = null, manualMrDiskFailed = false,
    manualQuality = 'standard',
    manualCaptureTimer = null,
    manualPaused = false,
    manualVisibilityHandler = null;
  // Shared by startManual (prep aborts) and stopManual (capture end). Was
  // defined inside startManual only, so stopManual's calls threw before download.
  const restoreBtn = () => { btn.disabled = false; btn.classList.remove('recording'); btn.setAttribute('aria-pressed', 'false'); btn.textContent = ''; try { document.querySelector('.export-overlay')?.remove(); } catch (_) {} };
  // Disk-backed export targets: long exports stream to a file instead of
  // accumulating the whole MP4 in RAM (BufferTarget). Picker files (Chromium
  // File System Access) are written directly; OPFS files are downloaded from
  // disk at the end. cleanupDiskFile removes/truncates partial files.
  const exportFileName = (ext) => `replay-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
  const acquireOpfsDisk = async (ext) => {
    try {
      if (!navigator.storage?.getDirectory) return null;
      try {
        const est = await navigator.storage.estimate?.();
        if (est && est.quota > 0 && est.usage > est.quota * 0.9) return null;
      } catch (_) {}
      const root = await navigator.storage.getDirectory();
      const fileName = exportFileName(ext);
      const handle = await root.getFileHandle(fileName, { create: true });
      const writable = await handle.createWritable();
      return { kind: 'opfs', handle, fileName, writable, root };
    } catch (_) { return null; }
  };
  const cleanupDiskFile = async (disk) => {
    if (!disk) return;
    try { if (disk.writable?.abort) await disk.writable.abort(); } catch (_) {}
    try {
      if (disk.kind === 'opfs' && disk.root && disk.fileName) await disk.root.removeEntry(disk.fileName);
      else if (disk.kind === 'picker' && disk.handle) { const w = await disk.handle.createWritable(); await w.close(); }
    } catch (_) {}
  };
  const downloadDiskFile = (disk, file) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url; a.download = disk.fileName;
    document.body.appendChild(a); a.click(); a.remove();
    // Long downloads stream from disk; keep the URL (and OPFS entry) until
    // the browser has had ample time to read the file.
    setTimeout(() => {
      URL.revokeObjectURL(url);
      if (disk.kind === 'opfs' && disk.root) disk.root.removeEntry(disk.fileName).catch(() => {});
    }, 60000);
  };
  const restoreCameraMode = () => {
    if (manualWasFpv && ctx.setReplayFpv) { try { ctx.setReplayFpv(true); } catch (_) {} }
    else if (ctx.setReplayChase) { try { ctx.setReplayChase(manualWasChase); } catch (_) {} }
    manualWasFpv = false; manualWasChase = false;
    if (manualWasCine !== null) {
      if (ctx.setCinematicEnabled) { try { ctx.setCinematicEnabled(manualWasCine); } catch (_) {} }
      else {
        if (ctx.setCinematicMode) { try { ctx.setCinematicMode(manualWasCine); } catch (_) {} }
        if (manualWasCine === false && ctx.cineResetDirector) { try { ctx.cineResetDirector(); } catch (_) {} }
      }
    }
    manualWasCine = null;
  };
  // Shared capture teardown + success announcement for both recorder paths.
  const finishCaptureUI = () => {
    try { manualStream?.getTracks?.().forEach(t => t.stop()); } catch (_) {}
    manualStream = null;
    btn.classList.remove('recording'); btn.setAttribute('aria-pressed', 'false'); btn.textContent = '';
    try { manualWakeLock?.release?.(); } catch (_) {}
    manualWakeLock = null;
    if (manualPrevRatio != null && manualPrevRatio !== manualRatioUsed) { try { ctx.map3d().setPixelRatio(manualPrevRatio); } catch (_) {} }
    manualPrevRatio = null;
    restoreCameraMode();
    restoreBtn();
  };
  const captureThumbnail = () => {
    try { return manualComp?.toDataURL('image/jpeg', 0.7) || null; } catch (_) { return null; }
  };
  const announceExported = (thumbUrl, startedAt, savedWhere) => {
    const secs = Math.round((Date.now() - startedAt) / 1000);
    ctx.showToast(`\u2713 Replay video exported (${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}) \u2014 saved to ${savedWhere}.`, 4000);
    try { localStorage.removeItem('ogn_export_state'); } catch (_) {}
    if (thumbUrl) {
      const toastEl = document.getElementById('appToast');
      if (toastEl) {
        const img = document.createElement('img');
        img.src = thumbUrl;
        img.style.cssText = 'display:block;margin-top:6px;width:120px;height:auto;border-radius:6px;';
        toastEl.appendChild(img);
      }
    }
    haptic([100, 50, 100, 50, 200]);
    playCompletionChime();
    try {
      const hist = JSON.parse(localStorage.getItem('ogn_export_history') || '[]');
      hist.unshift({ ts: Date.now(), dur: secs, length: 'manual', size: `${manualComp?.width || exportSizeForViewport().w}x${manualComp?.height || exportSizeForViewport().h}`, thumb: thumbUrl });
      localStorage.setItem('ogn_export_history', JSON.stringify(hist.slice(0, 20)));
    } catch (_) {}
  };
  const stopManual = async (save) => {
    manualStarting = false; manualStartCancel = false;
    if (!manualRec && !manualCaptureTimer) return;
    const rec = manualRec; manualRec = null;
    if (manualTimer) { clearInterval(manualTimer); manualTimer = null; }
    if (manualCaptureTimer) { clearInterval(manualCaptureTimer); manualCaptureTimer = null; }
    if (manualVisibilityHandler) { document.removeEventListener('visibilitychange', manualVisibilityHandler); manualVisibilityHandler = null; }
    if (manualOnRender) { try { ctx.map3d().off('render', manualOnRender); } catch (_) {} manualOnRender = null; }
    try { import('./s3d-map.js').then(m => m.s3dCancelExportCorridor?.()).catch(() => {}); } catch (_) {}
  window.removeEventListener('beforeunload', exportBeforeUnload);
    const chunks = manualChunks || [], mimeUsed = manualMime, startedAt = manualStartedAt, startTs = manualStartTs;
    const mbData = manualMediabunny;
    manualMediabunny = null;
    manualUseMediabunny = false;
    if (mbData) {
      // Mediabunny path: synthesize vario audio for the spans where the
      // live beeper was on (incl. slow-mo-forced strong climbs at any
      // selected speed), close source, finalize, download
      if (mbData.audioSource && mbData.climbData?.some(varioSampleAudible)) {
        try {
          const audioBuffer = await synthesizeVarioAudio(mbData.climbData, manualStartedAt);
          if (audioBuffer) await mbData.audioSource.add(audioBuffer);
          mbData.audioSource.close();
        } catch (e) { console.warn('Vario audio synthesis failed:', e); }
      } else if (mbData.audioSource) {
        try { mbData.audioSource.close(); } catch (_) {}
      }
      try { mbData.videoSource.close(); } catch (_) {}
      const disk = mbData.disk || manualDisk || null;
      manualDisk = null;
      let finalizeOk = true;
      try { await mbData.output.finalize(); } catch (e) { finalizeOk = false; console.warn('Mediabunny finalize failed:', e); }
      if (!finalizeOk) { try { mbData.output.cancel?.(); } catch (_) {} }
      let diskFile = null;
      if (finalizeOk && disk?.kind === 'opfs') { try { diskFile = await disk.handle.getFile(); } catch (_) {} }
      finishCaptureUI();
      const thumbUrl = captureThumbnail();
      let exported = false;
      let savedWhere = 'Downloads';
      if (save && finalizeOk) {
        if (disk?.kind === 'picker') { exported = true; savedWhere = `file \u201c${disk.fileName}\u201d`; }
        else if (disk?.kind === 'opfs' && diskFile?.size > 0) { downloadDiskFile(disk, diskFile); exported = true; }
        else if (!disk && mbData.target.buffer) {
          const blob = new Blob([mbData.target.buffer], { type: mbData.format.mimeType });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url; a.download = `replay-${new Date(startedAt).toISOString().replace(/[:.]/g, '-')}.${mbData.format.mimeType.includes('mp4') ? 'mp4' : 'webm'}`;
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 10000);
          exported = true;
        }
      }
      if (exported) announceExported(thumbUrl, startedAt, savedWhere);
      else {
        if (disk) void cleanupDiskFile(disk);
        if (save) ctx.showToast('No video captured.', 3400);
      }
      return;
    }
    // MediaRecorder path
    try { if (rec.state !== 'inactive') rec.stop(); } catch (_) {}
    try { await manualStopped; } catch (_) {}
    const mrDisk = manualDisk; manualDisk = null;
    try { await manualMrWrite; } catch (_) {}
    manualMrWrite = null;
    if (mrDisk?.writable) { try { await mrDisk.writable.close(); } catch (_) {} }
    let mrFile = null;
    if (mrDisk?.kind === 'opfs' && !manualMrDiskFailed) { try { mrFile = await mrDisk.handle.getFile(); } catch (_) {} }
    manualMrDiskFailed = false;
    finishCaptureUI();
    const thumbUrl = captureThumbnail();
    let exported = false;
    let savedWhere = 'Downloads';
    if (save && mrFile?.size > 0) { downloadDiskFile(mrDisk, mrFile); exported = true; }
    else if (save && chunks.length) { downloadChunks(chunks, mimeUsed, startTs); exported = true; }
    if (exported) announceExported(thumbUrl, startedAt, savedWhere);
    else {
      if (mrDisk) void cleanupDiskFile(mrDisk);
      if (save) ctx.showToast('No video captured - start playback so the map draws frames, then record again.', 3400);
    }
  };
  // Median rAF interval over `ms` of normal rendering, used to decide whether
  // the raised export ratio is affordable. Ticks are timeout-bounded so a
  // hidden tab (no rAF) measures as "no data" (0) instead of hanging.
  const manualFrameMedianMs = async (ms) => {
    const t0 = performance.now();
    const deltas = [];
    let last = t0;
    while (!manualStartCancel && performance.now() - t0 < ms) {
      await new Promise(res => {
        const id = requestAnimationFrame(res);
        setTimeout(() => { cancelAnimationFrame(id); res(); }, 300);
      });
      const t = performance.now();
      // Skip the first stretch: the ratio change resizes the canvas and its
      // render churn is not the steady-state per-frame cost.
      if (t - t0 > 400) deltas.push(t - last);
      last = t;
    }
    if (!deltas.length) return 0;
    deltas.sort((a, b) => a - b);
    return deltas[Math.floor(deltas.length / 2)];
  };
  const startManual = async (canvas, mime, quality = localStorage.getItem(EXPORT_QUALITY_KEY) || 'standard', captureOpts = {}) => {
    manualStarting = true; manualStartCancel = false;
    btn.disabled = true;
    btn.textContent = '⏳ Loading...';

    // Activate playback first if paused, then pause for prep below:
    // recording should capture a playing replay, and wasPlaying (which
    // drives resume after prep) must see the just-activated playback.
    if (ctx.replayRafId?.() === null && ctx.startReplayPlayback) { try { ctx.startReplayPlayback(); } catch (_) {} }
    const wasPlaying = ctx.replayRafId?.() !== null;
    if (ctx.stopReplayPlayback) { try { ctx.stopReplayPlayback(); } catch (_) {} }

    // --- Overlay ---
    const overlay = document.createElement('div');
    overlay.className = 'export-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(10,15,25,.92);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;font-family:system-ui,sans-serif;color:#e2e8f0;pointer-events:auto;touch-action:manipulation;';
    const title = document.createElement('div');
    title.textContent = 'Preparing export…';
    title.style.cssText = 'font-size:18px;font-weight:700;';
    overlay.appendChild(title);
    const sub = document.createElement('div');
    sub.textContent = 'Pausing replay and pre-warming tiles';
    sub.style.cssText = 'font-size:13px;opacity:.7;';
    overlay.appendChild(sub);
    const progWrap = document.createElement('div');
    progWrap.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:20px;background:rgba(15,23,42,.92);border:1px solid #334155;font:12px system-ui;color:#e2e8f0;white-space:nowrap;';
    const progBar = document.createElement('div');
    progBar.style.cssText = 'width:120px;height:6px;border-radius:3px;background:#1e293b;overflow:hidden;position:relative;';
    const progFill = document.createElement('div');
    progFill.style.cssText = 'height:100%;width:0%;background:#57d3b0;border-radius:3px;transition:width .15s linear;';
    progBar.appendChild(progFill);
    progWrap.appendChild(progBar);
    // No text on progress bar — stats shown in statsEl below.
    overlay.appendChild(progWrap);
    const statsEl = document.createElement('div');
    statsEl.style.cssText = 'font-size:12px;opacity:.85;min-height:18px;text-align:center;max-width:280px;';
    statsEl.textContent = '';
    overlay.appendChild(statsEl);
    document.body.appendChild(overlay);

    // --- Options (shown immediately) ---
    const optsDiv = document.createElement('div');
    optsDiv.style.cssText = 'display:flex;flex-direction:column;gap:12px;width:280px;max-width:calc(100vw - 32px);';

    const makeRow = (label, options, savedKey, defaultVal) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
      const lbl = document.createElement('div');
      lbl.textContent = label;
      lbl.style.cssText = 'font-size:12px;opacity:.7;';
      row.appendChild(lbl);
      const btns = document.createElement('div');
      btns.style.cssText = 'display:flex;gap:4px;';
      let val = localStorage.getItem(savedKey) || defaultVal;
      for (const [v, l] of options) {
        const b = document.createElement('button');
        b.textContent = l;
        b.style.cssText = 'flex:1;padding:6px;border:1px solid #334155;background:' + (v === val ? '#334155' : '#0f172a') + ';color:#e2e8f0;border-radius:4px;cursor:pointer;font-size:12px;';
        b.onclick = () => { val = v; localStorage.setItem(savedKey, v); btns.querySelectorAll('button').forEach(x => x.style.background = '#0f172a'); b.style.background = '#334155'; };
        btns.appendChild(b);
      }
      row.appendChild(btns);
      return { row, getVal: () => val };
    };

    const resOpt = makeRow('Resolution', [['720', '720p'], ['1080', '1080p']], 'ogn_export_res', '1080');
    const oriOpt = makeRow('Orientation', [['auto', 'Auto'], ['landscape', 'Landscape'], ['portrait', 'Portrait']], 'ogn_export_ori', 'auto');
    const qualOpt = makeRow('Quality', [['draft', 'Draft'], ['standard', 'Standard'], ['high', 'High']], EXPORT_QUALITY_KEY, 'standard');
    optsDiv.appendChild(resOpt.row);
    optsDiv.appendChild(oriOpt.row);
    optsDiv.appendChild(qualOpt.row);
    overlay.appendChild(optsDiv);

    // Start / Cancel buttons
    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:8px;margin-top:8px;';
    const startBtn = document.createElement('button');
    startBtn.textContent = 'Start Export';
    startBtn.style.cssText = 'padding:10px 24px;border:0;background:#57d3b0;color:#0f172a;border-radius:6px;cursor:pointer;font-size:14px;font-weight:700;pointer-events:auto;touch-action:manipulation;';
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.cssText = 'padding:10px 24px;border:1px solid #334155;background:transparent;color:#e2e8f0;border-radius:6px;cursor:pointer;font-size:14px;pointer-events:auto;touch-action:manipulation;';
    btnRow.appendChild(startBtn);
    btnRow.appendChild(cancelBtn);
    overlay.appendChild(btnRow);

    // --- Start prefetch + Mediabunny download immediately (background) ---

    // Prefetch points: the focused track, or (IGC, unfocused/multi-track)
    // every visible IGC track merged in content-time order so tour subjects
    // on other tracks get their corridor warmed too (cap still applies).
    const exportPrefetchPoints = () => {
      const focus = ctx.replayTrackPoints?.();
      if (focus?.length > 1) return focus;
      try {
        const tracks = ctx.igcTracks?.();
        if (tracks?.size) {
          const all = [];
          for (const t of tracks.values()) if (t?.points?.length) all.push(...t.points);
          if (all.length > 1) {
            all.sort((a, b) => (trackPointTsMs(a) ?? 0) - (trackPointTsMs(b) ?? 0));
            return all;
          }
        }
      } catch (_) {}
      return focus;
    };

    let tilesReady = false;
    let mbReady = false;
    let mb = null;
    let tileStats = '';

    let tilesStatsText = null; // null = pending; string once tiles phase resolves
    let encoderStatsText = null;
    const renderStats = () => {
      const parts = [];
      if (tilesStatsText !== null) parts.push(tilesStatsText);
      if (encoderStatsText !== null) parts.push(encoderStatsText);
      statsEl.textContent = parts.join('  ');
    };

    (async () => {
      try {
        const pts = exportPrefetchPoints();
        if (pts && pts.length > 1) {
          const m = await import('./s3d-map.js');
          if (typeof m.s3dPrefetchExportCorridor === 'function') m.s3dPrefetchExportCorridor(pts);
          const t0 = Date.now();
          while (!manualStartCancel && Date.now() - t0 < 10000) {
            await new Promise(r => setTimeout(r, 200));
            const dbg = m.s3dExportDebugState ? m.s3dExportDebugState() : null;
            let demDone = 0, demTotal = 0;
            if (dbg?.buckets) { for (const b of dbg.buckets) { demDone += b.demDone || 0; demTotal += b.demTotal || 0; } }
            const tilePct = demTotal > 0 ? Math.round((demDone / demTotal) * 45) : 0;
            const timePct = Math.min(45, Math.round((Date.now() - t0) / 1500 * 45));
            progFill.style.width = Math.max(timePct, tilePct) + '%';
            const jobsComplete = dbg?.jobs?.total > 0 && dbg.jobs.done >= dbg.jobs.total;
            if ((m.s3dExportTilesReady && m.s3dExportTilesReady(pts)) || jobsComplete) { tilesReady = true; break; }
          }
          if (manualStartCancel) { tilesReady = true; return; }
          tilesReady = true;
          progFill.style.width = mbReady ? '100%' : '50%';
          const dbg2 = m.s3dExportDebugState ? m.s3dExportDebugState() : null;
          let dd = 0, dt = 0;
          if (dbg2?.buckets) { for (const b of dbg2.buckets) { dd += b.demDone || 0; dt += b.demTotal || 0; } }
          tileStats = dt > 0 ? `(${dd}/${dt} DEM)` : '';
          tilesStatsText = '✓ Tiles ready ' + (dt > 0 ? `${dd}/${dt} DEM` : '');
          renderStats();
        } else {
          tilesReady = true;
          progFill.style.width = mbReady ? '100%' : '50%';
          tileStats = '(no track)';
          tilesStatsText = '✓ Tiles ready (no track)';
          renderStats();
        }
      } catch (e) { console.warn('Prefetch failed:', e); tilesReady = true; progFill.style.width = mbReady ? '100%' : '50%'; tileStats = '(error)'; tilesStatsText = '✗ Tiles ready (error)'; if (!manualStartCancel) renderStats(); }
    })();

    (async () => {
      try {
        mb = await import('https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/+esm');
        encoderStatsText = '✓ Encoder ready';
      }
      catch (e) {
        try {
          mb = await import('./mediabunny-1.66.8.js');
          encoderStatsText = '✓ Encoder ready';
        }
        catch (e2) { console.warn('Mediabunny failed:', e2); encoderStatsText = '✗ Encoder failed'; }
      }
      progFill.style.width = tilesReady ? '100%' : '50%';
      if (!manualStartCancel) renderStats();
      mbReady = true;
    })();

    // Wait for user to click Start. Cancel stays wired after Start so it can
    // abort the prep phase below (manualStartCancel is polled in every wait).
    const shouldStart = await new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 120000);
      startBtn.onclick = (e) => { if (e) { e.preventDefault(); e.stopPropagation(); } clearTimeout(timer); resolve(true); };
      cancelBtn.onclick = (e) => { if (e) { e.preventDefault(); e.stopPropagation(); } clearTimeout(timer); manualStartCancel = true; resolve(false); };
    });
    if (!shouldStart) {
      overlay.remove();
      try { import('./s3d-map.js').then(m => m.s3dCancelExportCorridor?.()).catch(() => {}); } catch (_) {}
      if (wasPlaying && ctx.startReplayPlayback) { try { ctx.startReplayPlayback(); } catch (_) {} }
      manualStarting = false;
      manualStartCancel = false;
      restoreBtn();
      try { localStorage.removeItem('ogn_export_state'); } catch (_) {}
      return;
    }

    // Save-file picker first (Chromium): must run inside the Start click's
    // user activation, before any long awaits. Aborting the picker aborts
    // the export; other failures fall back to OPFS/in-memory below. The
    // handle is only opened (truncating) once Mediabunny setup succeeds.
    let pickedFileHandle = null;
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        pickedFileHandle = await window.showSaveFilePicker({
          suggestedName: exportFileName('mp4'),
          types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
        });
      } catch (e) {
        if (e?.name === 'AbortError') {
          overlay.remove();
          try { import('./s3d-map.js').then(m => m.s3dCancelExportCorridor?.()).catch(() => {}); } catch (_) {}
          if (wasPlaying && ctx.startReplayPlayback) { try { ctx.startReplayPlayback(); } catch (_) {} }
          manualStarting = false;
          restoreBtn();
          return;
        }
        console.warn('Save picker unavailable, using fallback target:', e);
        pickedFileHandle = null;
      }
    }

    // Apply selected options
    const selRes = resOpt.getVal();
    const selOri = oriOpt.getVal();
    const selQual = qualOpt.getVal();
    localStorage.setItem('ogn_export_res', selRes);
    localStorage.setItem('ogn_export_ori', selOri);
    localStorage.setItem(EXPORT_QUALITY_KEY, selQual);

    // Wait for prefetch + Mediabunny to complete (Cancel stays visible)
    optsDiv.style.display = 'none';
    startBtn.style.display = 'none';
    progWrap.style.display = 'flex';
    title.textContent = 'Preparing export…';
    const maxWait = 30000;
    const t0 = Date.now();
    while (!manualStartCancel && (!tilesReady || !mbReady) && Date.now() - t0 < maxWait) {
      await new Promise(r => setTimeout(r, 200));
      const pct = Math.round(((tilesReady ? 50 : 0) + (mbReady ? 50 : 0)));
      progFill.style.width = pct + '%';
    }
    if (manualStartCancel) {
      overlay.remove();
      try { import('./s3d-map.js').then(m => m.s3dCancelExportCorridor?.()).catch(() => {}); } catch (_) {}
      if (wasPlaying && ctx.startReplayPlayback) { try { ctx.startReplayPlayback(); } catch (_) {} }
      manualStarting = false;
      manualStartCancel = false;
      restoreBtn();
      return;
    }
    progFill.style.width = '100%';
    if (!statsEl.textContent) {
      if (tilesStatsText === null) tilesStatsText = '\u2713 Tiles ready ' + tileStats;
      if (encoderStatsText === null) encoderStatsText = mb ? '\u2713 Encoder ready' : '\u2717 Encoder failed';
      renderStats();
    }

    // Resume playback. Snapshot the playhead first: sampling/setup below
    // run with playback live (needed to measure frame rate), and at 50x a
    // few seconds of setup is minutes of content - possibly past the end.
    const captureAnchorTs = ctx.replayTsMs?.();
    // Playback runs during sampling/codec setup (needed to measure); rewind
    // to the snapshot right before a capture timer starts so no content is
    // lost - at 50x even a second of setup is 50s of content.
    const rewindToCaptureAnchor = () => {
      if (!wasPlaying || captureAnchorTs == null || !ctx.seekReplayTo) return;
      if (Math.abs((ctx.replayTsMs?.() ?? 0) - captureAnchorTs) <= 250) return;
      try { ctx.stopReplayPlayback?.(); } catch (_) {}
      try { ctx.seekReplayTo(captureAnchorTs); } catch (_) {}
      try { ctx.startReplayPlayback?.(); } catch (_) {}
    };
    sub.textContent = 'Starting capture…';
    if (wasPlaying && ctx.startReplayPlayback) { try { ctx.startReplayPlayback(); } catch (_) {} }

    // Remove overlay (capture will show progress via button text)
    overlay.remove();

    // Update progress during capture


    // Apply options
    captureOpts.res = selRes;
    captureOpts.ori = selOri;
    quality = selQual;

    manualChunks = []; manualMime = mime; manualQuality = quality; manualStartTs = ctx.replayTsMs(); manualStartedAt = Date.now();
    try { manualPrevRatio = ctx.map3d().getPixelRatio?.(); } catch (_) { manualPrevRatio = null; }
    const restoreRatio = () => {
      if (manualPrevRatio != null && manualPrevRatio !== manualRatioUsed) { try { ctx.map3d().setPixelRatio(manualPrevRatio); } catch (_) {} }
      manualPrevRatio = null;
    };
    // Realtime capture only draws what the device can render, so this is the
    // export target capped at 2x (a phone needs ~2.8x CSS width for 1080):
    // sharper than the old forced 1x without promising stepped-path quality.
    manualRatioUsed = Math.max(1, Math.min(2, exportPixelRatio(canvas).ratio));
    if (manualRatioUsed !== manualPrevRatio) { try { ctx.map3d().setPixelRatio(manualRatioUsed); } catch (_) {} }
    let ratioReduced = false;
    // The raised ratio is only worth it if the device still renders it in
    // time: at 2x a weak GPU halves its frame rate and playback turns choppy
    // (measured 20 -> 10 fps on an Intel HD 530; the encoder itself costs
    // ~8%). Sample briefly at the target and fall back to the device's own
    // ratio when it cannot hold MANUAL_CAPTURE_MIN_FPS. Only meaningful while
    // the replay actually moves - an idle map renders nothing, so its frame
    // intervals say nothing about GPU headroom.
    if (manualPrevRatio != null && manualRatioUsed > manualPrevRatio && ctx.replayRafId() !== null) {
      const medMs = await manualFrameMedianMs(1200);
      if (manualStartCancel) { manualStarting = false; manualStartCancel = false; restoreRatio(); restoreBtn(); return; }
      if (medMs > 0 && medMs > 1000 / MANUAL_CAPTURE_MIN_FPS) {
        ratioReduced = true;
        manualRatioUsed = manualPrevRatio;
        try { ctx.map3d().setPixelRatio(manualRatioUsed); } catch (_) {}
      }
    }
    manualWakeLock = await requestWakeLock();
    let reachedCaptureEnd = () => false; // assigned after drawComposite below
    let requestCaptureFrame = () => {}; // assigned with captureTick below
    // Pause/resume on tab visibility change to prevent data loss.
    const onVisibility = () => {
      if (!manualRec) return;
      if (document.hidden) {
        manualPaused = true;
        if (manualCaptureTimer) { clearInterval(manualCaptureTimer); manualCaptureTimer = null; }
      } else {
        if (manualPaused) {
          manualPaused = false;
          manualCaptureTimer = setInterval(requestCaptureFrame, Math.round(1000 / EXPORT_TARGET_FPS));
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    manualVisibilityHandler = onVisibility;
    if (manualStartCancel) {
      manualStarting = false;
      try { manualWakeLock?.release?.(); } catch (_) {}
      manualWakeLock = null;
      restoreRatio();
      restoreBtn();
      try { localStorage.removeItem('ogn_export_state'); } catch (_) {}
      return;
    }
    // Auto-enable cinematic camera during export so shots frame the subject.
    manualWasCine = ctx.cinematicMode?.() ?? false;
    manualWasChase = ctx.replayChaseActive?.() ?? false;
    manualWasFpv = ctx.replayFpvActive?.() ?? false;
    if (!manualWasCine) {
      if (ctx.setCinematicEnabled) { try { ctx.setCinematicEnabled(true); } catch (_) {} }
      else if (ctx.setCinematicMode) { try { ctx.setCinematicMode(true); } catch (_) {} }
    }
    if (ctx.setReplayChase) { try { ctx.setReplayChase(true); } catch (_) {} }
    // Record what the screen shows: composite every painted map frame with
    // the DOM overlays that belong in the video. Frames are requested per
    // paint (captureStream(0) + requestFrame), so the file keeps the real
    // playback speed and a pause simply holds the last frame - a screen
    // recorder's timeline - and the UI buttons never enter it.
    // Orientation is read once, at start: the stream's size is fixed for the
    // recording, so rotating mid-capture keeps the starting format.
    // Apply capture options (resolution + orientation)
    const res = captureOpts.res === '720' ? 720 : 1080; // short side: true 720p/1080p
    const isPortrait = captureOpts.ori === 'portrait' || (captureOpts.ori === 'auto' && window.innerHeight > window.innerWidth);
    const longSide = Math.round(res * 16 / 9);
    const size = isPortrait ? { w: res, h: longSide } : { w: longSide, h: res };
    const comp = manualComp = document.createElement('canvas');
    comp.width = size.w;
    comp.height = size.h;
    const compCtx = comp.getContext('2d', { alpha: false });
    const cropRef = { sx: 0, sy: 0, sw: Math.max(1, canvas.width || 1), sh: Math.max(1, canvas.height || 1) };
    const overlays = exportOverlayPainter(compCtx, canvas, comp.width, comp.height, cropRef);
    let cachedRect = canvas.getBoundingClientRect?.();
    const drawComposite = () => {
      try {
        cachedRect = canvas.getBoundingClientRect?.();
        const cw = Math.max(1, canvas.width || 1), ch = Math.max(1, canvas.height || 1);
        const dpr = cachedRect && cachedRect.width ? cw / cachedRect.width : 1;
        const focus = ctx.focusScreenPoint?.();
        const crop = exportCropRect(cw, ch, comp.width, comp.height,
          focus && Number.isFinite(focus.x) ? focus.x * dpr : null,
          focus && Number.isFinite(focus.y) ? focus.y * dpr : null);
        cropRef.sx = crop.sx; cropRef.sy = crop.sy; cropRef.sw = crop.sw; cropRef.sh = crop.sh;
        compCtx.drawImage(canvas, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, comp.width, comp.height);
      } catch (_) { return false; }
      overlays.drawTag();
      overlays.drawFocusHud();
      overlays.drawHud();
      overlays.drawTop10();
      overlays.drawProfile();
      return true;
    };
    // End-of-track detection: crossing-based (not tolerance-based, which a
    // 50x playhead jumps straight over). End = last fix of the focused track
    // (first IGC track when unfocused), falling back to the replay window.
    // A wrap-to-window-start past the end also counts, since the playhead
    // never actually reaches >= end when it wraps.
    reachedCaptureEnd = (() => {
      let prevTs = null;
      let cachedEnd = null;
      let cachedDir = 1;
      const refresh = () => {
        cachedDir = ctx.replayDirection?.() ?? 1;
        let pts = ctx.replayTrackPoints?.();
        if (!pts?.length) { try { pts = ctx.igcTracks?.()?.values?.()?.next?.()?.value?.points; } catch (_) {} }
        if (pts?.length) {
          const end = trackPointTsMs(pts[pts.length - 1]);
          if (Number.isFinite(end)) { cachedEnd = end; return; }
        }
        const rw = ctx.replayWindow?.();
        if (rw) cachedEnd = cachedDir >= 0 ? rw.end : rw.start;
      };
      refresh();
      return (ts) => {
        refresh();
        if (!Number.isFinite(ts) || !Number.isFinite(cachedEnd)) return false;
        // Only fetch the window on a backward jump (wrap detection needs the
        // far edge; replayWindow() can scan IGC bounds and must stay off the
        // per-tick path).
        let wrapTs = null;
        const jumped = cachedDir >= 0
          ? (prevTs !== null && prevTs < cachedEnd && ts < prevTs)
          : (prevTs !== null && prevTs > cachedEnd && ts > prevTs);
        if (jumped) {
          const rw = ctx.replayWindow?.();
          wrapTs = rw ? (cachedDir >= 0 ? rw.start : rw.end) : null;
        }
        const reached = captureEndReached(prevTs, ts, cachedEnd, cachedDir, wrapTs);
        prevTs = ts;
        return reached;
      };
    })();

    // Render-event capture: frames are drawn from the WebGL canvas inside
    // MapLibre's render event (buffer still valid there, so the map needs no
    // preserveDrawingBuffer). Timers only request a frame + triggerRepaint;
    // the render handler consumes the request and composites exactly that
    // frame. stopManual unregisters the handler via manualOnRender.
    let captureRequested = false;
    let mrTrackRef = null;
    const captureTick = () => {
      if (reachedCaptureEnd(ctx.replayTsMs?.())) { stopManual(true); return; }
      if (manualMediabunny) {
        if (!drawComposite()) return;
        const now = performance.now();
        const tsSec = Math.max(0, (now - manualCaptureStartPerf) / 1000);
        const durSec = captureLastFrameTs > 0 ? Math.max(1 / 60, (now - captureLastFrameTs) / 1000) : 1 / EXPORT_TARGET_FPS;
        captureLastFrameTs = now;
        const climb = ctx.replayActive() ? (ctx.replayClimbAverage?.(ctx.replayTsMs?.(), 2000) ?? ctx.focusClimbRate?.()) : ctx.focusClimbRate?.();
        // Record the live vario state at this instant so the synthesized
        // track matches what was heard: replay vario (forced on by
        // cinematic slow-mo while it caps speed in strong climbs), its
        // sink toggle, the slow-mo factor and the selected speed.
        const inReplay = !!ctx.replayActive?.();
        const slomoFactor = Number(ctx.cineSlowmoFactor?.() || 0);
        // Slomo forces the replay vario on during strong climbs even when the
        // user's vario toggle is off; record it as audible so the exported
        // track carries those beeps. CineSlowmoChanged is not wired into
        // cineExtraCtx, so ctx.varioSoundOn may still read false here.
        manualMediabunny.climbData.push({
          tsSec,
          climb: Number.isFinite(climb) ? climb : 0,
          on: inReplay ? (!!ctx.varioSoundOn?.() || slomoFactor > 0) : !!ctx.hudVarioSoundOn?.(),
          sink: inReplay ? !!ctx.varioSoundSinkOn?.() : true,
          slomo: slomoFactor,
          speed: Number(ctx.replaySpeed?.() || 1),
        });
        // Backpressure: never queue encodes faster than the encoder drains.
        if (captureAddPending) return;
        captureAddPending = true;
        manualMediabunny.videoSource.add(tsSec, durSec)
          .catch(e => console.warn('CanvasSource.add failed:', e))
          .finally(() => { captureAddPending = false; });
      } else if (manualRec) {
        if (!drawComposite()) return;
        try { mrTrackRef?.requestFrame?.(); } catch (_) {}
      }
    };
    const onCaptureRender = () => {
      if (!captureRequested) return;
      captureRequested = false;
      captureTick();
    };
    manualOnRender = onCaptureRender;
    try { ctx.map3d()?.on('render', manualOnRender); } catch (_) {}
    requestCaptureFrame = () => {
      if (!manualMediabunny && !manualRec) return;
      captureRequested = true;
      try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
    };

    // Pre-warm tiles along the replay track corridor (best-effort, async).
    try {
      const pts = exportPrefetchPoints();
      if (pts && pts.length > 1) {
        const m = await import('./s3d-map.js');
        if (typeof m.s3dPrefetchExportCorridor === 'function') m.s3dPrefetchExportCorridor(pts);
      }
    } catch (_) {}

    // Try Mediabunny (WebCodecs) first for fast, high-quality capture with
    // explicit frame timestamps. Falls back to MediaRecorder if unavailable.
    // (mb already loaded during prep; reuse it)
    if (mb && typeof mb.CanvasSource === 'function') {
      manualUseMediabunny = true;
      let mbOutput = null;
      try {
        const { Output, Mp4OutputFormat, BufferTarget, StreamTarget, CanvasSource, Quality, getFirstEncodableVideoCodec } = mb;
        const format = new Mp4OutputFormat();
        const codec = await getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), {
          width: comp.width, height: comp.height,
        });
        if (!codec) throw new Error('No encodable video codec');
        // Stream to disk when possible (picker file, else OPFS); memory only
        // as fallback. Chunked mode bounds RAM to ~chunkSize + encoder queues.
        let target = null;
        let disk = null;
        if (pickedFileHandle && typeof StreamTarget === 'function') {
          try {
            const writable = await pickedFileHandle.createWritable();
            disk = { kind: 'picker', handle: pickedFileHandle, fileName: pickedFileHandle.name, writable };
            target = new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 });
          } catch (e) { console.warn('Picker disk target failed, falling back:', e); disk = null; target = null; }
        }
        if (!target && typeof StreamTarget === 'function') {
          disk = await acquireOpfsDisk('mp4');
          if (disk) {
            try { target = new StreamTarget(disk.writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }); }
            catch (e) { console.warn('OPFS disk target failed, falling back:', e); await cleanupDiskFile(disk); disk = null; }
          }
        }
        if (!target) { disk = null; target = new BufferTarget(); }
        manualDisk = disk;
        const output = mbOutput = new Output({ format, target });
        const q = EXPORT_QUALITY[quality] || EXPORT_QUALITY.standard;
        const videoSource = new CanvasSource(comp, { codec, quality: new Quality({ bitrate: q.bitrate }) });
        output.addVideoTrack(videoSource, { frameRate: EXPORT_TARGET_FPS });
        // Audio track for vario tones (synthesized after capture)
        let audioSource = null;
        try {
          const audioCodec = await mb.getFirstEncodableAudioCodec(output.format.getSupportedAudioCodecs(), { sampleRate: 44100, numberOfChannels: 1 });
          if (audioCodec) {
            audioSource = new mb.AudioBufferSource({ codec: audioCodec, quality: new mb.Quality({ bitrate: 64e3 }) });
            output.addAudioTrack(audioSource);
          }
        } catch (e) { console.warn('Audio setup failed (video-only):', e); }
        await output.start();
        const climbData = [];
        manualStartedAt = Date.now();
        manualCaptureStartPerf = performance.now();
        captureLastFrameTs = 0;
        captureAddPending = false;
        manualMediabunny = { output, videoSource, target, format, codec, climbData, audioSource, disk };
        rewindToCaptureAnchor();
        // Capture ticks are requested by this interval and consumed by the
        // render-event handler (captureTick) registered above.
        manualCaptureTimer = setInterval(requestCaptureFrame, Math.round(1000 / EXPORT_TARGET_FPS));
        manualMediabunny.climbData = climbData;
        manualRec = { state: 'recording' }; // placeholder for stopManual compatibility
      } catch (e) {
        console.warn('Mediabunny setup failed, falling back to MediaRecorder:', e);
        manualUseMediabunny = false;
        manualMediabunny = null;
        try { mbOutput?.cancel?.(); } catch (_) {}
        if (manualDisk) { await cleanupDiskFile(manualDisk); manualDisk = null; }
        restoreBtn();
      }
    }
    if (!manualUseMediabunny) {
      if (typeof MediaRecorder === 'undefined') {
        ctx.showToast('Video export is not supported in this browser (no WebCodecs or MediaRecorder).', 3200);
        manualStarting = false;
        restoreRatio();
        try { if (manualOnRender) ctx.map3d()?.off('render', manualOnRender); } catch (_) {}
        manualOnRender = null;
        restoreBtn();
        return;
      }
      // Fallback: MediaRecorder with captureStream. Chunks stream to an
      // OPFS file when available (append-only, in order); RAM only as fallback.
      const mrDisk = await acquireOpfsDisk(mime?.includes('mp4') ? 'mp4' : 'webm');
      manualDisk = mrDisk;
      manualMrDiskFailed = false;
      manualMrWrite = Promise.resolve();
      manualStartedAt = Date.now();
      manualCaptureStartPerf = performance.now();
      captureLastFrameTs = 0;
      manualStream = comp.captureStream(0);
      const track = manualStream.getVideoTracks()[0];
      mrTrackRef = track;
      rewindToCaptureAnchor();
      // rAF-independent: use setInterval for MediaRecorder too.
      manualCaptureTimer = setInterval(requestCaptureFrame, Math.round(1000 / EXPORT_TARGET_FPS));
      const manualBitrate = (EXPORT_QUALITY[quality] || EXPORT_QUALITY.standard).bitrate;
      try {
        manualRec = new MediaRecorder(manualStream, { mimeType: mime, videoBitsPerSecond: manualBitrate });
      } catch (e) {
        if (manualDisk) { await cleanupDiskFile(manualDisk); manualDisk = null; }
        try { if (manualOnRender) ctx.map3d()?.off('render', manualOnRender); } catch (_) {}
        manualOnRender = null;
        throw e;
      }
      manualChunks = [];
      manualRec.ondataavailable = e => {
        if (!e?.data?.size) return;
        if (mrDisk && !manualMrDiskFailed) {
          const chunk = e.data;
          manualMrWrite = manualMrWrite.then(() => mrDisk.writable.write(chunk)).catch(err => {
            console.warn('OPFS write failed; keeping remaining chunks in memory:', err);
            manualMrDiskFailed = true;
            manualChunks.push(chunk);
          });
        } else manualChunks.push(e.data);
      };
      manualStopped = new Promise(res => { manualRec.onstop = res; });
      manualRec.start(1000);
    }
    window.addEventListener('beforeunload', exportBeforeUnload);
    manualStarting = false;
    btn.disabled = false;
    btn.classList.add('recording'); btn.setAttribute('aria-pressed', 'true'); btn.textContent = '⏹ 0:00';
    // Save export state for resume after tab close
    try { localStorage.setItem('ogn_export_state', JSON.stringify({ startedAt: manualStartedAt, quality: manualQuality })); } catch (_) {}
    ctx.showToast(`Manual video capture started${ratioReduced ? ' (reduced resolution to keep playback smooth)' : ''} — drive playback/camera freely, click ⏹ to stop.${manualDisk ? '' : ' Saving in memory — very long recordings may run out of memory.'}`, 3000);
  haptic([50, 30, 50]);
    manualTimer = setInterval(() => {
      if (!ctx.replayActive() || !ctx.map3dActive() || !ctx.map3dReady()) { stopManual(true); return; }
      if (reachedCaptureEnd(ctx.replayTsMs?.())) { stopManual(true); return; }
      const secs = Math.floor((Date.now() - manualStartedAt) / 1000);
      btn.textContent = `⏹ ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    }, 500);
  };

// --- Foreground (manual) export: records what's on screen in real time ---
// The user drives playback; we capture each rendered frame with Mediabunny
// (WebCodecs) for fast, high-quality MP4 output, falling back to
// MediaRecorder if WebCodecs is unavailable.
  btn.addEventListener('click', async () => {
    if (manualRec || manualStarting || manualCaptureTimer) { await stopManual(true); return; }
    if (!ctx.replayActive()) { ctx.showToast('Start a replay first, then export its video.', 2600); return; }
    if (!ctx.map3dActive() || !ctx.map3dReady()) {
      ctx.showToast('Export needs the 3D view — switch views first.', 3400); return;
    }
    const canvas = ctx.map3d().getCanvas?.();
    if (!canvas) { ctx.showToast('Video export is not supported in this browser.', 3200); return; }
    // Mediabunny doesn't need MediaRecorder; only check when falling back.
    // We'll let startManual handle the capability check internally.
    const mime = pickMime();
    if (!mime && typeof MediaRecorder === 'undefined') {
      ctx.showToast('Video export is not supported in this browser.', 3200); return;
    }
    try {
      await startManual(canvas, mime || 'video/mp4');
    } catch (e) {
      console.error('Export failed:', e);
      ctx.showToast('Export failed: ' + String(e?.message || e), 4000);
    }
  });
};

// IGC export: building the IGC text, its CRC and the downloadable zip. Extracted
// from app.js Dec 21 2026. Live state stays in app.js and is reached through igcCtx
// accessors.

let igcCtx = null;

function igcCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = igcCtx.IGC_CRC32_TABLE()[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function buildIgcText(points, name) {
  const d0 = new Date(Number(points[0][3]) * 1000);
  const dateStr = `${igcCtx.igcPad(d0.getUTCDate())}${igcCtx.igcPad(d0.getUTCMonth() + 1)}${igcCtx.igcPad(d0.getUTCFullYear() % 100)}`;
  const lines = [
    'AOGN001',
    `HFDTE${dateStr}`,
    `HFPLTPILOTINCHARGE:${name}`,
    `HFGIDGLIDERID:${name}`
  ];
  for (const point of points) {
    const lat = Number(point[0]);
    const lon = Number(point[1]);
    const alt = point[2] === null || point[2] === undefined ? null : Number(point[2]);
    const ts = Number(point[3]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(ts)) continue;
    const dt = new Date(ts * 1000);
    const hms = `${igcCtx.igcPad(dt.getUTCHours())}${igcCtx.igcPad(dt.getUTCMinutes())}${igcCtx.igcPad(dt.getUTCSeconds())}`;
    const latDeg = Math.floor(Math.abs(lat)), latMin = Math.round((Math.abs(lat) - latDeg) * 60000);
    const lonDeg = Math.floor(Math.abs(lon)), lonMin = Math.round((Math.abs(lon) - lonDeg) * 60000);
    const latStr = `${igcCtx.igcPad(latDeg, 2)}${igcCtx.igcPad(latMin, 5)}${lat >= 0 ? 'N' : 'S'}`;
    const lonStr = `${igcCtx.igcPad(lonDeg, 3)}${igcCtx.igcPad(lonMin, 5)}${lon >= 0 ? 'E' : 'W'}`;
    const altVal = Math.max(0, Math.round(Number.isFinite(alt) ? alt : 0));
    lines.push(`B${hms}${latStr}${lonStr}A00000${igcCtx.igcPad(altVal, 5)}`);
  }
  return lines.join('\r\n') + '\r\n';
}
function buildIgcZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals = [];
  const central = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const dataBytes = enc.encode(file.data);
    const crc = igcCrc32(dataBytes);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local, dataBytes);

    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x0800, true);
    dv.setUint16(10, 0, true);
    dv.setUint16(12, dosTime, true);
    dv.setUint16(14, dosDate, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, dataBytes.length, true);
    dv.setUint32(24, dataBytes.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, 0, true);
    dv.setUint32(38, 0, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    central.push(dir);

    offset += local.length + dataBytes.length;
  }

  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...locals, ...central, eocd], { type: 'application/zip' });
}
async function downloadIgc(address) {
  igcCtx.showToast('Preparing IGC export…', 1200);
  const points = await igcCtx.fetchFullTrackPoints(address);
  if (points.length < 2) {
    igcCtx.showToast('No track points in the last 24 hours.', 3200);
    return;
  }
  const segments = igcCtx.splitTrackSegments(points);
  if (!segments.length) {
    igcCtx.showToast('No complete track in the last 24 hours.', 3200);
    return;
  }
  const a = igcCtx.aircraft().find(x => x.address === address);
  const name = a ? igcCtx.displayName(a) : String(address).toUpperCase();
  const safeName = name.replace(/[^a-z0-9_-]/gi, '_');
  const first = new Date(Number(points[0][3]) * 1000);
  const dateStr = `${igcCtx.igcPad(first.getUTCDate())}${igcCtx.igcPad(first.getUTCMonth() + 1)}${igcCtx.igcPad(first.getUTCFullYear() % 100)}`;

  if (segments.length === 1) {
    igcCtx.downloadBlob(new Blob([buildIgcText(segments[0], name)], { type: 'application/octet-stream' }), `${safeName}_${dateStr}.igc`);
    igcCtx.showToast('IGC downloaded');
    return;
  }

  const files = segments.map((segment, index) => {
    const start = new Date(Number(segment[0][3]) * 1000);
    const startHms = `${igcCtx.igcPad(start.getUTCHours())}${igcCtx.igcPad(start.getUTCMinutes())}${igcCtx.igcPad(start.getUTCSeconds())}`;
    return {
      name: `${safeName}_${dateStr}_T${igcCtx.igcPad(index + 1)}_${startHms}.igc`,
      data: buildIgcText(segment, name)
    };
  });
  igcCtx.downloadBlob(buildIgcZip(files), `${safeName}_${dateStr}_tracks.zip`);
  igcCtx.showToast(`${segments.length} IGC tracks downloaded`, 2400);
}

export function initIgcExport(c) {
  igcCtx = c;
}

export { igcCrc32, buildIgcText, buildIgcZip, downloadIgc };
