# Background replay video export (1080p MP4, faster than realtime)

**Date:** 2026-12-25
**Status:** implemented (on branch `bg-replay-export`, not yet merged to `main`)

> **Update (superseded in part):** the background/highlight design below was
> implemented and then removed. The shipped feature is foreground manual
> capture only (`startManual` in `js/export.js`): options overlay
> (resolution/orientation/quality), tile pre-warm, Mediabunny with
> MediaRecorder fallback, offline vario-audio synthesis, and auto-stop at
> the end of the focused track. The implementation summary further down
> describes the removed background path (shift+click, highlight segments,
> `cine.js` scoring) and no longer matches the code.
**Branch:** `bg-replay-export`

## Intent and why

Users want to export a full-cine replay (director shots, camera moves, overlays) as a 1080p MP4 without playing it out interactively in the foreground. Today's export (`js/export.js`, `startManual`) is a realtime screen-recorder-style capture: every painted map frame is composited and encoded as it renders, tied to the playback loop, running in the foreground tab. Playing a long replay at HD while simultaneously encoding is too resource-intensive on phones — playback stutters and the export is slow.

The new path drives the replay playhead programmatically through the content timeline as fast as the GPU can render each frame (not wall-clock realtime), captures each rendered frame into the same MP4 pipeline, and writes the file when done. The tab stays open with a progress bar; the user is told not to close it until finished.

## Goals

- Export a full cine replay as 1080p MP4 (landscape 1280×720 / portrait 720×1280, matching orientation at start).
- For long tracks, offer a **condensed highlight export** (1 min or 5 min): the cine director picks the most cinematic segments of the track and renders only those, so a long replay finishes in a bounded time.
- Apply the complete cine director (shot picks, thermal lock, orbit, pose easing) per frame — deterministic in content time, already node-importable in `cine.js`.
- Run faster than realtime: capture frames as fast as MapLibre can render them; no wall-clock pacing between frames.
- No missing/popping tiles: all DEM + imagery tiles along the exported corridor (full track or selected highlight segments) must be loaded before each frame is captured.
- Tab stays open with a progress bar + estimated time remaining; user explicitly warned not to close.
- Cancel midway discards the recording (no partial MP4); state (pixel ratio, replay pacing, camera) fully restored.
- Reuse the existing `js/export.js` pipeline: `exportCropRect`, `exportOverlayPainter`, `pickMime` (H.264 MP4 first), `downloadChunks`, `captureStream`/`requestFrame`.

## Non-goals

- Server-side / headless export (approach B). Tab must stay open.
- Exporting while the user keeps interacting with the map (A1 disrupts the view during export; accepted for v1).
- Real-time-paced output: the video plays back at the frame rate captured (content-time frames), which is the same look as today's realtime export at high speed.
- IGC export, live (non-replay) export, or audio mixing (vario beeper stays out of scope, per existing deferral).

## Constraints

- **Client-side only:** no new server infrastructure, ffmpeg, or headless browser. Everything runs in the page.
- **Tab must stay open:** background-tab rAF/timer throttling (~1 fps) slows export if the user switches away. We warn them; we cannot prevent it.
- **One MapLibre instance:** we resize/reuse the live map canvas (A3), not a second offscreen instance (A2 would double tile downloads and memory).
- **MP4/H.264 first** (`pickMime` already prefers `avc1`), WebM fallback. `MediaRecorder` must be supported.
- **Export size follows orientation at start** (existing `exportSizeForViewport`); rotating mid-capture keeps the starting format.
- **Resolution ≤ ~2.5 MP budget** (existing `exportPixelRatio`); pixel ratio raised to hit 1080p target, capped at 2×, restored after.
- **Cine must run in content time** (it already does — `buildCineStoryboard` sync-sims shots in content time; `cineApplyShotSwitch` applies poses per frame). No changes to `cine.js` expected.

## Approach: A3 — reuse live MapLibre instance, tile-pre-warmed, capture as fast as possible

### Pipeline

