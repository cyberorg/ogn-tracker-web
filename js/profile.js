// Pure topographic-profile helpers. No DOM, map, or app state — node-importable
// for unit tests. The app samples DEM heights elsewhere and passes them in.

import { bearingDeg, distMeters } from './geo.js';

// Great-circle interpolation between two [lat, lon] endpoints. Returns an
// array of { lat, lon, km } sample points (km is cumulative along the line).
export function profileTransect(a, b, count = 64) {
  const n = Math.max(2, Math.min(256, Math.floor(count) || 64));
  if (!Array.isArray(a) || !Array.isArray(b) ||
      !Number.isFinite(a[0]) || !Number.isFinite(a[1]) ||
      !Number.isFinite(b[0]) || !Number.isFinite(b[1])) return [];
  const R = 6371.0088;
  const rad = Math.PI / 180;
  const p1 = a[0] * rad, l1 = a[1] * rad, p2 = b[0] * rad, l2 = b[1] * rad;
  const dp = p2 - p1, dl = l2 - l1;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const omega = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  const totalKm = R * omega;
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    let lat, lon;
    if (i === 0) { lat = a[0]; lon = a[1]; }
    else if (i === n - 1) { lat = b[0]; lon = b[1]; }
    else if (omega < 1e-12) {
      lat = a[0]; lon = a[1];
    } else {
      const A = Math.sin((1 - f) * omega) / Math.sin(omega);
      const B = Math.sin(f * omega) / Math.sin(omega);
      const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
      const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
      const z = A * Math.sin(p1) + B * Math.sin(p2);
      lat = Math.atan2(z, Math.hypot(x, y)) / rad;
      lon = Math.atan2(y, x) / rad;
    }
    out.push({ lat, lon, km: totalKm * f });
  }
  return out;
}

// Endpoints of a screen-relative transect: a straight line through the centre,
// perpendicular to the viewing bearing, widthKm long. bearingDeg is the
// direction the camera faces (0 = looking north → west→east, as in 2D;
// 90 = looking east → north→south with north on the left). Returns
// [[lat, lon], [lat, lon]] as [screenLeft, screenRight], or [] on bad input.
export function profileScreenEndpoints(centerLat, centerLon, widthKm, bearingDeg) {
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLon) ||
      !Number.isFinite(widthKm) || !(widthKm > 0) || !Number.isFinite(bearingDeg)) return [];
  const R = 6371.0088;
  const rad = Math.PI / 180;
  const phi1 = centerLat * rad, lambda1 = centerLon * rad;
  const dest = (brgDeg, distKm) => {
    const delta = distKm / R;
    const theta = brgDeg * rad;
    const sinPhi2 = Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta);
    const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
    const lambda2 = lambda1 + Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
      Math.cos(delta) - Math.sin(phi1) * sinPhi2
    );
    return [phi2 / rad, ((lambda2 / rad + 540) % 360) - 180];
  };
  const half = widthKm / 2;
  return [dest(bearingDeg - 90, half), dest(bearingDeg + 90, half)];
}

// Project a point onto the transect. Returns { f (0..1 along), lateralKm }.
// Uses a local equirectangular approximation, accurate for viewport-sized lines.
export function profileProject(lat, lon, transect) {
  if (!Array.isArray(transect) || transect.length < 2 ||
      !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const a = transect[0], b = transect[transect.length - 1];
  const rad = Math.PI / 180;
  const lat0 = (a.lat + b.lat) / 2;
  const kx = 111.320 * Math.max(0.01, Math.cos(lat0 * rad));
  const ky = 110.574;
  const ax = a.lon * kx, ay = a.lat * ky;
  const bx = b.lon * kx, by = b.lat * ky;
  const px = lon * kx, py = lat * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 0)) return { f: 0, lateralKm: 0 };
  let f = ((px - ax) * dx + (py - ay) * dy) / len2;
  f = Math.max(0, Math.min(1, f));
  const qx = ax + f * dx, qy = ay + f * dy;
  return { f, lateralKm: Math.hypot(px - qx, py - qy) };
}

