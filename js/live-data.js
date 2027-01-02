// Live data: polling the server for aircraft, parsing packets into the aircraft
// array, and merging duplicate device aliases. Extracted from app.js Dec 21
// 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

function applyCachedAircraftMeta(a) {
  // nameCache is keyed by payload id (e.g. fly7197_746823X); rebuild has
  // already canonicalized a.address/a.ddbId to the device hex, so fall back
  // to the original liveLabel or Flymaster marker labels stay synthetic.
  for (const k of [a.address, a.ddbId, a.liveLabel, a.liveLabel?.toLowerCase(), a.id]) {
    if (k && ctx.nameCache().has(k)) { a.streamName = ctx.nameCache().get(k); break; }
  }

  const details = ctx.ddbCache().get(a.ddbId);
  if (details) {
    if (details.callsign) a.callsign = details.callsign;
    if (details.registration) a.registration = details.registration;
    if (details.model) a.model = details.model;
    if (details.ddbAircraftType !== '') a.ddbAircraftType = details.ddbAircraftType;
  }
}
function mergeDuplicateAircraftMeta(newer, older) {
  for (const k of ['streamName', 'callsign', 'registration', 'model', 'ddbAircraftType']) {
    if (!newer[k] && older[k]) newer[k] = older[k];
  }
  if (!newer.weather && older.weather) newer.weather = older.weather;
  // An emergency squawk from an older relay must not vanish just because the
  // newer packet (often from a different relay) carries no status token.
  if (!ctx.parseEmergencyStatus(newer.aprsPacket) && ctx.parseEmergencyStatus(older.aprsPacket)) {
    newer.aprsPacket = older.aprsPacket;
  }
  return newer;
}
function rebuildAircraftArray() {
  ctx.bumpSearchTextEpoch();
  const now = ctx.serverNow();
  const maxAgeMs = (Number(ctx.$('markerWindow').value) || 900) * 1000;
  const wxTtlMs = Math.max(maxAgeMs, ctx.WX_CACHE_TTL_MS());
  ctx.aircraft = [];
  const telemetryOnly = [];
  const seenStations = new Map();
  const activeCacheIds = new Set();
  const activeDeviceKeys = new Set();

  for (const [id, cached] of ctx.aprsCache().entries()) {
    // Competition pilots and group members stay in live data even when their
    // last packet is older than the Active window, so their cards do not vanish.
    // Cap at the last-known TTL so stale cache entries cannot live forever.
    const ageMs = now - cached.timestamp;
    let compKeep = false;
    let groupKeep = false;
    if (ageMs > maxAgeMs) {
      // Alias-keyed packets may carry the device hex only inside the raw line.
      const parsed = ctx.parseAprsLineCached(cached.raw, cached.timestamp);
      const forms = [cached.hex_id, cached.hexId, id, parsed?.ddbId, parsed?.address, parsed?.liveLabel, parsed?.id];
      const compHex = ctx.aircraftHexId(cached.hex_id) || ctx.aircraftHexId(cached.hexId) || ctx.aircraftHexId(id)
        || ctx.aircraftHexId(parsed?.ddbId) || ctx.aircraftHexId(parsed?.address);
      compKeep = !!compHex && ctx.compPilotIsInList(compHex) && ageMs <= ctx.LAST_KNOWN_TTL_MS();
      if (!compKeep && ageMs <= ctx.LAST_KNOWN_TTL_MS()) {
        const seenForms = new Set();
        for (const f of forms) {
          const k = f ? ctx.canonicalAddress(f) : '';
          if (k) seenForms.add(k);
        }
        groupKeep = [...seenForms].some(k => !!ctx.isInAnyGroup?.(k));
      }
    }
    if (ageMs > maxAgeMs && !compKeep && !groupKeep) { ctx.aprsCache().delete(id); continue; }
    const a = ctx.parseAprsLineCached(cached.raw, cached.timestamp);
    if (!a) continue;
    if (a.__telemetryOnly) {
      telemetryOnly.push(a);
      continue;
    }
    // Retained group members are past the active window: keep them as
    // offline/last-known cards rather than live rows/markers.
    if (groupKeep) a.__lastKnown = true;
    a.aprsPacket = cached.raw;
    a.aprsReceivedAt = cached.received_at;
    a.receiptAtMs = Number(cached.receipt) > 0 ? Number(cached.receipt) : a.receivedAtMs;
    // One device can arrive under several relay callsigns. Use the 24-bit hex
    // as its address so tracks, selection, groups and share links stay stable.
    const hexId = ctx.aircraftHexId(cached.hex_id) || ctx.aircraftHexId(a.ddbId) || ctx.aircraftHexId(a.address);
    if (hexId) {
      a.hexId = hexId;
      a.ddbId = hexId;
      a.address = hexId;
      a.id = hexId;
    }
    activeCacheIds.add(a.address);

    // Packet-reported values before the cache fills below: derived climb
    // (further down) must only fill in when the packet itself carried no
    // climb, and only slope from altitudes the packet actually reported.
    const packetAlt = Number.isFinite(a.altitude) ? a.altitude : null;
    const packetClimb = Number.isFinite(a.climb) ? a.climb : null;
    if (a.altitude != null) ctx.lastAltCache().set(a.address, { lat: a.lat, lon: a.lon, alt: a.altitude });
    else {
      const lastAlt = ctx.lastAltCache().get(a.address);
      // Degree prefilter: 20 m is ~0.0002° lat — skip the haversine unless close.
      if (lastAlt && Math.abs(a.lat - lastAlt.lat) < 0.0003 && Math.abs(a.lon - lastAlt.lon) < 0.0005) {
        const d = ctx.distMeters(lastAlt.lat, lastAlt.lon, a.lat, a.lon);
        if (d <= 20) a.altitude = lastAlt.alt;
      }
    }

    if (a.climb != null) ctx.lastClimbCache().set(a.address, a.climb);
    else if (ctx.lastClimbCache().has(a.address)) a.climb = ctx.lastClimbCache().get(a.address);

    if (Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
      const aglSamples = ctx.lastAglPosCache().get(a.address) || [];
      const prevAglPos = aglSamples.length ? aglSamples[aglSamples.length - 1] : null;
      // Degree prefilter for the jitter check (30 m ≈ 0.0003° lat).
      const movedAglM = !prevAglPos ? null
        : (Math.abs(a.lat - prevAglPos.lat) > 0.0005 || Math.abs(a.lon - prevAglPos.lon) > 0.0008)
          ? Number.POSITIVE_INFINITY
          : ctx.distMeters(prevAglPos.lat, prevAglPos.lon, a.lat, a.lon);
      a.__aglStationaryLive = Number.isFinite(a.speed) &&
        a.speed <= ctx.AGL_STATIONARY_MAX_SPEED_KMH() &&
        movedAglM != null && movedAglM <= ctx.AGL_STATIONARY_JITTER_M();
      // Incremental: rebuilds run every poll over unchanged packets too —
      // only record a sample when this fix is new for this aircraft.
      if (!prevAglPos || prevAglPos.sourceTs !== a.receivedAtMs) {
        // Derived climb when the packet carries none (e.g. Flymaster
        // packets omit the fpm token — their stored vario field is not a
        // usable climb rate): slope from the previous fix closest to
        // ~45 s ago (span >= 20 s) against this packet's altitude. The
        // wide span smooths altitude quantization; a packet-reported
        // climb always wins. Overrides any stale cached climb.
        if (packetClimb == null && packetAlt != null && Number.isFinite(a.receivedAtMs)) {
          let best = null, bestSpanS = 0;
          for (const s of aglSamples) {
            if (!Number.isFinite(s.alt) || !Number.isFinite(s.sourceTs)) continue;
            const spanS = (a.receivedAtMs - s.sourceTs) / 1000;
            if (spanS < 20) continue;
            if (!best || Math.abs(spanS - 45) < Math.abs(bestSpanS - 45)) { best = s; bestSpanS = spanS; }
          }
          if (best) {
            const slope = (packetAlt - best.alt) / bestSpanS;
            if (Number.isFinite(slope) && Math.abs(slope) <= 50) {
              a.climb = Number(slope.toFixed(1));
              ctx.lastClimbCache().set(a.address, a.climb);
            }
          }
        }
        aglSamples.push({
          lat: a.lat, lon: a.lon,
          alt: Number.isFinite(a.altitude) ? a.altitude : null,
          agl: (a.agl != null && Number.isFinite(Number(a.agl))) ? Math.max(0, Number(a.agl)) : null,
          speed: Number.isFinite(a.speed) ? a.speed : null,
          climb: Number.isFinite(a.climb) ? a.climb : null,
          atMs: now,
          sourceTs: a.receivedAtMs
        });
        while (aglSamples.length > 2 && now - aglSamples[0].atMs > ctx.AGL_STATIONARY_WINDOW_S() * 1000) aglSamples.shift();
        if (aglSamples.length > 24) aglSamples.shift();
        ctx.lastAglPosCache().set(a.address, aglSamples);
        // Freeze history (raw fix, event time): the 15-min AGL window above
        // is too short to prove a sparse PAW parked for hours.
        const freezeSamples = ctx.displayFreezeSamples().get(a.address) || [];
        freezeSamples.push({
          lat: a.lat, lon: a.lon,
          speed: Number.isFinite(a.speed) ? a.speed : null,
          atMs: Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : now,
          sourceTs: a.receivedAtMs
        });
        while (freezeSamples.length > ctx.DISPLAY_FREEZE_MAX_SAMPLES()) freezeSamples.shift();
        ctx.displayFreezeSamples().set(a.address, freezeSamples);
        if (ctx.displayFreezeSamples().size > 1024) {
          for (const [addr, arr] of ctx.displayFreezeSamples()) {
            const lastAt = arr.length ? arr[arr.length - 1].atMs : NaN;
            if (!(now - lastAt <= ctx.DISPLAY_FREEZE_WINDOW_MS())) {
              ctx.displayFreezeSamples().delete(addr);
              ctx.displayFreezeAnchor().delete(addr);
            }
          }
        }
      }
    }

    applyCachedAircraftMeta(a);
    activeDeviceKeys.add(ctx.deviceGroupKey(a));

    if (ctx.getResolvedType(a) === 15) {
      const dispName = ctx.displayName(a), coordKey = a.lat.toFixed(4) + '_' + a.lon.toFixed(4);
      if (seenStations.has(dispName) || seenStations.has(coordKey)) {
        const existing = seenStations.get(dispName) || seenStations.get(coordKey);
        if (/^[0-9a-f]{6}$/.test(a.ddbId) && !/^[0-9a-f]{6}$/.test(existing.ddbId)) {
          a.weather = ctx.mergeWeather(existing.weather, a.weather);
          const idx = ctx.aircraft.indexOf(existing);
          if (idx > -1) ctx.aircraft[idx] = a;
          seenStations.set(dispName, a); seenStations.set(coordKey, a);
        } else {
          existing.weather = ctx.mergeWeather(existing.weather, a.weather);
        }
        continue;
      }
      seenStations.set(dispName, a); seenStations.set(coordKey, a);
    }
    ctx.aircraft.push(a);
  }

  for (const [id, cached] of ctx.lastKnownCache().entries()) {
    if (now - cached.timestamp > ctx.LAST_KNOWN_TTL_MS()) { ctx.lastKnownCache().delete(id); continue; }
    const a = ctx.parseAprsLineCached(cached.raw, cached.timestamp);
    if (!a) continue;
    // Last-known entries are keyed by canonical hex, but older links may still
    // use a relay alias. Normalise before deciding whether live data supersedes it.
    const hexId = ctx.aircraftHexId(cached.hex_id) || ctx.aircraftHexId(id) || ctx.aircraftHexId(a.ddbId);
    if (hexId) {
      a.hexId = hexId;
      a.ddbId = hexId;
      a.id = hexId;
      a.address = hexId;
    } else {
      a.id = id;
      a.address = id;
    }
    // Once live data for this device arrives, the live packet supersedes it.
    if (ctx.aprsCache().has(a.address) || activeCacheIds.has(a.address) || activeDeviceKeys.has(ctx.deviceGroupKey(a))) continue;
    activeCacheIds.add(a.address);
    activeDeviceKeys.add(ctx.deviceGroupKey(a));
    a.aprsPacket = cached.raw;
    a.aprsReceivedAt = cached.received_at;
    a.receiptAtMs = Number(cached.receipt) > 0 ? Number(cached.receipt) : a.receivedAtMs;
    a.__lastKnown = true;
    applyCachedAircraftMeta(a);
    ctx.aircraft.push(a);
  }

  for (const cache of [ctx.lastAltCache(), ctx.lastClimbCache(), ctx.lastAglPosCache(), ctx.aglStationaryCache()]) {
    for (const id of cache.keys()) {
      if (!activeCacheIds.has(id)) cache.delete(id);
    }
  }

  for (const [id, cached] of ctx.telemetryCache().entries()) {
    if (now - cached.timestamp > wxTtlMs) { ctx.telemetryCache().delete(id); continue; }
    const tel = ctx.parseAprsLineCached(cached.raw, cached.timestamp);
    if (tel && tel.__telemetryOnly) telemetryOnly.push(tel);
  }

  const stationKeyToAircraft = new Map();
  for (const a of ctx.aircraft) {
    for (const k of ctx.getStationKeys(a)) {
      if (!stationKeyToAircraft.has(k)) stationKeyToAircraft.set(k, a);
    }
  }

  for (const tel of telemetryOnly) {
    if (tel.weather) {
      ctx.updateWeatherCache([tel.id, tel.address, tel.liveLabel], tel.weather, tel.receivedAtMs);
    }
    const target = stationKeyToAircraft.get(tel.address);
    if (target) {
      target.weather = ctx.mergeWeather(target.weather, tel.weather);
      ctx.updateWeatherCache(ctx.getStationKeys(target), target.weather, tel.receivedAtMs);
    }
  }

  const stations = ctx.aircraft.filter(a => ctx.getResolvedType(a) === 15);
  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      const s1 = stations[i], s2 = stations[j];
      // Degree prefilter: pairs beyond ~0.2 km cannot pass the haversine test.
      if ((s1.weather || s2.weather)
        && Math.abs(s1.lat - s2.lat) < 0.002 && Math.abs(s1.lon - s2.lon) < 0.004
        && ctx.haversineKm(s1.lat, s1.lon, s2.lat, s2.lon) < 0.2) {
        const combined = ctx.mergeWeather(s1.weather, s2.weather);
        s1.weather = combined ? { ...combined } : null;
        s2.weather = combined ? { ...combined } : null;
        if (combined) {
          ctx.updateWeatherCache(ctx.getStationKeys(s1), combined, Math.max(s1.receivedAtMs, s2.receivedAtMs));
          ctx.updateWeatherCache(ctx.getStationKeys(s2), combined, Math.max(s1.receivedAtMs, s2.receivedAtMs));
        }
      }
    }
  }

  for (const a of ctx.aircraft) {
    const keys = ctx.getStationKeys(a);
    if (a.weather) {
      ctx.updateWeatherCache(keys, a.weather, a.receivedAtMs);
    }
    const cachedWx = ctx.readCachedWeather(keys, now, wxTtlMs);
    if (cachedWx) {
      a.weather = ctx.mergeWeather(cachedWx, a.weather);
    } else {
      a.weather = ctx.sanitizeWeather(a.weather);
    }
  }

  // Merge Bircom Meshtastic nodes as a separate source. Bircom returns every
  // node worldwide (the proxy has no bbox), so cull distant / below-horizon
  // nodes here before they enter the aircraft list — OGN packets already arrive
  // bounds-filtered from the server, and the list filter applies the same
  // isInCurrentViewport (projection + earth-curve horizon) test to them.
  try {
    const bircomBounds = ctx.currentBounds();
    // Group/selected/followed/pinned nodes stay in the data layer even
    // off-viewport (the list filter hides them itself); culling them here
    // would make those nodes vanish when panning away.
    const bircomExempt = (addr) => {
      try {
        return ctx.rosterKeepsAlive(addr) || ctx.selectedTracks().has(addr) || ctx.pinnedAircraft().has(addr) || ctx.followedAddress() === addr;
      } catch (_) { return false; }
    };
    for (const a of (ctx.bircomNodes() || [])) {
      if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
      if (now - (a.receivedAtMs || 0) > maxAgeMs) continue;
      if (bircomBounds && !bircomExempt(a.address) && !ctx.isInCurrentViewport(a.lat, a.lon, bircomBounds, a.altitude)) continue;
      activeCacheIds.add(a.address);
      activeDeviceKeys.add(ctx.deviceGroupKey(a));
      ctx.aircraft.push(a);
    }
  } catch (e) {
    console.warn('Bircom cull failed, including all nodes:', e?.message || e);
    for (const a of (ctx.bircomNodes() || [])) {
      if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
      if (now - (a.receivedAtMs || 0) > maxAgeMs) continue;
      if (activeCacheIds.has(a.address)) continue; // may already be pushed before the throw
      activeCacheIds.add(a.address);
      activeDeviceKeys.add(ctx.deviceGroupKey(a));
      ctx.aircraft.push(a);
    }
  }

  // aprsCache is keyed by relay callsign, and competition members keep their
  // stale alias packets past the active window. Collapse entries belonging to
  // the same device so one aircraft never yields two cards/markers. Stations
  // keep the separate name/coordinate dedup in the loop above.
  const byDevice = new Map();
  const dedupedAircraft = [];
  for (const a of ctx.aircraft) {
    const key = ctx.deviceGroupKey(a);
    const idx = byDevice.get(key);
    if (idx === undefined || ctx.getResolvedType(a) === 15 || ctx.getResolvedType(dedupedAircraft[idx]) === 15) {
      byDevice.set(key, dedupedAircraft.length);
      dedupedAircraft.push(a);
      continue;
    }
    const prev = dedupedAircraft[idx];
    const aIsFresh = (Number(a.receivedAtMs) || 0) >= (Number(prev.receivedAtMs) || 0);
    dedupedAircraft[idx] = mergeDuplicateAircraftMeta(aIsFresh ? a : prev, aIsFresh ? prev : a);
  }
  ctx.aircraft = dedupedAircraft;

  // Stationary display freeze: pin displayLat/displayLon to the freeze
  // anchor for parked devices (consumers fall back to raw lat/lon).
  for (const a of ctx.aircraft) {
    const frozen = ctx.stationaryDisplayPosFor(a);
    if (frozen) { a.displayLat = frozen.lat; a.displayLon = frozen.lon; }
  }

  ctx.record24hAlerts(ctx.aircraft, now);
  ctx.checkPinnedNotifications();
}
// Group members outside the current viewport (or absent from the previous
// live array) are requested explicitly so a live member is not shown Offline
// just because the map is watching another region. Server caps this at 200.
function groupIdsForLive(bounds) {
  let members = [];
  try { members = ctx.groupMemberAddresses?.() || []; } catch (_) { return []; }
  if (!members.length) return [];
  const inBounds = (lat, lon) => {
    if (!bounds) return false;
    const south = bounds.getSouth(), north = bounds.getNorth();
    if (lat < south || lat > north) return false;
    const west = bounds.getWest(), east = bounds.getEast();
    return west <= east ? (lon >= west && lon <= east) : (lon >= west || lon <= east);
  };
  const present = new Map();
  for (const a of (ctx.aircraft || [])) {
    if (!a || a.__lastKnown) continue;
    for (const f of [a.address, a.liveLabel, a.ddbId, a.id]) {
      const k = f ? ctx.canonicalAddress(f) : '';
      if (k && !present.has(k)) present.set(k, a);
    }
  }
  const out = [];
  const seen = new Set();
  for (const raw of members) {
    const key = ctx.canonicalAddress(raw);
    if (!key || seen.has(key)) continue;
    // Mirrors the info=1 / live extra-id validator; skips Bircom/oversized ids.
    if (!/^[a-z0-9_-]{1,20}$/.test(key)) continue;
    seen.add(key);
    const a = present.get(key);
    if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon) && inBounds(a.lat, a.lon)) continue;
    out.push(key);
    if (out.length >= 200) break;
  }
  out.sort();
  return out;
}

