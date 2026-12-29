// Radio panel — lists internet-radio stations near the current map centre
// (Radio Browser API, key-free, CORS-friendly) and plays one. Panel is a
// floating, collapsible, gesture-contained panel mirroring the Skew-T /
// track-profile panels. State is persisted in localStorage.
const LS_COLLAPSED = 'ogn_radio_collapsed';
const LS_POS = 'ogn_radio_pos';
const LS_FAVORITES = 'ogn_radio_favorites';
const LS_HISTORY = 'ogn_radio_history';
const LS_CACHE = 'ogn_radio_cache';

const S = {
  ctx: null,
  on: false,
  history: [],
  countryCache: {},
  allCountryStations: [],
  currentRadius: 200,
  cacheTs: 0,
  cacheKey: '',
  locationStations: [],
  preSearchMode: null,
  preSearchStations: [],
  pageSize: 200,
  offset: 0,
  hasMore: true,
  fetchState: null,
  searchQuery: '',
  collapsed: true,
  sectionOpen: { fav: true, nearby: true },
  pos: null,
  el: null,
  listEl: null,
  historyEl: null,
  searchClearBtn: null,
  playPauseBtn: null,
  randomBtn: null,
  favBtn: null,
  statusEl: null,
  regionEl: null,
  audio: null,
  stations: [],
  playing: -1,          // index into stations
  playingStation: null,  // station object currently playing (incl. favorites/history)
  loading: false,
  lastKey: '',
  lastFetchMs: 0,
  lastLat: null,
  lastLon: null,
  lastCountry: null,
  favorites: [],
  drag: null,
};

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

function esc(s) { return S.ctx?.esc ? S.ctx.esc(s) : String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function $ (id) { return S.ctx?.$ ? S.ctx.$(id) : document.getElementById(id); }

function cameraLocked() { return !!(S.ctx?.cinematicMode?.() || S.ctx?.followActive?.()); }
function currentCenter() {
  try {
    if (S.ctx.map3dActive?.() && S.ctx.map3d?.()) {
      const c = S.ctx.map3d().getCenter();
      if (c) return { lat: c.lat, lon: c.lng };
    }
  } catch (e) {}
  try {
    const c = S.ctx.map?.()?.getCenter?.();
    if (c) return { lat: c.lat, lon: c.lng };
  } catch (e) {}
  return null;
}

function roundKey(pt) {
  if (!pt) return '';
  return `${(+pt.lat).toFixed(2)},${(+pt.lon).toFixed(2)}`;
}

function proxyFetch(url) {
  // Radio Browser is CORS-friendly; fetch directly. Fall back to proxyFetch if provided.
  if (S.ctx?.proxyFetch) {
    try { return S.ctx.proxyFetch(url); } catch (e) {}
  }
  return fetch(url);
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = x => x * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1))*Math.cos(toRad(lat2))*Math.sin(dLon/2)**2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const INDIA_STATE_LANG = {
  'Tamil Nadu': ['tamil'],
  'Kerala': ['malayalam'],
  'Karnataka': ['kannada'],
  'Andhra Pradesh': ['telugu'],
  'Telangana': ['telugu'],
  'Maharashtra': ['marathi'],
  'Gujarat': ['gujarati'],
  'Punjab': ['panjabi','punjabi'],
  'West Bengal': ['bengali','bangla'],
  'Odisha': ['oriya','odia'],
  'Assam': ['assamese'],
  'Goa': ['konkani'],
  'Manipur': ['manipuri'],
  'Mizoram': ['mizo'],
};
// Multilingual regions: region/state -> languages.
const REGION_LANG = {
  'Quebec': ['french'],
  'Québec': ['french'],
  'Romandie': ['french'],
  'Geneva': ['french'],
  'Vaud': ['french'],
  'Valais': ['french','german'],
  'Fribourg': ['french','german'],
  'Bern': ['german','french'],
  'Zurich': ['german'],
  'Zürich': ['german'],
  'Basel': ['german'],
  'Lucerne': ['german'],
  'St. Gallen': ['german'],
  'Graubünden': ['german','romansh','italian'],
  'Ticino': ['italian'],
  'Wallonia': ['french'],
  'Brussels': ['french','dutch'],
  'Flanders': ['dutch'],
  'South Tyrol': ['german','italian'],
  'Alsace': ['french','german'],
  'Catalonia': ['catalan','spanish'],
  'Basque Country': ['basque','spanish'],
  'Galicia': ['galician','spanish'],
  'Wales': ['welsh','english'],
  'Scotland': ['english','gaelic'],
};
// Monolingual (or primary) country -> languages.
const COUNTRY_LANG = {
  'FR': ['french'],
  'DE': ['german'],
  'AT': ['german'],
  'CH': ['german','french','italian'],
  'IT': ['italian'],
  'ES': ['spanish'],
  'PT': ['portuguese'],
  'BR': ['portuguese'],
  'RU': ['russian'],
  'CN': ['chinese','mandarin'],
  'JP': ['japanese'],
  'KR': ['korean'],
  'SA': ['arabic'],
  'AE': ['arabic'],
  'EG': ['arabic'],
  'TR': ['turkish'],
  'PL': ['polish'],
  'NL': ['dutch'],
  'BE': ['dutch','french','german'],
  'SE': ['swedish'],
  'NO': ['norwegian'],
  'DK': ['danish'],
  'FI': ['finnish'],
  'GR': ['greek'],
  'CZ': ['czech'],
  'HU': ['hungarian'],
  'RO': ['romanian'],
  'BG': ['bulgarian'],
  'HR': ['croatian'],
  'RS': ['serbian'],
  'UA': ['ukrainian'],
  'IL': ['hebrew'],
  'TH': ['thai'],
  'VN': ['vietnamese'],
  'ID': ['indonesian'],
  'PH': ['filipino','tagalog'],
  'MY': ['malay'],
  'IN': ['hindi'],
};
function regionLanguagesGlobal(cc, state) {
  const langs = [];
  if (state) {
    if (REGION_LANG[state]) langs.push(...REGION_LANG[state]);
    else {
      for (const k of Object.keys(REGION_LANG)) {
        if (state.toLowerCase().includes(k.toLowerCase()) || k.toLowerCase().includes(state.toLowerCase())) { langs.push(...REGION_LANG[k]); break; }
      }
    }
  }
  if (cc === 'IN' && state) {
    const il = regionLanguagesIndia(state);
    if (il.length) langs.push(...il);
  }
  if (!langs.length && cc && COUNTRY_LANG[cc]) langs.push(...COUNTRY_LANG[cc]);
  return [...new Set(langs)];
}
function regionLanguagesIndia(state) {
  if (!state) return [];
  if (INDIA_STATE_LANG[state]) return INDIA_STATE_LANG[state];
  for (const k of Object.keys(INDIA_STATE_LANG)) {
    if (state.toLowerCase().includes(k.toLowerCase()) || k.toLowerCase().includes(state.toLowerCase())) return INDIA_STATE_LANG[k];
  }
  return [];
}

