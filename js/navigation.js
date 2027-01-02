// Navigation: revealing an aircraft on the map and the URL hash round-trip
// (loading a #lat,lon,zoom replay link and writing it back). Extracted from app.js
// Dec 21 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

const SHARE_OPTS_KEY = 'ogn_share_opts';
const SHARE_DEFAULTS = { position: true, aircraft: true, replay: true, cine: true, layers: true, track: true, radio: true, comp: true, types: true, settings: false, groups: false }; // groups opt-in: rosters never ride a short link unasked
// Stable overlay key order for compact encoding (must match app OVERLAY_KEYS).
const SHARE_OVERLAY_KEYS = ['atmosphere', 'thermals1h', 'thermals', 'coverage', 'windAloft', 'windFlow', 'airspace', 'task', 'satelliteLabels', 'clouds', 'radar', 'profile', 'trackProfile', 'radio'];
const SHARE_BASES = ['terrain', 'satellite', 'osm'];

function b64uEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function b64uDecode(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function normalizeShareOptions(opts) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const out = {};
  for (const k of Object.keys(SHARE_DEFAULTS)) out[k] = typeof o[k] === 'boolean' ? o[k] : SHARE_DEFAULTS[k];
  return out;
}
function loadShareOptions() {
  try {
    const raw = JSON.parse(localStorage.getItem(SHARE_OPTS_KEY) || 'null');
    return normalizeShareOptions(raw);
  } catch (_) {
    return { ...SHARE_DEFAULTS };
  }
}
function saveShareOptions(opts) {
  const clean = normalizeShareOptions(opts);
  try { localStorage.setItem(SHARE_OPTS_KEY, JSON.stringify(clean)); } catch (_) {}
  return clean;
}

// Settings block to put on the wire: the full block when "App settings" is
// on, otherwise just the aircraft-type filter (tps) when its separate option
// is on; null when neither belongs in the link.
function shareSettingsToEncode(s, o) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  if (o.settings) return Object.keys(s).length ? s : null;
  if (o.types && Array.isArray(s.tps)) return { tps: s.tps };
  return null;
}

function encodeShareState(state, opts) {
  const o = normalizeShareOptions(opts);
  const s = state || {};
  const d = { v: 1 };
  if (o.position) {
    if (Number.isFinite(s.lat) && Number.isFinite(s.lon)) {
      d.la = +Number(s.lat).toFixed(5);
      d.ln = +Number(s.lon).toFixed(5);
    }
    if (Number.isFinite(s.zoom)) d.z = Math.max(1, Math.min(18, Math.round(s.zoom)));
    if (s.view) d.vw = String(s.view);
  }
  if (o.aircraft && s.addr) d.a = String(s.addr);
  if (o.replay && s.replay && (Number.isFinite(s.replay.ts) || s.replay.comp)) {
    const rp = { };
    if (Number.isFinite(s.replay.ts) && s.replay.ts > 0) rp.t = Math.floor(s.replay.ts); // seconds
    if (Number.isFinite(s.replay.range)) rp.r = Math.max(0, Math.round(s.replay.range));
    if (s.replay.cam === 'cc' || s.replay.cam === 'fpv') rp.c = s.replay.cam;
    if (s.replay.comp) rp.i = String(s.replay.comp);
    if (Number.isFinite(s.replay.speed) && s.replay.speed > 0) rp.s = +Number(s.replay.speed).toFixed(3);
    if (Object.keys(rp).length) d.rp = rp;
  }
  if (o.cine && s.cine && s.cine.on) {
    d.cn = { on: 1 };
    if (s.cine.shot) d.cn.sh = String(s.cine.shot);
  }
  if (o.layers && s.layers) {
    const ly = {};
    if (s.layers.base && SHARE_BASES.includes(s.layers.base)) ly.b = s.layers.base;
    if (Array.isArray(s.layers.overlays)) {
      const set = new Set(s.layers.overlays.filter(k => SHARE_OVERLAY_KEYS.includes(k)));
      // store as bitmask string in base36 for compactness
      let mask = 0n;
      SHARE_OVERLAY_KEYS.forEach((k, i) => { if (set.has(k)) mask |= (1n << BigInt(i)); });
      ly.o = mask.toString(36);
    }
    if (Object.keys(ly).length) d.ly = ly;
  }
  if (o.track && s.track && typeof s.track === 'object') {
    const tr = {};
    if (typeof s.track.visible === 'boolean') tr.v = s.track.visible ? 1 : 0;
    if (typeof s.track.vario === 'boolean') tr.m = s.track.vario ? 1 : 0;
    if (s.track.window != null && s.track.window !== '') tr.w = String(s.track.window);
    if (Object.keys(tr).length) d.tr = tr;
  }
  if (o.comp && s.comp && typeof s.comp === 'object') {
    if (s.comp.id) d.ac = String(s.comp.id);
  }
  if (o.radio && s.radio && s.radio.uuid && s.radio.playing) {
    d.rd = { u: String(s.radio.uuid), p: 1 };
    if (s.radio.name) d.rd.n = String(s.radio.name).slice(0, 120);
    if (s.radio.url) d.rd.l = String(s.radio.url).slice(0, 500);
  }
  const stBlock = shareSettingsToEncode(s.settings, o);
  if (stBlock) d.st = stBlock;
  return '#s=' + b64uEncode(JSON.stringify(d));
}

