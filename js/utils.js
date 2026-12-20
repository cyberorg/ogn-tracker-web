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
