// Track enrichment (STL precompute pattern): per-point smoothed course
// (multi-segment circular mean), altitude EMA (Kalman-equivalent), ±10 s
// climb and cumulative distance, computed once at load from raw replay
// points. Pure (geo helpers only) so it is node-importable and unit-tested;
// camera consumers may use these fields, HUD/scoring keep raw values.
import { bearingDeg, distMeters } from './geo.js';

export const ENRICH_ALT_TAU_S = 2.5;
export const ENRICH_CLIMB_WINDOW_MS = 10000;
export const ENRICH_GAP_MS = 300000;

const finite = Number.isFinite;

// --- Track spike filter ----------------------------------------------------
// A point that alternates between two positions (GPS spike, or one address
// shared by two devices) has implausible speed on BOTH legs AND is far off the
// straight line between its neighbours. Requiring all three keeps real fast
// legs (a jet cruises fast but straight), sharp real turns and thermal
// circles. Points without usable timestamps are never dropped.
const SPIKE_MAX_KMH = 100;
const SPIKE_MIN_LEG_M = 40;
const SPIKE_MIN_TURN_DEG = 150;

function trackTsSec(p) {
  const t = Number(p?.[3] ?? p?.tsMs);
  if (!finite(t) || t <= 0) return null;
  return t > 1e11 ? t / 1000 : t;
}

function trackLeg(a, b) {
  const d = distMeters(a[0] ?? a.lat, a[1] ?? a.lon, b[0] ?? b.lat, b[1] ?? b.lon);
  const ta = trackTsSec(a), tb = trackTsSec(b);
  const dt = ta != null && tb != null ? Math.abs(tb - ta) : null;
  const kmh = dt == null ? null : dt > 0 ? (d / dt) * 3.6 : Infinity;
  return { d, kmh };
}

function trackTurnDeg(a, b, c) {
  const toXY = (p, q) => [
    ((q[1] ?? q.lon) - (p[1] ?? p.lon)) * Math.cos(((p[0] ?? p.lat) + (q[0] ?? q.lat)) / 2 * Math.PI / 180),
    (q[0] ?? q.lat) - (p[0] ?? p.lat),
  ];
  const [x1, y1] = toXY(a, b);
  const [x2, y2] = toXY(b, c);
  const l1 = Math.hypot(x1, y1), l2 = Math.hypot(x2, y2);
  if (!(l1 > 0 && l2 > 0)) return 0;
  const cos = Math.max(-1, Math.min(1, (x1 * x2 + y1 * y2) / (l1 * l2)));
  return Math.acos(cos) * 180 / Math.PI;
}

export function isTrackSpike(a, b, c, opts = {}) {
  if (!a || !b || !c) return false;
  const maxKmh = opts.maxKmh ?? SPIKE_MAX_KMH;
  const minLegM = opts.minLegM ?? SPIKE_MIN_LEG_M;
  const minTurnDeg = opts.minTurnDeg ?? SPIKE_MIN_TURN_DEG;
  const ab = trackLeg(a, b), bc = trackLeg(b, c);
  if (!(ab.d >= minLegM && bc.d >= minLegM)) return false;
  if (!(ab.kmh != null && ab.kmh > maxKmh && bc.kmh != null && bc.kmh > maxKmh)) return false;
  // A true reversal, not a fast straight leg or a real corner: even a fast
  // aircraft changes course by only a few degrees between fixes.
  return trackTurnDeg(a, b, c) >= minTurnDeg;
}

