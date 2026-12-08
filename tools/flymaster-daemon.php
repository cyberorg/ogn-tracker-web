<?php
/**
 * Flymaster live-feed daemon (CLI only).
 *
 * Connects to the public WebSocket used by lt.flymaster.net, decodes its
 * MessagePack ticks and writes recent positions into the `flymaster_positions`
 * table. ogn-proxy.php?live=1 merges those rows into the live packet stream as
 * APRS-shaped packets, so no app.js changes are needed.
 *
 * Run:  php tools/flymaster-daemon.php [group_id ...]
 * Stop: send SIGTERM (pcntl_signal handles it; the lock file is removed).
 * Keep one instance: flock on the lock file is the guard.
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('CLI only'); }

// --- MessagePack decoder (subset used by the Flymaster feed) -----------------
function fmUnpack(string $buf): array {
    $pos = 0; $len = strlen($buf);
    $need = function (int $n) use ($pos, $len): void {
        if ($pos + $n > $len) throw new RuntimeException('short msgpack payload');
    };
    $u8 = function () use (&$pos, $buf, $need): int { $need(1); return ord($buf[$pos++]); };
    $be = function (int $n) use (&$pos, $buf, $need): int {
        $need($n); $v = 0;
        for ($i = 0; $i < $n; $i++) $v = ($v << 8) | ord($buf[$pos++]);
        return $v;
    };
    $str = function (int $n) use (&$pos, $buf, $need): string { $need($n); $s = substr($buf, $pos, $n); $pos += $n; return $s; };
    $read = function () use (&$read, $u8, $be, $str): mixed {
        $c = $u8();
        if ($c <= 0x7f) return $c;
        if ($c >= 0xe0) return $c - 256;
        if ($c >= 0xa0 && $c <= 0xbf) return $str($c & 0x1f);
        if ($c >= 0x90 && $c <= 0x9f) { $n = $c & 0x0f; $a = []; for ($i = 0; $i < $n; $i++) $a[] = $read(); return $a; }
        if ($c >= 0x80 && $c <= 0x8f) { $n = $c & 0x0f; $m = []; for ($i = 0; $i < $n; $i++) { $k = $read(); $m[(string)$k] = $read(); } return $m; }
        switch ($c) {
            case 0xc0: return null;
            case 0xc2: return false;
            case 0xc3: return true;
            case 0xc4: return $str($u8());
            case 0xc5: return $str($be(2));
            case 0xc6: return $str($be(4));
            case 0xca: return unpack('f', strrev($str(4)))[1];
            case 0xcb: return unpack('d', strrev($str(8)))[1];
            case 0xcc: return $u8();
            case 0xcd: return $be(2);
            case 0xce: return $be(4);
            case 0xcf: return $be(8);
            case 0xd0: { $v = $u8(); return $v > 127 ? $v - 256 : $v; }
            case 0xd1: { $v = $be(2); return $v > 32767 ? $v - 65536 : $v; }
            case 0xd2: { $v = $be(4); return $v > 2147483647 ? $v - 4294967296 : $v; }
            case 0xd3: return $be(8);
            case 0xd9: return $str($u8());
            case 0xda: return $str($be(2));
            case 0xdb: return $str($be(4));
            case 0xdc: { $n = $be(2); $a = []; for ($i = 0; $i < $n; $i++) $a[] = $read(); return $a; }
            case 0xdd: { $n = $be(4); $a = []; for ($i = 0; $i < $n; $i++) $a[] = $read(); return $a; }
            case 0xde: { $n = $be(2); $m = []; for ($i = 0; $i < $n; $i++) { $k = $read(); $m[(string)$k] = $read(); } return $m; }
            case 0xdf: { $n = $be(4); $m = []; for ($i = 0; $i < $n; $i++) { $k = $read(); $m[(string)$k] = $read(); } return $m; }
        }
        throw new RuntimeException('unsupported msgpack type 0x' . dechex($c));
    };
    $out = [];
    while ($pos < $len) $out[] = $read();
    return $out;
}

// --- Minimal RFC6455 client --------------------------------------------------
final class WsClient {
    private $sock = null;
    private string $buf = '';
    public function __construct(private string $host, private int $port, private int $timeout = 10) {}
    public function connect(): void {
        $ctx = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
        $sock = @stream_socket_client("ssl://{$this->host}:{$this->port}", $errno, $err, $this->timeout, STREAM_CLIENT_CONNECT, $ctx);
        if (!$sock) throw new RuntimeException("connect failed: $errno $err");
        stream_set_timeout($sock, $this->timeout);
        stream_set_blocking($sock, true);
        $key = base64_encode(random_bytes(16));
        $req = "GET / HTTP/1.1\r\nHost: {$this->host}:{$this->port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            . "Sec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\nOrigin: https://lt.flymaster.net\r\n\r\n";
        fwrite($sock, $req);
        $head = '';
        while (strpos($head, "\r\n\r\n") === false) {
            $chunk = fread($sock, 1024);
            if ($chunk === '' || $chunk === false) break;
            $head .= $chunk;
        }
        if (!preg_match('#^HTTP/1\.[01] 101 #', $head)) throw new RuntimeException('websocket handshake rejected');
        $this->sock = $sock;
        $this->buf = substr($head, strpos($head, "\r\n\r\n") + 4);
    }
    public function sendText(string $text): void {
        $payload = $text; $n = strlen($payload);
        $head = chr(0x81);
        if ($n < 126) $head .= chr(0x80 | $n);
        elseif ($n < 65536) $head .= chr(0x80 | 126) . pack('n', $n);
        else $head .= chr(0x80 | 127) . pack('J', $n);
        $mask = random_bytes(4);
        $masked = '';
        for ($i = 0; $i < $n; $i++) $masked .= $payload[$i] ^ $mask[$i % 4];
        fwrite($this->sock, $head . $mask . $masked);
    }
    /** @return array{0:int,1:string}|null */
    public function nextFrame(int $maxWaitUs = 300000): ?array {
        $deadline = microtime(true) + $maxWaitUs / 1e6;
        while (true) {
            if (strlen($this->buf) >= 2) {
                $b0 = ord($this->buf[0]); $b1 = ord($this->buf[1]);
                $fin = ($b0 & 0x80) !== 0; $op = $b0 & 0x0f; $masked = ($b1 & 0x80) !== 0;
                $len = $b1 & 0x7f; $off = 2;
                if ($len === 126) { if (strlen($this->buf) < 4) goto read_more; $len = unpack('n', substr($this->buf, 2, 2))[1]; $off = 4; }
                elseif ($len === 127) { if (strlen($this->buf) < 10) goto read_more; $len = unpack('J', substr($this->buf, 2, 8))[1]; $off = 10; }
                $mask = '';
                if ($masked) { if (strlen($this->buf) < $off + 4) goto read_more; $mask = substr($this->buf, $off, 4); $off += 4; }
                if (strlen($this->buf) < $off + $len) goto read_more;
                $payload = substr($this->buf, $off, $len);
                $this->buf = substr($this->buf, $off + $len);
                if ($mask !== '') { $u = ''; for ($i = 0; $i < $len; $i++) $u .= $payload[$i] ^ $mask[$i % 4]; $payload = $u; }
                if ($op === 0x9) { $this->pong($payload); continue; }
                if ($op === 0x8) throw new RuntimeException('server closed websocket');
                if ($op === 0x1 || $op === 0x2 || $op === 0x0) return [$op, $payload];
                continue;
            }
            read_more:
            if (microtime(true) >= $deadline) return null;
            $r = [$this->sock]; $w = null; $e = null;
            $n = @stream_select($r, $w, $e, 0, 200000);
            if ($n > 0) {
                $chunk = fread($this->sock, 65536);
                if ($chunk === '' || $chunk === false) throw new RuntimeException('websocket read failed');
                $this->buf .= $chunk;
            }
        }
    }
    private function pong(string $payload): void {
        $n = strlen($payload);
        $head = chr(0x8a) . ($n < 126 ? chr(0x80 | $n) : chr(0x80 | 126) . pack('n', $n));
        $mask = random_bytes(4); $m = '';
        for ($i = 0; $i < $n; $i++) $m .= $payload[$i] ^ $mask[$i % 4];
        fwrite($this->sock, $head . $mask . $m);
    }
    public function close(): void { if ($this->sock) fclose($this->sock); $this->sock = null; }
}

