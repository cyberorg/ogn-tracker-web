#!/usr/bin/env node
// F4 lint: syntax-check every git-tracked JS/PHP file in the app repo.
// node --check parses without executing; php -l likewise. Neither touches
// a server. Usage: node lint.mjs [app-repo-path]  (default: this repo's root)
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../../..', import.meta.url)));
const files = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' })
  .split('\n').map(s => s.trim()).filter(Boolean);
const js = files.filter(f => /\.m?js$/.test(f));
const php = files.filter(f => /\.php$/.test(f));

let failed = 0;
for (const f of js) {
  try { execFileSync('node', ['--check', resolve(repo, f)], { stdio: 'pipe' }); }
  catch (e) { failed++; console.error(`lint: FAIL node --check ${f}\n${e.stderr}`); }
}
for (const f of php) {
  try { execFileSync('php', ['-l', resolve(repo, f)], { stdio: 'pipe' }); }
  catch (e) { failed++; console.error(`lint: FAIL php -l ${f}\n${e.stderr}`); }
}
console.log(`lint: ${js.length} JS + ${php.length} PHP checked, ${failed} failure(s)`);
process.exit(failed ? 1 : 0);
