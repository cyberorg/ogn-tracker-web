// 2D marker labels: collision grid and declutter pass. Extracted from app.js
// Dec 21 2026. initMarkers(ctx) receives getters for the live map/marker state;
// the label state is exported back into app.js for the rest of the app (and
// the eval-based G bridge, which resolves imported bindings by name).

const $ = id => document.getElementById(id);

let ctx = null;

export const LABEL_GRID_PX = 120;
export let labelRafId = null;
export let labelForceUpdate = false;
export let lastLabelKey = '';
export let labelRectCacheKey = '';
export const labelRectCache = new Map();

export function initMarkers(c) {
  ctx = c;
}

function markerRectsOverlap(a, b, pad = 0) {
  return !(a.right + pad < b.left || b.right + pad < a.left ||
           a.bottom + pad < b.top || b.bottom + pad < a.top);
}

// Label collision is layout-heavy. Keep it off the live tick unless the
// camera, marker set, or label-affecting state actually changed, and use a
// grid instead of comparing every label against every other marker.

function labelGridCells(rect, pad = 0) {
  const cells = [];
  const x0 = Math.floor((rect.left - pad) / LABEL_GRID_PX);
  const x1 = Math.floor((rect.right + pad) / LABEL_GRID_PX);
  const y0 = Math.floor((rect.top - pad) / LABEL_GRID_PX);
  const y1 = Math.floor((rect.bottom + pad) / LABEL_GRID_PX);
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) cells.push(`${x},${y}`);
  }
  return cells;
}

function labelGridAdd(grid, rect) {
  for (const cell of labelGridCells(rect)) {
    let bucket = grid.get(cell);
    if (!bucket) grid.set(cell, bucket = []);
    bucket.push(rect);
  }
}

function labelGridQuery(grid, rect, pad = 0) {
  const found = new Set();
  for (const cell of labelGridCells(rect, pad)) {
    const bucket = grid.get(cell);
    if (!bucket) continue;
    for (const item of bucket) found.add(item);
  }
  return found;
}

function markerLabelKey() {
  let bbox = '';
  try {
    const b = ctx.map().getBounds();
    bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
      .map(v => Number(v).toFixed(5)).join(',');
  } catch (e) {}
  const size = ctx.map().getSize ? ctx.map().getSize() : { x: 0, y: 0 };
  const parts = [
    ctx.map().getZoom(), size.x, size.y, bbox,
    ctx.markers().size, ctx.replayActive() ? 1 : 0, ctx.followedAddress() || ''
  ];
  let selected = '';
  for (const key of ctx.selectedTracks().keys()) selected += `${key},`;
  parts.push(selected);
  for (const [key, m] of ctx.markers()) {
    parts.push(`${key}:${m._iconSig || ''}:${ctx.pinnedAircraft().has(key) ? 1 : 0}`);
  }
  if (ctx.replayActive()) ctx.replayGroup().eachLayer(m => parts.push(`r:${m._replayId || ''}`));
  return parts.join('|');
}

function scheduleMarkerLabelUpdate(force = false) {
  if (force) labelForceUpdate = true;
  if (labelRafId !== null) return;
  labelRafId = requestAnimationFrame(() => {
    labelRafId = null;
    const key = markerLabelKey();
    if (!labelForceUpdate && key === lastLabelKey) return;
    labelForceUpdate = false;
    lastLabelKey = key;
    updateMarkerLabels();
  });
}

function updateMarkerLabels() {
  // Names are no longer gated by zoom: show them whenever they fit without
  // colliding with other markers/labels, including at zoomed-out levels.
  const key = markerLabelKey();
  const useCache = key === labelRectCacheKey;
  if (!useCache) labelRectCache.clear();
  labelRectCacheKey = key;
  const mapRect = $('map').getBoundingClientRect();
  const barRect = ctx.visibleBottomBarEl()?.getBoundingClientRect();
  const candidates = [];
  const touched = [];

  const collect = (m, priority) => {
    const el = m.getElement?.();
    if (!el) return;
    touched.push(el);
    const cached = useCache ? labelRectCache.get(el) : null;
    let iconRect = cached?.iconRect || null;
    let labelRect = cached?.labelRect || null;
    if (!iconRect || !labelRect) {
      iconRect = el.getBoundingClientRect();
      if (iconRect.width <= 0 || iconRect.height <= 0) {
        labelRectCache.delete(el);
        return;
      }
      const label = el.querySelector('.glider-label');
      if (!label) {
        labelRectCache.delete(el);
        return;
      }
      labelRect = label.getBoundingClientRect();
      if (labelRect.width <= 0 || labelRect.height <= 0) {
        labelRectCache.delete(el);
        return;
      }
      labelRectCache.set(el, { iconRect, labelRect });
    }
    if (labelRect.left < mapRect.left + 2 || labelRect.right > mapRect.right - 2 ||
        labelRect.top < mapRect.top + 2 || labelRect.bottom > mapRect.bottom - 2) return;
    if (barRect && markerRectsOverlap(labelRect, barRect, 4)) return;
    candidates.push({ el, iconRect, labelRect, priority });
  };

  if (ctx.replayActive()) {
    ctx.replayGroup().eachLayer(m => {
      collect(m, m._replayId === ctx.replayFollowAddress() ? 4 : 0);
    });
    if (ctx.replayFocusMarker()) collect(ctx.replayFocusMarker(), 5);
  } else {
    for (const m of ctx.markers().values()) {
      const a = m._data;
      if (!a) continue;
      const priority = (ctx.isEmergency(a) ? 4 : 0) + (ctx.selectedTracks().has(a.address) ? 2 : 0) +
        (ctx.pinnedAircraft().has(a.address) ? 1 : 0) + (ctx.followedAddress() === a.address ? 8 : 0);
      collect(m, priority);
    }
  }

  // Clear the previous pass only after every rect has been read: removing the
  // class before the per-marker rect reads forced a style/layout flush for each
  // marker. The class only toggles opacity/visibility, so measured boxes are
  // identical either way.
  for (const el of touched) el.classList.remove('show-name');

  if (!candidates.length) return;
  candidates.sort((a, b) => b.priority - a.priority ||
    a.labelRect.left - b.labelRect.left || a.labelRect.top - b.labelRect.top);

  // Aircraft labels pref = All: skip overlap declutter entirely (the
  // viewport-edge guard in collect() above still applies).
  if (ctx.labelsMode() === 'all') {
    for (const c of candidates) c.el.classList.add('show-name');
    return;
  }

  const iconGrid = new Map();
  for (const c of candidates) labelGridAdd(iconGrid, c.iconRect);
  const shownGrid = new Map();
  for (const c of candidates) {
    let overlapsIcon = false;
    for (const iconRect of labelGridQuery(iconGrid, c.labelRect, 2)) {
      if (iconRect !== c.iconRect && markerRectsOverlap(c.labelRect, iconRect, 2)) {
        overlapsIcon = true;
        break;
      }
    }
    if (overlapsIcon) continue;
    let overlapsShown = false;
    for (const shownRect of labelGridQuery(shownGrid, c.labelRect, 3)) {
      if (markerRectsOverlap(c.labelRect, shownRect, 3)) {
        overlapsShown = true;
        break;
      }
    }
    if (overlapsShown) continue;
    c.el.classList.add('show-name');
    labelGridAdd(shownGrid, c.labelRect);
  }
}

