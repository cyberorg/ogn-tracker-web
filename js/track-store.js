// Shared track cache for competition replay. Both comp.js (scoring/snapshot
// rebuilds) and replay.js (field-motion interpolation) import this module by
// the same bare URL, so one instance serves both: the same fixes are fetched
// once, regardless of which path asked for them first.
//
// Coverage is tracked per pilot as inclusive [fromSec,toSec] intervals. A
// request only downloads the gaps, and identical jobs are coalesced while in
// flight. Points are [lat, lon, alt|null, tsSec], same shape as
// decodeTrackTransport() from track-transport.js.
import { G } from './globals.js';
import { decodeTrackTransport } from './track-transport.js';

const BATCH_IDS = 40;
// The proxy caps a tracks_bin source at 20000 rows per id per request, keeping
// the OLDEST rows: a dense 1 Hz feeder track over a multi-hour task would
// silently lose its recent fixes (and thus ESS/goal). Fetch in bounded
// windows instead; the coverage merge below stitches them back together.
const MAX_CHUNK_SEC = 7200;
const store = new Map();   // id -> { pts: [], cov: [[from,to],...] }
const inFlight = new Map(); // job key -> Promise<Map<id, points>>
let generation = 0;

const norm = id => String(id || '').trim().toLowerCase();

function gapsFor(cov, from, to) {
  const out = [];
  let cur = from;
  for (const [a, b] of cov) {
    if (b < cur) continue;
    if (a > to) break;
    if (a > cur) out.push([cur, Math.min(a - 1, to)]);
    cur = Math.max(cur, b + 1);
    if (cur > to) break;
  }
  if (cur <= to) out.push([cur, to]);
  return out;
}

function pointsIn(entry, from, to) {
  return entry ? entry.pts.filter(p => p[3] >= from && p[3] <= to) : [];
}

function mergePoints(entry, pts, from, to) {
  // Points arrive time-ordered per pilot: merge into the (also sorted) cached
  // array in one linear pass instead of rebuilding a Map and re-sorting the
  // whole track for every chunk.
  if (pts.length) {
    if (!entry.pts.length) {
      // Fast path: first fill; dedup same-ts (later/fetched wins) in one pass.
      const out = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (out.length && out[out.length - 1][3] === p[3]) out[out.length - 1] = p;
        else out.push(p);
      }
      entry.pts = out;
    } else {
      const lastTs = entry.pts[entry.pts.length - 1][3];
      const firstNewTs = pts[0][3];
      // Fast path: sequential append (new chunk is after tail) — avoids full copy/merge.
      if (firstNewTs >= lastTs) {
        let i = 0;
        if (firstNewTs === lastTs) { entry.pts[entry.pts.length - 1] = pts[0]; i = 1; } // fetched wins
        for (; i < pts.length; i++) {
          const p = pts[i];
          const prev = entry.pts[entry.pts.length - 1];
          if (prev && prev[3] === p[3]) entry.pts[entry.pts.length - 1] = p;
          else entry.pts.push(p);
        }
      } else {
        const out = [];
        const push = p => {
          if (out.length && out[out.length - 1][3] === p[3]) out[out.length - 1] = p; // fetched wins
          else out.push(p);
        };
        let i = 0, j = 0;
        while (i < entry.pts.length || j < pts.length) {
          const a = entry.pts[i], b = pts[j];
          if (!b || (a && a[3] < b[3])) { out.push(a); i++; }
          else if (!a || b[3] < a[3]) { push(b); j++; }
          else { push(b); i++; j++; } // same ts: fetched data wins
        }
        entry.pts = out;
      }
    }
  }
  // Add the covered interval, merging overlaps/adjacent ranges. An EMPTY
  // response still covers the window: skipping it made the same gap look
  // uncovered forever, so every rebuild/scrub re-downloaded it.
  const outCov = [];
  for (const [a, b] of [...entry.cov, [from, to]].sort((x, y) => x[0] - y[0])) {
    const last = outCov[outCov.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else outCov.push([a, b]);
  }
  entry.cov = outCov;
}

export function trackStoreReset() {
  store.clear();
  inFlight.clear();
  generation++;
}

/**
 * Return fixes for `ids` in [fromSec,toSec], fetching only uncovered gaps.
 * A superseded caller must check its own seq after awaiting: shared fetches are
 * intentionally not aborted by one caller because another may still need them.
 */
export async function trackStoreGet(ids, fromSec, toSec, opts = {}) {
  const wanted = [...new Set((ids || []).map(norm).filter(Boolean))];
  const result = new Map();
  if (!wanted.length || !(toSec >= fromSec)) return result;
  const timeoutMs = opts.timeoutMs ?? G.PROXY_TIMEOUT_MS?.fullTrack;
  const gen = generation;

  // Group pilots by the gaps they need so one batched URL can cover them all.
  const groups = new Map();
  for (const id of wanted) {
    let entry = store.get(id);
    if (!entry) { entry = { pts: [], cov: [] }; store.set(id, entry); }
    const gaps = gapsFor(entry.cov, fromSec, toSec);
    if (!gaps.length) { result.set(id, pointsIn(entry, fromSec, toSec)); continue; }
    const key = JSON.stringify(gaps);
    if (!groups.has(key)) groups.set(key, { gaps, ids: [] });
    groups.get(key).ids.push(id);
  }
  if (!groups.size) return result;

  const jobs = [];
  for (const { gaps, ids: groupIds } of groups.values()) {
    for (const [lo, hi] of gaps) {
      for (let a = lo; a <= hi; a += MAX_CHUNK_SEC) {
        const b = Math.min(hi, a + MAX_CHUNK_SEC - 1);
        for (let i = 0; i < groupIds.length; i += BATCH_IDS) {
          const batch = groupIds.slice(i, i + BATCH_IDS);
          const idsKey = batch.slice().sort().join(',');
          jobs.push({ key: `${gen}|${a}|${b}|${idsKey}`, batch, lo: a, hi: b, idsKey });
        }
      }
    }
  }

  await Promise.allSettled(jobs.map(async job => {
    let promise = inFlight.get(job.key);
    if (!promise) {
      promise = (async () => {
        const params = new URLSearchParams({ tracks_bin: '1', ids: job.idsKey, since: String(job.lo), until: String(job.hi) });
        const res = await G.proxyFetch(`ogn-proxy.php?${params}`, { timeoutMs });
        if (!res.ok) throw new Error(`tracks_bin HTTP ${res.status}`);
        return decodeTrackTransport(await res.arrayBuffer());
      })();
      inFlight.set(job.key, promise);
      // then(cleanup, cleanup), not finally(): the promise finally() derives
      // rejects with the original error and is never handled here, which fired
      // an unhandledrejection for every failed track fetch.
      const cleanup = () => { if (inFlight.get(job.key) === promise) inFlight.delete(job.key); };
      promise.then(cleanup, cleanup);
    }
    let decoded;
    try { decoded = await promise; }
    catch (e) { if (e?.name === 'AbortError') return; throw e; }
    if (gen !== generation) return;
    for (const id of job.batch) {
      mergePoints(store.get(id), decoded.get(id) || [], job.lo, job.hi);
    }
  }));

  for (const id of wanted) result.set(id, pointsIn(store.get(id), fromSec, toSec));
  return result;
}
