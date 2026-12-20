#!/usr/bin/env node
// N6 gate: every G.<name> used in replay.js must be reachable on the eval
// bridge — i.e. listed in app.js's `defs` array or assigned by the
// `Object.assign(G, { ... })` of replay.js exports. A missing name fails
// SILENTLY at runtime (the eval getter swallows to undefined), so this check
// is the only thing standing between a typo and a broken camera path.
// Also flags dynamic `G[...]` access (unverifiable statically).
// Usage: node defs-check.mjs [app-repo-path]   (default: this repo's root)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../../..', import.meta.url)));
const app = readFileSync(resolve(repo, 'js', 'app.js'), 'utf8');
const replay = readFileSync(resolve(repo, 'js', 'replay.js'), 'utf8');

// 1) defs list (app.js, eval bridge)
const defsBlock = app.match(/const defs = \[([\s\S]*?)\];/);
if (!defsBlock) { console.error('defs-check: could not find `const defs = [...]` in app.js'); process.exit(2); }
const defined = new Set([...defsBlock[1].matchAll(/"([^"]+)"/g)].map(m => m[1]));

// 2) every Object.assign(G, { ... }) block (app.js has several — line 4
// replay exports, late-defined helpers near the end)
for (const assignBlock of app.matchAll(/Object\.assign\(G,\s*\{([\s\S]*?)\}\);/g)) {
  for (const m of assignBlock[1].matchAll(/([A-Za-z_$][\w$]*)/g)) defined.add(m[1]);
}

// 3) direct `G.<name> = ...` assignments in app.js (e.g. the vario fns) and
// replay.js (runtime self-definitions like G.replayTrackAbort = ...)
for (const src of [app, replay]) {
  for (const m of src.matchAll(/\bG\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) defined.add(m[1]);
}

// 3) G.<name> usage in replay.js (line numbers for the report; comments count
// as usage — conservative, and the fix for a comment-only hit is trivial)
const used = new Map();
for (const [i, line] of replay.split('\n').entries()) {
  for (const m of line.matchAll(/\bG\.([A-Za-z_$][\w$]*)/g)) {
    if (!used.has(m[1])) used.set(m[1], []);
    used.get(m[1]).push(i + 1);
  }
}

const missing = [...used.entries()].filter(([name]) => !defined.has(name))
  .sort((a, b) => a[0].localeCompare(b[0]));
const dynamic = [...replay.matchAll(/\bG\[/g)];

console.log(`defs-check: ${used.size} distinct G.<name> in replay.js, ${defined.size} defined on the bridge`);
if (dynamic.length) console.log(`defs-check: WARNING ${dynamic.length} dynamic G[...] access (not statically verifiable)`);
if (missing.length) {
  console.error(`defs-check: FAIL — ${missing.length} missing:`);
  for (const [name, lines] of missing) console.error(`  G.${name}  (replay.js:${lines.join(',')})`);
  process.exit(1);
}
console.log('defs-check: OK — bridge complete');
