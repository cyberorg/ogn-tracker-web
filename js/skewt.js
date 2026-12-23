// Skew-T forecast sounding: pure profile/parcel maths plus (later in this
// file) the canvas panel UI. The pure core is node-importable for
// tools/checks/unit-skewt.test.mjs — no DOM/localStorage at module load.
//
// Data shape (from ogn-proxy.php?skewt=1, whole-day Open-Meteo):
//   { elevation, times:[epochSec...],
//     surface:{t2:[],d2:[],ws10:[],wd10:[]},
//     levels:[{p,t:[],rh:[],z:[],ws:[],wd:[]}...] }   (winds in m/s)

import { reanchorPanelPos } from './utils.js';

export const SKT_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200];
export const SKT_MODELS = [
  { id: 'best_match', label: 'Best match' },
  { id: 'gfs_seamless', label: 'GFS' },
  { id: 'ecmwf_ifs025', label: 'ECMWF' },
];

const num = v => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

// One Magnus pair for every saturation calculation in this module (same
// constants as the app's dewPointC), so the parcel and the dew point it is
// compared with cannot disagree because of formula choice.
const MAGNUS_A = 17.27, MAGNUS_B = 237.7;
const esHpa = tC => 6.112 * Math.exp(MAGNUS_A * tC / (tC + MAGNUS_B));

// Magnus dew point from temperature/RH. RH is relative to water (the
// models' convention), so no over-ice branch: converting water-RH to an
// ice dew point would change the quantity, not correct it.
export function dewPointFromRH(t, rh) {
  t = num(t); rh = num(rh);
  if (t == null || rh == null || rh <= 0) return null;
  if (rh >= 100) return t;
  const alpha = (MAGNUS_A * t) / (MAGNUS_B + t) + Math.log(rh / 100);
  const d = (MAGNUS_B * alpha) / (MAGNUS_A - alpha);
  return Number.isFinite(d) ? d : null;
}

// One hour's profile from the ground up: [{z, p, t, d, ws, wd}].
// Levels at/below the model ground elevation are dropped (underground air).
export function buildProfile(day, idx) {
  if (!day || !day.surface || !Number.isInteger(idx) || idx < 0) return null;
  const elev = num(day.elevation) ?? 0;
  const t2 = num(day.surface.t2?.[idx]);
  if (t2 == null) return null;
  const lv = [];
  for (const level of day.levels || []) {
    const z = num(level.z?.[idx]), t = num(level.t?.[idx]);
    if (z == null || t == null || z <= elev + 20) continue;
    lv.push({
      z, p: num(level.p), t,
      d: dewPointFromRH(t, num(level.rh?.[idx])),
      ws: num(level.ws?.[idx]), wd: num(level.wd?.[idx]),
    });
  }
  lv.sort((a, b) => a.z - b.z);
  if (lv.length < 2) return null;
  const p0 = 1013.25 * Math.pow(Math.max(0.05, 1 - 2.25577e-5 * elev), 5.25588);
  return [{
    z: elev, p: p0, t: t2,
    d: num(day.surface.d2?.[idx]),
    ws: num(day.surface.ws10?.[idx]), wd: num(day.surface.wd10?.[idx]),
  }, ...lv];
}

// Environmental air at height z (linear in z; pressure linear in log p).
function colAt(profile, z) {
  let k = 1;
  while (k < profile.length - 1 && profile[k].z < z) k++;
  const a = profile[k - 1], b = profile[k];
  const f = (z - a.z) / Math.max(1, b.z - a.z);
  const p = a.p != null && b.p != null && a.p > 0 && b.p > 0
    ? Math.exp(Math.log(a.p) + (Math.log(b.p) - Math.log(a.p)) * f)
    : null;
  return {
    t: a.t + (b.t - a.t) * f, p,
    d: a.d != null && b.d != null ? a.d + (b.d - a.d) * f : null,
  };
}

// A thermal leaving the ground `trigger` °C warmer than the air: dry ascent
// (9.8 K/km, dew point −1.8 K/km) to where parcel T meets its dew point
// (cloudbase); if still warmer than the environment there, moist ascent in
// 50 m steps to the cumulus top. Otherwise a blue day ending at dryTop.
// Returns {path:[{z,t}], base, top, dryTop, cu, capped} or null.
export function skewtParcel(profile, trigger = 2) {
  if (!profile || profile.length < 2) return null;
  const sfc = profile[0];
  if (sfc.t == null || sfc.d == null) return null;
  const elev = sfc.z, T0 = sfc.t + trigger, D0 = sfc.d;
  const zb = elev + Math.max(0, (T0 - D0) / (0.0098 - 0.0018));
  const zMax = profile[profile.length - 1].z;
  const path = [{ z: elev, t: T0 }];
  for (let z = elev + 50; z <= Math.min(zb, zMax); z += 50) {
    const tp = T0 - 0.0098 * (z - elev);
    path.push({ z, t: tp });
    if (tp <= colAt(profile, z).t) return { path, base: zb, top: null, dryTop: z, cu: false, capped: false };
  }
  if (zb >= zMax) return { path, base: zb, top: null, dryTop: zMax, cu: false, capped: true };
  let T = T0 - 0.0098 * (zb - elev) + 273.15; // K
  if (path[path.length - 1].z !== zb) path.push({ z: zb, t: T - 273.15 });
  for (let z = zb + 50; z <= zMax; z += 50) {
    const p = colAt(profile, z).p;
    if (p == null || p <= 0) break;
    const Tc = T - 273.15;
    const rs = 0.622 * esHpa(Tc) / Math.max(1, p - esHpa(Tc));
    const gm = 9.81 * (1 + 2.5e6 * rs / (287 * T)) / (1004 + 2.5e6 * 2.5e6 * rs * 0.622 / (287 * T * T));
    T -= gm * 50;
    path.push({ z, t: T - 273.15 });
    if (T - 273.15 <= colAt(profile, z).t) return { path, base: zb, top: z, dryTop: zb, cu: true, capped: false };
  }
  return { path, base: zb, top: zMax, dryTop: zb, cu: true, capped: true };
}

function segmentAt(profile, z) {
  const zc = Math.max(profile[0].z, Math.min(profile[profile.length - 1].z, z));
  let k = 1;
  while (k < profile.length - 1 && profile[k].z < zc) k++;
  const a = profile[k - 1], b = profile[k];
  return { a, b, f: Math.max(0, Math.min(1, (zc - a.z) / Math.max(1, b.z - a.z))) };
}

// Interpolated profile value at height z (null when either end is missing).
export function interpAt(profile, z, key) {
  if (!profile || profile.length < 2 || !Number.isFinite(z)) return null;
  const { a, b, f } = segmentAt(profile, z);
  if (a[key] == null || b[key] == null) return null;
  return a[key] + (b[key] - a[key]) * f;
}

const toEN = (ws, wd) => {
  if (ws == null || wd == null) return null;
  const r = wd * Math.PI / 180;
  return [-ws * Math.sin(r), -ws * Math.cos(r)];
};

// Vector-interpolated wind at height z -> {ws (m/s), wd (FROM direction)}.
export function interpWind(profile, z) {
  if (!profile || profile.length < 2 || !Number.isFinite(z)) return null;
  const { a, b, f } = segmentAt(profile, z);
  const ea = toEN(a.ws, a.wd), eb = toEN(b.ws, b.wd);
  if (!ea || !eb) return null;
  const e = ea[0] + (eb[0] - ea[0]) * f;
  const n = ea[1] + (eb[1] - ea[1]) * f;
  const ws = Math.hypot(e, n);
  return { ws, wd: ws < 1e-9 ? null : (Math.atan2(-e, -n) * 180 / Math.PI + 360) % 360 };
}

