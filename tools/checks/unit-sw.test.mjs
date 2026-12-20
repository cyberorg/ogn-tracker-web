// Unit test for sw.js fetch routing. Regression lock for the iOS PWA blank
// screen: Safari reports an EMPTY request.destination for dynamic import(),
// so comp.js must be classified as code by pathname and served network-first
// (a fresh app.js paired with a stale cached comp.js killed the app).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');

const puts = [];
const fetchCalls = [];
const handlers = {};
const cache = {
  async match() { return new Response('STALE', { status: 200 }); },
  async put(req) { puts.push(typeof req === 'string' ? req : req.url); },
  async add(u) { puts.push('add:' + u); },
};
const sandbox = {
  console,
  URL,
  Response,
  fetch: async (req, opts) => { fetchCalls.push({ url: typeof req === 'string' ? req : req.url, cacheMode: opts?.cache }); return new Response('FRESH', { status: 200 }); },
  caches: {
    async open() { return cache; },
    async keys() { return ['ogn-shell-v338-live']; },
    async delete() { return true; },
    async match() { return undefined; },
  },
  location: { origin: 'https://live.paratracker.in' },
  skipWaiting: async () => {},
  clients: { claim: async () => {} },
};
sandbox.self = sandbox;
sandbox.addEventListener = (type, fn) => { handlers[type] = fn; };
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'sw.js' });
assert.equal(typeof handlers.fetch, 'function', 'fetch handler registered');

async function dispatch(request) {
  let responded;
  handlers.fetch({ request, respondWith(p) { responded = p; } });
  return await responded;
}
const origin = 'https://live.paratracker.in';

// Dynamic-import shape: destination '' (Safari), versioned comp.js URL.
puts.length = 0;
let res = await dispatch({
  url: `${origin}/ogn/js/comp.js?v=1797131151`, method: 'GET', mode: 'cors', destination: ''
});
assert.equal(await res.text(), 'FRESH', 'comp.js dynamic import must be network-first, not stale cache');
assert.equal(fetchCalls.at(-1)?.cacheMode, 'no-store',
  'code fetches must bypass the HTTP heuristic cache (unstamped imports go stale there for hours)');
await new Promise(r => setImmediate(r));
assert.ok(puts.includes(`${origin}/ogn/js/comp.js`),
  `fresh code must also refresh the bare precache key, puts=${JSON.stringify(puts)}`);

// Classic script shape still network-first.
res = await dispatch({
  url: `${origin}/ogn/js/app.js?v=1797131151`, method: 'GET', mode: 'cors', destination: 'script'
});
assert.equal(await res.text(), 'FRESH', 'app.js script must be network-first');

// Stylesheet with empty destination (defensive) also network-first.
res = await dispatch({
  url: `${origin}/ogn/style.css?v=1797131151`, method: 'GET', mode: 'cors', destination: ''
});
assert.equal(await res.text(), 'FRESH', 'style.css must be network-first');

console.log('unit-sw: OK');
