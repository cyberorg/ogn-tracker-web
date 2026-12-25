// Mobile list sheet and touch navigation: list mode + history entry, the
// up-swipe to open the list, and the down-swipe back to the map from pinned
// chrome or an overscrolled section list. Extracted from app.js Dec 20 2026.
// initMobileUi(ctx) receives the live map/sidebar helpers; state is exported
// back for the rest of the app and the G bridge.

const $ = id => document.getElementById(id);

let ctx = null;

// The list sheet state: true while the mobile list is pinned over the map.
let listMode = false;

// Once the page reaches the sidebar top on mobile, lock the document and let
// only #aircraftList scroll. The pinned chrome keeps the status/filters/section
// head visible; returning to the map is possible only from a downward swipe
// that starts on the pinned header/chrome.
const rootEl = document.documentElement;
let listModeDocTop = 0;
let listModeExitGuard = false;
const LIST_ANIM_MS = 240;
let listModeAnimTimer = null;

// Opening the list adds a history entry. The device/browser back button then
// consumes that entry and closes the sheet instead of leaving the page.
const LIST_HISTORY_STATE_KEY = 'ognTrackerList';
let listHistoryActive = false;
let listHistoryIgnorePop = false;

function pushListHistoryEntry() {
  if (listHistoryActive || typeof history === 'undefined' || typeof history.pushState !== 'function') return;
  const state = history.state && typeof history.state === 'object' ? history.state : {};
  history.pushState({ ...state, [LIST_HISTORY_STATE_KEY]: true }, '', location.href);
  listHistoryActive = true;
}

function retireListHistoryEntry() {
  if (!listHistoryActive || typeof history === 'undefined' || typeof history.back !== 'function') return;
  listHistoryActive = false;
  listHistoryIgnorePop = true;
  history.back();
}

window.addEventListener('popstate', event => {
  if (listHistoryIgnorePop) {
    listHistoryIgnorePop = false;
    return;
  }
  const wasListEntry = listHistoryActive || !!(event.state && event.state[LIST_HISTORY_STATE_KEY]);
  if (!wasListEntry) return;
  listHistoryActive = false;
  if (listMode) exitListMode(true);
});

function clearListModeAnimTimer() {
  if (listModeAnimTimer !== null) {
    clearTimeout(listModeAnimTimer);
    listModeAnimTimer = null;
  }
}

function enterListMode() {
  if (listMode || !ctx.compactMenuQuery.matches) return;
  const sidebar = $('aircraftSidebar');
  if (!sidebar) return;
  clearListModeAnimTimer();
  const scrollTop = window.scrollY || window.pageYOffset || 0;
  listModeDocTop = sidebar.getBoundingClientRect().top + scrollTop;
  listMode = true;
  pushListHistoryEntry();
  // Leave the document where it is: the fixed sheet slides over the map that
  // is already on screen, instead of jumping down to the list's flow position.
  rootEl.classList.remove('list-exit', 'list-snap');
  rootEl.classList.add('list-mode', 'list-enter', 'list-snap');
  ctx.sync3DMapVisibility();
  if (ctx.listScrollerEl) ctx.listScrollerEl.scrollTop = 0;
  ctx.syncStickyTop();
  ctx.syncScrollListTopBtn();
  // Commit the offscreen translateY(100%) start state with transitions
  // disabled. Adding list-enter with the transition active itself starts a
  // none -> 100% transition; removing it immediately reverses a just-started
  // transition, so entry felt different from exit. With list-snap suppressing
  // the transition during setup, both directions now animate from a committed
  // 100% to 0 with the same 240 ms duration and easing in the same JS task.
  void sidebar.offsetWidth;
  rootEl.classList.remove('list-enter', 'list-snap');
}

function exitListMode(returnToMap) {
  retireListHistoryEntry();
  if (!listMode) return;
  listMode = false;
  ctx.syncScrollListTopBtn();
  rootEl.classList.remove('list-enter');
  rootEl.classList.add('list-exit');
  clearListModeAnimTimer();
  listModeAnimTimer = setTimeout(() => {
    listModeAnimTimer = null;
    // Snap back to normal flow without animating the sheet's exit transform.
    rootEl.classList.add('list-snap');
    rootEl.classList.remove('list-mode', 'list-exit');
    requestAnimationFrame(() => rootEl.classList.remove('list-snap'));
    ctx.syncStickyTop();
    ctx.sync3DMapVisibility();
    if (returnToMap) {
      // Only scroll once the document is unlocked again, so smooth scroll works.
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        ctx.map().invalidateSize({ pan: false, animate: false });
        ctx.resize3D();
      });
    }
  }, LIST_ANIM_MS);
  listModeExitGuard = true;
}

