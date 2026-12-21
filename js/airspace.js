// Airspace / hazards: OpenAir + GeoJSON model, saved-airspace store, 2D layer,
// class/altitude prefs and the Airspace settings UI. Extracted from app.js
// Dec 21 2026. initAirspace(ctx) receives getters for app state; 3D rendering
// lives in s3d-volumes.js and is driven through ctx.sync3DAirspace().

let ctx = null;

const AIRSPACE_STORAGE_KEY = 'ogn_custom_airspace_geojson';
const SAVED_AIRSPACES_STORAGE_KEY = 'ogn_saved_airspaces';
const AIRSPACE_PREFS_STORAGE_KEY = 'ogn_airspace_prefs';
let savedAirspaces = [];

function loadSavedAirspaces() {
try {
  const rawAirspaces = JSON.parse(localStorage.getItem(SAVED_AIRSPACES_STORAGE_KEY) || 'null');
  if (Array.isArray(rawAirspaces)) {
    savedAirspaces = rawAirspaces
      .filter(a => a && typeof a === 'object')
      .slice(0, 12)
      .map((a, i) => {
        const geojson = normalizeAirspaceGeoJson(a.geojson);
        if (!geojson) return null;
        return {
          id: typeof a.id === 'string' && a.id ? a.id : `as${i + 1}`,
          name: ctx.cleanName(a.name).slice(0, 32) || `Airspace ${i + 1}`,
          enabled: a.enabled !== false,
          geojson
        };
      })
      .filter(Boolean);
  } else {
    const legacy = localStorage.getItem(AIRSPACE_STORAGE_KEY);
    if (legacy) {
      const geojson = normalizeAirspaceGeoJson(JSON.parse(legacy));
      if (geojson) savedAirspaces.push({ id: 'as1', name: deriveAirspaceName(geojson, 'Imported airspace', 1), geojson });
      localStorage.removeItem(AIRSPACE_STORAGE_KEY);
    }
  }
} catch (e) {}
}

const AIRSPACE_CLASS_GROUPS = [
  { id: 'controlled', label: 'CTR/TMA/CTA', color: '#f5c451', classes: ['CTR','TMA','CTA','UTA','ATZ','MATZ','RMZ','TMZ'] },
  { id: 'restricted', label: 'Restricted/Danger/Prohibited', color: '#ef4444', classes: ['R','D','P','Q','W','GP','TRA','TSA','MTA','WARNING','ALERT','FIR','UIR','PROHIBITED','RESTRICTED','DANGER'] },
  { id: 'glider', label: 'Glider/Wave/Sport', color: '#c084fc', classes: ['WAVE','GLD','GLIDING','GSEC','SPORT'] },
  { id: 'other', label: 'Airway/FIS/Other', color: '#60a5fa', classes: ['AWY','FIS','FIS_SECTOR','A','B','C','E','F','G','OTHER'] }
];
const AIRSPACE_GROUP_BY_CLASS = (() => {
  const m = new Map();
  for (const g of AIRSPACE_CLASS_GROUPS) for (const c of g.classes) m.set(c.toUpperCase(), g.id);
  return m;
})();
const AIRSPACE_DEFAULT_PREFS = {
  mode3d: 'volumes', // 'flat' | 'volumes'
  fillOpacity: 0.12,
  outlineOpacity: 0.7,
  outlineWidth: 2,
  labels: 'select', // 'off'|'select'|'always'
  minAltM: 0,
  maxAltM: 3810, // FL125
  groups: { controlled: true, restricted: true, glider: true, other: true },
  classes: {} // per-class override: { 'TMA': true/false }
};
function loadAirspacePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(AIRSPACE_PREFS_STORAGE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { ...AIRSPACE_DEFAULT_PREFS, groups: { ...AIRSPACE_DEFAULT_PREFS.groups } };
    const groups = { ...AIRSPACE_DEFAULT_PREFS.groups };
    if (raw.groups && typeof raw.groups === 'object') {
      for (const k of Object.keys(groups)) if (typeof raw.groups[k] === 'boolean') groups[k] = raw.groups[k];
    }
    const classes = {};
    if (raw.classes && typeof raw.classes === 'object') {
      for (const [k,v] of Object.entries(raw.classes)) {
        const key = String(k).trim().toUpperCase();
        if (key && typeof v === 'boolean') classes[key] = v;
      }
    }
    return {
      mode3d: raw.mode3d === 'flat' ? 'flat' : 'volumes',
      fillOpacity: Number.isFinite(Number(raw.fillOpacity)) ? Math.max(0, Math.min(1, Number(raw.fillOpacity))) : AIRSPACE_DEFAULT_PREFS.fillOpacity,
      outlineOpacity: Number.isFinite(Number(raw.outlineOpacity)) ? Math.max(0, Math.min(1, Number(raw.outlineOpacity))) : AIRSPACE_DEFAULT_PREFS.outlineOpacity,
      outlineWidth: Number.isFinite(Number(raw.outlineWidth)) ? Math.max(0.5, Math.min(5, Number(raw.outlineWidth))) : AIRSPACE_DEFAULT_PREFS.outlineWidth,
      labels: ['off','select','always'].includes(raw.labels) ? raw.labels : AIRSPACE_DEFAULT_PREFS.labels,
      minAltM: Number.isFinite(Number(raw.minAltM)) ? Math.max(0, Math.min(20000, Number(raw.minAltM))) : AIRSPACE_DEFAULT_PREFS.minAltM,
      maxAltM: Number.isFinite(Number(raw.maxAltM)) ? Math.max(0, Math.min(30000, Number(raw.maxAltM))) : AIRSPACE_DEFAULT_PREFS.maxAltM,
      groups,
      classes
    };
  } catch (_) {
    return { ...AIRSPACE_DEFAULT_PREFS, groups: { ...AIRSPACE_DEFAULT_PREFS.groups } };
  }
}
let airspacePrefs = loadAirspacePrefs();
function saveAirspacePrefs() {
  try { localStorage.setItem(AIRSPACE_PREFS_STORAGE_KEY, JSON.stringify(airspacePrefs)); } catch (_) {}
}

