'use strict';
// Pure competition scoring core — shared by comp.js (browser) and the parity
// harness in tools/checks/ (node). NOTHING here may touch the DOM, localStorage,
// ctx, G, Leaflet or app state: this module must stay importable under plain
// node. See tools/checks/scoring-parity.test.mjs — these functions are the
// client half of the client/server scoring parity gate, and every rule change
// here has a matching change in ogn-proxy.php's $buildCompetitionResults().

// Some legacy fields store epoch seconds, others milliseconds — normalise
// before subtracting, or an avg over yesterday's task collapses to zero.
export function compEpochMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? n * 1000 : n;
}
// A task elapsed under 30 s means the start/stop timestamps are inconsistent
// (e.g. a re-started landed pilot whose landing predates the new start). Never
// divide a few km by one second and show a five-figure average speed.
export function compElapsedHours(startMs, endMs) {
  const s = compEpochMs(startMs), e = compEpochMs(endMs);
  return s > 0 && e - s >= 30000 ? (e - s) / 3600000 : null;
}
// Display/seed hygiene: null out impossible averages instead of propagating a
// poisoned snapshot value back into the standings on the next load.
export function compPlausibleKmh(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 400 ? n : null;
}

export function taskEarthRadiusKm(task) { return String(task?.earthModel || '').toUpperCase() === 'FAI_SPHERE' ? 6371.0088 : 6371; }
export function taskHaversineKm(a, b, task) {
  const R = taskEarthRadiusKm(task);
  const dLat = (b.lat - a.lat) * Math.PI / 180, dLon = (b.lon - a.lon) * Math.PI / 180;
  const la1 = a.lat * Math.PI / 180, la2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.asin(Math.sqrt(h));
}
export function taskPointDistanceM(a, tp, task) { return taskHaversineKm(a, tp, task) * 1000; }
export function taskBearingDeg(lat1, lon1, lat2, lon2) {
  const toRad = d => d * Math.PI / 180, toDeg = r => r * 180 / Math.PI;
  const y = Math.sin(toRad(lon2-lon1)) * Math.cos(toRad(lat2));
  const x = Math.cos(toRad(lat1))*Math.sin(toRad(lat2)) - Math.sin(toRad(lat1))*Math.cos(toRad(lat2))*Math.cos(toRad(lon2-lon1));
  return (toDeg(Math.atan2(y,x)) + 360) % 360;
}
export function taskPointOnCircle(B, brgDeg, rKm) {
  const b = brgDeg * Math.PI / 180;
  const lat = B.lat + (rKm / 111.32) * Math.cos(b);
  const lon = B.lon + (rKm / 111.32) * Math.sin(b) / Math.cos(lat * Math.PI / 180);
  return { lat, lon };
}
export function taskTouchPoint(X, B, C) {
  // point on B's rim minimizing |X-P| + |P-C| among the points visible from
  // BOTH X and C — then both legs touch the cylinder exactly once and never
  // cross inside it. The visible arcs (±90° around each neighbor's bearing)
  // overlap whenever the course turn is < 180°.
  const rKm = Math.max(1, Number(B.radiusM) || 0) / 1000;
  const aX = taskBearingDeg(B.lat, B.lon, X.lat, X.lon);
  const aC = taskBearingDeg(B.lat, B.lon, C.lat, C.lon);
  let d = ((aC - aX) + 360) % 360;
  if (d > 180) d -= 360; // signed shorter turn
  // true visible arc from each neighbor: half-width = acos(r / distance)
  // (tangent geometry) — a touch point inside it keeps that leg outside the
  // cylinder until exactly the touch point
  const dX = taskHaversineKm(X, B, null);
  const dC = taskHaversineKm(C, B, null);
  const halfX = Math.acos(Math.min(1, rKm / Math.max(rKm, dX))) * 180 / Math.PI;
  const halfC = Math.acos(Math.min(1, rKm / Math.max(rKm, dC))) * 180 / Math.PI;
  const ad = Math.abs(d);
  let lo, hi; // interval along aX + t*d
  if (ad > 0.01 && ad < 180) {
    lo = Math.max(0, 1 - halfC / ad);
    hi = Math.min(1, halfX / ad);
  } else {
    lo = 0.5; hi = lo; // doubled-back or degenerate: bisector
  }
  if (lo > hi) { const m = (lo + hi) / 2; lo = m; hi = m; } // no common visible arc
  const f = t => {
    const p = taskPointOnCircle(B, aX + d * t, rKm);
    return taskHaversineKm(X, p, null) + taskHaversineKm(p, C, null);
  };
  // dense sample (f can be flat/multi-valued on the arc), then refine
  let best = lo, bestV = Infinity;
  const N = 90;
  for (let k = 0; k <= N; k++) {
    const t = lo + (hi - lo) * (k / N);
    const v = f(t);
    if (v < bestV) { bestV = v; best = t; }
  }
  const step = (hi - lo) / N;
  let a = Math.max(lo, best - step), b = Math.min(hi, best + step);
  for (let k = 0; k < 40; k++) {
    const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
    if (f(m1) <= f(m2)) b = m2; else a = m1;
  }
  return taskPointOnCircle(B, aX + d * ((a + b) / 2), rKm);
}
export function taskNearestRimPoint(X, B) {
  const rKm = Math.max(1, Number(B.radiusM) || 0) / 1000;
  return taskPointOnCircle(B, taskBearingDeg(B.lat, B.lon, X.lat, X.lon), rKm);
}
// WGS84 geodesic helpers (ellipsoidal radii locally, Vincenty inverse at
// >=100 km), ported from the XCstats route optimizer — the same computation
// FSComp uses for its optimized route/total distances (XCstats' dss matches
// FSComp ss_distance to <1 m). Points are [lat, lon] pairs; distances in
// metres, bearings in degrees. Mirrored in ogn-proxy.php's builder.
// NOTE: route LEG LENGTHS must use geoDistKm, not spherical haversine —
// haversine (R=6371) inflated the Thailand task total by ~0.09 km.
// Earth model from the .xctsk: FAI_SPHERE tasks use the sphere metric
// (R=6371.0088 km, like FSComp's "FAI Sphere" setting); anything else
// (WGS-84 Ellipsoid / unspecified) uses the WGS84 geodesic above. The
// optional sphereR parameter (metres, 0 = ellipsoid) threads the choice
// through the helpers.
const GEO_A = 6378137, GEO_F = 1 / 298.257223563, GEO_B = GEO_A * (1 - GEO_F);
const GEO_E2 = 1 - (GEO_B * GEO_B) / (GEO_A * GEO_A);
const geoRad = (d) => d * Math.PI / 180, geoDeg = (r) => r * 180 / Math.PI;
export function geoSphereR(task) {
  return String(task?.earthModel || '').toUpperCase() === 'FAI_SPHERE' ? 6371008.8 : 0;
}
function geoRadii(latRad, sphereR = 0) {
  if (sphereR) return [sphereR, sphereR];
  const s = Math.sin(latRad), n = Math.sqrt(1 - GEO_E2 * s * s);
  return [GEO_A * (1 - GEO_E2) / (n * n * n), GEO_A / n];
}
function geoVincentyM([e, t], [n, s]) {
  const a = geoRad(s - t);
  const r = Math.atan((1 - GEO_F) * Math.tan(geoRad(e))), i = Math.atan((1 - GEO_F) * Math.tan(geoRad(n)));
  const c = Math.sin(r), l = Math.cos(r), d = Math.sin(i), u = Math.cos(i);
  let h = a, p, g, x, y, w;
  for (let iter = 0; iter < 200; iter++) {
    const I = Math.sin(h), q = Math.cos(h);
    p = Math.sqrt((u * I) ** 2 + (l * d - c * u * q) ** 2);
    if (p === 0) return 0;
    g = c * d + l * u * q; x = Math.atan2(p, g); y = l * u * I / p;
    const B = 1 - y * y;
    w = B === 0 ? 0 : g - 2 * c * d / B;
    const k = GEO_F / 16 * B * (4 + GEO_F * (4 - 3 * B));
    const f = h; h = a + (1 - k) * GEO_F * y * (x + k * p * (w + k * g * (-1 + 2 * w * w)));
    if (Math.abs(h - f) <= 1e-12) break;
  }
  const v = 1 - y * y;
  const A = v * (GEO_A * GEO_A - GEO_B * GEO_B) / (GEO_B * GEO_B);
  const S = 1 + A / 16384 * (4096 + A * (-768 + A * (320 - 175 * A)));
  const M = A / 1024 * (256 + A * (-128 + A * (74 - 47 * A)));
  const T = M * p * (w + M / 4 * (g * (-1 + 2 * w * w) - M / 6 * w * (-3 + 4 * p * p) * (-3 + 4 * w * w)));
  return GEO_B * S * (x - T);
}
function geoDistM([e, t], [n, s], sphereR = 0) {
  const a = geoRad((e + n) / 2), [M, N] = geoRadii(a, sphereR);
  const c = Math.hypot(M * geoRad(n - e), N * Math.cos(a) * geoRad(s - t));
  if (c < 1e5) return c;
  if (sphereR) {
    const dLat = geoRad(n - e), dLon = geoRad(s - t);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(geoRad(e)) * Math.cos(geoRad(n)) * Math.sin(dLon / 2) ** 2;
    return sphereR * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return geoVincentyM([e, t], [n, s]);
}
function geoBearingDeg([e, t], [n, s], sphereR = 0) {
  const a = geoRad((e + n) / 2), [M, N] = geoRadii(a, sphereR);
  const c = N * Math.cos(a) * geoRad(s - t), l = M * geoRad(n - e);
  return (geoDeg(Math.atan2(c, l)) + 360) % 360;
}
function geoDestM([e, t], rM, brgDeg, sphereR = 0) {
  const a = geoRad(brgDeg), east = rM * Math.sin(a), north = rM * Math.cos(a);
  const c = geoRad(e) + north / geoRadii(geoRad(e), sphereR)[0] / 2;
  const [M2, N2] = geoRadii(c, sphereR);
  return [e + geoDeg(north / M2), t + geoDeg(east / (N2 * Math.cos(c)))];
}
export function geoDistKm(a, b, task = null) { return geoDistM([a.lat, a.lon], [b.lat, b.lon], geoSphereR(task)) / 1000; }
function geoFrame([e, t], sphereR = 0) {
  const n = geoRad(e), [M, N] = geoRadii(n, sphereR);
  const r = geoRad(N * Math.cos(n)), i = geoRad(M);
  return {
    toXY: ([c, l]) => [(l - t) * r, (c - e) * i],
    fromXY: ([c, l]) => [e + l / i, t + c / r],
  };
}
function geoLineCircle(prevLL, nextLL, centreLL, rM, sphereR = 0) {
  const { toXY, fromXY } = geoFrame(centreLL, sphereR);
  const [x1, y1] = toXY(prevLL), [x2, y2] = toXY(nextLL);
  const dx = x2 - x1, dy = y2 - y1, f = dx * dx + dy * dy;
  if (!f) return null;
  const p = x1 * dx + y1 * dy;
  const g = p * p - f * (x1 * x1 + y1 * y1 - rM * rM);
  if (g < 0) return null;
  const sq = Math.sqrt(g);
  const w = (Math.hypot(x1, y1) < rM ? -p + sq : -p - sq) / f;
  if (w < 0 || w > 1) return null;
  return fromXY([x1 + dx * w, y1 + dy * w]);
}
// LINE gates: the segment is centred on the turnpoint, half-width =
// radiusM, running perpendicular to the inbound leg (prev centre ->
// centre). The optimal touch is where the prev->next straight crosses the
// segment (else the nearer endpoint; for a route endpoint, the closest
// point on the segment to the previous touch).
function geoSegEndpoints(cenLL, rM, inBrgDeg, sphereR) {
  const perp = inBrgDeg + 90;
  return [geoDestM(cenLL, rM, perp, sphereR), geoDestM(cenLL, rM, perp + 180, sphereR)];
}
function geoTouchOnSegment(prevLL, nextLL, cenLL, segA, segB, sphereR) {
  const { toXY, fromXY } = geoFrame(cenLL, sphereR);
  const [px, py] = toXY(prevLL), [ax, ay] = toXY(segA), [bx, by] = toXY(segB);
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (!nextLL) {
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return fromXY([ax + dx * t, ay + dy * t]);
  }
  const [qx, qy] = toXY(nextLL);
  const dx1 = qx - px, dy1 = qy - py;
  const den = dx1 * dy - dy1 * dx;
  if (Math.abs(den) > 1e-9) {
    const u = ((ax - px) * dy - (ay - py) * dx) / den;
    const t = ((ax - px) * dy1 - (ay - py) * dx1) / den;
    if (u >= -0.001 && u <= 1.001 && t >= -0.001 && t <= 1.001) {
      const tc = Math.max(0, Math.min(1, t));
      return fromXY([ax + dx * tc, ay + dy * tc]);
    }
  }
  const da = Math.hypot(px - ax, py - ay) + Math.hypot(qx - ax, qy - ay);
  const db = Math.hypot(px - bx, py - by) + Math.hypot(qx - bx, qy - by);
  return da <= db ? segA : segB;
}
const _routeCache = new WeakMap();
export function taskRoutePoints(task) {
  const tps = (task?.turnpoints || []).filter(tp => Number.isFinite(tp?.lat) && Number.isFinite(tp?.lon));
  if (tps.length < 2) return null;
  // The optimizer is deterministic per turnpoint set: cache per task object
  // (signature-guarded) instead of rerunning up to 200 passes on every call.
  const routeSig = tps.map(tp => [tp.lat, tp.lon, tp.radiusM || 0, tp.kind || '', tp.shape || ''].join(',')).join('|')
    + `|${task.essIndex}|${task.earthModel || ''}`;
  const cachedRoute = _routeCache.get(task);
  if (cachedRoute && cachedRoute.sig === routeSig) return cachedRoute.pts;
  // XCstats/FSComp-style optimizer (xd): initialize each touch on the rim
  // facing the first centre >1 m away, then iterate up to 200 passes — snap
  // each touch to the prev->next line's circle intersection when it exists,
  // else a shrinking +/-deg (initially 45 deg) local search; endpoints take
  // the nearest rim point toward their only neighbor. Variables run only up
  // to ESS (a free GOAL touch on the same centre drags the ESS touch
  // off-optimum); the takeoff is a fixed centre (radius 0), and any
  // turnpoints after ESS get nearest-rim touches appended. Mirrored in
  // ogn-proxy.php. Points align 1:1 with turnpoints.
  const essIdx = (Number.isInteger(task?.essIndex) && task.essIndex > 0 && task.essIndex < tps.length) ? task.essIndex : tps.length - 1;
  const sphereR = geoSphereR(task);
  const nodes = tps.slice(0, essIdx + 1).map((tp, i) => {
    const c = [tp.lat, tp.lon];
    const line = i > 0 && taskTpIsLine(tp);
    const rRaw = i === 0 ? 0 : Math.max(0, Number(tp.radiusM) || 0);
    let segA = null, segB = null;
    if (line) {
      if (rRaw > 0) {
        const prevC = [tps[i - 1].lat, tps[i - 1].lon];
        [segA, segB] = geoSegEndpoints(c, rRaw, geoBearingDeg(prevC, c, sphereR), sphereR);
      } else { segA = c; segB = c; }
    }
    return { c, r: line ? 0 : rRaw, line, segA, segB, at: c, deg: 45 };
  });
  for (let i = 1; i < nodes.length; i++) {
    const nd = nodes[i];
    if (!nd.r && !nd.line) continue;
    const cand = [nodes[i - 1]?.c, nodes[i + 1]?.c, ...nodes.map(l => l.c)].find(l => l && geoDistM(l, nd.c, sphereR) > 1);
    if (nd.line) {
      nd.at = geoTouchOnSegment(cand || nodes[i - 1].c, null, nd.c, nd.segA, nd.segB, sphereR);
    } else {
      nd.at = cand ? geoDestM(nd.c, nd.r, geoBearingDeg(nd.c, cand, sphereR), sphereR) : geoDestM(nd.c, nd.r, 0, sphereR);
    }
  }
  for (let pass = 0; pass < 200; pass++) {
    let changed = false;
    for (let i = 1; i < nodes.length; i++) {
      const nd = nodes[i];
      if (!nd.r && !nd.line) continue;
      const prev = nodes[i - 1].at;
      const next = i < nodes.length - 1 ? nodes[i + 1].at : null;
      const oldAt = nd.at;
      if (nd.line) {
        nd.at = geoTouchOnSegment(prev, next, nd.c, nd.segA, nd.segB, sphereR);
      } else if (!next) {
        nd.at = geoDistM(nd.c, prev, sphereR) < 1 ? nd.at : geoDestM(nd.c, nd.r, geoBearingDeg(nd.c, prev, sphereR), sphereR);
      } else {
        const f = geoLineCircle(prev, next, nd.c, nd.r, sphereR);
        if (f) {
          nd.at = geoDestM(nd.c, nd.r, geoBearingDeg(nd.c, f, sphereR), sphereR);
        } else {
          const p = geoBearingDeg(nd.c, nd.at, sphereR);
          let g = nd.at, x = geoDistM(prev, nd.at, sphereR) + geoDistM(nd.at, next, sphereR);
          for (const dy of [nd.deg, -nd.deg]) {
            const w = geoDestM(nd.c, nd.r, p + dy, sphereR);
            const k = geoDistM(prev, w, sphereR) + geoDistM(w, next, sphereR);
            if (k < x - 1e-6) { x = k; g = w; }
          }
          if (g === nd.at) nd.deg /= 2; else nd.at = g;
          if (Math.PI * nd.r * nd.deg / 180 > 10) changed = true;
        }
      }
      if (geoDistM(oldAt, nd.at, sphereR) > 0.5) changed = true;
    }
    if (!changed) break;
  }
  const pts = [{ lon: tps[0].lon, lat: tps[0].lat, altM: Number.isFinite(tps[0].altM) ? tps[0].altM : 0 }];
  for (let i = 1; i <= essIdx; i++) {
    pts.push({ lon: nodes[i].at[1], lat: nodes[i].at[0], altM: Number.isFinite(tps[i].altM) ? tps[i].altM : 0 });
  }
  for (let i = essIdx + 1; i < tps.length; i++) {
    const prevPt = pts[pts.length - 1];
    const cen = [tps[i].lat, tps[i].lon];
    const r = Math.max(0, Number(tps[i].radiusM) || 0);
    const prevLL = [prevPt.lat, prevPt.lon];
    let at;
    if (taskTpIsLine(tps[i]) && r > 0) {
      const [segA, segB] = geoSegEndpoints(cen, r, geoBearingDeg(prevLL, cen, sphereR), sphereR);
      at = geoTouchOnSegment(prevLL, null, cen, segA, segB, sphereR);
    } else {
      at = geoDistM(cen, prevLL, sphereR) < 1 ? prevLL : geoDestM(cen, r, geoBearingDeg(cen, prevLL, sphereR), sphereR);
    }
    pts.push({ lon: at[1], lat: at[0], altM: Number.isFinite(tps[i].altM) ? tps[i].altM : 0 });
  }
  const routeResult = pts.length >= 2 ? pts : null;
  _routeCache.set(task, { sig: routeSig, pts: routeResult });
  return routeResult;
}
// Rebuild leg distances along the FAI-style tangent route (same geometry as
// the drawn course) from the turnpoint/radius data itself. Used on import and
// once for tasks saved by older builds, so scoring no longer uses the
// underestimate from centre-distance minus both radii.
export function renormalizeTaskDistances(task) {
  // Stored tasks from older builds may carry the Volandoo "GO" goal spelling
  // with goalIndex fallen back to the ESS index: normalize the kind and
  // re-derive ESS/GOAL indices from kinds (mirrors computeTaskMeta + the
  // server builder's kind derivation).
  for (const tp of (task?.turnpoints || [])) if (String(tp?.kind || '').toUpperCase() === 'GO') tp.kind = 'GOAL';
  const goalKindIdx = (task?.turnpoints || []).findIndex(tp => tp.kind === 'GOAL');
  if (goalKindIdx >= 0) task.goalIndex = goalKindIdx;
  const essKindIdx = (task?.turnpoints || []).findIndex(tp => tp.kind === 'ESS' || tp.kind === 'FINISH');
  if (essKindIdx >= 0) task.essIndex = essKindIdx;
  // Persist per-TP tag directions: repeated same-waypoint TP checkpoints
  // form an enter→exit sequence (see taskTpDirection). Scoring also
  // derives them when absent, so older stored tasks heal here on load.
  {
    const all = task?.turnpoints || [];
    for (let i = 0; i < all.length; i++) {
      if (String(all[i]?.kind || '').toUpperCase() === 'TP') {
        all[i].direction = taskTpDirection(all[i], i > 0 ? all[i - 1] : null);
      }
    }
  }
  // Repair regatta windows stored by the pre-fix parser: when sss.timeClose
  // was absent it derived windowHoursAfter from the bare gate spread,
  // clobbering the deadline-derived/default value (e.g. Volandoo exports:
  // 0.5 h instead of 5 h, cutting live scoring at the last gate + 0.5 h).
  // Signature: multi-gate regatta, no stored timeClose, source 'file',
  // window exactly the gate spread, and a later task deadline.
  if (String(task?.startMode || '').toLowerCase() === 'regatta'
      && Array.isArray(task.timeGatesMs) && task.timeGatesMs.length > 1
      && !task.sss?.timeClose && task.windowHoursAfterSource === 'file') {
    const gates = task.timeGatesMs.map(Number).filter(Number.isFinite);
    const endMs = Number(task.endEpochMs);
    const t0 = taskSssEpochMs(task);
    if (gates.length > 1 && Number.isFinite(endMs) && Number.isFinite(t0) && endMs > t0) {
      const spreadH = (Math.max(...gates) - Math.min(...gates)) / 3600000;
      if (Math.abs(Number(task.windowHoursAfter) - spreadH) < 0.011) {
        task.windowHoursAfter = Math.round(((endMs - t0) / 3600000) * 100) / 100;
      }
    }
  }
  const tps = (task?.turnpoints || []).filter(t => Number.isFinite(t.lat) && Number.isFinite(t.lon));
  if (tps.length < 2) return task;
  // Optimized route: shortest path touching each rim in order (see
  // taskRoutePoints). Legs below are the route segments themselves.
  const route = taskRoutePoints(task);
  if (!route || route.length < 2) return task;
  const segKm = [];
  let total = 0;
  for (let i = 1; i < route.length; i++) { const d = geoDistKm(route[i-1], route[i], task); segKm.push(d); total += d; }
  if (!(total > 0)) return task;
  const sIdx = (Number.isInteger(task.sssIndex) && task.sssIndex >= 0) ? task.sssIndex : 0;
  // Speed section starts at the SSS touch point (route aligns 1:1 with
  // turnpoints): pre-start is the route distance before it.
  let preStart = 0;
  for (let i = 0; i < Math.min(sIdx, segKm.length); i++) preStart += segKm[i];
  const gIdx = (Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : (tps.length - 1);
  const eIdx = (Number.isInteger(task.essIndex) && task.essIndex > sIdx && task.essIndex < gIdx)
    ? task.essIndex : gIdx;
  // The speed section ends at the ESS edge. When ESS and goal share a centre
  // (XCTrack's common "same landing field, two radii" layout) the short
  // ESS→goal slice is not scored — subtract the radius difference as well.
  let essGoalSliceKm = 0;
  if (eIdx < gIdx) {
    const ess = tps[eIdx], goal = tps[gIdx];
    if (ess && goal && taskHaversineKm(ess, goal, task) < 0.1) {
      essGoalSliceKm = Math.max(0, (Number(ess.radiusM) || 0) - (Number(goal.radiusM) || 0)) / 1000;
      preStart += essGoalSliceKm;
    }
  }
  task.essGoalSliceKm = essGoalSliceKm;
  task.scoringKm = sIdx > 0 ? Math.max(0, total - preStart) : total;
  // Progress computations use distanceKm as the scored total; keep the full
  // route separately for display/publish metadata.
  task.distanceKm = task.scoringKm;
  task.totalTaskKm = total;
  task.distanceModel = 'optimized_tangent';
  // Legs are the optimized route segments (touch point to touch point),
  // rebuilt from the route so completed-leg totals match FSComp's legs.
  // (Previously legs were centreline edge-to-edge distances rescaled to the
  // route total, which distorted proportions on big/overlapping cylinders.
  // The server rebuilds the same route legs in its results builder.)
  if (route.length === tps.length) {
    // Published FSComp leg lengths, when present (task.fsLegsKm, same length
    // as segKm), override the computed route segment lengths so completed-
    // leg totals and the goal total match FSComp exactly. Route geometry
    // (start/end touch points) still comes from the optimizer above.
    const fsLegs = (Array.isArray(task.fsLegsKm) && task.fsLegsKm.length === segKm.length
      && task.fsLegsKm.every(v => Number.isFinite(Number(v)) && Number(v) >= 0))
      ? task.fsLegsKm.map(Number) : null;
    if (fsLegs) {
      const fsTotal = fsLegs.reduce((a, b) => a + b, 0);
      let fsPre = essGoalSliceKm;
      for (let i = 0; i < Math.min(sIdx, fsLegs.length); i++) fsPre += fsLegs[i];
      task.scoringKm = sIdx > 0 ? Math.max(0, fsTotal - fsPre) : fsTotal;
      task.distanceKm = task.scoringKm;
      task.totalTaskKm = fsTotal;
    }
    task.legs = segKm.map((d, i) => ({
      from: i, to: i + 1, distKm: fsLegs ? fsLegs[i] : d,
      centerKm: taskHaversineKm(tps[i], tps[i + 1], task),
      bearingDeg: taskBearingDeg(tps[i].lat, tps[i].lon, tps[i + 1].lat, tps[i + 1].lon),
      start: [route[i].lon, route[i].lat], end: [route[i + 1].lon, route[i + 1].lat],
    }));
    task.legScale = 1;
  }
  return task;
}
export function taskTpIsLine(tp) {
  const t = String(tp?.shape || tp?.type || tp?.kind || '').toUpperCase();
  return t.includes('LINE');
}
// Per-turnpoint tag direction (mirrored in ogn-proxy.php's builder):
// ENTER = credited inside the cylinder, EXIT = credited outside it.
// Repeated same-waypoint TP checkpoints (consecutive TP-kind entries at
// ~the same centre, e.g. XH2012 at 29/36/31 km radii on Porterville
// Task 3) form an enter→exit sequence in Airtribune/Flymaster live
// scoring: the first entry credits on entry, subsequent entries only on
// exit — entering the inner cylinder must not chain-credit the outer
// ones. An explicit tp.direction is honoured otherwise; EXIT only ever
// applies to TP-kind gates (SSS direction is separate via
// taskStartDirection; ESS/GOAL stay entry).
export function taskTpDirection(tp, prevTp) {
  const kind = String(tp?.kind || '').toUpperCase();
  if (kind === 'TP' && prevTp && String(prevTp?.kind || '').toUpperCase() === 'TP'
      && Number.isFinite(Number(tp?.lat)) && Number.isFinite(Number(tp?.lon))
      && Number.isFinite(Number(prevTp?.lat)) && Number.isFinite(Number(prevTp?.lon))
      && taskPointDistanceM(tp, prevTp, null) < 50) return 'EXIT';
  if (kind !== 'TP') return 'ENTER';
  return String(tp?.direction || '').toUpperCase() === 'EXIT' ? 'EXIT' : 'ENTER';
}
// TP tag tolerance (mirrored in ogn-proxy.php's results builder): a small
// fixed allowance covers GPS/sample noise; a long sample gap (>=20 s) earns
// up to 300 m from the step length — sparse fixes span hundreds of metres,
// and cylinder grazes turn at the edge where a heading gate would fail
// exactly the marginal cases (Porterville 512/974/451 missed by 48-122 m).
// NEVER applied to line gates.
export const TP_TAG_TOLERANCE_M = 75;
// Only genuinely duplicated fixes (<1 s apart) use the tiny noise tolerance;
// 1 Hz feeder tracks must use the base tolerance or 75 m never applies.
export const TP_DENSE_SAMPLE_MAX_S = 1;
export const TP_DENSE_TOLERANCE_M = 10;
export const TP_TAG_MAX_ALLOWANCE_M = 300;
export const TP_GAP_ALLOWANCE_MIN_S = 20;
export const TP_HEADING_MIN_DOT = 0.2;
export function tpUnitVector(from, to) {
  const d = taskPointDistanceM(from, to, null);
  if (!(d > 0)) return null;
  const mPerDegLon = 111320 * Math.cos((Number(from.lat) || 0) * Math.PI / 180);
  return [((Number(to.lon) - Number(from.lon)) * mPerDegLon) / d,
          ((Number(to.lat) - Number(from.lat)) * 111320) / d];
}
export function taskTpAllowanceM(cur, prevSample, tp, prevTp, nextTp, task) {
  let allow = TP_TAG_TOLERANCE_M;
  if (!prevSample || !Number.isFinite(prevSample.lat) || !Number.isFinite(prevSample.lon) ||
      !Number.isFinite(cur?.lat) || !Number.isFinite(cur?.lon)) return allow;
  const prevTs = Number(prevSample.receivedAtMs);
  const dt = (Number(cur.receivedAtMs) - prevTs) / 1000;
  // Dense samples mean a miss is a real miss, not a missing track point: only
  // a tiny GPS-noise tolerance applies, never the gap allowance.
  if (Number.isFinite(dt) && dt < TP_DENSE_SAMPLE_MAX_S) return TP_DENSE_TOLERANCE_M;
  // Sparse fixes: grant the gap allowance from the step length regardless
  // of heading — at a cylinder graze the pilot is turning, so the heading
  // dots fail exactly where the sampling uncertainty is largest.
  if (Number.isFinite(dt) && dt >= TP_GAP_ALLOWANCE_MIN_S) {
    const moved = taskPointDistanceM(prevSample, cur, task);
    return Math.min(TP_TAG_MAX_ALLOWANCE_M, Math.max(allow, moved / 2));
  }
  return allow;
}
export function taskTpReached(a, tp, prevTp, task, opts = {}) {
  const r = Math.max(1, Number(tp?.radiusM) || 400);
  const d = taskPointDistanceM(a, tp, task);
  if (!taskTpIsLine(tp) || !prevTp || !Number.isFinite(prevTp.lat) || !Number.isFinite(prevTp.lon)) {
    const rr = r + (Number(opts.allowance) || 0);
    return taskTpDirection(tp, prevTp) === 'EXIT' ? d > rr : d <= rr;
  }
  // Goal/line gate: within half-width (radius) of centerline perpendicular to inbound leg,
  // and not absurdly far along-track (use radius as along-track tolerance too).
  const brg = taskBearingDeg(prevTp.lat, prevTp.lon, tp.lat, tp.lon) * Math.PI / 180;
  const mPerDeg = taskEarthRadiusKm(task) * 1000 * Math.PI / 180;
  const dNorth = (a.lat - tp.lat) * mPerDeg;
  const dEast = (a.lon - tp.lon) * mPerDeg * Math.cos(tp.lat * Math.PI / 180);
  const along = dNorth * Math.cos(brg) + dEast * Math.sin(brg); // meters along inbound bearing
  const cross = -dNorth * Math.sin(brg) + dEast * Math.cos(brg); // meters cross-track
  return Math.abs(cross) <= r && Math.abs(along) <= Math.max(r, 1000);
}
export function taskTpRemainingM(a, tp, prevTp, task) {
  const r = Math.max(1, Number(tp?.radiusM) || 400);
  const d = taskPointDistanceM(a, tp, task);
  if (!taskTpIsLine(tp) || !prevTp || !Number.isFinite(prevTp.lat) || !Number.isFinite(prevTp.lon)) {
    // EXIT gate: still to fly is the distance out to the boundary (0 once outside).
    return taskTpDirection(tp, prevTp) === 'EXIT' ? Math.max(0, r - d) : Math.max(0, d - r);
  }
  const brg = taskBearingDeg(prevTp.lat, prevTp.lon, tp.lat, tp.lon) * Math.PI / 180;
  const mPerDeg = taskEarthRadiusKm(task) * 1000 * Math.PI / 180;
  const dNorth = (a.lat - tp.lat) * mPerDeg;
  const dEast = (a.lon - tp.lon) * mPerDeg * Math.cos(tp.lat * Math.PI / 180);
  const along = dNorth * Math.cos(brg) + dEast * Math.sin(brg);
  const cross = -dNorth * Math.sin(brg) + dEast * Math.cos(brg);
  const crossRemain = Math.max(0, Math.abs(cross) - r);
  const alongRemain = Math.abs(along) > r ? Math.max(0, Math.abs(along) - r) : 0;
  return Math.sqrt(crossRemain*crossRemain + alongRemain*alongRemain);
}
// Closest approach of the previous→current segment to a turnpoint centre.
// Point-only checks miss crossings that happen between sparse fixes.
export function taskSegmentDistanceM(a, b, tp, task) {
  if (!b || !Number.isFinite(b.lat) || !Number.isFinite(b.lon)) return taskPointDistanceM(a, tp, task);
  const k = 111320 * Math.cos((Number(tp.lat) || 0) * Math.PI / 180);
  const ax = (Number(a.lon) - Number(tp.lon)) * k, ay = (Number(a.lat) - Number(tp.lat)) * 111320;
  const bx = (Number(b.lon) - Number(tp.lon)) * k, by = (Number(b.lat) - Number(tp.lat)) * 111320;
  const dx = bx - ax, dy = by - ay, len2 = dx*dx + dy*dy;
  if (!len2) return Math.hypot(ax, ay);
  const t = Math.max(0, Math.min(1, -(ax*dx + ay*dy) / len2));
  return Math.hypot(ax + t*dx, ay + t*dy);
}
// Goal-area promotion graze window (mirrored in ogn-proxy.php's builder and
// the parity driver): sequential tagging stalls on rim grazes — segment
// closest approaches a few metres beyond radius+allowance on feed points
// (Porterville Task 4: XN5007 missed by 2-26 m beyond allowance, 13 pilots
// who flew ESS+goal airborne ended landed at 0 km). Such a pilot promotes
// to goal when ESS then goal were demonstrably entered airborne AND every
// sequentially-untagged TP was only a graze within this window beyond the
// credited boundary — a genuine miss (segment never this close) keeps the
// pilot landed. Evaluated by callers at goal entry / landing freeze.
export const TP_GRAZE_TOLERANCE_M = 150;
// Signed metres beyond the credited boundary for segment prevSample->a
// against tp (<=0 means the segment tags at normal allowance).
export function taskTpSegmentOutsideM(a, tp, prevTp, task, prevSample) {
  const r = Math.max(1, Number(tp?.radiusM) || 400);
  if (taskTpIsLine(tp) && prevTp && Number.isFinite(prevTp.lat) && Number.isFinite(prevTp.lon)) {
    return taskTpRemainingM(a, tp, prevTp, task);
  }
  const allow = taskTpAllowanceM(a, prevSample, tp, prevTp, null, task);
  if (taskTpDirection(tp, prevTp) === 'EXIT') {
    return (r + allow) - taskPointDistanceM(a, tp, task);
  }
  return taskSegmentDistanceM(prevSample || a, a, tp, task) - (r + allow);
}
// Single-TP segment tag test (same rules as computeTaskProgress's loop):
// used for independent ESS/goal entries under goal-area promotion.
export function taskTpLateReached(task, idx, a, prevSample) {
  const tps = task?.turnpoints || [];
  const tp = tps[idx];
  if (!tp) return false;
  const prevTp = tps[idx - 1] || null;
  const nextTp = tps[idx + 1] || null;
  const r = Math.max(1, Number(tp?.radiusM) || 400);
  const allow = taskTpAllowanceM(a, prevSample, tp, prevTp, nextTp, task);
  if (taskTpIsLine(tp)) return taskTpReached(a, tp, prevTp, task, { allowance: allow });
  if (taskTpDirection(tp, prevTp) === 'EXIT') return taskPointDistanceM(a, tp, task) > r + allow;
  return taskSegmentDistanceM(prevSample || a, a, tp, task) <= r + allow;
}
// grazeMinByIdx: idx -> min taskTpSegmentOutsideM observed up to now.
export function taskGrazePromotionOk(task, reachedIdx, grazeMinByIdx) {
  const tps = task?.turnpoints || [];
  const startIdx = Math.max(0, Number.isInteger(task?.sssIndex) ? task.sssIndex : 0);
  const goalIdx = Number.isInteger(task?.goalIndex) && task.goalIndex >= 0 ? task.goalIndex : (tps.length - 1);
  for (let i = startIdx + 1; i <= goalIdx; i++) {
    if (i <= reachedIdx) continue;
    const g = grazeMinByIdx ? Number(grazeMinByIdx[i]) : NaN;
    if (!Number.isFinite(g) || g > TP_GRAZE_TOLERANCE_M) return false;
  }
  return true;
}
export function taskTotalDistanceKm(task) { return Number(task?.distanceKm) || (task?.legs || []).reduce((s,l)=>s+(Number(l.distKm)||0),0); }
// ESS→goal distance credited to goal-makers only, on top of the SSS→ESS speed
// section: when ESS and goal share a centre it is the radius difference.
// Their scored time still stops at ESS (see finishedAtMs), so avgKmh keeps
// using the plain madeKm; only the bestMadeKm high-water includes the slice.
export function taskEssGoalSliceKm(task) {
  const tps = task?.turnpoints || [];
  const sIdx = Math.max(0, (Number.isInteger(task.sssIndex) && task.sssIndex >= 0) ? task.sssIndex : 0);
  const gIdx = (Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : (tps.length - 1);
  const eIdx = (Number.isInteger(task.essIndex) && task.essIndex > sIdx && task.essIndex < gIdx)
    ? task.essIndex : gIdx;
  if (eIdx >= gIdx) return 0;
  const ess = tps[eIdx], goal = tps[gIdx];
  if (!ess || !goal) return 0;
  if (!(taskHaversineKm(ess, goal, task) < 0.1)) return 0;
  return Math.max(0, (Number(ess.radiusM) || 0) - (Number(goal.radiusM) || 0)) / 1000;
}
// Fraction (0..1) of a leg's edge-to-edge segment (leg.start -> leg.end,
// [lon,lat] rim points) reached by projecting point a onto it. Used for
// FSComp-style sequential progress: credit only counts along the current leg.
export function taskLegFractionAlong(a, leg, task) {
  if (!a || !leg || !Array.isArray(leg.start) || !Array.isArray(leg.end)) return 0;
  const s = { lat: Number(leg.start[1]), lon: Number(leg.start[0]) };
  const e = { lat: Number(leg.end[1]), lon: Number(leg.end[0]) };
  if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon) || !Number.isFinite(e.lat) || !Number.isFinite(e.lon)) return 0;
  const u = tpUnitVector(s, e);
  if (!u) return 0;
  const lenM = taskPointDistanceM(s, e, task);
  if (!(lenM > 0)) return 0;
  const mPerDegLon = 111320 * Math.cos((s.lat * Math.PI) / 180);
  const px = (Number(a.lon) - s.lon) * mPerDegLon;
  const py = (Number(a.lat) - s.lat) * 111320;
  return Math.max(0, Math.min(1, (px * u[0] + py * u[1]) / lenM));
}
export function computeTaskProgress(task, a, prev, prevSampleOverride = null) {
  const tps = task?.turnpoints || [];
  const legs = task?.legs || [];
  if (tps.length < 2 || !a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  const startIdx = Math.max(0, (Number.isInteger(task.sssIndex) && task.sssIndex >= 0) ? task.sssIndex : 0);
  const essIdx = (Number.isInteger(task.essIndex) && task.essIndex >= 0) ? task.essIndex : ((Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : (tps.length - 1));
  const goalIdx = (Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : essIdx;
  let reached = Math.max(startIdx, Number(prev?.tpIndexReached) || startIdx);
  const prevSample = prevSampleOverride || (Number.isFinite(prev?.lastLat) && Number.isFinite(prev?.lastLon)
    ? { lat: prev.lastLat, lon: prev.lastLon, receivedAtMs: Number(prev.lastSampleMs) }
    : null);

  // advance reached TP sequentially
  for (let i = Math.max(startIdx + 1, reached + 1); i <= goalIdx; i++) {
    const tp = tps[i]; if (!tp) break;
    const prevTp = tps[i-1];
    const allow = taskTpAllowanceM(a, prevSample, tp, prevTp, tps[i+1], task);
    const segM = taskSegmentDistanceM(prevSample || a, a, tp, task);
    const tagged = taskTpIsLine(tp)
      ? taskTpReached(a, tp, prevTp, task, { allowance: allow })
      : taskTpDirection(tp, prevTp) === 'EXIT'
        // EXIT gate (repeated same-waypoint sequence): credit on being
        // outside the cylinder — segment closest approach is the wrong
        // measure here (a segment leaving the cylinder still passes near
        // the centre), so use the current point distance.
        ? taskPointDistanceM(a, tp, task) > Math.max(1, Number(tp.radiusM) || 400) + allow
        : segM <= Math.max(1, Number(tp.radiusM) || 400) + allow;
    if (tagged) reached = i;
    else break; // sequential; stop at first not reached
  }
  // also allow current TP if already inside next
  for (let i = reached + 1; i <= goalIdx; i++) {
    const tp = tps[i]; if (!tp) continue;
    const prevTp = tps[i-1];
    const allow = taskTpAllowanceM(a, prevSample, tp, prevTp, tps[i+1], task);
    const segM = taskSegmentDistanceM(prevSample || a, a, tp, task);
    const tagged = taskTpIsLine(tp)
      ? taskTpReached(a, tp, prevTp, task, { allowance: allow })
      : taskTpDirection(tp, prevTp) === 'EXIT'
        // EXIT gate (repeated same-waypoint sequence): credit on being
        // outside the cylinder — segment closest approach is the wrong
        // measure here (a segment leaving the cylinder still passes near
        // the centre), so use the current point distance.
        ? taskPointDistanceM(a, tp, task) > Math.max(1, Number(tp.radiusM) || 400) + allow
        : segM <= Math.max(1, Number(tp.radiusM) || 400) + allow;
    if (tagged) reached = i; else break;
  }

  const totalKm = Number(task.scoringKm) > 0 ? Number(task.scoringKm) : taskTotalDistanceKm(task);
  const nextIdx = Math.min(goalIdx, Math.max(reached, startIdx) + 1);
  let madeKm = 0;
  let remainingKm = 0;
  if (reached >= goalIdx) {
    // FAI CIVL: goal reached = full task distance credited
    madeKm = totalKm;
    remainingKm = 0;
  } else {
    // FSComp-style sequential progress along the optimized legs: completed
    // legs to the last rounded TP plus the clamped projection onto the
    // current leg. (Replaces the former distance-to-goal convention, which
    // credited straight-line closeness to later TPs — e.g. Ferreiro/Emms
    // scoring ~20 km on Dec 11 vs FSComp's ~13 km.) Cylinder interiors
    // never count, so a pilot inside the start cylinder has madeKm ~ 0.
    let seqKm = 0;
    let partialKm = 0;
    for (const leg of legs) {
      const from = Number(leg.from), to = Number(leg.to);
      if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
      if (from >= startIdx && to <= reached) seqKm += Number(leg.distKm) || 0;
      else if (from === reached && to === reached + 1) partialKm = taskLegFractionAlong(a, leg, task) * (Number(leg.distKm) || 0);
    }
    madeKm = Math.max(0, Math.min(totalKm, seqKm + partialKm));
    remainingKm = Math.max(0, totalKm - madeKm);
  }
  const finished = reached >= goalIdx;
  const essReached = reached >= essIdx;
  const goalMadeKm = finished ? totalKm + taskEssGoalSliceKm(task) : madeKm;
  return { tpIndexReached: reached, nextIdx, goalIdx, essIdx, startIdx, madeKm, remainingKm, totalKm, finished, essReached, goalMadeKm };
}
export function taskSssTurnpoint(task) {
  const tps = task?.turnpoints || [];
  if (!tps.length) return null;
  const idx = Number.isInteger(task.sssIndex) && task.sssIndex >= 0 ? task.sssIndex : tps.findIndex(tp => /^(SSS|START)$/.test(String(tp.kind||'').toUpperCase()));
  return idx >= 0 ? { tp: tps[idx], index: idx } : null;
}
export function taskStartDirection(task) {
  const d = String(task?.sss?.direction || '').toUpperCase();
  if (d === 'ENTER' || d === 'EXIT') return d;
  return 'EXIT'; // XCTrack common default
}
const _zoneFmtCache = new Map();
function _zoneFormatter(tz) {
  const key = String(tz || '');
  if (_zoneFmtCache.has(key)) return _zoneFmtCache.get(key);
  let fmt = null;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: key, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  } catch (_) { fmt = null; }
  _zoneFmtCache.set(key, fmt);
  return fmt;
}
// Offset (ms) of a zone at an instant: local wall clock minus UTC.
function _zoneOffsetMs(epochMs, tz) {
  const fmt = _zoneFormatter(tz);
  if (!fmt) return null;
  const parts = fmt.formatToParts(new Date(epochMs));
  const get = k => Number(parts.find(p => p.type === k)?.value);
  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Number.isFinite(asUTC) ? asUTC - epochMs : null;
}
// Wall-clock time in an IANA zone -> epoch ms. Two offset passes settle DST;
// an invalid zone returns NaN so the caller can fall back to browser local.
function _zoneWallToEpochMs(y, mo, d, h, mi, s, tz) {
  const target = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = _zoneOffsetMs(target, tz);
  if (first == null) return NaN;
  let epoch = target - first;
  const second = _zoneOffsetMs(epoch, tz);
  if (second != null && second !== first) epoch = target - second;
  return epoch;
}
export function taskLocalToEpochMs(dateStr, timeStr, tz) {
  // Date/time are wall-clock values in `tz` (the task location zone); with no
  // zone they keep the historical browser-local interpretation.
  const ds = String(dateStr||'').trim();
  const ts = String(timeStr||'').trim();
  if (!ds || !ts) return NaN;
  const m = ds.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = ts.match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m || !tm) return Date.parse(`${ds}T${ts}:00`);
  const y=+m[1], mo=+m[2], d=+m[3], h=+tm[1], mi=+tm[2], s=+(tm[3]||0);
  const zone = String(tz || '').trim();
  if (zone) {
    const zoned = _zoneWallToEpochMs(y, mo, d, h, mi, s, zone);
    if (Number.isFinite(zoned)) return zoned;
  }
  return new Date(y, mo-1, d, h, mi, s).getTime();
}
export function taskSssEpochMs(task) {
  if (Number.isFinite(Number(task?.sssEpochMs))) return Number(task.sssEpochMs);
  if (!task?.date || !task?.sssTime) return NaN;
  return taskLocalToEpochMs(task.date, task.sssTime, task.tz || null);
}
export function taskStartWindowMs(task) {
  const t = taskSssEpochMs(task);
  if (!Number.isFinite(t)) return null;
  const mode = String(task?.startMode || 'regatta').toLowerCase();
  // Elapsed-time starts are per pilot: there is no common-clock window to gate.
  if (mode === 'elapsed') return null;
  const beforeMin = Number.isFinite(Number(task?.windowBeforeMin)) ? Math.max(0, Number(task.windowBeforeMin)) : 90;
  const afterHr = Number.isFinite(Number(task?.windowHoursAfter)) ? Math.max(0.5, Number(task.windowHoursAfter)) : 6;
  const start = (mode === 'fixed') ? t : (t - beforeMin*60*1000);
  return { start, end: t + afterHr*60*60*1000, sss: t, mode };
}
// Outcome counts over published results rows. Mirrors the `summary` the
// server builder (ogn-proxy.php $buildCompetitionResults) stamps onto its
// payload — keep the two in lockstep (scoring-parity.test.mjs asserts it).
// Buckets are the row `status` values; `total` counts every row handed in.
export function compResultsSummary(rows) {
  const summary = { goal: 0, landed: 0, started: 0, armed: 0, total: 0 };
  for (const r of rows || []) {
    summary.total++;
    switch (String(r?.status || '')) {
      case 'goal': summary.goal++; break;
      case 'landed': summary.landed++; break;
      case 'started': summary.started++; break;
      case 'armed': summary.armed++; break;
    }
  }
  return summary;
}
