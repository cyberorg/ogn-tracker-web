<?php
/*
 * OGN Viewport, Track, Thermal & Replay API (SQLite + local DDB + Gzip + Cache)
 *   Live viewport: ogn-proxy.php?live=1&north=...&south=...&east=...&west=...&window=<sec>&meta=<0|1>
 *   Last known:    ogn-proxy.php?info=1&id=<aircraft_id> (24-hour last-known position for shared links)
 *   Track:         ogn-proxy.php?track=1&id=<aircraft_id>&window=<sec> (or &since=<unix_ts>, &full=1)
 *                  binary: track_bin=1 (one id) / tracks_bin=1&ids=a,b (field), + live_bin=1
 *   Thermals:      ogn-proxy.php?thermals=1&north=...&south=...&east=...&west=...
 *   Replay:        ogn-proxy.php?replay=1&ts=<unix_ts>&north=...&south=...&east=...&west=...
 */
declare(strict_types=1);

require_once __DIR__ . '/ogn-sounding.php';
require_once __DIR__ . '/track-resample.php';

const THERMAL_CACHE_TTL = 600;
const STALE_CACHE_MAX_AGE = 300;
// Mirrored from comp.js: TP tag tolerance, gap-based allowance and heading gate.
const TP_TAG_TOLERANCE_M = 75.0;
// Duplicated fixes (<1 s) only; 1 Hz feeder samples use the base tolerance.
const TP_DENSE_SAMPLE_MAX_S = 1;
const TP_DENSE_TOLERANCE_M = 10.0;
const TP_TAG_MAX_ALLOWANCE_M = 300.0;
const TP_GAP_ALLOWANCE_MIN_S = 20;
const TP_HEADING_MIN_DOT = 0.2;
// Goal-area promotion graze window (mirrors comp-scoring.js): a landed pilot
// promotes to goal when ESS then goal were entered airborne and every
// sequentially-untagged TP was only a graze within this many metres beyond
// the credited boundary (radius+allowance). See comp.js evaluateTask.
const TP_GRAZE_TOLERANCE_M = 150.0;

if (!ob_start('ob_gzhandler')) {
    ob_start();
}

header('Content-Type: application/json; charset=utf-8');

// Security (Dec 2026): the host ignores .htaccess, so the DB must live
// OUTSIDE the web root — an in-webroot sqlite is publicly downloadable.
// Prefer one level above public_html; fall back to the legacy in-webroot
// file while it still exists so the relocation deploy breaks nothing.
$dbFile   = (file_exists(__DIR__ . '/../ogn-live.sqlite') || !file_exists(__DIR__ . '/ogn-live.sqlite'))
  ? __DIR__ . '/../ogn-live.sqlite'
  : __DIR__ . '/ogn-live.sqlite';
$cacheDir = rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache';

function cache_get(string $cacheDir, string $key, int $ttl): ?string {
    $file = $cacheDir . '/' . $key . '.json';
    if (is_file($file) && (time() - (int)@filemtime($file)) < $ttl) {
        $data = @file_get_contents($file);
        if ($data !== false) return $data;
    }
    return null;
}

/** Binary live payload: JSON header + length-prefixed packet/telemetry tables.
 *  The small maps (names, ddb, stats, alerts, weather) stay JSON in the header;
 *  the bulk maps hold raw APRS lines, where per-entry JSON keys/quotes are the
 *  waste. Timestamp is uint32 seconds; strings are uint32 byte length + UTF-8.
 *  v2 entries append a uint32 `received` (receipt seconds, display-age only;
 *  falls back to timestamp) after the hex string. */
function encode_live_transport(array $out): string {
    $header = $out;
    unset($header['packets'], $header['telemetry']);
    $json = json_encode($header, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) throw new RuntimeException('live header encode failed');
    $blob = pack('V', strlen($json)) . $json;
    foreach (['packets', 'telemetry'] as $section) {
        $entries = isset($out[$section]) && is_array($out[$section]) ? $out[$section] : [];
        $blob .= pack('V', count($entries));
        foreach ($entries as $id => $entry) {
            $id = (string)$id;
            $raw = (string)($entry['raw'] ?? '');
            $hex = (string)($entry['hex_id'] ?? $entry['device_id'] ?? '');
            $ts = (int)($entry['timestamp'] ?? 0);
            $blob .= pack('V', strlen($id)) . $id;
            $blob .= pack('V', $ts);
            $blob .= pack('V', strlen($raw)) . $raw;
            $blob .= pack('V', strlen($hex)) . $hex;
            $blob .= pack('V', (int)($entry['received'] ?? $ts));
        }
    }
    return $blob;
}

/** Binary replay slice: JSON header (ids, labels, types) + four little-endian
 *  Int32 planes (latE6, lonE6, altM, tsSec). One fix per aircraft, so the
 *  planes are absolute. altM INT32_MIN means "no altitude". */
function encode_replay_transport(int $ts, array $aircraft): string {
    $header = ['v' => 1, 'ts' => $ts, 'aircraft' => []];
    foreach ($aircraft as $a) {
        $entry = [
            'id' => (string)($a['id'] ?? ''),
            'label' => (string)($a['label'] ?? ''),
            'type' => (int)($a['type'] ?? 0),
        ];
        if (!empty($a['merged_ids']) && is_array($a['merged_ids'])) {
            $entry['m'] = array_values(array_map('strval', $a['merged_ids']));
        }
        $header['aircraft'][] = $entry;
    }
    $json = json_encode($header, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) $json = '{"v":1,"ts":' . $ts . ',"aircraft":[]}';
    $blob = pack('V', strlen($json)) . $json;
    $n = count($aircraft);
    if ($n === 0) return $blob;
    $planes = [[], [], [], []];
    foreach ($aircraft as $a) {
        $planes[0][] = (int)round(((float)($a['lat'] ?? 0)) * 1e6);
        $planes[1][] = (int)round(((float)($a['lon'] ?? 0)) * 1e6);
        $planes[2][] = (isset($a['alt']) && $a['alt'] !== null) ? (int)round((float)$a['alt']) : -2147483648;
        $planes[3][] = (int)($a['ts'] ?? 0);
    }
    foreach ($planes as $plane) {
        foreach ($plane as $v) $blob .= pack('V', $v & 0xFFFFFFFF);
    }
    return $blob;
}

/** Refresh the collector timestamps in a payload served from the short disk
 *  cache, so `updated`/`server_time` describe NOW rather than when the cache
 *  entry was written. Both encodings start the JSON header with
 *  {"server_time":N,"updated":N, (the binary one after a uint32 length prefix),
 *  so patch those bytes instead of decoding/re-encoding the whole payload. */
function patch_cached_live_timestamps(string $blob, int $now, int $updated): string {
    $replace = '{"server_time":' . $now . ',"updated":' . $updated . ',';
    $pattern = '/\A\{"server_time":\d+,"updated":\d+,/';
    if (strncmp($blob, '{"server_time":', 15) === 0) {
        $patched = preg_replace($pattern, $replace, $blob, 1);
        return $patched === null ? $blob : $patched;
    }
    if (strlen($blob) < 4) return $blob;
    $hdrLen = unpack('V', substr($blob, 0, 4))[1];
    if ($hdrLen <= 0 || strlen($blob) < 4 + $hdrLen) return $blob;
    $hdr = substr($blob, 4, $hdrLen);
    if (strncmp($hdr, '{"server_time":', 15) !== 0) return $blob;
    $patched = preg_replace($pattern, $replace, $hdr, 1);
    if ($patched === null) return $blob;
    return pack('V', strlen($patched)) . $patched . substr($blob, 4 + $hdrLen);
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

// --- Connected-client heartbeats (footer "N connected") ---
// Every live/live_bin poll appends "ts sha256(ip)[:16]" to a tiny log in
// the cache dir; the live payload builder counts distinct hashes seen in
// the last CLIENTS_WINDOW_SEC and reports it as clients_connected. No raw
// IPs are stored. NAT collapses viewers behind one address, so the
// figure is approximate by design.
const CLIENTS_WINDOW_SEC = 90;
function clientHeartbeatFile(string $cacheDir): string {
    return rtrim($cacheDir, '/\\') . '/clients_hb.log';
}
function recordClientHeartbeat(string $cacheDir): void {
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? '');
    if ($ip === '') return;
    @file_put_contents(clientHeartbeatFile($cacheDir), time() . ' ' . substr(hash('sha256', $ip), 0, 16) . "\n", FILE_APPEND | LOCK_EX);
}
function clientsConnectedCount(string $cacheDir, int $windowSec = CLIENTS_WINDOW_SEC): int {
    $file = clientHeartbeatFile($cacheDir);
    if (!is_readable($file)) return 0;
    $raw = @file_get_contents($file);
    if ($raw === false || $raw === '') return 0;
    $cutoff = time() - $windowSec;
    $lines = explode("\n", $raw);
    $seen = [];
    foreach ($lines as $ln) {
        if ($ln === '') continue;
        $sp = strpos($ln, ' ');
        if ($sp === false) continue;
        if ((int)substr($ln, 0, $sp) > $cutoff) $seen[substr($ln, $sp + 1)] = true;
    }
    // Prune occasionally so the file stays tiny (a heartbeat appended
    // concurrently with the rewrite may be lost — harmless).
    if (count($lines) > 4000) {
        $keep = [];
        foreach ($lines as $ln) {
            if ($ln === '') continue;
            $sp = strpos($ln, ' ');
            if ($sp !== false && (int)substr($ln, 0, $sp) > $cutoff) $keep[] = $ln;
        }
        @file_put_contents($file, $keep ? implode("\n", $keep) . "\n" : '', LOCK_EX);
    }
    return count($seen);
}

function clean_ogn_name($value): string {
    // Flymaster pilot_list names can contain literal tabs between given/family
    // names; fold those into spaces before the control-byte rejection below.
    $raw = preg_replace('/[\t\n\r]+/u', ' ', (string)$value) ?? (string)$value;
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
    $hex = '';
    if ($row) {
        $hex = strtolower(trim((string)($row['ddb_id'] ?? '')));
        if ($hex === '') $hex = packet_hex_id((string)($row['raw'] ?? ''));
    }
    if ($hex === '') $hex = callsign_hex_id($id);
    if ($hex === '') return $ids;

    // Keep prefixed aliases even when their aircraft row has aged out; their
    // history rows still need merging by device.
    $candidates = array_values(array_unique([
        $hex, 'flr' . $hex, 'fnt' . $hex, 'ogn' . $hex, 'ica' . $hex, $id
    ]));
    $names = [];
    $idParams = [];
    foreach ($candidates as $i => $candidate) {
        $name = ':aid' . $i;
        $names[] = $name;
        $idParams[$name] = $candidate;
    }
    $idWhere = 'id IN (' . implode(',', $names) . ')';
    $queries = [
        'aircraft' => [
            'where' => 'ddb_id = :hex OR ' . $idWhere,
            'params' => array_merge([':hex' => $hex], $idParams),
        ],
        'tracks' => [
            'where' => $idWhere,
            'params' => $idParams,
        ],
    ];
    foreach ($queries as $table => $query) {
        $aliasStmt = $pdo->prepare("SELECT DISTINCT id FROM {$table} WHERE {$query['where']}");
        $aliasStmt->execute($query['params']);
        while (($alias = $aliasStmt->fetchColumn()) !== false) {
            $alias = strtolower((string)$alias);
            if ($alias !== '' && !in_array($alias, $ids, true)) $ids[] = $alias;
        }
    }
    return $ids;
}

/**
 * One stable raw ID for a device, independent of which relay packet is newest.
 * Used by shared links so one physical aircraft always gets one hash.
 */
function representative_aircraft_id(PDO $pdo, string $id, ?array $ids = null): string {
    $ids = $ids ?? alias_ids_for_device($pdo, $id);
    $hex = '';
    foreach ($ids as $candidate) {
        $fromCandidate = callsign_hex_id($candidate);
        if ($fromCandidate !== '') { $hex = $fromCandidate; break; }
    }
    // The bare 24-bit hex is stable even when relays come and go. Devices
    // without a resolvable hex keep the lexicographically smallest raw ID.
    if ($hex !== '') return $hex;
    if (!$ids) return strtolower(trim($id));
    sort($ids, SORT_STRING);
    return $ids[0];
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
               COALESCE(n.name, pn.name) AS name, pn.name AS hex_name,
               d.callsign, d.registration, d.model, d.aircraft_type
        FROM aircraft a
        LEFT JOIN names n ON a.id = n.id
        LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
        LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
    ";
    $latest = [];
    $ddbIds = [];
    // Callers often pass a canonical device hex that is stored in ddb_id while
    // the aircraft row id carries a relay-prefixed callsign (fnt…/pgp…/flr…).
    foreach ($ids as $id) {
        if (preg_match('/^[0-9a-f]{6,8}$/', $id)) $ddbIds[$id] = true;
    }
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

function share_db_file(string $dbFile): string {
    return rtrim(dirname($dbFile), '/\\') . '/ogn-sharelinks.sqlite';
}

function open_share_db(string $dbFile): PDO {
    $file = share_db_file($dbFile);
    $pdo = new PDO('sqlite:' . $file, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    ]);
    $pdo->exec('PRAGMA busy_timeout=10000;');
    $pdo->exec('PRAGMA journal_mode=WAL;');
    $pdo->exec('CREATE TABLE IF NOT EXISTS share_links (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
    )');
    $pdo->exec('CREATE INDEX IF NOT EXISTS idx_share_links_expires_at ON share_links(expires_at)');
    return $pdo;
}

function share_prune(PDO $pdo, int $now): void {
    $stmt = $pdo->prepare('DELETE FROM share_links WHERE expires_at <= :now');
    $stmt->execute([':now' => $now]);
}

function share_random_id(int $len = 6): string {
    $alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    $out = '';
    $max = strlen($alphabet) - 1;
    for ($i = 0; $i < $len; $i++) {
        $out .= $alphabet[random_int(0, $max)];
    }
    return $out;
}

function share_normalize_id(string $id): string {
    $id = trim($id);
    if ($id === '') return '';
    if (!preg_match('/^[A-Za-z0-9_-]{3,32}$/', $id)) return '';
    return $id;
}

