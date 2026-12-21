// Wind aloft: the wind chip (readings, drag position, collapse), its launcher and
// the wind-aloft map layer/grid aggregation. Extracted from app.js Dec 21 2026.
// Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

function windAloftSoundingKeyForView() {
  const c = ctx.map().getCenter();
  return ctx.soundingPointKey(c.lat, c.lng, ctx.windAloftLastPointRadius);
}
function windAloftSpoke(lat, lon, bearingDeg, km) {
  const rad = bearingDeg * Math.PI / 180;
  const cosLat = Math.max(0.01, Math.cos(lat * Math.PI / 180));
  const dLat = (km / 111.32) * Math.cos(rad);
  const dLon = (km / (111.32 * cosLat)) * Math.sin(rad);
  return [Math.max(-85, Math.min(85, lat + dLat)), ctx.thermalNormLon(lon + dLon)];
}
async function windAloftTerrainForPoint(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { radiusKm: 10, mountainous: null, reliefM: null };
  }
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = ctx.windAloftTerrainCache().get(key);
  if (cached) return cached;
  const points = [[lat, lon]];
  for (let i = 0; i < 8; i++) {
    points.push(windAloftSpoke(lat, lon, i * 45, ctx.WIND_TERRAIN_SAMPLE_KM()));
  }
  const elevations = await Promise.all(points.map(p => ctx.aglGroundElevationAsync(p[1], p[0])));
  const valid = elevations.filter(v => Number.isFinite(v));
  const reliefM = valid.length ? Math.max(...valid) - Math.min(...valid) : null;
  const mountainous = reliefM === null ? null : reliefM >= ctx.WIND_LOCAL_RELIEF_M();
  const result = { radiusKm: mountainous === false ? 25 : 10, mountainous, reliefM };
  // An unknown result is retryable: DEM tiles may still be loading. Only a
  // definite classification is cached, so a later refresh can widen flat land.
  if (mountainous !== null) {
    if (ctx.windAloftTerrainCache().size > 256) ctx.windAloftTerrainCache().clear();
    ctx.windAloftTerrainCache().set(key, result);
  }
  return result;
}
function windAloftCircleRing(lat, lon, radiusKm, steps = 48) {
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const p = windAloftSpoke(lat, lon, i * 360 / steps, radiusKm);
    ring.push([p[1], p[0]]);
  }
  return ring;
}
function windAloftBoundsArea(bounds) {
  const s = bounds.getSouth(), n = bounds.getNorth(), w = bounds.getWest(), e = bounds.getEast();
  const spanLat = Math.max(0, n - s);
  const spanLon = (e - w) >= 360 ? 360 : ((e - w + 360) % 360);
  return spanLat * spanLon;
}
function windAloftBoundsContainsPoint(bounds, lat, lon) {
  if (!bounds || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const latOk = lat >= bounds.south && lat <= bounds.north;
  if (!latOk) return false;
  const w = bounds.west, e = bounds.east;
  const nlon = ctx.thermalNormLon(lon);
  if (w <= e) return nlon >= w && nlon <= e;
  return nlon >= w || nlon <= e;
}
function windAloftHasCenterCell() {
  const zoom = ctx.map().getZoom();
  if (zoom < 9) return false;
  const center = ctx.map().getCenter();
  const lat = center.lat, lon = center.lng;
  const cells = Array.isArray(ctx.windAloftGridData?.cells) ? ctx.windAloftGridData.cells : [];
  const inCell = cells.some(cell =>
    cell &&
    Number.isFinite(cell.south) && Number.isFinite(cell.west) &&
    Number.isFinite(cell.north) && Number.isFinite(cell.east) &&
    windAloftBoundsContainsPoint(cell, lat, lon)
  );
  if (inCell) return true;
  // At local zoom, allow on-demand point sounding even when grid has no cell.
  return zoom >= 11;
}
function windAloftBoundsIntersects(a, b) {
  const latOk = a.south < b.north && a.north > b.south;
  if (!latOk) return false;
  const aWrap = a.west > a.east;
  const bWrap = b.west > b.east;
  if (!aWrap && !bWrap) return a.west < b.east && a.east > b.west;
  if (aWrap && !bWrap) return b.west <= a.east || b.east >= a.west;
  if (!aWrap && bWrap) return a.west <= b.east || a.east >= b.west;
  return true;
}
async function fetchWindAloftGrid(force = false) {
  if (!force && ctx.windAloftGridData && Date.now() - ctx.windAloftGridFetchAt < 5 * 60 * 1000) return;
  // Share one in-flight request so overlayadd and the first render cannot race
  // ahead of the grid fetch and leave the availability regions blank.
  if (ctx.windAloftGridPromise) return ctx.windAloftGridPromise;
  ctx.windAloftGridPending = true;
  ctx.windAloftGridPromise = (async () => {
    try {
      const res = await ctx.proxyFetch('ogn-proxy.php?sounding_grid=1', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      ctx.windAloftGridData = data && Array.isArray(data.cells) ? data : { cells: [] };
      ctx.windAloftGridFetchAt = Date.now();
    } catch (e) {
      if (!ctx.windAloftGridData) ctx.windAloftGridData = { cells: [] };
    }
  })();
  try {
    await ctx.windAloftGridPromise;
  } finally {
    ctx.windAloftGridPending = false;
    ctx.windAloftGridPromise = null;
  }
}
function windAloftGridStepForZoom(zoom) {
  const z = Number(zoom);
  if (!Number.isFinite(z)) return 0.5;
  if (z <= 6) return 2;
  if (z <= 8) return 1;
  return 0.5;
}
function windAloftAggregateCells(cells, step) {
  const groups = new Map();
  for (const cell of cells) {
    if (!cell || !Number.isFinite(cell.south) || !Number.isFinite(cell.west) || !Number.isFinite(cell.north) || !Number.isFinite(cell.east)) continue;
    const southIdx = Math.floor(Math.min(cell.south, cell.north) / step);
    const westIdx = Math.floor(cell.west / step);
    const key = `${southIdx}|${westIdx}`;
    let group = groups.get(key);
    if (!group) {
      const south = Math.max(-90, southIdx * step);
      const west = Math.max(-180, westIdx * step);
      group = {
        south, west, north: Math.min(90, south + step), east: Math.min(180, west + step),
        bands: [], _latSum: 0, _lonSum: 0, _count: 0
      };
      groups.set(key, group);
    }
    if (Array.isArray(cell.bands)) group.bands.push(...cell.bands);
    group._latSum += (cell.south + cell.north) / 2;
    group._lonSum += (cell.west + cell.east) / 2;
    group._count += 1;
  }
  return [...groups.values()].map(group => {
    // Jump links should target the actual data cells, not the centre of the
    // snapped display rectangle (which can be mostly empty at low zoom).
    const center = group._count
      ? { lat: group._latSum / group._count, lon: group._lonSum / group._count }
      : { lat: (group.south + group.north) / 2, lon: (group.west + group.east) / 2 };
    delete group._latSum;
    delete group._lonSum;
    delete group._count;
    return { ...group, center };
  });
}
function windAloftCellStyle(cell, step = 0.5) {
  const bands = Array.isArray(cell?.bands) ? cell.bands : [];
  const lowOnly = bands.length > 0 && bands.every(b => b.confidence === 'low');
  const lineWidth = step >= 2 ? 2.2 : step === 1 ? 1.8 : 1.2;
  const lineOpacity = step >= 2 ? 0.75 : step === 1 ? 0.65 : 0.5;
  return lowOnly
    ? { color: '#d97706', weight: 1, opacity: 0.45, fillColor: '#d97706', fillOpacity: 0.045, dashArray: '4 4', lineWidth, lineOpacity }
    : { color: '#38bdf8', weight: 1, opacity: 0.35, fillColor: '#38bdf8', fillOpacity: 0.05, lineWidth, lineOpacity };
}
function windAloftChipActionsHtml() {
  const expanded = ctx.windAloftChipInfoOpen ? 'true' : 'false';
  return `<span class="wind-aloft-chip-actions">` +
    `<button type="button" class="wind-aloft-chip-info-btn${ctx.windAloftChipInfoOpen ? ' active' : ''}" data-chip-action="info" aria-expanded="${expanded}" aria-label="About these wind aloft estimates" title="About these estimates">${ctx.CHIP_INFO_ICON()}</button>` +
    `<button type="button" class="wind-aloft-chip-collapse" data-chip-action="collapse" aria-label="Collapse wind aloft chip" title="Collapse">${ctx.CHIP_COLLAPSE_ICON_DOWN()}</button>` +
    `</span>`;
}
function windAloftChipIconHtml() {
  return `<span class="wind-aloft-chip-title-icon">${ctx.WIND_ALOFT_ICON()}</span>`;
}
function windAloftBuildSurfaceHtml(surface) {
  if (!surface) return '';
  const bits = [];
  const station = typeof surface.station === 'string' && surface.station ? surface.station : '';
  const stationId = String(surface?.station_id || '').trim().toLowerCase();
  const stationLat = Number(surface?.station_lat);
  const stationLon = Number(surface?.station_lon);
  const stationAttrs = `data-station-id="${ctx.esc(stationId)}"` +
    (Number.isFinite(stationLat) ? ` data-station-lat="${ctx.esc(stationLat.toFixed(6))}"` : '') +
    (Number.isFinite(stationLon) ? ` data-station-lon="${ctx.esc(stationLon.toFixed(6))}"` : '');
  if (station) {
    bits.push(stationId && /^[a-z0-9]+$/.test(stationId)
      ? `<button type="button" class="wind-aloft-chip-station" ${stationAttrs} title="Select station on tracker">${ctx.esc(station)}</button>`
      : `<span class="wind-aloft-chip-station">${ctx.esc(station)}</span>`);
  }
  const distance = ctx.fmtDistanceKm(surface.distance_km);
  if (distance) bits.push(distance);
  const temp = ctx.fmtTemp(surface.temp_c);
  if (temp) bits.push(temp);
  if (Number.isFinite(surface.humidity_pct) && surface.humidity_pct > 1 && surface.humidity_pct <= 100) {
    bits.push(`${Math.round(surface.humidity_pct)}% RH`);
  }
  if (Number.isFinite(surface.wind_dir) && Number.isFinite(surface.wind_kmh)) {
    const spd = ctx.fmtWindSpeed(surface.wind_kmh);
    if (spd) bits.push(`${ctx.soundingWindArrow(surface.wind_dir)} ${Math.round(surface.wind_dir)}° ${spd}`);
  }
  return bits.length ? `<div class="wind-aloft-chip-surface">${bits.join(' · ')}</div>` : '';
}
function windAloftBuildInfoHtml(data, surface, wide = false) {
  const notes = [
    ctx.SOUNDING_WIND_TIP(),
    ctx.SOUNDING_CEILING_TIP(),
    ctx.SOUNDING_CLOUD_TIP(),
    '"low" means the estimate comes from a single aircraft with sparse turns and no independent cross-check; treat the direction and speed as rough guidance only. Low rows are dashed and marked "low".',
    'Radar/Clouds times in the chip are approximate imagery update times, not observation times.',
    'Estimates only — not a forecast. The chip refreshes every 5 minutes while Wind Aloft is on.'
  ];
  if (wide) {
    notes.push('Links jump to an area with recent wind evidence at zoom 9; shaded regions are coarse availability, not exact flight paths.');
  } else {
    const radiusKm = Number.isFinite(data?.radius_km) ? data.radius_km : ctx.windAloftLastPointRadius;
    if (Number.isFinite(radiusKm)) {
      notes.push(`Wind rows use only turn and climb samples within ${Math.round(radiusKm)} km of the map centre. Mountain terrain uses 10 km, flat terrain 25 km; shaded boxes are coarse availability only.`);
    }
    if (!surface) notes.push('No recent station weather in view for cloud base.');
  }
  return `<div class="wind-aloft-chip-info"${ctx.windAloftChipInfoOpen ? '' : ' hidden'}>` +
    `<strong>About these estimates</strong>${notes.map(note => `<p>${ctx.esc(note)}</p>`).join('')}</div>`;
}
function windAloftBuildReadingsHtml(data, reason) {
  const layers = Array.isArray(data?.layers) ? data.layers : [];
  const hasSounding = !!data && data.available !== false;
  const headBits = [];
  if (hasSounding && Number.isFinite(data.thermal_ceiling_m)) {
    headBits.push(`Thermal top ≈ ${ctx.fmtAltValue(data.thermal_ceiling_m)}`);
  }
  const surface = hasSounding ? data.surface || null : null;
  const cloudAgl = surface && Number.isFinite(surface.lcl_agl_m) ? ctx.fmtAltValue(surface.lcl_agl_m) : null;
  const cloudMsl = surface && Number.isFinite(surface.lcl_msl_m) ? ctx.fmtAltValue(surface.lcl_msl_m) : null;
  if (cloudAgl || cloudMsl) {
    const detail = cloudAgl && cloudMsl
      ? `${cloudAgl} AGL / ${cloudMsl} MSL`
      : cloudAgl ? `${cloudAgl} AGL` : `${cloudMsl} MSL`;
    headBits.push(`Cu base ≈ ${detail}`);
  }
  const head = headBits.length ? `<div class="wind-aloft-chip-meta">${ctx.esc(headBits.join(' · '))}</div>` : '';
  const radiusKm = Number.isFinite(data?.radius_km) ? data.radius_km : ctx.windAloftLastPointRadius;
  const scope = hasSounding && Number.isFinite(radiusKm)
    ? `last hour (${ctx.useImperialDistanceUnits() ? ctx.fmtDistanceKm(radiusKm) : `${Math.round(radiusKm)} km`})`
    : 'last hour';
  const winEndSec = Number.isFinite(data?.window_end) ? data.window_end : (ctx.windAloftAtSec > 0 ? ctx.windAloftAtSec : 0);
  const winLabel = winEndSec > 0
    ? new Date(winEndSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : 'latest';
  const nowSec = Math.floor((typeof ctx.serverNow === 'function' ? ctx.serverNow() : Date.now()) / 1000);
  const canStepBack = (ctx.windAloftAtSec === 0 || ctx.windAloftAtSec > nowSec - 3600) && ctx.windPrevSliceAvail !== false;
  const canStepFwd = ctx.windAloftAtSec > 0;
  const timeCtl = (canStepBack || canStepFwd)
    ? `<span class="wind-aloft-chip-time">${canStepBack ? '<button type="button" data-chip-action="wind-time-back" title="Earlier window (15 min steps)" aria-label="Earlier wind window">‹</button>' : ''}<span>${ctx.esc(winLabel)}</span>${canStepFwd ? '<button type="button" data-chip-action="wind-time-now" title="Latest window" aria-label="Latest wind window">›</button>' : ''}</span>`
    : '';
  const shell = `<div class="wind-aloft-chip-title"><span>${windAloftChipIconHtml()}Wind aloft <span>${ctx.esc(scope)}</span></span>${timeCtl}${windAloftChipActionsHtml()}</div>` +
    `${head}${windAloftBuildSurfaceHtml(surface)}`;
  const info = windAloftBuildInfoHtml(data, surface, false);
  if (!hasSounding || !layers.length) {
    const msg = reason || data?.reason || 'No wind aloft data for this area yet.';
    return `${shell}${ctx.windAloftOwmHtml()}<div class="wind-aloft-chip-empty">${ctx.esc(msg)}</div>${info}`;
  }
  const rows = layers.map(l => {
    const low = l.confidence === 'low' || l.single_aircraft === true;
    const arrow = Number.isFinite(l.dir_deg) ? ctx.soundingWindArrow(l.dir_deg) : '·';
    const dir = Number.isFinite(l.dir_deg) ? `${Math.round(l.dir_deg)}°` : '—';
    const spd = Number.isFinite(l.spd_kmh) ? ctx.fmtWindSpeed(l.spd_kmh) : '—';
    const alt = Number.isFinite(l.alt_m) ? ctx.fmtAltCompact(l.alt_m) : '—';
    const aircraft = Math.max(0, Math.round(l.aircraft || 0));
    const samples = Math.max(0, Math.round(l.samples || 0));
    const q = low
      ? `<span class="wind-aloft-low">low · ${aircraft}ac</span>`
      : `${aircraft}ac · ${samples}t`;
    return `<div class="wind-aloft-row${low ? ' low' : ''}">` +
      `<span class="wind-aloft-alt">${ctx.esc(alt)}</span>` +
      `<span class="wind-aloft-arrow" aria-hidden="true">${ctx.esc(arrow)}</span>` +
      `<span class="wind-aloft-dir">${ctx.esc(dir)}</span>` +
      `<span class="wind-aloft-spd">${ctx.esc(spd)}</span>` +
      `<span class="wind-aloft-q">${q}</span></div>`;
  }).join('');
  return `${shell}${ctx.windAloftOwmHtml()}<div class="wind-aloft-chip-meta">Wind sounding:</div><div class="wind-aloft-rows">${rows}</div>${info}`;
}
function syncWindAloftChipLauncher(show) {
  const container = ctx.windAloftChipLauncherControl()?.getContainer?.();
  if (container) container.hidden = !show;
}
function applyWindAloftChipPosition(el, pos) {
  const wrap = ctx.windAloftChipMapWrap();
  if (!wrap || !pos) return;
  const maxLeft = Math.max(4, wrap.clientWidth - el.offsetWidth - 4);
  const maxTop = Math.max(4, wrap.clientHeight - el.offsetHeight - 4);
  ctx.windAloftChipPos = {
    left: Math.min(maxLeft, Math.max(4, Number(pos.left) || 0)),
    top: Math.min(maxTop, Math.max(4, Number(pos.top) || 0))
  };
  el.style.left = `${ctx.windAloftChipPos.left}px`;
  el.style.top = `${ctx.windAloftChipPos.top}px`;
  el.style.transform = 'none';
}
function persistWindAloftChipPosition() {
  if (!ctx.windAloftChipPos) return;
  try {
    localStorage.setItem(ctx.WIND_CHIP_POS_STORAGE_KEY(), JSON.stringify(ctx.windAloftChipPos));
  } catch (e) {}
}
function wrapWindAloftChipScroll(el) {
  let infoBtn = el.querySelector('.wind-aloft-chip-info-btn');
  if (infoBtn) infoBtn.remove();
  let scroller = el.querySelector(':scope > .wind-aloft-chip-scroll');
  if (!scroller) {
    scroller = document.createElement('div');
    scroller.className = 'wind-aloft-chip-scroll';
  }
  let footer = el.querySelector(':scope > .wind-aloft-chip-footer');
  if (!footer) {
    footer = document.createElement('div');
    footer.className = 'wind-aloft-chip-footer';
  }
  while (el.firstChild && el.firstChild !== scroller && el.firstChild !== footer && el.firstChild !== infoBtn) {
    scroller.appendChild(el.firstChild);
  }
  if (!scroller.parentNode) el.appendChild(scroller);
  if (infoBtn) footer.replaceChildren(infoBtn);
  if (!footer.parentNode) el.appendChild(footer);
}
function setWindAloftChipCollapsed(collapsed) {
  ctx.windAloftChipCollapsed = !!collapsed;
  try {
    localStorage.setItem('ogn_wind_aloft_chip_collapsed', ctx.windAloftChipCollapsed ? '1' : '0');
  } catch (e) {}
  const el = ensureWindAloftChip();
  if (el) el.hidden = ctx.windAloftChipCollapsed || !ctx.windAloftOverlayEnabled();
  syncWindAloftChipLauncher(ctx.windAloftChipCollapsed && ctx.windAloftOverlayEnabled());
  if (!ctx.windAloftChipCollapsed && ctx.windAloftOverlayEnabled()) {
    updateWindAloftChip(null, ctx.windAloftChipLastData);
  }
}
function ensureWindAloftChip() {
  let el = document.getElementById('windAloftChip');
  if (!el) {
    const wrap = ctx.$('mapWrap');
    if (!wrap) return null;
    el = document.createElement('div');
    el.id = 'windAloftChip';
    el.className = 'wind-aloft-chip';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Wind aloft readings and region links');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;
    wrap.appendChild(el);
  }
  if (!ctx.windAloftChipEventsBound) {
    el.addEventListener('click', event => {
      const stationBtn = event.target.closest?.('.wind-aloft-chip-station[data-station-id]');
      if (stationBtn && el.contains(stationBtn)) {
        event.preventDefault();
        event.stopPropagation();
        ctx.selectAircraftFromList(stationBtn.dataset.stationId, true, ctx.windAloftChipStationFallback(stationBtn));
        return;
      }
      const btn = event.target.closest?.('[data-chip-action]');
      if (!btn || !el.contains(btn)) return;
      if (btn.dataset.chipAction === 'wind-time-back' || btn.dataset.chipAction === 'wind-time-now') {
        const nowSec = Math.floor((typeof ctx.serverNow === 'function' ? ctx.serverNow() : Date.now()) / 1000);
        if (btn.dataset.chipAction === 'wind-time-now') {
          ctx.windAloftAtSec = 0;
        } else {
          const cur = ctx.windAloftAtSec > 0 ? ctx.windAloftAtSec : nowSec;
          ctx.windAloftAtSec = Math.max(nowSec - 3600, cur - 900);
        }
        ctx.windPrevSliceAvail = null;
        ctx.windPrevSliceKey = '';
        ctx.lastSoundingData = null;
        if (typeof updateWindAloftLayer === 'function') updateWindAloftLayer();
        return;
      }
      if (btn.dataset.chipAction === 'info') {
        ctx.windAloftChipInfoOpen = !ctx.windAloftChipInfoOpen;
        const info = el.querySelector('.wind-aloft-chip-info');
        if (info) info.hidden = !ctx.windAloftChipInfoOpen;
        btn.classList.toggle('active', ctx.windAloftChipInfoOpen);
        btn.setAttribute('aria-expanded', String(ctx.windAloftChipInfoOpen));
        if (ctx.windAloftChipPos) applyWindAloftChipPosition(el, ctx.windAloftChipPos);
      } else if (btn.dataset.chipAction === 'wind-wx') {
        ctx.windAloftWxOpen = !ctx.windAloftWxOpen;
        const body = el.querySelector('.wind-aloft-wx-body');
        if (body) body.hidden = !ctx.windAloftWxOpen;
        btn.classList.toggle('collapsed', !ctx.windAloftWxOpen);
        btn.setAttribute('aria-expanded', String(ctx.windAloftWxOpen));
        if (ctx.windAloftChipPos) applyWindAloftChipPosition(el, ctx.windAloftChipPos);
      } else if (btn.dataset.chipAction === 'collapse') {
        setWindAloftChipCollapsed(true);
      }
    });
    // Drag from anywhere on the chip — including the readings area when it
    // isn't actually scrolling. Only controls and open info keep their own gestures.
    el.addEventListener('pointerdown', event => {
      if (!el.contains(event.target)) return;
      if (event.target.closest?.('button,a,[data-chip-action],.wind-aloft-chip-info')) return;
      const scroller = event.target.closest?.('.wind-aloft-chip-scroll');
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const wrap = ctx.windAloftChipMapWrap();
      if (!wrap) return;
      event.preventDefault();
      event.stopPropagation();
      const wrapRect = wrap.getBoundingClientRect();
      const chipRect = el.getBoundingClientRect();
      ctx.windAloftChipDrag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: chipRect.left - wrapRect.left,
        startTop: chipRect.top - wrapRect.top,
        width: chipRect.width,
        height: chipRect.height,
        handle: el
      };
      try { el.setPointerCapture(event.pointerId); } catch (e) {}
    });
    el.addEventListener('pointermove', event => {
      const drag = ctx.windAloftChipDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const wrap = ctx.windAloftChipMapWrap();
      if (!wrap) return;
      const maxLeft = Math.max(4, wrap.clientWidth - drag.width - 4);
      const maxTop = Math.max(4, wrap.clientHeight - drag.height - 4);
      ctx.windAloftChipPos = {
        left: Math.min(maxLeft, Math.max(4, drag.startLeft + event.clientX - drag.startX)),
        top: Math.min(maxTop, Math.max(4, drag.startTop + event.clientY - drag.startY))
      };
      el.style.left = `${ctx.windAloftChipPos.left}px`;
      el.style.top = `${ctx.windAloftChipPos.top}px`;
      el.style.transform = 'none';
    });
    const stopChipDrag = event => {
      const drag = ctx.windAloftChipDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      try { drag.handle.releasePointerCapture(event.pointerId); } catch (e) {}
      ctx.windAloftChipDrag = null;
      persistWindAloftChipPosition();
    };
    window.addEventListener('pointerup', stopChipDrag);
    window.addEventListener('pointercancel', stopChipDrag);
    el.addEventListener('lostpointercapture', stopChipDrag);
    // Keep wheel/touch gestures wholly inside the chip. Even when the readings
    // fit, scrolling here must never chain to the page or open the aircraft list
    // on compact layouts.
    el.addEventListener('wheel', event => {
      event.preventDefault();
      event.stopPropagation();
      const scroller = el.querySelector('.wind-aloft-chip-scroll') || el;
      if (scroller.scrollHeight <= scroller.clientHeight + 1) return;
      const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollTop += event.deltaY * step;
    }, { passive: false });
    let chipTouchY = 0;
    el.addEventListener('touchstart', event => {
      if (event.target.closest?.('.wind-aloft-chip-title')) return;
      chipTouchY = event.touches[0]?.clientY ?? 0;
    }, { passive: true });
    el.addEventListener('touchmove', event => {
      event.preventDefault();
      event.stopPropagation();
      if (event.target.closest?.('.wind-aloft-chip-title')) return;
      const scroller = el.querySelector('.wind-aloft-chip-scroll') || el;
      if (scroller.scrollHeight <= scroller.clientHeight + 1) return;
      const y = event.touches[0]?.clientY ?? chipTouchY;
      scroller.scrollTop += chipTouchY - y;
      chipTouchY = y;
    }, { passive: false });
    window.addEventListener('resize', () => {
      const chip = document.getElementById('windAloftChip');
      if (chip && !chip.hidden && ctx.windAloftChipPos) applyWindAloftChipPosition(chip, ctx.windAloftChipPos);
    });
    ctx.windAloftChipEventsBound = true;
  }
  return el;
}
function updateWindAloftChip(regions = null, data = undefined) {
  const el = ensureWindAloftChip();
  if (!el) return;
  if (!ctx.windAloftOverlayEnabled()) {
    el.hidden = true;
    syncWindAloftChipLauncher(false);
    return;
  }
  if (data !== undefined) ctx.windAloftChipLastData = data;
  if (ctx.windAloftChipCollapsed) {
    el.hidden = true;
    syncWindAloftChipLauncher(true);
    return;
  }
  syncWindAloftChipLauncher(false);
  const bounds = ctx.map().getBounds();
  const zoomedIn = windAloftHasCenterCell();
  // Once we are in a region, show its readings instead of jump links/hints.
  if (zoomedIn) {
    el.classList.add('has-readings');
    el.setAttribute('aria-label', 'Wind aloft readings');
    ctx.fetchOwmWeather();
    ctx.probeWindPrevSlice();
    el.innerHTML = windAloftBuildReadingsHtml(data, data?.reason || null);
    wrapWindAloftChipScroll(el);
    el.hidden = false;
    if (ctx.windAloftChipPos) applyWindAloftChipPosition(el, ctx.windAloftChipPos);
    return;
  }
  el.classList.remove('has-readings');
  el.setAttribute('aria-label', 'Wind aloft region links');
  let list = regions;
  if (!Array.isArray(list)) {
    const view = { south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() };
    const cells = Array.isArray(ctx.windAloftGridData?.cells) ? ctx.windAloftGridData.cells : [];
    list = windAloftAggregateCells(cells.filter(cell => cell && windAloftBoundsIntersects(view, cell)), windAloftGridStepForZoom(ctx.map().getZoom()));
  }
  if (!list.length) { el.hidden = true; el.innerHTML = ''; return; }
  const links = list.map(region => {
    const label = ctx.windAloftRegionLabel(region);
    const href = ctx.windAloftRegionHash(region);
    return `<a class="wind-aloft-chip-link" href="${ctx.esc(href)}" title="Jump to ${ctx.esc(label)} at zoom 9">${ctx.esc(label)} ↗</a>`;
  }).join('');
  el.innerHTML = `<div class="wind-aloft-chip-title"><span>${windAloftChipIconHtml()}Wind aloft · ${list.length} region${list.length === 1 ? '' : 's'} <span>zoom in for readings</span></span>${windAloftChipActionsHtml()}</div>` +
    `<div class="wind-aloft-chip-links">${links}</div>${ctx.windAloftImageryHtml()}${windAloftBuildInfoHtml(null, null, true)}`;
  wrapWindAloftChipScroll(el);
  el.hidden = false;
  if (ctx.windAloftChipPos) applyWindAloftChipPosition(el, ctx.windAloftChipPos);
}
async function updateWindAloftLayer(force = false) {
  if (!ctx.windAloftOverlayEnabled()) return;
  await fetchWindAloftGrid(force);
  const bounds = ctx.map().getBounds();
  const zoomedIn = windAloftHasCenterCell();
  const view = { south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() };

  // Local readings are anchored at the map centre. Terrain relief picks the
  // radius: 10 km in mountains, 25 km in flat land, 10 km if DEM is missing.
  let point = null;
  let skey = '';
  if (zoomedIn) {
    point = ctx.map().getCenter();
    const terrain = await windAloftTerrainForPoint(point.lat, point.lng);
    ctx.windAloftLastPointRadius = terrain.radiusKm;
    skey = ctx.soundingPointKey(point.lat, point.lng, ctx.windAloftLastPointRadius);
  }
  const key = [view.south.toFixed(2), view.west.toFixed(2), view.north.toFixed(2), view.east.toFixed(2), Math.round(ctx.map().getZoom()), ctx.windAloftGridData?.generated_at || 0, skey].join('|');
  const detailStale = zoomedIn && !ctx.soundingDataIsFresh(ctx.lastSoundingData, skey, 5 * 60 * 1000);
  if (!force && !detailStale && key === ctx.windAloftRenderKey) { ctx.sync3DWindAloft(); return; }
  ctx.windAloftRenderKey = key;

  ctx.windAloftLayer().clearLayers();
  const features = [];
  const cells = Array.isArray(ctx.windAloftGridData?.cells) ? ctx.windAloftGridData.cells : [];
  const step = windAloftGridStepForZoom(ctx.map().getZoom());
  const visibleCells = cells.filter(cell => cell &&
    Number.isFinite(cell.south) && Number.isFinite(cell.west) && Number.isFinite(cell.north) && Number.isFinite(cell.east) &&
    windAloftBoundsIntersects(view, cell));
  const regions = windAloftAggregateCells(visibleCells, step);
  // At local zoom the chip waits for the detailed sounding so it can show
  // readings instead of jump links/hints.
  if (!zoomedIn) updateWindAloftChip(regions);
  // Coarse grid boxes stay as a faint availability cue only. The local reading
  // itself is drawn as a circle below, not painted across the whole box.
  if (regions.length) {
    for (const region of regions) {
      if (!windAloftBoundsIntersects(view, region)) continue;
      const c = region;
      const style = windAloftCellStyle(c, step);
      if (zoomedIn) {
        // The grid is only a coarse availability cue once a local point
        // reading is shown; keep it visually behind the circle.
        style.opacity *= 0.5;
        style.fillOpacity *= 0.5;
        style.lineOpacity *= 0.5;
      }
      const rectBounds = [[c.south, c.west], [c.north, c.east]];
      L.rectangle(rectBounds, { ...style, interactive: false }).addTo(ctx.windAloftLayer());
      L.rectangle(rectBounds, {
        color: style.color, weight: style.lineWidth, opacity: style.lineOpacity,
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: ctx.windAloftOutlinePaneName()
      }).addTo(ctx.windAloftLayer());
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [[[c.west,c.south],[c.east,c.south],[c.east,c.north],[c.west,c.north],[c.west,c.south]]] },
        properties: {
          fillColor: style.fillColor, fillOpacity: style.fillOpacity,
          lineColor: style.color, lineWidth: style.lineWidth, lineOpacity: style.lineOpacity
        }
      });
    }
  }

  const drawGridCircles = ctx.map().getZoom() >= 11;
  if (drawGridCircles) {
    for (const cell of visibleCells) {
      const bands = Array.isArray(cell?.bands) ? cell.bands : [];
      if (!bands.length) continue;
      const lat = (Number(cell.south) + Number(cell.north)) / 2;
      const lon = (Number(cell.west) + Number(cell.east)) / 2;
      const radiusKm = 20;
      const lowOnly = bands.every(b => b?.confidence === 'low' || b?.single_aircraft === true);
      const style = lowOnly
        ? { color: '#d97706', weight: 1.1, opacity: 0.5, fillColor: '#d97706', fillOpacity: 0.05, dashArray: '5 4' }
        : { color: '#38bdf8', weight: 1.1, opacity: 0.42, fillColor: '#38bdf8', fillOpacity: 0.06 };
      L.circle([lat, lon], { radius: radiusKm * 1000, ...style, interactive: false }).addTo(ctx.windAloftLayer());
      L.circle([lat, lon], {
        radius: radiusKm * 1000,
        color: style.color, weight: Math.max(2, style.weight || 1.1), opacity: Math.max(0.55, style.opacity || 0.4),
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: ctx.windAloftOutlinePaneName()
      }).addTo(ctx.windAloftLayer());
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [windAloftCircleRing(lat, lon, radiusKm)] },
        properties: { fillColor: style.fillColor, fillOpacity: Math.max(style.fillOpacity, 0.08), lineColor: style.color }
      });
    }
  }

  if (zoomedIn) {
    const params = ctx.soundingPointParams(point.lat, point.lng, ctx.windAloftLastPointRadius);
    let data = detailStale ? null : ctx.lastSoundingData;
    if (!data) {
      try {
        const res = await ctx.proxyFetch(`ogn-proxy.php?${params}`, { cache: 'no-store' });
        if (res.ok) {
          data = await res.json();
          ctx.lastSoundingData = { ...data, _key: skey };
          ctx.refreshOpenSoundingPopups();
        }
      } catch (e) {}
    }
    const drawGridCircles = ctx.map().getZoom() >= 11;
    let chipData = data || { available: false, reason: 'Could not load wind aloft right now.', layers: [] };
    if ((!chipData?.available || !Array.isArray(chipData.layers) || !chipData.layers.length)) {
      const centerCell = visibleCells.find(c => windAloftBoundsContainsPoint(c, point.lat, point.lng));
      const bands = Array.isArray(centerCell?.bands) ? centerCell.bands : [];
      if (bands.length) {
        chipData = {
          ...chipData,
          available: true,
          reason: null,
          radius_km: 20,
          layers: bands.map(b => ({ ...b }))
        };
      }
    }
    updateWindAloftChip(regions, chipData);

    const circleData = (data?.available && Array.isArray(data.layers) && data.layers.length) ? data : chipData;
    if (!drawGridCircles && circleData?.available && Array.isArray(circleData.layers) && circleData.layers.length) {
      const lat = Number.isFinite(circleData.center_lat) ? circleData.center_lat : point.lat;
      const lon = Number.isFinite(circleData.center_lon) ? circleData.center_lon : point.lng;
      const radiusKm = Number.isFinite(circleData.radius_km) ? circleData.radius_km : ctx.windAloftLastPointRadius;
      const lowOnly = circleData.layers.every(l => l.confidence === 'low' || l.single_aircraft === true);
      const style = lowOnly
        ? { color: '#d97706', weight: 1.2, opacity: 0.55, fillColor: '#d97706', fillOpacity: 0.06, dashArray: '5 4' }
        : { color: '#38bdf8', weight: 1.2, opacity: 0.45, fillColor: '#38bdf8', fillOpacity: 0.07 };
      L.circle([lat, lon], {
        radius: radiusKm * 1000, ...style, interactive: false
      }).addTo(ctx.windAloftLayer());
      L.circle([lat, lon], {
        radius: radiusKm * 1000,
        color: style.color, weight: Math.max(2, style.lineWidth || 1.2), opacity: Math.max(0.6, style.opacity || 0.4),
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: ctx.windAloftOutlinePaneName()
      }).addTo(ctx.windAloftLayer());
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [windAloftCircleRing(lat, lon, radiusKm)] },
        properties: { fillColor: style.fillColor, fillOpacity: Math.max(style.fillOpacity, 0.08), lineColor: style.color }
      });
    }
  }

  window._windAloft3DGeoJSON = { type: 'FeatureCollection', features };
  ctx.sync3DWindAloft();
}
function maybeRefreshWindAloft() {
  if (!ctx.windAloftOverlayEnabled() || document.hidden || ctx.replayActive()) return;
  if (!ctx.windAloftGridFetchAt || Date.now() - ctx.windAloftGridFetchAt >= 5 * 60 * 1000) {
    fetchWindAloftGrid(true).then(() => updateWindAloftLayer(true));
    return;
  }
  // The chip's detailed sounding has its own 5-minute clock, independent of
  // the coarse grid refresh, so an open local view keeps its readings current.
  const bounds = ctx.map().getBounds();
  if (windAloftHasCenterCell() &&
      !ctx.soundingDataIsFresh(ctx.lastSoundingData, windAloftSoundingKeyForView(), 5 * 60 * 1000)) {
    updateWindAloftLayer();
  }
}

export function initWindAloft(c) {
  ctx = c;
}

export { windAloftSoundingKeyForView, windAloftSpoke, windAloftTerrainForPoint, windAloftCircleRing, windAloftBoundsArea, windAloftBoundsContainsPoint, windAloftHasCenterCell, windAloftBoundsIntersects, fetchWindAloftGrid, windAloftGridStepForZoom, windAloftAggregateCells, windAloftCellStyle, windAloftChipActionsHtml, windAloftChipIconHtml, windAloftBuildSurfaceHtml, windAloftBuildInfoHtml, windAloftBuildReadingsHtml, syncWindAloftChipLauncher, applyWindAloftChipPosition, persistWindAloftChipPosition, wrapWindAloftChipScroll, setWindAloftChipCollapsed, ensureWindAloftChip, updateWindAloftChip, updateWindAloftLayer, maybeRefreshWindAloft };
