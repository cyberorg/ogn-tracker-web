// 3D volume meshes (airspace and task cylinders): terrain-draped rings,
// smooth-normal walls, tube base rims, and the airspace sync. Extracted from
// app.js Dec 21 2026. initS3dVolumes(ctx) receives getters for live 3D state;
// the shared ring-mesh builder is exported back for comp.js task volumes.

let ctx = null;

export function initS3dVolumes(c) {
  ctx = c;
}

function s3dClearAirspaceGroup() {
  const g = ctx.s3dArrowLayer()?.airspaceGroup;
  if (!g) return;
  while (g.children.length) {
    const c = g.children.pop();
    ctx.s3dDisposeObject(c);
  }
}

const s3dVolumeTerrainCache = new Map();
function s3dVolumeTerrainM(lon, lat) {
  const key = `${lat.toFixed(5)},${lon.toFixed(5)}|${ctx.s3dTerrainZoomBucket()}|${ctx.s3dTerrainVersion()}`;
  const hit = s3dVolumeTerrainCache.get(key);
  if (hit !== undefined) return hit;
  const value = ctx.s3dTerrainFootprintMaxM(lon, lat);
  if (s3dVolumeTerrainCache.size >= ctx.S3D_VOLUME_TERRAIN_CACHE_MAX()) {
    let excess = Math.floor(ctx.S3D_VOLUME_TERRAIN_CACHE_MAX() / 2);
    for (const k of s3dVolumeTerrainCache.keys()) { if (excess-- <= 0) break; s3dVolumeTerrainCache.delete(k); }
  }
  s3dVolumeTerrainCache.set(key, value);
  return value;
}

function s3dAirspaceTerrainFloor(lon, lat, floorM, ref) {
  const base = Number.isFinite(floorM) ? floorM : 0;
  const t = s3dVolumeTerrainM(lon, lat);
  if (t == null || !Number.isFinite(t)) {
    // DEM tile not loaded for this point yet: fall back to the declared
    // floor and flag the build so the terrain refresh rebuilds it later.
    ctx.s3dVolumeTerrainMissed = true;
    return Math.max(0, base);
  }
  if (ref === 'AGL') {
    return t + Math.max(Math.max(0, base), ctx.S3D_VOLUME_BASE_CLEARANCE_M());
  }
  // GND/SFC floors sit on the terrain; MSL floors keep their altitude where
  // the terrain is lower and drape onto it (plus clearance) where a ridge
  // rises above the floor — a planar rim there would dive underground and
  // break up against the hillside.
  return Math.max(Math.max(0, base), t + ctx.S3D_VOLUME_BASE_CLEARANCE_M());
}

// Adaptively densify a closed volume ring ([lon,lat] pairs, last == first)
// for terrain draping: an edge is split at its midpoint when it is longer
// than S3D_VOLUME_RING_MAX_SEG_M or when the rendered floor at the midpoint
// bulges more than S3D_VOLUME_RING_BULGE_M above the edge chord, recursing
// to S3D_VOLUME_RING_MIN_SEG_M. Total points per ring are capped. Returns a
// new closed ring; walls/top/bottom built from it then meet the ground
// continuously instead of chords cutting through intermediate ridges.
// Zoom-aware per-ring densify cap: at wide views a 600 m segment is sub-pixel,
// so densifying every ring to 800 pts (and terrain-sampling each midpoint)
// buys nothing visible. ~800 pts at close zoom, ~120 at continental zoom.
function s3dVolumeRingMaxPts() {
  if (!ctx.map3d() || !ctx.map3dReady()) return 200;
  let spanKm = 0;
  try {
    const b = ctx.map3d().getBounds?.();
    if (b) {
      const latKm = Math.abs(b.getNorth() - b.getSouth()) * 110.574;
      const lonKm = Math.abs(b.getEast() - b.getWest()) * 111.320 * Math.cos((b.getNorth() + b.getSouth()) / 2 * Math.PI / 180);
      spanKm = Math.max(latKm, lonKm);
    }
  } catch (_) {}
  if (!Number.isFinite(spanKm) || spanKm <= 0) return 200;
  return Math.max(120, Math.min(ctx.S3D_VOLUME_RING_MAX_PTS(), Math.round(24000 / spanKm)));
}

