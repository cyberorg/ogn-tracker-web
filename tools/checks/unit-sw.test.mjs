// Unit test for sw.js fetch routing.
// Locks the fast-boot + freshness contract:
// - versioned (?v=) same-origin JS/CSS is cache-first (no revalidation/download
//   on repeat boot), including Safari dynamic import() where destination is ''.
// - cache miss fetches once and stores the versioned URL.
// - navigation is network-first and refreshes the cached app shell.
// - ogn-proxy.php is never cached.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');

function makeSandbox() {
  const puts = [];
  const fetchCalls = [];
  const handlers = {};
  const store = new Map();
  const cache = {
    async match(req) {
      const url = typeof req === 'string' ? req : req.url;
      return store.get(url) || null;
    },
    async put(req, res) { const url = typeof req === 'string' ? req : req.url; store.set(url, res); puts.push(url); },
    async add(u) { puts.push('add:' + u); store.set(u, new Response('PRECACHED', { status: 200 })); },
  };
  const sandbox = {
    console,
    URL,
    Response,
    fetch: async (req, opts) => {
      const url = typeof req === 'string' ? req : req.url;
      fetchCalls.push({ url, cacheMode: opts?.cache });
      if (url.endsWith('asset-manifest.json')) {
        return new Response(JSON.stringify({ v: 1, files: { 'js/app.js': 'abc123', 'style.css': 'def456' } }), { status: 200 });
      }
      return new Response('FRESH:' + url, { status: 200 });
    },
    caches: {
      async open() { return cache; },
      async keys() { return ['ogn-shell-old-live']; },
      async delete() { return true; },
      async match(req) { return cache.match(req); },
    },
    location: { origin: 'https://live.paratracker.in' },
    clients: { claim: async () => {} },
  };
  sandbox.self = sandbox;
  sandbox.self.registration = { scope: 'https://live.paratracker.in/ogn/' };
  sandbox.self.skipWaiting = async () => {};
  sandbox.addEventListener = (type, fn) => { handlers[type] = fn; };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'sw.js' });
  return { handlers, puts, fetchCalls, store, cache };
}

async function dispatch(handlers, request) {
  let responded;
  const event = { request, respondWith(p) { responded = p; }, waitUntil() {} };
  handlers.fetch(event);
  return await responded;
}

const origin = 'https://live.paratracker.in';
{
  const { handlers, puts, fetchCalls, store } = makeSandbox();
  assert.equal(typeof handlers.fetch, 'function', 'fetch handler registered');

  // Versioned JS dynamic import (Safari: destination ''). Cache miss => fetch+cache.
  puts.length = 0; fetchCalls.length = 0;
  let res = await dispatch(handlers, {
    url: `${origin}/ogn/js/comp.js?v=aaaa1111`, method: 'GET', mode: 'cors', destination: ''
  });
  assert.equal(await res.text(), `FRESH:${origin}/ogn/js/comp.js?v=aaaa1111`, 'miss must fetch');
  assert.equal(fetchCalls.length, 1, 'one network fetch on miss');
  assert.ok(puts.includes(`${origin}/ogn/js/comp.js?v=aaaa1111`), 'must cache full versioned URL');

  // Repeat request: cache hit, no network.
  puts.length = 0; fetchCalls.length = 0;
  res = await dispatch(handlers, {
    url: `${origin}/ogn/js/comp.js?v=aaaa1111`, method: 'GET', mode: 'cors', destination: ''
  });
  assert.equal(await res.text(), `FRESH:${origin}/ogn/js/comp.js?v=aaaa1111`, 'hit must return cached response');
  assert.equal(fetchCalls.length, 0, 'no network fetch on cache hit');

  // Different version (changed file) is a different URL => miss => fetch.
  puts.length = 0; fetchCalls.length = 0;
  res = await dispatch(handlers, {
    url: `${origin}/ogn/js/comp.js?v=bbbb2222`, method: 'GET', mode: 'cors', destination: ''
  });
  assert.equal(await res.text(), `FRESH:${origin}/ogn/js/comp.js?v=bbbb2222`, 'new version must fetch');
  assert.equal(fetchCalls.length, 1, 'new version fetched once');

  // Classic script and style versioned URLs are also cache-first.
  store.set(`${origin}/ogn/js/app.js?v=build1`, new Response('CACHED-APP', { status: 200 }));
  store.set(`${origin}/ogn/style.css?v=style1`, new Response('CACHED-CSS', { status: 200 }));
  fetchCalls.length = 0;
  res = await dispatch(handlers, { url: `${origin}/ogn/js/app.js?v=build1`, method: 'GET', mode: 'cors', destination: 'script' });
  assert.equal(await res.text(), 'CACHED-APP', 'versioned app.js must be cache-first');
  res = await dispatch(handlers, { url: `${origin}/ogn/style.css?v=style1`, method: 'GET', mode: 'cors', destination: '' });
  assert.equal(await res.text(), 'CACHED-CSS', 'versioned style.css must be cache-first');
  assert.equal(fetchCalls.length, 0, 'no network for cached versioned assets');
}

{
  // Navigation is network-first and caches app shell.
  const { handlers, puts, fetchCalls } = makeSandbox();
  puts.length = 0; fetchCalls.length = 0;
  const res = await dispatch(handlers, { url: `${origin}/ogn/`, method: 'GET', mode: 'navigate', destination: 'document' });
  assert.equal(await res.text(), `FRESH:${origin}/ogn/`);
  assert.equal(fetchCalls.length, 1, 'navigation fetches network');
  assert.ok(puts.includes('./index.html'), 'app navigation refreshes cached shell');
}

{
  // Proxy is never cached.
  const { handlers, fetchCalls } = makeSandbox();
  fetchCalls.length = 0;
  const res = await dispatch(handlers, { url: `${origin}/ogn/ogn-proxy.php?lat=1&lon=2`, method: 'GET', mode: 'cors', destination: '' });
  assert.equal(await res.text(), `FRESH:${origin}/ogn/ogn-proxy.php?lat=1&lon=2`);
  assert.equal(fetchCalls.length, 1);
}

console.log('unit-sw: OK');
