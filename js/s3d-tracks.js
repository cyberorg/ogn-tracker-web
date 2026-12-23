// 3D track rendering: tube curves, vario vertex colours, segment signatures,
// Three.js line replacement/sync, progress lines and track-end heads.
// Extracted from app.js Dec 21 2026. initS3dTracks(ctx) receives getters for
// the live 3D/map state and shared helpers; render state stays in app.js.

import { enrichTrackPoints, replayLineStripPlan, replayLineVertexCountAt, replayLineDistAt, replayStripSignature, smoothStripPoints, splitTrackOnImpossibleLegs, repairTrackReversals, dropHairpinApexes } from './track-enrich.js';

let ctx = null;

export function initS3dTracks(c) {
  ctx = c;
}

function s3dLineFeature(coords, color) {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: { color: ctx.s3dResolveColor(color, ctx.THEME.accent) }
  };
}

function fillTrackAltitudes(points) {
  const out = (points || []).map(p => Array.isArray(p) ? p.slice() : p);
  for (let i = 0; i < out.length; i++) {
    if (!Array.isArray(out[i]) || Number.isFinite(out[i][2])) continue;
    let alt = null;
    for (let j = i - 1; j >= 0; j--) {
      if (Number.isFinite(out[j][2])) { alt = out[j][2]; break; }
    }
    if (alt === null) {
      for (let j = i + 1; j < out.length; j++) {
        if (Number.isFinite(out[j][2])) { alt = out[j][2]; break; }
      }
    }
    if (alt !== null) out[i][2] = alt;
  }
  return out;
}

// Append-stable simplification: Douglas-Peucker runs per fixed 128-fix chunk
// and each chunk always keeps its boundary fixes. A completed chunk's output
// depends only on its own fixes, so appending new points can never change
// history (a whole-track DP re-run could: its first->last split line moves and
// reshuffles the kept set, which mutated both the tube shape and the vario
// colours). Only the newest, still-growing chunk changes.
const S3D_SIMPLIFY_CHUNK = 128;

function s3dSimplifyPoints(points, maxPoints) {
  const valid = (points || []).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (valid.length <= 2) return valid;
  const chunkCap = Math.max(8, Math.round((maxPoints || valid.length) / 5));
  const tolBase = ctx.S3D_SIMPLIFY_TOLERANCE_M();
  const out = [];
  for (let start = 0; start < valid.length - 1; start += S3D_SIMPLIFY_CHUNK - 1) {
    const end = Math.min(valid.length - 1, start + S3D_SIMPLIFY_CHUNK - 1);
    const chunk = valid.slice(start, end + 1);
    const cosLat = Math.max(0.2, Math.cos(chunk[0][0] * Math.PI / 180));
    const xs = new Float64Array(chunk.length);
    const ys = new Float64Array(chunk.length);
    for (let i = 0; i < chunk.length; i++) {
      xs[i] = chunk[i][1] * cosLat * 111320;
      ys[i] = chunk[i][0] * 111320;
    }
    const dp = (tolM) => {
      const keep = new Uint8Array(chunk.length);
      keep[0] = keep[chunk.length - 1] = 1;
      const stack = [[0, chunk.length - 1]];
      while (stack.length) {
        const seg = stack.pop();
        const a = seg[0], b = seg[1];
        const ax = xs[a], ay = ys[a], dx = xs[b] - ax, dy = ys[b] - ay;
        const len = Math.hypot(dx, dy);
        let worst = -1, worstD = tolM;
        for (let i = a + 1; i < b; i++) {
          const d = len > 0
            ? Math.abs((xs[i] - ax) * dy - (ys[i] - ay) * dx) / len
            : Math.hypot(xs[i] - ax, ys[i] - ay);
          if (d > worstD) { worstD = d; worst = i; }
        }
        if (worst >= 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
      }
      const kept = [];
      for (let i = 0; i < chunk.length; i++) if (keep[i]) kept.push(chunk[i]);
      return kept;
    };
    let kept = dp(tolBase);
    let tol = tolBase;
    while (kept.length > chunkCap && tol < 4096) { tol *= 2; kept = dp(tol); }
    if (kept.length > chunkCap) {
      const dec = [];
      for (let i = 0; i < chunkCap; i++) dec.push(kept[Math.round(i * (kept.length - 1) / (chunkCap - 1))]);
      kept = dec;
    }
    // The previous chunk's last fix is this chunk's first: don't duplicate it.
    for (let i = out.length ? 1 : 0; i < kept.length; i++) out.push(kept[i]);
  }
  return out;
}

function trackMetersPerPixel(lat, zoom) {
  return 40075016.686 * Math.cos((Number.isFinite(lat) ? lat : 0) * Math.PI / 180) /
    (512 * Math.pow(2, Number.isFinite(zoom) ? zoom : 12));
}

function trackCornerTrimMeters(lat, zoom, trimPx = ctx.S3D_TRACK_CORNER_TRIM_PX()) {
  const meters = trackMetersPerPixel(lat, zoom) * trimPx;
  return Math.max(ctx.S3D_TRACK_CORNER_TRIM_MIN_M(),
    Math.min(ctx.S3D_TRACK_CORNER_TRIM_MAX_M(), meters));
}

function trimTrackEndByPx(points, gapPx = ctx.S3D_TRACK_MARKER_GAP_PX() * ctx.s3dMarkerSizeFactor()) {
  if (!Array.isArray(points) || points.length < 2 || !(gapPx > 0)) return points;
  const zoom = (typeof ctx.s3dTerrainZoomBucket() === 'function')
    ? ctx.s3dTerrainZoomBucket()
    : (ctx.map3d()?.getZoom?.() ?? ctx.map()?.getZoom?.() ?? 12);
  const end = points[points.length - 1];
  let remaining = trackMetersPerPixel(end?.[0], zoom) * gapPx;
  if (!(remaining > 0)) return points;
  const out = points.map(p => Array.isArray(p) ? p.slice() : p);
  while (out.length >= 2 && remaining > 0) {
    const a = out[out.length - 2], b = out[out.length - 1];
    if (!Array.isArray(a) || !Array.isArray(b)) { out.pop(); continue; }
    const d = ctx.distMeters(a[0], a[1], b[0], b[1]);
    if (!(d > 0)) { out.pop(); continue; }
    if (d > remaining) {
      const t = (d - remaining) / d;
      out[out.length - 1] = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        Number.isFinite(a[2]) && Number.isFinite(b[2]) ? a[2] + (b[2] - a[2]) * t : b[2],
        Number.isFinite(a[3]) && Number.isFinite(b[3]) ? a[3] + (b[3] - a[3]) * t : b[3]
      ];
      remaining = 0;
    } else {
      out.pop();
      remaining -= d;
    }
  }
  return out.length >= 2 ? out : [];
}

function s3dTrackGapPxFor(address) {
  const a = address ? (ctx.findAircraftByAddress(address) || ctx.aircraft().find(x => x.address === address)) : null;
  if (ctx.s3dTrueScaleEnabled() && a && ctx.getResolvedType(a) !== ctx.S3D_STATION_TYPE()) {
    const type = ctx.getResolvedType(a);
    const fallbackId = type === 1 ? 'glider' : type === 6 ? 'hangglider'
      : (type === 7 || type === 20) ? 'paraglider' : type === 3 ? 'helicopter'
      : type === 9 ? 'jet' : (type === 2 || type === 5 || type === 8) ? 'powered'
      : type === 13 ? 'drone' : null;
    const realSpan = ctx.S3D_TRUE_SPAN_M()[fallbackId];
    const zoom = (typeof ctx.s3dTerrainZoomBucket() === 'function')
      ? ctx.s3dTerrainZoomBucket()
      : (ctx.map3d()?.getZoom?.() ?? ctx.map()?.getZoom?.() ?? 12);
    const mpp = trackMetersPerPixel(a.lat, zoom);
    if (Number.isFinite(realSpan) && realSpan > 0 && mpp > 0) {
      return Math.max(12, Math.min(90, (realSpan / mpp) * 0.55));
    }
  }
  const selected = !!address && ctx.selectedTracks().has(a?.address || address);
  return ctx.S3D_TRACK_MARKER_GAP_PX() * ctx.s3dMarkerSizeFactor() * (selected ? 1 : (ctx.S3D_UNSELECTED_MARKER_SCALE() / ctx.S3D_SELECTED_MARKER_SCALE()));
}

function s3dLiveHeadPose(address) {
  const addr = ctx.canonicalAddress(address);
  if (!addr) return null;
  if (!ctx.replayActive() && ctx.followedAddress() && ctx.canonicalAddress(ctx.followedAddress()) === addr) {
    const fp = ctx.liveFollowDisplayPos(addr);
    if (fp && Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) {
      return { lat: fp.lat, lon: fp.lon, alt: Number.isFinite(fp.alt) ? fp.alt : null };
    }
  }
  const ex = ctx.map3dDomMarkers().get(`live:${addr}`)?._liveExtrap;
  if (ex && Number.isFinite(ex.lat) && Number.isFinite(ex.lon)) {
    return { lat: ex.lat, lon: ex.lon, alt: Number.isFinite(ex.alt) ? ex.alt : null };
  }
  // No extrapolation state (stale fix, or the marker is not gliding): use the
  // marker's current (possibly display-frozen) position, else the aircraft.
  // Returning something keeps the head/ground track joined to the dot.
  const item = ctx.map3dDomMarkers().get(`live:${addr}`);
  if (item && Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
    return { lat: item.lat, lon: item.lon, alt: Number.isFinite(item.alt) ? item.alt : null };
  }
  const a = ctx.findAircraftByAddress(addr) || ctx.aircraft().find(x => x.address === addr);
  if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
    return { lat: a.lat, lon: a.lon, alt: Number.isFinite(a.altitude) ? a.altitude : null };
  }
  return null;
}

function s3dTrackHeadSegment(end, pose, gapPx) {
  if (!Array.isArray(end) || !Number.isFinite(end[0]) || !Number.isFinite(end[1])) return null;
  if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon)) return null;
  const zoom = (typeof ctx.s3dTerrainZoomBucket() === 'function')
    ? ctx.s3dTerrainZoomBucket()
    : (ctx.map3d()?.getZoom?.() ?? ctx.map()?.getZoom?.() ?? 12);
  const gapM = trackMetersPerPixel(pose.lat, zoom) * gapPx;
  const d = ctx.distMeters(end[0], end[1], pose.lat, pose.lon);
  if (!(d > gapM + 1)) return null; // marker at (or behind) the tube end: nothing to extend
  const t = (d - gapM) / d;
  const alt = (Number.isFinite(end[2]) && Number.isFinite(pose.alt))
    ? end[2] + (pose.alt - end[2]) * t
    : end[2];
  return [
    [end[0], end[1], end[2]],
    [end[0] + (pose.lat - end[0]) * t, end[1] + (pose.lon - end[1]) * t, alt]
  ];
}

function s3dClearTrackHeads() {
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  for (const [, head] of ctx.s3dTrackHeads()) {
    group?.remove(head.mesh);
    ctx.s3dDisposeObject(head.mesh);
  }
  ctx.s3dTrackHeads().clear();
  for (const address of [...s3dShadowBridges.keys()]) s3dRemoveShadowBridge(address, group);
}

