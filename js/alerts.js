// Emergency banner, 24h alert history, pinned/group notifications and the
// alert address jump. Extracted from app.js Dec 21 2026. Live state stays in
// app.js and is reached through ctx accessors.

let ctx = null;

function save24hAlerts(nowMs) {
  try {
    const pruned = [...ctx.alerts24hHistory().values()]
      .filter(item => (nowMs - item.tsMs) <= ctx.ALERT_24H_TTL_MS() && !/^need a ride/i.test(String(item.status)))
      .sort((a, b) => b.tsMs - a.tsMs)
      .slice(0, 100);
    localStorage.setItem(ctx.ALERTS_24H_STORAGE_KEY(), JSON.stringify(pruned));
  } catch (e) {}
}
function jumpToAlertAddress(address) {
  const rawKey = String(address || '').toLowerCase();
  const key = ctx.canonicalAddress(rawKey);
  if (!key) return;
  if (ctx.markers().has(key)) {
    const liveA = ctx.findAircraftByAddress(key) || ctx.aircraft().find(x => x.address === key);
    if (liveA && Number.isFinite(liveA.lat) && Number.isFinite(liveA.lon)) {
      if (window.innerWidth <= 800) ctx.revealMapForListAction();
      ctx.map().setView([liveA.lat, liveA.lon], Math.max(ctx.map().getZoom(), ctx.ALERT_FOCUS_ZOOM()), { animate: false });
    }
    if (!ctx.selectedTracks().has(key)) ctx.toggleSelection(key, false);
    ctx.clearLastKnownAlertVisuals();
    ctx.openAircraftOnMap(key, liveA);
    return;
  }
  const item = ctx.alerts24hHistory().get(key) || ctx.alerts24hHistory().get(rawKey);
  if (item && Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
    // Mobile: exit the list overlay so the map and the alert pin are visible.
    // The old scrollIntoView was a no-op while list-mode covered the map.
    ctx.revealMapForListAction();
    // Select like the live branch so the unselect/cancel controls appear;
    // without this the pin+popup looked selected with no way to cancel.
    if (!ctx.selectedTracks().has(key)) ctx.toggleSelection(key, false);
    const nowMs = ctx.serverNow();
    const lastSeenMs = item.latestTsMs || item.tsMs;
    const lastSeenAge = ctx.fmtAge(Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000)));
    const exactTime = ctx.formatClockAtZone(lastSeenMs);
    const lastSeenClock = ctx.lastSeenClockText(lastSeenMs, item.lat, item.lon, exactTime);
    const outcome = describeAlertOutcome(item, nowMs);
    const lastStatus = item.lastStatus || item.status;
    const liveA = ctx.aircraft().find(x => x.address === key);
    let altM = Number.isFinite(item.alt) ? item.alt : liveA?.altitude;
    if (altM == null && item.raw) {
      const altMatch = item.raw.match(/\/A=(-?\d{6})/);
      if (altMatch) altM = Math.round(parseInt(altMatch[1], 10) * 0.3048);
    }
    if (altM == null) {
      const lastAlt = ctx.lastAltCache().get(key);
      if (lastAlt) {
        const d = ctx.distMeters(lastAlt.lat, lastAlt.lon, item.lat, item.lon);
        if (d <= 20) altM = lastAlt.alt;
      }
    }
    const latStr = item.lat.toFixed(6), lonStr = item.lon.toFixed(6);
    const mapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(latStr + ',' + lonStr)}`;
    const posText = altM != null ? `${latStr},${lonStr},${ctx.fmtAltCompact(altM)}` : `${latStr},${lonStr}`;
    const shareUrl = `${location.href.replace(/#.*/, '')}#${item.lat.toFixed(4)},${item.lon.toFixed(4)},${Math.max(ctx.map().getZoom(), ctx.ALERT_FOCUS_ZOOM())},${encodeURIComponent(item.address)},${ctx.getCurrentViewToken()}`;
    const updateStatus = outcome || (item.alertStillOn ? 'Alert still on' : (item.normalAfter ? 'Normal after alert' : ''));
    const inferredStatus = typeof ctx.getInferredStatus === 'function' ? ctx.getInferredStatus(liveA || { lat: item.lat, lon: item.lon, altitude: altM, speed: 0, climb: 0, aprsPacket: item.raw || '' }) : '';
    const sarTxt = [
      `SAR Info: ${item.name}`,
      `Status: ${item.status || 'Unknown'}`,
      updateStatus ? `Update status: ${updateStatus}` : null,
      inferredStatus ? `Inferred status: ${inferredStatus}` : null,
      `Coords: ${latStr}, ${lonStr}`,
      `Alt: ${altM != null ? ctx.fmtAlt(altM) : 'N/A'}`,
      `Last heard: ${lastSeenAge}`,
      `Map: ${mapsUrl}`,
      `Tracker: ${shareUrl}`
    ].filter(Boolean).join('\n');
    const alertA = ctx.alertAircraftForItem(item, key, altM, lastSeenMs);
    const alertHtml = `
        <div class="popup-title">${ctx.esc(item.name)}</div>
        <div class="popup-actions">
          <button type="button" data-act="alert-sar" data-sar="${ctx.esc(sarTxt)}">📋 SAR</button>
        </div>
        <div class="popup-grid">
          <div class="popup-value"><span>Alert</span><br><b style="color:var(--red)">${ctx.esc(item.status)}</b></div>
          <div class="popup-value"><span>Type</span><br><b>${ctx.esc(ctx.typeName(alertA))}</b></div>
          <div class="popup-value"><span>Last status</span><br><b>${ctx.esc(lastStatus)}</b></div>
          <div class="popup-value popup-full popup-last-seen"><span>Last seen</span><b>${ctx.esc(`${lastSeenClock} (${lastSeenAge})`)}</b></div>
          ${outcome ? `<div class="popup-value popup-full"><span>State</span><br><b style="color:var(--yellow)">${ctx.esc(outcome)}</b></div>` : ''}
          <div class="popup-value popup-full"><span>Position</span><br><a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;text-decoration:underline">${ctx.esc(posText)}</a></div>
        </div>
        ${item.raw ? `<div class="popup-raw">${ctx.esc(item.raw)}</div>` : ''}
      `;
    ctx.showLastKnownAlertMarker(alertA, alertHtml);
    if (ctx.map3dReady() && ctx.map3dActive()) {
      // 3D: move the camera to the last known location and open the custom 3D
      // popup. A Leaflet popup would be attached to the hidden 2D map and never
      // visible.
      ctx.openAircraftOnMap(key, alertA, ctx.ALERT_FOCUS_ZOOM(), false);
      ctx.openAlertPopup3D(`alert:${key}`, alertHtml, alertA);
    } else {
      ctx.map().setView([item.lat, item.lon], Math.max(ctx.map().getZoom(), ctx.ALERT_FOCUS_ZOOM()));
      // Defer until after the view move so Leaflet doesn't close/auto-pan it.
      requestAnimationFrame(() => {
        if (ctx.openLastKnownAlertPopup2D) ctx.openLastKnownAlertPopup2D(alertA, alertHtml);
        else L.popup({ ...ctx.POPUP_OPTIONS(), maxWidth: 360 })
          .setLatLng([item.lat, item.lon])
          .setContent(alertHtml)
          .openOn(ctx.map());
      });
    }
  }
}
function describeAlertOutcome(item, nowMs) {
  if (item.normalAfter) return 'Update: Seems back to normal';
  const latestAgeSec = Math.max(0, Math.floor((nowMs - (item.latestTsMs || item.tsMs)) / 1000));
  if (item.alertStillOn) {
    return latestAgeSec < ctx.OFFLINE_THRESHOLD_SEC() ? 'still live · alert on' : 'Went offline with alert still on';
  }
  return latestAgeSec >= ctx.OFFLINE_THRESHOLD_SEC() ? 'offline' : '';
}
function record24hAlerts(list, nowMs) {
  let changed = false;
  for (const [key, item] of ctx.alerts24hHistory().entries()) {
    if ((nowMs - item.tsMs) > ctx.ALERT_24H_TTL_MS() || /^need a ride/i.test(String(item.status))) {
      ctx.alerts24hHistory().delete(key);
      changed = true;
    }
  }
  for (const a of list) {
    const emergText = ctx.parseEmergencyStatus(a.aprsPacket);
    if (!emergText || /^need a ride/i.test(emergText)) continue;
    const prev = ctx.alerts24hHistory().get(a.address);
    const nextTs = Math.max(a.receivedAtMs || nowMs, prev ? prev.tsMs : 0);
    const nextLatestTs = Math.max(a.receivedAtMs || nowMs, prev ? (prev.latestTsMs || 0) : 0);
    const nextLat = Number.isFinite(a.lat) ? a.lat : (prev ? prev.lat : null);
    const nextLon = Number.isFinite(a.lon) ? a.lon : (prev ? prev.lon : null);
    if (!prev || prev.status !== emergText || prev.tsMs !== nextTs || prev.latestTsMs !== nextLatestTs || !prev.firstTsMs) {
      ctx.alerts24hHistory().set(a.address, {
        address: a.address,
        name: ctx.displayName(a),
        status: emergText,
        lastStatus: emergText,
        lat: nextLat,
        lon: nextLon,
        alt: Number.isFinite(a.altitude) ? a.altitude : (prev ? prev.alt : null),
        raw: a.aprsPacket || (prev ? prev.raw : ''),
        tsMs: nextTs,
        firstTsMs: prev ? (prev.firstTsMs || nextTs) : nextTs,
        latestTsMs: nextLatestTs,
        normalAfter: false,
        alertStillOn: true
      });
      changed = true;
    }
  }
  if (changed) save24hAlerts(nowMs);
}
function buildAlertRowHtml(it, nowMs) {
  const lastSeenMs = it.latestTsMs || it.tsMs;
  const ageSec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
  const outcome = describeAlertOutcome(it, nowMs);
  const statusText = it.status || 'Emergency alert';
  const lastStatus = it.lastStatus || statusText;
  const outcomeHtml = outcome ? `<br><span style="color:var(--yellow);font-weight:600">${ctx.esc(outcome)}</span>` : '';
  const lastStatusHtml = (lastStatus && lastStatus !== statusText) ? `<br><span style="color:var(--muted)">Last: ${ctx.esc(lastStatus)}</span>` : '';
  // Show when the alert was first received; the age below stays "last seen",
  // matching the age shown for aircraft in the main list.
  const alertTimeMs = it.firstTsMs || it.tsMs;
  const alertTime = ctx.HMS_FORMAT().format(alertTimeMs);
  const label = `${it.name} - ${statusText}`;
  return `<div class="aircraft emergency" data-alert-addr="${ctx.esc(it.address)}" data-key="${ctx.esc(it.address)}" tabindex="0" role="option" aria-selected="false" aria-label="${ctx.esc(label)}">
    <div class="stripe" style="background:var(--red)"></div>
    <div>
      <div class="callsign">${ctx.esc(it.name)}</div>
      <div class="meta"><span style="color:var(--red);font-weight:600">${ctx.esc(statusText)}</span>${lastStatusHtml}${outcomeHtml}</div>
    </div>
    <div class="alt station-alt" title="Alert first received"><span data-ts="${alertTimeMs}">${ctx.esc(alertTime)}</span><div class="age-row"><span class="age" data-ts="${lastSeenMs}" title="Last seen">${ctx.fmtAge(ageSec)}</span></div></div>
  </div>`;
}
function render24hAlertsSummary(nowMs) {
  const box = ctx.$('alerts24hSummary');
  const head = ctx.$('alertsSectionHead');
  const toggle = ctx.$('alertsToggle');
  const countEl = ctx.$('alertsCount');
  for (const [key, item] of ctx.alerts24hHistory().entries()) {
    if ((nowMs - item.tsMs) > ctx.ALERT_24H_TTL_MS() || /^need a ride/i.test(String(item.status))) {
      ctx.alerts24hHistory().delete(key);
    }
  }
  const allItems = [...ctx.alerts24hHistory().values()].sort((a, b) => (b.latestTsMs || b.tsMs) - (a.latestTsMs || a.tsMs));

  if (!allItems.length) {
    ctx.alertsSummarySig = '';
    box.hidden = true;
    box.innerHTML = '';
    if (head) head.hidden = true;
    if (countEl) countEl.textContent = '0';
    return;
  }

  // Ages tick in place via the 1 s ticker (data-ts spans); rebuild this
  // innerHTML only on data/collapse changes and a 15 s time bucket (the
  // outcome text is time-derived). Rebuilding it every second destroyed
  // hover/focus and reparsed the list for nothing.
  const sig = `${Math.floor(nowMs / 15000)}|${ctx.alertsCollapsed() ? 1 : 0}|`
    + allItems.map(it => `${it.address}|${it.status}|${it.lastStatus}|${it.tsMs}|${it.latestTsMs}|${it.name}|${it.normalAfter ? 1 : 0}${it.alertStillOn ? 1 : 0}`).join(';');
  if (sig === ctx.alertsSummarySig) return;
  ctx.alertsSummarySig = sig;

  if (head) {
    head.hidden = false;
    head.classList.toggle('collapsed', ctx.alertsCollapsed());
  }
  if (toggle) toggle.setAttribute('aria-expanded', String(!ctx.alertsCollapsed()));
  if (countEl) countEl.textContent = String(allItems.length);
  box.hidden = ctx.alertsCollapsed();
  box.innerHTML = `<div class="aircraft-list alerts-list" role="listbox" aria-label="Emergency alerts">${allItems.map(it => buildAlertRowHtml(it, nowMs)).join('')}</div>`;
}
function checkPinnedNotifications() {
  if (!ctx.alertsEnabled()) return;
  const isNotifyTarget = id => (ctx.notifyPinnedEnabled() && ctx.pinnedAircraft().has(id)) ||
    (ctx.notifyGroupsEnabled() && ctx.notifyGroupMatch(id));
  for (const id of ctx.lastPinnedStatus().keys()) {
    if (!isNotifyTarget(id)) ctx.lastPinnedStatus().delete(id);
  }
  const notifyStatuses = new Set(['Distress call', 'Distress call automatically', 'Need medical help', 'Need a ride', 'Landed well']);
  for (const a of ctx.aircraft()) {
    if (!isNotifyTarget(a.address)) continue;
    const st = ctx.getDisplayStatus(a);
    const prev = ctx.lastPinnedStatus().get(a.address);
    if (st && st !== prev && (notifyStatuses.has(st) || ctx.isEmergency(a))) {
      ctx.playBeep();
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(`${ctx.displayName(a)}: ${st}`, { body: `Alt: ${ctx.fmtAlt(a.altitude) || 'N/A'} · ${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}` });
      }
    }
    if (st) ctx.lastPinnedStatus().set(a.address, st);
  }
}
function renderEmergencyBanner(visible) {
  const emergencies = visible.filter(ctx.isEmergency);
  if (emergencies.length > 0) {
    const first = emergencies[0];
    const msg = `🚨 ${emergencies.length} Emergency: ${ctx.displayName(first)}`;
    const sig = `${first.address}|${emergencies.length}|${msg}`;
    if (ctx.emergencyBannerDismissedSig && ctx.emergencyBannerDismissedSig !== sig) ctx.emergencyBannerDismissedSig = null;
    if (ctx.$('emergencyBannerText').textContent !== msg) ctx.$('emergencyBannerText').textContent = msg;
    ctx.$('emergencyJump').dataset.addr = first.address;
    ctx.$('emergencyBanner').dataset.sig = sig;
    const showBanner = !ctx.emergencyBannerDismissedSig;
    ctx.$('emergencyBanner').classList.toggle('show', showBanner);
    ctx.$('mapWrap').classList.toggle('has-emergency', showBanner);
  } else {
    ctx.$('emergencyBanner').classList.remove('show');
    ctx.$('mapWrap').classList.remove('has-emergency');
    ctx.emergencyBannerDismissedSig = null;
  }
}
async function ensureNotifyPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    await Notification.requestPermission();
  }
}

export function initAlerts(c) {
  ctx = c;
}

export { save24hAlerts, jumpToAlertAddress, describeAlertOutcome, record24hAlerts, buildAlertRowHtml, render24hAlertsSummary, checkPinnedNotifications, renderEmergencyBanner, ensureNotifyPermission };