// ---------------------------------------------------------------------------
// Panel UI. State is module-local; app.js reaches it through initSkewt(ctx)
// getters (probeLatLng(norm) = ground under a crosshair fraction of #mapWrap,
// probeRatio = default crosshair fraction from the top, overlayEnabled = the
// renamed Weather layer, syncLauncher for the collapsed launcher button) and
// the exported open/sync/refresh functions. Map clicks re-aim the crosshair
// via skewtSetCrosshair (app.js forwards them from both maps).
// ---------------------------------------------------------------------------

let sctx = null;

const S = {
  model: 'best_match',
  big: false,
  collapsed: true,
  pos: null,
  cross: null, // {x, y} fractions of #mapWrap when the user clicked a spot
  pin: null, // {lat, lon} precise crosshair point when pinned
  lat: null, lon: null, // precise probe point behind the current fetch
  data: null,
  cache: new Map(),
  key: null, // in-flight/latest request key
  fetchedBucket: '',
  failedBucket: '',
  retryAtMs: 0,
  lastBucket: '',
  lastChangeMs: 0,
  pending: false,
  selDate: '', selHour: 0, selHourTouched: false,
  hoverY: null, hoverRaf: 0,
  triggerC: 2, // surface warming the thermal parcel leaves with (°C)
  parcelDrag: null, parcelHandle: null, // drag state / last drawn handle (px + °C per px)
  zoom: null, // {lo, hi} altitude view when zoomed into the chart (null = default range)
  geom: null, // last drawn plot geometry, shared by the zoom/pan gestures
  pan: null, pinch: null, touches: new Map(),
  el: null, canvas: null, noteEl: null, coordsEl: null, whenEl: null, hourEl: null,
  modelSel: null, pinBtn: null, rangeBtn: null, dayPrevBtn: null, dayNextBtn: null,
  crossEl: null,
  lastVisKey: '',
};

const LS_COLLAPSED = 'ogn_skewt_collapsed';
const LS_POS = 'ogn_skewt_panel_pos';
const LS_MODEL = 'ogn_skewt_model';
const LS_BIG = 'ogn_skewt_big';

