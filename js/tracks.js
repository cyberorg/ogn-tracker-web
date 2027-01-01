// Tracks: loading/parsing track payloads, the 2D track layer, vario colouring and
// per-aircraft track lifecycle (add/recolor/remove/clear). Extracted from app.js
// Dec 21 2026. Live state stays in app.js and is reached through ctx accessors.
import { filterTrackSpikes, splitTrackOnImpossibleLegs, repairTrackReversals } from './track-enrich.js';
import { G } from './globals.js';

let ctx = null;
// Active 2D leg reveal animations, keyed by track entry. A new fix finalizes
// the pending head to its previous target before starting the next leg.
const tailRevealCancels = new WeakMap();
function cancelTrackLegReveal(entry, finalize = true) {
  const cancel = entry ? tailRevealCancels.get(entry) : null;
  if (!cancel) return;
  tailRevealCancels.delete(entry);
  try { cancel(finalize); } catch (_) {}
}

function syncClearTracksButton() {
  const button = ctx.mapFullscreenControl()?._clearTracksButton;
  if (button) {
    button.hidden = false;
    button.classList.toggle('off', !ctx.tracksVisible);
    button.innerHTML = ctx.tracksVisible ? ctx.SHOW_TRACKS_ICON() : ctx.HIDE_TRACKS_ICON();
    const label = ctx.tracksVisible ? 'Hide tracks' : 'Show tracks';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(ctx.tracksVisible));
    button.title = label;
  }
  ctx.syncUnselectAllButton();
  ctx.syncFollowModeButton();
}
function addTrackLayerIfVisible(address, entry) {
  // Only the replay aircraft's live track is cleared in replay; other selected
  // tracks keep their normal visibility.
  const hideForReplay = ctx.replayActive() && address === ctx.replayFollowAddress();
  if (entry?.layer && !hideForReplay && ctx.tracksVisible && !ctx.map().hasLayer(entry.layer)) entry.layer.addTo(ctx.map());
}
function setTracksVisible(on) {
  ctx.tracksVisible = on;
  ctx.savedTracksVisible = on;
  ctx.saveMenuPrefs();
  ctx.syncTrackLayersOnMap();
  syncClearTracksButton();
  ctx.sync3DTracks();
  if (ctx.replayActive()) ctx.updateReplayTrackLine();
  ctx.syncVarioLegend();
  ctx.syncTrackModeButtons();
}
function pickTrackColor() {
  const used = new Set();
  for (const entry of ctx.selectedTracks().values()) used.add(entry.color);
  // Random pick from the curated palette, preferring colours that are not
  // already in use so a fresh selection set stays distinguishable. Fully
  // random hues were avoided: they can land muddy or low-contrast on the dark
  // map, and two aircraft can end up nearly identical.
  const free = ctx.TRACK_COLORS().filter(c => !used.has(c));
  const pool = free.length ? free : ctx.TRACK_COLORS();
  return pool[Math.floor(Math.random() * pool.length)];
}
function varioColor(climb) {
  if (climb == null) return ctx.THEME().accent;
  if (climb >= 2.5) return '#ef4444';
  if (climb >= 1.0) return '#f97316';
  if (climb >= 0.2) return '#eab308';
  if (climb >= -0.5) return '#22c55e';
  if (climb >= -2.0) return '#38bdf8';
  return '#3b82f6';
}
function varioSegmentColor(p0, p1) {
  const dt = p1[3] - p0[3];
  const climb = (p0[2] != null && p1[2] != null && dt > 0 && dt < 300) ? (p1[2] - p0[2]) / dt : null;
  return varioColor(climb);
}
function roundedTrackPoints(points, trimPx = ctx.S3D_TRACK_CORNER_TRIM_PX()) {
  if (!Array.isArray(points) || points.length < 3) return points || [];
  const lat = Number.isFinite(points[0][0]) ? points[0][0] : 0;
  const zoom = typeof ctx.map() !== 'undefined' && ctx.map() && typeof ctx.map().getZoom === 'function' ? ctx.map().getZoom() : 12;
  const trimM = ctx.trackCornerTrimMeters(lat, zoom, trimPx);
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos(lat * Math.PI / 180);
  if (!(mPerLon > 0)) return points;
  const xy = p => [
    (Number.isFinite(p[1]) ? p[1] : 0) * mPerLon,
    (Number.isFinite(p[0]) ? p[0] : 0) * mPerLat
  ];
  const mix = (a, b, f) => [
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    Number.isFinite(a[2]) && Number.isFinite(b[2]) ? a[2] + (b[2] - a[2]) * f :
      (Number.isFinite(b[2]) ? b[2] : (Number.isFinite(a[2]) ? a[2] : null)),
    Number.isFinite(a[3]) && Number.isFinite(b[3]) ? a[3] + (b[3] - a[3]) * f :
      (Number.isFinite(b[3]) ? b[3] : (Number.isFinite(a[3]) ? a[3] : null))
  ];
  const out = [points[0].slice()];
  let roundedCorners = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = xy(points[i - 1]), cur = xy(points[i]), next = xy(points[i + 1]);
    const inV = [cur[0] - prev[0], cur[1] - prev[1]];
    const outV = [next[0] - cur[0], next[1] - cur[1]];
    const inLen = Math.hypot(inV[0], inV[1]);
    const outLen = Math.hypot(outV[0], outV[1]);
    if (!(inLen > 0) || !(outLen > 0)) { out.push(points[i].slice()); continue; }
    const inDir = [inV[0] / inLen, inV[1] / inLen];
    const outDir = [outV[0] / outLen, outV[1] / outLen];
    const theta = Math.acos(Math.max(-1, Math.min(1,
      inDir[0] * outDir[0] + inDir[1] * outDir[1])));
    if (theta < 0.12 || theta > 2.4) { out.push(points[i].slice()); continue; }
    const trim = Math.min(trimM, inLen * 0.25, outLen * 0.25);
    if (!(trim > 0)) { out.push(points[i].slice()); continue; }
    const p0 = mix(points[i - 1], points[i], 1 - trim / inLen);
    const p2 = mix(points[i], points[i + 1], trim / outLen);
    const p0xy = [cur[0] - inDir[0] * trim, cur[1] - inDir[1] * trim];
    const steps = Math.max(2, Math.min(4, Math.ceil(theta / (Math.PI / 12))));
    for (let s = 0; s <= steps; s++) {
      if (s === 0) { out.push(p0.slice()); continue; }
      const t = s / steps, u = 1 - t;
      const p = mix(p0, p2, t);
      // xy is [easting, northing] in metres; Leaflet points are [lat, lon],
      // so northing maps back to index 0 and easting to index 1.
      p[0] = (u * u * p0xy[1] + 2 * u * t * cur[1] +
        t * t * (cur[1] + outDir[1] * trim)) / mPerLat;
      p[1] = (u * u * p0xy[0] + 2 * u * t * cur[0] +
        t * t * (cur[0] + outDir[0] * trim)) / mPerLon;
      out.push(p);
    }
    roundedCorners++;
  }
  if (!roundedCorners) return points;
  out.push(points[points.length - 1].slice());
  out.roundedCorners = roundedCorners;
  return out;
}
function varioPolylineRuns(points, style) {
  const layers = [];
  for (const segment of splitTrackSegments(points)) {
    let runColor = null;
    let runCoords = null;
    for (let i = 1; i < segment.length; i++) {
      const color = varioSegmentColor(segment[i - 1], segment[i]);
      if (runCoords && color === runColor) {
        runCoords.push([segment[i][0], segment[i][1]]);
        continue;
      }
      if (runCoords) layers.push(L.polyline(runCoords, { ...style, color: runColor }));
      runColor = color;
      runCoords = [[segment[i - 1][0], segment[i - 1][1]], [segment[i][0], segment[i][1]]];
    }
    if (runCoords) layers.push(L.polyline(runCoords, { ...style, color: runColor }));
  }
  return layers;
}
function buildTrackLayer(points, flatColor) {
  if (!points || points.length < 2) return null;
  // During server replay, reveal only flown parts (like normal/IGC replay).
  // Comp/no-follow replay is rendered by the replay progress renderer.
  let srcPoints = points;
  if (ctx.replayActive() && ctx.replaySource?.() !== 'igc') {
    if (ctx.replayCompWindow?.() || !ctx.replayFollowAddress()) return null;
    const tsMs = Number(ctx.replayTsMs?.());
    if (Number.isFinite(tsMs) && tsMs > 0) {
      srcPoints = points.filter(p => Number.isFinite(p?.[3]) && p[3] * 1000 <= tsMs);
      if (srcPoints.length < 2) return null;
    } else {
      // Replay time unknown: don't flash the full track.
      return null;
    }
  }
  // Fold parked/ground GPS jitter runs to their centroid for drawing only.
  const smooth = roundedTrackPoints(ctx.collapseStationaryRunsForDisplay(srcPoints));
  const pane = ctx.trackPaneName();
  // Never draw across a physically impossible leg (interleaved foreign
  // positions under one address): split there, keeping both fragments.
  // Reversal vertices are repaired onto the chord first, so ordinary jitter
  // never fragments the line.
  const segments = splitTrackSegments(smooth)
    .flatMap(seg => splitTrackOnImpossibleLegs(repairTrackReversals(seg)));
  const polylineOpts = { pane, color: flatColor, weight: 2, opacity: 0.9, interactive: false };
  if (!ctx.varioTrackMode()) {
    if (segments.length <= 1) {
      return L.polyline((segments[0] || smooth).map(p => [p[0], p[1]]), polylineOpts);
    }
    const grp = L.layerGroup();
    for (const segment of segments) {
      L.polyline(segment.map(p => [p[0], p[1]]), polylineOpts).addTo(grp);
    }
    return grp;
  }
  const grp = L.layerGroup();
  for (const segment of segments) {
    for (const layer of varioPolylineRuns(segment, { ...polylineOpts, weight: 2.5, opacity: 0.92 })) layer.addTo(grp);
  }
  return grp;
}
function redrawAllTracks() {
  for (const [addr, entry] of ctx.selectedTracks().entries()) {
    if (entry.layer) ctx.map().removeLayer(entry.layer);
    entry.layer = buildTrackLayer(entry.points, entry.color);
    addTrackLayerIfVisible(addr, entry);
  }
  ctx.updateReplayTrackLine();
  ctx.sync3DTracks();
  ctx.syncVarioLegend();
}