export { markerRectsOverlap, labelGridCells, labelGridAdd, labelGridQuery, markerLabelKey, scheduleMarkerLabelUpdate, updateMarkerLabels };

// --- 2D live marker display ------------------------------------------------
function markerColorStyle(color, haloColor = color) {
  const hex = /^#[0-9a-f]{6}$/i.test(String(color)) ? String(color) : ctx.THEME().accent;
  const haloHex = /^#[0-9a-f]{6}$/i.test(String(haloColor)) ? String(haloColor) : hex;
  return `--marker-color:${hex};--halo-ring:${haloHex}55;--halo-glow:${haloHex}aa`;
}

// Displayed "last seen" uses receipt time (when our system first stored this
// fix) when known: delayed feeders (Airtribune ~200 s trail, Flymaster
// play_delay) then read fresh while fixes keep arriving. receivedAtMs stays
// the event time for scoring, tracks and extrapolation.
function displaySeenMs(a) {
  const r = Number(a?.receiptAtMs);
  if (Number.isFinite(r) && r > 0) return r;
  const e = Number(a?.receivedAtMs);
  return Number.isFinite(e) && e > 0 ? e : 0;
}
// Live label freshness: aircraft are green under 3 minutes; stations get a
// longer 10-minute window because their beacons are naturally more sporadic.
const LIVE_SEEN_FRESH_MS = 180000;
const STATION_SEEN_FRESH_MS = 600000;
function liveSeenDotFreshMs(a) {
  const t = ctx.getResolvedType(a);
  return (t === 15 || t === ctx.BIRCOM_TYPE()) ? STATION_SEEN_FRESH_MS : LIVE_SEEN_FRESH_MS;
}
function liveSeenDotClass(a) {
  const ts = displaySeenMs(a);
  if (!Number.isFinite(ts) || ts <= 0) return 'stale';
  return Math.max(0, ctx.serverNow() - ts) < liveSeenDotFreshMs(a) ? 'fresh' : 'stale';
}

function liveSeenDotHtml(a) {
  const cls = liveSeenDotClass(a);
  const minutes = liveSeenDotFreshMs(a) / 60000;
  const title = cls === 'fresh'
    ? `Last seen under ${minutes} minutes ago`
    : `Last seen ${minutes}+ minutes ago`;
  return `<span class="seen-dot ${cls}" role="img" title="${title}" aria-label="${title}"></span>`;
}

// Shared signature for 2D icons, 3D DOM icons, and label scheduling. Keeping
// this in one place lets both renderers skip HTML rebuilds when nothing that
// affects the marker image changed.
// Car-marker eligibility: device-reported Vehicle (FANET status/type 21)
// or inferred Driving. Retrieve-flagged aircraft keep their existing van
// icon in markerIcon but do not group as cars (a flagged pilot can be
// airborne; grouping is for devices actually on the road together).
function carMarkerEligible(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  if (ctx.getDisplayStatus(a) === 'Vehicle' || ctx.getResolvedType(a) === 21) return true;
  return ctx.getInferredStatus(a) === 'Driving';
}

// Walking-marker eligibility: device-reported Walking (FANET status) or
// inferred Walking (ground-level movement in the walking speed band).
// Stations never show it (mirrors inferActivityFor's type-15 exclusion);
// unlike cars, walkers are not grouped.
function walkingMarkerEligible(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  if (ctx.getResolvedType(a) === 15) return false;
  if (ctx.getDisplayStatus(a) === 'Walking') return true;
  return ctx.getInferredStatus(a) === 'Walking';
}

// Collapse eligible devices that share a place (and roughly a speed) —
// e.g. several trackers in the same vehicle — onto one representative car
// marker with a count badge. Priority aircraft (selected/followed/pinned/
// buddy/emergency/HUD: s3dIsBulkPriority) are never grouped, so they
// always keep an individual marker; grouped members stay in the list and
// ungroup as soon as one becomes priority. Returns { reps, members }:
// reps maps representative address -> group size, members is the set of
// non-representative addresses to skip in the marker syncs.
function drivingMarkerGroups(list) {
  const reps = new Map();
  const members = new Set();
  const byRep = new Map();
  const candidates = (Array.isArray(list) ? list : [])
    .filter(a => a?.address && carMarkerEligible(a) && !ctx.s3dIsBulkPriority(a))
    .sort((x, y) => String(x.address).localeCompare(String(y.address)));
  const grouped = new Set();
  for (const rep of candidates) {
    if (grouped.has(rep.address)) continue;
    grouped.add(rep.address);
    let count = 1;
    const memberList = [rep.address];
    for (const a of candidates) {
      if (a === rep || grouped.has(a.address)) continue;
      if (ctx.distMeters(rep.lat, rep.lon, a.lat, a.lon) > ctx.DRIVE_GROUP_RADIUS_M()) continue;
      const repSpeed = rep.speed != null ? Number(rep.speed) : NaN;
      const aSpeed = a.speed != null ? Number(a.speed) : NaN;
      if (Number.isFinite(repSpeed) && Number.isFinite(aSpeed) &&
          Math.abs(aSpeed - repSpeed) > ctx.DRIVE_GROUP_SPEED_TOLERANCE_KMH()) continue;
      grouped.add(a.address);
      members.add(a.address);
      memberList.push(a.address);
      count++;
    }
    reps.set(rep.address, count);
    byRep.set(rep.address, memberList);
  }
  return { reps, members, byRep };
}