function decodeShareState(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  if (!raw.startsWith('s=')) return null;
  try {
    const obj = JSON.parse(b64uDecode(raw.slice(2)));
    if (!obj || typeof obj !== 'object' || obj.v !== 1) return null;
    const out = { v: 1 };
    if (Number.isFinite(obj.la) && Number.isFinite(obj.ln)) { out.lat = Number(obj.la); out.lon = Number(obj.ln); }
    if (Number.isFinite(obj.z)) out.zoom = Math.max(1, Math.min(18, Math.round(Number(obj.z))));
    if (typeof obj.vw === 'string' && obj.vw) out.view = obj.vw;
    if (typeof obj.a === 'string' && obj.a) out.addr = obj.a;
    if (obj.rp && typeof obj.rp === 'object') {
      const rp = {};
      if (Number.isFinite(obj.rp.t) && obj.rp.t > 0) rp.ts = Math.floor(Number(obj.rp.t));
      if (Number.isFinite(obj.rp.r)) rp.range = Math.max(0, Math.round(Number(obj.rp.r)));
      if (obj.rp.c === 'cc' || obj.rp.c === 'fpv') rp.cam = obj.rp.c;
      if (typeof obj.rp.i === 'string' && obj.rp.i) rp.comp = obj.rp.i;
      if (Number.isFinite(obj.rp.s) && obj.rp.s > 0) rp.speed = Number(obj.rp.s);
      if (Object.keys(rp).length) out.replay = rp;
    }
    if (obj.cn && typeof obj.cn === 'object' && obj.cn.on) {
      out.cine = { on: true };
      if (typeof obj.cn.sh === 'string' && obj.cn.sh) out.cine.shot = obj.cn.sh;
    }
    if (obj.ly && typeof obj.ly === 'object') {
      const ly = {};
      if (typeof obj.ly.b === 'string' && SHARE_BASES.includes(obj.ly.b)) ly.base = obj.ly.b;
      if (typeof obj.ly.o === 'string') {
        try {
          const mask = BigInt('0x0'); // placeholder
        } catch (_) {}
        try {
          const mask = parseBigInt36(String(obj.ly.o));
          ly.overlays = SHARE_OVERLAY_KEYS.filter((k, i) => (mask & (1n << BigInt(i))) !== 0n);
        } catch (_) { ly.overlays = []; }
      } else if (Array.isArray(obj.ly.o)) {
        ly.overlays = obj.ly.o.filter(k => SHARE_OVERLAY_KEYS.includes(String(k))).map(String);
      }
      if (Object.keys(ly).length) out.layers = ly;
    }
    if (obj.tr && typeof obj.tr === 'object') {
      const tr = {};
      if (obj.tr.v === 1 || obj.tr.v === 0) tr.visible = obj.tr.v === 1;
      if (obj.tr.m === 1 || obj.tr.m === 0) tr.vario = obj.tr.m === 1;
      if (typeof obj.tr.w === 'string' || typeof obj.tr.w === 'number') tr.window = String(obj.tr.w);
      if (Object.keys(tr).length) out.track = tr;
    }
    if (typeof obj.ac === 'string' && obj.ac) {
      out.comp = { id: obj.ac };
    }
    if (obj.rd && typeof obj.rd === 'object' && typeof obj.rd.u === 'string' && obj.rd.u) {
      out.radio = { uuid: obj.rd.u, playing: !!obj.rd.p };
      if (typeof obj.rd.n === 'string') out.radio.name = obj.rd.n;
      if (typeof obj.rd.l === 'string') out.radio.url = obj.rd.l;
    }
    if (obj.st && typeof obj.st === 'object' && !Array.isArray(obj.st)) out.settings = obj.st;
    return out;
  } catch (_) {
    return null;
  }
}