function airspaceRawClass(props) {
  return String(props?.airspaceClass || props?.class || props?.category || props?.type || '').trim().toUpperCase();
}
function airspaceTypeRaw(props) {
  return String(props?.airspaceType || '').trim().toUpperCase();
}
function airspaceClassRaw(props) {
  const cls = airspaceRawClass(props);
  // Extended OpenAir 2.1: special-use areas carry AC UNC and the real type in AY
  if (!cls || cls === 'UNC' || cls === 'UNCLASSIFIED') {
    const t = airspaceTypeRaw(props);
    if (t) return t;
  }
  return cls;
}
function airspaceGroupId(props) {
  // Extended OpenAir 2.1: the AY type is authoritative when present
  // (AC UNC for special-use areas, and class D vs danger-area D is ambiguous)
  const t = airspaceTypeRaw(props);
  if (t && AIRSPACE_GROUP_BY_CLASS.has(t)) return AIRSPACE_GROUP_BY_CLASS.get(t);
  const ac = airspaceClassRaw(props);
  if (AIRSPACE_GROUP_BY_CLASS.has(ac)) return AIRSPACE_GROUP_BY_CLASS.get(ac);
  // heuristic
  if (/^(CTR|TMA|CTA|ATZ|RMZ|TMZ|MATZ)/.test(ac)) return 'controlled';
  if (/^(R|D|P|Q|W|GP|TRA|TSA|MTA|WARNING|ALERT|PROHIB|RESTRICT|DANGER)/.test(ac)) return 'restricted';
  if (/(WAVE|GLID|GSEC|SPORT)/.test(ac)) return 'glider';
  return 'other';
}
function airspaceGroupColor(groupId) {
  return AIRSPACE_CLASS_GROUPS.find(g => g.id === groupId)?.color || ctx.THEME().yellow;
}
function airspaceFeatureColor(props) {
  return airspaceGroupColor(airspaceGroupId(props));
}
function parseAirspaceAltToken(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!s) return null;
  if (s === 'GND' || s === 'SFC' || s === 'MSL' || s === '0') return { m: 0, ref: 'GND' };
  let m = s.match(/^FL\s*(\d+(?:\.\d+)?)$/);
  if (m) return { m: Number(m[1]) * 100 * 0.3048, ref: 'FL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*(FT|F)\s*(AMSL|MSL)?$/);
  if (m) return { m: Number(m[1]) * 0.3048, ref: 'MSL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*(FT|F)\s*AGL$/);
  if (m) return { m: Number(m[1]) * 0.3048, ref: 'AGL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*M\s*(AMSL|MSL)?$/);
  if (m) return { m: Number(m[1]), ref: 'MSL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*M\s*AGL$/);
  if (m) return { m: Number(m[1]), ref: 'AGL' };
  m = s.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return { m: Number(m[1]) * 0.3048, ref: 'MSL' }; // assume ft
  if (s.includes('GND') || s.includes('SFC')) return { m: 0, ref: 'GND' };
  return null;
}
function airspaceAltMeters(props, key, fallback) {
  const m = Number(props?.[key]);
  if (Number.isFinite(m)) return m;
  const ref = parseAirspaceAltToken(props?.[key === 'floorM' ? 'floor' : 'ceiling'] || props?.[key === 'floorM' ? 'lower' : 'upper']);
  return ref ? ref.m : fallback;
}
function airspaceClassEnabled(props) {
  const ac = airspaceClassRaw(props);
  if (ac && airspacePrefs.classes && Object.prototype.hasOwnProperty.call(airspacePrefs.classes, ac)) {
    return !!airspacePrefs.classes[ac];
  }
  const gid = airspaceGroupId(props);
  return airspacePrefs.groups[gid] !== false;
}
function airspaceFeatureVisible(props) {
  if (!airspaceClassEnabled(props)) return false;
  const floor = airspaceAltMeters(props, 'floorM', 0);
  const ceil = airspaceAltMeters(props, 'ceilingM', 3000);
  const minA = Math.min(airspacePrefs.minAltM, airspacePrefs.maxAltM);
  const maxA = Math.max(airspacePrefs.minAltM, airspacePrefs.maxAltM);
  return ceil >= minA && floor <= maxA;
}
function airspaceStyleFeature(f) {
  const props = f?.properties || {};
  const color = airspaceFeatureColor(props);
  const visible = airspaceFeatureVisible(props);
  return {
    color,
    weight: airspacePrefs.outlineWidth,
    opacity: visible ? airspacePrefs.outlineOpacity : 0,
    fillColor: color,
    fillOpacity: visible ? airspacePrefs.fillOpacity : 0,
    interactive: visible
  };
}
function airspacePopupHtml(props) {
  const p = props || {};
  const name = ctx.esc(p.name || p.title || 'Airspace');
  const rawCls = airspaceRawClass(p);
  const typ = airspaceTypeRaw(p);
  const cls = ctx.esc(airspaceClassRaw(p) || '—');
  const classTxt = typ && typ !== rawCls ? `${ctx.esc(rawCls || 'UNC')} · ${ctx.esc(typ)}` : cls;
  const floor = ctx.esc(p.floorLabel || p.floor || p.lower || 'GND');
  const ceil = ctx.esc(p.ceilingLabel || p.ceiling || p.upper || '—');
  return `<b>${name}</b><br><span style="color:var(--muted)">Class ${classTxt}</span><br>${floor} – ${ceil}`;
}

function airspaceFeaturesAtLatLng(latlng) {
  const hits = [];
  const seen = new Set();
  const lat = latlng.lat, lon = latlng.lng;
  airspaceLayer.eachLayer(l => {
    const gj = l.toGeoJSON?.();
    const f = gj?.type === 'Feature' ? gj : (gj?.features?.[0] || null);
    const p = f?.properties || l.feature?.properties || {};
    const name = p.name || p.title;
    if (!name) return;
    // simple point-in-bounds then point-in-polygon
    const bounds = l.getBounds?.();
    if (bounds && !bounds.contains(latlng)) return;
    let inside = false;
    try {
      const geom = f?.geometry || l.feature?.geometry;
      const polys = geom?.type === 'Polygon' ? [geom.coordinates] : geom?.type === 'MultiPolygon' ? geom.coordinates : [];
      for (const poly of polys) {
        const ring = poly?.[0];
        if (!Array.isArray(ring)) continue;
        // ray casting
        let x = lon, y = lat, inPoly = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
          const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
          if (intersect) inPoly = !inPoly;
        }
        if (inPoly) { inside = true; break; }
      }
    } catch (_) {}
    if (!inside) return;
    const k = `${name}|${airspaceClassRaw(p)}|${p.floorLabel||p.floorM||''}|${p.ceilingLabel||p.ceilingM||''}`;
    if (seen.has(k)) return;
    seen.add(k);
    hits.push(p);
  });
  return hits;
}

const airspaceLayer = L.geoJSON(null, {
  style: airspaceStyleFeature,
  onEachFeature: (f, l) => {
    l.on('click', (e) => {
      L.DomEvent.stopPropagation(e.originalEvent || e);
      const hits = airspaceFeaturesAtLatLng(e.latlng);
      const list = hits.length ? hits : [f.properties || {}];
      const show = list.slice(0, 6);
      const html = show.map(airspacePopupHtml).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">') +
        (list.length > show.length ? `<div style="color:var(--muted);font-size:11px">+${list.length - show.length} more</div>` : '');
      L.popup({ ...ctx.POPUP_OPTIONS() }).setLatLng(e.latlng).setContent(html).openOn(ctx.map());
    });
  }
});

function airspaceFilteredGeoJSON() {
  const gj = airspaceLayer.toGeoJSON();
  const features = Array.isArray(gj?.features) ? gj.features : [];
  const out = [];
  for (const f of features) {
    if (!f || f.type !== 'Feature' || !f.geometry) continue;
    const props = { ...(f.properties || {}) };
    const gid = airspaceGroupId(props);
    props.__gid = gid;
    props.__color = airspaceGroupColor(gid);
    const floorM = airspaceAltMeters(props, 'floorM', 0);
    const ceilM = airspaceAltMeters(props, 'ceilingM', 60000);
    props.__floorM = floorM;
    props.__ceilM = ceilM;
    const vis = airspaceFeatureVisible(props);
    props.__visible = vis ? 1 : 0;
    if (!vis) continue;
    out.push({ type: 'Feature', properties: props, geometry: f.geometry });
  }
  return { type: 'FeatureCollection', features: out };
}

function parseOpenAirToGeoJson(text) {
  const features = [];
  let name = 'Airspace', cls = '', type = '', floor = null, ceiling = null, floorLabel = '', ceilingLabel = '', coords = [];
  const flush = () => {
    if (coords.length >= 3) {
      const ring = coords.slice();
      const first = ring[0], last = ring[ring.length - 1];
      if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      const props = { name, airspaceClass: cls };
      if (type) props.airspaceType = type;
      if (floorLabel) props.floorLabel = floorLabel;
      if (ceilingLabel) props.ceilingLabel = ceilingLabel;
      if (floor) { props.floorM = floor.m; props.floorRef = floor.ref; if (!props.floorLabel) props.floorLabel = floorLabel || ''; }
      if (ceiling) { props.ceilingM = ceiling.m; props.ceilingRef = ceiling.ref; if (!props.ceilingLabel) props.ceilingLabel = ceilingLabel || ''; }
      features.push({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } });
    }
    coords = [];
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('*')) continue;
    if (line.startsWith('AC ')) {
      flush();
      cls = line.slice(3).trim().toUpperCase();
      name = cls || 'Airspace';
      type = '';
      floor = null; ceiling = null; floorLabel = ''; ceilingLabel = '';
    }
    else if (line.startsWith('AY ')) { type = line.slice(3).trim().toUpperCase(); }
    else if (line.startsWith('AN ')) { name = line.slice(3).trim() || name; }
    else if (line.startsWith('AL ')) { floorLabel = line.slice(3).trim(); floor = parseAirspaceAltToken(floorLabel); }
    else if (line.startsWith('AH ')) { ceilingLabel = line.slice(3).trim(); ceiling = parseAirspaceAltToken(ceilingLabel); }
    else if (line.startsWith('DP ')) {
      // Official OpenAir notations are DMS (DD:MM:SS) and DDM (DD:MM.mmm);
      // decimal degrees (DD.dddd) is a widespread de-facto variant — accept all three.
      const dms = line.match(/DP\s+(\d+):(\d+):(\d+(?:\.\d+)?)\s*([NS])\s+(\d+):(\d+):(\d+(?:\.\d+)?)\s*([EW])/i);
      const ddm = !dms && line.match(/DP\s+(\d+):(\d+(?:\.\d+)?)\s*([NS])\s+(\d+):(\d+(?:\.\d+)?)\s*([EW])/i);
      const dec = !dms && !ddm && line.match(/DP\s+([+-]?\d+(?:\.\d+)?)\s*([NS])?\s+([+-]?\d+(?:\.\d+)?)\s*([EW])?/i);
      if (dms) {
        let lat = +dms[1] + +dms[2] / 60 + +dms[3] / 3600; if (dms[4].toUpperCase() === 'S') lat = -lat;
        let lon = +dms[5] + +dms[6] / 60 + +dms[7] / 3600; if (dms[8].toUpperCase() === 'W') lon = -lon;
        coords.push([lon, lat]);
      } else if (ddm) {
        let lat = +ddm[1] + +ddm[2] / 60; if (ddm[3].toUpperCase() === 'S') lat = -lat;
        let lon = +ddm[4] + +ddm[5] / 60; if (ddm[6].toUpperCase() === 'W') lon = -lon;
        coords.push([lon, lat]);
      } else if (dec) {
        let lat = +dec[1], lon = +dec[3];
        if (dec[2]) lat = Math.abs(lat) * (dec[2].toUpperCase() === 'S' ? -1 : 1);
        if (dec[4]) lon = Math.abs(lon) * (dec[4].toUpperCase() === 'W' ? -1 : 1);
        coords.push([lon, lat]);
      }
    }
  }
  flush();
  return { type: 'FeatureCollection', features };
}