async function fetchLive(force = false) {
  // Keep polling live data during replay: the Competition sidebar must show
  // realtime standings while replay scoring only drives the Top-10 panel.
  if (ctx.fetching || (document.hidden && !force)) return;
  const nowAttemptMs = Date.now();
  if (!force && nowAttemptMs < ctx.nextLivePollAtMs) return;
  ctx.nextLivePollAtMs = nowAttemptMs + ctx.livePollIntervalMs(ctx.currentViewArea());
  ctx.lastFetchAttemptAtMs = nowAttemptMs;
  ctx.fetching = true;
  try {
    const b = ctx.liveFetchBounds();
    if (!b) throw new Error('No view bounds available');
    const shouldFetchMeta = ctx.needMeta || ctx.boundsMovedSignificantly(b);
    const params = new URLSearchParams({
      south: (Math.floor(b.getSouth() * 10) / 10).toFixed(1),
      north: (Math.ceil(b.getNorth() * 10) / 10).toFixed(1),
      west: (Math.floor(b.getWest() * 10) / 10).toFixed(1),
      east: (Math.ceil(b.getEast() * 10) / 10).toFixed(1),
      window: ctx.$('markerWindow').value,
      meta: shouldFetchMeta ? '1' : '0'
    });
    const extraGroupIds = groupIdsForLive(b);
    if (extraGroupIds.length) params.set('ids', extraGroupIds.join(','));
    // Use the server's name version as the cache key instead of a timestamp.
    // The proxy cache key already changes with names_updated, so browsers can
    // reuse the short public cache without holding stale names across updates.
    if (shouldFetchMeta && ctx.lastNameUpdated > 0) params.set('nv', String(ctx.lastNameUpdated));

    let payload = null;
    try {
      payload = await ctx.readLivePayload(params, true);
    } catch (e) {
      // Host without ?live_bin=1 (or a corrupt payload): same request in JSON.
      payload = await ctx.readLivePayload(params, false);
    }

    let serverNamesChanged = false;
    const namesUpdated = Number(payload.names_updated) || 0;
    if (namesUpdated && namesUpdated !== ctx.lastNameUpdated) {
      ctx.lastNameUpdated = namesUpdated;
      serverNamesChanged = true;
    }

    if (ctx.wasDisconnected) {
      ctx.wasDisconnected = false;
      ctx.applySavedMenuPrefs();
      ctx.syncUnitButtons();
      ctx.needMeta = true;
      // Shared standings may have advanced server-side while we were offline.
      ctx.refreshCompetitionOnReconnect();
    }

    if (payload.server_time) ctx.serverClockOffsetMs = (Number(payload.server_time) * 1000) - Date.now();
    ctx.syncClientsConnected(payload.clients_connected);
    const nowTick = ctx.serverNow();

    let nameChanged = false;
    let ddbChanged = false;
    const serverNames = payload.names && typeof payload.names === 'object' ? payload.names : null;
    if (payload.ddb && typeof payload.ddb === 'object') {
      for (const [id, info] of Object.entries(payload.ddb)) {
        if (ctx.setDdbCacheEntry(id, info)) ddbChanged = true;
      }
    }
    if (payload.station_stats && typeof payload.station_stats === 'object') {
      ctx.stationStatsCache().clear();
      for (const [id, st] of Object.entries(payload.station_stats)) ctx.stationStatsCache().set(id.toLowerCase(), st);
    }
    if (Array.isArray(payload.alerts_24h)) {
      ctx.alerts24hHistory().clear();
      for (const al of payload.alerts_24h) {
        if (al && al.address && al.status && al.ts && !/^need a ride/i.test(String(al.status))) {
          const addrKey = String(al.address).toLowerCase();
          const latVal = Number.isFinite(Number(al.lat)) ? Number(al.lat) : null;
          const lonVal = Number.isFinite(Number(al.lon)) ? Number(al.lon) : null;
          ctx.alerts24hHistory().set(addrKey, {
            address: addrKey,
            name: String(al.name || al.address).toUpperCase(),
            status: ctx.cleanAlertStatus(al.status),
            lastStatus: ctx.cleanAlertStatus(al.last_status || al.status),
            lat: latVal,
            lon: lonVal,
            alt: Number.isFinite(Number(al.alt)) ? Number(al.alt) : null,
            raw: String(al.raw || ''),
            tsMs: Number(al.ts) * 1000,
            firstTsMs: Number.isFinite(Number(al.first_ts)) && Number(al.first_ts) > 0
              ? Number(al.first_ts) * 1000 : Number(al.ts) * 1000,
            latestTsMs: Number.isFinite(Number(al.latest_ts)) ? Number(al.latest_ts) * 1000 : Number(al.ts) * 1000,
            normalAfter: Boolean(al.normal_after),
            alertStillOn: Boolean(al.alert_still_on)
          });
        }
      }
      ctx.save24hAlerts(nowTick);
    }

    const incoming = payload.packets && typeof payload.packets === 'object' ? payload.packets : {};
    const incomingIds = new Set(Object.keys(incoming));
    const rawNamedIds = new Set();
    let sawUnknown = false;
    const followedKey = ctx.followedAddress() ? ctx.canonicalAddress(ctx.followedAddress()) : null;
    let pruneIdx = 0;
    for (const existingId of ctx.aprsCache().keys()) {
      // Yield periodically so a Europe-scale payload (thousands of entries)
      // does not block input/camera handling in one long task.
      if ((++pruneIdx & 511) === 0) await new Promise(r => setTimeout(r, 0));
      if (incomingIds.has(existingId)) continue;
      const cached = ctx.aprsCache().get(existingId);
      const parsed = ctx.parseAprsLineCached(cached?.raw, cached?.timestamp);
      const hex = ctx.aircraftHexId(cached?.hex_id) || ctx.aircraftHexId(existingId)
        || ctx.aircraftHexId(parsed?.ddbId) || ctx.aircraftHexId(parsed?.address);
      // Keep tracked aircraft in the cache even when the live bbox no longer
      // covers them, so a selected/followed glider does not disappear (and fall
      // back to a generic marker) when the user zooms in.
      const keep = !!hex && (ctx.selectedTracks().has(hex) ||
        ctx.rosterKeepsAlive(hex) || ctx.pinnedAircraft().has(hex) || followedKey === hex);
      if (!keep) ctx.aprsCache().delete(existingId);
    }
    // Index cached packets by device hex: a relay alias switch (FNT -> FLR)
    // otherwise leaves a second packet for the same aircraft alive forever for
    // competition members, producing a stale duplicate card.
    const cacheKeysByHex = new Map();
    for (const [cacheId, cached] of ctx.aprsCache()) {
      const directHex = ctx.aircraftHexId(cached?.hex_id) || ctx.aircraftHexId(cacheId);
      const parsed = directHex ? null : ctx.parseAprsLineCached(cached?.raw, cached?.timestamp);
      const hex = directHex || ctx.aircraftHexId(parsed?.ddbId) || ctx.aircraftHexId(parsed?.address);
      if (!hex) continue;
      if (!cacheKeysByHex.has(hex)) cacheKeysByHex.set(hex, []);
      cacheKeysByHex.get(hex).push(cacheId);
    }
    let incomingIdx = 0;
    for (const [id, pkt] of Object.entries(incoming)) {
      if ((++incomingIdx & 511) === 0) await new Promise(r => setTimeout(r, 0));
      if (!ctx.knownIds().has(id)) sawUnknown = true;
      ctx.knownIds().set(id, nowAttemptMs);
      const tsMs = (Number(pkt.timestamp) || Math.floor(Date.now() / 1000)) * 1000;
      const prev = ctx.aprsCache().get(id);
      const raw = pkt.raw || '';
      const deviceId = String(pkt.hex_id || pkt.device_id || '');
      const incomingHex = ctx.aircraftHexId(deviceId) || ctx.aircraftHexId(id);
      if (incomingHex) {
        for (const otherId of cacheKeysByHex.get(incomingHex) || []) {
          if (otherId === id) continue;
          const other = ctx.aprsCache().get(otherId);
          if (other && tsMs > (Number(other.timestamp) || 0)) ctx.aprsCache().delete(otherId);
        }
      }
      const streamName = ctx.extractStreamName(raw);
      if (streamName) rawNamedIds.add(id);
      if (streamName && ctx.nameCache().get(id) !== streamName) {
        ctx.nameCache().set(id, streamName);
        nameChanged = true;
      }
      // Alias switches must not lose an over-the-air name: keep it under the
      // stable device hex as well as the raw callsign.
      if (streamName && deviceId && ctx.nameCache().get(deviceId) !== streamName) {
        ctx.nameCache().set(deviceId, streamName);
        nameChanged = true;
      }
      // Receipt time (display ages only): when the server first stored this
      // fix. Falls back to the event timestamp on older payloads/OGN.
      const receiptMs = Number(pkt.received) > 0 ? Number(pkt.received) * 1000 : tsMs;
      if (!prev || prev.timestamp !== tsMs || prev.raw !== raw || prev.receipt !== receiptMs) {
        ctx.aprsCache().set(id, {
          raw,
          hex_id: deviceId,
          received_at: ctx.HMS_FORMAT().format(receiptMs),
          timestamp: tsMs,
          receipt: receiptMs
        });
      }
    }

    const incomingTel = payload.telemetry && typeof payload.telemetry === 'object' ? payload.telemetry : {};
    const incomingTelIds = new Set(Object.keys(incomingTel));
    for (const existingTelId of ctx.telemetryCache().keys()) {
      if (!incomingTelIds.has(existingTelId)) ctx.telemetryCache().delete(existingTelId);
    }
    for (const [id, pkt] of Object.entries(incomingTel)) {
      const tsMs = (Number(pkt.timestamp) || Math.floor(Date.now() / 1000)) * 1000;
      const raw = pkt.raw || '';
      const streamName = ctx.extractStreamName(raw);
      if (streamName) rawNamedIds.add(id);
      if (streamName && ctx.nameCache().get(id) !== streamName) {
        ctx.nameCache().set(id, streamName);
        nameChanged = true;
      }
      const prev = ctx.telemetryCache().get(id);
      if (!prev || prev.timestamp !== tsMs || prev.raw !== raw) {
        ctx.telemetryCache().set(id, { raw, timestamp: tsMs });
      }
    }

    for (const [id, seenMs] of ctx.knownIds()) {
      if (nowAttemptMs - seenMs > ctx.LAST_KNOWN_TTL_MS()) ctx.knownIds().delete(id);
    }

    // Server names are applied only when this payload did not carry a fresher
    // over-the-air Name for the same ID (which may be newer than the proxy cache).
    if (serverNames) {
      for (const [id, name] of Object.entries(serverNames)) {
        if (rawNamedIds.has(id)) continue;
        const clean = ctx.cleanName(name);
        if (clean && String(ctx.nameCache().get(id) || '').toLowerCase() !== clean.toLowerCase()) {
          ctx.nameCache().set(id, clean);
          nameChanged = true;
        }
      }
    }

    const incomingWx = payload.station_weather && typeof payload.station_weather === 'object' ? payload.station_weather : {};
    for (const [id, entry] of Object.entries(incomingWx)) {
      if (entry && entry.wx && typeof entry.wx === 'object') {
        const tsMs = (Number(entry.timestamp) || Math.floor(Date.now() / 1000)) * 1000;
        // The server snapshot includes null fields too; treat every key it
        // carries as authoritative so local stale values are cleared.
        ctx.updateWeatherCache([id], entry.wx, tsMs, Object.keys(entry.wx));
      }
    }

    if (nameChanged) ctx.saveNameCache();
    if (ddbChanged) ctx.saveDdbCache();

    // Ask for full metadata only when the server's name version changed (or a
    // new device appeared). An over-the-air Name already updates nameCache here.
    ctx.needMeta = sawUnknown || serverNamesChanged;
    if (shouldFetchMeta) {
      const c = b.getCenter();
      ctx.lastMetaBounds = { lat: c.lat, lng: c.lng, spanLat: b.getNorth() - b.getSouth() };
    }

    const updatedMs = (Number(payload.updated) || 0) * 1000;
    ctx.feedDataUpdatedMs = updatedMs || 0;
    ctx.collectorPaused = !updatedMs || (nowTick - updatedMs) > 120000;
    // Require two consecutive successful polls with stale collector data
    // before raising the red "Collector looks paused" banner; a single stale
    // poll (e.g. a delayed hourly collector restart) only shows the yellow
    // "Feed running slow" state.
    ctx.feedPausedConfirmPolls = (!updatedMs || (nowTick - updatedMs) > 120000)
      ? ctx.feedPausedConfirmPolls + 1 : 0;
    ctx.feedSlowConfirmPolls = updatedMs && (nowTick - updatedMs) > 60000
      ? ctx.feedSlowConfirmPolls + 1 : 0;

    // The payload is already cached here. A rendering failure must not be
    // reported as a live-data disconnect.
    ctx.lastFetchOkAtMs = Date.now();
    ctx.liveFailures = 0;
    ctx.feedResumePending = false;

    try {
      rebuildAircraftArray();
      if (ctx.replayActive()) {
        // Replay owns the map/markers/clock; only the live competition
        // standings (sidebar/Pilots) update from the fresh live packets.
        ctx.evaluateCompetitionStarts(ctx.aircraft, nowTick);
      } else if (!force && ctx.cameraMovingNow()) ctx.scheduleDeferredLiveRender();
      else ctx.render();
    } catch (err) {
      console.error('ogn-tracker render error', err);
      ctx.setStatus('warning', 'Live data received · display refresh issue');
      return;
    }

    // Keep a shared-link lookup message visible briefly even if live data lands.
    if (Date.now() < ctx.hashLookupMessageUntilMs()) return;

    const updatedSecAgo = updatedMs ? Math.max(0, Math.floor((nowTick - updatedMs) / 1000)) : null;
    if (ctx.collectorPaused && ctx.feedPausedConfirmPolls >= 2) {
      ctx.setStatus('error', updatedSecAgo != null ? `Collector paused (${ctx.fmtAge(updatedSecAgo).replace(' ago', '')} old)` : 'Collector paused (>2m old)');
    } else if (!ctx.collectorPaused) {
      const identified = ctx.aircraft.filter(a => a.callsign || a.registration || a.streamName || !/([0-9A-F]{6})$/i.test(a.liveLabel)).length;
      ctx.setStatus('live', `${ctx.aircraft.length} tracking · ${identified} identified`);
    }
  } catch (err) {
    console.warn('ogn-tracker live fetch failed', err);
    ctx.feedResumePending = false;
    ctx.lastLiveFetchError = { msg: String(err?.message || err), at: Date.now() };
    ctx.wasDisconnected = true;
    ctx.liveFailures++;
    const viewArea = ctx.currentViewArea();
    const staleAgeMs = ctx.lastFetchOkAtMs ? Date.now() - ctx.lastFetchOkAtMs : Infinity;
    const reconnectAfterMs = Math.max(60000, ctx.livePollIntervalMs(viewArea) * 4);
    const stale = Number.isFinite(staleAgeMs)
      ? ` · last update ${ctx.fmtAge(Math.max(0, Math.floor(staleAgeMs / 1000)))}` : '';
    const wideHint = viewArea >= ctx.WIDE_VIEW_AREA()
      ? ' · wide view: zoom in for faster updates' : '';

    let kind = 'error';
    let label;
    if (!Number.isFinite(staleAgeMs)) {
      label = 'Waiting for live data';
    } else if (staleAgeMs <= reconnectAfterMs) {
      kind = 'warning';
      label = 'Live data delayed';
    } else {
      label = 'Reconnecting to live data';
    }
    // Before the first successful fetch, a single failed attempt keeps the
    // initial Connecting… text instead of flashing Waiting/Unavailable.
    if (ctx.lastFetchOkAtMs || ctx.liveFailures >= 2) ctx.setStatus(kind, `${label}${stale}${wideHint}`);
  } finally {
    ctx.fetching = false;
    ctx.updateStatusUpdated();
  }
}