function s3dDensifyVolumeRing(ring, floorM, ref, maxPtsOverride) {
  if (!Array.isArray(ring) || ring.length < 3) return ring;
  const open = [];
  for (const p of ring) {
    if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) open.push([p[0], p[1]]);
  }
  if (open.length > 1 && open[0][0] === open[open.length - 1][0] && open[0][1] === open[open.length - 1][1]) open.pop();
  const n0 = open.length;
  if (n0 < 3) return ring;
  const floors = open.map(p => s3dAirspaceTerrainFloor(p[0], p[1], floorM, ref));
  const cap = Math.min(ctx.S3D_VOLUME_RING_MAX_PTS(), s3dVolumeRingMaxPts(), Number.isFinite(maxPtsOverride) ? Math.floor(maxPtsOverride) : Infinity);
  const budget = { left: Math.max(0, cap - n0) };
  const out = [];
  const subdivide = (a, fa, b, fb, depth) => {
    if (depth >= ctx.S3D_VOLUME_RING_MAX_DEPTH() || budget.left <= 0) return;
    const lenM = ctx.distMeters(a[1], a[0], b[1], b[0]);
    if (lenM <= ctx.S3D_VOLUME_RING_MIN_SEG_M()) return;
    let dLon = b[0] - a[0];
    if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
    const mid = [ctx.s3dWrapLon(a[0] + dLon / 2), (a[1] + b[1]) / 2];
    const fm = s3dAirspaceTerrainFloor(mid[0], mid[1], floorM, ref);
    const bulge = fm - (fa + fb) / 2;
    if (lenM <= ctx.S3D_VOLUME_RING_MAX_SEG_M() && bulge <= ctx.S3D_VOLUME_RING_BULGE_M()) return;
    budget.left--;
    subdivide(a, fa, mid, fm, depth + 1);
    out.push(mid);
    subdivide(mid, fm, b, fb, depth + 1);
  };
  for (let i = 0; i < n0; i++) {
    const a = open[i], b = open[(i + 1) % n0];
    out.push(a);
    subdivide(a, floors[i], b, floors[(i + 1) % n0], 0);
  }
  out.push(out[0].slice());
  return out;
}

// Builders bracket their work with these (comp.js via ctx getters) so a
// build that sampled any not-yet-loaded DEM tile re-queues a rebuild on the
// next terrain refresh instead of keeping its fallback base.
function s3dVolumeBuildBegin() { ctx.s3dVolumeTerrainMissed = false; }
function s3dVolumeBuildEnd() { if (ctx.s3dVolumeTerrainMissed) ctx.s3dVolumesNeedTerrainRebuild() = true; }

// Expanded camera bounds for volume-build culling (pad = one full view span
// per side, so small pans don't churn the culled set). Null = build
// everything (globe, antimeridian-spanning view, map not ready).
function s3dVolumeCullBounds() {
  if (!ctx.map3d() || !ctx.map3dReady() || ctx.autoGlobeActive()) return null;
  let b;
  try { b = ctx.map3d().getBounds?.(); } catch (_) { return null; }
  if (!b) return null;
  let w, e, s, n;
  try { w = b.getWest(); e = b.getEast(); s = b.getSouth(); n = b.getNorth(); } catch (_) { return null; }
  if (![w, e, s, n].every(Number.isFinite) || e < w || n < s) return null;
  const padLon = e - w, padLat = n - s;
  return {
    west: Math.max(-180, w - padLon), east: Math.min(180, e + padLon),
    south: Math.max(-90, s - padLat), north: Math.min(90, n + padLat),
  };
}
function s3dVolumeBoundsKey() {
  const b = s3dVolumeCullBounds();
  if (!b) return 'all';
  return [b.west, b.east, b.south, b.north].map(v => Math.round(v * 4) / 4).join(',');
}
function s3dLonLatInBounds(lon, lat, b) {
  return !b || (lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north);
}

