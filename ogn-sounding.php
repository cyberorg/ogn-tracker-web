<?php
/*
 * Shared sounding math: turn detection quality, wind-layer aggregation, and
 * thermal-ceiling helpers. Used by ogn-proxy.php and CLI workers.
 */
declare(strict_types=1);

const SOUNDING_CACHE_TTL = 300;
const SOUNDING_MAX_CANDIDATES = 4000;
const SOUNDING_MAX_TRACK_ROWS = 24000;
const SOUNDING_MAX_POINTS_PER_AC = 400;

// Derived per-aircraft sounding results written by ogn-sounding-worker.php and
// reused by the on-demand sounding endpoint. The worker runs every 5 minutes;
// a slightly longer window tolerates a late cron run without falling back to
// the expensive track scan.
const SOUNDING_DETAIL_CACHE_FILE = 'sounding_detail_v1.json';
const SOUNDING_DETAIL_CACHE_VERSION = 1;
const SOUNDING_DETAIL_MAX_AGE_SEC = 900;
const SOUNDING_DETAIL_BAND_M = 250;
const SOUNDING_DETAIL_MAX_POINTS_PER_GROUP = 400;
const SOUNDING_TURN_RELAXED_GAP_SEC = 10;
const SOUNDING_TURN_STRICT_GAP_SEC = 6;
const SOUNDING_TURN_MIN_RADIUS_M = 25.0;
const SOUNDING_TURN_MAX_RADIUS_M = 150.0;
const SOUNDING_TURN_FAST_MAX_RADIUS_M = 250.0;
const SOUNDING_TURN_FAST_RADIUS_MIN_SPEED_KMH = 70.0;
const SOUNDING_TURN_MIN_RATE_DPS = 6.0;
const SOUNDING_TURN_MAX_RATE_DPS = 30.0;
const SOUNDING_TURN_MAX_RADIAL_RESIDUAL = 0.30;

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
    if ($m['radius_m'] < SOUNDING_TURN_MIN_RADIUS_M) return null;
    $maxRadius = ($m['median_speed_kmh'] >= SOUNDING_TURN_FAST_RADIUS_MIN_SPEED_KMH)
        ? SOUNDING_TURN_FAST_MAX_RADIUS_M
        : SOUNDING_TURN_MAX_RADIUS_M;
    if ($m['radius_m'] > $maxRadius) return null;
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

/**
 * Stable 24-bit identity for an OGN/FLARM/FANET packet.
 */
function packet_hex_id(string $raw): string {
    if (!preg_match('/\bid[0-9a-fA-F]{2}([0-9a-fA-F]{6,8})\b/i', $raw, $m)) return '';
    return strtolower(substr($m[1], -6));
}

/**
 * 24-bit identity implied by a bare hex ID or an OGN/FLR/FNT/ICA callsign,
 * used when the row or packet no longer carries an explicit id token.
 */
function callsign_hex_id(string $id): string {
    $id = strtolower(trim($id));
    if (preg_match('/^[0-9a-f]{6}$/', $id)) return $id;
    // A longer pure-hex id is a distinct device id, never a truncated prefix.
    if (preg_match('/^[0-9a-f]+$/', $id)) return '';
    // Callsign/relay prefix in front of the 24-bit device hex (PGP66E4F5,
    // FNT66E4F5) - mirrors the client's aircraftHexId.
    if (preg_match('/^[a-z]{2,5}([0-9a-f]{6})$/', $id, $m)) return $m[1];
    return '';
}

/**
 * Canonical device key for one stored aircraft ID. OGN/FLR/FNT share the same
 * 24-bit device hex, so relay prefix is ignored.
 */
function device_group_key(string $ddbId, string $raw, string $fallbackId): string {
    $hex = strtolower(trim($ddbId));
    if ($hex === '') $hex = packet_hex_id($raw);
    if ($hex === '') $hex = callsign_hex_id($fallbackId);
    return $hex !== '' ? 'hex:' . $hex : 'id:' . strtolower($fallbackId);
}

/** Resolved type: packet-derived type first, DDB only when the packet has none. */
function packet_aircraft_type(string $raw, $ddbType): int {
    if (preg_match('/\bFNT72\b/i', $raw)) return 21; // FANET vehicle (internal type, mirrors client)
    if (preg_match('/\bid([0-9a-fA-F]{2})[0-9a-fA-F]{6,8}\b/', $raw, $m)) {
        $parsed = (hexdec($m[1]) >> 2) & 0x0F;
        if ($parsed > 0) {
            // Mirror the client parser/collector: FANET devices transmit a
            // ground-mode id byte (type 15) while parked but are aircraft.
            if ($parsed === 15 && (preg_match('/\bFNT7[0-9a-f]\b/i', $raw) || preg_match('/^FNT[0-9a-f]{6}>/i', $raw))) return 7;
            if ($parsed === 7 && preg_match('/^[^>]+>OGADSB\b/i', $raw)) return 16;
            return $parsed;
        }
    }
    if (preg_match('/[NS][\\\\\/][0-9]{5}\.[0-9]{2}[EW]([_&#r])/', $raw)) return 15;
    $ddb = (int)$ddbType;
    return ($ddb >= 1 && $ddb <= 16) ? $ddb : 0;
}
function sounding_aircraft_type(string $raw, $ddbType): int {
    $type = packet_aircraft_type($raw, $ddbType);
    // Ground stations carry sounding data like paragliders for this purpose.
    return $type === 15 ? 7 : $type;
}

