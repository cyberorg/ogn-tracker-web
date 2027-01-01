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

// Cap on how far the gliding head may stretch the track tail / ground-track
// head. Beyond this the anchor (last real fix) and the marker are on different
// parts of the flight and drawing a straight segment between them produces an
// "extra track line" duplicating/extending the flown track (Dec 24 2026).
const S3D_HEAD_STRETCH_MAX_M = 1500;
function s3dTrackHeadSegment(end, pose, gapPx) {
  if (!Array.isArray(end) || !Number.isFinite(end[0]) || !Number.isFinite(end[1])) return null;
  if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon)) return null;
  if (ctx.distMeters(end[0], end[1], pose.lat, pose.lon) > S3D_HEAD_STRETCH_MAX_M) return null;
  const zoom = (typeof ctx.s3dTerrainZoomBucket() === 'function')
    ? ctx.s3dTerrainZoomBucket()
    : (ctx.map3d()?.getZoom?.() ?? ctx.map()?.getZoom?.() ?? 12);
  const gapM = trackMetersPerPixel(pose.lat, zoom) * gapPx;
  const d = ctx.distMeters(end[0], end[1], pose.lat, pose.lon);
  if (!(d > 1)) return null;
  // Trimmed lead (Dec 24 2026 correction): the endpoint stays short of the
  // pose - it must NOT connect to the aircraft. Full gap trim when the
  // marker is well past the anchor; as the pose approaches the anchor the
  // trim eases to half the gap so the lead keeps a minimum 40 m stub
  // instead of retracting to zero and flashing away at every fix (the
  // previous stretch-to-pose attempt connected to the aircraft - reverted).
  const MIN_LEAD_M = 40;
  const trimM = Math.max(gapM * 0.5, Math.min(gapM, d - MIN_LEAD_M));
  // Lead length can go slightly negative when the pose is inside the trim
  // zone: the endpoint then sits behind the anchor (over the strip itself,
  // invisible seam) instead of the segment vanishing - capped at 60 m back.
  const frac = Math.max(d - trimM, -60) / d;
  const alt = (Number.isFinite(end[2]) && Number.isFinite(pose.alt))
    ? end[2] + (pose.alt - end[2]) * frac
    : end[2];
  return [
    [end[0], end[1], end[2]],
    [end[0] + (pose.lat - end[0]) * frac, end[1] + (pose.lon - end[1]) * frac, alt]
  ];
}

function s3dClearTrackHeads() {
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  for (const [, head] of ctx.s3dTrackHeads()) {
    group?.remove(head.mesh);
    ctx.s3dDisposeObject(head.mesh);
  }
  ctx.s3dTrackHeads().clear();
  s3dGroundTrackClear('bridge:');
}

