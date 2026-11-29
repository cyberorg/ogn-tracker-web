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
const SOUNDING_GRID_MAX_TRACK_ROWS = 80000;
const SOUNDING_GRID_MAX_POINTS_PER_GROUP = 250;
const SOUNDING_GRID_MAX_RUNTIME_SEC = 45;
const SOUNDING_GRID_CACHE_FILE = 'sounding_grid_v1.json';

$dbFile = __DIR__ . '/ogn-live.sqlite';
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

$started = microtime(true);
$deadline = $started + SOUNDING_GRID_MAX_RUNTIME_SEC;
$emptyPayload = [
    'generated_at' => time(),
    'window_sec' => SOUNDING_GRID_WINDOW_SEC,
    'cell_deg' => SOUNDING_GRID_CELL_DEG,
    'band_m' => SOUNDING_GRID_BAND_M,
    'cells' => [],
];

if (!is_file($dbFile)) {
    sounding_grid_write($cacheDir, SOUNDING_GRID_CACHE_FILE, $emptyPayload);
    flock($lockFp, LOCK_UN);
    fclose($lockFp);
    exit(0);
}

try {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $pdo->exec('PRAGMA query_only=ON;');
    $pdo->exec('PRAGMA busy_timeout=5000;');

    $cutoff = time() - SOUNDING_GRID_WINDOW_SEC;
    $idStmt = $pdo->prepare("\n        SELECT t.id\n        FROM tracks t\n        WHERE t.ts >= :cutoff\n          AND t.alt IS NOT NULL\n        GROUP BY t.id\n        ORDER BY MAX(t.ts) DESC\n        LIMIT " . SOUNDING_MAX_CANDIDATES . "\n    ");
    $idStmt->execute([':cutoff' => $cutoff]);
    $candidateIds = [];
    while (($id = $idStmt->fetchColumn()) !== false) $candidateIds[] = (string)$id;

    $typeInfo = [];
    foreach (array_chunk($candidateIds, 400) as $idChunk) {
        $names = []; $typeParams = [];
        foreach ($idChunk as $i => $id) { $n = ':tid' . $i; $names[] = $n; $typeParams[$n] = $id; }
        $typeStmt = $pdo->prepare("\n            SELECT a.id, COALESCE(a.ddb_id,'') AS ddb_id, COALESCE(a.raw,'') AS aircraft_raw, COALESCE(d.aircraft_type,'') AS ddb_type\n            FROM aircraft a LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id\n            WHERE a.id IN (" . implode(',', $names) . ")\n        ");
        $typeStmt->execute($typeParams);
        while ($row = $typeStmt->fetch(PDO::FETCH_ASSOC)) {
            $storedId = (string)$row['id'];
            $typeInfo[$storedId] = [
                'raw' => (string)$row['aircraft_raw'],
                'ddb' => (string)$row['ddb_type'],
                'group' => device_group_key((string)$row['ddb_id'], (string)$row['aircraft_raw'], $storedId),
            ];
        }
    }

    $soundingIds = [];
    $groupInfo = [];
    foreach ($typeInfo as $id => $info) {
        $type = sounding_aircraft_type($info['raw'], $info['ddb']);
        if (!sounding_type_allowed($type)) continue;
        $soundingIds[] = (string)$id;
        $gk = $info['group'] ?? ('id:' . $id);
        if (!isset($groupInfo[$gk])) $groupInfo[$gk] = ['raw' => $info['raw'], 'ddb' => $info['ddb']];
    }

    $byGroup = [];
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
            if ($count >= SOUNDING_GRID_MAX_POINTS_PER_GROUP) continue;
            if (!isset($byGroup[$gk])) $byGroup[$gk] = [];
            $byGroup[$gk][] = [
                'ts' => (int)$row['ts'],
                'lat' => (float)$row['lat'],
                'lon' => (float)$row['lon'],
                'alt' => (float)$row['alt'],
            ];
            $perGroupCounts[$gk] = $count + 1;
            $collectedRows++;
        }
    }

    $cells = []; // key => band => samples
    foreach ($byGroup as $gk => $pts) {
        if (microtime(true) > $deadline) break;
        $pts = array_reverse($pts);
        usort($pts, fn($a, $b) => $a['ts'] <=> $b['ts']);
        $n = count($pts);
        if ($n < 5) continue;

        $turnStart = null; $cumTurn = 0.0; $turnDuration = 0.0; $turnDts = []; $turnSpeeds = []; $prevBearing = null;
        $resetTurn = static function () use (&$turnStart, &$cumTurn, &$turnDuration, &$turnDts, &$turnSpeeds, &$prevBearing): void {
            $turnStart = null; $cumTurn = 0.0; $turnDuration = 0.0; $turnDts = []; $turnSpeeds = []; $prevBearing = null;
        };
        for ($i = 1; $i < $n; $i++) {
            $p0 = $pts[$i - 1]; $p1 = $pts[$i];
            $dt = $p1['ts'] - $p0['ts'];
            if ($dt < 1 || $dt > SOUNDING_TURN_RELAXED_GAP_SEC) { $resetTurn(); continue; }
            $segSpeedMps = sounding_haversine_km($p0['lat'], $p0['lon'], $p1['lat'], $p1['lon']) * 1000.0 / $dt;
            if ($segSpeedMps > 200.0 / 3.6) { $resetTurn(); continue; }
            $bearing = sounding_bearing_deg($p0['lat'], $p0['lon'], $p1['lat'], $p1['lon']);
            $turnDts[] = $dt; $turnSpeeds[] = $segSpeedMps * 3.6; $turnDuration += $dt;
            if ($turnStart === null) { $turnStart = $i - 1; $cumTurn = 0.0; $prevBearing = $bearing; continue; }
            $cumTurn += sounding_angle_delta($prevBearing, $bearing);
            $prevBearing = $bearing;
            if (abs($cumTurn) < 300.0) { if ($turnDuration > 120.0) $resetTurn(); continue; }
            $window = array_slice($pts, $turnStart, $i - $turnStart + 1);
            $metrics = sounding_turn_metrics($window, $turnDts, $turnSpeeds);
            $tier = null;
            if ($metrics !== null && $metrics['signed_sweep_deg'] * $cumTurn > 0) $tier = sounding_turn_tier($metrics);
            if ($tier === null) { if ($turnDuration > 120.0) $resetTurn(); continue; }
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
                    $band = (int)(floor($meanAlt / SOUNDING_GRID_BAND_M) * SOUNDING_GRID_BAND_M);
                    $dir = fmod(rad2deg(atan2(-$dEast, -$dNorth)) + 360.0, 360.0);
                    $centerLat = ($start['lat'] + $p1['lat']) / 2.0;
                    $centerLon = ($start['lon'] + $p1['lon']) / 2.0;
                    [$latIdx, $lonIdx] = sounding_grid_cell($centerLat, $centerLon, SOUNDING_GRID_CELL_DEG);
                    $cellKey = $latIdx . ':' . $lonIdx;
                    if (!isset($cells[$cellKey])) $cells[$cellKey] = ['lat_idx' => $latIdx, 'lon_idx' => $lonIdx, 'bands' => []];
                    if (!isset($cells[$cellKey]['bands'][$band])) $cells[$cellKey]['bands'][$band] = [];
                    $cells[$cellKey]['bands'][$band][] = ['dir' => $dir, 'spd' => $windKmh, 'id' => $gk, 'tier' => $tier];
                }
            }
            $resetTurn();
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

    sounding_grid_write($cacheDir, SOUNDING_GRID_CACHE_FILE, [
        'generated_at' => time(),
        'window_sec' => SOUNDING_GRID_WINDOW_SEC,
        'cell_deg' => SOUNDING_GRID_CELL_DEG,
        'band_m' => SOUNDING_GRID_BAND_M,
        'cells' => $outCells,
        'elapsed_ms' => (int)round((microtime(true) - $started) * 1000),
    ]);
} catch (Throwable $e) {
    error_log('ogn-sounding-worker error: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
}

flock($lockFp, LOCK_UN);
fclose($lockFp);