async function fetchStations(pt) {
  if (!pt || !Number.isFinite(+pt.lat) || !Number.isFinite(+pt.lon)) return;
  const key = roundKey(pt);
  let movedFar = false;
  if (S.lastLat != null && S.lastLon != null) {
    const dlat = Math.abs(+pt.lat - S.lastLat);
    const dlon = Math.abs(+pt.lon - S.lastLon);
    if (dlat > 0.1 || dlon > 0.1) movedFar = true;
  }
  // Reuse cached stations if viewport unchanged and within 5 min.
  if (key === S.lastKey && !movedFar && Date.now() - S.lastFetchMs < 3600000) return;
  // Also reuse persisted cache on reload within 5 min for the same location.
  try {
    const c = lsGet(LS_CACHE);
    if (c) {
      const cc = JSON.parse(c);
      if (cc && Array.isArray(cc.stations) && Array.isArray(cc.all) && cc.ts && Date.now() - cc.ts < 3600000 && cc.key === key && !movedFar) {
        S.stations = (cc.stations || []).filter(isHttpsStation);
        S.locationStations = [...S.stations];
        S.allCountryStations = (Array.isArray(cc.all) ? cc.all : [...(cc.stations || [])]).filter(isHttpsStation);
        S.currentRadius = cc.radius || 200;
        const shown = new Set(S.stations.map(x => x.stationuuid));
        const geoAll3 = S.allCountryStations.filter(st => { const la=parseFloat(st.geo_lat); const lo=parseFloat(st.geo_long); return Number.isFinite(la)&&Number.isFinite(lo); });
        S.hasMore = (S.currentRadius !== Infinity) || geoAll3.some(st => !shown.has(st.stationuuid));
        S.lastKey = cc.key; S.lastLat = cc.lat; S.lastLon = cc.lon; S.lastFetchMs = cc.ts;
        S.lastState = cc.state || S.lastState;
        S.cacheTs = cc.ts; S.cacheKey = cc.key;
        renderList();
        return;
      }
    }
  } catch (e) {}
  S.loading = true; S.lastKey = key; S.lastFetchMs = Date.now();
  S.lastLat = +pt.lat; S.lastLon = +pt.lon;
  renderList();
  // Reverse-geocode to a country code (cached), then fetch stations for
  // that country. The Radio Browser geo search does not actually filter by
  // distance, so country-based lookup is the reliable approach.
  const cKey = `${(+pt.lat).toFixed(1)},${(+pt.lon).toFixed(1)}`;
  let cached = S.countryCache[cKey];
  if (cached === undefined) {
    cached = { cc: null, state: null };
    try {
      const rg = await (S.ctx?.proxyFetch ? S.ctx.proxyFetch(`https://nominatim.openstreetmap.org/reverse?lat=${(+pt.lat).toFixed(4)}&lon=${(+pt.lon).toFixed(4)}&format=json`) : fetch(`https://nominatim.openstreetmap.org/reverse?lat=${(+pt.lat).toFixed(4)}&lon=${(+pt.lon).toFixed(4)}&format=json`));
      if (rg && rg.ok) {
        const j = await rg.json();
        cached.cc = (j?.address?.country_code || '').toUpperCase() || null;
        cached.state = j?.address?.state || null;
      }
    } catch (e) { cached = { cc: null, state: null }; }
    S.countryCache[cKey] = cached;
  }
  const cc = cached.cc;
  const regionState = cached.state;
  S.lastState = regionState;
  S.lastCountry = cc || S.lastCountry;
  S.fetchMode = cc ? 'country' : 'global';
  S.fetchArg = cc || null;
  S.offset = 0;
  let url;
  if (cc) url = `https://de1.api.radio-browser.info/json/stations/search?countrycode=${cc}&order=votes&reverse=true&hidebroken=true&limit=1000&offset=0`;
  else url = `https://de1.api.radio-browser.info/json/stations/search?order=votes&reverse=true&hidebroken=true&limit=1000&offset=0`;
  let data = null;
  try {
    const res = await proxyFetch(url);
    if (res && res.ok) data = await res.json();
  } catch (e) { data = null; }
  if (!Array.isArray(data)) data = [];
  // HTTPS only: avoid mixed-content / "not fully secure" on the HTTPS page.
  data = data.filter(isHttpsStation);
  // Prioritize stations in the region's language (global).
  const langs = regionLanguagesGlobal(cc, regionState).map(x => x.toLowerCase());
  const userState = (regionState || '').toLowerCase();
  const tier = (st) => {
    const l = (st.language || '').toLowerCase();
    const langsArr = l.split(',').map(x => x.trim()).filter(Boolean);
    const isMulti = langsArr.length > 1;
    const isEnglish = langsArr.some(x => x.includes('english'));
    const isRegional = (langs.length && langs.some(rg => langsArr.some(x => x.includes(rg))));
    if (isEnglish) return 0;
    if (isMulti) return 1;
    if (isRegional) return 2;
    return 3;
  };
  data = [...data].sort((a, b) => {
    const ta = tier(a); const tb = tier(b);
    if (ta !== tb) return ta - tb;
    const sa = (a.state || '').toLowerCase();
    const sb = (b.state || '').toLowerCase();
    const sta = (userState && sa && sa === userState) ? 0 : 1;
    const stb = (userState && sb && sb === userState) ? 0 : 1;
    if (sta !== stb) return sta - stb;
    return 0;
  });
  // Cache all country stations; filter by radius client-side.
  if (cc) {
    S.allCountryStations = [...data];
    S.currentRadius = 200;
    const withDist = data.map(st => {
      const la = parseFloat(st.geo_lat); const lo = parseFloat(st.geo_long);
      const d = (Number.isFinite(la) && Number.isFinite(lo)) ? haversineKm(+pt.lat, +pt.lon, la, lo) : Infinity;
      return { st, d };
    });
    let filtered = withDist.filter(x => x.d <= 200).map(x => x.st);
    if (filtered.length < 8) { S.currentRadius = 500; filtered = withDist.filter(x => x.d <= 500).map(x => x.st); }
    if (filtered.length < 8) { S.currentRadius = Infinity; filtered = withDist.filter(x => Number.isFinite(x.d)).map(x => x.st); }
    if (filtered.length === 0) { S.currentRadius = Infinity; filtered = data; }
    data = filtered;
  } else {
    S.allCountryStations = [...data];
    S.currentRadius = Infinity;
  }
  // If country search returned nothing, fall back to global top stations.
  if (data.length === 0 && cc) {
    try {
      const res2 = await proxyFetch(`https://de1.api.radio-browser.info/json/stations/search?order=votes&reverse=true&hidebroken=true&limit=1000&offset=0`);
      if (res2 && res2.ok) { const d2 = await res2.json(); if (Array.isArray(d2)) data = d2.filter(isHttpsStation); }
    } catch (e) {}
  }
  const prevPlayingUuid = (S.playing >= 0 && S.stations[S.playing]) ? S.stations[S.playing].stationuuid : null;
  const shown0 = new Set(data.map(x => x.stationuuid));
  S.stations = data;
  S.locationStations = [...data];
  const geoAll = S.allCountryStations.filter(st => { const la=parseFloat(st.geo_lat); const lo=parseFloat(st.geo_long); return Number.isFinite(la)&&Number.isFinite(lo); });
  S.hasMore = geoAll.some(st => !shown0.has(st.stationuuid));
  if (prevPlayingUuid) {
    const ni = data.findIndex(x => x.stationuuid === prevPlayingUuid);
    if (ni >= 0) { S.playing = ni; S.playingStation = data[ni] || null; }
    else { S.playing = -1; S.playingStation = null; if (S.audio) { try { S.audio.pause(); } catch (e) {} } }
  } else {
    // keep playingStation if it's a favorite not in list
  }
  try { localStorage.setItem(LS_CACHE, JSON.stringify({ stations: data, all: S.allCountryStations, radius: S.currentRadius, ts: Date.now(), key: key, lat: +pt.lat, lon: +pt.lon, state: regionState, cc: cc })); } catch (e) {}
  S.loading = false;
  if (S.regionEl) {
    const c = (data[0]?.country || '').trim();
    S.lastState = regionState || S.lastState;
    const locLabel = S.lastState ? `${S.lastState}` : (cc || '');
    S.regionEl.textContent = data.length ? `${data.length} stations · ${locLabel}` : 'No stations nearby';
  }
  renderList();
}