function parseBigInt36(s) {
  const str = String(s || '0').toLowerCase();
  let n = 0n;
  const digits = '0123456789abcdefghijklmnopqrstuvwxyz';
  for (const ch of str) {
    const v = BigInt(digits.indexOf(ch));
    if (v < 0n) break;
    n = n * 36n + v;
  }
  return n;
}


async function loadHashAircraft(id) {
  const requestedId = ctx.canonicalAddress(id);
  if (!requestedId) return;
  if (ctx.isBircomAddress(requestedId)) {
    const activateBircom = () => {
      if (!ctx.markers().has(requestedId) && !ctx.findAircraftByAddress(requestedId)) return false;
      if (ctx.pendingHashSelect === requestedId) ctx.pendingHashSelect = null;
      if (ctx.hashSelectAddress === requestedId) ctx.hashSelectAddress = null;
      if (!ctx.selectedTracks().has(requestedId)) ctx.toggleSelection(requestedId, false);
      ctx.revealMapForListAction();
      openAircraftOnMap(requestedId);
      return true;
    };
    if (activateBircom()) return;
    // Bircom nodes may still be loading on startup; keep hash pending and retry.
    ctx.fetchBircomNodes(true).catch(() => {});
    setTimeout(() => {
      if ((ctx.pendingHashSelect === requestedId || ctx.hashSelectAddress === requestedId)
          && !ctx.markers().has(requestedId) && !ctx.findAircraftByAddress(requestedId)) {
        ctx.showHashLookupMessage('Bircom station not available');
      }
    }, 8000);
    return;
  }
  try {
    // Live data may not have been pulled yet (boot / hash open): the live
    // poll runs after this lookup in the boot sequence, so markers() is empty
    // and a currently-flying aircraft would fall through to the last-known
    // fallback, which can be stale/empty for live aircraft. Pull live data
    // now so such aircraft are focused from the live list (no toast).
    if (!ctx.markers().has(ctx.canonicalAddress(requestedId))) {
      try { await ctx.fetchLive(true); } catch (_) {}
    }

    // If the live poll just landed this aircraft, focus it directly and skip
    // the last-known fallback entirely. requestedId is already canonical;
    // still honour the pending guard so a newer navigation during the await
    // is not overridden by this (now stale) lookup.
    if (ctx.markers().has(requestedId)) {
      const stillPending = ctx.pendingHashSelect === requestedId || ctx.hashSelectAddress === requestedId;
      if (!stillPending) return;
      if (ctx.pendingHashSelect === requestedId) ctx.pendingHashSelect = null;
      if (!ctx.selectedTracks().has(requestedId)) ctx.toggleSelection(requestedId, false);
      ctx.revealMapForListAction();
      openAircraftOnMap(requestedId, null, null, true, true);
      return;
    }

    const res = await ctx.proxyFetch(`ogn-proxy.php?info=1&id=${encodeURIComponent(requestedId)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const canonicalId = ctx.canonicalAddress(data.id || requestedId);

    // Old shared links may carry a relay alias; rewrite them to the stable hex.
    if (ctx.pendingHashSelect === requestedId) ctx.pendingHashSelect = canonicalId;
    if (ctx.hashSelectAddress === requestedId) ctx.hashSelectAddress = canonicalId;

    const activateLive = () => {
      if (ctx.pendingHashSelect !== canonicalId) return false;
      ctx.pendingHashSelect = null;
      if (!ctx.selectedTracks().has(canonicalId)) ctx.toggleSelection(canonicalId, false);
      ctx.revealMapForListAction();
      openAircraftOnMap(canonicalId);
      return true;
    };

    // Live data may have arrived while this lookup was in flight.
    if (ctx.markers().has(canonicalId)) {
      activateLive();
      return;
    }

    if (!data.found) {
      ctx.showHashLookupMessage('Aircraft not seen in last 24 hours');
      return;
    }

    const tsMs = (Number(data.timestamp) || 0) * 1000;
    if (!Number.isFinite(tsMs) || !data.raw) {
      // The aircraft may be live but the last-known row incomplete; retry
      // the live poll once before reporting failure.
      try { await ctx.fetchLive(true); } catch (_) {}
      if (ctx.markers().has(canonicalId)) {
        activateLive();
        return;
      }
      ctx.showHashLookupMessage('Could not load last known position');
      return;
    }

    const receiptMs = Number(data.received) > 0 ? Number(data.received) * 1000 : tsMs;
    ctx.lastKnownCache().set(canonicalId, {
      raw: data.raw,
      hex_id: data.hex_id || canonicalId,
      received_at: ctx.HMS_FORMAT().format(receiptMs),
      timestamp: tsMs,
      receipt: receiptMs
    });
    if (data.name) { ctx.nameCache().set(canonicalId, String(data.name)); ctx.saveNameCache(); }
    const ddbId = String(data.ddb_id || '').toLowerCase();
    if (ddbId && ctx.setDdbCacheEntry(ddbId, {
      callsign: data.callsign || '',
      registration: data.registration || '',
      model: data.model || '',
      ddbAircraftType: data.aircraft_type || ''
    })) ctx.saveDdbCache();

    ctx.rebuildAircraftArray();
    ctx.render();
    activateLive();
  } catch (err) {
    console.warn('ogn-tracker hash aircraft lookup failed', err);
    ctx.showHashLookupMessage('Could not load last known position');
  }
}
function buildShareState() {
  const c = ctx.map().getCenter();
  const serverReplay = ctx.replayActive() && ctx.replaySource() === 'server' && ctx.replayFollowAddress();
  const compServerId = (ctx.replayActive() && ctx.replaySource() === 'server' && typeof ctx.compReplayShareServerId === 'function')
    ? String(ctx.compReplayShareServerId() || '')
    : '';
  const addr = serverReplay
    ? String(ctx.replayFollowAddress() || '')
    : (compServerId ? '' : String(ctx.activeTrackAddress() || ''));
  const view = typeof ctx.getCurrentViewToken === 'function' ? ctx.getCurrentViewToken() : '';
  const replay = (serverReplay || compServerId) ? {} : null;
  if (replay) {
    if (Number.isFinite(ctx.replayTsMs()) && ctx.replayTsMs() > 0) replay.ts = Math.floor(ctx.replayTsMs() / 1000);
    if (Number.isFinite(ctx.replayRangeIndex())) replay.range = ctx.replayRangeIndex();
    const cam = typeof ctx.replayCameraModeName === 'function' ? ctx.replayCameraModeName() : '';
    if (cam === 'cc' || cam === 'fpv') replay.cam = cam;
    if (compServerId) replay.comp = compServerId;
    if (typeof ctx.replaySpeed === 'function') {
      const sp = Number(ctx.replaySpeed());
      if (Number.isFinite(sp) && sp > 0) replay.speed = sp;
    }
  }
  const cine = (typeof ctx.cinematicMode === 'function' && ctx.cinematicMode()) ? { on: true } : { on: false };
  if (cine.on && typeof ctx.cineShotId === 'function') {
    const shot = ctx.cineShotId();
    if (shot) cine.shot = String(shot);
  }
  const layers = (typeof ctx.currentLayerSelection === 'function') ? ctx.currentLayerSelection() : null;
  const track = (typeof ctx.getTrackShareState === 'function') ? ctx.getTrackShareState() : null;
  const comp = (typeof ctx.getCompShareState === 'function') ? ctx.getCompShareState() : null;
  const radio = (typeof ctx.getRadioShareState === 'function') ? ctx.getRadioShareState() : null;
  const settings = (typeof ctx.getShareSettingsBlock === 'function') ? ctx.getShareSettingsBlock() : null;
  // Groups ride ONLY the server shortlink payload: encodeShareState and
  // buildExtendedHash deliberately ignore this key, so long links and the
  // live address-bar hash never contain group/member data.
  const groups = (typeof ctx.getShareGroupsBlock === 'function') ? ctx.getShareGroupsBlock() : null;
  return {
    lat: c.lat, lon: c.lng, zoom: ctx.map().getZoom(),
    addr, view,
    replay: (replay && Object.keys(replay).length) ? replay : null,
    cine,
    layers: layers ? { base: layers.baseLayer, overlays: layers.overlays || [] } : null,
    track,
    comp,
    radio,
    settings,
    groups: Array.isArray(groups) && groups.length ? groups : null
  };
}

function buildExtendedHash(state, opts) {
  const o = normalizeShareOptions(opts);
  const s = state || buildShareState();
  const lat = Number.isFinite(s.lat) ? Number(s.lat).toFixed(4) : '';
  const lon = Number.isFinite(s.lon) ? Number(s.lon).toFixed(4) : '';
  const zoom = Number.isFinite(s.zoom) ? String(Math.max(1, Math.min(18, Math.round(s.zoom)))) : '';
  const addr = (o.aircraft && s.addr) ? encodeURIComponent(String(s.addr)) : '';
  const view = (o.position && s.view) ? String(s.view) : '';
  const rp = (o.replay && s.replay) ? s.replay : null;
  const compId = rp && rp.comp ? String(rp.comp) : '';
  const namedParts = [];
  if (o.cine) namedParts.push(`cine=${s.cine && s.cine.on ? 1 : 0}`);
  if (o.layers && s.layers) {
    if (s.layers.base && SHARE_BASES.includes(s.layers.base)) namedParts.push(`base=${encodeURIComponent(s.layers.base)}`);
    if (Array.isArray(s.layers.overlays)) {
      const ovs = s.layers.overlays.filter(k => SHARE_OVERLAY_KEYS.includes(k));
      namedParts.push(`ly=${encodeURIComponent(ovs.join('.'))}`);
    }
  }
  if (o.track && s.track) {
    const tv = s.track.visible ? 1 : 0;
    const tm = s.track.vario ? 1 : 0;
    const tw = encodeURIComponent(String(s.track.window ?? '43200'));
    namedParts.push(`trk=${tv}.${tm}.${tw}`);
  }
  if (o.comp && s.comp && s.comp.id) namedParts.push(`ac=${encodeURIComponent(String(s.comp.id))}`);
  if (o.radio && s.radio && s.radio.uuid && s.radio.playing) namedParts.push(`rad=${encodeURIComponent(String(s.radio.uuid))}`);
  if (o.replay && rp && Number.isFinite(rp.speed) && rp.speed > 0) namedParts.push(`rsp=${encodeURIComponent(String(Math.round(rp.speed)))}`);
  const stBlock = shareSettingsToEncode(s.settings, o);
  if (stBlock) namedParts.push(`st=${b64uEncode(JSON.stringify(stBlock))}`);
  // Positional replay slots (ts,range,cam,comp) always occupy tokens 5-8
  // when any named token follows, so named tokens start at index 9 even
  // for older parsers; parseExtendedHash also accepts them anywhere.
  let replaySuffix = '';
  if (rp && (Number.isFinite(rp.ts) || compId)) {
    const cam = (rp.cam === 'cc' || rp.cam === 'fpv') ? rp.cam : '';
    const ts = (Number.isFinite(rp.ts) && rp.ts > 0) ? String(Math.floor(rp.ts)) : '';
    const range = Number.isFinite(rp.range) ? String(Math.max(0, Math.round(rp.range))) : '';
    replaySuffix = `,${ts},${range},${cam},${compId ? encodeURIComponent(compId) : ''}`;
  } else if (namedParts.length) {
    replaySuffix = ',,,,';
  }
  const parts = [`${lat},${lon},${zoom},${addr},${view}${replaySuffix}`, ...namedParts];
  return '#' + parts.join(',');
}

function parseExtendedHash(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  if (!raw || raw.startsWith('s=') || raw.startsWith('c=')) return null;
  const parts = raw.split(',');
  const lat = parseFloat(parts[0]), lon = parseFloat(parts[1]), z = parseInt(parts[2], 10);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(z)) return null;
  const p3 = parts[3] ?? '';
  const p4 = parts[4] ?? '';
  // Backward compat positional parsing (same as old).
  const viewTokens = new Set(['osm','terrain','sat','liberty','topo','sat3d']);
  const p3View = viewTokens.has(String(p3).trim().toLowerCase());
  const p4View = viewTokens.has(String(p4).trim().toLowerCase());
  const aircraftToken = p4View ? p3 : (p3View ? '' : p3);
  const viewToken = p4View ? p4 : (p3View ? p3 : '');
  // Tokens from index 5: bare tokens fill the positional replay slots
  // (ts,range,cam,comp) in order; tokens containing '=' are named
  // extensions wherever they appear. Older builds omitted the replay
  // slots entirely when no replay was active, shifting named tokens
  // down into slots 5-8 — those URLs must not yield a phantom comp id.
  const replayTokens = [];
  const namedTokens = [];
  for (let i = 5; i < parts.length; i++) {
    const tok = parts[i] ?? '';
    if (tok.includes('=')) namedTokens.push(tok);
    else replayTokens.push(tok);
  }
  const rpTs = parseInt(replayTokens[0] ?? '', 10);
  const rpRangeParsed = parseInt(replayTokens[1] ?? '', 10);
  const rpCam = String(replayTokens[2] ?? '').toLowerCase();
  let rpComp = String(replayTokens[3] ?? '').trim();
  try { rpComp = decodeURIComponent(rpComp).trim(); } catch (_) {}
  const out = { v: 1, lat, lon, zoom: Math.max(1, Math.min(18, z)), view: viewToken, addr: aircraftToken };
  if ((Number.isFinite(rpTs) && rpTs > 0) || rpComp) {
    out.replay = {};
    if (Number.isFinite(rpTs) && rpTs > 0) out.replay.ts = rpTs;
    if (Number.isFinite(rpRangeParsed)) out.replay.range = rpRangeParsed;
    if (rpCam === 'cc' || rpCam === 'fpv') out.replay.cam = rpCam;
    if (rpComp) out.replay.comp = rpComp;
  }
  // Named extension tokens.
  for (const tok of namedTokens) {
    if (!tok) continue;
    const eq = tok.indexOf('=');
    const k = tok.slice(0, eq);
    const v = tok.slice(eq + 1);
    if (k === 'cine') out.cine = { on: v === '1' };
    else if (k === 'base') { out.layers = out.layers || {}; if (SHARE_BASES.includes(v)) out.layers.base = v; }
    else if (k === 'ly') { out.layers = out.layers || {}; out.layers.overlays = v ? decodeURIComponent(v).split('.').filter(x => SHARE_OVERLAY_KEYS.includes(x)) : []; }
    else if (k === 'trk') {
      const [tv, tm, ...twRest] = v.split('.');
      const tw = twRest.join('.');
      out.track = { visible: tv === '1', vario: tm === '1', window: decodeURIComponent(tw || '43200') };
    }
    else if (k === 'ac') out.comp = { id: decodeURIComponent(v) };
    else if (k === 'rad') out.radio = { uuid: decodeURIComponent(v), playing: true };
    else if (k === 'rsp') { out.replay = out.replay || {}; const n = Number(v); if (Number.isFinite(n) && n > 0) out.replay.speed = n; }
    else if (k === 'st') {
      try {
        const o2 = JSON.parse(b64uDecode(v));
        if (o2 && typeof o2 === 'object' && !Array.isArray(o2)) out.settings = o2;
      } catch (_) {}
    }
  }
  return out;
}

function buildLegacyHash() {
  // The live address bar is not a share link: keep the base64 settings block
  // (incl. a types-only aircraft-filter block) out of it so toggling "All
  // settings" doesn't bloat the URL or make a plain reload trigger the
  // shared-settings prompt. Copied/preview links (buildShareUrl) still
  // include it when settings/filter sharing is enabled.
  const opts = (typeof ctx.getShareOptions === 'function') ? ctx.getShareOptions() : SHARE_DEFAULTS;
  return buildExtendedHash(buildShareState(), { ...opts, settings: false, types: false });
}

function buildShareUrl(opts) {
  const state = buildShareState();
  const hash = buildExtendedHash(state, opts || ((typeof ctx.getShareOptions === 'function') ? ctx.getShareOptions() : SHARE_DEFAULTS));
  return `${location.origin}${location.pathname}${hash}`;
}

function updateUrlHash(force = false) {
  const doUpdate = () => {
    ctx._urlHashLastMs = Date.now();
    ctx._urlHashTimer = null;
    const c = ctx.map().getCenter();
    const hash = buildLegacyHash();
    // Preserve any list-mode history marker when the map hash changes.
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
    try { localStorage.setItem('ogn_viewport', JSON.stringify({ lat: c.lat, lon: c.lng, zoom: ctx.map().getZoom() })); } catch (_) {}
  };
  if (force) {
    if (ctx._urlHashTimer) { clearTimeout(ctx._urlHashTimer); ctx._urlHashTimer = null; }
    doUpdate();
    return;
  }
  const wait = 1000 - (Date.now() - ctx._urlHashLastMs);
  if (wait <= 0) {
    if (ctx._urlHashTimer) { clearTimeout(ctx._urlHashTimer); ctx._urlHashTimer = null; }
    doUpdate();
  } else if (!ctx._urlHashTimer) {
    ctx._urlHashTimer = setTimeout(doUpdate, wait);
  }
}
function openAircraftOnMap(address, fallbackAircraft = null, zoom3DOverride = null, openPopup = true, centerExact = false) {
  if (typeof ctx.replayActive() !== 'undefined' && ctx.replayActive()) return false;
  address = ctx.canonicalAddress(address);
  if (!address) return false;
  const a = ctx.findAircraftByAddress(address) || fallbackAircraft;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  // Live records are normalized to their CRC hex even when a caller passed a
  // stored Flymaster/alias key; resolve marker keys from the aircraft so the
  // live marker + popup are found instead of creating a search-result duplicate.
  const markerAddress = ctx.canonicalAddress(a.address) || address;
  if (ctx.followedAddress() && ctx.followedAddress() !== address && ctx.followedAddress() !== markerAddress) {
    // Stop live follow so it cannot fight this popup's camera move.
    ctx.toggleFollow(ctx.followedAddress(), { noFocus: true });
  }
  const m = ctx.markers().get(markerAddress) || ctx.markers().get(address);
  const use3D = ctx.map3dReady() && ctx.map3dActive();
  const key3D = `live:${markerAddress}`;
  const has3DMarker = use3D && ctx.map3dDomMarkers().has(key3D);
  const ground = L.latLng(a.lat, a.lon);
  const centerAndOpen = () => {
    let dest = ground;
    if (use3D) {
      // Use the requested 3D focus zoom, or follow the 2D zoom +1 by default,
      // before computing the altitude correction and centering on the rendered
      // aircraft rather than its ground shadow.
      let zoom3D = Number.isFinite(zoom3DOverride)
        ? Math.max(2, Math.min(18, zoom3DOverride))
        : Math.max(2, Math.min(18, ctx.map().getZoom() + 1));
      // Focus exits the globe (user decision, Dec 2026): the WebGL marker
      // layer never renders in globe projection, so a focus that stays under
      // the globe threshold would leave the aircraft halo+name only, with
      // the 3D model appearing on the next zoom change. Raise such framing
      // zooms to the standard focus zoom so the view lands in terrain 3D.
      if (ctx.autoGlobeActive() && zoom3D < ctx.GLOBE_BLEND_MERCATOR_ZOOM()) {
        zoom3D = Math.max(zoom3D, ctx.SELECT_FOCUS_ZOOM_3D());
      }
      if (Number.isFinite(zoom3DOverride)) ctx.pending3DFocusZoom = null;
      if (Number.isFinite(zoom3DOverride)) ctx.pending3DFocusAddress = null;
      const before = ctx.map3d().getCenter();
      // The zoom-only jump is a separate moveend; tag it so it does not look
      // like user input before the final centred camera lands.
      ctx.arm3DCameraStop(before.lng, before.lat, zoom3D);
      ctx.map3d().jumpTo({ zoom: zoom3D });
      let camOpts = { center: [ground.lng, ground.lat] };
      if (centerExact) {
        // List selection: centre the rendered aircraft on screen. In a pitched
        // 3D view the ground point at the camera centre projects the elevated
        // aircraft above screen centre, so shift the centre by the altitude/
        // pitch correction (but no course offset or bearing change).
        dest = ctx.s3dCameraCenterForPoint(a.lon, a.lat, a.altitude) || ground;
        camOpts.center = [dest.lng, dest.lat];
      } else {
        dest = ctx.s3dCameraCenterForPoint(a.lon, a.lat, a.altitude) || ground;
        const course = Number(a.course ?? a.track);
        const camOptsLocal = { center: [dest.lng, dest.lat] };
        if (Number.isFinite(course)) {
          const normCourse = ((course % 360) + 360) % 360;
          const backBearing = (normCourse + 180) % 360;
          const backM = 350;
          const dLat = (backM / 111320) * Math.cos(backBearing * Math.PI / 180);
          const dLng = (backM / (111320 * Math.max(0.2, Math.cos(dest.lat * Math.PI / 180)))) * Math.sin(backBearing * Math.PI / 180);
          dest = L.latLng(dest.lat + dLat, ctx.s3dWrapLon(dest.lng + dLng));
          camOptsLocal.center = [dest.lng, dest.lat];
          camOptsLocal.bearing = normCourse;
        }
        Object.assign(camOpts, camOptsLocal);
      }
      ctx.armLeafletCameraStop(dest.lat, dest.lng, ctx.map().getZoom());
      ctx.arm3DCameraStop(dest.lng, dest.lat, zoom3D);
      ctx.map().setView(dest, ctx.map().getZoom(), { animate: false });
      ctx.map3d().jumpTo(camOpts);
    } else {
      ctx.map().setView(ground, ctx.map().getZoom(), { animate: false });
    }
    if (!openPopup) return;
    if (use3D) {
      // 3D popups are centered by s3dPositionPopup(), so open the custom popup
      // directly instead of a Leaflet popup on the hidden 2D map. Do this even
      // without a DOM marker: a stale wind-aloft station (or a 24h search hit)
      // has no live 3D marker, but its popup can still be shown and positioned.
      if (has3DMarker) {
        const leafletMarker = m || ctx.searchResultMarkers().get(markerAddress) || ctx.searchResultMarkers().get(address);
        if (leafletMarker?.isPopupOpen?.()) ctx.map().closePopup(leafletMarker.getPopup());
      }
      ctx.s3dOpenPopupForKey(key3D, a);
    } else if (m) {
      m.openPopup();
    } else {
      ctx.showSearchResultPopup(a);
    }
    if (use3D) {
      // Keep the custom popup centred through camera and marker-set changes.
      const centerPopup = () => requestAnimationFrame(() => {
        const st = ctx.map3dDomPopupState().get(key3D);
        const popupEl = st?.popup?.getElement?.();
        if (popupEl?.isConnected) ctx.s3dPositionPopup(popupEl);
        else {
          const popupMarker = ctx.markers().get(markerAddress) || ctx.markers().get(address) || ctx.searchResultMarkers().get(markerAddress) || ctx.searchResultMarkers().get(address);
          if (popupMarker?.isPopupOpen?.()) ctx.centerPopupInView(popupMarker);
        }
      });
      let frames = 12;
      const settlePopup = () => {
        if (frames-- <= 0) return;
        centerPopup();
        requestAnimationFrame(settlePopup);
      };
      settlePopup();
      ctx.map().once('moveend', centerPopup);
      ctx.map3d().once('moveend', centerPopup);
    }
  };
  // 3D markers are DOM overlays independent of Leaflet clustering, so there is
  // no need to uncluster the hidden 2D marker before opening the 3D popup.
  if (m && ctx.clusterGroup().hasLayer(m) && !has3DMarker) ctx.clusterGroup().zoomToShowLayer(m, centerAndOpen);
  else centerAndOpen();
  return true;
}

export function initNavigation(c) {
  ctx = c;
}

export { loadHashAircraft, updateUrlHash, openAircraftOnMap, encodeShareState, decodeShareState, buildShareState, buildShareUrl, buildExtendedHash, parseExtendedHash, loadShareOptions, saveShareOptions, normalizeShareOptions, SHARE_DEFAULTS, SHARE_OPTS_KEY };