// Extents from terrain heights (array of numbers|null) and aircraft altitudes.
// Returns { min, max, span } in metres. The vertical range is floored at
// PROFILE_MIN_SPAN_M: the chart maps min..max onto the full panel height, so a
// nearly flat transect (a 20 m undulation over 20 km) would otherwise be
// stretched into an alpine silhouette (100x+ vertical exaggeration). The axis
// labels stay truthful absolute elevations.
export const PROFILE_MIN_SPAN_M = 500;
export function profileExtents(terrain, altitudes, pad = 0.08) {
  const vals = [];
  if (Array.isArray(terrain)) for (const v of terrain) if (Number.isFinite(v)) vals.push(v);
  if (Array.isArray(altitudes)) for (const v of altitudes) if (Number.isFinite(v)) vals.push(v);
  if (!vals.length) return { min: 0, max: 1000, span: 1000 };
  let min = Math.min(...vals), max = Math.max(...vals);
  const p = (max - min) * pad;
  min -= p;
  max += p;
  if (max - min < PROFILE_MIN_SPAN_M) {
    const mid = (min + max) / 2;
    min = mid - PROFILE_MIN_SPAN_M / 2;
    max = mid + PROFILE_MIN_SPAN_M / 2;
  }
  return { min, max, span: max - min };
}

// Altitude <-> profile-pixel conversions for the draggable datum line.
// `top`/`bottom` are the plot paddings in px, `height` the full plot height.
export function profileYAtAlt(alt, extents, top, bottom, height) {
  if (!extents || !Number.isFinite(alt) || !Number.isFinite(extents.min) || !(extents.span > 0)) return null;
  return top + (1 - (alt - extents.min) / extents.span) * (height - top - bottom);
}
export function profileAltAtY(y, extents, top, bottom, height) {
  if (!extents || !Number.isFinite(y) || !Number.isFinite(extents.min) || !(extents.span > 0)) return null;
  return extents.min + (1 - (y - top) / (height - top - bottom)) * extents.span;
}
// Terrain altitude at a signed distance (km) from the transect centre,
// linearly interpolated between samples. Null outside the transect or when
// a bracketing sample has no DEM height.
export function profileTerrainAt(transect, terrain, kmFromCentre) {
  if (!Array.isArray(transect) || !Array.isArray(terrain) || transect.length < 2 || !Number.isFinite(kmFromCentre)) return null;
  const totalKm = transect[transect.length - 1].km;
  if (!(totalKm > 0)) return null;
  const target = totalKm / 2 + kmFromCentre;
  if (target < transect[0].km || target > totalKm) return null;
  for (let i = 0; i < transect.length - 1; i++) {
    const k0 = transect[i].km, k1 = transect[i + 1].km;
    if (target < k0 || target > k1) continue;
    const a = terrain[i], b = terrain[i + 1];
    if (target === k0 && Number.isFinite(a)) return a;
    if (target === k1 && Number.isFinite(b)) return b;
    if (!Number.isFinite(a) || !Number.isFinite(b) || k1 === k0) return null;
    return a + (b - a) * ((target - k0) / (k1 - k0));
  }
  return null;
}
// Signed km-from-centre state: null/bad input falls back to 0 (centre),
// otherwise clamped to the transect half-width.
export function profileClampDatumKm(km, totalKm) {
  if (!Number.isFinite(totalKm) || !(totalKm > 0)) return 0;
  if (!Number.isFinite(km)) return 0;
  return Math.min(totalKm / 2, Math.max(-totalKm / 2, km));
}
// Placement for the combined datum readout pill: try the spots around the
// vertical datum line (above/below, left/right, then mid-segment) and take
// the first whose rect clears every obstacle circle ({x,y,r}); when all are
// blocked, fall back to the top-left corner (just under the axis max label).
export function profileDatumReadoutPos(pillW, pillH, datumX, altY, midY, W, H, top, obstacles) {
  const clampX = (x) => Math.max(2, Math.min(W - 2 - pillW, x));
  const clampY = (y) => Math.max(1, Math.min(H - pillH - 1, y));
  const candidates = [
    [datumX - pillW - 8, altY - pillH - 5],
    [datumX + 8, altY - pillH - 5],
    [datumX - pillW - 8, altY + 5],
    [datumX + 8, altY + 5],
    [datumX + 8, midY - pillH / 2],
    [datumX - pillW - 8, midY - pillH / 2],
  ].map(([x, y]) => ({ x: clampX(x), y: clampY(y) }));
  const blocked = (c) => (obstacles || []).some((o) => {
    const nx = Math.max(c.x, Math.min(o.x, c.x + pillW));
    const ny = Math.max(c.y, Math.min(o.y, c.y + pillH));
    const dx = o.x - nx, dy = o.y - ny;
    return dx * dx + dy * dy < o.r * o.r;
  });
  for (const c of candidates) if (!blocked(c)) return c;
  return { x: clampX(4), y: clampY(top + 13) };
}
// --- Track profile (altitude over time for a selected track) ---
// Pure helpers over the shared track point shape [lat, lon, alt|null, tsSec].
// A gap over TRACK_PROFILE_GAP_MS breaks the drawn line (IGC segment joins and
// long receiver silences are not flight), and no climb is ever computed
// across one.

