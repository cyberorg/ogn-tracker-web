// APRS weather parsing: sanitizing raw weather fields, decoding the APRS weather
// payloads and merging incremental weather updates. Extracted from app.js Dec
// 21 2026.

let ctx = null;

function sanitizeWeather(wx) {
  if (!wx || typeof wx !== 'object') return null;
  const dir = (wx.dir != null && Number.isFinite(Number(wx.dir))) ? Number(wx.dir) : null;
  const spdKmh = (wx.spdKmh != null && Number.isFinite(Number(wx.spdKmh))) ? Number(wx.spdKmh) : null;
  const gustKmh = (wx.gustKmh != null && Number.isFinite(Number(wx.gustKmh))) ? Number(wx.gustKmh) : null;
  const rawTemp = (wx.tempC != null && Number.isFinite(Number(wx.tempC))) ? Number(wx.tempC) : null;
  const tempC = (rawTemp != null && rawTemp >= ctx.MIN_VALID_TEMP_C() && rawTemp <= ctx.MAX_VALID_TEMP_C()) ? rawTemp : null;
  const rawPress = (wx.pressureHpa != null && Number.isFinite(Number(wx.pressureHpa))) ? Number(wx.pressureHpa) : null;
  const pressureHpa = (rawPress != null && rawPress >= 850 && rawPress <= 1085) ? Number(rawPress.toFixed(1)) : null;
  const rawHum = (wx.humidityPct != null && Number.isFinite(Number(wx.humidityPct))) ? Number(wx.humidityPct) : null;
  const humidityPct = (rawHum != null && rawHum >= 0 && rawHum <= 100) ? rawHum : null;

  const hasNonTempWx = (dir != null || spdKmh != null || gustKmh != null || pressureHpa != null || humidityPct != null);
  if (!hasNonTempWx) {
    return null;
  }
  return { dir, spdKmh, gustKmh, tempC, pressureHpa, humidityPct };
}
function parseAprsWeather(line) {
  const colonIdx = line.indexOf(':');
  const payload = colonIdx !== -1 ? line.slice(colonIdx + 1) : line;

  // APRS order is wind/gust/temp/r/p/humidity/pressure. Skipping the rain
  // fields hid humidity on packets such as "...t023r000p016h50".
  const wxMatch = payload.match(/_(\d{3})\/(\d{3})(?:g(\d{3}))?(?:t(-?\d{3}))?(?:r(\d{3}))?(?:p(\d{3}))?(?:h(\d{2,3}))?(?:b(\d{4,5}))?/);

  let dir = null, spdKmh = null, gustKmh = null, tempC = null, humidityPct = null, pressureHpa = null;
  const seen = new Set();
  let humiditySeen = false;

  if (wxMatch) {
    dir = parseInt(wxMatch[1], 10);
    spdKmh = Math.round(parseInt(wxMatch[2], 10) * 1.60934);
    seen.add('dir');
    seen.add('spdKmh');
    if (wxMatch[3] != null) {
      gustKmh = Math.round(parseInt(wxMatch[3], 10) * 1.60934);
      seen.add('gustKmh');
    }
    if (wxMatch[4] != null) {
      tempC = Math.round((parseInt(wxMatch[4], 10) - 32) * 5 / 9);
      seen.add('tempC');
    }
    if (wxMatch[7] != null) {
      humiditySeen = true;
      seen.add('humidityPct');
      const rawH = parseInt(wxMatch[7], 10);
      // APRS formally encodes h00 as 100%, but these FNT sensors use it for
      // "no humidity reading"; treat it as unavailable so old values clear.
      humidityPct = rawH === 0 ? null : Math.min(100, Math.max(0, rawH));
    }
    if (wxMatch[8] != null) {
      pressureHpa = Number((parseInt(wxMatch[8], 10) / 10).toFixed(1));
      seen.add('pressureHpa');
    }
  }

  if (tempC == null) {
    const cMatch = payload.match(/(?:^|[\s,(])([+-]?\d{1,2}(?:\.\d+)?)\s*°?C(?=$|[\s,;)/])/);
    if (cMatch) {
      tempC = Math.round(parseFloat(cMatch[1]));
      seen.add('tempC');
    }
  }

  if (!humiditySeen) {
    const pctMatch = payload.match(/(?:^|[\s,(])(?:rh\s*[:=]?\s*|hum(?:idity)?\s*[:=]?\s*)?(\d{1,3})\s*%(?=$|[\s,;)/])/i);
    if (pctMatch) {
      const rawPct = parseInt(pctMatch[1], 10);
      if (rawPct >= 0 && rawPct <= 100) {
        humidityPct = rawPct;
        seen.add('humidityPct');
      }
    }
  }

  if (pressureHpa == null) {
    const hpaMatch = payload.match(/(?:^|[\s,(])(\d{3,4}(?:\.\d+)?)\s*(?:hpa|mbar)(?=$|[\s,;)/])/i);
    const bLooseMatch = !wxMatch ? payload.match(/(?:^|[\s,(])b(\d{4,5})(?=$|[\s,;)/])/) : null;
    if (hpaMatch) {
      pressureHpa = Number(parseFloat(hpaMatch[1]).toFixed(1));
      seen.add('pressureHpa');
    } else if (bLooseMatch) {
      pressureHpa = Number((parseInt(bLooseMatch[1], 10) / 10).toFixed(1));
      seen.add('pressureHpa');
    }
  }

  const clean = sanitizeWeather({ dir, spdKmh, gustKmh, tempC, pressureHpa, humidityPct });
  if (clean) return ctx.weatherWithSeen(clean, seen);
  // h00 alone has no positive value, but it still needs to reach the cache to
  // clear an older humidity reading.
  const hasNonTempSeen = [...seen].some(field => field !== 'tempC');
  return hasNonTempSeen ? ctx.weatherWithSeen(null, seen) : null;
}
function mergeWeather(existing, incoming) {
  const a = sanitizeWeather(existing);
  const b = sanitizeWeather(incoming);
  const existingSeen = ctx.weatherSeenFields(existing);
  const incomingSeen = ctx.weatherSeenFields(incoming);
  const seen = new Set([...existingSeen, ...incomingSeen]);
  const merged = {};
  for (const field of ctx.WX_FIELDS()) {
    if (!seen.has(field)) continue;
    if (incomingSeen.has(field)) {
      // Explicitly seen nulls (h00) clear older values; omitted fields age out
      // through the per-field timestamps instead of being merged forever.
      merged[field] = b && b[field] != null ? b[field] : null;
    } else if (a && a[field] != null) {
      merged[field] = a[field];
    } else if (b && b[field] != null) {
      merged[field] = b[field];
    }
  }
  const clean = sanitizeWeather(merged);
  if (!clean) return seen.size ? ctx.weatherWithSeen(null, seen) : null;
  return ctx.weatherWithSeen(clean, seen);
}

export function initWeather(c) {
  ctx = c;
}

export { sanitizeWeather, parseAprsWeather, mergeWeather };