function s3dUpdateTrackHeads() {
  // Live tracks end at the last RECEIVED fix (user directive Dec 31 2026):
  // no head tube, ribbon-tail stretch or ground bridge is drawn ahead to the
  // dead-reckoned marker pose - that lead produced sharp V "shoot-forward"
  // legs the aircraft never flew. The marker keeps its independent glide and
  // each new real leg is revealed by s3dRevealLiveStripLeg. This pass only
  // sweeps head meshes / marker-pose shadow bridges left over from older code
  // or removed tracks.
  const group = ctx.s3dArrowLayer()?.lines?.tracks;
  let removed = false;
  for (const [address, head] of ctx.s3dTrackHeads()) {
    group?.remove?.(head.mesh);
    ctx.s3dDisposeObject?.(head.mesh);
    ctx.s3dTrackHeads().delete(address);
    removed = true;
  }
  for (const key of [...s3dGroundTracks.keys()]) {
    if (!key.startsWith('bridge:')) continue;
    if (!ctx.selectedTracks().has(key.slice(7))) { s3dGroundTrackDelete(key); removed = true; }
  }
  if (removed) {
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

// Ground track (the track's "shadow"): the path drawn ON the terrain by
// MapLibre itself as a native line layer - the same drape as the task course
// line. It carries only lng/lat, never an altitude we sampled ourselves, so it
// is exactly at its GPS coordinates and cannot move with zoom/pan, DEM LOD
// changes or terrain version bursts.
const S3D_SHADOW_SPACING_M = 120;
const S3D_SHADOW_MAX_POINTS = 1500;
const S3D_GROUND_TRACK_SOURCE = 'ogn-3d-ground-track';
const S3D_GROUND_TRACK_HEAD_SOURCE = 'ogn-3d-ground-track-head';
const S3D_GROUND_TRACK_FLUSH_MS = 100;

// key -> { base: [[lon,lat], ...], cumDistM, revealDist, head }. base is the
// full path; revealDist slices it (replay playhead) and head overrides the
// moving end (gliding marker join). The body is flushed at ~10 Hz; the moving
// end (reveal tip / head) is drawn by a separate tiny source flushed per frame
// so the line end stays glued to the ground dot instead of stepping.
const s3dGroundTracks = new Map();
let s3dGroundTrackTimer = null;
let s3dGroundTrackLastFlushMs = 0;
let s3dGroundTrackSeq = 0;
let s3dGroundTrackTailRaf = null;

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

// points: [lat, lon, alt?] fixes. Returns [lon, lat, fallbackAlt] samples at a
// bounded spacing along the polyline.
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

function s3dGroundTrackEntry(key) {
  let e = s3dGroundTracks.get(key);
  if (!e) {
    e = { base: null, cumDistM: null, revealDist: null, head: null };
    s3dGroundTracks.set(key, e);
  }
  return e;
}

// Register a shadow path (samples are [lon, lat, ...]). Resets the reveal and
// head projections - callers re-apply them right after.
function s3dGroundTrackSetPath(key, samples) {
  if (!samples || samples.length < 2) { s3dGroundTrackDelete(key); return null; }
  const e = s3dGroundTrackEntry(key);
  e.base = samples.map(s => [s[0], s[1]]);
  e.cumDistM = new Float32Array(samples.length);
  for (let i = 1; i < samples.length; i++) {
    e.cumDistM[i] = e.cumDistM[i - 1] + s3dShadowLegMeters(
      [samples[i - 1][1], samples[i - 1][0]], [samples[i][1], samples[i][0]]);
  }
  e.revealDist = null;
  e.head = null;
  s3dScheduleGroundTrackFlush();
  s3dScheduleGroundTrackTailFlush();
  return e;
}

function s3dGroundTrackSetHead(key, lon, lat) {
  const e = s3dGroundTracks.get(key);
  if (!e || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
  if (e.head && e.head[0] === lon && e.head[1] === lat) return;
  e.head = [lon, lat];
  // The body no longer carries the head, so only the tiny tail source repaints.
  s3dScheduleGroundTrackTailFlush();
}

function s3dGroundTrackSetReveal(key, dist) {
  const e = s3dGroundTracks.get(key);
  if (!e || !(dist >= 0)) return;
  e.revealDist = dist;
  s3dScheduleGroundTrackFlush();
  s3dScheduleGroundTrackTailFlush();
}

function s3dGroundTrackDelete(key) {
  if (s3dGroundTracks.delete(key)) {
    s3dScheduleGroundTrackFlush();
    s3dScheduleGroundTrackTailFlush();
  }
}

function s3dGroundTrackClear(prefix = '') {
  let removed = false;
  for (const key of [...s3dGroundTracks.keys()]) {
    if (prefix && !key.startsWith(prefix)) continue;
    s3dGroundTracks.delete(key);
    removed = true;
  }
  if (removed) {
    s3dScheduleGroundTrackFlush();
    s3dScheduleGroundTrackTailFlush();
  }
}

// Partial reveal: the body stops at the last SAMPLE at or before the playhead
// distance; the interpolated tip (and any head) is drawn by the tail source so
// it can glide per frame without re-uploading the whole line.
function s3dGroundTrackRevealIndex(cumDistM, dist) {
  if (!cumDistM || !(dist > 0)) return -1;
  let lo = 0, hi = cumDistM.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumDistM[mid] <= dist) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function s3dGroundTrackRevealTip(base, cumDistM, dist, lo) {
  if (!base || lo < 0 || lo + 1 >= base.length || !(cumDistM[lo + 1] > cumDistM[lo])) return null;
  const t = Math.max(0, Math.min(1, (dist - cumDistM[lo]) / (cumDistM[lo + 1] - cumDistM[lo])));
  const a = base[lo], b = base[lo + 1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function s3dGroundTrackCoords(e) {
  if (!e?.base) return null;
  if (e.revealDist != null) {
    const lo = s3dGroundTrackRevealIndex(e.cumDistM, e.revealDist);
    if (lo < 1) return null;
    return e.base.slice(0, lo + 1);
  }
  return e.base.length >= 2 ? e.base : null;
}

// The moving end: from the body's tip to the gliding dot (head) or the
// interpolated reveal tip.
function s3dGroundTrackTail(e) {
  if (!e?.base?.length) return null;
  const body = s3dGroundTrackCoords(e);
  const start = body ? body[body.length - 1] : e.base[0];
  let end = e.head;
  if (!end && e.revealDist != null) {
    end = s3dGroundTrackRevealTip(e.base, e.cumDistM, e.revealDist, s3dGroundTrackRevealIndex(e.cumDistM, e.revealDist));
  }
  if (!end) return null;
  if (start[0] === end[0] && start[1] === end[1]) return null;
  return [start, end];
}

// setData is not free (the worker re-indexes the line), so all mutations in a
// burst coalesce into one flush per S3D_GROUND_TRACK_FLUSH_MS.
function s3dScheduleGroundTrackFlush() {
  if (s3dGroundTrackTimer !== null) return;
  const wait = Math.max(0, S3D_GROUND_TRACK_FLUSH_MS - (performance.now() - s3dGroundTrackLastFlushMs));
  s3dGroundTrackTimer = setTimeout(() => {
    s3dGroundTrackTimer = null;
    s3dFlushGroundTracks();
  }, wait);
}

// The moving tail is a couple of points per track, so it can repaint every
// frame: that is what keeps the line end glued to the gliding ground dot.
function s3dScheduleGroundTrackTailFlush() {
  if (s3dGroundTrackTailRaf !== null) return;
  const run = () => { s3dGroundTrackTailRaf = null; s3dFlushGroundTrackTails(); };
  s3dGroundTrackTailRaf = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(run)
    : setTimeout(run, 16);
}

function s3dFlushGroundTrackTails() {
  const src = ctx.map3d()?.getSource?.(S3D_GROUND_TRACK_HEAD_SOURCE);
  if (!src?.setData) return;
  const features = [];
  if (ctx.s3dTrackShadow()) {
    for (const [key, e] of s3dGroundTracks) {
      const tail = s3dGroundTrackTail(e);
      if (!tail) continue;
      features.push({
        type: 'Feature',
        properties: { __key: key },
        geometry: { type: 'LineString', coordinates: tail }
      });
    }
  }
  src.setData({ type: 'FeatureCollection', features });
}

let s3dGroundTrackDrawnShadow = null;
let s3dGroundTrackStyleSeq = -1;
// The shadow preference suppresses drawing without dropping the entries, and a
// base-style swap recreates the source empty: both must repaint from the
// entries alone (nothing else about them changes).
function s3dSyncGroundTrackPref() {
  const on = !!ctx.s3dTrackShadow();
  const seq = typeof ctx.s3dStyleSwapSeq === 'function' ? ctx.s3dStyleSwapSeq() : 0;
  if (s3dGroundTrackDrawnShadow === on && s3dGroundTrackStyleSeq === seq) return;
  s3dGroundTrackDrawnShadow = on;
  s3dGroundTrackStyleSeq = seq;
  s3dScheduleGroundTrackFlush();
  s3dScheduleGroundTrackTailFlush();
}

function s3dFlushGroundTracks() {
  s3dGroundTrackLastFlushMs = performance.now();
  const src = ctx.map3d()?.getSource?.(S3D_GROUND_TRACK_SOURCE);
  if (!src?.setData) return;
  const on = !!ctx.s3dTrackShadow();
  s3dGroundTrackDrawnShadow = on;
  const features = [];
  if (on) {
    for (const [key, e] of s3dGroundTracks) {
      const coords = s3dGroundTrackCoords(e);
      if (!coords) continue;
      features.push({
        type: 'Feature',
        properties: { __key: key },
        geometry: { type: 'LineString', coordinates: coords }
      });
    }
  }
  src.setData({ type: 'FeatureCollection', features });
  // The body tip just moved: re-anchor the tail to it.
  s3dScheduleGroundTrackTailFlush();
}

// Tube ground track: the curve's ground path, keyed by the tube that owns it.
function s3dCreateTrackShadow(curve, key) {
  if (!ctx.s3dTrackShadow()) return null;
  const samples = s3dCurveGroundSamples(curve) || s3dGroundShadowSamples(curve?.__validPoints);
  if (!samples || samples.length < 2) { s3dGroundTrackDelete(key); return null; }
  s3dGroundTrackSetPath(key, samples);
  return { key };
}

// Only the real track lines get a ground shadow - not the progress ribbon
// (it retraces the same path and would double the shadow) and not the
// station-range decoration.
function s3dTrackShadowGroup(group) {
  const lines = ctx.s3dArrowLayer()?.lines;
  return !!lines && (group === lines.tracks || group === lines.replay);
}

// Head bridge (tube mode): joins the tube's ground track to the gliding
// ground spot. Two coordinates; the last one is refreshed per head pass.
function s3dRemoveShadowBridge(address) {
  s3dGroundTrackDelete('bridge:' + address);
}

function s3dSyncShadowBridge(address, anchor, pose) {
  if (!ctx.s3dTrackShadow() || !anchor || !pose ||
      !Number.isFinite(anchor[0]) || !Number.isFinite(anchor[1]) ||
      !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon)) {
    s3dRemoveShadowBridge(address);
    return;
  }
  s3dGroundTrackSetPath('bridge:' + address, [[anchor[1], anchor[0]], [pose.lon, pose.lat]]);
}

// Called per frame by the marker loop: keep the head bridge joined to the
// gliding ground spot (address keys of the head/anchor maps and of `live:`
// markers are both canonical, so they match directly). Only lng/lat change -
// the map's drape puts the line on the ground.
function s3dConnectShadowToGround(address, lon, lat) {
  const key = 'bridge:' + address;
  if (s3dGroundTracks.has(key)) s3dGroundTrackSetHead(key, lon, lat);
  // Unified strip: its ground track ends at the same dot, so refresh that head
  // here too - the 90 ms head pass alone left it stepping behind the dot.
  const strip = s3dLiveStripLast(address);
  if (strip?.shadow) s3dGroundTrackSetHead(strip.shadow.key, lon, lat);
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
    if (tube.userData.groundTrackKey) s3dGroundTrackDelete(tube.userData.groundTrackKey);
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
      const shadow = s3dCreateTrackShadow(curve, `tube:${++s3dGroundTrackSeq}`);
      if (shadow) tube.userData.groundTrackKey = shadow.key;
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
  s3dSyncGroundTrackPref();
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
    // Comp replay and no-follow multi-track replay render every selected
    // track through the replay progress renderer; do not also build tubes for
    // them here (double thickness/colour) or leak non-roster selections.
    const progressOwnsSelected = ctx.replaySource?.() !== 'igc'
      && (!!ctx.replayCompWindow?.() || !ctx.replayFollowAddress());
    for (const [address, entry] of ctx.selectedTracks().entries()) {
      // Only the replay aircraft's live track is replaced by the replay line.
      if (address === ctx.replayFollowAddress()) continue;
      if (progressOwnsSelected) continue;
      let ptsSrc = entry.points || [];
      if (ctx.replaySource?.() !== 'igc') {
        const tsMs = Number(ctx.replayTsMs?.());
        if (!Number.isFinite(tsMs) || tsMs <= 0) { continue; }
        ptsSrc = ptsSrc.filter(p => Number.isFinite(p?.[3]) && p[3] * 1000 <= tsMs);
        if (ptsSrc.length < 2) continue;
      }
      const segs = ctx.splitTrackSegments(ctx.collapseStationaryRunsForDisplay(ptsSrc));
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
  s3dGroundTrackDelete('replay');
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
  if (replayLineStrip?.sig === sig) {
    // Same layer-recreation orphaning as the live strips (Dec 28 2026):
    // re-attach to the current progress group after a style/map rebuild.
    if (replayLineStrip.mesh.parent !== group) {
      group.add(replayLineStrip.mesh);
      s3dScheduleGroundTrackFlush();
    }
    return replayLineStrip;
  }
  const plan = replayLineStripPlan(enriched);
  if (!plan) return replayLineStrip;
  const fallback = ctx.s3dResolveColor(ctx.replayColorFor?.(ctx.replayFollowAddress?.()), ctx.THEME.accent);
  // Chaikin-smoothed points (pure function of the plan — no live terrain or
  // zoom sampling anywhere in the build, so the shape cannot morph on
  // pan/zoom; the previous rounded-curve + s3dRenderAltitude build sampled
  // terrain lift at build-time zoom/DEM state and rebuilt on signature
  // changes, both of which read as shape-changing-while-panning).
  const smoothed = s3dDedupeStripPoints(smoothStripPoints(dropHairpinApexes(plan.pts)));
  if (smoothed.length < 2) return replayLineStrip;
  // Clear the previous strip only once its replacement exists (Dec 28 2026,
  // same transient-vanish guard as the live strips).
  s3dClearReplayLineStrip();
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
    const samples = s3dGroundShadowSamples(arrayPts);
    if (s3dGroundTrackSetPath('replay', samples)) shadow = { key: 'replay' };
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
  // The ground track reveals by the SAME distance, not by vertex fraction:
  // strip vertices are stride-decimated and unevenly spaced, so a vertex
  // fraction put the shadow up to kilometres ahead of the tip on real tracks.
  if (strip.shadow && d != null) s3dGroundTrackSetReveal(strip.shadow.key, d);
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
  for (const [address, raf] of liveLegRevealRaf) { try { cancelAnimationFrame(raf); } catch (_) {} }
  liveLegRevealRaf.clear();
  for (const [, strip] of liveLineStrips) {
    if (group && strip.mesh) group.remove(strip.mesh);
    ctx.s3dDisposeObject(strip.mesh);
  }
  liveLineStrips.clear();
  s3dGroundTrackClear('live:');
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
  if (existing?.sig === sig) {
    // Layer recreation (base-style swap / WebGL-loss map recreate) builds a
    // NEW arrow-layer group; the cached mesh is still parented to the dead
    // group and never renders. Re-attach it (THREE.add reparents) and force
    // the ground-shadow body flush into the new sources. Without this the
    // track vanished until the next fix changed the signature (Dec 28 2026).
    if (existing.mesh.parent !== group) {
      group.add(existing.mesh);
      s3dScheduleGroundTrackFlush();
    }
    return existing;
  }
  const fallback = ctx.s3dResolveColor(color, ctx.THEME.accent);
  const enriched = enrichTrackPoints(points);
  const plan = replayLineStripPlan(enriched);
  if (!plan) return existing || null;
  const smoothed = s3dDedupeStripPoints(smoothStripPoints(dropHairpinApexes(plan.pts)));
  if (smoothed.length < 2) return existing || null;
  // Dispose the previous mesh only once its replacement has been built: the
  // old order removed it first, so a transient plan failure (trimmed tail
  // segment, decimation to <2 points) made the track vanish until the next
  // fix. Keeping the old mesh draws slightly stale geometry for one poll
  // instead of nothing. (Dec 28 2026)
  if (existing) {
    group.remove(existing.mesh);
    ctx.s3dDisposeObject(existing.mesh);
    liveLineStrips.delete(key);
    if (existing.shadow) s3dGroundTrackDelete(existing.shadow.key);
  }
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
    const samples = s3dGroundShadowSamples(arrayPts);
    if (s3dGroundTrackSetPath('live:' + key, samples)) shadow = { key: 'live:' + key };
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
  // Reveal only a newly appended real leg (newer last-fix timestamp). First
  // build, window change, style swap and WebGL recovery keep the full draw.
  try {
    const lastTs = points.length ? Number(points[points.length - 1][3]) : 0;
    const prevTs = liveLegLastTs.get(address);
    if (Number.isFinite(lastTs) && lastTs > 0) {
      if (prevTs != null && lastTs > prevTs && points.length >= 2) {
        const a = points[points.length - 2], b = points[points.length - 1];
        const legM = Math.hypot(
          (b[0] - a[0]) * 111320,
          (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));
        s3dRevealLiveStripLeg(address, rec, legM, [a[0], a[1], a[2]], [b[0], b[1], b[2]]);
      }
      liveLegLastTs.set(address, lastTs);
    }
  } catch (_) {}
  return rec;
}

// Distance-clip reveal for a freshly appended live leg. The ribbon shader
// discards fragments past uCurrentDist and the draped shadow clips via
// revealDist, so the new true segment grows A->B smoothly instead of
// popping in (user directive Dec 31 2026). The marker glide is independent.
const liveLegRevealRaf = new Map(); // address -> raf id
const liveLegLastTs = new Map();    // address -> last revealed fix timestamp (s)
function s3dRevealLiveStripLeg(address, rec, legM, fromLL, toLL) {
  const uniforms = rec?.mesh?.material?.uniforms;
  const cum = rec?.plan?.cumDistM;
  if (!uniforms?.uCurrentDist || !cum || !(cum.length > 1) || !(legM > 1)) return;
  const total = cum[cum.length - 1];
  if (!(total > 0)) return;
  const start = Math.max(0, total - legM);
  const dur = Math.max(700, Math.min(2500, (legM / 400) * 1000));
  if (liveLegRevealRaf.has(address)) cancelAnimationFrame(liveLegRevealRaf.get(address));
  const shadowKey = rec.shadow?.key || null;
  const shEntry = shadowKey ? s3dGroundTracks.get(shadowKey) : null;
  const shTotal = shEntry?.cumDistM?.length ? shEntry.cumDistM[shEntry.cumDistM.length - 1] : total;
  const shStart = Math.max(0, shTotal - legM);
  const t0 = performance.now();
  // Apply the clipped start immediately so no fully-drawn frame flashes.
  try { uniforms.uCurrentDist.value = start; } catch (_) {}
  if (shadowKey) s3dGroundTrackSetReveal(shadowKey, shStart);
  const step = () => {
    const t = Math.max(0, Math.min(1, (performance.now() - t0) / dur));
    try { uniforms.uCurrentDist.value = start + (total - start) * t; } catch (_) {}
    if (shadowKey) s3dGroundTrackSetReveal(shadowKey, shStart + (shTotal - shStart) * t);
    if (t < 1) {
      liveLegRevealRaf.set(address, requestAnimationFrame(step));
    } else {
      liveLegRevealRaf.delete(address);
      try { uniforms.uCurrentDist.value = total; } catch (_) {}
      if (shadowKey) s3dGroundTrackSetReveal(shadowKey, shTotal);
    }
  };
  liveLegRevealRaf.set(address, requestAnimationFrame(step));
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
    // Keep the full last fix: the line ends at the last received point and
    // the marker glides ahead on its own (no head lead to trim for).
    const points = segs[i];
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
    if (rec.shadow) s3dGroundTrackDelete(rec.shadow.key);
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
// Strip ground-track head: the path is static, so between rebuilds it ends
// where the last fix left it - behind the gliding dot, or ahead of a frozen
// one. Stretch its last segment onto the dot so the ground track always ends
// at the ground spot and glides with it (the tube bridge does the same for
// tubes). The drape puts the line on the ground; only lng/lat change here.
function s3dSyncStripShadowHead(strip, lon, lat) {
  if (!strip?.shadow?.key) return;
  // Never stretch the ground-track head across a huge gap (see S3D_HEAD_STRETCH_MAX_M).
  const home = strip.homeLL;
  if (Array.isArray(home) && Number.isFinite(home[0]) && Number.isFinite(home[1]) &&
      Number.isFinite(lat) && Number.isFinite(lon) &&
      ctx.distMeters(home[0], home[1], lat, lon) > S3D_HEAD_STRETCH_MAX_M) return;
  s3dGroundTrackSetHead(strip.shadow.key, lon, lat);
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
    if (!strip) {
      // Newest segment produced no strip (gap-trimmed below 2 points right
      // after a coverage gap, or a transient plan failure): keep the older
      // segment strips instead of letting the drop loop below remove the
      // whole track. The head simply waits for the segment to grow.
      // (Dec 28 2026)
      const prefix = address + '#';
      for (const key of liveLineStrips.keys()) {
        if (key.startsWith(prefix)) { seen.add(address); break; }
      }
      continue;
    }
    seen.add(address);
    // The anchor is the strip's last real fix; kept for compatibility with
    // any external head/anchor readers (the live head lead itself is gone).
    const home = strip.homeLL;
    if (Array.isArray(home)) ctx.s3dTrackEndAnchor().set(address, [home[0], home[1], home[2]]);
    // No marker-pose shadow head: the draped track ends at the last real fix
    // and new legs reveal via s3dRevealLiveStripLeg (Dec 31 2026).
    s3dRefreshStripUniforms(strip.mesh);
  }
  for (const [key, strip] of [...liveLineStrips]) {
    const address = key.slice(0, key.lastIndexOf('#'));
    if (seen.has(address)) continue;
    lines.tracks.remove(strip.mesh);
    ctx.s3dDisposeObject(strip.mesh);
    liveLineStrips.delete(key);
    if (strip.shadow) s3dGroundTrackDelete(strip.shadow.key);
  }
  s3dReplaceThreeLines(lines.tracks, []);
  s3dReplaceThreeLines(lines.replay, []);
  s3dReplaceThreeLines(lines.progress, []);
  for (const k of ctx.s3dTrackEndAnchor().keys()) if (!ctx.selectedTracks().has(k)) ctx.s3dTrackEndAnchor().delete(k);
  return true;
}

const s3dProgressLineStrips = new Map(); // id -> {line, sig, count}

function s3dProgressDisposeRec(rec, group) {
  if (!rec) return;
  if (rec.line) {
    if (group && rec.line.parent === group) group.remove(rec.line);
    else rec.line.parent?.remove?.(rec.line);
    ctx.s3dDisposeObject(rec.line);
  }
  if (rec.tipLine) {
    if (group && rec.tipLine.parent === group) group.remove(rec.tipLine);
    else rec.tipLine.parent?.remove?.(rec.tipLine);
    ctx.s3dDisposeObject(rec.tipLine);
  }
}
function s3dProgressStripClear() {
  const group = ctx.s3dArrowLayer()?.lines?.progress;
  for (const [, rec] of s3dProgressLineStrips) s3dProgressDisposeRec(rec, group);
  s3dProgressLineStrips.clear();
}

function s3dProgressPointArray(seg) {
  if (Array.isArray(seg.points)) return seg.points;
  if (Array.isArray(seg.pointsRef)) return seg.pointsRef;
  return [];
}

function s3dProgressWritePoint(arr, idx, lon, lat, alt) {
  const renderAlt = s3dTrackCentreAltitude(lon, lat, alt);
  const mc = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], Number.isFinite(renderAlt) ? renderAlt : 0);
  arr[idx * 3] = mc.x; arr[idx * 3 + 1] = mc.y; arr[idx * 3 + 2] = mc.z;
}

function s3dProgressBuildLine(seg, color) {
  const THREE = ctx.s3dThree();
  if (!THREE || !window.maplibregl?.MercatorCoordinate) return null;
  const src = s3dProgressPointArray(seg);
  if (src.length < 2) return null;
  const vario = !!ctx.varioTrackMode();
  const pointColors = vario ? s3dVarioTrackColors(src, color) : null;
  const positions = new Float32Array(src.length * 3);
  for (let i = 0; i < src.length; i++) {
    const p = src[i];
    const lat = Array.isArray(p) ? p[0] : p?.lat;
    const lon = Array.isArray(p) ? p[1] : p?.lon;
    const alt = Array.isArray(p) ? p[2] : p?.alt;
    s3dProgressWritePoint(positions, i, lon, lat, alt);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (pointColors) {
    const colorArr = new Float32Array(src.length * 3);
    for (let i = 0; i < src.length; i++) {
      const rgb = s3dVarioRgb(THREE, pointColors[i], color);
      colorArr[i * 3] = rgb[0]; colorArr[i * 3 + 1] = rgb[1]; colorArr[i * 3 + 2] = rgb[2];
    }
    geom.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
  }
  geom.setDrawRange(0, 0);
  const mat = new THREE.LineBasicMaterial({
    color: pointColors ? 0xffffff : ctx.s3dResolveColor(color, ctx.THEME.accent),
    transparent: true,
    opacity: Number.isFinite(seg.opacity) ? seg.opacity : 1,
    vertexColors: !!pointColors,
  });
  const line = new THREE.Line(geom, mat);
  line.frustumCulled = false;
  line.renderOrder = -1;
  return line;
}

function s3dProgressBuildTipLine(opacity) {
  const THREE = ctx.s3dThree();
  if (!THREE || !window.maplibregl?.MercatorCoordinate) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3).setUsage(THREE.DynamicDrawUsage));
  geom.setDrawRange(0, 2);
  const mat = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: Number.isFinite(opacity) ? opacity : 1,
  });
  const line = new THREE.Line(geom, mat);
  line.frustumCulled = false;
  line.renderOrder = -1;
  line.visible = false;
  return line;
}

