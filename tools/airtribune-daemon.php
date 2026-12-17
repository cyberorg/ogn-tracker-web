<?php
/**
 * Airtribune live-feed daemon (CLI only) — the Airtribune twin of
 * tools/flymaster-daemon.php.
 *
 * The only identity a task needs is the Airtribune race id (the 6994 in
 * airtribune.com/play/6994/2d). From it this daemon resolves the contest id
 * from the play page, then polls the same public JSON endpoints the
 * Airtribune player uses:
 *   GET /api/contest/{contest}/tasks/{race}/participants  (roster)
 *   GET /api/contest/{contest}/last_points                (latest fixes)
 *   GET /api/track/group/{race}?from_time=&to_time=&start_positions=1
 *                                                           (1 Hz timeline,
 *                                                           backfill only)
 * Positions land in their own SQLite file (ogn-airtribune.sqlite, sibling of
 * the live DB — the daemon is its only writer; the proxy reads it read-only
 * and merges rows into ?live=1 as APRS-shaped packets, so no app.js changes
 * are needed). The per-task config still lives in the main DB
 * (meta.airtribune_config, plus the meta.airtribune_admin_config override)
 * and is read-only from here.
 *
 * Run:  php tools/airtribune-daemon.php [race_id ...]   (manual fallback only;
 *       with no config row the feed is OFF unless OGN_AIRTIBUNE_RACE is set)
 *       php tools/airtribune-daemon.php --once [race_id ...]
 *       php tools/airtribune-daemon.php --backfill <race> [start] [end]
 *       php tools/airtribune-daemon.php --resolve <race>
 * Stop: send SIGTERM. Keep one instance: flock on the lock file is the guard.
 * A 1-minute cron relaunch (plus @reboot) works like the Flymaster daemon.
 * Env: OGN_AIRTIBUNE_DB (store+config file override, tests),
 *      OGN_AIRTIBUNE_RACE (comma list, manual override only),
 *      OGN_AIRTIBUNE_DEBUG.
 *
 * The upstream feed itself carries a delay (the player is configured with a
 * 2 min liveDelay; fixes land ~200 s old). Timestamps from Airtribune are
 * event times (parsed as UTC), never receipt times.
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('CLI only'); }

const AT_POLL_SEC = 15;
const AT_ROSTER_REFETCH_SEC = 300;
const AT_TRACK_KEEP_SEC = 86400;
const AT_BACKFILL_CHUNK_SEC = 300;
const AT_BACKFILL_DECIMATE_SEC = 1;

// --- Paths (mirror flymaster-daemon.php) -------------------------------------
function atMainDbPath(): string {
    $env = getenv('OGN_AIRTIBUNE_MAIN_DB');
    if ($env) return $env;
    if (getenv('OGN_AIRTIBUNE_DB')) return (string)getenv('OGN_AIRTIBUNE_DB');
    // Prefer the parent-of-webroot location used on prod; fall back to the
    // local webroot DB. Ignore empty placeholder files in the source tree.
    $candidates = [__DIR__ . '/../../ogn-live.sqlite', __DIR__ . '/../ogn-live.sqlite', '/home/cyberorg/public_html/ogn/ogn-live.sqlite'];
    foreach ($candidates as $p) {
        if (!is_file($p) || filesize($p) < 100000) continue;
        try {
            $probe = new SQLite3($p, SQLITE3_OPEN_READONLY);
            $ok = $probe->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='aircraft'");
            $probe->close();
            if ($ok) return realpath($p);
        } catch (Throwable $e) {}
    }
    throw new RuntimeException('live SQLite database not found');
}
// Airtribune owns its own SQLite file so the collector stays the only writer
// to the main DB (same split as Flymaster).
function atStorePath(): string {
    $env = getenv('OGN_AIRTIBUNE_DB');
    if ($env) return $env; // explicit override: one file for both stores (tests)
    return dirname(atMainDbPath()) . '/ogn-airtribune.sqlite';
}
function atConfigPath(): string {
    $env = getenv('OGN_AIRTIBUNE_DB');
    if ($env) return $env;
    return atMainDbPath();
}
function atConfigDb(string $path): ?SQLite3 {
    if (!is_file($path)) return null;
    try {
        $db = new SQLite3($path, SQLITE3_OPEN_READONLY);
        $db->busyTimeout(5000);
        if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) { $db->close(); return null; }
        return $db;
    } catch (Throwable $e) { return null; }
}

// --- Storage -----------------------------------------------------------------
function atDb(string $path): SQLite3 {
    $db = new SQLite3($path, SQLITE3_OPEN_READWRITE | SQLITE3_OPEN_CREATE);
    $db->busyTimeout(5000);
    $db->exec('PRAGMA journal_mode=WAL;');
    // Latest fix per pilot (proxy live merge + ?info fallback). address is the
    // synthetic callsign air{race}_{contest_number}X, mirroring fly{group}_{sn}X.
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_positions (
        address TEXT PRIMARY KEY, name TEXT, lat REAL, lon REAL, alt REAL,
        speed REAL, bearing REAL, vario REAL, status INTEGER, ts_ms INTEGER,
        race_id INTEGER, contest_number INTEGER, participant_id INTEGER,
        serial TEXT, imei TEXT, recv_ms INTEGER)');
    // recv_ms migration: daemon wall time when this fix was first stored.
    // Displayed ages use it (the upstream event trail is ~200 s); ts_ms
    // stays event time for scoring. atStoreFix only writes positions for
    // newly-inserted track rows, so recv_ms is the receipt of THIS fix.
    $posCols = [];
    $pc = $db->query('PRAGMA table_info(airtribune_positions)');
    while ($col = $pc->fetchArray(SQLITE3_ASSOC)) $posCols[$col['name']] = true;
    if (empty($posCols['recv_ms'])) { try { $db->exec('ALTER TABLE airtribune_positions ADD COLUMN recv_ms INTEGER'); } catch (Throwable $e) {} }
    $db->exec('CREATE INDEX IF NOT EXISTS idx_airtribune_pos_ts ON airtribune_positions(ts_ms)');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_airtribune_pos_race ON airtribune_positions(race_id)');
    // Append-only history for the server results scan, track display and
    // replay (24 h prune). Live fixes are stored at device cadence; backfill
    // timeline frames are decimated to one fix per 1 s per pilot.
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_tracks (
        address TEXT, lat REAL, lon REAL, alt REAL, ts_ms INTEGER,
        speed REAL, bearing REAL, vario REAL, race_id INTEGER)');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_airtracks_ts ON airtribune_tracks(ts_ms)');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_airtracks_addr_ts ON airtribune_tracks(address, ts_ms)');
    // Player roster per race: participants endpoint rows joined onto the
    // synthetic address. (race_id, contest_number) is the identity the
    // timeline keys use.
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_roster (
        race_id INTEGER NOT NULL, contest_number INTEGER NOT NULL,
        participant_id INTEGER, name TEXT, serial TEXT, imei TEXT,
        device_type TEXT, civl_id TEXT, glider TEXT, country TEXT,
        seen_at INTEGER, PRIMARY KEY(race_id, contest_number))');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_airroster_race ON airtribune_roster(race_id)');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_airroster_pid ON airtribune_roster(participant_id)');
    // race -> contest resolution cache (the play page carries contestId).
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_races (
        race_id INTEGER PRIMARY KEY, contest_id INTEGER, title TEXT,
        roster_fetched_at INTEGER, updated_at INTEGER)');
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_health (
        id INTEGER PRIMARY KEY CHECK(id=1), group_id INTEGER, groups TEXT,
        race_id INTEGER, contest_id INTEGER, state TEXT,
        config_seen_at INTEGER, connected_at INTEGER, last_tick_fm INTEGER,
        last_write_ms INTEGER, ticks_total INTEGER, rows_written INTEGER,
        last_error TEXT, updated_at INTEGER)');
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_poll_minute (minute INTEGER PRIMARY KEY, polls INTEGER, fixes INTEGER)');
    $db->exec('CREATE TABLE IF NOT EXISTS airtribune_backfill (
        race_id INTEGER, contest_id INTEGER, start_ts INTEGER, end_ts INTEGER,
        progress_ts INTEGER, rows_written INTEGER, done_at INTEGER,
        PRIMARY KEY(race_id, start_ts))');
    return $db;
}

function atHealthSet(SQLite3 $db, array $fields): void {
    $defaults = [
        'group_id' => 0, 'groups' => '', 'race_id' => 0, 'contest_id' => 0,
        'state' => 'unknown', 'config_seen_at' => 0, 'connected_at' => 0,
        'last_tick_fm' => 0, 'last_write_ms' => 0, 'ticks_total' => 0,
        'rows_written' => 0, 'last_error' => '', 'updated_at' => 0,
    ];
    $cur = $db->querySingle('SELECT group_id,groups,race_id,contest_id,state,config_seen_at,connected_at,last_tick_fm,
        last_write_ms,ticks_total,rows_written,last_error FROM airtribune_health WHERE id=1', true);
    $v = array_merge($defaults, is_array($cur) ? $cur : [], $fields);
    $v['updated_at'] = time();
    $st = $db->prepare('INSERT OR REPLACE INTO airtribune_health
        (id,group_id,groups,race_id,contest_id,state,config_seen_at,connected_at,last_tick_fm,last_write_ms,
         ticks_total,rows_written,last_error,updated_at)
        VALUES (1,:g,:gr,:r,:c,:s,:cs,:ca,:lt,:lw,:tt,:rw,:e,:u)');
    foreach (['g' => 'group_id', 'r' => 'race_id', 'c' => 'contest_id', 'cs' => 'config_seen_at',
        'ca' => 'connected_at', 'lt' => 'last_tick_fm', 'lw' => 'last_write_ms',
        'tt' => 'ticks_total', 'rw' => 'rows_written', 'u' => 'updated_at'] as $key => $field) {
        $st->bindValue(':' . $key, (int)($v[$field] ?? 0), SQLITE3_INTEGER);
    }
    $st->bindValue(':s', (string)$v['state'], SQLITE3_TEXT);
    $st->bindValue(':gr', (string)($v['groups'] ?? ''), SQLITE3_TEXT);
    $st->bindValue(':e', (string)$v['last_error'], SQLITE3_TEXT);
    $st->execute();
}

/** One successful poll. last_write_ms is the RECEIPT wall time (daemon
 *  liveness for the panel's stall check); last_tick_fm keeps the newest
 *  EVENT time seen, which legitimately trails by the upstream delay. */
