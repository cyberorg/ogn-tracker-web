// WebGL recovery: context-loss recovery, resume handling and the 3D health
// watchdog with its recreation budget. Extracted from app.js Dec 21 2026. Live
// state stays in app.js and is reached through ctx accessors.

let ctx = null;

function bindWebglContextRecovery(canvas) {
  if (!canvas || canvas._ognCtxRecoveryBound) return;
  canvas._ognCtxRecoveryBound = true;
  // The lost/restored state is global, but listeners live per-canvas: a stale
  // canvas from a recreated map must not poison the new map's state (its
  // removal can fire a late webglcontextlost). Only the current map's canvas
  // reports.
  const isCurrentCanvas = () => { try { return ctx.map3d?.getCanvas?.() === canvas; } catch (_) { return false; } };
  canvas.addEventListener('webglcontextlost', e => {
    if (!isCurrentCanvas()) return;
    e.preventDefault();
    ctx.s3dContextLost = true;
    ctx.s3dContextLostAtMs = Date.now();
    // Escalation check in case the browser never restores this context.
    s3dScheduleHealthRecheck(16000);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!isCurrentCanvas()) return;
    ctx.s3dContextLost = false;
    ctx.s3dContextLostAtMs = 0;
    recoverAfterResume();
  });
}
function s3dContextIsLost() {
  // Once the arrow layer exists its GL context is the shared MapLibre context:
  // trust the ground truth over the event flag (which can be stale).
  try { const gl = ctx.s3dArrowLayer?._gl; if (gl) return !!gl.isContextLost?.(); } catch (_) {}
  return ctx.s3dContextLost;
}
function s3dScheduleHealthRecheck(delayMs) {
  if (ctx.s3dHealthRecheckTimer) clearTimeout(ctx.s3dHealthRecheckTimer);
  ctx.s3dHealthRecheckTimer = setTimeout(() => {
    ctx.s3dHealthRecheckTimer = null;
    s3dCheck3DHealth('recheck');
  }, delayMs);
}
function s3dCheck3DHealth(source) {
  if (!ctx.map3d || !ctx.map3dActive() || ctx._s3dRecreating3D) return;
  const now = Date.now();
  const lost = s3dContextIsLost();
  let canvas = null;
  try { canvas = ctx.map3d.getCanvas?.(); } catch (_) {}
  if (ctx.map3dReady && !lost) {
    if (canvas && (canvas.width === 0 || canvas.height === 0)) {
      if (!ctx.s3dZeroSizeSinceMs) ctx.s3dZeroSizeSinceMs = now;
      try { ctx.resize3D(); } catch (_) {}
      try { ctx.map3d.triggerRepaint?.(); } catch (_) {}
      if (now - ctx.s3dZeroSizeSinceMs > 10000) s3dRecreate3DMap('zero-size canvas');
      else s3dScheduleHealthRecheck(5000);
      return;
    }
    if (ctx.s3dHealthRecheckTimer) { clearTimeout(ctx.s3dHealthRecheckTimer); ctx.s3dHealthRecheckTimer = null; }
    ctx.s3dZeroSizeSinceMs = 0;
    ctx.s3dNotReadySinceMs = 0;
    ctx.s3dStyleRetryAtMs = 0;
    ctx.s3dRecreate3DCount = 0;
    return;
  }
  if (lost) {
    const lostFor = now - (ctx.s3dContextLostAtMs || ctx.s3dNotReadySinceMs || ctx.s3dMapCreatedAtMs() || now);
    if (lostFor > 15000) s3dRecreate3DMap('context lost');
    else s3dScheduleHealthRecheck(4000);
    return;
  }
  const stuckFor = now - (ctx.s3dNotReadySinceMs || ctx.s3dMapCreatedAtMs() || now);
  if (!ctx.s3dStyleRetryAtMs && stuckFor > 15000) ctx.s3dRetry3DStyleLoad();
  else if (stuckFor > 45000) {
    let styleLoaded = false;
    try { styleLoaded = !!ctx.map3d.isStyleLoaded?.(); } catch (_) {}
    s3dRecreate3DMap(`style never loaded (${Math.round(stuckFor / 1000)}s, styleLoaded=${styleLoaded})`);
  }
  else s3dScheduleHealthRecheck(4000);
}
async function s3dRecreate3DMap(reason) {
  if (ctx._s3dRecreating3D || !ctx.map3d || !ctx.map3dActive()) return;
  if (ctx.s3dRecreate3DCount >= 2) {
    if (!ctx.s3dRecreateToastShown) {
      ctx.s3dRecreateToastShown = true;
      ctx.showToast('3D map could not start. Refresh the page to recover.');
    }
    return;
  }
  ctx._s3dRecreating3D = true;
  ctx.s3dRecreate3DCount++;
  if (ctx.s3dHealthRecheckTimer) { clearTimeout(ctx.s3dHealthRecheckTimer); ctx.s3dHealthRecheckTimer = null; }
  console.warn(`Recreating 3D map (${reason})`);
  let cam = null;
  try {
    const c = ctx.map3d.getCenter?.();
    if (c) cam = { center: [c.lng, c.lat], zoom: ctx.map3d.getZoom?.(), pitch: ctx.map3d.getPitch?.(), bearing: ctx.map3d.getBearing?.() };
  } catch (_) {}
  ctx.s3dRecreatedCamera = cam;
  ctx.s3dStyleSwapSeq++;
  ctx.s3dClearStartupWatchdog();
  const oldMap = ctx.map3d;
  ctx.map3d = null;
  ctx.map3dReady = false;
  ctx.s3dArrowLayer = null;
  ctx.s3dContextLost = false;
  ctx.s3dContextLostAtMs = 0;
  ctx.s3dStyleRetryAtMs = 0;
  ctx.s3dZeroSizeSinceMs = 0;
  try { oldMap.remove?.(); } catch (_) {}
  try { ctx.compass3DControl().getContainer()?.replaceChildren?.(); } catch (_) {}
  try { ctx.s3dInvalidateTerrainCaches(); } catch (_) {}
  const el3d = ctx.$('map3d');
  if (el3d) el3d.hidden = false;
  try {
    await ctx.ensure3DMap();
    ctx.sync3DMapVisibility();
    ctx.resize3D();
  } catch (err) {
    console.warn('3D map recreation failed:', err);
  } finally {
    ctx._s3dRecreating3D = false;
  }
}
function recoverAfterResume() {
  try { ctx.map().invalidateSize({ pan: false }); } catch (_) {}
  try { ctx.resize3D(); } catch (_) {}
  try { ctx.s3dInvalidateViewportSize(); } catch (_) {}
  try { ctx.s3dMarkerGeoJsonSig = ''; } catch (_) {}
  for (const item of ctx.map3dDomMarkers().values()) {
    item.s3dProjFrame = -1;
    item.s3dProjX = undefined;
    item.s3dProjY = undefined;
    item.s3dLastDisplay = null;
  }
  ctx.s3dProjectionFrame++;
  try { ctx.syncAll3DData(); } catch (_) {}
  try { ctx.s3dUpdateDomMarkerPositions(); } catch (_) {}
  try { ctx.map3d?.triggerRepaint?.(); } catch (_) {}
  try { ctx.ensureMarkerSmoothRaf(); } catch (_) {}
  try { s3dCheck3DHealth('resume'); } catch (_) {}
}

export function initWebglRecovery(c) {
  ctx = c;
}

export { bindWebglContextRecovery, s3dContextIsLost, s3dScheduleHealthRecheck, s3dCheck3DHealth, s3dRecreate3DMap, recoverAfterResume };