function s3dUpdateTrackHeads() {
  const THREE = ctx.s3dThree();
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  if (!THREE || !group || ctx.map3dPaused() || !ctx.map3dReady() || ctx.replayActive() || !ctx.tracksVisible() || ctx.followFpvActive()) {
    if (ctx.s3dTrackHeads().size) s3dClearTrackHeads();
    return;
  }
  const now = performance.now();
  if (now - ctx.s3dTrackHeadsAtMs < ctx.S3D_HEAD_UPDATE_MS()) return;
  ctx.s3dTrackHeadsAtMs = now;
  const seen = new Set();
  let changed = false;
  for (const [address, entry] of ctx.selectedTracks().entries()) {
    const anchor = ctx.s3dTrackEndAnchor().get(address);
    const pose = s3dLiveHeadPose(address);
    const seg = s3dTrackHeadSegment(anchor, pose, s3dTrackGapPxFor(address));
    // Unified ribbon: the strip tail follows the trimmed head pose in place
    // (no separate head tube), and the strip's static shadow keeps a ground
    // bridge so it stays joined to the gliding dot.
    const liveStrip = s3dLiveStripLast(address);
    if (liveStrip) {
      const head0 = ctx.s3dTrackHeads().get(address);
      if (head0) { group.remove(head0.mesh); ctx.s3dDisposeObject(head0.mesh); ctx.s3dTrackHeads().delete(address); }
      s3dUpdateLiveStripTail(liveStrip, seg ? seg[1] : null);
      // The strip's ground shadow connects through its own head instead of
      // the tube bridge: cap the reveal at the dot and move the cap sample
      // onto it, so the ground track glides with the marker in both
      // directions and never draws past it.
      s3dRemoveShadowBridge(address, group);
      if (pose) s3dSyncStripShadowHead(liveStrip, pose.lon, pose.lat);
      seen.add(address);
      changed = true;
      continue;
    }
    // The ground shadow follows the gliding head all the way to the ground
    // spot under the marker (not just to the gap-trimmed tube end).
    if (seg) s3dSyncShadowBridge(address, group, THREE, anchor, pose);
    else s3dRemoveShadowBridge(address, group);
    if (!seg) continue;
    seen.add(address);
    const color = entry.color || ctx.THEME.accent;
    const sig = `${seg[1][0].toFixed(5)}|${seg[1][1].toFixed(5)}|${(seg[1][2] ?? 0).toFixed(0)}|${color}`;
    const head = ctx.s3dTrackHeads().get(address);
    if (head && head.sig === sig) continue;
    if (head) { group.remove(head.mesh); ctx.s3dDisposeObject(head.mesh); ctx.s3dTrackHeads().delete(address); }
    const curve = s3dCurveFromPoints(seg);
    if (!curve) continue;
    const radius = s3dLineRadius(seg, ctx.S3D_TRACK_PX());
    if (!(radius > 0)) continue;
    const geom = new THREE.TubeGeometry(curve, Math.min(64, Math.max(8, curve.points.length * 4)), radius, 5, false);
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: new THREE.Color(ctx.s3dResolveColor(color, ctx.THEME.accent)), depthWrite: false }));
    group.add(mesh);
    ctx.s3dTrackHeads().set(address, { mesh, sig });
    changed = true;
  }
  for (const [address, head] of ctx.s3dTrackHeads()) {
    if (seen.has(address)) continue;
    group.remove(head.mesh); ctx.s3dDisposeObject(head.mesh); ctx.s3dTrackHeads().delete(address);
    changed = true;
  }
  // Same sweep for ground bridges: a deselected track is no longer visited by
  // the loop above, so its bridge used to linger in the scene until a full
  // clear (replay exit, tracks hidden, FPV...).
  for (const address of [...s3dShadowBridges.keys()]) {
    if (seen.has(address)) continue;
    s3dRemoveShadowBridge(address, group);
    changed = true;
  }
  if (changed) {
    try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
  }
}

function s3dPointSegmentDistance(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, vz = b.z - a.z;
  const wx = p.x - a.x, wy = p.y - a.y, wz = p.z - a.z;
  const len2 = vx * vx + vy * vy + vz * vz;
  const t = len2 > 0
    ? Math.max(0, Math.min(1, (wx * vx + wy * vy + wz * vz) / len2))
    : 0;
  return Math.hypot(wx - t * vx, wy - t * vy, wz - t * vz);
}

function s3dCurveDeviationM(curve, vecs, metersPerUnit, limitM = ctx.S3D_TRACK_SPLINE_MAX_DEVIATION_M()) {
  const THREE = ctx.s3dThree();
  if (!THREE || vecs.length < 3 || !curve?.getPoint) return 0;
  const samples = Math.min(1200, Math.max(32, vecs.length * 8));
  const probe = new THREE.Vector3();
  // Segment deltas and squared lengths are constant per segment: precompute
  // them once instead of rebuilding them for every sample (that was S x N
  // redundant vector math per check, run 5x/s per followed track).
  const segCount = vecs.length - 1;
  const sx = new Float64Array(segCount), sy = new Float64Array(segCount), sz = new Float64Array(segCount);
  const slen2 = new Float64Array(segCount);
  for (let j = 0; j < segCount; j++) {
    const a = vecs[j], b = vecs[j + 1];
    const vx = b.x - a.x, vy = b.y - a.y, vz = b.z - a.z;
    sx[j] = vx; sy[j] = vy; sz[j] = vz;
    slen2[j] = vx * vx + vy * vy + vz * vz;
  }
  const scaleOk = Number.isFinite(metersPerUnit) && metersPerUnit > 0;
  const limitU2 = scaleOk ? (limitM / metersPerUnit) ** 2 : Infinity;
  let worst2 = 0;
  for (let i = 0; i <= samples; i++) {
    curve.getPoint(i / samples, probe);
    const px = probe.x, py = probe.y, pz = probe.z;
    let nearest2 = Infinity;
    for (let j = 0; j < segCount; j++) {
      const ax = vecs[j].x, ay = vecs[j].y, az = vecs[j].z;
      const wx = px - ax, wy = py - ay, wz = pz - az;
      const len2 = slen2[j];
      let d2;
      if (len2 > 0) {
        const t = (wx * sx[j] + wy * sy[j] + wz * sz[j]) / len2;
        const tc = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = wx - tc * sx[j], dy = wy - tc * sy[j], dz = wz - tc * sz[j];
        d2 = dx * dx + dy * dy + dz * dz;
      } else {
        d2 = wx * wx + wy * wy + wz * wz;
      }
      if (d2 < nearest2) nearest2 = d2;
      if (nearest2 === 0) break;
    }
    if (!Number.isFinite(nearest2)) continue;
    if (nearest2 > worst2) worst2 = nearest2;
    if (worst2 > limitU2) return Math.sqrt(worst2) * metersPerUnit;
  }
  return Math.sqrt(worst2) * metersPerUnit;
}

function s3dPolylineCurve(vecs) {
  const THREE = ctx.s3dThree();
  const curve = new THREE.Curve();
  curve.points = vecs;
  curve.arcLengthDivisions = Math.max(200, vecs.length * 4);
  curve.getPoint = (t, target = new THREE.Vector3()) => {
    if (!vecs.length) return target.set(0, 0, 0);
    if (vecs.length === 1) return target.copy(vecs[0]);
    const u = Math.max(0, Math.min(1, t)) * (vecs.length - 1);
    const i = Math.min(vecs.length - 2, Math.floor(u));
    return target.copy(vecs[i]).lerp(vecs[i + 1], u - i);
  };
  curve.userData = { linearized: true };
  return curve;
}

function s3dRoundedCornerCurve(vecs, metersPerUnit, trimMeters = ctx.S3D_TRACK_SPLINE_MAX_DEVIATION_M()) {
  const THREE = ctx.s3dThree();
  if (!THREE || !vecs || vecs.length < 2) return null;
  const points = [vecs[0].clone()];
  let roundedCorners = 0;
  for (let i = 1; i < vecs.length - 1; i++) {
    const prev = vecs[i - 1], cur = vecs[i], next = vecs[i + 1];
    const inDir = cur.clone().sub(prev);
    const outDir = next.clone().sub(cur);
    const inLen = inDir.length();
    const outLen = outDir.length();
    if (!(inLen > 0) || !(outLen > 0)) { points.push(cur.clone()); continue; }
    inDir.divideScalar(inLen);
    outDir.divideScalar(outLen);
    const theta = Math.acos(Math.max(-1, Math.min(1, inDir.dot(outDir))));
    // Hairpins are corners too: thermal circling is a near-reversal, and the
    // old theta > 2.4 skip left exactly those pointy. Only a straight run is
    // left alone now; near a full reversal the bezier is a thin sliver, so
    // shrink the trim instead of skipping the corner.
    if (theta < 0.12) { points.push(cur.clone()); continue; }
    const reversalScale = Math.min(1, Math.max(0.2, (Math.PI - theta) / 0.9));
    const trim = Math.min((trimMeters * reversalScale) / metersPerUnit, inLen * 0.25, outLen * 0.25);
    if (!(trim > 0)) { points.push(cur.clone()); continue; }
    const p0 = cur.clone().addScaledVector(inDir, -trim);
    const p2 = cur.clone().addScaledVector(outDir, trim);
    const steps = Math.max(2, Math.min(6, Math.ceil(theta / (Math.PI / 18))));
    for (let s = 0; s <= steps; s++) {
      if (s === 0) { points.push(p0.clone()); continue; }
      const t = s / steps, u = 1 - t;
      points.push(p0.clone().multiplyScalar(u * u)
        .addScaledVector(cur, 2 * u * t)
        .addScaledVector(p2, t * t));
    }
    roundedCorners++;
  }
  points.push(vecs[vecs.length - 1].clone());
  const curve = s3dPolylineCurve(points);
  curve.userData = { rounded: true, roundedCorners, trimMeters };
  return curve;
}

// Corner trim for the 3D track curve is fixed metres, NOT pixels at the
// current zoom: the zoom-derived trim changed the shape of historical track on
// every zoom bucket, and (with the whole-track curve-type test) made history
// redraw as it was panned/zoomed.
const S3D_TRACK_CURVE_TRIM_M = 80;

// Chaikin-smooth array-form fixes for curve building: sparse fixes (server-
// thinned live tracks, ~100-600 m apart) joined straight read as jagged
// zigzags, and the rounded-curve 80 m trim caps at 25% of each segment so it
// barely shows there. Chaikin cuts are local (append-stable) and a pure
// function of the points, so history cannot morph on rebuild/zoom.
function s3dChaikinSmoothArrays(points) {
  const objs = points.map(p => ({ lat: p[0], lon: p[1], alt: p[2], tsMs: (p[3] || 0) * 1000, cumDistM: 0 }));
  return smoothStripPoints(objs, 2400).map(p => [p.lat, p.lon, p.alt, p.tsMs / 1000]);
}

function s3dCurveFromPoints(points) {
  const THREE = ctx.s3dThree();
  if (!THREE || !window.maplibregl?.MercatorCoordinate) return null;
  const valid = s3dChaikinSmoothArrays(s3dSimplifyPoints(fillTrackAltitudes(points), 600));
  if (valid.length < 2) return null;
  const rawVecs = valid.map(p => {
    const elevation = s3dTrackCentreAltitude(p[1], p[0], p[2]);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([p[1], p[0]], elevation);
    return new THREE.Vector3(mc.x, mc.y, mc.z);
  });
  // Drop exact consecutive duplicates (stationary ground fixes render to the
  // same lat/lon + ground+clearance altitude). A zero-length first segment
  // gives TubeGeometry a zero first tangent, and three's Frenet propagation
  // then keeps every frame zero — the tube collapses onto its centreline and
  // rasterises nothing, even though the geometry is finite and in-scene.
  let vecs = rawVecs.filter((v, i) => i === 0 || v.distanceToSquared(rawVecs[i - 1]) > 0);
  if (vecs.length < 2) return null;
  const ref = maplibregl.MercatorCoordinate.fromLngLat([valid[0][1], valid[0][0]]);
  const unitsPerMeter = ref.meterInMercatorCoordinateUnits?.();
  // The simplified fixes are needed again by the caller (ground-shadow
  // sampling): hand them back on the curve instead of running DP twice.
  const keepValid = curve => { if (curve) curve.__validPoints = valid; return curve; };
  if (!Number.isFinite(unitsPerMeter) || unitsPerMeter <= 0) {
    return keepValid(new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.5));
  }
  // The rounded-corner polyline is the ONLY smooth option here. It is local
  // (each corner independent), can never overshoot the fix polyline, and is
  // stable under appends. The old choice - CatmullRom if its whole-track
  // deviation was within budget, else rounded, else linear - could flip on
  // ANY rebuild (one appended fix, a replay refetch, a zoom bucket change)
  // and visibly redraw all history at once.
  const rounded = s3dRoundedCornerCurve(vecs, 1 / unitsPerMeter, S3D_TRACK_CURVE_TRIM_M);
  if (rounded) return keepValid(rounded);
  return keepValid(s3dPolylineCurve(vecs));
}

function s3dCurvePoints(points) {
  const curve = s3dCurveFromPoints(points);
  if (!curve) return null;
  return curve.getPoints(Math.min(420, Math.max(2, curve.points.length * 2)));
}