function isEditableTarget(el) {
  return !!el && (el.matches('input, textarea, select') || el.isContentEditable === true);
}

function syncListMode() {
  if (!ctx.compactMenuQuery.matches) {
    if (listMode) exitListMode(false);
    listModeExitGuard = false;
    return;
  }
  const scrollTop = window.scrollY || window.pageYOffset || 0;
  if (listModeExitGuard) {
    if (scrollTop < listModeDocTop - 40) listModeExitGuard = false;
    return;
  }
  if (listMode) return;
  // Focusing a form field can make iOS scroll the document. That must not be
  // mistaken for the user scrolling down to the aircraft list.
  if (isEditableTarget(document.activeElement)) return;
  const sidebar = $('aircraftSidebar');
  if (!sidebar) return;
  const sidebarTop = sidebar.getBoundingClientRect().top + scrollTop;
  if (scrollTop >= sidebarTop - 8) enterListMode();
}

// Mobile-only: ANY upward swipe starting outside the map (Leaflet #map or the
// MapLibre #map3d overlay) opens the same full-height list panel as the map's
// down arrow, but only while the map is still on screen. Once it has scrolled
// away, normal (desktop-like) scrolling resumes. A swipe starting on the map
// canvas itself also opens the list when it starts within the bottom-edge
// strip of the map wrap (MAP_BOTTOM_EDGE_SWIPE_PX) — the counterpart to the
// down arrow pinned at the map's bottom; mid-map swipes still pan the map.
let outsideSwipe = null;
let suppressOutsideClick = false;
let suppressOutsideClickTimer = null;
const OUTSIDE_SWIPE_PX = 40;
const MAP_BOTTOM_EDGE_SWIPE_PX = 28;
const SUPPRESS_OUTSIDE_CLICK_MS = 180;

function clearOutsideClickSuppression() {
  suppressOutsideClick = false;
  if (suppressOutsideClickTimer !== null) {
    clearTimeout(suppressOutsideClickTimer);
    suppressOutsideClickTimer = null;
  }
}
function suppressNextOutsideClick() {
  if (suppressOutsideClickTimer !== null) clearTimeout(suppressOutsideClickTimer);
  suppressOutsideClick = true;
  suppressOutsideClickTimer = setTimeout(clearOutsideClickSuppression, SUPPRESS_OUTSIDE_CLICK_MS);
}
// A fresh deliberate touch ends the post-swipe suppression window immediately.
document.addEventListener('touchstart', clearOutsideClickSuppression, { passive: true, capture: true });

function triggerOutsideSwipe() {
  suppressNextOutsideClick();
  ctx.revealAircraftList($('aircraftSidebar'));
}

document.addEventListener('touchstart', (e) => {
  outsideSwipe = null;
  if (ctx.overlayEl()?.classList.contains('show')) return;
  if (!ctx.compactMenuQuery.matches || e.touches.length !== 1) return;
  const t = e.touches[0];
  const el = t.target instanceof Element ? t.target : null;
  if (!el || el.closest('#mapAttribution')) return;
  // On the map itself, only a bottom-edge start on the canvas/panes arms the
  // swipe — controls, buttons and markers-with-controls keep their behaviour.
  let mapEdgeSwipe = false;
  if (el.closest('#map') || el.closest('#map3d')) {
    if (el.closest('button, a, input, select, textarea, .leaflet-control, .maplibregl-ctrl')) return;
    const wrapRect = $('mapWrap')?.getBoundingClientRect();
    if (!wrapRect || t.clientY < wrapRect.bottom - MAP_BOTTOM_EDGE_SWIPE_PX) return;
    mapEdgeSwipe = true;
  }
  // Touches on form fields and open overlay panels are for editing/using those
  // controls, not for the swipe-up gesture that opens the aircraft list.
  if (isEditableTarget(el) || el.closest('#mapFilterPanel') || el.closest('#toolbarMenuPanel') ||
      el.closest('#shortcutsModal') || el.closest('#competitionsModal') || el.closest('#searchPanel') ||
      el.closest('#windAloftChip') || el.closest('.skewt-panel') || el.closest('.radio-panel') || el.closest('#trackProfilePanel') ||
      el.closest('#profilePanel') || el.closest('#profileLauncher') || el.closest('#compReplayTop10') ||
      el.closest('#watchHud') || el.closest('.leaflet-control-watch-hud') ||
      el.closest('#replayBar')) return;
  // In list mode the document is locked and only the list scrolls. Before
  // that, stop arming once the sidebar top is reached (8px tolerance).
  if (listMode) return;
  const sidebar = $('aircraftSidebar');
  if (!sidebar) return;
  const scrollTop = window.scrollY || window.pageYOffset || 0;
  const sidebarTop = sidebar.getBoundingClientRect().top + scrollTop;
  if (scrollTop >= sidebarTop - 8) return;
  outsideSwipe = { x: t.clientX, y: t.clientY, lastX: t.clientX, lastY: t.clientY, fired: false, mapEdge: mapEdgeSwipe };
}, { passive: true, capture: true });

