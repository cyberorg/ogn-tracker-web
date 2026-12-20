// Compact live payload decoder (companion to ?live_bin=1).
//
// uint32 headerLen, JSON header with every section EXCEPT packets/telemetry,
// then two tables: uint32 count, repeated [uint32 idLen + id, uint32 tsSeconds,
// uint32 rawLen + raw, uint32 hexLen + hex, uint32 receivedSeconds]. The result
// has the exact shape of the old ?live=1 JSON payload, so fetchLive() needs no
// other changes. `received` is the receipt time (display-age only) and falls
// back to the event timestamp when the encoder has nothing better.
export function decodeLiveTransport(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  if (bytes.byteLength < 4) throw new Error('live transport: short header');
  const headerLen = view.getUint32(0, true);
  if (headerLen < 2 || 4 + headerLen > bytes.byteLength) throw new Error('live transport: bad header');
  const out = JSON.parse(decoder.decode(bytes.subarray(4, 4 + headerLen)));
  let off = 4 + headerLen;
  const u32 = () => {
    if (off + 4 > bytes.byteLength) throw new Error('live transport: truncated table');
    const v = view.getUint32(off, true);
    off += 4;
    return v;
  };
  const str = () => {
    const len = u32();
    if (off + len > bytes.byteLength) throw new Error('live transport: truncated string');
    const s = decoder.decode(bytes.subarray(off, off + len));
    off += len;
    return s;
  };
  for (const section of ['packets', 'telemetry']) {
    const count = u32();
    const table = {};
    for (let i = 0; i < count; i++) {
      const id = str();
      const timestamp = u32();
      const raw = str();
      const hex = str();
      const received = u32();
      table[id] = hex
        ? { raw, timestamp, hex_id: hex, received }
        : { raw, timestamp, received };
    }
    out[section] = table;
  }
  return out;
}