// Closed tube geometry along a volume's bottom rim (mercator [x,y,z] points),
// radius sized for a constant screen width via s3dLineRadius (same scheme as
// track tubes). Returns { geom, info } where info feeds s3dResizeThreeLines
// zoom rescaling, or null when a tube cannot be built (1px line fallback).
function s3dVolumeBaseTubeGeom(THREE, botPts, refLat, refLon) {
  if (!THREE?.Vector3 || !THREE?.BufferGeometry || !Array.isArray(botPts)) return null;
  let pts = [];
  for (const p of botPts) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue;
    const prev = pts[pts.length - 1];
    if (prev && prev[0] === p[0] && prev[1] === p[1] && prev[2] === p[2]) continue;
    pts.push([p[0], p[1], p[2]]);
  }
  if (pts.length > 1) {
    const f = pts[0], l = pts[pts.length - 1];
    if (f[0] === l[0] && f[1] === l[1] && f[2] === l[2]) pts.pop();
  }
  if (pts.length < 3) return null;
  const lat = Number(refLat), lon = Number(refLon);
  const radius = ctx.s3dLineRadius([[Number.isFinite(lat) ? lat : 0, Number.isFinite(lon) ? lon : 0]], ctx.S3D_VOLUME_BASE_WIDTH_PX());
  if (!(radius > 0)) return null;
  try {
    // Densified edges can still be long next to a 2px tube radius at high
    // zoom; subdivide (linear midpoints, mercator units) for a smooth rim.
    for (let pass = 0; pass < 3 && pts.length < 2400; pass++) {
      const next = [];
      let split = false;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        next.push(a);
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) > radius * 6) {
          next.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
          split = true;
        }
      }
      pts = next;
      if (!split) break;
    }
    const n = pts.length, radial = 5;
    const V3 = THREE.Vector3;
    const centersV = pts.map(p => new V3(p[0], p[1], p[2]));
    const tangents = [], normals = [], binormals = [];
    for (let i = 0; i < n; i++) {
      const t = centersV[(i + 1) % n].clone().sub(centersV[(i - 1 + n) % n]);
      if (t.lengthSq() < 1e-20) return null;
      tangents.push(t.normalize());
    }
    // Parallel-transport frames along the loop (cheaper and twist-stable
    // vs TubeGeometry's Frenet frames + arc-length getPointAt sampling).
    let n0 = new V3().crossVectors(tangents[0], new V3(0, 0, 1));
    if (n0.lengthSq() < 1e-12) n0 = new V3().crossVectors(tangents[0], new V3(0, 1, 0));
    if (n0.lengthSq() < 1e-20) return null;
    normals.push(n0.normalize());
    for (let i = 1; i < n; i++) {
      const proj = normals[i - 1].clone().sub(tangents[i].clone().multiplyScalar(normals[i - 1].dot(tangents[i])));
      if (proj.lengthSq() < 1e-20) {
        proj.crossVectors(tangents[i], new V3(0, 0, 1));
        if (proj.lengthSq() < 1e-20) proj.crossVectors(tangents[i], new V3(0, 1, 0));
      }
      normals.push(proj.normalize());
    }
    // Closure: distribute the transported-around-the-loop twist mismatch.
    {
      const t0 = tangents[0];
      const endProj = normals[n - 1].clone().sub(t0.clone().multiplyScalar(normals[n - 1].dot(t0)));
      if (endProj.lengthSq() > 1e-20) {
        endProj.normalize();
        const angle = Math.atan2(new V3().crossVectors(normals[0], endProj).dot(t0), normals[0].dot(endProj));
        for (let i = 1; i < n; i++) normals[i].applyAxisAngle(tangents[i], -angle * (i / n));
      }
    }
    for (let i = 0; i < n; i++) binormals.push(new V3().crossVectors(tangents[i], normals[i]).normalize());
    const centers = new Float32Array(n * 3);
    const pos = new Float32Array(n * radial * 3);
    for (let i = 0; i < n; i++) {
      const c = centersV[i], N = normals[i], B = binormals[i];
      centers[i * 3] = c.x; centers[i * 3 + 1] = c.y; centers[i * 3 + 2] = c.z;
      for (let j = 0; j < radial; j++) {
        const a = (j / radial) * Math.PI * 2, ca = Math.cos(a) * radius, sa = Math.sin(a) * radius;
        const o = (i * radial + j) * 3;
        pos[o] = c.x + N.x * ca + B.x * sa;
        pos[o + 1] = c.y + N.y * ca + B.y * sa;
        pos[o + 2] = c.z + N.z * ca + B.z * sa;
      }
    }
    const idx = new Uint32Array(n * radial * 6);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n;
      for (let j = 0; j < radial; j++) {
        const j2 = (j + 1) % radial;
        const a = i * radial + j, b = i2 * radial + j, c2 = i2 * radial + j2, d = i * radial + j2;
        idx[k++] = a; idx[k++] = b; idx[k++] = c2; idx[k++] = a; idx[k++] = c2; idx[k++] = d;
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    return {
      geom,
      info: {
        centers,
        basePositions: Float32Array.from(pos),
        baseRadius: radius,
        currentRadius: radius,
        baseZoom: ctx.map3d()?.getZoom?.() ?? 14,
        ringStride: radial * 3,
      },
    };
  } catch (_) { return null; }
}