export const TRACK_PROFILE_GAP_MS = 300000;

export function trackProfileSeries(points, shiftMs = 0) {
  if (!Array.isArray(points)) return [];
  const shift = Number.isFinite(shiftMs) ? shiftMs : 0;
  const out = [];
  let sorted = true;
  for (const p of points) {
    if (!Array.isArray(p) || !Number.isFinite(p[2]) || !Number.isFinite(p[3])) continue;
    const q = {
      t: p[3] * 1000 + shift, alt: p[2],
      lat: Number.isFinite(p[0]) ? p[0] : null,
      lon: Number.isFinite(p[1]) ? p[1] : null
    };
    if (out.length && q.t < out[out.length - 1].t) sorted = false;
    out.push(q);
  }
  // Track stores are already time-ordered; sorting is the exception, not the
  // rule (a live append busts the cache on every packet).
  if (!sorted) out.sort((a, b) => a.t - b.t);
  const deduped = [];
  for (const q of out) {
    if (deduped.length && deduped[deduped.length - 1].t === q.t) deduped[deduped.length - 1] = q;
    else deduped.push(q);
  }
  return deduped;
}

// Interpolated altitude at tMs in a normalised series, or null outside the
// range or inside a >TRACK_PROFILE_GAP_MS gap.
export function trackProfileAltAt(series, tMs) {
  if (!Array.isArray(series) || !series.length || !Number.isFinite(tMs)) return null;
  const first = series[0], last = series[series.length - 1];
  if (tMs < first.t || tMs > last.t) return null;
  let lo = 0, hi = series.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t <= tMs) lo = mid; else hi = mid;
  }
  const a = series[lo], b = series[hi];
  if (tMs === a.t) return a.alt;
  if (tMs === b.t) return b.alt;
  if (!(b.t > a.t) || b.t - a.t > TRACK_PROFILE_GAP_MS) return null;
  return a.alt + (b.alt - a.alt) * ((tMs - a.t) / (b.t - a.t));
}

// Smoothed climb (m/s) from altitudes 10 s either side of t (clamped to the
// series ends); null when that window crosses a gap or has no span.
export function trackProfileClimbAt(series, tMs) {
  if (!series.length) return null;
  const ta = Math.max(tMs - 10000, series[0].t);
  const tb = Math.min(tMs + 10000, series[series.length - 1].t);
  if (!(tb > ta)) return null;
  const a = trackProfileAltAt(series, ta), b = trackProfileAltAt(series, tb);
  if (a == null || b == null) return null;
  return (b - a) / ((tb - ta) / 1000);
}