function atHealthPoll(SQLite3 $db, int $maxEventSec, int $fixes): void {
    $db->exec("INSERT OR IGNORE INTO airtribune_health (id,state) VALUES (1,'connected')");
    $minute = intdiv(time(), 60);
    $db->exec('UPDATE airtribune_health SET state="connected", last_write_ms=' . (int)(time() * 1000)
        . ', ticks_total=ticks_total+1, rows_written=rows_written+' . max(0, $fixes)
        . ', last_tick_fm=MAX(last_tick_fm,' . max(0, $maxEventSec) . '), updated_at=' . time() . ' WHERE id=1');
    $db->exec('INSERT INTO airtribune_poll_minute (minute,polls,fixes) VALUES ('
        . $minute . ',1,' . max(0, $fixes) . ') ON CONFLICT(minute) DO UPDATE SET polls=polls+1, fixes=fixes+' . max(0, $fixes));
}

function atPrune(SQLite3 $db): void {
    static $lastPrune = 0;
    if (time() - $lastPrune <= 60) return;
    $lastPrune = time();
    $db->exec('DELETE FROM airtribune_tracks WHERE ts_ms < ' . (($lastPrune - AT_TRACK_KEEP_SEC) * 1000));
    $db->exec('DELETE FROM airtribune_poll_minute WHERE minute < ' . (intdiv($lastPrune, 60) - 1440));
    // Reclaim WAL space periodically (see fmPruneTracks in the Flymaster
    // daemon): PASSIVE checkpoint, then TRUNCATE when no reader blocks it.
    $db->exec('PRAGMA wal_checkpoint(PASSIVE);');
    $db->exec('PRAGMA wal_checkpoint(TRUNCATE);');
}

function atCheckpoint(SQLite3 $db): void {
    try { $db->exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
    catch (Throwable $e) { fwrite(STDERR, 'WAL checkpoint failed: ' . $e->getMessage() . "\n"); }
}

// --- Geo helpers -------------------------------------------------------------
function atHavM(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $r = 6371008.8;
    $dLat = deg2rad($lat2 - $lat1); $dLon = deg2rad($lon2 - $lon1);
    $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLon / 2) ** 2;
    return 2 * $r * asin(min(1.0, sqrt($a)));
}
function atBearingDeg(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $y = sin(deg2rad($lon2 - $lon1)) * cos(deg2rad($lat2));
    $x = cos(deg2rad($lat1)) * sin(deg2rad($lat2)) - sin(deg2rad($lat1)) * cos(deg2rad($lat2)) * cos(deg2rad($lon2 - $lon1));
    return (rad2deg(atan2($y, $x)) + 360.0) % 360.0;
}
function atAddress(int $raceId, int $contestNumber): string {
    return 'air' . $raceId . '_' . $contestNumber . 'X';
}

