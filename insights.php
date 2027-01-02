<?php
declare(strict_types=1);

/*
 * Paratracker Insights — read-only rolling 24-hour statistics.
 * Regeneration is done by a 4-hourly cron job (php insights.php --generate).
 * Browser-triggered regeneration via ?fresh=1 is opt-in for local testing only.
 */

// Set to true only on a private test instance. Browser-triggered regeneration
// snapshots the database and can scan 24 hours of tracks, so leave this false
// in production and rely on the 4-hourly cron job instead.
if (!defined('INSIGHTS_ALLOW_WEB_REFRESH')) define('INSIGHTS_ALLOW_WEB_REFRESH', false);

// Security (Dec 2026): the host ignores .htaccess, so the DB must live
// OUTSIDE the web root — an in-webroot sqlite is publicly downloadable.
// Prefer one level above public_html; fall back to the legacy in-webroot
// file while it still exists so the relocation deploy breaks nothing.
$dbFile = (file_exists(__DIR__ . '/../ogn-live.sqlite') || !file_exists(__DIR__ . '/ogn-live.sqlite'))
  ? __DIR__ . '/../ogn-live.sqlite'
  : __DIR__ . '/ogn-live.sqlite';
$cutoff = time() - 86400;
$cacheTtl = 4 * 3600;
$trackGapSeconds = 600; // A gap longer than this starts a new continuous track
$altRecordNearM = 500.0; // A record needs another packet this close to its altitude
$cacheDir = rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache';
$cacheFile = $cacheDir . '/insights_page.html';
$cacheMeta = $cacheDir . '/insights_page.meta.json';
$historyFile = $cacheDir . '/insights_history.json';

// SQLite's 'localtime' modifier follows the process TZ env var, which can differ
// from PHP's timezone. Use an explicit offset in the SQL so hour grouping always
// matches the timezone used for the server-side labels and epoch conversion.
$serverTz = trim((string)@file_get_contents('/etc/timezone'));
if ($serverTz === '' || !in_array($serverTz, timezone_identifiers_list(), true)) $serverTz = 'Asia/Kolkata';
date_default_timezone_set($serverTz);
$tzOffset = (new DateTimeZone($serverTz))->getOffset(new DateTimeImmutable('@' . time()));

$cliGenerate  = PHP_SAPI === 'cli' && in_array('--generate', $_SERVER['argv'] ?? [], true);
$forceGenerate = INSIGHTS_ALLOW_WEB_REFRESH
    && isset($_GET['fresh'])
    && (string)$_GET['fresh'] === '1';
$doGenerate   = $cliGenerate || $forceGenerate;
$generatedAt = time();
$generationStarted = microtime(true);
$genDuration = 0.0;

if (!is_dir($cacheDir)) @mkdir($cacheDir, 0755, true);

// Web requests serve the snapshot unless web refresh is explicitly enabled and ?fresh=1 is requested.
if (!$doGenerate) {
    if (is_readable($cacheFile)) {
        readfile($cacheFile);
        exit;
    }
    http_response_code(503);
    ?><!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Paratracker — Insights</title>
<link rel="stylesheet" href="style.css?v=<?php echo filemtime(__DIR__ . '/style.css'); ?>"></head><body>
<div class="app"><header><div class="brand"><div class="logo">✈</div><div>
<h1>Paratracker — Insights</h1><div class="sub">Waiting for the scheduled refresh</div>
</div><nav style="margin-left:auto;font-size:13px"><a href="./" style="color:var(--accent-ink)">← Tracker</a> · <a href="guide.html" style="color:var(--accent-ink)">📖 Guide</a></nav></div></header><main><div class="ins-page">
<div class="ins-error">No snapshot has been generated yet. The 4-hourly refresh job will create it shortly.</div>
</div></main></div></body></html><?php
    exit;
}

ob_start();
// Generation can scan millions of tracks rows; give it room to finish.
set_time_limit(180);

$OGN_TYPES = [
    1  => 'Glider',
    2  => 'Towplane',
    3  => 'Helicopter',
    4  => 'Parachutist',
    5  => 'Drop plane',
    6  => 'Hang glider',
    7  => 'Paraglider',
    8  => 'Powered',
    9  => 'Jet',
    10 => 'UFO',
    11 => 'Balloon',
    12 => 'Airship',
    13 => 'Drone',
    14 => 'Ground support',
    15 => 'Ground Station',
    16 => 'Ultralight',
];

$FANET_STATUS = [
    0  => 'Other',
    1  => 'Walking',
    2  => 'Vehicle',
    3  => 'Bike',
    4  => 'Boot',
    8  => 'Need a ride',
    9  => 'Landed well',
    12 => 'Need technical support',
    13 => 'Need medical help',
    14 => 'Distress call',
    15 => 'Distress call automatically',
];