function s3dProgressTipColor(last, tip, fallback) {
  if (!ctx.varioTrackMode()) return fallback;
  const dt = Number(tip?.[3]) - Number(last?.[3]);
  const a = Number(last?.[2]), b = Number(tip?.[2]);
  const climb = (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(dt) && dt > 0 && dt < 300)
    ? (b - a) / dt : null;
  return ctx.varioColor(climb);
}

function s3dSyncThreeProgress(perSegment) {
  if (!ctx.s3dArrowLayer()?.lines) return;
  // First-person view: keep the forward view clean (no replay progress ribbon).
  if (ctx.replayActive() && ctx.replayFpvActive()) {
    s3dProgressStripClear();
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    s3dClearReplayLineStrip();
    return;
  }
  if (!ctx.tracksVisible()) {
    s3dProgressStripClear();
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    s3dClearReplayLineStrip();
    return;
  }
  // Focus line-strip mode: best quality for the followed enriched track.
  let focusStripActive = false;
  if (!REPLAY_LINE_DISABLED && ctx.replayActive() && typeof ctx.enrichedFocusPoints === 'function') {
    const enriched = ctx.enrichedFocusPoints();
    if (enriched?.length >= 2) {
      s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
      // Keep non-focus progress strips for multi-track comp replay, but don't
      // rebuild tubes. Focus strip handled below.
      if (s3dUpdateReplayLineStrip(enriched, ctx.replayTsMs())) {
        focusStripActive = true;
        // Fall through to manage non-focus segments as lightweight drawRange lines.
      } else {
        s3dClearReplayLineStrip();
      }
    } else {
      s3dClearReplayLineStrip();
    }
  } else {
    s3dClearReplayLineStrip();
  }

  const fallbackColor = (ctx.replaySource() === 'igc' && ctx.igcTracks().has(ctx.replayFollowAddress()))
    ? ctx.igcTracks().get(ctx.replayFollowAddress()).color
    : (ctx.aircraftColorOverride(ctx.replayFollowAddress()) || ctx.selectedTracks().get(ctx.replayFollowAddress())?.color || ctx.replayColorFor(ctx.replayFollowAddress()));
  const segs = (perSegment || []).map(seg => {
    if (Array.isArray(seg)) {
      return { id: `arr:${seg[0]?.[3] ?? 0}`, points: seg, color: fallbackColor, opacity: 1, widthPx: ctx.S3D_PROGRESS_PX(), cutoff: seg.length, tip: seg.length ? seg[seg.length - 1] : null };
    }
    const pts = Array.isArray(seg.points) ? seg.points : (Array.isArray(seg.pointsRef) ? seg.pointsRef : []);
    const cutoff = Number.isFinite(seg.cutoff) ? Math.max(0, Math.min(pts.length, seg.cutoff)) : (Array.isArray(seg.points) ? seg.points.length : pts.length);
    return {
      id: seg.id || `seg:${pts[0]?.[3] ?? 0}`,
      points: Array.isArray(seg.points) ? seg.points : null,
      pointsRef: Array.isArray(seg.pointsRef) ? seg.pointsRef : null,
      color: seg.color || fallbackColor,
      opacity: seg.opacity ?? 1,
      widthPx: seg.widthPx ?? ctx.S3D_PROGRESS_PX(),
      cutoff,
      tip: seg.tip || null,
      stripOwned: !!seg.stripOwned,
    };
  }).filter(s => (Array.isArray(s.points) ? s.points.length : (Array.isArray(s.pointsRef) ? s.pointsRef.length : 0)) >= 2);

  // If the focus strip already rendered the main focus track, skip rebuilding
  // that same track as a tube/line and just manage the others.
  const focusId = ctx.replayFollowAddress?.();

  const group = ctx.s3dArrowLayer().lines.progress;
  const wanted = new Set();
  let usedLightweight = false;

  for (const seg of segs) {
    if (focusStripActive && (seg.stripOwned || seg.id === focusId || String(seg.id || '').startsWith('focus-seg:'))) continue; // focus strip owns it
    const src = Array.isArray(seg.points) ? seg.points : seg.pointsRef;
    if (!Array.isArray(src) || src.length < 2) continue;
    const id = String(seg.id || '');
    const vario = !!ctx.varioTrackMode();
    const sig = `${id}|${src.length}|${src[0]?.[3] ?? ''}|${src[src.length - 1]?.[3] ?? ''}|${seg.color}|${seg.opacity}|${vario ? 1 : 0}`;
    wanted.add(id);
    let rec = s3dProgressLineStrips.get(id);
    if (!rec || rec.sig !== sig || !rec.line || rec.line.parent !== group) {
      s3dProgressDisposeRec(rec, group);
      const line = s3dProgressBuildLine({ ...seg, points: src }, seg.color);
      if (!line) continue;
      group.add(line);
      rec = { line, tipLine: null, sig, count: src.length, vario, resolvedColor: ctx.s3dResolveColor(seg.color, ctx.THEME.accent), tipResolvedColor: '' };
      s3dProgressLineStrips.set(id, rec);
    }
    const drawCount = Math.max(0, Math.min(rec.count, seg.cutoff || 0));
    rec.line.geometry.setDrawRange(0, drawCount);
    rec.line.visible = drawCount >= 2;
    // Material updates only when the value actually changes (10 Hz sync).
    const mat = rec.line.material;
    if (mat && !rec.vario) {
      const resolved = ctx.s3dResolveColor(seg.color, ctx.THEME.accent);
      if (rec.resolvedColor !== resolved && mat.color) {
        try { mat.color.set(resolved); } catch (_) {}
        rec.resolvedColor = resolved;
      }
    }
    if (mat && Number.isFinite(seg.opacity) && mat.opacity !== seg.opacity) {
      mat.transparent = seg.opacity < 1;
      mat.opacity = seg.opacity;
    }
    // Interpolated head tip (focus/IGC tracks): a 2-point extension so the
    // 3D line reaches the playhead instead of stepping at the last real fix.
    const tipRaw = seg.tip;
    const tip = Array.isArray(tipRaw) && Number.isFinite(Number(tipRaw[0])) && Number.isFinite(Number(tipRaw[1])) ? tipRaw : null;
    const last = drawCount > 0 ? src[drawCount - 1] : null;
    const tipExtra = !!(tip && last &&
      (Number(tip[0]) !== Number(last[0]) || Number(tip[1]) !== Number(last[1])));
    if (tipExtra) {
      if (!rec.tipLine) {
        rec.tipLine = s3dProgressBuildTipLine(seg.opacity);
        if (rec.tipLine) group.add(rec.tipLine);
      }
      const tl = rec.tipLine;
      if (tl) {
        const attr = tl.geometry.getAttribute('position');
        if (attr?.array) {
          s3dProgressWritePoint(attr.array, 0, last[1], last[0], last[2]);
          s3dProgressWritePoint(attr.array, 1, tip[1], tip[0], tip[2]);
          attr.needsUpdate = true;
        }
        const tipColor = rec.vario ? s3dProgressTipColor(last, tip, seg.color) : (seg.color || fallbackColor);
        const tipResolved = ctx.s3dResolveColor(tipColor, ctx.THEME.accent);
        if (tl.material?.color && rec.tipResolvedColor !== tipResolved) {
          try { tl.material.color.set(tipResolved); } catch (_) {}
          rec.tipResolvedColor = tipResolved;
        }
        if (tl.material && Number.isFinite(seg.opacity) && tl.material.opacity !== seg.opacity) {
          tl.material.transparent = seg.opacity < 1;
          tl.material.opacity = seg.opacity;
        }
        tl.visible = true;
      }
    } else if (rec.tipLine) {
      rec.tipLine.visible = false;
    }
    usedLightweight = true;
  }

  for (const [id, rec] of [...s3dProgressLineStrips]) {
    if (wanted.has(id)) continue;
    s3dProgressDisposeRec(rec, group);
    s3dProgressLineStrips.delete(id);
  }

  // If we used lightweight strips for everything, ensure no stale tubes remain.
  // Also clear tubes on an explicit empty-progress update.
  if (usedLightweight || focusStripActive || segs.length === 0) {
    s3dReplaceThreeLines(group, []);
  }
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