// Shared volume mesh assembly for airspace polygons and task cylinders:
// draped base/top vertices, indexed wall strip, triangulated cap, top rim
// line and 2px base-rim tube (1px line fallback). Callers own ring
// preparation (simplify/densify/culling/budgets) and pass per-mesh userData
// slots so click hit-testing and live-opacity walks keep their shapes.
function s3dBuildVolumeRingMeshes({ parent, ring, floorM, floorRef, ceilM, ceilGapM = 10, color, wallAlpha, capAlpha, outlineAlpha, orderOff = 0, userData = {} }) {
  const THREE = ctx.s3dThree();
  const Mc = window.maplibregl?.MercatorCoordinate;
  if (!THREE || !Mc || !parent || !Array.isArray(ring)) return false;
  const n = ring.length - 1; // excluding duplicate closing point
  if (n < 3) return false;
  const top = new Array(n);
  const bot = new Array(n);
  for (let i = 0; i < n; i++) {
    const lon = ring[i][0], lat = ring[i][1];
    const fM = s3dAirspaceTerrainFloor(lon, lat, floorM, floorRef);
    const cM = Math.max(fM + ceilGapM, ceilM);
    const mcB = Mc.fromLngLat([lon, lat], fM);
    const mcT = Mc.fromLngLat([lon, lat], cM);
    if (!mcB || !mcT) return false;
    bot[i] = [mcB.x, mcB.y, mcB.z];
    top[i] = [mcT.x, mcT.y, mcT.z];
  }
  const applyUserData = (mesh, slot) => { if (slot) Object.assign(mesh.userData, slot); };

  // walls: indexed strip (shared bot/top vertices) with smooth normals,
  // no per-quad facet seams.
  const wallPos = [];
  for (let i = 0; i < n; i++) wallPos.push(bot[i][0], bot[i][1], bot[i][2]);
  for (let i = 0; i < n; i++) wallPos.push(top[i][0], top[i][1], top[i][2]);
  const wallIdx = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    wallIdx.push(i, j, n + j, i, n + j, n + i);
  }
  if (wallPos.length) {
    const wallGeom = new THREE.BufferGeometry();
    wallGeom.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wallGeom.setIndex(wallIdx);
    wallGeom.computeVertexNormals();
    const wallMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: wallAlpha, side: THREE.DoubleSide, depthWrite: false });
    const wallMesh = new THREE.Mesh(wallGeom, wallMat);
    wallMesh.renderOrder = -0.5 + orderOff;
    applyUserData(wallMesh, userData.wall);
    parent.add(wallMesh);
  }

  // top cap triangulation in local 2D (lon,lat)
  try {
    const pts2 = ring.slice(0, n).map(p => new THREE.Vector2(p[0], p[1]));
    const tris = THREE.ShapeUtils.triangulateShape(pts2, []);
    if (Array.isArray(tris) && tris.length) {
      const capPos = [];
      for (const tri of tris) {
        for (const idx of tri) {
          const t = top[idx];
          if (t) capPos.push(t[0], t[1], t[2]);
        }
      }
      if (capPos.length) {
        const capGeom = new THREE.BufferGeometry();
        capGeom.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
        capGeom.computeVertexNormals();
        const capMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: capAlpha, side: THREE.DoubleSide, depthWrite: false });
        const capMesh = new THREE.Mesh(capGeom, capMat);
        capMesh.renderOrder = -0.5 + orderOff;
        applyUserData(capMesh, userData.cap);
        parent.add(capMesh);
      }
    }
  } catch (_) {}

  // outline (top and bottom). The bottom rim is a 2px depth-tested tube —
  // fat enough in world units at z8 to stay continuous, and correctly
  // occluded by aircraft models/terrain. (A depthTest:false ghost pass was
  // tried and removed: it painted over 3D markers.) No vertical edges.
  const topPos = [], botPos = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    topPos.push(top[i][0], top[i][1], top[i][2], top[j][0], top[j][1], top[j][2]);
    botPos.push(bot[i][0], bot[i][1], bot[i][2], bot[j][0], bot[j][1], bot[j][2]);
  }
  if (topPos.length) {
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(topPos, 3));
    const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: outlineAlpha, depthWrite: false });
    const line = new THREE.LineSegments(lineGeom, lineMat);
    line.renderOrder = -0.4 + orderOff;
    applyUserData(line, userData.top);
    parent.add(line);
  }
  if (botPos.length) {
    // Base rim as a 2px tube (screen-constant via s3dResizeThreeLines),
    // depth-tested. Falls back to a 1px line when a tube cannot be built.
    const tubeData = s3dVolumeBaseTubeGeom(THREE, bot, ring[0][1], ring[0][0]);
    if (tubeData) {
      const botTube = new THREE.Mesh(tubeData.geom, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: outlineAlpha, depthWrite: false, side: THREE.DoubleSide }));
      botTube.renderOrder = -0.4 + orderOff;
      applyUserData(botTube, userData.base);
      botTube.userData.lineGeom = tubeData.info;
      parent.add(botTube);
    } else {
      const botGeom = new THREE.BufferGeometry();
      botGeom.setAttribute('position', new THREE.Float32BufferAttribute(botPos, 3));
      const botMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: outlineAlpha, depthWrite: false });
      const botLine = new THREE.LineSegments(botGeom, botMat);
      botLine.renderOrder = -0.4 + orderOff;
      applyUserData(botLine, userData.baseLine);
      parent.add(botLine);
    }
  }
  return true;
}