function normalizeAirspaceGeoJson(gj) {
  if (!gj || typeof gj !== 'object') return null;
  if (gj.type === 'FeatureCollection' && Array.isArray(gj.features)) {
    const features = gj.features.filter(f => f && f.type === 'Feature' && f.geometry);
    return features.length ? { type: 'FeatureCollection', features } : null;
  }
  if (gj.type === 'Feature' && gj.geometry) {
    return { type: 'FeatureCollection', features: [gj] };
  }
  if (typeof gj.type === 'string' && gj.coordinates) {
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: gj.properties || {}, geometry: gj }] };
  }
  return null;
}

function deriveAirspaceName(gj, fileName, index) {
  const first = gj && gj.features && gj.features[0];
  const props = first && first.properties ? first.properties : {};
  return ctx.cleanName(props.name || props.title) ||
    ctx.cleanName(String(fileName || '').replace(/\.(geojson|json|txt)$/i, '')) ||
    `Airspace ${index}`;
}

function saveSavedAirspaces() {
  try {
    localStorage.setItem(SAVED_AIRSPACES_STORAGE_KEY, JSON.stringify(savedAirspaces.filter(a => !a.transient)));
    return true;
  } catch (e) {
    return false;
  }
}

function airspaceVisibleFeatureCollection(geojson) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const out = [];
  for (const f of features) {
    if (!f || f.type !== 'Feature' || !f.geometry) continue;
    if (!airspaceFeatureVisible(f.properties || {})) continue;
    out.push(f);
  }
  return { type: 'FeatureCollection', features: out };
}

