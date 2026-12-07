# Paratracker

Paratracker is a live map for pilots. See gliders, paragliders, and other aircraft around you, check what happened earlier in the day, and get a better feel for conditions before and during flying.

- **Live map:** [live.paratracker.in/](https://live.paratracker.in/)
- **Insights:** [live.paratracker.in/insights.php](https://live.paratracker.in/insights.php)
- **Pilot's guide:** [live.paratracker.in/guide.html](https://live.paratracker.in/guide.html) — a five-minute tour of every feature, from wind aloft to SAR tools
- **Source:** [github.com/cyberorg/ogn-tracker](https://github.com/cyberorg/ogn-tracker)

This codebase is **fully vibe-coded using Gemini and Opencode**.

---

## What you can do

- **See who’s flying now.** Watch live aircraft and stations on the map, with updates every few seconds.
- **Switch between 2D and 3D.** Flip to 3D for a terrain view that makes valleys, ridges, and flight paths easier to picture.
- **Replay the day.** Go back and watch the last 24 hours of flights, like a time-lapse.
- **Check wind at different altitudes.** Wind aloft shows wind speed and direction higher up — super handy when you’re planning a flight, choosing a launch time, or just curious what the air is doing up there.
- **Look at thermals and airspace.** Turn on thermal and airspace layers to get more context on the map.
- **Review flights.** Follow a track, see how a flight climbed or sank, and export a flight log if you want to keep it.
- **Save places and aircraft.** Save your favourite locations and star aircraft you want to keep an eye on.
- **Use it on your phone.** The map works well on mobile, and you can add it to your home screen for a quick app-like experience. On Android, tap **Install**; on iPhone/iPad, use **Add to Home Screen**.
- **Share what you’re looking at.** The link keeps your map view and selected aircraft, so it’s easy to send to someone else.

---

## 3D view

The 3D view lets you see flights over real terrain. It’s great for getting a feel for where aircraft are in relation to ridges, valleys, and landing areas. You can switch back to 2D anytime with the same map button.

## 3D controls

- **Map button:** Switch between `2D` and `3D`. When you zoom far out in 3D, the map can switch to a globe view; tap the button to go back to 2D.
- **Compass:** Tap the compass to point north again and level the view.
- **Replay:** Replay works in both 2D and 3D, with a chase view available in 3D.

## Wind aloft

Wind aloft shows you the wind speed and direction at different altitudes above a spot on the map. It’s a simple way to see what the wind is doing higher up — really useful when you’re planning a flight, choosing a launch time, or just wondering what conditions are like up there.

---

## Quick start

Requirements: PHP 8.0+ with `pdo_sqlite` and `sqlite3`, cron access, outbound TCP to `aprs.glidernet.org:14580`, HTTPS to the metadata sources, a writable temp directory for caches, and a writable directory **outside the web root** for the SQLite database (the app creates it one level above its own directory, so it is never reachable by URL). A modern browser with ES module support is required for the 3D stack; for strict CSP or offline/self-hosted setups, host the MapLibre/Three.js assets locally and adjust imports/CSP.

1. Upload `ogn-collector.php`, `ogn-proxy.php`, `ogn-sounding.php`, `ogn-sounding-worker.php`, `insights.php`, `index.html`, `style.css`, `app.js`, `tz-lookup.js` and `.htaccess` to a web directory such as `public_html/ogn/`.
2. Start the collector every minute:

   ```cron
   * * * * * /usr/bin/php /path/to/public_html/ogn/ogn-collector.php >/dev/null 2>&1
   ```

3. For wind aloft, precompute the sounding cache every five minutes:

   ```cron
   */5 * * * * /usr/bin/php /path/to/public_html/ogn/ogn-sounding-worker.php >/dev/null 2>&1
   ```

   The worker is optional; without it, `ogn-proxy.php` computes sounding data on demand.

4. Open `index.html`. Tables, indexes and migrations are created automatically. The database is created at `ogn-live.sqlite` **one directory above the app directory** (outside the web root). If a legacy copy exists inside the app directory, it keeps being used until you move it: `mv ogn-live.sqlite* ..` (include the `-wal`/`-shm` files, and do it while the collector is idle).
5. For the insights dashboard, generate snapshots every four hours as the web-server user:

   ```cron
   0 */4 * * * /usr/bin/php /path/to/public_html/ogn/insights.php --generate >/dev/null 2>&1
   ```

   Run `php insights.php --generate` once manually as that user to create the first snapshot.

   Browser-triggered regeneration with `insights.php?fresh=1` is **disabled by default**. It is only intended for testing on a private instance: set `INSIGHTS_ALLOW_WEB_REFRESH` to `true` near the top of `insights.php` to enable it. Leave it `false` in production and use the cron job above. When disabled, `?fresh=1` is ignored and the cached snapshot is served as usual. A forced browser refresh snapshots the database and can scan 24 hours of tracks, so an unauthenticated public refresh endpoint would be an availability risk.

---

## Proxy API

All endpoints are read-only `GET` requests to `ogn-proxy.php` and return JSON. Select one action parameter per request; unknown actions return HTTP 400 with `{"error": "..."}`.

Common parameters for viewport endpoints are `north`, `south`, `east`, `west` (decimal degrees). Longitude wrapping and antimeridian crossings are handled server-side. For `sounding=1`, use `lat` and `lon` instead of bounds for local point mode. Aircraft IDs are lowercase hex/FLARM/FANET IDs; OGN and FLR/FNT aliases are merged into one device where relevant.

| Endpoint | Required | Optional | Returns |
|---|---|---|---|
| `?live=1` | bounds | `window` (seconds, default `900`, clamped `60`–`86400`), `meta=0` to omit name/DDB maps, `nc=1` to bypass cache | `server_time`, `updated`, `names_updated`, `packets`, `telemetry`, `station_weather`, `station_stats`, `alerts_24h`, plus `names`/`ddb` unless `meta=0` |
| `?info=1` | `id` (1–20 chars: `a-z0-9_-`) | — | Last known 24-hour position as `{id, found, raw, timestamp, lat, lon, name, ddb_id, callsign, registration, model, aircraft_type}` |
| `?track=1` | `id` | `since` (Unix seconds, overrides `window`, limited to last 24h), `window`, `full=1` (all fixes, up to 100000; otherwise thinned to ~1500 points) | `{id, window, merged_ids, points}` where each point is `[lat, lon, alt_msl_or_null, unix_ts]` |
| `?thermals=1` | bounds | — | Last 6 hours of thermal heatmap points: `{points: [[lat, lon, intensity], ...]}`, max 3000 |
| `?sounding=1` | bounds, or `lat` + `lon` for point mode | point mode: `radius_km` (1–50, default 25; the UI chooses 10 or 25 from terrain) | Local wind/thermal sounding from the last hour: `{available, generated_at, window_sec, thermal_ceiling_m, surface, layers}`, plus `center_lat`, `center_lon` and `radius_km` in point mode. Wide views return `available:false` with a reason |
| `?sounding_grid=1` | — | — | Precomputed availability cells from the worker: `{generated_at, window_sec, cell_deg, band_m, cells}` |
| `?replay=1` | bounds, `ts` (Unix seconds) | `id` to follow one aircraft/device | Snapshot bucket for `ts` floored to the minute, using fixes ±60 seconds: `{ts, aircraft: [{id, label, lat, lon, alt, ts, merged_ids}, ...]}` |
| `?search=1` | `q` (case-insensitive text, max 80 chars) | — | Up to 200 aircraft seen in the last 24 hours matching tokens in ID, name, callsign, registration, model, type or raw APRS data: `{results: [...]}` |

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
| [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | 3D elevation and hillshade |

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
| `app.js` | Parsing, filters, units, map/3D rendering, replay, popups, follow/focus and export |
| `style.css` | Dark responsive styling for the map, controls, list, popups and insights page |
| `tz-lookup.js` | Browser timezone lookup for local timestamps |
| `.htaccess` | Defense-in-depth: denies direct access to any sqlite/lock files left inside the app directory (the database itself lives outside the web root). Note some hosts ignore `.htaccess` — keep the database above the web root regardless |

---

## Disclaimer

This tracker is for **situational awareness, flight analysis and ground tracking only**. It is **not for collision avoidance, in-flight separation, primary navigation or any safety-critical decision**. APRS coverage, receiver density, network delays and data errors can make positions, altitudes and statuses incomplete, delayed or wrong. Always rely on official aeronautical information, cockpit instruments, visual observation and applicable regulations.
