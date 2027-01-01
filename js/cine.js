// Cinematic camera director: shot library, scoring, pacing, pose easing and
// the competition auto-subject tour (leaders first, gaggle drop-ins, manual
// subject with leader check-ins, whole-task establishing frame).
//
// Extracted from app.js (Dec 18 2026). The director owns only its own state;
// everything it needs from the app is injected through initCinematic(ctx) as
// live getters/functions (the comp.js pattern): map instance, replay state,
// aircraft/points, competition helpers and terrain sampling. It never touches
// the DOM, the selection or the follow target.

/**
 * The app context injected via initCinematic(ctx). Getters must be live
 * bindings (functions), never snapshots. All members optional unless noted.
 * @typedef {Object} CineContext
 * @property {() => boolean} [getReplayActive]               replay is running
 * @property {() => number} [getReplayTsMs]                   replay content clock (ms)
 * @property {() => Array} [getReplayPoints]                  replay field points
 * @property {() => Array} [getAircraft]                     live aircraft array
 * @property {() => Object|null} [getMap3d]                   MapLibre 3D map
 * @property {(addr: string) => Object|null} [findAircraftByAddress]
 * @property {(a: string) => string} [canonicalAddress]
 * @property {() => Map} [getSelectedTracks]                   manual selections
 * @property {() => Set} [getAutoSelectedTracks]               auto top-3 selections
 * @property {() => Array} [getFilteredAircraft]              aircraft passing map filters
 * @property {(n: number) => string[]} [competitionTopAddresses]
 * @property {(n: number) => string[]} [competitionRankedAddresses]
 * @property {(n?: number) => string[]} [competitionTourAddresses]
 * @property {(addr: string) => boolean} [competitionPilotLanded]
 * @property {(addr: string) => boolean} [competitionPilotRetrieve]  marked as retrieve/ground crew
 * @property {(lat1: number, lon1: number, lat2: number, lon2: number) => number} [distMeters]
 * @property {(lon: number, lat: number) => number|null} [rawTerrainMaxM]   DEM max elevation
 * @property {() => {width: number, height: number}} [s3dViewportSize]
 * @property {(lat: number, lon: number, bearing: number, km: number) => [number, number]|null} [stationRangePointKm]
 * @property {(lon: number) => number} [s3dWrapLon]
 * @property {(lat1: number, lon1: number, lat2: number, lon2: number) => number} [bearingDeg]
 * @property {(lat: number, lon: number, alt: number, zoom: number, pitch: number, course: number) => {alt: number}} [camEyeFromCenter]
 * @property {(a: Object) => string} [getDisplayStatus]       e.g. 'Landed well'
 * @property {(a: Object) => string} [inferActivityFor]       e.g. 'Stationary'
 * @property {() => {south:number,west:number,north:number,east:number}|null} [activeTaskBounds]
 */

/** @type {CineContext} */
let ctx = {};
export function initCinematic(c) { ctx = c || {}; }

// Live bindings from the app, read through getters so they never go stale.
const replayOn = () => !!ctx.getReplayActive?.();
const replayPts = () => ctx.getReplayPoints?.() || [];
const replayTrackPts = () => ctx.getReplayTrackPoints?.() || replayPts();
const liveAircraftList = () => ctx.getAircraft?.() || [];
const mapInstance = () => ctx.getMap3d?.() || null;

// Cinematic camera shot library — Hollywood soaring cinematography.
// The director layers offsets over the chase pose only; it never selects a track,
// shows a HUD or changes the follow target; FPV excluded.
const CINE_SHOTS = {
  // ESTABLISHING / ENVIRONMENTAL
  wide_establishing:  { label: 'Wide Establish', pitch: 60, orbit: -30, forwardM: 250, zoom: -2, belowM: 0, crane: 1.5, family: 'establishing', minMs: 14000, tauS: 1.4 },
  godseye:            { label: "God's Eye",      pitch: 10, orbit: 0, forwardM: 400, zoom: -3, belowM: 0, spiral: true, family: 'establishing', minMs: 15000 },

  // INTIMATE / CHARACTER
  // Pitch is MapLibre pitch: low = looking down, high = level with the subject
  // (85 is almost horizontal). The action shots sit high so the aircraft and
  // gaggles are framed air-to-air, not from above (user directive).
  trail_classic:      { label: 'Trail Classic',  pitch: 60, orbit: 0, forwardM: 0, zoom: 0, belowM: 0, family: 'intimate', tauS: 1.0 },
  side_profile:       { label: 'Side Profile',   pitch: 78, orbit: -85, forwardM: -40, zoom: 0.0, belowM: 0, family: 'intimate', tauS: 1.1 },
  hero_low:           { label: 'Hero Low',       pitch: 16, orbit: -30, forwardM: -20, zoom: 0.0, belowM: 70, lowAngle: true, family: 'intimate', tauS: 1.2 },
  lead_approach:      { label: 'Lead Approach',  pitch: 56, orbit: 160, forwardM: 30, zoom: 0.2, belowM: 0, family: 'dynamic', minMs: 10000, tauS: 1.2 },

  // DYNAMIC / ACTION
  orbit_thermal:      { label: 'Thermal Orbit',  pitch: 76, orbit: -35, forwardM: 0, zoom: 0.2, belowM: 0, loop: true, gaggleAware: true, family: 'dynamic', minMs: 12000, tauS: 1.2 },

  // DRAMATIC / STYLIZED
  below_glider:       { label: 'Below Glider',   pitch: 78, orbit: -25, forwardM: 0, zoom: -0.5, belowM: 90, lowAngle: true, family: 'dramatic', tauS: 1.2 },
  wingtip:            { label: 'Wingtip Chase', pitch: 74, orbit: -95, forwardM: -5, zoom: 0.6, belowM: 0, family: 'intimate', minMs: 8000, tauS: 1.0 },
  wingtip_orbit:      { label: 'Wingtip Orbit',  pitch: 72, orbit: -95, forwardM: -5, zoom: 0.8, belowM: 0, wingtipOrbit: true, family: 'intimate', minMs: 12000, tauS: 1.2 },
  thermal_stack:      { label: 'Thermal Stack', pitch: 60, orbit: -45, forwardM: 200, zoom: -1, belowM: 0, gaggleAware: true, formation: true, family: 'gaggle', minMs: 14000, tauS: 1.2 },
  ridge_soar:         { label: 'Ridge Soar',    pitch: 35, orbit: -80, forwardM: -50, zoom: 0.8, belowM: 50, lowAngle: true, terrainFollow: true, family: 'dynamic', minMs: 5000, tauS: 1.1 },
  flyby:              { label: 'Fly By',        pitch: 76, orbit: 180, forwardM: 0, zoom: 0.1, belowM: 0, flyby: true, family: 'dynamic', minMs: 8000, tauS: 1.2 },
  orbit_arc:          { label: 'Arc Dolly',     pitch: 74, orbit: -60, forwardM: -30, zoom: 0.2, loop: true, loopArc: true, family: 'dynamic', minMs: 10000, tauS: 1.2 },

  // GAGGLE / FORMATION

  // LANDING / FINALE
  landing_approach:   { label: 'Landing Approach', pitch: 20, orbit: 170, forwardM: 30, zoom: 0.4, belowM: 0, family: 'landing', minMs: 4000, tauS: 0.9 },

  // INTIMATE DETAILS
  // Fly-by (Dec 21 2026, user request): approach head-on, pass the subject,
  // then swing around and re-lock from behind. Phased in cineUpdate; the
  // eased pose + gimbal make the turnaround smooth. Appended last so the 1-5
  // key bindings stay put.
  // (The Dec 22 cruise-orbit shot was pruned with the other rarely-picked
  // shots in bcc91ce; a dangling score line survived until Dec 23 2026.)
};

const CINE_SHOT_IDS = Object.keys(CINE_SHOTS);
// Manual [ / ] cycle order (Dec 21 2026, user report "cycling keeps giving top
// views"): declaration order groups the whole establishing block - all
// top-down - at the start of the cycle. Bucket by camera elevation and
// round-robin the buckets so consecutive taps always change the viewing
// direction. 1-5 keep indexing CINE_SHOT_IDS (their bindings are stable).
const CINE_CYCLE_IDS = (() => {
  const tier = id => {
    const p = Number(CINE_SHOTS[id]?.pitch) || 0;
    return p < 45 ? 0 : p < 70 ? 1 : 2; // top-down / oblique / air-to-air
  };
  const buckets = [[], [], []];
  for (const id of CINE_SHOT_IDS) buckets[tier(id)].push(id);
  const out = [];
  while (out.length < CINE_SHOT_IDS.length) {
    for (const b of buckets) if (b.length) out.push(b.shift());
  }
  return out;
})();
const CINE_POSE_KEYS = ['orbit', 'pitch', 'forwardM', 'zoom', 'roll', 'dutch', 'elevation', 'belowM', 'crane'];
// Per-shot hold floor in BASE seconds (multiplied by the shot's pace at use).
// User directive Dec 20 2026: fit as many scenes as possible into a short
// duration - most scenes should read as 10-40 s segments. 8 s base is
// ~14 s at the relaxed pace; establishing shots keep the long end.
const CINE_MIN_SHOT_MS = 8000;       // paced-time minimum before a shot may switch (slow mount needs settle time)
// A manual pick is a one-shot override, not a pin - but it must last long
// enough to actually read: the pose blend alone is ~5 s tau with per-shot rate
// caps, so the old shot-minimum hold (8-16 s) often ended mid-move and the
// director snapped straight back to the thermal orbit (user report Dec 22
// 2026: "manual cycling does not seem to change it").
const CINE_MANUAL_HOLD_MIN_MS = 30000;
// Hard cap on one shot's hold (Dec 21 2026, user report "it goes on forever"):
// the hysteresis margin means a strong current shot can win indefinitely in a
// steady regime. Past this the director moves to the best OTHER shot.
const CINE_MAX_SHOT_MS = 22500;
// Viewing-direction contrast (Dec 21 2026, user report "mostly top views"): a
// candidate within this pitch band of the current shot reads as the same
// camera elevation - two top-downs in a row feel like one endless map view
// even when the shot ids differ - so it pays a score penalty.
const CINE_PITCH_DIVERSITY_DEG = 20;
const CINE_PITCH_DIVERSITY_PENALTY = 3;
export function cinePitchDiversityPenalty(fromPitchDeg, toPitchDeg) {
  const a = Number(fromPitchDeg), b = Number(toPitchDeg);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.abs(a - b) < CINE_PITCH_DIVERSITY_DEG ? -CINE_PITCH_DIVERSITY_PENALTY : 0;
}
// Orbit diversity: penalize candidates at similar orbit angle to current shot
// so the director alternates front/side/behind views instead of staying behind.
const CINE_ORBIT_DIVERSITY_DEG = 25;
const CINE_ORBIT_DIVERSITY_PENALTY = 2;
// Wide budget: clears once the eased ABSOLUTE zoom reaches this and holds for
// CINE_WIDE_CLEAR_MS. Must stay below the pull-in target (CINE_WIDE_TARGET_ZOOM
// 14), or a spent budget can never clear again.
const CINE_WIDE_CLEAR_ZOOM = 13.5;
// Long-hold camera language (pgpilot promo reference, Dec 19 2026): the good
// cinematic feel is ONE deliberate monotone move per idea, held ~30 s, then a
// real settle. Shorter holds read as restless re-framing.
const CINE_REST_AFTER_MS = 14000;    // hold this long in one shot before the sway starts settling
const CINE_REST_FADE_MS = 8000;      // ...and reach full rest this much later
const CINE_SCORE_INTERVAL_MS = 1000; // director re-scores at most this often
// Global motion pace (user directive Dec 19 2026: slow every scene down).
// One knob for the whole director: durations multiply, rates divide and
// accelerations divide by the square, so every move keeps its shape and only
// takes longer. Set to 1 for the pre-slowdown feel.
const CINE_MOTION_SCALE = 2;
// Per-shot pace on top of the global scale (user directive Dec 20 2026: the
// whole cine is too frantic - most scenes should be much more relaxed, only a
// few action shots may stay fast). Multiplies durations and divides rates for
// relaxed shots; the action set and the landing flare keep the current feel.
const CINE_RELAXED_PACE = 1.8;
function cineShotPace(def) {
  if (!def) return 1;
  if (def.family === 'landing') return 1; // the flare is a real-time event
  if (def.fast || def.fastPan || def.snapZoom || def.dollyZoom || def.terrainFollow || def.flyby || def.wingtipOrbit || def.loopArc) return 1;
  return CINE_RELAXED_PACE;
}
// Flyby authored phase ends in paced ms from shot start (approach head-on,
// then the pass sweep, then the settled trail seat). The pass end matters
// outside the pose branch too: the max-hold force-cut must not interrupt
// the sweep (measured Dec 25 2026: cut at 23s mid-pass into a 41°/s swing).
export function cineFlybyPhaseMs(def) {
  const pace = cineShotPace(def);
  // Lengthened slightly so peak angular rate stays smooth.
  const tApproach = 7000 * CINE_MOTION_SCALE * pace;
  const tPass = tApproach + 11000 * CINE_MOTION_SCALE * pace;
  return { tApproach, tPass };
}
// Hysteresis on the composed zoom target: accept a new target when it keeps
// the current direction, when the move is deliberately large, or when the
// current direction has had its dwell. Small reversals inside the dwell are
// ignored, which turns target jitter into a monotone move instead of pumping.
export function cineLatchZoomTarget(target, nowMs) {
  const t = Number(target), now = Number(nowMs) || 0;
  if (!Number.isFinite(t)) return cineZoomLatch;
  if (cineZoomLatch == null || !Number.isFinite(cineZoomLatch)) {
    cineZoomLatch = t; cineZoomLatchDir = 0; cineZoomLatchAtMs = now;
    return cineZoomLatch;
  }
  const d = t - cineZoomLatch;
  if (Math.abs(d) < CINE_ZOOM_LATCH_DEADBAND) return cineZoomLatch;
  const dir = Math.sign(d);
  if (cineZoomLatchDir !== 0 && dir !== cineZoomLatchDir
      && now - cineZoomLatchAtMs < CINE_ZOOM_LATCH_MIN_MS && Math.abs(d) < CINE_ZOOM_LATCH_FORCE) {
    return cineZoomLatch;
  }
  if (dir !== cineZoomLatchDir) { cineZoomLatchDir = dir; cineZoomLatchAtMs = now; }
  cineZoomLatch = t;
  return cineZoomLatch;
}
// Pace of the shot on screen right now (1 = action/landing, >1 = relaxed).
// app.js scales the course-follow gimbal caps by it so the movie camera pans
// slower on relaxed shots instead of faithfully tracking every course swing.
export function cineCurrentPace() {
  return cineShotPace(CINE_SHOTS[cineShot]);
}
const CINE_BLEND_TAU_S = 1.5;        // pose easing time constant (paced clock, base: stretched by CINE_MOTION_SCALE at use)
// Slow-mount rate caps (degrees or metres per WALL second): a shot switch can
// demand a 180 deg orbit swing, which at the blend tau peaks well over
// 100 deg/s and reads as a snap turn. The cinematic look is a slow helicopter
// with a gimbal camera, so angular rates are capped (landing keeps urgency:
// the flare is a real-time event). Loops (~4-8 deg/s at the global pace) and
// drift ride under. All caps are divided through by CINE_MOTION_SCALE.
const CINE_MAX_RATE_ORBIT_DEG_S = 24 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_PITCH_DEG_S = 10 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_FORWARD_MPS = 100 / CINE_MOTION_SCALE;
// Every other eased channel gets the same treatment (user directive: no
// sudden acceleration or deceleration in ANY scene). Zoom is the one that
// showed visible move-then-stop bursts in the axis trace; the rest were only
// deadband-quantised. Values are the 1x feel, divided through by the pace.
const CINE_MAX_RATE_ZOOM_PER_S = 0.6 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_ROLL_DEG_S = 12 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_DUTCH_DEG_S = 12 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_ELEVATION_MPS = 40 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_BELOW_MPS = 40 / CINE_MOTION_SCALE;
const CINE_MAX_RATE_CRANE_MPS = 40 / CINE_MOTION_SCALE;
// Acceleration limits for the capped pose channels: velocity ramps into the
// rate cap instead of stepping to it (see easeTo). Divided by the scale
// squared so the ramp keeps its shape (0.5 s base, stretched with the pace).
const CINE_MAX_ACCEL_ORBIT_DEG_S2 = 60 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_PITCH_DEG_S2 = 24 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_FORWARD_MPS2 = 200 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_ZOOM_PER_S2 = 1.2 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_ROLL_DEG_S2 = 24 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_DUTCH_DEG_S2 = 24 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_ELEVATION_MPS2 = 80 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_BELOW_MPS2 = 80 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
const CINE_MAX_ACCEL_CRANE_MPS2 = 80 / (CINE_MOTION_SCALE * CINE_MOTION_SCALE);
// The zoom target is low-passed before easing: a shot switch steps the
// per-shot delta, and easing straight to that step still starts each move at
// full speed. Smoothing the target turns every switch into one monotone ramp.
const CINE_ZOOM_TARGET_TAU_S = 1.2;
// Zoom-direction hysteresis (user directive Dec 20 2026: no snappy zooms): the
// composed zoom target (shot delta, wide-dwell pull-in, gaggle breathing) can
// flip direction second by second, which reads as pumping. A direction
// reversal must either be deliberate (large move) or wait out a dwell.
const CINE_ZOOM_LATCH_DEADBAND = 0.12; // target wiggles below this never move the latch
const CINE_ZOOM_LATCH_MIN_MS = 4000;   // no reversal before this...
const CINE_ZOOM_LATCH_FORCE = 0.8;     // ...unless the move is this large (zoom levels)
// Settle-on-subject: after a zoom move lands, hold the framing still before
// the next zoom move or scene change - 5 s when the move was inward (tight on
// the subject), 2 s when it was outward (wide). User directive Dec 19 2026.
const CINE_ZOOM_SETTLE_IN_MS = 8000;
const CINE_ZOOM_SETTLE_OUT_MS = 4000;
// Continuous camera: a slow sway/breathing layer rides on top of every shot so
// the camera never comes to rest. Incommensurate periods keep a simultaneous
// standstill rare, and all sines start at zero so entering cinematic never pops.
// Periods are stretched with CINE_MOTION_SCALE so the ambient sway slows with
// everything else.
const CINE_DRIFT_ORBIT_DEG = 7;      // orbit sway amplitude (deg)
const CINE_DRIFT_ORBIT_SEC = 37 * CINE_MOTION_SCALE;     // ...period
const CINE_DRIFT_ZOOM = 0.35;        // dolly breathing amplitude (zoom units)
const CINE_DRIFT_ZOOM_SEC = 29 * CINE_MOTION_SCALE;      // ...period
const CINE_DRIFT_PITCH_DEG = 1.2;    // vertical breathing amplitude (deg)
const CINE_DRIFT_PITCH_SEC = 43 * CINE_MOTION_SCALE;     // ...period
const CINE_DRIFT_SCALE_TAU_S = 0.3;  // sway fade time constant on shot changes
const CINE_LOOP_SEC = 46 * CINE_MOTION_SCALE; // one full orbit loop (46 s base, stretched by the global pace)
const CINE_ARC_SPAN_DEG = 70;        // half-width of a loopArc sweep around the shot's orbit angle
// Banking (user directive Dec 20 2026: banking is wanted wherever it reads):
// the camera leans into turns like a chasing helicopter, and a loop shot keeps
// a small steady inward lean for the whole orbit. Roll fades out toward
// top-down framings, where it would only spin the image.
const CINE_BANK_GAIN = 1.6;          // deg of camera roll per deg/s of turn rate
const CINE_BANK_MAX_DEG = 16;
const CINE_BANK_LOOP_DEG = 4;        // steady inward lean while orbiting
const CINE_BANK_TOPDOWN_FADE = 80;   // pitch where banking starts fading...
const CINE_BANK_TOPDOWN_ZERO = 86;   // ...and where it is fully gone
// Framing guards: the dolly is a delta from the zoom the user framed with.
// Bound it so every shot still shows the subject, and stay out of the globe
// blend where 3D markers/models stop rendering. Wide framing is allowed for
// artistic effect but is kept brief by the dwell budget below.
// Dec 21 2026 (user directive "don't use too far out zooms in too many
// scenes"): the wide bound was -2.2 - half the shots were opening on a map
// view. Wide is punctuation now: a modest widening, held briefly.
const CINE_ZOOM_DELTA_MIN = -1.3;
const CINE_ZOOM_DELTA_MAX = 3;
const CINE_ZOOM_ABS_MIN = 9;
const CINE_ZOOM_ABS_MAX = 12.8;  // distance floor (Dec 24 2026): never closer than ~7km eye-to-centre
// Wide framing is punctuation, not a home: after this long of a wide pose the
// director eases back in (whole-task frames are exempt).
const CINE_WIDE_ZOOM = 13;
const CINE_ACTION_ZOOM = 13;      // non-establishing shots never sit wider than this
const CINE_ZOOM_CAP = 14;          // director zoom never exceeds this (tile-streaming limit)
const CINE_WIDE_TARGET_ZOOM = 14; // ...and a long wide establishing frame is pulled to this
const CINE_WIDE_MAX_MS = 6000;
// Establishing shots may dwell wide a little longer (a landscape needs a beat),
// but the reference long-take is still mostly near the action framing.
const CINE_WIDE_MAX_ESTABLISHING_MS = 14000;
// The wide budget is director-wide and sticky (Dec 21 2026): only a genuinely
// close framing, held this long, clears it again. Re-entering a wide-ish shot
// must not re-arm it (that pumped the dolly out/in on every shot ping-pong).
const CINE_WIDE_CLEAR_MS = 3000;
// Top-down punctuation is rationed (user directive): the god's-eye shot at
// most once per 5 minutes. Not reset by cineResetDirector: the ration spans
// cinematic toggles within a play session.
const CINE_GODSEYE_MIN_GAP_MS = 300000;
// MapLibre can never look above the horizon, so a below-the-subject shot only
// reads with a near-horizontal axis and a vertical offset that fits inside the
// vertical FOV. Otherwise the eye hugs the ground and the subject is off-screen.
const CINE_LOW_SHOT_PITCH = 76;
const CINE_SUBJECT_SAFE_DEG = 16;
// Auto-subject tour (competitions): leaders first, drop-ins on other gaggles,
// a manual selection owning the main subject (with leader check-ins) and an
// occasional whole-task establishing frame. Timers run on the paced clock.
const CINE_TOUR_PRIMARY_MS = 50000;        // leader segment length (long takes, see CINE_MIN_SHOT_MS)
const CINE_TOUR_VISIT_MS = 20000;          // other-gaggle drop-in length (long takes, see CINE_MIN_SHOT_MS)
const CINE_TOUR_MANUAL_CHECKIN_MS = 22000; // leader check-in while manual
const CINE_TOUR_MANUAL_PERIOD_MS = 110000; // check in this often during manual
const CINE_TOUR_PAN_MS = 9000 * CINE_MOTION_SCALE; // max glide between subjects (deliberate, helicopter-slow; stretched by the global pace)
const CINE_TOUR_GROUP_RADIUS_M = 1800;     // gaggle clustering
const CINE_TOUR_GROUP_ALT_M = 450;
const CINE_TOUR_GROUP_TTL_MS = 5000;
const CINE_TOUR_FULLTASK_EVERY_MS = 300000; // whole-task frame this often (5 min, same as the god's-eye ration)
const CINE_TOUR_FULLTASK_MS = 12000;        // ...for this long
const CINE_TOUR_FULLTASK_PAD = 1.15;        // framing pad on the task bounds
const CINE_TOUR_FLIP_MIN_M = 250;           // a flip moving the framed centre less than this is not a re-framing
const CINE_TOUR_STILL_M = 60;              // a subject moving less than this...
const CINE_TOUR_STILL_MS = 5000;           // ...for this long counts as parked (user: move on within 5 s)
const CINE_TOUR_STUCK_MS = 120000;         // parked subjects are skipped this long
const CINE_DOWN_HOLD_MS = 5000;            // sustained slow speed before a subject counts as down
const CINE_TERRAIN_GRACE_MS = 30000;       // change shots anyway after this DEM wait (STL hysteresis value)

