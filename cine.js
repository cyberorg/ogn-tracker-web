// Cinematic camera director: shot library, scoring, pacing, pose easing and
// the competition auto-subject tour (leaders first, gaggle drop-ins, manual
// subject with leader check-ins, whole-task establishing frame).
//
// Extracted from app.js (Dec 18 2026). The director owns only its own state;
// everything it needs from the app is injected through initCinematic(ctx) as
// live getters/functions (the comp.js pattern): map instance, replay state,
// aircraft/points, competition helpers and terrain sampling. It never touches
// the DOM, the selection or the follow target.

let ctx = {};
export function initCinematic(c) { ctx = c || {}; }

// Live bindings from the app, read through getters so they never go stale.
const replayOn = () => !!ctx.getReplayActive?.();
const replayPts = () => ctx.getReplayPoints?.() || [];
const liveAircraftList = () => ctx.getAircraft?.() || [];
const mapInstance = () => ctx.getMap3d?.() || null;

// Cinematic camera shot library — Hollywood soaring cinematography.
// The director layers offsets over the chase pose only; it never selects a track,
// shows a HUD or changes the follow target; FPV excluded.
const CINE_SHOTS = {
  // ESTABLISHING / ENVIRONMENTAL
  wide_establishing:  { label: 'Wide Establish', pitch: 28, orbit: 0, forwardM: 250, zoom: -2, belowM: 0, crane: 1.5 },
  ridge_reveal:       { label: 'Ridge Reveal',   pitch: 32, orbit: -15, forwardM: 180, zoom: -1, belowM: 0, crane: 0.8, reveal: true },
  valley_sweep:       { label: 'Valley Sweep',   pitch: 38, orbit: 90, forwardM: 120, zoom: -0.5, belowM: 0, dolly: 1.2 },
  cloud_street:       { label: 'Cloud Street',   pitch: 22, orbit: 0, forwardM: 300, zoom: -2.5, belowM: 0, crane: 2 },
  godseye:            { label: "God's Eye",      pitch: 10, orbit: 0, forwardM: 400, zoom: -3, belowM: 0, static: true },

  // INTIMATE / CHARACTER
  trail_classic:      { label: 'Trail Classic',  pitch: 55, orbit: 0, forwardM: 0, zoom: 0, belowM: 0 },
  trail_tight:        { label: 'Trail Tight',    pitch: 60, orbit: 0, forwardM: -30, zoom: 1.5, belowM: 0 },
  side_profile:       { label: 'Side Profile',   pitch: 45, orbit: -85, forwardM: -80, zoom: 1.2, belowM: 0 },
  hero_low:           { label: 'Hero Low',       pitch: 16, orbit: -30, forwardM: -20, zoom: 1.0, belowM: 70, lowAngle: true },
  over_shoulder:      { label: 'Over Shoulder',  pitch: 50, orbit: -110, forwardM: -40, zoom: 1, belowM: 0, dutch: -3 },
  lead_approach:      { label: 'Lead Approach',  pitch: 40, orbit: 160, forwardM: 60, zoom: 0.5, belowM: 0 },
  lead_reverse:       { label: 'Lead Reverse',   pitch: 38, orbit: 170, forwardM: 80, zoom: 0.3, belowM: 0, pullback: true },

  // DYNAMIC / ACTION
  orbit_thermal:      { label: 'Thermal Orbit',  pitch: 68, orbit: -35, forwardM: 0, zoom: 1.8, belowM: 0, loop: true, gaggleAware: true },
  orbit_tight:        { label: 'Tight Orbit',    pitch: 72, orbit: -40, forwardM: -10, zoom: 2.5, belowM: 0, loop: true, fast: true },
  orbit_wide:         { label: 'Wide Orbit',     pitch: 62, orbit: -20, forwardM: 40, zoom: 1, belowM: 0, loop: true, slow: true },
  thermal_entry:      { label: 'Thermal Entry',  pitch: 55, orbit: -10, forwardM: -20, zoom: 0.8, belowM: 0, pushIn: true },
  thermal_exit:       { label: 'Thermal Exit',   pitch: 48, orbit: 20, forwardM: 30, zoom: -0.5, belowM: 0, pullback: true, widen: true },
  ridge_hug:          { label: 'Ridge Hug',      pitch: 30, orbit: -80, forwardM: -50, zoom: 1.5, belowM: 50, lowAngle: true, terrainFollow: true },

  // DRAMATIC / STYLIZED
  below_glider:       { label: 'Below Glider',   pitch: 12, orbit: -25, forwardM: 0, zoom: 0.4, belowM: 90, lowAngle: true, inverted: true },
  silhouette:         { label: 'Silhouette',     pitch: 8, orbit: 180, forwardM: 50, zoom: 0.4, belowM: 120, backlit: true, goldenHour: true },
  dutch_tension:      { label: 'Dutch Tension',  pitch: 50, orbit: 45, forwardM: -30, zoom: 1.2, belowM: 0, dutch: 12 },
  vertigo_dolly:      { label: 'Vertigo Dolly',  pitch: 52, orbit: 0, forwardM: 0, zoom: 0, belowM: 0, dollyZoom: true },
  crash_zoom:         { label: 'Crash Zoom',     pitch: 58, orbit: 0, forwardM: -40, zoom: 3, belowM: 0, snapZoom: true },
  whip_pan:           { label: 'Whip Pan',       pitch: 45, orbit: 90, forwardM: 0, zoom: 0.5, belowM: 0, fastPan: true },

  // GAGGLE / FORMATION
  gaggle_wide:        { label: 'Gaggle Wide',    pitch: 40, orbit: 0, forwardM: 200, zoom: -1, belowM: 0, crane: 1, formation: true },
  gaggle_tight:       { label: 'Gaggle Tight',   pitch: 50, orbit: -15, forwardM: 50, zoom: 1.5, belowM: 0, formation: true },
  gaggle_lead:        { label: 'Gaggle Lead',    pitch: 42, orbit: 165, forwardM: 80, zoom: 0.3, belowM: 0, formation: true },
  gaggle_side:        { label: 'Gaggle Side',    pitch: 44, orbit: -90, forwardM: -60, zoom: 1.2, belowM: 0, formation: true },

  // LANDING / FINALE
  landing_approach:   { label: 'Landing Approach', pitch: 20, orbit: 170, forwardM: 60, zoom: 0.8, belowM: 0, descent: true },
  flare_close:        { label: 'Flare Close',    pitch: 10, orbit: -10, forwardM: -10, zoom: 2.5, belowM: 30, lowAngle: true, slow: true },
  touchdown:          { label: 'Touchdown',      pitch: 5, orbit: 0, forwardM: 0, zoom: 3, belowM: 10, lowAngle: true, static: true },
  victory_orbit:      { label: 'Victory Orbit',  pitch: 60, orbit: -45, forwardM: 20, zoom: 1.5, belowM: 0, loop: true, crane: 0.5, celebration: true },

  // INTIMATE DETAILS
  wing_tip:           { label: 'Wing Tip',       pitch: 50, orbit: -95, forwardM: -5, zoom: 3.5, belowM: 0, macro: true },
  pilot_pov:          { label: 'Pilot POV',      pitch: 48, orbit: -100, forwardM: -15, zoom: 2.8, belowM: 0, pov: true },
  instrument:         { label: 'Instrument',     pitch: 55, orbit: -5, forwardM: -20, zoom: 4, belowM: 0, macro: true },
  cloud_base:         { label: 'Cloud Base',     pitch: -5, orbit: 0, forwardM: 20, zoom: 2, belowM: 300, inverted: true, cloudBase: true },
  sun_burst:          { label: 'Sun Burst',      pitch: 15, orbit: 180, forwardM: 30, zoom: 1.5, belowM: 150, backlit: true, flare: true },
};

