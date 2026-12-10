<?php
/*
 * Precompute coarse wind-aloft availability grid from recent tracks.
 * Run via cron, e.g. every 5 minutes:
 *   *\/5 * * * * /usr/bin/php /path/to/ogn-sounding-worker.php >/dev/null 2>&1
 *
 * Reads ogn.db read-only and writes an atomic JSON cache file. It does not
 * write to ogn.db and does not run in the collector's APRS ingest path.
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit('CLI only.');
}

require_once __DIR__ . '/ogn-sounding.php';

const SOUNDING_GRID_WINDOW_SEC = 3600;
const SOUNDING_GRID_CELL_DEG = 0.5;
const SOUNDING_GRID_BAND_M = 500;
// 320 groups x the 400-point detail window. This preserves the original grid
// group budget while giving the on-demand endpoint the same point depth it
// computes when the derived cache is unavailable.
const SOUNDING_GRID_MAX_TRACK_ROWS = 128000;
const SOUNDING_GRID_MAX_POINTS_PER_GROUP = 250;
const SOUNDING_GRID_MAX_RUNTIME_SEC = 45;
const SOUNDING_GRID_CACHE_FILE = 'sounding_grid_v1.json';

// Security (Dec 2026): the host ignores .htaccess, so the DB must live
// OUTSIDE the web root — an in-webroot sqlite is publicly downloadable.
// Prefer one level above public_html; fall back to the legacy in-webroot
// file while it still exists so the relocation deploy breaks nothing.
$dbFile = (file_exists(__DIR__ . '/../ogn-live.sqlite') || !file_exists(__DIR__ . '/ogn-live.sqlite'))
  ? __DIR__ . '/../ogn-live.sqlite'
  : __DIR__ . '/ogn-live.sqlite';
$cacheDir = rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache';
$lockFile = rtrim(sys_get_temp_dir(), '/\\') . '/ogn-sounding-worker.lock';

$lockFp = @fopen($lockFile, 'c');
if ($lockFp === false || !@flock($lockFp, LOCK_EX | LOCK_NB)) {
    if (is_resource($lockFp)) fclose($lockFp);
    exit(0);
}

function sounding_grid_cell(float $lat, float $lon, float $cellDeg): array {
    $latIdx = (int)floor($lat / $cellDeg);
    $lonIdx = (int)floor($lon / $cellDeg);
    return [$latIdx, $lonIdx];
}

function sounding_grid_write(string $cacheDir, string $file, array $payload): void {
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0755, true);
    $path = $cacheDir . '/' . $file;
    $tmp = $path . '.' . getmypid() . '.tmp';
    $json = json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) return;
    if (@file_put_contents($tmp, $json, LOCK_EX) !== false) {
        @rename($tmp, $path);
    } else {
        @unlink($tmp);
    }
}

/**
 * Extract climb evidence and complete-turn wind samples from one sorted track.
 * Used twice: the full window feeds the detail cache, the 250-point window
 * feeds the historical availability grid.
 *
 * @return array{turns:array<int,array>,climbs:array<int,array>}
 */