// Decimate a series into drawable runs of {t, alt, climb}: runs break at gaps
// over TRACK_PROFILE_GAP_MS; long runs keep the min/max altitude point of
// each time bucket (thermal tops and valley floors survive) plus endpoints.
export function trackProfileDecimate(series, maxPoints = 800) {
  if (!Array.isArray(series) || !series.length) return [];
  const cap = Math.max(4, Math.floor(maxPoints) || 800);
  const rawRuns = [[series[0]]];
  for (let i = 1; i < series.length; i++) {
    if (series[i].t - series[i - 1].t > TRACK_PROFILE_GAP_MS) rawRuns.push([]);
    rawRuns[rawRuns.length - 1].push(series[i]);
  }
  return rawRuns.map(run => {
    let picked = run;
    if (run.length > cap) {
      const buckets = Math.max(2, Math.floor(cap / 2));
      const t0 = run[0].t, span = Math.max(1, run[run.length - 1].t - t0);
      const byBucket = new Map();
      for (const q of run) {
        const b = Math.min(buckets - 1, Math.floor(((q.t - t0) / span) * buckets));
        if (!byBucket.has(b)) byBucket.set(b, []);
        byBucket.get(b).push(q);
      }
      picked = [];
      for (const pts of byBucket.values()) {
        let mn = pts[0], mx = pts[0];
        for (const q of pts) { if (q.alt < mn.alt) mn = q; if (q.alt > mx.alt) mx = q; }
        if (mn === mx) picked.push(mn);
        else if (mn.t < mx.t) picked.push(mn, mx);
        else picked.push(mx, mn);
      }
      if (picked[0] !== run[0]) picked.unshift(run[0]);
      if (picked[picked.length - 1] !== run[run.length - 1]) picked.push(run[run.length - 1]);
    }
    return picked.map(q => ({ t: q.t, alt: q.alt, climb: trackProfileClimbAt(series, q.t) }));
  });
}