function togglePlayPause() {
  if (S.playing >= 0 || S.playingStation) {
    stopPlayback();
    if (S.playPauseBtn) S.playPauseBtn.textContent = '▶';
  } else {
    // play last played or first available
    let idx = -1;
    if (S.history.length) {
      const last = S.history[0];
      idx = S.stations.findIndex(st => st.stationuuid === last.stationuuid);
      if (idx < 0 && last.url) {
        // play from history directly
        playStationObject(last);
        return;
      }
    }
    if (idx < 0 && S.stations.length) idx = 0;
    if (idx >= 0) playIndex(idx);
    else if (S.stations.length === 0) {
      // nothing to play
    }
  }
}

function playRandom() {
  if (!S.stations.length) return;
  const idx = Math.floor(Math.random() * S.stations.length);
  playIndex(idx);
}

function stopPlayback() {
  if (S.audio) { try { S.audio.pause(); } catch (e) {} }
  S.playing = -1;
  S.playingStation = null;
  updatePlayingUi();
  renderList();
}

function playIndex(i) {
  if (i < 0 || i >= S.stations.length) return;
  const st = S.stations[i];
  const url = st.url_resolved || st.url;
  if (!url) return;
  if (!S.audio) {
    S.audio = new Audio();
    S.audio.addEventListener('error', () => {
      // mark dead and skip
      const idx = S.playing;
      if (idx >= 0 && idx < S.stations.length) S.stations[idx]._dead = true;
      skipNext();
    });
    S.audio.addEventListener('playing', updatePlayingUi);
    S.audio.addEventListener('pause', updatePlayingUi);
  }
  S.playing = i;
  S.playingStation = S.stations[i] || null;
  if (S.connectTimer) { clearTimeout(S.connectTimer); S.connectTimer = null; }
  // record history (dedup by uuid, most recent first, cap 20)
  const snap = { stationuuid: st.stationuuid, name: st.name, url: url, country: st.country };
  S.history = S.history.filter(h => h.stationuuid !== st.stationuuid);
  S.history.unshift(snap);
  if (S.history.length > 20) S.history = S.history.slice(0, 20);
  try { localStorage.setItem(LS_HISTORY, JSON.stringify(S.history)); } catch (e) {}
  renderHistory();
  if (S.audio) { S.audio.onplaying = null; S.audio.onerror = null; }
  S.audio.src = url;
  S.audio.volume = 0.7;
  if (S.statusEl) S.statusEl.textContent = `Connecting… ${st.name || ''}`;
  S.audio.onplaying = () => { if (S.connectTimer) { clearTimeout(S.connectTimer); S.connectTimer = null; } updatePlayingUi(); };
  S.audio.onerror = () => { if (S.connectTimer) { clearTimeout(S.connectTimer); S.connectTimer = null; } if (S.statusEl) S.statusEl.textContent = `Failed: ${st.name || ''}`; skipNext(); };
  const p = S.audio.play();
  if (p && typeof p.catch === 'function') p.catch(() => { /* autoplay blocked */ });
  S.connectTimer = setTimeout(() => {
    if (S.playing !== i) return;
    if (S.statusEl) S.statusEl.textContent = `Station slow, playing next…`;
    skipNext();
  }, 10000);
  renderList();
}

function playStationObject(st) {
  if (!st) return;
  if (!isHttpsStation(st)) return;
  const url = st.url_resolved || st.url;
  if (!url) return;
  // If the station exists in the current list, delegate to playIndex so
  // indices/highlights stay consistent.
  const idx = (S.stations || []).findIndex(x => x && x.stationuuid && x.stationuuid === st.stationuuid);
  if (idx >= 0) { playIndex(idx); return; }
  // Otherwise (favorite/history/shared not in list) play directly.
  if (!S.audio) {
    S.audio = new Audio();
    S.audio.addEventListener('error', () => {
      const idx2 = S.playing;
      if (idx2 >= 0 && idx2 < S.stations.length) S.stations[idx2]._dead = true;
      if (S.statusEl) S.statusEl.textContent = `Failed: ${(S.playingStation && S.playingStation.name) || ''}`;
      if (S.stations.length) skipNext(); else stopPlayback();
    });
    S.audio.addEventListener('playing', updatePlayingUi);
    S.audio.addEventListener('pause', updatePlayingUi);
  }
  S.playing = -1;
  S.playingStation = { ...st, url_resolved: url, url: url };
  // record history
  const snap = { stationuuid: S.playingStation.stationuuid, name: S.playingStation.name, url: url, country: S.playingStation.country };
  S.history = S.history.filter(h => h.stationuuid !== snap.stationuuid);
  S.history.unshift(snap);
  if (S.history.length > 20) S.history = S.history.slice(0, 20);
  try { localStorage.setItem(LS_HISTORY, JSON.stringify(S.history)); } catch (e) {}
  renderHistory();
  if (S.audio) { S.audio.onplaying = null; S.audio.onerror = null; }
  S.audio.src = url;
  S.audio.volume = 0.7;
  if (S.statusEl) S.statusEl.textContent = `Connecting… ${S.playingStation.name || ''}`;
  S.audio.onplaying = () => { if (S.connectTimer) { clearTimeout(S.connectTimer); S.connectTimer = null; } updatePlayingUi(); };
  S.audio.onerror = () => { if (S.connectTimer) { clearTimeout(S.connectTimer); S.connectTimer = null; } if (S.statusEl) S.statusEl.textContent = `Failed: ${S.playingStation ? (S.playingStation.name || '') : ''}`; if (S.stations.length) skipNext(); else stopPlayback(); };
  const p = S.audio.play();
  if (p && typeof p.catch === 'function') p.catch(() => { /* autoplay blocked */ });
  if (S.connectTimer) { clearTimeout(S.connectTimer); S.connectTimer = null; }
  S.connectTimer = setTimeout(() => {
    if (S.playing >= 0) return;
    if (!S.playingStation) return;
    if (S.statusEl) S.statusEl.textContent = `Station slow, playing next…`;
    if (S.stations.length) skipNext(); else stopPlayback();
  }, 10000);
  if (S.playPauseBtn) S.playPauseBtn.textContent = '❚❚';
  renderList();
}

function skipNext() {
  if (S.stations.length === 0) return;
  let i = S.playing + 1;
  // skip dead
  while (i < S.stations.length && S.stations[i]._dead) i++;
  if (i >= S.stations.length) i = 0;
  if (S.stations[i]?._dead) return;
  playIndex(i);
}

