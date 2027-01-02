// Menu preferences and map-layer state: save/apply the persisted prefs object,
// reset filters, unit presets, track/baro/vario/notify toggles and saved layer
// application. Extracted from app.js Dec 21 2026. Live state stays in app.js and
// is reached through ctx accessors so the G bridge keeps owning it.

let ctx = null;

function isDefaultPrefsState() {
  // Type filters and search live outside the Preferences menu now, so they
  // must not light the gear badge. Only in-menu preferences count.
  return ctx.$('markerWindow').value === '900' &&
    ctx.$('trackWindow').value === '43200' &&
    !ctx.varioTrackMode &&
    !ctx.baroEnabled &&
    ctx.s3dHaloEnabled &&
    ctx.s3dTrackShadow &&
    (ctx.s3dMarkerSize === '1' || ctx.s3dMarkerSize === 'L') &&
    Number(ctx.s3dLabelSize || 1) === 1 &&
    ctx.tracksVisible &&
    ctx.labelsMode === 'declutter' &&
    isMetricPreset();
}
function syncNotifyButtons() {
  ['Pinned', 'Groups'].forEach(name => {
    const btn = ctx.$(`btnNotify${name}`);
    if (!btn) return;
    const enabled = name === 'Pinned' ? ctx.notifyPinnedEnabled : ctx.notifyGroupsEnabled;
    btn.classList.toggle('active', enabled);
    btn.setAttribute('aria-pressed', String(enabled));
  });
}
function syncNotifyState() {
  ctx.alertsEnabled = ctx.notifyPinnedEnabled || ctx.notifyGroupsEnabled;
  syncNotifyButtons();
  saveMenuPrefs();
  // Bell tooltips depend on the master Groups preference; refresh the group
  // header immediately instead of waiting for the next tick.
  try { ctx.renderGroupSections?.(); } catch (_) {}
}
function saveMenuPrefs() {
  const layers = ctx.currentLayerSelection();
  ctx.savedBaseLayer = layers.baseLayer;
  ctx.savedOverlays = layers.overlays;
  ctx.savedTypes = ctx.getCurrentTypesArray();
  ctx.savedMarkerWindow = ctx.$('markerWindow').value;
  ctx.savedTrackWindow = ctx.$('trackWindow').value;
  ctx.savedVarioTrackMode = ctx.varioTrackMode;
  ctx.savedBaroEnabled = ctx.baroEnabled;
  ctx.alertsEnabled = ctx.notifyPinnedEnabled || ctx.notifyGroupsEnabled;
  try {
    localStorage.setItem(ctx.MENU_PREFS_STORAGE_KEY(), JSON.stringify({
      ['altUnit']: ctx.altUnit,
      ['speedUnit']: ctx.speedUnit,
      ['tempUnit']: ctx.tempUnit,
      ['climbUnit']: ctx.climbUnit,
      ['alertsEnabled']: ctx.alertsEnabled,
      ['notifyPinnedEnabled']: ctx.notifyPinnedEnabled,
      ['notifyGroupsEnabled']: ctx.notifyGroupsEnabled,
      types: ctx.savedTypes,
      markerWindow: ctx.savedMarkerWindow,
      trackWindow: ctx.savedTrackWindow,
      ['varioTrackMode']: ctx.varioTrackMode,
      ['baroEnabled']: ctx.baroEnabled,
      ['tracksVisible']: ctx.tracksVisible,
      replayLabelsHidden: ctx.labelsMode === 'none',
      ['labelsMode']: ctx.labelsMode,
      viewMode: ctx.viewMode3D(),
      view3d: ctx.map3dActive(),
      baseLayer: ctx.savedBaseLayer,
      overlays: ctx.savedOverlays,
      satLabelsKnown: true,
      ['listSort']: ctx.listSort,
      ['replayTimeMode']: ctx.replayTimeMode,
      varioSound: ctx.varioSoundOn(),
      varioSoundSink: ctx.varioSoundSinkOn(),
      ['cinematicMode']: ctx.cinematicMode(),
      ['cineSlowmo']: ctx.cineSlowmoOn(),
      ['s3dAltitudeLine']: ctx.s3dAltitudeLine(),
      ['s3dHighContrast']: ctx.s3dHighContrast(),
      ['s3dHaloEnabled']: ctx.s3dHaloEnabled,
      ['s3dTrackShadow']: ctx.s3dTrackShadow,
      ['s3dMarkerSize']: ctx.s3dMarkerSize,
      ['s3dLabelSize']: ctx.s3dLabelSize,
      s3dTrueScaleEnabled: ctx.s3dMarkerSize === 'true'
    }));
  } catch (e) {}
  ctx.updateFilterBadge();
}
function applySavedMenuPrefs() {
  // Dynamic group filter boxes must exist before saved values are validated.
  try { ctx.rebuildGroupFilterOptions?.(); } catch (_) {}
  const boxes = [...ctx.$('type').querySelectorAll('input[type="checkbox"]')];
  const validValues = new Set(boxes.map(b => b.value));
  const targetTypes = ctx.savedTypes.filter(v => validValues.has(v));
  const useAll = targetTypes.length === 0 || targetTypes.includes('all');
  boxes.forEach(b => {
    if (b.value === 'all') b.checked = useAll;
    else b.checked = !useAll && targetTypes.includes(b.value);
  });
  // Persist the validated/pruned selection so removed/archived group IDs do
  // not linger in savedTypes and silently return if a group is recreated.
  ctx.savedTypes = useAll ? ['all'] : targetTypes;

  if ([...ctx.$('markerWindow').options].some(o => o.value === ctx.savedMarkerWindow)) {
    ctx.$('markerWindow').value = ctx.savedMarkerWindow;
  }
  if ([...ctx.$('trackWindow').options].some(o => o.value === ctx.savedTrackWindow)) {
    ctx.$('trackWindow').value = ctx.savedTrackWindow;
  }
  if (ctx.$('listSort') && [...ctx.$('listSort').options].some(o => o.value === ctx.listSort)) {
    ctx.$('listSort').value = ctx.listSort;
  }

  ctx.alertsEnabled = ctx.notifyPinnedEnabled || ctx.notifyGroupsEnabled;
  syncNotifyButtons();
  ctx.varioTrackMode = ctx.savedVarioTrackMode;
  syncTrackModeButtons();
  ctx.baroEnabled = ctx.savedBaroEnabled;
  syncBaroButton();
  ctx.s3dHaloEnabled = ctx.savedS3dHaloEnabled;
  ctx.s3dTrackShadow = ctx.savedS3dTrackShadow;
  ctx.syncTrackShadowButton();
  ctx.s3dMarkerSize = ctx.savedS3dMarkerSize;
  ctx.s3dTrueScaleEnabled = ctx.s3dMarkerSize === 'true';
  ctx.syncS3dMarkerPrefs();
  if (typeof ctx.savedS3dLabelSize === 'number') ctx.s3dLabelSize = ctx.savedS3dLabelSize;
  ctx.syncS3dLabelSizeUi?.();
  ctx.tracksVisible = ctx.savedTracksVisible;
  syncTrackLayersOnMap();
  syncTrackModeButtons();
  ctx.labelsMode = ctx.savedLabelsMode ?? (ctx.replayLabelsHidden ? 'none' : 'declutter');
  ctx.replayLabelsHidden = ctx.labelsMode === 'none';
  ctx.savedReplayLabelsHidden = ctx.replayLabelsHidden;
  ctx.syncReplayLabelsToggle();
  ctx.updateSearchUi();
  ctx.updateFilterBadge();
  // Restore the view mode on load and on reconnect (feed recovery, tab focus,
  // online event) so a 3D selection survives disconnects and reloads.
  if (ctx.savedViewMode !== ctx.viewMode3D()) ctx.setViewMode(ctx.savedViewMode);
  // Persist the validated/pruned type list so stale group filter IDs do not
  // remain in storage after an archive/delete.
  try { saveMenuPrefs(); } catch (_) {}
}
function resetFilters(restoreDefaults = false) {
  if (restoreDefaults) {
    // The ⚙ "Defaults" action resets every persisted preference, not just
    // the filters. Filters, windows, units and sort are reset below for both
    // entry points; these are the remaining menu/session preferences.
    ctx.alertsEnabled = false;
    ctx.notifyPinnedEnabled = false;
    ctx.notifyGroupsEnabled = false;
    try { ctx.clearGroupNotify?.(); } catch (_) {} // defaults restore also disarms every group bell
    ctx.savedViewMode = '2d';
    ctx.savedBaseLayer = 'terrain';
    ctx.savedOverlays = ['atmosphere'];
    ctx.replayTimeMode = 'browser';
  }
  ctx.$('search').value = '';
  ctx.clearSearch24h();
  ctx.savedTypes = ['para', 'wx', 'bircom'];
  ctx.savedMarkerWindow = '900';
  ctx.savedTrackWindow = '43200';
  ctx.listSort = 'name';
  ctx.savedVarioTrackMode = false;
  ctx.savedBaroEnabled = false;
  ctx.baroEnabled = false;
  ctx.savedS3dHaloEnabled = true;
  ctx.s3dHaloEnabled = true;
  ctx.savedS3dTrackShadow = true;
  ctx.s3dTrackShadow = true;
  ctx.savedS3dMarkerSize = '1';
  ctx.s3dMarkerSize = '1';
  ctx.s3dTrueScaleEnabled = false;
  ctx.savedS3dLabelSize = 1;
  ctx.s3dLabelSize = 1;
  ctx.savedTracksVisible = true;
  ctx.tracksVisible = true;
  ctx.savedReplayLabelsHidden = false;
  ctx.replayLabelsHidden = false;
  ctx.savedLabelsMode = 'declutter';
  ctx.labelsMode = 'declutter';
  ctx.altUnit = 'm'; ctx.speedUnit = 'kmh'; ctx.tempUnit = 'c'; ctx.climbUnit = 'mps';
  applySavedMenuPrefs();
  if (restoreDefaults) {
    applySavedLayers();
    ctx.syncReplayTimeToggle();
  }
  ctx.redrawAllTracks();
  saveMenuPrefs();
  syncUnitButtons();
  ctx.clearListHint();
  ctx.needMeta = true;
  ctx.render();
  ctx.fetchLive(true);
  ctx.showToast(restoreDefaults ? 'Defaults restored' : 'Filters reset');
}
function isMetricPreset() {
  return ctx.altUnit === 'm' && ctx.speedUnit === 'kmh' && ctx.tempUnit === 'c' && ctx.climbUnit === 'mps';
}
function isAviationPreset() {
  return ctx.altUnit === 'ft' && ctx.speedUnit === 'kt' && ctx.tempUnit === 'f' && ctx.climbUnit === 'fpm';
}
function isUsPreset() {
  return ctx.altUnit === 'ft' && ctx.speedUnit === 'mph' && ctx.tempUnit === 'f' && ctx.climbUnit === 'fpm';
}
function syncTrackLayersOnMap() {
  // While 3D is active the three.js tubes draw the tracks; keep the Leaflet
  // layers off the map so their straight polylines cannot show through
  // not-yet-loaded satellite tiles as angular chords.
  const hideFor3d = !!ctx.map3dActive();
  for (const [address, entry] of ctx.selectedTracks().entries()) {
    if (!entry.layer) continue;
    const hideForReplay = ctx.replayActive() && address === ctx.replayFollowAddress();
    if (!hideForReplay && !hideFor3d && ctx.tracksVisible) {
      if (!ctx.map().hasLayer(entry.layer)) entry.layer.addTo(ctx.map());
    } else if (ctx.map().hasLayer(entry.layer)) {
      ctx.map().removeLayer(entry.layer);
    }
  }
  if (ctx.replayActive()) {
    if (ctx.tracksVisible && !hideFor3d && !ctx.map().hasLayer(ctx.replayTrackGroup())) ctx.replayTrackGroup().addTo(ctx.map());
    if ((!ctx.tracksVisible || hideFor3d) && ctx.map().hasLayer(ctx.replayTrackGroup())) ctx.map().removeLayer(ctx.replayTrackGroup());
  }
}
function toggleTrackVisibility() {
  ctx.setTracksVisible(!ctx.tracksVisible);
}
function syncUnitButtons() {
  ctx.$('presetMetricBtn').classList.toggle('active', isMetricPreset());
  ctx.$('presetAviationBtn').classList.toggle('active', isAviationPreset());
  ctx.$('presetUsBtn').classList.toggle('active', isUsPreset());
  ctx.$('unitAltBtn').textContent = `Alt: ${ctx.altUnit === 'ft' ? 'ft' : 'm'}`;
  ctx.$('unitSpeedBtn').textContent = `Speed: ${ctx.speedUnit === 'kt' ? 'kt' : ctx.speedUnit === 'mph' ? 'mph' : 'km/h'}`;
  ctx.$('unitTempBtn').textContent = `Temp: ${ctx.tempUnit === 'f' ? '°F' : '°C'}`;
  ctx.$('unitClimbBtn').textContent = `Vario: ${ctx.climbUnit === 'fpm' ? 'fpm' : 'm/s'}`;
  syncVarioLegend();
  ctx.updateFilterBadge();
  ctx.syncScaleControl();
  ctx.renderMeasure();
}
function applyUnitPreset(mode) {
  if (mode === 'aviation') {
    ctx.altUnit = 'ft'; ctx.speedUnit = 'kt'; ctx.tempUnit = 'f'; ctx.climbUnit = 'fpm';
  } else if (mode === 'us') {
    ctx.altUnit = 'ft'; ctx.speedUnit = 'mph'; ctx.tempUnit = 'f'; ctx.climbUnit = 'fpm';
  } else {
    ctx.altUnit = 'm'; ctx.speedUnit = 'kmh'; ctx.tempUnit = 'c'; ctx.climbUnit = 'mps';
  }
  saveMenuPrefs();
  syncUnitButtons();
  ctx.render();
}
function applySavedLayers() {
  ctx.applyingSavedLayers = true;
  try {
    // Booting straight into 3D: leave the Leaflet base layer unattached so
    // the hidden 2D map does not fetch a duplicate copy of the tiles.
    if (!ctx.deferLeafletBaseLayer?.()) {
      const baseKey = ctx.BASE_LAYER_KEYS()[ctx.savedBaseLayer] ? ctx.savedBaseLayer : 'terrain';
      for (const [key, layer] of Object.entries(ctx.BASE_LAYER_KEYS())) {
        if (key === baseKey) {
          if (!ctx.map().hasLayer(layer)) ctx.map().addLayer(layer);
        } else if (ctx.map().hasLayer(layer)) {
          ctx.map().removeLayer(layer);
        }
      }
    }

    const wanted = new Set(ctx.savedOverlays);
    // Thermal windows and clouds/radar are separate exclusive groups;
    // saved state keeps one per group by priority.
    if (wanted.has('thermals')) wanted.delete('thermals1h');
    if (wanted.has('radar')) wanted.delete('clouds');
    for (const [key, layer] of Object.entries(ctx.OVERLAY_KEYS())) {
      const has = ctx.map().hasLayer(layer);
      if (wanted.has(key) && !has) ctx.map().addLayer(layer);
      else if (!wanted.has(key) && has) ctx.map().removeLayer(layer);
    }
  } finally {
    ctx.applyingSavedLayers = false;
  }
}
function syncVarioLegend() {
  const legend = ctx.$('varioLegend');
  if (!legend) return;
  const show = ctx.varioTrackMode && ctx.isTrackVisible();
  legend.hidden = !show;
  if (!show) return;
  ctx.$('varioLegendLow').textContent = `↓ ${ctx.fmtClimb(-2)}`;
  ctx.$('varioLegendHigh').textContent = `+${ctx.fmtClimb(2.5)} ↑`;
  legend.setAttribute('aria-label', `Vario colour scale from ${ctx.fmtClimb(-2)} sink to +${ctx.fmtClimb(2.5)} climb`);
}
function syncTrackModeButtons() {
  syncVarioLegend();
  const visBtn = ctx.$('btnTrackVisible');
  if (visBtn) {
    visBtn.classList.toggle('active', ctx.tracksVisible);
    visBtn.setAttribute('aria-pressed', String(ctx.tracksVisible));
    visBtn.textContent = ctx.tracksVisible ? 'ON' : 'OFF';
  }
  const flatBtn = ctx.$('btnTrackFlat');
  const varioBtn = ctx.$('btnTrackVario');
  if (!flatBtn || !varioBtn) return;
  flatBtn.classList.toggle('active', !ctx.varioTrackMode);
  varioBtn.classList.toggle('active', ctx.varioTrackMode);
  flatBtn.setAttribute('aria-pressed', String(!ctx.varioTrackMode));
  varioBtn.setAttribute('aria-pressed', String(ctx.varioTrackMode));
}
function setTrackColorMode(vario) {
  if (ctx.varioTrackMode === vario) return;
  ctx.varioTrackMode = vario;
  ctx.savedVarioTrackMode = vario;
  // Persist immediately, before any redraw work that could be interrupted.
  saveMenuPrefs();
  syncTrackModeButtons();
  ctx.redrawAllTracks();
}
function syncBaroButton() {
  const btn = ctx.$('btnBaro');
  if (!btn) return;
  btn.classList.toggle('active', ctx.baroEnabled);
  btn.setAttribute('aria-pressed', String(ctx.baroEnabled));
  btn.textContent = ctx.baroEnabled ? 'ON' : 'OFF';
}
function setBaroEnabled(on) {
  if (ctx.baroEnabled === on) return;
  ctx.baroEnabled = on;
  ctx.savedBaroEnabled = on;
  // Persist immediately, before refreshing any open popup.
  saveMenuPrefs();
  syncBaroButton();
  for (const [address, marker] of ctx.markers()) {
    if (marker.isPopupOpen()) ctx.refreshMarkerPopup(address);
  }
  for (const key of ctx.map3dDomPopupState().keys()) {
    ctx.refresh3DPopup(key);
  }
}
function applyMenuDefaults() {
  if (ctx.menuDefaultsApplied) return;
  ctx.menuDefaultsApplied = true;
  for (const section of ctx.mapFilterPanel().querySelectorAll('.collapsible-section')) section.open = false;
}