function sounding_worker_analyze_points(array $pts): array {
    usort($pts, fn($a, $b) => $a['ts'] <=> $b['ts']);
    $n = count($pts);
    $turns = [];
    $climbs = [];

    for ($i = 1; $i < $n; $i++) {
        $dt = $pts[$i]['ts'] - $pts[$i - 1]['ts'];
        if ($dt < 2 || $dt > 60) continue;
        if (($pts[$i]['alt'] - $pts[$i - 1]['alt']) / $dt >= 0.5) {
            $climbs[] = [
                'ts' => $pts[$i]['ts'],
                'lat' => $pts[$i]['lat'],
                'lon' => $pts[$i]['lon'],
                'alt' => $pts[$i]['alt'],
            ];
        }
    }

    if ($n < 5) return ['turns' => $turns, 'climbs' => $climbs];

    $turnStart = null; $cumTurn = 0.0; $turnDuration = 0.0; $turnDts = []; $turnSpeeds = []; $prevBearing = null;
    $resetTurn = static function () use (&$turnStart, &$cumTurn, &$turnDuration, &$turnDts, &$turnSpeeds, &$prevBearing): void {
        $turnStart = null;
        $cumTurn = 0.0;
        $turnDuration = 0.0;
        $turnDts = [];
        $turnSpeeds = [];
        $prevBearing = null;
    };

    for ($i = 1; $i < $n; $i++) {
        $p0 = $pts[$i - 1]; $p1 = $pts[$i];
        $dt = $p1['ts'] - $p0['ts'];
        if ($dt < 1 || $dt > SOUNDING_TURN_RELAXED_GAP_SEC) { $resetTurn(); continue; }
        $segSpeedMps = sounding_haversine_km($p0['lat'], $p0['lon'], $p1['lat'], $p1['lon']) * 1000.0 / $dt;
        if ($segSpeedMps > 200.0 / 3.6) { $resetTurn(); continue; }
        $bearing = sounding_bearing_deg($p0['lat'], $p0['lon'], $p1['lat'], $p1['lon']);
        $turnDts[] = $dt; $turnSpeeds[] = $segSpeedMps * 3.6; $turnDuration += $dt;
        if ($turnStart === null) {
            $turnStart = $i - 1;
            $cumTurn = 0.0;
            $prevBearing = $bearing;
            continue;
        }
        $cumTurn += sounding_angle_delta($prevBearing, $bearing);
        $prevBearing = $bearing;
        if (abs($cumTurn) < 300.0) {
            if ($turnDuration > 120.0) $resetTurn();
            continue;
        }
        $window = array_slice($pts, $turnStart, $i - $turnStart + 1);
        $metrics = sounding_turn_metrics($window, $turnDts, $turnSpeeds);
        $tier = null;
        if ($metrics !== null && $metrics['signed_sweep_deg'] * $cumTurn > 0) {
            $tier = sounding_turn_tier($metrics);
        }
        if ($tier === null) {
            if ($turnDuration > 120.0) $resetTurn();
            continue;
        }
        $start = $pts[$turnStart];
        if (($p1['alt'] - $start['alt']) >= -15.0) {
            $dLon = $p1['lon'] - $start['lon'];
            if ($dLon > 180.0) $dLon -= 360.0;
            if ($dLon < -180.0) $dLon += 360.0;
            $dNorth = ($p1['lat'] - $start['lat']) * 111320.0;
            $dEast = $dLon * 111320.0 * cos(deg2rad(($start['lat'] + $p1['lat']) / 2.0));
            $windKmh = hypot($dNorth, $dEast) / $turnDuration * 3.6;
            if ($windKmh <= 110.0) {
                $meanAlt = ($start['alt'] + $p1['alt']) / 2.0;
                $dir = fmod(rad2deg(atan2(-$dEast, -$dNorth)) + 360.0, 360.0);
                $centerLat = ($start['lat'] + $p1['lat']) / 2.0;
                $centerLon = ($start['lon'] + $p1['lon']) / 2.0;
                $detailLon = $centerLon;
                if (abs($start['lon'] - $p1['lon']) > 180.0) {
                    $detailLon += ($start['lon'] > 0.0 ? 180.0 : -180.0);
                    if ($detailLon > 180.0) $detailLon -= 360.0;
                    if ($detailLon < -180.0) $detailLon += 360.0;
                }
                $turns[] = [
                    'ts' => $p1['ts'],
                    'lat' => $centerLat,
                    'lon' => $detailLon,
                    'grid_lon' => $centerLon,
                    'alt_m' => $meanAlt,
                    'dir' => $dir,
                    'spd' => $windKmh,
                    'tier' => $tier,
                ];
            }
        }
        $resetTurn();
    }

    return ['turns' => $turns, 'climbs' => $climbs];
}

