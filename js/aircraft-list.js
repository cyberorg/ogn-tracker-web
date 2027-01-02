// Aircraft list: rendering the sidebar rows, building row HTML and the row
// click/keyboard handlers. Extracted from app.js Dec 21 2026. Live state stays
// in app.js and is reached through ctx accessors.

let ctx = null;

function aircraftRowFacts(a) {
  let f = ctx.rowFactsCache().get(a);
  if (f && f.epoch === ctx.rowFactsEpoch) return f;
  const status = ctx.getDisplayStatus(a);
  f = {
    epoch: ctx.rowFactsEpoch,
    name: ctx.displayName(a),
    registration: ctx.displayRegistration(a),
    model: ctx.displayModel(a),
    emergency: ctx.isEmergency(a),
    status,
    inferred: ctx.getInferredStatus(a),
    statusColor: ctx.statusColor(a, status),
  };
  ctx.rowFactsCache().set(a, f);
  return f;
}
function rowSignature(a) {
  const track = ctx.selectedTracks().get(a.address);
  const f = aircraftRowFacts(a);
  const rType = ctx.getResolvedType(a);
  const rxStats = rType === 15 ? ctx.getStationReceptionStats(a) : null;
  return [
    a.address, f.name, f.registration, f.model, ctx.typeName(a),
    rType, f.emergency ? 1 : 0, a.altitude ?? '', a.speed ?? '', a.climb ?? '', a.snr ?? '',
    f.status, f.statusColor, f.inferred,
    track ? track.color : '', ctx.pinnedAircraft().has(a.address) ? 1 : 0,
    ctx.inAnyGroup?.(a.address) ? 1 : 0,
    ctx.inMultipleGroups?.(a.address) ? 1 : 0,
    (ctx.groupNamesFor?.(a.address) || []).join('|'),
    ctx.rosterMemberColor?.(a.address) || '',
    ctx.compPilotIsInList(a.address) ? 1 : 0,
    ctx.compIsRetrieve(a.address) ? 1 : 0,
    (!!ctx.activeTask() && ctx.aircraftInActiveTaskArea(a)) ? 1 : 0,
    ctx.followedAddress() === a.address ? 1 : 0,
    ctx.isLiveHudActive(a.address) ? 1 : 0,
    rxStats ? rxStats.count : '',
    a.weather ? JSON.stringify(a.weather) : '',
    a.receivedAtMs,
    a.receiptAtMs || '',
    // Effective stripe colour (per-pilot random / explicit pick / fleet
    // override) so colour changes rebuild the row stripe and dot.
    ctx.typeStripeColor(a),
  ].join('\u0001');
}
function buildRowHtml(a, now, extraMetaHtml = '', beforeNameHtml = '', rowOpts = {}) {
  const { compactAge = false, afterAgeHtml = '' } = rowOpts || {};
  const rawSeenMs = Number(ctx.displaySeenMs(a) || a.receivedAtMs);
  const hasSeenMs = Number.isFinite(rawSeenMs) && rawSeenMs > 0;
  const seenMs = hasSeenMs ? rawSeenMs : 0;
  const ageSec = hasSeenMs ? Math.max(0, Math.floor((now - seenMs) / 1000)) : 0;
  const f = aircraftRowFacts(a);
  const trackEntryKey = ctx.selectedTracks().has(a.address) ? a.address
    : (a.liveLabel && ctx.selectedTracks().has(ctx.canonicalAddress(a.liveLabel)) ? ctx.canonicalAddress(a.liveLabel) : a.address);
  const trackEntry = ctx.selectedTracks().get(trackEntryKey);
  // The row dot also surfaces a group member's roster colour when it has no
  // selected track: membership is independent of selection (no track, no HUD).
  const inGroup = !!ctx.inAnyGroup?.(a.address);
  const groupNames = inGroup ? (ctx.groupNamesFor?.(a.address) || []) : [];
  const groupEntry = !trackEntry && inGroup ? { color: ctx.rosterMemberColor?.(a.address) } : null;
  const dotEntry = trackEntry || groupEntry;
  const dotKey = trackEntry ? trackEntryKey : a.address;
  const isSelected = trackEntry ? ' selected' : '';
  const focusedClass = ctx.isLiveHudActive(a.address) ? ' focused' : '';
  const isPinned = ctx.pinnedAircraft().has(a.address);
  const pinnedClass = isPinned ? ' pinned' : '';
  const groupClass = inGroup ? ' active' : '';
  const emergClass = f.emergency ? ' emergency' : '';
  const rType = ctx.getResolvedType(a);
  const statusText = f.status;
  const inferredText = f.inferred;
  const statusColorValue = f.statusColor;
  const stripeColor = ctx.typeStripeColor(a);
  const nameText = ctx.esc(f.name);
  const ageText = !hasSeenMs ? '—' : (compactAge ? ctx.fmtAge(ageSec).replace(' ago', '') : ctx.fmtAge(ageSec));
  const ageAttrs = compactAge ? ' data-compact-age="1"' : '';
  const ageTsAttr = hasSeenMs ? ` data-ts="${seenMs}"` : '';
  const ageSpanHtml = `<span class="age"${ageTsAttr}${ageAttrs}>${ageText}</span>${afterAgeHtml}`;

  const wxCompactHtml = a.weather ? ctx.formatWeatherHtml(a.weather, true) : '';
  const metrics = rType === 15
    ? []
    : [a.speed != null ? ctx.fmtWindSpeed(a.speed) : '', a.climb != null ? ctx.fmtClimb(a.climb) : ''].filter(Boolean);
  const wxListHtml = wxCompactHtml ? `<span class="wx-line">💨 ${wxCompactHtml}</span>` : '';
  const metricsHtml = metrics.length ? `<br>${metrics.join(' · ')}` : '';
  const statusHtml = statusText ? ` · <span style="color:${statusColorValue};font-weight:600">${ctx.esc(statusText)}</span>` : '';
  const inferredHtml = inferredText ? `<span class="inferred-status" title="Inferred from recent fixes, speed, and terrain">· ${ctx.esc(inferredText)}</span>` : '';
  const inCompArea = !!ctx.activeTask() && ctx.aircraftInActiveTaskArea(a);
  const inCompList = ctx.compPilotIsInList(a.address);
  // Competition pilots without a selected track/group still get a colour dot so
  // the per-pilot random default can be overridden (stations and retrieve
  // vehicles keep fixed type/amber colours and are excluded).
  const compDotColor = !dotEntry && inCompList && rType !== 15 && !ctx.compIsRetrieve(a.address)
    ? (ctx.compMemberColor?.(a.address) || null) : null;
  const dotColor = dotEntry ? dotEntry.color : compDotColor;
  const dotTitle = trackEntry
    ? 'Change aircraft and track colour'
    : (groupEntry ? 'Change member marker colour (overrides group colour)' : 'Change competition pilot colour');
  const trackDotHtml = (dotEntry || compDotColor)
    ? `<input type="color" class="track-dot track-color-input" data-track-color="${ctx.esc(dotKey)}" value="${ctx.esc(dotColor)}" title="${dotTitle}" aria-label="Change colour for ${nameText}">`
    : '';
  // Members keep an active flag wherever they are; non-members only get the
  // "add" affordance while inside the task area.
  const showCompBtn = (inCompList || inCompArea) && rType !== 15;
  const compBtnHtml = showCompBtn ? `<button type="button" class="roster-toggle-btn${inCompList ? ' active' : ''}" data-comp-add="${ctx.esc(a.address)}" title="${inCompList ? 'Remove from competition list' : 'Add to competition list'}" aria-label="${inCompList ? 'Remove' : 'Add'} ${nameText} ${inCompList ? 'from' : 'to'} competition list" aria-pressed="${inCompList}">🏁</button>` : '';
  // Retrieval vehicle toggle next to the flag for anything inside the task area.
  const isRetrieve = ctx.compIsRetrieve(a.address);
  const retrieveBtnHtml = inCompArea && rType !== 15
    ? `<button type="button" class="roster-toggle-btn comp-retrieve-btn${isRetrieve ? ' active' : ''}" data-comp-retrieve="${ctx.esc(a.address)}" title="${isRetrieve ? 'Remove retrieve vehicle' : 'Mark as retrieve vehicle'}" aria-label="${isRetrieve ? 'Unmark' : 'Mark'} ${nameText} ${isRetrieve ? 'as' : 'for'} retrieve" aria-pressed="${isRetrieve}">🚐</button>`
    : '';
  const groupBtnHtml = `<button type="button" class="roster-toggle-btn${groupClass}" data-group="${ctx.esc(a.address)}" title="${inGroup ? `Groups: ${ctx.esc(groupNames.join(', '))}` : `Add ${nameText} to a group`}" aria-label="${inGroup ? `Groups for ${nameText}: ${ctx.esc(groupNames.join(', '))}` : `Add ${nameText} to a group`}" aria-pressed="${inGroup ? 'true' : 'false'}">${'👥'}</button>${compBtnHtml}${retrieveBtnHtml}`;

  let rightColHtml = `${ctx.fmtAlt(a.altitude)}<div class="age-row">${ctx.signalBarsHtml(a.snr)}${ageSpanHtml}</div>`;
  let altClass = 'alt';
  if (rType === 15) {
    altClass = 'alt station-alt';
    const rxStats = ctx.getStationReceptionStats(a);
    const heardCount = rxStats ? rxStats.count : 0;
    rightColHtml = `${ctx.esc(`24h · ${heardCount}`)}<div class="age-row">${ctx.signalBarsHtml(a.snr)}${ageSpanHtml}</div>`;
  }
  // No per-card Follow button (removed Dec 16 2026): following is started
  // from the popup/HUD controls; the alt column is altitude + age only.

  const label = `${f.name} ${statusText ? '- ' + statusText : ''}${inferredText ? '- ' + inferredText : ''}`.trim();
  return `<div class="aircraft${emergClass}${pinnedClass}${isSelected}${focusedClass}" data-key="${ctx.esc(a.address)}" tabindex="0" role="option" aria-selected="${trackEntry ? 'true' : 'false'}" aria-label="${ctx.esc(label)}">
    <div class="stripe" style="background:${stripeColor}" title="${ctx.esc(ctx.typeName(a))}"></div><div><div class="callsign">${trackDotHtml}${beforeNameHtml}${nameText}<button type="button" class="pin-btn${pinnedClass}" data-pin="${ctx.esc(a.address)}" title="${isPinned ? 'Unpin' : 'Pin to top'}" aria-label="${isPinned ? 'Unpin' : 'Pin to top'} ${nameText}" aria-pressed="${isPinned ? 'true' : 'false'}">📌</button>${groupBtnHtml}</div>
    <div class="meta">${ctx.esc([f.registration, f.model, ctx.typeName(a)].filter(Boolean).join(' · '))}${statusHtml}${inferredHtml}${metricsHtml}${wxListHtml}${extraMetaHtml || ''}</div></div>
    <div class="${altClass}">${rightColHtml}</div>
  </div>`;
}
function renderAircraftList(listVisible, now) {
  ctx.$('listCount').textContent = listVisible.length;
  ctx.rowFactsEpoch++;
  const byName = (a, b) =>
    ctx.NAME_COLLATOR().compare(aircraftRowFacts(a).name, aircraftRowFacts(b).name);
  const byLatest = (x, y) =>
    (Number(y.receivedAtMs) || 0) - (Number(x.receivedAtMs) || 0);
  const statusSortCache = new WeakMap();
  const statusSortInfo = x => {
    const cached = statusSortCache.get(x);
    if (cached) return cached;
    const fanet = aircraftRowFacts(x).status;
    let info;
    if (fanet) {
      info = { rank: 0, text: fanet };
    } else {
      const inferred = aircraftRowFacts(x).inferred;
      // Stationary is not a useful activity label here; treat it like no
      // status so those rows order by last seen with the other blank rows.
      info = inferred && inferred !== 'Stationary'
        ? { rank: 1, text: inferred }
        : { rank: 2, text: '' };
    }
    statusSortCache.set(x, info);
    return info;
  };
  const sorted = listVisible.slice().sort((a, b) => {
    // Emergency rows stay first. The followed aircraft comes next, followed by
    // every aircraft with an active track; pinned rows and the selected sort
    // only order the remaining rows (and rows within each group).
    const ea = aircraftRowFacts(a).emergency ? 1 : 0, eb = aircraftRowFacts(b).emergency ? 1 : 0;
    if (ea !== eb) return eb - ea;
    const fa = ctx.followedAddress() === a.address ? 1 : 0, fb = ctx.followedAddress() === b.address ? 1 : 0;
    if (fa !== fb) return fb - fa;
    const ta = ctx.selectedTracks().has(a.address) ? 1 : 0, tb = ctx.selectedTracks().has(b.address) ? 1 : 0;
    if (ta !== tb) return tb - ta;
    const pa = ctx.pinnedAircraft().has(a.address) ? 1 : 0, pb = ctx.pinnedAircraft().has(b.address) ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (ctx.listSort() === 'type') {
      const typeCmp = ctx.NAME_COLLATOR().compare(ctx.typeName(a), ctx.typeName(b));
      if (typeCmp) return typeCmp;
      return byName(a, b);
    }
    if (ctx.listSort() === 'climb') {
      const climbValue = x => {
        if (x.climb == null) return null;
        const v = Number(x.climb);
        return Number.isFinite(v) ? v : null;
      };
      const ca = climbValue(a), cb = climbValue(b);
      if (ca === null && cb !== null) return 1;
      if (cb === null && ca !== null) return -1;
      if (ca !== null && cb !== null && ca !== cb) return cb - ca;
      return byName(a, b);
    }
    if (ctx.listSort() === 'speed') {
      const speedValue = x => {
        if (x.speed == null) return null;
        const v = Number(x.speed);
        return Number.isFinite(v) ? v : null;
      };
      const sa = speedValue(a), sb = speedValue(b);
      if (sa === null && sb !== null) return 1;
      if (sb === null && sa !== null) return -1;
      if (sa !== null && sb !== null && sa !== sb) return sb - sa;
      return byName(a, b);
    }
    if (ctx.listSort() === 'status') {
      const sa = statusSortInfo(a), sb = statusSortInfo(b);
      if (sa.rank !== sb.rank) return sa.rank - sb.rank;
      // Status-bearing rows stay alphabetical within their FANET/inferred
      // group. Rows with no status at all fall back to newest position first.
      if (sa.rank === 2) return byLatest(a, b) || byName(a, b);
      const statusCmp = ctx.NAME_COLLATOR().compare(sa.text, sb.text);
      if (statusCmp) return statusCmp;
      return byName(a, b);
    }
    if (ctx.listSort() === 'latest') {
      return byLatest(a, b) || byName(a, b);
    }
    return byName(a, b);
  });

  const listEl = ctx.$('aircraftList');
  const prevScroll = listEl.scrollTop;
  const activeKey = (document.activeElement && listEl.contains(document.activeElement))
    ? (document.activeElement.closest('.aircraft')?.dataset.key || null)
    : null;

  if (!sorted.length) {
    const q = ctx.$('search').value.trim();
    const selectedTypes = ctx.getSelectedTypes();
    let title = 'No aircraft or stations in current map view.';
    let detail = 'Try panning/zooming, increasing the Active window, or changing filters.';
    let actions = `<button type="button" data-empty-act="reset">Reset filters</button>`;
    if (ctx.collectorPaused()) {
      title = 'Collector paused (>2m old).';
      detail = 'No fresh positions are available. Check collector cron/process and data freshness.';
      actions = `<button type="button" data-empty-act="refresh">Refresh now</button>`;
    } else if (q || selectedTypes) {
      title = 'No matches for current filters/search.';
      detail = 'Clear search, show all types, or reset filters to see aircraft in the current map view.';
      actions =
        (q ? `<button type="button" data-empty-act="clear-search">Clear search</button>` : '') +
        (selectedTypes ? `<button type="button" data-empty-act="show-all">Show all types</button>` : '') +
        `<button type="button" data-empty-act="reset">Reset filters</button>`;
    } else if (ctx.aircraft().length === 0) {
      title = ctx.lastFetchOkAtMs() ? 'No live traffic in this area right now.' : 'Waiting for live data…';
      detail = ctx.lastFetchOkAtMs() ? 'Data source is connected, but nothing is in the current view/window.' : 'Connecting to the live feed. This may take a few seconds.';
      actions = `<button type="button" data-empty-act="refresh">Refresh now</button><button type="button" data-empty-act="reset">Reset filters</button>`;
    }
    listEl.innerHTML = `<div class="empty"><b>${ctx.esc(title)}</b><div>${ctx.esc(detail)}</div><div class="empty-actions">${actions}</div></div>`;
  } else {
    const existingRows = [...listEl.querySelectorAll('.aircraft[data-key]')];
    const existingMap = new Map(existingRows.map(r => [r.dataset.key, r]));
    // Cap rendered rows (zoomed-out views can hold thousands of aircraft;
    // building/keeping every row DOM node makes pan/zoom and polls jank).
    const cappedSorted = sorted.length > 500 ? sorted.slice(0, 500) : sorted;
    const truncated = cappedSorted.length < sorted.length;
    // Decide the structure BEFORE moving any node: rows appended to a fragment
    // are detached from the list, so checking children.length afterwards always
    // looked "changed" and every poll re-inserted every row (the fast path was
    // dead). Same key order + same truncation note means nothing structural.
    let changedStructure = existingRows.length !== cappedSorted.length
      || existingRows.some((r, i) => r.dataset.key !== cappedSorted[i].address)
      || truncated !== !!listEl.querySelector('.airspace-empty');
    const updates = [];
    cappedSorted.forEach(a => {
      const key = a.address;
      const sig = rowSignature(a);
      let row = existingMap.get(key);
      if (row) {
        // Age is refreshed in place by the 1s ticker, so an unchanged signature
        // means we can skip both HTML serialization and DOM replacement here.
        if (row.dataset.rowSig !== sig) {
          const tmp = document.createElement('div');
          tmp.innerHTML = buildRowHtml(a, now);
          const fresh = tmp.firstElementChild;
          fresh.dataset.rowSig = sig;
          row.replaceWith(fresh);
          row = fresh;
        }
        existingMap.delete(key);
      } else {
        const tmp = document.createElement('div');
        tmp.innerHTML = buildRowHtml(a, now);
        row = tmp.firstElementChild;
        row.dataset.rowSig = sig;
        changedStructure = true;
      }
      updates.push(row);
    });

    if (existingMap.size > 0) changedStructure = true;
    if (changedStructure) {
      const frag = document.createDocumentFragment();
      for (const row of updates) frag.appendChild(row);
      if (truncated) {
        const note = document.createElement('div');
        note.className = 'airspace-empty';
        note.textContent = `Showing ${cappedSorted.length} of ${sorted.length} aircraft — zoom in or search to narrow.`;
        frag.appendChild(note);
      }
      listEl.replaceChildren(frag);
    }

    // Restore focus/scroll to avoid disruption during periodic refresh.
    if (Math.abs(listEl.scrollTop - prevScroll) > 2) listEl.scrollTop = prevScroll;
    if (activeKey && !ctx.isUserInteractingWithList()) {
      const focusRow = listEl.querySelector(`.aircraft[data-key="${CSS.escape(activeKey)}"]`);
      if (focusRow && document.activeElement !== focusRow) focusRow.focus({ preventScroll: true });
    }
  }
}
function onAircraftRowClick(e) {
  const emptyAct = e.target.closest('[data-empty-act]');
  if (emptyAct) {
    const act = emptyAct.dataset.emptyAct;
    if (act === 'reset') ctx.resetFilters();
    else if (act === 'clear-search') { ctx.$('search').value = ''; ctx.updateSearchUi(); ctx.clearSearch24h(); ctx.render(); }
    else if (act === 'show-all') ctx.showAllTypes();
    else if (act === 'fit') ctx.fitToResults();
    else if (act === 'refresh') ctx.fetchLive(true);
    return;
  }
  const pinBtn = e.target.closest('.pin-btn');
  if (pinBtn) {
    e.stopPropagation();
    ctx.togglePin(pinBtn.dataset.pin);
    return;
  }
  const followBtn = e.target.closest('.follow-btn');
  if (followBtn) {
    e.stopPropagation();
    ctx.toggleFollowFromList(followBtn.dataset.follow);
    return;
  }
  const compAddBtn = e.target.closest('[data-comp-add]');
  if (compAddBtn) {
    e.stopPropagation();
    ctx.toggleCompetitionPilot(compAddBtn.dataset.compAdd, e.target.closest('.aircraft')?.__compTaskId || undefined);
    return;
  }
  const retrieveBtn = e.target.closest('[data-comp-retrieve]');
  if (retrieveBtn) {
    e.stopPropagation();
    ctx.toggleCompetitionRetrieve(retrieveBtn.dataset.compRetrieve, e.target.closest('.aircraft')?.__compTaskId || undefined);
    return;
  }
  const groupBtn = e.target.closest('[data-group]');
  if (groupBtn) {
    e.stopPropagation();
    ctx.openGroupPicker?.(groupBtn, groupBtn.dataset.group);
    return;
  }
  const row = e.target.closest('.aircraft');
  if (row) ctx.selectAircraftFromList(row.dataset.key, false, row.__compAircraft || null);
}
function onAircraftRowKeydown(e) {
  const listEl = e.currentTarget;
  const row = e.target.closest('.aircraft');
  if (!row) return;
  if (e.key === 'Enter' || e.key === ' ') {
    const pinBtn = e.target.closest('.pin-btn');
    if (pinBtn) {
      e.preventDefault();
      ctx.togglePin(pinBtn.dataset.pin);
      return;
    }
    const followBtn = e.target.closest('.follow-btn');
    if (followBtn) {
      e.preventDefault();
      ctx.toggleFollowFromList(followBtn.dataset.follow);
      return;
    }
    const compAddBtn = e.target.closest('[data-comp-add]');
    if (compAddBtn) {
      e.preventDefault();
      ctx.toggleCompetitionPilot(compAddBtn.dataset.compAdd, row.__compTaskId || undefined);
      return;
    }
    const retrieveBtn = e.target.closest('[data-comp-retrieve]');
    if (retrieveBtn) {
      e.preventDefault();
      ctx.toggleCompetitionRetrieve(retrieveBtn.dataset.compRetrieve, row.__compTaskId || undefined);
      return;
    }
    const groupBtn = e.target.closest('[data-group]');
    if (groupBtn) {
      e.preventDefault();
      e.stopPropagation();
      ctx.openGroupPicker?.(groupBtn, groupBtn.dataset.group);
      return;
    }
    e.preventDefault();
    ctx.selectAircraftFromList(row.dataset.key, false, row.__compAircraft || null);
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const rows = [...listEl.querySelectorAll('.aircraft[data-key]')];
    const idx = rows.indexOf(row);
    if (idx === -1) return;
    const next = rows[e.key === 'ArrowDown' ? idx + 1 : idx - 1];
    if (next) next.focus();
  } else if (row.contains(e.target) && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();
    e.stopPropagation();
    ctx.toggleFollowFromList(row.dataset.key);
  } else if (row.contains(e.target) && (e.key === 'b' || e.key === 'B')) {
    e.preventDefault();
    e.stopPropagation();
    ctx.openGroupPicker?.(row, row.dataset.key);
  } else if (row.contains(e.target) && (e.key === 'c' || e.key === 'C')) {
    e.preventDefault();
    e.stopPropagation();
    const a = ctx.findAircraftByAddress(row.dataset.key);
    if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
    if (e.shiftKey) ctx.copySarInfo(a);
    else ctx.copyTextToClipboard(`${a.lat.toFixed(6)}, ${a.lon.toFixed(6)}`, 'Coordinates copied');
  }
}