// Climb colour ramp over the app's vario hexes (tracks.js varioColor stops),
// interpolated smoothly like SkyNav's liftCol: blue sink -> green level ->
// yellow/orange/red climb. Null climb -> null (caller falls back).
const TRACK_PROFILE_COLOR_STOPS = [
  [-4, [59, 130, 246]], [-2, [56, 189, 248]], [-0.5, [34, 197, 94]],
  [0.2, [234, 179, 8]], [1, [249, 115, 22]], [2.5, [239, 68, 68]], [4, [239, 68, 68]]
];
export function trackProfileColor(climb) {
  if (!Number.isFinite(climb)) return null;
  const stops = TRACK_PROFILE_COLOR_STOPS;
  if (climb <= stops[0][0]) return `rgb(${stops[0][1].join(',')})`;
  for (let i = 1; i < stops.length; i++) {
    if (climb <= stops[i][0]) {
      const [v0, c0] = stops[i - 1], [v1, c1] = stops[i];
      const f = v1 > v0 ? (climb - v0) / (v1 - v0) : 0;
      return `rgb(${c0.map((c, j) => Math.round(c + (c1[j] - c) * f)).join(',')})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1].join(',')})`;
}

// Combined extents over several normalised series: absolute altitude range
// padded 6% (span floored at 50 m so a short hop isn't a flat line) and the
// overall time domain. Null when no series has a point.
export function trackProfileExtents(seriesList) {
  if (!Array.isArray(seriesList)) return null;
  let min = Infinity, max = -Infinity, t0 = Infinity, t1 = -Infinity, seen = false;
  for (const s of seriesList) {
    if (!Array.isArray(s)) continue;
    for (const q of s) {
      if (!q || !Number.isFinite(q.alt) || !Number.isFinite(q.t)) continue;
      seen = true;
      if (q.alt < min) min = q.alt;
      if (q.alt > max) max = q.alt;
      if (q.t < t0) t0 = q.t;
      if (q.t > t1) t1 = q.t;
    }
  }
  if (!seen) return null;
  const pad = (max - min) * 0.06;
  min -= pad; max += pad;
  if (max - min < 50) {
    const mid = (min + max) / 2;
    min = mid - 25; max = mid + 25;
  }
  return { min, max, span: max - min, t0, t1 };
}

// ---- Track profile analysis: thermal columns + flight stats ----------------
// Mirrors SkyNav's replay analysis: a thermal is a circling climb (turn rate
// 8 deg/s+) held 30 s+ averaging 0.25 m/s+, classed T when it was a real core
// (3+ turns at 1.5 m/s, or 150 m gained at 0.6 m/s) and L otherwise; a lift
// band is a minute without circling that held height or climbed while flying.
// Columns and thermal counts are only trustworthy when the fixes are dense
// enough to resolve a 30 s turn, so sparse feeds (long OGN relay gaps) come
// back reliable=false and the panel draws no columns for them.
export const TRACK_PROFILE_RELIABLE_DT_S = 20;
export const TRACK_PROFILE_RELIABLE_MIN_FIXES = 8;

export function trackProfileAnalysis(series) {
  const out = { reliable: false, medianDtS: null, stats: null, thermals: [], bands: [] };
  if (!Array.isArray(series) || series.length < 2) return out;
  const n = series.length;

  // Contiguous runs: a silence longer than the gap is never a climb or a turn.
  const runs = [];
  for (let s = 0, i = 1; i <= n; i++) {
    if (i === n || series[i].t - series[i - 1].t > TRACK_PROFILE_GAP_MS) {
      runs.push([s, i - 1]);
      s = i;
    }
  }

  let maxAlt = -Infinity, minAlt = Infinity, trackM = 0, fromStartM = 0, start = null, prev = null;
  const dts = [];
  for (const q of series) {
    if (!Number.isFinite(q.alt) || !Number.isFinite(q.t)) continue;
    if (q.alt > maxAlt) maxAlt = q.alt;
    if (q.alt < minAlt) minAlt = q.alt;
    if (prev) {
      const dt = (q.t - prev.t) / 1000;
      if (dt > 0 && q.t - prev.t <= TRACK_PROFILE_GAP_MS) {
        dts.push(dt);
        if (q.lat != null && q.lon != null && prev.lat != null && prev.lon != null) {
          trackM += distMeters(prev.lat, prev.lon, q.lat, q.lon);
        }
      }
    }
    if (q.lat != null && q.lon != null) {
      if (!start) start = q;
      else fromStartM = Math.max(fromStartM, distMeters(start.lat, start.lon, q.lat, q.lon));
    }
    prev = q;
  }
  dts.sort((a, b) => a - b);
  const medianDtS = dts.length ? dts[dts.length >> 1] : null;

  // Best 30 s climb, within one run (never across a silence).
  let bestClimb = 0;
  for (const [a, b] of runs) {
    let j = a;
    for (let i = a; i <= b; i++) {
      while (series[j].t < series[i].t - 30000) j++;
      const d30 = (series[i].t - series[j].t) / 1000;
      if (d30 >= 25) bestClimb = Math.max(bestClimb, (series[i].alt - series[j].alt) / d30);
    }
  }

  out.medianDtS = medianDtS;
  out.stats = {
    durationS: Math.max(0, (series[n - 1].t - series[0].t) / 1000),
    maxAlt: maxAlt > -Infinity ? maxAlt : null,
    minAlt: minAlt < Infinity ? minAlt : null,
    trackKm: trackM / 1000,
    fromTakeoffKm: fromStartM / 1000,
    bestClimb,
    thermalCount: 0,
    liftCount: 0
  };
  if (medianDtS == null || medianDtS > TRACK_PROFILE_RELIABLE_DT_S || n < TRACK_PROFILE_RELIABLE_MIN_FIXES) return out;
  out.reliable = true;

  // Course per segment and the cumulative absolute turn it adds up to.
  const hd = new Array(n).fill(null);
  for (let i = 1; i < n; i++) {
    const a = series[i - 1], b = series[i];
    if (b.t - a.t > TRACK_PROFILE_GAP_MS || a.lat == null || b.lat == null) continue;
    if (distMeters(a.lat, a.lon, b.lat, b.lon) > 2) hd[i] = bearingDeg(a.lat, a.lon, b.lat, b.lon);
  }
  const cum = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    let dh = 0;
    if (hd[i] !== null && hd[i - 1] !== null) dh = ((hd[i] - hd[i - 1] + 540) % 360) - 180;
    cum[i] = cum[i - 1] + Math.abs(dh);
  }

  // Turn rate (deg/s) over a 10 s window, per run.
  const turn = new Array(n).fill(0);
  for (const [a, b] of runs) {
    let j0 = a, j1 = a;
    for (let i = a; i <= b; i++) {
      while (j0 < i && series[j0].t < series[i].t - 10000) j0++;
      if (j1 < i) j1 = i;
      while (j1 + 1 <= b && series[j1 + 1].t <= series[i].t + 10000) j1++;
      const dtt = (series[j1].t - series[j0].t) / 1000;
      turn[i] = dtt > 0 ? (cum[j1] - cum[j0]) / dtt : 0;
    }
  }

  // Circling climbs: 30 s+ of turn, positive gain, 0.25 m/s+ average.
  for (const [a, b] of runs) {
    let s = -1;
    for (let i = a; i <= b + 1; i++) {
      const on = i <= b && turn[i] >= 8;
      if (on && s < 0) s = i;
      if (!on && s >= 0) {
        const e = i - 1;
        const dur = (series[e].t - series[s].t) / 1000;
        const gain = series[e].alt - series[s].alt;
        const avg = dur > 0 ? gain / dur : 0;
        if (dur >= 30 && gain > 0 && avg >= 0.25 && e - s >= 2) {
          const turns = (cum[e] - cum[s]) / 360;
          const kind = (turns >= 3 && avg >= 1.5) || (gain >= 150 && avg >= 0.6) ? 'T' : 'L';
          out.thermals.push({ t0: series[s].t, t1: series[e].t, gain, avg, kind });
        }
        s = -1;
      }
    }
  }

  // Straight-line lift bands: 60 s+ without circling, holding height or
  // climbing, at 18 km/h+ average (the same test SkyNav runs).
  const spd = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const a = series[i - 1], b = series[i], dt = (b.t - a.t) / 1000;
    if (dt > 0 && b.t - a.t <= TRACK_PROFILE_GAP_MS && a.lat != null && b.lat != null) {
      spd[i] = distMeters(a.lat, a.lon, b.lat, b.lon) / dt;
    }
  }
  const bands = [];
  for (const [a, b] of runs) {
    let bs = -1;
    for (let i = a; i <= b + 1; i++) {
      if (i <= b && turn[i] < 8) {
        if (bs < 0) bs = i;
        let k0 = i;
        while (k0 > bs && series[i].t - series[k0 - 1].t <= 60000) k0--;
        let sv = 0;
        for (let q = k0; q <= i; q++) sv += spd[q];
        sv /= Math.max(1, i - k0 + 1);
        if (series[i].t - series[k0].t >= 57000 && series[i].alt - series[k0].alt >= -5 && sv >= 5) {
          const last = bands.length ? bands[bands.length - 1] : null;
          if (last && last.to >= k0 - 1) last.to = i;
          else bands.push({ from: k0, to: i });
        }
      } else bs = -1;
    }
  }
  out.bands = bands.map(t => ({ t0: series[t.from].t, t1: series[t.to].t }));
  out.stats.thermalCount = out.thermals.filter(t => t.kind === 'T').length;
  out.stats.liftCount = out.thermals.filter(t => t.kind === 'L').length + out.bands.length;
  return out;
}