function s3dLineRadius(points, widthPx) {
  const valid = (points || []).find(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (!valid || !window.maplibregl?.MercatorCoordinate || !ctx.map3d()) return 0;
  const mc = maplibregl.MercatorCoordinate.fromLngLat([valid[1], valid[0]]);
  const metersPerPixel = 40075016.686 * Math.cos(valid[0] * Math.PI / 180) /
    (512 * Math.pow(2, ctx.map3d().getZoom()));
  return mc.meterInMercatorCoordinateUnits() * metersPerPixel * (widthPx || ctx.S3D_TRACK_PX()) / 2;
}

function s3dResizeThreeLines(zoom) {
  if (!ctx.s3dArrowLayer() || !Number.isFinite(zoom)) return;
  // Cheap when nothing changed (one integer compare): drops track shadows onto
  // freshly loaded terrain without waiting for a tube rebuild.
  s3dRefreshShadowTerrain();
  // Rebuilt tubes already bake in the current zoom. Skip the per-ring rescan
  // unless the camera zoom actually changed since the last resize.
  if (ctx.s3dArrowLayer().lastLineZoom === zoom) return;
  ctx.s3dArrowLayer().lastLineZoom = zoom;
  const rescaleTube = (tube) => {
      const info = tube.userData.lineGeom;
      if (!info) return;
      const radius = info.baseRadius * Math.pow(2, info.baseZoom - zoom);
      if (!(radius > 0) || Math.abs(radius - info.currentRadius) / info.currentRadius < 1e-4) return;
      const ratio = radius / info.baseRadius;
      const pos = tube.geometry.attributes.position.array;
      const base = info.basePositions;
      const centers = info.centers;
      const stride = info.ringStride;
      for (let ring = 0; ring < centers.length / 3; ring++) {
        const cx = centers[ring * 3], cy = centers[ring * 3 + 1], cz = centers[ring * 3 + 2];
        for (let k = 0; k < stride; k += 3) {
          const idx = ring * stride + k;
          pos[idx] = cx + (base[idx] - cx) * ratio;
          pos[idx + 1] = cy + (base[idx + 1] - cy) * ratio;
          pos[idx + 2] = cz + (base[idx + 2] - cz) * ratio;
        }
      }
      tube.geometry.attributes.position.needsUpdate = true;
      info.currentRadius = radius;
  };
  for (const group of Object.values(ctx.s3dArrowLayer().lines || {})) {
    for (const tube of group.children || []) rescaleTube(tube);
  }
  // Ground shadow ribbons are screen-space now: only their resolution
  // uniform depends on the viewport, so a zoom/resize just refreshes it.
  for (const group of [ctx.s3dArrowLayer().lines?.tracks, ctx.s3dArrowLayer().lines?.replay, ctx.s3dArrowLayer().lines?.progress]) {
    s3dWalkGroundShadows(group, (obj) => s3dRefreshShadowUniforms(obj));
  }
  for (const bridge of s3dShadowBridges.values()) s3dRefreshShadowUniforms(bridge.mesh);
  // Volume base tubes (task cylinders + airspace) get the same constant
  // screen-width treatment; they carry lineGeom info like track tubes.
  for (const root of [ctx.s3dArrowLayer().taskGroup, ctx.s3dArrowLayer().airspaceGroup]) {
    if (!root) continue;
    const walk = (o) => {
      if (o?.isMesh && o.userData?.lineGeom) rescaleTube(o);
      for (const c of o?.children || []) walk(c);
    };
    walk(root);
  }
}

function s3dVarioTrackColors(points, fallbackColor) {
  const n = points?.length || 0;
  const colors = new Array(n).fill(fallbackColor);
  if (!ctx.varioTrackMode() || n < 2) return colors;
  for (let i = 1; i < n; i++) {
    const p0 = points[i - 1], p1 = points[i];
    const t0 = Number(p0[3]), t1 = Number(p1[3]);
    const dt = t1 - t0;
    const climb = (Number.isFinite(p0[2]) && Number.isFinite(p1[2]) &&
      Number.isFinite(t0) && Number.isFinite(t1) && dt > 0 && dt < 300)
      ? (p1[2] - p0[2]) / dt : null;
    colors[i] = ctx.varioColor(climb);
  }
  colors[0] = colors[1];
  return colors;
}

function s3dVarioRgb(THREE, value, fallback) {
  const raw = ctx.s3dResolveColor(value, fallback);
  let rgb = ctx.s3dVarioRgbCache().get(raw);
  if (!rgb) {
    const c = new THREE.Color(raw);
    rgb = [c.r, c.g, c.b];
    ctx.s3dVarioRgbCache().set(raw, rgb);
  }
  return rgb;
}

// Colours are anchored to the fix polyline, not to the ring index fraction:
// ring i is matched to its segment along the path and takes that segment's
// colour. Appending new fixes therefore never re-colours history (the old
// `(i / steps) * (colors.length - 1)` mapping shifted every historical band
// whenever the track grew).
//
// The match maps each ring's arc-length fraction onto the fix polyline's
// cumulative length. Not a nearest-segment projection: on a self-overlapping
// path (thermal circles seen from above) a ring often projects NEGATIVE on the
// current segment, and a projection pointer froze there forever - every later
// ring, including the rest of the thermal, inherited one cool colour. Arc
// length is monotone by construction (the pointer only advances, zero-length
// segments pass in one step) and still respects the actual fix spacing, which
// is what the old uniform `(i / steps) * (colors.length - 1)` fraction got
// wrong on Douglas-Peucker output (dense fixes in turns, sparse on straights).
function s3dApplyVarioVertexColors(geom, steps, colors, fallbackColor, THREE, centers, fixXY) {
  if (!ctx.varioTrackMode() || !colors || colors.length < 2) return false;
  const radial = geom.parameters?.radialSegments ?? 5;
  const count = geom.attributes.position.count;
  const expected = (steps + 1) * (radial + 1);
  if (count !== expected || !centers || !fixXY || fixXY.length < 4) return false;
  const palette = colors.map(c => s3dVarioRgb(THREE, c, fallbackColor));
  const attr = new Float32Array(count * 3);
  const n = fixXY.length / 2;
  const cum = new Float64Array(n);
  for (let k = 1; k < n; k++) {
    cum[k] = cum[k - 1] + Math.hypot(fixXY[k * 2] - fixXY[(k - 1) * 2], fixXY[k * 2 + 1] - fixXY[(k - 1) * 2 + 1]);
  }
  const total = cum[n - 1];
  let seg = 0;
  for (let i = 0; i <= steps; i++) {
    const target = steps > 0 ? (i / steps) * total : 0;
    while (seg < n - 2 && cum[seg + 1] <= target) seg++;
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 0 ? Math.max(0, Math.min(1, (target - cum[seg]) / segLen)) : 0;
    // colors[k] is the colour of segment k-1 -> k, so segment `seg` is
    // colours[seg + 1]. Half a segment of offset centres the ramp: exact at
    // each segment's midpoint, continuous across fixes.
    const f = Math.max(0, Math.min(colors.length - 1, seg + 0.5 + t));
    const a = Math.min(colors.length - 1, Math.floor(f));
    const b = Math.min(colors.length - 1, a + 1);
    const ca = palette[a], cb = palette[b];
    const mix = f - a;
    const r = ca[0] + (cb[0] - ca[0]) * mix;
    const g = ca[1] + (cb[1] - ca[1]) * mix;
    const bl = ca[2] + (cb[2] - ca[2]) * mix;
    for (let j = 0; j <= radial; j++) {
      const k = (i * (radial + 1) + j) * 3;
      attr[k] = r;
      attr[k + 1] = g;
      attr[k + 2] = bl;
    }
  }
  geom.setAttribute('color', new THREE.BufferAttribute(attr, 3));
  return true;
}

function s3dThreeSegmentSignature(seg) {
  // Zoom is handled by s3dResizeThreeLines(); including it here only forced
  // full tube rebuilds while zooming.
  const points = seg?.points;
  const color = ctx.s3dResolveColor(seg?.color, ctx.THEME.accent);
  const width = seg?.widthPx ?? ctx.S3D_TRACK_PX();
  const opacity = seg?.opacity ?? 0.95;
  let hash = 2166136261;
  const key = String(seg?.key ?? '');
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0;
  }
  // s3dTerrainVersion deliberately excluded (Dec 12 2026): including it made
  // every DEM burst during zoom/rotate dispose+rebuild every tube, so tracks
  // flickered/vanished while tiles streamed at the new angle. DEM lift
  // refreshes on the next points/style rebuild (live appends rebuild often).
  // The terrain zoom bucket is excluded for the same reason (Dec 22 2026):
  // the curve no longer depends on the current zoom (fixed-metre corner trim),
  // so a bucket change only forced rebuilds - and each rebuild re-fit the
  // whole track, which is what made history visibly redraw while zooming.
  // Shadow toggle is part of the style key so flipping it rebuilds the tubes
  // (the ground shadow is a child of each tube mesh).
  const styleKey = `${points?.length || 0}|${color}|${width}|${opacity}|${ctx.varioTrackMode() ? 1 : 0}|${ctx.s3dMarkerSizeFactor()}|${ctx.s3dTrueScaleEnabled() ? 1 : 0}|${ctx.s3dTrackShadow() ? 1 : 0}`;
  for (let i = 0; i < styleKey.length; i++) {
    hash = Math.imul(hash ^ styleKey.charCodeAt(i), 16777619) >>> 0;
  }
  hash = Math.imul(hash ^ ctx.s3dHashTrackPoints(points), 16777619) >>> 0;
  return hash.toString(36);
}

// Ground shadow under a 3D track: the same path clamped onto the terrain and
// drawn as a cheap unlit line (flyxc's trick - it draws its track a second time
// on an on-the-ground layer). Terrain comes from the shared cached
// s3dQueryTerrainElevation; the path is densified so long simplified legs
// follow ridges/valleys instead of cutting straight through them.
const S3D_SHADOW_SPACING_M = 120;
const S3D_SHADOW_MAX_POINTS = 1500;
// Sit slightly above the terrain mesh to avoid z-fighting with it.
const S3D_SHADOW_LIFT_M = 6;
const S3D_SHADOW_COLOR = 0x2a3a4a;   // slightly lighter than original
// WebGL lines are always 1 px, so the shadow is drawn as a flat ribbon (two
// vertices per sample) whose width is baked at the current zoom.
const S3D_SHADOW_WIDTH_PX = 1.5;
// Opaque-pass layering (depthTest is off for all of it): ground shadows below
// the ground spot dots (-4), which stay below track lines (-3..-1) and marker
// models (>=0). Shadows sharing -4 with the dots let the later-created shadow
// material paint over the dot.
const S3D_GROUND_SHADOW_ORDER = -5;

function s3dShadowLonDelta(lon0, lon1) {
  let d = lon1 - lon0;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}

function s3dShadowLegMeters(a, b) {
  const cosLat = Math.cos(((a[0] + b[0]) / 2) * Math.PI / 180);
  return Math.hypot(s3dShadowLonDelta(a[1], b[1]) * cosLat * 111320, (b[0] - a[0]) * 111320);
}

// points: [lat, lon, alt?] fixes. Returns [lon, lat, fallbackAlt] samples; the
// fallback (the track's own altitude) is used while DEM tiles are missing so
// the shadow sits at the track instead of being buried at sea level.
function s3dGroundShadowSamples(points) {
  const valid = (points || []).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (valid.length < 2) return [];
  let totalM = 0;
  for (let i = 1; i < valid.length; i++) totalM += s3dShadowLegMeters(valid[i - 1], valid[i]);
  if (!(totalM > 0)) return [];
  const spacing = Math.max(S3D_SHADOW_SPACING_M, totalM / S3D_SHADOW_MAX_POINTS);
  const altOf = p => (Number.isFinite(p?.[2]) ? p[2] : 0);
  const out = [[valid[0][1], valid[0][0], altOf(valid[0])]];
  for (let i = 1; i < valid.length; i++) {
    const a = valid[i - 1], b = valid[i];
    const steps = Math.max(1, Math.ceil(s3dShadowLegMeters(a, b) / spacing));
    const dLon = s3dShadowLonDelta(a[1], b[1]);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      out.push([a[1] + dLon * t, a[0] + (b[0] - a[0]) * t, altOf(a) + (altOf(b) - altOf(a)) * t]);
    }
  }
  return out;
}

// Terrain-aware shadow refresh: the tube signature deliberately excludes the
// terrain version (a DEM burst must not rebuild every tube), so a shadow built
// before its DEM tiles landed would stay at its fallback altitude forever.
// Re-sample the stored points in place instead - no tube rebuild - whenever
// the terrain version changes and some shadow sample is still unresolved.
let s3dShadowTerrainVersion = -1;
let s3dShadowStableVersion = -1;
let s3dShadowStableSinceMs = 0;
let s3dShadowUnresolved = 0;
// Re-drape only after the terrain version has been stable this long. DEM
// tiles land continuously while the camera moves (pan/zoom/rotate, and the
// cinematic director, whose per-frame jumpTo never registers as "moving"), and
// every version bump used to rewrite every shadow vertex - that rewrite is the
// flicker. At rest the repair runs once and stops.
const S3D_SHADOW_REPAIR_SETTLE_MS = 1500;