function renderAirspaceLayer(opts = {}) {
  ctx.bumpS3dAirspaceDataVersion();
  airspaceLayer.clearLayers();
  const enabledEntries = savedAirspaces.filter(a => a && a.enabled !== false);
  for (const entry of enabledEntries) airspaceLayer.addData(airspaceVisibleFeatureCollection(entry.geojson));
  ctx.sync3DAirspace();
  const autoAdd = opts.autoAdd !== undefined ? !!opts.autoAdd : ctx.map().hasLayer(airspaceLayer);
  if (autoAdd && enabledEntries.length && !ctx.map().hasLayer(airspaceLayer)) airspaceLayer.addTo(ctx.map());
  syncClearAirspaceButton();
  renderAirspaceClassList();
  if (opts.autoAdd && enabledEntries.length && airspaceLayer.getLayers().length === 0) {
    ctx.showToast('Airspace loaded but hidden by current class/altitude filters', 3000);
  }
}

function renderSavedAirspaces() {
  const list = ctx.$('savedAirspaceList');
  if (!list) return;
  if (!savedAirspaces.length) {
    list.innerHTML = '<span class="airspace-empty">No saved airspaces</span>';
    return;
  }
  list.innerHTML = savedAirspaces.map(a =>
    `<span class="bookmark-item airspace-item${a.enabled === false ? ' is-disabled' : ''}">` +
    `<input type="checkbox" class="airspace-toggle" data-airspace-toggle="${ctx.esc(a.id)}" ${a.enabled !== false ? 'checked' : ''} title="${a.enabled !== false ? 'Hide' : 'Show'} ${ctx.esc(a.name)}" aria-label="Toggle ${ctx.esc(a.name)}">` +
    `<button type="button" class="bookmark-pill" data-airspace="${ctx.esc(a.id)}" title="Show ${ctx.esc(a.name)}">${ctx.esc(a.name)}</button>` +
    `<button type="button" class="bookmark-delete icon-close" data-airspace-delete="${ctx.esc(a.id)}" title="Delete ${ctx.esc(a.name)}" aria-label="Delete ${ctx.esc(a.name)}">×</button>` +
    `</span>`
  ).join('');
}