1. **Start.** User clicks Export on an active replay in 3D view. Same gate as today (`replayActive()`, `map3dActive()`, `map3dReady()`, `MediaRecorder` supported).
2. **Length choice.** User selects export length: **Full** (whole track), **1 min highlight**, or **5 min highlight**. Default is Full; for long tracks the UI nudges toward a highlight length with an estimated finish time. This choice sets the total content time to export.
3. **Snapshot state.** Save current pixel ratio, replay speed/pacing, playhead, camera mode. Store previous ratio for restore.
4. **Segment selection (highlight lengths only).** The cine director scores replay track segments by cinematic value (climb rate, turn rate, gaggle density, terrain proximity, speed variance, shot suitability) and selects the top non-overlapping segments that fill the target duration (1 min or 5 min), ordered by content time so the video plays chronologically. Full export uses the whole track as one segment.
5. **Size + DPR.** Compute export size via `exportSizeForViewport()`. Raise map pixel ratio to hit the 1080p target (≤2×, ≤2.5 MP budget), same as `startManual`.
6. **Tile pre-warm.** Extend the existing replay corridor prefetch (`s3dPrefetchReplayCorridor`, `s3d-map.js`) to cover the exported segments (full track for Full; the selected highlight segments for 1/5 min). DEM z12 first, then imagery z13→z15 along the corridor. Before capturing, wait until MapLibre has drawn the corridor tiles (poll tile coverage at corridor points, with a cap so we don't wait forever on a bad connection). Show "loading tiles…" in the progress bar during this phase.
7. **Capture loop.** Drive the replay playhead forward through the selected segments in content time, one output frame at a time (target ~30 fps output, i.e. one frame per 1/30s of content):
   - Advance playhead to next content time (jumping across gaps between highlight segments).
   - Apply cine pose for that content time (`centerOnFollowed` → cine director).
   - Wait until tiles at the current camera view are loaded (short per-frame wait; tiles should already be in HTTP cache from step 6).
   - Render the MapLibre frame at export size/DPR.
   - Composite overlays via existing `exportOverlayPainter` (focused name tag, focus HUD, watch HUD, terrain profile).
   - `captureStream(0)` + `track.requestFrame()` → `MediaRecorder` MP4.
   - Update progress bar + estimated time remaining.
8. **Finish.** Stop recorder, save MP4 (`downloadChunks`), show toast with duration, restore pixel ratio + replay state.
9. **Cancel.** User clicks the recording button again (or export ends early). Set cancel flag, stop recorder without saving, discard chunks, restore state, show "export cancelled" toast. No MP4 is ever written for a cancelled export.

### Progress + estimated time

- Total output frames ≈ exported content duration (s) × target fps (30). For Full, that's the whole replay; for highlights, it's the sum of selected segment durations.
- After N frames captured in wall time T: estimated remaining = `(total − N) × (T / N)`.
- Progress bar = `N / total`; a secondary line shows "capturing tiles…" during pre-warm and "encoding…" during drain.
- Estimate updates each frame; shown as minutes:seconds. The estimate is shown before export starts too, so the user knows how long Full vs. 1 min vs. 5 min will take.

### UI

- The existing `#replayExport` button toggles to a recording state (`recording` class, `aria-pressed=true`, `⏹ 0:00` timer).
- Before recording starts, a length selector (Full / 1 min / 5 min) is shown — either inline beside the export button or in a small dropdown. For long tracks the UI surfaces the estimated finish time per option so the user can pick.
- During export, a progress bar appears (replace/augment the timer text) with % + ETA. A banner/tile line says "Keep this tab open — closing will cancel the export."
- When done: button resets, toast "Replay video exported (M:SS)".
- When cancelled: toast "Export cancelled — no video saved."

## Files to touch

- `js/export.js` — add `startBackgroundExport` (alongside `startManual`), length selection, segment selection, tile-wait helper, progress/ETA math, cancel handling, state save/restore. Reuse `exportOverlayPainter`, `exportCropRect`, `pickMime`, `downloadChunks`.
- `s3d-map.js` — extend corridor prefetch to cover exported segments (full track or selected highlights); add tile-coverage readiness check (`s3dCorridorReady`/`s3dWaitForTiles`).
- `cine.js` — add segment scoring for highlight selection (climb, turn, gaggle, terrain proximity, speed variance, shot suitability). Already content-time-paced and deterministic; the scoring reuses director inputs.
- `index.html` — export button already exists (`replayExport`); length selector + progress bar markup may be added near it.
- CSS — progress bar + length selector styling (reuses existing pref-style patterns; no new design system).
- `unit-export.test.mjs` — `exportCropRect` already covered; add tests for progress/ETA math and segment selection scoring if extracted as pure functions.

## Implementation summary (final shipped design)

Implemented on branch `bg-replay-export` (foreground manual capture only;
the background/highlight design above was built, then removed).

- **`js/export.js`** — `startManual`: options overlay (resolution 720p/1080p,
  orientation, quality bitrate) with tile pre-warm + Mediabunny load progress;
  realtime capture of the live MapLibre canvas composited with the focused
  name tag, focus HUD, watch HUD and terrain profile. Mediabunny (WebCodecs,
  MP4/H.264) preferred, MediaRecorder fallback. Output streams to disk
  (save-picker file on Chromium, OPFS elsewhere, in-memory only as fallback),
  so long exports never accumulate in RAM. Vario beeps are synthesized
  offline from recorded climb data (skipped above 5x replay speed or when
  the HUD vario sound is off). Capture auto-stops when the playhead crosses
  the end of the focused track (crossing/wrap detection, checked in every
  capture timer). Camera state (chase/FPV/cinematic) is snapshot and
  restored; exiting replay/3D or clicking the button stops and saves.
- **`js/s3d-map.js`** — `s3dPrefetchExportCorridor` (export-only corridor
  pre-warm with its own abort/state, 4000-tile cap),
  `s3dExportTilesReady` / `s3dExportDebugState` readiness polling.
- **`js/app.js`** — `initExport` ctx extended with replay speed/climb,
  playback start/stop, seek, window/direction, track points, camera-mode
  getters/setters. `tools/checks/ctx-check.mjs` now also gates `export.js`.
- **`js/mediabunny-1.66.8.js`** — vendored Mediabunny bundle (tracked;
  precached in the SW shell, cache-first) as the offline/CDN-blocked
  fallback for the pinned CDN import.

### How to use

1. Start a replay in 3D view (Export button on the replay bar).
2. Click Export, pick resolution/orientation/quality, click **Start Export**
   (on Chromium, choose the save location in the file picker).
3. Drive playback/camera freely; capture runs in realtime at the speed
   watched. Click the recording button again to stop and save, or let it
   stop automatically at the end of the track.

### Known limitations

- Tab must stay open (realtime capture; background tabs throttle paints).
  A Wake Lock keeps the screen on; `beforeunload` warns while capturing.
- Sharpness is bounded by the live canvas pixels (pixel ratio raised toward
  the export size, capped at 2x and reduced if the device cannot hold
  25 fps); the composite is a cover crop at the output aspect.
- DOM markers other than the focused aircraft (name tags, car/walking
  markers) are not rasterised into the video.
- Tile pre-warm covers the focused track's corridor; cine-tour subjects on
  other tracks may still pop tiles in.