const CINE_SHOT_IDS = Object.keys(CINE_SHOTS);
const CINE_POSE_KEYS = ['orbit', 'pitch', 'forwardM', 'zoom', 'roll', 'dutch', 'elevation', 'crane'];
const CINE_MIN_SHOT_MS = 8000;       // paced-time minimum before a shot may switch
const CINE_SCORE_INTERVAL_MS = 1000; // director re-scores at most this often
const CINE_BLEND_TAU_S = 1.8;        // pose easing time constant (paced clock)
// Continuous camera: a slow sway/breathing layer rides on top of every shot so
// the camera never comes to rest. Incommensurate periods keep a simultaneous
// standstill rare, and both sines start at zero so entering cinematic never pops.
const CINE_DRIFT_ORBIT_DEG = 7;      // orbit sway amplitude (deg)
const CINE_DRIFT_ORBIT_SEC = 37;     // ...period
const CINE_DRIFT_ZOOM = 0.35;        // dolly breathing amplitude (zoom units)
const CINE_DRIFT_ZOOM_SEC = 29;      // ...period
const CINE_LOOP_SEC = 38;            // one full orbit loop
const CINE_BANK_GAIN = 1.1;          // deg of camera roll per deg/s of turn rate
const CINE_BANK_MAX_DEG = 14;
const CINE_DOLLY_ZOOM_GAIN = 0.008;  // vertigo effect strength
// Framing guards: the dolly is a delta from the zoom the user framed with.
// Bound it so every shot still shows the subject, and stay out of the globe
// blend where 3D markers/models stop rendering. Wide framing is allowed for
// artistic effect but is kept brief by the dwell budget below.
const CINE_ZOOM_DELTA_MIN = -2.2;
const CINE_ZOOM_DELTA_MAX = 3;
const CINE_ZOOM_ABS_MIN = 7;
const CINE_ZOOM_ABS_MAX = 17.5;
// Wide framing is punctuation, not a home: after this long of a wide pose the
// director eases back in (whole-task frames are exempt).
const CINE_WIDE_ZOOM = 10;
const CINE_WIDE_MAX_MS = 10000;
const CINE_PULL_IN_DELTA = -0.8;
// MapLibre can never look above the horizon, so a below-the-subject shot only
// reads with a near-horizontal axis and a vertical offset that fits inside the
// vertical FOV. Otherwise the eye hugs the ground and the subject is off-screen.
const CINE_LOW_SHOT_PITCH = 76;
const CINE_SUBJECT_SAFE_DEG = 16;
// Auto-subject tour (competitions): leaders first, drop-ins on other gaggles,
// a manual selection owning the main subject (with leader check-ins) and an
// occasional whole-task establishing frame. Timers run on the paced clock.
const CINE_TOUR_PRIMARY_MS = 55000;        // leader segment length
const CINE_TOUR_VISIT_MS = 28000;          // other-gaggle drop-in length
const CINE_TOUR_MANUAL_CHECKIN_MS = 22000; // leader check-in while manual
const CINE_TOUR_MANUAL_PERIOD_MS = 110000; // check in this often during manual
const CINE_TOUR_PAN_MS = 4200;             // max glide between subjects
const CINE_TOUR_GROUP_RADIUS_M = 1800;     // gaggle clustering
const CINE_TOUR_GROUP_ALT_M = 450;
const CINE_TOUR_GROUP_TTL_MS = 5000;
const CINE_TOUR_FULLTASK_EVERY_MS = 240000; // whole-task frame this often
const CINE_TOUR_FULLTASK_MS = 12000;        // ...for this long
const CINE_TOUR_FULLTASK_PAD = 1.15;        // framing pad on the task bounds
const CINE_TOUR_STILL_M = 60;              // a subject moving less than this...
const CINE_TOUR_STILL_MS = 15000;          // ...for this long counts as parked
const CINE_TOUR_STUCK_MS = 120000;         // parked subjects are skipped this long
const CINE_TERRAIN_GRACE_MS = 20000;       // change shots anyway after this DEM wait

let cineShot = 'trail_classic';     // current shot id
let cineAuto = true;                // auto director; manual pin turns it off
let cineShotSinceMs = 0;
let cineNextScoreMs = 0;            // throttle for director scoring
let cinePose = { orbit: 0, pitch: 55, forwardM: 0, roll: 0, zoom: 0, dutch: 0, elevation: 0, belowM: 0, gaggle: null, crane: 0 };
let cineLastTickMs = 0;             // paced clock of the last director tick
let cinePacedMs = 0;                // monotonic paced clock (wall time / output frames)
let cineLastWallMs = 0;
let cineFramePaced = false;         // video capture: advance per output frame, not wall time
let cineLoopOrbit = null;           // unwrapped orbit angle while the orbit shot loops
let cineTurnRateDegS = null;        // smoothed turn rate from the chase heading
let cinePrevCourseDeg = null;
let cinePrevCourseMs = 0;
let cineGaggle = { n: 0, lat: null, lon: null, atMs: 0 };
let cineTerrainOk = true;           // DEM loaded under the subject/corridor
let cineTerrainCheckAtMs = 0;
let cineTerrainBlockedSinceMs = 0;  // first tick the DEM gate blocked a shot change
let cineShotHistory = [];           // recent shot sequence for narrative variety
let cineNarrativePhase = 'opening'; // opening, development, climax, resolution
let cinePhaseTimer = 0;
let cineSunBearingCached = null;    // cached sun bearing for lighting-aware composition
let cineSunCheckAtMs = 0;
let cineLastRidgeRevealMs = 0;      // throttle ridge reveals
let cineVertigoActive = false;      // vertigo dolly zoom state
let cineVertigoBaseForward = 0;
let cineWideShot = null;            // wide-dwell budget is per shot
let cineWideSinceMs = 0;
let cineWideSpent = false;
// Tour state: current subject segment, glide between subjects, gaggle cache.
let cineTour = { addr: null, kind: 'leader', segKey: '', sinceMs: 0, pan: null, pos: null, nextCheckinMs: 0,
  lastFullTaskMs: 0, lastVisitAddr: null, groupsAtMs: 0, groups: [], fitZoom: null,
  leaderAddr: '', leaderAtMs: 0, still: null };
let cineTourOrder = { atMs: -Infinity, replay: false, list: [] };

// Director clock: replay time while replaying (so exports are deterministic),
// wall time live (epoch ms so sun position / lighting math stays valid).
function cineNowMs() {
  return replayOn() && Number.isFinite(ctx.getReplayTsMs?.()) ? ctx.getReplayTsMs() : Date.now();
}

// Nearby traffic for the thermal orbit: count + centroid of aircraft within
// 2.5 km and 500 m of the subject's altitude. Cached for 2 s of director time.
function cineNearbyTraffic(lat, lon, altM, nowMs) {
  if (cineGaggle.atMs && nowMs - cineGaggle.atMs < 2000 && cineGaggle.lat != null) return cineGaggle;
  let n = 0, sumLat = 0, sumLon = 0;
  const consider = (aLat, aLon, aAlt) => {
    if (!Number.isFinite(aLat) || !Number.isFinite(aLon)) return;
    if (Math.abs(aLat - lat) > 0.03) return;
    if (Number.isFinite(altM) && Number.isFinite(aAlt) && Math.abs(aAlt - altM) > 500) return;
    const d = ctx.distMeters?.(lat, lon, aLat, aLon);
    if (!(d >= 80 && d <= 2500)) return;
    n++; sumLat += aLat; sumLon += aLon;
  };
  if (replayOn()) {
    for (const p of replayPts()) consider(p.lat, p.lon, Number(p.alt));
  } else {
    for (const a of liveAircraftList()) consider(a.lat, a.lon, a.altitude);
  }
  cineGaggle = n
    ? { n, lat: sumLat / n, lon: sumLon / n, atMs: nowMs }
    : { n: 0, lat: null, lon: null, atMs: nowMs };
  return cineGaggle;
}

// ---------------------------------------------------------------------------
// Auto-subject tour for competitions. Resolves who the director films when
// nothing is followed: leader first, drop-ins on other gaggles, a manual
// selection as the main subject (leaders still get check-ins), and a periodic
// whole-task frame. Subject changes glide (position interpolates) and never
// touch follow/selection state.
// ---------------------------------------------------------------------------
function cineManualSubjectAddress() {
  const sel = ctx.getSelectedTracks?.();
  const auto = ctx.getAutoSelectedTracks?.();
  if (!sel || !auto) return null;
  for (const addr of sel.keys()) {
    if (!auto.has(addr)) return addr;
  }
  return null;
}