function bindSavedAirspaceList() {
ctx.$('savedAirspaceList').addEventListener('click', e => {
  const toggle = e.target.closest('[data-airspace-toggle]');
  if (toggle) {
    e.stopPropagation();
    const entry = savedAirspaces.find(a => a.id === toggle.dataset.airspaceToggle);
    if (!entry) return;
    entry.enabled = !toggle.checked ? false : !!toggle.checked;
    saveSavedAirspaces();
    renderSavedAirspaces();
    renderAirspaceLayer();
    return;
  }
  const del = e.target.closest('[data-airspace-delete]');
  if (del) {
    e.stopPropagation();
    const entry = savedAirspaces.find(a => a.id === del.dataset.airspaceDelete);
    savedAirspaces = savedAirspaces.filter(a => a.id !== del.dataset.airspaceDelete);
    saveSavedAirspaces();
    renderSavedAirspaces();
    renderAirspaceLayer();
    if (entry) ctx.showToast(`Removed airspace "${entry.name}"`, 2200);
    return;
  }
  const pill = e.target.closest('[data-airspace]');
  if (!pill) return;
  e.stopPropagation();
  const entry = savedAirspaces.find(a => a.id === pill.dataset.airspace);
  if (!entry) return;
  if (entry.enabled === false) { entry.enabled = true; saveSavedAirspaces(); renderSavedAirspaces(); }
  renderAirspaceLayer({ autoAdd: true });
  const layerBounds = L.geoJSON(entry.geojson).getBounds();
  if (layerBounds.isValid()) ctx.map().fitBounds(layerBounds.pad(0.15), { maxZoom: 13 });
  ctx.showToast(`Showing "${entry.name}"`, 2200);
});
}