function share_pick_available_id(PDO $pdo, string $requested, int $now): string {
    $base = share_normalize_id($requested);
    if ($base === '') return '';
    $candidate = $base;
    for ($n = 2; $n <= 9999; $n++) {
        $stmt = $pdo->prepare('SELECT expires_at FROM share_links WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => $candidate]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) return $candidate;
        if ((int)$row['expires_at'] <= $now) {
            $del = $pdo->prepare('DELETE FROM share_links WHERE id = :id');
            $del->execute([':id' => $candidate]);
            return $candidate;
        }
        $candidate = $base . '-' . $n;
        if (strlen($candidate) > 32) {
            $candidate = substr($base, 0, max(3, 32 - strlen('-' . $n))) . '-' . $n;
        }
    }
    return '';
}

/** Admin token from env or conf.php (never shipped to the client). */
function ogn_admin_token(): string {
    $t = trim((string)(getenv('OGN_COMP_ADMIN_TOKEN') ?: ''));
    if ($t !== '') return $t;
    $confPath = __DIR__ . '/../conf.php';
    if (is_readable($confPath)) {
        $conf = @include $confPath;
        if (is_array($conf) && !empty($conf['OGN_COMP_ADMIN_TOKEN'])) return trim((string)$conf['OGN_COMP_ADMIN_TOKEN']);
        if (defined('OGN_COMP_ADMIN_TOKEN')) return trim((string)OGN_COMP_ADMIN_TOKEN);
    }
    return '';
}

/** OpenWeatherMap API key from env or conf.php (never shipped to the client). */
function ogn_owm_api_key(): string {
    $t = trim((string)(getenv('OGN_OWM_API_KEY') ?: ''));
    if ($t !== '') return $t;
    $confPath = __DIR__ . '/../conf.php';
    if (is_readable($confPath)) {
        $conf = @include $confPath;
        if (is_array($conf) && !empty($conf['OGN_OWM_API_KEY'])) return trim((string)$conf['OGN_OWM_API_KEY']);
        if (defined('OGN_OWM_API_KEY')) return trim((string)OGN_OWM_API_KEY);
    }
    return '';
}

/** Shared admin/uploader token check for a competitions row. */
function comp_token_ok(array $row, ?string $token, string $adminToken = ''): bool {
    $token = trim((string)$token);
    if ($token === '') return false;
    if ($adminToken !== '' && hash_equals($adminToken, $token)) return true;
    $hash = (string)($row['delete_token_hash'] ?? '');
    return $hash !== '' && hash_equals($hash, hash('sha256', $token));
}

/** Parse a task-local date + time into an epoch, in the task's IANA zone when known. */
function task_local_epoch(string $date, string $time, string $tz): ?int {
    $date = trim($date); $time = trim($time);
    if ($date === '' || $time === '') return null;
    $tz = trim($tz);
    if ($tz !== '') {
        try {
            $dt = new DateTime($date . ' ' . $time, new DateTimeZone($tz));
            return $dt->getTimestamp();
        } catch (Throwable $e) {}
    }
    $ts = strtotime($date . ' ' . $time);
    return $ts !== false ? (int)$ts : null;
}

/** File gate epoch (seconds) — the single source of truth for starts_at.
 *  Returns 0 when the user explicitly edited the start rules (their sssTime
 *  wins) or the task carries no usable gate. timeGatesMs may be ms (XCTrack)
 *  or seconds; normalize like the results builder. */
function comp_task_gate_epoch(array $task): int {
    if ((string)($task['startModeSource'] ?? '') === 'edited') return 0;
    $gates = $task['timeGatesMs'] ?? null;
    if (!is_array($gates) || !$gates) return 0;
    $g0 = (float)($gates[0] ?? 0);
    if (!($g0 > 0)) return 0;
    return $g0 > 100000000000 ? (int)round($g0 / 1000) : (int)round($g0);
}

/** Normalize a task's sssEpochMs/sssTime onto its file gate (when not edited),
 *  so a drifted displayed time (e.g. gate+240 s) cannot bake into starts_at. */
function comp_task_normalize_gate(array $task): array {
    $gate = comp_task_gate_epoch($task);
    if ($gate <= 0) return $task;
    $task['sssEpochMs'] = $gate * 1000;
    $tz = trim((string)($task['tz'] ?? ''));
    if ($tz !== '') {
        try {
            $task['sssTime'] = (new DateTimeImmutable('@' . $gate))
                ->setTimezone(new DateTimeZone($tz))->format('H:i');
        } catch (Throwable $e) {}
    }
    return $task;
}

/** Geometry-only signature of a task, for replay-snapshot invalidation.
 *  Compares start/turnpoint geometry only — presentation and derived
 *  fields (sssTime format, tz, the flymaster block, client-computed
 *  legs/meta) drift constantly in client pushes and must not invalidate
 *  the snapshot blob the way a whole-task_json string compare did
 *  (Forbes Flatlands 1, 2027-01-01: blob repeatedly nulled, snapshot
 *  endpoint 404ing while clients fell back to full client-side builds). */
function comp_task_geometry_sig(array $task): string {
    $tps = [];
    foreach ((array)($task['turnpoints'] ?? []) as $tp) {
        if (!is_array($tp)) continue;
        $tps[] = [
            (string)($tp['kind'] ?? ''), (string)($tp['name'] ?? ''),
            is_numeric($tp['lat'] ?? null) ? (float)$tp['lat'] : null,
            is_numeric($tp['lon'] ?? null) ? (float)$tp['lon'] : null,
            is_numeric($tp['radiusM'] ?? null) ? (float)$tp['radiusM'] : null,
        ];
    }
    $gate = comp_task_gate_epoch($task);
    $sig = [
        'mode' => (string)($task['startMode'] ?? ''),
        'sss' => $gate > 0 ? $gate * 1000 : (is_numeric($task['sssEpochMs'] ?? null) ? (float)$task['sssEpochMs'] : null),
        'gates' => array_values((array)($task['timeGatesMs'] ?? [])),
        'before' => $task['windowBeforeMin'] ?? null,
        'after' => $task['windowHoursAfter'] ?? null,
        'takeoff' => [(int)($task['takeoffOpenMs'] ?? 0), (int)($task['takeoffCloseMs'] ?? 0)],
        'idx' => [(int)($task['sssIndex'] ?? -1), isset($task['essIndex']) ? (int)$task['essIndex'] : null, isset($task['goalIndex']) ? (int)$task['goalIndex'] : null],
        'tps' => $tps,
    ];
    $out = json_encode($sig, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    return is_string($out) ? $out : '';
}

// Flymaster has its own DB (same directory as the live DB). The daemon is its
// only writer; these helpers are read-only, so proxy reads never contend with
// the collector's writes to the main DB.
function fm_db_file(string $dbFile): string {
    return rtrim(dirname($dbFile), '/\\') . '/ogn-flymaster.sqlite';
}
function open_fm_db(string $dbFile): ?PDO {
    $fm = fm_db_file($dbFile);
    if (!is_file($fm)) return null;
    try {
        $pdo = new PDO('sqlite:' . $fm, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $pdo->exec('PRAGMA query_only=ON;');
        $pdo->exec('PRAGMA busy_timeout=5000;');
        return $pdo;
    } catch (Throwable $e) { return null; }
}
function open_fm_db3(string $dbFile): ?SQLite3 {
    $fm = fm_db_file($dbFile);
    if (!is_file($fm)) return null;
    try {
        $db = new SQLite3($fm, SQLITE3_OPEN_READONLY);
        $db->busyTimeout(5000);
        return $db;
    } catch (Throwable $e) { return null; }
}
function fm_has_table_pdo(?PDO $db, string $table): bool {
    if (!$db) return false;
    try { return (bool)$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='" . $table . "'")->fetchColumn(); }
    catch (Throwable $e) { return false; }
}
function fm_has_table_3(?SQLite3 $db, string $table): bool {
    if (!$db) return false;
    try { return (bool)$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='" . $table . "'"); }
    catch (Throwable $e) { return false; }
}

// Airtribune has its own DB (same directory as the live DB, written only by
// tools/airtribune-daemon.php) — the exact split Flymaster uses. Read-only
// here so proxy reads never contend with the collector.
function at_db_file(string $dbFile): string {
    return rtrim(dirname($dbFile), '/\\') . '/ogn-airtribune.sqlite';
}
function open_at_db(string $dbFile): ?PDO {
    $at = at_db_file($dbFile);
    if (!is_file($at)) return null;
    try {
        $pdo = new PDO('sqlite:' . $at, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $pdo->exec('PRAGMA query_only=ON;');
        $pdo->exec('PRAGMA busy_timeout=5000;');
        return $pdo;
    } catch (Throwable $e) { return null; }
}
function open_at_db3(string $dbFile): ?SQLite3 {
    $at = at_db_file($dbFile);
    if (!is_file($at)) return null;
    try {
        $db = new SQLite3($at, SQLITE3_OPEN_READONLY);
        $db->busyTimeout(5000);
        return $db;
    } catch (Throwable $e) { return null; }
}
function at_has_table_pdo(?PDO $db, string $table): bool {
    if (!$db) return false;
    try { return (bool)$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='" . $table . "'")->fetchColumn(); }
    catch (Throwable $e) { return false; }
}
function at_has_table_3(?SQLite3 $db, string $table): bool {
    if (!$db) return false;
    try { return (bool)$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='" . $table . "'"); }
    catch (Throwable $e) { return false; }
}

function normalize_lon_value(float $lon): float {
    $lon = fmod($lon, 360.0);
    if ($lon < -180.0) $lon += 360.0;
    if ($lon > 180.0) $lon -= 360.0;
    return $lon;
}

function parse_bounds(?array $source = null): ?array {
    if ($source === null) {
        $north = filter_input(INPUT_GET, 'north', FILTER_VALIDATE_FLOAT);
        $south = filter_input(INPUT_GET, 'south', FILTER_VALIDATE_FLOAT);
        $east  = filter_input(INPUT_GET, 'east', FILTER_VALIDATE_FLOAT);
        $west  = filter_input(INPUT_GET, 'west', FILTER_VALIDATE_FLOAT);
    } else {
        $north = isset($source['north']) ? (float)$source['north'] : null;
        $south = isset($source['south']) ? (float)$source['south'] : null;
        $east  = isset($source['east']) ? (float)$source['east'] : null;
        $west  = isset($source['west']) ? (float)$source['west'] : null;
    }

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
if (isset($_GET['flymaster_config'])) {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error' => 'method_not_allowed']); exit; }
    header('Cache-Control: no-store');
    $body = json_decode((string)file_get_contents('php://input'), true);
    // Uploader/admin gating when the caller identifies the task: the panel
    // sends id + token so only the task owner (or an admin) can change the feed.
    $id = trim((string)($body['id'] ?? ''));
    $token = trim((string)($body['token'] ?? ''));
    if ($id !== '') {
        $ok = false;
        try {
            $rdb = open_db($dbFile);
            $stA = $rdb->prepare('SELECT * FROM competitions WHERE id = :id LIMIT 1');
            $stA->execute([':id' => $id]);
            $crow = $stA->fetch(PDO::FETCH_ASSOC);
            if ($crow) $ok = comp_token_ok($crow, $token, ogn_admin_token());
        } catch (Throwable $e) { $ok = false; }
        if (!$ok) { http_response_code(403); echo json_encode(['error' => 'forbidden']); exit; }
    }
    $group = isset($body['group']) ? (int)$body['group'] : 0;
    if ($group < 1 || $group > 99999999) $group = 0;
    // Multi-group (MT-4a): `groups` (array or comma string) wins over the
    // legacy single `group`; the panel currently sends one group.
    $groups = fmCfgGroups($body);
    if (!$groups && $group > 0) $groups = [$group];
    $group = $groups[0] ?? 0;
    $endsAt = isset($body['ends_at']) ? (int)$body['ends_at'] : 0;
    if ($endsAt < 0) $endsAt = 0;
    $startsAt = isset($body['starts_at']) ? (int)$body['starts_at'] : 0;
    if ($startsAt < 0) $startsAt = 0;
    // Per-task backfill windows [{group, starts_at, ends_at}]: the global
    // union starts_at (min across visible tasks) let an older task starve
    // today's backfill — its window always won the spawn and the completion
    // record then blocked every later push. Windows spawn individually.
    $windows = [];
    if (is_array($body['windows'] ?? null)) {
        foreach ($body['windows'] as $w) {
            if (!is_array($w)) continue;
            $wg = (int)($w['group'] ?? 0);
            if ($wg < 1 || $wg > 99999999) continue;
            $ws = isset($w['starts_at']) ? (int)$w['starts_at'] : 0;
            if ($ws < 0) $ws = 0;
            $we = isset($w['ends_at']) ? (int)$w['ends_at'] : 0;
            if ($we < 0) $we = 0;
            $windows[] = ['group' => $wg, 'starts_at' => $ws, 'ends_at' => $we];
            if (count($windows) >= 20) break;
        }
    }
    $enabled = !empty($body['enabled']) && $groups !== [];
    try {
        // open_db() is query_only; config writes need a read-write connection.
        $wdb = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $wdb->exec('PRAGMA busy_timeout=10000');
        $st = $wdb->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        $st->execute([':k' => 'flymaster_config', ':v' => json_encode([
            'enabled' => $enabled, 'group' => $group, 'groups' => $groups,
            'saved_at' => $enabled ? time() : 0, 'ends_at' => $enabled ? $endsAt : 0,
            'starts_at' => $enabled ? $startsAt : 0, 'windows' => $windows,
        ])]);
        // One-shot history replay in its own process per group: never block
        // the request or the live daemon. The backfill is idempotent
        // (group + start) with a per-group flock, so repeated config writes
        // (and multi-group spawns) are harmless.
        if ($enabled) {
            $php = PHP_BINARY ?: 'php';
            $backfill = __DIR__ . '/tools/flymaster-daemon.php';
            $log = rtrim(sys_get_temp_dir(), '/\\') . '/flymaster-backfill.log';
            // Spawn per task window when the client sent them (deduped by
            // group+start); legacy clients fall back to the union window.
            $spawnWindows = [];
            $seenWin = [];
            foreach ($windows as $w) {
                $wk = $w['group'] . '_' . $w['starts_at'];
                if (isset($seenWin[$wk])) continue;
                $seenWin[$wk] = true;
                $spawnWindows[] = [$w['group'], $w['starts_at'], $w['ends_at']];
            }
            if (!$spawnWindows) {
                foreach ($groups as $bfGroup) $spawnWindows[] = [$bfGroup, $startsAt, $endsAt];
            }
            foreach ($spawnWindows as [$bfGroup, $bfStart, $bfEnd]) {
                $args = escapeshellarg($php) . ' ' . escapeshellarg($backfill)
                    . ' --backfill ' . (int)$bfGroup;
                if ($bfStart > 0) $args .= ' ' . escapeshellarg((string)($bfStart - 1800))
                    . ' ' . escapeshellarg((string)($bfEnd > 0 ? $bfEnd : time()));
                $cmd = $args . ' >> ' . escapeshellarg($log) . ' 2>&1 &';
                if (function_exists('proc_open')) {
                    $pipes = [];
                    $proc = @proc_open($cmd, [], $pipes);
                    if (is_resource($proc)) proc_close($proc);
                } elseif (function_exists('exec')) {
                    @exec($cmd);
                }
            }
        }
        echo json_encode(['ok' => true, 'enabled' => $enabled, 'group' => $group, 'groups' => $groups, 'backfill' => $enabled]);
    } catch (Throwable $e) { http_response_code(500); echo json_encode(['error' => 'config_write_failed']); }
    exit;
}

// Airtribune twin of the flymaster_config handler above: a race id (the 6994
// in airtribune.com/play/6994/2d) is the only identity needed. The daemon
// resolves the contest id and polls; `groups`/`races` carry the race list.
if (isset($_GET['airtribune_config'])) {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error' => 'method_not_allowed']); exit; }
    header('Cache-Control: no-store');
    $body = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $id = trim((string)($body['id'] ?? ''));
    $token = trim((string)($body['token'] ?? ''));
    if ($id !== '') {
        $ok = false;
        try {
            $rdb = open_db($dbFile);
            $stA = $rdb->prepare('SELECT * FROM competitions WHERE id = :id LIMIT 1');
            $stA->execute([':id' => $id]);
            $crow = $stA->fetch(PDO::FETCH_ASSOC);
            if ($crow) $ok = comp_token_ok($crow, $token, ogn_admin_token());
        } catch (Throwable $e) { $ok = false; }
        if (!$ok) { http_response_code(403); echo json_encode(['error' => 'forbidden']); exit; }
    }
    $norm = ['groups' => $body['groups'] ?? ($body['races'] ?? null),
        'group' => $body['group'] ?? ($body['race'] ?? 0)];
    $groups = fmCfgGroups($norm);
    $group = $groups[0] ?? 0;
    $endsAt = isset($body['ends_at']) ? (int)$body['ends_at'] : 0;
    if ($endsAt < 0) $endsAt = 0;
    $startsAt = isset($body['starts_at']) ? (int)$body['starts_at'] : 0;
    if ($startsAt < 0) $startsAt = 0;
    $enabled = !empty($body['enabled']) && $groups !== [];
    try {
        $wdb = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $wdb->exec('PRAGMA busy_timeout=10000');
        $st = $wdb->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        $st->execute([':k' => 'airtribune_config', ':v' => json_encode([
            'enabled' => $enabled, 'group' => $group, 'race' => $group, 'groups' => $groups, 'races' => $groups,
            'saved_at' => $enabled ? time() : 0, 'ends_at' => $enabled ? $endsAt : 0,
            'starts_at' => $enabled ? $startsAt : 0,
        ])]);
        // One-shot timeline backfill per race, own process (see flymaster).
        if ($enabled) {
            $php = PHP_BINARY ?: 'php';
            $backfill = __DIR__ . '/tools/airtribune-daemon.php';
            $log = rtrim(sys_get_temp_dir(), '/\\') . '/airtribune-backfill.log';
            foreach ($groups as $bfRace) {
                $args = escapeshellarg($php) . ' ' . escapeshellarg($backfill)
                    . ' --backfill ' . (int)$bfRace;
                if ($startsAt > 0) $args .= ' ' . escapeshellarg((string)($startsAt - 1800))
                    . ' ' . escapeshellarg((string)($endsAt > 0 ? $endsAt : time()));
                $cmd = $args . ' >> ' . escapeshellarg($log) . ' 2>&1 &';
                if (function_exists('proc_open')) {
                    $pipes = [];
                    $proc = @proc_open($cmd, [], $pipes);
                    if (is_resource($proc)) proc_close($proc);
                } elseif (function_exists('exec')) {
                    @exec($cmd);
                }
            }
        }
        echo json_encode(['ok' => true, 'enabled' => $enabled, 'race' => $group, 'group' => $group, 'groups' => $groups, 'backfill' => $enabled]);
    } catch (Throwable $e) { http_response_code(500); echo json_encode(['error' => 'config_write_failed']); }
    exit;
}

/** Group list from a decoded flymaster config row: `groups` (array or comma
 *  string) wins, falling back to the legacy single `group`. */
function fmCfgGroups(array $j): array {
    $out = [];
    $raw = $j['groups'] ?? null;
    if (is_string($raw)) $raw = explode(',', $raw);
    if (is_array($raw)) {
        foreach ($raw as $v) {
            $g = is_numeric($v) ? (int)$v : 0;
            if ($g >= 1 && $g <= 99999999 && !in_array($g, $out, true)) $out[] = $g;
            if (count($out) >= 20) break;
        }
    }
    if (!$out && (int)($j['group'] ?? 0) > 0) $out = [(int)$j['group']];
    return $out;
}

/** Per-task Flymaster config written by the competitions panel. */
function flymasterConfig(PDO $pdo): array {
    $admin = flymasterAdminConfig($pdo);
    if ($admin !== null) return $admin;
    try {
        $row = $pdo->query("SELECT value FROM meta WHERE key='flymaster_config'")->fetch(PDO::FETCH_ASSOC);
        if (!$row) return ['enabled' => false, 'group' => 0, 'groups' => []];
        $j = json_decode((string)$row['value'], true);
        if (!is_array($j)) return ['enabled' => false, 'group' => 0, 'groups' => []];
        $groups = fmCfgGroups($j);
        $savedAt = (int)($j['saved_at'] ?? 0);
        $endsAt = (int)($j['ends_at'] ?? 0);
        $fresh = $savedAt > 0 && time() - $savedAt <= 86400;
        $open = $endsAt <= 0 || time() <= $endsAt;
        return ['enabled' => !empty($j['enabled']) && $groups && $fresh && $open,
            'group' => $groups[0] ?? 0, 'groups' => $groups];
    } catch (Throwable $e) { return ['enabled' => false, 'group' => 0, 'groups' => []]; }
}

/** Serial -> marker icon from the daemon's cached pilot_list (fourbyfour.svg = vehicle). */
function flymaster_pilot_icons(PDO $pdo): array {
    $out = [];
    try {
        if (!fm_has_table_pdo($pdo, 'flymaster_names')) return $out;
        $cols = $pdo->query('PRAGMA table_info(flymaster_names)')->fetchAll(PDO::FETCH_COLUMN, 1);
        if (!in_array('icon', $cols, true)) return $out;
        foreach ($pdo->query("SELECT sn, icon FROM flymaster_names WHERE icon IS NOT NULL AND icon <> ''") as $row) {
            $out[(string)$row['sn']] = (string)$row['icon'];
        }
    } catch (Throwable $e) {}
    return $out;
}

/** Attach the pilot_list marker icon to a flymaster_positions row. */
function flymaster_row_icon(array $row, array $icons): array {
    if (preg_match('/_(\d+)X$/i', (string)($row['address'] ?? ''), $m) && isset($icons[$m[1]])) {
        $row['icon'] = $icons[$m[1]];
    }
    return $row;
}

/** Build the APRS-shaped line used for Flymaster targets (live feed + info). */
function flymasterAprsLine(array $r): string {
    $ts = (int)($r['ts_ms'] ?? 0);
    $lat = (float)($r['lat'] ?? 0); $lon = (float)($r['lon'] ?? 0);
    $ns = $lat >= 0 ? 'N' : 'S'; $ew = $lon >= 0 ? 'E' : 'W';
    $la = abs($lat); $lo = abs($lon);
    $latStr = sprintf('%02d%05.2f%s', (int)floor($la), ($la - floor($la)) * 60, $ns);
    $lonStr = sprintf('%03d%05.2f%s', (int)floor($lo), ($lo - floor($lo)) * 60, $ew);
    $course = str_pad((string)((int)round((float)($r['bearing'] ?? 0)) % 360), 3, '0', STR_PAD_LEFT);
    $knots = max(0, min(999, (int)round((float)($r['speed'] ?? 0) / 1.852)));
    $feet = max(0, min(999999, (int)round((float)($r['alt'] ?? 0) * 3.28084)));
    // No fpm token: the stored `vario` (daemon marker [8]) is not a usable
    // climb rate — in the accumulated history it is never negative, is
    // integer-valued 0..255 and constant per device for long stretches, so
    // emitting it (or coercing unknown to +0fpm) puts a false "0.0 m/s" on
    // the HUD. The client derives climb from the altitude slope instead.
    $agl = max(0, (int)round((float)($r['agl'] ?? 0)));
    $status = isset($r['status']) && $r['status'] !== null ? (int)$r['status'] : null;
    $statusToken = ($status === 5 || $status === 6) ? ' FNT11' : (($status === 4 || $status === 7) ? ' FNT79' : '');
    // Flymaster's own marker classification lives in pilot_list.i; vehicles
    // (fourbyfour.svg) are emitted as FANET "Vehicle" so the client can pick
    // its van marker instead of the paraglider one.
    $icon = strtolower((string)($r['icon'] ?? ''));
    if (strpos($icon, 'fourbyfour') !== false) $statusToken = ' FNT72';
    // Aircraft type from the pilot_list icon: the packet otherwise carries
    // only the paraglider symbol 'g' below, so hang-glider pilots (e.g. the
    // Canaries Open) all resolved as type 7. Emit a real OGN id token —
    // byte = type<<2 (hang glider 0x18, paraglider 0x1c) plus a stable
    // per-serial hex suffix — which both the client parser and
    // packet_aircraft_type() decode first. Vehicles keep the old shape.
    $idToken = '';
    if (strpos($icon, 'fourbyfour') === false) {
        $type = strpos($icon, 'hang') !== false ? 6 : 7;
        $sn = preg_match('/_(\d+)X$/i', (string)($r['address'] ?? ''), $sm) ? $sm[1] : (string)($r['address'] ?? '');
        $devHex = substr(hash('crc32b', $sn), -6);
        $idToken = sprintf(' id%02x%s', ($type << 2), $devHex);
    }
    // The pilot name comes from the feeder's pilot_list; the client resolves
    // stream names from the APRS Name="..." token, so include it here instead
    // of leaving the synthetic address as the displayed name.
    $pilotName = str_replace('"', "'", clean_ogn_name($r['name'] ?? ''));
    $nameToken = $pilotName !== '' ? ' Name="' . $pilotName . '"' : '';
    return sprintf('%s>APRS,qAS,FlyMaster:/%sh%s/%sg%03d/%03d/A=%06d%s !W05!%s %dmAGL%s',
        $r['address'], gmdate('His', intdiv($ts, 1000)), $latStr, $lonStr,
        $course, $knots, $feet, $idToken, $statusToken, $agl, $nameToken);
}
function flymasterLatest(PDO $pdo, string $id): ?array {
    try {
        if (!$pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flymaster_positions'")->fetchColumn()) return null;
        $fmCols = $pdo->query('PRAGMA table_info(flymaster_positions)')->fetchAll(PDO::FETCH_COLUMN, 1);
        $recvExpr = in_array('recv_ms', $fmCols, true) ? 'recv_ms' : 'NULL AS recv_ms';
        $candidates = [$id];
        foreach (feeder_addresses_for_hex($id, $pdo, null) as $fa) {
            if (str_starts_with($fa, 'fly')) $candidates[] = $fa;
        }
        $vals = feeder_address_variants($candidates);
        $ph = implode(',', array_fill(0, count($vals), '?'));
        $st = $pdo->prepare("SELECT address,name,lat,lon,alt,agl,speed,bearing,vario,status,ts_ms,$recvExpr FROM flymaster_positions WHERE address IN ($ph) ORDER BY ts_ms DESC LIMIT 1");
        $st->execute($vals);
        $r = $st->fetch(PDO::FETCH_ASSOC);
        if (!$r) return null;
        $r = flymaster_row_icon($r, flymaster_pilot_icons($pdo));
        return ['id' => strtolower((string)$r['address']), 'raw' => flymasterAprsLine($r),
            'timestamp' => (int)intdiv((int)$r['ts_ms'], 1000),
            'received' => (int)($r['recv_ms'] ?? 0) > 0 ? (int)intdiv((int)$r['recv_ms'], 1000) : (int)intdiv((int)$r['ts_ms'], 1000),
            'lat' => (float)$r['lat'], 'lon' => (float)$r['lon'], 'name' => (string)($r['name'] ?? '')];
    } catch (Throwable $e) { return null; }
}

/** Feeder addresses (fly<group>_<sn>x / air<race>_<n>x) whose emitted packet
 *  CRC hex equals $hex (last 6 chars of crc32b — Flymaster input is the bare
 *  serial, Airtribune input is the full stored address, mirroring
 *  flymasterAprsLine/airtribuneAprsLine). Clients resolve feeder pilots to
 *  that CRC hex (selectedTracks keys / compAddr), so track and info lookups
 *  by hex must map back here or Flymaster/Airtribune tracks silently return
 *  zero points. Returns lowercase addresses; same-serial multi-group rows
 *  all match (callers query IN (...)). */
function feeder_addresses_for_hex(string $hex, ?PDO $fmPdo, ?PDO $atPdo): array {
    $hex = strtolower(trim($hex));
    if (!preg_match('/^[0-9a-f]{6}$/', $hex)) return [];
    static $fmByHex = null;
    static $atByHex = null;
    $out = [];
    try {
        if ($fmPdo && $fmByHex === null) {
            $fmByHex = [];
            $addrs = [];
            if (fm_has_table_pdo($fmPdo, 'flymaster_roster')) {
                foreach ($fmPdo->query('SELECT group_id, sn FROM flymaster_roster') as $r) {
                    $addrs[] = 'fly' . (int)$r['group_id'] . '_' . $r['sn'] . 'X';
                }
            }
            if (!$addrs && fm_has_table_pdo($fmPdo, 'flymaster_positions')) {
                foreach ($fmPdo->query('SELECT DISTINCT address FROM flymaster_positions') as $r) $addrs[] = (string)$r['address'];
            }
            foreach ($addrs as $a) {
                if (preg_match('/^fly\d+_(\d+)x$/i', $a, $m)) $fmByHex[substr(hash('crc32b', $m[1]), -6)][] = strtolower($a);
            }
        }
        if (($fmByHex[$hex] ?? null)) $out = array_merge($out, $fmByHex[$hex]);
    } catch (Throwable $e) {}
    try {
        if ($atPdo && $atByHex === null) {
            $atByHex = [];
            $tbl = fm_has_table_pdo($atPdo, 'airtribune_positions') ? 'airtribune_positions'
                : (fm_has_table_pdo($atPdo, 'airtribune_tracks') ? 'airtribune_tracks' : null);
            if ($tbl) {
                foreach ($atPdo->query("SELECT DISTINCT address FROM $tbl") as $r) {
                    $a = (string)$r['address'];
                    if (preg_match('/^air\d+_\d+x$/i', $a)) $atByHex[substr(hash('crc32b', $a), -6)][] = strtolower($a);
                }
            }
        }
        if (($atByHex[$hex] ?? null)) $out = array_merge($out, $atByHex[$hex]);
    } catch (Throwable $e) {}
    return array_values(array_unique($out));
}

/** Exact-case address variants for feeder track/position lookups.
 *  The daemons store synthetic addresses as fly<gid>_<sn>X / air<race>_<n>X
 *  (uppercase X) while clients send them lowercase. Querying
 *  `lower(address) IN (...)` defeated the (address, ts_ms) indexes, so every
 *  id in a 30-minute replay chunk scanned the whole time range for all pilots
 *  (20-30 s per batch on prod, over the client's 25 s fetch timeout -> frozen
 *  replay markers). Exact IN (...) lists keep the address index usable; both
 *  cases are included for legacy rows. */
function feeder_address_variants(array $ids): array {
    $out = [];
    foreach ($ids as $raw) {
        $id = trim((string)$raw);
        if ($id === '') continue;
        $out[] = $id;
        $out[] = strtolower($id);
        if (preg_match('/^(fly\d+_[a-z0-9]+|air\d+_\d+)x$/i', $id, $m)) {
            $out[] = strtolower($m[1]) . 'X';
        }
    }
    return array_values(array_unique($out));
}

/** Airtribune config (meta.airtribune_config) with the admin override on top,
 *  mirroring flymasterConfig(): a deliberate admin stop is authoritative,
 *  task configs expire after 24 h or at their ends_at. */
function airtribuneConfig(PDO $pdo): array {
    $admin = airtribuneAdminConfig($pdo);
    if ($admin !== null) return $admin;
    try {
        $row = $pdo->query("SELECT value FROM meta WHERE key='airtribune_config'")->fetch(PDO::FETCH_ASSOC);
        if (!$row) return ['enabled' => false, 'group' => 0, 'race' => 0, 'groups' => []];
        $j = json_decode((string)$row['value'], true);
        if (!is_array($j)) return ['enabled' => false, 'group' => 0, 'race' => 0, 'groups' => []];
        $groups = fmCfgGroups(['groups' => $j['groups'] ?? ($j['races'] ?? null), 'group' => $j['group'] ?? ($j['race'] ?? 0)]);
        $savedAt = (int)($j['saved_at'] ?? 0);
        $endsAt = (int)($j['ends_at'] ?? 0);
        $fresh = $savedAt > 0 && time() - $savedAt <= 86400;
        $open = $endsAt <= 0 || time() <= $endsAt;
        return ['enabled' => !empty($j['enabled']) && $groups && $fresh && $open,
            'group' => $groups[0] ?? 0, 'race' => $groups[0] ?? 0, 'groups' => $groups];
    } catch (Throwable $e) { return ['enabled' => false, 'group' => 0, 'race' => 0, 'groups' => []]; }
}

/** Admin override for the Airtribune feeder (meta.airtribune_admin_config). */
function airtribuneAdminConfig(PDO $pdo): ?array {
    try {
        $row = $pdo->query("SELECT value FROM meta WHERE key='airtribune_admin_config'")->fetch(PDO::FETCH_ASSOC);
        if (!$row) return null;
        $j = json_decode((string)$row['value'], true);
        if (!is_array($j)) return null;
        if (empty($j['enabled'])) return ['enabled' => false, 'group' => 0, 'race' => 0, 'groups' => []];
        $savedAt = (int)($j['saved_at'] ?? 0);
        $endsAt = (int)($j['ends_at'] ?? 0);
        if ($savedAt <= 0 || time() - $savedAt > 86400 || ($endsAt > 0 && time() > $endsAt)) return null;
        $groups = fmCfgGroups(['groups' => $j['groups'] ?? ($j['races'] ?? null), 'group' => $j['group'] ?? ($j['race'] ?? 0)]);
        return $groups ? ['enabled' => true, 'group' => $groups[0], 'race' => $groups[0], 'groups' => $groups] : null;
    } catch (Throwable $e) { return null; }
}

/** Build the APRS-shaped line used for Airtribune targets (live feed + info).
 *  Same shape as flymasterAprsLine() minus the AGL token (Airtribune fixes
 *  carry MSL altitude only). Status 5/6 = airborne (FNT11), 4/7 = ground
 *  (FNT79); the id token is a stable per-pilot CRC suffix with type 7
 *  (paraglider), which both the client parser and packet_aircraft_type()
 *  decode first. */
function airtribuneAprsLine(array $r): string {
    $ts = (int)($r['ts_ms'] ?? 0);
    $lat = (float)($r['lat'] ?? 0); $lon = (float)($r['lon'] ?? 0);
    $ns = $lat >= 0 ? 'N' : 'S'; $ew = $lon >= 0 ? 'E' : 'W';
    $la = abs($lat); $lo = abs($lon);
    $latStr = sprintf('%02d%05.2f%s', (int)floor($la), ($la - floor($la)) * 60, $ns);
    $lonStr = sprintf('%03d%05.2f%s', (int)floor($lo), ($lo - floor($lo)) * 60, $ew);
    $course = str_pad((string)((int)round((float)($r['bearing'] ?? 0)) % 360), 3, '0', STR_PAD_LEFT);
    $knots = max(0, min(999, (int)round((float)($r['speed'] ?? 0) / 1.852)));
    $feet = max(0, min(999999, (int)round((float)($r['alt'] ?? 0) * 3.28084)));
    // Omit the fpm token when vario is unknown (NULL): coercing it to
    // +0fpm would display a false 0.0 m/s climb instead of "unknown".
    // (The Airtribune daemon derives genuine vario from the altitude
    // slope when the feed carries none, so a present value is trusted.)
    $fpmToken = (isset($r['vario']) && $r['vario'] !== null)
        ? sprintf(' %+dfpm', (int)round((float)$r['vario'] * 196.85)) : '';
    $status = isset($r['status']) && $r['status'] !== null ? (int)$r['status'] : null;
    $statusToken = ($status === 5 || $status === 6) ? ' FNT11' : (($status === 4 || $status === 7) ? ' FNT79' : '');
    $devHex = substr(hash('crc32b', (string)($r['address'] ?? '')), -6);
    $idToken = sprintf(' id%02x%s', (7 << 2), $devHex);
    $pilotName = str_replace('"', "'", clean_ogn_name($r['name'] ?? ''));
    $nameToken = $pilotName !== '' ? ' Name="' . $pilotName . '"' : '';
    return sprintf('%s>APRS,qAS,AirTribune:/%sh%s/%sg%03d/%03d/A=%06d%s%s !W05!%s%s',
        $r['address'], gmdate('His', intdiv($ts, 1000)), $latStr, $lonStr,
        $course, $knots, $feet, $idToken, $statusToken, $fpmToken, $nameToken);
}
function airtribuneLatest(PDO $pdo, string $id): ?array {
    try {
        if (!$pdo->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='airtribune_positions'")->fetchColumn()) return null;
        $atCols = $pdo->query('PRAGMA table_info(airtribune_positions)')->fetchAll(PDO::FETCH_COLUMN, 1);
        $recvExpr = in_array('recv_ms', $atCols, true) ? 'recv_ms' : 'NULL AS recv_ms';
        $candidates = [$id];
        foreach (feeder_addresses_for_hex($id, null, $pdo) as $fa) {
            if (str_starts_with($fa, 'air')) $candidates[] = $fa;
        }
        $vals = feeder_address_variants($candidates);
        $ph = implode(',', array_fill(0, count($vals), '?'));
        $st = $pdo->prepare("SELECT address,name,lat,lon,alt,speed,bearing,vario,status,ts_ms,$recvExpr FROM airtribune_positions WHERE address IN ($ph) ORDER BY ts_ms DESC LIMIT 1");
        $st->execute($vals);
        $r = $st->fetch(PDO::FETCH_ASSOC);
        if (!$r) return null;
        return ['id' => strtolower((string)$r['address']), 'raw' => airtribuneAprsLine($r),
            'timestamp' => (int)intdiv((int)$r['ts_ms'], 1000),
            'received' => (int)($r['recv_ms'] ?? 0) > 0 ? (int)intdiv((int)$r['recv_ms'], 1000) : (int)intdiv((int)$r['ts_ms'], 1000),
            'lat' => (float)$r['lat'], 'lon' => (float)$r['lon'], 'name' => (string)($r['name'] ?? '')];
    } catch (Throwable $e) { return null; }
}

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
        $fmPdo = open_fm_db($dbFile);
        // Resolve every stored alias, then return one stable ID for the device.
        // Shared links therefore keep pointing at the same hex even when the
        // newest APRS packet switches between FLR and FNT relays.
        $aliasIds = alias_ids_for_device($pdo, $id);
        $canonicalId = representative_aircraft_id($pdo, $id, $aliasIds);
        $lookupIds = array_values(array_unique(array_merge($aliasIds, [$canonicalId])));
        $placeholders = implode(',', array_fill(0, count($lookupIds), '?'));
        $infoSql = "
            SELECT a.id, a.ddb_id, a.raw, a.timestamp, a.lat, a.lon,
                   COALESCE(n.name, pn.name) AS name,
                   d.callsign, d.registration, d.model, d.aircraft_type
            FROM aircraft a
            LEFT JOIN names n ON a.id = n.id
            LEFT JOIN names pn ON a.ddb_id != '' AND a.ddb_id = pn.id
            LEFT JOIN ddb d ON a.ddb_id != '' AND a.ddb_id = d.id
            WHERE a.id IN ({$placeholders}) AND a.timestamp >= ?
            ORDER BY a.timestamp DESC
            LIMIT 1
        ";
        $params = $lookupIds;
        $params[] = time() - 86400;
        $stmt = $pdo->prepare($infoSql);
        $stmt->execute($params);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        $id = $canonicalId;

        if (!$row) {
            // Synthetic Flymaster addresses are not in the OGN aircraft table;
            // rebuild a last-known position from the feeder's latest row.
            $fm = $fmPdo ? flymasterLatest($fmPdo, $id) : null;
            if (!$fm) {
                // Airtribune synthetic addresses live in their own DB (= reload
                // restore for roster pilots, same as Flymaster above).
                $atPdoInfo = open_at_db($dbFile);
                $fm = $atPdoInfo ? airtribuneLatest($atPdoInfo, $id) : null;
            }
            if ($fm) {
                $json = json_encode([
                    'id' => $fm['id'], 'found' => true, 'hex_id' => '', 'aliases' => [$fm['id']],
                    'raw' => $fm['raw'], 'timestamp' => $fm['timestamp'],
                    'received' => $fm['received'] ?? $fm['timestamp'],
                    'lat' => $fm['lat'], 'lon' => $fm['lon'], 'name' => $fm['name'],
                    'ddb_id' => '', 'callsign' => '', 'registration' => '', 'model' => '', 'aircraft_type' => '',
                ], JSON_INVALID_UTF8_SUBSTITUTE);
                if ($json !== false) cache_set($cacheDir, $cacheKey, $json);
                echo $json !== false ? $json : '{"id":"' . $id . '","found":false}';
                exit;
            }
            $json = json_encode(['id' => $id, 'found' => false]);
            if ($json !== false) cache_set($cacheDir, $cacheKey, $json);
            echo $json !== false ? $json : '{"id":"' . $id . '","found":false}';
            exit;
        }

        $raw = (string)$row['raw'];
        $name = extract_ogn_stream_name($raw) ?: clean_ogn_name($row['name'] ?? '');
        $ddbId = strtolower((string)($row['ddb_id'] ?? ''));
        // A FANET relay may be the newest packet but carry no DDB hex; fall
        // back to the canonical device ID so shared links keep metadata.
        $hexId = callsign_hex_id($id);
        if ($ddbId === '' && $hexId !== '') {
            try {
                $ddbStmt = $pdo->prepare('SELECT callsign, registration, model, aircraft_type FROM ddb WHERE id = :id LIMIT 1');
                $ddbStmt->execute([':id' => $hexId]);
                if ($ddbRow = $ddbStmt->fetch(PDO::FETCH_ASSOC)) {
                    $row['callsign'] = (string)($ddbRow['callsign'] ?? '');
                    $row['registration'] = (string)($ddbRow['registration'] ?? '');
                    $row['model'] = (string)($ddbRow['model'] ?? '');
                    $row['aircraft_type'] = (string)($ddbRow['aircraft_type'] ?? '');
                    $ddbId = $hexId;
                }
            } catch (Throwable $e) {
                // Older installations may not have the DDB table yet.
            }
        }
        $json = json_encode([
            'id'          => $id,
            'found'       => true,
            'hex_id'      => callsign_hex_id($id),
            'aliases'     => $lookupIds,
            'raw'         => $raw,
            'timestamp'   => (int)$row['timestamp'],
            'received'    => (int)$row['timestamp'],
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

    // Flymaster history lives in its own DB; its newest point is part of the
    // cache key so a replay track does not stay stale for the cache TTL.
    $fmPdo = open_fm_db($dbFile);
    $fmStamp = 0;
    if ($fmPdo && fm_has_table_pdo($fmPdo, 'flymaster_tracks')) {
        try {
            $vals = feeder_address_variants([$id]);
            $ph = implode(',', array_fill(0, count($vals), '?'));
            $fmSt = $fmPdo->prepare("SELECT MAX(ts_ms) FROM flymaster_tracks WHERE address IN ($ph)");
            $fmSt->execute($vals);
            $fmStamp = (int)$fmSt->fetchColumn();
        } catch (Throwable $e) {}
    }
    $atPdo = open_at_db($dbFile);
    $atStamp = 0;
    if ($atPdo && at_has_table_pdo($atPdo, 'airtribune_tracks')) {
        try {
            $vals = feeder_address_variants([$id]);
            $ph = implode(',', array_fill(0, count($vals), '?'));
            $atSt = $atPdo->prepare("SELECT MAX(ts_ms) FROM airtribune_tracks WHERE address IN ($ph)");
            $atSt->execute($vals);
            $atStamp = (int)$atSt->fetchColumn();
        } catch (Throwable $e) {}
    }

    if ($since !== false && $since !== null) {
        $cutoff     = max($now - 86400, min($now, $since));
        $cacheKey   = 'trk6_' . md5($id . '_since_' . $cutoff . ($full ? '_full' : '') . '_fm' . $fmStamp . '_at' . $atStamp);
        $metaWindow = max(0, $now - $cutoff);
    } else {
        $window = filter_input(INPUT_GET, 'window', FILTER_VALIDATE_INT);
        if ($window === false || $window === null) $window = 900;
        $window     = max(60, min(86400, $window));
        $cutoff     = $now - $window;
        $cacheKey   = 'trk6_' . md5($id . '_win_' . $window . ($full ? '_full' : '') . '_fm' . $fmStamp . '_at' . $atStamp);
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
        // Keep the NEWEST fixes when the cap binds: an ascending LIMIT
        // silently kept the oldest part of a dense track, so a 12 h display
        // window was truncated to its first ~5.5 h at 1 Hz (the part the map
        // shows, near "now", was missing).
        $stmt = $pdo->prepare('
            SELECT id, lat, lon, alt, ts FROM (
                SELECT id, lat, lon, alt, ts
                FROM tracks
                WHERE id IN (' . $placeholders . ') AND ts >= ?
                ORDER BY ts DESC
                LIMIT ' . ($full ? 100000 : 20000) . '
            ) ORDER BY ts ASC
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
        // Flymaster points are not in the OGN tracks table. Merge them here so
        // replaying a Flymaster address yields the same point format ([lat,lon,
        // alt,ts seconds]) and a usable instrument HUD. Clients request feeder
        // tracks by CRC hex (selectedTracks keys), so resolve hex -> feeder
        // addresses first or the fly/at lookups below silently return nothing.
        $fmIds = [$id];
        $atIds = [$id];
        if (preg_match('/^[0-9a-f]{6}$/', $id)) {
            foreach (feeder_addresses_for_hex($id, $fmPdo, $atPdo) as $fa) {
                if (str_starts_with($fa, 'fly')) $fmIds[] = $fa; else $atIds[] = $fa;
            }
        }
        if ($fmPdo && fm_has_table_pdo($fmPdo, 'flymaster_tracks')) {
            try {
                $fmVals = feeder_address_variants($fmIds);
                $fmPh = implode(',', array_fill(0, count($fmVals), '?'));
                $fmTracks = $fmPdo->prepare('
                    SELECT lat, lon, alt, ts_ms FROM (
                        SELECT lat, lon, alt, ts_ms FROM flymaster_tracks
                        WHERE address IN (' . $fmPh . ') AND ts_ms >= ?
                        ORDER BY ts_ms DESC LIMIT ' . ($full ? 100000 : 20000) . '
                    ) ORDER BY ts_ms ASC
                ');
                $fmTracks->execute(array_merge($fmVals, [$cutoff * 1000]));
                while ($fmRow = $fmTracks->fetch(PDO::FETCH_ASSOC)) {
                    $ts = intdiv((int)$fmRow['ts_ms'], 1000);
                    if ($ts < $cutoff) continue;
                    $rows[] = [
                        'id' => $id,
                        'lat' => (float)$fmRow['lat'],
                        'lon' => (float)$fmRow['lon'],
                        'alt' => $fmRow['alt'] !== null ? (float)$fmRow['alt'] : null,
                        'ts'  => $ts,
                    ];
                }
            } catch (Throwable $e) {}
        }
        // Airtribune points live in their own DB, merged the same way.
        if ($atPdo && at_has_table_pdo($atPdo, 'airtribune_tracks')) {
            try {
                $atVals = feeder_address_variants($atIds);
                $atPh = implode(',', array_fill(0, count($atVals), '?'));
                $atTracks = $atPdo->prepare('
                    SELECT lat, lon, alt, ts_ms FROM (
                        SELECT lat, lon, alt, ts_ms FROM airtribune_tracks
                        WHERE address IN (' . $atPh . ') AND ts_ms >= ?
                        ORDER BY ts_ms DESC LIMIT ' . ($full ? 100000 : 20000) . '
                    ) ORDER BY ts_ms ASC
                ');
                $atTracks->execute(array_merge($atVals, [$cutoff * 1000]));
                while ($atRow = $atTracks->fetch(PDO::FETCH_ASSOC)) {
                    $ts = intdiv((int)$atRow['ts_ms'], 1000);
                    if ($ts < $cutoff) continue;
                    $rows[] = [
                        'id' => $id,
                        'lat' => (float)$atRow['lat'],
                        'lon' => (float)$atRow['lon'],
                        'alt' => $atRow['alt'] !== null ? (float)$atRow['alt'] : null,
                        'ts'  => $ts,
                    ];
                }
            } catch (Throwable $e) {}
        }
        $rows = clean_merged_track_rows($rows, $id);
        $points = [];
        foreach ($rows as $row) {
            $points[] = [$row['lat'], $row['lon'], $row['alt'], $row['ts']];
        }
        // Display-only 1 Hz grid for Flymaster devices; scoring uses raw rows.
        if ((isset($fmIds) && count($fmIds) > 1) || preg_match('/^fly\d+_[a-z0-9]+x$/i', $id)) $points = resample_points_1hz($points);

        $total = count($points);
        if (!$full && $total > 1500) {
            // 1500 points per hour of ACTUAL flight time (from point timestamps)
            $firstTs = $points[0][3] ?? $now;
            $lastTs  = $points[$total - 1][3] ?? $now;
            $flightHours = max(1, ($lastTs - $firstTs) / 3600);
            $maxPoints = 1500 * $flightHours;
            if ($total > $maxPoints) {
                $step = (int)ceil($total / $maxPoints);
                $thinned = [];
                for ($i = 0; $i < $total; $i += $step) {
                    $thinned[] = $points[$i];
                }
                if ($thinned[count($thinned) - 1][3] !== $points[$total - 1][3]) {
                    $thinned[] = $points[$total - 1];
                }
                $points = $thinned;
            }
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

// --- 2b. Binary track transport (additive; JSON ?track=1 unchanged) ---
// ?tracks_bin=1&ids=a,b,c for a whole replay field, or ?track_bin=1&id=a
// for the same single-pilot shape as ?track=1. Points stay [lat,lon,alt,ts]
// with each fix's own seconds; four little-endian Int16 delta planes follow a
// uint32 length + JSON header (32767 = keyframe, -32768 = no value).
$binaryTracksMulti = isset($_GET['tracks_bin']) && $_GET['tracks_bin'] === '1';
$binaryTrackOne = isset($_GET['track_bin']) && $_GET['track_bin'] === '1';
if ($binaryTracksMulti || $binaryTrackOne) {
    header('Content-Type: application/octet-stream');

    $ids = [];
    if ($binaryTrackOne) {
        $id = strtolower(trim((string)($_GET['id'] ?? '')));
        if ($id !== '' && preg_match('/^[a-z0-9_-]{1,20}$/', $id)) $ids[] = $id;
    } else {
        foreach (explode(',', (string)($_GET['ids'] ?? '')) as $part) {
            $id = strtolower(trim($part));
            if ($id !== '' && preg_match('/^[a-z0-9_-]{1,20}$/', $id) && !in_array($id, $ids, true)) $ids[] = $id;
        }
    }
    $now = time();
    $since = filter_input(INPUT_GET, 'since', FILTER_VALIDATE_INT);
    if ($since !== false && $since !== null) {
        $cutoff = max($now - 86400, min($now, $since));
    } else {
        $window = filter_input(INPUT_GET, 'window', FILTER_VALIDATE_INT);
        if ($window === false || $window === null) $window = 900;
        $window = max(60, min(86400, $window));
        $cutoff = $now - $window;
    }
    // Optional upper bound so the replay field can fetch aligned time chunks
    // instead of the whole window in one payload.
    $until = filter_input(INPUT_GET, 'until', FILTER_VALIDATE_INT);
    $until = ($until !== false && $until !== null && (int)$until > $cutoff) ? min($now + 86400, (int)$until) : 0;
    $full = isset($_GET['full']) && $_GET['full'] === '1';
    $cacheKey = 'trkbin2_' . md5(implode(',', $ids) . '_' . $cutoff . ($until ? '_u' . $until : '') . ($full ? '_full' : '') . ($binaryTrackOne ? '_one' : ''));
    if (count($ids) < 1 || count($ids) > 120) {
        http_response_code(400);
        echo '{}';
        exit;
    }
    // Immutable past windows (replay chunks ending >2h ago, after any
    // Flymaster backfill has settled) get a day-long cache: the underlying
    // tracks never change, so repeat replays/scrubs serve from disk instead
    // of regenerating. Live fetches (no $until) keep the 4 s TTL.
    $trackTtl = ($until > 0 && $until < $now - 7200) ? 86400 : 4;
    header('Cache-Control: public, max-age=' . $trackTtl);
    if (($cached = cache_get($cacheDir, $cacheKey, $trackTtl)) !== null) {
        echo $cached;
        exit;
    }

    $pilots = [];
    $plane = [[], [], [], []];
    try {
        $pdo = is_file($dbFile) ? open_db($dbFile) : null;
        $fmPdo = open_fm_db($dbFile);
        $atPdo = open_at_db($dbFile);
        foreach ($ids as $id) {
            $rows = [];
            if ($pdo) {
                $trackIds = alias_ids_for_device($pdo, $id);
                $placeholders = implode(',', array_fill(0, count($trackIds), '?'));
                $stmt = $pdo->prepare('
                    SELECT id, lat, lon, alt, ts FROM tracks
                    WHERE id IN (' . $placeholders . ') AND ts >= ?' . ($until ? ' AND ts <= ?' : '') . '
                    ORDER BY ts ASC LIMIT ' . ($full ? 100000 : 20000) . '
                ');
                $params = $trackIds;
                $params[] = $cutoff;
                if ($until) $params[] = $until;
                $stmt->execute($params);
                while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
                    $rows[] = [
                        'id' => (string)$row['id'],
                        'lat' => (float)$row['lat'],
                        'lon' => (float)$row['lon'],
                        'alt' => $row['alt'] !== null ? (float)$row['alt'] : null,
                        'ts' => (int)$row['ts'],
                    ];
                }
            }
            // Clients request feeder tracks by CRC hex (selectedTracks keys);
            // resolve hex -> feeder addresses or these lookups return nothing.
            $fmIds = [$id];
            $atIds = [$id];
            if (preg_match('/^[0-9a-f]{6}$/', $id)) {
                foreach (feeder_addresses_for_hex($id, $fmPdo, $atPdo) as $fa) {
                    if (str_starts_with($fa, 'fly')) $fmIds[] = $fa; else $atIds[] = $fa;
                }
            }
            if ($fmPdo && fm_has_table_pdo($fmPdo, 'flymaster_tracks')) {
                try {
                    $fmVals = feeder_address_variants($fmIds);
                    $fmPh = implode(',', array_fill(0, count($fmVals), '?'));
                    $fmTracks = $fmPdo->prepare('
                        SELECT lat, lon, alt, ts_ms FROM flymaster_tracks
                        WHERE address IN (' . $fmPh . ') AND ts_ms >= ?' . ($until ? ' AND ts_ms <= ?' : '') . '
                        ORDER BY ts_ms ASC LIMIT ' . ($full ? 100000 : 20000) . '
                    ');
                    $fmTracks->execute(array_merge($fmVals, [$cutoff * 1000], $until ? [$until * 1000] : []));
                    while ($fmRow = $fmTracks->fetch(PDO::FETCH_ASSOC)) {
                        $ts = intdiv((int)$fmRow['ts_ms'], 1000);
                        if ($ts < $cutoff) continue;
                        $rows[] = [
                            'id' => $id,
                            'lat' => (float)$fmRow['lat'],
                            'lon' => (float)$fmRow['lon'],
                            'alt' => $fmRow['alt'] !== null ? (float)$fmRow['alt'] : null,
                            'ts' => $ts,
                        ];
                    }
                } catch (Throwable $e) {}
            }
            if ($atPdo && at_has_table_pdo($atPdo, 'airtribune_tracks')) {
                try {
                    $atVals = feeder_address_variants($atIds);
                    $atPh = implode(',', array_fill(0, count($atVals), '?'));
                    $atTracks = $atPdo->prepare('
                        SELECT lat, lon, alt, ts_ms FROM airtribune_tracks
                        WHERE address IN (' . $atPh . ') AND ts_ms >= ?' . ($until ? ' AND ts_ms <= ?' : '') . '
                        ORDER BY ts_ms ASC LIMIT ' . ($full ? 100000 : 20000) . '
                    ');
                    $atTracks->execute(array_merge($atVals, [$cutoff * 1000], $until ? [$until * 1000] : []));
                    while ($atRow = $atTracks->fetch(PDO::FETCH_ASSOC)) {
                        $ts = intdiv((int)$atRow['ts_ms'], 1000);
                        if ($ts < $cutoff) continue;
                        $rows[] = [
                            'id' => $id,
                            'lat' => (float)$atRow['lat'],
                            'lon' => (float)$atRow['lon'],
                            'alt' => $atRow['alt'] !== null ? (float)$atRow['alt'] : null,
                            'ts' => $ts,
                        ];
                    }
                } catch (Throwable $e) {}
            }
            $rows = clean_merged_track_rows($rows, $id);
            $points = [];
            foreach ($rows as $row) {
                $points[] = [$row['lat'], $row['lon'], $row['alt'], $row['ts']];
            }
            if ((isset($fmIds) && count($fmIds) > 1) || preg_match('/^fly\d+_[a-z0-9]+x$/i', $id)) $points = resample_points_1hz($points);
            $total = count($points);
            if (!$full && $total > 1500) {
                // 1500 points per hour of ACTUAL flight time (from point timestamps)
                $firstTs = $points[0][3] ?? $now;
                $lastTs  = $points[$total - 1][3] ?? $now;
                $flightHours = max(1, ($lastTs - $firstTs) / 3600);
                $maxPoints = 1500 * $flightHours;
                if ($total > $maxPoints) {
                    $stepPx = (int)ceil($total / $maxPoints);
                    $thinned = [];
                    for ($i = 0; $i < $total; $i += $stepPx) $thinned[] = $points[$i];
                    if ($thinned[count($thinned) - 1][3] !== $points[$total - 1][3]) $thinned[] = $points[$total - 1];
                    $points = $thinned;
                }
            }

            $keyframes = [];
            $lat = 0; $lon = 0; $alt = null; $ts = 0;
            foreach ($points as $i => $point) {
                $la = (int)round($point[0] * 1e5);
                $lo = (int)round($point[1] * 1e5);
                $al = $point[2] !== null ? (int)round($point[2]) : null;
                $t = (int)$point[3];
                $need = $i === 0 || abs($la - $lat) > 30000 || abs($lo - $lon) > 30000 || abs($t - $ts) > 30000 ||
                    ($al === null) !== ($alt === null) || ($al !== null && abs($al - $alt) > 30000);
                if ($need) {
                    $keyframes[] = [$i, $la, $lo, $al, $t];
                    $lat = $la; $lon = $lo; $alt = $al; $ts = $t;
                    $plane[0][] = 32767; $plane[1][] = 32767; $plane[2][] = 32767; $plane[3][] = 32767;
                } else {
                    $plane[0][] = $la - $lat;
                    $plane[1][] = $lo - $lon;
                    $plane[2][] = $al === null ? -32768 : $al - $alt;
                    $plane[3][] = $t - $ts;
                    $lat = $la; $lon = $lo; $ts = $t;
                    if ($al !== null) $alt = $al;
                }
            }
            $pilots[] = ['id' => $id, 'n' => count($points), 'keyframes' => $keyframes];
        }

        $meta = ['v' => 1, 'pilots' => $pilots];
        if ($binaryTrackOne) {
            // Keep the single-pilot response shape aligned with ?track=1 for
            // callers that read id/window/merged_ids alongside points.
            $meta['id'] = $ids[0];
            $meta['window'] = $now - $cutoff;
            $meta['merged_ids'] = $pdo ? alias_ids_for_device($pdo, $ids[0]) : [$ids[0]];
        }
        $header = json_encode($meta);
        if ($header === false) throw new RuntimeException('header encode failed');
        $blob = pack('V', strlen($header)) . $header;
        foreach ($plane as $values) {
            foreach (array_chunk($values, 512) as $chunk) {
                $blob .= pack('v*', ...array_map(static fn($v) => $v & 0xffff, $chunk));
            }
        }
        cache_set($cacheDir, $cacheKey, $blob);
        echo $blob;
    } catch (Throwable $e) {
        http_response_code(500);
        header('Cache-Control: no-store');
        echo json_encode(['error' => 'Binary track read error']);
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

    $hours = filter_input(INPUT_GET, 'hours', FILTER_VALIDATE_INT);
    if ($hours !== 1 && $hours !== 6) $hours = 6;
    header('Cache-Control: public, max-age=' . THERMAL_CACHE_TTL);
    $cacheKey = 'thm_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f_%d_h%d', $south, $north, $w, $e, $fullWorld ? 1 : 0, $hours));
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
        $cutoff = time() - ($hours * 3600);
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

        // Flymaster fixes are not in the collector's `thermals` table (no DDB
        // entry for synthetic addresses), so derive the same climb samples
        // here. Only paraglider-icon pilots count; retrieve cars must not
        // generate thermal heat.
        try {
            $fmThermal = open_fm_db($dbFile);
            if ($fmThermal && fm_has_table_pdo($fmThermal, 'flymaster_tracks')) {
                $vehicles = [];
                $cols = $fmThermal->query('PRAGMA table_info(flymaster_names)')->fetchAll(PDO::FETCH_COLUMN, 1);
                if (in_array('icon', $cols, true)) {
                    foreach ($fmThermal->query("SELECT sn FROM flymaster_names WHERE lower(COALESCE(icon,'')) LIKE '%fourbyfour%'") as $vr) {
                        $vehicles[strtolower((string)$vr['sn'])] = true;
                    }
                }
                $fmParams = [':f' => $cutoff * 1000, ':t' => time() * 1000];
                if (!$fullWorld) { $fmParams[':west'] = $w; $fmParams[':east'] = $e; }
                $fmStmt = $fmThermal->prepare("SELECT address,lat,lon,alt,ts_ms FROM flymaster_tracks
                    WHERE ts_ms >= :f AND ts_ms <= :t AND lat BETWEEN :south AND :north
                      AND {$lonClause} AND alt IS NOT NULL
                    ORDER BY address, ts_ms ASC LIMIT 40000");
                $fmStmt->bindValue(':south', $south, PDO::PARAM_STR);
                $fmStmt->bindValue(':north', $north, PDO::PARAM_STR);
                foreach ($fmParams as $k => $v) $fmStmt->bindValue($k, $v, is_int($v) ? PDO::PARAM_INT : PDO::PARAM_STR);
                $fmStmt->execute();
                $prevThermal = [];
                while ($fr = $fmStmt->fetch(PDO::FETCH_ASSOC)) {
                    $addr = strtolower((string)$fr['address']);
                    if (!preg_match('/_(\d+)X$/i', $addr, $sm) || isset($vehicles[$sm[1]])) continue;
                    $ts = (int)intdiv((int)$fr['ts_ms'], 1000);
                    $alt = (float)$fr['alt'];
                    $pv = $prevThermal[$addr] ?? null;
                    if ($pv === null) { $prevThermal[$addr] = [$ts, $alt, (float)$fr['lat'], (float)$fr['lon'], 0]; continue; }
                    $dt = $ts - $pv[0];
                    // Compare 3 s spans: Flymaster tracks are 1 Hz, so each
                    // consecutive fix is ~1 s apart and never meets the
                    // collector's 3 s minimum on its own.
                    if ($dt >= 3) {
                        if ($dt <= 15) {
                            $climb = ($alt - $pv[1]) / $dt;
                            $speedKmh = sounding_haversine_km($pv[2], $pv[3], (float)$fr['lat'], (float)$fr['lon']) * 3600.0 / $dt;
                            // Same jitter guard as the collector: a stationary
                            // device (speed ~0) with altitude noise is not a
                            // thermal, and a single spike is not either.
                            $qualifies = $speedKmh >= 8.0 && $climb >= 1.5 && $climb <= 15.0 && $speedKmh <= 55.0;
                            $streak = $qualifies ? ((int)($pv[4] ?? 0) + 1) : 0;
                            if ($qualifies && $streak >= 2) {
                                $heat[] = [round((float)$fr['lat'], 4), round((float)$fr['lon'], 4), round($climb, 2)];
                            }
                            $prevThermal[$addr] = [$ts, $alt, (float)$fr['lat'], (float)$fr['lon'], $streak];
                        } else {
                            $prevThermal[$addr] = [$ts, $alt, (float)$fr['lat'], (float)$fr['lon'], 0];
                        }
                    }
                }
                $fmThermal = null;
            }
        } catch (Throwable $e) {}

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

// --- 3b. Precomputed Wind Aloft Availability Grid ---
if (isset($_GET['sounding_grid']) && $_GET['sounding_grid'] === '1') {
    header('Cache-Control: public, max-age=300');
    $gridFile = $cacheDir . '/sounding_grid_v1.json';
    if (is_file($gridFile)) {
        $data = @file_get_contents($gridFile);
        if ($data !== false && $data !== '') {
            echo $data;
            exit;
        }
    }
    echo json_encode([
        'generated_at' => time(),
        'window_sec' => 3600,
        'cell_deg' => 0.5,
        'band_m' => 500,
        'cells' => [],
    ]);
    exit;
}

/** Nearest active surface weather station to the requested map centre. */
function sounding_surface_reference(PDO $pdo, float $south, float $north, float $west, float $east, bool $fullWorld): ?array {
    $centerLat = ($south + $north) / 2.0;
    $midLon = ($east < $west) ? $west + (($east + 360.0 - $west) / 2.0) : ($west + $east) / 2.0;
    $centerLon = normalize_lon_value($midLon);
    $stationLonClause = $fullWorld
        ? '1=1'
        : (($west <= $east) ? 's.lon BETWEEN :west AND :east' : '(s.lon >= :west OR s.lon <= :east)');

    $stmt = $pdo->prepare("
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
    $params = [':wxCutoff' => time() - 1800, ':south' => $south, ':north' => $north];
    if (!$fullWorld) {
        $params[':west'] = $west;
        $params[':east'] = $east;
    }
    $stmt->execute($params);

    $best = null;
    while ($row = $stmt->fetch(PDO::FETCH_ASSOC)) {
        $wx = json_decode((string)$row['wx_json'], true);
        if (!is_array($wx)) continue;
        $tempC = isset($wx['tempC']) && is_numeric($wx['tempC']) ? (float)$wx['tempC'] : null;
        $humidity = isset($wx['humidityPct']) && is_numeric($wx['humidityPct']) ? (float)$wx['humidityPct'] : null;
        $lclAgl = sounding_lcl_agl($tempC, $humidity);
        if ($tempC === null || $lclAgl === null) continue;
        $dir = isset($wx['dir']) && is_numeric($wx['dir']) ? (int)round((float)$wx['dir']) % 360 : null;
        $spd = isset($wx['spdKmh']) && is_numeric($wx['spdKmh']) ? (float)$wx['spdKmh'] : null;
        if ($spd !== null && ($spd < 0.0 || $spd > 200.0)) $spd = null;
        $distance = sounding_haversine_km($centerLat, $centerLon, (float)$row['lat'], (float)$row['lon']);
        if ($best === null || $distance < $best['distance']) {
            $elevM = null;
            if (preg_match('/\/A=(-?\d{6})/', (string)$row['station_raw'], $am)) {
                $elevM = round((int)$am[1] * 0.3048, 1);
            }
            $stationId = strtoupper((string)$row['id']);
            $best = [
                'distance' => $distance,
                'surface' => [
                    'station' => (string)$row['station_name'] !== '' ? (string)$row['station_name'] : $stationId,
                    'station_id' => $stationId,
                    'station_lat' => round((float)$row['lat'], 6),
                    'station_lon' => round((float)$row['lon'], 6),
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
    return $best === null ? null : $best['surface'];
}

/** Encode, cache and emit a standard sounding payload. */
function sounding_emit_payload(array $payload, string $cacheDir, string $cacheKey): void {
    $json = json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json !== false) {
        cache_set($cacheDir, $cacheKey, $json);
        echo $json;
    } else {
        echo json_encode(['available' => false, 'reason' => 'Sounding response could not be encoded.', 'layers' => []]);
    }
}

// --- 3c. Live Wind Aloft & Thermal Ceiling Sounding Endpoint ---
if (isset($_GET['sounding']) && $_GET['sounding'] === '1') {
    // Point mode is the local wind path: samples are limited to a radius
    // around one coordinate instead of being spread over the whole viewport.
    $pointLat = filter_input(INPUT_GET, 'lat', FILTER_VALIDATE_FLOAT);
    $pointLon = filter_input(INPUT_GET, 'lon', FILTER_VALIDATE_FLOAT);
    $radiusInput = filter_input(INPUT_GET, 'radius_km', FILTER_VALIDATE_FLOAT);
    $pointMode = $pointLat !== null && $pointLat !== false && $pointLon !== null && $pointLon !== false;
    $radiusKm = 0.0;
    $boundsSource = null;
    // Optional time window for time-resolved profiles: ?at=<epoch>&window_min=<n>
    // selects samples in [at-window, at]; defaults to the trailing hour.
    $atInput = filter_input(INPUT_GET, 'at', FILTER_VALIDATE_INT);
    $winMinInput = filter_input(INPUT_GET, 'window_min', FILTER_VALIDATE_INT);
    $winSec = ($winMinInput === false || $winMinInput === null) ? 3600 : max(300, min(14400, (int)$winMinInput * 60));
    $winEnd = ($atInput !== false && $atInput !== null && (int)$atInput > 0) ? min((int)$atInput, time()) : time();
    $winStart = $winEnd - $winSec;
    if ($pointMode) {
        $radiusKm = ($radiusInput === null || $radiusInput === false) ? 25.0 : (float)$radiusInput;
        if (!is_finite((float)$pointLat) || !is_finite((float)$pointLon) || !is_finite($radiusKm) ||
            (float)$pointLat < -85.0 || (float)$pointLat > 85.0 ||
            $radiusKm < 1.0 || $radiusKm > 50.0) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid local wind point or radius']);
            exit;
        }
        $pointLat = (float)$pointLat;
        $pointLon = normalize_lon_value((float)$pointLon);
        $latDelta = $radiusKm / 111.32;
        $cosLat = max(0.01, cos(deg2rad($pointLat)));
        $lonDelta = min(180.0, $radiusKm / (111.32 * $cosLat));
        $boundsSource = [
            'south' => $pointLat - $latDelta,
            'north' => $pointLat + $latDelta,
            'west' => $pointLon - $lonDelta,
            'east' => $pointLon + $lonDelta,
        ];
    }

    $bounds = parse_bounds($boundsSource);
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
    $winKey = ($atInput !== false && $atInput !== null) ? '_w' . $winSec . '_a' . (int)floor($winEnd / 300) : '';
    if ($pointMode) {
        $cacheKey = 'snd_v6_pt_' . md5(sprintf('%.3f_%.3f_%d', $pointLat, $pointLon, (int)round($radiusKm))) . $winKey;
    } else {
        $cacheKey = 'snd_v6_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f', $s02, $n02, $w02, $e02)) . $winKey;
    }
    $pointMeta = $pointMode
        ? ['center_lat' => $pointLat, 'center_lon' => $pointLon, 'radius_km' => $radiusKm]
        : [];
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
        $cutoff = $winStart;

        // Fast path: reuse the per-aircraft turn/climb results produced by the
        // CLI worker. Only the small surface-weather lookup remains on request.
        $detail = sounding_detail_cache_read($cacheDir);
        if ($detail !== null) {
            if ($pointMode) {
                [$turnSamples, $climbAlts, $climbIds] = sounding_detail_samples_for_point(
                    $detail, $pointLat, $pointLon, $radiusKm, $cutoff, $winEnd
                );
            } else {
                [$turnSamples, $climbAlts, $climbIds] = sounding_detail_samples_for_bounds(
                    $detail, $south, $north, $w, $e, $fullWorld, $cutoff, $winEnd
                );
            }
            header('X-OGN-Sounding-Source: derived');
            sounding_emit_payload(array_merge($pointMeta, [
                'available' => true,
                'generated_at' => time(),
                'window_sec' => $winSec,
                'window_start' => $winStart,
                'window_end' => $winEnd,
                'thermal_ceiling_m' => sounding_thermal_ceiling($climbAlts, $climbIds),
                'surface' => sounding_surface_reference($pdo, $south, $north, $w, $e, $fullWorld),
                'layers' => sounding_aggregate_turn_samples($turnSamples),
            ]), $cacheDir, $cacheKey);
            exit;
        }

        $params = [':south' => $south, ':north' => $north, ':cutoff' => $cutoff, ':until' => $winEnd];
        if ($fullWorld) {
            $lonClause = '1=1';
        } else {
            $lonClause = ($w <= $e) ? 't.lon BETWEEN :west AND :east' : '(t.lon >= :west OR t.lon <= :east)';
            $params[':west'] = $w;
            $params[':east'] = $e;
        }

        // Resolve candidate aircraft first, then filter by type in PHP. The
        // larger candidate budget stops busy station/ADS-B traffic from pushing
        // gliders and paragliders out before their packet/DDB type is known.
        $idStmt = $pdo->prepare("
            SELECT t.id
            FROM tracks t
            WHERE t.ts >= :cutoff AND t.ts <= :until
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
                  AND t.ts >= :cutoff AND t.ts <= :until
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
            if ($pointMode) {
                $entry['pts'] = sounding_points_within_radius($entry['pts'], $pointLat, $pointLon, $radiusKm);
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

        header('X-OGN-Sounding-Source: computed');
        sounding_emit_payload(array_merge($pointMeta, [
            'available' => true,
            'generated_at' => time(),
            'window_sec' => $winSec,
            'window_start' => $winStart,
            'window_end' => $winEnd,
            'thermal_ceiling_m' => sounding_thermal_ceiling($climbAlts, $climbIds),
            'surface' => sounding_surface_reference($pdo, $south, $north, $w, $e, $fullWorld),
            'layers' => sounding_aggregate_turn_samples($turnSamples),
        ]), $cacheDir, $cacheKey);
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

// --- 3d. Bircom Meshtastic Nodes Endpoint ---
if (isset($_GET['bircom']) && $_GET['bircom'] === '1') {
    header('Cache-Control: public, max-age=60');
    $cacheKey = 'bircom_nodes_v1';
    $cached = cache_get($cacheDir, $cacheKey, 60);
    if ($cached !== null) { echo $cached; exit; }

    $payload = null;
    $url = 'https://tracker.bircom.in/api/nodes';
    // Fail fast here: the server keeps a 1-hour stale copy for outages, and the
    // client no longer times out while we try a slow upstream twice.
    $ctx = stream_context_create(['http' => ['timeout' => 4, 'ignore_errors' => true, 'header' => "Accept: application/json\r\n"]]);
    $raw = @file_get_contents($url, false, $ctx);
    if ($raw !== false) {
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) $payload = $decoded;
    }
    if ($payload === null && function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 4,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
        ]);
        $raw = curl_exec($ch);
        curl_close($ch);
        if (is_string($raw) && $raw !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) $payload = $decoded;
        }
    }
    if ($payload === null) {
        $stale = cache_get($cacheDir, $cacheKey, 3600);
        if ($stale !== null) { header('X-OGN-Stale: 1'); echo $stale; exit; }
        echo json_encode(['nodes' => [], 'error' => 'Bircom fetch failed']);
        exit;
    }

    $cutoff = time() - 86400;
    $nodes = [];
    foreach ($payload as $n) {
        if (!is_array($n)) continue;
        $lat = $n['latitude'] ?? null;
        $lon = $n['longitude'] ?? null;
        if (!is_numeric($lat) || !is_numeric($lon)) continue;
        $lat = ((float)$lat) / 1e7;
        $lon = ((float)$lon) / 1e7;
        if ($lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) continue;
        if (abs($lat) < 0.0001 && abs($lon) < 0.0001) continue;
        $ts = strtotime((string)($n['positionUpdatedAt'] ?? $n['updatedAt'] ?? ''));
        if ($ts === false) $ts = 0;
        if ($ts < $cutoff) continue;
        $name = trim((string)($n['longName'] ?? ''));
        if ($name === '') $name = trim((string)($n['shortName'] ?? ''));
        if ($name === '') $name = 'Bircom ' . (string)($n['nodeId'] ?? '');
        $nodes[] = [
            'id' => (string)($n['nodeId'] ?? ''),
            'name' => $name,
            'lat' => $lat,
            'lon' => $lon,
            'alt' => is_numeric($n['altitude'] ?? null) ? (float)$n['altitude'] : null,
            'agl' => is_numeric($n['aboveGroundLevel'] ?? null) ? (float)$n['aboveGroundLevel'] : null,
            'ts' => $ts,
        ];
    }
    $json = json_encode(['nodes' => $nodes, 'ts' => time()], JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json !== false) { cache_set($cacheDir, $cacheKey, $json); echo $json; }
    else echo json_encode(['nodes' => []]);
    exit;
}

// --- 3e. Bircom Meshtastic Node Track Endpoint ---
if (isset($_GET['bircom_track']) && $_GET['bircom_track'] === '1') {
    header('Cache-Control: public, max-age=60');
    $nodeId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($_GET['id'] ?? ''));
    if ($nodeId === '') {
        http_response_code(400);
        echo json_encode(['points' => [], 'error' => 'Missing id']);
        exit;
    }
    $since = trim((string)($_GET['since'] ?? ''));
    $cacheKey = 'bircom_track_v1_' . sha1($nodeId . '|' . $since);
    $cached = cache_get($cacheDir, $cacheKey, 60);
    if ($cached !== null) { echo $cached; exit; }

    $url = 'https://tracker.bircom.in/api/node/' . rawurlencode($nodeId) . '/positions';
    if ($since !== '') $url .= '?since=' . rawurlencode($since);
    $payload = null;
    $ctx = stream_context_create(['http' => ['timeout' => 5, 'ignore_errors' => true, 'header' => "Accept: application/json\r\n"]]);
    $raw = @file_get_contents($url, false, $ctx);
    if ($raw !== false) {
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) $payload = $decoded;
    }
    if ($payload === null && function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 5,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
        ]);
        $raw = curl_exec($ch);
        curl_close($ch);
        if (is_string($raw) && $raw !== '') {
            $decoded = json_decode($raw, true);
            if (is_array($decoded)) $payload = $decoded;
        }
    }
    if ($payload === null) {
        $stale = cache_get($cacheDir, $cacheKey, 3600);
        if ($stale !== null) { header('X-OGN-Stale: 1'); echo $stale; exit; }
        echo json_encode(['points' => [], 'error' => 'Bircom track fetch failed']);
        exit;
    }
    $json = json_encode(['points' => $payload, 'ts' => time()], JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json !== false) { cache_set($cacheDir, $cacheKey, $json); echo $json; }
    else echo json_encode(['points' => []]);
    exit;
}

// --- 4. 24-Hour Time-Lapse Replay Endpoint ---
$binaryReplay = isset($_GET['replay_bin']) && $_GET['replay_bin'] === '1';
if ($binaryReplay || (isset($_GET['replay']) && $_GET['replay'] === '1')) {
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

    // Flymaster history lives in its own DB; its newest fix joins the cache key
    // so live replay slices do not stay stale for the cache TTL.
    $fmPdo = open_fm_db($dbFile);
    $fmStamp = 0;
    if ($fmPdo && fm_has_table_pdo($fmPdo, 'flymaster_tracks')) {
        try { $fmStamp = (int)$fmPdo->query('SELECT MAX(ts_ms) FROM flymaster_tracks')->fetchColumn(); } catch (Throwable $e) {}
    }
    $atPdo = open_at_db($dbFile);
    $atStamp = 0;
    if ($atPdo && at_has_table_pdo($atPdo, 'airtribune_tracks')) {
        try { $atStamp = (int)$atPdo->query('SELECT MAX(ts_ms) FROM airtribune_tracks')->fetchColumn(); } catch (Throwable $e) {}
    }

    // Slice buckets >2h in the past are immutable (backfill settled): cache
    // them for a day. The key still carries fm/at stamps, so any late
    // backfill arrival naturally keys fresh instead of serving stale.
    $replayTtl = $tsBucket < time() - 7200 ? 86400 : 30;
    header('Cache-Control: public, max-age=' . $replayTtl);
    $cacheKey = 'rpl3_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f_%d_%d_%s_fm%d_at%d', $south, $north, $w, $e, $fullWorld ? 1 : 0, $tsBucket, $followId, $fmStamp, $atStamp) . ($binaryReplay ? '_bin' : ''));
    if (($cached = cache_get($cacheDir, $cacheKey, $replayTtl)) !== null) {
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

        // Slice-time type stored by the collector per fix; the column only
        // appears after its next restart, so guard for pre-migration DBs.
        $trackCols = array_column($pdo->query('PRAGMA table_info(tracks)')->fetchAll(PDO::FETCH_ASSOC), 'name');
        $trackTypeExpr = in_array('type', $trackCols, true) ? 'lt.type AS track_type' : 'NULL AS track_type';
        $stmt = $pdo->prepare("
            SELECT latest.id, latest.lat, latest.lon, latest.alt, latest.ts,
                   COALESCE(n.name, pn.name) AS name, d.callsign, d.registration,
                   a.ddb_id, a.raw, d.aircraft_type, {$trackTypeExpr}
            FROM (
                SELECT id, lat, lon, alt, MAX(ts) AS ts
                FROM tracks
                WHERE ts BETWEEN :t1 AND :t2
                  AND lat BETWEEN :south AND :north
                  AND {$lonClause}{$idClause}
                GROUP BY id
                LIMIT 2000
            ) latest
            LEFT JOIN tracks lt ON lt.id = latest.id AND lt.ts = latest.ts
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
            // Aircraft type for the 3D marker model: the slice-time type stored
            // with the fix wins (devices change type by mode, e.g. FANET ground
            // id byte); current packet/DDB derivation is only the fallback for
            // rows stored before the type column existed.
            $storedType = (int)($r['track_type'] ?? 0);
            $entry = [
                'id'    => $entryId,
                'label' => $label,
                'lat'   => (float)$r['lat'],
                'lon'   => (float)$r['lon'],
                'alt'   => $r['alt'] !== null ? round((float)$r['alt']) : null,
                'ts'    => (int)$r['ts'],
                'type'  => $storedType > 0
                    ? $storedType
                    : packet_aircraft_type((string)($r['raw'] ?? ''), $r['aircraft_type'] ?? ''),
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

        // Flymaster history lives in its own DB (the daemon is its only writer).
        // Merge the latest fix per pilot in the same slice so competition
        // participants appear in replay the way they do in ?track=1.
        if ($fmPdo && fm_has_table_pdo($fmPdo, 'flymaster_tracks')) {
            try {
                $fmParams = [
                    ':fsouth' => $south, ':fnorth' => $north,
                    ':ft1' => ($tsBucket - 60) * 1000, ':ft2' => ($tsBucket + 60) * 1000,
                ];
                if ($fullWorld) {
                    $fmLonClause = '1=1';
                } else {
                    $fmLonClause = ($w <= $e) ? 'lon BETWEEN :fwest AND :feast' : '(lon >= :fwest OR lon <= :feast)';
                    $fmParams[':fwest'] = $w;
                    $fmParams[':feast'] = $e;
                }
                $fmIdClause = '';
                if ($followId !== '') {
                    $ffNames = [];
                    foreach (feeder_address_variants([$followId]) as $i => $v) {
                        $name = ':ffid' . $i;
                        $ffNames[] = $name;
                        $fmParams[$name] = $v;
                    }
                    $fmIdClause = ' AND address IN (' . implode(',', $ffNames) . ')';
                }
                $fmStmt = $fmPdo->prepare("
                    SELECT address, lat, lon, alt, MAX(ts_ms) AS ts_ms
                    FROM flymaster_tracks
                    WHERE ts_ms BETWEEN :ft1 AND :ft2
                      AND lat BETWEEN :fsouth AND :fnorth
                      AND {$fmLonClause}{$fmIdClause}
                    GROUP BY address
                    LIMIT 2000
                ");
                $fmStmt->execute($fmParams);
                $fmNames = []; $fmIcons = [];
                if (fm_has_table_pdo($fmPdo, 'flymaster_names')) {
                    try {
                        $hasIcon = false;
                        $fmCols = $fmPdo->query('PRAGMA table_info(flymaster_names)')->fetchAll(PDO::FETCH_COLUMN, 1);
                        $hasIcon = in_array('icon', $fmCols, true);
                        foreach ($fmPdo->query('SELECT sn, name' . ($hasIcon ? ', icon' : '') . ' FROM flymaster_names') as $fn) {
                            $fmNames[(string)$fn['sn']] = clean_ogn_name((string)($fn['name'] ?? ''));
                            if ($hasIcon) $fmIcons[(string)$fn['sn']] = strtolower((string)($fn['icon'] ?? ''));
                        }
                    } catch (Throwable $e) {}
                }
                while ($fr = $fmStmt->fetch(PDO::FETCH_ASSOC)) {
                    $faddr = strtolower((string)$fr['address']);
                    $serial = preg_match('/_(\d+)x$/', $faddr, $sm) ? $sm[1] : '';
                    $flabel = ($serial !== '' && !empty($fmNames[$serial])) ? $fmNames[$serial] : strtoupper($faddr);
                    $out[] = [
                        'id' => $faddr,
                        'label' => $flabel,
                        'lat' => (float)$fr['lat'],
                        'lon' => (float)$fr['lon'],
                        'alt' => $fr['alt'] !== null ? round((float)$fr['alt']) : null,
                        'ts' => intdiv((int)$fr['ts_ms'], 1000),
                        // Aircraft type from the pilot_list icon, mirroring
                        // the live merge (vehicle -> 21, hang -> 6, else 7).
                        'type' => ($serial !== '' && strpos($fmIcons[$serial] ?? '', 'fourbyfour') !== false) ? 21
                            : (($serial !== '' && strpos($fmIcons[$serial] ?? '', 'hang') !== false) ? 6 : 7),
                        'merged_ids' => [$faddr],
                    ];
                }
            } catch (Throwable $e) {}
        }

        // Airtribune history (own DB, daemon-written): same latest-fix merge
        // as Flymaster above, labelled from its roster; type 7 (paraglider —
        // the id token in the live packets carries the same).
        if ($atPdo && at_has_table_pdo($atPdo, 'airtribune_tracks')) {
            try {
                $atParams = [
                    ':asouth' => $south, ':anorth' => $north,
                    ':at1' => ($tsBucket - 60) * 1000, ':at2' => ($tsBucket + 60) * 1000,
                ];
                if ($fullWorld) {
                    $atLonClause = '1=1';
                } else {
                    $atLonClause = ($w <= $e) ? 'lon BETWEEN :awest AND :aeast' : '(lon >= :awest OR lon <= :aeast)';
                    $atParams[':awest'] = $w;
                    $atParams[':aeast'] = $e;
                }
                $atIdClause = '';
                if ($followId !== '') {
                    $afNames = [];
                    foreach (feeder_address_variants([$followId]) as $i => $v) {
                        $name = ':afid' . $i;
                        $afNames[] = $name;
                        $atParams[$name] = $v;
                    }
                    $atIdClause = ' AND address IN (' . implode(',', $afNames) . ')';
                }
                $atStmt = $atPdo->prepare("
                    SELECT address, lat, lon, alt, MAX(ts_ms) AS ts_ms
                    FROM airtribune_tracks
                    WHERE ts_ms BETWEEN :at1 AND :at2
                      AND lat BETWEEN :asouth AND :anorth
                      AND {$atLonClause}{$atIdClause}
                    GROUP BY address
                    LIMIT 2000
                ");
                $atStmt->execute($atParams);
                $atNames = [];
                if (at_has_table_pdo($atPdo, 'airtribune_roster')) {
                    try {
                        foreach ($atPdo->query('SELECT race_id, contest_number, name FROM airtribune_roster') as $ar) {
                            $atNames[strtolower('air' . (int)($ar['race_id'] ?? 0) . '_' . (string)($ar['contest_number'] ?? '') . 'X')] = clean_ogn_name((string)($ar['name'] ?? ''));
                        }
                    } catch (Throwable $e) {}
                }
                while ($ar2 = $atStmt->fetch(PDO::FETCH_ASSOC)) {
                    $aaddr = strtolower((string)$ar2['address']);
                    $alabel = !empty($atNames[$aaddr]) ? $atNames[$aaddr] : strtoupper($aaddr);
                    $out[] = [
                        'id' => $aaddr,
                        'label' => $alabel,
                        'lat' => (float)$ar2['lat'],
                        'lon' => (float)$ar2['lon'],
                        'alt' => $ar2['alt'] !== null ? round((float)$ar2['alt']) : null,
                        'ts' => intdiv((int)$ar2['ts_ms'], 1000),
                        'type' => 7,
                        'merged_ids' => [$aaddr],
                    ];
                }
            } catch (Throwable $e) {}
        }

        if ($binaryReplay) {
            // Same slice, compact binary: JSON header + Int32 planes.
            $payload = encode_replay_transport($tsBucket, $out);
            header('Content-Type: application/octet-stream');
            cache_set($cacheDir, $cacheKey, $payload);
            echo $payload;
        } else {
            $json = json_encode(['ts' => $tsBucket, 'aircraft' => $out], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            if ($json !== false) {
                cache_set($cacheDir, $cacheKey, $json);
                echo $json;
            }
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

// Admin-only Flymaster trigger: start collecting from a group without a task.
// Uses its own meta key so the competitions panel's task-driven config never
// clobbers it. A fresh admin config takes precedence over the task config.
if (isset($_GET['flymaster_admin'])) {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error' => 'method_not_allowed']); exit; }
    header('Cache-Control: no-store');
    $adminToken = ogn_admin_token();
    $body = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $given = trim((string)($body['token'] ?? ''));
    if ($adminToken === '' || $given === '' || !hash_equals($adminToken, $given)) {
        http_response_code(403); echo json_encode(['error' => 'forbidden']); exit;
    }
    // Accept a bare group id or the full bs.php?grp=NN URL, singly or as a
    // `groups` array / comma string for the multi-group feed (MT-4a).
    $rawGroup = trim((string)($body['group'] ?? ''));
    if ($rawGroup !== '' && preg_match('/[?&]grp=(\d+)/', $rawGroup, $gm)) $rawGroup = $gm[1];
    $group = ctype_digit($rawGroup) ? (int)$rawGroup : 0;
    $groups = [];
    $rawGroups = $body['groups'] ?? null;
    if (is_string($rawGroups)) $rawGroups = explode(',', $rawGroups);
    if (is_array($rawGroups)) {
        foreach ($rawGroups as $v) {
            $s = trim((string)$v);
            if ($s !== '' && preg_match('/[?&]grp=(\d+)/', $s, $gm)) $s = $gm[1];
            $g = ctype_digit($s) ? (int)$s : 0;
            if ($g >= 1 && $g <= 99999999 && !in_array($g, $groups, true)) $groups[] = $g;
            if (count($groups) >= 20) break;
        }
    }
    if (!$groups && $group >= 1 && $group <= 99999999) $groups = [$group];
    $group = $groups[0] ?? 0;
    $clear = !empty($body['clear']);
    if (!$clear && !$groups) { http_response_code(400); echo json_encode(['error' => 'invalid_group']); exit; }
    $hours = isset($body['hours']) ? (float)$body['hours'] : 24.0;
    if ($hours <= 0 || $hours > 168) $hours = 24.0;
    $enabled = !empty($body['enabled']);
    try {
        $wdb = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $wdb->exec('PRAGMA busy_timeout=10000');
        if ($clear) {
            // Drop the override and hand control back to the task config/env.
            $wdb->exec("DELETE FROM meta WHERE key='flymaster_admin_config'");
            echo json_encode(['ok' => true, 'cleared' => true]);
            exit;
        }
        $st = $wdb->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        $st->execute([':k' => 'flymaster_admin_config', ':v' => json_encode([
            'enabled' => $enabled, 'group' => $group, 'groups' => $groups,
            // saved_at always records the intent: a stop is authoritative too.
            'saved_at' => time(),
            'ends_at' => $enabled ? time() + (int)round($hours * 3600) : 0,
        ])]);
        echo json_encode(['ok' => true, 'enabled' => $enabled, 'group' => $group, 'groups' => $groups,
            'ends_at' => $enabled ? time() + (int)round($hours * 3600) : 0]);
    } catch (Throwable $e) { http_response_code(500); echo json_encode(['error' => 'admin_config_write_failed']); }
    exit;
}

/** Admin override: a stored admin config governs, including a deliberate stop. */
function flymasterAdminConfig(PDO $pdo): ?array {
    try {
        $row = $pdo->query("SELECT value FROM meta WHERE key='flymaster_admin_config'")->fetch(PDO::FETCH_ASSOC);
        if (!$row) return null;
        $j = json_decode((string)$row['value'], true);
        if (!is_array($j)) return null;
        // A stop is authoritative: it never falls back to the task config or
        // env (clear the row to hand control back).
        if (empty($j['enabled'])) return ['enabled' => false, 'group' => 0, 'groups' => []];
        $savedAt = (int)($j['saved_at'] ?? 0);
        $endsAt = (int)($j['ends_at'] ?? 0);
        if ($savedAt <= 0 || time() - $savedAt > 86400 || ($endsAt > 0 && time() > $endsAt)) return null;
        $groups = fmCfgGroups($j);
        return $groups ? ['enabled' => true, 'group' => $groups[0], 'groups' => $groups] : null;
    } catch (Throwable $e) { return null; }
}

// Admin-only Airtribune trigger: start collecting from a race without a task.
// Twin of flymaster_admin (own meta key; a fresh admin config, including a
// deliberate stop, governs over the task config).
if (isset($_GET['airtribune_admin'])) {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error' => 'method_not_allowed']); exit; }
    header('Cache-Control: no-store');
    $adminToken = ogn_admin_token();
    $body = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $given = trim((string)($body['token'] ?? ''));
    if ($adminToken === '' || $given === '' || !hash_equals($adminToken, $given)) {
        http_response_code(403); echo json_encode(['error' => 'forbidden']); exit;
    }
    // Accept a bare race id or the full airtribune.com/play/NN/2d URL, singly
    // or as a `groups`/`races` array / comma string.
    $raceFrom = static function ($v): int {
        $s = trim((string)$v);
        if ($s !== '' && preg_match('#airtribune\.com/play/(\d+)#i', $s, $gm)) return (int)$gm[1];
        if ($s !== '' && preg_match('#/play/(\d+)#', $s, $gm)) return (int)$gm[1];
        return ctype_digit($s) ? (int)$s : 0;
    };
    $groups = [];
    $rawGroups = $body['groups'] ?? ($body['races'] ?? null);
    if (is_string($rawGroups)) $rawGroups = explode(',', $rawGroups);
    if (is_array($rawGroups)) {
        foreach ($rawGroups as $v) {
            $g = $raceFrom($v);
            if ($g >= 1 && $g <= 99999999 && !in_array($g, $groups, true)) $groups[] = $g;
            if (count($groups) >= 20) break;
        }
    }
    if (!$groups) {
        $g0 = $raceFrom($body['race'] ?? ($body['group'] ?? ''));
        if ($g0 >= 1 && $g0 <= 99999999) $groups = [$g0];
    }
    $group = $groups[0] ?? 0;
    $clear = !empty($body['clear']);
    if (!$clear && !$groups) { http_response_code(400); echo json_encode(['error' => 'invalid_race']); exit; }
    $hours = isset($body['hours']) ? (float)$body['hours'] : 24.0;
    if ($hours <= 0 || $hours > 168) $hours = 24.0;
    $enabled = !empty($body['enabled']);
    try {
        $wdb = new PDO('sqlite:' . $dbFile, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $wdb->exec('PRAGMA busy_timeout=10000');
        if ($clear) {
            $wdb->exec("DELETE FROM meta WHERE key='airtribune_admin_config'");
            echo json_encode(['ok' => true, 'cleared' => true]);
            exit;
        }
        $st = $wdb->prepare('INSERT INTO meta (key, value) VALUES (:k, :v) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        $st->execute([':k' => 'airtribune_admin_config', ':v' => json_encode([
            'enabled' => $enabled, 'group' => $group, 'race' => $group, 'groups' => $groups, 'races' => $groups,
            'saved_at' => time(),
            'ends_at' => $enabled ? time() + (int)round($hours * 3600) : 0,
        ])]);
        echo json_encode(['ok' => true, 'enabled' => $enabled, 'race' => $group, 'group' => $group, 'groups' => $groups,
            'ends_at' => $enabled ? time() + (int)round($hours * 3600) : 0]);
    } catch (Throwable $e) { http_response_code(500); echo json_encode(['error' => 'admin_config_write_failed']); }
    exit;
}

// --- Competitions (thin shared task store, 24h) ---
if (isset($_GET['competitions']) || isset($_GET['competition_id']) || isset($_GET['competition_snapshot']) || isset($_GET['competition_publish']) || isset($_GET['competition_update']) || isset($_GET['competition_delete']) || isset($_GET['competition_build_results'])) {
    header('Cache-Control: no-store');
    $compAdminToken = ogn_admin_token();
    $compNow = time();
    try {
        $db = new SQLite3($dbFile, SQLITE3_OPEN_READWRITE | SQLITE3_OPEN_CREATE);
        $db->busyTimeout(3000);
        $fmDb3 = open_fm_db3($dbFile);
        $atDb3 = open_at_db3($dbFile);
        // Schema setup only when actually missing. Every public GET used to run
        // CREATE/INDEX/ALTER attempts, opening a write transaction per request
        // against the DB the collector flushes to every second.
        $compCols = [];
        try {
            $pragma = $db->query('PRAGMA table_info(competitions)');
            while ($pragma && ($col = $pragma->fetchArray(SQLITE3_ASSOC))) $compCols[$col['name']] = true;
        } catch (Throwable $e) {}
        $needCompFinalCol = !isset($compCols['results_final_at']);
        if (!$compCols || array_diff_key(array_flip(['results_json', 'results_built_at', 'results_final_at', 'participants_json', 'seed_json', 'snapshot_bin']), $compCols)) {
            $db->exec('CREATE TABLE IF NOT EXISTS competitions (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            task_json TEXT NOT NULL,
            task_hash TEXT,
            center_lat REAL,
            center_lon REAL,
            bounds_json TEXT,
            starts_at INTEGER NOT NULL,
            ends_at INTEGER,
            turnpoint_count INTEGER,
            distance_km REAL,
            pilot_overrides_json TEXT,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            delete_token_hash TEXT,
            source TEXT
        )');
            $db->exec('CREATE INDEX IF NOT EXISTS idx_comp_expires ON competitions(expires_at)');
            $db->exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_comp_hash ON competitions(task_hash)');
            // lightweight migration for cached results
            try { $db->exec('ALTER TABLE competitions ADD COLUMN results_json TEXT'); } catch (Throwable $e) {}
            try { $db->exec('ALTER TABLE competitions ADD COLUMN results_built_at INTEGER'); } catch (Throwable $e) {}
            try { $db->exec('ALTER TABLE competitions ADD COLUMN results_final_at INTEGER'); } catch (Throwable $e) {}
            try { $db->exec('ALTER TABLE competitions ADD COLUMN participants_json TEXT'); } catch (Throwable $e) {}
            try { $db->exec('ALTER TABLE competitions ADD COLUMN seed_json TEXT'); } catch (Throwable $e) {}
            try { $db->exec('ALTER TABLE competitions ADD COLUMN snapshot_bin BLOB'); } catch (Throwable $e) {}
            if ($needCompFinalCol) {
                // Backfill existing final payloads: final results are retained
                // until 24 h after they were published (the build timestamp).
                try {
                    $db->exec("UPDATE competitions SET results_final_at = results_built_at, expires_at = results_built_at + 86400 WHERE results_final_at IS NULL AND results_built_at IS NOT NULL AND results_json LIKE '%\"final\":true%'");
                } catch (Throwable $e) {}
            }
        }
        // Purge expired only when at least one row qualifies — otherwise skip
        // the write transaction entirely. Final results expire 24 h after
        // publication even if an older row's expires_at was extended.
        $hasExpired = false;
        try {
            $q = $db->prepare('SELECT 1 FROM competitions WHERE expires_at < :now OR (results_final_at IS NOT NULL AND results_final_at > 0 AND results_final_at + 86400 <= :now) LIMIT 1');
            $q->bindValue(':now', $compNow, SQLITE3_INTEGER);
            $hasExpired = $q->execute()->fetchArray(SQLITE3_NUM) !== false;
        } catch (Throwable $e) {}
        if ($hasExpired) {
            $del = $db->prepare('DELETE FROM competitions WHERE expires_at < :now OR (results_final_at IS NOT NULL AND results_final_at > 0 AND results_final_at + 86400 <= :now)');
            $del->bindValue(':now', $compNow, SQLITE3_INTEGER);
            $del->execute();
        }

        $compBody = null;
        if ($_SERVER['REQUEST_METHOD'] === 'POST') {
            $raw = file_get_contents('php://input');
            if (is_string($raw) && $raw !== '') {
                $dec = json_decode($raw, true);
                if (is_array($dec)) $compBody = $dec;
            }
        }
        $compParam = function(string $k) use ($compBody): ?string {
            if (isset($_POST[$k])) return (string)$_POST[$k];
            if (is_array($compBody) && array_key_exists($k, $compBody)) {
                $v = $compBody[$k];
                if (is_scalar($v) || $v === null) return $v === null ? null : (string)$v;
                return json_encode($v, JSON_UNESCAPED_SLASHES);
            }
            return isset($_GET[$k]) ? (string)$_GET[$k] : null;
        };
        $compJsonParam = function(string $k) use ($compBody) {
            if (is_array($compBody) && array_key_exists($k, $compBody)) return $compBody[$k];
            if (isset($_POST[$k])) { $d = json_decode((string)$_POST[$k], true); return $d === null ? $_POST[$k] : $d; }
            return null;
        };
        $compTokenOk = function(array $row, ?string $token) use ($compAdminToken): bool {
            return comp_token_ok($row, $token, $compAdminToken);
        };

        // Server-side standings scan, shared by the manual rebuild endpoint and
        // the automatic build that runs when a task is published.
        $buildCompetitionResults = function(array $task, int $startsAt, string $id, string $source = 'manual', bool $forceFinal = false) use ($db, $fmDb3, $atDb3, $compNow): array {
            $tps = is_array($task['turnpoints'] ?? null) ? $task['turnpoints'] : [];
            if (count($tps) < 2) throw new RuntimeException('invalid_task');
            // Mirror comp-scoring.js: sub-30 s elapsed means broken start/stop
            // timestamps, and a landed snapshot's avg must be plausible before
            // it can be copied into results/seed (poisoned values used to
            // re-seed themselves with 10000+ km/h on every shared-task load).
            $plausibleKmh = static function($v) {
                return is_numeric($v) && (float)$v >= 0 && (float)$v <= 400 ? (float)$v : null;
            };
            $elapsedHr = static function($startTs, $endTs) {
                return ($startTs && $endTs && ($endTs - $startTs) >= 30) ? ($endTs - $startTs) / 3600.0 : null;
            };
            $sssIndex = isset($task['sssIndex']) ? (int)$task['sssIndex'] : 0;
            $essIndex = isset($task['essIndex']) ? (int)$task['essIndex'] : (count($tps)-1);
            $goalIndex = isset($task['goalIndex']) ? (int)$task['goalIndex'] : $essIndex;
            if ($sssIndex < 0 || $sssIndex >= count($tps)) $sssIndex = 0;
            if ($essIndex < 0 || $essIndex >= count($tps)) $essIndex = count($tps)-1;
            if ($goalIndex < 0 || $goalIndex >= count($tps)) $goalIndex = $essIndex;
            // Stored tasks from older builds may carry the Volandoo "GO" goal
            // spelling with goalIndex fallen back to the ESS index: normalize
            // kinds and re-derive ESS/GOAL indices from them (mirrors the
            // client renormalizeTaskDistances repair).
            foreach ($tps as $ti => $tp) {
                if (strtoupper((string)($tp['kind'] ?? '')) === 'GO') $tps[$ti]['kind'] = 'GOAL';
            }
            $kindEss = null; $kindGoal = null;
            foreach ($tps as $ti => $tp) {
                $k = strtoupper((string)($tp['kind'] ?? ''));
                if ($kindEss === null && ($k === 'ESS' || $k === 'FINISH')) $kindEss = $ti;
                if ($kindGoal === null && $k === 'GOAL') $kindGoal = $ti;
            }
            if ($kindEss !== null) $essIndex = $kindEss;
            if ($kindGoal !== null) $goalIndex = $kindGoal;
            $sss = $tps[$sssIndex];
            $sssLat = (float)($sss['lat'] ?? 0); $sssLon = (float)($sss['lon'] ?? 0); $sssR = max(1.0, (float)($sss['radiusM'] ?? 400));
            $sssLine = (strtoupper((string)($sss['shape'] ?? '')) === 'LINE') || (strtoupper((string)($task['sss']['type'] ?? '')) === 'LINE');
            $sssPrev = $sssIndex > 0 ? $tps[$sssIndex - 1] : null;
            $dir = strtoupper((string)($task['sss']['direction'] ?? 'EXIT'));
            if ($dir !== 'ENTER' && $dir !== 'EXIT') $dir = 'EXIT';
            // FAI-style optimized tangent route from the XCTrack task file.
            // Recomputed from turnpoints/radii so tasks published by older
            // builds get the same distance model as freshly imported ones.
            $optR = 6371.0;
            $optHav = static function($a, $b) use ($optR): float {
                $dLat = deg2rad((float)$b['lat']-(float)$a['lat']); $dLon = deg2rad((float)$b['lon']-(float)$a['lon']);
                $h = sin($dLat/2)**2 + cos(deg2rad((float)$a['lat']))*cos(deg2rad((float)$b['lat']))*sin($dLon/2)**2;
                return $optR*2*asin(min(1.0, sqrt($h)));
            };
            $optBrg = static function($a, $b): float {
                $y = sin(deg2rad((float)$b['lon']-(float)$a['lon']))*cos(deg2rad((float)$b['lat']));
                $x = cos(deg2rad((float)$a['lat']))*sin(deg2rad((float)$b['lat'])) - sin(deg2rad((float)$a['lat']))*cos(deg2rad((float)$b['lat']))*cos(deg2rad((float)$b['lon']-(float)$a['lon']));
                return (rad2deg(atan2($y, $x)) + 360) % 360;
            };
            $optCircle = static function($B, $brgDeg, $rKm): array {
                $b = deg2rad($brgDeg);
                $lat = (float)$B['lat'] + ($rKm/111.32)*cos($b);
                return ['lat'=>$lat, 'lon'=>(float)$B['lon'] + ($rKm/111.32)*sin($b)/cos(deg2rad($lat))];
            };
            $optTouch = static function($X, $B, $C) use ($optHav, $optBrg, $optCircle): array {
                $rKm = max(1.0, (float)($B['radiusM'] ?? 0))/1000.0;
                $aX = $optBrg($B, $X); $aC = $optBrg($B, $C);
                $d = fmod(($aC-$aX)+360.0, 360.0); if ($d > 180) $d -= 360;
                $dX = $optHav($X, $B); $dC = $optHav($C, $B);
                $halfX = rad2deg(acos(min(1.0, $rKm/max($rKm,$dX))));
                $halfC = rad2deg(acos(min(1.0, $rKm/max($rKm,$dC))));
                $ad = abs($d);
                if ($ad > 0.01 && $ad < 180) { $lo = max(0.0, 1-$halfC/$ad); $hi = min(1.0, $halfX/$ad); }
                else { $lo = 0.5; $hi = 0.5; }
                if ($lo > $hi) { $m = ($lo+$hi)/2; $lo = $hi = $m; }
                $f = static function($t) use ($X,$C,$B,$aX,$d,$rKm,$optHav,$optCircle): float {
                    $p = $optCircle($B, $aX+$d*$t, $rKm);
                    return $optHav($X,$p) + $optHav($p,$C);
                };
                $best=$lo; $bestV=INF;
                for ($k=0; $k<=90; $k++) { $t=$lo+($hi-$lo)*($k/90); $v=$f($t); if ($v<$bestV) { $bestV=$v; $best=$t; } }
                $step=($hi-$lo)/90; $a=max($lo,$best-$step); $b=min($hi,$best+$step);
                for ($k=0; $k<40; $k++) { $m1=$a+($b-$a)/3; $m2=$b-($b-$a)/3; if ($f($m1)<=$f($m2)) $b=$m2; else $a=$m1; }
                return $optCircle($B, $aX+$d*(($a+$b)/2), $rKm);
            };
            // WGS84 geodesic helpers (ellipsoidal radii locally, Vincenty
            // inverse at >=100 km), ported from the XCstats route optimizer —
            // the same computation FSComp uses for its optimized route/total
            // distances. Mirrors comp-scoring.js geoDistM/geoBearingDeg/
            // geoDestM/geoLineCircle. Route leg lengths use $geoKm (spherical
            // haversine inflated the Thailand total by ~0.09 km).
            // Earth model: FAI_SPHERE tasks use the sphere metric
            // (R=6371.0088 km, like FSComp's "FAI Sphere" setting); anything
            // else (WGS-84 Ellipsoid / unspecified) uses WGS84 geodesic.
            $geoA = 6378137.0; $geoF = 1.0/298.257223563; $geoB = $geoA*(1.0-$geoF);
            $geoE2 = 1.0 - ($geoB*$geoB)/($geoA*$geoA);
            $geoSphereR = strtoupper((string)($task['earthModel'] ?? '')) === 'FAI_SPHERE' ? 6371008.8 : 0.0;
            $geoRadii = static function(float $latRad) use ($geoA, $geoE2, $geoSphereR): array {
                if ($geoSphereR) return [$geoSphereR, $geoSphereR];
                $s = sin($latRad); $n = sqrt(1.0 - $geoE2*$s*$s);
                return [$geoA*(1.0-$geoE2)/($n*$n*$n), $geoA/$n];
            };
            $geoVincenty = static function(array $p, array $q) use ($geoA, $geoB, $geoF): float {
                [$e, $t] = $p; [$n, $s] = $q;
                $a = deg2rad($s-$t);
                $r = atan((1.0-$geoF)*tan(deg2rad($e)));
                $i = atan((1.0-$geoF)*tan(deg2rad($n)));
                $c = sin($r); $l = cos($r); $d = sin($i); $u = cos($i);
                $h = $a; $pp = 0.0; $g = 0.0; $x = 0.0; $y = 0.0; $w = 0.0;
                for ($iter=0; $iter<200; $iter++) {
                    $I = sin($h); $qq = cos($h);
                    $pp = sqrt(($u*$I)**2 + ($l*$d - $c*$u*$qq)**2);
                    if ($pp === 0.0) return 0.0;
                    $g = $c*$d + $l*$u*$qq; $x = atan2($pp, $g); $y = $l*$u*$I/$pp;
                    $B = 1.0 - $y*$y;
                    $w = $B === 0.0 ? 0.0 : $g - 2.0*$c*$d/$B;
                    $k = $geoF/16.0*$B*(4.0 + $geoF*(4.0-3.0*$B));
                    $f = $h; $h = $a + (1.0-$k)*$geoF*$y*($x + $k*$pp*($w + $k*$g*(-1.0+2.0*$w*$w)));
                    if (abs($h-$f) <= 1e-12) break;
                }
                $v = 1.0 - $y*$y;
                $A = $v*($geoA*$geoA - $geoB*$geoB)/($geoB*$geoB);
                $S = 1.0 + $A/16384.0*(4096.0 + $A*(-768.0 + $A*(320.0-175.0*$A)));
                $M = $A/1024.0*(256.0 + $A*(-128.0 + $A*(74.0-47.0*$A)));
                $T = $M*$pp*($w + $M/4.0*($g*(-1.0+2.0*$w*$w) - $M/6.0*$w*(-3.0+4.0*$pp*$pp)*(-3.0+4.0*$w*$w)));
                return $geoB*$S*($x-$T);
            };
            $geoDist = static function(array $p, array $q) use ($geoRadii, $geoVincenty, $geoSphereR): float {
                $a = deg2rad(($p[0]+$q[0])/2.0); [$M, $N] = $geoRadii($a);
                $c = hypot($M*deg2rad($q[0]-$p[0]), $N*cos($a)*deg2rad($q[1]-$p[1]));
                if ($c < 1e5) return $c;
                if ($geoSphereR) {
                    $dLat = deg2rad($q[0]-$p[0]); $dLon = deg2rad($q[1]-$p[1]);
                    $h = sin($dLat/2.0)**2 + cos(deg2rad($p[0]))*cos(deg2rad($q[0]))*sin($dLon/2.0)**2;
                    return $geoSphereR*2.0*asin(min(1.0, sqrt($h)));
                }
                return $geoVincenty($p, $q);
            };
            $geoBrg = static function(array $p, array $q) use ($geoRadii): float {
                $a = deg2rad(($p[0]+$q[0])/2.0); [$M, $N] = $geoRadii($a);
                $c = $N*cos($a)*deg2rad($q[1]-$p[1]); $l = $M*deg2rad($q[0]-$p[0]);
                return (rad2deg(atan2($c, $l)) + 360.0) % 360.0;
            };
            $geoDest = static function(array $p, float $rM, float $brgDeg) use ($geoRadii): array {
                $a = deg2rad($brgDeg); $east = $rM*sin($a); $north = $rM*cos($a);
                $c = deg2rad($p[0]) + $north/$geoRadii(deg2rad($p[0]))[0]/2.0;
                [$M2, $N2] = $geoRadii($c);
                return [$p[0] + rad2deg($north/$M2), $p[1] + rad2deg($east/($N2*cos($c)))];
            };
            $geoKm = static function(array $a, array $b) use ($geoDist): float {
                return $geoDist([(float)$a['lat'], (float)$a['lon']], [(float)$b['lat'], (float)$b['lon']]) / 1000.0;
            };
            $geoLineCircle = static function(array $prevLL, array $nextLL, array $cenLL, float $rM) use ($geoRadii): ?array {
                $n = deg2rad($cenLL[0]); [$M, $N] = $geoRadii($n);
                $rx = deg2rad($N*cos($n)); $ry = deg2rad($M);
                $x1 = ($prevLL[1]-$cenLL[1])*$rx; $y1 = ($prevLL[0]-$cenLL[0])*$ry;
                $x2 = ($nextLL[1]-$cenLL[1])*$rx; $y2 = ($nextLL[0]-$cenLL[0])*$ry;
                $dx = $x2-$x1; $dy = $y2-$y1; $f = $dx*$dx + $dy*$dy;
                if (!$f) return null;
                $pp = $x1*$dx + $y1*$dy;
                $g = $pp*$pp - $f*($x1*$x1 + $y1*$y1 - $rM*$rM);
                if ($g < 0) return null;
                $sq = sqrt($g);
                $w = (hypot($x1, $y1) < $rM ? -$pp+$sq : -$pp-$sq) / $f;
                if ($w < 0 || $w > 1) return null;
                return [$cenLL[0] + ($y1+$dy*$w)/$ry, $cenLL[1] + ($x1+$dx*$w)/$rx];
            };
            // LINE gates (mirrors comp-scoring.js geoTouchOnSegment): the
            // touch is where prev->next crosses the gate segment (half-width
            // = radiusM, perpendicular to the inbound leg), else the nearer
            // endpoint; route endpoints take the closest point on the segment.
            $optIsLine = static fn($tp): bool => stripos((string)(($tp['shape'] ?? null) ?: ($tp['type'] ?? null) ?: ($tp['kind'] ?? '')), 'LINE') !== false;
            $geoSegTouch = static function(array $prevLL, ?array $nextLL, array $cenLL, array $segA, array $segB) use ($geoRadii): array {
                $n = deg2rad($cenLL[0]); [$M, $N] = $geoRadii($n);
                $rx = deg2rad($N*cos($n)); $ry = deg2rad($M);
                $toXY = static fn(array $p): array => [($p[1]-$cenLL[1])*$rx, ($p[0]-$cenLL[0])*$ry];
                [$px, $py] = $toXY($prevLL); [$ax, $ay] = $toXY($segA); [$bx, $by] = $toXY($segB);
                $dx = $bx-$ax; $dy = $by-$ay;
                $fromXY = static fn(float $x, float $y): array => [$cenLL[0] + $y/$ry, $cenLL[1] + $x/$rx];
                if ($nextLL === null) {
                    $len2 = $dx*$dx + $dy*$dy;
                    $t = $len2 > 0 ? max(0.0, min(1.0, (($px-$ax)*$dx + ($py-$ay)*$dy) / $len2)) : 0.0;
                    return $fromXY($ax + $dx*$t, $ay + $dy*$t);
                }
                [$qx, $qy] = $toXY($nextLL);
                $dx1 = $qx-$px; $dy1 = $qy-$py;
                $den = $dx1*$dy - $dy1*$dx;
                if (abs($den) > 1e-9) {
                    $u = (($ax-$px)*$dy - ($ay-$py)*$dx) / $den;
                    $t = (($ax-$px)*$dy1 - ($ay-$py)*$dx1) / $den;
                    if ($u >= -0.001 && $u <= 1.001 && $t >= -0.001 && $t <= 1.001) {
                        $tc = max(0.0, min(1.0, $t));
                        return $fromXY($ax + $dx*$tc, $ay + $dy*$tc);
                    }
                }
                $da = hypot($px-$ax, $py-$ay) + hypot($qx-$ax, $qy-$ay);
                $db = hypot($px-$bx, $py-$by) + hypot($qx-$bx, $qy-$by);
                return $da <= $db ? $segA : $segB;
            };
            // XCstats/FSComp-style optimizer (xd): initialize each touch on
            // the rim facing the first centre >1 m away, then iterate up to
            // 200 passes — snap each touch to the prev->next line's circle
            // intersection when it exists, else a shrinking +/-deg (initially
            // 45 deg) local search; endpoints take the nearest rim point
            // toward their only neighbor. Variables run only up to ESS; the
            // takeoff is a fixed centre (radius 0), and turnpoints after ESS
            // get nearest-rim touches appended.
            $nTps = count($tps);
            $optNodes = [];
            for ($i=0; $i<=$essIndex; $i++) {
                $cen = [(float)$tps[$i]['lat'], (float)$tps[$i]['lon']];
                $isLine = $i > 0 && $optIsLine($tps[$i]);
                $rRaw = $i===0 ? 0.0 : max(0.0, (float)($tps[$i]['radiusM'] ?? 0));
                $segA = null; $segB = null;
                if ($isLine) {
                    if ($rRaw > 0) {
                        $prevC = [(float)$tps[$i-1]['lat'], (float)$tps[$i-1]['lon']];
                        $perp = $geoBrg($prevC, $cen) + 90.0;
                        $segA = $geoDest($cen, $rRaw, $perp);
                        $segB = $geoDest($cen, $rRaw, $perp + 180.0);
                    } else { $segA = $cen; $segB = $cen; }
                }
                $optNodes[] = ['c'=>$cen, 'r'=> $isLine ? 0.0 : $rRaw, 'line'=>$isLine, 'segA'=>$segA, 'segB'=>$segB, 'at'=>$cen, 'deg'=>45.0];
            }
            for ($i=1; $i<count($optNodes); $i++) {
                $nd = $optNodes[$i];
                if (!$nd['r'] && !$nd['line']) continue;
                $seq = [];
                if (isset($optNodes[$i-1])) $seq[] = $optNodes[$i-1]['c'];
                if (isset($optNodes[$i+1])) $seq[] = $optNodes[$i+1]['c'];
                foreach ($optNodes as $l) $seq[] = $l['c'];
                $cand = null;
                foreach ($seq as $l) { if ($l && $geoDist($l, $nd['c']) > 1) { $cand = $l; break; } }
                if ($nd['line']) {
                    $nd['at'] = $geoSegTouch($cand ?? $optNodes[$i-1]['c'], null, $nd['c'], $nd['segA'], $nd['segB']);
                } else {
                    $nd['at'] = $cand ? $geoDest($nd['c'], $nd['r'], $geoBrg($nd['c'], $cand)) : $geoDest($nd['c'], $nd['r'], 0.0);
                }
                $optNodes[$i] = $nd;
            }
            for ($pass=0; $pass<200; $pass++) {
                $changed = false;
                for ($i=1; $i<count($optNodes); $i++) {
                    $nd = $optNodes[$i];
                    if (!$nd['r'] && !$nd['line']) continue;
                    $prev = $optNodes[$i-1]['at'];
                    $next = $i < count($optNodes)-1 ? $optNodes[$i+1]['at'] : null;
                    $oldAt = $nd['at'];
                    if ($nd['line']) {
                        $nd['at'] = $geoSegTouch($prev, $next, $nd['c'], $nd['segA'], $nd['segB']);
                    } elseif ($next === null) {
                        $nd['at'] = $geoDist($nd['c'], $prev) < 1 ? $nd['at'] : $geoDest($nd['c'], $nd['r'], $geoBrg($nd['c'], $prev));
                    } else {
                        $f = $geoLineCircle($prev, $next, $nd['c'], $nd['r']);
                        if ($f !== null) {
                            $nd['at'] = $geoDest($nd['c'], $nd['r'], $geoBrg($nd['c'], $f));
                        } else {
                            $p = $geoBrg($nd['c'], $nd['at']);
                            $g = $nd['at']; $moved = false; $x = $geoDist($prev, $nd['at']) + $geoDist($nd['at'], $next);
                            foreach ([$nd['deg'], -$nd['deg']] as $dy) {
                                $w = $geoDest($nd['c'], $nd['r'], $p+$dy);
                                $k = $geoDist($prev, $w) + $geoDist($w, $next);
                                if ($k < $x - 1e-6) { $x = $k; $g = $w; $moved = true; }
                            }
                            if (!$moved) $nd['deg'] /= 2; else $nd['at'] = $g;
                            if (M_PI*$nd['r']*$nd['deg']/180.0 > 10) $changed = true;
                        }
                    }
                    $optNodes[$i] = $nd;
                    if ($geoDist($oldAt, $nd['at']) > 0.5) $changed = true;
                }
                if (!$changed) break;
            }
            $optRoute = [$tps[0]];
            for ($i=1; $i<=$essIndex; $i++) {
                $optRoute[] = ['lat'=>$optNodes[$i]['at'][0], 'lon'=>$optNodes[$i]['at'][1]];
            }
            $prevPt = $optRoute[count($optRoute)-1];
            for ($i=$essIndex+1; $i<$nTps; $i++) {
                $cen = [(float)$tps[$i]['lat'], (float)$tps[$i]['lon']];
                $rPost = max(0.0, (float)($tps[$i]['radiusM'] ?? 0));
                $prevLL = [(float)$prevPt['lat'], (float)$prevPt['lon']];
                if ($optIsLine($tps[$i]) && $rPost > 0) {
                    $perp = $geoBrg($prevLL, $cen) + 90.0;
                    $segA = $geoDest($cen, $rPost, $perp);
                    $segB = $geoDest($cen, $rPost, $perp + 180.0);
                    $at = $geoSegTouch($prevLL, null, $cen, $segA, $segB);
                } else {
                    $at = $geoDist($cen, $prevLL) < 1 ? $prevLL : $geoDest($cen, $rPost, $geoBrg($cen, $prevLL));
                }
                $P = ['lat'=>$at[0], 'lon'=>$at[1]];
                $optRoute[] = $P; $prevPt = $P;
            }
            $routeTotal = 0.0;
            for ($ri = 1; $ri < count($optRoute); $ri++) $routeTotal += $geoKm($optRoute[$ri-1], $optRoute[$ri]);
            // Speed section starts at the SSS touch point (route aligns 1:1
            // with turnpoints): pre-start is route distance before it.
            $preStart = 0.0;
            for ($i=0; $i<min($sssIndex, count($optRoute)-1); $i++) $preStart += $geoKm($optRoute[$i], $optRoute[$i+1]);
            $eIdx = (isset($task['essIndex']) && (int)$task['essIndex'] > $sssIndex && (int)$task['essIndex'] < $goalIndex)
                ? (int)$task['essIndex'] : $goalIndex;
            // ESS and goal sharing a centre: the radius difference between
            // them is not part of the speed section. Goal-makers still get
            // it in bestMadeKm (their scored time stops at ESS).
            $essGoalSliceKm = 0.0;
            if ($eIdx < $goalIndex && isset($tps[$eIdx], $tps[$goalIndex])
                && $optHav($tps[$eIdx], $tps[$goalIndex]) < 0.1) {
                $essGoalSliceKm = max(0.0, ((float)($tps[$eIdx]['radiusM'] ?? 0)
                    - (float)($tps[$goalIndex]['radiusM'] ?? 0)) / 1000.0);
                $preStart += $essGoalSliceKm;
            }
            $scoringFromRoute = $sssIndex > 0 && $routeTotal > $preStart ? $routeTotal - $preStart : $routeTotal;
            $total = $scoringFromRoute > 0 ? $scoringFromRoute : (float)($task['scoringKm'] ?? 0);
            if (!($total > 0)) $total = (float)($task['distanceKm'] ?? 0);
            // Legs are the optimized route segments (touch point to touch
            // point), rebuilt here so completed-leg totals match the client
            // renormalize regardless of stored leg proportions.
            $legs = [];
            for ($i=1; $i<count($optRoute); $i++) {
                $legs[] = ['from'=>$i-1, 'to'=>$i, 'distKm'=>$geoKm($optRoute[$i-1], $optRoute[$i]),
                    'start'=>[$optRoute[$i-1]['lon'], $optRoute[$i-1]['lat']], 'end'=>[$optRoute[$i]['lon'], $optRoute[$i]['lat']]];
            }
            $legTotal = 0.0;
            foreach ($legs as $lg) {
                if ((int)$lg['from'] >= $sssIndex && (int)$lg['to'] <= $goalIndex) $legTotal += (float)($lg['distKm'] ?? 0);
            }
            $legScale = ($total > 0 && $legTotal > 0) ? $total / $legTotal : 1.0;
            // Published FSComp leg lengths, when present (task.fsLegsKm),
            // override computed segment lengths so completed-leg totals and
            // the goal total match FSComp exactly (mirrors renormalize).
            if (isset($task['fsLegsKm']) && is_array($task['fsLegsKm']) && count($task['fsLegsKm']) === count($legs)) {
                $fsOk = true; $fsTotal = 0.0; $fsPre = $essGoalSliceKm;
                foreach ($task['fsLegsKm'] as $fi => $fv) {
                    if (!is_numeric($fv) || (float)$fv < 0) { $fsOk = false; break; }
                    $fsTotal += (float)$fv;
                    if ($fi < $sssIndex) $fsPre += (float)$fv;
                }
                if ($fsOk && $fsTotal > 0) {
                    foreach ($legs as $li => $lg) $legs[$li]['distKm'] = (float)$task['fsLegsKm'][$li];
                    $total = $sssIndex > 0 ? max(0.0, $fsTotal - $fsPre) : $fsTotal;
                    $legScale = 1.0;
                }
            }
            $startMode = strtolower((string)($task['startMode'] ?? 'regatta'));
            $beforeMin = isset($task['windowBeforeMin']) ? max(0, (int)$task['windowBeforeMin']) : 90;
            $afterH = isset($task['windowHoursAfter']) ? max(0.5, (float)$task['windowHoursAfter']) : 6;
            $gatesMs = array_values(array_filter(array_map('intval', (array)($task['timeGatesMs'] ?? []))));
            // XCTrack stores gate times in ms; every comparison here is seconds.
            $gatesMs = array_map(static fn($v) => $v > 100000000000 ? (int)round($v/1000) : (int)$v, $gatesMs);
            // Fixed single time gate: the race starts at the gate instant, not
            // at the (often hours-later) exit of the large SSS cylinder.
            $fixedGateMs = ($startMode === 'fixed' && count($gatesMs) === 1) ? (int)$gatesMs[0] : 0;
            $takeoffOpen = (int)($task['takeoffOpenMs'] ?? 0); $takeoffClose = (int)($task['takeoffCloseMs'] ?? 0);
            $fromTs = $startsAt - 3*3600;
            // Long tasks need a window derived from the task deadline, not a
            // fixed 12 h after the gate. Cap at 24 h (the history TTL).
            $taskEndSec = (int)round((float)($task['endEpochMs'] ?? 0) / 1000.0);
            $toTs = $taskEndSec > $startsAt ? $taskEndSec + 2*3600 : $startsAt + 12*3600;
            $toTs = max($toTs, $startsAt + 6*3600);
            $toTs = min($toTs, $fromTs + 24*3600);
            // Repair pre-fix parser windows (mirror of comp-scoring.js
            // renormalizeTaskDistances): multi-gate regatta whose stored
            // windowHoursAfter is exactly the bare gate spread (the old
            // derivation when sss.timeClose was absent, e.g. Volandoo
            // exports) widens to the deadline duration. Already-published
            // tasks need no re-save for Generate/lazy builds to credit
            // late starts again.
            if (count($gatesMs) > 1 && empty($task['sss']['timeClose'])
                && ($task['windowHoursAfterSource'] ?? '') === 'file'
                && $taskEndSec > $startsAt) {
                $spreadH = (max($gatesMs) - min($gatesMs)) / 3600;
                if (abs($afterH - $spreadH) < 0.011) $afterH = ($taskEndSec - $startsAt) / 3600;
            }
            // bounds
            $minLat=999; $maxLat=-999; $minLon=999; $maxLon=-999;
            foreach ($tps as $tp) { $la=(float)($tp['lat']??0); $lo=(float)($tp['lon']??0); if ($la==0 && $lo==0) continue; $minLat=min($minLat,$la); $maxLat=max($maxLat,$la); $minLon=min($minLon,$lo); $maxLon=max($maxLon,$lo); }
            if ($minLat>900) throw new RuntimeException('invalid_bounds');
            $pad = 0.5; $minLat-=$pad; $maxLat+=$pad; $minLon-=$pad; $maxLon+=$pad;
            // candidate aircraft in bounds/time window (distinct ids)
            $stc = $db->prepare('SELECT DISTINCT id FROM tracks WHERE ts >= :fromTs AND ts <= :toTs AND lat >= :minLat AND lat <= :maxLat AND lon >= :minLon AND lon <= :maxLon LIMIT 500');
            $stc->bindValue(':fromTs', $fromTs, SQLITE3_INTEGER);
            $stc->bindValue(':toTs', $toTs, SQLITE3_INTEGER);
            $stc->bindValue(':minLat', $minLat, SQLITE3_FLOAT);
            $stc->bindValue(':maxLat', $maxLat, SQLITE3_FLOAT);
            $stc->bindValue(':minLon', $minLon, SQLITE3_FLOAT);
            $stc->bindValue(':maxLon', $maxLon, SQLITE3_FLOAT);
            $resIds = $stc->execute();
            $ids = [];
            while ($rr = $resIds->fetchArray(SQLITE3_ASSOC)) $ids[] = (string)$rr['id'];
            // Merge Flymaster history (appended by the feeder daemon). These
            // points are not in the OGN tracks table, so the results scan would
            // otherwise never see those pilots.
            $fmNames = []; $fmIcons = [];
            if (fm_has_table_3($fmDb3, 'flymaster_tracks')) {
                // Addresses only here: the fixes themselves are fetched per
                // device inside the scan below, so a 150-pilot 1 Hz event can
                // never materialise millions of rows (GBs of PHP arrays) at once.
                $fmp = $fmDb3->prepare('SELECT DISTINCT address FROM flymaster_tracks WHERE ts_ms >= :f AND ts_ms <= :t AND lat >= :minLat AND lat <= :maxLat AND lon >= :minLon AND lon <= :maxLon');
                $fmp->bindValue(':f', $fromTs * 1000, SQLITE3_INTEGER);
                $fmp->bindValue(':t', $toTs * 1000, SQLITE3_INTEGER);
                $fmp->bindValue(':minLat', $minLat, SQLITE3_FLOAT);
                $fmp->bindValue(':maxLat', $maxLat, SQLITE3_FLOAT);
                $fmp->bindValue(':minLon', $minLon, SQLITE3_FLOAT);
                $fmp->bindValue(':maxLon', $maxLon, SQLITE3_FLOAT);
                $fmRes = $fmp->execute();
                while ($fp = $fmRes->fetchArray(SQLITE3_ASSOC)) {
                    $fa = (string)$fp['address'];
                    if (!in_array($fa, $ids, true)) $ids[] = $fa;
                }
                if (fm_has_table_3($fmDb3, 'flymaster_positions')) {
                    $fnRes = $fmDb3->query('SELECT address,name FROM flymaster_positions');
                    while ($fn = $fnRes->fetchArray(SQLITE3_ASSOC)) $fmNames[(string)$fn['address']] = clean_ogn_name((string)($fn['name'] ?? ''));
                }
                if (fm_has_table_3($fmDb3, 'flymaster_names')) {
                    $fnRes = $fmDb3->query('SELECT sn,name,group_id FROM flymaster_names');
                    while ($fn = $fnRes->fetchArray(SQLITE3_ASSOC)) {
                        $addr = 'fly' . (int)($fn['group_id'] ?? 0) . '_' . (string)$fn['sn'] . 'X';
                        $fmName = clean_ogn_name((string)($fn['name'] ?? ''));
                        if ($fmName !== '') $fmNames[$addr] = $fmName;
                    }
                }
                // Aircraft type per Flymaster address from the pilot_list
                // icon (live merge tokenises the same way): hang -> 6.
                $fmIcons = [];
                try {
                    if (fm_has_table_3($fmDb3, 'flymaster_roster')) {
                        foreach ($fmDb3->query('SELECT group_id,sn,icon FROM flymaster_roster') as $fr) {
                            $fmIcons[strtolower('fly' . (int)($fr['group_id'] ?? 0) . '_' . (string)$fr['sn'] . 'X')] = strtolower((string)($fr['icon'] ?? ''));
                        }
                    }
                    if (fm_has_table_3($fmDb3, 'flymaster_names')) {
                        $hasIcon = false;
                        $cres = $fmDb3->query('PRAGMA table_info(flymaster_names)');
                        if ($cres) {
                            while ($crow = $cres->fetchArray(SQLITE3_ASSOC)) {
                                if (($crow['name'] ?? '') === 'icon') $hasIcon = true;
                            }
                        }
                        if ($hasIcon) {
                            foreach ($fmDb3->query('SELECT sn,group_id,icon FROM flymaster_names') as $fn) {
                                $k = strtolower('fly' . (int)($fn['group_id'] ?? 0) . '_' . (string)$fn['sn'] . 'X');
                                if (!isset($fmIcons[$k])) $fmIcons[$k] = strtolower((string)($fn['icon'] ?? ''));
                            }
                        }
                    }
                } catch (Throwable $e) {}
            }
            // Merge Airtribune history (its daemon's own DB), mirroring the
            // Flymaster merge above. When the task names an Airtribune race,
            // only that race's tracks are candidates.
            $atNames = [];
            // Same-event A/B: a task naming no Airtribune race scores
            // OGN/Flymaster only — Airtribune candidates merge only for
            // the race its task names (client scorer mirrors this).
            $atRace = (int)($task['airtribune']['group'] ?? 0);
            if ($atRace > 0 && at_has_table_3($atDb3, 'airtribune_tracks')) {
                $atRaceClause = ' AND race_id = :race';
                // Addresses only, like the Flymaster scan above.
                $atp = $atDb3->prepare('SELECT DISTINCT address FROM airtribune_tracks WHERE ts_ms >= :f AND ts_ms <= :t AND lat >= :minLat AND lat <= :maxLat AND lon >= :minLon AND lon <= :maxLon' . $atRaceClause);
                $atp->bindValue(':f', $fromTs * 1000, SQLITE3_INTEGER);
                $atp->bindValue(':t', $toTs * 1000, SQLITE3_INTEGER);
                $atp->bindValue(':minLat', $minLat, SQLITE3_FLOAT);
                $atp->bindValue(':maxLat', $maxLat, SQLITE3_FLOAT);
                $atp->bindValue(':minLon', $minLon, SQLITE3_FLOAT);
                $atp->bindValue(':maxLon', $maxLon, SQLITE3_FLOAT);
                if ($atRace > 0) $atp->bindValue(':race', $atRace, SQLITE3_INTEGER);
                $atRes = $atp->execute();
                while ($ap = $atRes->fetchArray(SQLITE3_ASSOC)) {
                    $aa = (string)$ap['address'];
                    if (!in_array($aa, $ids, true)) $ids[] = $aa;
                }
                if (at_has_table_3($atDb3, 'airtribune_roster')) {
                    $arRes = $atDb3->query('SELECT race_id, contest_number, name FROM airtribune_roster');
                    if ($arRes) {
                        while ($ar = $arRes->fetchArray(SQLITE3_ASSOC)) {
                            $aaddr = 'air' . (int)($ar['race_id'] ?? 0) . '_' . (string)($ar['contest_number'] ?? '') . 'X';
                            $aname = clean_ogn_name((string)($ar['name'] ?? ''));
                            if ($aname !== '') $atNames[$aaddr] = $aname;
                        }
                    }
                }
            }
            // Roster-only mode (single-class Flymaster comp, opted in via
            // task.flymaster.rosterOnly): score only pilot_list pilots of the
            // task's Flymaster group — other groups' Flymaster tracks and all
            // OGN candidates are excluded. Fails closed when the daemon has
            // not populated the roster for the group yet, so an early build
            // can never overwrite standings with cross-class rows.
            if (!empty($task['flymaster']['rosterOnly'])) {
                $rosterGroup = (int)($task['flymaster']['group'] ?? 0);
                $rosterSet = [];
                if ($rosterGroup > 0) {
                    try {
                        // MT-4a: the per-group flymaster_roster table is
                        // authoritative (a serial in two groups keeps both
                        // rows); flymaster_names is the transition fallback
                        // until the daemon has populated the roster table.
                        $scanRoster = static function (string $table) use ($fmDb3, $rosterGroup): array {
                            $set = [];
                            if (!fm_has_table_3($fmDb3, $table)) return $set;
                            $hasIcon = false; $hasCompNo = false;
                            $cres = $fmDb3->query('PRAGMA table_info(' . $table . ')');
                            if ($cres) {
                                while ($crow = $cres->fetchArray(SQLITE3_ASSOC)) {
                                    if (($crow['name'] ?? '') === 'icon') $hasIcon = true;
                                    if (($crow['name'] ?? '') === 'comp_no') $hasCompNo = true;
                                }
                            }
                            $rq = $fmDb3->prepare('SELECT sn, name'
                                . ($hasIcon ? ', icon' : '')
                                . ($hasCompNo ? ', comp_no' : '')
                                . ' FROM ' . $table . ' WHERE group_id = :g');
                            if ($rq) {
                                $rq->bindValue(':g', $rosterGroup, SQLITE3_INTEGER);
                                $rr = $rq->execute();
                                while ($rw = $rr->fetchArray(SQLITE3_ASSOC)) {
                                    $rsn = trim((string)($rw['sn'] ?? ''));
                                    if ($rsn === '') continue;
                                    if ($hasIcon && strpos(strtolower((string)($rw['icon'] ?? '')), 'fourbyfour') !== false) continue;
                                    // Entered pilots only: a real (non-numeric)
                                    // profile name OR a race-assigned competition
                                    // number (ci). Stray devices in the group feed
                                    // (empty nm, ci=0) are not competitors — nor are
                                    // pool trackers whose device profile name is a
                                    // bare number ("1177", ci=0; Porterville 8106,
                                    // 2026-12-14) — exclude them even if their
                                    // tracks cross the start.
                                    $rosterName = trim((string)($rw['name'] ?? ''));
                                    $entered = ($rosterName !== '' && !ctype_digit($rosterName))
                                        || ($hasCompNo && (int)($rw['comp_no'] ?? 0) > 0);
                                    if (!$entered) continue;
                                    $set[strtolower('fly' . $rosterGroup . '_' . $rsn . 'X')] = true;
                                }
                            }
                            return $set;
                        };
                        $rosterSet = $scanRoster('flymaster_roster');
                        if (!$rosterSet) $rosterSet = $scanRoster('flymaster_names');
                    } catch (Throwable $e) { $rosterSet = []; }
                }
                if (!$rosterSet) throw new RuntimeException('roster_empty');
                $ids = array_values(array_filter(array_unique($ids),
                    static fn($id) => isset($rosterSet[strtolower((string)$id)])));
            }
            // Airtribune roster-only mode (task.airtribune.rosterOnly): score
            // only pilots on this race's Airtribune roster, failing closed
            // while the daemon has not populated it — same contract as the
            // Flymaster filter above.
            if (!empty($task['airtribune']['rosterOnly'])) {
                $atRosterRace = (int)($task['airtribune']['group'] ?? 0);
                $atRosterSet = [];
                if ($atRosterRace > 0 && at_has_table_3($atDb3, 'airtribune_roster')) {
                    try {
                        $arq = $atDb3->prepare('SELECT contest_number FROM airtribune_roster WHERE race_id = :r');
                        $arq->bindValue(':r', $atRosterRace, SQLITE3_INTEGER);
                        $arr = $arq->execute();
                        while ($arw = $arr->fetchArray(SQLITE3_ASSOC)) {
                            $acn = (int)($arw['contest_number'] ?? 0);
                            if ($acn > 0) $atRosterSet[strtolower('air' . $atRosterRace . '_' . $acn . 'X')] = true;
                        }
                    } catch (Throwable $e) { $atRosterSet = []; }
                }
                if (!$atRosterSet) throw new RuntimeException('roster_empty');
                $ids = array_values(array_filter(array_unique($ids),
                    static fn($id) => isset($atRosterSet[strtolower((string)$id)])));
            }
            // One device can arrive under several relay callsigns. Canonicalise
            // to the 24-bit hex (from the callsign or the collector's ddb_id)
            // and scan one merged timeline per device, so results never contain
            // duplicate alias rows for the same aircraft.
            $devices = [];
            $stHex = $db->prepare('SELECT ddb_id FROM aircraft WHERE id = :id ORDER BY timestamp DESC LIMIT 1');
            foreach (array_values(array_unique($ids)) as $rawId) {
                $hex = callsign_hex_id($rawId);
                if ($hex === '') {
                    try {
                        $stHex->bindValue(':id', $rawId, SQLITE3_TEXT);
                        $rowHex = $stHex->execute()->fetchArray(SQLITE3_ASSOC);
                        if ($rowHex) $hex = callsign_hex_id((string)($rowHex['ddb_id'] ?? ''));
                    } catch (Throwable $e) {}
                }
                $key = $hex !== '' ? $hex : strtolower($rawId);
                if (!isset($devices[$key])) $devices[$key] = ['address' => $key, 'ids' => []];
                $devices[$key]['ids'][] = $rawId;
            }
            $devicesByAddr = $devices;
            $devices = array_values($devices);
            // Last fix per canonical address, used by the "everyone is down"
            // silent-closure rule below (rows themselves stay results-only).
            $lastFixTsByAddr = [];
            // Per-device feeder fix readers (see the address-only scans above).
            // Prepared once, executed per alias inside the scan; the
            // (address, ts_ms) indexes keep each read cheap, and only one
            // device's fixes are in memory at a time.
            $fmPtsStmt = null;
            if (fm_has_table_3($fmDb3, 'flymaster_tracks')) {
                $fmPtsStmt = $fmDb3->prepare('SELECT lat,lon,alt,ts_ms FROM flymaster_tracks WHERE address = :a AND ts_ms >= :f AND ts_ms <= :t AND lat >= :minLat AND lat <= :maxLat AND lon >= :minLon AND lon <= :maxLon ORDER BY ts_ms ASC');
                $fmPtsStmt->bindValue(':f', $fromTs * 1000, SQLITE3_INTEGER);
                $fmPtsStmt->bindValue(':t', $toTs * 1000, SQLITE3_INTEGER);
                $fmPtsStmt->bindValue(':minLat', $minLat, SQLITE3_FLOAT);
                $fmPtsStmt->bindValue(':maxLat', $maxLat, SQLITE3_FLOAT);
                $fmPtsStmt->bindValue(':minLon', $minLon, SQLITE3_FLOAT);
                $fmPtsStmt->bindValue(':maxLon', $maxLon, SQLITE3_FLOAT);
            }
            $atPtsStmt = null;
            if ($atRace > 0 && at_has_table_3($atDb3, 'airtribune_tracks')) {
                $atPtsStmt = $atDb3->prepare('SELECT lat,lon,alt,ts_ms FROM airtribune_tracks WHERE address = :a AND ts_ms >= :f AND ts_ms <= :t AND lat >= :minLat AND lat <= :maxLat AND lon >= :minLon AND lon <= :maxLon AND race_id = :race ORDER BY ts_ms ASC');
                $atPtsStmt->bindValue(':f', $fromTs * 1000, SQLITE3_INTEGER);
                $atPtsStmt->bindValue(':t', $toTs * 1000, SQLITE3_INTEGER);
                $atPtsStmt->bindValue(':minLat', $minLat, SQLITE3_FLOAT);
                $atPtsStmt->bindValue(':maxLat', $maxLat, SQLITE3_FLOAT);
                $atPtsStmt->bindValue(':minLon', $minLon, SQLITE3_FLOAT);
                $atPtsStmt->bindValue(':maxLon', $maxLon, SQLITE3_FLOAT);
                $atPtsStmt->bindValue(':race', $atRace, SQLITE3_INTEGER);
            }
            $results = [];
            $R = (strtoupper((string)($task['earthModel'] ?? '')) === 'FAI_SPHERE') ? 6371.0088 : 6371.0;
            $distKm = function($lat1,$lon1,$lat2,$lon2) use ($R) {
                $dLat=deg2rad($lat2-$lat1); $dLon=deg2rad($lon2-$lon1);
                $a=sin($dLat/2)*sin($dLat/2)+cos(deg2rad($lat1))*cos(deg2rad($lat2))*sin($dLon/2)*sin($dLon/2);
                return $R*2*atan2(sqrt($a), sqrt(1-$a));
            };
            // Closest approach of the previous→current segment to a gate
            // centre — point-only checks miss crossings between sparse fixes.
            // Per-TP tag direction (mirrors comp-scoring.js taskTpDirection):
            // consecutive TP-kind entries at ~the same centre are an
            // enter→exit sequence (first ENTER, rest EXIT); an explicit
            // direction is honoured otherwise; EXIT only for TP gates.
            $tpDir = static function(array $tp, ?array $prevTp) use ($distKm): string {
                $kind = strtoupper((string)($tp['kind'] ?? ''));
                if ($kind === 'TP' && $prevTp && strtoupper((string)($prevTp['kind'] ?? '')) === 'TP'
                    && $distKm((float)$tp['lat'], (float)$tp['lon'], (float)$prevTp['lat'], (float)$prevTp['lon']) * 1000.0 < 50.0) return 'EXIT';
                if ($kind !== 'TP') return 'ENTER';
                return strtoupper((string)($tp['direction'] ?? '')) === 'EXIT' ? 'EXIT' : 'ENTER';
            };
            // Distance still to a TP edge, mirroring comp-scoring.js's
            // taskTpRemainingM() (line gates use the perpendicular/along-track
            // residual). Used for the distance-to-goal high-water mark below.
            $remainingToTpM = static function(array $fix, array $tp, ?array $prevTp, bool $line) use ($distKm, $optBrg, $R, $tpDir): float {
                $r = max(1.0, (float)($tp['radiusM'] ?? 400));
                $d = $distKm((float)$fix['lat'], (float)$fix['lon'], (float)$tp['lat'], (float)$tp['lon']) * 1000.0;
                if (!$line || !$prevTp) return $tpDir($tp, $prevTp) === 'EXIT' ? max(0.0, $r - $d) : max(0.0, $d - $r);
                $brg = deg2rad($optBrg($prevTp, $tp));
                $mPerDeg = $R * 1000.0 * M_PI / 180.0;
                $dNorth = ((float)$fix['lat'] - (float)$tp['lat']) * $mPerDeg;
                $dEast = ((float)$fix['lon'] - (float)$tp['lon']) * $mPerDeg * cos(deg2rad((float)$tp['lat']));
                $along = $dNorth*cos($brg) + $dEast*sin($brg);
                $cross = -$dNorth*sin($brg) + $dEast*cos($brg);
                $crossRemain = max(0.0, abs($cross) - $r);
                $alongRemain = abs($along) > $r ? max(0.0, abs($along) - $r) : 0.0;
                return sqrt($crossRemain*$crossRemain + $alongRemain*$alongRemain);
            };
            $segDistKm = static function(array $a, array $b, array $tp): float {
                $k = 111320.0*cos(deg2rad((float)$tp['lat']));
                $ax = ((float)$a['lon']-(float)$tp['lon'])*$k; $ay = ((float)$a['lat']-(float)$tp['lat'])*111320.0;
                $bx = ((float)$b['lon']-(float)$tp['lon'])*$k; $by = ((float)$b['lat']-(float)$tp['lat'])*111320.0;
                $dx = $bx-$ax; $dy = $by-$ay; $l2 = $dx*$dx+$dy*$dy;
                if ($l2 < 1e-9) return hypot($ax,$ay)/1000.0;
                $t = max(0.0, min(1.0, -($ax*$dx+$ay*$dy)/$l2));
                return hypot($ax+$t*$dx, $ay+$t*$dy)/1000.0;
            };
            // Same rule as comp.js: fixed noise tolerance, plus a gap-based
            // allowance (capped at 200 m) only when the track heads away
            // from the previous TP and toward the next one.
            $tpUnit = static function(array $from, array $to) use ($distKm): array {
                $d = $distKm((float)$from['lat'],(float)$from['lon'],(float)$to['lat'],(float)$to['lon'])*1000.0;
                if ($d < 1.0) return [0.0, 0.0];
                $mPerDegLon = 111320.0*cos(deg2rad((float)$from['lat']));
                return [((float)$to['lon']-(float)$from['lon'])*$mPerDegLon/$d,
                        ((float)$to['lat']-(float)$from['lat'])*111320.0/$d];
            };
            $tpAllowance = static function(?array $prevPt, array $pt, array $tp, ?array $prevTp, ?array $nextTp) use ($distKm): float {
                $allow = TP_TAG_TOLERANCE_M;
                if (!$prevPt) return $allow;
                $dt = (int)$pt['ts'] - (int)$prevPt['ts'];
                // Dense samples: a miss is real, so only a tiny noise tolerance.
                if ($dt < TP_DENSE_SAMPLE_MAX_S) return TP_DENSE_TOLERANCE_M;
                // Sparse fixes: gap allowance from the step length regardless
                // of heading — grazes turn at cylinder edges, where a heading
                // gate fails exactly the marginal cases (mirrors comp-scoring.js).
                if ($dt >= TP_GAP_ALLOWANCE_MIN_S) {
                    $moved = $distKm((float)$prevPt['lat'],(float)$prevPt['lon'],(float)$pt['lat'],(float)$pt['lon'])*1000.0;
                    return min(TP_TAG_MAX_ALLOWANCE_M, max($allow, $moved/2.0));
                }
                return $allow;
            };
            // Single-TP segment tag test (same rules as the TP loop below):
            // used for independent ESS/goal entries under goal-area promotion.
            $tpSegTagged = static function(array $prevPt, array $pt, array $tp, ?array $prevTp, ?array $nextTp) use ($distKm, $segDistKm, $tpDir, $tpAllowance, $optBrg, $R): bool {
                $r = max(1.0, (float)($tp['radiusM'] ?? 400));
                $allow = $tpAllowance($prevPt, $pt, $tp, $prevTp, $nextTp);
                $lat = (float)$pt['lat']; $lon = (float)$pt['lon'];
                $tpLine = strtoupper((string)($tp['shape'] ?? '')) === 'LINE';
                if ($tpLine && $prevTp) {
                    $brg = deg2rad($optBrg($prevTp, $tp));
                    $mPerDeg = $R*1000.0*M_PI/180.0;
                    $dNorth = ($lat-(float)$tp['lat'])*$mPerDeg;
                    $dEast = ($lon-(float)$tp['lon'])*$mPerDeg*cos(deg2rad((float)$tp['lat']));
                    $along = $dNorth*cos($brg)+$dEast*sin($brg);
                    $cross = -$dNorth*sin($brg)+$dEast*cos($brg);
                    return abs($cross) <= $r && abs($along) <= max($r, 1000.0);
                }
                if ($tpDir($tp, $prevTp) === 'EXIT') {
                    return $distKm($lat, $lon, (float)$tp['lat'], (float)$tp['lon'])*1000.0 > $r + $allow;
                }
                return $segDistKm($prevPt, $pt, $tp)*1000.0 <= $r + $allow;
            };
            // --- Replay snapshot series (30 s buckets) ---
            // Recorded during the per-fix scan below (made/tp/status at each
            // bucket boundary, fill-forward between fixes) and packed into a
            // binary blob served once to replay clients at
            // ?competition_snapshot=1, replacing each client's own
            // full-window fetch + scan. Best-effort: any failure leaves
            // snapshot_bin NULL and clients fall back to the client build.
            // Anchor mirrors the client (compRebuildWindow/startCompReplay):
            // fixed -> gate, regatta -> gate - windowBefore, elapsed -> SSS.
            $snapAnchorSec = 0;
            try {
                if ($startMode === 'fixed') $snapAnchorSec = (int)($gatesMs[0] ?? $startsAt);
                elseif ($startMode === 'elapsed') $snapAnchorSec = (int)round(((float)($task['sssEpochMs'] ?? 0)) / 1000.0) ?: (int)$startsAt;
                else $snapAnchorSec = (int)(($gatesMs[0] ?? $startsAt) - $beforeMin * 60);
            } catch (Throwable $e) { $snapAnchorSec = (int)$startsAt; }
            $snapStartBucket = $snapAnchorSec > 0 ? intdiv($snapAnchorSec, 30) : 0;
            $snapEndSec = $taskEndSec > $snapAnchorSec ? $taskEndSec : $snapAnchorSec + 6 * 3600;
            $snapBuckets = $snapStartBucket > 0 ? (intdiv($snapEndSec, 30) - $snapStartBucket + 1) : 0;
            if ($snapBuckets <= 0 || $snapBuckets > 3000) $snapBuckets = 0;
            $snapHeadPilots = []; $snapMadeParts = []; $snapTpParts = []; $snapStParts = [];
            $snapFlaggedKeys = [];
            try {
                $ovSt = $db->prepare('SELECT pilot_overrides_json FROM competitions WHERE id = :id LIMIT 1');
                $ovSt->bindValue(':id', $id, SQLITE3_TEXT);
                $ovRow = $ovSt->execute()->fetchArray(SQLITE3_ASSOC);
                $ovDec = json_decode((string)($ovRow['pilot_overrides_json'] ?? ''), true);
                if (is_array($ovDec) && is_array($ovDec['add'] ?? null)) {
                    foreach ($ovDec['add'] as $oa) {
                        $ok = strtolower(trim((string)$oa));
                        if ($ok !== '') $snapFlaggedKeys[$ok] = true;
                    }
                }
            } catch (Throwable $e) {}
            // Landed client snapshots refine the server's own track-based
            // detection; they are never required for it (pilots can be offline).
            $snapLanded = []; $snapType = [];
            try {
                $stSnap = $db->prepare('SELECT participants_json FROM competitions WHERE id = :id LIMIT 1');
                $stSnap->bindValue(':id', $id, SQLITE3_TEXT);
                $snapRaw = $stSnap->execute()->fetchArray(SQLITE3_ASSOC);
                $snap = json_decode((string)($snapRaw['participants_json'] ?? ''), true);
                $snapRows = is_array($snap) && isset($snap['rows']) && is_array($snap['rows']) ? $snap['rows'] : (is_array($snap) ? $snap : []);
                foreach ($snapRows as $sr) {
                    $saddr = strtolower(trim((string)($sr['address'] ?? '')));
                    if ($saddr !== '' && (string)($sr['status'] ?? '') === 'landed' && !empty($sr['landedAtMs'])) $snapLanded[$saddr] = $sr;
                    // Snapshot types come from live-resolved packets (most
                    // accurate source for seeded rows).
                    if ($saddr !== '' && (int)($sr['type'] ?? 0) > 0) $snapType[$saddr] = (int)$sr['type'];
                }
            } catch (Throwable $e) {}
            // Per-alias point cap must cover dense (1 Hz Flymaster-relayed or
            // 4 s OGN) tracks over a full race: 6 h at 1 Hz is 21,600 points,
            // so 5000 truncated long races mid-flight in the builder while
            // the client (no cap) scored them whole (densegoal parity
            // fixture). 100000 matches the full-track endpoints and the
            // 24 h retention window bounds the real count below it.
            $stt = $db->prepare('SELECT lat,lon,alt,ts FROM tracks WHERE id = :id AND ts >= :fromTs AND ts <= :toTs ORDER BY ts ASC LIMIT 100000');
            foreach ($devices as $dev) {
                $aid = $dev['address'];
                $pts = [];
                foreach ($dev['ids'] as $pid) {
                    $stt->bindValue(':id', $pid, SQLITE3_TEXT);
                    $stt->bindValue(':fromTs', $fromTs, SQLITE3_INTEGER);
                    $stt->bindValue(':toTs', $toTs, SQLITE3_INTEGER);
                    $resPts = $stt->execute();
                    while ($p = $resPts->fetchArray(SQLITE3_ASSOC)) $pts[] = $p;
                    if ($fmPtsStmt !== null) {
                        $fmPtsStmt->bindValue(':a', $pid, SQLITE3_TEXT);
                        $fmPtsRes = $fmPtsStmt->execute();
                        while ($fp = $fmPtsRes->fetchArray(SQLITE3_ASSOC)) {
                            $pts[] = ['lat' => (float)$fp['lat'], 'lon' => (float)$fp['lon'],
                                'alt' => (float)$fp['alt'], 'ts' => (int)intdiv((int)$fp['ts_ms'], 1000)];
                        }
                    }
                    if ($atPtsStmt !== null) {
                        $atPtsStmt->bindValue(':a', $pid, SQLITE3_TEXT);
                        $atPtsRes = $atPtsStmt->execute();
                        while ($ap = $atPtsRes->fetchArray(SQLITE3_ASSOC)) {
                            $pts[] = ['lat' => (float)$ap['lat'], 'lon' => (float)$ap['lon'],
                                'alt' => (float)$ap['alt'], 'ts' => (int)intdiv((int)$ap['ts_ms'], 1000)];
                        }
                    }
                }
                // Keep every alias fix at the same timestamp — different relays
                // can carry different positions, and dropping one can hide a TP.
                usort($pts, fn($x, $y) => ((int)$x['ts']) <=> ((int)$y['ts']));
                // A client snapshot can carry a stale "landed" status (older
                // builds marked circling pilots landed). If any fix after the
                // claimed landing shows real movement, ignore that snapshot
                // and trust this scan instead.
                $snapMoving = false;
                if (isset($snapLanded[$aid])) {
                    $snapTs = (int)round((float)$snapLanded[$aid]['landedAtMs'] / 1000.0);
                    $prevP = null;
                    foreach ($pts as $pp) {
                        if ($prevP && (int)$pp['ts'] > $snapTs) {
                            $dtP = (int)$pp['ts'] - (int)$prevP['ts'];
                            $stepP = $distKm((float)$prevP['lat'], (float)$prevP['lon'], (float)$pp['lat'], (float)$pp['lon']) * 1000.0;
                            if ($dtP > 0 && $stepP / $dtP > 1.5) { $snapMoving = true; break; }
                        }
                        $prevP = $pp;
                    }
                }
                if (count($pts) < 5) continue;
                $insidePrev = null; $startedAt=null; $lastInside=null; $reached=$sssIndex; $bestReached=$sssIndex; $bestMade=0.0; $lastSeqMade=0.0; $tpHits=[]; $lastPt=null;
                $landedTs=null; $landedReached=null; $stillSince=null; $stillSamples=0; $minAlt=null;
                $stillAnchor=null; $stillAltMin=null;
                $lateEssTs=null; $lateGoalTs=null; $lateEssSeenTs=null; $grazeMin=[];
                $outsideSince=null; $pendingStart=null; $pendingFixCount=0; $pendingSinceTs=null;
                $snapMadeArr = $snapBuckets > 0 ? array_fill(0, $snapBuckets, 0.0) : [];
                $snapTpArr = $snapBuckets > 0 ? array_fill(0, $snapBuckets, 0) : [];
                $snapStArr = $snapBuckets > 0 ? array_fill(0, $snapBuckets, 0) : [];
                $snapLastFilled = -1; $snapPrevMade = 0.0; $snapPrevTp = 0; $snapPrevSt = 0;
                $gateAfterMs = max(0.5,$afterH)*3600;
                $gateIndexFor = static function(int $ms) use ($gatesMs,$gateAfterMs): int {
                    foreach ($gatesMs as $gi => $gm) { if ($ms >= $gm && $ms <= $gm + $gateAfterMs) return $gi; }
                    return -1;
                };
                $startEligible = static function(int $ms) use (&$startedAt,$gatesMs,$gateIndexFor): bool {
                    if (!$startedAt) return true;
                    // Single/fixed gate: first valid crossing wins; later SSS
                    // jitter must not reset a pilot whose start was on time.
                    if (count($gatesMs) <= 1) return false;
                    return $gateIndexFor($ms) > $gateIndexFor((int)$startedAt);
                };
                // Mirrors taskGrazePromotionOk in comp-scoring.js: every
                // still-sequentially-untagged TP must be within the graze
                // window before a late ESS/goal entry can count.
                $grazePromotionOk = static function(int $reachedIdx) use (&$grazeMin, $sssIndex, $goalIndex): bool {
                    for ($gi = $sssIndex + 1; $gi <= $goalIndex; $gi++) {
                        if ($gi <= $reachedIdx) continue;
                        if (!isset($grazeMin[$gi]) || $grazeMin[$gi] > TP_GRAZE_TOLERANCE_M) return false;
                    }
                    return true;
                };
                $name = $aid;
                foreach ($dev['ids'] as $pid) { if (!empty($fmNames[$pid])) { $name = $fmNames[$pid]; break; } }
                if ($name === $aid) {
                    foreach ($dev['ids'] as $pid) { if (!empty($atNames[$pid])) { $name = $atNames[$pid]; break; } }
                }
                foreach ($pts as $p) {
                    $lat=(float)$p['lat']; $lon=(float)$p['lon']; $ts=(int)$p['ts'];
                    if ($sssLine && $sssPrev) {
                        $brg = deg2rad((function($a,$b) {
                            $y = sin(deg2rad($b['lon']-$a['lon']))*cos(deg2rad($b['lat']));
                            $x = cos(deg2rad($a['lat']))*sin(deg2rad($b['lat'])) - sin(deg2rad($a['lat']))*cos(deg2rad($b['lat']))*cos(deg2rad($b['lon']-$a['lon']));
                            return (atan2($y,$x)*180/pi()+360)%360;
                        })($sssPrev,$sss));
                        $mPerDeg = $R*1000*pi()/180;
                        $dNorth=($lat-$sssLat)*$mPerDeg;
                        $dEast=($lon-$sssLon)*$mPerDeg*cos(deg2rad($sssLat));
                        $along=$dNorth*cos($brg)+$dEast*sin($brg);
                        $cross=-$dNorth*sin($brg)+$dEast*cos($brg);
                        $inside = abs($cross) <= $sssR && abs($along) <= max($sssR,1000.0);
                    } else {
                        $dSss=$distKm($lat,$lon,$sssLat,$sssLon)*1000.0;
                        $inside = $dSss <= $sssR;
                    }
                    if ($fixedGateMs && !$startedAt && $ts >= $fixedGateMs) {
                        // Require movement between fixes so ground-stationary
                        // devices are not started. Inside/outside the SSS does
                        // not matter: pilots who round the first TP(s) before
                        // entering the SSS still count (AirT/Flymaster live
                        // tallies credit them; the old inside-only rule stalled
                        // them at TP1 with a late re-entry start stamp).
                        $stepM = $lastPt ? $distKm((float)$lastPt['lat'],(float)$lastPt['lon'],$lat,$lon)*1000.0 : 0.0;
                        $stepSec = $lastPt ? max(1, $ts - (int)$lastPt['ts']) : 1;
                        $speedKmh = $stepM / $stepSec * 3.6;
                        if ($speedKmh >= 5.0) {
                            // Already inside at the gate -> gate instant; otherwise
                            // the first moving fix after the gate.
                            $startedAt = ($insidePrev === true) ? $fixedGateMs : $ts;
                            $reached = $sssIndex; $tpHits = [];
                        }
                    }
                    // Start gate: first valid crossing in the window wins for
                    // fixed starts. A single noisy exit is not enough — hold
                    // outside for 60 s, then backdate to the crossing instant.
                    if ($insidePrev !== null) {
                        $crossed = ($dir==='EXIT') ? ($insidePrev===true && $inside===false) : ($insidePrev===false && $inside===true);
                        $gateOk = ($startMode === 'elapsed');
                        if (!$gateOk) {
                            // Fixed single-gate starts open AT the gate instant
                            // (mirrors comp.js taskStartWindowMs); regatta keeps
                            // the pre-SSS window.
                            $winStart = ($startMode === 'fixed') ? $startsAt : $startsAt-$beforeMin*60;
                            $gateOk = ($ts >= $winStart && $ts <= $startsAt+$afterH*3600);
                            if (count($gatesMs) > 1) {
                                $gateOk = false;
                                foreach ($gatesMs as $gm) { if ($ts >= $gm && $ts <= $gm + $afterH*3600) { $gateOk = true; break; } }
                            }
                            if ($takeoffOpen && $ts < $takeoffOpen) $gateOk = false;
                            if ($takeoffClose && $ts > $takeoffClose) $gateOk = false;
                        }
                        if ($crossed && $gateOk && $startEligible($ts)) {
                            $outsideSince = $ts; $pendingStart = $ts; $pendingFixCount = 1; $pendingSinceTs = $ts;
                            // Backdate to the interpolated crossing instant
                            // (mirrors comp.js): signed distance to the SSS edge
                            // at the previous and current fix. Line SSS gates have
                            // no distance model here, so they keep the sample time.
                            if (!$sssLine && $lastPt) {
                                $d1 = $distKm((float)$lastPt['lat'],(float)$lastPt['lon'],$sssLat,$sssLon)*1000.0 - $sssR;
                                $d2 = $distKm($lat,$lon,$sssLat,$sssLon)*1000.0 - $sssR;
                                $den = $d1 - $d2;
                                if ($den != 0.0) {
                                    $f = max(0.0, min(1.0, $d1/$den));
                                    $pendingStart = (int)round((int)$lastPt['ts'] + $f*($ts - (int)$lastPt['ts']));
                                }
                            }
                        } elseif ($pendingStart !== null && ($dir==='EXIT' ? $inside : !$inside)) {
                            // Back on the origin side before two-fix confirmation.
                            $outsideSince = null; $pendingStart = null; $pendingFixCount = 0; $pendingSinceTs = null;
                        }
                    }
                    // Two-fix confirmation (both directions, mirrors comp.js):
                    // a second distinct fix on the crossed side confirms.
                    if ($pendingStart !== null && $outsideSince !== null && ($dir==='EXIT' ? !$inside : $inside)) {
                        if ($ts !== $pendingSinceTs) { $pendingFixCount++; $pendingSinceTs = $ts; }
                        if ($pendingFixCount >= 2 && $startEligible($pendingStart)) {
                            $startedAt = $pendingStart; $reached = $sssIndex; $tpHits = [];
                            $outsideSince = null; $pendingStart = null; $pendingFixCount = 0; $pendingSinceTs = null;
                        }
                    }
                    // Landing proxy: genuinely stationary for >=60 s at the
                    // altitude where it stopped (+/-10 m of the minimum
                    // altitude seen since stillness began). AGL is not
                    // stored in tracks, so absolute altitude near the
                    // landing elevation is the closest available proxy.
                    // Two detection refinements (Porterville T3,
                    // 2026-12-15): the altitude gate uses the since-anchor
                    // minimum, not the track-global one (a pilot who flew
                    // a low valley at 111 m and lands at 144 m never
                    // passed the global gate), and stillness is
                    // anchor-drift based (hasn't left a 30 m radius for
                    // >=60 s with >=4 samples) instead
                    // of per-step speed (dense 1-2 s GPS jitter around a
                    // fixed point kept resetting the old counter, while
                    // circling/walking still drift out of the radius).
                    // Detect it BEFORE the TP loop: once landed, later fixes
                    // must not tag gates or raise the high-water — a pilot who
                    // lands before entering the goal cylinder is not a goal,
                    // even if later ground fixes enter it. Sole exception: a
                    // false freeze must not block a genuine airborne goal
                    // entry after ESS (altitude gain + moving step, below).
                    $altVal = (float)($p['alt'] ?? 0);
                    if (!is_finite($altVal)) $altVal = 0.0;
                    if ($minAlt === null || $altVal < $minAlt) $minAlt = $altVal;
                    $stepM = $lastPt ? $distKm((float)$lastPt['lat'],(float)$lastPt['lon'],$lat,$lon)*1000.0 : 999.0;
                    $stepSec = $lastPt ? $ts - (int)$lastPt['ts'] : 0;
                    $stepSpeed = ($stepSec > 0 && $stepSec <= 120) ? $stepM / $stepSec : 999.0;
                    if ($startedAt !== null && $reached < $goalIndex) {
                        if ($stillSince === null) {
                            if ($lastPt !== null && $stepSec > 0 && $stepM <= 30.0 && $stepSpeed <= 1.5) {
                                $stillSince = (int)$lastPt['ts']; $stillSamples = 1;
                                $stillAnchor = [(float)$lastPt['lat'], (float)$lastPt['lon']];
                                $stillAltMin = (float)($lastPt['alt'] ?? $altVal);
                            }
                        } else {
                            $driftM = $distKm($stillAnchor[0], $stillAnchor[1], $lat, $lon) * 1000.0;
                            if ($altVal < $stillAltMin) $stillAltMin = $altVal;
                            if ($driftM > 30.0) {
                                $stillSince = null; $stillSamples = 0; $stillAnchor = null; $stillAltMin = null;
                            } else {
                                $stillSamples++;
                            }
                        }
                        if ($landedTs === null && $stillSince !== null && ($ts - $stillSince) >= 60 &&
                            $stillSamples >= 4 && abs($altVal - $stillAltMin) <= 10.0) {
                            $landedTs = $stillSince; $landedReached = $reached;
                        }
                    }
                    // Goal-area promotion tracking (mirrors comp.js
                    // evaluateTask + parity driver): per-TP graze minima
                    // (segment metres beyond the credited boundary) for
                    // sequentially-untagged TPs, plus independent ESS/goal
                    // entries. Promotion entries count only while still
                    // racing (pre-freeze, below): pilots who land short and
                    // are driven/walked into ESS/goal afterwards must not
                    // be promoted (Porterville Task 5 retrieval drives).
                    // Promotion fires when
                    // ESS+goal were entered airborne and every untagged TP
                    // was only a graze — sequential tagging stalls on rim
                    // grazes a few metres beyond allowance (Porterville
                    // Task 4: XN5007 missed by 2-26 m, 13 goal pilots at 0 km).
                    if ($startedAt !== null && $lastPt !== null && $landedTs === null) {
                        // Pre-freeze only: ESS/goal entries first seen after
                        // the landed freeze are retrieval movement (driving/
                        // walking to goal), never promotion credit.
                        for ($gi = max($sssIndex + 1, $reached + 1); $gi <= $goalIndex; $gi++) {
                            $gtp = $tps[$gi]; $gr = max(1.0, (float)($gtp['radiusM'] ?? 400));
                            $gPrevTp = $gi > 0 ? $tps[$gi-1] : null;
                            $gNextTp = ($gi + 1 < count($tps)) ? $tps[$gi+1] : null;
                            $gallow = $tpAllowance($lastPt, $p, $gtp, $gPrevTp, $gNextTp);
                            $gLine = strtoupper((string)($gtp['shape'] ?? '')) === 'LINE';
                            if ($gLine && $gPrevTp) $outside = $remainingToTpM($p, $gtp, $gPrevTp, true);
                            elseif ($tpDir($gtp, $gPrevTp) === 'EXIT') $outside = ($gr + $gallow) - $distKm($lat, $lon, (float)$gtp['lat'], (float)$gtp['lon'])*1000.0;
                            else $outside = $segDistKm($lastPt, $p, $gtp)*1000.0 - ($gr + $gallow);
                            if (!isset($grazeMin[$gi]) || $outside < $grazeMin[$gi]) $grazeMin[$gi] = $outside;
                        }
                        if ($essIndex < $goalIndex) {
                            // Keep the LATEST ESS tag, not the first: when the
                            // ESS centre sits at the launch/landing field,
                            // everyone clips ESS early en route (Porterville
                            // Task 6: ESS 81 min before the real final glide,
                            // avg 188-225 km/h). Snapshot the last ESS tag at
                            // the goal entry.
                            if ($tpSegTagged($lastPt, $p, $tps[$essIndex], $tps[$essIndex-1], $tps[$essIndex+1] ?? null)) $lateEssSeenTs = $ts;
                            if ($lateEssSeenTs !== null && $lateGoalTs === null && $ts >= $lateEssSeenTs
                                && $tpSegTagged($lastPt, $p, $tps[$goalIndex], $tps[$goalIndex-1], $tps[$goalIndex+1] ?? null)
                                // Airborne evidence at the goal entry (same
                                // rule as the false-freeze rescue): altitude
                                // gained over the running minimum + moving
                                // step. Ground wander never promotes.
                                && $minAlt !== null && ($altVal - $minAlt) > 50.0
                                && $lastPt !== null && $stepSec > 0 && $stepSec <= 120 && ($stepM / $stepSec) > 1.5
                                // Require untagged TPs already within the graze
                                // window (rejects a start-field pass when
                                // SSS/ESS/GOAL share a point before the course).
                                && $grazePromotionOk($reached)) {
                                $lateGoalTs = $ts; $lateEssTs = $lateEssSeenTs;
                            }
                        }
                        if ($lateGoalTs !== null && $reached < $goalIndex && $grazePromotionOk($reached)) {
                            if (!isset($tpHits[$essIndex])) $tpHits[$essIndex] = $lateEssTs;
                            if (!isset($tpHits[$goalIndex])) $tpHits[$goalIndex] = $lateGoalTs;
                            $reached = $goalIndex;
                            if ($goalIndex > $bestReached) $bestReached = $goalIndex;
                        }
                    }
                    if ($startedAt !== null && $landedTs === null) {
                        for ($i=max($sssIndex+1,$reached+1); $i<=max($goalIndex,$essIndex); $i++) {
                            $tp=$tps[$i]; $r=max(1.0,(float)($tp['radiusM']??400));
                            $allow = $tpAllowance($lastPt, $p, $tp, ($i>0 ? $tps[$i-1] : null), ($i+1<count($tps) ? $tps[$i+1] : null));
                            // Line gates (mirrors comp.js taskTpReached): within
                            // half-width of the centreline perpendicular to the
                            // inbound leg, with a bounded along-track band; the
                            // tolerance/allowance does not apply to them.
                            $tpLine = (strtoupper((string)($tp['shape'] ?? '')) === 'LINE');
                            $tagged = false;
                            if ($tpLine && $i > 0) {
                                $prevTp = $tps[$i-1];
                                $brg = deg2rad($optBrg($prevTp, $tp));
                                $mPerDeg = $R*1000.0*M_PI/180.0;
                                $dNorth = ($lat-(float)$tp['lat'])*$mPerDeg;
                                $dEast = ($lon-(float)$tp['lon'])*$mPerDeg*cos(deg2rad((float)$tp['lat']));
                                $along = $dNorth*cos($brg)+$dEast*sin($brg);
                                $cross = -$dNorth*sin($brg)+$dEast*cos($brg);
                                $tagged = abs($cross) <= $r && abs($along) <= max($r, 1000.0);
                            } elseif ($tpDir($tp, $i > 0 ? $tps[$i-1] : null) === 'EXIT') {
                                // EXIT gate (repeated same-waypoint sequence):
                                // credited outside the cylinder (current point
                                // distance, not segment closest approach).
                                $tagged = $distKm($lat,$lon,(float)$tp['lat'],(float)$tp['lon'])*1000.0 > $r + $allow;
                            } else {
                                $dM = $lastPt ? $segDistKm($lastPt, $p, $tp)*1000.0
                                              : $distKm($lat,$lon,(float)$tp['lat'],(float)$tp['lon'])*1000.0;
                                $tagged = $dM <= $r + $allow;
                            }
                            if ($tagged) { $reached=$i; if (!isset($tpHits[$i])) $tpHits[$i]=$ts; } else break;
                        }
                        if ($reached > $bestReached) $bestReached = $reached;
                        // FSComp-style sequential progress, mirroring the
                        // client's computeTaskProgress(): completed scaled
                        // legs to the last rounded TP plus the clamped
                        // projection onto the current leg, max per fix.
                        if ($reached >= $goalIndex) {
                            $bestMade = $total + $essGoalSliceKm;
                            $lastSeqMade = $total;
                        } else {
                            $seqKm = 0.0; $partialKm = 0.0;
                            foreach ($legs as $leg) {
                                $lf = (int)($leg['from'] ?? -1); $lt = (int)($leg['to'] ?? -1);
                                if ($lf >= $sssIndex && $lt <= $reached) {
                                    $seqKm += (float)($leg['distKm'] ?? 0) * $legScale;
                                } elseif ($lf === $reached && $lt === $reached + 1 && isset($leg['start'][0], $leg['start'][1], $leg['end'][0], $leg['end'][1])) {
                                    $slat = (float)$leg['start'][1]; $slon = (float)$leg['start'][0];
                                    $elat = (float)$leg['end'][1]; $elon = (float)$leg['end'][0];
                                    $u = $tpUnit(['lat'=>$slat,'lon'=>$slon], ['lat'=>$elat,'lon'=>$elon]);
                                    $lenM = $distKm($slat,$slon,$elat,$elon) * 1000.0;
                                    if ($lenM > 0 && ($u[0] != 0.0 || $u[1] != 0.0)) {
                                        $mPerDegLon = 111320.0 * cos(deg2rad($slat));
                                        $px = ((float)$p['lon'] - $slon) * $mPerDegLon;
                                        $py = ((float)$p['lat'] - $slat) * 111320.0;
                                        $frac = max(0.0, min(1.0, ($px*$u[0] + $py*$u[1]) / $lenM));
                                        $partialKm = $frac * (float)($leg['distKm'] ?? 0) * $legScale;
                                    }
                                }
                            }
                            $seqMadeNow = max(0.0, min($total, $seqKm + $partialKm));
                            $lastSeqMade = $seqMadeNow;
                            if ($seqMadeNow > $bestMade) $bestMade = $seqMadeNow;
                        }
                    }
                    // False-freeze guard: a genuine airborne goal entry after
                    // ESS still counts even if an earlier stationary period
                    // was misread as landing. Airborne evidence = altitude
                    // gained >50 m over the track minimum AND a moving step;
                    // ground movement into the cylinder (car/walking at the
                    // landing altitude) does not count.
                    if ($startedAt !== null && $landedTs !== null && $reached === $essIndex && $essIndex < $goalIndex
                        && $minAlt !== null && ($altVal - $minAlt) > 50.0 && $stepSpeed > 1.5) {
                        $tp = $tps[$goalIndex]; $r = max(1.0, (float)($tp['radiusM'] ?? 400));
                        $allow = $tpAllowance($lastPt, $p, $tp, $tps[$goalIndex-1], ($goalIndex+1<count($tps) ? $tps[$goalIndex+1] : null));
                        $tpLine = (strtoupper((string)($tp['shape'] ?? '')) === 'LINE');
                        $tagged = false;
                        if ($tpLine) {
                            $prevTp = $tps[$goalIndex-1];
                            $brg = deg2rad($optBrg($prevTp, $tp));
                            $mPerDeg = $R*1000.0*M_PI/180.0;
                            $dNorth = ($lat-(float)$tp['lat'])*$mPerDeg;
                            $dEast = ($lon-(float)$tp['lon'])*$mPerDeg*cos(deg2rad((float)$tp['lat']));
                            $along = $dNorth*cos($brg)+$dEast*sin($brg);
                            $cross = -$dNorth*sin($brg)+$dEast*cos($brg);
                            $tagged = abs($cross) <= $r && abs($along) <= max($r, 1000.0);
                        } else {
                            $dM = $lastPt ? $segDistKm($lastPt, $p, $tp)*1000.0
                                          : $distKm($lat,$lon,(float)$tp['lat'],(float)$tp['lon'])*1000.0;
                            $tagged = $dM <= $r + $allow;
                        }
                        if ($tagged) { $reached = $goalIndex; $bestReached = $goalIndex; $tpHits[$goalIndex] = $ts; }
                    }
                    // Record the bucket series (fill-forward between fixes).
                    // Runs after tagging + landed freeze so values match the
                    // final-row semantics ($lastSeqMade freezes at landing).
                    if ($snapBuckets > 0) {
                        try {
                            $sbi = intdiv($ts, 30) - $snapStartBucket;
                            if ($sbi < 0) $sbi = 0;
                            if ($sbi > $snapBuckets - 1) $sbi = $snapBuckets - 1;
                            $sStatus = ($reached >= $goalIndex) ? 2 : ($landedTs !== null ? 3 : ($startedAt !== null ? 1 : 0));
                            // Mirror the final-row made semantics below: a goal
                            // tag credits the full total even when it arrived via
                            // the false-freeze guard ($lastSeqMade stays stale).
                            $sMade = ($startedAt !== null) ? round($reached >= $goalIndex ? $total : $lastSeqMade, 2) : 0.0;
                            for ($m = $snapLastFilled + 1; $m < $sbi; $m++) {
                                $snapMadeArr[$m] = $snapPrevMade; $snapTpArr[$m] = $snapPrevTp; $snapStArr[$m] = $snapPrevSt;
                            }
                            $snapMadeArr[$sbi] = $sMade; $snapTpArr[$sbi] = (int)$reached; $snapStArr[$sbi] = $sStatus;
                            $snapPrevMade = $sMade; $snapPrevTp = (int)$reached; $snapPrevSt = $sStatus;
                            $snapLastFilled = $sbi;
                        } catch (Throwable $e) {}
                    }
                    $insidePrev = $inside; $lastPt=$p;
                }
                $lastFixTsByAddr[$aid] = $lastPt ? (int)$lastPt['ts'] : null;
                if ($landedTs !== null && $landedReached !== null && $reached < $landedReached) $reached = $landedReached;
                if ($startedAt === null && $reached <= $sssIndex) continue;
                // made km: FSComp-style sequential progress at the last
                // pre-landing fix (tracked per-fix in $lastSeqMade above).
                $made = $lastSeqMade;
                if ($reached >= $goalIndex) $made = $total;
                if ($bestReached >= $goalIndex) $bestMade = $total + $essGoalSliceKm;
                $bestMade = max($bestMade, $made);
                $status = ($reached >= $goalIndex) ? 'goal' : ($landedTs !== null ? 'landed' : ($startedAt ? 'started' : 'armed'));
                $essAt = $tpHits[$essIndex] ?? null;
                // The scoring clock stops at ESS. Goal shares that centre but
                // has a smaller radius, so the later goal crossing is not part
                // of the task time (and must not set finishedAtMs).
                $finishedAt = ($status === 'goal' && $essAt !== null)
                    ? $essAt : ($tpHits[$goalIndex] ?? null);
                $endTs = $finishedAt ?: $landedTs ?: (isset($lastPt['ts']) ? (int)$lastPt['ts'] : null);
                $elapsedHrVal = $elapsedHr($startedAt, $endTs);
                $avg = ($elapsedHrVal && $made>0) ? $plausibleKmh($made / $elapsedHrVal) : null;
                // A landed client snapshot refines the time/distance, but the
                // server's own detection stands when no snapshot is available.
                if ($status !== 'goal' && isset($snapLanded[$aid]) && !$snapMoving) {
                    $snapRow = $snapLanded[$aid];
                    $status = 'landed';
                    $snapLandedTs = (int)round((float)$snapRow['landedAtMs'] / 1000.0);
                    if ($snapLandedTs > 0) $landedTs = $snapLandedTs;
                    if (isset($snapRow['frozenMadeKm']) && is_numeric($snapRow['frozenMadeKm'])) $made = (float)$snapRow['frozenMadeKm'];
                    if (isset($snapRow['bestMadeKm']) && is_numeric($snapRow['bestMadeKm'])) $bestMade = max($bestMade, (float)$snapRow['bestMadeKm']);
                    $bestMade = max($bestMade, $made);
                    if (isset($snapRow['tpIndexReached']) && is_numeric($snapRow['tpIndexReached'])) $reached = (int)$snapRow['tpIndexReached'];
                    $finishedAt = null;
                    $snapElapsed = ($startedAt && $landedTs && $landedTs > $startedAt) ? $landedTs - $startedAt : null;
                    $avg = $plausibleKmh($snapRow['avgKmh'] ?? null);
                    if ($avg === null) {
                        $snapHr = ($snapElapsed && $snapElapsed >= 30) ? $snapElapsed/3600.0 : null;
                        $avg = ($snapHr && $made > 0) ? $plausibleKmh($made / $snapHr) : null;
                    }
                }
                // Aircraft type for seeded cards: snapshot (live-resolved)
                // first, then Flymaster icon, else omitted (client falls
                // back to DDB/7).
                $rowType = $snapType[$aid] ?? null;
                if ($rowType === null && isset($fmIcons[$aid])) {
                    $rowType = strpos($fmIcons[$aid], 'fourbyfour') !== false ? 21
                        : (strpos($fmIcons[$aid], 'hang') !== false ? 6 : 7);
                }
                if ($rowType === null && preg_match('/^air\d+_\d+x$/i', $aid)) $rowType = 7;
                $results[] = [
                    'address'=>$aid,'name'=>$name,'status'=>$status,'type'=>$rowType,'startedAtMs'=>$startedAt?($startedAt*1000):null,
                    'finishedAtMs'=>$finishedAt?($finishedAt*1000):null,'essAtMs'=>$essAt?($essAt*1000):null,
                    'landedAtMs'=>$landedTs?($landedTs*1000):null,
                    'madeKm'=>round($made,2),'bestMadeKm'=>round($bestMade,2),'totalKm'=>round($total,2),'avgKmh'=>$avg?round($avg,1):null,
                    'tpIndexReached'=>$reached,'tpReachedAtMs'=>$tpHits
                ];
                // Pack this pilot's snapshot planes (best-effort; a failure
                // here must never fail the results build).
                if ($snapBuckets > 0 && count($snapHeadPilots) < 1000) {
                    try {
                        $snapKey = strtolower(trim((string)$aid));
                        $snapHeadPilots[] = [
                            'k' => $snapKey, 'n' => $name, 't' => (int)($rowType ?? 0),
                            'f' => isset($snapFlaggedKeys[$snapKey]) ? 1 : 0,
                            's' => $startedAt ? (int)$startedAt * 1000 : null,
                            'e' => $essAt ? (int)$essAt * 1000 : null,
                            'g' => $finishedAt ? (int)$finishedAt * 1000 : null,
                            'l' => $landedTs ? (int)$landedTs * 1000 : null,
                            'b' => round($bestMade, 2), 'lf' => (int)$snapLastFilled,
                        ];
                        $snapMadeParts[] = $snapMadeArr ? pack('g*', ...$snapMadeArr) : '';
                        $snapTpParts[] = $snapTpArr ? pack('C*', ...$snapTpArr) : '';
                        $snapStParts[] = $snapStArr ? pack('C*', ...$snapStArr) : '';
                    } catch (Throwable $e) {}
                }
            }
            // "Everyone is down" closure. Once the last observed finisher has
            // been quiet for >=15 min, any starter whose own tracker has not
            // been heard for >45 min is closed as landed at its LAST fix — no
            // stationary tail is required (devices switched off at landing
            // never produce one). A pilot still transmitting blocks the whole
            // closure, so nobody is written off while data is arriving. Manual
            // builds skip this (the panel's Final checkbox opts in explicitly),
            // keeping fixture parity intact; the lazy/publish paths use it so a
            // silent tracker cannot hold up `final` forever.
            $closedSilent = 0;
            if ($source !== 'manual' || $forceFinal) {
                $nowMs = $compNow * 1000;
                $terminalRefMs = 0;
                $nonTerminal = [];
                foreach ($results as $ri => $rr) {
                    if (in_array((string)($rr['status'] ?? ''), ['goal','landed'], true)) {
                        $lf = $lastFixTsByAddr[$rr['address']] ?? null;
                        $t = $lf !== null ? (int)$lf * 1000
                            : ((int)($rr['landedAtMs'] ?? 0) ?: (int)($rr['finishedAtMs'] ?? 0));
                        if ($t > $terminalRefMs) $terminalRefMs = $t;
                    } elseif (($rr['startedAtMs'] ?? null) !== null) {
                        // Armed/DNS rows are not valid results and never block.
                        $nonTerminal[] = $ri;
                    }
                }
                if ($nonTerminal) {
                    // No finisher at all: fall back to the task end (or SSS+6h).
                    if ($terminalRefMs <= 0) $terminalRefMs = (int)round((float)($task['endEpochMs'] ?? ($startsAt + 6 * 3600)) * 1000);
                    if ($forceFinal || $nowMs - $terminalRefMs >= 15 * 60 * 1000) {
                        $allQuiet = true;
                        foreach ($nonTerminal as $ri) {
                            $lf = $lastFixTsByAddr[$results[$ri]['address']] ?? null;
                            if ($lf === null || $nowMs - (int)$lf * 1000 <= 45 * 60 * 1000) { $allQuiet = false; break; }
                        }
                        if ($allQuiet) {
                            foreach ($nonTerminal as $ri) {
                                $addr = (string)$results[$ri]['address'];
                                $lfMs = (int)($lastFixTsByAddr[$addr] ?? 0) * 1000;
                                $results[$ri]['status'] = 'landed';
                                $results[$ri]['landedAtMs'] = $lfMs;
                                $closedSilent++;
                                // Keep the replay snapshot in step with the row.
                                foreach ($snapHeadPilots as $si => $sh) {
                                    if (strtolower((string)($sh['k'] ?? '')) !== strtolower($addr)) continue;
                                    if (empty($sh['l'])) $snapHeadPilots[$si]['l'] = $lfMs;
                                    $sbi = (int)($sh['lf'] ?? -1);
                                    $plane = $snapStParts[$si] ?? '';
                                    if ($sbi >= 0 && $sbi < strlen((string)$plane)) {
                                        $snapStParts[$si] = substr($plane, 0, $sbi) . chr(3) . substr($plane, $sbi + 1);
                                    }
                                    break;
                                }
                            }
                        }
                    }
                }
            }
            usort($results, function($a,$b){
                $goal = static fn($r) => ($r['status'] ?? '')==='goal' || ($r['finishedAtMs'] ?? 0) > 0;
                $ga = $goal($a); $gb = $goal($b);
                if ($ga!==$gb) return $ga ? -1 : 1;
                if ($ga && $gb && ($a['finishedAtMs'] ?? 0) !== ($b['finishedAtMs'] ?? 0)) return ($a['finishedAtMs']??0)-($b['finishedAtMs']??0);
                $ess = static fn($r) => ($r['essAtMs'] ?? 0) > 0;
                $ea = $ess($a); $eb = $ess($b);
                if ($ea!==$eb) return $ea ? -1 : 1;
                if ($ea && $eb && ($a['essAtMs'] ?? 0) !== ($b['essAtMs'] ?? 0)) return ($a['essAtMs']??0)-($b['essAtMs']??0);
                return ($b['bestMadeKm']??0) <=> ($a['bestMadeKm']??0);
            });
            $validResults = array_values(array_filter($results, static function($r) {
                return isset($r['startedAtMs']) || in_array($r['status'] ?? '', ['goal','landed'], true);
            }));
            $rowsOut = array_slice($validResults,0,200);
            $resultsHash = md5(json_encode($rowsOut, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE));
            // Seed tracks: cached per-pilot history since the SSS crossing so a
            // fresh client can start from the server's authoritative progress
            // instead of rebuilding it from live packets alone. Rebuilt at most
            // every 5 minutes; a manual refresh forces a rebuild.
            $seedPayload = null;
            $seedStale = true;
            try {
                $seedRowSt = $db->prepare('SELECT seed_json FROM competitions WHERE id = :id LIMIT 1');
                $seedRowSt->bindValue(':id', $id, SQLITE3_TEXT);
                $seedRow = $seedRowSt->execute()->fetchArray(SQLITE3_ASSOC);
                $seedCached = json_decode((string)($seedRow['seed_json'] ?? ''), true);
                if (is_array($seedCached) && isset($seedCached['built_at']) && ($compNow - (int)$seedCached['built_at']) < 300) {
                    $seedPayload = $seedCached;
                    $seedStale = false;
                }
            } catch (Throwable $e) {}
            if ($seedStale) {
                $seed = ['built_at' => $compNow, 'pilots' => []];
                $lastPtSt = $db->prepare('SELECT lat,lon,alt,ts FROM tracks WHERE id = :id AND ts >= :s AND ts <= :e ORDER BY ts DESC LIMIT 1');
                foreach ($rowsOut as $r) {
                    if (!isset($r['startedAtMs']) && !in_array($r['status'] ?? '', ['goal','landed'], true)) continue;
                    $addr = (string)$r['address'];
                    $dev = $devicesByAddr[$addr] ?? null;
                    if (!$dev) continue;
                    $startSec = isset($r['startedAtMs']) ? (int)round(((float)$r['startedAtMs'])/1000.0) : $fromTs;
                    $endSec = isset($r['landedAtMs']) ? (int)round(((float)$r['landedAtMs'])/1000.0) : $compNow;
                    $bestTs = 0;
                    $lastPt = null;
                    foreach ($dev['ids'] as $pid) {
                        $lastPtSt->bindValue(':id', $pid, SQLITE3_TEXT);
                        $lastPtSt->bindValue(':s', max($startSec, $fromTs), SQLITE3_INTEGER);
                        $lastPtSt->bindValue(':e', min($endSec, $toTs), SQLITE3_INTEGER);
                        $lastRes = $lastPtSt->execute();
                        while ($p = $lastRes->fetchArray(SQLITE3_ASSOC)) {
                            $ts = (int)$p['ts'];
                            if ($ts > $bestTs) {
                                $bestTs = $ts;
                                $lastPt = [
                                    'lat' => (float)$p['lat'],
                                    'lon' => (float)$p['lon'],
                                    'alt' => (float)$p['alt'],
                                    'ts'  => $ts * 1000,
                                ];
                            }
                        }
                    }
                    if (!$lastPt) continue;
                    $seed['pilots'][$addr] = [
                        'status' => $r['status'] ?? '',
                        'type' => $r['type'] ?? null,
                        'startedAtMs' => $r['startedAtMs'] ?? null,
                        'landedAtMs' => $r['landedAtMs'] ?? null,
                        'madeKm' => $r['madeKm'] ?? 0,
                        'bestMadeKm' => $r['bestMadeKm'] ?? 0,
                        'avgKmh' => $r['avgKmh'] ?? null,
                        'frozen' => in_array($r['status'] ?? '', ['goal','landed'], true),
                        'lastLat' => $lastPt['lat'],
                        'lastLon' => $lastPt['lon'],
                        'lastAltM' => $lastPt['alt'],
                        'lastSeenMs' => $lastPt['ts'],
                    ];
                }
                $seedPayload = $seed;
                try {
                    $seedUp = $db->prepare('UPDATE competitions SET seed_json = :s WHERE id = :id');
                    $seedUp->bindValue(':s', json_encode($seed, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE), SQLITE3_TEXT);
                    $seedUp->bindValue(':id', $id, SQLITE3_TEXT);
                    $seedUp->execute();
                } catch (Throwable $e) {}
            }
            // Pack the replay snapshot blob (header + pilot planes). Written
            // to its own column alongside results — never inside the JSON
            // payload, which is json_encoded by several callers.
            $snapBlob = null;
            if ($snapBuckets > 0 && !empty($snapHeadPilots)) {
                try {
                    $snapHdr = [
                        'v' => 1, 'id' => $id, 'hash' => $resultsHash,
                        'startBucket' => $snapStartBucket, 'buckets' => $snapBuckets,
                        'flagged' => array_keys($snapFlaggedKeys), 'pilots' => $snapHeadPilots,
                    ];
                    $snapHeader = json_encode($snapHdr, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                    if ($snapHeader === false) {
                        // Non-finite pilot fields (NaN/Inf bestMade) fail the
                        // whole encode; sanitize and retry once, then log.
                        foreach ($snapHdr['pilots'] as &$snapSh) {
                            if (isset($snapSh['b']) && !is_finite((float)$snapSh['b'])) $snapSh['b'] = 0.0;
                        }
                        unset($snapSh);
                        $snapHeader = json_encode($snapHdr, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                        if ($snapHeader === false) error_log('competition snapshot header encode failed for ' . $id);
                    }
                    if (is_string($snapHeader)) {
                        $snapBlob = pack('V', strlen($snapHeader)) . $snapHeader
                            . implode('', $snapMadeParts) . implode('', $snapTpParts) . implode('', $snapStParts);
                    }
                } catch (Throwable $e) {
                    $snapBlob = null;
                    error_log('competition snapshot pack failed for ' . $id . ': ' . $e->getMessage());
                }
            }
            // Final = a build (any source) in which every valid participant
            // is marked goal/landed by the scoring landed detection itself (or
            // by the silent-closure rule above)
            // (stationary-at-min-altitude proxy; ground movement after
            // that is frozen out). Publish/mid-race builds cannot stamp it
            // (someone is still started, or nobody has started); the first
            // build after everyone is down does — publish of an already-
            // finished task and manual Generate after landing included —
            // and the GET claim below then stops rebuilding (manual
            // Generate still can, and un-stamps until the next all-terminal
            // build if it finds someone non-terminal).
            $final = false;
            if ($validResults) {
                $final = true;
                foreach ($validResults as $r) {
                    $st = (string)($r['status'] ?? '');
                    if ($st !== 'goal' && $st !== 'landed') { $final = false; break; }
                }
            }
            // Outcome counts over the published rows, mirrored client-side
            // by compResultsSummary() in js/comp-scoring.js (parity gate).
            $summary = ['goal' => 0, 'landed' => 0, 'started' => 0, 'armed' => 0, 'total' => count($rowsOut)];
            foreach ($rowsOut as $r) {
                $st = (string)($r['status'] ?? '');
                if ($st !== 'total' && isset($summary[$st])) $summary[$st]++;
            }
            $payload = ['unofficial'=>true,'final'=>$final,'built_at'=>$compNow,'results_hash'=>$resultsHash,'seed'=>$seedPayload,'source_window'=>['from'=>$fromTs,'to'=>$toTs],'track_count'=>count($devices),'closed_silent'=>$closedSilent,'rows'=>$rowsOut,'summary'=>$summary];
            $st = $db->prepare('UPDATE competitions SET results_json=:r, results_built_at=:t, results_final_at=:f, expires_at=COALESCE(:exp, expires_at), snapshot_bin=:snap WHERE id=:id');
            $st->bindValue(':r', json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE), SQLITE3_TEXT);
            $st->bindValue(':t', $compNow, SQLITE3_INTEGER);
            $st->bindValue(':f', $final ? $compNow : SQLITE3_NULL, $final ? SQLITE3_INTEGER : SQLITE3_NULL);
            // Final results are cleared 24 h after publication.
            $st->bindValue(':exp', $final ? ($compNow + 86400) : SQLITE3_NULL, $final ? SQLITE3_INTEGER : SQLITE3_NULL);
            $st->bindValue(':snap', $snapBlob, $snapBlob === null ? SQLITE3_NULL : SQLITE3_BLOB);
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $st->execute();
            if ($final) {
                try {
                    // Generate insights once per final result (hash/id/script-version
                    // keyed marker, so an insights.php update regenerates once).
                    $insCacheDir = rtrim(sys_get_temp_dir(), '/\\') . '/ogn_tracker_cache';
                    if (!is_dir($insCacheDir)) @mkdir($insCacheDir, 0755, true);
                    $insScript = __DIR__ . '/insights.php';
                    $insVer = @filemtime($insScript) ?: 0;
                    $markKey = preg_replace('/[^a-zA-Z0-9._-]/', '_', (string)($id . '_' . ($resultsHash ?? 'final') . '_' . $insVer));
                    $insMark = $insCacheDir . '/insights_regen_final_' . $markKey . '.once';
                    if (is_dir($insCacheDir) && is_writable($insCacheDir)) {
                        // Bound marker accumulation (keep the last 7 days).
                        foreach ((glob($insCacheDir . '/insights_regen_final_*.once') ?: []) as $oldMark) {
                            $mt = @filemtime($oldMark);
                            if ($mt && $mt < time() - 7 * 86400) @unlink($oldMark);
                        }
                    }
                    if (is_dir($insCacheDir) && is_writable($insCacheDir) && !is_file($insMark)) {
                        $insLockPath = $insCacheDir . '/insights_regen_final.lock';
                        $insFp = @fopen($insLockPath, 'c');
                        if ($insFp) {
                            if (@flock($insFp, LOCK_EX | LOCK_NB)) {
                                if (!is_file($insMark)) {
                                    $php = '';
                                    foreach ([PHP_BINDIR . '/php', PHP_BINARY ?: '', '/usr/bin/php'] as $cand) {
                                        if ($cand !== '' && @is_executable($cand)) { $php = $cand; break; }
                                    }
                                    if ($php !== '' && is_file($insScript)) {
                                        $spawnOut = [];
                                        $spawnRc = 1;
                                        @exec(escapeshellarg($php) . ' ' . escapeshellarg($insScript) . ' --generate >/dev/null 2>&1 &', $spawnOut, $spawnRc);
                                        // Mark only after the launch succeeded; a failed
                                        // spawn stays retryable and the lock stops storms.
                                        if ($spawnRc === 0) @file_put_contents($insMark, (string)time(), LOCK_EX);
                                        else error_log('insights generation spawn failed for ' . $id);
                                    }
                                }
                                @flock($insFp, LOCK_UN);
                            }
                            @fclose($insFp);
                        }
                    }
                } catch (Throwable $e) { /* best-effort: cron remains the fallback */ }
            }
            return $payload;
        };

        // A pilot "name" that is really a device address ("fly8104_854114x",
        // "101155" as hex) is a fallback, never a real name.
        $compAddrLikeName = static function (?string $v): bool {
            $v = trim((string)$v);
            return $v !== '' && (bool)(preg_match('/^fly\d+_[a-z0-9]+x$/i', $v) || preg_match('/^[0-9a-f]{6}$/i', $v));
        };

        if (isset($_GET['competition_id'])) {
            $id = trim((string)$_GET['competition_id']);
            // Explicit columns: snapshot_bin (multi-MB) has its own endpoint
            // below and must not be copied on every 15 s override poll.
            $st = $db->prepare('SELECT id,name,task_json,center_lat,center_lon,starts_at,ends_at,turnpoint_count,distance_km,created_at,expires_at,pilot_overrides_json,participants_json,results_json,results_built_at,results_final_at FROM competitions WHERE id = :id AND expires_at >= :now AND (results_final_at IS NULL OR results_final_at <= 0 OR results_final_at + 86400 > :now) LIMIT 1');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $st->bindValue(':now', $compNow, SQLITE3_INTEGER);
            $row = $st->execute()->fetchArray(SQLITE3_ASSOC);
            // 200, not 404: shared tasks expire after 24h by design and
            // polling clients must not spam the console for a stale id.
            if (!$row) { echo json_encode(['error' => 'not_found']); exit; }
            // Lightweight overrides poll (15 s per viewer): return only what
            // the overrides poller consumes — no task/results decode on the
            // normal path. One exception (final-check): when the cached
            // payload is not final yet, an ovr poll may claim ONE build
            // under the same atomic claim as the lazy GET path — every
            // 1800 s normally, every 120 s once the task deadline has
            // passed — so final results stamp promptly after everyone is
            // down instead of waiting for somebody's full GET. Pollers
            // notice the moved results_built_at and full-refresh as before.
            if (($_GET['ovr'] ?? '') === '1') {
                $ovrBuiltAt = $row['results_built_at'] !== null ? (int)$row['results_built_at'] : null;
                $ovrFinal = strpos((string)($row['results_json'] ?? ''), '"final":true') !== false;
                if (!$ovrFinal) {
                    try {
                        $ovrTask = json_decode((string)$row['task_json'], true);
                        if (is_array($ovrTask)) {
                            $ovrEndsAt = (int)($row['ends_at'] ?? 0);
                            $ovrCutoff = $compNow - (($ovrEndsAt > 0 && $compNow > $ovrEndsAt) ? 120 : 1800);
                            $ovrClaim = $db->prepare('UPDATE competitions SET results_built_at = :t WHERE id = :id AND (results_built_at IS NULL OR results_built_at < :cutoff)');
                            $ovrClaim->bindValue(':t', $compNow + 300, SQLITE3_INTEGER);
                            $ovrClaim->bindValue(':cutoff', $ovrCutoff, SQLITE3_INTEGER);
                            $ovrClaim->bindValue(':id', $id, SQLITE3_TEXT);
                            $ovrClaim->execute();
                            if ($db->changes() > 0) {
                                $ovrBuilt = $buildCompetitionResults($ovrTask, (int)$row['starts_at'], $id, 'lazy');
                                $ovrBuiltAt = (int)($ovrBuilt['built_at'] ?? $compNow);
                                $ovrFinal = !empty($ovrBuilt['final']);
                            }
                        }
                    } catch (Throwable $e) {}
                }
                echo json_encode(['competition' => [
                    'id' => $row['id'],
                    'expires_at' => (int)$row['expires_at'],
                    'results_built_at' => $ovrBuiltAt,
                    'final' => $ovrFinal,
                    'pilot_overrides' => json_decode((string)($row['pilot_overrides_json'] ?: '{}'), true),
                ]], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                exit;
            }
            $task = json_decode((string)$row['task_json'], true);
            // Lazy refresh: if nobody has rebuilt the standings for over a
            // minute, recompute from the collector's tracks on read. This keeps
            // shared standings moving when the uploading client goes offline,
            // without trusting any client to push new data. Best-effort: a
            // failed scan simply returns the cached results.
            // A final payload (lazy-built with every participant terminal)
            // is frozen: serve it as-is instead of rebuilding on the claim
            // cadence. Manual Generate can still supersede it.
            $cachedFinal = strpos((string)($row['results_json'] ?? ''), '"final":true') !== false;
            if (!$cachedFinal && is_array($task) && ($compNow - (int)($row['results_built_at'] ?? 0)) > 1800) {
                try {
                    // Atomic claim: only one reader rebuilds. The claim stamps
                    // built_at 5 min ahead (expiry) because a prod build can
                    // take minutes — the old unconditional +60s claim let every
                    // poll launch an overlapping build, whose read snapshots
                    // starved the WAL writer (collector "database is locked").
                    // The builder's final UPDATE restamps built_at to its start
                    // time on completion; the 1800 s window then spaces rebuilds
                    // ~30 min apart per task so a few tasks' builds cannot keep
                    // the host saturated back-to-back (loadavg ~9 incident).
                    // Clients score live locally, so server results are only
                    // the seed baseline — a 30 min cadence costs nothing
                    // visible while removing most rebuild saturation.
                    $claim = $db->prepare('UPDATE competitions SET results_built_at = :t WHERE id = :id AND (results_built_at IS NULL OR results_built_at < :cutoff)');
                    $claim->bindValue(':t', $compNow + 300, SQLITE3_INTEGER);
                    $claim->bindValue(':cutoff', $compNow - 1800, SQLITE3_INTEGER);
                    $claim->bindValue(':id', $id, SQLITE3_TEXT);
                    $claim->execute();
                    if ($db->changes() > 0) {
                        $built = $buildCompetitionResults($task, (int)$row['starts_at'], $id, 'lazy');
                        $row['results_json'] = json_encode($built, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                        $row['results_built_at'] = $built['built_at'];
                    }
                } catch (Throwable $e) {}
            }
            $participantsOut = json_decode((string)($row['participants_json'] ?: 'null'), true);
            $resultsOut = json_decode((string)($row['results_json'] ?: 'null'), true);
            // Never show an address as a pilot name when the standings know the
            // real one; a real name is never replaced by an address-like value.
            if (is_array($participantsOut) && is_array($resultsOut) && is_array($resultsOut['rows'] ?? null)) {
                $nameByAddr = [];
                foreach ($resultsOut['rows'] as $rr) {
                    if (!is_array($rr)) continue;
                    $ra = strtolower(trim((string)($rr['address'] ?? '')));
                    $rn = trim((string)($rr['name'] ?? ''));
                    if ($ra !== '' && $rn !== '' && !$compAddrLikeName($rn)) $nameByAddr[$ra] = $rn;
                }
                foreach ($participantsOut as &$pp) {
                    if (!is_array($pp)) continue;
                    $pa = strtolower(trim((string)($pp['address'] ?? '')));
                    if ($pa === '' || empty($nameByAddr[$pa])) continue;
                    $pn = trim((string)($pp['name'] ?? ''));
                    if ($pn === '' || $compAddrLikeName($pn)) $pp['name'] = $nameByAddr[$pa];
                }
                unset($pp);
            }
            echo json_encode(['competition' => [
                'id' => $row['id'], 'name' => $row['name'], 'task' => $task,
                'center_lat' => $row['center_lat'], 'center_lon' => $row['center_lon'],
                'starts_at' => (int)$row['starts_at'], 'ends_at' => $row['ends_at'] !== null ? (int)$row['ends_at'] : null,
                'turnpoint_count' => $row['turnpoint_count'] !== null ? (int)$row['turnpoint_count'] : null,
                'distance_km' => $row['distance_km'] !== null ? (float)$row['distance_km'] : null,
                'pilot_overrides' => json_decode((string)($row['pilot_overrides_json'] ?: '{}'), true),
                'participants' => $participantsOut,
                'results' => $resultsOut,
                'results_built_at' => $row['results_built_at'] !== null ? (int)$row['results_built_at'] : null,
                'final_at' => $row['results_final_at'] !== null ? (int)$row['results_final_at'] : null,
                'created_at' => (int)$row['created_at'], 'expires_at' => (int)$row['expires_at'],
            ]], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            exit;
        }

        if (isset($_GET['competition_snapshot'])) {
            $id = trim((string)$_GET['competition_snapshot']);
            $st = $db->prepare('SELECT snapshot_bin, ends_at FROM competitions WHERE id = :id AND expires_at >= :now LIMIT 1');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $st->bindValue(':now', $compNow, SQLITE3_INTEGER);
            $row = $st->execute()->fetchArray(SQLITE3_ASSOC);
            if (!$row || $row['snapshot_bin'] === null || $row['snapshot_bin'] === '') {
                http_response_code(404);
                echo json_encode(['error' => 'not_found']);
                exit;
            }
            $blob = (string)$row['snapshot_bin'];
            $etag = '';
            if (strlen($blob) > 4) {
                $hlen = unpack('V', substr($blob, 0, 4))[1];
                $hdr = json_decode(substr($blob, 4, (int)$hlen), true);
                if (is_array($hdr) && !empty($hdr['hash'])) $etag = '"' . preg_replace('/[^a-z0-9]/i', '', (string)$hdr['hash']) . '"';
            }
            header('Content-Type: application/octet-stream');
            header('Cache-Control: ' . (!empty($row['ends_at']) && $compNow > (int)$row['ends_at'] ? 'public, max-age=86400' : 'no-cache'));
            if ($etag !== '') header('ETag: ' . $etag);
            echo $blob;
            exit;
        }

        if (isset($_GET['competitions'])) {
            $rows = [];
            $st = $db->prepare('SELECT id,name,CASE WHEN COALESCE(starts_at,0) <= 0 THEN task_json ELSE \'\' END AS task_json,center_lat,center_lon,starts_at,ends_at,turnpoint_count,distance_km,created_at,expires_at,results_final_at FROM competitions WHERE expires_at >= :now AND (results_final_at IS NULL OR results_final_at <= 0 OR results_final_at + 86400 > :now) ORDER BY starts_at DESC, created_at DESC LIMIT 200');
            $st->bindValue(':now', $compNow, SQLITE3_INTEGER);
            $res = $st->execute();
            while ($r = $res->fetchArray(SQLITE3_ASSOC)) {
                $startsAt = (int)$r['starts_at'];
                if ($startsAt <= 0) {
                    // Legacy row without a stored start: derive read-time from
                    // the task JSON (gate, then sssEpochMs, then date+SSS) so
                    // the list timer shows for every task.
                    $tj = json_decode((string)($r['task_json'] ?? ''), true);
                    if (is_array($tj)) {
                        $startsAt = comp_task_gate_epoch($tj);
                        if ($startsAt <= 0 && isset($tj['sssEpochMs']) && is_numeric($tj['sssEpochMs']) && (float)$tj['sssEpochMs'] > 0) {
                            $sv = (float)$tj['sssEpochMs'];
                            $startsAt = $sv > 100000000000 ? (int)round($sv / 1000) : (int)round($sv);
                        }
                        if ($startsAt <= 0 && !empty($tj['date']) && !empty($tj['sssTime'])) {
                            $parsed = task_local_epoch((string)$tj['date'], (string)$tj['sssTime'], (string)($tj['tz'] ?? ''));
                            if ($parsed !== null) $startsAt = $parsed;
                        }
                    }
                }
                $rows[] = [
                    'id'=>$r['id'], 'name'=>$r['name'],
                    'center_lat'=>$r['center_lat']!==null?(float)$r['center_lat']:null,
                    'center_lon'=>$r['center_lon']!==null?(float)$r['center_lon']:null,
                    'starts_at'=>$startsAt,
                    'ends_at'=>$r['ends_at']!==null?(int)$r['ends_at']:null,
                    'turnpoint_count'=>$r['turnpoint_count']!==null?(int)$r['turnpoint_count']:null,
                    'distance_km'=>$r['distance_km']!==null?(float)$r['distance_km']:null,
                    'created_at'=>(int)$r['created_at'], 'expires_at'=>(int)$r['expires_at'],
                    'final_at'=>$r['results_final_at'] !== null ? (int)$r['results_final_at'] : null,
                ];
            }
            echo json_encode(['competitions' => $rows], JSON_UNESCAPED_SLASHES);
            exit;
        }

        if (isset($_GET['competition_publish'])) {
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error'=>'method_not_allowed']); exit; }
            // simple rate limit (best-effort)
            $ip = preg_replace('/[^a-zA-Z0-9_.:-]/', '_', (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
            $rlFile = rtrim(sys_get_temp_dir(), '/\\') . '/ogn_comp_pub_' . hash('sha256', $ip) . '.json';
            $rlNow = time(); $rlWindow = 600; $rlMax = 10;
            $rl = ['start'=>$rlNow,'count'=>0];
            if (is_readable($rlFile)) { $d = json_decode((string)@file_get_contents($rlFile), true); if (is_array($d)) $rl = array_merge($rl, $d); }
            if (($rlNow - (int)$rl['start']) > $rlWindow) { $rl = ['start'=>$rlNow,'count'=>0]; }
            if ((int)$rl['count'] >= $rlMax) { http_response_code(429); echo json_encode(['error'=>'rate_limited']); exit; }
            $rl['count'] = (int)$rl['count'] + 1;
            @file_put_contents($rlFile, json_encode($rl), LOCK_EX);
            $task = $compJsonParam('task');
            if (!is_array($task)) { http_response_code(400); echo json_encode(['error'=>'invalid_task']); exit; }
            $name = trim((string)($compParam('name') ?? ($task['name'] ?? '')));
            $startsAt = (int)($compParam('starts_at') ?? 0);
            $endsAtRaw = $compParam('ends_at');
            $endsAt = ($endsAtRaw !== null && $endsAtRaw !== '') ? (int)$endsAtRaw : null;
            $date = trim((string)($compParam('date') ?? ($task['date'] ?? '')));
            $sssTime = trim((string)($compParam('sss_time') ?? ($task['sssTime'] ?? '')));
            if ($startsAt <= 0 && $date !== '' && $sssTime !== '') {
                $parsed = task_local_epoch($date, $sssTime, (string)($task['tz'] ?? ''));
                if ($parsed !== null) $startsAt = $parsed;
            }
            $gateSec = comp_task_gate_epoch($task);
            if ($gateSec > 0) $startsAt = $gateSec;
            if ($name === '' || $startsAt <= 0) { http_response_code(400); echo json_encode(['error'=>'name_and_start_required']); exit; }
            if (strlen($name) > 120) { http_response_code(400); echo json_encode(['error'=>'name_too_long']); exit; }
            $tpsCheck = is_array($task['turnpoints'] ?? null) ? $task['turnpoints'] : [];
            if (count($tpsCheck) < 2 || count($tpsCheck) > 80) { http_response_code(400); echo json_encode(['error'=>'invalid_turnpoint_count']); exit; }
            // normalize task basics
            $task['name'] = $name;
            $task['date'] = $date ?: date('Y-m-d', $startsAt);
            $task['sssTime'] = $sssTime ?: date('H:i', $startsAt);
            $task = comp_task_normalize_gate($task);
            $taskJson = json_encode($task, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            if ($taskJson === false || strlen($taskJson) > 500000) { http_response_code(400); echo json_encode(['error'=>'task_too_large']); exit; }
            $taskHash = hash('sha256', $taskJson);
            // An identical task is already shared: deny the upload rather than
            // taking ownership by rotating its token. Use the existing record.
            $st = $db->prepare('SELECT id FROM competitions WHERE task_hash = :h AND expires_at >= :now LIMIT 1');
            $st->bindValue(':h', $taskHash, SQLITE3_TEXT);
            $st->bindValue(':now', $compNow, SQLITE3_INTEGER);
            $existing = $st->execute()->fetchArray(SQLITE3_ASSOC);
            if ($existing) {
                http_response_code(409);
                // The ID lets a client with an admin token (or the original
                // uploader token) offer "delete and upload as new".
                echo json_encode(['error' => 'task_exists', 'id' => $existing['id']], JSON_UNESCAPED_SLASHES);
                exit;
            }
            $id = bin2hex(random_bytes(8));
            $deleteToken = bin2hex(random_bytes(16));
            $deleteHash = hash('sha256', $deleteToken);
            $tps = is_array($task['turnpoints'] ?? null) ? $task['turnpoints'] : [];
            $turnpointCount = count($tps);
            $distanceKm = isset($task['distanceKm']) && is_numeric($task['distanceKm']) ? (float)$task['distanceKm'] : null;
            $centerLat = null; $centerLon = null;
            if ($turnpointCount > 0) {
                $lats=0; $lons=0; $n=0;
                foreach ($tps as $tp) { $la = $tp['lat'] ?? ($tp['waypoint']['lat'] ?? null); $lo = $tp['lon'] ?? ($tp['waypoint']['lon'] ?? null); if (is_numeric($la)&&is_numeric($lo)) { $lats+=(float)$la; $lons+=(float)$lo; $n++; } }
                if ($n>0) { $centerLat=$lats/$n; $centerLon=$lons/$n; }
            }
            $boundsJson = isset($task['bounds']) ? json_encode($task['bounds'], JSON_UNESCAPED_SLASHES) : null;
            $expiresAt = max($startsAt, $endsAt ?: $startsAt, $compNow) + 24*3600;
            $st = $db->prepare('INSERT INTO competitions (id,name,task_json,task_hash,center_lat,center_lon,bounds_json,starts_at,ends_at,turnpoint_count,distance_km,pilot_overrides_json,created_at,expires_at,delete_token_hash,source) VALUES (:id,:name,:task_json,:task_hash,:center_lat,:center_lon,:bounds_json,:starts_at,:ends_at,:turnpoint_count,:distance_km,:pilot_overrides_json,:created_at,:expires_at,:delete_token_hash,:source)');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $st->bindValue(':name', $name, SQLITE3_TEXT);
            $st->bindValue(':task_json', $taskJson, SQLITE3_TEXT);
            $st->bindValue(':task_hash', $taskHash, SQLITE3_TEXT);
            $st->bindValue(':center_lat', $centerLat);
            $st->bindValue(':center_lon', $centerLon);
            $st->bindValue(':bounds_json', $boundsJson);
            $st->bindValue(':starts_at', $startsAt, SQLITE3_INTEGER);
            $st->bindValue(':ends_at', $endsAt);
            $st->bindValue(':turnpoint_count', $turnpointCount, SQLITE3_INTEGER);
            $st->bindValue(':distance_km', $distanceKm);
            $st->bindValue(':pilot_overrides_json', json_encode(['add'=>[], 'remove'=>[], 'retrieve'=>[]], JSON_UNESCAPED_SLASHES));
            $st->bindValue(':created_at', $compNow, SQLITE3_INTEGER);
            $st->bindValue(':expires_at', $expiresAt, SQLITE3_INTEGER);
            $st->bindValue(':delete_token_hash', $deleteHash, SQLITE3_TEXT);
            $st->bindValue(':source', 'upload', SQLITE3_TEXT);
            $st->execute();
            // Generate standings immediately: mid-task this is a live snapshot,
            // after the event it is the final cached result from recent tracks.
            // Best-effort — a failed scan must not fail the publish itself.
            $resultsPayload = null; $resultsError = null;
            try { $resultsPayload = $buildCompetitionResults($task, $startsAt, $id, 'publish'); }
            catch (Throwable $e) { $resultsError = 'results_generation_failed'; }
            echo json_encode([
                'competition' => ['id'=>$id,'name'=>$name,'starts_at'=>$startsAt,'expires_at'=>$expiresAt],
                'delete_token'=>$deleteToken,
                'results' => $resultsPayload ? ['rows'=>count($resultsPayload['rows']), 'built_at'=>$resultsPayload['built_at'], 'track_count'=>$resultsPayload['track_count']] : null,
                'results_error' => $resultsError,
            ], JSON_UNESCAPED_SLASHES);
            exit;
        }

        if (isset($_GET['competition_update'])) {
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error'=>'method_not_allowed']); exit; }
            $id = trim((string)($compParam('id') ?? ''));
            $token = (string)($compParam('token') ?? '');
            if ($id === '') { http_response_code(400); echo json_encode(['error'=>'missing_id']); exit; }
            $st = $db->prepare('SELECT * FROM competitions WHERE id=:id LIMIT 1');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $row = $st->execute()->fetchArray(SQLITE3_ASSOC);
            if (!$row) { http_response_code(404); echo json_encode(['error'=>'not_found']); exit; }
            if (!$compTokenOk($row, $token)) { http_response_code(403); echo json_encode(['error'=>'forbidden']); exit; }
            $name = trim((string)($compParam('name') ?? $row['name']));
            $startsAt = (int)($compParam('starts_at') ?? $row['starts_at']);
            $date = trim((string)($compParam('date') ?? ''));
            $sssTime = trim((string)($compParam('sss_time') ?? ''));
            if ($startsAt <= 0 && $date !== '' && $sssTime !== '') {
                $taskParam = $compJsonParam('task');
                $parsed = task_local_epoch($date, $sssTime, (string)(is_array($taskParam) ? ($taskParam['tz'] ?? '') : ''));
                if ($parsed !== null) $startsAt = $parsed;
            }
            $overrides = $compJsonParam('pilot_overrides');
            $overridesJson = $row['pilot_overrides_json'];
            if (is_array($overrides)) {
                $clean = [
                    'add' => array_values(array_filter(array_map('strval', is_array($overrides['add'] ?? null) ? $overrides['add'] : []))),
                    'remove' => array_values(array_filter(array_map('strval', is_array($overrides['remove'] ?? null) ? $overrides['remove'] : []))),
                    'retrieve' => array_values(array_filter(array_map('strval', is_array($overrides['retrieve'] ?? null) ? $overrides['retrieve'] : []))),
                ];
                $overridesJson = json_encode($clean, JSON_UNESCAPED_SLASHES);
            }
            $task = $compJsonParam('task');
            $taskJson = $row['task_json'];
            $geometryChanged = false;
            if (is_array($task)) {
                $gateSec = comp_task_gate_epoch($task);
                if ($gateSec > 0) { $startsAt = $gateSec; $task = comp_task_normalize_gate($task); }
                $task['name']=$name; $taskJson = json_encode($task, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                $storedTask = json_decode((string)$row['task_json'], true);
                $geometryChanged = !is_array($storedTask) || comp_task_geometry_sig($task) !== comp_task_geometry_sig($storedTask);
            }
            // live standings snapshot pushed by the active client (last-writer-wins)
            $participants = $compJsonParam('participants');
            $participantsJson = $row['participants_json'] ?? null;
            if (is_array($participants)) {
                // Merge names with the stored snapshot: a real stored name is
                // never downgraded to an address by a client that lacks it.
                $prevNames = [];
                $prevRows = json_decode((string)($row['participants_json'] ?? ''), true);
                if (is_array($prevRows)) {
                    foreach ($prevRows as $pp) {
                        if (!is_array($pp)) continue;
                        $pa = strtolower(trim((string)($pp['address'] ?? '')));
                        $pn = trim((string)($pp['name'] ?? ''));
                        if ($pa !== '' && $pn !== '' && !$compAddrLikeName($pn)) $prevNames[$pa] = $pn;
                    }
                }
                $clean = [];
                $seen = [];
                foreach ($participants as $p) {
                    if (!is_array($p)) continue;
                    $addr = trim((string)($p['address'] ?? ''));
                    if ($addr === '' || isset($seen[$addr])) continue;
                    $seen[$addr] = true;
                    $key = strtolower($addr);
                    $newName = trim((string)($p['name'] ?? ''));
                    if (!empty($prevNames[$key]) && ($newName === '' || $compAddrLikeName($newName))) {
                        $p['name'] = $prevNames[$key];
                    }
                    $clean[] = $p;
                    if (count($clean) >= 400) break;
                }
                $participantsJson = json_encode($clean, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
                if ($participantsJson === false || strlen($participantsJson) > 400000) $participantsJson = ($row['participants_json'] ?? null);
            }
            $finalAt = isset($row['results_final_at']) ? (int)$row['results_final_at'] : 0;
            $expiresAt = $finalAt > 0 ? ($finalAt + 86400) : (max($startsAt, (int)$row['created_at'], $compNow) + 24*3600);
            // A changed task geometry invalidates the replay snapshot blob;
            // override/participant-only pushes keep it (clients fill any
            // newly flagged pilots with empty entries at adoption time).
            // Geometry-subset compare (comp_task_geometry_sig): whole-JSON
            // drift in derived/presentation fields must not invalidate it.
            $updSql = 'UPDATE competitions SET name=:name, starts_at=:starts_at, expires_at=:expires_at, pilot_overrides_json=:pilot_overrides_json, task_json=:task_json, participants_json=:participants_json'
                . ($geometryChanged ? ', snapshot_bin=NULL' : '') . ' WHERE id=:id';
            $st = $db->prepare($updSql);
            $st->bindValue(':name', $name, SQLITE3_TEXT);
            $st->bindValue(':starts_at', $startsAt, SQLITE3_INTEGER);
            $st->bindValue(':expires_at', $expiresAt, SQLITE3_INTEGER);
            $st->bindValue(':pilot_overrides_json', $overridesJson, SQLITE3_TEXT);
            $st->bindValue(':task_json', $taskJson, SQLITE3_TEXT);
            $st->bindValue(':participants_json', $participantsJson, SQLITE3_TEXT);
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $st->execute();
            echo json_encode(['ok'=>true, 'id'=>$id, 'expires_at'=>$expiresAt], JSON_UNESCAPED_SLASHES);
            exit;
        }

        if (isset($_GET['competition_delete'])) {
            if ($_SERVER['REQUEST_METHOD'] !== 'POST' && $_SERVER['REQUEST_METHOD'] !== 'DELETE') { http_response_code(405); echo json_encode(['error'=>'method_not_allowed']); exit; }
            $id = trim((string)($compParam('id') ?? ''));
            $token = (string)($compParam('token') ?? '');
            if ($id === '') { http_response_code(400); echo json_encode(['error'=>'missing_id']); exit; }
            $st = $db->prepare('SELECT * FROM competitions WHERE id=:id LIMIT 1');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $row = $st->execute()->fetchArray(SQLITE3_ASSOC);
            if (!$row) { http_response_code(404); echo json_encode(['error'=>'not_found']); exit; }
            if (!$compTokenOk($row, $token)) { http_response_code(403); echo json_encode(['error'=>'forbidden']); exit; }
            $st = $db->prepare('DELETE FROM competitions WHERE id=:id');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $st->execute();
            echo json_encode(['ok'=>true]);
            exit;
        }

        if (isset($_GET['competition_build_results'])) {
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['error'=>'method_not_allowed']); exit; }
            $id = trim((string)($compParam('id') ?? ''));
            $token = (string)($compParam('token') ?? '');
            if ($id === '') { http_response_code(400); echo json_encode(['error'=>'missing_id']); exit; }
            $st = $db->prepare('SELECT * FROM competitions WHERE id=:id LIMIT 1');
            $st->bindValue(':id', $id, SQLITE3_TEXT);
            $row = $st->execute()->fetchArray(SQLITE3_ASSOC);
            if (!$row) { http_response_code(404); echo json_encode(['error'=>'not_found']); exit; }
            if (!$compTokenOk($row, $token)) { http_response_code(403); echo json_encode(['error'=>'forbidden']); exit; }
            $task = json_decode((string)$row['task_json'], true);
            if (!is_array($task)) { http_response_code(400); echo json_encode(['error'=>'invalid_task']); exit; }
            $forceFinal = (string)($compParam('force_final') ?? '') === '1';
            try { $payload = $buildCompetitionResults($task, (int)$row['starts_at'], $id, 'manual', $forceFinal); }
            catch (Throwable $e) { http_response_code(400); echo json_encode(['error' => $e->getMessage()]); exit; }
            echo json_encode(['ok'=>true,'id'=>$id,'results'=>$payload], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
            exit;
        }

        http_response_code(400);
        echo json_encode(['error' => 'bad_competition_request']);
        exit;
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode(['error' => 'competition_error']);
        exit;
    }
}

// --- 5a. Flymaster task browser (read-only proxy for the competitions panel) ---
if (isset($_GET['flymaster_tasks']) || isset($_GET['flymaster_task'])) {
    header('Cache-Control: no-store');
    $group = isset($_GET['group']) ? (int)$_GET['group'] : 0;
    $taskId = isset($_GET['task_id']) ? (int)$_GET['task_id'] : 0;
    $isOne = isset($_GET['flymaster_task']);
    if (!$isOne && ($group < 1 || $group > 99999999)) { http_response_code(400); echo json_encode(['error' => 'invalid_group']); exit; }
    if ($isOne && ($taskId < 1 || $taskId > 99999999)) { http_response_code(400); echo json_encode(['error' => 'invalid_task']); exit; }
    $url = $isOne
        ? 'https://lt.flymaster.net/task.php?task_id=' . $taskId . '&format=xctsk'
        : 'https://lt.flymaster.net/bsCompetitionFrontPage.php?idgroup=' . $group;
    $ck = 'flymaster_' . ($isOne ? 'task_' . $taskId : 'list_' . $group);
    $cached = cache_get($cacheDir, $ck, $isOne ? 3600 : 120);
    if ($cached === null) {
        $ctx = stream_context_create(['http' => ['timeout' => 10, 'ignore_errors' => true,
            'header' => "Accept: text/html,application/json\r\nUser-Agent: Paratracker/1.0\r\n"]]);
        $html = @file_get_contents($url, false, $ctx);
        if (!is_string($html) || $html === '') { http_response_code(502); echo json_encode(['error' => 'fetch_failed']); exit; }
        cache_set($cacheDir, $ck, $html);
        $cached = $html;
    }
    if ($isOne) {
        echo json_encode(['ok' => true, 'task_id' => $taskId, 'text' => $cached]);
        exit;
    }
    // Parse the task cards: id from the results link, date/name/badges from the card body.
    $tasks = [];
    // Each card has 4 occurrences of taskId (results, female, data-base-url,
    // playback). Anchor on the first results link and slice to the next card.
    if (preg_match_all('/href="bsTaskResultsFiltered\.php\?idgroup=\d+&amp;taskId=(\d+)/', $cached, $ids, PREG_OFFSET_CAPTURE)) {
        $n = count($ids[0]);
        foreach ($ids[0] as $idx => $hit) {
            $from = (int)$hit[1];
            $to = ($idx + 1 < $n) ? (int)$ids[0][$idx + 1][1] : strlen($cached);
            $card = substr($cached, $from, $to - $from);
            $id = (int)$ids[1][$idx][0];
            $date = preg_match('~<div class="task-date">\s*([^<]+)\s*</div>~s', $card, $dm) ? trim($dm[1]) : '';
            $name = preg_match('~<div class="task-name">\s*([^<]+)~s', $card, $nm) ? trim(html_entity_decode($nm[1], ENT_QUOTES | ENT_HTML5)) : '';
            $dist = preg_match('/Task\s+([\d.]+)\s*km/', $card, $km) ? (float)$km[1] : null;
            $ss = preg_match('/SS.?.?ESS\s+([\d.]+)\s*km/u', $card, $sm) ? (float)$sm[1] : null;
            if ($date !== '') $tasks[] = ['id' => $id, 'date' => $date, 'name' => $name, 'distance_km' => $dist, 'ss_km' => $ss];
        }
    }
    // Competition/group name from the results page heading (or groupi.php).
    $compName = '';
    if (preg_match('~<h1[^>]*>\s*([^<]+)\s*</h1>~s', $cached, $hm)) {
        $compName = trim(html_entity_decode($hm[1], ENT_QUOTES | ENT_HTML5));
    }
    if ($compName === '') {
        $gi = @file_get_contents('https://lb.flymaster.net/groupi.php?grp=' . $group, false,
            stream_context_create(['http' => ['timeout' => 6, 'ignore_errors' => true]]));
        if (is_string($gi)) {
            $gj = json_decode($gi, true);
            if (is_array($gj) && is_string($gj['name'] ?? null)) $compName = trim($gj['name']);
        }
    }
    echo json_encode(['ok' => true, 'group' => $group, 'name' => $compName, 'tasks' => $tasks]);
    exit;
}

// --- 5a2. Airtribune task fetch (read-only proxy for the competitions panel) ---
// Resolves the contest from the play page, fetches the race definition and
// converts its checkpoints into the XCTSK v1 JSON shape comp.js already
// parses (importTaskText), so "+ From Airtribune" mirrors "+ From Flymaster".
if (isset($_GET['airtribune_task'])) {
    header('Cache-Control: no-store');
    $raceId = isset($_GET['race']) ? (int)$_GET['race'] : 0;
    if ($raceId < 1 || $raceId > 99999999) { http_response_code(400); echo json_encode(['error' => 'invalid_race']); exit; }
    $ck = 'airtribune_task_' . $raceId;
    $cached = cache_get($cacheDir, $ck, 3600);
    if ($cached === null) {
        $ctx = stream_context_create(['http' => ['timeout' => 15, 'ignore_errors' => true,
            'header' => "Accept: text/html,application/json\r\nUser-Agent: Paratracker/1.0\r\n"]]);
        $html = @file_get_contents('https://airtribune.com/play/' . $raceId . '/2d', false, $ctx);
        if (!is_string($html) || !preg_match('/contestId:\\s*"(\\d+)"/', $html, $cm)) {
            http_response_code(502); echo json_encode(['error' => 'fetch_failed']); exit;
        }
        $contestId = (int)$cm[1];
        $raw = @file_get_contents("https://airtribune.com/api/contest/$contestId/tasks/$raceId", false, $ctx);
        $task = is_string($raw) ? json_decode($raw, true) : null;
        if (!is_array($task) || !is_array($task['checkpoints'] ?? null)) {
            http_response_code(502); echo json_encode(['error' => 'fetch_failed']); exit;
        }
        $kindMap = ['to' => 'TAKEOFF', 'ss' => 'SSS', 'tp' => 'TP', 'es' => 'ESS', 'goal' => 'GOAL'];
        $todZ = static function ($iso): ?string {
            $s = substr((string)$iso, 11, 8);
            return preg_match('/^\d{2}:\d{2}(:\d{2})?$/', $s) ? $s . 'Z' : null;
        };
        $isLine = static fn($cp) => isset($cp['start_bearing'], $cp['end_bearing']) && $cp['start_bearing'] !== null && $cp['end_bearing'] !== null;
        $turnpoints = [];
        $toCp = null; $sssCp = null; $essCp = null; $goalCp = null;
        foreach ($task['checkpoints'] as $cp) {
            if (!is_array($cp)) continue;
            $kind = $kindMap[strtolower((string)($cp['type'] ?? ''))] ?? 'TP';
            $tpArr = [
                'type' => $kind,
                'radius' => (int)($cp['radius'] ?? 400),
                'waypoint' => [
                    'name' => (string)($cp['name'] ?? $kind),
                    'lat' => (float)($cp['lat'] ?? 0),
                    'lon' => (float)($cp['lon'] ?? 0),
                    'altSmoothed' => (float)($cp['alt'] ?? 0),
                ],
            ];
            // Preserve Airtribune's per-checkpoint checked_on so the client
            // import carries explicit tag directions (repeated same-waypoint
            // TPs are re-derived as an enter→exit sequence in scoring).
            $cpDir = strtoupper((string)($cp['checked_on'] ?? ''));
            if ($cpDir === 'ENTER' || $cpDir === 'EXIT') $tpArr['direction'] = $cpDir;
            $turnpoints[] = $tpArr;
            if ($kind === 'TAKEOFF' && $toCp === null) $toCp = $cp;
            if ($kind === 'SSS' && $sssCp === null) $sssCp = $cp;
            if ($kind === 'ESS' && $essCp === null) $essCp = $cp;
            if ($kind === 'GOAL' && $goalCp === null) $goalCp = $cp;
        }
        if (count($turnpoints) < 2) { http_response_code(502); echo json_encode(['error' => 'fetch_failed']); exit; }
        $date = substr((string)($task['window_open'] ?? ''), 0, 10);
        $gate = $todZ($task['start_time'] ?? '') ?: ($sssCp ? $todZ(($sssCp['open_time'] ?? '') !== '' ? '2026-01-01T' . $sssCp['open_time'] : '') : null);
        $elapsed = stripos((string)($task['type'] ?? ''), 'elapsed') !== false;
        $xctsk = [
            'version' => 1,
            'name' => (string)($task['long_title'] ?? ($task['title'] ?? ('Airtribune race ' . $raceId))),
            'taskType' => 'CLASSIC',
            'date' => $date,
            'sssTime' => $gate,
            'takeoff' => [
                'timeOpen' => $toCp ? $todZ('2026-01-01T' . ($toCp['open_time'] ?? '')) : null,
                'timeClose' => $toCp ? $todZ('2026-01-01T' . ($toCp['close_time'] ?? '')) : null,
            ],
            'sss' => [
                'type' => $elapsed ? 'ELAPSED-TIME' : 'RACE',
                'direction' => ($sssCp && strtolower((string)($sssCp['checked_on'] ?? '')) === 'enter') ? 'ENTER' : 'EXIT',
                'timeGates' => $gate ? [$gate] : [],
            ],
            'ess' => ['type' => $essCp && $isLine($essCp) ? 'LINE' : 'CYLINDER'],
            'goal' => [
                'type' => $goalCp && $isLine($goalCp) ? 'LINE' : 'CYLINDER',
                'deadline' => $todZ($task['deadline'] ?? ''),
            ],
            'turnpoints' => $turnpoints,
        ];
        $text = json_encode($xctsk, JSON_UNESCAPED_SLASHES);
        if ($text === false) { http_response_code(502); echo json_encode(['error' => 'fetch_failed']); exit; }
        $payload = json_encode(['ok' => true, 'race_id' => $raceId, 'contest_id' => $contestId, 'text' => $text]);
        cache_set($cacheDir, $ck, $payload);
        $cached = $payload;
    }
    echo $cached;
    exit;
}

// --- 5b. Flymaster feeder health (read-only) ---
if (isset($_GET['flymaster_status']) && $_GET['flymaster_status'] === '1') {
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    $health = null;
    $minutes = [];
    $backfills = [];
    $adminCfg = null;
    $fm = open_fm_db3($dbFile);
    if ($fm) {
        $hGrpExpr = ',NULL AS groups';
        $hres = $fm->query('PRAGMA table_info(flymaster_health)');
        if ($hres) {
            while ($hrow = $hres->fetchArray(SQLITE3_ASSOC)) {
                if (($hrow['name'] ?? '') === 'groups') $hGrpExpr = ',groups';
            }
        }
        $row = $fm->querySingle('SELECT group_id' . $hGrpExpr . ',state,config_seen_at,connected_at,last_tick_fm,
            last_write_ms,ticks_total,rows_written,last_error,updated_at FROM flymaster_health WHERE id=1', true);
        if (is_array($row)) $health = $row;
        $res = $fm->query('SELECT minute,ticks,markers FROM flymaster_tick_minute ORDER BY minute DESC LIMIT 60');
        while ($r = $res->fetchArray(SQLITE3_ASSOC)) $minutes[] = $r;
        if (fm_has_table_3($fm, 'flymaster_backfill')) {
            $bres = $fm->query('SELECT group_id, start_ts, end_ts, done_at FROM flymaster_backfill ORDER BY done_at DESC LIMIT 5');
            if ($bres) {
                while ($br = $bres->fetchArray(SQLITE3_ASSOC)) $backfills[] = $br;
            }
        }
        $fm->close();
    }
    // Admin override state so the panel can show what is really in control.
    try {
        $pdo = open_db($dbFile);
        $rowA = $pdo->query("SELECT value FROM meta WHERE key='flymaster_admin_config'")->fetch(PDO::FETCH_ASSOC);
        if ($rowA) {
            $jA = json_decode((string)$rowA['value'], true);
            if (is_array($jA)) $adminCfg = [
                'enabled' => !empty($jA['enabled']),
                'group' => (int)($jA['group'] ?? 0),
                'groups' => fmCfgGroups($jA),
                'saved_at' => (int)($jA['saved_at'] ?? 0),
                'ends_at' => (int)($jA['ends_at'] ?? 0),
            ];
        }
    } catch (Throwable $e) {}
    $cfgGroups = [];
    try {
        $cfgNow = flymasterConfig(open_db($dbFile));
        $cfgGroups = $cfgNow['groups'] ?? (((int)($cfgNow['group'] ?? 0)) > 0 ? [(int)$cfgNow['group']] : []);
    } catch (Throwable $e) {}
    echo json_encode(['ok' => true, 'server_time' => time(), 'health' => $health, 'minutes' => $minutes, 'backfills' => $backfills, 'admin' => $adminCfg, 'groups' => $cfgGroups]);
    exit;
}

// --- 5c. Flymaster pilot_list roster (read-only) ---
// Rows accumulated from pilot_list frames (live or backfill replay), across
// every group the daemon has fetched. The client imports the rows matching
// its task's group; vehicles (fourbyfour icon) are excluded here.
if (isset($_GET['flymaster_roster'])) {
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    $pilots = [];
    // Optional ?groups=7197,7198 filter (MT-4a); validated ints only, so the
    // IN list below can be interpolated safely. No param = every group.
    $wantGroups = [];
    $rawGroups = trim((string)($_GET['groups'] ?? ''));
    if ($rawGroups !== '') {
        foreach (explode(',', $rawGroups) as $v) {
            $g = is_numeric(trim($v)) ? (int)trim($v) : 0;
            if ($g >= 1 && $g <= 99999999 && !in_array($g, $wantGroups, true)) $wantGroups[] = $g;
            if (count($wantGroups) >= 20) break;
        }
    }
    $groupClause = $wantGroups ? ' WHERE group_id IN (' . implode(',', $wantGroups) . ')' : '';
    $fm = open_fm_db3($dbFile);
    if ($fm) {
        try {
            $emitRosterRow = static function (array $r) use (&$pilots): void {
                $sn = trim((string)($r['sn'] ?? ''));
                $gid = (int)($r['group_id'] ?? 0);
                if ($sn === '' || $gid <= 0) return;
                $icon = strtolower((string)($r['icon'] ?? ''));
                if (strpos($icon, 'fourbyfour') !== false) return; // vehicles excluded
                $pilots[] = [
                    'address' => 'fly' . $gid . '_' . $sn . 'X',
                    'sn' => $sn,
                    'name' => trim((string)($r['name'] ?? '')),
                    'group_id' => $gid,
                    'comp_no' => (int)($r['comp_no'] ?? 0),
                    'icon' => (string)($r['icon'] ?? ''),
                    'type' => strpos($icon, 'hang') !== false ? 6 : 7,
                ];
            };
            if (fm_has_table_3($fm, 'flymaster_roster')) {
                // MT-4a per-group roster table (group_id, sn) is authoritative
                // when present; rows accumulate from live + backfill pilot_list.
                $res = $fm->query('SELECT sn, name, group_id, icon, comp_no FROM flymaster_roster' . $groupClause);
                if ($res) {
                    while ($r = $res->fetchArray(SQLITE3_ASSOC)) $emitRosterRow($r);
                }
            } elseif (fm_has_table_3($fm, 'flymaster_names')) {
                // Legacy fallback (pre-MT-4a daemon): sn-keyed names table.
                $hasIcon = false; $hasCompNo = false;
                $cres = $fm->query('PRAGMA table_info(flymaster_names)');
                if ($cres) {
                    while ($crow = $cres->fetchArray(SQLITE3_ASSOC)) {
                        if (($crow['name'] ?? '') === 'icon') $hasIcon = true;
                        if (($crow['name'] ?? '') === 'comp_no') $hasCompNo = true;
                    }
                }
                $sql = 'SELECT sn, name, group_id'
                    . ($hasIcon ? ', icon' : '')
                    . ($hasCompNo ? ', comp_no' : '')
                    . ' FROM flymaster_names' . $groupClause;
                $res = $fm->query($sql);
                if ($res) {
                    while ($r = $res->fetchArray(SQLITE3_ASSOC)) $emitRosterRow($r);
                }
            }
        } catch (Throwable $e) {}
        $fm->close();
    }
    echo json_encode(['ok' => true, 'pilots' => $pilots, 'groups' => $wantGroups]);
    exit;
}

// --- 5d. Airtribune feeder health (read-only, twin of flymaster_status) ---
if (isset($_GET['airtribune_status']) && $_GET['airtribune_status'] === '1') {
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    $health = null;
    $minutes = [];
    $backfills = [];
    $adminCfg = null;
    $at = open_at_db3($dbFile);
    if ($at) {
        if (at_has_table_3($at, 'airtribune_health')) {
            $row = $at->querySingle('SELECT group_id,groups,race_id,contest_id,state,config_seen_at,connected_at,last_tick_fm,
                last_write_ms,ticks_total,rows_written,last_error,updated_at FROM airtribune_health WHERE id=1', true);
            if (is_array($row)) $health = $row;
        }
        if (at_has_table_3($at, 'airtribune_poll_minute')) {
            $res = $at->query('SELECT minute,polls,fixes FROM airtribune_poll_minute ORDER BY minute DESC LIMIT 60');
            if ($res) {
                while ($r = $res->fetchArray(SQLITE3_ASSOC)) $minutes[] = $r;
            }
        }
        if (at_has_table_3($at, 'airtribune_backfill')) {
            $bres = $at->query('SELECT race_id, contest_id, start_ts, end_ts, done_at, rows_written FROM airtribune_backfill WHERE done_at > 0 ORDER BY done_at DESC LIMIT 5');
            if ($bres) {
                while ($br = $bres->fetchArray(SQLITE3_ASSOC)) $backfills[] = $br;
            }
        }
        $at->close();
    }
    try {
        $pdo = open_db($dbFile);
        $rowA = $pdo->query("SELECT value FROM meta WHERE key='airtribune_admin_config'")->fetch(PDO::FETCH_ASSOC);
        if ($rowA) {
            $jA = json_decode((string)$rowA['value'], true);
            if (is_array($jA)) $adminCfg = [
                'enabled' => !empty($jA['enabled']),
                'group' => (int)($jA['group'] ?? ($jA['race'] ?? 0)),
                'race' => (int)($jA['race'] ?? ($jA['group'] ?? 0)),
                'groups' => fmCfgGroups(['groups' => $jA['groups'] ?? ($jA['races'] ?? null), 'group' => $jA['group'] ?? ($jA['race'] ?? 0)]),
                'saved_at' => (int)($jA['saved_at'] ?? 0),
                'ends_at' => (int)($jA['ends_at'] ?? 0),
            ];
        }
    } catch (Throwable $e) {}
    $cfgGroups = [];
    try {
        $cfgNow = airtribuneConfig(open_db($dbFile));
        $cfgGroups = $cfgNow['groups'] ?? (((int)($cfgNow['race'] ?? 0)) > 0 ? [(int)$cfgNow['race']] : []);
    } catch (Throwable $e) {}
    echo json_encode(['ok' => true, 'server_time' => time(), 'health' => $health, 'minutes' => $minutes, 'backfills' => $backfills, 'admin' => $adminCfg, 'groups' => $cfgGroups, 'races' => $cfgGroups]);
    exit;
}

// --- 5e. Airtribune roster (read-only) ---
// Rows accumulated from the participants endpoint, keyed by race. Optional
// ?race=6994 (or ?races=6994,6995) filter; no param = every race stored.
if (isset($_GET['airtribune_roster'])) {
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    $pilots = [];
    $wantRaces = [];
    $rawRaces = trim((string)($_GET['race'] ?? ($_GET['races'] ?? '')));
    if ($rawRaces !== '') {
        foreach (explode(',', $rawRaces) as $v) {
            $g = is_numeric(trim($v)) ? (int)trim($v) : 0;
            if ($g >= 1 && $g <= 99999999 && !in_array($g, $wantRaces, true)) $wantRaces[] = $g;
            if (count($wantRaces) >= 20) break;
        }
    }
    $raceClause = $wantRaces ? ' WHERE race_id IN (' . implode(',', $wantRaces) . ')' : '';
    $at = open_at_db3($dbFile);
    if ($at) {
        try {
            if (at_has_table_3($at, 'airtribune_roster')) {
                $res = $at->query('SELECT race_id, contest_number, participant_id, name, serial, imei, device_type, civl_id FROM airtribune_roster' . $raceClause);
                if ($res) {
                    while ($r = $res->fetchArray(SQLITE3_ASSOC)) {
                        $raceId = (int)($r['race_id'] ?? 0);
                        $cn = (int)($r['contest_number'] ?? 0);
                        if ($raceId <= 0 || $cn <= 0) continue;
                        $pilots[] = [
                            'address' => 'air' . $raceId . '_' . $cn . 'X',
                            'name' => trim((string)($r['name'] ?? '')),
                            'race_id' => $raceId,
                            'group' => $raceId,
                            'contest_number' => $cn,
                            'participant_id' => (int)($r['participant_id'] ?? 0),
                            'serial' => trim((string)($r['serial'] ?? '')),
                            'imei' => trim((string)($r['imei'] ?? '')),
                            'device_type' => trim((string)($r['device_type'] ?? '')),
                            'civl_id' => trim((string)($r['civl_id'] ?? '')),
                            'type' => 7,
                        ];
                    }
                }
            }
        } catch (Throwable $e) {}
        $at->close();
    }
    echo json_encode(['ok' => true, 'pilots' => $pilots, 'races' => $wantRaces, 'groups' => $wantRaces]);
    exit;
}

/** Open-Meteo WMO weather code -> plain description (OWM-shaped weather[0].description). */
function wx_om_weather_text($code): string {
    $t = [
        0 => 'clear sky', 1 => 'mainly clear', 2 => 'partly cloudy', 3 => 'overcast',
        45 => 'fog', 48 => 'fog',
        51 => 'light drizzle', 53 => 'drizzle', 55 => 'dense drizzle',
        56 => 'freezing drizzle', 57 => 'freezing drizzle',
        61 => 'light rain', 63 => 'rain', 65 => 'heavy rain',
        66 => 'freezing rain', 67 => 'freezing rain',
        71 => 'light snow', 73 => 'snow', 75 => 'heavy snow', 77 => 'snow grains',
        80 => 'light rain showers', 81 => 'rain showers', 82 => 'violent rain showers',
        85 => 'light snow showers', 86 => 'snow showers',
        95 => 'thunderstorm', 96 => 'thunderstorm with hail', 99 => 'thunderstorm with hail',
    ];
    return $t[(int)$code] ?? '';
}

/** One Open-Meteo fetch reshaped into OWM-shaped current + forecast bodies.
 *  Returns ['cur' => json, 'fc' => json] or null when upstream fails. The
 *  client contract (wxcur/wxfc cache files) is unchanged; the TLS/key-free
 *  Open-Meteo call replaces the OWM point calls (cloud tiles still use OWM). */
function wx_om_reshaped(string $rLat, string $rLon): ?array {
    $curVars = 'temperature_2m,relative_humidity_2m,dew_point_2m,weather_code,cloud_cover,pressure_msl,surface_pressure,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m';
    $hourVars = $curVars . ',precipitation_probability';
    $url = 'https://api.open-meteo.com/v1/forecast?latitude=' . $rLat . '&longitude=' . $rLon
        . '&current=' . $curVars . '&hourly=' . $hourVars
        . '&forecast_days=2&wind_speed_unit=ms&timezone=UTC';
    $body = null;
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($code === 200 && is_string($resp)) $body = $resp;
    } else {
        $ctx = stream_context_create(['http' => ['timeout' => 15, 'ignore_errors' => true], 'ssl' => ['verify_peer' => true]]);
        $raw = @file_get_contents($url, false, $ctx);
        $ok = false;
        foreach (($http_response_header ?? []) as $h) {
            if (preg_match('#^HTTP/\S+ 200\b#', (string)$h)) { $ok = true; break; }
        }
        if ($ok && is_string($raw)) $body = $raw;
    }
    if ($body === null) return null;
    $om = json_decode($body, true);
    if (!is_array($om) || !isset($om['current']) || !isset($om['hourly']['time'])) return null;
    $num = static fn($v) => is_numeric($v) ? (float)$v : null;
    $epoch = static function ($iso): int {
        try { return (new DateTimeImmutable((string)$iso, new DateTimeZone('UTC')))->getTimestamp(); }
        catch (Throwable $e) { return 0; }
    };
    $cur = $om['current'];
    $curOut = [
        'weather' => [['description' => wx_om_weather_text($cur['weather_code'] ?? -1)]],
        'main' => [
            'temp' => $num($cur['temperature_2m'] ?? null),
            'humidity' => $num($cur['relative_humidity_2m'] ?? null),
            'dew_point' => $num($cur['dew_point_2m'] ?? null),
            'pressure' => $num($cur['pressure_msl'] ?? $cur['surface_pressure'] ?? null),
        ],
        'wind' => [
            'speed' => $num($cur['wind_speed_10m'] ?? null),
            'deg' => $num($cur['wind_direction_10m'] ?? null),
            'gust' => $num($cur['wind_gusts_10m'] ?? null),
        ],
        'clouds' => ['all' => $num($cur['cloud_cover'] ?? null)],
        'dt' => $epoch($cur['time'] ?? ''),
    ];
    $rain1h = $num($cur['precipitation'] ?? null);
    if ($rain1h !== null && $rain1h > 0) $curOut['rain'] = ['1h' => $rain1h];
    $now = time();
    $list = [];
    foreach ($om['hourly']['time'] as $i => $iso) {
        if (count($list) >= 8) break;
        $ts = $epoch($iso);
        if ($ts <= $now) continue; // next hourly slots (the chip shows the next 6)
        $entry = [
            'dt' => $ts,
            'main' => [
                'temp' => $num($om['hourly']['temperature_2m'][$i] ?? null),
                'humidity' => $num($om['hourly']['relative_humidity_2m'][$i] ?? null),
                'dew_point' => $num($om['hourly']['dew_point_2m'][$i] ?? null),
            ],
            'wind' => [
                'speed' => $num($om['hourly']['wind_speed_10m'][$i] ?? null),
                'deg' => $num($om['hourly']['wind_direction_10m'][$i] ?? null),
                'gust' => $num($om['hourly']['wind_gusts_10m'][$i] ?? null),
            ],
            'clouds' => ['all' => $num($om['hourly']['cloud_cover'][$i] ?? null)],
        ];
        $pop = $num($om['hourly']['precipitation_probability'][$i] ?? null);
        if ($pop !== null) $entry['pop'] = $pop / 100;
        $list[] = $entry;
    }
    $curJson = json_encode($curOut);
    $fcJson = json_encode(['list' => $list]);
    if ($curJson === false || $fcJson === false) return null;
    return ['cur' => $curJson, 'fc' => $fcJson];
}

/** Serve one reshaped point-weather body from the shared on-disk cache,
 *  refreshing both bodies with a single Open-Meteo fetch when stale. */
function wx_om_serve(string $rLat, string $rLon, string $which, int $ttl): void {
    $cacheDir = __DIR__ . '/cache/wx';
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
    $files = [
        'cur' => $cacheDir . '/cur_' . $rLat . '_' . $rLon . '.json',
        'fc' => $cacheDir . '/fc_' . $rLat . '_' . $rLon . '.json',
    ];
    $file = $files[$which];
    if (is_file($file) && (time() - filemtime($file)) < $ttl) {
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=' . $ttl);
        readfile($file);
        return;
    }
    $both = wx_om_reshaped($rLat, $rLon);
    if ($both !== null) {
        foreach ($both as $k => $body) {
            $tmp = $files[$k] . '.' . getmypid() . '.tmp';
            if (@file_put_contents($tmp, $body) !== false) @rename($tmp, $files[$k]);
        }
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=' . $ttl);
        echo $both[$which];
        return;
    }
    if (is_file($file)) { // stale beats blank while upstream is down
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=' . $ttl);
        readfile($file);
        return;
    }
    http_response_code(502);
    header('Content-Type: application/json');
    echo '{"error":"weather unavailable"}';
}

// --- 5b2. Point weather via Open-Meteo, reshaped to the OWM shape (shared cache) ---
if (isset($_GET['wxcur']) || isset($_GET['wxfc'])) {
    $latRaw = $_GET['lat'] ?? '';
    $lonRaw = $_GET['lon'] ?? '';
    if (!is_numeric($latRaw) || !is_numeric($lonRaw)) {
        http_response_code(400);
        header('Content-Type: application/json');
        echo '{"error":"bad coords"}';
        exit;
    }
    $lat = (float)$latRaw;
    $lon = (float)$lonRaw;
    if ($lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) {
        http_response_code(400);
        header('Content-Type: application/json');
        echo '{"error":"bad coords"}';
        exit;
    }
    // No API key needed (free non-commercial tier); attribution in the panel.
    $rLat = number_format(round($lat, 2), 2, '.', '');
    $rLon = number_format(round($lon, 2), 2, '.', '');
    if (isset($_GET['wxcur'])) {
        wx_om_serve($rLat, $rLon, 'cur', 600);
    } else {
        wx_om_serve($rLat, $rLon, 'fc', 1800);
    }
    exit;
}

// --- 5b3. Wind-flow grid (Open-Meteo multi-point, shared cache) ---
// Returns u/v (m/s, east/north components) on a regular lat/lon grid over
// the requested bbox (row-major, north to south). One batched Open-Meteo
// call per rounded-bbox bucket, cached 1h; stale beats blank on failure.
if (isset($_GET['windgrid'])) {
    $p = static fn($k) => isset($_GET[$k]) && is_numeric($_GET[$k]) ? (float)$_GET[$k] : null;
    $gn = $p('north'); $gs = $p('south'); $ge = $p('east'); $gw = $p('west');
    if ($gn === null || $gs === null || $ge === null || $gw === null
        || $gn <= $gs || $ge <= $gw || $gn > 90 || $gs < -90 || $ge > 180 || $gw < -180
        || ($gn - $gs) > 2 || ($ge - $gw) > 2) {
        http_response_code(400);
        header('Content-Type: application/json');
        echo '{"error":"bad bounds"}';
        exit;
    }
    $lat0 = 0.02;
    $w = floor($gw / $lat0) * $lat0;
    $s = floor($gs / $lat0) * $lat0;
    $e = ceil($ge / $lat0) * $lat0;
    $n = ceil($gn / $lat0) * $lat0;
    $spanLon = $e - $w;
    $spanLat = $n - $s;
    $nx = (int)min(21, max(5, ceil($spanLon / 0.025) + 1));
    $ny = (int)min(15, max(5, ceil($spanLat / 0.025) + 1));
    $fmt = static fn($v) => number_format(round($v, 4), 4, '.', '');
    $cacheDir = __DIR__ . '/cache/wx';
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
    $cacheFile = $cacheDir . '/wg_' . $fmt($w) . '_' . $fmt($s) . '_' . $fmt($e) . '_' . $fmt($n) . '.json';
    $serveWg = function () use ($cacheFile): void {
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=3600');
        readfile($cacheFile);
    };
    if (is_file($cacheFile) && (time() - filemtime($cacheFile)) < 3600) {
        $serveWg();
        exit;
    }
    $lats = [];
    $lons = [];
    for ($r = 0; $r < $ny; $r++) {
        $lat = $n - $r * ($spanLat / ($ny - 1));
        for ($c = 0; $c < $nx; $c++) {
            $lats[] = $fmt($lat);
            $lons[] = $fmt($w + $c * ($spanLon / ($nx - 1)));
        }
    }
    $wgUrl = 'https://api.open-meteo.com/v1/forecast?latitude=' . implode(',', $lats)
        . '&longitude=' . implode(',', $lons)
        . '&current=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timezone=UTC';
    $wgBody = null;
    if (function_exists('curl_init')) {
        $ch = curl_init($wgUrl);
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($code === 200 && is_string($resp)) $wgBody = $resp;
    } else {
        $ctx = stream_context_create(['http' => ['timeout' => 15, 'ignore_errors' => true], 'ssl' => ['verify_peer' => true]]);
        $raw = @file_get_contents($wgUrl, false, $ctx);
        $ok = false;
        foreach (($http_response_header ?? []) as $h) {
            if (preg_match('#^HTTP/\S+ 200\b#', (string)$h)) { $ok = true; break; }
        }
        if ($ok && is_string($raw)) $wgBody = $raw;
    }
    $wgJson = null;
    if ($wgBody !== null) {
        $om = json_decode($wgBody, true);
        if (is_array($om) && isset($om['current'])) $om = [$om]; // single-location shape guard
        if (is_array($om) && count($om) === $nx * $ny) {
            $us = [];
            $vs = [];
            foreach ($om as $loc) {
                $spd = $loc['current']['wind_speed_10m'] ?? null;
                $dir = $loc['current']['wind_direction_10m'] ?? null;
                if (is_numeric($spd) && is_numeric($dir)) {
                    $rad = deg2rad((float)$dir);
                    $us[] = round(-(float)$spd * sin($rad), 2); // FROM-direction -> eastward component
                    $vs[] = round(-(float)$spd * cos($rad), 2); // -> northward component
                } else {
                    $us[] = 0.0;
                    $vs[] = 0.0;
                }
            }
            $wgJson = json_encode([
                'west' => round($w, 4), 'north' => round($n, 4),
                'stepX' => round($spanLon / ($nx - 1), 6), 'stepY' => round($spanLat / ($ny - 1), 6),
                'nx' => $nx, 'ny' => $ny, 'u' => $us, 'v' => $vs, 'generated_at' => time(),
            ]);
        }
    }
    if ($wgJson !== null) {
        $tmp = $cacheFile . '.' . getmypid() . '.tmp';
        if (@file_put_contents($tmp, $wgJson) !== false) @rename($tmp, $cacheFile);
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=3600');
        echo $wgJson;
        exit;
    }
    if (is_file($cacheFile)) { // stale beats blank while upstream is down
        $serveWg();
        exit;
    }
    http_response_code(502);
    header('Content-Type: application/json');
    echo '{"error":"weather unavailable"}';
    exit;
}

// --- 5b4. Skew-T whole-day sounding (Open-Meteo pressure levels, shared cache) ---
// One upstream request per rounded spot/day/model serves every client; the
// trimmed payload is the forecast Skew-T panel's day (levels x hours).
if (isset($_GET['skewt'])) {
    $latRaw = $_GET['lat'] ?? '';
    $lonRaw = $_GET['lon'] ?? '';
    $model = (string)($_GET['model'] ?? 'best_match');
    $date = (string)($_GET['date'] ?? '');
    $tzRaw = $_GET['tz'] ?? '0';
    $bad = static function (): void {
        http_response_code(400);
        header('Content-Type: application/json');
        echo '{"error":"bad skewt params"}';
        exit;
    };
    if (!is_numeric($latRaw) || !is_numeric($lonRaw)) $bad();
    $lat = (float)$latRaw;
    $lon = (float)$lonRaw;
    if ($lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) $bad();
    if (!in_array($model, ['best_match', 'gfs_seamless', 'ecmwf_ifs025'], true)) $bad();
    $dt = DateTimeImmutable::createFromFormat('!Y-m-d', $date, new DateTimeZone('UTC'));
    if ($dt === false || $dt->format('Y-m-d') !== $date) $bad();
    if (!is_numeric($tzRaw)) $bad();
    $tz = (int)$tzRaw;
    if ($tz < -720 || $tz > 840) $bad();
    $rLat = number_format(round($lat, 2), 2, '.', '');
    $rLon = number_format(round($lon, 2), 2, '.', '');
    if ($rLat === '-0.00') $rLat = '0.00';
    if ($rLon === '-0.00') $rLon = '0.00';
    // Local day window in UTC (tz = minutes east of UTC).
    $dayStart = $dt->getTimestamp() - $tz * 60;
    $cacheDir = __DIR__ . '/cache/wx';
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
    $cacheFile = $cacheDir . '/skt_' . $rLat . '_' . $rLon . '_' . $model . '_' . $date . '.json';
    $serveSkt = function () use ($cacheFile): void {
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=3600');
        readfile($cacheFile);
    };
    if (is_file($cacheFile) && (time() - filemtime($cacheFile)) < 3600) {
        $serveSkt();
        exit;
    }
    $levels = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200];
    $vars = ['temperature_2m', 'dew_point_2m', 'wind_speed_10m', 'wind_direction_10m'];
    foreach ($levels as $p) {
        $vars[] = 'temperature_' . $p . 'hPa';
        $vars[] = 'relative_humidity_' . $p . 'hPa';
        $vars[] = 'geopotential_height_' . $p . 'hPa';
        $vars[] = 'wind_speed_' . $p . 'hPa';
        $vars[] = 'wind_direction_' . $p . 'hPa';
    }
    $host = ($dayStart < time() - 80 * 86400)
        ? 'historical-forecast-api.open-meteo.com'
        : 'api.open-meteo.com';
    $fmtHour = static fn(int $epoch): string => gmdate('Y-m-d\TH:i', $epoch);
    $sktUrl = 'https://' . $host . '/v1/forecast?latitude=' . $rLat . '&longitude=' . $rLon
        . '&hourly=' . implode(',', $vars) . '&models=' . $model
        . '&wind_speed_unit=ms&timezone=GMT'
        . '&start_hour=' . $fmtHour($dayStart) . '&end_hour=' . $fmtHour($dayStart + 23 * 3600);
    $sktBody = null;
    if (function_exists('curl_init')) {
        $ch = curl_init($sktUrl);
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15]);
        $resp = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($code === 200 && is_string($resp)) $sktBody = $resp;
    } else {
        $ctx = stream_context_create(['http' => ['timeout' => 15, 'ignore_errors' => true], 'ssl' => ['verify_peer' => true]]);
        $raw = @file_get_contents($sktUrl, false, $ctx);
        $ok = false;
        foreach (($http_response_header ?? []) as $h) {
            if (preg_match('#^HTTP/\S+ 200\b#', (string)$h)) { $ok = true; break; }
        }
        if ($ok && is_string($raw)) $sktBody = $raw;
    }
    $sktJson = null;
    if ($sktBody !== null) {
        $om = json_decode($sktBody, true);
        if (is_array($om) && isset($om['hourly']['time']) && is_array($om['hourly']['time'])) {
            $H = $om['hourly'];
            $numArr = static function ($arr) use ($H): array {
                $out = [];
                foreach (($H['time'] ?? []) as $i => $iso) {
                    $v = is_array($arr) ? ($arr[$i] ?? null) : null;
                    $out[] = is_numeric($v) ? (float)$v : null;
                }
                return $out;
            };
            $times = [];
            foreach ($H['time'] as $iso) {
                try { $times[] = (new DateTimeImmutable((string)$iso, new DateTimeZone('UTC')))->getTimestamp(); }
                catch (Throwable $e) { $times[] = 0; }
            }
            $lvOut = [];
            foreach ($levels as $p) {
                $lvOut[] = [
                    'p' => $p,
                    't' => $numArr($H['temperature_' . $p . 'hPa'] ?? null),
                    'rh' => $numArr($H['relative_humidity_' . $p . 'hPa'] ?? null),
                    'z' => $numArr($H['geopotential_height_' . $p . 'hPa'] ?? null),
                    'ws' => $numArr($H['wind_speed_' . $p . 'hPa'] ?? null),
                    'wd' => $numArr($H['wind_direction_' . $p . 'hPa'] ?? null),
                ];
            }
            $sktJson = json_encode([
                'lat' => (float)$rLat,
                'lon' => (float)$rLon,
                'elevation' => is_numeric($om['elevation'] ?? null) ? (float)$om['elevation'] : null,
                'model' => $model,
                'generated_at' => time(),
                'times' => $times,
                'surface' => [
                    't2' => $numArr($H['temperature_2m'] ?? null),
                    'd2' => $numArr($H['dew_point_2m'] ?? null),
                    'ws10' => $numArr($H['wind_speed_10m'] ?? null),
                    'wd10' => $numArr($H['wind_direction_10m'] ?? null),
                ],
                'levels' => $lvOut,
            ]);
            if ($sktJson === false) $sktJson = null;
        }
    }
    if ($sktJson !== null) {
        $tmp = $cacheFile . '.' . getmypid() . '.tmp';
        if (@file_put_contents($tmp, $sktJson) !== false) @rename($tmp, $cacheFile);
        header('Content-Type: application/json');
        header('Cache-Control: public, max-age=3600');
        echo $sktJson;
        exit;
    }
    if (is_file($cacheFile)) { // stale beats blank while upstream is down
        $serveSkt();
        exit;
    }
    http_response_code(502);
    header('Content-Type: application/json');
    echo '{"error":"sounding unavailable"}';
    exit;
}

// --- 5c. OpenWeatherMap cloud tile proxy (shared cache, key server-side) ---
// The OWM key lives only in conf.php/env (OGN_OWM_API_KEY). Tiles are cached
// on disk for 10 minutes so one upstream fetch serves every client; the key's
// request quota (1k/day class) is spent on unique tiles only, not per user.
if (isset($_GET['cloudtile'])) {
    $parts = explode('/', (string)$_GET['cloudtile']);
    $z = isset($parts[0]) && is_numeric($parts[0]) ? (int)$parts[0] : -1;
    $x = isset($parts[1]) && is_numeric($parts[1]) ? (int)$parts[1] : -1;
    $y = isset($parts[2]) && is_numeric($parts[2]) ? (int)$parts[2] : -1;
    $maxCoord = ($z >= 0 && $z <= 9) ? (1 << $z) : 0;
    if ($z < 0 || $z > 9 || $x < 0 || $x >= $maxCoord || $y < 0 || $y >= $maxCoord) {
        http_response_code(400);
        header('Content-Type: text/plain');
        echo 'bad tile coords';
        exit;
    }
    $cacheDir = __DIR__ . '/cache/clouds';
    if (!is_dir($cacheDir)) @mkdir($cacheDir, 0775, true);
    $cacheFile = $cacheDir . '/' . $z . '_' . $x . '_' . $y . '.png';
    $serveTile = function (string $file): void {
        header('Content-Type: image/png');
        header('Cache-Control: public, max-age=600');
        readfile($file);
    };
    if (is_file($cacheFile) && (time() - filemtime($cacheFile)) < 600) {
        $serveTile($cacheFile);
        exit;
    }
    $tileData = null;
    $apiKey = ogn_owm_api_key();
    if ($apiKey !== '') {
        $url = 'https://tile.openweathermap.org/map/clouds_new/' . $z . '/' . $x . '/' . $y . '.png?appid=' . urlencode($apiKey);
        $body = null;
        if (function_exists('curl_init')) {
            $ch = curl_init($url);
            curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 10]);
            $resp = curl_exec($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            if ($code === 200 && is_string($resp)) $body = $resp;
        } else {
            $ctx = stream_context_create(['http' => ['timeout' => 10, 'ignore_errors' => true], 'ssl' => ['verify_peer' => true]]);
            $raw = @file_get_contents($url, false, $ctx);
            $ok = false;
            foreach (($http_response_header ?? []) as $h) {
                if (preg_match('#^HTTP/\S+ 200\b#', (string)$h)) { $ok = true; break; }
            }
            if ($ok && is_string($raw)) $body = $raw;
        }
        if (is_string($body) && strlen($body) > 100 && strncmp($body, "\x89PNG", 4) === 0) $tileData = $body;
    }
    if ($tileData !== null) {
        $tmp = $cacheFile . '.' . getmypid() . '.tmp';
        if (@file_put_contents($tmp, $tileData) !== false) @rename($tmp, $cacheFile);
        $serveTile($cacheFile);
    } elseif (is_file($cacheFile)) {
        $serveTile($cacheFile); // stale tile beats a blank while upstream is down
    } else {
        http_response_code(502);
        header('Content-Type: text/plain');
        echo 'cloud tile unavailable';
    }
    exit;
}

// --- Share shortlinks (separate DB, 24h TTL) ---
if (isset($_GET['share_get'])) {
    header('Cache-Control: no-store');
    $id = share_normalize_id((string)$_GET['share_get']);
    if ($id === '') { http_response_code(400); echo json_encode(['error' => 'invalid_id']); exit; }
    try {
        $pdo = open_share_db($dbFile);
        $now = time();
        share_prune($pdo, $now);
        $stmt = $pdo->prepare('SELECT id, payload_json, expires_at FROM share_links WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) { http_response_code(404); echo json_encode(['error' => 'not_found']); exit; }
        if ((int)$row['expires_at'] <= $now) {
            $del = $pdo->prepare('DELETE FROM share_links WHERE id = :id');
            $del->execute([':id' => $id]);
            http_response_code(410); echo json_encode(['error' => 'expired']); exit;
        }
        $payload = json_decode((string)$row['payload_json'], true);
        if (!is_array($payload)) { http_response_code(500); echo json_encode(['error' => 'invalid_payload']); exit; }
        echo json_encode(['ok' => true, 'id' => (string)$row['id'], 'expires_at' => (int)$row['expires_at'], 'state' => $payload], JSON_UNESCAPED_SLASHES);
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode(['error' => 'share_lookup_failed']);
    }
    exit;
}

if (isset($_GET['share_put'])) {
    header('Cache-Control: no-store');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        http_response_code(405);
        echo json_encode(['error' => 'method_not_allowed']);
        exit;
    }
    $raw = file_get_contents('php://input');
    if (!is_string($raw) || $raw === '' || strlen($raw) > 262144) {
        http_response_code(400);
        echo json_encode(['error' => 'invalid_body']);
        exit;
    }
    $body = json_decode($raw, true);
    if (!is_array($body)) { http_response_code(400); echo json_encode(['error' => 'invalid_json']); exit; }
    $state = $body['state'] ?? ($body['payload'] ?? null);
    if (!is_array($state)) { http_response_code(400); echo json_encode(['error' => 'invalid_state']); exit; }
    // Only allow the expected share-state shape/keys.
    $allowed = ['v','lat','lon','zoom','addr','view','replay','cine','layers','track','comp','radio','settings','groups'];
    $clean = [];
    foreach ($allowed as $k) {
        if (array_key_exists($k, $state)) $clean[$k] = $state[$k];
    }
    // Groups travel only in short links: deep-validate before storing so a
    // crafted payload cannot smuggle arbitrary shapes into recipients' apps.
    if (array_key_exists('groups', $state)) {
        $rawGroups = $state['groups'];
        $invalidGroups = !is_array($rawGroups) || count($rawGroups) > 100; // matches JS MAX_GROUPS
        $cleanGroups = [];
        if (!$invalidGroups) {
            foreach ($rawGroups as $g) {
                if (!is_array($g) || !isset($g['name']) || !is_string($g['name'])) { $invalidGroups = true; break; }
                // Mirror JS cleanGroupName(): strip control chars, collapse
                // whitespace, trim, then enforce the 40-character cap.
                $gName = preg_replace('/[\x{0000}-\x{001F}\x{007F}-\x{009F}]+/u', ' ', $g['name']);
                if (!is_string($gName)) { $invalidGroups = true; break; }
                $gName = preg_replace('/\s+/u', ' ', $gName);
                if (!is_string($gName)) { $invalidGroups = true; break; }
                $gName = trim($gName);
                $gNameLen = function_exists('mb_strlen') ? mb_strlen($gName) : strlen($gName);
                if ($gNameLen < 1 || $gNameLen > 40) { $invalidGroups = true; break; }
                $gColor = null;
                if (array_key_exists('color', $g) && $g['color'] !== null) {
                    if (!is_string($g['color']) || !preg_match('/^#[0-9a-f]{6}$/i', $g['color'])) { $invalidGroups = true; break; }
                    $gColor = strtolower($g['color']);
                }
                if (array_key_exists('notify', $g) && !is_bool($g['notify'])) { $invalidGroups = true; break; }
                $gMembers = $g['members'] ?? null;
                if (!is_array($gMembers) || count($gMembers) > 5000) { $invalidGroups = true; break; } // matches JS MAX_MEMBERS_PER_GROUP
                $seenMembers = [];
                $cleanMembers = [];
                foreach ($gMembers as $m) {
                    if (!is_string($m)) { $invalidGroups = true; break 2; }
                    $m = strtolower(trim($m));
                    if ($m === '' || strlen($m) > 64 || preg_match('/[\s,"]/', $m)) { $invalidGroups = true; break 2; }
                    // Mirror JS canonicalAddress(): OGN relay aliases collapse
                    // to the 6-hex device id; everything else stays whole.
                    if (!preg_match('/^[0-9a-f]+$/', $m) && preg_match('/^[a-z]{2,5}([0-9a-f]{6})$/', $m, $mm)) $m = $mm[1];
                    if (!isset($seenMembers[$m])) { $seenMembers[$m] = true; $cleanMembers[] = $m; }
                }
                $cleanGroups[] = [
                    'name' => $gName,
                    'color' => $gColor,
                    'notify' => !empty($g['notify']),
                    'members' => $cleanMembers,
                ];
            }
        }
        if ($invalidGroups) { http_response_code(400); echo json_encode(['error' => 'invalid_groups']); exit; }
        $clean['groups'] = $cleanGroups;
    }
    if (empty($clean)) { http_response_code(400); echo json_encode(['error' => 'empty_state']); exit; }
    $clean['v'] = 1;
    $payloadJson = json_encode($clean, JSON_UNESCAPED_SLASHES);
    if (!is_string($payloadJson) || strlen($payloadJson) > 262144) {
        http_response_code(400); echo json_encode(['error' => 'state_too_large']); exit;
    }
    $requested = isset($body['id']) ? (string)$body['id'] : '';
    try {
        $pdo = open_share_db($dbFile);
        $now = time();
        share_prune($pdo, $now);
        $expires = $now + 2592000; // 30 days
        $id = '';
        if (trim($requested) !== '') {
            $id = share_pick_available_id($pdo, $requested, $now);
            if ($id === '') { http_response_code(400); echo json_encode(['error' => 'invalid_id']); exit; }
        } else {
            for ($i = 0; $i < 20; $i++) {
                $candidate = share_random_id(6);
                $stmt = $pdo->prepare('SELECT expires_at FROM share_links WHERE id = :id LIMIT 1');
                $stmt->execute([':id' => $candidate]);
                $row = $stmt->fetch(PDO::FETCH_ASSOC);
                if (!$row || (int)$row['expires_at'] <= $now) { $id = $candidate; break; }
            }
            if ($id === '') { http_response_code(500); echo json_encode(['error' => 'id_alloc_failed']); exit; }
        }
        $stmt = $pdo->prepare('INSERT OR REPLACE INTO share_links (id, payload_json, created_at, expires_at) VALUES (:id, :payload, :created, :expires)');
        $stmt->execute([
            ':id' => $id,
            ':payload' => $payloadJson,
            ':created' => $now,
            ':expires' => $expires,
        ]);
        echo json_encode(['ok' => true, 'id' => $id, 'expires_at' => $expires, 'hash' => '#c=' . $id], JSON_UNESCAPED_SLASHES);
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode(['error' => 'share_put_failed']);
    }
    exit;
}

// --- 6. Live Viewport Endpoint ---
$binaryLive = isset($_GET['live_bin']) && $_GET['live_bin'] === '1';
if (!$binaryLive && (!isset($_GET['live']) || $_GET['live'] !== '1')) {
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
// Record this poller before the cache lookup so cache-hit polls count too.
recordClientHeartbeat($cacheDir);

$window = filter_input(INPUT_GET, 'window', FILTER_VALIDATE_INT);
if ($window === false || $window === null) $window = 900;
$window = max(60, min(86400, $window));

$includeMeta = (!isset($_GET['meta']) || $_GET['meta'] !== '0');

// Optional roster/group member IDs to include independent of the viewport
// bbox (so live group members stay visible while the map is panned away).
// Same ID regex as info=1; bounded to keep the query and cache key sane.
$extraIds = [];
$rawExtraIds = isset($_GET['ids']) ? (is_array($_GET['ids']) ? implode(',', $_GET['ids']) : (string)$_GET['ids']) : '';
if ($rawExtraIds !== '') {
    foreach (explode(',', $rawExtraIds) as $part) {
        $eid = strtolower(trim($part));
        if ($eid === '' || !preg_match('/^[a-z0-9_-]{1,20}$/', $eid)) continue;
        if (!isset($extraIds[$eid])) $extraIds[$eid] = true;
        if (count($extraIds) >= 200) break;
    }
    $extraIds = array_keys($extraIds);
    sort($extraIds);
}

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
    // Below the client's 3 s poll interval so a poll normally sees fresh data
    // collected since the last flush (a live query is ~50 ms server-side).
    $liveTtl = 4;
}
// Roster/group members should track live updates even when the map spans a
// wide area (whose viewport cache would otherwise stick for 15-30 s).
if ($extraIds && $liveTtl > 5) $liveTtl = 5;

$noCache = isset($_GET['nc']) && $_GET['nc'] !== '';
// Live payloads are short-lived and their `updated`/`server_time` fields are
// what the client's feed-health banner reads. Browser HTTP caching would stack
// another TTL of staleness on top of the server-side disk cache, making a
// healthy collector look paused; the disk cache below still absorbs load.
header('Cache-Control: no-store');

if (!is_file($dbFile)) {
    $empty = [
        'server_time'     => time(),
        'updated'         => 0,
        'names_updated'   => 0,
        'packets'         => [],
        'telemetry'       => [],
        'station_weather' => new stdClass(),
        'names'           => new stdClass(),
        'ddb'             => new stdClass(),
        'station_stats'   => new stdClass(),
        'alerts_24h'      => [],
    ];
    if ($binaryLive) {
        header('Content-Type: application/octet-stream');
        echo encode_live_transport($empty);
    } else {
        echo json_encode($empty);
    }
    exit;
}

try {
    $pdo = open_db($dbFile);
    $fmPdo = open_fm_db($dbFile);
    $atPdo = open_at_db($dbFile);
    $now = time();
    $cutoff = $now - $window;
    $cutoff24 = $now - 86400;
    $wxCutoff = $now - max($window, 1800);

    // The name version invalidates cached payloads only when names actually change.
    $metaRows = $pdo->query('SELECT key, value FROM meta WHERE key IN ("updated", "names_updated")')->fetchAll(PDO::FETCH_KEY_PAIR);
    $updated = (int)($metaRows['updated'] ?? 0);
    $namesUpdated = (int)($metaRows['names_updated'] ?? 0);

    // Flymaster rows change without touching meta.updated, so include their
    // newest timestamp in the cache key to avoid serving a stale live payload.
    $fmCfg = flymasterConfig($pdo);
    $fmStamp = 0;
    try {
        if ($fmCfg['enabled'] && fm_has_table_pdo($fmPdo, 'flymaster_positions')) {
            $fmStamp = (int)$fmPdo->query('SELECT COALESCE(MAX(ts_ms), 0) FROM flymaster_positions')->fetchColumn();
        }
    } catch (Throwable $e) {}
    // Same for Airtribune (own DB; 15 min event window because the upstream
    // feed itself trails ~200 s, so a 300 s window would blink pilots out).
    $atCfg = airtribuneConfig($pdo);
    $atStamp = 0;
    try {
        if ($atCfg['enabled'] && at_has_table_pdo($atPdo, 'airtribune_positions')) {
            $atStamp = (int)$atPdo->query('SELECT COALESCE(MAX(ts_ms), 0) FROM airtribune_positions')->fetchColumn();
        }
    } catch (Throwable $e) {}
    // v2: packets sharing a device hex are collapsed to one representative.
    // v5 adds the device hex to every packet so meta-free polls can group
    // aliases too, without requiring a manual cache purge.
    // v6 adds per-packet `received` (receipt seconds for display-age only;
    // event `timestamp` is unchanged for scoring/extrapolation).
    // Bucket the feeder stamps to the TTL window: exact MAX(ts_ms) changes
    // every daemon tick (~1 s), which defeated the 4 s cache entirely and
    // made nearly every 3 s client poll a full query+merge+encode. Bucketed
    // to $liveTtl seconds, polls inside a bucket share one cached payload.
    $fmBucket = intdiv((int)$fmStamp, max(1, $liveTtl) * 1000);
    $atBucket = intdiv((int)$atStamp, max(1, $liveTtl) * 1000);
    $extraKey = $extraIds ? substr(md5(implode(',', $extraIds)), 0, 12) : '0';
    $cacheKey = 'live7_' . md5(sprintf('%.1f_%.1f_%.1f_%.1f_%d_%d_%d_%d_%d_at%d_x%s', $south, $north, $w, $e, $fullWorld ? 1 : 0, $window, $includeMeta ? 1 : 0, $namesUpdated, $fmBucket, $atBucket, $extraKey)) . ($binaryLive ? '_bin' : '');
    if (!$noCache && ($cached = cache_get($cacheDir, $cacheKey, $liveTtl)) !== null) {
        // Keep the collector clock honest on cache hits: a cached payload can be
        // up to $liveTtl old, which used to age the banner by another full TTL.
        echo patch_cached_live_timestamps($cached, $now, $updated);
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

    // Merge recent Flymaster positions written by tools/flymaster-daemon.php.
    // They are emitted as ordinary APRS-shaped packets so the client needs no
    // changes; the daemon is the only place that talks to the Flymaster socket.
    // Event-age window is 900 s (not 300 s): play_delay groups deliver frames
    // 240 s behind wall clock, and a daemon falling behind the live edge
    // (lag > ~60 s over play_delay) must not blink the whole fleet out of
    // live — same rationale as Airtribune's 900 s window above. Receipt ages
    // (recv_ms) still tick honestly for display.
    $fmWindowSec = 900;
    try {
        if ($fmStamp > ($now - $fmWindowSec) * 1000 && fm_has_table_pdo($fmPdo, 'flymaster_positions')) {
            $fmCols = $fmPdo->query('PRAGMA table_info(flymaster_positions)')->fetchAll(PDO::FETCH_COLUMN, 1);
            $statusExpr = in_array('status', $fmCols, true) ? 'status' : 'NULL AS status';
            $recvExpr = in_array('recv_ms', $fmCols, true) ? 'recv_ms' : 'NULL AS recv_ms';
            $fmGroups = array_values(array_filter(array_map('intval', $fmCfg['groups'] ?? []), static fn($g) => $g > 0));
            if (!$fmGroups && (int)($fmCfg['group'] ?? 0) > 0) $fmGroups = [(int)$fmCfg['group']];
            $fmPlaceholders = implode(',', array_map(static fn($i) => ':gid' . $i, array_keys($fmGroups)));
            $fmLimit = count($fmGroups) > 1 ? 400 : 200;
            $fmSt = $fmPdo->prepare("SELECT address,name,lat,lon,alt,agl,speed,bearing,vario,$statusExpr,ts_ms,$recvExpr FROM flymaster_positions WHERE ts_ms >= :cut AND group_id IN ($fmPlaceholders) ORDER BY ts_ms DESC LIMIT $fmLimit");
            $fmSt->bindValue(':cut', ($now - $fmWindowSec) * 1000, PDO::PARAM_INT);
            foreach ($fmGroups as $gi => $gv) $fmSt->bindValue(':gid' . $gi, $gv, PDO::PARAM_INT);
            $fmSt->execute();
            $fmRows = $fmSt->fetchAll(PDO::FETCH_ASSOC);
            $fmIcons = flymaster_pilot_icons($fmPdo);
            foreach ($fmRows as $r) {
                $r = flymaster_row_icon($r, $fmIcons);
                $ts = (int)$r['ts_ms'];
                if ($ts > ($now + 60) * 1000) continue;
                $raw = flymasterAprsLine($r);
                $recvMs = (int)($r['recv_ms'] ?? 0);
                $packets[(string)$r['address']] = ['raw' => $raw, 'timestamp' => intdiv($ts, 1000), 'hex_id' => '', 'received' => $recvMs > 0 ? intdiv($recvMs, 1000) : intdiv($ts, 1000)];
            }
        }
    } catch (Throwable $e) {}

    // Merge recent Airtribune positions written by tools/airtribune-daemon.php
    // (twin of the Flymaster merge above; the daemon is the only process that
    // talks to airtribune.com).
    try {
        if ($atStamp > ($now - 900) * 1000 && at_has_table_pdo($atPdo, 'airtribune_positions')) {
            $atGroups = array_values(array_filter(array_map('intval', $atCfg['groups'] ?? []), static fn($g) => $g > 0));
            if (!$atGroups && (int)($atCfg['race'] ?? 0) > 0) $atGroups = [(int)$atCfg['race']];
            $atPlaceholders = implode(',', array_map(static fn($i) => ':arid' . $i, array_keys($atGroups)));
            $atLimit = count($atGroups) > 1 ? 400 : 200;
            $atCols = $atPdo->query('PRAGMA table_info(airtribune_positions)')->fetchAll(PDO::FETCH_COLUMN, 1);
            $atRecvExpr = in_array('recv_ms', $atCols, true) ? 'recv_ms' : 'NULL AS recv_ms';
            $atSt = $atPdo->prepare("SELECT address,name,lat,lon,alt,speed,bearing,vario,status,ts_ms,$atRecvExpr FROM airtribune_positions WHERE ts_ms >= :cut AND race_id IN ($atPlaceholders) ORDER BY ts_ms DESC LIMIT $atLimit");
            $atSt->bindValue(':cut', ($now - 900) * 1000, PDO::PARAM_INT);
            foreach ($atGroups as $gi => $gv) $atSt->bindValue(':arid' . $gi, $gv, PDO::PARAM_INT);
            $atSt->execute();
            foreach ($atSt->fetchAll(PDO::FETCH_ASSOC) as $r) {
                $ts = (int)$r['ts_ms'];
                if ($ts > ($now + 60) * 1000) continue;
                $raw = airtribuneAprsLine($r);
                $recvMs = (int)($r['recv_ms'] ?? 0);
                $packets[(string)$r['address']] = ['raw' => $raw, 'timestamp' => intdiv($ts, 1000), 'hex_id' => '', 'received' => $recvMs > 0 ? intdiv($recvMs, 1000) : intdiv($ts, 1000)];
            }
        }
    } catch (Throwable $e) {}

    $collectRow = static function (array $row) use (&$packets, &$names, &$ddb, &$packetByHex, $includeMeta): void {
        $id  = (string)$row['id'];
        $ts  = (int)$row['timestamp'];
        $raw = (string)($row['raw'] ?? '');
        $ddbId = strtolower((string)($row['ddb_id'] ?? ''));
        $hex = $ddbId !== '' ? $ddbId : packet_hex_id($raw);
        if ($hex === '') $hex = callsign_hex_id($id);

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
            'received'  => $ts,
            'hex_id'    => $hex,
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
            SELECT a.id, a.ddb_id, a.raw, a.timestamp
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

    // Roster/group member IDs requested outside the current viewport bbox.
    // Only rows still within the same Active-window cutoff count as live; older
    // members fall back to the normal Offline/last-known path.
    if ($extraIds) {
        try {
            $extraRows = latest_aircraft_by_group($pdo, $extraIds);
            foreach ($extraRows as $row) {
                if ((int)($row['timestamp'] ?? 0) < $cutoff) continue;
                $collectRow($row);
            }
        } catch (Throwable $e) {}
        // Synthetic feeder addresses are not in the main aircraft table.
        foreach ($extraIds as $eid) {
            if (!preg_match('/^(?:fly|air)\d+_\d+x$/', $eid)) continue;
            $syn = null;
            try {
                if (str_starts_with($eid, 'fly')) $syn = $fmPdo ? flymasterLatest($fmPdo, $eid) : null;
                else $syn = $atPdo ? airtribuneLatest($atPdo, $eid) : null;
            } catch (Throwable $e) { $syn = null; }
            if (!$syn) continue;
            $ts = (int)($syn['timestamp'] ?? 0);
            if ($ts < $cutoff) continue;
            $sid = strtolower((string)($syn['id'] ?? $eid));
            $packets[$sid] = [
                'raw'       => (string)($syn['raw'] ?? ''),
                'timestamp' => $ts,
                'received'  => (int)($syn['received'] ?? $ts),
                'hex_id'    => '',
            ];
            if ($includeMeta) {
                $sn = clean_ogn_name($syn['name'] ?? '');
                if ($sn !== '') $names[$sid] = $sn;
            }
        }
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
    // v2 excludes receiver status text; those packets still refresh
    // aircraft.timestamp in the collector, which is what drives station liveness.
    $telemetry = [];
    $telemetryCacheKey = 'tel2_' . $window;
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
            // Keep only over-the-air names and real APRS weather groups.
            // Applying the filter in SQL prevents status rows from consuming
            // the LIMIT before the useful rows are read.
            $stmtTel = $pdo->prepare("
                SELECT id, raw, timestamp
                FROM telemetry
                WHERE timestamp >= :cutoff
                  AND (
                    instr(raw, 'Name=\"') > 0
                    OR raw GLOB '*_[0-9][0-9][0-9]/[0-9][0-9][0-9]*'
                  )
                ORDER BY timestamp DESC
                LIMIT 1000
            ");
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
        'clients_connected' => clientsConnectedCount($cacheDir),
    ];
    if ($includeMeta) {
        $out['names'] = $names ?: new stdClass();
        $out['ddb']   = $ddb ?: new stdClass();
    }

    if ($binaryLive) {
        header('Content-Type: application/octet-stream');
        $payloadOut = encode_live_transport($out);
    } else {
        $payloadOut = json_encode($out, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    }
    if ($payloadOut !== false) {
        if (!$noCache) cache_set($cacheDir, $cacheKey, $payloadOut);
        echo $payloadOut;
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
