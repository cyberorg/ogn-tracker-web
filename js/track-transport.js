// Compact transport for multi-pilot track arrays (companion to ?tracks_bin=1).
//
// Wire format (little-endian):
//   uint32 headerLen, JSON header {v:1, pilots:[{id,n,keyframes:[[i,latE5,lonE5,altM,tsSec],...]}]}
//   then four little-endian Int16 planes of length sum(n): lat, lon, alt, ts.
// 32767 means "read the next absolute keyframe" (all four planes agree);
// -32768 on lat/lon means no fix; -32768 on alt means no altitude. Other values
// are deltas from the previous absolute value. Int16 (not int8) matters here:
// OGN fixes are sparse, so a lat/lon step often exceeds 127 units at 1e5 scale.
// No resampling: each sample keeps its own timestamp.
const KEYFRAME = 32767;
const NO_FIX = -32768;

export function decodeTrackTransport(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 4) throw new Error('track transport: short header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, true);
  if (headerLen < 2 || 4 + headerLen > bytes.byteLength) throw new Error('track transport: bad header');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen)));
  if (header.v !== 1 || !Array.isArray(header.pilots)) throw new Error('track transport: unsupported version');
  const total = header.pilots.reduce((n, p) => n + (p.n | 0), 0);
  const start = 4 + headerLen;
  if (start + total * 8 > bytes.byteLength) throw new Error('track transport: short planes');
  const at = g => start + g * 2;

  const out = new Map();
  let base = 0;
  for (const pilot of header.pilots) {
    const n = pilot.n | 0;
    const keyframes = Array.isArray(pilot.keyframes) ? pilot.keyframes : [];
    const points = [];
    let kfAt = 0;
    let lat = 0, lon = 0, alt = null, ts = 0;
    for (let i = 0; i < n; i++) {
      const g = base + i;
      const dLat = view.getInt16(at(g), true);
      const dLon = view.getInt16(at(g + total), true);
      const dAlt = view.getInt16(at(g + 2 * total), true);
      const dTs = view.getInt16(at(g + 3 * total), true);
      if (dLat === KEYFRAME || dLon === KEYFRAME || dAlt === KEYFRAME || dTs === KEYFRAME) {
        const kf = keyframes[kfAt++];
        if (!kf || kf[0] !== i) throw new Error('track transport: keyframe index mismatch');
        lat = kf[1]; lon = kf[2]; alt = kf[3] == null ? null : kf[3]; ts = kf[4];
      } else {
        if (dLat === NO_FIX || dLon === NO_FIX) continue;
        lat += dLat; lon += dLon; ts += dTs;
        alt = dAlt === NO_FIX ? null : (alt == null ? dAlt : alt + dAlt);
      }
      points.push([lat / 1e5, lon / 1e5, alt, ts]);
    }
    out.set(String(pilot.id), points);
    base += n;
  }
  return out;
}

// One-moment replay field (?replay_bin=1), one fix per aircraft:
//   uint32 headerLen, JSON {v:1, ts, aircraft:[{id,label,type}]}
//   then four little-endian Int32 planes of length n: latE6, lonE6, altM, tsSec.
// altM INT32_MIN means "no altitude". Absolute planes (no deltas): with one
// sample per aircraft there is nothing to delta against.
const NO_ALT = -2147483648;

export function decodeReplayTransport(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 4) throw new Error('replay transport: short header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, true);
  if (headerLen < 2 || 4 + headerLen > bytes.byteLength) throw new Error('replay transport: bad header');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen)));
  if (header.v !== 1 || !Array.isArray(header.aircraft)) throw new Error('replay transport: unsupported version');
  const n = header.aircraft.length;
  const start = 4 + headerLen;
  if (start + n * 16 > bytes.byteLength) throw new Error('replay transport: short planes');
  const at = (plane, i) => start + plane * n * 4 + i * 4;
  const aircraft = [];
  for (let i = 0; i < n; i++) {
    const meta = header.aircraft[i] || {};
    const alt = view.getInt32(at(2, i), true);
    aircraft.push({
      id: String(meta.id || ''),
      label: String(meta.label || ''),
      type: meta.type | 0,
      lat: view.getInt32(at(0, i), true) / 1e6,
      lon: view.getInt32(at(1, i), true) / 1e6,
      alt: alt === NO_ALT ? null : alt,
      ts: view.getInt32(at(3, i), true)
    });
  }
  return { ts: header.ts, aircraft };
}