/** Aircraft types admitted to sounding and thermal analysis. */
function sounding_type_allowed(int $type): bool {
    return $type === 1 || $type === 6 || $type === 7;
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
    $agl = ($tk - $lclK) / 0.0098;
    return is_finite($agl) ? max(0.0, $agl) : null;
}

function sounding_percentile(array $values, float $pct): ?float {
    if (!$values) return null;
    sort($values, SORT_NUMERIC);
    $idx = (int)ceil(count($values) * $pct / 100.0) - 1;
    return $values[max(0, min(count($values) - 1, $idx))];
}

/**
 * Aggregate per-band turn samples into sounding layers. Samples must contain
 * dir, spd, id and optional tier. Returns layers sorted high-to-low.
 */
function sounding_aggregate_turn_samples(array $turnSamples): array {
    $layers = [];
    foreach ($turnSamples as $band => $samples) {
        $allIds = [];
        foreach ($samples as $s) $allIds[$s['id']] = true;
        $isSingleAircraftFallback = false;
        if (count($allIds) < 2) {
            if (count($allIds) === 1 && count($samples) >= 3) {
                $isSingleAircraftFallback = true;
            } else {
                continue;
            }
        }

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
    return $layers;
}

/** Empirical thermal ceiling from climbing segment altitudes. */
function sounding_thermal_ceiling(array $climbAlts, array $climbIds): ?int {
    if (count($climbAlts) < 5 || count($climbIds) < 2) return null;
    $p90 = sounding_percentile($climbAlts, 90.0);
    return $p90 === null ? null : (int)round($p90 / 10.0) * 10;
}

/** Read the worker-generated derived sounding cache when it is still usable. */
function sounding_detail_cache_read(string $cacheDir, int $maxAgeSec = SOUNDING_DETAIL_MAX_AGE_SEC): ?array {
    $path = rtrim($cacheDir, '/\\') . '/' . SOUNDING_DETAIL_CACHE_FILE;
    clearstatcache(true, $path);
    if (!is_file($path)) return null;
    $raw = @file_get_contents($path);
    if ($raw === false || $raw === '') return null;
    $data = json_decode($raw, true);
    if (!is_array($data)) return null;
    $generatedAt = (int)($data['generated_at'] ?? 0);
    if ($generatedAt <= 0 || time() - $generatedAt > $maxAgeSec) return null;
    if ((int)($data['version'] ?? 0) !== SOUNDING_DETAIL_CACHE_VERSION) return null;
    if (!isset($data['groups']) || !is_array($data['groups'])) return null;
    return $data;
}

/** Atomic write for the worker-generated derived sounding cache. */
function sounding_detail_cache_write(string $cacheDir, array $payload): void {
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0755, true);
    $path = rtrim($cacheDir, '/\\') . '/' . SOUNDING_DETAIL_CACHE_FILE;
    $tmp = $path . '.' . getmypid() . '.tmp';
    $json = json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) return;
    if (@file_put_contents($tmp, $json, LOCK_EX) !== false) {
        if (!@rename($tmp, $path)) @unlink($tmp);
    } else {
        @unlink($tmp);
    }
}

/** Bounds test for cached samples; keeps antimeridian-crossing viewports valid. */
function sounding_point_in_bounds(float $lat, float $lon, float $south, float $north, float $west, float $east, bool $fullWorld): bool {
    if ($lat < $south || $lat > $north) return false;
    if ($fullWorld) return true;
    if ($west <= $east) return $lon >= $west && $lon <= $east;
    return $lon >= $west || $lon <= $east;
}

/**
 * Filter worker-derived per-aircraft samples into the inputs expected by
 * sounding_aggregate_turn_samples() and sounding_thermal_ceiling().
 *
 * @return array{0:array<int,array>,1:array<int,float>,2:array<string,true>}
 */