// O(1) cache key for a raw points array: appends change the length, and a
// full reload replaces the array (new identity) even when length and end
// timestamps coincide but middle fixes were corrected. Our track stores
// never edit altitudes in place (fillTrackAltitudes copies).
const trackProfileArrayIds = new WeakMap();
let trackProfileArraySeq = 0;
function trackProfileArrayId(arr) {
  let id = trackProfileArrayIds.get(arr);
  if (id === undefined) { id = ++trackProfileArraySeq; trackProfileArrayIds.set(arr, id); }
  return id;
}
export function trackProfileCacheKey(id, points) {
  if (!Array.isArray(points) || !points.length) return `${id}|0`;
  return `${id}|${trackProfileArrayId(points)}|${points.length}|${points[points.length - 1]?.[3]}`;
}

// IGC align-by-start shift, mirroring igcEffectivePoint in replay.js: track
// times move by (bounds start - track start) so several files share a clock.
export function trackProfileAlignOffsetMs(mode, trackStartMs, boundsStartMs) {
  if (mode !== 'start' || !Number.isFinite(trackStartMs) || !Number.isFinite(boundsStartMs)) return 0;
  return boundsStartMs - trackStartMs;
}

// Datum altitude state: null/bad input falls back to mid-extents; otherwise
// clamped into the current extents so the label always tells the truth.
export function profileClampAltLine(alt, extents) {
  if (!extents || !Number.isFinite(extents.min) || !Number.isFinite(extents.max) || !(extents.span > 0)) return alt;
  if (!Number.isFinite(alt)) return extents.min + extents.span / 2;
  return Math.min(extents.max, Math.max(extents.min, alt));
}