// Ordered subject addresses, standings first. Cached for 1 s; positions are
// re-read per tick so the camera stays smooth.
function cineTourOrderedAddresses(nowMs) {
  if (nowMs - cineTourOrder.atMs < 1000 && cineTourOrder.replay === replayOn()) return cineTourOrder.list;
  const list = [];
  const seen = new Set();
  if (replayOn()) {
    const rank = new Map();
    try {
      (ctx.competitionTopAddresses?.(80) || []).forEach((a, i) => {
        const k = String(ctx.canonicalAddress?.(a) || a).toLowerCase();
        if (k) rank.set(k, i);
      });
    } catch (_) {}
    const scored = [];
    for (const p of replayPts() || []) {
      if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || p.noFix) continue;
      if (Number(p.aircraftType) === 15) continue; // never film ground stations
      const k = String(ctx.canonicalAddress?.(p.id) || p.id).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      scored.push({ id: p.id, r: rank.has(k) ? rank.get(k) : 1e6 });
    }
    scored.sort((a, b) => a.r - b.r);
    for (const s of scored) list.push(s.id);
  } else {
    let ranked = [];
    try { ranked = ctx.competitionTourAddresses?.(80) || ctx.competitionTopAddresses?.(80) || []; } catch (_) {}
    // Only film aircraft the map is actually showing: a subject hidden by the
    // type/search filters framed an empty screen.
    const shown = new Set((ctx.getFilteredAircraft?.() || []).map(a => String(a?.address || '').toLowerCase()).filter(Boolean));
    for (const a of ranked) {
      const live = ctx.findAircraftByAddress?.(a);
      if (!live) continue;
      if (shown.size && !shown.has(String(live.address || '').toLowerCase())) continue;
      const k = String(ctx.canonicalAddress?.(a) || a).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      list.push(a);
    }
  }
  cineTourOrder = { atMs: nowMs, replay: replayOn(), list };
  return list;
}

