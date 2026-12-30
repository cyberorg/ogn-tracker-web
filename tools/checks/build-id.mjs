// Manage the compact build ID stored in build-id.js.
// Usage: node tools/checks/build-id.mjs bump|check [repo-root]
// Format: YYMMDD + bijective base-26 letters (a=1..z=26, aa=27..az=52, ba=53..).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const mode = process.argv[2] || 'check';
const repo = process.argv[3] || process.cwd();
const file = path.join(repo, 'js', 'build-id.js');
const RE = /export const BUILD_ID = '(\d{6}[a-z]+)';/;

function todayStamp() {
  const d = new Date();
  return `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

function nextLetters(s) {
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 96);
  n += 1;
  let out = '';
  while (n > 0) {
    n -= 1; // bijective: 1 -> 'a'
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function readId() {
  const src = fs.readFileSync(file, 'utf8');
  const m = RE.exec(src);
  return m ? m[1] : null;
}

function writeId(id) {
  const src = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, src.replace(RE, `export const BUILD_ID = '${id}';`));
}

// Rewrite the SW CACHE name with the new BUILD_ID so sw.js bytes change on
// every commit: installed PWAs then always find a worker update to install
// (the pre-commit hook stages sw.js alongside build-id.js).
const SW_CACHE_RE = /const CACHE = '[^']+';/;
function bumpSwCache(id) {
  const swFile = path.join(repo, 'sw.js');
  if (!fs.existsSync(swFile)) return;
  const src = fs.readFileSync(swFile, 'utf8');
  if (!SW_CACHE_RE.test(src)) {
    console.error(`build-id: sw.js CACHE declaration not found in ${swFile}`);
    process.exit(1);
  }
  fs.writeFileSync(swFile, src.replace(SW_CACHE_RE, `const CACHE = 'ogn-shell-${id}-live';`));
}

function regenAssetManifest() {
  const script = path.join(repo, 'tools', 'checks', 'asset-hashes.mjs');
  execFileSync(process.execPath, [script, repo], { stdio: 'inherit' });
}



const current = readId();
if (!current) {
  console.error(`build-id: invalid or missing BUILD_ID in ${file}`);
  process.exit(1);
}

if (mode === 'bump') {
  const today = todayStamp();
  const datePart = current.slice(0, 6);
  const letters = current.slice(6);
  const next = datePart === today
    ? today + nextLetters(letters)
    : today + 'a';
  writeId(next);
  bumpSwCache(next);
  regenAssetManifest();
  console.log(next);
} else if (mode === 'check') {
  const datePart = current.slice(0, 6);
  // Only sanity-check format/ordering here; the date must be a plausible YYMMDD.
  const yy = Number(datePart.slice(0, 2));
  const mm = Number(datePart.slice(2, 4));
  const dd = Number(datePart.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || yy < 20 || yy > 99) {
    console.error(`build-id: invalid date portion ${datePart}`);
    process.exit(1);
  }
  // Manifest must exist and match current file contents (stale manifest means
  // index.php/SW would serve mismatched hashes).
  const manifestPath = path.join(repo, 'js', 'asset-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error(`build-id: missing ${manifestPath} (run: node tools/checks/build-id.mjs bump)`);
    process.exit(1);
  }
  let m;
  try {
    m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!m || m.v !== 1 || !m.files || typeof m.files !== 'object') throw new Error('bad shape');
  } catch (e) {
    console.error(`build-id: invalid asset-manifest.json: ${e.message}`);
    process.exit(1);
  }
  // Freshness: every manifest entry must match the file's current content hash.
  const crypto = await import('node:crypto');
  for (const [rel, expected] of Object.entries(m.files)) {
    const abs = path.join(repo, rel);
    if (!fs.existsSync(abs)) {
      console.error(`build-id: asset-manifest.json references missing ${rel}`);
      process.exit(1);
    }
    const got = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex').slice(0, 10);
    if (got !== expected) {
      console.error(`build-id: stale hash for ${rel} (manifest ${expected}, actual ${got}) — run: node tools/checks/asset-hashes.mjs`);
      process.exit(1);
    }
  }
  console.log(`build-id: ${current}`);
} else {
  console.error('build-id: usage: build-id.mjs bump|check [repo-root]');
  process.exit(1);
}