let cineShot = 'trail_classic';     // current shot id
let cineAuto = true;                // auto director; manual pin turns it off
let cineShotSinceMs = 0;
let cineTransitionUntilMs = 0;      // transition segment end (paced ms)
let cinePrevShotForTransition = null;  // last tick's shot (transition choke point)
let cineTransitionOrbitRateDegS = 10;
let cineTransitionPitchRateDegS = 6;
let cineLastReplayWarp = 1;         // sqrt(replaySpeed) from the last tick
let cineNextScoreMs = 0;            // throttle for director scoring
// Eased pose handed to app.js each tick. Contract: `orbit`/`pitch`/`zoom`/
// `forwardM` are director camera targets (zoom is a DELTA from the framing
// zoom, except the whole-task frame); `roll`/`dutch` are additive attitude
// offsets; `belowM` and `crane` are applied by app.js as separate vertical
// offsets (elevation is a best-effort hint that chase elevation may override);
// `gaggle` is read by app.js for formation framing.
let cinePose = { orbit: 0, pitch: 55, forwardM: 0, roll: 0, zoom: 0, dutch: 0, elevation: 0, belowM: 0, gaggle: null, crane: 0 };
// Last per-frame step of the acceleration-limited channels (easeTo).
let cineLastStep = { orbit: 0, pitch: 0, forwardM: 0, zoom: 0, roll: 0, dutch: 0, elevation: 0, belowM: 0, crane: 0 };
let cineZoomTargetSmooth = null;    // low-passed zoom target (see CINE_ZOOM_TARGET_TAU_S)
let cineZoomLatch = null;           // hysteresis-latched zoom target (see CINE_ZOOM_LATCH_*)
let cineZoomLatchDir = 0;
let cineZoomLatchAtMs = 0;
let cineGaggleSmooth = 0;           // eased nearby-traffic count (raw n steps would jog the pitch)
let cineZoomMoveAcc = 0;            // signed zoom travelled since the last settle
let cineZoomSettleUntilMs = 0;      // hold framing still until this paced time
let cineLastTickMs = 0;             // paced clock of the last director tick
let cineSlowmoMs = 0;               // eased 0..1 strength of the 1x replay speed cap
let cineSlowmoArmed = false;        // hysteresis latch while a climb is framed
let cineSlowmoHoldMs = 0;           // wall time spent waiting to release
const CINE_SLOWMO_ENGAGE_MPS = 5;
const CINE_SLOWMO_RELEASE_HOLD_MS = 5000;
const CINE_SLOWMO_EASE_MS = 800;
let cinePacedMs = 0;                // monotonic paced clock (wall time / output frames)
let cineLastWallMs = 0;
let cineFramePaced = false;         // video capture: advance per output frame, not wall time
let cineFrameStepMs = 1000 / 24;    // one export frame of director time (set from the export fps)
let cineLoopOrbit = null;           // unwrapped orbit angle while the orbit shot loops
let cineTurnRateDegS = null;        // smoothed turn rate from the chase heading
let cinePrevCourseDeg = null;
let cinePrevCourseMs = 0;
let cinePrevContentStepMs = 0;      // last accepted content step (seek-threshold scale)
// Thermal lock (Dec 22 2026): while the subject circles in a thermal the frame
// pivots on the thermal CORE instead of chasing the circle, and the
// course-following bearing base freezes so the background sweeps steadily with
// the shot's orbit instead of swinging with every direction change. A circle
// is signal, not noise: the gimbal's deadband/tau track it by design (that is
// what keeps the subject framed), so a lock is the only way to a steady frame.
// All accumulation runs on the CONTENT clock (turn rate is per flight second,
// a circle is ~20 content seconds at any replay speed).
const CINE_LOCK_ENTER_DEG = 270;        // accumulated same-way turn to engage
const CINE_LOCK_EXIT_DEG = 90;          // ... and to release (hysteresis)
const CINE_LOCK_TURN_MIN_DEG_S = 8;     // below this rate the accumulator decays
const CINE_LOCK_DECAY_DEG_S = 30;
const CINE_LOCK_CORE_WINDOW_MS = 32000; // core window: one full circle averages to the core
const CINE_LOCK_CORE_MIN_SAMPLES = 8;
const CINE_LOCK_BLEND_TAU_S = 2.5;      // engage/release weight ease (content time)
// Deadband hold (user proposal Dec 22 2026): the subject may roam inside a
// circle of twice its turn radius before the frame re-centres - the same idea
// as the follow band. The mean keeps the pivot on the core; the deadband keeps
// it from micro-chasing it.
const CINE_LOCK_DEADBAND_R_MULT = 2;
const CINE_LOCK_DRIFT_R_FRAC = 0.5;     // core drift that re-centres the pivot
const CINE_LOCK_R_MIN_M = 15;
const CINE_LOCK_R_MAX_M = 150;
let cineLockAccumDeg = 0;               // signed accumulated same-way turn (state machine, capped)
let cineLockTotalDeg = 0;               // monotone same-way turn (sample selector: the last full turn)
let cineLockRearm = false;              // a reversal must rebuild a full circle before re-locking
let cineLockSign = 0;
let cineLockW = 0;                     // 0..1 eased lock weight
let cineLockCore = null;               // {lat, lon} mean of the circle window
let cineLockPivot = null;              // {lat, lon} deadband-held pivot the frame follows
let cineLockSamples = [];              // {t, lat, lon} over the window (content time)
let cineLockSampleAtMs = 0;
let cineLockContentAtMs = 0;            // content clock anchor for the dt
let cineGaggle = { n: 0, lat: null, lon: null, atMs: 0 };
let cineTerrainOk = true;           // DEM loaded under the subject/corridor
let cineLastLanding = false;        // shared flight state of the last update (diag)
let cineSubjectLostCount = 0;       // subject-out-of-viewport episodes (diag)
let cineSubjectOutSinceMs = 0;      // wall start of the current out-of-view streak
let cineSubjectLossCounted = false;
let cineSubjectLastLoss = null;     // { shot, pitch, zoom, phase, outMs, marginPx, pos } of the last loss
let cineSubjectWorst = null;        // worst screen sample of the current out streak
let cineTerrainCheckAtMs = 0;
let cineTerrainBlockedSinceMs = 0;  // first tick the DEM gate blocked a shot change
let cineShotHistory = [];           // recent shot sequence for narrative variety
// Manual shot selection (] [ 1-5 / the mobile hold) is a one-shot override, not
// a pin: it plays that shot's hold and then hands the camera back to the auto
// director. cineManualHoldOverrideMs is a test/diagnostic hook to keep a shot
// fixed for long-running measurements (null = use the shot's own hold).
let cineManualUntilMs = 0;
// A manual pick is an explicit request: blend to it at the base pace (the
// relaxed 1.8x makes a big shot change take ~15 s and read as "not applied").
// Only the transition is boosted - the shot's own character keeps its pace.
let cineManualBlendUntilMs = 0;
let cineManualHoldOverrideMs = null;
export function setCineManualHoldMs(ms) {
  cineManualHoldOverrideMs = ms == null ? null : Number(ms);
}
let cineNarrativePhase = 'opening'; // opening, development, climax, resolution
let cinePhaseTimer = 0;
// Flight milestones for narrative phase gating (replaces wall-clock timers)
let cineFirstThermal = false;     // first sustained climb > 1.5 m/s
let cineFirstRidge = false;       // first ridge detection
let cineFinalGlideDetected = false; // final glide conditions met
let cineSunCached = null;           // cached sun position ({bearingDeg, elevDeg}) for lighting-aware composition
let cineSunCheckAtMs = 0;
let cineSunContentMs = 0;           // content time of the last sun compute (skip recompute when unchanged)
let cineVertigoActive = false;      // vertigo dolly zoom state
let cineVertigoBaseForward = 0;
let cineWhipActive = false;         // whip pan state: fixed base angle per shot
let cineWhipBaseOrbit = 0;
let cineWhipDelta = 0;
let cineWhipDir = 1;
let cineWideSinceMs = 0;
let cineWideSpent = false;
let cineWideCloseSinceMs = 0;      // start of a genuinely-close framing (clears the budget)
let cineLastGodseyeMs = -Infinity;  // ration: god's eye at most once per 5 min (deliberately not reset)
let cineRidgeCache = { atMs: 0, lat: NaN, lon: NaN, heading: NaN, speed: NaN, result: null };
let cineLastReason = '';           // why the director picked the current shot
let cineDriftScale = 1;             // eased 0..1 sway multiplier (static shots fade it)
// Post-dramatic cooldown: after a 'dramatic' family shot, bias toward
// establishing/intimate for a couple of shots to avoid relentless intensity.
let cineDramaticCooldown = 0;       // remaining shots in cooldown
let cinePoseBaseOrbit = 0;          // clean orbit (no drift) for loop phase preservation
let cineCandCache = { atMs: 0, replay: false, sig: '', list: [] };
// Tour state: current subject segment, glide between subjects, gaggle cache.
let cineTour = { addr: null, kind: 'leader', segKey: '', sinceMs: 0, pan: null, pos: null, tgt: null, nextCheckinMs: 0,
  lastFullTaskMs: 0, lastVisitAddr: null, groupsAtMs: 0, groups: [], fitZoom: null,
  leaderAddr: '', leaderAtMs: 0, still: null, visitStreak: 0 };
let cineTourOrder = { atMs: -Infinity, replay: false, list: [] };
// A user selection can act as the tour's subject set: several aircraft
// selected in view are ALL filmed by rotating through them (leader/visit
// machinery treats the pool as the candidate ranking). app.js sets it when
// cinematic starts on a multi-selection with nothing followed, and clears it
// when cinematic ends.
let cineSelectionPool = null;

// Director clock: replay time while replaying (so exports are deterministic),
// wall time live (epoch ms so sun position / lighting math stays valid).
function cineNowMs() {
  return replayOn() && Number.isFinite(ctx.getReplayTsMs?.()) ? ctx.getReplayTsMs() : Date.now();
}

// Nearby traffic for the thermal orbit: count + centroid of aircraft within
// 2.5 km and 500 m of the subject's altitude. Cached for 2 s of director time,
// keyed by the query position/source so a subject switch or live<->replay flip
// never reuses the previous pilot's gaggle. The framed subject is part of its
// own gaggle (a two-ship formation is n=2), so the centroid stays centred on
// what the camera is framing.
function cineNearbyTraffic(lat, lon, altM, nowMs) {
  const c = cineGaggle;
  if (c.atMs && nowMs - c.atMs < 2000 && c.queryLat != null && c.replay === replayOn() &&
      (ctx.distMeters?.(lat, lon, c.queryLat, c.queryLon) ?? Infinity) < 500 &&
      (!Number.isFinite(altM) || !Number.isFinite(c.queryAlt) || Math.abs(altM - c.queryAlt) < 400)) {
    return c;
  }
  const hasSubject = Number.isFinite(lat) && Number.isFinite(lon);
  // The framed subject is the centre of its own gaggle: the consider() filter
  // (d >= 5) excludes the subject itself (it sits at d≈0 from the query
  // point), so it is pre-seeded — a lone pilot is n=1, a two-ship formation
  // n=2, and the centroid stays on what the camera is framing. (A review
  // pass called this a double-count and removed the pre-seed; the d >= 5
  // guard makes that wrong — the loop never counts the subject. Reverted.)
  let n = hasSubject ? 1 : 0, sumLat = hasSubject ? lat : 0, sumLon = hasSubject ? lon : 0;
  const consider = (aLat, aLon, aAlt) => {
    if (!Number.isFinite(aLat) || !Number.isFinite(aLon)) return;
    if (Math.abs(aLat - lat) > 0.03) return;
    if (Number.isFinite(altM) && Number.isFinite(aAlt) && Math.abs(aAlt - altM) > 500) return;
    const d = ctx.distMeters?.(lat, lon, aLat, aLon);
    if (!(d != null && d >= 5 && d <= 2500)) return;
    n++; sumLat += aLat; sumLon += aLon;
  };
  if (replayOn()) {
    for (const p of replayPts()) consider(p.lat, p.lon, Number(p.alt));
  } else {
    for (const a of liveAircraftList()) consider(a.lat, a.lon, a.altitude);
  }
  cineGaggle = {
    n,
    lat: n ? sumLat / n : null,
    lon: n ? sumLon / n : null,
    atMs: nowMs,
    queryLat: hasSubject ? lat : null,
    queryLon: hasSubject ? lon : null,
    queryAlt: Number.isFinite(altM) ? altM : null,
    replay: replayOn()
  };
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

// Ordered subject addresses, standings first. Cached for 1 s (rank Map kept
// with the cache, not rebuilt per call); positions are re-read per tick so
// the camera stays smooth.
function cineTourOrderedAddresses(nowMs) {
  if (cineSelectionPool) return cineSelectionPool;
  if (nowMs - cineTourOrder.atMs < 1000 && cineTourOrder.replay === replayOn()) return cineTourOrder.list;
  const list = [];
  const seen = new Set();
  if (replayOn()) {
    // Replay ranks against the participant standings WITHOUT the liveness or
    // landed requirement (competitionRankedAddresses): during a replay of a
    // finished race, the live aircraft list is empty for most participants
    // and every record reads landed, so the live-only lists would rank
    // nothing and the tour would film arbitrary points (drivers included).
    // Who is actually flying at the replayed moment is decided by the
    // replay slice's own points and cineTourIsDown below.
    const topAddr = ctx.competitionRankedAddresses?.(80) || ctx.competitionTopAddresses?.(80) || [];
    // Content signature (not array identity): the getter builds a fresh
    // array each call, and identity would rebuild the rank Map every second.
    const rankSig = topAddr.length ? `${topAddr.length}|${topAddr[0]}` : '';
    if (!cineTourOrder.rank || cineTourOrder.rankSig !== rankSig) {
      const rank = new Map();
      try {
        topAddr.forEach((a, i) => {
          const k = String(ctx.canonicalAddress?.(a) || a).toLowerCase();
          if (k && !rank.has(k)) rank.set(k, i);
        });
      } catch (_) {}
      cineTourOrder.rank = rank;
      cineTourOrder.rankSig = rankSig;
    }
    const rank = cineTourOrder.rank;
    const hasComp = topAddr.length > 0;
    const scored = [];
    for (const p of replayPts() || []) {
      if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || p.noFix) continue;
      if (Number(p.aircraftType) === 15) continue; // never film ground stations
      const k = String(ctx.canonicalAddress?.(p.id) || p.id).toLowerCase();
      if (seen.has(k)) continue;
      const isComp = rank.has(k);
      // Comp cine: never pick non-comp aircraft.
      if (hasComp && !isComp) continue;
      seen.add(k);
      scored.push({ id: p.id, r: isComp ? rank.get(k) : 1e6 });
    }
    scored.sort((a, b) => a.r - b.r);
    for (const s of scored) list.push(s.id);
  } else {
    let ranked = [];
    try { ranked = ctx.competitionTourAddresses?.(80) || ctx.competitionTopAddresses?.(80) || []; } catch (_) {}
    // Only film aircraft the map is actually showing: a subject hidden by the
    // type/search filters framed an empty screen. An existing getter that
    // returns an empty list (a filter with zero matches) means "show nothing",
    // not "filtering unavailable".
    const filteredGetter = ctx.getFilteredAircraft;
    const shown = new Set((filteredGetter?.() || []).map(a => String(a?.address || '').toLowerCase()).filter(Boolean));
    for (const a of ranked) {
      const live = ctx.findAircraftByAddress?.(a);
      if (!live) continue;
      if (filteredGetter && !shown.has(String(live.address || '').toLowerCase())) continue;
      // Exclude stale live aircraft from cine subjects.
      const seenMs = typeof ctx.displaySeenMs === 'function' ? ctx.displaySeenMs(live) : 0;
      if (seenMs > 0) {
        const freshMs = typeof ctx.liveSeenDotFreshMs === 'function' ? ctx.liveSeenDotFreshMs(live) : 300000;
        const ageMs = (typeof ctx.serverNow === 'function' ? ctx.serverNow() : Date.now()) - seenMs;
        if (Number.isFinite(ageMs) && ageMs > freshMs) continue;
      }
      const k = String(ctx.canonicalAddress?.(a) || a).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      list.push(a);
    }
  }
  // Carry the rank cache across rebuilds: the replacement object must keep
  // rank/rankSig or the "cached rank Map" above never survives a rebuild and
  // is rebuilt every second for nothing.
  cineTourOrder = { atMs: nowMs, replay: replayOn(), list, rank: cineTourOrder.rank, rankSig: cineTourOrder.rankSig };
  return list;
}

// Terrain under the subject, throttled: rawTerrainMaxM() samples up to five
// DEM points and cinematic thresholds only need ~100 m / 0.5 s resolution.
// The longitude grid is scaled by cos(lat) so the cache cell stays ~100 m in
// both axes (a fixed 0.001° lon cell shrinks to ~55 m at 60° lat).
let cineTerrainHereCache = { atMs: 0, lat: NaN, lon: NaN, value: null };
function cineTerrainHere(lat, lon, nowMs) {
  const c = cineTerrainHereCache;
  const rl = Math.round(numOr(lat, 0) * 1000);
  const lonScale = Math.max(0.05, Math.cos(numOr(lat, 0) * Math.PI / 180));
  const ro = Math.round(numOr(lon, 0) * 1000 / lonScale); // ~100 m grid, lat-corrected
  if (nowMs - c.atMs < 500 && c.lat === rl && c.lon === ro) return c.value;
  const value = ctx.rawTerrainMaxM?.(lon, lat);
  cineTerrainHereCache = { atMs: nowMs, lat: rl, lon: ro, value };
  return value;
}

// Canonical address -> replay point, rebuilt only when the replay array is
// replaced (slice load). Per-candidate linear scans canonicalized every point
// each tick; the array is mutated in place between loads, so identity is the
// correct cache key.
let cineReplayPointIndex = { arr: null, map: null };
function cineReplayPointMap() {
  const arr = replayPts();
  const c = cineReplayPointIndex;
  if (c.arr === arr && c.map) return c.map;
  const map = new Map();
  for (const p of arr) {
    if (!p || p.id == null) continue;
    const k = String(ctx.canonicalAddress?.(p.id) || p.id).toLowerCase();
    if (!map.has(k)) map.set(k, p);
  }
  cineReplayPointIndex = { arr, map };
  return map;
}

