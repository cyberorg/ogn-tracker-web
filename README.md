# Paratracker

Paratracker is a live map for pilots. See gliders, paragliders, and other aircraft around you, check what happened earlier in the day, and get a better feel for conditions before and during flying.

- **Live map:** [live.paratracker.in/](https://live.paratracker.in/)
- **Insights:** [live.paratracker.in/insights.php](https://live.paratracker.in/insights.php)
- **Pilot's guide:** [live.paratracker.in/guide.html](https://live.paratracker.in/guide.html) — a five-minute tour of every feature, from wind aloft to SAR tools
- **Source:** [github.com/cyberorg/ogn-tracker-web](https://github.com/cyberorg/ogn-tracker-web)
- **Branches:** [`main`](https://github.com/cyberorg/ogn-tracker-web/tree/main) — current build with competitions · [`2d`](https://github.com/cyberorg/ogn-tracker-web/tree/2d) — legacy 2D line · [`3d`](https://github.com/cyberorg/ogn-tracker-web/tree/3d) — 3D experiments · `igc-replay` — IGC replay work in a separate worktree

This codebase is **fully vibe-coded using Gemini and Opencode**.

---

## What you can do

- **See who’s flying now.** Watch live aircraft and stations on the map, with updates every few seconds.
- **Switch between 2D and 3D.** Flip to 3D for a terrain view that makes valleys, ridges, and flight paths easier to picture.
- **Replay the day.** Go back and watch the last 24 hours of flights, like a time-lapse.
- **Check wind at different altitudes.** Wind aloft shows wind speed and direction higher up — super handy when you’re planning a flight, choosing a launch time, or just curious what the air is doing up there. Zoom in (11+) with the **Wind Flow** layer on to watch surface wind stream across the valley as animated particles.
- **Look at thermals and airspace.** Turn on thermal and airspace layers to get more context on the map.
- **Review flights.** Follow a track, see how a flight climbed or sank, and export a flight log if you want to keep it.
- **Save places and aircraft.** Save your favourite locations and organise pilots into colour-coded groups you can filter by, watch, and share.
- **Use it on your phone.** The map works well on mobile, and you can add it to your home screen for a quick app-like experience. On Android, tap **Install**; on iPhone/iPad, use **Add to Home Screen**.
- **Share what you’re looking at.** The link keeps your map view and selected aircraft, so it’s easy to send to someone else. Groups travel inside short links (or as a JSON file you can export/import) — never in long links.
- **Run competitions.** Import an XCTrack task, watch live standings (GOAL → ESS → furthest distance covered), share/publish the task, and optionally feed Flymaster or Airtribune targets into the same board.

---

## 3D view

The 3D view lets you see flights over real terrain. It’s great for getting a feel for where aircraft are in relation to ridges, valleys, and landing areas. You can switch back to 2D anytime with the same map button.

## 3D controls

- **Map button:** Switch between `2D` and `3D`. In 3D, zooming far out morphs the map into a globe (zooming back in returns to the terrain view automatically); the button itself only toggles 2D ↔ 3D.
- **Compass:** Tap the compass to point north again and level the view.
- **Replay:** Replay works in both 2D and 3D, with a chase view available in 3D.

## Competitions

Open the 🏆 menu to import an XCTrack `.xctsk` / `.xctskz` task (or a JSON task). Published tasks are stored server-side so every viewer sees the same course; results and a per-pilot seed are rebuilt from collector tracks on read.

Standings are a **live estimate, not official scoring**: finishers first (earliest goal time), then ESS crossings (earliest ESS time), then `bestMadeKm` — the furthest distance-to-goal a pilot has reached on any fix. Landed pilots freeze at their last moving fix. The current top three are auto-selected with their tracks and HUD. A competition card shows rank, the high-water km, and finish/landed times, with the task-location local time in brackets when it differs from your own.

A per-task Flymaster feeder is optional: it merges a Flymaster group's positions into the live map and standings, expires after 24 hours or at the task end, and requires Flymaster's permission for any redistribution of its data. An optional Airtribune feeder works the same way for a race (enter the race ID or its play URL in the Competitions panel): its pilots' positions merge into the live map and standings with the same expiry, via Airtribune's player feed — organizer permission is still needed for redistribution.

## Wind aloft

Wind aloft shows you the wind speed and direction at different altitudes above a spot on the map. It’s a simple way to see what the wind is doing higher up — really useful when you’re planning a flight, choosing a launch time, or just wondering what conditions are like up there.

The wind chip's **Weather** section (plain-language current conditions, an "Expect:" outlook, and a five-slot forecast table) is powered by [Open-Meteo](https://open-meteo.com/) point forecasts — no API key needed. Separately, the **Wind Flow** layer animates surface wind as drifting particles from an Open-Meteo grid: enable it in the layers stack and zoom to 11 or in to see it. It pauses automatically when the tab is hidden, below that zoom, or in replay, and self-throttles its particle count so it stays cheap on phones.

---

## Quick start

Requirements: PHP 8.0+ with `pdo_sqlite` and `sqlite3`, cron access, outbound TCP to `aprs.glidernet.org:14580`, HTTPS to the metadata sources, a writable temp directory for caches, and a writable directory **outside the web root** for the SQLite database (the app creates it one level above its own directory, so it is never reachable by URL). A modern browser with ES module support is required for the 3D stack; for strict CSP or offline/self-hosted setups, host the MapLibre/Three.js assets locally and adjust imports/CSP.

1. Upload `ogn-collector.php`, `ogn-proxy.php`, `ogn-sounding.php`, `ogn-sounding-worker.php`, `insights.php`, `index.html`, `style.css`, `js/` (all the browser JavaScript modules, entry `js/app.js`), `sw.js` and `.htaccess` to a web directory such as `public_html/ogn/`. Add `guide.html` and `guide/` if you want the in-app pilot's guide available offline.
2. Start the collector every minute:

   ```cron
   * * * * * /usr/bin/php /path/to/public_html/ogn/ogn-collector.php >/dev/null 2>&1
   ```

3. For wind aloft, precompute the sounding cache every five minutes:

   ```cron
   */5 * * * * /usr/bin/php /path/to/public_html/ogn/ogn-sounding-worker.php >/dev/null 2>&1
   ```

   The worker is optional; without it, `ogn-proxy.php` computes sounding data on demand. Point weather and Wind Flow use the free Open-Meteo API (no key required; CC BY attribution is shown in the in-app credits). The OpenWeatherMap key (`OGN_OWM_API_KEY` in `conf.php` or the environment) is now only used for the Clouds overlay tiles.

4. Open `index.html`. Tables, indexes and migrations are created automatically. The database is created at `ogn-live.sqlite` **one directory above the app directory** (outside the web root). If a legacy copy exists inside the app directory, it keeps being used until you move it: `mv ogn-live.sqlite* ..` (include the `-wal`/`-shm` files, and do it while the collector is idle).
5. For the insights dashboard, generate snapshots every four hours as the web-server user:

   ```cron
   0 */4 * * * /usr/bin/php /path/to/public_html/ogn/insights.php --generate >/dev/null 2>&1
   ```

   Run `php insights.php --generate` once manually as that user to create the first snapshot.

   Browser-triggered regeneration with `insights.php?fresh=1` is **disabled by default**. It is only intended for testing on a private instance: set `INSIGHTS_ALLOW_WEB_REFRESH` to `true` near the top of `insights.php` to enable it. Leave it `false` in production and use the cron job above. When disabled, `?fresh=1` is ignored and the cached snapshot is served as usual. A forced browser refresh snapshots the database and can scan 24 hours of tracks, so an unauthenticated public refresh endpoint would be an availability risk.

6. Optional Flymaster feeder: copy `tools/flymaster-daemon.php`, set `OGN_FLYMASTER_DB` to a writable database path outside the web root, choose the group in the Competitions panel, and run the daemon as the collector's OS user (a 1-minute cron re-launch plus `@reboot` is fine — `flock` prevents duplicates). `OGN_FLYMASTER_DEBUG` enables verbose logging. The daemon writes only to its own Flymaster database; the collector remains the only writer of the live DB. The optional Airtribune feeder works the same way with `tools/airtribune-daemon.php` (its own database outside the web root; choose the race in the Competitions panel).

---

## Site identity

The header logo, title and subtitle have built-in defaults, and can be overridden per deployment with optional keys in `conf.php` (the same file used for API keys, one directory above the app):

| Key | Header item | Default |
|---|---|---|
| `OGN_SITE_LOGO` | Logo image path or URL | `icons/logo-dark.png` |
| `OGN_SITE_TITLE` | Title | `Paratracker` |
| `OGN_SITE_SUBTITLE` | Subtitle | `Live OGN APRS-IS & Bircom Meshtastic feed` |

`conf.php` returns an array (PHP constants with the same names also work):

```php
<?php
return [
    'OGN_SITE_TITLE' => 'My Tracker',
    'OGN_SITE_SUBTITLE' => 'Live local glider feed',
    'OGN_SITE_LOGO' => 'icons/my-logo.png',
];
```

Omit a key to keep its default. The values are read when `index.html` is served by PHP; if it is served as a plain static file, the defaults in the markup are used.

---

## Proxy API

Most endpoints are read-only `GET` requests to `ogn-proxy.php` and return JSON; the competition write endpoints and `flymaster_config` require `POST` (and a token where noted). Select one action parameter per request; unknown actions return HTTP 400 with `{"error": "..."}`.

Common parameters for viewport endpoints are `north`, `south`, `east`, `west` (decimal degrees). Longitude wrapping and antimeridian crossings are handled server-side. For `sounding=1`, use `lat` and `lon` instead of bounds for local point mode. Aircraft IDs are lowercase hex/FLARM/FANET IDs; OGN and FLR/FNT aliases are merged into one device where relevant.

| Endpoint | Required | Optional | Returns |
|---|---|---|---|
| `?live=1` | bounds | `window` (seconds, default `900`, clamped `60`–`86400`), `meta=0` to omit name/DDB maps, `nc=1` to bypass cache | `server_time`, `updated`, `names_updated`, `packets`, `telemetry`, `station_weather`, `station_stats`, `alerts_24h`, plus `names`/`ddb` unless `meta=0` |
| `?info=1` | `id` (1–20 chars: `a-z0-9_-`) | — | Last known 24-hour position as `{id, found, raw, timestamp, lat, lon, name, ddb_id, callsign, registration, model, aircraft_type}` |
| `?track=1` | `id` | `since` (Unix seconds, overrides `window`, limited to last 24h), `window`, `full=1` (all fixes, up to 100000; otherwise thinned to ~1500 points) | `{id, window, merged_ids, points}` where each point is `[lat, lon, alt_msl_or_null, unix_ts]` |
| `?thermals=1` | bounds | — | Last 6 hours of thermal heatmap points: `{points: [[lat, lon, intensity], ...]}`, max 3000 |
| `?sounding=1` | bounds, or `lat` + `lon` for point mode | point mode: `radius_km` (1–50, default 25; the UI chooses 10 or 25 from terrain) | Local wind/thermal sounding from the last hour: `{available, generated_at, window_sec, thermal_ceiling_m, surface, layers}`, plus `center_lat`, `center_lon` and `radius_km` in point mode. Wide views return `available:false` with a reason |
| `?sounding_grid=1` | — | — | Precomputed availability cells from the worker: `{generated_at, window_sec, cell_deg, band_m, cells}` |
| `?wxcur=1` / `?wxfc=1` | `lat`, `lon` | — | Point weather for the wind chip (Open-Meteo, reshaped to the OWM shape; forecast = next hourly slots, chip shows 6), cached 600s/1800s |
| `?windgrid=1` | bounds (spans ≤2°) | — | Surface-wind grid for the Wind Flow overlay: `{west, north, stepX, stepY, nx, ny, u[], v[]}` (m/s components, row-major north→south), cached 1h |
| `?replay=1` | bounds, `ts` (Unix seconds) | `id` to follow one aircraft/device | Snapshot bucket for `ts` floored to the minute, using fixes ±60 seconds: `{ts, aircraft: [{id, label, lat, lon, alt, ts, merged_ids}, ...]}` |
| `?search=1` | `q` (case-insensitive text, max 80 chars) | — | Up to 200 aircraft seen in the last 24 hours matching tokens in ID, name, callsign, registration, model, type or raw APRS data: `{results: [...]}` |
| `?competitions=1` | — | — | Non-expired shared tasks: `{competitions: [...]}` |
| `?competition_id=<id>` | task id | — | `{competition: {task, participants, results, seed, ...}}`; results hold the unofficial standings and a per-pilot seed, rebuilt from tracks when older than a minute |
| `?competition_publish` (POST) | `task`, `name`, `starts_at` | `ends_at`, `date`, `sss_time` | Creates a shared task; returns `id` and an uploader `delete_token`. An identical unexpired task is rejected with HTTP 409 |
| `?competition_update` (POST) | `id`, uploader `token`, `participants` | — | Stores a live standings snapshot from the active client |
| `?competition_delete` (POST) | `id`, `token` | — | Deletes a shared task |
| `?competition_build_results` (POST) | `id`, `token` | — | Rebuilds unofficial results from stored tracks |
| `?flymaster_config` (POST) | JSON `{enabled, group, ends_at}` | — | Enables/disables the optional Flymaster feeder for the current task |

Examples:

```text
ogn-proxy.php?live=1&north=47.4&south=46.8&east=11.5&west=10.8&window=900
ogn-proxy.php?info=1&id=abc123
ogn-proxy.php?track=1&id=abc123&window=3600
ogn-proxy.php?track=1&id=abc123&full=1
ogn-proxy.php?thermals=1&north=47.4&south=46.8&east=11.5&west=10.8
ogn-proxy.php?sounding=1&north=47.4&south=46.8&east=11.5&west=10.8
ogn-proxy.php?sounding=1&lat=36.9&lon=-5.4&radius_km=10
ogn-proxy.php?sounding_grid=1
ogn-proxy.php?replay=1&ts=1764201600&north=47.4&south=46.8&east=11.5&west=10.8
ogn-proxy.php?search=1&q=paraglider%20oberstdorf
```

Responses are cached by endpoint and viewport size (a few seconds up to 10 minutes); sounding also caches by point and radius. `X-OGN-Stale: 1` indicates a stale cache response served during a database read failure.

---

## Data sources

| Source | Used for |
|---|---|
| [OGN APRS-IS](https://www.glidernet.org/) | Live positions, telemetry, weather, alerts, FANET status and station reception |
| [OGN Devices Database](https://ddb.glidernet.org/) | Callsigns, registrations, models and aircraft types |
| [PureTrack](https://puretrack.io/) | User-assigned pilot/device labels |
| [OpenStreetMap / OpenFreeMap / Esri / OpenTopoMap](https://www.openstreetmap.org/copyright) | 2D and 3D basemap layers |
| [Mapterhorn](https://mapterhorn.com/) | 3D elevation, hillshade and AGL terrain sampling (Terrarium-encoded WebP tiles; global Copernicus GLO-30 with regional high-resolution sources — full credits in the in-app attribution panel) |
| [Open-Meteo](https://open-meteo.com/) | Point weather & forecast for the wind chip and the Wind Flow particle grid (free API, no key; CC BY 4.0 attribution in the in-app credits) |
| [OpenWeatherMap](https://openweathermap.org/) | Clouds overlay tiles (`clouds_new`, via the tile proxy cache) |
| [Flymaster](https://www.flymaster.net/) (optional, local) | Per-task pilot positions fed into the live map and competition standings; redistribution of third-party data requires Flymaster's permission |
| [Airtribune](https://airtribune.com/) (optional, local) | Per-race pilot positions fed into the live map and competition standings (via the player feed); redistribution requires the organizer's permission |

All OGN data is stored locally in `ogn-live.sqlite`, which lives one directory above the app (outside the web root — it is never web-downloadable). Normal page loads do not query upstream services.

---

## Repository layout

| File | Role |
|---|---|
| `ogn-collector.php` | Streams OGN APRS-IS, syncs metadata, writes SQLite with WAL and batch commits |
| `ogn-proxy.php` | Read-only JSON API for live data, tracks, thermals, wind aloft and 24-hour replay |
| `ogn-sounding.php` | Shared terrain, sounding and canonical-device helpers used by the proxy and worker |
| `ogn-sounding-worker.php` | CLI cache builder for wind-aloft availability and on-demand sounding detail |
| `insights.php` | Cached rolling 24-hour statistics dashboard and CLI generator |
| `index.html` | Responsive app shell; loads Leaflet, MapLibre and three.js from CDNs |
| `js/app.js` | Parsing, filters, units, map/3D rendering, replay, popups, follow/focus and export |
| `js/comp.js` | Competitions UI, XCTrack task import, participant/progress engine, shared-store client |
| `js/comp-scoring.js` | DOM-free scoring core shared by the browser and the parity harness — edit here, not in copies |
| `style.css` | Dark responsive styling for the map, controls, list, popups and insights page |
| `sw.js` | Service worker at the app root (its scope must cover the whole app): offline shell, network-first code assets and the update banner |
| `js/tz-lookup.js` | Browser timezone lookup for local timestamps (also used for task-location finish times) |
| `tools/checks/` | Pre-push/CI gates: `G` bridge check, JS/PHP syntax lint, replay unit tests, scoring parity |
| `tools/flymaster-daemon.php` | Optional feeder daemon for Flymaster targets (writes its own SQLite database) |
| `tools/airtribune-daemon.php` | Optional feeder daemon for Airtribune race targets (writes its own SQLite database) |
| `guide/`, `guide/screenshots/` | In-app pilot's guide and screenshots |
| `.htaccess` | Defense-in-depth: denies direct access to any sqlite/lock files left inside the app directory (the database itself lives outside the web root). Note some hosts ignore `.htaccess` — keep the database above the web root regardless |

---

## Development checks

Run `bash tools/checks/run-all.sh` before pushing. The same script runs in GitHub Actions on every push/PR and as the local pre-push hook. It checks `G` bridge completeness, `node --check` on all JS and `php -l` on all PHP, 23 replay parser unit tests, and client/server competition scoring parity (the PHP harness builds a scratch SQLite database; no live data is touched).

Scoring rules intentionally exist in both `js/comp-scoring.js` (client) and `$buildCompetitionResults()` in `ogn-proxy.php` (server). Change them together, or the parity gate fails. Deployments do not auto-reload open tabs: an update banner activates the new service worker after a user refresh.

---

## Disclaimer

Competition standings are live estimates rather than official results. This tracker is for **situational awareness, flight analysis and ground tracking only**. It is **not for collision avoidance, in-flight separation, primary navigation or any safety-critical decision**. APRS coverage, receiver density, network delays and data errors can make positions, altitudes and statuses incomplete, delayed or wrong. Always rely on official aeronautical information, cockpit instruments, visual observation and applicable regulations.
