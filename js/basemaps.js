// Base map layers and the Esri World Imagery tile pipeline.
// Extracted from app.js Dec 20 2026.
//
// Esri answers missing imagery tiles with an opaque "Map data not yet
// available" placeholder (HTTP 200, flat #cccccc) instead of a 404 - often at
// high zoom while a lower zoom is covered. Both the 2D Leaflet layer and the
// 3D MapLibre source fetch through these helpers: the placeholder is detected
// and the nearest covered lower-zoom tile is substituted; the renderer then
// stretches it, which looks exactly like normal overzoom.

export const terrainLayer = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
  maxNativeZoom: 16, maxZoom: 18,
  attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>'
});
const ESRI_SAT_TILE_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
// Template form for MapLibre sources / HTTP-cache warming (same service as
// ESRI_SAT_TILE_URL; the 3D source is rewritten to the esrisat:// protocol at
// runtime, so prefetch code must use this real https template).
export const ESRI_SAT_TEMPLATE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const esriSatTileCache = new Map();       // 'z/x/y' -> Promise<{buf, crop}>
const esriSatCroppedCache = new Map();    // 'z/x/y' -> encoded cropped JPEG (ArrayBuffer)
const esriSatFailUntil = new Map();       // 'z/x/y' -> epoch ms before a retry is allowed
const esriPlaceholderByZoom = new Map();  // z -> { len, hash } of the placeholder image
const ESRI_SAT_CACHE_MAX = 600;
const ESRI_SAT_FAIL_TTL_MS = 30000;       // negative cache so a dead tile is not hammered
const ESRI_SAT_TIMEOUT_MS = 8000;         // a hung Esri response must not pend forever
const ESRI_SAT_RETRIES = 1;

function esriSatHash(buf) {
  const bytes = new Uint8Array(buf);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

async function esriSatLooksPlaceholder(buf) {
  if (typeof createImageBitmap !== 'function') return false;
  try {
    const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
    const n = 32;
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(n, n)
      : Object.assign(document.createElement('canvas'), { width: n, height: n });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, n, n);
    bmp.close?.();
    const { data } = ctx.getImageData(0, 0, n, n);
    let flat = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - 204) <= 10 && Math.abs(data[i + 1] - 204) <= 10 && Math.abs(data[i + 2] - 204) <= 10) flat++;
    }
    return flat / (n * n) >= 0.8;
  } catch (_) { return false; }
}

async function esriSatIsPlaceholder(z, buf) {
  const known = esriPlaceholderByZoom.get(z);
  if (known) return buf.byteLength === known.len && esriSatHash(buf) === known.hash;
  if (buf.byteLength > 40000) return false; // the placeholder is a small flat image
  if (!(await esriSatLooksPlaceholder(buf))) return false;
  esriPlaceholderByZoom.set(z, { len: buf.byteLength, hash: esriSatHash(buf) });
  return true;
}

// Best available imagery for one tile: itself ({ buf, crop: null }) or the
// nearest covered lower-zoom parent plus the crop rectangle of this tile
// inside that parent. The crop matters: handing every child the whole parent
// makes adjacent tiles show the same image and their edges disagree.
// Rejects like a missing tile when nothing is available.
// One bounded tile request: the caller's abort stays final, a timeout or
// network error retries once. (A hung Esri response used to keep the tile
// pending forever, so it never loaded and was never retried either.)
function esriSatFetchBuffer(url, signal) {
  const attempt = tryNo => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason || new DOMException('Aborted', 'AbortError')); return; }
    const ac = new AbortController();
    const onAbort = () => ac.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new Error('Esri imagery timeout')), ESRI_SAT_TIMEOUT_MS);
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    fetch(url, { signal: ac.signal })
      .then(res => { if (!res.ok) throw new Error(`Esri imagery ${res.status}`); return res.arrayBuffer(); })
      .then(buf => { done(); resolve(buf); })
      .catch(err => {
        done();
        if (signal?.aborted) { reject(signal.reason || new DOMException('Aborted', 'AbortError')); return; }
        if (tryNo < ESRI_SAT_RETRIES) { setTimeout(() => attempt(tryNo + 1).then(resolve, reject), 250); return; }
        reject(err);
      });
  });
  return attempt(0);
}

