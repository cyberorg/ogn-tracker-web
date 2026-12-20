#!/usr/bin/env node
// Unit test for the compact live decoder. Encoder mirrors encode_live_transport()
// in ogn-proxy.php; a one-sided change fails this check.
import { decodeLiveTransport } from '../../js/live-transport.js';

let failures = 0;
const ok = (name, cond, extra = '') => {
  if (cond) console.log(`ok    ${name}`);
  else { console.error(`FAIL  ${name} ${extra}`); failures++; }
};
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
const str = s => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([u32(b.length), b]); };

function encode(out) {
  const header = { ...out };
  delete header.packets;
  delete header.telemetry;
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const parts = [u32(h.length), h];
  for (const section of ['packets', 'telemetry']) {
    const entries = out[section] || {};
    const ids = Object.keys(entries);
    parts.push(u32(ids.length));
    for (const id of ids) {
      const p = entries[id];
      parts.push(str(id), u32(p.timestamp || 0), str(p.raw || ''), str(p.hex_id || ''), u32(p.received ?? p.timestamp ?? 0));
    }
  }
  return Buffer.concat(parts);
}

const payload = {
  server_time: 1796810000,
  updated: 1796810000,
  names_updated: 7,
  station_weather: { abc: { wx: { tempC: 21 } } },
  station_stats: { abc: { heard_24h: 3 } },
  alerts_24h: [{ address: 'def', status: 'FNT7E' }],
  names: { abc: 'Some Name' },
  packets: {
    flr0a0a0c: { raw: 'FLR0A0A0C>OGNFNT,qAS,X:/091812h4800.00N/01600.00E^000/000/A=001200', timestamp: 1796809999, received: 1796810005, hex_id: '0a0a0c' },
    fnt112233: { raw: 'FNT112233>OGNFNT,qAS,Y:>182500h Name="Station" 2.9dB', timestamp: 1796809988, hex_id: '' }
  },
  telemetry: {
    abc: { raw: 'ABC>APRS,TCPIP*:#123', timestamp: 1796809900 }
  }
};
const decoded = decodeLiveTransport(encode(payload));
ok('header sections preserved', decoded.server_time === payload.server_time && decoded.names_updated === 7 &&
  decoded.names.abc === 'Some Name' && decoded.station_stats.abc.heard_24h === 3 && decoded.alerts_24h.length === 1);
ok('packet ids and count', Object.keys(decoded.packets).length === 2 && !!decoded.packets.flr0a0a0c && !!decoded.packets.fnt112233);
ok('packet fields round-trip', decoded.packets.flr0a0a0c.raw === payload.packets.flr0a0a0c.raw &&
  decoded.packets.flr0a0a0c.timestamp === 1796809999 && decoded.packets.flr0a0a0c.hex_id === '0a0a0c');
ok('received round-trips (receipt != event)', decoded.packets.flr0a0a0c.received === 1796810005 &&
  decoded.packets.fnt112233.received === decoded.packets.fnt112233.timestamp);
ok('empty hex id omits field', decoded.packets.fnt112233.hex_id === undefined);
ok('telemetry round-trips', decoded.telemetry.abc.raw === payload.telemetry.abc.raw && decoded.telemetry.abc.timestamp === 1796809900);

const empty = decodeLiveTransport(encode({ server_time: 1, packets: {}, telemetry: {} }));
ok('empty tables decode to empty objects', Object.keys(empty.packets).length === 0 && Object.keys(empty.telemetry).length === 0);
let threw = false;
try { decodeLiveTransport(new Uint8Array([1, 2, 3])); } catch (_) { threw = true; }
ok('short buffer rejected', threw);

if (failures) { console.error(`unit-live-transport: ${failures} failure(s)`); process.exit(1); }
console.log('unit-live-transport: OK');
