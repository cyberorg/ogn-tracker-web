<?php
/*
 * OGN Viewport, Track, Thermal & Replay API (SQLite + local DDB + Gzip + Cache)
 *   Live viewport: ogn-proxy.php?live=1&north=...&south=...&east=...&west=...&window=<sec>&meta=<0|1>
 *   Last known:    ogn-proxy.php?info=1&id=<aircraft_id> (24-hour last-known position for shared links)
 *   Track:         ogn-proxy.php?track=1&id=<aircraft_id>&window=<sec> (or &since=<unix_ts>, &full=1)
 *   Thermals:      ogn-proxy.php?thermals=1&north=...&south=...&east=...&west=...
 *   Replay:        ogn-proxy.php?replay=1&ts=<unix_ts>&north=...&south=...&east=...&west=...
 */
declare(strict_types=1);

const THERMAL_CACHE_TTL = 600;
const SOUNDING_CACHE_TTL = 300;
const SOUNDING_MAX_CANDIDATES = 4000;
const SOUNDING_MAX_TRACK_ROWS = 24000;
const SOUNDING_MAX_POINTS_PER_AC = 400;
const SOUNDING_TURN_RELAXED_GAP_SEC = 10;
const SOUNDING_TURN_STRICT_GAP_SEC = 6;
const SOUNDING_TURN_MIN_RADIUS_M = 25.0;
const SOUNDING_TURN_MAX_RADIUS_M = 150.0;
const SOUNDING_TURN_MIN_RATE_DPS = 6.0;
const SOUNDING_TURN_MAX_RATE_DPS = 30.0;
const SOUNDING_TURN_MAX_RADIAL_RESIDUAL = 0.30;
const STALE_CACHE_MAX_AGE = 300;

if (!ob_start('ob_gzhandler')) {
    ob_start();
}

header('Content-Type: application/json; charset=utf-8');

$dbFile   = __DIR__ . '/ogn-live.sqlite';
$cacheDir = rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache';

function cache_get(string $cacheDir, string $key, int $ttl): ?string {
    $file = $cacheDir . '/' . $key . '.json';
    if (is_file($file) && (time() - (int)@filemtime($file)) < $ttl) {
        $data = @file_get_contents($file);
        if ($data !== false) return $data;
    }
    return null;
}

function cache_set(string $cacheDir, string $key, string $payload): void {
    if (!is_dir($cacheDir)) {
        @mkdir($cacheDir, 0755, true);
    }
    $file = $cacheDir . '/' . $key . '.json';
    $tmp  = $file . '.' . getmypid() . '.tmp';
    if (@file_put_contents($tmp, $payload, LOCK_EX) !== false) {
        @rename($tmp, $file);
    }
    // Expired cache files are pruned by the collector's hourly maintenance
    // (prune_proxy_cache()); do not scan the directory on viewer requests.
}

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

/**
 * Stable 24-bit identity for an OGN/FLARM/FANET packet. The prefix changes
 * between OGN, FLR and FNT relays, but the trailing hex is the same device.
 * Returns '' when the packet has no usable APRS id field.
 */
function packet_hex_id(string $raw): string {
    if (!preg_match('/\bid[0-9a-fA-F]{2}([0-9a-fA-F]{6,8})\b/i', $raw, $m)) return '';
    return strtolower(substr($m[1], -6));
}

/**
 * Canonical device key for one stored aircraft ID. OGN/FLR/FNT share the same
 * 24-bit device hex, so the relay prefix in the callsign is deliberately
 * ignored. Rows without a usable hex keep their own lowercase ID and are never
 * merged with unrelated aircraft.
 */
function device_group_key(string $ddbId, string $raw, string $fallbackId): string {
    $hex = strtolower(trim($ddbId));
    if ($hex === '') $hex = packet_hex_id($raw);
    return $hex !== '' ? 'hex:' . $hex : 'id:' . strtolower($fallbackId);
}

function track_point_distance_m(array $a, array $b): float {
    return sounding_haversine_km((float)$a['lat'], (float)$a['lon'], (float)$b['lat'], (float)$b['lon']) * 1000.0;
}

/**
 * Alias merging can produce two rows at the same second when OGN/FLR/FNT
 * prefixes disagree, and one relay can occasionally report an isolated bad
 * fix. Keep one point per timestamp, preferring the fix that fits the
 * surrounding track, then drop short position/altitude excursions whose
 * neighbours agree with each other. Two aliases can also alternate their
 * altitude readings (e.g. a 150 m FLR/FNT disagreement), so the altitude
 * guard covers runs of one or two fixes, not only a single sample. Without
 * this, a one-second 1 km detour or a sawtooth altitude trace is drawn as a
 * long straight spike in both 2D and 3D.
 *
 * @param array<int,array{id:string,lat:float,lon:float,alt:?float,ts:int}> $rows
 * @return array<int,array{id:string,lat:float,lon:float,alt:?float,ts:int}>
 */
function clean_merged_track_rows(array $rows, string $preferredId): array {
    if (count($rows) < 2) return $rows;
    usort($rows, static function (array $a, array $b) use ($preferredId): int {
        if ($a['ts'] !== $b['ts']) return $a['ts'] <=> $b['ts'];
        $aPref = $a['id'] === $preferredId ? 0 : 1;
        $bPref = $b['id'] === $preferredId ? 0 : 1;
        return $aPref <=> $bPref ?: strcmp($a['id'], $b['id']);
    });

    $groups = [];
    foreach ($rows as $row) $groups[(int)$row['ts']][] = $row;
    ksort($groups);
    $timestamps = array_keys($groups);
    $count = count($timestamps);

    $representatives = [];
    foreach ($timestamps as $i => $ts) {
        $group = $groups[$ts];
        if (count($group) === 1) {
            $representatives[] = $group[0];
            continue;
        }
        $ref = $i > 0 ? $representatives[$i - 1] : null;
        if ($i < $count - 1) {
            $next = $groups[$timestamps[$i + 1]];
            $nlat = 0.0;
            $nlon = 0.0;
            foreach ($next as $row) { $nlat += (float)$row['lat']; $nlon += (float)$row['lon']; }
            $nlat /= count($next);
            $nlon /= count($next);
            if ($ref !== null) {
                $ref = ['lat' => ((float)$ref['lat'] + $nlat) / 2.0, 'lon' => ((float)$ref['lon'] + $nlon) / 2.0];
            } else {
                $ref = ['lat' => $nlat, 'lon' => $nlon];
            }
        }
        $best = $group[0];
        $bestDist = $ref === null ? INF : track_point_distance_m($best, $ref);
        foreach ($group as $row) {
            $d = $ref === null ? 0.0 : track_point_distance_m($row, $ref);
            if ($d + 1e-9 < $bestDist) { $best = $row; $bestDist = $d; }
        }
        $representatives[] = $best;
    }

    $out = [];
    $i = 0;
    while ($i < $count) {
        $row = $representatives[$i];
        if ($i === 0 || $i === $count - 1) { $out[] = $row; $i++; continue; }
        $prev = $out[count($out) - 1];
        $drop = 0;
        for ($len = 1; $len <= 2 && $i + $len < $count; $len++) {
            $next = $representatives[$i + $len];
            $dtAround = (int)$next['ts'] - (int)$prev['ts'];
            $dAround = track_point_distance_m($prev, $next);
            if ($dtAround <= 0 || $dtAround > 240 || $dAround > 300.0) continue;

            // A single isolated position excursion: the neighbours are close
            // to each other while this fix is far from both.
            if ($len === 1) {
                $dPrev = track_point_distance_m($prev, $row);
                $dNext = track_point_distance_m($row, $next);
                if ($dPrev >= 300.0 && $dNext >= 300.0
                    && $dPrev >= 4.0 * $dAround && $dNext >= 4.0 * $dAround) {
                    $drop = 1;
                    break;
                }
            }

            // Alternating aliases can disagree by ~150 m for one or two fixes
            // while position stays smooth. Drop the run if every point in it
            // leaves the agreed altitude in the same direction.
            if ($prev['alt'] === null || $next['alt'] === null) continue;
            $run = array_slice($representatives, $i, $len);
            $runAlts = array_column($run, 'alt');
            if (in_array(null, $runAlts, true)) continue;
            $baseAlt = (float)$prev['alt'];
            $altAround = abs((float)$next['alt'] - $baseAlt);
            if ($altAround > 100.0) continue;
            $runSide = ((float)$runAlts[0] > $baseAlt) ? 1 : -1;
            $sameSide = true;
            foreach ($runAlts as $alt) {
                if (((float)$alt > $baseAlt ? 1 : -1) !== $runSide
                    || abs((float)$alt - $baseAlt) < 120.0) {
                    $sameSide = false;
                    break;
                }
            }
            if ($sameSide) { $drop = $len; break; }
        }
        if ($drop > 0) { $i += $drop; continue; }
        $out[] = $row;
        $i++;
    }
    return $out;
}

/**
 * All stored aircraft IDs belonging to the same device as $id. Used by replay
 * follow filtering so a followed OGN alias also sees FLR/FNT history.
 *
 * @return string[] lowercase IDs, always including $id first
 */
function alias_ids_for_device(PDO $pdo, string $id): array {
    $id = strtolower(trim($id));
    if ($id === '') return [];
    $ids = [$id];
    $stmt = $pdo->prepare('SELECT ddb_id, raw FROM aircraft WHERE id = :id LIMIT 1');
    $stmt->execute([':id' => $id]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$row) return $ids;
    $hex = strtolower(trim((string)($row['ddb_id'] ?? '')));
    if ($hex === '') $hex = packet_hex_id((string)($row['raw'] ?? ''));
    if ($hex === '') return $ids;
    $aliasStmt = $pdo->prepare('SELECT DISTINCT id FROM aircraft WHERE ddb_id = :hex');
    $aliasStmt->execute([':hex' => $hex]);
    while (($alias = $aliasStmt->fetchColumn()) !== false) {
        $alias = strtolower((string)$alias);
        if ($alias !== '' && !in_array($alias, $ids, true)) $ids[] = $alias;
    }
    return $ids;
}

/**
 * Newest aircraft packet per device group for a set of stored IDs. Alerts can
 * be raised by one relay while a different relay of the same hex is the one
 * still sending packets, so alert display needs the whole device's latest row.
 *
 * @return array<string,array> keyed by device_group_key()
 */
function latest_aircraft_by_group(PDO $pdo, array $ids): array {
    $ids = array_values(array_unique(array_filter(array_map(
        static fn($id): string => strtolower(trim((string)$id)),
        $ids
    ))));
    if ($ids === []) return [];

    $select = "
        SELECT a.id, a.ddb_id, a.raw, a.lat, a.lon, a.timestamp, a.is_emergency,
               COALESCE(n.name, pn.name) AS name, d.callsign, d.registration
        FROM aircraft a
        LEFT JOIN names n ON a.id = n.id
        LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
        LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
    ";
    $latest = [];
    $ddbIds = [];
    $collect = static function (PDOStatement $stmt) use (&$latest, &$ddbIds): void {
        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $key = device_group_key(
                (string)($row['ddb_id'] ?? ''),
                (string)($row['raw'] ?? ''),
                (string)$row['id']
            );
            if (!isset($latest[$key]) || (int)$row['timestamp'] > (int)$latest[$key]['timestamp']) {
                $latest[$key] = $row;
            }
            $ddbId = strtolower(trim((string)($row['ddb_id'] ?? '')));
            if ($ddbId !== '') $ddbIds[$ddbId] = true;
        }
    };

    foreach (array_chunk($ids, 400) as $chunk) {
        $names = [];
        $params = [];
        foreach ($chunk as $i => $id) {
            $name = ':aid' . $i;
            $names[] = $name;
            $params[$name] = $id;
        }
        $stmt = $pdo->prepare($select . ' WHERE a.id IN (' . implode(',', $names) . ') ORDER BY a.timestamp DESC');
        $stmt->execute($params);
        $collect($stmt);
    }
    if ($ddbIds === []) return $latest;

    foreach (array_chunk(array_keys($ddbIds), 400) as $chunk) {
        $names = [];
        $params = [];
        foreach ($chunk as $i => $ddbId) {
            $name = ':did' . $i;
            $names[] = $name;
            $params[$name] = $ddbId;
        }
        $stmt = $pdo->prepare($select . ' WHERE a.ddb_id IN (' . implode(',', $names) . ') ORDER BY a.timestamp DESC');
        $stmt->execute($params);
        $collect($stmt);
    }
    return $latest;
}