function s3dShadowSamplePosition(sample) {
  // Footprint max, not the point sample: the rendered terrain mesh is coarser
  // than the DEM query and overshoots on ridges, so a point-height shadow ends
  // up half-buried under it (measured ~830 of ~1700 px visible at Bir). The
  // airspace/task volume bases use this same footprint max + clearance process.
  // The footprint is sampled from the zoom-independent z12 cache (fixed 90 m
  // taps): the live footprint query follows DEM LOD, so the shadow reshaped
  // and flickered on every zoom/pan as tiles refined, and exact point height
  // alone sinks under the coarse low-zoom mesh. Live query is only the
  // fallback until a z12 tile has loaded.
  let elev = null;
  let trusted = false;
  if (typeof ctx.aglGroundElevation === 'function') {
    const dLat = 90 / 111320;
    const dLon = 90 / (111320 * Math.max(0.2, Math.cos(sample[1] * Math.PI / 180)));
    for (const [lng, lat] of [
      [sample[0], sample[1]],
      [sample[0] + dLon, sample[1]], [sample[0] - dLon, sample[1]],
      [sample[0], sample[1] + dLat], [sample[0], sample[1] - dLat],
    ]) {
      const e = ctx.aglGroundElevation(lng, lat);
      // The z12 cache returns null for a missing tile, so a 0 here is real
      // sea-level ground (Schiphol reads ~0 m) - only the live fallback below
      // uses 0 as its "tile not loaded" sentinel.
      if (Number.isFinite(e)) {
        trusted = true;
        elev = elev == null ? e : Math.max(elev, e);
      }
    }
  }
  if (elev == null) {
    const fb = ctx.s3dTerrainFootprintMaxM(sample[0], sample[1]);
    if (Number.isFinite(fb) && fb !== 0) { elev = fb; trusted = true; }
  }
  // 0 is MapLibre's "tile not loaded yet" sentinel for the live query, not sea
  // level (same convention as the ground-stick markers) - keep the fallback
  // until real DEM data arrives, or the shadow sits at sea level under the
  // terrain.
  const resolved = trusted && Number.isFinite(elev);
  const mc = maplibregl.MercatorCoordinate.fromLngLat([sample[0], sample[1]],
    (resolved ? elev : sample[2]) + S3D_SHADOW_LIFT_M);
  return { x: mc.x, y: mc.y, z: mc.z, resolved };
}

function s3dWalkGroundShadows(object, visit) {
  for (const child of object?.children || []) {
    const ground = child.userData?.groundShadow;
    if (ground) visit(child, ground);
    if (child.children?.length) s3dWalkGroundShadows(child, visit);
  }
}

let s3dShadowLastRewriteMs = 0;
function s3dRefreshShadowTerrain() {
  if (s3dShadowUnresolved <= 0) return;
  // No mid-gesture block any more: samples now come from the zoom-independent
  // z12 cache, so a rewrite during pan/zoom only ever moves a sample from its
  // fallback altitude to its stable ground height (once). Blocking here left
  // unresolved samples sitting at track altitude — coincident with the track
  // ribbon, flickering — for the whole gesture (user report Dec 23 2026).
  // While anything is unresolved, re-sample on a 500 ms throttle even when
  // the MapLibre terrain version has not changed (z12 tile loads do not bump
  // it), so shadows settle promptly instead of on the 16 s retry.
  const version = ctx.s3dTerrainVersion();
  if (version === s3dShadowTerrainVersion && s3dShadowUnresolved <= 0) return;
  const now = performance.now();
  if (version !== s3dShadowStableVersion) {
    s3dShadowStableVersion = version;
    s3dShadowStableSinceMs = now;
    // Re-render once the settle window has passed even if the map is idle.
    if (s3dShadowRetryTimer === null) {
      s3dShadowRetryTimer = setTimeout(() => {
        s3dShadowRetryTimer = null;
        try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
      }, S3D_SHADOW_REPAIR_SETTLE_MS + 100);
    }
    return;
  }
  if (now - s3dShadowStableSinceMs < S3D_SHADOW_REPAIR_SETTLE_MS) return;
  if (s3dShadowUnresolved > 0 && now - s3dShadowLastRewriteMs < 500) return;
  s3dShadowLastRewriteMs = now;
  s3dShadowTerrainVersion = version;
  const lines = ctx.s3dArrowLayer()?.lines;
  if (!lines) return;
  let unresolved = 0;
  for (const group of [lines.tracks, lines.replay, lines.progress]) {
    s3dWalkGroundShadows(group, (line, ground) => {
      if (ground.frozen) return;
      const attr = line.geometry?.getAttribute?.('position');
      if (!attr) return;
      let missing = 0;
      // Ribbon shadow: two vertices per sample around the terrain position.
      const { centers } = ground;
      for (let i = 0; i < ground.samples.length; i++) {
        const pos = s3dShadowSamplePosition(ground.samples[i]);
        if (!pos.resolved) { missing++; continue; }
        centers[i * 3] = pos.x;
        centers[i * 3 + 1] = pos.y;
        centers[i * 3 + 2] = pos.z;
      }
      // Attributes follow the centres: vertex positions and segment directions.
      s3dFillShadowRibbon(attr.array, ground.nexts, centers, ground.samples.length);
      ground.unresolved = missing;
      unresolved += missing;
      if (ground.freezeOnResolve && missing === 0) ground.frozen = true;
      attr.needsUpdate = true;
      ground.nextAttr.needsUpdate = true;
    });
  }
  s3dShadowUnresolved = unresolved;
  if (unresolved > 0) s3dScheduleShadowRetry();
}

// Null terrain queries are cached for 15 s (S3D_TERRAIN_NULL_TTL_MS), so a
// re-sample right after a DEM burst can still see the cached miss. Retry once
// past that TTL while anything is unresolved.
let s3dShadowRetryTimer = null;
function s3dScheduleShadowRetry() {
  if (s3dShadowRetryTimer !== null) return;
  s3dShadowRetryTimer = setTimeout(() => {
    s3dShadowRetryTimer = null;
    if (s3dShadowUnresolved <= 0) return;
    s3dShadowTerrainVersion = -1;
    s3dShadowStableVersion = -1;
    try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
  }, 16000);
}

// Shadow samples walked along the CURVE (the same smooth path as the tube),
// not the simplified fix polyline: the old 120 m-spaced straight segments
// between Douglas-Peucker fixes were visibly pointy at turns while the tube
// above them was smooth.
function s3dCurveGroundSamples(curve) {
  const Mc = window.maplibregl?.MercatorCoordinate;
  if (!Mc || typeof curve?.getPointAt !== 'function') return null;
  let len = 0;
  try { len = curve.getLength(); } catch (_) { return null; }
  if (!(len > 0)) return null;
  let unitsPerMeter = 0;
  try {
    const p0 = curve.getPointAt(0);
    const ll0 = new Mc(p0.x, p0.y, 0).toLngLat();
    unitsPerMeter = Mc.fromLngLat([ll0.lng, ll0.lat]).meterInMercatorCoordinateUnits();
  } catch (_) { return null; }
  if (!(unitsPerMeter > 0)) return null;
  const totalM = len / unitsPerMeter;
  const spacing = Math.max(S3D_SHADOW_SPACING_M, totalM / S3D_SHADOW_MAX_POINTS);
  const n = Math.max(2, Math.min(S3D_SHADOW_MAX_POINTS, Math.ceil(totalM / spacing) + 1));
  const out = [];
  try {
    for (let i = 0; i < n; i++) {
      const pt = curve.getPointAt(i / (n - 1));
      const mc = new Mc(pt.x, pt.y, pt.z);
      const ll = mc.toLngLat();
      out.push([ll.lng, ll.lat, mc.toAltitude()]);
    }
  } catch (_) { return null; }
  return out;
}

// Per-sample unit perpendicular (XY) of the ribbon path, flat on the ground.
function s3dCreateTrackShadow(curve, THREE, renderOrder, opacity = 1) {
  if (!window.maplibregl?.MercatorCoordinate) return null;
  const samples = s3dCurveGroundSamples(curve) || s3dGroundShadowSamples(curve?.__validPoints);
  return s3dShadowMeshFromSamples(samples, THREE, renderOrder, opacity);
}
// Ground shadows are SCREEN-SPACE ribbons: the 1.5 px width is expanded in the
// vertex shader from the projected centre line, never baked into world-space
// coordinates. A world-space offset stored in Float32 Mercator positions
// collapsed the ribbon to zero width once the offset fell below one float32
// ulp (all segments at z16+), and the constant-width rescale it needed went
// 16x wrong whenever a mesh was built around a zoom change (baseZoom stale).
function s3dShadowMaterial(THREE) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(S3D_SHADOW_COLOR) },
      uOpacity: { value: 1 },
      uWidthPx: { value: S3D_SHADOW_WIDTH_PX },
      uResolution: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: [
      'attribute vec3 aNext;',
      'attribute float aSide;',
      'uniform float uWidthPx;',
      'uniform vec2 uResolution;',
      'void main() {',
      '  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '  vec4 clipNext = projectionMatrix * modelViewMatrix * vec4(aNext, 1.0);',
      '  vec2 dirPx = (clipNext.xy / clipNext.w - clip.xy / clip.w) * uResolution;',
      '  float len = length(dirPx);',
      '  vec2 dir = len > 1e-6 ? dirPx / len : vec2(1.0, 0.0);',
      '  vec2 perp = vec2(-dir.y, dir.x);',
      '  vec2 offNdc = perp * uWidthPx / uResolution;',
      '  gl_Position = clip + vec4(offNdc * aSide * clip.w, 0.0, 0.0);',
      '}',
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 uColor;',
      'uniform float uOpacity;',
      'void main() { gl_FragColor = vec4(uColor, uOpacity); }',
    ].join('\n'),
    // Opaque pass + no depth write + negative renderOrder: terrain depth
    // still occludes, markers and track lines draw over it by order.
    transparent: false,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
  });
}

// Fill the ribbon attributes: two vertices per centre (aSide -1/+1) and the
// next centre for the segment direction (previous for the last sample).
function s3dFillShadowRibbon(positions, nexts, centers, n) {
  for (let i = 0; i < n; i++) {
    const ni = i + 1 < n ? i + 1 : Math.max(0, i - 1);
    const c = i * 3;
    for (let s = 0; s < 2; s++) {
      const k = (i * 2 + s) * 3;
      positions[k] = centers[c];
      positions[k + 1] = centers[c + 1];
      positions[k + 2] = centers[c + 2];
      nexts[k] = centers[ni * 3];
      nexts[k + 1] = centers[ni * 3 + 1];
      nexts[k + 2] = centers[ni * 3 + 2];
    }
  }
}

function s3dRefreshShadowUniforms(mesh) {
  const u = mesh?.material?.uniforms;
  if (!u?.uResolution) return;
  const cvs = ctx.map3d()?.getCanvas?.();
  if (!cvs || !(cvs.width > 0) || !(cvs.height > 0)) return;
  u.uResolution.value.set(cvs.width, cvs.height);
  const pr = cvs.width / Math.max(1, cvs.clientWidth || cvs.width);
  u.uWidthPx.value = S3D_SHADOW_WIDTH_PX * pr;
}

