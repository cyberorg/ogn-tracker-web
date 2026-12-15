<?php
declare(strict_types=1);
/**
 * CLI harness for the competition scoring parity gate.
 *
 * Seeds a scratch SQLite DB with the fixture tracks, then runs the REAL
 * ogn-proxy.php competition_build_results endpoint against it (copied to a
 * scratch dir so its __DIR__-relative DB path resolves to the scratch file)
 * and lets the endpoint's JSON response land on stdout.
 *
 * Usage: php scoring-parity.php <fixtures.json> <taskKey>
 * Env:   OGN_COMP_ADMIN_TOKEN must match the token used below.
 * Invoked by scoring-parity.test.mjs (which passes the token via env).
 */
if (PHP_SAPI !== 'cli') { exit('CLI only'); }

$fixturesPath = (string)($argv[1] ?? '');
$taskKey = (string)($argv[2] ?? '');
if ($fixturesPath === '' || $taskKey === '') { fwrite(STDERR, "usage: scoring-parity.php <fixtures.json> <taskKey>\n"); exit(2); }
$fx = json_decode((string)file_get_contents($fixturesPath), true);
if (!is_array($fx) || !isset($fx['tasks'][$taskKey], $fx['tracks'][$taskKey])) { fwrite(STDERR, "bad fixtures\n"); exit(2); }

$repo = dirname(__DIR__, 2);
$scratch = sys_get_temp_dir() . '/ogn-parity-' . getmypid();
if (!is_dir($scratch . '/app')) @mkdir($scratch . '/app', 0777, true);
copy($repo . '/ogn-proxy.php', $scratch . '/app/ogn-proxy.php');
copy($repo . '/ogn-sounding.php', $scratch . '/app/ogn-sounding.php');
copy($repo . '/track-resample.php', $scratch . '/app/track-resample.php');
// The copied proxy resolves its DB at __DIR__ . '/../ogn-live.sqlite'.
$dbPath = $scratch . '/ogn-live.sqlite';
@unlink($dbPath);

$db = new SQLite3($dbPath);
$db->exec('CREATE TABLE tracks (id TEXT NOT NULL, ts INTEGER NOT NULL, lat REAL, lon REAL, alt REAL, PRIMARY KEY (id, ts))');
$db->exec('CREATE TABLE aircraft (id TEXT PRIMARY KEY, ddb_id TEXT, timestamp INTEGER)');
$db->exec('CREATE TABLE competitions (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, task_json TEXT NOT NULL, task_hash TEXT,
    center_lat REAL, center_lon REAL, bounds_json TEXT, starts_at INTEGER NOT NULL, ends_at INTEGER,
    turnpoint_count INTEGER, distance_km REAL, pilot_overrides_json TEXT, created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, delete_token_hash TEXT, source TEXT)');