function syncAirspaceSettingsUI() {
  const flat = document.getElementById('airspaceModeFlat');
  const vol = document.getElementById('airspaceModeVolumes');
  if (flat) { flat.classList.toggle('active', airspacePrefs.mode3d === 'flat'); flat.setAttribute('aria-pressed', String(airspacePrefs.mode3d === 'flat')); }
  if (vol) { vol.classList.toggle('active', airspacePrefs.mode3d !== 'flat'); vol.setAttribute('aria-pressed', String(airspacePrefs.mode3d !== 'flat')); }
  const op = document.getElementById('airspaceOpacity');
  if (op) op.value = String(Math.round((airspacePrefs.fillOpacity || 0.12) * 100));
  const maxAlt = document.getElementById('airspaceMaxAlt');
  const maxAltM = airspacePrefs.maxAltM || 3810;
  const maxAltVal = document.getElementById('airspaceMaxAltVal');
  if (maxAltM >= 95000) {
    if (maxAlt) maxAlt.value = '305';
    if (maxAltVal) maxAltVal.textContent = 'All';
  } else {
    const maxVal = Math.round(maxAltM / 0.3048 / 100);
    const clamped = Math.max(50, Math.min(300, maxVal));
    if (maxAlt) maxAlt.value = String(clamped);
    if (maxAltVal) maxAltVal.textContent = String(clamped);
  }
  const g = airspacePrefs.groups || {};
  const setC = (id, key) => { const el = document.getElementById(id); if (el) el.checked = g[key] !== false; };
  setC('asClassControlled', 'controlled');
  setC('asClassRestricted', 'restricted');
  setC('asClassGlider', 'glider');
  setC('asClassOther', 'other');
  renderAirspaceClassList();
}
function getLoadedAirspaceClasses() {
  const set = new Set();
  for (const entry of savedAirspaces || []) {
    const features = Array.isArray(entry?.geojson?.features) ? entry.geojson.features : [];
    for (const f of features) {
      const ac = airspaceClassRaw(f?.properties || {});
      if (ac) set.add(ac);
    }
  }
  for (const k of Object.keys(airspacePrefs.classes || {})) if (k) set.add(k.toUpperCase());
  return [...set].sort((a,b) => a.localeCompare(b));
}
function renderAirspaceClassList() {
  const list = document.getElementById('airspaceClassList');
  if (!list) return;
  const classes = getLoadedAirspaceClasses();
  if (!classes.length) {
    list.innerHTML = '<span class="airspace-empty">No classes loaded</span>';
    return;
  }
  list.innerHTML = classes.map(ac => {
    const enabled = airspaceClassEnabled({ airspaceClass: ac });
    const gid = airspaceGroupId({ airspaceClass: ac });
    const color = airspaceGroupColor(gid);
    return `<label title="${ctx.esc(gid)}"><input type="checkbox" data-as-class="${ctx.esc(ac)}" ${enabled ? 'checked' : ''}><span style="color:${ctx.esc(color)}">●</span> ${ctx.esc(ac)}</label>`;
  }).join('');
}
function refreshAirspaceDisplay() {
  renderAirspaceLayer();
  renderAirspaceClassList();
}