function h($v): string { return htmlspecialchars((string)$v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
/**
 * Device hex behind a stored aircraft id - same rule as ogn-sounding.php's
 * callsign_hex_id(): a bare 6-hex id, or a 2-5 letter callsign/relay prefix in
 * front of one (PUR93C7C6 -> 93c7c6). A longer pure-hex id stays itself and ''
 * means no hex can be derived.
 */
function canonical_hex_id(string $id): string {
    $id = strtolower(trim($id));
    if (preg_match('/^[0-9a-f]{6}$/', $id)) return $id;
    if (preg_match('/^[0-9a-f]+$/', $id)) return $id;
    if (preg_match('/^[a-z]{2,5}([0-9a-f]{6})$/', $id, $m)) return $m[1];
    return '';
}
/** Best known name for an aircraft id: exact name row, then the bare hex's. */
function name_for(string $id, array $names): string {
    $l = strtolower($id);
    if ($l !== '' && isset($names[$l])) return (string)$names[$l];
    $hex = canonical_hex_id($l);
    return ($hex !== '' && $hex !== $l && isset($names[$hex])) ? (string)$names[$hex] : '';
}
/** Display label for an aircraft id: stream name, else DDB registration, else the id. */
function aircraft_label(string $id, array $names, array $ddbInfo = []): string {
    $name = name_for($id, $names);
    if ($name !== '') return $name;
    // DDB fallback: registration is a real identity; its callsign field is
    // often just the country prefix ("EL"), still better than nothing.
    $hex = canonical_hex_id($id);
    $d = $ddbInfo[$hex] ?? $ddbInfo[strtolower($id)] ?? null;
    if (is_array($d)) {
        foreach (['registration', 'callsign'] as $k) {
            $v = trim((string)($d[$k] ?? ''));
            if ($v !== '') return $v;
        }
    }
    return strtoupper($id);
}
function n(int|float $v): string { return number_format((int)$v); }
function pct(int $n, int $total): string { return $total > 0 ? number_format($n * 100 / $total, 1) . '%' : '0%'; }
function kpiDelta(int $current, ?int $previous): string {
    if ($previous === null) return '';
    if ($previous === 0) {
        if ($current > 0) {
            return '<span class="ins-delta ins-delta-up">' . h('↑ +' . n($current) . ' vs prior 24h (was 0)') . '</span>';
        }
        return '<span class="ins-delta ins-delta-flat">' . h('→ 0 vs prior 24h (was 0)') . '</span>';
    }
    $change = (int)round(($current - $previous) * 100 / $previous);
    if ($change > 0) {
        return '<span class="ins-delta ins-delta-up">' . h('↑ +' . $change . '% vs prior 24h') . '</span>';
    }
    if ($change < 0) {
        return '<span class="ins-delta ins-delta-down">' . h('↓ ' . abs($change) . '% vs prior 24h') . '</span>';
    }
    return '<span class="ins-delta ins-delta-flat">' . h('→ 0% vs prior 24h') . '</span>';
}

function haversine_km(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $dLat = deg2rad($lat2 - $lat1);
    $dLon = deg2rad($lon2 - $lon1);
    $a = sin($dLat / 2.0) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLon / 2.0) ** 2;
    return 6371.0 * 2.0 * atan2(sqrt($a), sqrt(1.0 - $a));
}

/** Credible ground-speed ceiling (km/h), mirroring the collector's position-jump guard. */
function max_plausible_speed_kmh(int $type): float {
    if (in_array($type, [4, 6, 7, 13], true)) return 250.0;
    if ($type === 1) return 400.0;
    return 1300.0;
}

/** Tracker deep link: #lat,lon,zoom[,address] (resolved relative to /ogn/). */
function tracker_hash_url(?float $lat, ?float $lon, string $address = ''): string {
    if ($lat === null || $lon === null) return '';
    $url = './#' . number_format($lat, 4, '.', '') . ',' . number_format($lon, 4, '.', '') . ',12';
    if ($address !== '') $url .= ',' . rawurlencode($address);
    return $url;
}

/** Keep the per-type record holder together with its winning aircraft id. */
function note_type_record(string $label, string $id, float $value, array &$best, array &$bestId): void {
    if (!isset($best[$label]) || $value > $best[$label]) {
        $best[$label] = $value;
        $bestId[$label] = $id;
    }
}

/** Aircraft type from the latest packet, mirroring collector / frontend logic. */
function detect_aircraft_type(string $raw, string $sym, string $ddbId, array $ddbTypes, array &$packetTypeCounts): int {
    $isStationSym = in_array($sym, ['_', '&', '#', 'r'], true);
    $type = $isStationSym ? 15 : 0;
    if (preg_match('/\bid([0-9a-fA-F]{2})[0-9a-fA-F]{6,8}\b/i', $raw, $im)) {
        $pt = (hexdec($im[1]) >> 2) & 0x0F;
        $packetTypeCounts[$pt] = ($packetTypeCounts[$pt] ?? 0) + 1;
        if (!$isStationSym && $pt > 0) {
            if ($pt === 15 && (preg_match('/\bFNT7[0-9a-f]\b/i', $raw) || preg_match('/^FNT[0-9a-f]{6}>/i', $raw))) {
                $type = 7;
            } elseif ($pt === 7 && preg_match('/^[^>]+>OGADSB\b/i', $raw)) {
                $type = 16;
            } else {
                $type = $pt;
            }
        }
    } elseif ($type === 0) {
        if ($sym === 'g') $type = 7;
        elseif ($sym === "'") $type = 1;
        elseif ($sym === '^') $type = 8;
        elseif ($sym === 'X') $type = 3;
        elseif ($sym === 'O') $type = 11;
    }
    $ddbType = $ddbTypes[$ddbId] ?? '';
    if ($type === 0 && $ddbType !== '' && ctype_digit($ddbType) && (int)$ddbType > 0) {
        $type = (int)$ddbType;
    }
    return $type;
}

function ageText(int $ts): string {
    $s = max(0, time() - $ts);
    if ($s < 60) $txt = $s . 's ago';
    elseif ($s < 3600) $txt = intdiv($s, 60) . 'm ago';
    else $txt = intdiv($s, 3600) . 'h ' . intdiv($s % 3600, 60) . 'm ago';
    // The page is cached for hours, so relative ages are refreshed client-side.
    return '<time class="ins-time-age" data-ts="' . $ts . '">' . h($txt) . '</time>';
}
function localHourEpoch(string $key, string $tz): int {
    try {
        $d = DateTimeImmutable::createFromFormat('!Y-m-d H:i', $key, new DateTimeZone($tz));
        return $d ? $d->getTimestamp() : 0;
    } catch (Throwable $e) {
        return 0;
    }
}

function barRow(string $label, int $count, int $total, string $color = 'var(--accent)', string $sub = '', array $subLinks = []): string {
    $w = $total > 0 ? min(100.0, $count * 100 / $total) : 0.0;
    $subHtml = $sub !== '' ? h($sub) : '';
    foreach ($subLinks as $link) {
        if ($subHtml !== '') $subHtml .= ' · ';
        $subHtml .= '<a class="ins-bar-link" href="' . h($link['url']) . '" title="' . h($link['title'] ?? '') . '">' . h($link['text']) . '</a>';
    }
    return '<div class="ins-bar-row">'
        . '<div class="ins-bar-label">' . h($label) . '</div>'
        . '<div class="ins-bar-track"><div class="ins-bar-fill" style="width:' . number_format($w, 2) . '%;background:' . h($color) . '"></div></div>'
        . '<div class="ins-bar-value">' . n($count) . '</div>'
        . ($subHtml !== '' ? '<div class="ins-bar-sub">' . $subHtml . '</div>' : '')
        . '</div>';
}

function simpleTable(array $headers, array $rows): string {
    if (!$rows) return '<div class="ins-empty">No data in the last 24 hours.</div>';
    $out = '<div class="ins-table-wrap"><table class="ins-table"><thead><tr>';
    foreach ($headers as $hd) $out .= '<th>' . h($hd) . '</th>';
    $out .= '</tr></thead><tbody>';
    foreach ($rows as $r) {
        $out .= '<tr>';
        foreach ($r as $cell) $out .= '<td>' . $cell . '</td>';
        $out .= '</tr>';
    }
    return $out . '</tbody></table></div>';
}

function sectionCard(string $title, string $subtitle, string $body, string $span = '', string $id = ''): string {
    return '<section class="ins-card' . ($span !== '' ? ' ins-span-' . $span : '') . '"'
        . ($id !== '' ? ' id="' . h($id) . '"' : '') . '>'
        . '<div class="ins-card-head"><h2>' . h($title) . '</h2><span class="ins-card-sub">' . h($subtitle) . '</span></div>'
        . '<div class="ins-card-body">' . $body . '</div></section>';
}

/** Server-time H:i for an epoch-ms value ('' when absent). */
function insCompTime($ms): string {
    $ms = (int)($ms ?? 0);
    return $ms > 0 ? date('H:i', intdiv($ms, 1000)) : '';
}

/** Compact duration: 12m34s / 1h02m. */
function insCompDur(float $sec): string {
    $sec = max(0, (int)round($sec));
    $h = intdiv($sec, 3600); $m = intdiv($sec % 3600, 60); $s = $sec % 60;
    return $h > 0 ? $h . 'h' . str_pad((string)$m, 2, '0', STR_PAD_LEFT) . 'm'
        : $m . 'm' . str_pad((string)$s, 2, '0', STR_PAD_LEFT) . 's';
}

function insCompTpLabel(array $tps, int $idx): string {
    $name = trim((string)($tps[$idx]['name'] ?? ''));
    return $name !== '' ? $name : 'TP' . $idx;
}

/** Poster donut for the goal fraction. */
function insCompDonut(int $goal, int $total): string {
    $total = max(1, $total);
    $c = 2 * M_PI * 30;
    $dash = $c * max(0.0, min(1.0, $goal / $total));
    return '<svg width="74" height="74" viewBox="0 0 74 74" role="img" aria-label="Goal rate ' . $goal . '/' . $total . '">'
        . '<circle cx="37" cy="37" r="30" fill="none" stroke="#24313d" stroke-width="9"/>'
        . '<circle cx="37" cy="37" r="30" fill="none" stroke="#22c55e" stroke-width="9" stroke-dasharray="'
        . number_format($dash, 1) . ' ' . number_format($c, 1) . '" transform="rotate(-90 37 37)"/>'
        . '<text x="37" y="41" text-anchor="middle" fill="currentColor" font-size="14" font-weight="bold">' . $goal . '/' . $total . '</text></svg>';
}

/** Shared x-scale + hour gridlines for the comp timelines (epoch ms). */
function insCompTimelineScale(array $rows, array $seedPilots): array {
    $t0 = 0; $t1 = 0;
    foreach ($rows as $r) {
        foreach (['startedAtMs', 'finishedAtMs', 'landedAtMs'] as $k) {
            $v = (int)($r[$k] ?? 0);
            if ($v > 0) { $t0 = $t0 === 0 ? $v : min($t0, $v); $t1 = max($t1, $v); }
        }
    }
    foreach ($seedPilots as $sp) {
        $v = (int)($sp['lastSeenMs'] ?? 0);
        if ($v > 0) { $t0 = $t0 === 0 ? $v : min($t0, $v); $t1 = max($t1, $v); }
    }
    if ($t0 === 0 || $t1 <= $t0) return [];
    return [$t0, $t1];
}

function insCompHourGrid(int $t0, int $t1, callable $x, int $yTop, int $yBase): string {
    $out = '';
    for ($t = (int)(ceil($t0 / 3600000) * 3600000); $t <= $t1; $t += 3600000) {
        $gx = number_format($x($t), 1);
        $out .= '<line x1="' . $gx . '" y1="' . $yTop . '" x2="' . $gx . '" y2="' . $yBase . '" stroke="#24313d" stroke-width="1"/>'
            . '<text x="' . $gx . '" y="' . ($yBase + 16) . '" fill="#8fa3b0" font-size="10" text-anchor="middle">' . date('H:i', intdiv($t, 1000)) . '</text>';
    }
    return $out;
}

/** T1: cumulative-goal wave with goal dots on the curve, landings on the baseline. */
function insCompTimelineWave(array $rows, array $goals): string {
    $scale = insCompTimelineScale($rows, []);
    if (!$scale || !$goals) return '';
    [$t0, $t1] = $scale;
    $W = 640; $H = 168; $L = 10; $R = 630; $base = 130; $top = 18;
    $x = static fn($ms) => $L + ($ms - $t0) / ($t1 - $t0) * ($R - $L);
    $pts = number_format($x($t0), 1) . ',' . $base;
    $cy = (float)$base; $n = count($goals); $dots = '';
    foreach ($goals as $i => $g) {
        $gx = $x((int)$g['finishedAtMs']);
        $pts .= ' ' . number_format($gx, 1) . ',' . number_format($cy, 1);
        $cy = $base - (($i + 1) / $n) * ($base - $top);
        $pts .= ' ' . number_format($gx, 1) . ',' . number_format($cy, 1);
        $dots .= '<circle cx="' . number_format($gx, 1) . '" cy="' . number_format($cy, 1) . '" r="3.5" fill="#22c55e"/>';
    }
    $pts .= ' ' . $R . ',' . number_format($cy, 1);
    $land = '';
    foreach ($rows as $r) {
        if (($r['status'] ?? '') === 'landed' && !empty($r['landedAtMs'])) {
            $land .= '<circle cx="' . number_format($x((int)$r['landedAtMs']), 1) . '" cy="' . $base . '" r="3" fill="#94a3b8"/>';
        }
    }
    return '<svg class="comp-ins-svg" viewBox="0 0 ' . $W . ' ' . $H . '" role="img" aria-label="Cumulative goals timeline">'
        . insCompHourGrid($t0, $t1, $x, $top, $base)
        . '<polyline points="' . $pts . '" fill="none" stroke="#22c55e" stroke-width="3"/>' . $land . $dots
        . '<line x1="' . $L . '" y1="' . $base . '" x2="' . $R . '" y2="' . $base . '" stroke="#334155" stroke-width="2"/>'
        . '<text x="' . $L . '" y="' . ($base + 16) . '" fill="#8fa3b0" font-size="10">first start</text>'
        . '<text x="' . $R . '" y="' . ($base + 16) . '" fill="#8fa3b0" font-size="10" text-anchor="end">last goal</text></svg>'
        . '<div class="comp-ins-legend"><span style="color:#22c55e">▬</span> cumulative goals · <span style="color:#22c55e">●</span> goal · <span style="color:#94a3b8">●</span> landed out</div>';
}

/** T2: swimlanes — one dot per pilot event, lane per outcome, shared clock. */
function insCompTimelineLanes(array $rows, array $seedPilots, array $goals): string {
    $scale = insCompTimelineScale($rows, $seedPilots);
    if (!$scale) return '';
    [$t0, $t1] = $scale;
    $W = 640; $H = 178; $L = 118; $R = 630; $base = 140;
    $x = static fn($ms) => $L + ($ms - $t0) / ($t1 - $t0) * ($R - $L);
    $lanes = [36, 82, 128];
    $dot = static fn($ms, $y, $fill) => '<circle cx="' . number_format($x((int)$ms), 1) . '" cy="' . $y . '" r="3.5" fill="' . $fill . '"/>';
    $out = '<svg class="comp-ins-svg" viewBox="0 0 ' . $W . ' ' . $H . '" role="img" aria-label="Outcome lanes timeline">';
    $out .= insCompHourGrid($t0, $t1, $x, 12, $base);
    foreach ([['GOAL', $lanes[0], '#4ade80'], ['LANDED', $lanes[1], '#94a3b8'], ['STILL OUT', $lanes[2], '#38bdf8']] as [$label, $y, $col]) {
        $out .= '<text x="8" y="' . ($y + 4) . '" fill="' . $col . '" font-size="11" font-weight="bold">' . $label . '</text>'
            . '<line x1="' . $L . '" y1="' . $y . '" x2="' . $R . '" y2="' . $y . '" stroke="#24313d" stroke-width="1"/>';
    }
    foreach ($goals as $g) if (!empty($g['finishedAtMs'])) $out .= $dot($g['finishedAtMs'], $lanes[0], '#22c55e');
    foreach ($rows as $r) {
        $st = (string)($r['status'] ?? '');
        if ($st === 'landed' && !empty($r['landedAtMs'])) $out .= $dot($r['landedAtMs'], $lanes[1], '#94a3b8');
        elseif ($st === 'started') {
            $addr = strtolower((string)($r['address'] ?? ''));
            $when = (int)($seedPilots[$addr]['lastSeenMs'] ?? 0) ?: (int)($r['startedAtMs'] ?? 0);
            if ($when > 0) $out .= $dot($when, $lanes[2], '#38bdf8');
        }
    }
    $out .= '<line x1="' . $L . '" y1="' . $base . '" x2="' . $R . '" y2="' . $base . '" stroke="#334155" stroke-width="2"/></svg>';
    $out .= '<div class="comp-ins-legend">One dot per pilot event on a shared clock — still-out dots sit at their last recorded fix.</div>';
    return $out;
}

/** Schematic task map: route, landing spots by outcome, furthest landing from goal. */
function insCompMap(array $task, array $rows, array $seedPilots): string {
    $tps = [];
    foreach (($task['turnpoints'] ?? []) as $i => $tp) {
        if (is_array($tp) && is_numeric($tp['lat'] ?? null) && is_numeric($tp['lon'] ?? null)) {
            $tps[(int)$i] = [(float)$tp['lat'], (float)$tp['lon']];
        }
    }
    if (count($tps) < 2) return '';
    ksort($tps);
    $goalIdx = (int)($task['goalIndex'] ?? (count($task['turnpoints'] ?? []) - 1));
    if (!isset($tps[$goalIdx])) $goalIdx = max(array_keys($tps));
    [$goalLat, $goalLon] = $tps[$goalIdx];
    $minLat = $maxLat = $goalLat; $minLon = $maxLon = $goalLon;
    $dots = [];
    foreach ($rows as $r) {
        $addr = strtolower((string)($r['address'] ?? ''));
        $sp = $seedPilots[$addr] ?? null;
        if (!$sp || !is_numeric($sp['lastLat'] ?? null) || !is_numeric($sp['lastLon'] ?? null)) continue;
        $lat = (float)$sp['lastLat']; $lon = (float)$sp['lastLon'];
        $dots[] = [$lat, $lon, (string)($r['status'] ?? ''), (string)($r['name'] ?? $addr)];
        $minLat = min($minLat, $lat); $maxLat = max($maxLat, $lat);
        $minLon = min($minLon, $lon); $maxLon = max($maxLon, $lon);
    }
    foreach ($tps as [$lat, $lon]) {
        $minLat = min($minLat, $lat); $maxLat = max($maxLat, $lat);
        $minLon = min($minLon, $lon); $maxLon = max($maxLon, $lon);
    }
    if (!$dots) return '';
    $padLat = max(0.01, ($maxLat - $minLat) * 0.06); $padLon = max(0.01, ($maxLon - $minLon) * 0.06);
    $minLat -= $padLat; $maxLat += $padLat; $minLon -= $padLon; $maxLon += $padLon;
    $W = 640; $H = 230; $pad = 14;
    $X = static fn($lon) => $pad + ($lon - $minLon) / max(1e-9, $maxLon - $minLon) * ($W - 2 * $pad);
    $Y = static fn($lat) => $H - $pad - ($lat - $minLat) / max(1e-9, $maxLat - $minLat) * ($H - 2 * $pad);
    $route = '';
    foreach ($tps as [$lat, $lon]) $route .= number_format($X($lon), 1) . ',' . number_format($Y($lat), 1) . ' ';
    $out = '<svg class="comp-ins-svg" viewBox="0 0 ' . $W . ' ' . $H . '" role="img" aria-label="Task map with landing spots">';
    $out .= '<polyline points="' . trim($route) . '" fill="none" stroke="#e2e8f0" stroke-width="2" stroke-dasharray="5 4" opacity="0.85"/>';
    $furthest = null; $furthestKm = -1.0;
    foreach ($dots as [$lat, $lon, $st, $nm]) {
        $col = $st === 'goal' ? '#22c55e' : ($st === 'landed' ? '#ef4444' : '#38bdf8');
        $out .= '<circle cx="' . number_format($X($lon), 1) . '" cy="' . number_format($Y($lat), 1) . '" r="3.5" fill="' . $col . '" opacity="0.9"/>';
        if ($st === 'landed') {
            $d = haversine_km($goalLat, $goalLon, $lat, $lon);
            if ($d > $furthestKm) { $furthestKm = $d; $furthest = $nm; }
        }
    }
    $firstIdx = min(array_keys($tps));
    $out .= '<circle cx="' . number_format($X($tps[$firstIdx][1]), 1) . '" cy="' . number_format($Y($tps[$firstIdx][0]), 1) . '" r="5" fill="#38bdf8"/>'
        . '<circle cx="' . number_format($X($goalLon), 1) . '" cy="' . number_format($Y($goalLat), 1) . '" r="7" fill="none" stroke="#22c55e" stroke-width="3"/></svg>';
    $out .= '<div class="comp-ins-legend"><span style="color:#22c55e">●</span> goal · <span style="color:#ef4444">●</span> landed out · <span style="color:#38bdf8">●</span> still out — dashed line is the task route'
        . ($furthest !== null ? ' · furthest landing from goal: <b>' . h($furthest) . '</b> (' . number_format($furthestKm, 0) . ' km)' : '') . '</div>';
    return $out;
}

/** Tier-2 track aggregates for the comp pilots: max altitude + best sustained climb. */
function insCompTrackStats(PDO $pdo, array $rows, int $fromSec, int $toSec): array {
    $stats = [];
    if ($fromSec <= 0 || $toSec <= $fromSec || !$rows) return $stats;
    $byAddr = [];
    foreach ($rows as $r) $byAddr[strtolower((string)($r['address'] ?? ''))] = true;
    $series = [];
    $fetch = static function (string $sql, array $params, string $addrCol, bool $ms) use (&$series, $byAddr, $pdo): void {
        try {
            $st = $pdo->prepare($sql);
            $st->execute($params);
            foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $p) {
                $addr = strtolower((string)$p[$addrCol]);
                if (!isset($byAddr[$addr]) || !is_numeric($p['alt'] ?? null)) continue;
                $series[$addr][] = [$ms ? (int)$p['ts_ms'] : (int)$p['ts'] * 1000, (float)$p['alt']];
            }
        } catch (Throwable $e) { /* table shape drift: tier-2 stats are best-effort */ }
    };
    $addrs = array_keys($byAddr);
    $in = implode(',', array_fill(0, count($addrs), '?'));
    $fetch("SELECT address AS a, ts_ms, alt FROM flymaster_tracks WHERE ts_ms >= ? AND ts_ms <= ? AND UPPER(address) IN ($in) ORDER BY address, ts_ms",
        array_merge([$fromSec * 1000, $toSec * 1000], array_map('strtoupper', $addrs)), 'a', true);
    $fetch("SELECT id AS a, ts, alt FROM tracks WHERE ts >= ? AND ts <= ? AND LOWER(id) IN ($in) ORDER BY id, ts",
        array_merge([$fromSec, $toSec], $addrs), 'a', false);
    foreach ($series as $addr => $pts) {
        if (count($pts) < 2) continue;
        $maxAlt = 0.0; $best = null;
        foreach ($pts as $p) $maxAlt = max($maxAlt, $p[1]);
        $n = count($pts);
        for ($i = 0; $i < $n; $i++) {
            $bestJ = -1; $bestErr = PHP_INT_MAX;
            for ($j = $i + 1; $j < $n; $j++) {
                $dt = $pts[$j][0] - $pts[$i][0];
                if ($dt > 60000) break;
                if ($dt < 15000) continue;
                $err = abs($dt - 30000);
                if ($err < $bestErr) { $bestErr = $err; $bestJ = $j; }
            }
            if ($bestJ > 0) {
                $slope = ($pts[$bestJ][1] - $pts[$i][1]) / (($pts[$bestJ][0] - $pts[$i][0]) / 1000);
                if ($best === null || $slope > $best) $best = $slope;
            }
        }
        $stats[$addr] = ['maxAlt' => $maxAlt, 'bestClimb' => $best];
    }
    return $stats;
}