// Batch form for a whole track (server load). Returns the input untouched when
// nothing was dropped.
export function filterTrackSpikes(points, opts = {}) {
  if (!Array.isArray(points) || points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    if (isTrackSpike(out[out.length - 1], points[i], points[i + 1], opts)) continue;
    out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out.length === points.length ? points : out;
}

// Online form for the live append path: the new point closes exactly one trio,
// so drop the middle one when it turned out to be a spike.
export function trimTrackSpikeTail(points, opts = {}) {
  const n = points?.length || 0;
  if (n < 3) return false;
  if (!isTrackSpike(points[n - 3], points[n - 2], points[n - 1], opts)) return false;
  points.splice(n - 2, 1);
  return true;
}

// Splits a track wherever one leg is physically impossible for its speed cap
// (an interleaved foreign position, not a turn): the connecting stroke is
// never drawn, but no point is discarded - each fragment is kept separately,
// and 1-point fragments collapse like splitTrackSegments output. The default
// cap is the true-teleport level (no production aircraft exceeds it); a
// tighter cap fragments ordinary tracks into dashes, so reversals are cut by
// ANGLE instead (see spikeAt below), not by a lower speed cap.
export function splitTrackOnImpossibleLegs(points, maxKmh = 900) {
  if (!Array.isArray(points) || points.length < 2) return [];
  // A high-speed reversal is impossible for ANY aircraft - a jet needs a far
  // larger circle than a glider, not a looser speed limit - so a leg touching
  // a reversal vertex is cut even under the cap.
  const spikeAt = (k) => k > 0 && k + 1 < points.length && isTrackSpike(points[k - 1], points[k], points[k + 1]);
  const out = [];
  let cur = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const leg = trackLeg(points[i - 1], points[i]);
    if ((leg.kmh != null && leg.kmh > maxKmh) || spikeAt(i - 1) || spikeAt(i)) {
      if (cur.length >= 2) out.push(cur);
      cur = [points[i]];
    } else {
      cur.push(points[i]);
    }
  }
  if (cur.length >= 2) out.push(cur);
  return out;
}

// Replaces reversal vertices (a fix that alternates away and back - GPS
// glitch, or one address shared by two devices) with the time-interpolated
// position on the chord between their neighbours instead of cutting the line:
// the track stays ONE continuous polyline and no impossible stroke is drawn.
// Speed-impossible legs (a true teleport) still split - see
// splitTrackOnImpossibleLegs. Accepts object or array-form points, never
// mutates the input, and returns the input array when nothing was repaired.
export function repairTrackReversals(points, opts = {}) {
  if (!Array.isArray(points) || points.length < 3) return points;
  let out = null;
  for (let i = 1; i + 1 < points.length; i++) {
    const a = out ? out[i - 1] : points[i - 1];
    const b = points[i];
    const c = points[i + 1];
    if (!isTrackSpike(a, b, c, opts)) continue;
    if (!out) out = points.slice();
    const ta = trackTsSec(a), tb = trackTsSec(b), tc = trackTsSec(c);
    const f = ta != null && tb != null && tc != null && tc > ta
      ? Math.max(0, Math.min(1, (tb - ta) / (tc - ta)))
      : 0.5;
    const alat = a[0] ?? a.lat, alon = a[1] ?? a.lon;
    const clat = c[0] ?? c.lat, clon = c[1] ?? c.lon;
    // Longitude interpolates the short way (antimeridian), wrapped back.
    const lon = ((alon + (((clon - alon + 540) % 360) - 180) * f + 540) % 360) - 180;
    const lat = alat + (clat - alat) * f;
    if (Array.isArray(b)) {
      out[i] = b.slice();
      out[i][0] = lat;
      out[i][1] = lon;
    } else {
      out[i] = { ...b, lat, lon };
    }
  }
  return out || points;
}

// Circular mean of 2 bearings (deg), or null when empty.
function circMean2(a, b) {
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  const ra = a * Math.PI / 180, rb = b * Math.PI / 180;
  return ((Math.atan2(Math.sin(ra) + Math.sin(rb), Math.cos(ra) + Math.cos(rb)) * 180 / Math.PI) + 360) % 360;
}

// Normalise one raw point: object form {lat, lon, alt, tsMs} passes through;
// array form [lat, lon, alt, tsSec] (IGC + server replay tracks) converts.
export function normalizeTrackPoint(p) {
  if (Array.isArray(p)) {
    return { lat: p[0], lon: p[1], alt: p[2], tsMs: finite(p[3]) ? p[3] * 1000 : NaN };
  }
  return p || {};
}