// One subject snapshot: position, course, and the fields the director scores.
function cineSubjectForAddress(addr) {
  if (addr == null) return null;
  if (replayOn()) {
    const p = (replayPts() || []).find(x => x && x.id === addr);
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
    return {
      addr: p.id, lat: p.lat, lon: p.lon, alt: Number(p.alt), course: Number(p.course),
      speedKmh: Number(p.speed) * 3.6, climbMps: Number(p.climb), subject: p
    };
  }
  const a = ctx.findAircraftByAddress?.(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  return {
    addr: a.address, lat: a.lat, lon: a.lon, alt: Number(a.altitude), course: Number(a.course),
    speedKmh: Number(a.speed), climbMps: Number(a.climb), subject: a
  };
}

function cineTourCandidates(nowMs) {
  const out = [];
  for (const addr of cineTourOrderedAddresses(nowMs)) {
    const c = cineSubjectForAddress(addr);
    if (c) out.push(c);
  }
  return out;
}

// Greedy distance clustering in standings order: the first member of each
// group is its best-ranked pilot.
function cineTourGroups(cands, nowMs) {
  if (cineTour.groups.length && nowMs - cineTour.groupsAtMs < CINE_TOUR_GROUP_TTL_MS) return cineTour.groups;
  cineTour.groupsAtMs = nowMs;
  const groups = [];
  const used = new Set();
  for (const c of cands) {
    if (used.has(c.addr)) continue;
    used.add(c.addr);
    const g = { members: [c], lat: c.lat, lon: c.lon, alt: c.alt, climb: Number(c.climbMps) || 0 };
    for (const o of cands) {
      if (used.has(o.addr)) continue;
      if (ctx.distMeters?.(c.lat, c.lon, o.lat, o.lon) > CINE_TOUR_GROUP_RADIUS_M) continue;
      if (Number.isFinite(g.alt) && Number.isFinite(o.alt) && Math.abs(o.alt - g.alt) > CINE_TOUR_GROUP_ALT_M) continue;
      used.add(o.addr);
      const n = g.members.length;
      g.lat = (g.lat * n + o.lat) / (n + 1);
      g.lon = (g.lon * n + o.lon) / (n + 1);
      if (Number.isFinite(o.alt)) g.alt = Number.isFinite(g.alt) ? (g.alt * n + o.alt) / (n + 1) : o.alt;
      g.climb += Number(o.climbMps) || 0;
      g.members.push(o);
    }
    g.rep = g.members[0];
    g.score = g.members.length * 2 + Math.max(0, g.climb);
    groups.push(g);
  }
  cineTour.groups = groups;
  return groups;
}

// The leader slot must be a pilot still flying: a landed or goal finisher stays
// on top of the standings but should hand the camera to the next active pilot.
// Signals: device status, sustained sub-5 km/h speed, and the shared stationary
// inference (all cheap when the aircraft is moving).
let cineDownSince = new Map();
let cineDownCache = new Map();
let cineStuckUntil = new Map(); // addr -> paced ms until which a stagnant subject is skipped
// Participant-record landed verdict for the manual subject, throttled: the
// lookup scans the competition roster, far too heavy for every camera tick.
let cineManualLandedCache = { addr: '', atMs: 0, landed: false };
function cineManualRecordLanded(addr, nowMs) {
  if (!addr || typeof ctx.competitionPilotLanded !== 'function') return false;
  const c = cineManualLandedCache;
  if (c.addr === addr && nowMs - c.atMs < 2000) return c.landed;
  const landed = !!ctx.competitionPilotLanded(addr);
  cineManualLandedCache = { addr, atMs: nowMs, landed };
  return landed;
}
function cineTourIsDown(c, nowMs) {
  if (!c) return true;
  if (replayOn()) {
    const spd = Number(c.speedKmh);
    if (!Number.isFinite(spd)) return false;
    return spd < 5 && !(Number(c.climbMps) > 0.3);
  }
  const a = c.subject;
  if (!a) return false;
  // A subject that barely moved for a while is parked for tour purposes even
  // when its status/speed heuristics never say landed.
  const stuckUntil = cineStuckUntil.get(c.addr);
  if (stuckUntil && nowMs < stuckUntil) return true;
  const hit = cineDownCache.get(c.addr);
  if (hit && nowMs - hit.atMs < 30000) return hit.down;
  let down = false;
  try { if (ctx.getDisplayStatus?.(a) === 'Landed well') down = true; } catch (_) {}
  const spd = Number(a.speed);
  if (!down && Number.isFinite(spd) && spd < 5) {
    const since = cineDownSince.get(c.addr) ?? nowMs;
    cineDownSince.set(c.addr, since);
    if (nowMs - since > 30000) down = true;
  } else if (Number.isFinite(spd) && spd >= 5) {
    cineDownSince.delete(c.addr);
  }
  if (!down) {
    try { if (ctx.inferActivityFor?.(a) === 'Stationary') down = true; } catch (_) {}
  }
  cineDownCache.set(c.addr, { atMs: nowMs, down });
  if (cineDownCache.size > 200) {
    for (const [k, v] of cineDownCache) if (nowMs - v.atMs > 120000) cineDownCache.delete(k);
  }
  if (cineStuckUntil.size > 200) {
    for (const [k, v] of cineStuckUntil) if (v < nowMs) cineStuckUntil.delete(k);
  }
  return down;
}

function cineTourPickVisit(cands, leaderAddr, nowMs) {
  const groups = cineTourGroups(cands, nowMs);
  let best = null;
  let bestGroup = null;
  for (const g of groups) {
    if (!g.rep || g.rep.addr === leaderAddr) continue;
    if (cineTourIsDown(g.rep, nowMs)) continue;
    // Prefer variety: skip the previous visit unless it is the only gaggle.
    if (g.rep.addr === cineTour.lastVisitAddr && groups.length > 2) continue;
    if (!bestGroup || g.score > bestGroup.score) { best = g.rep; bestGroup = g; }
  }
  return best;
}

// Zoom that frames the whole active task in the current viewport (pitch 30).
function cineTaskFitZoom() {
  const b = ctx.activeTaskBounds?.();
  if (!b || ![b.south, b.west, b.north, b.east].every(Number.isFinite)) return null;
  const { width, height } = ctx.s3dViewportSize?.();
  if (!(width > 0) || !(height > 0)) return null;
  const midLat = (b.south + b.north) / 2;
  const spanN = Math.max(500, (b.north - b.south) * 111320);
  const spanE = Math.max(500, (b.east - b.west) * 111320 * Math.max(0.05, Math.cos(midLat * Math.PI / 180)));
  let fovDeg = 36.87;
  try {
    const f = mapInstance()?.getVerticalFieldOfView?.();
    if (Number.isFinite(f) && f > 0) fovDeg = f;
  } catch (_) {}
  const halfFov = (fovDeg / 2) * Math.PI / 180;
  const axis = (90 - 30) * Math.PI / 180; // the full-task shot uses pitch 30
  const corridorK = 1 / Math.tan(axis - halfFov) - 1 / Math.tan(axis + halfFov);
  const distPx = (0.5 / Math.tan(halfFov)) * height;
  const mppNeeded = Math.max(
    spanE / width,
    spanN / Math.max(1, distPx * Math.cos(30 * Math.PI / 180) * corridorK)
  );
  const mpp = mppNeeded * CINE_TOUR_FULLTASK_PAD;
  const z = Math.log2(40075016.686 * Math.max(0.05, Math.cos(midLat * Math.PI / 180)) / (512 * mpp));
  return Math.max(6, Math.min(15, z));
}

// Resolve the tour subject for this tick; null outside competitions.
export function cineTourSubject(nowMs = cinePacedMs) {
  const cands = cineTourCandidates(nowMs);
  if (!cands.length) { cineTour.addr = null; cineTour.pan = null; return null; }
  const st = cineTour;
  // Leader = first ranked pilot still flying (re-checked every 2 s: a landed
  // leader hands over to the next in the ranking).
  if (nowMs - (st.leaderAtMs || 0) >= 2000 || !st.leaderAddr ||
      !cands.some(c => c.addr === st.leaderAddr)) {
    st.leaderAtMs = nowMs;
    st.leaderAddr = '';
    // Scan the whole ranking: a big goal-finisher stack can put the first
    // airborne pilot well past the top handful.
    for (const c of cands) {
      if (!cineTourIsDown(c, nowMs)) { st.leaderAddr = c.addr; break; }
    }
  }
  const leader = (st.leaderAddr && cands.find(c => c.addr === st.leaderAddr)) || cands[0];
  const manualAddr = cineManualSubjectAddress();
  let manualCand = manualAddr ? cineSubjectForAddress(manualAddr) : null;
  // A landed manual selection stops owning the camera: the tour moves on to
  // airborne pilots instead of pinning a pilot who just landed.
  // ...including the participant record (a parked pilot can keep a fast
  // last packet and a noisy speed from the feeder for a long time).
  if (manualCand && (cineTourIsDown(manualCand, nowMs) || cineManualRecordLanded(manualCand.addr, nowMs))) manualCand = null;
  const elapsed = nowMs - (st.sinceMs || 0);

  let wantAddr = st.addr || leader.addr;
  let kind = st.kind || 'leader';
  if (manualCand) {
    if (kind === 'checkin') {
      if (elapsed >= CINE_TOUR_MANUAL_CHECKIN_MS) {
        wantAddr = manualCand.addr; kind = 'manual';
        st.nextCheckinMs = nowMs + CINE_TOUR_MANUAL_PERIOD_MS;
      }
    } else if (nowMs >= (st.nextCheckinMs || 0) && leader.addr !== manualCand.addr) {
      wantAddr = leader.addr; kind = 'checkin';
    } else {
      wantAddr = manualCand.addr; kind = 'manual';
      if (!st.nextCheckinMs) st.nextCheckinMs = nowMs + CINE_TOUR_MANUAL_PERIOD_MS;
    }
  } else if (kind === 'manual' || kind === 'checkin') {
    wantAddr = leader.addr; kind = 'leader';
  } else if (kind === 'fulltask') {
    if (elapsed >= CINE_TOUR_FULLTASK_MS) { st.lastFullTaskMs = nowMs; wantAddr = leader.addr; kind = 'leader'; }
  } else if (nowMs - (st.lastFullTaskMs || 0) >= CINE_TOUR_FULLTASK_EVERY_MS && cands.length > 2) {
    wantAddr = leader.addr; kind = 'fulltask';
  } else if (kind === 'visit') {
    // Cut the visit short when the visited pilot is down (not `target`: it is
    // declared after this chain).
    const cur = cineSubjectForAddress(st.addr);
    if (elapsed >= CINE_TOUR_VISIT_MS || cineTourIsDown(cur, nowMs)) { wantAddr = leader.addr; kind = 'leader'; }
  } else {
    // Leader/other segment: hand over promptly when the current subject is
    // down, otherwise rotate to a gaggle visit after the primary segment.
    const curDown = cineTourIsDown(cineSubjectForAddress(st.addr), nowMs);
    if (curDown) { wantAddr = leader.addr; kind = 'leader'; }
    else if (elapsed >= CINE_TOUR_PRIMARY_MS) {
      const visit = cineTourPickVisit(cands, leader.addr, nowMs);
      if (visit) { wantAddr = visit.addr; kind = 'visit'; st.lastVisitAddr = visit.addr; }
    }
  }

  let target = cineSubjectForAddress(wantAddr) || leader;
  if (kind === 'visit' && target.addr === leader.addr) kind = 'leader';
  // Stagnant subject: if the framed pilot barely moves for 15 s (parked, with
  // no reliable landed status from the feeder), suppress it for 2 min so the
  // next pick rotates on instead of holding one frozen view for a segment.
  // Live only: replay slice positions refresh once per minute, so an
  // unchanged replay position is not evidence of a parked pilot.
  if (!replayOn() && st.addr && target.addr === st.addr && ctx.distMeters) {
    const moved = st.still ? ctx.distMeters(st.still.lat, st.still.lon, target.lat, target.lon) : Infinity;
    if (!st.still || moved > CINE_TOUR_STILL_M || nowMs - st.still.atMs > 60000) {
      st.still = { lat: target.lat, lon: target.lon, atMs: nowMs };
    } else if (nowMs - st.still.atMs >= CINE_TOUR_STILL_MS) {
      cineStuckUntil.set(target.addr, nowMs + CINE_TOUR_STUCK_MS);
      st.still = null;
    }
  } else {
    st.still = null;
  }
  // Glide whenever the framed position is about to jump: a new subject, or
  // entering/leaving the whole-task frame (same subject address, far centre).
  const fullTaskFlip = (kind === 'fulltask') !== (st.kind === 'fulltask');
  if (target.addr !== st.addr || fullTaskFlip) {
    const from = st.pos || { lat: target.lat, lon: target.lon, alt: target.alt, course: target.course };
    const d = fullTaskFlip ? Infinity : (ctx.distMeters?.(from.lat, from.lon, target.lat, target.lon) || 0);
    st.pan = { from, startMs: nowMs, durMs: Math.max(1800, Math.min(CINE_TOUR_PAN_MS, 1500 + d / 3)) };
    st.addr = target.addr;
  }
  // A segment is (kind, subject): a kind change on the same subject (e.g. the
  // leader check-in while a manual subject is pinned) must restart its timer.
  const segKey = `${kind}|${target.addr}`;
  if (segKey !== st.segKey) {
    st.segKey = segKey;
    st.sinceMs = nowMs;
  }
  st.kind = kind;

  // Whole-task establishing frame: aim at the task bounds centre.
  let tLat = target.lat, tLon = target.lon, tAlt = target.alt, fitZoom = null;
  if (kind === 'fulltask') {
    const b = ctx.activeTaskBounds?.();
    if (b && [b.south, b.west, b.north, b.east].every(Number.isFinite)) {
      tLat = (b.south + b.north) / 2;
      tLon = (b.west + b.east) / 2;
      if (!Number.isFinite(st.fitZoom)) st.fitZoom = cineTaskFitZoom();
      fitZoom = st.fitZoom;
    }
  } else {
    st.fitZoom = null;
  }

  // Glide between subjects: interpolate the framed position (and course).
  let lat = tLat, lon = tLon, alt = tAlt, course = target.course;
  let traveling = false;
  let travelWeight = 0;
  if (st.pan) {
    const t = Math.max(0, Math.min(1, (nowMs - st.pan.startMs) / st.pan.durMs));
    const e = t * t * (3 - 2 * t);
    lat = st.pan.from.lat + (tLat - st.pan.from.lat) * e;
    lon = ctx.s3dWrapLon?.(st.pan.from.lon + ((((tLon - st.pan.from.lon) + 540) % 360) - 180) * e);
    alt = (Number.isFinite(st.pan.from.alt) && Number.isFinite(tAlt))
      ? st.pan.from.alt + (tAlt - st.pan.from.alt) * e
      : tAlt;
    if (Number.isFinite(st.pan.from.course) && Number.isFinite(target.course)) {
      const d = ((target.course - st.pan.from.course + 540) % 360) - 180;
      course = st.pan.from.course + d * e;
    }
    traveling = t < 1;
    // Fade the travel pose out over the tail of the glide: cutting it off in
    // one tick stepped the pitch/zoom/orbit targets right as the camera came
    // to rest (the visible stutter at the end of a scene).
    const fade = Math.max(0, Math.min(1, (t - 0.65) / 0.35));
    travelWeight = 1 - fade * fade * (3 - 2 * fade);
    if (!traveling) st.pan = null;
  }
  // Replay field positions refresh once per slice minute: ease the emitted
  // position toward the new one so the camera glides instead of stepping.
  if (replayOn() && !st.pan) {
    const dtMs = Math.max(1, Math.min(200, nowMs - (st.posAtMs || nowMs)));
    const k2 = 1 - Math.exp(-dtMs / 1200);
    lat = st.pos ? st.pos.lat + (lat - st.pos.lat) * k2 : lat;
    lon = st.pos ? st.pos.lon + (lon - st.pos.lon) * k2 : lon;
    if (Number.isFinite(st.pos?.alt) && Number.isFinite(alt)) alt = st.pos.alt + (alt - st.pos.alt) * k2;
  }
  st.posAtMs = nowMs;
  if (!Number.isFinite(course)) course = Number.isFinite(st.pos?.course) ? st.pos.course : null;
  if (!Number.isFinite(course) && st.pan) course = ctx.bearingDeg?.(st.pan.from.lat, st.pan.from.lon, tLat, tLon);

  st.pos = { lat, lon, alt, course };
  return {
    addr: target.addr, lat, lon, alt, course,
    speedKmh: target.speedKmh, climbMps: target.climbMps,
    subject: target.subject, kind, traveling, travelWeight, fitZoom
  };
}

// A cinematic shot may only be entered when the DEM under the subject and the
// corridor ahead is loaded: chase rides the terrain, and switching to a pose
// over unloaded tiles shows a missing/flat surface until the tiles arrive.
// Querying also primes MapLibre's DEM tile loading for that corridor.
export function cineTerrainReady(lat, lon, headingDeg) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return true;
  if (ctx.rawTerrainMaxM?.(lon, lat) == null) return false;
  if (Number.isFinite(headingDeg)) {
    for (const dM of [500, 1500]) {
      const pt = ctx.stationRangePointKm?.(lat, lon, headingDeg, dM / 1000);
      if (pt && ctx.rawTerrainMaxM?.(pt[1], pt[0]) == null) return false;
    }
  }
  return true;
}