function initAirspaceSettingsUI() {
  syncAirspaceSettingsUI();
  document.getElementById('airspaceModeFlat')?.addEventListener('click', () => {
    airspacePrefs.mode3d = 'flat'; saveAirspacePrefs(); syncAirspaceSettingsUI(); refreshAirspaceDisplay();
  });
  document.getElementById('airspaceModeVolumes')?.addEventListener('click', () => {
    airspacePrefs.mode3d = 'volumes'; saveAirspacePrefs(); syncAirspaceSettingsUI(); refreshAirspaceDisplay();
  });
  let airspaceRefreshTimer = null;
  const scheduleAirspaceRefresh = (ms = 150) => { clearTimeout(airspaceRefreshTimer); airspaceRefreshTimer = setTimeout(() => { airspaceRefreshTimer = null; refreshAirspaceDisplay(); }, ms); };
  const applyAirspaceOpacityLive = () => {
    const baseAlpha = Math.max(0.02, Math.min(1, Number(airspacePrefs.fillOpacity) || 0.12));
    const g = ctx.s3dArrowLayer()?.airspaceGroup;
    if (g && airspacePrefs.mode3d !== 'flat') {
      for (const c of g.children) {
        const m = c.material; if (!m) continue;
        const kind = c.userData?.airspaceKind;
        if (kind === 'cap') m.opacity = baseAlpha;
        else if (kind === 'wall') m.opacity = baseAlpha * (0.7 + 0.3 * baseAlpha);
      }
    }
    try { if (ctx.map3d()?.getLayer('ogn-3d-airspace-fill')) ctx.map3d().setPaintProperty('ogn-3d-airspace-fill', 'fill-opacity', Math.max(0, airspacePrefs.fillOpacity)); } catch(_) {}
  };
  document.getElementById('airspaceOpacity')?.addEventListener('input', e => {
    airspacePrefs.fillOpacity = Math.max(0, Math.min(1, Number(e.target.value) / 100));
    saveAirspacePrefs(); applyAirspaceOpacityLive();
  });
  document.getElementById('airspaceMaxAlt')?.addEventListener('input', e => {
    const raw = Math.max(50, Math.min(305, Number(e.target.value) || 125));
    const v = document.getElementById('airspaceMaxAltVal');
    if (raw >= 305) {
      airspacePrefs.maxAltM = 999999;
      if (v) v.textContent = 'All';
    } else {
      airspacePrefs.maxAltM = raw * 100 * 0.3048;
      if (v) v.textContent = String(raw);
    }
    saveAirspacePrefs(); scheduleAirspaceRefresh(180);
  });
  const bindG = (id, key) => document.getElementById(id)?.addEventListener('change', e => {
    airspacePrefs.groups[key] = !!e.target.checked;
    // clear per-class overrides in this group so group toggle takes effect
    for (const ac of Object.keys(airspacePrefs.classes || {})) {
      if (airspaceGroupId({ airspaceClass: ac }) === key) delete airspacePrefs.classes[ac];
    }
    saveAirspacePrefs(); syncAirspaceSettingsUI(); refreshAirspaceDisplay();
  });
  bindG('asClassControlled','controlled'); bindG('asClassRestricted','restricted'); bindG('asClassGlider','glider'); bindG('asClassOther','other');
  document.getElementById('airspaceClassList')?.addEventListener('change', e => {
    const cb = e.target.closest('[data-as-class]');
    if (!cb) return;
    const ac = String(cb.dataset.asClass || '').toUpperCase();
    if (!ac) return;
    airspacePrefs.classes[ac] = !!cb.checked;
    saveAirspacePrefs(); refreshAirspaceDisplay();
  });
}