// --- Storage ----------------------------------------------------------------
function fmDbPath(): string {
    $env = getenv('OGN_FLYMASTER_DB');
    if ($env) return $env;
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
// Flymaster owns its own SQLite file so the collector stays the only writer to
// the main DB. The per-task config still lives in the main DB and is read-only
// from here (proxy writes it; no cross-process write contention).
function fmStorePath(): string {
    $env = getenv('OGN_FLYMASTER_DB');
    if ($env) return $env; // explicit override: one file for both stores (tests)
    return dirname(fmDbPath()) . '/ogn-flymaster.sqlite';
}
function fmConfigPath(): string {
    $env = getenv('OGN_FLYMASTER_DB');
    if ($env) return $env;
    return fmDbPath();
}
function fmConfigDb(string $path): ?SQLite3 {
    if (!is_file($path)) return null;
    try {
        $db = new SQLite3($path, SQLITE3_OPEN_READONLY);
        $db->busyTimeout(5000);
        if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) { $db->close(); return null; }
        return $db;
    } catch (Throwable $e) { return null; }
}
function fmDb(string $path): SQLite3 {
    $db = new SQLite3($path, SQLITE3_OPEN_READWRITE | SQLITE3_OPEN_CREATE);
    $db->busyTimeout(5000);
    $db->exec('PRAGMA journal_mode=WAL;');
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_positions (
        address TEXT PRIMARY KEY, name TEXT, lat REAL, lon REAL, alt REAL, agl REAL,
        speed REAL, bearing REAL, vario REAL, status INTEGER, ts_ms INTEGER, group_id INTEGER)');
    $cols = $db->query('PRAGMA table_info(flymaster_positions)');
    $hasStatus = false;
    while ($col = $cols->fetchArray(SQLITE3_ASSOC)) if ($col['name'] === 'status') $hasStatus = true;
    if (!$hasStatus) { try { $db->exec('ALTER TABLE flymaster_positions ADD COLUMN status INTEGER'); } catch (Throwable $e) {} }
    $db->exec('CREATE INDEX IF NOT EXISTS idx_flymaster_ts ON flymaster_positions(ts_ms)');
    // Separate append-only history for the server results scan (the live table
    // keeps only the newest fix). One point per 20 s, pruned to 24 h.
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_tracks (address TEXT, lat REAL, lon REAL, alt REAL, ts_ms INTEGER)');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_fmtracks_ts ON flymaster_tracks(ts_ms)');
    return $db;
}
function fmStore(SQLite3 $db, array $msg, array &$pilots, int $groupId, int $playDelay): void {
    $type = (string)($msg['type'] ?? '');
    if ($type === 'pilot_list' && is_array($msg['pilots'] ?? null)) {
        foreach ($msg['pilots'] as $p) {
            if (is_array($p) && isset($p['sn'])) $pilots[(string)$p['sn']] = (string)($p['nm'] ?? ('Flymaster ' . $p['sn']));
        }
        return;
    }
    if ($type !== 'tick' || !is_array($msg['markers'] ?? null)) return;
    // Flymaster timestamps are seconds since 2000-01-01; the group adds a
    // deliberate play-out delay (groupi.php play_delay, default 240 s).
    $ts = ((int)($msg['tstamp'] ?? 0) + 946684800 + $playDelay) * 1000;
    $st = $db->prepare('INSERT INTO flymaster_positions
        (address,name,lat,lon,alt,agl,speed,bearing,vario,status,ts_ms,group_id)
        VALUES (:a,:n,:lat,:lon,:alt,:agl,:spd,:brg,:var,:st,:ts,:g)
        ON CONFLICT(address) DO UPDATE SET name=excluded.name, lat=excluded.lat, lon=excluded.lon,
        alt=excluded.alt, agl=excluded.agl, speed=excluded.speed, bearing=excluded.bearing,
        vario=excluded.vario, status=excluded.status, ts_ms=excluded.ts_ms, group_id=excluded.group_id');
    foreach ($msg['markers'] as $m) {
        if (!is_array($m) || count($m) < 9) continue;
        $sn = (string)($m[1] ?? '');
        $lat = (float)$m[2] / 6e4; $lon = (float)$m[3] / 6e4;
        if ($sn === '' || abs($lat) > 90 || abs($lon) > 180 || ($lat == 0 && $lon == 0)) continue;
        $st->bindValue(':a', 'fly' . $groupId . '_' . $sn . 'X');
        $st->bindValue(':n', $pilots[$sn] ?? ('Flymaster ' . $sn));
        $st->bindValue(':lat', $lat); $st->bindValue(':lon', $lon);
        $st->bindValue(':alt', (float)($m[4] ?? 0)); $st->bindValue(':agl', (float)($m[5] ?? 0));
        $st->bindValue(':spd', (float)($m[6] ?? 0)); $st->bindValue(':brg', (float)($m[7] ?? 0));
        $st->bindValue(':var', (float)($m[8] ?? 0));
        $st->bindValue(':st', isset($m[12]) && $m[12] !== '' ? (int)$m[12] : null, SQLITE3_INTEGER);
        $st->bindValue(':ts', $ts, SQLITE3_INTEGER);
        $st->bindValue(':g', $groupId, SQLITE3_INTEGER);
        $st->execute();
        // Append to the results history at most once per second per aircraft.
        static $lastTrackMs = [];
        $addr = 'fly' . $groupId . '_' . $sn . 'X';
        if (!isset($lastTrackMs[$addr]) || $ts - $lastTrackMs[$addr] >= 1000) {
            $lastTrackMs[$addr] = $ts;
            $ht = $db->prepare('INSERT INTO flymaster_tracks (address,lat,lon,alt,ts_ms) VALUES (:a,:lat,:lon,:alt,:ts)');
            $ht->bindValue(':a', $addr); $ht->bindValue(':lat', $lat); $ht->bindValue(':lon', $lon);
            $ht->bindValue(':alt', (float)($m[4] ?? 0)); $ht->bindValue(':ts', $ts, SQLITE3_INTEGER);
            $ht->execute();
        }
    }
    static $lastPrune = 0;
    if (time() - $lastPrune > 60) {
        $lastPrune = time();
        $db->exec('DELETE FROM flymaster_tracks WHERE ts_ms < ' . (($lastPrune - 86400) * 1000));
    }
}

// --- Main loop ---------------------------------------------------------------
// Per-task config written by the competitions panel (meta.flymaster_config).
// Null means no config has been written yet: fall back to the CLI group.
function fmConfig(?SQLite3 $db): ?array {
    if ($db === null) return null;
    if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) return null;
    $raw = @$db->querySingle("SELECT value FROM meta WHERE key='flymaster_config'");
    if (!is_string($raw)) return null;
    $j = json_decode($raw, true);
    if (!is_array($j)) return null;
    $group = (int)($j['group'] ?? 0);
    $savedAt = (int)($j['saved_at'] ?? 0);
    $endsAt = (int)($j['ends_at'] ?? 0);
    $fresh = $savedAt > 0 && time() - $savedAt <= 86400;
    $open = $endsAt <= 0 || time() <= $endsAt;
    return ['enabled' => !empty($j['enabled']) && $group > 0 && $fresh && $open, 'group' => $group];
}