// Enrich raw points (object or array form, assumed time-sorted). Returns a
// new array of object-form points; inputs are never mutated.
// opts.groundAltM: parallel array of terrain elevations (entries may be
// null) -> groundAltM/aglM per point.
export function enrichTrackPoints(points, opts = {}) {
  const rawPoints = Array.isArray(points) ? points : [];
  const np = rawPoints.map(normalizeTrackPoint);
  const n = np.length;
  const ground = Array.isArray(opts.groundAltM) ? opts.groundAltM : null;
  const out = new Array(n);
  // Segment pass: validity classes — 'ok', 'gap' (dt > GAP breaks course/climb
  // at both edges), 'dup' (dt<=0 or <1 m: bearing meaningless, course holds).
  const segKind = new Array(Math.max(0, n - 1));
  const segBearing = new Array(Math.max(0, n - 1));
  const segDist = new Array(Math.max(0, n - 1));
  for (let i = 0; i < n; i++) {
    const p = np[i];
    out[i] = { ...p, courseDeg: null, altSmM: null, climbMps: null, cumDistM: 0, groundAltM: null, aglM: null };
    const g = ground ? ground[i] : null;
    if (finite(g)) {
      out[i].groundAltM = g;
      if (finite(p.alt)) out[i].aglM = p.alt - g;
    }
  }
  let cum = 0;
  for (let i = 0; i + 1 < n; i++) {
    const a = np[i], b = np[i + 1];
    const dt = (b.tsMs ?? NaN) - (a.tsMs ?? NaN);
    const d = (finite(a.lat) && finite(a.lon) && finite(b.lat) && finite(b.lon))
      ? distMeters(a.lat, a.lon, b.lat, b.lon) : NaN;
    if (finite(d)) cum += d;
    segDist[i] = finite(d) ? d : 0;
    out[i + 1].cumDistM = cum;
    if (!(dt > 0)) segKind[i] = 'dup';
    else if (dt > ENRICH_GAP_MS) segKind[i] = 'gap';
    else if (!finite(d) || d < 1) segKind[i] = 'dup';
    else {
      segKind[i] = 'ok';
      segBearing[i] = bearingDeg(a.lat, a.lon, b.lat, b.lon);
    }
  }
  // Course: circular mean of adjacent ok segments; gap-adjacent -> null;
  // duplicate-isolated -> hold last finite course.
  let lastCourse = null;
  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? segKind[i - 1] : null;
    const next = i < n - 1 ? segKind[i] : null;
    if (prev === 'gap' || next === 'gap') { out[i].courseDeg = null; continue; }
    const m = circMean2(prev === 'ok' ? segBearing[i - 1] : null, next === 'ok' ? segBearing[i] : null);
    out[i].courseDeg = m != null ? m : lastCourse;
    if (m != null) lastCourse = m;
  }
  // Altitude EMA (tau seconds of content time; gap resets via alpha -> 1).
  let altSm = null, prevTs = null;
  for (let i = 0; i < n; i++) {
    const p = np[i];
    if (!finite(p.alt)) continue;
    if (altSm == null || !finite(p.tsMs) || !finite(prevTs)) altSm = p.alt;
    else {
      const dt = Math.max(0, Math.min(60, (p.tsMs - prevTs) / 1000));
      altSm += (p.alt - altSm) * (1 - Math.exp(-dt / ENRICH_ALT_TAU_S));
    }
    if (finite(p.tsMs)) prevTs = p.tsMs;
    out[i].altSmM = altSm;
  }
  // Climb over ±10 s on smoothed altitude; null across gaps / short spans.
  for (let i = 0; i < n; i++) {
    const t = out[i].tsMs;
    if (!finite(t) || !finite(out[i].altSmM)) continue;
    let lo = i, hi = i;
    while (lo > 0 && t - out[lo - 1].tsMs <= ENRICH_CLIMB_WINDOW_MS && finite(out[lo - 1].tsMs)) lo--;
    while (hi < n - 1 && out[hi + 1].tsMs - t <= ENRICH_CLIMB_WINDOW_MS && finite(out[hi + 1].tsMs)) hi++;
    let crossesGap = false;
    for (let k = lo; k < hi; k++) if (segKind[k] === 'gap') { crossesGap = true; break; }
    const spanS = (out[hi].tsMs - out[lo].tsMs) / 1000;
    if (crossesGap || !(spanS >= 2) || !finite(out[lo].altSmM) || !finite(out[hi].altSmM)) continue;
    out[i].climbMps = (out[hi].altSmM - out[lo].altSmM) / spanS;
  }
  return out;
}

