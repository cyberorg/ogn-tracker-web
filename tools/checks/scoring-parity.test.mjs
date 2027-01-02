// Competition scoring parity gate (item: "two engines must stay in lockstep").
//
//   * The client half runs the REAL extracted client code (comp-scoring.js —
//     the same module comp.js imports) driven by scoreClientTrack(), a thin
//     per-sample state machine mirroring comp.js evaluateCompetitionStarts.
//   * The server half runs the REAL PHP engine: ogn-proxy.php's
//     competition_build_results endpoint against a scratch SQLite DB seeded
//     with the same fixture tracks (tools/checks/scoring-parity.php).
//   * Any rule change must land in comp-scoring.js AND ogn-proxy.php (and,
//     when intended, updated fixtures) IN ONE COMMIT — a one-sided change
//     fails here. See AGENTS.md "Scoring parity gate".
//
// Loop-level rules (60 s hold, fixed-gate movement, landed thresholds) live in
// BOTH evaluateCompetitionStarts and $buildCompetitionResults and are mirrored
// in scoreClientTrack(); when touching them, touch all three places together.
//
// Usage: node tools/checks/scoring-parity.test.mjs [repo-root]
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import {
  compEpochMs, compElapsedHours, compPlausibleKmh, taskSssTurnpoint, taskStartDirection, taskStartWindowMs, taskTpIsLine,
  taskPointDistanceM, taskTpReached, taskTpRemainingM, taskTpSegmentOutsideM, taskTpLateReached, taskGrazePromotionOk,
  taskTotalDistanceKm, taskEssGoalSliceKm, computeTaskProgress, renormalizeTaskDistances, taskSssEpochMs, compResultsSummary,
} from '../../js/comp-scoring.js';

const require = createRequire(import.meta.url);
const DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.argv[2] || path.resolve(DIR, '..', '..');
const fx = JSON.parse(readFileSync(path.join(DIR, 'fixtures', 'scoring-fixtures.json'), 'utf8'));

// Small haversine used only for the landing movement guard (no task object).
function sampleDistM(a, b) {
  const R = 6371008.8;
  const p1 = a.lat * Math.PI / 180, p2 = b.lat * Math.PI / 180;
  const dp = p2 - p1, dl = (b.lon - a.lon) * Math.PI / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`ok    ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`);
}

check('avg guards: sub-30 s elapsed has no average', compElapsedHours(1796736600000, 1796736601000) === null);
check('avg guards: normal elapsed still yields hours', Math.abs(compElapsedHours(1796736600000, 1796740200000) - 1) < 1e-9);
check('avg guards: absurd speed rejected, normal kept', compPlausibleKmh(10135.8) === null && compPlausibleKmh(28.7) === 28.7);