let lastReplayTrackRebuildTsMs = -Infinity;
let lastReplayTrackRebuildWallMs = 0;
const replaySelectedTrackLayerSigs = new WeakMap();
function replayRevealedPointCount(points, tsMs) {
  if (!Array.isArray(points) || !points.length) return 0;
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const t = Number(points[mid]?.[3]);
    if (Number.isFinite(t) && t * 1000 <= tsMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function refreshReplaySelectedTrackLayers(force = false) {
  if (!ctx.replayActive() || ctx.replaySource?.() === 'igc') return;
  // Comp/no-follow server replay uses the dedicated progress renderer.
  if (ctx.replayCompWindow?.() || !ctx.replayFollowAddress()) return;
  const ts = Number(ctx.replayTsMs?.());
  if (!Number.isFinite(ts)) return;
  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (!force && ts === lastReplayTrackRebuildTsMs) return;
  if (!force && now - lastReplayTrackRebuildWallMs < 250) return;
  lastReplayTrackRebuildTsMs = ts;
  lastReplayTrackRebuildWallMs = now;
  const vario = !!ctx.varioTrackMode();
  let changed = false;
  for (const [addr, entry] of ctx.selectedTracks().entries()) {
    const points = entry.points || [];
    const count = replayRevealedPointCount(points, ts);
    const lastTs = count > 0 ? points[count - 1]?.[3] ?? '' : '';
    const sig = `${points.length}|${count}|${lastTs}|${entry.color || ''}|${vario ? 1 : 0}`;
    if (!force && replaySelectedTrackLayerSigs.get(entry) === sig) continue;
    replaySelectedTrackLayerSigs.set(entry, sig);
    if (entry.layer) ctx.map().removeLayer(entry.layer);
    entry.layer = buildTrackLayer(entry.points, entry.color);
    addTrackLayerIfVisible(addr, entry);
    changed = true;
  }
  if (changed) ctx.sync3DTracks?.();
}
function isTrackVisible() {
  if (!ctx.tracksVisible) return false;
  if (ctx.replayActive() && (ctx.replayTrackBaseGroup().getLayers().length || ctx.replayProgressGroup().getLayers().length)) return true;
  for (const entry of ctx.selectedTracks().values()) {
    if (entry.layer) return true;
  }
  return false;
}
function removeTrackHeadLine(address) {
  const addr = address ? ctx.canonicalAddress(address) : '';
  const line = ctx.trackHeadLines().get(addr);
  if (line) {
    ctx.map().removeLayer(line);
    ctx.trackHeadLines().delete(addr);
  }
}
function syncTrackHeadLine(address, pose) {
  const addr = address ? ctx.canonicalAddress(address) : '';
  const entry = addr ? ctx.selectedTracks().get(addr) : null;
  const pts = entry?.points;
  const last = Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null;
  let show = false;
  if (addr && !ctx.replayActive() && pose && last && !ctx.varioTrackMode() && entry.layer && ctx.map().hasLayer(entry.layer) &&
      Number.isFinite(pose.lat) && Number.isFinite(pose.lon) &&
      Number.isFinite(last[0]) && Number.isFinite(last[1])) {
    const dN = (pose.lat - last[0]) * 111320;
    const dE = ctx.s3dWrapLon(pose.lon - last[1]) * 111320 * Math.max(0.2, Math.cos(last[0] * Math.PI / 180));
    // Draw the head wherever the marker actually is: the point is to keep the
    // line attached to it, including after a one-sided correction holds the
    // marker ahead of a lagging packet. Only skip a zero-length head.
    show = Math.hypot(dN, dE) > 2;
  }
  if (!show) {
    removeTrackHeadLine(addr);
    return;
  }
  let line = ctx.trackHeadLines().get(addr);
  if (!line) {
    line = L.polyline([], { pane: ctx.trackPaneName(), weight: 2, opacity: 0.9, interactive: false });
    line.addTo(ctx.map());
    ctx.trackHeadLines().set(addr, line);
  }
  line.setStyle({ color: entry.color });
  line.setLatLngs([[last[0], last[1]], [pose.lat, pose.lon]]);
}
function syncVarioSoundState() {
  ctx.syncHudSoundButton();
}
function removeTrack(address) {
  const entry = ctx.selectedTracks().get(address);
  if (entry) {
    cancelTrackLegReveal(entry, false);
    if (entry.layer) ctx.map().removeLayer(entry.layer);
    ctx.selectedTracks().delete(address);
  }
  removeTrackHeadLine(address);
  // Unselecting the alert aircraft dismisses its last-known pin + popup.
  if (ctx.lastKnownAlert3DData() && ctx.canonicalAddress(ctx.lastKnownAlert3DData().address || '') === address) {
    ctx.clearLastKnownAlertVisuals();
  }
  if (!ctx.replayActive() && ctx.followedAddress() === address) {
    ctx.disableFollowCameraMode({ noCamera: true });
    ctx.toggleFollow(address, { noFocus: true });
  }
  if (ctx.activeTrackAddress === address) {
    ctx.activeTrackAddress = [...ctx.selectedTracks().keys()].pop() || null;
    ctx.updateUrlHash();
  }
  ctx.updateListHint();
  syncClearTracksButton();
  ctx.syncStationRangeLayer();
  ctx.sync3DTracks();
  if (ctx.replayActive()) ctx.sync3DReplayPoints();
  ctx.syncVarioLegend();
}
function clearAllTracks() {
  if (!ctx.replayActive() && ctx.followedAddress()) {
    ctx.disableFollowCameraMode({ noCamera: true });
    ctx.toggleFollow(ctx.followedAddress(), { noFocus: true });
  }
  for (const entry of ctx.selectedTracks().values()) {
    cancelTrackLegReveal(entry, false);
    if (entry.layer) ctx.map().removeLayer(entry.layer);
  }
  for (const addr of [...ctx.trackHeadLines().keys()]) removeTrackHeadLine(addr);
  ctx.selectedTracks().clear();
  ctx.autoSelectedTracks().clear();
  // Unselect-all dismisses the last-known alert pin + popup with the rest.
  if (ctx.lastKnownAlert3DData()) ctx.clearLastKnownAlertVisuals();
  ctx.activeTrackAddress = null;
  ctx.updateListHint();
  ctx.updateUrlHash();
  syncClearTracksButton();
  // Comp replay: restore static replay top3 after clear-all selection.
  if (ctx.replayActive() && G.replayCompWindow) {
    try { G.applyReplayTop3?.(); } catch (_) {}
  }
  ctx.syncStationRangeLayer();
  ctx.sync3DTracks();
  if (ctx.replayActive()) ctx.sync3DReplayPoints();
  ctx.syncVarioLegend();
}
function normalizeBircomTrackPoints(rawPoints) {
  if (!Array.isArray(rawPoints)) return [];
  const pts = [];
  let lastTs = -Infinity;
  for (const p of rawPoints) {
    if (!p || typeof p !== 'object') continue;
    let lat = Number(p.latitude);
    let lon = Number(p.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    // Meshtastic positions are scaled by 1e7.
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      lat /= 1e7;
      lon /= 1e7;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) continue;
    const tsRaw = p.time ?? p.createdAt ?? p.timestamp ?? p.ts;
    let tsSec = NaN;
    if (typeof tsRaw === 'number') tsSec = tsRaw > 1e12 ? tsRaw / 1000 : (tsRaw > 1e10 ? tsRaw / 1000 : tsRaw);
    else if (typeof tsRaw === 'string') {
      const parsed = Date.parse(tsRaw);
      if (Number.isFinite(parsed)) tsSec = parsed / 1000;
    }
    tsSec = Math.floor(Number(tsSec));
    if (!Number.isFinite(tsSec) || tsSec <= 0) continue;
    const alt = Number.isFinite(Number(p.altitude)) ? Number(p.altitude) : null;
    pts.push([lat, lon, alt, tsSec]);
  }
  pts.sort((a, b) => a[3] - b[3]);
  // Dedupe identical timestamps and drop obvious teleport outliers.
  const out = [];
  for (const p of pts) {
    if (p[3] === lastTs) continue;
    const prev = out[out.length - 1];
    if (prev) {
      const dt = p[3] - prev[3];
      if (dt > 0) {
        const meters = ctx.distMeters(prev[0], prev[1], p[0], p[1]);
        const speed = meters / dt;
        if (Number.isFinite(speed) && speed > 120) continue; // >432 km/h, likely bad fix
      }
    }
    out.push(p);
    lastTs = p[3];
  }
  return out;
}
async function fetchBircomTrackPoints(address, { sinceSec = null, windowSec = null, full = false } = {}) {
  const nodeId = ctx.bircomNodeIdFromAddress(address);
  if (!nodeId) return [];
  const params = new URLSearchParams({ bircom_track: '1', id: nodeId });
  if (Number.isFinite(sinceSec) && sinceSec > 0) params.set('since', new Date(sinceSec * 1000).toISOString());
  const res = await ctx.proxyFetch(`ogn-proxy.php?${params.toString()}`, { cache: 'no-store', timeoutMs: full ? ctx.PROXY_TIMEOUT_MS().fullTrack : ctx.PROXY_TIMEOUT_MS().default });
  if (!res.ok) return [];
  const data = await res.json();
  let pts = normalizeBircomTrackPoints(data.points);
  if (!full) {
    const nowSec = Math.floor(ctx.serverNow() / 1000);
    const win = Number.isFinite(windowSec) ? Number(windowSec) : Number(ctx.$('trackWindow')?.value || 86400);
    const cutoff = nowSec - (Number.isFinite(win) ? win : 86400);
    pts = pts.filter(p => Number(p[3]) >= cutoff);
  }
  return pts;
}
function buildTrackQuery(address) {
  const sinceSec = ctx.compTrackSinceSec(address);
  if (sinceSec) return `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&since=${sinceSec}`;
  // A manual selection in replay should show the full recorded track, not the
  // short live Track window (the replay range can be anywhere in the 24 h).
  if (ctx.replayActive()) {
    const dayAgoSec = Math.floor(ctx.serverNow() / 1000) - 86400;
    return `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&since=${dayAgoSec}&full=1`;
  }
  const val = ctx.$('trackWindow').value;
  return `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&window=${encodeURIComponent(val)}`;
}
function appendLiveTrackTail(entry, point) {
  if (!entry?.layer || ctx.varioTrackMode()) return false;
  const pts = entry.points;
  if (!Array.isArray(pts) || pts.length < 2 || !Array.isArray(point)) return false;
  const prev = pts[pts.length - 2];
  const dt = Number(point[3]) - Number(prev?.[3]);
  if (!Number.isFinite(dt) || dt <= 0 || dt > 600) return false;
  const latlng = [point[0], point[1]];
  if (entry.layer instanceof L.Polyline && !(entry.layer instanceof L.Polygon)) {
    entry.layer.addLatLng(latlng);
    ctx.renderTrackProfile?.();
    return true;
  }
  if (typeof entry.layer.eachLayer === 'function') {
    let lastPoly = null;
    entry.layer.eachLayer(l => {
      if (l instanceof L.Polyline && !(l instanceof L.Polygon)) lastPoly = l;
    });
    if (lastPoly) { lastPoly.addLatLng(latlng); ctx.renderTrackProfile?.(); return true; }
  }
  return false;
}

// Animate the 2D tail growing from the layer's current last vertex to the new
// REAL fix. The line never chases the gliding marker - this only draws the
// true A->B leg progressively when a packet arrives (user directive Dec 31
// 2026). Duration is distance-adaptive (~400 m/s draw speed, 0.7-2.5 s).
// Returns false for unsupported layer shapes so callers can fall back.
function revealTrackLeg(entry, toPoint, durationMs) {
  const layer = entry?.layer;
  // Vario tracks are multi-segment colored LayerGroups rebuilt per fix; the
  // single-tail animation would color the new leg wrong. They keep the full
  // rebuild; the 3D ribbon reveal still animates the same leg.
  if (!layer || ctx.varioTrackMode?.()) return false;
  if (!Array.isArray(toPoint) || !Number.isFinite(+toPoint[0]) || !Number.isFinite(+toPoint[1])) return false;
  // Overlapping fixes are normal on fast feeds: finalize the previous head at
  // its target before reading the current end, otherwise the next leg starts
  // from an interpolated midpoint and the previous real fix is lost.
  cancelTrackLegReveal(entry, true);
  let poly = null;
  if (typeof layer.spliceLatLngs === 'function' && typeof layer.getLatLngs === 'function') poly = layer;
  else if (typeof layer.eachLayer === 'function') {
    // Multi-segment / vario LayerGroup: animate the LAST polyline (the live
    // tail), matching appendLiveTrackTail - not the first segment.
    layer.eachLayer(l => {
      if (typeof l.spliceLatLngs === 'function' && l.getLatLngs?.().length) poly = l;
    });
  }
  if (!poly) return false;
  const latlngs = poly.getLatLngs();
  const last = Array.isArray(latlngs) ? latlngs[latlngs.length - 1] : null;
  if (!last) return false;
  const from = [last.lat, last.lng];
  const to = [+toPoint[0], +toPoint[1]];
  const legM = Math.hypot(
    (to[0] - from[0]) * 111320,
    (to[1] - from[1]) * 111320 * Math.cos(from[0] * Math.PI / 180));
  if (!(legM > 1)) { try { poly.addLatLng(L.latLng(to[0], to[1])); } catch (_) {} return true; }
  const dur = Number.isFinite(durationMs) ? durationMs : Math.max(700, Math.min(2500, (legM / 400) * 1000));
  // Append an animated head vertex starting at the current end (zero-length).
  poly.addLatLng(L.latLng(from[0], from[1]));
  const idx = poly.getLatLngs().length - 1;
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let raf = 0;
  let cancelled = false;
  const cancel = (finalize) => {
    cancelled = true;
    try { cancelAnimationFrame(raf); } catch (_) {}
    if (finalize) { try { poly.spliceLatLngs(idx, 1, L.latLng(to[0], to[1])); } catch (_) {} }
  };
  const step = (nowMs) => {
    if (cancelled) return;
    const t = Math.max(0, Math.min(1, ((nowMs || Date.now()) - t0) / dur));
    const lat = from[0] + (to[0] - from[0]) * t;
    const lng = from[1] + (to[1] - from[1]) * t;
    try { poly.spliceLatLngs(idx, 1, L.latLng(lat, lng)); } catch (_) {}
    if (t < 1) {
      raf = requestAnimationFrame(step);
    } else {
      if (tailRevealCancels.get(entry) === cancel) tailRevealCancels.delete(entry);
      try { poly.spliceLatLngs(idx, 1, L.latLng(to[0], to[1])); } catch (_) {}
    }
  };
  tailRevealCancels.set(entry, cancel);
  raf = requestAnimationFrame(step);
  return true;
}
async function readTrackPayload(url, opts = {}) {
  const u = new URL(url, location.href);
  const binaryParams = new URLSearchParams(u.searchParams);
  binaryParams.delete('track');
  binaryParams.delete('track_bin');
  binaryParams.set('track_bin', '1');
  const fetchOne = async (params, binary) => {
    const res = await ctx.proxyFetch(`ogn-proxy.php?${params}`, opts);
    if (!res.ok) { const err = new Error(`HTTP ${res.status}`); err.status = res.status; throw err; }
    if (!binary) return res.json();
    const decoded = ctx.decodeTrackTransport(await res.arrayBuffer());
    const points = decoded.values().next().value || [];
    return { points };
  };
  try {
    return await fetchOne(binaryParams, true);
  } catch (e) {
    // Server-busy failures (LiteSpeed 503 under saturation, 429/502/504,
    // proxy timeouts, supersede aborts) must not fall through to an instant
    // JSON retry of the same request — that doubles load exactly when the
    // server is shedding it. The fallback exists for unsupported/decode
    // failures (old hosts); callers already handle a thrown error.
    const busyStatus = [429, 502, 503, 504].includes(e?.status);
    if (busyStatus || e?.name === 'AbortError' || /timed out/i.test(String(e?.message || ''))) throw e;
    return fetchOne(u.searchParams, false);
  }
}
async function loadTrack(address) {
  const entry = ctx.selectedTracks().get(address);
  if (!entry) return false;
  const prevPoints = Array.isArray(entry.points) ? entry.points : [];
  const prevLayer = entry.layer || null;
  const reqId = ++ctx.trackReqSeq;
  entry.reqId = reqId;

  try {
    let points = [];
    if (ctx.isBircomAddress(address)) {
      const win = Number(ctx.$('trackWindow')?.value || 86400);
      points = await fetchBircomTrackPoints(address, { windowSec: Number.isFinite(win) ? win : 86400 });
    } else {
      const data = await readTrackPayload(buildTrackQuery(address), { timeoutMs: ctx.PROXY_TIMEOUT_MS().fullTrack });
      points = Array.isArray(data.points) ? data.points : [];
    }
    // Fold isolated position spikes before anything compares/renders the
    // track: they read as impossible direction changes (see filterTrackSpikes).
    points = filterTrackSpikes(points);
    const current = ctx.selectedTracks().get(address);
    if (!current || current.reqId !== reqId) return false;

    // Append-only fast path for live flat tracks: when new data only extends
    // the tail (no window trim/gap rewrite/vario/segment rebuild), append new
    // points to existing polyline instead of full redraw.
    let appended = false;
    if (!ctx.varioTrackMode() && prevLayer && prevPoints.length >= 2 && points.length >= prevPoints.length) {
      const oldLast = prevPoints[prevPoints.length - 1];
      const oldLastTs = Number(oldLast?.[3]);
      const samePrefix = Number(prevPoints[0]?.[3]) === Number(points[0]?.[3])
        && prevPoints.length <= points.length;
      const tailOnly = samePrefix && Number.isFinite(oldLastTs) && Number(points[points.length - 1]?.[3]) >= oldLastTs;
      if (tailOnly) {
        // find index of old last ts in new points
        let idx = -1;
        for (let i = points.length - 1; i >= 0; i--) {
          if (Number(points[i]?.[3]) === oldLastTs) { idx = i; break; }
        }
        const canAppendTail = idx >= 0 && idx >= prevPoints.length - 5; // small overlap tolerance
        if (canAppendTail) {
          const newTail = points.slice(idx + 1).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
          if (newTail.length === 0) {
            current.points = points;
            return true; // nothing new
          }
          const isSinglePolyline = prevLayer instanceof L.Polyline && !(prevLayer instanceof L.Polygon);
          if (isSinglePolyline) {
            const latlngs = newTail.map(p => [p[0], p[1]]);
            if (typeof prevLayer.addLatLng === 'function') {
              for (const ll of latlngs) prevLayer.addLatLng(ll);
            } else {
              prevLayer.setLatLngs(prevLayer.getLatLngs().concat(latlngs));
            }
            current.points = points;
            appended = true;
          } else if (prevLayer && typeof prevLayer.eachLayer === 'function') {
            // LayerGroup (segmented flat track): append to last polyline only if no new gap.
            let lastPoly = null;
            prevLayer.eachLayer(l => { if (l instanceof L.Polyline && !(l instanceof L.Polygon)) lastPoly = l; });
            const gapSec = 600;
            const crossedGap = newTail.some(p => Number(p[3]) - oldLastTs > gapSec);
            if (lastPoly && !crossedGap) {
              const latlngs = newTail.map(p => [p[0], p[1]]);
              for (const ll of latlngs) lastPoly.addLatLng(ll);
              current.points = points;
              appended = true;
            }
          }
        }
      }
    }

    if (!appended) {
      if (current.layer) { ctx.map().removeLayer(current.layer); current.layer = null; }
      current.points = points;
      current.layer = buildTrackLayer(current.points, current.color);
      addTrackLayerIfVisible(address, current);
      ctx.syncVarioLegend();
    } else {
      current.points = points;
    }
    ctx.sync3DTracks();
    if (!appended) ctx.syncVarioLegend();
    ctx.refreshMarkerPopup(address);
    ctx.refresh3DPopupForAddress(address);
    ctx.renderTrackProfile?.();
    return true;
  } catch (err) {
    console.warn('Track fetch failed:', err);
    return false;
  }
}
function splitTrackSegments(points, gapSec = 600) {
  const segments = [];
  let current = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length < 4) continue;
    const ts = Number(point[3]);
    if (!Number.isFinite(ts)) continue;
    if (current.length && ts - Number(current[current.length - 1][3]) > gapSec) {
      if (current.length >= 2) segments.push(current);
      current = [];
    }
    current.push(point);
  }
  if (current.length >= 2) segments.push(current);
  return segments;
}
async function fetchFullTrackPoints(address) {
  if (ctx.isBircomAddress(address)) {
    return fetchBircomTrackPoints(address, { windowSec: 86400, full: false });
  }
  const data = await readTrackPayload(
    `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&window=86400&full=1`,
    { cache: 'no-store', timeoutMs: ctx.PROXY_TIMEOUT_MS().fullTrack }
  );
  // Fold isolated position spikes (GPS glitches / one address on two devices):
  // they render as impossible direction changes.
  return Array.isArray(data.points) ? filterTrackSpikes(data.points) : [];
}
function recolorTrack(address) {
  const entry = ctx.selectedTracks().get(address);
  if (!entry) return;
  if (entry.layer) { ctx.map().removeLayer(entry.layer); entry.layer = null; }
  if (Array.isArray(entry.points) && entry.points.length >= 2) {
    entry.layer = buildTrackLayer(entry.points, entry.color);
    addTrackLayerIfVisible(address, entry);
  }
  ctx.syncVarioLegend();
  ctx.sync3DTracks();
}
function onTrackColorChange(e) {
  const input = e.target.closest?.('[data-track-color]');
  if (!input) return;
  const addr = ctx.canonicalAddress(input.dataset.trackColor);
  const color = String(input.value || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) return;
  const entry = ctx.selectedTracks().get(addr);
  if (!entry) {
    // Starred-only row: the dot edits the star's saved colour, not a track.
    const buddy = ctx.buddies().get(addr);
    if (buddy) {
      buddy.color = color;
      ctx.saveBuddies();
      ctx.render();
      return;
    }
    // Competition-only pilot (no selected track / star): persist a per-pilot
    // colour override; typeStripeColor/compMemberColor picks it up on render.
    if (ctx.compPilotIsInList?.(addr)) {
      ctx.customAircraftColors().set(addr, color);
      ctx.saveCustomAircraftColors();
      ctx.render();
    }
    return;
  }
  entry.color = color;
  ctx.autoSelectedTracks().delete(addr); // a chosen colour is a manual selection
  ctx.customAircraftColors().set(addr, color);
  ctx.saveCustomAircraftColors();
  recolorTrack(addr);
  ctx.render();
}

export function initTracks(c) {
  ctx = c;
}

export { syncClearTracksButton, addTrackLayerIfVisible, setTracksVisible, pickTrackColor, varioColor, varioSegmentColor, roundedTrackPoints, varioPolylineRuns, buildTrackLayer, redrawAllTracks, refreshReplaySelectedTrackLayers, isTrackVisible, removeTrackHeadLine, syncTrackHeadLine, syncVarioSoundState, removeTrack, clearAllTracks, normalizeBircomTrackPoints, fetchBircomTrackPoints, buildTrackQuery, appendLiveTrackTail, revealTrackLeg, readTrackPayload, loadTrack, splitTrackSegments, fetchFullTrackPoints, recolorTrack, onTrackColorChange };
