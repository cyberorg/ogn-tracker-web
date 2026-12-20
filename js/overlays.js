// Clouds (OpenWeatherMap) and rain radar (RainViewer) overlays for both maps.
// Extracted from app.js Dec 20 2026. initOverlays(ctx) receives getters for the
// live map state (2D map, 3D map, active/paused flags) plus the wind-chip
// imagery refresh; the 3D raster syncs are exported for the 3D sync code.

let ctx = null;

// Cloud overlay: OpenWeatherMap clouds_new transparent tiles (only cloudy
// pixels painted, clear sky see-through) — replaces the earlier GIBS WMTS +
// EUMETView WMS satellite hybrid (user decision). Tiles are fetched through
// ogn-proxy.php?cloudtile= (key server-side in conf.php, shared 10-min disk
// cache) so the key's small request quota is spent on unique tiles only, not
// per user. Native zoom capped at 9 (upscaled beyond).
const CLOUD_MAX_NATIVE_ZOOM = 9;
const S3D_CLOUDS = 'ogn-clouds';
let cloudBust = Math.floor(Date.now() / 600000);
let cloudFrameTimeMs = null;
let cloudProbeHash = null;
let cloudProbeSeq = 0;
let cloud3dBust = -1;
let cloud3dVisible = null;
function cloudTileUrl() {
  return 'ogn-proxy.php?cloudtile={z}/{x}/{y}';
}
export const cloudLayer = L.tileLayer(cloudTileUrl(), {
  opacity: 0.85, maxNativeZoom: CLOUD_MAX_NATIVE_ZOOM, maxZoom: 18,
  attribution: 'Clouds: <a href="https://openweathermap.org/">OpenWeatherMap</a>'
});
export const getCloudFrameTimeMs = () => cloudFrameTimeMs;
export function syncClouds3D() {
  const m3 = ctx?.map3d();
  if (!m3 || !ctx.map3dActive()) return;
  try {
    const url = cloudTileUrl();
    const visible = ctx.map().hasLayer(cloudLayer);
    if (!m3.getSource(S3D_CLOUDS)) {
      m3.addSource(S3D_CLOUDS, { type: 'raster', tiles: [url], tileSize: 256, maxzoom: CLOUD_MAX_NATIVE_ZOOM, attribution: 'Clouds: OpenWeatherMap' });
      cloud3dBust = cloudBust;
      cloud3dVisible = null;
    } else if (cloud3dBust !== cloudBust) {
      m3.getSource(S3D_CLOUDS).setTiles([url]);
      cloud3dBust = cloudBust;
    }
    if (!m3.getLayer('ogn-clouds-raster')) {
      const styleLayers = m3.getStyle?.()?.layers || [];
      const firstSymbol = styleLayers.find(l => l.type === 'symbol');
      m3.addLayer({
        id: 'ogn-clouds-raster', type: 'raster', source: S3D_CLOUDS,
        paint: { 'raster-opacity': 0.85 }
      }, firstSymbol?.id);
      cloud3dVisible = null;
    }
    const vis = visible ? 'visible' : 'none';
    if (cloud3dVisible !== vis) {
      m3.setLayoutProperty('ogn-clouds-raster', 'visibility', vis);
      cloud3dVisible = vis;
    }
  } catch (_) {}
}
function refreshClouds() {
  const bust = Math.floor(Date.now() / 600000);
  if (bust === cloudBust) return;
  cloudBust = bust;
  cloudLayer.setUrl(cloudTileUrl());
  syncClouds3D();
  syncRadar3D();
  probeCloudTileChange();
}

// OWM tiles carry no frame timestamp, so the clouds time shown in the chip is
// the last detected change of a probe tile (via the proxy cache): poll one
// fixed tile's hash each refresh cycle; a change stamps cloudFrameTimeMs=now
// (approximation of the upstream republication time, within ~10-20 min).
async function probeCloudTileChange() {
  const seq = ++cloudProbeSeq;
  try {
    const res = await fetch('ogn-proxy.php?cloudtile=3/4/2');
    if (!res.ok) return;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) return;
    let h = 2166136261;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619) >>> 0; }
    if (seq !== cloudProbeSeq) return;
    if (cloudProbeHash === h) return;
    cloudProbeHash = h;
    cloudFrameTimeMs = Date.now();
    ctx.refreshWindAloftChipImagery();
  } catch (_) {}
}