document.addEventListener('touchmove', (e) => {
  if (ctx.overlayEl()?.classList.contains('show')) { outsideSwipe = null; return; }
  if (!outsideSwipe || outsideSwipe.fired || e.touches.length !== 1) return;
  const t = e.touches[0];
  outsideSwipe.lastX = t.clientX;
  outsideSwipe.lastY = t.clientY;
  if (t.clientY - outsideSwipe.y > -4) return;
  // Block the UA from claiming this as a native scroll (which would send
  // touchcancel instead of touchend) before it has a chance to start.
  if (e.cancelable) e.preventDefault();
  // A map-edge swipe must not also pan the map: stop the move here, in the
  // capture phase, before Leaflet/MapLibre canvas handlers see it.
  if (outsideSwipe.mapEdge) e.stopPropagation();
}, { passive: false, capture: true });

// MapLibre pans on Pointer Events, which touchmove stopPropagation cannot
// reach — mirror the block for the pointer stream of the same touch.
document.addEventListener('pointermove', (e) => {
  if (!outsideSwipe?.mapEdge || outsideSwipe.fired || e.pointerType !== 'touch') return;
  outsideSwipe.lastX = e.clientX;
  outsideSwipe.lastY = e.clientY;
  if (e.clientY - outsideSwipe.y > -4) return;
  if (e.cancelable) e.preventDefault();
  e.stopPropagation();
}, { passive: false, capture: true });

function finishOutsideSwipe(e) {
  const swipe = outsideSwipe;
  outsideSwipe = null;
  if (!swipe || !ctx.compactMenuQuery.matches || swipe.fired) return;
  const changed = e.changedTouches && e.changedTouches[0];
  const y = changed ? changed.clientY : swipe.lastY;
  if (y - swipe.y > -OUTSIDE_SWIPE_PX) return;
  // A map-edge start is also a pan start, so require an upward-dominant swipe
  // there (diagonal/horizontal pans from the bottom strip still pan the map).
  if (swipe.mapEdge) {
    const x = changed ? changed.clientX : swipe.lastX;
    if (Math.abs(x - swipe.x) > Math.abs(y - swipe.y)) return;
  }
  swipe.fired = true;
  triggerOutsideSwipe();
}
document.addEventListener('touchend', finishOutsideSwipe, { passive: true, capture: true });
document.addEventListener('touchcancel', finishOutsideSwipe, { passive: true, capture: true });

// A swipe must not also activate the element it started on (header tap, button).
document.addEventListener('click', (e) => {
  if (!suppressOutsideClick) return;
  clearOutsideClickSuppression();
  e.preventDefault();
  e.stopPropagation();
}, true);

// Returning to the map is deliberately limited to the pinned area. A downward
// swipe inside the aircraft list only scrolls/bounces that list; it never
// unlocks the page. In list mode the header is hidden, so the status row with
// its up arrow is part of the pinned chrome alongside the sidebar chrome.
function inPinnedChrome(el) {
  if (!el) return false;
  // Alerts/Starred/Competition live inside one scroll container: a downward
  // pull there must scroll that container first (see listBackSwipe below),
  // not exit the list panel.
  if (el.closest('.sidebar-sections')) return false;
  return !!(el.closest('#siteHeader') || el.closest('.sidebar-chrome') ||
    el.closest('.status-row'));
}

let chromeBackSwipe = null;