// Shadow ribbon from ground samples [[lon, lat, fallbackAlt], ...] (shared by
// tubes and the unified line strips in both live and replay modes).
function s3dShadowMeshFromSamples(samples, THREE, renderOrder, opacity = 1, opts = {}) {
  if (!window.maplibregl?.MercatorCoordinate) return null;
  if (!samples || samples.length < 2) return null;
  const n = samples.length;
  const centers = new Float32Array(n * 3);
  let unresolved = 0;
  const resolvedZ = new Float32Array(n);
  const isResolved = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const pos = s3dShadowSamplePosition(samples[i]);
    centers[i * 3] = pos.x;
    centers[i * 3 + 1] = pos.y;
    resolvedZ[i] = pos.z;
    isResolved[i] = pos.resolved ? 1 : 0;
    if (!pos.resolved) unresolved++;
  }
  // Unresolved samples (DEM not loaded yet) would sit at the TRACK altitude,
  // i.e. exactly under the track line - at high zoom the shadow then reads as
  // "disappeared"/"touching the track line high up". Hold the nearest
  // resolved ground height instead; the retry loop re-drapes when tiles land.
  let prevZ = null;
  for (let i = 0; i < n; i++) {
    if (isResolved[i]) prevZ = resolvedZ[i];
    else if (prevZ != null) resolvedZ[i] = prevZ;
  }
  let nextZ = null;
  for (let i = n - 1; i >= 0; i--) {
    if (isResolved[i]) nextZ = resolvedZ[i];
    else if (nextZ != null) resolvedZ[i] = nextZ;
  }
  for (let i = 0; i < n; i++) centers[i * 3 + 2] = resolvedZ[i];
  const radius = s3dLineRadius([[samples[0][1], samples[0][0]]], S3D_SHADOW_WIDTH_PX);
  if (!(radius > 0)) return null;
  const positions = new Float32Array(n * 2 * 3);
  const nexts = new Float32Array(n * 2 * 3);
  const sides = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { sides[i * 2] = -1; sides[i * 2 + 1] = 1; }
  s3dFillShadowRibbon(positions, nexts, centers, n);
  const indices = new Uint16Array((n - 1) * 6);
  for (let i = 0; i < n - 1; i++) {
    const k = i * 6, v = i * 2;
    indices[k] = v; indices[k + 1] = v + 1; indices[k + 2] = v + 2;
    indices[k + 3] = v + 1; indices[k + 4] = v + 3; indices[k + 5] = v + 2;
  }
  const geom = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(positions, 3);
  const nextAttr = new THREE.BufferAttribute(nexts, 3);
  geom.setAttribute('position', attr);
  geom.setAttribute('aNext', nextAttr);
  geom.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  const mat = s3dShadowMaterial(THREE);
  mat.uniforms.uOpacity.value = opacity;
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = renderOrder;
  mesh.frustumCulled = false;
  s3dRefreshShadowUniforms(mesh);
  // Cumulative distance per sample: strip shadows reveal by DISTANCE at the
  // playhead, and the samples are only approximately uniform (each polyline
  // leg is split into ceil(legM/spacing) even steps), so an index fraction
  // would drift from the true tip. s3dShadowLegMeters takes [lat, lon].
  const cumDistM = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    cumDistM[i] = cumDistM[i - 1] + s3dShadowLegMeters(
      [samples[i - 1][1], samples[i - 1][0]], [samples[i][1], samples[i][0]]);
  }
  mesh.userData.groundShadow = {
    samples, unresolved, centers, positions, attr, nexts, nextAttr, cumDistM,
    // Strip shadows freeze once every sample resolves from the z12 cache:
    // after that their centres never rewrite again (no refresh churn).
    freezeOnResolve: !!opts.freezeOnResolve,
    frozen: false,
  };
  if (unresolved) {
    s3dShadowUnresolved += unresolved;
    s3dShadowTerrainVersion = -1; // let the next frame retry with current DEM
  }
  return mesh;
}

// Only the real track lines get a ground shadow - not the progress ribbon
// (it retraces the same path and would double the shadow) and not the
// station-range decoration.
function s3dTrackShadowGroup(group) {
  const lines = ctx.s3dArrowLayer()?.lines;
  return !!lines && (group === lines.tracks || group === lines.replay);
}

// Shadow head: joins the last tube shadow point to the gliding ground spot of
// the marker. Path samples are refreshed with the head (~5 Hz); only the final
// vertex is re-joined to the ground spot every frame so the shadow stays
// connected to the dot between refreshes.
const s3dShadowBridges = new Map(); // address -> ribbon bridge state

function s3dRemoveShadowBridge(address, group) {
  const bridge = s3dShadowBridges.get(address);
  if (!bridge) return;
  group?.remove(bridge.mesh);
  ctx.s3dDisposeObject(bridge.mesh);
  s3dShadowBridges.delete(address);
}

function s3dSyncShadowBridge(address, group, THREE, anchor, pose) {
  if (!ctx.s3dTrackShadow() || !anchor || !pose || !window.maplibregl?.MercatorCoordinate) {
    s3dRemoveShadowBridge(address, group);
    return;
  }
  const endAlt = Number.isFinite(pose.alt) ? pose.alt : anchor[2];
  const samples = s3dGroundShadowSamples([anchor, [pose.lat, pose.lon, endAlt]]);
  if (samples.length < 2) {
    s3dRemoveShadowBridge(address, group);
    return;
  }
  let bridge = s3dShadowBridges.get(address);
  if (!bridge || bridge.capacity < samples.length) {
    if (bridge) {
      group.remove(bridge.mesh);
      ctx.s3dDisposeObject(bridge.mesh);
      s3dShadowBridges.delete(address);
    }
    const cap = Math.max(samples.length, 32);
    const geom = new THREE.BufferGeometry();
    const positions = new Float32Array(cap * 2 * 3);
    const nexts = new Float32Array(cap * 2 * 3);
    const sides = new Float32Array(cap * 2);
    for (let i = 0; i < cap; i++) { sides[i * 2] = -1; sides[i * 2 + 1] = 1; }
    const attr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
    const nextAttr = new THREE.BufferAttribute(nexts, 3).setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('position', attr);
    geom.setAttribute('aNext', nextAttr);
    geom.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
    const indices = new Uint16Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) {
      const k = i * 6, v = i * 2;
      indices[k] = v; indices[k + 1] = v + 1; indices[k + 2] = v + 2;
      indices[k + 3] = v + 1; indices[k + 4] = v + 3; indices[k + 5] = v + 2;
    }
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    // Same opaque-pass layering as the path shadow: always over terrain
    // (never buried), under markers and track lines via renderOrder. A
    // transparent bridge drew in the transparent pass, i.e. after the
    // opaque markers, and could paint over them.
    const mat = s3dShadowMaterial(THREE);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = S3D_GROUND_SHADOW_ORDER;
    mesh.frustumCulled = false;
    s3dRefreshShadowUniforms(mesh);
    group.add(mesh);
    bridge = {
      mesh, positions, attr, nexts, nextAttr,
      centers: new Float32Array(cap * 3),
      samples: [], endIdx: 0, capacity: cap, unresolved: 0
    };
    s3dShadowBridges.set(address, bridge);
    mesh.userData.groundShadow = bridge;
  }
  let unresolved = 0;
  for (let i = 0; i < samples.length; i++) {
    const pos = s3dShadowSamplePosition(samples[i]);
    bridge.centers[i * 3] = pos.x;
    bridge.centers[i * 3 + 1] = pos.y;
    bridge.centers[i * 3 + 2] = pos.z;
    if (!pos.resolved) unresolved++;
  }
  bridge.samples = samples;
  bridge.unresolved = unresolved;
  s3dFillShadowRibbon(bridge.positions, bridge.nexts, bridge.centers, samples.length);
  if (unresolved) {
    s3dShadowUnresolved += unresolved;
    s3dShadowTerrainVersion = -1;
  }
  bridge.endIdx = samples.length - 1;
  bridge.mesh.geometry.setDrawRange(0, (samples.length - 1) * 6);
  bridge.attr.needsUpdate = true;
  bridge.nextAttr.needsUpdate = true;
}

// Called per frame by the marker loop: move the bridge's last vertex onto the
// gliding ground spot (address keys of the head/anchor maps and of `live:`
// markers are both canonical, so they match directly).
function s3dConnectShadowToGround(address, lon, lat, elevation) {
  const bridge = s3dShadowBridges.get(address);
  if (!bridge || !window.maplibregl?.MercatorCoordinate) return;
  const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], elevation);
  const i = bridge.endIdx;
  bridge.centers[i * 3] = mc.x;
  bridge.centers[i * 3 + 1] = mc.y;
  bridge.centers[i * 3 + 2] = mc.z;
  // Attributes follow the moved head: its two vertices, and the segment
  // before it now ends here.
  const k = i * 6;
  for (let v = 0; v < 2; v++) {
    bridge.positions[k + v * 3] = mc.x;
    bridge.positions[k + v * 3 + 1] = mc.y;
    bridge.positions[k + v * 3 + 2] = mc.z;
    if (i > 0) {
      const p = (i - 1) * 2 + v;
      bridge.nexts[p * 3] = mc.x;
      bridge.nexts[p * 3 + 1] = mc.y;
      bridge.nexts[p * 3 + 2] = mc.z;
    }
  }
  bridge.attr.needsUpdate = true;
  bridge.nextAttr.needsUpdate = true;
}

function s3dReplaceThreeLines(group, segments) {
  const THREE = ctx.s3dThree();
  if (!group || !THREE || ctx.map3dPaused()) return;
  const lineOrder = ctx.s3dArrowLayer()?.lines?.tracks === group ? -3
    : ctx.s3dArrowLayer()?.lines?.replay === group ? -2 : -1;
  const cache = group.userData.tubeCache || (group.userData.tubeCache = new Map());
  const desired = (segments || []).map(seg => ({
    seg, sig: s3dThreeSegmentSignature(seg)
  }));
  const wanted = new Set(desired.map(d => d.sig));
  for (const [sig, tube] of cache) {
    if (wanted.has(sig)) continue;
    group.remove(tube);
    ctx.s3dDisposeObject(tube);
    cache.delete(sig);
  }
  for (const { seg, sig } of desired) {
    if (cache.has(sig)) continue;
    const curve = s3dCurveFromPoints(seg.points);
    if (!curve) continue;
    const radius = s3dLineRadius(seg.points, seg.widthPx ?? ctx.S3D_TRACK_PX());
    if (!(radius > 0)) continue;
    // Vario colours come from the RAW fixes, not the simplified ones: the
    // geometry simplification is altitude-blind (Douglas-Peucker on lat/lon),
    // so on smooth climbs or glides it drops most fixes and each kept colour
    // sample averages minutes of climb - a thermal followed by a glide once
    // rendered entirely warm. Simplification stays for the tube shape only.
    const colorFixes = fillTrackAltitudes((seg.points || [])
      .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
    const fallback = ctx.s3dResolveColor(seg.color, ctx.THEME.accent);
    const pointColors = s3dVarioTrackColors(colorFixes, fallback);
    const steps = Math.min(1200, Math.max(2, curve.points.length * 2));
    const geom = new THREE.TubeGeometry(curve, steps, radius, 5, false);
    const centers = new Float32Array((steps + 1) * 3);
    for (let i = 0; i <= steps; i++) {
      const c = curve.getPointAt(i / steps);
      centers[i * 3] = c.x;
      centers[i * 3 + 1] = c.y;
      centers[i * 3 + 2] = c.z;
    }
    // Fix positions in the same Mercator space as the ring centres (x/y only;
    // elevation is irrelevant for matching), used to anchor vario colours to
    // the fixes themselves instead of the ring index fraction.
    let fixXY = null;
    if (ctx.varioTrackMode() && window.maplibregl?.MercatorCoordinate) {
      fixXY = new Float32Array(colorFixes.length * 2);
      for (let k = 0; k < colorFixes.length; k++) {
        const mc = maplibregl.MercatorCoordinate.fromLngLat([colorFixes[k][1], colorFixes[k][0]]);
        fixXY[k * 2] = mc.x;
        fixXY[k * 2 + 1] = mc.y;
      }
    }
    const hasVario = s3dApplyVarioVertexColors(geom, steps, pointColors, fallback, THREE, centers, fixXY);
    // Honour per-segment opacity (replay base underlays are intentionally
    // faint). Opaque underlays used to peek around the brighter progress tube
    // and made vario colour bands crawl/shimmer.
    const opacity = Number.isFinite(seg.opacity) ? Math.max(0, Math.min(1, seg.opacity)) : 1;
    // Marker priority (user directive Dec 23 2026): tracks never write depth
    // and render before aircraft models (negative renderOrder), so a model
    // always paints over a track segment crossing it — even a lower-altitude
    // segment nearer the camera. Terrain depth still occludes tracks
    // correctly (depthTest on). Tube-vs-tube crossings lose depth sorting
    // (accepted: sort is by renderOrder/object distance, crossings are brief).
    const mat = new THREE.MeshBasicMaterial({
      color: hasVario ? 0xffffff : new THREE.Color(fallback),
      vertexColors: hasVario,
      transparent: opacity < 1,
      opacity,
      depthTest: true,
      depthWrite: false
    });
    const tube = new THREE.Mesh(geom, mat);
    tube.renderOrder = lineOrder;
    tube.userData.lineGeom = {
      centers,
      basePositions: Float32Array.from(geom.attributes.position.array),
      baseRadius: radius,
      currentRadius: radius,
      baseZoom: ctx.map3d()?.getZoom() ?? 14,
      ringStride: (geom.parameters.radialSegments + 1) * 3
    };
    tube.userData.tubeSig = sig;
    tube.frustumCulled = false;
    if (ctx.s3dTrackShadow() && s3dTrackShadowGroup(group)) {
      const shadow = s3dCreateTrackShadow(curve, THREE, S3D_GROUND_SHADOW_ORDER, opacity);
      if (shadow) tube.add(shadow);
    }
    group.add(tube);
    cache.set(sig, tube);
  }
  // Do NOT mark the whole line set as resized to the current zoom here: this
  // call may rebuild only a few tubes (progress/live head) while other tubes
  // still carry radii baked at a different zoom. s3dResizeThreeLines() owns
  // lastLineZoom so the next render pass can rescale every tube to the actual
  // camera zoom; marking it here made old tubes skip the rescale and grow
  // thick when zooming in during replay.
}

function fpvTrimTrackAheadRuns(points, focus, aheadM = 40) {
  if (!Array.isArray(points) || points.length < 2) return [];
  if (!focus || !Number.isFinite(focus.lat) || !Number.isFinite(focus.lon) ||
      !Number.isFinite(focus.courseDeg)) {
    return [points];
  }
  const rad = focus.courseDeg * Math.PI / 180;
  const cosB = Math.cos(rad);
  const sinB = Math.sin(rad);
  const mPerLat = 111320;
  const cosLat = Math.max(0.2, Math.cos(focus.lat * Math.PI / 180));
  const runs = [];
  let run = [];
  for (const p of points) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const dLat = (p[0] - focus.lat) * mPerLat;
    const dLon = ctx.s3dWrapLon(p[1] - focus.lon) * mPerLat * cosLat;
    const along = dLat * cosB + dLon * sinB; // metres along course, + = ahead
    if (along > aheadM) {
      if (run.length >= 2) runs.push(run);
      run = [];
      continue;
    }
    run.push(p);
  }
  if (run.length >= 2) runs.push(run);
  return runs;
}