// Sun position for lighting-aware composition (rough approximation, good enough
// for cinematography). Returns bearing degrees (0=N, 90=E) of the sun.
function cineSunBearing(lat, lon, timeMs) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(timeMs)) return null;
  const d = new Date(timeMs);
  const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
  const decl = -23.44 * Math.cos((360/365) * (dayOfYear + 10) * Math.PI/180) * Math.PI/180;
  const utcHour = d.getUTCHours() + d.getUTCMinutes()/60 + d.getUTCSeconds()/3600;
  const hourAngle = (utcHour - 12) * 15 * Math.PI/180 + lon * Math.PI/180;
  const latRad = lat * Math.PI/180;
  const elev = Math.asin(Math.sin(latRad)*Math.sin(decl) + Math.cos(latRad)*Math.cos(decl)*Math.cos(hourAngle));
  if (elev <= 0) return null; // sun below horizon
  const az = Math.atan2(
    -Math.sin(hourAngle),
    Math.tan(decl)*Math.cos(latRad) - Math.sin(latRad)*Math.cos(hourAngle)
  );
  return ((az * 180/Math.PI) % 360 + 360) % 360;
}

// Ridge detection ahead: returns {detected: true, bearing, distanceM, heightM}
// when a significant ridge is ahead along the current heading.
function cineDetectRidgeAhead(lat, lon, headingDeg, speedKmh) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(headingDeg)) return null;
  const lookAheadM = Math.max(800, speedKmh * 100); // scale with speed
  for (const dM of [500, 1200, 2000, lookAheadM]) {
    const pt = ctx.stationRangePointKm?.(lat, lon, headingDeg, dM / 1000);
    if (!pt) continue;
    const floor = ctx.rawTerrainMaxM?.(pt[1], pt[0]);
    const here = ctx.rawTerrainMaxM?.(lon, lat);
    if (floor != null && here != null && floor - here > 120) {
      return { detected: true, bearing: headingDeg, distanceM: dM, heightM: floor - here };
    }
  }
  return null;
}

// Narrative phase progression based on flight structure.
function cineUpdateNarrativePhase(inp, dtMs) {
  const alt = Number(inp.altM) || 0;
  const climb = Number(inp.climbMps) || 0;
  const speed = Number(inp.speedKmh) || 30;
  const turn = Math.abs(cineTurnRateDegS || 0);
  const thermalling = (climb > 1.2 && turn > 3) || (turn > 8);
  // Real tick delta: cineLastTickMs is already advanced past this tick, so
  // deriving dt here always read ~0 and phases progressed ~16x too slowly.
  const dt = Math.max(1, Math.min(400, Number(dtMs) || 16));
  cinePhaseTimer += dt;

  if (cineNarrativePhase === 'opening') {
    if (cinePhaseTimer > 15000 || alt > 500) { cineNarrativePhase = 'development'; cinePhaseTimer = 0; }
  } else if (cineNarrativePhase === 'development') {
    if (thermalling && climb > 2) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
    else if (speed > 60 && alt > 1000) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
    else if (cinePhaseTimer > 180000) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
  } else if (cineNarrativePhase === 'climax') {
    if (!thermalling && climb < 0.5 && speed > 40) { cineNarrativePhase = 'resolution'; cinePhaseTimer = 0; }
    else if (alt < 200 && speed < 20) { cineNarrativePhase = 'resolution'; cinePhaseTimer = 0; }
  }
}

// Sun-side framing: returns preferred orbit offset (deg) to keep subject lit.
function cineSunSideOffset(lat, lon, timeMs, currentOrbit) {
  const sun = cineSunBearing(lat, lon, timeMs);
  if (sun == null) return 0;
  // We want the sun at ~45-135° from camera (side/back lighting).
  // Camera faces subject from orbit angle; sun should be 45-135° off that.
  const ideal = (sun - currentOrbit - 90 + 540) % 360 - 180; // difference from ideal side-light
  return Math.max(-30, Math.min(30, -ideal * 0.3)); // gentle nudge
}

// Shot scoring with narrative awareness, terrain anticipation, and variety.
function cineScoreShots(inp, nowMs) {
  const alt = Number(inp.altM) || 0;
  const climb = Number(inp.climbMps) || 0;
  const speed = Number(inp.speedKmh) || 30;
  const turn = Math.abs(cineTurnRateDegS || 0);
  const thermalling = (climb > 1.2 && turn > 3) || (turn > 8);
  const descending = climb < -1;
  const landing = alt < 200 && speed < 25 && descending;
  const ridge = cineDetectRidgeAhead(inp.lat, inp.lon, inp.course, speed);
  const gaggle = inp.gaggle || { n: 0 };
  const isGaggle = gaggle.n > 1;
  const nearCloudBase = alt > 2000 && climb > 0.5;

  const scores = {};

  // --- ESTABLISHING / ENVIRONMENTAL ---
  scores.wide_establishing = (cineNarrativePhase === 'opening') ? 8 : 2;
  scores.ridge_reveal = ridge ? 9 : 0;
  scores.valley_sweep = (alt > 800 && speed > 30 && !thermalling) ? 6 : 1;
  scores.cloud_street = nearCloudBase ? 7 : 0;
  scores.godseye = (cineNarrativePhase === 'opening' && alt > 1500) ? 5 : 1;

  // --- INTIMATE / CHARACTER ---
  scores.trail_classic = 3 + (speed > 40 ? 1 : 0);
  scores.trail_tight = (speed > 50 && !thermalling) ? 5 : 1;
  scores.side_profile = (!thermalling && speed > 25) ? 5 : 1;
  scores.hero_low = (speed > 30 && alt < 500) ? 6 : 1;
  scores.over_shoulder = (turn > 10) ? 4 : 1;
  scores.lead_approach = (replayOn() && speed > 40) ? 5 : 2;
  scores.lead_reverse = (replayOn() && thermalling) ? 4 : 1;

  // --- DYNAMIC / ACTION ---
  scores.orbit_thermal = thermalling ? 7 + Math.min(4, gaggle.n) : 0;
  scores.orbit_tight = (thermalling && gaggle.n > 2) ? 6 : 0;
  scores.orbit_wide = (thermalling && gaggle.n > 0) ? 5 : 1;
  scores.thermal_entry = (climb > 1.5 && turn < 5) ? 8 : 0;
  scores.thermal_exit = (thermalling && climb < 1 && turn > 10) ? 7 : 0;
  scores.ridge_hug = ridge && speed > 30 ? 9 : 0;

  // --- DRAMATIC / STYLIZED ---
  scores.below_glider = (alt > 300 && speed > 25) ? 5 : 1;
  const goldenHour = cineSunBearing(inp.lat, inp.lon, cineNowMs()) != null;
  scores.silhouette = (goldenHour && alt > 500) ? 6 : 0;
  scores.dutch_tension = (turn > 20 || (thermalling && climb > 3)) ? 5 : 0;
  scores.vertigo_dolly = (replayOn() && speed > 60) ? 4 : 0;
  scores.crash_zoom = (replayOn() && speed > 80) ? 3 : 0;
  scores.whip_pan = (turn > 25) ? 4 : 0;

  // --- GAGGLE / FORMATION ---
  scores.gaggle_wide = (isGaggle && alt > 800) ? 8 : 0;
  scores.gaggle_tight = (isGaggle && alt < 1500) ? 6 : 0;
  scores.gaggle_lead = (isGaggle && replayOn()) ? 6 : 0;
  scores.gaggle_side = (isGaggle && speed > 20) ? 5 : 0;

  // --- LANDING / FINALE ---
  scores.landing_approach = landing ? 10 : 0;
  scores.flare_close = (alt < 50 && speed < 15 && descending) ? 10 : 0;
  scores.touchdown = (alt < 10 && speed < 8) ? 10 : 0;
  scores.victory_orbit = (alt < 50 && cineNarrativePhase === 'resolution') ? 7 : 0;

  // --- INTIMATE DETAILS ---
  scores.wing_tip = (replayOn() && speed > 40) ? 4 : 0;
  scores.pilot_pov = (replayOn() && thermalling) ? 4 : 0;
  scores.instrument = (replayOn() && turn > 15) ? 3 : 0;
  scores.cloud_base = (nearCloudBase && climb > 1) ? 5 : 0;
  scores.sun_burst = (goldenHour && alt > 500) ? 5 : 0;

  // Variety penalty: don't repeat recent shots.
  const recent = cineShotHistory.slice(-4);
  for (const id of CINE_SHOT_IDS) {
    const count = recent.filter(s => s === id).length;
    if (count > 0) scores[id] = (scores[id] || 0) - count * 2.5;
  }

  // Gaggle visit: favour shots that circle the group.
  if (inp.tourVisit) {
    scores.orbit_wide += 2;
    scores.gaggle_side += 2;
    scores.side_profile += 1;
  }

  // Narrative phase bonuses
  if (cineNarrativePhase === 'opening') {
    scores.wide_establishing += 3;
    scores.godseye += 2;
    scores.ridge_reveal += 2;
  } else if (cineNarrativePhase === 'development') {
    scores.trail_classic += 1;
    scores.side_profile += 1;
    scores.orbit_thermal += 1;
  } else if (cineNarrativePhase === 'climax') {
    scores.hero_low += 2;
    scores.ridge_hug += 2;
    scores.dutch_tension += 2;
    scores.vertigo_dolly += 2;
    scores.orbit_tight += 2;
    scores.gaggle_tight += 2;
  } else if (cineNarrativePhase === 'resolution') {
    scores.landing_approach += 3;
    scores.victory_orbit += 3;
    scores.wide_establishing += 1;
    scores.silhouette += 2;
  }

  return { scores, ridge, gaggle, thermalling, landing, descending, goldenHour };
}