const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
const pad2 = n => String(n).padStart(2, '0');
function localDateStr(d) {
  d = d || new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function shiftDateStr(s, days) {
  const d = new Date(s + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return localDateStr(d);
}
const bucketOf = pt => `${(+pt.lat).toFixed(2)},${(+pt.lon).toFixed(2)}`;
const escHtml = s => (sctx?.esc ? sctx.esc(s) : String(s ?? ''));
// Crosshair fraction from the top (0.85 = 15% above the bottom) as the app
// reports it; the crosshair CSS and the probe unprojection must share it.
const probeRatio = () => {
  const r = Number(sctx?.probeRatio?.());
  return Number.isFinite(r) && r > 0.3 && r < 0.95 ? r : 0.85;
};
// Crosshair position as fractions of #mapWrap: the clicked spot once the user
// aimed it, else the default (centred, kept clear of the bottom bar). The
// crosshair CSS, the probe unprojection and the panel placement share this.
const crossNorm = () => S.cross || { x: 0.5, y: probeRatio() };
// Local offset for a date, not "now": on DST-change days the day window sent
// to the proxy is the one the selected date actually has.
const tzForDate = dateStr => -new Date(dateStr + 'T12:00:00').getTimezoneOffset();

const SKEWT_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4v16M4 20h16M4 20 9 10l4 3 5-8M14 5l4 0-3 4"/></svg>';
const PIN_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>';
const CHEV_DOWN = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9l7 7 7-7"/></svg>';

function currentPt() {
  if (S.pin) return S.pin;
  try { return sctx?.probeLatLng?.(crossNorm()) || null; } catch (e) { return null; }
}

function ensureSkewtDom() {
  const wrap = document.getElementById('mapWrap');
  if (!wrap) return null;
  if (!S.crossEl) {
    const cross = document.createElement('div');
    cross.className = 'skewt-crosshair';
    cross.hidden = true;
    cross.setAttribute('aria-hidden', 'true');
    wrap.appendChild(cross);
    S.crossEl = cross;
  }
  if (S.el) return S.el;
  const el = document.createElement('div');
  el.className = 'skewt-panel';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Skew-T forecast sounding');
  el.hidden = true;
  const opts = SKT_MODELS.map(m => `<option value="${m.id}"${m.id === S.model ? ' selected' : ''}>${escHtml(m.label)}</option>`).join('');
  el.innerHTML =
    `<div class="skewt-head">` +
      `<span class="skewt-title-icon">${SKEWT_ICON}</span>` +
      `<span class="skewt-title">Skew-T</span>` +
      `<span class="skewt-coords" title="Sounding spot (crosshair point)"></span>` +
      `<select class="skewt-model" title="Forecast model" aria-label="Forecast model">${opts}</select>` +
      `<button type="button" class="skewt-icon-btn skewt-pin" title="Pin this spot (stop following the crosshair)" aria-pressed="false">${PIN_ICON}</button>` +
      `<button type="button" class="skewt-icon-btn skewt-range" title="Whole sounding / up to 5000 m">⤢</button>` +
      `<button type="button" class="skewt-icon-btn skewt-collapse" title="Collapse panel" aria-label="Collapse Skew-T panel">${CHEV_DOWN}</button>` +
    `</div>` +
    `<canvas class="skewt-canvas" aria-label="Skew-T sounding chart"></canvas>` +
    `<div class="skewt-foot">` +
      `<span class="skewt-timectl"><button type="button" class="skewt-tbtn" data-act="day-prev" aria-label="Previous day">‹</button><span class="skewt-when"></span><button type="button" class="skewt-tbtn" data-act="day-next" aria-label="Next day">›</button></span>` +
      `<span class="skewt-timectl"><button type="button" class="skewt-tbtn" data-act="hour-prev" aria-label="Previous hour">‹</button><span class="skewt-hour"></span><button type="button" class="skewt-tbtn" data-act="hour-next" aria-label="Next hour">›</button></span>` +
    `</div>` +
    `<div class="skewt-note"></div>` +
    `<div class="skewt-a11y sr-only" aria-live="polite"></div>`;
  wrap.appendChild(el);
  S.el = el;
  S.canvas = el.querySelector('.skewt-canvas');
  S.noteEl = el.querySelector('.skewt-note');
  S.a11yEl = el.querySelector('.skewt-a11y');
  S.coordsEl = el.querySelector('.skewt-coords');
  S.whenEl = el.querySelector('.skewt-when');
  S.hourEl = el.querySelector('.skewt-hour');
  S.modelSel = el.querySelector('.skewt-model');
  S.pinBtn = el.querySelector('.skewt-pin');
  S.rangeBtn = el.querySelector('.skewt-range');
  S.dayPrevBtn = el.querySelector('[data-act="day-prev"]');
  S.dayNextBtn = el.querySelector('[data-act="day-next"]');

  S.modelSel.addEventListener('change', e => {
    S.model = e.target.value;
    lsSet(LS_MODEL, S.model);
    S.fetchedBucket = '';
    skewtFetch(currentPt());
  });
  S.pinBtn.addEventListener('click', () => togglePin());
  S.rangeBtn.addEventListener('click', () => {
    S.big = !S.big;
    lsSet(LS_BIG, S.big ? '1' : '0');
    S.zoom = null;
    updateRangeBtn();
    skewtDraw();
  });
  el.querySelector('.skewt-collapse').addEventListener('click', () => setSkewtCollapsed(true));
  el.querySelectorAll('[data-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      const today = localDateStr();
      const tomorrow = shiftDateStr(today, 1);
      if (act === 'day-prev' && S.selDate > today) S.selDate = shiftDateStr(S.selDate, -1);
      else if (act === 'day-next' && S.selDate < tomorrow) S.selDate = shiftDateStr(S.selDate, 1);
      else if (act === 'hour-prev') { S.selHour = Math.max(0, S.selHour - 1); S.selHourTouched = true; }
      else if (act === 'hour-next') { S.selHour = Math.min(23, S.selHour + 1); S.selHourTouched = true; }
      else return;
      if (act.startsWith('day-')) { S.fetchedBucket = ''; skewtFetch(currentPt()); }
      else skewtDraw();
    });
  });

  const cv = S.canvas;
  cv.title = 'Drag the green dot at the surface to change how much warmer the thermal leaves the ground (double-click near it: back to +2 °C) · scroll or pinch: zoom · drag: pan · double-click elsewhere: reset zoom';
  // Coalesce hover redraws to one per frame: pointermove can fire faster
  // than the chart can redraw on a phone.
  const scheduleDraw = () => {
    if (S.hoverRaf) return;
    S.hoverRaf = requestAnimationFrame(() => { S.hoverRaf = 0; skewtDraw(); });
  };
  const hov = e => {
    const r = cv.getBoundingClientRect();
    if (!r.height) return;
    S.hoverY = e.clientY - r.top;
    scheduleDraw();
  };
  const clearHover = () => {
    if (S.hoverY == null) return;
    S.hoverY = null;
    scheduleDraw();
  };
  cv.addEventListener('pointermove', hov);
  cv.addEventListener('pointerdown', hov);
  cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') clearHover(); });
  // A touch leaves no pointerleave: without this the readout line sticks
  // after the finger lifts.
  cv.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') clearHover(); });
  cv.addEventListener('pointercancel', clearHover);

  // Draggable thermal trigger: grab the surface dot, drag sideways. A release
  // snaps to +1/+2/+3 when close so the presets stay easy to hit.
  const nearHandle = e => {
    const h = S.parcelHandle;
    if (!h) return false;
    const r = cv.getBoundingClientRect();
    const dx = e.clientX - r.left - h.x, dy = e.clientY - r.top - h.y;
    return dx * dx + dy * dy <= 22 * 22;
  };
  const endParcelDrag = e => {
    const d = S.parcelDrag;
    if (!d || e.pointerId !== d.id) return;
    S.parcelDrag = null;
    S.triggerC = skewtSnapTrigger(S.triggerC);
    cv.style.cursor = '';
    scheduleDraw();
  };
  cv.addEventListener('pointerdown', e => {
    if (!nearHandle(e)) return;
    S.parcelDrag = { id: e.pointerId, sx: e.clientX, base: S.triggerC, kx: S.parcelHandle?.kx || 1 };
    try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  });
  cv.addEventListener('pointermove', e => {
    const d = S.parcelDrag;
    if (d && e.pointerId === d.id) {
      const next = d.base + (e.clientX - d.sx) / Math.max(1, d.kx);
      S.triggerC = Math.round(Math.max(SKT_TRIGGER_MIN, Math.min(SKT_TRIGGER_MAX, next)) * 10) / 10;
      scheduleDraw();
      return;
    }
    cv.style.cursor = nearHandle(e) ? 'ew-resize' : (S.pan ? 'grabbing' : (S.zoom ? 'grab' : ''));
  });
  cv.addEventListener('pointerup', endParcelDrag);
  cv.addEventListener('pointercancel', endParcelDrag);

  // Height zoom: wheel over the chart, two-finger pinch, and drag-to-pan while
  // zoomed. The altitude under the pointer stays put while the span changes;
  // double-click away from the trigger dot resets to the full range.
  const canvasY = e => e.clientY - cv.getBoundingClientRect().top;
  const altAtY = y => {
    const gg = S.geom;
    if (!gg) return null;
    const f = Math.max(0, Math.min(1, (y - gg.T) / gg.ph));
    return gg.zBot + (1 - f) * (gg.zTop - gg.zBot);
  };
  const baseView = () => (S.zoom ? { ...S.zoom } : (S.geom ? { lo: S.geom.zBot, hi: S.geom.zTop } : null));
  const zoomedRange = (base, factor, anchorAlt) => {
    const gg = S.geom;
    if (!gg || !base || !Number.isFinite(factor)) return null;
    const maxSpan = gg.limitHi - gg.limitLo;
    const span = base.hi - base.lo;
    if (!(span > 0) || !(maxSpan > 0)) return null;
    const nSpan = Math.max(SKT_ZOOM_MIN_M, Math.min(maxSpan, span * factor));
    const anchor = Math.max(gg.limitLo, Math.min(gg.limitHi, Number.isFinite(anchorAlt) ? anchorAlt : (base.lo + base.hi) / 2));
    let lo = anchor - (anchor - base.lo) * (nSpan / span);
    let hi = lo + nSpan;
    if (lo < gg.limitLo) { lo = gg.limitLo; hi = lo + nSpan; }
    if (hi > gg.limitHi) { hi = gg.limitHi; lo = hi - nSpan; }
    // Fully zoomed out = the default range, so drop the override.
    return hi - lo >= maxSpan - 1 ? null : { lo, hi };
  };
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    e.stopPropagation();
    S.zoom = zoomedRange(baseView(), Math.exp((e.deltaY || 0) * 0.0016), altAtY(canvasY(e)));
    skewtDraw();
  }, { passive: false });
  const pinchDist = () => {
    const [a, b] = [...S.touches.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  cv.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse') {
      S.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (S.touches.size === 2) {
        // A second finger: the pinch owns the gesture, not the dot/pan.
        S.parcelDrag = null;
        S.pan = null;
        const [a, b] = [...S.touches.values()];
        S.pinch = {
          d0: Math.max(1, pinchDist()), base: baseView(),
          anchor: altAtY((a.y + b.y) / 2 - cv.getBoundingClientRect().top),
        };
        return;
      }
    }
    if (S.pinch || S.touches.size > 1) return;
    if (!nearHandle(e) && S.zoom && S.geom && e.button === 0) {
      S.pan = { id: e.pointerId, y0: canvasY(e), view: { ...S.zoom } };
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      cv.style.cursor = 'grabbing';
    }
  });
  cv.addEventListener('pointermove', e => {
    if (S.touches.has(e.pointerId)) S.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.pinch && S.touches.size === 2) {
      S.zoom = zoomedRange(S.pinch.base, S.pinch.d0 / Math.max(1, pinchDist()), S.pinch.anchor);
      skewtDraw();
      return;
    }
    if (!S.pan || e.pointerId !== S.pan.id || !S.geom) return;
    const span = S.pan.view.hi - S.pan.view.lo;
    const k = span / Math.max(1, S.geom.ph);
    const lo = Math.max(S.geom.limitLo, Math.min(S.geom.limitHi - span, S.pan.view.lo + (canvasY(e) - S.pan.y0) * k));
    S.zoom = { lo, hi: lo + span };
    skewtDraw();
  });
  const endZoomGesture = e => {
    S.touches.delete(e.pointerId);
    if (S.touches.size < 2) S.pinch = null;
    if (S.pan && e.pointerId === S.pan.id) {
      S.pan = null;
      cv.style.cursor = S.zoom ? 'grab' : '';
    }
  };
  cv.addEventListener('pointerup', endZoomGesture);
  cv.addEventListener('pointercancel', endZoomGesture);
  cv.addEventListener('dblclick', e => {
    if (nearHandle(e)) {
      S.triggerC = 2;
      scheduleDraw();
      return;
    }
    if (S.zoom) { S.zoom = null; skewtDraw(); }
  });
  ['pointerdown', 'dblclick'].forEach(ev => el.addEventListener(ev, e => e.stopPropagation()));
  // Contain scroll/touch gestures inside the panel so they never trigger the
  // mobile aircraft list swipe or page scroll (same pattern as wind-aloft chip).
  el.addEventListener('wheel', e => {
    e.preventDefault();
    e.stopPropagation();
  }, { passive: false });
  el.addEventListener('touchmove', e => {
    e.preventDefault();
    e.stopPropagation();
  }, { passive: false });

  // Drag by the header (same pattern as the wind-aloft chip).
  const head = el.querySelector('.skewt-head');
  let drag = null;
  head.addEventListener('pointerdown', e => {
    if (e.target.closest('button,select')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const wr = wrap.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, left: r.left - wr.left, top: r.top - wr.top };
    try { head.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  });
  head.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const maxL = Math.max(4, wrap.clientWidth - el.offsetWidth - 4);
    const maxT = Math.max(4, wrap.clientHeight - el.offsetHeight - 4);
    const left = Math.min(maxL, Math.max(4, drag.left + e.clientX - drag.sx));
    const top = Math.min(maxT, Math.max(4, drag.top + e.clientY - drag.sy));
    el.style.left = `${left}px`; el.style.top = `${top}px`;
    el.style.bottom = 'auto'; el.style.transform = 'none';
    S.pos = { left, top };
  });
  const endDrag = e => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (S.pos) {
      S.pos = { ...S.pos, w: wrap.clientWidth, h: wrap.clientHeight };
      lsSet(LS_POS, JSON.stringify(S.pos));
      skewtDraw();
    }
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => { if (!el.hidden) skewtDraw(); }).observe(el);
  }
  window.addEventListener('resize', () => {
    if (!el.hidden) { applySkewtPos(); skewtDraw(); }
  });
  updateRangeBtn();
  return el;
}