function sounding_detail_samples_for_bounds(array $detail, float $south, float $north, float $west, float $east, bool $fullWorld, int $cutoff, int $until = 0): array {
    $turnSamples = [];
    $climbAlts = [];
    $climbIds = [];
    foreach ($detail['groups'] as $groupId => $group) {
        if (!is_array($group)) continue;
        $id = (string)$groupId;
        foreach ($group['turns'] ?? [] as $sample) {
            if (!is_array($sample)) continue;
            $ts = (int)($sample['ts'] ?? 0);
            if ($ts < $cutoff || ($until > 0 && $ts > $until)) continue;
            $lat = (float)($sample['lat'] ?? NAN);
            $lon = (float)($sample['lon'] ?? NAN);
            if (!is_finite($lat) || !is_finite($lon)) continue;
            if (!sounding_point_in_bounds($lat, $lon, $south, $north, $west, $east, $fullWorld)) continue;
            $alt = (float)($sample['alt_m'] ?? 0.0);
            $band = (int)(floor($alt / SOUNDING_DETAIL_BAND_M) * SOUNDING_DETAIL_BAND_M);
            $turnSamples[$band][] = [
                'dir' => (float)($sample['dir'] ?? 0.0),
                'spd' => (float)($sample['spd'] ?? 0.0),
                'id' => $id,
                'tier' => (string)($sample['tier'] ?? 'strict'),
            ];
        }
        foreach ($group['climbs'] ?? [] as $climb) {
            if (!is_array($climb)) continue;
            $ts = (int)($climb['ts'] ?? 0);
            if ($ts < $cutoff || ($until > 0 && $ts > $until)) continue;
            $lat = (float)($climb['lat'] ?? NAN);
            $lon = (float)($climb['lon'] ?? NAN);
            if (!is_finite($lat) || !is_finite($lon)) continue;
            if (!sounding_point_in_bounds($lat, $lon, $south, $north, $west, $east, $fullWorld)) continue;
            $alt = (float)($climb['alt'] ?? NAN);
            if (!is_finite($alt)) continue;
            $climbAlts[] = $alt;
            $climbIds[$id] = true;
        }
    }
    return [$turnSamples, $climbAlts, $climbIds];
}

/**
 * Filter worker-derived samples by great-circle distance from one point.
 * Local wind readings must not be extrapolated beyond the radius that was
 * chosen for the terrain at that point.
 *
 * @return array{0:array<int,array>,1:array<int,float>,2:array<string,true>}
 */
function sounding_detail_samples_for_point(array $detail, float $lat, float $lon, float $radiusKm, int $cutoff, int $until = 0): array {
    $turnSamples = [];
    $climbAlts = [];
    $climbIds = [];
    foreach ($detail['groups'] as $groupId => $group) {
        if (!is_array($group)) continue;
        $id = (string)$groupId;
        foreach ($group['turns'] ?? [] as $sample) {
            if (!is_array($sample)) continue;
            $ts = (int)($sample['ts'] ?? 0);
            if ($ts < $cutoff || ($until > 0 && $ts > $until)) continue;
            $sampleLat = (float)($sample['lat'] ?? NAN);
            $sampleLon = (float)($sample['lon'] ?? NAN);
            if (!is_finite($sampleLat) || !is_finite($sampleLon)) continue;
            if (sounding_haversine_km($lat, $lon, $sampleLat, $sampleLon) > $radiusKm) continue;
            $alt = (float)($sample['alt_m'] ?? 0.0);
            $band = (int)(floor($alt / SOUNDING_DETAIL_BAND_M) * SOUNDING_DETAIL_BAND_M);
            $turnSamples[$band][] = [
                'dir' => (float)($sample['dir'] ?? 0.0),
                'spd' => (float)($sample['spd'] ?? 0.0),
                'id' => $id,
                'tier' => (string)($sample['tier'] ?? 'strict'),
            ];
        }
        foreach ($group['climbs'] ?? [] as $climb) {
            if (!is_array($climb)) continue;
            $ts = (int)($climb['ts'] ?? 0);
            if ($ts < $cutoff || ($until > 0 && $ts > $until)) continue;
            $climbLat = (float)($climb['lat'] ?? NAN);
            $climbLon = (float)($climb['lon'] ?? NAN);
            if (!is_finite($climbLat) || !is_finite($climbLon)) continue;
            if (sounding_haversine_km($lat, $lon, $climbLat, $climbLon) > $radiusKm) continue;
            $alt = (float)($climb['alt'] ?? NAN);
            if (!is_finite($alt)) continue;
            $climbAlts[] = $alt;
            $climbIds[$id] = true;
        }
    }
    return [$turnSamples, $climbAlts, $climbIds];
}

/** Keep only track fixes inside the local wind radius for the computed fallback. */
function sounding_points_within_radius(array $pts, float $lat, float $lon, float $radiusKm): array {
    $inside = [];
    foreach ($pts as $pt) {
        if (!is_array($pt)) continue;
        $ptLat = (float)($pt['lat'] ?? NAN);
        $ptLon = (float)($pt['lon'] ?? NAN);
        if (!is_finite($ptLat) || !is_finite($ptLon)) continue;
        if (sounding_haversine_km($lat, $lon, $ptLat, $ptLon) <= $radiusKm) $inside[] = $pt;
    }
    return $inside;
}