// Pick best shot with terrain gating and hysteresis.
function cinePickBestShot(scoreObj, nowMs) {
  let best = cineShot, bestScore = -Infinity;
  for (const id of CINE_SHOT_IDS) {
    const s = scoreObj.scores[id] || 0;
    if (s > bestScore) { bestScore = s; best = id; }
  }
  // Hysteresis: require meaningful improvement to switch
  const currentScore = scoreObj.scores[cineShot] || 0;
  if (best !== cineShot && bestScore < currentScore + 1.5) best = cineShot;
  return { shot: best, score: bestScore, ...scoreObj };
}

// Paced clock for camera moves and shot changes: wall time normally, output
// frame time during video capture. This keeps every move slow and readable
// even when the replay is sped up (or exported faster than realtime).
function cinePacedNowMs() {
  if (cineFramePaced) {
    cinePacedMs += 1000 / 24;
    return cinePacedMs;
  }
  const w = performance.now();
  const d = cineLastWallMs ? Math.max(0, Math.min(400, w - cineLastWallMs)) : 16;
  cineLastWallMs = w;
  cinePacedMs += d;
  return cinePacedMs;
}

// Main director tick: runs every frame, advances paced clock, scores shots,
// switches when terrain ready, eases pose with Hollywood techniques.
export function cineUpdate(inp) {
  // A NaN pose would absorb through every ease below (NaN + x = NaN): recover
  // to a nominal pose instead of losing the camera for the rest of the session.
  for (const key of CINE_POSE_KEYS) {
    if (!Number.isFinite(cinePose[key])) cinePose[key] = key === 'pitch' ? 55 : 0;
  }
  const contentNow = cineNowMs();
  const nowMs = cinePacedNowMs();
  const dt = cineLastTickMs ? Math.max(1, Math.min(400, nowMs - cineLastTickMs)) : 16;
  cineLastTickMs = nowMs;

  // Turn rate follows the content clock (deg per flight second); reset when
  // the clock jumps between live and replay.
  if (cinePrevCourseMs && contentNow < cinePrevCourseMs - 1000) {
    cinePrevCourseDeg = null; cinePrevCourseMs = 0; cineLoopOrbit = null;
  }
  const course = Number.isFinite(inp.course) ? inp.course : null;
  if (course != null && cinePrevCourseDeg != null && contentNow > cinePrevCourseMs) {
    let d = course - cinePrevCourseDeg;
    d = ((d + 540) % 360) - 180;
    const raw = d / Math.max(0.001, (contentNow - cinePrevCourseMs) / 1000);
    cineTurnRateDegS = cineTurnRateDegS == null
      ? raw
      : cineTurnRateDegS + (raw - cineTurnRateDegS) * 0.3;
  }
  if (course != null) { cinePrevCourseDeg = course; cinePrevCourseMs = contentNow; }

  const turn = Math.abs(cineTurnRateDegS || 0);
  const climb = Number(inp.climbMps);
  const climbing = Number.isFinite(climb) && climb > 1.2;
  const descending = climb < -0.5;
  const thermalling = (climbing && turn > 3) || turn > 8;
  const speedKmh = Number.isFinite(inp.speedKmh) ? inp.speedKmh : 30;
  const gaggle = (thermalling || inp.gaggle?.n > 1 || cinePose.gaggle?.n > 1)
    ? cineNearbyTraffic(inp.lat, inp.lon, inp.altM, nowMs)
    : (inp.gaggle || cinePose.gaggle || { n: 0 });
  inp.gaggle = gaggle; // pass to scoring

  // Terrain readiness is throttled: gates shot changes only.
  if (cineTerrainCheckAtMs === 0 || nowMs - cineTerrainCheckAtMs >= 250) {
    cineTerrainCheckAtMs = nowMs;
    cineTerrainOk = cineTerrainReady(inp.lat, inp.lon, course);
  }
  // The gate may only delay a change, never freeze the director: a DEM tile
  // that never reports ready would otherwise pin one shot forever.
  if (cineTerrainOk) cineTerrainBlockedSinceMs = 0;
  else if (!cineTerrainBlockedSinceMs) cineTerrainBlockedSinceMs = nowMs;
  const terrainGrace = !cineTerrainOk && cineTerrainBlockedSinceMs &&
    nowMs - cineTerrainBlockedSinceMs >= CINE_TERRAIN_GRACE_MS;

  // Narrative phase & sun position (throttled).
  cineUpdateNarrativePhase(inp, dt);
  if (cineSunCheckAtMs === undefined || nowMs - (cineSunCheckAtMs || 0) >= 5000) {
    cineSunCheckAtMs = nowMs;
    cineSunBearingCached = cineSunBearing(inp.lat, inp.lon, contentNow);
  }

  // Auto director: score, pick, and switch when terrain ready and min time elapsed.
  // `cineShotSinceMs` anchors the CURRENT shot (push-in/pullback timelines read
  // it): re-scoring must never reset it, or those moves restarted every window.
  if (cineAuto && (cineTerrainOk || terrainGrace) && nowMs >= cineNextScoreMs &&
      (cineShotSinceMs === 0 || nowMs - cineShotSinceMs >= CINE_MIN_SHOT_MS)) {
    cineNextScoreMs = nowMs + CINE_SCORE_INTERVAL_MS;
    const scoreObj = cineScoreShots(inp, nowMs);
    const pick = cinePickBestShot(scoreObj, nowMs);
    if (pick.shot !== cineShot) {
      cineShot = pick.shot;
      cineShotSinceMs = nowMs;
      cineShotHistory.push(cineShot);
      if (cineShotHistory.length > 12) cineShotHistory.shift();
      // Reset loop state on shot change
      cineLoopOrbit = null;
      cineVertigoActive = false;
      // No UI call here: the app refreshes the button from its own 1 s sync.
      // (Calling app.js's syncCineButton from this module threw and killed
      // the camera rAF loop on every shot change.)
    }
  }
  if (cineShotSinceMs === 0) cineShotSinceMs = nowMs;

  const def = CINE_SHOTS[cineShot] || CINE_SHOTS.trail_classic;
  let pitch = def.pitch, forwardM = def.forwardM, zoom = def.zoom || 0;
  // Default orbit tracks the shot's angle on the nearest equivalent turn. Shots
  // that don't set their own orbit (push-in, pullback, vertigo, crash zoom...)
  // used to leave it undefined: the sun-side nudge then made it NaN and the
  // eased pose stayed NaN forever (camera lost the subject for good).
  let orbit = def.orbit + 360 * Math.round(((cinePose.orbit || 0) - def.orbit) / 360);
  let rollTarget, dutchTarget = 0, elevationTarget = 0, craneTarget = 0;
  const landing = inp.altM < 200 && Number(inp.speedKmh) < 25 && (Number(inp.climbMps) || 0) < -0.5;

  // Per-shot dynamic behavior
  if (def.loop) {
    // Continuous orbit around subject (thermal, gaggle, victory)
    if (cineLoopOrbit == null) cineLoopOrbit = cinePose.orbit;
    const loopSpeed = def.fast ? 540 / CINE_LOOP_SEC : def.slow ? 270 / CINE_LOOP_SEC : 360 / CINE_LOOP_SEC;
    cineLoopOrbit += loopSpeed * (dt / 1000);
    orbit = cineLoopOrbit;
    // Zoom breathes with orbit (elliptical path: close on one side, wide on other)
    zoom += Math.cos((orbit * Math.PI) / 180) * (def.gaggleAware ? 1.5 : def.fast ? 0.5 : 1.2);
    if (def.gaggleAware) pitch += Math.min(10, gaggle.n * 2.5);
  } else if (def.pushIn) {
    // Thermal entry: push in smoothly over 2-3s paced time
    const elapsed = nowMs - cineShotSinceMs;
    const prog = Math.min(1, elapsed / 2500);
    forwardM = def.forwardM * prog;
    zoom = (def.zoom || 0) * prog;
  } else if (def.pullback) {
    // Thermal exit / lead reverse: pull back and widen
    const elapsed = nowMs - cineShotSinceMs;
    const prog = Math.min(1, elapsed / 3000);
    forwardM = def.forwardM * (1 - prog * 0.5);
    zoom = (def.zoom || 0) + (def.widen ? -0.5 * prog : 0);
  } else if (def.reveal) {
    // Ridge reveal: start wide, crane down as ridge approaches
    const ridge = cineDetectRidgeAhead(inp.lat, inp.lon, inp.course, speedKmh);
    if (ridge) {
      const proximity = Math.max(0, 1 - ridge.distanceM / 2000);
      pitch = def.pitch - proximity * 10;
      zoom = (def.zoom || 0) + proximity * (def.crane || 0) * 0.5;
    }
  } else if (def.terrainFollow) {
    // Ridge hug: bank with terrain, stay low
    const ridge = cineDetectRidgeAhead(inp.lat, inp.lon, inp.course, speedKmh);
    if (ridge) pitch = Math.min(pitch, 22);
  } else if (def.dollyZoom) {
    // Vertigo / dolly zoom: dolly in while the lead pulls away (background
    // compression). `zoom` is a DELTA from the framing zoom everywhere else in
    // this director; feeding it an absolute map zoom slammed the camera to the
    // 18 max-zoom clamp.
    if (!cineVertigoActive) {
      cineVertigoActive = true;
      cineVertigoBaseForward = cinePose.forwardM;
    }
    const elapsed = nowMs - cineShotSinceMs;
    const prog = Math.min(1, elapsed / 4000);
    zoom = prog * 2;
    forwardM = cineVertigoBaseForward + prog * 120;
  } else if (def.snapZoom) {
    // Crash zoom: instant punch-in
    const elapsed = nowMs - cineShotSinceMs;
    if (elapsed < 300) zoom = (def.zoom || 0) * (elapsed / 300);
    else zoom = def.zoom || 0;
  } else if (def.fastPan) {
    // Whip pan: rapid orbit swing
    const elapsed = nowMs - cineShotSinceMs;
    const swing = Math.min(1, elapsed / 800) * 70;
    const dir = Math.sign(def.orbit - (cinePose.orbit || 0)) || 1;
    orbit = (cinePose.orbit || 0) + swing * dir;
  } else {
    cineLoopOrbit = null;
    cineVertigoActive = false;
    // Nearest equivalent angle so leaving a loop never unwinds hundreds of degrees.
    orbit = def.orbit + 360 * Math.round((cinePose.orbit - def.orbit) / 360);
  }

  // Sun-side framing nudge (gentle, never overrides shot intent)
  if (!def.backlit && cineSunBearingCached != null && !def.static) {
    orbit += cineSunSideOffset(inp.lat, inp.lon, contentNow, orbit);
  }

  // Dutch angle for tension shots
  if (def.dutch) dutchTarget = def.dutch;
  else if (turn > 25) dutchTarget = Math.sign(cineTurnRateDegS) * 8;
  else if (thermalling && climb > 3) dutchTarget = 4 * Math.sin(nowMs / 2000);

  // Camera roll from turn rate (coordinated turn feel)
  rollTarget = Math.max(-CINE_BANK_MAX_DEG, Math.min(CINE_BANK_MAX_DEG,
    (cineTurnRateDegS || 0) * CINE_BANK_GAIN));
  if (def.lowAngle) rollTarget *= 0.6; // less roll when low

  // Below-glider elevation (inverted eye path)
  if (def.belowM && def.inverted && Number.isFinite(inp.altM)) {
    const eyeAlt = inp.altM - def.belowM;
    const floor = ctx.rawTerrainMaxM?.(inp.lon, inp.lat);
    if (floor != null) elevationTarget = Math.max(eyeAlt, floor + 50) - inp.altM;
  }

  // Landing descent: lower eye with altitude
  if (landing) {
    const prog = Math.max(0, Math.min(1, (200 - (inp.altM || 0)) / 200));
    pitch = 20 - prog * 15;
    forwardM = 60 - prog * 50;
    elevationTarget = -prog * 40;
  }

  // Silhouette / backlit: aim camera toward sun, low pitch
  if (def.backlit && cineSunBearingCached != null) {
    orbit = (cineSunBearingCached + def.orbit) % 360;
    pitch = Math.min(pitch, def.pitch);
  }

  // Golden hour flare boost
  if (def.flare && cineSunBearingCached != null) {
    zoom += 0.5;
  }

  // Gaggle formation: center on centroid
  if (def.formation && gaggle.n > 1 && gaggle.lat != null) {
    // Handled in centerOnFollowed by shifting dest to centroid
  }

  // Crane shot: vertical lift at start
  if (def.crane && nowMs - cineShotSinceMs < 3000) {
    const prog = Math.min(1, (nowMs - cineShotSinceMs) / 3000);
    craneTarget = (def.crane * 200) * (1 - prog);
  }

  // Travel between subjects: hold the orbit and pull back a little while the
  // framed centre glides to the next subject (smooth panning, no cut). The
  // weight fades out over the tail of the glide so the pose targets return to
  // the shot's values gracefully instead of stepping as the camera stops.
  if (Number(inp.tourTravel) > 0) {
    const w = Math.min(1, Number(inp.tourTravel) || 0);
    const travelPitch = Math.min(Math.max(pitch, 38), 50);
    pitch += (travelPitch - pitch) * w;
    forwardM *= (1 - w);
    orbit = cinePose.orbit + (orbit - cinePose.orbit) * (1 - w);
    zoom += (Math.min(zoom, -0.7) - zoom) * w;
  }
  // Whole-task establishing frame: level wide view, no orbit or lead (the
  // zoom is the eased fit delta computed in the framing guards).
  if (inp.fullTask) {
    pitch = 30;
    forwardM = 0;
    orbit = cinePose.orbit;
  }

  // --- Framing guards -------------------------------------------------------
  // 1) Bound the dolly (relative to the framing zoom). The whole-task frame is
  //    the exception: its fit zoom can sit well outside the normal range.
  if (inp.fullTask && Number.isFinite(inp.fullTaskZoom) && Number.isFinite(inp.baseZoom)) {
    zoom = inp.fullTaskZoom - inp.baseZoom;
  } else {
    zoom = Math.max(CINE_ZOOM_DELTA_MIN, Math.min(CINE_ZOOM_DELTA_MAX, zoom));
  }
  // 1b) Wide-dwell budget: a shot may open wide, but after CINE_WIDE_MAX_MS the
  //     director eases back in. The budget is per shot and never resets until
  //     the shot changes, so it cannot oscillate between wide and close.
  if (!inp.fullTask) {
    if (cineWideShot !== cineShot) { cineWideShot = cineShot; cineWideSinceMs = 0; cineWideSpent = false; }
    const wide = cinePose.zoom <= -1.5 ||
      (Number.isFinite(inp.baseZoom) && inp.baseZoom + cinePose.zoom < CINE_WIDE_ZOOM);
    if (wide && !cineWideSpent) {
      if (!cineWideSinceMs) cineWideSinceMs = nowMs;
      if (nowMs - cineWideSinceMs > CINE_WIDE_MAX_MS) cineWideSpent = true;
    }
    if (cineWideSpent) zoom = Math.max(zoom, CINE_PULL_IN_DELTA);
  } else {
    cineWideSinceMs = 0;
  }
  // 2) Below-the-subject shots: MapLibre cannot look above the horizon. At low
  //    pitches the eye sits kilometres above the framed centre, i.e. behind
  //    and above the subject, which loses it completely. Use a near-horizontal
  //    axis and cap the eye offset to what that axis can still frame.
  const belowDefM = Number(def.belowM) || 0;
  let belowWanted = 0;
  if (belowDefM > 0 && !landing && !inp.fullTask) {
    // A manual chase pitch wins over the director's pitch; the offset cap must
    // follow the pitch actually on the camera, not the one the shot wanted.
    const p = inp.manualPitchSet
      ? Math.max(8, Math.min(85, Number(inp.manualPitch) || 55))
      : Math.max(pitch, CINE_LOW_SHOT_PITCH);
    if (!inp.manualPitchSet) pitch = p;
    const pRad = p * Math.PI / 180;
    const eyeProbe = ctx.camEyeFromCenter?.(inp.lat, inp.lon, 0, Number(mapInstance()?.getZoom?.()), p, inp.course);
    const horizM = eyeProbe && Number.isFinite(eyeProbe.alt) ? eyeProbe.alt * Math.tan(pRad) : null;
    if (Number.isFinite(horizM) && horizM > 0) {
      const allowance = Math.max(0.5, CINE_SUBJECT_SAFE_DEG - (90 - p));
      belowWanted = Math.min(belowDefM, horizM * Math.tan(allowance * Math.PI / 180));
    }
  }
  // 3) Cap the forward lead to a quarter of the visible ground span: a wide
  //    shot's 250-400 m lead is fine while zoomed out, but at the user's
  //    framing zoom it would shove the subject to the screen edge.
  {
    const zAbs = Number(mapInstance()?.getZoom?.());
    const { height: vh } = ctx.s3dViewportSize?.();
    if (Number.isFinite(zAbs) && vh > 0) {
      const groundMpp = 40075016.686 * Math.max(0.05, Math.cos(inp.lat * Math.PI / 180)) /
        (512 * Math.pow(2, zAbs));
      const pitchClamped = Math.max(8, Math.min(78, pitch));
      const spanM = groundMpp * vh / Math.max(0.25, Math.sin(pitchClamped * Math.PI / 180));
      // The tour films a known subject: a big lead can carry it out of frame.
      const cap = Math.max(40, spanM * (inp.tourSubject ? 0.10 : 0.25));
      forwardM = Math.max(-cap, Math.min(cap, forwardM));
    }
  }
  cinePose.belowM = belowWanted;
  // Formation shots frame the gaggle centroid; the centroid computed this tick
  // must survive into the next one (it also feeds scoring continuity).
  cinePose.gaggle = gaggle;

  // Ease all pose parameters on the paced clock. A per-parameter deadband
  // snaps the final sub-pixel approach to the target: the exponential ease
  // otherwise keeps creeping for seconds, and any small target step in that
  // tail reads as a wobble right as the camera comes to rest.
  const k = 1 - Math.exp(-(dt / 1000) / CINE_BLEND_TAU_S);
  const easeTo = (cur, tgt, eps) => {
    const next = cur + (tgt - cur) * k;
    return Math.abs(tgt - next) < eps ? tgt : next;
  };
  cinePose.orbit = easeTo(cinePose.orbit, orbit, 0.05);
  cinePose.pitch = easeTo(cinePose.pitch, pitch, 0.05);
  cinePose.forwardM = easeTo(cinePose.forwardM, forwardM, 0.5);
  cinePose.zoom = easeTo(cinePose.zoom, zoom, 0.01);
  cinePose.roll = easeTo(cinePose.roll, rollTarget, 0.02);
  cinePose.dutch = easeTo(cinePose.dutch, dutchTarget, 0.02);
  cinePose.elevation = easeTo(cinePose.elevation, elevationTarget, 1);
  cinePose.crane = easeTo(cinePose.crane, craneTarget, 1);
  for (const key of CINE_POSE_KEYS) {
    if (!Number.isFinite(cinePose[key])) cinePose[key] = key === 'pitch' ? 55 : 0;
  }

  // Clamp small values to zero
  if (Math.abs(cinePose.roll) < 0.05) cinePose.roll = 0;
  if (Math.abs(cinePose.dutch) < 0.05) cinePose.dutch = 0;
  if (Math.abs(cinePose.elevation) < 1) cinePose.elevation = 0;
  // Continuous camera layer: the eased pose settles to a rest pose, which
  // reads as the camera stopping at the end of a move. A slow orbit sway and
  // dolly breathing ride on top, added on the way out so the eased pose stays
  // a clean anchor for shot changes, and keep the motion alive through holds
  // and scene changes (no dead stops between scenes).
  const driftT = nowMs / 1000;
  return {
    ...cinePose,
    orbit: cinePose.orbit + CINE_DRIFT_ORBIT_DEG * Math.sin(driftT * 2 * Math.PI / CINE_DRIFT_ORBIT_SEC),
    zoom: cinePose.zoom + CINE_DRIFT_ZOOM * Math.sin(driftT * 2 * Math.PI / CINE_DRIFT_ZOOM_SEC)
  };
}


