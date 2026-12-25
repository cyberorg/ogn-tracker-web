// Pure text/format helpers shared by app.js and the checks harness.
// Node-importable: no DOM, no app state.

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