function updateRangeBtn() {
  if (S.rangeBtn) S.rangeBtn.textContent = S.big ? '⤡ 5 km' : '⤢ all';
}

function applySkewtPos() {
  const el = S.el;
  if (!el || el.hidden) return;
  const wrap = document.getElementById('mapWrap');
  if (!wrap) return;
  if (S.pos) {
    const anchored = reanchorPanelPos(S.pos, wrap.clientWidth, wrap.clientHeight) || S.pos;
    const maxL = Math.max(4, wrap.clientWidth - el.offsetWidth - 4);
    const maxT = Math.max(4, wrap.clientHeight - el.offsetHeight - 4);
    el.style.left = `${Math.min(maxL, Math.max(4, Number(anchored.left) || 4))}px`;
    el.style.top = `${Math.min(maxT, Math.max(4, Number(anchored.top) || 4))}px`;
    el.style.bottom = 'auto';
    el.style.transform = 'none';
  } else {
    // Default: above the crosshair point, horizontally centred on it and
    // clamped into the map; below it when there is no room above.
    const n = crossNorm();
    const W = wrap.clientWidth, H = wrap.clientHeight;
    const elW = el.offsetWidth, elH = el.offsetHeight;
    const cx = n.x * W, cy = n.y * H;
    const left = Math.max(4, Math.min(W - elW - 4, cx - elW / 2));
    const maxBottom = Math.max(4, H - 52 - elH);
    let bottom = (H - cy) + 18;
    if (bottom > maxBottom) {
      const below = H - cy - elH - 18;
      bottom = below >= 4 ? below : maxBottom;
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.bottom = `${Math.round(Math.max(4, bottom))}px`;
    el.style.top = 'auto';
    el.style.transform = 'none';
  }
}

function updateChrome() {
  if (!S.el) return;
  // Called from every draw (hover included): write only what changed.
  const memo = S.chrome || (S.chrome = {});
  const put = (key, node, prop, value) => {
    if (!node || memo[key] === value) return;
    memo[key] = value;
    node[prop] = value;
  };
  const pt = S.pin || { lat: S.lat, lon: S.lon };
  const coordTxt = pt.lat != null && pt.lon != null
    ? `${S.pin ? '📌 ' : ''}${(+pt.lat).toFixed(3)}, ${sctx?.thermalNormLon ? (+sctx.thermalNormLon(+pt.lon)).toFixed(3) : (+pt.lon).toFixed(3)}`
    : '';
  put('coords', S.coordsEl, 'textContent', coordTxt);
  put('coordsTitle', S.coordsEl, 'title', S.pin ? 'Sounding spot (pinned)' : 'Sounding spot (crosshair point)');
  if (S.pinBtn) {
    const on = !!S.pin;
    if (memo.pin !== on) {
      memo.pin = on;
      S.pinBtn.classList.toggle('active', on);
      S.pinBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    put('pinTitle', S.pinBtn, 'title', on ? 'Unpin (resume following the crosshair)' : 'Pin this spot (stop following the crosshair)');
  }
  if (S.whenEl) {
    const d = new Date(S.selDate + 'T00:00:00');
    put('when', S.whenEl, 'textContent', Number.isNaN(d.getTime()) ? S.selDate
      : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }));
  }
  put('hour', S.hourEl, 'textContent', `${pad2(S.selHour)}:00`);
  const today = localDateStr(), tomorrow = shiftDateStr(today, 1);
  if (S.dayPrevBtn) put('dayPrev', S.dayPrevBtn, 'disabled', S.selDate <= today);
  if (S.dayNextBtn) put('dayNext', S.dayNextBtn, 'disabled', S.selDate >= tomorrow);
  if (S.crossEl) {
    const show = !!(S.el && !S.el.hidden && !S.pin && sctx?.overlayEnabled?.());
    S.crossEl.hidden = !show;
    if (show) {
      const n = crossNorm();
      const l = `${(n.x * 100).toFixed(2)}%`, b = `${((1 - n.y) * 100).toFixed(2)}%`;
      if (memo.crossL !== l) { memo.crossL = l; S.crossEl.style.left = l; }
      if (memo.crossB !== b) { memo.crossB = b; S.crossEl.style.bottom = b; }
    }
  }
}

function togglePin() {
  if (S.pin) {
    S.pin = null;
    S.lastBucket = '';
    S.pending = false;
    updateChrome();
    skewtFetch(currentPt());
  } else {
    const pt = currentPt();
    if (!pt) return;
    S.pin = { lat: +pt.lat, lon: +pt.lon };
    updateChrome();
    skewtFetch(S.pin);
  }
}

// Re-aim the crosshair at a map click (fractions of #mapWrap, forwarded by
// app.js from the 2D map and the 3D canvas). Ignored while the panel is
// closed, the Weather layer is off, or the spot is pinned (the pin freezes
// it; the 📌 button is the way back to following clicks).
export function skewtSetCrosshair(norm) {
  if (!sctx || S.collapsed || S.pin || !S.el || S.el.hidden) return;
  if (!sctx.overlayEnabled?.()) return;
  const x = Math.max(0, Math.min(1, Number(norm?.x)));
  const y = Math.max(0, Math.min(1, Number(norm?.y)));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  S.cross = { x, y };
  updateChrome();
  // The panel deliberately stays where it is: it is a draggable window and
  // only positions itself against the crosshair when it opens or resizes.
  // Clicks can only land outside the panel, so the crosshair never ends up
  // under it this way.
  const pt = currentPt();
  if (!pt || pt.lat == null) return;
  const bucket = bucketOf(pt);
  if (bucket === S.fetchedBucket) return;
  S.lastBucket = bucket;
  S.lastChangeMs = Date.now();
  S.pending = false;
  skewtFetch(pt);
}