function s3dSyncThreeLines() {
  if (!ctx.s3dArrowLayer()?.lines) return;
  if (!ctx.tracksVisible()) {
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.tracks, []);
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.replay, []);
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    s3dClearReplayLineStrip();
    s3dClearTrackHeads();
    s3dClearLiveLineStrips();
    // Station decoration follows selection, not the track-visibility toggle.
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.stations, ctx.stationRangeSegments());
    return;
  }
  if (!ctx.replayActive()) {
    if (!REPLAY_LINE_DISABLED && s3dSyncLiveLineStrips()) {
      // Live ribbon strips synced above; stations still refresh below.
    } else {
    const liveSegments = [];
    const fpvFollowAddr = ctx.followFpvActive() ? ctx.canonicalAddress(ctx.followedAddress() || '') : '';
    // The FPV eye state (smoothed position + dead-reckoned course) drives the
    // ahead-of-aircraft trim for the followed aircraft's own track.
    const fpvFocus = (fpvFollowAddr && ctx.liveFollowSmooth() && ctx.liveFollowSmooth().addr === fpvFollowAddr)
      ? ctx.liveFollowSmooth() : null;
    for (const [address, entry] of ctx.selectedTracks().entries()) {
      const segs = ctx.splitTrackSegments(ctx.collapseStationaryRunsForDisplay(entry.points));
      // First-person view: the followed aircraft's own track fills the cockpit
      // view and sweeps past at ground speed; dim it so terrain dominates.
      const fpvDim = !!fpvFollowAddr && address === fpvFollowAddr;
      const gapPx = s3dTrackGapPxFor(address);
      for (let i = 0; i < segs.length; i++) {
        const isLast = i === segs.length - 1;
        // The tube ends on the real fixes only (trimmed short of the marker).
        // Re-fitting the head to the gliding marker pose 5x/s re-ran the spline
        // and arc-length resampling with a slightly different end point, which
        // made the whole tube shimmer/wiggle continuously.
        const points = isLast ? trimTrackEndByPx(segs[i], gapPx) : segs[i];
        // The head-glide extension starts exactly where this tube ends.
        if (isLast) {
          if (points.length >= 2) {
            const p = points[points.length - 1];
            ctx.s3dTrackEndAnchor().set(address, [p[0], p[1], p[2]]);
          } else {
            ctx.s3dTrackEndAnchor().delete(address);
          }
        }
        if (fpvDim && fpvFocus) {
          // Trim the front end: flown track never renders ahead of the aircraft.
          const runs = fpvTrimTrackAheadRuns(points, fpvFocus);
          runs.forEach((run, runIdx) => {
            const pts = runIdx === runs.length - 1 ? trimTrackEndByPx(run, gapPx) : run;
            if (pts.length >= 2) {
              liveSegments.push({ points: pts, color: entry.color, opacity: 0.3, widthPx: ctx.S3D_TRACK_PX(), key: `live:${address}:${i}f${runIdx}` });
            }
          });
          continue;
        }
        if (points.length >= 2) liveSegments.push({ points, color: entry.color, opacity: fpvDim ? 0.3 : 0.95, widthPx: ctx.S3D_TRACK_PX(), key: `live:${address}:${i}` });
      }
    }
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.tracks, liveSegments);
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.replay, []);
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    s3dClearReplayLineStrip();
    // Anchors belong to the selected set; drop any for removed tracks.
    for (const k of ctx.s3dTrackEndAnchor().keys()) if (!ctx.selectedTracks().has(k)) ctx.s3dTrackEndAnchor().delete(k);
    }
  } else {
    const otherTracks = [];
    s3dClearTrackHeads();
    s3dClearLiveLineStrips();
    for (const [address, entry] of ctx.selectedTracks().entries()) {
      // Only the replay aircraft's live track is replaced by the replay line.
      if (address === ctx.replayFollowAddress()) continue;
      const segs = ctx.splitTrackSegments(ctx.collapseStationaryRunsForDisplay(entry.points));
      const gapPx = s3dTrackGapPxFor(address);
      for (let i = 0; i < segs.length; i++) {
        const isLast = i === segs.length - 1;
        const points = isLast ? trimTrackEndByPx(segs[i], gapPx) : segs[i];
        if (points.length >= 2) otherTracks.push({ points, color: entry.color, opacity: 0.95, widthPx: ctx.S3D_TRACK_PX(), key: `sel:${address}:${i}` });
      }
    }
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.tracks, otherTracks);

    // No full-length base line in replay (user request, Dec 22 2026): only the
    // progress tube shows the path, the base under it was clutter. The IGC
    // base used to be rebuilt here from ctx.igcTracks() at 0.18-0.25 opacity.
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.replay, []);
  }
  s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.stations, ctx.stationRangeSegments());
}

// --- Replay line strip (STL static-geometry reveal) ------------------------
// Focused replay track as ONE static ribbon mesh built from the enriched
// points (stride-decimated, never DP-simplified). Reveal is a draw-range +
// distance-shader uniform per call — zero geometry rebuilds during playback,
// unlike the tube body which re-fits on every slice update. No glide tip
// extension (user directive Dec 23 2026): the tip sits at the last revealed
// vertex. Width is screen-space (custom shader expands each vertex pair
// perpendicular in clip space) because WebGL lines are 1px. The strip mesh
// is not in the tube cache, so s3dReplaceThreeLines leaves it alone; its
// lifecycle is cleared explicitly at every progress-clear site.
// ?replayLine=0 restores the tube progress rendering exactly.
const REPLAY_STRIP_WIDTH_CSS_PX = 2;
const REPLAY_LINE_DISABLED = (() => {
  try { return new URLSearchParams(globalThis.location?.search || '').get('replayLine') === '0'; }
  catch (_) { return false; }
})();
let replayLineStrip = null;
function s3dClearReplayLineStrip() {
  if (!replayLineStrip) return;
  const group = ctx.s3dArrowLayer()?.lines?.progress;
  if (group && replayLineStrip.mesh) {
    group.remove(replayLineStrip.mesh);
    ctx.s3dDisposeObject(replayLineStrip.mesh);
  }
  replayLineStrip = null;
}
function s3dBuildStripMesh(centers, centerColors, drawPlan, renderOrder) {
  const THREE = ctx.s3dThree();
  const n2 = drawPlan.count * 2;
  const positions = new Float32Array(n2 * 3);
  const nexts = new Float32Array(n2 * 3);
  const colors = new Float32Array(n2 * 3);
  const sides = new Float32Array(n2);
  const dists = new Float32Array(n2);
  for (let i = 0; i < drawPlan.count; i++) {
    const ni = Math.min(drawPlan.count - 1, i + 1) === i ? Math.max(0, i - 1) : i + 1;
    for (let s = 0; s < 2; s++) {
      const v = i * 2 + s;
      positions[v * 3] = centers[i * 3]; positions[v * 3 + 1] = centers[i * 3 + 1]; positions[v * 3 + 2] = centers[i * 3 + 2];
      nexts[v * 3] = centers[ni * 3]; nexts[v * 3 + 1] = centers[ni * 3 + 1]; nexts[v * 3 + 2] = centers[ni * 3 + 2];
      colors[v * 3] = centerColors[i * 3]; colors[v * 3 + 1] = centerColors[i * 3 + 1]; colors[v * 3 + 2] = centerColors[i * 3 + 2];
      sides[v] = s === 0 ? -1 : 1;
      dists[v] = drawPlan.cumDistM[i];
    }
  }
  const indices = new Uint32Array(Math.max(0, (drawPlan.count - 1) * 6));
  for (let i = 0; i + 1 < drawPlan.count; i++) {
    const a = i * 2, k = i * 6;
    indices[k] = a; indices[k + 1] = a + 1; indices[k + 2] = a + 2;
    indices[k + 3] = a + 1; indices[k + 4] = a + 3; indices[k + 5] = a + 2;
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aNext', new THREE.BufferAttribute(nexts, 3));
  geom.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('aDist', new THREE.BufferAttribute(dists, 1));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uCurrentDist: { value: 0 },
      uOpacity: { value: 1 },
      uWidthPx: { value: REPLAY_STRIP_WIDTH_CSS_PX },
      uResolution: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: [
      'attribute vec3 aNext;',
      'attribute float aSide;',
      'attribute float aDist;',
      'uniform float uWidthPx;',
      'uniform vec2 uResolution;',
      'varying float vDist;',
      'varying vec3 vColor;',
      'void main() {',
      '  vDist = aDist;',
      '  vColor = color;',
      '  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '  vec4 clipNext = projectionMatrix * modelViewMatrix * vec4(aNext, 1.0);',
      '  vec2 dirPx = (clipNext.xy / clipNext.w - clip.xy / clip.w) * uResolution;',
      '  float len = length(dirPx);',
      '  vec2 dir = len > 1e-6 ? dirPx / len : vec2(1.0, 0.0);',
      '  vec2 perp = vec2(-dir.y, dir.x);',
      '  vec2 offNdc = perp * uWidthPx / uResolution;',
      '  gl_Position = clip + vec4(offNdc * aSide * clip.w, 0.0, 0.0);',
      '}',
    ].join('\n'),
    fragmentShader: [
      'uniform float uCurrentDist;',
      'uniform float uOpacity;',
      'varying float vDist;',
      'varying vec3 vColor;',
      'void main() {',
      // Full historical track at uniform opacity (user directive Dec 23 2026:
      // no trailing fade — STL's windowed fade is not wanted here).
      '  if (vDist > uCurrentDist) discard;',
      '  gl_FragColor = vec4(vColor, uOpacity);',
      '}',
    ].join('\n'),
    // Opaque pass + no depth write + negative renderOrder (set by caller):
    // models (renderOrder 1-3) always paint over the track, like 2D panes —
    // a lower-altitude track segment nearer the camera must not draw over an
    // aircraft marker (user directive Dec 23 2026). Terrain depth still
    // occludes the strip correctly (depthTest on, terrain wrote depth).
    transparent: false,
    depthTest: true,
    depthWrite: false,
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  return mesh;
}

// Chaikin preserves duplicate points, and the ribbon shader's zero-length
// fallback direction then kinks the line sideways (a park-jitter track read as
// impossible direction changes). 5e-7 deg is ~5 cm - only exact-ish repeats.
function s3dDedupeStripPoints(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q.lat - p.lat) < 5e-7 && Math.abs(q.lon - p.lon) < 5e-7) continue;
    out.push(p);
  }
  return out;
}

