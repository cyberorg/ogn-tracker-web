// 2D marker labels: collision grid and declutter pass. Extracted from app.js
// Dec 21 2026. initMarkers(ctx) receives getters for the live map/marker state;
// the label state is exported back into app.js for the rest of the app (and
// the eval-based G bridge, which resolves imported bindings by name).

const $ = id => document.getElementById(id);

let ctx = null;

export const LABEL_GRID_PX = 120;
export let labelRafId = null;
export let labelForceUpdate = false;
export let lastLabelKey = '';
export let labelRectCacheKey = '';
export const labelRectCache = new Map();

export function initMarkers(c) {
  ctx = c;
}

function markerRectsOverlap(a, b, pad = 0) {
  return !(a.right + pad < b.left || b.right + pad < a.left ||
           a.bottom + pad < b.top || b.bottom + pad < a.top);
}

// Label collision is layout-heavy. Keep it off the live tick unless the
// camera, marker set, or label-affecting state actually changed, and use a
// grid instead of comparing every label against every other marker.

function labelGridCells(rect, pad = 0) {
  const cells = [];
  const x0 = Math.floor((rect.left - pad) / LABEL_GRID_PX);
  const x1 = Math.floor((rect.right + pad) / LABEL_GRID_PX);
  const y0 = Math.floor((rect.top - pad) / LABEL_GRID_PX);
  const y1 = Math.floor((rect.bottom + pad) / LABEL_GRID_PX);
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) cells.push(`${x},${y}`);
  }
  return cells;
}

function labelGridAdd(grid, rect) {
  for (const cell of labelGridCells(rect)) {
    let bucket = grid.get(cell);
    if (!bucket) grid.set(cell, bucket = []);
    bucket.push(rect);
  }
}

function labelGridQuery(grid, rect, pad = 0) {
  const found = new Set();
  for (const cell of labelGridCells(rect, pad)) {
    const bucket = grid.get(cell);
    if (!bucket) continue;
    for (const item of bucket) found.add(item);
  }
  return found;
}

function markerLabelKey() {
  let bbox = '';
  try {
    const b = ctx.map().getBounds();
    bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
      .map(v => Number(v).toFixed(5)).join(',');
  } catch (e) {}
  const size = ctx.map().getSize ? ctx.map().getSize() : { x: 0, y: 0 };
  const parts = [
    ctx.map().getZoom(), size.x, size.y, bbox,
    ctx.markers().size, ctx.replayActive() ? 1 : 0, ctx.followedAddress() || ''
  ];
  let selected = '';
  for (const key of ctx.selectedTracks().keys()) selected += `${key},`;
  parts.push(selected);
  for (const [key, m] of ctx.markers()) {
    parts.push(`${key}:${m._iconSig || ''}:${ctx.pinnedAircraft().has(key) ? 1 : 0}`);
  }
  if (ctx.replayActive()) ctx.replayGroup().eachLayer(m => parts.push(`r:${m._replayId || ''}`));
  return parts.join('|');
}

function scheduleMarkerLabelUpdate(force = false) {
  if (force) labelForceUpdate = true;
  if (labelRafId !== null) return;
  labelRafId = requestAnimationFrame(() => {
    labelRafId = null;
    const key = markerLabelKey();
    if (!labelForceUpdate && key === lastLabelKey) return;
    labelForceUpdate = false;
    lastLabelKey = key;
    updateMarkerLabels();
  });
}

function updateMarkerLabels() {
  // Names are no longer gated by zoom: show them whenever they fit without
  // colliding with other markers/labels, including at zoomed-out levels.
  const key = markerLabelKey();
  const useCache = key === labelRectCacheKey;
  if (!useCache) labelRectCache.clear();
  labelRectCacheKey = key;
  const mapRect = $('map').getBoundingClientRect();
  const barRect = ctx.visibleBottomBarEl()?.getBoundingClientRect();
  const candidates = [];
  const touched = [];

  const collect = (m, priority) => {
    const el = m.getElement?.();
    if (!el) return;
    touched.push(el);
    const cached = useCache ? labelRectCache.get(el) : null;
    let iconRect = cached?.iconRect || null;
    let labelRect = cached?.labelRect || null;
    if (!iconRect || !labelRect) {
      iconRect = el.getBoundingClientRect();
      if (iconRect.width <= 0 || iconRect.height <= 0) {
        labelRectCache.delete(el);
        return;
      }
      const label = el.querySelector('.glider-label');
      if (!label) {
        labelRectCache.delete(el);
        return;
      }
      labelRect = label.getBoundingClientRect();
      if (labelRect.width <= 0 || labelRect.height <= 0) {
        labelRectCache.delete(el);
        return;
      }
      labelRectCache.set(el, { iconRect, labelRect });
    }
    if (labelRect.left < mapRect.left + 2 || labelRect.right > mapRect.right - 2 ||
        labelRect.top < mapRect.top + 2 || labelRect.bottom > mapRect.bottom - 2) return;
    if (barRect && markerRectsOverlap(labelRect, barRect, 4)) return;
    candidates.push({ el, iconRect, labelRect, priority });
  };

  if (ctx.replayActive()) {
    ctx.replayGroup().eachLayer(m => {
      collect(m, m._replayId === ctx.replayFollowAddress() ? 4 : 0);
    });
    if (ctx.replayFocusMarker()) collect(ctx.replayFocusMarker(), 5);
  } else {
    for (const m of ctx.markers().values()) {
      const a = m._data;
      if (!a) continue;
      const priority = (ctx.isEmergency(a) ? 4 : 0) + (ctx.selectedTracks().has(a.address) ? 2 : 0) +
        (ctx.pinnedAircraft().has(a.address) ? 1 : 0) + (ctx.followedAddress() === a.address ? 8 : 0);
      collect(m, priority);
    }
  }

  // Clear the previous pass only after every rect has been read: removing the
  // class before the per-marker rect reads forced a style/layout flush for each
  // marker. The class only toggles opacity/visibility, so measured boxes are
  // identical either way.
  for (const el of touched) el.classList.remove('show-name');

  if (!candidates.length) return;
  candidates.sort((a, b) => b.priority - a.priority ||
    a.labelRect.left - b.labelRect.left || a.labelRect.top - b.labelRect.top);

  // Aircraft labels pref = All: skip overlap declutter entirely (the
  // viewport-edge guard in collect() above still applies).
  if (ctx.labelsMode() === 'all') {
    for (const c of candidates) c.el.classList.add('show-name');
    return;
  }

  const iconGrid = new Map();
  for (const c of candidates) labelGridAdd(iconGrid, c.iconRect);
  const shownGrid = new Map();
  for (const c of candidates) {
    let overlapsIcon = false;
    for (const iconRect of labelGridQuery(iconGrid, c.labelRect, 2)) {
      if (iconRect !== c.iconRect && markerRectsOverlap(c.labelRect, iconRect, 2)) {
        overlapsIcon = true;
        break;
      }
    }
    if (overlapsIcon) continue;
    let overlapsShown = false;
    for (const shownRect of labelGridQuery(shownGrid, c.labelRect, 3)) {
      if (markerRectsOverlap(c.labelRect, shownRect, 3)) {
        overlapsShown = true;
        break;
      }
    }
    if (overlapsShown) continue;
    c.el.classList.add('show-name');
    labelGridAdd(shownGrid, c.labelRect);
  }
}

export { markerRectsOverlap, labelGridCells, labelGridAdd, labelGridQuery, markerLabelKey, scheduleMarkerLabelUpdate, updateMarkerLabels };
