#!/usr/bin/env node
// Unit tests for the persistent IGC store's pure policy (js/igc-store.js):
// eviction keeps the newest files within both the count and the byte caps.
// The IndexedDB plumbing itself is browser-only and covered by
// ~/code/opencode/probes/igc-persist-probe.mjs.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import assert from 'node:assert/strict';

const repo = resolve(process.argv[2] || fileURLToPath(new URL('../..', import.meta.url)));
const { igcStorePrunePlan, IGC_STORE_MAX_FILES, IGC_STORE_MAX_BYTES } =
  await import('file://' + resolve(repo, 'js', 'igc-store.js'));

const rec = (id, savedAtMs, size) => ({ id, savedAtMs, text: 'x'.repeat(size) });

// Under both caps: nothing dropped.
assert.deepEqual(igcStorePrunePlan([rec('a', 1, 10), rec('b', 2, 10)], 2, 100), [], 'small set is kept whole');

// Count cap: the oldest go first, regardless of input order.
{
  const drop = igcStorePrunePlan([rec('a', 1, 10), rec('c', 3, 10), rec('b', 2, 10)], 2, 1000);
  assert.deepEqual(drop, ['a'], 'oldest record over the count cap is dropped');
}

// Byte cap: the newest record always survives even when it alone busts the cap
// (an imported file the user just loaded must never be evicted by its own save).
{
  const drop = igcStorePrunePlan([rec('old', 1, 90), rec('new', 2, 90)], 10, 100);
  assert.deepEqual(drop, ['old'], 'byte cap drops older records first');
  assert.ok(!igcStorePrunePlan([rec('only', 5, 500)], 10, 100).includes('only'), 'a lone oversized record is kept');
}

// Both caps together, and defaults are sane numbers.
{
  const many = Array.from({ length: 20 }, (_, i) => rec(`r${i}`, i, 10));
  const drop = igcStorePrunePlan(many);
  assert.equal(drop.length, 20 - IGC_STORE_MAX_FILES, 'default count cap');
  assert.ok(!drop.includes('r19'), 'newest kept');
  assert.ok(drop.includes('r0'), 'oldest dropped');
  assert.ok(igcStorePrunePlan(many, 20, 100).length === 10, 'default byte cap when count allows');
  assert.ok(IGC_STORE_MAX_BYTES > 0);
}

// Missing/odd timestamps sort last instead of exploding.
assert.doesNotThrow(() => igcStorePrunePlan([{ id: 'x' }, null, rec('y', 3, 5)]));

console.log('unit-igc-store: OK');