function skipPrev() {
  if (S.stations.length === 0) return;
  let i = S.playing - 1;
  if (i < 0) i = S.stations.length - 1;
  while (i > 0 && S.stations[i]._dead) i--;
  playIndex(i);
}

function isHttpsStation(st) {
  const u = (st?.url_resolved || st?.url || '').trim();
  return /^https:\/\//i.test(u);
}
function isFav(uuid) { return (S.favorites || []).some(f => f && f.stationuuid === uuid); }
function toggleFavorite(st) {
  if (!st) return;
  const uuid = st.stationuuid;
  if (isFav(uuid)) S.favorites = S.favorites.filter(f => f.stationuuid !== uuid);
  else S.favorites = [st, ...S.favorites];
  try { localStorage.setItem(LS_FAVORITES, JSON.stringify(S.favorites)); } catch (e) {}
  renderList();
  updateFavButton();
}

function updatePlayingUi() {
  // update status text
  if (S.statusEl) {
    if (S.playing >= 0 && S.stations[S.playing]) {
      S.statusEl.textContent = `▶ ${S.stations[S.playing].name || ''}`;
    } else if (S.playingStation) {
      S.statusEl.textContent = `▶ ${S.playingStation.name || ''}`;
    } else {
      S.statusEl.textContent = S.loading ? 'Loading…' : 'Stopped';
    }
  }
  if (S.playPauseBtn) S.playPauseBtn.textContent = (S.playing >= 0 || S.playingStation) ? '❚❚' : '▶';
  updateFavButton();
}

function currentStation() {
  if (S.playing >= 0 && S.stations && S.stations[S.playing]) return S.stations[S.playing];
  return S.playingStation;
}

function updateFavButton() {
  if (!S.favBtn) return;
  const st = currentStation();
  const fav = !!(st && st.stationuuid && isFav(st.stationuuid));
  S.favBtn.textContent = fav ? '★' : '☆';
  S.favBtn.classList.toggle('is-fav', fav);
  S.favBtn.disabled = !st;
  S.favBtn.title = fav ? 'Unfavorite current station' : 'Favorite current station';
}

function renderHistory() {
  if (!S.historyEl) return;
  if (!S.history.length) { S.historyEl.innerHTML = `<div class="radio-empty">No history yet.</div>`; return; }
  S.historyEl.innerHTML = S.history.map(h => `
    <div class="radio-row radio-history-row" data-hist-uuid="${esc(h.stationuuid || '')}" data-hist-url="${esc(h.url || '')}" data-hist-name="${esc(h.name || '')}" role="button" tabindex="0">
      <button type="button" class="radio-play" aria-label="Play ${esc(h.name || '')}">▶</button>
      <div class="radio-info">
        <div class="radio-name">${esc(h.name || 'Unknown')}</div>
        <div class="radio-meta">${esc(h.country || '')}</div>
      </div>
      <button type="button" class="radio-fav${isFav(h.stationuuid) ? ' is-fav' : ''}" data-act="hist-fav" aria-label="Favorite">${isFav(h.stationuuid) ? '★' : '☆'}</button>
    </div>`).join('');
  // fav toggle
  S.historyEl.querySelectorAll('[data-act="hist-fav"]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const row = btn.closest('.radio-history-row');
      const uuid = row?.dataset.histUuid;
      const name = row?.dataset.histName;
      const url = row?.dataset.histUrl;
      if (!uuid) return;
      const st = { stationuuid: uuid, name: name, url: url, url_resolved: url };
      toggleFavorite(st);
      renderHistory();
    });
  });
  // click to play
  S.historyEl.querySelectorAll('.radio-history-row').forEach(row => {
    row.addEventListener('click', () => {
      const url = row.dataset.histUrl;
      const name = row.dataset.histName;
      const uuid = row.dataset.histUuid;
      if (!url) return;
      playStationObject({ stationuuid: uuid, name: name, url: url, url_resolved: url });
      if (S.nowPlayingEl) { S.nowPlayingEl.hidden = false; S.nowPlayingEl.innerHTML = `<span class="radio-nowplaying-name">${esc(name || 'Unknown')}</span><button type="button" class="radio-nowplaying-stop" aria-label="Stop">⏹ Stop</button>`; const b = S.nowPlayingEl.querySelector('.radio-nowplaying-stop'); if (b) b.addEventListener('click', stopPlayback); }
    });
  });
}

function favRowHtml(st) {
  const meta = [st.country, (st.tags || '').split(',').filter(Boolean).slice(0,2).join(', '), st.bitrate ? `${st.bitrate}k` : ''].filter(Boolean).join(' · ');
  const playing = !!(S.playingStation && S.playingStation.stationuuid && S.playingStation.stationuuid === st.stationuuid);
  return `<div class="radio-row${playing ? ' is-playing' : ''}" data-fav-uuid="${esc(st.stationuuid || '')}" role="button" tabindex="0">
    <button type="button" class="radio-play" data-act="fav-play" data-uuid="${esc(st.stationuuid || '')}" data-url="${esc(st.url_resolved || st.url || '')}" data-name="${esc(st.name || '')}" aria-label="Play ${esc(st.name || '')}">${playing ? '❚❚' : '▶'}</button>
    <div class="radio-info">
      <div class="radio-name">${esc(st.name || 'Unknown')}</div>
      <div class="radio-meta">${esc(meta)}</div>
    </div>
    <button type="button" class="radio-fav is-fav" data-act="fav-row" data-uuid="${esc(st.stationuuid || '')}" aria-label="Unfavorite">★</button>
  </div>`;
}

function stationRowHtml(st, i) {
  const fav = isFav(st.stationuuid);
  const dead = st._dead;
  const playing = i === S.playing;
  const tags = (st.tags || '').split(',').filter(Boolean).slice(0, 2).join(', ');
  const meta = [st.country, tags, st.bitrate ? `${st.bitrate}k` : ''].filter(Boolean).join(' · ');
  return `<div class="radio-row${playing ? ' is-playing' : ''}${dead ? ' is-dead' : ''}" data-idx="${i}" role="button" tabindex="0">
    <button type="button" class="radio-play" data-act="play" data-idx="${i}" aria-label="${playing ? 'Stop' : 'Play'} ${esc(st.name || '')}">${playing ? '❚❚' : '▶'}</button>
    <div class="radio-info">
      <div class="radio-name">${esc(st.name || 'Unknown station')}</div>
      <div class="radio-meta">${esc(meta)}</div>
    </div>
    <button type="button" class="radio-fav${fav ? ' is-fav' : ''}" data-act="fav" data-idx="${i}" aria-label="Favorite">${fav ? '★' : '☆'}</button>
  </div>`;
}