function open_db(string $dbFile): PDO {
    $pdo = new PDO('sqlite:' . $dbFile, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);
    $pdo->exec('PRAGMA query_only=ON;');
    $pdo->exec('PRAGMA busy_timeout=10000;');
    return $pdo;
}

function normalize_lon_value(float $lon): float {
    $lon = fmod($lon, 360.0);
    if ($lon < -180.0) $lon += 360.0;
    if ($lon > 180.0) $lon -= 360.0;
    return $lon;
}

function parse_bounds(): ?array {
    $north = filter_input(INPUT_GET, 'north', FILTER_VALIDATE_FLOAT);
    $south = filter_input(INPUT_GET, 'south', FILTER_VALIDATE_FLOAT);
    $east  = filter_input(INPUT_GET, 'east', FILTER_VALIDATE_FLOAT);
    $west  = filter_input(INPUT_GET, 'west', FILTER_VALIDATE_FLOAT);

    if ($north === false || $south === false || $east === false || $west === false ||
        $north === null  || $south === null  || $east === null  || $west === null) {
        return null;
    }

    $south = max(-90.0, min(90.0, floor($south * 10.0) / 10.0));
    $north = max(-90.0, min(90.0, ceil($north * 10.0) / 10.0));
    $wRaw  = floor($west * 10.0) / 10.0;
    $eRaw  = ceil($east * 10.0) / 10.0;
    $fullWorld = (($east - $west) >= 360.0) || (($eRaw - $wRaw) >= 360.0);

    if ($fullWorld) {
        return [$south, $north, -180.0, 180.0, true];
    }

    if ($eRaw < $wRaw) {
        // The client can send either 179.9,-180.0 (a short step east) or
        // -179.5,-180.5 (a short step west across the antimeridian). Pick the
        // shorter world-copy interval before normalizing so a normal viewport
        // is not turned into a near-world span or a wrong-hemisphere sliver.
        $viaEast = ($eRaw + 360.0) - $wRaw;
        $viaWest = $wRaw - $eRaw;
        if ($viaWest < $viaEast) {
            $w = normalize_lon_value($eRaw);
            $e = normalize_lon_value($wRaw);
        } else {
            $w = normalize_lon_value($wRaw);
            $e = normalize_lon_value($eRaw + 360.0);
        }
    } else {
        $w = normalize_lon_value($wRaw);
        $e = normalize_lon_value($eRaw);
    }

    // $w > $e is the existing convention for an antimeridian-crossing viewport.
    return [$south, $north, $w, $e, false];
}

function sounding_haversine_km(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $dLat = deg2rad($lat2 - $lat1);
    $dLon = deg2rad($lon2 - $lon1);
    $a = sin($dLat / 2.0) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLon / 2.0) ** 2;
    return 6371.0 * 2.0 * atan2(sqrt($a), sqrt(1.0 - $a));
}

function sounding_bearing_deg(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $phi1 = deg2rad($lat1);
    $phi2 = deg2rad($lat2);
    $dLon = deg2rad($lon2 - $lon1);
    $y = sin($dLon) * cos($phi2);
    $x = cos($phi1) * sin($phi2) - sin($phi1) * cos($phi2) * cos($dLon);
    return (rad2deg(atan2($y, $x)) + 360.0) % 360.0;
}

function sounding_angle_delta(float $from, float $to): float {
    $delta = ($to - $from + 540.0) % 360.0 - 180.0;
    return $delta;
}

function sounding_median(array $values): ?float {
    $values = array_values(array_filter($values, 'is_numeric'));
    if ($values === []) return null;
    sort($values, SORT_NUMERIC);
    $count = count($values);
    $mid = intdiv($count, 2);
    if ($count % 2 === 1) return (float)$values[$mid];
    return ((float)$values[$mid - 1] + (float)$values[$mid]) / 2.0;
}

/** Solve a small dense linear system with partial pivoting; null when singular. */
function sounding_solve_linear(array $a, array $b): ?array {
    $size = count($b);
    if ($size === 0) return null;
    $rows = [];
    for ($i = 0; $i < $size; $i++) {
        $row = [];
        for ($j = 0; $j < $size; $j++) $row[] = (float)$a[$i][$j];
        $row[] = (float)$b[$i];
        $rows[] = $row;
    }
    for ($col = 0; $col < $size; $col++) {
        $pivot = $col;
        for ($r = $col + 1; $r < $size; $r++) {
            if (abs($rows[$r][$col]) > abs($rows[$pivot][$col])) $pivot = $r;
        }
        if (abs($rows[$pivot][$col]) < 1e-9) return null;
        if ($pivot !== $col) {
            $tmp = $rows[$col];
            $rows[$col] = $rows[$pivot];
            $rows[$pivot] = $tmp;
        }
        $divisor = $rows[$col][$col];
        for ($c = $col; $c <= $size; $c++) $rows[$col][$c] /= $divisor;
        for ($r = 0; $r < $size; $r++) {
            if ($r === $col) continue;
            $factor = $rows[$r][$col];
            if ($factor == 0.0) continue;
            for ($c = $col; $c <= $size; $c++) $rows[$r][$c] -= $factor * $rows[$col][$c];
        }
    }
    return array_map(static fn(array $row): float => (float)$row[$size], $rows);
}

/**
 * Fit a drifting circle to one turn window, in local metres. A full circle in
 * wind is a trochoid on the ground, so the model is centre + circular arc +
 * linear drift. This avoids treating the wind itself as part of the radius.
 */
function sounding_fit_turn(array $pts): ?array {
    $count = count($pts);
    if ($count < 5) return null;
    $lat0 = (float)$pts[0]['lat'];
    $lon0 = (float)$pts[0]['lon'];
    $mPerDegLat = 111320.0;
    $mPerDegLon = 111320.0 * cos(deg2rad($lat0));
    $xy = [];
    $times = [];
    $t0 = (float)$pts[0]['ts'];
    foreach ($pts as $p) {
        $times[] = (float)$p['ts'] - $t0;
        $dLon = (float)$p['lon'] - $lon0;
        if ($dLon > 180.0) $dLon -= 360.0;
        if ($dLon < -180.0) $dLon += 360.0;
        $xy[] = [$dLon * $mPerDegLon, ((float)$p['lat'] - $lat0) * $mPerDegLat];
    }
    $duration = max($times);
    if ($duration <= 0.0) return null;

    // Estimate sweep from consecutive ground-track bearings. The first bearing
    // has no predecessor, so add one average step to avoid undercounting a
    // full circle by one segment.
    $bearingSum = 0.0;
    $bearingSteps = 0;
    $prevBearing = null;
    for ($i = 1; $i < $count; $i++) {
        [$x0, $y0] = $xy[$i - 1];
        [$x1, $y1] = $xy[$i];
        $dx = $x1 - $x0;
        $dy = $y1 - $y0;
        if (hypot($dx, $dy) < 1.0) return null;
        $bearing = rad2deg(atan2($dx, $dy));
        if ($prevBearing !== null) {
            $step = sounding_angle_delta($prevBearing, $bearing);
            if (abs($step) > 150.0) return null;
            $bearingSum += $step;
            $bearingSteps++;
        }
        $prevBearing = $bearing;
    }
    if ($bearingSteps < 2 || abs($bearingSum) < 1.0) return null;
    $estimatedSweep = $bearingSum + $bearingSum / $bearingSteps;
    $rateDegPerSec = $estimatedSweep / $duration;
    if (!is_finite($rateDegPerSec) || abs($rateDegPerSec) < 3.0 || abs($rateDegPerSec) > 45.0) return null;
    $sign = $rateDegPerSec >= 0.0 ? 1.0 : -1.0;
    $omega = deg2rad(abs($rateDegPerSec));

    // For fixed omega the drifting-circle model is linear:
    // position = centre + A*cos + B*sin + drift*t.
    $ata = [[0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 0.0, 0.0]];
    $atx = [0.0, 0.0, 0.0, 0.0];
    $aty = [0.0, 0.0, 0.0, 0.0];
    foreach ($times as $idx => $t) {
        $row = [1.0, cos($omega * $t), sin($omega * $t), $t];
        [$x, $y] = $xy[$idx];
        for ($i = 0; $i < 4; $i++) {
            for ($j = 0; $j < 4; $j++) $ata[$i][$j] += $row[$i] * $row[$j];
            $atx[$i] += $row[$i] * $x;
            $aty[$i] += $row[$i] * $y;
        }
    }
    $xCoeff = sounding_solve_linear($ata, $atx);
    $yCoeff = sounding_solve_linear($ata, $aty);
    if ($xCoeff === null || $yCoeff === null) return null;
    [$ox, $ax, $bx, $vx] = $xCoeff;
    [$oy, $ay, $by, $vy] = $yCoeff;
    $radiusX = hypot($ax, $bx);
    $radiusY = hypot($ay, $by);
    if ($radiusX <= 0.0 || $radiusY <= 0.0) return null;
    if (abs($radiusX - $radiusY) / max($radiusX, $radiusY) > 0.25) return null;
    $radius = ($radiusX + $radiusY) / 2.0;
    $phaseX = rad2deg(atan2(-$bx, $ax));
    $phaseY = rad2deg(atan2($ay, $by));
    if (abs(sounding_angle_delta($phaseX, $phaseY)) > 30.0) return null;

    $residual = 0.0;
    foreach ($times as $idx => $t) {
        $phase = $omega * $t;
        $px = $ox + $ax * cos($phase) + $bx * sin($phase) + $vx * $t;
        $py = $oy + $ay * cos($phase) + $by * sin($phase) + $vy * $t;
        [$x, $y] = $xy[$idx];
        $residual += hypot($x - $px, $y - $py) / $radius;
    }
    $residual /= $count;
    if (!is_finite($residual) || $residual > SOUNDING_TURN_MAX_RADIAL_RESIDUAL) return null;

    // The fitted circular component gives a cleaner sweep than the raw
    // bearings, which a strong wind can inflate by a few degrees.
    $fittedSweep = 0.0;
    $prevCircularAngle = null;
    foreach ($times as $idx => $t) {
        [$x, $y] = $xy[$idx];
        $dx = $x - ($ox + $vx * $t);
        $dy = $y - ($oy + $vy * $t);
        if (hypot($dx, $dy) < 1.0) return null;
        $angle = rad2deg(atan2($dy, $dx));
        if ($prevCircularAngle !== null) {
            $step = sounding_angle_delta($prevCircularAngle, $angle);
            if (abs($step) > 150.0) return null;
            $fittedSweep += $step;
        }
        $prevCircularAngle = $angle;
    }

    return [
        'center_x_m' => $ox,
        'center_y_m' => $oy,
        'radius_m' => $radius,
        'radial_residual' => $residual,
        // Circular angle is CCW from east; OGN bearings are CW from north.
        'sweep_deg' => -$fittedSweep,
        'drift_east_mps' => $vx,
        'drift_north_mps' => $vy,
    ];
}

/** Quality metrics for one candidate turn window. */
function sounding_turn_metrics(array $pts, array $dts, array $speedsKmh): ?array {
    if (count($dts) !== count($pts) - 1 || count($dts) < 2) return null;
    $fit = sounding_fit_turn($pts);
    if ($fit === null) return null;
    $duration = array_sum($dts);
    $medianDt = sounding_median($dts);
    $medianSpeed = sounding_median($speedsKmh);
    if ($duration <= 0.0 || $medianDt === null || $medianDt <= 0.0 || $medianSpeed === null) return null;
    $sweep = abs((float)$fit['sweep_deg']);
    return [
        'sweep_deg' => $sweep,
        'signed_sweep_deg' => (float)$fit['sweep_deg'],
        'radius_m' => (float)$fit['radius_m'],
        'radial_residual' => (float)$fit['radial_residual'],
        'duration_sec' => (float)$duration,
        'points' => count($pts),
        'median_dt_sec' => $medianDt,
        'max_gap_sec' => (float)max($dts),
        'median_speed_kmh' => $medianSpeed,
        'turn_rate_dps' => $sweep / $duration,
    ];
}