export function initLiveData(c) {
  ctx = c;
}

export { applyCachedAircraftMeta, mergeDuplicateAircraftMeta, rebuildAircraftArray, fetchLive };

// renderFeedStatusBanner: the feed/collector status line above the map. Extracted
// from app.js Dec 21 2026. Live state stays in app.js and is reached through feedCtx
// accessors.

let feedCtx = null;

function renderFeedStatusBanner() {
  const banner = feedCtx.$('feedStatusBanner');
  if (!banner) return;
  if (feedCtx.replayActive()) { banner.hidden = true; return; }
  // A tab that was backgrounded (or a device waking up) still holds the last
  // payload timestamp until its first poll completes; that is not a collector
  // pause, so keep the banner hidden until fetchLive resolves.
  if (feedCtx.feedResumePending()) { banner.hidden = true; return; }
  // Nothing has ever connected and we are still inside the grace window:
  // "Connecting…" is the expected state, not a problem to explain.
  if (!feedCtx.lastFetchOkAtMs() && !feedCtx.feedDataUpdatedMs() && Date.now() < feedCtx.feedBannerGraceUntilMs()) { banner.hidden = true; return; }

  const now = Date.now();
  const fetchAgeSec = feedCtx.lastFetchOkAtMs()
    ? Math.max(0, Math.floor((now - feedCtx.lastFetchOkAtMs()) / 1000)) : null;
  const dataAgeSec = feedCtx.feedDataUpdatedMs()
    ? Math.max(0, Math.floor((feedCtx.serverNow() - feedCtx.feedDataUpdatedMs()) / 1000)) : null;

  let kind = 'warning', title = '', detail = '', age = '';
  if (!feedCtx.lastFetchOkAtMs() && feedCtx.liveFailures() >= 2) {
    kind = 'error';
    title = 'Feed unavailable';
    detail = 'ogn-proxy.php has not returned data yet. Check the proxy service, then retry.';
  } else if (feedCtx.liveFailures() > 0 && fetchAgeSec !== null && fetchAgeSec > 30) {
    title = 'Live updates delayed';
    detail = 'The browser cannot reach the proxy reliably; showing the last data received.';
    age = `last fetch ${feedCtx.fmtAge(fetchAgeSec)}`;
  } else if (dataAgeSec === null) {
    title = feedCtx.lastFetchOkAtMs() ? 'Feed status unknown' : 'Waiting for first data…';
    detail = 'Waiting for the first successful proxy response.';
  } else if (dataAgeSec > 120 && feedCtx.feedPausedConfirmPolls() >= 2) {
    kind = 'error';
    title = 'Collector looks paused';
    detail = 'No new positions have been stored for over two minutes. Existing aircraft may be stale.';
    age = `newest packet ${feedCtx.fmtAge(dataAgeSec)}`;
  } else if (dataAgeSec > 60 && feedCtx.feedSlowConfirmPolls() >= 2) {
    title = 'Feed running slow';
    detail = 'The newest stored position is older than usual; delayed packets will appear automatically.';
    age = `newest packet ${feedCtx.fmtAge(dataAgeSec)}`;
  } else {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  banner.className = `feed-status-banner ${kind}`;
  const icon = feedCtx.$('feedStatusIcon'), titleEl = feedCtx.$('feedStatusTitle');
  const detailEl = feedCtx.$('feedStatusDetail'), ageEl = feedCtx.$('feedStatusAge');
  if (icon) icon.textContent = kind === 'error' ? '⚠' : '⏱';
  if (titleEl) titleEl.textContent = title;
  if (detailEl) detailEl.textContent = detail;
  if (ageEl) ageEl.textContent = age;
}

export function initFeedBanner(c) {
  feedCtx = c;
}

export { renderFeedStatusBanner };