async function doGlobalSearch() {
  const q = (S.searchInput?.value || '').trim();
  if (!q) return;
  if (S.fetchMode !== 'search') { S.preSearchMode = S.fetchMode; S.preSearchStations = [...S.stations]; }
  S.loading = true; S.lastKey = ''; S.lastLat = null; S.lastLon = null; S.lastFetchMs = 0;
  renderList();
  const pf = S.ctx?.proxyFetch ? (u) => S.ctx.proxyFetch(u) : (u) => fetch(u);
  const tryEndpoint = async (param) => {
    try {
      const url = `https://de1.api.radio-browser.info/json/stations/search?${param}=${encodeURIComponent(q)}&order=votes&reverse=true&hidebroken=true&limit=1000`;
      const res = await pf(url);
      if (res && res.ok) { const d = await res.json(); if (Array.isArray(d)) return d.filter(isHttpsStation); }
    } catch (e) {}
    return [];
  };
  // Try name, tag, country, countrycode (dedup by stationuuid).
  const seen = new Set();
  let data = [];
  for (const param of ['name', 'tag', 'country', 'countrycode']) {
    const r = await tryEndpoint(param);
    for (const st of r) {
      if (!seen.has(st.stationuuid)) { seen.add(st.stationuuid); data.push(st); }
    }
    if (data.length >= 50) break;
  }
  // Sort search results: current region, then current country, then the rest.
  // Within each tier, higher-voted stations come first.
  const curState = (S.lastState || '').toLowerCase().trim();
  const curCountry = (S.lastCountry || '').toUpperCase().trim();
  const tierOf = (st) => {
    const stState = (st.state || '').toLowerCase().trim();
    const stCountry = (st.countrycode || '').toUpperCase().trim() || (st.country || '').toUpperCase().trim();
    if (curState && stState && (stState === curState || stState.includes(curState) || curState.includes(stState))) return 0;
    if (curCountry && stCountry && stCountry === curCountry) return 1;
    return 2;
  };
  data.sort((a, b) => {
    const ta = tierOf(a); const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    const va = Number(a.votes) || 0; const vb = Number(b.votes) || 0;
    if (vb !== va) return vb - va;
    return 0;
  });
  const prevPlayingUuid2 = (S.playing >= 0 && S.stations[S.playing]) ? S.stations[S.playing].stationuuid : null;
  S.stations = data;
  S.fetchMode = 'search';
  if (prevPlayingUuid2) {
    const ni = data.findIndex(x => x.stationuuid === prevPlayingUuid2);
    if (ni >= 0) { S.playing = ni; S.playingStation = data[ni] || null; }
    else { S.playing = -1; if (S.audio) { try { S.audio.pause(); } catch (e) {} } /* keep playingStation (fav) */ }
  }
  S.fetchArg = q;
  S.offset = 0;
  S.hasMore = (data.length >= 1000);
  S.searchQuery = q.toLowerCase();
  S.loading = false;
  if (S.regionEl) S.regionEl.textContent = data.length ? `${data.length} results` : 'No matches';
  renderList();
}

async function loadMore() {
  if (!S.hasMore || S.loading) return;
  if (!S.allCountryStations.length) return;
  S.loading = true;
  renderList();
  const pt = currentCenter();
  const existing = new Set(S.stations.map(x => x.stationuuid));
  // Try successively wider radii until we find new stations or exhaust.
  const levels = [];
  if (S.currentRadius === 200) levels.push(500, Infinity);
  else if (S.currentRadius === 500) levels.push(Infinity);
  else levels.push(Infinity);
  let added = [];
  let newRadius = S.currentRadius;
  for (const r of levels) {
    const filtered = S.allCountryStations.filter(st => {
      const la = parseFloat(st.geo_lat); const lo = parseFloat(st.geo_long);
      if (!Number.isFinite(la) || !Number.isFinite(lo)) return r === Infinity; // include non-geo only at Infinity
      if (r === Infinity) return true;
      return pt ? haversineKm(+pt.lat, +pt.lon, la, lo) <= r : true;
    });
    const toAdd = filtered.filter(st => !existing.has(st.stationuuid));
    if (toAdd.length) { added = toAdd; newRadius = r; break; }
    newRadius = r;
  }
  if (!added.length) {
    // include all remaining country stations as last resort
    const remaining = S.allCountryStations.filter(st => !existing.has(st.stationuuid));
    if (remaining.length) { added = remaining; newRadius = Infinity; }
  }
  S.currentRadius = newRadius;
  S.stations = S.stations.concat(added);
  const shown = new Set(S.stations.map(x => x.stationuuid));
  const geoAll = S.allCountryStations.filter(st => { const la=parseFloat(st.geo_lat); const lo=parseFloat(st.geo_long); return Number.isFinite(la)&&Number.isFinite(lo); });
  S.hasMore = geoAll.some(st => !shown.has(st.stationuuid)) || S.allCountryStations.some(st => !shown.has(st.stationuuid));
  // If no new stations were added, stop further attempts.
  if (!added.length) S.hasMore = false;
  S.loading = false;
  renderList();
}

function renderList() {
  if (!S.listEl) return;
  if (S.loading) {
    S.listEl.innerHTML = `<div class="radio-empty">Loading stations…</div>`;
    return;
  }
  const q = S.searchQuery;
  // Build favorite rows (always shown, even if not in current location list).
  const favStations = (S.favorites || []).filter(Boolean);
  const favFiltered = q ? favStations.filter(st => {
    const hay = `${st.name || ''} ${st.tags || ''} ${st.country || ''} ${st.state || ''}`.toLowerCase();
    return hay.includes(q);
  }) : favStations;
  // Location stations excluding favorites.
  const locStations = (S.stations || []).filter(st => !isFav(st.stationuuid));
  const locFiltered = q ? locStations.filter(st => {
    const hay = `${st.name || ''} ${st.tags || ''} ${st.country || ''} ${st.state || ''}`.toLowerCase();
    return hay.includes(q);
  }) : locStations;

  // Favorites live in their own scroll container so they don't scroll away
  // when the nearby list scrolls.
  if (S.favListEl) {
    if (favFiltered.length) {
      S.favListEl.innerHTML = `<summary class="radio-section">★ Favorites</summary>` + favFiltered.map(st => favRowHtml(st)).join('');
      S.favListEl.hidden = false;
      S.favListEl.open = (S.sectionOpen.fav !== false);
    } else {
      S.favListEl.innerHTML = '';
      S.favListEl.hidden = true;
    }
  }
  let html = '';
  if (!favFiltered.length && !locFiltered.length) {
    if (S.stations.length || (S.favorites || []).length) {
      html = `<div class="radio-empty">No stations match “${esc(S.searchQuery || '')}”.</div>`;
    } else {
      html = `<div class="radio-empty">No stations found nearby. Try panning.</div>`;
    }
  } else if (locFiltered.length) {
    html = locFiltered.map(st => {
      const i = S.stations.indexOf(st);
      return stationRowHtml(st, i >= 0 ? i : 0);
    }).join('');
  }
  if (S.listEl) S.listEl.innerHTML = html;
 
  // wire fav toggles in favorite rows (now in favListEl)
  if (S.favListEl) {
    S.favListEl.querySelectorAll('[data-act="fav-row"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const uuid = btn.dataset.uuid;
        const st = (S.favorites || []).find(f => f.stationuuid === uuid);
        if (st) toggleFavorite(st);
      });
    });
  }
}