export function syncSkewtPanel() {
  if (!sctx) return;
  const on = !!sctx.overlayEnabled?.();
  const visKey = `${on ? 1 : 0}|${S.collapsed ? 1 : 0}`;
  if (visKey === S.lastVisKey && on) {
    // Visibility unchanged, but the crosshair's clear-of-bottom-bar offset
    // can still move (replay bar appearing); memoised writes make this cheap.
    updateChrome();
    return;
  }
  S.lastVisKey = visKey;
  if (!on) {
    if (S.el) S.el.hidden = true;
    if (S.crossEl) S.crossEl.hidden = true;
    sctx.syncLauncher?.(false);
    return;
  }
  if (S.collapsed) {
    if (S.el) S.el.hidden = true;
    if (S.crossEl) S.crossEl.hidden = true;
    sctx.syncLauncher?.(true);
    return;
  }
  const el = ensureSkewtDom();
  if (!el) return;
  el.hidden = false;
  sctx.syncLauncher?.(false);
  applySkewtPos();
  updateChrome();
}

export function setSkewtCollapsed(collapsed) {
  S.collapsed = !!collapsed;
  lsSet(LS_COLLAPSED, S.collapsed ? '1' : '0');
  S.lastVisKey = '';
  syncSkewtPanel();
  if (!S.collapsed) skewtFetch(currentPt());
}

export function openSkewtPanel() {
  setSkewtCollapsed(false);
}

async function skewtFetch(pt) {
  if (!sctx || !ensureSkewtDom() || S.el.hidden) return;
  if (!pt || pt.lat == null || pt.lon == null || !Number.isFinite(+pt.lat) || !Number.isFinite(+pt.lon)) {
    skewtDraw('No sounding spot — move the map.');
    return;
  }
  const rLat = (+pt.lat).toFixed(2), rLon = (+pt.lon).toFixed(2);
  const key = `${rLat},${rLon}|${S.selDate}|${S.model}`;
  S.key = key;
  S.lat = +pt.lat; S.lon = +pt.lon;
  if (S.cache.has(key)) {
    S.fetchedBucket = `${rLat},${rLon}|${S.model}`;
    S.data = S.cache.get(key);
    updateChrome();
    skewtDraw();
    return;
  }
  S.data = null;
  updateChrome();
  skewtDraw('Loading the sounding…');
  let j = null;
  try {
    const qs = `lat=${rLat}&lon=${rLon}&model=${encodeURIComponent(S.model)}&date=${S.selDate}&tz=${tzForDate(S.selDate)}`;
    const res = await sctx.proxyFetch(`ogn-proxy.php?skewt=1&${qs}`);
    if (!res || !res.ok) throw new Error(`HTTP ${res?.status || '?'}`);
    j = await res.json();
  } catch (e) { j = null; }
  if (j && Array.isArray(j.levels)) {
    S.cache.set(key, j);
    while (S.cache.size > 24) S.cache.delete(S.cache.keys().next().value);
  }
  if (!sctx || S.key !== key) return; // superseded by a newer spot/model/day
  if (!j || j.error || !Array.isArray(j.levels)) {
    // Retry the same spot later: fetchedBucket must stay unset or the
    // debounce gate would never fire again for this bucket.
    S.data = null;
    S.fetchedBucket = '';
    S.failedBucket = `${rLat},${rLon}|${S.model}`;
    S.retryAtMs = Date.now() + 60000;
    S.pending = true;
    skewtDraw('The forecast service didn’t answer. Retrying in a minute.');
    return;
  }
  S.fetchedBucket = `${rLat},${rLon}|${S.model}`;
  S.data = j;
  updateChrome();
  skewtDraw();
}

// Called from the app's 1 s tick: follows the crosshair point (debounced and
// quantised), and keeps panel/launcher visibility in step with the layer.
export function skewtMaybeRefresh() {
  if (!sctx || typeof document === 'undefined') return;
  syncSkewtPanel();
  // The selected hour follows the clock until the user picks one.
  if (!S.selHourTouched && S.selDate === localDateStr()) {
    const h = new Date().getHours();
    if (h !== S.selHour) {
      S.selHour = h;
      if (!S.collapsed && S.el && !S.el.hidden) skewtDraw();
    }
  }
  if (document.hidden || S.collapsed || !S.el || S.el.hidden || S.pin) return;
  if (!sctx.overlayEnabled?.()) return;
  const pt = currentPt();
  if (!pt || pt.lat == null) return;
  const bucket = bucketOf(pt);
  if (bucket !== S.lastBucket) {
    S.lastBucket = bucket;
    S.lastChangeMs = Date.now();
    S.pending = true;
    // A new spot is not blocked by an earlier spot's failure backoff.
    if (bucket !== S.failedBucket) S.retryAtMs = 0;
    return;
  }
  if (S.pending && bucket !== S.fetchedBucket && Date.now() - S.lastChangeMs >= 600 && Date.now() >= S.retryAtMs) {
    S.pending = false;
    skewtFetch(pt);
  }
}

export function initSkewt(c) {
  sctx = c;
  try {
    const model = lsGet(LS_MODEL);
    if (SKT_MODELS.some(m => m.id === model)) S.model = model;
    S.big = lsGet(LS_BIG) === '1';
    const col = lsGet(LS_COLLAPSED);
    S.collapsed = col == null ? true : col === '1';
    const pos = lsGet(LS_POS);
    if (pos) { try { S.pos = JSON.parse(pos); } catch (e) { S.pos = null; } }
  } catch (e) {}
  S.selDate = localDateStr();
  S.selHour = new Date().getHours();
  S.lastVisKey = '';
  syncSkewtPanel();
}

// --- Canvas rendering -------------------------------------------------------
// House dark palette (style.css root tokens): the app theme is dark-only.
const SKT_C = {
  red: '#f07878', dew: '#5aa9ff', parcel: '#57d3b0',
  line: '#2b3d4c', muted: '#9aabba', mutedLight: '#c7d4dc',
  text: '#edf4f8', panel: '#17232f', panel2: '#1d2c39', tableLine: '#22313e',
  yellow: '#f5c451',
};

// Thermal parcel sensitivity: the dashed +1/+2/+3 °C fan and the drag limits.
const SKT_TRIGGER_PRESETS = [1, 2, 3];
const SKT_TRIGGER_MIN = 0, SKT_TRIGGER_MAX = 8;
// Tightest altitude span the chart can be zoomed into.
const SKT_ZOOM_MIN_M = 300;
// A released drag snaps onto a preset when it landed close, so +1/+2/+3 stay
// easy to hit; otherwise the free value is kept (0.1° resolution).
export function skewtSnapTrigger(v) {
  let best = SKT_TRIGGER_PRESETS[0];
  for (const preset of SKT_TRIGGER_PRESETS) if (Math.abs(preset - v) < Math.abs(best - v)) best = preset;
  if (Math.abs(best - v) <= 0.25) return best;
  return Math.round(v * 10) / 10;
}