// Rain radar overlay (RainViewer, no API key): global radar mosaic tiles,
// refreshed from the public manifest every 10 minutes (new frame path hash
// per sweep). RainViewer tiles are standard XYZ ({z}/{x}/{y}); GIBS WMTS
// above is {z}/{y}/{x} (TileRow before TileCol) — do not unify the orders.
const S3D_RADAR = 'ogn-radar';
let radarHost = 'https://tilecache.rainviewer.com';
let radarFramePath = null;
let radarFrameTimeMs = null;
let radar3dPath = null;
let radar3dVisible = null;
function radarTileTemplate() {
  return radarFramePath ? `${radarHost}${radarFramePath}/512/{z}/{x}/{y}/2/1_1.png` : null;
}
// RainViewer radar pyramids top out at z7 at BOTH 256px and 512px (512 only
// renders the same levels sharper); beyond that the server returns a
// "Zoom level not supported" placeholder tile. Cap both renderers at the
// native max so they upscale instead of requesting unsupported levels.
export const radarLayer = L.tileLayer('https://tilecache.rainviewer.com/v2/radar/pending/512/{z}/{x}/{y}/2/1_1.png', {
  opacity: 0.7, maxZoom: 18, tileSize: 512, maxNativeZoom: 7,
  attribution: 'Radar: <a href="https://www.rainviewer.com">RainViewer</a>'
});
export const getRadarFrameTimeMs = () => radarFrameTimeMs;
export function syncRadar3D() {
  const m3 = ctx?.map3d();
  if (!m3 || !ctx.map3dActive() || !radarFramePath) return;
  try {
    const url = radarTileTemplate();
    const visible = ctx.map().hasLayer(radarLayer);
    if (!m3.getSource(S3D_RADAR)) {
      m3.addSource(S3D_RADAR, { type: 'raster', tiles: [url], tileSize: 512, maxzoom: 7, attribution: 'Radar: RainViewer' });
      radar3dPath = radarFramePath;
      radar3dVisible = null;
    } else if (radar3dPath !== radarFramePath) {
      m3.getSource(S3D_RADAR).setTiles([url]);
      radar3dPath = radarFramePath;
    }
    if (!m3.getLayer('ogn-radar-raster')) {
      const styleLayers = m3.getStyle?.()?.layers || [];
      const firstSymbol = styleLayers.find(l => l.type === 'symbol');
      m3.addLayer({
        id: 'ogn-radar-raster', type: 'raster', source: S3D_RADAR,
        paint: { 'raster-opacity': 0.7 }
      }, firstSymbol?.id);
      radar3dVisible = null;
    }
    const vis = visible ? 'visible' : 'none';
    if (radar3dVisible !== vis) {
      m3.setLayoutProperty('ogn-radar-raster', 'visibility', vis);
      radar3dVisible = vis;
    }
  } catch (_) {}
}
export async function fetchRainViewerManifest() {
  try {
    const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
    if (!res.ok) return;
    const data = await res.json();
    if (typeof data?.host === 'string' && data.host) radarHost = data.host;
    const past = data?.radar?.past;
    const latest = Array.isArray(past) && past.length ? past[past.length - 1] : null;
    if (!latest?.path || latest.path === radarFramePath) return;
    radarFramePath = latest.path;
    radarFrameTimeMs = Number(latest.time) * 1000 || null;
    const url = radarTileTemplate();
    if (url) radarLayer.setUrl(url);
    syncRadar3D();
    ctx.refreshWindAloftChipImagery();
  } catch (_) {}
}

export function initOverlays(c) {
  ctx = c;
  setInterval(refreshClouds, 60000);
  probeCloudTileChange();
  fetchRainViewerManifest();
  setInterval(fetchRainViewerManifest, 600000);
}