function s3dBuildAirspaceVolumes(fc) {
  const THREE = ctx.s3dThree();
  const Mc = window.maplibregl?.MercatorCoordinate;
  const group = ctx.s3dArrowLayer()?.airspaceGroup;
  if (!THREE || !Mc || !group) return;
  s3dVolumeBuildBegin();
  s3dClearAirspaceGroup();
  const cullBounds = s3dVolumeCullBounds();
  const features = Array.isArray(fc?.features) ? fc.features.slice() : [];
  const prio = { controlled: 0, restricted: 1, glider: 2, other: 3 };
  features.sort((a,b) => (prio[a?.properties?.__gid] ?? 9) - (prio[b?.properties?.__gid] ?? 9));
  const maxFeatures = 400;
  let count = 0;
  let ptsBudget = ctx.S3D_VOLUME_BUILD_MAX_PTS();
  for (const f of features) {
    if (count >= maxFeatures) break;
    const geom = f?.geometry;
    const props = f?.properties || {};
    if (!geom) continue;
    const polys = geom.type === 'Polygon' ? [geom.coordinates]
      : geom.type === 'MultiPolygon' ? geom.coordinates
      : [];
    const color = new THREE.Color(ctx.s3dResolveColor(props.__color || ctx.airspaceFeatureColor(props), ctx.THEME().yellow));
    // Honest 0-100% (same scheme as task volumes): cap takes the fill
    // value verbatim; walls reach 1.0 at fill=1 (0.7 + 0.3*fill factor).
    const baseAlpha = Math.max(0.02, Math.min(1, Number(ctx.airspacePrefs().fillOpacity) || 0.12));
    const outlineAlpha = Math.max(0.05, Math.min(1, Number(ctx.airspacePrefs().outlineOpacity) || 0.7));
    const floorRef = String(props.floorRef || (props.__floorM <= 0 ? 'GND' : 'MSL')).toUpperCase();
    const ceilM = Math.max(0, Number(props.__ceilM ?? props.ceilingM ?? 3000));
    let floorM = Math.max(0, Number(props.__floorM ?? props.floorM ?? 0));
    for (const poly of polys) {
      if (!Array.isArray(poly) || !poly.length) continue;
      const outer = Array.isArray(poly[0]) ? poly[0] : [];
      if (outer.length < 3) continue;
      // simplify ring for perf
      const step = outer.length > 120 ? Math.ceil(outer.length / 120) : 1;
      let ring = [];
      let bbW = Infinity, bbE = -Infinity, bbS = Infinity, bbN = -Infinity;
      for (let i = 0; i < outer.length; i += step) {
        const p = outer[i];
        if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
          ring.push([p[0], p[1]]);
          if (p[0] < bbW) bbW = p[0];
          if (p[0] > bbE) bbE = p[0];
          if (p[1] < bbS) bbS = p[1];
          if (p[1] > bbN) bbN = p[1];
        }
      }
      if (ring.length < 3) continue;
      // Viewport culling: skip polygons entirely outside the expanded view
      // bounds (before the expensive densify/terrain work). Rebuilds are
      // sig-guarded and re-triggered on moveend when the set changes.
      if (cullBounds && (bbE < cullBounds.west || bbW > cullBounds.east || bbN < cullBounds.south || bbS > cullBounds.north)) continue;
      count++;
      const first = ring[0], last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      // Drape the base onto terrain: densify long/high-bulge edges so the
      // bottom rim follows intermediate ridges instead of cutting through.
      ring = s3dDensifyVolumeRing(ring, floorM, floorRef, ptsBudget);
      ptsBudget -= ring.length;
      s3dBuildVolumeRingMeshes({
        parent: group,
        ring,
        floorM, floorRef, ceilM,
        ceilGapM: 10,
        color,
        wallAlpha: baseAlpha * (0.7 + 0.3 * baseAlpha),
        capAlpha: baseAlpha,
        outlineAlpha,
        orderOff: 0,
        userData: {
          wall: { airspaceProps: props, airspaceKind: 'wall' },
          cap: { airspaceProps: props, airspaceKind: 'cap' },
          top: { airspaceProps: props },
          base: { airspaceProps: props, airspaceKind: 'base' },
          baseLine: { airspaceProps: props },
        },
      });
      if (count >= maxFeatures) break;
    }
  }
  s3dVolumeBuildEnd();
}

