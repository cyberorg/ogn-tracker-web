// Activity inference: AGL sampling and stationary checks, driving/walking/airborne
// classification and the stationary display freeze. Extracted from app.js Dec 21
// 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

function aglEnsureStationary(a) {
  if (!a?.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  if (ctx.isBircomAddress(a.address)) return false;
  const speed = a.speed;
  if (Number.isFinite(speed) && speed > ctx.AGL_STATIONARY_MAX_SPEED_KMH()) return false;
  // Device AGL present (Flymaster/OGN mAGL packets): live-sample evidence in
  // rebuild already classified it — fetching the track only adds load bursts.
  if (a.agl != null && Number.isFinite(Number(a.agl))) return a.__aglStationaryLive === true;
  const now = ctx.serverNow();
  const cached = ctx.aglStationaryCache().get(a.address);
  if (cached && now - cached.at < ctx.AGL_STATIONARY_CACHE_TTL_MS()) {
    if (cached.promise) return cached.stationary === true;
    return cached.stationary === true;
  }
  if (cached?.promise) return cached.stationary === true;

  const entry = { stationary: false, at: now, promise: null };
  ctx.aglStationaryCache().set(a.address, entry);
  const url = `ogn-proxy.php?track=1&id=${encodeURIComponent(a.address)}&window=${ctx.AGL_STATIONARY_WINDOW_S()}`;
  entry.promise = ctx.readTrackPayload(url, { cache: 'no-store' })
    .then(data => {
      const points = Array.isArray(data?.points) ? data.points : [];
      const selectedPoints = ctx.selectedTracks().get(a.address)?.points;
      const knownPoints = Array.isArray(selectedPoints) && selectedPoints.length ? selectedPoints : points;
      entry.stationary = ctx.aglStationaryFromPoints(knownPoints);
      entry.at = ctx.serverNow();
      entry.promise = null;
      ctx.refreshAglPopupsForAddress(a.address);
      ctx.scheduleRender();
      return entry.stationary;
    })
    .catch(() => {
      entry.promise = null;
      entry.at = ctx.serverNow();
      return false;
    });
  return false;
}
function aglMedian(values) {
  const nums = values.filter(v => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}
function aglActivityFromSamples(samples, groundM, nowMs = ctx.serverNow()) {
  if (!Array.isArray(samples)) return '';
  const valid = samples
    .filter(s => s && Number.isFinite(s.lat) && Number.isFinite(s.lon) && Number.isFinite(s.atMs))
    .slice()
    .sort((a, b) => a.atMs - b.atMs);
  if (valid.length < 2) return '';
  const newestSeen = valid[valid.length - 1];
  if (nowMs - newestSeen.atMs > ctx.AGL_STATIONARY_WINDOW_S() * 1000) return '';
  const recentSeen = valid.filter(s => newestSeen.atMs - s.atMs <= ctx.AGL_STATIONARY_WINDOW_S() * 1000);
  if (recentSeen.length < 2) return '';

  // A live poll can revisit the same APRS fix. Collapse repeat polls so they
  // do not count as independent history or skew the speed median.
  const recent = [];
  const seenSources = new Map();
  for (const s of recentSeen) {
    const key = Number.isFinite(s.sourceTs) ? `src:${s.sourceTs}` : `pos:${s.lat},${s.lon},${s.atMs}`;
    const prev = seenSources.get(key);
    if (prev) {
      const idx = recent.indexOf(prev);
      if (idx >= 0) recent.splice(idx, 1);
    }
    seenSources.set(key, s);
    recent.push(s);
  }
  if (recent.length < ctx.AGL_STATIONARY_MIN_POINTS()) {
    // Driving fast path: two distinct reported-speed fixes are enough when
    // they already read as a vehicle — saves a full fix cycle (~15-35 s on
    // Airtribune) before the van marker appears on fresh loads. All other
    // labels keep the 3-point gate.
    const fastSpeeds = recent.map(s => s.speed).filter(Number.isFinite);
    if (fastSpeeds.length >= 2) {
      const fastMedian = aglMedian(fastSpeeds);
      const fastClimb = aglMedian(recent.map(s => s.climb));
      const fastAlts = recent.map(s => s.alt).filter(Number.isFinite);
      const fastSpread = fastAlts.length > 1 ? Math.max(...fastAlts) - Math.min(...fastAlts) : null;
      const newestFast = recent[recent.length - 1];
      const fastAgl = newestFast.agl != null && Number.isFinite(Number(newestFast.agl)) ? Math.max(0, Number(newestFast.agl)) : groundM;
      const segM = ctx.distMeters(recent[0].lat, recent[0].lon, newestFast.lat, newestFast.lon);
      if (fastMedian != null && fastMedian >= 18 && Math.max(...fastSpeeds) >= ctx.AGL_DRIVE_PEAK_MIN_SPEED_KMH() &&
          Math.min(...fastSpeeds) >= ctx.AGL_WALK_MAX_SPEED_KMH() &&
          Number.isFinite(fastAgl) && fastAgl < ctx.AGL_WALK_MAX_AGL_M() &&
          (fastClimb == null || Math.abs(fastClimb) <= ctx.AGL_WALK_MAX_CLIMB_MPS()) &&
          (fastSpread == null || fastSpread <= ctx.AGL_WALK_ALT_SPREAD_M()) &&
          segM >= 100) return 'Driving';
    }
    return '';
  }

  const newest = recent[recent.length - 1];
  const hasLongSpan = newest.atMs - recent[0].atMs >= ctx.AGL_STATIONARY_MIN_SPAN_S() * 1000;
  // Prefer the newest fix's own reported AGL; fall back to the caller's DEM
  // estimate for track-derived samples that carry no device AGL. (Live
  // samples store agl:null when absent — Number(null) is 0, which would
  // silently pass every ground-level guard below.)
  const reportedAgl = newest.agl != null ? Number(newest.agl) : NaN;
  const currentAgl = Number.isFinite(reportedAgl) ? Math.max(0, reportedAgl) : groundM;
  const reportedSpeeds = recent.map(s => s.speed).filter(v => Number.isFinite(v));
  // Two distinct fixes with a reported speed are enough to infer activity.
  // Requiring a full 60s of polling made unselected aircraft stay blank while
  // selecting one loaded historical track points and filled the label at once.
  const hasReportedSpeedEvidence = reportedSpeeds.length >= 2;
  if (!hasLongSpan && !hasReportedSpeedEvidence) return '';

  let maxOffsetM = 0;
  for (const s of recent) maxOffsetM = Math.max(maxOffsetM, ctx.distMeters(s.lat, s.lon, newest.lat, newest.lon));
  if (hasLongSpan && maxOffsetM <= ctx.AGL_STATIONARY_JITTER_M()) return 'Stationary';

  const segmentSpeedPoints = [];
  let segVecX = 0, segVecY = 0, segVecN = 0;
  for (let i = 1; i < recent.length; i++) {
    const prev = recent[i - 1], cur = recent[i];
    const dt = (cur.atMs - prev.atMs) / 1000;
    if (!(dt > 0) || dt > ctx.AGL_STATIONARY_WINDOW_S()) continue;
    const meters = ctx.distMeters(prev.lat, prev.lon, cur.lat, cur.lon);
    if (Number.isFinite(meters)) {
      segmentSpeedPoints.push({ atMs: cur.atMs, kmh: meters / dt * 3.6 });
      if (meters >= 30) {
        const eastM = (cur.lon - prev.lon) * 111320 * Math.cos(cur.lat * Math.PI / 180);
        const northM = (cur.lat - prev.lat) * 111320;
        segVecX += eastM / meters; segVecY += northM / meters; segVecN++;
      }
    }
  }
  const straightR = segVecN ? Math.hypot(segVecX / segVecN, segVecY / segVecN) : 1;
  // Timestamped speed points drive both the median (as before) and the
  // Driving latch below: the median alone drops a crawling/stopped
  // driver into the Walking/Stationary bands.
  const speedPoints = hasReportedSpeedEvidence
    ? recent.filter(s => Number.isFinite(s.speed)).map(s => ({ atMs: s.atMs, kmh: s.speed }))
    : segmentSpeedPoints;
  const speedKmh = aglMedian(speedPoints.map(p => p.kmh));
  const climbMps = aglMedian(recent.map(s => s.climb));
  const alts = recent.map(s => s.alt).filter(v => Number.isFinite(v));
  const altSpreadM = alts.length ? Math.max(...alts) - Math.min(...alts) : null;

  const groundCalm = Number.isFinite(currentAgl) && currentAgl < ctx.AGL_WALK_MAX_AGL_M() &&
    (climbMps == null || Math.abs(climbMps) <= ctx.AGL_WALK_MAX_CLIMB_MPS()) &&
    (altSpreadM == null || altSpreadM <= ctx.AGL_WALK_ALT_SPREAD_M());
  // Driving latch: a fix at driving speed (>= peak min) still inside the
  // recent window keeps the label through a crawl or a stop shorter than
  // the stop hold (traffic light / jam); a longer stop is parked, and a
  // carrier that never drove (no such fix) is unaffected. The trailing
  // stop is measured from the last moving speed point to the newest fix.
  let lastMovingAtMs = null, lastDriveAtMs = null;
  for (const p of speedPoints) {
    if (p.kmh > ctx.AGL_STATIONARY_MAX_SPEED_KMH()) lastMovingAtMs = p.atMs;
    if (p.kmh >= ctx.AGL_DRIVE_PEAK_MIN_SPEED_KMH()) lastDriveAtMs = p.atMs;
  }
  const stopDurationS = lastMovingAtMs == null ? Infinity : (newest.atMs - lastMovingAtMs) / 1000;
  // Driving-specific calm: like groundCalm but altitude spread is tolerated
  // on a straight course (hill roads climb/descend with median climb ~0,
  // while a sledding pilot's spread comes with a steady sink that the
  // climb guard already rejects).
  const drivingCalm = Number.isFinite(currentAgl) && currentAgl < ctx.AGL_WALK_MAX_AGL_M() &&
    (climbMps == null || Math.abs(climbMps) <= ctx.AGL_WALK_MAX_CLIMB_MPS()) &&
    (altSpreadM == null || altSpreadM <= ctx.AGL_WALK_ALT_SPREAD_M() || straightR >= ctx.AGL_DRIVE_MIN_STRAIGHTNESS());
  if (drivingCalm && stopDurationS < ctx.AGL_DRIVE_STOP_HOLD_S() && (segVecN < 3 || straightR >= ctx.AGL_DRIVE_MIN_STRAIGHTNESS())) {
    // Median above the walking band at ground level is driving now; the
    // latch covers the median having fallen into the walking/stopped
    // bands while a driving-speed fix is still recent.
    if (speedKmh != null && speedKmh > ctx.AGL_WALK_MAX_SPEED_KMH()) return 'Driving';
    if (lastDriveAtMs != null && newest.atMs - lastDriveAtMs <= ctx.AGL_STATIONARY_WINDOW_S() * 1000) return 'Driving';
  }

  if (speedKmh != null && speedKmh > ctx.AGL_STATIONARY_MAX_SPEED_KMH() &&
      speedKmh <= ctx.AGL_WALK_MAX_SPEED_KMH() && groundCalm) return 'Walking';

  const airborneBySpeed = speedKmh != null && speedKmh >= ctx.AGL_AIRBORNE_MIN_SPEED_KMH();
  const airborneByAltitude = Number.isFinite(currentAgl) && currentAgl > ctx.AGL_AIRBORNE_MIN_AGL_M() &&
    ((climbMps != null && Math.abs(climbMps) >= ctx.AGL_AIRBORNE_MIN_CLIMB_MPS()) ||
      (altSpreadM != null && altSpreadM >= ctx.AGL_AIRBORNE_MIN_ALT_SPREAD_M()));
  return airborneBySpeed || airborneByAltitude ? 'Airborne' : '';
}
function rawAglFor(a) {
  if (!a) return null;
  const reported = Number(a.agl);
  if (a.agl != null && Number.isFinite(reported)) return Math.max(0, reported);
  if (!Number.isFinite(a.altitude) || !Number.isFinite(a.lon) || !Number.isFinite(a.lat)) return null;
  const ground = ctx.aglGroundElevation(a.lon, a.lat);
  return Number.isFinite(ground) ? Math.max(0, a.altitude - ground) : null;
}
function aglActivityFromLiveHistory(a) {
  if (!a?.address) return '';
  return aglActivityFromSamples(ctx.lastAglPosCache().get(a.address), rawAglFor(a), ctx.serverNow());
}
function aglActivityFromSelectedTrack(a) {
  const points = ctx.selectedTracks().get(a?.address)?.points;
  if (!Array.isArray(points) || !points.length) return '';
  const samples = points.map(p => ({
    lat: p[0], lon: p[1],
    alt: Number.isFinite(p[2]) ? p[2] : null,
    speed: null, climb: null,
    atMs: Number.isFinite(p[3]) ? p[3] * 1000 : null,
    sourceTs: Number.isFinite(p[3]) ? p[3] * 1000 : null
  }));
  return aglActivityFromSamples(samples, rawAglFor(a), ctx.serverNow());
}
const _inferredState = new Map(); // addr -> { state, sinceMs, cand, candSinceMs }
const INFER_DWELL_AIRBORNE_TO_GROUND_MS = 120000;
const INFER_DWELL_GROUND_TO_AIRBORNE_MS = 45000;
const INFER_DWELL_GROUND_MS = 45000;

function stabilizeInferredActivity(addr, candidate, nowMs) {
  if (!addr) return candidate || '';
  const now = Number.isFinite(nowMs) ? nowMs : (typeof ctx?.serverNow === 'function' ? ctx.serverNow() : Date.now());
  const cand = candidate || '';
  const prev = _inferredState.get(addr);
  if (!prev) {
    _inferredState.set(addr, { state: cand, sinceMs: now, cand: '', candSinceMs: 0 });
    return cand;
  }
  if (cand === prev.state) { prev.cand = ''; prev.candSinceMs = 0; prev.seenMs = now; return prev.state; }
  // Don't let a transient empty reading flip a known state instantly.
  if (cand === '' && prev.state) {
    if (!prev.cand || prev.cand !== cand) { prev.cand = cand; prev.candSinceMs = now; }
    if (now - prev.candSinceMs < INFER_DWELL_GROUND_MS) return prev.state;
    prev.state = ''; prev.sinceMs = now; prev.cand = ''; prev.candSinceMs = 0; prev.seenMs = now; return prev.state;
  }
  if (prev.cand !== cand) { prev.cand = cand; prev.candSinceMs = now; }
  const dwell = (prev.state === 'Airborne' && cand !== 'Airborne')
    ? INFER_DWELL_AIRBORNE_TO_GROUND_MS
    : (prev.state && prev.state !== 'Airborne' && cand === 'Airborne')
      ? INFER_DWELL_GROUND_TO_AIRBORNE_MS
      : INFER_DWELL_GROUND_MS;
  if (now - (prev.candSinceMs || now) >= dwell) {
    prev.state = cand; prev.sinceMs = now; prev.cand = ''; prev.candSinceMs = 0; prev.seenMs = now;
  } else {
    prev.seenMs = now;
  }
  return prev.state;
}

function inferActivityFor(a) {
  if (!a || ctx.getResolvedType(a) === 15) return '';
  // A latched Driving label (driver crawling or stopped at a light, with a
  // driving-speed fix still in the window) wins over the stationary
  // shortcut, whose speed<=1 + jitter test fires on the first stopped fix.
  const liveActivity = aglActivityFromLiveHistory(a);
  let raw = '';
  if (liveActivity === 'Driving') raw = 'Driving';
  else if (aircraftIsStationary(a)) {
    const trackActivity = aglActivityFromSelectedTrack(a);
    raw = trackActivity === 'Driving' ? 'Driving' : 'Stationary';
  } else if (liveActivity && liveActivity !== 'Stationary') raw = liveActivity;
  else {
    const trackActivity = aglActivityFromSelectedTrack(a);
    raw = (trackActivity && trackActivity !== 'Stationary') ? trackActivity : '';
  }
  const nowMs = typeof ctx?.serverNow === 'function' ? ctx.serverNow() : Date.now();
  // Opportunistic prune to keep map bounded.
  if (_inferredState.size > 2000) {
    for (const [k, v] of _inferredState) {
      if (!v || (nowMs - (v.seenMs || v.sinceMs || 0)) > 6 * 3600000) _inferredState.delete(k);
    }
  }
  return stabilizeInferredActivity(a.address, raw, nowMs);
}
function aircraftIsStationary(a) {
  if (!a?.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  const speed = a.speed;
  if (Number.isFinite(speed) && speed > ctx.AGL_STATIONARY_MAX_SPEED_KMH()) return false;
  if (a.__aglStationaryLive === true) return true;
  return aglEnsureStationary(a) === true;
}
function stationaryFreezeCandidate(samples) {
  if (!Array.isArray(samples) || samples.length < ctx.DISPLAY_FREEZE_MIN_SAMPLES()) return null;
  const latestAt = samples[samples.length - 1].atMs;
  let start = samples.length;
  while (start > 0) {
    const s = samples[start - 1];
    if (!Number.isFinite(s.atMs) || latestAt - s.atMs > ctx.DISPLAY_FREEZE_WINDOW_MS()) break;
    if (!Number.isFinite(s.speed) || s.speed > ctx.DISPLAY_FREEZE_MAX_SPEED_KMH()) break;
    start--;
  }
  const run = samples.slice(start);
  if (run.length < ctx.DISPLAY_FREEZE_MIN_SAMPLES()) return null;
  if (run[run.length - 1].atMs - run[0].atMs < ctx.DISPLAY_FREEZE_MIN_SPAN_MS()) return null;
  const medLat = aglMedian(run.map(s => s.lat));
  const medLon = aglMedian(run.map(s => s.lon));
  if (!Number.isFinite(medLat) || !Number.isFinite(medLon)) return null;
  for (const s of run) {
    if (ctx.distMeters(s.lat, s.lon, medLat, medLon) > ctx.DISPLAY_FREEZE_BOX_RADIUS_M()) return null;
  }
  return { lat: medLat, lon: medLon };
}
function stationaryDisplayPosFor(a) {
  if (!a?.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  const addr = a.address;
  let anchor = ctx.displayFreezeAnchor().get(addr) || null;
  if (anchor && ctx.distMeters(a.lat, a.lon, anchor.lat, anchor.lon) > ctx.DISPLAY_FREEZE_EXIT_RADIUS_M()) {
    ctx.displayFreezeAnchor().delete(addr);
    anchor = null;
  }
  const candidate = stationaryFreezeCandidate(ctx.displayFreezeSamples().get(addr) || []);
  if (candidate) {
    ctx.displayFreezeAnchor().set(addr, candidate);
    return candidate;
  }
  return anchor;
}
function collapseStationaryRunsForDisplay(points) {
  if (!Array.isArray(points) || points.length < ctx.DISPLAY_FREEZE_MIN_SAMPLES()) return points;
  const tsMs = p => {
    const t = Number(p?.[3]);
    if (!Number.isFinite(t) || t <= 0) return null;
    return t > 1e11 ? t : t * 1000;
  };
  const out = [];
  let collapsed = false;
  let i = 0;
  while (i < points.length) {
    const anchorPt = points[i];
    let j = i + 1;
    while (j < points.length && Number.isFinite(points[j][0]) && Number.isFinite(points[j][1]) &&
           Number.isFinite(anchorPt[0]) && Number.isFinite(anchorPt[1]) &&
           ctx.distMeters(anchorPt[0], anchorPt[1], points[j][0], points[j][1]) <= ctx.DISPLAY_FREEZE_EXIT_RADIUS_M()) j++;
    const t0 = tsMs(anchorPt), t1 = tsMs(points[j - 1]);
    if (j - i >= ctx.DISPLAY_FREEZE_MIN_SAMPLES() && t0 != null && t1 != null && t1 - t0 >= 120000) {
      const run = points.slice(i, j);
      const segSpeeds = [];
      for (let k = 1; k < run.length; k++) {
        const ta = tsMs(run[k - 1]), tb = tsMs(run[k]);
        if (ta == null || tb == null || !(tb > ta)) continue;
        segSpeeds.push(ctx.distMeters(run[k - 1][0], run[k - 1][1], run[k][0], run[k][1]) / ((tb - ta) / 1000) * 3.6);
      }
      const medSegSpeed = aglMedian(segSpeeds);
      const medLat = aglMedian(run.map(p => p[0]));
      const medLon = aglMedian(run.map(p => p[1]));
      const last = points[j - 1];
      if (Number.isFinite(medLat) && Number.isFinite(medLon) && Number.isFinite(medSegSpeed) && medSegSpeed <= 8) {
        out.push([medLat, medLon, last[2] ?? null, last[3] ?? null]);
        collapsed = true;
        i = j;
        continue;
      }
    }
    for (let k = i; k < j; k++) out.push(points[k]);
    i = j;
  }
  return collapsed ? out : points;
}

export function initActivity(c) {
  ctx = c;
}

export { aglEnsureStationary, aglMedian, aglActivityFromSamples, rawAglFor, aglActivityFromLiveHistory, aglActivityFromSelectedTrack, inferActivityFor, aircraftIsStationary, stationaryFreezeCandidate, stationaryDisplayPosFor, collapseStationaryRunsForDisplay };