// Pilot-marker groups: one pilot can carry several devices (main, reserve,
// backup) that transmit under different 24-bit ids but resolve to the same
// name - PureTrack groups exactly these under one account. We only have the
// resolved name, so equal non-address-like names within PILOT_GROUP_RADIUS_M
// collapse onto one representative marker with the same count badge and
// tap-to-fan-out as car groups. The radius is wider than the car radius on
// purpose: a device's last fix can lag the pilot by up to a minute (600 m at
// 40 km/h), and no speed tolerance is applied - speed is noisy per device and
// one pilot's devices report different values while flying together. Devices
// genuinely apart (a tracker riding in the car at the LZ, the glider in the
// air) stay separate markers; car-classified devices are claimed by the car
// pass first. The representative is the freshest member with hysteresis, so
// the single marker follows the latest packet without hopping between
// devices.
const PILOT_GROUP_RADIUS_M = 1000;
// A name shared by many live devices is generic ("XCT" appears on 32) - never
// merge those, or a whole fleet would collapse onto one marker.
const PILOT_GROUP_MAX_DEVICES = 6;
const pilotGroupRepByName = new Map();
function pilotMarkerGroups(list, taken) {
  const reps = new Map();
  const members = new Set();
  const byRep = new Map();
  const nameOf = a => {
    const n = String(ctx.displayName(a) || '').trim();
    if (!n) return '';
    // Address-like labels (93C7C6, PUR136555, unknown) identify a device,
    // not a pilot - never group on them.
    const flat = n.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (flat === ctx.canonicalAddress(a.address) || /^(?:[a-z]{2,5})?[0-9a-f]{6}$/.test(flat)) return '';
    return n.toLowerCase();
  };
  const candidates = (Array.isArray(list) ? list : [])
    .filter(a => a?.address && !taken.has(a.address) && ctx.getResolvedType(a) !== 15 &&
      Number.isFinite(a.lat) && Number.isFinite(a.lon) && !ctx.s3dIsBulkPriority(a))
    .map(a => ({ a, name: nameOf(a) }))
    .filter(x => x.name)
    .sort((x, y) => x.name.localeCompare(y.name) || String(x.a.address).localeCompare(String(y.a.address)));
  const nameCount = new Map();
  for (const cand of candidates) nameCount.set(cand.name, (nameCount.get(cand.name) || 0) + 1);
  const grouped = new Set();
  for (const cand of candidates) {
    if (grouped.has(cand.a.address)) continue;
    if ((nameCount.get(cand.name) || 0) > PILOT_GROUP_MAX_DEVICES) continue;
    grouped.add(cand.a.address);
    const cluster = [cand.a];
    for (const other of candidates) {
      if (other.a === cand.a || grouped.has(other.a.address) || other.name !== cand.name) continue;
      if (ctx.distMeters(cand.a.lat, cand.a.lon, other.a.lat, other.a.lon) > PILOT_GROUP_RADIUS_M) continue;
      grouped.add(other.a.address);
      cluster.push(other.a);
    }
    if (cluster.length < 2) continue;
    const freshest = cluster.reduce((x, y) => (Number(y.receivedAtMs) || 0) > (Number(x.receivedAtMs) || 0) ? y : x);
    let rep = pilotGroupRepByName.get(cand.name);
    const repA = rep ? cluster.find(x => x.address === rep) : null;
    // Switch only when the current lead went quiet for a minute: steady state
    // keeps one marker identity.
    if (!repA || (Number(freshest.receivedAtMs) || 0) - (Number(repA.receivedAtMs) || 0) > 60000) rep = freshest.address;
    pilotGroupRepByName.set(cand.name, rep);
    reps.set(rep, cluster.length);
    byRep.set(rep, cluster.map(x => x.address));
    for (const a of cluster) if (a.address !== rep) members.add(a.address);
  }
  for (const name of [...pilotGroupRepByName.keys()]) {
    if (!candidates.some(c => c.name === name)) pilotGroupRepByName.delete(name);
  }
  return { reps, members, byRep };
}

// Every attribute group the marker syncs collapse: car groups first (their
// addresses are then off-limits to pilot grouping).
function allMarkerGroups(list) {
  const groups = drivingMarkerGroups(list);
  const pilot = pilotMarkerGroups(list, new Set([...groups.reps.keys(), ...groups.members]));
  for (const [addr, count] of pilot.reps) groups.reps.set(addr, count);
  for (const addr of pilot.members) groups.members.add(addr);
  for (const [addr, memberList] of pilot.byRep) groups.byRep.set(addr, memberList);
  return groups;
}

function liveMarkerIconSig(a, focused = false) {
  const trackColor = ctx.selectedTracks().get(a.address)?.color || ctx.buddies().get(a.address)?.color || '';
  const selected = ctx.selectedTracks().has(a.address) ? 1 : 0;
  const starred = ctx.buddies().has(a.address) ? 1 : 0;
  const base = `${ctx.getResolvedType(a)}_${ctx.getDisplayStatus(a)}_${ctx.getInferredStatus(a)}_${a.course ?? ''}_${ctx.isEmergency(a) ? 1 : 0}_${trackColor}_${selected}_${starred}_${ctx.displayName(a)}_${liveSeenDotClass(a)}`;
  if (!focused) return base;
  const hudText = ctx.shouldShowLiveHud(a) ? ctx.liveFocusHudText(a) : 'none';
  return `${base}_focus_${hudText}`;
}

// Ground pictograms (driving/vehicle van, walking figure) are side profiles
// facing east at 0deg, so their screen direction of travel is
// course-bearing-90 (2D bearing is always 0). A side profile rotated past a
// quarter turn would be upside down, so leftward headings are mirrored
// left-right instead of rotated through half a turn: the pictogram still
// points along travel, stays upright, and lies on its side at most when
// heading due north/south. Retrieve vans keep their baked icon rotation.
function groundPictogramTransform(a, bearingDeg = 0) {
  if (!a) return null;
  if (a.address && typeof ctx.compIsRetrieve === 'function' && ctx.compIsRetrieve(a.address)) return null;
  if (!(ctx.getDisplayStatus(a) === 'Vehicle' || ctx.getResolvedType(a) === 21 || ctx.getInferredStatus(a) === 'Driving' || walkingMarkerEligible(a))) return null;
  const course = Number.isFinite(a.displayCourse) ? a.displayCourse : a.course;
  if (!Number.isFinite(course)) return null;
  const b = Number.isFinite(bearingDeg) ? bearingDeg : 0;
  // Screen direction of travel, clockwise from east (screen y points down).
  const dir = ((course - b - 90) % 360 + 360) % 360;
  const mirrored = dir > 90 && dir < 270;
  // Mirroring reverses the nose by half a turn, so fold the rotation back.
  let angle = mirrored ? dir - 180 : dir;
  if (angle > 180) angle -= 360;
  return `rotate(${angle.toFixed(1)}deg)${mirrored ? ' scaleX(-1)' : ''}`;
}