$started = microtime(true);
$deadline = $started + SOUNDING_GRID_MAX_RUNTIME_SEC;
$generatedAt = time();
$emptyPayload = [
    'generated_at' => $generatedAt,
    'window_sec' => SOUNDING_GRID_WINDOW_SEC,
    'cell_deg' => SOUNDING_GRID_CELL_DEG,
    'band_m' => SOUNDING_GRID_BAND_M,
    'cells' => [],
];
$emptyDetail = [
    'generated_at' => $generatedAt,
    'window_sec' => SOUNDING_GRID_WINDOW_SEC,
    'version' => SOUNDING_DETAIL_CACHE_VERSION,
    'groups' => [],
];

if (!is_file($dbFile)) {
    sounding_grid_write($cacheDir, SOUNDING_GRID_CACHE_FILE, $emptyPayload);
    sounding_detail_cache_write($cacheDir, $emptyDetail);
    flock($lockFp, LOCK_UN);
    fclose($lockFp);
    exit(0);
}

try {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $pdo->exec('PRAGMA query_only=ON;');
    $pdo->exec('PRAGMA busy_timeout=5000;');

    $cutoff = time() - SOUNDING_GRID_WINDOW_SEC;

    // Resolve eligibility from aircraft/DDB before touching tracks. This keeps
    // non-glider and non-relevant traffic out of the large track scan, while
    // still including every OGN/FLR/FNT alias of an eligible device group.
    $aircraftStmt = $pdo->prepare("\n        SELECT a.id,\n               COALESCE(a.ddb_id, '') AS ddb_id,\n               COALESCE(a.raw, '') AS aircraft_raw,\n               COALESCE(d.aircraft_type, '') AS ddb_type,\n               a.timestamp\n        FROM aircraft a\n        LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id\n        WHERE a.timestamp >= :cutoff\n    ");
    $aircraftStmt->execute([':cutoff' => $cutoff]);
    $typeInfo = [];
    while ($row = $aircraftStmt->fetch(PDO::FETCH_ASSOC)) {
        $storedId = (string)$row['id'];
        $typeInfo[$storedId] = [
            'raw' => (string)$row['aircraft_raw'],
            'ddb' => (string)$row['ddb_type'],
            'group' => device_group_key((string)$row['ddb_id'], (string)$row['aircraft_raw'], $storedId),
            'ts' => (int)$row['timestamp'],
        ];
    }

    $eligibleGroups = [];
    foreach ($typeInfo as $info) {
        $type = sounding_aircraft_type($info['raw'], $info['ddb']);
        if (sounding_type_allowed($type)) $eligibleGroups[$info['group']] = true;
    }

    $soundingIds = [];
    foreach ($typeInfo as $id => $info) {
        $gk = $info['group'] ?? ('id:' . $id);
        if (!isset($eligibleGroups[$gk])) continue;
        $soundingIds[$id] = (int)$info['ts'];
    }
    arsort($soundingIds, SORT_NUMERIC);
    $soundingIds = array_slice(array_keys($soundingIds), 0, SOUNDING_MAX_CANDIDATES);

    $byGroup = [];
    $gridByGroup = [];
    $detailGroups = [];
    $perGroupCounts = [];
    $collectedRows = 0;
    foreach (array_chunk($soundingIds, 400) as $idChunk) {
        if ($collectedRows >= SOUNDING_GRID_MAX_TRACK_ROWS || microtime(true) > $deadline) break;
        $names = []; $params = [':cutoff' => $cutoff];
        foreach ($idChunk as $i => $id) { $n = ':pid' . $i; $names[] = $n; $params[$n] = $id; }
        $pointStmt = $pdo->prepare("\n            SELECT t.id, t.ts, t.lat, t.lon, t.alt\n            FROM tracks t\n            WHERE t.id IN (" . implode(',', $names) . ")\n              AND t.ts >= :cutoff\n              AND t.alt IS NOT NULL\n            ORDER BY t.id, t.ts DESC\n        ");
        $pointStmt->execute($params);
        while ($row = $pointStmt->fetch(PDO::FETCH_ASSOC)) {
            if ($collectedRows >= SOUNDING_GRID_MAX_TRACK_ROWS || microtime(true) > $deadline) break 2;
            $id = (string)$row['id'];
            $gk = $typeInfo[$id]['group'] ?? ('id:' . $id);
            $count = $perGroupCounts[$gk] ?? 0;
            if ($count >= SOUNDING_DETAIL_MAX_POINTS_PER_GROUP) continue;
            if (!isset($byGroup[$gk])) $byGroup[$gk] = [];
            $point = [
                'ts' => (int)$row['ts'],
                'lat' => (float)$row['lat'],
                'lon' => (float)$row['lon'],
                'alt' => (float)$row['alt'],
            ];
            $byGroup[$gk][] = $point;
            // The grid historically used the first 250 query-order fixes per
            // group, not simply the newest 250 after sorting. Keep that exact
            // prefix so the precomputed grid does not drift.
            if ($count < SOUNDING_GRID_MAX_POINTS_PER_GROUP) $gridByGroup[$gk][] = $point;
            $perGroupCounts[$gk] = $count + 1;
            $collectedRows++;
        }
    }

    // Flymaster-only pilots have no DDB row, so the OGN eligibility filter
    // above never sees them. Merge their 1 Hz fixes as type-7 groups from the
    // feeder's own DB (read-only). Vehicles are excluded via pilot_list icons.
    $fmPath = dirname($dbFile) . '/ogn-flymaster.sqlite';
    if (is_file($fmPath) && $collectedRows < SOUNDING_GRID_MAX_TRACK_ROWS && microtime(true) < $deadline) {
        try {
            $fm = new PDO('sqlite:' . $fmPath, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
            $fm->exec('PRAGMA query_only=ON;');
            $fm->exec('PRAGMA busy_timeout=5000;');
            $vehicles = [];
            if ($fm->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flymaster_names'")->fetchColumn()) {
                $fmCols = $fm->query('PRAGMA table_info(flymaster_names)')->fetchAll(PDO::FETCH_COLUMN, 1);
                if (in_array('icon', $fmCols, true)) {
                    foreach ($fm->query("SELECT sn FROM flymaster_names WHERE lower(COALESCE(icon,'')) LIKE '%fourbyfour%'") as $vr) {
                        $vehicles[strtolower((string)$vr['sn'])] = true;
                    }
                }
            }
            if ($fm->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flymaster_tracks'")->fetchColumn()) {
                $fq = $fm->prepare('SELECT address,lat,lon,alt,ts_ms FROM flymaster_tracks
                    WHERE ts_ms >= :cut AND alt IS NOT NULL
                    ORDER BY address, ts_ms ASC LIMIT 40000');
                $fq->bindValue(':cut', $cutoff * 1000, PDO::PARAM_INT);
                $fq->execute();
                while ($fr = $fq->fetch(PDO::FETCH_ASSOC)) {
                    if ($collectedRows >= SOUNDING_GRID_MAX_TRACK_ROWS || microtime(true) > $deadline) break;
                    $addr = strtolower((string)$fr['address']);
                    if (!preg_match('/_(\d+)X$/i', $addr, $sm) || isset($vehicles[$sm[1]])) continue;
                    $gk = 'flymaster:' . $addr;
                    $count = $perGroupCounts[$gk] ?? 0;
                    if ($count >= SOUNDING_DETAIL_MAX_POINTS_PER_GROUP) continue;
                    $point = [
                        'ts'  => (int)intdiv((int)$fr['ts_ms'], 1000),
                        'lat' => (float)$fr['lat'], 'lon' => (float)$fr['lon'], 'alt' => (float)$fr['alt'],
                    ];
                    $byGroup[$gk][] = $point;
                    if ($count < SOUNDING_GRID_MAX_POINTS_PER_GROUP) $gridByGroup[$gk][] = $point;
                    $perGroupCounts[$gk] = $count + 1;
                    $collectedRows++;
                }
            }
            $fm = null;
        } catch (Throwable $e) {}
    }

    $cells = []; // key => band => samples
    foreach ($byGroup as $gk => $pts) {
        if (microtime(true) > $deadline) break;
        $pts = array_reverse($pts);
        usort($pts, fn($a, $b) => $a['ts'] <=> $b['ts']);

        // Full window feeds the endpoint cache; the historical grid keeps its
        // original 250-point budget.
        $detail = sounding_worker_analyze_points($pts);
        $detailGroups[$gk] = [
            'turns' => $detail['turns'],
            'climbs' => $detail['climbs'],
        ];

        $gridTurns = sounding_worker_analyze_points($gridByGroup[$gk] ?? [])['turns'];
        foreach ($gridTurns as $sample) {
            $meanAlt = $sample['alt_m'];
            $band = (int)(floor($meanAlt / SOUNDING_GRID_BAND_M) * SOUNDING_GRID_BAND_M);
            $centerLat = $sample['lat'];
            $centerLon = $sample['grid_lon'];
            [$latIdx, $lonIdx] = sounding_grid_cell($centerLat, $centerLon, SOUNDING_GRID_CELL_DEG);
            $cellKey = $latIdx . ':' . $lonIdx;
            if (!isset($cells[$cellKey])) $cells[$cellKey] = ['lat_idx' => $latIdx, 'lon_idx' => $lonIdx, 'bands' => []];
            if (!isset($cells[$cellKey]['bands'][$band])) $cells[$cellKey]['bands'][$band] = [];
            $cells[$cellKey]['bands'][$band][] = [
                'dir' => $sample['dir'],
                'spd' => $sample['spd'],
                'id' => $gk,
                'tier' => $sample['tier'],
            ];
        }
    }

    $outCells = [];
    foreach ($cells as $cell) {
        if (microtime(true) > $deadline) break;
        $bandsOut = [];
        foreach ($cell['bands'] as $band => $samples) {
            $layers = sounding_aggregate_turn_samples([$band => $samples]);
            if (!$layers) continue;
            $layer = $layers[0];
            $bandsOut[] = [
                'alt_m' => $layer['alt_m'],
                'dir_deg' => $layer['dir_deg'],
                'spd_kmh' => $layer['spd_kmh'],
                'samples' => $layer['samples'],
                'aircraft' => $layer['aircraft'],
                'confidence' => $layer['confidence'] ?? 'normal',
            ];
        }
        if (!$bandsOut) continue;
        usort($bandsOut, fn($a, $b) => $b['alt_m'] <=> $a['alt_m']);
        $latIdx = (int)$cell['lat_idx'];
        $lonIdx = (int)$cell['lon_idx'];
        $outCells[] = [
            'south' => round($latIdx * SOUNDING_GRID_CELL_DEG, 6),
            'west' => round($lonIdx * SOUNDING_GRID_CELL_DEG, 6),
            'north' => round(($latIdx + 1) * SOUNDING_GRID_CELL_DEG, 6),
            'east' => round(($lonIdx + 1) * SOUNDING_GRID_CELL_DEG, 6),
            'bands' => $bandsOut,
        ];
    }

    $elapsedMs = (int)round((microtime(true) - $started) * 1000);
    sounding_grid_write($cacheDir, SOUNDING_GRID_CACHE_FILE, [
        'generated_at' => $generatedAt,
        'window_sec' => SOUNDING_GRID_WINDOW_SEC,
        'cell_deg' => SOUNDING_GRID_CELL_DEG,
        'band_m' => SOUNDING_GRID_BAND_M,
        'cells' => $outCells,
        'elapsed_ms' => $elapsedMs,
    ]);
    sounding_detail_cache_write($cacheDir, [
        'generated_at' => $generatedAt,
        'window_sec' => SOUNDING_GRID_WINDOW_SEC,
        'version' => SOUNDING_DETAIL_CACHE_VERSION,
        'groups' => $detailGroups,
        'elapsed_ms' => $elapsedMs,
    ]);
} catch (Throwable $e) {
    error_log('ogn-sounding-worker error: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
}

flock($lockFp, LOCK_UN);
fclose($lockFp);