/** One final-results comp rendered as graphical insight cards ('' when nothing final). */
function insCompCard(array $comp, array $res, ?PDO $pdo): string {
    $rows = [];
    foreach (($res['rows'] ?? []) as $r) if (is_array($r)) $rows[] = $r;
    if (!$rows) return '';
    $task = json_decode((string)($comp['task_json'] ?? ''), true);
    $task = is_array($task) ? $task : [];
    $tps = is_array($task['turnpoints'] ?? null) ? $task['turnpoints'] : [];
    $summary = is_array($res['summary'] ?? null) ? $res['summary'] : ['goal' => 0, 'landed' => 0, 'started' => 0, 'armed' => 0, 'total' => count($rows)];
    $ovr = json_decode((string)($comp['pilot_overrides_json'] ?? ''), true);
    $rosterTotal = is_array($ovr) ? count(is_array($ovr['add'] ?? null) ? $ovr['add'] : []) : 0;
    if ($rosterTotal < (int)$summary['total']) $rosterTotal = (int)$summary['total'];
    $seedPilots = [];
    foreach (($res['seed']['pilots'] ?? []) as $addr => $sp) {
        if (is_array($sp)) $seedPilots[strtolower((string)$addr)] = $sp;
    }
    $nameOf = static fn(array $r): string => trim((string)($r['name'] ?? '')) !== '' ? (string)$r['name'] : (string)($r['address'] ?? '');
    $goals = array_values(array_filter($rows, static fn($r) => ($r['status'] ?? '') === 'goal' && !empty($r['finishedAtMs'])));
    usort($goals, static fn($a, $b) => ((int)$a['finishedAtMs']) <=> ((int)$b['finishedAtMs']));
    $winner = $goals[0] ?? null;

    // Poster headline: donut + winner + margin.
    $body = '<div class="comp-ins-poster">' . insCompDonut((int)$summary['goal'], $rosterTotal);
    if ($winner) {
        $body .= '<div><div class="comp-ins-big">' . h($nameOf($winner)) . '</div>'
            . '<div class="comp-ins-sub">winner · ' . number_format((float)($winner['avgKmh'] ?? 0), 1) . ' km/h average'
            . (isset($goals[1]) ? ' · ' . insCompDur(((int)$goals[1]['finishedAtMs'] - (int)$winner['finishedAtMs']) / 1000) . ' ahead of 2nd' : '')
            . ' · goal ' . insCompTime($winner['finishedAtMs']) . '</div></div>';
    }
    $starts = array_filter(array_map(static fn($r) => (int)($r['startedAtMs'] ?? 0), $rows));
    $ends = [];
    foreach ($rows as $r) foreach (['finishedAtMs', 'landedAtMs'] as $k) if (!empty($r[$k])) $ends[] = (int)$r[$k];
    if ($starts && $ends) {
        $body .= '<div class="comp-ins-sub">task window ' . insCompDur((max($ends) - min($starts)) / 1000)
            . ' (' . insCompTime(min($starts)) . ' first start → ' . insCompTime(max($ends)) . ' last event)</div>';
    }
    $body .= '</div>';

    // Attrition by leg: landings grouped by last turnpoint reached, then the goal bar.
    $buckets = [];
    foreach ($rows as $r) {
        if (($r['status'] ?? '') === 'landed') {
            $idx = (int)($r['tpIndexReached'] ?? 0);
            $buckets[$idx] = ($buckets[$idx] ?? 0) + 1;
        }
    }
    ksort($buckets);
    $maxBucket = max([1, (int)$summary['goal'], ...array_values($buckets ?: [0])]);
    $attr = '';
    foreach ($buckets as $idx => $c) {
        $attr .= barRow('Landed after ' . insCompTpLabel($tps, (int)$idx), (int)$c, $maxBucket, (int)$idx >= 2 ? '#f59e0b' : '#38bdf8');
    }
    if ((int)$summary['goal'] > 0) $attr .= barRow('Made goal', (int)$summary['goal'], $maxBucket, '#22c55e');
    if ($attr !== '') $body .= '<div class="comp-ins-h">Where the task broke people</div>' . $attr;

    // TP leaders + lead changes (from per-TP arrival times).
    $tpTimes = [];
    foreach ($rows as $r) {
        foreach (($r['tpReachedAtMs'] ?? []) as $idx => $v) {
            $idx = (int)$idx; $v = (float)$v;
            if ($v <= 0) continue;
            $sec = $v > 1e11 ? $v / 1000 : $v;
            if (!isset($tpTimes[$idx]) || $sec < $tpTimes[$idx][0]) $tpTimes[$idx] = [$sec, $nameOf($r)];
        }
    }
    ksort($tpTimes);
    if ($tpTimes) {
        $seq = []; $changes = 0; $prev = null;
        foreach ($tpTimes as $idx => [$sec, $nm]) {
            $seq[] = '<b>' . h(insCompTpLabel($tps, (int)$idx)) . '</b> ' . h($nm) . ' (' . date('H:i', (int)$sec) . ')';
            if ($prev !== null && $prev !== $nm) $changes++;
            $prev = $nm;
        }
        $body .= '<div class="comp-ins-h">Who led</div><div class="comp-ins-leaders">'
            . implode(' → ', $seq) . ($changes > 0 ? ' · <b>' . $changes . ' lead change' . ($changes === 1 ? '' : 's') . '</b>' : ' · wire-to-wire') . '</div>';
    }

    // Timelines T1 + T2.
    $wave = insCompTimelineWave($rows, $goals);
    if ($wave !== '') $body .= '<div class="comp-ins-h">Cumulative goals</div>' . $wave;
    $lanes = insCompTimelineLanes($rows, $seedPilots, $goals);
    if ($lanes !== '') $body .= '<div class="comp-ins-h">Outcome lanes</div>' . $lanes;

    // Map (needs seed positions).
    $map = insCompMap($task, $rows, $seedPilots);
    if ($map !== '') $body .= '<div class="comp-ins-h">Where the day ended</div>' . $map;

    // Fastest time on each leg.
    $legBest = [];
    foreach ($rows as $r) {
        $times = [];
        foreach (($r['tpReachedAtMs'] ?? []) as $idx => $v) {
            $v = (float)$v;
            if ($v > 0) $times[(int)$idx] = $v > 1e11 ? $v / 1000 : $v;
        }
        ksort($times);
        $keys = array_keys($times);
        for ($i = 1; $i < count($keys); $i++) {
            $d = $times[$keys[$i]] - $times[$keys[$i - 1]];
            if ($d <= 0) continue;
            $leg = $keys[$i - 1] . '>' . $keys[$i];
            if (!isset($legBest[$leg]) || $d < $legBest[$leg][0]) $legBest[$leg] = [$d, $nameOf($r)];
        }
    }
    if ($legBest) {
        $maxLeg = max(array_map(static fn($v) => $v[0], $legBest));
        ksort($legBest);
        $legHtml = '';
        foreach ($legBest as $leg => [$d, $nm]) {
            [$a, $b] = array_map('intval', explode('>', $leg));
            $legHtml .= barRow(insCompTpLabel($tps, $a) . ' → ' . insCompTpLabel($tps, $b), (int)round($d), max(1, (int)round($maxLeg)), '#a78bfa', $nm . ' · ' . insCompDur($d));
        }
        $body .= '<div class="comp-ins-h">Fastest on each leg</div>' . $legHtml;
    }

    // Landings by hour.
    $hourBuckets = [];
    foreach ($rows as $r) {
        if (!(($r['status'] ?? '') === 'landed') || empty($r['landedAtMs'])) continue;
        $hourBuckets[date('H', intdiv((int)$r['landedAtMs'], 1000))] = ($hourBuckets[date('H', intdiv((int)$r['landedAtMs'], 1000))] ?? 0) + 1;
    }
    if (count($hourBuckets) > 1) {
        ksort($hourBuckets);
        $mh = max($hourBuckets);
        $hh = '';
        foreach ($hourBuckets as $hour => $c) $hh .= barRow($hour . ':00', (int)$c, $mh, '#f59e0b');
        $body .= '<div class="comp-ins-h">Landings by hour</div>' . $hh;
    }

    // Day extremes (results rows).
    $ext = [];
    $pick = static function (callable $keep, callable $val, callable $fmt) use ($rows, $nameOf): ?array {
        $bestR = null; $bestV = null;
        foreach ($rows as $r) {
            if (!$keep($r)) continue;
            $v = $val($r);
            if ($v === null || !is_numeric($v)) continue;
            if ($bestV === null || $v > $bestV) { $bestV = $v; $bestR = $r; }
        }
        return $bestR ? [$nameOf($bestR), $fmt($bestV)] : null;
    };
    $rowsExt = [];
    $add = static function (string $label, ?array $hit) use (&$rowsExt): void {
        if ($hit) $rowsExt[] = [h($label), h($hit[0]), h($hit[1])];
    };
    $add('Fastest average (goal)', $pick(static fn($r) => ($r['status'] ?? '') === 'goal', static fn($r) => $r['avgKmh'] ?? null, static fn($v) => number_format((float)$v, 1) . ' km/h'));
    $add('Longest flight', $pick(static fn($r) => !empty($r['startedAtMs']) && (!empty($r['finishedAtMs']) || !empty($r['landedAtMs'])),
        static fn($r) => (((int)($r['finishedAtMs'] ?? 0) ?: (int)($r['landedAtMs'] ?? 0)) - (int)$r['startedAtMs']) / 1000, static fn($v) => insCompDur((float)$v)));
    $add('Furthest out (no goal)', $pick(static fn($r) => ($r['status'] ?? '') !== 'goal', static fn($r) => $r['bestMadeKm'] ?? null, static fn($v) => number_format((float)$v, 1) . ' km'));
    $add('Latest starter to goal', $pick(static fn($r) => ($r['status'] ?? '') === 'goal', static fn($r) => $r['startedAtMs'] ?? null, static fn($v) => insCompTime($v)));
    $add('Fastest final glide (ESS→goal)', $pick(static fn($r) => ($r['status'] ?? '') === 'goal' && !empty($r['essAtMs']) && !empty($r['finishedAtMs']),
        static fn($r) => -(((int)$r['finishedAtMs'] - (int)$r['essAtMs']) / 1000), static fn($v) => insCompDur(-(float)$v)));
    $firstOut = null; $lastDown = null;
    foreach ($rows as $r) {
        if (($r['status'] ?? '') !== 'landed' || empty($r['landedAtMs'])) continue;
        if (!$firstOut || (int)$r['landedAtMs'] < (int)$firstOut['landedAtMs']) $firstOut = $r;
        if (!$lastDown || (int)$r['landedAtMs'] > (int)$lastDown['landedAtMs']) $lastDown = $r;
    }
    if ($firstOut) $rowsExt[] = ['First pilot out', h($nameOf($firstOut)), h(insCompTime($firstOut['landedAtMs']) . ' landed')];
    if ($lastDown) $rowsExt[] = ['Last pilot down', h($nameOf($lastDown)), h(insCompTime($lastDown['landedAtMs']) . ' landed')];

    // Tier-2 track aggregates: highest altitude + best sustained climb.
    $sw = $res['source_window'] ?? [];
    $trackStats = $pdo ? insCompTrackStats($pdo, $rows, (int)($sw['from'] ?? 0), (int)($sw['to'] ?? 0)) : [];
    if ($trackStats) {
        $bestAlt = null; $bestClimb = null;
        foreach ($trackStats as $addr => $st) {
            $r = null;
            foreach ($rows as $cand) if (strtolower((string)$cand['address']) === $addr) { $r = $cand; break; }
            if (!$r) continue;
            if ($st['maxAlt'] > 0 && (!$bestAlt || $st['maxAlt'] > $bestAlt[1])) $bestAlt = [$nameOf($r), $st['maxAlt']];
            if ($st['bestClimb'] !== null && (!$bestClimb || $st['bestClimb'] > $bestClimb[1])) $bestClimb = [$nameOf($r), $st['bestClimb']];
        }
        if ($bestAlt) $rowsExt[] = ['Highest altitude', h($bestAlt[0]), h(n((int)round($bestAlt[1])) . ' m')];
        if ($bestClimb) $rowsExt[] = ['Best sustained climb (≥20 s)', h($bestClimb[0]), h(number_format($bestClimb[1], 1) . ' m/s')];
    }
    if ($rowsExt) $body .= '<div class="comp-ins-h">Day extremes</div>' . simpleTable(['Feat', 'Pilot', 'Value'], $rowsExt);

    $taskName = trim((string)($comp['name'] ?? '')) !== '' ? (string)$comp['name'] : (string)($task['name'] ?? 'Competition');
    $builtAt = (int)($comp['results_built_at'] ?? 0);
    return sectionCard('🏁 ' . $taskName, 'final results' . ($builtAt > 0 ? ' · built ' . date('Y-m-d H:i', $builtAt) : ''), $body);
}

