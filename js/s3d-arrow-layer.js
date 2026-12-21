// 3D arrowheads layer: the custom MapLibre layer that hosts the Three.js marker
// scene (models, tracks, airspace/task groups, lighting and sky environment).
// Extracted from app.js Dec 21 2026. Live state stays in app.js and is reached
// through ctx accessors.

let ctx = null;

function s3dCreateArrowLayer() {
  const THREE = ctx.s3dThree();
  if (!THREE) return null;
  const lines = {
    tracks: new THREE.Group(),
    replay: new THREE.Group(),
    progress: new THREE.Group(),
    stations: new THREE.Group()
  };
  const airspaceGroup = new THREE.Group();
  airspaceGroup.name = 'airspace';
  const taskGroup = new THREE.Group();
  taskGroup.name = 'task';
  return {
    id: ctx.S3D_ARROWHEADS(),
    type: 'custom',
    renderingMode: '3d',
    models: new Map(),
    lines,
    airspaceGroup,
    taskGroup,
    // Reused every frame: MapLibre renders continuously, so allocating these
    // per marker/frame is avoidable garbage collection pressure.
    _scratchMatrix: new THREE.Matrix4(),
    _scratchScale: new THREE.Vector3(),
    _scratchRotation: new THREE.Matrix4(),
    _scratchRotation2: new THREE.Matrix4(),
    _scratchRotation3: new THREE.Matrix4(),
    _seenKeys: new Set(),
    lastLineZoom: null,
    onAdd(map, gl) {
      this.map = map;
      this.camera = new THREE.Camera();
      this.scene = new THREE.Scene();
      // World-space lighting for the hi-detail selected model. The other marker
      // models use MeshBasicMaterial, so these lights do not change them. The
      // sun light is driven from the real solar position every frame
      // (s3dUpdateSceneSun); these values are just the pre-first-frame state.
      // The hemisphere sky axis MUST be +z: this scene is Z-up, and the default
      // (0,1,0) points along the north/south horizontal, giving horizontal
      // wing surfaces a 50/50 sky/ground mix instead of the white sky fill.
      const hemi = new THREE.HemisphereLight(0xffffff, 0x2a3542, 0.55);
      hemi.position.set(0, 0, 1);
      const sun = new THREE.DirectionalLight(0xffffff, 2.0);
      sun.position.set(-0.45, -0.7, 1.0);
      const fill = new THREE.DirectionalLight(0xffffff, 0.25);
      fill.position.set(0.75, 0.45, 0.35);
      this.scene.add(hemi, sun, fill);
      this._sun = sun; this._hemi = hemi; this._fill = fill;
      this.scene.add(lines.tracks, lines.replay, lines.progress, lines.stations, airspaceGroup, taskGroup);
      this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      this._gl = gl;
      this.renderer.autoClear = false;
      // Procedural sky environment for the hi-detail model's clearcoat and
      // canopy (unlit marker materials ignore it). Painted per pixel to this
      // scene's axes and repainted whenever the real sun moves; the generator
      // is kept alive for those throttled regenerations.
      try {
        const sky = document.createElement('canvas');
        // 512x256 equirect feeds PMREM's ~256-px face resolution, keeping the
        // horizon and the few-degree sun disc crisp in reflections.
        sky.width = 512; sky.height = 256;
        this._sky = { canvas, ctx: sky.getContext('2d') };
        this._pmrem = new THREE.PMREMGenerator(this.renderer);
        ctx.s3dPaintSkyEnv(this, Math.PI * 0.75, 40 * ctx.S3D_RAD(), 1);
        const tex = new THREE.CanvasTexture(sky);
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        this.scene.environment = this._pmrem.fromEquirectangular(tex).texture;
        tex.dispose();
      } catch (_) {}
    },
    render(gl, args) {
      if (ctx.map3dPaused()) return;
      // Clustered bulk and full 3D markers are mutually exclusive; never render both.
      if (ctx.s3dBulkZoomActive()) {
        // In bulk mode only priority markers exist as full DOM/WebGL markers.
        // Render their models (e.g. the selected sailplane) instead of hiding
        // everything; the rest of the fleet stays in the clustered source.
        const hasPriority = [...ctx.map3dDomMarkers().values()].some(it =>
          it.el && (it.el.classList.contains('selected') ||
            it.el.classList.contains('focused') ||
            it.el.classList.contains('starred') ||
            ctx.isEmergency(it.popupData || {})));
        if (!hasPriority) {
          for (const m of this.models.values()) m.visible = false;
          ctx.s3dUpdateDomMarkerPositions();
          return;
        }
      }

      const matrix = args?.defaultProjectionData?.mainMatrix;
      if (!matrix || !this.renderer || !this.scene || !ctx.map3dDomMarkers()) return;
      const _rtNow = performance.now();
      if (ctx.s3dRenderLastEndMs()) {
        const _gap = _rtNow - ctx.s3dRenderLastEndMs();
        ctx.s3dRenderGapEmaMs = ctx.s3dRenderGapEmaMs ? ctx.s3dRenderGapEmaMs * 0.9 + _gap * 0.1 : _gap;
      }
      const _rt0 = _rtNow;
      let _rtDomMs = 0;
      ctx.s3dCountFrame();
      // Solar-real lighting rig: the fixed "summer afternoon" sun (see
      // s3dUpdateSceneSun). Trig per frame is trivial; the env repaint inside
      // is throttled by a quantized signature.
      try {
        ctx.s3dUpdateSceneSun(this, this.map.getCenter().lat);
      } catch (_) {}
      ctx.s3dResizeThreeLines(this.map.getZoom());
      const seen = this._seenKeys;
      seen.clear();
      // One frame token for every marker projected by this WebGL render, so the
      // DOM marker pass can reuse the exact same screen points.
      const projectionFrame = ++ctx.s3dProjectionFrame;
      // Canvas size is read once per WebGL frame; every marker projection and
      // DOM-position pass below reuses it instead of forcing layout per marker.
      ctx.s3dInvalidateViewportSize();
      ctx.s3dViewportSize();
      ctx.setMainMatrix(matrix);

      // Render identical 3D WebGL models in both 3D terrain and globe modes.
      for (const [key, item] of ctx.map3dDomMarkers().entries()) {
        if (!Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
        seen.add(key);
        let rLon = item.lon, rLat = item.lat, rAlt = item.alt;
        const smooth = ctx.isFollowedLiveMarker(item) ? ctx.liveFollowSmooth() : null;
        const replaySmooth = (ctx.replayActive() && ctx.replayFollowAddress() && (key === `rfocus:active` || key === `rpts:${ctx.replayFollowAddress()}`))
          ? (window.__replayCourseSmooth ||= {}) : null;
        {
          const pos = ctx.s3dEffectiveMarkerPos(item);
          if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
            rLat = pos.lat; rLon = pos.lon; if (pos.alt != null) rAlt = pos.alt;
          }
        }
        // At close zoom the marker model is large in world units. Lift moving
        // aircraft a little further above the terrain so low-altitude gliders
        // do not clip into hillsides. Stationary/landed aircraft must stay on
        // the ground instead of floating above it. The DOM overlay projects
        // through s3dMarkerClearanceForItem() so both agree on the altitude.
        const markerClearance = ctx.s3dMarkerClearanceForItem(item);
        const elevation = ctx.autoGlobeActive() ? 0 : ctx.s3dRenderAltitude(rLon, rLat, rAlt, markerClearance, ctx.s3dFpvLiftSkip(item));
        let projectedPt = null;
        if (ctx.autoGlobeActive()) {
          projectedPt = ctx.map3d().project?.([rLon, rLat]);
          if (projectedPt && Number.isFinite(projectedPt.x) && Number.isFinite(projectedPt.y) && ctx.s3dGlobePointOnFront(rLon, rLat, projectedPt)) {
            ctx.s3dSetCachedScreenProjection(item, projectedPt, null, projectionFrame);
          } else {
            projectedPt = null;
            item.s3dProjFrame = -1;
            item.s3dProjX = undefined;
            item.s3dProjY = undefined;
          }
        } else if (matrix) {
          const pt = ctx.s3dProjectMercatorWithMatrix(
            ctx.s3dMercatorX(rLon), ctx.s3dMercatorY(rLat), elevation * ctx.s3dMercatorUnit(rLat), matrix);
          if (pt) {
            projectedPt = pt;
            ctx.s3dSetCachedScreenProjection(item, pt, matrix, projectionFrame);
          }
        }
        // Reuses the cached point above; falls back to its own projection if
        // the WebGL projection matrix is unavailable on this frame. The DOM
        // pass reads s3dEffectiveMarkerPos() itself, so the model and its
        // halo/label/HUD always come from one position source.
        { const _domT0 = performance.now(); ctx.s3dUpdateDomMarkerPosition(item); _rtDomMs += performance.now() - _domT0; }
        // Refreshed once per marker upsert, not once per render frame.
        const type = item.s3dType || ctx.getResolvedType(item.popupData || {});
        let color = item.s3dColor || ctx.s3dResolveColor(ctx.s3dMarkerColor(item), ctx.THEME().accent);
        const zoomNow = Number(this.map.getZoom()) || 14;
        const liveAddr = key.startsWith('live:') ? ctx.canonicalAddress(key.slice(5)) : null;
        const emphasized = !!item.el?.classList?.contains('selected') ||
          !!item.el?.classList?.contains('focused') ||
          (liveAddr && (ctx.selectedTracks().has(liveAddr) ||
            ctx.buddies().has(liveAddr) ||
            ctx.pinnedAircraft().has(liveAddr) ||
            ctx.followedAddress() === liveAddr ||
            ctx.isLiveHudActive(liveAddr)));
        // Off-screen non-emphasized markers keep their old lazy behaviour;
        // emphasized markers get their model built even when the cached
        // projection is stale so the focused aircraft never loses its model.
        if (item.onScreen === false && !emphasized) continue;
        // Focused gliders, paragliders and hang gliders use their track-dot
        // colour so the 3D wing/body matches the list/track marker. Starred
        // aircraft without a selected track fall back to the star colour.
        // Emergency aircraft are the exception: they keep the red from
        // --marker-color.
        const trackDotType = type === 1 || type === 6 || type === 7 || type === 20;
        if (trackDotType && emphasized && liveAddr && !ctx.isEmergency(item.popupData || {})) {
          const track = ctx.selectedTracks().get(liveAddr) || ctx.buddies().get(liveAddr);
          if (track && track.color) color = ctx.s3dResolveColor(track.color, color);
        }
        // Gate: unselected aircraft get no WebGL model below the zoom gate,
        // and stationary (landed) aircraft get none at any zoom — the DOM
        // vector icon replaces the model in both cases, so a wide view or a
        // full ground lineup never builds or draws 3D meshes. Ground stations
        // are landmarks and stay modeled; emphasized aircraft are never gated.
        const gSpeed = Number(item.popupData?.speed);
        const gSeenMs = ctx.displaySeenMs(item.popupData || {});
        const gAgeM = gSeenMs > 0 ? ctx.serverNow() - gSeenMs : NaN;
        const gStale = Number.isFinite(gAgeM) && gAgeM > ctx.liveSeenDotFreshMs(item.popupData || {});
        // Parked Airtribune trackers go quiet for minutes: a stale fix must
        // not resurrect the model for a pilot the device itself reports as
        // landed (FNT79), so device-landed counts even when stale (slow
        // reported speed in the same packet still required).
        const gDeviceLanded = gStale && Number.isFinite(gSpeed) && gSpeed < 5 && ctx.getDisplayStatus(item.popupData || {}) === 'Landed well';
        // A single sub-5 km/h fix is NOT landed: ground speed is airspeed ±
        // wind, and circling in a thermal (or flying upwind) dips under it
        // while clearly airborne. Use the same history-based inference as the
        // 2D icons (sustained low speed + AGL evidence) and veto with a known
        // high AGL, so only genuinely parked aircraft lose their model.
        const gAgl = ctx.rawAglFor(item.popupData || {});
        const gInferredStationary = (!gStale && Number.isFinite(gSpeed) && gSpeed < 5)
          ? ctx.inferActivityFor(item.popupData || {}) === 'Stationary'
          : false;
        const gLanded = gDeviceLanded || (gInferredStationary && !(Number.isFinite(gAgl) && gAgl > 40));
        const isRetrieveMarker = !!(item?.popupData?.address && typeof ctx.compIsRetrieve === 'function' && ctx.compIsRetrieve(item.popupData.address));
        // Car markers (inferred Driving / device Vehicle) and walking markers
        // (FANET/inferred Walking) are DOM markers by design: the van/walker
        // SVG is the 3D marker, so the aircraft model must never cover it -
        // emphasized or not. Retrieve markers stay DOM-only too.
        const isCarMarker = !!item._isCarMarker;
        const isWalkingMarker = !!item._isWalkingMarker;
        const gated = isRetrieveMarker || isCarMarker || isWalkingMarker ||
          (!emphasized && type !== ctx.S3D_STATION_TYPE() &&
            (zoomNow < ctx.S3D_MODEL_ZOOM_GATE() || gLanded));
        if (gated) {
          const hiddenModel = this.models.get(key);
          if (hiddenModel) hiddenModel.visible = false;
          if (item.el) {
            item.el.classList.remove('s3d-model-visible');
            // Size the icon like the model would be: the same zoom shrink as
            // the WebGL marker plus the landed and stale states.
            const gatedScale =
              Math.max(0.62, Math.min(1.12, 0.72 + (zoomNow - 10) * 0.055)) *
              (gLanded && !isCarMarker && !isWalkingMarker ? 0.5 : 1) *
              (gStale ? 0.78 : 1) *
              (emphasized ? 1 : ctx.S3D_UNSELECTED_MARKER_SCALE()) * ctx.s3dMarkerSizeFactor();
            item.el.style.setProperty('--marker-scale', gatedScale.toFixed(3));
          }
          continue;
        }
        // Selected/focused/followed aircraft always use their high-detail
        // model; it scales up with zoom so the extra geometry and PBR shading
        // are available at every zoom level. Unselected sailplanes use the
        // same sailplane family at mid quality, flattened into a single unlit
        // mesh (baked shading, two draw calls); every other type uses its own
        // flattened low template above the gate and no model below it or when
        // stationary.
        const lod = emphasized ? 'selectedHi' : 'low';
        const templateKey = ctx.s3dTemplateKey(type, color, lod);
        let model = this.models.get(key);
        if (!model || model.userData.templateKey !== templateKey) {
          if (model) { this.scene.remove(model); ctx.s3dDisposeObject(model); }
          model = ctx.s3dCreateMarkerInstance(type, color, lod);
          if (!model && lod !== 'low') model = ctx.s3dCreateMarkerInstance(type, color, 'low');
          if (!model) continue;
          this.models.set(key, model);
          this.scene.add(model);
          // Fresh children: force the panel-line visibility decision to re-run.
          item._s3dLinesHidden = null;
        }
        model.visible = true;
        if (item.el) item.el.classList.add('s3d-model-visible');
        const fpvHide = (ctx.replayActive() && ctx.replayFpvActive() && key === 'rfocus:active') ||
          (!ctx.replayActive() && ctx.followFpvActive() && ctx.followedAddress() && key === `live:${ctx.followedAddress()}`);
        if (fpvHide) {
          const hiddenModel = this.models.get(key);
          if (hiddenModel) hiddenModel.visible = false;
          if (item.el) { item.el.style.display = 'none'; item.s3dLastDisplay = 'none'; }
          continue;
        }
        if (item.onScreen === false) {
          const hiddenModel = this.models.get(key);
          if (hiddenModel) hiddenModel.visible = false;
          continue;
        }
        const mcX = ctx.s3dMercatorX(rLon), mcY = ctx.s3dMercatorY(rLat);
        // Convert the model to a fixed on-screen size at every zoom. The
        // template's bounding size and per-model pixel size keep each marker
        // consistent while its origin stays at lat/lon/alt.
        const metersPerPixel = 40075016.686 * Math.cos(rLat * Math.PI / 180) /
          (512 * Math.pow(2, this.map.getZoom()));
        const unit = ctx.s3dMercatorUnit(rLat);
        const mcZ = elevation * unit;
        const baseMarkerPx = model.userData.markerPx ?? ctx.S3D_ARROW_PX();
        // Keep the model readable without letting it dominate: modest zoom
        // scaling plus a slight boost for the selected/followed aircraft.
        const zoomScale = Math.max(0.62, Math.min(1.12, 0.72 + (zoomNow - 10) * 0.055));
        const nowS = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        // Unselected traffic eases to 90% of the selected marker size; the
        // eased scale also gives a smooth grow/shrink on selection changes.
        // Ground stations are not aircraft and keep their full marker.
        const unselectedScale = type === ctx.S3D_STATION_TYPE() ? 1 : ctx.S3D_UNSELECTED_MARKER_SCALE();
        const sizeFactor = type === ctx.S3D_STATION_TYPE() ? 1 : ctx.s3dMarkerSizeFactor();
        const targetSel = emphasized ? ctx.S3D_SELECTED_MARKER_SCALE() : unselectedScale;
        if (!Number.isFinite(item._sizeScale)) item._sizeScale = targetSel;
        else {
          const dtS = Math.max(0.016, Math.min(0.2, (nowS - (item._sizeAt || nowS)) / 1000));
          item._sizeScale += (targetSel - item._sizeScale) * (1 - Math.exp(-dtS / 0.12));
        }
        item._sizeAt = nowS;
        const modelSeenMs = ctx.displaySeenMs(item.popupData || {});
        const ageM = modelSeenMs > 0 ? ctx.serverNow() - modelSeenMs : NaN;
        const staleModel = Number.isFinite(ageM) && ageM > ctx.liveSeenDotFreshMs(item.popupData || {});
        const speedModel = Number(item.popupData?.speed);
        // Landed/stationary aircraft are drawn at half size in 3D so they do not
        // read as airborne traffic; ground stations keep their full marker.
        const landedModel = type !== ctx.S3D_STATION_TYPE() && !staleModel &&
          Number.isFinite(speedModel) && speedModel < 5;
        const landedScale = landedModel ? 0.5 : 1;
        const dimModel = staleModel ? 0.78 : 1;
        // Both branches share the fleet zoomScale; emphasized keeps a constant
        // 1.34x ratio vs unselected (1.206 vs 0.9 eased scales) at every zoom.
        // Emphasized sizing uses the type base px (the selectedHi template's
        // hardcoded 72 would shrink sailplanes); stations keep template sizing.
        const emphBasePx = type === ctx.S3D_STATION_TYPE() ? baseMarkerPx
          : type === 1 ? ctx.S3D_GLIDER_PX()
          : type === 6 ? ctx.S3D_HANG_GLIDER_PX()
          : (type === 7 || type === 20) ? ctx.S3D_PARAGLIDER_PX()
          : type === 3 ? ctx.S3D_HELICOPTER_PX()
          : type === 9 ? ctx.S3D_JET_PX()
          : (type === 2 || type === 5 || type === 8) ? ctx.S3D_POWERED_PX()
          : type === 13 ? ctx.S3D_DRONE_PX() : ctx.S3D_ARROW_PX();
        let markerPx = emphasized
          ? emphBasePx * zoomScale * item._sizeScale * landedScale
          : baseMarkerPx * zoomScale * item._sizeScale * dimModel * landedScale;
        markerPx *= sizeFactor;
        // True scale: physical size only (template span -> typical real span),
        // bypassing emphasis/landed/stale size modifiers. Stations exempt;
        // bulk-clustered aircraft use native dots, not models, so exempt too.
        if (ctx.s3dTrueScaleEnabled() && type !== ctx.S3D_STATION_TYPE()) {
          // Fall back to type-derived span/modelId if the cached s3d-models
          // module predates spanX/modelId (stale SW pair) so true scale
          // still applies instead of silently skipping.
          const spanX = Number(model.userData.spanX) || Number(model.userData.modelSize);
          const fallbackId = type === 1 ? 'glider' : type === 6 ? 'hangglider'
            : (type === 7 || type === 20) ? 'paraglider' : type === 3 ? 'helicopter'
            : type === 9 ? 'jet' : (type === 2 || type === 5 || type === 8) ? 'powered'
            : type === 13 ? 'drone' : null;
          const realSpan = ctx.S3D_TRUE_SPAN_M()[model.userData.modelId || fallbackId];
          if (Number.isFinite(spanX) && spanX > 0 && Number.isFinite(realSpan) && metersPerPixel > 0) {
            markerPx = realSpan / metersPerPixel;
          }
        }
        // The DOM halo/label follow the same half-size state and scale ratio.
        // CSS scales from --marker-scale so a routine style refresh cannot undo it.
        const domScale = landedScale * (emphasized ? ctx.S3D_SELECTED_MARKER_SCALE() : unselectedScale) * sizeFactor;
        if (item._s3dDomScale !== domScale) {
          item._s3dDomScale = domScale;
          item.el?.style?.setProperty('--marker-scale', String(domScale));
        }
        const scaleFactor = metersPerPixel * markerPx / model.userData.modelSize;
        // Ease the applied world scale toward its target (same tau as the
        // selection _sizeScale ease above): raw zoom / terrain eye-altitude
        // swings during pan/zoom animations otherwise overshoot for a few
        // frames and markers visibly swell, then settle back.
        let appliedScale = scaleFactor;
        if (Number.isFinite(item._s3dScaleSmooth)) {
          const dtF = Math.max(0.016, Math.min(0.2, (nowS - (item._s3dScaleAt || nowS)) / 1000));
          item._s3dScaleSmooth += (scaleFactor - item._s3dScaleSmooth) * (1 - Math.exp(-dtF / 0.12));
          appliedScale = item._s3dScaleSmooth;
        } else {
          item._s3dScaleSmooth = scaleFactor;
        }
        item._s3dScaleAt = nowS;
        // WebGL line width is always 1 px, so panel/outline lines cannot scale
        // with the model. Once the marker is large they only alias and shimmer,
        // so drop them above this size instead of pretending they scale.
        const hidePanelLines = markerPx >= ctx.S3D_PANEL_LINE_MAX_PX();
        const hideSuspensionLines = markerPx < ctx.S3D_PG_LINES_MIN_PX();
        if (item._s3dLinesHidden !== hidePanelLines || item._s3dSuspHidden !== hideSuspensionLines) {
          item._s3dLinesHidden = hidePanelLines;
          item._s3dSuspHidden = hideSuspensionLines;
          for (const child of model.children) {
            if (!child.isLineSegments) continue;
            child.visible = !hidePanelLines &&
              !(hideSuspensionLines && child.userData?.s3dSuspensionLines);
          }
        }
        let smoothCourse = (smooth && Number.isFinite(smooth.courseDeg)) ? smooth.courseDeg : null;
        // Non-followed live markers already have a turn-rate-limited course in
        // their extrapolation state; using it avoids re-easing the raw packet
        // bearing (which read as a sharp tug on each poll).
        if (smoothCourse == null && !ctx.replayActive() && typeof item.key === 'string' && item.key.startsWith('live:')) {
          const ex = item._liveExtrap;
          if (ex && Number.isFinite(ex.courseDeg)) smoothCourse = ex.courseDeg;
        }
        if (smoothCourse == null && replaySmooth) {
          const target = Number(item.popupData?.course);
          if (Number.isFinite(target)) {
            const t = ((target % 360) + 360) % 360;
            const nowR = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            if (!Number.isFinite(replaySmooth.course)) { replaySmooth.course = t; replaySmooth.at = nowR; }
            else {
              const dtR = Math.max(0.016, Math.min(0.2, (nowR - (replaySmooth.at || nowR)) / 1000));
              replaySmooth.at = nowR;
              let d = ((t - replaySmooth.course + 540) % 360) - 180;
              const step = d * (1 - Math.exp(-dtR / 0.08)); // fluid turning
              replaySmooth.course = ((replaySmooth.course + step) % 360 + 360) % 360;
            }
            smoothCourse = replaySmooth.course;
          }
        }
        let course = smoothCourse;
        const targetCourse = Number(item.popupData?.course);
        if (!Number.isFinite(course) && Number.isFinite(targetCourse)) {
          // Smooth the model heading for every live marker (not just the
          // followed one); raw per-packet course jitters at low speed.
          const nowC = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          if (!Number.isFinite(item._courseSmooth)) {
            item._courseSmooth = targetCourse;
            item._courseAt = nowC;
          } else {
            const dtC = Math.max(0.016, Math.min(0.4, (nowC - (item._courseAt || nowC)) / 1000));
            item._courseAt = nowC;
            const dC = ((targetCourse - item._courseSmooth + 540) % 360) - 180;
            if (Math.abs(dC) > 0.25) {
              item._courseSmooth = ((item._courseSmooth + dC * (1 - Math.exp(-dtC / 0.55))) % 360 + 360) % 360;
            }
          }
          course = item._courseSmooth;
        }
        const rot = Number.isFinite(course) ? -course * Math.PI / 180 : 0;

        // Attitude: nose up/down from climb vs ground speed, bank from the
        // turn rate estimated over a trailing heading window. The window is
        // in track time (replayTsMs in replay, wall time live) so it always
        // spans several fixes at any playback speed: replay heading is
        // piecewise-constant between fixes, and differentiating it frame by
        // frame pulsed the bank between the cap and flat while circling.
        // The windowed rate is pre-smoothed (like the FPV bank) and the
        // output smoothed again, so entry/exit rolls in over ~1-2 s while a
        // sustained turn holds a steady bank.
        const climbMs = Number(item.popupData?.climb);
        const speedKmh = Number(item.popupData?.speed);
        const speedMs = Number.isFinite(speedKmh) ? Math.max(1, speedKmh / 3.6) : null;
        const nowA = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const dtAtt = Math.max(0.016, Math.min(0.2, (nowA - (item._attAt || nowA)) / 1000));
        item._attAt = nowA;
        // The bank history is a REPLAY-time window and the turn rate is a
        // replay-time signal, so the smoothers must advance in replay time
        // too: with wall-time constants a 30x turn is over before the bank
        // has moved (measured: 12 deg/s turn -> 0.2 deg bank).
        const replayTimeScale = (ctx.replayActive() && Number.isFinite(ctx.replaySpeed())) ? Math.max(1, ctx.replaySpeed()) : 1;
        const dtAttEff = dtAtt * replayTimeScale;
        let pitchTarget = 0;
        if (Number.isFinite(climbMs) && Number.isFinite(speedMs)) {
          pitchTarget = Math.max(-0.22, Math.min(0.22, Math.atan2(climbMs, speedMs)));
        }
        const BANK_WINDOW_MS = 6000;
        const bankStamp = ctx.replayActive() ? ctx.replayTsMs() : nowA;
        let rateTrackDegS = 0;
        if (Number.isFinite(course) && Number.isFinite(bankStamp)) {
          const gapWallMs = Number.isFinite(item._bankSampleAt) ? nowA - item._bankSampleAt : Infinity;
          let resetBank = !Array.isArray(item._bankHist) || !item._bankHist.length || !Number.isFinite(item._bankSampleCourse) || gapWallMs > 1500;
          if (!resetBank && ctx.replayActive() && Number.isFinite(item._bankSampleStamp)) {
            const expected = ctx.replayRafId() !== null ? gapWallMs * ctx.replaySpeed() * ctx.replayDirection() : 0;
            if (Math.abs((bankStamp - item._bankSampleStamp) - expected) > 2500) resetBank = true;
          }
          const stampDelta = Number.isFinite(item._bankSampleStamp) ? Math.abs(bankStamp - item._bankSampleStamp) : Infinity;
          // Sample every 100 ms of the SAME clock as the history: the old wall
          // gate was 3 s of replay at 30x, aliasing the rate inside the 6 s
          // window. (Live: bankStamp is wall time, so this is unchanged.)
          if (resetBank || stampDelta >= 100) {
            if (resetBank) {
              item._bankHist = [[bankStamp, course]];
              item._bankUnwrapped = course;
            } else {
              const dU = ((course - item._bankSampleCourse + 540) % 360) - 180;
              item._bankUnwrapped = (Number.isFinite(item._bankUnwrapped) ? item._bankUnwrapped : course) + dU;
              const h = item._bankHist;
              const lastEntry = h[h.length - 1];
              if (lastEntry && lastEntry[0] === bankStamp) lastEntry[1] = item._bankUnwrapped;
              else h.push([bankStamp, item._bankUnwrapped]);
              while (h.length > 1 && Math.abs(bankStamp - h[0][0]) > BANK_WINDOW_MS) h.shift();
              while (h.length > 300) h.shift();
            }
            item._bankSampleCourse = course;
            item._bankSampleAt = nowA;
            item._bankSampleStamp = bankStamp;
          }
          const hNow = item._bankHist;
          if (Array.isArray(hNow) && hNow.length > 1) {
            const spanSec = (hNow[hNow.length - 1][0] - hNow[0][0]) / 1000;
            if (Math.abs(spanSec) >= 0.3) rateTrackDegS = (hNow[hNow.length - 1][1] - hNow[0][1]) / spanSec;
          }
          const dtRate = Math.max(0.016, Math.min(0.2, (nowA - (item._bankRateAt || nowA)) / 1000));
          item._bankRateSmooth = (item._bankRateSmooth || 0) + (rateTrackDegS - (item._bankRateSmooth || 0)) * (1 - Math.exp(-dtRate * replayTimeScale / 1.2));
        } else {
          item._bankRateSmooth = (item._bankRateSmooth || 0) * Math.exp(-dtAttEff / 1.2);
        }
        item._bankRateAt = nowA;
        // Coordinated turn: tan φ = v·ω / g. Tighter turns and higher
        // speeds bank steeper, exactly like a real aircraft; atan
        // saturates instead of snapping and slow aircraft stay flat.
        // The ×1.5 gain on tan φ is visual: paragliders/hang gliders bank
        // well past the coordinated φ in a thermal (brake + pendulum), and
        // at ~10 m/s the pure formula only reaches ~20° — too flat to read.
        // Fast types are already near their caps, so the gain just
        // saturates them smoothly instead of exaggerating.
        const turnRateRad = (item._bankRateSmooth || 0) * Math.PI / 180;
        const vBank = Number.isFinite(speedMs) ? speedMs : 0;
        const bankCap = ctx.s3dBankCapRad(type);
        const bankTarget = Math.max(-bankCap, Math.min(bankCap, Math.atan2(vBank * turnRateRad * 1.5, 9.81)));
        item._pitchSmooth = (item._pitchSmooth || 0) + (pitchTarget - (item._pitchSmooth || 0)) * (1 - Math.exp(-dtAttEff / 0.45));
        item._bankSmooth = (item._bankSmooth || 0) + (bankTarget - (item._bankSmooth || 0)) * (1 - Math.exp(-dtAttEff / 0.8));

        const m = this._scratchMatrix
          .makeTranslation(mcX, mcY, mcZ)
          .scale(this._scratchScale.set(unit * appliedScale, -unit * appliedScale, unit * appliedScale))
          .multiply(this._scratchRotation.makeRotationZ(rot))
          .multiply(this._scratchRotation2.makeRotationX(item._pitchSmooth || 0))
          .multiply(this._scratchRotation3.makeRotationY(item._bankSmooth || 0));
        model.matrixAutoUpdate = false;
        model.matrix.copy(m);
        // Size --halo-px for every modeled marker (not only haloed ones): the
        // name tag's offset derives from it, and the static CSS fallback
        // misplaces tags whenever the apparent model size differs from the
        // base marker px (zoom/pitch). The ring itself stays selected-only
        // via CSS opacity; the variable is harmless on other markers.
        if (!ctx.autoGlobeActive()) {
          ctx.s3dUpdateHaloScale(item, projectedPt, elevation, matrix, mcX, mcY, mcZ, metersPerPixel, unit, markerPx);
        }
      }
      for (const [key, model] of this.models) {
        if (seen.has(key)) continue;
        this.scene.remove(model);
        ctx.s3dDisposeObject(model);
        this.models.delete(key);
      }
      // Fold the map's mercator->clip matrix into the camera's view matrix so
      // three.js computes every object's modelViewMatrix on the CPU in double
      // precision, with the large mercator translation (~0.5) already applied.
      // Uploading the per-object mercator matrix on its own instead makes the
      // vertex shader add tiny local offsets (a scaled marker is ~1e-6) to a
      // ~0.5-magnitude translation in float32, quantising every vertex to a
      // ~2 m grid that visibly warped the sailplane's wings at close zoom.
      // With the combined matrix the per-vertex float32 error is ~1e-7 clip
      // units (well under 0.001 px). Lighting and env reflections stay
      // world-anchored: view-space normals and light directions transform
      // consistently through the same matrix.
      this.camera.matrixAutoUpdate = false;
      this.camera.matrix.fromArray(matrix).invert();
      this.camera.updateMatrixWorld(true);
      this.camera.projectionMatrix.identity();
      this.camera.projectionMatrixInverse.identity();
      this.renderer.resetState();
      this.renderer.render(this.scene, this.camera);
      ctx.s3dNoteRenderTiming(performance.now() - _rt0, _rtDomMs, this.renderer);
    },
    onRemove() {
      // setStyle({ diff: false }) tears this layer down and recreates it. The
      // tube geometries/materials live in the line groups, not in models, so
      // they must be disposed here or every style swap leaks GPU memory.
      for (const group of Object.values(this.lines || {})) {
        ctx.s3dDisposeObject(group);
        group.clear?.();
      }
      if (this.airspaceGroup) { ctx.s3dDisposeObject(this.airspaceGroup); this.airspaceGroup.clear?.(); }
      if (this.taskGroup) { ctx.s3dDisposeObject(this.taskGroup); this.taskGroup.clear?.(); }
      for (const model of this.models.values()) ctx.s3dDisposeObject(model);
      this.models.clear();
      this.scene?.clear?.();
      this.renderer?.dispose();
    }
  };
}

export function initS3dArrowLayer(c) {
  ctx = c;
}

export { s3dCreateArrowLayer };