function ensureRadioDom() {
  const wrap = S.ctx?.$ ? S.ctx.$('mapWrap') : document.getElementById('mapWrap');
  if (!wrap) return null;
  if (S.el) return S.el;
  const el = document.createElement('div');
  el.className = 'radio-panel';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Internet radio');
  el.hidden = true;
  el.innerHTML =
    `<div class="radio-head">` +
      `<span class="radio-title">Radio</span>` +
      `<span class="radio-region"></span>` +
      `<button type="button" class="radio-refresh" aria-label="Refresh stations for this area" title="Refresh">↻</button>` +
      `<button type="button" class="radio-collapse" aria-label="Collapse radio panel" title="Collapse"><svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 6l5 5 5-5"/></svg></button>` +
    `</div>` +
    `<div class="radio-body">` +
      `<div class="radio-search-row">` +
        `<input type="search" class="radio-search" placeholder="Search name, genre, country…" aria-label="Search stations">` +
        `<button type="button" class="radio-search-clear" aria-label="Clear search" title="Clear">×</button>` +
        `<button type="button" class="radio-search-btn" aria-label="Search all stations">⌕</button>` +
      `</div>` +
      `<details class="radio-fav-list" open></details>` +
      `<div class="radio-list"></div>` +
    `</div>` +
    `<details class="radio-history">` +
      `<summary>History</summary>` +
      `<div class="radio-history-list"></div>` +
    `</details>` +
    `<div class="radio-foot">` +
      `<button type="button" class="radio-skip" data-act="prev" aria-label="Previous station">‹</button>` +
      `<span class="radio-status">Stopped</span>` +
      `<button type="button" class="radio-skip" data-act="next" aria-label="Next station">›</button>` +
      `<button type="button" class="radio-playpause" aria-label="Play or pause">▶</button>` +
      `<button type="button" class="radio-random" aria-label="Play a random station" title="Random">🔀</button>` +
      `<button type="button" class="radio-fav-foot" aria-label="Favorite current station" title="Favorite">☆</button>` +
    `</div>`;
  wrap.appendChild(el);
  S.el = el;
  S.listEl = el.querySelector('.radio-list');
  S.favListEl = el.querySelector('.radio-fav-list');
  if (S.favListEl) {
    S.favListEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    S.favListEl.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
    S.favListEl.addEventListener('toggle', () => { S.sectionOpen.fav = S.favListEl.open; });
    // delegation for favorite rows
    S.favListEl.addEventListener('click', (e) => {
      const favPlay = e.target.closest?.('[data-act="fav-play"]');
      if (favPlay) {
        const url = favPlay.dataset.url;
        const name = favPlay.dataset.name;
        const uuid = favPlay.dataset.uuid;
        if (!url) return;
        const st = (S.favorites || []).find(f => f.stationuuid === uuid) || { stationuuid: uuid, name: name, url: url, url_resolved: url };
        if (uuid && S.playingStation && S.playingStation.stationuuid === uuid) { stopPlayback(); return; }
        playStationObject(st);
        return;
      }
      const favBtn = e.target.closest?.('[data-act="fav-row"]');
      if (favBtn) {
        e.stopPropagation();
        const uuid = favBtn.dataset.uuid;
        const st = (S.favorites || []).find(f => f.stationuuid === uuid);
        if (st) toggleFavorite(st);
        return;
      }
      const row = e.target.closest?.('.radio-row');
      if (row && row.dataset.favUuid) {
        const st = (S.favorites || []).find(f => f.stationuuid === row.dataset.favUuid);
        if (st) {
          if (S.playingStation && S.playingStation.stationuuid === st.stationuuid) { stopPlayback(); return; }
          playStationObject(st);
        }
        return;
      }
    });
  }
  if (S.listEl) {
    // Keep wheel/touch scrolling inside the list instead of zooming the map.
    S.listEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    S.listEl.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
  }
  S.searchInput = el.querySelector('.radio-search');
  S.searchClearBtn = el.querySelector('.radio-search-clear');
  S.searchBtn = el.querySelector('.radio-search-btn');
  S.historyEl = el.querySelector('.radio-history-list');
  S.statusEl = el.querySelector('.radio-status');
  S.playPauseBtn = el.querySelector('.radio-playpause');
  S.randomBtn = el.querySelector('.radio-random');
  S.favBtn = el.querySelector('.radio-fav-foot');
  if (S.searchInput) {
    S.searchInput.addEventListener('input', () => {
      const v = S.searchInput.value.trim();
      S.searchQuery = v.toLowerCase();
      if (v === '' && S.fetchMode === 'search') {
        // restore location-based list
        S.fetchMode = S.preSearchMode || 'country';
        S.stations = [...(S.preSearchStations.length ? S.preSearchStations : (S.locationStations || []))];
        S.searchQuery = '';
        S.hasMore = (S.stations.length >= 1000);
        if (S.regionEl) S.regionEl.textContent = S.stations.length ? `${S.stations.length} stations` : 'No stations nearby';
        renderList();
        return;
      }
      renderList();
    });
    S.searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doGlobalSearch(); } });
  }
  if (S.searchBtn) S.searchBtn.addEventListener('click', doGlobalSearch);
  // Infinite scroll: load more when reaching bottom of the list.
  if (S.listEl) {
    S.listEl.addEventListener('scroll', () => {
      if (!S.hasMore || S.loading) return;
      if (S.listEl.scrollTop + S.listEl.clientHeight >= S.listEl.scrollHeight - 40) {
        loadMore();
      }
    });
    S.listEl.addEventListener('toggle', (e) => {
      const d = e.target && e.target.closest ? e.target.closest('.radio-section-details') : null;
      if (!d) return;
      const key = d.dataset.section;
      if (key === 'fav' || key === 'nearby') {
        S.sectionOpen[key] = d.open;
      }
    }, true);
  }
  if (S.playPauseBtn) { S.playPauseBtn.addEventListener('click', togglePlayPause); }
  if (S.randomBtn) { S.randomBtn.addEventListener('click', playRandom); }
  if (S.favBtn) { S.favBtn.addEventListener('click', () => {
    const st = currentStation();
    if (!st) return;
    if (S.playingStation && S.playingStation.stationuuid === st.stationuuid && S.playing < 0) {
      // toggle
    }
    toggleFavorite(st);
    updateFavButton();
  }); }
  if (S.searchClearBtn) S.searchClearBtn.addEventListener('click', () => {
    if (S.searchInput) S.searchInput.value = '';
    S.searchQuery = '';
    if (S.fetchMode === 'search') {
      S.fetchMode = S.preSearchMode || 'country';
      S.stations = [...(S.preSearchStations.length ? S.preSearchStations : (S.locationStations || []))];
      S.hasMore = (S.stations.length >= 1000);
      if (S.regionEl) S.regionEl.textContent = S.stations.length ? `${S.stations.length} stations` : 'No stations nearby';
    }
    renderList();
    S.searchInput?.focus();
  });
  renderHistory();
  S.regionEl = el.querySelector('.radio-region');

  // collapse
  el.querySelector('.radio-collapse').addEventListener('click', () => setRadioCollapsed(true));
  const rb = el.querySelector('.radio-refresh');
  if (rb) rb.addEventListener('click', () => {
    S.lastKey = ''; S.lastLat = null; S.lastLon = null; S.lastFetchMs = 0;
    const pt = currentCenter();
    if (pt) fetchStations(pt);
  });
  // foot buttons
  el.querySelectorAll('[data-act="prev"]').forEach(b => b.addEventListener('click', skipPrev));
  el.querySelectorAll('[data-act="next"]').forEach(b => b.addEventListener('click', skipNext));
  // list clicks (delegation)
  S.listEl.addEventListener('click', e => {
    const playBtn = e.target.closest?.('[data-act="play"]');
    const favBtn = e.target.closest?.('[data-act="fav"]');
    if (playBtn) {
      const i = parseInt(playBtn.dataset.idx, 10);
      if (i === S.playing) stopPlayback(); else playIndex(i);
      return;
    }
    if (favBtn) {
      const i = parseInt(favBtn.dataset.idx, 10);
      const st = S.stations[i];
      if (st) toggleFavorite(st);
      return;
    }
    const favPlay = e.target.closest?.('[data-act="fav-play"]');
    if (favPlay) {
      const url = favPlay.dataset.url;
      const name = favPlay.dataset.name;
      const uuid = favPlay.dataset.uuid;
      if (!url) return;
      const st = (S.favorites || []).find(f => f.stationuuid === uuid) || { stationuuid: uuid, name: name, url: url, url_resolved: url };
      if (uuid && S.playingStation && S.playingStation.stationuuid === uuid) { stopPlayback(); return; }
      playStationObject(st);
      return;
    }
    const row = e.target.closest?.('.radio-row');
    if (row) {
      if (row.dataset.favUuid) {
        const st = (S.favorites || []).find(f => f.stationuuid === row.dataset.favUuid);
        if (st) {
          if (S.playingStation && S.playingStation.stationuuid === st.stationuuid) { stopPlayback(); return; }
          playStationObject(st);
        }
        return;
      }
      const i = parseInt(row.dataset.idx, 10);
      if (Number.isNaN(i)) return;
      if (i === S.playing) stopPlayback(); else playIndex(i);
    }
  });
  // keyboard
  S.listEl.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest?.('.radio-row');
    if (!row) return;
    e.preventDefault();
    const i = parseInt(row.dataset.idx, 10);
    if (i === S.playing) stopPlayback(); else playIndex(i);
  });

  // Native scrolling gives momentum/flick. The aircraft-list swipe gesture is
  // already suppressed for .radio-panel via the mobile-ui exclusion list, so
  // we do not need to preventDefault here (which would kill flick scrolling).

  // keep radio above others while interacting
  el.addEventListener('pointerdown', () => { S.ctx?.bringToFront?.(el); }, true);

  // drag from head
  const head = el.querySelector('.radio-head');
  head.addEventListener('pointerdown', e => {
    if (e.target.closest?.('button')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const wrap = S.ctx?.$ ? S.ctx.$('mapWrap') : document.getElementById('mapWrap');
    if (!wrap) return;
    e.preventDefault();
    const wrapRect = wrap.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    S.drag = {
      pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      startLeft: elRect.left - wrapRect.left,
      startTop: elRect.top - wrapRect.top,
      width: elRect.width, height: elRect.height,
      handle: el,
    };
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    el.style.bottom = 'auto';
    S.ctx?.bringToFront?.(el);
  });
  el.addEventListener('pointermove', e => {
    if (!S.drag || e.pointerId !== S.drag.pointerId) return;
    e.preventDefault();
    const wrap = S.ctx?.$ ? S.ctx.$('mapWrap') : document.getElementById('mapWrap');
    if (!wrap) return;
    const maxLeft = Math.max(4, wrap.clientWidth - S.drag.width - 4);
    const maxTop = Math.max(4, wrap.clientHeight - S.drag.height - 4);
    const pos = {
      left: Math.min(maxLeft, Math.max(4, S.drag.startLeft + e.clientX - S.drag.startX)),
      top: Math.min(maxTop, Math.max(4, S.drag.startTop + e.clientY - S.drag.startY)),
      w: wrap.clientWidth, h: wrap.clientHeight,
    };
    S.pos = pos;
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.style.transform = 'none';
  });
  const stopDrag = e => {
    if (!S.drag || e.pointerId !== S.drag.pointerId) return;
    try { S.drag.handle.releasePointerCapture(e.pointerId); } catch (err) {}
    S.drag = null;
    try { localStorage.setItem(LS_POS, JSON.stringify(S.pos)); } catch (err) {}
  };
  window.addEventListener('pointerup', stopDrag);
  window.addEventListener('pointercancel', stopDrag);

  // apply saved pos
  if (S.pos) {
    const vh = window.innerHeight || 800;
    if (S.pos.top < 0 || S.pos.top > vh - 40) { S.pos = null; try { localStorage.removeItem(LS_POS); } catch (e) {} }
    else {
      el.style.left = `${S.pos.left}px`;
      el.style.top = `${S.pos.top}px`;
      el.style.bottom = 'auto';
      el.style.transform = 'none';
    }
  }

  return el;
}