// Legacy name retained for harness compatibility; now refreshes the saved-airspaces list.
function syncClearAirspaceButton() {
  renderSavedAirspaces();
}


function bindAirspaceImportUi() {
ctx.$('btnAirspace').addEventListener('click', () => ctx.$('airspaceFile').click());
// N7: refuse oversized airspace files before reading them into memory — the
// UK's full OpenAir set is ~1.3 MB, so 16 MB is generous headroom.
const AIRSPACE_IMPORT_MAX_BYTES = 16 * 1024 * 1024;
ctx.$('airspaceFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > AIRSPACE_IMPORT_MAX_BYTES) {
    ctx.showToast(`"${file.name}" is too large to load (over ${AIRSPACE_IMPORT_MAX_BYTES >> 20} MB)`, 3200);
    e.target.value = '';
    return;
  }
  const text = await file.text();
  try {
    const gj = file.name.toLowerCase().endsWith('.txt') ? parseOpenAirToGeoJson(text) : JSON.parse(text);
    const geojson = normalizeAirspaceGeoJson(gj);
    if (!geojson) throw new Error('empty airspace');
    const name = deriveAirspaceName(geojson, file.name, savedAirspaces.length + 1);
    const transient = JSON.stringify(geojson).length >= 1_500_000;
    savedAirspaces.push({
      id: (globalThis.crypto && typeof crypto.randomUUID === 'function') ? crypto.randomUUID() : `as${Date.now()}`,
      name,
      geojson,
      transient
    });
    const saved = saveSavedAirspaces();
    renderSavedAirspaces();
    renderAirspaceLayer({ autoAdd: true });
    if (transient || !saved) ctx.showToast('Airspace loaded (too large to save across reloads)', 3200);
    else ctx.showToast(`Saved airspace "${name}"`, 2600);
  } catch (err) {
    ctx.showToast('Could not parse airspace file. Please use valid GeoJSON or OpenAir (.txt).', 3200);
  }
  e.target.value = '';
});
}

export function initAirspace(c) {
  ctx = c;
  bindSavedAirspaceList();
  bindAirspaceImportUi();
  initAirspaceSettingsUI();
  loadSavedAirspaces();
  // Restore saved airspaces/hazards without asking the user again.
  if (savedAirspaces.length) {
    renderSavedAirspaces();
    renderAirspaceLayer({ autoAdd: false });
  }
  syncClearAirspaceButton();
}

export { AIRSPACE_CLASS_GROUPS, AIRSPACE_DEFAULT_PREFS, AIRSPACE_GROUP_BY_CLASS, AIRSPACE_PREFS_STORAGE_KEY, AIRSPACE_STORAGE_KEY, SAVED_AIRSPACES_STORAGE_KEY, airspaceFilteredGeoJSON, airspacePopupHtml, airspaceFeatureColor, airspaceClassRaw, airspaceFeaturesAtLatLng, airspaceAltMeters, airspaceFeatureVisible, parseAirspaceAltToken, savedAirspaces, airspacePrefs, airspaceLayer, parseOpenAirToGeoJson, normalizeAirspaceGeoJson, deriveAirspaceName, renderAirspaceLayer, renderSavedAirspaces, syncAirspaceSettingsUI, renderAirspaceClassList, refreshAirspaceDisplay, initAirspaceSettingsUI, syncClearAirspaceButton, airspaceGroupId, airspaceGroupColor, airspaceClassEnabled, airspaceStyleFeature, airspaceVisibleFeatureCollection, getLoadedAirspaceClasses, saveSavedAirspaces, loadAirspacePrefs, saveAirspacePrefs };