export function initAircraftList(c) {
  ctx = c;
}

export { aircraftRowFacts, rowSignature, buildRowHtml, renderAircraftList, onAircraftRowClick, onAircraftRowKeydown };

// Aircraft search: token/text matching, the 24h server-side fallback, the
// shared search panel UI and fit-to-results. Extracted from app.js Dec 21 2026.
// initSearch(searchCtx) receives getters for live state; the search text cache is
// invalidated from app.js through bumpSearchTextEpoch().

let searchCtx = null;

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
  const compActive = compSearchHost && !compSearchHost.hidden;
  const host = compActive ? compSearchHost : listSearchHost;
  const outcomeStrip = compActive ? document.getElementById('compOutcomeStrip') : null;
  const stripVisible = !!(outcomeStrip && !outcomeStrip.hidden);
  if (compSearchHost) compSearchHost.classList.toggle('has-outcome-strip', stripVisible);

  if (host === compSearchHost) {
    if (stripVisible) {
      if (searchToggle.parentElement !== host || searchToggle.previousElementSibling !== outcomeStrip) {
        host.insertBefore(searchToggle, outcomeStrip.nextSibling);
      }
      if (searchPanel.parentElement !== host || searchPanel.previousElementSibling !== searchToggle) {
        host.insertBefore(searchPanel, searchToggle.nextSibling);
      }
    } else {
      const anchor = outcomeStrip || null;
      if (searchToggle.parentElement !== host || searchToggle.nextElementSibling !== anchor) {
        host.insertBefore(searchToggle, anchor);
      }
      if (searchPanel.parentElement !== host || searchPanel.previousElementSibling !== searchToggle) {
        host.insertBefore(searchPanel, searchToggle.nextSibling);
      }
    }
    return;
  }

  if (searchToggle.parentElement === host && searchPanel.parentElement === host) return;
  host.appendChild(searchToggle);
  host.appendChild(searchPanel);
}