// One subject snapshot: position, course, and the fields the director scores.
// Missing flight metrics stay null (never coerced to 0, which would read as
// "landed" or "at sea level").
function cineSubjectForAddress(addr) {
  if (addr == null) return null;
  const numOrNull = v => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  if (replayOn()) {
    const want = String(ctx.canonicalAddress?.(addr) || addr).toLowerCase();
    const p = cineReplayPointMap().get(want);
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
    const spd = numOrNull(p.speed);
    return {
      addr: p.id, lat: p.lat, lon: p.lon, alt: numOrNull(p.alt), course: numOrNull(p.course),
      speedKmh: spd == null ? null : spd * 3.6, climbMps: numOrNull(p.climb), subject: p
    };
  }
  const a = ctx.findAircraftByAddress?.(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  return {
    addr: a.address, lat: a.lat, lon: a.lon, alt: numOrNull(a.altitude), course: numOrNull(a.course),
    speedKmh: numOrNull(a.speed), climbMps: numOrNull(a.climb), subject: a
  };
}

function cineTourCandidates(nowMs) {
  const order = cineTourOrderedAddresses(nowMs);
  const c = cineCandCache;
  const sig = order.length ? `${order.length}|${order[0]}` : '';
  if (c.atMs && nowMs - c.atMs < 1000 && c.replay === replayOn() && c.sig === sig) {
    // The active subject is the framed centre: its snapshot must stay fresh
    // every tick even while the rest of the candidate list is cached.
    const active = cineTour.addr ? cineSubjectForAddress(cineTour.addr) : null;
    if (active) {
      const i = c.list.findIndex(x => x.addr === active.addr);
      if (i >= 0) c.list[i] = active;
    }
    return c.list;
  }
  const out = [];
  for (const addr of order) {
    const s = cineSubjectForAddress(addr);
    if (s) out.push(s);
  }
  cineCandCache = { atMs: nowMs, replay: replayOn(), sig, list: out };
  return out;
}

// Axial (doubled-angle) formation statistics: a line-astern or V gaggle has
// members on BOTH sides of the centroid — their bearings are opposite pairs,
// which cancel in a plain circular mean (reading a line as "circular").
// Doubling each bearing maps opposite directions onto the same angle, so
// concentration R→1 exactly when members lie along one axis. The axis is
// directionless (mod 180°); frame it side-on with axis + 90. Exported for the
// unit test (pure function, no ctx).
export function cineAxialFormationAxis(bearings) {
  let sumSin = 0, sumCos = 0, cnt = 0;
  for (const brg of bearings || []) {
    if (!Number.isFinite(brg)) continue;
    const rad2 = brg * Math.PI / 90; // 2θ in radians
    sumSin += Math.sin(rad2);
    sumCos += Math.cos(rad2);
    cnt++;
  }
  if (!cnt) return null;
  const concentration = Math.hypot(sumSin, sumCos) / cnt;
  const axisDeg = ((Math.atan2(sumSin, sumCos) * 90 / Math.PI) % 360 + 360) % 360;
  return { axisDeg, concentration };
}

// Greedy distance clustering in standings order: the first member of each
// group is its best-ranked pilot.
function cineTourGroups(cands, nowMs) {
  if (cineTour.groups.length && nowMs - cineTour.groupsAtMs < CINE_TOUR_GROUP_TTL_MS) return cineTour.groups;
  cineTour.groupsAtMs = nowMs;
  const groups = [];
  const used = new Set();
  for (const c of cands) {
    if (used.has(c.addr) || !cineTourFilmableCheap(c)) continue;
    used.add(c.addr);
    const g = { members: [c], lat: c.lat, lon: c.lon, alt: c.alt, climb: Number(c.climbMps) || 0 };
    for (const o of cands) {
      if (used.has(o.addr) || !cineTourFilmableCheap(o)) continue;
      if (ctx.distMeters?.(c.lat, c.lon, o.lat, o.lon) > CINE_TOUR_GROUP_RADIUS_M) continue;
      if (Number.isFinite(g.alt) && Number.isFinite(o.alt) && Math.abs(o.alt - g.alt) > CINE_TOUR_GROUP_ALT_M) continue;
      used.add(o.addr);
      const n = g.members.length;
      // Unwrap the member longitude around the running mean: a raw average
      // straddling the antimeridian would put the centroid on the far side.
      const oLon = g.lon + ((((o.lon - g.lon) + 540) % 360) - 180);
      g.lat = (g.lat * n + o.lat) / (n + 1);
      g.lon = (g.lon * n + oLon) / (n + 1);
      if (Number.isFinite(o.alt)) g.alt = Number.isFinite(g.alt) ? (g.alt * n + o.alt) / (n + 1) : o.alt;
      g.climb += Number(o.climbMps) || 0;
      g.members.push(o);
    }
    // Re-normalize the averaged centroid: the running mean unwrapped around the
    // first member can drift just outside [-180, 180] on an antimeridian gaggle.
    const wrappedGroupLon = ctx.s3dWrapLon?.(g.lon);
    g.lon = Number.isFinite(wrappedGroupLon) ? wrappedGroupLon : ((g.lon + 540) % 360) - 180;
    g.rep = g.members[0];
    g.score = g.members.length * 2 + Math.max(0, g.climb);
    // Formation geometry via axial statistics (see cineAxialFormationAxis):
    // R→1 when the members lie along one line; the axis is mod 180°.
    if (g.members.length > 1) {
      const brgs = [];
      for (const m of g.members) {
        if (!Number.isFinite(m.lat) || !Number.isFinite(m.lon)) continue;
        const brg = ctx.bearingDeg?.(g.lat, g.lon, m.lat, m.lon);
        if (Number.isFinite(brg)) brgs.push(brg);
      }
      const ax = cineAxialFormationAxis(brgs);
      g.formationAxisDeg = ax ? ax.axisDeg : null;
      g.formationConcentration = ax ? ax.concentration : 0;
    } else {
      g.formationAxisDeg = null;
      g.formationConcentration = 0;
    }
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
// Participant-record "landed" verdict, cached: the lookup scans the
// competition roster and the tour asks for many addresses per tick.
let cineRecordLandedCache = new Map(); // addr -> { atMs, landed }
function cineTourRecordLanded(addr, nowMs) {
  if (!addr || typeof ctx.competitionPilotLanded !== 'function') return false;
  const hit = cineRecordLandedCache.get(addr);
  if (hit && nowMs - hit.atMs < 5000) return hit.landed;
  let landed = false;
  try { landed = !!ctx.competitionPilotLanded(addr); } catch (_) {}
  cineRecordLandedCache.set(addr, { atMs: nowMs, landed });
  if (cineRecordLandedCache.size > 200) {
    for (const [k, v] of cineRecordLandedCache) if (nowMs - v.atMs > 60000) cineRecordLandedCache.delete(k);
  }
  return landed;
}
// Participant-record landed verdict for the manual subject, plus a live
// status fallback (the record may lag the actual landing). Throttled: the
// lookup scans the competition roster, far too heavy for every camera tick.
function cineManualRecordLanded(addr, nowMs) {
  if (!addr) return false;
  if (cineTourRecordLanded(addr, nowMs)) return true;
  if (typeof ctx.competitionPilotLanded !== 'function') return false;
  // Fallback: live status may show landed before the server record updates.
  try {
    const a = ctx.findAircraftByAddress?.(addr);
    if (a && ctx.getDisplayStatus?.(a) === 'Landed well') return true;
  } catch (_) {}
  return false;
}
// A subject worth filming: the flying action. The standings include retrieve
// cars, ground trackers and pilots who already landed; the tour must not spend
// a segment on them ("it followed pilots driving for a long time"). The cheap
// check (clustering) covers the retrieve flag, vehicle types and live activity
// inference; the full check adds a closed participant record (live only: the
// record is NOW-scoped and would mark a replayed old race entirely landed) and
// a replay ground test (low AGL at road speed is a vehicle even when it
// carries a paraglider instrument).
function cineTourFilmableCheap(c) {
  if (!c) return false;
  try { if (ctx.competitionPilotRetrieve?.(c.addr)) return false; } catch (_) {}
  if (replayOn()) {
    if (Number(c.subject?.aircraftType) === 21) return false; // FANET vehicle
    return true;
  }
  const a = c.subject;
  if (a) {
    try {
      const act = ctx.inferActivityFor?.(a);
      if (act === 'Driving' || act === 'Walking') return false;
    } catch (_) {}
    try {
      const st = ctx.getDisplayStatus?.(a);
      if (st === 'Vehicle' || st === 'Driving') return false;
    } catch (_) {}
  }
  return true;
}
function cineTourFilmable(c, nowMs) {
  if (!cineTourFilmableCheap(c)) return false;
  if (!replayOn() && cineTourRecordLanded(c.addr, nowMs)) return false;
  if (replayOn() && Number.isFinite(c.alt) && Number(c.speedKmh) > 15) {
    const terrain = ctx.rawTerrainMaxM?.(c.lon, c.lat);
    if (Number.isFinite(terrain) && c.alt - terrain < 30) return false; // on the ground at road speed
  }
  return true;
}
function cineTourIsDown(c, nowMs) {
  if (!c) return true;
  if (replayOn()) {
    // A missing replay speed is unknown, not zero: never classify it as landed.
    const spd = c.speedKmh == null ? NaN : Number(c.speedKmh);
    if (!Number.isFinite(spd)) return false;
    return spd < 5 && !(Number(c.climbMps) > 0.3);
  }
  const a = c.subject;
  if (!a) return false;
  // A subject that barely moved for a while is parked for tour purposes even
  // when its status/speed heuristics never say landed.
  const stuckUntil = cineStuckUntil.get(c.addr);
  if (stuckUntil && nowMs < stuckUntil) return true;
  // Sustained-speed bookkeeping runs on EVERY tick, not behind the 30 s verdict
  // cache: cache hits used to skip the timer update, so the intended 30 s
  // sustained condition actually took ~60 s to fire.
  const spd = a.speed == null ? null : Number(a.speed);
  const climbingAway = Number(a.climb) > 0.3; // slow but climbing: thermalling, not parked
  if (Number.isFinite(spd) && spd < 5 && !climbingAway) {
    const since = cineDownSince.get(c.addr) ?? nowMs;
    cineDownSince.set(c.addr, since);
    if (nowMs - since > CINE_DOWN_HOLD_MS) {
      cineDownCache.set(c.addr, { atMs: nowMs, down: true });
      return true;
    }
  } else if (Number.isFinite(spd)) {
    cineDownSince.delete(c.addr);
  }
  const hit = cineDownCache.get(c.addr);
  // A cached "down" verdict is re-checked as soon as the aircraft is moving
  // again (a status-based verdict used to persist 30 s after takeoff).
  if (hit && nowMs - hit.atMs < 30000 &&
      !(hit.down && ((Number.isFinite(spd) && spd >= 5) || climbingAway))) return hit.down;
  let down = false;
  try { if (ctx.getDisplayStatus?.(a) === 'Landed well') down = true; } catch (_) {}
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
    if (!cineTourFilmable(g.rep, nowMs)) continue;
    // Prefer variety: skip the previous visit unless it is the only gaggle.
    if (g.rep.addr === cineTour.lastVisitAddr && groups.length > 2) continue;
    if (!bestGroup || g.score > bestGroup.score) { best = g.rep; bestGroup = g; }
  }
  return best;
}

// Zoom that frames a lat/lon box in the current viewport at a given pitch.
function cineFitZoomForBounds(b, pitchDeg, pad) {
  if (!b || ![b.south, b.west, b.north, b.east].every(Number.isFinite)) return null;
  const vp = ctx.s3dViewportSize?.();
  const width = vp?.width, height = vp?.height;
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
  const pitchRad = pitchDeg * Math.PI / 180;
  const axis = (90 - pitchDeg) * Math.PI / 180;
  const corridorK = 1 / Math.tan(axis - halfFov) - 1 / Math.tan(axis + halfFov);
  const distPx = (0.5 / Math.tan(halfFov)) * height;
  const mppNeeded = Math.max(
    spanE / width,
    spanN / Math.max(1, distPx * Math.cos(pitchRad) * corridorK)
  );
  const mpp = mppNeeded * pad;
  const z = Math.log2(40075016.686 * Math.max(0.05, Math.cos(midLat * Math.PI / 180)) / (512 * mpp));
  return Math.max(6, Math.min(15, z));
}

// Zoom that frames the whole active task in the current viewport (pitch 30).
function cineTaskFitZoom() {
  return cineFitZoomForBounds(ctx.activeTaskBounds?.(), 30, CINE_TOUR_FULLTASK_PAD);
}

// Resolve the tour subject for this tick; null outside competitions.
export function cineTourSubject(nowMs = cinePacedMs) {
  let cands = cineTourCandidates(nowMs);
  if (!cands.length) {
    // Comp replay before the first start (or with an empty slice): hold a
    // whole-task establishing frame instead of subject-less opening shots
    // at whatever the camera happens to face. The pseudo-candidate is
    // forced to kind 'fulltask' below; a real subject takes over through
    // the normal leader logic once candidates appear.
    const b = replayOn() ? ctx.activeTaskBounds?.() : null;
    if (b && [b.south, b.west, b.north, b.east].every(Number.isFinite)) {
      cands = [{ addr: '__fulltask__', lat: (b.south + b.north) / 2, lon: (b.west + b.east) / 2, alt: null, course: null, speedKmh: null, climbMps: null, subject: null }];
    } else { cineTour.addr = null; cineTour.pan = null; return null; }
  }
  const st = cineTour;
  // Leader = first ranked pilot still flying (re-checked every 2 s: a landed
  // leader hands over to the next in the ranking).
  if (nowMs - (st.leaderAtMs || 0) >= 2000 || !st.leaderAddr ||
      !cands.some(c => c.addr === st.leaderAddr)) {
    st.leaderAtMs = nowMs;
    st.leaderAddr = '';
    // Scan the whole ranking: a big goal-finisher stack can put the first
    // airborne pilot well past the top handful. Skip landed, retrieve and
    // ground subjects: the tour films the flying action.
    for (const c of cands) {
      if (!cineTourIsDown(c, nowMs) && cineTourFilmable(c, nowMs)) { st.leaderAddr = c.addr; break; }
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
  // No manual subject: drop the check-in schedule so a later selection starts
  // with a full manual period instead of a stale (already elapsed) timer.
  if (!manualCand) st.nextCheckinMs = 0;
  const elapsed = nowMs - (st.sinceMs || nowMs);

  let wantAddr = st.addr || leader.addr;
  let kind = st.kind || 'leader';
  if (manualCand) {
    if (kind === 'checkin') {
      if (elapsed >= CINE_TOUR_MANUAL_CHECKIN_MS) {
        wantAddr = manualCand.addr; kind = 'manual';
        st.nextCheckinMs = nowMs + CINE_TOUR_MANUAL_PERIOD_MS;
      }
    } else if (st.nextCheckinMs && nowMs >= st.nextCheckinMs && leader.addr !== manualCand.addr) {
      wantAddr = leader.addr; kind = 'checkin';
    } else {
      wantAddr = manualCand.addr; kind = 'manual';
      if (!st.nextCheckinMs) st.nextCheckinMs = nowMs + CINE_TOUR_MANUAL_PERIOD_MS;
    }
  } else if (kind === 'manual' || kind === 'checkin') {
    wantAddr = leader.addr; kind = 'leader'; st.visitStreak = 0;
  } else if (kind === 'fulltask') {
    if (elapsed >= CINE_TOUR_FULLTASK_MS) { st.lastFullTaskMs = nowMs; wantAddr = leader.addr; kind = 'leader'; st.visitStreak = 0; }
  } else if (nowMs - (st.lastFullTaskMs || 0) >= CINE_TOUR_FULLTASK_EVERY_MS && cands.length > 2) {
    wantAddr = leader.addr; kind = 'fulltask';
  } else if (kind === 'visit') {
    // Cut the visit short when the visited pilot is down (not `target`: it is
    // declared after this chain).
    const cur = st.addr ? cineSubjectForAddress(st.addr) : null;
    if (elapsed >= CINE_TOUR_VISIT_MS || cineTourIsDown(cur, nowMs)) {
      // Once the standing leader(s) have landed, or when several comp members
      // are still flying, rotate among other flying members a bit more instead
      // of always returning to the top-ranked still-flying pilot.
      const standingLeaderDown = cands.length > 0 && leader.addr !== cands[0].addr
        && cineTourIsDown(cands[0], nowMs);
      const flyingN = cands.reduce((n, c) => n + (!cineTourIsDown(c, nowMs) && cineTourFilmable(c, nowMs) ? 1 : 0), 0);
      const canRotate = standingLeaderDown || (flyingN > 2 && (st.visitStreak || 0) < 1);
      const visit = canRotate ? cineTourPickVisit(cands, leader.addr, nowMs) : null;
      if (visit && visit.addr !== st.addr) { wantAddr = visit.addr; kind = 'visit'; st.lastVisitAddr = visit.addr; st.visitStreak = (st.visitStreak || 0) + 1; }
      else { wantAddr = leader.addr; kind = 'leader'; st.visitStreak = 0; }
    }
  } else {
    // Leader/other segment: hand over promptly when the current subject is
    // down, otherwise rotate to a gaggle visit after the primary segment.
    const curDown = st.addr ? cineTourIsDown(cineSubjectForAddress(st.addr), nowMs) : true;
    if (curDown) { wantAddr = leader.addr; kind = 'leader'; st.visitStreak = 0; }
    else if (elapsed >= CINE_TOUR_PRIMARY_MS) {
      const visit = cineTourPickVisit(cands, leader.addr, nowMs);
      if (visit) { wantAddr = visit.addr; kind = 'visit'; st.lastVisitAddr = visit.addr; }
    }
  }

  // Pan-test mode: periodically force a switch to the farthest ranked pilot
  // from the current framed position (the longest available pan, for
  // diagnostics captures). Clears once the glide completes.
  if (cinePanTestMode && st.pos && cands.length > 1) {
    if (!st.panTestNextMs) st.panTestNextMs = nowMs + 3000;
    if (nowMs >= st.panTestNextMs && !st.pan) {
      let bestAddr = null, bestD = -1;
      for (const c of cands) {
        if (c.addr === st.addr) continue;
        const dd = ctx.distMeters?.(st.pos.lat, st.pos.lon, c.lat, c.lon) || 0;
        if (dd > bestD) { bestD = dd; bestAddr = c.addr; }
      }
      if (bestAddr) st.panTestAddr = bestAddr;
      st.panTestNextMs = nowMs + 20000;
    }
    if (st.panTestAddr && st.panTestAddr !== st.addr) { wantAddr = st.panTestAddr; kind = 'visit'; }
    else if (st.panTestAddr && !st.pan) st.panTestAddr = null;
  }

  if (wantAddr === '__fulltask__') kind = 'fulltask';
  let target = cineSubjectForAddress(wantAddr) || leader;
  if (kind === 'visit' && target.addr === leader.addr) kind = 'leader';
  // Stagnant subject: if the framed pilot barely moves for 5 s (parked, with
  // no reliable landed status from the feeder), suppress it for 2 min so the
  // next pick rotates on instead of holding one frozen view for a segment.
  // Live only: replay slice positions refresh once per minute, so an
  // unchanged replay position is not evidence of a parked pilot.
  // A climbing subject is never "parked" (a thermal circle into wind can dip
  // below walking pace); that guard is what makes the short 5 s window safe.
  // Speed is deliberately NOT a guard: a parked device can keep a fast last
  // packet and a noisy feeder speed, which is exactly what this detector is for.
  const stillClimb = Number(target.climbMps) || 0;
  const notParked = stillClimb > 0.3;
  if (!replayOn() && !notParked && st.addr && target.addr === st.addr && ctx.distMeters) {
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
  // Glide whenever the framed position is about to jump: a new subject, or a
  // real re-framing. A same-subject whole-task flip barely moves the framed
  // centre any more (the frame keeps the subject centred): the old forced
  // full-length pan was for the centroid-jump design and left a 4.2 s
  // "traveling" flag with no motion — the pose now eases via the full-task
  // tau instead.
  const fullTaskFlip = (kind === 'fulltask') !== (st.kind === 'fulltask');
  if (target.addr !== st.addr || fullTaskFlip) {
    const from = st.pos || { lat: target.lat, lon: target.lon, alt: target.alt, course: target.course };
    const d = ctx.distMeters?.(from.lat, from.lon, target.lat, target.lon) || 0;
    if (target.addr !== st.addr || d > CINE_TOUR_FLIP_MIN_M) {
      // Zoom/angle-aware pacing (Dec 19 2026): at close zoom a fast sweep
      // outruns DEM/satellite tile streaming — the view crosses unloaded
      // tiles (black terrain wedges popping mid-frame) and the subject
      // transits out of frame. Budget the glide by view-direction sweep as
      // well as distance, slowing the sweep rate as zoom rises (visible
      // tile count grows ~4x per level), and stretch it when the target
      // corridor DEM has not arrived yet. Hard cap stays CINE_TOUR_PAN_MS.
      const zoomNow = Number(mapInstance()?.getZoom?.());
      const zoomFactor = Number.isFinite(zoomNow) ? Math.max(0, Math.min(1, (zoomNow - 11) / 3)) : 0;
      const transitBearing = ctx.bearingDeg?.(from.lat, from.lon, target.lat, target.lon);
      let sweepDeg = 0;
      if (Number.isFinite(from.course) && Number.isFinite(transitBearing)) {
        sweepDeg = Math.max(sweepDeg, Math.abs(((transitBearing - from.course + 540) % 360) - 180));
      }
      if (Number.isFinite(from.course) && Number.isFinite(target.course)) {
        sweepDeg = Math.max(sweepDeg, Math.abs(((target.course - from.course + 540) % 360) - 180));
      }
      let durMs = Math.max(2000 + d / 2.5, sweepDeg * (22 + 40 * zoomFactor)) * CINE_MOTION_SCALE;
      if (cineTerrainReady(target.lat, target.lon, target.course) === false) durMs *= 1.5;
      if (cinePanTestMode) durMs *= 2;
      durMs = Math.max(2500 * CINE_MOTION_SCALE, Math.min(cinePanTestMode ? 14000 * CINE_MOTION_SCALE : CINE_TOUR_PAN_MS, durMs));
      st.pan = { from, startMs: nowMs, durMs };
    }
    if (target.addr !== st.addr) {
      // A new subject invalidates the turn-rate history: a heading jump between
      // two pilots divided by one frame reads as a fake turn-rate spike (bank,
      // dutch tilt, false thermalling). A same-subject flip keeps it — the
      // filmed aircraft did not change.
      cinePrevCourseDeg = null; cinePrevCourseMs = 0; cineTurnRateDegS = null;
      cineLoopOrbit = null;
    }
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

  // Whole-task establishing frame: zoom out for context, but keep the subject
  // at the centre. Jumping to the task centroid left the gaggle at the frame
  // edge ("focused on nothing"); the fit zoom alone still gives the context.
  let tLat = target.lat, tLon = target.lon, tAlt = target.alt, fitZoom = null;
  if (kind === 'fulltask') {
    const b = ctx.activeTaskBounds?.();
    if (b && [b.south, b.west, b.north, b.east].every(Number.isFinite)) {
      if (!Number.isFinite(st.fitZoom)) st.fitZoom = cineTaskFitZoom();
      fitZoom = st.fitZoom;
    }
  } else {
    st.fitZoom = null;
  }

  // Replay slice steps: ease the pan TARGET (position + course) on wall time
  // before any glide interpolation, so slice-minute steps are absorbed during
  // tour pans too. Previously the ease (tau 1200, position only) ran only
  // outside pans and course was never eased, so a step arriving mid-glide (or
  // a course step at any time) landed raw in one tick. Tau is WALL time on
  // the paced clock, independent of replay speed: at 50x steps arrive ~every
  // 1.2 s and the ease tracks them continuously (scaling tau by speed was
  // tried and reverted — it trailed the subject by up to a minute of content).
  // A subject change snaps the eased target to the new pilot (the pan from
  // st.pos carries the glide); live mode never eases (fixes stream).
  let cLat = tLat, cLon = tLon, cAlt = tAlt, cCourse = target.course;
  if (replayOn()) {
    const prevTgt = (st.tgt && st.tgt.addr === target.addr) ? st.tgt : null;
    if (prevTgt) {
      const dtMs = Math.max(1, Math.min(200, nowMs - (prevTgt.atMs || nowMs)));
      const kPos = 1 - Math.exp(-dtMs / 1200);
      cLat = prevTgt.lat + (tLat - prevTgt.lat) * kPos;
      const dLonT = (((tLon - prevTgt.lon) + 540) % 360) - 180;
      cLon = prevTgt.lon + dLonT * kPos;
      const wrappedTgtLon = ctx.s3dWrapLon?.(cLon);
      if (Number.isFinite(wrappedTgtLon)) cLon = wrappedTgtLon;
      cAlt = (Number.isFinite(prevTgt.alt) && Number.isFinite(tAlt)) ? prevTgt.alt + (tAlt - prevTgt.alt) * kPos : tAlt;
      if (Number.isFinite(prevTgt.course) && Number.isFinite(target.course)) {
        const kCourse = 1 - Math.exp(-dtMs / 1000);
        const dCourse = ((target.course - prevTgt.course + 540) % 360) - 180;
        cCourse = prevTgt.course + dCourse * kCourse;
      }
      st.tgt = { addr: target.addr, lat: cLat, lon: cLon, alt: cAlt, course: cCourse, atMs: nowMs };
    } else {
      st.tgt = { addr: target.addr, lat: tLat, lon: tLon, alt: tAlt, course: target.course, atMs: nowMs };
    }
  } else {
    st.tgt = null;
  }

  // Glide between subjects: interpolate the framed position (and course).
  let lat = cLat, lon = cLon, alt = cAlt, course = cCourse;
  let traveling = false;
  let travelWeight = 0;
  let travelBox = null;
  if (st.pan) {
    // Tile-streaming hold (Dec 19 2026, mid-pan diag gap=126ms): while the
    // corridor ahead of the glide is unloaded, freeze pan progress (shift
    // startMs forward) instead of sweeping across black terrain wedges.
    // Readiness is probed throttled at the eased position ~30% ahead; total
    // hold bounded to half the pan duration so a dead DEM feed cannot stall
    // the tour forever (the subject keeps flying during a hold).
    if (!st.pan.nextReadyCheckMs || nowMs >= st.pan.nextReadyCheckMs) {
      st.pan.nextReadyCheckMs = nowMs + 250;
      const tNow = Math.max(0, Math.min(1, (nowMs - st.pan.startMs) / st.pan.durMs));
      const tAhead = Math.min(1, tNow + 0.3);
      const eAhead = smootherstep(tAhead);
      const aheadLat = st.pan.from.lat + (cLat - st.pan.from.lat) * eAhead;
      const aheadLonRaw = st.pan.from.lon + ((((cLon - st.pan.from.lon) + 540) % 360) - 180) * eAhead;
      const wrappedAheadLon = ctx.s3dWrapLon?.(aheadLonRaw);
      const aheadLon = Number.isFinite(wrappedAheadLon) ? wrappedAheadLon : ((aheadLonRaw + 540) % 360) - 180;
      st.pan.terrainReady = cineTerrainReady(aheadLat, aheadLon, cCourse);
    }
    if (st.pan.terrainReady === false && (st.pan.holdMs || 0) < st.pan.durMs * 0.5) {
      const shiftMs = st.pan.lastTickMs ? Math.max(0, nowMs - st.pan.lastTickMs) : 0;
      st.pan.startMs += shiftMs;
      st.pan.holdMs = (st.pan.holdMs || 0) + shiftMs;
    }
    st.pan.lastTickMs = nowMs;
    const t = Math.max(0, Math.min(1, (nowMs - st.pan.startMs) / st.pan.durMs));
    // Monotone C2 ease (smootherstep). The old ease carried a 0.05 overshoot
    // for a "deliberate settle", but any overshoot IS a direction reversal at
    // the end of every glide; the reference camera never reverses.
    const e = smootherstep(t);
    lat = st.pan.from.lat + (cLat - st.pan.from.lat) * e;
    const panLon = st.pan.from.lon + ((((cLon - st.pan.from.lon) + 540) % 360) - 180) * e;
    const wrappedLon = ctx.s3dWrapLon?.(panLon);
    lon = Number.isFinite(wrappedLon) ? wrappedLon : ((panLon + 540) % 360) - 180;
    // Default from.alt to cAlt if missing — avoids vertical pop when previous
    // subject had no altitude (common at tour start).
    const fromAlt = Number.isFinite(st.pan.from.alt) ? st.pan.from.alt : cAlt;
    alt = Number.isFinite(cAlt)
      ? fromAlt + (cAlt - fromAlt) * e
      : fromAlt;
    if (Number.isFinite(st.pan.from.course) && Number.isFinite(cCourse)) {
      const d = ((cCourse - st.pan.from.course + 540) % 360) - 180;
      course = st.pan.from.course + d * e;
    }
    traveling = t < 1;
    // Fade the travel pose in over the head and out over the tail of the
    // glide: cutting it in/out in one tick stepped the pitch/zoom/orbit
    // targets right as the camera started or came to rest (the visible
    // stutter at the edges of a scene).
    const fadeIn = Math.max(0, Math.min(1, t / 0.15));
    const fade = Math.max(0, Math.min(1, (t - 0.65) / 0.35));
    const smooth = x => x * x * (3 - 2 * x);
    travelWeight = smooth(fadeIn) * (1 - smooth(fade));
    // Transit corridor (from -> target) for the travel-wide framing fit in
    // cineUpdate: it has no access to the pan state, so the box travels with
    // the subject result. Longitudes are ordered around the wrapped delta so
    // an antimeridian crossing cannot inflate the box to the whole globe.
    const dLon = ((cLon - st.pan.from.lon + 540) % 360) - 180;
    travelBox = {
      south: Math.min(st.pan.from.lat, cLat),
      north: Math.max(st.pan.from.lat, cLat),
      west: st.pan.from.lon + Math.min(0, dLon),
      east: st.pan.from.lon + Math.max(0, dLon),
    };
    if (!traveling) st.pan = null;
  }
  if (!Number.isFinite(course)) course = Number.isFinite(st.pos?.course) ? st.pos.course : null;
  if (!Number.isFinite(course) && st.pan) course = ctx.bearingDeg?.(st.pan.from.lat, st.pan.from.lon, cLat, cLon);

  st.pos = { lat, lon, alt, course };
  return {
    addr: target.addr, lat, lon, alt, course,
    speedKmh: target.speedKmh, climbMps: target.climbMps,
    subject: target.subject, kind, traveling, travelWeight, travelBox, fitZoom
  };
}

// A cinematic shot may only be entered when the DEM under the subject and the
// corridor ahead is loaded: chase rides the terrain, and switching to a pose
// over unloaded tiles shows a missing/flat surface until the tiles arrive.
// Querying also primes MapLibre's DEM tile loading for that corridor.
export function cineTerrainReady(lat, lon, headingDeg) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return true;
  if (ctx.rawTerrainMaxM?.(lon, lat) == null) return false;
  // Probe the corridor AHEAD plus the terrain around the eye: a cut to an
  // orbit, side profile or below shot frames what is behind and beside the
  // subject too, and an unloaded tile there hitches mid-glide.
  const probes = Number.isFinite(headingDeg)
    ? [[headingDeg, 500], [headingDeg, 1500], [headingDeg + 180, 500], [headingDeg + 90, 500], [headingDeg - 90, 500]]
    : [[0, 500]];
  for (const [dirDeg, dM] of probes) {
    const pt = ctx.stationRangePointKm?.(lat, lon, dirDeg, dM / 1000);
    if (pt && ctx.rawTerrainMaxM?.(pt[1], pt[0]) == null) return false;
  }
  return true;
}

// Numeric helpers shared by scoring and camera math.
const numOr = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const norm180 = deg => ((((deg + 180) % 360) + 360) % 360) - 180;
// C2-continuous ease: zero velocity AND zero acceleration at both ends. Used
// for camera travel where a C1 ease (smoothstep) still shows a tiny
// acceleration step at the edges, and where any overshoot would read as a
// direction reversal (the reference camera language never reverses).
const smootherstep = t => t * t * t * (t * (t * 6 - 15) + 10);

// Sun position for lighting-aware composition (rough approximation, good
// enough for cinematography). Returns { bearingDeg (0=N, 90=E), elevDeg } or
// null when the sun is more than 6 deg below the horizon (no usable light).
export function cineSunPosition(lat, lon, timeMs) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(timeMs)) return null;
  const d = new Date(timeMs);
  const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
  const decl = -23.44 * Math.cos((360/365) * (dayOfYear + 10) * Math.PI/180) * Math.PI/180;
  const utcHour = d.getUTCHours() + d.getUTCMinutes()/60 + d.getUTCSeconds()/3600;
  const hourAngle = (utcHour - 12) * 15 * Math.PI/180 + lon * Math.PI/180;
  const latRad = lat * Math.PI/180;
  const elev = Math.asin(Math.sin(latRad)*Math.sin(decl) + Math.cos(latRad)*Math.cos(decl)*Math.cos(hourAngle));
  const elevDeg = elev * 180/Math.PI;
  if (elevDeg <= -6) return null; // no usable light
  const az = Math.atan2(
    -Math.sin(hourAngle),
    Math.tan(decl)*Math.cos(latRad) - Math.sin(latRad)*Math.cos(hourAngle)
  );
  return { bearingDeg: ((az * 180/Math.PI) % 360 + 360) % 360, elevDeg };
}

// Light quality from solar elevation: golden hour is a real range (0..15 deg),
// not merely "sun above the horizon".
export function cineLightBucket(elevDeg) {
  if (!Number.isFinite(elevDeg)) return 'none';
  if (elevDeg > 55) return 'midday';
  if (elevDeg > 15) return 'day';
  if (elevDeg > 0) return 'golden';
  return 'blue';
}

// Ridge detection ahead: returns {detected: true, bearing, distanceM, heightM,
// rangeM} when a significant ridge is ahead along the current heading.
function cineDetectRidgeAhead(lat, lon, headingDeg, speedKmh) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(headingDeg)) return null;
  const lookAheadM = Math.max(800, speedKmh * 100); // scale with speed
  const rangeM = Math.max(2000, lookAheadM);
  // One terrain query for the subject, reused by every look-ahead sample.
  const here = ctx.rawTerrainMaxM?.(lon, lat);
  if (here == null) return null;
  for (const dM of [500, 1200, 2000, lookAheadM]) {
    const pt = ctx.stationRangePointKm?.(lat, lon, headingDeg, dM / 1000);
    if (!pt) continue;
    const floor = ctx.rawTerrainMaxM?.(pt[1], pt[0]);
    if (floor != null && floor - here > 120) {
      return { detected: true, bearing: headingDeg, distanceM: dM, heightM: floor - here, rangeM };
    }
  }
  return null;
}

// Ridge detection is queried by both scoring and the shot behaviour each tick,
// with up to four DEM samples per call: throttle to 500 ms and re-use the
// result while the position (~100 m grid), heading (~10 deg), and speed bucket hold.
function cineRidgeAhead(lat, lon, headingDeg, speedKmh, nowMs) {
  const c = cineRidgeCache;
  const rl = Math.round(numOr(lat, 0) * 1000), ro = Math.round(numOr(lon, 0) * 1000);
  const rh = Math.round(numOr(headingDeg, 0) / 10) * 10;
  const rs = Math.round(numOr(speedKmh, 0) / 10) * 10; // speed bucket (10 km/h)
  if (nowMs - c.atMs < 500 && c.lat === rl && c.lon === ro && c.heading === rh && c.speed === rs) return c.result;
  const result = cineDetectRidgeAhead(lat, lon, headingDeg, speedKmh);
  cineRidgeCache = { atMs: nowMs, lat: rl, lon: ro, heading: rh, speed: rs, result };
  return result;
}

// Shared flight-state derivation: one set of thresholds for narrative phases,
// shot scoring and camera behaviour (they used to disagree, e.g. landing at
// climb < -1 in scoring vs < -0.5 in the camera path).
// Local great-circle distance for the thermal pivot (ctx.distMeters may not be
// injected in every host; a flat fallback is fine at thermal scale).
function cineDistM(aLat, aLon, bLat, bLon) {
  if (typeof ctx.distMeters === 'function') return ctx.distMeters(aLat, aLon, bLat, bLon);
  const kx = 111320 * Math.cos(aLat * Math.PI / 180);
  return Math.hypot((bLat - aLat) * 111320, (bLon - aLon) * kx);
}

function cineFlightState(inp, aglM) {
  const alt = numOr(inp.altM ?? inp.alt, 0);
  const climb = numOr(inp.climbMps, 0);
  const speed = Math.max(0, numOr(inp.speedKmh, 30));
  const turn = Math.abs(cineTurnRateDegS || 0);
  const thermalling = (climb > 1.2 && turn > 3) || turn > 8;
  const descending = climb < -0.5;
  const landing = aglM < 200 && speed < 25 && descending;
  // Final glide: high speed, straight, steady sink, low but airborne. A
  // distinct high-tension transition between the last thermal and the landing.
  // Computed HERE (not in each consumer) so narrative gating and shot scoring
  // can never disagree on what counts as final glide.
  const finalGlide = !thermalling && climb < -0.5 && climb > -4 && speed > 45 && aglM > 80 && aglM < 800;
  return { alt, aglM, climb, speed, turn, thermalling, descending, landing, finalGlide };
}

// Narrative phase progression based on flight milestones (not wall-clock alone).
// Phases: opening -> development -> climax -> resolution
// Transitions triggered by: first thermal, first ridge, final glide detect,
// straight glide energy spent, landing. A long-time fallback keeps phases moving.
function cineUpdateNarrativePhase(inp, dtMs, aglM, nowMs) {
  const { aglM: agl, climb, speed, thermalling, finalGlide } = cineFlightState(inp, aglM);
  const dt = Math.max(1, Math.min(400, Number(dtMs) || 16));
  cinePhaseTimer += dt;

  // Detect milestones (ridge query shares the throttled cache with scoring)
  const ridge = cineRidgeAhead(inp.lat, inp.lon, inp.course, speed, nowMs);
  if (!cineFirstThermal && thermalling && climb > 1.5) cineFirstThermal = true;
  if (!cineFirstRidge && ridge) cineFirstRidge = true;
  if (!cineFinalGlideDetected && finalGlide) cineFinalGlideDetected = true;
  // Any climb kills the final-glide assumption (you don't climb on final):
  // a mid-flight dolphin glide (fast sink between thermals is
  // final-glide-shaped) latches the milestone, and the next climb self-heals
  // it instead of collapsing the arc to resolution for the rest of the flight.
  if (cineFinalGlideDetected && climb > 0.5) cineFinalGlideDetected = false;

  // Phase transitions based on milestones + flight structure
  if (cineNarrativePhase === 'opening') {
    // Exit opening on first thermal, first ridge, or climbing above 500m AGL
    if (cineFirstThermal || cineFirstRidge || agl > 500) {
      cineNarrativePhase = 'development'; cinePhaseTimer = 0;
    }
  } else if (cineNarrativePhase === 'development') {
    // Enter climax on strong thermal, high-speed ridge run, or final glide
    if (thermalling && climb > 2) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
    else if (ridge && speed > 50) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
    else if (cineFinalGlideDetected) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
    // Fallback: after 3 min of development, force climax (long ridge soaring etc.)
    else if (cinePhaseTimer > 180000) { cineNarrativePhase = 'climax'; cinePhaseTimer = 0; }
  } else if (cineNarrativePhase === 'climax') {
    // Enter resolution on final glide, low/slow near ground, or straight glide
    // at speed (energy spent: the arc winds down after the last climb).
    if (cineFinalGlideDetected) { cineNarrativePhase = 'resolution'; cinePhaseTimer = 0; }
    else if (agl < 200 && speed < 20) { cineNarrativePhase = 'resolution'; cinePhaseTimer = 0; }
    else if (!thermalling && climb < 0.5 && speed > 40) { cineNarrativePhase = 'resolution'; cinePhaseTimer = 0; }
  } else if (cineNarrativePhase === 'resolution') {
    // Resolution is a mood: new thermal climb restarts development
    // Long quiet stretch falls back to opening (new flight day)
    if (thermalling && climb > 1.2) { cineNarrativePhase = 'development'; cinePhaseTimer = 0; }
    else if (cinePhaseTimer > 120000) { cineNarrativePhase = 'opening'; cinePhaseTimer = 0; }
  }
}

// Sun-side framing: returns preferred orbit offset (deg) to keep the subject
// lit. `orbit` is relative to the aircraft heading, so the absolute sun
// bearing must be brought into the same frame before comparing. The modulo is
// sign-safe: JS `%` keeps the sign, which clamped unwrapped loop orbits to +30.
function cineSunSideOffset(sunBearingDeg, courseDeg, currentOrbit) {
  if (!Number.isFinite(sunBearingDeg)) return 0;
  const sunRel = sunBearingDeg - (Number.isFinite(courseDeg) ? courseDeg : 0);
  const ideal = norm180(sunRel - numOr(currentOrbit, 0) - 90); // deviation from ideal side-light
  // Gain 0.6 (was 0.3): 90° error now nudges 54° over a few seconds, perceptible.
  return Math.max(-30, Math.min(30, -ideal * 0.6));
}

// High-replay scene gate (Dec 24 2026, user directive): at >=10x replay the
// fast-panning scenes (loop/spiral/flyby/wingtip-orbit/whip) cannot keep the
// subject framed - their orbit sweeps span hundreds of content-seconds per
// wall second while the pan caps are deliberately slow. The auto director
// (and storyboard switches) must not select them at high replay speed;
// manual pins still win. Exported for unit-cine.
export function cineReplayUnsafeShot(id, replaySpeed) {
  if (!(Number(replaySpeed) >= 10)) return false;
  const def = CINE_SHOTS[id];
  // lead_approach measured 55.8% in-view at 50x (entry swing to orbit 160
  // exits left for seconds of wall time) vs 100% at 20x - gated only >=40x.
  if (id === 'lead_approach' && Number(replaySpeed) >= 40) return true;
  return !!(def && (def.loop || def.spiral || def.flyby || def.wingtipOrbit || def.fastPan));
}
// Shot scoring with narrative awareness, terrain anticipation, and variety.
function cineScoreShots(inp, nowMs, aglM) {
  const { aglM: agl, climb, speed, thermalling, descending, landing, finalGlide } = cineFlightState(inp, aglM);
  const turn = Math.abs(cineTurnRateDegS || 0);
  const ridge = cineRidgeAhead(inp.lat, inp.lon, inp.course, speed, nowMs);
  // Use eased gaggle count (cineGaggleSmooth) to prevent pitch jog from raw count steps
  const gaggle = { n: cineGaggleSmooth };
  const isGaggle = gaggle.n > 1;
  const nearCloudBase = agl > 2000 && climb > 0.5;
  const light = cineLightBucket(cineSunCached?.elevDeg);
  const goldenHour = light === 'golden' || light === 'blue';

  const scores = {};

  // --- ESTABLISHING / ENVIRONMENTAL ---
  // wide_establishing used to open at 8 and, with the opening-phase +3, beat
  // every air-to-air shot for minutes (user report: mostly top views).
  scores.wide_establishing = (cineNarrativePhase === 'opening') ? 5 : 2;
  scores.godseye = (cineNarrativePhase === 'opening' && agl > 1500) ? 5 : 1;

  // --- INTIMATE / CHARACTER ---
  scores.trail_classic = 4 + (speed > 40 ? 1 : 0);
  scores.side_profile = (!thermalling && speed > 25) ? 6 : 1;
  scores.hero_low = (speed > 30 && agl < 500) ? 6 : 1;
  scores.lead_approach = (speed > 35) ? 5 : 2;
  // Fly-by needs a straight, moving subject: it approaches head-on and passes.
  // Cruise orbit: a straight glide is the one time a slow full orbit reads
  // well (and the only regular way the subject is seen from the FRONT).

  // --- DYNAMIC / ACTION ---
  // Repeating the thermal orbit during one long thermal reads as a single
  // stuck scene (user report Dec 22 2026). The generic variety penalty only
  // looks 4 shots back, so a thermal orbit that keeps winning left the camera
  // on the same loop for most of the climb; each recent pick lowers the score
  // further so other framings get their turn, with a floor that still keeps it
  // in rotation for a genuinely fresh thermal.
  const recentThermalOrbits = cineShotHistory.slice(-6).filter(s => s === 'orbit_thermal').length;
  scores.orbit_thermal = thermalling
    ? Math.max(1, 7 + Math.min(4, gaggle.n) - recentThermalOrbits * 3)
    : 0;

  // --- DRAMATIC / STYLIZED ---
  scores.below_glider = (agl > 300 && speed > 25) ? 6 : 1;
  scores.wingtip = (speed > 30 && !thermalling) ? 5 : 1;
  scores.wingtip_orbit = (!thermalling && speed > 25 && turn < 12) ? 5 : 0;
  scores.thermal_stack = (thermalling && gaggle.n > 2) ? 7 : 0;
  scores.ridge_soar = (ridge && speed > 30) ? 9 : 0;
  scores.flyby = (!thermalling && speed > 25 && turn < 12) ? 6 : 0;

  // --- GAGGLE / FORMATION ---

  // --- LANDING / FINALE ---
  scores.landing_approach = landing ? 10 : 0;

  // --- INTIMATE DETAILS ---

  // Variety penalty: don't repeat recent shots.
  const recent = cineShotHistory.slice(-4);
  for (const id of CINE_SHOT_IDS) {
    const count = recent.filter(s => s === id).length;
    if (count > 0) scores[id] = (scores[id] || 0) - count * 2.5;
  }
  // Shot-family contrast: staying in one family (trail_classic -> trail_tight)
  // is a flat jump cut even when the shot IDs differ. Landing is exempt (the
  // finale is deliberately continuous).
  const curFamily = CINE_SHOTS[cineShot]?.family;
  if (curFamily && curFamily !== 'landing') {
    for (const id of CINE_SHOT_IDS) {
      if (id !== cineShot && CINE_SHOTS[id]?.family === curFamily) scores[id] = (scores[id] || 0) - 1.5;
    }
  }
  // Viewing-direction contrast: penalize candidates at a similar elevation to
  // the current shot so the director alternates top-down and air-to-air
  // framings instead of chaining establishing shots. Landing is exempt: the
  // finale is deliberately one continuous sequence (same as family contrast).
  const curPitch = Number(CINE_SHOTS[cineShot]?.pitch);
  if (Number.isFinite(curPitch)) {
    for (const id of CINE_SHOT_IDS) {
      if (id === cineShot || CINE_SHOTS[id]?.family === 'landing') continue;
      scores[id] = (scores[id] || 0) + cinePitchDiversityPenalty(curPitch, CINE_SHOTS[id]?.pitch);
    }
  }
  // Orbit contrast: the same seat (front / side / behind within 25 deg) on two
  // consecutive shots reads as one long take from one viewpoint, even when the
  // pitch changed. Penalize candidates orbiting close to the current angle.
  const curOrbit = Number(CINE_SHOTS[cineShot]?.orbit);
  if (Number.isFinite(curOrbit)) {
    for (const id of CINE_SHOT_IDS) {
      if (id === cineShot || CINE_SHOTS[id]?.family === 'landing') continue;
      const o = Number(CINE_SHOTS[id]?.orbit);
      if (!Number.isFinite(o)) continue;
      const diff = Math.abs(((o - curOrbit + 540) % 360) - 180);
      if (diff < CINE_ORBIT_DIVERSITY_DEG) scores[id] = (scores[id] || 0) - CINE_ORBIT_DIVERSITY_PENALTY;
    }
  }

  // Gaggle visit: favour shots that circle the group.
  if (inp.tourVisit) {
    scores.side_profile += 1;
  }

  // Leader segment with company: once in a while, a slow orbit around the
  // leading gaggle (orbit_wide frames the group centroid and loops at ~7 deg/s
  // — the deliberate slow orbit; the variety penalty keeps it occasional).
  if (inp.tourSubject && !inp.tourVisit && gaggle.n > 1) {
    // (gaggle orbit shot removed)
  }

  // Tour travel: the framed centre is gliding to the next subject, so tight
  // detail shots would cut mid-pan. Hold a transitional wide/medium angle.
  // (detail shots removed; no-op)

  // Tour: the camera is a slow gimbal mount on a helicopter. Frantic snap
  // shots (whip pan, crash zoom) read as sudden turns and quick fly-aways,
  // so they are suppressed while the tour owns the subject.
  if (inp.tourSubject) {
    // (frantic snap shots removed)
  }

  // Whole-task establishing frame: the pose is deliberately wide for the full
  // 12 s, so a tight detail shot would mislabel what is on screen. The old
  // forced entry pan accidentally suppressed these for its 4.2 s; make the
  // suppression explicit for the whole frame.
  if (inp.fullTask) {
    // (detail shots removed; no-op)
  }

  // Final glide escalation.
  if (finalGlide) {
    scores.lead_approach += 2;
    scores.hero_low += 2;
  }

  // Narrative phase bonuses
  if (cineNarrativePhase === 'opening') {
    scores.wide_establishing += 3;
    scores.godseye += 2;
  } else if (cineNarrativePhase === 'development') {
    scores.trail_classic += 1;
    scores.side_profile += 1;
    scores.orbit_thermal += 1;
  } else if (cineNarrativePhase === 'climax') {
    scores.hero_low += 2;
  } else if (cineNarrativePhase === 'resolution') {
    scores.landing_approach += 3;
    scores.wide_establishing += 1;
  }

  // Top-down is rationed (user directive): god's eye at most once per 5 min.
  // Applied after every bonus so the opening-phase boost cannot outvote it.
  if (nowMs - cineLastGodseyeMs < CINE_GODSEYE_MIN_GAP_MS) scores.godseye = 0;

  // High-replay gate: fast-panning scenes cannot hold framing at >=10x
  // (measured Dec 24: loop/flyby entries account for most replay outs).
  if (Number(inp?.replaySpeed) >= 10) {
    for (const id of Object.keys(scores)) {
      if (cineReplayUnsafeShot(id, inp.replaySpeed)) scores[id] = -999;
    }
  }

  return { scores, ridge, gaggle, thermalling, landing, descending, goldenHour, light, finalGlide };
}

// Pick best shot with terrain gating and hysteresis. `forceSwitch` (the max
// shot hold) excludes the current shot so a scene is guaranteed to end.
// Exported for unit-cine.
export function cinePickBestShot(scoreObj, nowMs, forceSwitch = false) {
  let best = forceSwitch ? null : cineShot, bestScore = -Infinity;
  for (const id of CINE_SHOT_IDS) {
    if (forceSwitch && id === cineShot) continue;
    // A force-switch must never land on the landing finale unless the flight
    // state is actually landing (Dec 25 2026 trace: the resolution bonus +
    // landing's penalty exemptions won a force pick at ~2600m AGL, swinging
    // pitch 76°->20° mid-flight). Urgent-landing cuts still reach it: they
    // are not force-switches and `landing` is true there by construction.
    if (forceSwitch && CINE_SHOTS[id]?.family === 'landing' && !scoreObj.landing) continue;
    let s = scoreObj.scores[id] || 0;
    // Post-dramatic cooldown: penalize dramatic shots for a couple of cycles
    // after a dramatic shot, to create "breathing room".
    if (cineDramaticCooldown > 0 && CINE_SHOTS[id]?.family === 'dramatic') {
      s -= 5; // strong penalty during cooldown
    }
    if (s > bestScore) { bestScore = s; best = id; }
  }
  if (best == null) best = cineShot;
  // Hysteresis: require meaningful improvement to switch
  const currentScore = scoreObj.scores[cineShot] || 0;
  if (!forceSwitch && best !== cineShot && bestScore < currentScore + 1.5) best = cineShot;
  return { shot: best, score: bestScore, ...scoreObj };
}

// Dominant reason a shot won: surfaces in diagnostics so tuning the scoring
// weights does not require guessing.
function cinePickReason(shot, s) {
  const def = CINE_SHOTS[shot] || {};
  if (def.family === 'landing' || s.landing) return 'landing';
  if (s.ridge && shot === 'ridge_hug') return 'ridge';
  if (s.gaggle?.n > 1 && def.family === 'gaggle') return 'gaggle';
  if (s.goldenHour && shot === 'below_glider') return 'golden_hour';
  if (s.finalGlide && (shot === 'lead_approach' || shot === 'hero_low')) return 'final_glide';
  const curFamily = CINE_SHOTS[cineShot]?.family;
  if (curFamily && def.family && def.family !== curFamily) return 'variety';
  return 'score';
}

// Shared shot-switch side effects (auto scoring and storyboard playback must
// transition identically). No UI call here: the app refreshes the button from
// its own 1 s sync. (Calling app.js's syncCineButton from this module threw
// and killed the camera rAF loop on every shot change.)
function cineApplyShotSwitch(newShot, nowMs, scoreObj) {
  cineLastReason = scoreObj ? cinePickReason(newShot, scoreObj) : 'storyboard';
  if (newShot === 'godseye') cineLastGodseyeMs = nowMs; // start the 5 min ration
  const newDef = CINE_SHOTS[newShot];
  const wasLooping = CINE_SHOTS[cineShot]?.loop;
  const willLoop = newDef?.loop;
  // Post-dramatic cooldown: after a dramatic shot, bias away from dramatic
  // for 2 shot cycles to create breathing room.
  if (newDef?.family === 'dramatic') {
    cineDramaticCooldown = 2;
  } else if (cineDramaticCooldown > 0) {
    cineDramaticCooldown--;
  }
  // Preserve loop phase when transitioning between looping shots:
  // cinePose.orbit already has drift applied; capture clean base instead.
  if (!(wasLooping && willLoop)) {
    cineLoopOrbit = null;
  }
  cineVertigoActive = false;
  cineWhipActive = false;
  // A shot switch re-arms the zoom hysteresis: the new shot's framing may
  // legitimately reverse the previous move at once.
  cineZoomLatch = null; cineZoomLatchDir = 0; cineZoomLatchAtMs = 0;
  cineShot = newShot;
  cineShotSinceMs = nowMs;
  cineShotHistory.push(cineShot);
  if (cineShotHistory.length > 12) cineShotHistory.shift();
}

// --- Storyboard (replay precompute, STL pattern) ---------------------------
// For a replay focus track whose whole flight is known up front, run the
// director's scoring once over content time and record shot segments. Playback
// then consumes segments as a pure function of the playhead (deterministic
// under scrub/speed), while pose easing stays wall-paced. Focused subject
// only in v1: tour subjects remain reactive. ?cineStoryboard=0 disables.
const CINE_STORYBOARD_DISABLED = (() => {
  try { return new URLSearchParams(globalThis.location?.search || '').get('cineStoryboard') === '0'; }
  catch (_) { return false; }
})();
const STORYBOARD_SAMPLE_MS = 1000;
const STORYBOARD_MAX_SAMPLES = 21600;
const cineStoryboards = new WeakMap();
export function cineSetStoryboardFor(points, sb) {
  if (points && typeof points === 'object') cineStoryboards.set(points, sb || null);
}
export function cineStoryboardFor(points) {
  return (points && typeof points === 'object') ? (cineStoryboards.get(points) || null) : null;
}
// Segment covering content time tsMs (clamped to the first segment before it).
export function cineStoryboardAt(sb, tsMs) {
  if (!sb || !Array.isArray(sb.segments) || !sb.segments.length || !Number.isFinite(tsMs)) return null;
  const segs = sb.segments;
  let lo = 0, hi = segs.length - 1;
  if (tsMs <= segs[0].tMs) return segs[0];
  while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (segs[mid].tMs <= tsMs) lo = mid; else hi = mid; }
  return segs[lo + 1] && segs[lo + 1].tMs <= tsMs ? segs[lo + 1] : segs[lo];
}
// Snapshot/restore of all director state the builder sim touches, so building
// a storyboard can never destroy a live/pinned session (review I1/I2: the
// bare resets also poisoned the godseye ration with content-epoch time).
function cineSnapshotDirector() {
  return {
    cineShot, cineShotSinceMs, cineAuto, cineManualUntilMs, cineManualBlendUntilMs,
    cineNextScoreMs, cineLastReason, cineLastGodseyeMs, cineShotHistory: [...cineShotHistory],
    cineLoopOrbit, cineVertigoActive, cineVertigoBaseForward,
    cineWhipActive, cineWhipBaseOrbit, cineWhipDelta, cineWhipDir,
    cineZoomLatch, cineZoomLatchDir, cineZoomLatchAtMs, cineZoomTargetSmooth,
    cineZoomMoveAcc, cineZoomSettleUntilMs, cineGaggleSmooth,
    cineWideSinceMs, cineWideSpent, cineWideCloseSinceMs, cineDramaticCooldown,
    cineNarrativePhase, cinePhaseTimer, cineFirstThermal, cineFirstRidge, cineFinalGlideDetected,
    cineTurnRateDegS, cinePrevCourseDeg, cinePrevCourseMs, cinePrevContentStepMs,
    cineLockW, cineLockAccumDeg, cineLockSign, cineLockTotalDeg, cineLockRearm,
    cineLockPivot, cineLockCore, cineLockSamples: [...cineLockSamples], cineLockSampleAtMs, cineLockContentAtMs,
    cineTerrainOk, cineTerrainCheckAtMs, cineTerrainBlockedSinceMs, cineLastLanding,
    cineSunCached, cineSunCheckAtMs, cineSunContentMs, cineGaggle: { ...cineGaggle },
    cineDownSince: new Map(cineDownSince), cineDownCache: new Map(cineDownCache),
    cineStuckUntil: new Map(cineStuckUntil), cineRecordLandedCache: new Map(cineRecordLandedCache),
    cineRidgeCache: { ...cineRidgeCache }, cineTerrainHereCache: { ...cineTerrainHereCache },
    cineReplayPointIndex: { ...cineReplayPointIndex }, cineCandCache: { ...cineCandCache },
    cineDriftScale, cinePoseBaseOrbit, cinePose: { ...cinePose }, cineLastStep: { ...cineLastStep },
    cinePacedMs, cineLastWallMs, cineLastTickMs,
    cineSlowmoArmed, cineSlowmoHoldMs, cineSlowmoMs,
    cineSubjectLostCount, cineSubjectLastLoss,
    cineTour: { ...cineTour }, cineTourOrder: { ...cineTourOrder }, cineSelectionPool,
  };
}
function cineRestoreDirector(s) {
  cineShot = s.cineShot; cineShotSinceMs = s.cineShotSinceMs; cineAuto = s.cineAuto;
  cineManualUntilMs = s.cineManualUntilMs; cineManualBlendUntilMs = s.cineManualBlendUntilMs;
  cineNextScoreMs = s.cineNextScoreMs; cineLastReason = s.cineLastReason; cineLastGodseyeMs = s.cineLastGodseyeMs;
  cineShotHistory = s.cineShotHistory;
  cineLoopOrbit = s.cineLoopOrbit; cineVertigoActive = s.cineVertigoActive; cineVertigoBaseForward = s.cineVertigoBaseForward;
  cineWhipActive = s.cineWhipActive; cineWhipBaseOrbit = s.cineWhipBaseOrbit; cineWhipDelta = s.cineWhipDelta; cineWhipDir = s.cineWhipDir;
  cineZoomLatch = s.cineZoomLatch; cineZoomLatchDir = s.cineZoomLatchDir; cineZoomLatchAtMs = s.cineZoomLatchAtMs;
  cineZoomTargetSmooth = s.cineZoomTargetSmooth; cineZoomMoveAcc = s.cineZoomMoveAcc;
  cineZoomSettleUntilMs = s.cineZoomSettleUntilMs; cineGaggleSmooth = s.cineGaggleSmooth;
  cineWideSinceMs = s.cineWideSinceMs; cineWideSpent = s.cineWideSpent; cineWideCloseSinceMs = s.cineWideCloseSinceMs;
  cineDramaticCooldown = s.cineDramaticCooldown;
  cineNarrativePhase = s.cineNarrativePhase; cinePhaseTimer = s.cinePhaseTimer;
  cineFirstThermal = s.cineFirstThermal; cineFirstRidge = s.cineFirstRidge; cineFinalGlideDetected = s.cineFinalGlideDetected;
  cineTurnRateDegS = s.cineTurnRateDegS; cinePrevCourseDeg = s.cinePrevCourseDeg;
  cinePrevCourseMs = s.cinePrevCourseMs; cinePrevContentStepMs = s.cinePrevContentStepMs;
  cineLockW = s.cineLockW; cineLockAccumDeg = s.cineLockAccumDeg; cineLockSign = s.cineLockSign;
  cineLockTotalDeg = s.cineLockTotalDeg; cineLockRearm = s.cineLockRearm;
  cineLockPivot = s.cineLockPivot; cineLockCore = s.cineLockCore; cineLockSamples = s.cineLockSamples;
  cineLockSampleAtMs = s.cineLockSampleAtMs; cineLockContentAtMs = s.cineLockContentAtMs;
  cineTerrainOk = s.cineTerrainOk; cineTerrainCheckAtMs = s.cineTerrainCheckAtMs; cineTerrainBlockedSinceMs = s.cineTerrainBlockedSinceMs;
  cineLastLanding = s.cineLastLanding;
  cineSunCached = s.cineSunCached; cineSunCheckAtMs = s.cineSunCheckAtMs; cineSunContentMs = s.cineSunContentMs;
  cineGaggle = s.cineGaggle;
  cineDownSince = s.cineDownSince; cineDownCache = s.cineDownCache; cineStuckUntil = s.cineStuckUntil;
  cineRecordLandedCache = s.cineRecordLandedCache;
  cineRidgeCache = s.cineRidgeCache; cineTerrainHereCache = s.cineTerrainHereCache;
  cineReplayPointIndex = s.cineReplayPointIndex; cineCandCache = s.cineCandCache;
  cineDriftScale = s.cineDriftScale; cinePoseBaseOrbit = s.cinePoseBaseOrbit;
  cinePose = s.cinePose; cineLastStep = s.cineLastStep;
  cinePacedMs = s.cinePacedMs; cineLastWallMs = s.cineLastWallMs; cineLastTickMs = s.cineLastTickMs;
  cineSlowmoArmed = s.cineSlowmoArmed; cineSlowmoHoldMs = s.cineSlowmoHoldMs; cineSlowmoMs = s.cineSlowmoMs;
  cineSubjectLostCount = s.cineSubjectLostCount; cineSubjectLastLoss = s.cineSubjectLastLoss;
  cineTour = s.cineTour; cineTourOrder = s.cineTourOrder; cineSelectionPool = s.cineSelectionPool;
}

