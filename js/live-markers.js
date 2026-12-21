// Live markers: syncing live aircraft into 2D/3D markers, the marker smooth
// animation loop, marker size prefs, satellite labels and search-result markers.
// Extracted from app.js Dec 21 2026. Live state stays in app.js and is reached
// through ctx accessors.

let ctx = null;

function s3dMarkerSizeFactor() {
  return ctx.S3D_MARKER_SIZE_FACTOR()[ctx.s3dMarkerSize] ?? 1;
}
function ensureS3dMarkerFx(item) {
  if (!item?.el) return;
  if (!item.el.querySelector('.s3d-alt-line')) {
    item.el.insertAdjacentHTML('beforeend', '<div class="s3d-alt-line"></div>');
  }
  // The halo ring is an ::after on this outer element, but its colours are
  // defined on the recreated .glider-wrap (markerColorStyle). CSS variables set
  // on a child never reach the parent's pseudo-element, so copy them up or the
  // box-shadow var() references fail and the ring disappears.
  const wrap = item.el.querySelector('.glider-wrap');
  if (wrap?.style) {
    for (const name of ['--halo-ring', '--halo-glow']) {
      const value = wrap.style.getPropertyValue(name);
      if (value) item.el.style.setProperty(name, value);
      else item.el.style.removeProperty(name);
    }
  }
}
function clear3DReplayFollowMarkers() {
  // Replay point/focus markers are keyed independently of the followed address,
  // so switching follow target must drop both sets.
  ctx.s3dClearDomMarkers('rpts:');
  ctx.s3dClearDomMarkers('rfocus:');
}
function s3dLabelGridCells(rect, pad) {
  const cells = [];
  const x0 = Math.floor((rect.left - pad) / ctx.S3D_LABEL_GRID_PX());
  const x1 = Math.floor((rect.right + pad) / ctx.S3D_LABEL_GRID_PX());
  const y0 = Math.floor((rect.top - pad) / ctx.S3D_LABEL_GRID_PX());
  const y1 = Math.floor((rect.bottom + pad) / ctx.S3D_LABEL_GRID_PX());
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) cells.push(`${x},${y}`);
  }
  return cells;
}
function sync3DSatLabels() {
  if (!ctx.map3d() || !ctx.map3dReady()) return;
  const on = typeof ctx.satelliteLabelsLayer() !== 'undefined' && ctx.map().hasLayer(ctx.satelliteLabelsLayer());
  try {
    // Same switch drives both label implementations: the vector
    // satlabel-* layers once the satellite style is upgraded, or the
    // Esri raster fallback layer before that / if the fetch failed.
    for (const id of ctx.s3dSatLabelLayerIds()) {
      if (ctx.map3d().getLayer(id)) ctx.map3d().setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    }
  } catch (_) {}
}
function ensureMarkerSmoothRaf() {
  if (ctx.markerSmoothRaf != null) return;
  let lastMarkerRepaintMs = 0;
  const step = () => {
    ctx.markerSmoothRaf = null;
    let any = false;
    let needRepaint = false;
    const now = performance.now();
    // Only visible movers may request a repaint: off-screen markers still
    // step their extrapolator (the loop stays alive via `any`) but must not
    // force full-scene repaints while the camera sits still — the next
    // camera- or poll-driven render catches them up at their current pose.
    // onScreen is refreshed by every render; unknown (never rendered) counts
    // as visible so a fresh marker is never starved of its first paint.
    const repaintIfVisible = (item) => { if (item.onScreen !== false) needRepaint = true; };
    // The glide loop runs per marker per frame; re-querying the icon SVG every
    // frame is pure overhead. Cache it per icon element (setIcon replaces
    // m._icon, which invalidates).
    const iconSvgFor = (m) => {
      if (m._iconSvgEl !== m._icon) {
        m._iconSvgEl = m._icon || null;
        m._iconSvgCache = m._icon?.querySelector?.('.glider-wrap svg') || null;
      }
      return m._iconSvgCache;
    };
    const smoothOne = (m) => {
      if (!m) return;
      // Dead-reckoned markers (all live 2D markers now): step the shared
      // extrapolator per frame. The followed aircraft reads the shared
      // follow pose instead, exactly like its 3D model.
      if (m._liveExtrap) {
        // Hold the display pose while its popup is open: Leaflet retargets the
        // popup on every marker move, so a gliding marker shakes the text being
        // read. Keep the extrapolator clock current so closing the popup resumes
        // smoothly from here instead of taking one big catch-up step.
        if (m.isPopupOpen()) {
          m._liveExtrap.lastStepMs = now;
          return;
        }
        const addr = typeof m.key === 'string' && m.key.startsWith('live:') ? m.key.slice(5) : null;
        let pose = null;
        if (addr && ctx.followedAddress() && ctx.canonicalAddress(addr) === ctx.canonicalAddress(ctx.followedAddress())) {
          const fp = ctx.liveFollowDisplayPos(addr);
          if (fp && Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) pose = fp;
        }
        if (!pose) pose = ctx.s3dStepLiveExtrapolation(m, now);
        if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)) {
          const cur = m.getLatLng();
          if (!cur || cur.lat !== pose.lat || cur.lng !== pose.lon) {
            m.setLatLng([pose.lat, pose.lon]);
            // Followed aircraft: rotate with the live follow course, not the
            // extrapolation seed (which is never stepped for this marker).
            const dc = Number.isFinite(pose.courseDeg) ? pose.courseDeg : m._liveExtrap.courseDeg;
            if (Number.isFinite(dc)) {
              m._displayCourse = dc;
              if (m._data) m._data.displayCourse = dc;
              const svg = iconSvgFor(m);
              if (svg) {
                const pathD = svg.querySelector('path')?.getAttribute('d') || '';
                if (pathD === ctx.ICONS().vehicle || pathD === ctx.ICONS().walking) {
                  const gt = ctx.groundPictogramTransform(m._data, 0);
                  if (gt) svg.style.transform = gt;
                } else {
                  svg.style.transform = `rotate(${dc}deg)`;
                }
              }
            }
            any = true;
          }
          // Keep this aircraft's drawn track attached to its gliding marker.
          if (addr) ctx.syncTrackHeadLine(addr, pose);
        }
        return;
      }
      if (m._targetLat == null || m._targetLon == null) return;
      const cur = m.getLatLng();
      if (!cur) { m._targetLat = m._targetLon = null; return; }
      let dLat = m._targetLat - cur.lat;
      let dLon = m._targetLon - cur.lng;
      if (dLon > 180) dLon -= 360; if (dLon < -180) dLon += 360;
      const dist = Math.hypot(dLat, dLon * Math.cos(cur.lat * Math.PI / 180));
      // Snap very large jumps (teleports/bad data) or when very close.
      if (!Number.isFinite(dist) || dist > 0.05) { // ~5km
        m.setLatLng([m._targetLat, m._targetLon]);
        m._targetLat = m._targetLon = null;
        return;
      }
      if (dist < 0.00001) {
        m.setLatLng([m._targetLat, m._targetLon]);
        m._targetLat = m._targetLon = null;
        return;
      }
      const dt = Math.max(16, now - (m._smoothStart || now));
      m._smoothStart = now;
      const alpha = 1 - Math.exp(-dt / 350);
      // Ease a display bearing toward the raw packet bearing so a noisy
      // one-packet course change doesn't swing the icon's direction instantly.
      const rawCourse = Number.isFinite(m._data?.course) ? ((m._data.course % 360) + 360) % 360 : null;
      if (rawCourse != null) {
        m._displayCourse = Number.isFinite(m._displayCourse)
          ? ctx.s3dWrapLon(m._displayCourse + ctx.s3dWrapLon(rawCourse - m._displayCourse) * alpha)
          : rawCourse;
        // Feed the eased bearing back to the icon builder and rotate the live
        // SVG in place; otherwise the icon snapped to the raw packet bearing
        // on every poll while only the position used this eased course.
        if (m._data) m._data.displayCourse = m._displayCourse;
        const svg = iconSvgFor(m);
        if (svg) {
          const pathD = svg.querySelector('path')?.getAttribute('d') || '';
          if (pathD === ctx.ICONS().vehicle || pathD === ctx.ICONS().walking) {
            const gt = ctx.groundPictogramTransform(m._data, 0);
            if (gt) svg.style.transform = gt;
          } else {
            svg.style.transform = `rotate(${m._displayCourse}deg)`;
          }
        }
      }
      // Cross-track error only nudges that eased bearing (bounded intercept).
      const course = m._displayCourse;
      if (!Number.isFinite(course)) {
        // No bearing to fly with: hold the last position rather than sliding
        // toward a stale target (which can look like a backwards drift).
      } else {
        const latM = 111320;
        const lonM = 111320 * Math.max(0.2, Math.cos(cur.lat * Math.PI / 180));
        const rad = course * Math.PI / 180;
        const north = (m._targetLat - cur.lat) * latM;
        const east = dLon * lonM;
        const along = north * Math.cos(rad) + east * Math.sin(rad);
        const lateral = -north * Math.sin(rad) + east * Math.cos(rad);
        // Only turn toward the target while it is ahead/abeam; never reverse.
        const offset = along < -50 ? 0
          : Math.max(-25, Math.min(25, Math.atan2(lateral, Math.max(300, dist * latM)) * 180 / Math.PI));
        const desired = ctx.s3dWrapLon(course + offset);
        const dRad = desired * Math.PI / 180;
        const stepM = Math.min(dist * latM, Math.max(300, dist * latM) * 0.35);
        m.setLatLng([
          cur.lat + (Math.cos(dRad) * stepM * alpha) / latM,
          ctx.s3dWrapLon(cur.lng + (Math.sin(dRad) * stepM * alpha) / lonM)
        ]);
      }
      any = true;
    };
    const smooth3dOne = (item) => {
      if (!item) return;
      if (item._s3dTargetLat == null && !item._liveExtrap) return;
      // The followed aircraft is animated by liveFollowSmooth (dead reckoning)
      // and drawn straight from it by the WebGL render. Easing the DOM item to
      // the raw packet target here fought that render: the halo/name/HUD was
      // written at the packet position and snapped back on the next frame.
      // Drop the packet-easing target and let the follow tick own the position.
      if (ctx.isFollowedLiveMarker(item)) {
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item._liveExtrap = null;
        item.el.classList.remove('s3d-extrapolated');
        repaintIfVisible(item);
        return;
      }
      if (item._liveExtrap) {
        const beforeLat = item.lat, beforeLon = item.lon, beforeAlt = item.alt;
        const pose = ctx.s3dStepLiveExtrapolation(item, now);
        if (pose) {
          item.lat = pose.lat;
          item.lon = pose.lon;
          if (pose.alt != null) item.alt = pose.alt;
          const poseChanged = item.lat !== beforeLat || item.lon !== beforeLon || item.alt !== beforeAlt;
          if (poseChanged) { any = true; repaintIfVisible(item); }
          item.el.classList.toggle('s3d-extrapolated', !!pose.interpolated);
          // The custom-layer render re-projects every marker each frame. Only
          // position the DOM here when that loop is not running (2D/paused),
          // otherwise this would double the per-frame matrix projections.
          if (!ctx.map3dActive() || ctx.map3dPaused()) {
            item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
            ctx.s3dUpdateDomMarkerPosition(item);
          }
        }
        return;
      }
      let dLat = item._s3dTargetLat - item.lat;
      let dLon = item._s3dTargetLon - item.lon;
      if (dLon > 180) dLon -= 360; if (dLon < -180) dLon += 360;
      const dist = Math.hypot(dLat, dLon * Math.cos(item.lat * Math.PI / 180));
      if (!Number.isFinite(dist) || dist > 0.05) {
        item.lat = item._s3dTargetLat; item.lon = item._s3dTargetLon;
        if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
        ctx.s3dUpdateDomMarkerPosition(item);
        repaintIfVisible(item);
        return;
      }
      if (dist < 0.00001) {
        item.lat = item._s3dTargetLat; item.lon = item._s3dTargetLon;
        if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
        ctx.s3dUpdateDomMarkerPosition(item);
        repaintIfVisible(item);
        return;
      }
      const dt = Math.max(16, now - (item._s3dSmoothStart || now));
      item._s3dSmoothStart = now;
      const alpha = 1 - Math.exp(-dt / 350);
      item.lat = item.lat + dLat * alpha;
      item.lon = item.lon + dLon * alpha;
      if (item._s3dTargetAlt != null && Number.isFinite(item.alt)) item.alt = item.alt + (item._s3dTargetAlt - item.alt) * alpha;
      else if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
      item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
      ctx.s3dUpdateDomMarkerPosition(item);
      repaintIfVisible(item);
      any = true;
    };
    for (const m of ctx.markers().values()) smoothOne(m);
    for (const m of ctx.searchResultMarkers().values()) smoothOne(m);
    if (typeof ctx.map3dDomMarkers() !== 'undefined' && ctx.map3dDomMarkers()) {
      for (const item of ctx.map3dDomMarkers().values()) {
        if (item && typeof item.key === 'string' && item.key.startsWith('live:')) smooth3dOne(item);
      }
    }
    // Keep the 3D tube heads attached to their gliding markers (self-throttled;
    // only the short head tubes rebuild, the main tubes never re-spline).
    ctx.s3dUpdateTrackHeads();
    // Throttle marker-driven repaints to ~10 fps: continuously gliding
    // markers otherwise force full-scene repaints at display rate forever
    // (30 fps still pinned a Chrome renderer at ~100% CPU idle with ~70
    // competition markers in sat3d — DOM markers glide at display rate
    // regardless; only the WebGL scene refresh drops to 10 fps, which is
    // visually smooth at map zooms). Camera-driven renders (pan/zoom/
    // follow) use MapLibre's own loop.
    // needRepaint is only set by visible movers (repaintIfVisible above), so
    // an idle camera with only off-screen traffic requests no repaints here.
    if (needRepaint && ctx.map3dActive() && now - lastMarkerRepaintMs >= 100) {
      lastMarkerRepaintMs = now;
      try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
    }
    if (any) ctx.markerSmoothRaf = requestAnimationFrame(step);
  };
  ctx.markerSmoothRaf = requestAnimationFrame(step);
}
function syncS3dMarkerPrefs() {
  const line = ctx.$('s3dAltitudeLine');
  if (line) {
    line.classList.toggle('active', ctx.s3dAltitudeLine());
    line.setAttribute('aria-pressed', String(ctx.s3dAltitudeLine()));
    line.textContent = ctx.s3dAltitudeLine() ? 'ON' : 'OFF';
  }
  const contrast = ctx.$('s3dHighContrast');
  if (contrast) {
    contrast.classList.toggle('active', ctx.s3dHighContrast());
    contrast.setAttribute('aria-pressed', String(ctx.s3dHighContrast()));
    contrast.textContent = ctx.s3dHighContrast() ? 'ON' : 'OFF';
  }
  document.body.classList.toggle('s3d-high-contrast', ctx.s3dHighContrast());
  const haloBtn = ctx.$('btnHalo');
  if (haloBtn) {
    haloBtn.classList.toggle('active', ctx.s3dHaloEnabled());
    haloBtn.setAttribute('aria-pressed', String(ctx.s3dHaloEnabled()));
    haloBtn.textContent = ctx.s3dHaloEnabled() ? 'ON' : 'OFF';
  }
  document.body.classList.toggle('s3d-halo-off', !ctx.s3dHaloEnabled());
  document.querySelectorAll('.s3d-size-btn').forEach(btn => {
    const active = btn.dataset.s3dSize === ctx.s3dMarkerSize;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  if (ctx.map3dActive() && ctx.map3dReady()) {
    ctx.s3dUpdateDomMarkerPositions();
    try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
  }
}
function setS3dMarkerSize(size) {
  if (!['S', 'M', 'L', 'true'].includes(size) || ctx.s3dMarkerSize === size) return;
  ctx.s3dMarkerSize = size;
  ctx.savedS3dMarkerSize = size;
  ctx.s3dTrueScaleEnabled = size === 'true';
  ctx.saveMenuPrefs();
  syncS3dMarkerPrefs();
  if (ctx.map3dActive()) ctx.sync3DTracks();
  if (ctx.s3dTrueScaleEnabled && (!ctx.map() || ctx.map().getZoom() < 15)) ctx.showToast('True scale on: aircraft are real-size — zoom in to 16+ to see them.', 3600);
}
function showLastKnownAlertMarker(a, html) {
  ctx.clearLastKnownAlertVisuals();
  ctx.lastKnownAlert3DData = a;
  ctx.lastKnownAlertPopupHtml = html;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  try {
    ctx.lastKnownAlertMarker2D = L.marker([a.lat, a.lon], {
      icon: ctx.markerIcon(a),
      zIndexOffset: 1200,
      keyboard: false
    }).addTo(ctx.map());
  } catch (_) {}
  ctx.upsertLastKnownAlert3D();
}
function isActiveSelectionMarker(marker) {
  if (!marker || ctx.replayActive()) return false;
  const addr = marker._data?.address;
  return !!addr && ctx.activeTrackAddress() === addr;
}
function selectedTypeLabels() {
  const selected = ctx.getSelectedTypes();
  if (!selected) return [];
  return [...ctx.$('type').querySelectorAll('input[type="checkbox"]')]
    .filter(b => b.value !== 'all' && b.checked)
    .map(b => {
      const text = b.closest('label')?.querySelector('span')?.textContent || b.value;
      return String(text).trim();
    })
    .filter(Boolean);
}
function ensureSearchResultMarker(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  let m = ctx.searchResultMarkers().get(a.address);
  if (!m) {
    m = L.marker([a.lat, a.lon], { icon: ctx.markerIcon(a), zIndexOffset: 1000 });
    m._searchResult = true;
    m._data = a;
    m._detailsOpen = false;
    m._popupSig = '';
    m.on('click', e => {
      if (ctx.measureMode()) {
        if (e && typeof e.originalEvent !== 'undefined') L.DomEvent.stopPropagation(e.originalEvent);
        const data = m._data || a;
        const lat = Number.isFinite(data.lat) ? data.lat : m.getLatLng().lat;
        const lon = Number.isFinite(data.lon) ? data.lon : m.getLatLng().lng;
        ctx.addMeasurePoint(lat, lon);
        return;
      }
      ctx.toggleSelection(a.address, false);
    });
    m.on('popupopen', () => {
      const html = ctx.popup(m._data);
      if (m._popupSig !== html) {
        m._popupSig = html;
        m.setPopupContent(html);
      }
      const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
      if (d) {
        d.open = !!m._detailsOpen;
        d.onTogglePopupDetails = d.onTogglePopupDetails || (() => { m._detailsOpen = d.open; ctx.keepOpenPopupAboveBar(m); });
        d.removeEventListener('toggle', d.onTogglePopupDetails);
        d.addEventListener('toggle', d.onTogglePopupDetails);
      }
      requestAnimationFrame(() => {
        if (ctx.isFollowedMapMarker(m) || isActiveSelectionMarker(m)) ctx.centerFocusedPopupInView(m);
        else ctx.centerPopupInView(m);
      });
    });
    m.bindPopup(() => ctx.popup(m._data), { ...ctx.POPUP_OPTIONS(), maxWidth: 360, autoPan: false, keepInView: false });
    ctx.setMeasurePopupDetached(m, ctx.measureMode());
    ctx.searchResultGroup().addLayer(m);
    ctx.searchResultMarkers().set(a.address, m);
  } else {
    m._data = a;
    if (m.getLatLng().lat !== a.lat || m.getLatLng().lng !== a.lon) {
      const pred = ctx.livePredictedNow(a);
      m._targetLat = pred.lat; m._targetLon = pred.lon;
      m._smoothFromLat = m.getLatLng().lat; m._smoothFromLon = m.getLatLng().lng;
      m._smoothStart = performance.now();
      ensureMarkerSmoothRaf();
    }
    m.setIcon(ctx.markerIcon(a));
  }
  return m;
}
function syncLiveMarkers(visible, keep, now) {
  let tracksChanged = false;
  // Batch cluster mutations. Adding/removing one marker at a time makes
  // Leaflet.markercluster recompute and re-spiderfy on every live tick.
  const clusterRemove = [];
  const emergencyRemove = [];
  const clusterAdd = [];
  const emergencyAdd = [];
  const clusterMoveIn = [];
  const emergencyMoveIn = [];
  // Attribute groups (car + pilot): grouped members share their
  // representative's marker (with count badge) this tick. Skipped while spiderfied so leg
  // markers are never rebuilt mid-spiderfy.
  const carGroups = ctx.isSpiderfied() ? { reps: new Map(), members: new Set() } : ctx.allMarkerGroups(visible);
  ctx.lastCarGroups = carGroups;
  if (!ctx.isSpiderfied() && ctx.carGroupExpandedRep && !carGroups.reps.has(ctx.carGroupExpandedRep)) ctx.carGroupExpandedRep = null;

  if (!ctx.isSpiderfied()) {
    for (const [key, m] of ctx.markers()) {
      if (!keep.has(key) || carGroups.members.has(key)) {
        ctx.forgetPopupForMarker(m);
        if (m._isEmergency) emergencyRemove.push(m);
        else clusterRemove.push(m);
        ctx.markers().delete(key);
      }
    }
  }

  visible.forEach(a => {
    const key = a.address;
    if (carGroups.members.has(key)) return;
    const emerg = ctx.isEmergency(a);
    const trackColor = ctx.selectedTracks().get(key)?.color || '';
    const focusedLive = ctx.isLiveHudActive(key);
    const groupCount = carGroups.reps.get(key) || 1;
    const iconSig = `${ctx.liveMarkerIconSig(a, focusedLive)}_cargrp${groupCount}`;
    // Stationary-freeze display position (raw a.lat/a.lon untouched).
    const dispLat = Number.isFinite(a.displayLat) ? a.displayLat : a.lat;
    const dispLon = Number.isFinite(a.displayLon) ? a.displayLon : a.lon;
    let m = ctx.markers().get(key);

    if (!m) {
      if (ctx.isSpiderfied() && !emerg) return;
      m = L.marker([dispLat, dispLon], { icon: ctx.markerIcon(a, { count: groupCount }), zIndexOffset: emerg ? 1000 : (focusedLive ? 900 : 0) });
      m._iconSig = iconSig; m._isEmergency = emerg; m._trueLat = a.lat; m._trueLon = a.lon; m._data = a; m._trackerMarker = true;
      // Dead-reckoning state (shared with the 3D marker extrapolator): the
      // 2D marker glides between sparse packets instead of easing toward
      // each stale predicted point and stopping (stop-start judder).
      m.key = 'live:' + key; m.popupData = a;
      ctx.s3dSeedLiveExtrapolation(m, dispLat, dispLon, a.altitude, true);
      m.on('click', e => {
        if (ctx.measureMode()) {
          if (e && typeof e.originalEvent !== 'undefined') L.DomEvent.stopPropagation(e.originalEvent);
          const data = m._data || a;
          const lat = Number.isFinite(data.lat) ? data.lat : m.getLatLng().lat;
          const lon = Number.isFinite(data.lon) ? data.lon : m.getLatLng().lng;
          ctx.addMeasurePoint(lat, lon);
          return;
        }
        const gc = ctx.lastCarGroups?.reps.get(key) || 1;
        if (gc > 1) {
          if (ctx.carGroupExpandedRep === key) {
            ctx.carGroupExpandedRep = null;
            ctx.syncCarSpider();
            // fall through: select + popup for the representative itself
          } else {
            ctx.carGroupExpandedRep = key;
            ctx.carSpiderZoom = ctx.map()?.getZoom?.() ?? null;
            if (ctx.isSpiderfied()) { try { ctx.clusterGroup().unspiderfy?.(); } catch (_) {} }
            ctx.syncCarSpider();
            requestAnimationFrame(() => { try { m.closePopup(); } catch (_) {} });
            return;
          }
        }
        ctx.toggleSelection(key, false);
      });
      m._detailsOpen = false;
      m._popupSig = '';
      m.on('popupopen', () => {
        const html = ctx.popup(m._data);
        if (m._popupSig !== html) {
          m._popupSig = html;
          m.setPopupContent(html);
        }
        const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
        if (d) {
          d.open = !!m._detailsOpen;
          d.onTogglePopupDetails = d.onTogglePopupDetails || (() => { m._detailsOpen = d.open; ctx.keepOpenPopupAboveBar(m); });
          d.removeEventListener('toggle', d.onTogglePopupDetails);
          d.addEventListener('toggle', d.onTogglePopupDetails);
        }
        requestAnimationFrame(() => {
        if (ctx.isFollowedMapMarker(m) || isActiveSelectionMarker(m)) ctx.centerFocusedPopupInView(m);
        else ctx.centerPopupInView(m);
      });
      });
      m.bindPopup(() => ctx.popup(m._data), { ...ctx.POPUP_OPTIONS(), maxWidth: 360, autoPan: false, keepInView: false });
      // The position rAF parks itself while the popup holds the marker still;
      // restart it when reading is done so gliding resumes.
      m.on('popupclose', () => ensureMarkerSmoothRaf());
      ctx.setMeasurePopupDetached(m, ctx.measureMode());
      ctx.markers().set(key, m);
      if (emerg) emergencyAdd.push(m);
      else clusterAdd.push(m);
    } else {
      // Carry the eased bearing onto the fresh aircraft object before the icon
      // signature/HTML is computed; otherwise every poll rebuilt the icon at
      // the raw packet bearing and the rotation snapped back.
      if (Number.isFinite(m._displayCourse)) a.displayCourse = m._displayCourse;
      m._data = a;
      const moved = m._trueLat !== a.lat || m._trueLon !== a.lon;
      if ((!ctx.isSpiderfied() || m._isEmergency) && moved) {
        // Seed the dead-reckoning state with the new packet (one-sided
        // correction, no positional snap); the rAF loop steps it per frame.
        if (m.key !== 'live:' + key) m.key = 'live:' + key;
        m.popupData = a;
        ctx.s3dSeedLiveExtrapolation(m, dispLat, dispLon, a.altitude);
        ensureMarkerSmoothRaf();
        m._trueLat = a.lat; m._trueLon = a.lon;
      }
      if (moved) {
        const trackEntry = ctx.selectedTracks().get(key);
        if (trackEntry && trackEntry.points) {
          // The drawn line must end where the marker actually is, not at the
          // raw packet fix. Seeding the dead-reckoner holds the marker at its
          // previous pose and eases forward over several frames; appending the
          // raw fix here made the line jump ahead of the marker. Keep the raw
          // timestamp for dt/window math; only the position is the held pose.
          const ex = m._liveExtrap;
          // While followed, m._liveExtrap is never stepped (the marker is
          // drawn from liveFollowSmooth), so its pose stays frozen at the
          // first seed and every appended fix would repeat that stale point.
          // Take the fix from the follow pose instead.
          const fp = (ctx.followedAddress() && ctx.canonicalAddress(ctx.followedAddress()) === key)
            ? ctx.liveFollowDisplayPos(key) : null;
          const fix = [
            Number.isFinite(fp?.lat) ? fp.lat : (Number.isFinite(ex?.lat) ? ex.lat : dispLat),
            Number.isFinite(fp?.lon) ? fp.lon : (Number.isFinite(ex?.lon) ? ex.lon : dispLon),
            Number.isFinite(fp?.alt) ? fp.alt : (Number.isFinite(ex?.alt) ? ex.alt : a.altitude),
            Math.floor(a.receivedAtMs / 1000),
          ];
          trackEntry.points.push(fix);
          const cutoffSec = ctx.trackWindowCutoffSec(now, key);
          let trimmed = 0;
          while (trackEntry.points.length > ctx.LIVE_TRACK_MAX_POINTS() ||
                 (trackEntry.points.length > 1 && Number(trackEntry.points[0][3] || 0) < cutoffSec)) {
            trackEntry.points.shift();
            trimmed++;
          }
          // Append-only fast path: a tail fix with no window trim or time gap
          // can extend the existing polyline instead of rebuilding every live
          // update. Any discontinuity keeps the full rebuild.
          const appended = !trimmed && ctx.appendLiveTrackTail(trackEntry, fix);
          if (!appended) {
            if (trackEntry.layer) ctx.map().removeLayer(trackEntry.layer);
            trackEntry.layer = ctx.buildTrackLayer(trackEntry.points, trackEntry.color);
            ctx.addTrackLayerIfVisible(key, trackEntry);
          }
          tracksChanged = true;
        }
      }
      if (!ctx.isSpiderfied() && m._isEmergency !== emerg) {
        if (m._isEmergency) {
          emergencyRemove.push(m);
          clusterMoveIn.push(m);
        } else {
          clusterRemove.push(m);
          emergencyMoveIn.push(m);
        }
        m._isEmergency = emerg;
      }
      if ((!ctx.isSpiderfied() || m._isEmergency) && m._iconSig !== iconSig) {
        m.setIcon(ctx.markerIcon(a, { count: groupCount })); m.setZIndexOffset(emerg ? 1000 : (focusedLive ? 900 : 0)); m._iconSig = iconSig;
      }
      ctx.refreshMarkerPopup(key, a);
    }

    if (ctx.followedAddress() === key) ctx.centerOnFollowed();
  });

  // emergencyGroup is a plain L.layerGroup: it has addLayer/removeLayer,
  // unlike the markercluster group which also has the plural forms.
  for (const l of emergencyRemove) ctx.emergencyGroup().removeLayer(l);
  if (clusterRemove.length) ctx.clusterGroup().removeLayers(clusterRemove);
  if (clusterAdd.length) ctx.clusterGroup().addLayers(clusterAdd);
  for (const l of emergencyAdd) ctx.emergencyGroup().addLayer(l);
  if (clusterMoveIn.length) ctx.clusterGroup().addLayers(clusterMoveIn);
  for (const l of emergencyMoveIn) ctx.emergencyGroup().addLayer(l);
  ctx.syncCarSpider();
  return tracksChanged;
}
function finishMarkerBookkeeping(consumedSearchBypass) {
  for (const [addr, m] of ctx.searchResultMarkers()) {
    if (ctx.markers().has(addr)) {
      ctx.searchResultGroup().removeLayer(m);
      ctx.searchResultMarkers().delete(addr);
    }
  }

  if (ctx.pendingHashSelect && ctx.markers().has(ctx.pendingHashSelect)) {
    const target = ctx.pendingHashSelect;
    ctx.pendingHashSelect = null;
    if (!ctx.selectedTracks().has(target)) ctx.toggleSelection(target, false);
    ctx.revealMapForListAction();
    ctx.openAircraftOnMap(target);
  }
  for (const addr of consumedSearchBypass) ctx.oneTimeSearchBypass().delete(addr);
}

export function initLiveMarkers(c) {
  ctx = c;
}

export { s3dMarkerSizeFactor, ensureS3dMarkerFx, clear3DReplayFollowMarkers, s3dLabelGridCells, sync3DSatLabels, ensureMarkerSmoothRaf, syncS3dMarkerPrefs, setS3dMarkerSize, showLastKnownAlertMarker, isActiveSelectionMarker, selectedTypeLabels, ensureSearchResultMarker, syncLiveMarkers, finishMarkerBookkeeping };
