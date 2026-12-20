// Saved map locations ("bookmarks") and the header cycle button.
// Extracted from app.js Dec 20 2026. initBookmarks(ctx) receives getters for
// the live map state; the state and helpers are exported back for the G
// bridge and remaining call sites.

import { esc, cleanName } from './utils.js';

export const BOOKMARKS_STORAGE_KEY = 'ogn_map_bookmarks';
export let bookmarks = [];
export let savedLocationCycleIndex = -1;

let ctx = null;

export function saveBookmarks() {
  try {
    localStorage.setItem(BOOKMARKS_STORAGE_KEY, JSON.stringify(bookmarks));
  } catch (e) {}
}

function loadBookmarks() {
  try {
    const raw = JSON.parse(localStorage.getItem(BOOKMARKS_STORAGE_KEY) || '[]');
    if (Array.isArray(raw)) {
      bookmarks = raw.filter(b => b && typeof b === 'object' && Number.isFinite(Number(b.lat)) &&
        Number.isFinite(Number(b.lon)) && Number.isFinite(Number(b.zoom)))
        .slice(0, 4)
        .map((b, i) => ({
          id: typeof b.id === 'string' && b.id ? b.id : `bm${i}`,
          name: String(b.name || `Site ${i + 1}`).slice(0, 24),
          lat: Number(b.lat), lon: Number(b.lon), zoom: Number(b.zoom)
        }));
    }
  } catch (e) {}
}

export function bookmarkItems() {
  const bir = ctx.bir();
  return [
    { id: 'bir', name: 'Bir Billing (Default)', lat: bir[0], lon: bir[1], zoom: 11, builtin: true },
    ...bookmarks.map(b => ({ ...b, builtin: false }))
  ];
}

export function updateSavedLocationCycleButton() {
  const btn = document.getElementById('btnCycleSavedLocation');
  if (!btn) return;
  const items = bookmarkItems();
  const count = items.length;
  if (savedLocationCycleIndex >= count) savedLocationCycleIndex = count - 1;
  const current = savedLocationCycleIndex >= 0 && savedLocationCycleIndex < count
    ? savedLocationCycleIndex + 1
    : 0;
  for (const countId of ['savedLocationCount', 'savedLocationInlineCount']) {
    const countEl = document.getElementById(countId);
    if (countEl) countEl.textContent = String(current);
  }
  const setInlineTitle = text => {
    const icon = document.getElementById('savedLocationInlineIcon');
    if (icon) icon.title = text;
  };
  btn.hidden = count === 0;
  if (!count) {
    btn.title = 'No saved locations';
    btn.setAttribute('aria-label', btn.title);
    setInlineTitle(btn.title);
    return;
  }
  const next = items[(savedLocationCycleIndex + 1) % count];
  const active = current ? items[savedLocationCycleIndex] : null;
  const label = active
    ? `Saved location ${current} of ${count}: ${active.name}. Tap for next: ${next.name}`
    : `Cycle saved locations (${count}) — next: ${next.name}`;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  setInlineTitle(label);
}

export function renderBookmarks() {
  const list = document.getElementById('bookmarkList');
  if (!list) return;
  list.innerHTML = bookmarkItems().map(b =>
    `<span class="bookmark-item">` +
    `<button type="button" class="bookmark-pill" data-bookmark="${esc(b.id)}" title="Go to ${esc(b.name)}">${esc(b.name)}</button>` +
    (b.builtin ? '' :
      `<button type="button" class="bookmark-delete icon-close" data-bookmark-delete="${esc(b.id)}" title="Delete ${esc(b.name)}" aria-label="Delete ${esc(b.name)}">×</button>`) +
    `</span>`
  ).join('');
  updateSavedLocationCycleButton();
}

export function goToSavedLocation(b) {
  if (!b) return;
  const zoom3d = Math.max(2, Math.min(18, b.zoom + 1));
  // No fly/zoom arc: cycling saved sites should be an immediate, predictable
  // recenter. Tag both ending cameras so the 2D/3D moveend guards do not
  // ping-pong while the hidden Leaflet mirror catches up.
  ctx.armLeafletCameraStop(b.lat, b.lon, b.zoom);
  if (ctx.map3dReady() && ctx.map3dActive()) {
    ctx.arm3DCameraStop(b.lon, b.lat, zoom3d);
    ctx.map().setView([b.lat, b.lon], b.zoom, { animate: false });
    ctx.map3d().jumpTo({ center: [b.lon, b.lat], zoom: zoom3d });
    return;
  }
  ctx.map().setView([b.lat, b.lon], b.zoom, { animate: false });
}

export function initBookmarks(c) {
  ctx = c;
  loadBookmarks();

  document.getElementById('bookmarkList').addEventListener('click', e => {
    const del = e.target.closest('[data-bookmark-delete]');
    if (del) {
      e.stopPropagation();
      bookmarks = bookmarks.filter(b => b.id !== del.dataset.bookmarkDelete);
      saveBookmarks();
      renderBookmarks();
      return;
    }
    const pill = e.target.closest('[data-bookmark]');
    if (!pill) return;
    const b = bookmarkItems().find(x => x.id === pill.dataset.bookmark);
    if (!b) return;
    e.stopPropagation();
    ctx.map().setView([b.lat, b.lon], b.zoom);
    ctx.closeFilterPanel();
    ctx.fetchLive();
  });

  document.getElementById('btnSaveBookmark').addEventListener('click', () => {
    const row = document.getElementById('bookmarkSaveRow');
    row.hidden = !row.hidden;
    if (!row.hidden) {
      document.getElementById('bookmarkName').value = '';
      document.getElementById('bookmarkName').focus();
    }
  });
  document.getElementById('bookmarkSaveCancel').addEventListener('click', () => { document.getElementById('bookmarkSaveRow').hidden = true; });
  document.getElementById('bookmarkName').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('bookmarkSaveConfirm').click(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); document.getElementById('bookmarkSaveRow').hidden = true; }
  });
  document.getElementById('bookmarkSaveConfirm').addEventListener('click', () => {
    if (bookmarks.length >= 4) {
      ctx.showToast('Maximum of 4 saved locations reached.', 2800);
      document.getElementById('bookmarkSaveRow').hidden = true;
      return;
    }
    const input = document.getElementById('bookmarkName');
    const name = cleanName(input.value).slice(0, 24) || `Site ${bookmarks.length + 1}`;
    const center = ctx.map().getCenter();
    bookmarks.push({
      id: (globalThis.crypto && typeof crypto.randomUUID === 'function') ? crypto.randomUUID() : `bm${Date.now()}`,
      name,
      lat: center.lat,
      lon: center.lng,
      zoom: ctx.map().getZoom()
    });
    saveBookmarks();
    renderBookmarks();
    input.value = '';
    document.getElementById('bookmarkSaveRow').hidden = true;
    ctx.showToast(`Saved "${name}"`);
  });

  document.getElementById('btnCycleSavedLocation').addEventListener('click', event => {
    event.stopPropagation();
    const items = bookmarkItems();
    if (!items.length) return;
    savedLocationCycleIndex = (savedLocationCycleIndex + 1) % items.length;
    goToSavedLocation(items[savedLocationCycleIndex]);
    updateSavedLocationCycleButton();
  });

  renderBookmarks();
}