function openSearchPanel() {
  if (!searchPanel || !searchToggle) return;
  searchPanel.hidden = false;
  searchToggle.setAttribute('aria-expanded', 'true');
  searchToggle.classList.add('active');
  updateSearchUi();
  const input = searchCtx.$('search');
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
  searchPanel = searchCtx.$('searchPanel');
  searchToggle = searchCtx.$('btnSearchToggle');
  listSearchHost = document.querySelector('.list-head-actions');
  compSearchHost = searchCtx.$('compSectionHead');
  syncSharedSearchPlacement();
  if (compSearchHost) {
    try {
      new MutationObserver(syncSharedSearchPlacement)
        .observe(compSearchHost, { attributes: true, attributeFilter: ['hidden'] });
    } catch (_) {}
  }
  const outcomeStrip = searchCtx.$('compOutcomeStrip');
  if (outcomeStrip) {
    try {
      new MutationObserver(syncSharedSearchPlacement)
        .observe(outcomeStrip, { attributes: true, attributeFilter: ['hidden'] });
    } catch (_) {}
  }
  searchToggle?.addEventListener('click', event => {
    event.stopPropagation();
    if (searchPanel.hidden) openSearchPanel();
    else closeSearchPanel(true);
  });
  searchCtx.$('search').addEventListener('input', () => {
    updateSearchUi();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = searchCtx.$('search').value.trim();
      searchCtx.clearHashSelectionBypass();
      searchCtx.render();
      if (!q) {
        clearSearch24h();
        searchCtx.render();
        return;
      }
      if (hasViewportSearchMatches()) {
        if (search24hResults.length) { clearSearch24h(); searchCtx.render(); }
      } else {
        fetchSearch24h(q);
      }
    }, 120);
  });
}

