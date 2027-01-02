// Pure text/format helpers shared by app.js and the checks harness.
// Node-importable: no DOM, no app state.

// 24-bit device hex from an address. OGN addresses may carry a callsign or
// relay prefix in front of the hex (pgp66e4f5, FNT66E4F5), so accept a 2-5
// letter prefix - but never truncate a longer pure-hex id (aabbccdd is its own
// device, not bbccdd).
export function aircraftHexId(value) {
  const s = String(value || '').trim().toLowerCase();
  if (/^[0-9a-f]{6}$/.test(s)) return s;
  if (/^[0-9a-f]+$/.test(s)) return '';
  const match = s.match(/^[a-z]{2,5}([0-9a-f]{6})$/);
  return match ? match[1] : '';
}

export function canonicalAddress(address) {
  return aircraftHexId(address) || String(address || '').trim().toLowerCase();
}

export function deviceGroupKey(a) {
  const hex = aircraftHexId(a?.ddbId) || aircraftHexId(a?.hexId) || aircraftHexId(a?.address) || aircraftHexId(a?.id);
  return hex ? 'hex:' + hex : 'id:' + canonicalAddress(a?.address || a?.id);
}

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// One collator for the hot name/type sorts: localeCompare with an options
// object builds locale machinery on every comparison.
export const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

// Cached formatter for the APRS receipt clock: toLocaleTimeString with options
// constructs an Intl.DateTimeFormat per call and this runs per changed packet.
export const HMS_FORMAT = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const cleanName = s => {
  // Flymaster names sometimes carry literal tabs ("Ivan\tAnissimov"); fold
  // them into spaces before rejecting control characters.
  const raw = String(s ?? '').replace(/[\t\n\r]+/g, ' ');
  if (!raw || /[\u0000-\u001F\u007F-\u009F\uFFFD]/.test(raw) || /[\u2400-\u243F]/.test(raw)) return '';
  return raw.replace(/\s+/g, ' ').trim();
};

export const extractStreamName = raw => {
  const m = String(raw ?? '').match(/Name="([^"]*)"/);
  return m ? cleanName(m[1]) : '';
};

export const cleanAlertStatus = s => {
  const raw = String(s ?? '').trim();
  const colon = raw.indexOf(':');
  return (colon === -1 ? raw : raw.slice(0, colon)).trim();
};

// Panel placement across viewport changes (fullscreen, rotation, resize):
// a saved offset keeps its distance from the CLOSEST edge it had when the user
// placed it, so a panel parked bottom-right stays bottom-right when the map
// grows instead of drifting to the middle. `savedSize` is the container size
// recorded at save time; legacy entries without one keep their absolute value.
// With `panelSize` given the result is clamped inside the container (minus
// the panel itself) even for legacy absolute entries — a position saved on a
// wide desktop window must never strand the panel off-screen on a phone
// (Dec 25 2026: HUD saved at left=1788, phone viewport 930px).
export function reanchorAxis(value, savedSize, curSize, panelSize) {
  const v = Number(value), s = Number(savedSize), c = Number(curSize), p = Number(panelSize);
  if (!Number.isFinite(v)) return null;
  let out = v;
  if (s > 0 && c > 0 && s !== c) out = v > s / 2 ? c - (s - v) : v;
  if (!(c > 0)) return out;
  const maxV = p > 0 ? Math.max(0, c - p) : c;
  return Math.max(0, Math.min(maxV, out));
}
// Convenience for {left, top, w, h} position records (w/h = container size at
// save time). Returns {left, top} resolved for the current container.
export function reanchorPanelPos(pos, w, h, panelW, panelH) {
  if (!pos) return null;
  const left = reanchorAxis(pos.left, pos.w, w, panelW);
  const top = reanchorAxis(pos.top, pos.h, h, panelH);
  return {
    left: left == null ? pos.left : left,
    top: top == null ? pos.top : top
  };
}

// Vario tone profiles (pure): shared by the live HUD beeper (hud.js) and
// the offline export synthesis (export.js) so both sound identical.
export function varioBeepProfile(climb) {
  if (!Number.isFinite(climb) || climb < 0.2) return null;
  // Pitch scales ~650 Hz at +0.2 m/s up to ~1750 Hz at +8 m/s. Cadence is
  // exponential (~22% shorter per m/s, floored at 85 ms) so a 2-4 m/s thermal
  // already chirps quickly instead of staying slow until high climb, and beeps
  // stay short at high rates (<=120 ms) so they read as distinct fast ticks
  // instead of fusing into a warble. Sink is silent.
  const rate = Math.min(climb, 8.0);
  const cycle = Math.max(0.085, 0.62 * Math.pow(0.78, rate));
  return {
    interval: cycle,
    freq: 650 + rate * 140,
    duration: Math.min(0.12, cycle * 0.5),
    volume: 0.4
  };
}

// XC Tracer style sink: one low ~200 Hz tick, slow near the deadband (2 s
// cycle) and quicker in strong sink (0.8 s), 10% duty - a sparse low pulse,
// never a drone. Silent above the sink threshold.
export const SINK_TONE_START = -0.5; // m/s
export function varioSinkProfile(climb) {
  if (!Number.isFinite(climb) || climb > SINK_TONE_START) return null;
  const depth = Math.min(4.0, SINK_TONE_START - climb); // 0 at -0.5, 4 at -4.5
  const cycle = 2.0 - depth * 0.3; // 2.0 s -> 0.8 s
  return { interval: cycle, freq: 200, duration: Math.max(0.04, cycle * 0.1), volume: 0.3 };
}

