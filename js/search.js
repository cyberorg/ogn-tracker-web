// Aircraft search: token/text matching, the 24h server-side fallback, the
// shared search panel UI and fit-to-results. Extracted from app.js Dec 21 2026.
// initSearch(ctx) receives getters for live state; the search text cache is
// invalidated from app.js through bumpSearchTextEpoch().

let ctx = null;

let search24hResults = [];   // aircraft found outside the viewport via the 24h search fallback
let search24hSeq = 0;

// --- Shared search panel UI -------------------------------------------------
// One search, always: the shared search control lives in the Competition head
// while a competition is shown, otherwise in the aircraft list head. The comp
// head's visibility is owned by comp.js, so observe it rather than polling.
let searchPanel = null;
let searchToggle = null;
let listSearchHost = null;
let compSearchHost = null;
let searchTimer = null;

function syncSharedSearchPlacement() {
  if (!searchToggle || !searchPanel || !listSearchHost) return;
  const host = compSearchHost && !compSearchHost.hidden ? compSearchHost : listSearchHost;
  if (searchToggle.parentElement === host) return;
  host.appendChild(searchToggle);
  host.appendChild(searchPanel);
}

function openSearchPanel() {
  if (!searchPanel || !searchToggle) return;
  searchPanel.hidden = false;
  searchToggle.setAttribute('aria-expanded', 'true');
  searchToggle.classList.add('active');
  updateSearchUi();
  const input = ctx.$('search');
  input.focus();
  input.select();
}

function closeSearchPanel(restoreFocus = false) {
  if (!searchPanel || searchPanel.hidden || !searchToggle) return;
  searchPanel.hidden = true;
  searchToggle.setAttribute('aria-expanded', 'false');
  searchToggle.classList.remove('active');
  if (restoreFocus) searchToggle.focus();
}

function bindSearchUi() {
  searchPanel = ctx.$('searchPanel');
  searchToggle = ctx.$('btnSearchToggle');
  listSearchHost = document.querySelector('.list-head-actions');
  compSearchHost = ctx.$('compSectionHead');
  syncSharedSearchPlacement();
  if (compSearchHost) {
    try {
      new MutationObserver(syncSharedSearchPlacement)
        .observe(compSearchHost, { attributes: true, attributeFilter: ['hidden'] });
    } catch (_) {}
  }
  searchToggle?.addEventListener('click', event => {
    event.stopPropagation();
    if (searchPanel.hidden) openSearchPanel();
    else closeSearchPanel(true);
  });
  ctx.$('search').addEventListener('input', () => {
    updateSearchUi();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = ctx.$('search').value.trim();
      ctx.clearHashSelectionBypass();
      ctx.render();
      if (!q) {
        clearSearch24h();
        ctx.render();
        return;
      }
      if (hasViewportSearchMatches()) {
        if (search24hResults.length) { clearSearch24h(); ctx.render(); }
      } else {
        fetchSearch24h(q);
      }
    }, 120);
  });
}

export function initSearch(c) {
  ctx = c;
  bindSearchUi();
}

export function bumpSearchTextEpoch() {
  searchTextEpoch++;
}

function updateSearchUi() {
  const has = ctx.$('search').value.trim().length > 0;
  ctx.$('btnSearchToggle')?.classList.toggle('has-query', has);
  // One shared search: the same query filters the competition participant
  // cards (comp.js owns that filter; a stale comp.js just has no hook).
  if (typeof ctx.setCompSearchQuery === 'function') ctx.setCompSearchQuery(ctx.$('search').value);
  ctx.updateFilterBadge();
}

function fitToResults() {
  const visible = ctx.filtered();
  const pts = visible.filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon)).map(a => [a.lat, a.lon]);
  if (!pts.length) {
    ctx.showToast('No visible results to fit');
    return;
  }
  if (pts.length === 1) {
    ctx.map().setView(pts[0], Math.max(ctx.map().getZoom(), 12));
  } else {
    const bounds = L.latLngBounds(pts);
    ctx.map().fitBounds(bounds.pad(0.15), { maxZoom: 13 });
  }
}