export function initSearch(c) {
  searchCtx = c;
  bindSearchUi();
}

export function bumpSearchTextEpoch() {
  searchTextEpoch++;
}

function updateSearchUi() {
  const has = searchCtx.$('search').value.trim().length > 0;
  searchCtx.$('btnSearchToggle')?.classList.toggle('has-query', has);
  // One shared search: the same query filters the competition participant
  // cards (comp.js owns that filter; a stale comp.js just has no hook).
  if (typeof searchCtx.setCompSearchQuery === 'function') searchCtx.setCompSearchQuery(searchCtx.$('search').value);
  searchCtx.updateFilterBadge();
}

function fitToResults() {
  const visible = searchCtx.filtered();
  const pts = visible.filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon)).map(a => [a.lat, a.lon]);
  if (!pts.length) {
    searchCtx.showToast('No visible results to fit');
    return;
  }
  if (pts.length === 1) {
    searchCtx.map().setView(pts[0], Math.max(searchCtx.map().getZoom(), 12));
  } else {
    const bounds = L.latLngBounds(pts);
    searchCtx.map().fitBounds(bounds.pad(0.15), { maxZoom: 13 });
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
  const values = [searchCtx.displayName(a), a.streamName, a.callsign, a.registration,
    a.model, searchCtx.typeName(a), a.id, a.ognId, a.ddbId, a.address, a.liveLabel];
  for (const key of [a.address, a.ddbId, a.id, a.ognId]) {
    const cachedName = searchCtx.nameCache().get(String(key || '').trim().toLowerCase());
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
  const rows = visible || searchCtx.filtered();
  const b = bounds || searchCtx.currentBounds();
  return rows.some(a => searchCtx.isInCurrentViewport(a.lat, a.lon, b, a.altitude));
}

function clearSearch24h() {
  search24hSeq++;
  search24hResults = [];
  for (const m of searchCtx.searchResultMarkers().values()) {
    searchCtx.forgetPopupForMarker(m);
    searchCtx.searchResultGroup().removeLayer(m);
  }
  searchCtx.searchResultMarkers().clear();
}

async function fetchSearch24h(q) {
  const key = q.trim().toLowerCase();
  const seq = ++search24hSeq;
  if (!key) { search24hResults = []; searchCtx.render(); return; }
  try {
    const res = await searchCtx.proxyFetch(`ogn-proxy.php?search=1&q=${encodeURIComponent(key)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('24h search failed');
    const data = await res.json();
    if (seq !== search24hSeq || searchCtx.$('search').value.trim().toLowerCase() !== key) return;
    search24hResults = (Array.isArray(data.results) ? data.results : []).map(r => {
      const a = searchCtx.parseAprsLine(String(r.raw || ''), (Number(r.timestamp) || 0) * 1000);
      if (!a || a.__telemetryOnly || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
      a.aprsPacket = String(r.raw || '');
      a.aprsReceivedAt = Number(r.timestamp) || 0;
      if (r.name) a.streamName = searchCtx.cleanName(r.name);
      if (r.callsign) a.callsign = String(r.callsign);
      if (r.registration) a.registration = String(r.registration);
      if (r.model) a.model = String(r.model);
      if (r.aircraft_type !== '') a.ddbAircraftType = String(r.aircraft_type);
      a.search24h = true;
      searchCtx.applyCachedAircraftMeta(a);
      return a;
    }).filter(Boolean);
    searchCtx.render();
  } catch (e) {
    if (seq === search24hSeq) { search24hResults = []; searchCtx.render(); }
  }
}

function effectiveSearch24hResults() {
  const liveByKey = new Map();
  for (const a of searchCtx.aircraft()) {
    const key = searchCtx.deviceGroupKey(a);
    const prev = liveByKey.get(key);
    if (!prev || (a.receivedAtMs || 0) >= (prev.receivedAtMs || 0)) liveByKey.set(key, a);
  }
  return search24hResults.filter(r => {
    const live = liveByKey.get(searchCtx.deviceGroupKey(r));
    return !live || (Number(r.receivedAtMs) || 0) > (Number(live.receivedAtMs) || 0);
  });
}
export { search24hResults, search24hSeq, matchesAircraftSearch, updateSearchUi, fitToResults, hasViewportSearchMatches, effectiveSearch24hResults, clearSearch24h, searchPanel, searchToggle, openSearchPanel, closeSearchPanel };

// enhanceSelect: upgrades a native <select> into the styled dropdown used by the
// sidebar and filter chips. Extracted from app.js Dec 21 2026. Live state stays in
// app.js and is reached through selCtx accessors.

let selCtx = null;

function enhanceSelect(select) {
  if (!select || select.dataset.enhanced === '1') return;
  const wrap = document.createElement('div');
  wrap.className = 'custom-select';
  if (select.id) wrap.dataset.for = select.id;
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);
  select.dataset.enhanced = '1';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'custom-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (select.id) trigger.id = select.id + 'Trigger';
  const valueEl = document.createElement('span');
  valueEl.className = 'custom-select-value';
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrow.setAttribute('class', 'custom-select-arrow');
  arrow.setAttribute('viewBox', '0 0 10 10');
  arrow.setAttribute('aria-hidden', 'true');
  arrow.innerHTML = '<path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
  trigger.append(valueEl, arrow);

  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  if (select.id) menu.id = select.id + 'Menu';
  trigger.setAttribute('aria-controls', menu.id || '');

  function optionLabel(opt) { return (opt.textContent || '').trim(); }
  function selectedOption() {
    return select.options[select.selectedIndex] || select.options[0] || null;
  }
  function buildMenu() {
    menu.innerHTML = '';
    [...select.options].forEach((opt, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'custom-select-option';
      btn.setAttribute('role', 'option');
      btn.dataset.value = opt.value;
      btn.dataset.index = String(i);
      const check = document.createElement('span');
      check.className = 'custom-select-check';
      check.textContent = '✓';
      const text = document.createElement('span');
      text.textContent = optionLabel(opt);
      btn.append(check, text);
      const sel = opt.value === select.value;
      btn.classList.toggle('selected', sel);
      btn.setAttribute('aria-selected', String(sel));
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setValue(opt.value, true);
        closeMenu();
        trigger.focus();
      });
      menu.appendChild(btn);
    });
  }
  function syncUI() {
    const sel = selectedOption();
    valueEl.textContent = sel ? optionLabel(sel) : '';
    menu.querySelectorAll('.custom-select-option').forEach((btn) => {
      const on = btn.dataset.value === select.value;
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-selected', String(on));
    });
  }
  function openMenu() {
    selCtx.closeAllCustomSelects(wrap);
    buildMenu();
    syncUI();
    menu.hidden = false;
    wrap.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    const active = menu.querySelector('.custom-select-option.selected') || menu.querySelector('.custom-select-option');
    active?.classList.add('highlighted');
    active?.scrollIntoView({ block: 'nearest' });
  }
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    wrap.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    menu.querySelectorAll('.highlighted').forEach(el => el.classList.remove('highlighted'));
  }
  function setValue(val, fromUser) {
    if (select.value === val) { syncUI(); return; }
    select.value = val;
    syncUI();
    if (fromUser) select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Keep custom UI in sync when code sets select.value programmatically.
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  if (desc && desc.get && desc.set) {
    Object.defineProperty(select, 'value', {
      get() { return desc.get.call(this); },
      set(v) { desc.set.call(this, v); syncUI(); },
      configurable: true,
      enumerable: true
    });
  }

  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    menu.hidden ? openMenu() : closeMenu();
  });
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (menu.hidden) { openMenu(); return; }
      const opts = [...menu.querySelectorAll('.custom-select-option')];
      let idx = opts.findIndex(o => o.classList.contains('highlighted'));
      if (idx < 0) idx = opts.findIndex(o => o.classList.contains('selected'));
      idx = e.key === 'ArrowDown' ? Math.min(opts.length - 1, idx + 1) : Math.max(0, idx - 1);
      opts.forEach(o => o.classList.remove('highlighted'));
      opts[idx]?.classList.add('highlighted');
      opts[idx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (!menu.hidden) {
        e.preventDefault();
        const hl = menu.querySelector('.custom-select-option.highlighted') || menu.querySelector('.custom-select-option.selected');
        if (hl) { setValue(hl.dataset.value, true); closeMenu(); trigger.focus(); }
      }
    } else if (e.key === 'Escape') {
      if (!menu.hidden) { e.preventDefault(); closeMenu(); trigger.focus(); }
    } else if (e.key === 'Tab') {
      closeMenu();
    }
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); trigger.focus(); }
  });

  select.addEventListener('change', syncUI);
  wrap.append(trigger, menu);
  buildMenu();
  syncUI();
  const label = select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`) : null;
  if (label) {
    label.addEventListener('click', (e) => {
      e.preventDefault();
      trigger.focus();
      trigger.click();
    });
  }
}

export function initEnhanceSelect(c) {
  selCtx = c;
}

export { enhanceSelect };