$task = $fx['tasks'][$taskKey];
$id = 'parity-' . $taskKey;
$startsAt = (int)floor(((float)$task['sssEpochMs']) / 1000);
// Roster fixtures (fx.roster[taskKey]): fly* addresses are Flymaster-fed
// pilots — seed them into the scratch Flymaster DB (tracks + pilot_list
// names), exactly as the daemon would; everything else stays in OGN tracks.
$rosterFx = is_array($fx['roster'][$taskKey] ?? null) ? $fx['roster'][$taskKey] : null;
$ins = $db->prepare('INSERT INTO tracks (id, ts, lat, lon, alt) VALUES (:id, :ts, :lat, :lon, :alt)');
$fmTrackRows = [];
foreach ($fx['tracks'][$taskKey] as $addr => $samples) {
    $isFly = $rosterFx !== null && preg_match('/^fly\d+_/i', (string)$addr);
    foreach ($samples as $s) {
        if ($isFly) {
            $fmTrackRows[] = [(string)$addr, (float)$s['lat'], (float)$s['lon'], (float)($s['altM'] ?? 0), (int)floor((float)$s['tsMs'])]; // flymaster_tracks.ts_ms is milliseconds
            continue;
        }
        $ins->bindValue(':id', (string)$addr, SQLITE3_TEXT);
        $ins->bindValue(':ts', (int)floor(((float)$s['tsMs']) / 1000), SQLITE3_INTEGER);
        $ins->bindValue(':lat', (float)$s['lat'], SQLITE3_FLOAT);
        $ins->bindValue(':lon', (float)$s['lon'], SQLITE3_FLOAT);
        $ins->bindValue(':alt', (float)($s['altM'] ?? 0), SQLITE3_FLOAT);
        $ins->execute();
    }
}
if ($rosterFx !== null) {
    // The copied proxy resolves its Flymaster DB at dirname(main DB)/ogn-flymaster.sqlite.
    $fmDb = new SQLite3($scratch . '/ogn-flymaster.sqlite');
    $fmDb->exec('CREATE TABLE flymaster_names (sn TEXT PRIMARY KEY, name TEXT, group_id INTEGER, updated_at INTEGER, icon TEXT, comp_no INTEGER)');
    // MT-4a roster table: the builder prefers it over flymaster_names, so
    // seed both with the same pilots to exercise the preferred path.
    $fmDb->exec('CREATE TABLE flymaster_roster (group_id INTEGER NOT NULL, sn TEXT NOT NULL, name TEXT, icon TEXT, comp_no INTEGER, seen_at INTEGER, PRIMARY KEY(group_id, sn))');
    $fmDb->exec('CREATE TABLE flymaster_positions (address TEXT PRIMARY KEY, name TEXT, lat REAL, lon REAL, alt REAL, agl REAL, speed REAL, bearing REAL, vario REAL, status INTEGER, ts_ms INTEGER, group_id INTEGER)');
    $fmDb->exec('CREATE TABLE flymaster_tracks (address TEXT, lat REAL, lon REAL, alt REAL, ts_ms INTEGER, speed REAL, bearing REAL, vario REAL)');
    // Mirror the daemon's upsert (ON CONFLICT(sn) DO UPDATE): with serial
    // 111 seeded in both groups, the names row ends up under the LAST group
    // (7198) — only the roster table keeps both, which is what locks the
    // builder's flymaster_roster preference.
    $nm = $fmDb->prepare('INSERT INTO flymaster_names (sn, name, group_id, updated_at, icon, comp_no) VALUES (:sn, :name, :g, 0, :icon, :ci)
        ON CONFLICT(sn) DO UPDATE SET name=excluded.name, group_id=excluded.group_id, icon=excluded.icon, comp_no=excluded.comp_no');
    $rm = $fmDb->prepare('INSERT INTO flymaster_roster (group_id, sn, name, icon, comp_no, seen_at) VALUES (:g, :sn, :name, :icon, :ci, 0)');
    foreach (($rosterFx['pilots'] ?? []) as $pl) {
        $nm->bindValue(':sn', (string)($pl['sn'] ?? ''), SQLITE3_TEXT);
        $nm->bindValue(':name', (string)($pl['name'] ?? ''), SQLITE3_TEXT);
        $nm->bindValue(':g', (int)($pl['group_id'] ?? 0), SQLITE3_INTEGER);
        $nm->bindValue(':icon', (string)($pl['icon'] ?? ''), SQLITE3_TEXT);
        $nm->bindValue(':ci', (int)($pl['ci'] ?? 0), SQLITE3_INTEGER);
        $nm->execute();
        $rm->bindValue(':g', (int)($pl['group_id'] ?? 0), SQLITE3_INTEGER);
        $rm->bindValue(':sn', (string)($pl['sn'] ?? ''), SQLITE3_TEXT);
        $rm->bindValue(':name', (string)($pl['name'] ?? ''), SQLITE3_TEXT);
        $rm->bindValue(':icon', (string)($pl['icon'] ?? ''), SQLITE3_TEXT);
        $rm->bindValue(':ci', (int)($pl['ci'] ?? 0), SQLITE3_INTEGER);
        $rm->execute();
    }
    $ft = $fmDb->prepare('INSERT INTO flymaster_tracks (address, lat, lon, alt, ts_ms) VALUES (:a, :lat, :lon, :alt, :ts)');
    foreach ($fmTrackRows as $row) {
        $ft->bindValue(':a', $row[0], SQLITE3_TEXT);
        $ft->bindValue(':lat', $row[1], SQLITE3_FLOAT);
        $ft->bindValue(':lon', $row[2], SQLITE3_FLOAT);
        $ft->bindValue(':alt', $row[3], SQLITE3_FLOAT);
        $ft->bindValue(':ts', $row[4], SQLITE3_INTEGER);
        $ft->execute();
    }
    $fmDb->close();
}
$st = $db->prepare('INSERT INTO competitions (id, name, task_json, task_hash, starts_at, turnpoint_count, distance_km, created_at, expires_at, delete_token_hash, source)
    VALUES (:id, :name, :task, :hash, :starts_at, :tps, :dist, :created, :expires, \'\', \'parity\')');
$st->bindValue(':id', $id, SQLITE3_TEXT);
$st->bindValue(':name', (string)$task['name'], SQLITE3_TEXT);
$st->bindValue(':task', (string)json_encode($task, JSON_UNESCAPED_SLASHES), SQLITE3_TEXT);
$st->bindValue(':hash', 'parity-' . $taskKey, SQLITE3_TEXT);
$st->bindValue(':starts_at', $startsAt, SQLITE3_INTEGER);
$st->bindValue(':tps', count($task['turnpoints'] ?? []), SQLITE3_INTEGER);
$st->bindValue(':dist', (float)($task['distanceKm'] ?? 0), SQLITE3_FLOAT);
$st->bindValue(':created', time(), SQLITE3_INTEGER);
$st->bindValue(':expires', time() + 86400, SQLITE3_INTEGER);
$st->execute();
$db->close();

// After the endpoint exits, dump the snapshot blob from the scratch DB as a
// second JSON line (marker-separated) for the node-side series comparison.
register_shutdown_function(static function () use ($dbPath, $taskKey) {
    try {
        $c = new SQLite3($dbPath, SQLITE3_OPEN_READONLY);
        $st = $c->prepare("SELECT snapshot_bin FROM competitions WHERE id = :id LIMIT 1");
        $st->bindValue(':id', 'parity-' . $taskKey, SQLITE3_TEXT);
        $blob = $st->execute()->fetchArray(SQLITE3_ASSOC)['snapshot_bin'] ?? null;
        if (!is_string($blob) || strlen($blob) < 4) {
            echo "\n__SNAPSHOT_JSON__\n" . json_encode(['present' => false]) . "\n";
            return;
        }
        $hlen = (int)unpack('V', substr($blob, 0, 4))[1];
        $hdr = json_decode(substr($blob, 4, $hlen), true);
        $B = (int)($hdr['buckets'] ?? 0);
        $P = count($hdr['pilots'] ?? []);
        $base = 4 + $hlen;
        $pilots = [];
        foreach (($hdr['pilots'] ?? []) as $i => $h) {
            $pilots[(string)$h['k']] = [
                'h' => $h,
                'made' => array_values(unpack('g*', substr($blob, $base + $i * $B * 4, $B * 4))),
                'tp' => array_values(unpack('C*', substr($blob, $base + $P * $B * 4 + $i * $B, $B))),
                'st' => array_values(unpack('C*', substr($blob, $base + $P * $B * 5 + $i * $B, $B))),
            ];
        }
        echo "\n__SNAPSHOT_JSON__\n" . json_encode([
            'present' => true, 'startBucket' => $hdr['startBucket'] ?? null, 'buckets' => $B,
            'flagged' => $hdr['flagged'] ?? [], 'pilots' => $pilots,
        ]) . "\n";
    } catch (Throwable $e) {
        echo "\n__SNAPSHOT_JSON__\n" . json_encode(['present' => false, 'error' => $e->getMessage()]) . "\n";
    }
});

$_SERVER['REQUEST_METHOD'] = 'POST';
$_GET = ['competition_build_results' => '1', 'id' => $id, 'token' => 'parity-admin-token'];
chdir($scratch . '/app');
require $scratch . '/app/ogn-proxy.php';
// The endpoint exits by itself; this line is unreachable in practice.