/** Race-insights section: graphical cards for finalised competitions (last 24 h). */
function insCompInsightsHtml(PDO $pdo): string {
    try {
        $st = $pdo->query('SELECT name, task_json, results_json, results_built_at, pilot_overrides_json FROM competitions'
            . ' WHERE results_built_at > ' . (time() - 86400) . ' ORDER BY results_built_at DESC LIMIT 4');
        $comps = $st->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) { return ''; }
    $out = ''; $rendered = 0;
    foreach ($comps as $r) {
        if ($rendered >= 2) break;
        try {
            $res = json_decode((string)$r['results_json'], true);
            if (!is_array($res) || empty($res['final']) || empty($res['rows']) || !is_array($res['rows'])) continue;
            $html = insCompCard($r, $res, $pdo);
        } catch (Throwable $e) { continue; }
        if ($html === '') continue;
        $out .= $html; $rendered++;
    }
    return $out === '' ? '' : '<h3 class="ins-section" id="race">Race insights — final results</h3>' . $out;
}

/** Rows for a top-flights table, shared by the overall and per-type leaderboards. */
function top_flight_rows(array $records, array $posById, array $names, array $ddbInfo, array $typeById, array $ognTypes, bool $withType, string $metric): array {
    $rows = [];
    foreach ($records as $id => $value) {
        $pos = $posById[$id] ?? [null, null];
        $url = tracker_hash_url($pos[0], $pos[1], $id);
        $label = h(aircraft_label($id, $names, $ddbInfo));
        // Tooltip carries the registered name when one exists, with the raw id
        // kept as reference for cross-checking against OGN records.
        $known = name_for($id, $names);
        $tip = h($known !== '' ? ($known . ' · ' . strtoupper($id)) : strtoupper($id));
        $nameHtml = $url !== ''
            ? '<a href="' . h($url) . '" title="Show ' . $tip . ' on the tracker">' . $label . '</a>'
            : $label;
        $row = [$nameHtml];
        if ($withType) {
            $tt = $typeById[$id] ?? 0;
            $row[] = h($ognTypes[$tt] ?? ($tt > 0 ? 'Type ' . $tt : 'Unknown'));
        }
        $row[] = '<span class="num">' . ($metric === 'altitude'
            ? n(round($value)) . ' m'
            : number_format($value, 1) . ' km') . '</span>';
        $rows[] = $row;
    }
    return $rows;
}

/** Horizontally scrollable bar chart. $data = [[label or [date, hour], value, tooltip, epoch], ...] */
function scrollChart(array $data, string $c1, string $c2, int $visible = 8): string {
    if (!$data) return '<div class="ins-empty">No data in the last 24 hours.</div>';
    $max = 0;
    foreach ($data as $d) $max = max($max, (int)$d[1]);
    if ($max <= 0) $max = 1;
    $out = '<div class="ins-scroll-chart" data-visible="' . $visible . '"><div class="ins-chart-cols">';
    foreach ($data as $d) {
        [$label, $value] = $d;
        $lines = is_array($label) ? array_values($label) : [$label];
        $date = (string)($lines[0] ?? '');
        $hour = (string)($lines[1] ?? '');
        $tip = $d[2] ?? ($date . ' ' . $hour . ': ' . n($value));
        $epoch = (int)($d[3] ?? 0);
        $bh = max(2, $value / $max * 100);
        $peak = (int)$value === $max ? ' ins-col-peak' : '';
        $out .= '<div class="ins-col' . $peak . '"' . ($epoch > 0 ? ' data-ts="' . $epoch . '"' : '') . ' title="' . h($tip) . '">'
            . '<div class="ins-col-plot">'
            . '<div class="ins-col-val">' . h($value) . '</div>'
            . '<div class="ins-col-bar" style="height:' . number_format($bh, 2) . '%;background:linear-gradient(180deg,' . h($c1) . ',' . h($c2) . ')"></div>'
            . '</div>'
            . '<div class="ins-col-date">' . h($date) . '</div>'
            . '<div class="ins-col-hour">' . h($hour) . '</div>'
            . '</div>';
    }
    return $out . '</div></div>';
}

// Defaults keep the fatal page well-formed if generation fails before meta load.
$dataUpdated = 0;
$nextRefreshAt = $generatedAt + $cacheTtl;