function s3dEnsureReplayLineStrip(enriched) {
  const THREE = ctx.s3dThree();
  const group = ctx.s3dArrowLayer()?.lines?.progress;
  if (!THREE || !group || !window.maplibregl?.MercatorCoordinate) return null;
  // Signature first (O(1) endpoints): the O(n) plan builds only on change —
  // this runs per glide tick, so a plan rebuild per call would reintroduce
  // exactly the per-frame hitch the strip exists to remove (review I6).
  const sig = replayStripSignature(enriched);
  if (!sig) return null;
  if (replayLineStrip?.sig === sig) return replayLineStrip;
  const plan = replayLineStripPlan(enriched);
  if (!plan) return null;
  s3dClearReplayLineStrip();
  const fallback = ctx.s3dResolveColor(ctx.replayColorFor?.(ctx.replayFollowAddress?.()), ctx.THEME.accent);
  // Chaikin-smoothed points (pure function of the plan — no live terrain or
  // zoom sampling anywhere in the build, so the shape cannot morph on
  // pan/zoom; the previous rounded-curve + s3dRenderAltitude build sampled
  // terrain lift at build-time zoom/DEM state and rebuilt on signature
  // changes, both of which read as shape-changing-while-panning).
  const smoothed = s3dDedupeStripPoints(smoothStripPoints(dropHairpinApexes(plan.pts)));
  if (smoothed.length < 2) return null;
  const drawPlan = {
    tsMs: Float64Array.from(smoothed.map(p => p.tsMs)),
    cumDistM: Float32Array.from(smoothed.map(p => p.cumDistM)),
    count: smoothed.length,
  };
  const arrayPts = smoothed.map(p => [p.lat, p.lon, p.alt, p.tsMs / 1000]);
  const pointColors = s3dVarioTrackColors(arrayPts, fallback);
  // Screen-space ribbon: two vertices per point (centre duplicated), the
  // vertex shader expands them perpendicular to the segment direction in
  // clip space, giving a constant pixel width at any zoom/pitch.
  const centers = new Float32Array(drawPlan.count * 3);
  const tmpColor = new THREE.Color(fallback);
  const centerColors = new Float32Array(drawPlan.count * 3);
  for (let i = 0; i < drawPlan.count; i++) {
    const p = smoothed[i];
    // Zoom-independent altitude via the z12 ground cache (same source as
    // live strips and tubes) so live and replay look identical and the
    // altitude never shifts on zoom or as enriched ground fills in.
    const renderAlt = s3dTrackCentreAltitude(p.lon, p.lat, p.alt);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], renderAlt);
    centers[i * 3] = mc.x; centers[i * 3 + 1] = mc.y; centers[i * 3 + 2] = mc.z;
    tmpColor.set(ctx.s3dResolveColor(pointColors[i], fallback));
    centerColors[i * 3] = tmpColor.r; centerColors[i * 3 + 1] = tmpColor.g; centerColors[i * 3 + 2] = tmpColor.b;
  }
  const mesh = s3dBuildStripMesh(centers, centerColors, drawPlan, -1);
  mesh.userData.replayStrip = true;
  let shadow = null;
  if (ctx.s3dTrackShadow()) {
    shadow = s3dShadowMeshFromSamples(s3dGroundShadowSamples(arrayPts), THREE, S3D_GROUND_SHADOW_ORDER, 1, { depthTest: false, freezeOnResolve: true });
    if (shadow) mesh.add(shadow);
  }
  group.add(mesh);
  replayLineStrip = { mesh, sig, plan: drawPlan, shadow };
  return replayLineStrip;
}
// Move only the strip tip (drawRange + reveal uniform). Cheap enough for the
// per-frame replay loop, which bridges the ~10 Hz body rebuild: the tip then
// glides with the marker instead of stepping a track point at a time.
function s3dUpdateReplayStripTip(tsMs) {
  const strip = replayLineStrip;
  if (!strip?.mesh) return false;
  const count = replayLineVertexCountAt(strip.plan, tsMs);
  // Indexed ribbon: 6 indices per segment. Draw ONE segment past the last
  // reached vertex and let the shader clip it at uCurrentDist: drawRange alone
  // can only end on a vertex, so the tip would jump a track point at a time.
  strip.mesh.geometry.setDrawRange(0, Math.max(0, Math.min(strip.plan.count - 1, count) * 6));
  const d = replayLineDistAt(strip.plan, tsMs);
  if (d != null) strip.mesh.material.uniforms.uCurrentDist.value = d;
  strip.mesh.visible = count >= 2;
  // The ground shadow reveals by the SAME distance, not by vertex fraction:
  // strip vertices are stride-decimated and unevenly spaced, so a vertex
  // fraction put the shadow up to kilometres ahead of the tip on real tracks.
  if (strip.shadow) {
    const cum = strip.shadow.userData.groundShadow?.cumDistM;
    let seg = 0;
    if (cum?.length && d != null) {
      let lo = 0, hi = cum.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (cum[mid] <= d) lo = mid; else hi = mid - 1;
      }
      seg = lo;
    }
    strip.shadow.geometry.setDrawRange(0, seg * 6);
    strip.shadow.visible = count >= 2 && seg > 0;
  }
  return true;
}
function s3dUpdateReplayLineStrip(enriched, tsMs) {
  const strip = s3dEnsureReplayLineStrip(enriched);
  if (!strip) return false;
  s3dUpdateReplayStripTip(tsMs);
  s3dRefreshStripUniforms(strip.mesh);
  return true;
}
function s3dRefreshStripUniforms(mesh) {
  const cvs = ctx.map3d()?.getCanvas?.();
  if (cvs && cvs.width > 0 && cvs.height > 0) {
    mesh.material.uniforms.uResolution.value.set(cvs.width, cvs.height);
    const pr = cvs.width / Math.max(1, cvs.clientWidth || cvs.width);
    mesh.material.uniforms.uWidthPx.value = REPLAY_STRIP_WIDTH_CSS_PX * pr;
  }
  // The ground shadow child shares the same pixel ratio.
  const shadow = mesh.children?.find(c => c.userData?.groundShadow);
  if (shadow) s3dRefreshShadowUniforms(shadow);
}

