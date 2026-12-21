'use strict';
import { G } from './globals.js';
import { decodeLiveTransport } from './live-transport.js';
import { decodeTrackTransport } from './track-transport.js';
import { profileTransect, profileProject, profileScreenEndpoints, profileExtents, profileYAtAlt, profileAltAtY, profileClampAltLine, profileTerrainAt, profileClampDatumKm, profileDatumReadoutPos } from './profile.js';
import { BUILD_ID } from './build-id.js';
import { trimReplayStationaryStart, computeReplayTrackSegments, computeReplayRenderSegments, igcTimelineBounds, replayWindow, replayWindowStartForAnchor, currentReplayTrackIndex, syncReplayTrackMarks, syncReplayTrackUi, jumpToReplayTrack, syncReplayRangeButton, syncReplayDirectionButton, replayCameraModeName, followCameraModeName, noteCamTransition, setReplayCameraModeVars, setFollowCameraModeVars, syncReplayModeButton, syncReplayChaseButton, smoothChaseBearing, followModeTargetAddress, syncFollowModeButton, syncFollowChaseButton, replayChaseStartBearing, disableReplayCameraMode, disableReplayChase, setReplayCameraMode, setReplayChase, cycleReplayCameraMode, disableFollowCameraMode, disableFollowChase, setFollowCameraMode, setFollowChase, cycleFollowMode, cycleFollowCameraMode, syncReplayCollapseButton, setReplayBarCollapsed, syncReplayTimeToggle, syncReplayFollowLabel, replayTsFromSlider, updateReplaySliderFromTs, wrapReplayLon, replayCourseAt, igcParseLatLon, igcParseDate, igcHeaderValue, igcGuessAircraftType, igcTrackStats, parseIgcText, igcTrackColor, buildIgcReplayTrack, igcAllPoints, igcTimeBounds, igcEffectivePoint, interpolateTrackPointsAt, interpolateReplayFocusPosition, replayFocusLabel, formatReplayClock, locationTimeZone, formatClockAtZone, canonicalTimeZone, lastSeenClockText, replayTimeZonePosition, replayTimeZone, tzShortLabel, focusMetricText, liveFocusHudText, replayFocusHudText, focusHudHtml, replayFocusMetricsText, applyReplayHud, updateReplayTimeReadout, replayFocusFallbackPosition, updateReplayFocusMarker, noteReplaySeek, stopReplayPlayback, maybeLoadReplaySlice, startReplayPlayback, replayStepTiming, replayTrackLayers, thinReplayPoints, replayWindowTrackPoints, syncReplayRenderWindow, replayTrackLineSignature, clearReplayTrackLayers, rebuildReplayTrackBase, replayProgressPoints, igcTrackProgressPoints, updateReplayProgressLine, updateReplayTrackLine, maybeUpdateReplayTrackLine, loadReplayTrack, loadReplaySlice, syncIgcReplayUi, syncIgcReplayWindow, importIgcFiles, closeReplayPopups, focusReplayAircraft, replayDeviceKey, setReplayMode } from './replay.js';
import { initCinematic, cineUpdate, cineNoteSubjectLoss, cineTourSubject, cineFormationActive, cineButtonState, cineKeyCommand, cineResetDirector, cineStopLoop, setCinePanTestMode, cineTerrainReady, cineTargetZoomFor, cineDiag, setCineSelectionSubjects, cineSelectionPoolActive, cineCurrentPace } from './cine.js';
import { haversineKm, bearingDeg, distMeters, s3dWrapLon, thermalNormLon } from './geo.js';
import { esc, NAME_COLLATOR, HMS_FORMAT, cleanName, extractStreamName, cleanAlertStatus } from './utils.js';
import { initWindFlow, syncWindFlow } from './wind-flow.js';
import { terrainLayer, satelliteLayer, satelliteLabelsLayer, osmLayer, MAP3D_BASE_STYLES, registerEsriSatProtocol } from './basemaps.js';
import { initOverlays, cloudLayer, radarLayer, syncClouds3D, syncRadar3D, getCloudFrameTimeMs, getRadarFrameTimeMs } from './overlays.js';
import { initMapControls, mapFullscreenControl, mapIsFullscreen, exitMapFullscreen, toggleMapFullscreen, syncFullscreenControlsButton, toggleFullscreenControls, syncMapFullscreenUi, LocateControl, ResetCameraControl, FullscreenControl, FULLSCREEN_ICON, RESTORE_FULLSCREEN_ICON, FS_CONTROLS_ICON } from './map-controls.js';
import { initBookmarks, renderBookmarks, bookmarkItems, saveBookmarks, goToSavedLocation, updateSavedLocationCycleButton, bookmarks, savedLocationCycleIndex, BOOKMARKS_STORAGE_KEY } from './bookmarks.js';
import { initCamera, applyFpvZoomOffset, resetFpvState, fpvLookStart, fpvLookMove, fpvLookEnd, fpvPinchMove, fpvEndPinch, fpvCameraApplicable, fpvCameraMode, syncMap3dGroundClamp, camEyeFromCenter, focusSpeedMs, fpvPitchForFocus, fpvStandardCameraForEye, applyFpvCamera, syncFpvAttitude, ccChaseElevation, camProbeNote, resetChaseTerrainState, fpvSmoothedPitch, fpvLookOffset, FPV_ZOOM, FPV_PITCH, FPV_EYE_ABOVE_M, FPV_LOOK_AHEAD_M, FPV_MAX_PITCH, FPV_MIN_PITCH } from './camera.js';
import { initMeasure, measureMode, measurePoints, selectedMeasureIndex, measureLine, measureMarkers, measure3dLayer, measure3dLine, measure3dDots, measure3dDrag, measureLayer, MEASURE_CLEAR_HTML, measureIcon, ensureMeasure3DElements, syncMeasureCursor, setMeasurePopupDetached, syncMarkerPopupHandlersForMeasure, positionMeasure3D, startMeasure3DDrag, syncMeasure3DDots, clearMeasure, syncMeasureSelection, selectMeasurePoint, measureElevationAt, measureAltitudeDelta, updateMeasureReadout, nudgeMeasurePoint, renderMeasure, addMeasurePoint, setMeasureMode } from './measure.js';
import { initExport } from './export.js';
import { initHud, isLiveHudActive, shouldShowLiveHud, restoreWatchHudPos, initWatchHudDrag, syncWatchHud, focusClimbRate, replayClimbAverage, watchHudCollapsed, watchHudRestoreControl, hudVarioSoundOn, updateVarioAudio, ensureVarioAudio, syncHudSoundButton, stopVarioAudio, resetHudClimbState, varioAudio, WATCH_HUD_POS_KEY } from './hud.js';
import { initMobileUi, rootEl, listMode, listModeDocTop, listModeExitGuard, LIST_ANIM_MS, listModeAnimTimer, LIST_HISTORY_STATE_KEY, listHistoryActive, listHistoryIgnorePop, pushListHistoryEntry, retireListHistoryEntry, clearListModeAnimTimer, enterListMode, exitListMode, isEditableTarget, syncListMode, outsideSwipe, suppressOutsideClick, suppressOutsideClickTimer, OUTSIDE_SWIPE_PX, MAP_BOTTOM_EDGE_SWIPE_PX, SUPPRESS_OUTSIDE_CLICK_MS, clearOutsideClickSuppression, suppressNextOutsideClick, triggerOutsideSwipe, finishOutsideSwipe, inPinnedChrome, chromeBackSwipe, finishChromeBackSwipe, listBackSwipe, finishListBackSwipe, sidebarSectionsEl } from './mobile-ui.js';
import { initS3dMap, AGL_DEM_ZOOM, AGL_DEM_TILE_SIZE, AGL_DEM_ERROR_TTL_MS, AGL_DEM_TILE_LIMIT, aglDemTiles, S3D_TERRAIN_SAMPLE_MIN_M, S3D_TERRAIN_SAMPLE_MAX_M, S3D_TERRAIN_SINGLE_SAMPLE_MAX_ZOOM, s3dTerrainRefreshRaf, s3dTerrainVersion, S3D_TERRAIN_NULL_TTL_MS, S3D_GROUND_CACHE_MAX, s3dTerrainDegraded, s3dTerrainErrorNotifiedAtMs, s3dTerrainRetryTimer, s3dTerrainElevationCache, s3dGroundElevationCache, S3D_TERRAIN_REFRESH_DEBOUNCE_MS, s3dTerrainRefreshTimer, s3dQueryTerrainElevation, aglTileCoord, aglTerrariumHeight, aglPruneTileCache, aglLoadTile, aglGroundElevation, aglGroundElevationAsync, s3dTerrainZoomBucket, s3dTerrainSingleSample, s3dTerrainSampleRadiusM, s3dTerrainMaxM, s3dTerrainFootprintMaxM, s3dRenderAltitude, s3dScheduleTerrainRefresh, s3dScheduleTerrainRefreshDebounced, s3dScheduleTerrainRetry, s3dIsDemErrorEvent, s3dMarkTerrainDegraded, s3dMarkTerrainRecovered, rawTerrainElevation, rawTerrainMaxM, invalidateTerrainSamples, cancelTerrainRetry, S3D_MERCATOR_CIRCUMFERENCE, s3dMercatorX, s3dMercatorY, s3dMercatorUnit, s3dLastMainMatrix, s3dInvalidateViewportSize, s3dViewportSize, s3dGetMainProjectionMatrix, s3dProjectMercatorWithMatrix, s3dGlobePointOnFront, s3dProject3DPoint, s3dUnprojectAtElevation, s3dUnproject3DPoint, s3dProjectGroundPoint, setMainMatrix } from './s3d-map.js';
import { initS3dMarkers, isFollowedLiveMarker, s3dEffectiveMarkerPos, s3dMarkerClearanceForItem, s3dSetCachedScreenProjection, s3dUpdateHaloScale, s3dInspectFocusedGlider, s3dInspectAddr, s3dInspectAt, s3dUpdateMarkerStateClasses, s3dUpdateMarkerFx, s3dUpdateDomMarkerPosition, s3dUpdateDomMarkerPositions, s3dMarkerColor, s3dMarkerPxForType, s3dBankCapRad, s3dRefreshMarkerStyle, s3dMarkerGeometry, s3dSyncMarkerGeometry, s3dRepaintQueued, s3dRequestRepaint, s3dUpsertDomMarker, s3dClearDomMarkers, s3dRemoveDomMarker } from './s3d-markers.js';
Object.assign(G, { trimReplayStationaryStart, computeReplayTrackSegments, computeReplayRenderSegments, igcTimelineBounds, replayWindow, replayWindowStartForAnchor, currentReplayTrackIndex, syncReplayTrackMarks, syncReplayTrackUi, jumpToReplayTrack, syncReplayRangeButton, syncReplayDirectionButton, replayCameraModeName, followCameraModeName, noteCamTransition, setReplayCameraModeVars, setFollowCameraModeVars, syncReplayModeButton, syncReplayChaseButton, smoothChaseBearing, followModeTargetAddress, syncFollowModeButton, syncFollowChaseButton, replayChaseStartBearing, disableReplayCameraMode, disableReplayChase, setReplayCameraMode, setReplayChase, cycleReplayCameraMode, disableFollowCameraMode, disableFollowChase, setFollowCameraMode, setFollowChase, cycleFollowMode, cycleFollowCameraMode, syncReplayCollapseButton, setReplayBarCollapsed, syncReplayTimeToggle, syncReplayFollowLabel, replayTsFromSlider, updateReplaySliderFromTs, wrapReplayLon, replayCourseAt, igcParseLatLon, igcParseDate, igcHeaderValue, igcGuessAircraftType, igcTrackStats, parseIgcText, igcTrackColor, buildIgcReplayTrack, igcAllPoints, igcTimeBounds, igcEffectivePoint, interpolateTrackPointsAt, interpolateReplayFocusPosition, replayFocusLabel, formatReplayClock, locationTimeZone, formatClockAtZone, canonicalTimeZone, lastSeenClockText, replayTimeZonePosition, replayTimeZone, tzShortLabel, focusMetricText, liveFocusHudText, replayFocusHudText, focusHudHtml, replayFocusMetricsText, applyReplayHud, updateReplayTimeReadout, replayFocusFallbackPosition, updateReplayFocusMarker, noteReplaySeek, stopReplayPlayback, maybeLoadReplaySlice, startReplayPlayback, replayTrackLayers, thinReplayPoints, replayWindowTrackPoints, syncReplayRenderWindow, replayTrackLineSignature, clearReplayTrackLayers, rebuildReplayTrackBase, replayProgressPoints, igcTrackProgressPoints, updateReplayProgressLine, updateReplayTrackLine, maybeUpdateReplayTrackLine, loadReplayTrack, loadReplaySlice, syncIgcReplayUi, syncIgcReplayWindow, importIgcFiles, closeReplayPopups, focusReplayAircraft, setReplayMode });

// Competitions live in comp.js. The import URL mirrors app.js's ?v= stamp so a
// deploy can never pair a fresh app.js with a stale cached comp.js.
const __appModuleUrl = new URL(import.meta.url);
const __compModuleUrl = new URL('./comp.js', __appModuleUrl);
if (__appModuleUrl.search) __compModuleUrl.search = __appModuleUrl.search;
const __compModule = await import(__compModuleUrl.href);
const {
  initCompetitions, refreshCompetitionOnReconnect, getTaskLayer, activeTask, activeTaskBounds, aircraftInActiveTaskArea, competitionTopAddresses, competitionTourAddresses, competitionRankedAddresses, competitionPilotLanded,
  compIsRetrieve, compPilotIsInList, compTaskMode3d, evaluateCompetitionStarts, toggleCompetitionRetrieve,
  sync3DTask, syncTaskLayer, refreshTaskBulk, s3dUpdateTaskLabels, s3dUpdateTaskBulkLabels, s3dTaskClearLabels, s3dCloseTaskPopup, toggleCompetitionPilot,
  taskTpPopupHtml, taskTpPopupHtmlForIndex,
  isCompetitionsOpen, closeCompetitions, evaluateCompetitionReplay, compTrackSinceSecFor,
  compReplayRosterIds, compReplayClear, compReplayShareServerId, openCompReplayByServerId, suppressAutoTopSync, compNameForAddress, compParticipantPopupInfo, setCompSearchQuery
} = __compModule;

// Wire G for cross-module access
(() => {
  const defs = ["$","applyReplayBarPosition","AGL_AIRBORNE_MIN_AGL_M","AGL_AIRBORNE_MIN_ALT_SPREAD_M","AGL_AIRBORNE_MIN_CLIMB_MPS","AGL_AIRBORNE_MIN_SPEED_KMH","AGL_DEM_ERROR_TTL_MS","AGL_DEM_TILE_LIMIT","AGL_DEM_TILE_SIZE","AGL_DEM_ZOOM","AGL_DRIVE_PEAK_MIN_SPEED_KMH","AGL_DRIVE_STOP_HOLD_S","DRIVE_GROUP_RADIUS_M","DRIVE_GROUP_SPEED_TOLERANCE_KMH","AGL_STATIONARY_CACHE_TTL_MS","AGL_STATIONARY_JITTER_M","AGL_STATIONARY_MAX_SPEED_KMH","AGL_STATIONARY_MIN_POINTS","AGL_STATIONARY_MIN_SPAN_S","AGL_STATIONARY_WINDOW_S","AGL_WALK_ALT_SPREAD_M","AGL_WALK_MAX_AGL_M","AGL_WALK_MAX_CLIMB_MPS","AGL_WALK_MAX_SPEED_KMH","AIRSPACE_CLASS_GROUPS","AIRSPACE_DEFAULT_PREFS","AIRSPACE_GROUP_BY_CLASS","AIRSPACE_PREFS_STORAGE_KEY","AIRSPACE_STORAGE_KEY","ALERTS_24H_STORAGE_KEY","ALERT_24H_TTL_MS","ALERT_FOCUS_ZOOM","AUTO_COMPASS_LOW_ZOOM","BASE_LAYER_KEYS","BASE_TO_3D","BIR","BIRCOM_COLOR","BIRCOM_STATION_IDS","BIRCOM_TYPE","BOOKMARKS_STORAGE_KEY","BUDDIES_STORAGE_KEY","CHIP_COLLAPSE_ICON_DOWN","CHIP_INFO_ICON","Compass3DControl","DDB_CACHE_MAX","DDB_CACHE_STORAGE_KEY","FANET_STATUS","FOLLOW_EDGE_MARGIN","FOLLOW_FRAME_MAX_ZOOM_2D","FOLLOW_FRAME_MIN_ZOOM_2D","FOLLOW_FRAME_RATIO","FOLLOW_MODE_ICON_F","FOLLOW_START_ZOOM","FPV_EYE_ABOVE_M","WATCH_HUD_POS_KEY","FPV_LOOK_AHEAD_M","FPV_MAX_PITCH","FPV_MIN_PITCH","FPV_PITCH","FPV_ZOOM","FULLSCREEN_ICON","FullscreenControl","GLOBE_BLEND_FULL_ZOOM","GLOBE_BLEND_MERCATOR_ZOOM","HASH_VIEW_TOKENS","HEADER_AUTO_CLOSE_MS","HIDE_TRACKS_ICON","ICONS","IGC_CRC32_TABLE","LABEL_GRID_PX","LAST_KNOWN_TTL_MS","LIST_ANIM_MS","LIST_HISTORY_STATE_KEY","LIST_TOP_SHOW_PX","LIVE_BBOX_PAD_FRACTION","LIVE_BBOX_PAD_MAX_LAT_DEG","LIVE_BBOX_PAD_MAX_LON_DEG","LIVE_BBOX_PAD_MIN_DEG","LIVE_SEEN_FRESH_MS","LIVE_TRACK_MAX_POINTS","LocateControl","MAP3D_BASE_STYLES","MAP3D_DEM_URL","MAP_ATTRIBUTION_HTML","MAX_VALID_TEMP_C","MEASURE_CLEAR_HTML","MENU_HOVER_CLOSE_DELAY_MS","MENU_HOVER_OPEN_DELAY_MS","MENU_PREFS_STORAGE_KEY","MIN_VALID_TEMP_C","MapUnselectAllControl","NAME_CACHE_MAX","NAME_CACHE_STORAGE_KEY","OFFLINE_THRESHOLD_SEC","OGN_TYPES","OUTSIDE_SWIPE_PX","OVERLAY_KEYS","OVERLAY_Z_BASE","PINNED_STORAGE_KEY","POPUP_OPTIONS","PROXY_TIMEOUT_MS","REPLAY_CHASE_OVER_TERRAIN_PITCH","REPLAY_CHASE_PITCH","REPLAY_CHASE_START_ZOOM","REPLAY_CHASE_TERRAIN_CLEARANCE_M","REPLAY_CHASE_TERRAIN_SAMPLES","REPLAY_LEAD_FRACTION","REPLAY_MAX_INTERP_SPEED_MS","REPLAY_MOVE_DISTANCE_M","REPLAY_MOVE_MIN_LEGS","REPLAY_MOVE_SPEED_MS","REPLAY_RANGE_LABELS","REPLAY_RANGE_MINUTES","REPLAY_RANGE_TITLES","REPLAY_SLICE_MIN_INTERVAL_MS","REPLAY_SPEED_STEPS","REPLAY_TRACK_GAP_S","RESTORE_FULLSCREEN_ICON","ResetCameraControl","S3D_AIRSPACE","S3D_ARROWHEADS","S3D_ARROW_HEIGHT","S3D_ARROW_LEN","S3D_ARROW_PX","S3D_ARROW_WIDTH","S3D_BULK","S3D_BULK_CLUSTER_MAX_ZOOM","S3D_BULK_EXIT_ZOOM","S3D_BULK_MAX_ZOOM","S3D_CURTAINS","S3D_DEM","S3D_DRONE_PX","S3D_EMPTY_FC","S3D_FULL_MARKER_MIN_ZOOM","S3D_GLIDER_PX","S3D_GLOBE_SKY","S3D_GLOBE_SKY_CLEAR","S3D_GROUND_CACHE_MAX","S3D_HANG_GLIDER_PX","S3D_HELICOPTER_PX","S3D_JET_PX","S3D_LABEL_DEFER_MS","S3D_LABEL_GRID_PX","S3D_MARKERS","S3D_MARKER_CLEARANCE_M","S3D_MARKER_CULL_MARGIN_PX","S3D_PARAGLIDER_PX","S3D_POWERED_PX","S3D_PROGRESS_PX","S3D_REPLAY_PROGRESS","S3D_REPLAY_TRACK","S3D_SKY","S3D_SKY_CLEAR","S3D_STATION_PX","S3D_STATION_RANGE","S3D_STATION_TYPE","S3D_TERRAIN_NULL_TTL_MS","S3D_TERRAIN_REFRESH_DEBOUNCE_MS","S3D_TERRAIN_SAMPLE_MAX_M","S3D_TERRAIN_SAMPLE_MIN_M","S3D_TERRAIN_SINGLE_SAMPLE_MAX_ZOOM","S3D_THERMALS","S3D_TRACKS","S3D_TRACK_CORNER_TRIM_MAX_M","S3D_TRACK_CORNER_TRIM_MIN_M","S3D_TRACK_CORNER_TRIM_PX","S3D_TRACK_MARKER_GAP_PX","S3D_TRACK_PX","S3D_TRACK_SPLINE_MAX_DEVIATION_M","S3D_WIND","SAVED_AIRSPACES_STORAGE_KEY","SELECT_FOCUS_ZOOM","SELECT_FOCUS_ZOOM_3D","SHOW_TRACKS_ICON","SOUNDING_CEILING_TIP","SOUNDING_CLOUD_TIP","SOUNDING_WIND_TIP","SQUAWK_ALERTS","STATION_RANGE_MIN_KM","STATION_SEEN_FRESH_MS","SUPPRESS_OUTSIDE_CLICK_MS","THEME","TRACK_COLORS","TYPE_COLORS","UNSELECT_ALL_ICON","VIEW3D_TO_BASE","VIEW_MODES","ViewModeControl","WIDE_VIEW_AREA","WIND_ALOFT_ICON","WIND_CHIP_POS_STORAGE_KEY","WIND_LOCAL_RELIEF_M","WIND_TERRAIN_SAMPLE_KM","WX_CACHE_TTL_MS","WX_FIELDS","WX_FIELD_TTL_MS","WindAloftChipLauncherControl","_ensure3DMapPromise","_watchHudLastMs","_s3dModels","_s3dModelsPromise","_setViewModeBusy","activeFollowAddress","activeTrackAddress","addBuddy","addMeasurePoint","addTrackLayerIfVisible","adjustReplaySpeed","ageWeatherCacheEntry","aglActivityFromLiveHistory","aglActivityFromSamples","aglActivityFromSelectedTrack","aglDemTiles","aglEnsureStationary","aglGroundElevation","aglGroundElevationAsync","aglLoadTile","aglMedian","aglPruneTileCache","aglStationaryCache","aglStationaryFromPoints","aglTerrariumHeight","aglTileCoord","aircraft","aircraftForCopyShortcut","aircraftHexId","aircraftIsStationary","stationaryDisplayPosFor","aircraftListDocTop","aircraftListEl","aircraftSearchText","aircraftSearchTokens","airspaceAltMeters","airspaceClassEnabled","airspaceClassRaw","airspaceFeatureColor","airspaceFeatureVisible","airspaceFeaturesAtLatLng","airspaceFilteredGeoJSON","airspaceGroupColor","airspaceGroupId","airspaceLayer","airspacePopupHtml","airspacePrefs","airspaceStyleFeature","airspaceVisibleFeatureCollection","alerts24hHistory","alertsCollapsed","alertsEnabled","align3DFollowedMarker","altUnit","appRoot","apply3DProjectionAndSky","applyCachedAircraftMeta","applyFpvCamera","applyHashJump","applyHashView","applyMenuDefaults","applyPending3DFocus","applySavedLayers","applySavedMenuPrefs","applyUnitPreset","applyWindAloftChipPosition","applyingSavedLayers","approximateAglFor","aprsCache","arm3DCameraStop","armLeafletCameraStop","atmosphereEnabled","atmosphereLayer","attribTouchY","autoGlobeActive","baroEnabled","barogramChart","barogramScrubIndex","baseMaps","bearingDeg","beginReplayManualPan","bindDesktopMenuHover","bindReplaySpeedHold","bircomLastFetchAt","bircomNodeIdFromAddress","bircomNodes","bircomToAircraft","bookmarkItems","bookmarks","boundsMovedSignificantly","bringToFront","btnInstallApp","btnShortcuts","buddies","buddiesCollapsed","buildAlertRowHtml","buildBuddyRowHtml","buildIgcText","buildIgcZip","buildRowHtml","buildSarText","buildTrackLayer","buildTrackQuery","camDebugLast","cameraTerrainObstructed","canShowIosInstall","carMarkerEligible","walkingMarkerEligible","cancelHeaderAutoClose","canonicalAddress","centerFocusedPopupInView","centerOnFollowed","centerPopupInView","chaseCirclingUntilMs","chaseLastCam","chaseSmoothedBearing","chaseSmoothedBearingAtMs","chaseUserAdjusted","chaseUserPitch","chaseUserPitchSet","chaseUserZoom","checkPinnedNotifications","chromeBackSwipe","cinematicMode","cleanAlertStatus","cleanName","clear3DReplayFollowMarkers","clearAllTracks","clearHashSelectionBypass","clearListHint","clearListModeAnimTimer","clearMeasure","clearOutsideClickSuppression","clearReplayFollowOffset","clearSearch24h","climbUnit","closeAllCustomSelects","closeFilterPanel","closeInstallAppModal","closeSearchPanel","closeShortcuts","closeToolbarMenu","clusterGroup","collectorPaused","compactMenuQuery","compactReplayUi","compNameForAddress","compReplayClear","compReplayRosterIds","compass3DControl","consume3DActivationZoom","consume3DCameraStop","consumeLeafletCameraStop","consumePending3DFocus","copyTextToClipboard","coverageLayer","currentBounds","currentLayerSelection","currentViewArea","ddbCache","deriveAirspaceName","describeAlertOutcome","desktopMenuHover","deviceGroupKey","displayModel","displayName","displayRegistration","displayStreamName","distMeters","downloadBlob","downloadIgc","drivingMarkerGroups","effectiveSearch24hResults","emergencyBannerDismissedSig","emergencyGroup","endReplayManualPan","enhanceSelect","ensure3DMap","ensureFollowTrackSelected","ensureLiveFollowSmoothRaf","ensureMarkerSmoothRaf","ensureMeasure3DElements","ensureNotifyPermission","ensureS3DModels","evaluateCompetitionReplay","ensureSearchResultMarker","ensureWindAloftChip","enterListMode","esc","exitListMode","exitMapFullscreen","extractStreamName","feedDataUpdatedMs","fetchBircomNodes","fetchBircomTrackPoints","fetchFullTrackPoints","fetchLive","fetchSearch24h","fetchThermals","fetchWindAloftGrid","fetching","fillTrackAltitudes","filtered","findAircraftByAddress","finishChromeBackSwipe","finishListBackSwipe","finishMarkerBookkeeping","finishOutsideSwipe","fitToResults","fmtAge","fmtAlt","fmtAltCompact","fmtAltValue","fmtClimb","fmtDistanceKm","fmtTemp","fmtWindSpeed","focusAltitude","focusClimbRate","focusCourseRaw","focusFollowedOnMap","focusLatLng","focusListRow","focusNearMapEdge","focusOutsideViewport","focusReplayAircraft","focusSelectedAircraftOnMap","focusSpeedMs","follow3DAlignAddress","follow3DAlignSteps","follow3DAlignTimer","followCameraModeState","followCenteringPaused","followChaseActive","followChaseBasePitch","followChaseOverTerrain","followChasePitchEaseUntil","followChasePitchTarget","followFpvActive","followFramingRadiusM","followFramingZoom2D","followFramingZoom3D","followPreferredZoom2D","followPreferredZoom3D","followUnfollowNext","followedAddress","forgetPopupForMarker","formatSnrHtml","formatWeatherHtml","fpvCameraMode","fpvLookOffset","fpvPitchForFocus","fpvSmoothedPitch","fpvStandardCameraForEye","getCurrentTypesArray","getCurrentViewToken","getDisplayStatus","getInferredStatus","getLoadedAirspaceClasses","getResolvedType","getSelectedTypes","getShareUrl","getStationKeys","getStationReceptionStats","goToSavedLocation","handleReplayScrub","hasViewportSearchMatches","hashLookupMessageUntilMs","hashMessagePopup","haversineKm","headerAutoCloseTimer","hoveredPopupBaro","igcAlignMode","igcCrc32","igcPad","igcReplayBaseSig","igcTracks","inPinnedChrome","inferActivityFor","initAirspaceSettingsUI","initWatchHudDrag","initialCenter","installAppClose","installAppControl","installAppModal","isActiveSelectionMarker","isAviationPreset","isBircomAddress","isDefaultPrefsState","isEditableTarget","isEmergency","isFanet","isFollowedMapMarker","isInCurrentViewport","isIosDevice","isLiveHudActive","isMapTouchNode","isMetricPreset","isSpiderfied","isStandalonePwa","isThermalLayer","isTrackVisible","isUsPreset","isUserInteractingWithList","jumpToAlertAddress","keepOpenPopupAboveBar","keepPopupAboveBottomBar","knownIds","labelForceUpdate","labelGridAdd","labelGridCells","labelGridQuery","labelRafId","labelRectCache","labelRectCacheKey","lastAglPosCache","displayFreezeSamples","displayFreezeAnchor","lastAltCache","lastBottomBarSpace","lastClimbCache","lastFetchAttemptAtMs","lastFetchOkAtMs","lastKnownCache","lastLiveFetchError","lastLabelKey","lastMetaBounds","lastNameUpdated","lastPinnedStatus","lastPopupMaxH","lastReplayScrubValue","lastReplaySliceFetchAtMs","lastReplaySliceMinute","lastSoundingData","lastStatusKind","lastStatusText","layersControl","layersControlEl","layersToggle","listBackSwipe","listForTopBtn","listHintExpanded","listHistoryActive","listHistoryIgnorePop","listMode","listModeAnimTimer","listModeDocTop","listModeExitGuard","listSort","liveFailures","liveFetchBounds","liveFollowDisplayPos","liveFollowExtrapMaxAgeMs","liveFollowSmooth","liveFollowSmoothRaf","liveFollowTurnRateCap","liveMarkerIconSig","livePollIntervalMs","liveSeenDotClass","liveSeenDotFreshMs","liveSeenDotHtml","loadAirspacePrefs","loadHashAircraft","loadTrack","locationTzCache","lowZoomNorthPitchApplied","makeViewBounds","map","map3d","map3dActive","map3dBaseKey","map3dDomMarkers","map3dDomPopupState","map3dPaused","map3dReady","mapAttributionEl","mapAttributionInner","mapFilterControl","mapFilterPanel","mapFilterToggle","mapFullscreenControl","mapIsFullscreen","mapMoving","mapMultiTouchActive","mapTouchTarget","mapUnselectAllControl","markerColorStyle","markerIcon","markerLabelKey","markerRectsOverlap","markerSmoothRaf","markers","matchesAircraftSearch","matchesSelectedTypes","maybePrefetchSoundingForPopup","maybeRefreshWindAloft","maybeResetNorthPitchForLowZoom","measure3dDots","measure3dDrag","measure3dLayer","measure3dLine","measureAltitudeDelta","measureElevationAt","measureIcon","measureLayer","measureLine","measureMarkers","measureMode","measurePoints","menuDefaultsApplied","mergeWeather","moveTimer","nameCache","needMeta","nextLivePollAtMs","normalizeAirspaceGeoJson","normalizeBircomTrackPoints","normalizeBuddyAddress","normalizeDdbInfo","notifyPinnedEnabled","notifyStarredEnabled","nudgeMeasurePoint","oneTimeSearchBypass","openAircraftOnMap","openBuddyFromSummary","openFilterPanel","openPopups","openSearchPanel","openShortcuts","openToolbarMenu","osmLayer","outsideSwipe","overlayMaps","overlayZSeq","padViewBounds","panPopupInView","parseAirspaceAltToken","parseAprsLine","parseAprsLineCached","parseAprsWeather","parseEmergencyStatus","parseFanetStatus","parseHashViewToken","parseOpenAirToGeoJson","parsedLineCache","pauseFollowCentering","pending3DCameraStops","pending3DFocusAddress","pending3DFocusZoom","pendingLeafletCameraStops","persistWindAloftChipPosition","pickTrackColor","pinnedAircraft","playBeep","pointOutsideFollowBand","pointOutsideViewport","popup","popupMoveSnapshot","popupRow","popupRowHtml","popupSafeBottom","popupSourceStillAlive","positionMeasure3D","preventMapPageZoomTouch","proxyFetch","pushListHistoryEntry","raisePopupPane","rawAglFor","readCachedWeather","rebuildAircraftArray","recenterBtnSig","record24hAlerts","redrawAllTracks","refresh3DPopup","refresh3DPopupForAddress","refreshAglPopupsForAddress","refreshAglPopupsForTile","refreshAirspaceDisplay","refreshMarkerPopup","refreshOpenPopupForAddress","refreshOpenSoundingPopups","removeBuddy","removeTrack","render","render24hAlertsSummary","renderAircraftList","renderAirspaceClassList","renderAirspaceLayer","renderBookmarks","renderBuddiesSummary","renderEmergencyBanner","renderFeedStatusBanner","renderMeasure","renderProfile","renderSavedAirspaces","renderScheduled","reorderBottomLeftControls","reorderBottomRightControls","replayActive","replayBarCollapsed","replayCompWindow","replayCameraCenterNow","replayCameraModeState","replayChaseActive","replayChaseBasePitch","replayChaseCameraPose","replayChaseOverTerrain","replayChasePitchEaseUntil","replayChasePitchTarget","replayChaseTerrainObstructed","replayDirection","replayDropTargets","replayFocusCourse","replayFocusGroup","replayFocusMarker","replayFollowAddress","replayFollowOffset","replayFpvActive","replayGroup","replayLastPanAtMs","replayLastTickMs","replayLeadCameraCenter","replayLeadCenter","replayLeadScreenTarget","replayOnlyFocus","replayPanEndTimer","replayPanGestureActive","replayPanStartTarget","replayPoints","replayColorFor","replayProgressCutoff","replayProgressGroup","replayProgressKey","replayRafId","replayRangeIndex","replayRangeIndexForActiveWindow","replayRenderSegments","replaySliceAbort","replaySliceSeq","replaySmoothedLeadCenter","replaySource","replaySpanMs","replaySpeed","replaySpeedValue","replayTimeMode","replayTimeReadoutSig","replayTrackAbort","replayTrackBaseGroup","replayTrackGroup","replayTrackLineAtMs","replayTrackLineSig","replayTrackPoints","replayTrackPromise","replayTrackSegments","replayTrackSeq","replayTsMs","replayUnfollowNext","replayWindowStartMs","resetFilters","resetFpvCameraState","resetLiveFollowSmooth","resize3D","resolveCssColor","restoreWatchHudPos","restoreLeafletZoomFor3DActivation","retireListHistoryEntry","revealAircraftList","revealMapForListAction","rootEl","roundedTrackPoints","collapseStationaryRunsForDisplay","rowSignature","s3dAirspaceTerrainFloor","s3dDensifyVolumeRing","s3dApplyVarioVertexColors","s3dArrowLayer","s3dBind2DPopupHandlers","s3dBuildAirspaceVolumes","s3dBuildMarkerTemplate","s3dBulkClearLabels","s3dBulkFallback","s3dBulkLabelEls","s3dBulkLabelPane","s3dBulkLabelRaf","s3dBulkLastList","s3dBulkModeActive","s3dBulkReset","s3dBulkScheduleLabels","s3dBulkScheduleVerify","s3dBulkSig","s3dBulkUpdateLabels","s3dBulkVerifyRetries","s3dBulkVerifyTimer","s3dBulkZoomActive","s3dCameraCenterForPoint","s3dCameraMoving","s3dClearAirspaceGroup","s3dClearCssColorCache","s3dClearDomMarkers","s3dCloseOffscreenPopups","s3dCollisionStamp","s3dColorSchemeQuery","s3dCreateArrowLayer","s3dCreateMarkerInstance","s3dCreatePopupController","s3dCssVarCache","s3dCurveDeviationM","s3dCurveFromPoints","s3dCurvePoints","s3dDeferredSyncTimer","s3dDisposeObject","s3dDomMarkerSyncRaf","s3dFeatureCollection","s3dGetMainProjectionMatrix","s3dGridAdd","s3dGridQuery","s3dGroundElevationCache","s3dInvalidateTerrainCaches","s3dIsBulkPriority","s3dIsDemErrorEvent","s3dLabelGridCells","s3dLastMainMatrix","s3dLineFeature","s3dLineRadius","s3dMarkTerrainDegraded","s3dMarkTerrainRecovered","s3dMarkerColor","s3dMarkerGeoJsonSig","s3dMarkerGeometry","s3dMarkerPxForType","s3dMarkLines","s3dOpenPopupForKey","s3dPointSegmentDistance","s3dPolylineCurve","s3dPopupPane","s3dPositionPopup","s3dProject3DPoint","s3dProjectGroundPoint","s3dProjectMercatorWithMatrix","s3dProjectedPointVisible","s3dProjectionFrame","s3dQueryTerrainElevation","s3dRefreshBulkLayerColors","s3dRefreshMarkerStyle","s3dRefreshThemeColors","s3dRemoveDomMarker","s3dRenderAltitude","s3dReplaceThreeLines","s3dReplayCameraCenter","s3dReplayCenterRatio","s3dReplayCenterSig","s3dReplaySmoothAlt","s3dReplaySmoothSig","s3dRepositionOpenPopups","s3dResizeThreeLines","s3dResolveColor","s3dRoundedCornerCurve","s3dRunDeferredLabelSync","s3dScheduleDeferredLabelSync","s3dScheduleLabelUpdate","s3dScheduleMarkerMotion","s3dScheduleTerrainRefresh","s3dScheduleTerrainRefreshDebounced","s3dScheduleTerrainRetry","s3dSetCachedScreenProjection","s3dSetCameraMoving","s3dSetData","s3dSimplifyPoints","s3dStyleSwapSeq","s3dSyncMarkerGeometry","s3dSyncThreeLines","s3dSyncThreeProgress","s3dTemplateKey","s3dTerrainDegraded","s3dTerrainElevationCache","s3dTerrainErrorNotifiedAtMs","s3dTerrainMaxM","s3dTerrainRefreshRaf","s3dTerrainRefreshTimer","s3dTerrainRetryTimer","s3dTerrainSampleRadiusM","s3dTerrainSingleSample","s3dTerrainVersion","s3dTerrainZoomBucket","s3dThree","s3dThreeSegmentSignature","s3dTrackLineFeature","s3dTrackLineFeatures","s3dTrackPointCoords","s3dUnbindPopupDetails","s3dUnproject3DPoint","s3dUnprojectAtElevation","s3dUpdateDomLabelsCollision","s3dUpdateDomMarkerPosition","s3dUpdateDomMarkerPositions","s3dUpdateHaloScale","s3dUpsertDomMarker","s3dVarioTrackColors","s3dViewportSize","s3dWrapLon","sanitizeWeather","satelliteLabelsLayer","satelliteLayer","save24hAlerts","saveAirspacePrefs","saveBookmarks","saveBuddies","saveDdbCache","saveMenuPrefs","saveNameCache","savePinnedAircraft","saveSavedAirspaces","savedAirspaces","savedBaroEnabled","savedBaseLayer","savedLocationCycleIndex","savedMarkerWindow","savedOverlays","savedTrackWindow","savedTypes","savedVarioTrackMode","savedViewMode","scaleControl","scaleControlImperial","scheduleHeaderAutoClose","scheduleMarkerLabelUpdate","scheduleRender","scheduleReplayPanEnd","scrollAircraftListToTop","scrollListTopBtn","search24hResults","search24hSeq","searchPanel","searchResultGroup","searchResultMarkers","searchTimer","searchToggle","selectAircraftFromList","selectMeasurePoint","selectedMeasureIndex","selectedStationVisuals","selectedTracks","selectedTypeLabels","serverClockOffsetMs","serverNow","set3DBaseStyle","set3DMapPaused","setBaroEnabled","setDdbCacheEntry","setHeaderCollapsed","setMeasureMode","setMeasurePopupDetached","setStatus","setTrackColorMode","setViewMode","setWindAloftChipCollapsed","setup3DLayers","shortcutsControl","shortcutsModal","shouldShowLiveHud","showAllTypes","showHashLookupMessage","showMessagePopup","showSearchResultPopup","showToast","signalBarsHtml","siteHeader","smoothFpvPitch","soundingContextForAircraft","soundingDataIsFresh","soundingPointKey","soundingPointParams","soundingPopupFetchSeq","soundingPopupPendingKey","soundingWindArrow","speedUnit","splitTrackSegments","start3DFollowAlign","startMeasure3DDrag","stationRangeLayer","stationRangePaneName","stationRangePointKm","stationRangeSegments","stationRangeSig","stationRangeSignature","stationRangeVisuals","stationStatsCache","statusColor","stepLiveFollowSmooth","stop3DFollowAlign","stopLiveFollowSmoothRaf","suppressFollowZoomSaveUntil","suppressNextOutsideClick","suppressOutsideClick","suppressOutsideClickTimer","sync3DAirspace","sync3DTask","sync3DBulk","sync3DFromLeaflet","sync3DLive","sync3DMapVisibility","syncMap3dGroundClamp","sync3DReplayFieldPositions","sync3DReplayFocus","sync3DReplayMode","sync3DReplayPoints","sync3DReplayProgress","sync3DReplayTrack","sync3DSatLabels","sync3DThermals","sync3DThermalsFromActive","sync3DTracks","sync3DWindAloft","syncAirspaceSettingsUI","syncAll3DData","syncAutoGlobeProjection","syncBaroButton","syncBottomBarOffset","syncBuddyNames","syncChaseTerrainPitch","syncClearAirspaceButton","syncClearTracksButton","syncWatchHud","syncHeaderUi","syncInstallAppButton","syncLeafletFrom3D","syncListFilterPill","syncListMode","syncLiveMarkers","syncMapFullscreenUi","syncMapMultiTouch","syncMarkerPopupHandlersForMeasure","syncMeasure3DDots","syncMeasureCursor","syncMeasureSelection","syncNotifyButtons","syncNotifyState","syncRaisedPopupPane","syncRecenterButton","syncReplayChaseTerrainPitch","syncReplaySpeedUi","syncScaleControl","syncScrollListTopBtn","syncStationRange3D","syncStationRangeLayer","syncStickyTop","syncTrackLayersOnMap","syncTrackModeButtons","syncUnselectAllButton","syncUnitButtons","syncVarioLegend","syncViewModeControl","syncWindAloftChipLauncher","telemetryCache","tempUnit","terrainLayer","thermal1hLayer","thermalLayer","thermalNormLon","thermalParamsForBounds","toggle3DView","toggleBuddy","toggleFollow","toggleFollowFromList","toggleMapFullscreen","togglePin","toggleSelection","toggleShortcuts","toggleToolbarMenu","toggleTrackVisibility","toolbarMenuControl","toolbarMenuPanel","toolbarMenuToggle","trackCornerTrimMeters","trackMetersPerPixel","trackPaneName","trackReqSeq","trackWindowCutoffSec","tracksVisible","triggerOutsideSwipe","trimTrackEndByPx","s3dTrackGapPxFor","setS3dMarkerSize","typeHiddenViewportCount","typeName","typeStripeColor","unclusterFollowedMarker","updateCoverageLayer","updateFilterBadge","updateListHint","updateMapAttribution","updateMarkerLabels","updateMeasureReadout","updatePopupBarogram","updateSavedLocationCycleButton","updateSearchUi","updateStatusUpdated","updateUrlHash","updateWeatherCache","updateWindAloftChip","updateWindAloftLayer","useImperialDistanceUnits","userLocationMarker","varioColor","varioPolylineRuns","varioSegmentColor","varioTrackMode","view3DModeControl","viewMode3D","viewModeSwitchPending","viewModeSwitchTimer","visibleBottomBarEl","wasDisconnected","weatherSeenFields","weatherSeenMap","weatherWithSeen","windAloftAggregateCells","windAloftBoundsArea","windAloftBoundsContainsPoint","windAloftBoundsIntersects","windAloftBuildInfoHtml","windAloftBuildReadingsHtml","windAloftBuildSurfaceHtml","windAloftCellStyle","windAloftChipActionsHtml","windAloftChipCollapsed","windAloftChipDrag","windAloftChipEventsBound","windAloftChipIconHtml","windAloftChipInfoOpen","windAloftChipLastData","windAloftChipLauncherControl","windAloftChipMapWrap","windAloftChipPos","windAloftChipStationFallback","windAloftCircleRing","windAloftGridData","windAloftGridFetchAt","windAloftGridPending","windAloftGridPromise","windAloftGridStepForZoom","windAloftHasCenterCell","windAloftLastPointRadius","windAloftLayer","windFlowLayer","windFlowHighSpec","windAloftOutlinePaneName","windAloftOverlayEnabled","windAloftRegionCenter","windAloftRegionHash","windAloftRegionLabel","windAloftRenderKey","windAloftSoundingKeyForView","windAloftSpoke","windAloftTerrainCache","windAloftTerrainForPoint","wrapWindAloftChipScroll","wxCache"];
  for (const k of defs) {
    if (k in G) continue;
    try {
      Object.defineProperty(G, k, {
        get() { try { return eval(k); } catch { return undefined; } },
        set(v) { try { eval(k + ' = v'); } catch {} },
        enumerable: true, configurable: true
      });
    } catch {}
  }
})();
const compactMenuQuery = window.matchMedia('(max-width:800px)');
const BIR = [32.037, 76.708];
const PINNED_STORAGE_KEY = 'ogn_pinned_aircraft';
const BUDDIES_STORAGE_KEY = 'ogn_buddies';
const MENU_PREFS_STORAGE_KEY = 'ogn_menu_prefs';
const ALERTS_24H_STORAGE_KEY = 'ogn_alerts_24h';
const NAME_CACHE_STORAGE_KEY = 'ogn_name_cache';
const DDB_CACHE_STORAGE_KEY = 'ogn_ddb_cache';
const AIRSPACE_STORAGE_KEY = 'ogn_custom_airspace_geojson';
const SAVED_AIRSPACES_STORAGE_KEY = 'ogn_saved_airspaces';
const AIRSPACE_PREFS_STORAGE_KEY = 'ogn_airspace_prefs';
const WIND_CHIP_POS_STORAGE_KEY = 'ogn_wind_aloft_chip_pos';
const NAME_CACHE_MAX = 1000;
const DDB_CACHE_MAX = 1000;
const WX_CACHE_TTL_MS = 30 * 60 * 1000;
const WX_FIELD_TTL_MS = 30 * 60 * 1000;
const WX_FIELDS = ['dir', 'spdKmh', 'gustKmh', 'tempC', 'pressureHpa', 'humidityPct'];
const ALERT_24H_TTL_MS = 24 * 60 * 60 * 1000;
const LAST_KNOWN_TTL_MS = 24 * 60 * 60 * 1000;
const SOUNDING_CEILING_TIP = 'Estimated from the last hour of local sailplane/paraglider climbs (≥0.5 m/s, at least 2 aircraft); 90th percentile, rounded to 10 m. Not a forecast or hard ceiling.';
const SOUNDING_CLOUD_TIP = 'Estimated cloud base from the nearest recent station temperature and humidity using the Magnus dewpoint and Bolton LCL. AGL is above ground; MSL is shown when station elevation is known.';
const SOUNDING_WIND_TIP = 'Wind comes from fitted near-complete circles in the last hour: direction is the circular median and speed is the mean of the retained turns, grouped in 250 m altitude bands.';
// Chevron used by the expanded chip's collapse button, matching the replay bar.
const CHIP_COLLAPSE_ICON_DOWN = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 6l5 5 5-5"/></svg>';
// Shared chevron used by the replay bar, HUD and profile panels.
const PANEL_CHEVRON_ICON = CHIP_COLLAPSE_ICON_DOWN;
// Explicit info glyph: the old data-URI path rendered empty in Chrome, leaving
// only the focus ring visible. currentColor keeps it theme-adaptive.
const CHIP_INFO_ICON =
  '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">' +
  '<circle cx="10" cy="10" r="7.2" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
  '<path d="M10 8.6v5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
  '<circle cx="10" cy="6.1" r="1.05" fill="currentColor"/>' +
  '</svg>';
// Wind glyph from ~/Desktop/wind.svg; reused by the collapsed launcher and open chip.
const WIND_ALOFT_ICON =
  '<svg viewBox="0 0 1365.3333 1386.6667" width="20" height="20" aria-hidden="true" focusable="false">' +
  '<path fill="currentColor" d="m 844.97389,1201.8303 c -60.83412,-7.203 -112.68913,-49.6677 -131.35301,-107.5665 -16.49132,-51.1593 -6.05829,-100.75643 28.45459,-135.26933 20.80911,-20.8091 53.74492,-35.5809 79.56508,-35.6851 l 7.33334,-0.03 -0.37076,39.72 -0.37077,39.71993 -3.97084,0.3026 c -13.16232,1.0029 -28.44194,12.1527 -34.69816,25.3198 -6.22327,13.0978 -4.47222,33.8885 4.39525,52.1864 6.07049,12.5263 21.19275,27.4431 34.40961,33.942 14.49997,7.1299 29.93846,9.6406 46.3301,7.5344 24.80834,-3.1876 43.04392,-10.3394 61.57174,-24.1478 21.75814,-16.2158 36.83729,-38.019 44.84855,-64.8471 2.75865,-9.2381 3.64485,-15.5568 4.1733,-29.7557 0.83736,-22.49933 -1.81533,-40.92363 -9.08222,-63.08083 -9.85465,-30.0475 -25.01726,-53.9786 -48.75442,-76.9488 -26.20916,-25.3624 -55.22465,-40.856 -93.14805,-49.7391 l -12,-2.8108 -410.99997,-0.3823 -410.999983,-0.3822 v -39.9627 -39.9628 l 560.999973,-0.3905 c 533.62186,-0.3715 561.48806,-0.507 570.99996,-2.7766 5.5,-1.3123 16.0908,-4.4084 23.5351,-6.8802 55.3192,-18.36804 99.428,-61.69109 118.849,-116.7318 7.472,-21.17623 9.9357,-35.65367 10.0843,-59.25778 0.1012,-16.08609 -0.4261,-23.54285 -2.1439,-30.31641 -13.9946,-55.18113 -58.104,-92.40241 -114.3029,-96.45333 -44.4579,-3.20461 -82.5716,31.70535 -82.6685,75.71973 -0.049,22.06524 15.3507,40.43925 36.2114,43.20653 l 6.4355,0.8537 v 40.02493 40.02493 l -11.1668,-0.85835 c -42.5942,-3.27405 -81.88,-31.01453 -100.26,-70.79556 -7.4322,-16.08608 -10.0879,-27.51519 -10.8604,-46.7395 -1.1088,-27.5909 3.5724,-49.10455 16.2469,-74.66667 24.7326,-49.88155 72.7765,-82.0972 129.3904,-86.7624 34.3447,-2.83013 81.0585,8.74258 113.5457,28.12943 72.7818,43.43275 110.4914,124.31987 97.8845,209.96232 -3.4066,23.14241 -7.7584,40.93419 -14.2858,58.40552 -30.7561,82.32251 -98.9568,144.42291 -183.182,166.79701 -30.0227,7.9754 -35.7761,8.4523 -109.8149,9.1033 l -67.83589,0.5964 5.94153,6.2176 c 31.68816,33.1601 55.62306,78.9978 65.59156,125.6142 5.1473,24.0711 6.5477,39.2136 5.8254,62.99223 -1.0165,33.4614 -7.7567,59.4252 -23.0216,88.6808 -17.9329,34.3688 -45.60239,62.9346 -80.32072,82.9225 -22.50048,12.9539 -55.15561,22.9166 -83.0112,25.3256 -17.17451,1.4854 -20.68159,1.4748 -33.99999,-0.1021 z M 142.97393,935.28127 v -40 h 232.66665 232.66665 v 40 40 H 375.64058 142.97393 Z M 0.307267,604.63922 v -39.97535 l 345.666653,-0.42516 c 382.44941,-0.4704 351.46728,0.25764 379.54856,-8.9189 77.88248,-25.4508 130.71242,-97.11493 131.24795,-178.03859 0.17613,-26.61486 -6.86391,-50.6577 -20.88726,-71.33334 -6.00581,-8.8548 -21.7426,-24.78831 -31.11792,-31.50692 -24.66925,-17.67865 -61.51458,-26.75203 -86.26994,-21.24449 -31.49504,7.00698 -54.79729,31.0139 -60.29843,62.12185 -3.29992,18.66046 -0.24231,30.71107 10.78306,42.49809 6.37379,6.81409 15.4615,11.61093 25.11907,13.2588 l 5.54155,0.94555 0.35348,39.82848 0.35348,39.82849 -11.18701,-0.85991 c -29.07138,-2.2346 -58.74967,-16.72436 -78.96574,-38.55324 -22.05107,-23.81029 -32.79308,-51.55372 -32.90477,-84.98336 -0.13956,-41.76741 16.30768,-80.55118 46.93099,-110.66668 20.06248,-19.72979 43.52436,-32.89752 71.78351,-40.28771 14.25376,-3.72757 17.58097,-4.09911 37.63606,-4.2027 32.65082,-0.16864 57.02582,5.26636 86.62926,19.31612 22.17824,10.52576 38.59146,22.20593 56.79006,40.41361 49.76888,49.79369 68.91412,114.68749 55.88565,189.42736 -13.20872,75.77388 -58.55776,142.37518 -125.08074,183.69827 -33.34053,20.71065 -76.97971,34.90576 -117.67231,38.27688 -9.89373,0.81963 -142.99326,1.32395 -352.88523,1.33709 L 0.307267,644.61456 Z M 142.86282,478.7272 c -0.30556,-0.30471 -0.38809,-18.30471 -0.18342,-40 l 0.37215,-39.44598 h 170.62784 170.62785 v 40 40 H 313.86281 c -93.74444,0 -170.69444,-0.24931 -170.99999,-0.55402 z"/>' +
  '</svg>';
const OFFLINE_THRESHOLD_SEC = 180;
const MIN_VALID_TEMP_C = -50;
const MAX_VALID_TEMP_C = 55;
const TRACK_COLORS = ['#38bdf8','#f97316','#a855f7','#22c55e','#f43f5e','#eab308','#ec4899','#14b8a6','#818cf8','#84cc16'];
// One colour shared by every competition aircraft. Picked from the palette
// once and persisted; the Competition title dot can replace it with any hex.
const COMP_STRIPE_COLOR_KEY = 'ogn_comp_stripe_color';
let compStripeColor = (() => {
  const pick = () => TRACK_COLORS[Math.floor(Math.random() * TRACK_COLORS.length)];
  try {
    const saved = localStorage.getItem(COMP_STRIPE_COLOR_KEY) || '';
    if (/^#[0-9a-f]{6}$/i.test(saved)) return saved;
    const chosen = pick();
    localStorage.setItem(COMP_STRIPE_COLOR_KEY, chosen);
    return chosen;
  } catch (_) { return pick(); }
})();
// Per-aircraft colour overrides, persisted so a chosen colour survives reloads.
const CUSTOM_AIRCRAFT_COLORS_KEY = 'ogn_aircraft_colors_v1';
const customAircraftColors = new Map();
try {
  const savedCustom = JSON.parse(localStorage.getItem(CUSTOM_AIRCRAFT_COLORS_KEY) || '{}');
  if (savedCustom && typeof savedCustom === 'object') {
    for (const [key, value] of Object.entries(savedCustom)) {
      if (/^#[0-9a-f]{6}$/i.test(value)) customAircraftColors.set(canonicalAddress(key), value);
    }
  }
} catch (_) {}
function saveCustomAircraftColors() {
  try { localStorage.setItem(CUSTOM_AIRCRAFT_COLORS_KEY, JSON.stringify(Object.fromEntries(customAircraftColors))); } catch (_) {}
}
// Auto-selected tracks keep their random palette colour; an explicit choice
// (manual selection or a stored override) wins everywhere, including replay.
function aircraftColorOverride(addr) {
  if (!addr) return null;
  const key = canonicalAddress(addr);
  return autoSelectedTracks.has(key) ? null : (customAircraftColors.get(key) || null);
}
const LIVE_TRACK_MAX_POINTS = 1500; // matches the backend's non-full track thinning target

const $ = id => document.getElementById(id);

// Floating map panels share one stacking order: the last one opened wins.
// Emergency alerts are deliberately excluded and keep --emergency-z so they always win.
const OVERLAY_Z_BASE = 1050; // matches CSS --overlay-z; above Leaflet controls (1000)
let overlayZSeq = OVERLAY_Z_BASE;

// First-time visitor overlay for map buttons
const FIRST_VISIT_OVERLAY_KEY = 'ogn_first_visit_overlay';
const overlayEl = $('firstVisitOverlay');
function openMapTipsOverlay() {
  if (!overlayEl) return;
  overlayEl.classList.add('show');
  // Lock body scroll while overlay is open (prevents mobile list swipe + scroll)
  try {
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    document.body.style.overflow = 'hidden';
  } catch (_) {}
}
function showFirstVisitOverlay() {
  if (!overlayEl) return;
  // Only show if not already dismissed
  try { if (localStorage.getItem(FIRST_VISIT_OVERLAY_KEY) === 'dismissed') return; } catch (_) {}
  openMapTipsOverlay();
}
function dismissFirstVisitOverlay() {
  try { localStorage.setItem(FIRST_VISIT_OVERLAY_KEY, 'dismissed'); } catch (_) {}
  if (overlayEl) overlayEl.classList.remove('show');
  // Restore body scroll
  try {
    document.documentElement.style.overflow = '';
    document.documentElement.style.overscrollBehavior = '';
    document.body.style.overflow = '';
  } catch (_) {}
}
if (overlayEl) {
  // Wire up the "Got it" button
  const gotItBtn = overlayEl.querySelector('#overlayGotIt');
  if (gotItBtn) {
    gotItBtn.addEventListener('click', dismissFirstVisitOverlay);
  }
  // Wire up the close (×) button
  const closeBtn = overlayEl.querySelector('#overlayClose');
  if (closeBtn) {
    closeBtn.addEventListener('click', dismissFirstVisitOverlay);
  }
  // Wire up the backdrop — clicking anywhere on the dimmed area dismisses
  // and stops the event from reaching the map/status-row underneath
  const backdrop = overlayEl.querySelector('#overlayBackdrop');
  if (backdrop) {
    backdrop.addEventListener('click', e => {
      e.stopPropagation();
      dismissFirstVisitOverlay();
    });
  }
  // Block touch scrolling on the backdrop/non-card area so it never
  // propagates to the underlying map or status-row (which opens the
  // aircraft list on mobile). Allow scrolling inside the card.
  overlayEl.addEventListener('touchmove', e => {
    const t = e.target instanceof Element ? e.target : null;
    if (t && t.closest('.overlay-card')) return;
    e.preventDefault();
    e.stopPropagation();
  }, { passive: false });
}
$('btnMapTips')?.addEventListener('click', () => {
  try { closeToolbarMenu(false); } catch (_) {}
  openMapTipsOverlay();
});
// Replay bar: both the expanded bar and the collapsed pill are movable, and
// each state remembers its own position. Defaults are the CSS placements
// (pill bottom-centre, expanded bar docked at the bottom).
let replayBarPos = null;
let replayBarPosPill = null;
const REPLAY_BAR_POS_KEY = 'ogn_replay_bar_position';
const REPLAY_BAR_POS_PILL_KEY = 'ogn_replay_bar_position_pill';
function replayBarActivePos() {
  return $('replayBar')?.classList.contains('collapsed') ? replayBarPosPill : replayBarPos;
}
function setReplayBarActivePos(pos) {
  if ($('replayBar')?.classList.contains('collapsed')) replayBarPosPill = pos;
  else replayBarPos = pos;
}
function applyReplayBarPosition() {
  const bar = $('replayBar');
  const wrap = $('mapWrap');
  if (!bar || !wrap) return;
  const pos = replayBarActivePos();
  if (!pos) {
    bar.style.left = '';
    bar.style.top = '';
    bar.style.bottom = '';
    bar.style.right = '';
    bar.style.transform = '';
    return;
  }
  const maxLeft = Math.max(4, wrap.clientWidth - bar.offsetWidth - 4);
  const maxTop = Math.max(4, wrap.clientHeight - bar.offsetHeight - 4);
  pos.left = Math.min(maxLeft, Math.max(4, Number(pos.left) || 4));
  pos.top = Math.min(maxTop, Math.max(4, Number(pos.top) || 4));
  bar.style.left = `${pos.left}px`;
  bar.style.top = `${pos.top}px`;
  // Both top and bottom would stretch the box; the transform must go too.
  bar.style.bottom = 'auto';
  bar.style.right = 'auto';
  bar.style.transform = 'none';
}
function persistReplayBarPosition() {
  try {
    if (replayBarPos) localStorage.setItem(REPLAY_BAR_POS_KEY, JSON.stringify(replayBarPos));
    if (replayBarPosPill) localStorage.setItem(REPLAY_BAR_POS_PILL_KEY, JSON.stringify(replayBarPosPill));
  } catch (_) {}
}

function bringToFront(el) {
  if (!el) return;
  el.style.zIndex = String(++overlayZSeq);
}

// Only one popup may be open: opening another closes the previous one. Map clicks
// and Escape still do not dismiss a popup; its close button or an explicit app
// action does.
const POPUP_OPTIONS = { autoClose: true, closeOnClick: false, closeOnEscapeKey: false };

const THEME = (() => {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    accent: v('--accent', '#57d3b0'),
    yellow: v('--yellow', '#f5c451'),
    red: v('--red', '#f07878'),
    text: v('--text', '#edf4f8'),
    bg: v('--bg', '#101923'),
    muted: v('--muted', '#9aabba')
  };
})();

function s3dRefreshThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  Object.assign(THEME, {
    accent: v('--accent', THEME.accent),
    yellow: v('--yellow', THEME.yellow),
    red: v('--red', THEME.red),
    text: v('--text', THEME.text),
    bg: v('--bg', THEME.bg),
    muted: v('--muted', THEME.muted)
  });
  s3dClearCssColorCache();
  for (const item of map3dDomMarkers.values()) s3dRefreshMarkerStyle(item);
  s3dRefreshBulkLayerColors();
}

// N2: every ogn-proxy.php fetch goes through proxyFetch so a hung request
// fails promptly instead of wedging live polling or replay until the browser
// TCP timeout. Composes with the replay supersede signals (the composed signal
// aborts when either the timeout fires or the caller supersedes the request).
const PROXY_TIMEOUT_MS = { default: 12000, live: 15000, fullTrack: 25000, bircom: 20000 };
async function proxyFetch(url, { timeoutMs = PROXY_TIMEOUT_MS.default, signal, ...opts } = {}) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (e) {
    // Supersede aborts propagate unchanged; a timeout throws a distinct plain
    // Error so catch paths can tell "too slow" from "replaced by a newer one".
    if (timedOut) throw new Error(`Proxy request timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// Persistent menu preferences across reloads & reconnects
let altUnit = 'm';
let speedUnit = 'kmh';
let tempUnit = 'c';
let climbUnit = 'mps';
let alertsEnabled = false;
let notifyPinnedEnabled = false;
let notifyStarredEnabled = false;
let lastSoundingData = null;
// 0 = latest trailing-hour profile; >0 = epoch-second window end chosen with
// the chip's ‹ › stepper (15-minute steps within the worker's 1 h window).
let windAloftAtSec = 0;
let windPrevSliceAvail = null;
let windPrevSliceKey = '';
let windSliceProbeSeq = 0;
let soundingPopupFetchSeq = 0;
let soundingPopupPendingKey = '';
let windAloftChipCollapsed = false;
let windAloftChipInfoOpen = false;
let windAloftWxOpen = false;
let windAloftChipLastData = undefined;
let windAloftChipEventsBound = false;
let windAloftChipLauncherControl = null;
let windAloftChipPos = null;
let windAloftChipDrag = null;
let savedTypes = ['para', 'wx', 'bircom'];
let savedMarkerWindow = '900';
let savedTrackWindow = '43200';
let savedVarioTrackMode = false;
let savedBaroEnabled = false;
let savedViewMode = '2d'; // '2d' | '3d' (globe is auto by zoom, not a mode)
let savedBaseLayer = 'terrain';
let savedOverlays = ['atmosphere'];
let listSort = 'name';
let search24hResults = [];   // aircraft found outside the viewport via the 24h search fallback
let search24hSeq = 0;
let applyingSavedLayers = false;
let baroEnabled = false;
let collectorPaused = false;
let lastFetchOkAtMs = 0;
let lastFetchAttemptAtMs = 0;
let feedDataUpdatedMs = 0;   // newest timestamp actually stored by the collector
let feedResumePending = false; // hide "collector paused" until the first poll after a resume/online event
let feedPausedConfirmPolls = 0; // consecutive successful polls reporting >120 s stale collector data
let feedSlowConfirmPolls = 0; // consecutive successful polls reporting >60 s stale collector data
let lastStatusKind = 'connecting';
let lastStatusText = 'Connecting to live feed…';
let hashLookupMessageUntilMs = 0;
let hashMessagePopup = null;
let savedAirspaces = [];
let listHintExpanded = false;
// Live topographic profile: viewport west→east transect at the centre latitude.
let profileOn = false;
let profileCollapsed = false;
let profileSig = '';
let profileAltLineM = null; // datum-line altitude (m, session-only); null = mid-extents on first render
let profileGeom = null; // last render's {min,max,span,top,bottom,H,W} for drag conversion
let profileAltLineDrag = null;
let profileDatumKm = 0; // vertical datum position: signed km from transect centre (session-only)
let profileDatumVDrag = null;
const PROFILE_DATUM_IDLE_HIDE_MS = 5000; // hide the measuring lines + readout after this much inactivity
let profileDatumHideTimer = null;
let profileDatumSeen = false; // datum rendered at least once since the panel opened
let carGroupExpandedRep = null; // representative address whose car group is fanned out (spiderfy), or null
let lastCarGroups = null; // last allMarkerGroups() result (car + pilot groups) from syncLiveMarkers
let carSpiderLayer = null;
let carSpiderLegs = null;
let carSpiderSig = '';
let carSpiderZoom = null;
let profilePos = null; // { top } relative to .map-wrap; null = CSS default
let profileLayerSyncing = false; // guards the pseudo-layer's onAdd/onRemove callbacks
let profileDrag = null;
let profileDragMoved = false;
const PROFILE_SAMPLES = 64;
const PROFILE_CORRIDOR_KM = 8;
let tracksVisible = true;
let savedTracksVisible = true;
let replayTimeMode = 'browser'; // 'browser' clock or time at the current trackpoint
let varioSoundOn = false;
let s3dAltitudeLine = false;
let s3dHighContrast = false;
let s3dHaloEnabled = true;
let savedS3dHaloEnabled = true;
let s3dMarkerSize = 'L'; // 'S' | 'M' | 'L' | 'true'
let savedS3dMarkerSize = 'L';
let s3dTrueScaleEnabled = false; // derived: s3dMarkerSize === 'true'
// Cinematic camera (opt-in layer over chase, live + replay; shared toggle).
let cinematicMode = false;
let savedReplayLabelsHidden = null;
let replayLabelsHidden = false; // derived from labelsMode: labelsMode === 'none'
let labelsMode = 'declutter'; // 'none' | 'declutter' | 'all' (Aircraft labels pref)
let savedLabelsMode = 'declutter';
const locationTzCache = new Map();

try {
  const prefs = JSON.parse(localStorage.getItem(MENU_PREFS_STORAGE_KEY) || '{}');
  if (prefs.altUnit === 'ft') altUnit = 'ft';
  if (prefs.speedUnit === 'kt' || prefs.speedUnit === 'mph') speedUnit = prefs.speedUnit;
  if (prefs.tempUnit === 'f') tempUnit = 'f';
  // Old Imperial preferences used fps; the Aviation/US presets now use fpm.
  if (prefs.climbUnit === 'fps' || prefs.climbUnit === 'fpm') climbUnit = 'fpm';
  if (typeof prefs.alertsEnabled === 'boolean') alertsEnabled = prefs.alertsEnabled;
  // Older versions only had one pinned-alerts toggle; migrate it to Pinned notify.
  if (typeof prefs.notifyPinnedEnabled === 'boolean') notifyPinnedEnabled = prefs.notifyPinnedEnabled;
  else if (typeof prefs.alertsEnabled === 'boolean') notifyPinnedEnabled = prefs.alertsEnabled;
  if (typeof prefs.notifyStarredEnabled === 'boolean') notifyStarredEnabled = prefs.notifyStarredEnabled;
  alertsEnabled = notifyPinnedEnabled || notifyStarredEnabled;
  if (Array.isArray(prefs.types) && prefs.types.length > 0) savedTypes = prefs.types;
  if (typeof prefs.markerWindow === 'string' && prefs.markerWindow) savedMarkerWindow = prefs.markerWindow;
  if (typeof prefs.trackWindow === 'string' && prefs.trackWindow) {
    savedTrackWindow = prefs.trackWindow === 'today' ? '86400' : prefs.trackWindow;
  }
  if (typeof prefs.varioTrackMode === 'boolean') savedVarioTrackMode = prefs.varioTrackMode;
  if (typeof prefs.baroEnabled === 'boolean') {
    savedBaroEnabled = prefs.baroEnabled;
    baroEnabled = prefs.baroEnabled;
  }
  if (typeof prefs.tracksVisible === 'boolean') {
    savedTracksVisible = prefs.tracksVisible;
    tracksVisible = prefs.tracksVisible;
  }
  if (typeof prefs.baseLayer === 'string' && prefs.baseLayer) savedBaseLayer = prefs.baseLayer;
  if (prefs.viewMode === '3d' || prefs.viewMode === '2d') savedViewMode = prefs.viewMode;
  else if (prefs.viewMode === 'globe') savedViewMode = '3d'; // legacy explicit-globe pref migrates to 3D (auto-globe by zoom)
  else if (typeof prefs.view3d === 'boolean') savedViewMode = prefs.view3d ? '3d' : '2d';
  if (Array.isArray(prefs.overlays)) {
    savedOverlays = prefs.overlays.filter(v => typeof v === 'string');
    if (!savedOverlays.includes('atmosphere')) savedOverlays.push('atmosphere');
  }
  if (['name', 'type', 'climb', 'speed', 'status', 'latest'].includes(prefs.listSort)) listSort = prefs.listSort;
  if (prefs.replayTimeMode === 'track') replayTimeMode = 'track';
  if (prefs.varioSound === true) varioSoundOn = true;
  if (prefs.cinematicMode === true) cinematicMode = true;
  // Pan-test capture aid: ?cinePanTest=1 forces long tour pans on demand
  // (see setCinePanTestMode in cine.js). Inert without the parameter.
  try {
    if (new URLSearchParams(location.search).has('cinePanTest')) { setCinePanTestMode(true); cinematicMode = true; }
  } catch (_) {}
  if (prefs.s3dAltitudeLine === true) s3dAltitudeLine = true;
  if (prefs.s3dHighContrast === true) s3dHighContrast = true;
  if (typeof prefs.s3dHaloEnabled === 'boolean') {
    savedS3dHaloEnabled = prefs.s3dHaloEnabled;
    s3dHaloEnabled = prefs.s3dHaloEnabled;
  }
  if (['S', 'M', 'L', 'true'].includes(prefs.s3dMarkerSize)) {
    savedS3dMarkerSize = prefs.s3dMarkerSize;
    s3dMarkerSize = prefs.s3dMarkerSize;
  } else if (typeof prefs.s3dTrueScaleEnabled === 'boolean') {
    // Migrate the old True Scale toggle into the 4-way size preference.
    savedS3dMarkerSize = prefs.s3dTrueScaleEnabled ? 'true' : 'L';
    s3dMarkerSize = savedS3dMarkerSize;
  }
  s3dTrueScaleEnabled = s3dMarkerSize === 'true';
  if (typeof prefs.replayLabelsHidden === 'boolean') {
    savedReplayLabelsHidden = prefs.replayLabelsHidden;
    replayLabelsHidden = prefs.replayLabelsHidden;
  }
  if (['none', 'declutter', 'all'].includes(prefs.labelsMode)) {
    savedLabelsMode = prefs.labelsMode;
    labelsMode = prefs.labelsMode;
    replayLabelsHidden = labelsMode === 'none';
    savedReplayLabelsHidden = replayLabelsHidden;
  } else if (typeof prefs.replayLabelsHidden === 'boolean') {
    // Migrate the old ON/OFF labels toggle into the 3-way mode pref.
    savedLabelsMode = prefs.replayLabelsHidden ? 'none' : 'declutter';
    labelsMode = savedLabelsMode;
  }
} catch (e) {}

try {
  windAloftChipCollapsed = localStorage.getItem('ogn_wind_aloft_chip_collapsed') === '1';
  profileOn = localStorage.getItem('ogn_profile_on') === '1';
  profileCollapsed = localStorage.getItem('ogn_profile_collapsed') === '1';
  const rawReplayPos = JSON.parse(localStorage.getItem(REPLAY_BAR_POS_KEY) || 'null');
  if (rawReplayPos && Number.isFinite(Number(rawReplayPos.left)) && Number.isFinite(Number(rawReplayPos.top))) {
    replayBarPos = { left: Number(rawReplayPos.left), top: Number(rawReplayPos.top) };
  }
  const rawReplayPillPos = JSON.parse(localStorage.getItem(REPLAY_BAR_POS_PILL_KEY) || 'null');
  if (rawReplayPillPos && Number.isFinite(Number(rawReplayPillPos.left)) && Number.isFinite(Number(rawReplayPillPos.top))) {
    replayBarPosPill = { left: Number(rawReplayPillPos.left), top: Number(rawReplayPillPos.top) };
  }
  const rawProfilePos = JSON.parse(localStorage.getItem('ogn_profile_position') || 'null');
  if (rawProfilePos && Number.isFinite(Number(rawProfilePos.top))) profilePos = { top: Number(rawProfilePos.top) };
  const rawPos = JSON.parse(localStorage.getItem(WIND_CHIP_POS_STORAGE_KEY) || 'null');
  if (rawPos && Number.isFinite(Number(rawPos.left)) && Number.isFinite(Number(rawPos.top))) {
    windAloftChipPos = { left: Number(rawPos.left), top: Number(rawPos.top) };
  }
} catch (e) {}


try {
  const rawAirspaces = JSON.parse(localStorage.getItem(SAVED_AIRSPACES_STORAGE_KEY) || 'null');
  if (Array.isArray(rawAirspaces)) {
    savedAirspaces = rawAirspaces
      .filter(a => a && typeof a === 'object')
      .slice(0, 12)
      .map((a, i) => {
        const geojson = normalizeAirspaceGeoJson(a.geojson);
        if (!geojson) return null;
        return {
          id: typeof a.id === 'string' && a.id ? a.id : `as${i + 1}`,
          name: cleanName(a.name).slice(0, 32) || `Airspace ${i + 1}`,
          enabled: a.enabled !== false,
          geojson
        };
      })
      .filter(Boolean);
  } else {
    const legacy = localStorage.getItem(AIRSPACE_STORAGE_KEY);
    if (legacy) {
      const geojson = normalizeAirspaceGeoJson(JSON.parse(legacy));
      if (geojson) savedAirspaces.push({ id: 'as1', name: deriveAirspaceName(geojson, 'Imported airspace', 1), geojson });
      localStorage.removeItem(AIRSPACE_STORAGE_KEY);
    }
  }
} catch (e) {}

function getCurrentTypesArray() {
  const boxes = [...$('type').querySelectorAll('input[type="checkbox"]')];
  const allBox = boxes.find(b => b.value === 'all');
  if (allBox && allBox.checked) return ['all'];
  const chosen = boxes.filter(b => b.value !== 'all' && b.checked).map(b => b.value);
  return chosen.length > 0 ? chosen : ['all'];
}

function isDefaultPrefsState() {
  // Type filters and search live outside the Preferences menu now, so they
  // must not light the gear badge. Only in-menu preferences count.
  return $('markerWindow').value === '900' &&
    $('trackWindow').value === '43200' &&
    !varioTrackMode &&
    !baroEnabled &&
    s3dHaloEnabled &&
    s3dMarkerSize === 'L' &&
    tracksVisible &&
    labelsMode === 'declutter' &&
    isMetricPreset();
}

function updateFilterBadge() {
  $('mapFilterToggle').classList.toggle('has-badge', !isDefaultPrefsState());
}

function updateSearchUi() {
  const has = $('search').value.trim().length > 0;
  $('btnSearchToggle')?.classList.toggle('has-query', has);
  // One shared search: the same query filters the competition participant
  // cards (comp.js owns that filter; a stale comp.js just has no hook).
  if (typeof setCompSearchQuery === 'function') setCompSearchQuery($('search').value);
  updateFilterBadge();
}

function syncNotifyButtons() {
  ['Pinned', 'Starred'].forEach(name => {
    const btn = $(`btnNotify${name}`);
    if (!btn) return;
    const enabled = name === 'Pinned' ? notifyPinnedEnabled : notifyStarredEnabled;
    btn.classList.toggle('active', enabled);
    btn.setAttribute('aria-pressed', String(enabled));
  });
}

function syncNotifyState() {
  alertsEnabled = notifyPinnedEnabled || notifyStarredEnabled;
  syncNotifyButtons();
  saveMenuPrefs();
}

function saveMenuPrefs() {
  const layers = currentLayerSelection();
  savedBaseLayer = layers.baseLayer;
  savedOverlays = layers.overlays;
  savedTypes = getCurrentTypesArray();
  savedMarkerWindow = $('markerWindow').value;
  savedTrackWindow = $('trackWindow').value;
  savedVarioTrackMode = varioTrackMode;
  savedBaroEnabled = baroEnabled;
  alertsEnabled = notifyPinnedEnabled || notifyStarredEnabled;
  try {
    localStorage.setItem(MENU_PREFS_STORAGE_KEY, JSON.stringify({
      altUnit,
      speedUnit,
      tempUnit,
      climbUnit,
      alertsEnabled,
      notifyPinnedEnabled,
      notifyStarredEnabled,
      types: savedTypes,
      markerWindow: savedMarkerWindow,
      trackWindow: savedTrackWindow,
      varioTrackMode,
      baroEnabled,
      tracksVisible,
      replayLabelsHidden: labelsMode === 'none',
      labelsMode,
      viewMode: viewMode3D,
      view3d: map3dActive,
      baseLayer: savedBaseLayer,
      overlays: savedOverlays,
      satLabelsKnown: true,
      listSort,
      replayTimeMode,
      varioSound: varioSoundOn,
      cinematicMode,
      s3dAltitudeLine,
      s3dHighContrast,
      s3dHaloEnabled,
      s3dMarkerSize,
      s3dTrueScaleEnabled: s3dMarkerSize === 'true'
    }));
  } catch (e) {}
  updateFilterBadge();
}

function applySavedMenuPrefs() {
  const boxes = [...$('type').querySelectorAll('input[type="checkbox"]')];
  const validValues = new Set(boxes.map(b => b.value));
  const targetTypes = savedTypes.filter(v => validValues.has(v));
  const useAll = targetTypes.length === 0 || targetTypes.includes('all');
  boxes.forEach(b => {
    if (b.value === 'all') b.checked = useAll;
    else b.checked = !useAll && targetTypes.includes(b.value);
  });

  if ([...$('markerWindow').options].some(o => o.value === savedMarkerWindow)) {
    $('markerWindow').value = savedMarkerWindow;
  }
  if ([...$('trackWindow').options].some(o => o.value === savedTrackWindow)) {
    $('trackWindow').value = savedTrackWindow;
  }
  if ($('listSort') && [...$('listSort').options].some(o => o.value === listSort)) {
    $('listSort').value = listSort;
  }

  alertsEnabled = notifyPinnedEnabled || notifyStarredEnabled;
  syncNotifyButtons();
  varioTrackMode = savedVarioTrackMode;
  syncTrackModeButtons();
  baroEnabled = savedBaroEnabled;
  syncBaroButton();
  s3dHaloEnabled = savedS3dHaloEnabled;
  s3dMarkerSize = savedS3dMarkerSize;
  s3dTrueScaleEnabled = s3dMarkerSize === 'true';
  syncS3dMarkerPrefs();
  tracksVisible = savedTracksVisible;
  syncTrackLayersOnMap();
  syncTrackModeButtons();
  labelsMode = savedLabelsMode ?? (replayLabelsHidden ? 'none' : 'declutter');
  replayLabelsHidden = labelsMode === 'none';
  savedReplayLabelsHidden = replayLabelsHidden;
  syncReplayLabelsToggle();
  updateSearchUi();
  updateFilterBadge();
  // Restore the view mode on load and on reconnect (feed recovery, tab focus,
  // online event) so a 3D selection survives disconnects and reloads.
  if (savedViewMode !== viewMode3D) setViewMode(savedViewMode);
}

function resetFilters(restoreDefaults = false) {
  if (restoreDefaults) {
    // The ⚙ "Defaults" action resets every persisted preference, not just
    // the filters. Filters, windows, units and sort are reset below for both
    // entry points; these are the remaining menu/session preferences.
    alertsEnabled = false;
    notifyPinnedEnabled = false;
    notifyStarredEnabled = false;
    savedViewMode = '2d';
    savedBaseLayer = 'terrain';
    savedOverlays = ['atmosphere'];
    replayTimeMode = 'browser';
  }
  $('search').value = '';
  clearSearch24h();
  savedTypes = ['para', 'wx', 'bircom'];
  savedMarkerWindow = '900';
  savedTrackWindow = '43200';
  listSort = 'name';
  savedVarioTrackMode = false;
  savedBaroEnabled = false;
  baroEnabled = false;
  savedS3dHaloEnabled = true;
  s3dHaloEnabled = true;
  savedS3dMarkerSize = 'L';
  s3dMarkerSize = 'L';
  s3dTrueScaleEnabled = false;
  savedTracksVisible = true;
  tracksVisible = true;
  savedReplayLabelsHidden = false;
  replayLabelsHidden = false;
  savedLabelsMode = 'declutter';
  labelsMode = 'declutter';
  altUnit = 'm'; speedUnit = 'kmh'; tempUnit = 'c'; climbUnit = 'mps';
  applySavedMenuPrefs();
  if (restoreDefaults) {
    applySavedLayers();
    syncReplayTimeToggle();
  }
  redrawAllTracks();
  saveMenuPrefs();
  syncUnitButtons();
  clearListHint();
  needMeta = true;
  render();
  fetchLive(true);
  showToast(restoreDefaults ? 'Defaults restored' : 'Filters reset');
}

function fitToResults() {
  const visible = filtered();
  const pts = visible.filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon)).map(a => [a.lat, a.lon]);
  if (!pts.length) {
    showToast('No visible results to fit');
    return;
  }
  if (pts.length === 1) {
    map.setView(pts[0], Math.max(map.getZoom(), 12));
  } else {
    const bounds = L.latLngBounds(pts);
    map.fitBounds(bounds.pad(0.15), { maxZoom: 13 });
  }
}

function isMetricPreset() {
  return altUnit === 'm' && speedUnit === 'kmh' && tempUnit === 'c' && climbUnit === 'mps';
}

function isAviationPreset() {
  return altUnit === 'ft' && speedUnit === 'kt' && tempUnit === 'f' && climbUnit === 'fpm';
}

function isUsPreset() {
  return altUnit === 'ft' && speedUnit === 'mph' && tempUnit === 'f' && climbUnit === 'fpm';
}

function useImperialDistanceUnits() {
  return isAviationPreset() || isUsPreset() || altUnit === 'ft' || speedUnit === 'kt' || speedUnit === 'mph';
}

function fmtAltValue(meters) {
  if (meters == null) return '';
  if (altUnit === 'ft') return `${Math.round(meters * 3.28084).toLocaleString()} ft`;
  return `${Math.round(meters).toLocaleString()} m`;
}
const fmtAlt = v => fmtAltValue(v);
function fmtAltCompact(meters) {
  if (meters == null) return '';
  if (altUnit === 'ft') return `${Math.round(meters * 3.28084)}ft`;
  return `${Math.round(meters)}m`;
}

function fmtWindSpeed(kmh) {
  if (kmh == null) return '';
  if (speedUnit === 'kt') return `${Math.round(kmh * 0.539957)} kt`;
  if (speedUnit === 'mph') return `${Math.round(kmh * 0.621371)} mph`;
  return `${Math.round(kmh)} km/h`;
}

function fmtDistanceKm(km) {
  if (km == null || !Number.isFinite(km)) return '';
  if (useImperialDistanceUnits()) return `${(km * 0.621371).toFixed(1)} mi`;
  return `${km.toFixed(1)} km`;
}

function fmtTemp(c) {
  if (c == null || c < MIN_VALID_TEMP_C || c > MAX_VALID_TEMP_C) return '';
  if (tempUnit === 'f') return `${Math.round((c * 9 / 5) + 32)}°F`;
  return `${Math.round(c)}°C`;
}

function fmtClimb(mps) {
  if (mps == null) return '';
  if (climbUnit === 'fpm') return `${Math.round(mps * 196.850394).toLocaleString()} fpm`;
  return `${Number(mps).toFixed(1)} m/s`;
}

let initialCenter = BIR, initialZoom = 11, pendingHashSelect = null, hashSelectAddress = null, pendingHashView = null, pendingHashReplay = null, hashHadCoords = false, initialFromSavedViewport = false;
const HASH_VIEW_TOKENS = {
  osm: { mode: '2d', base: 'osm' },
  terrain: { mode: '2d', base: 'terrain' },
  sat: { mode: '2d', base: 'satellite' },
  liberty: { mode: '3d', base: 'osm' },
  topo: { mode: '3d', base: 'terrain' },
  sat3d: { mode: '3d', base: 'satellite' }
};
function parseHashViewToken(token) {
  const key = String(token || '').trim().toLowerCase();
  return HASH_VIEW_TOKENS[key] || null;
}
function getCurrentViewToken() {
  const base = (typeof currentLayerSelection === 'function' ? currentLayerSelection().baseLayer : savedBaseLayer) || 'terrain';
  const is3D = !!map3dActive || viewMode3D === '3d';
  if (is3D) return base === 'satellite' ? 'sat3d' : (base === 'osm' ? 'liberty' : 'topo');
  return base === 'satellite' ? 'sat' : (base === 'osm' ? 'osm' : 'terrain');
}
function applyHashView() {
  if (!pendingHashView) return;
  const view = pendingHashView;
  pendingHashView = null;
  savedBaseLayer = view.base;
  applySavedLayers();
  if (map3dActive) set3DBaseStyle(BASE_TO_3D[view.base] || 'liberty');
  const want3D = view.mode === '3d';
  if (want3D !== map3dActive) {
    setViewMode(want3D ? '3d' : '2d');
  } else {
    saveMenuPrefs();
  }
  updateUrlHash();
}
if (location.hash.length > 1) {
  const parts = location.hash.slice(1).split(',');
  const lat = parseFloat(parts[0]), lon = parseFloat(parts[1]), z = parseInt(parts[2], 10);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Number.isFinite(z)) {
    initialCenter = [lat, lon];
    initialZoom = Math.max(1, Math.min(18, z));
    hashHadCoords = true;
    const p3 = parts[3] ?? '';
    const p4 = parts[4] ?? '';
    const p3View = parseHashViewToken(p3);
    const p4View = parseHashViewToken(p4);
    // Backward compat: #lat,lon,zoom,aircraft or #lat,lon,zoom,view
    const aircraftToken = p4View ? p3 : (p3View ? '' : p3);
    const viewToken = p4View ? p4 : (p3View ? p3 : '');
    if (aircraftToken) {
      try {
        const decoded = decodeURIComponent(aircraftToken).toLowerCase();
        if (decoded) {
          const canonical = canonicalAddress(decoded);
          pendingHashSelect = canonical;
          hashSelectAddress = canonical;
        }
      } catch (err) {
        // Ignore malformed percent-encoding in a shared/bookmarked URL.
      }
    }
    pendingHashView = parseHashViewToken(viewToken);
    // F1 shareable replay links: #lat,lon,zoom,addr,view,ts,range,cam,comp —
    // written by updateUrlHash during server replay. Older parsers (and
    // corner-chip coordinate hashes) ignore the extras, so plain links stay
    // fully compatible. Token 8 is the comp-replay task serverId; a comp
    // token without a ts starts the roster replay at SSS (apply-time rule).
    const rpTs = parseInt(parts[5] ?? '', 10);
    const rpRange = parseInt(parts[6] ?? '', 10);
    const rpCam = String(parts[7] ?? '').toLowerCase();
    let rpComp = String(parts[8] ?? '').trim();
    try { rpComp = decodeURIComponent(rpComp).trim(); } catch (_) {}
    if ((Number.isFinite(rpTs) && rpTs > 0) || rpComp) {
      // Store the range raw — REPLAY_RANGE_MINUTES is declared later in the
      // module (TDZ here); the apply-time hook clamps it.
      pendingHashReplay = {
        tsMs: Number.isFinite(rpTs) && rpTs > 0 ? rpTs * 1000 : null,
        range: Number.isFinite(rpRange) ? rpRange : null,
        cam: (rpCam === 'cc' || rpCam === 'fpv') ? rpCam : '',
        comp: rpComp
      };
    }
  }
}

// Last-viewport restore: with no hash coords, reopen at the last centre/zoom
// (saved by updateUrlHash) instead of the Bir default / mobile geo fix.
if (!hashHadCoords) {
  try {
    const sv = JSON.parse(localStorage.getItem('ogn_viewport') || 'null');
    if (sv && Number.isFinite(sv.lat) && Number.isFinite(sv.lon) && Number.isFinite(sv.zoom)) {
      initialCenter = [sv.lat, sv.lon];
      initialZoom = Math.max(1, Math.min(18, sv.zoom));
      initialFromSavedViewport = true;
    }
  } catch (_) {}
}


// N8: a failed Leaflet/markercluster CDN script used to kill module evaluation
// with a blank app shell and no explanation. Show a readable reload card
// instead (classic script tags have no error surface of their own).
if (typeof L === 'undefined' || typeof L.markerClusterGroup !== 'function') {
  const card = document.createElement('div');
  card.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;color:#c7d4dc;font:600 15px/1.5 system-ui,sans-serif;background:#101923;z-index:99999';
  card.innerHTML = 'The map library failed to load — check your connection.<br><button type="button" style="margin-top:14px;padding:11px 20px;border-radius:999px;border:0;background:#57d3b0;color:#0b121a;font:700 14px system-ui,sans-serif;cursor:pointer">Reload</button>';
  card.querySelector('button').addEventListener('click', () => location.reload());
  document.body.appendChild(card);
  throw new Error('Leaflet failed to load');
}

const map = L.map('map', { zoomControl: false, closePopupOnClick: false, minZoom: 1, maxZoom: 18, layers: [terrainLayer] }).setView(initialCenter, initialZoom);

showFirstVisitOverlay();

// Mobile open-at-my-location: on compact viewports with no hash coords, centre
// on the browser position once (permission prompt on first use; works in
// mobile browsers and installed PWAs on secure origins). Cancelled if the
// user moves the map first; a denied permission is remembered.
let geoAutoCenterDone = false;
let geoUserMoved = false;
map.once('movestart', () => { geoUserMoved = true; });
function maybeAutoCenterByGeolocation() {
  if (geoAutoCenterDone || geoUserMoved || hashHadCoords || initialFromSavedViewport) return;
  if (!compactMenuQuery.matches) return;
  if (!navigator.geolocation) return;
  try { if (localStorage.getItem('ogn_geo_denied')) return; } catch (_) {}
  navigator.geolocation.getCurrentPosition(pos => {
    geoAutoCenterDone = true;
    if (geoUserMoved) return;
    const lat = pos?.coords?.latitude, lon = pos?.coords?.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    map.setView([lat, lon], Math.max(map.getZoom(), 10), { animate: false });
    if (map3dActive) { try { sync3DFromLeaflet(); } catch (_) {} }
  }, err => {
    geoAutoCenterDone = true;
    if (err && err.code === 1) { try { localStorage.setItem('ogn_geo_denied', '1'); } catch (_) {} }
  }, { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 });
}
setTimeout(maybeAutoCenterByGeolocation, 100);

// Clouds and rain radar live in overlays.js; wire their live map state.
initOverlays({
  map: () => map,
  map3d: () => map3d,
  map3dActive: () => map3dActive,
  refreshWindAloftChipImagery,
});

// Chip timestamps — weather table times and the Radar/Clouds imagery line —
// use the viewer's browser-local timezone (user decision Dec 12 2026; the
// layers labels stay plain by user decision). Radar: exact frame time from
// the RainViewer manifest. (OpenWeatherMap tiles expose no frame timestamp,
// so the clouds time is last-change detection.)
function fmtBrowserLocalTime(ms) {
  if (!Number.isFinite(ms)) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
  } catch (_) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
}
// Radar/Clouds imagery times in the Wind Aloft chip (browser-local; rendered
// inside the collapsible Weather section, below the forecast table, in the
// readings state — hidden while that section is collapsed).
function windAloftImageryHtml() {
  const bits = [];
  const radarMs = getRadarFrameTimeMs(), cloudMs = getCloudFrameTimeMs();
  if (radarMs) bits.push('Radar: ' + fmtBrowserLocalTime(radarMs));
  if (cloudMs) bits.push('Clouds: ' + fmtBrowserLocalTime(cloudMs));
  return bits.length ? `<div class="wind-aloft-chip-meta">${esc(bits.join(' · '))}</div>` : '';
}
function refreshWindAloftChipImagery() {
  try { if (typeof updateWindAloftChip === 'function') updateWindAloftChip(null, windAloftChipLastData); } catch (_) {}
}
// Point weather for the chip (Open-Meteo via the shared-cache proxy, reshaped
// server-side into the OWM JSON shape this code consumes):
// current temp/RH/wind/gust (dew point derived locally, Magnus) + the next
// hourly forecast slots (temp, dew point, wind, PoP; chip shows 6). Fetched
// only in the chip's readings state; freshness-guarded so rebuilds don't spam.
let wxCurrent = null, wxForecast = null, wxFetchKey = '', wxCurAtMs = 0, wxFcAtMs = 0, wxFetchSeq = 0;
// Animated surface-wind flow (Open-Meteo grid via ?windgrid=1). Opt-in
// overlay, zoom-gated at >=11 (same threshold where wind-aloft detailed
// readings always kick in). One canvas overlay for both maps: particles
// advect in lat/lon and their short trails are reprojected fresh each
// frame, so pans/tilts stay correct; in 3D the trail points are draped
// on the DEM surface and particles spawn at random screen points. Self-throttling (adaptive particle
// count, pauses hidden/off/below-zoom/replay/paused-3D)
// so it never makes the app sluggish; reduced-motion draws one static frame.
// Wind Flow lives in wind-flow.js. This flag is app-owned because the G
// bridge exposes it and the watch-HUD throttle reads it; the module gets
// get/set accessors.
let windFlowHighSpec = Number(navigator.deviceMemory) > 4;
initWindFlow({
  map: () => map,
  map3d: () => map3d,
  map3dActive: () => map3dActive,
  map3dPaused: () => map3dPaused,
  replayActive: () => replayActive,
  layer: () => windFlowLayer,
  proxyFetch,
  projectGroundPoint: (lon, lat) => s3dProjectGroundPoint(lon, lat),
  currentBaseLayer: () => { try { return currentLayerSelection().baseLayer; } catch (_) { return null; } },
  colorSchemeQuery: () => s3dColorSchemeQuery,
  map3dDomMarkers: () => map3dDomMarkers,
  autoGlobeActive: () => autoGlobeActive,
  highSpec: () => windFlowHighSpec,
  setHighSpec: (v) => { windFlowHighSpec = !!v; },
});

function dewPointC(tempC, rh) {
  if (!Number.isFinite(tempC) || !Number.isFinite(rh) || rh <= 0) return NaN;
  const a = 17.27, b = 237.7;
  const alpha = (a * tempC) / (b + tempC) + Math.log(rh / 100);
  return (b * alpha) / (a - alpha);
}
async function fetchOwmWeather() {
  try {
    const c = map.getCenter();
    const lat = +c.lat.toFixed(2), lon = +c.lng.toFixed(2);
    const key = lat + ',' + lon;
    const now = Date.now();
    const needCur = !wxCurrent || wxFetchKey !== key || now - wxCurAtMs > 600000;
    const needFc = !wxForecast || wxFetchKey !== key || now - wxFcAtMs > 1800000;
    if (!needCur && !needFc) return;
    const seq = ++wxFetchSeq;
    const qs = 'lat=' + lat + '&lon=' + lon;
    const [curRes, fcRes] = await Promise.allSettled([
      needCur ? fetch('ogn-proxy.php?wxcur=1&' + qs).then(r => r.ok ? r.json() : null) : Promise.resolve(wxCurrent),
      needFc ? fetch('ogn-proxy.php?wxfc=1&' + qs).then(r => r.ok ? r.json() : null) : Promise.resolve(wxForecast)
    ]);
    if (seq !== wxFetchSeq) return;
    let any = false;
    if (needCur && curRes.status === 'fulfilled' && curRes.value) { wxCurrent = curRes.value; wxCurAtMs = Date.now(); any = true; }
    if (needFc && fcRes.status === 'fulfilled' && fcRes.value) { wxForecast = fcRes.value; wxFcAtMs = Date.now(); any = true; }
    if (!needCur) wxCurAtMs = wxCurAtMs || now;
    if (!needFc) wxFcAtMs = wxFcAtMs || now;
    if (any) {
      wxFetchKey = key;
      try { updateWindAloftChip(null, windAloftChipLastData); } catch (_) {}
    }
  } catch (_) {}
}
function windAloftOwmHtml() {
  const parts = [];
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const windWordFor = ms => !Number.isFinite(ms) ? null
    : ms < 0.5 ? 'calm' : ms < 3.3 ? 'light' : ms < 5.5 ? 'gentle' : ms < 8 ? 'moderate' : ms < 10.7 ? 'fresh' : 'strong';
  const cur = wxCurrent;
  if (cur?.main) {
    const sentences = [];
    const desc = String(cur.weather?.[0]?.description || '').trim();
    const t = fmtTemp(cur.main.temp);
    const headBits = [desc, t].filter(Boolean).join(desc && t ? ', ' : ' ');
    if (headBits) sentences.push(cap(headBits));
    const spdMs = cur.wind?.speed, gustMs = cur.wind?.gust, deg = cur.wind?.deg;
    const word = windWordFor(spdMs);
    if (word) {
      const dirs = ['northerly', 'north-easterly', 'easterly', 'south-easterly', 'southerly', 'south-westerly', 'westerly', 'north-westerly'];
      const dirAdj = Number.isFinite(deg) ? dirs[Math.round(deg / 45) % 8] : null;
      let s = word === 'calm' ? 'Calm' : cap(dirAdj ? `${word} ${dirAdj} wind` : `${word} wind`);
      if (Number.isFinite(gustMs) && gustMs > spdMs + 1) s += `, gusting ${fmtWindSpeed(gustMs * 3.6)}`;
      sentences.push(s);
    }
    const clauses = [];
    const dew = dewPointC(cur.main.temp, cur.main.humidity);
    if (Number.isFinite(dew)) clauses.push('cloud base about ' + fmtAltValue(Math.max(0, Math.round(125 * (cur.main.temp - dew)))));
    const cloudPct = Number(cur.clouds?.all);
    if (Number.isFinite(cloudPct)) clauses.push(`${Math.round(cloudPct)}% cloud cover`);
    const rainMm = cur.rain?.['1h'];
    if (Number.isFinite(rainMm) && rainMm > 0) clauses.push(useImperialDistanceUnits() ? `${(rainMm / 25.4).toFixed(rainMm >= 25.4 ? 1 : 2)} in of rain in the last hour` : `${rainMm >= 10 ? Math.round(rainMm) : Math.round(rainMm * 10) / 10} mm of rain in the last hour`);
    if (clauses.length) sentences.push(cap(clauses.join('; ')));
    if (sentences.length) parts.push(`<div class="wind-aloft-chip-meta">${esc('Current: ' + sentences.join('. ') + '.')}</div>`);
  }
  const list = Array.isArray(wxForecast?.list) ? wxForecast.list.slice(0, 6) : [];
  if (list.length) {
    const bits = [];
    // Expect = what to expect in the next few hours (first hourly slot vs ~2h ahead).
    const soon = list.slice(0, 3);
    const soonLast = soon[soon.length - 1];
    const pop0 = list[0]?.pop, popN = soonLast?.pop;
    const rainNow = wxCurrent?.rain?.['1h'];
    if (Number.isFinite(pop0) && Number.isFinite(popN)) {
      if (pop0 >= 0.5 && popN < pop0 - 0.25) bits.push('rain easing');
      else if (popN >= 0.5 && popN > pop0 + 0.25) bits.push('rain arriving');
      else if (pop0 >= 0.5) bits.push('rain continuing');
      else if ((rainNow || 0) > 0.1) bits.push('light rain now');
    } else if ((rainNow || 0) > 0.1) bits.push('light rain now');
    const baseOf = e => (Number.isFinite(e?.main?.temp) && Number.isFinite(e?.main?.dew_point)) ? Math.max(0, Math.round(125 * (e.main.temp - e.main.dew_point))) : NaN;
    const b0 = baseOf(list[0]), bN = baseOf(soonLast);
    if (Number.isFinite(b0) && Number.isFinite(bN)) {
      if (bN > b0 + 100) bits.push('cloud base rising to ~' + fmtAltValue(bN));
      else if (bN < b0 - 100) bits.push('cloud base lowering to ~' + fmtAltValue(bN));
      else bits.push('cloud base ~' + fmtAltValue(Math.round((b0 + bN) / 2)));
    }
    const c0 = Number(list[0]?.clouds?.all), cN = Number(soonLast?.clouds?.all);
    if (Number.isFinite(c0) && Number.isFinite(cN)) {
      if (cN > c0 + 20) bits.push(`cloud increasing to ~${Math.round(cN)}%`);
      else if (cN < c0 - 20) bits.push(`cloud decreasing to ~${Math.round(cN)}%`);
      else bits.push(`cloud ~${Math.round((c0 + cN) / 2)}%`);
    }
    let maxSpd = NaN, maxGust = NaN;
    for (const e of soon) {
      if (Number.isFinite(e.wind?.speed)) maxSpd = Math.max(maxSpd || 0, e.wind.speed);
      if (Number.isFinite(e.wind?.gust)) maxGust = Math.max(maxGust || 0, e.wind.gust);
    }
    const windWord = !Number.isFinite(maxSpd) ? null : maxSpd < 0.5 ? 'calm' : maxSpd < 3.3 ? 'light winds' : maxSpd < 5.5 ? 'gentle winds' : maxSpd < 8 ? 'moderate winds' : 'fresh winds';
    if (windWord) bits.push(windWord + (Number.isFinite(maxGust) && maxGust > maxSpd + 1 ? ', gusts ' + fmtWindSpeed(maxGust * 3.6) : ''));
    if (bits.length) {
      parts.push(`<div class="wind-aloft-chip-meta">${esc('Expect: ' + bits.join(', ') + '.')}</div>`);
    }
  }
  if (list.length) {
    const head = `<div class="wind-aloft-wx-head"><span>Time</span><span>Temp</span><span>Base</span><span>Cloud</span><span>Wind</span><span>Rain</span></div>`;
    const rows = list.map(e => {
      const time = fmtBrowserLocalTime(e.dt * 1000);
      const temp = fmtTemp(e.main?.temp);
      const spread = (Number.isFinite(e.main?.temp) && Number.isFinite(e.main?.dew_point)) ? e.main.temp - e.main.dew_point : NaN;
      const base = Number.isFinite(spread) ? fmtAltValue(Math.max(0, Math.round(125 * spread))) : '—';
      const arrow = Number.isFinite(e.wind?.deg) ? soundingWindArrow(e.wind.deg) : '·';
      const spd = fmtWindSpeed(e.wind?.speed * 3.6);
      const gustTxt = Number.isFinite(e.wind?.gust) ? fmtWindSpeed(e.wind.gust * 3.6) : '';
      const gustNum = gustTxt ? parseInt(gustTxt, 10) : NaN;
      const cloud = Number.isFinite(Number(e.clouds?.all)) ? Math.round(Number(e.clouds.all)) + '%' : '—';
      const rain = Math.round((e.pop || 0) * 100) + '%';
      return `<div class="wind-aloft-wx-row"><span>${esc(time)}</span><span>${esc(temp)}</span><span>${esc(base)}</span><span>${esc(cloud)}</span><span>${esc(`${arrow} ${spd}${Number.isFinite(gustNum) ? ` (${gustNum})` : ''}`)}</span><span>${esc(rain)}</span></div>`;
    }).join('');
    parts.push(`<div class="wind-aloft-chip-meta">Forecast:</div><div class="wind-aloft-wx">${head}${rows}</div>`);
  }
  const imageryHtml = windAloftImageryHtml();
  if (imageryHtml) parts.push(imageryHtml);
  const inner = parts.join('');
  if (!inner) return '';
  return `<div class="wind-aloft-wx-section"><button type="button" class="wind-aloft-wx-toggle section-head${windAloftWxOpen ? '' : ' collapsed'}" data-chip-action="wind-wx" aria-expanded="${windAloftWxOpen}" title="Weather from Open-Meteo"><span>Weather</span><span class="section-caret" aria-hidden="true">▾</span></button><div class="wind-aloft-wx-body"${windAloftWxOpen ? '' : ' hidden'}>${inner}</div></div>`;
}


// Dense marker fields are part of the map, so two fingers there must zoom the
// map rather than the page. CSS touch-action handles modern browsers; the
// gesture guard covers WebKit, including gesture events whose target is the
// document instead of the touched marker.
let mapMultiTouchActive = false;

function isMapTouchNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.id === 'map' || node.id === 'map3d') return true;
  return !!node.classList && node.classList.contains('ogn-3d-dom-marker');
}
function mapTouchTarget(event) {
  if (!event) return false;
  // Marker touches often land on an inner SVG/path. Element.closest() is not
  // reliable for SVG targets on every mobile browser, so check the composed
  // path first and fall back to a manual ancestor walk.
  if (typeof event.composedPath === 'function') {
    for (const node of event.composedPath()) {
      if (isMapTouchNode(node)) return true;
    }
  }
  let node = event.target;
  while (node) {
    if (isMapTouchNode(node)) return true;
    node = node.parentNode || node.host;
  }
  return false;
}
function syncMapMultiTouch(event) {
  const touchCount = event && event.touches ? event.touches.length : 0;
  if (touchCount < 2) {
    mapMultiTouchActive = false;
    return false;
  }
  if (mapTouchTarget(event)) mapMultiTouchActive = true;
  return mapMultiTouchActive;
}
function preventMapPageZoomTouch(event) {
  if (!syncMapMultiTouch(event)) return;
  // Let Leaflet/MapLibre see the initial touchstart. Cancelling touchmove is
  // enough to stop page scroll/zoom, and cancelling touchstart can starve the
  // map libraries' own pinch handlers over marker children.
  if (event.type !== 'touchstart' && event.cancelable) event.preventDefault();
}
document.addEventListener('touchstart', preventMapPageZoomTouch, { passive: false, capture: true });
document.addEventListener('touchmove', preventMapPageZoomTouch, { passive: false, capture: true });
document.addEventListener('touchend', syncMapMultiTouch, { passive: true, capture: true });
document.addEventListener('touchcancel', syncMapMultiTouch, { passive: true, capture: true });
for (const gestureType of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(gestureType, event => {
    if (!mapMultiTouchActive && !mapTouchTarget(event)) return;
    if (event.cancelable) event.preventDefault();
  }, { passive: false, capture: true });
}
map.touchZoom?.enable();


const HIDE_TRACKS_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">' +
  '<path d="M2.5 17.5c3-8 6.5 3 9.5-4 2-4.5 4-2 6-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '<path d="M15.5 15.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '</svg>';
const SHOW_TRACKS_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">' +
  '<path d="M2.5 17.5c3-8 6.5 3 9.5-4 2-4.5 4-2 6-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '</svg>';

const UNSELECT_ALL_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
  '<rect x="1.5" y="1.5" width="13" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
  '<path d="M4.5 4.5l7 7m0-7l-7 7" fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round"/></svg>';

const FOLLOW_MODE_ICON_F =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
  '<circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '<circle cx="12" cy="12" r="2.2" fill="currentColor"/>' +
  '<path d="M12 2v3M12 19v3M2 12h3M19 12h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '</svg>';
const FOLLOW_MODE_ICON_CC =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
  '<path d="M4 8.5l8-3 8 3v7l-8 3-8-3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
  '<path d="M12 5.5v10M4 8.5l8 3 8-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
  '</svg>';
const FOLLOW_MODE_ICON_FP =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
  '<path d="M2.5 12s3.5-5 9.5-5 9.5 5 9.5 5-3.5 5-9.5 5-9.5-5-9.5-5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
  '<circle cx="12" cy="12" r="2.5" fill="currentColor"/>' +
  '</svg>';

let map3d = null;
let map3dReady = false;
let map3dActive = false;
let map3dPaused = false;

// Leaflet map controls (locate, reset camera, fullscreen) live in
// map-controls.js; the instances stay reachable for the UI sync functions.
initMapControls({
  map: () => map,
  replayActive: () => replayActive,
  map3d: () => map3d,
  map3dReady: () => map3dReady,
  map3dActive: () => map3dActive,
  disableReplayCameraMode,
  disableFollowCameraMode,
  toggleTrackVisibility: () => toggleTrackVisibility(),
  showTracksIcon: () => SHOW_TRACKS_ICON,
  resize3D: () => resize3D(),
  applyReplayBarPosition: () => applyReplayBarPosition(),
});
// Unselect-all visibility: the map control (top-right stack) and the sidebar
// copy. Cheap enough for the replay step loop (two lookups, two assignments):
// render() is a no-op during replay, so replay relies on this being called
// from its tick. In replay the 'selection' is not always a track - a marker /
// Top-10 click focuses a pilot (replayFollowAddress) without selecting one,
// and a competition roster replay (fixed replayCompWindow) filters the field
// with neither - so every such state counts as something to clear.
function syncUnselectAllButton() {
  const btn = $('mapUnselectAllBtn');
  if (btn) {
    const show = selectedTracks.size > 0 ||
      (replayActive && (!!replayFollowAddress || !!replayCompWindow));
    btn.hidden = !show;
    const container = btn.parentElement;
    if (container) container.hidden = !show;
  }
  const sidebarBtn = $('unselectAllBtn');
  if (sidebarBtn) sidebarBtn.hidden = selectedTracks.size === 0;
}

function syncClearTracksButton() {
  const button = mapFullscreenControl?._clearTracksButton;
  if (button) {
    button.hidden = false;
    button.classList.toggle('off', !tracksVisible);
    button.innerHTML = tracksVisible ? SHOW_TRACKS_ICON : HIDE_TRACKS_ICON;
    const label = tracksVisible ? 'Hide tracks' : 'Show tracks';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(tracksVisible));
    button.title = label;
  }
  syncUnselectAllButton();
  syncFollowModeButton();
}

function addTrackLayerIfVisible(address, entry) {
  // Only the replay aircraft's live track is cleared in replay; other selected
  // tracks keep their normal visibility.
  const hideForReplay = replayActive && address === replayFollowAddress;
  if (entry?.layer && !hideForReplay && tracksVisible && !map.hasLayer(entry.layer)) entry.layer.addTo(map);
}

function syncTrackLayersOnMap() {
  // While 3D is active the three.js tubes draw the tracks; keep the Leaflet
  // layers off the map so their straight polylines cannot show through
  // not-yet-loaded satellite tiles as angular chords.
  const hideFor3d = !!map3dActive;
  for (const [address, entry] of selectedTracks.entries()) {
    if (!entry.layer) continue;
    const hideForReplay = replayActive && address === replayFollowAddress;
    if (!hideForReplay && !hideFor3d && tracksVisible) {
      if (!map.hasLayer(entry.layer)) entry.layer.addTo(map);
    } else if (map.hasLayer(entry.layer)) {
      map.removeLayer(entry.layer);
    }
  }
  if (replayActive) {
    if (tracksVisible && !hideFor3d && !map.hasLayer(replayTrackGroup)) replayTrackGroup.addTo(map);
    if ((!tracksVisible || hideFor3d) && map.hasLayer(replayTrackGroup)) map.removeLayer(replayTrackGroup);
  }
}

function setTracksVisible(on) {
  tracksVisible = on;
  savedTracksVisible = on;
  saveMenuPrefs();
  syncTrackLayersOnMap();
  syncClearTracksButton();
  sync3DTracks();
  if (replayActive) updateReplayTrackLine();
  syncVarioLegend();
  syncTrackModeButtons();
}

function toggleTrackVisibility() {
  setTracksVisible(!tracksVisible);
}


raisePopupPane();

/* Additive MapLibre 3D view. Leaflet remains the source of truth for aircraft,
   tracks, replay state, and UI; the MapLibre canvas mirrors it when enabled. */
const MAP3D_DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
// Approximate AGL uses the same Mapterhorn Terrarium tiles in both 2D and
// 3D. A fixed mid zoom keeps the tile count small while still sampling
// terrain near the aircraft rather than the whole map viewport. Tiles are
// 512px (vs 256px on the previous AWS Terrain Tiles PNGs), so the decoded
// tile cache limit is halved to bound memory at the same tile count. The
// MapLibre DEM source below nevertheless DECLARES tileSize 256 (see there).
// 3D terrain sampling and DEM caches live in s3d-map.js (first slice of the
// 3D engine split); app-owned 3D state comes in as getters.
initS3dMap({
  map3d: () => map3d,
  map3dReady: () => map3dReady,
  map3dActive: () => map3dActive,
  map3dPaused: () => map3dPaused,
  autoGlobeActive: () => autoGlobeActive,
  showToast,
  refreshAglPopupsForTile,
  s3dScheduleLabelUpdate,
  sync3DTracks,
  s3dScheduleVolumeTerrainRebuild,
  s3dInvalidateTerrainCaches,
  S3D_DEM: () => S3D_DEM,
  MAP3D_DEM_URL: () => MAP3D_DEM_URL,
  S3D_MARKER_CLEARANCE_M: () => S3D_MARKER_CLEARANCE_M,
  S3D_ARROW_PX: () => S3D_ARROW_PX,
});
// Marker projection helpers live in s3d-markers.js (first slice of the marker
// system); state comes in as getters.
initS3dMarkers({
  map3d: () => map3d,
  map3dReady: () => map3dReady,
  map3dActive: () => map3dActive,
  map3dPaused: () => map3dPaused,
  replayActive: () => replayActive,
  followChaseActive: () => followChaseActive,
  followFpvActive: () => followFpvActive,
  followedAddress: () => followedAddress,
  activeTrackAddress: () => activeTrackAddress,
  selectedTracks: () => selectedTracks,
  map3dDomMarkers: () => map3dDomMarkers,
  autoGlobeActive: () => autoGlobeActive,
  get followCenteringPaused() { return followCenteringPaused; },
  set followCenteringPaused(v) { followCenteringPaused = v; },
  toggleFollow: (...a) => toggleFollow(...a),
  setFollowChase: (...a) => setFollowChase(...a),
  arm3DCameraStop: (...a) => arm3DCameraStop(...a),
  s3dCameraCenterForPoint: (...a) => s3dCameraCenterForPoint(...a),
  stationRangePointKm: (...a) => stationRangePointKm(...a),
  canonicalAddress: (...a) => canonicalAddress(...a),
  liveFollowSmooth: () => liveFollowSmooth,
  S3D_MARKER_CLEARANCE_M: () => S3D_MARKER_CLEARANCE_M,
  getResolvedType: (...a) => getResolvedType(...a),
  displaySeenMs: (...a) => displaySeenMs(...a),
  serverNow: (...a) => serverNow(...a),
  liveSeenDotFreshMs: (...a) => liveSeenDotFreshMs(...a),
  isEmergency: (...a) => isEmergency(...a),
  s3dAltitudeLine: () => s3dAltitudeLine,
  s3dBulkZoomActive: (...a) => s3dBulkZoomActive(...a),
  s3dIsBulkPriority: (...a) => s3dIsBulkPriority(...a),
  s3dProjectionFrame: () => s3dProjectionFrame,
  s3dFpvLiftSkip: (...a) => s3dFpvLiftSkip(...a),
  S3D_MARKER_CULL_MARGIN_PX: () => S3D_MARKER_CULL_MARGIN_PX,
  groundPictogramTransform: (...a) => groundPictogramTransform(...a),
  typeStripeColor: (...a) => typeStripeColor(...a),
  s3dResolveColor: (...a) => s3dResolveColor(...a),
  THEME,
  s3dTemplateKey: (...a) => s3dTemplateKey(...a),
  s3dFeatureCollection: (...a) => s3dFeatureCollection(...a),
  S3D_EMPTY_FC: () => S3D_EMPTY_FC,
  S3D_MARKERS: () => S3D_MARKERS,
  get s3dMarkerGeometryDirty() { return s3dMarkerGeometryDirty; },
  set s3dMarkerGeometryDirty(v) { s3dMarkerGeometryDirty = v; },
  get s3dMarkerGeoJsonSig() { return s3dMarkerGeoJsonSig; },
  set s3dMarkerGeoJsonSig(v) { s3dMarkerGeoJsonSig = v; },
  focusReplayAircraft: (...a) => focusReplayAircraft(...a),
  toggleSelection: (...a) => toggleSelection(...a),
  s3dOpenPopupForKey: (...a) => s3dOpenPopupForKey(...a),
  s3dTriggerJustSelectedFx: (...a) => s3dTriggerJustSelectedFx(...a),
  ensureS3dMarkerFx: (...a) => ensureS3dMarkerFx(...a),
  s3dSeedLiveExtrapolation: (...a) => s3dSeedLiveExtrapolation(...a),
  ensureMarkerSmoothRaf: (...a) => ensureMarkerSmoothRaf(...a),
  refresh3DPopup: (...a) => refresh3DPopup(...a),
  S3D_STATION_TYPE: () => S3D_STATION_TYPE,
  S3D_STATION_PX: () => S3D_STATION_PX,
  S3D_PARAGLIDER_PX: () => S3D_PARAGLIDER_PX,
  S3D_GLIDER_PX: () => S3D_GLIDER_PX,
  S3D_HANG_GLIDER_PX: () => S3D_HANG_GLIDER_PX,
  S3D_HELICOPTER_PX: () => S3D_HELICOPTER_PX,
  S3D_JET_PX: () => S3D_JET_PX,
  S3D_POWERED_PX: () => S3D_POWERED_PX,
  S3D_DRONE_PX: () => S3D_DRONE_PX,
  S3D_ARROW_PX: () => S3D_ARROW_PX,
  replayFpvActive: () => replayFpvActive,
});
// Stationary aircraft report 0 AGL. Live speed 0 plus no movement beyond GPS
// jitter is enough; when speed is absent, recent track fixes supply the proof.
const AGL_STATIONARY_JITTER_M = 30;
const AGL_STATIONARY_MAX_SPEED_KMH = 1;
const AGL_STATIONARY_WINDOW_S = 900;
const AGL_STATIONARY_MIN_POINTS = 3;
const AGL_STATIONARY_MIN_SPAN_S = 60;
// 15 min (was 60 s): the 60 s cache made every slow aircraft without device
// AGL (e.g. all Airtribune packets) refetch its track every minute per open
// client — host access logs for 2026-12-14 show one tab generating ~1,000
// track_bin requests/min in TTL-expiry bursts. Speed >1 km/h short-circuits
// before the cache, so a device that starts moving is never stuck
// "stationary" by a stale entry; short/failed fetches negative-cache for
// the same TTL (entry.at is set on resolve and on catch in aglEnsureStationary).
const AGL_STATIONARY_CACHE_TTL_MS = 900000;
const AGL_WALK_MAX_SPEED_KMH = 12;
const AGL_WALK_MAX_AGL_M = 25;
const AGL_WALK_MAX_CLIMB_MPS = 0.5;
const AGL_WALK_ALT_SPREAD_M = 20;
// Driving: median speed above the walking band at ground level, latched
// through crawls/stops while a driving-speed fix is still in the window
// (see aglActivityFromSamples) — a van in a jam or at a light must not
// flap to Walking/Stationary, but a van parked past the stop hold must.
const AGL_DRIVE_PEAK_MIN_SPEED_KMH = 20;
const AGL_DRIVE_STOP_HOLD_S = 300;
const AGL_DRIVE_MIN_STRAIGHTNESS = 0.5; // mean resultant of segment bearings; below this the carrier is circling, not driving
// Car-marker grouping: eligible devices (inferred Driving or device
// Vehicle) within this radius of a group representative — and with speeds
// within the tolerance when both are reported — collapse to the
// representative's car marker with a count badge (see drivingMarkerGroups).
const DRIVE_GROUP_RADIUS_M = 120;
const DRIVE_GROUP_SPEED_TOLERANCE_KMH = 10;
const AGL_AIRBORNE_MIN_SPEED_KMH = 15;
const AGL_AIRBORNE_MIN_AGL_M = 50;
const AGL_AIRBORNE_MIN_CLIMB_MPS = 0.5;
const AGL_AIRBORNE_MIN_ALT_SPREAD_M = 30;
const lastAglPosCache = new Map();  // address -> [{ lat, lon, alt, speed, climb, atMs, sourceTs }]
const aglStationaryCache = new Map(); // address -> { stationary, at, promise }
// Display stationary freeze: PAW/ground devices jitter 50-130 m around a
// fixed spot for hours, which the 30 m AGL stationary bound above (and the
// >1 km/h speed short-circuit) never classify as stationary, so at high
// zoom the marker wanders and the drawn track scribbles. When trailing
// fixes are slow (<=3 km/h) yet stay within a loose 75 m radius of their
// median for >=5 min, the DISPLAY position (a.displayLat/displayLon) pins
// to that median and such runs collapse in drawn tracks. Raw lat/lon,
// stored tracks, replay and scoring are untouched; exit is physical — a
// fix >150 m from the anchor clears the freeze (hysteresis vs the 75 m
// entry box). Own sample history: lastAglPosCache only keeps 15 min,
// far too short for sparse ground PAWs.
const DISPLAY_FREEZE_BOX_RADIUS_M = 75;
const DISPLAY_FREEZE_EXIT_RADIUS_M = 150;
const DISPLAY_FREEZE_WINDOW_MS = 2 * 3600000;
const DISPLAY_FREEZE_MIN_SAMPLES = 4;
const DISPLAY_FREEZE_MIN_SPAN_MS = 300000;
const DISPLAY_FREEZE_MAX_SPEED_KMH = 3;
const DISPLAY_FREEZE_MAX_SAMPLES = 64;
const displayFreezeSamples = new Map(); // address -> [{ lat, lon, speed, atMs, sourceTs }]
const displayFreezeAnchor = new Map(); // address -> { lat, lon }
// One shared base-layer choice drives both maps: the Leaflet layer in 2D and
// the MapLibre style in 3D.
const BASE_TO_3D = { osm: 'liberty', terrain: 'topo', satellite: 'satellite' };
const VIEW3D_TO_BASE = { liberty: 'osm', topo: 'terrain', satellite: 'satellite' };
// Sat3D labels: the inline satellite style above carries Esri raster
// reference labels as a fallback. On first sat3d use it is rebuilt with
// OpenFreeMap vector symbol/boundary layers over the Esri imagery
// (Forsyth-style), toggled by the same Satellite Labels overlay switch.
let s3dSatLabelLayerIds = ['esri-labels'];
let s3dSatVectorStyleBuilt = false;
let s3dSatVectorStylePromise = null;
const S3D_SAT_VECTOR_FETCH_TIMEOUT_MS = 8000; // abort a hung OFM style fetch; the inline raster-label style then serves session-leg
const S3D_SAT_VECTOR_BUDGET_MS = 2500;        // max wait in ensure3DMap/set3DBaseStyle before proceeding with the raster style (vector upgrade lands on the next satellite selection; avoids a late mid-session setStyle swap + tile churn on slow links)
const S3D_SAT_VECTOR_FAIL_COOLDOWN_MS = 5 * 60000; // after a failed/timed-out fetch, fail fast instead of re-stalling every sat3d entry
let s3dSatVectorStatus = 'idle'; // idle|pending|built|failed (diagnostics)
let s3dSatVectorFailedAtMs = 0;
function buildSatelliteVectorStyle() {
  if (s3dSatVectorStyleBuilt) return Promise.resolve(MAP3D_BASE_STYLES.satellite);
  if (!s3dSatVectorStylePromise) {
    if (s3dSatVectorFailedAtMs && Date.now() - s3dSatVectorFailedAtMs < S3D_SAT_VECTOR_FAIL_COOLDOWN_MS) {
      return Promise.reject(new Error('OFM dark style recently failed'));
    }
    s3dSatVectorStatus = 'pending';
    s3dSatVectorStylePromise = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), S3D_SAT_VECTOR_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch('https://tiles.openfreemap.org/styles/dark', { signal: ctrl.signal });
        if (!res.ok) throw new Error('OFM dark style ' + res.status);
        const dark = await res.json();
        const omt = dark.sources?.openmaptiles;
        if (!omt?.url || !Array.isArray(dark.layers)) throw new Error('OFM dark style shape');
        const labelLayers = [];
        for (const src of dark.layers) {
          if (src.type !== 'symbol' && !/boundary/.test(src.id || '')) continue;
          const l = JSON.parse(JSON.stringify(src));
          l.id = 'satlabel-' + l.id;
          l.layout = { ...(l.layout || {}), visibility: 'none' };
          // White text on a dark halo reads over imagery (Forsyth-style hybrid).
          if (l.type === 'symbol' && l.layout['text-field']) {
            l.paint = { 'text-color': '#f4f6f8', 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 1.4, 'text-halo-blur': 0.3 };
          }
          labelLayers.push(l);
        }
        if (!labelLayers.length) throw new Error('OFM dark style has no label layers');
        s3dSatLabelLayerIds = labelLayers.map(l => l.id);
        s3dSatVectorStyleBuilt = true;
        s3dSatVectorStatus = 'built';
        return {
          version: 8,
          glyphs: dark.glyphs,
          ...(dark.sprite ? { sprite: dark.sprite } : {}),
          sources: {
            esri: MAP3D_BASE_STYLES.satellite.sources.esri,
            openmaptiles: omt
          },
          layers: [
            { id: 'esri-sat', type: 'raster', source: 'esri' },
            ...labelLayers
          ]
        };
      } finally { clearTimeout(timer); }
    })().catch(err => { s3dSatVectorStylePromise = null; s3dSatVectorStatus = 'failed'; s3dSatVectorFailedAtMs = Date.now(); throw err; });
  }
  return s3dSatVectorStylePromise;
}
// A clear daytime sky: blue overhead fading to a pale haze at the horizon.
// MapLibre resets sky with the style, so it is reapplied after each style load.
const S3D_SKY = Object.freeze({
  'sky-color': '#5aa9e6',
  'sky-horizon-blend': 0.2,
  'horizon-color': '#eef5f8',
  'horizon-fog-blend': 0.12,
  'fog-color': '#dce9f0',
  'fog-ground-blend': 0.05,
  'atmosphere-blend': 0
});
const S3D_SKY_CLEAR = Object.freeze({
  'sky-color': '#5aa9e6',
  'sky-horizon-blend': 0,
  'horizon-color': '#5aa9e6',
  'horizon-fog-blend': 0,
  'fog-color': '#dce9f0',
  'fog-ground-blend': 0,
  'atmosphere-blend': 0
});
const S3D_DEM = 'ogn-3d-dem';
const S3D_TRACKS = 'ogn-3d-tracks';
const S3D_STATION_RANGE = 'ogn-3d-station-range';
const S3D_CURTAINS = 'ogn-3d-curtains';
const S3D_AIRSPACE = 'ogn-3d-airspace';
const S3D_TASK = 'ogn-3d-task';
const S3D_THERMALS = 'ogn-3d-thermals';
const S3D_WIND = 'ogn-3d-wind';
const S3D_REPLAY_TRACK = 'ogn-3d-replay-track';
const S3D_REPLAY_PROGRESS = 'ogn-3d-replay-progress';
const S3D_MARKERS = 'ogn-3d-markers';
const S3D_BULK = 'ogn-3d-bulk';
const S3D_ARROWHEADS = 'ogn-3d-arrowheads';
// At wide zooms the bulk of the fleet is drawn as native clustered circles;
// only priority aircraft keep the full 3D DOM/WebGL marker treatment.
const S3D_BULK_MAX_ZOOM = 5;
// True-scale mode: typical real spans (m) per template modelId. Templates are
// authored oversized for screen-size readability, so true scale divides by
// each template's measured span (userData.spanX) instead of its bbox size.
const S3D_TRUE_SPAN_M = { paraglider: 11, glider: 18, hangglider: 10, helicopter: 11, jet: 16, powered: 11, drone: 1.2 };
// Clear clustered bulk at zoom 5 (no hysteresis past the entry threshold).
const S3D_BULK_EXIT_ZOOM = 5;
// Full 3D markers are guaranteed at zoom 10+; bulk clustering never replaces them there.
const S3D_FULL_MARKER_MIN_ZOOM = 10;
// Unselected aircraft render 10% smaller than selected/focused/followed ones
// so the watched aircraft stands out from background traffic.
const S3D_UNSELECTED_MARKER_SCALE = 0.9;
// Emphasized markers keep a constant 1.34x size ratio vs unselected at every
// zoom (same zoomScale, scale factor 0.9*1.34) instead of ballooning with zoom.
const S3D_SELECTED_MARKER_SCALE = S3D_UNSELECTED_MARKER_SCALE * 1.34;
// 3D marker size preference: S/M scale the current sizing (L = unchanged);
// 'true' ignores the factor (the physical-size path overrides markerPx), so
// it maps to 1 here.
const S3D_MARKER_SIZE_FACTOR = { S: 0.5, M: 0.7, L: 1 };
function s3dMarkerSizeFactor() {
  return S3D_MARKER_SIZE_FACTOR[s3dMarkerSize] ?? 1;
}
// Unselected aircraft below this zoom keep their DOM vector icon and get no
// WebGL model at all, so a wide view never builds or draws hundreds of 3D
// meshes. Sailplanes are exempt from the zoom gate (they use the flattened
// mid-quality classic model whenever flying), but stationary aircraft of every
// type are gated at all zooms. (Zoom <= 5 is covered by bulk clustering.)
const S3D_MODEL_ZOOM_GATE = 9;
// Recommended native clusterMaxZoom: match the bulk-entry zoom (clustering stops at zoom 5).
const S3D_BULK_CLUSTER_MAX_ZOOM = S3D_BULK_MAX_ZOOM;
// Wide 3D views are easiest to read with a level, north-up camera.
// Reorient to north and level pitch when zoomed out to this level or lower.
const AUTO_COMPASS_LOW_ZOOM = 6;
// Aircraft are drawn at true MSL altitude, but never below the DEM surface.
const S3D_MARKER_CLEARANCE_M = 12;
// 3D volume bases (airspace floors, task cylinders) drape onto the terrain:
// the bottom rim renders this far above the DEM so it neither z-fights the
// surface nor disappears into it. Ring edges are adaptively subdivided
// (s3dDensifyVolumeRing) so the draped rim stays continuous between the
// original ring vertices — straight chords used to cut through ridges and
// the base line broke up wherever terrain crossed it.
const S3D_VOLUME_BASE_CLEARANCE_M = S3D_MARKER_CLEARANCE_M;
const S3D_VOLUME_RING_MAX_SEG_M = 600;
const S3D_VOLUME_RING_MIN_SEG_M = 40;
const S3D_VOLUME_RING_BULGE_M = 6;
const S3D_VOLUME_RING_MAX_PTS = 800;
const S3D_VOLUME_RING_MAX_DEPTH = 8;
// Per-build densified-point budget across all volume rings (airspace zones /
// task cylinders), allocated in builder priority order. Bounds the terrain
// sampling a single build can trigger (a continental FIR at wide zoom would
// otherwise densify to the per-ring cap ×146 zones). Mirrored in comp.js.
const S3D_VOLUME_BUILD_MAX_PTS = 16000;
// Bottom rim of 3D volumes renders as a tube of this screen width (flat mode
// uses MapLibre line-width 2). Stock GL lines are 1px and break up at
// distance/grazing angles; tubes + s3dResizeThreeLines keep a constant 2px.
const S3D_VOLUME_BASE_WIDTH_PX = 2;
// Volume builds sample terrain far more densely than markers do (densified
// rings: 10k+ points per build); the shared ground cache clear-alls at 2000
// entries and thrashes. This memo sits above it, keyed by coordinate + zoom
// bucket + terrain version, sized for build-scale sampling.
const S3D_VOLUME_TERRAIN_CACHE_MAX = 60000;
// 1 px WebGL lines alias and shimmer once a marker grows far beyond its
// nominal width, so panel/outline lines are dropped above this size. Selected
// markers reach ~170 px at z16; the threshold sits well above that so the
// focused aircraft keeps its outline/panel detail when zoomed in close.
const S3D_PANEL_LINE_MAX_PX = 260;
// Suspension lines are detail: below this marker size they collapse into noise
// dots, so hide them (the canopy/harness still read fine without them).
const S3D_PG_LINES_MIN_PX = 60;
// Render the 3D WebGL canvas at (up to) native device resolution. MapLibre's
// default maxCanvasSize of 4096 px silently lowers the pixel ratio on large or
// HiDPI displays, which makes the focused aircraft's model look soft when
// zoomed in close. Capping at 2 keeps 4K/5K monitors reasonable and stays
// within GPU MAX_TEXTURE_SIZE limits for the raised canvas cap. Low-memory
// phones (deviceMemory <= 4 GB — Chrome/Android only, bucketed to powers of
// two) cap at 1.5 instead: ~44% fewer fragments for the zone where 3D replay
// otherwise saturates the GPU. When deviceMemory is unavailable (Safari/
// Firefox), fall back to a <=4-core heuristic. iOS (iPhone/iPad — 6 cores, so
// the core heuristic would exempt them, but no fan + tight WebKit memory
// limits) also caps at 1.5: sustained full-rate repaints at DPR 2 thermally
// throttle and risk jetsam on iPhones.
function s3dDesiredPixelRatio() {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  let cap = 2;
  // Capped bucket (iOS / <=4GB / <=4-core): 1.5 (reverted Dec 19 2026 from
  // 1.25 - the resolution cut read as soft markers/terrain; MSAA kept).
  try {
    const mem = navigator.deviceMemory;
    const ua = navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/i.test(ua)
      || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    if (isIOS) cap = 1.5;
    else if (Number.isFinite(mem) && mem > 0 && mem <= 4) cap = 1.5;
    else if (!Number.isFinite(mem) && (navigator.hardwareConcurrency || 8) <= 4) cap = 1.5;
  } catch (_) {}
  return Math.max(1, Math.min(cap, dpr));
}
// Wide views show many small markers, so a single center sample is enough
// there; closer views keep the five-point ridge/valley footprint.
const S3D_EMPTY_FC = Object.freeze({ type: 'FeatureCollection', features: [] });
const s3dFeatureCollection = features => ({ type: 'FeatureCollection', features });

const VIEW_MODES = ['2d', '3d'];
const S3D_GLOBE_SKY = Object.freeze({
  'sky-color': '#0b1a30',
  'sky-horizon-blend': 0.5,
  'horizon-color': '#5aa9e6',
  'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0]
});
const S3D_GLOBE_SKY_CLEAR = Object.freeze({
  'sky-color': '#0b1a30',
  'sky-horizon-blend': 0,
  'horizon-color': '#0b1a30',
  'atmosphere-blend': 0
});
// Auto-globe in 3D is a pure function of zoom: the basemap projection
// interpolates vertical-perspective (globe) at/below GLOBE_BLEND_FULL_ZOOM
// to mercator at/above GLOBE_BLEND_MERCATOR_ZOOM. autoGlobeActive below
// that zoom means "not fully mercator" and gates the globe code paths
// (model projection via map3d.project, task labels, profile, focus-exit).
const GLOBE_BLEND_FULL_ZOOM = 3;
const GLOBE_BLEND_MERCATOR_ZOOM = 5;
const S3D_GLOBE_BLEND_PROJECTION = Object.freeze({
  type: Object.freeze(['interpolate', ['linear'], ['zoom'],
    GLOBE_BLEND_FULL_ZOOM, 'vertical-perspective', GLOBE_BLEND_MERCATOR_ZOOM, 'mercator'])
});
let viewMode3D = '2d'; // '2d' | '3d'
let autoGlobeActive = false;
// Orientation snapshot taken when zoom crosses down into the globe blend
// zone; syncAutoGlobeProjection blends it to north-upright by full-globe
// zoom (zoom-coupled correction, no restore on the way back in).
let globeEntryOrient = null;
let lowZoomNorthPitchApplied = false;
// Replay-only third-person chase. It is declared with the 3D state so the
// early startup toggle3DView() call can safely sync its button.
let replayChaseActive = false;
let replayFpvActive = false;

// Live follow.
let followChaseActive = false;
let followFpvActive = false;
let followUnfollowNext = false; // 3D cycle: next tap unfollows
let followCameraModeState = 'off'; // 'off'|'cc'|'fpv'
let replayCameraModeState = 'off'; // 'off'|'cc'|'fpv'
let replayUnfollowNext = false;
let camDebugLast = null;
let liveFollowSmooth = null; // {addr,lat,lon,alt,ts}
let liveFollowSmoothRaf = null;
const trackHeadLines = new Map(); // address -> short 2D line from last fix to the marker's smoothed pose
let chaseSmoothedBearing = null;
let chaseSmoothedBearingAtMs = 0;
let chaseCirclingUntilMs = 0;
let chaseLastCam = null;        // last applied cam opts for stability
// Terrain-follow pitch is smoothed over time instead of toggling between two
// fixed pitches; discrete toggling bounced the camera whenever the obstruction
// test flipped near the clearance threshold.
let chaseTerrainPitchValue = null;
let chaseTerrainPitchMode = null;
let chaseTerrainPitchLastMs = 0;
let chaseTerrainClearSince = 0;
let chaseUserZoom = null;
let chaseUserAdjusted = false;
let chaseUserPitch = null;
let chaseUserPitchSet = false;
// Screen-space look-ahead borrowed from the GPS chase reference: bias the
// camera centre forward so more of the path ahead is visible.
const CHASE_LEAD_SCREEN_FRACTION = 0.10;
// Cinematic camera application state (the director itself lives in cine.js):
// the dolly zoom is applied relative to the user's framing zoom and restored
// when cinematic stops, and the roll must be zeroed on the way out.
let cineBaseZoom = null;
let cineZoomApplied = false;
let lastLeafletMirrorMs = 0; // mirror-sync throttle while the cinematic camera runs
let cineRollApplied = false;
// Cinematic gimbal (user directive: the camera must NOT shake with the
// subject — it behaves like a gyro-stabilised camera mount). The chase
// instrument's bearing follower tracks the course closely (1.1 s tau, 1 deg
// deadband, tau divided by replay speed) because an instrument must not lag
// the turn; a movie camera wants the opposite on every channel it owns:
// - Pointing: reject course noise (2.5 deg gate), pan real maneuvers through
//   a slow WALL tau, and never rotate faster than the slew cap at any replay
//   speed (a thermal at 50x rotates the course ~750 deg/s; the gimbal stays
//   at <= 40 deg/s). The director still consumes the UNCAPPED course (turn
//   rate is per content second); its own orbit/whip offsets ride on top of
//   the gimbal heading uncapped.
// - Frame isolation: the composed camera centre (raw subject position +
//   screen lead + cine forward lead) jitters with fix-boundary kinks and
//   course wobble amplified by the lead. The gimbal centre eases toward it
//   so the subject's micro-jitter stays INSIDE the frame instead of shaking
//   the camera. The tau scales with 1/replaySpeed: the noise being rejected
//   is content-synchronous (fix kinks every content second), so the filter
//   runs on the content clock — at 50x the subject must still stay framed.
const CINE_GIMBAL_TAU_S = 3.5;          // pointing ease (wall): very deliberate pans
const CINE_GIMBAL_DEADBAND_DEG = 3.5;   // course-noise gate: smaller wobble never moves the camera
const CINE_COURSE_MAX_RATE_DEG_S = 18;  // gimbal slew cap: helicopter-slow at every replay speed
const CINE_GIMBAL_CENTER_TAU_S = 0.9;   // frame isolation at 1x (scaled by 1/replaySpeed)
const CINE_GIMBAL_CENTER_TAU_GUARD_S = 0.35; // ...tightened while the subject is out (still an ease, never a snap)
const CINE_GIMBAL_CENTER_TAU_MIN_S = 0.12; // wall floor: at 50x the scaled tau is 18 ms and a slice step snaps in one apply; 120 ms spreads it over several applies (lag at 50x ≈ 120 ms of wall travel, subject stays framed)
let cineGimbalHeading = null;           // gimbal course-follow component (cine only)
let cineGimbalHeadingAtMs = 0;
// Extra low-pass on the gimbal TARGET: the course can step 20-50 deg at a fix
// boundary, which drove the gimbal straight into its slew cap - velocity
// jumping 0 -> 18 deg/s in one frame (measured 600+ deg/s^2 acceleration
// spikes: the "not smooth decelerate" jerk). Filtering the target makes the
// error grow gradually, so the cap never binds abruptly.
const CINE_GIMBAL_TARGET_TAU_S = 1.0;
let cineGimbalTargetSm = null;          // continuous (unwrapped) filtered target
let cineGimbalTargetAtMs = 0;
// Turn feed-forward + subject-keeping: a thermal turns 15-30 deg/s at 1x, so a
// pure error-chasing gimbal carried a permanent lag (the subject drifted out of
// the frame). The subject's own turn rate is fed forward, capped at a still
// watchable rate; when even that cannot keep up (high replay speed multiplies
// the turn), the framing widens until the subject is back in view.
const CINE_COURSE_TRACK_MAX_DEG_S = 40;  // total gimbal rate cap (feed-forward + correction)
const CINE_SUBJECT_ERR_ZOOM_IN_DEG = 25; // heading error that starts widening the shot
const CINE_SUBJECT_ERR_ZOOM_OUT_DEG = 12; // ... and releases below this (hysteresis)
const CINE_SUBJECT_ERR_ZOOM_MAX = 2.5;   // max extra zoom-out levels
let cineSubjectErrZoom = 0;             // eased extra zoom-out keeping the subject framed
let cineSubjectErrLatched = false;
let cineGimbalCenter = null;            // {lat, lng, atMs} eased camera centre (cine only)
let cineSubjectGuardOn = false;         // measured subject left the frame: drop lead + ease
// Framing trim: a gentle pitch correction while the subject sits above the
// frame (a high pitch aims at the ground past it). Slow and one-sided - the
// recovery is a steer, never a snap (user directive: no sudden camera moves).
const CINE_FRAME_TRIM_MAX_DEG = 14;
const CINE_FRAME_TRIM_RATE_DEG_S = 1.2;
let cineFrameTrimDeg = 0;
let cineFrameTrimAtMs = 0;
// Off-frame widen: when the subject leaves the viewport the guaranteed re-frame
// is a slow pull-back (screen offset shrinks proportionally with zoom-out),
// held a few seconds so re-tightening cannot pump.
const CINE_FRAME_WIDEN_ZOOM = 1.2;
let cineFrameWidenUntilMs = 0;
// Rolling trace of the applied cinematic pose for diagnostics: the last ~15 s
// of camera applies, summarised as per-channel range + direction reversals so
// a device-only stutter can be captured with one diagnostics tap.
const CINE_TRACE_MAX = 900;
const cineTrace = [];
function cineTracePush(o) {
  cineTrace.push(o);
  if (cineTrace.length > CINE_TRACE_MAX) cineTrace.shift();
}
function cineTraceSummary() {
  if (cineTrace.length < 10) return '';
  const stat = (key, wrap = false, eps = 1e-3) => {
    let rev = 0, dir = 0, min = Infinity, max = -Infinity;
    let lastRaw = null, unwrapped = 0, lastV = null;
    for (const x of cineTrace) {
      const raw = x[key];
      if (!Number.isFinite(raw)) continue;
      let v = raw;
      if (wrap) {
        if (lastRaw != null) unwrapped += ((raw - lastRaw + 540) % 360) - 180;
        lastRaw = raw;
        v = unwrapped;
      }
      min = Math.min(min, v); max = Math.max(max, v);
      if (lastV != null) {
        const d = v - lastV;
        if (Math.abs(d) > eps) { const dd = Math.sign(d); if (dir && dd !== dir) rev++; dir = dd; }
      }
      lastV = v;
    }
    if (!Number.isFinite(min)) return `${key} -`;
    return `${key} ${min.toFixed(1)}..${max.toFixed(1)} rev${rev}`;
  };
  const st = cineButtonState();
  const last = cineTrace[cineTrace.length - 1];
  const spanMs = last.t - cineTrace[0].t;
  const spanS = (spanMs / 1000).toFixed(1);
  const applyRate = spanMs > 0 ? ((cineTrace.length - 1) * 1000 / spanMs).toFixed(0) : '?';
  // Recent apply rate over the last 5 s of trace: the span average dilutes
  // with pauses/mode toggles, this shows the in-play cadence (compare fps=).
  let applyRecent = '?';
  {
    const cutoff = last.t - 5000;
    let n = 0;
    for (let i = cineTrace.length - 1; i >= 0 && cineTrace[i].t >= cutoff; i--) n++;
    if (n >= 2) {
      const wMs = last.t - cineTrace[cineTrace.length - n].t;
      applyRecent = wMs > 0 ? String(Math.round((n - 1) * 1000 / wMs)) : '?';
    }
  }
  const fps = Number.isFinite(s3dLastFps) ? s3dLastFps.toFixed(0) : '?';
  const cd = typeof cineDiag === 'function' ? cineDiag() : null;
  const tourTxt = cd
    ? ` subj=${cd.subj || '-'} kind=${cd.kind || '-'} shotAge=${Math.max(0, Math.round(cd.shotAgeS))}s gate=${cd.terrainOk ? 'ok' : 'dem'}` +
      ` phase=${cd.phase || '-'}${cd.reason ? `/${cd.reason}` : ''}` +
      `${cd.cooldown ? ` cd${cd.cooldown}` : ''} m[${cd.milestones || '---'}]` +
      `${cd.formation != null ? ` form=${cd.formation}` : ''}` +
      ` leader=${cd.leader || '-'} cands=${cd.cands} groups=${cd.groups} lost=${cd.lost || 0}`
      + ` lastLoss=${cd.lastLoss ? `${cd.lastLoss.shot}/p${cd.lastLoss.pitch ?? '-'}/z${cd.lastLoss.zoom ?? '-'}/${cd.lastLoss.phase || '-'}/${(cd.lastLoss.outMs / 1000).toFixed(1)}s${cd.lastLoss.marginPx != null ? `/out${cd.lastLoss.marginPx}px@${cd.lastLoss.pos}` : ''}` : '-'}`
      + ` landing=${cd.landing ? 1 : 0} base=${Number.isFinite(cineBaseZoom) ? cineBaseZoom.toFixed(1) : '-'}`
      + ` errZ=${cineSubjectErrZoom.toFixed(1)} pSet=${chaseUserPitchSet ? 1 : 0} zSet=${chaseUserAdjusted ? 1 : 0}`
    : '';
  return `cine: shot=${st.label}${st.auto ? '' : ' (pinned)'} span=${spanS}s fps=${fps} apply=${applyRate}/s r5=${applyRecent}/s${tourTxt} ` +
    `${stat('pitch', false, 0.05)} | ${stat('bearing', true, 0.05)} | ${stat('zoom', false, 0.005)} | ${stat('elev', false, 0.3)} | ` +
    `below=${(Number(last.below) || 0).toFixed(0)} travel=${(Number(last.travel) || 0).toFixed(2)}`;
}
let ccTiltDrag = null;              // active CC pointer-drag tilt gesture
let ccTouchPan = null;           // active CC single-finger touch pan gesture
let s3dFollowInputBound = false; // follow/chase input listeners registered once
let s3dLayerEventsBound = false; // 3D hover/zoom/render listeners registered once
// FPV interactive camera state: look-around gesture, user zoom offset (wheel /
// pinch folded into the solved zoom) and the unified smoothing values that keep
// eye altitude, pitch and zoom on one time constant (fix steps cannot make one
// camera axis nod ahead of the others).
let map3dBaseKey = BASE_TO_3D[savedBaseLayer] || 'liberty';

// One attribution button serves both 2D and 3D. Its open panel always shows
// every credit, using each provider's requested wording, regardless of the
// selected base layer or view.
const MAP_ATTRIBUTION_HTML = `
<div class="ogn-attrib-line"><strong>Libraries:</strong>
  <a href="https://leafletjs.com/" target="_blank" rel="noopener">Leaflet</a> © 2010-2023 Vladimir Agafonkin, © 2010-2011 CloudMade (<a href="https://github.com/Leaflet/Leaflet/blob/v1.9.4/LICENSE" target="_blank" rel="noopener">BSD-2-Clause license</a>) |
  <a href="https://maplibre.org/" target="_blank" rel="noopener">MapLibre GL JS</a> © 2023 MapLibre contributors (<a href="https://github.com/maplibre/maplibre-gl-js/blob/v6.20.0/LICENSE.txt" target="_blank" rel="noopener">BSD-3-Clause license</a>; includes <a href="https://github.com/mapbox/mapbox-gl-js/blob/v1.13.3/LICENSE.txt" target="_blank" rel="noopener">Mapbox GL JS</a> © 2020 Mapbox and <a href="https://github.com/evanw/glfx.js/blob/master/LICENSE" target="_blank" rel="noopener">glfx.js</a> © 2011 Evan Wallace) |
  <a href="https://threejs.org/" target="_blank" rel="noopener">three.js</a> © 2010-2026 Three.js Authors (<a href="https://github.com/mrdoob/three.js/blob/r182/LICENSE" target="_blank" rel="noopener">MIT license</a>)
</div>
<div class="ogn-attrib-line"><strong>Map data:</strong>
  © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">ODbL</a>) |
  <a href="https://openfreemap.org/#attribution" target="_blank" rel="noopener">OpenFreeMap</a> (<a href="https://github.com/hyperknot/openfreemap/blob/main/LICENSE.md" target="_blank" rel="noopener">MIT license</a>) © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> (<a href="https://github.com/openmaptiles/openmaptiles/blob/master/LICENSE.md" target="_blank" rel="noopener">BSD + CC-BY license</a>) Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> |
  Map data: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, <a href="https://www.viewfinderpanoramas.org/" target="_blank" rel="noopener">SRTM</a> | Map style: © <a href="https://opentopomap.org/credits" target="_blank" rel="noopener">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener">CC-BY-SA</a>) |
  Tiles © <a href="https://www.esri.com/en-us/legal/copyright-trademarks" target="_blank" rel="noopener">Esri</a> — <a href="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer" target="_blank" rel="noopener">Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community</a> (<a href="https://www.esri.com/en-us/legal/terms/full-master-agreement" target="_blank" rel="noopener">terms</a>)
</div>
<div class="ogn-attrib-line"><strong>Aircraft names:</strong>
  <a href="https://ddb.glidernet.org/" target="_blank" rel="noopener">OGN Devices Database</a> (callsigns, registrations, models) and <a href="https://puretrack.io/" target="_blank" rel="noopener">PureTrack</a> (pilot-assigned device labels).
</div>
<div class="ogn-attrib-line"><strong>Weather:</strong>
  Point weather &amp; forecast © <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>); clouds © <a href="https://openweathermap.org/" target="_blank" rel="noopener">OpenWeatherMap</a>.
</div>
<div class="ogn-attrib-line"><strong>Terrain:</strong>
  <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Mapterhorn</a> terrain tiles (Terrarium-encoded WebP), accessed 2026-12-15 from <a href="https://tiles.mapterhorn.com/tilejson.json" target="_blank" rel="noopener">https://tiles.mapterhorn.com/</a>: global elevation from <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">Copernicus GLO-30</a> (© European Union / Copernicus programme), with regional high-resolution sources where available — full per-source attributions and licences at <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">mapterhorn.com/attribution</a>.
</div>`;
const mapAttributionEl = document.createElement('details');
mapAttributionEl.id = 'mapAttribution';
mapAttributionEl.className = 'maplibregl-ctrl maplibregl-ctrl-attrib maplibregl-compact ogn-3d-attrib map-attribution';
mapAttributionEl.innerHTML =
  '<summary class="maplibregl-ctrl-attrib-button" title="Toggle attribution" aria-label="Toggle attribution"></summary>' +
  '<div class="maplibregl-ctrl-attrib-inner">' + MAP_ATTRIBUTION_HTML + '</div>';
$('mapWrap').appendChild(mapAttributionEl);
const mapAttributionInner = mapAttributionEl.querySelector('.maplibregl-ctrl-attrib-inner');
function updateMapAttribution() {
  // Kept as the single refresh hook for callers; the full list is static.
  mapAttributionInner.innerHTML = MAP_ATTRIBUTION_HTML;
}
mapAttributionEl.addEventListener('toggle', () => {
  mapAttributionEl.classList.toggle('maplibregl-compact-show', mapAttributionEl.open);
});
// The whole attribution control owns scroll gestures while open — including
// the (i) button and padding, not just the text — so neither the map nor the
// aircraft list can steal them.
mapAttributionEl.addEventListener('wheel', event => {
  if (!mapAttributionEl.open) return;
  event.preventDefault();
  event.stopPropagation();
  if (mapAttributionInner.scrollHeight <= mapAttributionInner.clientHeight + 1) return;
  const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? mapAttributionInner.clientHeight : 1;
  mapAttributionInner.scrollTop += event.deltaY * step;
}, { passive: false });
let attribTouchY = 0;
mapAttributionEl.addEventListener('touchstart', event => {
  attribTouchY = event.touches[0]?.clientY ?? 0;
}, { passive: true });
mapAttributionEl.addEventListener('touchmove', event => {
  if (!mapAttributionEl.open) return;
  event.preventDefault();
  event.stopPropagation();
  if (mapAttributionInner.scrollHeight <= mapAttributionInner.clientHeight + 1) return;
  const y = event.touches[0]?.clientY ?? attribTouchY;
  mapAttributionInner.scrollTop += attribTouchY - y;
  attribTouchY = y;
}, { passive: false });

let s3dStyleSwapSeq = 0;
// Programmatic camera moves register the camera state they will land on. The
// matching moveend consumes the token; an unmatched moveend is real user input
// and syncs immediately, so no fixed wall-clock window can swallow a drag.
let pendingLeafletCameraStops = [];
let pending3DCameraStops = [];

function armLeafletCameraStop(lat, lng, zoom = null, wildcard = false) {
  if (!wildcard && (!Number.isFinite(lat) || !Number.isFinite(lng))) return;
  pendingLeafletCameraStops.push({ lat, lng, wildcard, zoom: Number.isFinite(zoom) ? zoom : null });
  if (pendingLeafletCameraStops.length > 8) pendingLeafletCameraStops.shift();
}

function arm3DCameraStop(lng, lat, zoom = null, wildcard = false) {
  if (!wildcard && (!Number.isFinite(lng) || !Number.isFinite(lat))) return;
  pending3DCameraStops.push({
    lng, lat, wildcard, zoom: Number.isFinite(zoom) ? zoom : null
  });
  if (pending3DCameraStops.length > 8) pending3DCameraStops.shift();
}

function consumeLeafletCameraStop() {
  if (!pendingLeafletCameraStops.length) return false;
  let center, zoom, point;
  try {
    center = map.getCenter();
    zoom = map.getZoom();
    point = map.latLngToContainerPoint(L.latLng(center.lat, center.lng));
  } catch (err) {
    pendingLeafletCameraStops.length = 0;
    return false;
  }
  // Prefer the newest matching stop: a coalesced move can represent several
  // queued camera commands, so earlier superseded stops must not linger.
  let idx = -1;
  for (let i = pendingLeafletCameraStops.length - 1; i >= 0; i--) {
    const token = pendingLeafletCameraStops[i];
    if (token.wildcard) { idx = i; break; }
    let expected;
    try { expected = map.latLngToContainerPoint(L.latLng(token.lat, token.lng)); } catch (err) { continue; }
    if (!point || !expected || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        !Number.isFinite(expected.x) || !Number.isFinite(expected.y)) continue;
    if (Math.hypot(point.x - expected.x, point.y - expected.y) > 4) continue;
    if (token.zoom != null && (!Number.isFinite(zoom) || Math.abs(zoom - token.zoom) > 0.05)) continue;
    idx = i;
    break;
  }
  if (idx < 0) {
    pendingLeafletCameraStops.length = 0;
    return false;
  }
  pendingLeafletCameraStops.splice(0, idx + 1);
  return true;
}

function consume3DCameraStop() {
  if (!pending3DCameraStops.length) return false;
  let center, zoom, point;
  try {
    center = map3d.getCenter();
    zoom = map3d.getZoom();
    point = map3d.project?.([center.lng, center.lat]);
  } catch (err) {
    pending3DCameraStops.length = 0;
    return false;
  }
  let idx = -1;
  for (let i = pending3DCameraStops.length - 1; i >= 0; i--) {
    const token = pending3DCameraStops[i];
    if (token.wildcard) { idx = i; break; }
    let expected;
    try { expected = map3d.project?.([token.lng, token.lat]); } catch (err) { continue; }
    if (!point || !expected || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        !Number.isFinite(expected.x) || !Number.isFinite(expected.y)) continue;
    if (Math.hypot(point.x - expected.x, point.y - expected.y) > 4) continue;
    if (token.zoom != null && (!Number.isFinite(zoom) || Math.abs(zoom - token.zoom) > 0.05)) continue;
    idx = i;
    break;
  }
  if (idx < 0) {
    pending3DCameraStops.length = 0;
    return false;
  }
  pending3DCameraStops.splice(0, idx + 1);
  return true;
}

// A forced 3D activation zoom can trigger an unmatched MapLibre moveend, whose
// generic sync would drop the hidden Leaflet mirror from 12 to zoom - 1. Keep
// the pre-activation 2D zoom through the short burst of programmatic moves.
function restoreLeafletZoomFor3DActivation(zoom) {
  let frames = 5;
  const restore = () => {
    if (frames-- <= 0) return;
    if (Math.abs(map.getZoom() - zoom) > 0.01) {
      const c = map.getCenter();
      armLeafletCameraStop(c.lat, c.lng, zoom, true);
      map.setView(c, zoom, { animate: false });
    }
    requestAnimationFrame(restore);
  };
  requestAnimationFrame(restore);
}

let s3dReplayCenterSig = '';
let s3dReplayCenterRatio = null;
let s3dReplaySmoothSig = '';
let s3dReplaySmoothAlt = null;
let s3dDomMarkerSyncRaf = null;
let s3dDeferredSyncTimer = null;
let s3dCameraMoving = false;
let s3dProjectionFrame = 0;
const S3D_LABEL_DEFER_MS = 120;
let s3dMarkerGeoJsonSig = '';
// Set only when the marker set, labels or colours change (upsert creation /
// icon rebuild / removal / style change / snap teleport) — NOT on glide-only
// coordinate drift from the smooth loop. s3dSyncMarkerGeometry() skips its
// setData while clean: previously one gliding marker changed the signature
// every deferred sync (full-precision coords), self-sustaining a
// setData→render→sync loop at frame rate with a static camera.
let s3dMarkerGeometryDirty = true;
let s3dBulkSig = 'empty';
let s3dBulkLastList = [];
let s3dBulkModeActive = false;
let s3dBulkFallback = false;
let s3dBulkVerifyTimer = null;
let s3dBulkVerifyRetries = 0;
let s3dBulkLabelRaf = null;
const s3dBulkLabelEls = [];
let s3dArrowLayer = null;
// Volume builds record whether any base-rim terrain sample missed its DEM
// tile; the terrain-refresh path rebuilds volumes (throttled) until a build
// samples complete terrain, so a volume built before its tile loaded does
// not keep a fallback (sea-level / planar) base forever.
let s3dVolumeTerrainMissed = false;
let s3dVolumesNeedTerrainRebuild = false;
let s3dVolumeTerrainRetryTimer = null;
let s3dVolumeTerrainLastRebuildMs = 0;

function s3dInvalidateTerrainCaches() {
  invalidateTerrainSamples();
  s3dMarkerGeoJsonSig = '';
  s3dReplayCenterSig = '';
}

const map3dDomMarkers = new Map();       // key -> { el, lat, lon, alt, html, isFocus, isReplay }
const map3dDomPopupState = new Map();    // key -> { popup, detailsOpen }
G.map3dDomPopupState = map3dDomPopupState;

// CSS custom properties are static for a theme, so resolve each var() once
// instead of calling getComputedStyle() for every marker on every frame.
const s3dCssVarCache = new Map();

function s3dClearCssColorCache() {
  s3dCssVarCache.clear();
  s3dVarioRgbCache.clear();
}

const s3dColorSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
if (s3dColorSchemeQuery) {
  const onColorSchemeChange = () => s3dRefreshThemeColors();
  if (s3dColorSchemeQuery.addEventListener) s3dColorSchemeQuery.addEventListener('change', onColorSchemeChange);
  else if (s3dColorSchemeQuery.addListener) s3dColorSchemeQuery.addListener(onColorSchemeChange);
}

function s3dResolveColor(value, fallback) {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  const varMatch = raw.match(/^var\(\s*(--[\w-]+)\s*\)$/);
  if (varMatch) {
    const name = varMatch[1];
    if (!s3dCssVarCache.has(name)) {
      s3dCssVarCache.set(name,
        getComputedStyle(document.documentElement).getPropertyValue(name).trim());
    }
    return s3dCssVarCache.get(name) || fallback;
  }
  return raw;
}


// MapLibre's MercatorCoordinate math, mirrored for hot loops that cannot pay
// one allocation per call. Verified numerically against maplibregl (max error
// 7e-21): x/y are the standard mercator fractions and one mercator unit spans
// 2π·6371008.8·cos(lat) metres (MapLibre uses the sphere radius 6371008.8,
// NOT the WGS84 6378137).

function aglEnsureStationary(a) {
  if (!a?.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  if (isBircomAddress(a.address)) return false;
  const speed = a.speed;
  if (Number.isFinite(speed) && speed > AGL_STATIONARY_MAX_SPEED_KMH) return false;
  // Device AGL present (Flymaster/OGN mAGL packets): live-sample evidence in
  // rebuild already classified it — fetching the track only adds load bursts.
  if (a.agl != null && Number.isFinite(Number(a.agl))) return a.__aglStationaryLive === true;
  const now = serverNow();
  const cached = aglStationaryCache.get(a.address);
  if (cached && now - cached.at < AGL_STATIONARY_CACHE_TTL_MS) {
    if (cached.promise) return cached.stationary === true;
    return cached.stationary === true;
  }
  if (cached?.promise) return cached.stationary === true;

  const entry = { stationary: false, at: now, promise: null };
  aglStationaryCache.set(a.address, entry);
  const url = `ogn-proxy.php?track=1&id=${encodeURIComponent(a.address)}&window=${AGL_STATIONARY_WINDOW_S}`;
  entry.promise = readTrackPayload(url, { cache: 'no-store' })
    .then(data => {
      const points = Array.isArray(data?.points) ? data.points : [];
      const selectedPoints = selectedTracks.get(a.address)?.points;
      const knownPoints = Array.isArray(selectedPoints) && selectedPoints.length ? selectedPoints : points;
      entry.stationary = aglStationaryFromPoints(knownPoints);
      entry.at = serverNow();
      entry.promise = null;
      refreshAglPopupsForAddress(a.address);
      scheduleRender();
      return entry.stationary;
    })
    .catch(() => {
      entry.promise = null;
      entry.at = serverNow();
      return false;
    });
  return false;
}

function aglMedian(values) {
  const nums = values.filter(v => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function aglActivityFromSamples(samples, groundM, nowMs = serverNow()) {
  if (!Array.isArray(samples)) return '';
  const valid = samples
    .filter(s => s && Number.isFinite(s.lat) && Number.isFinite(s.lon) && Number.isFinite(s.atMs))
    .slice()
    .sort((a, b) => a.atMs - b.atMs);
  if (valid.length < 2) return '';
  const newestSeen = valid[valid.length - 1];
  if (nowMs - newestSeen.atMs > AGL_STATIONARY_WINDOW_S * 1000) return '';
  const recentSeen = valid.filter(s => newestSeen.atMs - s.atMs <= AGL_STATIONARY_WINDOW_S * 1000);
  if (recentSeen.length < 2) return '';

  // A live poll can revisit the same APRS fix. Collapse repeat polls so they
  // do not count as independent history or skew the speed median.
  const recent = [];
  const seenSources = new Map();
  for (const s of recentSeen) {
    const key = Number.isFinite(s.sourceTs) ? `src:${s.sourceTs}` : `pos:${s.lat},${s.lon},${s.atMs}`;
    const prev = seenSources.get(key);
    if (prev) {
      const idx = recent.indexOf(prev);
      if (idx >= 0) recent.splice(idx, 1);
    }
    seenSources.set(key, s);
    recent.push(s);
  }
  if (recent.length < AGL_STATIONARY_MIN_POINTS) {
    // Driving fast path: two distinct reported-speed fixes are enough when
    // they already read as a vehicle — saves a full fix cycle (~15-35 s on
    // Airtribune) before the van marker appears on fresh loads. All other
    // labels keep the 3-point gate.
    const fastSpeeds = recent.map(s => s.speed).filter(Number.isFinite);
    if (fastSpeeds.length >= 2) {
      const fastMedian = aglMedian(fastSpeeds);
      const fastClimb = aglMedian(recent.map(s => s.climb));
      const fastAlts = recent.map(s => s.alt).filter(Number.isFinite);
      const fastSpread = fastAlts.length > 1 ? Math.max(...fastAlts) - Math.min(...fastAlts) : null;
      const newestFast = recent[recent.length - 1];
      const fastAgl = newestFast.agl != null && Number.isFinite(Number(newestFast.agl)) ? Math.max(0, Number(newestFast.agl)) : groundM;
      const segM = distMeters(recent[0].lat, recent[0].lon, newestFast.lat, newestFast.lon);
      if (fastMedian != null && fastMedian >= 18 && Math.max(...fastSpeeds) >= AGL_DRIVE_PEAK_MIN_SPEED_KMH &&
          Math.min(...fastSpeeds) >= AGL_WALK_MAX_SPEED_KMH &&
          Number.isFinite(fastAgl) && fastAgl < AGL_WALK_MAX_AGL_M &&
          (fastClimb == null || Math.abs(fastClimb) <= AGL_WALK_MAX_CLIMB_MPS) &&
          (fastSpread == null || fastSpread <= AGL_WALK_ALT_SPREAD_M) &&
          segM >= 100) return 'Driving';
    }
    return '';
  }

  const newest = recent[recent.length - 1];
  const hasLongSpan = newest.atMs - recent[0].atMs >= AGL_STATIONARY_MIN_SPAN_S * 1000;
  // Prefer the newest fix's own reported AGL; fall back to the caller's DEM
  // estimate for track-derived samples that carry no device AGL. (Live
  // samples store agl:null when absent — Number(null) is 0, which would
  // silently pass every ground-level guard below.)
  const reportedAgl = newest.agl != null ? Number(newest.agl) : NaN;
  const currentAgl = Number.isFinite(reportedAgl) ? Math.max(0, reportedAgl) : groundM;
  const reportedSpeeds = recent.map(s => s.speed).filter(v => Number.isFinite(v));
  // Two distinct fixes with a reported speed are enough to infer activity.
  // Requiring a full 60s of polling made unselected aircraft stay blank while
  // selecting one loaded historical track points and filled the label at once.
  const hasReportedSpeedEvidence = reportedSpeeds.length >= 2;
  if (!hasLongSpan && !hasReportedSpeedEvidence) return '';

  let maxOffsetM = 0;
  for (const s of recent) maxOffsetM = Math.max(maxOffsetM, distMeters(s.lat, s.lon, newest.lat, newest.lon));
  if (hasLongSpan && maxOffsetM <= AGL_STATIONARY_JITTER_M) return 'Stationary';

  const segmentSpeedPoints = [];
  let segVecX = 0, segVecY = 0, segVecN = 0;
  for (let i = 1; i < recent.length; i++) {
    const prev = recent[i - 1], cur = recent[i];
    const dt = (cur.atMs - prev.atMs) / 1000;
    if (!(dt > 0) || dt > AGL_STATIONARY_WINDOW_S) continue;
    const meters = distMeters(prev.lat, prev.lon, cur.lat, cur.lon);
    if (Number.isFinite(meters)) {
      segmentSpeedPoints.push({ atMs: cur.atMs, kmh: meters / dt * 3.6 });
      if (meters >= 30) {
        const eastM = (cur.lon - prev.lon) * 111320 * Math.cos(cur.lat * Math.PI / 180);
        const northM = (cur.lat - prev.lat) * 111320;
        segVecX += eastM / meters; segVecY += northM / meters; segVecN++;
      }
    }
  }
  const straightR = segVecN ? Math.hypot(segVecX / segVecN, segVecY / segVecN) : 1;
  // Timestamped speed points drive both the median (as before) and the
  // Driving latch below: the median alone drops a crawling/stopped
  // driver into the Walking/Stationary bands.
  const speedPoints = hasReportedSpeedEvidence
    ? recent.filter(s => Number.isFinite(s.speed)).map(s => ({ atMs: s.atMs, kmh: s.speed }))
    : segmentSpeedPoints;
  const speedKmh = aglMedian(speedPoints.map(p => p.kmh));
  const climbMps = aglMedian(recent.map(s => s.climb));
  const alts = recent.map(s => s.alt).filter(v => Number.isFinite(v));
  const altSpreadM = alts.length ? Math.max(...alts) - Math.min(...alts) : null;

  const groundCalm = Number.isFinite(currentAgl) && currentAgl < AGL_WALK_MAX_AGL_M &&
    (climbMps == null || Math.abs(climbMps) <= AGL_WALK_MAX_CLIMB_MPS) &&
    (altSpreadM == null || altSpreadM <= AGL_WALK_ALT_SPREAD_M);
  // Driving latch: a fix at driving speed (>= peak min) still inside the
  // recent window keeps the label through a crawl or a stop shorter than
  // the stop hold (traffic light / jam); a longer stop is parked, and a
  // carrier that never drove (no such fix) is unaffected. The trailing
  // stop is measured from the last moving speed point to the newest fix.
  let lastMovingAtMs = null, lastDriveAtMs = null;
  for (const p of speedPoints) {
    if (p.kmh > AGL_STATIONARY_MAX_SPEED_KMH) lastMovingAtMs = p.atMs;
    if (p.kmh >= AGL_DRIVE_PEAK_MIN_SPEED_KMH) lastDriveAtMs = p.atMs;
  }
  const stopDurationS = lastMovingAtMs == null ? Infinity : (newest.atMs - lastMovingAtMs) / 1000;
  // Driving-specific calm: like groundCalm but altitude spread is tolerated
  // on a straight course (hill roads climb/descend with median climb ~0,
  // while a sledding pilot's spread comes with a steady sink that the
  // climb guard already rejects).
  const drivingCalm = Number.isFinite(currentAgl) && currentAgl < AGL_WALK_MAX_AGL_M &&
    (climbMps == null || Math.abs(climbMps) <= AGL_WALK_MAX_CLIMB_MPS) &&
    (altSpreadM == null || altSpreadM <= AGL_WALK_ALT_SPREAD_M || straightR >= AGL_DRIVE_MIN_STRAIGHTNESS);
  if (drivingCalm && stopDurationS < AGL_DRIVE_STOP_HOLD_S && (segVecN < 3 || straightR >= AGL_DRIVE_MIN_STRAIGHTNESS)) {
    // Median above the walking band at ground level is driving now; the
    // latch covers the median having fallen into the walking/stopped
    // bands while a driving-speed fix is still recent.
    if (speedKmh != null && speedKmh > AGL_WALK_MAX_SPEED_KMH) return 'Driving';
    if (lastDriveAtMs != null && newest.atMs - lastDriveAtMs <= AGL_STATIONARY_WINDOW_S * 1000) return 'Driving';
  }

  if (speedKmh != null && speedKmh > AGL_STATIONARY_MAX_SPEED_KMH &&
      speedKmh <= AGL_WALK_MAX_SPEED_KMH && groundCalm) return 'Walking';

  const airborneBySpeed = speedKmh != null && speedKmh >= AGL_AIRBORNE_MIN_SPEED_KMH;
  const airborneByAltitude = Number.isFinite(currentAgl) && currentAgl > AGL_AIRBORNE_MIN_AGL_M &&
    ((climbMps != null && Math.abs(climbMps) >= AGL_AIRBORNE_MIN_CLIMB_MPS) ||
      (altSpreadM != null && altSpreadM >= AGL_AIRBORNE_MIN_ALT_SPREAD_M));
  return airborneBySpeed || airborneByAltitude ? 'Airborne' : '';
}

function rawAglFor(a) {
  if (!a) return null;
  const reported = Number(a.agl);
  if (a.agl != null && Number.isFinite(reported)) return Math.max(0, reported);
  if (!Number.isFinite(a.altitude) || !Number.isFinite(a.lon) || !Number.isFinite(a.lat)) return null;
  const ground = aglGroundElevation(a.lon, a.lat);
  return Number.isFinite(ground) ? Math.max(0, a.altitude - ground) : null;
}

function aglActivityFromLiveHistory(a) {
  if (!a?.address) return '';
  return aglActivityFromSamples(lastAglPosCache.get(a.address), rawAglFor(a), serverNow());
}

function aglActivityFromSelectedTrack(a) {
  const points = selectedTracks.get(a?.address)?.points;
  if (!Array.isArray(points) || !points.length) return '';
  const samples = points.map(p => ({
    lat: p[0], lon: p[1],
    alt: Number.isFinite(p[2]) ? p[2] : null,
    speed: null, climb: null,
    atMs: Number.isFinite(p[3]) ? p[3] * 1000 : null,
    sourceTs: Number.isFinite(p[3]) ? p[3] * 1000 : null
  }));
  return aglActivityFromSamples(samples, rawAglFor(a), serverNow());
}

function inferActivityFor(a) {
  if (!a || getResolvedType(a) === 15) return '';
  // A latched Driving label (driver crawling or stopped at a light, with a
  // driving-speed fix still in the window) wins over the stationary
  // shortcut, whose speed<=1 + jitter test fires on the first stopped fix.
  const liveActivity = aglActivityFromLiveHistory(a);
  if (liveActivity === 'Driving') return 'Driving';
  if (aircraftIsStationary(a)) {
    const trackActivity = aglActivityFromSelectedTrack(a);
    return trackActivity === 'Driving' ? 'Driving' : 'Stationary';
  }
  if (liveActivity && liveActivity !== 'Stationary') return liveActivity;
  const trackActivity = aglActivityFromSelectedTrack(a);
  return trackActivity && trackActivity !== 'Stationary' ? trackActivity : '';
}

function aircraftIsStationary(a) {
  if (!a?.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  const speed = a.speed;
  if (Number.isFinite(speed) && speed > AGL_STATIONARY_MAX_SPEED_KMH) return false;
  if (a.__aglStationaryLive === true) return true;
  return aglEnsureStationary(a) === true;
}

// Trailing slow run from the freeze samples: newest fixes backwards while
// the reported speed stays <= DISPLAY_FREEZE_MAX_SPEED_KMH (a null speed
// breaks the run — parking must be evidenced, not assumed). Returns the
// run's median fix when it also spans >=5 min inside the entry box.
function stationaryFreezeCandidate(samples) {
  if (!Array.isArray(samples) || samples.length < DISPLAY_FREEZE_MIN_SAMPLES) return null;
  const latestAt = samples[samples.length - 1].atMs;
  let start = samples.length;
  while (start > 0) {
    const s = samples[start - 1];
    if (!Number.isFinite(s.atMs) || latestAt - s.atMs > DISPLAY_FREEZE_WINDOW_MS) break;
    if (!Number.isFinite(s.speed) || s.speed > DISPLAY_FREEZE_MAX_SPEED_KMH) break;
    start--;
  }
  const run = samples.slice(start);
  if (run.length < DISPLAY_FREEZE_MIN_SAMPLES) return null;
  if (run[run.length - 1].atMs - run[0].atMs < DISPLAY_FREEZE_MIN_SPAN_MS) return null;
  const medLat = aglMedian(run.map(s => s.lat));
  const medLon = aglMedian(run.map(s => s.lon));
  if (!Number.isFinite(medLat) || !Number.isFinite(medLon)) return null;
  for (const s of run) {
    if (distMeters(s.lat, s.lon, medLat, medLon) > DISPLAY_FREEZE_BOX_RADIUS_M) return null;
  }
  return { lat: medLat, lon: medLon };
}

// Display position for a live aircraft: the freeze anchor while frozen
// (refreshed to the trailing run's median as it qualifies), else null
// (callers fall back to the raw fix). Exit is distance-based only, so a
// brief speed blip inside the box does not thaw the marker.
function stationaryDisplayPosFor(a) {
  if (!a?.address || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  const addr = a.address;
  let anchor = displayFreezeAnchor.get(addr) || null;
  if (anchor && distMeters(a.lat, a.lon, anchor.lat, anchor.lon) > DISPLAY_FREEZE_EXIT_RADIUS_M) {
    displayFreezeAnchor.delete(addr);
    anchor = null;
  }
  const candidate = stationaryFreezeCandidate(displayFreezeSamples.get(addr) || []);
  if (candidate) {
    displayFreezeAnchor.set(addr, candidate);
    return candidate;
  }
  return anchor;
}

// Collapse stationary runs in drawn track points ([lat, lon, alt, tsSec])
// to a single median point. A run is anchored on its first point: points
// stay collapsed only while within 150 m of that anchor for >=2 min
// (>=4 points) AND the median fix-to-fix speed stays <=8 km/h — the speed
// guard is what protects circling flight (a tight thermal stays inside
// the anchor box for its whole circle at ~35 km/h fix-to-fix) and
// take-off rolls, while sparse parked fixes (minutes apart, metres of
// wander) fold away. Returns the original array when nothing collapses
// (keeps 3D signature guards stable).
function collapseStationaryRunsForDisplay(points) {
  if (!Array.isArray(points) || points.length < DISPLAY_FREEZE_MIN_SAMPLES) return points;
  const tsMs = p => {
    const t = Number(p?.[3]);
    if (!Number.isFinite(t) || t <= 0) return null;
    return t > 1e11 ? t : t * 1000;
  };
  const out = [];
  let collapsed = false;
  let i = 0;
  while (i < points.length) {
    const anchorPt = points[i];
    let j = i + 1;
    while (j < points.length && Number.isFinite(points[j][0]) && Number.isFinite(points[j][1]) &&
           Number.isFinite(anchorPt[0]) && Number.isFinite(anchorPt[1]) &&
           distMeters(anchorPt[0], anchorPt[1], points[j][0], points[j][1]) <= DISPLAY_FREEZE_EXIT_RADIUS_M) j++;
    const t0 = tsMs(anchorPt), t1 = tsMs(points[j - 1]);
    if (j - i >= DISPLAY_FREEZE_MIN_SAMPLES && t0 != null && t1 != null && t1 - t0 >= 120000) {
      const run = points.slice(i, j);
      const segSpeeds = [];
      for (let k = 1; k < run.length; k++) {
        const ta = tsMs(run[k - 1]), tb = tsMs(run[k]);
        if (ta == null || tb == null || !(tb > ta)) continue;
        segSpeeds.push(distMeters(run[k - 1][0], run[k - 1][1], run[k][0], run[k][1]) / ((tb - ta) / 1000) * 3.6);
      }
      const medSegSpeed = aglMedian(segSpeeds);
      const medLat = aglMedian(run.map(p => p[0]));
      const medLon = aglMedian(run.map(p => p[1]));
      const last = points[j - 1];
      if (Number.isFinite(medLat) && Number.isFinite(medLon) && Number.isFinite(medSegSpeed) && medSegSpeed <= 8) {
        out.push([medLat, medLon, last[2] ?? null, last[3] ?? null]);
        collapsed = true;
        i = j;
        continue;
      }
    }
    for (let k = i; k < j; k++) out.push(points[k]);
    i = j;
  }
  return collapsed ? out : points;
}

function approximateAglFor(a) {
  if (!a || getResolvedType(a) === 15) return null;
  if (!Number.isFinite(a.lon) || !Number.isFinite(a.lat)) return null;
  // Device AGL (OGN "<n>mAGL" / Flymaster) wins; DEM is only the fallback.
  const reported = Number(a.agl);
  if (a.agl != null && Number.isFinite(reported)) return Math.max(0, reported);
  if (aircraftIsStationary(a)) return 0;
  return rawAglFor(a);
}

function refreshAglPopupsForAddress(address) {
  if (!address) return;
  refreshOpenPopupForAddress(address);
  refresh3DPopupForAddress(address);
}

function refreshAglPopupsForTile(tileKey) {
  let changed = false;
  for (const a of aircraft) {
    if (!a.address || getResolvedType(a) === 15) continue;
    const c = aglTileCoord(a.lon, a.lat);
    if (!c || c.key !== tileKey) continue;
    changed = true;
    refreshAglPopupsForAddress(a.address);
  }
  if (changed) scheduleRender();
  return changed;
}

function s3dFpvLiftSkip(item) {
  return !!(item && isFollowedLiveMarker(item) && (followFpvActive || replayFpvActive));
}

// Volumes built against not-yet-loaded DEM tiles keep fallback bases; when
// tiles arrive, rebuild them — coalesced and throttled so an initial tile
// flood cannot thrash volume geometry (builders re-flag themselves if
// terrain is still missing, and the next refresh retries).
function s3dScheduleVolumeTerrainRebuild() {
  if (!s3dVolumesNeedTerrainRebuild || map3dPaused || !map3dActive) return;
  if (s3dVolumeTerrainRetryTimer !== null) return;
  const waitMs = Math.max(0, 1500 - (Date.now() - s3dVolumeTerrainLastRebuildMs));
  s3dVolumeTerrainRetryTimer = setTimeout(() => {
    s3dVolumeTerrainRetryTimer = null;
    if (!s3dVolumesNeedTerrainRebuild || map3dPaused || !map3dActive) return;
    s3dVolumesNeedTerrainRebuild = false;
    s3dVolumeTerrainLastRebuildMs = Date.now();
    sync3DAirspace();
    sync3DTask();
  }, waitMs);
}


function s3dLineFeature(coords, color) {
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: { color: s3dResolveColor(color, THEME.accent) }
  };
}

// FANET packets often omit altitude. Carrying the nearest known altitude into
// those fixes keeps a track from diving to the DEM surface in 3D while leaving
// the stored/popup altitude untouched and honest.
function fillTrackAltitudes(points) {
  const out = (points || []).map(p => Array.isArray(p) ? p.slice() : p);
  for (let i = 0; i < out.length; i++) {
    if (!Array.isArray(out[i]) || Number.isFinite(out[i][2])) continue;
    let alt = null;
    for (let j = i - 1; j >= 0; j--) {
      if (Number.isFinite(out[j][2])) { alt = out[j][2]; break; }
    }
    if (alt === null) {
      for (let j = i + 1; j < out.length; j++) {
        if (Number.isFinite(out[j][2])) { alt = out[j][2]; break; }
      }
    }
    if (alt !== null) out[i][2] = alt;
  }
  return out;
}

// Curvature-aware simplification (Douglas-Peucker in local metres): uniform
// stride sampling starved fast turns — a thermal could be left with ~2 points
// and collapse into a chord in 3D — while straight glides wasted the budget on
// collinear fixes. DP keeps points where the track bends and drops them where
// it runs straight. maxPoints stays a hard cap: tolerance doubles until the
// kept set fits, with stride sampling as the last resort.
const S3D_SIMPLIFY_TOLERANCE_M = 10;
function s3dSimplifyPoints(points, maxPoints) {
  const valid = (points || []).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const cap = Math.max(2, maxPoints || valid.length);
  if (valid.length <= cap) return valid;
  const cosLat = Math.max(0.2, Math.cos(valid[0][0] * Math.PI / 180));
  const xs = new Float64Array(valid.length);
  const ys = new Float64Array(valid.length);
  for (let i = 0; i < valid.length; i++) {
    xs[i] = valid[i][1] * cosLat * 111320;
    ys[i] = valid[i][0] * 111320;
  }
  const dp = (tolM) => {
    const keep = new Uint8Array(valid.length);
    keep[0] = keep[valid.length - 1] = 1;
    const stack = [[0, valid.length - 1]];
    while (stack.length) {
      const seg = stack.pop();
      const a = seg[0], b = seg[1];
      const ax = xs[a], ay = ys[a], dx = xs[b] - ax, dy = ys[b] - ay;
      const len = Math.hypot(dx, dy);
      let worst = -1, worstD = tolM;
      for (let i = a + 1; i < b; i++) {
        const d = len > 0
          ? Math.abs((xs[i] - ax) * dy - (ys[i] - ay) * dx) / len
          : Math.hypot(xs[i] - ax, ys[i] - ay);
        if (d > worstD) { worstD = d; worst = i; }
      }
      if (worst >= 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
    }
    const out = [];
    for (let i = 0; i < valid.length; i++) if (keep[i]) out.push(valid[i]);
    return out;
  };
  let kept = dp(S3D_SIMPLIFY_TOLERANCE_M);
  let tol = S3D_SIMPLIFY_TOLERANCE_M;
  while (kept.length > cap && tol < 4096) { tol *= 2; kept = dp(tol); }
  if (kept.length > cap) {
    const out = [];
    for (let i = 0; i < cap; i++) out.push(kept[Math.round(i * (kept.length - 1) / (cap - 1))]);
    return out;
  }
  return kept;
}

// --- Native 3D aircraft models and smooth track lines ---------------------
// MapLibre symbol/fill-extrusion layers cannot place a real 3D model at an
// arbitrary MSL altitude. A custom WebGL layer puts a small procedural
// aircraft model, and its track, directly in Mercator 3D space. three.js is MIT
// licensed and needs no API key.
const S3D_ARROW_LEN = 12;       // dart length in model units; also size fallback
const S3D_ARROW_WIDTH = 9;
const S3D_ARROW_HEIGHT = 3.5;
const S3D_ARROW_PX = 72;        // on-screen aircraft marker size at every zoom
const S3D_STATION_PX = 30;      // ground-station marker size
const S3D_PARAGLIDER_PX = 72;   // paraglider marker size at every zoom
const S3D_GLIDER_PX = 92;       // sailplane/glider marker size at every zoom
const S3D_HANG_GLIDER_PX = 72;   // hang glider marker size at every zoom
const S3D_HELICOPTER_PX = 72;    // helicopter marker size at every zoom
const S3D_JET_PX = 72;           // jet/passenger aircraft marker size at every zoom
const S3D_POWERED_PX = 72;       // powered/propeller aircraft marker size at every zoom
const S3D_DRONE_PX = 72;         // drone/UAV marker size at every zoom
const S3D_TRACK_PX = 1.5;                    // slim continuous track line
const S3D_PROGRESS_PX = S3D_TRACK_PX; // keep replay progress at the same constant width
const S3D_MARKER_CULL_MARGIN_PX = 80;        // hide DOM/WebGL markers once fully outside the map
const S3D_TRACK_SPLINE_MAX_DEVIATION_M = 20; // reject smooth curves that knot back through themselves
const S3D_TRACK_CORNER_TRIM_PX = 10;         // visible corner rounding at any zoom
const S3D_TRACK_CORNER_TRIM_MIN_M = 5;
const S3D_TRACK_CORNER_TRIM_MAX_M = 400;
const S3D_TRACK_MARKER_GAP_PX = 40;          // screen-px gap between 3D marker and track endpoint (scaled by marker size factor in trimTrackEndByPx)

function trackMetersPerPixel(lat, zoom) {
  return 40075016.686 * Math.cos((Number.isFinite(lat) ? lat : 0) * Math.PI / 180) /
    (512 * Math.pow(2, Number.isFinite(zoom) ? zoom : 12));
}

function trackCornerTrimMeters(lat, zoom, trimPx = S3D_TRACK_CORNER_TRIM_PX) {
  const meters = trackMetersPerPixel(lat, zoom) * trimPx;
  return Math.max(S3D_TRACK_CORNER_TRIM_MIN_M,
    Math.min(S3D_TRACK_CORNER_TRIM_MAX_M, meters));
}

function trimTrackEndByPx(points, gapPx = S3D_TRACK_MARKER_GAP_PX * s3dMarkerSizeFactor()) {
  if (!Array.isArray(points) || points.length < 2 || !(gapPx > 0)) return points;
  const zoom = (typeof s3dTerrainZoomBucket === 'function')
    ? s3dTerrainZoomBucket()
    : (map3d?.getZoom?.() ?? map?.getZoom?.() ?? 12);
  const end = points[points.length - 1];
  let remaining = trackMetersPerPixel(end?.[0], zoom) * gapPx;
  if (!(remaining > 0)) return points;
  const out = points.map(p => Array.isArray(p) ? p.slice() : p);
  while (out.length >= 2 && remaining > 0) {
    const a = out[out.length - 2], b = out[out.length - 1];
    if (!Array.isArray(a) || !Array.isArray(b)) { out.pop(); continue; }
    const d = distMeters(a[0], a[1], b[0], b[1]);
    if (!(d > 0)) { out.pop(); continue; }
    if (d > remaining) {
      const t = (d - remaining) / d;
      out[out.length - 1] = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        Number.isFinite(a[2]) && Number.isFinite(b[2]) ? a[2] + (b[2] - a[2]) * t : b[2],
        Number.isFinite(a[3]) && Number.isFinite(b[3]) ? a[3] + (b[3] - a[3]) * t : b[3]
      ];
      remaining = 0;
    } else {
      out.pop();
      remaining -= d;
    }
  }
  return out.length >= 2 ? out : [];
}

// Per-aircraft track-end gap in screen px. S/M/L scale the 40px base by the
// marker-size factor; unselected tracks shrink by the unselected/selected
// model ratio. True scale ignores the factor in the arrow layer, so mirror
// its physical-size math here (real span / meters-per-pixel, clamped).
function s3dTrackGapPxFor(address) {
  const a = address ? (findAircraftByAddress(address) || aircraft.find(x => x.address === address)) : null;
  if (s3dTrueScaleEnabled && a && getResolvedType(a) !== S3D_STATION_TYPE) {
    const type = getResolvedType(a);
    const fallbackId = type === 1 ? 'glider' : type === 6 ? 'hangglider'
      : (type === 7 || type === 20) ? 'paraglider' : type === 3 ? 'helicopter'
      : type === 9 ? 'jet' : (type === 2 || type === 5 || type === 8) ? 'powered'
      : type === 13 ? 'drone' : null;
    const realSpan = S3D_TRUE_SPAN_M[fallbackId];
    const zoom = (typeof s3dTerrainZoomBucket === 'function')
      ? s3dTerrainZoomBucket()
      : (map3d?.getZoom?.() ?? map?.getZoom?.() ?? 12);
    const mpp = trackMetersPerPixel(a.lat, zoom);
    if (Number.isFinite(realSpan) && realSpan > 0 && mpp > 0) {
      return Math.max(12, Math.min(90, (realSpan / mpp) * 0.55));
    }
  }
  const selected = !!address && selectedTracks.has(a?.address || address);
  return S3D_TRACK_MARKER_GAP_PX * s3dMarkerSizeFactor() * (selected ? 1 : (S3D_UNSELECTED_MARKER_SCALE / S3D_SELECTED_MARKER_SCALE));
}

// --- 3D track head glide -----------------------------------------------------
// The tube ends on real fixes (trimmed short of the marker), so it only grows a
// packet at a time while the marker glides on dead reckoning. Re-fitting the
// whole tube to the gliding pose every frame made it shimmer (spline + arc
// length resample with a moving end point). A short SEPARATE tube from the
// tube's end to the gliding marker keeps the head continuous at the marker's
// speed while the main tube stays a stable spline over the real fixes.
const s3dTrackEndAnchor = new Map();  // address -> last point of the trimmed main tube
const s3dTrackHeads = new Map();      // address -> { mesh, sig }
const S3D_HEAD_UPDATE_MS = 90;        // ~11 Hz: marker cadence without tube churn
let s3dTrackHeadsAtMs = 0;

// Where the marker for this address is drawn right now (gliding pose).
function s3dLiveHeadPose(address) {
  const addr = canonicalAddress(address);
  if (!addr) return null;
  if (!replayActive && followedAddress && canonicalAddress(followedAddress) === addr) {
    const fp = liveFollowDisplayPos(addr);
    if (fp && Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) {
      return { lat: fp.lat, lon: fp.lon, alt: Number.isFinite(fp.alt) ? fp.alt : null };
    }
  }
  const ex = map3dDomMarkers.get(`live:${addr}`)?._liveExtrap;
  if (ex && Number.isFinite(ex.lat) && Number.isFinite(ex.lon)) {
    return { lat: ex.lat, lon: ex.lon, alt: Number.isFinite(ex.alt) ? ex.alt : null };
  }
  return null;
}

// Two-point head from the tube end to the marker, kept `gapPx` clear of the
// marker (the same clearance the main tube keeps).
function s3dTrackHeadSegment(end, pose, gapPx) {
  if (!Array.isArray(end) || !Number.isFinite(end[0]) || !Number.isFinite(end[1])) return null;
  if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon)) return null;
  const zoom = (typeof s3dTerrainZoomBucket === 'function')
    ? s3dTerrainZoomBucket()
    : (map3d?.getZoom?.() ?? map?.getZoom?.() ?? 12);
  const gapM = trackMetersPerPixel(pose.lat, zoom) * gapPx;
  const d = distMeters(end[0], end[1], pose.lat, pose.lon);
  if (!(d > gapM + 1)) return null; // marker at (or behind) the tube end: nothing to extend
  const t = (d - gapM) / d;
  const alt = (Number.isFinite(end[2]) && Number.isFinite(pose.alt))
    ? end[2] + (pose.alt - end[2]) * t
    : end[2];
  return [
    [end[0], end[1], end[2]],
    [end[0] + (pose.lat - end[0]) * t, end[1] + (pose.lon - end[1]) * t, alt]
  ];
}

function s3dClearTrackHeads() {
  const group = s3dArrowLayer?.lines?.tracks;
  for (const [, head] of s3dTrackHeads) {
    group?.remove(head.mesh);
    s3dDisposeObject(head.mesh);
  }
  s3dTrackHeads.clear();
}

// Cheap per-frame head refresh: only the short head tubes are rebuilt, and
// only when their end actually moved (signature). The main tube is untouched.
function s3dUpdateTrackHeads() {
  const THREE = s3dThree();
  const group = s3dArrowLayer?.lines?.tracks;
  if (!THREE || !group || map3dPaused || !map3dReady || replayActive || !tracksVisible || followFpvActive) {
    if (s3dTrackHeads.size) s3dClearTrackHeads();
    return;
  }
  const now = performance.now();
  if (now - s3dTrackHeadsAtMs < S3D_HEAD_UPDATE_MS) return;
  s3dTrackHeadsAtMs = now;
  const seen = new Set();
  let changed = false;
  for (const [address, entry] of selectedTracks.entries()) {
    const anchor = s3dTrackEndAnchor.get(address);
    const seg = s3dTrackHeadSegment(anchor, s3dLiveHeadPose(address), s3dTrackGapPxFor(address));
    if (!seg) continue;
    seen.add(address);
    const color = entry.color || THEME.accent;
    const sig = `${seg[1][0].toFixed(5)}|${seg[1][1].toFixed(5)}|${(seg[1][2] ?? 0).toFixed(0)}|${color}`;
    const head = s3dTrackHeads.get(address);
    if (head && head.sig === sig) continue;
    if (head) { group.remove(head.mesh); s3dDisposeObject(head.mesh); s3dTrackHeads.delete(address); }
    const curve = s3dCurveFromPoints(seg);
    if (!curve) continue;
    const radius = s3dLineRadius(seg, S3D_TRACK_PX);
    if (!(radius > 0)) continue;
    const geom = new THREE.TubeGeometry(curve, Math.min(64, Math.max(8, curve.points.length * 4)), radius, 5, false);
    const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: new THREE.Color(s3dResolveColor(color, THEME.accent)) }));
    group.add(mesh);
    s3dTrackHeads.set(address, { mesh, sig });
    changed = true;
  }
  for (const [address, head] of s3dTrackHeads) {
    if (seen.has(address)) continue;
    group.remove(head.mesh); s3dDisposeObject(head.mesh); s3dTrackHeads.delete(address);
    changed = true;
  }
  if (changed) {
    try { map3d?.triggerRepaint?.(); } catch (_) {}
  }
}

function s3dThree() {
  return window.THREE || null;
}

// --- S3D marker models (lazy-loaded) ---
const S3D_STATION_TYPE = 15;

// Stable per-session track-dot colours for replay aircraft that have no
// explicit colour (server replay without a selection): the first palette
// colour not used by another replay aircraft, else a rotating pick. Colours
// persist across replay sessions so the same aircraft keeps its colour.
const replayColorMap = new Map();
function replayColorFor(id) {
  const key = String(id || '').toLowerCase();
  if (!key) return THEME.accent;
  let c = replayColorMap.get(key);
  if (!c) {
    const used = new Set(replayColorMap.values());
    c = TRACK_COLORS.find(col => !used.has(col)) || TRACK_COLORS[replayColorMap.size % TRACK_COLORS.length];
    replayColorMap.set(key, c);
  }
  return c;
}

let _s3dModels = null;
let _s3dModelsPromise = null;
async function ensureS3DModels() {
  if (_s3dModels) return _s3dModels;
  if (!_s3dModelsPromise) {
    _s3dModelsPromise = import('./s3d-models.js?v=20261212aft2').then(m => {
      m.initS3DModels({ three: s3dThree, resolveColor: s3dResolveColor, theme: () => THEME });
      _s3dModels = m;
      return m;
    }).catch(err => { _s3dModelsPromise = null; throw err; });
  }
  return _s3dModelsPromise;
}
function s3dTemplateKey(type, colorHex, lod = 'low') {
  if (_s3dModels) return _s3dModels.s3dTemplateKey(type, colorHex, lod);
  const color = s3dResolveColor(colorHex, THEME.accent) || '#38bdf8';
  const sfx = lod === 'selected' ? '|s' : lod === 'selectedHi' ? '|s2' : lod === 'high' ? '|h' : '';
  if (type === S3D_STATION_TYPE) return `station|${color}${sfx}`;
  if (type === 7 || type === 20) return `paraglider|${color}${sfx}`;
  if (type === 1) return `glider|${color}${sfx}`;
  if (type === 6) return `hangglider|${color}${sfx}`;
  if (type === 3) return `helicopter|${color}${sfx}`;
  if (type === 9) return `jet|${color}${sfx}`;
  if (type === 2 || type === 4 || type === 5 || type === 8) return `powered|${color}${sfx}`;
  if (type === 13) return `drone|${color}${sfx}`;
  return `dart|${color}${sfx}`;
}
function s3dBuildMarkerTemplate(type, colorHex) {
  return _s3dModels ? _s3dModels.s3dBuildMarkerTemplate(type, colorHex) : null;
}
function s3dCreateMarkerInstance(type, colorHex, lod = 'low') {
  return _s3dModels ? _s3dModels.s3dCreateMarkerInstance(type, colorHex, lod) : null;
}
// --- S3D marker models end ---

function s3dDisposeObject(obj) {
  obj.traverse?.(child => {
    if (child.userData?.shared) return;
    child.geometry?.dispose?.();
    if (Array.isArray(child.material)) child.material.forEach(m => m.dispose?.());
    else child.material?.dispose?.();
  });
}

function s3dPointSegmentDistance(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, vz = b.z - a.z;
  const wx = p.x - a.x, wy = p.y - a.y, wz = p.z - a.z;
  const len2 = vx * vx + vy * vy + vz * vz;
  const t = len2 > 0
    ? Math.max(0, Math.min(1, (wx * vx + wy * vy + wz * vz) / len2))
    : 0;
  return Math.hypot(wx - t * vx, wy - t * vy, wz - t * vz);
}

// A smooth curve is only safe while it stays near the fixes it came from.
// Stationary/repeated points and tight reversals can make even a centripetal
// spline loop back through itself, which looks like a knot in 3D.
function s3dCurveDeviationM(curve, vecs, metersPerUnit, limitM = S3D_TRACK_SPLINE_MAX_DEVIATION_M) {
  const THREE = s3dThree();
  if (!THREE || vecs.length < 3 || !curve?.getPoint) return 0;
  const samples = Math.min(1200, Math.max(32, vecs.length * 8));
  const probe = new THREE.Vector3();
  // Segment deltas and squared lengths are constant per segment: precompute
  // them once instead of rebuilding them for every sample (that was S x N
  // redundant vector math per check, run 5x/s per followed track).
  const segCount = vecs.length - 1;
  const sx = new Float64Array(segCount), sy = new Float64Array(segCount), sz = new Float64Array(segCount);
  const slen2 = new Float64Array(segCount);
  for (let j = 0; j < segCount; j++) {
    const a = vecs[j], b = vecs[j + 1];
    const vx = b.x - a.x, vy = b.y - a.y, vz = b.z - a.z;
    sx[j] = vx; sy[j] = vy; sz[j] = vz;
    slen2[j] = vx * vx + vy * vy + vz * vz;
  }
  const scaleOk = Number.isFinite(metersPerUnit) && metersPerUnit > 0;
  const limitU2 = scaleOk ? (limitM / metersPerUnit) ** 2 : Infinity;
  let worst2 = 0;
  for (let i = 0; i <= samples; i++) {
    curve.getPoint(i / samples, probe);
    const px = probe.x, py = probe.y, pz = probe.z;
    let nearest2 = Infinity;
    for (let j = 0; j < segCount; j++) {
      const ax = vecs[j].x, ay = vecs[j].y, az = vecs[j].z;
      const wx = px - ax, wy = py - ay, wz = pz - az;
      const len2 = slen2[j];
      let d2;
      if (len2 > 0) {
        const t = (wx * sx[j] + wy * sy[j] + wz * sz[j]) / len2;
        const tc = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = wx - tc * sx[j], dy = wy - tc * sy[j], dz = wz - tc * sz[j];
        d2 = dx * dx + dy * dy + dz * dz;
      } else {
        d2 = wx * wx + wy * wy + wz * wz;
      }
      if (d2 < nearest2) nearest2 = d2;
      if (nearest2 === 0) break;
    }
    if (!Number.isFinite(nearest2)) continue;
    if (nearest2 > worst2) worst2 = nearest2;
    if (worst2 > limitU2) return Math.sqrt(worst2) * metersPerUnit;
  }
  return Math.sqrt(worst2) * metersPerUnit;
}

// three.js needs a Curve for TubeGeometry. This is the no-overshoot fallback:
// piecewise linear interpolation through the original fixes.
function s3dPolylineCurve(vecs) {
  const THREE = s3dThree();
  const curve = new THREE.Curve();
  curve.points = vecs;
  curve.arcLengthDivisions = Math.max(200, vecs.length * 4);
  curve.getPoint = (t, target = new THREE.Vector3()) => {
    if (!vecs.length) return target.set(0, 0, 0);
    if (vecs.length === 1) return target.copy(vecs[0]);
    const u = Math.max(0, Math.min(1, t)) * (vecs.length - 1);
    const i = Math.min(vecs.length - 2, Math.floor(u));
    return target.copy(vecs[i]).lerp(vecs[i + 1], u - i);
  };
  curve.userData = { linearized: true };
  return curve;
}

// Bounded corner fillet used when a full spline would overshoot the fixes.
// Straight legs are untouched; each usable corner is replaced by a short
// quadratic Bézier clipped to trimMeters and at most a quarter of either leg,
// so the rounded path stays near the original polyline and cannot knot back on
// itself. The default keeps older callers at the relaxed deviation cap.
function s3dRoundedCornerCurve(vecs, metersPerUnit, trimMeters = S3D_TRACK_SPLINE_MAX_DEVIATION_M) {
  const THREE = s3dThree();
  if (!THREE || !vecs || vecs.length < 2) return null;
  const points = [vecs[0].clone()];
  let roundedCorners = 0;
  for (let i = 1; i < vecs.length - 1; i++) {
    const prev = vecs[i - 1], cur = vecs[i], next = vecs[i + 1];
    const inDir = cur.clone().sub(prev);
    const outDir = next.clone().sub(cur);
    const inLen = inDir.length();
    const outLen = outDir.length();
    if (!(inLen > 0) || !(outLen > 0)) { points.push(cur.clone()); continue; }
    inDir.divideScalar(inLen);
    outDir.divideScalar(outLen);
    const theta = Math.acos(Math.max(-1, Math.min(1, inDir.dot(outDir))));
    if (theta < 0.12 || theta > 2.4) { points.push(cur.clone()); continue; }
    const trim = Math.min(trimMeters / metersPerUnit, inLen * 0.25, outLen * 0.25);
    if (!(trim > 0)) { points.push(cur.clone()); continue; }
    const p0 = cur.clone().addScaledVector(inDir, -trim);
    const p2 = cur.clone().addScaledVector(outDir, trim);
    const steps = Math.max(2, Math.min(6, Math.ceil(theta / (Math.PI / 18))));
    for (let s = 0; s <= steps; s++) {
      if (s === 0) { points.push(p0.clone()); continue; }
      const t = s / steps, u = 1 - t;
      points.push(p0.clone().multiplyScalar(u * u)
        .addScaledVector(cur, 2 * u * t)
        .addScaledVector(p2, t * t));
    }
    roundedCorners++;
  }
  points.push(vecs[vecs.length - 1].clone());
  const curve = s3dPolylineCurve(points);
  curve.userData = { rounded: true, roundedCorners, trimMeters };
  return curve;
}

function s3dCurveFromPoints(points) {
  const THREE = s3dThree();
  if (!THREE || !window.maplibregl?.MercatorCoordinate) return null;
  const valid = s3dSimplifyPoints(fillTrackAltitudes(points), 600);
  if (valid.length < 2) return null;
  const rawVecs = valid.map(p => {
    const elevation = s3dRenderAltitude(p[1], p[0], p[2]);
    const mc = maplibregl.MercatorCoordinate.fromLngLat([p[1], p[0]], elevation);
    return new THREE.Vector3(mc.x, mc.y, mc.z);
  });
  // Drop exact consecutive duplicates (stationary ground fixes render to the
  // same lat/lon + ground+clearance altitude). A zero-length first segment
  // gives TubeGeometry a zero first tangent, and three's Frenet propagation
  // then keeps every frame zero — the tube collapses onto its centreline and
  // rasterises nothing, even though the geometry is finite and in-scene.
  let vecs = rawVecs.filter((v, i) => i === 0 || v.distanceToSquared(rawVecs[i - 1]) > 0);
  if (vecs.length < 2) return null;
  const ref = maplibregl.MercatorCoordinate.fromLngLat([valid[0][1], valid[0][0]]);
  const unitsPerMeter = ref.meterInMercatorCoordinateUnits?.();
  // The simplified fixes are needed again by the caller for vario colours:
  // hand them back on the curve instead of running Douglas-Peucker twice.
  const keepValid = curve => { if (curve) curve.__validPoints = valid; return curve; };
  if (!Number.isFinite(unitsPerMeter) || unitsPerMeter <= 0) {
    return keepValid(new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.5));
  }
  const mPerUnit = 1 / unitsPerMeter;
  const smooth = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.5);
  const deviationM = s3dCurveDeviationM(smooth, vecs, mPerUnit);
  if (deviationM <= S3D_TRACK_SPLINE_MAX_DEVIATION_M) return keepValid(smooth);
  const trimMeters = trackCornerTrimMeters(valid[0][0], map3d?.getZoom?.());
  const rounded = s3dRoundedCornerCurve(vecs, 1 / unitsPerMeter, trimMeters);
  if (rounded) {
    const roundedBudgetM = Math.max(S3D_TRACK_SPLINE_MAX_DEVIATION_M, trimMeters);
    const roundedDeviationM = s3dCurveDeviationM(rounded, vecs, 1 / unitsPerMeter, roundedBudgetM);
    if (roundedDeviationM <= roundedBudgetM) {
      rounded.userData.roundedFromDeviationM = deviationM;
      rounded.userData.roundedDeviationM = roundedDeviationM;
      rounded.userData.roundedBudgetM = roundedBudgetM;
      return keepValid(rounded);
    }
  }
  const linear = s3dPolylineCurve(vecs);
  linear.userData.linearizedFromDeviationM = deviationM;
  return keepValid(linear);
}

function s3dCurvePoints(points) {
  const curve = s3dCurveFromPoints(points);
  if (!curve) return null;
  return curve.getPoints(Math.min(420, Math.max(2, curve.points.length * 2)));
}

function s3dLineRadius(points, widthPx) {
  const valid = (points || []).find(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (!valid || !window.maplibregl?.MercatorCoordinate || !map3d) return 0;
  const mc = maplibregl.MercatorCoordinate.fromLngLat([valid[1], valid[0]]);
  const metersPerPixel = 40075016.686 * Math.cos(valid[0] * Math.PI / 180) /
    (512 * Math.pow(2, map3d.getZoom()));
  return mc.meterInMercatorCoordinateUnits() * metersPerPixel * (widthPx || S3D_TRACK_PX) / 2;
}

// TubeGeometry bakes its radius into world-space vertices, which would make a
// line look thicker as the map zooms in. Keep the path fixed and rescale only
// the offset of each ring vertex from its centre point as the zoom changes.
function s3dResizeThreeLines(zoom) {
  if (!s3dArrowLayer || !Number.isFinite(zoom)) return;
  // Rebuilt tubes already bake in the current zoom. Skip the per-ring rescan
  // unless the camera zoom actually changed since the last resize.
  if (s3dArrowLayer.lastLineZoom === zoom) return;
  s3dArrowLayer.lastLineZoom = zoom;
  const rescaleTube = (tube) => {
      const info = tube.userData.lineGeom;
      if (!info) return;
      const radius = info.baseRadius * Math.pow(2, info.baseZoom - zoom);
      if (!(radius > 0) || Math.abs(radius - info.currentRadius) / info.currentRadius < 1e-4) return;
      const ratio = radius / info.baseRadius;
      const pos = tube.geometry.attributes.position.array;
      const base = info.basePositions;
      const centers = info.centers;
      const stride = info.ringStride;
      for (let ring = 0; ring < centers.length / 3; ring++) {
        const cx = centers[ring * 3], cy = centers[ring * 3 + 1], cz = centers[ring * 3 + 2];
        for (let k = 0; k < stride; k += 3) {
          const idx = ring * stride + k;
          pos[idx] = cx + (base[idx] - cx) * ratio;
          pos[idx + 1] = cy + (base[idx + 1] - cy) * ratio;
          pos[idx + 2] = cz + (base[idx + 2] - cz) * ratio;
        }
      }
      tube.geometry.attributes.position.needsUpdate = true;
      info.currentRadius = radius;
  };
  for (const group of Object.values(s3dArrowLayer.lines || {})) {
    for (const tube of group.children || []) rescaleTube(tube);
  }
  // Volume base tubes (task cylinders + airspace) get the same constant
  // screen-width treatment; they carry lineGeom info like track tubes.
  for (const root of [s3dArrowLayer.taskGroup, s3dArrowLayer.airspaceGroup]) {
    if (!root) continue;
    const walk = (o) => {
      if (o?.isMesh && o.userData?.lineGeom) rescaleTube(o);
      for (const c of o?.children || []) walk(c);
    };
    walk(root);
  }
}

// --- Solar lighting --------------------------------------------------------
// Solar azimuth/elevation (radians; azimuth from north, clockwise) for a UTC
// timestamp. Compact NOAA-style approximation — well under a degree of error,
// which is all lighting needs. Elevation can be negative (night).
const S3D_RAD = Math.PI / 180;
function s3dSolarAzEl(latDeg, lonDeg, timeMs) {
  const jd = timeMs / 86400000 + 2440587.5 - 2451545.0; // days since J2000
  const meanLon = (280.460 + 0.9856474 * jd) % 360;
  const meanAnom = ((357.528 + 0.9856003 * jd) % 360) * S3D_RAD;
  const eclLon = (meanLon + 1.915 * Math.sin(meanAnom) + 0.020 * Math.sin(2 * meanAnom)) * S3D_RAD;
  const obliq = (23.439 - 0.0000004 * jd) * S3D_RAD;
  const decl = Math.asin(Math.sin(obliq) * Math.sin(eclLon));
  const ra = Math.atan2(Math.cos(obliq) * Math.sin(eclLon), Math.cos(eclLon));
  const ha = ((280.46061837 + 360.985647366 * jd) % 360) * S3D_RAD + lonDeg * S3D_RAD - ra;
  const lat = latDeg * S3D_RAD;
  const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  const el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) + Math.PI;
  return { az: (az + 2 * Math.PI) % (2 * Math.PI), el, ha };
}

// Paint the sky equirect so it matches this scene's axes. The env texture is
// sampled with three.js's Y-up convention while the marker scene is Z-up
// (+x east, +y south, +z up): a canvas column maps to atan2(dir.z, dir.x) and
// a row to asin(dir.y). Painting per pixel keeps the horizon at the real
// horizon and the sun disc exactly where the directional light points.
function s3dPaintSkyEnv(layer, sunAz, sunEl, dayF) {
  const { canvas, ctx } = layer._sky;
  const W = canvas.width, H = canvas.height;
  const img = ctx.createImageData(W, H);
  const data = img.data;
  const sunX = Math.cos(sunEl) * Math.sin(sunAz);
  const sunY = -Math.cos(sunEl) * Math.cos(sunAz); // scene +y is south
  const sunZ = Math.sin(sunEl);
  const mix = (a, b, t) => a + (b - a) * t;
  for (let py = 0; py < H; py++) {
    const dirY = Math.sin(((py + 0.5) / H - 0.5) * Math.PI);
    const cosP = Math.sqrt(Math.max(0, 1 - dirY * dirY));
    for (let px = 0; px < W; px++) {
      const long = ((px + 0.5) / W - 0.5) * Math.PI * 2;
      // Three.js samples this texture with u = atan2(dir.z, dir.x), so the
      // column angle maps to (dx, dz) = (cos long, sin long) - NOT the reverse.
      // Getting this backwards mirrors the whole env in elevation: up-facing
      // surfaces would sample the horizon band and the sun disc would reflect
      // from the wrong sky position.
      const dx = Math.cos(long) * cosP;
      const dz = Math.sin(long) * cosP;
      const elD = Math.asin(Math.max(-1, Math.min(1, dz))) / S3D_RAD;
      let r, g, b;
      if (elD >= 0) {
        const k = Math.pow(Math.min(1, elD / 60), 0.65); // horizon -> zenith
        r = mix(0xdc, 0x8f, k); g = mix(0xea, 0xc7, k); b = mix(0xf7, 0xff, k);
      } else {
        const k = Math.min(1, -elD / 20); // ground haze -> dark ground
        r = mix(0x7b, 0x1a, k); g = mix(0x8b, 0x22, k); b = mix(0x99, 0x2a, k);
      }
      // Night falls toward dark navy.
      r = mix(0x10, r, dayF); g = mix(0x16, g, dayF); b = mix(0x28, b, dayF);
      // Sun disc + soft halo, matched to the directional light direction.
      const cosSun = dx * sunX + dirY * sunY + dz * sunZ;
      const sunAng = Math.acos(Math.max(-1, Math.min(1, cosSun)));
      if (sunAng < 3.5 * S3D_RAD) {
        const core = Math.max(0, 1 - sunAng / (3.5 * S3D_RAD));
        r = mix(r, 255, core); g = mix(g, 250, core); b = mix(b, 230, core);
      } else if (sunAng < 9 * S3D_RAD && elD > -6) {
        const halo = (1 - (sunAng - 3.5 * S3D_RAD) / (5.5 * S3D_RAD)) * 0.5 * dayF;
        r = mix(r, 255, halo); g = mix(g, 244, halo); b = mix(b, 214, halo);
      }
      const idx = (py * W + px) * 4;
      data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// "Summer afternoon everywhere": the sun is pinned off the meridian —
// southwest (northern hemisphere) or northwest (southern) — at a high
// elevation, so the fuselage's east/west-facing sides receive real direct
// light. A meridian noon sun travels along the fuselage axis and leaves the
// tube's sides nearly unlit (NdotL ≈ 0), which read as a dark grey cylinder.
// The sky env repaint only reruns when the quantized signature changes, which
// for a fixed sun is once per session.
function s3dUpdateSceneSun(layer, latDeg) {
  if (!layer?._sun || !layer._sky) return;
  const el = 58 * S3D_RAD;
  const az = (latDeg >= 0 ? 220 : 320) * S3D_RAD;
  const ce = Math.cos(el);
  // Scene frame: +x east, +y south (MapLibre mercator y grows southward), +z up.
  layer._sun.position.set(ce * Math.sin(az), -ce * Math.cos(az), Math.sin(el)).multiplyScalar(10);
  layer._sun.intensity = 2.6;
  layer._hemi.intensity = 0.55;
  const sig = `${Math.round(az / S3D_RAD / 3)}|${Math.round(elDeg / 3)}|${Math.round(dayF * 10)}`;
  if (sig === layer._skySig) return;
  layer._skySig = sig;
  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  if (now - (layer._skyRegenAt || 0) < 2000) return;
  layer._skyRegenAt = now;
  try {
    s3dPaintSkyEnv(layer, az, el, dayF);
    const THREE = s3dThree();
    const tex = new THREE.CanvasTexture(layer._sky.canvas);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    const previous = layer.scene.environment;
    layer.scene.environment = layer._pmrem.fromEquirectangular(tex).texture;
    tex.dispose();
    previous?.dispose?.();
  } catch (_) {}
}

// 3D frame-rate readout for the instrument HUD. Counts real custom-layer
// renders (after the paused/bulk/matrix early returns) over active windows
// only: a >1 s gap between frames resets the window, and the readout decays
// back to '--' when rendering stops instead of freezing at a stale average
// that spans idle time. The HUD row is the only consumer.
let s3dFpsFrames = 0;
let s3dFpsAtMs = 0;
let s3dFpsLastMs = 0;
let s3dFpsDecayTimer = null;
let s3dLastFps = null; // last measured 3D render rate, for diagnostics
// Render-frame cost split for diagnostics (Dec 19 2026: ~10Hz frame ceiling
// on both iPhone and Android despite cheap replay-tick JS): Three-layer
// render() JS duration, the DOM-marker-sync portion inside it, the gap
// between layer renders (MapLibre-side work + GPU execution), and the last
// frame's draw calls/triangles. Frame period ≈ layerJs + gap + replay tick;
// a large gap with small layerJs points at MapLibre internals/GPU, a large
// layerJs (or dom share) points at our per-frame JS.
let s3dRenderJsEmaMs = 0, s3dRenderDomEmaMs = 0, s3dRenderGapEmaMs = 0, s3dRenderLastEndMs = 0;
let s3dRenderCalls = 0, s3dRenderTris = 0;
function s3dNoteRenderTiming(totalMs, domMs, renderer) {
  s3dRenderJsEmaMs = s3dRenderJsEmaMs ? s3dRenderJsEmaMs * 0.9 + totalMs * 0.1 : totalMs;
  s3dRenderDomEmaMs = s3dRenderDomEmaMs ? s3dRenderDomEmaMs * 0.9 + domMs * 0.1 : domMs;
  s3dRenderLastEndMs = performance.now();
  try {
    const info = renderer?.info?.render;
    if (info) { s3dRenderCalls = info.calls || 0; s3dRenderTris = info.triangles || 0; }
  } catch (_) {}
}
function s3dSetFpsDisplay(txt) {
  const el = document.getElementById('hudFps');
  if (el && el.textContent !== txt) el.textContent = txt;
}
function s3dCountFrame() {
  const now = performance.now();
  if (s3dFpsLastMs && now - s3dFpsLastMs > 1000) {
    s3dFpsFrames = 0;
    s3dFpsAtMs = now;
    s3dSetFpsDisplay('--');
  }
  s3dFpsLastMs = now;
  if (!s3dFpsDecayTimer) {
    const checkDecay = () => {
      if (performance.now() - s3dFpsLastMs > 1000) {
        s3dFpsDecayTimer = null;
        s3dFpsFrames = 0;
        s3dFpsAtMs = 0;
        s3dSetFpsDisplay('--');
      } else {
        s3dFpsDecayTimer = setTimeout(checkDecay, 500);
      }
    };
    s3dFpsDecayTimer = setTimeout(checkDecay, 500);
  }
  s3dFpsFrames++;
  if (!s3dFpsAtMs) { s3dFpsAtMs = now; return; }
  const elapsedMs = now - s3dFpsAtMs;
  if (elapsedMs < 500) return;
  const fps = s3dFpsFrames * 1000 / elapsedMs;
  s3dLastFps = fps;
  s3dFpsFrames = 0;
  s3dFpsAtMs = now;
  s3dSetFpsDisplay(fps >= 10 ? String(Math.round(fps)) : fps.toFixed(1));
}

function s3dCreateArrowLayer() {
  const THREE = s3dThree();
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
    id: S3D_ARROWHEADS,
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
        s3dPaintSkyEnv(this, Math.PI * 0.75, 40 * S3D_RAD, 1);
        const tex = new THREE.CanvasTexture(sky);
        tex.mapping = THREE.EquirectangularReflectionMapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        this.scene.environment = this._pmrem.fromEquirectangular(tex).texture;
        tex.dispose();
      } catch (_) {}
    },
    render(gl, args) {
      if (map3dPaused) return;
      // Clustered bulk and full 3D markers are mutually exclusive; never render both.
      if (s3dBulkZoomActive()) {
        // In bulk mode only priority markers exist as full DOM/WebGL markers.
        // Render their models (e.g. the selected sailplane) instead of hiding
        // everything; the rest of the fleet stays in the clustered source.
        const hasPriority = [...map3dDomMarkers.values()].some(it =>
          it.el && (it.el.classList.contains('selected') ||
            it.el.classList.contains('focused') ||
            it.el.classList.contains('starred') ||
            isEmergency(it.popupData || {})));
        if (!hasPriority) {
          for (const m of this.models.values()) m.visible = false;
          s3dUpdateDomMarkerPositions();
          return;
        }
      }

      const matrix = args?.defaultProjectionData?.mainMatrix;
      if (!matrix || !this.renderer || !this.scene || !map3dDomMarkers) return;
      const _rtNow = performance.now();
      if (s3dRenderLastEndMs) {
        const _gap = _rtNow - s3dRenderLastEndMs;
        s3dRenderGapEmaMs = s3dRenderGapEmaMs ? s3dRenderGapEmaMs * 0.9 + _gap * 0.1 : _gap;
      }
      const _rt0 = _rtNow;
      let _rtDomMs = 0;
      s3dCountFrame();
      // Solar-real lighting rig: the fixed "summer afternoon" sun (see
      // s3dUpdateSceneSun). Trig per frame is trivial; the env repaint inside
      // is throttled by a quantized signature.
      try {
        s3dUpdateSceneSun(this, this.map.getCenter().lat);
      } catch (_) {}
      s3dResizeThreeLines(this.map.getZoom());
      const seen = this._seenKeys;
      seen.clear();
      // One frame token for every marker projected by this WebGL render, so the
      // DOM marker pass can reuse the exact same screen points.
      const projectionFrame = ++s3dProjectionFrame;
      // Canvas size is read once per WebGL frame; every marker projection and
      // DOM-position pass below reuses it instead of forcing layout per marker.
      s3dInvalidateViewportSize();
      s3dViewportSize();
      setMainMatrix(matrix);

      // Render identical 3D WebGL models in both 3D terrain and globe modes.
      for (const [key, item] of map3dDomMarkers.entries()) {
        if (!Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
        seen.add(key);
        let rLon = item.lon, rLat = item.lat, rAlt = item.alt;
        const smooth = isFollowedLiveMarker(item) ? liveFollowSmooth : null;
        const replaySmooth = (replayActive && replayFollowAddress && (key === `rfocus:active` || key === `rpts:${replayFollowAddress}`))
          ? (window.__replayCourseSmooth ||= {}) : null;
        {
          const pos = s3dEffectiveMarkerPos(item);
          if (Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
            rLat = pos.lat; rLon = pos.lon; if (pos.alt != null) rAlt = pos.alt;
          }
        }
        // At close zoom the marker model is large in world units. Lift moving
        // aircraft a little further above the terrain so low-altitude gliders
        // do not clip into hillsides. Stationary/landed aircraft must stay on
        // the ground instead of floating above it. The DOM overlay projects
        // through s3dMarkerClearanceForItem() so both agree on the altitude.
        const markerClearance = s3dMarkerClearanceForItem(item);
        const elevation = autoGlobeActive ? 0 : s3dRenderAltitude(rLon, rLat, rAlt, markerClearance, s3dFpvLiftSkip(item));
        let projectedPt = null;
        if (autoGlobeActive) {
          projectedPt = map3d.project?.([rLon, rLat]);
          if (projectedPt && Number.isFinite(projectedPt.x) && Number.isFinite(projectedPt.y) && s3dGlobePointOnFront(rLon, rLat, projectedPt)) {
            s3dSetCachedScreenProjection(item, projectedPt, null, projectionFrame);
          } else {
            projectedPt = null;
            item.s3dProjFrame = -1;
            item.s3dProjX = undefined;
            item.s3dProjY = undefined;
          }
        } else if (matrix) {
          const pt = s3dProjectMercatorWithMatrix(
            s3dMercatorX(rLon), s3dMercatorY(rLat), elevation * s3dMercatorUnit(rLat), matrix);
          if (pt) {
            projectedPt = pt;
            s3dSetCachedScreenProjection(item, pt, matrix, projectionFrame);
          }
        }
        // Reuses the cached point above; falls back to its own projection if
        // the WebGL projection matrix is unavailable on this frame. The DOM
        // pass reads s3dEffectiveMarkerPos() itself, so the model and its
        // halo/label/HUD always come from one position source.
        { const _domT0 = performance.now(); s3dUpdateDomMarkerPosition(item); _rtDomMs += performance.now() - _domT0; }
        // Refreshed once per marker upsert, not once per render frame.
        const type = item.s3dType || getResolvedType(item.popupData || {});
        let color = item.s3dColor || s3dResolveColor(s3dMarkerColor(item), THEME.accent);
        const zoomNow = Number(this.map.getZoom()) || 14;
        const liveAddr = key.startsWith('live:') ? canonicalAddress(key.slice(5)) : null;
        const emphasized = !!item.el?.classList?.contains('selected') ||
          !!item.el?.classList?.contains('focused') ||
          (liveAddr && (selectedTracks.has(liveAddr) ||
            buddies.has(liveAddr) ||
            pinnedAircraft.has(liveAddr) ||
            followedAddress === liveAddr ||
            isLiveHudActive(liveAddr)));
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
        if (trackDotType && emphasized && liveAddr && !isEmergency(item.popupData || {})) {
          const track = selectedTracks.get(liveAddr) || buddies.get(liveAddr);
          if (track && track.color) color = s3dResolveColor(track.color, color);
        }
        // Gate: unselected aircraft get no WebGL model below the zoom gate,
        // and stationary (landed) aircraft get none at any zoom — the DOM
        // vector icon replaces the model in both cases, so a wide view or a
        // full ground lineup never builds or draws 3D meshes. Ground stations
        // are landmarks and stay modeled; emphasized aircraft are never gated.
        const gSpeed = Number(item.popupData?.speed);
        const gSeenMs = displaySeenMs(item.popupData || {});
        const gAgeM = gSeenMs > 0 ? serverNow() - gSeenMs : NaN;
        const gStale = Number.isFinite(gAgeM) && gAgeM > liveSeenDotFreshMs(item.popupData || {});
        // Parked Airtribune trackers go quiet for minutes: a stale fix must
        // not resurrect the model for a pilot the device itself reports as
        // landed (FNT79), so device-landed counts even when stale (slow
        // reported speed in the same packet still required).
        const gDeviceLanded = gStale && Number.isFinite(gSpeed) && gSpeed < 5 && getDisplayStatus(item.popupData || {}) === 'Landed well';
        // A single sub-5 km/h fix is NOT landed: ground speed is airspeed ±
        // wind, and circling in a thermal (or flying upwind) dips under it
        // while clearly airborne. Use the same history-based inference as the
        // 2D icons (sustained low speed + AGL evidence) and veto with a known
        // high AGL, so only genuinely parked aircraft lose their model.
        const gAgl = rawAglFor(item.popupData || {});
        const gInferredStationary = (!gStale && Number.isFinite(gSpeed) && gSpeed < 5)
          ? inferActivityFor(item.popupData || {}) === 'Stationary'
          : false;
        const gLanded = gDeviceLanded || (gInferredStationary && !(Number.isFinite(gAgl) && gAgl > 40));
        const isRetrieveMarker = !!(item?.popupData?.address && typeof compIsRetrieve === 'function' && compIsRetrieve(item.popupData.address));
        // Car markers (inferred Driving / device Vehicle) and walking markers
        // (FANET/inferred Walking) are DOM markers by design: the van/walker
        // SVG is the 3D marker, so the aircraft model must never cover it -
        // emphasized or not. Retrieve markers stay DOM-only too.
        const isCarMarker = !!item._isCarMarker;
        const isWalkingMarker = !!item._isWalkingMarker;
        const gated = isRetrieveMarker || isCarMarker || isWalkingMarker ||
          (!emphasized && type !== S3D_STATION_TYPE &&
            (zoomNow < S3D_MODEL_ZOOM_GATE || gLanded));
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
              (emphasized ? 1 : S3D_UNSELECTED_MARKER_SCALE) * s3dMarkerSizeFactor();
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
        const templateKey = s3dTemplateKey(type, color, lod);
        let model = this.models.get(key);
        if (!model || model.userData.templateKey !== templateKey) {
          if (model) { this.scene.remove(model); s3dDisposeObject(model); }
          model = s3dCreateMarkerInstance(type, color, lod);
          if (!model && lod !== 'low') model = s3dCreateMarkerInstance(type, color, 'low');
          if (!model) continue;
          this.models.set(key, model);
          this.scene.add(model);
          // Fresh children: force the panel-line visibility decision to re-run.
          item._s3dLinesHidden = null;
        }
        model.visible = true;
        if (item.el) item.el.classList.add('s3d-model-visible');
        const fpvHide = (replayActive && replayFpvActive && key === 'rfocus:active') ||
          (!replayActive && followFpvActive && followedAddress && key === `live:${followedAddress}`);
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
        const mcX = s3dMercatorX(rLon), mcY = s3dMercatorY(rLat);
        // Convert the model to a fixed on-screen size at every zoom. The
        // template's bounding size and per-model pixel size keep each marker
        // consistent while its origin stays at lat/lon/alt.
        const metersPerPixel = 40075016.686 * Math.cos(rLat * Math.PI / 180) /
          (512 * Math.pow(2, this.map.getZoom()));
        const unit = s3dMercatorUnit(rLat);
        const mcZ = elevation * unit;
        const baseMarkerPx = model.userData.markerPx ?? S3D_ARROW_PX;
        // Keep the model readable without letting it dominate: modest zoom
        // scaling plus a slight boost for the selected/followed aircraft.
        const zoomScale = Math.max(0.62, Math.min(1.12, 0.72 + (zoomNow - 10) * 0.055));
        const nowS = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        // Unselected traffic eases to 90% of the selected marker size; the
        // eased scale also gives a smooth grow/shrink on selection changes.
        // Ground stations are not aircraft and keep their full marker.
        const unselectedScale = type === S3D_STATION_TYPE ? 1 : S3D_UNSELECTED_MARKER_SCALE;
        const sizeFactor = type === S3D_STATION_TYPE ? 1 : s3dMarkerSizeFactor();
        const targetSel = emphasized ? S3D_SELECTED_MARKER_SCALE : unselectedScale;
        if (!Number.isFinite(item._sizeScale)) item._sizeScale = targetSel;
        else {
          const dtS = Math.max(0.016, Math.min(0.2, (nowS - (item._sizeAt || nowS)) / 1000));
          item._sizeScale += (targetSel - item._sizeScale) * (1 - Math.exp(-dtS / 0.12));
        }
        item._sizeAt = nowS;
        const modelSeenMs = displaySeenMs(item.popupData || {});
        const ageM = modelSeenMs > 0 ? serverNow() - modelSeenMs : NaN;
        const staleModel = Number.isFinite(ageM) && ageM > liveSeenDotFreshMs(item.popupData || {});
        const speedModel = Number(item.popupData?.speed);
        // Landed/stationary aircraft are drawn at half size in 3D so they do not
        // read as airborne traffic; ground stations keep their full marker.
        const landedModel = type !== S3D_STATION_TYPE && !staleModel &&
          Number.isFinite(speedModel) && speedModel < 5;
        const landedScale = landedModel ? 0.5 : 1;
        const dimModel = staleModel ? 0.78 : 1;
        // Both branches share the fleet zoomScale; emphasized keeps a constant
        // 1.34x ratio vs unselected (1.206 vs 0.9 eased scales) at every zoom.
        // Emphasized sizing uses the type base px (the selectedHi template's
        // hardcoded 72 would shrink sailplanes); stations keep template sizing.
        const emphBasePx = type === S3D_STATION_TYPE ? baseMarkerPx
          : type === 1 ? S3D_GLIDER_PX
          : type === 6 ? S3D_HANG_GLIDER_PX
          : (type === 7 || type === 20) ? S3D_PARAGLIDER_PX
          : type === 3 ? S3D_HELICOPTER_PX
          : type === 9 ? S3D_JET_PX
          : (type === 2 || type === 5 || type === 8) ? S3D_POWERED_PX
          : type === 13 ? S3D_DRONE_PX : S3D_ARROW_PX;
        let markerPx = emphasized
          ? emphBasePx * zoomScale * item._sizeScale * landedScale
          : baseMarkerPx * zoomScale * item._sizeScale * dimModel * landedScale;
        markerPx *= sizeFactor;
        // True scale: physical size only (template span -> typical real span),
        // bypassing emphasis/landed/stale size modifiers. Stations exempt;
        // bulk-clustered aircraft use native dots, not models, so exempt too.
        if (s3dTrueScaleEnabled && type !== S3D_STATION_TYPE) {
          // Fall back to type-derived span/modelId if the cached s3d-models
          // module predates spanX/modelId (stale SW pair) so true scale
          // still applies instead of silently skipping.
          const spanX = Number(model.userData.spanX) || Number(model.userData.modelSize);
          const fallbackId = type === 1 ? 'glider' : type === 6 ? 'hangglider'
            : (type === 7 || type === 20) ? 'paraglider' : type === 3 ? 'helicopter'
            : type === 9 ? 'jet' : (type === 2 || type === 5 || type === 8) ? 'powered'
            : type === 13 ? 'drone' : null;
          const realSpan = S3D_TRUE_SPAN_M[model.userData.modelId || fallbackId];
          if (Number.isFinite(spanX) && spanX > 0 && Number.isFinite(realSpan) && metersPerPixel > 0) {
            markerPx = realSpan / metersPerPixel;
          }
        }
        // The DOM halo/label follow the same half-size state and scale ratio.
        // CSS scales from --marker-scale so a routine style refresh cannot undo it.
        const domScale = landedScale * (emphasized ? S3D_SELECTED_MARKER_SCALE : unselectedScale) * sizeFactor;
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
        const hidePanelLines = markerPx >= S3D_PANEL_LINE_MAX_PX;
        const hideSuspensionLines = markerPx < S3D_PG_LINES_MIN_PX;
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
        if (smoothCourse == null && !replayActive && typeof item.key === 'string' && item.key.startsWith('live:')) {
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
        const replayTimeScale = (replayActive && Number.isFinite(replaySpeed())) ? Math.max(1, replaySpeed()) : 1;
        const dtAttEff = dtAtt * replayTimeScale;
        let pitchTarget = 0;
        if (Number.isFinite(climbMs) && Number.isFinite(speedMs)) {
          pitchTarget = Math.max(-0.22, Math.min(0.22, Math.atan2(climbMs, speedMs)));
        }
        const BANK_WINDOW_MS = 6000;
        const bankStamp = replayActive ? replayTsMs : nowA;
        let rateTrackDegS = 0;
        if (Number.isFinite(course) && Number.isFinite(bankStamp)) {
          const gapWallMs = Number.isFinite(item._bankSampleAt) ? nowA - item._bankSampleAt : Infinity;
          let resetBank = !Array.isArray(item._bankHist) || !item._bankHist.length || !Number.isFinite(item._bankSampleCourse) || gapWallMs > 1500;
          if (!resetBank && replayActive && Number.isFinite(item._bankSampleStamp)) {
            const expected = replayRafId !== null ? gapWallMs * replaySpeed() * replayDirection : 0;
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
        const bankCap = s3dBankCapRad(type);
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
        if (!autoGlobeActive) {
          s3dUpdateHaloScale(item, projectedPt, elevation, matrix, mcX, mcY, mcZ, metersPerPixel, unit, markerPx);
        }
      }
      for (const [key, model] of this.models) {
        if (seen.has(key)) continue;
        this.scene.remove(model);
        s3dDisposeObject(model);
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
      s3dNoteRenderTiming(performance.now() - _rt0, _rtDomMs, this.renderer);
    },
    onRemove() {
      // setStyle({ diff: false }) tears this layer down and recreates it. The
      // tube geometries/materials live in the line groups, not in models, so
      // they must be disposed here or every style swap leaks GPU memory.
      for (const group of Object.values(this.lines || {})) {
        s3dDisposeObject(group);
        group.clear?.();
      }
      if (this.airspaceGroup) { s3dDisposeObject(this.airspaceGroup); this.airspaceGroup.clear?.(); }
      if (this.taskGroup) { s3dDisposeObject(this.taskGroup); this.taskGroup.clear?.(); }
      for (const model of this.models.values()) s3dDisposeObject(model);
      this.models.clear();
      this.scene?.clear?.();
      this.renderer?.dispose();
    }
  };
}

// One colour per fix, using the same climb buckets as the flat 2D track.
function s3dVarioTrackColors(points, fallbackColor) {
  const n = points?.length || 0;
  const colors = new Array(n).fill(fallbackColor);
  if (!varioTrackMode || n < 2) return colors;
  for (let i = 1; i < n; i++) {
    const p0 = points[i - 1], p1 = points[i];
    const t0 = Number(p0[3]), t1 = Number(p1[3]);
    const dt = t1 - t0;
    const climb = (Number.isFinite(p0[2]) && Number.isFinite(p1[2]) &&
      Number.isFinite(t0) && Number.isFinite(t1) && dt > 0 && dt < 300)
      ? (p1[2] - p0[2]) / dt : null;
    colors[i] = varioColor(climb);
  }
  colors[0] = colors[1];
  return colors;
}

// Vario colours resolve to a handful of CSS values. Cache their linear RGB
// once instead of allocating a THREE.Color per fix pair on every rebuild.
const s3dVarioRgbCache = new Map();
function s3dVarioRgb(THREE, value, fallback) {
  const raw = s3dResolveColor(value, fallback);
  let rgb = s3dVarioRgbCache.get(raw);
  if (!rgb) {
    const c = new THREE.Color(raw);
    rgb = [c.r, c.g, c.b];
    s3dVarioRgbCache.set(raw, rgb);
  }
  return rgb;
}

function s3dApplyVarioVertexColors(geom, curve, steps, colors, fallbackColor, THREE) {
  if (!varioTrackMode || !colors || colors.length < 2) return false;
  const radial = geom.parameters?.radialSegments ?? 5;
  const count = geom.attributes.position.count;
  const expected = (steps + 1) * (radial + 1);
  if (count !== expected) return false;
  const palette = colors.map(c => s3dVarioRgb(THREE, c, fallbackColor));
  const attr = new Float32Array(count * 3);
  for (let i = 0; i <= steps; i++) {
    const f = (i / steps) * (colors.length - 1);
    const a = Math.min(colors.length - 1, Math.floor(f));
    const b = Math.min(colors.length - 1, a + 1);
    const ca = palette[a], cb = palette[b];
    const mix = f - a;
    const r = ca[0] + (cb[0] - ca[0]) * mix;
    const g = ca[1] + (cb[1] - ca[1]) * mix;
    const bl = ca[2] + (cb[2] - ca[2]) * mix;
    for (let j = 0; j <= radial; j++) {
      const k = (i * (radial + 1) + j) * 3;
      attr[k] = r;
      attr[k + 1] = g;
      attr[k + 2] = bl;
    }
  }
  geom.setAttribute('color', new THREE.BufferAttribute(attr, 3));
  return true;
}

// Geometry only depends on the sampled (simplified) fixes, so hash just those.
// Sampling keeps the signature O(600) instead of O(n) per sync; live head
// updates call this ~15 Hz. Collisions are acceptable because the segment key
// and style are mixed in as well.
function s3dHashTrackPoints(points) {
  const n = points?.length || 0;
  if (!n) return 0;
  const step = Math.max(1, Math.ceil(n / 600));
  let h = 2166136261;
  const feed = p => {
    if (!Array.isArray(p)) return;
    h = Math.imul(h ^ ((Number(p[0]) * 1e6) | 0), 16777619) >>> 0;
    h = Math.imul(h ^ ((Number(p[1]) * 1e6) | 0), 16777619) >>> 0;
    h = Math.imul(h ^ ((Number(p[2]) * 10) | 0), 16777619) >>> 0;
    h = Math.imul(h ^ ((Number(p[3]) | 0)), 16777619) >>> 0;
  };
  for (let i = 0; i < n; i += step) feed(points[i]);
  feed(points[n - 1]);
  return h >>> 0;
}

function s3dThreeSegmentSignature(seg) {
  // Zoom is handled by s3dResizeThreeLines(); including it here only forced
  // full tube rebuilds while zooming.
  const points = seg?.points;
  const color = s3dResolveColor(seg?.color, THEME.accent);
  const width = seg?.widthPx ?? S3D_TRACK_PX;
  const opacity = seg?.opacity ?? 0.95;
  let hash = 2166136261;
  const key = String(seg?.key ?? '');
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619) >>> 0;
  }
  // s3dTerrainVersion deliberately excluded (Dec 12 2026): including it made
  // every DEM burst during zoom/rotate dispose+rebuild every tube, so tracks
  // flickered/vanished while tiles streamed at the new angle. DEM lift
  // refreshes on the next points/style rebuild (live appends rebuild often).
  const styleKey = `${points?.length || 0}|${color}|${width}|${opacity}|${varioTrackMode ? 1 : 0}|${s3dTerrainZoomBucket()}|${s3dMarkerSizeFactor()}|${s3dTrueScaleEnabled ? 1 : 0}`;
  for (let i = 0; i < styleKey.length; i++) {
    hash = Math.imul(hash ^ styleKey.charCodeAt(i), 16777619) >>> 0;
  }
  hash = Math.imul(hash ^ s3dHashTrackPoints(points), 16777619) >>> 0;
  return hash.toString(36);
}

function s3dReplaceThreeLines(group, segments) {
  const THREE = s3dThree();
  if (!group || !THREE || map3dPaused) return;
  const lineOrder = s3dArrowLayer?.lines?.tracks === group ? -3
    : s3dArrowLayer?.lines?.replay === group ? -2 : -1;
  const cache = group.userData.tubeCache || (group.userData.tubeCache = new Map());
  const desired = (segments || []).map(seg => ({
    seg, sig: s3dThreeSegmentSignature(seg)
  }));
  const wanted = new Set(desired.map(d => d.sig));
  for (const [sig, tube] of cache) {
    if (wanted.has(sig)) continue;
    group.remove(tube);
    s3dDisposeObject(tube);
    cache.delete(sig);
  }
  for (const { seg, sig } of desired) {
    if (cache.has(sig)) continue;
    const curve = s3dCurveFromPoints(seg.points);
    if (!curve) continue;
    const radius = s3dLineRadius(seg.points, seg.widthPx ?? S3D_TRACK_PX);
    if (!(radius > 0)) continue;
    // s3dCurveFromPoints already simplified these points: reuse them instead
    // of running Douglas-Peucker a second time just for the vario colours.
    const valid = curve.__validPoints || s3dSimplifyPoints(seg.points, 600);
    const fallback = s3dResolveColor(seg.color, THEME.accent);
    const pointColors = s3dVarioTrackColors(valid, fallback);
    const steps = Math.min(1200, Math.max(2, curve.points.length * 2));
    const geom = new THREE.TubeGeometry(curve, steps, radius, 5, false);
    const hasVario = s3dApplyVarioVertexColors(geom, curve, steps, pointColors, fallback, THREE);
    // Honour per-segment opacity (replay base underlays are intentionally
    // faint). Opaque underlays used to peek around the brighter progress tube
    // and made vario colour bands crawl/shimmer.
    const opacity = Number.isFinite(seg.opacity) ? Math.max(0, Math.min(1, seg.opacity)) : 1;
    // Real depth: tubes occlude and are occluded by aircraft, terrain and each
    // other, so a higher track paints over an aircraft and a lower one hides
    // behind it (and behind hills). Only near-opaque tubes write depth, so
    // faint underlays along the same path cannot cut harsh holes into the
    // brighter progress tube drawn after them.
    const mat = new THREE.MeshBasicMaterial({
      color: hasVario ? 0xffffff : new THREE.Color(fallback),
      vertexColors: hasVario,
      transparent: opacity < 1,
      opacity,
      depthTest: true,
      depthWrite: opacity >= 0.9
    });
    const tube = new THREE.Mesh(geom, mat);
    tube.renderOrder = lineOrder;
    const centers = new Float32Array((steps + 1) * 3);
    for (let i = 0; i <= steps; i++) {
      const c = curve.getPointAt(i / steps);
      centers[i * 3] = c.x;
      centers[i * 3 + 1] = c.y;
      centers[i * 3 + 2] = c.z;
    }
    tube.userData.lineGeom = {
      centers,
      basePositions: Float32Array.from(geom.attributes.position.array),
      baseRadius: radius,
      currentRadius: radius,
      baseZoom: map3d?.getZoom() ?? 14,
      ringStride: (geom.parameters.radialSegments + 1) * 3
    };
    tube.userData.tubeSig = sig;
    tube.frustumCulled = false;
    group.add(tube);
    cache.set(sig, tube);
  }
  // Do NOT mark the whole line set as resized to the current zoom here: this
  // call may rebuild only a few tubes (progress/live head) while other tubes
  // still carry radii baked at a different zoom. s3dResizeThreeLines() owns
  // lastLineZoom so the next render pass can rescale every tube to the actual
  // camera zoom; marking it here made old tubes skip the rescale and grow
  // thick when zooming in during replay.
}

/**
 * In FPV the eye sits at the aircraft, so any part of the flown track lying
 * ahead of it renders "in front" of the cockpit — in a thermal the circle
 * ahead is exactly that. Split the track into runs that stop before the
 * aircraft's course axis (points more than `aheadM` metres along the course
 * are dropped, each drop starts a new run so no chord is drawn across the gap).
 */
function fpvTrimTrackAheadRuns(points, focus, aheadM = 40) {
  if (!Array.isArray(points) || points.length < 2) return [];
  if (!focus || !Number.isFinite(focus.lat) || !Number.isFinite(focus.lon) ||
      !Number.isFinite(focus.courseDeg)) {
    return [points];
  }
  const rad = focus.courseDeg * Math.PI / 180;
  const cosB = Math.cos(rad);
  const sinB = Math.sin(rad);
  const mPerLat = 111320;
  const cosLat = Math.max(0.2, Math.cos(focus.lat * Math.PI / 180));
  const runs = [];
  let run = [];
  for (const p of points) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const dLat = (p[0] - focus.lat) * mPerLat;
    const dLon = s3dWrapLon(p[1] - focus.lon) * mPerLat * cosLat;
    const along = dLat * cosB + dLon * sinB; // metres along course, + = ahead
    if (along > aheadM) {
      if (run.length >= 2) runs.push(run);
      run = [];
      continue;
    }
    run.push(p);
  }
  if (run.length >= 2) runs.push(run);
  return runs;
}

function s3dSyncThreeLines() {
  if (!s3dArrowLayer?.lines) return;
  if (!tracksVisible) {
    s3dReplaceThreeLines(s3dArrowLayer.lines.tracks, []);
    s3dReplaceThreeLines(s3dArrowLayer.lines.replay, []);
    s3dReplaceThreeLines(s3dArrowLayer.lines.progress, []);
    s3dClearTrackHeads();
    // Station decoration follows selection, not the track-visibility toggle.
    s3dReplaceThreeLines(s3dArrowLayer.lines.stations, stationRangeSegments());
    return;
  }
  if (!replayActive) {
    const liveSegments = [];
    const fpvFollowAddr = followFpvActive ? canonicalAddress(followedAddress || '') : '';
    // The FPV eye state (smoothed position + dead-reckoned course) drives the
    // ahead-of-aircraft trim for the followed aircraft's own track.
    const fpvFocus = (fpvFollowAddr && liveFollowSmooth && liveFollowSmooth.addr === fpvFollowAddr)
      ? liveFollowSmooth : null;
    for (const [address, entry] of selectedTracks.entries()) {
      const segs = splitTrackSegments(collapseStationaryRunsForDisplay(entry.points));
      // First-person view: the followed aircraft's own track fills the cockpit
      // view and sweeps past at ground speed; dim it so terrain dominates.
      const fpvDim = !!fpvFollowAddr && address === fpvFollowAddr;
      const gapPx = s3dTrackGapPxFor(address);
      for (let i = 0; i < segs.length; i++) {
        const isLast = i === segs.length - 1;
        // The tube ends on the real fixes only (trimmed short of the marker).
        // Re-fitting the head to the gliding marker pose 5x/s re-ran the spline
        // and arc-length resampling with a slightly different end point, which
        // made the whole tube shimmer/wiggle continuously.
        const points = isLast ? trimTrackEndByPx(segs[i], gapPx) : segs[i];
        // The head-glide extension starts exactly where this tube ends.
        if (isLast) {
          if (points.length >= 2) {
            const p = points[points.length - 1];
            s3dTrackEndAnchor.set(address, [p[0], p[1], p[2]]);
          } else {
            s3dTrackEndAnchor.delete(address);
          }
        }
        if (fpvDim && fpvFocus) {
          // Trim the front end: flown track never renders ahead of the aircraft.
          const runs = fpvTrimTrackAheadRuns(points, fpvFocus);
          runs.forEach((run, runIdx) => {
            const pts = runIdx === runs.length - 1 ? trimTrackEndByPx(run, gapPx) : run;
            if (pts.length >= 2) {
              liveSegments.push({ points: pts, color: entry.color, opacity: 0.3, widthPx: S3D_TRACK_PX, key: `live:${address}:${i}f${runIdx}` });
            }
          });
          continue;
        }
        if (points.length >= 2) liveSegments.push({ points, color: entry.color, opacity: fpvDim ? 0.3 : 0.95, widthPx: S3D_TRACK_PX, key: `live:${address}:${i}` });
      }
    }
    s3dReplaceThreeLines(s3dArrowLayer.lines.tracks, liveSegments);
    s3dReplaceThreeLines(s3dArrowLayer.lines.replay, []);
    s3dReplaceThreeLines(s3dArrowLayer.lines.progress, []);
    // Anchors belong to the selected set; drop any for removed tracks.
    for (const k of s3dTrackEndAnchor.keys()) if (!selectedTracks.has(k)) s3dTrackEndAnchor.delete(k);
  } else {
    const otherTracks = [];
    s3dClearTrackHeads();
    for (const [address, entry] of selectedTracks.entries()) {
      // Only the replay aircraft's live track is replaced by the replay line.
      if (address === replayFollowAddress) continue;
      const segs = splitTrackSegments(collapseStationaryRunsForDisplay(entry.points));
      const gapPx = s3dTrackGapPxFor(address);
      for (let i = 0; i < segs.length; i++) {
        const isLast = i === segs.length - 1;
        const points = isLast ? trimTrackEndByPx(segs[i], gapPx) : segs[i];
        if (points.length >= 2) otherTracks.push({ points, color: entry.color, opacity: 0.95, widthPx: S3D_TRACK_PX, key: `sel:${address}:${i}` });
      }
    }
    s3dReplaceThreeLines(s3dArrowLayer.lines.tracks, otherTracks);

    const replayBase = [];
    if (replaySource === 'igc') {
      for (const t of igcTracks.values()) {
        if (!t.visible) continue;
        const isFocus = t.id === replayFollowAddress;
        const basePts = thinReplayPoints(t.points, 1500).map(p => [p[0], p[1], p[2], p[3]]);
        // First-person view: the IGC base track ahead of the playhead is the
        // "rushing track" — drop it to a whisper so terrain dominates.
        const baseOpacity = isFocus ? (replayFpvActive ? 0.08 : 0.25) : 0.18;
        if (basePts.length >= 2) replayBase.push({ points: basePts, color: t.color, opacity: baseOpacity, widthPx: isFocus ? 2 : 1.5, key: `igc:${t.id}` });
      }
    }
    s3dReplaceThreeLines(s3dArrowLayer.lines.replay, replayBase);
  }
  s3dReplaceThreeLines(s3dArrowLayer.lines.stations, stationRangeSegments());
}

function s3dSyncThreeProgress(perSegment) {
  if (!s3dArrowLayer?.lines) return;
  // First-person view: keep the forward view clean (no replay progress ribbon).
  if (replayActive && replayFpvActive) {
    s3dReplaceThreeLines(s3dArrowLayer.lines.progress, []);
    return;
  }
  if (!tracksVisible) {
    s3dReplaceThreeLines(s3dArrowLayer.lines.progress, []);
    return;
  }
  const fallbackColor = (replaySource === 'igc' && igcTracks.has(replayFollowAddress))
    ? igcTracks.get(replayFollowAddress).color
    : (aircraftColorOverride(replayFollowAddress) || selectedTracks.get(replayFollowAddress)?.color || replayColorFor(replayFollowAddress));
  s3dReplaceThreeLines(s3dArrowLayer.lines.progress,
    (perSegment || []).map(seg => {
      if (Array.isArray(seg)) {
        return { points: seg, color: fallbackColor, opacity: 1, widthPx: S3D_PROGRESS_PX, key: `prog:${seg[0]?.[3] ?? 0}` };
      }
      const pts = seg.points || [];
      return {
        points: pts,
        color: seg.color || fallbackColor,
        opacity: seg.opacity ?? 1,
        widthPx: seg.widthPx ?? S3D_PROGRESS_PX,
        key: `prog:${seg.id || ''}:${pts[0]?.[3] ?? 0}`
      };
    }).filter(s => Array.isArray(s.points) && s.points.length >= 2));
}

function s3dTrackPointCoords(p) {
  return [p[1], p[0], s3dRenderAltitude(p[1], p[0], p[2])];
}

function s3dTrackLineFeature(points, color) {
  const valid = s3dSimplifyPoints(points, 220);
  if (valid.length < 2) return null;
  return s3dLineFeature(valid.map(s3dTrackPointCoords), color);
}

// Fallback for browsers without the three.js custom layer. In vario mode each
// fix pair gets the same climb bucket colour used by the flat 2D track.
function s3dTrackLineFeatures(points, color, trimEnd = true, gapPx = undefined) {
  const features = [];
  const segments = splitTrackSegments(points);
  for (let si = 0; si < segments.length; si++) {
    let segment = segments[si];
    if (trimEnd && si === segments.length - 1) segment = trimTrackEndByPx(segment, gapPx);
    const valid = s3dSimplifyPoints(segment, 220);
    if (valid.length < 2) continue;
    const filled = fillTrackAltitudes(valid);
    if (!varioTrackMode) {
      const f = s3dTrackLineFeature(filled, color);
      if (f) features.push(f);
      continue;
    }
    const colors = s3dVarioTrackColors(valid, color);
    for (let i = 1; i < filled.length; i++) {
      const p0 = filled[i - 1], p1 = filled[i];
      const f = s3dLineFeature([
        s3dTrackPointCoords(p0),
        s3dTrackPointCoords(p1)
      ], colors[i]);
      if (f) features.push(f);
    }
  }
  return features;
}

function s3dSetData(sourceId, data) {
  if (!map3dReady || !map3d.getSource(sourceId)) return;
  map3d.getSource(sourceId).setData(data);
}

// Wide 3D and globe views swap the bulk of the fleet from per-aircraft DOM/WebGL
// markers to one native clustered source. Priority aircraft keep the full treatment.
function s3dBulkZoomActive() {
  if (!map3d || !map3dActive || map3dPaused || replayActive) return false;
  // Never drop full markers unless the replacement layers actually exist.
  let hasBulkLayers = false;
  try {
    hasBulkLayers = !!map3d.getLayer('ogn-3d-bulk-points') && !!map3d.getLayer('ogn-3d-bulk-clusters');
  } catch (err) {
    hasBulkLayers = false;
  }
  if (!hasBulkLayers) return false;
  if (s3dBulkFallback) return false;
  // Full 3D markers must always be present at zoom 10 and higher.
  if (Number.isFinite(Number(map3d.getZoom?.())) && Number(map3d.getZoom()) >= S3D_FULL_MARKER_MIN_ZOOM) return false;
  const threshold = s3dBulkModeActive ? S3D_BULK_EXIT_ZOOM : S3D_BULK_MAX_ZOOM;
  return map3d.getZoom() <= threshold;
}

function maybeResetNorthPitchForLowZoom() {
  if (!map3d || !map3dReady || !map3dActive || map3dPaused || replayActive) return;
  // A live chase/FPV camera owns pitch/bearing; a low-zoom north reset would
  // silently undo the user's CC framing.
  if (followChaseActive || followFpvActive) return;
  const zoom = Number(map3d.getZoom());
  if (!Number.isFinite(zoom) || zoom > AUTO_COMPASS_LOW_ZOOM) {
    lowZoomNorthPitchApplied = false;
    return;
  }
  if (lowZoomNorthPitchApplied) return;
  lowZoomNorthPitchApplied = true;
  const bearing = Math.abs(Number(map3d.getBearing()) || 0);
  const pitch = Math.abs(Number(map3d.getPitch()) || 0);
  const roll = Math.abs(Number(map3d.getRoll?.()) || 0);
  if (bearing < 0.01 && pitch < 0.01 && roll < 0.01) return;
  map3d.resetNorthPitch();
}

function s3dIsBulkPriority(a) {
  const address = String(a?.address || '').toLowerCase();
  if (!address) return false;
  return isEmergency(a) ||
    selectedTracks.has(address) ||
    buddies.has(address) ||
    pinnedAircraft.has(address) ||
    followedAddress === address ||
    isLiveHudActive(address) ||
    activeTrackAddress === address ||
    hashSelectAddress === address ||
    oneTimeSearchBypass.has(address);
}

function s3dBulkReset() {
  s3dBulkSig = 'empty';
  s3dBulkClearLabels();
  // Clear extra dot `ogn-3d-bulk-points` (non-clustered bulk on S3D_BULK).
  // This is separate from `ogn-3d-marker-ground` on S3D_MARKERS.
  s3dSetData(S3D_BULK, S3D_EMPTY_FC);
}

function sync3DBulk(aircraftList, bulkMode = s3dBulkZoomActive()) {
  if (!map3d || !map3dReady || !map3dActive) return;
  if (map3dPaused || replayActive || !bulkMode) {
    if (s3dBulkSig !== 'empty') s3dBulkReset();
    return;
  }
  const features = [];
  const seen = new Set();
  for (const a of aircraftList || []) {
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    if (s3dIsBulkPriority(a)) continue;
    const address = String(a.address || '').toLowerCase();
    if (!address || seen.has(address)) continue;
    seen.add(address);
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
      properties: {
        id: `live:${address}`,
        address,
        color: s3dResolveColor(typeStripeColor(a), THEME.accent),
        label: cleanName(a.liveLabel || a.registration || a.callsign || a.id || '')
      }
    });
  }
  const sig = JSON.stringify(features.map(f => [
    f.geometry.coordinates[0], f.geometry.coordinates[1],
    f.properties.color, f.properties.label
  ]));
  if (sig === s3dBulkSig) return;
  s3dBulkSig = sig;
  s3dSetData(S3D_BULK, s3dFeatureCollection(features));
  if (features.length) {
    s3dBulkScheduleVerify();
    s3dBulkScheduleLabels();
  }
}

function s3dRefreshBulkLayerColors() {
  if (!map3dReady || !map3d.getLayer('ogn-3d-bulk-clusters')) return;
  try {
    map3d.setPaintProperty('ogn-3d-bulk-clusters', 'circle-color', THEME.yellow);
    map3d.setPaintProperty('ogn-3d-bulk-clusters', 'circle-stroke-color', THEME.bg);
    map3d.setPaintProperty('ogn-3d-bulk-points', 'circle-stroke-color', THEME.bg);
  } catch (err) {}
  if (s3dBulkLastList.length) sync3DBulk(s3dBulkLastList);
}

// Defensive check: if the native clustered replacement somehow renders nothing,
// restore the full 3D markers instead of leaving the map empty.
function s3dBulkScheduleVerify() {
  if (!map3dReady || !map3dActive || !s3dBulkModeActive || s3dBulkFallback) return;
  if (s3dBulkVerifyTimer !== null) clearTimeout(s3dBulkVerifyTimer);
  s3dBulkVerifyTimer = setTimeout(() => {
    s3dBulkVerifyTimer = null;
    if (!map3d || !map3dReady || !map3dActive || map3dPaused || replayActive) return;
    if (!s3dBulkModeActive || s3dBulkFallback || !s3dBulkLastList.length) return;
    let rendered = 0;
    try {
      const canvas = map3d.getCanvas();
      rendered = map3d.queryRenderedFeatures(
        [[0, 0], [canvas.clientWidth, canvas.clientHeight]],
        { layers: ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters'] }
      ).length;
    } catch (err) {
      rendered = 0;
    }
    if (rendered > 0) {
      s3dBulkVerifyRetries = 0;
      return;
    }
    if (s3dBulkVerifyRetries < 5) {
      s3dBulkVerifyRetries++;
      s3dBulkScheduleVerify();
      return;
    }
    s3dBulkVerifyRetries = 0;
    // Check if style is still loading before giving up
    if (map3d.isStyleLoaded && !map3d.isStyleLoaded()) {
      s3dBulkVerifyRetries++;
      s3dBulkScheduleVerify();
      return;
    }
    // Nothing native rendered after the style settled: restore full markers.
    s3dBulkVerifyRetries = 0;
    s3dBulkFallback = true;
    s3dBulkModeActive = false;
    s3dBulkReset();
    sync3DLive(s3dBulkLastList);
  }, 700);
}

// Cluster counts are drawn as DOM text instead of a MapLibre symbol layer:
// symbol layers need external glyph PBFs, and a stalled glyph request leaves
// every native 3D layer unloaded and invisible.
function s3dBulkLabelPane() {
  const host = map3d?.getCanvasContainer?.() || $('map3d') || map3d?.getContainer();
  if (!host) return null;
  let pane = host.querySelector('.ogn-3d-bulk-label-pane');
  if (!pane) {
    pane = document.createElement('div');
    pane.className = 'ogn-3d-bulk-label-pane';
    host.appendChild(pane);
  }
  return pane;
}

function s3dBulkClearLabels() {
  if (s3dBulkLabelRaf !== null) {
    cancelAnimationFrame(s3dBulkLabelRaf);
    s3dBulkLabelRaf = null;
  }
  for (const el of s3dBulkLabelEls) el?.remove();
  s3dBulkLabelEls.length = 0;
}

function s3dBulkScheduleLabels() {
  if (!map3dReady || !map3dActive || map3dPaused || replayActive ||
      !s3dBulkModeActive || s3dBulkFallback || !s3dBulkZoomActive()) {
    s3dBulkClearLabels();
    return;
  }
  if (s3dBulkLabelRaf !== null) return;
  s3dBulkLabelRaf = requestAnimationFrame(() => {
    s3dBulkLabelRaf = null;
    s3dBulkUpdateLabels();
  });
}

function s3dBulkUpdateLabels() {
  if (!map3d || !map3dReady || !map3dActive || map3dPaused || replayActive ||
      !s3dBulkModeActive || s3dBulkFallback || !s3dBulkZoomActive()) {
    s3dBulkClearLabels();
    return;
  }
  let clusters = [];
  try {
    const canvas = map3d.getCanvas();
    clusters = map3d.queryRenderedFeatures(
      [[0, 0], [canvas.clientWidth, canvas.clientHeight]],
      { layers: ['ogn-3d-bulk-clusters'] }
    );
  } catch (err) {
    s3dBulkClearLabels();
    return;
  }
  // Globe projection can omit cluster features from queryRenderedFeatures at low zoom.
  if (autoGlobeActive && clusters.length === 0) {
    try {
      const seen = new Set();
      clusters = map3d.querySourceFeatures(S3D_BULK)
        .filter(f => f?.properties?.cluster && !seen.has(f.properties.cluster_id) && seen.add(f.properties.cluster_id));
    } catch (err) {}
  }
  const pane = s3dBulkLabelPane();
  if (!pane) return;
  for (let i = 0; i < clusters.length; i++) {
    const f = clusters[i];
    const count = f.properties?.point_count_abbreviated ?? f.properties?.point_count ?? '';
    let el = s3dBulkLabelEls[i];
    if (!el) {
      el = document.createElement('div');
      el.className = 'ogn-3d-bulk-label';
      pane.appendChild(el);
      s3dBulkLabelEls[i] = el;
    }
    const text = String(count);
    if (el.textContent !== text) el.textContent = text;
    const coords = f.geometry?.coordinates;
    const pt = Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1])
      ? (autoGlobeActive ? map3d.project?.([coords[0], coords[1]]) : s3dProject3DPoint(coords[0], coords[1], 0))
      : null;
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      el.style.display = 'none';
      continue;
    }
    if (autoGlobeActive) {
      const w = map3d.getCanvas().clientWidth, h = map3d.getCanvas().clientHeight;
      if (pt.x < -20 || pt.y < -20 || pt.x > w + 20 || pt.y > h + 20) { el.style.display = 'none'; continue; }
      try {
        const back = map3d.unproject([pt.x, pt.y]);
        if (!back || !Number.isFinite(back.lat) || !Number.isFinite(back.lng) ||
            Math.abs(back.lat - coords[1]) > 8 ||
            Math.abs(s3dWrapLon(back.lng - coords[0])) > 8) {
          el.style.display = 'none';
          continue;
        }
      } catch (err) {}
    }
    el.style.display = '';
    el.style.transform = `translate(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px) translate(-50%, -50%)`;
  }
  for (let i = clusters.length; i < s3dBulkLabelEls.length; i++) {
    s3dBulkLabelEls[i]?.remove();
    s3dBulkLabelEls[i] = undefined;
  }
  s3dBulkLabelEls.length = clusters.length;
}

function s3dUnbindPopupDetails(state) {
  if (!state) return;
  if (state.detailsEl && state.detailsHandler) {
    try { state.detailsEl.removeEventListener('toggle', state.detailsHandler); } catch (err) {}
  }
  state.detailsEl = null;
  state.detailsHandler = null;
}

function s3dBind2DPopupHandlers(popupEl, key, address) {
  if (!popupEl) return;
  const state = map3dDomPopupState.get(key) || { popup: null, detailsOpen: false };
  const detailsEl = popupEl.querySelector('[data-popup-details]');
  s3dUnbindPopupDetails(state);
  if (detailsEl) {
    detailsEl.open = !!state.detailsOpen;
    // <details> emits toggle, not change. Store the listener so a replaced
    // popup body can unbind it instead of accumulating detached handlers.
    const handler = () => {
      state.detailsOpen = detailsEl.open;
      map3dDomPopupState.set(key, state);
    };
    detailsEl.addEventListener('toggle', handler);
    state.detailsEl = detailsEl;
    state.detailsHandler = handler;
  }
  map3dDomPopupState.set(key, state);
  popupEl.querySelectorAll('.popup-actions button').forEach(btn => {
    btn.onclick = ev => {
      ev.preventDefault();
      ev.stopPropagation();
      const act = btn.dataset.act;
      const addr = (btn.dataset.addr || address || '').toLowerCase();
      if (act === 'alert-sar') {
        const txt = btn.dataset.sar || '';
        if (txt) copyTextToClipboard(txt, 'SAR copied');
        return;
      }
      if (act === 'replay') {
        if (!addr) return;
        replayFollowAddress = addr;
        clear3DReplayFollowMarkers();
        replayOnlyFocus = true;
        replayDirection = 1;
        followCenteringPaused = false;
        syncReplayDirectionButton();
        syncRecenterButton();
        $('replaySlider').value = '0';
        lastReplayScrubValue = null;
        if (state.popup) state.popup.remove();
        setReplayMode(true, { startAtTrackStart: true, play: true });
        syncReplayFollowLabel();
        return;
      }
      if (act === 'track') {
        if (!addr) return;
        toggleSelection(addr, false);
        const aa = findAircraftByAddress(addr);
        if (aa && state.popup && state.popup.isOpen()) {
          state.popup.setHTML(popup(aa));
          s3dBind2DPopupHandlers(state.popup.getElement(), key, addr);
        }
      } else if (act === 'share') {
        const base = getShareUrl();
        let url = base;
        if (addr) {
          const hashParts = (base.split('#')[1] || '').split(',');
          while (hashParts.length < 5) hashParts.push('');
          if (!hashParts[4]) hashParts[4] = getCurrentViewToken();
          hashParts[3] = encodeURIComponent(addr);
          url = `${base.replace(/#.*/, '')}#${hashParts.join(',')}`;
        }
        copyTextToClipboard(url, 'Link copied');
      } else if (act === 'bircom') {
        const nodeId = btn.dataset.nodeid || String(addr || '').replace(/^bircom:/, '');
        if (nodeId) window.open(`https://tracker.bircom.in/?nodeId=${encodeURIComponent(nodeId)}`, '_blank', 'noopener,noreferrer');
      } else if (act === 'sar') {
        const aa = findAircraftByAddress(addr);
        if (aa) copySarInfo(aa);
      } else if (act === 'igc') {
        downloadIgc(addr);
      }
    };
  });
}

function s3dPopupPane() {
  let pane = $('mapWrap').querySelector('.ogn-3d-popup-pane');
  if (!pane) {
    // The Leaflet container class gives the close button its 2D styling. The
    // pane is a sibling of #map3d so the popup can sit above the 3D canvas.
    pane = document.createElement('div');
    pane.className = 'leaflet-container leaflet-popup-pane popup-pane-raised ogn-3d-popup-pane';
    $('mapWrap').appendChild(pane);
  }
  return pane;
}

function s3dPositionPopup(popupEl) {
  if (!popupEl?.isConnected) return;
  const wrap = $('mapWrap');
  const mapEl = map3dActive ? ($('map3d') || map3d?.getContainer()) : $('map');
  if (!wrap || !mapEl) return;
  const wrapRect = wrap.getBoundingClientRect();
  const mapRect = mapEl.getBoundingClientRect();
  const popupRect = popupEl.getBoundingClientRect();
  const safeBottom = popupSafeBottom(mapRect);
  const margin = 8;
  let targetY = mapRect.height / 2;
  if (safeBottom != null) targetY = Math.min(targetY, safeBottom / 2);
  targetY = Math.max(popupRect.height / 2 + margin, Math.min(targetY, mapRect.height - popupRect.height / 2 - margin));
  popupEl.style.left = `${mapRect.left - wrapRect.left + mapRect.width / 2}px`;
  popupEl.style.top = `${mapRect.top - wrapRect.top + targetY}px`;
}

function s3dRepositionOpenPopups() {
  if (!map3dActive) return;
  for (const st of map3dDomPopupState.values()) {
    if (st.popup?.isOpen()) s3dPositionPopup(st.popup.getElement());
  }
}

function s3dCreatePopupController(key) {
  const el = document.createElement('div');
  // Same markup as Leaflet's popup, so 2D and 3D share all .leaflet-popup styles.
  el.className = 'leaflet-popup ogn-2d-in-3d-popup ogn-3d-leaflet-popup';
  el.innerHTML = `
    <a class="leaflet-popup-close-button" href="#close" aria-label="Close popup">&times;</a>
    <div class="leaflet-popup-content-wrapper"><div class="leaflet-popup-content"></div></div>
    <div class="leaflet-popup-tip-container"><div class="leaflet-popup-tip"></div></div>
  `;
  const contentEl = el.querySelector('.leaflet-popup-content');
  el.querySelector('.leaflet-popup-close-button').addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    map3dDomPopupState.get(key)?.popup?.remove();
  });
  const controller = {
    el,
    htmlSig: null,
    isOpen: () => el.isConnected,
    getElement: () => el,
    addTo: () => {
      s3dPopupPane().appendChild(el);
      s3dPositionPopup(el);
      return controller;
    },
    // A matching signature skips the DOM teardown/rebuild. Callers without a
    // signature (e.g. the Track action replacing the popup body) always write.
    setHTML: (html, sig = null) => {
      if (sig !== null && sig === controller.htmlSig && el.isConnected) return false;
      const st = map3dDomPopupState.get(key);
      const detailsEl = el.querySelector('[data-popup-details]');
      if (detailsEl && st) st.detailsOpen = detailsEl.open;
      if (st) s3dUnbindPopupDetails(st);
      contentEl.innerHTML = html;
      controller.htmlSig = sig;
      s3dPositionPopup(el);
      return true;
    },
    remove: () => {
      const st = map3dDomPopupState.get(key);
      const detailsEl = el.querySelector('[data-popup-details]');
      if (detailsEl && st) st.detailsOpen = detailsEl.open;
      if (st) s3dUnbindPopupDetails(st);
      el.remove();
    }
  };
  return controller;
}

// Refresh an already-open custom popup used in 3D mode. Unlike Leaflet
// popups, these are not in `openPopups`, so track/bargo updates must call this
// directly or the popup would wait for the next live poll to rebuild.
function refresh3DPopup(key, data = null) {
  const st = map3dDomPopupState.get(key);
  if (!st?.popup?.isOpen()) return false;
  const item = map3dDomMarkers.get(key);
  const source = data || item?.popupData || st.data || findAircraftByAddress(key.startsWith('live:') ? key.slice(5) : key);
  if (!source) return false;
  const html = popup(source);
  if (st.popup.setHTML(html, html)) {
    requestAnimationFrame(() => {
      if (!st.popup?.isOpen()) return;
      s3dBind2DPopupHandlers(st.popup.getElement(), key, source.address || key);
      s3dPositionPopup(st.popup.getElement());
    });
  }
  return true;
}

function refresh3DPopupForAddress(address, data = null) {
  const key = `live:${String(address || '').toLowerCase()}`;
  return refresh3DPopup(key, data);
}

function s3dOpenPopupForKey(key, dataObj) {
  if (!map3d || !dataObj) return;
  // Replay uses the focus HUD instead of popups. The typeof guard keeps this
  // function usable in the popup harness, which evaluates it without replay state.
  if (typeof replayActive !== 'undefined' && replayActive) return;
  for (const [otherKey, st] of map3dDomPopupState.entries()) {
    if (otherKey !== key && st.popup && st.popup.isOpen()) {
      st.popup.remove();
    }
  }
  let st = map3dDomPopupState.get(key) || { popup: null, detailsOpen: false, data: null };
  if (!st.popup) st.popup = s3dCreatePopupController(key);
  // Keep the source on the popup state. Fallback stations/search hits have no
  // DOM marker, so close/refresh logic must be able to inspect their position.
  st.data = dataObj;
  const html = popup(dataObj);
  st.popup.setHTML(html, html);
  st.popup.addTo(map3d);
  map3dDomPopupState.set(key, st);
  requestAnimationFrame(() => {
    s3dBind2DPopupHandlers(st.popup.getElement(), key, dataObj.address);
    s3dPositionPopup(st.popup.getElement());
  });
}




// MapLibre's map center is the ground point under the middle of the viewport.
// A pitched camera puts an elevated aircraft above that point, so following the
// ground coordinate alone leaves the marker off-centre. Return the ground
// coordinate that places the aircraft's rendered altitude at the viewport
// centre; callers in 2D keep using the plain lat/lon.
function s3dCameraCenterForPoint(lng, lat, altMSL = null, bearingOverride = null, pitchOverride = null) {
  if (!map3dReady || !map3d || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  try {
    // When looking along bearing B with pitch P, a point at altitude above
    // terrain projects higher on screen; shifting the ground center along
    // bearing by (elevation - ground) * tan(pitch) places the elevated point
    // near the viewport center without over-shooting on steep terrain.
    const ground = rawTerrainElevation(lng, lat) ?? 0;
    const elevation = Number.isFinite(altMSL) ? Number(altMSL) : (rawTerrainMaxM(lng, lat) ?? 0);
    const deltaAltM = Math.max(0, elevation - ground);
    const pitchDeg = Number.isFinite(pitchOverride) ? pitchOverride : (Number(map3d.getPitch?.()) || 0);
    const pitchRad = (pitchDeg * Math.PI) / 180;
    const bearingDeg = Number.isFinite(bearingOverride) ? bearingOverride : (Number(map3d.getBearing?.()) || 0);
    const shiftM = Math.min(9000, deltaAltM * Math.tan(Math.min(pitchRad, (75 * Math.PI) / 180)));
    if (!(shiftM > 0)) return L.latLng(lat, lng);
    const [shiftedLat, shiftedLon] = stationRangePointKm(lat, lng, bearingDeg, shiftM / 1000);
    if (Number.isFinite(shiftedLat) && Number.isFinite(shiftedLon)) {
      return L.latLng(shiftedLat, s3dWrapLon(shiftedLon));
    }
  } catch (err) {}
  return L.latLng(lat, lng);
}

// Replay updates the camera several times per second. Calling the matrix-based
// correction on each update while MapLibre is still easing makes the target move
// with the animation and the view shakes. Cache the altitude-to-ground offset
// while the camera orientation is stable, then apply it to the smoothly
// interpolated replay position instead.
function s3dReplayCameraCenter(lng, lat, altMSL, bearingOverride = null, pitchOverride = null) {
  const ground = L.latLng(lat, lng);
  if (!map3dReady || !map3d || !Number.isFinite(lng) || !Number.isFinite(lat)) return ground;
  // Camera positioning uses the reported altitude as-is; the marker/line
  // clearance rule (ground + 12 m) must not lift the camera.
  const renderAlt = Number.isFinite(altMSL)
    ? Number(altMSL)
    : (s3dTerrainMaxM(lng, lat) ?? 0);
  if (!(renderAlt > 0)) return s3dCameraCenterForPoint(lng, lat, altMSL, bearingOverride, pitchOverride) || ground;
  const pitchDeg = Number.isFinite(pitchOverride) ? pitchOverride : (Number(map3d.getPitch?.()) || 0);
  const bearingDeg = Number.isFinite(bearingOverride) ? bearingOverride : (Number(map3d.getBearing?.()) || 0);
  const sig = [
    replayFollowAddress || '',
    map3d.getZoom?.(),
    pitchDeg,
    bearingDeg
  ].map(v => typeof v === 'string' ? v : Math.round((Number(v) || 0) * 100)).join(':');
  if (s3dReplayCenterSig !== sig || !s3dReplayCenterRatio) {
    const corrected = s3dCameraCenterForPoint(lng, lat, altMSL, bearingDeg, pitchDeg);
    if (!corrected || !Number.isFinite(corrected.lat) || !Number.isFinite(corrected.lng)) return ground;
    const metersPerLng = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
    s3dReplayCenterRatio = {
      northPerM: (corrected.lat - lat) * 111320 / renderAlt,
      eastPerM: (corrected.lng - lng) * metersPerLng / renderAlt
    };
    s3dReplayCenterSig = sig;
  }
  // A DEM tile can finish loading mid-replay and change the rendered altitude
  // by tens of metres. Ease the correction instead of snapping the camera.
  if (s3dReplaySmoothSig !== sig || s3dReplaySmoothAlt == null) {
    s3dReplaySmoothAlt = renderAlt;
    s3dReplaySmoothSig = sig;
  } else {
    s3dReplaySmoothAlt += (renderAlt - s3dReplaySmoothAlt) * 0.25;
  }
  const metersPerLng = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
  return L.latLng(
    lat + s3dReplayCenterRatio.northPerM * s3dReplaySmoothAlt / 111320,
    s3dWrapLon(lng + s3dReplayCenterRatio.eastPerM * s3dReplaySmoothAlt / metersPerLng)
  );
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

// One-shot select/focus effects (halo pulse + marker pop). They must live on
// the persistent outer marker element: the icon signature changes with every
// packet of a moving aircraft (course, HUD text), which replaces innerHTML and
// would otherwise recreate .glider-wrap and replay the animations on every
// marker movement.
function s3dTriggerJustSelectedFx(item) {
  if (!item?.el) return;
  const on = item.el.classList.contains('selected') || item.el.classList.contains('focused');
  const prev = item._s3dFxSelected;
  item._s3dFxSelected = on;
  if (on && !prev) {
    item.el.classList.add('s3d-just-selected');
    if (item._s3dFxTimer) clearTimeout(item._s3dFxTimer);
    item._s3dFxTimer = setTimeout(() => {
      item.el?.classList.remove('s3d-just-selected');
      item._s3dFxTimer = null;
    }, 700);
  }
}




function clear3DReplayFollowMarkers() {
  // Replay point/focus markers are keyed independently of the followed address,
  // so switching follow target must drop both sets.
  s3dClearDomMarkers('rpts:');
  s3dClearDomMarkers('rfocus:');
}

const S3D_LABEL_GRID_PX = 120;
let s3dCollisionStamp = 0;

function s3dLabelGridCells(rect, pad) {
  const cells = [];
  const x0 = Math.floor((rect.left - pad) / S3D_LABEL_GRID_PX);
  const x1 = Math.floor((rect.right + pad) / S3D_LABEL_GRID_PX);
  const y0 = Math.floor((rect.top - pad) / S3D_LABEL_GRID_PX);
  const y1 = Math.floor((rect.bottom + pad) / S3D_LABEL_GRID_PX);
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) cells.push(`${x},${y}`);
  }
  return cells;
}

function s3dGridAdd(grid, rect, value, pad) {
  for (const cell of s3dLabelGridCells(rect, pad)) {
    if (!grid.has(cell)) grid.set(cell, []);
    grid.get(cell).push({ rect, value, stamp: 0 });
  }
}

function s3dGridQuery(grid, rect, pad, stamp) {
  const found = [];
  for (const cell of s3dLabelGridCells(rect, pad)) {
    for (const entry of grid.get(cell) || []) {
      if (entry.stamp === stamp) continue;
      entry.stamp = stamp;
      found.push(entry.value);
    }
  }
  return found;
}

function s3dUpdateDomLabelsCollision() {
  if (!map3dActive || !map3dDomMarkers.size) return;
  const mapRect = $('map3d')?.getBoundingClientRect();
  if (!mapRect) return;
  const candidates = [];
  // Read all rects before writing any show-name class. Visibility/opacity do
  // not affect layout, so the old clear-everything pass was only forcing style
  // recalculation; here classes change only when the desired state changes.
  for (const [key, item] of map3dDomMarkers.entries()) {
    const el = item.el;
    if (!el) continue;
    const iconRect = el.getBoundingClientRect();
    if (iconRect.width <= 0 || iconRect.height <= 0) continue;
    const label = el.querySelector('.glider-label');
    if (!label) continue;
    const labelRect = label.getBoundingClientRect();
    if (labelRect.width <= 0 || labelRect.height <= 0) continue;
    if (labelRect.left < mapRect.left + 2 || labelRect.right > mapRect.right - 2 ||
        labelRect.top < mapRect.top + 2 || labelRect.bottom > mapRect.bottom - 2) continue;
    const isTracked = selectedTracks.has(key.replace(/^live:/, ''));
    const isFocus = el.classList.contains('focused') || key.startsWith('rfocus:');
    const priority = (isFocus ? 5 : 0) + (isTracked ? 2 : 0);
    candidates.push({ el, iconRect, labelRect, priority });
  }
  candidates.sort((a, b) => b.priority - a.priority ||
    a.labelRect.left - b.labelRect.left || a.labelRect.top - b.labelRect.top);

  const showEls = new Set();
  // Aircraft labels pref = All: skip overlap declutter entirely (the
  // viewport-edge guard above still applies).
  if (labelsMode === 'all') {
    for (const c of candidates) showEls.add(c.el);
  } else {
  const iconGrid = new Map();
  const shownGrid = new Map();
  for (const c of candidates) s3dGridAdd(iconGrid, c.iconRect, c, 2);
  for (const c of candidates) {
    const stamp = ++s3dCollisionStamp;
    let blocked = false;
    for (const other of s3dGridQuery(iconGrid, c.labelRect, 2, stamp)) {
      if (other !== c && markerRectsOverlap(c.labelRect, other.iconRect, 2)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    for (const rect of s3dGridQuery(shownGrid, c.labelRect, 3, stamp)) {
      if (markerRectsOverlap(c.labelRect, rect, 3)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    showEls.add(c.el);
    s3dGridAdd(shownGrid, c.labelRect, c.labelRect, 3);
  }
  }
  for (const item of map3dDomMarkers.values()) {
    const el = item.el;
    if (!el) continue;
    const desired = showEls.has(el);
    if (!!item.s3dShowName !== desired) {
      el.classList.toggle('show-name', desired);
      item.s3dShowName = desired;
    }
  }
}

function s3dCloseOffscreenPopups() {
  if (!map3dActive) return;
  for (const [key, st] of map3dDomPopupState.entries()) {
    if (!st.popup?.isOpen()) continue;
    const item = map3dDomMarkers.get(key);
    if (item) {
      // 3D popups are centred in the map instead of pinned to the marker, so an
      // open popup would otherwise keep showing an aircraft that has left the
      // visible viewport.
      if (item.onScreen === false) st.popup.remove();
      continue;
    }
    // A fallback station or a 24h search hit has no DOM marker. Keep its popup
    // while its reported position is still in view; otherwise close it.
    const src = st.data;
    const inView = src && Number.isFinite(src.lat) && Number.isFinite(src.lon) &&
      map.getBounds().contains([src.lat, src.lon]);
    if (!inView) st.popup.remove();
  }
}

// Motion frames only move markers. Collision detection, popup checks and GeoJSON
// signature work are layout-heavy, so they run on a trailing timer / moveend.
function s3dScheduleMarkerMotion() {
  if (map3dPaused || s3dDomMarkerSyncRaf !== null) return;
  s3dDomMarkerSyncRaf = requestAnimationFrame(() => {
    s3dDomMarkerSyncRaf = null;
    s3dUpdateDomMarkerPositions();
  });
}

function s3dRunDeferredLabelSync() {
  if (s3dDeferredSyncTimer !== null) {
    clearTimeout(s3dDeferredSyncTimer);
    s3dDeferredSyncTimer = null;
  }
  if (map3dPaused || !map3dActive) return;
  s3dCloseOffscreenPopups();
  s3dSyncMarkerGeometry();
  s3dUpdateDomLabelsCollision();
  s3dUpdateTaskLabels();
  s3dUpdateTaskBulkLabels?.();
}

function s3dScheduleDeferredLabelSync() {
  if (map3dPaused || !map3dActive || s3dDeferredSyncTimer !== null) return;
  s3dDeferredSyncTimer = setTimeout(() => {
    s3dDeferredSyncTimer = null;
    s3dRunDeferredLabelSync();
  }, S3D_LABEL_DEFER_MS);
}

function s3dScheduleLabelUpdate() {
  s3dScheduleMarkerMotion();
  s3dScheduleDeferredLabelSync();
}

// Only promote DOM markers to their own compositing layers while the camera is
// actually moving; static markers otherwise pay for hundreds of layers.
function s3dSetCameraMoving(moving) {
  const on = !!moving;
  s3dCameraMoving = on;
  const el = $('map3d');
  if (!el) return;
  if (el.classList.contains('ogn-3d-camera-moving') === on) return;
  el.classList.toggle('ogn-3d-camera-moving', on);
}

function apply3DProjectionAndSky() {
  if (!map3d) return;
  const isGlobe = map3dActive && autoGlobeActive;
  try {
    // One zoom-interpolated projection for the whole 3D mode (globe at
    // low zoom morphing to mercator) — the basemap blends itself, so
    // syncAutoGlobeProjection only tracks the discrete gates below it.
    map3d.setProjection?.(S3D_GLOBE_BLEND_PROJECTION);
  } catch (err) {}
  try {
    if (atmosphereEnabled) map3d.setSky?.(isGlobe ? S3D_GLOBE_SKY : S3D_SKY);
    else map3d.setSky?.(isGlobe ? S3D_GLOBE_SKY_CLEAR : S3D_SKY_CLEAR);
  } catch (err) {}
}

function syncAutoGlobeProjection(zoomVal = null) {
  if (!map3d || !map3dActive || map3dPaused) return;
  // `zoomVal` should be a number; null means use current zoom from map.
  // Number(null) === 0, which would incorrectly force globe mode at zoom 0.
  const z = zoomVal != null ? Number(zoomVal) : Number(map3d.getZoom?.());
  if (!Number.isFinite(z)) return;
  // Pure function of zoom (no hysteresis): autoGlobeActive means "not
  // fully mercator". The projection expression itself morphs the basemap
  // between z3 and z5; this boolean only gates the discrete behaviours
  // (bulk reset, sky, model/task-label projection paths, button globe
  // dot) on the flip across GLOBE_BLEND_MERCATOR_ZOOM.
  const nextGlobe = z < GLOBE_BLEND_MERCATOR_ZOOM;
  const enteringGlobe = nextGlobe && !autoGlobeActive;
  const exitingGlobe = !nextGlobe && autoGlobeActive;
  if (enteringGlobe) {
    // Snapshot orientation for the zoom-coupled correction blend below
    // (replaces the old instant north reset at the flip).
    globeEntryOrient = {
      pitch: Number(map3d.getPitch?.()) || 0,
      bearing: Number(map3d.getBearing?.()) || 0,
      roll: Number(map3d.getRoll?.()) || 0
    };
  }
  if (nextGlobe !== autoGlobeActive) {
    autoGlobeActive = nextGlobe;
    s3dBulkFallback = false;
    s3dBulkModeActive = false;
    s3dBulkReset();
    apply3DProjectionAndSky();
    // The zoom-coupled blend below owns the entering-globe correction;
    // keep maybeResetNorthPitchForLowZoom from also easing on zoomend.
    if (enteringGlobe) lowZoomNorthPitchApplied = true;
    s3dInvalidateTerrainCaches();
    $('mapWrap')?.classList.toggle('view-globe', autoGlobeActive);
    syncViewModeControl();
    if (map3dReady) {
      syncAll3DData();
      positionMeasure3D();
      updateMeasureReadout();
    }
  }
  if (exitingGlobe) globeEntryOrient = null;
  // Zoom-coupled pitch/orientation correction: blend the entry orientation
  // to north-upright as globeness rises z5 -> z3, completing exactly at
  // full globe. Zooming back in does not restore the entry orientation
  // (same semantics as the old reset); the snapshot clears at g>=1 so
  // manual rotation at full-globe zoom is free again.
  if (autoGlobeActive && globeEntryOrient) {
    const g = Math.max(0, Math.min(1,
      (GLOBE_BLEND_MERCATOR_ZOOM - z) / (GLOBE_BLEND_MERCATOR_ZOOM - GLOBE_BLEND_FULL_ZOOM)));
    if (g > 0) {
      const { pitch, bearing, roll } = globeEntryOrient;
      const bearingDelta = (((0 - bearing) % 360) + 540) % 360 - 180;
      const normBearing = (b) => ((b + 540) % 360) - 180;
      try {
        map3d.jumpTo?.({
          pitch: pitch * (1 - g),
          bearing: normBearing(bearing + bearingDelta * g),
          roll: roll * (1 - g)
        });
      } catch (err) {}
      if (g >= 1) globeEntryOrient = null;
    }
  }
}

// Rasterised TP diamond icons for the ogn-3d-task-point symbol layer (the
// canvas twin of comp.js taskTpMarkerSvg, drawn at 2x and shown at
// icon-size 0.5). Registered lazily by comp.js sync3DTask before setData;
// hasImage is the source of truth so base-style swaps re-register cleanly.
function s3dEnsureTaskPointImage(iconId, label, color, w, h) {
  if (!map3d || !iconId || map3d.hasImage(iconId)) return;
  const W0 = Math.max(1, Number(w) || 30), H0 = Math.max(1, Number(h) || 30);
  const S = 2, W = Math.round(W0 * S), H = Math.round(H0 * S);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  if (!g) return;
  g.scale(S, S);
  const cx = W0 / 2, cy = H0 / 2;
  g.beginPath();
  g.moveTo(cx, 1.5); g.lineTo(W0 - 1.5, cy); g.lineTo(cx, H0 - 1.5); g.lineTo(1.5, cy);
  g.closePath();
  g.fillStyle = 'rgba(13,20,28,.92)';
  g.fill();
  g.strokeStyle = color || '#f5c451';
  g.lineWidth = 2.6;
  g.lineJoin = 'round';
  g.stroke();
  const txt = String(label ?? '');
  const fs = txt.length > 4 ? 9 : (txt.length > 2 ? 10 : 11);
  g.font = `800 ${fs}px system-ui,-apple-system,Segoe UI,Roboto,sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#fff';
  g.fillText(txt, cx, cy + 0.5);
  try { map3d.addImage(iconId, g.getImageData(0, 0, W, H)); } catch (_) {}
}

function setup3DLayers() {
  // The initial load handler and a base-style swap can both finish after the
  // first 3D activation; add the custom sources only once per style.
  apply3DProjectionAndSky();
  s3dInvalidateTerrainCaches();
  cancelTerrainRetry();
  if (map3d.getSource(S3D_DEM)) return;
  s3dArrowLayer = null;
  map3d.addSource(S3D_DEM, {
    type: 'raster-dem',
    tiles: [MAP3D_DEM_URL],
    encoding: 'terrarium',
    // Declared 256 despite Mapterhorn's 512px images: MapLibre sizes its
    // per-tile render-to-texture targets from the DECLARED tileSize
    // (x2^deltaZoom x qualityFactor), so declaring 512 quadrupled resident
    // GPU memory in the DEM tile cache and killed weak GPUs on pitch
    // (freeze/exit, Dec 16). The terrain mesh is a fixed 128x128 grid per
    // tile regardless, so 256 costs only slightly more tiles.
    tileSize: 256,
    maxzoom: 12,
    attribution: 'Terrain &copy; <a href="https://mapterhorn.com/attribution">Mapterhorn</a>'
  });
  for (const id of [S3D_TRACKS, S3D_STATION_RANGE, S3D_CURTAINS, S3D_AIRSPACE, S3D_TASK, S3D_THERMALS, S3D_WIND, S3D_REPLAY_TRACK, S3D_REPLAY_PROGRESS, S3D_MARKERS]) {
    map3d.addSource(id, { type: 'geojson', data: S3D_EMPTY_FC });
  }
  map3d.addSource(S3D_BULK, {
    type: 'geojson',
    data: S3D_EMPTY_FC,
    cluster: true,
    clusterRadius: 50,
    clusterMaxZoom: S3D_BULK_CLUSTER_MAX_ZOOM
  });
  map3d.setTerrain({ source: S3D_DEM });
  syncClouds3D();
  syncRadar3D();

  map3d.addLayer({
    id: 'ogn-3d-thermals-heat', type: 'heatmap', source: S3D_THERMALS,
    paint: {
      'heatmap-weight': ['coalesce', ['get', 'intensity'], 0.5],
      'heatmap-intensity': 1.1,
      'heatmap-radius': 18,
      'heatmap-opacity': 0.65,
      'heatmap-color': [
        'interpolate', ['linear'], ['heatmap-density'],
        0, 'rgba(56,189,248,0)',
        0.2, '#38bdf8',
        0.5, THEME.yellow,
        0.8, '#f97316',
        1.0, '#ef4444'
      ]
    }
  });
  map3d.addLayer({
    id: 'ogn-3d-airspace-fill', type: 'fill', source: S3D_AIRSPACE,
    paint: { 'fill-color': ['coalesce', ['get', '__color'], THEME.yellow], 'fill-opacity': 0.12 }
  });
  map3d.addLayer({
    id: 'ogn-3d-airspace-line', type: 'line', source: S3D_AIRSPACE,
    paint: { 'line-color': ['coalesce', ['get', '__color'], THEME.yellow], 'line-width': 2, 'line-opacity': 0.7 }
  });
  // Task: cylinders are the ONLY geometry allowed to fill. Course legs must
  // stay hollow even when the route closes back on itself — a MapLibre fill
  // layer otherwise shades the enclosed loop.
  map3d.addLayer({
    id: 'ogn-3d-task-fill', type: 'fill', source: S3D_TASK,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': ['coalesce', ['get', '__color'], '#22c55e'], 'fill-opacity': 0.18 }
  });
  // Cylinder outlines stay solid.
  map3d.addLayer({
    id: 'ogn-3d-task-line', type: 'line', source: S3D_TASK,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'line-color': ['coalesce', ['get', '__color'], '#22c55e'], 'line-width': 2, 'line-opacity': 0.9 }
  });
  // Legs (course): dashed, so a closed loop reads as a route, not an area.
  map3d.addLayer({
    id: 'ogn-3d-task-course', type: 'line', source: S3D_TASK,
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: {
      'line-color': ['coalesce', ['get', '__color'], '#38bdf8'],
      'line-width': 2.4,
      'line-opacity': 0.95,
      'line-dasharray': [3, 2]
    }
  });
  // Direction-of-flight arrows, one per route segment midpoint, rotated to the
  // next turnpoint's bearing (the `arrow` Point features of taskToGeoJSON).
  if (!map3d.hasImage('ogn-task-arrow')) {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 32;
    const g = c.getContext('2d');
    g.translate(16, 16);
    g.beginPath();
    g.moveTo(0, -12); g.lineTo(8.5, 10); g.lineTo(0, 5); g.lineTo(-8.5, 10);
    g.closePath();
    g.fillStyle = '#38bdf8';
    g.strokeStyle = 'rgba(8,15,22,.9)';
    g.lineWidth = 2;
    g.fill(); g.stroke();
    map3d.addImage('ogn-task-arrow', g.getImageData(0, 0, 32, 32));
  }
  map3d.addLayer({
    id: 'ogn-3d-task-arrow', type: 'symbol', source: S3D_TASK,
    filter: ['==', ['get', '__featureType'], 'arrow'],
    layout: {
      'icon-image': 'ogn-task-arrow',
      'icon-rotate': ['get', '__bearingDeg'],
      'icon-rotation-alignment': 'map',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.55, 12, 0.8, 15, 1],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
  // TP diamonds (native symbols, icons rasterised by s3dEnsureTaskPointImage
  // from comp.js): placed with the other task layers, i.e. BELOW the track
  // lines, bulk clusters and the custom Three.js aircraft layer added later —
  // turnpoint markers must never draw over aircraft or tracks (Dec 2026).
  map3d.addLayer({
    id: 'ogn-3d-task-point', type: 'symbol', source: S3D_TASK,
    filter: ['==', ['get', '__featureType'], 'point'],
    layout: {
      'icon-image': ['get', '__icon'],
      'icon-anchor': 'center',
      'icon-size': 0.5,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    }
  });
  // Bulk/cluster zoom task spots: one coloured circle per visible task (the
  // S3D_TASK source carries only bulkspot features while bulk is active;
  // the count text is a DOM label, like the bulk cluster counts).
  map3d.addLayer({
    id: 'ogn-3d-task-bulk', type: 'circle', source: S3D_TASK,
    filter: ['==', ['get', '__featureType'], 'bulkspot'],
    paint: {
      'circle-radius': 11,
      'circle-color': ['coalesce', ['get', '__color'], '#38bdf8'],
      'circle-opacity': 0.95,
      'circle-stroke-width': 2,
      'circle-stroke-color': THEME.bg,
      'circle-stroke-opacity': 0.95
    }
  });
  map3d.addLayer({
    id: 'ogn-3d-wind-fill', type: 'fill', source: S3D_WIND,
    paint: { 'fill-color': ['coalesce', ['get', 'fillColor'], THEME.accent], 'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.07] }
  });
  map3d.addLayer({
    id: 'ogn-3d-wind-line', type: 'line', source: S3D_WIND,
    paint: {
      'line-color': ['coalesce', ['get', 'lineColor'], THEME.accent],
      'line-width': ['coalesce', ['get', 'lineWidth'], 1.2],
      'line-opacity': ['coalesce', ['get', 'lineOpacity'], 0.55]
    }
  });
  // Fallback station reception circle / farthest-heard line for browsers
  // without the three.js custom layer. The custom layer draws these instead.
  map3d.addLayer({
    id: 'ogn-3d-station-range-line', type: 'line', source: S3D_STATION_RANGE,
    paint: {
      'line-color': ['coalesce', ['get', 'color'], THEME.accent],
      'line-width': 2,
      'line-opacity': 0.8,
      'line-dasharray': [3, 3]
    }
  });
  map3d.addLayer({
    id: 'ogn-3d-track-line', type: 'line', source: S3D_TRACKS,
    paint: {
      'line-color': ['coalesce', ['get', 'color'], THEME.accent],
      'line-width': S3D_TRACK_PX,
      'line-opacity': 0.95
    }
  });
  map3d.addLayer({
    id: 'ogn-3d-replay-track-line', type: 'line', source: S3D_REPLAY_TRACK,
    paint: {
      'line-color': ['coalesce', ['get', 'color'], THEME.accent],
      'line-width': S3D_TRACK_PX,
      'line-opacity': 0.5
    }
  });
  map3d.addLayer({
    id: 'ogn-3d-replay-progress-line', type: 'line', source: S3D_REPLAY_PROGRESS,
    paint: {
      'line-color': ['coalesce', ['get', 'color'], THEME.accent],
      'line-width': S3D_PROGRESS_PX,
      'line-opacity': 0.98
    }
  });
  // Low-zoom bulk aircraft: native clustered circles replace hundreds of DOM
  // markers. Individual points stay tiny; clusters grow with their count.
  // A bad paint/layout expression must not abort the rest of this style's
  // layers (ground circles and the custom 3D arrow layer come next).
  try {
    map3d.addLayer({
      id: 'ogn-3d-bulk-points', type: 'circle', source: S3D_BULK,
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': 4,
        'circle-color': ['coalesce', ['get', 'color'], THEME.accent],
        'circle-opacity': 0.9,
        'circle-stroke-width': 1,
        'circle-stroke-color': THEME.bg,
        'circle-stroke-opacity': 0.9
      }
    });
    map3d.addLayer({
      id: 'ogn-3d-bulk-clusters', type: 'circle', source: S3D_BULK,
      filter: ['has', 'point_count'],
      paint: {
        'circle-radius': ['step', ['get', 'point_count'], 10, 10, 13, 25, 16, 50, 21],
        'circle-color': THEME.yellow,
        'circle-opacity': 0.92,
        'circle-stroke-width': 2,
        'circle-stroke-color': THEME.bg,
        'circle-stroke-opacity': 0.95
      }
    });
    // No symbol/count layer here: an external glyph dependency can leave the
    // whole style unloaded (and therefore every native layer invisible).
  } catch (err) {
    console.warn('3D bulk cluster layers could not be added:', err);
  }
  map3d.addLayer({
    id: 'ogn-3d-marker-ground', type: 'circle', source: S3D_MARKERS,
    filter: ['==', ['get', 'role'], 'ground'],
    paint: {
      'circle-radius': 4,
      'circle-color': ['coalesce', ['get', 'color'], THEME.accent],
      'circle-opacity': 0.35,
      'circle-stroke-width': 1,
      'circle-stroke-color': '#0b121a',
      'circle-stroke-opacity': 0.8
    }
  });
  // Real 3D aircraft models and elevated track lines are drawn by a custom
  // WebGL layer; the plain circle above only marks the ground position.
  // The DOM marker hides its svg in CSS while the WebGL model draws; if three.js
  // is unavailable (s3dThree() null) no `s3dArrowLayer` is added, so flag the
  // container and let CSS un-hide the DOM icon as a visible fallback.
  const map3dEl = $('map3d');
  if (s3dThree()) {
    s3dArrowLayer = s3dCreateArrowLayer();
    if (s3dArrowLayer) {
      map3d.addLayer(s3dArrowLayer);
      if (map3dEl) map3dEl.classList.remove('no-3d-webgl');
    } else if (map3dEl) {
      map3dEl.classList.add('no-3d-webgl');
    }
  } else if (map3dEl) {
    map3dEl.classList.add('no-3d-webgl');
  }
  bindWebglContextRecovery(map3d.getCanvas());
  // Keep the availability outline visible above dense marker/cluster layers;
  // the translucent fill stays below them.
  if (map3d.getLayer('ogn-3d-wind-line')) {
    try { map3d.moveLayer('ogn-3d-wind-line'); } catch (err) {}
  }
  s3dMarkerGeoJsonSig = '';
  s3dBulkSig = 'empty';
}

let _ensure3DMapPromise = null;
async function ensure3DMap() {
  if (map3d) return true;
  if (!window.maplibregl || !window.THREE) {
    if (window.__load3DLibs) {
      try {
        _ensure3DMapPromise ||= window.__load3DLibs();
        await _ensure3DMapPromise;
      } catch (err) {
        console.warn('3D libraries failed to load:', err);
        showToast('3D map could not load.');
        return false;
      } finally {
        _ensure3DMapPromise = null;
      }
    }
  }
  if (!window.maplibregl) {
    showToast('3D map could not load.');
    return false;
  }
  registerEsriSatProtocol();
  if (map3d) return true;
  try { await ensureS3DModels(); } catch (err) { console.warn('3D models failed to load:', err); }
  const c = map.getCenter();
  const initialZoom3D = Number.isFinite(pending3DFocusZoom)
    ? Math.max(2, Math.min(18, pending3DFocusZoom))
    : Math.max(2, Math.min(18, map.getZoom() + 1));
  if (map3dBaseKey === 'satellite' && !s3dSatVectorStyleBuilt) {
    try {
      // Bounded wait: a stalled OFM fetch must not block 3D creation (the
      // inline raster-label style is fully usable; the vector upgrade then
      // lands on the next satellite selection instead of a late style swap).
      MAP3D_BASE_STYLES.satellite = await Promise.race([
        buildSatelliteVectorStyle(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('sat-vector budget')), S3D_SAT_VECTOR_BUDGET_MS)),
      ]);
    } catch (_) {}
  }
  try {
    s3dFollowInputBound = false;
    s3dLayerEventsBound = false;
    map3d = new maplibregl.Map({
      container: 'map3d',
      style: MAP3D_BASE_STYLES[map3dBaseKey] || MAP3D_BASE_STYLES.liberty,
      center: [c.lng, c.lat],
      zoom: initialZoom3D,
      pitch: 58,
      bearing: 0,
      maxPitch: 85,
      minZoom: 2,
      maxZoom: 18,
      attributionControl: false,
      antialias: true,
      // Native-resolution rendering so the focused 3D model stays sharp when
      // zoomed in close (see s3dDesiredPixelRatio / S3D_PANEL_LINE_MAX_PX).
      pixelRatio: s3dDesiredPixelRatio(),
      maxCanvasSize: [8192, 8192]
    });
  } catch (err) {
    console.warn('3D map init failed:', err);
    map3d = null;
    showToast('3D map could not start.');
    return false;
  }
  // Bind context-loss recovery NOW, not at 'load' (setup3DLayers): a loss
  // during startup (Android PWA cold launch) must be preventDefault'ed or
  // the context can never be restored and the canvas stays black until a
  // manual refresh. This runs in the same task as the constructor, so no
  // loss event can slip past it.
  bindWebglContextRecovery(map3d.getCanvas());
  // A fresh canvas starts healthy: clear any lost state left over from the
  // previous (recreated) map. A genuinely lost new context re-sets the flag
  // via its own identity-guarded listener above.
  s3dContextLost = false;
  s3dContextLostAtMs = 0;
  s3dMapCreatedAtMs = Date.now();
  s3dNotReadySinceMs = s3dMapCreatedAtMs;
  s3dStyleRetryAtMs = 0;
  s3dScheduleStartupWatchdog();
  // Keep MapLibre's native compass, but host it in the Leaflet control stack so
  // it sits directly under the 2D/3D toggle instead of at the map's bottom-left.
  const compassControl = new maplibregl.NavigationControl({ visualizePitch: true, showCompass: true, showZoom: false });
  compass3DControl.getContainer().appendChild(compassControl.onAdd(map3d));
  map3d.on('style.load', () => {
    apply3DProjectionAndSky();
  });
  map3d.on('load', () => {
    setup3DLayers();
    map3dReady = true;
    s3dClearStartupWatchdog();
    // Only a healthy load resets the recreation budget (mirrors the health
    // check): resetting while lost let lost->recreate->load(lost) loop
    // forever, blanking the map every ~15-20s without ever hitting the cap.
    if (!s3dContextIsLost()) s3dRecreate3DCount = 0;
    s3dNotReadySinceMs = 0;
    if (s3dContextIsLost()) s3dScheduleHealthRecheck(4000);
    resize3D();
    syncAll3DData();
    syncReplayChaseButton(); syncFollowChaseButton();
    if (map3dActive) {
      const c = map.getCenter();
      const leafletZoom = map.getZoom();
      if (s3dRecreatedCamera) {
        // Watchdog recreation: restore the captured camera instead of the
        // Leaflet-mirrored framing.
        const cam = s3dRecreatedCamera;
        s3dRecreatedCamera = null;
        pending3DFocusZoom = null;
        pending3DFocusAddress = null;
        arm3DCameraStop(cam.center[0], cam.center[1], cam.zoom, true);
        map3d.jumpTo({ center: cam.center, zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing });
      } else if (!applyPending3DFocus()) {
        const zoom = consume3DActivationZoom();
        arm3DCameraStop(c.lng, c.lat, zoom, true);
        map3d.jumpTo({ center: [c.lng, c.lat], zoom });
      }
      restoreLeafletZoomFor3DActivation(leafletZoom);
      maybeResetNorthPitchForLowZoom();
      syncAutoGlobeProjection();
    } else {
      s3dRecreatedCamera = null;
      pending3DFocusZoom = null;
      pending3DFocusAddress = null;
    }
  });
  map.on('moveend', () => {
    if (consumeLeafletCameraStop()) return;
    if (map3dPaused || !map3dActive) return;
    sync3DFromLeaflet();
  });
  map.on('zoomend', () => {
    if (Date.now() < suppressFollowZoomSaveUntil) return;
    if (!replayActive && followedAddress && !followChaseActive && !followFpvActive) {
      const z = map.getZoom();
      if (Number.isFinite(z)) followPreferredZoom2D = z;
    }
  });
  map3d.on('moveend', () => {
    if (consume3DCameraStop()) return;
    if (map3dPaused || !map3dActive) return;
    syncLeafletFrom3D();
  });
  map3d.on('zoomend', () => {
    // Crossing the bulk threshold swaps task geometry for bulk spots (and
    // back) at the end of the gesture instead of on the next sync.
    // Volume syncs are signature-guarded: no-ops unless inputs, terrain
    // version or the cull-bounds bucket actually changed.
    sync3DTask();
    sync3DAirspace();
    if (Date.now() < suppressFollowZoomSaveUntil) return;
    if (!replayActive && followedAddress && !followChaseActive && !followFpvActive) {
      const z = map3d.getZoom();
      if (Number.isFinite(z)) followPreferredZoom3D = z;
    }
  });
  // The cinematic toggle's competition branch is viewport-gated (task area):
  // re-evaluate after every camera move in both maps.
  map.on('moveend zoomend', syncCineButton);
  map3d.on('moveend zoomend', syncCineButton);
  // Always flush label/collision work at the end of a camera move, including
  // expected sync moves that the handler above deliberately ignores.
  map3d.on('moveend', () => {
    s3dSetCameraMoving(false);
    flushDeferredRender();
    s3dRunDeferredLabelSync();
    s3dBulkScheduleLabels();
    // Refresh volume culling when the view moved far enough to change the
    // culled set (signature-guarded inside both syncs).
    if (!map3dPaused && map3dActive) {
      sync3DAirspace();
      sync3DTask();
    }
  });
  map3d.on('move', () => {
    s3dSetCameraMoving(true);
    // No marker-motion rAF here: the custom WebGL layer's render() already
    // projects and positions every DOM marker on each MapLibre frame during
    // the gesture, so a second full pass only re-projects the same markers.
    // (s3dScheduleLabelUpdate keeps the motion pass for non-render paths
    // such as terrain refresh.)
    s3dScheduleDeferredLabelSync();
  });
  map3d.on('sourcedata', e => {
    if (e.sourceId !== S3D_DEM) return;
    if (e.isSourceLoaded) s3dMarkTerrainRecovered();
    s3dScheduleTerrainRefreshDebounced();
  });
  map3d.on('error', e => {
    if (s3dIsDemErrorEvent(e)) s3dMarkTerrainDegraded();
  });
  map3d.on('click', e => {
    s3dCloseTaskPopup();
    const origEvent = e?.originalEvent;
    const domTarget = origEvent?.target;
    // A tap on a full 3D DOM marker: on touch/MapLibre gesture paths the
    // element click listener may not fire, so handle it here too.
    const domMarkerEl = domTarget && typeof domTarget.closest === 'function' ? domTarget.closest('.ogn-3d-dom-marker') : null;
    if (domMarkerEl) {
      origEvent.stopPropagation?.();
      const domKey = domMarkerEl.dataset?.s3dKey;
      const domItem = domKey ? map3dDomMarkers.get(domKey) : null;
      if (domItem) {
        const currentLat = Number.isFinite(domItem.lat) ? domItem.lat : e.lngLat.lat;
        const currentLon = Number.isFinite(domItem.lon) ? domItem.lon : e.lngLat.lng;
        const isReplayMarker = typeof domKey === 'string' && (domKey.startsWith('rpts:') || domKey.startsWith('rfocus:'));
        if (typeof replayActive !== 'undefined' && replayActive && isReplayMarker) {
          if (domKey.startsWith('rpts:')) focusReplayAircraft(domItem?.popupData?.address || domKey.slice(5));
          return;
        }
        if (measureMode) { addMeasurePoint(currentLat, currentLon); return; }
        if (domItem?.onClick) domItem.onClick();
        const currentPopup = domItem?.popupData;
        if (currentPopup) {
          const popupAddress = canonicalAddress(currentPopup.address);
          if (popupAddress && !selectedTracks.has(popupAddress)) toggleSelection(popupAddress, false);
          s3dOpenPopupForKey(domKey, currentPopup);
        }
      }
      return;
    }
    // Popup targets the 3D marker, NOT the separate ground shadow
    // (ogn-3d-marker-ground). Query only bulk layers here; full markers
    // come from map3dDomMarkers + altitude-aware s3dProject3DPoint.
    const hit = map3d.queryRenderedFeatures(e.point, {
      layers: ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters']
    })[0];
    const hitLayer = hit?.layer?.id;
    if (hitLayer === 'ogn-3d-bulk-clusters') {
      if (measureMode) {
        const ll = s3dUnproject3DPoint(e.point.x, e.point.y);
        if (ll) addMeasurePoint(ll.lat, ll.lng);
        return;
      }
      const clusterId = hit.properties?.cluster_id;
      const source = map3d.getSource(S3D_BULK);
      if (!source || clusterId == null) return;
      Promise.resolve(source.getClusterExpansionZoom(clusterId)).then(zoom => {
        if (!map3d || !map3dActive) return;
        const center = hit.geometry?.coordinates || [e.lngLat.lng, e.lngLat.lat];
        const nextZoom = Number.isFinite(zoom) ? Math.min(zoom, 18) : Math.min(map3d.getZoom() + 1, 18);
        map3d.easeTo({ center, zoom: nextZoom, duration: 300 });
      }).catch(() => {});
      return;
    }
    if (hitLayer === 'ogn-3d-bulk-points') {
      if (measureMode) {
        const ll = s3dUnproject3DPoint(e.point.x, e.point.y);
        if (ll) addMeasurePoint(ll.lat, ll.lng);
        return;
      }
      // Extra dot `ogn-3d-bulk-points` should not be there / should not open popup.
      // Don't reset bulk data for single points - just select the aircraft.
      // The bulk layer will be refreshed on next sync.
      const address = String(hit.properties?.address || '').toLowerCase();
      if (address) toggleSelection(address, true);
      return;   // never fall through to s3dOpenPopupForKey / never open popup here
    }
    let key = hit?.properties?.id;
    let item = key ? map3dDomMarkers.get(key) : null;
    if (!measureMode && !item) {
      // The ground circle is small and sits below elevated 3D models. Fall back
      // to the nearest projected marker in screen space so clicks on the model
      // still select/open it. Use marker size for pick radius (paragliders are wider).
      let bestDist2 = Infinity;
      for (const [markerKey, candidate] of map3dDomMarkers) {
        if (!Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lon)) continue;
        const cpos = s3dEffectiveMarkerPos(candidate);
        const pt = s3dProject3DPoint(cpos.lon, cpos.lat, cpos.alt, s3dMarkerClearanceForItem(candidate));
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
        const dx = pt.x - e.point.x, dy = pt.y - e.point.y;
        const dist2 = dx * dx + dy * dy;
        const r = Math.max(18, ((candidate.s3dMarkerPx || s3dMarkerPxForType(candidate.s3dType || 0)) || 30) * 0.9);
        if (dist2 <= r * r && dist2 < bestDist2) {
          bestDist2 = dist2;
          key = markerKey;
          item = candidate;
        }
      }
    }
    if (measureMode) {
      const ll = item && Number.isFinite(item.lat) && Number.isFinite(item.lon)
        ? L.latLng(item.lat, item.lon)
        : s3dUnproject3DPoint(e.point.x, e.point.y);
      if (ll) addMeasurePoint(ll.lat, ll.lng);
      return;
    }
    if (typeof replayActive !== 'undefined' && replayActive && typeof key === 'string' &&
        (key.startsWith('rpts:') || key.startsWith('rfocus:'))) {
      if (key.startsWith('rpts:')) focusReplayAircraft(item?.popupData?.address || key.slice(5));
      return;
    }
    if (!item?.popupData) {
      const airspaceHit = map3d.queryRenderedFeatures(e.point, {
        layers: ['ogn-3d-airspace-fill', 'ogn-3d-airspace-line'].filter(id => map3d.getLayer(id))
      })[0];
      const airHits = [];
      const seenAir = new Set();
      const addAirHit = (p) => {
        if (!p) return;
        const name = p.name || p.title;
        if (!name) return;
        const k = `${name}|${airspaceClassRaw(p)}|${p.floorLabel||p.floorM||''}|${p.ceilingLabel||p.ceilingM||''}`;
        if (seenAir.has(k)) return;
        seenAir.add(k);
        airHits.push(p);
      };
      const renderedAir = map3d.queryRenderedFeatures(e.point, {
        layers: ['ogn-3d-airspace-fill', 'ogn-3d-airspace-line'].filter(id => map3d.getLayer(id))
      });
      for (const h of renderedAir) addAirHit(h?.properties);
      if (!airHits.length && airspacePrefs.mode3d !== 'flat' && s3dArrowLayer?.airspaceGroup?.children?.length) {
        try {
          const THREE = s3dThree();
          const canvas = map3d.getCanvas();
          const rect = canvas.getBoundingClientRect();
          const x = ((e.point.x) / rect.width) * 2 - 1;
          const y = -((e.point.y) / rect.height) * 2 + 1;
          if (THREE && s3dLastMainMatrix) {
            // Inverse of the layer's VP matrix maps NDC back to mercator world
            // space. Do NOT use THREE's unproject() with the layer camera: the
            // arrow layer keeps camera.matrixWorld at inv(VP) with an identity
            // projection for its own rendering (re-set every frame), so
            // unproject's extra matrixWorld application collapsed near and far
            // into the same point — a zero-length ray that hit nothing.
            const invVP = new THREE.Matrix4().fromArray(s3dLastMainMatrix).invert();
            const near = new THREE.Vector3(x, y, -1).applyMatrix4(invVP);
            const far = new THREE.Vector3(x, y, 1).applyMatrix4(invVP);
            const ray = new THREE.Raycaster();
            ray.params.Line.threshold = 0.00005;
            ray.set(near, far.sub(near).normalize());
            const targets = s3dArrowLayer.airspaceGroup.children.filter(c => c.isMesh);
            const hits = ray.intersectObjects(targets, false);
            for (const hit of hits) addAirHit(hit?.object?.userData?.airspaceProps);
          }
        } catch (_) {}
      }
      if (airHits.length) {
        for (const [otherKey, st] of map3dDomPopupState.entries()) {
          if (st.popup && st.popup.isOpen()) st.popup.remove();
        }
        const aKey = '__airspace__';
        let st = map3dDomPopupState.get(aKey) || { popup: null, detailsOpen: false, data: null };
        if (!st.popup) st.popup = s3dCreatePopupController(aKey);
        st.data = { lat: e.lngLat.lat, lon: e.lngLat.lng };
        const show = airHits.slice(0, 5);
        const html = show.map(airspacePopupHtml).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">') +
          (airHits.length > show.length ? `<div style="color:var(--muted);font-size:11px">+${airHits.length - show.length} more</div>` : '');
        st.popup.setHTML(html, html);
        st.popup.addTo(map3d);
        map3dDomPopupState.set(aKey, st);
        requestAnimationFrame(() => s3dPositionPopup(st.popup.getElement()));
        return;
      }
      // Competition task 3D hit (flat layers or volume group)
      const taskHits = [];
      const seenTask = new Set();
      const addTaskHit = (p, isPoint = false) => {
        if (!p) return;
        const kind = String(p.kind || p.__kind || '').toUpperCase();
        const name = p.name || kind;
        if (!name) return;
        const k = `${kind}|${name}|${p.tpIndex ?? ''}|${p.radiusM ?? ''}|${isPoint ? 'pt' : ''}`;
        if (seenTask.has(k)) return;
        seenTask.add(k);
        taskHits.push({ kind, name, radiusM: p.radiusM, altM: p.altM, num: p.num ?? null, tpNum: p.tpNum ?? null, tpIndex: p.tpIndex != null ? Number(p.tpIndex) : null, isPoint: !!isPoint });
      };
      for (const h of map3d.queryRenderedFeatures(e.point, { layers: ['ogn-3d-task-fill', 'ogn-3d-task-line', 'ogn-3d-task-course', 'ogn-3d-task-point'].filter(id => map3d.getLayer(id)) })) addTaskHit(h?.properties, h?.layer?.id === 'ogn-3d-task-point');
      if (!taskHits.length && compTaskMode3d() !== 'flat' && s3dArrowLayer?.taskGroup?.children?.length) {
        try {
          const THREE = s3dThree();
          const canvas = map3d.getCanvas();
          const rect = canvas.getBoundingClientRect();
          const x = ((e.point.x) / rect.width) * 2 - 1;
          const y = -((e.point.y) / rect.height) * 2 + 1;
          if (THREE && s3dLastMainMatrix) {
            const invVP = new THREE.Matrix4().fromArray(s3dLastMainMatrix).invert();
            const near = new THREE.Vector3(x, y, -1).applyMatrix4(invVP);
            const far = new THREE.Vector3(x, y, 1).applyMatrix4(invVP);
            const ray = new THREE.Raycaster();
            ray.params.Line.threshold = 0.00005;
            ray.set(near, far.sub(near).normalize());
            const hits = ray.intersectObjects(s3dArrowLayer.taskGroup.children.filter(c => c.isMesh), false);
            for (const hit of hits) addTaskHit(hit?.object?.userData?.taskProps);
          }
        } catch (_) {}
      }
      if (taskHits.length) {
        for (const [otherKey, st] of map3dDomPopupState.entries()) {
          if (st.popup && st.popup.isOpen()) st.popup.remove();
        }
        const tKey = '__task__';
        let st = map3dDomPopupState.get(tKey) || { popup: null, detailsOpen: false, data: null };
        if (!st.popup) st.popup = s3dCreatePopupController(tKey);
        st.data = { lat: e.lngLat.lat, lon: e.lngLat.lng };
        // A diamond (point-symbol) hit wins over the cylinder/course hits at
        // the same spot: its popup already lists every grouped turnpoint.
        const pointHit = taskHits.find(h => h.isPoint && h.tpIndex != null);
        const show = pointHit ? [pointHit] : taskHits.slice(0, 5);
        // One shared TP popup builder (comp.js): TPn titles for TP-kind
        // hits, #diamondnum prefix otherwise. Point hits rebuild the
        // group-aware popup from the task (rendered features can't carry
        // the __group member list). app.js only dedupes/stacks.
        const html = show.map(p => (p.isPoint && p.tpIndex != null ? (taskTpPopupHtmlForIndex?.(p.tpIndex) || taskTpPopupHtml(p)) : taskTpPopupHtml(p))).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">');
        st.popup.setHTML(html, html);
        st.popup.addTo(map3d);
        map3dDomPopupState.set(tKey, st);
        requestAnimationFrame(() => s3dPositionPopup(st.popup.getElement()));
        return;
      }
      if (airspacePrefs.mode3d !== 'flat' && map.hasLayer(airspaceLayer)) {
        console.debug('[airspace3d] no hit', { children: s3dArrowLayer?.airspaceGroup?.children?.length || 0, hasMatrix: !!s3dLastMainMatrix });
      }
      return;
    }
    const popupAddress = canonicalAddress(item.popupData.address);
    if (popupAddress && !selectedTracks.has(popupAddress)) {
      toggleSelection(popupAddress, false);
    }
    s3dOpenPopupForKey(key, item.popupData);
  });
  // setup3DLayers() also runs after every base-style swap; bind the hover/zoom/
  // render listeners once so style changes do not stack duplicate handlers.
  if (!s3dLayerEventsBound) {
    s3dLayerEventsBound = true;
    for (const layerId of ['ogn-3d-bulk-points', 'ogn-3d-bulk-clusters', 'ogn-3d-task-point']) {
      map3d.on('mouseenter', layerId, () => { map3d.getCanvas().style.cursor = 'pointer'; });
      map3d.on('mouseleave', layerId, () => { map3d.getCanvas().style.cursor = ''; });
    }
    // Crossing the LOD threshold must rebuild the marker set; a plain render()
    // may not run again until the next live packet arrives.
    map3d.on('zoom', () => {
      if (!map3dActive || map3dPaused) return;
      syncAutoGlobeProjection();
      if (replayActive) return;
      const active = s3dBulkZoomActive();
      if (active === s3dBulkModeActive) return;
      s3dBulkModeActive = active;
      const list = s3dBulkLastList || filtered();
      sync3DLive(list);
    });
    map3d.on('zoomend', () => {
      syncAutoGlobeProjection();
      maybeResetNorthPitchForLowZoom();
      syncWindFlow();
      if (!map3dPaused) sync3DTracks();
      if (!replayActive) setTimeout(() => { if (!replayActive) s3dInspectFocusedGlider(); }, 260);
    });
    map3d.on('render', () => {
      if (map3dPaused) return;
      if (s3dCameraMoving) {
        // During active camera motion, keep markers attached but skip expensive
        // collision/bulk-label work; moveend performs the full sync.
        s3dScheduleMarkerMotion();
        positionMeasure3D();
      } else {
        s3dScheduleLabelUpdate();
        s3dBulkScheduleLabels();
        positionMeasure3D();
      }
    });
  }
  // Base-style swaps rebuild the style and re-run setup3DLayers(); keep the
  // input listeners single-bound so wheel/drag gestures do not stack up and
  // zoom (or tilt) twice as fast after each style change.
  if (!s3dFollowInputBound) {
    s3dFollowInputBound = true;
    map3d.on('dragstart', () => { pauseFollowCentering(); });
    map3d.on('dragend', () => { endReplayManualPan(); });
    // User input must win over follow easing. Stop the 3D alignment loop in the
    // capture phase, before MapLibre starts its own drag/zoom handlers; otherwise
    // a queued panBy() can cancel the pointer and the map feels dead.
    const pause3DFollow = () => { pauseFollowCentering(); };
    // CC owns the wheel so the per-frame drone jumpTo() cannot cancel MapLibre's
    // scroll-zoom easing. Zoom is applied instantly and remembered as an override.
    // FPV also owns the wheel: the delta rides on the solved zoom as a user
    // offset instead of fighting the per-frame solver.
    const wheel3DFollow = (e) => {
      if (fpvCameraApplicable() && e) {
        const unit = e.deltaMode === 1 ? 1 / 300 : 1 / 450;
        const dz = -Number(e.deltaY || 0) * unit;
        if (dz) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          applyFpvZoomOffset(dz);
        }
        return;
      }
      if (ccCameraApplicable() && e) {
        const unit = e.deltaMode === 1 ? 1 / 300 : 1 / 450;
        const dz = -Number(e.deltaY || 0) * unit;
        if (dz) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          const cur = Number.isFinite(chaseUserZoom) ? chaseUserZoom : (Number(map3d.getZoom?.()) || 0);
          setCcManualZoom(cur + dz);
        }
        return;
      }
      pauseFollowCentering();
      scheduleReplayPanEnd();
    };
    const end3DFollowPan = () => { endReplayManualPan(); };
    // CC tilt: mouse left-drag changes pitch. dragPan is disabled in CC, so this
    // does not fight panning, and the value is remembered for the flight.
    const ccTiltStart = (e) => {
      if (!ccCameraApplicable() || measureMode) return;
      if (e.pointerType !== 'mouse') return;
      if (e.button !== 0) return; // right button = native rotate
      if (ccTiltDrag && ccTiltDrag.id !== e.pointerId) { ccTiltDrag = null; return; }
      ccTiltDrag = {
        id: e.pointerId,
        startY: e.clientY,
        startPitch: Number(map3d.getPitch?.()) || 0,
        moved: false
      };
    };
    const ccTiltMove = (e) => {
      if (!ccTiltDrag || e.pointerId !== ccTiltDrag.id) return;
      if (!ccCameraApplicable()) { ccTiltDrag = null; return; }
      const dy = e.clientY - ccTiltDrag.startY;
      if (!ccTiltDrag.moved && Math.abs(dy) < 3) return;
      ccTiltDrag.moved = true;
      setCcManualPitch(ccTiltDrag.startPitch + dy * 0.45);
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
    };
    const ccTiltEnd = (e) => {
      if (!ccTiltDrag) return;
      if (e && e.pointerId !== undefined && e.pointerId !== ccTiltDrag.id) return;
      ccTiltDrag = null;
    };

    // CC single-finger touch pan: dragPan is disabled in CC (mouse left-drag is
    // reserved for pitch tilt), so provide an explicit touch-pan gesture. During
    // the gesture follow updates are paused (pauseFollowCentering already set the
    // gesture flag); after release CC resumes and reframes behind the aircraft.
    const ccTouchPanStart = (e) => {
      if (!ccCameraApplicable() || measureMode) return;
      if (e.pointerType !== 'touch') return;
      // Second finger means pinch/rotate; let MapLibre touchZoomRotate handle it.
      if ((e.touches && e.touches.length > 1) || (typeof e.isPrimary === 'boolean' && !e.isPrimary)) {
        ccTouchPan = null;
        return;
      }
      if (ccTouchPan && ccTouchPan.id !== e.pointerId) return;
      if (!replayPanStartTarget) replayPanStartTarget = replayCameraCenterNow();
      ccTouchPan = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        moved: false
      };
    };
    const ccTouchPanMove = (e) => {
      if (!ccTouchPan || e.pointerId !== ccTouchPan.id) return;
      if (!ccCameraApplicable()) { ccTouchPan = null; return; }
      const dx = e.clientX - ccTouchPan.lastX;
      const dy = e.clientY - ccTouchPan.lastY;
      if (!dx && !dy) return;
      const totalX = e.clientX - ccTouchPan.startX;
      const totalY = e.clientY - ccTouchPan.startY;
      if (!ccTouchPan.moved && Math.hypot(totalX, totalY) < 3) return;
      ccTouchPan.moved = true;
      ccTouchPan.lastX = e.clientX;
      ccTouchPan.lastY = e.clientY;
      // panBy honors the current bearing/pitch, so the map follows the finger
      // direction even when the chase camera is rotated. Positive offset pans
      // the view in the drag direction (not inverted).
      try { map3d.panBy([dx, dy], { duration: 0 }); } catch (_) {}
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
    };
    const ccTouchPanEnd = (e) => {
      if (!ccTouchPan) return;
      if (e && e.pointerId !== undefined && e.pointerId !== ccTouchPan.id) return;
      ccTouchPan = null;
    };

    const map3dContainer = map3d.getContainer();
    for (const type of ['pointerdown', 'touchstart']) {
      map3dContainer.addEventListener(type, pause3DFollow, { capture: true, passive: true });
    }
    map3dContainer.addEventListener('pointerdown', ccTiltStart, { capture: true, passive: true });
    map3dContainer.addEventListener('pointerdown', ccTouchPanStart, { capture: true, passive: true });
    map3dContainer.addEventListener('touchstart', ccTouchPanStart, { capture: true, passive: true });
    map3dContainer.addEventListener('pointerdown', fpvLookStart, { capture: true, passive: true });
    map3dContainer.addEventListener('touchstart', fpvLookStart, { capture: true, passive: true });
    map3dContainer.addEventListener('wheel', wheel3DFollow, { capture: true, passive: false });
    window.addEventListener('pointermove', ccTiltMove, { capture: true });
    window.addEventListener('pointermove', ccTouchPanMove, { capture: true, passive: false });
    window.addEventListener('touchmove', ccTouchPanMove, { capture: true, passive: false });
    window.addEventListener('pointermove', fpvLookMove, { capture: true, passive: false });
    window.addEventListener('touchmove', fpvLookMove, { capture: true, passive: false });
    map3dContainer.addEventListener('touchmove', fpvPinchMove, { capture: true, passive: false });
    // Pointer/touch release commits the manual offset; wheel has no end event,
    // so scheduleReplayPanEnd() supplies one after the last wheel tick.
    for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) {
      window.addEventListener(type, end3DFollowPan, { passive: true });
      window.addEventListener(type, ccTiltEnd, { passive: true });
      window.addEventListener(type, ccTouchPanEnd, { passive: true });
      window.addEventListener(type, fpvLookEnd, { passive: true });
      window.addEventListener(type, fpvEndPinch, { passive: true });
    }
  }
  return true;
}

function set3DMapPaused(paused) {
  if (!map3d || map3dPaused === paused) return;
  map3dPaused = paused;
  if (paused) {
    stop3DFollowAlign();
    s3dSetCameraMoving(false);
    s3dBulkClearLabels();
    s3dTaskClearLabels();
    if (s3dDeferredSyncTimer !== null) {
      clearTimeout(s3dDeferredSyncTimer);
      s3dDeferredSyncTimer = null;
    }
    // Stop eases and any queued repaint before hiding the canvas.
    try { map3d.stop(); } catch (err) {}
    return;
  }
  // The container was hidden while paused; measure it again and repaint once.
  resize3D();
  // The camera may have jumped while paused (e.g. list-selection focus during
  // the list-exit animation), skipping the zoom handler that flips globe
  // state. Reconcile it now or autoGlobeActive stays stale at the new zoom
  // and markers/models stay hidden until the next manual camera move.
  syncAutoGlobeProjection();
  syncAll3DData();
  try { map3d.triggerRepaint?.(); } catch (err) {}
}

function sync3DMapVisibility() {
  if (!map3d) return;
  const el3d = $('map3d');
  const running = map3dActive && !!el3d && !el3d.hidden &&
    !document.documentElement.classList.contains('list-mode');
  set3DMapPaused(!running);
  syncReplayChaseButton(); syncFollowChaseButton();
}

function resize3D() {
  if (!map3dReady) return;
  requestAnimationFrame(() => {
    // Follow devicePixelRatio changes (e.g. the window moving between
    // monitors) so the canvas keeps rendering at native resolution.
    try {
      const dpr = s3dDesiredPixelRatio();
      if (typeof map3d.getPixelRatio === 'function' &&
          Math.abs((map3d.getPixelRatio() || 1) - dpr) > 0.01) {
        map3d.setPixelRatio(dpr);
      }
    } catch (_) {}
    map3d.resize();
    s3dInvalidateViewportSize();
    s3dScheduleLabelUpdate();
    positionMeasure3D();
  });
}

function sync3DFromLeaflet() {
  if (map3dPaused || !map3dReady || !map3dActive) return;
  // In CC/FPV the 3D chase camera is authoritative; letting a stale hidden
  // Leaflet move drive the 3D camera creates a 2D<->3D feedback loop (zoom
  // rounding every frame), which shows up as camera shake.
  if (replayActive ? (!!replayChaseActive || !!replayFpvActive) : ((!!followChaseActive || !!followFpvActive) && !!followedAddress)) return;
  const c = map.getCenter();
  const zoom = Math.max(2, Math.min(18, map.getZoom() + 1));
  arm3DCameraStop(c.lng, c.lat, zoom);
  map3d.jumpTo({ center: [c.lng, c.lat], zoom });
  s3dScheduleLabelUpdate();
}

function syncLeafletFrom3D() {
  if (map3dPaused || !map3dReady || !map3dActive) return;
  // Symmetric guard: the chase camera owns both maps' framing while active.
  if (replayActive ? (!!replayChaseActive || !!replayFpvActive) : ((!!followChaseActive || !!followFpvActive) && !!followedAddress)) return;
  const c = map3d.getCenter();
  const zoom = Math.max(1, Math.min(18, Math.round(map3d.getZoom() - 1)));
  armLeafletCameraStop(c.lat, c.lng, zoom);
  map.setView([c.lat, c.lng], zoom, { animate: false });
}

function sync3DLive(aircraftList) {
  if (map3dPaused || !map3d || !map3dActive) return;
  const list = aircraftList || [];
  const srcList = list;
  s3dBulkLastList = srcList;
  const bulkMode = s3dBulkZoomActive();
  s3dBulkModeActive = bulkMode;
  // Attribute groups (car + pilot; full-marker mode only, bulk dots are
  // unchanged): grouped members share the representative's DOM marker +
  // count badge.
  const carGroups = bulkMode ? { reps: new Map(), members: new Set() } : allMarkerGroups(srcList);
  if (carGroupExpandedRep && !carGroups.reps.has(carGroupExpandedRep)) carGroupExpandedRep = null;
  if (carGroupExpandedRep && carSpiderZoom != null && map3d?.getZoom?.() != null && Math.abs(map3d.getZoom() - carSpiderZoom) > 0.01) carGroupExpandedRep = null;
  let spiderOffsets = null;
  if (carGroupExpandedRep && carGroups.byRep?.has(carGroupExpandedRep)) {
    const mem = carGroups.byRep.get(carGroupExpandedRep).filter(x => x !== carGroupExpandedRep);
    const R = mem.length <= 2 ? 30 : mem.length <= 5 ? 40 : 48;
    spiderOffsets = new Map();
    mem.forEach((addr, i) => {
      const ang = (-90 + i * (360 / Math.max(1, mem.length))) * Math.PI / 180;
      spiderOffsets.set(addr, { dx: R * Math.cos(ang), dy: R * Math.sin(ang) });
    });
  }
  const seen = new Set();
  const upsertLiveAircraft = (a) => {
    if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
    const key = `live:${a.address}`;
    // Below the LOD threshold only priority aircraft get an expensive DOM
    // marker; the rest go into the clustered native source below.
    const focused = isLiveHudActive(a.address);
    const selected = selectedTracks.has(a.address);
    // Starred keeps its own halo/colour class without counting as selected.
    const starred = buddies.has(a.address);
    const groupCount = carGroups.reps.get(a.address) || 1;
    const iconSig = `${liveMarkerIconSig(a, focused)}_cargrp${groupCount}`;
    const existing = map3dDomMarkers.get(key);
    // markerIcon() serializes SVG + label + HUD. Only rebuild it when the
    // signature changed; otherwise pass null and let the upsert update only
    // position/popup data.
    const iconHtml = existing && existing._iconSig === iconSig
      ? null
      : markerIcon(a, { count: groupCount }).options.html;
    // Stationary-freeze display position (popupData stays raw).
    s3dUpsertDomMarker(key,
      Number.isFinite(a.displayLat) ? a.displayLat : a.lat,
      Number.isFinite(a.displayLon) ? a.displayLon : a.lon,
      a.altitude, iconHtml, a, {
      focused,
      selected,
      starred,
      iconSig,
      // Car markers gate off the WebGL model in the arrow layer (see the
      // isRetrieveMarker gate there) so the DOM car SVG is the 3D marker.
      isCarMarker: carMarkerEligible(a),
      // Walking markers gate off the model the same way (see above).
      isWalkingMarker: walkingMarkerEligible(a),
      carSpiderOffset: spiderOffsets?.get(a.address) || null,
      onClick: () => {
        if (groupCount > 1) {
          if (carGroupExpandedRep === a.address) {
            carGroupExpandedRep = null;
            // fall through: select + popup for the representative itself
          } else {
            carGroupExpandedRep = a.address;
            carSpiderZoom = map3d?.getZoom?.() ?? null;
            const itNow = map3dDomMarkers.get(key);
            if (itNow) itNow._suppressNextPopup = true;
            syncAll3DData();
            return;
          }
        }
        if (!selectedTracks.has(a.address)) toggleSelection(a.address, false);
      }
    });
    seen.add(key);
    return true;
  };
  for (const a of srcList) {
    if (bulkMode && !s3dIsBulkPriority(a)) continue;
    if (carGroups.members.has(a.address) && !spiderOffsets?.has(a.address)) continue;
    // One malformed aircraft must not abort the pass: an exception here used to
    // strand every later aircraft without markers until the next zoom change
    // rebuilt the set.
    try { upsertLiveAircraft(a); }
    catch (err) { console.warn('sync3DLive: marker upsert failed for', a?.address, err); }
  }
  // Safety net: priority aircraft (selected/followed/buddy/pinned) must always
  // own a DOM marker, even when a caller passed a stale or filtered list —
  // syncAll3DData and the bulk-transition handler feed sync3DLive filtered()
  // lists that lack the "selected aircraft stay in the sync" guarantee render()
  // applies. Without this, selecting from the list during a globe/bulk pass
  // could leave the aircraft without a 3D marker until the next zoom change.
  const priorityAddrs = new Set();
  for (const addr of selectedTracks.keys()) priorityAddrs.add(addr);
  if (followedAddress) priorityAddrs.add(canonicalAddress(followedAddress));
  try { for (const addr of pinnedAircraft) priorityAddrs.add(addr); } catch (_) {}
  try { for (const addr of buddies.keys?.() || []) priorityAddrs.add(addr); } catch (_) {}
  for (const addr of priorityAddrs) {
    const key = `live:${addr}`;
    if (seen.has(key)) continue;
    const a = findAircraftByAddress(addr);
    if (a) {
      try {
        if (upsertLiveAircraft(a)) continue;
      } catch (err) { console.warn('sync3DLive: priority marker upsert failed for', addr, err); }
    }
    // No live fix for this priority aircraft right now: keep an existing
    // marker alive rather than letting the removal loop below delete it.
    if (map3dDomMarkers.has(key)) seen.add(key);
  }
  for (const [key, item] of [...map3dDomMarkers.entries()]) {
    if (key.startsWith('live:') && !seen.has(key)) {
      item.el.remove();
      map3dDomMarkers.delete(key);
      s3dMarkerGeometryDirty = true;
    }
  }
  sync3DBulk(srcList, bulkMode);
  s3dScheduleLabelUpdate();
}

function sync3DTracks() {
  if (map3dPaused || !map3dReady) return;
  s3dMarkLines({ tracks: true });
  syncStationRange3D();
  if (replayActive) {
    // Only the replay aircraft's live track is replaced by the replay line;
    // other selected tracks keep their normal 3D visibility.
    const features = [];
    if (!s3dArrowLayer) {
      for (const [address, entry] of selectedTracks.entries()) {
        if (address === replayFollowAddress) continue;
        features.push(...s3dTrackLineFeatures(entry.points, entry.color, true, s3dTrackGapPxFor(address)));
      }
    }
    s3dSetData(S3D_TRACKS, s3dFeatureCollection(features));
    s3dSetData(S3D_CURTAINS, S3D_EMPTY_FC);
    return;
  }
  if (!tracksVisible) {
    s3dSetData(S3D_TRACKS, S3D_EMPTY_FC);
    s3dSetData(S3D_CURTAINS, S3D_EMPTY_FC);
    return;
  }
  const features = [];
  if (!s3dArrowLayer) {
    // Fallback for browsers without three.js.
    const smoothFollow = (!replayActive && followedAddress && !followFpvActive) ? liveFollowSmooth : null;
    const smoothAddr = smoothFollow && Number.isFinite(smoothFollow.lat) && Number.isFinite(smoothFollow.lon)
      ? canonicalAddress(followedAddress) : '';
    const fbFpvAddr = followFpvActive ? canonicalAddress(followedAddress || '') : '';
    const fbFpvFocus = (fbFpvAddr && liveFollowSmooth && liveFollowSmooth.addr === fbFpvAddr)
      ? liveFollowSmooth : null;
    for (const [address, entry] of selectedTracks.entries()) {
      let pts = entry.points;
      if (smoothAddr && address === smoothAddr && pts.length > 0) {
        const last = pts[pts.length - 1];
        pts = pts.slice(0, -1).concat([[smoothFollow.lat, smoothFollow.lon, smoothFollow.alt ?? last?.[2] ?? null, last?.[3] ?? null]]);
      } else if (address !== fbFpvAddr && pts.length > 1) {
        const ex = markers.get(address)?._liveExtrap;
        if (ex && Number.isFinite(ex.lat) && Number.isFinite(ex.lon)) {
          const last = pts[pts.length - 1];
          pts = pts.slice(0, -1).concat([[ex.lat, ex.lon, ex.alt ?? last?.[2] ?? null, last?.[3] ?? null]]);
        }
      }
      if (address === fbFpvAddr && fbFpvFocus) {
        // Trim the front end in FPV here too (no-three.js fallback renderer).
        for (const run of fpvTrimTrackAheadRuns(pts, fbFpvFocus)) {
          features.push(...s3dTrackLineFeatures(run, entry.color, true, s3dTrackGapPxFor(address)));
        }
        continue;
      }
      features.push(...s3dTrackLineFeatures(pts, entry.color, true, s3dTrackGapPxFor(address)));
    }
  }
  s3dSetData(S3D_TRACKS, s3dFeatureCollection(features));
  s3dSetData(S3D_CURTAINS, S3D_EMPTY_FC);
}

function airspaceFilteredGeoJSON() {
  const gj = airspaceLayer.toGeoJSON();
  const features = Array.isArray(gj?.features) ? gj.features : [];
  const out = [];
  for (const f of features) {
    if (!f || f.type !== 'Feature' || !f.geometry) continue;
    const props = { ...(f.properties || {}) };
    const gid = airspaceGroupId(props);
    props.__gid = gid;
    props.__color = airspaceGroupColor(gid);
    const floorM = airspaceAltMeters(props, 'floorM', 0);
    const ceilM = airspaceAltMeters(props, 'ceilingM', 60000);
    props.__floorM = floorM;
    props.__ceilM = ceilM;
    const vis = airspaceFeatureVisible(props);
    props.__visible = vis ? 1 : 0;
    if (!vis) continue;
    out.push({ type: 'Feature', properties: props, geometry: f.geometry });
  }
  return { type: 'FeatureCollection', features: out };
}

function s3dClearAirspaceGroup() {
  const g = s3dArrowLayer?.airspaceGroup;
  if (!g) return;
  while (g.children.length) {
    const c = g.children.pop();
    s3dDisposeObject(c);
  }
}

const s3dVolumeTerrainCache = new Map();
function s3dVolumeTerrainM(lon, lat) {
  const key = `${lat.toFixed(5)},${lon.toFixed(5)}|${s3dTerrainZoomBucket()}|${s3dTerrainVersion}`;
  const hit = s3dVolumeTerrainCache.get(key);
  if (hit !== undefined) return hit;
  const value = s3dTerrainFootprintMaxM(lon, lat);
  if (s3dVolumeTerrainCache.size >= S3D_VOLUME_TERRAIN_CACHE_MAX) {
    let excess = Math.floor(S3D_VOLUME_TERRAIN_CACHE_MAX / 2);
    for (const k of s3dVolumeTerrainCache.keys()) { if (excess-- <= 0) break; s3dVolumeTerrainCache.delete(k); }
  }
  s3dVolumeTerrainCache.set(key, value);
  return value;
}

function s3dAirspaceTerrainFloor(lon, lat, floorM, ref) {
  const base = Number.isFinite(floorM) ? floorM : 0;
  const t = s3dVolumeTerrainM(lon, lat);
  if (t == null || !Number.isFinite(t)) {
    // DEM tile not loaded for this point yet: fall back to the declared
    // floor and flag the build so the terrain refresh rebuilds it later.
    s3dVolumeTerrainMissed = true;
    return Math.max(0, base);
  }
  if (ref === 'AGL') {
    return t + Math.max(Math.max(0, base), S3D_VOLUME_BASE_CLEARANCE_M);
  }
  // GND/SFC floors sit on the terrain; MSL floors keep their altitude where
  // the terrain is lower and drape onto it (plus clearance) where a ridge
  // rises above the floor — a planar rim there would dive underground and
  // break up against the hillside.
  return Math.max(Math.max(0, base), t + S3D_VOLUME_BASE_CLEARANCE_M);
}

// Adaptively densify a closed volume ring ([lon,lat] pairs, last == first)
// for terrain draping: an edge is split at its midpoint when it is longer
// than S3D_VOLUME_RING_MAX_SEG_M or when the rendered floor at the midpoint
// bulges more than S3D_VOLUME_RING_BULGE_M above the edge chord, recursing
// to S3D_VOLUME_RING_MIN_SEG_M. Total points per ring are capped. Returns a
// new closed ring; walls/top/bottom built from it then meet the ground
// continuously instead of chords cutting through intermediate ridges.
// Zoom-aware per-ring densify cap: at wide views a 600 m segment is sub-pixel,
// so densifying every ring to 800 pts (and terrain-sampling each midpoint)
// buys nothing visible. ~800 pts at close zoom, ~120 at continental zoom.
function s3dVolumeRingMaxPts() {
  if (!map3d || !map3dReady) return 200;
  let spanKm = 0;
  try {
    const b = map3d.getBounds?.();
    if (b) {
      const latKm = Math.abs(b.getNorth() - b.getSouth()) * 110.574;
      const lonKm = Math.abs(b.getEast() - b.getWest()) * 111.320 * Math.cos((b.getNorth() + b.getSouth()) / 2 * Math.PI / 180);
      spanKm = Math.max(latKm, lonKm);
    }
  } catch (_) {}
  if (!Number.isFinite(spanKm) || spanKm <= 0) return 200;
  return Math.max(120, Math.min(S3D_VOLUME_RING_MAX_PTS, Math.round(24000 / spanKm)));
}

function s3dDensifyVolumeRing(ring, floorM, ref, maxPtsOverride) {
  if (!Array.isArray(ring) || ring.length < 3) return ring;
  const open = [];
  for (const p of ring) {
    if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) open.push([p[0], p[1]]);
  }
  if (open.length > 1 && open[0][0] === open[open.length - 1][0] && open[0][1] === open[open.length - 1][1]) open.pop();
  const n0 = open.length;
  if (n0 < 3) return ring;
  const floors = open.map(p => s3dAirspaceTerrainFloor(p[0], p[1], floorM, ref));
  const cap = Math.min(S3D_VOLUME_RING_MAX_PTS, s3dVolumeRingMaxPts(), Number.isFinite(maxPtsOverride) ? Math.floor(maxPtsOverride) : Infinity);
  const budget = { left: Math.max(0, cap - n0) };
  const out = [];
  const subdivide = (a, fa, b, fb, depth) => {
    if (depth >= S3D_VOLUME_RING_MAX_DEPTH || budget.left <= 0) return;
    const lenM = distMeters(a[1], a[0], b[1], b[0]);
    if (lenM <= S3D_VOLUME_RING_MIN_SEG_M) return;
    let dLon = b[0] - a[0];
    if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
    const mid = [s3dWrapLon(a[0] + dLon / 2), (a[1] + b[1]) / 2];
    const fm = s3dAirspaceTerrainFloor(mid[0], mid[1], floorM, ref);
    const bulge = fm - (fa + fb) / 2;
    if (lenM <= S3D_VOLUME_RING_MAX_SEG_M && bulge <= S3D_VOLUME_RING_BULGE_M) return;
    budget.left--;
    subdivide(a, fa, mid, fm, depth + 1);
    out.push(mid);
    subdivide(mid, fm, b, fb, depth + 1);
  };
  for (let i = 0; i < n0; i++) {
    const a = open[i], b = open[(i + 1) % n0];
    out.push(a);
    subdivide(a, floors[i], b, floors[(i + 1) % n0], 0);
  }
  out.push(out[0].slice());
  return out;
}

// Builders bracket their work with these (comp.js via ctx getters) so a
// build that sampled any not-yet-loaded DEM tile re-queues a rebuild on the
// next terrain refresh instead of keeping its fallback base.
function s3dVolumeBuildBegin() { s3dVolumeTerrainMissed = false; }
function s3dVolumeBuildEnd() { if (s3dVolumeTerrainMissed) s3dVolumesNeedTerrainRebuild = true; }

// Expanded camera bounds for volume-build culling (pad = one full view span
// per side, so small pans don't churn the culled set). Null = build
// everything (globe, antimeridian-spanning view, map not ready).
function s3dVolumeCullBounds() {
  if (!map3d || !map3dReady || autoGlobeActive) return null;
  let b;
  try { b = map3d.getBounds?.(); } catch (_) { return null; }
  if (!b) return null;
  let w, e, s, n;
  try { w = b.getWest(); e = b.getEast(); s = b.getSouth(); n = b.getNorth(); } catch (_) { return null; }
  if (![w, e, s, n].every(Number.isFinite) || e < w || n < s) return null;
  const padLon = e - w, padLat = n - s;
  return {
    west: Math.max(-180, w - padLon), east: Math.min(180, e + padLon),
    south: Math.max(-90, s - padLat), north: Math.min(90, n + padLat),
  };
}
function s3dVolumeBoundsKey() {
  const b = s3dVolumeCullBounds();
  if (!b) return 'all';
  return [b.west, b.east, b.south, b.north].map(v => Math.round(v * 4) / 4).join(',');
}
function s3dLonLatInBounds(lon, lat, b) {
  return !b || (lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north);
}

// Closed tube geometry along a volume's bottom rim (mercator [x,y,z] points),
// radius sized for a constant screen width via s3dLineRadius (same scheme as
// track tubes). Returns { geom, info } where info feeds s3dResizeThreeLines
// zoom rescaling, or null when a tube cannot be built (1px line fallback).
function s3dVolumeBaseTubeGeom(THREE, botPts, refLat, refLon) {
  if (!THREE?.Vector3 || !THREE?.BufferGeometry || !Array.isArray(botPts)) return null;
  let pts = [];
  for (const p of botPts) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) continue;
    const prev = pts[pts.length - 1];
    if (prev && prev[0] === p[0] && prev[1] === p[1] && prev[2] === p[2]) continue;
    pts.push([p[0], p[1], p[2]]);
  }
  if (pts.length > 1) {
    const f = pts[0], l = pts[pts.length - 1];
    if (f[0] === l[0] && f[1] === l[1] && f[2] === l[2]) pts.pop();
  }
  if (pts.length < 3) return null;
  const lat = Number(refLat), lon = Number(refLon);
  const radius = s3dLineRadius([[Number.isFinite(lat) ? lat : 0, Number.isFinite(lon) ? lon : 0]], S3D_VOLUME_BASE_WIDTH_PX);
  if (!(radius > 0)) return null;
  try {
    // Densified edges can still be long next to a 2px tube radius at high
    // zoom; subdivide (linear midpoints, mercator units) for a smooth rim.
    for (let pass = 0; pass < 3 && pts.length < 2400; pass++) {
      const next = [];
      let split = false;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        next.push(a);
        const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) > radius * 6) {
          next.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
          split = true;
        }
      }
      pts = next;
      if (!split) break;
    }
    const n = pts.length, radial = 5;
    const V3 = THREE.Vector3;
    const centersV = pts.map(p => new V3(p[0], p[1], p[2]));
    const tangents = [], normals = [], binormals = [];
    for (let i = 0; i < n; i++) {
      const t = centersV[(i + 1) % n].clone().sub(centersV[(i - 1 + n) % n]);
      if (t.lengthSq() < 1e-20) return null;
      tangents.push(t.normalize());
    }
    // Parallel-transport frames along the loop (cheaper and twist-stable
    // vs TubeGeometry's Frenet frames + arc-length getPointAt sampling).
    let n0 = new V3().crossVectors(tangents[0], new V3(0, 0, 1));
    if (n0.lengthSq() < 1e-12) n0 = new V3().crossVectors(tangents[0], new V3(0, 1, 0));
    if (n0.lengthSq() < 1e-20) return null;
    normals.push(n0.normalize());
    for (let i = 1; i < n; i++) {
      const proj = normals[i - 1].clone().sub(tangents[i].clone().multiplyScalar(normals[i - 1].dot(tangents[i])));
      if (proj.lengthSq() < 1e-20) {
        proj.crossVectors(tangents[i], new V3(0, 0, 1));
        if (proj.lengthSq() < 1e-20) proj.crossVectors(tangents[i], new V3(0, 1, 0));
      }
      normals.push(proj.normalize());
    }
    // Closure: distribute the transported-around-the-loop twist mismatch.
    {
      const t0 = tangents[0];
      const endProj = normals[n - 1].clone().sub(t0.clone().multiplyScalar(normals[n - 1].dot(t0)));
      if (endProj.lengthSq() > 1e-20) {
        endProj.normalize();
        const angle = Math.atan2(new V3().crossVectors(normals[0], endProj).dot(t0), normals[0].dot(endProj));
        for (let i = 1; i < n; i++) normals[i].applyAxisAngle(tangents[i], -angle * (i / n));
      }
    }
    for (let i = 0; i < n; i++) binormals.push(new V3().crossVectors(tangents[i], normals[i]).normalize());
    const centers = new Float32Array(n * 3);
    const pos = new Float32Array(n * radial * 3);
    for (let i = 0; i < n; i++) {
      const c = centersV[i], N = normals[i], B = binormals[i];
      centers[i * 3] = c.x; centers[i * 3 + 1] = c.y; centers[i * 3 + 2] = c.z;
      for (let j = 0; j < radial; j++) {
        const a = (j / radial) * Math.PI * 2, ca = Math.cos(a) * radius, sa = Math.sin(a) * radius;
        const o = (i * radial + j) * 3;
        pos[o] = c.x + N.x * ca + B.x * sa;
        pos[o + 1] = c.y + N.y * ca + B.y * sa;
        pos[o + 2] = c.z + N.z * ca + B.z * sa;
      }
    }
    const idx = new Uint32Array(n * radial * 6);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n;
      for (let j = 0; j < radial; j++) {
        const j2 = (j + 1) % radial;
        const a = i * radial + j, b = i2 * radial + j, c2 = i2 * radial + j2, d = i * radial + j2;
        idx[k++] = a; idx[k++] = b; idx[k++] = c2; idx[k++] = a; idx[k++] = c2; idx[k++] = d;
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    return {
      geom,
      info: {
        centers,
        basePositions: Float32Array.from(pos),
        baseRadius: radius,
        currentRadius: radius,
        baseZoom: map3d?.getZoom?.() ?? 14,
        ringStride: radial * 3,
      },
    };
  } catch (_) { return null; }
}

// Shared volume mesh assembly for airspace polygons and task cylinders:
// draped base/top vertices, indexed wall strip, triangulated cap, top rim
// line and 2px base-rim tube (1px line fallback). Callers own ring
// preparation (simplify/densify/culling/budgets) and pass per-mesh userData
// slots so click hit-testing and live-opacity walks keep their shapes.
function s3dBuildVolumeRingMeshes({ parent, ring, floorM, floorRef, ceilM, ceilGapM = 10, color, wallAlpha, capAlpha, outlineAlpha, orderOff = 0, userData = {} }) {
  const THREE = s3dThree();
  const Mc = window.maplibregl?.MercatorCoordinate;
  if (!THREE || !Mc || !parent || !Array.isArray(ring)) return false;
  const n = ring.length - 1; // excluding duplicate closing point
  if (n < 3) return false;
  const top = new Array(n);
  const bot = new Array(n);
  for (let i = 0; i < n; i++) {
    const lon = ring[i][0], lat = ring[i][1];
    const fM = s3dAirspaceTerrainFloor(lon, lat, floorM, floorRef);
    const cM = Math.max(fM + ceilGapM, ceilM);
    const mcB = Mc.fromLngLat([lon, lat], fM);
    const mcT = Mc.fromLngLat([lon, lat], cM);
    if (!mcB || !mcT) return false;
    bot[i] = [mcB.x, mcB.y, mcB.z];
    top[i] = [mcT.x, mcT.y, mcT.z];
  }
  const applyUserData = (mesh, slot) => { if (slot) Object.assign(mesh.userData, slot); };

  // walls: indexed strip (shared bot/top vertices) with smooth normals,
  // no per-quad facet seams.
  const wallPos = [];
  for (let i = 0; i < n; i++) wallPos.push(bot[i][0], bot[i][1], bot[i][2]);
  for (let i = 0; i < n; i++) wallPos.push(top[i][0], top[i][1], top[i][2]);
  const wallIdx = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    wallIdx.push(i, j, n + j, i, n + j, n + i);
  }
  if (wallPos.length) {
    const wallGeom = new THREE.BufferGeometry();
    wallGeom.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wallGeom.setIndex(wallIdx);
    wallGeom.computeVertexNormals();
    const wallMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: wallAlpha, side: THREE.DoubleSide, depthWrite: false });
    const wallMesh = new THREE.Mesh(wallGeom, wallMat);
    wallMesh.renderOrder = -0.5 + orderOff;
    applyUserData(wallMesh, userData.wall);
    parent.add(wallMesh);
  }

  // top cap triangulation in local 2D (lon,lat)
  try {
    const pts2 = ring.slice(0, n).map(p => new THREE.Vector2(p[0], p[1]));
    const tris = THREE.ShapeUtils.triangulateShape(pts2, []);
    if (Array.isArray(tris) && tris.length) {
      const capPos = [];
      for (const tri of tris) {
        for (const idx of tri) {
          const t = top[idx];
          if (t) capPos.push(t[0], t[1], t[2]);
        }
      }
      if (capPos.length) {
        const capGeom = new THREE.BufferGeometry();
        capGeom.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
        capGeom.computeVertexNormals();
        const capMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: capAlpha, side: THREE.DoubleSide, depthWrite: false });
        const capMesh = new THREE.Mesh(capGeom, capMat);
        capMesh.renderOrder = -0.5 + orderOff;
        applyUserData(capMesh, userData.cap);
        parent.add(capMesh);
      }
    }
  } catch (_) {}

  // outline (top and bottom). The bottom rim is a 2px depth-tested tube —
  // fat enough in world units at z8 to stay continuous, and correctly
  // occluded by aircraft models/terrain. (A depthTest:false ghost pass was
  // tried and removed: it painted over 3D markers.) No vertical edges.
  const topPos = [], botPos = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    topPos.push(top[i][0], top[i][1], top[i][2], top[j][0], top[j][1], top[j][2]);
    botPos.push(bot[i][0], bot[i][1], bot[i][2], bot[j][0], bot[j][1], bot[j][2]);
  }
  if (topPos.length) {
    const lineGeom = new THREE.BufferGeometry();
    lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(topPos, 3));
    const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: outlineAlpha, depthWrite: false });
    const line = new THREE.LineSegments(lineGeom, lineMat);
    line.renderOrder = -0.4 + orderOff;
    applyUserData(line, userData.top);
    parent.add(line);
  }
  if (botPos.length) {
    // Base rim as a 2px tube (screen-constant via s3dResizeThreeLines),
    // depth-tested. Falls back to a 1px line when a tube cannot be built.
    const tubeData = s3dVolumeBaseTubeGeom(THREE, bot, ring[0][1], ring[0][0]);
    if (tubeData) {
      const botTube = new THREE.Mesh(tubeData.geom, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: outlineAlpha, depthWrite: false, side: THREE.DoubleSide }));
      botTube.renderOrder = -0.4 + orderOff;
      applyUserData(botTube, userData.base);
      botTube.userData.lineGeom = tubeData.info;
      parent.add(botTube);
    } else {
      const botGeom = new THREE.BufferGeometry();
      botGeom.setAttribute('position', new THREE.Float32BufferAttribute(botPos, 3));
      const botMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: outlineAlpha, depthWrite: false });
      const botLine = new THREE.LineSegments(botGeom, botMat);
      botLine.renderOrder = -0.4 + orderOff;
      applyUserData(botLine, userData.baseLine);
      parent.add(botLine);
    }
  }
  return true;
}

function s3dBuildAirspaceVolumes(fc) {
  const THREE = s3dThree();
  const Mc = window.maplibregl?.MercatorCoordinate;
  const group = s3dArrowLayer?.airspaceGroup;
  if (!THREE || !Mc || !group) return;
  s3dVolumeBuildBegin();
  s3dClearAirspaceGroup();
  const cullBounds = s3dVolumeCullBounds();
  const features = Array.isArray(fc?.features) ? fc.features.slice() : [];
  const prio = { controlled: 0, restricted: 1, glider: 2, other: 3 };
  features.sort((a,b) => (prio[a?.properties?.__gid] ?? 9) - (prio[b?.properties?.__gid] ?? 9));
  const maxFeatures = 400;
  let count = 0;
  let ptsBudget = S3D_VOLUME_BUILD_MAX_PTS;
  for (const f of features) {
    if (count >= maxFeatures) break;
    const geom = f?.geometry;
    const props = f?.properties || {};
    if (!geom) continue;
    const polys = geom.type === 'Polygon' ? [geom.coordinates]
      : geom.type === 'MultiPolygon' ? geom.coordinates
      : [];
    const color = new THREE.Color(s3dResolveColor(props.__color || airspaceFeatureColor(props), THEME.yellow));
    // Honest 0-100% (same scheme as task volumes): cap takes the fill
    // value verbatim; walls reach 1.0 at fill=1 (0.7 + 0.3*fill factor).
    const baseAlpha = Math.max(0.02, Math.min(1, Number(airspacePrefs.fillOpacity) || 0.12));
    const outlineAlpha = Math.max(0.05, Math.min(1, Number(airspacePrefs.outlineOpacity) || 0.7));
    const floorRef = String(props.floorRef || (props.__floorM <= 0 ? 'GND' : 'MSL')).toUpperCase();
    const ceilM = Math.max(0, Number(props.__ceilM ?? props.ceilingM ?? 3000));
    let floorM = Math.max(0, Number(props.__floorM ?? props.floorM ?? 0));
    for (const poly of polys) {
      if (!Array.isArray(poly) || !poly.length) continue;
      const outer = Array.isArray(poly[0]) ? poly[0] : [];
      if (outer.length < 3) continue;
      // simplify ring for perf
      const step = outer.length > 120 ? Math.ceil(outer.length / 120) : 1;
      let ring = [];
      let bbW = Infinity, bbE = -Infinity, bbS = Infinity, bbN = -Infinity;
      for (let i = 0; i < outer.length; i += step) {
        const p = outer[i];
        if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
          ring.push([p[0], p[1]]);
          if (p[0] < bbW) bbW = p[0];
          if (p[0] > bbE) bbE = p[0];
          if (p[1] < bbS) bbS = p[1];
          if (p[1] > bbN) bbN = p[1];
        }
      }
      if (ring.length < 3) continue;
      // Viewport culling: skip polygons entirely outside the expanded view
      // bounds (before the expensive densify/terrain work). Rebuilds are
      // sig-guarded and re-triggered on moveend when the set changes.
      if (cullBounds && (bbE < cullBounds.west || bbW > cullBounds.east || bbN < cullBounds.south || bbS > cullBounds.north)) continue;
      count++;
      const first = ring[0], last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      // Drape the base onto terrain: densify long/high-bulge edges so the
      // bottom rim follows intermediate ridges instead of cutting through.
      ring = s3dDensifyVolumeRing(ring, floorM, floorRef, ptsBudget);
      ptsBudget -= ring.length;
      s3dBuildVolumeRingMeshes({
        parent: group,
        ring,
        floorM, floorRef, ceilM,
        ceilGapM: 10,
        color,
        wallAlpha: baseAlpha * (0.7 + 0.3 * baseAlpha),
        capAlpha: baseAlpha,
        outlineAlpha,
        orderOff: 0,
        userData: {
          wall: { airspaceProps: props, airspaceKind: 'wall' },
          cap: { airspaceProps: props, airspaceKind: 'cap' },
          top: { airspaceProps: props },
          base: { airspaceProps: props, airspaceKind: 'base' },
          baseLine: { airspaceProps: props },
        },
      });
      if (count >= maxFeatures) break;
    }
  }
  s3dVolumeBuildEnd();
}

// Signature guard: sync3DAirspace is called from many events (activation,
// resume, style swaps, moveend/zoomend for culling); rebuilding identical
// geometry each time wastes the densify/sample/tube work. The signature
// covers mode, prefs, terrain version (volumes), cull-bounds bucket
// (volumes) and the filtered feature set; the arrow-layer identity catches
// style-swap recreation.
let s3dAirspaceSyncSig = '';
let s3dAirspaceSyncLayer = null;
// Pre-signature checked BEFORE building the filtered GeoJSON (the fc build
// itself iterates every airspace feature, so the full-sig check below alone
// still paid that per moveend/zoomend). Covers everything the fc depends
// on besides geometry: mode, outline/fill prefs, the class+altitude
// visibility prefs, and the airspace data version (bumped in
// renderAirspaceLayer, the single choke point for data changes).
let s3dAirspaceDataVersion = 0;
let s3dAirspacePreSig = '';
// Volumes rebuild coalescing: terrain-version bumps during a DEM tile flood
// (and pan-bucket crossings) arrive in bursts; rebuilding the whole volume
// set synchronously per burst stalls the main thread for seconds on dense
// files. Defer to >=1200ms after the last build with one trailing rebuild.
let s3dAirspaceVolLastBuildMs = 0;
let s3dAirspaceVolRetryTimer = null;
let s3dAirspaceVolForce = false;
function s3dAirspaceFcSig(fc) {
  const parts = [];
  for (const f of fc?.features || []) {
    const p = f?.properties || {};
    let first = '';
    try {
      const c = f.geometry?.type === 'MultiPolygon' ? f.geometry.coordinates?.[0]?.[0]?.[0] : f.geometry?.coordinates?.[0]?.[0];
      if (Array.isArray(c)) first = c[0] + ',' + c[1];
    } catch (_) {}
    parts.push([p.__gid, p.__floorM, p.__ceilM, p.__color, p.floorRef, p.name, first].map(v => v ?? '').join(':'));
  }
  return parts.join(';');
}

function sync3DAirspace() {
  if (!map3dReady) return;
  const active = map.hasLayer(airspaceLayer);
  if (!active) {
    s3dAirspaceSyncSig = '';
    s3dAirspaceSyncLayer = null;
    s3dAirspacePreSig = '';
    s3dSetData(S3D_AIRSPACE, S3D_EMPTY_FC);
    s3dClearAirspaceGroup();
    return;
  }
  const mode = airspacePrefs.mode3d === 'flat' ? 'flat' : 'volumes';
  const layerNow = s3dArrowLayer || null;
  {
    const visKey = JSON.stringify([airspacePrefs.groups, airspacePrefs.classes, airspacePrefs.minAltM, airspacePrefs.maxAltM]);
    const preSig = mode === 'flat'
      ? ['flat', airspacePrefs.fillOpacity, airspacePrefs.outlineOpacity, airspacePrefs.outlineWidth, s3dAirspaceDataVersion, visKey].join('|')
      : ['vol', airspacePrefs.fillOpacity, airspacePrefs.outlineOpacity, airspacePrefs.outlineWidth, s3dAirspaceDataVersion, visKey, s3dTerrainVersion, s3dVolumeBoundsKey()].join('|');
    if (preSig === s3dAirspacePreSig && layerNow === s3dAirspaceSyncLayer) return;
    if (mode === 'volumes' && layerNow === s3dAirspaceSyncLayer && !s3dAirspaceVolForce) {
      const nowMs = Date.now();
      if (nowMs - s3dAirspaceVolLastBuildMs < 1200) {
        if (!s3dAirspaceVolRetryTimer) {
          s3dAirspaceVolRetryTimer = setTimeout(() => {
            s3dAirspaceVolRetryTimer = null;
            s3dAirspaceVolForce = true;
            sync3DAirspace();
          }, 1200 - (nowMs - s3dAirspaceVolLastBuildMs));
        }
        return;
      }
    }
    s3dAirspaceVolForce = false;
    if (mode === 'volumes') s3dAirspaceVolLastBuildMs = Date.now();
    s3dAirspacePreSig = preSig;
  }
  const fc = airspaceFilteredGeoJSON();
  const fcSig = s3dAirspaceFcSig(fc);
  const sig = mode === 'flat'
    ? ['flat', airspacePrefs.fillOpacity, airspacePrefs.outlineOpacity, airspacePrefs.outlineWidth, fcSig].join('|')
    : ['vol', airspacePrefs.fillOpacity, airspacePrefs.outlineOpacity, airspacePrefs.outlineWidth, s3dTerrainVersion, s3dVolumeBoundsKey(), fcSig].join('|');
  if (sig === s3dAirspaceSyncSig && layerNow === s3dAirspaceSyncLayer) return;
  s3dAirspaceSyncSig = sig;
  s3dAirspaceSyncLayer = layerNow;
  if (mode === 'flat') {
    s3dClearAirspaceGroup();
    s3dSetData(S3D_AIRSPACE, fc);
    try { if (map3d.getLayer('ogn-3d-airspace-fill')) map3d.setPaintProperty('ogn-3d-airspace-fill', 'fill-opacity', Math.max(0, airspacePrefs.fillOpacity)); } catch(_) {}
    try { if (map3d.getLayer('ogn-3d-airspace-fill')) map3d.setPaintProperty('ogn-3d-airspace-fill', 'fill-color', ['coalesce', ['get','__color'], THEME.yellow]); } catch(_) {}
    try { if (map3d.getLayer('ogn-3d-airspace-line')) map3d.setPaintProperty('ogn-3d-airspace-line', 'line-opacity', Math.max(0, airspacePrefs.outlineOpacity)); } catch(_) {}
    try { if (map3d.getLayer('ogn-3d-airspace-line')) map3d.setPaintProperty('ogn-3d-airspace-line', 'line-width', Math.max(0.5, airspacePrefs.outlineWidth)); } catch(_) {}
    try { if (map3d.getLayer('ogn-3d-airspace-line')) map3d.setPaintProperty('ogn-3d-airspace-line', 'line-color', ['coalesce', ['get','__color'], THEME.yellow]); } catch(_) {}
  } else {
    const canBuild = !!(s3dThree() && window.maplibregl?.MercatorCoordinate && s3dArrowLayer?.airspaceGroup);
    if (!canBuild) {
      // Fallback to flat if three.js layer not ready.
      s3dAirspaceSyncSig = '';
      s3dAirspacePreSig = '';
      s3dSetData(S3D_AIRSPACE, fc);
      try { if (map3d.getLayer('ogn-3d-airspace-fill')) map3d.setPaintProperty('ogn-3d-airspace-fill', 'fill-opacity', Math.max(0, airspacePrefs.fillOpacity)); } catch(_) {}
      try { if (map3d.getLayer('ogn-3d-airspace-fill')) map3d.setPaintProperty('ogn-3d-airspace-fill', 'fill-color', ['coalesce', ['get','__color'], THEME.yellow]); } catch(_) {}
      try { if (map3d.getLayer('ogn-3d-airspace-line')) map3d.setPaintProperty('ogn-3d-airspace-line', 'line-opacity', Math.max(0, airspacePrefs.outlineOpacity)); } catch(_) {}
      try { if (map3d.getLayer('ogn-3d-airspace-line')) map3d.setPaintProperty('ogn-3d-airspace-line', 'line-width', Math.max(0.5, airspacePrefs.outlineWidth)); } catch(_) {}
      try { if (map3d.getLayer('ogn-3d-airspace-line')) map3d.setPaintProperty('ogn-3d-airspace-line', 'line-color', ['coalesce', ['get','__color'], THEME.yellow]); } catch(_) {}
    } else {
      s3dSetData(S3D_AIRSPACE, S3D_EMPTY_FC);
      s3dBuildAirspaceVolumes(fc);
    }
  }
}

function sync3DThermals(points) {
  if (!map3dReady) return;
  const anyActive = map.hasLayer(thermalLayer) || map.hasLayer(thermal1hLayer);
  if (!anyActive || !Array.isArray(points) || !points.length) {
    s3dSetData(S3D_THERMALS, S3D_EMPTY_FC);
    return;
  }
  const features = points
    .filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(p => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p[1], p[0]] },
      properties: { intensity: Number.isFinite(p[2]) ? p[2] : 0.5 }
    }));
  s3dSetData(S3D_THERMALS, s3dFeatureCollection(features));
}

function sync3DWindAloft() {
  if (!map3dReady) return;
  if (!map.hasLayer(windAloftLayer)) { s3dSetData(S3D_WIND, S3D_EMPTY_FC); return; }
  const data = window._windAloft3DGeoJSON;
  s3dSetData(S3D_WIND, data && Array.isArray(data.features) ? data : S3D_EMPTY_FC);
}

// Aircraft type for a replay marker: IGC track type, then the type resolved by
// the replay payload server-side, then the live record, then cached DDB info.
function replayMarkerType(address, baseAc, replayType, igcTrack) {
  if (igcTrack) return igcTrack.aircraftType || 0;
  const fromReplay = Number(replayType);
  if (Number.isFinite(fromReplay) && fromReplay > 0) return fromReplay;
  const live = getResolvedType(baseAc || {});
  if (live) return live;
  const hex = aircraftHexId(address) || String(address || '').toLowerCase();
  const cachedType = Number(ddbCache.get(hex)?.ddbAircraftType);
  return Number.isFinite(cachedType) && cachedType > 0 ? cachedType : 0;
}

function sync3DReplayPoints() {
  if (map3dPaused || !map3d || !map3dActive || !replayActive) return;
  const seen = new Set();
  let changed = false;
  for (const p of replayPoints || []) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    if (replayFollowAddress && replayDeviceKey(p.id) === replayDeviceKey(replayFollowAddress)) continue;
    const key = `rpts:${p.id}`;
    seen.add(key);
    const addr = String(p.id).toLowerCase();
    const selAddr = findAircraftByAddress(addr)?.address || canonicalAddress(addr);
    const baseAc = findAircraftByAddress(addr);
    const igcTrack = (replaySource === 'igc') ? igcTracks.get(p.id) : null;
    const selectedColor = igcTrack ? igcTrack.color : (aircraftColorOverride(selAddr) || selectedTracks.get(selAddr)?.color || replayColorFor(addr));
    // Selection is manual in replay: only aircraft the user actually selected
    // get the halo, always-on label and full model. Others use the normal
    // unselected treatment.
    const selected = selectedTracks.has(selAddr);
    const course = Number.isFinite(p.course) ? p.course : (baseAc?.course ?? null);
    const iconSig = `${p.id}|${p.label ?? ''}|${selectedColor}`;
    // Identity/appearance only: lat/lon/alt/ts/course are mutated in place
    // every frame by updateReplayFieldMarkers() and moved by
    // sync3DReplayFieldPositions(), so including them here made every marker
    // re-upsert (popup rebuild + label re-schedule) on every single frame.
    const replaySig = [
      p.id, p.label ?? '',
      selectedColor, selected ? '1' : '0',
      baseAc?.type ?? '', p.type ?? '', baseAc?.snr ?? '', baseAc?.receiver ?? '',
      igcTrack ? `igc${igcTrack.aircraftType}` : ''
    ].join('|');
    const existing = map3dDomMarkers.get(key);
    if (existing && existing.replaySig === replaySig) continue;
    changed = true;
    const name = esc(p.label);
    const iconHtml = selectedColor
      ? `<div class="glider-wrap" style="${markerColorStyle(selectedColor)}"><div class="glider-label" title="${name}"><span class="label-name">${name}</span></div></div>`
      : `<div class="glider-wrap" style="${markerColorStyle(THEME.yellow)}"><div class="glider-label" title="${name}"><span class="label-name">${name}</span></div></div>`;
    const popupObj = {
      lat: p.lat,
      lon: p.lon,
      id: p.id,
      liveLabel: p.label,
      address: addr,
      altitude: p.alt ?? null,
      speed: Number.isFinite(p.speed) ? p.speed * 3.6 : null,
      course,
      climb: p.climb ?? null,
      snr: baseAc?.snr ?? null,
      weather: baseAc?.weather ?? null,
      type: replayMarkerType(addr, baseAc, p.type, igcTrack),
      receiver: baseAc?.receiver ?? '',
      aprsPacket: baseAc?.aprsPacket || '',
      aprsReceivedAt: p.ts || '',
      receivedAtMs: (Number(p.ts) || 0) * 1000,
      selected
    };
    s3dUpsertDomMarker(key, p.lat, p.lon, p.alt, iconHtml, popupObj, {
      iconSig,
      replaySig,
      selected,
      onClick: () => {
        // Tap toggles manual selection (halo + track), even in IGC replay.
        toggleSelection(igcTrack ? (igcTrack.id || addr) : addr, false);
        sync3DReplayPoints();
      }
    });
    // Replay markers carry their own class so the always-on label rule can
    // target them without touching the shared show-name/collision logic.
    const rpItem = map3dDomMarkers.get(key);
    if (rpItem) rpItem.el.classList.add('s3d-replay-point');
  }
  for (const [key, item] of [...map3dDomMarkers.entries()]) {
    if (key.startsWith('rpts:') && !seen.has(key)) {
      item.el.remove();
      map3dDomMarkers.delete(key);
      s3dMarkerGeometryDirty = true;
      changed = true;
    }
  }
  if (changed) s3dScheduleLabelUpdate();
}

// Per-frame pose update for the non-focused replay fleet. sync3DReplayPoints()
// still owns creation/labels/colours on slice loads; this path only moves
// existing markers, so it skips markerIcon(), innerHTML and popup rebuilds.
function sync3DReplayFieldPositions(entries) {
  if (map3dPaused || !map3dActive || !replayActive || !Array.isArray(entries)) return;
  let changed = false;
  for (const e of entries) {
    if (!e || !Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    const item = map3dDomMarkers.get(`rpts:${e.id}`);
    if (!item) continue;
    const alt = Number.isFinite(e.alt) ? e.alt : null;
    if (item.lat === e.lat && item.lon === e.lon && item.alt === alt) continue;
    item.lat = e.lat;
    item.lon = e.lon;
    item.alt = alt;
    // Force the projection cache to re-project this marker on the next frame.
    item.s3dProjFrame = -1;
    if (item.popupData) {
      const p = item.popupData;
      p.lat = e.lat;
      p.lon = e.lon;
      p.altitude = alt;
      if (Number.isFinite(e.course)) p.course = e.course;
      if (Number.isFinite(e.speed)) p.speed = e.speed * 3.6;
      if (Number.isFinite(e.climb)) p.climb = e.climb;
      if (Number.isFinite(e.ts)) p.receivedAtMs = e.ts * 1000;
    }
    changed = true;
  }
  if (changed) {
    try { map3d?.triggerRepaint?.(); } catch (_) {}
  }
}

function sync3DReplayFocus(pos) {
  if (map3dPaused || !map3d || !map3dActive) return;
  const key = 'rfocus:active';
  if (!pos || !replayActive || !replayFollowAddress) {
    const existing = map3dDomMarkers.get(key);
    if (existing) { existing.el.remove(); map3dDomMarkers.delete(key); s3dMarkerGeometryDirty = true; }
    return;
  }
  const label = esc(replayFocusLabel());
  const baseAc = findAircraftByAddress(replayFollowAddress);
  const igcTrack = (replaySource === 'igc') ? igcTracks.get(replayFollowAddress) : null;
  const replayEntry = (replayPoints || []).find(p => p.id === replayFollowAddress);
  const addr = replayFollowAddress.toLowerCase();
  const selAddr = canonicalAddress(addr);
  const selected = selectedTracks.has(selAddr);
  const course = Number.isFinite(pos.course) ? pos.course : (baseAc?.course ?? null);
  const metricsText = replayFocusMetricsText(pos);
  const replayColor = igcTrack ? igcTrack.color : (aircraftColorOverride(selAddr) || selectedTracks.get(selAddr)?.color || replayColorFor(replayFollowAddress));
  const iconSig = `${label}|${metricsText}|${replayColor}|${selected ? '1' : '0'}|${pos.noFix ? '1' : '0'}`;
  const iconHtml = `<div class="glider-wrap focused" style="${markerColorStyle(replayColor)}"><div class="glider-label" title="${label}"><span class="label-name">${label}</span></div>${focusHudHtml(metricsText)}</div>`;
  const popupObj = {
    ...(baseAc || {}),
    lat: pos.lat,
    lon: pos.lon,
    id: replayFollowAddress,
    liveLabel: baseAc?.liveLabel || replayFocusLabel(),
    address: addr,
    altitude: pos.alt ?? baseAc?.altitude ?? null,
    speed: pos.speed != null ? pos.speed * 3.6 : (baseAc?.speed ?? null),
    climb: pos.climb != null ? Number(pos.climb.toFixed(1)) : (baseAc?.climb ?? null),
    course,
    snr: baseAc?.snr ?? null,
    receiver: baseAc?.receiver ?? '',
    type: replayMarkerType(addr, baseAc, replayEntry?.type, igcTrack),
    selected,
    receivedAtMs: (Number(pos.ts) || Math.floor(replayTsMs / 1000)) * 1000
  };
  s3dUpsertDomMarker(key, pos.lat, pos.lon, pos.alt, iconHtml, popupObj, {
    focused: true,
    selected,
    iconSig,
    onClick: () => {
      if (igcTrack) {
        focusReplayAircraft(igcTrack.id || addr, { pan: true });
      } else {
        if (!selectedTracks.has(addr)) toggleSelection(addr, false);
      }
    }
  });
  const item = map3dDomMarkers.get(key);
  if (item) {
    item.el.classList.toggle('no-replay-fix', !!pos.noFix);
    item.el.classList.toggle('replay-interpolated', !!pos.interpolated);
  }
  s3dScheduleLabelUpdate();
  try { if (map3dActive) map3d?.triggerRepaint?.(); } catch (_) {}
}

// Coalesce 3D line geometry rebuilds into one pass per frame. Several
// independent callers (live data ticks, follow smoothing, zoom, terrain
// refresh) can mark dirty for the same frame; without this they each rebuild
// the same tubes.
let s3dLineFlushRaf = null;
const s3dLineDirty = { tracks: false, progress: false };
let s3dPendingProgress = null;

function s3dMarkLines(flags = {}) {
  if (flags.tracks) s3dLineDirty.tracks = true;
  if (flags.progress) s3dLineDirty.progress = true;
  if (s3dLineFlushRaf !== null) return;
  s3dLineFlushRaf = requestAnimationFrame(() => {
    s3dLineFlushRaf = null;
    const dirty = { tracks: s3dLineDirty.tracks, progress: s3dLineDirty.progress };
    s3dLineDirty.tracks = false;
    s3dLineDirty.progress = false;
    if (!map3dReady || map3dPaused) { s3dPendingProgress = null; return; }
    if (dirty.tracks) s3dSyncThreeLines();
    if (dirty.progress) {
      const segs = s3dPendingProgress;
      s3dPendingProgress = null;
      if (segs) s3dApplyReplayProgress(segs);
    }
  });
}

function sync3DReplayTrack() {
  if (map3dPaused || !map3dReady) return;
  s3dMarkLines({ tracks: true });
  if (!tracksVisible) {
    s3dSetData(S3D_REPLAY_TRACK, S3D_EMPTY_FC);
    s3dSetData(S3D_CURTAINS, S3D_EMPTY_FC);
    return;
  }
  s3dSetData(S3D_REPLAY_TRACK, S3D_EMPTY_FC);
  s3dSetData(S3D_CURTAINS, S3D_EMPTY_FC);
}

function sync3DReplayProgress(perSegment) {
  if (map3dPaused || !map3dReady) return;
  s3dPendingProgress = Array.isArray(perSegment) ? perSegment : [];
  s3dMarkLines({ progress: true });
}

// The replay progress line grows every ~100 ms. Rebuilding a tube for the whole
// flown path each time reshapes/recolours it (arc-length resampling) and shows
// as shimmer. Freeze the historical prefix in coarse steps and rebuild only a
// short head tube per update; one prefix tube + one head tube per track.
const s3dProgressFreeze = new Map();
const S3D_PROGRESS_HEAD_POINTS = 12;
const S3D_PROGRESS_HEAD_STEP = 16;

function s3dFreezeProgressSegments(segs) {
  const seen = new Set();
  const out = [];
  for (const seg of segs) {
    const pts = Array.isArray(seg) ? seg : (seg?.points || []);
    if (!Array.isArray(pts) || pts.length < 2) continue;
    const baseKey = Array.isArray(seg) ? `prog:${pts[0]?.[3] ?? 0}` : `prog:${seg.id || ''}:${pts[0]?.[3] ?? 0}`;
    seen.add(baseKey);
    let state = s3dProgressFreeze.get(baseKey);
    if (!state) { state = { count: 0, prefix: [] }; s3dProgressFreeze.set(baseKey, state); }
    const target = Math.max(0, pts.length - S3D_PROGRESS_HEAD_POINTS);
    // Advance the frozen prefix in steps; reset on seek/reverse/window change.
    if (target < state.count || target - state.count >= S3D_PROGRESS_HEAD_STEP) {
      state.count = target;
      state.prefix = pts.slice(0, target);
    }
    const head = pts.slice(Math.max(0, state.count - 1));
    const mk = (points, suffix) => Array.isArray(seg)
      ? points
      : { ...seg, points, key: `${seg.key || baseKey}:${suffix}` };
    if (state.prefix.length >= 2) out.push(mk(state.prefix, 'p'));
    if (head.length >= 2) out.push(mk(head, 'h'));
  }
  for (const key of s3dProgressFreeze.keys()) {
    if (!seen.has(key)) s3dProgressFreeze.delete(key);
  }
  return out;
}

function s3dApplyReplayProgress(perSegment) {
  if (map3dPaused || !map3dReady) return;
  if (replayActive && replayFpvActive) {
    s3dSyncThreeProgress([]);
    s3dSetData(S3D_REPLAY_PROGRESS, S3D_EMPTY_FC);
    return;
  }
  const segs = Array.isArray(perSegment) ? perSegment.map(pts => Array.isArray(pts) ? pts.slice() : pts) : [];
  for (let i = segs.length - 1; i >= 0; i--) {
    if (Array.isArray(segs[i]) && segs[i].length >= 2) {
      segs[i] = trimTrackEndByPx(segs[i], s3dTrackGapPxFor(replayFollowAddress));
      break;
    }
  }
  s3dSyncThreeProgress(s3dFreezeProgressSegments(segs));
  if (!tracksVisible) {
    s3dSetData(S3D_REPLAY_PROGRESS, S3D_EMPTY_FC);
    return;
  }
  const features = [];
  if (!s3dArrowLayer) {
    const fallbackColor = aircraftColorOverride(replayFollowAddress) || selectedTracks.get(replayFollowAddress)?.color || THEME.accent;
    for (const seg of segs) {
      // IGC progress segments carry per-track colours, while server replay
      // segments are plain point arrays.
      const pts = Array.isArray(seg) ? seg : (seg?.points || []);
      const color = (!Array.isArray(seg) && seg?.color) || fallbackColor;
      if (pts.length >= 2) features.push(...s3dTrackLineFeatures(pts, color, false));
    }
  }
  s3dSetData(S3D_REPLAY_PROGRESS, s3dFeatureCollection(features));
}

function sync3DReplayMode(on) {
  if (on) {
    s3dClearDomMarkers('live:');
    if (map3dReady) {
      s3dSetData(S3D_TRACKS, S3D_EMPTY_FC);
      s3dBulkReset();
    }
  } else {
    s3dClearDomMarkers('rpts:');
    s3dClearDomMarkers('rfocus:');
    s3dPendingProgress = null;
    s3dLineDirty.progress = false;
    s3dProgressFreeze.clear();
    if (map3dReady) {
      s3dSyncThreeProgress([]);
      for (const id of [S3D_REPLAY_TRACK, S3D_REPLAY_PROGRESS, S3D_CURTAINS]) {
        s3dSetData(id, S3D_EMPTY_FC);
      }
      sync3DLive(filtered());
      sync3DTracks();
    }
  }
}

function sync3DSatLabels() {
  if (!map3d || !map3dReady) return;
  const on = typeof satelliteLabelsLayer !== 'undefined' && map.hasLayer(satelliteLabelsLayer);
  try {
    // Same switch drives both label implementations: the vector
    // satlabel-* layers once the satellite style is upgraded, or the
    // Esri raster fallback layer before that / if the fetch failed.
    for (const id of s3dSatLabelLayerIds) {
      if (map3d.getLayer(id)) map3d.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    }
  } catch (_) {}
}

function syncAll3DData() {
  if (map3dPaused || !map3d || !map3dActive) return;
  if (map3dReady) {
    sync3DAirspace();
    sync3DTask();
    sync3DWindAloft();
    sync3DThermalsFromActive();
    sync3DSatLabels();
    upsertLastKnownAlert3D();
  }
  syncClouds3D();
  syncRadar3D();
  if (replayActive) {
    s3dClearDomMarkers('live:');
    if (map3dReady) {
      s3dBulkReset();
      sync3DTracks();
      sync3DReplayTrack();
      updateReplayProgressLine(performance.now(), true);
    }
    sync3DReplayPoints();
    updateReplayFocusMarker();
  } else {
    s3dClearDomMarkers('rpts:');
    s3dClearDomMarkers('rfocus:');
    s3dPendingProgress = null;
    s3dLineDirty.progress = false;
    s3dProgressFreeze.clear();
    if (map3dReady) {
      s3dSyncThreeProgress([]);
      for (const id of [S3D_REPLAY_TRACK, S3D_REPLAY_PROGRESS, S3D_CURTAINS]) {
        s3dSetData(id, S3D_EMPTY_FC);
      }
      sync3DTracks();
    }
    sync3DLive(filtered());
  }
}

function set3DBaseStyle(key) {
  if (!MAP3D_BASE_STYLES[key] || map3dBaseKey === key) return;
  const seq = ++s3dStyleSwapSeq;
  const prevKey = map3dBaseKey;
  const prevStyle = MAP3D_BASE_STYLES[prevKey] || MAP3D_BASE_STYLES.liberty;
  map3dBaseKey = key;
  savedBaseLayer = VIEW3D_TO_BASE[key] || savedBaseLayer;
  updateMapAttribution();
  if (!map3d) return;
  map3dReady = false;
  s3dNotReadySinceMs = Date.now();
  s3dStyleRetryAtMs = 0;
  // Clear terrain before swapping styles; MapLibre cannot recompile the DEM
  // shader while its source is being removed by setStyle().
  try { map3d.setTerrain(null); } catch (err) {}
  let recovering = false;
  const sourceFor = k => (k === 'topo' ? 'opentopo' : k === 'satellite' ? 'esri' : 'openmaptiles');

  const waitForStyle = (targetKey, allowRecovery) => {
    const expectedSource = sourceFor(targetKey);
    let attempts = 0;
    const finish = () => {
      if (seq !== s3dStyleSwapSeq || !map3d) return;
      let style = null;
      try { style = map3d.getStyle(); } catch (err) {
        if (allowRecovery && !recovering) recover('getStyle failed', err);
        return;
      }
      let loaded = false;
      try { loaded = !!map3d.isStyleLoaded?.(); } catch (err) {}
      if (!loaded || !style?.sources?.[expectedSource]) {
        // A stalled style must not leave map3dReady false forever.
        if (++attempts >= 60) {
          if (allowRecovery && !recovering) recover('style did not finish loading');
          else showToast('Could not switch 3D map style. Reload the page to restore 3D.');
          return;
        }
        setTimeout(finish, 100);
        return;
      }
      try {
        setup3DLayers();
      } catch (err) {
        if (allowRecovery && !recovering) recover('layer setup failed', err);
        else showToast('Could not set up 3D map layers. Reload the page to restore 3D.');
        return;
      }
      map3dReady = true;
      syncAll3DData();
    };
    setTimeout(finish, 100);
  };

  const recover = (reason, err) => {
    if (seq !== s3dStyleSwapSeq || !map3d || recovering) return;
    recovering = true;
    console.warn('3D base style swap failed:', reason, err || '');
    map3dBaseKey = prevKey;
    let retries = 0;
    const applyRecovery = () => {
      if (seq !== s3dStyleSwapSeq || !map3d) return;
      try { map3d.setTerrain(null); } catch (e) {}
      try {
        // Force a clean rebuild of the previous style, including custom layers.
        map3d.setStyle(prevStyle, { diff: false });
      } catch (restoreErr) {
        if (++retries < 5) {
          setTimeout(applyRecovery, 200);
          return;
        }
        console.warn('3D style recovery failed:', restoreErr);
        showToast('Could not restore the 3D map style. Reload the page to recover.');
        // Last chance: if the previous style is actually loaded, keep 3D usable.
        try {
          const style = map3d.getStyle();
          if (map3d.isStyleLoaded?.() && style?.sources?.[sourceFor(prevKey)]) {
            setup3DLayers();
            map3dReady = true;
            syncAll3DData();
          }
        } catch (e) {}
        return;
      }
      waitForStyle(prevKey, false);
    };
    applyRecovery();
  };

  // Force a clean rebuild instead of a diff: the old style still contains the
  // custom DEM/GeoJSON sources that would otherwise collide with setup3DLayers().
  const applyStyle = () => {
    if (seq !== s3dStyleSwapSeq || !map3d) return;
    try {
      map3d.setStyle(MAP3D_BASE_STYLES[key], { diff: false });
    } catch (err) {
      recover('setStyle threw', err);
      return;
    }
    waitForStyle(key, true);
  };
  if (key === 'satellite' && !s3dSatVectorStyleBuilt) {
    // Upgrade sat3d labels to vector before applying; a fetch failure
    // keeps the inline Esri raster-label fallback style.
    Promise.race([
      buildSatelliteVectorStyle(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('sat-vector budget')), S3D_SAT_VECTOR_BUDGET_MS)),
    ])
      .then(constructed => { MAP3D_BASE_STYLES.satellite = constructed; })
      .catch(() => {})
      .finally(applyStyle);
  } else {
    applyStyle();
  }
}

const ViewModeControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-view3d');
    const button = L.DomUtil.create('button', 'leaflet-control-view3d-btn', container);
    button.type = 'button';
    button.textContent = '2D';
    button.title = '2D map active — tap for 3D terrain';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', 'false');
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);
    L.DomEvent.on(button, 'click', event => {
      L.DomEvent.preventDefault(event);
      toggle3DView();
    });
    this._button = button;
    return container;
  }
});
const view3DModeControl = new ViewModeControl().addTo(map);

// The native MapLibre compass is appended here when the 3D map is created, so
// it stacks immediately below the 2D/3D/Globe toggle and is hidden in 2D mode.
const Compass3DControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-compass3d');
    container.hidden = !map3dActive;
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.disableScrollPropagation(container);
    return container;
  }
});
const compass3DControl = new Compass3DControl().addTo(map);

// Unselect-all lives in the same top-right stack as the compass, directly
// below it, and is only shown while at least one aircraft is selected.
const MapUnselectAllControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-unselect-all');
    const button = L.DomUtil.create('button', 'leaflet-control-unselect-all-btn', container);
    button.type = 'button';
    button.id = 'mapUnselectAllBtn';
    button.hidden = true;
    button.innerHTML = UNSELECT_ALL_ICON;
    button.setAttribute('aria-label', 'Unselect all aircraft');
    button.title = 'Unselect all aircraft';
    container.hidden = true;
    L.DomEvent.disableClickPropagation(container);
    this._button = button;
    this._container = container;
    return container;
  }
});
const mapUnselectAllControl = new MapUnselectAllControl().addTo(map);

function syncViewModeControl() {
  const button = view3DModeControl?._button;
  if (!button) return;
  const is3D = map3dActive;
  const isGlobe = is3D && autoGlobeActive;
  const label = is3D ? '3D' : '2D';
  button.innerHTML = `<span class="mode-btn-main">${label}</span>` +
    `<span class="mode-btn-dots" aria-hidden="true">` +
    `<span class="mode-dot${!is3D ? ' on' : ''}"></span>` +
    `<span class="mode-dot${is3D && !isGlobe ? ' on' : ''}"></span>` +
    `<span class="mode-dot globe${isGlobe ? ' on' : ''}"></span>` +
    `</span>`;
  button.title = isGlobe
    ? 'Globe view (auto) active — tap for 2D map'
    : is3D ? '3D terrain view active — tap for 2D map' : '2D map active — tap for 3D terrain';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(is3D ? '3d' : '2d'));
  button.classList.toggle('active', is3D);
  button.classList.toggle('globe', isGlobe);

  const compass = compass3DControl.getContainer();
  if (compass) compass.hidden = !is3D;
}

let _setViewModeBusy = false;
async function setViewMode(nextMode) {
  // No manually-settable globe mode: a stray 'globe' request just turns
  // 3D on, and auto-globe follows from zoom alone.
  const normalizedMode = (nextMode === '3d' || nextMode === 'globe' || nextMode === true) ? '3d' : '2d';
  const turningOn = normalizedMode === '3d';
  if (turningOn === map3dActive && viewMode3D === normalizedMode) return;
  if (_setViewModeBusy) return;
  const el3d = $('map3d');

  // MapLibre measures its container on init, so reveal it before creating the map.
  if (turningOn && !map3d) el3d.hidden = false;
  if (turningOn) {
    _setViewModeBusy = true;
    try {
      if (!(await ensure3DMap())) {
        if (!map3d) el3d.hidden = true;
        return;
      }
    } finally {
      _setViewModeBusy = false;
    }
  }

  const was3D = map3dActive;
  viewMode3D = normalizedMode;
  map3dActive = turningOn;
  savedViewMode = viewMode3D;
  saveMenuPrefs();

  el3d.hidden = !map3dActive;
  $('mapWrap').classList.toggle('view3d', map3dActive);
  syncTrackLayersOnMap();
  sync3DMapVisibility();
  if (map3dActive) s3dCheck3DHealth('activate');
  syncReplayChaseButton(); syncFollowChaseButton();
  syncMeasureCursor();
  renderMeasure();

  if (map3dActive) {
    if (!was3D) {
      // Leaflet's popup pane is reparented above the map, so hiding the map pane
      // alone would leave 2D popups floating over the 3D canvas.
      for (const popup of [...openPopups]) {
        try { map.closePopup(popup); } catch (err) {}
      }
      openPopups.clear();
      popupMoveSnapshot = null;
      set3DBaseStyle(BASE_TO_3D[currentLayerSelection().baseLayer] || 'liberty');
      resize3D();
    }
    let activeZoom = Number.isFinite(Number(pending3DFocusZoom))
      ? Math.max(2, Math.min(18, Number(pending3DFocusZoom)))
      : (Number.isFinite(Number(map3d?.getZoom?.()))
          ? Number(map3d.getZoom())
          : Math.max(2, Math.min(18, map.getZoom() + 1)));
    if (map3dReady && !was3D) {
      const c = map.getCenter();
      const leafletZoom = map.getZoom();
      if (!applyPending3DFocus(true)) {
        const zoom = consume3DActivationZoom();
        activeZoom = zoom;
        arm3DCameraStop(c.lng, c.lat, zoom, true);
        map3d.jumpTo({ center: [c.lng, c.lat], zoom });
      } else {
        activeZoom = map3d.getZoom?.() ?? activeZoom;
      }
      restoreLeafletZoomFor3DActivation(leafletZoom);
      maybeResetNorthPitchForLowZoom();
    }
    autoGlobeActive = Number.isFinite(Number(activeZoom)) &&
      Number(activeZoom) < GLOBE_BLEND_MERCATOR_ZOOM;
    s3dBulkFallback = false;
    s3dBulkModeActive = false;
    s3dBulkReset();
    s3dInvalidateTerrainCaches();
    $('mapWrap').classList.toggle('view-globe', autoGlobeActive);
    syncViewModeControl();
    apply3DProjectionAndSky();
    // Defer expensive operations to avoid UI lag during rapid toggling
    if (viewModeSwitchTimer) {
      clearTimeout(viewModeSwitchTimer);
    }
    viewModeSwitchPending = true;
    viewModeSwitchTimer = setTimeout(() => {
      viewModeSwitchPending = false;
      if (map3dActive && map3dReady) {
        syncAll3DData();
        positionMeasure3D();
        updateMeasureReadout();
      }
      s3dInvalidateTerrainCaches();
    }, 100);  // Debounce by 100ms
  } else {
    // Leaving 3D while CC/FPV was driving: do one final Leaflet sync so the 2D
    // map resumes at the last 3D view (the live sync is guarded in chase modes).
    if (was3D && map3dReady) {
      try {
        const c = map3d.getCenter();
        if (c) map.setView([c.lat, c.lng], Math.max(1, Math.min(18, Math.round(map3d.getZoom() - 1))), { animate: false });
      } catch (_) {}
    }
    autoGlobeActive = false;
    $('mapWrap').classList.remove('view-globe');
    syncViewModeControl();
    apply3DProjectionAndSky();
    for (const st of map3dDomPopupState.values()) {
      if (st.popup && st.popup.isOpen()) st.popup.remove();
    }
    disableReplayCameraMode({ noCamera: true });
    disableFollowCameraMode({ noCamera: true });
    syncWatchHud();
    // 2D task layer must re-evaluate the bulk-spot state for the restored
    // Leaflet zoom (the moveend from setView above is not guaranteed).
    syncTaskLayer?.();
    syncReplayChaseButton(); syncFollowChaseButton();
    if (replayActive) {
      if (!map.hasLayer(replayGroup)) replayGroup.addTo(map);
      if (!map.hasLayer(replayFocusGroup)) replayFocusGroup.addTo(map);
      if (tracksVisible && !map.hasLayer(replayTrackGroup)) replayTrackGroup.addTo(map);
      updateReplayFocusMarker();
    } else if (followedAddress) {
      const fa = findAircraftByAddress(followedAddress);
      if (fa && Number.isFinite(fa.lat) && Number.isFinite(fa.lon)) {
        map.setView([fa.lat, fa.lon], Math.max(map.getZoom(), FOLLOW_START_ZOOM), { animate: false });
      }
    }
    requestAnimationFrame(() => map.invalidateSize({ pan: false, animate: false }));
  }
  syncWindFlow();
}

function toggle3DView() {
  // Button toggles 2D <-> 3D only. Auto globe in 3D is preserved by zoom logic.
  if (viewMode3D === '2d') {
    setViewMode('3d');
  } else {
    setViewMode('2d');
  }
}

window.addEventListener('resize', resize3D);

let lastBottomBarSpace = -1;
let lastPopupMaxH = null;
let emergencyBannerDismissedSig = null;
// Debounce view mode switches to avoid excessive data re-sync
let viewModeSwitchPending = false;
let viewModeSwitchTimer = null;

function syncBottomBarOffset() {
  const wrap = $('mapWrap');
  const bar = visibleBottomBarEl();
  const hasBar = !!bar;
  wrap.classList.toggle('has-bottom-bar', hasBar);

  // On mobile the replay bar floats over the map; shrinking the map would leave a dark
  // empty band between the map and the aircraft sidebar. Only shrink on desktop.
  // The scroll-to-list button stays pinned to the bottom of the map (CSS), so an
  // expanded mobile bar can cover it — the bottom-edge swipe is the other way in.
  const overlayBar = window.matchMedia('(max-width:800px)').matches;
  let space = 0;
  if (hasBar && !overlayBar) {
    const wrapRect = wrap.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    space = Math.max(0, Math.ceil(wrapRect.bottom - barRect.top + 8));
  }

  const spaceChanged = space !== lastBottomBarSpace;
  if (spaceChanged) {
    wrap.style.setProperty('--bottom-bar-space', `${space}px`);
    lastBottomBarSpace = space;
  }

  const mapRect = $('map').getBoundingClientRect();
  const popupMaxH = hasBar ? `${Math.max(0, Math.floor(mapRect.height - 44))}px` : null;
  if (popupMaxH !== lastPopupMaxH) {
    if (popupMaxH) wrap.style.setProperty('--popup-max-h', popupMaxH);
    else wrap.style.removeProperty('--popup-max-h');
    lastPopupMaxH = popupMaxH;
  }

  requestAnimationFrame(() => {
    // Replaying calls this every frame. Resizing MapLibre when the map size did
    // not actually change fires movestart continuously and blocks drag-pan.
    if (spaceChanged) {
      map.invalidateSize({ pan: false, animate: false });
      resize3D();
    }
    keepPopupAboveBottomBar();
    s3dRepositionOpenPopups();
  });
}

function syncUnitButtons() {
  $('presetMetricBtn').classList.toggle('active', isMetricPreset());
  $('presetAviationBtn').classList.toggle('active', isAviationPreset());
  $('presetUsBtn').classList.toggle('active', isUsPreset());
  $('unitAltBtn').textContent = `Alt: ${altUnit === 'ft' ? 'ft' : 'm'}`;
  $('unitSpeedBtn').textContent = `Speed: ${speedUnit === 'kt' ? 'kt' : speedUnit === 'mph' ? 'mph' : 'km/h'}`;
  $('unitTempBtn').textContent = `Temp: ${tempUnit === 'f' ? '°F' : '°C'}`;
  $('unitClimbBtn').textContent = `Vario: ${climbUnit === 'fpm' ? 'fpm' : 'm/s'}`;
  syncVarioLegend();
  updateFilterBadge();
  syncScaleControl();
  renderMeasure();
}

function applyUnitPreset(mode) {
  if (mode === 'aviation') {
    altUnit = 'ft'; speedUnit = 'kt'; tempUnit = 'f'; climbUnit = 'fpm';
  } else if (mode === 'us') {
    altUnit = 'ft'; speedUnit = 'mph'; tempUnit = 'f'; climbUnit = 'fpm';
  } else {
    altUnit = 'm'; speedUnit = 'kmh'; tempUnit = 'c'; climbUnit = 'mps';
  }
  saveMenuPrefs();
  syncUnitButtons();
  render();
}

map.on('zoomend moveend resize', () => scheduleMarkerLabelUpdate(true));
map.on('zoomend resize', () => keepPopupAboveBottomBar());
map.on('move zoom zoomanim resize zoomend viewreset', syncRaisedPopupPane);
window.addEventListener('resize', syncBottomBarOffset);

// MarkerCluster removes child markers on zoom/move, and Leaflet closes their popups on
// layer removal. Remember open popups across the move and reopen any that were only
// closed by that internal removal. A real close-button click removes it from the set.
const openPopups = new Set();
let mapMoving = false;
let popupMoveSnapshot = null;
G.openPopups = openPopups;
Object.defineProperty(G, 'popupMoveSnapshot', { get(){ return popupMoveSnapshot; }, set(v){ popupMoveSnapshot = v; }, configurable: true });

// Eagerly forget popups whose source layer is gone. Checking only at moveend
// would let a detached marker be reopened after render() replaced it.
function forgetPopupForMarker(marker) {
  for (const popup of openPopups) if (popup._source === marker) openPopups.delete(popup);
  if (popupMoveSnapshot) {
    for (const popup of popupMoveSnapshot) if (popup._source === marker) popupMoveSnapshot.delete(popup);
  }
}

// A snapshot popup is only restored if its marker still exists and is visible
// (markercluster may have collapsed it into a parent cluster during the move).
function popupSourceStillAlive(popup) {
  const src = popup._source;
  if (!src) return true; // map-level popup, e.g. the shared-link message
  if (src._trackerMarker || src._isEmergency) {
    let found = false;
    for (const m of markers.values()) if (m === src) { found = true; break; }
    if (!found) return false;
    if (clusterGroup.hasLayer(src)) {
      try { return clusterGroup.getVisibleParent(src) === src; } catch (e) { return false; }
    }
    return true;
  }
  if (src._searchResult) {
    for (const m of searchResultMarkers.values()) if (m === src) return true;
    return false;
  }
  return true;
}

map.getContainer().addEventListener('click', event => {
  if (!event.target.closest?.('.leaflet-popup-close-button')) return;
  const popupEl = event.target.closest('.leaflet-popup');
  for (const popup of openPopups) {
    if (popup.getElement() === popupEl) openPopups.delete(popup);
  }
}, true);
map.on('movestart', () => {
  mapMoving = true;
  popupMoveSnapshot = new Set(openPopups);
});
map.on('zoomstart', () => {
  if (popupMoveSnapshot) return;
  mapMoving = true;
  popupMoveSnapshot = new Set(openPopups);
});
map.on('moveend', () => {
  mapMoving = false;
  flushDeferredRender();
  if (popupMoveSnapshot) {
    for (const popup of popupMoveSnapshot) {
      if (!popup._map && popupSourceStillAlive(popup)) map.openPopup(popup);
    }
    popupMoveSnapshot = null;
  }
});

// Tracker markers center themselves via centerPopupInView(); keep all other popups clear of the bottom bar.
map.on('popupopen', e => {
  // Leaflet's autoClose removes the visible popup, but a popup that closes
  // during a map move is otherwise remembered and could be restored later.
  // Forget every other popup here so only the newest one survives.
  for (const other of [...openPopups]) {
    if (other === e.popup) continue;
    openPopups.delete(other);
    if (popupMoveSnapshot) popupMoveSnapshot.delete(other);
    if (other._map) map.closePopup(other);
  }
  openPopups.add(e.popup);
  bringToFront(map.getPane('popupPane'));
  if (e.popup?._source?._data) maybePrefetchSoundingForPopup(e.popup._source._data);
  if (e.popup?._source?._trackerMarker) return;
  requestAnimationFrame(() => keepPopupAboveBottomBar(e.popup.getElement()));
});
map.on('popupclose', e => {
  if (!mapMoving) openPopups.delete(e.popup);
});

const thermalLayer = L.heatLayer([], { radius: 18, blur: 14, maxZoom: 14, gradient: {0.2:'#38bdf8', 0.5:THEME.yellow, 0.8:'#f97316', 1.0:'#ef4444'} });
thermalLayer._thermalHours = 6;
const thermal1hLayer = L.heatLayer([], { radius: 18, blur: 14, maxZoom: 14, gradient: {0.2:'#38bdf8', 0.5:THEME.yellow, 0.8:'#f97316', 1.0:'#ef4444'} });
thermal1hLayer._thermalHours = 1;
const coverageLayer = L.layerGroup();
// Dummy layer for 3D atmosphere/fog toggle in Layers control.
const atmosphereLayer = L.layerGroup();
let atmosphereEnabled = true;
// Selected-station reception circle + farthest-heard line. Kept separate from
// track layers so clearing a track also clears its station decoration.
const stationRangeLayer = L.layerGroup().addTo(map);
let stationRangeSig = '';
let stationRangeVisuals = [];
// Subtle wind-aloft availability texture + on-map readings (no hover/click).
const windAloftLayer = L.layerGroup();
// Token layer for the animated Wind Flow overlay (canvas engine below;
// the empty group just carries the layer-switch state like windAloftLayer).
const windFlowLayer = L.layerGroup();
let windAloftGridData = null;
let windAloftGridFetchAt = 0;
let windAloftGridPending = false;
let windAloftGridPromise = null;
let windAloftRenderKey = '';
// Local wind is deliberately conservative: mountainous terrain gets only a
// 10 km radius, flat terrain 25 km. DEM samples decide which one applies.
const WIND_LOCAL_RELIEF_M = 300;
const WIND_TERRAIN_SAMPLE_KM = 10;
const windAloftTerrainCache = new Map();
let windAloftLastPointRadius = 10;
const AIRSPACE_CLASS_GROUPS = [
  { id: 'controlled', label: 'CTR/TMA/CTA', color: '#f5c451', classes: ['CTR','TMA','CTA','UTA','ATZ','MATZ','RMZ','TMZ'] },
  { id: 'restricted', label: 'Restricted/Danger/Prohibited', color: '#ef4444', classes: ['R','D','P','Q','W','GP','TRA','TSA','MTA','WARNING','ALERT','FIR','UIR','PROHIBITED','RESTRICTED','DANGER'] },
  { id: 'glider', label: 'Glider/Wave/Sport', color: '#c084fc', classes: ['WAVE','GLD','GLIDING','GSEC','SPORT'] },
  { id: 'other', label: 'Airway/FIS/Other', color: '#60a5fa', classes: ['AWY','FIS','FIS_SECTOR','A','B','C','E','F','G','OTHER'] }
];
const AIRSPACE_GROUP_BY_CLASS = (() => {
  const m = new Map();
  for (const g of AIRSPACE_CLASS_GROUPS) for (const c of g.classes) m.set(c.toUpperCase(), g.id);
  return m;
})();
const AIRSPACE_DEFAULT_PREFS = {
  mode3d: 'volumes', // 'flat' | 'volumes'
  fillOpacity: 0.12,
  outlineOpacity: 0.7,
  outlineWidth: 2,
  labels: 'select', // 'off'|'select'|'always'
  minAltM: 0,
  maxAltM: 3810, // FL125
  groups: { controlled: true, restricted: true, glider: true, other: true },
  classes: {} // per-class override: { 'TMA': true/false }
};
function loadAirspacePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(AIRSPACE_PREFS_STORAGE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { ...AIRSPACE_DEFAULT_PREFS, groups: { ...AIRSPACE_DEFAULT_PREFS.groups } };
    const groups = { ...AIRSPACE_DEFAULT_PREFS.groups };
    if (raw.groups && typeof raw.groups === 'object') {
      for (const k of Object.keys(groups)) if (typeof raw.groups[k] === 'boolean') groups[k] = raw.groups[k];
    }
    const classes = {};
    if (raw.classes && typeof raw.classes === 'object') {
      for (const [k,v] of Object.entries(raw.classes)) {
        const key = String(k).trim().toUpperCase();
        if (key && typeof v === 'boolean') classes[key] = v;
      }
    }
    return {
      mode3d: raw.mode3d === 'flat' ? 'flat' : 'volumes',
      fillOpacity: Number.isFinite(Number(raw.fillOpacity)) ? Math.max(0, Math.min(1, Number(raw.fillOpacity))) : AIRSPACE_DEFAULT_PREFS.fillOpacity,
      outlineOpacity: Number.isFinite(Number(raw.outlineOpacity)) ? Math.max(0, Math.min(1, Number(raw.outlineOpacity))) : AIRSPACE_DEFAULT_PREFS.outlineOpacity,
      outlineWidth: Number.isFinite(Number(raw.outlineWidth)) ? Math.max(0.5, Math.min(5, Number(raw.outlineWidth))) : AIRSPACE_DEFAULT_PREFS.outlineWidth,
      labels: ['off','select','always'].includes(raw.labels) ? raw.labels : AIRSPACE_DEFAULT_PREFS.labels,
      minAltM: Number.isFinite(Number(raw.minAltM)) ? Math.max(0, Math.min(20000, Number(raw.minAltM))) : AIRSPACE_DEFAULT_PREFS.minAltM,
      maxAltM: Number.isFinite(Number(raw.maxAltM)) ? Math.max(0, Math.min(30000, Number(raw.maxAltM))) : AIRSPACE_DEFAULT_PREFS.maxAltM,
      groups,
      classes
    };
  } catch (_) {
    return { ...AIRSPACE_DEFAULT_PREFS, groups: { ...AIRSPACE_DEFAULT_PREFS.groups } };
  }
}
let airspacePrefs = loadAirspacePrefs();
function saveAirspacePrefs() {
  try { localStorage.setItem(AIRSPACE_PREFS_STORAGE_KEY, JSON.stringify(airspacePrefs)); } catch (_) {}
}

function airspaceRawClass(props) {
  return String(props?.airspaceClass || props?.class || props?.category || props?.type || '').trim().toUpperCase();
}
function airspaceTypeRaw(props) {
  return String(props?.airspaceType || '').trim().toUpperCase();
}
function airspaceClassRaw(props) {
  const cls = airspaceRawClass(props);
  // Extended OpenAir 2.1: special-use areas carry AC UNC and the real type in AY
  if (!cls || cls === 'UNC' || cls === 'UNCLASSIFIED') {
    const t = airspaceTypeRaw(props);
    if (t) return t;
  }
  return cls;
}
function airspaceGroupId(props) {
  // Extended OpenAir 2.1: the AY type is authoritative when present
  // (AC UNC for special-use areas, and class D vs danger-area D is ambiguous)
  const t = airspaceTypeRaw(props);
  if (t && AIRSPACE_GROUP_BY_CLASS.has(t)) return AIRSPACE_GROUP_BY_CLASS.get(t);
  const ac = airspaceClassRaw(props);
  if (AIRSPACE_GROUP_BY_CLASS.has(ac)) return AIRSPACE_GROUP_BY_CLASS.get(ac);
  // heuristic
  if (/^(CTR|TMA|CTA|ATZ|RMZ|TMZ|MATZ)/.test(ac)) return 'controlled';
  if (/^(R|D|P|Q|W|GP|TRA|TSA|MTA|WARNING|ALERT|PROHIB|RESTRICT|DANGER)/.test(ac)) return 'restricted';
  if (/(WAVE|GLID|GSEC|SPORT)/.test(ac)) return 'glider';
  return 'other';
}
function airspaceGroupColor(groupId) {
  return AIRSPACE_CLASS_GROUPS.find(g => g.id === groupId)?.color || THEME.yellow;
}
function airspaceFeatureColor(props) {
  return airspaceGroupColor(airspaceGroupId(props));
}
function parseAirspaceAltToken(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!s) return null;
  if (s === 'GND' || s === 'SFC' || s === 'MSL' || s === '0') return { m: 0, ref: 'GND' };
  let m = s.match(/^FL\s*(\d+(?:\.\d+)?)$/);
  if (m) return { m: Number(m[1]) * 100 * 0.3048, ref: 'FL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*(FT|F)\s*(AMSL|MSL)?$/);
  if (m) return { m: Number(m[1]) * 0.3048, ref: 'MSL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*(FT|F)\s*AGL$/);
  if (m) return { m: Number(m[1]) * 0.3048, ref: 'AGL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*M\s*(AMSL|MSL)?$/);
  if (m) return { m: Number(m[1]), ref: 'MSL' };
  m = s.match(/^(\d+(?:\.\d+)?)\s*M\s*AGL$/);
  if (m) return { m: Number(m[1]), ref: 'AGL' };
  m = s.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return { m: Number(m[1]) * 0.3048, ref: 'MSL' }; // assume ft
  if (s.includes('GND') || s.includes('SFC')) return { m: 0, ref: 'GND' };
  return null;
}
function airspaceAltMeters(props, key, fallback) {
  const m = Number(props?.[key]);
  if (Number.isFinite(m)) return m;
  const ref = parseAirspaceAltToken(props?.[key === 'floorM' ? 'floor' : 'ceiling'] || props?.[key === 'floorM' ? 'lower' : 'upper']);
  return ref ? ref.m : fallback;
}
function airspaceClassEnabled(props) {
  const ac = airspaceClassRaw(props);
  if (ac && airspacePrefs.classes && Object.prototype.hasOwnProperty.call(airspacePrefs.classes, ac)) {
    return !!airspacePrefs.classes[ac];
  }
  const gid = airspaceGroupId(props);
  return airspacePrefs.groups[gid] !== false;
}
function airspaceFeatureVisible(props) {
  if (!airspaceClassEnabled(props)) return false;
  const floor = airspaceAltMeters(props, 'floorM', 0);
  const ceil = airspaceAltMeters(props, 'ceilingM', 3000);
  const minA = Math.min(airspacePrefs.minAltM, airspacePrefs.maxAltM);
  const maxA = Math.max(airspacePrefs.minAltM, airspacePrefs.maxAltM);
  return ceil >= minA && floor <= maxA;
}
function airspaceStyleFeature(f) {
  const props = f?.properties || {};
  const color = airspaceFeatureColor(props);
  const visible = airspaceFeatureVisible(props);
  return {
    color,
    weight: airspacePrefs.outlineWidth,
    opacity: visible ? airspacePrefs.outlineOpacity : 0,
    fillColor: color,
    fillOpacity: visible ? airspacePrefs.fillOpacity : 0,
    interactive: visible
  };
}
function airspacePopupHtml(props) {
  const p = props || {};
  const name = esc(p.name || p.title || 'Airspace');
  const rawCls = airspaceRawClass(p);
  const typ = airspaceTypeRaw(p);
  const cls = esc(airspaceClassRaw(p) || '—');
  const classTxt = typ && typ !== rawCls ? `${esc(rawCls || 'UNC')} · ${esc(typ)}` : cls;
  const floor = esc(p.floorLabel || p.floor || p.lower || 'GND');
  const ceil = esc(p.ceilingLabel || p.ceiling || p.upper || '—');
  return `<b>${name}</b><br><span style="color:var(--muted)">Class ${classTxt}</span><br>${floor} – ${ceil}`;
}

function airspaceFeaturesAtLatLng(latlng) {
  const hits = [];
  const seen = new Set();
  const lat = latlng.lat, lon = latlng.lng;
  airspaceLayer.eachLayer(l => {
    const gj = l.toGeoJSON?.();
    const f = gj?.type === 'Feature' ? gj : (gj?.features?.[0] || null);
    const p = f?.properties || l.feature?.properties || {};
    const name = p.name || p.title;
    if (!name) return;
    // simple point-in-bounds then point-in-polygon
    const bounds = l.getBounds?.();
    if (bounds && !bounds.contains(latlng)) return;
    let inside = false;
    try {
      const geom = f?.geometry || l.feature?.geometry;
      const polys = geom?.type === 'Polygon' ? [geom.coordinates] : geom?.type === 'MultiPolygon' ? geom.coordinates : [];
      for (const poly of polys) {
        const ring = poly?.[0];
        if (!Array.isArray(ring)) continue;
        // ray casting
        let x = lon, y = lat, inPoly = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
          const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
          if (intersect) inPoly = !inPoly;
        }
        if (inPoly) { inside = true; break; }
      }
    } catch (_) {}
    if (!inside) return;
    const k = `${name}|${airspaceClassRaw(p)}|${p.floorLabel||p.floorM||''}|${p.ceilingLabel||p.ceilingM||''}`;
    if (seen.has(k)) return;
    seen.add(k);
    hits.push(p);
  });
  return hits;
}

const airspaceLayer = L.geoJSON(null, {
  style: airspaceStyleFeature,
  onEachFeature: (f, l) => {
    l.on('click', (e) => {
      L.DomEvent.stopPropagation(e.originalEvent || e);
      const hits = airspaceFeaturesAtLatLng(e.latlng);
      const list = hits.length ? hits : [f.properties || {}];
      const show = list.slice(0, 6);
      const html = show.map(airspacePopupHtml).join('<hr style="border:0;border-top:1px solid var(--line,#2a3a4a);margin:6px 0">') +
        (list.length > show.length ? `<div style="color:var(--muted);font-size:11px">+${list.length - show.length} more</div>` : '');
      L.popup({ ...POPUP_OPTIONS }).setLatLng(e.latlng).setContent(html).openOn(map);
    });
  }
});
// Restore saved airspaces/hazards without asking the user again.
if (savedAirspaces.length) {
  renderSavedAirspaces();
  renderAirspaceLayer({ autoAdd: false });
}
syncClearAirspaceButton();

// A single choice replaces the old duplicated 2D/3D base-layer buttons.
const baseMaps = {
  "Standard": osmLayer,
  "Terrain": terrainLayer,
  "Satellite": satelliteLayer
};
// Profile is a UI overlay, not a Leaflet layer. A lightweight pseudo-layer
// lets it live in the standard layers control and share save/apply behaviour.
const profileLayer = new (L.Layer.extend({
  onAdd() { setProfile(true); },
  onRemove() { setProfile(false); }
}))();
const overlayMaps = { "Atmosphere": atmosphereLayer, "Thermals(1h)": thermal1hLayer, "Thermals(6h)": thermalLayer, "Wind Aloft": windAloftLayer, "Wind Flow": windFlowLayer, "RF Coverage (SNR)": coverageLayer, "Airspace / Hazards": airspaceLayer, "Competition Task": getTaskLayer(), "Satellite Labels": satelliteLabelsLayer, "Clouds": cloudLayer, "Rain Radar": radarLayer, "Terrain Profile": profileLayer };
const layersControl = L.control.layers(baseMaps, overlayMaps, { position: 'bottomright' }).addTo(map);
const layersToggle = layersControl.getContainer()?.querySelector('.leaflet-control-layers-toggle');
if (layersToggle) {
  layersToggle.innerHTML =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
    '<path d="M12 3 2 8l10 5 10-5-10-5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="m2 13 10 5 10-5M2 17l10 5 10-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' +
    '</svg>';
}
// Tapping the toggle while the panel is open closes it (Leaflet's toggle
// handler only ever expands; collapse was hover-out/map-click only, which
// touch users can't reach). Capture phase on the container runs before
// Leaflet's bubble handler on the link, so we can suppress the re-expand.
layersControl.getContainer()?.addEventListener('click', e => {
  if (!e.target.closest?.('.leaflet-control-layers-toggle')) return;
  if (!layersControl.getContainer()?.classList.contains('leaflet-control-layers-expanded')) return;
  e.preventDefault();
  e.stopPropagation();
  layersControl.collapse();
}, true);

// Collapsed chip launcher sits directly above the map-layers control.
const WindAloftChipLauncherControl = L.Control.extend({
  options: { position: 'bottomright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-wind-aloft-chip');
    const button = L.DomUtil.create('button', 'leaflet-control-wind-aloft-chip-btn', container);
    button.type = 'button';
    button.id = 'windAloftChipLauncher';
    button.innerHTML = WIND_ALOFT_ICON;
    const chipLabel = 'Show thermal tops, wind, and weather readout';
    button.setAttribute('aria-label', chipLabel);
    button.title = chipLabel;
    container.hidden = true;
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(button, 'click', event => {
      L.DomEvent.preventDefault(event);
      setWindAloftChipCollapsed(false);
    });
    this._container = container;
    this._button = button;
    return container;
  }
});
windAloftChipLauncherControl = new WindAloftChipLauncherControl().addTo(map);

// Collapsed terrain-profile launcher stacks in the same bottom-right corner.
const ProfileLauncherControl = L.Control.extend({
  options: { position: 'bottomright' },
  onAdd: function () {
    const container = L.DomUtil.create('div', 'leaflet-control-profile-launcher');
    const button = L.DomUtil.create('button', 'leaflet-control-profile-launcher-btn', container);
    button.type = 'button';
    button.id = 'profileLauncher';
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 18h20M2 15l5-5 4 3 4-7 5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const label = 'Show terrain profile';
    button.setAttribute('aria-label', label);
    button.title = label;
    container.hidden = true;
    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(button, 'click', event => {
      L.DomEvent.preventDefault(event);
      profileCollapsed = false;
      try { localStorage.setItem('ogn_profile_collapsed', '0'); } catch (_) {}
      renderProfile(true);
    });
    this._container = container;
    return container;
  }
});
const profileLauncherControl = new ProfileLauncherControl().addTo(map);
function syncProfileLauncher(show) {
  const c = profileLauncherControl?.getContainer?.();
  if (c) c.hidden = !show;
}

// The watch HUD (instrument sync, airspace warning, vario beeper, restore
// control) lives in hud.js. State is exposed as getters so the module always
// reads the live bindings; replay.js never touches HUD state.
initHud({
  map: () => map,
  replayActive: () => replayActive,
  replayFpvActive: () => replayFpvActive,
  followFpvActive: () => followFpvActive,
  followChaseActive: () => followChaseActive,
  map3dReady: () => map3dReady,
  map3dActive: () => map3dActive,
  map3dPaused: () => map3dPaused,
  replayFollowAddress: () => replayFollowAddress,
  replayTsMs: () => replayTsMs,
  replayPoints: () => replayPoints,
  replaySource: () => replaySource,
  replayTrackSegments: () => replayTrackSegments,
  replayTrackPoints: () => replayTrackPoints,
  igcTracks: () => igcTracks,
  igcAlignMode: () => igcAlignMode,
  followedAddress: () => followedAddress,
  selectedTracks: () => selectedTracks,
  activeTrackAddress: () => activeTrackAddress,
  liveFollowSmooth: () => liveFollowSmooth,
  aircraft: () => aircraft,
  get varioSoundOn() { return varioSoundOn; },
  set varioSoundOn(v) { varioSoundOn = v; },
  windFlowHighSpec: () => windFlowHighSpec,
  airspaceLayer: () => airspaceLayer,
  focusCourseRaw,
  interpolateReplayFocusPosition,
  approximateAglFor,
  canonicalAddress,
  findAircraftByAddress,
  fmtAlt,
  sync3DTracks,
  updateReplayProgressLine,
  airspaceFeaturesAtLatLng,
  airspaceFeatureVisible,
  airspaceAltMeters,
  airspaceClassRaw,
  stationRangePointKm,
  computeReplayTrackSegments,
  igcTimelineBounds,
  saveMenuPrefs,
  syncVarioSoundState,
  getResolvedType,
  PANEL_CHEVRON_ICON,
});

let scaleControl = null;
let scaleControlImperial = null;

function reorderBottomRightControls() {
  const layersEl = layersControl.getContainer();
  const corner = layersEl?.parentElement;
  if (!corner) return;

  const attributionEl = corner.querySelector('.leaflet-control-attribution');
  const launcherEl = windAloftChipLauncherControl?.getContainer?.();
  const fpvEl = watchHudRestoreControl?.getContainer?.();
  if (attributionEl) {
    // Leaflet adds attribution first; reorder to FPV → launcher → Layers → attribution.
    if (launcherEl) corner.insertBefore(launcherEl, layersEl);
    if (fpvEl && launcherEl) corner.insertBefore(fpvEl, launcherEl);
    else if (fpvEl) corner.insertBefore(fpvEl, layersEl);
    corner.insertBefore(layersEl, attributionEl);
  } else if (launcherEl || fpvEl) {
    if (launcherEl) corner.appendChild(launcherEl);
    if (fpvEl && launcherEl) corner.insertBefore(fpvEl, launcherEl);
    else if (fpvEl) corner.appendChild(fpvEl);
    corner.appendChild(layersEl);
  }
}

function reorderBottomLeftControls() {
  const zoomEl = document.querySelector('.map-wrap .leaflet-bottom.leaflet-left .leaflet-control-zoom');
  const scaleEl = scaleControl?.getContainer?.();
  if (!zoomEl || !scaleEl) return;
  const corner = zoomEl.parentElement;
  let row = corner.querySelector(':scope > .leaflet-control-zoom-scale');
  if (!row) {
    row = L.DomUtil.create('div', 'leaflet-control-zoom-scale');
    corner.insertBefore(row, zoomEl);
  }
  if (zoomEl.parentElement !== row) row.appendChild(zoomEl);
  if (scaleEl.parentElement !== row) row.appendChild(scaleEl);
  // Bottom-corner controls stack top-to-bottom; keep the row last (lowest).
  corner.appendChild(row);
}

function syncScaleControl() {
  const useImperial = useImperialDistanceUnits();
  if (scaleControl && scaleControlImperial === useImperial) return;
  if (scaleControl) map.removeControl(scaleControl);

  scaleControl = L.control.scale({
    position: 'bottomleft',
    metric: !useImperial,
    imperial: useImperial,
    maxWidth: 100,
    imperialMaxWidth: 100
  }).addTo(map);
  scaleControlImperial = useImperial;
  reorderBottomRightControls();
  reorderBottomLeftControls();
}

const BASE_LAYER_KEYS = { terrain: terrainLayer, satellite: satelliteLayer, osm: osmLayer };
const OVERLAY_KEYS = { atmosphere: atmosphereLayer, thermals1h: thermal1hLayer, thermals: thermalLayer, coverage: coverageLayer, windAloft: windAloftLayer, windFlow: windFlowLayer, airspace: airspaceLayer, task: getTaskLayer(), satelliteLabels: satelliteLabelsLayer, clouds: cloudLayer, radar: radarLayer, profile: profileLayer };

function currentLayerSelection() {
  const baseLayer = Object.keys(BASE_LAYER_KEYS).find(key => map.hasLayer(BASE_LAYER_KEYS[key])) || 'terrain';
  const overlays = Object.keys(OVERLAY_KEYS).filter(key => map.hasLayer(OVERLAY_KEYS[key]));
  return { baseLayer, overlays };
}

function applySavedLayers() {
  applyingSavedLayers = true;
  try {
    const baseKey = BASE_LAYER_KEYS[savedBaseLayer] ? savedBaseLayer : 'terrain';
    for (const [key, layer] of Object.entries(BASE_LAYER_KEYS)) {
      if (key === baseKey) {
        if (!map.hasLayer(layer)) map.addLayer(layer);
      } else if (map.hasLayer(layer)) {
        map.removeLayer(layer);
      }
    }

    const wanted = new Set(savedOverlays);
    // Thermal windows and clouds/radar are separate exclusive groups;
    // saved state keeps one per group by priority.
    if (wanted.has('thermals')) wanted.delete('thermals1h');
    if (wanted.has('radar')) wanted.delete('clouds');
    for (const [key, layer] of Object.entries(OVERLAY_KEYS)) {
      const has = map.hasLayer(layer);
      if (wanted.has(key) && !has) map.addLayer(layer);
      else if (!wanted.has(key) && has) map.removeLayer(layer);
    }
  } finally {
    applyingSavedLayers = false;
  }
}

map.on('baselayerchange overlayadd overlayremove', e => {
  if (applyingSavedLayers) return;
  saveMenuPrefs();
  updateMapAttribution();
  const key = Object.keys(BASE_LAYER_KEYS).find(k => BASE_LAYER_KEYS[k] === e?.layer);
  if (key && map3dActive) set3DBaseStyle(BASE_TO_3D[key] || 'liberty');
});

// Van/car SVG path (side profile facing east; markerIcon rotates it by
// course-90 so the nose points along the heading) shared by ICONS.vehicle
// and the car cluster icon below (defined here so the cluster factory can
// use it before ICONS initializes). The cluster count badge is an HTML pill
// overlaid at the marker's top edge — it needs this open side profile to
// sit legibly on, which a top-down silhouette does not give it.
const VEHICLE_ICON_PATH = "M5 11l1.5-4.5h7L16 11h2a1 1 0 011 1v4h-1.5a1.5 1.5 0 01-3 0h-5a1.5 1.5 0 01-3 0H5v-4a1 1 0 011-1h-.5l.5-1zm2.2-3L6.2 11h7.6l-1-3H7.2zM7.5 16.5A1.5 1.5 0 107.5 13.5a1.5 1.5 0 000 3zm9 0a1.5 1.5 0 100-3 1.5 1.5 0 000 3z";
const clusterGroup = L.markerClusterGroup({
  maxClusterRadius: 35, spiderfyOnMaxZoom: true, showCoverageOnHover: false, zoomToBoundsOnClick: true, spiderfyDistanceMultiplier: 1.5,
  iconCreateFunction: cluster => {
    const count = cluster.getChildCount();
    // An all-car cluster (every child shows the car marker) reads as a car
    // with a count badge instead of the generic cluster circle.
    const children = cluster.getAllChildMarkers();
    if (children.length && children.every(m => carMarkerEligible(m._data))) {
      return L.divIcon({
        html: `<div class="ogn-cluster-car-inner"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${VEHICLE_ICON_PATH}"/></svg><span class="car-count-badge">${count}</span></div>`,
        className: 'ogn-cluster-car', iconSize: L.point(34, 34)
      });
    }
    return L.divIcon({ html: `<div>${count}</div>`, className: 'ogn-cluster', iconSize: L.point(34, 34) });
  }
}).addTo(map);
// markercluster re-clusters on every marker `move` by removing + re-adding the
// marker (_childMarkerMoved -> _moveChild), which recreates its icon DOM node.
// Live markers glide every animation frame, so that churned the node ~60x/s:
// taps/clicks lost their target before mouseup and moving markers could not be
// selected or opened. Disable move-driven re-clustering (the handler resolves
// _moveChild dynamically, so this instance override wins); cluster membership
// still refreshes on zoom/pan end and on poll add/remove.
clusterGroup._moveChild = function () {};
// DistanceGrid.removeObject deletes the object's stored point BEFORE
// looking it up in the cell for the point passed in. Our markers glide
// (setLatLng every frame) while _moveChild is a no-op, so at removal time
// the current position can be in a different cell than insertion: the
// object is orphaned in its old cell with no stored point, and the next
// getNearObject scanning that cell crashes in _sqDist (undefined.x).
// Remove at the stored point (the correct cell); if the point is already
// gone (legacy orphan), sweep any cell still holding the object.
if (typeof L.DistanceGrid === 'function') {
  const _dgRemoveObject = L.DistanceGrid.prototype.removeObject;
  L.DistanceGrid.prototype.removeObject = function (obj, point) {
    const stored = this._objectPoint[L.Util.stamp(obj)];
    if (stored) return _dgRemoveObject.call(this, obj, stored);
    let removed = false;
    for (const y in this._grid) {
      const row = this._grid[y];
      for (const x in row) {
        const cell = row[x];
        let i;
        while ((i = cell.indexOf(obj)) >= 0) { cell.splice(i, 1); removed = true; }
        if (!cell.length) delete row[x];
      }
    }
    return removed || undefined;
  };
  const _dgSqDist = L.DistanceGrid.prototype._sqDist;
  L.DistanceGrid.prototype._sqDist = function (p, p2) {
    return (!p || !p2) ? Infinity : _dgSqDist.call(this, p, p2);
  };
}
const emergencyGroup = L.layerGroup().addTo(map);
const searchResultGroup = L.layerGroup().addTo(map);
const searchResultMarkers = new Map();
const oneTimeSearchBypass = new Set();
const replayGroup = L.layerGroup();
const replayFocusGroup = L.layerGroup();
const replayTrackGroup = L.layerGroup();
const replayTrackBaseGroup = L.layerGroup();
const replayProgressGroup = L.layerGroup();
let isSpiderfied = false;
clusterGroup.on('spiderfied', () => { isSpiderfied = true; });
clusterGroup.on('unspiderfied', () => { isSpiderfied = false; render(); });

const markers = new Map();
let markerSmoothRaf = null;

// Render-only dead reckoning for ordinary live markers. The aircraft array
// (list ages, scoring, popups) keeps raw packet values; only the 3D pose glides
// between packets. stepLiveFollowSmooth already does this for the followed
// aircraft — this is the same idea applied to every other live marker.
const S3D_LIVE_EXTRAP_MAX_AGE_MS = 8000;
// A new packet's position error is eased over this time constant instead of
// being applied in one frame — the one-frame correction looked like a sudden
// start after every position update.
const LIVE_CORRECTION_TAU_MS = 380;
// Packet altitude is noisy between updates (source mixing baro/GNSS,
// rounding, sparse fixes) and every poll used to pull the marker vertically
// toward the raw value. Low-pass the target across packets so neither
// ordinary markers nor the followed model bob at the poll cadence. A genuine
// jump (new track, coverage gap, real climb step) snaps through.
const LIVE_ALT_SMOOTH_ALPHA = 0.5;
const LIVE_ALT_SNAP_M = 60;
// Altitude corrections are spread over this much longer constant than the
// horizontal one: a 50 m packet step then reads as a climb (~3 m per 100 ms)
// instead of a one-second hop. No deadband: with the target already
// low-passed, a hard band only created stick-slip (no correction until the
// band, then a step) during steady climbs.
const LIVE_ALT_CORRECTION_TAU_MS = 2500;
function smoothPacketAlt(prevSmooth, prevRaw, alt) {
  if (!Number.isFinite(alt)) return { targetAlt: alt, smoothed: prevSmooth };
  const jumpM = Number.isFinite(prevRaw) ? Math.abs(alt - prevRaw) : Infinity;
  const base = Number.isFinite(prevSmooth) ? prevSmooth : (Number.isFinite(prevRaw) ? prevRaw : alt);
  const smoothed = jumpM > LIVE_ALT_SNAP_M
    ? alt
    : base + (alt - base) * LIVE_ALT_SMOOTH_ALPHA;
  return { targetAlt: smoothed, smoothed };
}
function altCorrectionM(poseAlt, targetAlt) {
  if (!Number.isFinite(poseAlt) || !Number.isFinite(targetAlt)) return 0;
  return Math.max(-80, Math.min(80, targetAlt - poseAlt));
}
// Correct a pose toward a new packet without ever walking backwards along the
// aircraft's course: lateral/turn correction still applies, but a lagging
// packet (receipt-time age, a slow-down, a turn) can no longer drag the marker
// back. Used by both ordinary live markers and the followed aircraft.
function s3dCorrectOneSided(lat, lon, targetLat, targetLon, courseDeg, alpha) {
  if (!Number.isFinite(courseDeg)) {
    return {
      lat: lat + (targetLat - lat) * alpha,
      lon: s3dWrapLon(lon + s3dWrapLon(targetLon - lon) * alpha)
    };
  }
  const rad = courseDeg * Math.PI / 180;
  const cosR = Math.cos(rad), sinR = Math.sin(rad);
  const latM = 111320;
  const lonM = 111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180));
  const north = (targetLat - lat) * latM;
  const east = s3dWrapLon(targetLon - lon) * lonM;
  const along = north * cosR + east * sinR;
  const lateral = -north * sinR + east * cosR;
  const alongUse = along > 0 ? along * alpha : 0;
  const lateralUse = lateral * alpha;
  return {
    lat: lat + (alongUse * cosR - lateralUse * sinR) / latM,
    lon: s3dWrapLon(lon + (alongUse * sinR + lateralUse * cosR) / lonM)
  };
}

// Spread a stored one-sided correction over several frames. The correction is
// captured at packet arrival (in the course frame); applying it here with an
// exponential ease removes the one-frame jump that read as a sudden start.
// Where a fresh packet's aircraft would be now, used as the easing target so
// the marker never chases a stale fix (same prediction the 3D paths use).
function livePredictedNow(a) {
  let lat = a?.lat, lon = a?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { lat, lon };
  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : serverNow();
  const ageSec = Math.max(0, (serverNow() - pktMs) / 1000);
  const course = Number.isFinite(a.course) ? ((a.course % 360) + 360) % 360 : null;
  const speedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  if (ageSec < 15 && speedMps > 0.5 && course != null) {
    const dist = speedMps * ageSec;
    const rad = course * Math.PI / 180;
    lat += (dist / 111320) * Math.cos(rad);
    lon = s3dWrapLon(lon + (dist / (111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180)))) * Math.sin(rad));
  }
  return { lat, lon };
}

// Real aircraft don't slide sideways: they bank into a turn to intercept their
// track. Steer with a first-order heading loop on the bearing to the target
// (the old lateral-offset P controller was a double integrator: it kept
// turning after the error had been crossed, then flipped sign on the next
// packet — the visible bank/heading shiver).
function s3dSteerCrossTrack(s, baseCourse) {
  if (!s || !Number.isFinite(baseCourse) || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return;
  const latM = 111320;
  const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
  const north = (s.targetLat - s.lat) * latM;
  const east = s3dWrapLon(s.targetLon - s.lon) * lonM;
  if (!Number.isFinite(north) || !Number.isFinite(east)) return;
  const feed = Number.isFinite(s.tFeedTurnDps) ? s.tFeedTurnDps : 0;
  const rad = baseCourse * Math.PI / 180;
  const along = north * Math.cos(rad) + east * Math.sin(rad);
  const distM = Math.hypot(north, east);
  // Target behind the pose: do not U-turn. The speed controller in the step
  // loop slows the pose down instead; steering around would swing the view.
  if (along < 0 || distM < 30) { s.tTurnRateDps = feed; return; }
  const targetBearing = Math.atan2(east, north) * 180 / Math.PI;
  const errDeg = ((targetBearing - baseCourse + 540) % 360) - 180;
  // Deadband: packet position noise puts a degree or two of bearing error on
  // every frame, and steering on it wiggled the marker's ground spot. Only a
  // genuine cross-track error turns the pose.
  const deadbandDeg = 2;
  const effDeg = Math.abs(errDeg) <= deadbandDeg ? 0 : errDeg - Math.sign(errDeg) * deadbandDeg;
  const cmd = Math.max(-10, Math.min(10, effDeg * 0.5));
  s.tTurnRateDps = Math.max(-35, Math.min(35, feed + cmd));
}

// Positional corrections are gone: along-track error becomes a small speed
// adjustment, cross-track error becomes a bounded turn. This only decays the
// stored seeds so a stale residual can't keep biasing either one.
function s3dApplyLiveCorrection(s, dtMs) {
  if (!s) return;
  const k = 1 - Math.exp(-Math.max(0, Math.min(200, dtMs)) / LIVE_CORRECTION_TAU_MS);
  s.corrAlongM = (Number.isFinite(s.corrAlongM) ? s.corrAlongM : 0) * (1 - k);
  s.corrLateralM = (Number.isFinite(s.corrLateralM) ? s.corrLateralM : 0) * (1 - k);
}

// Keep a dead-reckoned target moving with the aircraft between packets. A
// frozen snapshot made the pose close for a few seconds and then jump when the
// next packet re-predicted it. Uses the aircraft's own smoothed motion (never
// the corrected pose state) and lets the turn feed decay over a gap.
function advanceExtrapTarget(s, dt, ageMs, maxAgeMs) {
  if (!s || !(ageMs < maxAgeMs)) return;
  const speed = Number.isFinite(s.pktSpeedMps) ? s.pktSpeedMps
    : (Number.isFinite(s.speedMps) ? s.speedMps : null);
  if (!(speed > 0.5)) return;
  if (!Number.isFinite(s.targetCourseDeg)) {
    s.targetCourseDeg = Number.isFinite(s.pktCourseDeg) ? s.pktCourseDeg
      : (Number.isFinite(s.tCourseDeg) ? s.tCourseDeg : s.courseDeg);
  }
  if (!Number.isFinite(s.targetCourseDeg)) return;
  const trad = s.targetCourseDeg * Math.PI / 180;
  const adv = speed * dt;
  s.targetLat += (adv / 111320) * Math.cos(trad);
  s.targetLon = s3dWrapLon(s.targetLon + (adv / (111320 * Math.max(0.2, Math.cos(s.targetLat * Math.PI / 180)))) * Math.sin(trad));
  const feed = Number.isFinite(s.tFeedTurnDps) ? s.tFeedTurnDps : 0;
  const turnScale = Math.exp(-Math.max(0, ageMs - (s.pktAgeMs || 0)) / 6000);
  s.targetCourseDeg = s3dWrapLon(s.targetCourseDeg + feed * turnScale * dt);
}

function s3dSeedLiveExtrapolation(item, lat, lon, alt, reset = false) {
  if (!item || replayActive || typeof item.key !== 'string' || !item.key.startsWith('live:')) return;
  const p = item.popupData || {};
  const pktMs = Number.isFinite(p.receivedAtMs) ? p.receivedAtMs : serverNow();
  const course = Number.isFinite(p.course) ? ((p.course % 360) + 360) % 360 : null;
  const speedMps = Number.isFinite(p.speed) ? Math.max(0, p.speed / 3.6) : 0;
  const climbMps = Number.isFinite(p.climb) ? p.climb : 0;
  const prev = reset ? null : item._liveExtrap;
  // Receipt freshness must only advance on a genuinely new packet: the 3D
  // path re-seeds here on every sync whenever the glided pose differs from
  // the last fix, and an unconditional restamp kept recvAge ~0 forever
  // (indefinite glide + snap-back cycles; delayed feeds are unaffected
  // because their packet timestamps do advance every poll).
  const isNewPacket = !prev || !Number.isFinite(prev.lastPacketMs) || pktMs > prev.lastPacketMs;
  const dtPktMs = (prev && isNewPacket) ? (pktMs - prev.lastPacketMs) : 0;
  const pktIntervalMs = (isNewPacket && dtPktMs > 0 && dtPktMs < 300000)
    ? (Number.isFinite(prev?.pktIntervalMs) && prev.pktIntervalMs > 0 ? prev.pktIntervalMs * 0.7 + dtPktMs * 0.3 : dtPktMs)
    : (prev?.pktIntervalMs || 0);
  let turnRateDps = 0;
  if (prev && isNewPacket) {
    const dtPkt = dtPktMs / 1000;
    if (dtPkt > 0 && dtPkt < 120 && Number.isFinite(prev.lastPacketCourse) && course != null && speedMps > 0.5) {
      const dCourse = ((course - prev.lastPacketCourse + 540) % 360) - 180;
      const type = getResolvedType?.(p);
      const cap = (type === 6 || type === 7 || type === 20) ? 35 : 25;
      turnRateDps = Math.max(-cap, Math.min(cap, dCourse / dtPkt));
    }
  }
  // After a data gap the old pose is no longer trustworthy: re-anchor to this
  // packet's predicted-now in one honest jump rather than gliding back to it.
  const gapSec = prev ? Math.max(0, (pktMs - (prev.lastPacketMs || pktMs)) / 1000) : Infinity;
  // Adaptive extrapolation budget: the fixed 8 s budget freezes markers
  // between fixes on delayed/sparse feeds (Airtribune ~34 s cadence with a
  // ~200 s event trail, Flymaster play_delay, Naviter ~60 s) — the target
  // stops advancing and motion dies at 32 s, so markers sit static then
  // jump. Scale the budget to the observed packet interval (cap 60 s) for
  // delayed (event age >30 s) or sparse (>12 s interval) feeds; the
  // next-fix one-sided correction bounds any overshoot.
  const pktAgeMsSeed = Math.max(0, serverNow() - pktMs);
  let extrapMaxAgeMs = S3D_LIVE_EXTRAP_MAX_AGE_MS;
  if (pktAgeMsSeed > 30000 || pktIntervalMs > 12000) {
    extrapMaxAgeMs = Math.max(extrapMaxAgeMs, Math.min(60000, Math.round(1.3 * (pktIntervalMs || prev?.pktIntervalMs || 30000))));
  }
  // The step loop consumes this budget (stored below as maxAgeMs); reseeds of
  // the same packet must not shrink it mid-interval, so only a genuinely new
  // packet re-derives it.
  if (!isNewPacket && Number.isFinite(prev?.maxAgeMs) && prev.maxAgeMs > 0) extrapMaxAgeMs = prev.maxAgeMs;
  const reAnchor = gapSec > extrapMaxAgeMs / 1000;
  // Predict where this packet's fix would be now using the *smoothed display*
  // velocity/heading, not the raw packet fields (which jump each update and
  // made the target — and therefore the marker — jump forward/back).
  const ageSec = Math.max(0, (serverNow() - pktMs) / 1000);
  const useSpeed = (prev && !reAnchor && Number.isFinite(prev.speedMps)) ? prev.speedMps : speedMps;
  const useCourse = (prev && !reAnchor && Number.isFinite(prev.courseDeg)) ? prev.courseDeg : course;
  const useClimb = (prev && !reAnchor && Number.isFinite(prev.climbMps)) ? prev.climbMps : climbMps;
  const altTarget = smoothPacketAlt(prev?.pktAltSmooth, prev?.lastPacketAlt, alt);
  let targetLat = lat, targetLon = lon;
  const targetAlt = altTarget.targetAlt;
  if (ageSec < 15 && useSpeed > 0.5 && Number.isFinite(useCourse)) {
    const dist = useSpeed * ageSec;
    const rad = useCourse * Math.PI / 180;
    targetLat = lat + (dist / 111320) * Math.cos(rad);
    targetLon = s3dWrapLon(lon + (dist / (111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180)))) * Math.sin(rad));
    // Altitude is NOT extrapolated over packet age: receivedAtMs is arrival
    // time and undercounts the true fix age by the feed lag, so climb × age
    // injected a fresh too-high target every poll (the vertical bobble).
    // Climb is integrated per frame instead, and the packet altitude is the
    // only correction target.
  }
  let poseLat = targetLat, poseLon = targetLon, poseAlt = targetAlt;
  let corrAlongM = 0, corrLateralM = 0, corrAltM = 0;
  // Keep the old pose across gaps and catch up smoothly; only a real teleport
  // (or a huge stale offset) re-anchors. The hard re-anchor was a visible snap
  // plus a course jump every time packets paused.
  const poseGapM = (prev && Number.isFinite(prev.lat) && Number.isFinite(prev.lon))
    ? distMeters(prev.lat, prev.lon, targetLat, targetLon) : Infinity;
  const keepPose = !!(prev && Number.isFinite(prev.lat) && Number.isFinite(prev.lon) && poseGapM < 1500);
  if (keepPose) {
    poseLat = prev.lat; poseLon = prev.lon;
    const latM = 111320;
    const lonM = 111320 * Math.max(0.2, Math.cos(prev.lat * Math.PI / 180));
    const rad = (Number.isFinite(useCourse) ? useCourse : 0) * Math.PI / 180;
    const north = (targetLat - prev.lat) * latM;
    const east = s3dWrapLon(targetLon - prev.lon) * lonM;
    // Signed: a pose ahead of the target must slow down, not just stop speeding up.
    corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad) + east * Math.sin(rad)));
    corrLateralM = -north * Math.sin(rad) + east * Math.cos(rad);
    poseAlt = prev.alt;
    if (prev.alt != null && targetAlt != null) corrAltM = altCorrectionM(prev.alt, targetAlt);
    // A pose seeded before any altitude was known (altitude-less packet at
    // creation) would keep corrAltM at 0 forever and render at the ground;
    // snap it to the first finite packet altitude instead.
    else if (prev.alt == null && targetAlt != null) poseAlt = targetAlt;
  }
  item._liveExtrap = {
    lat: poseLat,
    lon: poseLon,
    alt: poseAlt,
    lastPacketMs: pktMs,
    recvWallMs: isNewPacket ? serverNow() : (Number.isFinite(prev?.recvWallMs) ? prev.recvWallMs : serverNow()),
    lastPacketLat: lat, lastPacketLon: lon, lastPacketAlt: alt,
    pktAltSmooth: altTarget.smoothed,
    lastPacketCourse: course,
    pktAgeMs: ageSec * 1000,
    pktIntervalMs, maxAgeMs: extrapMaxAgeMs,
    pktSpeedMps: speedMps, pktCourseDeg: course,
    targetCourseDeg: Number.isFinite(course) ? course : (prev?.targetCourseDeg ?? null),
    // Ease the dead-reckoning velocity toward raw packet values: assigning the
    // packet speed directly made the aircraft jump-start every update.
    speedMps: keepPose ? prev.speedMps : speedMps,
    climbMps: keepPose ? prev.climbMps : climbMps,
    // Keep the dead-reckoned course continuous across gaps: a snap to the
    // packet bearing was a visible heading step. The step loop turns toward
    // the target at a bounded rate.
    courseDeg: (keepPose && Number.isFinite(prev.courseDeg)) ? prev.courseDeg : course,
    tSpeedMps: speedMps, tClimbMps: climbMps, tCourseDeg: course,
    turnRateDps: keepPose ? prev.turnRateDps : turnRateDps,
    tFeedTurnDps: turnRateDps, tTurnRateDps: turnRateDps,
    corrAlongM, corrLateralM, corrAltM,
    speedFactor: keepPose && Number.isFinite(prev.speedFactor) ? prev.speedFactor : 1,
    targetLat, targetLon,
    confidence: keepPose ? (prev.confidence ?? 1) : 1,
    lastStepMs: performance.now(),
    packetCount: (prev?.packetCount || 0) + 1
  };
  item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
  item._s3dSmoothStart = null;
}

function s3dStepLiveExtrapolation(item, nowMs) {
  const s = item?._liveExtrap;
  if (!s || replayActive) return null;
  const dt = Math.max(0, Math.min(200, nowMs - (s.lastStepMs || nowMs))) / 1000;
  s.lastStepMs = nowMs;
  if (s.alt == null && Number.isFinite(s.lastPacketAlt)) s.alt = s.lastPacketAlt;
  if (Number.isFinite(s.corrAltM) && s.corrAltM !== 0) {
    const k = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / LIVE_ALT_CORRECTION_TAU_MS);
    if (s.alt == null) s.alt = s.lastPacketAlt;
    if (s.alt != null) { s.alt += s.corrAltM * k; s.corrAltM *= (1 - k); }
  }
  // Ease velocity toward the raw packet values instead of stepping to them.
  const vAlpha = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / LIVE_CORRECTION_TAU_MS);
  if (Number.isFinite(s.tSpeedMps)) s.speedMps += (s.tSpeedMps - s.speedMps) * vAlpha;
  if (Number.isFinite(s.tClimbMps)) s.climbMps += (s.tClimbMps - s.climbMps) * vAlpha;
  if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;

  const eventAgeMs = Math.max(0, serverNow() - (s.lastPacketMs || serverNow()));
  // Delayed feeds (Flymaster play_delay) carry a constant ~240 s event age
  // while packets keep arriving: freshness is the receipt cadence since the
  // last seed, not the event age — else every pose freezes (motionScale 0).
  const recvAgeMs = Number.isFinite(s.recvWallMs) ? Math.max(0, serverNow() - s.recvWallMs) : eventAgeMs;
  const ageMs = Math.min(eventAgeMs, recvAgeMs);
  // Stay at full confidence until close to the stale limit, then fade — a
  // fresh packet used to restore confidence from ~0.3 to 1 in one frame. The
  // limit is this marker's adaptive budget from the seed (sparse/delayed
  // feeds get a longer one); legacy states without it keep the fixed budget.
  const maxAgeMs = Number.isFinite(s.maxAgeMs) && s.maxAgeMs > 0 ? s.maxAgeMs : S3D_LIVE_EXTRAP_MAX_AGE_MS;
  const fadeMs = Math.min(1500, maxAgeMs / 2);
  const targetConfidence = ageMs <= maxAgeMs - fadeMs
    ? 1 : Math.max(0, (maxAgeMs - ageMs) / fadeMs);
  // Ease confidence as well: a fresh packet whose timestamp is already old
  // must not restore full speed in one frame.
  s.confidence = Number.isFinite(s.confidence)
    ? s.confidence + (targetConfidence - s.confidence) * vAlpha : targetConfidence;
  const confidence = s.confidence;
  // Keep the target moving with the aircraft and re-measure the along error
  // live; a frozen target plus a one-sided seed was the stop-start weave.
  advanceExtrapTarget(s, dt, ageMs, maxAgeMs);
  {
    const latM = 111320;
    const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
    const rad = s.courseDeg * Math.PI / 180;
    const north = (s.targetLat - s.lat) * latM;
    const east = s3dWrapLon(s.targetLon - s.lon) * lonM;
    if (Number.isFinite(north) && Number.isFinite(east)) {
      s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad) + east * Math.sin(rad)));
    }
  }
  // Motion keeps a floor while the extrapolation budget fades, then stops once
  // the data is truly gone. The cutoff scales with the observed fix interval
  // (at least the old fixed 32 s) so sparse feeds glide between fixes instead
  // of freezing in the tail of every interval, but a dead feed still stops
  // within ~2 missed fixes.
  const motionCutoffMs = Math.max(S3D_LIVE_EXTRAP_MAX_AGE_MS * 4,
    Math.min(180000, Math.max(2 * (Number.isFinite(s.pktIntervalMs) ? s.pktIntervalMs : 0), maxAgeMs)));
  const motionScale = ageMs > motionCutoffMs ? 0 : 0.4 + 0.6 * confidence;
  const moving = s.speedMps > 0.5 && Number.isFinite(s.courseDeg);
  if (moving && motionScale > 0 && dt > 0) {
    // Heading: bounded first-order follower toward the bearing to the target.
    // The old feed+pursuit integration was a double integrator (packet course
    // steps plus steering switching on/off around the target), which wove the
    // marker side to side. A first-order follower cannot overshoot.
    const latM = 111320;
    const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
    const tN = (s.targetLat - s.lat) * latM;
    const tE = s3dWrapLon(s.targetLon - s.lon) * lonM;
    const tDist = Math.hypot(tN, tE);
    const rad0 = s.courseDeg * Math.PI / 180;
    const tAlong = tN * Math.cos(rad0) + tE * Math.sin(rad0);
    // Only steer toward a target that is ahead (turning to one behind spins the
    // marker around); otherwise ease back to the aircraft's own course.
    const targetCrs = (Number.isFinite(tDist) && tDist > 30 && tAlong > 0)
      ? Math.atan2(tE, tN) * 180 / Math.PI
      : (Number.isFinite(s.tCourseDeg) ? s.tCourseDeg : s.courseDeg);
    const err = ((targetCrs - s.courseDeg + 540) % 360) - 180;
    // Same deadband as the follow path: a bearing error of a degree or two is
    // packet noise, and steering on it made the marker's ground spot chatter.
    const errDead = Math.abs(err) <= 2 ? 0 : err - Math.sign(err) * 2;
    const maxStep = 15 * dt;
    const step = Math.max(-maxStep, Math.min(maxStep, errDead * (1 - Math.exp(-dt / 0.8))));
    s.courseDeg = s3dWrapLon(s.courseDeg + step * confidence);
    s.turnRateDps = step / dt; // effective rate, telemetry only
    s.tTurnRateDps = s.turnRateDps;
    // Along-track error becomes a bounded speed change, never a positional
    // jump: behind speeds up, ahead slows down, never backwards.
    const alongErr = Number.isFinite(s.corrAlongM) ? s.corrAlongM : 0;
    // Same deadband as the follow path: match the aircraft's speed on track.
    const excess = Math.max(0, Math.abs(alongErr) - 100);
    const targetFactor = 1 + Math.sign(alongErr) * Math.min(1, excess / 300) * 0.5;
    const kFactor = 1 - Math.exp(-dt / 1.0);
    s.speedFactor = Number.isFinite(s.speedFactor)
      ? s.speedFactor + (targetFactor - s.speedFactor) * kFactor : targetFactor;
    const dist = s.speedMps * s.speedFactor * dt * motionScale;
    const rad = s.courseDeg * Math.PI / 180;
    s.lat += (dist / 111320) * Math.cos(rad);
    s.lon = s3dWrapLon(s.lon + (dist / (111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180)))) * Math.sin(rad));
    // Do not integrate climb into the display pose: packet altitude already
    // arrives delayed by the feed, so adding climb every frame lifted the
    // marker above it and the next packet yanked it back down. Altitude eases
    // only toward the newest packet via corrAltM.
  } else {
    // Not moving, or the extrapolation budget expired: FREEZE the last pose.
    // Easing back to the raw fix looked like the aircraft flying backwards.
    // The next packet re-anchors (gap check in s3dSeedLiveExtrapolation).
    s.turnRateDps *= Math.exp(-dt / 1.5);
  }
  return { lat: s.lat, lon: s.lon, alt: s.alt, interpolated: moving && confidence > 0 && dt > 0 };
}

function ensureMarkerSmoothRaf() {
  if (markerSmoothRaf != null) return;
  let lastMarkerRepaintMs = 0;
  const step = () => {
    markerSmoothRaf = null;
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
        if (addr && followedAddress && canonicalAddress(addr) === canonicalAddress(followedAddress)) {
          const fp = liveFollowDisplayPos(addr);
          if (fp && Number.isFinite(fp.lat) && Number.isFinite(fp.lon)) pose = fp;
        }
        if (!pose) pose = s3dStepLiveExtrapolation(m, now);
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
                if (pathD === ICONS.vehicle || pathD === ICONS.walking) {
                  const gt = groundPictogramTransform(m._data, 0);
                  if (gt) svg.style.transform = gt;
                } else {
                  svg.style.transform = `rotate(${dc}deg)`;
                }
              }
            }
            any = true;
          }
          // Keep this aircraft's drawn track attached to its gliding marker.
          if (addr) syncTrackHeadLine(addr, pose);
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
          ? s3dWrapLon(m._displayCourse + s3dWrapLon(rawCourse - m._displayCourse) * alpha)
          : rawCourse;
        // Feed the eased bearing back to the icon builder and rotate the live
        // SVG in place; otherwise the icon snapped to the raw packet bearing
        // on every poll while only the position used this eased course.
        if (m._data) m._data.displayCourse = m._displayCourse;
        const svg = iconSvgFor(m);
        if (svg) {
          const pathD = svg.querySelector('path')?.getAttribute('d') || '';
          if (pathD === ICONS.vehicle || pathD === ICONS.walking) {
            const gt = groundPictogramTransform(m._data, 0);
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
        const desired = s3dWrapLon(course + offset);
        const dRad = desired * Math.PI / 180;
        const stepM = Math.min(dist * latM, Math.max(300, dist * latM) * 0.35);
        m.setLatLng([
          cur.lat + (Math.cos(dRad) * stepM * alpha) / latM,
          s3dWrapLon(cur.lng + (Math.sin(dRad) * stepM * alpha) / lonM)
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
      if (isFollowedLiveMarker(item)) {
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item._liveExtrap = null;
        item.el.classList.remove('s3d-extrapolated');
        repaintIfVisible(item);
        return;
      }
      if (item._liveExtrap) {
        const beforeLat = item.lat, beforeLon = item.lon, beforeAlt = item.alt;
        const pose = s3dStepLiveExtrapolation(item, now);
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
          if (!map3dActive || map3dPaused) {
            item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
            s3dUpdateDomMarkerPosition(item);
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
        s3dUpdateDomMarkerPosition(item);
        repaintIfVisible(item);
        return;
      }
      if (dist < 0.00001) {
        item.lat = item._s3dTargetLat; item.lon = item._s3dTargetLon;
        if (item._s3dTargetAlt != null) item.alt = item._s3dTargetAlt;
        item._s3dTargetLat = item._s3dTargetLon = item._s3dTargetAlt = null;
        item._s3dSmoothStart = null;
        item.s3dProjFrame = -1; item.s3dProjX = undefined; item.s3dProjY = undefined;
        s3dUpdateDomMarkerPosition(item);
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
      s3dUpdateDomMarkerPosition(item);
      repaintIfVisible(item);
      any = true;
    };
    for (const m of markers.values()) smoothOne(m);
    for (const m of searchResultMarkers.values()) smoothOne(m);
    if (typeof map3dDomMarkers !== 'undefined' && map3dDomMarkers) {
      for (const item of map3dDomMarkers.values()) {
        if (item && typeof item.key === 'string' && item.key.startsWith('live:')) smooth3dOne(item);
      }
    }
    // Keep the 3D tube heads attached to their gliding markers (self-throttled;
    // only the short head tubes rebuild, the main tubes never re-spline).
    s3dUpdateTrackHeads();
    // Throttle marker-driven repaints to ~10 fps: continuously gliding
    // markers otherwise force full-scene repaints at display rate forever
    // (30 fps still pinned a Chrome renderer at ~100% CPU idle with ~70
    // competition markers in sat3d — DOM markers glide at display rate
    // regardless; only the WebGL scene refresh drops to 10 fps, which is
    // visually smooth at map zooms). Camera-driven renders (pan/zoom/
    // follow) use MapLibre's own loop.
    // needRepaint is only set by visible movers (repaintIfVisible above), so
    // an idle camera with only off-screen traffic requests no repaints here.
    if (needRepaint && map3dActive && now - lastMarkerRepaintMs >= 100) {
      lastMarkerRepaintMs = now;
      try { map3d?.triggerRepaint?.(); } catch (_) {}
    }
    if (any) markerSmoothRaf = requestAnimationFrame(step);
  };
  markerSmoothRaf = requestAnimationFrame(step);
}
// findAircraftByAddress's memo cache, declared with the live state BEFORE
// initCompetitions: comp.js compAddr() resolves through it during the
// synchronous autoload normalize inside initCompetitions, i.e. long before
// the function's textual position further down — a `let` there is still in
// its TDZ at that point and aborts module evaluation (dead toolbar).
let addrFindCache = null;
let aircraft = [];
// Competitions (comp.js). Init runs after the live-state declarations (the
// sidebar list resolves live aircraft) and before any saved-layer application.
// The Leaflet task layer itself is created at comp.js import, so the layers
// control above already holds it.
initCompetitions({
  get map() { return map; },
  get map3d() { return map3d; },
  get map3dReady() { return map3dReady; },
  get map3dActive() { return map3dActive; },
  get cameraMoving() { return cameraMovingNow(); },
  get map3dPaused() { return map3dPaused; },
  get autoGlobeActive() { return autoGlobeActive; },
  get POPUP_OPTIONS() { return POPUP_OPTIONS; },
  get THEME() { return THEME; },
  get S3D_TASK() { return S3D_TASK; },
  get S3D_EMPTY_FC() { return S3D_EMPTY_FC; },
  get s3dArrowLayer() { return s3dArrowLayer; },
  get s3dSetData() { return s3dSetData; },
  get s3dThree() { return s3dThree; },
  get s3dDisposeObject() { return s3dDisposeObject; },
  get s3dProject3DPoint() { return s3dProject3DPoint; },
  get s3dEnsureTaskPointImage() { return s3dEnsureTaskPointImage; },
  get s3dResolveColor() { return s3dResolveColor; },
  get s3dAirspaceTerrainFloor() { return s3dAirspaceTerrainFloor; },
  get s3dDensifyVolumeRing() { return s3dDensifyVolumeRing; },
  get s3dBuildVolumeRingMeshes() { return s3dBuildVolumeRingMeshes; },
  get s3dVolumeBaseTubeGeom() { return s3dVolumeBaseTubeGeom; },
  get s3dVolumeCullBounds() { return s3dVolumeCullBounds; },
  get s3dVolumeBoundsKey() { return s3dVolumeBoundsKey; },
  get s3dTerrainVersion() { return s3dTerrainVersion; },
  get s3dVolumeBuildBegin() { return s3dVolumeBuildBegin; },
  get s3dVolumeBuildEnd() { return s3dVolumeBuildEnd; },
  get showToast() { return showToast; },
  get esc() { return esc; },
  get haversineKm() { return haversineKm; },
  get bearingDeg() { return bearingDeg; },
  get fmtAge() { return fmtAge; },
  get serverNow() { return serverNow; },
  get getResolvedType() { return getResolvedType; },
  get findAircraftByAddress() { return findAircraftByAddress; },
  get canonicalAddress() { return canonicalAddress; },
  get displayName() { return displayName; },
  get displayRegistration() { return displayRegistration; },
  get displayModel() { return displayModel; },
  get typeName() { return typeName; },
  get typeStripeColor() { return typeStripeColor; },
  get fmtAlt() { return fmtAlt; },
  get fmtDistanceKm() { return fmtDistanceKm; },
  get renderAircraftList() { return renderAircraftList; },
  get buildRowHtml() { return buildRowHtml; },
  get render() { return render; },
  get restoreCompMemberPositions() { return restoreCompMemberPositions; },
  get openAircraftOnMap() { return openAircraftOnMap; },
  get selectedTracks() { return selectedTracks; },
  get aircraft() { return aircraft; },
  get s3dBulkZoomActive() { return s3dBulkZoomActive; },
  get S3D_BULK_MAX_ZOOM() { return S3D_BULK_MAX_ZOOM; },
  get replayActive() { return replayActive; },
  get syncAutoTracks() { return syncAutoTracks; },
  get closeToolbarMenu() { return closeToolbarMenu; },
  get revealMapForListAction() { return revealMapForListAction; }
});
// Cinematic director (cine.js). Same getter-bridge pattern as comp.js: values
// are read lazily at camera-tick time, long after the late declarations below.
initCinematic({
  getMap3d: () => map3d,
  getReplayActive: () => replayActive,
  getReplayTsMs: () => replayTsMs,
  getReplayPoints: () => replayPoints,
  getAircraft: () => aircraft,
  findAircraftByAddress,
  canonicalAddress,
  getSelectedTracks: () => selectedTracks,
  getAutoSelectedTracks: () => autoSelectedTracks,
  // The list the 3D markers are actually drawn from (type/search/filter pills).
  getFilteredAircraft: () => (typeof filtered === 'function' ? filtered() : []),
  competitionTopAddresses,
  competitionTourAddresses,
  competitionRankedAddresses,
  competitionPilotLanded,
  competitionPilotRetrieve: addr => (typeof compIsRetrieve === 'function' ? compIsRetrieve(addr) : false),
  activeTaskBounds,
  distMeters,
  stationRangePointKm,
  rawTerrainMaxM,
  s3dWrapLon,
  bearingDeg,
  s3dViewportSize,
  camEyeFromCenter,
  inferActivityFor,
  getDisplayStatus
});
let fetching = false;
let wasDisconnected = false;
let liveFailures = 0;
// F3: last live-fetch failure, shown in the diagnostics report.
let lastLiveFetchError = null;
let serverClockOffsetMs = 0;
let userLocationMarker = null;
let needMeta = true;
let lastNameUpdated = 0;
let lastMetaBounds = null;
const knownIds = new Map(); // address -> last seen ms

let followedAddress = null;
// Every selected aircraft is a first-class selection: track, HUD, and row dot.
// Follow is only a camera/centering mode; it no longer creates a separate
// single-aircraft focus state.
let varioTrackMode = savedVarioTrackMode;
let activeTrackAddress = null;
const lastPinnedStatus = new Map();
const alerts24hHistory = new Map();
let replayActive = false;
let replayBarCollapsed = false;
let replayRafId = null;
let replayFollowAddress = null;
let replayPoints = [];
let replayFocusMarker = null;
let replayTrackPoints = [];     // Every recorded fix, used for interpolation
let replayTrackSegments = [];   // Distinct flights: [{startTs, endTs, points}]
let replayRenderSegments = [];  // Thinned copy used only for drawing polylines
let replayTrackPromise = null;
let replaySource = 'server';    // 'server' | 'igc'
let igcTracks = new Map();      // id -> {id,label,pilot,gliderType,aircraftType,color,points,segments,startMs,endMs,visible,filename,stats}
let igcAlignMode = 'none';      // 'none' | 'start'
let igcReplayBaseSig = '';
const REPLAY_TRACK_GAP_S = 600; // No fixes for 10 minutes starts a new track
const REPLAY_MAX_INTERP_SPEED_MS = 100; // Ignore corrupt hops faster than 360 km/h
const REPLAY_MOVE_SPEED_MS = 3; // ~11 km/h: below this a parked aircraft is stationary
const REPLAY_MOVE_DISTANCE_M = 100; // Ignore position jitter while parked
const REPLAY_MOVE_MIN_LEGS = 3; // A single GPS jitter spike is not a launch
const compactReplayUi = () => window.matchMedia('(max-width:800px)').matches;
let replayOnlyFocus = false;
let replayDirection = 1;
let replaySpeedValue = 1;
const REPLAY_SPEED_STEPS = [1, 2, 5, 10, 20, 30, 50];
const REPLAY_RANGE_LABELS = ['15m', '1h', '6h', '12h', '24h'];
const REPLAY_RANGE_TITLES = ['15 minutes from slider', '1 hour from slider', '6 hours from slider', '12 hours from slider', '24 hours from slider'];
const REPLAY_RANGE_MINUTES = [15, 60, 360, 720, 1440];
function replayRangeIndexForActiveWindow(value) {
  const minutes = Number(value) / 60;
  const idx = REPLAY_RANGE_MINUTES.indexOf(minutes);
  return idx >= 0 ? idx : REPLAY_RANGE_MINUTES.length - 1;
}
let replayRangeIndex = replayRangeIndexForActiveWindow(savedMarkerWindow);
let replayWindowStartMs = null;
let replayCompWindow = null; // fixed SSS->task-end window during competition replay (set via G from comp.js)
let replayTsMs = 0;
let replayLastTickMs = 0;
let replayLastPanAtMs = 0;
let replayTimeReadoutSig = '';
let replayTrackLineSig = '';
let replayProgressCutoff = -1;
let replayProgressKey = '';
let replayTrackLineAtMs = 0;
let replaySliceSeq = 0;
let replayTrackSeq = 0;
let replaySliceAbort = null;
let replayTrackAbort = null;
let lastReplaySliceFetchAtMs = 0;
const REPLAY_SLICE_MIN_INTERVAL_MS = 700;
let lastReplaySliceMinute = null;
let lastReplayScrubValue = null;

try {
  const savedAlerts = JSON.parse(localStorage.getItem(ALERTS_24H_STORAGE_KEY) || '[]');
  const nowInit = Date.now();
  if (Array.isArray(savedAlerts)) {
    for (const item of savedAlerts) {
      if (item && item.address && item.status && Number.isFinite(Number(item.tsMs))) {
        if ((nowInit - Number(item.tsMs)) <= ALERT_24H_TTL_MS && !/^need a ride/i.test(String(item.status))) {
          alerts24hHistory.set(String(item.address).toLowerCase(), {
            address: String(item.address).toLowerCase(),
            name: String(item.name || item.address).toUpperCase(),
            status: cleanAlertStatus(item.status),
            lastStatus: cleanAlertStatus(item.lastStatus || item.status),
            lat: Number.isFinite(Number(item.lat)) ? Number(item.lat) : null,
            lon: Number.isFinite(Number(item.lon)) ? Number(item.lon) : null,
            raw: String(item.raw || ''),
            tsMs: Number(item.tsMs),
            firstTsMs: Number.isFinite(Number(item.firstTsMs)) && Number(item.firstTsMs) > 0
              ? Number(item.firstTsMs) : Number(item.tsMs),
            latestTsMs: Number.isFinite(Number(item.latestTsMs)) ? Number(item.latestTsMs) : Number(item.tsMs),
            normalAfter: Boolean(item.normalAfter),
            alertStillOn: Boolean(item.alertStillOn)
          });
        }
      }
    }
  }
} catch (e) {}

function save24hAlerts(nowMs) {
  try {
    const pruned = [...alerts24hHistory.values()]
      .filter(item => (nowMs - item.tsMs) <= ALERT_24H_TTL_MS && !/^need a ride/i.test(String(item.status)))
      .sort((a, b) => b.tsMs - a.tsMs)
      .slice(0, 100);
    localStorage.setItem(ALERTS_24H_STORAGE_KEY, JSON.stringify(pruned));
  } catch (e) {}
}

const pinnedAircraft = new Set();
try {
  const savedPins = JSON.parse(localStorage.getItem(PINNED_STORAGE_KEY) || '[]');
  if (Array.isArray(savedPins)) savedPins.forEach(id => { if (typeof id === 'string' && id) pinnedAircraft.add(canonicalAddress(id)); });
} catch (e) {}

function savePinnedAircraft() {
  try { localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify([...pinnedAircraft])); } catch (e) {}
}

function togglePin(address) {
  const key = canonicalAddress(address);
  if (!key) return;
  if (pinnedAircraft.has(key)) {
    pinnedAircraft.delete(key);
    lastPinnedStatus.delete(key);
  } else pinnedAircraft.add(key);
  savePinnedAircraft();
  render();
  requestAnimationFrame(() => focusListRow(key));
}

const selectedTracks = new Map();
// Tracks selected by the competition top-3 auto-sync. A manual toggle takes
// ownership of an address so it is never auto-unselected when it drops out.
const autoSelectedTracks = new Set();
// Reload already-selected tracks when a different competition task becomes active.
let lastCompTrackKey = '';
let autoSelectionInProgress = false;
const buddies = new Map();
// Starred aircraft are saved only when the star button is pressed. Restoring them
// re-creates the star (colour + name) without selecting a track: the star owns the
// marker halo and track-dot colour, selection stays a separate manual toggle.
try {
  const savedBuddies = JSON.parse(localStorage.getItem(BUDDIES_STORAGE_KEY) || '[]');
  if (Array.isArray(savedBuddies)) {
    const seen = new Set();
    for (const item of savedBuddies) {
      const address = typeof item?.address === 'string' ? canonicalAddress(item.address) : '';
      if (!address || seen.has(address)) continue;
      seen.add(address);
      const color = /^#[0-9a-f]{6}$/i.test(String(item?.color || '')) ? String(item.color) : THEME.accent;
      const name = typeof item?.name === 'string' && item.name.trim()
        ? item.name.trim().slice(0, 64)
        : address.toUpperCase();
      buddies.set(address, { color, name });
    }
  }
} catch (e) {}

function normalizeBuddyAddress(address) {
  const clean = typeof address === 'string' ? canonicalAddress(address) : '';
  return clean || null;
}

function saveBuddies() {
  const list = [];
  for (const [address, buddy] of buddies) {
    const live = findAircraftByAddress(address);
    if (live) buddy.name = displayName(live);
    list.push({
      address,
      color: /^#[0-9a-f]{6}$/i.test(String(buddy.color || '')) ? String(buddy.color) : THEME.accent,
      name: buddy.name || address.toUpperCase()
    });
  }
  try { localStorage.setItem(BUDDIES_STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
}

function syncBuddyNames() {
  let changed = false;
  for (const [address, buddy] of buddies) {
    const live = findAircraftByAddress(address);
    if (!live) continue;
    const name = displayName(live);
    if (buddy.name !== name) {
      buddy.name = name;
      changed = true;
    }
  }
  return changed;
}

function addBuddy(address, color = null) {
  const key = normalizeBuddyAddress(address);
  if (!key) return false;
  const target = findAircraftByAddress(key);
  const track = selectedTracks.get(key);
  const existing = buddies.get(key);
  const savedColor = existing && /^#[0-9a-f]{6}$/i.test(String(existing.color || '')) ? String(existing.color) : null;
  const chosen = /^#[0-9a-f]{6}$/i.test(String(color || ''))
    ? String(color)
    : savedColor || (/^#[0-9a-f]{6}$/i.test(String(track?.color || '')) ? String(track.color) : pickTrackColor());
  if (!existing) {
    buddies.set(key, { color: chosen, name: target ? displayName(target) : key.toUpperCase() });
  } else if (!savedColor) {
    existing.color = chosen;
  }
  saveBuddies();
  updateListHint();
  render();
  requestAnimationFrame(() => focusListRow(key));
  return true;
}

function removeBuddy(address) {
  const key = normalizeBuddyAddress(address);
  if (!key || !buddies.has(key)) return false;
  buddies.delete(key);
  saveBuddies();
  render();
  requestAnimationFrame(() => focusListRow(key));
  return true;
}

function toggleBuddy(address) {
  const key = normalizeBuddyAddress(address);
  if (!key) return false;
  return buddies.has(key) ? removeBuddy(key) : addBuddy(key);
}

syncClearTracksButton();
let trackReqSeq = 0;


// A selected station only gets a reception circle when its best 24h fix is
// farther than this. The radius is the farthest-heard distance in metres.
const STATION_RANGE_MIN_KM = 1;

const ddbCache = new Map();
const aprsCache = new Map();
const lastKnownCache = new Map();
const telemetryCache = new Map();
const parsedLineCache = new Map();
const nameCache = new Map();
try {
  const savedNames = JSON.parse(localStorage.getItem(NAME_CACHE_STORAGE_KEY) || '{}');
  if (savedNames && typeof savedNames === 'object' && !Array.isArray(savedNames)) {
    for (const [id, name] of Object.entries(savedNames)) {
      const clean = cleanName(name);
      const key = String(id || '').trim().toLowerCase();
      if (key && clean) nameCache.set(key, clean);
    }
  }
} catch (e) {}

function normalizeDdbInfo(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  return {
    callsign: String(info.callsign ?? ''),
    registration: String(info.registration ?? ''),
    model: String(info.model ?? ''),
    ddbAircraftType: String(info.ddbAircraftType ?? '')
  };
}

function setDdbCacheEntry(id, info) {
  const key = String(id || '').trim().toLowerCase();
  const normalized = normalizeDdbInfo(info);
  if (!key || !normalized) return false;
  const prev = ddbCache.get(key);
  if (prev && ['callsign', 'registration', 'model', 'ddbAircraftType']
    .every(field => String(prev[field] ?? '') === normalized[field])) return false;
  ddbCache.set(key, normalized);
  return true;
}

function saveDdbCache() {
  try {
    const entries = [...ddbCache.entries()]
      .filter(([id, info]) => id && normalizeDdbInfo(info))
      .slice(-DDB_CACHE_MAX);
    localStorage.setItem(DDB_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (e) {}
}

try {
  const savedDdb = JSON.parse(localStorage.getItem(DDB_CACHE_STORAGE_KEY) || '{}');
  if (savedDdb && typeof savedDdb === 'object' && !Array.isArray(savedDdb)) {
    for (const [id, info] of Object.entries(savedDdb)) setDdbCacheEntry(id, info);
  }
} catch (e) {}

function saveNameCache() {
  try {
    const entries = [...nameCache.entries()]
      .filter(([id, name]) => id && cleanName(name))
      .slice(-NAME_CACHE_MAX);
    localStorage.setItem(NAME_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch (e) {}
}

const lastAltCache = new Map();
const lastClimbCache = new Map();
const wxCache = new Map();
const stationStatsCache = new Map();

const serverNow = () => Date.now() + serverClockOffsetMs;

function fmtAge(sec) {
  if (sec < 60) return `${sec}s ago`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m ago` : `${h}h ago`;
}

function updateStatusUpdated() {
  const el = $('statusUpdated');
  if (!el) return;
  if (!lastFetchOkAtMs) {
    el.textContent = '';
    return;
  }
  const sec = Math.max(0, Math.floor((Date.now() - lastFetchOkAtMs) / 1000));
  el.textContent = `· updated ${sec < 60 ? `${sec}s` : fmtAge(sec).replace(' ago', '')} ago`;
}

function setStatus(kind, text) {
  lastStatusKind = kind;
  lastStatusText = text;
  $('statusDot').className = 'dot ' + kind;
  $('statusText').textContent = text;
  updateStatusUpdated();
  renderFeedStatusBanner();
}

// The sidebar status line stays compact; this banner explains degraded states
// and offers a direct retry. Per-second age text is outside the aria-live
// status line so screen readers are not interrupted on every tick.
// Cold start: give the first connection attempt a grace period before
// explaining a degraded feed — the status line already says "Connecting".
const feedBannerGraceUntilMs = Date.now() + 10000;
function renderFeedStatusBanner() {
  const banner = $('feedStatusBanner');
  if (!banner) return;
  if (replayActive) { banner.hidden = true; return; }
  // A tab that was backgrounded (or a device waking up) still holds the last
  // payload timestamp until its first poll completes; that is not a collector
  // pause, so keep the banner hidden until fetchLive resolves.
  if (feedResumePending) { banner.hidden = true; return; }
  // Nothing has ever connected and we are still inside the grace window:
  // "Connecting…" is the expected state, not a problem to explain.
  if (!lastFetchOkAtMs && !feedDataUpdatedMs && Date.now() < feedBannerGraceUntilMs) { banner.hidden = true; return; }

  const now = Date.now();
  const fetchAgeSec = lastFetchOkAtMs
    ? Math.max(0, Math.floor((now - lastFetchOkAtMs) / 1000)) : null;
  const dataAgeSec = feedDataUpdatedMs
    ? Math.max(0, Math.floor((serverNow() - feedDataUpdatedMs) / 1000)) : null;

  let kind = 'warning', title = '', detail = '', age = '';
  if (!lastFetchOkAtMs && liveFailures >= 2) {
    kind = 'error';
    title = 'Feed unavailable';
    detail = 'ogn-proxy.php has not returned data yet. Check the proxy service, then retry.';
  } else if (liveFailures > 0 && fetchAgeSec !== null && fetchAgeSec > 30) {
    title = 'Live updates delayed';
    detail = 'The browser cannot reach the proxy reliably; showing the last data received.';
    age = `last fetch ${fmtAge(fetchAgeSec)}`;
  } else if (dataAgeSec === null) {
    title = lastFetchOkAtMs ? 'Feed status unknown' : 'Waiting for first data…';
    detail = 'Waiting for the first successful proxy response.';
  } else if (dataAgeSec > 120 && feedPausedConfirmPolls >= 2) {
    kind = 'error';
    title = 'Collector looks paused';
    detail = 'No new positions have been stored for over two minutes. Existing aircraft may be stale.';
    age = `newest packet ${fmtAge(dataAgeSec)}`;
  } else if (dataAgeSec > 60 && feedSlowConfirmPolls >= 2) {
    title = 'Feed running slow';
    detail = 'The newest stored position is older than usual; delayed packets will appear automatically.';
    age = `newest packet ${fmtAge(dataAgeSec)}`;
  } else {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  banner.className = `feed-status-banner ${kind}`;
  const icon = $('feedStatusIcon'), titleEl = $('feedStatusTitle');
  const detailEl = $('feedStatusDetail'), ageEl = $('feedStatusAge');
  if (icon) icon.textContent = kind === 'error' ? '⚠' : '⏱';
  if (titleEl) titleEl.textContent = title;
  if (detailEl) detailEl.textContent = detail;
  if (ageEl) ageEl.textContent = age;
}

function showToast(msg, durationMs = 1800) {
  let t = document.getElementById('appToast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'appToast';
    t.className = 'app-toast';
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');
  }
  const mapWrap = $('mapWrap');
  const host = document.fullscreenElement === mapWrap || mapWrap?.classList.contains('map-fullscreen')
    ? mapWrap
    : document.body;
  if (t.parentElement !== host) host.appendChild(t);
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.remove('show'), durationMs);
}

function showMessagePopup(msg) {
  if (hashMessagePopup) {
    map.closePopup(hashMessagePopup);
    hashMessagePopup = null;
  }
  const latlng = Array.isArray(initialCenter) &&
    Number.isFinite(initialCenter[0]) && Number.isFinite(initialCenter[1])
    ? initialCenter
    : map.getCenter();

  hashMessagePopup = L.popup({ ...POPUP_OPTIONS, maxWidth: 320, autoPan: false, keepInView: false })
    .setLatLng(latlng)
    .setContent(`<div class="message-popup"><div class="popup-title"><span class="popup-name">${esc(msg)}</span></div></div>`)
    .openOn(map);

  requestAnimationFrame(() => {
    if (hashMessagePopup) keepPopupAboveBottomBar(hashMessagePopup.getElement());
  });
}

function showHashLookupMessage(msg) {
  hashLookupMessageUntilMs = Date.now() + 6000;
  setStatus('error', msg);
  showToast(msg, 6000);
  showMessagePopup(msg);
}

// Restore competition members whose last packet is older than the Active
// window (and therefore absent from a fresh live payload after a reload) from
// the server's 24h last-known store into lastKnownCache, which rebuildAircraftArray
// already turns into cards. Only missing, non-Bircom members are fetched.
async function restoreCompMemberPositions(addresses) {
  const list = [...new Set((addresses || []).map(canonicalAddress).filter(Boolean))];
  if (!list.length) return;
  let added = 0;
  for (const addr of list) {
    if (isBircomAddress(addr) || findAircraftByAddress(addr)) continue;
    try {
      const res = await proxyFetch(`ogn-proxy.php?info=1&id=${encodeURIComponent(addr)}`, { cache: 'no-store' });
      if (!res.ok) continue;
      const data = await res.json();
      if (!data?.found || !data.raw) continue;
      const tsMs = (Number(data.timestamp) || 0) * 1000;
      const receiptMs = Number(data.received) > 0 ? Number(data.received) * 1000 : tsMs;
      const id = canonicalAddress(data.id || addr);
      lastKnownCache.set(id, {
        raw: data.raw,
        hex_id: data.hex_id || id,
        received_at: HMS_FORMAT.format(receiptMs),
        timestamp: tsMs,
        receipt: receiptMs
      });
      added++;
    } catch (_) {}
  }
  if (added) { rebuildAircraftArray(); render(); }
}

async function loadHashAircraft(id) {
  const requestedId = canonicalAddress(id);
  if (!requestedId) return;
  if (isBircomAddress(requestedId)) {
    const activateBircom = () => {
      if (!markers.has(requestedId) && !findAircraftByAddress(requestedId)) return false;
      if (pendingHashSelect === requestedId) pendingHashSelect = null;
      if (hashSelectAddress === requestedId) hashSelectAddress = null;
      if (!selectedTracks.has(requestedId)) toggleSelection(requestedId, false);
      revealMapForListAction();
      openAircraftOnMap(requestedId);
      return true;
    };
    if (activateBircom()) return;
    // Bircom nodes may still be loading on startup; keep hash pending and retry.
    fetchBircomNodes(true).catch(() => {});
    setTimeout(() => {
      if ((pendingHashSelect === requestedId || hashSelectAddress === requestedId)
          && !markers.has(requestedId) && !findAircraftByAddress(requestedId)) {
        showHashLookupMessage('Bircom station not available');
      }
    }, 8000);
    return;
  }
  try {
    const res = await proxyFetch(`ogn-proxy.php?info=1&id=${encodeURIComponent(requestedId)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const canonicalId = canonicalAddress(data.id || requestedId);

    // Old shared links may carry a relay alias; rewrite them to the stable hex.
    if (pendingHashSelect === requestedId) pendingHashSelect = canonicalId;
    if (hashSelectAddress === requestedId) hashSelectAddress = canonicalId;

    const activateLive = () => {
      if (pendingHashSelect !== canonicalId) return false;
      pendingHashSelect = null;
      if (!selectedTracks.has(canonicalId)) toggleSelection(canonicalId, false);
      revealMapForListAction();
      openAircraftOnMap(canonicalId);
      return true;
    };

    // Live data may have arrived while this lookup was in flight.
    if (markers.has(canonicalId)) {
      activateLive();
      return;
    }

    if (!data.found) {
      showHashLookupMessage('Aircraft not seen in last 24 hours');
      return;
    }

    const tsMs = (Number(data.timestamp) || 0) * 1000;
    if (!Number.isFinite(tsMs) || !data.raw) {
      showHashLookupMessage('Could not load last known position');
      return;
    }

    const receiptMs = Number(data.received) > 0 ? Number(data.received) * 1000 : tsMs;
    lastKnownCache.set(canonicalId, {
      raw: data.raw,
      hex_id: data.hex_id || canonicalId,
      received_at: HMS_FORMAT.format(receiptMs),
      timestamp: tsMs,
      receipt: receiptMs
    });
    if (data.name) { nameCache.set(canonicalId, String(data.name)); saveNameCache(); }
    const ddbId = String(data.ddb_id || '').toLowerCase();
    if (ddbId && setDdbCacheEntry(ddbId, {
      callsign: data.callsign || '',
      registration: data.registration || '',
      model: data.model || '',
      ddbAircraftType: data.aircraft_type || ''
    })) saveDdbCache();

    rebuildAircraftArray();
    render();
    activateLive();
  } catch (err) {
    console.warn('ogn-tracker hash aircraft lookup failed', err);
    showHashLookupMessage('Could not load last known position');
  }
}

let _urlHashLastMs = 0;
let _urlHashTimer = null;
function updateUrlHash(force = false) {
  const doUpdate = () => {
    _urlHashLastMs = Date.now();
    _urlHashTimer = null;
    const c = map.getCenter();
    // F1: during server replay the link carries the moment itself — followed
    // aircraft, playhead ts, range and camera mode — so a shared URL reopens
    // the exact sky. IGC replay is browser-local and is never linkable.
    const serverReplay = replayActive && replaySource === 'server' && replayFollowAddress;
    // Comp roster replay: carry the task serverId even when no aircraft is
    // focused, so a copied link reopens the roster replay. Without a ts
    // token the recipient starts at SSS (see the hash-replay apply path).
    const compServerId = (replayActive && replaySource === 'server' && typeof compReplayShareServerId === 'function')
      ? String(compReplayShareServerId() || '')
      : '';
    const aircraft = serverReplay
      ? encodeURIComponent(replayFollowAddress)
      : (compServerId ? '' : (activeTrackAddress ? encodeURIComponent(activeTrackAddress) : ''));
    const view = typeof getCurrentViewToken === 'function' ? getCurrentViewToken() : '';
    let replaySuffix = '';
    if ((serverReplay || compServerId) && Number.isFinite(replayTsMs) && replayTsMs > 0) {
      const cam = replayCameraModeName();
      replaySuffix = `,${Math.floor(replayTsMs / 1000)},${replayRangeIndex},${(cam === 'cc' || cam === 'fpv') ? cam : ''}`;
    }
    if (compServerId) {
      replaySuffix = replaySuffix
        ? `${replaySuffix},${encodeURIComponent(compServerId)}`
        : `,,,,${encodeURIComponent(compServerId)}`;
    }
    const hash = `#${c.lat.toFixed(4)},${c.lng.toFixed(4)},${map.getZoom()},${aircraft},${view}${replaySuffix}`;
    // Preserve any list-mode history marker when the map hash changes.
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
    try { localStorage.setItem('ogn_viewport', JSON.stringify({ lat: c.lat, lon: c.lng, zoom: map.getZoom() })); } catch (_) {}
  };
  if (force) {
    if (_urlHashTimer) { clearTimeout(_urlHashTimer); _urlHashTimer = null; }
    doUpdate();
    return;
  }
  const wait = 1000 - (Date.now() - _urlHashLastMs);
  if (wait <= 0) {
    if (_urlHashTimer) { clearTimeout(_urlHashTimer); _urlHashTimer = null; }
    doUpdate();
  } else if (!_urlHashTimer) {
    _urlHashTimer = setTimeout(doUpdate, wait);
  }
}

// Corner-chip links use plain coordinate hashes. Ignore aircraft-suffixed
// hashes so they cannot fight the existing list/selection behaviour.
function applyHashJump() {
  if (location.hash.length < 2) return;
  const parts = location.hash.slice(1).split(',');
  if (parts.length !== 3) return;
  const lat = parseFloat(parts[0]), lon = parseFloat(parts[1]), zoom = parseInt(parts[2], 10);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(zoom)) return;
  map.setView([lat, lon], Math.max(1, Math.min(18, zoom)), { animate: false });
}
window.addEventListener('hashchange', applyHashJump);

function getShareUrl() {
  updateUrlHash(true);
  return location.href;
}

async function copyTextToClipboard(text, okMsg = 'Copied', opts = {}) {
  const done = () => { if (opts.silent !== true) showToast(okMsg); };
  try {
    await navigator.clipboard.writeText(text);
    done();
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      done();
      return true;
    } catch (_) {
      showToast('Copy failed');
      return false;
    }
  }
}

// Actual receive time in the viewer's local zone, with the UTC offset so an
// SAR recipient in another timezone can convert it unambiguously.
function sarLastHeardAt(ms) {
  const d = new Date(Number(ms));
  if (!Number.isFinite(d.getTime())) return null;
  const pad = n => String(n).padStart(2, '0');
  const offMin = -d.getTimezoneOffset();
  const sign = offMin < 0 ? '-' : '+';
  const abs = Math.abs(offMin);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${stamp} (UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)})`;
}

// Confirmation for SAR copies: a short pill centred on screen just above the
// open popup, next to the button that was used, instead of the bottom-right
// toast. Auto-hides; no interaction needed.
function showSarCopyNotice(msg = 'SAR info copied') {
  let el = document.getElementById('sarCopyNotice');
  if (!el) {
    el = document.createElement('div');
    el.id = 'sarCopyNotice';
    el.className = 'sar-copy-notice';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.remove('show');
  void el.offsetWidth; // restart the fade when the same copy is repeated
  el.classList.add('show');

  const popup = [...document.querySelectorAll('.leaflet-popup')].find(p => {
    if (p.closest('[hidden]')) return false;
    const st = getComputedStyle(p);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    const r = p.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  });
  const height = el.offsetHeight || 0;
  let top = Math.round(innerHeight / 2);
  if (popup) top = Math.round(popup.getBoundingClientRect().top - 10);
  // Keep the pill on screen when the popup sits near the top edge.
  top = Math.max(height + 8, Math.min(top, innerHeight - 8));
  el.style.left = '50%';
  el.style.top = `${top}px`;

  clearTimeout(showSarCopyNotice._timer);
  showSarCopyNotice._timer = setTimeout(() => el.classList.remove('show'), 1900);
}

async function copySarInfo(a, btn = null) {
  if (!a) return false;
  const text = buildSarText(a);
  const ok = await copyTextToClipboard(text, 'SAR info copied', { silent: true });
  if (!ok) return false;
  showSarCopyNotice('SAR info copied');
  if (btn) {
    btn.textContent = '✓ Copied';
    setTimeout(() => { btn.textContent = '📋 SAR'; }, 1500);
  }
  return true;
}

function buildSarText(a) {
  const seenMs = displaySeenMs(a) || a.receivedAtMs;
  const ageSec = Math.max(0, Math.floor((serverNow() - seenMs) / 1000));
  const shareUrl = `${location.href.replace(/#.*/, '')}#${a.lat.toFixed(4)},${a.lon.toFixed(4)},${Math.max(map.getZoom(), 12)},${encodeURIComponent(a.address)},${getCurrentViewToken()}`;
  const inferredStatus = typeof getInferredStatus === 'function' ? getInferredStatus(a) : (a?.inferredStatus || '');
  const status = String(getDisplayStatus(a) || '').trim();
  // "Unknown" carries no information here: drop the status line entirely and
  // let the inferred activity stand in for it.
  const hasStatus = !!status && status.toLowerCase() !== 'unknown';
  const heardMs = Number.isFinite(Number(seenMs)) && seenMs > 0
    ? Number(seenMs)
    : serverNow() - ageSec * 1000;
  const heardAt = sarLastHeardAt(heardMs);
  return [
    `SAR Info: ${displayName(a)}`,
    hasStatus ? `Status: ${status}` : null,
    inferredStatus ? `Inferred status: ${inferredStatus}` : null,
    `Coords: ${a.lat.toFixed(6)}, ${a.lon.toFixed(6)}`,
    `Alt: ${a.altitude != null ? fmtAlt(a.altitude) : 'N/A'}`,
    `Last heard: ${heardAt || fmtAge(ageSec)}${heardAt ? ` · ${fmtAge(ageSec)}` : ''}`,
    `Map: https://www.google.com/maps?q=${a.lat.toFixed(6)},${a.lon.toFixed(6)}`,
    `Tracker: ${shareUrl}`
  ].filter(Boolean).join('\n');
}

function pickTrackColor() {
  const used = new Set();
  for (const entry of selectedTracks.values()) used.add(entry.color);
  // Random pick from the curated palette, preferring colours that are not
  // already in use so a fresh selection set stays distinguishable. Fully
  // random hues were avoided: they can land muddy or low-contrast on the dark
  // map, and two aircraft can end up nearly identical.
  const free = TRACK_COLORS.filter(c => !used.has(c));
  const pool = free.length ? free : TRACK_COLORS;
  return pool[Math.floor(Math.random() * pool.length)];
}

function varioColor(climb) {
  if (climb == null) return THEME.accent;
  if (climb >= 2.5) return '#ef4444';
  if (climb >= 1.0) return '#f97316';
  if (climb >= 0.2) return '#eab308';
  if (climb >= -0.5) return '#22c55e';
  if (climb >= -2.0) return '#38bdf8';
  return '#3b82f6';
}

// Keep every track line in its own pane below Leaflet's markerPane (600).
// This is independent of add order, so redraws or replay layers can never
// paint over aircraft, clusters, emergency icons or replay focus markers.
function trackPaneName() {
  const name = 'ognTrackPane';
  if (!map.getPane(name)) {
    const pane = map.createPane(name);
    pane.style.zIndex = '350';
    pane.style.pointerEvents = 'none';
  }
  return name;
}

// Reception circles sit just below tracks and remain hoverable for tooltips.
function stationRangePaneName() {
  const name = 'ognStationRangePane';
  if (!map.getPane(name)) {
    const pane = map.createPane(name);
    pane.style.zIndex = '340';
    pane.style.pointerEvents = 'auto';
  }
  return name;
}

function varioSegmentColor(p0, p1) {
  const dt = p1[3] - p0[3];
  const climb = (p0[2] != null && p1[2] != null && dt > 0 && dt < 300) ? (p1[2] - p0[2]) / dt : null;
  return varioColor(climb);
}

// Round 2D Leaflet track corners with the same bounded fillet recipe used for
// 3D. The trim is chosen in screen pixels, then converted to metres at the
// current zoom, so the curve is visible without cutting across long legs.
function roundedTrackPoints(points, trimPx = S3D_TRACK_CORNER_TRIM_PX) {
  if (!Array.isArray(points) || points.length < 3) return points || [];
  const lat = Number.isFinite(points[0][0]) ? points[0][0] : 0;
  const zoom = typeof map !== 'undefined' && map && typeof map.getZoom === 'function' ? map.getZoom() : 12;
  const trimM = trackCornerTrimMeters(lat, zoom, trimPx);
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos(lat * Math.PI / 180);
  if (!(mPerLon > 0)) return points;
  const xy = p => [
    (Number.isFinite(p[1]) ? p[1] : 0) * mPerLon,
    (Number.isFinite(p[0]) ? p[0] : 0) * mPerLat
  ];
  const mix = (a, b, f) => [
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    Number.isFinite(a[2]) && Number.isFinite(b[2]) ? a[2] + (b[2] - a[2]) * f :
      (Number.isFinite(b[2]) ? b[2] : (Number.isFinite(a[2]) ? a[2] : null)),
    Number.isFinite(a[3]) && Number.isFinite(b[3]) ? a[3] + (b[3] - a[3]) * f :
      (Number.isFinite(b[3]) ? b[3] : (Number.isFinite(a[3]) ? a[3] : null))
  ];
  const out = [points[0].slice()];
  let roundedCorners = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = xy(points[i - 1]), cur = xy(points[i]), next = xy(points[i + 1]);
    const inV = [cur[0] - prev[0], cur[1] - prev[1]];
    const outV = [next[0] - cur[0], next[1] - cur[1]];
    const inLen = Math.hypot(inV[0], inV[1]);
    const outLen = Math.hypot(outV[0], outV[1]);
    if (!(inLen > 0) || !(outLen > 0)) { out.push(points[i].slice()); continue; }
    const inDir = [inV[0] / inLen, inV[1] / inLen];
    const outDir = [outV[0] / outLen, outV[1] / outLen];
    const theta = Math.acos(Math.max(-1, Math.min(1,
      inDir[0] * outDir[0] + inDir[1] * outDir[1])));
    if (theta < 0.12 || theta > 2.4) { out.push(points[i].slice()); continue; }
    const trim = Math.min(trimM, inLen * 0.25, outLen * 0.25);
    if (!(trim > 0)) { out.push(points[i].slice()); continue; }
    const p0 = mix(points[i - 1], points[i], 1 - trim / inLen);
    const p2 = mix(points[i], points[i + 1], trim / outLen);
    const p0xy = [cur[0] - inDir[0] * trim, cur[1] - inDir[1] * trim];
    const steps = Math.max(2, Math.min(4, Math.ceil(theta / (Math.PI / 12))));
    for (let s = 0; s <= steps; s++) {
      if (s === 0) { out.push(p0.slice()); continue; }
      const t = s / steps, u = 1 - t;
      const p = mix(p0, p2, t);
      // xy is [easting, northing] in metres; Leaflet points are [lat, lon],
      // so northing maps back to index 0 and easting to index 1.
      p[0] = (u * u * p0xy[1] + 2 * u * t * cur[1] +
        t * t * (cur[1] + outDir[1] * trim)) / mPerLat;
      p[1] = (u * u * p0xy[0] + 2 * u * t * cur[0] +
        t * t * (cur[0] + outDir[0] * trim)) / mPerLon;
      out.push(p);
    }
    roundedCorners++;
  }
  if (!roundedCorners) return points;
  out.push(points[points.length - 1].slice());
  out.roundedCorners = roundedCorners;
  return out;
}

// Consecutive segments with the same Vario color become a single polyline.
// Runs share their boundary point, so the drawn path is unchanged while the
// number of Leaflet SVG paths drops substantially on long tracks.
function varioPolylineRuns(points, style) {
  const layers = [];
  for (const segment of splitTrackSegments(points)) {
    let runColor = null;
    let runCoords = null;
    for (let i = 1; i < segment.length; i++) {
      const color = varioSegmentColor(segment[i - 1], segment[i]);
      if (runCoords && color === runColor) {
        runCoords.push([segment[i][0], segment[i][1]]);
        continue;
      }
      if (runCoords) layers.push(L.polyline(runCoords, { ...style, color: runColor }));
      runColor = color;
      runCoords = [[segment[i - 1][0], segment[i - 1][1]], [segment[i][0], segment[i][1]]];
    }
    if (runCoords) layers.push(L.polyline(runCoords, { ...style, color: runColor }));
  }
  return layers;
}

function buildTrackLayer(points, flatColor) {
  if (!points || points.length < 2) return null;
  // Fold parked/ground GPS jitter runs to their centroid for drawing only.
  const smooth = roundedTrackPoints(collapseStationaryRunsForDisplay(points));
  const pane = trackPaneName();
  const segments = splitTrackSegments(smooth);
  const polylineOpts = { pane, color: flatColor, weight: 2, opacity: 0.9, interactive: false };
  if (!varioTrackMode) {
    if (segments.length <= 1) {
      return L.polyline(smooth.map(p => [p[0], p[1]]), polylineOpts);
    }
    const grp = L.layerGroup();
    for (const segment of segments) {
      L.polyline(segment.map(p => [p[0], p[1]]), polylineOpts).addTo(grp);
    }
    return grp;
  }
  const grp = L.layerGroup();
  for (const layer of varioPolylineRuns(smooth, { ...polylineOpts, weight: 2.5, opacity: 0.92 })) layer.addTo(grp);
  return grp;
}

function redrawAllTracks() {
  for (const [addr, entry] of selectedTracks.entries()) {
    if (entry.layer) map.removeLayer(entry.layer);
    entry.layer = buildTrackLayer(entry.points, entry.color);
    addTrackLayerIfVisible(addr, entry);
  }
  updateReplayTrackLine();
  sync3DTracks();
  syncVarioLegend();
}

function isTrackVisible() {
  if (!tracksVisible) return false;
  if (replayActive && (replayTrackBaseGroup.getLayers().length || replayProgressGroup.getLayers().length)) return true;
  for (const entry of selectedTracks.values()) {
    if (entry.layer) return true;
  }
  return false;
}

function syncVarioLegend() {
  const legend = $('varioLegend');
  if (!legend) return;
  const show = varioTrackMode && isTrackVisible();
  legend.hidden = !show;
  if (!show) return;
  $('varioLegendLow').textContent = `↓ ${fmtClimb(-2)}`;
  $('varioLegendHigh').textContent = `+${fmtClimb(2.5)} ↑`;
  legend.setAttribute('aria-label', `Vario colour scale from ${fmtClimb(-2)} sink to +${fmtClimb(2.5)} climb`);
}

function syncTrackModeButtons() {
  syncVarioLegend();
  const visBtn = $('btnTrackVisible');
  if (visBtn) {
    visBtn.classList.toggle('active', tracksVisible);
    visBtn.setAttribute('aria-pressed', String(tracksVisible));
    visBtn.textContent = tracksVisible ? 'ON' : 'OFF';
  }
  const flatBtn = $('btnTrackFlat');
  const varioBtn = $('btnTrackVario');
  if (!flatBtn || !varioBtn) return;
  flatBtn.classList.toggle('active', !varioTrackMode);
  varioBtn.classList.toggle('active', varioTrackMode);
  flatBtn.setAttribute('aria-pressed', String(!varioTrackMode));
  varioBtn.setAttribute('aria-pressed', String(varioTrackMode));
}

function setTrackColorMode(vario) {
  if (varioTrackMode === vario) return;
  varioTrackMode = vario;
  savedVarioTrackMode = vario;
  // Persist immediately, before any redraw work that could be interrupted.
  saveMenuPrefs();
  syncTrackModeButtons();
  redrawAllTracks();
}

function syncBaroButton() {
  const btn = $('btnBaro');
  if (!btn) return;
  btn.classList.toggle('active', baroEnabled);
  btn.setAttribute('aria-pressed', String(baroEnabled));
  btn.textContent = baroEnabled ? 'ON' : 'OFF';
}

function setBaroEnabled(on) {
  if (baroEnabled === on) return;
  baroEnabled = on;
  savedBaroEnabled = on;
  // Persist immediately, before refreshing any open popup.
  saveMenuPrefs();
  syncBaroButton();
  for (const [address, marker] of markers) {
    if (marker.isPopupOpen()) refreshMarkerPopup(address);
  }
  for (const key of map3dDomPopupState.keys()) {
    refresh3DPopup(key);
  }
}

function toggleFollow(address, opts = {}) {
  address = canonicalAddress(address);
  if (!address) return;
  followUnfollowNext = false;
  stop3DFollowAlign();
  const turningOff = followedAddress === address;
  if (turningOff) {
    disableFollowCameraMode({ noCamera: true });
  } else if (followChaseActive || followFpvActive) {
    // Switching followed aircraft: keep camera mode, reset smoothing/offsets.
    chaseSmoothedBearing = null; chaseSmoothedBearingAtMs = 0; chaseCirclingUntilMs = 0; chaseLastCam = null; chaseUserZoom = null; chaseUserAdjusted = false; chaseUserPitch = null; chaseUserPitchSet = false; if (window.__replayCourseSmooth) { window.__replayCourseSmooth.course = NaN; window.__replayCourseSmooth.at = 0; } window.__chaseReplayCourse = null;
    resetFpvCameraState();
    followChaseOverTerrain = false;
    followChaseBasePitch = REPLAY_CHASE_PITCH;
    followChasePitchEaseUntil = 0;
  }
  followedAddress = turningOff ? null : address;
  if (turningOff) { stopLiveFollowSmoothRaf(); liveFollowSmooth = null; }
  else { resetLiveFollowSmooth(followedAddress); ensureLiveFollowSmoothRaf(); }
  // Follow owns centering; HUD styling comes from the shared selection state.
  document.querySelectorAll('.follow-btn[data-follow]').forEach(btn => {
    const active = btn.dataset.follow === followedAddress;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.textContent = active ? '◎ Unfollow' : '◎ Follow';
    const a = aircraft.find(x => x.address === btn.dataset.follow);
    btn.title = `${active ? 'Unfollow' : 'Follow'} ${a ? displayName(a) : btn.dataset.follow}`;
  });
  updateListHint();
  followCenteringPaused = false;
  syncRecenterButton();
  syncFollowChaseButton();
  if (followedAddress) {
    ensureFollowTrackSelected(followedAddress);
    focusFollowedOnMap(followedAddress);
  } else {
    // Exit follow: return to normal selected aircraft view, no popup.
    if (!opts.noFocus) {
      if (map3dReady && map3dActive) {
        map3d.easeTo({ pitch: 58, bearing: 0, duration: 350 });
      }
      focusSelectedAircraftOnMap(address, null, false);
    }
    render();
  }
}

// --- Shared follow-centering control (live and replay) ---
// Follow activation recenters and frames the aircraft once. Normal follow keeps
// the user's zoom and only pans when the aircraft hits the edge band.
const FOLLOW_START_ZOOM = 13;
const FOLLOW_EDGE_MARGIN = 0.2;
// The Leaflet mirror under the 3D canvas is hidden; it only needs to stay near
// the aircraft so popups/hit tests and mode exits land close. Re-syncing it on
// every animation tick churned its move handlers for nothing.
const FOLLOW_MIRROR_MIN_M = 150;
const FOLLOW_FRAME_MIN_ZOOM_2D = 10;
const FOLLOW_FRAME_MAX_ZOOM_2D = 15;
const FOLLOW_FRAME_RATIO = 0.60; // aircraft-context diameter as fraction of smaller viewport dim
let followCenteringPaused = false;
let followPreferredZoom2D = null; // session: last user-adjusted follow zoom
let followPreferredZoom3D = null;
let suppressFollowZoomSaveUntil = 0;

function followFramingRadiusM(addr) {
  const a = replayActive
    ? (replayPoints.find(x => x.id === (addr || replayFollowAddress)) || null)
    : (findAircraftByAddress(addr || followedAddress) || null);
  const speedKmh = Number(a?.speed ?? a?.gs);
  const speedMps = Number.isFinite(speedKmh) ? Math.max(0, speedKmh / 3.6) : NaN;
  const type = typeof getResolvedType === 'function' ? getResolvedType(a || {}) : Number(a?.type);
  let minR = 1500, maxR = 10000, fallback = 4000;
  if (type === 7 || type === 20 || type === 6) { minR = 1200; maxR = 4500; fallback = 2200; } // paraglider/hang glider/bircom
  else if (type === 1) { minR = 2500; maxR = 8000; fallback = 4500; } // glider
  else if (type === 9) { minR = 5000; maxR = 18000; fallback = 9000; } // jet
  else if (type === 2 || type === 3 || type === 5 || type === 8) { minR = 3000; maxR = 12000; fallback = 6000; } // powered/helicopter
  if (Number.isFinite(speedMps) && speedMps > 0.5) return Math.max(minR, Math.min(maxR, speedMps * 45));
  return fallback;
}

function followFramingZoom2D(lat, addr) {
  if (Number.isFinite(followPreferredZoom2D)) {
    return Math.max(FOLLOW_FRAME_MIN_ZOOM_2D, Math.min(FOLLOW_FRAME_MAX_ZOOM_2D, followPreferredZoom2D));
  }
  const container = map?.getContainer?.();
  const w = container?.clientWidth || 0, h = container?.clientHeight || 0;
  const minDim = Math.max(200, Math.min(w || 800, h || 600));
  const radiusM = followFramingRadiusM(addr);
  const targetPx = minDim * FOLLOW_FRAME_RATIO * 0.5; // radius in px
  const cosLat = Math.max(0.2, Math.cos((Number(lat) || 0) * Math.PI / 180));
  const metersPerPixelNeeded = radiusM / Math.max(80, targetPx);
  const z = Math.log2((156543.03392 * cosLat) / metersPerPixelNeeded);
  return Math.max(FOLLOW_FRAME_MIN_ZOOM_2D, Math.min(FOLLOW_FRAME_MAX_ZOOM_2D, Math.round(z)));
}

function followFramingZoom3D(lat, addr) {
  if (Number.isFinite(followPreferredZoom3D)) {
    return Math.max(FOLLOW_FRAME_MIN_ZOOM_2D, Math.min(18, followPreferredZoom3D));
  }
  return Math.max(FOLLOW_FRAME_MIN_ZOOM_2D + 1, Math.min(18, followFramingZoom2D(lat, addr) + 1));
}

function activeFollowAddress() {
  return replayActive ? replayFollowAddress : followedAddress;
}

let recenterBtnSig = '';

function focusLatLng() {
  if (replayActive) {
    const pos = interpolateReplayFocusPosition(replayTsMs);
    if (pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
      return L.latLng(pos.lat, pos.lon);
    }
    if (replayFocusMarker?.getLatLng) {
      const ll = replayFocusMarker.getLatLng();
      if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) return ll;
    }
    const p = replayPoints.find(x => x.id === replayFollowAddress);
    if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)) return L.latLng(p.lat, p.lon);
    return null;
  }
  const a = aircraft.find(x => x.address === followedAddress);
  if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) return L.latLng(a.lat, a.lon);
  return null;
}

function focusAltitude() {
  if (replayActive) {
    const pos = interpolateReplayFocusPosition(replayTsMs);
    if (pos && Number.isFinite(pos.alt)) return pos.alt;
    const p = replayPoints.find(x => x.id === replayFollowAddress);
    return Number.isFinite(p?.alt) ? p.alt : null;
  }
  const a = aircraft.find(x => x.address === followedAddress);
  return Number.isFinite(a?.altitude) ? a.altitude : null;
}

// Replay keeps the map fixed while the aircraft is inside the central 60%.
// Only an outer 20% edge crossing triggers a smooth pan that puts the aircraft
// behind the camera centre, so the direction of travel stays open on screen.
// Live follow keeps the same edge rule.
const REPLAY_LEAD_FRACTION = 0.28;
// Chase opens behind the aircraft at a wide view and a steep look-down angle.
const REPLAY_CHASE_START_ZOOM = 11; // MapLibre zoom; the hidden Leaflet mirror is -1.
const REPLAY_CHASE_PITCH = 55;
// MapLibre pitch 0 looks straight down; lowering the chase angle lifts the
// virtual camera so it clears a ridge between the camera and the aircraft.
const REPLAY_CHASE_OVER_TERRAIN_PITCH = 42;
const REPLAY_CHASE_TERRAIN_CLEARANCE_M = 45;
const REPLAY_CHASE_TERRAIN_SAMPLES = 5;
// CC terrain pitch-lift is disabled; it caused pitch/pose feedback oscillation
// near ridges. FPV keeps its own terrain safety check.
// (FPV no longer has a terrain lift either — the camera rides the flight path
// and may pass through terrain by design.)
const CHASE_TERRAIN_AVOIDANCE = false;
// CC terrain riding (P1, Dec 2026): chase owns its center elevation (explicit
// per frame; ground clamping is off during CC). Instead of the old pitch-lift
// that oscillated, a pure feed-forward lift on the elevation channel makes the
// drone glide over rising terrain before MapLibre's camera–terrain collision
// has anything to correct (pre-P1 chase probe: 22 below-DEM frames, pitch
// re-solves up to 6.1° — the visible bounce).
const FPV_CLEARANCE_TAU = 0.8;       // eased ground-clearance lift (s)
// AGL colour thresholds in the HUD (metres above ground).
// Airspace proximity flash: corridor samples and check cadence.
let replayChaseBasePitch = REPLAY_CHASE_PITCH;
let replayChaseOverTerrain = false;
let replayChasePitchEaseUntil = 0;
let followChaseBasePitch = REPLAY_CHASE_PITCH;
let followChaseOverTerrain = false;
let followChasePitchEaseUntil = 0;
let replayLeadCenter = null;
// Manual replay pans become a persistent camera offset from the lead point.
// The fixed camera stays put until the aircraft reaches the edge band, then
// the user's framing is carried forward until Recenter clears the offset.
let replayFollowOffset = null;
let replayPanGestureActive = false;
let replayPanStartTarget = null;
let replayPanStartPitch = null;
let replayPanStartZoom = null;
let replayPanEndTimer = null;

function replayCameraCenterNow() {
  if (map3dReady && map3dActive && !map3dPaused) {
    const c = map3d?.getCenter?.();
    if (c) {
      const lng = Array.isArray(c) ? c[0] : c.lng;
      const lat = Array.isArray(c) ? c[1] : c.lat;
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        return L.latLng(lat, s3dWrapLon(lng));
      }
    }
  }
  return map.getCenter?.() || null;
}

/** True when the chase-drone (CC) camera is the active follow mode. */
function ccCameraActive() {
  return replayActive
    ? (!!replayChaseActive && !replayFpvActive)
    : (!!followChaseActive && !followFpvActive && !!followedAddress);
}

/** CC is active and the 3D camera can actually be driven right now. */
function ccCameraApplicable() {
  return ccCameraActive() && map3dReady && map3dActive && !map3dPaused;
}

/** Reset every FPV camera axis so a mode/target change starts from scratch. */
function resetFpvCameraState() {
  resetFpvState();
  // The chase terrain lift does not survive a mode change.
  resetChaseTerrainState();
  resetHudClimbState();
}

/** Persist a manual CC pitch and push it to the camera immediately. */
function setCcManualPitch(pitch) {
  const p = Math.max(0, Math.min(85, pitch));
  if (replayActive) { replayChaseBasePitch = p; replayChaseOverTerrain = false; }
  else { followChaseBasePitch = p; followChaseOverTerrain = false; }
  chaseUserPitch = p;
  chaseUserPitchSet = true;
  try { map3d.setPitch(p); } catch (_) {}
}

/** Persist a manual CC zoom and push it to the camera immediately. */
function setCcManualZoom(zoom) {
  const min = Number(map3d?.getMinZoom?.());
  const max = Number(map3d?.getMaxZoom?.());
  chaseUserZoom = Math.max(Number.isFinite(min) ? min : 0, Math.min(Number.isFinite(max) ? max : 24, zoom));
  chaseUserAdjusted = true;
  try { map3d.setZoom(chaseUserZoom); } catch (_) {}
}

function clearReplayFollowOffset() {
  if (replayPanEndTimer !== null) {
    clearTimeout(replayPanEndTimer);
    replayPanEndTimer = null;
  }
  replayPanGestureActive = false;
  replayPanStartTarget = null;
  replayPanStartPitch = null;
  replayPanStartZoom = null;
  replayFollowOffset = null;
  // Manual CC zoom/pitch overrides are part of replay framing; clear them on
  // recenter/mode transitions so the camera returns to default chase framing.
  chaseUserAdjusted = false;
  chaseUserZoom = null;
  chaseUserPitch = null;
  chaseUserPitchSet = false;
}

function beginReplayManualPan() {
  if (!activeFollowAddress()) return false;
  // A new pointer gesture supersedes a pending wheel timeout; otherwise the
  // timer could commit the offset in the middle of a drag.
  if (replayPanEndTimer !== null) {
    clearTimeout(replayPanEndTimer);
    replayPanEndTimer = null;
  }
  if (!replayPanGestureActive) {
    replayPanStartTarget = replayLeadCenter || replayCameraCenterNow();
    replayPanStartPitch = Number(map3d?.getPitch?.());
    replayPanStartZoom = Number(map3d?.getZoom?.());
    replayPanGestureActive = true;
  }
  stop3DFollowAlign();
  syncRecenterButton();
  return true;
}

function endReplayManualPan() {
  if (!replayPanGestureActive) return false;
  const actual = replayCameraCenterNow();
  if (actual && replayPanStartTarget) {
    const deltaLat = actual.lat - replayPanStartTarget.lat;
    const deltaLng = s3dWrapLon(actual.lng - replayPanStartTarget.lng);
    const prev = replayFollowOffset;
    replayFollowOffset = L.latLng((prev?.lat || 0) + deltaLat, s3dWrapLon((prev?.lng || 0) + deltaLng));
  }
  replayPanGestureActive = false;
  replayPanStartTarget = null;
  if (replayPanEndTimer !== null) {
    clearTimeout(replayPanEndTimer);
    replayPanEndTimer = null;
  }
  // In CC mode, preserve user-changed pitch/zoom as the new chase baseline.
  // Terrain safety may temporarily override pitch, but the base is restored
  // once the sight line is clear. Only commit values the user actually moved so
  // a plain tap does not freeze the geometry-driven default framing.
  const ccActive = replayActive
    ? (!!replayChaseActive && !replayFpvActive)
    : (!!followChaseActive && !followFpvActive && !!followedAddress);
  if (ccActive && map3d && map3dReady && map3dActive) {
    const p = Number(map3d.getPitch?.());
    const startP = Number(replayPanStartPitch);
    if (Number.isFinite(p) && (!Number.isFinite(startP) || Math.abs(p - startP) > 0.5)) {
      const clamped = Math.max(0, Math.min(85, p));
      if (replayActive) {
        replayChaseBasePitch = clamped;
        replayChaseOverTerrain = false;
      } else {
        followChaseBasePitch = clamped;
        followChaseOverTerrain = false;
      }
      chaseUserPitch = clamped;
      chaseUserPitchSet = true;
    }
    const z = Number(map3d.getZoom?.());
    const startZ = Number(replayPanStartZoom);
    if (Number.isFinite(z) && (!Number.isFinite(startZ) || Math.abs(z - startZ) > 0.02)) {
      chaseUserZoom = Math.max(1, Math.min(24, z));
      chaseUserAdjusted = true;
    }
  }
  replayPanStartPitch = null;
  replayPanStartZoom = null;
  syncRecenterButton();
  return true;
}

function scheduleReplayPanEnd() {
  if (!activeFollowAddress()) return;
  if (replayPanEndTimer !== null) clearTimeout(replayPanEndTimer);
  replayPanEndTimer = setTimeout(() => {
    replayPanEndTimer = null;
    endReplayManualPan();
  }, 260);
}

function focusCourseRaw() {
  if (replayActive) {
    const pos = interpolateReplayFocusPosition(replayTsMs);
    const p = pos || replayPoints.find(x => x.id === replayFollowAddress);
    const course = Number(p?.course);
    if (!Number.isFinite(course) || p?.noFix) return null;
    return ((course % 360) + 360) % 360;
  }
  if (!followedAddress) return null;
  const s = (liveFollowSmooth && liveFollowSmooth.addr === canonicalAddress(followedAddress)) ? liveFollowSmooth : null;
  const course = Number.isFinite(s?.courseDeg) ? s.courseDeg : Number(aircraft.find(x => x.address === followedAddress)?.course);
  if (!Number.isFinite(course)) return null;
  return ((course % 360) + 360) % 360;
}

function replayFocusCourse() {
  if (replayActive) {
    // Chase/FPV keep camera control; no lead framing.
    if ((typeof replayChaseActive !== 'undefined' && replayChaseActive) || (typeof replayFpvActive !== 'undefined' && replayFpvActive)) return null;
    return focusCourseRaw();
  }
  if ((typeof followChaseActive !== 'undefined' && followChaseActive) || (typeof followFpvActive !== 'undefined' && followFpvActive)) return null;
  return focusCourseRaw();
}


/** Screen point where the aircraft should sit: behind centre along its course. */
function replayLeadScreenTarget(course, width, height, bearing = 0) {
  const cx = width / 2, cy = height / 2;
  const target = { x: cx, y: cy, leadPx: 0 };
  if (!Number.isFinite(course) || !width || !height) return target;
  const delta = (course - bearing) * Math.PI / 180;
  target.leadPx = Math.min(width, height) * REPLAY_LEAD_FRACTION;
  target.x = cx - Math.sin(delta) * target.leadPx;
  target.y = cy + Math.cos(delta) * target.leadPx;
  return target;
}

/**
 * Shift an altitude-corrected camera centre forward along the replay course.
 * unproject() converts the screen lead into a ground offset in whichever map
 * is active, so this works at any zoom and in either 2D or 3D.
 */
function replayLeadCameraCenter(base, course) {
  if (!activeFollowAddress() || !base || !Number.isFinite(course)) return base;
  if (!Number.isFinite(base.lat) || !Number.isFinite(base.lng)) return base;
  const use3D = map3dReady && map3dActive && !map3dPaused;
  const bearing = use3D ? (Number(map3d.getBearing?.()) || 0) : 0;
  const size = use3D
    ? s3dViewportSize()
    : (map.getSize?.() || {});
  const width = size.width || size.x || 0;
  const height = size.height || size.y || 0;
  const lead = replayLeadScreenTarget(course, width, height, bearing);
  if (!lead.leadPx) return base;
  const delta = (course - bearing) * Math.PI / 180;
  const fx = Math.sin(delta), fy = -Math.cos(delta);
  try {
    if (use3D) {
      const p0 = map3d.project?.([base.lng, base.lat]);
      if (p0 && Number.isFinite(p0.x) && Number.isFinite(p0.y)) {
        const ahead = map3d.unproject?.([p0.x + fx * lead.leadPx, p0.y + fy * lead.leadPx]);
        if (ahead && Number.isFinite(ahead.lng) && Number.isFinite(ahead.lat)) {
          return L.latLng(ahead.lat, s3dWrapLon(ahead.lng));
        }
      }
    }
    const cpx = map.latLngToContainerPoint(base);
    const ahead = map.containerPointToLatLng([cpx.x + fx * lead.leadPx, cpx.y + fy * lead.leadPx]);
    if (ahead && Number.isFinite(ahead.lat) && Number.isFinite(ahead.lng)) return ahead;
  } catch (err) {}
  return base;
}

/** Ease the lead centre itself so course changes never snap the camera. */
function replaySmoothedLeadCenter(target) {
  if (!target || !Number.isFinite(target.lat) || !Number.isFinite(target.lng)) {
    replayLeadCenter = null;
    return null;
  }
  if (!replayLeadCenter) {
    replayLeadCenter = L.latLng(target.lat, target.lng);
    return replayLeadCenter;
  }
  const lat = replayLeadCenter.lat + (target.lat - replayLeadCenter.lat) * 0.45;
  const dLon = s3dWrapLon(target.lng - replayLeadCenter.lng) * 0.45;
  replayLeadCenter = L.latLng(lat, s3dWrapLon(replayLeadCenter.lng + dLon));
  return replayLeadCenter;
}

/** Approximate camera eye position/altitude from MapLibre v6 public APIs. */
function replayChaseCameraPose(pitchOverrideDeg = null) {
  if (!map3d) return null;
  try {
    const c = map3d.getCenter?.();
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) return null;
    const pitchDeg = Number.isFinite(pitchOverrideDeg)
      ? pitchOverrideDeg
      : (Number(map3d.getPitch?.()) || 0);
    const bearingDeg = Number(map3d.getBearing?.()) || 0;
    const zoom = Number(map3d.getZoom?.()) || 0;
    const canvas = map3d.getCanvas?.();
    const heightPx = canvas?.clientHeight || canvas?.height || 0;
    let targetElev = null;
    if (typeof map3d.getCameraTargetElevation === 'function') targetElev = map3d.getCameraTargetElevation();
    if (!Number.isFinite(targetElev)) targetElev = 0;
    const halfFovTan = Math.tan(Math.atan(3 / 4));
    const cameraToCenterDistancePx = (0.5 / halfFovTan) * heightPx;
    const metersPerPixel = 40075016.686 * Math.max(0.01, Math.cos(c.lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
    const cameraToCenterM = cameraToCenterDistancePx * metersPerPixel;
    const pitchRad = pitchDeg * Math.PI / 180;
    const alt = targetElev + Math.cos(pitchRad) * cameraToCenterM;
    const shiftM = Math.sin(pitchRad) * cameraToCenterM;
    let lat = c.lat, lng = s3dWrapLon(c.lng);
    if (shiftM > 0 && typeof stationRangePointKm === 'function') {
      const shifted = stationRangePointKm(c.lat, c.lng, (bearingDeg + 180) % 360, shiftM / 1000);
      if (shifted && Number.isFinite(shifted[0]) && Number.isFinite(shifted[1])) {
        lat = shifted[0]; lng = s3dWrapLon(shifted[1]);
      }
    }
    if (!Number.isFinite(alt)) return null;
    return { lat, lng, alt };
  } catch (err) { return null; }
}

/**
 * True when terrain along camera->target sight line rises above it.
 * When DEM is unavailable (null), be conservative and treat as obstructed.
 */
function cameraTerrainObstructed(camera, targetLat, targetLon, targetAltM, opts = {}) {
  if (!camera || !Number.isFinite(targetLat) || !Number.isFinite(targetLon)) return false;
  const targetAlt = s3dRenderAltitude(targetLon, targetLat, targetAltM);
  if (!Number.isFinite(targetAlt) || !Number.isFinite(camera.alt)) return false;
  const dLat = targetLat - camera.lat;
  const dLon = s3dWrapLon(targetLon - camera.lng);
  const metersPerLng = 111320 * Math.max(0.2, Math.cos(targetLat * Math.PI / 180));
  const spanM = Math.hypot(dLat * 111320, dLon * metersPerLng);
  if (!(spanM > 20)) return false;
  const samples = Math.max(3, opts.samples || REPLAY_CHASE_TERRAIN_SAMPLES);
  const clearance = Number.isFinite(opts.clearanceM) ? opts.clearanceM : REPLAY_CHASE_TERRAIN_CLEARANCE_M;
  let unknown = 0;
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    const sampleLng = s3dWrapLon(camera.lng + dLon * t);
    const sampleLat = camera.lat + dLat * t;
    const ground = s3dTerrainFootprintMaxM(sampleLng, sampleLat);
    if (!Number.isFinite(ground)) { unknown++; continue; }
    const sightAlt = camera.alt + (targetAlt - camera.alt) * t;
    if (ground > sightAlt - clearance) return true;
  }
  // Conservative fallback when DEM is unavailable. CC passes requireKnown so
  // sparse/missing DEM cannot persistently force the terrain pitch and undo the
  // user's manual tilt; FPV keeps the stricter behaviour.
  if (opts.requireKnown) return false;
  if (unknown >= Math.ceil((samples - 1) / 2)) return true;
  return false;
}

function replayChaseTerrainObstructed(lat, lon, alt) {
  if (!replayChaseActive || !map3dReady || !map3dActive || map3dPaused) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(alt)) return false;
  const camera = replayChaseCameraPose();
  if (!camera) return false;
  return cameraTerrainObstructed(camera, lat, lon, alt, { samples: REPLAY_CHASE_TERRAIN_SAMPLES, clearanceM: REPLAY_CHASE_TERRAIN_CLEARANCE_M });
}

function replayChasePitchTarget() {
  return replayChaseOverTerrain ? REPLAY_CHASE_OVER_TERRAIN_PITCH : (replayChaseBasePitch || REPLAY_CHASE_PITCH);
}
function followChasePitchTarget() {
  return followChaseOverTerrain ? REPLAY_CHASE_OVER_TERRAIN_PITCH : (followChaseBasePitch || REPLAY_CHASE_PITCH);
}

/** Terrain handling now fades/flattens terrain instead of tilting the camera. */
function syncChaseTerrainPitch() {
  chaseTerrainPitchValue = null;
  chaseTerrainPitchMode = null;
  chaseTerrainClearSince = 0;
  if (replayActive) replayChaseOverTerrain = false; else followChaseOverTerrain = false;
  return replayActive
    ? (replayChaseBasePitch || REPLAY_CHASE_PITCH)
    : (followChaseBasePitch || REPLAY_CHASE_PITCH);
}
function syncReplayChaseTerrainPitch(lat, lon, alt) { return syncChaseTerrainPitch(lat, lon, alt, 'replay'); }


// Camera altitude follows the aircraft but ignores packet-to-packet jitter and
// sudden baro/GPS spikes. Replay positions are already interpolated, so they
// use a much shorter time constant; live fixes get heavier damping.
const camAltSmooth = { key: '', value: null, atMs: 0 };
function smoothCameraAltitude(key, raw, tauSec = 0.9) {
  if (!Number.isFinite(raw)) {
    return Number.isFinite(camAltSmooth.value) ? camAltSmooth.value : raw;
  }
  // Replay altitude is already interpolated from fixes; use it verbatim.
  if (!(tauSec > 0)) {
    camAltSmooth.key = key;
    camAltSmooth.value = raw;
    camAltSmooth.atMs = performance.now();
    return raw;
  }
  const now = performance.now();
  if (camAltSmooth.key !== key || !Number.isFinite(camAltSmooth.value)) {
    camAltSmooth.key = key;
    camAltSmooth.value = raw;
    camAltSmooth.atMs = now;
    return raw;
  }
  const dt = Math.min(1.5, Math.max(0.016, (now - camAltSmooth.atMs) / 1000));
  camAltSmooth.atMs = now;
  const tau = Math.max(0.05, tauSec);
  camAltSmooth.value += (raw - camAltSmooth.value) * (1 - Math.exp(-dt / tau));
  return camAltSmooth.value;
}


/**
 * True when a point sits in the outer FOLLOW_EDGE_MARGIN band of the viewport.
 * The check is screen-space so it behaves identically at every zoom level; in
 * 3D it follows the aircraft's rendered position on the terrain rather than
 * its ground shadow.
 */
function pointOutsideFollowBand(lat, lon, alt = null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (map3dReady && map3dActive) {
    const { width, height } = s3dViewportSize();
    if (width && height) {
      // Projected coordinates keep working after the marker element is hidden
      // off-screen, so Recenter and auto-recenter still see the edge crossing.
      // Fall back to ground projection when altitude-aware matrix is unavailable.
      const pt = s3dProject3DPoint(lon, lat, alt)
        || s3dProjectGroundPoint(lon, lat)
        || map3d.project?.([lon, lat])
        || null;
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return true;
      return pt.x < width * FOLLOW_EDGE_MARGIN ||
        pt.x > width * (1 - FOLLOW_EDGE_MARGIN) ||
        pt.y < height * FOLLOW_EDGE_MARGIN ||
        pt.y > height * (1 - FOLLOW_EDGE_MARGIN);
    }
  }
  const size = map.getSize?.();
  if (!size || !size.x || !size.y) return false;
  const p = map.latLngToContainerPoint(L.latLng(lat, lon));
  return p.x < size.x * FOLLOW_EDGE_MARGIN ||
    p.x > size.x * (1 - FOLLOW_EDGE_MARGIN) ||
    p.y < size.y * FOLLOW_EDGE_MARGIN ||
    p.y > size.y * (1 - FOLLOW_EDGE_MARGIN);
}

function pointOutsideViewport(lat, lon, alt = null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (map3dReady && map3dActive) {
    const { width, height } = s3dViewportSize();
    if (width && height) {
      const pt = s3dProject3DPoint(lon, lat, alt)
        || s3dProjectGroundPoint(lon, lat)
        || map3d.project?.([lon, lat])
        || null;
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return true;
      return pt.x < 0 || pt.x > width || pt.y < 0 || pt.y > height;
    }
  }
  const size = map.getSize?.();
  if (!size || !size.x || !size.y) return false;
  const p = map.latLngToContainerPoint(L.latLng(lat, lon));
  return p.x < 0 || p.x > size.x || p.y < 0 || p.y > size.y;
}

function focusNearMapEdge() {
  if (!activeFollowAddress()) return false;
  const ll = focusLatLng();
  return ll ? pointOutsideFollowBand(ll.lat, ll.lng, focusAltitude()) : false;
}

function focusOutsideViewport() {
  if (!activeFollowAddress()) return false;
  const ll = focusLatLng();
  return ll ? pointOutsideViewport(ll.lat, ll.lng, focusAltitude()) : false;
}

// Live follow resumes only after the aircraft reaches the outer 20% band.
// Replay uses the same paused/Recenter rule once CC is off; while CC is active
// its camera keeps the replay-specific framing and Recenter tracks the band.
function syncRecenterButton() {
  const btn = $('recenterBtn');
  if (!btn) return;
  const addr = activeFollowAddress();
  const cameraModeActive = replayActive ? (!!replayChaseActive || !!replayFpvActive) : ((!!followChaseActive || !!followFpvActive) && !!followedAddress);
  const nearEdge = cameraModeActive ? false : focusNearMapEdge();
  // Chase/FPV camera modes keep the aircraft in frame; recenter is for normal follow only.
  const needsRecenter = !cameraModeActive && !!addr && followCenteringPaused && nearEdge;
  const sig = `${needsRecenter}:${addr || ''}:${replayActive ? 'replay' : 'live'}`;
  if (sig === recenterBtnSig) return;
  recenterBtnSig = sig;
  btn.hidden = !needsRecenter;
  if (needsRecenter) {
    const a = aircraft.find(x => x.address === addr);
    const name = replayActive ? replayFocusLabel() : (a ? displayName(a) : addr.toUpperCase());
    btn.title = replayActive ? `Recenter replay on ${name}` : `Center map on ${name}`;
    btn.setAttribute('aria-label', btn.title);
  }
  syncFollowChaseButton();
}

function pauseFollowCentering() {
  if (!activeFollowAddress()) return;
  const cameraModeActive = replayActive ? (!!replayChaseActive || !!replayFpvActive) : ((!!followChaseActive || !!followFpvActive) && !!followedAddress);
  const chaseActive = cameraModeActive;
  if (chaseActive) {
    // FPV look-around: the camera keeps updating while the user drags — the
    // look offset is relative to the aircraft course, so follow must stay live
    // for the glance to render. Only the alignment loop stops.
    const fpvOnly = replayActive ? !!replayFpvActive : !!followFpvActive;
    if (fpvOnly) {
      stop3DFollowAlign();
      syncRecenterButton();
      return;
    }
    // Chase keeps the aircraft in frame during the gesture by suppressing
    // camera updates, but preserve any user pan offset so manual look-around
    // persists across follow ticks until Recenter clears it.
    if (replayPanEndTimer !== null) {
      clearTimeout(replayPanEndTimer);
      replayPanEndTimer = null;
    }
    if (!replayPanGestureActive) {
      replayPanStartPitch = Number(map3d?.getPitch?.());
      replayPanStartZoom = Number(map3d?.getZoom?.());
      replayPanGestureActive = true;
    }
    stop3DFollowAlign();
    return;
  }
  beginReplayManualPan();
  if (followCenteringPaused) return;
  followCenteringPaused = true;
  stop3DFollowAlign();
  syncRecenterButton();
}

// Terrain elevation under the MapLibre camera changes as the followed marker
// moves across DEM tiles. That shifts the pitched projection after the initial
// jump, so nudge the 3D camera until the rendered marker actually lands at the
// lead point. The loop follows the current marker position each tick and stops
// as soon as a user pan interrupts alignment; live follow pauses as well.
let follow3DAlignTimer = null;
let follow3DAlignAddress = null;
let follow3DAlignSteps = 0;

function stop3DFollowAlign() {
  if (follow3DAlignTimer !== null) clearTimeout(follow3DAlignTimer);
  follow3DAlignTimer = null;
  follow3DAlignAddress = null;
  follow3DAlignSteps = 0;
}

function align3DFollowedMarker(address) {
  follow3DAlignTimer = null;
  if (map3dPaused || !map3dReady || !map3dActive || activeFollowAddress() !== address || followCenteringPaused) {
    if (follow3DAlignAddress === address) stop3DFollowAlign();
    return;
  }
  // Replay only corrects terrain projection during an edge-triggered pan. Once
  // the aircraft is back inside the band, stop instead of following it again.
  // Chase keeps aligning only in replay chase (legacy); for smooth chase camera,
  // skip continuous alignment and rely on eased center updates.
  const cameraModeActive = replayActive ? (!!replayChaseActive || !!replayFpvActive) : ((!!followChaseActive || !!followFpvActive) && !!followedAddress);
  const chaseActive = cameraModeActive;
  if (chaseActive) {
    stop3DFollowAlign();
    syncLeafletFrom3D();
    return;
  }
  if (replayActive && !replayChaseActive && !replayFpvActive && !focusNearMapEdge()) {
    stop3DFollowAlign();
    syncLeafletFrom3D();
    return;
  }
  const key = replayActive ? 'rfocus:active' : `live:${address}`;
  const item = map3dDomMarkers.get(key);
  if (!item || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) {
    stop3DFollowAlign();
    return;
  }
  const alignPos = s3dEffectiveMarkerPos(item);
  const pt = s3dProject3DPoint(alignPos.lon, alignPos.lat, alignPos.alt, s3dMarkerClearanceForItem(item), s3dFpvLiftSkip(item));
  const { width, height } = s3dViewportSize();
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !width || !height) {
    stop3DFollowAlign();
    return;
  }
  // Replay alignment lands on the lead point rather than the viewport centre.
  // Live follow keeps centring the aircraft exactly as before.
  const target = replayActive
    ? replayLeadScreenTarget(replayFocusCourse(), width, height, Number(map3d.getBearing?.()) || 0)
    : { x: width / 2, y: height / 2 };
  const dx = pt.x - target.x;
  const dy = pt.y - target.y;
  // Damped corrections with a small dead zone: a full pan on every tick can
  // oscillate by a few pixels as MapLibre recalculates terrain elevation, which
  // is visible as camera shake during replay.
  if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) {
    stop3DFollowAlign();
    syncLeafletFrom3D();
    return;
  }
  // Register the camera state this pan will reach so its moveend is ignored
  // without suppressing a real drag that ends during the same animation.
  let nextLng = null, nextLat = null;
  try {
    const c0 = map3d.getCenter();
    const p0 = map3d.project?.([c0.lng, c0.lat]);
    const ll = p0 && map3d.unproject?.([p0.x + dx * 0.65, p0.y + dy * 0.65]);
    if (ll && Number.isFinite(ll.lng) && Number.isFinite(ll.lat)) {
      nextLng = s3dWrapLon(ll.lng);
      nextLat = ll.lat;
    }
  } catch (err) {}
  arm3DCameraStop(nextLng, nextLat, map3d.getZoom(), nextLng === null);
  map3d.panBy([dx * 0.65, dy * 0.65], { duration: 0 });
  if (++follow3DAlignSteps >= 16) {
    stop3DFollowAlign();
    syncLeafletFrom3D();
    return;
  }
  follow3DAlignTimer = setTimeout(() => align3DFollowedMarker(address), 100);
}

function start3DFollowAlign(address, delay = 0) {
  if (map3dPaused || !map3dReady || !map3dActive || !address) return;
  if (follow3DAlignAddress === address && follow3DAlignTimer !== null) return;
  stop3DFollowAlign();
  follow3DAlignAddress = address;
  follow3DAlignTimer = setTimeout(() => align3DFollowedMarker(address), delay);
}

function unclusterFollowedMarker(address) {
  const m = markers.get(address);
  if (!m || !clusterGroup.hasLayer(m)) return;
  const parent = clusterGroup.getVisibleParent(m);
  if (parent && parent !== m && typeof parent.spiderfy === 'function') parent.spiderfy();
}

// Following should give the same visible feedback as clicking the aircraft row:
// the marker takes the track color and the track is loaded/drawn.
function ensureFollowTrackSelected(address) {
  if (!address) return;
  if (selectedTracks.has(address)) {
    if (activeTrackAddress !== address) {
      activeTrackAddress = address;
      updateUrlHash();
    }
    // Re-sort immediately so the followed aircraft moves to the top.
    render();
    return;
  }
  toggleSelection(address, false);
}

function focusFollowedOnMap(address) {
  const a = findAircraftByAddress(address);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  // Activation zoom: frame aircraft and surrounding context once; normal follow
  // preserves the user's zoom and only pans by edge band.
  suppressFollowZoomSaveUntil = Date.now() + 800;
  const z2d = followFramingZoom2D(a.lat, address);
  map.setView([a.lat, a.lon], z2d, { animate: false });
  unclusterFollowedMarker(address);
  // In 3D this also corrects the camera for the aircraft's rendered altitude.
  centerOnFollowed(true, false, 0, true, true);
  return true;
}

function liveFollowExtrapMaxAgeMs(a) {
  const type = typeof getResolvedType === 'function' ? getResolvedType(a || {}) : Number(a?.type);
  // Sparse-coverage regions (e.g. Namibia FLARM) routinely gap 15-30 s. At a
  // 10 s confidence limit the followed pose froze, then snapped on the next
  // packet — in FPV that reads as slide-back / hammer-forward. Dead-reckoning
  // through the gap (and easing the eventual correction) looks far better
  // than freezing, so gliders/unknowns get 30 s.
  if (type === 1) return 30000; // glider
  if (type === 7 || type === 20 || type === 6) return 12000; // paraglider/hang
  if (type === 9) return 8000; // jet
  if (type === 2 || type === 3 || type === 5 || type === 8) return 12000; // powered/heli/tow/drop
  return 30000;
}

function liveFollowTurnRateCap(a) {
  const type = typeof getResolvedType === 'function' ? getResolvedType(a || {}) : Number(a?.type);
  if (type === 1) return 25; // glider
  if (type === 7 || type === 20 || type === 6) return 35; // paraglider/hang can turn tight
  if (type === 3) return 40; // helicopter
  return 25;
}

function resetLiveFollowSmooth(addr) {
  liveFollowSmooth = null;
  if (!addr) return;
  const a = findAircraftByAddress(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  const nowMs = performance.now();
  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : serverNow();
  const course = Number(a.course);
  const speedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  liveFollowSmooth = {
    addr: canonicalAddress(addr),
    lat: a.lat, lon: a.lon,
    alt: Number.isFinite(a.altitude) ? a.altitude : null,
    speedMps,
    courseDeg: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    climbMps: Number.isFinite(a.climb) ? a.climb : 0,
    turnRateDps: 0, tTurnRateDps: 0,
    lastPacketMs: pktMs,
    recvWallMs: serverNow(),
    lastPacketLat: a.lat, lastPacketLon: a.lon,
    lastPacketAlt: Number.isFinite(a.altitude) ? a.altitude : null,
    lastPacketCourse: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    corrAlongM: 0, corrLateralM: 0, corrAltM: 0, confidence: 1,
    speedFactor: 1,
    targetLat: a.lat, targetLon: a.lon,
    tSpeedMps: speedMps, tClimbMps: Number.isFinite(a.climb) ? a.climb : 0,
    tCourseDeg: Number.isFinite(course) ? ((course % 360) + 360) % 360 : null,
    tFeedTurnDps: 0, tTurnRateDps: 0,
    lastStepMs: nowMs,
    packetCount: 1
  };
}

function stepLiveFollowSmooth(nowMs) {
  if (replayActive || !followedAddress) { liveFollowSmooth = null; return null; }
  const addr = canonicalAddress(followedAddress);
  const a = findAircraftByAddress(addr);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return liveFollowSmooth;

  const pktMs = Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : 0;
  const pktLat = a.lat, pktLon = a.lon;
  const pktAlt = Number.isFinite(a.altitude) ? a.altitude : null;
  const pktCourse = Number.isFinite(a.course) ? ((a.course % 360) + 360) % 360 : null;
  const pktSpeedMps = Number.isFinite(a.speed) ? Math.max(0, a.speed / 3.6) : 0;
  const pktClimbMps = Number.isFinite(a.climb) ? a.climb : 0;

  if (!liveFollowSmooth || liveFollowSmooth.addr !== addr) {
    resetLiveFollowSmooth(addr);
    return liveFollowSmooth;
  }

  const s = liveFollowSmooth;

  // New packet: update velocity/turn rate and correct display position.
  if (pktMs > (s.lastPacketMs || 0)) {
    const dtPkt = Math.max(0.5, (pktMs - (s.lastPacketMs || pktMs)) / 1000);
    // Teleport guard: an implausible jump on a fresh packet is bad data and
    // re-anchors. A jump after a genuine coverage gap is NOT: the catch-up
    // speed below closes it smoothly. The old guard ran before the glide and
    // reset the pose every time the lag crossed 5 km (the hammer).
    const jumpM = distMeters(s.lat, s.lon, pktLat, pktLon);
    if (Number.isFinite(jumpM) && jumpM > 5000 && dtPkt < 15) {
      resetLiveFollowSmooth(addr);
      return liveFollowSmooth;
    }
    if (s.lastPacketLat != null && dtPkt < 120) {
      if (Number.isFinite(s.lastPacketCourse) && Number.isFinite(pktCourse) && pktSpeedMps > 0.5) {
        let dCourse = ((pktCourse - s.lastPacketCourse + 540) % 360) - 180;
        const rawTurn = dCourse / dtPkt;
        const cap = liveFollowTurnRateCap(a);
        s.tFeedTurnDps = Math.max(-cap, Math.min(cap, rawTurn));
      } else {
        s.tFeedTurnDps = (s.tFeedTurnDps || 0) * 0.5;
      }
    } else {
      s.tFeedTurnDps = 0;
    }
    s.lastPacketMs = pktMs;
    s.recvWallMs = serverNow();
    const altTarget = smoothPacketAlt(s.pktAltSmooth, s.lastPacketAlt, pktAlt);
    s.pktAltSmooth = altTarget.smoothed;
    s.lastPacketLat = pktLat; s.lastPacketLon = pktLon; s.lastPacketAlt = pktAlt;
    s.lastPacketCourse = pktCourse;
    s.packetCount = (s.packetCount || 0) + 1;

    // Predict with the AIRCRAFT's own smoothed speed/course, never the display
    // state: feeding the corrected pose speed back into the target made the
    // target run away from the pose (grow-while-ahead loop).
    const kPkt = 1 - Math.exp(-dtPkt / 3);
    s.pktAgeMs = Math.max(0, serverNow() - pktMs);
    if (!Number.isFinite(s.pktSpeedMps)) s.pktSpeedMps = pktSpeedMps;
    else s.pktSpeedMps += (pktSpeedMps - s.pktSpeedMps) * kPkt;
    if (!Number.isFinite(s.pktCourseDeg)) s.pktCourseDeg = pktCourse;
    else if (Number.isFinite(pktCourse)) s.pktCourseDeg = s3dWrapLon(s.pktCourseDeg + s3dWrapLon(pktCourse - s.pktCourseDeg) * kPkt);
    const maxAgeSec = liveFollowExtrapMaxAgeMs(a) / 1000;
    const ageSec = Math.max(0, (serverNow() - pktMs) / 1000);
    let targetLat = pktLat, targetLon = pktLon, targetAlt = pktAlt;
    if (ageSec < maxAgeSec && s.pktSpeedMps > 0.5 && Number.isFinite(s.pktCourseDeg)) {
      const dist = s.pktSpeedMps * ageSec;
      const rad = s.pktCourseDeg * Math.PI / 180;
      targetLat = pktLat + (dist / 111320) * Math.cos(rad);
      targetLon = s3dWrapLon(pktLon + (dist / (111320 * Math.max(0.2, Math.cos(pktLat * Math.PI / 180)))) * Math.sin(rad));
      // Keep the packet altitude as the target; climb is integrated per frame.
      // Extrapolating it over the underestimated packet age made the followed
      // marker rise and fall once per update.
    }
    s.targetLat = targetLat; s.targetLon = targetLon;
    s.targetCourseDeg = Number.isFinite(s.pktCourseDeg) ? s.pktCourseDeg : s.courseDeg;
    {
      const latM = 111320;
      const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
      const rad = (Number.isFinite(s.courseDeg) ? s.courseDeg : (Number.isFinite(pktCourse) ? pktCourse : 0)) * Math.PI / 180;
      const north = (targetLat - s.lat) * latM;
      const east = s3dWrapLon(targetLon - s.lon) * lonM;
      // Signed seed, refreshed live against the advancing target below. A pose
      // ahead of the target must be able to slow down: the old max(0, …) clamp
      // could only speed up, so an overshoot never recovered.
      s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad) + east * Math.sin(rad)));
      s.corrLateralM = -north * Math.sin(rad) + east * Math.cos(rad);
      // Snap a null pose alt (follow started on an altitude-less packet) to
      // the first finite packet altitude; corrAltM alone would stay 0 and
      // the marker would render at the ground indefinitely.
      if (s.alt == null && altTarget.targetAlt != null) s.alt = altTarget.targetAlt;
      s.corrAltM = altCorrectionM(s.alt, altTarget.targetAlt);
    }
  }

  // Store raw packet values as targets; the step loop eases toward them so the
  // dead-reckoning rate never jumps on a new packet.
  s.tSpeedMps = pktSpeedMps;
  s.tClimbMps = pktClimbMps;
  s.tCourseDeg = pktCourse;

  const dt = Math.max(0, Math.min(200, nowMs - (s.lastStepMs || nowMs))) / 1000;
  s.lastStepMs = nowMs;
  if (dt <= 0) return s;
  // The packet correction is not a snapshot to chase: advance the target with
  // the aircraft's own smoothed motion and re-measure the along error live.
  // Chasing a frozen target made the gap saw-tooth (close for a few seconds,
  // jump forward on the next packet) and the pose overshoot into the turn
  // controller. corrLateralM is not read: steering is the bearing loop.
  if (Number.isFinite(s.corrAltM) && s.corrAltM !== 0) {
    // Slower than the horizontal correction: at FPV's near-vertical pitch an
    // altitude step re-solves the zoom, so a fast ease reads as the whole
    // world surging. 2.5 s makes it a continuous climb instead.
    const k = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / 2500);
    s.alt += s.corrAltM * k; s.corrAltM *= (1 - k);
  }

  // Ease the dead-reckoning rate toward raw packet values.
  const vAlpha = 1 - Math.exp(-Math.max(0, Math.min(200, dt * 1000)) / LIVE_CORRECTION_TAU_MS);
  if (Number.isFinite(s.tSpeedMps)) s.speedMps += (s.tSpeedMps - s.speedMps) * vAlpha;
  if (Number.isFinite(s.tClimbMps)) s.climbMps += (s.tClimbMps - s.climbMps) * vAlpha;
  if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;

  const eventAgeMs = Math.max(0, serverNow() - (s.lastPacketMs || serverNow()));
  // Delayed-feed packets (Flymaster play_delay) have a constant large event
  // age while arriving regularly: gate motion on receipt cadence instead.
  const recvAgeMs = Number.isFinite(s.recvWallMs) ? Math.max(0, serverNow() - s.recvWallMs) : eventAgeMs;
  const ageMs = Math.min(eventAgeMs, recvAgeMs);
  const maxAge = liveFollowExtrapMaxAgeMs(a);
  const fadeMs = Math.min(1500, maxAge / 2);
  const targetConfidence = ageMs <= maxAge - fadeMs
    ? 1 : Math.max(0, (maxAge - ageMs) / fadeMs);
  s.confidence = Number.isFinite(s.confidence)
    ? s.confidence + (targetConfidence - s.confidence) * vAlpha : targetConfidence;
  const confidence = s.confidence;
  // Motion is NOT scaled by confidence: fading it made the pose fall behind the
  // aircraft and then lurch when a packet restored it (the wall/hammer cycle).
  // A stale target only stops the steering correction; travel continues at the
  // aircraft's own speed until the data is truly gone.
  const moving = s.speedMps > 0.5 && Number.isFinite(s.courseDeg) && ageMs <= maxAge * 3;

  if (moving) {
    // Advance the target with the aircraft's own smoothed motion and
    // re-measure the along error live (shared with the marker extrapolator).
    advanceExtrapTarget(s, dt, ageMs, maxAge);
    {
      const latM = 111320;
      const lonM = 111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180));
      const rad0 = s.courseDeg * Math.PI / 180;
      const north = (s.targetLat - s.lat) * latM;
      const east = s3dWrapLon(s.targetLon - s.lon) * lonM;
      if (Number.isFinite(north) && Number.isFinite(east)) {
        s.corrAlongM = Math.max(-4000, Math.min(4000, north * Math.cos(rad0) + east * Math.sin(rad0)));
      }
    }
    // One integrated turn-rate path: packet feed-forward + bearing correction
    // (the correction only while the target is still trustworthy).
    if (confidence > 0.05) s3dSteerCrossTrack(s, s.courseDeg);
    else s.tTurnRateDps = Number.isFinite(s.tFeedTurnDps) ? s.tFeedTurnDps : 0;
    if (Number.isFinite(s.tTurnRateDps)) s.turnRateDps += (s.tTurnRateDps - s.turnRateDps) * vAlpha;
    s.courseDeg = s3dWrapLon(s.courseDeg + s.turnRateDps * dt);
    // Along-track error adjusts forward speed, never position or direction.
    // Symmetric and bounded: behind the target speeds up (catch-up), ahead
    // slows down. Never backwards and never a kilometre-scale lurch.
    const alongErr = Number.isFinite(s.corrAlongM) ? s.corrAlongM : 0;
    // Deadband: run at the aircraft's own speed while the pose is on track and
    // correct gently only when it is genuinely off. Full-authority correction
    // was felt as surge/stall; no correction at all never catches up.
    const excess = Math.max(0, Math.abs(alongErr) - 150);
    const targetFactor = 1 + Math.sign(alongErr) * Math.min(1, excess / 500) * 0.6;
    const kFactor = 1 - Math.exp(-dt / 1.2);
    s.speedFactor = Number.isFinite(s.speedFactor)
      ? s.speedFactor + (targetFactor - s.speedFactor) * kFactor : targetFactor;
    const dist = s.speedMps * s.speedFactor * dt;
    const rad = s.courseDeg * Math.PI / 180;
    const dLat = (dist / 111320) * Math.cos(rad);
    const dLng = (dist / (111320 * Math.max(0.2, Math.cos(s.lat * Math.PI / 180)))) * Math.sin(rad);
    s.lat += dLat;
    s.lon = s3dWrapLon(s.lon + dLng);
    // Do not integrate climb into the display pose: packet altitude already
    // arrives delayed by the feed, so adding climb every frame lifted the
    // marker above it and the next packet yanked it back down. Altitude eases
    // only toward the newest packet via corrAltM.
  } else {
    // Stale/slow: hold the last pose instead of easing back to the packet.
    s.turnRateDps *= Math.exp(-dt / 1.5);
  }

  return s;
}

function liveFollowDisplayPos(addr) {
  if (replayActive) return null;
  const key = canonicalAddress(addr || followedAddress);
  if (!key) return null;
  const s = liveFollowSmooth;
  if (s && s.addr === key && Number.isFinite(s.lat) && Number.isFinite(s.lon)) return s;
  const a = findAircraftByAddress(key);
  if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
    return { addr: key, lat: a.lat, lon: a.lon, alt: Number.isFinite(a.altitude) ? a.altitude : null, courseDeg: Number.isFinite(a.course) ? a.course : null };
  }
  return null;
}

function removeTrackHeadLine(address) {
  const addr = address ? canonicalAddress(address) : '';
  const line = trackHeadLines.get(addr);
  if (line) {
    map.removeLayer(line);
    trackHeadLines.delete(addr);
  }
}

// A live marker glides ahead of its last raw fix on dead reckoning. Extend the
// drawn track to the current smoothed pose with a cheap 2-point head polyline
// for EVERY selected aircraft (not just the followed one), so its line stays
// attached to its marker. The full track is never rebuilt and no synthetic
// fixes enter its point data.
function syncTrackHeadLine(address, pose) {
  const addr = address ? canonicalAddress(address) : '';
  const entry = addr ? selectedTracks.get(addr) : null;
  const pts = entry?.points;
  const last = Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null;
  let show = false;
  if (addr && !replayActive && pose && last && !varioTrackMode && entry.layer && map.hasLayer(entry.layer) &&
      Number.isFinite(pose.lat) && Number.isFinite(pose.lon) &&
      Number.isFinite(last[0]) && Number.isFinite(last[1])) {
    const dN = (pose.lat - last[0]) * 111320;
    const dE = s3dWrapLon(pose.lon - last[1]) * 111320 * Math.max(0.2, Math.cos(last[0] * Math.PI / 180));
    // Draw the head wherever the marker actually is: the point is to keep the
    // line attached to it, including after a one-sided correction holds the
    // marker ahead of a lagging packet. Only skip a zero-length head.
    show = Math.hypot(dN, dE) > 2;
  }
  if (!show) {
    removeTrackHeadLine(addr);
    return;
  }
  let line = trackHeadLines.get(addr);
  if (!line) {
    line = L.polyline([], { pane: trackPaneName(), weight: 2, opacity: 0.9, interactive: false });
    line.addTo(map);
    trackHeadLines.set(addr, line);
  }
  line.setStyle({ color: entry.color });
  line.setLatLngs([[last[0], last[1]], [pose.lat, pose.lon]]);
}

function ensureLiveFollowSmoothRaf() {
  if (liveFollowSmoothRaf != null) return;
  let lastCamMs = 0;
  let lastLineMs = 0;
  let lastFollowRepaintMs = 0;
  const tick = (nowMs) => {
    liveFollowSmoothRaf = null;
    // Cinematic auto-subject tour: drive the camera with nothing followed.
    if (!followedAddress && cinematicMode && !replayActive && (activeTask?.() || cineSelectionPoolActive())) {
      if (!map3dActive || !map3dReady || map3dPaused) {
        liveFollowSmoothRaf = requestAnimationFrame(tick);
        return;
      }
      if (nowMs - lastCamMs >= 16) {
        lastCamMs = nowMs;
        centerOnFollowed(false, true, 0.28, false);
      }
      // Same 100 ms repaint throttle as the follow branch (per-frame requests
      // pinned the renderer at display rate).
      if (nowMs - lastFollowRepaintMs >= 100) {
        lastFollowRepaintMs = nowMs;
        try { map3d?.triggerRepaint?.(); } catch (_) {}
      }
      syncWatchHud();
      liveFollowSmoothRaf = requestAnimationFrame(tick);
      return;
    }
    if (replayActive || !followedAddress) { liveFollowSmooth = null; return; }
    const smoothed = stepLiveFollowSmooth(nowMs);
    // Keep the DOM marker item's own lat/lon in step with the dead-reckoned
    // state so hit testing, popups and the ground spot agree with the model,
    // and so unfollowing does not snap the aircraft back to a stale packet.
    if (smoothed && Number.isFinite(smoothed.lat) && Number.isFinite(smoothed.lon)) {
      const followItem = map3dDomMarkers.get(`live:${canonicalAddress(followedAddress)}`);
      if (followItem) {
        followItem.lat = smoothed.lat;
        followItem.lon = smoothed.lon;
        if (smoothed.alt != null) followItem.alt = smoothed.alt;
      }
    }
    // 3D map is hidden/paused (2D mode or mobile list). Keep rAF alive so we
    // resume smoothly, but skip camera/track work until unpaused.
    if (map3dActive && map3dPaused) {
      liveFollowSmoothRaf = requestAnimationFrame(tick);
      return;
    }
    // Dead reckoning advances even when camera centring is paused (manual pan).
    // Keep requesting frames so the WebGL model and its DOM overlay still glide
    // instead of freezing between live packets — throttled to ~10 fps like
    // the marker smooth loop (unthrottled per-frame requests pinned the
    // renderer at full display rate while following).
    if (map3dActive && map3dReady && followedAddress && nowMs - lastFollowRepaintMs >= 100) {
      lastFollowRepaintMs = nowMs;
      try { map3d?.triggerRepaint?.(); } catch (_) {}
    }
    // Live vario beeper rides the same cadence as the replay playback loop —
    // chase and FPV, the modes whose button is visible.
    if ((followChaseActive || followFpvActive) && hudVarioSoundOn) updateVarioAudio(nowMs);
    else if (!replayActive && varioAudio.nextBeepAt) stopVarioAudio();
    // Throttle camera updates to reduce CPU; FPV/chase still smooth via smoothed position.
    const interval = (followFpvActive || followChaseActive) ? 16 : (map3dActive && map3dReady ? 66 : 100);
    if (nowMs - lastCamMs >= interval) {
      lastCamMs = nowMs;
      if (followChaseActive || followFpvActive) {
        // Continuous updates: jumpTo/short apply avoids overlapping easeTo animations.
        centerOnFollowed(false, !followFpvActive, followFpvActive ? 0 : 0.28, false);
      } else {
        centerOnFollowed(false, true, 0.25, false);
      }
      // FPV only: its ahead-of-cockpit trim is computed from the eye, so it
      // must refresh as the eye advances or the dim track juts in front. In
      // other modes the tube rebuilds on new data alone (re-fitting its head
      // to the gliding marker made it wiggle every 200 ms).
      if (followFpvActive && map3dActive && map3dReady && !replayActive && tracksVisible && followedAddress &&
          nowMs - lastLineMs >= 200) {
        lastLineMs = nowMs;
        s3dMarkLines({ tracks: true });
      }
    }
    // Instrument HUD (FPV/CC/follow) rides the same tick; throttled internally.
    syncWatchHud();
    liveFollowSmoothRaf = requestAnimationFrame(tick);
  };
  liveFollowSmoothRaf = requestAnimationFrame(tick);
}

function stopLiveFollowSmoothRaf() {
  if (liveFollowSmoothRaf != null) { cancelAnimationFrame(liveFollowSmoothRaf); liveFollowSmoothRaf = null; }
}

// Replay fixes carry a per-segment chord bearing, so the raw course changes in
// one step per fix (very visible in a circling chase as 1 Hz camera jerks).
// Sample the interpolated path on both sides of the playhead to get a heading
// that varies continuously while turning.
function replayCourseSmoothed(windowSec = 1.2) {
  if (!replayActive || !Number.isFinite(replayTsMs)) return null;
  const wMs = Math.max(150, windowSec * 1000);
  const a = interpolateReplayFocusPosition(replayTsMs - wMs);
  const b = interpolateReplayFocusPosition(replayTsMs + wMs);
  if (a && b && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Number.isFinite(b.lat) && Number.isFinite(b.lon)) {
    const span = distMeters(a.lat, a.lon, b.lat, b.lon);
    if (Number.isFinite(span) && span > 8) {
      const heading = bearingDeg(a.lat, a.lon, b.lat, b.lon);
      if (Number.isFinite(heading)) return ((heading % 360) + 360) % 360;
    }
  }
  const mid = interpolateReplayFocusPosition(replayTsMs);
  const c = Number(mid?.course);
  return Number.isFinite(c) && !mid?.noFix ? ((c % 360) + 360) % 360 : null;
}

// Course used for chase orientation, independent of where the camera currently
// looks (base logic duplicated in the camera update before this refactor).
function chaseCourseForMode() {
  if (replayActive) {
    const smooth = replayCourseSmoothed();
    if (Number.isFinite(smooth)) return smooth;
    const p = replayPoints.find(x => x.id === replayFollowAddress);
    const c = Number(p?.course);
    if (Number.isFinite(c) && !p?.noFix) return ((c % 360) + 360) % 360;
    return null;
  }
  if (followChaseActive) {
    const s = (liveFollowSmooth && liveFollowSmooth.addr === canonicalAddress(followedAddress)) ? liveFollowSmooth : null;
    const c = Number.isFinite(s?.courseDeg) ? s.courseDeg : Number(aircraft.find(x => x.address === followedAddress)?.course);
    if (Number.isFinite(c)) return ((c % 360) + 360) % 360;
  }
  return null;
}

// World-space equivalent of the chase.js padding.top look-ahead: shift the
// camera centre ahead along the course by a fraction of the viewport height,
// converted to ground metres at the current pitch/zoom. Keeps the aircraft a
// little below screen centre so the upcoming terrain/track stays visible.
function chaseLeadCameraCenter(dest, course) {
  if (!dest || !map3d) return dest;
  const heading = Number.isFinite(course) ? course : (Number(map3d.getBearing?.()) || 0);
  const zoom = Number(map3d.getZoom?.()) || 14;
  const { height } = s3dViewportSize();
  if (!height) return dest;
  const groundMpp = 40075016.686 * Math.max(0.05, Math.cos(dest.lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
  const pitchRad = Math.max(0.2, (Number(map3d.getPitch?.()) || 0) * Math.PI / 180);
  const leadM = Math.min(900, Math.max(30, (height * CHASE_LEAD_SCREEN_FRACTION * groundMpp) / Math.sin(pitchRad)));
  const ahead = stationRangePointKm(dest.lat, dest.lng, heading, leadM / 1000);
  if (!ahead || !Number.isFinite(ahead[0]) || !Number.isFinite(ahead[1])) return dest;
  return L.latLng(ahead[0], s3dWrapLon(ahead[1]));
}

// Subject screen position for the cine loss counter and recovery guard.
// Returns { x, y, w, h } in px (x far left + behind=true when the subject is
// behind the camera), or null when the projection is unavailable - a frame
// that has not rendered yet must never be booked as a loss.
function cineSubjectScreenPos(lat, lon, alt) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { width, height } = s3dViewportSize();
  if (!width || !height) return null;
  const pt = s3dProject3DPoint(lon, lat, Number.isFinite(alt) ? alt : null);
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
    return s3dGetMainProjectionMatrix()
      ? { x: -width, y: height / 2, w: width, h: height, behind: true }
      : null;
  }
  return { x: pt.x, y: pt.y, w: width, h: height, behind: false };
}

function centerOnFollowed(force = false, animate = true, panDuration = 0.2, align3D = true, frameZoom = false) {
  // A paused 3D map is hidden (2D mode or mobile list view); do not queue new
  // eases into it. Leaflet following still works when 3D is simply inactive.
  if (map3dActive && map3dPaused) return false;
  // Cinematic auto-subject tour (competitions): with nothing followed, the
  // director supplies its own subject. Follow/selection state is untouched.
  const tourSubj = (!force && cinematicMode && map3dReady && map3dActive &&
      !activeFollowAddress() && !replayPanGestureActive)
    ? cineTourSubject()
    : null;
  const addr = activeFollowAddress() || tourSubj?.addr || null;
  if (!addr) {
    stop3DFollowAlign();
    return false;
  }
  let lat, lon, alt = null, subject = null;
  if (tourSubj) {
    lat = tourSubj.lat; lon = tourSubj.lon; alt = tourSubj.alt ?? null; subject = tourSubj.subject;
  } else if (replayActive) {
    const pos = interpolateReplayFocusPosition(replayTsMs);
    const p = pos || replayPoints.find(x => x.id === addr);
    if (!p) return false;
    subject = p;
    lat = p.lat; lon = p.lon; alt = p.alt ?? null;
  } else {
    const a = aircraft.find(x => x.address === addr);
    if (!a) return false;
    subject = a;
    const sm = liveFollowDisplayPos(addr);
    if (sm && !force) { lat = sm.lat; lon = sm.lon; alt = sm.alt ?? (a.altitude ?? null); }
    else { lat = a.lat; lon = a.lon; alt = a.altitude ?? null; }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

  // Live and replay without chase keep the map fixed inside the central 60%:
  // panning resumes only after the aircraft enters the outer 20% band. Chase
  // instead re-frames on every update so the aircraft can never leave view,
  // without rotating the bearing toward its course. A manual gesture suspends
  // camera updates until it ends; chase discards the gesture's offset so
  // follow resumes from a centred frame.
  const cameraModeActive = replayActive ? (!!replayChaseActive || !!replayFpvActive) : ((!!followChaseActive || !!followFpvActive) && !!followedAddress);
  const chaseActive = cameraModeActive || !!tourSubj;
  const ccOnlyActive = chaseActive && !(replayActive ? !!replayFpvActive : !!followFpvActive);
  // In CC mode keep following during user pitch/zoom gestures; only suppress for
  // normal follow panning or FPV gestures where programmatic updates would fight.
  if (activeFollowAddress() && !force && replayPanGestureActive && !ccOnlyActive) return false;
  const use3D = map3dReady && map3dActive;
  if (use3D && force) {
    s3dReplayCenterSig = '';
    s3dReplayCenterRatio = null;
    s3dReplaySmoothSig = '';
    s3dReplaySmoothAlt = null;
  }
  const ground = L.latLng(lat, lon);
  let chasePitch = use3D && !force && (replayChaseActive || followChaseActive || tourSubj)
    ? (tourSubj ? REPLAY_CHASE_PITCH : syncChaseTerrainPitch(lat, lon, alt, replayChaseActive ? 'replay' : 'follow'))
    : null;
  const fpvOnly = replayActive ? !!replayFpvActive : !!followFpvActive;
  // Heading BEFORE the camera centre: the centre correction is derived from
  // the camera's bearing/pitch, and computing it from the previous frame's
  // bearing while applying a new one made the aircraft pop sideways on every
  // smoothing step (measured: lateral residual grows with replay speed).
  let chaseHeading = (chaseActive && addr && !fpvOnly)
    ? smoothChaseBearing(tourSubj
        ? (Number.isFinite(tourSubj.course) ? tourSubj.course : (Number(map3d.getBearing?.()) || 0))
        : chaseCourseForMode())
    : null;
  // A transient missing course (track gap / segment without course) makes the
  // follower return null. Skipping the bearing channel for those frames is a
  // trap: the cinematic orbit keeps easing underneath, and when the course
  // returns the whole accumulated pose lands in ONE frame (measured: 8-18 deg
  // bearing snaps at ~1000 deg/s - the visible vibration, far above the
  // gimbal's 18 deg/s cap). Hold the current heading as the base instead; the
  // gimbal then has zero error and the orbit still applies smoothly.
  if (chaseActive && !fpvOnly && chaseHeading == null) {
    chaseHeading = Number.isFinite(cineGimbalHeading) ? cineGimbalHeading : Number(map3d.getBearing?.());
    if (!Number.isFinite(chaseHeading)) chaseHeading = null;
  }
  // Cinematic layer: shape the chase pose only (orbit, pitch, forward lead,
  // bank, Dutch angle, elevation, zoom). It never selects a track or changes
  // the follow target, and it is skipped in FPV where the eye path owns the camera.
  // Capture the framing zoom before the director runs so a whole-task fit can
  // be expressed as an eased delta from it.
  if (cinematicMode && !chaseUserAdjusted && cineBaseZoom == null && map3d) {
    cineBaseZoom = Number(map3d.getZoom?.()) || null;
  }
  // The cinematic layer must apply on every camera tick: gating it on a finite
  // heading dropped the orbit/dolly offsets whenever the course was briefly
  // unknown (slow fixes, no course yet), so the offsets toggled on and off at
  // the apply rate and the bearing zig-zagged. A null course is handled by the
  // director (turn rate and sun framing simply skip it).
  const cine = (cinematicMode && use3D && chaseActive && !fpvOnly && !force)
    ? cineUpdate({
        course: Number.isFinite(chaseHeading) ? chaseHeading : null,
        lat, lon,
        altM: Number.isFinite(alt) ? alt : null,
        speedKmh: tourSubj
          ? tourSubj.speedKmh
          : (replayActive ? Number(subject?.speed) * 3.6 : Number(subject?.speed)),
        climbMps: tourSubj ? tourSubj.climbMps : Number(subject?.climb),
        manualPitchSet: chaseUserPitchSet,
        manualPitch: chaseUserPitch,
        fullTask: tourSubj?.kind === 'fulltask',
        fullTaskZoom: tourSubj?.fitZoom,
        baseZoom: cineBaseZoom,
        tourSubject: !!tourSubj,
        tourVisit: tourSubj?.kind === 'visit',
        tourTravel: Number(tourSubj?.travelWeight) || 0,
        travelBox: tourSubj?.travelBox || null
      })
    : null;
  const fullTaskFrame = !!cine && tourSubj?.kind === 'fulltask';
  let cineTargetZoom = null;
  if (cine) {
    if (Number.isFinite(chaseHeading)) {
      // Cinematic gimbal — pointing. The chase instrument's follower (which
      // produced this heading) tracks the course closely and divides its tau
      // by replay speed so it never lags the turn; the movie camera instead
      // rejects course noise (deadband), pans real maneuvers through a slow
      // wall tau, and is slew-capped so no replay speed spins it. The
      // director already consumed the UNCAPPED course above (turn rate is
      // per content second — sun-side/formation framing read the true
      // flight); its own orbit/whip offsets ride on top uncapped.
      const nowW = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      // Relaxed shots pan slower (user directive Dec 20 2026: no snappy camera
      // movements): the cinematic pace scales the course-follow caps, so the
      // movie camera never matches a course swing 1:1 on a slow scene. Action
      // shots keep the helicopter-slow baseline.
      const cinePace = Math.max(1, Number(cineCurrentPace()) || 1);
      const gimbalTauS = CINE_GIMBAL_TAU_S * Math.min(1.4, cinePace);
      const gimbalDeadband = CINE_GIMBAL_DEADBAND_DEG + (cinePace > 1 ? 1 : 0);
      const gimbalCorrMaxRate = CINE_COURSE_MAX_RATE_DEG_S / cinePace;
      const gimbalTrackMaxRate = CINE_COURSE_TRACK_MAX_DEG_S / cinePace;
      const gimbalTargetRaw = ((chaseHeading % 360) + 360) % 360;
      const dtTarget = Math.max(0, Math.min(0.25, (nowW - (cineGimbalTargetAtMs || nowW)) / 1000));
      cineGimbalTargetAtMs = nowW;
      const prevTargetSm = cineGimbalTargetSm;
      if (!Number.isFinite(cineGimbalTargetSm)) cineGimbalTargetSm = gimbalTargetRaw;
      else cineGimbalTargetSm += (((gimbalTargetRaw - cineGimbalTargetSm + 540) % 360) - 180) * (1 - Math.exp(-dtTarget / CINE_GIMBAL_TARGET_TAU_S));
      const gimbalTarget = ((cineGimbalTargetSm % 360) + 360) % 360;
      // Wall-clock turn rate of the smoothed subject course (the target is
      // unwrapped, so this is a plain derivative). Fed forward below.
      const targetRate = Number.isFinite(prevTargetSm) && dtTarget > 0
        ? (cineGimbalTargetSm - prevTargetSm) / dtTarget
        : 0;
      let gimbalErr = 0;
      if (!Number.isFinite(cineGimbalHeading)) {
        cineGimbalHeading = gimbalTarget; // seed on engagement: no snap
      } else {
        const dtS = Math.max(0, Math.min(0.25, (nowW - cineGimbalHeadingAtMs) / 1000));
        const d = ((gimbalTarget - cineGimbalHeading + 540) % 360) - 180;
        gimbalErr = d;
        if (dtS > 0) {
          // Feed-forward the subject's turn plus the deadbanded error
          // correction. The total is capped at a watchable rate, so no replay
          // speed can spin the camera; the correction alone keeps its slow
          // helicopter cap so a shot change still pans calmly.
          const ff = Math.max(-gimbalTrackMaxRate, Math.min(gimbalTrackMaxRate, targetRate)) * dtS;
          const corrMax = gimbalCorrMaxRate * dtS;
          const corr = Math.abs(d) >= gimbalDeadband
            ? Math.max(-corrMax, Math.min(corrMax, d * (1 - Math.exp(-dtS / gimbalTauS))))
            : 0;
          const maxStep = gimbalTrackMaxRate * dtS;
          cineGimbalHeading = ((cineGimbalHeading + Math.max(-maxStep, Math.min(maxStep, ff + corr))) + 360) % 360;
        }
      }
      cineGimbalHeadingAtMs = nowW;
      // Subject-keeping safety net: at high replay speed even a full-rate track
      // cannot keep up (the subject turns Nx faster than the camera may spin),
      // so widen the framing while the heading error stays large. Hysteresis
      // and an eased value keep it from pumping; it releases once re-centred.
      const errAbs = Math.abs(gimbalErr);
      if (errAbs > CINE_SUBJECT_ERR_ZOOM_IN_DEG) cineSubjectErrLatched = true;
      else if (errAbs < CINE_SUBJECT_ERR_ZOOM_OUT_DEG) cineSubjectErrLatched = false;
      // Widen either for a big heading error or while the subject is off-frame
      // (the guard keeps that latched a few seconds so it cannot pump).
      const wantErrZoom = Math.max(
        cineSubjectErrLatched && !fullTaskFrame
          ? Math.min(CINE_SUBJECT_ERR_ZOOM_MAX, Math.max(0.25, (errAbs - CINE_SUBJECT_ERR_ZOOM_OUT_DEG) / 12))
          : 0,
        nowW < cineFrameWidenUntilMs && !fullTaskFrame ? CINE_FRAME_WIDEN_ZOOM : 0);
      // No snappy zooms: widen and re-tighten at the same unhurried rate.
      const errTau = 1.6;
      cineSubjectErrZoom += (wantErrZoom - cineSubjectErrZoom) * (1 - Math.exp(-dtTarget / errTau));
      if (Math.abs(cineSubjectErrZoom) < 0.01) cineSubjectErrZoom = 0;
      chaseHeading = cineGimbalHeading;
      chaseHeading = ((chaseHeading + cine.orbit) % 360 + 360) % 360;
    }
    if (!chaseUserPitchSet) chasePitch = Math.max(8, Math.min(78, cine.pitch + cineFrameTrimDeg));
    // Cinematic dolly: zoom in/out around the zoom the user had when
    // cinematic started. A manual zoom gesture wins and disables it. The
    // whole-task frame allows the wider fit range instead of the z10 floor.
    if (!chaseUserAdjusted && Number.isFinite(cineBaseZoom)) {
      cineTargetZoom = cineTargetZoomFor(cineBaseZoom, cine.zoom - cineSubjectErrZoom, tourSubj?.fitZoom);
      cineZoomApplied = true;
    }
  } else if (cineZoomApplied) {
    // Leaving cinematic (toggle off or chase exited): put the user's zoom back.
    if (Number.isFinite(cineBaseZoom) && !chaseUserAdjusted) {
      try { map3d.setZoom(cineBaseZoom); } catch (_) {}
    }
    cineZoomApplied = false;
    cineBaseZoom = null;
    cineStopLoop();
    // Drop the gimbal states with the mode: the chase/follow instrument
    // resumes its own (tighter) tracking without inheriting eased position.
    cineGimbalHeading = null; cineGimbalHeadingAtMs = 0;
    cineGimbalCenter = null;
    cineGimbalTargetSm = null; cineGimbalTargetAtMs = 0;
    cineSubjectErrZoom = 0; cineSubjectErrLatched = false;
    cineSubjectGuardOn = false;
    cineFrameTrimDeg = 0; cineFrameTrimAtMs = 0; cineFrameWidenUntilMs = 0;
  }
  const camAltKey = `${replayActive ? 'r' : 'l'}:cc:${addr}`;
  const camAlt = use3D
    ? smoothCameraAltitude(camAltKey, Number.isFinite(alt) ? Number(alt) : null, replayActive ? 0 : 0.8)
    : alt;
  const baseCenter = use3D
    ? ((replayActive && !force && !tourSubj
        ? s3dReplayCameraCenter(lon, lat, camAlt, chaseHeading, chasePitch)
        : s3dCameraCenterForPoint(lon, lat, camAlt, chaseHeading, chasePitch)) || ground)
    : ground;
  let dest = baseCenter;
  // Whole-task frame: the task centroid is the subject, no altitude correction.
  if (fullTaskFrame) dest = ground;
  // Gaggle formation: shift the framed centre to the centroid when in a formation shot.
  if (!fullTaskFrame && cine && cineFormationActive() && cine.gaggle?.n > 1 && cine.gaggle?.lat != null) {
    dest = L.latLng(cine.gaggle.lat, s3dWrapLon(cine.gaggle.lon));
  }
  if (!force && !chaseActive && !pointOutsideFollowBand(lat, lon, alt)) {
    // A ridge can appear while the replay map is intentionally fixed; update
    // only the pitch so the camera lifts over it without starting a pan.
    if (chasePitch != null && typeof map3d.easeTo === 'function') {
      const current = Number(map3d.getPitch?.());
      if (!Number.isFinite(current) || Math.abs(current - chasePitch) > 0.5) {
        map3d.easeTo({ pitch: chasePitch, duration: 220 });
      }
    }
    // Replay keeps the lead reference from its last actual pan; that anchor is
    // what makes manual offsets stay with the user's framing when the next
    // edge crossing finally pans the camera again.
    if (!replayActive && followCenteringPaused) stop3DFollowAlign();
    syncRecenterButton();
    return false;
  }
  // Replay manual pan: leave the camera where the user put it. Auto-recentering
  // at the 20% edge would immediately clear the paused state and hide the
  // Recenter button; let the button (or exiting replay) restore following.
  if (!force && !chaseActive && replayActive && followCenteringPaused) {
    syncRecenterButton();
    return false;
  }
  followCenteringPaused = false;
  syncRecenterButton();
  if (force) {
    clearReplayFollowOffset();
    replayLeadCenter = null;
    // A recenter is an explicit snap: drop the gimbal states so the next
    // apply seeds from the recomposed target instead of easing across it.
    cineGimbalHeading = null; cineGimbalHeadingAtMs = 0;
    cineGimbalCenter = null;
    cineGimbalTargetSm = null; cineGimbalTargetAtMs = 0;
    cineSubjectErrZoom = 0; cineSubjectErrLatched = false;
    cineSubjectGuardOn = false;
    cineFrameTrimDeg = 0; cineFrameTrimAtMs = 0; cineFrameWidenUntilMs = 0;
  }
  if (force && frameZoom && !chaseActive) {
    suppressFollowZoomSaveUntil = Date.now() + 800;
    const z2d = followFramingZoom2D(lat, addr);
    const z3d = followFramingZoom3D(lat, addr);
    if (use3D) {
      const c3 = (s3dCameraCenterForPoint(lon, lat, alt) || ground);
      armLeafletCameraStop(c3.lat, c3.lng, z2d);
      arm3DCameraStop(c3.lng, c3.lat, z3d);
      map.setView(c3, z2d, { animate: false });
      if (typeof map3d.jumpTo === 'function') map3d.jumpTo({ center: [c3.lng, c3.lat], zoom: z3d });
    } else {
      map.setView(ground, z2d, { animate: false });
    }
  }
  // Smooth the heading once per update and use it for both the look-ahead
  // shift and the camera bearing; otherwise the raw course wiggles the lead
  // point and the camera reacts to every small course change.
  // Explicit Recenter must place the aircraft at the viewport centre; look-ahead
  // lead is for normal following only.
  if (!force && addr && chaseActive && !fullTaskFrame) {
    // The tour frames a specific subject: the chase look-ahead only pushes it
    // off-centre (an empty frame at high zoom). Follow keeps it.
    if (!tourSubj && !cineSubjectGuardOn) dest = chaseLeadCameraCenter(dest, chaseHeading);
    // Cinematic forward lead: shifts the framed centre along the (cinematic)
    // heading without moving the follow target.
    if (cine && Math.abs(cine.forwardM) > 1 && !cineSubjectGuardOn) {
      const ahead = stationRangePointKm(dest.lat, dest.lng, chaseHeading, cine.forwardM / 1000);
      if (ahead && Number.isFinite(ahead[0]) && Number.isFinite(ahead[1])) {
        dest = L.latLng(ahead[0], s3dWrapLon(ahead[1]));
      }
    }
  } else if (!force && activeFollowAddress()) {
    const leadTarget = replayLeadCameraCenter(dest, replayFocusCourse());
    dest = replaySmoothedLeadCenter(leadTarget || dest) || dest;
    if (replayFollowOffset) {
      dest = L.latLng(
        dest.lat + replayFollowOffset.lat,
        s3dWrapLon(dest.lng + replayFollowOffset.lng)
      );
    }
  }
  // Cinematic gimbal — frame isolation: the composed target (raw subject
  // position + screen lead + cine forward lead) carries fix-boundary kinks
  // and course-wobble lead swings. Ease the camera centre toward it so the
  // subject's micro-jitter stays INSIDE the frame instead of shaking the
  // camera. The tau scales with 1/replaySpeed: the rejected noise is
  // content-synchronous, so the filter runs on the content clock and the
  // subject stays framed at any speed (a wall tau at 50x would lag it by
  // hundreds of metres).
  if (cine && !force && !fullTaskFrame && Number.isFinite(dest.lat) && Number.isFinite(dest.lng)) {
    const nowC = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const spd = replayActive ? Math.max(1, Number(replaySpeed()) || 1) : 1;
    if (!cineGimbalCenter || !Number.isFinite(cineGimbalCenter.lat) || !Number.isFinite(cineGimbalCenter.lng)) {
      cineGimbalCenter = { lat: dest.lat, lng: dest.lng, atMs: nowC };
    } else {
      const dtS = Math.max(0, Math.min(0.25, (nowC - (cineGimbalCenter.atMs || nowC)) / 1000));
      // The recovery guard tightens the tau but keeps it an ease: bringing a
      // lost subject back must never teleport the camera (no sudden moves).
      const tauBase = cineSubjectGuardOn ? CINE_GIMBAL_CENTER_TAU_GUARD_S : CINE_GIMBAL_CENTER_TAU_S;
      const tauEff = Math.max(tauBase / spd, CINE_GIMBAL_CENTER_TAU_MIN_S);
      const k = dtS > 0 ? 1 - Math.exp(-dtS / tauEff) : 0;
      cineGimbalCenter.lat += (dest.lat - cineGimbalCenter.lat) * k;
      cineGimbalCenter.lng = s3dWrapLon(cineGimbalCenter.lng + (s3dWrapLon(dest.lng - cineGimbalCenter.lng)) * k);
      cineGimbalCenter.atMs = nowC;
    }
    dest = L.latLng(cineGimbalCenter.lat, cineGimbalCenter.lng);
  }
  // Leaflet is hidden in 3D. Move its state only when the mirror is meaningfully
  // off (syncing a hidden map every tick just churns its move handlers) and tag
  // the moveend with the expected camera so the two maps do not ping-pong.
  // During the cinematic the 3D camera moves every tick, so a full setView on
  // the invisible 2D map (every marker repositioned) is pure per-frame
  // overhead: throttle it, and let the next normal tick re-sync exactly.
  // FPV syncs its own mirror below.
  const mirrorThrottled = !!cine && use3D && performance.now() - lastLeafletMirrorMs < 500;
  if (!mirrorThrottled) lastLeafletMirrorMs = performance.now();
  const mirrorMoved = !mirrorThrottled && map.getCenter().distanceTo(dest) > FOLLOW_MIRROR_MIN_M;
  if (use3D) {
    if (!fpvOnly && mirrorMoved) armLeafletCameraStop(dest.lat, dest.lng, map.getZoom());
    arm3DCameraStop(dest.lng, dest.lat, cineTargetZoom != null ? cineTargetZoom : map3d.getZoom());
  }
  if (!fpvOnly && mirrorMoved) {
    map.setView(dest, map.getZoom(), { animate: use3D ? false : animate, duration: panDuration });
  }
  if (use3D) {
    if (fpvOnly) {
      // Eye altitude and the ground-clearance lift are applied inside
      // applyFpvCamera (smoothed + eased there); Leaflet mirror stays in sync
      // near the aircraft.
      if (map.getCenter().distanceTo(ground) > FOLLOW_MIRROR_MIN_M) {
        armLeafletCameraStop(lat, lon, map.getZoom());
        map.setView(ground, map.getZoom(), { animate: false });
      }
      arm3DCameraStop(lon, lat, map3d.getZoom());
      applyFpvCamera(lat, lon, alt, { animate, force, durationMs: force ? 350 : 180 });
      syncWatchHud();
      if (align3D) start3DFollowAlign(addr, 80);
      return true;
    }
    // Edge corrections now ease exactly like explicit recenters; non-chase
    // replay keeps a shorter duration so the animation lands before its next
    // 200 ms update, while chase overlaps 240 ms eases for smooth sliding.
    // Chase/CC updates every tick; jumpTo avoids overlapping ease lag during circling.
    const ease3D = animate && !(chaseActive && !force);
    const duration3D = force
      ? Math.round(panDuration * 1000)
      : Math.round(panDuration * 600);
    const orientation = {};
    if (chaseActive) {
      if (!(replayPanGestureActive && ccOnlyActive)) {
        orientation.pitch = chasePitch != null
          ? chasePitch
          : (Number.isFinite(chaseTerrainPitchValue) ? chaseTerrainPitchValue : REPLAY_CHASE_PITCH);
      }
      if (Number.isFinite(chaseHeading)) orientation.bearing = chaseHeading;
      // Cinematic roll (bank) and Dutch angle (tilted horizon for tension)
      if (cine && Math.abs(cine.roll) > 0.05) {
        orientation.roll = cine.roll;
        cineRollApplied = true;
      } else if (cineRollApplied) {
        orientation.roll = 0;
        cineRollApplied = false;
      }
      if (cine && Math.abs(cine.dutch) > 0.05) {
        // Dutch angle: combine with roll for tilted horizon effect
        orientation.roll = (orientation.roll || 0) + cine.dutch;
      }
      // Cinematic dolly zoom. 1e-3, not 0.01: a coarse gate here quantises the
      // eased zoom into move-then-stop bursts (the axis trace showed ~0.012
      // steps every 0.1-0.4 s). The ease already bounds the step size.
      if (cineTargetZoom != null && Math.abs(cineTargetZoom - (Number(map3d.getZoom?.()) || 0)) > 0.001) {
        orientation.zoom = cineTargetZoom;
      }
      // Cinematic elevation (crane, low shots, landing descent, etc.)
      if (cine && Math.abs(cine.elevation) > 1) {
        const baseElev = Number.isFinite(orientation.elevation) ? orientation.elevation : 0;
        orientation.elevation = baseElev + cine.elevation;
      }
      // Chase owns its elevation: the anticipatory terrain-riding lift keeps
      // the drone above the corridor DEM so MapLibre's collision raise stays
      // dormant (it re-solves pitch abruptly — the pre-P1 chase bounce).
      const chaseElev = ccChaseElevation(dest, orientation);
      if (Number.isFinite(chaseElev)) orientation.elevation = chaseElev;
      // Low shot: aim the eye below the subject (MapLibre can't look up, so
      // this is the grazing-angle approximation of a from-below view), never
      // below the terrain under the camera. Zoom breathing makes it dolly.
      // The offset is capped by cineUpdate's framing guard, and the
      // terrain-riding lift still wins whenever it would put the eye into the
      // corridor DEM (otherwise low shots lost the subject into the ground).
      const belowM = cine ? Math.max(0, Number(cine.belowM) || 0) : 0;
      if (belowM > 0 && Number.isFinite(alt)) {
        const ref = camEyeFromCenter(dest.lat, dest.lng, 0, Number(map3d.getZoom?.()),
          Number.isFinite(orientation.pitch) ? orientation.pitch : 14,
          Number.isFinite(orientation.bearing) ? orientation.bearing : 0);
        const offsetM = ref && Number.isFinite(ref.alt) ? ref.alt : 0;
        let eyeAlt = alt - belowM;
        // Keep the eye above the terrain ahead too, or MapLibre's collision
        // correction re-solves the camera abruptly.
        let floor = rawTerrainMaxM(dest.lng, dest.lat);
        if (Number.isFinite(orientation.bearing)) {
          for (const dM of [300, 800]) {
            const pt = stationRangePointKm(dest.lat, dest.lng, orientation.bearing, dM / 1000);
            const e = pt ? rawTerrainMaxM(pt[1], pt[0]) : null;
            if (e != null && (floor == null || e > floor)) floor = e;
          }
        }
        if (Number.isFinite(floor)) eyeAlt = Math.max(eyeAlt, floor + 40);
        const centreElev = eyeAlt - offsetM;
        if (Number.isFinite(centreElev)) {
          orientation.elevation = Number.isFinite(chaseElev)
            ? Math.max(centreElev, chaseElev)
            : centreElev;
        }
      }
      // Crane lift rides on top of the terrain-safe elevation: the old path
      // fed it into cinePose.elevation, which chase elevation always
      // overwrote, so crane shots never actually lifted.
      if (cine && Math.abs(cine.crane) > 1) {
        orientation.elevation = (Number.isFinite(orientation.elevation) ? orientation.elevation : 0) + cine.crane;
      }
    }
    if (cine) {
      cineTracePush({
        t: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
        pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : NaN,
        bearing: Number.isFinite(orientation.bearing) ? orientation.bearing : NaN,
        zoom: Number.isFinite(cineTargetZoom) ? cineTargetZoom : Number(map3d.getZoom?.()),
        elev: Number.isFinite(orientation.elevation) ? orientation.elevation : NaN,
        below: Number(cine.belowM) || 0,
        travel: Number(tourSubj?.travelWeight) || 0
      });
    }
    if (ease3D) map3d.easeTo({ center: [dest.lng, dest.lat], duration: duration3D, ...orientation });
    else {
      const reqZoom = map3d.getZoom();
      map3d.jumpTo({ center: [dest.lng, dest.lat], ...orientation });
      camProbeNote(chaseActive ? 'cc' : 'follow3d', {
        zoom: reqZoom,
        pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : null,
        bearing: Number.isFinite(orientation.bearing) ? orientation.bearing : null,
        elevation: Number.isFinite(orientation.elevation) ? orientation.elevation : null,
        centerLat: dest.lat, centerLng: dest.lng
      });
    }
    if (align3D && !(chaseActive && !force)) start3DFollowAlign(addr, ease3D ? Math.round(panDuration * 1000) + 60 : 60);
    // Subject-loss counter + recovery guard (diagnostics): measured after the
    // camera pose is applied. Whole-task frames deliberately centre the task,
    // not the pilot, so they never count. The guard uses hysteresis (engage
    // 60 px outside, release 20 px inside); while engaged the next tick drops
    // the chase/cine lead and snaps the gimbal centre, so a lost subject is
    // brought back instead of staying lost for the whole lag.
    if (cine && !fullTaskFrame) {
      const pos = cineSubjectScreenPos(lat, lon, alt);
      const nowW = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const inView = pos
        ? (!pos.behind && pos.x >= 0 && pos.x <= pos.w && pos.y >= 0 && pos.y <= pos.h)
        : null;
      cineNoteSubjectLoss(inView, nowW, {
        pitch: Number(map3d.getPitch?.()), zoom: Number(map3d.getZoom?.()),
        x: pos?.x, y: pos?.y, w: pos?.w, h: pos?.h, behind: !!pos?.behind,
      });
      if (pos) {
        const margin = Math.max(-pos.x, pos.x - pos.w, -pos.y, pos.y - pos.h);
        cineSubjectGuardOn = margin > (cineSubjectGuardOn ? -20 : 60);
        // Off-frame: widen for a few seconds - a pull-back shrinks the screen
        // offset proportionally, so it always re-frames, unlike a pitch guess.
        if (margin > 0) cineFrameWidenUntilMs = nowW + 4000;
        // Gentle pitch trim while the subject is above the frame: a high pitch
        // aims at the ground past it, so the top edge cuts it off. Steer the
        // pitch down at a watched rate (no sudden moves) and relax back inside.
        const abovePx = Math.max(0, -pos.y);
        const trimWant = abovePx > 0
          ? -Math.min(CINE_FRAME_TRIM_MAX_DEG, 4 + (abovePx / Math.max(1, pos.h)) * 12)
          : 0;
        const dtT = Math.max(0, Math.min(0.5, (nowW - (cineFrameTrimAtMs || nowW)) / 1000));
        cineFrameTrimAtMs = nowW;
        const step = CINE_FRAME_TRIM_RATE_DEG_S * dtT;
        cineFrameTrimDeg += Math.max(-step, Math.min(step, trimWant - cineFrameTrimDeg));
        if (Math.abs(cineFrameTrimDeg) < 0.05) cineFrameTrimDeg = 0;
      }
    }
  }
  return true;
}


// FPV eye-truth (probe finding, Dec 2026): with MapLibre's ground rule on, every
// jumpTo re-pins the center elevation to the DEM under the look-ahead point, so
// the v6 camera reconstructs the FPV eye from distant terrain instead of the
// flight path (probe measured dElev up to 2391 m and the rendered eye up to
// 1735 m off the path). While first-person is active, clamping off makes the
// solved elevation stick and the eye reconstruct exactly to the requested
// altitude. Globe FPV keeps clamping (no planar DEM there), and chase keeps the
// ground rule until it moves to an explicit elevation channel (planned P1:
// anticipatory slew-limited lift).




function syncS3dMarkerPrefs() {
  const line = $('s3dAltitudeLine');
  if (line) {
    line.classList.toggle('active', s3dAltitudeLine);
    line.setAttribute('aria-pressed', String(s3dAltitudeLine));
    line.textContent = s3dAltitudeLine ? 'ON' : 'OFF';
  }
  const contrast = $('s3dHighContrast');
  if (contrast) {
    contrast.classList.toggle('active', s3dHighContrast);
    contrast.setAttribute('aria-pressed', String(s3dHighContrast));
    contrast.textContent = s3dHighContrast ? 'ON' : 'OFF';
  }
  document.body.classList.toggle('s3d-high-contrast', s3dHighContrast);
  const haloBtn = $('btnHalo');
  if (haloBtn) {
    haloBtn.classList.toggle('active', s3dHaloEnabled);
    haloBtn.setAttribute('aria-pressed', String(s3dHaloEnabled));
    haloBtn.textContent = s3dHaloEnabled ? 'ON' : 'OFF';
  }
  document.body.classList.toggle('s3d-halo-off', !s3dHaloEnabled);
  document.querySelectorAll('.s3d-size-btn').forEach(btn => {
    const active = btn.dataset.s3dSize === s3dMarkerSize;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  if (map3dActive && map3dReady) {
    s3dUpdateDomMarkerPositions();
    try { map3d?.triggerRepaint?.(); } catch (_) {}
  }
}

function setS3dAltitudeLine(on) {
  if (s3dAltitudeLine === on) return;
  s3dAltitudeLine = on;
  saveMenuPrefs();
  syncS3dMarkerPrefs();
}

function setS3dHighContrast(on) {
  if (s3dHighContrast === on) return;
  s3dHighContrast = on;
  saveMenuPrefs();
  syncS3dMarkerPrefs();
}

function setS3dHaloEnabled(on) {
  if (s3dHaloEnabled === on) return;
  s3dHaloEnabled = on;
  savedS3dHaloEnabled = on;
  saveMenuPrefs();
  syncS3dMarkerPrefs();
}

function setS3dMarkerSize(size) {
  if (!['S', 'M', 'L', 'true'].includes(size) || s3dMarkerSize === size) return;
  s3dMarkerSize = size;
  savedS3dMarkerSize = size;
  s3dTrueScaleEnabled = size === 'true';
  saveMenuPrefs();
  syncS3dMarkerPrefs();
  if (map3dActive) sync3DTracks();
  if (s3dTrueScaleEnabled && (!map || map.getZoom() < 15)) showToast('True scale on: aircraft are real-size — zoom in to 16+ to see them.', 3600);
}

function syncVarioSoundState() {
  syncHudSoundButton();
}

G.updateVarioAudio = updateVarioAudio;
G.stopVarioAudio = stopVarioAudio;




// FPV camera application (state, gestures, eye solving) lives in camera.js.
// The ctx exposes app-owned state as getters so the module always reads the
// live bindings; G-bridged variables replay.js writes stay assignable here.
initCamera({
  map3d: () => map3d,
  map3dReady: () => map3dReady,
  map3dActive: () => map3dActive,
  map3dPaused: () => map3dPaused,
  replayActive: () => replayActive,
  replaySpeed: () => replaySpeed(),
  cinematicMode: () => cinematicMode,
  autoGlobeActive: () => autoGlobeActive,
  measureMode: () => measureMode,
  followedAddress: () => followedAddress,
  replayFollowAddress: () => replayFollowAddress,
  replayTsMs: () => replayTsMs,
  replayPoints: () => replayPoints,
  aircraft: () => aircraft,
  liveFollowSmooth: () => liveFollowSmooth,
  get replayFpvActive() { return replayFpvActive; },
  get replayChaseActive() { return replayChaseActive; },
  get followFpvActive() { return followFpvActive; },
  get followChaseActive() { return followChaseActive; },
  get chaseSmoothedBearing() { return chaseSmoothedBearing; },
  set chaseSmoothedBearing(v) { chaseSmoothedBearing = v; },
  activeFollowAddress,
  interpolateReplayFocusPosition,
  findAircraftByAddress,
  focusClimbRate,
  replayClimbAverage,
  replayCourseSmoothed,
  focusCourseRaw,
  smoothChaseBearing,
  serverNow,
  canonicalAddress,
  rawTerrainMaxM,
  s3dTerrainFootprintMaxM,
  stationRangePointKm,
  s3dViewportSize,
  smoothCameraAltitude,
});

// Shared altitude-profile renderer for the popup barograph.
function barogramChart(address, scrubIdx = null) {
  const entry = selectedTracks.get(address);
  if (!entry || !entry.points) return null;
  const pts = entry.points.filter(p => p[2] != null);
  if (pts.length < 2) return null;

  const minAlt = Math.min(...pts.map(p => p[2]));
  const maxAlt = Math.max(...pts.map(p => p[2]));
  const spanAlt = Math.max(10, maxAlt - minAlt);
  const t0 = pts[0][3], t1 = pts[pts.length - 1][3], spanT = Math.max(1, t1 - t0);

  const sounding = soundingContextForAircraft(
    findAircraftByAddress(address) || markers.get(address)?._data || searchResultMarkers.get(address)?._data
  );
  const refs = [];
  if (sounding?.cloud != null) refs.push({ alt: sounding.cloud, label: 'Cloud base', color: THEME.accent, dash: '3 4' });
  if (sounding?.ceiling != null) refs.push({ alt: sounding.ceiling, label: 'Thermal top', color: THEME.yellow, dash: '6 3' });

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
      `<text x="456" y="${labelY.toFixed(1)}" fill="${ref.color}" font-size="8" text-anchor="end" stroke="${THEME.bg}" stroke-width="3" paint-order="stroke">${esc(ref.label)} ≈ ${esc(fmtAlt(ref.alt))}</text>`;
    refSuffix += ` · ${ref.label} ≈ ${fmtAlt(ref.alt)}`;
  });

  let scrubSvg = '';
  let scrubSuffix = '';
  if (scrubIdx != null && scrubIdx >= 0 && scrubIdx < pts.length) {
    const sp = pts[scrubIdx];
    const sx = (((sp[3] - t0) / spanT) * 460).toFixed(1);
    const sy = (65 - (((sp[2] - minAlt) / spanAlt) * 58)).toFixed(1);
    const timeStr = HMS_FORMAT.format(sp[3] * 1000);
    scrubSvg = `
      <line x1="${sx}" y1="4" x2="${sx}" y2="68" stroke="${THEME.text}" stroke-width="1" stroke-dasharray="2 2" opacity="0.75" />
      <circle cx="${sx}" cy="${sy}" r="3.5" fill="${entry.color}" stroke="${THEME.bg}" stroke-width="1.5" />
    `;
    scrubSuffix = ` · ${fmtAlt(sp[2])} @ ${timeStr}`;
  }

  const title = `Min ${fmtAlt(minAlt)} / Max ${fmtAlt(maxAlt)}${refSuffix}${scrubSuffix}`;
  const svg = `
    <polyline fill="none" stroke="${entry.color}" stroke-width="2" points="${coords}" />
    ${refSvg}
    ${scrubSvg}
    <text x="4" y="12" fill="${THEME.muted}" font-size="10">${esc(fmtAlt(maxAlt))}</text>
    <text x="4" y="66" fill="${THEME.muted}" font-size="10">${esc(fmtAlt(minAlt))}</text>
  `;
  return { title, svg };
}

function barogramScrubIndex(svgEl, clientX, address) {
  const entry = selectedTracks.get(address);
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

// The popup barograph supports scrubbing via delegation
// because popup contents are rebuilt as live data arrives.
function updatePopupBarogram(svg, idx = null) {
  const chart = barogramChart(svg.dataset.addr, idx);
  if (!chart) return;
  svg.innerHTML = chart.svg;
  svg.setAttribute('aria-label', `Altitude profile: ${chart.title}`);
  const label = svg.parentElement?.querySelector('.baro-head strong');
  if (label) label.textContent = chart.title;
}
let hoveredPopupBaro = null;
map.getContainer().addEventListener('pointermove', e => {
  const svg = e.target.closest?.('.popup-baro-svg');
  if (svg) {
    hoveredPopupBaro = svg;
    const idx = barogramScrubIndex(svg, e.clientX, svg.dataset.addr);
    if (idx != null) updatePopupBarogram(svg, idx);
  } else if (hoveredPopupBaro) {
    const previous = hoveredPopupBaro;
    hoveredPopupBaro = null;
    if (previous.isConnected) updatePopupBarogram(previous);
  }
});

function removeTrack(address) {
  const entry = selectedTracks.get(address);
  if (entry) {
    if (entry.layer) map.removeLayer(entry.layer);
    selectedTracks.delete(address);
  }
  removeTrackHeadLine(address);
  // Unselecting the alert aircraft dismisses its last-known pin + popup.
  if (lastKnownAlert3DData && canonicalAddress(lastKnownAlert3DData.address || '') === address) {
    clearLastKnownAlertVisuals();
  }
  if (!replayActive && followedAddress === address) {
    disableFollowCameraMode({ noCamera: true });
    toggleFollow(address, { noFocus: true });
  }
  if (activeTrackAddress === address) {
    activeTrackAddress = [...selectedTracks.keys()].pop() || null;
    updateUrlHash();
  }
  updateListHint();
  syncClearTracksButton();
  syncStationRangeLayer();
  sync3DTracks();
  if (replayActive) sync3DReplayPoints();
  syncVarioLegend();
}

function clearAllTracks() {
  if (!replayActive && followedAddress) {
    disableFollowCameraMode({ noCamera: true });
    toggleFollow(followedAddress, { noFocus: true });
  }
  for (const entry of selectedTracks.values()) {
    if (entry.layer) map.removeLayer(entry.layer);
  }
  for (const addr of [...trackHeadLines.keys()]) removeTrackHeadLine(addr);
  selectedTracks.clear();
  autoSelectedTracks.clear();
  // Unselect-all dismisses the last-known alert pin + popup with the rest.
  if (lastKnownAlert3DData) clearLastKnownAlertVisuals();
  activeTrackAddress = null;
  updateListHint();
  updateUrlHash();
  syncClearTracksButton();
  syncStationRangeLayer();
  sync3DTracks();
  if (replayActive) sync3DReplayPoints();
  syncVarioLegend();
}

// Competition members always show their track from the task's start gate,
// regardless of the Track window selector.
function compTrackSinceSec(address) {
  // MT-2: earliest SSS among visible tasks this pilot belongs to.
  const multi = compTrackSinceSecFor?.(address);
  if (multi) return multi;
  const task = activeTask();
  if (!task || !compPilotIsInList(address)) return null;
  const startMs = Number(task.sssEpochMs) || 0;
  return startMs > 0 ? Math.floor(startMs / 1000) : null;
}

function trackWindowCutoffSec(nowMs = serverNow(), address = null) {
  const sinceSec = address ? compTrackSinceSec(address) : null;
  if (sinceSec) return sinceSec;
  const seconds = Number($('trackWindow')?.value || 43200);
  return Math.floor(nowMs / 1000) - (Number.isFinite(seconds) && seconds > 0 ? seconds : 43200);
}

function isBircomAddress(address) {
  return String(address || '').toLowerCase().startsWith('bircom:');
}

function bircomNodeIdFromAddress(address) {
  return String(address || '').replace(/^bircom:/i, '').trim();
}

function normalizeBircomTrackPoints(rawPoints) {
  if (!Array.isArray(rawPoints)) return [];
  const pts = [];
  let lastTs = -Infinity;
  for (const p of rawPoints) {
    if (!p || typeof p !== 'object') continue;
    let lat = Number(p.latitude);
    let lon = Number(p.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    // Meshtastic positions are scaled by 1e7.
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      lat /= 1e7;
      lon /= 1e7;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) continue;
    const tsRaw = p.time ?? p.createdAt ?? p.timestamp ?? p.ts;
    let tsSec = NaN;
    if (typeof tsRaw === 'number') tsSec = tsRaw > 1e12 ? tsRaw / 1000 : (tsRaw > 1e10 ? tsRaw / 1000 : tsRaw);
    else if (typeof tsRaw === 'string') {
      const parsed = Date.parse(tsRaw);
      if (Number.isFinite(parsed)) tsSec = parsed / 1000;
    }
    tsSec = Math.floor(Number(tsSec));
    if (!Number.isFinite(tsSec) || tsSec <= 0) continue;
    const alt = Number.isFinite(Number(p.altitude)) ? Number(p.altitude) : null;
    pts.push([lat, lon, alt, tsSec]);
  }
  pts.sort((a, b) => a[3] - b[3]);
  // Dedupe identical timestamps and drop obvious teleport outliers.
  const out = [];
  for (const p of pts) {
    if (p[3] === lastTs) continue;
    const prev = out[out.length - 1];
    if (prev) {
      const dt = p[3] - prev[3];
      if (dt > 0) {
        const meters = distMeters(prev[0], prev[1], p[0], p[1]);
        const speed = meters / dt;
        if (Number.isFinite(speed) && speed > 120) continue; // >432 km/h, likely bad fix
      }
    }
    out.push(p);
    lastTs = p[3];
  }
  return out;
}

async function fetchBircomTrackPoints(address, { sinceSec = null, windowSec = null, full = false } = {}) {
  const nodeId = bircomNodeIdFromAddress(address);
  if (!nodeId) return [];
  const params = new URLSearchParams({ bircom_track: '1', id: nodeId });
  if (Number.isFinite(sinceSec) && sinceSec > 0) params.set('since', new Date(sinceSec * 1000).toISOString());
  const res = await proxyFetch(`ogn-proxy.php?${params.toString()}`, { cache: 'no-store', timeoutMs: full ? PROXY_TIMEOUT_MS.fullTrack : PROXY_TIMEOUT_MS.default });
  if (!res.ok) return [];
  const data = await res.json();
  let pts = normalizeBircomTrackPoints(data.points);
  if (!full) {
    const nowSec = Math.floor(serverNow() / 1000);
    const win = Number.isFinite(windowSec) ? Number(windowSec) : Number($('trackWindow')?.value || 86400);
    const cutoff = nowSec - (Number.isFinite(win) ? win : 86400);
    pts = pts.filter(p => Number(p[3]) >= cutoff);
  }
  return pts;
}

function buildTrackQuery(address) {
  const sinceSec = compTrackSinceSec(address);
  if (sinceSec) return `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&since=${sinceSec}`;
  // A manual selection in replay should show the full recorded track, not the
  // short live Track window (the replay range can be anywhere in the 24 h).
  if (replayActive) {
    const dayAgoSec = Math.floor(serverNow() / 1000) - 86400;
    return `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&since=${dayAgoSec}&full=1`;
  }
  const val = $('trackWindow').value;
  return `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&window=${encodeURIComponent(val)}`;
}

// Extend an existing flat selected-track polyline with one live fix. Returns
// false when the renderer must rebuild (vario colors, gaps, unsupported layer).
function appendLiveTrackTail(entry, point) {
  if (!entry?.layer || varioTrackMode) return false;
  const pts = entry.points;
  if (!Array.isArray(pts) || pts.length < 2 || !Array.isArray(point)) return false;
  const prev = pts[pts.length - 2];
  const dt = Number(point[3]) - Number(prev?.[3]);
  if (!Number.isFinite(dt) || dt <= 0 || dt > 600) return false;
  const latlng = [point[0], point[1]];
  if (entry.layer instanceof L.Polyline && !(entry.layer instanceof L.Polygon)) {
    entry.layer.addLatLng(latlng);
    return true;
  }
  if (typeof entry.layer.eachLayer === 'function') {
    let lastPoly = null;
    entry.layer.eachLayer(l => {
      if (l instanceof L.Polyline && !(l instanceof L.Polygon)) lastPoly = l;
    });
    if (lastPoly) { lastPoly.addLatLng(latlng); return true; }
  }
  return false;
}

// Single-pilot track: binary first, JSON fallback for an older proxy. Returns
// the same {points,...} shape the track consumers already expect.
async function readTrackPayload(url, opts = {}) {
  const u = new URL(url, location.href);
  const binaryParams = new URLSearchParams(u.searchParams);
  binaryParams.delete('track');
  binaryParams.delete('track_bin');
  binaryParams.set('track_bin', '1');
  const fetchOne = async (params, binary) => {
    const res = await proxyFetch(`ogn-proxy.php?${params}`, opts);
    if (!res.ok) { const err = new Error(`HTTP ${res.status}`); err.status = res.status; throw err; }
    if (!binary) return res.json();
    const decoded = decodeTrackTransport(await res.arrayBuffer());
    const points = decoded.values().next().value || [];
    return { points };
  };
  try {
    return await fetchOne(binaryParams, true);
  } catch (e) {
    // Server-busy failures (LiteSpeed 503 under saturation, 429/502/504,
    // proxy timeouts, supersede aborts) must not fall through to an instant
    // JSON retry of the same request — that doubles load exactly when the
    // server is shedding it. The fallback exists for unsupported/decode
    // failures (old hosts); callers already handle a thrown error.
    const busyStatus = [429, 502, 503, 504].includes(e?.status);
    if (busyStatus || e?.name === 'AbortError' || /timed out/i.test(String(e?.message || ''))) throw e;
    return fetchOne(u.searchParams, false);
  }
}

async function loadTrack(address) {
  const entry = selectedTracks.get(address);
  if (!entry) return false;
  const prevPoints = Array.isArray(entry.points) ? entry.points : [];
  const prevLayer = entry.layer || null;
  const reqId = ++trackReqSeq;
  entry.reqId = reqId;

  try {
    let points = [];
    if (isBircomAddress(address)) {
      const win = Number($('trackWindow')?.value || 86400);
      points = await fetchBircomTrackPoints(address, { windowSec: Number.isFinite(win) ? win : 86400 });
    } else {
      const data = await readTrackPayload(buildTrackQuery(address), { timeoutMs: PROXY_TIMEOUT_MS.fullTrack });
      points = Array.isArray(data.points) ? data.points : [];
    }
    const current = selectedTracks.get(address);
    if (!current || current.reqId !== reqId) return false;

    // Append-only fast path for live flat tracks: when new data only extends
    // the tail (no window trim/gap rewrite/vario/segment rebuild), append new
    // points to existing polyline instead of full redraw.
    let appended = false;
    if (!varioTrackMode && prevLayer && prevPoints.length >= 2 && points.length >= prevPoints.length) {
      const oldLast = prevPoints[prevPoints.length - 1];
      const oldLastTs = Number(oldLast?.[3]);
      const samePrefix = Number(prevPoints[0]?.[3]) === Number(points[0]?.[3])
        && prevPoints.length <= points.length;
      const tailOnly = samePrefix && Number.isFinite(oldLastTs) && Number(points[points.length - 1]?.[3]) >= oldLastTs;
      if (tailOnly) {
        // find index of old last ts in new points
        let idx = -1;
        for (let i = points.length - 1; i >= 0; i--) {
          if (Number(points[i]?.[3]) === oldLastTs) { idx = i; break; }
        }
        const canAppendTail = idx >= 0 && idx >= prevPoints.length - 5; // small overlap tolerance
        if (canAppendTail) {
          const newTail = points.slice(idx + 1).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
          if (newTail.length === 0) {
            current.points = points;
            return true; // nothing new
          }
          const isSinglePolyline = prevLayer instanceof L.Polyline && !(prevLayer instanceof L.Polygon);
          if (isSinglePolyline) {
            const latlngs = newTail.map(p => [p[0], p[1]]);
            if (typeof prevLayer.addLatLng === 'function') {
              for (const ll of latlngs) prevLayer.addLatLng(ll);
            } else {
              prevLayer.setLatLngs(prevLayer.getLatLngs().concat(latlngs));
            }
            current.points = points;
            appended = true;
          } else if (prevLayer && typeof prevLayer.eachLayer === 'function') {
            // LayerGroup (segmented flat track): append to last polyline only if no new gap.
            let lastPoly = null;
            prevLayer.eachLayer(l => { if (l instanceof L.Polyline && !(l instanceof L.Polygon)) lastPoly = l; });
            const gapSec = 600;
            const crossedGap = newTail.some(p => Number(p[3]) - oldLastTs > gapSec);
            if (lastPoly && !crossedGap) {
              const latlngs = newTail.map(p => [p[0], p[1]]);
              for (const ll of latlngs) lastPoly.addLatLng(ll);
              current.points = points;
              appended = true;
            }
          }
        }
      }
    }

    if (!appended) {
      if (current.layer) { map.removeLayer(current.layer); current.layer = null; }
      current.points = points;
      current.layer = buildTrackLayer(current.points, current.color);
      addTrackLayerIfVisible(address, current);
      syncVarioLegend();
    } else {
      current.points = points;
    }
    sync3DTracks();
    if (!appended) syncVarioLegend();
    refreshMarkerPopup(address);
    refresh3DPopupForAddress(address);
    return true;
  } catch (err) {
    console.warn('Track fetch failed:', err);
    return false;
  }
}

const IGC_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

const igcPad = (n, len = 2) => String(Math.floor(Math.abs(n))).padStart(len, '0');

function igcCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = IGC_CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function splitTrackSegments(points, gapSec = 600) {
  const segments = [];
  let current = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length < 4) continue;
    const ts = Number(point[3]);
    if (!Number.isFinite(ts)) continue;
    if (current.length && ts - Number(current[current.length - 1][3]) > gapSec) {
      if (current.length >= 2) segments.push(current);
      current = [];
    }
    current.push(point);
  }
  if (current.length >= 2) segments.push(current);
  return segments;
}

function buildIgcText(points, name) {
  const d0 = new Date(Number(points[0][3]) * 1000);
  const dateStr = `${igcPad(d0.getUTCDate())}${igcPad(d0.getUTCMonth() + 1)}${igcPad(d0.getUTCFullYear() % 100)}`;
  const lines = [
    'AOGN001',
    `HFDTE${dateStr}`,
    `HFPLTPILOTINCHARGE:${name}`,
    `HFGIDGLIDERID:${name}`
  ];
  for (const point of points) {
    const lat = Number(point[0]);
    const lon = Number(point[1]);
    const alt = point[2] === null || point[2] === undefined ? null : Number(point[2]);
    const ts = Number(point[3]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(ts)) continue;
    const dt = new Date(ts * 1000);
    const hms = `${igcPad(dt.getUTCHours())}${igcPad(dt.getUTCMinutes())}${igcPad(dt.getUTCSeconds())}`;
    const latDeg = Math.floor(Math.abs(lat)), latMin = Math.round((Math.abs(lat) - latDeg) * 60000);
    const lonDeg = Math.floor(Math.abs(lon)), lonMin = Math.round((Math.abs(lon) - lonDeg) * 60000);
    const latStr = `${igcPad(latDeg, 2)}${igcPad(latMin, 5)}${lat >= 0 ? 'N' : 'S'}`;
    const lonStr = `${igcPad(lonDeg, 3)}${igcPad(lonMin, 5)}${lon >= 0 ? 'E' : 'W'}`;
    const altVal = Math.max(0, Math.round(Number.isFinite(alt) ? alt : 0));
    lines.push(`B${hms}${latStr}${lonStr}A00000${igcPad(altVal, 5)}`);
  }
  return lines.join('\r\n') + '\r\n';
}

async function fetchFullTrackPoints(address) {
  if (isBircomAddress(address)) {
    return fetchBircomTrackPoints(address, { windowSec: 86400, full: false });
  }
  const data = await readTrackPayload(
    `ogn-proxy.php?track=1&id=${encodeURIComponent(address)}&window=86400&full=1`,
    { cache: 'no-store', timeoutMs: PROXY_TIMEOUT_MS.fullTrack }
  );
  return Array.isArray(data.points) ? data.points : [];
}

function buildIgcZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals = [];
  const central = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const dataBytes = enc.encode(file.data);
    const crc = igcCrc32(dataBytes);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    locals.push(local, dataBytes);

    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x0800, true);
    dv.setUint16(10, 0, true);
    dv.setUint16(12, dosTime, true);
    dv.setUint16(14, dosDate, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, dataBytes.length, true);
    dv.setUint32(24, dataBytes.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, 0, true);
    dv.setUint32(38, 0, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    central.push(dir);

    offset += local.length + dataBytes.length;
  }

  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...locals, ...central, eocd], { type: 'application/zip' });
}

async function downloadIgc(address) {
  showToast('Preparing IGC export…', 1200);
  const points = await fetchFullTrackPoints(address);
  if (points.length < 2) {
    showToast('No track points in the last 24 hours.', 3200);
    return;
  }
  const segments = splitTrackSegments(points);
  if (!segments.length) {
    showToast('No complete track in the last 24 hours.', 3200);
    return;
  }
  const a = aircraft.find(x => x.address === address);
  const name = a ? displayName(a) : String(address).toUpperCase();
  const safeName = name.replace(/[^a-z0-9_-]/gi, '_');
  const first = new Date(Number(points[0][3]) * 1000);
  const dateStr = `${igcPad(first.getUTCDate())}${igcPad(first.getUTCMonth() + 1)}${igcPad(first.getUTCFullYear() % 100)}`;

  if (segments.length === 1) {
    downloadBlob(new Blob([buildIgcText(segments[0], name)], { type: 'application/octet-stream' }), `${safeName}_${dateStr}.igc`);
    showToast('IGC downloaded');
    return;
  }

  const files = segments.map((segment, index) => {
    const start = new Date(Number(segment[0][3]) * 1000);
    const startHms = `${igcPad(start.getUTCHours())}${igcPad(start.getUTCMinutes())}${igcPad(start.getUTCSeconds())}`;
    return {
      name: `${safeName}_${dateStr}_T${igcPad(index + 1)}_${startHms}.igc`,
      data: buildIgcText(segment, name)
    };
  });
  downloadBlob(buildIgcZip(files), `${safeName}_${dateStr}_tracks.zip`);
  showToast(`${segments.length} IGC tracks downloaded`, 2400);
}

const ALERT_FOCUS_ZOOM = 12;
const SELECT_FOCUS_ZOOM = 12;
const SELECT_FOCUS_ZOOM_3D = 13;

// A list selection made in 2D carries its 3D focus into the next 3D activation.
// Without this, toggle3DView() re-derives the camera from the 2D zoom and opens
// at 2D + 1 instead of the requested aircraft/zoom, and drops the 2D popup.
let pending3DFocusZoom = null;
let pending3DFocusAddress = null;
function consumePending3DFocus() {
  const address = String(pending3DFocusAddress || '').toLowerCase();
  const zoom = pending3DFocusZoom;
  pending3DFocusAddress = null;
  pending3DFocusZoom = null;
  return address && Number.isFinite(zoom) ? { address, zoom } : null;
}
function applyPending3DFocus(syncMarkers = false) {
  const focus = consumePending3DFocus();
  if (!focus || !map3dReady || !map3dActive) return false;
  // The 3D popup needs a real DOM marker; rebuild the marker set before the
  // popup opens when activation is still in progress.
  if (syncMarkers) syncAll3DData();
  const a = findAircraftByAddress(focus.address);
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  openAircraftOnMap(focus.address, a, focus.zoom);
  return true;
}
function consume3DActivationZoom() {
  const zoom = Number.isFinite(pending3DFocusZoom)
    ? Math.max(2, Math.min(18, pending3DFocusZoom))
    : Math.max(2, Math.min(18, map.getZoom() + 1));
  pending3DFocusZoom = null;
  pending3DFocusAddress = null;
  return zoom;
}

// Jumping from an alert opens a centered popup, not a single-aircraft focus
// mode. Reuse an already selected track, zoom to the alerted aircraft, then
// open its popup.
// One persistent "last known" marker for the most recently selected alert.
let lastKnownAlertMarker2D = null;
let lastKnownAlert3DKey = 'alert:last';
let lastKnownAlert3DData = null;
let lastKnownAlertPopupHtml = '';

function clearLastKnownAlertVisuals() {
  if (lastKnownAlertMarker2D) {
    try { map.removeLayer(lastKnownAlertMarker2D); } catch (_) {}
    lastKnownAlertMarker2D = null;
  }
  const item = map3dDomMarkers.get(lastKnownAlert3DKey);
  if (item?.el) item.el.remove();
  map3dDomMarkers.delete(lastKnownAlert3DKey);
  s3dMarkerGeometryDirty = true;
  // Null the data so syncAll3DData's upsertLastKnownAlert3D cannot resurrect
  // the pin after a clear, and close any open alert popup.
  lastKnownAlert3DData = null;
  lastKnownAlertPopupHtml = '';
  for (const [k, st] of [...map3dDomPopupState.entries()]) {
    if (String(k).startsWith('alert:')) {
      try { if (st.popup?.isOpen()) st.popup.remove(); } catch (_) {}
      map3dDomPopupState.delete(k);
    }
  }
}

function upsertLastKnownAlert3D() {
  const a = lastKnownAlert3DData;
  if (!a || !map3dReady || !map3dActive || !map3d) return;
  const iconHtml = markerIcon(a).options.html;
  // popupData stays null on purpose: with it set, the click path would run the
  // default live-popup handler (and toggleSelection) on top of the alert
  // popup. The model type rides opts.s3dType instead — without it the render
  // loop resolves type 0 and the pin always rendered as the dart fallback.
  s3dUpsertDomMarker(lastKnownAlert3DKey, a.lat, a.lon, a.altitude, iconHtml, null, {
    selected: true,
    s3dType: getResolvedType(a),
    isWalkingMarker: walkingMarkerEligible(a),
    iconSig: `alert-last:${a.lat.toFixed(5)},${a.lon.toFixed(5)},${a.altitude ?? ''}`,
    onClick: () => openAlertPopup3D(lastKnownAlert3DKey, lastKnownAlertPopupHtml, lastKnownAlert3DData)
  });
}

function showLastKnownAlertMarker(a, html) {
  clearLastKnownAlertVisuals();
  lastKnownAlert3DData = a;
  lastKnownAlertPopupHtml = html;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  try {
    lastKnownAlertMarker2D = L.marker([a.lat, a.lon], {
      icon: markerIcon(a),
      zIndexOffset: 1200,
      keyboard: false
    }).addTo(map);
  } catch (_) {}
  upsertLastKnownAlert3D();
}

function openAlertPopup3D(popupKey, html, data) {
  if (!map3d || !html) return;
  for (const [otherKey, st] of map3dDomPopupState.entries()) {
    if (otherKey !== popupKey && st.popup?.isOpen()) st.popup.remove();
  }
  let st = map3dDomPopupState.get(popupKey) || { popup: null, detailsOpen: false, data: null };
  if (!st.popup) st.popup = s3dCreatePopupController(popupKey);
  st.data = data;
  st.popup.setHTML(html, html);
  st.popup.addTo(map3d);
  map3dDomPopupState.set(popupKey, st);
  requestAnimationFrame(() => {
    const el = st.popup.getElement();
    if (el) s3dPositionPopup(el);
  });
}

function alertAircraftForItem(item, key, altM, lastSeenMs) {
  let parsed = null;
  if (item.raw) {
    try { parsed = parseAprsLineCached(item.raw, lastSeenMs); } catch (_) {}
  }
  const live = findAircraftByAddress(key) || aircraft.find(x => x.address === key);
  const a = { ...(parsed || {}), ...(live || {}) };
  a.address = item.address || key;
  a.name = item.name || live?.name || parsed?.name || a.name;
  a.lat = item.lat;
  a.lon = item.lon;
  a.altitude = altM;
  a.receivedAtMs = lastSeenMs;
  a.aprsPacket = item.raw || parsed?.aprsPacket || live?.aprsPacket || '';
  a.status = item.status || parsed?.status || live?.status || '';
  // The alert packet is the authoritative type source. Spreading the live
  // aircraft after it could otherwise overwrite a resolved type (e.g. FANET
  // FNT7F -> paraglider) with an unresolved 0, producing a default marker.
  const parsedType = Number(parsed?.type);
  const liveType = Number(live?.type);
  a.type = parsedType > 0 ? parsedType : (liveType > 0 ? liveType : 0);
  if (!(Number(a.ddbAircraftType) > 0)) {
    a.ddbAircraftType = live?.ddbAircraftType ?? parsed?.ddbAircraftType ?? a.ddbAircraftType;
  }
  return a;
}

function jumpToAlertAddress(address) {
  const rawKey = String(address || '').toLowerCase();
  const key = canonicalAddress(rawKey);
  if (!key) return;
  if (markers.has(key)) {
    const liveA = findAircraftByAddress(key) || aircraft.find(x => x.address === key);
    if (liveA && Number.isFinite(liveA.lat) && Number.isFinite(liveA.lon)) {
      if (window.innerWidth <= 800) revealMapForListAction();
      map.setView([liveA.lat, liveA.lon], Math.max(map.getZoom(), ALERT_FOCUS_ZOOM), { animate: false });
    }
    if (!selectedTracks.has(key)) toggleSelection(key, false);
    clearLastKnownAlertVisuals();
    openAircraftOnMap(key, liveA);
    return;
  }
  const item = alerts24hHistory.get(key) || alerts24hHistory.get(rawKey);
  if (item && Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
    // Mobile: exit the list overlay so the map and the alert pin are visible.
    // The old scrollIntoView was a no-op while list-mode covered the map.
    revealMapForListAction();
    // Select like the live branch so the unselect/cancel controls appear;
    // without this the pin+popup looked selected with no way to cancel.
    if (!selectedTracks.has(key)) toggleSelection(key, false);
    const nowMs = serverNow();
    const lastSeenMs = item.latestTsMs || item.tsMs;
    const lastSeenAge = fmtAge(Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000)));
    const exactTime = formatClockAtZone(lastSeenMs);
    const lastSeenClock = lastSeenClockText(lastSeenMs, item.lat, item.lon, exactTime);
    const outcome = describeAlertOutcome(item, nowMs);
    const lastStatus = item.lastStatus || item.status;
    const liveA = aircraft.find(x => x.address === key);
    let altM = Number.isFinite(item.alt) ? item.alt : liveA?.altitude;
    if (altM == null && item.raw) {
      const altMatch = item.raw.match(/\/A=(-?\d{6})/);
      if (altMatch) altM = Math.round(parseInt(altMatch[1], 10) * 0.3048);
    }
    if (altM == null) {
      const lastAlt = lastAltCache.get(key);
      if (lastAlt) {
        const d = distMeters(lastAlt.lat, lastAlt.lon, item.lat, item.lon);
        if (d <= 20) altM = lastAlt.alt;
      }
    }
    const latStr = item.lat.toFixed(6), lonStr = item.lon.toFixed(6);
    const mapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(latStr + ',' + lonStr)}`;
    const posText = altM != null ? `${latStr},${lonStr},${fmtAltCompact(altM)}` : `${latStr},${lonStr}`;
    const shareUrl = `${location.href.replace(/#.*/, '')}#${item.lat.toFixed(4)},${item.lon.toFixed(4)},${Math.max(map.getZoom(), ALERT_FOCUS_ZOOM)},${encodeURIComponent(item.address)},${getCurrentViewToken()}`;
    const updateStatus = outcome || (item.alertStillOn ? 'Alert still on' : (item.normalAfter ? 'Normal after alert' : ''));
    const inferredStatus = typeof getInferredStatus === 'function' ? getInferredStatus(liveA || { lat: item.lat, lon: item.lon, altitude: altM, speed: 0, climb: 0, aprsPacket: item.raw || '' }) : '';
    const sarTxt = [
      `SAR Info: ${item.name}`,
      `Status: ${item.status || 'Unknown'}`,
      updateStatus ? `Update status: ${updateStatus}` : null,
      inferredStatus ? `Inferred status: ${inferredStatus}` : null,
      `Coords: ${latStr}, ${lonStr}`,
      `Alt: ${altM != null ? fmtAlt(altM) : 'N/A'}`,
      `Last heard: ${lastSeenAge}`,
      `Map: ${mapsUrl}`,
      `Tracker: ${shareUrl}`
    ].filter(Boolean).join('\n');
    const alertA = alertAircraftForItem(item, key, altM, lastSeenMs);
    const alertHtml = `
        <div class="popup-title">${esc(item.name)}</div>
        <div class="popup-actions">
          <button type="button" data-act="alert-sar" data-sar="${esc(sarTxt)}">📋 SAR</button>
        </div>
        <div class="popup-grid">
          <div class="popup-value"><span>Alert</span><br><b style="color:var(--red)">${esc(item.status)}</b></div>
          <div class="popup-value"><span>Type</span><br><b>${esc(typeName(alertA))}</b></div>
          <div class="popup-value"><span>Last status</span><br><b>${esc(lastStatus)}</b></div>
          <div class="popup-value popup-full popup-last-seen"><span>Last seen</span><b>${esc(`${lastSeenClock} (${lastSeenAge})`)}</b></div>
          ${outcome ? `<div class="popup-value popup-full"><span>State</span><br><b style="color:var(--yellow)">${esc(outcome)}</b></div>` : ''}
          <div class="popup-value popup-full"><span>Position</span><br><a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;text-decoration:underline">${esc(posText)}</a></div>
        </div>
        ${item.raw ? `<div class="popup-raw">${esc(item.raw)}</div>` : ''}
      `;
    showLastKnownAlertMarker(alertA, alertHtml);
    if (map3dReady && map3dActive) {
      // 3D: move the camera to the last known location and open the custom 3D
      // popup. A Leaflet popup would be attached to the hidden 2D map and never
      // visible.
      openAircraftOnMap(key, alertA, ALERT_FOCUS_ZOOM, false);
      openAlertPopup3D(`alert:${key}`, alertHtml, alertA);
    } else {
      map.setView([item.lat, item.lon], Math.max(map.getZoom(), ALERT_FOCUS_ZOOM));
      // Defer until after the view move so Leaflet doesn't close/auto-pan it.
      requestAnimationFrame(() => {
        L.popup({ ...POPUP_OPTIONS, maxWidth: 360 })
          .setLatLng([item.lat, item.lon])
          .setContent(alertHtml)
          .openOn(map);
      });
    }
  }
}

function focusListRow(address) {
  if (!address) return;
  const row = $(`aircraftList`)?.querySelector(`.aircraft[data-key="${CSS.escape(address)}"]`);
  if (row) row.focus({ preventScroll: true });
}

function showSearchResultPopup(a, center = null, zoom = null) {
  if (typeof replayActive !== 'undefined' && replayActive) return;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  map.setView(center || [a.lat, a.lon], zoom ?? Math.max(map.getZoom(), 12));
  const m = ensureSearchResultMarker(a);
  if (m) requestAnimationFrame(() => m.openPopup());
}

// Open a centered popup for a one-off map action (alert jump, hash link). It
// does not create a selected-aircraft focus mode; track and HUD state stay in
// selectedTracks so several aircraft can have them at once.
function openAircraftOnMap(address, fallbackAircraft = null, zoom3DOverride = null, openPopup = true) {
  if (typeof replayActive !== 'undefined' && replayActive) return false;
  address = canonicalAddress(address);
  if (!address) return false;
  if (followedAddress && followedAddress !== address) {
    // Stop live follow so it cannot fight this popup's camera move.
    toggleFollow(followedAddress, { noFocus: true });
  }
  const a = findAircraftByAddress(address) || fallbackAircraft;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  const m = markers.get(address);
  const use3D = map3dReady && map3dActive;
  const key3D = `live:${address}`;
  const has3DMarker = use3D && map3dDomMarkers.has(key3D);
  const ground = L.latLng(a.lat, a.lon);
  const centerAndOpen = () => {
    let dest = ground;
    if (use3D) {
      // Use the requested 3D focus zoom, or follow the 2D zoom +1 by default,
      // before computing the altitude correction and centering on the rendered
      // aircraft rather than its ground shadow.
      let zoom3D = Number.isFinite(zoom3DOverride)
        ? Math.max(2, Math.min(18, zoom3DOverride))
        : Math.max(2, Math.min(18, map.getZoom() + 1));
      // Focus exits the globe (user decision, Dec 2026): the WebGL marker
      // layer never renders in globe projection, so a focus that stays under
      // the globe threshold would leave the aircraft halo+name only, with
      // the 3D model appearing on the next zoom change. Raise such framing
      // zooms to the standard focus zoom so the view lands in terrain 3D.
      if (autoGlobeActive && zoom3D < GLOBE_BLEND_MERCATOR_ZOOM) {
        zoom3D = Math.max(zoom3D, SELECT_FOCUS_ZOOM_3D);
      }
      if (Number.isFinite(zoom3DOverride)) pending3DFocusZoom = null;
      if (Number.isFinite(zoom3DOverride)) pending3DFocusAddress = null;
      const before = map3d.getCenter();
      // The zoom-only jump is a separate moveend; tag it so it does not look
      // like user input before the final centred camera lands.
      arm3DCameraStop(before.lng, before.lat, zoom3D);
      map3d.jumpTo({ zoom: zoom3D });
      dest = s3dCameraCenterForPoint(a.lon, a.lat, a.altitude) || ground;
      const course = Number(a.course ?? a.track);
      const camOpts = { center: [dest.lng, dest.lat] };
      if (Number.isFinite(course)) {
        const normCourse = ((course % 360) + 360) % 360;
        const backBearing = (normCourse + 180) % 360;
        const backM = 350;
        const dLat = (backM / 111320) * Math.cos(backBearing * Math.PI / 180);
        const dLng = (backM / (111320 * Math.max(0.2, Math.cos(dest.lat * Math.PI / 180)))) * Math.sin(backBearing * Math.PI / 180);
        dest = L.latLng(dest.lat + dLat, s3dWrapLon(dest.lng + dLng));
        camOpts.center = [dest.lng, dest.lat];
        camOpts.bearing = normCourse;
      }
      armLeafletCameraStop(dest.lat, dest.lng, map.getZoom());
      arm3DCameraStop(dest.lng, dest.lat, zoom3D);
      map.setView(dest, map.getZoom(), { animate: false });
      map3d.jumpTo(camOpts);
    } else {
      map.setView(ground, map.getZoom(), { animate: false });
    }
    if (!openPopup) return;
    if (use3D) {
      // 3D popups are centered by s3dPositionPopup(), so open the custom popup
      // directly instead of a Leaflet popup on the hidden 2D map. Do this even
      // without a DOM marker: a stale wind-aloft station (or a 24h search hit)
      // has no live 3D marker, but its popup can still be shown and positioned.
      if (has3DMarker) {
        const leafletMarker = m || searchResultMarkers.get(address);
        if (leafletMarker?.isPopupOpen?.()) map.closePopup(leafletMarker.getPopup());
      }
      s3dOpenPopupForKey(key3D, a);
    } else if (m) {
      m.openPopup();
    } else {
      showSearchResultPopup(a);
    }
    if (use3D) {
      // Keep the custom popup centred through camera and marker-set changes.
      const centerPopup = () => requestAnimationFrame(() => {
        const st = map3dDomPopupState.get(key3D);
        const popupEl = st?.popup?.getElement?.();
        if (popupEl?.isConnected) s3dPositionPopup(popupEl);
        else {
          const popupMarker = markers.get(address) || searchResultMarkers.get(address);
          if (popupMarker?.isPopupOpen?.()) centerPopupInView(popupMarker);
        }
      });
      let frames = 12;
      const settlePopup = () => {
        if (frames-- <= 0) return;
        centerPopup();
        requestAnimationFrame(settlePopup);
      };
      settlePopup();
      map.once('moveend', centerPopup);
      map3d.once('moveend', centerPopup);
    }
  };
  // 3D markers are DOM overlays independent of Leaflet clustering, so there is
  // no need to uncluster the hidden 2D marker before opening the 3D popup.
  if (m && clusterGroup.hasLayer(m) && !has3DMarker) clusterGroup.zoomToShowLayer(m, centerAndOpen);
  else centerAndOpen();
  return true;
}

// Selecting an aircraft from the list should bring its marker into view and
// show the popup. Track/HUD state stays in selectedTracks, so other selected
// aircraft keep their tracks and HUDs; this is not a single focus mode.
function focusSelectedAircraftOnMap(address, fallbackAircraft = null, openPopup = true) {
  if (!address || replayActive || measureMode) return false;
  const a = findAircraftByAddress(address) || fallbackAircraft;
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  map.setView([a.lat, a.lon], Math.max(map.getZoom(), SELECT_FOCUS_ZOOM), { animate: false });
  // If 3D is not active/ready yet, remember both the aircraft and zoom so 3D
  // activation can restore the popup and altitude-corrected camera itself.
  pending3DFocusZoom = SELECT_FOCUS_ZOOM_3D;
  pending3DFocusAddress = openPopup ? (String(address || '').toLowerCase() || null) : null;
  // Center the popup itself (not the map) for the active selection.
  openAircraftOnMap(address, a, SELECT_FOCUS_ZOOM_3D, openPopup);
  return true;
}

// Keep the live competition top 3 selected with the full track/HUD treatment.
// Only addresses this function selected are removed on the way down; a manual
// selection is left alone even when it falls out of the top 3.
function syncAutoTracks(addresses) {
  const task = activeTask();
  if (replayActive || !task) { autoSelectedTracks.clear(); lastCompTrackKey = ''; return; }
  // A newly loaded task expands existing selected competition tracks from its
  // start, while new top-3 selections get the full track via loadTrack().
  // activeTask() returns the task body, which has no id — key on its own
  // identity so a newly loaded task expands tracks already selected by the URL.
  const taskKey = [task.name, task.sssEpochMs, task.scoringKm].join('|');
  if (taskKey && taskKey !== lastCompTrackKey) {
    lastCompTrackKey = taskKey;
    for (const addr of selectedTracks.keys()) loadTrack(addr);
  }
  const desired = new Set((addresses || []).map(addr => findAircraftByAddress(addr)?.address || canonicalAddress(addr)).filter(Boolean));
  autoSelectionInProgress = true;
  try {
    for (const addr of [...autoSelectedTracks]) {
      if (desired.has(addr)) continue;
      autoSelectedTracks.delete(addr);
      if (selectedTracks.has(addr)) toggleSelection(addr, false);
    }
    for (const addr of desired) {
      if (selectedTracks.has(addr)) continue;
      autoSelectedTracks.add(addr);
      toggleSelection(addr, false);
    }
  } finally {
    autoSelectionInProgress = false;
  }
}

function toggleSelection(address, openOnMap = false, fallbackAircraft = null) {
  const inputKey = canonicalAddress(address);
  if (!inputKey) return;
  address = inputKey;
  // Flymaster/comp callers pass fly<group>_<sn>x keys while live aircraft
  // are addressed by CRC hex: resolve so selectedTracks keys match a.address.
  const resolvedAddr = findAircraftByAddress(address)?.address;
  if (resolvedAddr) address = resolvedAddr;
  // Merge any legacy fly-keyed entry into the resolved hex key: mixed-key
  // entries from before fly->hex resolution made toggling appear stuck
  // (one key flipped while the other stayed selected).
  if (address !== inputKey && selectedTracks.has(inputKey)) {
    if (selectedTracks.has(address)) removeTrack(inputKey);
    else { selectedTracks.set(address, selectedTracks.get(inputKey)); selectedTracks.delete(inputKey); }
    if (autoSelectedTracks.has(inputKey)) { autoSelectedTracks.delete(inputKey); autoSelectedTracks.add(address); }
  }
  if (!autoSelectionInProgress) autoSelectedTracks.delete(address);
  const target = findAircraftByAddress(address);
  // A searched aircraft gets one render free of the type preference filters.
  if (target?.search24h) oneTimeSearchBypass.add(address);
  // Selection is a pure track toggle. Every selected aircraft gets a track
  // and HUD; there is no single focus mode to switch on or off.
  if (selectedTracks.has(address)) {
    removeTrack(address);
  } else {
    // A stored custom colour applies to manual selections; auto top-3 picks
    // stay on the random palette so the group stays distinguishable.
    const saved = autoSelectionInProgress ? null : customAircraftColors.get(address);
    selectedTracks.set(address, { color: saved || pickTrackColor(), layer: null, points: [], reqId: 0 });
    activeTrackAddress = address;
    updateUrlHash();
    syncClearTracksButton();
    loadTrack(address);
    if (openOnMap) {
      if (window.innerWidth <= 800) revealMapForListAction();
      requestAnimationFrame(() => focusSelectedAircraftOnMap(address, fallbackAircraft));
    }
  }
  updateListHint();
  if (replayActive) sync3DReplayPoints();
  render();
  requestAnimationFrame(() => focusListRow(address));
}

// The measurement tool (state, 2D/3D markers, readout) lives in measure.js.
initMeasure({
  map: () => map,
  map3d: () => map3d,
  map3dActive: () => map3dActive,
  s3dViewportSize,
  s3dProjectGroundPoint,
  s3dUnproject3DPoint,
  s3dQueryTerrainElevation,
  fmtAltValue,
  fmtDistanceKm,
  bringToFront,
  markers: () => markers,
  searchResultMarkers: () => searchResultMarkers,
});

function applyProfilePosition() {
  const panel = $('profilePanel');
  const wrap = $('mapWrap');
  if (!panel || !wrap || !profilePos) return;
  const maxTop = Math.max(4, wrap.clientHeight - panel.offsetHeight - 4);
  profilePos.top = Math.min(maxTop, Math.max(4, Number(profilePos.top) || 4));
  panel.style.top = `${profilePos.top}px`;
  panel.style.bottom = 'auto';
}

// Live topographic profile: a terrain transect across the current viewport
// through its centre, perpendicular to the viewing direction so chart-left is
// always screen-left (west→east in 2D/north-up; rotated by the 3D camera
// bearing otherwise), with every in-view aircraft plotted at its raw (MSL)
// altitude. Dem heights come from the cached Terrarium tiles.
function renderProfile(force = false) {
  const panel = $('profilePanel');
  if (!panel) return;
  const enabled = profileOn && !autoGlobeActive && !!currentBounds();
  syncProfileLauncher(enabled && profileCollapsed);
  if (!enabled || profileCollapsed) { panel.hidden = true; profileSig = ''; return; }
  panel.hidden = false;
  const body = $('profileBody');
  const caret = $('profileToggle');
  if (caret) {
    if (!caret.innerHTML.trim()) caret.innerHTML = PANEL_CHEVRON_ICON;
    caret.setAttribute('aria-expanded', 'true');
  }
  $('profilePanel')?.classList.remove('collapsed');
  if (profilePos) applyProfilePosition();
  body.hidden = false;

  const b = currentBounds();
  const center = b.getCenter();
  const centerLat = center.lat, centerLon = center.lng;
  const widthKm = haversineKm(centerLat, b.getWest(), centerLat, b.getEast());
  // 2D is north-up (bearing 0 → west→east, unchanged). In 3D the Leaflet
  // mirror centre/zoom track the MapLibre centre, so rotating the same-width
  // transect by the camera bearing puts its ends on the screen-left/right
  // ground line through the centre (e.g. looking east: north on the left).
  let bearingDeg = 0;
  if (map3dActive && map3d) {
    try { bearingDeg = (((Number(map3d.getBearing?.()) || 0) % 360) + 360) % 360; } catch (_) {}
  }
  const profileEnds = profileScreenEndpoints(centerLat, centerLon, widthKm, bearingDeg);
  const transect = profileEnds.length === 2
    ? profileTransect(profileEnds[0], profileEnds[1], PROFILE_SAMPLES)
    : [];
  if (transect.length < 2) { panel.hidden = true; return; }
  // Corridor pre-filter box for the (possibly rotated) transect; the lateral
  // corridor check below is the real gate. Longitude check is skipped when
  // the box wraps the antimeridian.
  const corrLatDeg = PROFILE_CORRIDOR_KM / 110.574;
  const corrLonDeg = PROFILE_CORRIDOR_KM / (111.320 * Math.max(0.01, Math.cos(centerLat * Math.PI / 180)));
  const tFirst = transect[0], tLast = transect[transect.length - 1];
  const boxMinLat = Math.min(tFirst.lat, tLast.lat) - corrLatDeg;
  const boxMaxLat = Math.max(tFirst.lat, tLast.lat) + corrLatDeg;
  const boxMinLon = Math.min(tFirst.lon, tLast.lon) - corrLonDeg;
  const boxMaxLon = Math.max(tFirst.lon, tLast.lon) + corrLonDeg;
  const boxLonWraps = (boxMaxLon - boxMinLon) > 180;
  const terrain = transect.map(p => aglGroundElevation(p.lon, p.lat));
  const terrainReady = terrain.filter(v => Number.isFinite(v)).length >= 2;

  const plotted = [];
  // Replay plots the field at the current replay moment (G.replayPoints is
  // interpolated every frame); live plots the aircraft array.
  const source = replayActive
    ? (replayPoints || []).map(p => {
        const igcTrack = (replaySource === 'igc') ? igcTracks.get(p.id) : null;
        const selAddr = canonicalAddress(String(p.id).toLowerCase());
        const color = igcTrack ? igcTrack.color : (aircraftColorOverride(selAddr) || selectedTracks.get(selAddr)?.color || replayColorFor(p.id));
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
    : aircraft;
  for (const a of source) {
    if (!a || a.type === 15 || !Number.isFinite(a.lat) || !Number.isFinite(a.lon) || !Number.isFinite(a.altitude)) continue;
    if (a.lat < boxMinLat || a.lat > boxMaxLat) continue;
    if (!boxLonWraps && (a.lon < boxMinLon || a.lon > boxMaxLon)) continue;
    const pr = profileProject(a.lat, a.lon, transect);
    if (!pr || pr.lateralKm > PROFILE_CORRIDOR_KM) continue;
    const ground = aglGroundElevation(a.lon, a.lat);
    plotted.push({ a, f: pr.f, alt: a.altitude, agl: Number.isFinite(ground) ? a.altitude - ground : null, color: replayActive ? (a.color || typeStripeColor(a)) : typeStripeColor(a) });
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
  const { min, max, span } = profileExtents(terrain, altitudes);
  const yOf = alt => top + (1 - (alt - min) / span) * (H - top - bottom);
  const xOf = f => f * W;
  // Commit the clamped datum altitude only once real extents exist (terrain
  // loaded or aircraft plotted); pre-DEM renders use the provisional default
  // extents (0..1000) whose midpoint must not poison the session state.
  const haveRealExtents = terrainReady || altitudes.length > 0;
  if (haveRealExtents) profileAltLineM = profileClampAltLine(profileAltLineM, { min, max, span });
  const altLineAlt = haveRealExtents ? profileAltLineM : (Number.isFinite(profileAltLineM) ? profileAltLineM : min + span / 2);
  const totalKmAll = transect[transect.length - 1].km || 0;
  profileDatumKm = profileClampDatumKm(profileDatumKm, totalKmAll);
  profileGeom = { min, max, span, top, bottom, H, W, totalKm: totalKmAll, terrain, transect };
  const altLineY = profileYAtAlt(altLineAlt, profileGeom, top, bottom, H);

  // Signature: rebuild only when the view, size, plotted set or datum line changes.
  const sig = [W, H, tFirst.lat.toFixed(3), tFirst.lon.toFixed(3), tLast.lat.toFixed(3), tLast.lon.toFixed(3), bearingDeg.toFixed(1), terrainReady, Math.round(altLineAlt), Math.round(profileDatumKm * 100),
    plotted.map(p => {
      const track = selectedTracks.get(p.a.address) || selectedTracks.get(canonicalAddress(String(p.a.address).toLowerCase()));
      return `${p.a.address}:${p.alt.toFixed(0)}:${p.color || ''}:${track?.color || ''}`;
    }).join('|')].join('~');
  if (!force && sig === profileSig) return;
  profileSig = sig;

  let terrainPath = '';
  if (terrainReady) {
    const pts = [];
    for (let i = 0; i < transect.length; i++) {
      if (!Number.isFinite(terrain[i])) continue;
      pts.push(`${xOf(transect[i].km / (transect[transect.length - 1].km || 1)).toFixed(1)},${yOf(terrain[i]).toFixed(1)}`);
    }
    if (pts.length >= 2) terrainPath = `<polygon points="0,${H - bottom} ${pts.join(' ')} ${W},${H - bottom}" fill="${THEME.line}" opacity="0.35"/><polyline points="${pts.join(' ')}" fill="none" stroke="${THEME.muted}" stroke-width="1.5"/>`;
  }

  let dots = '';
  const dotObstacles = [];
  for (const p of plotted) {
    const color = p.color || typeStripeColor(p.a);
    const xx = xOf(p.f).toFixed(1), yy = yOf(p.alt).toFixed(1);
    const agl = p.agl != null ? ` AGL ${fmtAltCompact(p.agl)}` : '';
    const track = selectedTracks.get(p.a.address) || selectedTracks.get(canonicalAddress(String(p.a.address).toLowerCase()));
    const selected = !!track;
    dotObstacles.push({ x: Number(xx), y: Number(yy), r: selected ? 10 : 7 });
    const haloColor = selected ? s3dResolveColor(track.color || color, color) : color;
    dots += `<g class="profile-dot${selected ? ' selected' : ''}" data-addr="${esc(p.a.address)}" tabindex="0" role="button" ` +
      `title="${esc(displayName(p.a) || p.a.address)} · ${esc(fmtAlt(p.alt))}${esc(agl)}">` +
      (selected ? `<circle class="profile-halo" cx="${xx}" cy="${yy}" r="9" fill="none" stroke="${esc(haloColor)}" stroke-width="2" opacity="0.85"/>` : '') +
      `<circle cx="${xx}" cy="${yy}" r="5" fill="${color}" stroke="${THEME.bg}" stroke-width="1.5"/>` +
      `<circle cx="${xx}" cy="${yy}" r="11" fill="transparent"/></g>`;
  }

  if (profileGeom) profileGeom.dots = dotObstacles;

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
      altTicks += `<circle cx="${xOf(km / totalKmT).toFixed(1)}" cy="0" r="2.6" fill="${THEME.accent}" stroke="${THEME.bg}" stroke-width="1" pointer-events="none"/>`;
    }
  }
  const altLineLabel = fmtAltNoCommas(altLineAlt);
  const altLineHtml = altLineY == null ? '' :
    `<g class="profile-altline" data-altline transform="translate(0 ${altLineY.toFixed(1)})" tabindex="0" role="slider" aria-label="Altitude line" aria-valuemin="${Math.round(min)}" aria-valuemax="${Math.round(max)}" aria-valuenow="${Math.round(altLineAlt)}" aria-valuetext="${esc(altLineLabel)}">`
    + `<line class="profile-altline-hit" x1="0" x2="${W}" y1="0" y2="0" stroke="transparent" stroke-width="18"/>`
    + `<line x1="0" x2="${W}" y1="0" y2="0" stroke="${THEME.accent}" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.85" pointer-events="none"/>`
    + altTicks
    + `<circle cx="4" cy="0" r="3.5" fill="${THEME.accent}" pointer-events="none"/><circle cx="${W - 4}" cy="0" r="3.5" fill="${THEME.accent}" pointer-events="none"/>`
    + `</g>`;

  // Vertical datum line: from the datum altitude down/up to the terrain at
  // profileDatumKm (signed km from the transect centre). One combined
  // readout pill ("ALT, AGL: X, DIST", no thousands commas) auto-placed in
  // the nearest spot clear of aircraft dots (profileDatumReadoutPos;
  // top-left fallback). Rendered after the horizontal line so it wins grabs
  // at the crossing; dragging updates transforms/labels directly.
  let datumVHtml = '';
  const terrAtDatum = profileTerrainAt(transect, terrain, profileDatumKm);
  if (terrainReady && altLineY != null && terrAtDatum != null && totalKmAll > 0) {
    const datumX = xOf(0.5 + profileDatumKm / totalKmAll);
    const terrY = yOf(terrAtDatum);
    const distLabel = fmtDatumDistKm(profileDatumKm);
    const segTop = Math.min(altLineY, terrY).toFixed(1), segBot = Math.max(altLineY, terrY).toFixed(1);
    const readoutText = `${fmtAltNoCommas(altLineAlt)}, AGL: ${fmtAltNoCommas(altLineAlt - terrAtDatum)}, ${distLabel}`;
    const readoutW = Math.ceil(profileReadoutTextWidth(readoutText)) + 12;
    const rPos = profileDatumReadoutPos(readoutW, 13, datumX, altLineY, (altLineY + terrY) / 2, W, H, top, dotObstacles);
    datumVHtml = `<g class="profile-datumv" data-datumv transform="translate(${datumX.toFixed(1)} 0)" tabindex="0" role="slider" aria-label="Distance from profile centre" aria-valuemin="${Math.round(-totalKmAll / 2 * 100)}" aria-valuemax="${Math.round(totalKmAll / 2 * 100)}" aria-valuenow="${Math.round(profileDatumKm * 100)}" aria-valuetext="${esc(distLabel)}, ${esc(fmtAltNoCommas(altLineAlt - terrAtDatum))} AGL">`
      + `<line class="profile-datumv-hit" x1="0" x2="0" y1="${segTop}" y2="${segBot}" stroke="transparent" stroke-width="16"/>`
      + `<line class="profile-datumv-seg" x1="0" x2="0" y1="${altLineY.toFixed(1)}" y2="${terrY.toFixed(1)}" stroke="${THEME.accent}" stroke-width="1.5" stroke-dasharray="5 4" opacity="0.85" pointer-events="none"/>`
      + `<circle cx="0" cy="${altLineY.toFixed(1)}" r="4" fill="${THEME.bg}" stroke="${THEME.accent}" stroke-width="2" pointer-events="none"/>`
      + `</g>`
      + `<g class="profile-datumv-readout" transform="translate(${rPos.x.toFixed(1)} ${rPos.y.toFixed(1)})" pointer-events="none"><rect class="profile-datumv-readoutbg" x="0" y="0" width="${readoutW}" height="13" rx="6.5" fill="${THEME.bg}" fill-opacity="0.88" stroke="${THEME.accent}" stroke-width="1"/><text class="profile-datumv-readoutval" x="6" y="10" fill="${THEME.accent}" font-size="10" font-weight="700">${esc(readoutText)}</text></g>`;
  }
  // First appearance since the panel opened (terrain can load after the
  // idle timer would already have hidden it): show it and start the timer.
  if (datumVHtml && !profileDatumSeen) { profileDatumSeen = true; noteProfileDatumInteraction(); }

  const labels = `<text x="4" y="${top + 8}" fill="${THEME.muted}" font-size="10">${esc(fmtAltNoCommas(max))}</text>` +
    `<text x="4" y="${H - 3}" fill="${THEME.muted}" font-size="10">${esc(fmtAltNoCommas(min))}</text>` +
    // Centre notch (the vertical datum's zero): a tall accent tick through
    // the bottom axis with a matching top tick and a "0" label, so the
    // transect centre is unmistakable at a glance (was a 4px muted tick).
    `<line x1="${W / 2}" x2="${W / 2}" y1="1" y2="8" stroke="${THEME.accent}" stroke-width="2.5" opacity="0.95"/>` +
    `<line x1="${W / 2}" x2="${W / 2}" y1="${H - 14}" y2="${H - 1}" stroke="${THEME.accent}" stroke-width="2.5" opacity="0.95"/>` +
    `<text x="${W / 2}" y="${H - 17}" fill="${THEME.accent}" font-size="10" font-weight="700" text-anchor="middle" stroke="${THEME.bg}" stroke-width="3" paint-order="stroke">0</text>` +
    `<text x="${W - 4}" y="${H - 3}" fill="${THEME.muted}" font-size="9" text-anchor="end">${esc(fmtDistanceKm(transect[transect.length - 1].km || 0))}</text>`;
  const html = terrainReady
    ? `<svg class="profile-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Terrain profile with aircraft altitudes" role="img">${terrainPath}${altLineHtml}${datumVHtml}${dots}${labels}</svg>`
    : `<div class="profile-loading">Loading terrain…</div>`;
  if (body.innerHTML !== html) body.innerHTML = html;
}

function fmtAltNoCommas(v) {
  return fmtAlt(v).replace(/,/g, '');
}
function fmtDatumDistKm(km) {
  // Free-moving datum: distance resolves to 0.01 km (10 m) so any dragged
  // position is readable, unlike the 1-decimal km used for axis totals.
  const sign = km > 0.004 ? '+' : km < -0.004 ? '−' : '';
  if (useImperialDistanceUnits()) return `${sign}${(Math.abs(km) * 0.621371).toFixed(2)} mi`;
  return `${sign}${Math.abs(km).toFixed(2)} km`;
}
// Exact width of the datum readout text, so the pill hugs its content (the
// old 6.4px-per-char estimate left a visible tail on most strings). Same font
// as the SVG text: 10px, weight 700.
let profileReadoutMeasureCtx = null;
function profileReadoutTextWidth(text) {
  try {
    profileReadoutMeasureCtx = profileReadoutMeasureCtx || document.createElement('canvas').getContext('2d');
    profileReadoutMeasureCtx.font = '700 10px system-ui, sans-serif';
    return profileReadoutMeasureCtx.measureText(text).width;
  } catch (_) { return text.length * 6.4; }
}
// The profile measuring aids (vertical datum line + its readout, horizontal
// altitude line) appear on interaction and clear out of the way after
// PROFILE_DATUM_IDLE_HIDE_MS of inactivity so the chart stays clean. A class
// on the panel hides them without a re-render; any interaction brings them
// back (a click on the plot also re-places both).
function noteProfileDatumInteraction() {
  const panel = $('profilePanel');
  if (panel) panel.classList.remove('datum-idle');
  if (profileDatumHideTimer) clearTimeout(profileDatumHideTimer);
  profileDatumHideTimer = setTimeout(() => {
    profileDatumHideTimer = null;
    // A held (stationary) pointer refreshes nothing, so never hide mid-drag.
    if (profileDatumVDrag || profileAltLineDrag) { noteProfileDatumInteraction(); return; }
    $('profilePanel')?.classList.add('datum-idle');
  }, PROFILE_DATUM_IDLE_HIDE_MS);
}
// Datum-line interaction: delegated on #profileBody (survives SVG rebuilds).
// During a drag only the group's transform/label move (no re-render); the
// commit on pointerup/keyboard re-renders once via the signature.
{
  const profileBodyEl = $('profileBody');
  const altFromClientY = (clientY) => {
    const svg = profileBodyEl?.querySelector('svg.profile-svg');
    const g = profileGeom;
    if (!svg || !g) return null;
    const r = svg.getBoundingClientRect();
    if (!(r.height > 0)) return null;
    const alt = profileAltAtY((clientY - r.top) * (g.H / r.height), g, g.top, g.bottom, g.H);
    return alt == null ? null : Math.round(profileClampAltLine(alt, g) / 10) * 10;
  };
  const paintDatumReadout = () => {
    const el = profileBodyEl?.querySelector('.profile-datumv-readout');
    const g = profileGeom;
    if (!el || !g || !(g.totalKm > 0)) return;
    const datumAlt = Number.isFinite(profileAltLineM) ? profileAltLineM : profileClampAltLine(null, g);
    const terrAlt = profileTerrainAt(g.transect, g.terrain, profileDatumKm);
    const parts = [fmtAltNoCommas(datumAlt)];
    if (terrAlt != null) parts.push(`AGL: ${fmtAltNoCommas(datumAlt - terrAlt)}`);
    parts.push(fmtDatumDistKm(profileDatumKm));
    const text = parts.join(', ');
    const datumX = (0.5 + profileDatumKm / g.totalKm) * g.W;
    const altY = profileYAtAlt(datumAlt, g, g.top, g.bottom, g.H);
    const terrY = terrAlt != null ? profileYAtAlt(terrAlt, g, g.top, g.bottom, g.H) : altY;
    if (altY == null) return;
    const pillW = Math.ceil(profileReadoutTextWidth(text)) + 12;
    const pos = profileDatumReadoutPos(pillW, 13, datumX, altY, (altY + terrY) / 2, g.W, g.H, g.top, g.dots);
    el.setAttribute('transform', `translate(${pos.x.toFixed(1)} ${pos.y.toFixed(1)})`);
    const bg = el.querySelector('.profile-datumv-readoutbg');
    if (bg) bg.setAttribute('width', String(pillW));
    const val = el.querySelector('.profile-datumv-readoutval');
    if (val) val.textContent = text;
  };
  const paintAltLine = (alt) => {
    const gEl = profileBodyEl?.querySelector('.profile-altline');
    const g = profileGeom;
    if (!gEl || !g) return;
    const y = profileYAtAlt(alt, g, g.top, g.bottom, g.H);
    if (y == null) return;
    gEl.setAttribute('transform', `translate(0 ${y.toFixed(1)})`);
    gEl.setAttribute('aria-valuenow', String(Math.round(alt)));
    gEl.setAttribute('aria-valuetext', fmtAlt(alt));
    paintDatumReadout();
  };
  const datumKmFromClientX = (clientX) => {
    const svg = profileBodyEl?.querySelector('svg.profile-svg');
    const g = profileGeom;
    if (!svg || !g || !(g.totalKm > 0)) return null;
    const r = svg.getBoundingClientRect();
    if (!(r.width > 0)) return null;
    const f = ((clientX - r.left) * (g.W / r.width)) / g.W;
    return profileClampDatumKm((f - 0.5) * g.totalKm, g.totalKm);
  };
  const paintDatumV = (km) => {
    const gEl = profileBodyEl?.querySelector('.profile-datumv');
    const g = profileGeom;
    if (!gEl || !g || !(g.totalKm > 0)) return;
    const datumX = (0.5 + km / g.totalKm) * g.W;
    gEl.setAttribute('transform', `translate(${datumX.toFixed(1)} 0)`);
    const datumAlt = Number.isFinite(profileAltLineM) ? profileAltLineM : profileClampAltLine(null, g);
    const altY = profileYAtAlt(datumAlt, g, g.top, g.bottom, g.H);
    const terrAlt = profileTerrainAt(g.transect, g.terrain, km);
    const seg = gEl.querySelector('.profile-datumv-seg');
    const hit = gEl.querySelector('.profile-datumv-hit');
    if (terrAlt == null || altY == null) {
      if (seg) seg.setAttribute('opacity', '0');
      if (hit) { hit.setAttribute('y1', '0'); hit.setAttribute('y2', '0'); }
    } else {
      const terrY = profileYAtAlt(terrAlt, g, g.top, g.bottom, g.H);
      if (seg) { seg.setAttribute('opacity', '0.85'); seg.setAttribute('y1', altY.toFixed(1)); seg.setAttribute('y2', terrY.toFixed(1)); }
      if (hit) { hit.setAttribute('y1', Math.min(altY, terrY).toFixed(1)); hit.setAttribute('y2', Math.max(altY, terrY).toFixed(1)); }
      gEl.setAttribute('aria-valuetext', `${fmtDatumDistKm(km)}, ${fmtAltNoCommas(datumAlt - terrAlt)} AGL`);
    }
    gEl.setAttribute('aria-valuenow', String(Math.round(km * 100)));
    paintDatumReadout();
  };
  const onDatumPointerMove = (e) => {
    if (!profileDatumVDrag) return;
    noteProfileDatumInteraction();
    const km = datumKmFromClientX(e.clientX);
    if (km == null) return;
    profileDatumKm = km;
    paintDatumV(km);
  };
  const onDatumPointerUp = () => {
    if (!profileDatumVDrag) return;
    profileDatumVDrag = null;
    window.removeEventListener('pointermove', onDatumPointerMove);
    window.removeEventListener('pointerup', onDatumPointerUp);
    window.removeEventListener('pointercancel', onDatumPointerUp);
    renderProfile(true);
  };
  const onLinePointerMove = (e) => {
    if (!profileAltLineDrag) return;
    noteProfileDatumInteraction();
    const alt = altFromClientY(e.clientY);
    if (alt == null) return;
    profileAltLineM = alt;
    paintAltLine(alt);
  };
  const onLinePointerUp = () => {
    if (!profileAltLineDrag) return;
    profileAltLineDrag = null;
    window.removeEventListener('pointermove', onLinePointerMove);
    window.removeEventListener('pointerup', onLinePointerUp);
    window.removeEventListener('pointercancel', onLinePointerUp);
    renderProfile(true);
  };
  profileBodyEl?.addEventListener('pointerdown', (e) => {
    if (e.target.closest?.('.profile-datumv')) {
      e.preventDefault();
      e.stopPropagation();
      noteProfileDatumInteraction();
      profileDatumVDrag = { pointerId: e.pointerId };
      window.addEventListener('pointermove', onDatumPointerMove);
      window.addEventListener('pointerup', onDatumPointerUp);
      window.addEventListener('pointercancel', onDatumPointerUp);
      const km = datumKmFromClientX(e.clientX);
      if (km != null) { profileDatumKm = km; paintDatumV(km); }
      return;
    }
    if (!e.target.closest?.('.profile-altline')) return;
    e.preventDefault();
    e.stopPropagation();
    noteProfileDatumInteraction();
    profileAltLineDrag = { pointerId: e.pointerId };
    window.addEventListener('pointermove', onLinePointerMove);
    window.addEventListener('pointerup', onLinePointerUp);
    window.addEventListener('pointercancel', onLinePointerUp);
    const alt = altFromClientY(e.clientY);
    if (alt != null) { profileAltLineM = alt; paintAltLine(alt); }
  });
  profileBodyEl?.addEventListener('keydown', (e) => {
    if (e.target.closest?.('.profile-datumv')) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      noteProfileDatumInteraction();
      const step = (e.shiftKey ? 0.1 : 0.01) * (e.key === 'ArrowRight' ? 1 : -1);
      profileDatumKm = Math.round(profileClampDatumKm(profileDatumKm + step, profileGeom?.totalKm || 0) * 1000) / 1000;
      renderProfile(true);
      return;
    }
    if (!e.target.closest?.('.profile-altline')) return;
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    noteProfileDatumInteraction();
    const step = (e.shiftKey ? 100 : 10) * (e.key === 'ArrowUp' ? 1 : -1);
    const base = Number.isFinite(profileAltLineM) ? profileAltLineM : (altFromClientY(0) ?? 0);
    profileAltLineM = Math.round(profileClampAltLine(base + step, profileGeom) / 10) * 10;
    renderProfile(true);
  });
  // Click anywhere on the plot: jump the altitude line to that level and drop
  // the vertical datum line at that position, so the readout measures the
  // clicked point. Bound on the panel (not #profileBody): the panel's drag
  // capture retargets the following click, so the body never sees it.
  $('profilePanel')?.addEventListener('click', (e) => {
    if (profileDragMoved) return; // a panel drag ended here, not a measuring click
    if (e.target.closest?.('.profile-dot, .profile-datumv, .profile-altline')) return;
    const svg = profileBodyEl?.querySelector('svg.profile-svg');
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    const km = datumKmFromClientX(e.clientX);
    const alt = altFromClientY(e.clientY);
    if (km == null || alt == null) return;
    profileDatumKm = km;
    profileAltLineM = alt;
    noteProfileDatumInteraction();
    renderProfile(true);
  });
}

function setProfile(on) {
  profileOn = !!on;
  // Leaflet calls onRemove before dropping the layer from _layers, so
  // hasLayer() is still true inside that callback. A plain hasLayer guard
  // therefore recurses forever; this explicit flag breaks the cycle.
  if (map && !profileLayerSyncing) {
    const has = map.hasLayer(profileLayer);
    profileLayerSyncing = true;
    try {
      if (profileOn && !has) map.addLayer(profileLayer);
      else if (!profileOn && has) map.removeLayer(profileLayer);
    } finally {
      profileLayerSyncing = false;
    }
  }
  try { localStorage.setItem('ogn_profile_on', profileOn ? '1' : '0'); } catch (_) {}
  const panel = $('profilePanel');
  if (panel) panel.hidden = !profileOn;
  syncProfileLauncher(profileOn && profileCollapsed);
  if (profileOn) {
    // Fresh open: the datum readout is shown and starts its idle timer.
    profileDatumSeen = false;
    noteProfileDatumInteraction();
    renderProfile(true);
  } else {
    profileDatumSeen = false;
    if (profileDatumHideTimer) {
      clearTimeout(profileDatumHideTimer);
      profileDatumHideTimer = null;
    }
  }
}


map.on('click', e => {
  if (measureMode) addMeasurePoint(e.latlng.lat, e.latlng.lng);
  // Plain map taps must not wipe selected tracks; Escape and the popup
  // Track toggle are the deliberate clear actions.
});

map.on('dragstart', () => { pauseFollowCentering(); });
map.on('dragend', () => { endReplayManualPan(); });
map.on('move zoom resize', () => { syncRecenterButton(); });
$('recenterBtn').addEventListener('click', () => { centerOnFollowed(true, true, 0.2, true, true); });
$('unselectAllBtn')?.addEventListener('click', () => { suppressAutoTopSync?.(); clearAllTracks(); render(); });
$('mapUnselectAllBtn')?.addEventListener('click', () => {
  if (replayActive) {
    disableReplayCameraMode({ noCamera: false });
    // Drop the replay focus too: it is the replay's 'selection' (a marker
    // click focuses, it does not select a track), and leaving it set made the
    // button look like it did nothing.
    if (replayFollowAddress) {
      replayFollowAddress = null;
      clear3DReplayFollowMarkers();
      replayLeadCenter = null;
      clearReplayFollowOffset();
      syncReplayChaseButton(); syncFollowChaseButton();
      syncReplayFollowLabel();
      updateReplayFocusMarker();
      syncWatchHud();
    }
  } else {
    disableFollowCameraMode({ noCamera: true });
    if (followedAddress) toggleFollow(followedAddress, { noFocus: true });
  }
  clearAllTracks();
  render();
});

function sanitizeWeather(wx) {
  if (!wx || typeof wx !== 'object') return null;
  const dir = (wx.dir != null && Number.isFinite(Number(wx.dir))) ? Number(wx.dir) : null;
  const spdKmh = (wx.spdKmh != null && Number.isFinite(Number(wx.spdKmh))) ? Number(wx.spdKmh) : null;
  const gustKmh = (wx.gustKmh != null && Number.isFinite(Number(wx.gustKmh))) ? Number(wx.gustKmh) : null;
  const rawTemp = (wx.tempC != null && Number.isFinite(Number(wx.tempC))) ? Number(wx.tempC) : null;
  const tempC = (rawTemp != null && rawTemp >= MIN_VALID_TEMP_C && rawTemp <= MAX_VALID_TEMP_C) ? rawTemp : null;
  const rawPress = (wx.pressureHpa != null && Number.isFinite(Number(wx.pressureHpa))) ? Number(wx.pressureHpa) : null;
  const pressureHpa = (rawPress != null && rawPress >= 850 && rawPress <= 1085) ? Number(rawPress.toFixed(1)) : null;
  const rawHum = (wx.humidityPct != null && Number.isFinite(Number(wx.humidityPct))) ? Number(wx.humidityPct) : null;
  const humidityPct = (rawHum != null && rawHum >= 0 && rawHum <= 100) ? rawHum : null;

  const hasNonTempWx = (dir != null || spdKmh != null || gustKmh != null || pressureHpa != null || humidityPct != null);
  if (!hasNonTempWx) {
    return null;
  }
  return { dir, spdKmh, gustKmh, tempC, pressureHpa, humidityPct };
}

// A weather object carries `__seen` to distinguish "the packet carried h00"
// from "the packet omitted humidity". The former clears the old value; the
// latter only lets it age out.
function weatherSeenFields(wx) {
  const seen = new Set();
  if (!wx || typeof wx !== 'object') return seen;
  if (Array.isArray(wx.__seen)) {
    for (const field of wx.__seen) {
      if (WX_FIELDS.includes(field)) seen.add(field);
    }
  }
  for (const field of WX_FIELDS) {
    const value = wx[field];
    if (value != null && Number.isFinite(Number(value))) seen.add(field);
  }
  return seen;
}

function weatherWithSeen(wx, seen) {
  const fields = [...seen];
  if (!wx) return fields.length ? { __seen: fields } : null;
  return fields.length ? { ...wx, __seen: fields } : wx;
}

function parseAprsWeather(line) {
  const colonIdx = line.indexOf(':');
  const payload = colonIdx !== -1 ? line.slice(colonIdx + 1) : line;

  // APRS order is wind/gust/temp/r/p/humidity/pressure. Skipping the rain
  // fields hid humidity on packets such as "...t023r000p016h50".
  const wxMatch = payload.match(/_(\d{3})\/(\d{3})(?:g(\d{3}))?(?:t(-?\d{3}))?(?:r(\d{3}))?(?:p(\d{3}))?(?:h(\d{2,3}))?(?:b(\d{4,5}))?/);

  let dir = null, spdKmh = null, gustKmh = null, tempC = null, humidityPct = null, pressureHpa = null;
  const seen = new Set();
  let humiditySeen = false;

  if (wxMatch) {
    dir = parseInt(wxMatch[1], 10);
    spdKmh = Math.round(parseInt(wxMatch[2], 10) * 1.60934);
    seen.add('dir');
    seen.add('spdKmh');
    if (wxMatch[3] != null) {
      gustKmh = Math.round(parseInt(wxMatch[3], 10) * 1.60934);
      seen.add('gustKmh');
    }
    if (wxMatch[4] != null) {
      tempC = Math.round((parseInt(wxMatch[4], 10) - 32) * 5 / 9);
      seen.add('tempC');
    }
    if (wxMatch[7] != null) {
      humiditySeen = true;
      seen.add('humidityPct');
      const rawH = parseInt(wxMatch[7], 10);
      // APRS formally encodes h00 as 100%, but these FNT sensors use it for
      // "no humidity reading"; treat it as unavailable so old values clear.
      humidityPct = rawH === 0 ? null : Math.min(100, Math.max(0, rawH));
    }
    if (wxMatch[8] != null) {
      pressureHpa = Number((parseInt(wxMatch[8], 10) / 10).toFixed(1));
      seen.add('pressureHpa');
    }
  }

  if (tempC == null) {
    const cMatch = payload.match(/(?:^|[\s,(])([+-]?\d{1,2}(?:\.\d+)?)\s*°?C(?=$|[\s,;)/])/);
    if (cMatch) {
      tempC = Math.round(parseFloat(cMatch[1]));
      seen.add('tempC');
    }
  }

  if (!humiditySeen) {
    const pctMatch = payload.match(/(?:^|[\s,(])(?:rh\s*[:=]?\s*|hum(?:idity)?\s*[:=]?\s*)?(\d{1,3})\s*%(?=$|[\s,;)/])/i);
    if (pctMatch) {
      const rawPct = parseInt(pctMatch[1], 10);
      if (rawPct >= 0 && rawPct <= 100) {
        humidityPct = rawPct;
        seen.add('humidityPct');
      }
    }
  }

  if (pressureHpa == null) {
    const hpaMatch = payload.match(/(?:^|[\s,(])(\d{3,4}(?:\.\d+)?)\s*(?:hpa|mbar)(?=$|[\s,;)/])/i);
    const bLooseMatch = !wxMatch ? payload.match(/(?:^|[\s,(])b(\d{4,5})(?=$|[\s,;)/])/) : null;
    if (hpaMatch) {
      pressureHpa = Number(parseFloat(hpaMatch[1]).toFixed(1));
      seen.add('pressureHpa');
    } else if (bLooseMatch) {
      pressureHpa = Number((parseInt(bLooseMatch[1], 10) / 10).toFixed(1));
      seen.add('pressureHpa');
    }
  }

  const clean = sanitizeWeather({ dir, spdKmh, gustKmh, tempC, pressureHpa, humidityPct });
  if (clean) return weatherWithSeen(clean, seen);
  // h00 alone has no positive value, but it still needs to reach the cache to
  // clear an older humidity reading.
  const hasNonTempSeen = [...seen].some(field => field !== 'tempC');
  return hasNonTempSeen ? weatherWithSeen(null, seen) : null;
}

function parseAprsLineCached(line, timestampMs) {
  const key = `${line}|${timestampMs}`;
  if (parsedLineCache.has(key)) {
    const cached = parsedLineCache.get(key);
    // LRU touch: without it the FIFO cap evicted hot entries while one-shot
    // packets survived.
    parsedLineCache.delete(key);
    parsedLineCache.set(key, cached);
    return cached ? { ...cached, weather: cached.weather ? { ...cached.weather } : null } : null;
  }
  const parsed = parseAprsLine(line, timestampMs);
  parsedLineCache.set(key, parsed);
  if (parsedLineCache.size > 6000) {
    const firstKey = parsedLineCache.keys().next().value;
    parsedLineCache.delete(firstKey);
  }
  return parsed ? { ...parsed, weather: parsed.weather ? { ...parsed.weather } : null } : null;
}

function parseAprsLine(line, timestampMs) {
  const baseMatch = line.match(/(\d{6})h(\d{2})(\d{2}\.\d+)([NS])(.)(\d{3})(\d{2}\.\d+)([EW])(.)/);
  if (!baseMatch) {
    const callsignMatch = line.match(/^([^>]+)>/);
    const liveLabel = callsignMatch ? callsignMatch[1].trim() : '';
    const weather = parseAprsWeather(line);
    if (!liveLabel || !weather) return null;
    const rxMatch = line.match(/q[A-Z]{2},([^:,]+)[:\,]/);
    return {
      __telemetryOnly: true,
      id: liveLabel,
      liveLabel,
      address: liveLabel.toLowerCase(),
      receiver: rxMatch ? rxMatch[1] : '',
      weather,
      receivedAtMs: timestampMs
    };
  }

  const callsignMatch = line.match(/^([^>]+)>/);
  const liveLabel = callsignMatch ? callsignMatch[1] : 'Unknown';
  const rxMatch = line.match(/q[A-Z]{2},([^:,]+)[:\,]/);
  const receiver = rxMatch ? rxMatch[1] : '';

  const symChar = baseMatch[9];
  let type = 0;
  if (symChar === '_' || symChar === '&' || symChar === '#' || symChar === 'r') type = 15;

  let ognId = '', ddbId = '';
  const idMatch = line.match(/\bid([0-9a-fA-F]{2})([0-9a-fA-F]{6,8})\b/i);
  if (idMatch) {
    const parsedType = (parseInt(idMatch[1], 16) >> 2) & 0x0F;
    if (type !== 15 && parsedType > 0) {
      if (parsedType === 15 && (/\bFNT7[0-9a-f]\b/i.test(line) || /^FNT[0-9a-f]{6}$/i.test(liveLabel))) type = 7;
      else if (parsedType === 7 && /^[^>]+>OGADSB\b/i.test(line)) type = 16;
      else type = parsedType;
    }
    ddbId = idMatch[2].slice(-6).toLowerCase();
    ognId = (idMatch[1] + idMatch[2]).toLowerCase();
  } else {
    const hexMatch = liveLabel.match(/([0-9A-F]{6})$/i);
    ddbId = hexMatch ? hexMatch[1].toLowerCase() : liveLabel.toLowerCase();
  }

  if (/\bFNT72\b/i.test(line)) type = 21; // FANET vehicle status (internal type)
  if (type === 0) {
    if (symChar === 'g') type = 7;
    else if (symChar === "'") type = 1;
    else if (symChar === '^') type = 8;
    else if (symChar === 'X') type = 3;
    else if (symChar === 'O') type = 11;
  }

  let lat = parseInt(baseMatch[2], 10) + (parseFloat(baseMatch[3]) / 60);
  if (baseMatch[4] === 'S') lat = -lat;
  let lon = parseInt(baseMatch[6], 10) + (parseFloat(baseMatch[7]) / 60);
  if (baseMatch[8] === 'W') lon = -lon;

  const remainder = line.substring(baseMatch.index + baseMatch[0].length);
  let course = null, speed = null, altitude = null, climb = null;
  const csMatch = remainder.match(/^(\d{3})\/(\d{3})/);
  if (csMatch && symChar !== '_') {
    course = parseInt(csMatch[1], 10);
    speed = parseInt(csMatch[2], 10) * 1.852;
  }
  const altMatch = remainder.match(/\/A=(-?\d{6})/);
  if (altMatch) altitude = parseInt(altMatch[1], 10) * 0.3048;

  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  if (altitude != null && (altitude < -500 || (type !== 11 && altitude > 18000))) return null;
  if (speed != null && speed > 1300) return null;
  if ([4, 6, 7, 13].includes(type) && ((altitude != null && altitude > 10000) || (speed != null && speed > 250))) return null;
  if (type === 1 && ((altitude != null && altitude > 16000) || (speed != null && speed > 400))) return null;

  const fpmMatch = line.match(/(?:^|[^0-9A-Za-z])([-+]\d+)fpm\b/);
  if (fpmMatch) climb = parseInt(fpmMatch[1], 10) * 0.00508;
  // OGN trackers and the Flymaster feeder both report AGL as "<n>mAGL".
  // Keep it on the packet so HUD/popups use the device value instead of the
  // terrain estimate whenever it is present.
  const aglMatch = line.match(/\b([-+]?\d+)mAGL\b/);
  const agl = aglMatch ? Math.max(0, parseInt(aglMatch[1], 10)) : null;
  const snrMatch = line.match(/\b(\d+(?:\.\d+)?)dB\b/i);
  const snr = snrMatch ? parseFloat(snrMatch[1]) : null;
  const weather = parseAprsWeather(line);

  return {
    lat, lon, id: liveLabel, liveLabel, registration: '', callsign: '', model: '', ddbAircraftType: '',
    altitude, agl, speed, course, climb: climb != null ? Number(climb.toFixed(1)) : null,
    snr, weather, type, receiver, address: liveLabel.toLowerCase(), ognId, ddbId, receivedAtMs: timestampMs
  };
}

const BIRCOM_TYPE = 20;
const BIRCOM_COLOR = '#9CF2B8';
const BIRCOM_STATION_IDS = new Set(['1129937008','1129866660','3943999485']);
const OGN_TYPES = {
  1:'Glider', 2:'Towplane', 3:'Helicopter', 4:'Parachutist', 5:'Drop plane', 6:'Hang glider',
  7:'Paraglider', 8:'Powered', 9:'Jet', 10:'UFO', 11:'Balloon', 12:'Airship', 13:'Drone', 15:'Ground Station', 16:'Ultralight',
  20:'Bircom', 21:'Vehicle'
};

// A distinct stripe colour per resolved OGN type; unknown/unresolved types use
// the muted slate. Emergency rows keep their red stripe via typeStripeColor().
const TYPE_COLORS = {
  0: 'var(--type-unknown)',
  1: 'var(--type-glider)',
  2: 'var(--type-tow)',
  3: 'var(--type-heli)',
  4: 'var(--type-para)',
  5: 'var(--type-drop)',
  6: 'var(--type-hang)',
  7: 'var(--type-paraglider)',
  8: 'var(--type-powered)',
  9: 'var(--type-jet)',
  10: 'var(--type-ufo)',
  11: 'var(--type-balloon)',
  12: 'var(--type-airship)',
  13: 'var(--type-drone)',
  15: 'var(--type-station)',
  16: 'var(--type-ultralight)',
  20: BIRCOM_COLOR,
  21: '#f59e0b'
};

const ICONS = {
  default: "M12 1.5C12.7 1.5 13 3.2 13 7.5L23.2 9.4V10.9L13 10.6L12.7 19.2L15.8 20.6V21.8L12 21L8.2 21.8V20.6L11.3 19.2L11 10.6L0.8 10.9V9.4L11 7.5C11 3.2 11.3 1.5 12 1.5Z",
  airplane: "M12 2l2 6h8v2l-8 3v6l3 2v2l-5-1-5 1v-2l3-2v-6l-8-3V8h8l2-6z",
  heli: "M12 3.5C14.1 3.5 15.3 5.5 15.3 8.5C15.3 11 14 12.6 12.8 13.3L12.7 19.5L15 20.5V21.7L12 21.1L9 21.7V20.5L11.3 19.5L11.2 13.3C10 12.6 8.7 11 8.7 8.5C8.7 5.5 9.9 3.5 12 3.5ZM4.2 3.2L19.8 14.8L19 15.8L3.4 4.2ZM19.8 3.2L4.2 14.8L5 15.8L20.6 4.2Z",
  para: "M12 2C4 2 1 7 1 9C3 7 7 6 12 6C17 6 21 7 23 9C23 7 20 2 12 2ZM2 9L11 18M22 9L13 18M10 20A2 2 0 1 0 14 20A2 2 0 1 0 10 20Z",
  hang: "M12 2L24 16L12 12L0 16ZM12 12L12 20M10 20h4",
  drone: "M5.5 3.2a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 1 0 0-4.6zM18.5 3.2a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 1 0 0-4.6zM5.5 16.2a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 1 0 0-4.6zM18.5 16.2a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 1 0 0-4.6zM12 9.3L14.7 12 12 14.7 9.3 12zM10.4 10.4L7.2 7.2M13.6 10.4L16.8 7.2M10.4 13.6L7.2 16.8M13.6 13.6L16.8 16.8",
  balloon: "M12 2C6 2 4 8 4 12C4 16 9 19 10 20L9 22h6L14 20C15 19 20 16 20 12C20 8 18 2 12 2Z",
  tower: "M12 2L12 22M12 2L8 8h8zM6 22h12M8 16h8M9 10h6",
  bircom: "M12 2.2 20.49 7.1v9.8L12 21.8 3.51 16.9V7.1zM12 7.2a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6zm0 2.2a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2z",
  vehicle: VEHICLE_ICON_PATH,
  // Material "directions_walk" (Apache 2.0): unisex striding figure, same
  // family/style as the other single-path ICONS above.
  walking: "M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2s-2 .9-2 2s.9 2 2 2zM9.8 8.9L7 23h2.1l1.8-8l2.1 2v6h2v-7.5l-2.1-2l.6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1c-.3 0-.5.1-.8.1L6 8.3V13h2V9.6z"
};

function getResolvedType(a) {
  if (getDisplayStatus(a) === 'Vehicle') return 21;
  const aprsType = (a.type != null && a.type > 0) ? Number(a.type) : 0;
  const ddbType = (a.ddbAircraftType != null && String(a.ddbAircraftType).trim() !== '' && Number(a.ddbAircraftType) > 0)
    ? Number(a.ddbAircraftType) : 0;
  if (aprsType > 0 && OGN_TYPES[aprsType]) return aprsType;
  if (ddbType > 0) return ddbType;
  if (aprsType > 0) return aprsType;
  return 0;
}
function isFanet(a) {
  const pkt = a.aprsPacket || '';
  return /^[^>]+>OGNFNT\b/i.test(pkt) || /^FNT[0-9a-f]{6}$/i.test(a.liveLabel || '') || /\bFNT[17][0-9a-f]\b/i.test(pkt);
}
function typeName(a) {
  const rType = getResolvedType(a);
  if (rType != null && OGN_TYPES[rType]) return OGN_TYPES[rType];
  if (a.ddbAircraftType != null && String(a.ddbAircraftType).trim() !== '') return String(a.ddbAircraftType);
  return 'Aircraft / Station';
}
function displayModel(a) {
  const m = (a.model || '').trim(), t = (typeName(a) || '').trim();
  return (!m || m.toLowerCase() === t.toLowerCase()) ? '' : m;
}
function displayName(a) {
  const candidates = /([0-9A-F]{6})$/i.test(a.liveLabel)
    ? [a.streamName, a.callsign, a.registration,
       a.ddbId && a.ddbId.length === 6 && /^[0-9a-f]{6}$/i.test(a.ddbId) ? a.ddbId.toUpperCase() : '',
       a.ognId ? a.ognId.toUpperCase() : '', a.liveLabel]
    : [a.streamName, a.liveLabel];
  for (const candidate of candidates) {
    const name = cleanName(candidate);
    if (name) return name;
  }
  return 'Unknown';
}
function displayStreamName(a) {
  const s = cleanName(a.streamName), n = displayName(a);
  return (!s || s.toLowerCase() === n.toLowerCase()) ? '' : s;
}
function displayRegistration(a) {
  const r = (a.registration || '').trim(), n = (displayName(a) || '').trim();
  return (!r || r.toLowerCase() === n.toLowerCase()) ? '' : r;
}

const FANET_STATUS = {
  0:'Other', 1:'Walking', 2:'Vehicle', 3:'Bike', 4:'Boot', 8:'Need a ride', 9:'Landed well',
  12:'Need technical support', 13:'Need medical help', 14:'Distress call', 15:'Distress call automatically'
};
const SQUAWK_ALERTS = { '7700':'Squawk 7700 (Emergency)', '7600':'Squawk 7600 (Radio Failure)', '7500':'Squawk 7500 (Hijack)' };

function parseFanetStatus(packet) {
  if (!packet) return '';
  const match = packet.match(/\bFNT([17])([0-9a-f])\b/i);
  if (!match) return '';
  if (match[1] === '1') return 'Airborne';
  return FANET_STATUS[parseInt(match[2], 16)] || '';
}
function parseEmergencyStatus(packet) {
  if (!packet) return '';
  const fnt = parseFanetStatus(packet);
  if (fnt === 'Distress call' || fnt === 'Distress call automatically' || fnt === 'Need medical help' || fnt === 'Need technical support') return fnt;
  const sqMatch = packet.match(/\bsq(7700|7600|7500)\b/i);
  if (sqMatch) return SQUAWK_ALERTS[sqMatch[1]];
  if (/^[^>]+>EMERGENCY[,:]/i.test(packet)) return 'APRS Emergency';
  const colonIdx = packet.indexOf(':');
  if (colonIdx !== -1) {
    const kwMatch = packet.slice(colonIdx + 1).match(/\b(MAYDAY|SOS|EMERGENCY)\b/i);
    if (kwMatch) return `Alert (${kwMatch[1].toUpperCase()})`;
  }
  return '';
}
function isEmergency(a) { return Boolean(parseEmergencyStatus(a.aprsPacket)); }
function getDisplayStatus(a) { return parseEmergencyStatus(a.aprsPacket) || parseFanetStatus(a.aprsPacket); }
function statusColor(a, status) {
  if (isEmergency(a)) return 'var(--red)';
  if (status === 'Need technical support') return 'var(--yellow)';
  return 'var(--accent)';
}
function getInferredStatus(a) {
  return inferActivityFor(a);
}
function typeStripeColor(a) {
  if (isEmergency(a)) return 'var(--red)';
  const addr = a?.address ? canonicalAddress(a.address) : '';
  // Retrieve vans keep amber, emergency red wins. An explicit per-aircraft
  // choice beats the shared competition colour; auto-selected tracks stay
  // on their random palette colour until the user takes ownership.
  if (addr && typeof compIsRetrieve === 'function' && compIsRetrieve(addr)) return '#f59e0b';
  if (addr && !autoSelectedTracks.has(addr) && customAircraftColors.has(addr)) return customAircraftColors.get(addr);
  // Competition members share one colour — on list rows, 2D/3D markers,
  // 3D models and popups — so the fleet reads as one group.
  if (a?.address && typeof compPilotIsInList === 'function' && compPilotIsInList(a.address)) return compStripeColor;
  if (a?.bircomStation || (a?.bircom && BIRCOM_STATION_IDS.has(String(a.bircomNodeId || a.address || '').replace(/^bircom:/i, '')))) return BIRCOM_COLOR;
  return TYPE_COLORS[getResolvedType(a)] || TYPE_COLORS[0];
}

function currentBounds() {
  try { return map.getBounds(); } catch (e) { return null; }
}

// In 3D the Leaflet bounds mirror can be much wider than MapLibre's pitched
// camera view. Use the same projected-screen test as the 3D marker culling so
// the list matches the aircraft markers that are actually on screen.
// Returns null when 3D projection is unavailable, so callers fall back to bounds.
function s3dProjectedPointVisible(lng, lat, altMSL = null) {
  if (!map3dActive || !map3dReady || !map3d) return null;
  const pt = s3dProject3DPoint(lng, lat, altMSL);
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  const { width, height } = s3dViewportSize();
  if (!width || !height) return true;
  const margin = S3D_MARKER_CULL_MARGIN_PX;
  return pt.x >= -margin && pt.x <= width + margin && pt.y >= -margin && pt.y <= height + margin;
}

// Callers doing a whole-list pass fetch bounds once and pass them in.
function isInCurrentViewport(lat, lon, bounds = null, altitude = null) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const projected = s3dProjectedPointVisible(lon, lat, altitude);
  if (projected !== null) return projected;
  const b = bounds || currentBounds();
  if (!b) return false;
  try { return b.contains([lat, lon]); } catch (e) { return false; }
}

function describeAlertOutcome(item, nowMs) {
  if (item.normalAfter) return 'Update: Seems back to normal';
  const latestAgeSec = Math.max(0, Math.floor((nowMs - (item.latestTsMs || item.tsMs)) / 1000));
  if (item.alertStillOn) {
    return latestAgeSec < OFFLINE_THRESHOLD_SEC ? 'still live · alert on' : 'Went offline with alert still on';
  }
  return latestAgeSec >= OFFLINE_THRESHOLD_SEC ? 'offline' : '';
}

function record24hAlerts(list, nowMs) {
  let changed = false;
  for (const [key, item] of alerts24hHistory.entries()) {
    if ((nowMs - item.tsMs) > ALERT_24H_TTL_MS || /^need a ride/i.test(String(item.status))) {
      alerts24hHistory.delete(key);
      changed = true;
    }
  }
  for (const a of list) {
    const emergText = parseEmergencyStatus(a.aprsPacket);
    if (!emergText || /^need a ride/i.test(emergText)) continue;
    const prev = alerts24hHistory.get(a.address);
    const nextTs = Math.max(a.receivedAtMs || nowMs, prev ? prev.tsMs : 0);
    const nextLatestTs = Math.max(a.receivedAtMs || nowMs, prev ? (prev.latestTsMs || 0) : 0);
    const nextLat = Number.isFinite(a.lat) ? a.lat : (prev ? prev.lat : null);
    const nextLon = Number.isFinite(a.lon) ? a.lon : (prev ? prev.lon : null);
    if (!prev || prev.status !== emergText || prev.tsMs !== nextTs || prev.latestTsMs !== nextLatestTs || !prev.firstTsMs) {
      alerts24hHistory.set(a.address, {
        address: a.address,
        name: displayName(a),
        status: emergText,
        lastStatus: emergText,
        lat: nextLat,
        lon: nextLon,
        alt: Number.isFinite(a.altitude) ? a.altitude : (prev ? prev.alt : null),
        raw: a.aprsPacket || (prev ? prev.raw : ''),
        tsMs: nextTs,
        firstTsMs: prev ? (prev.firstTsMs || nextTs) : nextTs,
        latestTsMs: nextLatestTs,
        normalAfter: false,
        alertStillOn: true
      });
      changed = true;
    }
  }
  if (changed) save24hAlerts(nowMs);
}

function buildAlertRowHtml(it, nowMs) {
  const lastSeenMs = it.latestTsMs || it.tsMs;
  const ageSec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
  const outcome = describeAlertOutcome(it, nowMs);
  const statusText = it.status || 'Emergency alert';
  const lastStatus = it.lastStatus || statusText;
  const outcomeHtml = outcome ? `<br><span style="color:var(--yellow);font-weight:600">${esc(outcome)}</span>` : '';
  const lastStatusHtml = (lastStatus && lastStatus !== statusText) ? `<br><span style="color:var(--muted)">Last: ${esc(lastStatus)}</span>` : '';
  // Show when the alert was first received; the age below stays "last seen",
  // matching the age shown for aircraft in the main list.
  const alertTimeMs = it.firstTsMs || it.tsMs;
  const alertTime = HMS_FORMAT.format(alertTimeMs);
  const label = `${it.name} - ${statusText}`;
  return `<div class="aircraft emergency" data-alert-addr="${esc(it.address)}" data-key="${esc(it.address)}" tabindex="0" role="option" aria-selected="false" aria-label="${esc(label)}">
    <div class="stripe" style="background:var(--red)"></div>
    <div>
      <div class="callsign">${esc(it.name)}</div>
      <div class="meta"><span style="color:var(--red);font-weight:600">${esc(statusText)}</span>${lastStatusHtml}${outcomeHtml}</div>
    </div>
    <div class="alt station-alt" title="Alert first received"><span data-ts="${alertTimeMs}">${esc(alertTime)}</span><div class="age-row"><span class="age" data-ts="${lastSeenMs}" title="Last seen">${fmtAge(ageSec)}</span></div></div>
  </div>`;
}

let alertsCollapsed = true;
try {
  const savedAlertsCollapsed = localStorage.getItem('ogn_alerts_collapsed');
  if (savedAlertsCollapsed === '0') alertsCollapsed = false;
  else if (savedAlertsCollapsed === '1') alertsCollapsed = true;
} catch (e) {}

let buddiesCollapsed = true;
try {
  const savedBuddiesCollapsed = localStorage.getItem('ogn_buddies_collapsed');
  if (savedBuddiesCollapsed === '0') buddiesCollapsed = false;
  else if (savedBuddiesCollapsed === '1') buddiesCollapsed = true;
} catch (e) {}

let alertsSummarySig = '';
function render24hAlertsSummary(nowMs) {
  const box = $('alerts24hSummary');
  const head = $('alertsSectionHead');
  const toggle = $('alertsToggle');
  const countEl = $('alertsCount');
  for (const [key, item] of alerts24hHistory.entries()) {
    if ((nowMs - item.tsMs) > ALERT_24H_TTL_MS || /^need a ride/i.test(String(item.status))) {
      alerts24hHistory.delete(key);
    }
  }
  const allItems = [...alerts24hHistory.values()].sort((a, b) => (b.latestTsMs || b.tsMs) - (a.latestTsMs || a.tsMs));

  if (!allItems.length) {
    alertsSummarySig = '';
    box.hidden = true;
    box.innerHTML = '';
    if (head) head.hidden = true;
    if (countEl) countEl.textContent = '0';
    return;
  }

  // Ages tick in place via the 1 s ticker (data-ts spans); rebuild this
  // innerHTML only on data/collapse changes and a 15 s time bucket (the
  // outcome text is time-derived). Rebuilding it every second destroyed
  // hover/focus and reparsed the list for nothing.
  const sig = `${Math.floor(nowMs / 15000)}|${alertsCollapsed ? 1 : 0}|`
    + allItems.map(it => `${it.address}|${it.status}|${it.lastStatus}|${it.tsMs}|${it.latestTsMs}|${it.name}|${it.normalAfter ? 1 : 0}${it.alertStillOn ? 1 : 0}`).join(';');
  if (sig === alertsSummarySig) return;
  alertsSummarySig = sig;

  if (head) {
    head.hidden = false;
    head.classList.toggle('collapsed', alertsCollapsed);
  }
  if (toggle) toggle.setAttribute('aria-expanded', String(!alertsCollapsed));
  if (countEl) countEl.textContent = String(allItems.length);
  box.hidden = alertsCollapsed;
  box.innerHTML = `<div class="aircraft-list alerts-list" role="listbox" aria-label="Emergency alerts">${allItems.map(it => buildAlertRowHtml(it, nowMs)).join('')}</div>`;
}

function buildBuddyRowHtml(address, entry, nowMs) {
  const live = findAircraftByAddress(address);
  const name = live ? displayName(live) : (entry.name || address.toUpperCase());
  const color = /^#[0-9a-f]{6}$/i.test(String(entry.color || '')) ? String(entry.color) : THEME.accent;
  const statusText = live ? getDisplayStatus(live) : '';
  const statusHtml = statusText ? `<br><span style="color:var(--accent);font-weight:600">${esc(statusText)}</span>` : '';
  const meta = live
    ? esc([displayRegistration(live), displayModel(live), typeName(live)].filter(Boolean).join(' · '))
    : esc(entry.name ? 'Starred · not live in current view' : address.toUpperCase());
  const seenMs = live ? (displaySeenMs(live) || live.receivedAtMs) : null;
  const ageSec = live ? Math.max(0, Math.floor((nowMs - seenMs) / 1000)) : null;
  const alt = live && Number.isFinite(live.altitude) ? fmtAlt(live.altitude) : '—';
  const age = ageSec == null ? 'saved' : fmtAge(ageSec);
  const ageAttrs = seenMs != null ? ` data-ts="${seenMs}"` : '';
  return `<div class="aircraft selected focused buddy" data-buddy-addr="${esc(address)}" data-key="${esc(address)}" tabindex="0" role="option" aria-selected="true" aria-label="${esc(name)}">
    <div class="stripe" style="background:${color}" title="Starred"></div>
    <div><div class="callsign"><span class="track-dot" style="background:${color}" title="Starred track"></span>${esc(name)}</div>
      <div class="meta">${meta}${statusHtml}</div></div>
    <div class="alt buddy-alt"><span>${esc(alt)}</span><div class="age-row"><span class="age"${ageAttrs}>${esc(age)}</span></div><button type="button" class="buddy-remove" data-remove-buddy="${esc(address)}" title="Remove ${esc(name)} from Starred" aria-label="Remove ${esc(name)} from Starred">×</button></div>
  </div>`;
}

let buddiesSummarySig = '';
function renderBuddiesSummary(nowMs) {
  const box = $('buddiesSummary');
  const head = $('buddiesSectionHead');
  const toggle = $('buddiesToggle');
  const countEl = $('buddiesCount');
  if (!box) return;
  if (syncBuddyNames()) saveBuddies();

  if (!buddies.size) {
    buddiesSummarySig = '';
    box.hidden = true;
    box.innerHTML = '';
    if (head) head.hidden = true;
    if (countEl) countEl.textContent = '0';
    return;
  }

  const rows = [...buddies.entries()]
    .map(([address, entry]) => ({ address, entry, name: entry.name || address.toUpperCase() }))
    .sort((a, b) => NAME_COLLATOR.compare(a.name, b.name));
  // Same guard as the alerts summary: ages tick in place, the rest is stable
  // between polls (15 s time bucket for anything time-derived).
  const sig = `${Math.floor(nowMs / 15000)}|${buddiesCollapsed ? 1 : 0}|` + rows.map(r => {
    const live = findAircraftByAddress(r.address);
    return `${r.address}|${r.entry.name || ''}|${r.entry.color || ''}|` + (live
      ? `${displayName(live)}|${getDisplayStatus(live)}|${displayRegistration(live)}|${displayModel(live)}|${live.altitude ?? ''}|${displaySeenMs(live) || live.receivedAtMs}`
      : '-');
  }).join(';');
  if (sig === buddiesSummarySig) return;
  buddiesSummarySig = sig;

  if (head) {
    head.hidden = false;
    head.classList.toggle('collapsed', buddiesCollapsed);
  }
  if (toggle) toggle.setAttribute('aria-expanded', String(!buddiesCollapsed));
  if (countEl) countEl.textContent = String(buddies.size);
  box.hidden = buddiesCollapsed;
  box.innerHTML = `<div class="aircraft-list alerts-list buddies-list" role="listbox" aria-label="Starred">${rows.map(r => buildBuddyRowHtml(r.address, r.entry, nowMs)).join('')}</div>`;
}

function formatWeatherHtml(wx, compact = false) {
  const clean = sanitizeWeather(wx);
  if (!clean) return '';
  const parts = [];
  if (clean.spdKmh != null) {
    const arrow = clean.dir != null
      ? `<span style="display:inline-block;font-size:${compact ? '12px' : '19px'};line-height:1;vertical-align:-2px;transform:rotate(${Number(clean.dir) || 0}deg);margin-right:2px" aria-label="Wind direction">↑</span>`
      : '';
    const gustStr = clean.gustKmh != null ? ` (${fmtWindSpeed(clean.gustKmh)})` : '';
    parts.push(`${arrow}${fmtWindSpeed(clean.spdKmh)}${gustStr}`);
  }
  const tempStr = fmtTemp(clean.tempC);
  if (tempStr) parts.push(tempStr);
  if (clean.humidityPct != null) parts.push(`${clean.humidityPct}% RH`);
  if (clean.pressureHpa != null) parts.push(`${clean.pressureHpa.toFixed(1)} hPa`);
  return parts.join(' · ');
}

function mergeWeather(existing, incoming) {
  const a = sanitizeWeather(existing);
  const b = sanitizeWeather(incoming);
  const existingSeen = weatherSeenFields(existing);
  const incomingSeen = weatherSeenFields(incoming);
  const seen = new Set([...existingSeen, ...incomingSeen]);
  const merged = {};
  for (const field of WX_FIELDS) {
    if (!seen.has(field)) continue;
    if (incomingSeen.has(field)) {
      // Explicitly seen nulls (h00) clear older values; omitted fields age out
      // through the per-field timestamps instead of being merged forever.
      merged[field] = b && b[field] != null ? b[field] : null;
    } else if (a && a[field] != null) {
      merged[field] = a[field];
    } else if (b && b[field] != null) {
      merged[field] = b[field];
    }
  }
  const clean = sanitizeWeather(merged);
  if (!clean) return seen.size ? weatherWithSeen(null, seen) : null;
  return weatherWithSeen(clean, seen);
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    osc.type = 'sine'; osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.25);
  } catch (e) {}
}

function checkPinnedNotifications() {
  if (!alertsEnabled) return;
  const isNotifyTarget = id => (notifyPinnedEnabled && pinnedAircraft.has(id)) ||
    (notifyStarredEnabled && buddies.has(id));
  for (const id of lastPinnedStatus.keys()) {
    if (!isNotifyTarget(id)) lastPinnedStatus.delete(id);
  }
  const notifyStatuses = new Set(['Distress call', 'Distress call automatically', 'Need medical help', 'Need a ride', 'Landed well']);
  for (const a of aircraft) {
    if (!isNotifyTarget(a.address)) continue;
    const st = getDisplayStatus(a);
    const prev = lastPinnedStatus.get(a.address);
    if (st && st !== prev && (notifyStatuses.has(st) || isEmergency(a))) {
      playBeep();
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(`${displayName(a)}: ${st}`, { body: `Alt: ${fmtAlt(a.altitude) || 'N/A'} · ${a.lat.toFixed(4)}, ${a.lon.toFixed(4)}` });
      }
    }
    if (st) lastPinnedStatus.set(a.address, st);
  }
}

function getStationKeys(station) {
  const rawKeys = [station.id, station.address, station.liveLabel, station.streamName, station.callsign, displayName(station)]
    .filter(Boolean)
    .map(s => String(s).trim().toLowerCase());
  const expanded = new Set(rawKeys);
  for (const k of rawKeys) {
    if (nameCache.has(k)) expanded.add(String(nameCache.get(k)).trim().toLowerCase());
  }
  return expanded;
}

function weatherSeenMap(entry) {
  const map = new Map();
  if (!entry || typeof entry !== 'object') return map;
  if (entry.seen && typeof entry.seen === 'object') {
    for (const [field, ts] of Object.entries(entry.seen)) {
      if (WX_FIELDS.includes(field) && Number.isFinite(Number(ts))) map.set(field, Number(ts));
    }
  }
  if (map.size === 0 && entry.wx && typeof entry.wx === 'object') {
    const fallbackTs = Number(entry.ts) || 0;
    for (const field of WX_FIELDS) {
      const value = entry.wx[field];
      if (value != null && Number.isFinite(Number(value))) map.set(field, fallbackTs);
    }
  }
  return map;
}

function ageWeatherCacheEntry(entry, nowMs) {
  const seenMap = weatherSeenMap(entry);
  const values = entry && entry.wx && typeof entry.wx === 'object' ? { ...entry.wx } : {};
  let changed = false;
  for (const [field, fieldTs] of seenMap) {
    if (!Number.isFinite(nowMs) || nowMs - fieldTs > WX_FIELD_TTL_MS) {
      seenMap.delete(field);
      values[field] = null;
      changed = true;
    }
  }
  const clean = sanitizeWeather(values);
  return { wx: clean || {}, seen: seenMap, ts: Number(entry?.ts) || 0, changed };
}

function updateWeatherCache(keys, wx, tsMs, explicitSeen = null) {
  const values = sanitizeWeather(wx) || {};
  const seen = explicitSeen
    ? new Set([...explicitSeen].filter(field => WX_FIELDS.includes(field)))
    : weatherSeenFields(wx);
  const nowTs = Number.isFinite(tsMs) ? tsMs : serverNow();
  for (const rawKey of keys) {
    const k = String(rawKey || '').trim().toLowerCase();
    if (!k) continue;
    const prev = wxCache.get(k);
    const seenMap = weatherSeenMap(prev);
    const updatedValues = prev && prev.wx && typeof prev.wx === 'object' ? { ...prev.wx } : {};

    for (const [field, fieldTs] of seenMap) {
      if (nowTs - fieldTs > WX_FIELD_TTL_MS) {
        seenMap.delete(field);
        updatedValues[field] = null;
      }
    }
    for (const field of seen) {
      seenMap.set(field, nowTs);
      updatedValues[field] = values[field] != null ? values[field] : null;
    }
    for (const field of WX_FIELDS) {
      if (values[field] != null && !seen.has(field)) {
        seenMap.set(field, nowTs);
        updatedValues[field] = values[field];
      }
    }

    wxCache.set(k, {
      wx: sanitizeWeather(updatedValues) || {},
      seen: Object.fromEntries(seenMap),
      ts: Math.max(nowTs, prev ? Number(prev.ts) || 0 : 0),
    });
  }
}

function readCachedWeather(keys, nowMs, ttlMs) {
  let combined = null;
  for (const rawKey of keys) {
    const k = String(rawKey || '').trim().toLowerCase();
    if (!k) continue;
    const entry = wxCache.get(k);
    if (!entry) continue;
    if ((nowMs - entry.ts) > ttlMs) {
      wxCache.delete(k);
      continue;
    }
    const aged = ageWeatherCacheEntry(entry, nowMs);
    if (aged.changed) {
      wxCache.set(k, { wx: aged.wx, seen: Object.fromEntries(aged.seen), ts: aged.ts });
    }
    if (Object.keys(aged.wx).length === 0 && aged.seen.size === 0) {
      wxCache.delete(k);
      continue;
    }
    combined = mergeWeather(combined, weatherWithSeen(aged.wx, new Set(aged.seen.keys())));
  }
  return combined;
}

function applyCachedAircraftMeta(a) {
  // nameCache is keyed by payload id (e.g. fly7197_746823X); rebuild has
  // already canonicalized a.address/a.ddbId to the device hex, so fall back
  // to the original liveLabel or Flymaster marker labels stay synthetic.
  for (const k of [a.address, a.ddbId, a.liveLabel, a.liveLabel?.toLowerCase(), a.id]) {
    if (k && nameCache.has(k)) { a.streamName = nameCache.get(k); break; }
  }

  const details = ddbCache.get(a.ddbId);
  if (details) {
    if (details.callsign) a.callsign = details.callsign;
    if (details.registration) a.registration = details.registration;
    if (details.model) a.model = details.model;
    if (details.ddbAircraftType !== '') a.ddbAircraftType = details.ddbAircraftType;
  }
}

let bircomNodes = [];
let bircomLastFetchAt = 0;

function bircomToAircraft(node) {
  const id = String(node.id || '').trim();
  if (!id) return null;
  const lat = Number(node.lat), lon = Number(node.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const tsMs = Number(node.ts) > 0 ? Number(node.ts) * 1000 : Date.now();
  const name = String(node.name || `Bircom ${id}`).trim();
  const isBircomStation = BIRCOM_STATION_IDS.has(id);
  return {
    lat, lon,
    id: `bircom:${id}`,
    liveLabel: name,
    registration: '',
    callsign: name,
    model: '',
    ddbAircraftType: '',
    altitude: Number.isFinite(Number(node.alt)) ? Number(node.alt) : null,
    speed: null, course: null, climb: null,
    snr: null, weather: null,
    type: isBircomStation ? 15 : BIRCOM_TYPE,
    receiver: 'Bircom',
    address: `bircom:${id}`,
    ognId: '', ddbId: '', hexId: '',
    receivedAtMs: tsMs,
    receiptAtMs: tsMs,
    aprsPacket: '',
    aprsReceivedAt: HMS_FORMAT.format(tsMs),
    bircom: true,
    bircomStation: isBircomStation,
    bircomNodeId: id
  };
}

async function fetchBircomNodes(force = false) {
  const now = Date.now();
  if (!force && now - bircomLastFetchAt < 60000) return;
  bircomLastFetchAt = now;
  try {
    const res = await proxyFetch('ogn-proxy.php?bircom=1', { cache: 'no-store', timeoutMs: PROXY_TIMEOUT_MS.bircom });
    if (!res.ok) return;
    const data = await res.json();
    const nodes = Array.isArray(data.nodes) ? data.nodes : [];
    const cutoff = Date.now() - 86400000;
    bircomNodes = nodes.map(bircomToAircraft).filter(a => a && (a.receivedAtMs || 0) >= cutoff);
    rebuildAircraftArray();
    render();
  } catch (_) {
    // Auxiliary overlay: stay silent (the 60 s attempt throttle above still
    // applies) rather than spamming the console when the upstream is down.
  }
}

// Two relay packets for one device (FLR/FNT/OGN share the same 24-bit hex) can
// be cached under different callsigns. Keep metadata that only the older relay
// carried, but let the fresher packet own the position/telemetry.
function mergeDuplicateAircraftMeta(newer, older) {
  for (const k of ['streamName', 'callsign', 'registration', 'model', 'ddbAircraftType']) {
    if (!newer[k] && older[k]) newer[k] = older[k];
  }
  if (!newer.weather && older.weather) newer.weather = older.weather;
  // An emergency squawk from an older relay must not vanish just because the
  // newer packet (often from a different relay) carries no status token.
  if (!parseEmergencyStatus(newer.aprsPacket) && parseEmergencyStatus(older.aprsPacket)) {
    newer.aprsPacket = older.aprsPacket;
  }
  return newer;
}

function rebuildAircraftArray() {
  searchTextEpoch++;
  const now = serverNow();
  const maxAgeMs = (Number($('markerWindow').value) || 900) * 1000;
  const wxTtlMs = Math.max(maxAgeMs, WX_CACHE_TTL_MS);
  aircraft = [];
  const telemetryOnly = [];
  const seenStations = new Map();
  const activeCacheIds = new Set();
  const activeDeviceKeys = new Set();

  for (const [id, cached] of aprsCache.entries()) {
    // Competition pilots stay in live data even when their last packet is
    // older than the Active window, so their cards/standings do not vanish.
    // Cap at the last-known TTL so stale cache entries cannot live forever.
    const ageMs = now - cached.timestamp;
    let compKeep = false;
    if (ageMs > maxAgeMs) {
      // Alias-keyed packets may carry the device hex only inside the raw line.
      const parsed = parseAprsLineCached(cached.raw, cached.timestamp);
      const compHex = aircraftHexId(cached.hex_id) || aircraftHexId(cached.hexId) || aircraftHexId(id)
        || aircraftHexId(parsed?.ddbId) || aircraftHexId(parsed?.address);
      compKeep = !!compHex && compPilotIsInList(compHex) && ageMs <= LAST_KNOWN_TTL_MS;
    }
    if (ageMs > maxAgeMs && !compKeep) { aprsCache.delete(id); continue; }
    const a = parseAprsLineCached(cached.raw, cached.timestamp);
    if (!a) continue;
    if (a.__telemetryOnly) {
      telemetryOnly.push(a);
      continue;
    }
    a.aprsPacket = cached.raw;
    a.aprsReceivedAt = cached.received_at;
    a.receiptAtMs = Number(cached.receipt) > 0 ? Number(cached.receipt) : a.receivedAtMs;
    // One device can arrive under several relay callsigns. Use the 24-bit hex
    // as its address so tracks, selection, Starred and share links stay stable.
    const hexId = aircraftHexId(cached.hex_id) || aircraftHexId(a.ddbId) || aircraftHexId(a.address);
    if (hexId) {
      a.hexId = hexId;
      a.ddbId = hexId;
      a.address = hexId;
      a.id = hexId;
    }
    activeCacheIds.add(a.address);

    if (a.altitude != null) lastAltCache.set(a.address, { lat: a.lat, lon: a.lon, alt: a.altitude });
    else {
      const lastAlt = lastAltCache.get(a.address);
      // Degree prefilter: 20 m is ~0.0002° lat — skip the haversine unless close.
      if (lastAlt && Math.abs(a.lat - lastAlt.lat) < 0.0003 && Math.abs(a.lon - lastAlt.lon) < 0.0005) {
        const d = distMeters(lastAlt.lat, lastAlt.lon, a.lat, a.lon);
        if (d <= 20) a.altitude = lastAlt.alt;
      }
    }

    if (a.climb != null) lastClimbCache.set(a.address, a.climb);
    else if (lastClimbCache.has(a.address)) a.climb = lastClimbCache.get(a.address);

    if (Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
      const aglSamples = lastAglPosCache.get(a.address) || [];
      const prevAglPos = aglSamples.length ? aglSamples[aglSamples.length - 1] : null;
      // Degree prefilter for the jitter check (30 m ≈ 0.0003° lat).
      const movedAglM = !prevAglPos ? null
        : (Math.abs(a.lat - prevAglPos.lat) > 0.0005 || Math.abs(a.lon - prevAglPos.lon) > 0.0008)
          ? Number.POSITIVE_INFINITY
          : distMeters(prevAglPos.lat, prevAglPos.lon, a.lat, a.lon);
      a.__aglStationaryLive = Number.isFinite(a.speed) &&
        a.speed <= AGL_STATIONARY_MAX_SPEED_KMH &&
        movedAglM != null && movedAglM <= AGL_STATIONARY_JITTER_M;
      // Incremental: rebuilds run every poll over unchanged packets too —
      // only record a sample when this fix is new for this aircraft.
      if (!prevAglPos || prevAglPos.sourceTs !== a.receivedAtMs) {
        aglSamples.push({
          lat: a.lat, lon: a.lon,
          alt: Number.isFinite(a.altitude) ? a.altitude : null,
          agl: (a.agl != null && Number.isFinite(Number(a.agl))) ? Math.max(0, Number(a.agl)) : null,
          speed: Number.isFinite(a.speed) ? a.speed : null,
          climb: Number.isFinite(a.climb) ? a.climb : null,
          atMs: now,
          sourceTs: a.receivedAtMs
        });
        while (aglSamples.length > 2 && now - aglSamples[0].atMs > AGL_STATIONARY_WINDOW_S * 1000) aglSamples.shift();
        if (aglSamples.length > 24) aglSamples.shift();
        lastAglPosCache.set(a.address, aglSamples);
        // Freeze history (raw fix, event time): the 15-min AGL window above
        // is too short to prove a sparse PAW parked for hours.
        const freezeSamples = displayFreezeSamples.get(a.address) || [];
        freezeSamples.push({
          lat: a.lat, lon: a.lon,
          speed: Number.isFinite(a.speed) ? a.speed : null,
          atMs: Number.isFinite(a.receivedAtMs) ? a.receivedAtMs : now,
          sourceTs: a.receivedAtMs
        });
        while (freezeSamples.length > DISPLAY_FREEZE_MAX_SAMPLES) freezeSamples.shift();
        displayFreezeSamples.set(a.address, freezeSamples);
        if (displayFreezeSamples.size > 1024) {
          for (const [addr, arr] of displayFreezeSamples) {
            const lastAt = arr.length ? arr[arr.length - 1].atMs : NaN;
            if (!(now - lastAt <= DISPLAY_FREEZE_WINDOW_MS)) {
              displayFreezeSamples.delete(addr);
              displayFreezeAnchor.delete(addr);
            }
          }
        }
      }
    }

    applyCachedAircraftMeta(a);
    activeDeviceKeys.add(deviceGroupKey(a));

    if (getResolvedType(a) === 15) {
      const dispName = displayName(a), coordKey = a.lat.toFixed(4) + '_' + a.lon.toFixed(4);
      if (seenStations.has(dispName) || seenStations.has(coordKey)) {
        const existing = seenStations.get(dispName) || seenStations.get(coordKey);
        if (/^[0-9a-f]{6}$/.test(a.ddbId) && !/^[0-9a-f]{6}$/.test(existing.ddbId)) {
          a.weather = mergeWeather(existing.weather, a.weather);
          const idx = aircraft.indexOf(existing);
          if (idx > -1) aircraft[idx] = a;
          seenStations.set(dispName, a); seenStations.set(coordKey, a);
        } else {
          existing.weather = mergeWeather(existing.weather, a.weather);
        }
        continue;
      }
      seenStations.set(dispName, a); seenStations.set(coordKey, a);
    }
    aircraft.push(a);
  }

  for (const [id, cached] of lastKnownCache.entries()) {
    if (now - cached.timestamp > LAST_KNOWN_TTL_MS) { lastKnownCache.delete(id); continue; }
    const a = parseAprsLineCached(cached.raw, cached.timestamp);
    if (!a) continue;
    // Last-known entries are keyed by canonical hex, but older links may still
    // use a relay alias. Normalise before deciding whether live data supersedes it.
    const hexId = aircraftHexId(cached.hex_id) || aircraftHexId(id) || aircraftHexId(a.ddbId);
    if (hexId) {
      a.hexId = hexId;
      a.ddbId = hexId;
      a.id = hexId;
      a.address = hexId;
    } else {
      a.id = id;
      a.address = id;
    }
    // Once live data for this device arrives, the live packet supersedes it.
    if (aprsCache.has(a.address) || activeCacheIds.has(a.address) || activeDeviceKeys.has(deviceGroupKey(a))) continue;
    activeCacheIds.add(a.address);
    activeDeviceKeys.add(deviceGroupKey(a));
    a.aprsPacket = cached.raw;
    a.aprsReceivedAt = cached.received_at;
    a.receiptAtMs = Number(cached.receipt) > 0 ? Number(cached.receipt) : a.receivedAtMs;
    a.__lastKnown = true;
    applyCachedAircraftMeta(a);
    aircraft.push(a);
  }

  for (const cache of [lastAltCache, lastClimbCache, lastAglPosCache, aglStationaryCache]) {
    for (const id of cache.keys()) {
      if (!activeCacheIds.has(id)) cache.delete(id);
    }
  }

  for (const [id, cached] of telemetryCache.entries()) {
    if (now - cached.timestamp > wxTtlMs) { telemetryCache.delete(id); continue; }
    const tel = parseAprsLineCached(cached.raw, cached.timestamp);
    if (tel && tel.__telemetryOnly) telemetryOnly.push(tel);
  }

  const stationKeyToAircraft = new Map();
  for (const a of aircraft) {
    for (const k of getStationKeys(a)) {
      if (!stationKeyToAircraft.has(k)) stationKeyToAircraft.set(k, a);
    }
  }

  for (const tel of telemetryOnly) {
    if (tel.weather) {
      updateWeatherCache([tel.id, tel.address, tel.liveLabel], tel.weather, tel.receivedAtMs);
    }
    const target = stationKeyToAircraft.get(tel.address);
    if (target) {
      target.weather = mergeWeather(target.weather, tel.weather);
      updateWeatherCache(getStationKeys(target), target.weather, tel.receivedAtMs);
    }
  }

  const stations = aircraft.filter(a => getResolvedType(a) === 15);
  for (let i = 0; i < stations.length; i++) {
    for (let j = i + 1; j < stations.length; j++) {
      const s1 = stations[i], s2 = stations[j];
      // Degree prefilter: pairs beyond ~0.2 km cannot pass the haversine test.
      if ((s1.weather || s2.weather)
        && Math.abs(s1.lat - s2.lat) < 0.002 && Math.abs(s1.lon - s2.lon) < 0.004
        && haversineKm(s1.lat, s1.lon, s2.lat, s2.lon) < 0.2) {
        const combined = mergeWeather(s1.weather, s2.weather);
        s1.weather = combined ? { ...combined } : null;
        s2.weather = combined ? { ...combined } : null;
        if (combined) {
          updateWeatherCache(getStationKeys(s1), combined, Math.max(s1.receivedAtMs, s2.receivedAtMs));
          updateWeatherCache(getStationKeys(s2), combined, Math.max(s1.receivedAtMs, s2.receivedAtMs));
        }
      }
    }
  }

  for (const a of aircraft) {
    const keys = getStationKeys(a);
    if (a.weather) {
      updateWeatherCache(keys, a.weather, a.receivedAtMs);
    }
    const cachedWx = readCachedWeather(keys, now, wxTtlMs);
    if (cachedWx) {
      a.weather = mergeWeather(cachedWx, a.weather);
    } else {
      a.weather = sanitizeWeather(a.weather);
    }
  }

  // Merge Bircom Meshtastic nodes as a separate source.
  for (const a of bircomNodes) {
    if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    if (now - (a.receivedAtMs || 0) > maxAgeMs) continue;
    activeCacheIds.add(a.address);
    activeDeviceKeys.add(deviceGroupKey(a));
    aircraft.push(a);
  }

  // aprsCache is keyed by relay callsign, and competition members keep their
  // stale alias packets past the active window. Collapse entries belonging to
  // the same device so one aircraft never yields two cards/markers. Stations
  // keep the separate name/coordinate dedup in the loop above.
  const byDevice = new Map();
  const dedupedAircraft = [];
  for (const a of aircraft) {
    const key = deviceGroupKey(a);
    const idx = byDevice.get(key);
    if (idx === undefined || getResolvedType(a) === 15 || getResolvedType(dedupedAircraft[idx]) === 15) {
      byDevice.set(key, dedupedAircraft.length);
      dedupedAircraft.push(a);
      continue;
    }
    const prev = dedupedAircraft[idx];
    const aIsFresh = (Number(a.receivedAtMs) || 0) >= (Number(prev.receivedAtMs) || 0);
    dedupedAircraft[idx] = mergeDuplicateAircraftMeta(aIsFresh ? a : prev, aIsFresh ? prev : a);
  }
  aircraft = dedupedAircraft;

  // Stationary display freeze: pin displayLat/displayLon to the freeze
  // anchor for parked devices (consumers fall back to raw lat/lon).
  for (const a of aircraft) {
    const frozen = stationaryDisplayPosFor(a);
    if (frozen) { a.displayLat = frozen.lat; a.displayLon = frozen.lon; }
  }

  record24hAlerts(aircraft, now);
  checkPinnedNotifications();
}

function getStationReceptionStats(station) {
  const keys = getStationKeys(station);
  if (keys.size === 0) return { count: 0, best24h: null };
  let heard24h = 0, best24h = null;
  for (const k of keys) {
    const rec = stationStatsCache.get(k);
    if (!rec) continue;
    if (rec.heard_24h != null && rec.heard_24h > heard24h) heard24h = rec.heard_24h;
    if (rec.max_km > 0 && (!best24h || rec.max_km > best24h.max_km)) best24h = rec;
  }
  return { count: heard24h, best24h };
}

// Destination at a bearing/distance from a lat/lon, used to sample the
// reception circle as a real geodesic ring (also in 3D).
function stationRangePointKm(lat, lon, bearingDeg, km) {
  const R = 6371.0088;
  const delta = km / R;
  const theta = bearingDeg * Math.PI / 180;
  const phi1 = lat * Math.PI / 180;
  const lambda1 = lon * Math.PI / 180;
  const sinPhi2 = Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const lambda2 = lambda1 + Math.atan2(
    Math.sin(theta) * Math.sin(delta) * Math.cos(phi1),
    Math.cos(delta) - Math.sin(phi1) * sinPhi2
  );
  return [phi2 * 180 / Math.PI, ((lambda2 * 180 / Math.PI + 540) % 360) - 180];
}

function selectedStationVisuals() {
  const visuals = [];
  for (const [address, entry] of selectedTracks.entries()) {
    const station = findAircraftByAddress(address);
    if (!station || getResolvedType(station) !== 15) continue;
    const best = getStationReceptionStats(station).best24h;
    const km = Number(best?.max_km);
    if (!Number.isFinite(km) || km <= STATION_RANGE_MIN_KM) continue;
    if (!Number.isFinite(station.lat) || !Number.isFinite(station.lon)) continue;
    const haveFar = best && best.farthest_lat != null && best.farthest_lon != null
      && Number.isFinite(Number(best.farthest_lat)) && Number.isFinite(Number(best.farthest_lon));
    const ageSec = best?.ts ? Math.max(0, Math.floor(serverNow() / 1000 - Number(best.ts))) : null;
    visuals.push({
      address,
      color: entry.color || THEME.accent,
      lat: station.lat,
      lon: station.lon,
      km,
      farLat: haveFar ? Number(best.farthest_lat) : null,
      farLon: haveFar ? Number(best.farthest_lon) : null,
      label: String(best?.label || ''),
      ageSec
    });
  }
  return visuals;
}

function stationRangeSignature(visuals) {
  return visuals.map(v => [
    v.address, v.color, v.lat.toFixed(5), v.lon.toFixed(5), v.km,
    v.farLat, v.farLon, v.label, v.ageSec
  ].join('|')).join(';');
}

function syncStationRangeLayer() {
  stationRangeVisuals = selectedStationVisuals();
  const sig = stationRangeSignature(stationRangeVisuals);
  if (sig === stationRangeSig) return;
  stationRangeSig = sig;
  stationRangeLayer.clearLayers();
  const pane = stationRangePaneName();
  for (const v of stationRangeVisuals) {
    const age = v.ageSec == null ? '' : ` · ${fmtAge(v.ageSec)}`;
    const label = v.label ? ` · ${esc(v.label)}` : '';
    const tip = `Farthest heard (24h) · ${v.km.toFixed(1)} km${label}${age}`;
    L.circle([v.lat, v.lon], {
      pane, radius: v.km * 1000, color: v.color, weight: 2, opacity: 0.8,
      fillColor: v.color, fillOpacity: 0.06, dashArray: '5 5'
    }).bindTooltip(tip, { sticky: true }).addTo(stationRangeLayer);
    if (v.farLat != null && v.farLon != null) {
      L.polyline([[v.lat, v.lon], [v.farLat, v.farLon]], {
        pane, color: v.color, weight: 2, opacity: 0.9, dashArray: '3 5'
      }).bindTooltip(`Heard ${v.label ? esc(v.label) : 'aircraft'} at ${v.km.toFixed(1)} km`, { sticky: true })
        .addTo(stationRangeLayer);
    }
  }
  syncStationRange3D();
}

// 3D uses the same tube renderer as tracks. Points carry an explicit altitude
// of 0 so s3dRenderAltitude() lifts the ring/line to the terrain surface.
function stationRangeSegments() {
  if (!stationRangeVisuals.length) return [];
  const segments = [];
  for (const v of stationRangeVisuals) {
    if (v.farLat != null && v.farLon != null) {
      segments.push({
        points: [[v.lat, v.lon, 0], [v.farLat, v.farLon, 0]],
        color: v.color, opacity: 0.9, widthPx: 2
      });
    }
    const ring = [];
    for (let i = 0; i <= 72; i++) {
      const [lat, lon] = stationRangePointKm(v.lat, v.lon, i * 5, v.km);
      ring.push([lat, lon, 0]);
    }
    segments.push({ points: ring, color: v.color, opacity: 0.7, widthPx: 2 });
  }
  return segments;
}

function syncStationRange3D() {
  if (!map3dReady || !map3dActive) {
    s3dSetData(S3D_STATION_RANGE, S3D_EMPTY_FC);
    return;
  }
  const segments = stationRangeSegments();
  if (s3dArrowLayer?.lines?.stations) {
    s3dReplaceThreeLines(s3dArrowLayer.lines.stations, segments);
    s3dSetData(S3D_STATION_RANGE, S3D_EMPTY_FC);
    return;
  }
  const features = [];
  for (const seg of segments) {
    const f = s3dLineFeature(seg.points.map(s3dTrackPointCoords), seg.color);
    if (f) features.push(f);
  }
  s3dSetData(S3D_STATION_RANGE, s3dFeatureCollection(features));
}

function formatSnrHtml(snr) {
  if (snr == null) return '';
  if (snr === 0) return '0.0 dB';
  const cls = snr >= 25 ? 'snr-strong' : snr >= 12 ? 'snr-good' : 'snr-weak';
  const label = snr >= 25 ? 'Strong' : snr >= 12 ? 'Good' : 'Weak';
  return `${snr.toFixed(1)} dB <span class="snr-badge ${cls}">${label}</span>`;
}

// Leaflet's map pane is its own stacking context, which traps popups under map controls.
// Move the popup pane next to the other map overlays and follow the map pane's transform.
function raisePopupPane() {
  const pane = map.getPane('popupPane');
  const container = map.getContainer();
  if (!pane || !container || pane.parentElement === container) return;
  pane.classList.add('popup-pane-raised');
  container.appendChild(pane);
  syncRaisedPopupPane();
}

function syncRaisedPopupPane() {
  const pane = map.getPane('popupPane');
  const mapPane = map.getPane('mapPane');
  if (!pane || !mapPane) return;
  // Leaflet keeps the pane transform inline; reading it directly avoids a
  // getComputedStyle recalc on every call (this runs during pans/renders).
  // Fall back to computed style only when no inline transform is present.
  const transform = mapPane.style.transform || getComputedStyle(mapPane).transform;
  if (pane.style.transform !== transform) pane.style.transform = transform;
}

function visibleBottomBarEl() {
  const replay = $('replayBar');
  // A collapsed replay pill floats above the down-arrow button and does not
  // reserve or obscure bottom map space.
  if (replay?.classList.contains('show') && !replay.classList.contains('collapsed')) return replay;
  return null;
}

// Bottom edge of the map area that is safe for popups (above the replay bar).
function popupSafeBottom(mapRect) {
  const bar = visibleBottomBarEl();
  if (!bar) return null;
  return bar.getBoundingClientRect().top - mapRect.top - 8;
}

function panPopupInView(popupEl, center) {
  if (!popupEl) return;
  const mapRect = $('map').getBoundingClientRect();
  const popupRect = popupEl.getBoundingClientRect();
  const safeBottom = popupSafeBottom(mapRect);
  const margin = 8;
  let dx = 0, dy = 0;
  if (center) {
    const popupCenterX = popupRect.left - mapRect.left + popupRect.width / 2;
    const popupCenterY = popupRect.top - mapRect.top + popupRect.height / 2;
    const targetX = mapRect.width / 2;
    const targetY = safeBottom == null ? mapRect.height / 2
      : Math.max(popupRect.height / 2 + margin, Math.min(safeBottom / 2, safeBottom - popupRect.height / 2 - margin));
    dx = popupCenterX - targetX;
    dy = popupCenterY - targetY;
  } else if (safeBottom != null) {
    const overflow = popupRect.bottom - mapRect.top - safeBottom;
    if (overflow > 2) dy = overflow;
  }
  if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
  // Centering on open animates; later corrections apply immediately so the popup never sits over the bar.
  map.panBy([dx, dy], { animate: center });
}

function centerPopupInView(marker) {
  if (!marker || !marker.isPopupOpen()) return;
  panPopupInView(marker.getPopup()?.getElement(), true);
}

// Only the followed aircraft is kept centered on popup refresh. Selection no
// longer creates a single pop-up focus; every selected aircraft has a HUD.
function isFollowedMapMarker(marker) {
  if (!marker || replayActive) return false;
  const addr = marker._data?.address;
  return !!addr && followedAddress === addr;
}

// The latest list/selection (including a station chosen from the wind chip)
// gets its popup centered by translating the popup only. The map is already
// centered on that marker, so panning would move it away again.
function isActiveSelectionMarker(marker) {
  if (!marker || replayActive) return false;
  const addr = marker._data?.address;
  return !!addr && activeTrackAddress === addr;
}

// A focused aircraft stays at the map center. Shift only the popup element so
// it can open centered (and cover the marker) without panning the map away.
function centerFocusedPopupInView(marker) {
  if (!marker?.isPopupOpen?.()) return;
  const popupEl = marker.getPopup()?.getElement?.();
  if (!popupEl) return;
  const previousTranslate = popupEl.style.translate;
  // Measure the Leaflet-placed position, then offset only enough to centre the
  // popup. Keep any existing offset when the popup is already centred so a
  // later correction cannot accidentally clear it.
  popupEl.style.translate = '';
  const mapRect = $('map').getBoundingClientRect();
  const popupRect = popupEl.getBoundingClientRect();
  const safeBottom = popupSafeBottom(mapRect);
  const margin = 8;
  const targetX = mapRect.width / 2;
  const targetY = safeBottom == null ? mapRect.height / 2
    : Math.max(popupRect.height / 2 + margin, Math.min(safeBottom / 2, safeBottom - popupRect.height / 2 - margin));
  const dx = popupRect.left + popupRect.width / 2 - (mapRect.left + targetX);
  const dy = popupRect.top + popupRect.height / 2 - (mapRect.top + targetY);
  if (Math.abs(dx) < 4 && Math.abs(dy) < 4) {
    popupEl.style.translate = previousTranslate;
    return;
  }
  popupEl.style.translate = `${-dx}px ${-dy}px`;
}

function keepPopupAboveBottomBar(popupEl = $('map').querySelector('.leaflet-popup')) {
  panPopupInView(popupEl, false);
}

function keepOpenPopupAboveBar(marker) {
  if (!marker?.isPopupOpen()) return;
  requestAnimationFrame(() => {
    if (!marker.isPopupOpen()) return;
    if (isFollowedMapMarker(marker) || isActiveSelectionMarker(marker)) centerFocusedPopupInView(marker);
    else keepPopupAboveBottomBar(marker.getPopup()?.getElement());
  });
}

function signalBarsHtml(snr) {
  if (snr == null) return '';
  let bars = 0, cls = 'sig-weak';
  if (snr >= 25) { bars = 4; cls = 'sig-strong'; }
  else if (snr >= 18) { bars = 3; cls = 'sig-strong'; }
  else if (snr >= 12) { bars = 2; cls = 'sig-good'; }
  else if (snr > 0) { bars = 1; cls = 'sig-weak'; }
  const items = [1, 2, 3, 4].map(n => `<i${n <= bars ? ' class="on"' : ''}></i>`).join('');
  return `<span class="sig-bars ${cls}" title="Signal: ${snr.toFixed(1)} dB" aria-label="Signal ${snr.toFixed(1)} dB">${items}</span>`;
}

// CSS type-stripe values are var() references; resolve them to concrete hex
// so the marker fill and translucent halo can be emitted as inline vars.
function resolveCssColor(value, fallback = THEME.accent) {
  return s3dResolveColor(value, fallback);
}

// The marker body follows the aircraft type stripe. The focus/selected halo
// still follows the track colour so it matches the list dot and track line.
function markerColorStyle(color, haloColor = color) {
  const hex = /^#[0-9a-f]{6}$/i.test(String(color)) ? String(color) : THEME.accent;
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
  const t = getResolvedType(a);
  return (t === 15 || t === BIRCOM_TYPE) ? STATION_SEEN_FRESH_MS : LIVE_SEEN_FRESH_MS;
}
function liveSeenDotClass(a) {
  const ts = displaySeenMs(a);
  if (!Number.isFinite(ts) || ts <= 0) return 'stale';
  return Math.max(0, serverNow() - ts) < liveSeenDotFreshMs(a) ? 'fresh' : 'stale';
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
  if (getDisplayStatus(a) === 'Vehicle' || getResolvedType(a) === 21) return true;
  return getInferredStatus(a) === 'Driving';
}

// Walking-marker eligibility: device-reported Walking (FANET status) or
// inferred Walking (ground-level movement in the walking speed band).
// Stations never show it (mirrors inferActivityFor's type-15 exclusion);
// unlike cars, walkers are not grouped.
function walkingMarkerEligible(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return false;
  if (getResolvedType(a) === 15) return false;
  if (getDisplayStatus(a) === 'Walking') return true;
  return getInferredStatus(a) === 'Walking';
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
    .filter(a => a?.address && carMarkerEligible(a) && !s3dIsBulkPriority(a))
    .sort((x, y) => String(x.address).localeCompare(String(y.address)));
  const grouped = new Set();
  for (const rep of candidates) {
    if (grouped.has(rep.address)) continue;
    grouped.add(rep.address);
    let count = 1;
    const memberList = [rep.address];
    for (const a of candidates) {
      if (a === rep || grouped.has(a.address)) continue;
      if (distMeters(rep.lat, rep.lon, a.lat, a.lon) > DRIVE_GROUP_RADIUS_M) continue;
      const repSpeed = rep.speed != null ? Number(rep.speed) : NaN;
      const aSpeed = a.speed != null ? Number(a.speed) : NaN;
      if (Number.isFinite(repSpeed) && Number.isFinite(aSpeed) &&
          Math.abs(aSpeed - repSpeed) > DRIVE_GROUP_SPEED_TOLERANCE_KMH) continue;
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
    const n = String(displayName(a) || '').trim();
    if (!n) return '';
    // Address-like labels (93C7C6, PUR136555, unknown) identify a device,
    // not a pilot - never group on them.
    const flat = n.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (flat === canonicalAddress(a.address) || /^(?:[a-z]{2,5})?[0-9a-f]{6}$/.test(flat)) return '';
    return n.toLowerCase();
  };
  const candidates = (Array.isArray(list) ? list : [])
    .filter(a => a?.address && !taken.has(a.address) && getResolvedType(a) !== 15 &&
      Number.isFinite(a.lat) && Number.isFinite(a.lon) && !s3dIsBulkPriority(a))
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
      if (distMeters(cand.a.lat, cand.a.lon, other.a.lat, other.a.lon) > PILOT_GROUP_RADIUS_M) continue;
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
  const trackColor = selectedTracks.get(a.address)?.color || buddies.get(a.address)?.color || '';
  const selected = selectedTracks.has(a.address) ? 1 : 0;
  const starred = buddies.has(a.address) ? 1 : 0;
  const base = `${getResolvedType(a)}_${getDisplayStatus(a)}_${getInferredStatus(a)}_${a.course ?? ''}_${isEmergency(a) ? 1 : 0}_${trackColor}_${selected}_${starred}_${displayName(a)}_${liveSeenDotClass(a)}`;
  if (!focused) return base;
  const hudText = shouldShowLiveHud(a) ? liveFocusHudText(a) : 'none';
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
  if (a.address && typeof compIsRetrieve === 'function' && compIsRetrieve(a.address)) return null;
  if (!(getDisplayStatus(a) === 'Vehicle' || getResolvedType(a) === 21 || getInferredStatus(a) === 'Driving' || walkingMarkerEligible(a))) return null;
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
  const type = getResolvedType(a);
  const isRetrieve = !!(a?.address && typeof compIsRetrieve === 'function' && compIsRetrieve(a.address));
  const isVehicle = getDisplayStatus(a) === 'Vehicle' || type === 21;
  // Inferred Driving shows the same side-profile van SVG as device Vehicle.
  const isDriving = getInferredStatus(a) === 'Driving';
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
  const emergClass = isEmergency(a) ? ' emergency' : '';
  const focused = isLiveHudActive(a.address);
  const showHud = focused && shouldShowLiveHud(a);
  // Starred is a marker style of its own (halo + saved colour), not a
  // selection: it never implies a track, HUD or list selection.
  const selected = selectedTracks.has(a.address);
  const starred = buddies.has(a.address);
  const markerColor = resolveCssColor(isRetrieve ? '#f59e0b' : typeStripeColor(a), THEME.accent);
  const trackColor = selectedTracks.get(a.address)?.color || buddies.get(a.address)?.color || THEME.accent;
  const trackColorHex = resolveCssColor(trackColor, THEME.accent);
  const name = esc(displayName(a));
  const nameHtml = `<div class="glider-label has-seen-dot" title="${name}"><span class="label-name">${isRetrieve ? '🚐 ' : ''}${name}</span>${liveSeenDotHtml(a)}</div>`;
  let svgPath = ICONS.default;
  if (useVehicleSvg) {
    // Retrieve vans, vehicles and inferred drivers share the van/car SVG.
    svgPath = ICONS.vehicle;
  } else if (useWalkingSvg) {
    // FANET/inferred walkers: side-profile striding figure, rotated by
    // course-90 above so it points along the heading.
    svgPath = ICONS.walking;
  } else switch(type) {
    case 2: case 5: case 8: case 9: case 16: svgPath = ICONS.airplane; break;
    case 3: svgPath = ICONS.heli; break;
    case 4: case 7: svgPath = ICONS.para; break;
    case 6: svgPath = ICONS.hang; break;
    case 13: svgPath = ICONS.drone; break;
    case 11: case 12: svgPath = ICONS.balloon; break;
    case 15: svgPath = ICONS.tower; break;
    case BIRCOM_TYPE: svgPath = ICONS.bircom; break;
  }
  // Grouped marker (car or pilot): badge shows how many device IDs share it.
  const groupCount = Number(opts?.count) || 1;
  const countBadgeHtml = groupCount > 1 ? `<span class="car-count-badge">${groupCount}</span>` : '';
  return L.divIcon({
    className: `glider-icon${focused ? ' focused' : ''}${selected ? ' selected' : ''}${starred ? ' starred' : ''}`, iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -24],
    html: `<div class="glider-wrap${emergClass}${focused ? ' focused' : ''}${selected ? ' selected' : ''}${starred ? ' starred' : ''}" style="${markerColorStyle(markerColor, trackColorHex)}"><svg viewBox="0 0 24 24" style="transform:${svgTransform}${pictoTransform ? ';transition:none' : ''}" aria-hidden="true"><path d="${svgPath}"/></svg>${countBadgeHtml}${nameHtml}${showHud ? focusHudHtml(liveFocusHudText(a)) : ''}</div>`
  });
}

function markerRectsOverlap(a, b, pad = 0) {
  return !(a.right + pad < b.left || b.right + pad < a.left ||
           a.bottom + pad < b.top || b.bottom + pad < a.top);
}

// Label collision is layout-heavy. Keep it off the live tick unless the
// camera, marker set, or label-affecting state actually changed, and use a
// grid instead of comparing every label against every other marker.
const LABEL_GRID_PX = 120;
let labelRafId = null;
let labelForceUpdate = false;
let lastLabelKey = '';
let labelRectCacheKey = '';
const labelRectCache = new Map();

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
    const b = map.getBounds();
    bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
      .map(v => Number(v).toFixed(5)).join(',');
  } catch (e) {}
  const size = map.getSize ? map.getSize() : { x: 0, y: 0 };
  const parts = [
    map.getZoom(), size.x, size.y, bbox,
    markers.size, replayActive ? 1 : 0, followedAddress || ''
  ];
  let selected = '';
  for (const key of selectedTracks.keys()) selected += `${key},`;
  parts.push(selected);
  for (const [key, m] of markers) {
    parts.push(`${key}:${m._iconSig || ''}:${pinnedAircraft.has(key) ? 1 : 0}`);
  }
  if (replayActive) replayGroup.eachLayer(m => parts.push(`r:${m._replayId || ''}`));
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
  const barRect = visibleBottomBarEl()?.getBoundingClientRect();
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

  if (replayActive) {
    replayGroup.eachLayer(m => {
      collect(m, m._replayId === replayFollowAddress ? 4 : 0);
    });
    if (replayFocusMarker) collect(replayFocusMarker, 5);
  } else {
    for (const m of markers.values()) {
      const a = m._data;
      if (!a) continue;
      const priority = (isEmergency(a) ? 4 : 0) + (selectedTracks.has(a.address) ? 2 : 0) +
        (pinnedAircraft.has(a.address) ? 1 : 0) + (followedAddress === a.address ? 8 : 0);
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
  if (labelsMode === 'all') {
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

function popupRow(label, value) {
  if (value == null || String(value).trim() === '') return '';
  return `<div class="popup-value"><span>${esc(label)}</span><br><b>${esc(String(value))}</b></div>`;
}
function popupRowHtml(label, html) {
  if (!html) return '';
  return `<div class="popup-value"><span>${esc(label)}</span><br><b>${html}</b></div>`;
}

function popup(a) {
  const latStr = a.lat.toFixed(6), lonStr = a.lon.toFixed(6);
  const mapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(latStr + ',' + lonStr)}`;
  const posText = [latStr, lonStr, a.altitude != null ? fmtAltCompact(a.altitude) : ''].filter(Boolean).join(', ');
  const compInfo = compParticipantPopupInfo?.(a.address) || null;
  const positionRow = `<div class="popup-value popup-full"><span>${compInfo?.offline ? 'Last known position' : 'Position'}</span><br><a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:700;text-decoration:underline">${esc(posText)}</a></div>`;
  const statusText = getDisplayStatus(a);
  const inferredText = getInferredStatus(a);
  const wxText = formatWeatherHtml(a.weather, false);
  const weatherRow = wxText
    ? `<div class="popup-value popup-full"><span>Weather</span><br><b>${wxText}</b></div>`
    : '';
  const seenMs = displaySeenMs(a);
  const ageSec = Math.max(0, Math.floor((serverNow() - (seenMs || a.receivedAtMs)) / 1000));
  const lastSeenMs = seenMs
    || (Number.isFinite(Number(a.aprsReceivedAt)) ? Number(a.aprsReceivedAt) * 1000 : 0);
  const localClock = lastSeenMs ? formatClockAtZone(lastSeenMs)
    : (typeof a.aprsReceivedAt === 'string' ? a.aprsReceivedAt : '');
  const lastSeenClock = lastSeenClockText(lastSeenMs, a.lat, a.lon, localClock);
  const lastSeenText = lastSeenClock ? `${lastSeenClock} (${fmtAge(ageSec)})` : fmtAge(ageSec);
  const course = a.course != null && Number.isFinite(Number(a.course)) ? Number(a.course) : null;
  const courseValue = course != null
    ? `${Math.round(course)}° <span class="popup-course-arrow" style="transform:rotate(${course}deg)" aria-hidden="true">↑</span>`
    : null;

  const isStation = getResolvedType(a) === 15;
  const aglM = isStation ? null : approximateAglFor(a);
  const stationRows = [];
  if (isStation) {
    const rxStats = getStationReceptionStats(a);
    if (rxStats) {
      stationRows.push(popupRow('Aircraft heard', String(rxStats.count)));
      if (rxStats.best24h) {
        const bestAgeSec = Math.max(0, Math.floor((serverNow() / 1000) - rxStats.best24h.ts));
        stationRows.push(popupRow('Farthest heard (24h)', `${rxStats.best24h.max_km.toFixed(1)} km (${rxStats.best24h.label} · ${fmtAge(bestAgeSec)})`));
      }
    }
  }

  const baro = (!isStation && baroEnabled) ? barogramChart(a.address) : null;
  const baroVisible = !!baro;
  const detailRows = [
    popupRow('Aircraft type', typeName(a)),
    popupRow('Over-the-air Name', displayStreamName(a)),
    popupRow('Callsign / CN', a.callsign),
    popupRow('Registration', displayRegistration(a)),
    popupRow('Aircraft model', displayModel(a))
  ].join('');
  const rawSection = a.aprsPacket
    ? `<div class="popup-raw">${esc(a.aprsPacket)}</div>${a.aprsReceivedAt ? `<div class="muted">Recv: ${esc(a.aprsReceivedAt)}</div>` : ''}` : '';
  const detailsBlock = (detailRows.replace(/\s+/g, '') || rawSection)
    ? `<details class="popup-details" data-popup-details="1"><summary>Details & raw packet</summary><div class="popup-grid">${detailRows}</div>${rawSection}</details>`
    : '';
  const isBircom = getResolvedType(a) === BIRCOM_TYPE;
  const isStarred = buddies.has(a.address);
  // Popup actions for every aircraft popup (not just live competition
  // participants): add/remove Starred. The button uses the popup's generic
  // button styling; the active state is the standard button.active look.
  const starBtnHtml = `<button type="button"${isStarred ? ' class="active"' : ''} data-act="buddy" data-addr="${esc(a.address)}" title="${isStarred ? 'Remove from' : 'Add to'} Starred" aria-label="${isStarred ? 'Remove from' : 'Add to'} Starred" aria-pressed="${isStarred}">${isStarred ? '★' : '☆'}</button>`;
  const actionButtons = isStation
    ? `<button type="button" data-act="share" data-addr="${esc(a.address)}">🔗 Link</button>`
    : isBircom
      ? `${starBtnHtml}<button type="button" data-act="replay" data-addr="${esc(a.address)}" title="Replay this aircraft over the last 24 hours">⏱ Replay</button>
      <button type="button" data-act="bircom" data-addr="${esc(a.address)}" data-nodeid="${esc(String(a.bircomNodeId || a.address.replace(/^bircom:/,'')))}">↗ Bircom</button>
      <button type="button" data-act="sar" data-addr="${esc(a.address)}">📋 SAR</button>
      <button type="button" data-act="share" data-addr="${esc(a.address)}">🔗 Link</button>`
      : `${starBtnHtml}<button type="button" data-act="replay" data-addr="${esc(a.address)}" title="Replay this aircraft over the last 24 hours">⏱ Replay</button>
      <button type="button" data-act="sar" data-addr="${esc(a.address)}">📋 SAR</button>
      <button type="button" data-act="share" data-addr="${esc(a.address)}">🔗 Link</button>
      <button type="button" data-act="igc" data-addr="${esc(a.address)}">⬇ IGC</button>`;

  const telemetryRows = [
    positionRow,
    ...(isStation ? [] : [popupRow('~AGL', aglM == null ? 'N/A' : fmtAltValue(aglM))]),
    popupRow('Climb', a.climb != null ? fmtClimb(a.climb) : null),
    popupRow('Ground speed', a.speed != null ? fmtWindSpeed(a.speed) : null),
    popupRowHtml('Track Direction', courseValue),
    `<div class="popup-value popup-full popup-last-seen"><span>Last seen</span><b>${esc(lastSeenText)}</b></div>`,
    popupRowHtml('Signal (SNR)', formatSnrHtml(a.snr)),
    weatherRow,
    popupRow('Receiver', a.receiver),
    ...stationRows
  ].join('');

  const baroBlock = baroVisible
    ? `<div class="popup-baro">
        <div class="baro-head"><strong>${esc(baro.title)}</strong></div>
        <svg class="baro-svg popup-baro-svg" data-addr="${esc(a.address)}" viewBox="0 0 460 70" preserveAspectRatio="none" role="img" aria-label="Altitude profile: ${esc(baro.title)}" tabindex="0">${baro.svg}</svg>
      </div>`
    : '';

  return `<div class="popup-title"><span class="popup-name">${compInfo?.rank ? `#${compInfo.rank} ` : ''}${esc(displayName(a))}</span>${statusText ? `<span class="popup-status" style="color:${statusColor(a, statusText)}" title="${esc(statusText)}">${esc(statusText)}</span>` : ''}${inferredText ? `<span class="popup-status inferred" title="Inferred from recent fixes, speed, and terrain">${esc(inferredText)}</span>` : ''}${compInfo?.offline ? `<span class="popup-status">Last known</span>` : ''}</div>
    ${compInfo?.taskName ? `<div class="popup-comp-task">${esc(compInfo.taskName)}</div>` : ''}
    <div class="popup-actions">${actionButtons}</div>
    ${compInfo?.html || ''}
    <div class="popup-grid">${telemetryRows}</div>
    ${baroBlock}
    ${detailsBlock}`;
}

function refreshMarkerPopup(address, data = null) {
  const m = markers.get(address);
  if (!m || !m.isPopupOpen()) return;
  const a = data || m._data || aircraft.find(x => x.address === address);
  if (!a) return;
  const popupEl = m.getPopup()?.getElement();
  const detailsEl = popupEl?.querySelector('[data-popup-details]');
  if (detailsEl) m._detailsOpen = detailsEl.open;
  const html = popup(a);
  if (m._popupSig !== html) {
    m._popupSig = html;
    m.setPopupContent(html);
    keepOpenPopupAboveBar(m);
  }
  const newDetails = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
  if (newDetails) {
    newDetails.open = !!m._detailsOpen;
    newDetails.onTogglePopupDetails = newDetails.onTogglePopupDetails || (() => { m._detailsOpen = newDetails.open; keepOpenPopupAboveBar(m); });
    newDetails.removeEventListener('toggle', newDetails.onTogglePopupDetails);
    newDetails.addEventListener('toggle', newDetails.onTogglePopupDetails);
  }
}

function refreshOpenPopupForAddress(address) {
  const m = markers.get(address) || searchResultMarkers.get(address);
  if (!m || !m.isPopupOpen()) return;
  const html = popup(m._data);
  if (m._popupSig === html) return;
  m._popupSig = html;
  m.setPopupContent(html);
  if (m._trackerMarker) keepOpenPopupAboveBar(m);
  else if (isFollowedMapMarker(m) || isActiveSelectionMarker(m)) requestAnimationFrame(() => centerFocusedPopupInView(m));
  else requestAnimationFrame(() => centerPopupInView(m));
}

function refreshOpenSoundingPopups() {
  for (const p of openPopups) {
    const address = p?._source?._data?.address;
    if (address && selectedTracks.has(address)) refreshOpenPopupForAddress(address);
  }
  for (const key of map3dDomPopupState.keys()) {
    refresh3DPopup(key);
  }
}

let coverageLayerSig = '';
function updateCoverageLayer() {
  if (!map.hasLayer(coverageLayer)) {
    if (coverageLayerSig) { coverageLayer.clearLayers(); coverageLayerSig = ''; }
    return;
  }
  // Rebuilding every polyline/circle on each poll was the cost; this
  // signature (data + names + theme) makes unchanged polls no-ops.
  const parts = [`${THEME.accent}|${THEME.yellow}|${THEME.red}`];
  for (const a of aircraft) {
    const t = getResolvedType(a);
    if (t === 15) parts.push(`s|${a.address}|${Number(a.lat).toFixed(4)}|${Number(a.lon).toFixed(4)}|${displayName(a)}`);
    else if (a.snr != null) parts.push(`a|${a.address}|${a.snr}|${a.receiver || ''}|${Number(a.lat).toFixed(4)}|${Number(a.lon).toFixed(4)}|${displayName(a)}|${t}`);
  }
  const sig = parts.join(';');
  if (sig === coverageLayerSig) return;
  coverageLayerSig = sig;
  coverageLayer.clearLayers();
  const rxPos = new Map();
  for (const a of aircraft) {
    if (getResolvedType(a) === 15) {
      for (const k of getStationKeys(a)) rxPos.set(k, a);
    }
  }
  for (const a of aircraft) {
    if (a.snr == null || getResolvedType(a) === 15) continue;
    const color = a.snr >= 25 ? THEME.accent : a.snr >= 12 ? THEME.yellow : THEME.red;
    const rx = a.receiver ? rxPos.get(a.receiver.toLowerCase()) : null;
    if (rx) {
      const dist = fmtDistanceKm(haversineKm(rx.lat, rx.lon, a.lat, a.lon));
      L.polyline([[rx.lat, rx.lon], [a.lat, a.lon]], {
        color, weight: 2.5, opacity: 0.85, dashArray: '6 4'
      }).bindTooltip(`${esc(displayName(rx))} → ${esc(displayName(a))} · ${a.snr.toFixed(1)} dB · ${dist}`, { sticky: true })
        .addTo(coverageLayer);
    } else {
      L.circleMarker([a.lat, a.lon], {
        radius: 20, color, fillColor: color, fillOpacity: 0.22, weight: 2
      }).bindTooltip(`${esc(a.receiver || 'Receiver')} → ${esc(displayName(a))} · ${a.snr.toFixed(1)} dB`)
        .addTo(coverageLayer);
    }
  }
}

function getSelectedTypes() {
  const boxes = [...$('type').querySelectorAll('input[type="checkbox"]')];
  const allBox = boxes.find(b => b.value === 'all');
  if (!allBox || allBox.checked) return null;
  // 'comp' is an AND restriction (see compOnlyFilterActive), not a type.
  const chosen = new Set(boxes.filter(b => b.value !== 'all' && b.value !== 'comp' && b.checked).map(b => b.value));
  return chosen.size > 0 ? chosen : null;
}
function compOnlyFilterActive() {
  return !!$('type')?.querySelector('input[type="checkbox"][value="comp"]')?.checked;
}

function selectedTypeLabels() {
  const selected = getSelectedTypes();
  if (!selected) return [];
  return [...$('type').querySelectorAll('input[type="checkbox"]')]
    .filter(b => b.value !== 'all' && b.checked)
    .map(b => {
      const text = b.closest('label')?.querySelector('span')?.textContent || b.value;
      return String(text).trim();
    })
    .filter(Boolean);
}

// Count aircraft that are search-eligible and in the viewport but excluded by
// the type checkboxes. Search already bypasses type filters, so do not blame a
// type filter when a search term is hiding traffic.
function typeHiddenViewportCount(candidates = aircraft, bounds = null) {
  const selectedTypes = getSelectedTypes();
  if (!selectedTypes || $('search').value.trim()) return 0;
  const b = bounds || currentBounds();
  return (candidates || []).reduce((n, a) => {
    if (isEmergency(a) || !isInCurrentViewport(a.lat, a.lon, b, a.altitude)) return n;
    return matchesSelectedTypes(a, selectedTypes) ? n : n + 1;
  }, 0);
}

function showAllTypes() {
  const boxes = [...$('type').querySelectorAll('input[type="checkbox"]')];
  boxes.forEach(b => { b.checked = b.value === 'all'; });
  savedTypes = ['all'];
  saveMenuPrefs();
  redrawAllTracks();
  needMeta = true;
  render();
  showToast('Showing all aircraft types');
}

function matchesSelectedTypes(a, selectedTypes) {
  if (!selectedTypes) return true;
  const rType = getResolvedType(a);
  return (selectedTypes.has('glider') && rType === 1) ||
    (selectedTypes.has('hang') && rType === 6) ||
    (selectedTypes.has('para') && rType === 7) ||
    (selectedTypes.has('fanet') && isFanet(a) && rType !== 15) ||
    (selectedTypes.has('bircom') && rType === BIRCOM_TYPE) ||
    (selectedTypes.has('other') && rType !== 1 && rType !== 6 && rType !== 7 && rType !== 15 && rType !== BIRCOM_TYPE) ||
    (selectedTypes.has('station') && rType === 15) ||
    (selectedTypes.has('wx') && Boolean(a.weather));
}

function aircraftSearchTokens(q) {
  return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
}

// Search text is rebuilt for every aircraft on every filtered() pass (several
// per render); cache per object, invalidated whenever live data is rebuilt.
let searchTextEpoch = 0;
const searchTextCache = new WeakMap();
function aircraftSearchText(a) {
  const cached = searchTextCache.get(a);
  if (cached && cached.epoch === searchTextEpoch) return cached.text;
  const values = [displayName(a), a.streamName, a.callsign, a.registration,
    a.model, typeName(a), a.id, a.ognId, a.ddbId, a.address, a.liveLabel];
  for (const key of [a.address, a.ddbId, a.id, a.ognId]) {
    const cachedName = nameCache.get(String(key || '').trim().toLowerCase());
    if (cachedName) values.push(cachedName);
  }
  const text = values.filter(Boolean).map(v => String(v).toLowerCase()).join(' ');
  searchTextCache.set(a, { epoch: searchTextEpoch, text });
  return text;
}

function matchesAircraftSearch(a, q) {
  const tokens = aircraftSearchTokens(q);
  if (!tokens.length) return true;
  const text = aircraftSearchText(a);
  return tokens.every(token => text.includes(token));
}

function clearHashSelectionBypass() {
  // A shared/bookmarked aircraft is honored only until the user changes the
  // search or type filters. After that it must obey the same rules as everything
  // else, including last-known cache entries.
  pendingHashSelect = null;
  hashSelectAddress = null;
}

function filtered() {
  const q = $('search').value.trim().toLowerCase();
  const selectedTypes = getSelectedTypes();
  const hashBypass = pendingHashSelect && !q ? pendingHashSelect : null;
  const searchBypass = q ? null : oneTimeSearchBypass;
  return aircraft.filter(a => {
    if (a.address === hashBypass || searchBypass?.has(a.address)) return true;
    if (!matchesAircraftSearch(a, q)) return false;
    // An explicit search should find the aircraft even when its type is
    // unchecked in the preference filter; emergencies always stay visible.
    if (isEmergency(a) || q) return true;
    // Competition list filter: opt-in roster-only restriction (replaces the
    // removed automatic feeder-source marker filter).
    if (compOnlyFilterActive() && !compPilotIsInList(a.address)) return false;
    return matchesSelectedTypes(a, selectedTypes);
  });
}

function hasViewportSearchMatches(visible = null, bounds = null) {
  const rows = visible || filtered();
  const b = bounds || currentBounds();
  return rows.some(a => isInCurrentViewport(a.lat, a.lon, b, a.altitude));
}

function clearSearch24h() {
  search24hSeq++;
  search24hResults = [];
  for (const m of searchResultMarkers.values()) {
    forgetPopupForMarker(m);
    searchResultGroup.removeLayer(m);
  }
  searchResultMarkers.clear();
}

async function fetchSearch24h(q) {
  const key = q.trim().toLowerCase();
  const seq = ++search24hSeq;
  if (!key) { search24hResults = []; render(); return; }
  try {
    const res = await proxyFetch(`ogn-proxy.php?search=1&q=${encodeURIComponent(key)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('24h search failed');
    const data = await res.json();
    if (seq !== search24hSeq || $('search').value.trim().toLowerCase() !== key) return;
    search24hResults = (Array.isArray(data.results) ? data.results : []).map(r => {
      const a = parseAprsLine(String(r.raw || ''), (Number(r.timestamp) || 0) * 1000);
      if (!a || a.__telemetryOnly || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
      a.aprsPacket = String(r.raw || '');
      a.aprsReceivedAt = Number(r.timestamp) || 0;
      if (r.name) a.streamName = cleanName(r.name);
      if (r.callsign) a.callsign = String(r.callsign);
      if (r.registration) a.registration = String(r.registration);
      if (r.model) a.model = String(r.model);
      if (r.aircraft_type !== '') a.ddbAircraftType = String(r.aircraft_type);
      a.search24h = true;
      applyCachedAircraftMeta(a);
      return a;
    }).filter(Boolean);
    render();
  } catch (e) {
    if (seq === search24hSeq) { search24hResults = []; render(); }
  }
}

// Live packets and the 24h search can describe the same device under different
// relay IDs (FNT<hex> vs the callsign). Group by 24-bit hex when available so
// the list and marker layer show one aircraft per device.
// 24-bit device hex from an address. OGN addresses may carry a callsign or
// relay prefix in front of the hex (pgp66e4f5, FNT66E4F5), so accept a 2-5
// letter prefix - but never truncate a longer pure-hex id (aabbccdd is its own
// device, not bbccdd).
function aircraftHexId(value) {
  const s = String(value || '').trim().toLowerCase();
  if (/^[0-9a-f]{6}$/.test(s)) return s;
  if (/^[0-9a-f]+$/.test(s)) return '';
  const match = s.match(/^[a-z]{2,5}([0-9a-f]{6})$/);
  return match ? match[1] : '';
}

function canonicalAddress(address) {
  return aircraftHexId(address) || String(address || '').trim().toLowerCase();
}

function deviceGroupKey(a) {
  const hex = aircraftHexId(a?.ddbId) || aircraftHexId(a?.hexId) || aircraftHexId(a?.address) || aircraftHexId(a?.id);
  return hex ? 'hex:' + hex : 'id:' + canonicalAddress(a?.address || a?.id);
}

function effectiveSearch24hResults() {
  const liveByKey = new Map();
  for (const a of aircraft) {
    const key = deviceGroupKey(a);
    const prev = liveByKey.get(key);
    if (!prev || (a.receivedAtMs || 0) >= (prev.receivedAtMs || 0)) liveByKey.set(key, a);
  }
  return search24hResults.filter(r => {
    const live = liveByKey.get(deviceGroupKey(r));
    return !live || (Number(r.receivedAtMs) || 0) > (Number(live.receivedAtMs) || 0);
  });
}

// Per-tick memo: one render tick asks for the same addresses repeatedly (list
// rows, comp cards, selected set) and each uncached call is up to four linear
// scans (deviceGroupKey per item). Keyed on the aircraft/search-results array
// identities, which are reassigned on every poll/search load, so entries can
// never outlive the data they were resolved against. (Cache declared by
// the live-state block above initCompetitions — see addrFindCache there.)
function findAircraftByAddress(address) {
  const key = canonicalAddress(address);
  if (!key) return null;
  if (!addrFindCache || addrFindCache.aircraftRef !== aircraft || addrFindCache.searchRef !== search24hResults) {
    addrFindCache = { aircraftRef: aircraft, searchRef: search24hResults, map: new Map() };
  }
  if (addrFindCache.map.has(key)) return addrFindCache.map.get(key);
  const result = findAircraftByAddressUncached(key);
  if (addrFindCache.map.size > 5000) addrFindCache.map.clear();
  addrFindCache.map.set(key, result);
  return result;
}
function findAircraftByAddressUncached(key) {
  const direct = x => x.address === key || canonicalAddress(x.id) === key;
  const group = deviceGroupKey({ address: key });
  const byGroup = x => deviceGroupKey(x) === group;
  // Flymaster synthetic ids (fly7197_746823x) canonicalize to themselves
  // while the aircraft address is the CRC hex from its id token: match the
  // original callsign/packet so comp (fly-keyed) lookups find live aircraft.
  const byLabel = x => x.liveLabel && canonicalAddress(x.liveLabel) === key;
  const byPacket = x => String(x.aprsPacket || '').toLowerCase().startsWith(key + '>');
  const inAircraft = aircraft.find(direct) || aircraft.find(byGroup) || aircraft.find(byLabel) || aircraft.find(byPacket);
  if (inAircraft) return inAircraft;
  // Only pay for the 24h-search merge when the live list misses (it scans
  // every aircraft); with no active search results it is always empty.
  if (!search24hResults.length) return null;
  const searchResults = effectiveSearch24hResults();
  return searchResults.find(direct) || searchResults.find(byGroup) || searchResults.find(byLabel) || searchResults.find(byPacket) || null;
}

function ensureSearchResultMarker(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  let m = searchResultMarkers.get(a.address);
  if (!m) {
    m = L.marker([a.lat, a.lon], { icon: markerIcon(a), zIndexOffset: 1000 });
    m._searchResult = true;
    m._data = a;
    m._detailsOpen = false;
    m._popupSig = '';
    m.on('click', e => {
      if (measureMode) {
        if (e && typeof e.originalEvent !== 'undefined') L.DomEvent.stopPropagation(e.originalEvent);
        const data = m._data || a;
        const lat = Number.isFinite(data.lat) ? data.lat : m.getLatLng().lat;
        const lon = Number.isFinite(data.lon) ? data.lon : m.getLatLng().lng;
        addMeasurePoint(lat, lon);
        return;
      }
      toggleSelection(a.address, false);
    });
    m.on('popupopen', () => {
      const html = popup(m._data);
      if (m._popupSig !== html) {
        m._popupSig = html;
        m.setPopupContent(html);
      }
      const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
      if (d) {
        d.open = !!m._detailsOpen;
        d.onTogglePopupDetails = d.onTogglePopupDetails || (() => { m._detailsOpen = d.open; keepOpenPopupAboveBar(m); });
        d.removeEventListener('toggle', d.onTogglePopupDetails);
        d.addEventListener('toggle', d.onTogglePopupDetails);
      }
      requestAnimationFrame(() => {
        if (isFollowedMapMarker(m) || isActiveSelectionMarker(m)) centerFocusedPopupInView(m);
        else centerPopupInView(m);
      });
    });
    m.bindPopup(() => popup(m._data), { ...POPUP_OPTIONS, maxWidth: 360, autoPan: false, keepInView: false });
    setMeasurePopupDetached(m, measureMode);
    searchResultGroup.addLayer(m);
    searchResultMarkers.set(a.address, m);
  } else {
    m._data = a;
    if (m.getLatLng().lat !== a.lat || m.getLatLng().lng !== a.lon) {
      const pred = livePredictedNow(a);
      m._targetLat = pred.lat; m._targetLon = pred.lon;
      m._smoothFromLat = m.getLatLng().lat; m._smoothFromLon = m.getLatLng().lng;
      m._smoothStart = performance.now();
      ensureMarkerSmoothRaf();
    }
    m.setIcon(markerIcon(a));
  }
  return m;
}

// Sorting, signature building and HTML serialisation all ask for the same
// derived name/status facts for every row on each list rebuild. Cache them for
// one rebuild (live objects are recreated on each data tick anyway).
let rowFactsEpoch = 0;
const rowFactsCache = new WeakMap();
function aircraftRowFacts(a) {
  let f = rowFactsCache.get(a);
  if (f && f.epoch === rowFactsEpoch) return f;
  const status = getDisplayStatus(a);
  f = {
    epoch: rowFactsEpoch,
    name: displayName(a),
    registration: displayRegistration(a),
    model: displayModel(a),
    emergency: isEmergency(a),
    status,
    inferred: getInferredStatus(a),
    statusColor: statusColor(a, status),
  };
  rowFactsCache.set(a, f);
  return f;
}

// Age text is refreshed by the 1s ticker, so it is deliberately not part of
// this signature. Including wall-clock age would rebuild every row on each
// render even when the underlying aircraft data has not changed.
function rowSignature(a) {
  const track = selectedTracks.get(a.address);
  const f = aircraftRowFacts(a);
  const rType = getResolvedType(a);
  const rxStats = rType === 15 ? getStationReceptionStats(a) : null;
  return [
    a.address, f.name, f.registration, f.model, typeName(a),
    rType, f.emergency ? 1 : 0, a.altitude ?? '', a.speed ?? '', a.climb ?? '', a.snr ?? '',
    f.status, f.statusColor, f.inferred,
    track ? track.color : '', pinnedAircraft.has(a.address) ? 1 : 0,
    buddies.has(a.address) ? 1 : 0,
    compPilotIsInList(a.address) ? 1 : 0,
    compIsRetrieve(a.address) ? 1 : 0,
    (!!activeTask() && aircraftInActiveTaskArea(a)) ? 1 : 0,
    followedAddress === a.address ? 1 : 0,
    isLiveHudActive(a.address) ? 1 : 0,
    rxStats ? rxStats.count : '',
    a.weather ? JSON.stringify(a.weather) : '',
    a.receivedAtMs,
    a.receiptAtMs || '',
  ].join('\u0001');
}

function buildRowHtml(a, now, extraMetaHtml = '', beforeNameHtml = '', rowOpts = {}) {
  const { compactAge = false, afterAgeHtml = '' } = rowOpts || {};
  const seenMs = displaySeenMs(a) || a.receivedAtMs;
  const ageSec = Math.max(0, Math.floor((now - seenMs) / 1000));
  const f = aircraftRowFacts(a);
  const trackEntryKey = selectedTracks.has(a.address) ? a.address
    : (a.liveLabel && selectedTracks.has(canonicalAddress(a.liveLabel)) ? canonicalAddress(a.liveLabel) : a.address);
  const trackEntry = selectedTracks.get(trackEntryKey);
  // The row dot also surfaces a starred aircraft's colour when it has no
  // selected track: starring is independent of selection (no track, no HUD).
  const buddyEntry = buddies.get(a.address);
  const dotEntry = trackEntry || buddyEntry;
  const dotKey = trackEntry ? trackEntryKey : a.address;
  const isSelected = trackEntry ? ' selected' : '';
  const focusedClass = isLiveHudActive(a.address) ? ' focused' : '';
  const isPinned = pinnedAircraft.has(a.address);
  const pinnedClass = isPinned ? ' pinned' : '';
  const isBuddy = buddies.has(a.address);
  const buddyClass = isBuddy ? ' active' : '';
  const emergClass = f.emergency ? ' emergency' : '';
  const rType = getResolvedType(a);
  const statusText = f.status;
  const inferredText = f.inferred;
  const statusColorValue = f.statusColor;
  const stripeColor = typeStripeColor(a);
  const nameText = esc(f.name);
  const ageText = compactAge ? fmtAge(ageSec).replace(' ago', '') : fmtAge(ageSec);
  const ageAttrs = compactAge ? ' data-compact-age="1"' : '';

  const wxCompactHtml = a.weather ? formatWeatherHtml(a.weather, true) : '';
  const metrics = rType === 15
    ? []
    : [a.speed != null ? fmtWindSpeed(a.speed) : '', a.climb != null ? fmtClimb(a.climb) : ''].filter(Boolean);
  const wxListHtml = wxCompactHtml ? `<span class="wx-line">💨 ${wxCompactHtml}</span>` : '';
  const metricsHtml = metrics.length ? `<br>${metrics.join(' · ')}` : '';
  const statusHtml = statusText ? ` · <span style="color:${statusColorValue};font-weight:600">${esc(statusText)}</span>` : '';
  const inferredHtml = inferredText ? `<span class="inferred-status" title="Inferred from recent fixes, speed, and terrain">· ${esc(inferredText)}</span>` : '';
  const trackDotHtml = dotEntry
    ? `<input type="color" class="track-dot track-color-input" data-track-color="${esc(dotKey)}" value="${esc(dotEntry.color)}" title="Change ${trackEntry ? 'aircraft and track' : 'starred marker'} colour" aria-label="Change colour for ${nameText}">`
    : '';
  const inCompArea = !!activeTask() && aircraftInActiveTaskArea(a);
  const inCompList = compPilotIsInList(a.address);
  // Members keep an active flag wherever they are; non-members only get the
  // "add" affordance while inside the task area.
  const showCompBtn = (inCompList || inCompArea) && rType !== 15;
  const compBtnHtml = showCompBtn ? `<button type="button" class="buddy-btn${inCompList ? ' active' : ''}" data-comp-add="${esc(a.address)}" title="${inCompList ? 'Remove from competition list' : 'Add to competition list'}" aria-label="${inCompList ? 'Remove' : 'Add'} ${nameText} ${inCompList ? 'from' : 'to'} competition list" aria-pressed="${inCompList}">🏁</button>` : '';
  // Retrieval vehicle toggle next to the flag for anything inside the task area.
  const isRetrieve = compIsRetrieve(a.address);
  const retrieveBtnHtml = inCompArea && rType !== 15
    ? `<button type="button" class="buddy-btn comp-retrieve-btn${isRetrieve ? ' active' : ''}" data-comp-retrieve="${esc(a.address)}" title="${isRetrieve ? 'Remove retrieve vehicle' : 'Mark as retrieve vehicle'}" aria-label="${isRetrieve ? 'Unmark' : 'Mark'} ${nameText} ${isRetrieve ? 'as' : 'for'} retrieve" aria-pressed="${isRetrieve}">🚐</button>`
    : '';
  const buddyBtnHtml = `<button type="button" class="buddy-btn${buddyClass}" data-buddy="${esc(a.address)}" title="${isBuddy ? 'Remove' : 'Add'} ${nameText} ${isBuddy ? 'from' : 'to'} Starred" aria-label="${isBuddy ? 'Remove' : 'Add'} ${nameText} ${isBuddy ? 'from' : 'to'} Starred" aria-pressed="${isBuddy ? 'true' : 'false'}">${isBuddy ? '★' : '☆'}</button>${compBtnHtml}${retrieveBtnHtml}`;

  let rightColHtml = `${fmtAlt(a.altitude)}<div class="age-row">${signalBarsHtml(a.snr)}<span class="age" data-ts="${seenMs}"${ageAttrs}>${ageText}</span>${afterAgeHtml}</div>`;
  let altClass = 'alt';
  if (rType === 15) {
    altClass = 'alt station-alt';
    const rxStats = getStationReceptionStats(a);
    const heardCount = rxStats ? rxStats.count : 0;
    rightColHtml = `${esc(`24h · ${heardCount}`)}<div class="age-row">${signalBarsHtml(a.snr)}<span class="age" data-ts="${seenMs}"${ageAttrs}>${ageText}</span>${afterAgeHtml}</div>`;
  }
  // No per-card Follow button (removed Dec 16 2026): following is started
  // from the popup/HUD controls; the alt column is altitude + age only.

  const label = `${f.name} ${statusText ? '- ' + statusText : ''}${inferredText ? '- ' + inferredText : ''}`.trim();
  return `<div class="aircraft${emergClass}${pinnedClass}${isSelected}${focusedClass}" data-key="${esc(a.address)}" tabindex="0" role="option" aria-selected="${trackEntry ? 'true' : 'false'}" aria-label="${esc(label)}">
    <div class="stripe" style="background:${stripeColor}" title="${esc(typeName(a))}"></div><div><div class="callsign">${trackDotHtml}${beforeNameHtml}${nameText}<button type="button" class="pin-btn${pinnedClass}" data-pin="${esc(a.address)}" title="${isPinned ? 'Unpin' : 'Pin to top'}" aria-label="${isPinned ? 'Unpin' : 'Pin to top'} ${nameText}" aria-pressed="${isPinned ? 'true' : 'false'}">📌</button>${buddyBtnHtml}</div>
    <div class="meta">${esc([f.registration, f.model, typeName(a)].filter(Boolean).join(' · '))}${statusHtml}${inferredHtml}${metricsHtml}${wxListHtml}${extraMetaHtml || ''}</div></div>
    <div class="${altClass}">${rightColHtml}</div>
  </div>`;
}

let renderScheduled = false;
function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    render();
  });
}

function isUserInteractingWithList() {
  const ae = document.activeElement;
  return !!(ae && $('aircraftList').contains(ae));
}

function syncListFilterPill() {
  const pill = $('listFilterPill');
  const hint = $('listHint');
  const panel = $('listFilterPanel');
  if (!pill || !hint) return;
  const expanded = listHintExpanded;
  pill.setAttribute('aria-expanded', String(expanded));
  pill.title = expanded ? 'Hide filters' : 'Show filters';
  hint.hidden = !expanded || !hint.textContent.trim();
  if (panel) panel.hidden = !expanded;
}

function clearListHint() {
  const hint = $('listHint');
  if (hint) hint.textContent = '';
  listHintExpanded = false;
  syncListFilterPill();
}

function updateListHint(visible = null, bounds = null, candidates = null) {
  const hint = $('listHint');
  const q = $('search').value.trim();
  const rows = visible || filtered();
  const b = bounds || currentBounds();
  const visibleKeys = new Set(rows.map(a => a.address));
  const hiddenTracks = [...selectedTracks.keys()].filter(k => !visibleKeys.has(k));
  const outsideCount = rows.reduce((n, a) => n + (isInCurrentViewport(a.lat, a.lon, b, a.altitude) ? 0 : 1), 0);
  const parts = [];
  const hiddenByTypes = typeHiddenViewportCount(candidates || aircraft, b);
  if (hiddenByTypes) {
    const labels = selectedTypeLabels().join(' & ');
    parts.push(`Showing ${labels} only — ${hiddenByTypes} in view hidden by type filters.`);
  }
  if (q) parts.push(`Filtering by "${q}". Tracks are kept; hidden tracks may not be in list.`);
  const search24hCount = q ? effectiveSearch24hResults().length : 0;
  if (q && !hasViewportSearchMatches(rows, b) && search24hCount) {
    parts.push(`No matches in the current view; showing ${search24hCount} aircraft seen in the last 24 hours.`);
  }
  if (hiddenTracks.length) {
    const names = hiddenTracks.slice(0, 3).map(addr => {
      const a = aircraft.find(x => x.address === addr);
      return a ? displayName(a) : addr.toUpperCase();
    });
    parts.push(`${hiddenTracks.length} selected track${hiddenTracks.length > 1 ? 's' : ''} hidden by filter/search: ${names.join(', ')}${hiddenTracks.length > 3 ? '…' : ''}.`);
  }
  if (outsideCount) parts.push(`${outsideCount} aircraft outside the current map view; pan or zoom to see them.`);
  if (followedAddress && !visibleKeys.has(followedAddress)) {
    parts.push('Followed aircraft is currently outside current filter/view.');
  }
  hint.textContent = parts.join(' ');
  syncListFilterPill();
}

function renderEmergencyBanner(visible) {
  const emergencies = visible.filter(isEmergency);
  if (emergencies.length > 0) {
    const first = emergencies[0];
    const msg = `🚨 ${emergencies.length} Emergency: ${displayName(first)}`;
    const sig = `${first.address}|${emergencies.length}|${msg}`;
    if (emergencyBannerDismissedSig && emergencyBannerDismissedSig !== sig) emergencyBannerDismissedSig = null;
    if ($('emergencyBannerText').textContent !== msg) $('emergencyBannerText').textContent = msg;
    $('emergencyJump').dataset.addr = first.address;
    $('emergencyBanner').dataset.sig = sig;
    const showBanner = !emergencyBannerDismissedSig;
    $('emergencyBanner').classList.toggle('show', showBanner);
    $('mapWrap').classList.toggle('has-emergency', showBanner);
  } else {
    $('emergencyBanner').classList.remove('show');
    $('mapWrap').classList.remove('has-emergency');
    emergencyBannerDismissedSig = null;
  }
}

// Marker-group spiderfy (2D): temporary fan-out markers + legs around the
// representative while carGroupExpandedRep is set. 3D uses per-item screen
// offsets instead (see sync3DLive). Rebuilt here when the rep/member set or
// the rep's rounded position changes; collapsed by rep re-click, map click
// (non-marker), zoom, or when the group disappears from the live list.
function syncCarSpider() {
  const clearSpider = () => {
    if (carSpiderLayer) { try { map.removeLayer(carSpiderLayer); } catch (_) {} carSpiderLayer = null; }
    if (carSpiderLegs) { try { map.removeLayer(carSpiderLegs); } catch (_) {} carSpiderLegs = null; }
    carSpiderSig = '';
  };
  const rep = carGroupExpandedRep;
  if (!rep || map3dActive) { clearSpider(); return; }
  const members = lastCarGroups?.byRep?.get(rep) || [];
  const repA = aircraft.find(x => x.address === rep);
  if (!repA || members.length < 2) { carGroupExpandedRep = null; clearSpider(); return; }
  const sig = rep + '|' + members.join(',') + '|' + repA.lat.toFixed(4) + ',' + repA.lon.toFixed(4);
  if (sig === carSpiderSig && carSpiderLayer) return;
  clearSpider();
  carSpiderSig = sig;
  const repLL = L.latLng(repA.lat, repA.lon);
  const centrePt = map.latLngToContainerPoint(repLL);
  const others = members.filter(a => a !== rep);
  const radiusPx = others.length <= 2 ? 30 : others.length <= 5 ? 40 : 48;
  carSpiderLegs = L.layerGroup().addTo(map);
  carSpiderLayer = L.layerGroup().addTo(map);
  others.forEach((addr, i) => {
    const ma = aircraft.find(x => x.address === addr);
    if (!ma) return;
    const ang = (-90 + i * (360 / others.length)) * Math.PI / 180;
    const ll = map.containerPointToLatLng(L.point(centrePt.x + radiusPx * Math.cos(ang), centrePt.y + radiusPx * Math.sin(ang)));
    L.polyline([repLL, ll], { color: '#8aa2b5', weight: 1, opacity: 0.7 }).addTo(carSpiderLegs);
    const tm = L.marker(ll, { icon: markerIcon(ma, { count: 1 }), zIndexOffset: 1000 });
    tm.bindPopup(() => popup(ma), { ...POPUP_OPTIONS, maxWidth: 360, autoPan: false, keepInView: false });
    tm.on('click', () => {
      // Collapse first (removing this temp marker would kill its popup),
      // select the pilot (priority now ungroups it into a main marker),
      // then open that main marker's popup.
      carGroupExpandedRep = null;
      syncCarSpider();
      toggleSelection(addr, false);
      const mm = markers.get(addr);
      if (mm) {
        try { map.openPopup(popup(mm._data), mm.getLatLng(), { ...POPUP_OPTIONS, maxWidth: 360, autoPan: false, keepInView: false }); } catch (_) {}
      }
    });
    tm.addTo(carSpiderLayer);
  });
}
map.on('click', (e) => {
  if (!carGroupExpandedRep) return;
  if (e.originalEvent?.target?.closest?.('.leaflet-marker-icon')) return;
  carGroupExpandedRep = null;
  syncCarSpider();
});
map.on('zoomstart', () => {
  if (!carGroupExpandedRep) return;
  carGroupExpandedRep = null;
  syncCarSpider();
});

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
  const carGroups = isSpiderfied ? { reps: new Map(), members: new Set() } : allMarkerGroups(visible);
  lastCarGroups = carGroups;
  if (!isSpiderfied && carGroupExpandedRep && !carGroups.reps.has(carGroupExpandedRep)) carGroupExpandedRep = null;

  if (!isSpiderfied) {
    for (const [key, m] of markers) {
      if (!keep.has(key) || carGroups.members.has(key)) {
        forgetPopupForMarker(m);
        if (m._isEmergency) emergencyRemove.push(m);
        else clusterRemove.push(m);
        markers.delete(key);
      }
    }
  }

  visible.forEach(a => {
    const key = a.address;
    if (carGroups.members.has(key)) return;
    const emerg = isEmergency(a);
    const trackColor = selectedTracks.get(key)?.color || '';
    const focusedLive = isLiveHudActive(key);
    const groupCount = carGroups.reps.get(key) || 1;
    const iconSig = `${liveMarkerIconSig(a, focusedLive)}_cargrp${groupCount}`;
    // Stationary-freeze display position (raw a.lat/a.lon untouched).
    const dispLat = Number.isFinite(a.displayLat) ? a.displayLat : a.lat;
    const dispLon = Number.isFinite(a.displayLon) ? a.displayLon : a.lon;
    let m = markers.get(key);

    if (!m) {
      if (isSpiderfied && !emerg) return;
      m = L.marker([dispLat, dispLon], { icon: markerIcon(a, { count: groupCount }), zIndexOffset: emerg ? 1000 : (focusedLive ? 900 : 0) });
      m._iconSig = iconSig; m._isEmergency = emerg; m._trueLat = a.lat; m._trueLon = a.lon; m._data = a; m._trackerMarker = true;
      // Dead-reckoning state (shared with the 3D marker extrapolator): the
      // 2D marker glides between sparse packets instead of easing toward
      // each stale predicted point and stopping (stop-start judder).
      m.key = 'live:' + key; m.popupData = a;
      s3dSeedLiveExtrapolation(m, dispLat, dispLon, a.altitude, true);
      m.on('click', e => {
        if (measureMode) {
          if (e && typeof e.originalEvent !== 'undefined') L.DomEvent.stopPropagation(e.originalEvent);
          const data = m._data || a;
          const lat = Number.isFinite(data.lat) ? data.lat : m.getLatLng().lat;
          const lon = Number.isFinite(data.lon) ? data.lon : m.getLatLng().lng;
          addMeasurePoint(lat, lon);
          return;
        }
        const gc = lastCarGroups?.reps.get(key) || 1;
        if (gc > 1) {
          if (carGroupExpandedRep === key) {
            carGroupExpandedRep = null;
            syncCarSpider();
            // fall through: select + popup for the representative itself
          } else {
            carGroupExpandedRep = key;
            carSpiderZoom = map?.getZoom?.() ?? null;
            if (isSpiderfied) { try { clusterGroup.unspiderfy?.(); } catch (_) {} }
            syncCarSpider();
            requestAnimationFrame(() => { try { m.closePopup(); } catch (_) {} });
            return;
          }
        }
        toggleSelection(key, false);
      });
      m._detailsOpen = false;
      m._popupSig = '';
      m.on('popupopen', () => {
        const html = popup(m._data);
        if (m._popupSig !== html) {
          m._popupSig = html;
          m.setPopupContent(html);
        }
        const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
        if (d) {
          d.open = !!m._detailsOpen;
          d.onTogglePopupDetails = d.onTogglePopupDetails || (() => { m._detailsOpen = d.open; keepOpenPopupAboveBar(m); });
          d.removeEventListener('toggle', d.onTogglePopupDetails);
          d.addEventListener('toggle', d.onTogglePopupDetails);
        }
        requestAnimationFrame(() => {
        if (isFollowedMapMarker(m) || isActiveSelectionMarker(m)) centerFocusedPopupInView(m);
        else centerPopupInView(m);
      });
      });
      m.bindPopup(() => popup(m._data), { ...POPUP_OPTIONS, maxWidth: 360, autoPan: false, keepInView: false });
      // The position rAF parks itself while the popup holds the marker still;
      // restart it when reading is done so gliding resumes.
      m.on('popupclose', () => ensureMarkerSmoothRaf());
      setMeasurePopupDetached(m, measureMode);
      markers.set(key, m);
      if (emerg) emergencyAdd.push(m);
      else clusterAdd.push(m);
    } else {
      // Carry the eased bearing onto the fresh aircraft object before the icon
      // signature/HTML is computed; otherwise every poll rebuilt the icon at
      // the raw packet bearing and the rotation snapped back.
      if (Number.isFinite(m._displayCourse)) a.displayCourse = m._displayCourse;
      m._data = a;
      const moved = m._trueLat !== a.lat || m._trueLon !== a.lon;
      if ((!isSpiderfied || m._isEmergency) && moved) {
        // Seed the dead-reckoning state with the new packet (one-sided
        // correction, no positional snap); the rAF loop steps it per frame.
        if (m.key !== 'live:' + key) m.key = 'live:' + key;
        m.popupData = a;
        s3dSeedLiveExtrapolation(m, dispLat, dispLon, a.altitude);
        ensureMarkerSmoothRaf();
        m._trueLat = a.lat; m._trueLon = a.lon;
      }
      if (moved) {
        const trackEntry = selectedTracks.get(key);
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
          const fp = (followedAddress && canonicalAddress(followedAddress) === key)
            ? liveFollowDisplayPos(key) : null;
          const fix = [
            Number.isFinite(fp?.lat) ? fp.lat : (Number.isFinite(ex?.lat) ? ex.lat : dispLat),
            Number.isFinite(fp?.lon) ? fp.lon : (Number.isFinite(ex?.lon) ? ex.lon : dispLon),
            Number.isFinite(fp?.alt) ? fp.alt : (Number.isFinite(ex?.alt) ? ex.alt : a.altitude),
            Math.floor(a.receivedAtMs / 1000),
          ];
          trackEntry.points.push(fix);
          const cutoffSec = trackWindowCutoffSec(now, key);
          let trimmed = 0;
          while (trackEntry.points.length > LIVE_TRACK_MAX_POINTS ||
                 (trackEntry.points.length > 1 && Number(trackEntry.points[0][3] || 0) < cutoffSec)) {
            trackEntry.points.shift();
            trimmed++;
          }
          // Append-only fast path: a tail fix with no window trim or time gap
          // can extend the existing polyline instead of rebuilding every live
          // update. Any discontinuity keeps the full rebuild.
          const appended = !trimmed && appendLiveTrackTail(trackEntry, fix);
          if (!appended) {
            if (trackEntry.layer) map.removeLayer(trackEntry.layer);
            trackEntry.layer = buildTrackLayer(trackEntry.points, trackEntry.color);
            addTrackLayerIfVisible(key, trackEntry);
          }
          tracksChanged = true;
        }
      }
      if (!isSpiderfied && m._isEmergency !== emerg) {
        if (m._isEmergency) {
          emergencyRemove.push(m);
          clusterMoveIn.push(m);
        } else {
          clusterRemove.push(m);
          emergencyMoveIn.push(m);
        }
        m._isEmergency = emerg;
      }
      if ((!isSpiderfied || m._isEmergency) && m._iconSig !== iconSig) {
        m.setIcon(markerIcon(a, { count: groupCount })); m.setZIndexOffset(emerg ? 1000 : (focusedLive ? 900 : 0)); m._iconSig = iconSig;
      }
      refreshMarkerPopup(key, a);
    }

    if (followedAddress === key) centerOnFollowed();
  });

  // emergencyGroup is a plain L.layerGroup: it has addLayer/removeLayer,
  // unlike the markercluster group which also has the plural forms.
  for (const l of emergencyRemove) emergencyGroup.removeLayer(l);
  if (clusterRemove.length) clusterGroup.removeLayers(clusterRemove);
  if (clusterAdd.length) clusterGroup.addLayers(clusterAdd);
  for (const l of emergencyAdd) emergencyGroup.addLayer(l);
  if (clusterMoveIn.length) clusterGroup.addLayers(clusterMoveIn);
  for (const l of emergencyMoveIn) emergencyGroup.addLayer(l);
  syncCarSpider();
  return tracksChanged;
}

function renderAircraftList(listVisible, now) {
  $('listCount').textContent = listVisible.length;
  rowFactsEpoch++;
  const byName = (a, b) =>
    NAME_COLLATOR.compare(aircraftRowFacts(a).name, aircraftRowFacts(b).name);
  const byLatest = (x, y) =>
    (Number(y.receivedAtMs) || 0) - (Number(x.receivedAtMs) || 0);
  const statusSortCache = new WeakMap();
  const statusSortInfo = x => {
    const cached = statusSortCache.get(x);
    if (cached) return cached;
    const fanet = aircraftRowFacts(x).status;
    let info;
    if (fanet) {
      info = { rank: 0, text: fanet };
    } else {
      const inferred = aircraftRowFacts(x).inferred;
      // Stationary is not a useful activity label here; treat it like no
      // status so those rows order by last seen with the other blank rows.
      info = inferred && inferred !== 'Stationary'
        ? { rank: 1, text: inferred }
        : { rank: 2, text: '' };
    }
    statusSortCache.set(x, info);
    return info;
  };
  const sorted = listVisible.slice().sort((a, b) => {
    // Emergency rows stay first. The followed aircraft comes next, followed by
    // every aircraft with an active track; pinned rows and the selected sort
    // only order the remaining rows (and rows within each group).
    const ea = aircraftRowFacts(a).emergency ? 1 : 0, eb = aircraftRowFacts(b).emergency ? 1 : 0;
    if (ea !== eb) return eb - ea;
    const fa = followedAddress === a.address ? 1 : 0, fb = followedAddress === b.address ? 1 : 0;
    if (fa !== fb) return fb - fa;
    const ta = selectedTracks.has(a.address) ? 1 : 0, tb = selectedTracks.has(b.address) ? 1 : 0;
    if (ta !== tb) return tb - ta;
    const pa = pinnedAircraft.has(a.address) ? 1 : 0, pb = pinnedAircraft.has(b.address) ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (listSort === 'type') {
      const typeCmp = NAME_COLLATOR.compare(typeName(a), typeName(b));
      if (typeCmp) return typeCmp;
      return byName(a, b);
    }
    if (listSort === 'climb') {
      const climbValue = x => {
        if (x.climb == null) return null;
        const v = Number(x.climb);
        return Number.isFinite(v) ? v : null;
      };
      const ca = climbValue(a), cb = climbValue(b);
      if (ca === null && cb !== null) return 1;
      if (cb === null && ca !== null) return -1;
      if (ca !== null && cb !== null && ca !== cb) return cb - ca;
      return byName(a, b);
    }
    if (listSort === 'speed') {
      const speedValue = x => {
        if (x.speed == null) return null;
        const v = Number(x.speed);
        return Number.isFinite(v) ? v : null;
      };
      const sa = speedValue(a), sb = speedValue(b);
      if (sa === null && sb !== null) return 1;
      if (sb === null && sa !== null) return -1;
      if (sa !== null && sb !== null && sa !== sb) return sb - sa;
      return byName(a, b);
    }
    if (listSort === 'status') {
      const sa = statusSortInfo(a), sb = statusSortInfo(b);
      if (sa.rank !== sb.rank) return sa.rank - sb.rank;
      // Status-bearing rows stay alphabetical within their FANET/inferred
      // group. Rows with no status at all fall back to newest position first.
      if (sa.rank === 2) return byLatest(a, b) || byName(a, b);
      const statusCmp = NAME_COLLATOR.compare(sa.text, sb.text);
      if (statusCmp) return statusCmp;
      return byName(a, b);
    }
    if (listSort === 'latest') {
      return byLatest(a, b) || byName(a, b);
    }
    return byName(a, b);
  });

  const listEl = $('aircraftList');
  const prevScroll = listEl.scrollTop;
  const activeKey = (document.activeElement && listEl.contains(document.activeElement))
    ? (document.activeElement.closest('.aircraft')?.dataset.key || null)
    : null;

  if (!sorted.length) {
    const q = $('search').value.trim();
    const selectedTypes = getSelectedTypes();
    let title = 'No aircraft or stations in current map view.';
    let detail = 'Try panning/zooming, increasing the Active window, or changing filters.';
    let actions = `<button type="button" data-empty-act="reset">Reset filters</button>`;
    if (collectorPaused) {
      title = 'Collector paused (>2m old).';
      detail = 'No fresh positions are available. Check collector cron/process and data freshness.';
      actions = `<button type="button" data-empty-act="refresh">Refresh now</button>`;
    } else if (q || selectedTypes) {
      title = 'No matches for current filters/search.';
      detail = 'Clear search, show all types, or reset filters to see aircraft in the current map view.';
      actions =
        (q ? `<button type="button" data-empty-act="clear-search">Clear search</button>` : '') +
        (selectedTypes ? `<button type="button" data-empty-act="show-all">Show all types</button>` : '') +
        `<button type="button" data-empty-act="reset">Reset filters</button>`;
    } else if (aircraft.length === 0) {
      title = lastFetchOkAtMs ? 'No live traffic in this area right now.' : 'Waiting for live data…';
      detail = lastFetchOkAtMs ? 'Data source is connected, but nothing is in the current view/window.' : 'Connecting to the live feed. This may take a few seconds.';
      actions = `<button type="button" data-empty-act="refresh">Refresh now</button><button type="button" data-empty-act="reset">Reset filters</button>`;
    }
    listEl.innerHTML = `<div class="empty"><b>${esc(title)}</b><div>${esc(detail)}</div><div class="empty-actions">${actions}</div></div>`;
  } else {
    const existingRows = [...listEl.querySelectorAll('.aircraft[data-key]')];
    const existingMap = new Map(existingRows.map(r => [r.dataset.key, r]));
    // Cap rendered rows (zoomed-out views can hold thousands of aircraft;
    // building/keeping every row DOM node makes pan/zoom and polls jank).
    const cappedSorted = sorted.length > 500 ? sorted.slice(0, 500) : sorted;
    const truncated = cappedSorted.length < sorted.length;
    // Decide the structure BEFORE moving any node: rows appended to a fragment
    // are detached from the list, so checking children.length afterwards always
    // looked "changed" and every poll re-inserted every row (the fast path was
    // dead). Same key order + same truncation note means nothing structural.
    let changedStructure = existingRows.length !== cappedSorted.length
      || existingRows.some((r, i) => r.dataset.key !== cappedSorted[i].address)
      || truncated !== !!listEl.querySelector('.airspace-empty');
    const updates = [];
    cappedSorted.forEach(a => {
      const key = a.address;
      const sig = rowSignature(a);
      let row = existingMap.get(key);
      if (row) {
        // Age is refreshed in place by the 1s ticker, so an unchanged signature
        // means we can skip both HTML serialization and DOM replacement here.
        if (row.dataset.rowSig !== sig) {
          const tmp = document.createElement('div');
          tmp.innerHTML = buildRowHtml(a, now);
          const fresh = tmp.firstElementChild;
          fresh.dataset.rowSig = sig;
          row.replaceWith(fresh);
          row = fresh;
        }
        existingMap.delete(key);
      } else {
        const tmp = document.createElement('div');
        tmp.innerHTML = buildRowHtml(a, now);
        row = tmp.firstElementChild;
        row.dataset.rowSig = sig;
        changedStructure = true;
      }
      updates.push(row);
    });

    if (existingMap.size > 0) changedStructure = true;
    if (changedStructure) {
      const frag = document.createDocumentFragment();
      for (const row of updates) frag.appendChild(row);
      if (truncated) {
        const note = document.createElement('div');
        note.className = 'airspace-empty';
        note.textContent = `Showing ${cappedSorted.length} of ${sorted.length} aircraft — zoom in or search to narrow.`;
        frag.appendChild(note);
      }
      listEl.replaceChildren(frag);
    }

    // Restore focus/scroll to avoid disruption during periodic refresh.
    if (Math.abs(listEl.scrollTop - prevScroll) > 2) listEl.scrollTop = prevScroll;
    if (activeKey && !isUserInteractingWithList()) {
      const focusRow = listEl.querySelector(`.aircraft[data-key="${CSS.escape(activeKey)}"]`);
      if (focusRow && document.activeElement !== focusRow) focusRow.focus({ preventScroll: true });
    }
  }
}

function finishMarkerBookkeeping(consumedSearchBypass) {
  for (const [addr, m] of searchResultMarkers) {
    if (markers.has(addr)) {
      searchResultGroup.removeLayer(m);
      searchResultMarkers.delete(addr);
    }
  }

  if (pendingHashSelect && markers.has(pendingHashSelect)) {
    const target = pendingHashSelect;
    pendingHashSelect = null;
    if (!selectedTracks.has(target)) toggleSelection(target, false);
    revealMapForListAction();
    openAircraftOnMap(target);
  }
  for (const addr of consumedSearchBypass) oneTimeSearchBypass.delete(addr);
}

// Sidebar/comp renders cost tens of ms (list rebuild + address scans); running
// them on every live poll mid-gesture steals frames from the pan itself and
// reads as judder. While either camera is moving, render() defers and the
// moveend handlers (plus a 1.5 s staleness timer for continuous motion like
// chase/FPV) flush through renderNow(). Scoring is not lost: the flush
// re-evaluates against the then-current aircraft positions.
let renderPendingCamera = false;
let renderPendingTimer = null;
// cameraMovingNow() is defined with the fetchLive deferral below (mapMoving ||
// map3d.isMoving()); fetchLive already routes poll renders through it, this
// gate catches every other render() caller (selection, search, scheduleRender).
function deferRenderForCamera() {
  renderPendingCamera = true;
  if (renderPendingTimer == null) {
    renderPendingTimer = setTimeout(() => {
      renderPendingTimer = null;
      flushDeferredRender(true);
    }, 1500);
  }
}
function flushDeferredRender(force = false) {
  if (renderPendingTimer != null) {
    clearTimeout(renderPendingTimer);
    renderPendingTimer = null;
  }
  if (!renderPendingCamera) return;
  renderPendingCamera = false;
  if (!cameraMovingNow() || force) renderNow();
  else deferRenderForCamera();
}
function render() {
  if (replayActive) return;
  if (cameraMovingNow()) {
    deferRenderForCamera();
    return;
  }
  renderNow();
}
function renderNow() {
  const consumedSearchBypass = new Set(oneTimeSearchBypass);
  const visible = filtered();
  const bounds = currentBounds();
  const viewportList = visible.filter(a => isInCurrentViewport(a.lat, a.lon, bounds, a.altitude));
  const searchQ = $('search').value.trim();
  const search24h = searchQ ? effectiveSearch24hResults() : [];
  const useSearch24h = viewportList.length === 0 && search24h.length > 0;
  // Selected aircraft stay in the list even when they are outside the current
  // viewport or excluded by the type/search filter.
  const selectedList = [];
  for (const addr of selectedTracks.keys()) {
    const a = findAircraftByAddress(addr);
    if (a && !selectedList.includes(a)) selectedList.push(a);
  }
  // The 24h fallback is already driven by the search term, so do not hide its
  // results because of the type preference filter.
  const listVisible = useSearch24h ? search24h.slice() : viewportList.slice();
  for (const a of selectedList) {
    if (!listVisible.some(x => x.address === a.address)) listVisible.push(a);
  }
  const keep = new Set(visible.map(a => a.address));
  const now = serverNow();
  evaluateCompetitionStarts(aircraft, now);

  render24hAlertsSummary(now);
  renderBuddiesSummary(now);
  updateListHint(visible, bounds, aircraft);
  renderEmergencyBanner(visible);

  const tracksChanged = syncLiveMarkers(visible, keep, now);
  // Station decoration depends on both selection and fresh station stats.
  // Refresh it before 3D tracks so the tube groups see the same visual set.
  syncStationRangeLayer();
  // Several tracked aircraft can move on one live tick; sync the 3D tubes and
  // Vario legend once instead of once per appended track point.
  if (tracksChanged) {
    sync3DTracks();
    syncVarioLegend();
  }
  updateCoverageLayer();
  // Keep selected markers in the 3D sync even if a filter would hide them.
  const syncVisible = visible.slice();
  for (const a of selectedList) {
    if (!syncVisible.some(x => x.address === a.address)) syncVisible.push(a);
  }
  sync3DLive(syncVisible);
  // Task bulk spots: 2D state/count refresh (comp.js); 3D counts ride the
  // bulk-gated task sync (spot sig inside skips unchanged redraws). Optional
  // chaining: a stale cached comp.js (SW mismatch) must degrade, not throw
  // on every tick and freeze the render loop.
  refreshTaskBulk?.();
  if (map3dActive && s3dBulkZoomActive()) sync3DTask();
  renderAircraftList(listVisible, now);
  finishMarkerBookkeeping(consumedSearchBypass);
  if (profileOn) renderProfile();
  scheduleMarkerLabelUpdate();
  // Instrument HUD refresh for focused selections between follow ticks.
  syncWatchHud();
  syncCineButton();
}

$('alertsToggle').addEventListener('click', () => {
  alertsCollapsed = !alertsCollapsed;
  try { localStorage.setItem('ogn_alerts_collapsed', alertsCollapsed ? '1' : '0'); } catch (e) {}
  render24hAlertsSummary(serverNow());
});

$('alerts24hSummary').addEventListener('click', e => {
  const btn = e.target.closest('[data-alert-addr]');
  if (!btn) return;
  const addr = btn.dataset.alertAddr;
  if (addr) jumpToAlertAddress(addr);
});

$('buddiesToggle').addEventListener('click', () => {
  buddiesCollapsed = !buddiesCollapsed;
  try { localStorage.setItem('ogn_buddies_collapsed', buddiesCollapsed ? '1' : '0'); } catch (e) {}
  renderBuddiesSummary(serverNow());
});

function openBuddyFromSummary(address) {
  if (!address) return;
  const live = findAircraftByAddress(address);
  if (!live) {
    showToast('Added to Starred; not live in the current view.', 2600);
    return;
  }
  revealMapForListAction();
  openAircraftOnMap(address, live);
}

$('buddiesSummary').addEventListener('click', e => {
  const remove = e.target.closest('[data-remove-buddy]');
  if (remove) {
    e.stopPropagation();
    removeBuddy(remove.dataset.removeBuddy);
    return;
  }
  const row = e.target.closest('[data-buddy-addr]');
  if (row) openBuddyFromSummary(row.dataset.buddyAddr);
});

$('buddiesSummary').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const remove = e.target.closest('[data-remove-buddy]');
  if (remove) return; // native button click handles it
  const row = e.target.closest('[data-buddy-addr]');
  if (!row) return;
  e.preventDefault();
  openBuddyFromSummary(row.dataset.buddyAddr);
});

// One entry point for selecting a line from the aircraft list or the wind chip.
// The list adds a bypass while searching; the chip also bypasses type filters so
// a station named in the readings can always be selected directly.
function selectAircraftFromList(address, forceVisible = false, fallbackAircraft = null) {
  if (!address) return;
  if (forceVisible || $('search').value.trim()) oneTimeSearchBypass.add(address);
  toggleSelection(address, true, fallbackAircraft);
}

function onAircraftRowClick(e) {
  const emptyAct = e.target.closest('[data-empty-act]');
  if (emptyAct) {
    const act = emptyAct.dataset.emptyAct;
    if (act === 'reset') resetFilters();
    else if (act === 'clear-search') { $('search').value = ''; updateSearchUi(); clearSearch24h(); render(); }
    else if (act === 'show-all') showAllTypes();
    else if (act === 'fit') fitToResults();
    else if (act === 'refresh') fetchLive(true);
    return;
  }
  const pinBtn = e.target.closest('.pin-btn');
  if (pinBtn) {
    e.stopPropagation();
    togglePin(pinBtn.dataset.pin);
    return;
  }
  const followBtn = e.target.closest('.follow-btn');
  if (followBtn) {
    e.stopPropagation();
    toggleFollowFromList(followBtn.dataset.follow);
    return;
  }
  const compAddBtn = e.target.closest('[data-comp-add]');
  if (compAddBtn) {
    e.stopPropagation();
    toggleCompetitionPilot(compAddBtn.dataset.compAdd, e.target.closest('.aircraft')?.__compTaskId || undefined);
    return;
  }
  const retrieveBtn = e.target.closest('[data-comp-retrieve]');
  if (retrieveBtn) {
    e.stopPropagation();
    toggleCompetitionRetrieve(retrieveBtn.dataset.compRetrieve, e.target.closest('.aircraft')?.__compTaskId || undefined);
    return;
  }
  const buddyBtn = e.target.closest('.buddy-btn');
  if (buddyBtn) {
    e.stopPropagation();
    toggleBuddy(buddyBtn.dataset.buddy);
    return;
  }
  const row = e.target.closest('.aircraft');
  if (row) selectAircraftFromList(row.dataset.key, false, row.__compAircraft || null);
}
$('aircraftList').addEventListener('click', onAircraftRowClick);
// The sidebar Competition section renders the same unmodified aircraft cards,
// so the same delegated handler drives its buttons and row selection.
$('compLiveSummary')?.addEventListener('click', onAircraftRowClick);

// Colour pickers: the row's track dot sets the aircraft + solid-track colour,
// the Competition title dot sets the shared fleet colour.
function recolorTrack(address) {
  const entry = selectedTracks.get(address);
  if (!entry) return;
  if (entry.layer) { map.removeLayer(entry.layer); entry.layer = null; }
  if (Array.isArray(entry.points) && entry.points.length >= 2) {
    entry.layer = buildTrackLayer(entry.points, entry.color);
    addTrackLayerIfVisible(address, entry);
  }
  syncVarioLegend();
  sync3DTracks();
}
function onTrackColorChange(e) {
  const input = e.target.closest?.('[data-track-color]');
  if (!input) return;
  const addr = canonicalAddress(input.dataset.trackColor);
  const color = String(input.value || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) return;
  const entry = selectedTracks.get(addr);
  if (!entry) {
    // Starred-only row: the dot edits the star's saved colour, not a track.
    const buddy = buddies.get(addr);
    if (!buddy) return;
    buddy.color = color;
    saveBuddies();
    render();
    return;
  }
  entry.color = color;
  autoSelectedTracks.delete(addr); // a chosen colour is a manual selection
  customAircraftColors.set(addr, color);
  saveCustomAircraftColors();
  recolorTrack(addr);
  render();
}
function onCompStripeChange(e) {
  const input = e.target.closest?.('#compStripePicker');
  if (!input) return;
  const color = String(input.value || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(color)) return;
  compStripeColor = color;
  try { localStorage.setItem(COMP_STRIPE_COLOR_KEY, color); } catch (_) {}
  render();
}
for (const listEl of [$('aircraftList'), $('compLiveSummary')]) {
  listEl?.addEventListener('click', e => { if (e.target.closest?.('.track-color-input')) e.stopPropagation(); }, true);
  listEl?.addEventListener('keydown', e => { if (e.target.closest?.('.track-color-input')) e.stopPropagation(); }, true);
  listEl?.addEventListener('change', onTrackColorChange);
}
const compStripePicker = $('compStripePicker');
if (compStripePicker) {
  compStripePicker.value = compStripeColor;
  compStripePicker.addEventListener('click', e => e.stopPropagation());
  compStripePicker.addEventListener('change', onCompStripeChange);
}

function onAircraftRowKeydown(e) {
  const listEl = e.currentTarget;
  const row = e.target.closest('.aircraft');
  if (!row) return;
  if (e.key === 'Enter' || e.key === ' ') {
    const pinBtn = e.target.closest('.pin-btn');
    if (pinBtn) {
      e.preventDefault();
      togglePin(pinBtn.dataset.pin);
      return;
    }
    const followBtn = e.target.closest('.follow-btn');
    if (followBtn) {
      e.preventDefault();
      toggleFollowFromList(followBtn.dataset.follow);
      return;
    }
    const compAddBtn = e.target.closest('[data-comp-add]');
    if (compAddBtn) {
      e.preventDefault();
      toggleCompetitionPilot(compAddBtn.dataset.compAdd, row.__compTaskId || undefined);
      return;
    }
    const retrieveBtn = e.target.closest('[data-comp-retrieve]');
    if (retrieveBtn) {
      e.preventDefault();
      toggleCompetitionRetrieve(retrieveBtn.dataset.compRetrieve, row.__compTaskId || undefined);
      return;
    }
    const buddyBtn = e.target.closest('.buddy-btn');
    if (buddyBtn) {
      e.preventDefault();
      toggleBuddy(buddyBtn.dataset.buddy);
      return;
    }
    e.preventDefault();
    selectAircraftFromList(row.dataset.key, false, row.__compAircraft || null);
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const rows = [...listEl.querySelectorAll('.aircraft[data-key]')];
    const idx = rows.indexOf(row);
    if (idx === -1) return;
    const next = rows[e.key === 'ArrowDown' ? idx + 1 : idx - 1];
    if (next) next.focus();
  } else if (row.contains(e.target) && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();
    e.stopPropagation();
    toggleFollowFromList(row.dataset.key);
  } else if (row.contains(e.target) && (e.key === 'b' || e.key === 'B')) {
    e.preventDefault();
    e.stopPropagation();
    toggleBuddy(row.dataset.key);
  } else if (row.contains(e.target) && (e.key === 'c' || e.key === 'C')) {
    e.preventDefault();
    e.stopPropagation();
    const a = findAircraftByAddress(row.dataset.key);
    if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
    if (e.shiftKey) copySarInfo(a);
    else copyTextToClipboard(`${a.lat.toFixed(6)}, ${a.lon.toFixed(6)}`, 'Coordinates copied');
  }
}
$('aircraftList').addEventListener('keydown', onAircraftRowKeydown);
$('compLiveSummary')?.addEventListener('keydown', onAircraftRowKeydown);

document.addEventListener('click', e => {
  const btn = e.target.closest('.popup-actions button');
  if (!btn) return;
  const addr = btn.dataset.addr, act = btn.dataset.act;
  if (act === 'alert-sar') {
    const txt = btn.dataset.sar || '';
    if (!txt) return;
    navigator.clipboard.writeText(txt).then(() => { btn.textContent = '✓ Copied'; setTimeout(() => { btn.textContent = '📋 SAR'; }, 1500); }).catch(() => copyTextToClipboard(txt, 'SAR copied'));
    return;
  }
  if (act === 'replay') {
    if (!addr) return;
    replayFollowAddress = addr.toLowerCase();
    clear3DReplayFollowMarkers();
    replayOnlyFocus = true;
    replayDirection = 1;
    followCenteringPaused = false;
    syncReplayDirectionButton();
    syncRecenterButton();
    $('replaySlider').value = '0';
    lastReplayScrubValue = null;
    markers.get(addr)?.closePopup();
    setReplayMode(true, { startAtTrackStart: true, play: true });
    syncReplayFollowLabel();
    return;
  }
  if (act === 'buddy') {
    if (!addr) return;
    toggleBuddy(addr);
    refreshMarkerPopup(addr);
    return;
  }
  const a = aircraft.find(x => x.address === addr);
  if (act === 'track') {
    if (!addr) return;
    toggleSelection(addr, false);
    const m = markers.get(addr);
    const aa = aircraft.find(x => x.address === addr);
    if (m && aa && m.isPopupOpen()) {
      const d = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
      if (d) m._detailsOpen = d.open;
      const html = popup(aa);
      if (m._popupSig !== html) { m._popupSig = html; m.setPopupContent(html); keepOpenPopupAboveBar(m); }
      const nd = m.getPopup()?.getElement()?.querySelector('[data-popup-details]');
      if (nd) {
        nd.open = !!m._detailsOpen;
        nd.onTogglePopupDetails = nd.onTogglePopupDetails || (() => { m._detailsOpen = nd.open; });
        nd.removeEventListener('toggle', nd.onTogglePopupDetails);
        nd.addEventListener('toggle', nd.onTogglePopupDetails);
      }
    }
  } else if (act === 'share') {
    const base = getShareUrl();
    let url = base;
    if (addr) {
      const hashParts = (base.split('#')[1] || '').split(',');
      while (hashParts.length < 5) hashParts.push('');
      if (!hashParts[4]) hashParts[4] = getCurrentViewToken();
      hashParts[3] = encodeURIComponent(addr);
      url = `${base.replace(/#.*/, '')}#${hashParts.join(',')}`;
    }
    copyTextToClipboard(url, 'Link copied');
  } else if (act === 'bircom') {
    const nodeId = btn.dataset.nodeid || String(addr || '').replace(/^bircom:/, '');
    if (nodeId) window.open(`https://tracker.bircom.in/?nodeId=${encodeURIComponent(nodeId)}`, '_blank', 'noopener,noreferrer');
  } else if (act === 'sar' && a) {
    copySarInfo(a, btn);
  } else if (act === 'igc') {
    // Export always uses the full 24h fix history, independent of the map's
    // current track window and thinning.
    downloadIgc(addr);
  }
});




// Mirror ogn-proxy.php parse_bounds() so panning inside the same 0.1° cell
// doesn't trigger another request.
function thermalParamsForBounds(b) {
  const south = Math.max(-90, Math.min(90, Math.floor(b.getSouth() * 10) / 10));
  const north = Math.max(-90, Math.min(90, Math.ceil(b.getNorth() * 10) / 10));
  const rawWest = b.getWest(), rawEast = b.getEast();
  const wRaw = Math.floor(rawWest * 10) / 10;
  const eRaw = Math.ceil(rawEast * 10) / 10;
  const fullWorld = (rawEast - rawWest) >= 360 || (eRaw - wRaw) >= 360;
  let west, east;
  if (fullWorld) {
    west = -180; east = 180;
  } else if (eRaw < wRaw) {
    const viaEast = (eRaw + 360) - wRaw;
    const viaWest = wRaw - eRaw;
    if (viaWest < viaEast) {
      west = thermalNormLon(eRaw); east = thermalNormLon(wRaw);
    } else {
      west = thermalNormLon(wRaw); east = thermalNormLon(eRaw + 360);
    }
  } else {
    west = thermalNormLon(wRaw); east = thermalNormLon(eRaw);
  }
  return { south, north, west, east };
}

function isThermalLayer(layer) {
  return layer === thermalLayer || layer === thermal1hLayer;
}

function sync3DThermalsFromActive() {
  const points = [];
  for (const layer of [thermal1hLayer, thermalLayer]) {
    if (!map.hasLayer(layer)) continue;
    const pts = Array.isArray(layer._thermalPoints) ? layer._thermalPoints : [];
    for (const p of pts) points.push(p);
  }
  sync3DThermals(points);
}

async function fetchThermals(force = false, layer = null) {
  const layers = layer ? [layer] : [thermal1hLayer, thermalLayer];
  const b = thermalParamsForBounds(map.getBounds());
  for (const l of layers) {
    if (!isThermalLayer(l) || !map.hasLayer(l)) continue;
    const hours = Number(l._thermalHours) === 1 ? 1 : 6;
    const params = new URLSearchParams({
      thermals: '1', hours: String(hours),
      south: b.south.toFixed(1), north: b.north.toFixed(1),
      west: b.west.toFixed(1), east: b.east.toFixed(1)
    });
    const key = params.toString();
    if (!force && key === l._thermalBoundsKey) continue;
    l._thermalBoundsKey = key;
    try {
      const res = await proxyFetch(`ogn-proxy.php?${params}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        const pts = Array.isArray(data.points) ? data.points : [];
        l._thermalPoints = pts;
        l.setLatLngs(pts);
        sync3DThermalsFromActive();
      }
    } catch (e) { console.warn('thermal layer fetch failed', e); }
  }
}

// Two exclusive overlay groups (user decision): thermals 1h/6h, and clouds/radar.
// active at a time (user decision). Enabling one removes the others from the
// map AND unchecks their layers-control inputs — programmatic removeLayer
// alone can leave the Leaflet control boxes checked.
const THERMAL_EXCLUSIVE_LAYERS = [thermal1hLayer, thermalLayer];
const WEATHER_EXCLUSIVE_LAYERS = [cloudLayer, radarLayer];
function exclusiveGroupOf(layer) {
  if (THERMAL_EXCLUSIVE_LAYERS.includes(layer)) return THERMAL_EXCLUSIVE_LAYERS;
  if (WEATHER_EXCLUSIVE_LAYERS.includes(layer)) return WEATHER_EXCLUSIVE_LAYERS;
  return null;
}
function setExclusiveOverlay(activeLayer) {
  const group = exclusiveGroupOf(activeLayer);
  if (!group) return;
  for (const layer of group) {
    if (layer !== activeLayer && map.hasLayer(layer)) map.removeLayer(layer);
  }
}
// Leaflet's _onInputClick snapshots every checked input BEFORE adding layers,
// so removing a rival during overlayadd gets it re-added from the snapshot
// (the two then remove each other). Uncheck rivals in a capture-phase click
// listener instead — it runs before Leaflet's bubble handler on the input,
// so the snapshot only ever contains the clicked layer. Inputs live in
// _layerControlInputs keyed by stamp (there is no entry.input in 1.9).
layersControl.getContainer()?.querySelector('.leaflet-control-layers-overlays')
  ?.addEventListener('click', e => {
    const input = e.target;
    if (!input || input.type !== 'checkbox' || !input.checked) return;
    const active = [...THERMAL_EXCLUSIVE_LAYERS, ...WEATHER_EXCLUSIVE_LAYERS]
      .find(l => L.stamp(l) === Number(input.layerId));
    const group = active ? exclusiveGroupOf(active) : null;
    if (!group) return;
    for (const other of group) {
      if (other === active) continue;
      const rival = (layersControl._layerControlInputs || []).find(i => i.layerId === L.stamp(other));
      if (rival) rival.checked = false;
    }
  }, true);

map.on('overlayadd', e => {
  // Programmatic adds (saved prefs, hash restore): drop rival exclusive layers.
  // The control's own _update resyncs checkboxes from map state afterwards.
  if (exclusiveGroupOf(e.layer)) setExclusiveOverlay(e.layer);
  if (e.layer === atmosphereLayer) { atmosphereEnabled = true; apply3DProjectionAndSky(); }
  if (isThermalLayer(e.layer)) {
    fetchThermals(true, e.layer);
  }
  if (e.layer === coverageLayer) updateCoverageLayer();
  if (e.layer === windAloftLayer) { windAloftRenderKey = ''; fetchWindAloftGrid(true); updateWindAloftLayer(true); }
  if (e.layer === windFlowLayer) syncWindFlow();
  if (e.layer === airspaceLayer) sync3DAirspace();
  if (e.layer === getTaskLayer()) sync3DTask();
  if (e.layer === satelliteLabelsLayer) sync3DSatLabels();
  if (e.layer === cloudLayer) syncClouds3D();
  if (e.layer === radarLayer) syncRadar3D();
});

map.on('overlayremove', e => {
  if (e.layer === atmosphereLayer) { atmosphereEnabled = false; apply3DProjectionAndSky(); }
  if (isThermalLayer(e.layer)) { e.layer._thermalBoundsKey = ''; e.layer._thermalPoints = []; sync3DThermalsFromActive(); }
  if (e.layer === windAloftLayer) { windAloftLayer.clearLayers(); windAloftRenderKey = ''; window._windAloft3DGeoJSON = {type:'FeatureCollection',features:[]}; sync3DWindAloft(); updateWindAloftChip([]); }
  if (e.layer === windFlowLayer) syncWindFlow();
  if (e.layer === airspaceLayer) sync3DAirspace();
  if (e.layer === getTaskLayer()) sync3DTask();
  if (e.layer === satelliteLabelsLayer) sync3DSatLabels();
  if (e.layer === cloudLayer) syncClouds3D();
  if (e.layer === radarLayer) syncRadar3D();
});

setInterval(() => fetchThermals(true), 600000);

// Wind aloft sounding is point-based: the cache key mirrors ogn-proxy.php's
// rounded point/radius key so small pans reuse the same local payload.
function soundingDataIsFresh(data, key = null, maxAgeMs = 15 * 60 * 1000) {
  if (!data || data.available === false || data.error) return false;
  const generatedMs = Number(data.generated_at) * 1000;
  // generated_at comes from the server clock. Use the live payload's clock
  // offset so a skewed browser clock cannot mark every payload stale/fresh.
  const nowMs = typeof serverNow === 'function' ? serverNow() : Date.now();
  if (!Number.isFinite(generatedMs) || nowMs - generatedMs > maxAgeMs) return false;
  return key === null || data._key === key;
}

function soundingPointParams(lat, lon, radiusKm, atSecOverride) {
  const params = new URLSearchParams({
    sounding: '1',
    lat: Number(lat).toFixed(4),
    lon: thermalNormLon(Number(lon)).toFixed(4),
    radius_km: String(Math.round(Number(radiusKm)))
  });
  const atSec = atSecOverride !== undefined ? atSecOverride : windAloftAtSec;
  if (atSec > 0) params.set('at', String(Math.round(atSec)));
  return params;
}

function soundingPointKey(lat, lon, radiusKm) {
  return soundingPointParams(lat, lon, radiusKm).toString();
}

function windAloftSoundingKeyForView() {
  const c = map.getCenter();
  return soundingPointKey(c.lat, c.lng, windAloftLastPointRadius);
}

// Offset a coordinate by a distance on a bearing. Used for the DEM relief
// samples and for drawing the local wind circle.
function windAloftSpoke(lat, lon, bearingDeg, km) {
  const rad = bearingDeg * Math.PI / 180;
  const cosLat = Math.max(0.01, Math.cos(lat * Math.PI / 180));
  const dLat = (km / 111.32) * Math.cos(rad);
  const dLon = (km / (111.32 * cosLat)) * Math.sin(rad);
  return [Math.max(-85, Math.min(85, lat + dLat)), thermalNormLon(lon + dLon)];
}


async function windAloftTerrainForPoint(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { radiusKm: 10, mountainous: null, reliefM: null };
  }
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = windAloftTerrainCache.get(key);
  if (cached) return cached;
  const points = [[lat, lon]];
  for (let i = 0; i < 8; i++) {
    points.push(windAloftSpoke(lat, lon, i * 45, WIND_TERRAIN_SAMPLE_KM));
  }
  const elevations = await Promise.all(points.map(p => aglGroundElevationAsync(p[1], p[0])));
  const valid = elevations.filter(v => Number.isFinite(v));
  const reliefM = valid.length ? Math.max(...valid) - Math.min(...valid) : null;
  const mountainous = reliefM === null ? null : reliefM >= WIND_LOCAL_RELIEF_M;
  const result = { radiusKm: mountainous === false ? 25 : 10, mountainous, reliefM };
  // An unknown result is retryable: DEM tiles may still be loading. Only a
  // definite classification is cached, so a later refresh can widen flat land.
  if (mountainous !== null) {
    if (windAloftTerrainCache.size > 256) windAloftTerrainCache.clear();
    windAloftTerrainCache.set(key, result);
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

function soundingContextForAircraft(a) {
  if (!a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return null;
  if (!map.getBounds().contains([a.lat, a.lon])) return null;
  const key = windAloftSoundingKeyForView();
  if (!soundingDataIsFresh(lastSoundingData, key)) return null;
  const ceiling = Number.isFinite(lastSoundingData.thermal_ceiling_m) ? lastSoundingData.thermal_ceiling_m : null;
  const surface = lastSoundingData.surface || null;
  const cloud = surface && Number.isFinite(surface.lcl_msl_m) ? surface.lcl_msl_m : null;
  if (ceiling === null && cloud === null) return null;
  return { ceiling, cloud };
}

async function maybePrefetchSoundingForPopup(a) {
  if (!baroEnabled || !selectedTracks.has(a?.address)) return;
  if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return;
  const bounds = map.getBounds();
  if (!bounds.contains([a.lat, a.lon])) return;
  const center = map.getCenter();
  const params = soundingPointParams(center.lat, center.lng, windAloftLastPointRadius);
  const key = params.toString();
  if (soundingDataIsFresh(lastSoundingData, key) || soundingPopupPendingKey === key) return;

  soundingPopupPendingKey = key;
  const seq = ++soundingPopupFetchSeq;
  try {
    const res = await proxyFetch(`ogn-proxy.php?${params}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (seq !== soundingPopupFetchSeq || key !== windAloftSoundingKeyForView()) return;
    lastSoundingData = { ...data, _key: key };
    refreshOpenSoundingPopups();
  } catch (e) {
    // Sounding is optional context for the barogram; keep any previous payload.
  } finally {
    if (seq === soundingPopupFetchSeq) soundingPopupPendingKey = '';
  }
}

function soundingWindArrow(deg) {
  if (!Number.isFinite(deg)) return '·';
  const dirs = ['↑','↗','→','↘','↓','↙','←','↖'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function windAloftOverlayEnabled() {
  return !!(typeof windAloftLayer !== 'undefined' && map.hasLayer(windAloftLayer));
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
  const nlon = thermalNormLon(lon);
  if (w <= e) return nlon >= w && nlon <= e;
  return nlon >= w || nlon <= e;
}

function windAloftHasCenterCell() {
  const zoom = map.getZoom();
  if (zoom < 9) return false;
  const center = map.getCenter();
  const lat = center.lat, lon = center.lng;
  const cells = Array.isArray(windAloftGridData?.cells) ? windAloftGridData.cells : [];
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
  if (!force && windAloftGridData && Date.now() - windAloftGridFetchAt < 5 * 60 * 1000) return;
  // Share one in-flight request so overlayadd and the first render cannot race
  // ahead of the grid fetch and leave the availability regions blank.
  if (windAloftGridPromise) return windAloftGridPromise;
  windAloftGridPending = true;
  windAloftGridPromise = (async () => {
    try {
      const res = await proxyFetch('ogn-proxy.php?sounding_grid=1', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      windAloftGridData = data && Array.isArray(data.cells) ? data : { cells: [] };
      windAloftGridFetchAt = Date.now();
    } catch (e) {
      if (!windAloftGridData) windAloftGridData = { cells: [] };
    }
  })();
  try {
    await windAloftGridPromise;
  } finally {
    windAloftGridPending = false;
    windAloftGridPromise = null;
  }
}

// At low zoom a fixed 0.5° cell is only a few pixels wide and disappears under
// cluster icons. Aggregate the same data into larger visible regions while the
// worker grid/cache remains unchanged.
function windAloftOutlinePaneName() {
  const name = 'windAloftOutlinePane';
  if (!map.getPane(name)) {
    const pane = map.createPane(name);
    pane.classList.add('wind-aloft-outline-pane');
    // Above Leaflet's markerPane (600), below tooltips/popups, non-interactive.
    pane.style.zIndex = '620';
    pane.style.pointerEvents = 'none';
  }
  return name;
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
  const expanded = windAloftChipInfoOpen ? 'true' : 'false';
  return `<span class="wind-aloft-chip-actions">` +
    `<button type="button" class="wind-aloft-chip-info-btn${windAloftChipInfoOpen ? ' active' : ''}" data-chip-action="info" aria-expanded="${expanded}" aria-label="About these wind aloft estimates" title="About these estimates">${CHIP_INFO_ICON}</button>` +
    `<button type="button" class="wind-aloft-chip-collapse" data-chip-action="collapse" aria-label="Collapse wind aloft chip" title="Collapse">${CHIP_COLLAPSE_ICON_DOWN}</button>` +
    `</span>`;
}

function windAloftChipIconHtml() {
  return `<span class="wind-aloft-chip-title-icon">${WIND_ALOFT_ICON}</span>`;
}

function windAloftBuildSurfaceHtml(surface) {
  if (!surface) return '';
  const bits = [];
  const station = typeof surface.station === 'string' && surface.station ? surface.station : '';
  const stationId = String(surface?.station_id || '').trim().toLowerCase();
  const stationLat = Number(surface?.station_lat);
  const stationLon = Number(surface?.station_lon);
  const stationAttrs = `data-station-id="${esc(stationId)}"` +
    (Number.isFinite(stationLat) ? ` data-station-lat="${esc(stationLat.toFixed(6))}"` : '') +
    (Number.isFinite(stationLon) ? ` data-station-lon="${esc(stationLon.toFixed(6))}"` : '');
  if (station) {
    bits.push(stationId && /^[a-z0-9]+$/.test(stationId)
      ? `<button type="button" class="wind-aloft-chip-station" ${stationAttrs} title="Select station on tracker">${esc(station)}</button>`
      : `<span class="wind-aloft-chip-station">${esc(station)}</span>`);
  }
  const distance = fmtDistanceKm(surface.distance_km);
  if (distance) bits.push(distance);
  const temp = fmtTemp(surface.temp_c);
  if (temp) bits.push(temp);
  if (Number.isFinite(surface.humidity_pct) && surface.humidity_pct > 1 && surface.humidity_pct <= 100) {
    bits.push(`${Math.round(surface.humidity_pct)}% RH`);
  }
  if (Number.isFinite(surface.wind_dir) && Number.isFinite(surface.wind_kmh)) {
    const spd = fmtWindSpeed(surface.wind_kmh);
    if (spd) bits.push(`${soundingWindArrow(surface.wind_dir)} ${Math.round(surface.wind_dir)}° ${spd}`);
  }
  return bits.length ? `<div class="wind-aloft-chip-surface">${bits.join(' · ')}</div>` : '';
}

function windAloftBuildInfoHtml(data, surface, wide = false) {
  const notes = [
    SOUNDING_WIND_TIP,
    SOUNDING_CEILING_TIP,
    SOUNDING_CLOUD_TIP,
    '"low" means the estimate comes from a single aircraft with sparse turns and no independent cross-check; treat the direction and speed as rough guidance only. Low rows are dashed and marked "low".',
    'Radar/Clouds times in the chip are approximate imagery update times, not observation times.',
    'Estimates only — not a forecast. The chip refreshes every 5 minutes while Wind Aloft is on.'
  ];
  if (wide) {
    notes.push('Links jump to an area with recent wind evidence at zoom 9; shaded regions are coarse availability, not exact flight paths.');
  } else {
    const radiusKm = Number.isFinite(data?.radius_km) ? data.radius_km : windAloftLastPointRadius;
    if (Number.isFinite(radiusKm)) {
      notes.push(`Wind rows use only turn and climb samples within ${Math.round(radiusKm)} km of the map centre. Mountain terrain uses 10 km, flat terrain 25 km; shaded boxes are coarse availability only.`);
    }
    if (!surface) notes.push('No recent station weather in view for cloud base.');
  }
  return `<div class="wind-aloft-chip-info"${windAloftChipInfoOpen ? '' : ' hidden'}>` +
    `<strong>About these estimates</strong>${notes.map(note => `<p>${esc(note)}</p>`).join('')}</div>`;
}

function windAloftBuildReadingsHtml(data, reason) {
  const layers = Array.isArray(data?.layers) ? data.layers : [];
  const hasSounding = !!data && data.available !== false;
  const headBits = [];
  if (hasSounding && Number.isFinite(data.thermal_ceiling_m)) {
    headBits.push(`Thermal top ≈ ${fmtAltValue(data.thermal_ceiling_m)}`);
  }
  const surface = hasSounding ? data.surface || null : null;
  const cloudAgl = surface && Number.isFinite(surface.lcl_agl_m) ? fmtAltValue(surface.lcl_agl_m) : null;
  const cloudMsl = surface && Number.isFinite(surface.lcl_msl_m) ? fmtAltValue(surface.lcl_msl_m) : null;
  if (cloudAgl || cloudMsl) {
    const detail = cloudAgl && cloudMsl
      ? `${cloudAgl} AGL / ${cloudMsl} MSL`
      : cloudAgl ? `${cloudAgl} AGL` : `${cloudMsl} MSL`;
    headBits.push(`Cu base ≈ ${detail}`);
  }
  const head = headBits.length ? `<div class="wind-aloft-chip-meta">${esc(headBits.join(' · '))}</div>` : '';
  const radiusKm = Number.isFinite(data?.radius_km) ? data.radius_km : windAloftLastPointRadius;
  const scope = hasSounding && Number.isFinite(radiusKm)
    ? `last hour (${useImperialDistanceUnits() ? fmtDistanceKm(radiusKm) : `${Math.round(radiusKm)} km`})`
    : 'last hour';
  const winEndSec = Number.isFinite(data?.window_end) ? data.window_end : (windAloftAtSec > 0 ? windAloftAtSec : 0);
  const winLabel = winEndSec > 0
    ? new Date(winEndSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : 'latest';
  const nowSec = Math.floor((typeof serverNow === 'function' ? serverNow() : Date.now()) / 1000);
  const canStepBack = (windAloftAtSec === 0 || windAloftAtSec > nowSec - 3600) && windPrevSliceAvail !== false;
  const canStepFwd = windAloftAtSec > 0;
  const timeCtl = (canStepBack || canStepFwd)
    ? `<span class="wind-aloft-chip-time">${canStepBack ? '<button type="button" data-chip-action="wind-time-back" title="Earlier window (15 min steps)" aria-label="Earlier wind window">‹</button>' : ''}<span>${esc(winLabel)}</span>${canStepFwd ? '<button type="button" data-chip-action="wind-time-now" title="Latest window" aria-label="Latest wind window">›</button>' : ''}</span>`
    : '';
  const shell = `<div class="wind-aloft-chip-title"><span>${windAloftChipIconHtml()}Wind aloft <span>${esc(scope)}</span></span>${timeCtl}${windAloftChipActionsHtml()}</div>` +
    `${head}${windAloftBuildSurfaceHtml(surface)}`;
  const info = windAloftBuildInfoHtml(data, surface, false);
  if (!hasSounding || !layers.length) {
    const msg = reason || data?.reason || 'No wind aloft data for this area yet.';
    return `${shell}${windAloftOwmHtml()}<div class="wind-aloft-chip-empty">${esc(msg)}</div>${info}`;
  }
  const rows = layers.map(l => {
    const low = l.confidence === 'low' || l.single_aircraft === true;
    const arrow = Number.isFinite(l.dir_deg) ? soundingWindArrow(l.dir_deg) : '·';
    const dir = Number.isFinite(l.dir_deg) ? `${Math.round(l.dir_deg)}°` : '—';
    const spd = Number.isFinite(l.spd_kmh) ? fmtWindSpeed(l.spd_kmh) : '—';
    const alt = Number.isFinite(l.alt_m) ? fmtAltCompact(l.alt_m) : '—';
    const aircraft = Math.max(0, Math.round(l.aircraft || 0));
    const samples = Math.max(0, Math.round(l.samples || 0));
    const q = low
      ? `<span class="wind-aloft-low">low · ${aircraft}ac</span>`
      : `${aircraft}ac · ${samples}t`;
    return `<div class="wind-aloft-row${low ? ' low' : ''}">` +
      `<span class="wind-aloft-alt">${esc(alt)}</span>` +
      `<span class="wind-aloft-arrow" aria-hidden="true">${esc(arrow)}</span>` +
      `<span class="wind-aloft-dir">${esc(dir)}</span>` +
      `<span class="wind-aloft-spd">${esc(spd)}</span>` +
      `<span class="wind-aloft-q">${q}</span></div>`;
  }).join('');
  return `${shell}${windAloftOwmHtml()}<div class="wind-aloft-chip-meta">Wind sounding:</div><div class="wind-aloft-rows">${rows}</div>${info}`;
}

function windAloftRegionCenter(region) {
  if (region?.center && Number.isFinite(region.center.lat) && Number.isFinite(region.center.lon)) return region.center;
  return { lat: (region.south + region.north) / 2, lon: (region.west + region.east) / 2 };
}

function windAloftRegionHash(region) {
  const c = windAloftRegionCenter(region);
  return `#${c.lat.toFixed(4)},${c.lon.toFixed(4)},9`;
}

function windAloftRegionLabel(region) {
  const c = windAloftRegionCenter(region);
  const ns = c.lat >= 0 ? 'N' : 'S';
  const ew = c.lon >= 0 ? 'E' : 'W';
  return `${Math.abs(c.lat).toFixed(2)}°${ns} ${Math.abs(c.lon).toFixed(2)}°${ew}`;
}

function syncWindAloftChipLauncher(show) {
  const container = windAloftChipLauncherControl?.getContainer?.();
  if (container) container.hidden = !show;
}

function windAloftChipMapWrap() {
  return $('mapWrap') || document.getElementById('mapWrap');
}

function applyWindAloftChipPosition(el, pos) {
  const wrap = windAloftChipMapWrap();
  if (!wrap || !pos) return;
  const maxLeft = Math.max(4, wrap.clientWidth - el.offsetWidth - 4);
  const maxTop = Math.max(4, wrap.clientHeight - el.offsetHeight - 4);
  windAloftChipPos = {
    left: Math.min(maxLeft, Math.max(4, Number(pos.left) || 0)),
    top: Math.min(maxTop, Math.max(4, Number(pos.top) || 0))
  };
  el.style.left = `${windAloftChipPos.left}px`;
  el.style.top = `${windAloftChipPos.top}px`;
  el.style.transform = 'none';
}

function persistWindAloftChipPosition() {
  if (!windAloftChipPos) return;
  try {
    localStorage.setItem(WIND_CHIP_POS_STORAGE_KEY, JSON.stringify(windAloftChipPos));
  } catch (e) {}
}

// Keep the info button in a non-scrolling footer so it stays visible at the
// chip's bottom-right even when the readings/info body is taller than the
// chip's viewport-capped height.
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
  windAloftChipCollapsed = !!collapsed;
  try {
    localStorage.setItem('ogn_wind_aloft_chip_collapsed', windAloftChipCollapsed ? '1' : '0');
  } catch (e) {}
  const el = ensureWindAloftChip();
  if (el) el.hidden = windAloftChipCollapsed || !windAloftOverlayEnabled();
  syncWindAloftChipLauncher(windAloftChipCollapsed && windAloftOverlayEnabled());
  if (!windAloftChipCollapsed && windAloftOverlayEnabled()) {
    updateWindAloftChip(null, windAloftChipLastData);
  }
}

// A station named in the chip may no longer be in the live aircraft feed. Keep
// its sounding position so selection can still center the map and open a popup.
function windAloftChipStationFallback(btn) {
  const address = String(btn?.dataset?.stationId || '').trim().toLowerCase();
  const lat = Number(btn?.dataset?.stationLat);
  const lon = Number(btn?.dataset?.stationLon);
  if (!address || !/^[a-z0-9]+$/.test(address) || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const surface = windAloftChipLastData?.surface || null;
  const name = surface?.station || btn.textContent.trim() || address.toUpperCase();
  return {
    address,
    lat,
    lon,
    altitude: null,
    type: 15,
    liveLabel: address.toUpperCase(),
    streamName: name,
    name,
    callsign: '',
    registration: '',
    model: '',
    receiver: '',
    snr: null,
    receivedAtMs: Date.now(),
    aprsPacket: '',
    aprsReceivedAt: null,
    weather: sanitizeWeather({
      dir: surface?.wind_dir,
      spdKmh: surface?.wind_kmh,
      tempC: surface?.temp_c,
      humidityPct: surface?.humidity_pct
    })
  };
}

function ensureWindAloftChip() {
  let el = document.getElementById('windAloftChip');
  if (!el) {
    const wrap = $('mapWrap');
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
  if (!windAloftChipEventsBound) {
    el.addEventListener('click', event => {
      const stationBtn = event.target.closest?.('.wind-aloft-chip-station[data-station-id]');
      if (stationBtn && el.contains(stationBtn)) {
        event.preventDefault();
        event.stopPropagation();
        selectAircraftFromList(stationBtn.dataset.stationId, true, windAloftChipStationFallback(stationBtn));
        return;
      }
      const btn = event.target.closest?.('[data-chip-action]');
      if (!btn || !el.contains(btn)) return;
      if (btn.dataset.chipAction === 'wind-time-back' || btn.dataset.chipAction === 'wind-time-now') {
        const nowSec = Math.floor((typeof serverNow === 'function' ? serverNow() : Date.now()) / 1000);
        if (btn.dataset.chipAction === 'wind-time-now') {
          windAloftAtSec = 0;
        } else {
          const cur = windAloftAtSec > 0 ? windAloftAtSec : nowSec;
          windAloftAtSec = Math.max(nowSec - 3600, cur - 900);
        }
        windPrevSliceAvail = null;
        windPrevSliceKey = '';
        lastSoundingData = null;
        if (typeof updateWindAloftLayer === 'function') updateWindAloftLayer();
        return;
      }
      if (btn.dataset.chipAction === 'info') {
        windAloftChipInfoOpen = !windAloftChipInfoOpen;
        const info = el.querySelector('.wind-aloft-chip-info');
        if (info) info.hidden = !windAloftChipInfoOpen;
        btn.classList.toggle('active', windAloftChipInfoOpen);
        btn.setAttribute('aria-expanded', String(windAloftChipInfoOpen));
        if (windAloftChipPos) applyWindAloftChipPosition(el, windAloftChipPos);
      } else if (btn.dataset.chipAction === 'wind-wx') {
        windAloftWxOpen = !windAloftWxOpen;
        const body = el.querySelector('.wind-aloft-wx-body');
        if (body) body.hidden = !windAloftWxOpen;
        btn.classList.toggle('collapsed', !windAloftWxOpen);
        btn.setAttribute('aria-expanded', String(windAloftWxOpen));
        if (windAloftChipPos) applyWindAloftChipPosition(el, windAloftChipPos);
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
      const wrap = windAloftChipMapWrap();
      if (!wrap) return;
      event.preventDefault();
      event.stopPropagation();
      const wrapRect = wrap.getBoundingClientRect();
      const chipRect = el.getBoundingClientRect();
      windAloftChipDrag = {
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
      const drag = windAloftChipDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const wrap = windAloftChipMapWrap();
      if (!wrap) return;
      const maxLeft = Math.max(4, wrap.clientWidth - drag.width - 4);
      const maxTop = Math.max(4, wrap.clientHeight - drag.height - 4);
      windAloftChipPos = {
        left: Math.min(maxLeft, Math.max(4, drag.startLeft + event.clientX - drag.startX)),
        top: Math.min(maxTop, Math.max(4, drag.startTop + event.clientY - drag.startY))
      };
      el.style.left = `${windAloftChipPos.left}px`;
      el.style.top = `${windAloftChipPos.top}px`;
      el.style.transform = 'none';
    });
    const stopChipDrag = event => {
      const drag = windAloftChipDrag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      try { drag.handle.releasePointerCapture(event.pointerId); } catch (e) {}
      windAloftChipDrag = null;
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
      if (chip && !chip.hidden && windAloftChipPos) applyWindAloftChipPosition(chip, windAloftChipPos);
    });
    windAloftChipEventsBound = true;
  }
  return el;
}

// Probe whether the previous 15-min slice has sounding data at the centre;
// the chip's back stepper only shows when it does (proxy caches by 5-min
// at-bucket, so repeat probes are cheap).
async function probeWindPrevSlice() {
  try {
    const c = map.getCenter();
    const nowSec = Math.floor((typeof serverNow === 'function' ? serverNow() : Date.now()) / 1000);
    const curAt = windAloftAtSec > 0 ? windAloftAtSec : nowSec;
    const prevAt = curAt - 900;
    if (prevAt < nowSec - 3600) return;
    const params = soundingPointParams(c.lat, c.lng, windAloftLastPointRadius, prevAt);
    const key = params.toString();
    if (windPrevSliceKey === key && windPrevSliceAvail !== null) return;
    const seq = ++windSliceProbeSeq;
    const res = await proxyFetch(`ogn-proxy.php?${params}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (seq !== windSliceProbeSeq) return;
    const avail = !!(data && data.available !== false && Array.isArray(data.layers) && data.layers.length);
    if (windPrevSliceKey === key && windPrevSliceAvail === avail) return;
    windPrevSliceKey = key;
    windPrevSliceAvail = avail;
    updateWindAloftChip(null, windAloftChipLastData);
  } catch (_) {}
}

function updateWindAloftChip(regions = null, data = undefined) {
  const el = ensureWindAloftChip();
  if (!el) return;
  if (!windAloftOverlayEnabled()) {
    el.hidden = true;
    syncWindAloftChipLauncher(false);
    return;
  }
  if (data !== undefined) windAloftChipLastData = data;
  if (windAloftChipCollapsed) {
    el.hidden = true;
    syncWindAloftChipLauncher(true);
    return;
  }
  syncWindAloftChipLauncher(false);
  const bounds = map.getBounds();
  const zoomedIn = windAloftHasCenterCell();
  // Once we are in a region, show its readings instead of jump links/hints.
  if (zoomedIn) {
    el.classList.add('has-readings');
    el.setAttribute('aria-label', 'Wind aloft readings');
    fetchOwmWeather();
    probeWindPrevSlice();
    el.innerHTML = windAloftBuildReadingsHtml(data, data?.reason || null);
    wrapWindAloftChipScroll(el);
    el.hidden = false;
    if (windAloftChipPos) applyWindAloftChipPosition(el, windAloftChipPos);
    return;
  }
  el.classList.remove('has-readings');
  el.setAttribute('aria-label', 'Wind aloft region links');
  let list = regions;
  if (!Array.isArray(list)) {
    const view = { south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() };
    const cells = Array.isArray(windAloftGridData?.cells) ? windAloftGridData.cells : [];
    list = windAloftAggregateCells(cells.filter(cell => cell && windAloftBoundsIntersects(view, cell)), windAloftGridStepForZoom(map.getZoom()));
  }
  if (!list.length) { el.hidden = true; el.innerHTML = ''; return; }
  const links = list.map(region => {
    const label = windAloftRegionLabel(region);
    const href = windAloftRegionHash(region);
    return `<a class="wind-aloft-chip-link" href="${esc(href)}" title="Jump to ${esc(label)} at zoom 9">${esc(label)} ↗</a>`;
  }).join('');
  el.innerHTML = `<div class="wind-aloft-chip-title"><span>${windAloftChipIconHtml()}Wind aloft · ${list.length} region${list.length === 1 ? '' : 's'} <span>zoom in for readings</span></span>${windAloftChipActionsHtml()}</div>` +
    `<div class="wind-aloft-chip-links">${links}</div>${windAloftImageryHtml()}${windAloftBuildInfoHtml(null, null, true)}`;
  wrapWindAloftChipScroll(el);
  el.hidden = false;
  if (windAloftChipPos) applyWindAloftChipPosition(el, windAloftChipPos);
}

async function updateWindAloftLayer(force = false) {
  if (!windAloftOverlayEnabled()) return;
  await fetchWindAloftGrid(force);
  const bounds = map.getBounds();
  const zoomedIn = windAloftHasCenterCell();
  const view = { south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() };

  // Local readings are anchored at the map centre. Terrain relief picks the
  // radius: 10 km in mountains, 25 km in flat land, 10 km if DEM is missing.
  let point = null;
  let skey = '';
  if (zoomedIn) {
    point = map.getCenter();
    const terrain = await windAloftTerrainForPoint(point.lat, point.lng);
    windAloftLastPointRadius = terrain.radiusKm;
    skey = soundingPointKey(point.lat, point.lng, windAloftLastPointRadius);
  }
  const key = [view.south.toFixed(2), view.west.toFixed(2), view.north.toFixed(2), view.east.toFixed(2), Math.round(map.getZoom()), windAloftGridData?.generated_at || 0, skey].join('|');
  const detailStale = zoomedIn && !soundingDataIsFresh(lastSoundingData, skey, 5 * 60 * 1000);
  if (!force && !detailStale && key === windAloftRenderKey) { sync3DWindAloft(); return; }
  windAloftRenderKey = key;

  windAloftLayer.clearLayers();
  const features = [];
  const cells = Array.isArray(windAloftGridData?.cells) ? windAloftGridData.cells : [];
  const step = windAloftGridStepForZoom(map.getZoom());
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
      L.rectangle(rectBounds, { ...style, interactive: false }).addTo(windAloftLayer);
      L.rectangle(rectBounds, {
        color: style.color, weight: style.lineWidth, opacity: style.lineOpacity,
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: windAloftOutlinePaneName()
      }).addTo(windAloftLayer);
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

  const drawGridCircles = map.getZoom() >= 11;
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
      L.circle([lat, lon], { radius: radiusKm * 1000, ...style, interactive: false }).addTo(windAloftLayer);
      L.circle([lat, lon], {
        radius: radiusKm * 1000,
        color: style.color, weight: Math.max(2, style.weight || 1.1), opacity: Math.max(0.55, style.opacity || 0.4),
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: windAloftOutlinePaneName()
      }).addTo(windAloftLayer);
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [windAloftCircleRing(lat, lon, radiusKm)] },
        properties: { fillColor: style.fillColor, fillOpacity: Math.max(style.fillOpacity, 0.08), lineColor: style.color }
      });
    }
  }

  if (zoomedIn) {
    const params = soundingPointParams(point.lat, point.lng, windAloftLastPointRadius);
    let data = detailStale ? null : lastSoundingData;
    if (!data) {
      try {
        const res = await proxyFetch(`ogn-proxy.php?${params}`, { cache: 'no-store' });
        if (res.ok) {
          data = await res.json();
          lastSoundingData = { ...data, _key: skey };
          refreshOpenSoundingPopups();
        }
      } catch (e) {}
    }
    const drawGridCircles = map.getZoom() >= 11;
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
      const radiusKm = Number.isFinite(circleData.radius_km) ? circleData.radius_km : windAloftLastPointRadius;
      const lowOnly = circleData.layers.every(l => l.confidence === 'low' || l.single_aircraft === true);
      const style = lowOnly
        ? { color: '#d97706', weight: 1.2, opacity: 0.55, fillColor: '#d97706', fillOpacity: 0.06, dashArray: '5 4' }
        : { color: '#38bdf8', weight: 1.2, opacity: 0.45, fillColor: '#38bdf8', fillOpacity: 0.07 };
      L.circle([lat, lon], {
        radius: radiusKm * 1000, ...style, interactive: false
      }).addTo(windAloftLayer);
      L.circle([lat, lon], {
        radius: radiusKm * 1000,
        color: style.color, weight: Math.max(2, style.lineWidth || 1.2), opacity: Math.max(0.6, style.opacity || 0.4),
        dashArray: style.dashArray, fill: false, interactive: false,
        pane: windAloftOutlinePaneName()
      }).addTo(windAloftLayer);
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [windAloftCircleRing(lat, lon, radiusKm)] },
        properties: { fillColor: style.fillColor, fillOpacity: Math.max(style.fillOpacity, 0.08), lineColor: style.color }
      });
    }
  }

  window._windAloft3DGeoJSON = { type: 'FeatureCollection', features };
  sync3DWindAloft();
}

function maybeRefreshWindAloft() {
  if (!windAloftOverlayEnabled() || document.hidden || replayActive) return;
  if (!windAloftGridFetchAt || Date.now() - windAloftGridFetchAt >= 5 * 60 * 1000) {
    fetchWindAloftGrid(true).then(() => updateWindAloftLayer(true));
    return;
  }
  // The chip's detailed sounding has its own 5-minute clock, independent of
  // the coarse grid refresh, so an open local view keeps its readings current.
  const bounds = map.getBounds();
  if (windAloftHasCenterCell() &&
      !soundingDataIsFresh(lastSoundingData, windAloftSoundingKeyForView(), 5 * 60 * 1000)) {
    updateWindAloftLayer();
  }
}

const WIDE_VIEW_AREA = 100;
const LIVE_BBOX_PAD_FRACTION = 0.15;
const LIVE_BBOX_PAD_MIN_DEG = 0.08;
const LIVE_BBOX_PAD_MAX_LAT_DEG = 2;
const LIVE_BBOX_PAD_MAX_LON_DEG = 4;
let nextLivePollAtMs = 0;

// Small plain bounds object with the Leaflet getters used by the live fetch.
// Keeping west/east raw preserves the backend's antimeridian convention.
function makeViewBounds(south, north, west, east, source) {
  if (![south, north, west, east].every(Number.isFinite)) return null;
  if (north < south) [south, north] = [north, south];
  south = Math.max(-85, Math.min(85, south));
  north = Math.max(-85, Math.min(85, north));
  let spanLon = east - west;
  if (spanLon < 0) spanLon += 360;
  let centerLng = west + spanLon / 2;
  if (centerLng > 180) centerLng -= 360;
  else if (centerLng < -180) centerLng += 360;
  return {
    source,
    spanLat: Math.max(0, north - south),
    spanLon,
    getSouth: () => south,
    getNorth: () => north,
    getWest: () => west,
    getEast: () => east,
    getCenter: () => ({ lat: (south + north) / 2, lng: centerLng })
  };
}

function padViewBounds(b, source) {
  if (!b) return null;
  let south, north, west, east;
  try {
    south = b.getSouth(); north = b.getNorth();
    west = b.getWest(); east = b.getEast();
  } catch (err) {
    return null;
  }
  if (![south, north, west, east].every(Number.isFinite)) return null;
  const spanLat = Math.max(0, north - south);
  let spanLon = east - west;
  if (spanLon < 0) spanLon += 360;
  const padLat = Math.min(LIVE_BBOX_PAD_MAX_LAT_DEG,
    Math.max(LIVE_BBOX_PAD_MIN_DEG, spanLat * LIVE_BBOX_PAD_FRACTION));
  const padLon = Math.min(LIVE_BBOX_PAD_MAX_LON_DEG,
    Math.max(LIVE_BBOX_PAD_MIN_DEG, spanLon * LIVE_BBOX_PAD_FRACTION));
  return makeViewBounds(south - padLat, north + padLat, west - padLon, east + padLon, source);
}

// In 3D the Leaflet mirror can cover a much larger ground area than the pitched
// MapLibre camera. Poll the padded MapLibre bbox instead, and fall back to the
// Leaflet bbox whenever 3D is inactive, paused, or not ready.
function liveFetchBounds() {
  if (map3d && map3dActive && map3dReady && !map3dPaused) {
    let b = null;
    try { b = map3d.getBounds?.(); } catch (err) {}
    const padded = padViewBounds(b, 'maplibre');
    if (padded) return padded;
  }
  let b = null;
  try { b = map.getBounds(); } catch (err) {}
  if (!b) return null;
  return makeViewBounds(b.getSouth(), b.getNorth(), b.getWest(), b.getEast(), 'leaflet');
}

function currentViewArea() {
  const b = liveFetchBounds();
  if (!b) return WIDE_VIEW_AREA;
  return Math.max(0, b.spanLat) * Math.min(Math.max(0, b.spanLon), 360);
}

function livePollIntervalMs(area) {
  if (area >= 2000) return 20000;
  if (area >= 500) return 10000;
  if (area >= WIDE_VIEW_AREA) return 7000;
  return 3000;
}

function boundsMovedSignificantly(b) {
  if (!b || !lastMetaBounds) return true;
  const c = b.getCenter();
  const dLat = Math.abs(c.lat - lastMetaBounds.lat);
  const dLng = Math.abs(c.lng - lastMetaBounds.lng);
  const dSpan = Math.abs((b.getNorth() - b.getSouth()) - lastMetaBounds.spanLat);
  return dLat > 0.2 || dLng > 0.2 || dSpan > 0.25;
}

// Binary first, JSON fallback for hosts still serving the old proxy. The
// decoded object has the same shape either way, so nothing downstream changes.
async function readLivePayload(params, binary) {
  const query = new URLSearchParams(params);
  query.delete('live');
  query.delete('live_bin');
  query.set(binary ? 'live_bin' : 'live', '1');
  const response = await proxyFetch(`ogn-proxy.php?${query}`, { timeoutMs: PROXY_TIMEOUT_MS.live });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return binary ? decodeLiveTransport(await response.arrayBuffer()) : response.json();
}

// While the camera is moving, a poll's rebuild+render would jank the
// interaction. Data still rebuilds immediately; only the render is deferred
// (coalesced) until movement stops, capped at ~3 s so data never lags visibly.
let liveRenderPending = false;
function cameraMovingNow() {
  try {
    if (mapMoving) return true;
    if (map3d && typeof map3d.isMoving === 'function' && map3d.isMoving()) return true;
  } catch (e) {}
  return false;
}
function scheduleDeferredLiveRender() {
  if (liveRenderPending) return;
  liveRenderPending = true;
  const started = Date.now();
  const iv = setInterval(() => {
    if (!cameraMovingNow() || Date.now() - started > 3000) {
      clearInterval(iv);
      liveRenderPending = false;
      try { render(); } catch (err) { console.error('ogn-tracker deferred render error', err); }
    }
  }, 200);
}

async function fetchLive(force = false) {
  // Keep polling live data during replay: the Competition sidebar must show
  // realtime standings while replay scoring only drives the Top-10 panel.
  if (fetching || (document.hidden && !force)) return;
  const nowAttemptMs = Date.now();
  if (!force && nowAttemptMs < nextLivePollAtMs) return;
  nextLivePollAtMs = nowAttemptMs + livePollIntervalMs(currentViewArea());
  lastFetchAttemptAtMs = nowAttemptMs;
  fetching = true;
  try {
    const b = liveFetchBounds();
    if (!b) throw new Error('No view bounds available');
    const shouldFetchMeta = needMeta || boundsMovedSignificantly(b);
    const params = new URLSearchParams({
      south: (Math.floor(b.getSouth() * 10) / 10).toFixed(1),
      north: (Math.ceil(b.getNorth() * 10) / 10).toFixed(1),
      west: (Math.floor(b.getWest() * 10) / 10).toFixed(1),
      east: (Math.ceil(b.getEast() * 10) / 10).toFixed(1),
      window: $('markerWindow').value,
      meta: shouldFetchMeta ? '1' : '0'
    });
    // Use the server's name version as the cache key instead of a timestamp.
    // The proxy cache key already changes with names_updated, so browsers can
    // reuse the short public cache without holding stale names across updates.
    if (shouldFetchMeta && lastNameUpdated > 0) params.set('nv', String(lastNameUpdated));

    let payload = null;
    try {
      payload = await readLivePayload(params, true);
    } catch (e) {
      // Host without ?live_bin=1 (or a corrupt payload): same request in JSON.
      payload = await readLivePayload(params, false);
    }

    let serverNamesChanged = false;
    const namesUpdated = Number(payload.names_updated) || 0;
    if (namesUpdated && namesUpdated !== lastNameUpdated) {
      lastNameUpdated = namesUpdated;
      serverNamesChanged = true;
    }

    if (wasDisconnected) {
      wasDisconnected = false;
      applySavedMenuPrefs();
      syncUnitButtons();
      needMeta = true;
      // Shared standings may have advanced server-side while we were offline.
      refreshCompetitionOnReconnect();
    }

    if (payload.server_time) serverClockOffsetMs = (Number(payload.server_time) * 1000) - Date.now();
    syncClientsConnected(payload.clients_connected);
    const nowTick = serverNow();

    let nameChanged = false;
    let ddbChanged = false;
    const serverNames = payload.names && typeof payload.names === 'object' ? payload.names : null;
    if (payload.ddb && typeof payload.ddb === 'object') {
      for (const [id, info] of Object.entries(payload.ddb)) {
        if (setDdbCacheEntry(id, info)) ddbChanged = true;
      }
    }
    if (payload.station_stats && typeof payload.station_stats === 'object') {
      stationStatsCache.clear();
      for (const [id, st] of Object.entries(payload.station_stats)) stationStatsCache.set(id.toLowerCase(), st);
    }
    if (Array.isArray(payload.alerts_24h)) {
      alerts24hHistory.clear();
      for (const al of payload.alerts_24h) {
        if (al && al.address && al.status && al.ts && !/^need a ride/i.test(String(al.status))) {
          const addrKey = String(al.address).toLowerCase();
          const latVal = Number.isFinite(Number(al.lat)) ? Number(al.lat) : null;
          const lonVal = Number.isFinite(Number(al.lon)) ? Number(al.lon) : null;
          alerts24hHistory.set(addrKey, {
            address: addrKey,
            name: String(al.name || al.address).toUpperCase(),
            status: cleanAlertStatus(al.status),
            lastStatus: cleanAlertStatus(al.last_status || al.status),
            lat: latVal,
            lon: lonVal,
            alt: Number.isFinite(Number(al.alt)) ? Number(al.alt) : null,
            raw: String(al.raw || ''),
            tsMs: Number(al.ts) * 1000,
            firstTsMs: Number.isFinite(Number(al.first_ts)) && Number(al.first_ts) > 0
              ? Number(al.first_ts) * 1000 : Number(al.ts) * 1000,
            latestTsMs: Number.isFinite(Number(al.latest_ts)) ? Number(al.latest_ts) * 1000 : Number(al.ts) * 1000,
            normalAfter: Boolean(al.normal_after),
            alertStillOn: Boolean(al.alert_still_on)
          });
        }
      }
      save24hAlerts(nowTick);
    }

    const incoming = payload.packets && typeof payload.packets === 'object' ? payload.packets : {};
    const incomingIds = new Set(Object.keys(incoming));
    const rawNamedIds = new Set();
    let sawUnknown = false;
    const followedKey = followedAddress ? canonicalAddress(followedAddress) : null;
    let pruneIdx = 0;
    for (const existingId of aprsCache.keys()) {
      // Yield periodically so a Europe-scale payload (thousands of entries)
      // does not block input/camera handling in one long task.
      if ((++pruneIdx & 511) === 0) await new Promise(r => setTimeout(r, 0));
      if (incomingIds.has(existingId)) continue;
      const cached = aprsCache.get(existingId);
      const parsed = parseAprsLineCached(cached?.raw, cached?.timestamp);
      const hex = aircraftHexId(cached?.hex_id) || aircraftHexId(existingId)
        || aircraftHexId(parsed?.ddbId) || aircraftHexId(parsed?.address);
      // Keep tracked aircraft in the cache even when the live bbox no longer
      // covers them, so a selected/followed glider does not disappear (and fall
      // back to a generic marker) when the user zooms in.
      const keep = !!hex && (selectedTracks.has(hex) ||
        buddies.has(hex) || pinnedAircraft.has(hex) || followedKey === hex || compPilotIsInList(hex));
      if (!keep) aprsCache.delete(existingId);
    }
    // Index cached packets by device hex: a relay alias switch (FNT -> FLR)
    // otherwise leaves a second packet for the same aircraft alive forever for
    // competition members, producing a stale duplicate card.
    const cacheKeysByHex = new Map();
    for (const [cacheId, cached] of aprsCache) {
      const directHex = aircraftHexId(cached?.hex_id) || aircraftHexId(cacheId);
      const parsed = directHex ? null : parseAprsLineCached(cached?.raw, cached?.timestamp);
      const hex = directHex || aircraftHexId(parsed?.ddbId) || aircraftHexId(parsed?.address);
      if (!hex) continue;
      if (!cacheKeysByHex.has(hex)) cacheKeysByHex.set(hex, []);
      cacheKeysByHex.get(hex).push(cacheId);
    }
    let incomingIdx = 0;
    for (const [id, pkt] of Object.entries(incoming)) {
      if ((++incomingIdx & 511) === 0) await new Promise(r => setTimeout(r, 0));
      if (!knownIds.has(id)) sawUnknown = true;
      knownIds.set(id, nowAttemptMs);
      const tsMs = (Number(pkt.timestamp) || Math.floor(Date.now() / 1000)) * 1000;
      const prev = aprsCache.get(id);
      const raw = pkt.raw || '';
      const deviceId = String(pkt.hex_id || pkt.device_id || '');
      const incomingHex = aircraftHexId(deviceId) || aircraftHexId(id);
      if (incomingHex) {
        for (const otherId of cacheKeysByHex.get(incomingHex) || []) {
          if (otherId === id) continue;
          const other = aprsCache.get(otherId);
          if (other && tsMs > (Number(other.timestamp) || 0)) aprsCache.delete(otherId);
        }
      }
      const streamName = extractStreamName(raw);
      if (streamName) rawNamedIds.add(id);
      if (streamName && nameCache.get(id) !== streamName) {
        nameCache.set(id, streamName);
        nameChanged = true;
      }
      // Alias switches must not lose an over-the-air name: keep it under the
      // stable device hex as well as the raw callsign.
      if (streamName && deviceId && nameCache.get(deviceId) !== streamName) {
        nameCache.set(deviceId, streamName);
        nameChanged = true;
      }
      // Receipt time (display ages only): when the server first stored this
      // fix. Falls back to the event timestamp on older payloads/OGN.
      const receiptMs = Number(pkt.received) > 0 ? Number(pkt.received) * 1000 : tsMs;
      if (!prev || prev.timestamp !== tsMs || prev.raw !== raw || prev.receipt !== receiptMs) {
        aprsCache.set(id, {
          raw,
          hex_id: deviceId,
          received_at: HMS_FORMAT.format(receiptMs),
          timestamp: tsMs,
          receipt: receiptMs
        });
      }
    }

    const incomingTel = payload.telemetry && typeof payload.telemetry === 'object' ? payload.telemetry : {};
    const incomingTelIds = new Set(Object.keys(incomingTel));
    for (const existingTelId of telemetryCache.keys()) {
      if (!incomingTelIds.has(existingTelId)) telemetryCache.delete(existingTelId);
    }
    for (const [id, pkt] of Object.entries(incomingTel)) {
      const tsMs = (Number(pkt.timestamp) || Math.floor(Date.now() / 1000)) * 1000;
      const raw = pkt.raw || '';
      const streamName = extractStreamName(raw);
      if (streamName) rawNamedIds.add(id);
      if (streamName && nameCache.get(id) !== streamName) {
        nameCache.set(id, streamName);
        nameChanged = true;
      }
      const prev = telemetryCache.get(id);
      if (!prev || prev.timestamp !== tsMs || prev.raw !== raw) {
        telemetryCache.set(id, { raw, timestamp: tsMs });
      }
    }

    for (const [id, seenMs] of knownIds) {
      if (nowAttemptMs - seenMs > LAST_KNOWN_TTL_MS) knownIds.delete(id);
    }

    // Server names are applied only when this payload did not carry a fresher
    // over-the-air Name for the same ID (which may be newer than the proxy cache).
    if (serverNames) {
      for (const [id, name] of Object.entries(serverNames)) {
        if (rawNamedIds.has(id)) continue;
        const clean = cleanName(name);
        if (clean && String(nameCache.get(id) || '').toLowerCase() !== clean.toLowerCase()) {
          nameCache.set(id, clean);
          nameChanged = true;
        }
      }
    }

    const incomingWx = payload.station_weather && typeof payload.station_weather === 'object' ? payload.station_weather : {};
    for (const [id, entry] of Object.entries(incomingWx)) {
      if (entry && entry.wx && typeof entry.wx === 'object') {
        const tsMs = (Number(entry.timestamp) || Math.floor(Date.now() / 1000)) * 1000;
        // The server snapshot includes null fields too; treat every key it
        // carries as authoritative so local stale values are cleared.
        updateWeatherCache([id], entry.wx, tsMs, Object.keys(entry.wx));
      }
    }

    if (nameChanged) saveNameCache();
    if (ddbChanged) saveDdbCache();

    // Ask for full metadata only when the server's name version changed (or a
    // new device appeared). An over-the-air Name already updates nameCache here.
    needMeta = sawUnknown || serverNamesChanged;
    if (shouldFetchMeta) {
      const c = b.getCenter();
      lastMetaBounds = { lat: c.lat, lng: c.lng, spanLat: b.getNorth() - b.getSouth() };
    }

    const updatedMs = (Number(payload.updated) || 0) * 1000;
    feedDataUpdatedMs = updatedMs || 0;
    collectorPaused = !updatedMs || (nowTick - updatedMs) > 120000;
    // Require two consecutive successful polls with stale collector data
    // before raising the red "Collector looks paused" banner; a single stale
    // poll (e.g. a delayed hourly collector restart) only shows the yellow
    // "Feed running slow" state.
    feedPausedConfirmPolls = (!updatedMs || (nowTick - updatedMs) > 120000)
      ? feedPausedConfirmPolls + 1 : 0;
    feedSlowConfirmPolls = updatedMs && (nowTick - updatedMs) > 60000
      ? feedSlowConfirmPolls + 1 : 0;

    // The payload is already cached here. A rendering failure must not be
    // reported as a live-data disconnect.
    lastFetchOkAtMs = Date.now();
    liveFailures = 0;
    feedResumePending = false;

    try {
      rebuildAircraftArray();
      if (replayActive) {
        // Replay owns the map/markers/clock; only the live competition
        // standings (sidebar/Pilots) update from the fresh live packets.
        evaluateCompetitionStarts(aircraft, nowTick);
      } else if (!force && cameraMovingNow()) scheduleDeferredLiveRender();
      else render();
    } catch (err) {
      console.error('ogn-tracker render error', err);
      setStatus('warning', 'Live data received · display refresh issue');
      return;
    }

    // Keep a shared-link lookup message visible briefly even if live data lands.
    if (Date.now() < hashLookupMessageUntilMs) return;

    const updatedSecAgo = updatedMs ? Math.max(0, Math.floor((nowTick - updatedMs) / 1000)) : null;
    if (collectorPaused && feedPausedConfirmPolls >= 2) {
      setStatus('error', updatedSecAgo != null ? `Collector paused (${fmtAge(updatedSecAgo).replace(' ago', '')} old)` : 'Collector paused (>2m old)');
    } else if (!collectorPaused) {
      const identified = aircraft.filter(a => a.callsign || a.registration || a.streamName || !/([0-9A-F]{6})$/i.test(a.liveLabel)).length;
      setStatus('live', `${aircraft.length} tracking · ${identified} identified`);
    }
  } catch (err) {
    console.warn('ogn-tracker live fetch failed', err);
    feedResumePending = false;
    lastLiveFetchError = { msg: String(err?.message || err), at: Date.now() };
    wasDisconnected = true;
    liveFailures++;
    const viewArea = currentViewArea();
    const staleAgeMs = lastFetchOkAtMs ? Date.now() - lastFetchOkAtMs : Infinity;
    const reconnectAfterMs = Math.max(60000, livePollIntervalMs(viewArea) * 4);
    const stale = Number.isFinite(staleAgeMs)
      ? ` · last update ${fmtAge(Math.max(0, Math.floor(staleAgeMs / 1000)))}` : '';
    const wideHint = viewArea >= WIDE_VIEW_AREA
      ? ' · wide view: zoom in for faster updates' : '';

    let kind = 'error';
    let label;
    if (!Number.isFinite(staleAgeMs)) {
      label = 'Waiting for live data';
    } else if (staleAgeMs <= reconnectAfterMs) {
      kind = 'warning';
      label = 'Live data delayed';
    } else {
      label = 'Reconnecting to live data';
    }
    // Before the first successful fetch, a single failed attempt keeps the
    // initial Connecting… text instead of flashing Waiting/Unavailable.
    if (lastFetchOkAtMs || liveFailures >= 2) setStatus(kind, `${label}${stale}${wideHint}`);
  } finally {
    fetching = false;
    updateStatusUpdated();
  }
}

function replaySpeed() {
  return Math.max(1, Math.min(50, Math.round(replaySpeedValue)));
}

function adjustReplaySpeed(delta) {
  // +/- step through the same presets as the speed button (1, 2, 5, 10, 20, 30, 50).
  const cur = replaySpeed();
  const next = delta > 0
    ? (REPLAY_SPEED_STEPS.find(s => s > cur) ?? REPLAY_SPEED_STEPS[REPLAY_SPEED_STEPS.length - 1])
    : ([...REPLAY_SPEED_STEPS].reverse().find(s => s < cur) ?? REPLAY_SPEED_STEPS[0]);
  replaySpeedValue = next;
  syncReplaySpeedUi();
}

function syncReplaySpeedUi() {
  const speed = replaySpeed();
  const out = $('replaySpeedValue');
  if (out) {
    out.textContent = `${speed}×`;
    out.title = `Replay speed: ${speed}× — tap to cycle 1× / 2× / 5× / 10× / 20× / 30× / 50×`;
    out.setAttribute('aria-label', `Replay speed: ${speed}×, tap to cycle speeds`);
  }
  for (const id of ['replaySpeedDown', 'replaySpeedUp']) {
    $(id)?.setAttribute('aria-valuetext', `${speed} times normal speed`);
  }
}

function replaySpanMs() {
  return REPLAY_RANGE_MINUTES[replayRangeIndex] * 60000;
}

/** Drop fixes before the first real movement; parked GPS jitter is not a track. */
// replay.js extracted

function parseOpenAirToGeoJson(text) {
  const features = [];
  let name = 'Airspace', cls = '', type = '', floor = null, ceiling = null, floorLabel = '', ceilingLabel = '', coords = [];
  const flush = () => {
    if (coords.length >= 3) {
      const ring = coords.slice();
      const first = ring[0], last = ring[ring.length - 1];
      if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      const props = { name, airspaceClass: cls };
      if (type) props.airspaceType = type;
      if (floorLabel) props.floorLabel = floorLabel;
      if (ceilingLabel) props.ceilingLabel = ceilingLabel;
      if (floor) { props.floorM = floor.m; props.floorRef = floor.ref; if (!props.floorLabel) props.floorLabel = floorLabel || ''; }
      if (ceiling) { props.ceilingM = ceiling.m; props.ceilingRef = ceiling.ref; if (!props.ceilingLabel) props.ceilingLabel = ceilingLabel || ''; }
      features.push({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [ring] } });
    }
    coords = [];
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('*')) continue;
    if (line.startsWith('AC ')) {
      flush();
      cls = line.slice(3).trim().toUpperCase();
      name = cls || 'Airspace';
      type = '';
      floor = null; ceiling = null; floorLabel = ''; ceilingLabel = '';
    }
    else if (line.startsWith('AY ')) { type = line.slice(3).trim().toUpperCase(); }
    else if (line.startsWith('AN ')) { name = line.slice(3).trim() || name; }
    else if (line.startsWith('AL ')) { floorLabel = line.slice(3).trim(); floor = parseAirspaceAltToken(floorLabel); }
    else if (line.startsWith('AH ')) { ceilingLabel = line.slice(3).trim(); ceiling = parseAirspaceAltToken(ceilingLabel); }
    else if (line.startsWith('DP ')) {
      // Official OpenAir notations are DMS (DD:MM:SS) and DDM (DD:MM.mmm);
      // decimal degrees (DD.dddd) is a widespread de-facto variant — accept all three.
      const dms = line.match(/DP\s+(\d+):(\d+):(\d+(?:\.\d+)?)\s*([NS])\s+(\d+):(\d+):(\d+(?:\.\d+)?)\s*([EW])/i);
      const ddm = !dms && line.match(/DP\s+(\d+):(\d+(?:\.\d+)?)\s*([NS])\s+(\d+):(\d+(?:\.\d+)?)\s*([EW])/i);
      const dec = !dms && !ddm && line.match(/DP\s+([+-]?\d+(?:\.\d+)?)\s*([NS])?\s+([+-]?\d+(?:\.\d+)?)\s*([EW])?/i);
      if (dms) {
        let lat = +dms[1] + +dms[2] / 60 + +dms[3] / 3600; if (dms[4].toUpperCase() === 'S') lat = -lat;
        let lon = +dms[5] + +dms[6] / 60 + +dms[7] / 3600; if (dms[8].toUpperCase() === 'W') lon = -lon;
        coords.push([lon, lat]);
      } else if (ddm) {
        let lat = +ddm[1] + +ddm[2] / 60; if (ddm[3].toUpperCase() === 'S') lat = -lat;
        let lon = +ddm[4] + +ddm[5] / 60; if (ddm[6].toUpperCase() === 'W') lon = -lon;
        coords.push([lon, lat]);
      } else if (dec) {
        let lat = +dec[1], lon = +dec[3];
        if (dec[2]) lat = Math.abs(lat) * (dec[2].toUpperCase() === 'S' ? -1 : 1);
        if (dec[4]) lon = Math.abs(lon) * (dec[4].toUpperCase() === 'W' ? -1 : 1);
        coords.push([lon, lat]);
      }
    }
  }
  flush();
  return { type: 'FeatureCollection', features };
}

let moveTimer = null;
map.on('moveend', () => {
  updateUrlHash();
  render24hAlertsSummary(serverNow());
  if (profileOn) renderProfile(true);
  scheduleRender();
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    if (replayActive) loadReplaySlice();
    else { fetchLive(true); fetchThermals(); updateWindAloftLayer(); }
  }, 300);
});

// --- Resume recovery ---
// Android Chrome drops WebGL contexts under memory pressure while the PWA is
// backgrounded: the MapLibre canvas flashes on return and the shared-context
// Three.js arrow layer never recovers (models/DOM markers frozen) until a
// manual refresh recreates the contexts. preventDefault on webglcontextlost
// lets the browser offer restore; on restored/resume we invalidate caches
// and force a full re-sync + repaint.
let s3dContextLost = false;
let s3dContextLostAtMs = 0;
let s3dMapCreatedAtMs = 0;
let s3dNotReadySinceMs = 0;
let s3dStyleRetryAtMs = 0;
let s3dZeroSizeSinceMs = 0;
let s3dRecreate3DCount = 0;
let s3dRecreateToastShown = false;
let _s3dRecreating3D = false;
let s3dRecreatedCamera = null;
let s3dWatchdogTimers = [];
let s3dHealthRecheckTimer = null;
function bindWebglContextRecovery(canvas) {
  if (!canvas || canvas._ognCtxRecoveryBound) return;
  canvas._ognCtxRecoveryBound = true;
  // The lost/restored state is global, but listeners live per-canvas: a stale
  // canvas from a recreated map must not poison the new map's state (its
  // removal can fire a late webglcontextlost). Only the current map's canvas
  // reports.
  const isCurrentCanvas = () => { try { return map3d?.getCanvas?.() === canvas; } catch (_) { return false; } };
  canvas.addEventListener('webglcontextlost', e => {
    if (!isCurrentCanvas()) return;
    e.preventDefault();
    s3dContextLost = true;
    s3dContextLostAtMs = Date.now();
    // Escalation check in case the browser never restores this context.
    s3dScheduleHealthRecheck(16000);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!isCurrentCanvas()) return;
    s3dContextLost = false;
    s3dContextLostAtMs = 0;
    recoverAfterResume();
  });
}
function s3dContextIsLost() {
  // Once the arrow layer exists its GL context is the shared MapLibre context:
  // trust the ground truth over the event flag (which can be stale).
  try { const gl = s3dArrowLayer?._gl; if (gl) return !!gl.isContextLost?.(); } catch (_) {}
  return s3dContextLost;
}
function s3dScheduleStartupWatchdog() {
  s3dClearStartupWatchdog();
  s3dWatchdogTimers = [
    setTimeout(() => s3dCheck3DHealth('startup-8s'), 8000),
    setTimeout(() => s3dCheck3DHealth('startup-22s'), 22000)
  ];
}
function s3dClearStartupWatchdog() {
  for (const t of s3dWatchdogTimers) clearTimeout(t);
  s3dWatchdogTimers = [];
}
// MapLibre's 'load' can fire on a lost context, and the startup timers are
// cleared then — so unhealthy states chain their own rechecks until they
// either recover or escalate to recreation.
function s3dScheduleHealthRecheck(delayMs) {
  if (s3dHealthRecheckTimer) clearTimeout(s3dHealthRecheckTimer);
  s3dHealthRecheckTimer = setTimeout(() => {
    s3dHealthRecheckTimer = null;
    s3dCheck3DHealth('recheck');
  }, delayMs);
}
// Startup/resume health check for the 3D canvas. A context lost before the
// recovery binding existed, a style that never loaded at PWA launch, or a
// 0-sized canvas all left a permanent black map that only a manual refresh
// cured. Escalation: soft style retry at 15s stuck, map recreation at 45s
// stuck / 15s lost / 10s zero-size (capped at 2 per episode, reset on load).
// The stuck thresholds are generous on purpose: a slow-but-working style
// load (slow tile/glyph path) must not be restarted by the retry/recreation
// — each restart re-downloads from zero (user-reported Dec 16: style took
// >20s, recreation at 20s blanked the map, then loaded fine and stayed).
function s3dCheck3DHealth(source) {
  if (!map3d || !map3dActive || _s3dRecreating3D) return;
  const now = Date.now();
  const lost = s3dContextIsLost();
  let canvas = null;
  try { canvas = map3d.getCanvas?.(); } catch (_) {}
  if (map3dReady && !lost) {
    if (canvas && (canvas.width === 0 || canvas.height === 0)) {
      if (!s3dZeroSizeSinceMs) s3dZeroSizeSinceMs = now;
      try { resize3D(); } catch (_) {}
      try { map3d.triggerRepaint?.(); } catch (_) {}
      if (now - s3dZeroSizeSinceMs > 10000) s3dRecreate3DMap('zero-size canvas');
      else s3dScheduleHealthRecheck(5000);
      return;
    }
    if (s3dHealthRecheckTimer) { clearTimeout(s3dHealthRecheckTimer); s3dHealthRecheckTimer = null; }
    s3dZeroSizeSinceMs = 0;
    s3dNotReadySinceMs = 0;
    s3dStyleRetryAtMs = 0;
    s3dRecreate3DCount = 0;
    return;
  }
  if (lost) {
    const lostFor = now - (s3dContextLostAtMs || s3dNotReadySinceMs || s3dMapCreatedAtMs || now);
    if (lostFor > 15000) s3dRecreate3DMap('context lost');
    else s3dScheduleHealthRecheck(4000);
    return;
  }
  const stuckFor = now - (s3dNotReadySinceMs || s3dMapCreatedAtMs || now);
  if (!s3dStyleRetryAtMs && stuckFor > 15000) s3dRetry3DStyleLoad();
  else if (stuckFor > 45000) {
    let styleLoaded = false;
    try { styleLoaded = !!map3d.isStyleLoaded?.(); } catch (_) {}
    s3dRecreate3DMap(`style never loaded (${Math.round(stuckFor / 1000)}s, styleLoaded=${styleLoaded})`);
  }
  else s3dScheduleHealthRecheck(4000);
}
function s3dRetry3DStyleLoad() {
  if (!map3d || map3dReady || _s3dRecreating3D) return;
  s3dStyleRetryAtMs = Date.now();
  const style = MAP3D_BASE_STYLES[map3dBaseKey] || MAP3D_BASE_STYLES.liberty;
  // If the style already loaded (only the load event lagged), restarting it
  // would throw away a finished download for nothing — the poll below runs
  // setup immediately in that case.
  let alreadyLoaded = false;
  try { alreadyLoaded = !!map3d.isStyleLoaded?.(); } catch (_) {}
  if (!alreadyLoaded) {
    try { map3d.setTerrain(null); } catch (_) {}
    try { map3d.setStyle(style, { diff: false }); } catch (err) { console.warn('3D style retry failed:', err); return; }
  }
  let attempts = 0;
  const poll = () => {
    if (!map3d || map3dReady || _s3dRecreating3D || s3dContextIsLost()) return;
    let loaded = false;
    try { loaded = !!map3d.isStyleLoaded?.(); } catch (_) {}
    if (loaded) {
      try {
        setup3DLayers();
        map3dReady = true;
        syncAll3DData();
        syncAutoGlobeProjection();
      } catch (err) { console.warn('3D style retry setup failed:', err); }
      return;
    }
    if (++attempts < 80) setTimeout(poll, 150);
  };
  setTimeout(poll, 150);
}
async function s3dRecreate3DMap(reason) {
  if (_s3dRecreating3D || !map3d || !map3dActive) return;
  if (s3dRecreate3DCount >= 2) {
    if (!s3dRecreateToastShown) {
      s3dRecreateToastShown = true;
      showToast('3D map could not start. Refresh the page to recover.');
    }
    return;
  }
  _s3dRecreating3D = true;
  s3dRecreate3DCount++;
  if (s3dHealthRecheckTimer) { clearTimeout(s3dHealthRecheckTimer); s3dHealthRecheckTimer = null; }
  console.warn(`Recreating 3D map (${reason})`);
  let cam = null;
  try {
    const c = map3d.getCenter?.();
    if (c) cam = { center: [c.lng, c.lat], zoom: map3d.getZoom?.(), pitch: map3d.getPitch?.(), bearing: map3d.getBearing?.() };
  } catch (_) {}
  s3dRecreatedCamera = cam;
  s3dStyleSwapSeq++;
  s3dClearStartupWatchdog();
  const oldMap = map3d;
  map3d = null;
  map3dReady = false;
  s3dArrowLayer = null;
  s3dContextLost = false;
  s3dContextLostAtMs = 0;
  s3dStyleRetryAtMs = 0;
  s3dZeroSizeSinceMs = 0;
  try { oldMap.remove?.(); } catch (_) {}
  try { compass3DControl.getContainer()?.replaceChildren?.(); } catch (_) {}
  try { s3dInvalidateTerrainCaches(); } catch (_) {}
  const el3d = $('map3d');
  if (el3d) el3d.hidden = false;
  try {
    await ensure3DMap();
    sync3DMapVisibility();
    resize3D();
  } catch (err) {
    console.warn('3D map recreation failed:', err);
  } finally {
    _s3dRecreating3D = false;
  }
}
function recoverAfterResume() {
  try { map.invalidateSize({ pan: false }); } catch (_) {}
  try { resize3D(); } catch (_) {}
  try { s3dInvalidateViewportSize(); } catch (_) {}
  try { s3dMarkerGeoJsonSig = ''; } catch (_) {}
  for (const item of map3dDomMarkers.values()) {
    item.s3dProjFrame = -1;
    item.s3dProjX = undefined;
    item.s3dProjY = undefined;
    item.s3dLastDisplay = null;
  }
  s3dProjectionFrame++;
  try { syncAll3DData(); } catch (_) {}
  try { s3dUpdateDomMarkerPositions(); } catch (_) {}
  try { map3d?.triggerRepaint?.(); } catch (_) {}
  try { ensureMarkerSmoothRaf(); } catch (_) {}
  try { s3dCheck3DHealth('resume'); } catch (_) {}
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !replayActive) {
    applySavedMenuPrefs();
    syncUnitButtons();
    recoverAfterResume();
    feedResumePending = true;
    fetchLive(true);
  }
});
window.addEventListener('pageshow', e => {
  if (e.persisted) {
    recoverAfterResume();
    if (!replayActive) {
      feedResumePending = true;
      fetchLive(true);
    }
  }
});
window.addEventListener('online', () => {
  applySavedMenuPrefs();
  syncUnitButtons();
  feedResumePending = true;
  fetchLive(true);
});

const searchPanel = $('searchPanel');
const searchToggle = $('btnSearchToggle');
// One search, always: the shared search control lives in the Competition head
// while a competition is shown, otherwise in the aircraft list head. The comp
// head's visibility is owned by comp.js, so observe it rather than polling.
const listSearchHost = document.querySelector('.list-head-actions');
const compSearchHost = $('compSectionHead');
function syncSharedSearchPlacement() {
  if (!searchToggle || !searchPanel || !listSearchHost) return;
  const host = compSearchHost && !compSearchHost.hidden ? compSearchHost : listSearchHost;
  if (searchToggle.parentElement === host) return;
  host.appendChild(searchToggle);
  host.appendChild(searchPanel);
}
syncSharedSearchPlacement();
if (compSearchHost) {
  try {
    new MutationObserver(syncSharedSearchPlacement)
      .observe(compSearchHost, { attributes: true, attributeFilter: ['hidden'] });
  } catch (_) {}
}

function openSearchPanel() {
  if (!searchPanel || !searchToggle) return;
  searchPanel.hidden = false;
  searchToggle.setAttribute('aria-expanded', 'true');
  searchToggle.classList.add('active');
  updateSearchUi();
  const input = $('search');
  input.focus();
  input.select();
}
function closeSearchPanel(restoreFocus = false) {
  if (!searchPanel || searchPanel.hidden || !searchToggle) return;
  searchPanel.hidden = true;
  searchToggle.setAttribute('aria-expanded', 'false');
  searchToggle.classList.remove('active');
  if (restoreFocus) searchToggle.focus();
}

searchToggle?.addEventListener('click', event => {
  event.stopPropagation();
  if (searchPanel.hidden) openSearchPanel();
  else closeSearchPanel(true);
});

let searchTimer = null;
$('search').addEventListener('input', () => {
  updateSearchUi();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const q = $('search').value.trim();
    clearHashSelectionBypass();
    render();
    if (!q) {
      clearSearch24h();
      render();
      return;
    }
    if (hasViewportSearchMatches()) {
      if (search24hResults.length) { clearSearch24h(); render(); }
    } else {
      fetchSearch24h(q);
    }
  }, 120);
});
$('listFilterPill').addEventListener('click', e => {
  e.stopPropagation();
  closeSearchPanel(false);
  listHintExpanded = !listHintExpanded;
  syncListFilterPill();
});
function enhanceSelect(select) {
  if (!select || select.dataset.enhanced === '1') return;
  const wrap = document.createElement('div');
  wrap.className = 'custom-select';
  if (select.id) wrap.dataset.for = select.id;
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);
  select.dataset.enhanced = '1';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'custom-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (select.id) trigger.id = select.id + 'Trigger';
  const valueEl = document.createElement('span');
  valueEl.className = 'custom-select-value';
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  arrow.setAttribute('class', 'custom-select-arrow');
  arrow.setAttribute('viewBox', '0 0 10 10');
  arrow.setAttribute('aria-hidden', 'true');
  arrow.innerHTML = '<path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
  trigger.append(valueEl, arrow);

  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  if (select.id) menu.id = select.id + 'Menu';
  trigger.setAttribute('aria-controls', menu.id || '');

  function optionLabel(opt) { return (opt.textContent || '').trim(); }
  function selectedOption() {
    return select.options[select.selectedIndex] || select.options[0] || null;
  }
  function buildMenu() {
    menu.innerHTML = '';
    [...select.options].forEach((opt, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'custom-select-option';
      btn.setAttribute('role', 'option');
      btn.dataset.value = opt.value;
      btn.dataset.index = String(i);
      const check = document.createElement('span');
      check.className = 'custom-select-check';
      check.textContent = '✓';
      const text = document.createElement('span');
      text.textContent = optionLabel(opt);
      btn.append(check, text);
      const sel = opt.value === select.value;
      btn.classList.toggle('selected', sel);
      btn.setAttribute('aria-selected', String(sel));
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setValue(opt.value, true);
        closeMenu();
        trigger.focus();
      });
      menu.appendChild(btn);
    });
  }
  function syncUI() {
    const sel = selectedOption();
    valueEl.textContent = sel ? optionLabel(sel) : '';
    menu.querySelectorAll('.custom-select-option').forEach((btn) => {
      const on = btn.dataset.value === select.value;
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-selected', String(on));
    });
  }
  function openMenu() {
    closeAllCustomSelects(wrap);
    buildMenu();
    syncUI();
    menu.hidden = false;
    wrap.classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    const active = menu.querySelector('.custom-select-option.selected') || menu.querySelector('.custom-select-option');
    active?.classList.add('highlighted');
    active?.scrollIntoView({ block: 'nearest' });
  }
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    wrap.classList.remove('open');
    trigger.setAttribute('aria-expanded', 'false');
    menu.querySelectorAll('.highlighted').forEach(el => el.classList.remove('highlighted'));
  }
  function setValue(val, fromUser) {
    if (select.value === val) { syncUI(); return; }
    select.value = val;
    syncUI();
    if (fromUser) select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Keep custom UI in sync when code sets select.value programmatically.
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  if (desc && desc.get && desc.set) {
    Object.defineProperty(select, 'value', {
      get() { return desc.get.call(this); },
      set(v) { desc.set.call(this, v); syncUI(); },
      configurable: true,
      enumerable: true
    });
  }

  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    menu.hidden ? openMenu() : closeMenu();
  });
  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (menu.hidden) { openMenu(); return; }
      const opts = [...menu.querySelectorAll('.custom-select-option')];
      let idx = opts.findIndex(o => o.classList.contains('highlighted'));
      if (idx < 0) idx = opts.findIndex(o => o.classList.contains('selected'));
      idx = e.key === 'ArrowDown' ? Math.min(opts.length - 1, idx + 1) : Math.max(0, idx - 1);
      opts.forEach(o => o.classList.remove('highlighted'));
      opts[idx]?.classList.add('highlighted');
      opts[idx]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (!menu.hidden) {
        e.preventDefault();
        const hl = menu.querySelector('.custom-select-option.highlighted') || menu.querySelector('.custom-select-option.selected');
        if (hl) { setValue(hl.dataset.value, true); closeMenu(); trigger.focus(); }
      }
    } else if (e.key === 'Escape') {
      if (!menu.hidden) { e.preventDefault(); closeMenu(); trigger.focus(); }
    } else if (e.key === 'Tab') {
      closeMenu();
    }
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); trigger.focus(); }
  });

  select.addEventListener('change', syncUI);
  wrap.append(trigger, menu);
  buildMenu();
  syncUI();
  const label = select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`) : null;
  if (label) {
    label.addEventListener('click', (e) => {
      e.preventDefault();
      trigger.focus();
      trigger.click();
    });
  }
}

function closeAllCustomSelects(exceptWrap = null) {
  document.querySelectorAll('.custom-select.open').forEach(wrap => {
    if (wrap === exceptWrap) return;
    wrap.classList.remove('open');
    const t = wrap.querySelector('.custom-select-trigger');
    const m = wrap.querySelector('.custom-select-menu');
    if (t) t.setAttribute('aria-expanded', 'false');
    if (m) m.hidden = true;
  });
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.custom-select')) closeAllCustomSelects();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllCustomSelects();
});

['markerWindow', 'trackWindow', 'listSort'].forEach(id => enhanceSelect($(id)));

$('listSort').addEventListener('change', () => {
  closeSearchPanel(false);
  listSort = $('listSort').value;
  saveMenuPrefs();
  render();
});

$('type').addEventListener('change', e => {
  const cb = e.target.closest('input[type="checkbox"]');
  if (!cb) return;
  clearHashSelectionBypass();
  const boxes = [...$('type').querySelectorAll('input[type="checkbox"]')];
  const allBox = boxes.find(b => b.value === 'all');
  if (cb.value === 'all') {
    if (cb.checked) {
      boxes.forEach(b => { if (b.value !== 'all') b.checked = false; });
    } else if (!boxes.some(b => b.value !== 'all' && b.checked)) {
      cb.checked = true;
    }
  } else {
    if (allBox && cb.checked) allBox.checked = false;
    if (allBox && !boxes.some(b => b.value !== 'all' && b.checked)) allBox.checked = true;
  }
  saveMenuPrefs();
  // Starred aircraft stay selected until they are manually removed, so changing
  // the type filter must not drop their tracks or remove them from Starred.
  render();
});

applySavedLayers();
// The layers control is the source of truth for profile visibility now.
profileOn = map.hasLayer(profileLayer);
{
  const panel = $('profilePanel');
  if (panel) panel.hidden = !profileOn;
  syncProfileLauncher(profileOn && profileCollapsed);
}
updateMapAttribution();
syncBuildStamp();
bringToFront($('mapFilterControl'));
applySavedMenuPrefs();
applyHashView();
syncListFilterPill();
syncUnitButtons();

$('presetMetricBtn').addEventListener('click', () => applyUnitPreset('metric'));
$('presetAviationBtn').addEventListener('click', () => applyUnitPreset('aviation'));
$('presetUsBtn').addEventListener('click', () => applyUnitPreset('us'));
$('btnTrackVisible')?.addEventListener('click', () => setTracksVisible(!tracksVisible));
$('btnTrackFlat').addEventListener('click', () => setTrackColorMode(false));
$('btnTrackVario').addEventListener('click', () => setTrackColorMode(true));
$('btnBaro').addEventListener('click', () => setBaroEnabled(!baroEnabled));
$('btnHalo')?.addEventListener('click', () => setS3dHaloEnabled(!s3dHaloEnabled));
document.querySelectorAll('.s3d-size-btn').forEach(btn => {
  btn.addEventListener('click', () => setS3dMarkerSize(btn.dataset.s3dSize));
});
document.querySelectorAll('.labels-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => setReplayLabelsMode(btn.dataset.labelsMode));
});
$('unitAltBtn').addEventListener('click', () => {
  altUnit = altUnit === 'm' ? 'ft' : 'm';
  saveMenuPrefs();
  syncUnitButtons();
  render();
});
$('unitSpeedBtn').addEventListener('click', () => {
  speedUnit = speedUnit === 'kmh' ? 'kt' : speedUnit === 'kt' ? 'mph' : 'kmh';
  saveMenuPrefs();
  syncUnitButtons();
  render();
});
$('unitTempBtn').addEventListener('click', () => {
  tempUnit = tempUnit === 'c' ? 'f' : 'c';
  saveMenuPrefs();
  syncUnitButtons();
  render();
});
$('unitClimbBtn').addEventListener('click', () => {
  climbUnit = climbUnit === 'mps' ? 'fpm' : 'mps';
  saveMenuPrefs();
  syncUnitButtons();
  render();
});

$('markerWindow').addEventListener('change', () => {
  saveMenuPrefs();
  // Starred aircraft persist across display-window changes; refresh their tracks
  // instead of clearing the Starred list.
  for (const addr of selectedTracks.keys()) loadTrack(addr);
  needMeta = true;
  fetchLive(true);
});
$('trackWindow').addEventListener('change', () => {
  saveMenuPrefs();
  for (const addr of selectedTracks.keys()) loadTrack(addr);
});

/**
 * Open the mobile aircraft list as a full-height panel. A short list cannot
 * scroll the document far enough to reach the sidebar top, so entering list
 * mode directly is required to keep any part of the map from showing.
 */
function revealAircraftList(target) {
  Promise.resolve(exitMapFullscreen()).catch(() => {}).finally(() => {
    requestAnimationFrame(() => {
      if (compactMenuQuery.matches) {
        enterListMode();
        return;
      }
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

$('scrollToListBtn')?.addEventListener('click', () => {
  revealAircraftList($('aircraftSidebar'));
});

// Mobile: the status row is the strip peeking below the map — tapping it
// opens the aircraft list, same as the down-arrow button. Desktop taps are
// ignored (the list is already on screen), and in list mode the row holds
// the up-arrow back-to-map button, whose clicks must not re-open the list
// (its handler clears listMode before this bubble-phase handler runs).
document.querySelector('.status-row')?.addEventListener('click', e => {
  if (!compactMenuQuery.matches || listMode) return;
  if (e.target instanceof Element && e.target.closest('#listBackToMap')) return;
  revealAircraftList($('aircraftSidebar'));
});

const appRoot = document.querySelector('.app');
const siteHeader = $('siteHeader');
// Optional header branding from the #brandConf JSON island (index.html reads
// OGN_SITE_LOGO / OGN_SITE_TITLE / OGN_SITE_SUBTITLE from conf.php). Missing
// keys, or an island served without PHP, keep the markup defaults.
function applyBrandConf() {
  let conf = null;
  try { conf = JSON.parse($('brandConf')?.textContent || '{}'); } catch (_) {}
  if (!conf || typeof conf !== 'object') return;
  const brand = siteHeader?.querySelector('.brand');
  if (!brand) return;
  const logo = brand.querySelector('.logo img');
  if (typeof conf.title === 'string' && conf.title) {
    const h1 = brand.querySelector('h1');
    if (h1) h1.textContent = conf.title;
    if (logo) logo.alt = `${conf.title} logo`;
  }
  if (typeof conf.subtitle === 'string' && conf.subtitle) {
    const sub = brand.querySelector('.sub');
    if (sub) sub.textContent = conf.subtitle;
  }
  if (typeof conf.logo === 'string' && conf.logo && logo) logo.src = conf.logo;
}
applyBrandConf();
const HEADER_AUTO_CLOSE_MS = 5000;
let headerAutoCloseTimer = null;
function syncHeaderUi() {
  if (!siteHeader) return;
  const collapsed = appRoot?.classList.contains('header-collapsed') ?? true;
  siteHeader.setAttribute('aria-expanded', String(!collapsed));
  const label = collapsed ? 'Expand header' : 'Collapse header';
  siteHeader.setAttribute('aria-label', label);
  siteHeader.title = label;
}
function syncStickyTop() {
  if (!siteHeader) return;
  // The header remains in layout even while visually hidden in list mode, so
  // --header-h must always reflect its real height. Keeping it constant avoids
  // a 44px jump and makes both slide directions travel the same distance.
  document.documentElement.style.setProperty(
    '--header-h', `${siteHeader.getBoundingClientRect().height}px`
  );
}
function cancelHeaderAutoClose() {
  if (headerAutoCloseTimer !== null) {
    clearTimeout(headerAutoCloseTimer);
    headerAutoCloseTimer = null;
  }
}
function scheduleHeaderAutoClose() {
  cancelHeaderAutoClose();
  headerAutoCloseTimer = setTimeout(() => {
    headerAutoCloseTimer = null;
    setHeaderCollapsed(true);
  }, HEADER_AUTO_CLOSE_MS);
}
function setHeaderCollapsed(collapsed, { persist = false } = {}) {
  if (!appRoot) return;
  appRoot.classList.toggle('header-collapsed', collapsed);
  cancelHeaderAutoClose();
  // Explicit user expansion stays open; only automatic expansions time out.
  if (!collapsed && !persist) scheduleHeaderAutoClose();
  syncHeaderUi();
  syncStickyTop();
  requestAnimationFrame(() => {
    syncStickyTop();
    map.invalidateSize({ pan: false, animate: false });
    resize3D();
  });
}
siteHeader?.addEventListener('click', () => {
  setHeaderCollapsed(!appRoot?.classList.contains('header-collapsed'), { persist: true });
});
siteHeader?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  setHeaderCollapsed(!appRoot?.classList.contains('header-collapsed'), { persist: true });
});
// Guard any future non-persistent expansion: hovering or focusing the header
// restarts its timeout instead of letting it collapse under the pointer.
for (const type of ['pointerenter', 'focusin']) {
  siteHeader?.addEventListener(type, () => {
    if (headerAutoCloseTimer !== null) scheduleHeaderAutoClose();
  });
}
syncHeaderUi();
syncStickyTop();
window.addEventListener('resize', syncStickyTop);

const mapFilterControl = $('mapFilterControl');
const mapFilterToggle = $('mapFilterToggle');
const mapFilterPanel = $('mapFilterPanel');
let menuDefaultsApplied = false;

function applyMenuDefaults() {
  if (menuDefaultsApplied) return;
  menuDefaultsApplied = true;
  for (const section of mapFilterPanel.querySelectorAll('.collapsible-section')) section.open = false;
}

if (typeof compactMenuQuery.addEventListener === 'function') {
  compactMenuQuery.addEventListener('change', event => {
    menuDefaultsApplied = false;
    if (event.matches) applyMenuDefaults();
    syncScrollListTopBtn();
  });
} else if (typeof compactMenuQuery.addListener === 'function') {
  compactMenuQuery.addListener(event => {
    menuDefaultsApplied = false;
    if (event.matches) applyMenuDefaults();
    syncScrollListTopBtn();
  });
}
applyMenuDefaults();

const scrollListTopBtn = $('scrollListTopBtn');
const listForTopBtn = $('aircraftList');
// Emergency/Starred/Competition/Aircraft share one scroll area; the up-arrow
// follows that container, not #aircraftList itself.
const listScrollerEl = document.querySelector('.sidebar-sections');
const LIST_TOP_SHOW_PX = 140;
// Desktop sidebar collapse (edge tab on the map): hides the 350px sidebar
// column and stretches the map full width. Persisted; CSS gates it to
// >800px so the mobile layout/list-mode is untouched.
const SIDEBAR_HIDDEN_KEY = 'ogn_sidebar_hidden';
let sidebarHidden = false;
try { sidebarHidden = localStorage.getItem(SIDEBAR_HIDDEN_KEY) === '1'; } catch (_) {}
function applySidebarHidden(hidden, resize = true) {
  sidebarHidden = !!hidden;
  document.documentElement.classList.toggle('sidebar-hidden', sidebarHidden);
  const btn = $('sidebarToggleBtn');
  if (btn) {
    btn.textContent = sidebarHidden ? '‹' : '›';
    btn.setAttribute('aria-expanded', String(!sidebarHidden));
    btn.title = sidebarHidden ? 'Show aircraft list' : 'Hide aircraft list';
    btn.setAttribute('aria-label', btn.title);
  }
  if (resize) {
    requestAnimationFrame(() => { try { map.invalidateSize({ pan: false }); } catch (_) {} });
    try { resize3D(); } catch (_) {}
  }
}
$('sidebarToggleBtn')?.addEventListener('click', () => {
  const next = !sidebarHidden;
  try { localStorage.setItem(SIDEBAR_HIDDEN_KEY, next ? '1' : '0'); } catch (_) {}
  applySidebarHidden(next);
});
applySidebarHidden(sidebarHidden, false);
requestAnimationFrame(() => { try { map.invalidateSize({ pan: false }); } catch (_) {} try { resize3D(); } catch (_) {} });
try { compactMenuQuery.addEventListener?.('change', () => { applySidebarHidden(sidebarHidden); }); } catch (_) {}

function aircraftListDocTop() {
  if (!listForTopBtn) return 0;
  return listForTopBtn.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0);
}

function syncScrollListTopBtn() {
  if (!scrollListTopBtn || !listScrollerEl) return;
  const listScrolled = listScrollerEl.scrollTop > LIST_TOP_SHOW_PX;
  // On mobile the up-arrow belongs only to the full-height list sheet; while
  // the map is still on screen it must stay hidden even if the page has been
  // scrolled towards the sidebar. On desktop the sidebar is always the list.
  const listVisible = !compactMenuQuery.matches || listMode;
  scrollListTopBtn.hidden = !listVisible || !listScrolled;
}

function scrollAircraftListToTop() {
  if (!listScrollerEl) return;
  if (compactMenuQuery.matches && !listMode) {
    // Mirror the map's down arrow: open the pinned full-viewport list directly.
    revealAircraftList($('aircraftSidebar'));
  } else {
    // In list mode the sidebar is pinned and the shared sections scroll.
    listScrollerEl.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

scrollListTopBtn?.addEventListener('click', scrollAircraftListToTop);
listScrollerEl?.addEventListener('scroll', syncScrollListTopBtn, { passive: true });
window.addEventListener('scroll', syncScrollListTopBtn, { passive: true });
window.addEventListener('resize', syncScrollListTopBtn);
syncScrollListTopBtn();

// The mobile list sheet and its swipe navigation live in mobile-ui.js.
initMobileUi({
  map: () => map,
  compactMenuQuery,
  overlayEl: () => overlayEl,
  revealAircraftList,
  sync3DMapVisibility,
  resize3D,
  syncStickyTop,
  syncScrollListTopBtn,
  listScrollerEl,
});

// Explicit mobile escape hatch; swipe-down remains available as a secondary path.

/** Return to the visible map after a list action that targets an aircraft. */
function revealMapForListAction() {
  if (!compactMenuQuery.matches) return;
  if (listMode) {
    exitListMode(true);
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

/** Following from the list opens the map; unfollowing stays in the list. */
function toggleFollowFromList(address) {
  const wasFollowing = followedAddress === address;
  // Unfollowing only stops camera tracking. Selection is independent and is
  // cleared only by an explicit unselect action.
  if (wasFollowing) {
    toggleFollow(address, { noFocus: true });
    return;
  }
  const inListMode = compactMenuQuery.matches && listMode;
  const paused3D = !!(inListMode && map3dActive && map3dPaused);
  revealMapForListAction();
  toggleFollow(address, { noFocus: paused3D });
  if (paused3D) {
    setTimeout(() => {
      if (followedAddress !== canonicalAddress(address)) return;
      sync3DMapVisibility();
      focusFollowedOnMap(address);
    }, LIST_ANIM_MS + 60);
  } else if (inListMode) {
    // List exit animation is in progress; focus after layout settles.
    setTimeout(() => {
      if (followedAddress !== canonicalAddress(address)) return;
      focusFollowedOnMap(address);
    }, LIST_ANIM_MS + 60);
  }
}



function openFilterPanel(focusFirst = true) {
  closeToolbarMenu(false);
  mapFilterPanel.hidden = false;
  bringToFront(mapFilterControl);
  mapFilterToggle.setAttribute('aria-expanded', 'true');
  if (focusFirst) {
    const first = [...mapFilterPanel.querySelectorAll('summary,input,select,button')]
      .find(el => el.getClientRects().length > 0);
    if (first) first.focus();
  }
}
function closeFilterPanel(restoreFocus = false) {
  if (mapFilterPanel.hidden) return;
  mapFilterPanel.hidden = true;
  mapFilterToggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus) mapFilterToggle.focus();
}
mapFilterToggle.addEventListener('click', event => {
  event.stopPropagation();
  if (mapFilterPanel.hidden) openFilterPanel();
  else closeFilterPanel(true);
});
mapFilterPanel.addEventListener('click', event => event.stopPropagation());

const toolbarMenuControl = $('toolbarMenuControl');
const toolbarMenuToggle = $('btnToolbarMenu');
const toolbarMenuPanel = $('toolbarMenuPanel');

function openToolbarMenu() {
  if (!toolbarMenuPanel || !toolbarMenuPanel.hidden) return;
  closeFilterPanel(false);
  toolbarMenuPanel.hidden = false;
  bringToFront(toolbarMenuControl);
  toolbarMenuToggle?.setAttribute('aria-expanded', 'true');
}
function closeToolbarMenu(restoreFocus = false) {
  if (!toolbarMenuPanel || toolbarMenuPanel.hidden) return;
  toolbarMenuPanel.hidden = true;
  toolbarMenuToggle?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) toolbarMenuToggle?.focus();
}
function toggleToolbarMenu(restoreFocus = false) {
  if (!toolbarMenuPanel) return;
  if (toolbarMenuPanel.hidden) openToolbarMenu();
  else closeToolbarMenu(restoreFocus);
}
toolbarMenuToggle?.addEventListener('click', event => {
  event.stopPropagation();
  toggleToolbarMenu(true);
});
toolbarMenuPanel?.addEventListener('click', event => {
  event.stopPropagation();
  const button = event.target.closest && event.target.closest('button');
  if (button && !button.closest('#shortcutsControl') && !button.closest('#installAppControl')) closeToolbarMenu(false);
});
// Boot-complete signal for the index.html SW watchdog: by here the map, layers
// and toolbar bindings all exist, so a still-dead UI after this point is a
// broken module load (e.g. stale cached comp.js), not a slow device.
globalThis.__OGN_APP_BOOTED = true;
// F3: visible build stamp + copyable diagnostics report. The stamp is the
// app.js ?v= mtime injected by the PHP-rendered index.html (N4) — no second,
// hand-maintained version string to drift.
function buildStampInfo() {
  const src = document.querySelector('script[src*="app.js"]')?.getAttribute('src') || '';
  const v = new URLSearchParams(src.split('?')[1] || '').get('v') || '';
  const mtime = Number(v);
  const date = (/^\d+$/.test(v) && Number.isFinite(mtime) && mtime > 0) ? new Date(mtime * 1000) : null;
  // Compact display ID (YYMMDD + letters). Local nginx serves the PHP-backed
  // ?v literally, but the ES module still ships the real ID.
  const id = /^\d{6}[a-z]+$/.test(BUILD_ID) ? BUILD_ID : null;
  return { raw: v || 'unknown', date, id };
}
let lastClientsConnected = null;
function syncClientsConnected(n) {
  const count = Number(n);
  if (!Number.isFinite(count) || count < 0) return;
  lastClientsConnected = Math.round(count);
  const el = $('clientsConnected');
  if (!el) return;
  el.textContent = ` · ${lastClientsConnected} connected`;
  el.title = 'Distinct networks polling live in the last 90 s (approximate: shared NAT counts once, background tabs may drop out)';
  el.hidden = false;
}
function syncBuildStamp() {
  const el = $('buildStamp');
  if (!el) return;
  const { raw, date, id } = buildStampInfo();
  el.textContent = `build ${id || 'dev'}`;
  el.title = id
    ? `${id} · app.js mtime ${raw}${date ? ` — ${date.toUTCString()}` : ''}`
    : 'unstamped local build';
}
function collectDiagnostics() {
  const { raw, date, id } = buildStampInfo();
  const now = Date.now();
  const dataAge = Number.isFinite(feedDataUpdatedMs) ? Math.max(0, Math.round((now - feedDataUpdatedMs) / 1000)) : null;
  const errAge = lastLiveFetchError ? Math.round((now - lastLiveFetchError.at) / 1000) : null;
  const cam = replayActive
    ? (replayFpvActive ? 'replay-fpv' : replayChaseActive ? 'replay-chase' : 'replay')
    : (followFpvActive ? 'live-fpv' : followChaseActive ? 'live-chase' : map3dActive ? '3d' : '2d');
  let glLost = '?';
  try {
    const gl = s3dArrowLayer?._gl || map3d?.getCanvas?.()?.getContext?.('webgl2') || map3d?.getCanvas?.()?.getContext?.('webgl');
    glLost = gl ? gl.isContextLost?.() : '?';
  } catch (_) {}
  let styleLoaded = '?';
  try { styleLoaded = map3d ? !!map3d.isStyleLoaded?.() : '?'; } catch (_) {}
  const cineLine = cineTraceSummary();
  return [
    `Paratracker diagnostics — ${new Date().toISOString()}`,
    `build: ${id || 'dev'} · app.js?v=${raw}${date ? ` (${date.toISOString()})` : ' (unstamped local build)'}`,
    `sw: ${('serviceWorker' in navigator) ? (navigator.serviceWorker.controller ? 'active' : 'none') : 'unsupported'}`,
    `view: ${cam} | replay: ${replayActive ? 'on' : 'off'} | online: ${navigator.onLine}`,
    `live: ${aircraft.length} aircraft | data age: ${dataAge != null ? dataAge + 's' : 'none'} | collector paused: ${collectorPaused ? 'yes' : 'no'} | consecutive failures: ${liveFailures} | clients connected: ${lastClientsConnected ?? 'n/a'}`,
    `last fetch error: ${lastLiveFetchError ? `${lastLiveFetchError.msg} (${errAge}s ago)` : 'none'}`,
    `map3d: ${map3d ? `ready=${map3dReady} active=${map3dActive} lost=${s3dContextLost}/${glLost} styleLoaded=${styleLoaded} canvas=${map3d.getCanvas?.()?.width ?? '?'}x${map3d.getCanvas?.()?.height ?? '?'} css=${map3d.getCanvas?.()?.clientWidth ?? '?'}x${map3d.getCanvas?.()?.clientHeight ?? '?'} created=${s3dMapCreatedAtMs ? Math.round((now - s3dMapCreatedAtMs) / 1000) + 's ago' : '?'} recreates=${s3dRecreate3DCount} satVec=${s3dSatVectorStatus} layerJs=${s3dRenderJsEmaMs ? s3dRenderJsEmaMs.toFixed(1) : '?'}ms dom=${s3dRenderDomEmaMs ? s3dRenderDomEmaMs.toFixed(1) : '?'}ms gap=${s3dRenderGapEmaMs ? s3dRenderGapEmaMs.toFixed(0) : '?'}ms calls=${s3dRenderCalls} tris=${Math.round(s3dRenderTris / 1000)}k` : 'not created'}`,
    ...(cineLine ? [cineLine] : []),
    ...(replayActive ? [`replay step: ${Object.entries(replayStepTiming()).map(([k, v]) => `${k}=${v}ms`).join(' ') || 'n/a'}`] : []),
    `url: ${location.href}`,
    `ua: ${navigator.userAgent}`
  ].join('\n');
}
$('btnDiagnostics')?.addEventListener('click', (event) => {
  event.preventDefault();
  closeToolbarMenu(false);
  copyTextToClipboard(collectDiagnostics(), 'Diagnostics copied');
});
$('btnHardRefresh')?.addEventListener('click', async (event) => {
  event.preventDefault();
  closeToolbarMenu(false);
  // Non-destructive refresh: update the worker (activating a waiting one) and
  // reload under it. The old handler unregistered the worker AND deleted every
  // cache before reloading, so one failed asset fetch afterwards left a blank,
  // dead app on mobile. Cache clearing lives in the boot-failure fallback,
  // where it is only used when the app is actually broken.
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.update().catch(() => {});
        if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    }
  } catch (_) {}
  window.location.reload();
});
$('btnExitPwa')?.addEventListener('click', (event) => {
  event.preventDefault();
  closeToolbarMenu(false);
  window.close();
  setTimeout(() => {
    if (!window.closed) showToast('If the app did not close, use your device app switcher to exit.');
  }, 300);
});

const installAppControl = $('installAppControl');
const btnInstallApp = $('btnInstallApp');
const installAppModal = $('installAppModal');
const installAppClose = $('installAppClose');
function isStandalonePwa() {
  return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
}
function isIosDevice() {
  const ua = navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function canShowIosInstall() {
  return isIosDevice() && !isStandalonePwa();
}
function syncInstallAppButton() {
  const btnExitPwa = $('btnExitPwa');
  if (btnExitPwa) btnExitPwa.hidden = !isStandalonePwa();
  if (!btnInstallApp) return;
  const canPrompt = !!window.__pwaInstallPrompt;
  const canIos = canShowIosInstall();
  const show = !isStandalonePwa() && (canPrompt || canIos);
  if (installAppControl) installAppControl.hidden = !show;
  btnInstallApp.hidden = !show;
  if (canPrompt) {
    btnInstallApp.textContent = '⬇ Install app';
    btnInstallApp.title = 'Install Paratracker';
  } else if (canIos) {
    btnInstallApp.textContent = '⬇ Add to Home Screen';
    btnInstallApp.title = 'Add Paratracker to Home Screen';
  }
  if (!show && installAppModal) installAppModal.hidden = true;
}
function closeInstallAppModal(restoreFocus = false) {
  if (!installAppModal || installAppModal.hidden) return;
  installAppModal.hidden = true;
  if (restoreFocus) btnInstallApp?.focus();
}
btnInstallApp?.addEventListener('click', async (event) => {
  event.stopPropagation();
  if (window.__pwaInstallPrompt) {
    const prompt = window.__pwaInstallPrompt;
    window.__pwaInstallPrompt = null;
    syncInstallAppButton();
    try { prompt.prompt(); await prompt.userChoice; } catch (e) {}
    syncInstallAppButton();
    closeToolbarMenu(false);
    return;
  }
  if (canShowIosInstall()) {
    if (installAppModal) installAppModal.hidden = !installAppModal.hidden;
  }
});
installAppClose?.addEventListener('click', (event) => {
  event.stopPropagation();
  closeInstallAppModal(true);
});
installAppModal?.addEventListener('click', event => event.stopPropagation());
window.addEventListener('pwa-install-available', syncInstallAppButton);
window.addEventListener('pwa-installed', syncInstallAppButton);
window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', syncInstallAppButton);
syncInstallAppButton();

// On desktop the floating menus open after a short hover-intent delay.
// Touch/mobile keeps the original click-only behavior.
const desktopMenuHover = window.matchMedia('(min-width: 801px) and (hover: hover)');
const MENU_HOVER_OPEN_DELAY_MS = 150;
const MENU_HOVER_CLOSE_DELAY_MS = 100;
function bindDesktopMenuHover(control, open, close, options = null) {
  if (!control) return;
  const config = Array.isArray(options) ? { openTargets: options } : (options || {});
  const targets = config.openTargets && config.openTargets.length ? config.openTargets : [control];
  const openDelay = config.openDelay ?? MENU_HOVER_OPEN_DELAY_MS;
  const closeDelay = config.closeDelay ?? MENU_HOVER_CLOSE_DELAY_MS;
  let openTimer = null;
  let closeTimer = null;
  let suppressNextClick = false;
  const cancelOpen = () => {
    if (openTimer === null) return;
    clearTimeout(openTimer);
    openTimer = null;
  };
  const cancelClose = () => {
    if (closeTimer === null) return;
    clearTimeout(closeTimer);
    closeTimer = null;
  };

  // Re-entering any part of the control cancels a pending close, but only the
  // configured trigger targets start an open timer.
  control.addEventListener('mouseenter', cancelClose);
  for (const target of targets) {
    target.addEventListener('mouseenter', () => {
      if (!desktopMenuHover.matches) return;
      cancelClose();
      if (openTimer !== null) return;
      openTimer = setTimeout(() => {
        openTimer = null;
        open();
      }, openDelay);
    });
    // Keyboard focus opens immediately; suppress the Enter/Space click that
    // would otherwise toggle the freshly opened panel closed again.
    target.addEventListener('focusin', () => {
      if (!desktopMenuHover.matches) return;
      let focusVisible = true;
      try { focusVisible = target.matches(':focus-visible'); } catch (e) {}
      if (!focusVisible) return;
      cancelOpen();
      cancelClose();
      suppressNextClick = true;
      open();
    });
    target.addEventListener('click', event => {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  control.addEventListener('mouseleave', () => {
    if (!desktopMenuHover.matches || control.contains(document.activeElement)) return;
    cancelOpen();
    if (closeTimer !== null) return;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      close(false);
    }, closeDelay);
  });
  // Clicks remain immediate and must never be undone by a pending hover timer.
  control.addEventListener('pointerdown', () => {
    suppressNextClick = false;
    cancelOpen();
    cancelClose();
  }, true);
}

// The preference control also contains the saved-location cycle button.
// Only the gear and the panel should open it; hovering the location button must not.
bindDesktopMenuHover(mapFilterControl, () => openFilterPanel(false), closeFilterPanel,
  [mapFilterToggle, mapFilterPanel]);
bindDesktopMenuHover(toolbarMenuControl, openToolbarMenu, closeToolbarMenu);

// Leaflet expands/collapses its Layers control immediately on container hover.
// Replace that pair with the same intent-timed behavior as the other menus.
const layersControlEl = layersControl.getContainer();
if (layersControlEl) {
  L.DomEvent.off(layersControlEl, {
    mouseenter: layersControl._expandSafely,
    mouseleave: layersControl.collapse
  }, layersControl);
  bindDesktopMenuHover(layersControlEl,
    () => (layersControl._expandSafely || layersControl.expand).call(layersControl),
    () => layersControl.collapse(),
    { openTargets: [layersToggle].filter(Boolean) });

  // Any tap/click away from the Layers control dismisses its panel, including
  // clicks on the 2D map or the 3D canvas.
  document.addEventListener('pointerdown', event => {
    if (!layersControlEl.contains(event.target)) layersControl.collapse();
  }, true);

  // Choosing a base/overlay option also dismisses the panel. The toggle button
  // is excluded so the normal Leaflet expand/collapse click still works.
  layersControlEl.addEventListener('click', event => {
    if (event.target.closest?.('.leaflet-control-layers-toggle')) return;
    layersControl.collapse();
  });
}

const shortcutsControl = $('shortcutsControl');
const shortcutsModal = $('shortcutsModal');
const btnShortcuts = $('btnShortcuts');
function openShortcuts(restoreFocus = false) {
  if (!shortcutsModal.hidden) return;
  openToolbarMenu();
  shortcutsModal.hidden = false;
  btnShortcuts.setAttribute('aria-expanded', 'true');
  if (restoreFocus) {
    const close = $('shortcutsClose');
    if (close) close.focus();
  }
}
function closeShortcuts(restoreFocus = false) {
  if (shortcutsModal.hidden) return;
  shortcutsModal.hidden = true;
  btnShortcuts.setAttribute('aria-expanded', 'false');
  if (restoreFocus) btnShortcuts.focus();
}
function toggleShortcuts(restoreFocus = false) {
  if (shortcutsModal.hidden) openShortcuts(restoreFocus);
  else closeShortcuts(restoreFocus);
}
btnShortcuts.addEventListener('click', event => {
  event.stopPropagation();
  toggleShortcuts(true);
});
$('shortcutsClose').addEventListener('click', event => {
  event.stopPropagation();
  closeShortcuts(true);
});
shortcutsModal.addEventListener('click', event => event.stopPropagation());


function normalizeAirspaceGeoJson(gj) {
  if (!gj || typeof gj !== 'object') return null;
  if (gj.type === 'FeatureCollection' && Array.isArray(gj.features)) {
    const features = gj.features.filter(f => f && f.type === 'Feature' && f.geometry);
    return features.length ? { type: 'FeatureCollection', features } : null;
  }
  if (gj.type === 'Feature' && gj.geometry) {
    return { type: 'FeatureCollection', features: [gj] };
  }
  if (typeof gj.type === 'string' && gj.coordinates) {
    return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: gj.properties || {}, geometry: gj }] };
  }
  return null;
}

function deriveAirspaceName(gj, fileName, index) {
  const first = gj && gj.features && gj.features[0];
  const props = first && first.properties ? first.properties : {};
  return cleanName(props.name || props.title) ||
    cleanName(String(fileName || '').replace(/\.(geojson|json|txt)$/i, '')) ||
    `Airspace ${index}`;
}

function saveSavedAirspaces() {
  try {
    localStorage.setItem(SAVED_AIRSPACES_STORAGE_KEY, JSON.stringify(savedAirspaces.filter(a => !a.transient)));
    return true;
  } catch (e) {
    return false;
  }
}

function airspaceVisibleFeatureCollection(geojson) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  const out = [];
  for (const f of features) {
    if (!f || f.type !== 'Feature' || !f.geometry) continue;
    if (!airspaceFeatureVisible(f.properties || {})) continue;
    out.push(f);
  }
  return { type: 'FeatureCollection', features: out };
}

function renderAirspaceLayer(opts = {}) {
  s3dAirspaceDataVersion++;
  airspaceLayer.clearLayers();
  const enabledEntries = savedAirspaces.filter(a => a && a.enabled !== false);
  for (const entry of enabledEntries) airspaceLayer.addData(airspaceVisibleFeatureCollection(entry.geojson));
  sync3DAirspace();
  const autoAdd = opts.autoAdd !== undefined ? !!opts.autoAdd : map.hasLayer(airspaceLayer);
  if (autoAdd && enabledEntries.length && !map.hasLayer(airspaceLayer)) airspaceLayer.addTo(map);
  syncClearAirspaceButton();
  renderAirspaceClassList();
  if (opts.autoAdd && enabledEntries.length && airspaceLayer.getLayers().length === 0) {
    showToast('Airspace loaded but hidden by current class/altitude filters', 3000);
  }
}

function renderSavedAirspaces() {
  const list = $('savedAirspaceList');
  if (!list) return;
  if (!savedAirspaces.length) {
    list.innerHTML = '<span class="airspace-empty">No saved airspaces</span>';
    return;
  }
  list.innerHTML = savedAirspaces.map(a =>
    `<span class="bookmark-item airspace-item${a.enabled === false ? ' is-disabled' : ''}">` +
    `<input type="checkbox" class="airspace-toggle" data-airspace-toggle="${esc(a.id)}" ${a.enabled !== false ? 'checked' : ''} title="${a.enabled !== false ? 'Hide' : 'Show'} ${esc(a.name)}" aria-label="Toggle ${esc(a.name)}">` +
    `<button type="button" class="bookmark-pill" data-airspace="${esc(a.id)}" title="Show ${esc(a.name)}">${esc(a.name)}</button>` +
    `<button type="button" class="bookmark-delete icon-close" data-airspace-delete="${esc(a.id)}" title="Delete ${esc(a.name)}" aria-label="Delete ${esc(a.name)}">×</button>` +
    `</span>`
  ).join('');
}

$('savedAirspaceList').addEventListener('click', e => {
  const toggle = e.target.closest('[data-airspace-toggle]');
  if (toggle) {
    e.stopPropagation();
    const entry = savedAirspaces.find(a => a.id === toggle.dataset.airspaceToggle);
    if (!entry) return;
    entry.enabled = !toggle.checked ? false : !!toggle.checked;
    saveSavedAirspaces();
    renderSavedAirspaces();
    renderAirspaceLayer();
    return;
  }
  const del = e.target.closest('[data-airspace-delete]');
  if (del) {
    e.stopPropagation();
    const entry = savedAirspaces.find(a => a.id === del.dataset.airspaceDelete);
    savedAirspaces = savedAirspaces.filter(a => a.id !== del.dataset.airspaceDelete);
    saveSavedAirspaces();
    renderSavedAirspaces();
    renderAirspaceLayer();
    if (entry) showToast(`Removed airspace "${entry.name}"`, 2200);
    return;
  }
  const pill = e.target.closest('[data-airspace]');
  if (!pill) return;
  e.stopPropagation();
  const entry = savedAirspaces.find(a => a.id === pill.dataset.airspace);
  if (!entry) return;
  if (entry.enabled === false) { entry.enabled = true; saveSavedAirspaces(); renderSavedAirspaces(); }
  renderAirspaceLayer({ autoAdd: true });
  const layerBounds = L.geoJSON(entry.geojson).getBounds();
  if (layerBounds.isValid()) map.fitBounds(layerBounds.pad(0.15), { maxZoom: 13 });
  showToast(`Showing "${entry.name}"`, 2200);
});

function syncAirspaceSettingsUI() {
  const flat = document.getElementById('airspaceModeFlat');
  const vol = document.getElementById('airspaceModeVolumes');
  if (flat) { flat.classList.toggle('active', airspacePrefs.mode3d === 'flat'); flat.setAttribute('aria-pressed', String(airspacePrefs.mode3d === 'flat')); }
  if (vol) { vol.classList.toggle('active', airspacePrefs.mode3d !== 'flat'); vol.setAttribute('aria-pressed', String(airspacePrefs.mode3d !== 'flat')); }
  const op = document.getElementById('airspaceOpacity');
  if (op) op.value = String(Math.round((airspacePrefs.fillOpacity || 0.12) * 100));
  const maxAlt = document.getElementById('airspaceMaxAlt');
  const maxAltM = airspacePrefs.maxAltM || 3810;
  const maxAltVal = document.getElementById('airspaceMaxAltVal');
  if (maxAltM >= 95000) {
    if (maxAlt) maxAlt.value = '305';
    if (maxAltVal) maxAltVal.textContent = 'All';
  } else {
    const maxVal = Math.round(maxAltM / 0.3048 / 100);
    const clamped = Math.max(50, Math.min(300, maxVal));
    if (maxAlt) maxAlt.value = String(clamped);
    if (maxAltVal) maxAltVal.textContent = String(clamped);
  }
  const g = airspacePrefs.groups || {};
  const setC = (id, key) => { const el = document.getElementById(id); if (el) el.checked = g[key] !== false; };
  setC('asClassControlled', 'controlled');
  setC('asClassRestricted', 'restricted');
  setC('asClassGlider', 'glider');
  setC('asClassOther', 'other');
  renderAirspaceClassList();
}
function getLoadedAirspaceClasses() {
  const set = new Set();
  for (const entry of savedAirspaces || []) {
    const features = Array.isArray(entry?.geojson?.features) ? entry.geojson.features : [];
    for (const f of features) {
      const ac = airspaceClassRaw(f?.properties || {});
      if (ac) set.add(ac);
    }
  }
  for (const k of Object.keys(airspacePrefs.classes || {})) if (k) set.add(k.toUpperCase());
  return [...set].sort((a,b) => a.localeCompare(b));
}
function renderAirspaceClassList() {
  const list = document.getElementById('airspaceClassList');
  if (!list) return;
  const classes = getLoadedAirspaceClasses();
  if (!classes.length) {
    list.innerHTML = '<span class="airspace-empty">No classes loaded</span>';
    return;
  }
  list.innerHTML = classes.map(ac => {
    const enabled = airspaceClassEnabled({ airspaceClass: ac });
    const gid = airspaceGroupId({ airspaceClass: ac });
    const color = airspaceGroupColor(gid);
    return `<label title="${esc(gid)}"><input type="checkbox" data-as-class="${esc(ac)}" ${enabled ? 'checked' : ''}><span style="color:${esc(color)}">●</span> ${esc(ac)}</label>`;
  }).join('');
}
function refreshAirspaceDisplay() {
  renderAirspaceLayer();
  renderAirspaceClassList();
}
function initAirspaceSettingsUI() {
  syncAirspaceSettingsUI();
  document.getElementById('airspaceModeFlat')?.addEventListener('click', () => {
    airspacePrefs.mode3d = 'flat'; saveAirspacePrefs(); syncAirspaceSettingsUI(); refreshAirspaceDisplay();
  });
  document.getElementById('airspaceModeVolumes')?.addEventListener('click', () => {
    airspacePrefs.mode3d = 'volumes'; saveAirspacePrefs(); syncAirspaceSettingsUI(); refreshAirspaceDisplay();
  });
  let airspaceRefreshTimer = null;
  const scheduleAirspaceRefresh = (ms = 150) => { clearTimeout(airspaceRefreshTimer); airspaceRefreshTimer = setTimeout(() => { airspaceRefreshTimer = null; refreshAirspaceDisplay(); }, ms); };
  const applyAirspaceOpacityLive = () => {
    const baseAlpha = Math.max(0.02, Math.min(1, Number(airspacePrefs.fillOpacity) || 0.12));
    const g = s3dArrowLayer?.airspaceGroup;
    if (g && airspacePrefs.mode3d !== 'flat') {
      for (const c of g.children) {
        const m = c.material; if (!m) continue;
        const kind = c.userData?.airspaceKind;
        if (kind === 'cap') m.opacity = baseAlpha;
        else if (kind === 'wall') m.opacity = baseAlpha * (0.7 + 0.3 * baseAlpha);
      }
    }
    try { if (map3d?.getLayer('ogn-3d-airspace-fill')) map3d.setPaintProperty('ogn-3d-airspace-fill', 'fill-opacity', Math.max(0, airspacePrefs.fillOpacity)); } catch(_) {}
  };
  document.getElementById('airspaceOpacity')?.addEventListener('input', e => {
    airspacePrefs.fillOpacity = Math.max(0, Math.min(1, Number(e.target.value) / 100));
    saveAirspacePrefs(); applyAirspaceOpacityLive();
  });
  document.getElementById('airspaceMaxAlt')?.addEventListener('input', e => {
    const raw = Math.max(50, Math.min(305, Number(e.target.value) || 125));
    const v = document.getElementById('airspaceMaxAltVal');
    if (raw >= 305) {
      airspacePrefs.maxAltM = 999999;
      if (v) v.textContent = 'All';
    } else {
      airspacePrefs.maxAltM = raw * 100 * 0.3048;
      if (v) v.textContent = String(raw);
    }
    saveAirspacePrefs(); scheduleAirspaceRefresh(180);
  });
  const bindG = (id, key) => document.getElementById(id)?.addEventListener('change', e => {
    airspacePrefs.groups[key] = !!e.target.checked;
    // clear per-class overrides in this group so group toggle takes effect
    for (const ac of Object.keys(airspacePrefs.classes || {})) {
      if (airspaceGroupId({ airspaceClass: ac }) === key) delete airspacePrefs.classes[ac];
    }
    saveAirspacePrefs(); syncAirspaceSettingsUI(); refreshAirspaceDisplay();
  });
  bindG('asClassControlled','controlled'); bindG('asClassRestricted','restricted'); bindG('asClassGlider','glider'); bindG('asClassOther','other');
  document.getElementById('airspaceClassList')?.addEventListener('change', e => {
    const cb = e.target.closest('[data-as-class]');
    if (!cb) return;
    const ac = String(cb.dataset.asClass || '').toUpperCase();
    if (!ac) return;
    airspacePrefs.classes[ac] = !!cb.checked;
    saveAirspacePrefs(); refreshAirspaceDisplay();
  });
}
initAirspaceSettingsUI();


document.addEventListener('click', e => {
  if (!mapFilterControl.contains(e.target)) closeFilterPanel(false);
  if (!toolbarMenuControl.contains(e.target)) closeToolbarMenu(false);
  if (!shortcutsControl.contains(e.target)) closeShortcuts(false);
  if (searchPanel && searchToggle && !searchPanel.contains(e.target) && !searchToggle.contains(e.target)) {
    closeSearchPanel(false);
  }
});
function aircraftForCopyShortcut() {
  const list = $('aircraftList');
  const active = document.activeElement;
  if (list && active && list.contains(active)) {
    const row = active.closest('.aircraft[data-key]');
    if (row) return findAircraftByAddress(row.dataset.key);
  }
  return activeTrackAddress ? findAircraftByAddress(activeTrackAddress) : null;
}

document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
  const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(target && target.isContentEditable);

  if (event.key === 'Escape') {
    event.preventDefault();
    if (searchPanel && !searchPanel.hidden) { closeSearchPanel(true); return; }
    if (isCompetitionsOpen()) { closeCompetitions(true); return; }
    if (!shortcutsModal.hidden) { closeShortcuts(true); return; }
    if (editable && target && typeof target.blur === 'function') { target.blur(); return; }
    if (!toolbarMenuPanel.hidden) { closeToolbarMenu(true); return; }
    if (replayActive && (replayChaseActive || replayFpvActive)) { disableReplayCameraMode(); return; }
    if (!replayActive && (followChaseActive || followFpvActive)) { disableFollowCameraMode(); return; }
    if (measureMode) setMeasureMode(false);
    else if (!mapFilterPanel.hidden) closeFilterPanel(true);
    else if ($('mapWrap').classList.contains('map-fullscreen')) toggleMapFullscreen();
    else if (selectedTracks.size > 0) { clearAllTracks(); render(); }
    return;
  }

  if (editable) return;

  const key = event.key.toLowerCase();
  // Cinematic camera: [ / ] cycle shots, 0 returns to auto, 1-5 pin a shot.
  if (cinematicMode && cineKeyCommand(event.key)) {
    event.preventDefault();
    syncCineButton();
    render();
    return;
  }
  if (event.key === '?') {
    event.preventDefault();
    toggleShortcuts(true);
  } else if (event.key === '/') {
    event.preventDefault();
    openSearchPanel();
  } else if (event.key === ' ' && !event.repeat) {
    // F6: Space toggles replay playback; a focused button keeps native Space.
    if (replayActive && tag !== 'BUTTON') {
      event.preventDefault();
      if (replayRafId !== null) stopReplayPlayback();
      else startReplayPlayback();
      updateUrlHash(true);
    }
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    // F6: scrub the replay clock ±60 s (auto-repeat holds = continuous scrub).
    if (replayActive) {
      event.preventDefault();
      keyboardScrubReplay((event.key === 'ArrowRight' ? 1 : -1) * 60 * 1000);
    }
  } else if (key === 'r') {
    event.preventDefault();
    setReplayMode(!replayActive);
  } else if (key === 'm') {
    event.preventDefault();
    setMeasureMode(!measureMode);
  } else if (key === 'f') {
    event.preventDefault();
    if (!replayActive && activeTrackAddress) toggleFollow(activeTrackAddress);
  } else if (key === 'c') {
    // Row-focused C is handled (and stops propagation) by #aircraftList above.
    // This fallback covers map/toolbar focus while a track is active.
    const a = aircraftForCopyShortcut();
    if (a && Number.isFinite(a.lat) && Number.isFinite(a.lon)) {
      event.preventDefault();
      if (event.shiftKey) copySarInfo(a);
      else copyTextToClipboard(`${a.lat.toFixed(6)}, ${a.lon.toFixed(6)}`, 'Coordinates copied');
    }
  }
});

$('emergencyJump').addEventListener('click', () => {
  const addr = $('emergencyJump').dataset.addr;
  if (addr) jumpToAlertAddress(addr);
});
$('emergencyBannerClose').addEventListener('click', () => {
  emergencyBannerDismissedSig = $('emergencyBanner').dataset.sig || null;
  $('emergencyBanner').classList.remove('show');
});

$('btnReplay').addEventListener('click', () => setReplayMode(!replayActive));
(() => {
  const bar = $('replayBar');
  if (!bar) return;
  let drag = null;
  let suppressNextClick = false;
  bar.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // The slider and the IGC panel own their gestures. Everything else,
    // buttons included, can start a drag candidate: a tap still clicks the
    // button, and only >4 px of movement turns it into a bar drag.
    if (e.target.closest?.('input[type=range],.replay-igc-panel,a,label')) return;
    const wrap = $('mapWrap');
    if (!wrap || bar.hidden || !bar.classList.contains('show')) return;
    const rect = bar.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY,
      left: rect.left - wrapRect.left, top: rect.top - wrapRect.top, moved: false };
    e.stopPropagation();
  });
  // Moves are tracked on window, not the bar: a fast first move can already be
  // outside the bar, and capturing the pointer on pointerdown would retarget
  // (and break) the clicks on the bar's buttons.
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    // Threshold so taps on buttons still reach them.
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    e.preventDefault();
    setReplayBarActivePos({ left: drag.left + dx, top: drag.top + dy });
    bar.classList.add('dragging');
    applyReplayBarPosition();
  });
  const stop = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.moved) {
      // Swallow only the click generated by this same gesture; a later
      // deliberate click on a button must still work.
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 0);
    }
    drag = null;
    bar.classList.remove('dragging');
    if (replayBarActivePos()) { applyReplayBarPosition(); persistReplayBarPosition(); }
  };
  window.addEventListener('pointerup', stop);
  window.addEventListener('pointercancel', stop);
  // A drag that started on the clock must not also toggle its time mode.
  bar.addEventListener('click', (e) => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  window.addEventListener('resize', () => { if (replayActive) applyReplayBarPosition(); });
})();
// Replay video export lives in export.js; it binds the Export button itself.
initExport({
  replayActive: () => replayActive,
  map3dActive: () => map3dActive,
  map3dReady: () => map3dReady,
  map3d: () => map3d,
  replayFollowAddress: () => replayFollowAddress,
  replayFocusLabel,
  replayTsMs: () => replayTsMs,
  replayRafId: () => replayRafId,
  watchHudCollapsed: () => watchHudCollapsed,
  profileGeom: () => profileGeom,
  profileCollapsed: () => profileCollapsed,
  THEME,
  showToast,
});
$('replayExit').addEventListener('click', () => setReplayMode(false));
$('replayIgcImport').addEventListener('click', () => $('replayIgcInput').click());
$('replayIgcInput').addEventListener('change', async (e) => {
  const files = e.target.files;
  if (files && files.length) await importIgcFiles(files);
  e.target.value = '';
});
$('replayIgcAlign').addEventListener('click', () => {
  igcAlignMode = igcAlignMode === 'start' ? 'none' : 'start';
  if (replaySource === 'igc') {
    syncIgcReplayWindow();
    updateReplayTrackLine(true);
    loadReplaySlice();
  }
  syncIgcReplayUi();
});
const replayDropTargets = [$('replayBar'), $('mapWrap')];
for (const el of replayDropTargets) {
  if (!el) continue;
  el.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); el.classList.add('drop-active'); }
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-active'));
  el.addEventListener('drop', async (e) => {
    const files = e.dataTransfer?.files;
    if (!files || !files.length) return;
    const igcFiles = [...files].filter(f => /\.igc$/i.test(f.name));
    if (!igcFiles.length) return;
    e.preventDefault();
    el.classList.remove('drop-active');
    await importIgcFiles(igcFiles);
  });
}
$('replayTime').addEventListener('click', () => {
  if ($('replayTime').disabled) return;
  replayTimeMode = replayTimeMode === 'browser' ? 'track' : 'browser';
  saveMenuPrefs();
  replayTimeReadoutSig = '';
  updateReplayTimeReadout();
  if (replayFocusMarker) {
    replayFocusMarker._tooltipSig = '';
    updateReplayFocusMarker();
  }
});
$('btnMeasure').addEventListener('click', () => setMeasureMode(!measureMode));
$('btnShareView')?.addEventListener('click', (event) => {
  event.preventDefault();
  closeToolbarMenu();
  copyTextToClipboard(getShareUrl(), 'View link copied');
});
$('profileToggle')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (profileDragMoved) return; // pointer drag ended; don't toggle too
  profileCollapsed = true;
  try { localStorage.setItem('ogn_profile_collapsed', '1'); } catch (_) {}
  renderProfile(true);
});
(() => {
  const panel = $('profilePanel');
  if (!panel) return;
  panel.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Never capture the pointer for the caret: setPointerCapture retargets the
    // following click to the panel, so a tap on the chevron never collapsed it.
    if (panel.hidden || e.target.closest('.profile-dot, #profileToggle, .profile-caret')) return;
    profileDrag = { id: e.pointerId, y: e.clientY, top: panel.getBoundingClientRect().top - $('mapWrap').getBoundingClientRect().top };
    profileDragMoved = false;
    try { panel.setPointerCapture(e.pointerId); } catch (_) {}
  });
  panel.addEventListener('pointermove', (e) => {
    if (!profileDrag || e.pointerId !== profileDrag.id) return;
    const dy = e.clientY - profileDrag.y;
    if (Math.abs(dy) > 4) { profileDragMoved = true; panel.classList.add('dragging'); }
    if (!profileDragMoved) return;
    e.preventDefault();
    profilePos = { top: profileDrag.top + dy };
    applyProfilePosition();
  });
  const stop = (e) => {
    if (!profileDrag || e.pointerId !== profileDrag.id) return;
    try { panel.releasePointerCapture(e.pointerId); } catch (_) {}
    panel.classList.remove('dragging');
    profileDrag = null;
    if (profileDragMoved) {
      try { localStorage.setItem('ogn_profile_position', JSON.stringify(profilePos)); } catch (_) {}
    }
    setTimeout(() => { profileDragMoved = false; }, 0);
  };
  panel.addEventListener('pointerup', stop);
  panel.addEventListener('pointercancel', stop);
  panel.addEventListener('lostpointercapture', stop);
  window.addEventListener('resize', () => {
    if (profilePos && profileOn) applyProfilePosition();
    // The SVG viewBox is sized in real pixels; a width change must redraw it
    // or the terrain/dots get stretched until the next live tick.
    if (profileOn) renderProfile(true);
  });
})();
$('profileBody')?.addEventListener('click', (e) => {
  const g = e.target.closest('.profile-dot');
  if (!g) return;
  const addr = g.dataset.addr;
  if (!addr) return;
  // In replay the listed aircraft is not in the live array: focus it on the
  // replay timeline instead of ignoring the click.
  if (replayActive) {
    if ((replayPoints || []).some(p => p.id === addr)) G.focusReplayAircraft?.(addr);
    revealMapForListAction();
    return;
  }
  if (!findAircraftByAddress(addr)) return;
  if (!selectedTracks.has(addr)) toggleSelection(addr, false);
  revealMapForListAction();
  openAircraftOnMap(addr);
});
$('profileBody')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const g = e.target.closest('.profile-dot');
  if (!g) return;
  e.preventDefault();
  g.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
$('measureReadout').addEventListener('click', e => {
  if (!e.target.closest('[data-measure-clear]')) return;
  e.stopPropagation();
  clearMeasure();
  if (measureMode) setMeasureMode(false);
});
function handleReplayScrub() {
  const slider = $('replaySlider');
  // Some mobile browsers only fire change at the end of a drag; input fires
  // continuously. Ignore the duplicate event for the same slider position.
  if (slider.value === lastReplayScrubValue) return;
  lastReplayScrubValue = slider.value;
  replayTsMs = replayTsFromSlider();
  lastReplaySliceMinute = null;
  noteReplaySeek(replayTsMs);
  updateReplayTimeReadout(replayTsMs);
  updateReplayFocusMarker();
  updateReplayTrackLine();
  syncReplayTrackUi();
  loadReplaySlice();
  // F1: keep the URL in step with the scrubbed moment (debounced — a drag
  // coalesces into one write and the released position lands within 1 s).
  updateUrlHash();
}
$('replaySlider').addEventListener('input', handleReplayScrub);
$('replaySlider').addEventListener('change', handleReplayScrub);
// A drag is a user taking control; stop playback so the clock cannot fight it.
for (const evt of ['pointerdown', 'touchstart']) {
  $('replaySlider').addEventListener(evt, stopReplayPlayback, { passive: true });
}
$('replayPlay').addEventListener('click', () => {
  if (replayRafId !== null) stopReplayPlayback();
  else startReplayPlayback();
  // F1: a pause is the moment a user is most likely to share — write it to
  // the URL immediately so the copied link carries this exact time.
  updateUrlHash(true);
});
// Aircraft labels mode (Preferences segmented control): 'none' hides every
// marker label (live and replay; replay HUD lines too) except selected/
// focused aircraft via the body class; 'declutter' (default) runs the
// collision passes; 'all' forces every candidate label on (viewport-edge
// guard and the camera-moving hide still apply). Migrated from the old
// ON/OFF toggle (replayLabelsHidden) and the legacy replay-bar storage key.
if (savedReplayLabelsHidden === null) {
  try { replayLabelsHidden = localStorage.getItem('ogn_replay_labels_hidden') === '1'; } catch (_) {}
} else if (savedReplayLabelsHidden !== true) {
  try { if (localStorage.getItem('ogn_replay_labels_hidden') === '1') replayLabelsHidden = true; } catch (_) {}
}
if (!['none', 'declutter', 'all'].includes(labelsMode) || (replayLabelsHidden && labelsMode === 'declutter')) {
  labelsMode = replayLabelsHidden ? 'none' : 'declutter';
}
savedLabelsMode = labelsMode;
replayLabelsHidden = labelsMode === 'none';
savedReplayLabelsHidden = replayLabelsHidden;
function syncReplayLabelsToggle() {
  document.body.classList.toggle('replay-labels-hidden', labelsMode === 'none');
  document.querySelectorAll('.labels-mode-btn').forEach(btn => {
    const active = btn.dataset.labelsMode === labelsMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
function setReplayLabelsMode(mode) {
  if (!['none', 'declutter', 'all'].includes(mode) || labelsMode === mode) return;
  labelsMode = mode;
  savedLabelsMode = mode;
  replayLabelsHidden = mode === 'none';
  savedReplayLabelsHidden = replayLabelsHidden;
  saveMenuPrefs();
  try { localStorage.removeItem('ogn_replay_labels_hidden'); } catch (_) {}
  syncReplayLabelsToggle();
  scheduleMarkerLabelUpdate(true);
  if (map3dActive) s3dUpdateDomLabelsCollision();
}
function setReplayLabelsHidden(on) {
  setReplayLabelsMode(on ? 'none' : 'declutter');
}
syncReplayLabelsToggle();
// F6: keyboard scrub takes control like a slider drag — playback stops, the
// clock moves ±60 s clamped to the window, every dependent view follows.
function keyboardScrubReplay(deltaMs) {
  const w = replayWindow();
  const ts = Math.max(w.start, Math.min(w.end, replayTsMs + deltaMs));
  if (ts === replayTsMs) return;
  stopReplayPlayback();
  replayTsMs = ts;
  lastReplaySliceMinute = null;
  updateReplaySliderFromTs();
  updateReplayTimeReadout(replayTsMs);
  updateReplayFocusMarker();
  updateReplayTrackLine();
  syncReplayTrackUi();
  loadReplaySlice();
  updateUrlHash();
}
/** Tap for one step; press-and-hold (mouse or touch) repeats, accelerating slightly. */
function bindReplaySpeedHold(id, delta) {
  const btn = $(id);
  if (!btn) return;
  let timer = null;
  let period = 0;
  let lastPointerTs = 0;
  const blockSelection = e => e.preventDefault();

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    period = 0;
    document.removeEventListener('selectstart', blockSelection, true);
    document.removeEventListener('dragstart', blockSelection, true);
  };
  const tick = () => {
    adjustReplaySpeed(delta);
    period = Math.max(35, period ? period - 8 : 80);
    timer = setTimeout(tick, period);
  };

  btn.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault(); // block drag/selection and the touch callout on long press
    lastPointerTs = Date.now();
    stop();
    // Selection is hit-tested outside the button while dragging, so guard it globally.
    document.addEventListener('selectstart', blockSelection, true);
    document.addEventListener('dragstart', blockSelection, true);
    adjustReplaySpeed(delta);
    timer = setTimeout(tick, 300);
    try { btn.setPointerCapture(e.pointerId); } catch (_) { /* older browsers */ }
  });
  btn.addEventListener('selectstart', blockSelection);
  btn.addEventListener('contextmenu', blockSelection);
  for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture']) btn.addEventListener(evt, stop);
  btn.addEventListener('click', e => {
    // Pointer-driven clicks were handled on pointerdown; only keyboard activation needs this.
    if (Date.now() - lastPointerTs > 600) adjustReplaySpeed(delta);
  });
  btn.addEventListener('wheel', e => {
    e.preventDefault();
    const wheelDelta = e.deltaY < 0 ? 1 : (e.deltaY > 0 ? -1 : 0);
    if (wheelDelta) adjustReplaySpeed(wheelDelta);
  }, { passive: false });
}

bindReplaySpeedHold('replaySpeedDown', -1);
bindReplaySpeedHold('replaySpeedUp', 1);
$('replaySpeedValue').addEventListener('click', () => {
  const current = replaySpeed();
  const nextIndex = REPLAY_SPEED_STEPS.findIndex(step => step > current);
  replaySpeedValue = REPLAY_SPEED_STEPS[nextIndex === -1 ? 0 : nextIndex];
  syncReplaySpeedUi();
});
$('replayReverse').addEventListener('click', () => {
  replayDirection = -replayDirection;
  syncReplayDirectionButton();
});
$('followChaseBtn')?.addEventListener('click', () => cycleFollowCameraMode());

// Cinematic camera toggle: shares state between live and replay, persisted
// with the menu prefs. Shown whenever there is a follow target (it mirrors the
// follow-mode button's visibility).
let cineBtnSig = '';
// Competition tours only make sense over the task: with a task active but the
// view panned away from its bounds, the toggle is hidden (user directive).
// Unreadable viewport or missing bounds keep it visible - never hide on doubt.
function compTaskInView() {
  try {
    const b = activeTaskBounds?.();
    if (!b || ![b.south, b.west, b.north, b.east].every(Number.isFinite)) return true;
    const vb = currentBounds();
    if (!vb || typeof vb.intersects !== 'function') return true;
    return vb.intersects(L.latLngBounds([b.south, b.west], [b.north, b.east]));
  } catch (_) { return true; }
}
let cinePoolReplayMode = null;
// User-selected aircraft (not the auto top-3) with a position, nearest to the
// viewport centre first. `inView` marks those inside the current viewport,
// which cine treats as camera range: a multi-selection is handed to the tour
// only when every member is in view; otherwise the closest one is followed.
function cineSelectedAircraft() {
  const out = [];
  try {
    for (const addr of selectedTracks.keys()) {
      if (autoSelectedTracks.has(addr)) continue;
      let pos = null;
      if (replayActive) {
        const key = String(addr).toLowerCase();
        const p = (replayPoints || []).find(p => p && Number.isFinite(p.lat) && !p.noFix &&
          (String(p.id).toLowerCase() === key ||
           String(canonicalAddress(p.id) || '').toLowerCase() === key));
        pos = p ? { lat: p.lat, lon: p.lon } : null;
      } else {
        const a = findAircraftByAddress(addr);
        pos = a && Number.isFinite(a.lat) && Number.isFinite(a.lon) ? { lat: a.lat, lon: a.lon } : null;
      }
      if (!pos) continue;
      const ll = L.latLng(pos.lat, pos.lon);
      out.push({ addr, d: map.getCenter().distanceTo(ll), inView: map.getBounds().contains(ll) });
    }
  } catch (_) {}
  out.sort((a, b) => a.d - b.d);
  return out;
}
// Whether the cinematic camera is actually applying right now: the mode flag
// alone is not enough. The director only runs inside a chase (or the auto
// tour), so a persisted/leftover flag with a plain follow used to light the
// button while nothing happened - the first tap then turned it OFF and only
// the second one entered chase. The button and the tap both use this state.
function cineButtonUiState() {
  const mapOk = map3dReady && map3dActive && !map3dPaused;
  // A subject captured in one transport mode is meaningless in the other.
  if (cineSelectionPoolActive() && cinePoolReplayMode !== replayActive) setCineSelectionSubjects(null);
  // Cine needs a subject it can actually frame: a followed aircraft with a
  // position at the playhead, a user selection in view (activating follows it
  // or hands several to the tour), or a competition field the tour can film.
  // An empty/all-landed field leaves the tour with nothing to frame, so the
  // button stays hidden rather than doing nothing.
  const following = replayActive ? !!replayFollowAddress : !!followedAddress;
  let subjectOk = false;
  if (following) {
    if (replayActive) {
      const pos = interpolateReplayFocusPosition(replayTsMs);
      subjectOk = !!(pos && Number.isFinite(pos.lat) && !pos.noFix);
    } else {
      subjectOk = !!findAircraftByAddress(followedAddress);
    }
  }
  let selectionReady = false;
  if (!subjectOk) {
    try { selectionReady = cineSelectedAircraft().length > 0; } catch (_) { selectionReady = false; }
  }
  let compActive = false;
  try { compActive = !!activeTask?.() && compTaskInView(); } catch (_) {}
  let tourReady = false;
  if (compActive && !subjectOk) {
    try {
      if (replayActive) {
        // Ranked includes landed records (the replay tour ranks standings), so
        // also require someone actually flying at this moment of the replay.
        tourReady = competitionRankedAddresses(1).length > 0 &&
          (replayPoints || []).some(p => p && Number.isFinite(p.lat) && !p.noFix &&
            Number(p.speed) > 2 && Number(p.aircraftType) !== 15);
      } else {
        // Live list already skips landed records; empty = nothing to film.
        tourReady = competitionTourAddresses(1).length > 0;
      }
    } catch (_) { tourReady = true; } // never hide on doubt
  }
  const show = !!((subjectOk || selectionReady || tourReady) && mapOk);
  // FPV is excluded: the eye path owns the camera there, the director is skipped.
  const chaseRunning = replayActive
    ? (!!replayFollowAddress && !!replayChaseActive && !replayFpvActive)
    : (!!followedAddress && !!followChaseActive && !followFpvActive);
  // A bare selection is not a running tour: the drive loop only runs for a
  // selection POOL (2+ selected) or a competition field. A single selection is
  // the subject the next tap follows (see the click handler), so the button
  // must stay unlit until that tap actually starts the chase.
  const tourRunning = cinematicMode && !following && (cineSelectionPoolActive() || tourReady);
  const running = !!cinematicMode && (chaseRunning || tourRunning);
  return { show, running };
}

function syncCineButton() {
  const btn = $('cineBtn');
  if (!btn) return;
  const { show, running } = cineButtonUiState();
  const st = cineButtonState();
  const sig = `${show}|${running}|${st.auto}|${st.shot}`;
  if (sig === cineBtnSig) return;
  cineBtnSig = sig;
  btn.hidden = !show;
  btn.classList.toggle('active', running);
  btn.setAttribute('aria-pressed', String(running));
  const title = running
    ? `Cinematic camera on · ${st.label}${st.auto ? ' (auto)' : ' (manual)'} · hold for next shot`
    : 'Cinematic camera off';
  btn.title = title;
  btn.setAttribute('aria-label', title);
}
// Touch: tap toggles cinematic mode, a ~500 ms hold cycles to the next shot
// (same path as the [ ] keys). Holding while OFF falls through to the tap, so
// the hold only ever means "cycle" when there is a shot to cycle. The hold
// consumes its trailing click; contextmenu is suppressed because Android fires
// it on long-press and it would eat the hold.
let cineBtnHoldTimer = null;
let cineBtnHoldConsumed = false;
let cineBtnPointerId = null;
const cineBtnHoldStop = () => { clearTimeout(cineBtnHoldTimer); cineBtnHoldTimer = null; };
$('cineBtn')?.addEventListener('pointerdown', (e) => {
  if (e.button != null && e.button !== 0) return;
  cineBtnHoldStop();
  cineBtnHoldConsumed = false;
  cineBtnPointerId = e.pointerId;
  // Capture the pointer: on a phone the finger drifts a few px on a 34px
  // button, and without capture the browser re-targets the events away
  // (pointerleave) so the hold dies before 500 ms - the trailing click then
  // toggles cinematic OFF instead of cycling the shot. touch-action:none on
  // .cine-btn also keeps the browser from claiming the gesture as a pan.
  try { e.target.setPointerCapture?.(e.pointerId); } catch (_) {}
  cineBtnHoldTimer = setTimeout(() => {
    cineBtnHoldTimer = null;
    if (!cineButtonUiState().running) return;
    cineBtnHoldConsumed = true;
    if (cineKeyCommand(']')) {
      syncCineButton();
      showToast(`Cinematic shot: ${cineButtonState().label}`);
      render();
    }
  }, 500);
});
const cineBtnRelease = (e) => {
  if (e && cineBtnPointerId != null && e.pointerId !== cineBtnPointerId) return;
  cineBtnPointerId = null;
  cineBtnHoldStop();
};
$('cineBtn')?.addEventListener('pointerup', cineBtnRelease);
$('cineBtn')?.addEventListener('pointercancel', cineBtnRelease);
$('cineBtn')?.addEventListener('contextmenu', (e) => e.preventDefault());
$('cineBtn')?.addEventListener('click', () => {
  if (cineBtnHoldConsumed) { cineBtnHoldConsumed = false; return; }
  // Toggle what the button SHOWS: if cinematic is flagged on but inert (no
  // chase/tour), the first tap activates it instead of turning the flag off.
  cinematicMode = !cineButtonUiState().running;
  if (!cinematicMode) {
    cineResetDirector();
    cinePoolReplayMode = null;
    // The camera loop stops with the mode, so centerOnFollowed's restore path
    // may never run: put the framing zoom back here.
    if (cineZoomApplied && Number.isFinite(cineBaseZoom) && !chaseUserAdjusted) {
      try { map3d.setZoom(cineBaseZoom); } catch (_) {}
    }
    cineZoomApplied = false;
    cineBaseZoom = null;
  }
  // Cinematic is a chase layer: turning it on enters chase when plain follow
  // (or FPV) is active, so the toggle always has a visible effect. With
  // nothing followed, a user selection supplies the subject: one aircraft is
  // followed; several in view are all handed to the tour (it rotates through
  // them). Otherwise a competition field is toured by the director itself.
  if (cinematicMode) {
    try {
      const sel = ((replayActive && !replayFollowAddress) || (!replayActive && !followedAddress))
        ? cineSelectedAircraft()
        : [];
      // Camera range = the current viewport: pool every subject only when all
      // of them are in view, otherwise film the closest one alone.
      if (sel.length >= 2 && sel.every(o => o.inView)) {
        cinePoolReplayMode = replayActive;
        setCineSelectionSubjects(sel.map(o => o.addr));
        if (replayActive) centerOnFollowed(false, true, 0.3, false);
      } else if (sel.length >= 1) {
        setCineSelectionSubjects(null);
        cinePoolReplayMode = null;
        if (replayActive) focusReplayAircraft(sel[0].addr);
        else toggleFollow(sel[0].addr);
      }
      if (replayActive) { if (replayFollowAddress && !replayChaseActive) setReplayChase(true); }
      else if (followedAddress) { if (!followChaseActive) setFollowChase(true); }
      else ensureLiveFollowSmoothRaf();
    } catch (_) {}
  }
  saveMenuPrefs();
  syncCineButton();
  render();
});
// The follow-mode button's `hidden` flag is the single source of truth for
// "there is a follow target" in both live and replay; mirror it reactively so
// the cinematic toggle stays in sync even on replay-only render paths.
{
  const followBtn = $('followChaseBtn');
  if (followBtn && typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => syncCineButton())
      .observe(followBtn, { attributes: true, attributeFilter: ['hidden', 'disabled'] });
  }
}
$('replayCollapse').addEventListener('click', () => setReplayBarCollapsed(!replayBarCollapsed));
$('replayRange').addEventListener('click', () => {
  if (G.replayCompWindow) return; // comp replay: fixed SSS->end window (button hidden)
  const anchorMs = replayTsMs || replayTsFromSlider();
  replayRangeIndex = (replayRangeIndex + 1) % REPLAY_RANGE_LABELS.length;
  const span = replaySpanMs();
  replayWindowStartMs = replayWindowStartForAnchor(anchorMs, span, serverNow());
  syncReplayRangeButton();
  // Keep the playhead at its original time, inside the newly clamped window.
  replayTsMs = Math.max(replayWindowStartMs, Math.min(replayWindowStartMs + span, anchorMs));
  updateReplaySliderFromTs();
  lastReplaySliceMinute = null;
  syncReplayTrackUi();
  if (replayActive) loadReplaySlice();
});
$('replayTrackCycle').addEventListener('click', () => jumpToReplayTrack(1));
$('replayClearFollow').addEventListener('click', () => {
  replayOnlyFocus = !replayOnlyFocus;
  syncReplayFollowLabel();
  loadReplaySlice();
});
syncReplaySpeedUi();
syncReplayDirectionButton();
syncReplayRangeButton();
syncReplayFollowLabel();
syncReplayChaseButton(); syncFollowChaseButton();
syncReplayCollapseButton();
syncVarioSoundState();
syncS3dMarkerPrefs();
$('s3dAltitudeLine')?.addEventListener('click', () => setS3dAltitudeLine(!s3dAltitudeLine));
$('s3dHighContrast')?.addEventListener('click', () => setS3dHighContrast(!s3dHighContrast));
document.addEventListener('pointerdown', () => {
  if (varioSoundOn) ensureVarioAudio();
}, { passive: true });

$('btnResetDefaults').addEventListener('click', () => resetFilters(true));

async function ensureNotifyPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    await Notification.requestPermission();
  }
}

$('btnNotifyPinned').addEventListener('click', async () => {
  if (!notifyPinnedEnabled) await ensureNotifyPermission();
  notifyPinnedEnabled = !notifyPinnedEnabled;
  syncNotifyState();
});

$('btnNotifyStarred').addEventListener('click', async () => {
  if (!notifyStarredEnabled) await ensureNotifyPermission();
  notifyStarredEnabled = !notifyStarredEnabled;
  syncNotifyState();
});

// Legacy name retained for harness compatibility; now refreshes the saved-airspaces list.
function syncClearAirspaceButton() {
  renderSavedAirspaces();
}

$('btnAirspace').addEventListener('click', () => $('airspaceFile').click());
// N7: refuse oversized airspace files before reading them into memory — the
// UK's full OpenAir set is ~1.3 MB, so 16 MB is generous headroom.
const AIRSPACE_IMPORT_MAX_BYTES = 16 * 1024 * 1024;
$('airspaceFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > AIRSPACE_IMPORT_MAX_BYTES) {
    showToast(`"${file.name}" is too large to load (over ${AIRSPACE_IMPORT_MAX_BYTES >> 20} MB)`, 3200);
    e.target.value = '';
    return;
  }
  const text = await file.text();
  try {
    const gj = file.name.toLowerCase().endsWith('.txt') ? parseOpenAirToGeoJson(text) : JSON.parse(text);
    const geojson = normalizeAirspaceGeoJson(gj);
    if (!geojson) throw new Error('empty airspace');
    const name = deriveAirspaceName(geojson, file.name, savedAirspaces.length + 1);
    const transient = JSON.stringify(geojson).length >= 1_500_000;
    savedAirspaces.push({
      id: (globalThis.crypto && typeof crypto.randomUUID === 'function') ? crypto.randomUUID() : `as${Date.now()}`,
      name,
      geojson,
      transient
    });
    const saved = saveSavedAirspaces();
    renderSavedAirspaces();
    renderAirspaceLayer({ autoAdd: true });
    if (transient || !saved) showToast('Airspace loaded (too large to save across reloads)', 3200);
    else showToast(`Saved airspace "${name}"`, 2600);
  } catch (err) {
    showToast('Could not parse airspace file. Please use valid GeoJSON or OpenAir (.txt).', 3200);
  }
  e.target.value = '';
});

$('locate').addEventListener('click', () => {
  const btn = $('locate');
  btn.disabled = true;
  btn.title = 'Locating…';
  btn.setAttribute('aria-label', 'Locating…');
  const resetBtn = () => {
    btn.disabled = false;
    btn.title = 'Locate me';
    btn.setAttribute('aria-label', 'Locate me');
  };
  const showLocation = (lat, lon, zoom, label) => {
    resetBtn();
    const pos = [lat, lon];
    map.setView(pos, Math.max(map.getZoom(), zoom));
    if (userLocationMarker) userLocationMarker.setLatLng(pos).setPopupContent(label);
    else userLocationMarker = L.circleMarker(pos, { radius: 7, color: '#ffffff', weight: 2, fillColor: '#38bdf8', fillOpacity: 1 }).bindPopup(label, { ...POPUP_OPTIONS }).addTo(map);
    needMeta = true; fetchLive(true);
  };
  const fallbackToIp = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch('https://get.geojs.io/v1/ip/geo.json', { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error();
      const data = await res.json();
      const lat = parseFloat(data.latitude), lon = parseFloat(data.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error();
      const place = [data.city, data.country].filter(Boolean).join(', ');
      showLocation(lat, lon, 10, place ? `Approximate location (IP: ${esc(place)})` : 'Approximate location (IP)');
    } catch (e) {
      clearTimeout(timer); resetBtn();
      showToast('Could not determine your location.', 3200);
    }
  };
  if (!window.isSecureContext || !navigator.geolocation) { fallbackToIp(); return; }
  const onSuccess = p => showLocation(p.coords.latitude, p.coords.longitude, 12, 'Your location');
  navigator.geolocation.getCurrentPosition(
    onSuccess,
    err => {
      if (err.code === 1) { resetBtn(); showToast('Location permission denied.', 3200); return; }
      navigator.geolocation.getCurrentPosition(onSuccess, fallbackToIp, { enableHighAccuracy: false, timeout: 6000, maximumAge: 300000 });
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
  );
});

render24hAlertsSummary(serverNow());
renderBuddiesSummary(serverNow());
for (const addr of selectedTracks.keys()) loadTrack(addr);
syncUnitButtons();
{
  const btn = $('btnProfile');
  if (btn) { btn.classList.toggle('active', profileOn); btn.setAttribute('aria-pressed', String(profileOn)); }
  const panel = $('profilePanel');
  if (panel) panel.hidden = !profileOn;
}
updateSearchUi();
initBookmarks({
  bir: () => BIR,
  map: () => map,
  map3d: () => map3d,
  map3dReady: () => map3dReady,
  map3dActive: () => map3dActive,
  armLeafletCameraStop: (...a) => armLeafletCameraStop(...a),
  arm3DCameraStop: (...a) => arm3DCameraStop(...a),
  fetchLive: () => fetchLive(true),
  closeFilterPanel: () => closeFilterPanel(false),
  showToast: (...a) => showToast(...a),
});
renderFeedStatusBanner();
$('feedStatusRetry')?.addEventListener('click', () => { fetchLive(true); fetchBircomNodes(true); });
{
  const rp = pendingHashReplay;
  pendingHashReplay = null;
  if (hashSelectAddress || rp) {
    const hashAircraftLoad = hashSelectAddress ? loadHashAircraft(hashSelectAddress) : Promise.resolve();
    // F1: a replay link reopens the shared moment once the aircraft selection
    // has landed — enter replay at the linked time; the B2 preserve fix keeps
    // the moment through the focus switch when the track covers it, and the
    // camera token engages after the track settles. A comp token restores
    // the roster replay instead; with no ts token it always starts at SSS.
    if (rp) {
      const rpAddr = hashSelectAddress ? canonicalAddress(hashSelectAddress) : '';
      const engageCam = () => {
        if (!rp.cam || !rpAddr) return;
        let tries = 0;
        const attempt = () => {
          if (!replayActive || tries >= 20) return;
          tries++;
          let okCam = false;
          try { okCam = setReplayCameraMode(rp.cam); } catch (e) {}
          if (!okCam) setTimeout(attempt, 1500);
        };
        setTimeout(attempt, 1500);
      };
      const plainMoment = () => {
        setReplayMode(true);
        if (rp.range != null) { replayRangeIndex = Math.max(0, Math.min(REPLAY_RANGE_MINUTES.length - 1, rp.range)); syncReplayRangeButton(); }
        replayWindowStartMs = replayWindowStartForAnchor(rp.tsMs, replaySpanMs(), serverNow());
        replayTsMs = rp.tsMs;
        updateReplaySliderFromTs();
        lastReplaySliceMinute = null;
        loadReplaySlice();
        if (rpAddr) focusReplayAircraft(rpAddr);
        engageCam();
      };
      Promise.resolve(hashAircraftLoad).finally(async () => {
        try {
          if (rp.comp && typeof openCompReplayByServerId === 'function') {
            const ok = await openCompReplayByServerId(rp.comp, { tsMs: rp.tsMs, rangeIndex: rp.tsMs ? rp.range : null });
            if (ok) {
              if (rpAddr) focusReplayAircraft(rpAddr);
              engageCam();
              return;
            }
            // Task gone/expired: fall back to the plain moment when there is one.
            if (!rp.tsMs) return;
            plainMoment();
            return;
          }
          if (!rp.tsMs) return;
          plainMoment();
        } catch (e) { console.warn('hash replay link failed', e); }
      });
    }
  }
}
fetchBircomNodes(true);
fetchLive(true);
setInterval(() => fetchLive(false), 3000);
setInterval(() => fetchBircomNodes(false), 60000);

setInterval(() => {
  syncCineButton();
  // Keep the cinematic tour alive across reloads / task activation.
  if (!replayActive && cinematicMode && !followedAddress && (activeTask?.() || cineSelectionPoolActive()) && !document.hidden) ensureLiveFollowSmoothRaf();
  if (document.hidden || replayActive) return;
  const now = serverNow();
  document.querySelectorAll('#aircraftList .age[data-ts], #compLiveSummary .age[data-ts], #alerts24hSummary .age[data-ts], #buddiesSummary .age[data-ts]').forEach(el => {
    const ts = Number(el.dataset.ts);
    if (!ts) return;
    const text = fmtAge(Math.max(0, Math.floor((now - ts) / 1000)));
    el.textContent = el.hasAttribute('data-compact-age') ? text.replace(' ago', '') : text;
  });
  if (!$('alerts24hSummary').hidden) render24hAlertsSummary(now);
  if (!$('buddiesSummary').hidden) renderBuddiesSummary(now);
  updateStatusUpdated();
  renderFeedStatusBanner();
  maybeRefreshWindAloft();
}, 1000);

Object.assign(G, { applyReplayBarPosition, sync3DReplayPoints, sync3DReplayFieldPositions, sync3DReplayFocus, sync3DReplayProgress, sync3DReplayTrack, sync3DReplayMode, displayName, findAircraftByAddress, isBircomAddress, fetchBircomTrackPoints, FOLLOW_MODE_ICON_CC, FOLLOW_MODE_ICON_FP, FOLLOW_MODE_ICON_F });