// No config row means the feed is OFF; an explicit env var is only a manual
// override for testing, not a default subscription.
function fmEffectiveConfig(?SQLite3 $db, int $cliGroup): array {
    $cfg = fmConfig($db);
    if ($cfg !== null) return $cfg;
    $env = getenv('OGN_FLYMASTER_GROUP');
    if ($env && ctype_digit($env) && (int)$env > 0) return ['enabled' => true, 'group' => (int)$env];
    return ['enabled' => false, 'group' => 0];
}

$cliGroups = array_slice($argv, 1) ?: [8104];
$cliGroups = array_values(array_filter(array_map('intval', $cliGroups)));
if (!$cliGroups) { fwrite(STDERR, "no group ids\n"); exit(1); }
$cliGroup = $cliGroups[0];
$dbPath = fmStorePath();
$db = fmDb($dbPath);
$cfgDb = fmConfigDb(fmConfigPath());
$lockPath = sys_get_temp_dir() . '/ogn_flymaster_daemon.lock';
$lock = fopen($lockPath, 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { fwrite(STDERR, "another daemon is running\n"); exit(0); }
$stop = false;
if (function_exists('pcntl_async_signals')) {
    pcntl_async_signals(true);
    pcntl_signal(SIGTERM, function () use (&$stop) { $stop = true; });
    pcntl_signal(SIGINT, function () use (&$stop) { $stop = true; });
}
$pilots = [];
$attempt = 0;
$activeGroup = 0; $playDelay = 240; $cleared = false;
while (!$stop) {
    $cfg = fmEffectiveConfig($cfgDb, $cliGroup);
    if (!$cfg['enabled']) {
        if (!$cleared) {
            $db->exec('DELETE FROM flymaster_positions');
            $db->exec('DELETE FROM flymaster_tracks');
            $cleared = true;
            fwrite(STDERR, "flymaster feed disabled; rows cleared\n");
        }
        $pilots = []; $activeGroup = 0;
        sleep(5);
        continue;
    }
    $cleared = false;
    if ($activeGroup !== $cfg['group']) {
        $activeGroup = $cfg['group'];
        $pilots = [];
        $playDelay = 240;
        $meta = @file_get_contents('https://lb.flymaster.net/groupi.php?grp=' . $activeGroup, false, stream_context_create(['http' => ['timeout' => 6]]));
        if ($meta !== false) { $j = json_decode($meta, true); if (is_array($j) && isset($j['play_delay'])) $playDelay = (int)$j['play_delay']; }
        fwrite(STDERR, 'flymaster group ' . $activeGroup . ' (delay ' . $playDelay . "s)\n");
    }
    $ws = null;
    $reconfigure = false;
    $nextCfgCheck = microtime(true) + 10;
    try {
        $ws = new WsClient('lb.flymaster.net', 8081);
        $ws->connect();
        $ws->sendText(json_encode(['group_id' => $activeGroup, 'd' => 0]));
        $attempt = 0;
        fwrite(STDERR, 'connected to flymaster group ' . $activeGroup . "\n");
        $fragment = '';
        while (!$stop && !$reconfigure) {
            $frame = $ws->nextFrame(300000);
            if ($frame === null) {
                if (microtime(true) >= $nextCfgCheck) {
                    $nextCfgCheck = microtime(true) + 10;
                    $nowCfg = fmEffectiveConfig($cfgDb, $cliGroup);
                    if (!$nowCfg['enabled'] || $nowCfg['group'] !== $activeGroup) $reconfigure = true;
                }
                continue;
            }
            [$op, $payload] = $frame;
            if ($op === 0x0) { $fragment .= $payload; $payload = $fragment; }
            elseif ($op !== 0x0 && $fragment !== '') { $payload = $fragment . $payload; $fragment = ''; }
            $pilotsBefore = count($pilots);
            foreach (fmUnpack($payload) as $msg) {
                if (is_array($msg)) {
                    if (getenv('OGN_FLYMASTER_DEBUG')) fwrite(STDERR, 'msg ' . (string)($msg['type'] ?? '?') . ' bytes=' . strlen($payload) . "\n");
                    fmStore($db, $msg, $pilots, $activeGroup, $playDelay);
                }
            }
            if (count($pilots) !== $pilotsBefore) fwrite(STDERR, 'pilots: ' . count($pilots) . "\n");
            if (microtime(true) >= $nextCfgCheck) {
                $nextCfgCheck = microtime(true) + 10;
                $nowCfg = fmEffectiveConfig($cfgDb, $cliGroup);
                if (!$nowCfg['enabled'] || $nowCfg['group'] !== $activeGroup) $reconfigure = true;
            }
        }
    } catch (Throwable $e) {
        fwrite(STDERR, 'feed error: ' . $e->getMessage() . "\n");
        $attempt++;
        $sleep = min(30, max(1, 2 ** $attempt));
        for ($i = 0; $i < $sleep && !$stop; $i++) sleep(1);
    } finally {
        if ($ws) $ws->close();
    }
}
$db->close();
if ($cfgDb) $cfgDb->close();
fclose($lock);
@unlink($lockPath);
