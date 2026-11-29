<?php
/*
 * Global OGN APRS-IS + DDB Cron Collector -> SQLite (Shared Hosting)
 * Run via 1-minute cron:
 *   * * * * * /usr/bin/php /path/to/public_html/ogn-collector.php >/dev/null 2>&1
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit('CLI only.');
}

const RUN_SECONDS          = 55;
const EXPIRE_SECONDS       = 86400; // 24 hours for last-known aircraft positions, alerts & station stats
const TRACK_EXPIRE_SECONDS    = 86400; // 24 hours for flight tracks
const TRACK_MIN_INTERVAL       = 15;    // Min seconds between track points for other types
const TRACK_MIN_INTERVAL_GLIDER = 1;    // Max 1 track point per second for glider/hang glider/paraglider
const FLUSH_INTERVAL       = 3.0;   // Batch-write to SQLite every 3 seconds
const DDB_SYNC_INTERVAL    = 21600; // Refresh full DDB (and PureTrack labels) every 6 hours
const PURETRACK_LABELS_URL = 'https://puretrack.io/api/labels.json';
const MAX_RX_RANGE_KM      = 500.0; // Reject impossible RF glitch distances
const POS_JUMP_TOLERANCE_KM = 2.0;  // Allow small GPS jitter between closely spaced fixes
const ALT_JUMP_TOLERANCE_M  = 300.0; // Allow barometric/GPS altitude noise between fixes
const TRACK_ALT_REUSE_MAX_DISTANCE_M = 30.0; // Reuse last stored tracks.alt when /A= is missing but the aircraft stayed put
// Thermal heatmap gate: towed gliders climb fast and straight, which otherwise
// looks exactly like a thermal. Fast climbs are kept only when the aircraft is
// visibly circling.
const THERMAL_CIRCLE_WINDOW_S     = 60;    // Window for accumulating heading change
const THERMAL_CIRCLE_MIN_TURN_DEG = 180.0; // A half turn in that window means circling
const THERMAL_CIRCLE_MAX_SPEED_KMH = 150.0; // Hard ceiling even for circling aircraft
const POS_SEED_MAX_AGE     = 600;   // Seed continuity state from recent last-known positions
const MIN_VALID_TEMP_C     = -50.0;
const MAX_VALID_TEMP_C     = 55.0;
const WX_FIELD_TTL_SECONDS = 1800; // Age out weather fields not refreshed for 30 minutes
const WX_FIELDS            = ['dir', 'spdKmh', 'gustKmh', 'tempC', 'pressureHpa', 'humidityPct'];
// ADS-B gateway traffic is mostly commercial aircraft and dominates the feed;
// it is not useful for a glider/paraglider tracker.
const DROP_PACKET_SOURCES  = ['OGADSB'];

const PROXY_CACHE_TTL          = 120;
const PROXY_STALE_CACHE_TTL    = 300;
const PROXY_SOUNDING_CACHE_TTL = 300;
const PROXY_THERMAL_CACHE_TTL  = 600;

/** Remove expired viewer cache files during hourly maintenance, not in web requests. */
function prune_proxy_cache(string $cacheDir): void {
    if (!is_dir($cacheDir)) return;
    $now = time();
    foreach (glob($cacheDir . '/*.json') ?: [] as $old) {
        $name = basename($old);
        // Insights history/metadata must persist across the 4-hourly snapshot runs.
        if (str_starts_with($name, 'insights_')) continue;
        if (str_starts_with($name, 'thm_')) {
            $ttl = PROXY_THERMAL_CACHE_TTL;
        } elseif (str_starts_with($name, 'snd_')) {
            $ttl = PROXY_SOUNDING_CACHE_TTL;
        } elseif (str_starts_with($name, 'live_')) {
            $ttl = PROXY_STALE_CACHE_TTL;
        } else {
            $ttl = PROXY_CACHE_TTL;
        }
        if (($now - (int)@filemtime($old)) > $ttl) {
            @unlink($old);
        }
    }
}

/**
 * One-time conversion of a legacy `auto_vacuum=NONE` database to incremental
 * vacuum. Must run outside any transaction, before the collector starts its
 * network/DDB batches. Leaves the flag unset on failure so a later cron run
 * retries instead of silently living with a large free list.
 */
function ensure_auto_vacuum_migration(PDO $pdo, string $dbFile, bool $dbExistedBeforeOpen, int $autoVacuum): void {
    $migrated = (string)$pdo->query('SELECT value FROM meta WHERE key = "auto_vacuum_migrated"')->fetchColumn();
    if ($migrated === '1') return;

    $setMeta = static function (string $key, string $value) use ($pdo): void {
        $stmt = $pdo->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        $stmt->execute([':k' => $key, ':v' => $value]);
    };
    $nowTs = (string)time();

    // A database created by this version already has incremental vacuum pages;
    // do not rewrite an empty DB just to record the flag.
    if (!$dbExistedBeforeOpen) {
        $setMeta('auto_vacuum_migrated', '1');
        $setMeta('last_vacuum_ts', $nowTs);
        error_log('ogn-collector: auto_vacuum migration marked complete for new DB');
        return;
    }

    if ($pdo->inTransaction()) {
        error_log('ogn-collector: skip auto_vacuum migration while a transaction is active');
        return;
    }

    // VACUUM rewrites the database and can temporarily need roughly twice its
    // size. Skip (and retry next run) when there is not enough headroom.
    $dbBytes   = @filesize($dbFile);
    $freeBytes = @disk_free_space(dirname($dbFile));
    if ($dbBytes !== false && $freeBytes !== false && $freeBytes < ($dbBytes * 2.0)) {
        error_log(sprintf(
            'ogn-collector: skip auto_vacuum VACUUM, free space %.1f MiB < 2x DB %.1f MiB',
            $freeBytes / 1048576,
            $dbBytes / 1048576
        ));
        return;
    }

    $started = microtime(true);
    error_log(sprintf(
        'ogn-collector: one-time auto_vacuum VACUUM starting (current=%d, db=%.1f MiB)',
        $autoVacuum,
        $dbBytes === false ? -1 : $dbBytes / 1048576
    ));
    try {
        $pdo->exec('PRAGMA auto_vacuum=INCREMENTAL;');
        // VACUUM cannot run inside a transaction; this point is before any
        // DDB/network batch has opened one.
        $pdo->exec('VACUUM;');
        $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE);');
        $setMeta('auto_vacuum_migrated', '1');
        $setMeta('last_vacuum_ts', $nowTs);
        error_log(sprintf('ogn-collector: one-time auto_vacuum VACUUM completed in %.1fs', microtime(true) - $started));
    } catch (Throwable $e) {
        error_log('ogn-collector: one-time auto_vacuum VACUUM failed: ' . $e->getMessage());
    }
}

$lockFile = __DIR__ . '/ogn-collector.lock';
$dbFile   = __DIR__ . '/ogn-live.sqlite';
// Remember whether this is a legacy DB opened for the first time. Brand-new
// databases get incremental vacuum from the start and must not pay for a full
// VACUUM just to set the one-time migration flag.
$dbExistedBeforeOpen = file_exists($dbFile);

$lockFp = fopen($lockFile, 'c');
if (!$lockFp || !flock($lockFp, LOCK_EX | LOCK_NB)) {
    exit(0);
}

if ($dbExistedBeforeOpen && !is_writable($dbFile)) {
    $euid = function_exists('posix_geteuid') ? posix_geteuid() : '?';
    error_log("ogn-collector DB is not writable: {$dbFile} (euid={$euid})");
    exit(1);
}

try {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);

    // These are persistent DB settings. Only issue the write forms when needed,
    // so a transient read-only/open failure does not kill the collector.
    $journalMode = strtolower((string)$pdo->query('PRAGMA journal_mode;')->fetchColumn());
    if ($journalMode !== 'wal') {
        $pdo->exec('PRAGMA journal_mode=WAL;');
    }
    $autoVacuum = (int)$pdo->query('PRAGMA auto_vacuum;')->fetchColumn();
    if ($autoVacuum !== 2) {
        $pdo->exec('PRAGMA auto_vacuum=INCREMENTAL;');
    }

    $pdo->exec('PRAGMA synchronous=NORMAL;');
    $pdo->exec('PRAGMA busy_timeout=3000;');
} catch (Throwable $e) {
    $euid = function_exists('posix_geteuid') ? posix_geteuid() : '?';
    error_log("ogn-collector DB init failed (euid={$euid}): " . $e->getMessage());
    exit(1);
}

