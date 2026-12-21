// Follow camera: the follow/chase camera hub, framing zoom, chase pitch and
// terrain handling, and the smooth live-follow loop. Extracted from app.js Dec
// 21 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

function followFramingRadiusM(addr) {
  const a = ctx.replayActive()
    ? (ctx.replayPoints().find(x => x.id === (addr || ctx.replayFollowAddress())) || null)
    : (ctx.findAircraftByAddress(addr || ctx.followedAddress()) || null);
  const speedKmh = Number(a?.speed ?? a?.gs);
  const speedMps = Number.isFinite(speedKmh) ? Math.max(0, speedKmh / 3.6) : NaN;
  const type = typeof ctx.getResolvedType === 'function' ? ctx.getResolvedType(a || {}) : Number(a?.type);
  let minR = 1500, maxR = 10000, fallback = 4000;
  if (type === 7 || type === 20 || type === 6) { minR = 1200; maxR = 4500; fallback = 2200; } // paraglider/hang glider/bircom
  else if (type === 1) { minR = 2500; maxR = 8000; fallback = 4500; } // glider
  else if (type === 9) { minR = 5000; maxR = 18000; fallback = 9000; } // jet
  else if (type === 2 || type === 3 || type === 5 || type === 8) { minR = 3000; maxR = 12000; fallback = 6000; } // powered/helicopter
  if (Number.isFinite(speedMps) && speedMps > 0.5) return Math.max(minR, Math.min(maxR, speedMps * 45));
  return fallback;
}
function followFramingZoom2D(lat, addr) {
  if (Number.isFinite(ctx.followPreferredZoom2D())) {
    return Math.max(ctx.FOLLOW_FRAME_MIN_ZOOM_2D(), Math.min(ctx.FOLLOW_FRAME_MAX_ZOOM_2D(), ctx.followPreferredZoom2D()));
  }
  const container = ctx.map()?.getContainer?.();
  const w = container?.clientWidth || 0, h = container?.clientHeight || 0;
  const minDim = Math.max(200, Math.min(w || 800, h || 600));
  const radiusM = followFramingRadiusM(addr);
  const targetPx = minDim * ctx.FOLLOW_FRAME_RATIO() * 0.5; // radius in px
  const cosLat = Math.max(0.2, Math.cos((Number(lat) || 0) * Math.PI / 180));
  const metersPerPixelNeeded = radiusM / Math.max(80, targetPx);
  const z = Math.log2((156543.03392 * cosLat) / metersPerPixelNeeded);
  return Math.max(ctx.FOLLOW_FRAME_MIN_ZOOM_2D(), Math.min(ctx.FOLLOW_FRAME_MAX_ZOOM_2D(), Math.round(z)));
}
function followFramingZoom3D(lat, addr) {
  if (Number.isFinite(ctx.followPreferredZoom3D())) {
    return Math.max(ctx.FOLLOW_FRAME_MIN_ZOOM_2D(), Math.min(18, ctx.followPreferredZoom3D()));
  }
  return Math.max(ctx.FOLLOW_FRAME_MIN_ZOOM_2D() + 1, Math.min(18, followFramingZoom2D(lat, addr) + 1));
}
function activeFollowAddress() {
  return ctx.replayActive() ? ctx.replayFollowAddress() : ctx.followedAddress();
}
function followChasePitchTarget() {
  return ctx.followChaseOverTerrain ? ctx.REPLAY_CHASE_OVER_TERRAIN_PITCH() : (ctx.followChaseBasePitch() || ctx.REPLAY_CHASE_PITCH());
}
function syncChaseTerrainPitch() {
  ctx.chaseTerrainPitchValue = null;
  ctx.chaseTerrainPitchMode = null;
  ctx.chaseTerrainClearSince = 0;
  if (ctx.replayActive()) ctx.replayChaseOverTerrain = false; else ctx.followChaseOverTerrain = false;
  return ctx.replayActive()
    ? (ctx.replayChaseBasePitch() || ctx.REPLAY_CHASE_PITCH())
    : (ctx.followChaseBasePitch() || ctx.REPLAY_CHASE_PITCH());
}
function smoothCameraAltitude(key, raw, tauSec = 0.9) {
  if (!Number.isFinite(raw)) {
    return Number.isFinite(ctx.camAltSmooth().value) ? ctx.camAltSmooth().value : raw;
  }
  // Replay altitude is already interpolated from fixes; use it verbatim.
  if (!(tauSec > 0)) {
    ctx.camAltSmooth().key = key;
    ctx.camAltSmooth().value = raw;
    ctx.camAltSmooth().atMs = performance.now();
    return raw;
  }
  const now = performance.now();
  if (ctx.camAltSmooth().key !== key || !Number.isFinite(ctx.camAltSmooth().value)) {
    ctx.camAltSmooth().key = key;
    ctx.camAltSmooth().value = raw;
    ctx.camAltSmooth().atMs = now;
    return raw;
  }
  const dt = Math.min(1.5, Math.max(0.016, (now - ctx.camAltSmooth().atMs) / 1000));
  ctx.camAltSmooth().atMs = now;
  const tau = Math.max(0.05, tauSec);
  ctx.camAltSmooth().value += (raw - ctx.camAltSmooth().value) * (1 - Math.exp(-dt / tau));
  return ctx.camAltSmooth().value;
}
function pointOutsideFollowBand(lat, lon, alt = null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (ctx.map3dReady() && ctx.map3dActive()) {
    const { width, height } = ctx.s3dViewportSize();
    if (width && height) {
      // Projected coordinates keep working after the marker element is hidden
      // off-screen, so Recenter and auto-recenter still see the edge crossing.
      // Fall back to ground projection when altitude-aware matrix is unavailable.
      const pt = ctx.s3dProject3DPoint(lon, lat, alt)
        || ctx.s3dProjectGroundPoint(lon, lat)
        || ctx.map3d().project?.([lon, lat])
        || null;
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return true;
      return pt.x < width * ctx.FOLLOW_EDGE_MARGIN() ||
        pt.x > width * (1 - ctx.FOLLOW_EDGE_MARGIN()) ||
        pt.y < height * ctx.FOLLOW_EDGE_MARGIN() ||
        pt.y > height * (1 - ctx.FOLLOW_EDGE_MARGIN());
    }
  }
  const size = ctx.map().getSize?.();
  if (!size || !size.x || !size.y) return false;
  const p = ctx.map().latLngToContainerPoint(L.latLng(lat, lon));
  return p.x < size.x * ctx.FOLLOW_EDGE_MARGIN() ||
    p.x > size.x * (1 - ctx.FOLLOW_EDGE_MARGIN()) ||
    p.y < size.y * ctx.FOLLOW_EDGE_MARGIN() ||
    p.y > size.y * (1 - ctx.FOLLOW_EDGE_MARGIN());
}
function pauseFollowCentering() {
  if (!activeFollowAddress()) return;
  const cameraModeActive = ctx.replayActive() ? (!!ctx.replayChaseActive() || !!ctx.replayFpvActive()) : ((!!ctx.followChaseActive() || !!ctx.followFpvActive()) && !!ctx.followedAddress());
  const chaseActive = cameraModeActive;
  if (chaseActive) {
    // FPV look-around: the camera keeps updating while the user drags — the
    // look offset is relative to the aircraft course, so follow must stay live
    // for the glance to render. Only the alignment loop stops.
    const fpvOnly = ctx.replayActive() ? !!ctx.replayFpvActive() : !!ctx.followFpvActive();
    if (fpvOnly) {
      stop3DFollowAlign();
      ctx.syncRecenterButton();
      return;
    }
    // Chase keeps the aircraft in frame during the gesture by suppressing
    // camera updates, but preserve any user pan offset so manual look-around
    // persists across follow ticks until Recenter clears it.
    if (ctx.replayPanEndTimer !== null) {
      clearTimeout(ctx.replayPanEndTimer);
      ctx.replayPanEndTimer = null;
    }
    if (!ctx.replayPanGestureActive) {
      ctx.replayPanStartPitch = Number(ctx.map3d()?.getPitch?.());
      ctx.replayPanStartZoom = Number(ctx.map3d()?.getZoom?.());
      ctx.replayPanGestureActive = true;
    }
    stop3DFollowAlign();
    return;
  }
  ctx.beginReplayManualPan();
  if (ctx.followCenteringPaused) return;
  ctx.followCenteringPaused = true;
  stop3DFollowAlign();
  ctx.syncRecenterButton();
}
function stop3DFollowAlign() {
  if (ctx.follow3DAlignTimer !== null) clearTimeout(ctx.follow3DAlignTimer);
  ctx.follow3DAlignTimer = null;
  ctx.follow3DAlignAddress = null;
  ctx.follow3DAlignSteps = 0;
}
function align3DFollowedMarker(address) {
  ctx.follow3DAlignTimer = null;
  if (ctx.map3dPaused() || !ctx.map3dReady() || !ctx.map3dActive() || activeFollowAddress() !== address || ctx.followCenteringPaused) {
    if (ctx.follow3DAlignAddress === address) stop3DFollowAlign();
    return;
  }
  // Replay only corrects terrain projection during an edge-triggered pan. Once
  // the aircraft is back inside the band, stop instead of following it again.
  // Chase keeps aligning only in replay chase (legacy); for smooth chase camera,
  // skip continuous alignment and rely on eased center updates.
  const cameraModeActive = ctx.replayActive() ? (!!ctx.replayChaseActive() || !!ctx.replayFpvActive()) : ((!!ctx.followChaseActive() || !!ctx.followFpvActive()) && !!ctx.followedAddress());
  const chaseActive = cameraModeActive;
  if (chaseActive) {
    stop3DFollowAlign();
    ctx.syncLeafletFrom3D();
    return;
  }
  if (ctx.replayActive() && !ctx.replayChaseActive() && !ctx.replayFpvActive() && !ctx.focusNearMapEdge()) {
    stop3DFollowAlign();
    ctx.syncLeafletFrom3D();
    return;
  }
  const key = ctx.replayActive() ? 'rfocus:active' : `live:${address}`;
  const item = ctx.map3dDomMarkers().get(key);
  if (!item || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) {
    stop3DFollowAlign();
    return;
  }
  const alignPos = ctx.s3dEffectiveMarkerPos(item);
  const pt = ctx.s3dProject3DPoint(alignPos.lon, alignPos.lat, alignPos.alt, ctx.s3dMarkerClearanceForItem(item), ctx.s3dFpvLiftSkip(item));
  const { width, height } = ctx.s3dViewportSize();
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !width || !height) {
    stop3DFollowAlign();
    return;
  }
  // Replay alignment lands on the lead point rather than the viewport centre.
  // Live follow keeps centring the aircraft exactly as before.
  const target = ctx.replayActive()
    ? ctx.replayLeadScreenTarget(ctx.replayFocusCourse(), width, height, Number(ctx.map3d().getBearing?.()) || 0)
    : { x: width / 2, y: height / 2 };
  const dx = pt.x - target.x;
  const dy = pt.y - target.y;
  // Damped corrections with a small dead zone: a full pan on every tick can
  // oscillate by a few pixels as MapLibre recalculates terrain elevation, which
  // is visible as camera shake during replay.
  if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) {
    stop3DFollowAlign();
    ctx.syncLeafletFrom3D();
    return;
  }
  // Register the camera state this pan will reach so its moveend is ignored
  // without suppressing a real drag that ends during the same animation.
  let nextLng = null, nextLat = null;
  try {
    const c0 = ctx.map3d().getCenter();
    const p0 = ctx.map3d().project?.([c0.lng, c0.lat]);
    const ll = p0 && ctx.map3d().unproject?.([p0.x + dx * 0.65, p0.y + dy * 0.65]);
    if (ll && Number.isFinite(ll.lng) && Number.isFinite(ll.lat)) {
      nextLng = ctx.s3dWrapLon(ll.lng);
      nextLat = ll.lat;
    }
  } catch (err) {}
  ctx.arm3DCameraStop(nextLng, nextLat, ctx.map3d().getZoom(), nextLng === null);
  ctx.map3d().panBy([dx * 0.65, dy * 0.65], { duration: 0 });
  if (++ctx.follow3DAlignSteps >= 16) {
    stop3DFollowAlign();
    ctx.syncLeafletFrom3D();
    return;
  }
  ctx.follow3DAlignTimer = setTimeout(() => align3DFollowedMarker(address), 100);
}
function start3DFollowAlign(address, delay = 0) {
  if (ctx.map3dPaused() || !ctx.map3dReady() || !ctx.map3dActive() || !address) return;
  if (ctx.follow3DAlignAddress === address && ctx.follow3DAlignTimer !== null) return;
  stop3DFollowAlign();
  ctx.follow3DAlignAddress = address;
  ctx.follow3DAlignTimer = setTimeout(() => align3DFollowedMarker(address), delay);
}
function unclusterFollowedMarker(address) {
  const m = ctx.markers().get(address);
  if (!m || !ctx.clusterGroup().hasLayer(m)) return;
  const parent = ctx.clusterGroup().getVisibleParent(m);
  if (parent && parent !== m && typeof parent.spiderfy === 'function') parent.spiderfy();
}
function ensureFollowTrackSelected(address) {
  if (!address) return;
  if (ctx.selectedTracks().has(address)) {
    if (ctx.activeTrackAddress !== address) {
      ctx.activeTrackAddress = address;
      ctx.updateUrlHash();
    }
    // Re-sort immediately so the followed aircraft moves to the top.
    ctx.render();
    return;
  }
  ctx.toggleSelection(address, false);
}
function focusFollowedOnMap(address) {
  const a = ctx.findAircraftByAddress(address);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  // Activation zoom: frame aircraft and surrounding context once; normal follow
  // preserves the user's zoom and only pans by edge band.
  ctx.suppressFollowZoomSaveUntil = Date.now() + 800;
  const z2d = followFramingZoom2D(a.lat, address);
  ctx.map().setView([a.lat, a.lon], z2d, { animate: false });
  unclusterFollowedMarker(address);
  // In 3D this also corrects the camera for the aircraft's rendered altitude.
  centerOnFollowed(true, false, 0, true, true);
  return true;
}
function liveFollowExtrapMaxAgeMs(a) {
  const type = typeof ctx.getResolvedType === 'function' ? ctx.getResolvedType(a || {}) : Number(a?.type);
  // Sparse-coverage regions (e.g. Namibia FLARM) routinely gap 15-30 s. At a
  // 10 s confidence limit the followed pose froze, then snapped on the next
  // packet — in FPV that reads as slide-back / hammer-forward. Dead-reckoning
  // through the gap (and easing the eventual correction) looks far better
  // than freezing, so gliders/unknowns get 30 s.
  if (type === 1) return 30000; // glider
  if (type === 7 || type === 20 || type === 6) return 12000; // paraglider/hang
  if (type === 9) return 8000; // jet
  if (type === 2 || type === 3 || type === 5 || type === 8) return 12000; // powered/heli/tow/drop
  return 30000;
}
function liveFollowTurnRateCap(a) {
  const type = typeof ctx.getResolvedType === 'function' ? ctx.getResolvedType(a || {}) : Number(a?.type);
  if (type === 1) return 25; // glider
  if (type === 7 || type === 20 || type === 6) return 35; // paraglider/hang can turn tight
  if (type === 3) return 40; // helicopter
  return 25;
}
function resetLiveFollowSmooth(addr) {
  ctx.liveFollowSmooth = null;
  if (!addr) return;
  const a = ctx.findAircraftByAddress(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  const nowMs = performance.now();
  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : ctx.serverNow();
  const course = Number(a.course);
  const speedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  ctx.liveFollowSmooth = {
    addr: ctx.canonicalAddress(addr),
    lat: a.lat, lon: a.lon,
    alt: Number.isFinite(a.altitude) ? a.altitude : null,
    speedMps,
    courseDeg: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    climbMps: Number.isFinite(a.climb) ? a.climb : 0,
    turnRateDps: 0, tTurnRateDps: 0,
    lastPacketMs: pktMs,
    recvWallMs: ctx.serverNow(),
    lastPacketLat: a.lat, lastPacketLon: a.lon,
    lastPacketAlt: Number.isFinite(a.altitude) ? a.altitude : null,
    lastPacketCourse: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    corrAlongM: 0, corrLateralM: 0, corrAltM: 0, confidence: 1,
    speedFactor: 1,
    targetLat: a.lat, targetLon: a.lon,
    tSpeedMps: speedMps, tClimbMps: Number.isFinite(a.climb) ? a.climb : 0,
    tCourseDeg: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    tFeedTurnDps: 0, tTurnRateDps: 0,
    lastStepMs: nowMs,
    packetCount: 1
  };
}
function stepLiveFollowSmooth(nowMs) {
  if (ctx.replayActive() || !ctx.followedAddress()) { ctx.liveFollowSmooth = null; return null; }
  const addr = ctx.canonicalAddress(ctx.followedAddress());
  const a = ctx.findAircraftByAddress(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return ctx.liveFollowSmooth;

  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : 0;
  const pktLat = a.lat, pktLon = a.lon;
  const pktAlt = Number.isFinite(a.altitude) ? a.altitude : null;
  const pktCourse = Number.isFinite(a.course) ? ((a.course % 360) + 360) % 360 : null;
  const pktSpeedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  const pktClimbMps = Number.isFinite(a.climb) ? a.climb : 0;

  if (!ctx.liveFollowSmooth || ctx.liveFollowSmooth.addr !== addr) {
    resetLiveFollowSmooth(addr);
    return ctx.liveFollowSmooth;
  }

  const s = ctx.liveFollowSmooth;

  // New packet: update velocity/turn rate and correct display position.
  if (pktMs > (s.lastPacketMs || 0)) {
    const dtPkt = Math.max(0.5, (pktMs - (s.lastPacketMs || pktMs)) / 1000);
    // Teleport guard: an implausible jump on a fresh packet is bad data and
    // re-anchors. A jump after a genuine coverage gap is NOT: the catch-up
    // speed below closes it smoothly. The old guard ran before the glide and
    // reset the pose every time the lag crossed 5 km (the hammer).
    const jumpM = ctx.distMeters(s.lat, s.lon, pktLat, pktLon);
    if (Number.isFinite(jumpM) && jumpM > 5000 && dtPkt < 15) {
      resetLiveFollowSmooth(addr);
      return ctx.liveFollowSmooth;
    }
    if (s.lastPacketLat != null && dtPkt < 120) {
      if (Number.isFinite(s.lastPacketCourse) && Number.isFinite(pktCourse) && pktSpeedMps > 0.5) {
        let dCourse = ((pktCourse - s.lastPacketCourse + 540) % 360) - 180;
        const rawTurn = dCourse / dtPkt;
        const cap = liveFollowTurnRateCap(a);
        s.tFeedTurnDps = Math.max(-cap, Math.min(cap, rawTurn));
      } else {
        s.tFeedTurnDps = (s.tFeedTurnDps || 0) * 0.5;
      }
    } else {
      s.tFeedTurnDps = 0;
    }
    s.lastPacketMs = pktMs;
    s.recvWallMs = ctx.serverNow();
    const altTarget = ctx.smoothPacketAlt(s.pktAltSmooth, s.lastPacketAlt, pktAlt);
    s.pktAltSmooth = altTarget.smoothed;
    s.lastPacketLat = pktLat; s.lastPacketLon = pktLon; s.lastPacketAlt = pktAlt;
    s.lastPacketCourse = pktCourse;
    s.packetCount = (s.packetCount || 0) + 1;

    // Predict with the AIRCRAFT's own smoothed speed/course, never the display
    // state: feeding the corrected pose speed back into the target made the
    // target run away from the pose (grow-while-ahead loop).
    const kPkt = 1 - Math.exp(-dtPkt / 3);
    s.pktAgeMs = Math.max(0, ctx.serverNow() - pktMs);
    if (!Number.isFinite(s.pktSpeedMps)) s.pktSpeedMps = pktSpeedMps;
    else s.pktSpeedMps += (pktSpeedMps - s.pktSpeedMps) * kPkt;
    if (!Number.isFinite(s.pktCourseDeg)) s.pktCourseDeg = pktCourse;
    else if (Number.isFinite(pktCourse)) s.pktCourseDeg = ctx.s3dWrapLon(s.pktCourseDeg + ctx.s3dWrapLon(pktCourse - s.pktCourseDeg) * kPkt);
    const maxAgeSec = liveFollowExtrapMaxAgeMs(a) / 1000;
    const ageSec = Math.max(0, (ctx.serverNow() - pktMs) / 1000);
    let targetLat = pktLat, targetLon = pktLon, targetAlt = pktAlt;
    if (ageSec < maxAgeSec && s.pktSpeedMps > 0.5 && Number.isFinite(s.pktCourseDeg)) {
      const dist = s.pktSpeedMps * ageSec;
      const rad = s.pktCourseDeg * Math.PI / 180;
      targetLat = pktLat + (dist / 111320) * Math.cos(rad);
      targetLon = ctx.s3dWrapLon(pktLon + (dist / (111320 * Math.max(0.2, Math.cos(pktLat * Math.PI / 180)))) * Math.sin(rad));
      // Keep the packet altitude as the target; climb is integrated per frame.
      // Extrapolating it over the underestimated packet age made the followed
      // marker rise and fall once per update.
    }
    s.targetLat = targetLat; s.targetLon = targetLon;
    s.targetCourseDeg = Number.isFinite(s.pktCourseDeg) ? s.pktCourseDeg : s.courseDeg;
    {
      const latM = 111320;
      const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
      const rad = (Number.isFinite(s.courseDeg) ? s.courseDeg : (Number.isFinite(pktCourse) ? pktCourse : 0)) * Math.PI / 180;
      const north = (targetLat - s.lat) * latM;
      const east = ctx.s3dWrapLon(targetLon - s.lon) * lonM;
      // Signed seed, refreshed live against the advancing target below. A pose
      // ahead of the target must be able to slow down: the old max(0, …) clamp
      // could only speed up, so an overshoot never recovered.
      s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad) + east * Math.sin(rad)));
      s.corrLateralM = -north * Math.sin(rad) + east * Math.cos(rad);
      // Snap a null pose alt (follow started on an altitude-less packet) to
      // the first finite packet altitude; corrAltM alone would stay 0 and
      // the marker would render at the ground indefinitely.
      if (s.alt == null && altTarget.targetAlt != null) s.alt = altTarget.targetAlt;
      s.corrAltM = ctx.altCorrectionM(s.alt, altTarget.targetAlt);
    }
  }

  // Store raw packet values as targets; the step loop eases toward them so the
  // dead-reckoning rate never jumps on a new packet.
  s.tSpeedMps = pktSpeedMps;
  s.tClimbMps = pktClimbMps;
  s.tCourseDeg = pktCourse;

  const dt = Math.max(0, Math.min(200, nowMs - (s.lastStepMs || nowMs))) / 1000;
  s.lastStepMs = nowMs;
  if (dt <= 0) return s;
  // The packet correction is not a snapshot to chase: advance the target with
  // the aircraft's own smoothed motion and re-measure the along error live.
  // Chasing a frozen target made the gap saw-tooth (close for a few seconds,
  // jump forward on the next packet) and the pose overshoot into the turn
  // controller. corrLateralM is not read: steering is the bearing loop.
  if (Number.isFinite(s.corrAltM) && s.corrAltM !== 0) {
    // Slower than the horizontal correction: at FPV's near-vertical pitch an
    // altitude step re-solves the zoom, so a fast ease reads as the whole
    // world surging. 2.5 s makes it a continuous climb instead.
    const k = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / 2500);
    s.alt += s.corrAltM * k; s.corrAltM *= (1 - k);
  }

  // Ease the dead-reckoning rate toward raw packet values.
  const vAlpha = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / ctx.LIVE_CORRECTION_TAU_MS());
  if (Number.isFinite(s.tSpeedMps)) s.speedMps += (s.tSpeedMps - s.speedMps) * vAlpha;
  if (Number.isFinite(s.tClimbMps)) s.climbMps += (s.tClimbMps - s.climbMps) * vAlpha;
  if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;

  const eventAgeMs = Math.max(0, ctx.serverNow() - (s.lastPacketMs || ctx.serverNow()));
  // Delayed-feed packets (Flymaster play_delay) have a constant large event
  // age while arriving regularly: gate motion on receipt cadence instead.
  const recvAgeMs = Number.isFinite(s.recvWallMs) ? Math.max(0, ctx.serverNow() - s.recvWallMs) : eventAgeMs;
  const ageMs = Math.min(eventAgeMs, recvAgeMs);
  const maxAge = liveFollowExtrapMaxAgeMs(a);
  const fadeMs = Math.min(1500, maxAge / 2);
  const targetConfidence = ageMs <= maxAge - fadeMs
    ? 1 : Math.max(0, (maxAge - ageMs) / fadeMs);
  s.confidence = Number.isFinite(s.confidence)
    ? s.confidence + (targetConfidence - s.confidence) * vAlpha : targetConfidence;
  const confidence = s.confidence;
  // Motion is NOT scaled by confidence: fading it made the pose fall behind the
  // aircraft and then lurch when a packet restored it (the wall/hammer cycle).
  // A stale target only stops the steering correction; travel continues at the
  // aircraft's own speed until the data is truly gone.
  const moving = s.speedMps > 0.5 && Number.isFinite(s.courseDeg) && ageMs <= maxAge * 3;

  if (moving) {
    // Advance the target with the aircraft's own smoothed motion and
    // re-measure the along error live (shared with the marker extrapolator).
    ctx.advanceExtrapTarget(s, dt, ageMs, maxAge);
    {
      const latM = 111320;
      const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
      const rad0 = s.courseDeg * Math.PI / 180;
      const north = (s.targetLat - s.lat) * latM;
      const east = ctx.s3dWrapLon(s.targetLon - s.lon) * lonM;
      if (Number.isFinite(north) && Number.isFinite(east)) {
        s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad0) + east * Math.sin(rad0)));
      }
    }
    // One integrated turn-rate path: packet feed-forward + bearing correction
    // (the correction only while the target is still trustworthy).
    if (confidence > 0.05) ctx.s3dSteerCrossTrack(s, s.courseDeg);
    else s.tTurnRateDps = Number.isFinite(s.tFeedTurnDps) ? s.tFeedTurnDps : 0;
    if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;
    s.courseDeg = ctx.s3dWrapLon(s.courseDeg + s.turnRateDps * dt);
    // Along-track error adjusts forward speed, never position or direction.
    // Symmetric and bounded: behind the target speeds up (catch-up), ahead
    // slows down. Never backwards and never a kilometre-scale lurch.
    const alongErr = Number.isFinite(s.corrAlongM) ? s.corrAlongM : 0;
    // Deadband: run at the aircraft's own speed while the pose is on track and
    // correct gently only when it is genuinely off. Full-authority correction
    // was felt as surge/stall; no correction at all never catches up.
    const excess = Math.max(0, Math.abs(alongErr) - 150);
    const targetFactor = 1 + Math.sign(alongErr) * Math.min(1, excess / 500) * 0.6;
    const kFactor = 1 - Math.exp(-dt / 1.2);
    s.speedFactor = Number.isFinite(s.speedFactor)
      ? s.speedFactor + (targetFactor - s.speedFactor) * kFactor : targetFactor;
    const dist = s.speedMps * s.speedFactor * dt;
    const rad = s.courseDeg * Math.PI / 180;
    const dLat = (dist / 111320) * Math.cos(rad);
    const dLng = (dist / (111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180)))) * Math.sin(rad);
    s.lat += dLat;
    s.lon = ctx.s3dWrapLon(s.lon + dLng);
    // Do not integrate climb into the display pose: packet altitude already
    // arrives delayed by the feed, so adding climb every frame lifted the
    // marker above it and the next packet yanked it back down. Altitude eases
    // only toward the newest packet via corrAltM.
  } else {
    // Stale/slow: hold the last pose instead of easing back to the packet.
    s.turnRateDps *= Math.exp(-dt / 1.5);
  }

  return s;
}
function liveFollowDisplayPos(addr) {
  if (ctx.replayActive()) return null;
  const key = ctx.canonicalAddress(addr || ctx.followedAddress());
  if (!key) return null;
  const s = ctx.liveFollowSmooth;
  if (s && s.addr === key && Number.isFinite(s.lat) && Number.isFinite(s.lon)) return s;
  const a = ctx.findAircraftByAddress(key);
  if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
    return { addr: key, lat: a.lat, lon: a.lon, alt: Number.isFinite(a.altitude) ? a.altitude : null, courseDeg: Number.isFinite(a.course) ? a.course : null };
  }
  return null;
}
function ensureLiveFollowSmoothRaf() {
  if (ctx.liveFollowSmoothRaf != null) return;
  let lastCamMs = 0;
  let lastLineMs = 0;
  let lastFollowRepaintMs = 0;
  const tick = (nowMs) => {
    ctx.liveFollowSmoothRaf = null;
    // Cinematic auto-subject tour: drive the camera with nothing followed.
    if (!ctx.followedAddress() && ctx.cinematicMode() && !ctx.replayActive() && (ctx.activeTask()?.() || ctx.cineSelectionPoolActive())) {
      if (!ctx.map3dActive() || !ctx.map3dReady() || ctx.map3dPaused()) {
        ctx.liveFollowSmoothRaf = requestAnimationFrame(tick);
        return;
      }
      if (nowMs - lastCamMs >= 16) {
        lastCamMs = nowMs;
        centerOnFollowed(false, true, 0.28, false);
      }
      // Same 100 ms repaint throttle as the follow branch (per-frame requests
      // pinned the renderer at display rate).
      if (nowMs - lastFollowRepaintMs >= 100) {
        lastFollowRepaintMs = nowMs;
        try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
      }
      ctx.syncWatchHud();
      ctx.liveFollowSmoothRaf = requestAnimationFrame(tick);
      return;
    }
    if (ctx.replayActive() || !ctx.followedAddress()) { ctx.liveFollowSmooth = null; return; }
    const smoothed = stepLiveFollowSmooth(nowMs);
    // Keep the DOM marker item's own lat/lon in step with the dead-reckoned
    // state so hit testing, popups and the ground spot agree with the model,
    // and so unfollowing does not snap the aircraft back to a stale packet.
    if (smoothed && Number.isFinite(smoothed.lat) && Number.isFinite(smoothed.lon)) {
      const followItem = ctx.map3dDomMarkers().get(`live:${ctx.canonicalAddress(ctx.followedAddress())}`);
      if (followItem) {
        followItem.lat = smoothed.lat;
        followItem.lon = smoothed.lon;
        if (smoothed.alt != null) followItem.alt = smoothed.alt;
      }
    }
    // 3D map is hidden/paused (2D mode or mobile list). Keep rAF alive so we
    // resume smoothly, but skip camera/track work until unpaused.
    if (ctx.map3dActive() && ctx.map3dPaused()) {
      ctx.liveFollowSmoothRaf = requestAnimationFrame(tick);
      return;
    }
    // Dead reckoning advances even when camera centring is paused (manual pan).
    // Keep requesting frames so the WebGL model and its DOM overlay still glide
    // instead of freezing between live packets — throttled to ~10 fps like
    // the marker smooth loop (unthrottled per-frame requests pinned the
    // renderer at full display rate while following).
    if (ctx.map3dActive() && ctx.map3dReady() && ctx.followedAddress() && nowMs - lastFollowRepaintMs >= 100) {
      lastFollowRepaintMs = nowMs;
      try { ctx.map3d()?.triggerRepaint?.(); } catch (_) {}
    }
    // Live vario beeper rides the same cadence as the replay playback loop —
    // chase and FPV, the modes whose button is visible.
    if ((ctx.followChaseActive() || ctx.followFpvActive()) && ctx.hudVarioSoundOn()) ctx.updateVarioAudio(nowMs);
    else if (!ctx.replayActive() && ctx.varioAudio().nextBeepAt) ctx.stopVarioAudio();
    // Throttle camera updates to reduce CPU; FPV/chase still smooth via smoothed position.
    const interval = (ctx.followFpvActive() || ctx.followChaseActive()) ? 16 : (ctx.map3dActive() && ctx.map3dReady() ? 66 : 100);
    if (nowMs - lastCamMs >= interval) {
      lastCamMs = nowMs;
      if (ctx.followChaseActive() || ctx.followFpvActive()) {
        // Continuous updates: jumpTo/short apply avoids overlapping easeTo animations.
        centerOnFollowed(false, !ctx.followFpvActive(), ctx.followFpvActive() ? 0 : 0.28, false);
      } else {
        centerOnFollowed(false, true, 0.25, false);
      }
      // FPV only: its ahead-of-cockpit trim is computed from the eye, so it
      // must refresh as the eye advances or the dim track juts in front. In
      // other modes the tube rebuilds on new data alone (re-fitting its head
      // to the gliding marker made it wiggle every 200 ms).
      if (ctx.followFpvActive() && ctx.map3dActive() && ctx.map3dReady() && !ctx.replayActive() && ctx.tracksVisible() && ctx.followedAddress() &&
          nowMs - lastLineMs >= 200) {
        lastLineMs = nowMs;
        ctx.s3dMarkLines({ tracks: true });
      }
    }
    // Instrument HUD (FPV/CC/follow) rides the same tick; throttled internally.
    ctx.syncWatchHud();
    ctx.liveFollowSmoothRaf = requestAnimationFrame(tick);
  };
  ctx.liveFollowSmoothRaf = requestAnimationFrame(tick);
}
function stopLiveFollowSmoothRaf() {
  if (ctx.liveFollowSmoothRaf != null) { cancelAnimationFrame(ctx.liveFollowSmoothRaf); ctx.liveFollowSmoothRaf = null; }
}
function chaseCourseForMode() {
  if (ctx.replayActive()) {
    const smooth = ctx.replayCourseSmoothed();
    if (Number.isFinite(smooth)) return smooth;
    const p = ctx.replayPoints().find(x => x.id === ctx.replayFollowAddress());
    const c = Number(p?.course);
    if (Number.isFinite(c) && !p?.noFix) return ((c % 360) + 360) % 360;
    return null;
  }
  if (ctx.followChaseActive()) {
    const s = (ctx.liveFollowSmooth && ctx.liveFollowSmooth.addr === ctx.canonicalAddress(ctx.followedAddress())) ? ctx.liveFollowSmooth : null;
    const c = Number.isFinite(s?.courseDeg) ? s.courseDeg : Number(ctx.aircraft().find(x => x.address === ctx.followedAddress())?.course);
    if (Number.isFinite(c)) return ((c % 360) + 360) % 360;
  }
  return null;
}
function chaseLeadCameraCenter(dest, course) {
  if (!dest || !ctx.map3d()) return dest;
  const heading = Number.isFinite(course) ? course : (Number(ctx.map3d().getBearing?.()) || 0);
  const zoom = Number(ctx.map3d().getZoom?.()) || 14;
  const { height } = ctx.s3dViewportSize();
  if (!height) return dest;
  const groundMpp = 40075016.686 * Math.max(0.05, Math.cos(dest.lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
  const pitchRad = Math.max(0.2, (Number(ctx.map3d().getPitch?.()) || 0) * Math.PI / 180);
  const leadM = Math.min(900, Math.max(30, (height * ctx.CHASE_LEAD_SCREEN_FRACTION() * groundMpp) / Math.sin(pitchRad)));
  const ahead = ctx.stationRangePointKm(dest.lat, dest.lng, heading, leadM / 1000);
  if (!ahead || !Number.isFinite(ahead[0]) || !Number.isFinite(ahead[1])) return dest;
  return L.latLng(ahead[0], ctx.s3dWrapLon(ahead[1]));
}
function centerOnFollowed(force = false, animate = true, panDuration = 0.2, align3D = true, frameZoom = false) {
  // A paused 3D map is hidden (2D mode or mobile list view); do not queue new
  // eases into it. Leaflet following still works when 3D is simply inactive.
  if (ctx.map3dActive() && ctx.map3dPaused()) return false;
  // Cinematic auto-subject tour (competitions): with nothing followed, the
  // director supplies its own subject. Follow/selection state is untouched.
  const tourSubj = (!force && ctx.cinematicMode() && ctx.map3dReady() && ctx.map3dActive() &&
      !activeFollowAddress() && !ctx.replayPanGestureActive)
    ? ctx.cineTourSubject()
    : null;
  const addr = activeFollowAddress() || tourSubj?.addr || null;
  if (!addr) {
    stop3DFollowAlign();
    return false;
  }
  let lat, lon, alt = null, subject = null;
  if (tourSubj) {
    lat = tourSubj.lat; lon = tourSubj.lon; alt = tourSubj.alt ?? null; subject = tourSubj.subject;
  } else if (ctx.replayActive()) {
    const pos = ctx.interpolateReplayFocusPosition(ctx.replayTsMs());
    const p = pos || ctx.replayPoints().find(x => x.id === addr);
    if (!p) return false;
    subject = p;
    lat = p.lat; lon = p.lon; alt = p.alt ?? null;
  } else {
    const a = ctx.aircraft().find(x => x.address === addr);
    if (!a) return false;
    subject = a;
    const sm = liveFollowDisplayPos(addr);
    if (sm && !force) { lat = sm.lat; lon = sm.lon; alt = sm.alt ?? (a.altitude ?? null); }
    else { lat = a.lat; lon = a.lon; alt = a.altitude ?? null; }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

  // Live and replay without chase keep the map fixed inside the central 60%:
  // panning resumes only after the aircraft enters the outer 20% band. Chase
  // instead re-frames on every update so the aircraft can never leave view,
  // without rotating the bearing toward its course. A manual gesture suspends
  // camera updates until it ends; chase discards the gesture's offset so
  // follow resumes from a centred frame.
  const cameraModeActive = ctx.replayActive() ? (!!ctx.replayChaseActive() || !!ctx.replayFpvActive()) : ((!!ctx.followChaseActive() || !!ctx.followFpvActive()) && !!ctx.followedAddress());
  const chaseActive = cameraModeActive || !!tourSubj;
  const ccOnlyActive = chaseActive && !(ctx.replayActive() ? !!ctx.replayFpvActive() : !!ctx.followFpvActive());
  // In CC mode keep following during user pitch/zoom gestures; only suppress for
  // normal follow panning or FPV gestures where programmatic updates would fight.
  if (activeFollowAddress() && !force && ctx.replayPanGestureActive && !ccOnlyActive) return false;
  const use3D = ctx.map3dReady() && ctx.map3dActive();
  if (use3D && force) {
    ctx.s3dReplayCenterSig = '';
    ctx.s3dReplayCenterRatio = null;
    ctx.s3dReplaySmoothSig = '';
    ctx.s3dReplaySmoothAlt = null;
  }
  const ground = L.latLng(lat, lon);
  let chasePitch = use3D && !force && (ctx.replayChaseActive() || ctx.followChaseActive() || tourSubj)
    ? (tourSubj ? ctx.REPLAY_CHASE_PITCH() : syncChaseTerrainPitch(lat, lon, alt, ctx.replayChaseActive() ? 'replay' : 'follow'))
    : null;
  const fpvOnly = ctx.replayActive() ? !!ctx.replayFpvActive() : !!ctx.followFpvActive();
  // Heading BEFORE the camera centre: the centre correction is derived from
  // the camera's bearing/pitch, and computing it from the previous frame's
  // bearing while applying a new one made the aircraft pop sideways on every
  // smoothing step (measured: lateral residual grows with replay speed).
  let chaseHeading = (chaseActive && addr && !fpvOnly)
    ? ctx.smoothChaseBearing(tourSubj
        ? (Number.isFinite(tourSubj.course) ? tourSubj.course : (Number(ctx.map3d().getBearing?.()) || 0))
        : chaseCourseForMode())
    : null;
  // A transient missing course (track gap / segment without course) makes the
  // follower return null. Skipping the bearing channel for those frames is a
  // trap: the cinematic orbit keeps easing underneath, and when the course
  // returns the whole accumulated pose lands in ONE frame (measured: 8-18 deg
  // bearing snaps at ~1000 deg/s - the visible vibration, far above the
  // gimbal's 18 deg/s cap). Hold the current heading as the base instead; the
  // gimbal then has zero error and the orbit still applies smoothly.
  if (chaseActive && !fpvOnly && chaseHeading == null) {
    chaseHeading = Number.isFinite(ctx.cineGimbalHeading) ? ctx.cineGimbalHeading : Number(ctx.map3d().getBearing?.());
    if (!Number.isFinite(chaseHeading)) chaseHeading = null;
  }
  // Cinematic layer: shape the chase pose only (orbit, pitch, forward lead,
  // bank, Dutch angle, elevation, zoom). It never selects a track or changes
  // the follow target, and it is skipped in FPV where the eye path owns the camera.
  // Capture the framing zoom before the director runs so a whole-task fit can
  // be expressed as an eased delta from it.
  if (ctx.cinematicMode() && !ctx.chaseUserAdjusted() && ctx.cineBaseZoom == null && ctx.map3d()) {
    ctx.cineBaseZoom = Number(ctx.map3d().getZoom?.()) || null;
  }
  // The cinematic layer must apply on every camera tick: gating it on a finite
  // heading dropped the orbit/dolly offsets whenever the course was briefly
  // unknown (slow fixes, no course yet), so the offsets toggled on and off at
  // the apply rate and the bearing zig-zagged. A null course is handled by the
  // director (turn rate and sun framing simply skip it).
  const cine = (ctx.cinematicMode() && use3D && chaseActive && !fpvOnly && !force)
    ? ctx.cineUpdate({
        course: Number.isFinite(chaseHeading) ? chaseHeading : null,
        lat, lon,
        altM: Number.isFinite(alt) ? alt : null,
        speedKmh: tourSubj
          ? tourSubj.speedKmh
          : (ctx.replayActive() ? Number(subject?.speed) * 3.6 : Number(subject?.speed)),
        climbMps: tourSubj ? tourSubj.climbMps : Number(subject?.climb),
        manualPitchSet: ctx.chaseUserPitchSet(),
        manualPitch: ctx.chaseUserPitch(),
        fullTask: tourSubj?.kind === 'fulltask',
        fullTaskZoom: tourSubj?.fitZoom,
        baseZoom: ctx.cineBaseZoom,
        tourSubject: !!tourSubj,
        tourVisit: tourSubj?.kind === 'visit',
        tourTravel: Number(tourSubj?.travelWeight) || 0,
        travelBox: tourSubj?.travelBox || null
      })
    : null;
  const fullTaskFrame = !!cine && tourSubj?.kind === 'fulltask';
  let cineTargetZoom = null;
  if (cine) {
    if (Number.isFinite(chaseHeading)) {
      // Cinematic gimbal — pointing. The chase instrument's follower (which
      // produced this heading) tracks the course closely and divides its tau
      // by replay speed so it never lags the turn; the movie camera instead
      // rejects course noise (deadband), pans real maneuvers through a slow
      // wall tau, and is slew-capped so no replay speed spins it. The
      // director already consumed the UNCAPPED course above (turn rate is
      // per content second — sun-side/formation framing read the true
      // flight); its own orbit/whip offsets ride on top uncapped.
      const nowW = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      // Relaxed shots pan slower (user directive Dec 20 2026: no snappy camera
      // movements): the cinematic pace scales the course-follow caps, so the
      // movie camera never matches a course swing 1:1 on a slow scene. Action
      // shots keep the helicopter-slow baseline.
      const cinePace = Math.max(1, Number(ctx.cineCurrentPace()) || 1);
      const gimbalTauS = ctx.CINE_GIMBAL_TAU_S() * Math.min(1.4, cinePace);
      const gimbalDeadband = ctx.CINE_GIMBAL_DEADBAND_DEG() + (cinePace > 1 ? 1 : 0);
      const gimbalCorrMaxRate = ctx.CINE_COURSE_MAX_RATE_DEG_S() / cinePace;
      const gimbalTrackMaxRate = ctx.CINE_COURSE_TRACK_MAX_DEG_S() / cinePace;
      const gimbalTargetRaw = ((chaseHeading % 360) + 360) % 360;
      const dtTarget = Math.max(0, Math.min(0.25, (nowW - (ctx.cineGimbalTargetAtMs || nowW)) / 1000));
      ctx.cineGimbalTargetAtMs = nowW;
      const prevTargetSm = ctx.cineGimbalTargetSm;
      if (!Number.isFinite(ctx.cineGimbalTargetSm)) ctx.cineGimbalTargetSm = gimbalTargetRaw;
      else ctx.cineGimbalTargetSm += (((gimbalTargetRaw - ctx.cineGimbalTargetSm + 540) % 360) - 180) * (1 - Math.exp(-dtTarget / ctx.CINE_GIMBAL_TARGET_TAU_S()));
      const gimbalTarget = ((ctx.cineGimbalTargetSm % 360) + 360) % 360;
      // Wall-clock turn rate of the smoothed subject course (the target is
      // unwrapped, so this is a plain derivative). Fed forward below.
      const targetRate = Number.isFinite(prevTargetSm) && dtTarget > 0
        ? (ctx.cineGimbalTargetSm - prevTargetSm) / dtTarget
        : 0;
      let gimbalErr = 0;
      if (!Number.isFinite(ctx.cineGimbalHeading)) {
        ctx.cineGimbalHeading = gimbalTarget; // seed on engagement: no snap
      } else {
        const dtS = Math.max(0, Math.min(0.25, (nowW - ctx.cineGimbalHeadingAtMs) / 1000));
        const d = ((gimbalTarget - ctx.cineGimbalHeading + 540) % 360) - 180;
        gimbalErr = d;
        if (dtS > 0) {
          // Feed-forward the subject's turn plus the deadbanded error
          // correction. The total is capped at a watchable rate, so no replay
          // speed can spin the camera; the correction alone keeps its slow
          // helicopter cap so a shot change still pans calmly.
          const ff = Math.max(-gimbalTrackMaxRate, Math.min(gimbalTrackMaxRate, targetRate)) * dtS;
          const corrMax = gimbalCorrMaxRate * dtS;
          const corr = Math.abs(d) >= gimbalDeadband
            ? Math.max(-corrMax, Math.min(corrMax, d * (1 - Math.exp(-dtS / gimbalTauS))))
            : 0;
          const maxStep = gimbalTrackMaxRate * dtS;
          ctx.cineGimbalHeading = ((ctx.cineGimbalHeading + Math.max(-maxStep, Math.min(maxStep, ff + corr))) + 360) % 360;
        }
      }
      ctx.cineGimbalHeadingAtMs = nowW;
      // Subject-keeping safety net: at high replay speed even a full-rate track
      // cannot keep up (the subject turns Nx faster than the camera may spin),
      // so widen the framing while the heading error stays large. Hysteresis
      // and an eased value keep it from pumping; it releases once re-centred.
      const errAbs = Math.abs(gimbalErr);
      if (errAbs > ctx.CINE_SUBJECT_ERR_ZOOM_IN_DEG()) ctx.cineSubjectErrLatched = true;
      else if (errAbs < ctx.CINE_SUBJECT_ERR_ZOOM_OUT_DEG()) ctx.cineSubjectErrLatched = false;
      // Widen either for a big heading error or while the subject is off-frame
      // (the guard keeps that latched a few seconds so it cannot pump).
      const wantErrZoom = Math.max(
        ctx.cineSubjectErrLatched && !fullTaskFrame
          ? Math.min(ctx.CINE_SUBJECT_ERR_ZOOM_MAX(), Math.max(0.25, (errAbs - ctx.CINE_SUBJECT_ERR_ZOOM_OUT_DEG()) / 12))
          : 0,
        nowW < ctx.cineFrameWidenUntilMs && !fullTaskFrame ? ctx.CINE_FRAME_WIDEN_ZOOM() : 0);
      // No snappy zooms: widen and re-tighten at the same unhurried rate.
      const errTau = 1.6;
      ctx.cineSubjectErrZoom += (wantErrZoom - ctx.cineSubjectErrZoom) * (1 - Math.exp(-dtTarget / errTau));
      if (Math.abs(ctx.cineSubjectErrZoom) < 0.01) ctx.cineSubjectErrZoom = 0;
      chaseHeading = ctx.cineGimbalHeading;
      chaseHeading = ((chaseHeading + cine.orbit) % 360 + 360) % 360;
    }
    if (!ctx.chaseUserPitchSet()) chasePitch = Math.max(8, Math.min(78, cine.pitch + ctx.cineFrameTrimDeg));
    // Cinematic dolly: zoom in/out around the zoom the user had when
    // cinematic started. A manual zoom gesture wins and disables it. The
    // whole-task frame allows the wider fit range instead of the z10 floor.
    if (!ctx.chaseUserAdjusted() && Number.isFinite(ctx.cineBaseZoom)) {
      cineTargetZoom = ctx.cineTargetZoomFor(ctx.cineBaseZoom, cine.zoom - ctx.cineSubjectErrZoom, tourSubj?.fitZoom);
      ctx.cineZoomApplied = true;
    }
  } else if (ctx.cineZoomApplied) {
    // Leaving cinematic (toggle off or chase exited): put the user's zoom back.
    if (Number.isFinite(ctx.cineBaseZoom) && !ctx.chaseUserAdjusted()) {
      try { ctx.map3d().setZoom(ctx.cineBaseZoom); } catch (_) {}
    }
    ctx.cineZoomApplied = false;
    ctx.cineBaseZoom = null;
    ctx.cineStopLoop();
    // Drop the gimbal states with the mode: the chase/follow instrument
    // resumes its own (tighter) tracking without inheriting eased position.
    ctx.cineGimbalHeading = null; ctx.cineGimbalHeadingAtMs = 0;
    ctx.cineGimbalCenter = null;
    ctx.cineGimbalTargetSm = null; ctx.cineGimbalTargetAtMs = 0;
    ctx.cineSubjectErrZoom = 0; ctx.cineSubjectErrLatched = false;
    ctx.cineSubjectGuardOn = false;
    ctx.cineFrameTrimDeg = 0; ctx.cineFrameTrimAtMs = 0; ctx.cineFrameWidenUntilMs = 0;
  }
  const camAltKey = `${ctx.replayActive() ? 'r' : 'l'}:cc:${addr}`;
  const camAlt = use3D
    ? smoothCameraAltitude(camAltKey, Number.isFinite(alt) ? Number(alt) : null, ctx.replayActive() ? 0 : 0.8)
    : alt;
  const baseCenter = use3D
    ? ((ctx.replayActive() && !force && !tourSubj
        ? ctx.s3dReplayCameraCenter(lon, lat, camAlt, chaseHeading, chasePitch)
        : ctx.s3dCameraCenterForPoint(lon, lat, camAlt, chaseHeading, chasePitch)) || ground)
    : ground;
  let dest = baseCenter;
  // Whole-task frame: the task centroid is the subject, no altitude correction.
  if (fullTaskFrame) dest = ground;
  // Gaggle formation: shift the framed centre to the centroid when in a formation shot.
  if (!fullTaskFrame && cine && ctx.cineFormationActive() && cine.gaggle?.n > 1 && cine.gaggle?.lat != null) {
    dest = L.latLng(cine.gaggle.lat, ctx.s3dWrapLon(cine.gaggle.lon));
  }
  if (!force && !chaseActive && !pointOutsideFollowBand(lat, lon, alt)) {
    // A ridge can appear while the replay map is intentionally fixed; update
    // only the pitch so the camera lifts over it without starting a pan.
    if (chasePitch != null && typeof ctx.map3d().easeTo === 'function') {
      const current = Number(ctx.map3d().getPitch?.());
      if (!Number.isFinite(current) || Math.abs(current - chasePitch) > 0.5) {
        ctx.map3d().easeTo({ pitch: chasePitch, duration: 220 });
      }
    }
    // Replay keeps the lead reference from its last actual pan; that anchor is
    // what makes manual offsets stay with the user's framing when the next
    // edge crossing finally pans the camera again.
    if (!ctx.replayActive() && ctx.followCenteringPaused) stop3DFollowAlign();
    ctx.syncRecenterButton();
    return false;
  }
  // Replay manual pan: leave the camera where the user put it. Auto-recentering
  // at the 20% edge would immediately clear the paused state and hide the
  // Recenter button; let the button (or exiting replay) restore following.
  if (!force && !chaseActive && ctx.replayActive() && ctx.followCenteringPaused) {
    ctx.syncRecenterButton();
    return false;
  }
  ctx.followCenteringPaused = false;
  ctx.syncRecenterButton();
  if (force) {
    ctx.clearReplayFollowOffset();
    ctx.replayLeadCenter = null;
    // A recenter is an explicit snap: drop the gimbal states so the next
    // apply seeds from the recomposed target instead of easing across it.
    ctx.cineGimbalHeading = null; ctx.cineGimbalHeadingAtMs = 0;
    ctx.cineGimbalCenter = null;
    ctx.cineGimbalTargetSm = null; ctx.cineGimbalTargetAtMs = 0;
    ctx.cineSubjectErrZoom = 0; ctx.cineSubjectErrLatched = false;
    ctx.cineSubjectGuardOn = false;
    ctx.cineFrameTrimDeg = 0; ctx.cineFrameTrimAtMs = 0; ctx.cineFrameWidenUntilMs = 0;
  }
  if (force && frameZoom && !chaseActive) {
    ctx.suppressFollowZoomSaveUntil = Date.now() + 800;
    const z2d = followFramingZoom2D(lat, addr);
    const z3d = followFramingZoom3D(lat, addr);
    if (use3D) {
      const c3 = (ctx.s3dCameraCenterForPoint(lon, lat, alt) || ground);
      ctx.armLeafletCameraStop(c3.lat, c3.lng, z2d);
      ctx.arm3DCameraStop(c3.lng, c3.lat, z3d);
      ctx.map().setView(c3, z2d, { animate: false });
      if (typeof ctx.map3d().jumpTo === 'function') ctx.map3d().jumpTo({ center: [c3.lng, c3.lat], zoom: z3d });
    } else {
      ctx.map().setView(ground, z2d, { animate: false });
    }
  }
  // Smooth the heading once per update and use it for both the look-ahead
  // shift and the camera bearing; otherwise the raw course wiggles the lead
  // point and the camera reacts to every small course change.
  // Explicit Recenter must place the aircraft at the viewport centre; look-ahead
  // lead is for normal following only.
  if (!force && addr && chaseActive && !fullTaskFrame) {
    // The tour frames a specific subject: the chase look-ahead only pushes it
    // off-centre (an empty frame at high zoom). Follow keeps it.
    if (!tourSubj && !ctx.cineSubjectGuardOn) dest = chaseLeadCameraCenter(dest, chaseHeading);
    // Cinematic forward lead: shifts the framed centre along the (cinematic)
    // heading without moving the follow target.
    if (cine && Math.abs(cine.forwardM) > 1 && !ctx.cineSubjectGuardOn) {
      const ahead = ctx.stationRangePointKm(dest.lat, dest.lng, chaseHeading, cine.forwardM / 1000);
      if (ahead && Number.isFinite(ahead[0]) && Number.isFinite(ahead[1])) {
        dest = L.latLng(ahead[0], ctx.s3dWrapLon(ahead[1]));
      }
    }
  } else if (!force && activeFollowAddress()) {
    const leadTarget = ctx.replayLeadCameraCenter(dest, ctx.replayFocusCourse());
    dest = ctx.replaySmoothedLeadCenter(leadTarget || dest) || dest;
    if (ctx.replayFollowOffset()) {
      dest = L.latLng(
        dest.lat + ctx.replayFollowOffset().lat,
        ctx.s3dWrapLon(dest.lng + ctx.replayFollowOffset().lng)
      );
    }
  }
  // Cinematic gimbal — frame isolation: the composed target (raw subject
  // position + screen lead + cine forward lead) carries fix-boundary kinks
  // and course-wobble lead swings. Ease the camera centre toward it so the
  // subject's micro-jitter stays INSIDE the frame instead of shaking the
  // camera. The tau scales with 1/replaySpeed: the rejected noise is
  // content-synchronous, so the filter runs on the content clock and the
  // subject stays framed at any speed (a wall tau at 50x would lag it by
  // hundreds of metres).
  if (cine && !force && !fullTaskFrame && Number.isFinite(dest.lat) && Number.isFinite(dest.lng)) {
    const nowC = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const spd = ctx.replayActive() ? Math.max(1, Number(ctx.replaySpeed()) || 1) : 1;
    if (!ctx.cineGimbalCenter || !Number.isFinite(ctx.cineGimbalCenter.lat) || !Number.isFinite(ctx.cineGimbalCenter.lng)) {
      ctx.cineGimbalCenter = { lat: dest.lat, lng: dest.lng, atMs: nowC };
    } else {
      const dtS = Math.max(0, Math.min(0.25, (nowC - (ctx.cineGimbalCenter.atMs || nowC)) / 1000));
      // The recovery guard tightens the tau but keeps it an ease: bringing a
      // lost subject back must never teleport the camera (no sudden moves).
      const tauBase = ctx.cineSubjectGuardOn ? ctx.CINE_GIMBAL_CENTER_TAU_GUARD_S() : ctx.CINE_GIMBAL_CENTER_TAU_S();
      const tauEff = Math.max(tauBase / spd, ctx.CINE_GIMBAL_CENTER_TAU_MIN_S());
      const k = dtS > 0 ? 1 - Math.exp(-dtS / tauEff) : 0;
      ctx.cineGimbalCenter.lat += (dest.lat - ctx.cineGimbalCenter.lat) * k;
      ctx.cineGimbalCenter.lng = ctx.s3dWrapLon(ctx.cineGimbalCenter.lng + (ctx.s3dWrapLon(dest.lng - ctx.cineGimbalCenter.lng)) * k);
      ctx.cineGimbalCenter.atMs = nowC;
    }
    dest = L.latLng(ctx.cineGimbalCenter.lat, ctx.cineGimbalCenter.lng);
  }
  // Leaflet is hidden in 3D. Move its state only when the mirror is meaningfully
  // off (syncing a hidden map every tick just churns its move handlers) and tag
  // the moveend with the expected camera so the two maps do not ping-pong.
  // During the cinematic the 3D camera moves every tick, so a full setView on
  // the invisible 2D map (every marker repositioned) is pure per-frame
  // overhead: throttle it, and let the next normal tick re-sync exactly.
  // FPV syncs its own mirror below.
  const mirrorThrottled = !!cine && use3D && performance.now() - ctx.lastLeafletMirrorMs < 500;
  if (!mirrorThrottled) ctx.lastLeafletMirrorMs = performance.now();
  const mirrorMoved = !mirrorThrottled && ctx.map().getCenter().distanceTo(dest) > ctx.FOLLOW_MIRROR_MIN_M();
  if (use3D) {
    if (!fpvOnly && mirrorMoved) ctx.armLeafletCameraStop(dest.lat, dest.lng, ctx.map().getZoom());
    ctx.arm3DCameraStop(dest.lng, dest.lat, cineTargetZoom != null ? cineTargetZoom : ctx.map3d().getZoom());
  }
  if (!fpvOnly && mirrorMoved) {
    ctx.map().setView(dest, ctx.map().getZoom(), { animate: use3D ? false : animate, duration: panDuration });
  }
  if (use3D) {
    if (fpvOnly) {
      // Eye altitude and the ground-clearance lift are applied inside
      // applyFpvCamera (smoothed + eased there); Leaflet mirror stays in sync
      // near the aircraft.
      if (ctx.map().getCenter().distanceTo(ground) > ctx.FOLLOW_MIRROR_MIN_M()) {
        ctx.armLeafletCameraStop(lat, lon, ctx.map().getZoom());
        ctx.map().setView(ground, ctx.map().getZoom(), { animate: false });
      }
      ctx.arm3DCameraStop(lon, lat, ctx.map3d().getZoom());
      ctx.applyFpvCamera(lat, lon, alt, { animate, force, durationMs: force ? 350 : 180 });
      ctx.syncWatchHud();
      if (align3D) start3DFollowAlign(addr, 80);
      return true;
    }
    // Edge corrections now ease exactly like explicit recenters; non-chase
    // replay keeps a shorter duration so the animation lands before its next
    // 200 ms update, while chase overlaps 240 ms eases for smooth sliding.
    // Chase/CC updates every tick; jumpTo avoids overlapping ease lag during circling.
    const ease3D = animate && !(chaseActive && !force);
    const duration3D = force
      ? Math.round(panDuration * 1000)
      : Math.round(panDuration * 600);
    const orientation = {};
    if (chaseActive) {
      if (!(ctx.replayPanGestureActive && ccOnlyActive)) {
        orientation.pitch = chasePitch != null
          ? chasePitch
          : (Number.isFinite(ctx.chaseTerrainPitchValue) ? ctx.chaseTerrainPitchValue : ctx.REPLAY_CHASE_PITCH());
      }
      if (Number.isFinite(chaseHeading)) orientation.bearing = chaseHeading;
      // Cinematic roll (bank) and Dutch angle (tilted horizon for tension)
      if (cine && Math.abs(cine.roll) > 0.05) {
        orientation.roll = cine.roll;
        ctx.cineRollApplied = true;
      } else if (ctx.cineRollApplied) {
        orientation.roll = 0;
        ctx.cineRollApplied = false;
      }
      if (cine && Math.abs(cine.dutch) > 0.05) {
        // Dutch angle: combine with roll for tilted horizon effect
        orientation.roll = (orientation.roll || 0) + cine.dutch;
      }
      // Cinematic dolly zoom. 1e-3, not 0.01: a coarse gate here quantises the
      // eased zoom into move-then-stop bursts (the axis trace showed ~0.012
      // steps every 0.1-0.4 s). The ease already bounds the step size.
      if (cineTargetZoom != null && Math.abs(cineTargetZoom - (Number(ctx.map3d().getZoom?.()) || 0)) > 0.001) {
        orientation.zoom = cineTargetZoom;
      }
      // Cinematic elevation (crane, low shots, landing descent, etc.)
      if (cine && Math.abs(cine.elevation) > 1) {
        const baseElev = Number.isFinite(orientation.elevation) ? orientation.elevation : 0;
        orientation.elevation = baseElev + cine.elevation;
      }
      // Chase owns its elevation: the anticipatory terrain-riding lift keeps
      // the drone above the corridor DEM so MapLibre's collision raise stays
      // dormant (it re-solves pitch abruptly — the pre-P1 chase bounce).
      const chaseElev = ctx.ccChaseElevation(dest, orientation);
      if (Number.isFinite(chaseElev)) orientation.elevation = chaseElev;
      // Low shot: aim the eye below the subject (MapLibre can't look up, so
      // this is the grazing-angle approximation of a from-below view), never
      // below the terrain under the camera. Zoom breathing makes it dolly.
      // The offset is capped by cineUpdate's framing guard, and the
      // terrain-riding lift still wins whenever it would put the eye into the
      // corridor DEM (otherwise low shots lost the subject into the ground).
      const belowM = cine ? Math.max(0, Number(cine.belowM) || 0) : 0;
      if (belowM > 0 && Number.isFinite(alt)) {
        const ref = ctx.camEyeFromCenter(dest.lat, dest.lng, 0, Number(ctx.map3d().getZoom?.()),
          Number.isFinite(orientation.pitch) ? orientation.pitch : 14,
          Number.isFinite(orientation.bearing) ? orientation.bearing : 0);
        const offsetM = ref && Number.isFinite(ref.alt) ? ref.alt : 0;
        let eyeAlt = alt - belowM;
        // Keep the eye above the terrain ahead too, or MapLibre's collision
        // correction re-solves the camera abruptly.
        let floor = ctx.rawTerrainMaxM(dest.lng, dest.lat);
        if (Number.isFinite(orientation.bearing)) {
          for (const dM of [300, 800]) {
            const pt = ctx.stationRangePointKm(dest.lat, dest.lng, orientation.bearing, dM / 1000);
            const e = pt ? ctx.rawTerrainMaxM(pt[1], pt[0]) : null;
            if (e != null && (floor == null || e > floor)) floor = e;
          }
        }
        if (Number.isFinite(floor)) eyeAlt = Math.max(eyeAlt, floor + 40);
        const centreElev = eyeAlt - offsetM;
        if (Number.isFinite(centreElev)) {
          orientation.elevation = Number.isFinite(chaseElev)
            ? Math.max(centreElev, chaseElev)
            : centreElev;
        }
      }
      // Crane lift rides on top of the terrain-safe elevation: the old path
      // fed it into cinePose.elevation, which chase elevation always
      // overwrote, so crane shots never actually lifted.
      if (cine && Math.abs(cine.crane) > 1) {
        orientation.elevation = (Number.isFinite(orientation.elevation) ? orientation.elevation : 0) + cine.crane;
      }
    }
    if (cine) {
      ctx.cineTracePush({
        t: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
        pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : NaN,
        bearing: Number.isFinite(orientation.bearing) ? orientation.bearing : NaN,
        zoom: Number.isFinite(cineTargetZoom) ? cineTargetZoom : Number(ctx.map3d().getZoom?.()),
        elev: Number.isFinite(orientation.elevation) ? orientation.elevation : NaN,
        below: Number(cine.belowM) || 0,
        travel: Number(tourSubj?.travelWeight) || 0
      });
    }
    if (ease3D) ctx.map3d().easeTo({ center: [dest.lng, dest.lat], duration: duration3D, ...orientation });
    else {
      const reqZoom = ctx.map3d().getZoom();
      ctx.map3d().jumpTo({ center: [dest.lng, dest.lat], ...orientation });
      ctx.camProbeNote(chaseActive ? 'cc' : 'follow3d', {
        zoom: reqZoom,
        pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : null,
        bearing: Number.isFinite(orientation.bearing) ? orientation.bearing : null,
        elevation: Number.isFinite(orientation.elevation) ? orientation.elevation : null,
        centerLat: dest.lat, centerLng: dest.lng
      });
    }
    if (align3D && !(chaseActive && !force)) start3DFollowAlign(addr, ease3D ? Math.round(panDuration * 1000) + 60 : 60);
    // Subject-loss counter + recovery guard (diagnostics): measured after the
    // camera pose is applied. Whole-task frames deliberately centre the task,
    // not the pilot, so they never count. The guard uses hysteresis (engage
    // 60 px outside, release 20 px inside); while engaged the next tick drops
    // the chase/cine lead and snaps the gimbal centre, so a lost subject is
    // brought back instead of staying lost for the whole lag.
    if (cine && !fullTaskFrame) {
      const pos = ctx.cineSubjectScreenPos(lat, lon, alt);
      const nowW = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const inView = pos
        ? (!pos.behind && pos.x >= 0 && pos.x <= pos.w && pos.y >= 0 && pos.y <= pos.h)
        : null;
      ctx.cineNoteSubjectLoss(inView, nowW, {
        pitch: Number(ctx.map3d().getPitch?.()), zoom: Number(ctx.map3d().getZoom?.()),
        x: pos?.x, y: pos?.y, w: pos?.w, h: pos?.h, behind: !!pos?.behind,
      });
      if (pos) {
        const margin = Math.max(-pos.x, pos.x - pos.w, -pos.y, pos.y - pos.h);
        ctx.cineSubjectGuardOn = margin > (ctx.cineSubjectGuardOn ? -20 : 60);
        // Off-frame: widen for a few seconds - a pull-back shrinks the screen
        // offset proportionally, so it always re-frames, unlike a pitch guess.
        if (margin > 0) ctx.cineFrameWidenUntilMs = nowW + 4000;
        // Gentle pitch trim while the subject is above the frame: a high pitch
        // aims at the ground past it, so the top edge cuts it off. Steer the
        // pitch down at a watched rate (no sudden moves) and relax back inside.
        const abovePx = Math.max(0, -pos.y);
        const trimWant = abovePx > 0
          ? -Math.min(ctx.CINE_FRAME_TRIM_MAX_DEG(), 4 + (abovePx / Math.max(1, pos.h)) * 12)
          : 0;
        const dtT = Math.max(0, Math.min(0.5, (nowW - (ctx.cineFrameTrimAtMs || nowW)) / 1000));
        ctx.cineFrameTrimAtMs = nowW;
        const step = ctx.CINE_FRAME_TRIM_RATE_DEG_S() * dtT;
        ctx.cineFrameTrimDeg += Math.max(-step, Math.min(step, trimWant - ctx.cineFrameTrimDeg));
        if (Math.abs(ctx.cineFrameTrimDeg) < 0.05) ctx.cineFrameTrimDeg = 0;
      }
    }
  }
  return true;
}
function isFollowedMapMarker(marker) {
  if (!marker || ctx.replayActive()) return false;
  const addr = marker._data?.address;
  return !!addr && ctx.followedAddress() === addr;
}

export function initFollowCamera(c) {
  ctx = c;
}

export { followFramingRadiusM, followFramingZoom2D, followFramingZoom3D, activeFollowAddress, followChasePitchTarget, syncChaseTerrainPitch, smoothCameraAltitude, pointOutsideFollowBand, pauseFollowCentering, stop3DFollowAlign, align3DFollowedMarker, start3DFollowAlign, unclusterFollowedMarker, ensureFollowTrackSelected, focusFollowedOnMap, liveFollowExtrapMaxAgeMs, liveFollowTurnRateCap, resetLiveFollowSmooth, stepLiveFollowSmooth, liveFollowDisplayPos, ensureLiveFollowSmoothRaf, stopLiveFollowSmoothRaf, chaseCourseForMode, chaseLeadCameraCenter, centerOnFollowed, isFollowedMapMarker };