export function fetchEsriSatTile(z, x, y, signal) {
  const key = `${z}/${x}/${y}`;
  const hit = esriSatTileCache.get(key);
  if (hit) return hit;
  const failAt = esriSatFailUntil.get(key);
  if (failAt) {
    if (failAt > Date.now()) return Promise.reject(new Error('Esri imagery temporarily unavailable'));
    esriSatFailUntil.delete(key);
  }
  const job = (async () => {
    // Once a zoom is known to be placeholder-covered, start the parent
    // request in parallel: the chain otherwise costs one full round trip per
    // missing zoom level, per tile.
    const parentPromise = (z > 2 && esriPlaceholderByZoom.has(z))
      ? fetchEsriSatTile(z - 1, x >> 1, y >> 1, signal).catch(() => null)
      : null;
    const buf = await esriSatFetchBuffer(ESRI_SAT_TILE_URL(z, x, y), signal);
    if (z > 2 && await esriSatIsPlaceholder(z, buf)) {
      const parent = (parentPromise ? await parentPromise : null)
        || await fetchEsriSatTile(z - 1, x >> 1, y >> 1, signal);
      const c = parent.crop || { sx: 0, sy: 0, size: 256 };
      return {
        buf: parent.buf,
        crop: { sx: c.sx + (x & 1) * c.size / 2, sy: c.sy + (y & 1) * c.size / 2, size: c.size / 2 }
      };
    }
    return { buf, crop: null };
  })();
  esriSatTileCache.set(key, job);
  job.catch(err => {
    esriSatTileCache.delete(key);
    // Caller aborts are not failures; real ones are remembered briefly so a
    // dead tile is not re-fetched on every frame or pan.
    if (err?.name !== 'AbortError') {
      esriSatFailUntil.set(key, Date.now() + ESRI_SAT_FAIL_TTL_MS);
      if (esriSatFailUntil.size > ESRI_SAT_CACHE_MAX) esriSatFailUntil.delete(esriSatFailUntil.keys().next().value);
    }
  });
  if (esriSatTileCache.size > ESRI_SAT_CACHE_MAX) esriSatTileCache.delete(esriSatTileCache.keys().next().value);
  return job;
}

// 3D: MapLibre custom protocol for the Esri imagery source.
let esriSatProtocolReady = false;
export function registerEsriSatProtocol() {
  if (esriSatProtocolReady || !window.maplibregl?.addProtocol) return esriSatProtocolReady;
  try {
    maplibregl.addProtocol('esrisat', (params, abortController) => {
      const m = /^esrisat:\/\/tile\/(\d+)\/(\d+)\/(\d+)/.exec(params.url || '');
      if (!m) return Promise.reject(new Error(`bad esrisat url: ${params.url}`));
      const tz = Number(m[1]), tx = Number(m[2]), ty = Number(m[3]);
      return fetchEsriSatTile(tz, tx, ty, abortController?.signal)
        .then(async ({ buf, crop }) => {
          if (!crop) return { data: buf };
          // Cut this tile out of the lower-zoom parent and scale it up, which
          // is what overzoom would render (the placeholder detection already
          // proved createImageBitmap exists). Siblings share a parent, so the
          // encoded result is cached per child instead of re-encoded on
          // every re-request.
          const cropKey = `${tz}/${tx}/${ty}`;
          const cachedCrop = esriSatCroppedCache.get(cropKey);
          if (cachedCrop) return { data: cachedCrop };
          const img = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
          const size = 256;
          const canvas = typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(size, size)
            : Object.assign(document.createElement('canvas'), { width: size, height: size });
          canvas.getContext('2d').drawImage(img, crop.sx, crop.sy, crop.size, crop.size, 0, 0, size, size);
          img.close?.();
          const blob = canvas.convertToBlob
            ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
            : await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
          const out = await blob.arrayBuffer();
          esriSatCroppedCache.set(cropKey, out);
          if (esriSatCroppedCache.size > ESRI_SAT_CACHE_MAX) esriSatCroppedCache.delete(esriSatCroppedCache.keys().next().value);
          return { data: out };
        });
    });
    esriSatProtocolReady = true;
    const src = MAP3D_BASE_STYLES?.satellite?.sources?.esri;
    if (src) src.tiles = ['esrisat://tile/{z}/{x}/{y}'];
  } catch (err) {
    console.warn('Esri satellite protocol not registered:', err);
  }
  return esriSatProtocolReady;
}