export function initPrefs(c) {
  ctx = c;
  // Notify preference buttons (moved from app.js): enabling either requests
  // permission first; the Groups button is the master gate for group bells.
  const wireNotifyButton = (id, get, set) => {
    const btn = (() => { try { return ctx.$(id); } catch (_) { return null; } })();
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (!get()) {
        try { await ctx.ensureNotifyPermission?.(); } catch (_) {}
      }
      set(!get());
      syncNotifyState();
    });
  };
  wireNotifyButton('btnNotifyPinned', () => ctx.notifyPinnedEnabled, v => { ctx.notifyPinnedEnabled = v; });
  wireNotifyButton('btnNotifyGroups', () => ctx.notifyGroupsEnabled, v => { ctx.notifyGroupsEnabled = v; });
}

export { isDefaultPrefsState, syncNotifyButtons, syncNotifyState, saveMenuPrefs, applySavedMenuPrefs, resetFilters, isMetricPreset, isAviationPreset, isUsPreset, syncTrackLayersOnMap, toggleTrackVisibility, syncUnitButtons, applyUnitPreset, applySavedLayers, syncVarioLegend, syncTrackModeButtons, setTrackColorMode, syncBaroButton, setBaroEnabled, applyMenuDefaults };

// bindDesktopMenuHover: hover-open behaviour for the desktop menu. Extracted
// from app.js Dec 21 2026. Live state stays in app.js and is reached through hoverCtx
// accessors.