// --- Replay line strip plan (STL static-geometry reveal) -------------------
// The focused replay track as one static vertex strip: stride-decimated to a
// cap (never Douglas-Peucker — thermal shape survives), with cumulative
// distance per vertex for the shader reveal. Built once per track; playback
// reveals by draw-range + distance uniform, never by rebuilding geometry.
export const REPLAY_LINE_MAX_POINTS = 5000;
export function replayLineStripPlan(points, maxPoints = REPLAY_LINE_MAX_POINTS) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const valid = points.filter(p => finite(p?.lat) && finite(p?.lon) && finite(p?.tsMs));
  if (valid.length < 2) return null;
  const stride = Math.max(1, Math.ceil((valid.length - 1) / Math.max(1, maxPoints - 1)));
  const indices = [];
  for (let i = 0; i < valid.length; i += stride) indices.push(i);
  if (indices[indices.length - 1] !== valid.length - 1) indices.push(valid.length - 1);
  const pts = indices.map(i => valid[i]);
  const cumDistM = new Float32Array(pts.length);
  // Float64 for timestamps: at epoch ms (~1.7e12) Float32 ulp is 131072 ms,
  // which smears the reveal by over a minute of track (review C-finding fix).
  const tsMs = new Float64Array(pts.length);
  let cum = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) cum += distMeters(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
    cumDistM[i] = finite(pts[i].cumDistM) ? pts[i].cumDistM : cum;
    tsMs[i] = pts[i].tsMs;
  }
  return { pts, indices, cumDistM, tsMs, count: pts.length };
}
// Number of strip vertices at or before tsMs (draw-range count).
export function replayLineVertexCountAt(plan, tsMs) {
  if (!plan || !finite(tsMs) || !plan.count) return 0;
  const t = plan.tsMs;
  if (tsMs < t[0]) return 1;
  let lo = 0, hi = plan.count - 1;
  while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (t[mid] <= tsMs) lo = mid; else hi = mid; }
  return (t[lo + 1] !== undefined && t[lo + 1] <= tsMs ? lo + 1 : lo) + 1;
}
// Interpolated cumulative distance at tsMs (shader reveal uniform), or null.
export function replayLineDistAt(plan, tsMs) {
  if (!plan || !finite(tsMs) || !plan.count) return null;
  const n = replayLineVertexCountAt(plan, tsMs);
  if (n <= 1) return plan.cumDistM[0];
  if (n >= plan.count) return plan.cumDistM[plan.count - 1];
  const i = n - 1, t0 = plan.tsMs[i], t1 = plan.tsMs[i + 1];
  const alpha = t1 > t0 ? Math.max(0, Math.min(1, (tsMs - t0) / (t1 - t0))) : 0;
  return plan.cumDistM[i] + (plan.cumDistM[i + 1] - plan.cumDistM[i]) * alpha;
}

// O(1) strip signature from a points array's endpoints (cache key checked
// BEFORE building a plan, so per-tick updates never rebuild the plan).
export function replayStripSignature(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const f = points[0], l = points[points.length - 1];
  if (!finite(f?.lat) || !finite(f?.lon) || !finite(l?.lat) || !finite(l?.lon)) return null;
  return `${points.length}:${f.tsMs}:${l.tsMs}:${f.lat.toFixed(5)},${f.lon.toFixed(5)}:${l.lat.toFixed(5)},${l.lon.toFixed(5)}`;
}

// Chaikin cannot remove a hairpin: for A-B-A the two cut points P=(3A+B)/4 and
// Q=(B+3A)/4 still lie on opposite sides of B, so the smoothed ribbon keeps an
// exact 180° reversal (only shrinking it until dedupe re-merges it). A vertex
// that leaves and comes straight back within jitter range is GPS noise, so it
// is dropped before smoothing. Both legs AND the closing chord must be short:
// a real U-turn (a 180° reversal over hundreds of metres) keeps its apex.
export const HAIRPIN_MAX_LEG_M = 150;
export const HAIRPIN_MIN_TURN_DEG = 165;
export function dropHairpinApexes(points, opts = {}) {
  if (!Array.isArray(points) || points.length < 3) return points;
  const maxLeg = opts.maxLegM ?? HAIRPIN_MAX_LEG_M;
  const minTurn = opts.minTurnDeg ?? HAIRPIN_MIN_TURN_DEG;
  const out = [points[0]];
  let dropped = false;
  for (let i = 1; i + 1 < points.length; i++) {
    const a = out[out.length - 1], b = points[i], c = points[i + 1];
    if (trackTurnDeg(a, b, c) >= minTurn) {
      const ab = distMeters(a[0] ?? a.lat, a[1] ?? a.lon, b[0] ?? b.lat, b[1] ?? b.lon);
      const bc = distMeters(b[0] ?? b.lat, b[1] ?? b.lon, c[0] ?? c.lat, c[1] ?? c.lon);
      const ac = distMeters(a[0] ?? a.lat, a[1] ?? a.lon, c[0] ?? c.lat, c[1] ?? c.lon);
      if (ab <= maxLeg && bc <= maxLeg && ac <= maxLeg) { dropped = true; continue; }
    }
    out.push(b);
  }
  out.push(points[points.length - 1]);
  return dropped ? out : points;
}