// Signature guard: sync3DAirspace is called from many events (activation,
// resume, style swaps, moveend/zoomend for culling); rebuilding identical
// geometry each time wastes the densify/sample/tube work. The signature
// covers mode, prefs, terrain version (volumes), cull-bounds bucket
// (volumes) and the filtered feature set; the arrow-layer identity catches
// style-swap recreation.
let s3dAirspaceSyncSig = '';
let s3dAirspaceSyncLayer = null;
// Pre-signature checked BEFORE building the filtered GeoJSON (the fc build
// itself iterates every airspace feature, so the full-sig check below alone
// still paid that per moveend/zoomend). Covers everything the fc depends
// on besides geometry: mode, outline/fill prefs, the class+altitude
// visibility prefs, and the airspace data version (bumped in
// renderAirspaceLayer, the single choke point for data changes).
let s3dAirspaceDataVersion = 0;
// renderAirspaceLayer (airspace.js) is the single choke point for airspace
// data changes; it bumps this through app.js so the 3D pre-signature changes.
export function bumpS3dAirspaceDataVersion() { s3dAirspaceDataVersion++; }
let s3dAirspacePreSig = '';
// Volumes rebuild coalescing: terrain-version bumps during a DEM tile flood
// (and pan-bucket crossings) arrive in bursts; rebuilding the whole volume
// set synchronously per burst stalls the main thread for seconds on dense
// files. Defer to >=1200ms after the last build with one trailing rebuild.
let s3dAirspaceVolLastBuildMs = 0;
let s3dAirspaceVolRetryTimer = null;
let s3dAirspaceVolForce = false;
function s3dAirspaceFcSig(fc) {
  const parts = [];
  for (const f of fc?.features || []) {
    const p = f?.properties || {};
    let first = '';
    try {
      const c = f.geometry?.type === 'MultiPolygon' ? f.geometry.coordinates?.[0]?.[0]?.[0] : f.geometry?.coordinates?.[0]?.[0];
      if (Array.isArray(c)) first = c[0] + ',' + c[1];
    } catch (_) {}
    parts.push([p.__gid, p.__floorM, p.__ceilM, p.__color, p.floorRef, p.name, first].map(v => v ?? '').join(':'));
  }
  return parts.join(';');
}