/** Strict, relaxed and slow-aircraft turn tiers; all still require a near-full circle. */
function sounding_turn_tier(array $m): ?string {
    if ($m['points'] < 5) return null;
    if ($m['radius_m'] < SOUNDING_TURN_MIN_RADIUS_M || $m['radius_m'] > SOUNDING_TURN_MAX_RADIUS_M) return null;
    if ($m['turn_rate_dps'] < SOUNDING_TURN_MIN_RATE_DPS || $m['turn_rate_dps'] > SOUNDING_TURN_MAX_RATE_DPS) return null;
    if ($m['radial_residual'] > SOUNDING_TURN_MAX_RADIAL_RESIDUAL) return null;

    if ($m['max_gap_sec'] <= SOUNDING_TURN_STRICT_GAP_SEC
        && $m['points'] >= 6
        && $m['sweep_deg'] >= 340.0
        && $m['duration_sec'] >= max(20.0, 5.0 * $m['median_dt_sec'])) {
        return 'strict';
    }
    if ($m['max_gap_sec'] <= SOUNDING_TURN_RELAXED_GAP_SEC
        && $m['points'] >= 5
        && $m['sweep_deg'] >= 330.0
        && $m['duration_sec'] >= max(25.0, 4.0 * $m['median_dt_sec'])) {
        return 'relaxed';
    }
    if ($m['median_speed_kmh'] < 50.0
        && $m['max_gap_sec'] <= SOUNDING_TURN_RELAXED_GAP_SEC
        && $m['points'] >= 6
        && $m['sweep_deg'] >= 320.0
        && $m['duration_sec'] >= 35.0) {
        return 'slow';
    }
    return null;
}

/**
 * Circular median direction: the observed direction with the lowest total
 * angular distance. sounding_angle_delta() intentionally uses PHP's integer
 * modulo, so scores are whole degrees; keep that behaviour exactly rather
 * than substituting a floating-point minimal-arc formula.
 */
function sounding_circular_median_dir(array $dirs): ?float {
    if (!$dirs) return null;
    $observed = [];
    foreach ($dirs as $dir) {
        $observed[] = (float)$dir;
    }
    $bestDir = $observed[0];
    $bestScore = INF;
    foreach ($observed as $candidate) {
        $score = 0.0;
        foreach ($observed as $dir) {
            $score += abs(sounding_angle_delta($candidate, $dir));
        }
        if ($score < $bestScore) {
            $bestScore = $score;
            $bestDir = $candidate;
        }
    }
    return $bestDir;
}

/** Resolved type: packet-derived type first, DDB only when the packet has none. */
function sounding_aircraft_type(string $raw, $ddbType): int {
    if (preg_match('/\bid([0-9a-fA-F]{2})[0-9a-fA-F]{6,8}\b/', $raw, $m)) {
        $parsed = (hexdec($m[1]) >> 2) & 0x0F;
        if ($parsed > 0) return $parsed === 15 ? 7 : $parsed; // FANET ground beacons use type 15 in the packet
    }
    if (preg_match('/[NS][\\\\\/][0-9]{5}\.[0-9]{2}[EW]([_&#r])/', $raw)) return 15;
    $ddb = (int)$ddbType;
    return ($ddb >= 1 && $ddb <= 16) ? $ddb : 0;
}

/** Aircraft types admitted to sounding and thermal analysis. */
function sounding_type_allowed(int $type): bool {
    return $type === 1 || $type === 6 || $type === 7; // glider, hang glider, paraglider
}

/** Bolton convective LCL above ground, in metres. Null for unusable humidity. */
function sounding_lcl_agl(?float $tempC, ?float $humidityPct): ?float {
    if ($tempC === null || $humidityPct === null) return null;
    if ($tempC < -50.0 || $tempC > 55.0 || $humidityPct < 10.0 || $humidityPct > 100.0) return null;
    $t = $tempC;
    $rh = max(1.0, $humidityPct) / 100.0;
    $a = 17.625;
    $b = 243.04;
    $gamma = log($rh) + ($a * $t) / ($b + $t);
    $td = $b * $gamma / ($a - $gamma);
    $tk = $t + 273.15;
    $tdk = $td + 273.15;
    $lclK = 1.0 / (1.0 / ($tdk - 56.0) + log($tk / $tdk) / 800.0) + 56.0;
    // Bolton gives the LCL temperature; convert the temperature deficit to
    // height with the dry adiabatic lapse rate (9.8 K/km).
    $agl = ($tk - $lclK) / 0.0098;
    return is_finite($agl) ? max(0.0, $agl) : null;
}

function sounding_percentile(array $values, float $pct): ?float {
    if (!$values) return null;
    sort($values, SORT_NUMERIC);
    $idx = (int)ceil(count($values) * $pct / 100.0) - 1;
    return $values[max(0, min(count($values) - 1, $idx))];
}

function link_station_alias(array &$aliasGraph, string $a, string $b): void {
    $ka = strtolower(trim($a));
    $kb = strtolower(trim($b));
    if ($ka === '' || $kb === '' || $ka === $kb) return;
    if (!isset($aliasGraph[$ka])) $aliasGraph[$ka] = [];
    if (!isset($aliasGraph[$kb])) $aliasGraph[$kb] = [];
    $aliasGraph[$ka][$kb] = true;
    $aliasGraph[$kb][$ka] = true;
}

function expand_station_alias_set(array $aliasGraph, string $key): array {
    $root = strtolower(trim($key));
    if ($root === '') return [];
    $visited = [$root => true];
    $queue   = [$root];
    while ($queue) {
        $curr = array_shift($queue);
        foreach ($aliasGraph[$curr] ?? [] as $alias => $_) {
            if (!isset($visited[$alias])) {
                $visited[$alias] = true;
                $queue[] = $alias;
            }
        }
    }
    return array_keys($visited);
}

function clean_alert_status($value): string {
    $status = trim((string)$value);
    $colon = strpos($status, ':');
    return $colon === false ? $status : rtrim(substr($status, 0, $colon));
}

function format_packet_status(string $line, string $fallback = 'Normal'): string {
    static $fanetMap = [
        '0' => 'Other',
        '1' => 'Airborne',
        '2' => 'Vehicle',
        '3' => 'Bike',
        '4' => 'Boot',
        '8' => 'Need a ride',
        '9' => 'Landed well',
        'c' => 'Need technical support',
        'd' => 'Need medical help',
        'e' => 'Distress call',
        'f' => 'Distress call automatically',
    ];
    if (preg_match('/\bFNT([17])([0-9a-f])\b/i', $line, $fm)) {
        if ($fm[1] === '1') return 'Airborne';
        $hex = strtolower($fm[2]);
        if (isset($fanetMap[$hex])) return $fanetMap[$hex];
    }
    if (preg_match('/\bsq(7700|7600|7500)\b/i', $line, $sm)) {
        $sqMap = [
            '7700' => 'Squawk 7700 (Emergency)',
            '7600' => 'Squawk 7600 (Radio Failure)',
            '7500' => 'Squawk 7500 (Hijack)',
        ];
        return $sqMap[$sm[1]];
    }
    if (preg_match('/^[^>]+>EMERGENCY[,:]/i', $line)) return 'APRS Emergency';
    $colonPos = strpos($line, ':');
    if ($colonPos !== false) {
        $payload = trim(substr($line, $colonPos + 1));
        if (preg_match('/\b(MAYDAY|SOS|EMERGENCY)\b/i', $payload, $km)) {
            return 'Alert (' . strtoupper($km[1]) . ')';
        }
    }
    return clean_alert_status($fallback);
}

function extract_altitude_from_raw(string $raw): ?float
{
    if (preg_match('/\/A=(-?\d{6})/', $raw, $m)) {
        return round((int)$m[1] * 0.3048, 1);
    }
    return null;
}

/**
 * Collapse several alert rows for one physical device into one display row.
 * Candidates carry the fields produced by the alerts queries. The earliest
 * first_ts and newest alert reason survive; status/position come from the
 * newest last packet of any alias so OGN/FLR/FNT relays cannot create duplicate
 * alerts or hide a later "all clear".
 */
function merge_alert_candidates(array $candidates): array {
    $candidates = array_values($candidates);
    if ($candidates === []) return [];

    // The alert reason/time come from the newest alert event, while the shown
    // position/status come from the newest packet of any alias. Keeping the two
    // winners separate stops an older "all clear" relay from hiding a newer
    // alert reason from another relay of the same device.
    $alertCandidates = $candidates;
    usort($alertCandidates, static function (array $a, array $b): int {
        $cmp = (int)($b['ts'] ?? 0) <=> (int)($a['ts'] ?? 0);
        if ($cmp !== 0) return $cmp;
        return (int)($b['latest_ts'] ?? 0) <=> (int)($a['latest_ts'] ?? 0);
    });
    $alertWinner = $alertCandidates[0];

    $latestCandidates = $candidates;
    usort($latestCandidates, static function (array $a, array $b): int {
        $cmp = (int)($b['latest_ts'] ?? 0) <=> (int)($a['latest_ts'] ?? 0);
        if ($cmp !== 0) return $cmp;
        return (int)($b['ts'] ?? 0) <=> (int)($a['ts'] ?? 0);
    });
    $latestWinner = $latestCandidates[0];

    $firstTs = PHP_INT_MAX;
    foreach ($candidates as $c) {
        $cFirst = (int)($c['first_ts'] ?? 0);
        if ($cFirst <= 0) $cFirst = (int)($c['ts'] ?? 0);
        if ($cFirst > 0 && $cFirst < $firstTs) $firstTs = $cFirst;
    }
    if ($firstTs === PHP_INT_MAX) $firstTs = (int)($alertWinner['ts'] ?? 0);

    $alertTs    = (int)($alertWinner['ts'] ?? 0);
    $alertRaw   = (string)($alertWinner['alert_raw'] ?? $alertWinner['raw'] ?? '');
    $latestRaw  = (string)($latestWinner['latest_raw'] ?? $latestWinner['raw'] ?? $alertRaw);
    $rawForAlt  = (string)($latestWinner['raw'] ?? $latestRaw);
    if ($rawForAlt === '') $rawForAlt = $alertRaw;
    $latestTs   = (int)($latestWinner['latest_ts'] ?? $alertTs);
    $latestEmerg = !empty($latestWinner['latest_emerg']);
    $latestHasAlert = $latestEmerg
        || (bool)preg_match('/\bFNT7[cdef]\b/i', $latestRaw)
        || (bool)preg_match('/\bsq(7700|7600|7500)\b/i', $latestRaw)
        || (bool)preg_match('/\b(MAYDAY|SOS|EMERGENCY)\b/i', $latestRaw);
    $subsequentNormal = ($latestTs > $alertTs) && !$latestHasAlert;
    $stillAlertOnLast = !$subsequentNormal && $latestHasAlert;

    $storedStatus = clean_alert_status((string)($alertWinner['status'] ?? ''));
    $decodedAlertStatus = format_packet_status($alertRaw, $storedStatus !== '' ? $storedStatus : 'Alert');
    if ($decodedAlertStatus !== 'Alert') $storedStatus = clean_alert_status($decodedAlertStatus);
    $lastStatus = $subsequentNormal
        ? format_packet_status($latestRaw, 'Normal packet')
        : format_packet_status($latestRaw, $storedStatus);

    $alt = extract_altitude_from_raw($rawForAlt);
    if ($alt === null) $alt = extract_altitude_from_raw($alertRaw);
    if ($alt === null) $alt = $alertWinner['alt'] ?? $latestWinner['alt'] ?? null;

    $label = extract_ogn_stream_name($rawForAlt);
    if ($label === '') $label = clean_ogn_name((string)($alertWinner['name'] ?? ''));
    if ($label === '') $label = clean_ogn_name((string)($alertWinner['callsign'] ?? ''));
    if ($label === '') $label = clean_ogn_name((string)($alertWinner['registration'] ?? ''));
    if ($label === '') $label = strtoupper((string)($latestWinner['address'] ?? ''));

    $mergedIds = [];
    foreach ($candidates as $c) {
        $addr = strtolower((string)($c['address'] ?? ''));
        if ($addr !== '' && !in_array($addr, $mergedIds, true)) $mergedIds[] = $addr;
    }

    return [
        'address'        => (string)($latestWinner['address'] ?? ''),
        'name'           => $label,
        'status'         => $storedStatus,
        'last_status'    => $lastStatus,
        'lat'            => $latestWinner['lat'] ?? null,
        'lon'            => $latestWinner['lon'] ?? null,
        'alt'            => $alt,
        'raw'            => $rawForAlt,
        'ts'             => $alertTs,
        'first_ts'       => $firstTs,
        'latest_ts'      => $latestTs > 0 ? $latestTs : $alertTs,
        'normal_after'   => $subsequentNormal,
        'alert_still_on' => $stillAlertOnLast,
        'merged_ids'     => $mergedIds,
    ];
}

