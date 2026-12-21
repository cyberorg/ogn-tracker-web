// Profile chart: rendering the terrain/altitude profile with its datum line and
// crosshair, the barograph, and profile panel placement. Extracted from app.js
// Dec 21 2026. Live state stays in app.js and is reached through ctx accessors.

let ctx = null;

function syncProfileLauncher(show) {
  const c = ctx.profileLauncherControl()?.getContainer?.();
  if (c) c.hidden = !show;
}
function barogramChart(address, scrubIdx = null) {
  const entry = ctx.selectedTracks().get(address);
  if (!entry || !entry.points) return null;
  const pts = entry.points.filter(p => p[2] != null);
  if (pts.length < 2) return null;

  const minAlt = Math.min(...pts.map(p => p[2]));
  const maxAlt = Math.max(...pts.map(p => p[2]));
  const spanAlt = Math.max(10, maxAlt - minAlt);
  const t0 = pts[0][3], t1 = pts[pts.length - 1][3], spanT = Math.max(1, t1 - t0);

  const sounding = ctx.soundingContextForAircraft(
    ctx.findAircraftByAddress(address) || ctx.markers().get(address)?._data || ctx.searchResultMarkers().get(address)?._data
  );
  const refs = [];
  if (sounding?.cloud != null) refs.push({ alt: sounding.cloud, label: 'Cloud base', color: ctx.THEME().accent, dash: '3 4' });
  if (sounding?.ceiling != null) refs.push({ alt: sounding.ceiling, label: 'Thermal top', color: ctx.THEME().yellow, dash: '6 3' });

  const coords = pts.map(p => {
    const x = ((p[3] - t0) / spanT) * 460;
    const y = 65 - (((p[2] - minAlt) / spanAlt) * 58);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  const refItems = [];
  for (const ref of refs) {
    if (!Number.isFinite(ref.alt) || ref.alt < minAlt || ref.alt > maxAlt) continue;
    refItems.push({ ...ref, y: 65 - (((ref.alt - minAlt) / spanAlt) * 58) });
  }
  refItems.sort((a, b) => a.y - b.y);
  let refSvg = '';
  let refSuffix = '';
  refItems.forEach((ref, i) => {
    const labelY = Math.max(9, Math.min(65, ref.y + (refItems.length > 1 && i === 0 ? -3 : 8)));
    refSvg += `<line x1="0" y1="${ref.y.toFixed(1)}" x2="460" y2="${ref.y.toFixed(1)}" stroke="${ref.color}" stroke-width="1" stroke-dasharray="${ref.dash}" opacity="0.55" />` +
      `<text x="456" y="${labelY.toFixed(1)}" fill="${ref.color}" font-size="8" text-anchor="end" stroke="${ctx.THEME().bg}" stroke-width="3" paint-order="stroke">${ctx.esc(ref.label)} ≈ ${ctx.esc(ctx.fmtAlt(ref.alt))}</text>`;
    refSuffix += ` · ${ref.label} ≈ ${ctx.fmtAlt(ref.alt)}`;
  });

  let scrubSvg = '';
  let scrubSuffix = '';
  if (scrubIdx != null && scrubIdx >= 0 && scrubIdx < pts.length) {
    const sp = pts[scrubIdx];
    const sx = (((sp[3] - t0) / spanT) * 460).toFixed(1);
    const sy = (65 - (((sp[2] - minAlt) / spanAlt) * 58)).toFixed(1);
    const timeStr = ctx.HMS_FORMAT().format(sp[3] * 1000);
    scrubSvg = `
      <line x1="${sx}" y1="4" x2="${sx}" y2="68" stroke="${ctx.THEME().text}" stroke-width="1" stroke-dasharray="2 2" opacity="0.75" />
      <circle cx="${sx}" cy="${sy}" r="3.5" fill="${entry.color}" stroke="${ctx.THEME().bg}" stroke-width="1.5" />
    `;
    scrubSuffix = ` · ${ctx.fmtAlt(sp[2])} @ ${timeStr}`;
  }

  const title = `Min ${ctx.fmtAlt(minAlt)} / Max ${ctx.fmtAlt(maxAlt)}${refSuffix}${scrubSuffix}`;
  const svg = `
    <polyline fill="none" stroke="${entry.color}" stroke-width="2" points="${coords}" />
    ${refSvg}
    ${scrubSvg}
    <text x="4" y="12" fill="${ctx.THEME().muted}" font-size="10">${ctx.esc(ctx.fmtAlt(maxAlt))}</text>
    <text x="4" y="66" fill="${ctx.THEME().muted}" font-size="10">${ctx.esc(ctx.fmtAlt(minAlt))}</text>
  `;
  return { title, svg };
}
function barogramScrubIndex(svgEl, clientX, address) {
  const entry = ctx.selectedTracks().get(address);
  if (!entry || !entry.points) return null;
  const pts = entry.points.filter(p => p[2] != null);
  if (pts.length < 2) return null;
  const rect = svgEl.getBoundingClientRect();
  if (rect.width <= 0) return null;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const t0 = pts[0][3], t1 = pts[pts.length - 1][3];
  const targetTs = t0 + ratio * Math.max(1, t1 - t0);
  let bestIdx = 0, bestDiff = Math.abs(pts[0][3] - targetTs);
  for (let i = 1; i < pts.length; i++) {
    const diff = Math.abs(pts[i][3] - targetTs);
    if (diff < bestDiff) { bestDiff = diff; bestIdx = i; }
  }
  return bestIdx;
}
function updatePopupBarogram(svg, idx = null) {
  const chart = barogramChart(svg.dataset.addr, idx);
  if (!chart) return;
  svg.innerHTML = chart.svg;
  svg.setAttribute('aria-label', `Altitude profile: ${chart.title}`);
  const label = svg.parentElement?.querySelector('.baro-head strong');
  if (label) label.textContent = chart.title;
}
function applyProfilePosition() {
  const panel = ctx.$('profilePanel');
  const wrap = ctx.$('mapWrap');
  if (!panel || !wrap || !ctx.profilePos()) return;
  const maxTop = Math.max(4, wrap.clientHeight - panel.offsetHeight - 4);
  // Re-anchor from the closest edge recorded at save time so fullscreen (a
  // much taller map) keeps a bottom-placed panel at the bottom.
  const top = ctx.reanchorAxis(ctx.profilePos().top, ctx.profilePos().h, wrap.clientHeight);
  ctx.profilePos().top = Math.min(maxTop, Math.max(4, Number(top) || 4));
  panel.style.top = `${ctx.profilePos().top}px`;
  panel.style.bottom = 'auto';
}
function renderProfile(force = false) {
  const panel = ctx.$('profilePanel');
  if (!panel) return;
  const enabled = ctx.profileOn && !ctx.autoGlobeActive() && !!ctx.currentBounds();
  syncProfileLauncher(enabled && ctx.profileCollapsed());
  if (!enabled || ctx.profileCollapsed()) { panel.hidden = true; ctx.profileSig = ''; return; }
  panel.hidden = false;
  const body = ctx.$('profileBody');
  const caret = ctx.$('profileToggle');
  if (caret) {
    if (!caret.innerHTML.trim()) caret.innerHTML = ctx.PANEL_CHEVRON_ICON();
    caret.setAttribute('aria-expanded', 'true');
  }
  ctx.$('profilePanel')?.classList.remove('collapsed');
  if (ctx.profilePos()) applyProfilePosition();
  body.hidden = false;

  const b = ctx.currentBounds();
  const center = b.getCenter();
  const centerLat = center.lat, centerLon = center.lng;
  const widthKm = ctx.haversineKm(centerLat, b.getWest(), centerLat, b.getEast());
  // 2D is north-up (bearing 0 → west→east, unchanged). In 3D the Leaflet
  // mirror centre/zoom track the MapLibre centre, so rotating the same-width
  // transect by the camera bearing puts its ends on the screen-left/right
  // ground line through the centre (e.g. looking east: north on the left).
  let bearingDeg = 0;
  if (ctx.map3dActive() && ctx.map3d()) {
    try { bearingDeg = (((Number(ctx.map3d().getBearing?.()) || 0) % 360) + 360) % 360; } catch (_) {}
  }
  const profileEnds = ctx.profileScreenEndpoints(centerLat, centerLon, widthKm, bearingDeg);
  const transect = profileEnds.length === 2
    ? ctx.profileTransect(profileEnds[0], profileEnds[1], ctx.PROFILE_SAMPLES())
    : [];
  if (transect.length < 2) { panel.hidden = true; return; }
  // Corridor pre-filter box for the (possibly rotated) transect; the lateral
  // corridor check below is the real gate. Longitude check is skipped when
  // the box wraps the antimeridian.
  const corrLatDeg = ctx.PROFILE_CORRIDOR_KM() / 110.574;
  const corrLonDeg = ctx.PROFILE_CORRIDOR_KM() / (111.320 * Math.max(0.01, Math.cos(centerLat * Math.PI / 180)));
  const tFirst = transect[0], tLast = transect[transect.length - 1];
  const boxMinLat = Math.min(tFirst.lat, tLast.lat) - corrLatDeg;
  const boxMaxLat = Math.max(tFirst.lat, tLast.lat) + corrLatDeg;
  const boxMinLon = Math.min(tFirst.lon, tLast.lon) - corrLonDeg;
  const boxMaxLon = Math.max(tFirst.lon, tLast.lon) + corrLonDeg;
  const boxLonWraps = (boxMaxLon - boxMinLon) > 180;
  const terrain = transect.map(p => ctx.aglGroundElevation(p.lon, p.lat));
  const terrainReady = terrain.filter(v => Number.isFinite(v)).length >= 2;

  const plotted = [];
  // Replay plots the field at the current replay moment (G.replayPoints is
  // interpolated every frame); live plots the aircraft array.
  const source = ctx.replayActive()
    ? (ctx.replayPoints() || []).map(p => {
        const igcTrack = (ctx.replaySource() === 'igc') ? ctx.igcTracks().get(p.id) : null;
        const selAddr = ctx.canonicalAddress(String(p.id).toLowerCase());
        const color = igcTrack ? igcTrack.color : (ctx.aircraftColorOverride(selAddr) || ctx.selectedTracks().get(selAddr)?.color || ctx.replayColorFor(p.id));
        return {
          address: p.id,
          liveLabel: p.label || p.id,
          streamName: p.label || undefined,
          lat: p.lat,
          lon: p.lon,
          altitude: Number.isFinite(p.alt) ? p.alt : null,
          type: Number(p.type) || 0,
          color
        };
      })
    : ctx.aircraft();
  for (const a of source) {
    if (!a || a.type === 15 || !Number.isFinite(a.lat) || !Number.isFinite(a.lon) || !Number.isFinite(a.altitude)) continue;
    if (a.lat < boxMinLat || a.lat > boxMaxLat) continue;
    if (!boxLonWraps && (a.lon < boxMinLon || a.lon > boxMaxLon)) continue;
    const pr = ctx.profileProject(a.lat, a.lon, transect);
    if (!pr || pr.lateralKm > ctx.PROFILE_CORRIDOR_KM()) continue;
    const ground = ctx.aglGroundElevation(a.lon, a.lat);
    plotted.push({ a, f: pr.f, alt: a.altitude, agl: Number.isFinite(ground) ? a.altitude - ground : null, color: ctx.replayActive() ? (a.color || ctx.typeStripeColor(a)) : ctx.typeStripeColor(a) });
  }

  // Draw in real pixel units: a fixed 600-unit viewBox stretched to 100%
  // width on wide screens turned dots into ellipses and flattened the line.
  const cs = getComputedStyle(body);
  const innerW = body.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0');
  const W = Math.max(320, Math.round(Number.isFinite(innerW) ? innerW : 600));
  const H = Math.max(60, Math.round(body.querySelector?.('svg.profile-svg')?.getBoundingClientRect?.().height ||
    (window.matchMedia?.('(max-width:800px)').matches ? 84 : 110)));
  const top = 10, bottom = 14;

  const altitudes = plotted.map(p => p.alt);
  const { min, max, span } = ctx.profileExtents(terrain, altitudes);
  const yOf = alt => top + (1 - (alt - min) / span) * (H - top - bottom);
  const xOf = f => f * W;
  // Commit the clamped datum altitude only once real extents exist (terrain
  // loaded or aircraft plotted); pre-DEM renders use the provisional default
  // extents (0..1000) whose midpoint must not poison the session state.
  const haveRealExtents = terrainReady || altitudes.length > 0;
  if (haveRealExtents) ctx.profileAltLineM = ctx.profileClampAltLine(ctx.profileAltLineM, { min, max, span });
  const altLineAlt = haveRealExtents ? ctx.profileAltLineM : (Number.isFinite(ctx.profileAltLineM) ? ctx.profileAltLineM : min + span / 2);
  const totalKmAll = transect[transect.length - 1].km || 0;
  ctx.profileDatumKm = ctx.profileClampDatumKm(ctx.profileDatumKm, totalKmAll);
  ctx.profileGeom = { min, max, span, top, bottom, H, W, totalKm: totalKmAll, terrain, transect };
  const altLineY = ctx.profileYAtAlt(altLineAlt, ctx.profileGeom, top, bottom, H);

  // Signature: rebuild only when the view, size, plotted set or datum line changes.
  const sig = [W, H, tFirst.lat.toFixed(3), tFirst.lon.toFixed(3), tLast.lat.toFixed(3), tLast.lon.toFixed(3), bearingDeg.toFixed(1), terrainReady, Math.round(altLineAlt), Math.round(ctx.profileDatumKm * 100),
    plotted.map(p => {
      const track = ctx.selectedTracks().get(p.a.address) || ctx.selectedTracks().get(ctx.canonicalAddress(String(p.a.address).toLowerCase()));
      return `${p.a.address}:${p.alt.toFixed(0)}:${p.color || ''}:${track?.color || ''}`;
    }).join('|')].join('~');
  if (!force && sig === ctx.profileSig) return;
  ctx.profileSig = sig;

  let terrainPath = '';
  if (terrainReady) {
    const pts = [];
    for (let i = 0; i < transect.length; i++) {
      if (!Number.isFinite(terrain[i])) continue;
      pts.push(`${xOf(transect[i].km / (transect[transect.length - 1].km || 1)).toFixed(1)},${yOf(terrain[i]).toFixed(1)}`);
    }
    if (pts.length >= 2) terrainPath = `<polygon points="0,${H - bottom} ${pts.join(' ')} ${W},${H - bottom}" fill="${ctx.THEME().line}" opacity="0.35"/><polyline points="${pts.join(' ')}" fill="none" stroke="${ctx.THEME().muted}" stroke-width="1.5"/>`;
  }

  let dots = '';
  const dotObstacles = [];
  for (const p of plotted) {
    const color = p.color || ctx.typeStripeColor(p.a);
    const xx = xOf(p.f).toFixed(1), yy = yOf(p.alt).toFixed(1);
    const agl = p.agl != null ? ` AGL ${ctx.fmtAltCompact(p.agl)}` : '';
    const track = ctx.selectedTracks().get(p.a.address) || ctx.selectedTracks().get(ctx.canonicalAddress(String(p.a.address).toLowerCase()));
    const selected = !!track;
    dotObstacles.push({ x: Number(xx), y: Number(yy), r: selected ? 10 : 7 });
    const haloColor = selected ? ctx.s3dResolveColor(track.color || color, color) : color;
    dots += `<g class="profile-dot${selected ? ' selected' : ''}" data-addr="${ctx.esc(p.a.address)}" tabindex="0" role="button" ` +
      `title="${ctx.esc(ctx.displayName(p.a) || p.a.address)} · ${ctx.esc(ctx.fmtAlt(p.alt))}${ctx.esc(agl)}">` +
      (selected ? `<circle class="profile-halo" cx="${xx}" cy="${yy}" r="9" fill="none" stroke="${ctx.esc(haloColor)}" stroke-width="2" opacity="0.85"/>` : '') +
      `<circle cx="${xx}" cy="${yy}" r="5" fill="${color}" stroke="${ctx.THEME().bg}" stroke-width="1.5"/>` +
      `<circle cx="${xx}" cy="${yy}" r="11" fill="transparent"/></g>`;
  }

  if (ctx.profileGeom) ctx.profileGeom.dots = dotObstacles;

  // Draggable datum line at profileAltLineM: dashed accent across the plot,
  // end handles, ticks where the terrain polyline crosses it. (Its altitude
  // readout lives in the single combined pill on the vertical datum below,
  // auto-placed clear of the aircraft dots.) Dragging updates this group's
  // transform directly (see handlers after renderProfile); sig rebuilds
  // redraw it.
  let altTicks = '';
  if (terrainReady && altLineY != null) {
    const totalKmT = transect[transect.length - 1].km || 1;
    for (let i = 0; i < transect.length - 1; i++) {
      const a0 = terrain[i], a1 = terrain[i + 1];
      if (!Number.isFinite(a0) || !Number.isFinite(a1)) continue;
      if (altLineAlt < Math.min(a0, a1) || altLineAlt > Math.max(a0, a1)) continue;
      const fr = a1 === a0 ? 0 : (altLineAlt - a0) / (a1 - a0);
      const km = transect[i].km + (transect[i + 1].km - transect[i].km) * fr;
      altTicks += `<circle cx="${xOf(km / totalKmT).toFixed(1)}" cy="0" r="2.6" fill="${ctx.THEME().accent}" stroke="${ctx.THEME().bg}" stroke-width="1" pointer-events="none"/>`;
    }
  }
  const altLineLabel = ctx.fmtAltNoCommas(altLineAlt);
  const altLineHtml = altLineY == null ? '' :
    `<g class="profile-altline" data-altline transform="translate(0 ${altLineY.toFixed(1)})" tabindex="0" role="slider" aria-label="Altitude line" aria-valuemin="${Math.round(min)}" aria-valuemax="${Math.round(max)}" aria-valuenow="${Math.round(altLineAlt)}" aria-valuetext="${ctx.esc(altLineLabel)}">`
    + `<line class="profile-altline-hit" x1="0" x2="${W}" y1="0" y2="0" stroke="transparent" stroke-width="18"/>`
    + `<line x1="0" x2="${W}" y1="0" y2="0" stroke="${ctx.THEME().accent}" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.85" pointer-events="none"/>`
    + altTicks
    + `<circle cx="4" cy="0" r="3.5" fill="${ctx.THEME().accent}" pointer-events="none"/><circle cx="${W - 4}" cy="0" r="3.5" fill="${ctx.THEME().accent}" pointer-events="none"/>`
    + `</g>`;

  // Vertical datum line: from the datum altitude down/up to the terrain at
  // profileDatumKm (signed km from the transect centre). One combined
  // readout pill ("ALT, AGL: X, DIST", no thousands commas) auto-placed in
  // the nearest spot clear of aircraft dots (profileDatumReadoutPos;
  // top-left fallback). Rendered after the horizontal line so it wins grabs
  // at the crossing; dragging updates transforms/labels directly.
  let datumVHtml = '';
  const terrAtDatum = ctx.profileTerrainAt(transect, terrain, ctx.profileDatumKm);
  if (terrainReady && altLineY != null && terrAtDatum != null && totalKmAll > 0) {
    const datumX = xOf(0.5 + ctx.profileDatumKm / totalKmAll);
    const terrY = yOf(terrAtDatum);
    const distLabel = fmtDatumDistKm(ctx.profileDatumKm);
    const segTop = Math.min(altLineY, terrY).toFixed(1), segBot = Math.max(altLineY, terrY).toFixed(1);
    const readoutText = `${ctx.fmtAltNoCommas(altLineAlt)}, AGL: ${ctx.fmtAltNoCommas(altLineAlt - terrAtDatum)}, ${distLabel}`;
    const readoutW = Math.ceil(profileReadoutTextWidth(readoutText)) + 12;
    const rPos = ctx.profileDatumReadoutPos(readoutW, 13, datumX, altLineY, (altLineY + terrY) / 2, W, H, top, dotObstacles);
    datumVHtml = `<g class="profile-datumv" data-datumv transform="translate(${datumX.toFixed(1)} 0)" tabindex="0" role="slider" aria-label="Distance from profile centre" aria-valuemin="${Math.round(-totalKmAll / 2 * 100)}" aria-valuemax="${Math.round(totalKmAll / 2 * 100)}" aria-valuenow="${Math.round(ctx.profileDatumKm * 100)}" aria-valuetext="${ctx.esc(distLabel)}, ${ctx.esc(ctx.fmtAltNoCommas(altLineAlt - terrAtDatum))} AGL">`
      + `<line class="profile-datumv-hit" x1="0" x2="0" y1="${segTop}" y2="${segBot}" stroke="transparent" stroke-width="16"/>`
      + `<line class="profile-datumv-seg" x1="0" x2="0" y1="${altLineY.toFixed(1)}" y2="${terrY.toFixed(1)}" stroke="${ctx.THEME().accent}" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.85" pointer-events="none"/>`
      + `<circle cx="0" cy="${altLineY.toFixed(1)}" r="4" fill="${ctx.THEME().bg}" stroke="${ctx.THEME().accent}" stroke-width="2" pointer-events="none"/>`
      + `</g>`
      + `<g class="profile-datumv-readout" transform="translate(${rPos.x.toFixed(1)} ${rPos.y.toFixed(1)})" pointer-events="none"><rect class="profile-datumv-readoutbg" x="0" y="0" width="${readoutW}" height="13" rx="6.5" fill="${ctx.THEME().bg}" fill-opacity="0.88" stroke="${ctx.THEME().accent}" stroke-width="1"/><text class="profile-datumv-readoutval" x="6" y="10" fill="${ctx.THEME().accent}" font-size="10" font-weight="700">${ctx.esc(readoutText)}</text></g>`;
  }
  // First appearance since the panel opened (terrain can load after the
  // idle timer would already have hidden it): show it and start the timer.
  if (datumVHtml && !ctx.profileDatumSeen) { ctx.profileDatumSeen = true; noteProfileDatumInteraction(); }

  const labels = `<text x="4" y="${top + 8}" fill="${ctx.THEME().muted}" font-size="10">${ctx.esc(ctx.fmtAltNoCommas(max))}</text>` +
    `<text x="4" y="${H - 3}" fill="${ctx.THEME().muted}" font-size="10">${ctx.esc(ctx.fmtAltNoCommas(min))}</text>` +
    // Centre notch (the vertical datum's zero): a tall accent tick through
    // the bottom axis with a matching top tick and a "0" label, so the
    // transect centre is unmistakable at a glance (was a 4px muted tick).
    `<line x1="${W / 2}" x2="${W / 2}" y1="1" y2="8" stroke="${ctx.THEME().accent}" stroke-width="2.5" opacity="0.95"/>` +
    `<line x1="${W / 2}" x2="${W / 2}" y1="${H - 14}" y2="${H - 1}" stroke="${ctx.THEME().accent}" stroke-width="2.5" opacity="0.95"/>` +
    `<text x="${W / 2}" y="${H - 17}" fill="${ctx.THEME().accent}" font-size="10" font-weight="700" text-anchor="middle" stroke="${ctx.THEME().bg}" stroke-width="3" paint-order="stroke">0</text>` +
    `<text x="${W - 4}" y="${H - 3}" fill="${ctx.THEME().muted}" font-size="9" text-anchor="end">${ctx.esc(ctx.fmtDistanceKm(transect[transect.length - 1].km || 0))}</text>`;
  const html = terrainReady
    ? `<svg class="profile-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Terrain profile with aircraft altitudes" role="img">${terrainPath}${altLineHtml}${datumVHtml}${dots}${labels}</svg>`
    : `<div class="profile-loading">Loading terrain…</div>`;
  if (body.innerHTML !== html) body.innerHTML = html;
}
function fmtDatumDistKm(km) {
  // Free-moving datum: distance resolves to 0.01 km (10 m) so any dragged
  // position is readable, unlike the 1-decimal km used for axis totals.
  const sign = km > 0.004 ? '+' : km < -0.004 ? '−' : '';
  if (ctx.useImperialDistanceUnits()) return `${sign}${(Math.abs(km) * 0.621371).toFixed(2)} mi`;
  return `${sign}${Math.abs(km).toFixed(2)} km`;
}
function profileReadoutTextWidth(text) {
  try {
    ctx.profileReadoutMeasureCtx = ctx.profileReadoutMeasureCtx || document.createElement('canvas').getContext('2d');
    ctx.profileReadoutMeasureCtx.font = '700 10px system-ui, sans-serif';
    return ctx.profileReadoutMeasureCtx.measureText(text).width;
  } catch (_) { return text.length * 6.4; }
}
function noteProfileDatumInteraction() {
  const panel = ctx.$('profilePanel');
  if (panel) panel.classList.remove('datum-idle');
  if (ctx.profileDatumHideTimer) clearTimeout(ctx.profileDatumHideTimer);
  ctx.profileDatumHideTimer = setTimeout(() => {
    ctx.profileDatumHideTimer = null;
    // A held (stationary) pointer refreshes nothing, so never hide mid-drag.
    if (ctx.profileDatumVDrag() || ctx.profileAltLineDrag()) { noteProfileDatumInteraction(); return; }
    ctx.$('profilePanel')?.classList.add('datum-idle');
  }, ctx.PROFILE_DATUM_IDLE_HIDE_MS());
}
function setProfile(on) {
  ctx.profileOn = !!on;
  // Leaflet calls onRemove before dropping the layer from _layers, so
  // hasLayer() is still true inside that callback. A plain hasLayer guard
  // therefore recurses forever; this explicit flag breaks the cycle.
  if (ctx.map() && !ctx.profileLayerSyncing) {
    const has = ctx.map().hasLayer(ctx.profileLayer());
    ctx.profileLayerSyncing = true;
    try {
      if (ctx.profileOn && !has) ctx.map().addLayer(ctx.profileLayer());
      else if (!ctx.profileOn && has) ctx.map().removeLayer(ctx.profileLayer());
    } finally {
      ctx.profileLayerSyncing = false;
    }
  }
  try { localStorage.setItem('ogn_profile_on', ctx.profileOn ? '1' : '0'); } catch (_) {}
  const panel = ctx.$('profilePanel');
  if (panel) panel.hidden = !ctx.profileOn;
  syncProfileLauncher(ctx.profileOn && ctx.profileCollapsed());
  if (ctx.profileOn) {
    // Fresh open: the datum readout is shown and starts its idle timer.
    ctx.profileDatumSeen = false;
    noteProfileDatumInteraction();
    renderProfile(true);
  } else {
    ctx.profileDatumSeen = false;
    if (ctx.profileDatumHideTimer) {
      clearTimeout(ctx.profileDatumHideTimer);
      ctx.profileDatumHideTimer = null;
    }
  }
}

export function initProfileChart(c) {
  ctx = c;
}

export { syncProfileLauncher, barogramChart, barogramScrubIndex, updatePopupBarogram, applyProfilePosition, renderProfile, fmtDatumDistKm, profileReadoutTextWidth, noteProfileDatumInteraction, setProfile };