// --- HTTP --------------------------------------------------------------------
function atHttpGet(string $url, int $timeout = 15): string {
    $ctx = stream_context_create(['http' => [
        'timeout' => $timeout, 'ignore_errors' => true,
        'header' => "Accept: application/json\r\nUser-Agent: ogn-tracker-airtribune/1.0\r\n",
    ], 'ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
    $body = @file_get_contents($url, false, $ctx);
    $status = 0;
    foreach (($http_response_header ?? []) as $h) {
        if (preg_match('#^HTTP/\S+ (\d+)#', (string)$h, $m)) $status = (int)$m[1];
    }
    if (!is_string($body) || $body === '' || $status < 200 || $status >= 300) {
        throw new RuntimeException("GET $url failed (HTTP $status)");
    }
    return $body;
}
function atFetchJson(string $url, int $timeout = 15): array {
    $j = json_decode(atHttpGet($url, $timeout), true);
    if (!is_array($j)) throw new RuntimeException("GET $url returned invalid JSON");
    return $j;
}
/** Airtribune timestamps are naive local strings holding UTC event time. */
function atParseTs(string $s): int {
    try {
        return (new DateTimeImmutable($s, new DateTimeZone('UTC')))->getTimestamp();
    } catch (Throwable $e) { return 0; }
}

// --- Race resolution + roster --------------------------------------------------
function atResolveContest(SQLite3 $db, int $raceId): int {
    $row = $db->querySingle('SELECT contest_id, title FROM airtribune_races WHERE race_id=' . $raceId, true);
    if (is_array($row) && (int)($row['contest_id'] ?? 0) > 0) return (int)$row['contest_id'];
    $html = atHttpGet("https://airtribune.com/play/$raceId/2d", 15);
    if (!preg_match('/contestId:\\s*"(\\d+)"/', $html, $m)) {
        throw new RuntimeException("race $raceId: contestId not found on play page");
    }
    $contestId = (int)$m[1];
    $title = '';
    try {
        $cj = atFetchJson("https://airtribune.com/api/contest/$contestId", 10);
        if (is_string($cj['title'] ?? null)) $title = trim($cj['title']);
    } catch (Throwable $e) {}
    $st = $db->prepare('INSERT INTO airtribune_races (race_id, contest_id, title, updated_at)
        VALUES (:r,:c,:t,:u) ON CONFLICT(race_id) DO UPDATE SET contest_id=excluded.contest_id,
        title=excluded.title, updated_at=excluded.updated_at');
    $st->bindValue(':r', $raceId, SQLITE3_INTEGER);
    $st->bindValue(':c', $contestId, SQLITE3_INTEGER);
    $st->bindValue(':t', $title, SQLITE3_TEXT);
    $st->bindValue(':u', time(), SQLITE3_INTEGER);
    $st->execute();
    return $contestId;
}

/** Tracker object of a participants row: assigned first, then personal /
 *  satellite (other events may use those instead of a Flymaster device). */
function atTrackerOf(array $p): ?array {
    foreach (['assigned_tracker', 'personal_tracker', 'satellite_tracker'] as $k) {
        if (is_array($p[$k] ?? null) && ($p[$k] !== [])) return $p[$k];
    }
    return null;
}

/** Upsert the participants endpoint into airtribune_roster. Returns the
 *  participant_id => roster row map used to join last_points. */
function atStoreRoster(SQLite3 $db, int $raceId, int $contestId, array $participants): array {
    $st = $db->prepare('INSERT INTO airtribune_roster
        (race_id, contest_number, participant_id, name, serial, imei, device_type, civl_id, glider, country, seen_at)
        VALUES (:r,:cn,:pid,:n,:sn,:imei,:dt,:civl,:glider,:country,:seen)
        ON CONFLICT(race_id, contest_number) DO UPDATE SET participant_id=excluded.participant_id,
        name=excluded.name, serial=excluded.serial, imei=excluded.imei,
        device_type=excluded.device_type, civl_id=excluded.civl_id,
        glider=excluded.glider, country=excluded.country, seen_at=excluded.seen_at');
    $byPid = [];
    $now = time();
    foreach ($participants as $p) {
        if (!is_array($p)) continue;
        $cn = (int)($p['contest_number'] ?? 0);
        $pid = (int)($p['id'] ?? 0);
        if ($cn <= 0 || $pid <= 0) continue;
        $name = trim((string)(($p['first_name'] ?? '') . ' ' . ($p['last_name'] ?? '')));
        if ($name === '') $name = trim((string)($p['name'] ?? ''));
        $name = preg_replace('/\s+/u', ' ', $name) ?? $name;
        $tr = atTrackerOf($p);
        $serial = $tr ? trim((string)($tr['serial_number'] ?? '')) : '';
        $imei = $tr ? trim((string)($tr['device_id'] ?? '')) : '';
        $dtype = $tr ? trim((string)($tr['device_type'] ?? '')) : '';
        $country = '';
        if (is_array($p['country'] ?? null)) $country = trim((string)($p['country']['name'] ?? ''));
        $st->bindValue(':r', $raceId, SQLITE3_INTEGER);
        $st->bindValue(':cn', $cn, SQLITE3_INTEGER);
        $st->bindValue(':pid', $pid, SQLITE3_INTEGER);
        $st->bindValue(':n', $name, SQLITE3_TEXT);
        $st->bindValue(':sn', $serial, SQLITE3_TEXT);
        $st->bindValue(':imei', $imei, SQLITE3_TEXT);
        $st->bindValue(':dt', $dtype, SQLITE3_TEXT);
        $st->bindValue(':civl', trim((string)($p['civl_id'] ?? '')), SQLITE3_TEXT);
        $st->bindValue(':glider', trim((string)($p['glider_model'] ?? '')), SQLITE3_TEXT);
        $st->bindValue(':country', $country, SQLITE3_TEXT);
        $st->bindValue(':seen', $now, SQLITE3_INTEGER);
        $st->execute();
        $byPid[(string)$pid] = ['race_id' => $raceId, 'contest_number' => $cn, 'participant_id' => $pid,
            'name' => $name, 'serial' => $serial, 'imei' => $imei, 'device_type' => $dtype];
    }
    $up = $db->prepare('UPDATE airtribune_races SET roster_fetched_at=:u, updated_at=:u WHERE race_id=:r');
    $up->bindValue(':u', $now, SQLITE3_INTEGER);
    $up->bindValue(':r', $raceId, SQLITE3_INTEGER);
    $up->execute();
    if (getenv('OGN_AIRTIBUNE_DEBUG')) fwrite(STDERR, "roster race $raceId (contest $contestId): " . count($byPid) . " pilots\n");
    return $byPid;
}

function atRosterMaps(SQLite3 $db, int $raceId): array {
    $byPid = []; $byCn = [];
    $q = $db->prepare('SELECT race_id, contest_number, participant_id, name, serial, imei, device_type
        FROM airtribune_roster WHERE race_id = :r');
    $q->bindValue(':r', $raceId, SQLITE3_INTEGER);
    $res = $q->execute();
    while ($r = $res->fetchArray(SQLITE3_ASSOC)) {
        $byPid[(string)$r['participant_id']] = $r;
        $byCn[(string)$r['contest_number']] = $r;
    }
    return [$byPid, $byCn];
}

function atFetchRoster(SQLite3 $db, int $raceId, int $contestId): array {
    $rows = atFetchJson("https://airtribune.com/api/contest/$contestId/tasks/$raceId/participants", 20);
    $list = [];
    foreach ($rows as $r) if (is_array($r)) $list[] = $r;
    atStoreRoster($db, $raceId, $contestId, $list);
    return atRosterMaps($db, $raceId);
}

// --- Fix storage ---------------------------------------------------------------
/** Reuse prepared statements across calls: the daemons execute the same few
 *  statements for every fix, and recompiling SQL per fix is pure overhead.
 *  Keyed by connection identity so a closed/reopened DB never reuses a stale
 *  statement. */
function atStmt(SQLite3 $db, string $sql): SQLite3Stmt {
    static $cache = [];
    $key = spl_object_id($db) . '|' . $sql;
    return $cache[$key] ??= $db->prepare($sql);
}
// $fix: addr,name,lat,lon,alt,ts(sec),speed(m/s|null),bearing(null),vario(null),
//       status(5 airborne / 4 ground),race_id,contest_number,participant_id,serial,imei
// $prevByAddr (by ref): addr => ['lat','lon','alt','ts'] of the last stored fix,
// used to derive bearing/vario/speed the feed does not carry on last_points.
function atStoreFix(SQLite3 $db, array $fix, array &$prevByAddr, bool $historyOnly = false): bool {
    $addr = (string)$fix['addr'];
    $ts = (int)$fix['ts'];
    if ($ts <= 0) return false;
    $prev = $prevByAddr[$addr] ?? null;
    if ($prev === null) {
        $q = $db->prepare('SELECT lat,lon,alt,ts_ms FROM airtribune_tracks WHERE address=:a ORDER BY ts_ms DESC LIMIT 1');
        $q->bindValue(':a', $addr, SQLITE3_TEXT);
        $pr = $q->execute()->fetchArray(SQLITE3_ASSOC);
        if (is_array($pr)) $prev = ['lat' => (float)$pr['lat'], 'lon' => (float)$pr['lon'],
            'alt' => $pr['alt'] !== null ? (float)$pr['alt'] : null, 'ts' => intdiv((int)$pr['ts_ms'], 1000)];
    }
    $speed = $fix['speed'] !== null ? (float)$fix['speed'] : null;
    $bearing = $fix['bearing'] !== null ? (float)$fix['bearing'] : null;
    $vario = $fix['vario'] !== null ? (float)$fix['vario'] : null;
    if (is_array($prev) && $ts > (int)$prev['ts']) {
        $dt = $ts - (int)$prev['ts'];
        $dist = atHavM((float)$prev['lat'], (float)$prev['lon'], (float)$fix['lat'], (float)$fix['lon']);
        if ($speed === null) $speed = $dist / $dt;
        if ($dist > 1.0) $bearing = $bearing ?? atBearingDeg((float)$prev['lat'], (float)$prev['lon'], (float)$fix['lat'], (float)$fix['lon']);
        if ($vario === null && $prev['alt'] !== null && $fix['alt'] !== null) {
            $vario = max(-12.0, min(12.0, ((float)$fix['alt'] - (float)$prev['alt']) / $dt));
        }
    }
    $tsMs = $ts * 1000;
    $ht = atStmt($db, 'INSERT INTO airtribune_tracks (address,lat,lon,alt,ts_ms,speed,bearing,vario,race_id)
        SELECT :a,:lat,:lon,:alt,:ts,:spd,:brg,:var,:r WHERE NOT EXISTS
            (SELECT 1 FROM airtribune_tracks WHERE address=:a2 AND ts_ms=:ts2)');
    $ht->bindValue(':a', $addr); $ht->bindValue(':a2', $addr);
    $ht->bindValue(':lat', (float)$fix['lat']); $ht->bindValue(':lon', (float)$fix['lon']);
    $ht->bindValue(':alt', $fix['alt'] !== null ? (float)$fix['alt'] : null, $fix['alt'] === null ? SQLITE3_NULL : SQLITE3_FLOAT);
    $ht->bindValue(':ts', $tsMs, SQLITE3_INTEGER); $ht->bindValue(':ts2', $tsMs, SQLITE3_INTEGER);
    $ht->bindValue(':spd', $speed, $speed === null ? SQLITE3_NULL : SQLITE3_FLOAT);
    $ht->bindValue(':brg', $bearing, $bearing === null ? SQLITE3_NULL : SQLITE3_FLOAT);
    $ht->bindValue(':var', $vario, $vario === null ? SQLITE3_NULL : SQLITE3_FLOAT);
    $ht->bindValue(':r', (int)$fix['race_id'], SQLITE3_INTEGER);
    $ht->execute();
    $inserted = $db->changes() > 0;
    if (!$inserted) return false;
    $prevByAddr[$addr] = ['lat' => (float)$fix['lat'], 'lon' => (float)$fix['lon'],
        'alt' => $fix['alt'] !== null ? (float)$fix['alt'] : null, 'ts' => $ts];
    if (!$historyOnly) {
        $st = atStmt($db, 'INSERT INTO airtribune_positions
            (address,name,lat,lon,alt,speed,bearing,vario,status,ts_ms,race_id,contest_number,participant_id,serial,imei,recv_ms)
            VALUES (:a,:n,:lat,:lon,:alt,:spd,:brg,:var,:st,:ts,:r,:cn,:pid,:sn,:imei,:recv)
            ON CONFLICT(address) DO UPDATE SET name=excluded.name, lat=excluded.lat, lon=excluded.lon,
            alt=excluded.alt, speed=excluded.speed, bearing=excluded.bearing, vario=excluded.vario,
            status=excluded.status, ts_ms=excluded.ts_ms, race_id=excluded.race_id,
            contest_number=excluded.contest_number, participant_id=excluded.participant_id,
            serial=excluded.serial, imei=excluded.imei, recv_ms=excluded.recv_ms
            WHERE excluded.ts_ms >= airtribune_positions.ts_ms');
        $st->bindValue(':a', $addr); $st->bindValue(':n', (string)$fix['name']);
        $st->bindValue(':lat', (float)$fix['lat']); $st->bindValue(':lon', (float)$fix['lon']);
        $st->bindValue(':alt', $fix['alt'] !== null ? (float)$fix['alt'] : null, $fix['alt'] === null ? SQLITE3_NULL : SQLITE3_FLOAT);
        $st->bindValue(':spd', $speed, $speed === null ? SQLITE3_NULL : SQLITE3_FLOAT);
        $st->bindValue(':brg', $bearing, $bearing === null ? SQLITE3_NULL : SQLITE3_FLOAT);
        $st->bindValue(':var', $vario, $vario === null ? SQLITE3_NULL : SQLITE3_FLOAT);
        $st->bindValue(':st', $fix['status'] !== null ? (int)$fix['status'] : null, $fix['status'] === null ? SQLITE3_NULL : SQLITE3_INTEGER);
        $st->bindValue(':ts', $tsMs, SQLITE3_INTEGER);
        $st->bindValue(':r', (int)$fix['race_id'], SQLITE3_INTEGER);
        $st->bindValue(':cn', (int)$fix['contest_number'], SQLITE3_INTEGER);
        $st->bindValue(':pid', (int)$fix['participant_id'], SQLITE3_INTEGER);
        $st->bindValue(':sn', (string)($fix['serial'] ?? ''), SQLITE3_TEXT);
        $st->bindValue(':imei', (string)($fix['imei'] ?? ''), SQLITE3_TEXT);
        $st->bindValue(':recv', (int)round(microtime(true) * 1000), SQLITE3_INTEGER);
        $st->execute();
    }
    return true;
}

/** One live poll for a race: roster (throttled) + last_points into
 *  positions/tracks. Returns [fixesStored, maxEventSec]. */
function atPollRace(SQLite3 $db, int $raceId, array &$prevByAddr, bool $forceRoster = false): array {
    $contestId = atResolveContest($db, $raceId);
    $rrow = $db->querySingle('SELECT roster_fetched_at FROM airtribune_races WHERE race_id=' . $raceId, true);
    $rosterAge = is_array($rrow) ? time() - (int)($rrow['roster_fetched_at'] ?? 0) : PHP_INT_MAX;
    [$byPid] = atRosterMaps($db, $raceId);
    if ($forceRoster || $rosterAge > AT_ROSTER_REFETCH_SEC || !$byPid) {
        try { [$byPid] = atFetchRoster($db, $raceId, $contestId); }
        catch (Throwable $e) {
            if (!$byPid) throw $e;
            fwrite(STDERR, "roster refresh race $raceId failed (keeping cached): " . $e->getMessage() . "\n");
        }
    }
    $lps = atFetchJson("https://airtribune.com/api/contest/$contestId/last_points", 20);
    $stored = 0; $maxEvent = 0;
    $now = time();
    foreach ($lps as $pid => $tracker) {
        if (!is_array($tracker) || !is_array($tracker['last_point'] ?? null)) continue;
        $row = $byPid[(string)$pid] ?? null;
        if (!$row) continue; // contest-wide entry, not a pilot of this race's roster
        $lp = $tracker['last_point'];
        $lat = (float)($lp['lat'] ?? 0); $lon = (float)($lp['lon'] ?? 0);
        if ($lat == 0.0 && $lon == 0.0) continue;
        $ts = atParseTs((string)($lp['time'] ?? ''));
        // Roster pilots who have not launched carry months-old tracker fixes;
        // storing them would only churn the 24 h prune in and out each poll.
        if ($ts <= 0 || $ts > $now + 3600 || $ts < $now - AT_TRACK_KEEP_SEC) continue;
        // h_speed is km/h on Airtribune (50 while gliding); tracks store m/s.
        $speed = isset($lp['h_speed']) && is_numeric($lp['h_speed']) ? (float)$lp['h_speed'] / 3.6 : null;
        $fix = [
            'addr' => atAddress($raceId, (int)$row['contest_number']),
            'name' => (string)($row['name'] ?? ''),
            'lat' => $lat, 'lon' => $lon,
            'alt' => isset($lp['alt']) && is_numeric($lp['alt']) ? (float)$lp['alt'] : null,
            'ts' => $ts, 'speed' => $speed, 'bearing' => null, 'vario' => null,
            'status' => ($speed !== null && $speed > 2.5) ? 5 : 4,
            'race_id' => $raceId, 'contest_number' => (int)$row['contest_number'],
            'participant_id' => (int)$row['participant_id'],
            'serial' => (string)($row['serial'] ?? ($tracker['serial_number'] ?? '')),
            'imei' => (string)($row['imei'] ?? ($tracker['device_id'] ?? '')),
        ];
        if (atStoreFix($db, $fix, $prevByAddr, false)) $stored++;
        if ($ts > $maxEvent) $maxEvent = $ts;
    }
    atHealthPoll($db, $maxEvent, $stored);
    atPrune($db);
    return [$stored, $maxEvent];
}

// --- Config (meta.airtribune_config + admin override, mirror of Flymaster) ---
function atGroupsFromJson(array $j): array {
    $out = [];
    $raw = $j['groups'] ?? $j['races'] ?? null;
    if (is_string($raw)) $raw = explode(',', $raw);
    if (is_array($raw)) {
        foreach ($raw as $v) {
            $g = is_numeric($v) ? (int)$v : 0;
            if ($g >= 1 && $g <= 99999999 && !in_array($g, $out, true)) $out[] = $g;
            if (count($out) >= 20) break;
        }
    }
    if (!$out) {
        foreach (['race', 'group'] as $k) {
            $g = (int)($j[$k] ?? 0);
            if ($g > 0) { $out = [$g]; break; }
        }
    }
    return $out;
}
function atAdminConfig(?SQLite3 $db): ?array {
    if ($db === null) return null;
    if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) return null;
    $raw = @$db->querySingle("SELECT value FROM meta WHERE key='airtribune_admin_config'");
    if (!is_string($raw)) return null;
    $j = json_decode($raw, true);
    if (!is_array($j)) return null;
    if (empty($j['enabled'])) return ['enabled' => false, 'group' => 0, 'race' => 0, 'groups' => []];
    $savedAt = (int)($j['saved_at'] ?? 0);
    $endsAt = (int)($j['ends_at'] ?? 0);
    if ($savedAt <= 0 || time() - $savedAt > 86400 || ($endsAt > 0 && time() > $endsAt)) return null;
    $groups = atGroupsFromJson($j);
    return $groups ? ['enabled' => true, 'group' => $groups[0], 'race' => $groups[0], 'groups' => $groups] : null;
}
function atTaskConfig(?SQLite3 $db): ?array {
    $admin = atAdminConfig($db);
    if ($admin !== null) return $admin;
    if ($db === null) return null;
    if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) return null;
    $raw = @$db->querySingle("SELECT value FROM meta WHERE key='airtribune_config'");
    if (!is_string($raw)) return null;
    $j = json_decode($raw, true);
    if (!is_array($j)) return null;
    $groups = atGroupsFromJson($j);
    $savedAt = (int)($j['saved_at'] ?? 0);
    $endsAt = (int)($j['ends_at'] ?? 0);
    $fresh = $savedAt > 0 && time() - $savedAt <= 86400;
    $open = $endsAt <= 0 || time() <= $endsAt;
    return ['enabled' => !empty($j['enabled']) && $groups && $fresh && $open,
        'group' => $groups[0] ?? 0, 'race' => $groups[0] ?? 0, 'groups' => $groups];
}
// No config row means the feed is OFF; an explicit env var is only a manual
// override for testing, not a default subscription.
function atEffectiveConfig(?SQLite3 $db, array $cliRaces): array {
    $cfg = atTaskConfig($db);
    if ($cfg !== null) return $cfg;
    $env = getenv('OGN_AIRTIBUNE_RACE');
    if ($env) {
        $groups = atGroupsFromJson(['groups' => $env]);
        if ($groups) return ['enabled' => true, 'group' => $groups[0], 'race' => $groups[0], 'groups' => $groups];
    }
    if ($cliRaces) return ['enabled' => true, 'group' => $cliRaces[0], 'race' => $cliRaces[0], 'groups' => $cliRaces];
    return ['enabled' => false, 'group' => 0, 'race' => 0, 'groups' => []];
}

// --- Backfill (chunked timeline replay, separate process) ----------------------
function atBackfill(int $raceId, $startArg = null, $endArg = null): int {
    $lock = fopen(rtrim(sys_get_temp_dir(), '/\\') . '/ogn_airtribune_backfill_' . $raceId . '.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
        fwrite(STDERR, "another backfill is running\n");
        return 0;
    }
    $db = null;
    try {
        $db = atDb(atStorePath());
        $now = time();
        if ($startArg === null || $endArg === null) {
            $start = $now - 3600; $end = $now;
            $cfgDb = atConfigDb(atConfigPath());
            if ($cfgDb) {
                $rows = $cfgDb->query('SELECT starts_at, ends_at, task_json FROM competitions ORDER BY created_at DESC LIMIT 30');
                while ($r = $rows->fetchArray(SQLITE3_ASSOC)) {
                    $task = json_decode((string)($r['task_json'] ?? ''), true);
                    if (!is_array($task) || (int)($task['airtribune']['group'] ?? 0) !== $raceId) continue;
                    $start = max(0, (int)($r['starts_at'] ?? 0) - 1800);
                    $end = min($now, (int)($r['ends_at'] ?? $now));
                    break;
                }
                $cfgDb->close();
            }
        } else {
            $start = is_numeric($startArg) ? (int)$startArg : (int)strtotime((string)$startArg);
            $end = is_numeric($endArg) ? (int)$endArg : (int)strtotime((string)$endArg);
        }
        $end = min($end, $now);
        if ($end <= $start) { fwrite(STDERR, "backfill: empty window\n"); return 1; }
        if ($end - $start > 6 * 3600) $end = $start + 6 * 3600;

        $prog = $db->prepare('SELECT progress_ts, done_at FROM airtribune_backfill WHERE race_id=:r AND start_ts=:s');
        $prog->bindValue(':r', $raceId, SQLITE3_INTEGER);
        $prog->bindValue(':s', $start, SQLITE3_INTEGER);
        $prow = $prog->execute()->fetchArray(SQLITE3_ASSOC);
        if (is_array($prow) && (int)($prow['done_at'] ?? 0) > 0) {
            fwrite(STDERR, "backfill: already done for race $raceId from " . gmdate('c', $start) . "\n");
            return 0;
        }
        $effStart = is_array($prow) ? max($start, min($end, (int)($prow['progress_ts'] ?? $start))) : $start;
        $rowsWritten = is_array($prow) ? (int)($prow['rows_written'] ?? 0) : 0;

        $contestId = atResolveContest($db, $raceId);
        [, $byCn] = atFetchRoster($db, $raceId, $contestId);
        fwrite(STDERR, "backfill race $raceId (contest $contestId) " . gmdate('c', $effStart) . ' → ' . gmdate('c', $end) . "\n");

        $record = $db->prepare('INSERT INTO airtribune_backfill
            (race_id, contest_id, start_ts, end_ts, progress_ts, rows_written, done_at)
            VALUES (:r,:c,:s,:e,:p,:w,0)
            ON CONFLICT(race_id, start_ts) DO UPDATE SET contest_id=excluded.contest_id,
            end_ts=excluded.end_ts, progress_ts=excluded.progress_ts, rows_written=excluded.rows_written');
        $mark = static function (int $progress, int $rows, int $doneAt = 0) use ($record, $raceId, $contestId, $start, $end): void {
            $record->bindValue(':r', $raceId, SQLITE3_INTEGER);
            $record->bindValue(':c', $contestId, SQLITE3_INTEGER);
            $record->bindValue(':s', $start, SQLITE3_INTEGER);
            $record->bindValue(':e', $end, SQLITE3_INTEGER);
            $record->bindValue(':p', $progress, SQLITE3_INTEGER);
            $record->bindValue(':w', $rows, SQLITE3_INTEGER);
            $record->execute();
            if ($doneAt > 0) {
                // done_at is outside the upsert column list on purpose: set it
                // only at completion so a rerun never un-completes a window.
            }
        };
        $doneSet = $db->prepare('UPDATE airtribune_backfill SET done_at=:d WHERE race_id=:r AND start_ts=:s');

        $storeFrame = static function (string $cn, $entry, int $ts, array &$lastKept, array &$prevByAddr) use ($db, $raceId, $byCn, $start, $end): bool {
            $cni = (int)$cn;
            if ($cni <= 0 || $ts < $start || $ts > $end) return false;
            if (isset($lastKept[$cn]) && $ts - $lastKept[$cn] < AT_BACKFILL_DECIMATE_SEC) return false;
            $crds = is_array($entry['crds'] ?? null) ? $entry['crds'] : null;
            if (!$crds || count($crds) < 2) return false;
            $lat = (float)$crds[0]; $lon = (float)$crds[1];
            if (($lat == 0.0 && $lon == 0.0) || abs($lat) > 90 || abs($lon) > 180) return false;
            $spds = is_array($entry['spds'] ?? null) ? $entry['spds'] : null;
            $row = $byCn[$cn] ?? null;
            $fix = [
                'addr' => atAddress($raceId, $cni),
                'name' => $row ? (string)($row['name'] ?? '') : ('Airtribune ' . $cni),
                'lat' => $lat, 'lon' => $lon,
                'alt' => isset($crds[2]) && is_numeric($crds[2]) ? (float)$crds[2] : null,
                'ts' => $ts,
                'speed' => $spds && isset($spds[0]) && is_numeric($spds[0]) ? (float)$spds[0] : null,
                'bearing' => null,
                'vario' => $spds && isset($spds[1]) && is_numeric($spds[1]) ? (float)$spds[1] : null,
                'status' => !empty($entry['in_air']) ? 5 : 4,
                'race_id' => $raceId, 'contest_number' => $cni,
                'participant_id' => $row ? (int)$row['participant_id'] : 0,
                'serial' => $row ? (string)($row['serial'] ?? '') : '',
                'imei' => $row ? (string)($row['imei'] ?? '') : '',
            ];
            if (atStoreFix($db, $fix, $prevByAddr, true)) { $lastKept[$cn] = $ts; return true; }
            $lastKept[$cn] = $ts; // duplicate of a live fix at this second: still advances decimation
            return false;
        };

        $prevByAddr = []; $lastKept = [];
        $deadline = microtime(true) + 3600;
        for ($from = $effStart; $from < $end && microtime(true) < $deadline; $from += AT_BACKFILL_CHUNK_SEC) {
            $to = min($end, $from + AT_BACKFILL_CHUNK_SEC);
            $url = "https://airtribune.com/api/track/group/$raceId?from_time=$from&to_time=$to&start_positions=1";
            $data = null; $err = '';
            for ($try = 0; $try < 3 && $data === null; $try++) {
                try { $data = atFetchJson($url, 30); }
                catch (Throwable $e) { $err = $e->getMessage(); if ($try < 2) sleep(2 * ($try + 1)); }
            }
            if ($data === null) {
                fwrite(STDERR, "backfill chunk $from-$to failed: $err (progress kept at $from)\n");
                return 1;
            }
            if (is_array($data['start'] ?? null)) {
                foreach ($data['start'] as $cn => $entry) {
                    if (is_array($entry) && isset($entry['timestamp'])) {
                        if ($storeFrame((string)$cn, $entry, (int)$entry['timestamp'], $lastKept, $prevByAddr)) $rowsWritten++;
                    }
                }
            }
            if (is_array($data['timeline'] ?? null)) {
                $keys = array_keys($data['timeline']);
                sort($keys, SORT_NUMERIC);
                foreach ($keys as $k) {
                    $frame = $data['timeline'][$k];
                    if (!is_array($frame)) continue;
                    foreach ($frame as $cn => $entry) {
                        if (is_array($entry) && $storeFrame((string)$cn, $entry, (int)$k, $lastKept, $prevByAddr)) $rowsWritten++;
                    }
                }
            }
            $mark($to, $rowsWritten);
            fwrite(STDERR, "backfill chunk to " . gmdate('c', $to) . " ok\n");
        }
        if ($from < $end) { fwrite(STDERR, "backfill incomplete: deadline reached at " . gmdate('c', $from) . "\n"); return 1; }
        $rowsWritten = (int)$db->querySingle('SELECT COALESCE(SUM(rows_written),0) FROM airtribune_backfill WHERE race_id=' . $raceId . ' AND start_ts=' . $start);
        $doneSet->bindValue(':d', time(), SQLITE3_INTEGER);
        $doneSet->bindValue(':r', $raceId, SQLITE3_INTEGER);
        $doneSet->bindValue(':s', $start, SQLITE3_INTEGER);
        $doneSet->execute();
        @$db->exec('PRAGMA wal_checkpoint(TRUNCATE);');
        fwrite(STDERR, "backfill done: race $raceId\n");
        return 0;
    } finally {
        if ($db) $db->close();
        if ($lock) { flock($lock, LOCK_UN); fclose($lock); }
    }
}

// --- Entry points ------------------------------------------------------------
if (isset($argv[1]) && $argv[1] === '--backfill') {
    try {
        exit(atBackfill((int)($argv[2] ?? 0), $argv[3] ?? null, $argv[4] ?? null));
    } catch (Throwable $e) {
        fwrite(STDERR, 'backfill error: ' . $e->getMessage() . "\n");
        exit(1);
    }
}
if (isset($argv[1]) && $argv[1] === '--resolve') {
    try {
        $db = atDb(atStorePath());
        $raceId = (int)($argv[2] ?? 0);
        $contestId = atResolveContest($db, $raceId);
        $title = (string)($db->querySingle('SELECT title FROM airtribune_races WHERE race_id=' . $raceId) ?? '');
        echo json_encode(['race_id' => $raceId, 'contest_id' => $contestId, 'title' => $title]) . "\n";
        $db->close();
        exit(0);
    } catch (Throwable $e) {
        fwrite(STDERR, 'resolve error: ' . $e->getMessage() . "\n");
        exit(1);
    }
}

$once = isset($argv[1]) && $argv[1] === '--once';
$cliRaces = [];
$rest = array_slice($argv, $once ? 2 : 1);
foreach ($rest as $a) { $n = (int)$a; if ($n > 0) $cliRaces[] = $n; }

$dbPath = atStorePath();
$db = atDb($dbPath);
$cfgDb = atConfigDb(atConfigPath());

if ($once) {
    $cfg = atEffectiveConfig($cfgDb, $cliRaces);
    $races = $cfg['enabled'] ? ($cfg['groups'] ?? []) : $cliRaces;
    if (!$races) { echo "airtribune feed disabled (no config)\n"; exit(0); }
    $prevByAddr = [];
    $fail = 0;
    foreach ($races as $raceId) {
        try {
            [$stored, $maxEvent] = atPollRace($db, (int)$raceId, $prevByAddr, true);
            echo "race $raceId: stored $stored fixes, newest event " . gmdate('c', $maxEvent) . "\n";
        } catch (Throwable $e) {
            $fail++;
            fwrite(STDERR, "race $raceId poll failed: " . $e->getMessage() . "\n");
        }
    }
    atCheckpoint($db);
    $db->close();
    if ($cfgDb) $cfgDb->close();
    exit($fail ? 1 : 0);
}

$lockPath = sys_get_temp_dir() . '/ogn_airtribune_daemon.lock';
$lock = fopen($lockPath, 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { fwrite(STDERR, "another daemon is running\n"); exit(0); }
atHealthSet($db, ['state' => 'starting']);
// Deploying new daemon code must not need a manual kill/relaunch. Watch our
// own file, checkpoint, and re-exec in place (same PID/lock) when it changes.
$codeMtime = (int)@filemtime(__FILE__);
$nextCodeCheck = microtime(true) + 10;
$checkCode = function () use (&$codeMtime, &$nextCodeCheck, &$db, &$cfgDb, &$lock, &$lockPath, $argv): void {
    if (microtime(true) < $nextCodeCheck) return;
    $nextCodeCheck = microtime(true) + 10;
    clearstatcache(true, __FILE__);
    $mtime = (int)@filemtime(__FILE__);
    if (!$mtime || $mtime === $codeMtime) return;
    fwrite(STDERR, 'daemon code changed (mtime ' . $codeMtime . ' -> ' . $mtime . '); re-exec' . "\n");
    atCheckpoint($db);
    $db->close();
    $db = null;
    if ($cfgDb) { $cfgDb->close(); $cfgDb = null; }
    if ($lock) { flock($lock, LOCK_UN); fclose($lock); $lock = null; }
    @unlink($lockPath);
    if (function_exists('pcntl_exec')) {
        pcntl_exec(PHP_BINARY, $argv);
    }
    fwrite(STDERR, "pcntl_exec unavailable; exiting for cron relaunch\n");
    exit(0);
};
$stop = false;
if (function_exists('pcntl_async_signals')) {
    pcntl_async_signals(true);
    pcntl_signal(SIGTERM, function () use (&$stop) { $stop = true; });
    pcntl_signal(SIGINT, function () use (&$stop) { $stop = true; });
}
/** Per-race backfill windows [winStart, winEnd] (epoch seconds, winStart
 *  already shifted -1800) derived from competition rows matching the race
 *  (the same derivation --backfill with no args uses). */
function atBackfillWindows(?SQLite3 $cfgDb, array $races): array {
    $byRace = [];
    if (!$cfgDb || !$races) return $byRace;
    try {
        $rows = $cfgDb->query('SELECT starts_at, ends_at, task_json FROM competitions ORDER BY created_at DESC LIMIT 30');
        while ($r = $rows->fetchArray(SQLITE3_ASSOC)) {
            $task = json_decode((string)($r['task_json'] ?? ''), true);
            $g = (int)($task['airtribune']['group'] ?? 0);
            if (!in_array($g, $races, true)) continue;
            $ws = max(0, (int)($r['starts_at'] ?? 0) - 1800);
            if ($ws <= 0) continue;
            $we = (int)($r['ends_at'] ?? 0);
            $byRace[$g][] = [$ws, $we > 0 ? $we : $ws + 19800];
        }
    } catch (Throwable $e) {}
    return $byRace;
}

/** Spawn at most one due backfill chunk per race (detached CLI child with
 *  its own flock + progress rows; the child resumes from progress_ts).
 *  Frontier comes from airtribune_backfill so restarts resume instead of
 *  replaying whole windows; per-race timer bounds attempts to 30 min. */
function atSpawnDueBackfills(SQLite3 $db, ?SQLite3 $cfgDb, array $races, array &$nextSpawn): void {
    $nowM = microtime(true);
    $due = [];
    foreach ($races as $rid) {
        if ($nowM >= ($nextSpawn[$rid] ?? 0.0)) $due[] = $rid;
    }
    if (!$due) return;
    $windows = atBackfillWindows($cfgDb, $due);
    $now = time();
    foreach ($due as $rid) {
        $nextSpawn[$rid] = $nowM + 1800;
        $wins = $windows[$rid] ?? [];
        if (!$wins) continue;
        usort($wins, static fn($a, $b) => $a[0] <=> $b[0]);
        $frontier = 0;
        try {
            $frontier = (int)$db->querySingle('SELECT COALESCE(MAX(progress_ts),0) FROM airtribune_backfill WHERE race_id = ' . (int)$rid);
        } catch (Throwable $e) {}
        foreach ($wins as [$ws, $we]) {
            if ($now > $we + 7200) continue;
            if ($frontier >= $we - 600) continue;
            $chunkStart = max($ws, $frontier > 0 ? $frontier - 600 : $ws);
            $chunkEnd = min($we, $now, $chunkStart + 21600);
            if ($chunkEnd - $chunkStart < 60) continue;
            $log = rtrim(sys_get_temp_dir(), '/\\') . '/airtribune-backfill.log';
            $args = escapeshellarg(PHP_BINARY ?: 'php') . ' ' . escapeshellarg(__FILE__)
                . ' --backfill ' . (int)$rid . ' ' . $chunkStart . ' ' . $chunkEnd;
            fwrite(STDERR, "spawning airtribune backfill race $rid window " . gmdate('c', $chunkStart) . ' → ' . gmdate('c', $chunkEnd) . "\n");
            @exec($args . ' >> ' . escapeshellarg($log) . ' 2>&1 &');
            break;
        }
    }
}

$prevByAddr = [];
$nextPoll = [];   // race => microtime
$attempts = [];   // race => consecutive failures
$cleared = false;
$nextCfgCheck = 0.0;
$nextBfSpawn = [];   // race => microtime of next backfill spawn attempt
$desired = [];
while (!$stop) {
    $checkCode();
    $now = microtime(true);
    if ($now >= $nextCfgCheck) {
        $nextCfgCheck = $now + 10;
        $cfg = atEffectiveConfig($cfgDb, $cliRaces);
        $desired = $cfg['enabled'] ? array_values(array_filter(array_map('intval', $cfg['groups'] ?? []), static fn($g) => $g > 0)) : [];
        if (!$desired) {
            $nextPoll = []; $attempts = [];
            if (!$cleared) {
                // Clear only the live snapshot; airtribune_tracks is the
                // historical replay/results source and is kept (24 h prune).
                $db->exec('DELETE FROM airtribune_positions');
                atPrune($db);
                $cleared = true;
                fwrite(STDERR, "airtribune feed disabled; live rows cleared, history kept\n");
            }
            atHealthSet($db, [
                'state' => 'disabled', 'config_seen_at' => time(), 'groups' => '',
                'group_id' => 0, 'race_id' => 0,
                'last_error' => ($cfg['group'] ?? 0) > 0 ? 'config disabled or expired' : 'no config row',
            ]);
        } else {
            $cleared = false;
            foreach (array_keys($nextPoll) as $rid) {
                if (!in_array($rid, $desired, true)) {
                    unset($nextPoll[$rid], $attempts[$rid]);
                    fwrite(STDERR, "airtribune race $rid removed from config\n");
                }
            }
            foreach ($desired as $rid) if (!isset($nextPoll[$rid])) $nextPoll[$rid] = 0.0;
            atHealthSet($db, ['config_seen_at' => time(), 'groups' => implode(',', $desired),
                'group_id' => $desired[0], 'race_id' => $desired[0]]);
            atSpawnDueBackfills($db, $cfgDb, $desired, $nextBfSpawn);
        }
    }
    if (!$desired) { usleep(200000); continue; }
    $didWork = false;
    foreach ($desired as $raceId) {
        if (!$stop && microtime(true) >= ($nextPoll[$raceId] ?? 0.0)) {
            $didWork = true;
            try {
                [$stored] = atPollRace($db, (int)$raceId, $prevByAddr, false);
                $contestId = (int)($db->querySingle('SELECT COALESCE(contest_id,0) FROM airtribune_races WHERE race_id=' . (int)$raceId) ?? 0);
                atHealthSet($db, ['state' => 'connected', 'connected_at' => (int)($db->querySingle('SELECT connected_at FROM airtribune_health WHERE id=1') ?: time()),
                    'groups' => implode(',', $desired), 'group_id' => $desired[0], 'race_id' => $desired[0],
                    'contest_id' => $contestId, 'last_error' => '']);
                $attempts[$raceId] = 0;
                $nextPoll[$raceId] = microtime(true) + AT_POLL_SEC;
                if (getenv('OGN_AIRTIBUNE_DEBUG')) fwrite(STDERR, "race $raceId poll: $stored new fixes\n");
            } catch (Throwable $e) {
                $attempts[$raceId] = ($attempts[$raceId] ?? 0) + 1;
                $backoff = min(60, max(5, 5 * (2 ** ($attempts[$raceId] - 1))));
                $nextPoll[$raceId] = microtime(true) + $backoff;
                fwrite(STDERR, "airtribune race $raceId poll error: " . $e->getMessage() . "\n");
                atHealthSet($db, ['state' => 'error', 'last_error' => $e->getMessage(),
                    'groups' => implode(',', $desired), 'group_id' => $desired[0], 'race_id' => $desired[0]]);
            }
        }
    }
    if (!$didWork) usleep(200000);
}
atCheckpoint($db);
$db->close();
if ($cfgDb) $cfgDb->close();
fclose($lock);
@unlink($lockPath);
