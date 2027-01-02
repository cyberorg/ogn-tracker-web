// Leaflet map controls (locate, reset-camera, fullscreen) and the fullscreen
// UI state. Extracted from app.js Dec 20 2026. initMapControls(ctx) receives
// getters for the live map state; the control instances and sync functions are
// exported back for the rest of the app and the G bridge.

export const FULLSCREEN_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
  '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const RESTORE_FULLSCREEN_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
  '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const FS_CONTROLS_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
  '<path d="M4 7h9m4 0h3M4 17h3m4 0h9" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round"/>' +
  '<circle cx="15" cy="7" r="2.2" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '<circle cx="9" cy="17" r="2.2" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

let ctx = null;
export let mapFullscreenControl = null;

// Locate lives on the map, stacked above the zoom control at bottom-left.
export const LocateControl = L.Control.extend({
  options: { position: 'bottomleft' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-locate');
    const button = L.DomUtil.create('button', 'leaflet-control-locate-btn', container);
    button.type = 'button';
    button.id = 'locate';
    button.title = 'Locate me';
    button.setAttribute('aria-label', 'Locate me');
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
      '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/>' +
      '<circle cx="12" cy="12" r="3" fill="currentColor"/>' +
      '</svg>';
    L.DomEvent.disableClickPropagation(container);
    return container;
  }
});

// Reset camera sits directly above Locate; it is only useful in the 3D view.
export const ResetCameraControl = L.Control.extend({
  options: { position: 'bottomleft' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-reset-camera');
    const button = L.DomUtil.create('button', 'leaflet-control-reset-camera-btn', container);
    button.type = 'button';
    button.id = 'resetCamera';
    button.title = 'Reset camera tilt & north';
    button.setAttribute('aria-label', button.title);
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
      '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/>' +
      '<path d="M12 5.5 14.4 12 12 10.2 9.6 12Z" fill="currentColor"/>' +
      '</svg>';
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(button, 'click', event => {
      L.DomEvent.preventDefault(event);
      // Reset returns to normal north-up/level view. Exit CC/FPV but keep
      // follow/replay-follow active; don't change followUnfollowNext.
      if (ctx.replayActive()) ctx.disableReplayCameraMode({ noCamera: true });
      else ctx.disableFollowCameraMode({ noCamera: true });
      if (ctx.map3dReady() && ctx.map3dActive()) ctx.map3d().easeTo({ pitch: 58, bearing: 0, duration: 350 });
    });
    return container;
  }
});

export const FullscreenControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-bar leaflet-control-fullscreen');
    const button = L.DomUtil.create('button', 'leaflet-control-fullscreen-btn', container);
    button.type = 'button';
    button.innerHTML = FULLSCREEN_ICON;
    button.setAttribute('aria-label', 'Maximize map');
    button.title = 'Maximize map';

    const clearTracksButton = L.DomUtil.create('button', 'leaflet-control-clear-tracks-btn', container);
    clearTracksButton.type = 'button';
    clearTracksButton.innerHTML = ctx.showTracksIcon();
    clearTracksButton.setAttribute('aria-label', 'Hide tracks');
    clearTracksButton.title = 'Hide tracks';

    // Fullscreen-only toggle that reveals the hidden map controls on demand.
    const controlsButton = L.DomUtil.create('button', 'leaflet-control-fs-controls-btn', container);
    controlsButton.type = 'button';
    controlsButton.innerHTML = FS_CONTROLS_ICON;
    controlsButton.setAttribute('aria-label', 'Show map controls');
    controlsButton.setAttribute('aria-pressed', 'false');
    controlsButton.title = 'Show map controls';
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(button, 'click', event => {
      L.DomEvent.preventDefault(event);
      toggleMapFullscreen();
    });
    // Fallback for iOS fullscreen/PWA taps where click may not synthesize;
    // toggleMapFullscreen de-dupes pointerup+click pairs.
    L.DomEvent.on(button, 'pointerup', event => {
      L.DomEvent.preventDefault(event);
      toggleMapFullscreen();
    });
    L.DomEvent.on(clearTracksButton, 'click', event => {
      L.DomEvent.preventDefault(event);
      ctx.toggleTrackVisibility();
    });
    L.DomEvent.on(controlsButton, 'click', event => {
      L.DomEvent.preventDefault(event);
      toggleFullscreenControls();
    });
    this._button = button;
    this._clearTracksButton = clearTracksButton;
    this._controlsButton = controlsButton;
    return container;
  }
});

