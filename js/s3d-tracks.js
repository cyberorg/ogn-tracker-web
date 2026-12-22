// 3D track rendering: tube curves, vario vertex colours, segment signatures,
// Three.js line replacement/sync, progress lines and track-end heads.
// Extracted from app.js Dec 21 2026. initS3dTracks(ctx) receives getters for
// the live 3D/map state and shared helpers; render state stays in app.js.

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
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: new THREE.Color(ctx.s3dResolveColor(color, ctx.THEME.accent)) }));
    group.add(mesh);
    ctx.s3dTrackHeads().set(address, { mesh, sig });
    changed = true;
  }
  for (const [address, head] of ctx.s3dTrackHeads()) {
    if (seen.has(address)) continue;
    group.remove(head.mesh); ctx.s3dDisposeObject(head.mesh); ctx.s3dTrackHeads().delete(address);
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

function s3dCurveFromPoints(points) {
  const THREE = ctx.s3dThree();
  if (!THREE || !window.maplibregl?.MercatorCoordinate) return null;
  const valid = s3dSimplifyPoints(fillTrackAltitudes(points), 600);
  if (valid.length < 2) return null;
  const rawVecs = valid.map(p => {
    const elevation = ctx.s3dRenderAltitude(p[1], p[0], p[2]);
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
  // Ground shadow ribbons are not tubes, so they rescale here: same
  // constant-screen-width scheme, from their baked base radius/zoom.
  const rescaleShadow = (ground) => {
    const radius = ground.baseRadius * Math.pow(2, ground.baseZoom - zoom);
    if (!(radius > 0) || Math.abs(radius - ground.radius) / ground.radius < 1e-4) return;
    ground.radius = radius;
    s3dWriteShadowRibbon(ground.positions, ground.centers, ground.perp, radius, ground.samples.length);
    ground.attr.needsUpdate = true;
  };
  for (const group of [ctx.s3dArrowLayer().lines?.tracks, ctx.s3dArrowLayer().lines?.replay]) {
    s3dWalkGroundShadows(group, (obj, ground) => rescaleShadow(ground));
  }
  for (const bridge of s3dShadowBridges.values()) rescaleShadow(bridge);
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
const S3D_SHADOW_COLOR = 0x18222c;
const S3D_SHADOW_OPACITY = 0.55;
// WebGL lines are always 1 px, so the shadow is drawn as a flat ribbon (two
// vertices per sample) whose width is baked at the current zoom.
const S3D_SHADOW_WIDTH_PX = 3;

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
  const elev = ctx.s3dTerrainFootprintMaxM(sample[0], sample[1]);
  // 0 is MapLibre's "tile not loaded yet" sentinel here, not sea level (same
  // convention as the ground-stick markers) - keep the fallback until real DEM
  // data arrives, or the shadow sits at sea level under the terrain.
  const resolved = Number.isFinite(elev) && elev !== 0;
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

function s3dRefreshShadowTerrain() {
  if (s3dShadowUnresolved <= 0) return;
  // Never rewrite shadow vertices mid-gesture (see the settle debounce below
  // for the camera paths this flag does not cover).
  if (ctx.cameraMovingNow?.()) return;
  const version = ctx.s3dTerrainVersion();
  if (version === s3dShadowTerrainVersion) return;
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
  s3dShadowTerrainVersion = version;
  const lines = ctx.s3dArrowLayer()?.lines;
  if (!lines) return;
  let unresolved = 0;
  for (const group of [lines.tracks, lines.replay]) {
    s3dWalkGroundShadows(group, (line, ground) => {
      const attr = line.geometry?.getAttribute?.('position');
      if (!attr) return;
      let missing = 0;
      // Ribbon shadow: two vertices per sample around the terrain position.
      const { centers, perp, radius } = ground;
      for (let i = 0; i < ground.samples.length; i++) {
        const pos = s3dShadowSamplePosition(ground.samples[i]);
        if (!pos.resolved) { missing++; continue; }
        centers[i * 3] = pos.x;
        centers[i * 3 + 1] = pos.y;
        centers[i * 3 + 2] = pos.z;
        const px = perp[i * 2] * radius, py = perp[i * 2 + 1] * radius;
        const k = i * 6;
        attr.array[k] = pos.x + px;
        attr.array[k + 1] = pos.y + py;
        attr.array[k + 2] = pos.z;
        attr.array[k + 3] = pos.x - px;
        attr.array[k + 4] = pos.y - py;
        attr.array[k + 5] = pos.z;
      }
      ground.unresolved = missing;
      unresolved += missing;
      attr.needsUpdate = true;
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
function s3dShadowPerp(centers, n) {
  const perp = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1) * 3, b = Math.min(n - 1, i + 1) * 3;
    let dx = centers[b] - centers[a];
    let dy = centers[b + 1] - centers[a + 1];
    const len = Math.hypot(dx, dy);
    if (len > 1e-20) { dx /= len; dy /= len; } else { dx = 1; dy = 0; }
    perp[i * 2] = -dy;
    perp[i * 2 + 1] = dx;
  }
  return perp;
}

// Two ribbon vertices (left/right of the path) per sample.
function s3dWriteShadowRibbon(positions, centers, perp, radius, n) {
  for (let i = 0; i < n; i++) {
    const px = perp[i * 2] * radius, py = perp[i * 2 + 1] * radius;
    const c = i * 3, k = i * 6;
    positions[k] = centers[c] + px;
    positions[k + 1] = centers[c + 1] + py;
    positions[k + 2] = centers[c + 2];
    positions[k + 3] = centers[c] - px;
    positions[k + 4] = centers[c + 1] - py;
    positions[k + 5] = centers[c + 2];
  }
}

function s3dCreateTrackShadow(curve, THREE, renderOrder, opacity = 1) {
  if (!window.maplibregl?.MercatorCoordinate) return null;
  const samples = s3dCurveGroundSamples(curve) || s3dGroundShadowSamples(curve?.__validPoints);
  if (samples.length < 2) return null;
  const n = samples.length;
  const centers = new Float32Array(n * 3);
  let unresolved = 0;
  for (let i = 0; i < n; i++) {
    const pos = s3dShadowSamplePosition(samples[i]);
    centers[i * 3] = pos.x;
    centers[i * 3 + 1] = pos.y;
    centers[i * 3 + 2] = pos.z;
    if (!pos.resolved) unresolved++;
  }
  const radius = s3dLineRadius([[samples[0][1], samples[0][0]]], S3D_SHADOW_WIDTH_PX);
  if (!(radius > 0)) return null;
  const perp = s3dShadowPerp(centers, n);
  const positions = new Float32Array(n * 2 * 3);
  s3dWriteShadowRibbon(positions, centers, perp, radius, n);
  const indices = new Uint16Array((n - 1) * 6);
  for (let i = 0; i < n - 1; i++) {
    const k = i * 6, v = i * 2;
    indices[k] = v; indices[k + 1] = v + 1; indices[k + 2] = v + 2;
    indices[k + 3] = v + 1; indices[k + 4] = v + 3; indices[k + 5] = v + 2;
  }
  const geom = new THREE.BufferGeometry();
  const attr = new THREE.BufferAttribute(positions, 3);
  geom.setAttribute('position', attr);
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  const mat = new THREE.MeshBasicMaterial({
    color: S3D_SHADOW_COLOR,
    transparent: true,
    opacity: Math.max(0.08, S3D_SHADOW_OPACITY * Math.max(0, Math.min(1, opacity))),
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = renderOrder;
  mesh.frustumCulled = false;
  mesh.userData.groundShadow = {
    samples, unresolved, centers, perp, radius, positions, attr,
    baseRadius: radius,
    baseZoom: ctx.map3d()?.getZoom() ?? 14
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
    const attr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('position', attr);
    const indices = new Uint16Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) {
      const k = i * 6, v = i * 2;
      indices[k] = v; indices[k + 1] = v + 1; indices[k + 2] = v + 2;
      indices[k + 3] = v + 1; indices[k + 4] = v + 3; indices[k + 5] = v + 2;
    }
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    const mat = new THREE.MeshBasicMaterial({
      color: S3D_SHADOW_COLOR,
      transparent: true,
      opacity: S3D_SHADOW_OPACITY * 0.8,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = -4;
    mesh.frustumCulled = false;
    group.add(mesh);
    const radius = s3dLineRadius([[anchor[1], anchor[0]]], S3D_SHADOW_WIDTH_PX);
    bridge = {
      mesh, positions, attr,
      centers: new Float32Array(cap * 3),
      perp: new Float32Array(cap * 2),
      radius,
      baseRadius: radius,
      baseZoom: ctx.map3d()?.getZoom() ?? 14,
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
  bridge.perp = s3dShadowPerp(bridge.centers, samples.length);
  s3dWriteShadowRibbon(bridge.positions, bridge.centers, bridge.perp, bridge.radius, samples.length);
  if (unresolved) {
    s3dShadowUnresolved += unresolved;
    s3dShadowTerrainVersion = -1;
  }
  bridge.endIdx = samples.length - 1;
  bridge.mesh.geometry.setDrawRange(0, (samples.length - 1) * 6);
  bridge.attr.needsUpdate = true;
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
  // Perpendicular for the moved head from the previous sample.
  const p = Math.max(0, i - 1) * 3;
  let dx = mc.x - bridge.centers[p], dy = mc.y - bridge.centers[p + 1];
  const len = Math.hypot(dx, dy);
  if (len > 1e-20) { dx /= len; dy /= len; } else { dx = 1; dy = 0; }
  const px = -dy * bridge.radius, py = dx * bridge.radius;
  const k = i * 6;
  bridge.positions[k] = mc.x + px;
  bridge.positions[k + 1] = mc.y + py;
  bridge.positions[k + 2] = mc.z;
  bridge.positions[k + 3] = mc.x - px;
  bridge.positions[k + 4] = mc.y - py;
  bridge.positions[k + 5] = mc.z;
  bridge.attr.needsUpdate = true;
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
    // Real depth: tubes occlude and are occluded by aircraft, terrain and each
    // other, so a higher track paints over an aircraft and a lower one hides
    // behind it (and behind hills). Only near-opaque tubes write depth, so
    // faint underlays along the same path cannot cut harsh holes into the
    // brighter progress tube drawn after them.
    const mat = new THREE.MeshBasicMaterial({
      color: hasVario ? 0xffffff : new THREE.Color(fallback),
      vertexColors: hasVario,
      transparent: opacity < 1,
      opacity,
      depthTest: true,
      depthWrite: opacity >= 0.9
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
      const shadow = s3dCreateTrackShadow(curve, THREE, lineOrder - 1, opacity);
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
    s3dClearTrackHeads();
    // Station decoration follows selection, not the track-visibility toggle.
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.stations, ctx.stationRangeSegments());
    return;
  }
  if (!ctx.replayActive()) {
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
    // Anchors belong to the selected set; drop any for removed tracks.
    for (const k of ctx.s3dTrackEndAnchor().keys()) if (!ctx.selectedTracks().has(k)) ctx.s3dTrackEndAnchor().delete(k);
  } else {
    const otherTracks = [];
    s3dClearTrackHeads();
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

    const replayBase = [];
    if (ctx.replaySource() === 'igc') {
      for (const t of ctx.igcTracks().values()) {
        if (!t.visible) continue;
        const isFocus = t.id === ctx.replayFollowAddress();
        const basePts = ctx.thinReplayPoints(t.points, 1500).map(p => [p[0], p[1], p[2], p[3]]);
        // First-person view: the IGC base track ahead of the playhead is the
        // "rushing track" — drop it to a whisper so terrain dominates.
        const baseOpacity = isFocus ? (ctx.replayFpvActive() ? 0.08 : 0.25) : 0.18;
        if (basePts.length >= 2) replayBase.push({ points: basePts, color: t.color, opacity: baseOpacity, widthPx: isFocus ? 2 : 1.5, key: `igc:${t.id}` });
      }
    }
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.replay, replayBase);
  }
  s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.stations, ctx.stationRangeSegments());
}

function s3dSyncThreeProgress(perSegment) {
  if (!ctx.s3dArrowLayer()?.lines) return;
  // First-person view: keep the forward view clean (no replay progress ribbon).
  if (ctx.replayActive() && ctx.replayFpvActive()) {
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    return;
  }
  if (!ctx.tracksVisible()) {
    s3dReplaceThreeLines(ctx.s3dArrowLayer().lines.progress, []);
    return;
  }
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
  return [p[1], p[0], ctx.s3dRenderAltitude(p[1], p[0], p[2])];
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

export { s3dLineFeature, fillTrackAltitudes, s3dSimplifyPoints, trackMetersPerPixel, trackCornerTrimMeters, trimTrackEndByPx, s3dTrackGapPxFor, s3dLiveHeadPose, s3dTrackHeadSegment, s3dClearTrackHeads, s3dUpdateTrackHeads, s3dPointSegmentDistance, s3dCurveDeviationM, s3dPolylineCurve, s3dRoundedCornerCurve, s3dCurveFromPoints, s3dCurvePoints, s3dLineRadius, s3dResizeThreeLines, s3dVarioTrackColors, s3dVarioRgb, s3dApplyVarioVertexColors, s3dThreeSegmentSignature, s3dReplaceThreeLines, fpvTrimTrackAheadRuns, s3dSyncThreeLines, s3dSyncThreeProgress, s3dTrackPointCoords, s3dTrackLineFeature, s3dTrackLineFeatures, s3dConnectShadowToGround };
