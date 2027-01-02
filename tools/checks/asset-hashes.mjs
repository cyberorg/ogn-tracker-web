#!/usr/bin/env node
// Generate js/asset-manifest.json: per-file content hashes for local static
// assets. index.php reads it to stamp URLs + emit an import map; sw.js reads
// it on install to precache the hashed URLs. Content hashes (not mtime/build
// id) mean unchanged files keep the same URL across deploys, so repeat boots
// hit cache and only actually changed files are fetched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const repo = process.argv[2] || process.cwd();
const outFile = path.join(repo, 'js', 'asset-manifest.json');

// Assets that must be content-versioned. Keep in sync with sw.js expectations
// and index.html local references. guide screenshots are intentionally absent
// (large, stale-while-revalidate on first view).
const FILES = [
  'style.css',
  'js/app.js',
  'js/cine.js',
  'js/track-enrich.js',
  'js/comp.js',
  'js/comp-scoring.js',
  'js/globals.js',
  'js/geo.js',
  'js/utils.js',
  'js/wind-flow.js',
  'js/roster.js',
  'js/groups.js',
  'js/basemaps.js',
  'js/overlays.js',
  'js/map-controls.js',
  'js/bookmarks.js',
  'js/camera.js',
  'js/measure.js',
  'js/export.js',
  'js/mediabunny-1.66.8.js',
  'js/hud.js',
  'js/igc-store.js',
  'js/mobile-ui.js',
  'js/s3d-map.js',
  'js/s3d-markers.js',
  'js/markers.js',
  'js/airspace.js',
  'js/prefs.js',
  'js/popups.js',
  'js/alerts.js',
  'js/weather.js',
  'js/skewt.js',
  'js/radio.js',
  'js/live-data.js',
  'js/replay-ui.js',
  'js/aircraft-list.js',
  'js/profile-chart.js',
  'js/activity.js',
  'js/tracks.js',
  'js/navigation.js',
  'js/s3d-tracks.js',
  'js/s3d-volumes.js',
  'js/replay.js',
  'js/track-transport.js',
  'js/live-transport.js',
  'js/profile.js',
  'js/build-id.js',
  'js/s3d-models.js',
  'js/tz-lookup.js',
  'js/leaflet-heat.js',
  'manifest.json',
  'favicon.ico',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-512-maskable.png',
  'icons/apple-touch-icon-180.png',
  'icons/logo-dark.png',
  'guide.html',
];

function hashFile(rel) {
  const buf = fs.readFileSync(path.join(repo, rel));
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
}

const files = {};
for (const rel of FILES) {
  const abs = path.join(repo, rel);
  if (!fs.existsSync(abs)) {
    console.error(`asset-hashes: missing ${rel}`);
    process.exit(1);
  }
  files[rel] = hashFile(rel);
}

// Stable key order for clean diffs.
const sorted = Object.fromEntries(Object.keys(files).sort().map(k => [k, files[k]]));
const prev = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
const next = JSON.stringify({ v: 1, files: sorted }, null, 2) + '\n';
if (prev !== next) fs.writeFileSync(outFile, next);
console.log(`asset-hashes: ${Object.keys(sorted).length} files`);