// --- Live line strips (unified ribbon rendering, Dec 23 2026) --------------
// Live selected tracks render with the same ribbon as replay focus: identical
// shader/width/colours/Chaikin curve. Differences forced by the streaming
// lifecycle: rebuilt on append signature change (poll cadence), full history
// always revealed, and the tail vertex pair follows the gliding marker pose
// (trimmed like the old tube head) via s3dUpdateTrackHeads, with the same
// ground-shadow ribbon tubes had. ?replayLine=0 restores tubes for both modes.
const liveLineStrips = new Map(); // `${address}#${segmentIndex}` -> strip record
// Newest segment of an address (the one that carries the head/tail/shadow
// logic; older segments are static history). Returns null when the newest
// segment produced no strip (e.g. a short tail trimmed away) - an older
// fragment must never adopt the head, its stretched ribbon would run
// kilometres to the dot.
function s3dLiveStripLast(address) {
  let best = null, bestIdx = -1;
  const prefix = address + '#';
  for (const [key, rec] of liveLineStrips) {
    if (!key.startsWith(prefix)) continue;
    const idx = Number(key.slice(prefix.length));
    if (idx > bestIdx) { bestIdx = idx; best = rec; }
  }
  return best && best.segIndex === best.segCount - 1 ? best : null;
}
function s3dClearLiveLineStrips() {
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  for (const [, strip] of liveLineStrips) {
    if (group && strip.mesh) group.remove(strip.mesh);
    ctx.s3dDisposeObject(strip.mesh);
  }
  liveLineStrips.clear();
}
function s3dLiveStripSignature(address, segIndex, segCount, points, color) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const f = points[0], l = points[points.length - 1];
  // Zoom/size/true-scale change the gap in metres, so they must rebuild the
  // trimmed plan (the tube signature has always included them). segCount is in
  // the key so a segmentation change drops the end trim from older parts.
  return `${address}#${segIndex}|${segCount}|${points.length}|${f?.[3]}|${l?.[3]}|${color || ''}|${ctx.varioTrackMode() ? 1 : 0}|${s3dTrackGapPxFor(address).toFixed(2)}`;
}
function s3dEnsureLiveLineStripPart(address, segIndex, segCount, points, color) {
  const THREE = ctx.s3dThree();
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  if (!THREE || !group || !window.maplibregl?.MercatorCoordinate) return null;
  const sig = s3dLiveStripSignature(address, segIndex, segCount, points, color);
  if (!sig) return null;
  const key = `${address}#${segIndex}`;
  const existing = liveLineStrips.get(key);
  if (existing?.sig === sig) return existing;
  if (existing) {
    group.remove(existing.mesh);
    ctx.s3dDisposeObject(existing.mesh);
    liveLineStrips.delete(key);
  }
  const fallback = ctx.s3dResolveColor(color, ctx.THEME.accent);
  const enriched = enrichTrackPoints(points);
  const plan = replayLineStripPlan(enriched);
  if (!plan) return null;
  const smoothed = s3dDedupeStripPoints(smoothStripPoints(dropHairpinApexes(plan.pts)));
  if (smoothed.length < 2) return null;
  const drawPlan = {
    tsMs: Float64Array.from(smoothed.map(p => p.tsMs)),
    cumDistM: Float32Array.from(smoothed.map(p => p.cumDistM)),
    count: smoothed.length,
  };
  const arrayPts = smoothed.map(p => [p.lat, p.lon, p.alt, p.tsMs / 1000]);
  const pointColors = s3dVarioTrackColors(arrayPts, fallback);
  const centers = new Float32Array(drawPlan.count * 3);
  const tmpColor = new THREE.Color(fallback);
  const centerColors = new Float32Array(drawPlan.count * 3);
  for (let i = 0; i < drawPlan.count; i++) {
    const p = smoothed[i];
    const renderAlt = s3dTrackCentreAltitude(p.lon, p.lat, p.alt);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], renderAlt);
    centers[i * 3] = mc.x; centers[i * 3 + 1] = mc.y; centers[i * 3 + 2] = mc.z;
    tmpColor.set(ctx.s3dResolveColor(pointColors[i], fallback));
    centerColors[i * 3] = tmpColor.r; centerColors[i * 3 + 1] = tmpColor.g; centerColors[i * 3 + 2] = tmpColor.b;
  }
  const mesh = s3dBuildStripMesh(centers, centerColors, drawPlan, -3);
  mesh.userData.replayStrip = true;
  mesh.userData.liveStrip = address;
  s3dRefreshStripUniforms(mesh);
  let shadow = null;
  if (ctx.s3dTrackShadow()) {
    shadow = s3dShadowMeshFromSamples(s3dGroundShadowSamples(arrayPts), THREE, S3D_GROUND_SHADOW_ORDER, 1, { depthTest: false, freezeOnResolve: true });
    if (shadow) mesh.add(shadow);
  }
  group.add(mesh);
  mesh.material.uniforms.uCurrentDist.value = drawPlan.cumDistM[drawPlan.count - 1];
  mesh.geometry.setDrawRange(0, Math.max(0, (drawPlan.count - 1) * 6));
  const last = drawPlan.count - 1;
  const lastPt = smoothed[last];
  const rec = {
    mesh, sig, plan: drawPlan, shadow, segIndex, segCount,
    tailHome: { x: centers[last * 3], y: centers[last * 3 + 1], z: centers[last * 3 + 2] },
    // Gap-trimmed end in lat/lon/alt: the head anchor and the shadow head both
    // work from this, never from the raw last fix.
    homeLL: [lastPt.lat, lastPt.lon, Number.isFinite(lastPt.alt) ? lastPt.alt : 0],
  };
  liveLineStrips.set(key, rec);
  return rec;
}
// One strip per track segment, with the same preprocessing as the tube/2D
// path: fold stationary GPS jitter (a parked tracker jittered into a zigzag
// of >120-degree reversals) and never draw across a track gap (two flights
// hours apart were joined by one long straight ribbon). Returns the newest
// segment's record (the only one carrying head/tail/shadow updates).
function s3dEnsureLiveLineStrip(address, entry) {
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  if (!ctx.s3dThree() || !group || !window.maplibregl?.MercatorCoordinate) return null;
  let segs = ctx.splitTrackSegments(ctx.collapseStationaryRunsForDisplay(entry.points || []));
  if (!segs.length && (entry.points || []).length >= 2) segs = [entry.points];
  // Never draw across a physically impossible leg (interleaved foreign
  // positions under one address): split there, keeping both fragments.
  // Reversal vertices are repaired onto the chord first, so ordinary jitter
  // never fragments the line.
  segs = segs.flatMap(seg => splitTrackOnImpossibleLegs(repairTrackReversals(seg)));
  const want = new Set();
  let last = null;
  for (let i = 0; i < segs.length; i++) {
    const isLast = i === segs.length - 1;
    // Only the newest segment ends at the marker: it carries the end trim
    // that keeps the historical 40 px gap (older segments are pure history).
    const points = isLast ? trimTrackEndByPx(segs[i], s3dTrackGapPxFor(address)) : segs[i];
    const rec = s3dEnsureLiveLineStripPart(address, i, segs.length, points, entry.color);
    if (!rec) continue;
    want.add(`${address}#${i}`);
    if (isLast) last = rec;
  }
  // Drop segments that no longer exist (gap closed, track shortened).
  for (const [key, rec] of [...liveLineStrips]) {
    if (!key.startsWith(address + '#') || want.has(key)) continue;
    group.remove(rec.mesh);
    ctx.s3dDisposeObject(rec.mesh);
    liveLineStrips.delete(key);
  }
  return last;
}
function s3dUpdateLiveStripTail(strip, pt) {
  const geom = strip.mesh.geometry;
  const pos = geom.getAttribute('position');
  const nxt = geom.getAttribute('aNext');
  if (!pos || !nxt) return;
  let x, y, z;
  if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
    const alt = s3dTrackCentreAltitude(pt[1], pt[0], pt[2]);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([pt[1], pt[0]], alt);
    x = mc.x; y = mc.y; z = mc.z;
  } else {
    x = strip.tailHome.x; y = strip.tailHome.y; z = strip.tailHome.z;
  }
  const n = strip.plan.count;
  for (const idx of [(n - 1) * 2, (n - 1) * 2 + 1]) pos.setXYZ(idx, x, y, z);
  if (n >= 2) for (const idx of [(n - 2) * 2, (n - 2) * 2 + 1]) nxt.setXYZ(idx, x, y, z);
  pos.needsUpdate = true;
  nxt.needsUpdate = true;
}
// Strip shadow head: the shadow is static geometry, so between rebuilds it
// ends wherever the last fix left it - behind the gliding dot, or ahead of a
// frozen one. Every head pass caps the reveal at the sample nearest the dot
// and moves that sample onto it, so the ground track always ends exactly at
// the ground spot and glides with it (the tube bridge does the same for tubes).
const S3D_SHADOW_HEAD_WINDOW = 64;   // samples searched backward from the end
const S3D_SHADOW_HEAD_SNAP_M = 40;
function s3dSyncStripShadowHead(strip, lon, lat) {
  const shadow = strip?.shadow;
  const g = shadow?.userData?.groundShadow;
  const attr = shadow?.geometry?.getAttribute?.('position');
  if (!g?.centers || !attr || !window.maplibregl?.MercatorCoordinate) return;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
  const n = g.samples.length;
  if (n < 2) return;
  const cosLat = Math.cos(lat * Math.PI / 180);
  let best = Infinity, bestI = n - 1;
  const maxBack = Math.min(n - 1, S3D_SHADOW_HEAD_WINDOW);
  for (let k = 0; k <= maxBack; k++) {
    const i = n - 1 - k;
    const s = g.samples[i];
    const d = Math.hypot((s[0] - lon) * cosLat * 111320, (s[1] - lat) * 111320);
    if (d < best) { best = d; bestI = i; }
    if (d <= S3D_SHADOW_HEAD_SNAP_M) break;
  }
  // Only trim when the dot is actually on the drawn part of the shadow;
  // otherwise keep the full reveal and stretch the last segment to the dot.
  const cap = best <= S3D_SHADOW_HEAD_SNAP_M ? bestI : n - 1;
  const c = g.centers;
  const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], 0);
  c[cap * 3] = mc.x;
  c[cap * 3 + 1] = mc.y;
  // Take the ground height at the DOT, not from the old sample: a head moved
  // far along a stale shadow kept the old terrain height and left the ground
  // track floating up at the track line.
  const elev = typeof ctx.aglGroundElevation === 'function' ? ctx.aglGroundElevation(lon, lat) : null;
  if (Number.isFinite(elev) && elev !== 0) {
    const z = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], elev + S3D_SHADOW_LIFT_M).z;
    if (Number.isFinite(z)) c[cap * 3 + 2] = z;
  }
  // Attributes follow the centre: both head vertices sit on it, and the
  // segment before the head now ends there.
  attr.setXYZ(cap * 2, c[cap * 3], c[cap * 3 + 1], c[cap * 3 + 2]);
  attr.setXYZ(cap * 2 + 1, c[cap * 3], c[cap * 3 + 1], c[cap * 3 + 2]);
  attr.needsUpdate = true;
  if (cap > 0 && g.nextAttr) {
    g.nextAttr.setXYZ((cap - 1) * 2, c[cap * 3], c[cap * 3 + 1], c[cap * 3 + 2]);
    g.nextAttr.setXYZ((cap - 1) * 2 + 1, c[cap * 3], c[cap * 3 + 1], c[cap * 3 + 2]);
    g.nextAttr.needsUpdate = true;
  }
  shadow.geometry.setDrawRange(0, cap * 6);
}
// Sync live strips for the selected set. Returns true when strip rendering
// handled the live branch (caller skips tube building).
function s3dSyncLiveLineStrips() {
  const lines = ctx.s3dArrowLayer()?.lines;
  if (!lines) return false;
  const fpvFollowAddr = ctx.followFpvActive() ? ctx.canonicalAddress(ctx.followedAddress() || '') : '';
  const seen = new Set();
  for (const [address, entry] of ctx.selectedTracks().entries()) {
    if (address === fpvFollowAddr) continue; // FPV forward view stays clean
    const strip = s3dEnsureLiveLineStrip(address, entry);
    if (!strip) continue;
    seen.add(address);
    // The anchor is the gap-trimmed end (what the strip and its shadow end
    // at), not the raw last fix - the head segment keeps the 40 px gap.
    const home = strip.homeLL;
    if (Array.isArray(home)) ctx.s3dTrackEndAnchor().set(address, [home[0], home[1], home[2]]);
    // Shadow head is normally driven by the 90 ms head pass, but the marker
    // glide loop stops when nothing moves - a stationary aircraft would keep
    // a shadow ending at the last rebuild forever. Sync it here on every sync
    // too (cheap: one cap index + two vertices).
    const pose = s3dLiveHeadPose(address);
    if (pose) s3dSyncStripShadowHead(strip, pose.lon, pose.lat);
    s3dRefreshStripUniforms(strip.mesh);
  }
  for (const [key, strip] of [...liveLineStrips]) {
    const address = key.slice(0, key.lastIndexOf('#'));
    if (seen.has(address)) continue;
    lines.tracks.remove(strip.mesh);
    ctx.s3dDisposeObject(strip.mesh);
    liveLineStrips.delete(key);
  }
  s3dReplaceThreeLines(lines.tracks, []);
  s3dReplaceThreeLines(lines.replay, []);
  s3dReplaceThreeLines(lines.progress, []);
  for (const k of ctx.s3dTrackEndAnchor().keys()) if (!ctx.selectedTracks().has(k)) ctx.s3dTrackEndAnchor().delete(k);
  return true;
}

function s3dSyncThreeProgress(perSegment) {
  if (!ctx.s3dArrowLayer()?.lines) return;
  // First-person view: keep the forward view clean (no replay progress ribbon).
  if (ctx.replayActive() && ctx.replayFpvActive()) {
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    s3dClearReplayLineStrip();
    return;
  }
  if (!ctx.tracksVisible()) {
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    s3dClearReplayLineStrip();
    return;
  }
  // Line-strip mode: the strip is the whole progress rendering (zero
  // rebuilds, no glide tip tube — user directive Dec 23 2026).
  if (!REPLAY_LINE_DISABLED && ctx.replayActive() && typeof ctx.enrichedFocusPoints === 'function') {
    const enriched = ctx.enrichedFocusPoints();
    if (enriched?.length >= 2) {
      s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
      if (s3dUpdateReplayLineStrip(enriched, ctx.replayTsMs())) return;
    }
  }
  s3dClearReplayLineStrip();
  const fallbackColor = (ctx.replaySource() === 'igc' && ctx.igcTracks().has(ctx.replayFollowAddress()))
    ? ctx.igcTracks().get(ctx.replayFollowAddress()).color
    : (ctx.aircraftColorOverride(ctx.replayFollowAddress()) || ctx.selectedTracks().get(ctx.replayFollowAddress())?.color || ctx.replayColorFor(ctx.replayFollowAddress()));
  s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress,
    (perSegment || []).map(seg => {
      if (Array.isArray(seg)) {
        return { points: seg, color: fallbackColor, opacity: 1, widthPx: ctx.S3D_PROGRESS_PX(), key: `prog:${seg[0]?.[3] ?? 0}` };
      }
      const pts = seg.points || [];
      return {
        points: pts,
        color: seg.color || fallbackColor,
        opacity: seg.opacity ?? 1,
        widthPx: seg.widthPx ?? ctx.S3D_PROGRESS_PX(),
        key: `prog:${seg.id || ''}:${pts[0]?.[3] ?? 0}`
      };
    }).filter(s => Array.isArray(s.points) && s.points.length >= 2));
}

function s3dTrackPointCoords(p) {
  return [p[1], p[0], s3dTrackCentreAltitude(p[1], p[0], p[2])];
}

// Centreline altitude for track geometry: flight altitude lifted by the
// zoom-INDEPENDENT z12 ground cache. (s3dRenderAltitude samples a footprint
// radius by current zoom bucket, so tube centres resampled at each rebuild
// reshaped the whole history in altitude whenever the user zoomed — the
// reported "shape keeps changing on zoom". The z12 cache value is stable
// once its tile has loaded, at every zoom.)
function s3dTrackCentreAltitude(lng, lat, alt) {
  const a = Number.isFinite(alt) ? alt : null;
  const ground = typeof ctx.aglGroundElevation === 'function' ? ctx.aglGroundElevation(lng, lat) : null;
  if (a == null) return Number.isFinite(ground) ? ground : 0;
  return Number.isFinite(ground) ? Math.max(a, ground + ctx.S3D_MARKER_CLEARANCE_M()) : a;
}

function s3dTrackLineFeature(points, color) {
  const valid = s3dSimplifyPoints(points, 220);
  if (valid.length < 2) return null;
  return s3dLineFeature(valid.map(s3dTrackPointCoords), color);
}

function s3dTrackLineFeatures(points, color, trimEnd = true, gapPx = undefined) {
  const features = [];
  const segments = ctx.splitTrackSegments(points);
  for (let si = 0; si < segments.length; si++) {
    let segment = segments[si];
    if (trimEnd && si === segments.length - 1) segment = trimTrackEndByPx(segment, gapPx);
    const valid = s3dSimplifyPoints(segment, 220);
    if (valid.length < 2) continue;
    const filled = fillTrackAltitudes(valid);
    if (!ctx.varioTrackMode()) {
      const f = s3dTrackLineFeature(filled, color);
      if (f) features.push(f);
      continue;
    }
    const colors = s3dVarioTrackColors(valid, color);
    for (let i = 1; i < filled.length; i++) {
      const p0 = filled[i - 1], p1 = filled[i];
      const f = s3dLineFeature([
        s3dTrackPointCoords(p0),
        s3dTrackPointCoords(p1)
      ], colors[i]);
      if (f) features.push(f);
    }
  }
  return features;
}

export { s3dLineFeature, fillTrackAltitudes, s3dSimplifyPoints, trackMetersPerPixel, trackCornerTrimMeters, trimTrackEndByPx, s3dTrackGapPxFor, s3dLiveHeadPose, s3dTrackHeadSegment, s3dClearTrackHeads, s3dUpdateTrackHeads, s3dUpdateReplayStripTip, s3dPointSegmentDistance, s3dCurveDeviationM, s3dPolylineCurve, s3dRoundedCornerCurve, s3dCurveFromPoints, s3dCurvePoints, s3dLineRadius, s3dResizeThreeLines, s3dVarioTrackColors, s3dVarioRgb, s3dApplyVarioVertexColors, s3dThreeSegmentSignature, s3dReplaceThreeLines, fpvTrimTrackAheadRuns, s3dSyncThreeLines, s3dSyncThreeProgress, s3dTrackPointCoords, s3dTrackLineFeature, s3dTrackLineFeatures, s3dConnectShadowToGround };