function syncRadioPanel() {
  if (!S.ctx) return;
  const on = !!S.ctx.overlayEnabled?.();
  if (!on) {
    if (S.el) S.el.hidden = true;
    S.on = false;
    S.ctx?.syncLauncher?.(false);
    return;
  }
  S.on = true;
  if (S.collapsed) {
    if (S.el) S.el.hidden = true;
    S.ctx?.syncLauncher?.(true);
    return;
  }
  const el = ensureRadioDom();
  if (!el) return;
  const wasHidden = !el || el.hidden;
  el.hidden = false;
  S.ctx?.syncLauncher?.(false);
  if (wasHidden) S.ctx?.bringToFront?.(el);
  renderList();
  // Fetch only when just opened or camera is not locked. While locked, never
  // refetch on the periodic sync (avoids reload spam during cine/chase/fpv).
  if (wasHidden || !cameraLocked()) {
    const pt = currentCenter();
    if (pt) fetchStations(pt);
    else setTimeout(() => { const p2 = currentCenter(); if (p2 && (wasHidden || !cameraLocked())) fetchStations(p2); }, 500);
  }
}

function setRadioCollapsed(collapsed) {
  S.collapsed = !!collapsed;
  lsSet(LS_COLLAPSED, S.collapsed ? '1' : '0');
  if (!S.collapsed) { S.lastKey = ''; S.lastLat = null; S.lastLon = null; S.lastFetchMs = 0; }
  syncRadioPanel();
  if (!S.collapsed) {
    const el = S.el;
    if (el) S.ctx?.bringToFront?.(el);
    const pt = currentCenter();
    if (pt) fetchStations(pt);
  }
}

function openRadioPanel() {
  setRadioCollapsed(false);
}

function radioMaybeRefresh() {
  if (!S.ctx) return;
  syncRadioPanel();
  if (S.collapsed || !S.el || S.el.hidden) return;
  if (!S.ctx.overlayEnabled?.()) return;
  if (cameraLocked()) return;
  const pt = currentCenter();
  if (!pt) return;
  const key = roundKey(pt);
  let movedFar = false;
  if (S.lastLat != null && S.lastLon != null) {
    if (Math.abs(+pt.lat - S.lastLat) > 0.1 || Math.abs(+pt.lon - S.lastLon) > 0.1) movedFar = true;
  }
  if (key !== S.lastKey || movedFar) {
    fetchStations(pt);
  }
}