function markerIcon(a, opts = {}) {
  const type = ctx.getResolvedType(a);
  const isRetrieve = !!(a?.address && typeof ctx.compIsRetrieve === 'function' && ctx.compIsRetrieve(a.address));
  const isVehicle = ctx.getDisplayStatus(a) === 'Vehicle' || type === 21;
  // Inferred Driving shows the same side-profile van SVG as device Vehicle.
  const isDriving = ctx.getInferredStatus(a) === 'Driving';
  // Device-reported (FANET) or inferred Walking shows the walking SVG.
  // Vehicle/driving win over walking when both somehow apply (the retrieve/
  // vehicle branch below is checked first).
  const isWalking = walkingMarkerEligible(a);
  const useVehicleSvg = isRetrieve || isVehicle || isDriving;
  const useWalkingSvg = !useVehicleSvg && isWalking;
  const rawAngle = Number.isFinite(a.displayCourse) ? a.displayCourse : a.course;
  // Car/walking pictograms are upright side profiles that point along their
  // travel direction (mirrored rather than tipped over when heading left);
  // everything else rotates plainly by its course. Retrieve vans keep the
  // baked course-90 rotation (their course is the pilot's, not a van's).
  // The cluster-count badge is HTML outside the rotating SVG, so the number
  // stays upright.
  const pictoTransform = type === 15 ? null : ((useVehicleSvg || useWalkingSvg) ? groundPictogramTransform(a, 0) : null);
  const angle = (rawAngle == null || type === 15) ? 0 : ((useVehicleSvg || useWalkingSvg) ? rawAngle - 90 : rawAngle);
  const svgTransform = pictoTransform || `rotate(${angle}deg)`;
  const emergClass = ctx.isEmergency(a) ? ' emergency' : '';
  const focused = ctx.isLiveHudActive(a.address);
  const showHud = focused && ctx.shouldShowLiveHud(a);
  // Starred is a marker style of its own (halo + saved colour), not a
  // selection: it never implies a track, HUD or list selection.
  const selected = ctx.selectedTracks().has(a.address);
  const starred = ctx.buddies().has(a.address);
  const markerColor = ctx.resolveCssColor(isRetrieve ? '#f59e0b' : ctx.typeStripeColor(a), ctx.THEME().accent);
  const trackColor = ctx.selectedTracks().get(a.address)?.color || ctx.buddies().get(a.address)?.color || ctx.THEME().accent;
  const trackColorHex = ctx.resolveCssColor(trackColor, ctx.THEME().accent);
  const name = ctx.esc(ctx.displayName(a));
  const nameHtml = `<div class="glider-label has-seen-dot" title="${name}"><span class="label-name">${isRetrieve ? '🚐 ' : ''}${name}</span>${liveSeenDotHtml(a)}</div>`;
  let svgPath = ctx.ICONS().default;
  if (useVehicleSvg) {
    // Retrieve vans, vehicles and inferred drivers share the van/car SVG.
    svgPath = ctx.ICONS().vehicle;
  } else if (useWalkingSvg) {
    // FANET/inferred walkers: side-profile striding figure, rotated by
    // course-90 above so it points along the heading.
    svgPath = ctx.ICONS().walking;
  } else switch(type) {
    case 2: case 5: case 8: case 9: case 16: svgPath = ctx.ICONS().airplane; break;
    case 3: svgPath = ctx.ICONS().heli; break;
    case 4: case 7: svgPath = ctx.ICONS().para; break;
    case 6: svgPath = ctx.ICONS().hang; break;
    case 13: svgPath = ctx.ICONS().drone; break;
    case 11: case 12: svgPath = ctx.ICONS().balloon; break;
    case 15: svgPath = ctx.ICONS().tower; break;
    case ctx.BIRCOM_TYPE(): svgPath = ctx.ICONS().bircom; break;
  }
  // Grouped marker (car or pilot): badge shows how many device IDs share it.
  const groupCount = Number(opts?.count) || 1;
  const countBadgeHtml = groupCount > 1 ? `<span class="car-count-badge">${groupCount}</span>` : '';
  return L.divIcon({
    className: `glider-icon${focused ? ' focused' : ''}${selected ? ' selected' : ''}${starred ? ' starred' : ''}`, iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -24],
    html: `<div class="glider-wrap${emergClass}${focused ? ' focused' : ''}${selected ? ' selected' : ''}${starred ? ' starred' : ''}" style="${markerColorStyle(markerColor, trackColorHex)}"><svg viewBox="0 0 24 24" style="transform:${svgTransform}${pictoTransform ? ';transition:none' : ''}" aria-hidden="true"><path d="${svgPath}"/></svg>${countBadgeHtml}${nameHtml}${showHud ? ctx.focusHudHtml(ctx.liveFocusHudText(a)) : ''}</div>`
  });
}
export { markerColorStyle, displaySeenMs, LIVE_SEEN_FRESH_MS, STATION_SEEN_FRESH_MS, liveSeenDotFreshMs, liveSeenDotClass, liveSeenDotHtml, carMarkerEligible, walkingMarkerEligible, drivingMarkerGroups, PILOT_GROUP_RADIUS_M, PILOT_GROUP_MAX_DEVICES, pilotGroupRepByName, pilotMarkerGroups, allMarkerGroups, liveMarkerIconSig, groundPictogramTransform, markerIcon };

// Live markers: syncing live aircraft into 2D/3D markers, the marker smooth
// animation loop, marker size prefs, satellite labels and search-result markers.
// Extracted from app.js Dec 21 2026. Live state stays in app.js and is reached
// through liveCtx accessors.

let liveCtx = null;