// 2D: Leaflet canvas tiles with the same placeholder fallback.
export const satelliteLayer = (() => {
  const EsriFallbackTiles = L.GridLayer.extend({
    createTile(coords, done) {
      const size = this.getTileSize();
      if (typeof createImageBitmap !== 'function') {
        const img = document.createElement('img');
        img.onload = () => done(null, img);
        img.onerror = err => done(err, img);
        img.src = ESRI_SAT_TILE_URL(coords.z, coords.x, coords.y);
        return img;
      }
      const tile = document.createElement('canvas');
      tile.width = size.x;
      tile.height = size.y;
      const ac = new AbortController();
      tile._ognAbort = ac;
      fetchEsriSatTile(coords.z, coords.x, coords.y, ac.signal)
        .then(({ buf, crop }) => createImageBitmap(new Blob([buf], { type: 'image/jpeg' })).then(img => ({ img, crop })))
        .then(({ img, crop }) => {
          const ctx = tile.getContext('2d');
          if (crop) ctx.drawImage(img, crop.sx, crop.sy, crop.size, crop.size, 0, 0, size.x, size.y);
          else ctx.drawImage(img, 0, 0, size.x, size.y);
          img.close?.();
          done(null, tile);
        })
        .catch(err => { if (err?.name !== 'AbortError') done(err, tile); });
      return tile;
    },
    _removeTile(key) {
      this._tiles?.[key]?.el?._ognAbort?.abort();
      return L.GridLayer.prototype._removeTile.call(this, key);
    }
  });
  return new EsriFallbackTiles({ maxZoom: 18, attribution: 'Tiles &copy; Esri' });
})();
export const satelliteLabelsLayer = L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 18, attribution: 'Labels &copy; Esri'
});
export const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
});

// Shared decoration for the 3D satellite base style. Both the inline fallback
// style and the OpenFreeMap vector upgrade go through it, so the extras exist
// whichever one is active:
// - a background tone under everything (the satellite style had none: holes
//   showed the raw canvas/space colour);
// - a z<=3 imagery base under the main Esri source, shown only while the map
//   is moving (see s3dSetLowBaseVisible) - one overzoomed low-zoom level masks
//   the untextured blocks of a zoom-out until the parent tiles land;
// - raster-fade-duration 0 so newly arrived imagery paints immediately instead
//   of fading in from transparent.
export const SATELLITE_LOW_BASE_MAX_ZOOM = 3;
export function decorateSatelliteStyle(style) {
  if (!style || !Array.isArray(style.layers)) return style;
  style.sources = style.sources || {};
  if (!style.sources.esriLow) {
    style.sources.esriLow = {
      type: 'raster',
      tiles: [ESRI_SAT_TEMPLATE],
      tileSize: 256,
      maxzoom: SATELLITE_LOW_BASE_MAX_ZOOM,
      attribution: 'Tiles &copy; Esri'
    };
  }
  if (!style.layers.some(l => l.type === 'background')) {
    style.layers.unshift({
      id: 'ogn-sat-background',
      type: 'background',
      paint: {
        // Space colour at globe zooms, muted slate where imagery sits.
        'background-color': ['interpolate', ['linear'], ['zoom'], 0, '#101923', 3, '#101923', 6, '#1f262a']
      }
    });
  }
  if (!style.layers.some(l => l.id === 'esri-low')) {
    const satIdx = style.layers.findIndex(l => l.id === 'esri-sat');
    const low = {
      id: 'esri-low', type: 'raster', source: 'esriLow',
      layout: { visibility: 'none' },
      paint: { 'raster-fade-duration': 0 }
    };
    if (satIdx >= 0) style.layers.splice(satIdx, 0, low);
    else style.layers.push(low);
  }
  for (const l of style.layers) {
    if (l.type === 'raster' && (l.id === 'esri-sat' || l.id === 'esri-labels' || l.id === 'esri-low')) {
      l.paint = { ...(l.paint || {}), 'raster-fade-duration': 0 };
    }
  }
  return style;
}

export const MAP3D_BASE_STYLES = {
  liberty: 'https://tiles.openfreemap.org/styles/liberty',
  satellite: decorateSatelliteStyle({
    version: 8,
    sources: {
      esri: {
        type: 'raster',
        tiles: [ESRI_SAT_TEMPLATE],
        tileSize: 256,
        maxzoom: 18,
        attribution: 'Tiles &copy; Esri'
      },
      esriLabels: {
        type: 'raster',
        tiles: ['https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        maxzoom: 18,
        attribution: 'Labels &copy; Esri'
      }
    },
    layers: [
      { id: 'esri-sat', type: 'raster', source: 'esri' },
      { id: 'esri-labels', type: 'raster', source: 'esriLabels', layout: { visibility: 'none' } }
    ]
  }),
  topo: {
    version: 8,
    sources: {
      opentopo: {
        type: 'raster',
        tiles: ['https://a.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://b.tile.opentopomap.org/{z}/{x}/{y}.png', 'https://c.tile.opentopomap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        maxzoom: 17,
        attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>'
      }
    },
    layers: [{ id: 'opentopo-base', type: 'raster', source: 'opentopo' }]
  }
};