function sync3DAirspace() {
  if (!ctx.map3dReady()) return;
  const active = ctx.map().hasLayer(ctx.airspaceLayer());
  if (!active) {
    s3dAirspaceSyncSig = '';
    s3dAirspaceSyncLayer = null;
    s3dAirspacePreSig = '';
    ctx.s3dSetData(ctx.S3D_AIRSPACE(), ctx.S3D_EMPTY_FC());
    s3dClearAirspaceGroup();
    return;
  }
  const mode = ctx.airspacePrefs().mode3d === 'flat' ? 'flat' : 'volumes';
  const layerNow = ctx.s3dArrowLayer() || null;
  {
    const visKey = JSON.stringify([ctx.airspacePrefs().groups, ctx.airspacePrefs().classes, ctx.airspacePrefs().minAltM, ctx.airspacePrefs().maxAltM]);
    const preSig = mode === 'flat'
      ? ['flat', ctx.airspacePrefs().fillOpacity, ctx.airspacePrefs().outlineOpacity, ctx.airspacePrefs().outlineWidth, s3dAirspaceDataVersion, visKey].join('|')
      : ['vol', ctx.airspacePrefs().fillOpacity, ctx.airspacePrefs().outlineOpacity, ctx.airspacePrefs().outlineWidth, s3dAirspaceDataVersion, visKey, ctx.s3dTerrainVersion(), s3dVolumeBoundsKey()].join('|');
    if (preSig === s3dAirspacePreSig && layerNow === s3dAirspaceSyncLayer) return;
    if (mode === 'volumes' && layerNow === s3dAirspaceSyncLayer && !s3dAirspaceVolForce) {
      const nowMs = Date.now();
      if (nowMs - s3dAirspaceVolLastBuildMs < 1200) {
        if (!s3dAirspaceVolRetryTimer) {
          s3dAirspaceVolRetryTimer = setTimeout(() => {
            s3dAirspaceVolRetryTimer = null;
            s3dAirspaceVolForce = true;
            sync3DAirspace();
          }, 1200 - (nowMs - s3dAirspaceVolLastBuildMs));
        }
        return;
      }
    }
    s3dAirspaceVolForce = false;
    if (mode === 'volumes') s3dAirspaceVolLastBuildMs = Date.now();
    s3dAirspacePreSig = preSig;
  }
  const fc = ctx.airspaceFilteredGeoJSON();
  const fcSig = s3dAirspaceFcSig(fc);
  const sig = mode === 'flat'
    ? ['flat', ctx.airspacePrefs().fillOpacity, ctx.airspacePrefs().outlineOpacity, ctx.airspacePrefs().outlineWidth, fcSig].join('|')
    : ['vol', ctx.airspacePrefs().fillOpacity, ctx.airspacePrefs().outlineOpacity, ctx.airspacePrefs().outlineWidth, ctx.s3dTerrainVersion(), s3dVolumeBoundsKey(), fcSig].join('|');
  if (sig === s3dAirspaceSyncSig && layerNow === s3dAirspaceSyncLayer) return;
  s3dAirspaceSyncSig = sig;
  s3dAirspaceSyncLayer = layerNow;
  if (mode === 'flat') {
    s3dClearAirspaceGroup();
    ctx.s3dSetData(ctx.S3D_AIRSPACE(), fc);
    try { if (ctx.map3d().getLayer('ogn-3d-airspace-fill')) ctx.map3d().setPaintProperty('ogn-3d-airspace-fill', 'fill-opacity', Math.max(0, ctx.airspacePrefs().fillOpacity)); } catch(_) {}
    try { if (ctx.map3d().getLayer('ogn-3d-airspace-fill')) ctx.map3d().setPaintProperty('ogn-3d-airspace-fill', 'fill-color', ['coalesce', ['get','__color'], ctx.THEME().yellow]); } catch(_) {}
    try { if (ctx.map3d().getLayer('ogn-3d-airspace-line')) ctx.map3d().setPaintProperty('ogn-3d-airspace-line', 'line-opacity', Math.max(0, ctx.airspacePrefs().outlineOpacity)); } catch(_) {}
    try { if (ctx.map3d().getLayer('ogn-3d-airspace-line')) ctx.map3d().setPaintProperty('ogn-3d-airspace-line', 'line-width', Math.max(0.5, ctx.airspacePrefs().outlineWidth)); } catch(_) {}
    try { if (ctx.map3d().getLayer('ogn-3d-airspace-line')) ctx.map3d().setPaintProperty('ogn-3d-airspace-line', 'line-color', ['coalesce', ['get','__color'], ctx.THEME().yellow]); } catch(_) {}
  } else {
    const canBuild = !!(ctx.s3dThree() && window.maplibregl?.MercatorCoordinate && ctx.s3dArrowLayer()?.airspaceGroup);
    if (!canBuild) {
      // Fallback to flat if three.js layer not ready.
      s3dAirspaceSyncSig = '';
      s3dAirspacePreSig = '';
      ctx.s3dSetData(ctx.S3D_AIRSPACE(), fc);
      try { if (ctx.map3d().getLayer('ogn-3d-airspace-fill')) ctx.map3d().setPaintProperty('ogn-3d-airspace-fill', 'fill-opacity', Math.max(0, ctx.airspacePrefs().fillOpacity)); } catch(_) {}
      try { if (ctx.map3d().getLayer('ogn-3d-airspace-fill')) ctx.map3d().setPaintProperty('ogn-3d-airspace-fill', 'fill-color', ['coalesce', ['get','__color'], ctx.THEME().yellow]); } catch(_) {}
      try { if (ctx.map3d().getLayer('ogn-3d-airspace-line')) ctx.map3d().setPaintProperty('ogn-3d-airspace-line', 'line-opacity', Math.max(0, ctx.airspacePrefs().outlineOpacity)); } catch(_) {}
      try { if (ctx.map3d().getLayer('ogn-3d-airspace-line')) ctx.map3d().setPaintProperty('ogn-3d-airspace-line', 'line-width', Math.max(0.5, ctx.airspacePrefs().outlineWidth)); } catch(_) {}
      try { if (ctx.map3d().getLayer('ogn-3d-airspace-line')) ctx.map3d().setPaintProperty('ogn-3d-airspace-line', 'line-color', ['coalesce', ['get','__color'], ctx.THEME().yellow]); } catch(_) {}
    } else {
      ctx.s3dSetData(ctx.S3D_AIRSPACE(), ctx.S3D_EMPTY_FC());
      s3dBuildAirspaceVolumes(fc);
    }
  }
}
export { s3dClearAirspaceGroup, s3dVolumeTerrainM, s3dAirspaceTerrainFloor, s3dVolumeRingMaxPts, s3dDensifyVolumeRing, s3dVolumeBuildBegin, s3dVolumeBuildEnd, s3dVolumeCullBounds, s3dVolumeBoundsKey, s3dLonLatInBounds, s3dVolumeBaseTubeGeom, s3dBuildVolumeRingMeshes, s3dBuildAirspaceVolumes, s3dAirspaceFcSig, sync3DAirspace };