// --- 1. Last-known aircraft info (for shared links) ---
if (isset($_GET['info']) && $_GET['info'] === '1') {
    $id = strtolower(trim((string)($_GET['id'] ?? '')));
    if ($id === '' || !preg_match('/^[a-z0-9_-]{1,20}$/', $id)) {
        http_response_code(400);
        header('Cache-Control: no-store');
        echo json_encode(['id' => $id, 'found' => false, 'error' => 'Invalid aircraft id']);
        exit;
    }

    header('Cache-Control: public, max-age=5');
    $cacheKey = 'info_' . md5($id);
    if (($cached = cache_get($cacheDir, $cacheKey, 5)) !== null) {
        echo $cached;
        exit;
    }

    if (!is_file($dbFile)) {
        echo json_encode(['id' => $id, 'found' => false]);
        exit;
    }

    try {
        $pdo = open_db($dbFile);
        $stmt = $pdo->prepare('
            SELECT a.id, a.ddb_id, a.raw, a.timestamp, a.lat, a.lon,
                   COALESCE(n.name, pn.name) AS name,
                   d.callsign, d.registration, d.model, d.aircraft_type
            FROM aircraft a
            LEFT JOIN names n ON a.id = n.id
            LEFT JOIN names pn ON a.ddb_id != \'\' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != \'\' AND a.ddb_id = d.id
            WHERE a.id = :id AND a.timestamp >= :cutoff
            LIMIT 1
        ');
        $stmt->execute([':id' => $id, ':cutoff' => time() - 86400]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$row) {
            $json = json_encode(['id' => $id, 'found' => false]);
            if ($json !== false) cache_set($cacheDir, $cacheKey, $json);
            echo $json !== false ? $json : '{"id":"' . $id . '","found":false}';
            exit;
        }

        $raw = (string)$row['raw'];
        $name = extract_ogn_stream_name($raw) ?: clean_ogn_name($row['name'] ?? '');
        $ddbId = strtolower((string)($row['ddb_id'] ?? ''));
        $json = json_encode([
            'id'          => $id,
            'found'       => true,
            'raw'         => $raw,
            'timestamp'   => (int)$row['timestamp'],
            'lat'         => (float)$row['lat'],
            'lon'         => (float)$row['lon'],
            'name'        => $name,
            'ddb_id'      => $ddbId,
            'callsign'    => (string)($row['callsign'] ?? ''),
            'registration'=> (string)($row['registration'] ?? ''),
            'model'       => (string)($row['model'] ?? ''),
            'aircraft_type'=> (string)($row['aircraft_type'] ?? ''),
        ], JSON_INVALID_UTF8_SUBSTITUTE);
        if ($json !== false) {
            cache_set($cacheDir, $cacheKey, $json);
            echo $json;
        } else {
            echo json_encode(['id' => $id, 'found' => false]);
        }
    } catch (Throwable $e) {
        http_response_code(500);
        header('Cache-Control: no-store');
        echo json_encode(['id' => $id, 'found' => false, 'error' => 'Last-known read error']);
    }
    exit;
}

// --- 2. Track Endpoint ---
if (isset($_GET['track']) && $_GET['track'] === '1') {
    $id = strtolower(trim((string)($_GET['id'] ?? '')));
    if ($id === '' || !preg_match('/^[a-z0-9_-]{1,20}$/', $id)) {
        http_response_code(400);
        header('Cache-Control: no-store');
        echo json_encode(['error' => 'Invalid aircraft id']);
        exit;
    }

    $now   = time();
    $since = filter_input(INPUT_GET, 'since', FILTER_VALIDATE_INT);
    // Exports need every recorded fix; normal map display keeps the 1500-point
    // thinning below to stay light on the client.
    $full = isset($_GET['full']) && $_GET['full'] === '1';

    if ($since !== false && $since !== null) {
        $cutoff     = max($now - 86400, min($now, $since));
        $cacheKey   = 'trk4_' . md5($id . '_since_' . $cutoff . ($full ? '_full' : ''));
        $metaWindow = max(0, $now - $cutoff);
    } else {
        $window = filter_input(INPUT_GET, 'window', FILTER_VALIDATE_INT);
        if ($window === false || $window === null) $window = 900;
        $window     = max(60, min(86400, $window));
        $cutoff     = $now - $window;
        $cacheKey   = 'trk4_' . md5($id . '_win_' . $window . ($full ? '_full' : ''));
        $metaWindow = $window;
    }

    header('Cache-Control: public, max-age=5');
    if (($cached = cache_get($cacheDir, $cacheKey, 4)) !== null) {
        echo $cached;
        exit;
    }

    if (!is_file($dbFile)) {
        echo json_encode(['id' => $id, 'window' => $metaWindow, 'points' => []]);
        exit;
    }

    try {
        $pdo = open_db($dbFile);

        // Resolve OGN/FLR/FNT aliases of the same device so one selected
        // aircraft draws one continuous history instead of three fragments.
        $trackIds = alias_ids_for_device($pdo, $id);

        $placeholders = implode(',', array_fill(0, count($trackIds), '?'));
        $stmt = $pdo->prepare('
            SELECT id, lat, lon, alt, ts
            FROM tracks
            WHERE id IN (' . $placeholders . ') AND ts >= ?
            ORDER BY ts ASC
            LIMIT ' . ($full ? 100000 : 20000) . '
        ');
        $execParams = $trackIds;
        $execParams[] = $cutoff;
        $stmt->execute($execParams);

        $rows = [];
        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $rows[] = [
                'id' => (string)$row['id'],
                'lat' => (float)$row['lat'],
                'lon' => (float)$row['lon'],
                'alt' => $row['alt'] !== null ? (float)$row['alt'] : null,
                'ts' => (int)$row['ts'],
            ];
        }
        $rows = clean_merged_track_rows($rows, $id);
        $points = [];
        foreach ($rows as $row) {
            $points[] = [$row['lat'], $row['lon'], $row['alt'], $row['ts']];
        }

        $total = count($points);
        if (!$full && $total > 1500) {
            $step = (int)ceil($total / 1500);
            $thinned = [];
            for ($i = 0; $i < $total; $i += $step) {
                $thinned[] = $points[$i];
            }
            if ($thinned[count($thinned) - 1][3] !== $points[$total - 1][3]) {
                $thinned[] = $points[$total - 1];
            }
            $points = $thinned;
        }

        $json = json_encode([
            'id'         => $id,
            'window'     => $metaWindow,
            'merged_ids' => $trackIds,
            'points'     => $points,
        ]);
        if ($json !== false) {
            cache_set($cacheDir, $cacheKey, $json);
            echo $json;
        }
    } catch (Throwable $e) {
        http_response_code(500);
        header('Cache-Control: no-store');
        echo json_encode(['error' => 'Track read error']);
    }
    exit;
}

// --- 3. Today's Thermal Heatmap Endpoint ---
if (isset($_GET['thermals']) && $_GET['thermals'] === '1') {
    $bounds = parse_bounds();
    if (!$bounds) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid map bounds']);
        exit;
    }
    [$south, $north, $w, $e, $fullWorld] = $bounds;

    header('Cache-Control: public, max-age=' . THERMAL_CACHE_TTL);
    $cacheKey = 'thm_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f_%d', $south, $north, $w, $e, $fullWorld ? 1 : 0));
    if (($cached = cache_get($cacheDir, $cacheKey, THERMAL_CACHE_TTL)) !== null) {
        echo $cached;
        exit;
    }

    if (!is_file($dbFile)) {
        echo json_encode(['points' => []]);
        exit;
    }

    try {
        $pdo = open_db($dbFile);
        $cutoff = time() - 21600;
        $params = [':south' => $south, ':north' => $north, ':cutoff' => $cutoff];
        if ($fullWorld) {
            $lonClause = '1=1';
        } else {
            $lonClause = ($w <= $e) ? 'lon BETWEEN :west AND :east' : '(lon >= :west OR lon <= :east)';
            $params[':west'] = $w;
            $params[':east'] = $e;
        }

        $hasThermals = (bool)$pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thermals'")->fetchColumn();
        if (!$hasThermals) {
            echo json_encode(['points' => []]);
            exit;
        }

        $stmt = $pdo->prepare("
            SELECT lat, lon, intensity
            FROM thermals
            WHERE ts >= :cutoff
              AND lat BETWEEN :south AND :north
              AND {$lonClause}
            ORDER BY ts DESC
            LIMIT 3000
        ");
        $stmt->execute($params);

        $heat = [];
        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $heat[] = [
                round((float)$row['lat'], 4),
                round((float)$row['lon'], 4),
                round((float)$row['intensity'], 2),
            ];
        }

        $json = json_encode(['points' => $heat]);
        if ($json !== false) {
            cache_set($cacheDir, $cacheKey, $json);
            echo $json;
        }
    } catch (Throwable $e) {
        error_log('ogn-proxy thermal error: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
        $stale = cache_get($cacheDir, $cacheKey, THERMAL_CACHE_TTL);
        if ($stale !== null) {
            header('X-OGN-Stale: 1');
            header('Cache-Control: public, max-age=60');
            echo $stale;
            exit;
        }
        http_response_code(500);
        echo json_encode(['error' => 'Thermal query error']);
    }
    exit;
}