$pdo->exec('
    CREATE TABLE IF NOT EXISTS aircraft (
        id TEXT PRIMARY KEY,
        ddb_id TEXT NOT NULL DEFAULT "",
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        raw TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        is_emergency INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_aircraft_coords ON aircraft (lat, lon);
    CREATE INDEX IF NOT EXISTS idx_aircraft_ts ON aircraft (timestamp);
    CREATE INDEX IF NOT EXISTS idx_aircraft_ts_lat_lon ON aircraft (timestamp, lat, lon);

    CREATE TABLE IF NOT EXISTS alerts (
        id TEXT NOT NULL,
        status TEXT NOT NULL,
        lat REAL,
        lon REAL,
        alt REAL,
        raw TEXT NOT NULL,
        last_ts INTEGER NOT NULL,
        first_ts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (id, status)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_alerts_ts ON alerts (last_ts);

    CREATE TABLE IF NOT EXISTS telemetry (
        id TEXT PRIMARY KEY,
        raw TEXT NOT NULL,
        timestamp INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry (timestamp);

    CREATE TABLE IF NOT EXISTS station_weather (
        id TEXT PRIMARY KEY,
        wx_json TEXT NOT NULL,
        updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_station_weather_updated ON station_weather (updated);

    CREATE TABLE IF NOT EXISTS tracks (
        id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        alt REAL,
        PRIMARY KEY (id, ts)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_tracks_ts ON tracks (ts);

    CREATE TABLE IF NOT EXISTS thermals (
        id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        intensity REAL NOT NULL,
        PRIMARY KEY (id, ts)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_thermals_ts ON thermals (ts);

    CREATE TABLE IF NOT EXISTS stations (
        id TEXT PRIMARY KEY,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        max_km REAL NOT NULL DEFAULT 0,
        farthest_id TEXT NOT NULL DEFAULT "",
        farthest_ts INTEGER NOT NULL DEFAULT 0,
        farthest_lat REAL,
        farthest_lon REAL,
        heard_24h INTEGER NOT NULL DEFAULT 0,
        updated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_stations_coords ON stations (lat, lon);

    CREATE TABLE IF NOT EXISTS station_heard (
        station_id TEXT NOT NULL,
        aircraft_id TEXT NOT NULL,
        last_ts INTEGER NOT NULL,
        PRIMARY KEY (station_id, aircraft_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_station_heard_ts ON station_heard (station_id, last_ts);

    CREATE TABLE IF NOT EXISTS names (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        updated INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ddb (
        id TEXT PRIMARY KEY,
        callsign TEXT NOT NULL,
        registration TEXT NOT NULL,
        model TEXT NOT NULL,
        aircraft_type TEXT NOT NULL,
        raw_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
');

$cols = array_column($pdo->query('PRAGMA table_info(aircraft)')->fetchAll(PDO::FETCH_ASSOC), 'name');
if (!in_array('is_emergency', $cols, true)) {
    $pdo->exec('ALTER TABLE aircraft ADD COLUMN is_emergency INTEGER NOT NULL DEFAULT 0;');
}
$pdo->exec('CREATE INDEX IF NOT EXISTS idx_aircraft_emerg ON aircraft (timestamp) WHERE is_emergency = 1;');

$stationCols = array_column($pdo->query('PRAGMA table_info(stations)')->fetchAll(PDO::FETCH_ASSOC), 'name');
if (!in_array('heard_24h', $stationCols, true)) {
    $pdo->exec('ALTER TABLE stations ADD COLUMN heard_24h INTEGER NOT NULL DEFAULT 0;');
}
if (!in_array('farthest_lat', $stationCols, true)) {
    $pdo->exec('ALTER TABLE stations ADD COLUMN farthest_lat REAL;');
}
if (!in_array('farthest_lon', $stationCols, true)) {
    $pdo->exec('ALTER TABLE stations ADD COLUMN farthest_lon REAL;');
}

$alertCols = array_column($pdo->query('PRAGMA table_info(alerts)')->fetchAll(PDO::FETCH_ASSOC), 'name');
if (!in_array('alt', $alertCols, true)) {
    $pdo->exec('ALTER TABLE alerts ADD COLUMN alt REAL;');
}
if (!in_array('first_ts', $alertCols, true)) {
    $pdo->exec('ALTER TABLE alerts ADD COLUMN first_ts INTEGER NOT NULL DEFAULT 0;');
    // Existing alerts have no first-seen time; use their current last_ts as the best
    // available approximation so old rows still display a meaningful time.
    $pdo->exec('UPDATE alerts SET first_ts = last_ts WHERE first_ts = 0;');
}

// Convert legacy auto_vacuum=NONE databases exactly once, before the DDB sync
// or APRS loop can open a transaction. New databases skip the full VACUUM.
ensure_auto_vacuum_migration($pdo, $dbFile, $dbExistedBeforeOpen, $autoVacuum);

function clean_ogn_name($value): string {
    $raw = (string)$value;
    // APRS name fields can carry bytes from legacy or corrupted encodings. Reject
    // anything that is not valid UTF-8 instead of converting it: the previous
    // Windows-1252 fallback produced visible mojibake such as "Aˆ".
    if ($raw === '' || !preg_match('//u', $raw)) return '';
    if (preg_match('/[\x00-\x1F\x7F\x{80}-\x{9F}]/u', $raw) || preg_match('/[\x{2400}-\x{243F}\x{FFFD}]/u', $raw)) return '';
    return trim(preg_replace('/\s+/u', ' ', $raw) ?? $raw);
}

function extract_ogn_stream_name(string $line): string {
    if (!preg_match('/Name="([^"]*)"/', $line, $m)) return '';
    return clean_ogn_name($m[1]);
}

function haversine_km(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $dLat = deg2rad($lat2 - $lat1);
    $dLon = deg2rad($lon2 - $lon1);
    $a = sin($dLat / 2.0) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLon / 2.0) ** 2;
    return 6371.0 * 2.0 * atan2(sqrt($a), sqrt(1.0 - $a));
}

function bearing_deg(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $phi1 = deg2rad($lat1);
    $phi2 = deg2rad($lat2);
    $dLon = deg2rad($lon2 - $lon1);
    $y = sin($dLon) * cos($phi2);
    $x = cos($phi1) * sin($phi2) - sin($phi1) * cos($phi2) * cos($dLon);
    return (rad2deg(atan2($y, $x)) + 360.0) % 360.0;
}

function angle_delta_deg(float $a, float $b): float {
    $delta = abs($a - $b) % 360.0;
    return $delta > 180.0 ? 360.0 - $delta : $delta;
}

/** Ground-speed ceiling for thermal samples; fast, straight climbs are tow flights. */
function max_thermal_speed_kmh(int $type): float {
    if ($type === 7) return 55.0; // paraglider
    if ($type === 1) return 90.0; // glider
    return 100.0;                 // unknown / DDB-resolved types
}

/** Credible ground-speed ceiling, mirroring the per-type reported-speed caps below. */
function max_plausible_speed_kmh(int $type): float {
    if (in_array($type, [4, 6, 7, 13], true)) return 250.0;
    if ($type === 1) return 400.0;
    return 1300.0;
}

/** True when a fix would require impossible travel from the last accepted fix. */
function is_implausible_position_jump(?array $prev, float $lat, float $lon, int $ts, int $type): bool {
    if ($prev === null) return false;
    $dt = max(0, $ts - (int)($prev['ts'] ?? 0));
    $km = haversine_km((float)($prev['lat'] ?? 0.0), (float)($prev['lon'] ?? 0.0), $lat, $lon);
    $allowedKm = max_plausible_speed_kmh($type) * $dt / 3600.0 + POS_JUMP_TOLERANCE_KM;
    return $km > $allowedKm;
}

/** Credible vertical-speed ceiling (m/s), mirroring the per-type speed caps. */
function max_plausible_climb_mps(int $type): float {
    if (in_array($type, [4, 6, 7, 13], true)) return 40.0; // parachutist / hang glider / paraglider / drone
    if ($type === 1) return 40.0;                          // glider (strong lift / wave)
    return 50.0;                                           // powered and other aircraft
}

/** DDB aircraft type for a 6-digit device ID, or 0 when unavailable/invalid. */
function ddb_aircraft_type(PDO $pdo, string $ddbId): int {
    static $cache = [];
    if ($ddbId === '' || !preg_match('/^[0-9a-f]{6}$/', $ddbId)) return 0;
    if (array_key_exists($ddbId, $cache)) return $cache[$ddbId];

    $type = 0;
    try {
        $stmt = $pdo->prepare('SELECT aircraft_type FROM ddb WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => $ddbId]);
        $raw = $stmt->fetchColumn();
        if ($raw !== false && $raw !== null && $raw !== '') {
            $parsed = filter_var($raw, FILTER_VALIDATE_INT);
            if ($parsed !== false && $parsed >= 1 && $parsed <= 16) $type = (int)$parsed;
        }
    } catch (Throwable $e) {
        $type = 0;
    }
    return $cache[$ddbId] = $type;
}

/** True when an altitude would need impossible climb/descent since the last accepted altitude. */
function is_implausible_altitude_jump(?array $prev, ?float $alt, int $ts, int $type): bool {
    if ($prev === null || $alt === null) return false;
    $prevAlt = $prev['alt'] ?? null;
    if ($prevAlt === null) return false;
    $dt = max(0, $ts - (int)($prev['ts'] ?? 0));
    $allowedM = max_plausible_climb_mps($type) * $dt + ALT_JUMP_TOLERANCE_M;
    return abs($alt - (float)$prevAlt) > $allowedM;
}

function is_emergency_packet(string $line): int {
    if (preg_match('/\bFNT7[def]\b/i', $line)) return 1;
    if (preg_match('/\bsq(7700|7600|7500)\b/i', $line)) return 1;
    if (preg_match('/^[^>]+>EMERGENCY[,:]/i', $line)) return 1;
    $colonPos = strpos($line, ':');
    if ($colonPos !== false && preg_match('/\b(MAYDAY|SOS|EMERGENCY)\b/i', substr($line, $colonPos + 1))) {
        return 1;
    }
    return 0;
}

function detect_alert_status(string $line): ?string {
    static $fanetLabels = [
        '8' => 'Need a ride',
        'c' => 'Need technical support',
        'd' => 'Need medical help',
        'e' => 'Distress call',
        'f' => 'Distress call automatically',
    ];
    if (preg_match('/\bFNT7([0-9a-f])\b/i', $line, $fm)) {
        $hex = strtolower($fm[1]);
        if (isset($fanetLabels[$hex])) {
            return $fanetLabels[$hex];
        }
    }
    if (preg_match('/\bsq(7700|7600|7500)\b/i', $line, $sm)) {
        $map = [
            '7700' => 'Squawk 7700 (Emergency)',
            '7600' => 'Squawk 7600 (Radio Failure)',
            '7500' => 'Squawk 7500 (Hijack)',
        ];
        return $map[$sm[1]];
    }
    if (preg_match('/^[^>]+>EMERGENCY[,:]/i', $line)) {
        return 'APRS Emergency';
    }
    $colonPos = strpos($line, ':');
    if ($colonPos !== false) {
        $payload = trim(substr($line, $colonPos + 1));
        if (preg_match('/\b(MAYDAY|SOS|EMERGENCY)\b/i', $payload, $km)) {
            return 'Alert (' . strtoupper($km[1]) . ')';
        }
    }
    return null;
}

function sanitize_weather_array(array $wx): ?array {
    $dir      = isset($wx['dir']) && is_numeric($wx['dir']) ? (int)$wx['dir'] : null;
    $spdKmh   = isset($wx['spdKmh']) && is_numeric($wx['spdKmh']) ? (int)$wx['spdKmh'] : null;
    $gustKmh  = isset($wx['gustKmh']) && is_numeric($wx['gustKmh']) ? (int)$wx['gustKmh'] : null;
    $tempC    = isset($wx['tempC']) && is_numeric($wx['tempC']) ? (int)$wx['tempC'] : null;
    $pressure = isset($wx['pressureHpa']) && is_numeric($wx['pressureHpa']) ? round((float)$wx['pressureHpa'], 1) : null;
    $humidity = isset($wx['humidityPct']) && is_numeric($wx['humidityPct']) ? (int)$wx['humidityPct'] : null;

    if ($tempC !== null && ($tempC < MIN_VALID_TEMP_C || $tempC > MAX_VALID_TEMP_C)) {
        $tempC = null;
    }
    if ($pressure !== null && ($pressure < 850.0 || $pressure > 1085.0)) {
        $pressure = null;
    }
    if ($humidity !== null && ($humidity < 0 || $humidity > 100)) {
        $humidity = null;
    }

    $hasNonTempWx = ($dir !== null || $spdKmh !== null || $gustKmh !== null || $pressure !== null || $humidity !== null);
    if (!$hasNonTempWx) {
        return null;
    }

    return [
        'dir'         => $dir,
        'spdKmh'      => $spdKmh,
        'gustKmh'     => $gustKmh,
        'tempC'       => $tempC,
        'pressureHpa' => $pressure,
        'humidityPct' => $humidity,
    ];
}

function parse_aprs_weather_fields(string $line): ?array {
    $colonPos = strpos($line, ':');
    $payload  = ($colonPos !== false) ? substr($line, $colonPos + 1) : $line;

    $dir      = null;
    $spdKmh   = null;
    $gustKmh  = null;
    $tempC    = null;
    $pressure = null;
    $humidity = null;
    $seen     = [];
    $humiditySeen = false;

    // APRS order is wind/gust/temp/r/p/humidity/pressure. The r and p rain
    // fields were previously skipped, hiding humidity on FNT packets such as
    // "...t023r000p016h50".
    if (preg_match('/_(\d{3})\/(\d{3})(?:g(\d{3}))?(?:t(-?\d{3}))?(?:r(\d{3}))?(?:p(\d{3}))?(?:h(\d{2,3}))?(?:b(\d{4,5}))?/', $payload, $wm)) {
        $dir    = (int)$wm[1];
        $spdKmh = (int)round((int)$wm[2] * 1.60934);
        $seen[] = 'dir';
        $seen[] = 'spdKmh';
        if (isset($wm[3]) && $wm[3] !== '') {
            $gustKmh = (int)round((int)$wm[3] * 1.60934);
            $seen[] = 'gustKmh';
        }
        if (isset($wm[4]) && $wm[4] !== '') {
            $tempC = (int)round(((int)$wm[4] - 32) * 5.0 / 9.0);
            $seen[] = 'tempC';
        }
        if (isset($wm[7]) && $wm[7] !== '') {
            $humiditySeen = true;
            $seen[] = 'humidityPct';
            $rawH = (int)$wm[7];
            // APRS formally encodes h00 as 100%, but these FNT sensors use it
            // for "no humidity reading"; treat it as unavailable so stale
            // values are cleared instead of being pinned at 100%.
            $humidity = ($rawH === 0) ? null : min(100, max(0, $rawH));
        }
        if (isset($wm[8]) && $wm[8] !== '') {
            $pressure = round((int)$wm[8] / 10.0, 1);
            $seen[] = 'pressureHpa';
        }
    }

    if ($tempC === null && preg_match('/(?:^|[\s,(])([+-]?\d{1,2}(?:\.\d+)?)\s*°?C(?=$|[\s,;)\/])/u', $payload, $cm)) {
        $tempC = (int)round((float)$cm[1]);
        $seen[] = 'tempC';
    }

    if (!$humiditySeen && preg_match('/(?:^|[\s,(])(?:rh\s*[:=]?\s*|hum(?:idity)?\s*[:=]?\s*)?(\d{1,3})\s*%(?=$|[\s,;)\/])/i', $payload, $pm)) {
        $rawPct = (int)$pm[1];
        if ($rawPct >= 0 && $rawPct <= 100) {
            $humidity = $rawPct;
            $seen[] = 'humidityPct';
        }
    }

    if ($pressure === null) {
        if (preg_match('/(?:^|[\s,(])(\d{3,4}(?:\.\d+)?)\s*(?:hpa|mbar)(?=$|[\s,;)\/])/i', $payload, $hpm)) {
            $pressure = round((float)$hpm[1], 1);
            $seen[] = 'pressureHpa';
        } elseif (!preg_match('/_\d{3}\/\d{3}/', $payload) && preg_match('/(?:^|[\s,(])b(\d{4,5})(?=$|[\s,;)\/])/', $payload, $bm)) {
            $pressure = round((int)$bm[1] / 10.0, 1);
            $seen[] = 'pressureHpa';
        }
    }

    $seen = array_values(array_unique($seen));
    $clean = sanitize_weather_array([
        'dir'         => $dir,
        'spdKmh'      => $spdKmh,
        'gustKmh'     => $gustKmh,
        'tempC'       => $tempC,
        'pressureHpa' => $pressure,
        'humidityPct' => $humidity,
    ]);
    if ($clean === null) {
        // An h00-only packet is still useful: it tells the merge layer to clear
        // an old humidity reading even though there is no positive weather data.
        $hasNonTempSeen = count(array_diff($seen, ['tempC'])) > 0;
        return $hasNonTempSeen ? ['__seen' => $seen] : null;
    }
    $clean['__seen'] = $seen;
    return $clean;
}

function register_station_alias(array &$stationAliases, string $a, string $b): void {
    $ka = strtolower(trim($a));
    $kb = strtolower(trim($b));
    if ($ka === '' || $kb === '' || $ka === $kb) return;
    if (!isset($stationAliases[$ka])) $stationAliases[$ka] = [];
    if (!isset($stationAliases[$kb])) $stationAliases[$kb] = [];
    $stationAliases[$ka][$kb] = true;
    $stationAliases[$kb][$ka] = true;
}

function count_station_heard_24h(PDO $pdo, array $stationAliases, string $key, int $cutoff24h): int {
    $keys = expand_station_keys($stationAliases, $key);
    if (!$keys) return 0;
    $placeholders = implode(',', array_fill(0, count($keys), '?'));
    $sql = "SELECT COUNT(DISTINCT aircraft_id) FROM station_heard WHERE last_ts >= ? AND station_id IN ($placeholders)";
    $stmt = $pdo->prepare($sql);
    $stmt->execute(array_merge([$cutoff24h], $keys));
    return (int)$stmt->fetchColumn();
}

function refresh_station_heard_count(PDO $pdo, array &$stationState, array $stationAliases, array &$stationStatsDirty, string $key, int $cutoff24h): void {
    $k = strtolower(trim($key));
    if ($k === '' || !isset($stationState[$k])) return;
    $stationState[$k]['heard_24h'] = count_station_heard_24h($pdo, $stationAliases, $k, $cutoff24h);
    $stationStatsDirty[$k] = true;
}

function expand_station_keys(array $stationAliases, string $key): array {
    $root = strtolower(trim($key));
    if ($root === '') return [];
    $visited = [$root => true];
    $queue   = [$root];
    while ($queue) {
        $curr = array_shift($queue);
        foreach ($stationAliases[$curr] ?? [] as $alias => $_) {
            if (!isset($visited[$alias])) {
                $visited[$alias] = true;
                $queue[] = $alias;
            }
        }
    }
    return array_keys($visited);
}

$stationState = [];
$stationAliases = [];
$stationStatsDirty = [];
$cutoff24h = time() - EXPIRE_SECONDS;
foreach ($pdo->query('SELECT id, lat, lon, max_km, farthest_id, farthest_ts, farthest_lat, farthest_lon, heard_24h FROM stations') as $row) {
    $validRecord = ((int)$row['farthest_ts'] >= $cutoff24h);
    $haveFarPos = $validRecord && is_numeric($row['farthest_lat'] ?? null) && is_numeric($row['farthest_lon'] ?? null);
    $sid = (string)$row['id'];
    $stationState[$sid] = [
        'lat'          => (float)$row['lat'],
        'lon'          => (float)$row['lon'],
        'max_km'       => $validRecord ? (float)$row['max_km'] : 0.0,
        'farthest_id'  => $validRecord ? (string)$row['farthest_id'] : '',
        'farthest_ts'  => $validRecord ? (int)$row['farthest_ts'] : 0,
        'farthest_lat' => $haveFarPos ? (float)$row['farthest_lat'] : null,
        'farthest_lon' => $haveFarPos ? (float)$row['farthest_lon'] : null,
        'heard_24h'    => max(0, (int)($row['heard_24h'] ?? 0)),
    ];
}

foreach ($pdo->query('SELECT s.id, n.name FROM stations s INNER JOIN names n ON s.id = n.id WHERE n.name != ""') as $nrow) {
    register_station_alias($stationAliases, (string)$nrow['id'], (string)$nrow['name']);
}

// Precompute heard_24h for existing stations so proxy can avoid heavy aggregation.
foreach (array_keys($stationState) as $sid) {
    refresh_station_heard_count($pdo, $stationState, $stationAliases, $stationStatsDirty, $sid, $cutoff24h);
}

try {
    $stmtSeed = $pdo->prepare('SELECT id, lat, lon, raw, timestamp FROM aircraft WHERE timestamp >= :cutoff AND is_emergency = 1');
    $stmtSeed->execute([':cutoff' => $cutoff24h]);
    $stmtSeedInsert = $pdo->prepare('
        INSERT OR IGNORE INTO alerts (id, status, lat, lon, raw, last_ts, first_ts)
        VALUES (:id, :status, :lat, :lon, :raw, :ts, :first_ts)
    ');
    while ($sr = $stmtSeed->fetch(PDO::FETCH_ASSOC)) {
        $decodedStatus = detect_alert_status((string)$sr['raw']) ?? 'Emergency alert';
        $stmtSeedInsert->execute([
            ':id'       => (string)$sr['id'],
            ':status'   => $decodedStatus,
            ':lat'      => (float)$sr['lat'],
            ':lon'      => (float)$sr['lon'],
            ':raw'      => (string)$sr['raw'],
            ':ts'       => (int)$sr['timestamp'],
            ':first_ts' => (int)$sr['timestamp'],
        ]);
    }
} catch (Throwable $e) {
}

$stationWeatherState = [];
$stmtLoadWx = $pdo->prepare('SELECT id, wx_json, updated FROM station_weather WHERE updated >= :cutoff');
$stmtLoadWx->execute([':cutoff' => $cutoff24h]);
while ($wrow = $stmtLoadWx->fetch(PDO::FETCH_ASSOC)) {
    $decoded = json_decode((string)$wrow['wx_json'], true);
    if (is_array($decoded)) {
        $clean = sanitize_weather_array($decoded);
        if ($clean !== null) {
            $fieldTs = [];
            foreach ($clean as $field => $value) {
                if ($value !== null && in_array($field, WX_FIELDS, true)) {
                    $fieldTs[$field] = (int)$wrow['updated'];
                }
            }
            $stationWeatherState[$wrow['id']] = [
                'wx'      => $clean,
                'fields'  => $fieldTs,
                'updated' => (int)$wrow['updated'],
            ];
        }
    }
}

// --- Sync full OGN DDB once every 6 hours ---
$ddbUpdated = (int)$pdo->query('SELECT value FROM meta WHERE key = "ddb_updated"')->fetchColumn();
if ((time() - $ddbUpdated) >= DDB_SYNC_INTERVAL) {
    try {
        $ctx  = stream_context_create(['http' => ['timeout' => 15, 'user_agent' => 'OGN-Global-Collector/1.14']]);
        $body = @file_get_contents('https://ddb.glidernet.org/download/?j=1&t=1', false, $ctx);
        if ($body !== false) {
            $data = json_decode($body, true);
            unset($body);
            if (isset($data['devices']) && is_array($data['devices'])) {
                $stmtDdb = $pdo->prepare('
                    INSERT INTO ddb (id, callsign, registration, model, aircraft_type, raw_json)
                    VALUES (:id, :cn, :reg, :model, :type, :raw)
                    ON CONFLICT(id) DO UPDATE SET
                        callsign = excluded.callsign,
                        registration = excluded.registration,
                        model = excluded.model,
                        aircraft_type = excluded.aircraft_type,
                        raw_json = excluded.raw_json
                ');
                $stmtDdbMeta = $pdo->prepare('
                    INSERT INTO meta (key, value) VALUES ("ddb_updated", :ts)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                ');

                $pdo->beginTransaction();
                foreach ($data['devices'] as $rec) {
                    $rawId = (string)($rec['device_id'] ?? $rec['deviceId'] ?? $rec['id'] ?? '');
                    $id    = strtolower(substr(preg_replace('/[^0-9a-f]/i', '', $rawId), -6));
                    if (strlen($id) !== 6) continue;

                    $stmtDdb->execute([
                        ':id'    => $id,
                        ':cn'    => trim((string)($rec['cn'] ?? $rec['callsign'] ?? '')),
                        ':reg'   => trim((string)($rec['registration'] ?? '')),
                        ':model' => trim((string)($rec['aircraft_model'] ?? $rec['aircraftModel'] ?? $rec['model'] ?? '')),
                        ':type'  => (string)($rec['aircraft_type'] ?? $rec['aircraftType'] ?? ''),
                        ':raw'   => json_encode($rec, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) ?: '{}',
                    ]);
                }
                $stmtDdbMeta->execute([':ts' => (string)time()]);
                $pdo->commit();
            }
            unset($data);
        }
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
    }
}

$stmtMetaNames = $pdo->prepare('
    INSERT INTO meta (key, value) VALUES ("names_updated", :ts)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
');

// --- Sync PureTrack hex-ID labels alongside the DDB, once every 6 hours ---
// PureTrack publishes user-assigned names for OGN/FANET devices that the DDB
// does not carry. They are stored in `names` keyed by the 6-digit device ID.
$labelsUpdated = (int)$pdo->query('SELECT value FROM meta WHERE key = "puretrack_labels_updated"')->fetchColumn();
if ((time() - $labelsUpdated) >= DDB_SYNC_INTERVAL) {
    try {
        $ctx  = stream_context_create(['http' => ['timeout' => 15, 'user_agent' => 'OGN-Global-Collector/1.14']]);
        $body = @file_get_contents(PURETRACK_LABELS_URL, false, $ctx);
        if ($body !== false) {
            $labels = json_decode($body, true);
            unset($body);
            if (is_array($labels)) {
                $stmtLabel = $pdo->prepare('
                    INSERT INTO names (id, name, updated)
                    VALUES (:id, :name, :ts)
                    ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated = excluded.updated
                ');
                $stmtLabelMeta = $pdo->prepare('
                    INSERT INTO meta (key, value) VALUES ("puretrack_labels_updated", :ts)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                ');

                $pdo->beginTransaction();
                $ts = (string)time();
                foreach ($labels as $rec) {
                    if (!is_array($rec)) continue;
                    $id = strtolower(trim((string)($rec['hex'] ?? '')));
                    if (!preg_match('/^[0-9a-f]{6}$/', $id)) continue;
                    $name = clean_ogn_name((string)($rec['label'] ?? ''));
                    if ($name === '') continue;
                    $stmtLabel->execute([':id' => $id, ':name' => $name, ':ts' => $ts]);
                }
                $stmtLabelMeta->execute([':ts' => $ts]);
                $stmtMetaNames->execute([':ts' => $ts]);
                $pdo->commit();
            }
            unset($labels);
        }
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
    }
}

$stmtUpsertPos = $pdo->prepare('
    INSERT INTO aircraft (id, ddb_id, lat, lon, raw, timestamp, is_emergency)
    VALUES (:id, :ddb_id, :lat, :lon, :raw, :ts, :emerg)
    ON CONFLICT(id) DO UPDATE SET
        ddb_id = excluded.ddb_id,
        lat = excluded.lat,
        lon = excluded.lon,
        raw = excluded.raw,
        timestamp = excluded.timestamp,
        is_emergency = excluded.is_emergency
');
$stmtUpsertAlert = $pdo->prepare('
    INSERT INTO alerts (id, status, lat, lon, alt, raw, last_ts, first_ts)
    VALUES (:id, :status, :lat, :lon, :alt, :raw, :ts, :first_ts)
    ON CONFLICT(id, status) DO UPDATE SET
        lat = COALESCE(excluded.lat, alerts.lat),
        lon = COALESCE(excluded.lon, alerts.lon),
        alt = COALESCE(excluded.alt, alerts.alt),
        raw = excluded.raw,
        last_ts = excluded.last_ts
');
$stmtUpsertTelemetry = $pdo->prepare('
    INSERT INTO telemetry (id, raw, timestamp)
    VALUES (:id, :raw, :ts)
    ON CONFLICT(id) DO UPDATE SET
        raw = excluded.raw,
        timestamp = excluded.timestamp
');
$stmtUpsertStationWx = $pdo->prepare('
    INSERT INTO station_weather (id, wx_json, updated)
    VALUES (:id, :wx_json, :updated)
    ON CONFLICT(id) DO UPDATE SET
        wx_json = excluded.wx_json,
        updated = excluded.updated
');
$stmtUpsertHeard = $pdo->prepare('
    INSERT INTO station_heard (station_id, aircraft_id, last_ts)
    VALUES (:sid, :aid, :ts)
    ON CONFLICT(station_id, aircraft_id) DO UPDATE SET
        last_ts = excluded.last_ts
');
$stmtInsertTrack = $pdo->prepare('
    INSERT OR IGNORE INTO tracks (id, ts, lat, lon, alt)
    VALUES (:id, :ts, :lat, :lon, :alt)
');
$stmtInsertThermal = $pdo->prepare('
    INSERT OR REPLACE INTO thermals (id, ts, lat, lon, intensity)
    VALUES (:id, :ts, :lat, :lon, :intensity)
');
$stmtThermalAllowed = $pdo->prepare("
    SELECT 1
    FROM aircraft a
    INNER JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
    WHERE a.id = :id
      AND CAST(COALESCE(NULLIF(d.aircraft_type, ''), '0') AS INTEGER) IN (1, 7)
    LIMIT 1
");
$stmtTouchPos = $pdo->prepare('UPDATE aircraft SET timestamp = :ts WHERE id = :id');
$stmtUpsertName = $pdo->prepare('
    INSERT INTO names (id, name, updated)
    VALUES (:id, :name, :ts)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated = excluded.updated
');
$stmtUpsertStation = $pdo->prepare('
    INSERT INTO stations (id, lat, lon, max_km, farthest_id, farthest_ts, farthest_lat, farthest_lon, heard_24h, updated)
    VALUES (:id, :lat, :lon, :max_km, :fid, :fts, :flat, :flon, :heard_24h, :ts)
    ON CONFLICT(id) DO UPDATE SET
        lat = excluded.lat,
        lon = excluded.lon,
        max_km = CASE
            WHEN stations.farthest_ts < :cutoff OR excluded.max_km > stations.max_km THEN excluded.max_km
            ELSE stations.max_km
        END,
        farthest_id = CASE
            WHEN stations.farthest_ts < :cutoff OR excluded.max_km > stations.max_km THEN excluded.farthest_id
            ELSE stations.farthest_id
        END,
        farthest_ts = CASE
            WHEN stations.farthest_ts < :cutoff OR excluded.max_km > stations.max_km THEN excluded.farthest_ts
            ELSE stations.farthest_ts
        END,
        farthest_lat = CASE
            WHEN stations.farthest_ts < :cutoff OR excluded.max_km > stations.max_km THEN excluded.farthest_lat
            ELSE stations.farthest_lat
        END,
        farthest_lon = CASE
            WHEN stations.farthest_ts < :cutoff OR excluded.max_km > stations.max_km THEN excluded.farthest_lon
            ELSE stations.farthest_lon
        END,
        heard_24h = excluded.heard_24h,
        updated = excluded.updated
');
$stmtMeta = $pdo->prepare('
    INSERT INTO meta (key, value) VALUES ("updated", :ts)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
');

function record_station_weather(array &$stationWeatherState, array &$stationWxBatch, array $keys, array $incomingWx, int $ts): void {
    // `__seen` distinguishes "the packet carried h00" from "the packet omitted
    // humidity": the former must clear the old value, the latter only ages it.
    $seen = [];
    if (isset($incomingWx['__seen']) && is_array($incomingWx['__seen'])) {
        foreach ($incomingWx['__seen'] as $field) {
            if (is_string($field) && in_array($field, WX_FIELDS, true)) $seen[$field] = true;
        }
        unset($incomingWx['__seen']);
    }

    foreach ($keys as $rawKey) {
        $k = strtolower(trim((string)$rawKey));
        if ($k === '') continue;
        $merged = $stationWeatherState[$k]['wx'] ?? [];
        $fieldTs = $stationWeatherState[$k]['fields'] ?? [];

        foreach ($fieldTs as $field => $fieldTsValue) {
            if (($ts - (int)$fieldTsValue) > WX_FIELD_TTL_SECONDS) {
                unset($fieldTs[$field]);
                $merged[$field] = null;
            }
        }

        foreach ($incomingWx as $field => $val) {
            if (!in_array($field, WX_FIELDS, true)) continue;
            if ($val !== null || isset($seen[$field])) {
                $merged[$field] = $val;
                $fieldTs[$field] = $ts;
            }
        }

        $clean = sanitize_weather_array($merged);
        $prevTs = $stationWeatherState[$k]['updated'] ?? 0;
        $updatedTs = max($ts, $prevTs);
        $storedWx = $clean ?? [];
        $stationWeatherState[$k] = ['wx' => $storedWx, 'fields' => $fieldTs, 'updated' => $updatedTs];
        $stationWxBatch[$k] = ['wx' => $storedWx, 'updated' => $updatedTs];
    }
}

function flush_batch(
    PDO $pdo,
    PDOStatement $stmtUpsertPos,
    PDOStatement $stmtUpsertAlert,
    PDOStatement $stmtUpsertTelemetry,
    PDOStatement $stmtUpsertStationWx,
    PDOStatement $stmtUpsertHeard,
    PDOStatement $stmtInsertTrack,
    PDOStatement $stmtInsertThermal,
    PDOStatement $stmtThermalAllowed,
    PDOStatement $stmtTouchPos,
    PDOStatement $stmtUpsertName,
    PDOStatement $stmtMetaNames,
    PDOStatement $stmtUpsertStation,
    PDOStatement $stmtMeta,
    array &$posBatch,
    array &$alertBatch,
    array &$telemetryBatch,
    array &$stationWxBatch,
    array &$heardBatch,
    array &$trackBatch,
    array &$thermalBatch,
    array &$touchBatch,
    array &$nameBatch,
    array &$stationBatch,
    array &$stationState,
    array $stationAliases,
    array &$stationStatsDirty,
    bool $prune = false
): array {
    $now = time();
    $cutoff = $now - EXPIRE_SECONDS;
    $heardByStation = [];
    $pruneStats = ['deleted_rows' => 0];
    $pdo->beginTransaction();
    try {
        foreach ($posBatch as $id => $p) {
            $stmtUpsertPos->execute([
                ':id'     => $id,
                ':ddb_id' => $p['ddb_id'],
                ':lat'    => $p['lat'],
                ':lon'    => $p['lon'],
                ':raw'    => $p['raw'],
                ':ts'     => $p['ts'],
                ':emerg'  => $p['is_emergency'],
            ]);
        }
        foreach ($alertBatch as $al) {
            $stmtUpsertAlert->execute([
                ':id'       => $al['id'],
                ':status'   => $al['status'],
                ':lat'      => $al['lat'],
                ':lon'      => $al['lon'],
                ':alt'      => $al['alt'],
                ':raw'      => $al['raw'],
                ':ts'       => $al['ts'],
                ':first_ts' => $al['ts'],
            ]);
        }
        foreach ($telemetryBatch as $id => $tel) {
            $stmtUpsertTelemetry->execute([
                ':id'  => $id,
                ':raw' => $tel['raw'],
                ':ts'  => $tel['ts'],
            ]);
        }
        foreach ($stationWxBatch as $sid => $w) {
            $encoded = json_encode($w['wx'], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            if ($encoded !== false) {
                $stmtUpsertStationWx->execute([
                    ':id'      => $sid,
                    ':wx_json' => $encoded,
                    ':updated' => $w['updated'],
                ]);
            }
        }
        foreach ($heardBatch as $hKey => $h) {
            $stmtUpsertHeard->execute([
                ':sid' => $h['sid'],
                ':aid' => $h['aid'],
                ':ts'  => $h['ts'],
            ]);
            $sidH = strtolower((string)$h['sid']);
            if ($sidH !== '') $heardByStation[$sidH] = true;
        }
        foreach ($trackBatch as $t) {
            $stmtInsertTrack->execute([
                ':id'  => $t['id'],
                ':ts'  => $t['ts'],
                ':lat' => $t['lat'],
                ':lon' => $t['lon'],
                ':alt' => $t['alt'],
            ]);
        }
        foreach ($thermalBatch as $th) {
            $allowed = $th['typeKnown'] ? in_array($th['type'], [1, 7], true) : null;
            if ($allowed === null) {
                $stmtThermalAllowed->execute([':id' => $th['id']]);
                $allowed = (bool)$stmtThermalAllowed->fetchColumn();
            }
            if (!$allowed) continue;
            $stmtInsertThermal->execute([
                ':id'        => $th['id'],
                ':ts'        => $th['ts'],
                ':lat'       => $th['lat'],
                ':lon'       => $th['lon'],
                ':intensity' => $th['intensity'],
            ]);
        }
        foreach ($touchBatch as $id => $ts) {
            if (!isset($posBatch[$id])) {
                $stmtTouchPos->execute([':id' => $id, ':ts' => $ts]);
            }
        }
        foreach ($nameBatch as $id => $name) {
            $stmtUpsertName->execute([':id' => $id, ':name' => $name, ':ts' => $now]);
        }
        if ($nameBatch !== []) {
            $stmtMetaNames->execute([':ts' => (string)$now]);
        }
        if ($prune) {
            $pruneSql = [
                'DELETE FROM aircraft WHERE timestamp < ' . $cutoff,
                'DELETE FROM alerts WHERE last_ts < ' . $cutoff,
                'DELETE FROM telemetry WHERE timestamp < ' . $cutoff,
                'DELETE FROM station_weather WHERE updated < ' . $cutoff,
                'DELETE FROM station_heard WHERE last_ts < ' . $cutoff,
                'DELETE FROM tracks WHERE ts < ' . ($now - TRACK_EXPIRE_SECONDS),
                'DELETE FROM thermals WHERE ts < ' . ($now - TRACK_EXPIRE_SECONDS),
                'UPDATE stations SET max_km = 0, farthest_id = "", farthest_ts = 0, farthest_lat = NULL, farthest_lon = NULL WHERE farthest_ts > 0 AND farthest_ts < ' . $cutoff,
                'DELETE FROM stations WHERE updated < ' . $cutoff,
            ];
            foreach ($pruneSql as $sql) {
                $stmtPr = $pdo->prepare($sql);
                $stmtPr->execute();
                $pruneStats['deleted_rows'] += (int)$stmtPr->rowCount();
            }
        }

        // Precompute 24h station heard counts so live proxy avoids expensive aggregation.
        if (!empty($heardByStation) || $prune) {
            $recomputeKeys = [];
            if ($prune) {
                foreach (array_keys($stationState) as $sidAll) $recomputeKeys[$sidAll] = true;
            } else {
                foreach (array_keys($heardByStation) as $sidTouched) {
                    foreach (expand_station_keys($stationAliases, $sidTouched) as $aliasKey) {
                        if (isset($stationState[$aliasKey])) $recomputeKeys[$aliasKey] = true;
                    }
                }
            }
            foreach (array_keys($recomputeKeys) as $sidRecompute) {
                refresh_station_heard_count($pdo, $stationState, $stationAliases, $stationStatsDirty, $sidRecompute, $cutoff);
            }
        }

        foreach ($stationStatsDirty as $sidDirty => $_) {
            if (!isset($stationState[$sidDirty])) continue;
            $s = $stationState[$sidDirty];
            $stmtUpsertStation->execute([
                ':id'       => $sidDirty,
                ':lat'      => $s['lat'],
                ':lon'      => $s['lon'],
                ':max_km'   => $s['max_km'],
                ':fid'      => $s['farthest_id'],
                ':fts'      => $s['farthest_ts'],
                ':flat'     => $s['farthest_lat'] ?? null,
                ':flon'     => $s['farthest_lon'] ?? null,
                ':heard_24h' => max(0, (int)($s['heard_24h'] ?? 0)),
                ':ts'       => $now,
                ':cutoff'   => $cutoff,
            ]);
        }

        $stmtMeta->execute([':ts' => (string)$now]);
        $pdo->commit();
        $stationStatsDirty = [];
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('ogn-collector flush failed: ' . $e->getMessage());
    }

    $posBatch       = [];
    $alertBatch     = [];
    $telemetryBatch = [];
    $stationWxBatch = [];
    $heardBatch     = [];
    $trackBatch     = [];
    $thermalBatch   = [];
    $touchBatch     = [];
    $nameBatch      = [];
    $stationBatch   = [];

    return $pruneStats;
}

$errno = 0;
$errstr = '';
$socket = @stream_socket_client('tcp://aprs.glidernet.org:14580', $errno, $errstr, 5, STREAM_CLIENT_CONNECT);
if (!$socket) {
    flock($lockFp, LOCK_UN);
    fclose($lockFp);
    exit(1);
}

stream_set_timeout($socket, 2);
fwrite($socket, "user PARAGUIDE pass -1 vers OGN-Global-Collector 1.14 filter a/90/-180/-90/180\r\n");

$deadline  = microtime(true) + RUN_SECONDS;
$lastFlush = microtime(true);

$posBatch       = [];
$alertBatch     = [];
$telemetryBatch = [];
$stationWxBatch = [];
$heardBatch     = [];
$trackBatch     = [];
$thermalBatch   = [];
$touchBatch     = [];
$nameBatch      = [];
$stationBatch   = [];
$lastTrackPoint = [];
$lastThermalPoint = [];
$lastKnownPos   = [];
$lastValidPos   = [];
$lastValidAlt   = [];
$lastTrackAlt   = [];

// Seed continuity tracking from recent last-known positions so the jump guards also
// cover the first packet of each 1-minute collector run.
$seedStmt = $pdo->prepare('SELECT id, lat, lon, timestamp, raw FROM aircraft WHERE timestamp >= :cutoff');
$seedStmt->execute([':cutoff' => time() - POS_SEED_MAX_AGE]);
$seedTrackAltStmt = $pdo->prepare('
    SELECT lat, lon, alt
    FROM tracks
    WHERE id = :id AND alt IS NOT NULL
    ORDER BY ts DESC
    LIMIT 1
');
while ($r = $seedStmt->fetch(PDO::FETCH_ASSOC)) {
    $id = (string)$r['id'];
    $lastValidPos[$id] = [
        'lat' => (float)$r['lat'],
        'lon' => (float)$r['lon'],
        'ts'  => (int)$r['timestamp'],
    ];
    if (preg_match('/\/A=(-?\d{6})/', (string)($r['raw'] ?? ''), $am)) {
        $seedAlt = round((int)$am[1] * 0.3048, 1);
        if ($seedAlt >= -500.0 && $seedAlt <= 18000.0) {
            $lastValidAlt[$id] = ['alt' => $seedAlt, 'ts' => (int)$r['timestamp']];
        }
    }
    $seedTrackAltStmt->execute([':id' => $id]);
    $seedTrack = $seedTrackAltStmt->fetch(PDO::FETCH_ASSOC);
    if ($seedTrack !== false && $seedTrack['alt'] !== null) {
        $lastTrackAlt[$id] = [
            'lat' => (float)$seedTrack['lat'],
            'lon' => (float)$seedTrack['lon'],
            'alt' => (float)$seedTrack['alt'],
        ];
    }
}

$lastPruneTs    = (int)$pdo->query('SELECT value FROM meta WHERE key = "last_prune_ts"')->fetchColumn();
$lastVacuumTs   = (int)$pdo->query('SELECT value FROM meta WHERE key = "last_vacuum_ts"')->fetchColumn();

while (microtime(true) < $deadline && !feof($socket)) {
    $line = fgets($socket, 1024);

    if ($line !== false) {
        $line = trim($line);
        if ($line !== '' && $line[0] !== '#' && strpos($line, '>') !== false) {
            if (!preg_match('/^([^>]+)>([^,:]+)/', $line, $cm)) {
                continue;
            }
            if (in_array(strtoupper(trim($cm[2])), DROP_PACKET_SOURCES, true)) {
                continue;
            }
            $callsign = trim($cm[1]);
            if ($callsign === '') {
                continue;
            }
            $id = strtolower($callsign);

            $ddbId = '';
            if (preg_match('/\bid[0-9a-fA-F]{8,10}\b/i', $line, $m)) {
                $ddbId = strtolower(substr($m[0], -6));
            } elseif (preg_match('/([0-9A-F]{6})$/i', $callsign, $hm)) {
                $ddbId = strtolower($hm[1]);
            }

            $now = time();

            $streamName = extract_ogn_stream_name($line);
            if ($streamName !== '') {
                $nameBatch[$id] = $streamName;
                if ($ddbId !== '') {
                    register_station_alias($stationAliases, $id, $ddbId);
                    register_station_alias($stationAliases, $ddbId, $streamName);
                }
                register_station_alias($stationAliases, $id, $streamName);
            }

            $wxFields = parse_aprs_weather_fields($line);
            $alertStatus = detect_alert_status($line);

            if (preg_match('/(\d{6})h(\d{2})(\d{2}\.\d+)([NS])(.)(\d{3})(\d{2}\.\d+)([EW])(.)/', $line, $bm, PREG_OFFSET_CAPTURE)) {
                $lat = (int)$bm[2][0] + ((float)$bm[3][0] / 60.0);
                if ($bm[4][0] === 'S') $lat = -$lat;

                $lon = (int)$bm[6][0] + ((float)$bm[7][0] / 60.0);
                if ($bm[8][0] === 'W') $lon = -$lon;

                // APRS DDMM.MM fields are invalid when the minute part is >= 60.
                if ((float)$bm[3][0] >= 60.0 || (float)$bm[7][0] >= 60.0) {
                    continue;
                }
                if (abs($lat) > 90.0 || abs($lon) > 180.0 || ($lat == 0.0 && $lon == 0.0)) {
                    continue;
                }

                $sym = $bm[9][0];
                $isStation = ($sym === '_' || $sym === '&' || $sym === '#' || $sym === 'r');
                $type = $isStation ? 15 : 0;

                if (preg_match('/\bid([0-9a-fA-F]{2})[0-9a-fA-F]{6,8}\b/i', $line, $idm)) {
                    $parsedType = (hexdec($idm[1]) >> 2) & 0x0F;
                    if (!$isStation && $parsedType > 0) {
                        if ($parsedType === 15 && (preg_match('/\bFNT7[0-9a-f]\b/i', $line) || preg_match('/^FNT[0-9a-f]{6}>/i', $line))) {
                            $type = 7;
                        } elseif ($parsedType === 7 && preg_match('/^[^>]+>OGADSB\b/i', $line)) {
                            $type = 16;
                        } else {
                            $type = $parsedType;
                        }
                    }
                } elseif ($type === 0) {
                    if ($sym === 'g') $type = 7;
                    elseif ($sym === "'") $type = 1;
                    elseif ($sym === '^') $type = 8;
                    elseif ($sym === 'X') $type = 3;
                    elseif ($sym === 'O') $type = 11;
                }
                // An unknown packet type must not loosen the guards when the DDB
                // knows the aircraft. Never override an explicit packet-derived type.
                if (!$isStation && $type === 0 && $ddbId !== '') {
                    $type = ddb_aircraft_type($pdo, $ddbId);
                }

                $remainder = substr($line, $bm[0][1] + strlen($bm[0][0]));
                $speed = null;
                if (preg_match('/^(\d{3})\/(\d{3})/', $remainder, $csm) && $sym !== '_') {
                    $speed = (int)$csm[2] * 1.852;
                }
                $alt = null;
                if (preg_match('/\/A=(-?\d{6})/', $remainder, $am)) {
                    $alt = round((int)$am[1] * 0.3048, 1);
                }
                // Some FANET/relay packets stop carrying /A= while the device sits
                // still. Reuse the last altitude actually written to tracks.alt when
                // the new fix is within TRACK_ALT_REUSE_MAX_DISTANCE_M of that point.
                if ($alt === null && isset($lastTrackAlt[$id])) {
                    $prevTrackAlt = $lastTrackAlt[$id];
                    $reuseDistM = haversine_km($prevTrackAlt['lat'], $prevTrackAlt['lon'], $lat, $lon) * 1000.0;
                    if ($reuseDistM <= TRACK_ALT_REUSE_MAX_DISTANCE_M) {
                        $alt = $prevTrackAlt['alt'];
                    }
                }

                if ($alt !== null && ($alt < -500.0 || ($type !== 11 && $alt > 18000.0))) {
                    continue;
                }
                if ($speed !== null && $speed > 1300.0) {
                    continue;
                }
                if (in_array($type, [4, 6, 7, 13], true) && (($alt !== null && $alt > 10000.0) || ($speed !== null && $speed > 250.0))) {
                    continue;
                }
                if ($type === 1 && (($alt !== null && $alt > 16000.0) || ($speed !== null && $speed > 400.0))) {
                    continue;
                }

                // Reject fixes that would require impossible travel since the last accepted
                // fix for this ID (corrupt APRS digits, duplicate gateways, reused IDs).
                // This runs before any batch state is touched, so the last good position
                // survives and the next valid packet is accepted normally.
                if (is_implausible_position_jump($lastValidPos[$id] ?? null, $lat, $lon, $now, $type)) {
                    continue;
                }
                // A corrupt altitude must not poison tracks, thermals or the next reference
                // point. Drop just the altitude and keep the otherwise valid position.
                if (is_implausible_altitude_jump($lastValidAlt[$id] ?? null, $alt, $now, $type)) {
                    $alt = null;
                } elseif ($alt !== null) {
                    $lastValidAlt[$id] = ['alt' => $alt, 'ts' => $now];
                }
                $lastValidPos[$id] = ['lat' => $lat, 'lon' => $lon, 'ts' => $now];

                $prevKnown = $lastKnownPos[$id] ?? null;
                $alertAlt = $alt;
                if ($alertAlt === null && is_array($prevKnown) && array_key_exists('alt', $prevKnown) && $prevKnown['alt'] !== null) {
                    $prevLat = (float)($prevKnown['lat'] ?? 0.0);
                    $prevLon = (float)($prevKnown['lon'] ?? 0.0);
                    $distM = haversine_km($prevLat, $prevLon, $lat, $lon) * 1000.0;
                    if ($distM <= 20.0) $alertAlt = (float)$prevKnown['alt'];
                }

                $lastKnownPos[$id] = ['lat' => $lat, 'lon' => $lon, 'alt' => ($alt !== null ? $alt : ($prevKnown['alt'] ?? null))];
                $posBatch[$id] = [
                    'ddb_id'       => $ddbId,
                    'lat'          => $lat,
                    'lon'          => $lon,
                    'raw'          => $line,
                    'ts'           => $now,
                    'is_emergency' => is_emergency_packet($line),
                ];

                if ($alertStatus !== null) {
                    $alertBatch[$id . '|' . $alertStatus] = [
                        'id'     => $id,
                        'status' => $alertStatus,
                        'lat'    => $lat,
                        'lon'    => $lon,
                        'alt'    => $alertAlt,
                        'raw'    => $line,
                        'ts'     => $now,
                    ];
                }

                if ($wxFields !== null) {
                    $wxKeys = [$id];
                    if ($streamName !== '') $wxKeys[] = $streamName;
                    record_station_weather($stationWeatherState, $stationWxBatch, $wxKeys, $wxFields, $now);
                }

                if ($isStation) {
                    $stationKeys = [$id];
                    if ($streamName !== '') {
                        $stationKeys[] = strtolower($streamName);
                        register_station_alias($stationAliases, $id, $streamName);
                    }
                    foreach ($stationKeys as $sk) {
                        $existing = $stationState[$sk] ?? [
                            'max_km' => 0.0, 'farthest_id' => '', 'farthest_ts' => 0,
                            'farthest_lat' => null, 'farthest_lon' => null
                        ];
                        $stationState[$sk] = [
                            'lat'          => $lat,
                            'lon'          => $lon,
                            'max_km'       => $existing['max_km'],
                            'farthest_id'  => $existing['farthest_id'],
                            'farthest_ts'  => $existing['farthest_ts'],
                            'farthest_lat' => $existing['farthest_lat'] ?? null,
                            'farthest_lon' => $existing['farthest_lon'] ?? null,
                        ];
                        $stationBatch[$sk] = $stationState[$sk];
                    }
                } else {
                    if (preg_match('/q[A-Z]{2},([^:,]+)[:,]/', $line, $rxm)) {
                        $rxKey = strtolower(trim($rxm[1]));
                        if ($rxKey !== '') {
                            foreach (expand_station_keys($stationAliases, $rxKey) as $aliasKey) {
                                $heardBatch[$aliasKey . '|' . $id] = ['sid' => $aliasKey, 'aid' => $id, 'ts' => $now];
                            }
                        }
                        if (isset($stationState[$rxKey])) {
                            $st = $stationState[$rxKey];
                            $km = haversine_km($st['lat'], $st['lon'], $lat, $lon);
                            if ($km <= MAX_RX_RANGE_KM) {
                                $expired = ($st['farthest_ts'] < ($now - EXPIRE_SECONDS));
                                if ($expired || $km > $st['max_km']) {
                                    $stationState[$rxKey]['max_km']       = round($km, 1);
                                    $stationState[$rxKey]['farthest_id']  = $id;
                                    $stationState[$rxKey]['farthest_ts']  = $now;
                                    $stationState[$rxKey]['farthest_lat'] = $lat;
                                    $stationState[$rxKey]['farthest_lon'] = $lon;
                                    $stationBatch[$rxKey] = $stationState[$rxKey];
                                }
                            }
                        }
                    }

                    // Gliders, hang gliders and paragliders get dense 3D tracks for
                    // wind-aloft reconstruction and thermal soundings, capped at 1 Hz.
                    // Other types stay throttled to limit DB growth.
                    $prev = $lastTrackPoint[$id] ?? null;
                    $minInterval = ($type === 1 || $type === 6 || $type === 7)
                        ? TRACK_MIN_INTERVAL_GLIDER
                        : TRACK_MIN_INTERVAL;
                    $moved = ($prev === null)
                        || (abs($lat - $prev['lat']) > 0.0002)
                        || (abs($lon - $prev['lon']) > 0.0002);
                    $elapsed = ($prev === null) || (($now - $prev['ts']) >= $minInterval);
                    $logPoint = ($moved && $elapsed);

                    if ($logPoint) {
                        $trackBatch[] = [
                            'id'  => $id,
                            'ts'  => $now,
                            'lat' => $lat,
                            'lon' => $lon,
                            'alt' => $alt,
                        ];
                        if ($alt !== null) {
                            $lastTrackAlt[$id] = ['lat' => $lat, 'lon' => $lon, 'alt' => $alt];
                        }
                        $lastTrackPoint[$id] = ['lat' => $lat, 'lon' => $lon, 'ts' => $now];
                    }

                    // Precompute thermal climbs so the heatmap never scans the tracks table.
                    // Packet type wins; DDB is only consulted when the packet has no type.
                    if ($alt !== null) {
                        $thermalPrev = $lastThermalPoint[$id] ?? null;
                        $thermalFix = [
                            'ts' => $now, 'alt' => $alt, 'lat' => $lat, 'lon' => $lon,
                            'bearing' => null, 'turnDeg' => 0.0, 'turnStartTs' => $now,
                        ];
                        if ($thermalPrev !== null) {
                            $dt = $now - $thermalPrev['ts'];
                            if ($dt >= 3 && $dt <= 120) {
                                // Track heading continuously so a fast climb can still be
                                // accepted when it is clearly a circling thermal.
                                $bearing = bearing_deg(
                                    (float)($thermalPrev['lat'] ?? $lat),
                                    (float)($thermalPrev['lon'] ?? $lon),
                                    $lat,
                                    $lon
                                );
                                $turnStartTs = $now;
                                $turnDeg = 0.0;
                                $prevTurnStart = (int)($thermalPrev['turnStartTs'] ?? $thermalPrev['ts']);
                                if ($thermalPrev['bearing'] !== null && ($now - $prevTurnStart) <= THERMAL_CIRCLE_WINDOW_S) {
                                    $turnDeg = (float)($thermalPrev['turnDeg'] ?? 0.0)
                                        + angle_delta_deg($bearing, (float)$thermalPrev['bearing']);
                                    $turnStartTs = $prevTurnStart;
                                }
                                $thermalFix['bearing'] = $bearing;
                                $thermalFix['turnDeg'] = $turnDeg;
                                $thermalFix['turnStartTs'] = $turnStartTs;

                                $climb = ($alt - $thermalPrev['alt']) / $dt;
                                if ($climb >= 1.5 && $climb <= 15.0) {
                                    $speedKmh = haversine_km(
                                        (float)($thermalPrev['lat'] ?? $lat),
                                        (float)($thermalPrev['lon'] ?? $lon),
                                        $lat,
                                        $lon
                                    ) / $dt * 3600.0;
                                    $maxSpeed = max_thermal_speed_kmh((int)$type);
                                    $circling = $speedKmh > $maxSpeed
                                        && $speedKmh <= THERMAL_CIRCLE_MAX_SPEED_KMH
                                        && $turnDeg >= THERMAL_CIRCLE_MIN_TURN_DEG;
                                    if ($speedKmh <= $maxSpeed || $circling) {
                                        $thermalBatch[$id . '|' . $now] = [
                                            'id'        => $id,
                                            'ts'        => $now,
                                            'lat'       => $lat,
                                            'lon'       => $lon,
                                            'intensity' => round(min(1.0, $climb / 5.0), 2),
                                            'type'      => (int)$type,
                                            'typeKnown' => $type > 0,
                                        ];
                                    }
                                }
                            }
                        }
                        $lastThermalPoint[$id] = $thermalFix;
                    }
                }
            } else {
                $touchBatch[$id] = $now;
                if ($alertStatus !== null) {
                    $pos = $lastKnownPos[$id] ?? ['lat' => null, 'lon' => null, 'alt' => null];
                    $alertBatch[$id . '|' . $alertStatus] = [
                        'id'     => $id,
                        'status' => $alertStatus,
                        'lat'    => $pos['lat'],
                        'lon'    => $pos['lon'],
                        'alt'    => $pos['alt'] ?? null,
                        'raw'    => $line,
                        'ts'     => $now,
                    ];
                }
                if ($wxFields !== null || preg_match('/(?:hPa|mbar|%|\b[+-]?\d+(?:\.\d+)?C\b)/i', $line)) {
                    $telemetryBatch[$id] = [
                        'raw' => $line,
                        'ts'  => $now,
                    ];
                }
                if ($wxFields !== null) {
                    $wxKeys = [$id];
                    if ($streamName !== '') $wxKeys[] = $streamName;
                    record_station_weather($stationWeatherState, $stationWxBatch, $wxKeys, $wxFields, $now);
                }
            }
        }
    }

    if ((microtime(true) - $lastFlush) >= FLUSH_INTERVAL) {
        $nowTs = time();
        $doPrune = ($nowTs - $lastPruneTs) >= 3600;
        $flushStats = flush_batch($pdo, $stmtUpsertPos, $stmtUpsertAlert, $stmtUpsertTelemetry, $stmtUpsertStationWx, $stmtUpsertHeard, $stmtInsertTrack, $stmtInsertThermal, $stmtThermalAllowed, $stmtTouchPos, $stmtUpsertName, $stmtMetaNames, $stmtUpsertStation, $stmtMeta, $posBatch, $alertBatch, $telemetryBatch, $stationWxBatch, $heardBatch, $trackBatch, $thermalBatch, $touchBatch, $nameBatch, $stationBatch, $stationState, $stationAliases, $stationStatsDirty, $doPrune);
        if ($doPrune) {
            $lastPruneTs = $nowTs;
            prune_proxy_cache(rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache');
            $stmtMetaKey = $pdo->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
            $stmtMetaKey->execute([':k' => 'last_prune_ts', ':v' => (string)$nowTs]);
            $deletedRows = (int)($flushStats['deleted_rows'] ?? 0);
            if ($deletedRows > 0 && ($nowTs - $lastVacuumTs) >= 21600) {
                try {
                    $pdo->exec('PRAGMA incremental_vacuum(500);');
                    $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE);');
                    $lastVacuumTs = $nowTs;
                    $stmtMetaKey->execute([':k' => 'last_vacuum_ts', ':v' => (string)$nowTs]);
                } catch (Throwable $e) {
                }
            }
        }
        $lastFlush = microtime(true);
    }
}

fclose($socket);
$nowTs = time();
$doFinalPrune = ($nowTs - $lastPruneTs) >= 3600;
$finalStats = flush_batch($pdo, $stmtUpsertPos, $stmtUpsertAlert, $stmtUpsertTelemetry, $stmtUpsertStationWx, $stmtUpsertHeard, $stmtInsertTrack, $stmtInsertThermal, $stmtThermalAllowed, $stmtTouchPos, $stmtUpsertName, $stmtMetaNames, $stmtUpsertStation, $stmtMeta, $posBatch, $alertBatch, $telemetryBatch, $stationWxBatch, $heardBatch, $trackBatch, $thermalBatch, $touchBatch, $nameBatch, $stationBatch, $stationState, $stationAliases, $stationStatsDirty, $doFinalPrune);
if ($doFinalPrune) {
    prune_proxy_cache(rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache');
    $stmtMetaKey = $pdo->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    $stmtMetaKey->execute([':k' => 'last_prune_ts', ':v' => (string)$nowTs]);
    $lastPruneTs = $nowTs;
    $deletedRows = (int)($finalStats['deleted_rows'] ?? 0);
    if ($deletedRows > 0 && ($nowTs - $lastVacuumTs) >= 21600) {
        try {
            $pdo->exec('PRAGMA incremental_vacuum(500);');
            $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE);');
            $stmtMetaKey->execute([':k' => 'last_vacuum_ts', ':v' => (string)$nowTs]);
            $lastVacuumTs = $nowTs;
        } catch (Throwable $e) {
        }
    }
}

flock($lockFp, LOCK_UN);
fclose($lockFp);