// --- JS side: thin driver over the real client scoring core ------------------
// Mirrors the per-pilot flow of comp.js evaluateCompetitionStarts for a full
// sample track. Deliberate simplifications (both cosmetic, both mirrored by
// the PHP engine): TP-hit times use the tagging sample's timestamp (no
// interpolation), and the SSS line gate keeps the sample time as the pending
// start (no signed-distance interpolation) — exactly what ogn-proxy.php does.
function scoreClientTrack(task, samples, address = '', rosterSet = null, snapCtx = null) {
  const sss = taskSssTurnpoint(task);
  const sssPrev = (task.turnpoints || [])[sss.index - 1] || null;
  const lineStart = taskTpIsLine(sss.tp);
  const dir = taskStartDirection(task);
  const win = taskStartWindowMs(task);
  const gatesMs = task.timeGatesMs || [];
  const gateAfterMs = Math.max(0.5, Number(task.windowHoursAfter) || 6) * 3600000;
  const gateIndexFor = (ms) => gatesMs.findIndex(g => ms >= g && ms <= g + gateAfterMs);
  const fixedGateMs = String(task.startMode || 'regatta') === 'fixed' && gatesMs.length === 1 ? Number(gatesMs[0]) : 0;
  const essIdxD = (Number.isInteger(task.essIndex) && task.essIndex >= 0) ? task.essIndex
    : ((Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : (task.turnpoints?.length || 1) - 1);
  const goalIdxD = (Number.isInteger(task.goalIndex) && task.goalIndex >= 0) ? task.goalIndex : (task.turnpoints?.length || 1) - 1;
  const st = {
    status: 'none', lastInside: null, startedAtMs: 0, pendingStartMs: 0, outsideSinceMs: 0, pendingFixCount: 0, pendingSinceMs: 0,
    tpIndexReached: sss.index, essAtMs: null, finishedAtMs: null, landedAtMs: null,
    frozen: false, madeKm: 0, bestMadeKm: 0, lastSampleMs: 0, lastLat: NaN, lastLon: NaN, lastDistM: NaN, lastMoveAtMs: 0, minAlt: null,
    lateEssMs: null, lateGoalMs: null, tpGrazeMin: {},
  };
  // Goal-area promotion tracking (mirrors comp.js + builder): per-TP graze
  // minima + independent ESS/goal entries. Pre-freeze entries count on
  // engine state; post-freeze need builder-style airborne evidence.
  const updateLateGrazeD = (a, prevSample, evidence, nowMs) => {
    if (!prevSample) return;
    const tpsD = task.turnpoints || [];
    for (let gi = sss.index + 1; gi <= goalIdxD; gi++) {
      const o = taskTpSegmentOutsideM(a, tpsD[gi], tpsD[gi - 1], task, prevSample);
      if (Number.isFinite(o) && (st.tpGrazeMin[gi] === undefined || o < st.tpGrazeMin[gi])) st.tpGrazeMin[gi] = o;
    }
    if (essIdxD < goalIdxD && evidence) {
      // Latest ESS tag wins (see comp.js): the real ESS is the one right
      // before the goal entry, not an early en-route clip.
      if (taskTpLateReached(task, essIdxD, a, prevSample)) st.lateEssSeenMs = nowMs;
      if (st.lateEssSeenMs && !st.lateGoalMs && nowMs >= st.lateEssSeenMs && taskTpLateReached(task, goalIdxD, a, prevSample)) {
        // Airborne gate at the goal entry: alt gain over the running minimum
        // + a moving step (mirrors comp.js / builder).
        const stepM = prevSample ? sampleDistM(prevSample, a) : NaN;
        const stepDt = prevSample ? (nowMs - Number(prevSample.receivedAtMs)) / 1000 : NaN;
        const stepSpd = Number.isFinite(stepM) && Number.isFinite(stepDt) && stepDt > 0 && stepDt <= 120 ? stepM / stepDt : 0;
        const altGain = Number.isFinite(Number(st.minAlt)) && Number.isFinite(Number(a.altitude)) ? Number(a.altitude) - Number(st.minAlt) : Infinity;
        // Require untagged TPs already within the graze window at this entry:
        // rejects a start-field pass when SSS/ESS/GOAL share a point (mirrors
        // comp.js + builder).
        if (altGain > 50 && stepSpd > 1.5 && taskGrazePromotionOk(task, st.tpIndexReached || 0, st.tpGrazeMin)) {
          st.lateGoalMs = nowMs; st.lateEssMs = st.lateEssSeenMs;
        }
      }
    }
  };
  const applyPromotionD = (totalKmP) => {
    if (!st.essAtMs) st.essAtMs = st.lateEssMs;
    if (!st.finishedAtMs) st.finishedAtMs = st.essAtMs;
    st.tpIndexReached = goalIdxD;
    st.status = 'goal';
    st.madeKm = totalKmP;
    st.bestMadeKm = Math.max(st.bestMadeKm, totalKmP + taskEssGoalSliceKm(task));
    st.frozenMadeKm = totalKmP;
  };
  // Snapshot bucket series (mirrors comp.js scanPilotSnapshots recording at
  // full sample rate when snapCtx is given): fill-forward between fixes.
  const series = snapCtx ? {
    made: new Float32Array(snapCtx.buckets), tp: new Uint8Array(snapCtx.buckets), st: new Uint8Array(snapCtx.buckets),
    lastFilled: -1, prevMade: 0, prevTp: 0, prevSt: 0,
  } : null;
  st.series = series;
  // Roster-only mode (mirrors the comp.js evaluateCompetitionStarts guard):
  // non-roster pilots are never scored.
  if (task.flymaster?.rosterOnly && rosterSet && !rosterSet.has(String(address).toLowerCase())) return st;
  const startEligible = (ms) => {
    if (!st.startedAtMs) return true;
    if (gatesMs.length <= 1) return false; // first valid crossing wins
    return gateIndexFor(ms) > gateIndexFor(st.startedAtMs);
  };
  for (const s of samples) {
    const a = { lat: s.lat, lon: s.lon, agl: s.aglM, altitude: s.altM, speed: s.speedMps, receivedAtMs: s.tsMs };
    const now = s.tsMs;
    const distM = lineStart ? taskTpRemainingM(a, sss.tp, sssPrev, task) : taskPointDistanceM(a, sss.tp, task);
    const inside = lineStart ? taskTpReached(a, sss.tp, sssPrev, task) : distM <= Number(sss.tp.radiusM);
    const airborne = a.speed >= 5 || a.agl >= 40 || a.altitude >= 100;
    st.minAlt = st.minAlt === null ? a.altitude : Math.min(st.minAlt, a.altitude);
    const wasInside = st.lastInside;

    if (inside && airborne && (st.status === 'none')) st.status = 'armed';

    let canStartNow = !win || (now >= win.start && now <= win.end);
    if (canStartNow && gatesMs.length > 1) {
      canStartNow = gatesMs.some(ms => now >= ms && now <= ms + gateAfterMs);
    }
    if (task.takeoffOpenMs && now < task.takeoffOpenMs) canStartNow = false;
    if (task.takeoffCloseMs && now > task.takeoffCloseMs) canStartNow = false;

    // Fixed single time gate: start at the gate instant when already inside,
    // else at the first moving fix after the gate (inside or outside SSS;
    // movement = step speed from the previous sample, mirroring the builder).
    if (fixedGateMs && !st.startedAtMs && now >= fixedGateMs) {
      let stepKmh = 0;
      if (st.lastSampleMs > 0 && Number.isFinite(st.lastLat) && Number.isFinite(st.lastLon)) {
        stepKmh = sampleDistM({ lat: st.lastLat, lon: st.lastLon }, a) / Math.max(1, (now - st.lastSampleMs) / 1000) * 3.6;
      }
      if (stepKmh >= 5) {
        const alreadyInside = st.lastInside === true;
        st.status = 'started';
        st.startedAtMs = alreadyInside ? fixedGateMs : now;
        st.tpIndexReached = sss.index; st.essAtMs = null; st.finishedAtMs = null;
        st.lateEssMs = null; st.lateGoalMs = null; st.tpGrazeMin = {};
        st.pendingStartMs = 0; st.outsideSinceMs = 0;
      }
    }
    // Crossing with a 60 s outside hold, start backdated to the crossing instant.
    if (canStartNow && wasInside !== null && airborne) {
      const crossed = (dir === 'EXIT') ? (wasInside === true && inside === false) : (wasInside === false && inside === true);
      if (crossed && startEligible(now)) {
        let startAtMs = now;
        if (st.lastSampleMs > 0 && st.lastSampleMs < now && Number.isFinite(st.lastDistM)) {
          const gateR = lineStart ? 0 : (Number(sss.tp.radiusM) || 0);
          const d1 = st.lastDistM - gateR, d2 = distM - gateR, denom = d1 - d2;
          if (denom !== 0) {
            const f = Math.max(0, Math.min(1, d1 / denom));
            // Rounded to whole seconds to mirror the PHP engine (its timeline is
            // second-resolution; the real client keeps ms — a <=500 ms cosmetic
            // difference that the fixtures pin to the shared form).
            startAtMs = Math.round((st.lastSampleMs + f * (now - st.lastSampleMs)) / 1000) * 1000;
          }
        }
        st.outsideSinceMs = now; st.pendingStartMs = startAtMs; st.pendingFixCount = 1; st.pendingSinceMs = now;
      } else if (st.pendingStartMs && (dir === 'EXIT' ? inside : !inside)) {
        st.pendingStartMs = 0; st.outsideSinceMs = 0; st.pendingFixCount = 0; st.pendingSinceMs = 0; // back on origin side before two-fix confirmation
      }
    }
    // Two-fix confirmation (both directions, mirrors comp.js + builder).
    if (st.pendingStartMs && (dir === 'EXIT' ? !inside : inside) && airborne) {
      if (now !== st.pendingSinceMs) { st.pendingFixCount++; st.pendingSinceMs = now; }
      if (st.pendingFixCount >= 2 && startEligible(st.pendingStartMs)) {
        st.status = 'started';
        st.startedAtMs = st.pendingStartMs;
        st.tpIndexReached = sss.index; st.essAtMs = null; st.finishedAtMs = null;
        st.lateEssMs = null; st.lateGoalMs = null; st.tpGrazeMin = {};
        st.pendingStartMs = 0; st.outsideSinceMs = 0; st.pendingFixCount = 0; st.pendingSinceMs = 0;
      }
    }

    const prevLandingSample = st.lastSampleMs > 0 && Number.isFinite(st.lastLat) && Number.isFinite(st.lastLon)
      ? { lat: st.lastLat, lon: st.lastLon, receivedAtMs: st.lastSampleMs } : null;
    let stoppedForLanding = Number.isFinite(a.speed) && a.speed <= 0.5;
    if (stoppedForLanding) {
      const movedM = prevLandingSample ? sampleDistM(prevLandingSample, a) : NaN;
      const dtSec = prevLandingSample ? (now - prevLandingSample.receivedAtMs) / 1000 : NaN;
      stoppedForLanding = Number.isFinite(movedM) && Number.isFinite(dtSec) &&
        dtSec > 0 && dtSec <= 120 && movedM <= 30 && movedM / dtSec <= 1.5;
    }

    // False-freeze guard (mirrors builder): a genuine airborne goal entry
    // after ESS counts despite an earlier landed freeze; ground entry does not.
    if (st.status === 'landed' && st.frozen && st.tpIndexReached === essIdxD
        && a.altitude > (st.minAlt ?? a.altitude) + 50) {
      const stepSpdL = (prevLandingSample && now > prevLandingSample.receivedAtMs)
        ? sampleDistM(prevLandingSample, a) / ((now - prevLandingSample.receivedAtMs) / 1000) : 999;
      if (stepSpdL > 1.5) {
        const progL = computeTaskProgress(task, a, st, prevLandingSample);
        if (progL && progL.finished) {
          st.tpIndexReached = progL.tpIndexReached;
          st.status = 'goal';
          st.finishedAtMs = st.essAtMs || now;
          st.madeKm = progL.totalKm;
          st.bestMadeKm = Math.max(st.bestMadeKm, progL.goalMadeKm);
          st.frozenMadeKm = progL.totalKm;
        }
      }
    }
    // No post-freeze goal-area promotion (mirrors comp.js + builder):
    // ESS/goal entries first seen after the landed freeze are retrieval
    // movement (driving/walking to goal), never promotion credit. The
    // ESS-gated false-freeze guard above remains the sole post-freeze path.
    if (st.status === 'started' || st.status === 'goal') {
      // Freeze before the TP progress pass: stationary fixes on the landing
      // field must not tag ESS/goal and inflate the distance high-water.
      const stoppedNow = stoppedForLanding;
      const onGroundNow = Number.isFinite(a.agl) && a.agl <= 10;
      if (!stoppedNow) st.lastMoveAtMs = now;
      const stillForNow = now - (st.lastMoveAtMs || st.startedAtMs || now);
      if (st.status !== 'goal' && stoppedNow && onGroundNow && stillForNow >= 60 * 1000) {
        st.status = 'landed';
        st.landedAtMs = st.lastMoveAtMs || now;
        st.frozen = true; st.frozenMadeKm = st.madeKm;
        st.bestMadeKm = Math.max(st.bestMadeKm, st.madeKm);
      } else if (!st.frozen) {
        const prevSample = st.lastSampleMs > 0 && Number.isFinite(st.lastLat) && Number.isFinite(st.lastLon)
          ? { lat: st.lastLat, lon: st.lastLon, receivedAtMs: st.lastSampleMs } : null;
        const prog = computeTaskProgress(task, a, st, prevSample);
        if (prog) {
          st.tpIndexReached = prog.tpIndexReached;
          st.madeKm = prog.madeKm;
          st.bestMadeKm = Math.max(st.bestMadeKm, prog.finished ? prog.goalMadeKm : prog.madeKm);
          if (prog.essReached && !st.essAtMs) st.essAtMs = now;
          // Scoring clock stops at ESS, not at the later goal crossing.
          if (prog.finished && st.status !== 'goal') { st.status = 'goal'; st.finishedAtMs = st.essAtMs || now; }
          // Goal-area promotion (pre-freeze path): pilot still racing here.
          updateLateGrazeD(a, prevSample, true, now);
          if (st.lateEssMs && st.lateGoalMs && st.tpIndexReached < goalIdxD
              && taskGrazePromotionOk(task, st.tpIndexReached, st.tpGrazeMin)) {
            applyPromotionD(prog.totalKm);
          }
          if (!prog.finished && st.status !== 'goal') {
            const stopped = stoppedForLanding;
            const onGround = Number.isFinite(a.agl) && a.agl <= 10;
            if (!stopped) st.lastMoveAtMs = now;
            const stillFor = now - (st.lastMoveAtMs || st.startedAtMs || now);
            if (stopped && onGround && stillFor >= 60 * 1000) {
              st.status = 'landed';
              st.landedAtMs = st.lastMoveAtMs || now;
              st.frozen = true; st.frozenMadeKm = st.madeKm;
              st.bestMadeKm = Math.max(st.bestMadeKm, st.madeKm);
            }
          }
        }
      }
    }
    if (series) {
      let bi = Math.floor(now / 30000) - snapCtx.startBucket;
      if (bi < 0) bi = 0;
      if (bi > snapCtx.buckets - 1) bi = snapCtx.buckets - 1;
      let madeVal = Number(st.madeKm) || 0;
      if (!(madeVal > 0)) {
        try {
          const progFb = computeTaskProgress(task, a, st, prevLandingSample);
          if (progFb && Number.isFinite(progFb.madeKm)) madeVal = progFb.madeKm;
        } catch (_) {}
      }
      const stCode = st.status === 'goal' ? 2 : st.status === 'landed' ? 3 : st.status === 'started' ? 1 : 0;
      for (let m = series.lastFilled + 1; m < bi; m++) {
        series.made[m] = series.prevMade; series.tp[m] = series.prevTp; series.st[m] = series.prevSt;
      }
      series.made[bi] = madeVal; series.tp[bi] = st.tpIndexReached; series.st[bi] = stCode;
      series.prevMade = madeVal; series.prevTp = st.tpIndexReached; series.prevSt = stCode;
      series.lastFilled = bi;
    }
    if (!st.frozen) { st.lastSampleMs = now; st.lastDistM = distM; st.lastLat = a.lat; st.lastLon = a.lon; }
    st.lastInside = inside;
  }
  return st;
}

// --- run both engines --------------------------------------------------------
function jsResults(taskKey) {
  const task = renormalizeTaskDistances(JSON.parse(JSON.stringify(fx.tasks[taskKey]))); // like loadSavedTasks
  const out = {};
  const rosterSet = task.flymaster?.rosterOnly
    ? new Set((fx.roster?.[taskKey]?.addresses || []).map(a => String(a).toLowerCase()))
    : null;
  // Snapshot anchor/buckets mirror the builder (ogn-proxy.php): fixed ->
  // gate, regatta -> gate - windowBefore, elapsed -> SSS epoch; end =
  // endEpochMs (or anchor + 6h), buckets of 30 s capped at 3000.
  const gatesSec = (task.timeGatesMs || []).map(v => v > 100000000000 ? Math.round(v / 1000) : v);
  const mode = String(task.startMode || 'regatta').toLowerCase();
  const sssSec = Math.floor(taskSssEpochMs(task) / 1000) || 0;
  let anchorSec;
  if (mode === 'fixed') anchorSec = gatesSec[0] ?? sssSec;
  else if (mode === 'elapsed') anchorSec = sssSec;
  else anchorSec = (gatesSec[0] ?? sssSec) - (task.windowBeforeMin != null ? Math.max(0, Number(task.windowBeforeMin)) : 90) * 60;
  const startBucket = anchorSec > 0 ? Math.floor(anchorSec / 30) : 0;
  let endSec = Math.floor((Number(task.endEpochMs) || 0) / 1000);
  if (!(endSec > anchorSec)) endSec = anchorSec + 6 * 3600;
  let buckets = startBucket > 0 ? Math.floor(endSec / 30) - startBucket + 1 : 0;
  if (!(buckets > 0) || buckets > 3000) buckets = 0;
  const snapCtx = buckets > 0 ? { startBucket, buckets } : null;
  for (const [addr, samples] of Object.entries(fx.tracks[taskKey])) {
    const st = scoreClientTrack(task, samples, addr, rosterSet, snapCtx);
    if (st.status === 'started' || st.status === 'goal' || st.status === 'landed') out[addr] = st;
  }
  return { task, out, snapCtx };
}

function phpResults(taskKey) {
  const env = { ...process.env };
  delete env.HTTP_ACCEPT_ENCODING; // keep the proxy's ob_gzhandler pass-through
  env.OGN_COMP_ADMIN_TOKEN = 'parity-admin-token';
  const res = spawnSync('php', ['-d', 'display_errors=0', path.join(DIR, 'scoring-parity.php'),
    path.join(DIR, 'fixtures', 'scoring-fixtures.json'), taskKey], { env, encoding: 'buffer' });
  if (res.error || res.status !== 0) {
    throw new Error(`php harness failed: ${res.error || res.stderr?.toString()}`);
  }
  let body = res.stdout;
  if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) body = zlib.gunzipSync(body);
  const text = body.toString('utf8');
  const [jsonPart, snapPart] = text.split('\n__SNAPSHOT_JSON__\n');
  const data = JSON.parse(jsonPart);
  if (!data?.ok || !data?.results?.rows) throw new Error('unexpected php harness response: ' + text.slice(0, 200));
  let snapshot = null;
  try { snapshot = snapPart ? JSON.parse(snapPart.trim()) : null; } catch (_) { snapshot = null; }
  const rows = {};
  for (const r of data.results.rows) rows[String(r.address)] = r;
  return { payload: data.results, rows, snapshot };
}

