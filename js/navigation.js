// Navigation: revealing an aircraft on the map and the URL hash round-trip
// (loading a #lat,lon,zoom replay link and writing it back). Extracted from app.js
// Dec 21 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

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
function updateUrlHash(force = false) {
  const doUpdate = () => {
    ctx._urlHashLastMs = Date.now();
    ctx._urlHashTimer = null;
    const c = ctx.map().getCenter();
    // F1: during server replay the link carries the moment itself — followed
    // aircraft, playhead ts, range and camera mode — so a shared URL reopens
    // the exact sky. IGC replay is browser-local and is never linkable.
    const serverReplay = ctx.replayActive() && ctx.replaySource() === 'server' && ctx.replayFollowAddress();
    // Comp roster replay: carry the task serverId even when no aircraft is
    // focused, so a copied link reopens the roster replay. Without a ts
    // token the recipient starts at SSS (see the hash-replay apply path).
    const compServerId = (ctx.replayActive() && ctx.replaySource() === 'server' && typeof ctx.compReplayShareServerId === 'function')
      ? String(ctx.compReplayShareServerId() || '')
      : '';
    const aircraft = serverReplay
      ? encodeURIComponent(ctx.replayFollowAddress())
      : (compServerId ? '' : (ctx.activeTrackAddress() ? encodeURIComponent(ctx.activeTrackAddress()) : ''));
    const view = typeof ctx.getCurrentViewToken === 'function' ? ctx.getCurrentViewToken() : '';
    let replaySuffix = '';
    if ((serverReplay || compServerId) && Number.isFinite(ctx.replayTsMs()) && ctx.replayTsMs() > 0) {
      const cam = ctx.replayCameraModeName();
      replaySuffix = `,${Math.floor(ctx.replayTsMs() / 1000)},${ctx.replayRangeIndex()},${(cam === 'cc' || cam === 'fpv') ? cam : ''}`;
    }
    if (compServerId) {
      replaySuffix = replaySuffix
        ? `${replaySuffix},${encodeURIComponent(compServerId)}`
        : `,,,,${encodeURIComponent(compServerId)}`;
    }
    const hash = `#${c.lat.toFixed(4)},${c.lng.toFixed(4)},${ctx.map().getZoom()},${aircraft},${view}${replaySuffix}`;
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
  if (ctx.followedAddress() && ctx.followedAddress() !== address) {
    // Stop live follow so it cannot fight this popup's camera move.
    ctx.toggleFollow(ctx.followedAddress(), { noFocus: true });
  }
  const a = ctx.findAircraftByAddress(address) || fallbackAircraft;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  const m = ctx.markers().get(address);
  const use3D = ctx.map3dReady() && ctx.map3dActive();
  const key3D = `live:${address}`;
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
        // List selection: centre exactly on the aircraft, no altitude/pitch
        // correction or course offset. Matches the 2D path which centres on
        // ground directly.
        dest = ground;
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
        const leafletMarker = m || ctx.searchResultMarkers().get(address);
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
          const popupMarker = ctx.markers().get(address) || ctx.searchResultMarkers().get(address);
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

export { loadHashAircraft, updateUrlHash, openAircraftOnMap };
