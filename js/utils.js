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
export function reanchorAxis(value, savedSize, curSize) {
  const v = Number(value), s = Number(savedSize), c = Number(curSize);
  if (!Number.isFinite(v)) return null;
  if (!(s > 0) || !(c > 0) || s === c) return v;
  const out = v > s / 2 ? c - (s - v) : v;
  return Math.max(0, Math.min(c, out));
}
// Convenience for {left, top, w, h} position records (w/h = container size at
// save time). Returns {left, top} resolved for the current container.
export function reanchorPanelPos(pos, w, h) {
  if (!pos) return null;
  const left = reanchorAxis(pos.left, pos.w, w);
  const top = reanchorAxis(pos.top, pos.h, h);
  return {
    left: left == null ? pos.left : left,
    top: top == null ? pos.top : top
  };
}
