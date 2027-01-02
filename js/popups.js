// Popups: aircraft/popup HTML, 2D+3D popup positioning and refresh, message and
// hash-lookup popups, and the popup pane helpers. Extracted from app.js Dec 21
// 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

function refreshAglPopupsForAddress(address) {
  if (!address) return;
  refreshOpenPopupForAddress(address);
  refresh3DPopupForAddress(address);
}
function refreshAglPopupsForTile(tileKey) {
  let changed = false;
  for (const a of ctx.aircraft()) {
    if (!a.address || ctx.getResolvedType(a) === 15) continue;
    const c = ctx.aglTileCoord(a.lon, a.lat);
    if (!c || c.key !== tileKey) continue;
    changed = true;
    refreshAglPopupsForAddress(a.address);
  }
  if (changed) ctx.scheduleRender();
  return changed;
}
function s3dUnbindPopupDetails(state) {
  if (!state) return;
  if (state.detailsEl && state.detailsHandler) {
    try { state.detailsEl.removeEventListener('toggle', state.detailsHandler); } catch (err) {}
  }
  state.detailsEl = null;
  state.detailsHandler = null;
}
function s3dBind2DPopupHandlers(popupEl, key, address) {
  if (!popupEl) return;
  const state = ctx.map3dDomPopupState().get(key) || { popup: null, detailsOpen: false };
  const detailsEl = popupEl.querySelector('[data-popup-details]');
  s3dUnbindPopupDetails(state);
  if (detailsEl) {
    detailsEl.open = !!state.detailsOpen;
    // <details> emits toggle, not change. Store the listener so a replaced
    // popup body can unbind it instead of accumulating detached handlers.
    const handler = () => {
      state.detailsOpen = detailsEl.open;
      ctx.map3dDomPopupState().set(key, state);
    };
    detailsEl.addEventListener('toggle', handler);
    state.detailsEl = detailsEl;
    state.detailsHandler = handler;
  }
  ctx.map3dDomPopupState().set(key, state);
  popupEl.querySelectorAll('.popup-actions button').forEach(btn => {
    btn.onclick = ev => {
      ev.preventDefault();
      ev.stopPropagation();
      const act = btn.dataset.act;
      const addr = (btn.dataset.addr || address || '').toLowerCase();
      if (act === 'alert-sar') {
        const txt = btn.dataset.sar || '';
        if (txt) ctx.copyTextToClipboard(txt, 'SAR copied');
        return;
      }
      if (act === 'replay') {
        if (!addr) return;
        ctx.replayFollowAddress = addr;
        ctx.clear3DReplayFollowMarkers();
        ctx.replayOnlyFocus = true;
        ctx.replayDirection = 1;
        ctx.followCenteringPaused = false;
        ctx.syncReplayDirectionButton();
        ctx.syncRecenterButton();
        ctx.$('replaySlider').value = '0';
        ctx.lastReplayScrubValue = null;
        if (state.popup) state.popup.remove();
        ctx.setReplayMode(true, { startAtTrackStart: true, play: true });
        ctx.syncReplayFollowLabel();
        return;
      }
      if (act === 'group') {
        if (!addr) return;
        ctx.openGroupPicker?.(btn, addr);
        return;
      }
      if (act === 'track') {
        if (!addr) return;
        ctx.toggleSelection(addr, false);
        const aa = ctx.findAircraftByAddress(addr);
        if (aa && state.popup && state.popup.isOpen()) {
          state.popup.setHTML(popup(aa));
          s3dBind2DPopupHandlers(state.popup.getElement(), key, addr);
        }
      } else if (act === 'share') {
        const base = ctx.getShareUrl();
        let url = base;
        if (addr) {
          const hashParts = (base.split('#')[1] || '').split(',');
          while (hashParts.length < 5) hashParts.push('');
          if (!hashParts[4]) hashParts[4] = ctx.getCurrentViewToken();
          hashParts[3] = encodeURIComponent(addr);
          url = `${base.replace(/#.*/, '')}#${hashParts.join(',')}`;
        }
        ctx.copyTextToClipboard(url, 'Link copied');
      } else if (act === 'bircom') {
        const nodeId = btn.dataset.nodeid || String(addr || '').replace(/^bircom:/, '');
        if (nodeId) window.open(`https://tracker.bircom.in/?nodeId=${encodeURIComponent(nodeId)}`, '_blank', 'noopener,noreferrer');
      } else if (act === 'sar') {
        const aa = ctx.findAircraftByAddress(addr);
        if (aa) ctx.copySarInfo(aa);
      } else if (act === 'igc') {
        ctx.downloadIgc(addr);
      }
    };
  });
}
function s3dPositionPopup(popupEl) {
  if (!popupEl?.isConnected) return;
  const wrap = ctx.$('mapWrap');
  const mapEl = ctx.map3dActive() ? (ctx.$('map3d') || ctx.map3d()?.getContainer()) : ctx.$('map');
  if (!wrap || !mapEl) return;
  const wrapRect = wrap.getBoundingClientRect();
  const mapRect = mapEl.getBoundingClientRect();
  const popupRect = popupEl.getBoundingClientRect();
  const safeBottom = popupSafeBottom(mapRect);
  const margin = 8;
  let targetY = mapRect.height / 2;
  if (safeBottom != null) targetY = Math.min(targetY, safeBottom / 2);
  targetY = Math.max(popupRect.height / 2 + margin, Math.min(targetY, mapRect.height - popupRect.height / 2 - margin));
  popupEl.style.left = `${mapRect.left - wrapRect.left + mapRect.width / 2}px`;
  popupEl.style.top = `${mapRect.top - wrapRect.top + targetY}px`;
}
function s3dRepositionOpenPopups() {
  if (!ctx.map3dActive()) return;
  for (const st of ctx.map3dDomPopupState().values()) {
    if (st.popup?.isOpen()) s3dPositionPopup(st.popup.getElement());
  }
}
function refresh3DPopup(key, data = null) {
  const st = ctx.map3dDomPopupState().get(key);
  if (!st?.popup?.isOpen()) return false;
  const item = ctx.map3dDomMarkers().get(key);
  const source = data || item?.popupData || st.data || ctx.findAircraftByAddress(key.startsWith('live:') ? key.slice(5) : key);
  if (!source) return false;
  const html = popup(source);
  if (st.popup.setHTML(html, html)) {
    requestAnimationFrame(() => {
      if (!st.popup?.isOpen()) return;
      s3dBind2DPopupHandlers(st.popup.getElement(), key, source.address || key);
      s3dPositionPopup(st.popup.getElement());
    });
  }
  return true;
}
function refresh3DPopupForAddress(address, data = null) {
  const key = `live:${String(address || '').toLowerCase()}`;
  return refresh3DPopup(key, data);
}
function s3dOpenPopupForKey(key, dataObj) {
  if (!ctx.map3d() || !dataObj) return;
  // Replay uses the focus HUD instead of popups. The typeof guard keeps this
  // function usable in the popup harness, which evaluates it without replay state.
  if (typeof ctx.replayActive() !== 'undefined' && ctx.replayActive()) return;
  for (const [otherKey, st] of ctx.map3dDomPopupState().entries()) {
    if (otherKey !== key && st.popup && st.popup.isOpen()) {
      st.popup.remove();
    }
  }
  let st = ctx.map3dDomPopupState().get(key) || { popup: null, detailsOpen: false, data: null };
  if (!st.popup) st.popup = ctx.s3dCreatePopupController(key);
  // Keep the source on the popup state. Fallback stations/search hits have no
  // DOM marker, so close/refresh logic must be able to inspect their position.
  st.data = dataObj;
  const html = popup(dataObj);
  st.popup.setHTML(html, html);
  st.popup.addTo(ctx.map3d());
  ctx.map3dDomPopupState().set(key, st);
  requestAnimationFrame(() => {
    s3dBind2DPopupHandlers(st.popup.getElement(), key, dataObj.address);
    s3dPositionPopup(st.popup.getElement());
  });
}
function s3dCloseOffscreenPopups() {
  if (!ctx.map3dActive()) return;
  for (const [key, st] of ctx.map3dDomPopupState().entries()) {
    if (!st.popup?.isOpen()) continue;
    const item = ctx.map3dDomMarkers().get(key);
    if (item) {
      // 3D popups are centred in the map instead of pinned to the marker, so an
      // open popup would otherwise keep showing an aircraft that has left the
      // visible viewport.
      if (item.onScreen === false) st.popup.remove();
      continue;
    }
    // A fallback station or a 24h search hit has no DOM marker. Keep its popup
    // while its reported position is still in view; otherwise close it.
    const src = st.data;
    const inView = src && Number.isFinite(src.lat) && Number.isFinite(src.lon) &&
      ctx.map().getBounds().contains([src.lat, src.lon]);
    if (!inView) st.popup.remove();
  }
}
function forgetPopupForMarker(marker) {
  for (const popup of ctx.openPopups()) if (popup._source === marker) ctx.openPopups().delete(popup);
  if (ctx.popupMoveSnapshot()) {
    for (const popup of ctx.popupMoveSnapshot()) if (popup._source === marker) ctx.popupMoveSnapshot().delete(popup);
  }
}
function popupSourceStillAlive(popup) {
  const src = popup._source;
  if (!src) return true; // map-level popup, e.g. the shared-link message
  if (src._trackerMarker || src._isEmergency) {
    let found = false;
    for (const m of ctx.markers().values()) if (m === src) { found = true; break; }
    if (!found) return false;
    if (ctx.clusterGroup().hasLayer(src)) {
      try { return ctx.clusterGroup().getVisibleParent(src) === src; } catch (e) { return false; }
    }
    return true;
  }
  if (src._searchResult) {
    for (const m of ctx.searchResultMarkers().values()) if (m === src) return true;
    return false;
  }
  return true;
}
function showMessagePopup(msg) {
  if (ctx.hashMessagePopup) {
    ctx.map().closePopup(ctx.hashMessagePopup);
    ctx.hashMessagePopup = null;
  }
  const latlng = Array.isArray(ctx.initialCenter()) &&
    Number.isFinite(ctx.initialCenter()[0]) && Number.isFinite(ctx.initialCenter()[1])
    ? ctx.initialCenter()
    : ctx.map().getCenter();

  ctx.hashMessagePopup = L.popup({ ...ctx.POPUP_OPTIONS(), maxWidth: 320, autoPan: false, keepInView: false })
    .setLatLng(latlng)
    .setContent(`<div class="message-popup"><div class="popup-title"><span class="popup-name">${ctx.esc(msg)}</span></div></div>`)
    .openOn(ctx.map());

  requestAnimationFrame(() => {
    if (ctx.hashMessagePopup) ctx.keepPopupAboveBottomBar(ctx.hashMessagePopup.getElement());
  });
}
function showHashLookupMessage(msg) {
  ctx.hashLookupMessageUntilMs = Date.now() + 6000;
  ctx.setStatus('error', msg);
  ctx.showToast(msg, 6000);
  showMessagePopup(msg);
}
function raisePopupPane() {
  const pane = ctx.map().getPane('popupPane');
  const container = ctx.map().getContainer();
  if (!pane || !container || pane.parentElement === container) return;
  pane.classList.add('popup-pane-raised');
  container.appendChild(pane);
  syncRaisedPopupPane();
}
function syncRaisedPopupPane() {
  const pane = ctx.map().getPane('popupPane');
  const mapPane = ctx.map().getPane('mapPane');
  if (!pane || !mapPane) return;
  // Leaflet keeps the pane transform inline; reading it directly avoids a
  // getComputedStyle recalc on every call (this runs during pans/renders).
  // Fall back to computed style only when no inline transform is present.
  const transform = mapPane.style.transform || getComputedStyle(mapPane).transform;
  if (pane.style.transform !== transform) pane.style.transform = transform;
}
function popupSafeBottom(mapRect) {
  const bar = ctx.visibleBottomBarEl();
  if (!bar) return null;
  return bar.getBoundingClientRect().top - mapRect.top - 8;
}
function panPopupInView(popupEl, center) {
  if (!popupEl) return;
  const mapRect = ctx.$('map').getBoundingClientRect();
  const popupRect = popupEl.getBoundingClientRect();
  const safeBottom = popupSafeBottom(mapRect);
  const margin = 8;
  let dx = 0, dy = 0;
  if (center) {
    const popupCenterX = popupRect.left - mapRect.left + popupRect.width / 2;
    const popupCenterY = popupRect.top - mapRect.top + popupRect.height / 2;
    const targetX = mapRect.width / 2;
    const targetY = safeBottom == null ? mapRect.height / 2
      : Math.max(popupRect.height / 2 + margin, Math.min(safeBottom / 2, safeBottom - popupRect.height / 2 - margin));
    dx = popupCenterX - targetX;
    dy = popupCenterY - targetY;
  } else if (safeBottom != null) {
    const overflow = popupRect.bottom - mapRect.top - safeBottom;
    if (overflow > 2) dy = overflow;
  }
  if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
  // Centering on open animates; later corrections apply immediately so the popup never sits over the bar.
  ctx.map().panBy([dx, dy], { animate: center });
}
function centerPopupInView(marker) {
  if (!marker || !marker.isPopupOpen()) return;
  panPopupInView(marker.getPopup()?.getElement(), true);
}
function centerFocusedPopupInView(marker) {
  if (!marker?.isPopupOpen?.()) return;
  const popupEl = marker.getPopup()?.getElement?.();
  if (!popupEl) return;
  const previousTranslate = popupEl.style.translate;
  // Measure the Leaflet-placed position, then offset only enough to centre the
  // popup. Keep any existing offset when the popup is already centred so a
  // later correction cannot accidentally clear it.
  popupEl.style.translate = '';
  const mapRect = ctx.$('map').getBoundingClientRect();
  const popupRect = popupEl.getBoundingClientRect();
  const safeBottom = popupSafeBottom(mapRect);
  const margin = 8;
  const targetX = mapRect.width / 2;
  const targetY = safeBottom == null ? mapRect.height / 2
    : Math.max(popupRect.height / 2 + margin, Math.min(safeBottom / 2, safeBottom - popupRect.height / 2 - margin));
  const dx = popupRect.left + popupRect.width / 2 - (mapRect.left + targetX);
  const dy = popupRect.top + popupRect.height / 2 - (mapRect.top + targetY);
  if (Math.abs(dx) < 4 && Math.abs(dy) < 4) {
    popupEl.style.translate = previousTranslate;
    return;
  }
  popupEl.style.translate = `${-dx}px ${-dy}px`;
}
function keepOpenPopupAboveBar(marker) {
  if (!marker?.isPopupOpen()) return;
  requestAnimationFrame(() => {
    if (!marker.isPopupOpen()) return;
    if (ctx.isFollowedMapMarker(marker) || ctx.isActiveSelectionMarker(marker)) centerFocusedPopupInView(marker);
    else ctx.keepPopupAboveBottomBar(marker.getPopup()?.getElement());
  });
}
function popupRow(label, value) {
  if (value == null || String(value).trim() === '') return '';
  return `<div class="popup-value"><span>${ctx.esc(label)}</span><br><b>${ctx.esc(String(value))}</b></div>`;
}
function popupRowHtml(label, html) {
  if (!html) return '';
  return `<div class="popup-value"><span>${ctx.esc(label)}</span><br><b>${html}</b></div>`;
}
function popup(a) {
  const latStr = a.lat.toFixed(6), lonStr = a.lon.toFixed(6);
  const mapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(latStr + ',' + lonStr)}`;
  const posText = [latStr, lonStr, a.altitude != null ? ctx.fmtAltCompact(a.altitude) : ''].filter(Boolean).join(', ');
  const compInfo = ctx.compParticipantPopupInfo?.(a.address) || null;
  const positionRow = `<div class="popup-value popup-full"><span>${compInfo?.offline ? 'Last known position' : 'Position'}</span><br><a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;text-decoration:underline">${ctx.esc(posText)}</a></div>`;
  const statusText = ctx.getDisplayStatus(a);
  const inferredText = ctx.getInferredStatus(a);
  const wxText = ctx.formatWeatherHtml(a.weather, false);
  const weatherRow = wxText
    ? `<div class="popup-value popup-full"><span>Weather</span><br><b>${wxText}</b></div>`
    : '';
  const seenMs = ctx.displaySeenMs(a);
  const ageSec = Math.max(0, Math.floor((ctx.serverNow() - (seenMs || a.receivedAtMs)) / 1000));
  const lastSeenMs = seenMs
    || (Number.isFinite(Number(a.aprsReceivedAt)) ? Number(a.aprsReceivedAt) * 1000 : 0);
  const localClock = lastSeenMs ? ctx.formatClockAtZone(lastSeenMs)
    : (typeof a.aprsReceivedAt === 'string' ? a.aprsReceivedAt : '');
  const lastSeenClock = ctx.lastSeenClockText(lastSeenMs, a.lat, a.lon, localClock);
  const lastSeenText = lastSeenClock ? `${lastSeenClock} (${ctx.fmtAge(ageSec)})` : ctx.fmtAge(ageSec);
  const course = a.course != null && Number.isFinite(Number(a.course)) ? Number(a.course) : null;
  const courseValue = course != null
    ? `${Math.round(course)}° <span class="popup-course-arrow" style="transform:rotate(${course}deg)" aria-hidden="true">↑</span>`
    : null;

  const isStation = ctx.getResolvedType(a) === 15;
  const aglM = isStation ? null : ctx.approximateAglFor(a);
  const stationRows = [];
  if (isStation) {
    const rxStats = ctx.getStationReceptionStats(a);
    if (rxStats) {
      stationRows.push(popupRow('Aircraft heard', String(rxStats.count)));
      if (rxStats.best24h) {
        const bestAgeSec = Math.max(0, Math.floor((ctx.serverNow() / 1000) - rxStats.best24h.ts));
        stationRows.push(popupRow('Farthest heard (24h)', `${rxStats.best24h.max_km.toFixed(1)} km (${rxStats.best24h.label} · ${ctx.fmtAge(bestAgeSec)})`));
      }
    }
  }

  const baro = (!isStation && ctx.baroEnabled()) ? ctx.barogramChart(a.address) : null;
  const baroVisible = !!baro;
  const detailRows = [
    popupRow('Aircraft type', ctx.typeName(a)),
    popupRow('Over-the-air Name', ctx.displayStreamName(a)),
    popupRow('Callsign / CN', a.callsign),
    popupRow('Registration', ctx.displayRegistration(a)),
    popupRow('Aircraft model', ctx.displayModel(a))
  ].join('');
  const rawSection = a.aprsPacket
    ? `<div class="popup-raw">${ctx.esc(a.aprsPacket)}</div>${a.aprsReceivedAt ? `<div class="muted">Recv: ${ctx.esc(a.aprsReceivedAt)}</div>` : ''}` : '';
  const detailsBlock = (detailRows.replace(/\s+/g, '') || rawSection)
    ? `<details class="popup-details" data-popup-details="1"><summary>Details & raw packet</summary><div class="popup-grid">${detailRows}</div>${rawSection}</details>`
    : '';
  const isBircom = ctx.getResolvedType(a) === ctx.BIRCOM_TYPE();
  const inGroup = !!ctx.inAnyGroup?.(a.address);
  const groupNames = inGroup ? (ctx.groupNamesFor?.(a.address) || []) : [];
  // Popup actions for every aircraft popup (not just live competition
  // participants): open the group picker. The button uses the popup's generic
  // button styling; the active state is the standard button.active look.
  const groupBtnHtml = `<button type="button"${inGroup ? ' class="active"' : ''} data-act="group" data-addr="${ctx.esc(a.address)}" title="${inGroup ? `Groups: ${ctx.esc(groupNames.join(', '))}` : 'Add to a group'}" aria-label="${inGroup ? `Groups: ${ctx.esc(groupNames.join(', '))}` : 'Add to a group'}" aria-pressed="${inGroup}">👥${inGroup ? ` ${groupNames.length}` : ''}</button>`;
  const actionButtons = isStation
    ? `<button type="button" data-act="share" data-addr="${ctx.esc(a.address)}">🔗 Link</button>`
    : isBircom
      ? `${groupBtnHtml}<button type="button" data-act="replay" data-addr="${ctx.esc(a.address)}" title="Replay this aircraft over the last 24 hours">⏱ Replay</button>
      <button type="button" data-act="bircom" data-addr="${ctx.esc(a.address)}" data-nodeid="${ctx.esc(String(a.bircomNodeId || a.address.replace(/^bircom:/,'')))}">↗ Bircom</button>
      <button type="button" data-act="sar" data-addr="${ctx.esc(a.address)}">📋 SAR</button>
      <button type="button" data-act="share" data-addr="${ctx.esc(a.address)}">🔗 Link</button>`
      : `${groupBtnHtml}<button type="button" data-act="replay" data-addr="${ctx.esc(a.address)}" title="Replay this aircraft over the last 24 hours">⏱ Replay</button>
      <button type="button" data-act="sar" data-addr="${ctx.esc(a.address)}">📋 SAR</button>
      <button type="button" data-act="share" data-addr="${ctx.esc(a.address)}">🔗 Link</button>
      <button type="button" data-act="igc" data-addr="${ctx.esc(a.address)}">⬇ IGC</button>`;

  const telemetryRows = [
    positionRow,
    ...(isStation ? [] : [popupRow('~AGL', aglM == null ? 'N/A' : ctx.fmtAltValue(aglM))]),
    popupRow('Climb', a.climb != null ? ctx.fmtClimb(a.climb) : null),
    popupRow('Ground speed', a.speed != null ? ctx.fmtWindSpeed(a.speed) : null),
    popupRowHtml('Track Direction', courseValue),
    `<div class="popup-value popup-full popup-last-seen"><span>Last seen</span><b>${ctx.esc(lastSeenText)}</b></div>`,
    popupRowHtml('Signal (SNR)', ctx.formatSnrHtml(a.snr)),
    weatherRow,
    popupRow('Receiver', a.receiver),
    ...stationRows
  ].join('');

  const baroBlock = baroVisible
    ? `<div class="popup-baro">
        <div class="baro-head"><strong>${ctx.esc(baro.title)}</strong></div>
        <svg class="baro-svg popup-baro-svg" data-addr="${ctx.esc(a.address)}" viewBox="0 0 460 70" preserveAspectRatio="none" role="img" aria-label="Altitude profile: ${ctx.esc(baro.title)}" tabindex="0">${baro.svg}</svg>
      </div>`
    : '';

  return `<div class="popup-title"><span class="popup-name">${compInfo?.rank ? `#${compInfo.rank} ` : ''}${ctx.esc(ctx.displayName(a))}</span>${statusText ? `<span class="popup-status" style="color:${ctx.statusColor(a, statusText)}" title="${ctx.esc(statusText)}">${ctx.esc(statusText)}</span>` : ''}${inferredText ? `<span class="popup-status inferred" title="Inferred from recent fixes, speed, and terrain">${ctx.esc(inferredText)}</span>` : ''}${compInfo?.offline ? `<span class="popup-status">Last known</span>` : ''}</div>
    ${compInfo?.taskName ? `<div class="popup-comp-task">${ctx.esc(compInfo.taskName)}</div>` : ''}
    <div class="popup-actions">${actionButtons}</div>
    ${groupNames.length ? `<div class="popup-groups">👥 ${ctx.esc(groupNames.join(', '))}</div>` : ''}
    ${compInfo?.html || ''}
    <div class="popup-grid">${telemetryRows}</div>
    ${baroBlock}
    ${detailsBlock}`;
}
function refreshMarkerPopup(address, data = null) {
  const m = ctx.markers().get(address);
  if (!m || !m.isPopupOpen()) return;
  const a = data || m._data || ctx.aircraft().find(x => x.address === address);
  if (!a) return;
  const popupEl = m.getPopup()?.getElement();
  const detailsEl = popupEl?.querySelector('[data-popup-details]');
  if (detailsEl) m._detailsOpen = detailsEl.open;
  const html = popup(a);
  if (m._popupSig !== html) {
    m._popupSig = html;
    m.setPopupContent(html);
    keepOpenPopupAboveBar(m);
  }
  const newDetails = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
  if (newDetails) {
    newDetails.open = !!m._detailsOpen;
    newDetails.onTogglePopupDetails = newDetails.onTogglePopupDetails || (() => { m._detailsOpen = newDetails.open; keepOpenPopupAboveBar(m); });
    newDetails.removeEventListener('toggle', newDetails.onTogglePopupDetails);
    newDetails.addEventListener('toggle', newDetails.onTogglePopupDetails);
  }
}
function refreshOpenPopupForAddress(address) {
  const m = ctx.markers().get(address) || ctx.searchResultMarkers().get(address);
  if (!m || !m.isPopupOpen()) return;
  const html = popup(m._data);
  if (m._popupSig === html) return;
  m._popupSig = html;
  m.setPopupContent(html);
  if (m._trackerMarker) keepOpenPopupAboveBar(m);
  else if (ctx.isFollowedMapMarker(m) || ctx.isActiveSelectionMarker(m)) requestAnimationFrame(() => centerFocusedPopupInView(m));
  else requestAnimationFrame(() => centerPopupInView(m));
}

export function initPopups(c) {
  ctx = c;
}

export { refreshAglPopupsForAddress, refreshAglPopupsForTile, s3dUnbindPopupDetails, s3dBind2DPopupHandlers, s3dPositionPopup, s3dRepositionOpenPopups, refresh3DPopup, refresh3DPopupForAddress, s3dOpenPopupForKey, s3dCloseOffscreenPopups, forgetPopupForMarker, popupSourceStillAlive, showMessagePopup, showHashLookupMessage, raisePopupPane, syncRaisedPopupPane, popupSafeBottom, panPopupInView, centerPopupInView, centerFocusedPopupInView, keepOpenPopupAboveBar, popupRow, popupRowHtml, popup, refreshMarkerPopup, refreshOpenPopupForAddress };
