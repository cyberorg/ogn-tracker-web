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
export function taskRoutePoints(task) {
  const tps = (task?.turnpoints || []).filter(tp => Number.isFinite(tp?.lat) && Number.isFinite(tp?.lon));
  if (tps.length < 2) return null;
  const pts = [{ lon: tps[0].lon, lat: tps[0].lat, altM: Number.isFinite(tps[0].altM) ? tps[0].altM : 0 }];
  let prev = pts[0];
  for (let i = 1; i < tps.length; i++) {
    const B = tps[i];
    const rKm = Math.max(1, Number(B.radiusM) || 0) / 1000;
    const last = i === tps.length - 1;
    const C = last ? null : tps[i + 1];
    // overlapping cylinders (prev or next inside this one) have no outside
    // touch point — skip the leg (scored distance is 0 there anyway)
    if (taskHaversineKm(prev, B, task) < rKm) continue;
    if (C && taskHaversineKm(C, B, task) < rKm) continue;
    const P = last ? taskNearestRimPoint(prev, B) : taskTouchPoint(prev, B, C);
    pts.push({ lon: P.lon, lat: P.lat, altM: Number.isFinite(B.altM) ? B.altM : 0 });
    prev = P;
  }
  return pts.length >= 2 ? pts : null;
}
// Rebuild leg distances along the FAI-style tangent route (same geometry as
// the drawn course) from the turnpoint/radius data itself. Used on import and
// once for tasks saved by older builds, so scoring no longer uses the
// underestimate from centre-distance minus both radii.
export function renormalizeTaskDistances(task) {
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
  // The drawn course already solves the tangent/touch-point problem for
  // overlapping cylinders. Sum it directly; legs keep their edge-to-edge
  // values for partial progress (the server scales them to this total).
  const route = taskRoutePoints(task);
  if (!route || route.length < 2) return task;
  let total = 0;
  for (let i = 1; i < route.length; i++) total += taskHaversineKm(route[i-1], route[i], task);
  if (!(total > 0)) return task;
  // The speed section starts at the SSS edge, not at the first route point.
  // taskRoutePoints() skips an SSS cylinder that overlaps takeoff (distance to
  // its centre < radius), so route[1] is then the NEXT turnpoint and the whole
  // first scoring leg would be wrongly subtracted as pre-start. Compute the
  // edge distance directly in that case.
  const sIdx = (Number.isInteger(task.sssIndex) && task.sssIndex >= 0) ? task.sssIndex : 0;
  let preStart = taskHaversineKm(route[0], route[1], task);
  const sss = tps[sIdx];
  if (sss && sIdx > 0) {
    const rKm = Math.max(1, Number(sss.radiusM) || 0) / 1000;
    if (taskHaversineKm(tps[0], sss, task) < rKm) {
      preStart = taskHaversineKm(tps[0], taskNearestRimPoint(tps[0], sss), task);
    }
  }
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
  // Scale stored leg distances to the corrected speed-section total so the
  // client and server compute identical partial progress. (Rebuilding legs
  // from prefix routes distorts dense/overlapping fixture tasks.)
  if (Array.isArray(task.legs)) {
    let edgeTotal = 0;
    for (const l of task.legs) {
      if (Number(l.from) >= sIdx && Number(l.to) <= gIdx) edgeTotal += Number(l.distKm) || 0;
    }
    const legScale = edgeTotal > 0 ? task.scoringKm / edgeTotal : 1;
    for (const l of task.legs) l.distKm = (Number(l.distKm) || 0) * legScale;
    task.legScale = legScale;
  }
  return task;
}
export function taskTpIsLine(tp) {
  const t = String(tp?.shape || tp?.type || tp?.kind || '').toUpperCase();
  return t.includes('LINE');
}
// TP tag tolerance (mirrored in ogn-proxy.php's results builder): a small
// fixed allowance covers GPS/sample noise; a suspiciously long sample gap can
// earn up to 200 m extra, but only when the track is heading away from the
// previous TP and toward the next one. NEVER applied to line gates.
export const TP_TAG_TOLERANCE_M = 75;
// Only genuinely duplicated fixes (<1 s apart) use the tiny noise tolerance;
// 1 Hz feeder tracks must use the base tolerance or 75 m never applies.
export const TP_DENSE_SAMPLE_MAX_S = 1;
export const TP_DENSE_TOLERANCE_M = 10;
export const TP_TAG_MAX_ALLOWANCE_M = 200;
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
  const mv = tpUnitVector(prevSample, cur);
  if (!mv) return allow;
  let headingOk = true;
  if (prevTp) {
    const u = tpUnitVector(tp, prevTp);
    headingOk = headingOk && !!u && -(mv[0]*u[0] + mv[1]*u[1]) > TP_HEADING_MIN_DOT;
  }
  if (nextTp) {
    const u = tpUnitVector(tp, nextTp);
    headingOk = headingOk && !!u && (mv[0]*u[0] + mv[1]*u[1]) > TP_HEADING_MIN_DOT;
  }
  if (!headingOk) return allow; // noise tolerance only, no gap inference
  if (Number.isFinite(dt) && dt >= TP_GAP_ALLOWANCE_MIN_S) {
    const moved = taskPointDistanceM(prevSample, cur, task);
    allow = Math.min(TP_TAG_MAX_ALLOWANCE_M, Math.max(allow, moved / 2));
  }
  return allow;
}
export function taskTpReached(a, tp, prevTp, task, opts = {}) {
  const r = Math.max(1, Number(tp?.radiusM) || 400);
  const d = taskPointDistanceM(a, tp, task);
  if (!taskTpIsLine(tp) || !prevTp || !Number.isFinite(prevTp.lat) || !Number.isFinite(prevTp.lon)) return d <= r + (Number(opts.allowance) || 0);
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
  if (!taskTpIsLine(tp) || !prevTp || !Number.isFinite(prevTp.lat) || !Number.isFinite(prevTp.lon)) return Math.max(0, d - r);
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
    // Distance-to-goal convention: straight line to the next TP edge (line
    // gates use the perpendicular/along residual), plus edge-to-edge legs from
    // there to goal. Cylinder interiors never count, so a pilot inside the
    // start cylinder has madeKm ~ 0 regardless of cylinder size.
    const next = tps[nextIdx];
    if (next && Number.isFinite(next.lat) && Number.isFinite(next.lon)) {
      const rNext = Math.max(0, Number(next.radiusM) || 0);
      const dNextM = taskTpIsLine(next)
        ? taskTpRemainingM(a, next, tps[nextIdx - 1], task)
        : Math.max(0, taskPointDistanceM(a, next, task) - rNext);
      let rem = Math.max(0, dNextM) / 1000;
      for (const leg of legs) {
        if (Number(leg.from) >= nextIdx && Number(leg.to) <= goalIdx) rem += Number(leg.distKm) || 0;
      }
      remainingKm = Math.max(0, rem);
      madeKm = Math.max(0, Math.min(totalKm, totalKm - remainingKm));
    } else {
      remainingKm = totalKm;
      madeKm = 0;
    }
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
