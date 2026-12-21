// Map measurement tool: two-point distance/bearing/altitude readout with
// draggable 2D markers and 3D dots. Extracted from app.js Dec 20 2026.
// initMeasure(ctx) receives getters for the live map/3D state; the state and
// helpers are exported back for the rest of the app and the G bridge.

import { haversineKm, bearingDeg } from './geo.js';
import { esc } from './utils.js';

const $ = id => document.getElementById(id);

let ctx = null;

export let measureMode = false;
export let measurePoints = [];
export let selectedMeasureIndex = -1;
export let measureLine = null;
export let measureMarkers = [];
export let measure3dLayer = null;
export let measure3dLine = null;
export let measure3dDots = [];
export let measure3dDrag = null;
export let measureLayer = null;

export const MEASURE_CLEAR_HTML =
  `<button type="button" class="measure-clear icon-close" data-measure-clear title="Clear measurement and exit" aria-label="Clear measurement and exit">×</button>`;

export function measureIcon() {
  return L.divIcon({
    className: 'measure-dot',
    html: '<span></span>',
    iconSize: [18, 18],
    iconAnchor: [9, 9]
  });
}

export function ensureMeasure3DElements() {
  const map3d = ctx.map3d();
  if (!map3d) return false;
  if (measure3dLayer && measure3dLayer.isConnected) return true;
  const host = $('map3d') || map3d.getContainer?.();
  if (!host) return false;
  const layer = document.createElement('div');
  layer.className = 'measure-3d-layer';
  layer.hidden = !ctx.map3dActive();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'measure-3d-svg');
  measure3dLine = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  measure3dLine.setAttribute('class', 'measure-3d-line');
  svg.appendChild(measure3dLine);
  layer.appendChild(svg);
  host.appendChild(layer);
  measure3dLayer = layer;
  measure3dDots = [];
  return true;
}

export function syncMeasureCursor() {
  ctx.map().getContainer().style.cursor = measureMode ? 'crosshair' : '';
  const canvas = ctx.map3d()?.getCanvas?.();
  if (canvas) canvas.style.cursor = measureMode ? 'crosshair' : '';
  const container = ctx.map3d()?.getContainer?.();
  if (container) container.style.cursor = measureMode ? 'crosshair' : '';
}

/**
 * Leaflet binds its own click handler when a popup is attached. Detach it while
 * measuring so an aircraft click only places the point and never opens a popup.
 */
export function setMeasurePopupDetached(marker, detached) {
  if (!marker || typeof marker._openPopup !== 'function') return;
  if (!!marker._measurePopupDetached === !!detached) return;
  if (detached) {
    marker.off('click', marker._openPopup, marker);
    if (typeof marker._openPopupOnKeypress === 'function') {
      marker.off('keypress', marker._openPopupOnKeypress, marker);
    }
  } else {
    marker.on('click', marker._openPopup, marker);
    if (typeof marker._openPopupOnKeypress === 'function') {
      marker.on('keypress', marker._openPopupOnKeypress, marker);
    }
  }
  marker._measurePopupDetached = !!detached;
}

export function syncMarkerPopupHandlersForMeasure() {
  for (const marker of ctx.markers().values()) setMeasurePopupDetached(marker, measureMode);
  for (const marker of ctx.searchResultMarkers().values()) setMeasurePopupDetached(marker, measureMode);
}

export function positionMeasure3D() {
  const map3d = ctx.map3d();
  if (!measure3dLayer || !ctx.map3dActive() || !map3d) return;
  if (!measurePoints.length) {
    if (!measure3dLayer.hidden) measure3dLayer.hidden = true;
    return;
  }
  measure3dLayer.hidden = false;
  const { width, height } = ctx.s3dViewportSize();
  const svg = measure3dLayer.querySelector('svg');
  if (svg && width && height) {
    const viewBox = `0 0 ${width} ${height}`;
    if (svg.getAttribute('viewBox') !== viewBox) svg.setAttribute('viewBox', viewBox);
  }
  const projected = [];
  measurePoints.forEach(([lat, lon], index) => {
    const point = ctx.s3dProjectGroundPoint(lon, lat);
    projected.push(point);
    const el = measure3dDots[index];
    if (!el) return;
    if (!point) {
      if (el._s3dDisplay !== 'none') {
        el.style.display = 'none';
        el._s3dDisplay = 'none';
      }
      return;
    }
    if (el._s3dDisplay !== '') {
      el.style.display = '';
      el._s3dDisplay = '';
    }
    const transform = `translate(-50%, -50%) translate(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px)`;
    if (el._s3dTransform !== transform) {
      el.style.transform = transform;
      el._s3dTransform = transform;
    }
  });
  if (measure3dLine) {
    const ready = projected.length >= 2 && projected.every(Boolean);
    const points = ready ? projected.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') : '';
    if (measure3dLine._s3dPoints !== points) {
      measure3dLine.setAttribute('points', points);
      measure3dLine._s3dPoints = points;
    }
  }
}

