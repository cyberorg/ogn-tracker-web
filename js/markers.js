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