try {
    if (!file_exists($dbFile)) throw new RuntimeException('Database file not found.');

    // Work from a consistent snapshot in /tmp (tmpfs): the live DB is on a slow
    // disk, and a 3.7M-row tracks scan otherwise blows the 60s FastCGI timeout.
    // But /tmp is RAM: snapshotting a multi-GB DB against a hard LVE memory
    // limit can OOM the worker, so only do it when the copy comfortably fits
    // the free space there; otherwise read the live DB directly (slower, and a
    // timeout just leaves the cached page in place).
    $dbSize = (int)@filesize($dbFile);
    $tmpFree = (int)@disk_free_space(sys_get_temp_dir());
    $snapshotFile = null;
    if ($dbSize > 0 && $tmpFree > 0 && $dbSize * 2 < $tmpFree) {
        $snapshotFile = sys_get_temp_dir() . '/ogn_insights_snapshot_' . bin2hex(random_bytes(6)) . '.sqlite';
        register_shutdown_function(static function () use ($snapshotFile) { @unlink($snapshotFile); });
        $src = new SQLite3($dbFile, SQLITE3_OPEN_READONLY);
        $dst = new SQLite3($snapshotFile, SQLITE3_OPEN_READWRITE | SQLITE3_OPEN_CREATE);
        if (!$src->backup($dst)) {
            $dst->close(); $src->close(); @unlink($snapshotFile); $snapshotFile = null;
        } else {
            $dst->close();
            $src->close();
        }
    }
    $pdo = new PDO('sqlite:' . ($snapshotFile ?? $dbFile), null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);

    $meta = [];
    foreach ($pdo->query('SELECT key, value FROM meta') as $r) $meta[$r['key']] = $r['value'];
    $dataUpdated = (int)($meta['updated'] ?? 0);

    // Cron runs every 4 hours, so the next refresh is one interval from now.
    $nextRefreshAt = $generatedAt + $cacheTtl;

    // ---- Aircraft (last known position per ID, 24h) -----------------------
    $aircraft = $pdo->prepare('SELECT id, ddb_id, lat, lon, raw, timestamp, is_emergency FROM aircraft WHERE timestamp >= :cutoff');
    $aircraft->execute([':cutoff' => $cutoff]);
    $aircraftRows = $aircraft->fetchAll(PDO::FETCH_ASSOC);
    $aircraftTotal = count($aircraftRows);

    // DDB type lookup by ddb_id, plus the identity fields used as a label
    // fallback when no stream name is known.
    $ddbTypes = [];
    $ddbInfo = [];
    foreach ($pdo->query('SELECT id, aircraft_type, callsign, registration FROM ddb') as $r) {
        $key = strtolower((string)$r['id']);
        $ddbTypes[$key] = (string)$r['aircraft_type'];
        $ddbInfo[$key] = ['callsign' => (string)$r['callsign'], 'registration' => (string)$r['registration']];
    }
    $ddbKnown = 0;

    // Names table ( aircraft id -> display name ) for "identified" count.
    $names = [];
    foreach ($pdo->query('SELECT id, name FROM names') as $r) $names[strtolower((string)$r['id'])] = (string)$r['name'];

    // Raw packet / last-known-position lookup (avoid N+1 queries below).
    $rawById = [];
    $posById = [];
    foreach ($aircraftRows as $r) {
        $rid = strtolower((string)$r['id']);
        $rawById[$rid] = (string)$r['raw'];
        $posById[$rid] = [(float)$r['lat'], (float)$r['lon']];
    }

    // Max altitude per aircraft in the rolling window is computed by the merged
    // track scan below (one ordered pass feeds it, the hourly traffic and the
    // unique-aircraft count instead of three separate full scans).
    // Ignore lone altitude samples, and records not supported by another packet
    // from the same aircraft within 500 m of the record altitude (spike filter)
    // is applied by the merged scan.

    $typeCounts = [];       // aircraft only (ground stations excluded)
    $typeById = [];         // aircraft id -> resolved type (used by the distance guard)
    $typeMaxAlt = [];       // highest altitude seen per aircraft type
    $typeMaxAltId = [];     // aircraft that reached it
    $typeMaxDist = [];      // longest plausibly-travelled distance per type
    $typeMaxDistId = [];    // aircraft that flew it
    $stationCounts = [];    // type 15 / station symbols
    $networkCounts = [];    // packet source network, all aircraft-table rows
    $fanetCounts = [];      // unique aircraft per FANET status from latest packet
    $emergencyCount = 0;
    $noAltCount = 0;
    $identifiedCount = 0;
    $packetTypeCounts = [];

    foreach ($aircraftRows as $row) {
        $raw = (string)$row['raw'];
        $sym = '';
        if (preg_match('/(\d{6})h(\d{2})(\d{2}\.\d+)([NS])(.)(\d{3})(\d{2}\.\d+)([EW])(.)/', $raw, $bm)) {
            $sym = $bm[9];
        }
        // Receiver / source network.
        if (preg_match('/^[^>]+>([^,]+)/', $raw, $m)) {
            $net = strtoupper($m[1]);
            $networkCounts[$net] = ($networkCounts[$net] ?? 0) + 1;
        }

        // Packet-derived type + DDB fallback (mirrors collector / frontend logic).
        $id = strtolower((string)$row['id']);
        $ddbId = strtolower((string)$row['ddb_id']);
        $ddbType = $ddbTypes[$ddbId] ?? '';
        if ($ddbId !== '' && $ddbType !== '') $ddbKnown++;
        $type = detect_aircraft_type($raw, $sym, $ddbId, $ddbTypes, $packetTypeCounts);
        $typeById[$id] = $type;
        if (name_for($id, $names) !== '') $identifiedCount++;

        if ($type === 15) {
            $stationCounts['Ground station'] = ($stationCounts['Ground station'] ?? 0) + 1;
        } else {
            $label = $OGN_TYPES[$type] ?? ($type > 0 ? 'Type ' . $type : 'Unknown');
            $typeCounts[$label] = ($typeCounts[$label] ?? 0) + 1;
            // Records are only for aircraft still inside the 24h aircraft window.
            // Deferred: the merged track scan below fills $altByAircraft.
            if (isset($posById[$id])) $pendingAltRecords[] = [$label, $id];
        }

        if ((int)$row['is_emergency'] === 1) $emergencyCount++;
        if (!preg_match('/\/A=-?\d{6}/', $raw)) $noAltCount++;

        // FANET status from the latest packet for this aircraft.
        if (preg_match('/\bFNT([17])([0-9a-f])\b/i', $raw, $fm)) {
            if ($fm[1] === '1') {
                $st = 'Airborne';
            } else {
                $nib = (int)hexdec($fm[2]);
                $st = $FANET_STATUS[$nib] ?? ('Other status (FNT7' . strtoupper($fm[2]) . ')');
            }
            $fanetCounts[$st] = ($fanetCounts[$st] ?? 0) + 1;
        }
    }

    // Longest single continuous track per aircraft (not the sum of separate flights).
    // A time gap or an implausible hop ends the current track; the next fix starts a new one.
    // The per-hop speed guard mirrors the collector so corrupt jumps cannot inflate the result.
    $distByAircraft = [];
    $distCur = [];
    // Pull a little history before the window so a track that started earlier
    // can be recognised and excluded: only tracks with both ends inside the
    // 24h window count as records.
    $hasPreWindowStmt = $pdo->prepare('SELECT 1 FROM tracks WHERE ts < :cutoff LIMIT 1');
    $hasPreWindowStmt->execute([':cutoff' => $cutoff]);
    $trackLookbackCutoff = $hasPreWindowStmt->fetchColumn() === false
        ? $cutoff
        : $cutoff - $trackGapSeconds;
    $trackStmt = $pdo->prepare('SELECT id, ts, lat, lon, alt FROM tracks WHERE ts >= :cutoff ORDER BY id, ts');
    $trackStmt->execute([':cutoff' => $trackLookbackCutoff]);
    // One ordered pass feeds three stats that used to be three separate full
    // scans: altitude records (per-id max + spike filter), hourly traffic and
    // the unique-aircraft count. Rows are ordered by (id, ts), so each id's
    // hours are monotonic and COUNT(DISTINCT id) per hour is exact.
    $altByAircraft = [];
    $hourAc = []; $hourPts = []; $hourMax = [];
    $lastHourById = [];
    $trackIdsSeen = [];
    $altCurId = null; $altBuf = [];
    $flushAltSamples = function () use (&$altCurId, &$altBuf, &$altByAircraft, $altRecordNearM) {
        if ($altCurId === null || count($altBuf) < 2) return;
        $ma = max($altBuf);
        $near = 0;
        foreach ($altBuf as $sampleAlt) if (abs($sampleAlt - $ma) <= $altRecordNearM) $near++;
        if ($near >= 2) $altByAircraft[$altCurId] = (float)$ma;
    };
    $distPrev = [];
    $preWindow = [];
    $inWindow = [];
    $trackStartsInWindow = [];
    while ($tr = $trackStmt->fetch(PDO::FETCH_ASSOC)) {
        $tid = strtolower((string)$tr['id']);
        $tts = (int)$tr['ts'];
        $tlat = (float)$tr['lat'];
        $tlon = (float)$tr['lon'];
        if ($tid !== $altCurId) { $flushAltSamples(); $altCurId = $tid; $altBuf = []; }
        if ($tts < $cutoff) {
            $preWindow[$tid] = ['ts' => $tts, 'lat' => $tlat, 'lon' => $tlon];
            continue;
        }
        $trackIdsSeen[$tid] = true;
        if ($tr['alt'] !== null) $altBuf[] = (float)$tr['alt'];
        $hb = intdiv($tts + $tzOffset, 3600);
        $hourPts[$hb] = ($hourPts[$hb] ?? 0) + 1;
        if ($tr['alt'] !== null) $hourMax[$hb] = max($hourMax[$hb] ?? -1e12, (float)$tr['alt']);
        if (($lastHourById[$tid] ?? -1) !== $hb) { $lastHourById[$tid] = $hb; $hourAc[$hb] = ($hourAc[$hb] ?? 0) + 1; }
        if (!isset($inWindow[$tid])) {
            $inWindow[$tid] = true;
            $startsInWindow = true;
            $pre = $preWindow[$tid] ?? null;
            if ($pre !== null) {
                $dt = max(0, $tts - $pre['ts']);
                $km = haversine_km($pre['lat'], $pre['lon'], $tlat, $tlon);
                $allowedKm = max_plausible_speed_kmh($typeById[$tid] ?? 0) * $dt / 3600.0 + 2.0;
                if ($dt <= $trackGapSeconds && $km <= $allowedKm) $startsInWindow = false;
            }
            $trackStartsInWindow[$tid] = $startsInWindow;
            $distPrev[$tid] = ['ts' => $tts, 'lat' => $tlat, 'lon' => $tlon];
            continue;
        }
        $p = $distPrev[$tid] ?? null;
        if ($p !== null) {
            $dt = max(0, $tts - $p['ts']);
            // Stationary hovers are common; skip the trig when the fix has not
            // moved far enough to matter (~11 m) inside the same gap.
            if ($dt <= $trackGapSeconds &&
                abs($tlat - $p['lat']) < 0.0001 && abs($tlon - $p['lon']) < 0.0001) {
                $distPrev[$tid] = ['ts' => $tts, 'lat' => $tlat, 'lon' => $tlon];
                continue;
            }
            $km = haversine_km($p['lat'], $p['lon'], $tlat, $tlon);
            $allowedKm = max_plausible_speed_kmh($typeById[$tid] ?? 0) * $dt / 3600.0 + 2.0;
            if ($km > $allowedKm || $dt > $trackGapSeconds) {
                // Close the current track, but only keep it if it began inside the window.
                if ($trackStartsInWindow[$tid]) {
                    $distByAircraft[$tid] = max($distByAircraft[$tid] ?? 0.0, $distCur[$tid] ?? 0.0);
                }
                $distCur[$tid] = 0.0;
                $trackStartsInWindow[$tid] = true;
                if ($km > $allowedKm) continue; // corrupt hop: skip it, keep last valid point
                if ($dt > $trackGapSeconds) continue; // gap: the track restarts at this point, do not credit the jump
            }
            $distCur[$tid] = ($distCur[$tid] ?? 0.0) + $km;
        }
        $distPrev[$tid] = ['ts' => $tts, 'lat' => $tlat, 'lon' => $tlon];
    }
    foreach ($distCur as $tid => $km) {
        if (!($trackStartsInWindow[$tid] ?? false)) continue;
        $distByAircraft[$tid] = max($distByAircraft[$tid] ?? 0.0, $km);
    }
    $flushAltSamples();
    // Hourly traffic, unique aircraft and max altitude from the merged pass
    // (the three separate full scans are gone).
    $hourly = [];
    ksort($hourAc);
    foreach ($hourAc as $hb => $ac) $hourly[] = [gmdate('Y-m-d H:00', $hb * 3600), $ac, $hourPts[$hb] ?? 0];
    $trackAircraft = count($trackIdsSeen);
    $trackPoints = array_sum($hourPts);
    $maxAlt = $hourMax ? max($hourMax) : null;
    // Type altitude records deferred from the aircraft rollup above.
    foreach ($pendingAltRecords as [$label, $pid]) {
        if (!isset($posById[$pid]) || !isset($altByAircraft[$pid])) continue;
        note_type_record($label, $pid, $altByAircraft[$pid], $typeMaxAlt, $typeMaxAltId);
    }
    $pendingAltRecords = [];
    foreach ($distByAircraft as $tid => $km) {
        if (!isset($posById[$tid])) continue; // outside the 24h aircraft window
        $tt = $typeById[$tid] ?? 0;
        if ($tt === 15) continue;
        $label = $OGN_TYPES[$tt] ?? ($tt > 0 ? 'Type ' . $tt : 'Unknown');
        note_type_record($label, $tid, $km, $typeMaxDist, $typeMaxDistId);
    }

    // Paragliders, gliders and hang gliders get their own leaderboard cards.
    $featuredFlightTypes = [
        7 => 'Top paraglider flights (24h)',
        1 => 'Top glider flights (24h)',
        6 => 'Top hang glider flights (24h)',
    ];
    $featuredTypeIds = array_keys($featuredFlightTypes);

    // Overall leaderboards use the same filtered records as the per-type links
    // above, but leave the three featured types to their dedicated cards.
    $topDistance = [];
    foreach ($distByAircraft as $tid => $km) {
        $tt = (int)($typeById[$tid] ?? 0);
        if (!isset($posById[$tid]) || $tt === 15 || in_array($tt, $featuredTypeIds, true)) continue;
        $topDistance[$tid] = $km;
    }
    arsort($topDistance, SORT_NUMERIC);
    $topDistance = array_slice($topDistance, 0, 10, true);

    $topAltitude = [];
    foreach ($altByAircraft as $tid => $alt) {
        $tt = (int)($typeById[$tid] ?? 0);
        if (!isset($posById[$tid]) || $tt === 15 || in_array($tt, $featuredTypeIds, true)) continue;
        $topAltitude[$tid] = $alt;
    }
    arsort($topAltitude, SORT_NUMERIC);
    $topAltitude = array_slice($topAltitude, 0, 10, true);

    // Same 24h, plausibility-filtered records, split out per featured type.
    $topFlightsByType = [];
    foreach ($featuredFlightTypes as $typeId => $title) {
        $distance = [];
        foreach ($distByAircraft as $tid => $km) {
            if (!isset($posById[$tid]) || (int)($typeById[$tid] ?? 0) !== $typeId) continue;
            $distance[$tid] = $km;
        }
        arsort($distance, SORT_NUMERIC);
        $altitude = [];
        foreach ($altByAircraft as $tid => $alt) {
            if (!isset($posById[$tid]) || (int)($typeById[$tid] ?? 0) !== $typeId) continue;
            $altitude[$tid] = $alt;
        }
        arsort($altitude, SORT_NUMERIC);
        $topFlightsByType[$typeId] = [
            'title'    => $title,
            'distance' => array_slice($distance, 0, 10, true),
            'altitude' => array_slice($altitude, 0, 10, true),
        ];
    }

    arsort($typeCounts);
    arsort($stationCounts);
    arsort($networkCounts);
    arsort($fanetCounts);

    // ---- Stations ---------------------------------------------------------
    $stationRows = $pdo->prepare('SELECT id, lat, lon, max_km, farthest_id, farthest_ts, updated, heard_24h FROM stations WHERE updated >= :cutoff');
    $stationRows->execute([':cutoff' => $cutoff]);
    $stations = $stationRows->fetchAll(PDO::FETCH_ASSOC);
    $stationTotal = count($stations);

    $stationNetworks = [];
    $stationRoles = [];
    $stationsWithWeather = 0;
    $farthest = [];
    $staleStations = 0;
    foreach ($stations as $s) {
        $id = strtolower((string)$s['id']);
        $raw = $rawById[$id] ?? '';
        if ($raw !== '' && preg_match('/^[^>]+>([^,]+)/', $raw, $m)) {
            $net = strtoupper($m[1]);
            $stationNetworks[$net] = ($stationNetworks[$net] ?? 0) + 1;
        } else {
            $stationNetworks['Unknown'] = ($stationNetworks['Unknown'] ?? 0) + 1;
        }
        $sym = '';
        if ($raw !== '' && preg_match('/(\d{6})h(\d{2})(\d{2}\.\d+)([NS])(.)(\d{3})(\d{2}\.\d+)([EW])(.)/', $raw, $bm)) $sym = $bm[9];
        if ($sym === '_') $role = 'Weather station';
        elseif ($sym === '&') $role = 'OGN receiver';
        elseif ($sym === '#') $role = 'APRS station';
        elseif ($sym === 'r') $role = 'Receive-only station';
        else $role = 'Other station';
        $stationRoles[$role] = ($stationRoles[$role] ?? 0) + 1;

        if ((float)$s['max_km'] > 0) $farthest[] = $s;
        if ((int)$s['updated'] < time() - 3600) $staleStations++;
    }
    arsort($stationNetworks);
    arsort($stationRoles);
    usort($farthest, fn($a, $b) => (float)$b['max_km'] <=> (float)$a['max_km']);
    $farthest = array_slice($farthest, 0, 10);

    // Station weather presence.
    $wxStmt = $pdo->prepare('SELECT wx_json FROM station_weather WHERE updated >= :cutoff');
    $wxStmt->execute([':cutoff' => $cutoff]);
    $wxRows = $wxStmt->fetchAll(PDO::FETCH_COLUMN);
    $stationsWithWeather = count($wxRows);
    $wxStats = ['temp' => 0, 'pressure' => 0, 'wind' => 0, 'gust' => 0, 'humidity' => 0];
    $temps = []; $pressures = []; $winds = [];
    foreach ($wxRows as $j) {
        $w = json_decode((string)$j, true);
        if (!is_array($w)) continue;
        if (isset($w['tempC']) && $w['tempC'] !== null) { $wxStats['temp']++; $temps[] = (float)$w['tempC']; }
        if (isset($w['pressureHpa']) && $w['pressureHpa'] !== null) { $wxStats['pressure']++; $pressures[] = (float)$w['pressureHpa']; }
        if (isset($w['spdKmh']) && $w['spdKmh'] !== null) { $wxStats['wind']++; $winds[] = (float)$w['spdKmh']; }
        if (isset($w['gustKmh']) && $w['gustKmh'] !== null) $wxStats['gust']++;
        if (isset($w['humidityPct']) && $w['humidityPct'] !== null) $wxStats['humidity']++;
    }

    // ---- Receivers by aircraft heard --------------------------------------
    $topReceivers = [];
    foreach ($pdo->query('SELECT station_id, COUNT(*) AS n, MAX(last_ts) AS last_ts FROM station_heard GROUP BY station_id ORDER BY n DESC LIMIT 12') as $r) {
        $topReceivers[] = $r;
    }

    // ---- Alerts -----------------------------------------------------------
    $alerts = [];
    foreach ($pdo->query('SELECT status, COUNT(*) AS n, MAX(last_ts) AS last_ts FROM alerts GROUP BY status ORDER BY n DESC') as $r) {
        $status = (string)$r['status'];
        $colon = strpos($status, ':');
        if ($colon !== false) $status = trim(substr($status, 0, $colon));
        $alerts[$status] = ($alerts[$status] ?? 0) + (int)$r['n'];
    }
    arsort($alerts);
    $alertAircraft = (int)$pdo->query('SELECT COUNT(DISTINCT id) FROM alerts')->fetchColumn();

    // ---- Thermals ---------------------------------------------------------
    $thStmt = $pdo->prepare('SELECT COUNT(*) FROM thermals WHERE ts >= :cutoff');
    $thStmt->execute([':cutoff' => $cutoff]);
    $thermalTotal = (int)$thStmt->fetchColumn();
    $thermalCells = [];
    $tcStmt = $pdo->prepare('SELECT ROUND(lat,1) la, ROUND(lon,1) lo, COUNT(*) n FROM thermals WHERE ts >= :cutoff GROUP BY la, lo ORDER BY n DESC LIMIT 10');
    $tcStmt->execute([':cutoff' => $cutoff]);
    foreach ($tcStmt as $r) $thermalCells[] = $r;

    // ---- Competitions (shared tasks, 24h) ---------------------------------
    $compRows = [];
    $compTotal = 0;
    try {
        $compStmt = $pdo->prepare('SELECT id,name,starts_at,ends_at,turnpoint_count,distance_km,created_at,expires_at FROM competitions WHERE expires_at >= :now ORDER BY starts_at DESC, created_at DESC LIMIT 50');
        $compStmt->execute([':now' => $generatedAt]);
        foreach ($compStmt as $r) $compRows[] = $r;
        $compTotal = count($compRows);
    } catch (Throwable $e) {
        // Table may not exist yet; keep insights healthy.
        $compRows = [];
        $compTotal = 0;
    }

    // ---- Misc counts ------------------------------------------------------
    $ddbTotal = (int)$pdo->query('SELECT COUNT(*) FROM ddb')->fetchColumn();
    $namesTotal = (int)$pdo->query('SELECT COUNT(*) FROM names')->fetchColumn();
    $telStmt = $pdo->prepare('SELECT COUNT(*) FROM telemetry WHERE timestamp >= :cutoff');
    $telStmt->execute([':cutoff' => $cutoff]);
    $telemetryTotal = (int)$telStmt->fetchColumn();

    // ---- Rolling history for 24h KPI deltas -------------------------------
    $linksTotal = (int)$pdo->query('SELECT COUNT(*) FROM station_heard')->fetchColumn();
    $currentSnapshot = [
        'ts'           => $generatedAt,
        'aircraft'     => $aircraftTotal,
        'track_points' => $trackPoints,
        'stations'     => $stationTotal,
        'thermals'     => $thermalTotal,
        'links'        => $linksTotal,
        'alerts'       => $alertAircraft,
    ];
    $history = [];
    if (is_readable($historyFile)) {
        $decoded = json_decode((string)@file_get_contents($historyFile), true);
        if (is_array($decoded)) $history = $decoded;
    }
    $previous = null;
    $bestDiff = null;
    foreach ($history as $entry) {
        if (!is_array($entry) || !isset($entry['ts'])) continue;
        $age = $generatedAt - (int)$entry['ts'];
        if ($age < 20 * 3600 || $age > 28 * 3600) continue;
        $diff = abs($age - 86400);
        if ($bestDiff === null || $diff < $bestDiff) {
            $previous = $entry;
            $bestDiff = $diff;
        }
    }
    $history[] = $currentSnapshot;
    $keepAfter = $generatedAt - 7 * 86400;
    $history = array_values(array_filter($history, static function ($entry) use ($keepAfter): bool {
        return is_array($entry) && isset($entry['ts']) && (int)$entry['ts'] >= $keepAfter;
    }));
    usort($history, static fn($a, $b): int => (int)$a['ts'] <=> (int)$b['ts']);
    $tmpHistory = $historyFile . '.tmp';
    @file_put_contents($tmpHistory, json_encode($history), LOCK_EX);
    @rename($tmpHistory, $historyFile);
    $prevVal = static function (string $key) use ($previous): ?int {
        return ($previous !== null && isset($previous[$key])) ? (int)$previous[$key] : null;
    };

} catch (Throwable $e) {
    http_response_code(500);
    $fatal = $e->getMessage();
}
$genDuration = microtime(true) - $generationStarted;
?>
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Cache-Control" content="no-store">
<title>Paratracker — Insights</title>
<link rel="stylesheet" href="style.css?v=<?php echo filemtime(__DIR__ . '/style.css'); ?>">
<style>
  header{cursor:default}
  main{display:block!important}
  .ins-headline{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px;justify-content:space-between;margin-bottom:10px}
  .ins-headline h2{font-size:20px;margin:0}
  .ins-headline p{margin:3px 0 0;color:var(--muted);font-size:12px}
  .ins-refresh{font-size:12px;color:var(--muted);text-decoration:none;border:1px solid var(--line);border-radius:8px;padding:7px 10px;background:var(--control-bg)}
  .ins-refresh:hover{border-color:var(--accent);color:var(--text)}
  .ins-status-state{display:inline-flex;align-items:center;gap:7px}
  .ins-head-links{display:inline-flex;align-items:center;gap:6px}
  .ins-gen{display:inline-block;font-size:11px;color:var(--muted);background:var(--panel2);border:1px solid var(--line);border-radius:999px;padding:4px 9px;margin-left:6px;white-space:nowrap}
  .ins-nav{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
  .ins-nav a{font-size:11px;color:var(--muted);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:5px 11px;background:var(--control-bg)}
  .ins-nav a:hover{color:var(--text);border-color:var(--accent)}
  .ins-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(165px,100%),1fr));gap:10px;margin-bottom:12px}
  .ins-kpis-secondary{grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));margin-bottom:18px}
  .ins-kpi{background:var(--panel);border:1px solid var(--line);border-radius:11px;padding:13px 14px}
  .ins-kpi-hero{padding:16px 18px;border-color:#2a4354}
  .ins-kpi-label{color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.6px;font-weight:700}
  .ins-kpi-value{font-size:25px;font-weight:800;line-height:1.2;margin-top:4px;color:var(--text)}
  .ins-kpi-hero .ins-kpi-value{font-size:32px}
  .ins-kpis-secondary .ins-kpi{padding:10px 12px}
  .ins-kpis-secondary .ins-kpi-value{font-size:20px}
  .ins-kpis-secondary .ins-kpi-sub{font-size:10px}
  .ins-kpi-sub{font-size:11px;color:#b7c7d2;margin-top:3px}
  .ins-delta{display:inline-block;margin-left:5px;padding:1px 5px;border:1px solid currentColor;border-radius:999px;font-size:9px;font-weight:700;white-space:nowrap;vertical-align:1px}
  .ins-delta-up{color:var(--accent);background:var(--up-bg)}
  .ins-delta-down{color:var(--down-red);background:var(--danger-bg)}
  .ins-delta-flat{color:var(--muted);background:var(--table-line)}
  .ins-grid{display:grid;grid-template-columns:1fr;gap:12px;align-items:start}
  .ins-section{grid-column:1/-1;font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--muted);margin:6px 0 -2px;padding-bottom:6px;border-bottom:1px solid var(--line);scroll-margin-top:12px}
  .comp-ins-poster{display:flex;gap:18px;align-items:center;flex-wrap:wrap}
  .comp-ins-big{font-size:22px;font-weight:800;line-height:1.15}
  .comp-ins-sub{color:var(--muted);font-size:12px}
  .comp-ins-h{font-size:11px;text-transform:uppercase;letter-spacing:1px;color:var(--muted);margin:16px 0 6px}
  .comp-ins-svg{width:100%;height:auto;display:block}
  .comp-ins-legend{font-size:11px;color:var(--muted);margin-top:4px}
  .comp-ins-leaders{font-size:12px;color:#d8e4eb;line-height:1.5}
  .ins-card{background:var(--panel);border:1px solid var(--line);border-radius:11px;overflow:hidden;min-width:0}
  .ins-card-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:11px 14px;border-bottom:1px solid var(--line);background:#14202b}
  .ins-card-head h2{font-size:13px;margin:0;font-weight:800}
  .ins-card-sub{font-size:10px;color:var(--muted);white-space:nowrap}
  .ins-card-body{padding:11px 14px 14px}
  .ins-bar-row{display:grid;grid-template-columns:minmax(210px,290px) minmax(70px,1fr) 58px;gap:9px;row-gap:1px;align-items:center;margin:7px 0;font-size:12px}
  .ins-bar-label{min-width:0;white-space:normal;color:#d8e4eb}
  .ins-bar-sub{grid-column:1/-1;color:var(--muted);font-size:10px;line-height:1.35;white-space:normal}
  .ins-bar-link{color:var(--accent);text-decoration:none;border-bottom:1px dotted var(--accent)}
  .ins-bar-link:hover{color:#fff;border-bottom-color:#fff}
  .ins-bar-track{height:8px;border-radius:5px;background:#223442;overflow:hidden;max-width:180px}
  .ins-bar-fill{height:100%;border-radius:5px;min-width:2px}
  .ins-bar-value{text-align:right;font-weight:700;font-variant-numeric:tabular-nums}
  .dot.warn{background:var(--yellow)}
  .ins-table-wrap{overflow-x:auto}
  .ins-table{border-collapse:collapse;width:100%;font-size:12px}
  .ins-table th{text-align:left;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.4px;padding:6px 8px;border-bottom:1px solid var(--line)}
  .ins-table td{padding:6px 8px;border-bottom:1px solid #22313e;white-space:nowrap}
  .ins-table a{color:var(--accent);text-decoration:none}
  .ins-table a:hover{text-decoration:underline}
  .ins-table tr:last-child td{border-bottom:0}
  .ins-table td.num,.ins-table th.num{text-align:right;font-variant-numeric:tabular-nums}
  .ins-empty{color:var(--muted);font-size:12px;padding:8px 0}
  .ins-note{font-size:11px;color:var(--muted);margin:10px 0 0;line-height:1.5}
  .ins-note--spaced{margin-top:16px}
  .ins-scroll-hint{display:inline-block;font-size:11px;color:var(--accent);background:var(--card-head);border:1px solid var(--line);border-radius:999px;padding:3px 9px;margin-top:8px}
  .ins-scroll-chart{overflow-x:auto;overflow-y:hidden;margin-top:6px;padding-bottom:3px;scrollbar-color:var(--line) var(--panel);scrollbar-width:thin;touch-action:pan-x pan-y;overscroll-behavior-x:contain}
  .ins-scroll-chart::-webkit-scrollbar{height:8px}
  .ins-scroll-chart::-webkit-scrollbar-thumb{background:var(--line);border-radius:5px}
  .ins-chart-cols{display:flex;gap:3px;width:max-content;align-items:flex-end}
  .ins-col{flex:0 0 72px;display:flex;flex-direction:column;align-items:center;gap:3px;min-width:0}
  .ins-col-plot{height:140px;width:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;border-bottom:1px solid var(--line);background:repeating-linear-gradient(to top,transparent 0,transparent 69px,#22313e 69px,#22313e 70px)}
  .ins-col-val{font-size:11px;color:var(--text);height:14px;line-height:14px;white-space:nowrap}
  .ins-col-peak .ins-col-val{color:#fff;font-weight:800}
  .ins-col-peak .ins-col-bar{box-shadow:0 0 12px #57d3b066}
  .ins-col-bar{width:100%;border-radius:3px 3px 0 0;min-height:2px}
  .ins-col-date{font-size:10px;color:var(--muted);line-height:1.1;white-space:nowrap}
  .ins-col-hour{font-size:10px;color:#b7c7d2;font-weight:600;line-height:1.1;white-space:nowrap}
  .ins-split{display:grid;grid-template-columns:1fr 1fr;gap:18px}
  .ins-split h3{font-size:11px;margin:0 0 6px;color:var(--muted);text-transform:uppercase;letter-spacing:.5px}
  @media(max-width:800px){
    /* Insights header: two clean rows instead of an overlapping brand and status. */
    body > header{position:static;display:grid;grid-template-columns:minmax(0,1fr);align-items:start;gap:8px;padding:calc(10px + env(safe-area-inset-top,0px)) 12px 10px}
    body > header .brand{min-width:0;flex:none;gap:8px;align-items:center}
    body > header .brand>div:last-child{min-width:0}
    body > header .logo{height:34px;font-size:26px;line-height:1}
    body > header h1{font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:0}
    body > header .sub{font-size:11px;line-height:1.35;white-space:normal}
    body > header .status{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;width:100%;padding-top:8px;border-top:1px solid var(--line);white-space:normal;font-size:12px}
    body > header .status .dot{flex:0 0 8px}
    body > header .status-updated{font-size:11px}
    body > header .ins-head-links{margin-left:auto}
    body > header .ins-refresh{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:6px 11px;font-size:11px;line-height:1.2}
    .ins-split{grid-template-columns:1fr}
    .ins-nav{margin-bottom:12px}
    .ins-col-val{font-size:12px}
    .ins-col-date,.ins-col-hour{font-size:11px}
  }
  @media(max-width:480px){
    .ins-page{padding:10px}
    .ins-nav{gap:5px}
    .ins-nav a{padding:8px 12px;font-size:12px}
    .ins-gen{display:none}
    .ins-headline h2{font-size:18px}
    .ins-headline .sub{font-size:11px}
    .ins-kpi-hero{padding:13px 14px}
    .ins-kpi-hero .ins-kpi-value{font-size:27px}
    .ins-section{margin-top:10px}
    .ins-bar-row{grid-template-columns:minmax(150px,210px) minmax(40px,1fr) 50px;gap:6px;row-gap:1px;font-size:11px}
    .ins-bar-track{max-width:120px}
    .ins-table{font-size:11px}
    .ins-table th,.ins-table td{padding:5px 6px}
  }
  @media (orientation: landscape) and (max-height: 480px){
    body > header{display:flex!important;flex-wrap:wrap;align-items:center;gap:6px 10px;position:static;padding:calc(6px + env(safe-area-inset-top,0px)) 12px 6px}
    body > header .brand{flex:1 1 auto;min-width:0}
    body > header .logo{height:26px;font-size:22px}
    body > header .status{flex:0 1 auto;width:auto;padding-top:0;border-top:0;gap:4px 8px}
  }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="logo">✈</div>
    <div>
      <h1>Paratracker — Insights</h1>
      <div class="sub">Rolling 24-hour snapshot · regenerated every 4 hours</div>
    </div>
  </div>
  <div class="status" id="insStatus" data-data-ts="<?php echo $dataUpdated; ?>" data-gen-ts="<?php echo $generatedAt; ?>">
    <span class="ins-status-state"><span class="dot <?php echo isset($fatal) ? 'error' : 'live'; ?>"></span><span id="insStatusText"><?php echo isset($fatal) ? 'Unavailable' : 'Snapshot OK'; ?></span></span>
    <span class="status-updated" id="insStatusAge">
      <?php if ($dataUpdated > 0): ?>data @ <time class="ins-time" data-ts="<?php echo $dataUpdated; ?>"><?php echo h(date('H:i', $dataUpdated)); ?></time><?php else: ?>no data timestamp<?php endif; ?>
    </span>
    <span class="ins-head-links"><a class="ins-refresh" href="./">← Tracker</a><a class="ins-refresh" href="guide.html">📖 Guide</a></span>
  </div>
</header>

<main>
<div class="ins-page">
<?php if (isset($fatal)): ?>
  <div class="ins-error"><b>Unable to load insights.</b><br><?php echo h($fatal); ?></div>
<?php else: ?>

  <div class="ins-headline">
    <div>
      <h2>Network &amp; traffic summary</h2>
      <p>Window: last 24 hours · <time class="ins-time ins-time-dt" data-ts="<?php echo $cutoff; ?>"><?php echo h(date('Y-m-d H:i', $cutoff)); ?></time> → <time class="ins-time ins-time-dt" data-ts="<?php echo $generatedAt; ?>"><?php echo h(date('Y-m-d H:i', $generatedAt)); ?></time> (<span class="ins-tz-note">server time</span>)</p>
    </div>
    <div class="sub">Snapshot generated <time class="ins-time ins-time-dt" data-ts="<?php echo $generatedAt; ?>"><?php echo h(date('Y-m-d H:i', $generatedAt)); ?></time> · next refresh <time class="ins-time" data-ts="<?php echo $nextRefreshAt; ?>"><?php echo h(date('H:i', $nextRefreshAt)); ?></time><span class="ins-gen">built in <?php echo number_format($genDuration, 1); ?>s</span></div>
  </div>

  <?php $compInsightsHtml = insCompInsightsHtml($pdo); ?>
  <nav class="ins-nav">
    <?php if ($compInsightsHtml !== ''): ?><a href="#race">Race insights</a><?php endif; ?><a href="#traffic">Traffic</a><a href="#network">Network</a><a href="#environment">Environment</a><a href="#quality">Data quality</a>
  </nav>

  <div class="ins-kpis">
    <div class="ins-kpi ins-kpi-hero"><div class="ins-kpi-label">Unique aircraft</div><div class="ins-kpi-value"><?php echo n($aircraftTotal); ?></div><div class="ins-kpi-sub"><?php echo n($trackAircraft); ?> with track data<?php echo kpiDelta($aircraftTotal, $prevVal('aircraft')); ?></div></div>
    <div class="ins-kpi ins-kpi-hero"><div class="ins-kpi-label">Track points</div><div class="ins-kpi-value"><?php echo n($trackPoints); ?></div><div class="ins-kpi-sub"><?php echo $maxAlt !== null ? 'max altitude ' . n(round($maxAlt)) . ' m' : 'altitude n/a'; ?><?php echo kpiDelta($trackPoints, $prevVal('track_points')); ?></div></div>
    <div class="ins-kpi ins-kpi-hero"><div class="ins-kpi-label">Ground stations</div><div class="ins-kpi-value"><?php echo n($stationTotal); ?></div><div class="ins-kpi-sub"><?php echo n($stationsWithWeather); ?> reporting weather<?php echo kpiDelta($stationTotal, $prevVal('stations')); ?></div></div>
    <div class="ins-kpi ins-kpi-hero"><div class="ins-kpi-label">Thermal samples</div><div class="ins-kpi-value"><?php echo n($thermalTotal); ?></div><div class="ins-kpi-sub">gliders / paragliders only<?php echo kpiDelta($thermalTotal, $prevVal('thermals')); ?></div></div>
  </div>

  <div class="ins-kpis ins-kpis-secondary">
    <div class="ins-kpi"><div class="ins-kpi-label">Station ↔ aircraft links</div><div class="ins-kpi-value"><?php echo n($linksTotal); ?></div><div class="ins-kpi-sub">reception pairs in 24h</div></div>
    <div class="ins-kpi"><div class="ins-kpi-label">Identified</div><div class="ins-kpi-value"><?php echo n($identifiedCount); ?></div><div class="ins-kpi-sub"><?php echo pct($identifiedCount, max(1, $aircraftTotal)); ?> have a stream name</div></div>
    <div class="ins-kpi"><div class="ins-kpi-label">DDB metadata</div><div class="ins-kpi-value"><?php echo n($ddbKnown); ?></div><div class="ins-kpi-sub">of <?php echo n($ddbTotal); ?> catalogue records</div></div>
    <div class="ins-kpi"><div class="ins-kpi-label">Alerts / emergencies</div><div class="ins-kpi-value"><?php echo n($alertAircraft); ?></div><div class="ins-kpi-sub"><?php echo n($emergencyCount); ?> emergency-flagged packets<?php echo kpiDelta($alertAircraft, $prevVal('alerts')); ?></div></div>
  </div>

  <div class="ins-grid">
    <?php
    // One restrained palette: cool tones for traffic, green/blue for network, warm for environment.
    $colors = ['var(--accent)', '#38bdf8', '#a78bfa', '#34d399', '#f5c451', '#fb923c', '#60a5fa', '#f07878', '#e879f9', '#94a3b8'];

    echo $compInsightsHtml;

    echo '<h3 class="ins-section" id="traffic">Traffic</h3>';

    $typeTotal = array_sum($typeCounts); // excludes ground stations, matches the card subtitle
    $typeHtml = ''; $i = 0;
    foreach ($typeCounts as $label => $c) {
        $sub = ''; $links = [];
        if (isset($typeMaxAlt[$label])) {
            $aid = $typeMaxAltId[$label] ?? '';
            $pos = $posById[$aid] ?? [null, null];
            $url = tracker_hash_url($pos[0], $pos[1], $aid);
            $text = '(max alt ' . n(round($typeMaxAlt[$label])) . ' m)';
            if ($url !== '') $links[] = ['url' => $url, 'text' => $text, 'title' => 'Show max-altitude aircraft ' . h(aircraft_label($aid, $names, $ddbInfo)) . ' on the tracker'];
            else $sub = $text;
        }
        if (isset($typeMaxDist[$label])) {
            $aid = $typeMaxDistId[$label] ?? '';
            $pos = $posById[$aid] ?? [null, null];
            $url = tracker_hash_url($pos[0], $pos[1], $aid);
            $text = '(longest track ' . n(round($typeMaxDist[$label])) . ' km)';
            if ($url !== '') $links[] = ['url' => $url, 'text' => $text, 'title' => 'Show longest single-track aircraft ' . h(aircraft_label($aid, $names, $ddbInfo)) . ' on the tracker'];
            else $sub .= ($sub !== '' ? ' ' : '') . $text;
        }
        $typeHtml .= barRow($label, $c, $typeTotal, $colors[$i++ % count($colors)], $sub, $links);
    }
    echo sectionCard('Aircraft types', n($typeTotal) . ' aircraft', $typeHtml ?: '<div class="ins-empty">No aircraft seen.</div>');

    // Top flights leaderboards, built from the same 24h record arrays as the links above.
    $topNote = '<p class="ins-note">Plausibility-filtered track data, not verified flights: corrupted positions or reused IDs can still appear. Open a tracker link to inspect the path before relying on a value.</p>';
    $topHtml = '<div class="ins-split">'
        . simpleTable(['Aircraft', 'Type', 'Distance'], top_flight_rows($topDistance, $posById, $names, $ddbInfo, $typeById, $OGN_TYPES, true, 'distance'))
        . simpleTable(['Aircraft', 'Type', 'Max alt'], top_flight_rows($topAltitude, $posById, $names, $ddbInfo, $typeById, $OGN_TYPES, true, 'altitude'))
        . '</div>' . $topNote;
    echo sectionCard('Top flights (24h)', 'longest tracks & highest climbs (other types, unverified)', $topHtml);

    foreach ($topFlightsByType as $flightType) {
        $typeHtml = '<div class="ins-split">'
            . simpleTable(['Aircraft', 'Distance'], top_flight_rows($flightType['distance'], $posById, $names, $ddbInfo, $typeById, $OGN_TYPES, false, 'distance'))
            . simpleTable(['Aircraft', 'Max alt'], top_flight_rows($flightType['altitude'], $posById, $names, $ddbInfo, $typeById, $OGN_TYPES, false, 'altitude'))
            . '</div>' . $topNote;
        echo sectionCard($flightType['title'], 'top 10 longest tracks & highest climbs (unverified)', $typeHtml);
    }

    // Hourly traffic chart.
    $hourData = [];
    foreach ($hourly as $hh) {
        $key = $hh[0]; // YYYY-MM-DD HH:00
        $hourData[] = [[substr($key, 5, 5), substr($key, 11, 5)], (int)$hh[1],
            $key . ' — ' . n($hh[1]) . ' aircraft, ' . n($hh[2]) . ' track points',
            localHourEpoch($key, $serverTz)];
    }
    $chart = scrollChart($hourData, 'var(--accent)', '#2387a6', 8)
        . '<span class="ins-scroll-hint">← Scroll for earlier hours</span>'
        . '<p class="ins-note">One bar per hour (hour boundaries follow server time); all times shown in your local timezone. The brightest bar is the peak hour.</p>';
    echo sectionCard('Hourly traffic', 'unique aircraft by hour', $chart);

    // Alerts.
    $alertHtml = '';
    foreach ($alerts as $label => $c) $alertHtml .= barRow($label, $c, array_sum($alerts), 'var(--red)');
    echo sectionCard('Alerts seen', $alertAircraft . ' aircraft affected',
        ($alertHtml ?: '<div class="ins-empty">No alerts in the database.</div>')
        . '<p class="ins-note">Labels only; trailing packet text is stripped. Alert records are keyed per aircraft and status.</p>');

    // Competitions (shared tasks, 24h).
    $compHtml = '';
    if ($compTotal > 0) {
        $compRowsHtml = [];
        foreach ($compRows as $cr) {
            $cid = (string)($cr['id'] ?? '');
            $cname = trim((string)($cr['name'] ?? 'Task'));
            $start = isset($cr['starts_at']) ? (int)$cr['starts_at'] : 0;
            $startTxt = $start > 0 ? date('Y-m-d H:i', $start) : '—';
            $dist = isset($cr['distance_km']) && is_numeric($cr['distance_km']) ? n(round((float)$cr['distance_km'], 1)) . ' km' : '—';
            $tps = isset($cr['turnpoint_count']) && is_numeric($cr['turnpoint_count']) ? n((int)$cr['turnpoint_count']) : '—';
            $link = $cid !== '' ? '<a href="./#task=' . rawurlencode($cid) . '" style="color:var(--accent-ink)">' . h($cname) . '</a>' : h($cname);
            $compRowsHtml[] = [$link, $startTxt, $dist, $tps];
        }
        $compHtml = simpleTable(['Task', 'SSS (server time)', 'Distance', 'TPs'], $compRowsHtml)
            . '<p class="ins-note">Shared competition tasks (24h). Click a task to open it on the tracker.</p>';
    } else {
        $compHtml = '<div class="ins-empty">No shared competitions in the last 24h.</div>'
            . '<p class="ins-note">Published tasks appear here for 24 hours.</p>';
    }
    echo sectionCard('Competitions (24h)', $compTotal . ' shared task' . ($compTotal === 1 ? '' : 's'), $compHtml);

    echo '<h3 class="ins-section" id="network">Network</h3>';

    $netHtml = ''; $i = 0;
    foreach ($networkCounts as $label => $c) { $netHtml .= barRow($label, $c, $aircraftTotal, $colors[$i++ % count($colors)]); }
    echo sectionCard('Packet source networks', 'where positions came from', $netHtml ?: '<div class="ins-empty">No packets.</div>');

    $fanetHtml = ''; $i = 0;
    foreach ($fanetCounts as $label => $c) { $fanetHtml .= barRow($label, $c, array_sum($fanetCounts), $colors[$i++ % count($colors)]); }
    echo sectionCard('FANET statuses', n(array_sum($fanetCounts)) . ' aircraft with status',
      ($fanetHtml ?: '<div class="ins-empty">No FANET status packets in the last 24 hours.</div>')
      . '<p class="ins-note">From <code>FNT1x</code> (airborne) and <code>FNT7x</code> status codes in the latest packet per aircraft.</p>');

    $stHtml = '<div class="ins-split"><div><h3>By receiver network</h3>';
    foreach ($stationNetworks as $label => $c) $stHtml .= barRow($label, $c, $stationTotal, 'var(--accent)');
    $stHtml .= '</div><div><h3>By station role</h3>';
    foreach ($stationRoles as $label => $c) $stHtml .= barRow($label, $c, $stationTotal, '#38bdf8');
    $stHtml .= '</div></div>';
    echo sectionCard('Station types', n($stationTotal) . ' active stations', $stHtml);

    // Top receivers table.
    $rows = [];
    foreach ($topReceivers as $r) {
        $rows[] = [
            '<b>' . h($r['station_id']) . '</b>',
            '<span class="num">' . n((int)$r['n']) . '</span>',
            ageText((int)$r['last_ts']),
        ];
    }
    echo sectionCard('Top receiving stations', 'most aircraft heard in 24h',
        simpleTable(['Station', 'Aircraft heard', 'Last heard'], $rows));

    // Farthest reception table.
    $rows = [];
    foreach ($farthest as $s) {
        $rows[] = [
            '<b>' . h($s['id']) . '</b>',
            '<span class="num">' . h(number_format((float)$s['max_km'], 1)) . ' km</span>',
            '<b title="' . h($s['farthest_id']) . '">' . h(aircraft_label((string)$s['farthest_id'], $names, $ddbInfo)) . '</b>',
            ageText((int)$s['farthest_ts']),
        ];
    }
    echo sectionCard('Farthest reception records', 'longest station → aircraft range',
        simpleTable(['Station', 'Distance', 'Aircraft', 'When'], $rows));

    echo '<h3 class="ins-section" id="environment">Environment</h3>';

    // Weather.
    $wxHtml = '';
    $wxHtml .= barRow('Temperature', $wxStats['temp'], $stationsWithWeather, '#fb923c');
    $wxHtml .= barRow('Pressure', $wxStats['pressure'], $stationsWithWeather, '#38bdf8');
    $wxHtml .= barRow('Wind speed', $wxStats['wind'], $stationsWithWeather, 'var(--accent)');
    $wxHtml .= barRow('Gusts', $wxStats['gust'], $stationsWithWeather, '#f5c451');
    $wxHtml .= barRow('Humidity', $wxStats['humidity'], $stationsWithWeather, '#a78bfa');
    $extra = '';
    if ($temps) $extra .= 'Temp ' . h(number_format(min($temps), 1)) . ' … ' . h(number_format(max($temps), 1)) . ' °C · ';
    if ($pressures) $extra .= 'Pressure ' . h(number_format(min($pressures), 1)) . ' … ' . h(number_format(max($pressures), 1)) . ' hPa · ';
    if ($winds) $extra .= 'Wind up to ' . h(number_format(max($winds), 0)) . ' km/h';
    echo sectionCard('Weather reports', $stationsWithWeather . ' stations', $wxHtml
        . ($extra !== '' ? '<p class="ins-note">' . $extra . '</p>' : ''));

    // Thermal hotspots.
    $rows = [];
    foreach ($thermalCells as $c) {
        $lat = (float)$c['la'];
        $lon = (float)$c['lo'];
        $label = number_format($lat, 1) . ', ' . number_format($lon, 1);
        $mapUrl = tracker_hash_url($lat, $lon);
        $rows[] = [
            '<a href="' . h($mapUrl) . '" target="_blank" rel="noopener">' . h($label) . '</a>',
            '<span class="num">' . n((int)$c['n']) . '</span>',
        ];
    }
    echo sectionCard('Thermal activity', n($thermalTotal) . ' samples',
        simpleTable(['0.1° cell', 'Samples'], $rows)
        . '<p class="ins-note">Heatmap intensity is an accumulated proxy, not a calibrated climb rate.</p>');

    echo '<h3 class="ins-section" id="quality">Data quality</h3>';

    // Data quality.
    $rows = [
        ['Aircraft with no altitude in packet', '<span class="num">' . n($noAltCount) . '</span>', h(pct($noAltCount, max(1, $aircraftTotal)))],
        ['Aircraft without a DDB match', '<span class="num">' . n(max(0, $aircraftTotal - $ddbKnown)) . '</span>', h(pct(max(0, $aircraftTotal - $ddbKnown), max(1, $aircraftTotal)))],
        ['Stations stale (>1h)', '<span class="num">' . n($staleStations) . '</span>', h(pct($staleStations, max(1, $stationTotal)))],
        ['Telemetry records', '<span class="num">' . n($telemetryTotal) . '</span>', ''],
        ['Name records', '<span class="num">' . n($namesTotal) . '</span>', ''],
    ];
    echo sectionCard('Data quality', 'coverage & metadata gaps', simpleTable(['Metric', 'Count', 'Share'], $rows));
    ?>
  </div>

  <p class="ins-note ins-note--spaced">
    Notes: type counts use the packet-derived OGN type with DDB as fallback. Ground stations are separated into the
    station section. Counts are based on the latest packet per aircraft in the <code>aircraft</code> table, so one
    aircraft contributes one row. Track and thermal figures come from the 24-hour history tables.
  </p>
<?php endif; ?>
</div>
</main>
<script>
(function () {
  const pad = v => String(v).padStart(2, '0');
  const timeOf = ts => { const d = new Date(ts * 1000); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const dateTimeOf = ts => { const d = new Date(ts * 1000); return d.toLocaleDateString() + ' ' + timeOf(ts); };
  const dateOf = ts => { const d = new Date(ts * 1000); return pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const hourOf = ts => { const d = new Date(ts * 1000); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };

  document.querySelectorAll('.ins-time').forEach(el => {
    const ts = Number(el.dataset.ts || 0);
    if (!ts) return;
    el.textContent = el.classList.contains('ins-time-dt') ? dateTimeOf(ts) : timeOf(ts);
  });
  const tzNote = document.querySelector('.ins-tz-note');
  if (tzNote) tzNote.textContent = 'your local time';

  const relAge = ts => {
    const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm ago';
  };
  document.querySelectorAll('.ins-time-age').forEach(el => {
    const ts = Number(el.dataset.ts || 0);
    if (ts) el.textContent = relAge(ts);
  });

  const status = document.getElementById('insStatus');
  if (status) {
    const dataTs = Number(status.dataset.dataTs || 0);
    const genTs = Number(status.dataset.genTs || 0);
    const mins = ts => Math.max(0, Math.round((Date.now() / 1000 - ts) / 60));
    const dataAge = mins(dataTs);
    const genAge = mins(genTs);
    const dot = status.querySelector('.dot');
    const text = document.getElementById('insStatusText');
    const age = document.getElementById('insStatusAge');
    let cls = 'dot', label = 'No snapshot timestamp';
    // Overdue only when the 4-hourly cron slot was missed (4 h + 30 min of
    // grace for a late run) - a quiet collector feed is not insights' fault.
    if (genTs > 0) {
      if (genAge < 5) { cls += ' live'; label = 'Snapshot fresh'; }
      else if (genAge <= 270) { cls += ' live'; label = 'Snapshot OK'; }
      else { cls += ' error'; label = 'Snapshot overdue'; }
      const parts = [];
      parts.push('snapshot ' + genAge + 'm ago');
      if (age) age.textContent = parts.join(' · ');
    }
    if (dot) dot.className = cls;
    if (text) text.textContent = label;
  }

  document.querySelectorAll('.ins-col').forEach(col => {
    const ts = Number(col.dataset.ts || 0);
    if (!ts) return;
    const dateEl = col.querySelector('.ins-col-date');
    const hourEl = col.querySelector('.ins-col-hour');
    if (dateEl) dateEl.textContent = dateOf(ts);
    if (hourEl) hourEl.textContent = hourOf(ts);
    const title = col.getAttribute('title') || '';
    const sep = title.indexOf(' — ');
    if (sep !== -1) col.setAttribute('title', dateTimeOf(ts) + ' — ' + title.slice(sep + 3));
    else col.setAttribute('title', dateTimeOf(ts) + ': ' + (col.querySelector('.ins-col-val')?.textContent || ''));
  });

  function layoutCharts() {
    document.querySelectorAll('.ins-scroll-chart').forEach(box => {
      const cols = box.querySelector('.ins-chart-cols');
      if (!cols || !cols.children.length) return;
      const visible = Math.max(1, Number(box.dataset.visible || 8));
      const gap = 3;
      const width = Math.max(44, (box.clientWidth - gap * (visible - 1)) / visible);
      Array.from(cols.children).forEach(col => { col.style.flexBasis = width + 'px'; });
      cols.style.width = (cols.children.length * width + gap * (cols.children.length - 1)) + 'px';
      box.scrollLeft = box.scrollWidth;
    });
  }
  layoutCharts();
  window.addEventListener('resize', layoutCharts);
})();
</script>
</body>
</html>
<?php
$pageHtml = ob_get_clean();
if (!isset($fatal)) {
    $tmpHtml = $cacheFile . '.tmp';
    $tmpMeta = $cacheMeta . '.tmp';
    @file_put_contents($tmpHtml, $pageHtml, LOCK_EX);
    @file_put_contents($tmpMeta, json_encode([
        'data_updated' => $dataUpdated,
        'generated_at' => $generatedAt,
        'next_at'      => $nextRefreshAt,
        'duration'     => round($genDuration, 2),
    ]), LOCK_EX);
    @rename($tmpHtml, $cacheFile);
    @rename($tmpMeta, $cacheMeta);
}
if ($cliGenerate) {
    if (isset($fatal)) {
        fwrite(STDERR, 'Insights generation failed: ' . $fatal . "\n");
    } else {
        echo 'Insights regenerated in ' . number_format($genDuration, 1) . "s\n";
    }
} else {
    echo $pageHtml;
}