function fmtMs(v) { return v ? new Date(v).toISOString().slice(11, 19) : String(v); }

// --- per-task parity + client-side invariants --------------------------------
const INVARIANTS = {
  regatta: {
    clean:        { status: 'goal', tp: 4 },
    densegoal:    { status: 'goal', tp: 4 },
    landed:       { status: 'landed', tp: 2 },
    noisyexit:    { status: 'landed', tp: 2 },
    skimdense:    { status: 'started', tp: 1 },
    highland:     { status: 'landed', tp: 2 },
    skimsparse:   { status: 'landed', tp: 3 },
    earlyexit:    { status: 'started', tp: 2 },
    ground:       null,
  },
  fixed: {
    fixedinside:  { status: 'started', tp: 2 },
    fixedoutside: { status: 'started', tp: 2 },
    fixedslow:    null,
    lateout:      { status: 'goal', tp: 4 },
    landout:      { status: 'landed', tp: 3 },
    falsegoal:    { status: 'goal', tp: 4 },
    grazegoal:    { status: 'goal', tp: 4 },
    grazemiss:    { status: 'landed', tp: 1 },
    retrievedrive:{ status: 'landed', tp: 1 },
  },
  elapsed: {
    clean:        { status: 'goal', tp: 4 },
  },
  sharedess: {
    clean:        { status: 'goal', tp: 4 },
  },
  enterregatta: {
    enter:        { status: 'started', tp: 2 },
  },
  brieftransit: {
    brief2:       { status: 'started', tp: 2 },
    brief1:       null,
  },
  volandoo: {
    enterlate:    { status: 'started', tp: 2 },
  },
  thailand: {
    clean:        { status: 'goal', tp: 8 },
  },
  gokind: {
    clean:        { status: 'goal', tp: 4 },
  },
  repeatxit: {
    clean:        { status: 'goal', tp: 6 },
    stallinside:  { status: 'started', tp: 2 },
    grazeonly:    { status: 'started', tp: 1 },
  },
  fieldgoal: {
    noreturn: { status: 'landed', tp: 1 },
    legit:    { status: 'goal', tp: 4, minFinishedMs: 1796650200000 + 3600000 },
  },
  rosteronly: {
    'fly7197_111x': { status: 'goal', tp: 4 },
    'fly7198_222x': null,
    'fly7197_999x': null,
    'aabbcc':       null,
    'fly7197_444x': null,
    'fly7197_555x': { status: 'goal', tp: 4 },
    'fly7197_666x': null,
    'fly7197_777x': { status: 'goal', tp: 4 },
  },
};