export function startMeasure3DDrag(event, index) {
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  selectMeasurePoint(index);
  const el = event.currentTarget;
  el.classList.add('dragging');
  try { el.setPointerCapture(event.pointerId); } catch (_) {}
  try { ctx.map3d()?.dragPan?.disable(); } catch (_) {}
  measure3dDrag = { index, pointerId: event.pointerId, el };

  const move = ev => {
    if (!measure3dDrag || ev.pointerId !== measure3dDrag.pointerId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const host = ctx.map3d()?.getContainer?.() || $('map3d');
    const rect = host?.getBoundingClientRect();
    if (!rect) return;
    const ll = ctx.s3dUnproject3DPoint(ev.clientX - rect.left, ev.clientY - rect.top);
    if (!ll) return;
    measurePoints[index] = [ll.lat, ll.lng];
    updateMeasureReadout();
    positionMeasure3D();
  };
  const stop = ev => {
    if (ev && ev.pointerId !== undefined && ev.pointerId !== measure3dDrag?.pointerId) return;
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', stop);
    el.removeEventListener('pointercancel', stop);
    el.removeEventListener('lostpointercapture', stop);
    el.classList.remove('dragging');
    try { ctx.map3d()?.dragPan?.enable(); } catch (_) {}
    measure3dDrag = null;
    syncMeasureSelection();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', stop);
  el.addEventListener('pointercancel', stop);
  el.addEventListener('lostpointercapture', stop);
}

export function syncMeasure3DDots() {
  if (!ctx.map3d()) return;
  if (!ensureMeasure3DElements()) return;
  measure3dLayer.hidden = !ctx.map3dActive();
  while (measure3dDots.length > measurePoints.length) measure3dDots.pop().remove();
  while (measure3dDots.length < measurePoints.length) {
    const index = measure3dDots.length;
    const el = document.createElement('div');
    el.className = 'measure-dot measure-3d-dot';
    el.innerHTML = '<span></span>';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.title = `Measurement point ${index + 1}`;
    el.addEventListener('click', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      selectMeasurePoint(index);
    });
    el.addEventListener('pointerdown', ev => startMeasure3DDrag(ev, index));
    el.addEventListener('keydown', ev => nudgeMeasurePoint(index, ev, null));
    measure3dLayer.appendChild(el);
    measure3dDots.push(el);
  }
  measure3dDots.forEach((el, index) => el.classList.toggle('selected', index === selectedMeasureIndex));
  positionMeasure3D();
}

export function clearMeasure() {
  measurePoints = [];
  selectedMeasureIndex = -1;
  measureLine = null;
  measureMarkers = [];
  measureLayer.clearLayers();
  syncMeasure3DDots();
  updateMeasureReadout();
}

export function syncMeasureSelection() {
  if (selectedMeasureIndex >= measurePoints.length) {
    selectedMeasureIndex = measurePoints.length ? measurePoints.length - 1 : -1;
  }
  measureMarkers.forEach((marker, index) => {
    const el = marker.getElement();
    if (el) el.classList.toggle('selected', index === selectedMeasureIndex);
    marker.setZIndexOffset(index === selectedMeasureIndex ? 1100 : 1000);
  });
  measure3dDots.forEach((el, index) => el.classList.toggle('selected', index === selectedMeasureIndex));
}

export function selectMeasurePoint(index) {
  if (!Number.isInteger(index) || index < 0 || index >= measurePoints.length) return;
  selectedMeasureIndex = index;
  syncMeasureSelection();
  updateMeasureReadout();
}

// DEM elevations are only meaningful in 3D. A missing/null sample must never
// produce a displayed delta, so both endpoints are required.
export function measureElevationAt(point) {
  if (!ctx.map3dActive() || !Array.isArray(point)) return null;
  const value = ctx.s3dQueryTerrainElevation(point[1], point[0]);
  return Number.isFinite(value) ? Math.round(value) : null;
}

export function measureAltitudeDelta(p1, p2) {
  const from = measureElevationAt(p1);
  const to = measureElevationAt(p2);
  if (from == null || to == null) return '';
  const delta = to - from;
  return ` · Δ Alt ${delta > 0 ? '+' : ''}${ctx.fmtAltValue(delta)}`;
}

export function updateMeasureReadout() {
  const readout = $('measureReadout');
  if (!readout) return;
  const wasHidden = readout.hidden;
  if (!measurePoints.length) {
    if (!measureMode) {
      readout.hidden = true;
      return;
    }
    readout.innerHTML = `<span>Tap start point on map</span>${MEASURE_CLEAR_HTML}`;
    if (wasHidden) ctx.bringToFront(readout);
    readout.hidden = false;
    return;
  }
  if (measurePoints.length === 1) {
    readout.innerHTML = `<span>Point 1 set · tap second point</span>${MEASURE_CLEAR_HTML}`;
    if (wasHidden) ctx.bringToFront(readout);
    readout.hidden = false;
    return;
  }
  const [p1, p2] = measurePoints;
  const km = haversineKm(p1[0], p1[1], p2[0], p2[1]);
  const brg = bearingDeg(p1[0], p1[1], p2[0], p2[1]);
  readout.innerHTML =
    `<span>${esc(ctx.fmtDistanceKm(km))} · ${Math.round(brg)}°${esc(measureAltitudeDelta(p1, p2))}</span>${MEASURE_CLEAR_HTML}`;
  if (wasHidden) ctx.bringToFront(readout);
  readout.hidden = false;
}

export function nudgeMeasurePoint(index, event, marker) {
  const vert = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
  const horiz = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  if (!vert && !horiz) return;
  event.preventDefault();
  event.stopPropagation();
  selectMeasurePoint(index);
  const point = measurePoints[index];
  if (!point) return;
  const meters = event.shiftKey ? 100 : 10;
  const lat = Math.max(-85, Math.min(85, point[0] + vert * meters / 111320));
  const cosLat = Math.max(Math.cos(lat * Math.PI / 180), 0.01);
  let lon = point[1] + horiz * meters / (111320 * cosLat);
  if (lon > 180) lon -= 360;
  else if (lon < -180) lon += 360;
  measurePoints[index] = [lat, lon];
  if (marker) marker.setLatLng([lat, lon]);
  else positionMeasure3D();
  if (measureLine) measureLine.setLatLngs(measurePoints);
  updateMeasureReadout();
}

export function renderMeasure() {
  measureLayer.clearLayers();
  measureLine = null;
  measureMarkers = [];
  if (selectedMeasureIndex >= measurePoints.length) {
    selectedMeasureIndex = measurePoints.length ? measurePoints.length - 1 : -1;
  }
  if (measurePoints.length >= 2) {
    measureLine = L.polyline(measurePoints, { color: '#38bdf8', weight: 2, dashArray: '6 4', interactive: false }).addTo(measureLayer);
  }
  measurePoints.forEach((point, index) => {
    const marker = L.marker(point, {
      icon: measureIcon(),
      draggable: true,
      autoPan: true,
      keyboard: true,
      zIndexOffset: index === selectedMeasureIndex ? 1100 : 1000,
      title: `Measurement point ${index + 1}`
    }).addTo(measureLayer);
    marker.on('click', e => {
      if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
      selectMeasurePoint(index);
    });
    marker.on('dragstart', () => {
      selectMeasurePoint(index);
      const el = marker.getElement();
      if (el) el.classList.add('dragging');
    });
    marker.on('drag', e => {
      const latlng = e.target.getLatLng();
      measurePoints[index] = [latlng.lat, latlng.lng];
      if (measureLine) measureLine.setLatLngs(measurePoints);
      updateMeasureReadout();
    });
    marker.on('dragend', () => {
      const el = marker.getElement();
      if (el) el.classList.remove('dragging');
      renderMeasure();
    });
    const el = marker.getElement();
    if (el) {
      el.addEventListener('keydown', event => nudgeMeasurePoint(index, event, marker));
    }
    measureMarkers.push(marker);
  });
  syncMeasureSelection();
  syncMeasure3DDots();
  updateMeasureReadout();
}

export function addMeasurePoint(lat, lon) {
  if (!measureMode || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  if (measurePoints.length >= 2) measurePoints = [];
  measurePoints.push([lat, lon]);
  selectedMeasureIndex = measurePoints.length - 1;
  renderMeasure();
}

export function setMeasureMode(on) {
  measureMode = !!on;
  const btn = $('btnMeasure');
  if (btn) {
    btn.classList.toggle('active', measureMode);
    btn.setAttribute('aria-pressed', String(measureMode));
  }
  syncMeasureCursor();
  syncMarkerPopupHandlersForMeasure();
  // With no points yet the readout gives an immediate hint. After exiting, an
  // existing measurement stays visible; the readout's × clears it and exits.
  updateMeasureReadout();
}

export function initMeasure(c) {
  ctx = c;
  measureLayer = L.layerGroup().addTo(ctx.map());
}