// Build shot segments by simulating the scoring path over enriched samples in
// content time. Director state is snapshotted and restored around the sim.
// signals: {terrainReadyAt(tsMs, sample), aglAt(tsMs, sample), baseZoom}.
export function buildCineStoryboard(samples, signals = {}) {
  if (CINE_STORYBOARD_DISABLED) return null;
  if (!Array.isArray(samples) || samples.length < 2) return null;
  const tStart = samples[0].tsMs, tEnd = samples[samples.length - 1].tsMs;
  if (!Number.isFinite(tStart) || !Number.isFinite(tEnd) || tEnd <= tStart) return null;
  const stepMs = Math.max(STORYBOARD_SAMPLE_MS, Math.ceil(((tEnd - tStart) / STORYBOARD_MAX_SAMPLES) / 1000) * 1000);
  const directorSnap = cineSnapshotDirector();
  cineResetDirector();
  cineShot = 'trail_classic';
  cineShotSinceMs = 0;
  const segments = [];
  const milestones = { firstThermalMs: null, firstRidgeMs: null, finalGlideMs: null };
  let prevTs = null, prevCourse = null, prevCum = null;
  let lockAcc = 0, lockSign = 0, lockW = 0, lockRearm = false;
  let curSeg = null;
  let targetTs = tStart;
  for (const s of samples) {
    if (!Number.isFinite(s.tsMs) || s.tsMs < targetTs) continue;
    const ts = s.tsMs;
    const dtMs = prevTs == null ? stepMs : Math.max(1, ts - prevTs);
    targetTs = ts + stepMs;
    const course = Number.isFinite(s.courseDeg) ? s.courseDeg : null;
    if (course != null && prevCourse != null && prevTs != null && ts > prevTs) {
      const d = ((course - prevCourse + 540) % 360) - 180;
      const raw = Math.max(-90, Math.min(90, d / Math.max(0.001, (ts - prevTs) / 1000)));
      cineTurnRateDegS = cineTurnRateDegS == null ? raw : cineTurnRateDegS + (raw - cineTurnRateDegS) * 0.3;
    }
    if (course != null) prevCourse = course;
    let speedKmh = Number.isFinite(s.speedKmh) ? s.speedKmh : 40;
    if (prevCum != null && Number.isFinite(s.cumDistM) && prevTs != null && ts > prevTs) {
      speedKmh = Math.max(0, (s.cumDistM - prevCum) / ((ts - prevTs) / 1000) * 3.6);
    }
    if (Number.isFinite(s.cumDistM)) prevCum = s.cumDistM;
    const altM = Number.isFinite(s.altSmM) ? s.altSmM : s.alt;
    const aglM = signals.aglAt ? signals.aglAt(ts, s)
      : (Number.isFinite(s.aglM) ? s.aglM : (Number.isFinite(altM) ? Math.max(0, altM) : 0));
    const inp = {
      lat: s.lat, lon: s.lon, course, altM,
      speedKmh, climbMps: Number.isFinite(s.climbMps) ? s.climbMps : 0,
      baseZoom: signals.baseZoom ?? 13,
    };
    cineSunCached = cineSunPosition(s.lat, s.lon, ts);
    cineSunContentMs = ts;
    cineUpdateNarrativePhase(inp, Math.min(dtMs, stepMs), aglM, ts);
    if (milestones.firstThermalMs == null && cineFirstThermal) milestones.firstThermalMs = ts;
    if (milestones.firstRidgeMs == null && cineFirstRidge) milestones.firstRidgeMs = ts;
    if (milestones.finalGlideMs == null && cineFinalGlideDetected) milestones.finalGlideMs = ts;
    // Thermal-lock accumulator (mirrors cineUpdate, content clock).
    const lockDtS = prevTs == null ? 0 : Math.max(0, Math.min(1, (ts - prevTs) / 1000));
    const turnNow = Math.abs(cineTurnRateDegS || 0);
    if (lockDtS > 0) {
      if (turnNow > CINE_LOCK_TURN_MIN_DEG_S) {
        const sign = Math.sign(cineTurnRateDegS || 0);
        if (lockSign && sign !== lockSign) { lockAcc = 0; lockRearm = true; }
        lockSign = sign;
        lockAcc = Math.min(720, lockAcc + turnNow * lockDtS);
      } else {
        lockAcc = Math.max(0, lockAcc - CINE_LOCK_DECAY_DEG_S * lockDtS);
        if (lockAcc === 0) lockSign = 0;
      }
    }
    const lockWant = lockAcc > (lockW >= 0.5 && !lockRearm ? CINE_LOCK_EXIT_DEG : CINE_LOCK_ENTER_DEG);
    if (lockAcc > CINE_LOCK_ENTER_DEG) lockRearm = false;
    lockW += ((lockWant ? 1 : 0) - lockW) * (lockDtS > 0 ? 1 - Math.exp(-lockDtS / CINE_LOCK_BLEND_TAU_S) : 0);
    if (!lockWant && lockW < 0.01) lockW = 0;
    // Shot switching (mirrors the auto block in cineUpdate).
    const flight = cineFlightState(inp, aglM);
    const urgentLanding = flight.landing && CINE_SHOTS[cineShot]?.family !== 'landing';
    const curDef = CINE_SHOTS[cineShot];
    // Paced min hold, clamped to the unpaced hard cap (mirror of cineUpdate).
    const curMinMs = Math.min(CINE_MAX_SHOT_MS, (Number(curDef?.minMs) || CINE_MIN_SHOT_MS) * cineShotPace(curDef));
    const maxedOut = cineShotSinceMs > 0 && ts - cineShotSinceMs >= CINE_MAX_SHOT_MS &&
      curDef?.family !== 'landing' && !urgentLanding;
    const terrainOk = signals.terrainReadyAt ? signals.terrainReadyAt(ts, s) !== false : true;
    if (terrainOk && ts >= cineNextScoreMs &&
        (cineShotSinceMs === 0 || ts - cineShotSinceMs >= curMinMs || urgentLanding || maxedOut)) {
      cineNextScoreMs = ts + CINE_SCORE_INTERVAL_MS;
      const scoreObj = cineScoreShots(inp, ts, aglM);
      const pick = cinePickBestShot(scoreObj, ts, maxedOut);
      if (pick.shot !== cineShot) cineApplyShotSwitch(pick.shot, ts, scoreObj);
    }
    if (cineShotSinceMs === 0) cineShotSinceMs = ts;
    if (!curSeg || curSeg.shotId !== cineShot) {
      curSeg = {
        tMs: ts, shotId: cineShot, phase: cineNarrativePhase, lockW: +lockW.toFixed(3),
        milestones: { thermal: !!cineFirstThermal, ridge: !!cineFirstRidge, finalGlide: !!cineFinalGlideDetected },
      };
      segments.push(curSeg);
    } else {
      curSeg.lockW = +lockW.toFixed(3);
    }
    prevTs = ts;
  }
  cineRestoreDirector(directorSnap);
  return segments.length ? { segments, milestones, stepMs } : null;
}
// Seed the director as-of a content-time seek target from a storyboard:
// shot/phase/milestones/lock from the segment, pose at the shot's nominal
// framing (orbit unwrapped to the nearest equivalent so loop phase survives),
// shot age backdated in paced time. Returns false when no segment applies.
export function cineSeekTo(contentMs, sb) {
  if (!sb || !Number.isFinite(contentMs)) return false;
  const seg = cineStoryboardAt(sb, contentMs);
  const def = seg && CINE_SHOTS[seg.shotId];
  if (!seg || !def) return false;
  const pnow = cinePacedNowMs();
  // Milestones/phase/lock are as-of the segment in both cases. During an
  // active manual hold the pin, shot and pose belong to the manual shot —
  // seeding only the story state keeps the override intact (review I4).
  // cinePrevContentStepMs is deliberately NOT reset: zeroing it disarmed the
  // adaptive clockJump baseline, so the second 12.5 s step at 50x wiped the
  // seed (review I3).
  cineFirstThermal = !!seg.milestones?.thermal;
  cineFirstRidge = !!seg.milestones?.ridge;
  cineFinalGlideDetected = !!seg.milestones?.finalGlide;
  cineNarrativePhase = seg.phase || 'opening';
  cinePhaseTimer = 0;
  cineLockW = Number.isFinite(seg.lockW) ? seg.lockW : 0;
  cineLockAccumDeg = 0; cineLockSign = 0; cineLockCore = null;
  cineLockTotalDeg = 0; cineLockRearm = false; cineLockPivot = null;
  cineLockSamples = []; cineLockSampleAtMs = 0; cineLockContentAtMs = contentMs;
  cineTurnRateDegS = null; cinePrevCourseDeg = null; cinePrevCourseMs = contentMs;
  // Seed the adaptive clockJump baseline at the worst documented steady step
  // (50x at 4 fps = 12.5 s/frame): with a 0 baseline the first post-seek tick
  // itself trips the jump detector and wipes this seed. Reactive (non-
  // storyboard) seeks still trip detection beyond ~37 s.
  if (!(cinePrevContentStepMs >= 12500)) cinePrevContentStepMs = 12500;
  const manualHeld = !cineAuto && cineManualUntilMs && pnow < cineManualUntilMs;
  if (manualHeld) return true;
  cineAuto = true;
  cineManualUntilMs = 0;
  cineShot = seg.shotId;
  cineShotSinceMs = Math.max(0, pnow - Math.max(0, contentMs - seg.tMs));
  cineShotHistory = [seg.shotId];
  // NOTE: the pose itself is deliberately NOT teleported to the segment's
  // nominal framing — that snapped bearing/pitch/zoom by up to ~100° in one
  // frame on scrub (probe-verified). The capped easeTo travels from the
  // current pose to the segment shot's pose over the following frames; only
  // the step-accumulator memory is cleared so the travel starts clean.
  cinePose.gaggle = null;
  cineLastStep = { orbit: 0, pitch: 0, forwardM: 0, zoom: 0, roll: 0, dutch: 0, elevation: 0, belowM: 0, crane: 0 };
  cineZoomTargetSmooth = null;
  cineZoomLatch = null; cineZoomLatchDir = 0; cineZoomLatchAtMs = 0; cineZoomSettleUntilMs = 0;
  cineLoopOrbit = null; cineVertigoActive = false; cineWhipActive = false;
  return true;
}
// Seek entry for the app/replay wiring: storyboard of the current focus track.
export function cineSeekToStoryboard(contentMs) {
  const sb = cineStoryboardFor(replayTrackPts());
  return sb ? cineSeekTo(contentMs, sb) : false;
}