for (const taskKey of Object.keys(fx.tasks)) {
  const js = jsResults(taskKey);
  const php = phpResults(taskKey);
  const expected = INVARIANTS[taskKey] || {};

  check(`${taskKey}: scoringKm (client renormalised) vs server totalKm`,
    Object.values(php.rows).every(r => Math.abs(Number(r.totalKm) - js.task.scoringKm) <= 0.05),
    `scoringKm=${js.task.scoringKm?.toFixed(3)} server=${php.rows[Object.keys(php.rows)[0]]?.totalKm}`);

  const jsSummary = compResultsSummary(Object.values(js.out).map(st => ({ status: st.status })));
  check(`${taskKey}: results summary parity (JS vs PHP)`,
    JSON.stringify(php.payload.summary) === JSON.stringify(jsSummary),
    `server=${JSON.stringify(php.payload.summary)} client=${JSON.stringify(jsSummary)}`);

  // --- server snapshot series vs client scan series -------------------------
  const snap = php.snapshot;
  check(`${taskKey}: snapshot present`, !!snap?.present, snap?.error || 'missing marker');
  if (snap?.present) {
    check(`${taskKey}: snapshot anchor bucket`, snap.startBucket === js.snapCtx?.startBucket,
      `server=${snap.startBucket} client=${js.snapCtx?.startBucket}`);
    check(`${taskKey}: snapshot buckets`, snap.buckets === js.snapCtx?.buckets,
      `server=${snap.buckets} client=${js.snapCtx?.buckets}`);
    const snapKeys = Object.keys(snap.pilots || {}).sort();
    const rowKeys = Object.keys(php.rows).sort();
    check(`${taskKey}: snapshot pilot keys == results rows`, JSON.stringify(snapKeys) === JSON.stringify(rowKeys),
      `snap=[${snapKeys}] rows=[${rowKeys}]`);
    for (const addr of snapKeys) {
      const sp = snap.pilots[addr];
      const cj = js.out[addr];
      if (!cj?.series) {
        check(`${taskKey}/${addr}: snapshot client series exists`, false, 'client driver produced none');
        continue;
      }
      const fb = Math.min(Number(sp.h.lf) || 0, cj.series.lastFilled);
      if (fb < 0) continue;
      check(`${taskKey}/${addr}: snapshot final tp/status`,
        sp.tp[fb] === cj.series.tp[fb] && sp.st[fb] === cj.series.st[fb],
        `server tp${sp.tp[fb]}/st${sp.st[fb]} client tp${cj.series.tp[fb]}/st${cj.series.st[fb]} @bucket ${fb}`);
      const goal = cj.status === 'goal';
      check(`${taskKey}/${addr}: snapshot final made`,
        Math.abs(Number(sp.made[fb]) - cj.series.made[fb]) <= (goal ? 0.05 : 1.0),
        `server=${sp.made[fb]} client=${cj.series.made[fb]?.toFixed(2)}`);
      const sb = Math.min(fb, Math.max(0, Math.floor((cj.startedAtMs || 0) / 30000) - snap.startBucket));
      check(`${taskKey}/${addr}: snapshot start-bucket tp ±1`,
        Math.abs(Number(sp.tp[sb]) - cj.series.tp[sb]) <= 1,
        `server tp${sp.tp[sb]} client tp${cj.series.tp[sb]} @bucket ${sb}`);
    }
  }

  const addrs = new Set([...Object.keys(js.out), ...Object.keys(php.rows)]);
  for (const addr of new Set([...Object.keys(fx.tracks[taskKey]), ...addrs])) {
    const inv = expected[addr] ?? undefined; // undefined = no invariant, compare parity only
    const j = js.out[addr], p = php.rows[addr];
    const jStatus = j ? j.status : null;
    const pStatus = p ? String(p.status) : null;

    // client invariant first (driver == intended client semantics)
    if (inv === null) {
      check(`${taskKey}/${addr}: excluded on both sides`, jStatus === null && pStatus === null,
        `js=${jStatus} php=${pStatus}`);
      continue;
    }
    if (inv) {
      check(`${taskKey}/${addr}: client invariant ${inv.status}/tp${inv.tp}`,
        jStatus === inv.status && j?.tpIndexReached === inv.tp,
        `js=${jStatus ?? 'absent'}/tp${j?.tpIndexReached ?? '-'}`);
      if (inv.minFinishedMs != null) {
        check(`${taskKey}/${addr}: client finishedAtMs >= ${inv.minFinishedMs}`,
          Number(j?.finishedAtMs) >= inv.minFinishedMs,
          `finished=${fmtMs(Number(j?.finishedAtMs))}`);
      }
    }
    // parity
    check(`${taskKey}/${addr}: presence parity`, (jStatus === null) === (pStatus === null),
      `js=${jStatus ?? 'absent'} php=${pStatus ?? 'absent'}`);
    if (jStatus === null || pStatus === null) continue;
    check(`${taskKey}/${addr}: status`, jStatus === pStatus, `js=${jStatus} php=${pStatus}`);
    check(`${taskKey}/${addr}: tpIndexReached`, j.tpIndexReached === p.tpIndexReached,
      `js=${j.tpIndexReached} php=${p.tpIndexReached}`);
    check(`${taskKey}/${addr}: client bestMadeKm >= madeKm`, j.bestMadeKm >= j.madeKm - 0.05,
      `best=${j.bestMadeKm?.toFixed(2)} made=${j.madeKm?.toFixed(2)}`);
    check(`${taskKey}/${addr}: server bestMadeKm >= madeKm`, Number(p.bestMadeKm) >= Number(p.madeKm) - 0.05,
      `best=${p.bestMadeKm} made=${p.madeKm}`);
    // PHP tracks are second-resolution and its TP tagging can happen one fix
    // apart on sparse turns; allow ~1 km on the high-water mark (status/TP/times
    // are still compared exactly above, and goal best == total is exact).
    check(`${taskKey}/${addr}: bestMadeKm parity`, Math.abs(Number(p.bestMadeKm) - j.bestMadeKm) <= 1.0,
      `js=${j.bestMadeKm?.toFixed(2)} php=${p.bestMadeKm}`);
    for (const [side, v] of [['client', j.avgKmh], ['server', p.avgKmh]]) {
      check(`${taskKey}/${addr}: ${side} avgKmh plausible`,
        v == null || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 400), String(v));
    }
    for (const f of ['startedAtMs', 'essAtMs', 'finishedAtMs', 'landedAtMs']) {
      const jv = j[f] ? Number(compEpochMs(j[f])) : null;
      const pv = p[f] ? Number(compEpochMs(p[f])) : null;
      check(`${taskKey}/${addr}: ${f}`, jv === pv, `js=${jv ? fmtMs(jv) : 'null'} php=${pv ? fmtMs(pv) : 'null'}`);
    }
    if (jStatus === 'goal') {
      check(`${taskKey}/${addr}: madeKm == total`, Math.abs(Number(p.madeKm) - Number(p.totalKm)) <= 0.05,
        `made=${p.madeKm} total=${p.totalKm}`);
      check(`${taskKey}/${addr}: client madeKm == total`, Math.abs(j.madeKm - js.task.scoringKm) <= 0.05,
        `jsMade=${j.madeKm?.toFixed(3)} scoringKm=${js.task.scoringKm?.toFixed(3)}`);
      const sliceKm = Number(js.task.essGoalSliceKm) || 0;
      check(`${taskKey}/${addr}: goal bestMadeKm == total + ESS-goal slice`,
        Math.abs(j.bestMadeKm - (js.task.scoringKm + sliceKm)) <= 0.05 && Math.abs(Number(p.bestMadeKm) - (Number(p.totalKm) + sliceKm)) <= 0.05,
        `jsBest=${j.bestMadeKm?.toFixed(3)} phpBest=${p.bestMadeKm} slice=${sliceKm}`);
    }
  }
}

// (scratch DBs are per-process temp dirs created and removed by scoring-parity.php)

console.log(failures ? `\nscoring-parity: ${failures} failure(s)` : '\nscoring-parity: OK — JS and PHP engines agree');
process.exit(failures ? 1 : 0);