let hoverCtx = null;

function bindDesktopMenuHover(control, open, close, options = null) {
  if (!control) return;
  const config = Array.isArray(options) ? { openTargets: options } : (options || {});
  const targets = config.openTargets && config.openTargets.length ? config.openTargets : [control];
  const openDelay = config.openDelay ?? hoverCtx.MENU_HOVER_OPEN_DELAY_MS();
  const closeDelay = config.closeDelay ?? hoverCtx.MENU_HOVER_CLOSE_DELAY_MS();
  let openTimer = null;
  let closeTimer = null;
  let suppressNextClick = false;
  const cancelOpen = () => {
    if (openTimer === null) return;
    clearTimeout(openTimer);
    openTimer = null;
  };
  const cancelClose = () => {
    if (closeTimer === null) return;
    clearTimeout(closeTimer);
    closeTimer = null;
  };

  // Re-entering any part of the control cancels a pending close, but only the
  // configured trigger targets start an open timer.
  control.addEventListener('mouseenter', cancelClose);
  for (const target of targets) {
    target.addEventListener('mouseenter', () => {
      if (!hoverCtx.desktopMenuHover().matches) return;
      cancelClose();
      if (openTimer !== null) return;
      openTimer = setTimeout(() => {
        openTimer = null;
        open();
      }, openDelay);
    });
    // Keyboard focus opens immediately; suppress the Enter/Space click that
    // would otherwise toggle the freshly opened panel closed again.
    target.addEventListener('focusin', () => {
      if (!hoverCtx.desktopMenuHover().matches) return;
      let focusVisible = true;
      try { focusVisible = target.matches(':focus-visible'); } catch (e) {}
      if (!focusVisible) return;
      cancelOpen();
      cancelClose();
      suppressNextClick = true;
      open();
    });
    target.addEventListener('click', event => {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  control.addEventListener('mouseleave', () => {
    if (!hoverCtx.desktopMenuHover().matches || control.contains(document.activeElement)) return;
    cancelOpen();
    if (closeTimer !== null) return;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      close(false);
    }, closeDelay);
  });
  // Clicks remain immediate and must never be undone by a pending hover timer.
  control.addEventListener('pointerdown', () => {
    suppressNextClick = false;
    cancelOpen();
    cancelClose();
  }, true);
}

export function initMenuHover(c) {
  hoverCtx = c;
}

export { bindDesktopMenuHover };