export function initRadio(c) {
  S.ctx = c;
  try {
    const col = lsGet(LS_COLLAPSED);
    S.collapsed = col == null ? true : col === '1';
    const p = lsGet(LS_POS);
    if (p) { try {
      const pp = JSON.parse(p);
      const vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
      if (pp && Number.isFinite(pp.top) && pp.top >= 0 && pp.top < vh - 40 && Number.isFinite(pp.left) && pp.left >= 0) S.pos = pp;
      else { S.pos = null; try { localStorage.removeItem(LS_POS); } catch (e) {} }
    } catch (e) { S.pos = null; } }
    const fav = lsGet(LS_FAVORITES);
    if (fav) { try {
      const parsed = JSON.parse(fav);
      if (Array.isArray(parsed)) {
        S.favorites = parsed.map(x => (typeof x === 'string' ? { stationuuid: x } : x))
          .filter(f => f && f.stationuuid && f.name && (f.url || f.url_resolved) && isHttpsStation(f));
      }
    } catch (e) { S.favorites = []; } }
    const hist = lsGet(LS_HISTORY);
    if (hist) { try { S.history = JSON.parse(hist); } catch (e) { S.history = []; } }
    if (!Array.isArray(S.history)) S.history = [];
    const c = lsGet(LS_CACHE);
    if (c) { try { const cc = JSON.parse(c); if (cc && Array.isArray(cc.stations) && Array.isArray(cc.all) && cc.ts && Date.now() - cc.ts < 3600000) { S.stations = (cc.stations || []).filter(isHttpsStation); S.locationStations = [...S.stations]; S.allCountryStations = (Array.isArray(cc.all) ? cc.all : [...(cc.stations || [])]).filter(isHttpsStation); S.currentRadius = cc.radius || 200; const shown = new Set(S.stations.map(x => x.stationuuid)); S.hasMore = S.allCountryStations.some(st => !shown.has(st.stationuuid)); S.cacheTs = cc.ts; S.cacheKey = cc.key || ''; S.lastKey = cc.key || ''; S.lastLat = cc.lat; S.lastLon = cc.lon; S.lastFetchMs = cc.ts; } } catch (e) {} }
  } catch (e) {}
  syncRadioPanel();
  // No auto-refetch on every camera move (live follow moves the map
  // continuously and would spam the API). The tick-based refresh below plus
  // the manual refresh button cover viewport changes.
}

function getRadioShareState() {
  let st = null;
  if (S.playing >= 0 && S.stations && S.stations[S.playing]) st = S.stations[S.playing];
  else if (S.playingStation) st = S.playingStation;
  if (!st) return null;
  const url = st.url_resolved || st.url || '';
  const uuid = st.stationuuid || '';
  if (!uuid && !url) return null;
  // A selected station is shareable even when paused: recipients only get
  // the tap-to-play prompt, never autoplay, so paused must not drop it.
  return { uuid, name: st.name || '', url, playing: true };
}

async function fetchStationByUuid(uuid) {
  if (!uuid) return null;
  try {
    const res = await proxyFetch(`https://de1.api.radio-browser.info/json/stations/byuuid/${encodeURIComponent(uuid)}`);
    if (!res?.ok) return null;
    const data = await res.json().catch(() => null);
    const st = Array.isArray(data) ? data[0] : (data && data.stationuuid ? data : null);
    return st && (st.url_resolved || st.url) ? st : null;
  } catch (_) { return null; }
}

// Fill name/url on a shared-station snapshot (extended-comma rad= tokens
// carry only the uuid). Order: loaded list, history/favorites, API lookup.
async function resolveSharedStation(station) {
  if (!station) return station;
  const uuid = String(station.uuid || '');
  const apply = (src) => {
    if (!src) return;
    if (!station.name && src.name) station.name = src.name;
    const u = src.url_resolved || src.url || '';
    if (!station.url && u) station.url = u;
  };
  if (uuid) {
    const inList = S.stations.find(s => s.stationuuid === uuid);
    if (inList) { apply(inList); return station; }
    const known = [...(S.history || []), ...(S.favorites || [])].find(s => s.stationuuid === uuid);
    if (known) { apply(known); return station; }
  }
  if (!station.url && uuid) apply(await fetchStationByUuid(uuid));
  return station;
}

async function playRadioStationSnapshot(station) {
  if (!station || (!station.uuid && !station.url)) return false;
  await resolveSharedStation(station);
  const uuid = String(station.uuid || '');
  const url = String(station.url || '');
  if (url && !/^https:\/\//i.test(url)) return false;
  const name = String(station.name || 'Shared station');
  // Find in known stations first.
  let idx = uuid ? S.stations.findIndex(s => s.stationuuid === uuid) : -1;
  if (idx < 0 && url) idx = S.stations.findIndex(s => (s.url_resolved || s.url) === url);
  if (idx < 0) {
    if (!url) return false;
    const stub = { stationuuid: uuid || `shared:${url}`, name, url_resolved: url, url, country: '' };
    S.stations.unshift(stub);
    idx = 0;
  }
  const target = S.stations[idx];
  if (!target || !(target.url_resolved || target.url)) return false;
  playIndex(idx);
  return true;
}

function promptSharedRadioStation(station) {
  if (!station || (!station.uuid && !station.url)) return;
  if (S._sharedPromptEl) { try { S._sharedPromptEl.remove(); } catch (_) {} S._sharedPromptEl = null; }
  const wrap = S.ctx?.$ ? S.ctx.$('mapWrap') : document.getElementById('mapWrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'radio-shared-prompt';
  const name = String(station.name || 'Radio station');
  el.innerHTML = `<span class="radio-shared-prompt-text">Play radio: <b>${esc(name)}</b>?</span>` +
    `<button type="button" class="comp-btn" data-act="play">Play</button>` +
    `<button type="button" class="comp-btn" data-act="dismiss" aria-label="Dismiss">×</button>`;
  el.addEventListener('click', (e) => {
    const act = e.target?.closest?.('[data-act]')?.dataset?.act;
    if (act === 'play') {
      const btn = e.target?.closest?.('[data-act="play"]');
      if (btn) { btn.disabled = true; btn.textContent = '…'; }
      playRadioStationSnapshot(station).then((ok) => {
        if (ok) { el.remove(); S._sharedPromptEl = null; return; }
        if (btn) { btn.disabled = false; btn.textContent = 'Play'; }
        const txt = el.querySelector('.radio-shared-prompt-text');
        if (txt) txt.textContent = 'Could not load that station.';
      }, () => { if (btn) { btn.disabled = false; btn.textContent = 'Play'; } });
    } else if (act === 'dismiss') {
      el.remove(); S._sharedPromptEl = null;
    }
  });
  wrap.appendChild(el);
  S._sharedPromptEl = el;
  // Resolve the real station name in the background when the share carried
  // only a uuid (extended-comma rad= token).
  if (!station.name && station.uuid) {
    resolveSharedStation(station).then(() => {
      if (S._sharedPromptEl === el && station.name) {
        const txt = el.querySelector('.radio-shared-prompt-text');
        if (txt) txt.innerHTML = `Play radio: <b>${esc(station.name)}</b>?`;
      }
    }).catch(() => {});
  }
  // Auto-dismiss after 20s (no autoplay).
  setTimeout(() => { if (S._sharedPromptEl === el) { try { el.remove(); } catch (_) {} S._sharedPromptEl = null; } }, 20000);
}

export { syncRadioPanel, setRadioCollapsed, openRadioPanel, radioMaybeRefresh, getRadioShareState, promptSharedRadioStation };
