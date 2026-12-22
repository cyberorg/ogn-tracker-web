// Replay video export: realtime capture of the map, like a screen recorder.
// Every painted map frame is composited with the DOM overlays that belong in
// the video (focused name tag, watch HUD, terrain profile) and handed to the
// recorder with its real timestamp - so the video keeps the playback speed you
// watched (including 50x time-lapse and pauses) and the UI buttons never enter
// it. Runs in the foreground (background tabs throttle rAF/paints); a Wake Lock
// keeps the screen on. Click again to stop and save the video. Extracted from
// app.js Dec 20 2026; initExport(ctx) receives getters for the live app state.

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

export function initExport(ctx) {
  const btn = $('replayExport');
  if (!btn) return;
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
  // WYSIWYG overlays for the recorded video: the DOM layers that belong in the
  // capture (focused name tag, watch HUD, terrain profile) redrawn into the
  // composite canvas on every painted frame. UI buttons and chrome are never
  // drawn. Each painter is independent: one failing never stops the frame.
  // `cropRef` is the per-frame source rect drawn into the output; overlays are
  // mapped through the same crop so they stay glued to what they label.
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
    return { drawTag, drawFocusHud, drawHud, drawProfile };
  };
  // Manual interactive capture: realtime recording of the map while the user
  // drives playback and camera freely (any 3D camera). Clicking the button
  // again stops and saves; replay exit or leaving 3D view auto-stops+saves.
  let manualRec = null, manualTimer = null, manualWakeLock = null, manualChunks = null,
    manualStopped = null, manualMime = null, manualStartedAt = 0, manualStartTs = 0, manualPrevRatio = null,
    manualRatioUsed = 1, manualOnRender = null, manualStream = null,
    manualStarting = false, manualStartCancel = false;
  const stopManual = async (save) => {
    manualStarting = false; manualStartCancel = false;
    if (!manualRec) return;
    const rec = manualRec; manualRec = null;
    if (manualTimer) { clearInterval(manualTimer); manualTimer = null; }
    if (manualOnRender) { try { ctx.map3d().off('render', manualOnRender); } catch (_) {} manualOnRender = null; }
    const chunks = manualChunks || [], mimeUsed = manualMime, startedAt = manualStartedAt, startTs = manualStartTs;
    try { if (rec.state !== 'inactive') rec.stop(); } catch (_) {}
    try { await manualStopped; } catch (_) {}
    try { manualStream?.getTracks?.().forEach(t => t.stop()); } catch (_) {}
    manualStream = null;
    btn.classList.remove('recording'); btn.setAttribute('aria-pressed', 'false'); btn.textContent = '';
    try { manualWakeLock?.release?.(); } catch (_) {}
    manualWakeLock = null;
    if (manualPrevRatio != null && manualPrevRatio !== manualRatioUsed) { try { ctx.map3d().setPixelRatio(manualPrevRatio); } catch (_) {} }
    manualPrevRatio = null;
    if (save && chunks.length) {
      downloadChunks(chunks, mimeUsed, startTs);
      const secs = Math.round((Date.now() - startedAt) / 1000);
      ctx.showToast(`Replay video exported (${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}).`, 3200);
    } else if (save) {
      ctx.showToast('No video captured - start playback so the map draws frames, then record again.', 3400);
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
  const startManual = async (canvas, mime) => {
    manualStarting = true; manualStartCancel = false;
    manualChunks = []; manualMime = mime; manualStartTs = ctx.replayTsMs(); manualStartedAt = Date.now();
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
      if (manualStartCancel) { manualStarting = false; restoreRatio(); return; }
      if (medMs > 0 && medMs > 1000 / MANUAL_CAPTURE_MIN_FPS) {
        ratioReduced = true;
        manualRatioUsed = manualPrevRatio;
        try { ctx.map3d().setPixelRatio(manualRatioUsed); } catch (_) {}
      }
    }
    manualWakeLock = await requestWakeLock();
    if (manualStartCancel) {
      manualStarting = false;
      try { manualWakeLock?.release?.(); } catch (_) {}
      manualWakeLock = null;
      restoreRatio();
      return;
    }
    // Record what the screen shows: composite every painted map frame with
    // the DOM overlays that belong in the video. Frames are requested per
    // paint (captureStream(0) + requestFrame), so the file keeps the real
    // playback speed and a pause simply holds the last frame - a screen
    // recorder's timeline - and the UI buttons never enter it.
    // Orientation is read once, at start: the stream's size is fixed for the
    // recording, so rotating mid-capture keeps the starting format.
    const size = exportSizeForViewport();
    const comp = document.createElement('canvas');
    comp.width = size.w;
    comp.height = size.h;
    const compCtx = comp.getContext('2d', { alpha: false });
    const cropRef = { sx: 0, sy: 0, sw: Math.max(1, canvas.width || 1), sh: Math.max(1, canvas.height || 1) };
    const overlays = exportOverlayPainter(compCtx, canvas, comp.width, comp.height, cropRef);
    const drawComposite = () => {
      try {
        const cw = Math.max(1, canvas.width || 1), ch = Math.max(1, canvas.height || 1);
        const cRect = canvas.getBoundingClientRect?.();
        const dpr = cRect && cRect.width ? cw / cRect.width : 1;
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
      overlays.drawProfile();
      return true;
    };
    manualStream = comp.captureStream(0);
    const track = manualStream.getVideoTracks()[0];
    if (typeof track?.requestFrame === 'function') {
      manualOnRender = () => {
        if (!manualRec) return;
        if (!drawComposite()) return;
        try { track.requestFrame(); } catch (_) {}
      };
    } else {
      // No per-frame control (e.g. Safari): let the stream sample the
      // composite at a fixed rate; the map's paints still drive the content.
      try { manualStream.getTracks().forEach(t => t.stop()); } catch (_) {}
      manualStream = comp.captureStream(30);
      manualOnRender = () => { if (manualRec) drawComposite(); };
    }
    try { ctx.map3d().on('render', manualOnRender); } catch (_) {}
    const manualBitrate = Math.min(12e6, Math.max(5e6, Math.round(comp.width * comp.height * 30 * 0.18)));
    manualRec = new MediaRecorder(manualStream, { mimeType: mime, videoBitsPerSecond: manualBitrate });
    manualRec.ondataavailable = e => { if (e?.data?.size) manualChunks.push(e.data); };
    manualStopped = new Promise(res => { manualRec.onstop = res; });
    manualRec.start(1000);
    manualStarting = false;
    btn.classList.add('recording'); btn.setAttribute('aria-pressed', 'true'); btn.textContent = '⏹ 0:00';
    ctx.showToast(`Manual video capture started${ratioReduced ? ' (reduced resolution to keep playback smooth)' : ''} — drive playback/camera freely, click ⏹ to stop.`, 3000);
    manualTimer = setInterval(() => {
      if (!ctx.replayActive() || !ctx.map3dActive() || !ctx.map3dReady()) { stopManual(true); return; }
      const secs = Math.floor((Date.now() - manualStartedAt) / 1000);
      btn.textContent = `⏹ ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    }, 500);
  };
  btn.addEventListener('click', async () => {
    if (manualRec || manualStarting) { manualStartCancel = true; await stopManual(true); return; }
    if (!ctx.replayActive()) { ctx.showToast('Start a replay first, then export its video.', 2600); return; }
    if (!ctx.map3dActive() || !ctx.map3dReady()) {
      ctx.showToast('Video export needs the 3D view (Sat3D/Liberty/Topo) — switch views first, then click Export again.', 3400);
      return;
    }
    const canvas = ctx.map3d().getCanvas?.();
    if (!canvas || typeof MediaRecorder === 'undefined') {
      ctx.showToast('Video export is not supported in this browser.', 3200);
      return;
    }
    const mime = pickMime();
    if (!mime) { ctx.showToast('No supported video format (WebM/MP4) in this browser.', 3200); return; }
    await startManual(canvas, mime);
  });
}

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