// Paced clock for camera moves and shot changes: wall time normally, output
// frame time during video capture. This keeps every move slow and readable
// even when the replay is sped up (or exported faster than realtime).
function cinePacedNowMs() {
  if (cineFramePaced) {
    cinePacedMs += cineFrameStepMs;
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
// Replay slow-motion: while the framed subject climbs hard, cap the replay
// speed at 1x (only when the user runs faster). The 5 s release hold starts as
// soon as the climb drops below the trigger and is cancelled only by a climb
// back to it - a fixed lower release threshold made thermal oscillation
// (0..3 m/s) restart the countdown forever. Eased both ways (0.8 s) - quick,
// but never abrupt.
function cineUpdateSlowmo(climbMps, dtMs) {
  const dt = Math.max(1, Math.min(400, dtMs || 16));
  const enabled = !!(cineExtraCtx?.cineSlowmoEnabled?.() && cineExtraCtx?.replayActive?.());
  const climb = Number.isFinite(climbMps) ? climbMps : 0;
  if (enabled && climb >= CINE_SLOWMO_ENGAGE_MPS) {
    cineSlowmoArmed = true;
    cineSlowmoHoldMs = 0;
  } else if (cineSlowmoArmed) {
    cineSlowmoHoldMs += dt;
    if (!enabled || cineSlowmoHoldMs >= CINE_SLOWMO_RELEASE_HOLD_MS) {
      cineSlowmoArmed = false;
      cineSlowmoHoldMs = 0;
    }
  }
  const target = cineSlowmoArmed ? 1 : 0;
  const prev = cineSlowmoMs;
  const step = dt / CINE_SLOWMO_EASE_MS;
  cineSlowmoMs = target > cineSlowmoMs
    ? Math.min(target, cineSlowmoMs + step)
    : Math.max(target, cineSlowmoMs - step);
  if ((prev <= 0) !== (cineSlowmoMs <= 0)) cineExtraCtx?.cineSlowmoChanged?.(cineSlowmoMs > 0);
}

// 0..1 cap strength consumed by the replay tick (defs bridge as G.cineSlowmoFactor).
export function cineSlowmoFactor() { return cineSlowmoMs; }

export function cineUpdate(inp) {
  // A NaN pose would absorb through every ease below (NaN + x = NaN): recover
  // to a nominal pose instead of losing the camera for the rest of the session.
  for (const key of CINE_POSE_KEYS) {
    if (!Number.isFinite(cinePose[key])) cinePose[key] = key === 'pitch' ? 55 : 0;
  }
  const contentNow = cineNowMs();
  const nowMs = cinePacedNowMs();
  cineLastReplayWarp = Number.isFinite(inp?.replaySpeed) && inp.replaySpeed > 1 ? Math.sqrt(inp.replaySpeed) : 1;
  // Transition segment choke point (Dec 24 2026): ANY shot change (auto,
  // storyboard, manual pin/cycle) budgets a flexible align window sized by
  // the pose deltas, with bounded orbit/pitch rates inside it, so the
  // camera lines up the next scene without whipping dest around the
  // subject. Duration shrinks by the replay warp (sqrt speed); rates scale
  // with it, keeping content-time pacing constant.
  // Replay-unsafe current shot (initial shot or storyboard/manual carryover):
  // switch away immediately instead of serving the minimum hold in a scene
  // that cannot hold framing at this speed (Dec 24 2026).
  if (cineAuto && cineReplayUnsafeShot(cineShot, inp?.replaySpeed)) {
    cineApplyShotSwitch('trail_classic', nowMs, null);
  }
  if (cineShot !== cinePrevShotForTransition) {
    if (cinePrevShotForTransition !== null) {
      const defT = CINE_SHOTS[cineShot];
      const dOrbit = Math.abs(norm180((defT?.orbit || 0) - (cinePose.orbit || 0)));
      const dPitch = Math.abs((defT?.pitch ?? cinePose.pitch) - cinePose.pitch);
      const dZoom = Math.abs((defT?.zoom || 0) - (cinePose.zoom || 0));
      const budgetS = Math.max(0.8, Math.min(5, dOrbit / 10 + dPitch / 6 + dZoom / 0.8));
      cineTransitionUntilMs = nowMs + (budgetS * 1000) / Math.max(1, cineLastReplayWarp || 1);
      cineTransitionOrbitRateDegS = Math.max(3, Math.min(10, dOrbit / budgetS));
      cineTransitionPitchRateDegS = Math.max(2, Math.min(6, dPitch / budgetS));
    }
    cinePrevShotForTransition = cineShot;
  }
  const dt = cineLastTickMs ? Math.max(1, Math.min(400, nowMs - cineLastTickMs)) : 16;
  cineLastTickMs = nowMs;
  cineUpdateSlowmo(inp?.climbMps, dt);

  // Turn rate follows the content clock (deg per flight second). Reset on a
  // clock jump (pause/seek, live<->replay): a jump is not a turn. A long gap
  // (or a backward seek) also starts a new story arc instead of inheriting the
  // old narrative/history across a scrub.
  // A forward step is a seek only when it is far beyond what playback can
  // produce in one frame: at high replay speed on a slow device a NORMAL frame
  // advances many seconds of content (50x at 4 fps = 12.5 s), and the fixed
  // 10 s threshold wiped the narrative, shot history, loop phase, zoom latch
  // and thermal lock on every frame there (user report Dec 22 2026: the camera
  // bounced off the subject again and again at 50x on a phone). The running
  // step adapts the threshold; it resets on a jump so repeated scrubs still
  // register.
  const contentStepMs = cinePrevCourseMs ? contentNow - cinePrevCourseMs : 0;
  const clockJump = !!cinePrevCourseMs &&
    (contentStepMs < -1000 || contentStepMs > Math.max(10000, 3 * (cinePrevContentStepMs || 0)));
  if (clockJump) {
    cinePrevCourseDeg = null; cinePrevCourseMs = 0; cineTurnRateDegS = null;
    cineLoopOrbit = null;
    cineZoomLatch = null; cineZoomLatchDir = 0; cineZoomLatchAtMs = 0;
    cineNarrativePhase = 'opening'; cinePhaseTimer = 0; cineShotHistory = [];
    // The lock's accumulator is a flight-path integral: a seek is not a turn.
    // lockW itself is kept and eases out (a scrub must not pop the camera).
    cineLockAccumDeg = 0; cineLockSign = 0; cineLockSamples = [];
    cineLockTotalDeg = 0; cineLockRearm = false; cineLockPivot = null;
    cineLockContentAtMs = contentNow;
    // Milestone latches are part of the story arc: a scrub (or live<->replay
    // flip) starts a new one, so a latched first-thermal/ridge/final-glide
    // must not carry over — otherwise "opening" exits on its first tick.
    cineFirstThermal = false; cineFirstRidge = false; cineFinalGlideDetected = false;
  }
  // The last step is always the baseline for the next threshold - including
  // right after a jump: steady playback at a big step must re-baseline instead
  // of jumping forever (first frame after a speed change costs one reset).
  if (contentStepMs > 0) cinePrevContentStepMs = contentStepMs;
  const course = Number.isFinite(inp.course) ? inp.course : null;
  if (course != null && cinePrevCourseDeg != null && contentNow > cinePrevCourseMs) {
    let d = course - cinePrevCourseDeg;
    d = ((d + 540) % 360) - 180;
    // Clamp the raw rate: one heading jump over one frame is not a turn.
    const raw = Math.max(-90, Math.min(90, d / Math.max(0.001, (contentNow - cinePrevCourseMs) / 1000)));
    cineTurnRateDegS = cineTurnRateDegS == null
      ? raw
      : cineTurnRateDegS + (raw - cineTurnRateDegS) * 0.3;
  }
  if (course != null) { cinePrevCourseDeg = course; cinePrevCourseMs = contentNow; }

  // Thermal lock: accumulate same-way turn on the content clock (see the
  // state block). Engagement is a full-ish circle in one direction; release is
  // a decayed accumulator (straightening out) or a turn reversal.
  const lockDtS = cineLockContentAtMs
    ? Math.max(0, Math.min(1, (contentNow - cineLockContentAtMs) / 1000))
    : 0;
  cineLockContentAtMs = contentNow;
  const turnNow = Math.abs(cineTurnRateDegS || 0);
  if (lockDtS > 0) {
    if (turnNow > CINE_LOCK_TURN_MIN_DEG_S) {
      const sign = Math.sign(cineTurnRateDegS || 0);
      if (cineLockSign && sign !== cineLockSign) { cineLockAccumDeg = 0; cineLockTotalDeg = 0; cineLockRearm = true; } // reversal is not a circle
      cineLockSign = sign;
      cineLockAccumDeg = Math.min(720, cineLockAccumDeg + turnNow * lockDtS);
      cineLockTotalDeg += turnNow * lockDtS;
    } else {
      cineLockAccumDeg = Math.max(0, cineLockAccumDeg - CINE_LOCK_DECAY_DEG_S * lockDtS);
      if (cineLockAccumDeg === 0) cineLockSign = 0;
    }
  }
  // Probe hook (same pattern as __OGN_CAM_PROBE): opt-in, zero cost when off.
  if (globalThis.__OGN_CINE_DEBUG) {
    globalThis.__OGN_CINE_LAST = { shot: cineShot, lock: cineLockW, loop: CINE_SHOTS[cineShot]?.loop ? 1 : 0, acc: cineLockAccumDeg, turn: turnNow };
  }
  const lockWasOn = cineLockW >= 0.5;
  // After a reversal the exit threshold is not enough: the accumulator is
  // rebuilding in the new direction and must complete a fresh circle.
  const lockWant = cineLockAccumDeg > (lockWasOn && !cineLockRearm ? CINE_LOCK_EXIT_DEG : CINE_LOCK_ENTER_DEG);
  if (cineLockAccumDeg > CINE_LOCK_ENTER_DEG) cineLockRearm = false;
  cineLockW += ((lockWant ? 1 : 0) - cineLockW) * (lockDtS > 0 ? 1 - Math.exp(-lockDtS / CINE_LOCK_BLEND_TAU_S) : 0);
  // Snap only while disengaging: the same clamp while ENGAGING swallowed the
  // first step from zero (at a high apply rate it is < 0.01), so the lock
  // could never start there.
  if (!lockWant && cineLockW < 0.01) cineLockW = 0;
  // Core estimate: mean position over the circling window. A full circle's
  // samples average to the centre exactly, so prefer the last full turn of
  // accumulated turn; the fixed window is only a memory cap and the early-turn
  // fallback. The core slides with the wind as the window does.
  if (cineLockAccumDeg > 60 && Number.isFinite(inp.lat) && Number.isFinite(inp.lon) &&
      (!cineLockSamples.length || contentNow - cineLockSampleAtMs >= 200)) {
    cineLockSampleAtMs = contentNow;
    cineLockSamples.push({ t: contentNow, lat: inp.lat, lon: inp.lon, a: cineLockTotalDeg });
    while (cineLockSamples.length && contentNow - cineLockSamples[0].t > CINE_LOCK_CORE_WINDOW_MS) cineLockSamples.shift();
  }
  if (cineLockAccumDeg < 1 && cineLockW < 0.01) cineLockSamples = [];
  const coreCutoff = cineLockTotalDeg - 360;
  let coreN = 0, coreLat = 0, coreLon = 0, coreAllLat = 0, coreAllLon = 0, coreAllN = 0;
  for (const s of cineLockSamples) {
    coreAllLat += s.lat; coreAllLon += s.lon; coreAllN++;
    if (s.a >= coreCutoff) { coreLat += s.lat; coreLon += s.lon; coreN++; }
  }
  if (coreN >= CINE_LOCK_CORE_MIN_SAMPLES) {
    cineLockCore = { lat: coreLat / coreN, lon: coreLon / coreN };
  } else if (coreAllN >= CINE_LOCK_CORE_MIN_SAMPLES) {
    cineLockCore = { lat: coreAllLat / coreAllN, lon: coreAllLon / coreAllN };
  } else {
    cineLockCore = null;
  }
  // Deadband hold on the pivot: hold while the subject roams inside 2x its
  // turn radius, creep after the mean when the thermal drifts with the wind,
  // re-centre squarely when the subject leaves the band.
  if (cineLockCore) {
    if (!cineLockPivot) {
      cineLockPivot = { lat: cineLockCore.lat, lon: cineLockCore.lon };
    } else {
      const spdMps = Math.max(0, Number(inp.speedKmh) || 0) / 3.6;
      const turnRadS = Math.max(0.05, turnNow * Math.PI / 180);
      const turnR = Math.max(CINE_LOCK_R_MIN_M, Math.min(CINE_LOCK_R_MAX_M, spdMps / turnRadS));
      const subjD = Number.isFinite(inp.lat) && Number.isFinite(inp.lon)
        ? cineDistM(inp.lat, inp.lon, cineLockPivot.lat, cineLockPivot.lon) : 0;
      const coreD = cineDistM(cineLockCore.lat, cineLockCore.lon, cineLockPivot.lat, cineLockPivot.lon);
      if (subjD > CINE_LOCK_DEADBAND_R_MULT * turnR) {
        cineLockPivot = { lat: cineLockCore.lat, lon: cineLockCore.lon };
      } else if (coreD > CINE_LOCK_DRIFT_R_FRAC * turnR && lockDtS > 0) {
        const k = 1 - Math.exp(-lockDtS / 2);
        cineLockPivot = {
          lat: cineLockPivot.lat + (cineLockCore.lat - cineLockPivot.lat) * k,
          lon: cineLockPivot.lon + (cineLockCore.lon - cineLockPivot.lon) * k
        };
      }
    }
  } else {
    cineLockPivot = null;
  }

  // Altitude arrives in MSL; every cinematic threshold (landing, opening exit,
  // cloud base) is only meaningful as AGL. One terrain lookup per tick.
  const altM = Number.isFinite(inp.altM) ? inp.altM : null;
  const terrainHere = Number.isFinite(inp.lat) && Number.isFinite(inp.lon)
    ? cineTerrainHere(inp.lat, inp.lon, nowMs)
    : null;
  const aglM = altM != null && Number.isFinite(terrainHere)
    ? Math.max(0, altM - terrainHere)
    : (altM ?? 0);

  const flight = cineFlightState(inp, aglM);
  const { thermalling, landing, turn, climb } = flight;
  cineLastLanding = landing;
  const speedKmh = flight.speed;

  const gaggle = (thermalling || cinePose.gaggle?.n > 1)
    ? cineNearbyTraffic(inp.lat, inp.lon, inp.altM, nowMs)
    : (inp.gaggle || cinePose.gaggle || { n: 0 });
  // Gaggle count is eased once per tick: a raw count step jogged both the pitch
  // target and the scoring. It used to run only inside the loop-shot branch, so
  // it froze on every other shot while the scorer kept reading it.
  cineGaggleSmooth += (Math.max(0, gaggle.n | 0) - cineGaggleSmooth) * (1 - Math.exp(-(dt / 1000) / 2));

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

  // Narrative phase & sun position (throttled). The first tick must compute
  // the sun immediately: cineSunCheckAtMs starts at 0, not undefined. During
  // replay at a fixed timestamp the content clock is unchanged, so the same
  // position would be recomputed every 5 s for nothing — skip it.
  cineUpdateNarrativePhase(inp, dt, aglM, nowMs);
  if (cineSunCheckAtMs === 0 || (nowMs - cineSunCheckAtMs >= 5000 && contentNow !== cineSunContentMs)) {
    cineSunCheckAtMs = nowMs;
    cineSunContentMs = contentNow;
    cineSunCached = cineSunPosition(inp.lat, inp.lon, contentNow);
  }

  // A manual shot is a one-shot override, not a pin: once it has played its
  // hold the auto director takes the camera back (cineAuto drives switching).
  if (!cineAuto && cineManualUntilMs && nowMs >= cineManualUntilMs) {
    cineAuto = true;
    cineManualUntilMs = 0;
    cineNextScoreMs = 0;
  }
  // Auto director: score, pick, and switch when terrain ready and min time elapsed.
  // `cineShotSinceMs` anchors the CURRENT shot (push-in/pullback timelines read
  // it): re-scoring must never reset it, or those moves restarted every window.
  // Per-shot hold times and an urgent landing cut can override the default hold.
  const curDef = CINE_SHOTS[cineShot];
  // The min hold is paced but the hard cap is not: a slow shot's paced min
  // can exceed the cap, so clamp the min to it (the cap would win anyway).
  const curMinMs = Math.min(CINE_MAX_SHOT_MS, (Number(curDef?.minMs) || CINE_MIN_SHOT_MS) * cineShotPace(curDef));
  const urgentLanding = landing && curDef?.family !== 'landing';
  // Hard cap: a scene never runs forever. Past CINE_MAX_SHOT_MS the director
  // moves to the best OTHER shot regardless of the hysteresis margin (which
  // otherwise lets a strong current shot win indefinitely). The landing finale
  // is exempt - it is a real-time event, not a scene.
  // Flyby's authored sweep (28s paced) outlasts the max hold: force-cutting
  // mid-pass was the Dec 25 2026 shake. The cap waits for the sweep to reach
  // its settled trail seat, then applies at once (age already past the cap).
  const flybyStillSweeping = !!curDef?.flyby && cineShotSinceMs > 0 &&
    nowMs - cineShotSinceMs < cineFlybyPhaseMs(curDef).tPass;
  const maxedOut = cineShotSinceMs > 0 && nowMs - cineShotSinceMs >= CINE_MAX_SHOT_MS &&
    curDef?.family !== 'landing' && !urgentLanding && !flybyStillSweeping;
  // Storyboard (replay precompute): the shot is a pure function of content
  // time, supplied per tick as inp.storyboardShot. Manual holds win (cineAuto
  // false), an urgent landing still cuts in, and the terrain gate still
  // delays the switch — identical transition side effects via the shared fn.
  const storyboardDriven = cineAuto && !!inp?.storyboardShot && !!CINE_SHOTS[inp.storyboardShot] && !urgentLanding && !cineReplayUnsafeShot(inp.storyboardShot, inp?.replaySpeed);
  // The storyboard is CONTENT-time (built by simulating the flight); the camera
  // blends in WALL time. At 20x a 20 s segment passes in one second, so without
  // this gate the shot changed every few seconds (19 switches in 90 s measured)
  // and the pose never settled between them. Keep the normal paced minimum.
  const storyboardSwitchReady = cineShotSinceMs === 0 || nowMs - cineShotSinceMs >= curMinMs;
  if (storyboardDriven && inp.storyboardShot !== cineShot && storyboardSwitchReady && (cineTerrainOk || terrainGrace)) {
    cineApplyShotSwitch(inp.storyboardShot, nowMs, null);
  }
  if (!storyboardDriven && cineAuto && (cineTerrainOk || terrainGrace) && nowMs >= cineNextScoreMs &&
      (urgentLanding || nowMs >= cineZoomSettleUntilMs) &&
      (cineShotSinceMs === 0 || nowMs - cineShotSinceMs >= curMinMs || urgentLanding || maxedOut)) {
    cineNextScoreMs = nowMs + CINE_SCORE_INTERVAL_MS;
    const scoreObj = cineScoreShots(inp, nowMs, aglM);
    const pick = cinePickBestShot(scoreObj, nowMs, maxedOut);
    if (pick.shot !== cineShot) cineApplyShotSwitch(pick.shot, nowMs, scoreObj);
  }
  if (cineShotSinceMs === 0) cineShotSinceMs = nowMs;

  const def = CINE_SHOTS[cineShot] || CINE_SHOTS.trail_classic;
  const pace = cineShotPace(def);
  // Loop/dolly/whip state belongs to one shot: clear it whenever the current
  // shot does not use it, or returning to a loop resumes a stale unwrapped
  // angle (the old code only cleared in the final else branch).
  if (!def.loop && !def.spiral) cineLoopOrbit = null;
  if (!def.dollyZoom) cineVertigoActive = false;
  if (!def.fastPan) cineWhipActive = false;
  let pitch = def.pitch, forwardM = def.forwardM, zoom = def.zoom || 0;
  // Default orbit tracks the shot's angle on the nearest equivalent turn. Shots
  // that don't set their own orbit (push-in, pullback, vertigo, crash zoom...)
  // used to leave it undefined: the sun-side nudge then made it NaN and the
  // eased pose stayed NaN forever (camera lost the subject for good).
  let orbit = def.orbit + 360 * Math.round(((cinePose.orbit || 0) - def.orbit) / 360);
  let rollTarget, dutchTarget = 0, elevationTarget = 0, craneTarget = 0;
  // Authored bank through the fly-by sweep: the most cinematic shot used to
  // get zero roll (it is not a loop, and its own turn does not register as a
  // subject turn). Roll into the pass, settle level at the trail seat.
  let flybyBankDeg = 0;

  // Long holds settle to REST: the sway and breathing extras avoid dead stops
  // between scenes, but a long establishing move that ends perfectly still is
  // exactly the reference feel. Rest is earned by holding - a shot change
  // re-arms everything. Computed up front so the per-shot breathing extras
  // below fade with it too (they used to keep the pitch creeping forever).
  const restW = Math.max(0, Math.min(1, (Math.max(0, nowMs - cineShotSinceMs) - CINE_REST_AFTER_MS) / CINE_REST_FADE_MS));
  // A thermal lock also settles the ambient extras (breathing, gaggle bump):
  // the steady frame is the whole point of the lock.
  const holdW = (1 - restW) * (1 - cineLockW);

  // Per-shot dynamic behavior
  if (def.loop || def.spiral) {
    // Continuous orbit around subject (thermal, gaggle, victory).
    // Use a clean base (cinePoseBaseOrbit) that excludes drift, so loop phase
    // stays stable across shot changes and doesn't accumulate drift offset.
    // cinePoseBaseOrbit is captured at end of previous frame (after ease, before drift).
    if (cineLoopOrbit == null) {
      const base = (typeof cinePoseBaseOrbit === 'number' && Number.isFinite(cinePoseBaseOrbit))
        ? cinePoseBaseOrbit
        : cinePose.orbit;
      cineLoopOrbit = base;
    }
    const loopSpeed = def.spiral
      ? 720 / (30 * CINE_MOTION_SCALE * pace)   // slow continuous orbit
      : (def.fast ? 540 : def.slow ? 270 : 360) / (CINE_LOOP_SEC * pace);
    cineLoopOrbit += loopSpeed * (dt / 1000);
    // Arc shots sweep a bounded arc around their own angle instead of circling
    // forever; the sine makes the reversal smooth (a triangle wave snaps the
    // direction at the turn points). The target uses the nearest equivalent
    // angle to the current pose (same rule as the fly-by): an absolute arc
    // centre made the camera unwind hundreds of degrees of accumulated loop
    // orbit on entry (measured Dec 24 2026: 508deg transit in unit-cine).
    orbit = def.loopArc
      ? (() => {
          const arcOrbit = def.orbit + CINE_ARC_SPAN_DEG * Math.sin(cineLoopOrbit * Math.PI / 180);
          return arcOrbit + 360 * Math.round(((cinePose.orbit || 0) - arcOrbit) / 360);
        })()
      : cineLoopOrbit;
    // Spiral descent: pitch rises and zoom tightens over the shot's own age,
    // not the loop phase. Phase-derived turns wrap 1 -> 0 and stepped pitch
    // 35 -> 10 / zoom 0 -> -3 in one frame; the eased pose slid back down for
    // seconds every wrap. Shot age is monotone and re-arms on every switch.
    if (def.spiral) {
      const k = Math.max(0, Math.min(1, (nowMs - cineShotSinceMs) / (CINE_MAX_SHOT_MS * 0.85)));
      const e = k * k * (3 - 2 * k);
      pitch = def.pitch + e * 25;   // 10 -> 35 deg
      zoom = def.zoom + e * 3;      // -3 -> 0
    }
    // Zoom breathes with orbit (elliptical path: close on one side, wide on
    // other), fading with the rest so a long orbit settles instead of pumping.
    zoom += holdW * Math.cos((orbit * Math.PI) / 180) * (def.gaggleAware ? 1.5 : def.fast ? 0.5 : 1.2);
    // Gaggle count is eased above (per tick); this shot just consumes it.
    if (def.gaggleAware) pitch += holdW * Math.min(10, cineGaggleSmooth * 2.5);
  } else if (def.pushIn) {
    // Thermal entry: push in smoothly over 2-3s paced time. C2 smootherstep
    // ramp (same math as the dolly demo): the old linear ramp ends with a
    // velocity step as it hits the hold.
    const elapsed = nowMs - cineShotSinceMs;
    const prog = smootherstep(Math.min(1, elapsed / (2500 * CINE_MOTION_SCALE * pace)));
    forwardM = def.forwardM * prog;
    zoom = (def.zoom || 0) * prog;
  } else if (def.pullback) {
    // Thermal exit / lead reverse: pull back and widen
    const elapsed = nowMs - cineShotSinceMs;
    const prog = smootherstep(Math.min(1, elapsed / (3000 * CINE_MOTION_SCALE * pace)));
    forwardM = def.forwardM * (1 - prog * 0.5);
    zoom = (def.zoom || 0) + (def.widen ? -0.5 * prog : 0);
  } else if (def.reveal) {
    // Ridge reveal: start wide, crane down as ridge approaches.
    // Use fixed visual threshold (3 km) independent of speed-scaled detector range,
    // so the reveal triggers at a consistent on-screen distance.
    const ridge = cineRidgeAhead(inp.lat, inp.lon, inp.course, speedKmh, nowMs);
    if (ridge) {
      const proximity = Math.max(0, Math.min(1, 1 - ridge.distanceM / 3000));
      pitch = def.pitch - proximity * 10;
      zoom = (def.zoom || 0) + proximity * (def.crane || 0) * 0.5;
    }
  } else if (def.terrainFollow) {
    // Ridge hug: bank with terrain, stay low
    const ridge = cineRidgeAhead(inp.lat, inp.lon, inp.course, speedKmh, nowMs);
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
    const prog = smootherstep(Math.min(1, elapsed / (4000 * CINE_MOTION_SCALE)));
    zoom = prog * 2;
    forwardM = cineVertigoBaseForward + prog * 120;
  } else if (def.snapZoom) {
    // Crash zoom: instant punch-in
    const elapsed = nowMs - cineShotSinceMs;
    const snapMs = 300 * CINE_MOTION_SCALE;
    if (elapsed < snapMs) zoom = (def.zoom || 0) * (elapsed / snapMs);
    else zoom = def.zoom || 0;
  } else if (def.fastPan) {
    // Whip pan: rapid orbit swing from a FIXED base captured on entry. Using
    // the moving eased pose as the base made the target run away every frame
    // (continuous spin, reversing once it crossed the shot angle).
    if (!cineWhipActive) {
      cineWhipActive = true;
      cineWhipBaseOrbit = cinePose.orbit || 0;
      const targetOrbit = def.orbit + 360 * Math.round((cineWhipBaseOrbit - def.orbit) / 360);
      cineWhipDelta = Math.min(90, Math.abs(targetOrbit - cineWhipBaseOrbit)) || 70;
      cineWhipDir = Math.sign(targetOrbit - cineWhipBaseOrbit) || 1;
    }
    const prog = Math.min(1, (nowMs - cineShotSinceMs) / (800 * CINE_MOTION_SCALE));
    const eased = prog * prog * (3 - 2 * prog);
    orbit = cineWhipBaseOrbit + cineWhipDelta * eased * cineWhipDir;
  } else if (def.flyby) {
    // Fly-by: head-on approach, pass the subject, swing around, re-lock from
    // behind. One monotone sweep (smootherstep) - the eased pose and gimbal
    // slew cap turn it into a smooth turnaround, never a snap.
    // Targets use the nearest equivalent angle: after a long looping shot the
    // accumulated orbit can sit several turns away, and an absolute target
    // made the camera unwind all of them (a fly-by after a thermal spun for
    // ~a minute). Same nearest-equivalent rule as the generic branch.
    const nearestOrbit = (target) => target + 360 * Math.round(((cinePose.orbit || 0) - target) / 360);
    const elapsed = nowMs - cineShotSinceMs;
    const { tApproach, tPass } = cineFlybyPhaseMs(def);
    if (elapsed < tApproach) {
      orbit = nearestOrbit(180);            // dead ahead, looking back at it
      zoom = (def.zoom || 0) * 0.5;
    } else if (elapsed < tPass) {
      const prog = smootherstep((elapsed - tApproach) / (tPass - tApproach));
      orbit = nearestOrbit(180 * (1 - prog)); // past the side-on point to behind
      // Widen through the side-on moment so the subject stays in frame.
      zoom = (def.zoom || 0) * 0.5 - 0.5 * Math.sin(Math.PI * prog);
      // Bank into the sweep (the orbit runs counter-clockwise here), easing
      // back to level at both ends of the arc.
      flybyBankDeg = -Math.sin(Math.PI * prog) * 8;
    } else {
      orbit = nearestOrbit(-10);            // settled trail seat
      zoom = def.zoom || 0;
    }
  } else if (def.wingtipOrbit) {
    // Wingtip orbit: start at one wingtip, pull back, fly around the
    // aircraft, come in on the other wingtip. Banks into the curve.
    const nearestOrbit = (target) => target + 360 * Math.round(((cinePose.orbit || 0) - target) / 360);
    const elapsed = nowMs - cineShotSinceMs;
    // Phases fit inside CINE_MAX_SHOT_MS (2.5+5.5+2.5 s base = 21 s at the
    // action pace) so the full pull-back/orbit/approach arc can actually play.
    // Slightly lengthened for smoother angular rate.
    const tPull = 3000 * CINE_MOTION_SCALE * pace;
    const tOrbit = tPull + 7500 * CINE_MOTION_SCALE * pace;
    const tApproach = tOrbit + 3000 * CINE_MOTION_SCALE * pace;
    if (elapsed < tPull) {
      const prog = smootherstep(elapsed / tPull);
      orbit = nearestOrbit(-95 + 40 * prog);   // start at left wingtip, pull back
      zoom = (def.zoom || 0) - 1.5 * prog;     // pull back
      flybyBankDeg = 0;
    } else if (elapsed < tOrbit) {
      const prog = (elapsed - tPull) / (tOrbit - tPull);
      const orbitProg = smootherstep(prog);
      orbit = nearestOrbit(-95 + 190 * orbitProg); // -95 -> +95 (fly around)
      zoom = (def.zoom || 0) - 1.5 + 0.5 * Math.sin(Math.PI * prog); // breathe
      flybyBankDeg = -Math.sin(Math.PI * prog) * 6; // bank into the curve
    } else if (elapsed < tApproach) {
      const prog = smootherstep((elapsed - tOrbit) / (tApproach - tOrbit));
      orbit = nearestOrbit(55 + 40 * prog);     // approach right wingtip
      zoom = (def.zoom || 0) - 1.0 + 1.5 * prog; // tighten in
      flybyBankDeg = Math.sin(Math.PI * (1 - prog)) * 4; // ease out bank
    } else {
      orbit = nearestOrbit(95);                 // settled at right wingtip
      zoom = def.zoom || 0;
      flybyBankDeg = 0;
    }
  } else {
    // Nearest equivalent angle so leaving a loop never unwinds hundreds of degrees.
    orbit = def.orbit + 360 * Math.round((cinePose.orbit - def.orbit) / 360);
  }

  // Sun-side framing nudge (gentle, never overrides shot intent). Uses the
  // cached sun position; orbit is heading-relative so the sun bearing is
  // converted into the same frame inside the helper. Not on the fly-by: its
  // head-on angle is the whole shot.
  if (!def.backlit && !def.flyby && !def.wingtipOrbit && cineSunCached && !def.static) {
    orbit += cineSunSideOffset(cineSunCached.bearingDeg, course, orbit);
  }

  // Formation alignment: a strongly linear gaggle reads best side-on. For the
  // fixed-angle formation shots (not loops — a loop must keep orbiting),
  // nudge the orbit toward perpendicular to the formation axis. The axis is
  // absolute (north-referenced) while orbit is heading-relative, so the
  // course is subtracted to bring it into the same frame. Bounded ±25° like
  // the sun-side nudge — it biases framing, never overrides shot intent.
  if (def.formation && !def.loop && cineTour.groups?.length && Number.isFinite(course)) {
    for (const g of cineTour.groups) {
      if (g.formationConcentration > 0.6 && Number.isFinite(g.formationAxisDeg)) {
        const want = g.formationAxisDeg + 90 - course; // side-on angle, heading-relative
        const dev = norm180(want - orbit);
        orbit += Math.max(-25, Math.min(25, dev * 0.5));
        break;
      }
    }
  }

  // Dutch angle for tension shots
  if (def.dutch) dutchTarget = def.dutch;
  else if (turn > 25) dutchTarget = Math.sign(cineTurnRateDegS) * 8 * (1 - cineLockW);
  // Thermalling tension used a 2 s wobble, which reads as camera jitter on a
  // gimbal; a slow horizon drift keeps the mood without the wobble, and it
  // fades with the rest like the other ambient extras.
  else if (thermalling && climb > 3) dutchTarget = holdW * 3 * Math.sin(nowMs / (5000 * CINE_MOTION_SCALE));

  // Camera roll (banking): lean into turns like a chasing helicopter, and
  // keep a small steady inward lean while orbiting - the orbit turn direction
  // is always the loop's (clockwise). The orbit lean is part of the shot's
  // pose (it holds while the orbit keeps turning); only ambient extras rest.
  // Faded toward top-down framings, where roll only spins the image.
  // While thermal-locked the subject-turn component fades out: the turn rate
  // swings through every circle and a rolling horizon on a locked frame reads
  // as error, not motion. The orbit lean stays (it is the steady motion) and
  // is slightly emphasised - the locked orbit IS the shot.
  rollTarget = Math.max(-CINE_BANK_MAX_DEG, Math.min(CINE_BANK_MAX_DEG,
    (cineTurnRateDegS || 0) * CINE_BANK_GAIN)) * (1 - cineLockW);
  if (def.loop || def.spiral) rollTarget += CINE_BANK_LOOP_DEG * (def.slow ? 0.6 : def.fast ? 1.3 : 1) * (1 + 0.35 * cineLockW);
  if (def.formation) rollTarget *= 0.7; // a gaggle in frame reads better flatter
  if (def.lowAngle) rollTarget *= 0.6; // less roll when low
  rollTarget += flybyBankDeg;
  // The fade weighs the pitch that will actually be on the camera: the chase
  // clamp tops out at 78, so an unclamped 86 from the gaggle bump must not
  // count as "top-down" and kill the orbit's inward lean.
  const bankPitch = Math.min(78, Math.max(8, pitch));
  const bankTopW = bankPitch >= CINE_BANK_TOPDOWN_ZERO ? 0
    : bankPitch <= CINE_BANK_TOPDOWN_FADE ? 1
    : (CINE_BANK_TOPDOWN_ZERO - bankPitch) / (CINE_BANK_TOPDOWN_ZERO - CINE_BANK_TOPDOWN_FADE);
  rollTarget *= bankTopW;
  // Deliberately still shots stay still: no drift sway, no bank, no dutch.
  if (def.static) { rollTarget = 0; dutchTarget = 0; }

  // Landing descent: lower the eye with altitude (AGL, not MSL). This belongs
  // to landing-family shots: applied to every shot it hijacked pinned/action
  // framings - a low, slow, sinking subject (or a parked glider with a noisy
  // sink reading) slammed the pitch to the 8 deg floor, where the eye sits
  // kilometres above the subject and it shrinks to a dot ("loses subject /
  // went very high and stays there"). The floor keeps a usable angle even at
  // touch-down.
  if (landing && def.family === 'landing') {
    const prog = Math.max(0, Math.min(1, (200 - aglM) / 200));
    pitch = Math.max(15, 20 - prog * 15);
    forwardM = 60 - prog * 50;
    elevationTarget = -prog * 40;
  }

  // Silhouette / backlit: aim camera toward the sun, low pitch. The orbit is
  // heading-relative; unwrap to the nearest equivalent angle so entering from
  // a loop shot never spins hundreds of degrees backward.
  if (def.backlit && cineSunCached) {
    const rawRel = (cineSunCached.bearingDeg - (course ?? 0)) + def.orbit;
    orbit = rawRel + 360 * Math.round(((cinePose.orbit || 0) - rawRel) / 360);
  }

  // Golden hour flare boost
  if (def.flare && cineSunCached) {
    zoom += 0.5;
  }

  // Crane shot: vertical lift at start
  if (def.crane && nowMs - cineShotSinceMs < 3000 * CINE_MOTION_SCALE) {
    const prog = Math.min(1, (nowMs - cineShotSinceMs) / (3000 * CINE_MOTION_SCALE));
    craneTarget = (def.crane * 200) * (1 - prog);
  }

  // Travel between subjects: hold the orbit and pull back a little while the
  // framed centre glides to the next subject (smooth panning, no cut). The
  // weight fades out over the tail of the glide so the pose targets return to
  // the shot's values gracefully instead of stepping as the camera stops.
  // Travel-wide framing (Dec 19 2026): during transit, fit the corridor
  // between the pan endpoints (travelBox, computed in cineTourSubject) so the
  // subject never exits the frame edges. NOTE: the pan state lives in
  // cineTourSubject, never here -- referencing st/cLat from this function
  // threw a ReferenceError that killed the replay playback loop (regression
  // caught by the "travel path is safe" unit test).
  if (Number(inp.tourTravel) > 0) {
    const w = Math.min(1, Number(inp.tourTravel) || 0);
    const travelPitch = Math.min(Math.max(pitch, 38), 50);
    pitch += (travelPitch - pitch) * w;
    forwardM *= (1 - w);
    orbit = cinePose.orbit + (orbit - cinePose.orbit) * (1 - w);
    const tBox = inp.travelBox;
    let travelDelta = null;
    if (tBox && Number.isFinite(inp.baseZoom)) {
      const padLat = (tBox.north - tBox.south) * 0.35 + 0.001;
      const padLon = (tBox.east - tBox.west) * 0.35 + 0.001;
      const fitZ = cineFitZoomForBounds(
        { south: tBox.south - padLat, north: tBox.north + padLat, west: tBox.west - padLon, east: tBox.east + padLon },
        travelPitch, 1.2);
      if (Number.isFinite(fitZ)) travelDelta = fitZ - inp.baseZoom;
    }
    if (travelDelta != null) {
      const blended = Math.max(CINE_ACTION_ZOOM - inp.baseZoom, travelDelta);
      zoom = zoom * (1 - w) + blended * w;
    } else {
      zoom += (Math.min(zoom, -0.7) - zoom) * w;
    }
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
  // 1b) Wide-dwell budget: a shot may open wide, but low zoom is punctuation,
  //     never a home. The budget is director-wide: rotating between wide shots
  //     does not re-arm it, and only a genuinely close shot clears it. After
  //     CINE_WIDE_MAX_MS the camera is pulled to the ACTION zoom in absolute
  //     terms: the old delta floor (-0.8) kept a user who framed at z8 at z7-8
  //     for the whole session. Whole-task frames are exempt (deliberate).
  if (!inp.fullTask && !(Number(inp.tourTravel) > 0)) {
    // Absolute action floor for non-establishing shots: the user's framing
    // zoom is a starting point, not a licence for the director to sit
    // kilometres out. Only establishing shots may open wide - and only for the
    // budget below. A tour travel frame is exempt like the whole-task frame:
    // its corridor fit is deliberate, bounded by the pan itself, and pulling
    // in mid-pan would defeat it (pans now reach CINE_TOUR_PAN_MS).
    if (CINE_SHOTS[cineShot]?.family !== 'establishing' && Number.isFinite(inp.baseZoom)) {
      zoom = Math.max(zoom, CINE_ACTION_ZOOM - inp.baseZoom);
    }
    // Sticky, director-wide budget: re-entering a wide-ish shot does not
    // re-arm it. Only a genuinely close framing, held for a few seconds,
    // clears it (a close shot is the proof the camera really came in).
    // Judge on the eased ABSOLUTE pose, not the latched target: the latch hits
    // the pull-in target immediately, which cleared the budget before the
    // camera had actually come in - the establishing frame then ping-ponged
    // between wide and z14. Only the pose reaching the threshold is proof.
    const absZoom = Number.isFinite(inp.baseZoom) ? inp.baseZoom + zoom : null;
    if (absZoom != null && absZoom >= CINE_WIDE_CLEAR_ZOOM) {
      if (!cineWideCloseSinceMs) cineWideCloseSinceMs = nowMs;
      if (nowMs - cineWideCloseSinceMs >= CINE_WIDE_CLEAR_MS) { cineWideSinceMs = 0; cineWideSpent = false; }
    } else {
      cineWideCloseSinceMs = 0;
    }
    // Judge "wide" on this frame's zoom TARGET, not the eased pose: the pose
    // asymptotes to just inside the threshold, so the pose-based test armed
    // the budget late or never (a shot could stay wide forever).
    const wide = zoom <= -1.0 || (absZoom != null && absZoom < CINE_WIDE_ZOOM);
    if (wide && !cineWideSpent) {
      if (!cineWideSinceMs) cineWideSinceMs = nowMs;
      const wideBudgetMs = (CINE_SHOTS[cineShot]?.family === 'establishing'
        ? CINE_WIDE_MAX_ESTABLISHING_MS
        : CINE_WIDE_MAX_MS) * pace;
      if (nowMs - cineWideSinceMs > wideBudgetMs) cineWideSpent = true;
    }
    if (cineWideSpent && Number.isFinite(inp.baseZoom)) {
      zoom = Math.max(zoom, CINE_WIDE_TARGET_ZOOM - inp.baseZoom);
    }
  } else {
    cineWideSinceMs = 0;
  }
  // Framing guards read the director's own zoom (base + eased delta) instead
  // of the live map zoom: the map zoom is last frame's output, so the guards
  // were feeding on themselves.
  const framingZoom = Number.isFinite(inp.baseZoom)
    ? inp.baseZoom + cinePose.zoom
    : Number(mapInstance()?.getZoom?.());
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
    const eyeProbe = ctx.camEyeFromCenter?.(inp.lat, inp.lon, 0, framingZoom, p, inp.course);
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
    const zAbs = framingZoom;
    const vp = ctx.s3dViewportSize?.();
    const vh = vp?.height;
    if (Number.isFinite(zAbs) && vh > 0 && Number.isFinite(inp.lat)) {
      const groundMpp = 40075016.686 * Math.max(0.05, Math.cos(inp.lat * Math.PI / 180)) /
        (512 * Math.pow(2, zAbs));
      const pitchClamped = Math.max(8, Math.min(78, pitch));
      const spanM = groundMpp * vh / Math.max(0.25, Math.sin(pitchClamped * Math.PI / 180));
      // The tour films a known subject: a big lead can carry it out of frame.
      const cap = Math.max(40, spanM * (inp.tourSubject ? 0.10 : 0.25));
      forwardM = Math.max(-cap, Math.min(cap, forwardM));
    }
  }
  // Formation shots frame the gaggle centroid (app.js reads cine.gaggle); the
  // centroid computed this tick must survive into the next one.
  cinePose.gaggle = gaggle;

  // Director zoom cap (Dec 19 2026): never let the camera zoom in past ~14,
  // where DEM/satellite tiles can't keep up during pans. The cap is on the
  // absolute zoom (base + delta), so the delta is clamped accordingly.
  if (Number.isFinite(inp.baseZoom)) {
    const maxDelta = CINE_ZOOM_CAP - inp.baseZoom;
    zoom = Math.min(zoom, maxDelta);
  }

  // Ease all pose parameters on the paced clock. A per-parameter deadband
  // snaps the final sub-pixel approach to the target: the exponential ease
  // otherwise keeps creeping for seconds, and any small target step in that
  // tail reads as a wobble right as the camera comes to rest.
  // EPS reduced to 0.01-0.05 to eliminate visible snaps (was 0.5-1.0).
  // Angular/lead rates are capped (slow-mount): a shot switch demanding a
  // 180 deg orbit swing eases at a deliberate helicopter rate instead of
  // snapping. Landing keeps its urgency (the flare is a real-time event).
  // Low-pass the zoom target BEFORE easing: a shot switch steps the per-shot
  // zoom delta, and easing straight to that step still starts each move at full
  // speed (the fast bursts in the axis trace). The smoothed target turns every
  // switch into one monotone ramp.
  const blendPace = nowMs < cineManualBlendUntilMs ? Math.min(pace, 1) : pace;
  if (def.static) {
    cineZoomTargetSmooth = zoom; // nothing to smooth on a shot that holds still
  } else {
    if (cineZoomTargetSmooth == null || !Number.isFinite(cineZoomTargetSmooth)) cineZoomTargetSmooth = cinePose.zoom;
    // Settle hold: the previous zoom move has landed, so keep the framing
    // fixed while the camera holds the subject before the next move.
    if (nowMs >= cineZoomSettleUntilMs) {
      // Hysteresis: only a deliberate or dwelled-out reversal gets through, so
      // a jittering target cannot pump the dolly.
      const latched = cineLatchZoomTarget(zoom, nowMs);
      const kZoomT = 1 - Math.exp(-(dt / 1000) / (CINE_ZOOM_TARGET_TAU_S * CINE_MOTION_SCALE * blendPace));
      cineZoomTargetSmooth += (latched - cineZoomTargetSmooth) * kZoomT;
    }
  }
  const tauS = (inp.fullTask ? 2.5 : (Number(def.tauS) || CINE_BLEND_TAU_S)) * CINE_MOTION_SCALE * blendPace;
  const k = 1 - Math.exp(-(dt / 1000) / tauS);
  // Landing keeps its real-time urgency (no cap); relaxed shots divide rates
  // by the pace and accelerations by its square so every move keeps its shape
  // and only takes longer.
  const rateScale = def.family === 'landing' ? 0 : 1 / blendPace;
  const accelScale = def.family === 'landing' ? 0 : 1 / (blendPace * blendPace);
  // Acceleration-limited easing: the cap alone steps velocity to its limit in
  // one frame at every shot boundary (measured 723 deg/s^2 on the orbit - the
  // stutter at the START/END of scenes while the middle is smooth). Limiting
  // the change of step per frame ramps into and out of the cap instead.
  // Max change in STEP per frame = accel * dt^2.
  const easeTo = (key, cur, tgt, eps, cap = 0, accel = 0) => {
    let step = (tgt - cur) * k;
    if (cap > 0) {
      const maxStep = cap * (dt / 1000);
      step = Math.max(-maxStep, Math.min(maxStep, step));
      if (accel > 0) {
        const maxDv = accel * (dt / 1000) * (dt / 1000);
        const prev = cineLastStep[key] || 0;
        step = prev + Math.max(-maxDv, Math.min(maxDv, step - prev));
      }
    }
    cineLastStep[key] = step;
    const next = cur + step;
    return Math.abs(tgt - next) < eps ? tgt : next;
  };
  // Deadbands: tight on moving shots so a continuously moving target is
  // tracked without quantising into bursts; coarse on static shots, where the
  // target never moves and one snap to exact rest is the intended end state.
  const epsAng = def.static ? 0.01 : 0.002;
  const epsM = def.static ? 0.05 : 0.005;
  const transActive = nowMs < cineTransitionUntilMs;
  // Fast but smoothly accelerated (Dec 24 2026, user directive): inside the
  // transition window the caps are the NORMAL shot caps scaled by the
  // replay warp - no low hard ceiling - while the accel limits below keep
  // every step change ramped (no sudden jumps). The budget duration bounds
  // the window; the accel ramp bounds the onset.
  // Landing entry (Dec 25 2026 trace): the flare stays real-time, but a shot
  // SWITCH into landing lined up with the uncapped tau ease (41°/s pitch,
  // subject thrown out of frame). Orbit/pitch get finite caps at 2x normal
  // (the landing pitch target is static, so this bounds only the entry
  // swing); the transition-segment rates still apply inside the window.
  const landingCapScale = def.family === 'landing' ? 2 : 0;
  const orbitCapBase = (rateScale || landingCapScale) * CINE_MAX_RATE_ORBIT_DEG_S;
  const pitchCapBase = (rateScale || landingCapScale) * CINE_MAX_RATE_PITCH_DEG_S;
  const effOrbitCap = transActive ? Math.max(orbitCapBase, cineTransitionOrbitRateDegS * cineLastReplayWarp) : orbitCapBase;
  const effPitchCap = transActive ? Math.max(pitchCapBase, cineTransitionPitchRateDegS * cineLastReplayWarp) : pitchCapBase;
  const orbitAccel = (accelScale || landingCapScale) * CINE_MAX_ACCEL_ORBIT_DEG_S2 * (transActive ? cineLastReplayWarp * cineLastReplayWarp : 1);
  const pitchAccel = (accelScale || landingCapScale) * CINE_MAX_ACCEL_PITCH_DEG_S2 * (transActive ? cineLastReplayWarp * cineLastReplayWarp : 1);
  cinePose.orbit = easeTo('orbit', cinePose.orbit, orbit, epsAng, effOrbitCap, orbitAccel);
  cinePose.pitch = easeTo('pitch', cinePose.pitch, pitch, epsAng, effPitchCap, pitchAccel);
  // Flexible end: once aligned, the transition segment closes early.
  if (transActive && Math.abs(norm180(orbit - cinePose.orbit)) < 2 && Math.abs(pitch - cinePose.pitch) < 1.5) {
    cineTransitionUntilMs = 0;
  }
  cinePose.forwardM = easeTo('forwardM', cinePose.forwardM, forwardM, epsM, rateScale && CINE_MAX_RATE_FORWARD_MPS * rateScale, accelScale && CINE_MAX_ACCEL_FORWARD_MPS2 * accelScale);
  // Zoom and the secondary channels: same accel-limited profile, so every
  // channel starts and stops along a ramp instead of a burst.
  cinePose.zoom = easeTo('zoom', cinePose.zoom, cineZoomTargetSmooth, epsAng, CINE_MAX_RATE_ZOOM_PER_S * rateScale, CINE_MAX_ACCEL_ZOOM_PER_S2 * accelScale);
  cinePose.roll = easeTo('roll', cinePose.roll, rollTarget, epsAng, CINE_MAX_RATE_ROLL_DEG_S * rateScale, CINE_MAX_ACCEL_ROLL_DEG_S2 * accelScale);
  cinePose.dutch = easeTo('dutch', cinePose.dutch, dutchTarget, epsAng, CINE_MAX_RATE_DUTCH_DEG_S * rateScale, CINE_MAX_ACCEL_DUTCH_DEG_S2 * accelScale);
  cinePose.elevation = easeTo('elevation', cinePose.elevation, elevationTarget, epsM, CINE_MAX_RATE_ELEVATION_MPS * rateScale, CINE_MAX_ACCEL_ELEVATION_MPS2 * accelScale);
  cinePose.belowM = easeTo('belowM', cinePose.belowM, belowWanted, epsM, CINE_MAX_RATE_BELOW_MPS * rateScale, CINE_MAX_ACCEL_BELOW_MPS2 * accelScale);
  cinePose.crane = easeTo('crane', cinePose.crane, craneTarget, epsM, CINE_MAX_RATE_CRANE_MPS * rateScale, CINE_MAX_ACCEL_CRANE_MPS2 * accelScale);
  // Zoom settle bookkeeping: accumulate the signed travel of the eased zoom.
  // Once a move lands (step ~0), hold the framing for 5 s after an inward move
  // or 2 s after an outward one before anything may move it again.
  const zStep = cineLastStep.zoom || 0;
  if (Math.abs(zStep) > 1e-5) {
    if (cineZoomMoveAcc && Math.sign(zStep) !== Math.sign(cineZoomMoveAcc)) cineZoomMoveAcc = 0;
    cineZoomMoveAcc += zStep;
  } else if (Math.abs(cineZoomMoveAcc) > 0.03 && nowMs >= cineZoomSettleUntilMs) {
    cineZoomSettleUntilMs = nowMs + (cineZoomMoveAcc > 0 ? CINE_ZOOM_SETTLE_IN_MS : CINE_ZOOM_SETTLE_OUT_MS);
    cineZoomMoveAcc = 0;
  }
  // Sway amplitude fades instead of snapping: hard-zeroing it on a static shot
  // popped the drift offset (up to 7 deg) on the first static frame.
  // Its own 0.3s tau + 0.01 deadband: easeTo's third arg is a SNAP threshold,
  // so the old `easeTo(..., 0.3)` faded at the shot's blend tau and then snapped
  // the last 0.3 (2 deg of visible pop on the orbit sway).
  // Long holds settle to REST: the sway is there to avoid dead stops between
  // scenes, but a 30 s establishing move that ends perfectly still is exactly
  // the reference feel (it holds its final framing ~10 s). Rest is earned by
  // holding - a shot change re-arms the sway.
  const kDrift = 1 - Math.exp(-(dt / 1000) / CINE_DRIFT_SCALE_TAU_S);
  const driftTarget = def.static ? 0 : holdW;
  const nextDrift = cineDriftScale + (driftTarget - cineDriftScale) * kDrift;
  cineDriftScale = Math.abs(driftTarget - nextDrift) < 0.01 ? driftTarget : nextDrift;
  for (const key of CINE_POSE_KEYS) {
    if (!Number.isFinite(cinePose[key])) cinePose[key] = key === 'pitch' ? 55 : 0;
  }

  // Clamp small values to zero
  if (Math.abs(cinePose.roll) < 0.05) cinePose.roll = 0;
  if (Math.abs(cinePose.dutch) < 0.05) cinePose.dutch = 0;
  if (Math.abs(cinePose.elevation) < 1) cinePose.elevation = 0;
  // Capture clean orbit (without drift) for loop phase preservation.
  // This is used when transitioning between looping shots.
  cinePoseBaseOrbit = cinePose.orbit;
  // Continuous camera layer: the eased pose settles to a rest pose, which
  // reads as the camera stopping at the end of a move. A slow orbit sway,
  // dolly breathing and pitch breathing ride on top, added on the way out so
  // the eased pose stays a clean anchor for shot changes, and keep the motion
  // alive through holds and scene changes (no dead stops between scenes).
  // Static shots opt out.
  const driftScale = cineDriftScale;
  const driftT = nowMs / 1000;
  return {
    ...cinePose,
    orbit: cinePose.orbit + driftScale * CINE_DRIFT_ORBIT_DEG * Math.sin(driftT * 2 * Math.PI / CINE_DRIFT_ORBIT_SEC),
    zoom: cinePose.zoom + driftScale * CINE_DRIFT_ZOOM * Math.sin(driftT * 2 * Math.PI / CINE_DRIFT_ZOOM_SEC),
    pitch: Math.max(8, Math.min(85, cinePose.pitch + driftScale * CINE_DRIFT_PITCH_DEG * Math.sin(driftT * 2 * Math.PI / CINE_DRIFT_PITCH_SEC))),
    // Thermal-lock channels for the camera layer: `lock` scales the
    // course-following gimbal step down (frozen base while locked), `core` is
    // the pivot the frame should hold.
    lock: cineLockW,
    turnRateDegS: cineTurnRateDegS,
    loop: !!(def.loop || def.spiral),
    family: def.family || '',
    // Fast-panning scenes (loop/flyby/wingtip-orbit/whip): the camera layer
    // pulls back extra at high replay speed so the subject stays framed.
    fastPan: !!(def.loop || def.spiral || def.flyby || def.wingtipOrbit || def.fastPan),
    pitchTarget: pitch,
    transition: nowMs < cineTransitionUntilMs,
    shotAgeMs: Math.max(0, nowMs - (cineShotSinceMs || nowMs)),
    core: cineLockW > 0 && (cineLockPivot || cineLockCore)
      ? { lat: (cineLockPivot || cineLockCore).lat, lon: (cineLockPivot || cineLockCore).lon }
      : null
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
  return Math.max(fitRange ? 9 : CINE_ZOOM_ABS_MIN,
    Math.min(fitRange ? 15.5 : CINE_ZOOM_ABS_MAX, baseZoom + delta));
}
export function cineButtonState() {
  const def = CINE_SHOTS[cineShot] || {};
  const minMs = Number(def.minMs) || CINE_MIN_SHOT_MS;
  return {
    shot: cineShot, auto: cineAuto, label: def.label || cineShot,
    family: def.family || '',
    pitch: Number(def.pitch) || 0,
    progress: cineShotSinceMs ? Math.max(0, Math.min(1, (cinePacedMs - cineShotSinceMs) / minMs)) : 0
  };
}
// [ / ] cycle shots, 0 returns to auto, 1-5 pick a shot. Returns true when the
// key was consumed. A pick is a one-shot override: it plays that shot's hold and
// then auto resumes (see cineManualUntilMs).
export function cineKeyCommand(key) {
  if (key === '0') { cineAuto = true; cineManualUntilMs = 0; cineNextScoreMs = 0; return true; }
  if (key === '[' || key === ']') {
    cineAuto = false;
    // Cycle in the elevation-interleaved order, not declaration order.
    const idx = Math.max(0, CINE_CYCLE_IDS.indexOf(cineShot));
    cineShot = CINE_CYCLE_IDS[(idx + (key === ']' ? 1 : CINE_CYCLE_IDS.length - 1)) % CINE_CYCLE_IDS.length];
    cineShotSinceMs = 0;
    cineLoopOrbit = null; cineVertigoActive = false; cineWhipActive = false;
    armManualShotHold();
    return true;
  }
  if (/^[1-5]$/.test(key)) {
    cineAuto = false;
    cineShot = CINE_SHOT_IDS[Number(key) - 1] || cineShot;
    cineShotSinceMs = 0;
    cineLoopOrbit = null; cineVertigoActive = false; cineWhipActive = false;
    armManualShotHold();
    return true;
  }
  return false;
}
function armManualShotHold() {
  const hold = cineManualHoldOverrideMs != null && !Number.isNaN(cineManualHoldOverrideMs)
    ? cineManualHoldOverrideMs
    : Math.max(CINE_MANUAL_HOLD_MIN_MS, Number(CINE_SHOTS[cineShot]?.minMs) || CINE_MIN_SHOT_MS);
  cineManualUntilMs = cinePacedMs + hold;
  cineManualBlendUntilMs = cinePacedMs + 6000;
}
// Leaving cinematic: back to auto and drop per-session motion/tour state.
// Every field the director accumulates is reset here: half-resets used to leak
// a stale paced clock, narrative phase and gaggle into the next session.
export function cineResetDirector() {
  cineAuto = true;
  cineManualUntilMs = 0;
  cineShotSinceMs = 0;
  cineTransitionUntilMs = 0;
  cinePrevShotForTransition = null;
  cineLastReplayWarp = 1;
  cineNextScoreMs = 0;
  cineLastReason = '';
  cineLoopOrbit = null;
  cineSlowmoArmed = false;
  cineSlowmoHoldMs = 0;
  if (cineSlowmoMs > 0) { cineSlowmoMs = 0; cineExtraCtx?.cineSlowmoChanged?.(false); }
  cineLastStep = { orbit: 0, pitch: 0, forwardM: 0, zoom: 0, roll: 0, dutch: 0, elevation: 0, belowM: 0, crane: 0 };
  cineZoomTargetSmooth = null;
  cineZoomLatch = null; cineZoomLatchDir = 0; cineZoomLatchAtMs = 0;
  cineGaggleSmooth = 0;
  cineZoomMoveAcc = 0;
  cineZoomSettleUntilMs = 0;
  cineVertigoActive = false; cineVertigoBaseForward = 0;
  cineWhipActive = false; cineWhipBaseOrbit = 0; cineWhipDelta = 0; cineWhipDir = 1;
  cineWideSinceMs = 0; cineWideSpent = false; cineWideCloseSinceMs = 0;
  cineShotHistory = [];
  cineNarrativePhase = 'opening'; cinePhaseTimer = 0;
  cineTurnRateDegS = null; cinePrevCourseDeg = null; cinePrevCourseMs = 0; cinePrevContentStepMs = 0;
  cineLockAccumDeg = 0; cineLockSign = 0; cineLockW = 0; cineLockCore = null;
  cineLockTotalDeg = 0; cineLockRearm = false; cineLockPivot = null;
  cineLockSamples = []; cineLockSampleAtMs = 0; cineLockContentAtMs = 0;
  cineTerrainOk = true; cineTerrainCheckAtMs = 0; cineTerrainBlockedSinceMs = 0;
  cineLastLanding = false;
  cineSunCached = null; cineSunCheckAtMs = 0; cineSunContentMs = 0;
  cineGaggle = { n: 0, lat: null, lon: null, atMs: 0 };
  cinePose.gaggle = null;
  cineDownSince.clear(); cineDownCache.clear(); cineStuckUntil.clear();
  cineRecordLandedCache.clear();
  cineRidgeCache = { atMs: 0, lat: NaN, lon: NaN, heading: NaN, speed: NaN, result: null };
  cineTerrainHereCache = { atMs: 0, lat: NaN, lon: NaN, value: null };
  cineReplayPointIndex = { arr: null, map: null };
  cineDriftScale = 1;
  cinePoseBaseOrbit = 0;
  cineDramaticCooldown = 0;
  cineFirstThermal = false;
  cineFirstRidge = false;
  cineFinalGlideDetected = false;
  cineCandCache = { atMs: 0, replay: false, sig: '', list: [] };
  // Paced-clock state: keeping it made re-entry pop (drift phase resumed
  // mid-cycle and a stale wall anchor gave the first ease a 400 ms step).
  cinePacedMs = 0; cineLastWallMs = 0; cineLastTickMs = 0;
  cineTour = { addr: null, kind: 'leader', segKey: '', sinceMs: 0, pan: null, pos: null, tgt: null, nextCheckinMs: 0,
    lastFullTaskMs: 0, lastVisitAddr: null, groupsAtMs: 0, groups: [], fitZoom: null,
    leaderAddr: '', leaderAtMs: 0, still: null };
  cineTourOrder = { atMs: -Infinity, replay: false, list: [] };
  cineSelectionPool = null;
}
// Chase camera exited while cinematic stays on: stop the loop/dolly state.
export function cineStopLoop() { cineLoopOrbit = null; cineVertigoActive = false; cineWhipActive = false; }
// Pan-test mode (?cinePanTest=1, set by app.js at boot): periodically force
// a tour switch to the farthest ranked pilot with doubled pan durations, so
// a long pan is available on demand for diagnostics captures. Off by default
// and inert in normal use.
let cinePanTestMode = false;
export function setCinePanTestMode(v) { cinePanTestMode = !!v; }
// Multi-selection subject set for the tour (see cineSelectionPool): all listed
// aircraft are filmed by rotation. Empty/null clears it.
export function setCineSelectionSubjects(list) {
  cineSelectionPool = Array.isArray(list) && list.length ? list.slice() : null;
  cineTourOrder.atMs = -Infinity;
}
export function cineSelectionPoolActive() { return !!cineSelectionPool; }
// Video export advances the director per output frame. The frame step is the
// export's own frame duration: a fixed 24 fps step made every cine move run
// 25% fast in a 30 fps export (the director advances 41.7 ms per 33.3 ms frame).
export function setCineFramePaced(v, fps) {
  cineFramePaced = !!v;
  const f = Number(fps);
  if (Number.isFinite(f) && f > 0) cineFrameStepMs = 1000 / f;
  // The two modes use different clocks: drop the wall anchor so the first
  // tick after a switch starts from a sane delta, not a stale 400 ms clamp.
  cineLastWallMs = 0;
}

// Compact director state for the app's diagnostics line: who is framed, in
// which segment, how long the shot has been held, whether the DEM gate is
// what is holding it, plus the tuning surfaces added in the Dec 2026 review
// passes (post-dramatic cooldown, milestone latches, best gaggle linearity).
// Diagnostics: count subject-out-of-viewport episodes. app.js computes
// `inView` from the 3D projection after the camera is applied; null/unknown
// never books a loss. One episode counts once, after 1 s continuously out, so
// a transition frame or a deliberately framed whole-task shot is not a loss.
// `camera` ({pitch, zoom}) is the applied camera at the moment of counting,
// kept on the last loss so the diag says WHICH pose loses the subject.
export function cineNoteSubjectLoss(inView, nowMs, camera = null) {
  const t = Number(nowMs);
  if (inView !== false) {
    // Finalise the episode's duration: outMs at booking is trivially the 1 s
    // threshold, the real length is only known when the subject returns.
    if (cineSubjectLossCounted && cineSubjectLastLoss && Number.isFinite(t)) {
      cineSubjectLastLoss.outMs = Math.round(t - cineSubjectOutSinceMs);
    }
    cineSubjectOutSinceMs = 0; cineSubjectLossCounted = false; cineSubjectWorst = null;
    return;
  }
  if (!Number.isFinite(t)) return;
  // Keep the worst screen sample of the streak (how far outside, and where).
  if (camera) {
    const x = Number(camera.x), y = Number(camera.y), w = Number(camera.w), h = Number(camera.h);
    if (camera.behind) {
      if (!cineSubjectWorst?.behind) cineSubjectWorst = { marginPx: Math.round(Number(w) || 0), pos: 'behind', behind: true };
    } else if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
      const margin = Math.max(-x, x - w, -y, y - h);
      if (!cineSubjectWorst || margin > cineSubjectWorst.marginPx) {
        cineSubjectWorst = { marginPx: Math.round(margin), pos: `${Math.round(x)},${Math.round(y)}`, behind: false };
      }
    }
  }
  if (!cineSubjectOutSinceMs) { cineSubjectOutSinceMs = t; return; }
  if (!cineSubjectLossCounted && t - cineSubjectOutSinceMs >= 1000) {
    cineSubjectLostCount++;
    cineSubjectLossCounted = true;
    const pitch = Number(camera?.pitch), zoom = Number(camera?.zoom);
    cineSubjectLastLoss = {
      shot: cineShot,
      pitch: Number.isFinite(pitch) ? Math.round(pitch * 10) / 10 : null,
      zoom: Number.isFinite(zoom) ? Math.round(zoom * 10) / 10 : null,
      phase: cineNarrativePhase,
      outMs: Math.round(t - cineSubjectOutSinceMs),
      marginPx: cineSubjectWorst ? cineSubjectWorst.marginPx : null,
      pos: cineSubjectWorst ? cineSubjectWorst.pos : null,
    };
  }
}

export function cineDiag() {
  let formation = null;
  for (const g of cineTour.groups || []) {
    if (Number.isFinite(g.formationConcentration) && (formation == null || g.formationConcentration > formation)) {
      formation = g.formationConcentration;
    }
  }
  return {
    subj: cineTour.addr || '',
    kind: cineTour.kind || '',
    shotAgeS: cineShotSinceMs ? Math.max(0, (cinePacedMs - cineShotSinceMs) / 1000) : 0,
    terrainOk: !!cineTerrainOk,
    landing: !!cineLastLanding,
    lost: cineSubjectLostCount,
    lastLoss: cineSubjectLastLoss,
    family: CINE_SHOTS[cineShot]?.family || '',
    reason: cineLastReason || '',
    phase: cineNarrativePhase,
    cooldown: cineDramaticCooldown,
    milestones: (cineFirstThermal ? 'T' : '-') + (cineFirstRidge ? 'R' : '-') + (cineFinalGlideDetected ? 'F' : '-'),
    formation: formation == null ? null : Math.round(formation * 100) / 100,
    lock: Math.round(cineLockW * 100) / 100,
    core: (cineLockPivot || cineLockCore) ? { lat: Math.round((cineLockPivot || cineLockCore).lat * 1e5) / 1e5, lon: Math.round((cineLockPivot || cineLockCore).lon * 1e5) / 1e5 } : null,
    leader: cineTour.leaderAddr || '',
    cands: cineCandCache.list.length,
    groups: (cineTour.groups || []).length
  };
}

// Cine helpers: the cinematic trace summary and the honest button state.
// Extracted from app.js Dec 21 2026. Live state stays in app.js and is reached
// through cineExtraCtx accessors.

let cineExtraCtx = null;

function cineTraceSummary() {
  if (cineExtraCtx.cineTrace().length < 10) return '';
  const stat = (key, wrap = false, eps = 1e-3) => {
    let rev = 0, dir = 0, min = Infinity, max = -Infinity;
    let lastRaw = null, unwrapped = 0, lastV = null;
    for (const x of cineExtraCtx.cineTrace()) {
      const raw = x[key];
      if (!Number.isFinite(raw)) continue;
      let v = raw;
      if (wrap) {
        if (lastRaw != null) unwrapped += ((raw - lastRaw + 540) % 360) - 180;
        lastRaw = raw;
        v = unwrapped;
      }
      min = Math.min(min, v); max = Math.max(max, v);
      if (lastV != null) {
        const d = v - lastV;
        if (Math.abs(d) > eps) { const dd = Math.sign(d); if (dir && dd !== dir) rev++; dir = dd; }
      }
      lastV = v;
    }
    if (!Number.isFinite(min)) return `${key} -`;
    return `${key} ${min.toFixed(1)}..${max.toFixed(1)} rev${rev}`;
  };
  const st = cineExtraCtx.cineButtonState();
  const last = cineExtraCtx.cineTrace()[cineExtraCtx.cineTrace().length - 1];
  const spanMs = last.t - cineExtraCtx.cineTrace()[0].t;
  const spanS = (spanMs / 1000).toFixed(1);
  const applyRate = spanMs > 0 ? ((cineExtraCtx.cineTrace().length - 1) * 1000 / spanMs).toFixed(0) : '?';
  // Recent apply rate over the last 5 s of trace: the span average dilutes
  // with pauses/mode toggles, this shows the in-play cadence (compare fps=).
  let applyRecent = '?';
  {
    const cutoff = last.t - 5000;
    let n = 0;
    for (let i = cineExtraCtx.cineTrace().length - 1; i >= 0 && cineExtraCtx.cineTrace()[i].t >= cutoff; i--) n++;
    if (n >= 2) {
      const wMs = last.t - cineExtraCtx.cineTrace()[cineExtraCtx.cineTrace().length - n].t;
      applyRecent = wMs > 0 ? String(Math.round((n - 1) * 1000 / wMs)) : '?';
    }
  }
  const fps = Number.isFinite(cineExtraCtx.s3dLastFps()) ? cineExtraCtx.s3dLastFps().toFixed(0) : '?';
  const cd = typeof cineExtraCtx.cineDiag === 'function' ? cineExtraCtx.cineDiag() : null;
  const tourTxt = cd
    ? ` subj=${cd.subj || '-'} kind=${cd.kind || '-'} shotAge=${Math.max(0, Math.round(cd.shotAgeS))}s gate=${cd.terrainOk ? 'ok' : 'dem'}` +
      ` phase=${cd.phase || '-'}${cd.reason ? `/${cd.reason}` : ''}` +
      `${cd.cooldown ? ` cd${cd.cooldown}` : ''} m[${cd.milestones || '---'}]` +
      `${cd.formation != null ? ` form=${cd.formation}` : ''}` +
      ` leader=${cd.leader || '-'} cands=${cd.cands} groups=${cd.groups} lost=${cd.lost || 0}`
      + ` lastLoss=${cd.lastLoss ? `${cd.lastLoss.shot}/p${cd.lastLoss.pitch ?? '-'}/z${cd.lastLoss.zoom ?? '-'}/${cd.lastLoss.phase || '-'}/${(cd.lastLoss.outMs / 1000).toFixed(1)}s${cd.lastLoss.marginPx != null ? `/out${cd.lastLoss.marginPx}px@${cd.lastLoss.pos}` : ''}` : '-'}`
      + ` landing=${cd.landing ? 1 : 0} base=${Number.isFinite(cineExtraCtx.cineBaseZoom()) ? cineExtraCtx.cineBaseZoom().toFixed(1) : '-'}`
      + ` errZ=${cineExtraCtx.cineSubjectErrZoom().toFixed(1)} pSet=${cineExtraCtx.chaseUserPitchSet() ? 1 : 0} zSet=${cineExtraCtx.chaseUserAdjusted() ? 1 : 0}`
    : '';
  return `cine: shot=${st.label}${st.auto ? '' : ' (pinned)'} span=${spanS}s fps=${fps} apply=${applyRate}/s r5=${applyRecent}/s${tourTxt} ` +
    `${stat('pitch', false, 0.05)} | ${stat('bearing', true, 0.05)} | ${stat('zoom', false, 0.005)} | ${stat('elev', false, 0.3)} | ` +
    `below=${(Number(last.below) || 0).toFixed(0)} travel=${(Number(last.travel) || 0).toFixed(2)}`;
}
function cineButtonUiState() {
  const mapOk = cineExtraCtx.map3dReady() && cineExtraCtx.map3dActive() && !cineExtraCtx.map3dPaused();
  // A subject captured in one transport mode is meaningless in the other.
  if (cineExtraCtx.cineSelectionPoolActive() && cineExtraCtx.cinePoolReplayMode() !== cineExtraCtx.replayActive()) cineExtraCtx.setCineSelectionSubjects(null);
  // Cine needs a subject it can actually frame: a followed aircraft with a
  // position at the playhead, a user selection in view (activating follows it
  // or hands several to the tour), or a competition field the tour can film.
  // An empty/all-landed field leaves the tour with nothing to frame, so the
  // button stays hidden rather than doing nothing.
  const following = cineExtraCtx.replayActive() ? !!cineExtraCtx.replayFollowAddress() : !!cineExtraCtx.followedAddress();
  let subjectOk = false;
  if (following) {
    if (cineExtraCtx.replayActive()) {
      const pos = cineExtraCtx.interpolateReplayFocusPosition(cineExtraCtx.replayTsMs());
      subjectOk = !!(pos && Number.isFinite(pos.lat) && !pos.noFix);
    } else {
      subjectOk = !!cineExtraCtx.findAircraftByAddress(cineExtraCtx.followedAddress());
    }
  }
  let selectionReady = false;
  if (!subjectOk) {
    try { selectionReady = cineExtraCtx.cineSelectedAircraft().length > 0; } catch (_) { selectionReady = false; }
  }
  let compActive = false;
  try { compActive = !!cineExtraCtx.activeTask()?.() && cineExtraCtx.compTaskInView(); } catch (_) {}
  let tourReady = false;
  if (compActive && !subjectOk) {
    try {
      if (cineExtraCtx.replayActive()) {
        // Ranked includes landed records (the replay tour ranks standings), so
        // also require someone actually flying at this moment of the replay.
        tourReady = cineExtraCtx.competitionRankedAddresses(1).length > 0 &&
          (cineExtraCtx.replayPoints() || []).some(p => p && Number.isFinite(p.lat) && !p.noFix &&
            Number(p.speed) > 2 && Number(p.aircraftType) !== 15);
      } else {
        // Live list already skips landed records; empty = nothing to film.
        tourReady = cineExtraCtx.competitionTourAddresses(1).length > 0;
      }
    } catch (_) { tourReady = true; } // never hide on doubt
  }
  // FPV is excluded: the eye path owns the camera there, the director is skipped.
  const chaseRunning = cineExtraCtx.replayActive()
    ? (!!cineExtraCtx.replayFollowAddress() && !!cineExtraCtx.replayChaseActive() && !cineExtraCtx.replayFpvActive())
    : (!!cineExtraCtx.followedAddress() && !!cineExtraCtx.followChaseActive() && !cineExtraCtx.followFpvActive());
  // A bare selection is not a running tour: the drive loop only runs for a
  // selection POOL (2+ selected) or a competition field. A single selection is
  // the subject the next tap follows (see the click handler), so the button
  // must stay unlit until that tap actually starts the chase.
  // Comp/selection tour context keeps the button stable: tourReady can blip
  // during replay point/ranking rebuilds, which would otherwise hide an active
  // cine tour mid-replay.
  const tourContext = cineExtraCtx.cineSelectionPoolActive() || compActive;
  const tourRunning = cineExtraCtx.cinematicMode() && !following && tourContext;
  const running = !!cineExtraCtx.cinematicMode() && (chaseRunning || tourRunning);
  // Always show while running: a subject that momentarily has no fix (replay
  // gap), gets pruned, or a paused map must never strand the user with no
  // exit tap (Dec 24 2026 report: button disappeared mid-cine).
  const show = running || !!((subjectOk || selectionReady || tourReady) && mapOk);
  return { show, running };
}

export function initCineExtra(c) {
  cineExtraCtx = c;
}

export { cineTraceSummary, cineButtonUiState };