function mixHex(a, b, f) {
  const p = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const A = p(a), B = p(b);
  return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * f)).join(',')})`;
}
function windColor(wsMs) {
  if (wsMs == null || !Number.isFinite(wsMs)) return '#57d3b0';
  if (wsMs <= 8) return mixHex(SKT_C.parcel, SKT_C.yellow, Math.max(0, wsMs) / 8);
  return mixHex(SKT_C.yellow, SKT_C.red, Math.min(1, (wsMs - 8) / 8));
}

function skewtDraw(msg) {
  const cv = S.canvas, el = S.el;
  if (!cv || !el || el.hidden) return;
  updateChrome();
  const TH = sctx?.THEME?.() || {};
  const C = { ...SKT_C, red: TH.red || SKT_C.red, parcel: TH.accent || SKT_C.parcel, text: TH.text || SKT_C.text, muted: TH.muted || SKT_C.muted, yellow: TH.yellow || SKT_C.yellow };
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const wpx = Math.round(W * dpr), hpx = Math.round(H * dpr);
  if (cv.width !== wpx || cv.height !== hpx) { cv.width = wpx; cv.height = hpx; }
  const g = cv.getContext('2d');
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.font = '11px system-ui, sans-serif';
  const note = S.noteEl;
  const said = t => {
    g.fillStyle = C.muted; g.textAlign = 'center';
    g.fillText(t, W / 2, H / 2);
    if (note) { note.textContent = ''; note.title = ''; }
  };
  if (msg || !S.data) { said(msg || 'Loading…'); return; }

  // Selected hour -> profile index (proxy times are epoch seconds, hourly).
  const selD = new Date(S.selDate + 'T00:00:00');
  selD.setHours(S.selHour, 0, 0, 0);
  const selEpoch = Math.floor(selD.getTime() / 1000);
  let idx = (S.data.times || []).indexOf(selEpoch);
  if (idx < 0) {
    idx = -1;
    (S.data.times || []).forEach((t, i) => { if (t <= selEpoch) idx = i; });
  }
  const prof = idx >= 0 ? buildProfile(S.data, idx) : null;
  if (!prof) { said('No sounding for this hour from this model.'); return; }
  S.parcelHandle = null;
  const trigger = S.triggerC;
  const cu = skewtParcel(prof, trigger);
  // Dashed guides for the presets the active trigger isn't already on.
  const fan = SKT_TRIGGER_PRESETS
    .filter(d => Math.abs(d - trigger) > 0.05)
    .map(d => ({ d, cu: skewtParcel(prof, d) }))
    .filter(f => f.cu);
  const elev = num(S.data.elevation) ?? prof[0].z;

  const L = 54, R = 80, T = 8, B = 18, pw = W - L - R, ph = H - T - B;
  if (pw < 90 || ph < 90) { said('Panel too narrow for the chart.'); return; }
  const zTopData = prof[prof.length - 1].z;
  let zDefTop = S.big ? Math.min(13000, Math.ceil(zTopData / 1000) * 1000)
    : Math.min(5000, Math.max(elev + 1500, 5000));
  if (zDefTop <= elev + 500) zDefTop = elev + 1500;
  // The chart starts exactly at the ground: no blank band below the surface.
  // A zoomed view (wheel/pinch) narrows the band; it is clamped into the
  // profile and into the default range so zooming out lands back on it.
  const zLimit = Math.max(elev + 500, Math.min(zDefTop, zTopData));
  let zBot = elev, zTop = zDefTop;
  if (S.zoom) {
    const span = Math.max(SKT_ZOOM_MIN_M, Math.min(zLimit - elev, S.zoom.hi - S.zoom.lo));
    zBot = Math.max(elev, Math.min(S.zoom.lo, zLimit - span));
    zTop = zBot + span;
  }
  S.geom = { T, ph, zBot, zTop, limitLo: elev, limitHi: zLimit };
  const Y = z => T + ph * (1 - (z - zBot) / (zTop - zBot));
  // Skew: isotherms lean ~45° where the chart is wide enough, flatter when
  // narrow so the curves still spread out. Temperature scale auto-fits.
  const sk = Math.min(1, 0.75 * pw / ph);
  const up = z => sk * (ph - (Y(z) - T));
  const pts = [];
  const inView = z => z >= zBot && z <= zTop;
  prof.forEach(q => {
    if (inView(q.z)) { pts.push([q.t, up(q.z)]); if (q.d != null) pts.push([q.d, up(q.z)]); }
  });
  if (cu) cu.path.forEach(q => { if (inView(q.z)) pts.push([q.t, up(q.z)]); });
  fan.forEach(f => f.cu.path.forEach(q => { if (inView(q.z)) pts.push([q.t, up(q.z)]); }));
  if (pts.length < 2) {
    // A zoomed band between sparse levels: keep the axes from collapsing.
    const tb = interpAt(prof, zBot, 't') ?? prof[0].t;
    const tt = interpAt(prof, zTop, 't') ?? tb;
    pts.push([tb, up(zBot)], [tt, up(zTop)]);
  }
  const lo = pw * 0.04, hi = pw * 0.96;
  const spread = k => {
    let mn = Infinity, mx = -Infinity;
    pts.forEach(([t, h]) => { const v = k * t + h; if (v < mn) mn = v; if (v > mx) mx = v; });
    return [mn, mx];
  };
  let kx = pw / 40;
  for (let it = 0; it < 40; it++) { const [mn, mx] = spread(kx); if (mx - mn <= hi - lo) break; kx *= 0.92; }
  const [mn0, mx0] = spread(kx);
  const cOff = (mn0 + mx0) / 2 - (lo + hi) / 2;
  const X = (t, z) => L + kx * t - cOff + up(z);
  const tL = cOff / kx, tR = (pw + cOff) / kx;
  const fmtAlt = z => (sctx?.fmtAltValue ? sctx.fmtAltValue(z) : `${Math.round(z)} m`);
  const clip = () => { g.save(); g.beginPath(); g.rect(L, T, pw, ph); g.clip(); };

  // Height lines + labels.
  const step = zTop - zBot > 6000 ? 1000 : 500;
  g.strokeStyle = C.line; g.lineWidth = 1; g.fillStyle = C.muted; g.textAlign = 'right';
  for (let z = Math.ceil(zBot / step) * step; z <= zTop; z += step) {
    const y = Y(z);
    g.beginPath(); g.moveTo(L, y); g.lineTo(W - 4, y); g.stroke();
    g.fillText(fmtAlt(z), L - 4, y + 4);
  }
  clip();
  // Isotherms (every 10 °C, 0 °C darker) and dry adiabats (dashed).
  for (let t = Math.floor((tL - sk * ph / kx) / 10) * 10; t <= tR + 10; t += 10) {
    g.strokeStyle = t === 0 ? 'rgba(240,120,120,.55)' : 'rgba(240,120,120,.20)';
    g.lineWidth = t === 0 ? 1.3 : 1;
    g.beginPath(); g.moveTo(X(t, zBot), Y(zBot)); g.lineTo(X(t, zTop), Y(zTop)); g.stroke();
  }
  g.setLineDash([4, 4]); g.strokeStyle = 'rgba(87,211,176,.35)'; g.lineWidth = 1;
  for (let th = Math.floor(tL / 10) * 10 - 10; th <= tR + 0.0098 * (zTop - zBot) + 10; th += 10) {
    g.beginPath(); g.moveTo(X(th, zBot), Y(zBot)); g.lineTo(X(th - 0.0098 * (zTop - zBot), zTop), Y(zTop)); g.stroke();
  }
  g.setLineDash([]);
  // Ground below model elevation.
  if (Y(elev) < T + ph) {
    g.fillStyle = C.tableLine;
    g.fillRect(L, Y(elev), pw, T + ph - Y(elev));
  }
  // Cumulus band.
  if (cu && cu.cu) {
    const yTop = Y(Math.min(cu.top, zTop)), yBase = Y(Math.max(cu.base, zBot));
    if (yBase > yTop) { g.fillStyle = 'rgba(148,163,184,.20)'; g.fillRect(L, yTop, pw, yBase - yTop); }
  }
  // Thermal parcel fan: where +1/+2/+3 °C of extra surface warmth would take
  // the thermal. Dotted and brighter than the adiabat grid; the active parcel
  // stays solid below.
  g.setLineDash([2, 3]); g.lineWidth = 1.8; g.strokeStyle = C.parcel; g.globalAlpha = 0.8;
  fan.forEach(f => {
    g.beginPath();
    let on = false;
    f.cu.path.forEach(q => {
      if (q.z > zTop) return;
      const x = X(q.t, q.z), y = Y(q.z);
      if (!on) { g.moveTo(x, y); on = true; } else g.lineTo(x, y);
    });
    g.stroke();
  });
  g.globalAlpha = 1; g.setLineDash([]);
  const line = (arr, col, w) => {
    g.strokeStyle = col; g.lineWidth = w; g.beginPath();
    let on = false;
    arr.forEach(q => {
      if (q.t == null) { on = false; return; }
      const x = X(q.t, q.z), y = Y(q.z);
      if (!on) { g.moveTo(x, y); on = true; } else g.lineTo(x, y);
    });
    g.stroke();
  };
  line(prof.map(q => ({ z: q.z, t: q.d })), C.dew, 2.4);
  line(prof, C.red, 2.6);
  if (cu) line(cu.path, C.parcel, 2);
  g.restore();

  // Cloudbase / cumulus top / blue-top marks.
  g.setLineDash([6, 4]); g.lineWidth = 1.3; g.textAlign = 'left'; g.font = 'bold 11px system-ui, sans-serif';
  const mark = (z, col, txt) => {
    if (z == null || z < zBot || z > zTop) return;
    const y = Y(z);
    g.strokeStyle = col;
    g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
    const w = g.measureText(txt).width;
    g.fillStyle = C.panel2; g.fillRect(L + 4, y - 14, w + 6, 13);
    g.fillStyle = col; g.fillText(txt, L + 7, y - 4);
  };
  const trigTxt = `+${+trigger.toFixed(1)}°`;
  if (cu && cu.cu) {
    mark(cu.base, C.mutedLight, `cloudbase ${fmtAlt(Math.round(cu.base / 50) * 50)}`);
    mark(cu.top, C.muted, `cumulus top ${cu.capped ? 'above ' : ''}${fmtAlt(Math.round(cu.top / 50) * 50)} · ${trigTxt}`);
  } else if (cu) {
    mark(cu.dryTop, C.parcel, `thermal top ${fmtAlt(Math.round(cu.dryTop / 50) * 50)} · blue · ${trigTxt}`);
  }
  g.setLineDash([]); g.font = '11px system-ui, sans-serif';

  // Fan tops, stacked so neighbouring labels never overprint; a top that
  // lands on the previous one (an inversion caps them all) is not labelled.
  g.font = '10px system-ui, sans-serif'; g.textAlign = 'left'; g.fillStyle = C.parcel;
  let fanLastY = -Infinity, fanLastTrue = Infinity;
  fan.map(f => {
    const pth = f.cu.path.filter(q => q.z <= zTop);
    const q = pth[pth.length - 1];
    if (!q) return null;
    return { d: f.d, t: q.t, z: q.z, y: Y(q.z), capped: q.z >= zTop };
  }).filter(o => o && o.y >= T && o.y <= T + ph)
    .sort((a, b) => a.y - b.y)
    .forEach(o => {
      if (Math.abs(o.y - fanLastTrue) < 8) return;
      fanLastTrue = o.y;
      const y = Math.min(T + ph - 2, Math.max(o.y, fanLastY + 11));
      fanLastY = y;
      const x = Math.max(L + 2, Math.min(L + pw - 8, X(o.t, o.z) + 5));
      g.globalAlpha = 0.8;
      g.fillText(`+${o.d}°${o.capped ? '+' : ''} ${fmtAlt(Math.round(o.z / 50) * 50)}`, x, y + 3);
      g.globalAlpha = 1;
    });
  g.font = '11px system-ui, sans-serif';

  // Temperature labels along the bottom.
  g.fillStyle = C.red; g.textAlign = 'center';
  for (let t = Math.ceil(tL / 10) * 10; t <= tR; t += 10) {
    const x = X(t, zBot);
    if (x > L + 8 && x < L + pw - 8) g.fillText(sctx?.fmtTemp ? sctx.fmtTemp(t) : `${t}°`, x, H - 6);
  }

  // Winds on the right: speed line (coloured) + arrow showing where it blows to.
  const wx0 = L + pw + 6, ww = R - 10;
  const inRange = prof.filter(q => q.z >= zBot && q.z <= zTop);
  const wmax = Math.max(30, ...inRange.map(q => (q.ws || 0) * 3.6));
  g.strokeStyle = C.line; g.lineWidth = 1; g.strokeRect(wx0, T, ww, ph);
  g.lineWidth = 2.4;
  let prev = null;
  prof.forEach(q => {
    if (q.ws == null || q.z > zTop + 1 || q.z < zBot - 1) { prev = null; return; }
    const x = wx0 + Math.min(1, q.ws * 3.6 / wmax) * ww, y = Y(q.z);
    if (prev) {
      g.strokeStyle = windColor((q.ws + (inRange.find(r => r.z === prev[2])?.ws ?? q.ws)) / 2);
      g.beginPath(); g.moveTo(prev[0], prev[1]); g.lineTo(x, y); g.stroke();
    }
    prev = [x, y, q.z];
  });
  prof.forEach(q => {
    if (q.ws == null || q.wd == null || q.z > zTop || q.z < zBot) return;
    const y = Y(q.z), cx = wx0 + 14;
    const a = (q.wd + 180) * Math.PI / 180;
    const dx = Math.sin(a) * 9, dy = -Math.cos(a) * 9;
    g.strokeStyle = C.text; g.fillStyle = C.text; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(cx - dx, y - dy); g.lineTo(cx + dx, y + dy); g.stroke();
    g.beginPath();
    g.moveTo(cx + dx, y + dy);
    g.lineTo(cx + dx - Math.sin(a - 0.5) * 5, y + dy + Math.cos(a - 0.5) * 5);
    g.lineTo(cx + dx - Math.sin(a + 0.5) * 5, y + dy + Math.cos(a + 0.5) * 5);
    g.closePath(); g.fill();
  });
  g.fillStyle = C.muted; g.textAlign = 'right';
  g.fillText(sctx?.fmtWindSpeed ? sctx.fmtWindSpeed(wmax) : `${Math.round(wmax)} km/h`, wx0 + ww, H - 6);

  // Draggable surface dot for the thermal trigger: drag sideways to explore,
  // release snaps to a preset when close, double-click resets to +2. It sits at
  // the ground, so it is only drawn while the ground is inside the view.
  if (cu && prof[0].z >= zBot && prof[0].z <= zTop) {
    const T0 = prof[0].t + trigger, hz = prof[0].z;
    const hx = Math.max(L + 8, Math.min(L + pw - 8, X(T0, hz))), hy = Y(hz);
    S.parcelHandle = { x: hx, y: hy, kx };
    g.strokeStyle = C.parcel; g.lineWidth = 1;
    g.beginPath(); g.moveTo(hx - 13, hy); g.lineTo(hx - 8, hy); g.moveTo(hx + 8, hy); g.lineTo(hx + 13, hy); g.stroke();
    g.beginPath(); g.arc(hx, hy, 5.5, 0, 2 * Math.PI);
    g.fillStyle = C.parcel; g.fill();
    g.lineWidth = 2; g.strokeStyle = C.panel; g.stroke();
    g.beginPath(); g.arc(hx, hy, 2, 0, 2 * Math.PI); g.fillStyle = C.panel; g.fill();
    {
      const s = `+${+trigger.toFixed(1)}°`;
      g.font = 'bold 10px system-ui, sans-serif'; g.textAlign = 'left';
      const tw = g.measureText(s).width;
      const tx = Math.min(L + pw - tw - 2, hx + 11);
      g.fillStyle = C.panel2; g.fillRect(tx - 2, hy - 16, tw + 4, 12);
      g.fillStyle = C.parcel; g.fillText(s, tx, hy - 6);
      g.font = '11px system-ui, sans-serif';
    }
  }

  // Pointer-height readout.
  if (S.hoverY != null && S.hoverY >= T && S.hoverY <= T + ph) {
    const y0 = S.hoverY;
    const z = zBot + (1 - (y0 - T) / ph) * (zTop - zBot);
    g.strokeStyle = 'rgba(237,244,248,.55)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(L, y0); g.lineTo(W - 4, y0); g.stroke();
    const t = interpAt(prof, z, 't'), d = interpAt(prof, z, 'd');
    const wind = interpWind(prof, z);
    let pt = null;
    if (cu && cu.path.length > 1) {
      const pth = cu.path;
      for (let k = 1; k < pth.length; k++) {
        if (pth[k].z >= z) {
          const a = pth[k - 1], b = pth[k];
          pt = a.t + (b.t - a.t) * ((z - a.z) / Math.max(1, b.z - a.z));
          break;
        }
        if (k === pth.length - 1) pt = pth[k].t;
      }
    }
    const fmtT = v => (sctx?.fmtTemp ? sctx.fmtTemp(v) : `${v.toFixed(1)}°`);
    const tags = [];
    if (t != null) tags.push({ x: X(t, z), c: C.red, s: fmtT(t) });
    if (d != null) tags.push({ x: X(d, z), c: C.dew, s: fmtT(d) });
    if (pt != null && t != null) tags.push({ x: X(pt, z), c: C.parcel, s: `${fmtT(pt)} (${pt >= t ? '+' : ''}${(pt - t).toFixed(1)})` });
    g.font = 'bold 11px system-ui, sans-serif'; g.textAlign = 'left';
    const box = (x, y, str, col) => {
      const w = g.measureText(str).width + 8;
      const cx = Math.max(L + 2, Math.min(L + pw - w - 2, x));
      g.fillStyle = C.panel2; g.fillRect(cx, y - 12, w, 15);
      g.strokeStyle = col; g.lineWidth = 1; g.strokeRect(cx + 0.5, y - 11.5, w - 1, 14);
      g.fillStyle = col; g.fillText(str, cx + 4, y - 1);
      return { x: cx, w };
    };
    tags.sort((a, b) => a.x - b.x);
    let lastEnd = -Infinity, row = 0;
    tags.forEach(tg => {
      const gx = Math.max(L, Math.min(L + pw, tg.x));
      g.fillStyle = tg.c;
      g.beginPath(); g.arc(gx, y0, 3.5, 0, 2 * Math.PI); g.fill();
      const w = g.measureText(tg.s).width + 8;
      let x = tg.x + 5;
      row = x < lastEnd + 4 ? row + 1 : 0;
      let y = y0 - 4 - row * 16;
      if (y - 12 < T + 2) y = y0 + 18;
      const placed = box(x, y, tg.s, tg.c);
      lastEnd = placed.x + placed.w;
      x = placed.x;
    });
    // Height tag at the left edge (inverted, like the status chips).
    const hs = fmtAlt(Math.round(z / 10) * 10);
    g.font = 'bold 11px system-ui, sans-serif';
    const hw = g.measureText(hs).width + 8;
    g.fillStyle = C.text;
    g.fillRect(0, y0 - 8, Math.max(hw, L - 2), 16);
    g.fillStyle = C.panel; g.textAlign = 'right';
    g.fillText(hs, Math.max(hw, L - 2) - 4, y0 + 4);
    // Wind tag in its column.
    if (wind && wind.ws != null) {
      const wsTxt = sctx?.fmtWindSpeed ? sctx.fmtWindSpeed(wind.ws * 3.6) : `${Math.round(wind.ws * 3.6)} km/h`;
      const s = wind.wd != null ? `${wsTxt} ${Math.round(wind.wd)}°` : wsTxt;
      g.font = 'bold 10px system-ui, sans-serif'; g.textAlign = 'right';
      const w2 = g.measureText(s).width + 6;
      g.fillStyle = C.panel2; g.fillRect(W - 4 - w2, y0 - 15, w2, 13);
      g.fillStyle = C.text; g.fillText(s, W - 7, y0 - 5);
    }
    g.textAlign = 'left'; g.font = '11px system-ui, sans-serif';
  }

  // Footer summary.
  const mName = (SKT_MODELS.find(m => m.id === S.model) || {}).label || S.model;
  const summary = (cu ? (cu.cu
    ? `Cumulus: base ${fmtAlt(Math.round(cu.base / 50) * 50)}, ${cu.capped ? 'over ' : ''}${fmtAlt(Math.max(0, Math.round((cu.top - cu.base) / 50) * 50))} deep${cu.top - cu.base >= 3000 ? ' (towering: thunderstorm risk)' : cu.top - cu.base >= 1500 ? ' (deep: strong lift, overdevelopment possible)' : cu.top - cu.base >= 500 ? ' (moderate)' : ' (flat, fair-weather)'}`
    : `Blue: thermals to ${fmtAlt(Math.round(cu.dryTop / 50) * 50)}${cu.capped ? '+' : ''}, no cumulus`) + ' · '
    : '') + `${mName} forecast`;
  if (note) {
    note.title = `Red: air temperature · blue: dew point · green: thermal leaving the ground ${+trigger.toFixed(1)} °C warmer than the air (drag the dot at the surface)`;
    note.textContent = summary;
  }
  if (S.a11yEl) {
    // Screen-reader mirror of the pointer readout (the canvas itself is opaque).
    const zHover = S.hoverY != null && S.hoverY >= T && S.hoverY <= T + ph
      ? zBot + (1 - (S.hoverY - T) / ph) * (zTop - zBot) : null;
    let text = `${summary} · thermal parcel +${+trigger.toFixed(1)}°`;
    if (zHover != null) {
      const bits = [`at ${fmtAlt(Math.round(zHover / 10) * 10)}`];
      const ht = interpAt(prof, zHover, 't'), hd = interpAt(prof, zHover, 'd'), hw = interpWind(prof, zHover);
      if (ht != null) bits.push(`air ${sctx?.fmtTemp ? sctx.fmtTemp(ht) : `${ht.toFixed(1)} °C`}`);
      if (hd != null) bits.push(`dew point ${sctx?.fmtTemp ? sctx.fmtTemp(hd) : `${hd.toFixed(1)} °C`}`);
      if (hw) bits.push(`wind ${sctx?.fmtWindSpeed ? sctx.fmtWindSpeed(hw.ws * 3.6) : `${Math.round(hw.ws * 3.6)} km/h`}${hw.wd != null ? ` from ${Math.round(hw.wd)}°` : ''}`);
      text = bits.join(', ');
    }
    if (S.a11yEl.textContent !== text) S.a11yEl.textContent = text;
  }
}