function aircraftSearchTokens(q) {
  return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
}

// Search text is rebuilt for every aircraft on every filtered() pass (several
// per render); cache per object, invalidated whenever live data is rebuilt.
let searchTextEpoch = 0;
const searchTextCache = new WeakMap();
function aircraftSearchText(a) {
  const cached = searchTextCache.get(a);
  if (cached && cached.epoch === searchTextEpoch) return cached.text;
  const values = [ctx.displayName(a), a.streamName, a.callsign, a.registration,
    a.model, ctx.typeName(a), a.id, a.ognId, a.ddbId, a.address, a.liveLabel];
  for (const key of [a.address, a.ddbId, a.id, a.ognId]) {
    const cachedName = ctx.nameCache().get(String(key || '').trim().toLowerCase());
    if (cachedName) values.push(cachedName);
  }
  const text = values.filter(Boolean).map(v => String(v).toLowerCase()).join(' ');
  searchTextCache.set(a, { epoch: searchTextEpoch, text });
  return text;
}

function matchesAircraftSearch(a, q) {
  const tokens = aircraftSearchTokens(q);
  if (!tokens.length) return true;
  const text = aircraftSearchText(a);
  return tokens.every(token => text.includes(token));
}

function hasViewportSearchMatches(visible = null, bounds = null) {
  const rows = visible || ctx.filtered();
  const b = bounds || ctx.currentBounds();
  return rows.some(a => ctx.isInCurrentViewport(a.lat, a.lon, b, a.altitude));
}

function clearSearch24h() {
  search24hSeq++;
  search24hResults = [];
  for (const m of ctx.searchResultMarkers().values()) {
    ctx.forgetPopupForMarker(m);
    ctx.searchResultGroup().removeLayer(m);
  }
  ctx.searchResultMarkers().clear();
}

async function fetchSearch24h(q) {
  const key = q.trim().toLowerCase();
  const seq = ++search24hSeq;
  if (!key) { search24hResults = []; ctx.render(); return; }
  try {
    const res = await ctx.proxyFetch(`ogn-proxy.php?search=1&q=${encodeURIComponent(key)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('24h search failed');
    const data = await res.json();
    if (seq !== search24hSeq || ctx.$('search').value.trim().toLowerCase() !== key) return;
    search24hResults = (Array.isArray(data.results) ? data.results : []).map(r => {
      const a = ctx.parseAprsLine(String(r.raw || ''), (Number(r.timestamp) || 0) * 1000);
      if (!a || a.__telemetryOnly || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
      a.aprsPacket = String(r.raw || '');
      a.aprsReceivedAt = Number(r.timestamp) || 0;
      if (r.name) a.streamName = ctx.cleanName(r.name);
      if (r.callsign) a.callsign = String(r.callsign);
      if (r.registration) a.registration = String(r.registration);
      if (r.model) a.model = String(r.model);
      if (r.aircraft_type !== '') a.ddbAircraftType = String(r.aircraft_type);
      a.search24h = true;
      ctx.applyCachedAircraftMeta(a);
      return a;
    }).filter(Boolean);
    ctx.render();
  } catch (e) {
    if (seq === search24hSeq) { search24hResults = []; ctx.render(); }
  }
}

function effectiveSearch24hResults() {
  const liveByKey = new Map();
  for (const a of ctx.aircraft()) {
    const key = ctx.deviceGroupKey(a);
    const prev = liveByKey.get(key);
    if (!prev || (a.receivedAtMs || 0) >= (prev.receivedAtMs || 0)) liveByKey.set(key, a);
  }
  return search24hResults.filter(r => {
    const live = liveByKey.get(ctx.deviceGroupKey(r));
    return !live || (Number(r.receivedAtMs) || 0) > (Number(live.receivedAtMs) || 0);
  });
}
export { search24hResults, search24hSeq, matchesAircraftSearch, updateSearchUi, fitToResults, hasViewportSearchMatches, effectiveSearch24hResults, clearSearch24h, searchPanel, searchToggle, openSearchPanel, closeSearchPanel };
