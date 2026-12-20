// Pure topographic-profile helpers. No DOM, map, or app state — node-importable
// for unit tests. The app samples DEM heights elsewhere and passes them in.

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
// Datum altitude state: null/bad input falls back to mid-extents; otherwise
// clamped into the current extents so the label always tells the truth.
export function profileClampAltLine(alt, extents) {
  if (!extents || !Number.isFinite(extents.min) || !Number.isFinite(extents.max) || !(extents.span > 0)) return alt;
  if (!Number.isFinite(alt)) return extents.min + extents.span / 2;
  return Math.min(extents.max, Math.max(extents.min, alt));
}