document.addEventListener('touchstart', (e) => {
  chromeBackSwipe = null;
  if (ctx.overlayEl()?.classList.contains('show')) return;
  if (!listMode || e.touches.length !== 1) return;
  const t = e.touches[0];
  const el = t.target instanceof Element ? t.target : null;
  if (!inPinnedChrome(el)) return;
  chromeBackSwipe = { y: t.clientY, lastY: t.clientY, fired: false };
}, { passive: true, capture: true });

document.addEventListener('touchmove', (e) => {
  if (ctx.overlayEl()?.classList.contains('show')) { chromeBackSwipe = null; return; }
  if (!chromeBackSwipe || chromeBackSwipe.fired || e.touches.length !== 1) return;
  const t = e.touches[0];
  chromeBackSwipe.lastY = t.clientY;
  if (t.clientY - chromeBackSwipe.y < 4) return;
  if (e.cancelable) e.preventDefault();
}, { passive: false, capture: true });

function finishChromeBackSwipe(e) {
  const swipe = chromeBackSwipe;
  chromeBackSwipe = null;
  if (!swipe || !listMode || swipe.fired) return;
  const changed = e.changedTouches && e.changedTouches[0];
  const y = changed ? changed.clientY : swipe.lastY;
  if (y - swipe.y < OUTSIDE_SWIPE_PX) return;
  swipe.fired = true;
  suppressNextOutsideClick();
  exitListMode(true);
}
document.addEventListener('touchend', finishChromeBackSwipe, { passive: true, capture: true });
document.addEventListener('touchcancel', finishChromeBackSwipe, { passive: true, capture: true });

// Once the shared section scroller has been pulled back to its top, the next
// downward swipe is an overscroll and returns to the map like the chrome swipe.
// A downward pull scrolls the container first; only at scrollTop <= 1 does it
// exit. This covers all four sections, including the aircraft list.
let listBackSwipe = null;
const sidebarSectionsEl = document.querySelector('.sidebar-sections');
sidebarSectionsEl?.addEventListener('touchstart', e => {
  listBackSwipe = null;
  if (ctx.overlayEl()?.classList.contains('show')) return;
  if (!listMode || e.touches.length !== 1) return;
  if (sidebarSectionsEl.scrollTop > 1) return;
  const t = e.touches[0];
  listBackSwipe = { y: t.clientY, lastY: t.clientY, fired: false };
}, { passive: true, capture: true });

document.addEventListener('touchmove', e => {
  if (ctx.overlayEl()?.classList.contains('show')) { listBackSwipe = null; return; }
  if (!listBackSwipe || listBackSwipe.fired || e.touches.length !== 1) return;
  const t = e.touches[0];
  listBackSwipe.lastY = t.clientY;
  if (t.clientY - listBackSwipe.y < 4) return;
  if (e.cancelable) e.preventDefault();
}, { passive: false, capture: true });

function finishListBackSwipe(e) {
  const swipe = listBackSwipe;
  listBackSwipe = null;
  if (!swipe || !listMode || swipe.fired) return;
  const changed = e.changedTouches && e.changedTouches[0];
  const y = changed ? changed.clientY : swipe.lastY;
  if (y - swipe.y < OUTSIDE_SWIPE_PX) return;
  swipe.fired = true;
  suppressNextOutsideClick();
  exitListMode(true);
}
document.addEventListener('touchend', finishListBackSwipe, { passive: true, capture: true });
document.addEventListener('touchcancel', finishListBackSwipe, { passive: true, capture: true });

export function initMobileUi(c) {
  ctx = c;
  $('listBackToMap')?.addEventListener('click', () => exitListMode(true));
  window.addEventListener('scroll', syncListMode, { passive: true });
  window.addEventListener('resize', syncListMode);
  syncListMode();
}

export { rootEl, listMode, listModeDocTop, listModeExitGuard, LIST_ANIM_MS, listModeAnimTimer, LIST_HISTORY_STATE_KEY, listHistoryActive, listHistoryIgnorePop, pushListHistoryEntry, retireListHistoryEntry, clearListModeAnimTimer, enterListMode, exitListMode, isEditableTarget, syncListMode, outsideSwipe, suppressOutsideClick, suppressOutsideClickTimer, OUTSIDE_SWIPE_PX, MAP_BOTTOM_EDGE_SWIPE_PX, SUPPRESS_OUTSIDE_CLICK_MS, clearOutsideClickSuppression, suppressNextOutsideClick, triggerOutsideSwipe, finishOutsideSwipe, inPinnedChrome, chromeBackSwipe, finishChromeBackSwipe, listBackSwipe, finishListBackSwipe, sidebarSectionsEl };