// ---------------------------------------------------------------------------
// Public API used by app.js (which owns the camera application) and by the
// keyboard/button handlers.
// ---------------------------------------------------------------------------
export function cineFormationActive() { return !!CINE_SHOTS[cineShot]?.formation; }
// Target map zoom for this tick: the dolly delta around the framing zoom,
// bounded (artistic wide range; the whole-task frame gets the fit range).
export function cineTargetZoomFor(baseZoom, delta, fitZoom) {
  if (!Number.isFinite(baseZoom)) return null;
  const fitRange = Number.isFinite(fitZoom);
  return Math.max(fitRange ? 6 : CINE_ZOOM_ABS_MIN,
    Math.min(fitRange ? 15.5 : CINE_ZOOM_ABS_MAX, baseZoom + delta));
}
export function cineButtonState() {
  return { shot: cineShot, auto: cineAuto, label: CINE_SHOTS[cineShot]?.label || cineShot };
}
// [ / ] cycle shots, 0 returns to auto, 1-5 pin a shot. Returns true when the
// key was consumed.
export function cineKeyCommand(key) {
  if (key === '0') { cineAuto = true; return true; }
  if (key === '[' || key === ']') {
    cineAuto = false;
    const idx = Math.max(0, CINE_SHOT_IDS.indexOf(cineShot));
    cineShot = CINE_SHOT_IDS[(idx + (key === ']' ? 1 : CINE_SHOT_IDS.length - 1)) % CINE_SHOT_IDS.length];
    cineShotSinceMs = 0;
    return true;
  }
  if (/^[1-5]$/.test(key)) {
    cineAuto = false;
    cineShot = CINE_SHOT_IDS[Number(key) - 1] || cineShot;
    cineShotSinceMs = 0;
    return true;
  }
  return false;
}
// Leaving cinematic: back to auto and drop per-session motion/tour state.
export function cineResetDirector() {
  cineAuto = true;
  cineLoopOrbit = null;
  cineVertigoActive = false;
  cineWideShot = null; cineWideSinceMs = 0; cineWideSpent = false;
  cineTour.addr = null; cineTour.pan = null; cineTour.pos = null; cineTour.sinceMs = 0;
  cineTour.segKey = ''; cineTour.kind = 'leader'; cineTour.still = null;
  cineStuckUntil.clear();
  cineNextScoreMs = 0;
}
// Chase camera exited while cinematic stays on: stop the loop/dolly state.
export function cineStopLoop() { cineLoopOrbit = null; cineVertigoActive = false; }
// Video export advances the director per output frame.
export function setCineFramePaced(v) { cineFramePaced = !!v; }

// Compact director state for the app's diagnostics line: who is framed, in
// which segment, how long the shot has been held, and whether the DEM gate is
// what is holding it.
export function cineDiag() {
  return {
    subj: cineTour.addr || '',
    kind: cineTour.kind || '',
    shotAgeS: cineShotSinceMs ? Math.max(0, (cinePacedMs - cineShotSinceMs) / 1000) : 0,
    terrainOk: !!cineTerrainOk
  };
}