// --- 3b. Live Wind Aloft & Thermal Ceiling Sounding Endpoint ---
if (isset($_GET['sounding']) && $_GET['sounding'] === '1') {
    $bounds = parse_bounds();
    if (!$bounds) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid map bounds']);
        exit;
    }
    [$south, $north, $w, $e, $fullWorld] = $bounds;

    header('Cache-Control: public, max-age=' . SOUNDING_CACHE_TTL);
    $spanLat = max(0.0, $north - $south);
    $spanLon = $fullWorld ? 360.0 : fmod(($e - $w) + 360.0, 360.0);
    if ($fullWorld || ($spanLat * $spanLon) > 25.0) {
        echo json_encode([
            'available' => false,
            'reason' => 'Zoom in to a regional/valley view for local wind sounding.',
            'layers' => [],
        ]);
        exit;
    }

    // Coarse 0.2° snapping so small pans reuse the same sounding payload.
    $s02 = floor($south * 5.0) / 5.0;
    $n02 = ceil($north * 5.0) / 5.0;
    $w02 = floor($w * 5.0) / 5.0;
    $e02 = ceil($e * 5.0) / 5.0;
    $cacheKey = 'snd_v4_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f', $s02, $n02, $w02, $e02));
    if (($cached = cache_get($cacheDir, $cacheKey, SOUNDING_CACHE_TTL)) !== null) {
        echo $cached;
        exit;
    }

    if (!is_file($dbFile)) {
        echo json_encode(['available' => false, 'reason' => 'Sounding data is not available yet.', 'layers' => []]);
        exit;
    }

    try {
        $pdo = open_db($dbFile);
        $cutoff = time() - 3600;
        $params = [':south' => $south, ':north' => $north, ':cutoff' => $cutoff];
        if ($fullWorld) {
            $lonClause = '1=1';
            $stationLonClause = '1=1';
        } else {
            $lonClause = ($w <= $e) ? 't.lon BETWEEN :west AND :east' : '(t.lon >= :west OR t.lon <= :east)';
            $stationLonClause = ($w <= $e) ? 's.lon BETWEEN :west AND :east' : '(s.lon >= :west OR s.lon <= :east)';
            $params[':west'] = $w;
            $params[':east'] = $e;
        }

        // Resolve candidate aircraft first, then filter by type in PHP. The
        // larger candidate budget stops busy station/ADS-B traffic from pushing
        // gliders and paragliders out before their packet/DDB type is known.
        $idStmt = $pdo->prepare("
            SELECT t.id
            FROM tracks t
            WHERE t.ts >= :cutoff
              AND t.lat BETWEEN :south AND :north
              AND {$lonClause}
              AND t.alt IS NOT NULL
            GROUP BY t.id
            ORDER BY MAX(t.ts) DESC
            LIMIT " . SOUNDING_MAX_CANDIDATES . "
        ");
        $idStmt->execute($params);
        $candidateIds = [];
        while (($candidateId = $idStmt->fetchColumn()) !== false) {
            $candidateIds[] = (string)$candidateId;
        }

        $typeInfo = [];
        foreach (array_chunk($candidateIds, 400) as $idChunk) {
            $names = [];
            $typeParams = [];
            foreach ($idChunk as $i => $id) {
                $name = ':tid' . $i;
                $names[] = $name;
                $typeParams[$name] = $id;
            }
            $typeStmt = $pdo->prepare("
                SELECT a.id,
                       COALESCE(a.ddb_id, '') AS ddb_id,
                       COALESCE(a.raw, '') AS aircraft_raw,
                       COALESCE(d.aircraft_type, '') AS ddb_type
                FROM aircraft a
                LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
                WHERE a.id IN (" . implode(',', $names) . ")
            ");
            $typeStmt->execute($typeParams);
            while ($typeRow = $typeStmt->fetch(PDO::FETCH_ASSOC)) {
                $storedId = (string)$typeRow['id'];
                $typeInfo[$storedId] = [
                    'raw'   => (string)$typeRow['aircraft_raw'],
                    'ddb'   => (string)$typeRow['ddb_type'],
                    'group' => device_group_key(
                        (string)$typeRow['ddb_id'],
                        (string)$typeRow['aircraft_raw'],
                        $storedId
                    ),
                ];
            }
        }

        $soundingIds = [];
        $groupInfo = [];
        foreach ($typeInfo as $id => $info) {
            $type = sounding_aircraft_type($info['raw'], $info['ddb']);
            if (sounding_type_allowed($type)) $soundingIds[] = (string)$id;
            if (!sounding_type_allowed($type)) continue;
            // OGN/FLR/FNT aliases of one device must share one bucket and one
            // vote in the distinct-aircraft checks.
            $groupKey = $info['group'] ?? ('id:' . $id);
            // Keep one eligible alias's raw/DDB pair together: mixing raw from
            // one relay with DDB data from another could reclassify the device.
            if (!isset($groupInfo[$groupKey])) {
                $groupInfo[$groupKey] = ['raw' => $info['raw'], 'ddb' => $info['ddb']];
            }
        }

        $byAircraft = [];
        $collectedRows = 0;
        $perGroupCounts = [];
        foreach (array_chunk($soundingIds, 400) as $idChunk) {
            if ($collectedRows >= SOUNDING_MAX_TRACK_ROWS) break;
            $names = [];
            $pointParams = $params;
            foreach ($idChunk as $i => $id) {
                $name = ':pid' . $i;
                $names[] = $name;
                $pointParams[$name] = $id;
            }
            $pointStmt = $pdo->prepare("
                SELECT t.id, t.ts, t.lat, t.lon, t.alt
                FROM tracks t
                WHERE t.id IN (" . implode(',', $names) . ")
                  AND t.ts >= :cutoff
                  AND t.lat BETWEEN :south AND :north
                  AND {$lonClause}
                  AND t.alt IS NOT NULL
                ORDER BY t.id, t.ts DESC
            ");
            $pointStmt->execute($pointParams);
            while ($row = $pointStmt->fetch(PDO::FETCH_ASSOC)) {
                if ($collectedRows >= SOUNDING_MAX_TRACK_ROWS) break;
                $id = (string)$row['id'];
                $groupKey = $typeInfo[$id]['group'] ?? ('id:' . $id);
                $count = $perGroupCounts[$groupKey] ?? 0;
                if ($count >= SOUNDING_MAX_POINTS_PER_AC) continue;
                if (!isset($byAircraft[$groupKey])) {
                    $group = $groupInfo[$groupKey] ?? ['raw' => '', 'ddb' => ''];
                    $byAircraft[$groupKey] = [
                        'raw' => $group['raw'],
                        'ddb' => $group['ddb'],
                        'pts' => [],
                    ];
                }
                $byAircraft[$groupKey]['pts'][] = [
                    'ts' => (int)$row['ts'],
                    'lat' => (float)$row['lat'],
                    'lon' => (float)$row['lon'],
                    'alt' => (float)$row['alt'],
                ];
                $perGroupCounts[$groupKey] = $count + 1;
                $collectedRows++;
            }
        }
        // Fixes were read newest-first; restore true time order so turn and
        // climb segmentation always sees consecutive samples chronologically.
        foreach ($byAircraft as &$entry) $entry['pts'] = array_reverse($entry['pts']);
        unset($entry);

        // Only densely logged sailplanes, hang gliders and paragliders are
        // useful soundings. Keep at most the newest 200 fixes per aircraft so
        // one busy ID cannot fill the whole global budget.
        foreach ($byAircraft as $id => &$entry) {
            $type = sounding_aircraft_type($entry['raw'], $entry['ddb']);
            if (!sounding_type_allowed($type)) {
                unset($byAircraft[$id]);
                continue;
            }
            usort($entry['pts'], fn($a, $b) => $a['ts'] <=> $b['ts']);
            if (count($entry['pts']) > SOUNDING_MAX_POINTS_PER_AC) {
                $entry['pts'] = array_slice($entry['pts'], -SOUNDING_MAX_POINTS_PER_AC);
            }
        }
        unset($entry);

        $turnSamples = [];
        $climbAlts = [];
        $climbIds = [];
        foreach ($byAircraft as $id => $entry) {
            $pts = $entry['pts'];
            $n = count($pts);

            // Complete-turn drift: a near-full circle cancels airspeed and
            // leaves the wind vector. A circle fit judges sparse/noisy fixes,
            // while the cumulative bearing is only a cheap prefilter.
            $turnStart = null;
            $cumTurn = 0.0;
            $turnDuration = 0.0;
            $turnDts = [];
            $turnSpeeds = [];
            $prevBearing = null;
            $resetTurn = static function () use (&$turnStart, &$cumTurn, &$turnDuration, &$turnDts, &$turnSpeeds, &$prevBearing): void {
                $turnStart = null;
                $cumTurn = 0.0;
                $turnDuration = 0.0;
                $turnDts = [];
                $turnSpeeds = [];
                $prevBearing = null;
            };
            for ($i = 1; $i < $n; $i++) {
                $p0 = $pts[$i - 1];
                $p1 = $pts[$i];
                $dt = $p1['ts'] - $p0['ts'];
                // Gaps above 10 s break the circle window; they cannot be
                // bridged without inventing fixes between the two positions.
                if ($dt < 1 || $dt > SOUNDING_TURN_RELAXED_GAP_SEC) {
                    $resetTurn();
                    continue;
                }
                $segSpeedMps = sounding_haversine_km($p0['lat'], $p0['lon'], $p1['lat'], $p1['lon']) * 1000.0 / $dt;
                if ($segSpeedMps > 200.0 / 3.6) {
                    $resetTurn();
                    continue;
                }
                $bearing = sounding_bearing_deg($p0['lat'], $p0['lon'], $p1['lat'], $p1['lon']);
                $turnDts[] = $dt;
                $turnSpeeds[] = $segSpeedMps * 3.6;
                $turnDuration += $dt;
                if ($turnStart === null) {
                    $turnStart = $i - 1;
                    $cumTurn = 0.0;
                    $prevBearing = $bearing;
                    continue;
                }
                $cumTurn += sounding_angle_delta($prevBearing, $bearing);
                $prevBearing = $bearing;

                // A partial arc still leaks airspeed into displacement. Fit a
                // circle only after the cheap bearing sum is close to a turn.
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
                        $band = (int)(floor($meanAlt / 250.0) * 250.0);
                        $dir = fmod(rad2deg(atan2(-$dEast, -$dNorth)) + 360.0, 360.0);
                        $turnSamples[$band][] = [
                            'dir' => $dir,
                            'spd' => $windKmh,
                            'id' => $id,
                            'tier' => $tier,
                        ];
                    }
                }
                // Start the next window at the current fix so one flight can
                // contribute several independent circles without double-counting.
                $resetTurn();
            }

            // Empirical thermal ceiling support: climbing segments only.
            for ($i = 1; $i < $n; $i++) {
                $dt = $pts[$i]['ts'] - $pts[$i - 1]['ts'];
                // Dense fixes can be 1–2 s apart; allow those as climb support.
                if ($dt < 2 || $dt > 60) continue;
                if (($pts[$i]['alt'] - $pts[$i - 1]['alt']) / $dt >= 0.5) {
                    $climbAlts[] = $pts[$i]['alt'];
                    $climbIds[$id] = true;
                }
            }
        }

        $layers = [];
        foreach ($turnSamples as $band => $samples) {
            $allIds = [];
            foreach ($samples as $s) $allIds[$s['id']] = true;
            $isSingleAircraftFallback = false;
            if (count($allIds) < 2) {
                // Single-aircraft fallback: only when one aircraft produced enough
                // independent, near-full circles. Marked low confidence in the UI.
                if (count($allIds) === 1 && count($samples) >= 3) {
                    $isSingleAircraftFallback = true;
                } else {
                    continue;
                }
            }

            // Strict turns keep the original 60° agreement window. If a layer
            // relies on a relaxed/slow-aircraft circle, tighten it to 45° so
            // the wider angular tolerance cannot weaken the direction floor.
            // Single-aircraft fallback is tighter still: one track can be biased.
            $maxSpreadDeg = $isSingleAircraftFallback ? 30.0 : 60.0;
            if (!$isSingleAircraftFallback) {
                foreach ($samples as $s) {
                    if (($s['tier'] ?? 'strict') !== 'strict') {
                        $maxSpreadDeg = 45.0;
                        break;
                    }
                }
            }
            $medianDir = sounding_circular_median_dir(array_column($samples, 'dir'));
            $kept = [];
            foreach ($samples as $s) {
                if (abs(sounding_angle_delta($medianDir, $s['dir'])) <= $maxSpreadDeg) $kept[] = $s;
            }
            $keptIds = [];
            foreach ($kept as $s) $keptIds[$s['id']] = true;
            $minSamples = $isSingleAircraftFallback ? 3 : 2;
            $minAircraft = $isSingleAircraftFallback ? 1 : 2;
            if (count($kept) < $minSamples || count($keptIds) < $minAircraft) continue;
            if ($isSingleAircraftFallback && count($keptIds) !== 1) continue;

            $sx = 0.0; $sy = 0.0; $sumSpd = 0.0;
            foreach ($kept as $s) {
                $r = deg2rad($s['dir']);
                $sx += cos($r); $sy += sin($r);
                $sumSpd += $s['spd'];
            }
            $layer = [
                'alt_m' => (int)$band,
                'dir_deg' => (int)round(fmod(rad2deg(atan2($sy, $sx)) + 360.0, 360.0)),
                'spd_kmh' => (int)round($sumSpd / count($kept)),
                'samples' => count($kept),
                'aircraft' => count($keptIds),
            ];
            if ($isSingleAircraftFallback) {
                $layer['confidence'] = 'low';
                $layer['single_aircraft'] = true;
            }
            $layers[] = $layer;
        }
        usort($layers, fn($a, $b) => $b['alt_m'] <=> $a['alt_m']);

        $thermalCeiling = null;
        if (count($climbAlts) >= 5 && count($climbIds) >= 2) {
            $p90 = sounding_percentile($climbAlts, 90.0);
            if ($p90 !== null) $thermalCeiling = (int)round($p90 / 10.0) * 10;
        }

        // Surface reference: nearest active weather station to the map centre.
        $centerLat = ($south + $north) / 2.0;
        $midLon = ($e < $w) ? $w + (($e + 360.0 - $w) / 2.0) : ($w + $e) / 2.0;
        $centerLon = normalize_lon_value($midLon);
        $wxStmt = $pdo->prepare("
            SELECT sw.id, sw.wx_json, sw.updated, s.lat, s.lon,
                   COALESCE(n.name, '') AS station_name,
                   COALESCE(a2.raw, '') AS station_raw
            FROM station_weather sw
            INNER JOIN stations s ON s.id = sw.id
            LEFT JOIN names n ON n.id = sw.id
            LEFT JOIN aircraft a2 ON a2.id = sw.id
            WHERE sw.updated >= :wxCutoff
              AND s.lat BETWEEN :south AND :north
              AND {$stationLonClause}
            ORDER BY sw.updated DESC
            LIMIT 300
        ");
        $wxParams = [
            ':wxCutoff' => time() - 1800,
            ':south' => $south, ':north' => $north,
        ];
        if (!$fullWorld) {
            $wxParams[':west'] = $w;
            $wxParams[':east'] = $e;
        }
        $wxStmt->execute($wxParams);
        $best = null;
        while ($wr = $wxStmt->fetch(PDO::FETCH_ASSOC)) {
            $wx = json_decode((string)$wr['wx_json'], true);
            if (!is_array($wx)) continue;
            $tempC = isset($wx['tempC']) && is_numeric($wx['tempC']) ? (float)$wx['tempC'] : null;
            $humidity = isset($wx['humidityPct']) && is_numeric($wx['humidityPct']) ? (float)$wx['humidityPct'] : null;
            $lclAgl = sounding_lcl_agl($tempC, $humidity);
            if ($tempC === null || $lclAgl === null) continue;
            $dir = isset($wx['dir']) && is_numeric($wx['dir']) ? (int)round((float)$wx['dir']) % 360 : null;
            $spd = isset($wx['spdKmh']) && is_numeric($wx['spdKmh']) ? (float)$wx['spdKmh'] : null;
            if ($spd !== null && ($spd < 0.0 || $spd > 200.0)) $spd = null;
            $distance = sounding_haversine_km($centerLat, $centerLon, (float)$wr['lat'], (float)$wr['lon']);
            if ($best === null || $distance < $best['distance']) {
                $elevM = null;
                if (preg_match('/\/A=(-?\d{6})/', (string)$wr['station_raw'], $am)) {
                    $elevM = round((int)$am[1] * 0.3048, 1);
                }
                $best = [
                    'distance' => $distance,
                    'surface' => [
                        'station' => (string)$wr['station_name'] !== '' ? (string)$wr['station_name'] : strtoupper((string)$wr['id']),
                        'temp_c' => round($tempC, 1),
                        'humidity_pct' => (int)round((float)$humidity),
                        'wind_dir' => $dir,
                        'wind_kmh' => $spd === null ? null : (int)round($spd),
                        'lcl_agl_m' => (int)round($lclAgl),
                        'lcl_msl_m' => $elevM === null ? null : (int)round($lclAgl + $elevM),
                        'elevation_m' => $elevM === null ? null : (int)round($elevM),
                        'distance_km' => round($distance, 1),
                    ],
                ];
            }
        }

        $json = json_encode([
            'available' => true,
            'generated_at' => time(),
            'window_sec' => 3600,
            'thermal_ceiling_m' => $thermalCeiling,
            'surface' => $best === null ? null : $best['surface'],
            'layers' => $layers,
        ], JSON_INVALID_UTF8_SUBSTITUTE);
        if ($json !== false) {
            cache_set($cacheDir, $cacheKey, $json);
            echo $json;
        } else {
            echo json_encode(['available' => false, 'reason' => 'Sounding response could not be encoded.', 'layers' => []]);
        }
    } catch (Throwable $e) {
        error_log('ogn-proxy sounding error: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
        $stale = cache_get($cacheDir, $cacheKey, SOUNDING_CACHE_TTL);
        if ($stale !== null) {
            header('X-OGN-Stale: 1');
            header('Cache-Control: public, max-age=60');
            echo $stale;
            exit;
        }
        http_response_code(500);
        echo json_encode(['error' => 'Sounding query error']);
    }
    exit;
}

// --- 4. 24-Hour Time-Lapse Replay Endpoint ---
if (isset($_GET['replay']) && $_GET['replay'] === '1') {
    $bounds = parse_bounds();
    $ts = filter_input(INPUT_GET, 'ts', FILTER_VALIDATE_INT);
    if (!$bounds || $ts === false || $ts === null) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid replay parameters']);
        exit;
    }
    [$south, $north, $w, $e, $fullWorld] = $bounds;
    $tsBucket = (int)(floor($ts / 60) * 60);
    $followId = '';
    if (isset($_GET['id'])) {
        $candidate = strtolower(trim((string)$_GET['id']));
        if (preg_match('/^[a-z0-9_-]{1,64}$/', $candidate)) $followId = $candidate;
    }

    header('Cache-Control: public, max-age=30');
    $cacheKey = 'rpl2_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f_%d_%d_%s', $south, $north, $w, $e, $fullWorld ? 1 : 0, $tsBucket, $followId));
    if (($cached = cache_get($cacheDir, $cacheKey, 30)) !== null) {
        echo $cached;
        exit;
    }

    if (!is_file($dbFile)) {
        echo json_encode(['ts' => $tsBucket, 'aircraft' => []]);
        exit;
    }

    try {
        $pdo = open_db($dbFile);
        $params = [
            ':south' => $south,
            ':north' => $north,
            ':t1'    => $tsBucket - 60,
            ':t2'    => $tsBucket + 60,
        ];
        $idClause = '';
        if ($followId !== '') {
            // A followed OGN alias must also see FLR/FNT history from the same
            // 24-bit device, otherwise replay fragments one flight into three.
            $followIds = alias_ids_for_device($pdo, $followId);
            $idNames = [];
            foreach ($followIds as $i => $alias) {
                $name = ':rid' . $i;
                $idNames[] = $name;
                $params[$name] = $alias;
            }
            $idClause = ' AND id IN (' . implode(',', $idNames) . ')';
        }
        if ($fullWorld) {
            $lonClause = '1=1';
        } else {
            $lonClause = ($w <= $e) ? 'lon BETWEEN :west AND :east' : '(lon >= :west OR lon <= :east)';
            $params[':west'] = $w;
            $params[':east'] = $e;
        }

        $stmt = $pdo->prepare("
            SELECT latest.id, latest.lat, latest.lon, latest.alt, latest.ts,
                   COALESCE(n.name, pn.name) AS name, d.callsign, d.registration,
                   a.ddb_id, a.raw
            FROM (
                SELECT id, lat, lon, alt, MAX(ts) AS ts
                FROM tracks
                WHERE ts BETWEEN :t1 AND :t2
                  AND lat BETWEEN :south AND :north
                  AND {$lonClause}{$idClause}
                GROUP BY id
                LIMIT 2000
            ) latest
            LEFT JOIN aircraft a ON latest.id = a.id
            LEFT JOIN names n ON latest.id = n.id
            LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
            ORDER BY latest.ts DESC
        ");
        $stmt->execute($params);

        $groups = [];
        while ($r = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $storedId = strtolower((string)$r['id']);
            // When following one alias, keep that exact ID in the response so
            // the client's focused-marker comparison (p.id === follow id) works.
            $entryId = ($followId !== '') ? $followId : $storedId;
            $key = device_group_key((string)($r['ddb_id'] ?? ''), (string)($r['raw'] ?? ''), $storedId);
            $label = clean_ogn_name($r['name'])
                ?: (clean_ogn_name($r['callsign'])
                ?: (clean_ogn_name($r['registration'])
                ?: strtoupper($entryId)));
            $entry = [
                'id'    => $entryId,
                'label' => $label,
                'lat'   => (float)$r['lat'],
                'lon'   => (float)$r['lon'],
                'alt'   => $r['alt'] !== null ? round((float)$r['alt']) : null,
                'ts'    => (int)$r['ts'],
            ];
            if (!isset($groups[$key])) {
                $groups[$key] = ['entry' => null, 'ids' => []];
            }
            $groups[$key]['ids'][$storedId] = true;
            if ($groups[$key]['entry'] === null || $entry['ts'] > (int)$groups[$key]['entry']['ts']) {
                $groups[$key]['entry'] = $entry;
            }
        }

        $out = [];
        foreach ($groups as $group) {
            $entry = $group['entry'];
            if ($entry === null) continue;
            $entry['merged_ids'] = array_keys($group['ids']);
            $out[] = $entry;
        }

        $json = json_encode(['ts' => $tsBucket, 'aircraft' => $out], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        if ($json !== false) {
            cache_set($cacheDir, $cacheKey, $json);
            echo $json;
        }
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode(['error' => 'Replay query error']);
    }
    exit;
}

// --- 5. 24-hour aircraft search (fallback when the current view has no matches) ---
if (isset($_GET['search']) && $_GET['search'] === '1') {
    $q = strtolower(trim((string)($_GET['q'] ?? '')));
    header('Cache-Control: public, max-age=30');
    if ($q === '' || strlen($q) > 80) {
        echo json_encode(['results' => []]);
        exit;
    }
    // v3: tokenised partial matches across names/ids/raw and type names.
    $cacheKey = 'search24_v3_' . md5($q);
    if (!is_file($dbFile)) {
        echo json_encode(['results' => []]);
        exit;
    }
    $cached = cache_get($cacheDir, $cacheKey, 30);
    if ($cached !== null) {
        echo $cached;
        exit;
    }
    try {
        $pdo = open_db($dbFile);
        $needles = preg_split('/\s+/u', $q, -1, PREG_SPLIT_NO_EMPTY);
        if (!is_array($needles) || !$needles) $needles = [$q];
        $needles = array_slice($needles, 0, 12);
        $typeNames = "CASE CAST(COALESCE(NULLIF(d.aircraft_type, ''), '0') AS INTEGER)
            WHEN 1 THEN 'glider sailplane'
            WHEN 2 THEN 'towplane'
            WHEN 3 THEN 'helicopter'
            WHEN 4 THEN 'parachutist'
            WHEN 5 THEN 'drop plane'
            WHEN 6 THEN 'hang glider'
            WHEN 7 THEN 'paraglider'
            WHEN 8 THEN 'powered'
            WHEN 9 THEN 'jet'
            WHEN 10 THEN 'ufo'
            WHEN 11 THEN 'balloon'
            WHEN 12 THEN 'airship'
            WHEN 13 THEN 'drone'
            WHEN 15 THEN 'ground station'
            WHEN 16 THEN 'ultralight'
            ELSE '' END";
        $params = [':cutoff' => time() - 86400];
        $whereParts = [];
        foreach ($needles as $i => $token) {
            $param = ':needle' . $i;
            $params[$param] = $token;
            $whereParts[] = "(instr(lower(a.id), {$param}) > 0
                OR instr(lower(a.ddb_id), {$param}) > 0
                OR instr(lower(a.raw), {$param}) > 0
                OR instr(lower(COALESCE(n.name, '')), {$param}) > 0
                OR instr(lower(COALESCE(pn.name, '')), {$param}) > 0
                OR instr(lower(COALESCE(d.callsign, '')), {$param}) > 0
                OR instr(lower(COALESCE(d.registration, '')), {$param}) > 0
                OR instr(lower(COALESCE(d.model, '')), {$param}) > 0
                OR instr(lower({$typeNames}), {$param}) > 0)";
        }
        $whereSql = implode(' AND ', $whereParts);
        $stmt = $pdo->prepare("
            SELECT a.id, a.ddb_id, a.raw, a.timestamp, a.lat, a.lon,
                   COALESCE(n.name, pn.name) AS name,
                   d.callsign, d.registration, d.model, d.aircraft_type
            FROM aircraft a
            LEFT JOIN names n ON a.id = n.id
            LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
            WHERE a.timestamp >= :cutoff
              AND ({$whereSql})
            ORDER BY a.timestamp DESC
            LIMIT 200
        ");
        $stmt->execute($params);
        $results = [];
        $seenHex = [];
        while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
            $entry = [
                'id'            => (string)$row['id'],
                'ddb_id'        => (string)($row['ddb_id'] ?? ''),
                'raw'           => (string)$row['raw'],
                'timestamp'     => (int)$row['timestamp'],
                'lat'           => (float)$row['lat'],
                'lon'           => (float)$row['lon'],
                'name'          => clean_ogn_name((string)($row['name'] ?? '')),
                'callsign'      => (string)($row['callsign'] ?? ''),
                'registration'  => (string)($row['registration'] ?? ''),
                'model'         => (string)($row['model'] ?? ''),
                'aircraft_type' => (string)($row['aircraft_type'] ?? ''),
            ];
            $hex = strtolower((string)($row['ddb_id'] ?? ''));
            if ($hex === '') $hex = packet_hex_id($entry['raw']);
            if ($hex !== '' && isset($seenHex[$hex])) {
                // Rows arrive newest-first; only a later emergency row can win.
                if ($entry['timestamp'] <= $seenHex[$hex]['timestamp']) continue;
                $results[$seenHex[$hex]['index']] = $entry;
                $seenHex[$hex]['timestamp'] = $entry['timestamp'];
                continue;
            }
            if ($hex !== '') $seenHex[$hex] = ['index' => count($results), 'timestamp' => $entry['timestamp']];
            $results[] = $entry;
        }
        $results = array_values($results);
        $json = json_encode(['results' => $results], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        if ($json !== false) {
            cache_set($cacheDir, $cacheKey, $json);
            echo $json;
        } else {
            echo json_encode(['results' => []]);
        }
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode(['results' => []]);
    }
    exit;
}

// --- 6. Live Viewport Endpoint ---
if (!isset($_GET['live']) || $_GET['live'] !== '1') {
    http_response_code(400);
    header('Cache-Control: no-store');
    echo json_encode(['error' => 'Missing live=1, track=1, thermals=1, or replay=1 parameter']);
    exit;
}

$bounds = parse_bounds();
if (!$bounds) {
    http_response_code(400);
    header('Cache-Control: no-store');
    echo json_encode(['error' => 'Invalid map bounds']);
    exit;
}
[$south, $north, $w, $e, $fullWorld] = $bounds;

$window = filter_input(INPUT_GET, 'window', FILTER_VALIDATE_INT);
if ($window === false || $window === null) $window = 900;
$window = max(60, min(86400, $window));

$includeMeta = (!isset($_GET['meta']) || $_GET['meta'] !== '0');

// Large views are expensive and change slowly; cache them longer so a browser
// left zoomed out cannot force a fresh DB query on every 5s poll.
$spanLat = max(0.0, $north - $south);
$spanLon = $fullWorld ? 360.0 : fmod($e - $w + 360.0, 360.0);
$viewArea = $spanLat * $spanLon;
if ($fullWorld || $viewArea >= 2000) {
    $liveTtl = 30;
} elseif ($viewArea >= 500) {
    $liveTtl = 15;
} else {
    $liveTtl = 7;
}

$noCache = isset($_GET['nc']) && $_GET['nc'] !== '';
header($noCache ? 'Cache-Control: no-store' : 'Cache-Control: public, max-age=' . $liveTtl);

if (!is_file($dbFile)) {
    echo json_encode([
        'server_time'     => time(),
        'updated'         => 0,
        'names_updated'   => 0,
        'packets'         => new stdClass(),
        'telemetry'       => new stdClass(),
        'station_weather' => new stdClass(),
        'names'           => new stdClass(),
        'ddb'             => new stdClass(),
        'station_stats'   => new stdClass(),
        'alerts_24h'      => [],
    ]);
    exit;
}

try {
    $pdo = open_db($dbFile);
    $now = time();
    $cutoff = $now - $window;
    $cutoff24 = $now - 86400;
    $wxCutoff = $now - max($window, 1800);

    // The name version invalidates cached payloads only when names actually change.
    $metaRows = $pdo->query('SELECT key, value FROM meta WHERE key IN ("updated", "names_updated")')->fetchAll(PDO::FETCH_KEY_PAIR);
    $updated = (int)($metaRows['updated'] ?? 0);
    $namesUpdated = (int)($metaRows['names_updated'] ?? 0);

    // v2: packets sharing a device hex are collapsed to one representative.
    $cacheKey = 'live3_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f_%d_%d_%d_%d', $south, $north, $w, $e, $fullWorld ? 1 : 0, $window, $includeMeta ? 1 : 0, $namesUpdated));
    if (!$noCache && ($cached = cache_get($cacheDir, $cacheKey, $liveTtl)) !== null) {
        echo $cached;
        exit;
    }

    $params = [':south' => $south, ':north' => $north, ':cutoff' => $cutoff];
    $aircraftIndex = '';
    if ($pdo->query("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_aircraft_ts_lat_lon'")->fetchColumn()) {
        $aircraftIndex = 'INDEXED BY idx_aircraft_ts_lat_lon';
    }

    if ($fullWorld) {
        $lonClauseA = '1=1';
        $lonClauseS = '1=1';
    } else {
        $lonClauseA = ($w <= $e) ? 'a.lon BETWEEN :west AND :east' : '(a.lon >= :west OR a.lon <= :east)';
        $lonClauseS = ($w <= $e) ? 's.lon BETWEEN :west AND :east' : '(s.lon >= :west OR s.lon <= :east)';
        $params[':west'] = $w;
        $params[':east'] = $e;
    }

    $packets      = [];
    $names        = [];
    $ddb          = [];
    $packetByHex  = [];

    $collectRow = static function (array $row) use (&$packets, &$names, &$ddb, &$packetByHex, $includeMeta): void {
        $id  = (string)$row['id'];
        $ts  = (int)$row['timestamp'];
        $raw = (string)($row['raw'] ?? '');
        $ddbId = strtolower((string)($row['ddb_id'] ?? ''));
        $hex = $ddbId !== '' ? $ddbId : packet_hex_id($raw);

        if ($includeMeta) {
            $rawName = extract_ogn_stream_name($raw);
            $storedName = clean_ogn_name($row['name'] ?? '');
            if ($rawName !== '') $names[$id] = $rawName;
            elseif ($storedName !== '') $names[$id] = $storedName;
            // PureTrack labels are keyed by device hex; expose them under the
            // DDB ID too so the client can resolve devices with prefixed callsigns.
            $hexName = clean_ogn_name($row['hex_name'] ?? '');
            if ($ddbId !== '' && $hexName !== '') $names[$ddbId] = $hexName;
            if ($ddbId !== '' && (isset($row['callsign']) || isset($row['registration']) || isset($row['model']) || isset($row['aircraft_type']))) {
                $ddb[$ddbId] = [
                    'callsign'        => (string)($row['callsign'] ?? ''),
                    'registration'    => (string)($row['registration'] ?? ''),
                    'model'           => (string)($row['model'] ?? ''),
                    'ddbAircraftType' => (string)($row['aircraft_type'] ?? ''),
                ];
            }
        }

        // OGN, FLR and FNT can relay the same 24-bit device under different
        // callsigns. Keep one representative (the newest packet) so the UI
        // shows one aircraft; track endpoints merge the hidden aliases too.
        if ($hex !== '' && isset($packetByHex[$hex])) {
            $previousId = $packetByHex[$hex];
            $previousTs = (int)($packets[$previousId]['timestamp'] ?? -1);
            if ($ts <= $previousTs) return;
            unset($packets[$previousId], $names[$previousId]);
        }
        if ($hex !== '') $packetByHex[$hex] = $id;
        $packets[$id] = [
            'raw'       => $raw,
            'timestamp' => $ts,
        ];
    };

    if ($includeMeta) {
        $sql = "
            SELECT a.id, a.ddb_id, a.raw, a.timestamp,
                   COALESCE(n.name, pn.name) AS name, pn.name AS hex_name,
                   d.callsign, d.registration, d.model, d.aircraft_type
            FROM aircraft a {$aircraftIndex}
            LEFT JOIN names n ON a.id = n.id
            LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
            WHERE a.lat BETWEEN :south AND :north
              AND {$lonClauseA}
              AND a.timestamp >= :cutoff
            ORDER BY a.timestamp DESC
            LIMIT 3000
        ";
    } else {
        $sql = "
            SELECT a.id, a.raw, a.timestamp
            FROM aircraft a {$aircraftIndex}
            WHERE a.lat BETWEEN :south AND :north
              AND {$lonClauseA}
              AND a.timestamp >= :cutoff
            ORDER BY a.timestamp DESC
            LIMIT 3000
        ";
    }

    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
        $collectRow($row);
    }

    // Global emergency aircraft
    $emergCacheKey = 'emerg_' . $window;
    $emergCached   = cache_get($cacheDir, $emergCacheKey, 3);
    if ($emergCached !== null) {
        $emergRows = json_decode($emergCached, true);
        if (is_array($emergRows)) {
            foreach ($emergRows as $row) {
                $collectRow($row);
            }
        }
    } else {
        $stmtEmerg = $pdo->prepare("
            SELECT a.id, a.ddb_id, a.raw, a.timestamp,
                   COALESCE(n.name, pn.name) AS name, pn.name AS hex_name,
                   d.callsign, d.registration, d.model, d.aircraft_type
            FROM aircraft a
            LEFT JOIN names n ON a.id = n.id
            LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
            WHERE a.is_emergency = 1
              AND a.timestamp >= :cutoff
            ORDER BY a.timestamp DESC
            LIMIT 100
        ");
        $stmtEmerg->execute([':cutoff' => $cutoff]);
        $emergRows = $stmtEmerg->fetchAll(PDO::FETCH_ASSOC);
        foreach ($emergRows as $row) {
            $collectRow($row);
        }
        $emergJson = json_encode($emergRows, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
        if ($emergJson !== false) {
            cache_set($cacheDir, $emergCacheKey, $emergJson);
        }
    }

    // 24-hour alerts (excluding routine 'Need a ride' / FNT78) with alert reason, last-seen coords/time, and post-alert state
    $alerts24h = [];
    $alertsCacheKey = 'alerts24h_v11';
    $alertsCached = cache_get($cacheDir, $alertsCacheKey, 10);
    if ($alertsCached !== null) {
        $decodedAlerts = json_decode($alertsCached, true);
        if (is_array($decodedAlerts)) {
            foreach ($decodedAlerts as &$cachedAlert) {
                if (!is_array($cachedAlert)) continue;
                $cachedAlert['status'] = clean_alert_status($cachedAlert['status'] ?? '');
                $cachedAlert['last_status'] = clean_alert_status($cachedAlert['last_status'] ?? ($cachedAlert['status'] ?? ''));
            }
            unset($cachedAlert);
            $alerts24h = $decodedAlerts;
        }
    } else {
        try {
            $groups = [];
            $hasAlertsTable = (bool)$pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='alerts'")->fetchColumn();
            if ($hasAlertsTable) {
                $stmtAl = $pdo->prepare("
                    SELECT al.id, al.status, al.lat, al.lon, al.alt, al.raw, al.last_ts, al.first_ts,
                           a.ddb_id AS latest_ddb_id,
                           a.lat AS latest_lat, a.lon AS latest_lon,
                           a.timestamp AS latest_ts, a.is_emergency AS latest_emerg, a.raw AS latest_raw,
                           COALESCE(n.name, pn.name) AS name, d.callsign, d.registration
                    FROM alerts al
                    LEFT JOIN aircraft a ON al.id = a.id
                    LEFT JOIN names n ON al.id = n.id
                    LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
                    LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
                    WHERE al.last_ts >= :cutoff24
                      AND lower(al.status) NOT LIKE 'need a ride%'
                    ORDER BY al.last_ts DESC
                    LIMIT 500
                ");
                $stmtAl->execute([':cutoff24' => $cutoff24]);
                while ($ar = $stmtAl->fetch(PDO::FETCH_ASSOC)) {
                    $addr = strtolower((string)$ar['id']);
                    $alertTs = (int)$ar['last_ts'];
                    $firstTs = (int)($ar['first_ts'] ?? 0) > 0 ? (int)$ar['first_ts'] : $alertTs;
                    $alertRaw = (string)$ar['raw'];
                    $latestTs = $ar['latest_ts'] !== null ? (int)$ar['latest_ts'] : $alertTs;
                    $latestRaw = (string)($ar['latest_raw'] ?? $alertRaw);

                    $lastLat = $ar['latest_lat'] !== null ? (float)$ar['latest_lat'] : ($ar['lat'] !== null ? (float)$ar['lat'] : null);
                    $lastLon = $ar['latest_lon'] !== null ? (float)$ar['latest_lon'] : ($ar['lon'] !== null ? (float)$ar['lon'] : null);
                    $alertAlt = isset($ar['alt']) && $ar['alt'] !== null ? (float)$ar['alt'] : null;
                    $rawForAlt = $latestRaw !== '' ? $latestRaw : $alertRaw;
                    if ($alertAlt === null) $alertAlt = extract_altitude_from_raw($rawForAlt);
                    if ($alertAlt === null) $alertAlt = extract_altitude_from_raw($alertRaw);

                    // Keep every alias as a candidate; merge_alert_candidates()
                    // decides which one supplies status/position after all rows
                    // for this physical device have been collected.
                    $key = device_group_key(
                        (string)($ar['latest_ddb_id'] ?? ''),
                        $latestRaw !== '' ? $latestRaw : $alertRaw,
                        $addr
                    );
                    $groups[$key][] = [
                        'address'        => $addr,
                        'name'           => (string)($ar['name'] ?? ''),
                        'callsign'       => (string)($ar['callsign'] ?? ''),
                        'registration'   => (string)($ar['registration'] ?? ''),
                        'status'         => (string)($ar['status'] ?? ''),
                        'alert_raw'      => $alertRaw,
                        'raw'            => $rawForAlt,
                        'latest_raw'     => $latestRaw,
                        'lat'            => $lastLat,
                        'lon'            => $lastLon,
                        'alt'            => $alertAlt,
                        'ts'             => $alertTs,
                        'first_ts'       => $firstTs,
                        'latest_ts'      => $latestTs,
                        'latest_emerg'   => (int)($ar['latest_emerg'] ?? 0) === 1,
                    ];
                }
            }

            $stmtA24 = $pdo->prepare("
                SELECT a.id, a.ddb_id, a.lat, a.lon, a.raw, a.timestamp, a.is_emergency,
                       COALESCE(n.name, pn.name) AS name, d.callsign, d.registration
                FROM aircraft a
                LEFT JOIN names n ON a.id = n.id
                LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
                LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
                WHERE a.timestamp >= :cutoff24
                  AND (
                    a.is_emergency = 1
                    OR lower(a.raw) LIKE '%fnt7c%'
                    OR lower(a.raw) LIKE '%fnt7d%'
                    OR lower(a.raw) LIKE '%fnt7e%'
                    OR lower(a.raw) LIKE '%fnt7f%'
                  )
                ORDER BY a.timestamp DESC
                LIMIT 100
            ");
            $stmtA24->execute([':cutoff24' => $cutoff24]);
            while ($ar = $stmtA24->fetch(PDO::FETCH_ASSOC)) {
                $addr = strtolower((string)$ar['id']);
                $ts = (int)$ar['timestamp'];
                $raw = (string)$ar['raw'];
                $key = device_group_key((string)($ar['ddb_id'] ?? ''), $raw, $addr);
                $groups[$key][] = [
                    'address'        => $addr,
                    'name'           => (string)($ar['name'] ?? ''),
                    'callsign'       => (string)($ar['callsign'] ?? ''),
                    'registration'   => (string)($ar['registration'] ?? ''),
                    'status'         => format_packet_status($raw, 'Alert'),
                    'alert_raw'      => $raw,
                    'raw'            => $raw,
                    'latest_raw'     => $raw,
                    'lat'            => (float)$ar['lat'],
                    'lon'            => (float)$ar['lon'],
                    'alt'            => extract_altitude_from_raw($raw),
                    'ts'             => $ts,
                    'first_ts'       => $ts,
                    'latest_ts'      => $ts,
                    'latest_emerg'   => true,
                ];
            }

            // An alert can come from OGN while FNT is the alias still sending
            // normal packets. Add a synthetic candidate carrying that newest
            // device packet so the merged row can report the real all-clear.
            $lookupIds = [];
            foreach ($groups as $candidates) {
                foreach ($candidates as $c) {
                    $addr = strtolower((string)($c['address'] ?? ''));
                    if ($addr !== '') $lookupIds[$addr] = true;
                }
            }
            $deviceLatest = latest_aircraft_by_group($pdo, array_keys($lookupIds));
            foreach ($groups as $key => &$candidates) {
                if (!isset($deviceLatest[$key])) continue;
                $latestRow = $deviceLatest[$key];
                $latestTs = (int)($latestRow['timestamp'] ?? 0);
                $seenLatestTs = 0;
                $alertBase = null;
                foreach ($candidates as $c) {
                    $seenLatestTs = max($seenLatestTs, (int)($c['latest_ts'] ?? 0));
                    if ($alertBase === null || (int)($c['ts'] ?? 0) > (int)($alertBase['ts'] ?? 0)) {
                        $alertBase = $c;
                    }
                }
                if ($alertBase === null || $latestTs <= $seenLatestTs) continue;
                $latestRaw = (string)($latestRow['raw'] ?? '');
                $candidates[] = [
                    'address'        => strtolower((string)$latestRow['id']),
                    'name'           => (string)($latestRow['name'] ?? ''),
                    'callsign'       => (string)($latestRow['callsign'] ?? ''),
                    'registration'   => (string)($latestRow['registration'] ?? ''),
                    'status'         => (string)($alertBase['status'] ?? ''),
                    'alert_raw'      => (string)($alertBase['alert_raw'] ?? ''),
                    'raw'            => $latestRaw,
                    'latest_raw'     => $latestRaw,
                    'lat'            => $latestRow['lat'] !== null ? (float)$latestRow['lat'] : null,
                    'lon'            => $latestRow['lon'] !== null ? (float)$latestRow['lon'] : null,
                    'alt'            => extract_altitude_from_raw($latestRaw),
                    'ts'             => (int)($alertBase['ts'] ?? 0),
                    'first_ts'       => (int)($alertBase['first_ts'] ?? 0),
                    'latest_ts'      => $latestTs,
                    'latest_emerg'   => (int)($latestRow['is_emergency'] ?? 0) === 1,
                ];
            }
            unset($candidates);

            $alerts24h = [];
            foreach ($groups as $candidates) {
                $merged = merge_alert_candidates($candidates);
                if ($merged !== []) $alerts24h[] = $merged;
            }
            usort($alerts24h, static fn(array $a, array $b): int => $b['ts'] <=> $a['ts']);
            // The alert-table query over-fetches so three aliases of one device
            // cannot consume the whole display budget before they are merged.
            $alerts24h = array_slice($alerts24h, 0, 100);
            $alertsJson = json_encode($alerts24h, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            if ($alertsJson !== false) {
                cache_set($cacheDir, $alertsCacheKey, $alertsJson);
            }
        } catch (Throwable $e) {
        }
    }

    // Telemetry / status packets are global, so share one short-lived cache
    // across all viewport cache keys instead of re-querying for every area.
    $telemetry = [];
    $telemetryCacheKey = 'tel_' . $window;
    $telemetryCached = cache_get($cacheDir, $telemetryCacheKey, 5);
    $telemetryFromCache = false;
    if ($telemetryCached !== null) {
        $decodedTelemetry = json_decode($telemetryCached, true);
        if (is_array($decodedTelemetry)) {
            $telemetry = $decodedTelemetry;
            $telemetryFromCache = true;
        }
    }
    if (!$telemetryFromCache) {
        try {
            $stmtTel = $pdo->prepare('
                SELECT id, raw, timestamp
                FROM telemetry
                WHERE timestamp >= :cutoff
                ORDER BY timestamp DESC
                LIMIT 1000
            ');
            $stmtTel->execute([':cutoff' => $cutoff]);
            while ($tr = $stmtTel->fetch(PDO::FETCH_ASSOC)) {
                $telemetry[$tr['id']] = [
                    'raw'       => $tr['raw'],
                    'timestamp' => (int)$tr['timestamp'],
                ];
            }
            $telemetryJson = json_encode($telemetry, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            if ($telemetryJson !== false) {
                cache_set($cacheDir, $telemetryCacheKey, $telemetryJson);
            }
        } catch (Throwable $e) {
        }
    }

    // Station weather is global; bucket the cutoff so one cache serves all viewports.
    $stationWeather = [];
    $wxBucket = (int)(floor($wxCutoff / 30) * 30);
    $wxCacheKey = 'wx_' . $wxBucket;
    $wxCached = cache_get($cacheDir, $wxCacheKey, 30);
    $wxFromCache = false;
    if ($wxCached !== null) {
        $decodedWxCache = json_decode($wxCached, true);
        if (is_array($decodedWxCache)) {
            $stationWeather = $decodedWxCache;
            $wxFromCache = true;
        }
    }
    if (!$wxFromCache) {
        try {
            $stmtWx = $pdo->prepare('
                SELECT id, wx_json, updated
                FROM station_weather
                WHERE updated >= :cutoff
                ORDER BY updated DESC
                LIMIT 1000
            ');
            $stmtWx->execute([':cutoff' => $wxBucket]);
            while ($wr = $stmtWx->fetch(PDO::FETCH_ASSOC)) {
                $decodedWx = json_decode((string)$wr['wx_json'], true);
                if (is_array($decodedWx)) {
                    $stationWeather[$wr['id']] = [
                        'wx'        => $decodedWx,
                        'timestamp' => (int)$wr['updated'],
                    ];
                }
            }
            $wxJson = json_encode($stationWeather, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            if ($wxJson !== false) {
                cache_set($cacheDir, $wxCacheKey, $wxJson);
            }
        } catch (Throwable $e) {
        }
    }

    // 24-hour farthest aircraft heard & unique aircraft heard count per ground station in viewport
    $stationStats = [];
    try {
        // The collector adds the farthest position columns; tolerate a short
        // window where proxy and collector versions differ during deployment.
        $stationCols = array_column($pdo->query('PRAGMA table_info(stations)')->fetchAll(PDO::FETCH_ASSOC), 'name');
        $hasFarPosCols = in_array('farthest_lat', $stationCols, true) && in_array('farthest_lon', $stationCols, true);
        $farPosSql = $hasFarPosCols
            ? 's.farthest_lat, s.farthest_lon,'
            : 'NULL AS farthest_lat, NULL AS farthest_lon,';
        $stParams = [':south' => $south, ':north' => $north, ':cutoff24' => $cutoff24];
        if (!$fullWorld) {
            $stParams[':west'] = $w;
            $stParams[':east'] = $e;
        }
        $stmtSt = $pdo->prepare("
            SELECT s.id, s.max_km, s.farthest_id, s.farthest_ts, s.heard_24h,
                   {$farPosSql}
                   a.lat AS far_aircraft_lat, a.lon AS far_aircraft_lon,
                   COALESCE(n.name, pn.name) AS name, d.callsign, d.registration
            FROM stations s
            LEFT JOIN aircraft a ON s.farthest_id = a.id
            LEFT JOIN names n ON s.farthest_id = n.id
            LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
            WHERE s.lat BETWEEN :south AND :north
              AND {$lonClauseS}
              AND (s.farthest_ts >= :cutoff24 OR s.heard_24h > 0 OR s.updated >= :cutoff24)
            LIMIT 500
        ");
        $stmtSt->execute($stParams);
        while ($r = $stmtSt->fetch(PDO::FETCH_ASSOC)) {
            $sid = strtolower((string)$r['id']);
            $farthestTs = (int)$r['farthest_ts'];
            $hasFarthest = $farthestTs >= $cutoff24 && (float)$r['max_km'] > 0;
            $farLat = $r['farthest_lat'] ?? null;
            $farLon = $r['farthest_lon'] ?? null;
            if (!is_numeric($farLat) || !is_numeric($farLon)) {
                // Older records have no stored hearing position; the farthest
                // aircraft's last-known position is a useful fallback.
                $farLat = $r['far_aircraft_lat'] ?? null;
                $farLon = $r['far_aircraft_lon'] ?? null;
            }
            $haveFarPos = $hasFarthest && is_numeric($farLat) && is_numeric($farLon);
            $label = clean_ogn_name($r['name']) ?: (clean_ogn_name($r['callsign']) ?: (clean_ogn_name($r['registration']) ?: strtoupper((string)$r['farthest_id'])));
            $stationStats[$r['id']] = [
                'heard_24h' => max(0, (int)($r['heard_24h'] ?? 0)),
                'max_km'    => $hasFarthest ? round((float)$r['max_km'], 1) : 0.0,
                'label'     => $hasFarthest ? $label : '',
                'ts'        => $hasFarthest ? $farthestTs : 0,
                'farthest_lat' => $haveFarPos ? round((float)$farLat, 5) : null,
                'farthest_lon' => $haveFarPos ? round((float)$farLon, 5) : null,
            ];
        }
    } catch (Throwable $e) {
    }

    $out = [
        'server_time'     => $now,
        'updated'         => $updated,
        'names_updated'   => $namesUpdated,
        'packets'         => $packets ?: new stdClass(),
        'telemetry'       => $telemetry ?: new stdClass(),
        'station_weather' => $stationWeather ?: new stdClass(),
        'station_stats'   => $stationStats ?: new stdClass(),
        'alerts_24h'      => $alerts24h,
    ];
    if ($includeMeta) {
        $out['names'] = $names ?: new stdClass();
        $out['ddb']   = $ddb ?: new stdClass();
    }

    $json = json_encode($out, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json !== false) {
        if (!$noCache) cache_set($cacheDir, $cacheKey, $json);
        echo $json;
    }
} catch (Throwable $e) {
    error_log('ogn-proxy DB error: ' . $e->getMessage() . ' at ' . basename($e->getFile()) . ':' . $e->getLine());
    $stale = cache_get($cacheDir, $cacheKey, STALE_CACHE_MAX_AGE);
    if ($stale !== null) {
        header('X-OGN-Stale: 1');
        header('Cache-Control: public, max-age=2');
        echo $stale;
        exit;
    }
    http_response_code(500);
    header('Cache-Control: no-store');
    echo json_encode(['error' => 'Database read error']);
}