// Chaikin corner-cutting smoothing for line rendering: sparse fixes joined
// straight read as jagged zigzags, and the tube curve's fixed 80 m trim is
// invisible on 300-600 m legs. Three Chaikin passes (25% cuts) turn them into
// arcs; the result is a pure function of the points (zoom/DEM-independent, so
// the rendered shape can never morph on pan/zoom). All numeric fields are
// lerped (alt from altSmM, tsMs, cumDistM, groundAltM when both ends finite).
export function smoothStripPoints(points, maxPoints = 20000) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const lerp = (a, b, t) => a + (b - a) * t;
  const norm = p => ({
    lat: p.lat, lon: p.lon,
    alt: finite(p.altSmM) ? p.altSmM : p.alt,
    tsMs: p.tsMs, cumDistM: p.cumDistM,
    groundAltM: finite(p.groundAltM) ? p.groundAltM : null,
  });
  let pts = points.filter(p => finite(p?.lat) && finite(p?.lon)).map(norm);
  if (pts.length < 2) return pts;
  const blend = (a, b, t) => {
    // Longitude lerps the short way (antimeridian), wrapped back to [-180, 180).
    const dLon = ((b.lon - a.lon + 540) % 360) - 180;
    return {
      lat: lerp(a.lat, b.lat, t), lon: ((a.lon + dLon * t + 540) % 360) - 180,
      alt: (finite(a.alt) && finite(b.alt)) ? lerp(a.alt, b.alt, t) : (finite(a.alt) ? a.alt : b.alt),
      tsMs: lerp(a.tsMs, b.tsMs, t), cumDistM: lerp(a.cumDistM, b.cumDistM, t),
      groundAltM: (finite(a.groundAltM) && finite(b.groundAltM)) ? lerp(a.groundAltM, b.groundAltM, t) : null,
    };
  };
  // Fewer passes on constrained devices: each pass doubles the vertex count.
  const passes = (typeof navigator !== 'undefined' && (navigator.deviceMemory || 8) <= 4) ? 2 : 4;
  for (let iter = 0; iter < passes; iter++) {
    if (pts.length * 2 > maxPoints) break;
    const out = [pts[0]];
    for (let i = 0; i + 1 < pts.length; i++) {
      out.push(blend(pts[i], pts[i + 1], 0.25), blend(pts[i], pts[i + 1], 0.75));
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

// Smoothed course at content time tsMs over enriched points: unwrapped linear
// interpolation between bracketing point courses; null in gaps / out of range.
export function enrichedCourseAt(points, tsMs) {
  if (!Array.isArray(points) || !points.length || !finite(tsMs)) return null;
  const n = points.length;
  if (tsMs < points[0].tsMs || tsMs > points[n - 1].tsMs) return null;
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tsMs <= tsMs) lo = mid; else hi = mid;
  }
  const a = points[lo], b = points[hi];
  if (a === b) return finite(a.courseDeg) ? a.courseDeg : null;
  if (b.tsMs - a.tsMs > ENRICH_GAP_MS) return null;
  if (a.courseDeg == null || b.courseDeg == null) return a.courseDeg ?? b.courseDeg ?? null;
  const alpha = Math.max(0, Math.min(1, (tsMs - a.tsMs) / Math.max(1, b.tsMs - a.tsMs)));
  const d = ((b.courseDeg - a.courseDeg + 540) % 360) - 180;
  return ((a.courseDeg + d * alpha) % 360 + 360) % 360;
}
