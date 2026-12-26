#!/usr/bin/env node
// ctx contract gate: every `<prefix>.<name>` property access in a module must
// be a key of the object literal its init function receives in app.js.
//
// A missing key is a silent undefined - optional guards like
// `ctx.replayFieldTracks && typeof ctx.interpolateTrackPointsAt === 'function'`
// simply never pass, so a whole feature can sit dead with no error (exactly how
// the replay field-marker interpolation shipped dead). Static by design:
// app.js is not node-importable, but its init calls are plain object literals.
// Usage: node ctx-check.mjs [repo-path]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));

// module -> the init call that supplies its ctx object, and the local name the
// module uses for that object.
const PAIRS = [
  { module: 'js/s3d-markers.js', init: 'initS3dMarkers', prefix: 'ctx' },
  { module: 'js/s3d-tracks.js', init: 'initS3dTracks', prefix: 'ctx' },
  { module: 'js/cine.js', init: 'initCinematic', prefix: 'ctx' },
  { module: 'js/camera.js', init: 'initCamera', prefix: 'ctx' },
  { module: 'js/camera.js', init: 'initFollowCamera', prefix: 'followCtx' },
  { module: 'js/camera.js', init: 'initReplayCamera', prefix: 'replayCtx' },
  { module: 'js/export.js', init: 'initExport', prefix: 'ctx' },
];

const appSrc = readFileSync(resolve(repo, 'js/app.js'), 'utf8');

function initBlockKeys(init) {
  const marker = `\n${init}({`;
  const at = appSrc.indexOf(marker);
  if (at < 0) return null;
  const start = at + marker.length - 1; // index of '{'
  const end = appSrc.indexOf('\n});', start);
  if (end < 0) return null;
  const body = appSrc.slice(start + 1, end);
  const keys = new Set();
  for (const line of body.split('\n')) {
    if (/^  \.\.\./.test(line)) return { keys, spread: true };
    // key: value, get/set key() {...}, or shorthand `key,`
    const m = line.match(/^  (?:get |set )?([A-Za-z_$][\w$]*)\s*(?::|\(\))/)
      || line.match(/^  ([A-Za-z_$][\w$]*),?$/);
    if (m) keys.add(m[1]);
  }
  return { keys, spread: false };
}

// Comments mention identifiers that are not code; strip them (strings kept so
// a `//` inside a literal is not mistaken for a comment).
function stripComments(s) {
  let out = '', q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i], d = s[i + 1];
    if (q) {
      out += c;
      if (c === '\\') { out += d || ''; i++; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; out += c; continue; }
    if (c === '/' && d === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) { if (s[i] === '\n') out += '\n'; i++; }
      i++;
      continue;
    }
    out += c;
  }
  return out;
}

let failed = false;
for (const { module, init, prefix } of PAIRS) {
  const src = stripComments(readFileSync(resolve(repo, module), 'utf8'));
  const block = initBlockKeys(init);
  if (!block) {
    console.error(`${module} <- ${init}: init call not found in app.js`);
    failed = true;
    continue;
  }
  if (block.spread) {
    console.log(`${module}: ${init} ctx has a spread - skipped`);
    continue;
  }
  const used = new Set();
  const re = new RegExp(`\\b${prefix}\\.([A-Za-z_$][\\w$]*)`, 'g');
  let m;
  while ((m = re.exec(src))) used.add(m[1]);
  const missing = [...used].filter(k => !block.keys.has(k)).sort();
  if (missing.length) {
    console.error(`${module}: ${init} ctx is missing ${missing.join(', ')}`);
    failed = true;
  } else {
    console.log(`${module}: ${init} ctx OK (${used.size} keys)`);
  }
}
if (failed) process.exit(1);