function s3dMarkerSizeFactor() {
  return liveCtx.S3D_MARKER_SIZE_FACTOR()[liveCtx.s3dMarkerSize] ?? 1;
}
function ensureS3dMarkerFx(item) {
  if (!item?.el) return;
  if (!item.el.querySelector('.s3d-alt-line')) {
    item.el.insertAdjacentHTML('beforeend', '<div class="s3d-alt-line"></div>');
  }
  // The halo ring is an ::after on this outer element, but its colours are
  // defined on the recreated .glider-wrap (markerColorStyle). CSS variables set
  // on a child never reach the parent's pseudo-element, so copy them up or the
  // box-shadow var() references fail and the ring disappears.
  const wrap = item.el.querySelector('.glider-wrap');
  if (wrap?.style) {
    for (const name of ['--halo-ring', '--halo-glow']) {
      const value = wrap.style.getPropertyValue(name);
      if (value) item.el.style.setProperty(name, value);
      else item.el.style.removeProperty(name);
    }
  }
}
function clear3DReplayFollowMarkers() {
  // Replay point/focus markers are keyed independently of the followed address,
  // so switching follow target must drop both sets.
  liveCtx.s3dClearDomMarkers('rpts:');
  liveCtx.s3dClearDomMarkers('rfocus:');
}
function s3dLabelGridCells(rect, pad) {
  const cells = [];
  const x0 = Math.floor((rect.left - pad) / liveCtx.S3D_LABEL_GRID_PX());
  const x1 = Math.floor((rect.right + pad) / liveCtx.S3D_LABEL_GRID_PX());
  const y0 = Math.floor((rect.top - pad) / liveCtx.S3D_LABEL_GRID_PX());
  const y1 = Math.floor((rect.bottom + pad) / liveCtx.S3D_LABEL_GRID_PX());
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) cells.push(`${x},${y}`);
  }
  return cells;
}
function sync3DSatLabels() {
  if (!liveCtx.map3d() || !liveCtx.map3dReady()) return;
  const on = typeof liveCtx.satelliteLabelsLayer() !== 'undefined' && liveCtx.map().hasLayer(liveCtx.satelliteLabelsLayer());
  try {
    // Same switch drives both label implementations: the vector
    // satlabel-* layers once the satellite style is upgraded, or the
    // Esri raster fallback layer before that / if the fetch failed.
    for (const id of liveCtx.s3dSatLabelLayerIds()) {
      if (liveCtx.map3d().getLayer(id)) liveCtx.map3d().setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    }
  } catch (_) {}
}
function ensureMarkerSmoothRaf() {
  if (liveCtx.markerSmoothRaf != null) return;
  let lastMarkerRepaintMs = 0;
  const step = () => {
    liveCtx.markerSmoothRaf = null;
    let any = false;
    let needRepaint = false;
    const now = performance.now();
    // Only visible movers may request a repaint: off-screen markers still
    // step their extrapolator (the loop stays alive via `any`) but must not
    // force full-scene repaints while the camera sits still — the next
    // camera- or poll-driven render catches them up at their current pose.
    // onScreen is refreshed by every render; unknown (never rendered) counts
    // as visible so a fresh marker is never starved of its first paint.
    const repaintIfVisible = (item) => { if (item.onScreen !== false) needRepaint = true; };
    // The glide loop runs per marker per frame; re-querying the icon SVG every
    // frame is pure overhead. Cache it per icon element (setIcon replaces
    // m._icon, which invalidates).
    const iconSvgFor = (m) => {
      if (m._iconSvgEl !== m._icon) {
        m._iconSvgEl = m._icon || null;
        m._iconSvgCache = m._icon?.querySelector?.('.glider-wrap svg') || null;
      }
      return m._iconSvgCache;
    };
    const smoothOne = (m) => {
      if (!m) return;
      // Dead-reckoned markers (all live 2D markers now): step the shared
      // extrapolator per frame. The followed aircraft reads the shared
      // follow pose instead, exactly like its 3D model.
      if (m._liveExtrap) {
        // Hold the display pose while its popup is open: Leaflet retargets the
        // popup on every marker move, so a gliding marker shakes the text being
        // read. Keep the extrapolator clock current so closing the popup resumes
        // smoothly from here instead of taking one big catch-up step.
        if (m.isPopupOpen()) {
          m._liveExtrap.lastStepMs = now;
          return;
        }
        const addr = typeof m.key === 'string' && m.key.startsWith('live:') ? m.key.slice(5) : null;
        let pose = null;
        if (addr && liveCtx.followedAddress() && liveCtx.canonicalAddress(addr) === liveCtx.canonicalAddress(liveCtx.followedAddress())) {
          const fp = liveCtx.liveFollowDisplayPos(addr);
          if (fp && Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) pose = fp;
        }
        if (!pose) pose = liveCtx.s3dStepLiveExtrapolation(m, now);
        if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)) {
          const cur = m.getLatLng();
          if (!cur || cur.lat !== pose.lat || cur.lng !== pose.lon) {
            m.setLatLng([pose.lat, pose.lon]);
            // Followed aircraft: rotate with the live follow course, not the
            // extrapolation seed (which is never stepped for this marker).
            const dc = Number.isFinite(pose.courseDeg) ? pose.courseDeg : m._liveExtrap.courseDeg;
            if (Number.isFinite(dc)) {
              m._displayCourse = dc;
              if (m._data) m._data.displayCourse = dc;
              const svg = iconSvgFor(m);
              if (svg) {
                const pathD = svg.querySelector('path')?.getAttribute('d') || '';
                if (pathD === liveCtx.ICONS().vehicle || pathD === liveCtx.ICONS().walking) {
                  const gt = liveCtx.groundPictogramTransform(m._data, 0);
                  if (gt) svg.style.transform = gt;
                } else {
                  svg.style.transform = `rotate(${dc}deg)`;
                }
              }
            }
            any = true;
          }
          // Keep this aircraft's drawn track attached to its gliding marker.
          if (addr) liveCtx.syncTrackHeadLine(addr, pose);
        }
        return;
      }
      if (m._targetLat == null || m._targetLon == null) return;
      const cur = m.getLatLng();
      if (!cur) { m._targetLat = m._targetLon = null; return; }
      let dLat = m._targetLat - cur.lat;
      let dLon = m._targetLon - cur.lng;
      if (dLon > 180) dLon -= 360; if (dLon < -180) dLon += 360;
      const dist = Math.hypot(dLat, dLon * Math.cos(cur.lat * Math.PI / 180));
      // Snap very large jumps (teleports/bad data) or when very close.
      if (!Number.isFinite(dist) || dist > 0.05) { // ~5km
        m.setLatLng([m._targetLat, m._targetLon]);
        m._targetLat = m._targetLon = null;
        return;
      }
      if (dist < 0.00001) {
        m.setLatLng([m._targetLat, m._targetLon]);
        m._targetLat = m._targetLon = null;
        return;
      }
      const dt = Math.max(16, now - (m._smoothStart || now));
      m._smoothStart = now;
      const alpha = 1 - Math.exp(-dt / 350);
      // Ease a display bearing toward the raw packet bearing so a noisy
      // one-packet course change doesn't swing the icon's direction instantly.
      const rawCourse = Number.isFinite(m._data?.course) ? ((m._data.course % 360) + 360) % 360 : null;
      if (rawCourse != null) {
        m._displayCourse = Number.isFinite(m._displayCourse)
          ? liveCtx.s3dWrapLon(m._displayCourse + liveCtx.s3dWrapLon(rawCourse - m._displayCourse) * alpha)
          : rawCourse;
        // Feed the eased bearing back to the icon builder and rotate the live
        // SVG in place; otherwise the icon snapped to the raw packet bearing
        // on every poll while only the position used this eased course.
        if (m._data) m._data.displayCourse = m._displayCourse;
        const svg = iconSvgFor(m);
        if (svg) {
          const pathD = svg.querySelector('path')?.getAttribute('d') || '';
          if (pathD === liveCtx.ICONS().vehicle || pathD === liveCtx.ICONS().walking) {
            const gt = liveCtx.groundPictogramTransform(m._data, 0);
            if (gt) svg.style.transform = gt;
          } else {
            svg.style.transform = `rotate(${m._displayCourse}deg)`;
          }
        }
      }
      // Cross-track error only nudges that eased bearing (bounded intercept).
      const course = m._displayCourse;
      if (!Number.isFinite(course)) {
        // No bearing to fly with: hold the last position rather than sliding
        // toward a stale target (which can look like a backwards drift).
      } else {
        const latM = 111320;
        const lonM = 111320 * Math.max(0.2, Math.cos(cur.lat * Math.PI / 180));
        const rad = course * Math.PI / 180;
        const north = (m._targetLat - cur.lat) * latM;
        const east = dLon * lonM;
        const along = north * Math.cos(rad) + east * Math.sin(rad);
        const lateral = -north * Math.sin(rad) + east * Math.cos(rad);
        // Only turn toward the target while it is ahead/abeam; never reverse.
        const offset = along < -50 ? 0
          : Math.max(-25, Math.min(25, Math.atan2(lateral, Math.max(300, dist * latM)) * 180 / Math.PI));
        const desired = liveCtx.s3dWrapLon(course + offset);
        const dRad = desired * Math.PI / 180;
        const stepM = Math.min(dist * latM, Math.max(300, dist * latM) * 0.35);
        m.setLatLng([
          cur.lat + (Math.cos(dRad) * stepM * alpha) / latM,
          liveCtx.s3dWrapLon(cur.lng + (Math.sin(dRad) * stepM * alpha) / lonM)
        ]);
      }
      any = true;
    };
    const smooth3dOne = (item) => {
      if (!item) return;
      if (item._s3dTargetLat == null && !item._liveExtrap) return;
      // The followed aircraft is animated by liveFollowSmooth (dead reckoning)
      // and drawn straight from it by the WebGL render. Easing the DOM item to
      // the raw packet target here fought that render: the halo/name/HUD was
      // written at the packet position and snapped back on the next frame.
      // Drop the packet-easing target and let the follow tick own the position.
      if (liveCtx.isFollowedLiveMarker(item)) {
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item._liveExtrap = null;
        item.el.classList.remove('s3d-extrapolated');
        repaintIfVisible(item);
        return;
      }
      if (item._liveExtrap) {
        const beforeLat = item.lat, beforeLon = item.lon, beforeAlt = item.alt;
        const pose = liveCtx.s3dStepLiveExtrapolation(item, now);
        if (pose) {
          item.lat = pose.lat;
          item.lon = pose.lon;
          if (pose.alt != null) item.alt = pose.alt;
          const poseChanged = item.lat !== beforeLat || item.lon !== beforeLon || item.alt !== beforeAlt;
          if (poseChanged) { any = true; repaintIfVisible(item); }
          item.el.classList.toggle('s3d-extrapolated', !!pose.interpolated);
          // The custom-layer render re-projects every marker each frame. Only
          // position the DOM here when that loop is not running (2D/paused),
          // otherwise this would double the per-frame matrix projections.
          if (!liveCtx.map3dActive() || liveCtx.map3dPaused()) {
            item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
            liveCtx.s3dUpdateDomMarkerPosition(item);
          }
        }
        return;
      }
      let dLat = item._s3dTargetLat - item.lat;
      let dLon = item._s3dTargetLon - item.lon;
      if (dLon > 180) dLon -= 360; if (dLon < -180) dLon += 360;
      const dist = Math.hypot(dLat, dLon * Math.cos(item.lat * Math.PI / 180));
      if (!Number.isFinite(dist) || dist > 0.05) {
        item.lat = item._s3dTargetLat; item.lon = item._s3dTargetLon;
        if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
        liveCtx.s3dUpdateDomMarkerPosition(item);
        repaintIfVisible(item);
        return;
      }
      if (dist < 0.00001) {
        item.lat = item._s3dTargetLat; item.lon = item._s3dTargetLon;
        if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
        liveCtx.s3dUpdateDomMarkerPosition(item);
        repaintIfVisible(item);
        return;
      }
      const dt = Math.max(16, now - (item._s3dSmoothStart || now));
      item._s3dSmoothStart = now;
      const alpha = 1 - Math.exp(-dt / 350);
      item.lat = item.lat + dLat * alpha;
      item.lon = item.lon + dLon * alpha;
      if (item._s3dTargetAlt != null && Number.isFinite(item.alt)) item.alt = item.alt + (item._s3dTargetAlt - item.alt) * alpha;
      else if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
      item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
      liveCtx.s3dUpdateDomMarkerPosition(item);
      repaintIfVisible(item);
      any = true;
    };
    for (const m of liveCtx.markers().values()) smoothOne(m);
    for (const m of liveCtx.searchResultMarkers().values()) smoothOne(m);
    if (typeof liveCtx.map3dDomMarkers() !== 'undefined' && liveCtx.map3dDomMarkers()) {
      for (const item of liveCtx.map3dDomMarkers().values()) {
        if (item && typeof item.key === 'string' && item.key.startsWith('live:')) smooth3dOne(item);
      }
    }
    // Keep the 3D tube heads attached to their gliding markers (self-throttled;
    // only the short head tubes rebuild, the main tubes never re-spline).
    liveCtx.s3dUpdateTrackHeads();
    // Throttle marker-driven repaints to ~10 fps: continuously gliding
    // markers otherwise force full-scene repaints at display rate forever
    // (30 fps still pinned a Chrome renderer at ~100% CPU idle with ~70
    // competition markers in sat3d — DOM markers glide at display rate
    // regardless; only the WebGL scene refresh drops to 10 fps, which is
    // visually smooth at map zooms). Camera-driven renders (pan/zoom/
    // follow) use MapLibre's own loop.
    // needRepaint is only set by visible movers (repaintIfVisible above), so
    // an idle camera with only off-screen traffic requests no repaints here.
    if (needRepaint && liveCtx.map3dActive() && now - lastMarkerRepaintMs >= 100) {
      lastMarkerRepaintMs = now;
      try { liveCtx.map3d()?.triggerRepaint?.(); } catch (_) {}
    }
    if (any) liveCtx.markerSmoothRaf = requestAnimationFrame(step);
  };
  liveCtx.markerSmoothRaf = requestAnimationFrame(step);
}
function syncS3dMarkerPrefs() {
  const line = liveCtx.$('s3dAltitudeLine');
  if (line) {
    line.classList.toggle('active', liveCtx.s3dAltitudeLine());
    line.setAttribute('aria-pressed', String(liveCtx.s3dAltitudeLine()));
    line.textContent = liveCtx.s3dAltitudeLine() ? 'ON' : 'OFF';
  }
  const contrast = liveCtx.$('s3dHighContrast');
  if (contrast) {
    contrast.classList.toggle('active', liveCtx.s3dHighContrast());
    contrast.setAttribute('aria-pressed', String(liveCtx.s3dHighContrast()));
    contrast.textContent = liveCtx.s3dHighContrast() ? 'ON' : 'OFF';
  }
  document.body.classList.toggle('s3d-high-contrast', liveCtx.s3dHighContrast());
  const haloBtn = liveCtx.$('btnHalo');
  if (haloBtn) {
    haloBtn.classList.toggle('active', liveCtx.s3dHaloEnabled());
    haloBtn.setAttribute('aria-pressed', String(liveCtx.s3dHaloEnabled()));
    haloBtn.textContent = liveCtx.s3dHaloEnabled() ? 'ON' : 'OFF';
  }
  document.body.classList.toggle('s3d-halo-off', !liveCtx.s3dHaloEnabled());
  document.querySelectorAll('.s3d-size-btn').forEach(btn => {
    const active = btn.dataset.s3dSize === liveCtx.s3dMarkerSize;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  if (liveCtx.map3dActive() && liveCtx.map3dReady()) {
    liveCtx.s3dUpdateDomMarkerPositions();
    try { liveCtx.map3d()?.triggerRepaint?.(); } catch (_) {}
  }
}
function setS3dMarkerSize(size) {
  if (!['S', 'M', 'L', 'true'].includes(size) || liveCtx.s3dMarkerSize === size) return;
  liveCtx.s3dMarkerSize = size;
  liveCtx.savedS3dMarkerSize = size;
  liveCtx.s3dTrueScaleEnabled = size === 'true';
  liveCtx.saveMenuPrefs();
  syncS3dMarkerPrefs();
  if (liveCtx.map3dActive()) liveCtx.sync3DTracks();
  if (liveCtx.s3dTrueScaleEnabled && (!liveCtx.map() || liveCtx.map().getZoom() < 15)) liveCtx.showToast('True scale on: aircraft are real-size — zoom in to 16+ to see them.', 3600);
}
function showLastKnownAlertMarker(a, html) {
  liveCtx.clearLastKnownAlertVisuals();
  liveCtx.lastKnownAlert3DData = a;
  liveCtx.lastKnownAlertPopupHtml = html;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  try {
    liveCtx.lastKnownAlertMarker2D = L.marker([a.lat, a.lon], {
      icon: liveCtx.markerIcon(a),
      zIndexOffset: 1200,
      keyboard: false
    }).addTo(liveCtx.map());
  } catch (_) {}
  liveCtx.upsertLastKnownAlert3D();
}
function isActiveSelectionMarker(marker) {
  if (!marker || liveCtx.replayActive()) return false;
  const addr = marker._data?.address;
  return !!addr && liveCtx.activeTrackAddress() === addr;
}
function selectedTypeLabels() {
  const selected = liveCtx.getSelectedTypes();
  if (!selected) return [];
  return [...liveCtx.$('type').querySelectorAll('input[type="checkbox"]')]
    .filter(b => b.value !== 'all' && b.checked)
    .map(b => {
      const text = b.closest('label')?.querySelector('span')?.textContent || b.value;
      return String(text).trim();
    })
    .filter(Boolean);
}
function ensureSearchResultMarker(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  let m = liveCtx.searchResultMarkers().get(a.address);
  if (!m) {
    m = L.marker([a.lat, a.lon], { icon: liveCtx.markerIcon(a), zIndexOffset: 1000 });
    m._searchResult = true;
    m._data = a;
    m._detailsOpen = false;
    m._popupSig = '';
    m.on('click', e => {
      if (liveCtx.measureMode()) {
        if (e && typeof e.originalEvent !== 'undefined') L.DomEvent.stopPropagation(e.originalEvent);
        const data = m._data || a;
        const lat = Number.isFinite(data.lat) ? data.lat : m.getLatLng().lat;
        const lon = Number.isFinite(data.lon) ? data.lon : m.getLatLng().lng;
        liveCtx.addMeasurePoint(lat, lon);
        return;
      }
      liveCtx.toggleSelection(a.address, false);
    });
    m.on('popupopen', () => {
      const html = liveCtx.popup(m._data);
      if (m._popupSig !== html) {
        m._popupSig = html;
        m.setPopupContent(html);
      }
      const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
      if (d) {
        d.open = !!m._detailsOpen;
        d.onTogglePopupDetails = d.onTogglePopupDetails || (() => { m._detailsOpen = d.open; liveCtx.keepOpenPopupAboveBar(m); });
        d.removeEventListener('toggle', d.onTogglePopupDetails);
        d.addEventListener('toggle', d.onTogglePopupDetails);
      }
      requestAnimationFrame(() => {
        if (liveCtx.isFollowedMapMarker(m) || isActiveSelectionMarker(m)) liveCtx.centerFocusedPopupInView(m);
        else liveCtx.centerPopupInView(m);
      });
    });
    m.bindPopup(() => liveCtx.popup(m._data), { ...liveCtx.POPUP_OPTIONS(), maxWidth: 360, autoPan: false, keepInView: false });
    liveCtx.setMeasurePopupDetached(m, liveCtx.measureMode());
    liveCtx.searchResultGroup().addLayer(m);
    liveCtx.searchResultMarkers().set(a.address, m);
  } else {
    m._data = a;
    if (m.getLatLng().lat !== a.lat || m.getLatLng().lng !== a.lon) {
      const pred = liveCtx.livePredictedNow(a);
      m._targetLat = pred.lat; m._targetLon = pred.lon;
      m._smoothFromLat = m.getLatLng().lat; m._smoothFromLon = m.getLatLng().lng;
      m._smoothStart = performance.now();
      ensureMarkerSmoothRaf();
    }
    m.setIcon(liveCtx.markerIcon(a));
  }
  return m;
}
function syncLiveMarkers(visible, keep, now) {
  let tracksChanged = false;
  // Batch cluster mutations. Adding/removing one marker at a time makes
  // Leaflet.markercluster recompute and re-spiderfy on every live tick.
  const clusterRemove = [];
  const emergencyRemove = [];
  const clusterAdd = [];
  const emergencyAdd = [];
  const clusterMoveIn = [];
  const emergencyMoveIn = [];
  // Attribute groups (car + pilot): grouped members share their
  // representative's marker (with count badge) this tick. Skipped while spiderfied so leg
  // markers are never rebuilt mid-spiderfy.
  const carGroups = liveCtx.isSpiderfied() ? { reps: new Map(), members: new Set() } : liveCtx.allMarkerGroups(visible);
  liveCtx.lastCarGroups = carGroups;
  if (!liveCtx.isSpiderfied() && liveCtx.carGroupExpandedRep && !carGroups.reps.has(liveCtx.carGroupExpandedRep)) liveCtx.carGroupExpandedRep = null;

  if (!liveCtx.isSpiderfied()) {
    for (const [key, m] of liveCtx.markers()) {
      if (!keep.has(key) || carGroups.members.has(key)) {
        liveCtx.forgetPopupForMarker(m);
        if (m._isEmergency) emergencyRemove.push(m);
        else clusterRemove.push(m);
        liveCtx.markers().delete(key);
      }
    }
  }

  visible.forEach(a => {
    const key = a.address;
    if (carGroups.members.has(key)) return;
    const emerg = liveCtx.isEmergency(a);
    const trackColor = liveCtx.selectedTracks().get(key)?.color || '';
    const focusedLive = liveCtx.isLiveHudActive(key);
    const groupCount = carGroups.reps.get(key) || 1;
    const iconSig = `${liveCtx.liveMarkerIconSig(a, focusedLive)}_cargrp${groupCount}`;
    // Stationary-freeze display position (raw a.lat/a.lon untouched).
    const dispLat = Number.isFinite(a.displayLat) ? a.displayLat : a.lat;
    const dispLon = Number.isFinite(a.displayLon) ? a.displayLon : a.lon;
    let m = liveCtx.markers().get(key);

    if (!m) {
      if (liveCtx.isSpiderfied() && !emerg) return;
      m = L.marker([dispLat, dispLon], { icon: liveCtx.markerIcon(a, { count: groupCount }), zIndexOffset: emerg ? 1000 : (focusedLive ? 900 : 0) });
      m._iconSig = iconSig; m._isEmergency = emerg; m._trueLat = a.lat; m._trueLon = a.lon; m._data = a; m._trackerMarker = true;
      // Dead-reckoning state (shared with the 3D marker extrapolator): the
      // 2D marker glides between sparse packets instead of easing toward
      // each stale predicted point and stopping (stop-start judder).
      m.key = 'live:' + key; m.popupData = a;
      liveCtx.s3dSeedLiveExtrapolation(m, dispLat, dispLon, a.altitude, true);
      m.on('click', e => {
        if (liveCtx.measureMode()) {
          if (e && typeof e.originalEvent !== 'undefined') L.DomEvent.stopPropagation(e.originalEvent);
          const data = m._data || a;
          const lat = Number.isFinite(data.lat) ? data.lat : m.getLatLng().lat;
          const lon = Number.isFinite(data.lon) ? data.lon : m.getLatLng().lng;
          liveCtx.addMeasurePoint(lat, lon);
          return;
        }
        const gc = liveCtx.lastCarGroups?.reps.get(key) || 1;
        if (gc > 1) {
          if (liveCtx.carGroupExpandedRep === key) {
            liveCtx.carGroupExpandedRep = null;
            liveCtx.syncCarSpider();
            // fall through: select + popup for the representative itself
          } else {
            liveCtx.carGroupExpandedRep = key;
            liveCtx.carSpiderZoom = liveCtx.map()?.getZoom?.() ?? null;
            if (liveCtx.isSpiderfied()) { try { liveCtx.clusterGroup().unspiderfy?.(); } catch (_) {} }
            liveCtx.syncCarSpider();
            requestAnimationFrame(() => { try { m.closePopup(); } catch (_) {} });
            return;
          }
        }
        liveCtx.toggleSelection(key, false);
      });
      m._detailsOpen = false;
      m._popupSig = '';
      m.on('popupopen', () => {
        const html = liveCtx.popup(m._data);
        if (m._popupSig !== html) {
          m._popupSig = html;
          m.setPopupContent(html);
        }
        const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
        if (d) {
          d.open = !!m._detailsOpen;
          d.onTogglePopupDetails = d.onTogglePopupDetails || (() => { m._detailsOpen = d.open; liveCtx.keepOpenPopupAboveBar(m); });
          d.removeEventListener('toggle', d.onTogglePopupDetails);
          d.addEventListener('toggle', d.onTogglePopupDetails);
        }
        requestAnimationFrame(() => {
        if (liveCtx.isFollowedMapMarker(m) || isActiveSelectionMarker(m)) liveCtx.centerFocusedPopupInView(m);
        else liveCtx.centerPopupInView(m);
      });
      });
      m.bindPopup(() => liveCtx.popup(m._data), { ...liveCtx.POPUP_OPTIONS(), maxWidth: 360, autoPan: false, keepInView: false });
      // The position rAF parks itself while the popup holds the marker still;
      // restart it when reading is done so gliding resumes.
      m.on('popupclose', () => ensureMarkerSmoothRaf());
      liveCtx.setMeasurePopupDetached(m, liveCtx.measureMode());
      liveCtx.markers().set(key, m);
      if (emerg) emergencyAdd.push(m);
      else clusterAdd.push(m);
    } else {
      // Carry the eased bearing onto the fresh aircraft object before the icon
      // signature/HTML is computed; otherwise every poll rebuilt the icon at
      // the raw packet bearing and the rotation snapped back.
      if (Number.isFinite(m._displayCourse)) a.displayCourse = m._displayCourse;
      m._data = a;
      const moved = m._trueLat !== a.lat || m._trueLon !== a.lon;
      if ((!liveCtx.isSpiderfied() || m._isEmergency) && moved) {
        // Seed the dead-reckoning state with the new packet (one-sided
        // correction, no positional snap); the rAF loop steps it per frame.
        if (m.key !== 'live:' + key) m.key = 'live:' + key;
        m.popupData = a;
        liveCtx.s3dSeedLiveExtrapolation(m, dispLat, dispLon, a.altitude);
        ensureMarkerSmoothRaf();
        m._trueLat = a.lat; m._trueLon = a.lon;
      }
      if (moved) {
        const trackEntry = liveCtx.selectedTracks().get(key);
        if (trackEntry && trackEntry.points) {
          // The drawn line must end where the marker actually is, not at the
          // raw packet fix. Seeding the dead-reckoner holds the marker at its
          // previous pose and eases forward over several frames; appending the
          // raw fix here made the line jump ahead of the marker. Keep the raw
          // timestamp for dt/window math; only the position is the held pose.
          const ex = m._liveExtrap;
          // While followed, m._liveExtrap is never stepped (the marker is
          // drawn from liveFollowSmooth), so its pose stays frozen at the
          // first seed and every appended fix would repeat that stale point.
          // Take the fix from the follow pose instead.
          const fp = (liveCtx.followedAddress() && liveCtx.canonicalAddress(liveCtx.followedAddress()) === key)
            ? liveCtx.liveFollowDisplayPos(key) : null;
          const fix = [
            Number.isFinite(fp?.lat) ? fp.lat : (Number.isFinite(ex?.lat) ? ex.lat : dispLat),
            Number.isFinite(fp?.lon) ? fp.lon : (Number.isFinite(ex?.lon) ? ex.lon : dispLon),
            Number.isFinite(fp?.alt) ? fp.alt : (Number.isFinite(ex?.alt) ? ex.alt : a.altitude),
            Math.floor(a.receivedAtMs / 1000),
          ];
          trackEntry.points.push(fix);
          const cutoffSec = liveCtx.trackWindowCutoffSec(now, key);
          let trimmed = 0;
          while (trackEntry.points.length > liveCtx.LIVE_TRACK_MAX_POINTS() ||
                 (trackEntry.points.length > 1 && Number(trackEntry.points[0][3] || 0) < cutoffSec)) {
            trackEntry.points.shift();
            trimmed++;
          }
          // Append-only fast path: a tail fix with no window trim or time gap
          // can extend the existing polyline instead of rebuilding every live
          // update. Any discontinuity keeps the full rebuild.
          const appended = !trimmed && liveCtx.appendLiveTrackTail(trackEntry, fix);
          if (!appended) {
            if (trackEntry.layer) liveCtx.map().removeLayer(trackEntry.layer);
            trackEntry.layer = liveCtx.buildTrackLayer(trackEntry.points, trackEntry.color);
            liveCtx.addTrackLayerIfVisible(key, trackEntry);
          }
          tracksChanged = true;
        }
      }
      if (!liveCtx.isSpiderfied() && m._isEmergency !== emerg) {
        if (m._isEmergency) {
          emergencyRemove.push(m);
          clusterMoveIn.push(m);
        } else {
          clusterRemove.push(m);
          emergencyMoveIn.push(m);
        }
        m._isEmergency = emerg;
      }
      if ((!liveCtx.isSpiderfied() || m._isEmergency) && m._iconSig !== iconSig) {
        m.setIcon(liveCtx.markerIcon(a, { count: groupCount })); m.setZIndexOffset(emerg ? 1000 : (focusedLive ? 900 : 0)); m._iconSig = iconSig;
      }
      liveCtx.refreshMarkerPopup(key, a);
    }

    if (liveCtx.followedAddress() === key) liveCtx.centerOnFollowed();
  });

  // emergencyGroup is a plain L.layerGroup: it has addLayer/removeLayer,
  // unlike the markercluster group which also has the plural forms.
  for (const l of emergencyRemove) liveCtx.emergencyGroup().removeLayer(l);
  if (clusterRemove.length) liveCtx.clusterGroup().removeLayers(clusterRemove);
  if (clusterAdd.length) liveCtx.clusterGroup().addLayers(clusterAdd);
  for (const l of emergencyAdd) liveCtx.emergencyGroup().addLayer(l);
  if (clusterMoveIn.length) liveCtx.clusterGroup().addLayers(clusterMoveIn);
  for (const l of emergencyMoveIn) liveCtx.emergencyGroup().addLayer(l);
  liveCtx.syncCarSpider();
  return tracksChanged;
}
function finishMarkerBookkeeping(consumedSearchBypass) {
  for (const [addr, m] of liveCtx.searchResultMarkers()) {
    if (liveCtx.markers().has(addr)) {
      liveCtx.searchResultGroup().removeLayer(m);
      liveCtx.searchResultMarkers().delete(addr);
    }
  }

  if (liveCtx.pendingHashSelect && liveCtx.markers().has(liveCtx.pendingHashSelect)) {
    const target = liveCtx.pendingHashSelect;
    liveCtx.pendingHashSelect = null;
    if (!liveCtx.selectedTracks().has(target)) liveCtx.toggleSelection(target, false);
    liveCtx.revealMapForListAction();
    liveCtx.openAircraftOnMap(target);
  }
  for (const addr of consumedSearchBypass) liveCtx.oneTimeSearchBypass().delete(addr);
}

export function initLiveMarkers(c) {
  liveCtx = c;
}

export { s3dMarkerSizeFactor, ensureS3dMarkerFx, clear3DReplayFollowMarkers, s3dLabelGridCells, sync3DSatLabels, ensureMarkerSmoothRaf, syncS3dMarkerPrefs, setS3dMarkerSize, showLastKnownAlertMarker, isActiveSelectionMarker, selectedTypeLabels, ensureSearchResultMarker, syncLiveMarkers, finishMarkerBookkeeping };