export function mapIsFullscreen() {
  return document.fullscreenElement === document.getElementById('mapWrap') ||
    document.getElementById('mapWrap').classList.contains('map-fullscreen');
}

export function exitMapFullscreen() {
  const wrap = document.getElementById('mapWrap');
  if (!mapIsFullscreen()) return Promise.resolve();
  if (document.fullscreenElement === wrap) return document.exitFullscreen();
  wrap.classList.remove('map-fullscreen');
  syncMapFullscreenUi();
  return Promise.resolve();
}

let lastFsToggleMs = 0;
export function toggleMapFullscreen() {
  // The exit button also listens on pointerup (see FullscreenControl) as a
  // fallback for iOS fullscreen, where click synthesis from touch can fail;
  // de-dupe the pair so one tap toggles exactly once.
  const nowMs = performance.now();
  if (nowMs - lastFsToggleMs < 400) return;
  lastFsToggleMs = nowMs;
  const wrap = document.getElementById('mapWrap');
  if (mapIsFullscreen()) {
    exitMapFullscreen();
  } else if (wrap.requestFullscreen) {
    wrap.requestFullscreen().catch(() => {
      wrap.classList.add('map-fullscreen');
      syncMapFullscreenUi();
    });
  } else {
    wrap.classList.add('map-fullscreen');
    syncMapFullscreenUi();
  }
}

export function syncFullscreenControlsButton() {
  const button = mapFullscreenControl?._controlsButton;
  if (!button) return;
  const shown = mapIsFullscreen() && document.getElementById('mapWrap')?.classList.contains('fs-controls-shown');
  button.classList.toggle('on', shown);
  button.setAttribute('aria-pressed', String(shown));
  const label = shown ? 'Hide map controls' : 'Show map controls';
  button.setAttribute('aria-label', label);
  button.title = label;
}

export function toggleFullscreenControls() {
  if (!mapIsFullscreen()) return;
  document.getElementById('mapWrap').classList.toggle('fs-controls-shown');
  syncFullscreenControlsButton();
}

export function syncMapFullscreenUi() {
  const active = mapIsFullscreen();
  // iOS Safari's floating address bar expands/collapses with page scroll and
  // resizes the fixed fullscreen overlay; lock root scroll (and take the
  // covered sidebar out of flow in CSS) so the map height stays stable while
  // the sidebar keeps re-rendering live rows behind the overlay.
  document.documentElement.classList.toggle('map-fs-open', active);
  const button = mapFullscreenControl?._button;
  if (!button) return;
  if (!active) document.getElementById('mapWrap')?.classList.remove('fs-controls-shown');
  button.innerHTML = active ? RESTORE_FULLSCREEN_ICON : FULLSCREEN_ICON;
  button.setAttribute('aria-label', active ? 'Restore map' : 'Maximize map');
  button.title = active ? 'Restore map' : 'Maximize map';
  button.setAttribute('aria-pressed', String(active));
  syncFullscreenControlsButton();
  requestAnimationFrame(() => { ctx.map().invalidateSize(); ctx.resize3D(); ctx.applyReplayBarPosition(); });
}

export function initMapControls(c) {
  ctx = c;
  // Leaflet inserts bottom-corner controls at the top, so add zoom first and
  // the locate control second to keep locate stacked above the zoom buttons.
  L.control.zoom({ position: 'bottomleft' }).addTo(ctx.map());
  new LocateControl().addTo(ctx.map());
  new ResetCameraControl().addTo(ctx.map());
  mapFullscreenControl = new FullscreenControl().addTo(ctx.map());
  document.addEventListener('fullscreenchange', syncMapFullscreenUi);
  syncMapFullscreenUi();
}
