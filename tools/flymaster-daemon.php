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
    $need = function (int $n) use (&$pos, $len): void {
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
    /** Wait until one of the given stream sets is ready or the deadline passes. */
    private function waitIo(float $deadline, ?array &$r, ?array &$w): bool {
        while (true) {
            $rem = $deadline - microtime(true);
            if ($rem <= 0) return false;
            $rr = $r; $ww = $w; $ee = null;
            $n = @stream_select($rr, $ww, $ee, (int)$rem, (int)(($rem - floor($rem)) * 1e6));
            if ($n === false) return false;
            if ($n > 0) { $r = $rr; $w = $ww; return true; }
        }
    }
    private function writeAll(string $data, float $deadline): void {
        while ($data !== '') {
            $r = null; $w = [$this->sock];
            if (!$this->waitIo($deadline, $r, $w)) throw new RuntimeException('write timeout');
            $n = @fwrite($this->sock, $data);
            if ($n === false) throw new RuntimeException('write failed');
            $data = substr($data, $n);
        }
    }
    public function connect(): void {
        // Non-blocking connect + TLS handshake: the old blocking ssl://
        // stream_socket_client could stall the shared event loop for up to
        // the timeout on every reconnect of a dead group.
        $ctx = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
        $sock = @stream_socket_client("tcp://{$this->host}:{$this->port}", $errno, $err, $this->timeout,
            STREAM_CLIENT_CONNECT | STREAM_CLIENT_ASYNC_CONNECT, $ctx);
        if (!$sock) throw new RuntimeException("connect failed: $errno $err");
        $this->sock = $sock;
        stream_set_blocking($sock, false);
        $deadline = microtime(true) + $this->timeout;
        $r = null; $w = [$sock];
        if (!$this->waitIo($deadline, $r, $w)) throw new RuntimeException('connect timeout');
        // enable_crypto returns 0 while the handshake needs more I/O.
        while (($ok = @stream_socket_enable_crypto($sock, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) === 0) {
            $r = [$sock]; $w = [$sock];
            if (!$this->waitIo($deadline, $r, $w)) throw new RuntimeException('tls timeout');
        }
        if ($ok !== true) throw new RuntimeException('tls handshake failed');
        $key = base64_encode(random_bytes(16));
        $req = "GET / HTTP/1.1\r\nHost: {$this->host}:{$this->port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            . "Sec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\nOrigin: https://lt.flymaster.net\r\n\r\n";
        $this->writeAll($req, $deadline);
        $head = '';
        while (strpos($head, "\r\n\r\n") === false) {
            $r = [$sock]; $w = null;
            if (!$this->waitIo($deadline, $r, $w)) throw new RuntimeException('handshake timeout');
            $chunk = fread($sock, 4096);
            if ($chunk === '' || $chunk === false) throw new RuntimeException('handshake read failed');
            $head .= $chunk;
        }
        if (!preg_match('#^HTTP/1\.[01] 101 #', $head)) throw new RuntimeException('websocket handshake rejected');
        $this->buf = substr($head, strpos($head, "\r\n\r\n") + 4);
        // Session reads keep the old blocking semantics: a non-blocking TLS
        // read can return '' when a record is only half available.
        stream_set_blocking($sock, true);
        stream_set_timeout($sock, $this->timeout);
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
        $this->writeAll($head . $mask . $masked, microtime(true) + $this->timeout);
    }
    public function socket() { return $this->sock; }
    /** One select+read attempt; true when a chunk was appended to the buffer. */
    public function fillOnce(int $waitUs = 0): bool {
        if (!$this->sock) throw new RuntimeException('websocket not connected');
        $r = [$this->sock]; $w = null; $e = null;
        $n = @stream_select($r, $w, $e, 0, $waitUs);
        if ($n > 0) {
            $chunk = fread($this->sock, 65536);
            if ($chunk === '' || $chunk === false) throw new RuntimeException('websocket read failed');
            $this->buf .= $chunk;
            return true;
        }
        return false;
    }
    /** Parse one complete frame out of the buffer, or null when incomplete.
     *  Ping frames are answered inline; the multi-group loop drains this. */
    public function frameIfReady(): ?array {
        while (strlen($this->buf) >= 2) {
            $b0 = ord($this->buf[0]); $b1 = ord($this->buf[1]);
            $op = $b0 & 0x0f; $masked = ($b1 & 0x80) !== 0;
            $len = $b1 & 0x7f; $off = 2;
            if ($len === 126) { if (strlen($this->buf) < 4) return null; $len = unpack('n', substr($this->buf, 2, 2))[1]; $off = 4; }
            elseif ($len === 127) { if (strlen($this->buf) < 10) return null; $len = unpack('J', substr($this->buf, 2, 8))[1]; $off = 10; }
            $mask = '';
            if ($masked) { if (strlen($this->buf) < $off + 4) return null; $mask = substr($this->buf, $off, 4); $off += 4; }
            if (strlen($this->buf) < $off + $len) return null;
            $payload = substr($this->buf, $off, $len);
            $this->buf = substr($this->buf, $off + $len);
            if ($mask !== '') { $u = ''; for ($i = 0; $i < $len; $i++) $u .= $payload[$i] ^ $mask[$i % 4]; $payload = $u; }
            if ($op === 0x9) { $this->pong($payload); continue; }
            if ($op === 0x8) throw new RuntimeException('server closed websocket');
            if ($op === 0x1 || $op === 0x2 || $op === 0x0) return [$op, $payload];
        }
        return null;
    }
    /** @return array{0:int,1:string}|null */
    public function nextFrame(int $maxWaitUs = 300000): ?array {
        $deadline = microtime(true) + $maxWaitUs / 1e6;
        while (true) {
            $frame = $this->frameIfReady();
            if ($frame !== null) return $frame;
            if (microtime(true) >= $deadline) return null;
            $this->fillOnce(200000);
        }
    }
    private function pong(string $payload): void {
        $n = strlen($payload);
        $head = chr(0x8a) . ($n < 126 ? chr(0x80 | $n) : chr(0x80 | 126) . pack('n', $n));
        $mask = random_bytes(4); $m = '';
        for ($i = 0; $i < $n; $i++) $m .= $payload[$i] ^ $mask[$i % 4];
        $this->writeAll($head . $mask . $m, microtime(true) + $this->timeout);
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
        speed REAL, bearing REAL, vario REAL, status INTEGER, ts_ms INTEGER, group_id INTEGER, recv_ms INTEGER)');
    // pilot_list names must survive a replay/backfill: the live positions table
    // only keeps the newest snapshot per address, so most pilots never appear.
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_names (
        sn TEXT PRIMARY KEY, name TEXT, group_id INTEGER, updated_at INTEGER, icon TEXT, comp_no INTEGER)');
    $cols = $db->query('PRAGMA table_info(flymaster_positions)');
    $hasStatus = false; $hasRecv = false;
    while ($col = $cols->fetchArray(SQLITE3_ASSOC)) {
        if ($col['name'] === 'status') $hasStatus = true;
        if ($col['name'] === 'recv_ms') $hasRecv = true;
    }
    if (!$hasStatus) { try { $db->exec('ALTER TABLE flymaster_positions ADD COLUMN status INTEGER'); } catch (Throwable $e) {} }
    // recv_ms = daemon wall time when this fix was received (live path only).
    // Displayed "last seen" ages use it so play_delay groups do not read as
    // permanently minutes-old; ts_ms stays the event time for scoring.
    if (!$hasRecv) { try { $db->exec('ALTER TABLE flymaster_positions ADD COLUMN recv_ms INTEGER'); } catch (Throwable $e) {} }
    $ncols = $db->query('PRAGMA table_info(flymaster_names)');
    $hasIcon = false; $hasCompNo = false;
    while ($col = $ncols->fetchArray(SQLITE3_ASSOC)) {
        if ($col['name'] === 'icon') $hasIcon = true;
        if ($col['name'] === 'comp_no') $hasCompNo = true;
    }
    if (!$hasIcon) { try { $db->exec('ALTER TABLE flymaster_names ADD COLUMN icon TEXT'); } catch (Throwable $e) {} }
    // pilot_list "ci" = race-assigned competition number (0 = not entered):
    // distinguishes entered pilots with an unset profile name from stray
    // anonymous devices sharing the group feed (name-based roster filters
    // alone cannot).
    if (!$hasCompNo) { try { $db->exec('ALTER TABLE flymaster_names ADD COLUMN comp_no INTEGER'); } catch (Throwable $e) {} }
    $db->exec('CREATE INDEX IF NOT EXISTS idx_flymaster_ts ON flymaster_positions(ts_ms)');
    // Separate append-only history for the server results scan (the live table
    // keeps only the newest fix). One point per 20 s, pruned to 24 h.
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_tracks (address TEXT, lat REAL, lon REAL, alt REAL, ts_ms INTEGER, speed REAL, bearing REAL, vario REAL)');
    // History rows written before this column existed keep NULL speed/bearing/
    // vario; consumers must treat NULL as "unknown", never as 0.
    $tcols = $db->query('PRAGMA table_info(flymaster_tracks)');
    $have = [];
    while ($col = $tcols->fetchArray(SQLITE3_ASSOC)) $have[$col['name']] = true;
    foreach (['speed' => 'REAL', 'bearing' => 'REAL', 'vario' => 'REAL'] as $cn => $ct) {
        if (empty($have[$cn])) { try { $db->exec("ALTER TABLE flymaster_tracks ADD COLUMN $cn $ct"); } catch (Throwable $e) {} }
    }
    $db->exec('CREATE INDEX IF NOT EXISTS idx_fmtracks_ts ON flymaster_tracks(ts_ms)');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_fmtracks_addr_ts ON flymaster_tracks(address, ts_ms)');
    // Multi-group roster (MT-4a): (group_id, sn) is the source of truth per
    // class; flymaster_names above stays for the legacy sn-keyed consumers.
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_roster (
        group_id INTEGER NOT NULL, sn TEXT NOT NULL, name TEXT, icon TEXT,
        comp_no INTEGER, seen_at INTEGER, PRIMARY KEY(group_id, sn))');
    $db->exec('CREATE INDEX IF NOT EXISTS idx_fmroster_gid ON flymaster_roster(group_id)');
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_health (
        id INTEGER PRIMARY KEY CHECK(id=1), group_id INTEGER, state TEXT,
        config_seen_at INTEGER, connected_at INTEGER, last_tick_fm INTEGER,
        last_write_ms INTEGER, ticks_total INTEGER, rows_written INTEGER,
        last_error TEXT, updated_at INTEGER)');
    $hcols = $db->query('PRAGMA table_info(flymaster_health)');
    $hasGroups = false;
    while ($col = $hcols->fetchArray(SQLITE3_ASSOC)) if ($col['name'] === 'groups') $hasGroups = true;
    if (!$hasGroups) { try { $db->exec('ALTER TABLE flymaster_health ADD COLUMN groups TEXT'); } catch (Throwable $e) {} }
    $db->exec('CREATE TABLE IF NOT EXISTS flymaster_tick_minute (minute INTEGER PRIMARY KEY, ticks INTEGER, markers INTEGER)');
    return $db;
}

/** Upsert the single health row; omitted fields keep their previous values. */
function fmHealthSet(SQLite3 $db, array $fields): void {
    $defaults = [
        'group_id' => 0, 'groups' => '', 'state' => 'unknown', 'config_seen_at' => 0, 'connected_at' => 0,
        'last_tick_fm' => 0, 'last_write_ms' => 0, 'ticks_total' => 0, 'rows_written' => 0,
        'last_error' => '', 'updated_at' => 0,
    ];
    $cur = $db->querySingle('SELECT group_id,groups,state,config_seen_at,connected_at,last_tick_fm,
        last_write_ms,ticks_total,rows_written,last_error FROM flymaster_health WHERE id=1', true);
    $v = array_merge($defaults, is_array($cur) ? $cur : [], $fields);
    $v['updated_at'] = time();
    $st = $db->prepare('INSERT OR REPLACE INTO flymaster_health
        (id,group_id,groups,state,config_seen_at,connected_at,last_tick_fm,last_write_ms,
         ticks_total,rows_written,last_error,updated_at)
        VALUES (1,:g,:gr,:s,:cs,:ca,:lt,:lw,:tt,:rw,:e,:u)');
    foreach (['g' => 'group_id', 'cs' => 'config_seen_at', 'ca' => 'connected_at', 'lt' => 'last_tick_fm',
        'lw' => 'last_write_ms', 'tt' => 'ticks_total', 'rw' => 'rows_written', 'u' => 'updated_at'] as $key => $field) {
        $st->bindValue(':' . $key, (int)($v[$field] ?? 0), SQLITE3_INTEGER);
    }
    $st->bindValue(':s', (string)$v['state'], SQLITE3_TEXT);
    $st->bindValue(':gr', (string)($v['groups'] ?? ''), SQLITE3_TEXT);
    $st->bindValue(':e', (string)$v['last_error'], SQLITE3_TEXT);
    $st->execute();
}

/** Record one received tick and its marker count. last_write_ms is the
 *  RECEIPT wall time, not the tick's event time: groups run with a
 *  play_delay (e.g. 240 s) that delivers frames minutes after the event,
 *  so event-time age permanently trips the panel's stall threshold while
 *  the stream is flowing normally. Event time stays in last_tick_fm and
 *  in the per-minute bucket below. */
function fmHealthTick(SQLite3 $db, int $tickFm, int $markers, int $playDelay): void {
    $writeMs = (int)(time() * 1000);
    $minute = intdiv($tickFm, 60);
    $markers = max(0, $markers);
    $db->exec('UPDATE flymaster_health SET state="connected", last_tick_fm=' . $tickFm
        . ', last_write_ms=' . $writeMs . ', ticks_total=ticks_total+1'
        . ', rows_written=rows_written+' . $markers . ', updated_at=' . time() . ' WHERE id=1');
    $db->exec('INSERT INTO flymaster_tick_minute (minute,ticks,markers) VALUES ('
        . $minute . ',1,' . $markers . ') ON CONFLICT(minute) DO UPDATE SET ticks=ticks+1, markers=markers+' . $markers);
}

function fmStore(SQLite3 $db, array $msg, array &$pilots, int $groupId, int $playDelay, bool $historyOnly = false): void {
    $type = (string)($msg['type'] ?? '');
    if ($type === 'pilot_list' && is_array($msg['pilots'] ?? null)) {
        // Best-known-wins upserts: pilot_list frames flap per serial between
        // the device form (numeric profile name like "1177", ci=null) and the
        // competition form (real name, ci>0), so a plain last-frame-wins
        // overwrite downgrades real names/comp_no to the numeric placeholder
        // (Porterville group 8106, 2026-12-14: 11 pilots imported as bare
        // numbers). Never let an empty/numeric-only incoming name replace a
        // stored non-numeric one, and keep the max comp_no. GLOB '*[^0-9]*'
        // matches any name containing a non-digit character.
        $bestName = static fn(string $t): string => "CASE WHEN excluded.name = '' THEN $t.name "
            . "WHEN excluded.name NOT GLOB '*[^0-9]*' AND $t.name GLOB '*[^0-9]*' THEN $t.name "
            . "ELSE excluded.name END";
        $bestIcon = static fn(string $t): string => "CASE WHEN excluded.icon <> '' THEN excluded.icon ELSE $t.icon END";
        $bestCi = static fn(string $t): string => "MAX($t.comp_no, excluded.comp_no)";
        $nm = $db->prepare('INSERT INTO flymaster_names (sn,name,group_id,updated_at,icon,comp_no) VALUES (:sn,:name,:g,:u,:icon,:ci)
            ON CONFLICT(sn) DO UPDATE SET name=' . $bestName('flymaster_names') . ', group_id=excluded.group_id,
            updated_at=excluded.updated_at, icon=' . $bestIcon('flymaster_names') . ', comp_no=' . $bestCi('flymaster_names'));
        $rm = $db->prepare('INSERT INTO flymaster_roster (group_id,sn,name,icon,comp_no,seen_at) VALUES (:g,:sn,:name,:icon,:ci,:seen)
            ON CONFLICT(group_id,sn) DO UPDATE SET name=' . $bestName('flymaster_roster') . ', icon=' . $bestIcon('flymaster_roster') . ',
            comp_no=' . $bestCi('flymaster_roster') . ', seen_at=excluded.seen_at');
        foreach ($msg['pilots'] as $p) {
            if (!is_array($p) || !isset($p['sn'])) continue;
            $sn = (string)$p['sn'];
            // Raw profile name for the DB ('' when absent/empty — the upsert
            // keeps any better stored name); $pilots keeps the display fallback.
            $rawName = preg_replace('/\s+/u', ' ', trim((string)($p['nm'] ?? ''))) ?? '';
            // Display map best-known-wins too: pilot_list frames flap between
            // the numeric device form and the competition form (real name),
            // and last-frame-wins here made live marker/position names flap
            // to the numeric placeholder (positions.name comes from $pilots).
            $curName = $pilots[$sn] ?? null;
            $curReal = $curName !== null && trim((string)$curName) !== ''
                && !preg_match('/^\d+$/', trim((string)$curName))
                && !str_starts_with((string)$curName, 'Flymaster ');
            if ($rawName !== '' && !($curReal && preg_match('/^\d+$/', $rawName))) {
                $pilots[$sn] = $rawName;
            } elseif ($curName === null) {
                $pilots[$sn] = $rawName !== '' ? $rawName : ('Flymaster ' . $sn);
            }
            $nm->bindValue(':sn', $sn, SQLITE3_TEXT);
            $nm->bindValue(':name', $rawName, SQLITE3_TEXT);
            $nm->bindValue(':g', $groupId, SQLITE3_INTEGER);
            $nm->bindValue(':ci', (int)($p['ci'] ?? 0), SQLITE3_INTEGER);
            $nm->bindValue(':u', time(), SQLITE3_INTEGER);
            // The marker icon (fourbyfour.svg for cars/vehicles) is the only
            // authoritative device-type hint in the Flymaster feed.
            $nm->bindValue(':icon', (string)($p['i'] ?? ''), SQLITE3_TEXT);
            $nm->execute();
            $rm->bindValue(':g', $groupId, SQLITE3_INTEGER);
            $rm->bindValue(':sn', $sn, SQLITE3_TEXT);
            $rm->bindValue(':name', $rawName, SQLITE3_TEXT);
            $rm->bindValue(':icon', (string)($p['i'] ?? ''), SQLITE3_TEXT);
            $rm->bindValue(':ci', (int)($p['ci'] ?? 0), SQLITE3_INTEGER);
            $rm->bindValue(':seen', time(), SQLITE3_INTEGER);
            $rm->execute();
        }
        return;
    }
    if ($type !== 'tick' || !is_array($msg['markers'] ?? null)) return;
    // Live and replayed tstamps both carry the true event time. The group's
    // play_delay (groupi.php, default 240 s) must NOT be added back: proven
    // 2026-12-10 on prod, where identical positions were stored at ts and
    // ts+240000 ms (live+240 dup of the backfill row) and every live-written
    // ESS time ran 3m54s late vs the IGC originals. $playDelay is retained
    // in the signature for caller compatibility but no longer applied.
    $ts = ((int)($msg['tstamp'] ?? 0) + 946684800) * 1000;
    $wallMs = (int)round(microtime(true) * 1000);
    if (!$historyOnly) {
        $st = $db->prepare('INSERT INTO flymaster_positions
            (address,name,lat,lon,alt,agl,speed,bearing,vario,status,ts_ms,group_id,recv_ms)
            VALUES (:a,:n,:lat,:lon,:alt,:agl,:spd,:brg,:var,:st,:ts,:g,:recv)
            ON CONFLICT(address) DO UPDATE SET name=excluded.name, lat=excluded.lat, lon=excluded.lon,
            alt=excluded.alt, agl=excluded.agl, speed=excluded.speed, bearing=excluded.bearing,
            vario=excluded.vario, status=excluded.status, ts_ms=excluded.ts_ms, group_id=excluded.group_id,
            recv_ms=excluded.recv_ms');
    }
    // Prepared once per tick, not once per marker: a busy tick carries hundreds.
    $ht = $db->prepare('INSERT INTO flymaster_tracks (address,lat,lon,alt,ts_ms,speed,bearing,vario)
        SELECT :a,:lat,:lon,:alt,:ts,:spd,:brg,:var WHERE NOT EXISTS
            (SELECT 1 FROM flymaster_tracks WHERE address=:a2 AND ts_ms=:ts2)');
    foreach ($msg['markers'] as $m) {
        if (!is_array($m) || count($m) < 9) continue;
        $sn = (string)($m[1] ?? '');
        $lat = (float)$m[2] / 6e4; $lon = (float)$m[3] / 6e4;
        if ($sn === '' || abs($lat) > 90 || abs($lon) > 180 || ($lat == 0 && $lon == 0)) continue;
        $addr = 'fly' . $groupId . '_' . $sn . 'X';
        if (!$historyOnly) {
            $st->bindValue(':a', $addr);
            $st->bindValue(':n', $pilots[$sn] ?? ('Flymaster ' . $sn));
            $st->bindValue(':lat', $lat); $st->bindValue(':lon', $lon);
            $st->bindValue(':alt', (float)($m[4] ?? 0)); $st->bindValue(':agl', (float)($m[5] ?? 0));
            $st->bindValue(':spd', (float)($m[6] ?? 0)); $st->bindValue(':brg', (float)($m[7] ?? 0));
            $st->bindValue(':var', (float)($m[8] ?? 0));
            $st->bindValue(':st', isset($m[12]) && $m[12] !== '' ? (int)$m[12] : null, SQLITE3_INTEGER);
            $st->bindValue(':ts', $ts, SQLITE3_INTEGER);
            $st->bindValue(':g', $groupId, SQLITE3_INTEGER);
            $st->bindValue(':recv', $wallMs, SQLITE3_INTEGER);
            $st->execute();
        }
        // Append to the results history at most once per second per aircraft.
        // WHERE NOT EXISTS makes replay/backfill idempotent against live rows.
        static $lastTrackMs = [];
        if (!isset($lastTrackMs[$addr]) || $ts - $lastTrackMs[$addr] >= 1000) {
            $lastTrackMs[$addr] = $ts;
            $ht->bindValue(':a', $addr); $ht->bindValue(':a2', $addr);
            $ht->bindValue(':lat', $lat); $ht->bindValue(':lon', $lon);
            $ht->bindValue(':alt', (float)($m[4] ?? 0)); $ht->bindValue(':ts', $ts, SQLITE3_INTEGER);
            $ht->bindValue(':spd', (float)($m[6] ?? 0)); $ht->bindValue(':brg', (float)($m[7] ?? 0));
            $ht->bindValue(':var', (float)($m[8] ?? 0));
            $ht->bindValue(':ts2', $ts, SQLITE3_INTEGER);
            $ht->execute();
        }
    }
    fmPruneTracks($db);
}

/** Append-only history is kept across feed disable/expiry — only the live
 *  positions table is cleared. The 24 h prune is the sole retention rule. */
function fmPruneTracks(SQLite3 $db): void {
    static $lastPrune = 0;
    if (time() - $lastPrune <= 60) return;
    $lastPrune = time();
    $db->exec('DELETE FROM flymaster_tracks WHERE ts_ms < ' . (($lastPrune - 86400) * 1000));
    $db->exec('DELETE FROM flymaster_tick_minute WHERE minute < ' . (intdiv($lastPrune, 60) - 1440));
    // Reclaim WAL space periodically: autocheckpoint resets frames but the
    // file only shrinks on TRUNCATE, and the 2026-12-14 backfill burst left
    // a 514 MB high-water WAL. PASSIVE first (cheap when caught up);
    // TRUNCATE is a no-op while proxy readers hold snapshots.
    $db->exec('PRAGMA wal_checkpoint(PASSIVE);');
    $db->exec('PRAGMA wal_checkpoint(TRUNCATE);');
}

/** One-shot historical backfill. Separate process so the live feed is never
 *  blocked: php tools/flymaster-daemon.php --backfill <group> [start] [end]
 *  Times are unix epoch seconds or anything strtotime() accepts; omitted times
 *  are read from the newest competition whose task config matches the group. */
function fmBackfill(int $groupId, $startArg = null, $endArg = null): int {
    // Per-group lock so multi-group config pushes can backfill in parallel.
    $lock = fopen(rtrim(sys_get_temp_dir(), '/\\') . '/ogn_flymaster_backfill_' . $groupId . '.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
        fwrite(STDERR, "another backfill is running\n");
        return 0;
    }
    try {
        $db = fmDb(fmStorePath());
        $db->exec('CREATE TABLE IF NOT EXISTS flymaster_backfill (
            group_id INTEGER, start_ts INTEGER, end_ts INTEGER, done_at INTEGER,
            PRIMARY KEY(group_id, start_ts))');
        $now = time();
        if ($startArg === null || $endArg === null) {
            $start = $now - 3600;
            $end = $now;
            $cfgDb = fmConfigDb(fmConfigPath());
            if ($cfgDb) {
                $rows = $cfgDb->query('SELECT starts_at, ends_at, task_json FROM competitions ORDER BY created_at DESC LIMIT 30');
                while ($r = $rows->fetchArray(SQLITE3_ASSOC)) {
                    $task = json_decode((string)($r['task_json'] ?? ''), true);
                    if (!is_array($task) || (int)($task['flymaster']['group'] ?? 0) !== $groupId) continue;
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
        // End-aware completion: a window that has since grown (later config
        // pushes during a race pass a later $end) must extend instead of
        // being skipped by the old start-only check. The 600 s grace avoids
        // re-running the whole window on every push as the frontier creeps.
        $check = $db->prepare('SELECT end_ts FROM flymaster_backfill WHERE group_id=:g AND start_ts=:s');
        $check->bindValue(':g', $groupId, SQLITE3_INTEGER);
        $check->bindValue(':s', $start, SQLITE3_INTEGER);
        $doneRow = $check->execute()->fetchArray(SQLITE3_NUM);
        if ($doneRow && (int)$doneRow[0] >= $end - 600) {
            fwrite(STDERR, "backfill: already done for group $groupId from " . gmdate('c', $start) . " to " . gmdate('c', (int)$doneRow[0]) . "\n");
            return 0;
        }
        if ($doneRow) {
            fwrite(STDERR, "backfill: extending group $groupId from " . gmdate('c', $start) . " (was to " . gmdate('c', (int)$doneRow[0]) . ", now to " . gmdate('c', $end) . ")\n");
        }
        $playDelay = 240;
        $meta = @file_get_contents('https://lb.flymaster.net/groupi.php?grp=' . $groupId, false, stream_context_create(['http' => ['timeout' => 6]]));
        if ($meta !== false) { $j = json_decode($meta, true); if (is_array($j) && isset($j['play_delay'])) $playDelay = (int)$j['play_delay']; }
        $startFm = $start - 946684800;
        $endFm = $end - 946684800;
        fwrite(STDERR, "backfill group $groupId " . gmdate('c', $start) . ' → ' . gmdate('c', $end) . " (delay $playDelay)\n");
        $pilots = [];
        $ticks = 0;
        $lastTick = $startFm;
        $deadline = microtime(true) + 3600;
        $stop = false;
        $attempts = 0;
        // Flymaster can drop the replay socket mid-stream. Resume from the last
        // stored tick (dedup makes overlap harmless) instead of losing the run.
        while (!$stop && microtime(true) < $deadline && $attempts < 8) {
            $attempts++;
            $resumeFm = max($startFm, $lastTick - 2);
            $ws = null;
            try {
                $ws = new WsClient('lb.flymaster.net', 8081, 10);
                $ws->connect();
                $ws->sendText(json_encode(['group_id' => $groupId, 'd' => $resumeFm]));
                $ws->sendText(json_encode(['speed' => 500]));
                fwrite(STDERR, "backfill attempt $attempts from t=$resumeFm\n");
                $fragment = '';
                while (!$stop && microtime(true) < $deadline) {
                    $frame = $ws->nextFrame(1000000);
                    if ($frame === null) break;
                    [$op, $payload] = $frame;
                    if ($op === 0x0) { $fragment .= $payload; $payload = $fragment; }
                    elseif ($op !== 0x0 && $fragment !== '') { $payload = $fragment . $payload; $fragment = ''; }
                    foreach (fmUnpack($payload) as $m) {
                        if (!is_array($m)) continue;
                        $tt = (int)($m['tstamp'] ?? 0);
                        if (($m['type'] ?? '') === 'tick') {
                            if ($tt >= $startFm && $tt <= $endFm) {
                                fmStore($db, $m, $pilots, $groupId, $playDelay, true);
                                $ticks++;
                                if ($tt > $lastTick) $lastTick = $tt;
                                if ($ticks % 300 === 0) fwrite(STDERR, "backfill ticks=$ticks t=" . gmdate('H:i:s', $tt + 946684800) . "\n");
                            }
                            if ($tt >= $endFm) { $stop = true; break; }
                        } else {
                            fmStore($db, $m, $pilots, $groupId, $playDelay, true);
                        }
                    }
                }
            } catch (Throwable $e) {
                fwrite(STDERR, "backfill attempt $attempts failed: " . $e->getMessage() . "\n");
            } finally {
                if ($ws) $ws->close();
            }
            if (!$stop && microtime(true) < $deadline) {
                $sleep = min(30, 2 ** $attempts);
                fwrite(STDERR, "backfill retry in {$sleep}s\n");
                for ($i = 0; $i < $sleep && microtime(true) < $deadline; $i++) sleep(1);
            }
        }
        if (!$stop) {
            fwrite(STDERR, "backfill incomplete: reached t=" . gmdate('H:i:s', $lastTick + 946684800) . "\n");
            return 1;
        }
        $done = $db->prepare('INSERT OR REPLACE INTO flymaster_backfill (group_id,start_ts,end_ts,done_at) VALUES (:g,:s,:e,:d)');
        $done->bindValue(':g', $groupId, SQLITE3_INTEGER);
        $done->bindValue(':s', $start, SQLITE3_INTEGER);
        $done->bindValue(':e', $end, SQLITE3_INTEGER);
        $done->bindValue(':d', time(), SQLITE3_INTEGER);
        $done->execute();
        @$db->exec('PRAGMA wal_checkpoint(TRUNCATE);');
        fwrite(STDERR, "backfill done: $ticks ticks\n");
        return 0;
    } finally {
        if (isset($db)) $db->close();
        if ($lock) { flock($lock, LOCK_UN); fclose($lock); }
    }
}

/** Haversine distance in metres (enrichment matching/interpolation only). */
function fmHavM(float $lat1, float $lon1, float $lat2, float $lon2): float {
    $r = 6371008.8;
    $dLat = deg2rad($lat2 - $lat1); $dLon = deg2rad($lon2 - $lon1);
    $a = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLon / 2) ** 2;
    return 2 * $r * asin(min(1.0, sqrt($a)));
}

/** Densify backfilled history from Flymaster's stored 1 Hz trace.
 *  `trace.php?p=<sn>&d=<seconds-since-2000>&grp=<gid>` returns ordered
 *  [lat,lon] pairs with NO timestamps/altitude, so it cannot feed scoring
 *  alone. The backfill rows are the time/altitude anchors: each anchor is
 *  matched monotonically to its nearest trace point, and trace points
 *  between two anchors get time/altitude interpolated by distance along
 *  the trace. This recovers shallow gate crossings (a pilot inside a
 *  cylinder for ~10 s) that fall between decimated backfill fixes.
 *  php tools/flymaster-daemon.php --enrich <group> [start] [end] */
function fmEnrich(int $groupId, $startArg = null, $endArg = null): int {
    $lock = fopen(rtrim(sys_get_temp_dir(), '/\\') . '/ogn_flymaster_enrich.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
        fwrite(STDERR, "another enrich is running\n");
        return 0;
    }
    try {
        $db = fmDb(fmStorePath());
        $now = time();
        if ($startArg === null || $endArg === null) {
            $start = $now - 21600; $end = $now;
            $cfgDb = fmConfigDb(fmConfigPath());
            if ($cfgDb) {
                $rows = $cfgDb->query('SELECT starts_at, ends_at, task_json FROM competitions ORDER BY created_at DESC LIMIT 30');
                while ($r = $rows->fetchArray(SQLITE3_ASSOC)) {
                    $task = json_decode((string)($r['task_json'] ?? ''), true);
                    if (!is_array($task) || (int)($task['flymaster']['group'] ?? 0) !== $groupId) continue;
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
        if ($end <= $start) { fwrite(STDERR, "enrich: empty window\n"); return 1; }
        $prefix = 'fly' . $groupId . '_';
        $addrs = [];
        $q = $db->prepare('SELECT DISTINCT address FROM flymaster_tracks WHERE ts_ms >= :s AND ts_ms <= :e AND address LIKE :p');
        $q->bindValue(':s', $start * 1000, SQLITE3_INTEGER);
        $q->bindValue(':e', $end * 1000, SQLITE3_INTEGER);
        $q->bindValue(':p', $prefix . '%', SQLITE3_TEXT);
        $res = $q->execute();
        while ($r = $res->fetchArray(SQLITE3_ASSOC)) $addrs[] = (string)$r['address'];

        $ins = $db->prepare('INSERT INTO flymaster_tracks (address,lat,lon,alt,ts_ms,speed,bearing,vario)
            SELECT :a,:lat,:lon,:alt,:ts,:spd,:brg,:var WHERE NOT EXISTS
                (SELECT 1 FROM flymaster_tracks WHERE address=:a2 AND ts_ms=:ts2)');
        $totalIn = 0; $totalSkip = 0;
        foreach ($addrs as $addr) {
            if (!preg_match('/^fly\d+_([A-Za-z0-9]+)X$/i', $addr, $mm)) continue;
            $sn = $mm[1];
            $aq = $db->prepare('SELECT lat,lon,alt,ts_ms,speed,bearing,vario FROM flymaster_tracks
                WHERE address=:a AND ts_ms >= :s AND ts_ms <= :e ORDER BY ts_ms');
            $aq->bindValue(':a', $addr, SQLITE3_TEXT);
            $aq->bindValue(':s', $start * 1000, SQLITE3_INTEGER);
            $aq->bindValue(':e', $end * 1000, SQLITE3_INTEGER);
            $anchors = [];
            $ar = $aq->execute();
            while ($r = $ar->fetchArray(SQLITE3_ASSOC)) $anchors[] = $r;
            $nA = count($anchors);
            if ($nA < 2) { fwrite(STDERR, "enrich $addr: only $nA anchors, skipped\n"); $totalSkip++; continue; }

            // trace.php `d` is an END cutoff (seconds since 2000): it returns
            // the stored track from the beginning up to that time. Verified
            // empirically 2026-12-10 (d=0 → empty; larger d → more points).
            $url = 'https://lb.flymaster.net/trace.php?p=' . urlencode($sn)
                . '&d=' . ($end - 946684800) . '&grp=' . $groupId;
            $raw = @file_get_contents($url, false, stream_context_create(['http' => ['timeout' => 25, 'user_agent' => 'ogn-tracker-enrich/1.0']]));
            if (!is_string($raw) || $raw === '') { fwrite(STDERR, "enrich $addr: no trace\n"); $totalSkip++; continue; }
            $tj = json_decode($raw, true);
            $trace = is_array($tj['trace'] ?? null) ? $tj['trace'] : (is_array($tj) && isset($tj[0]) ? $tj : null);
            if (!is_array($trace) || count($trace) <= $nA) {
                fwrite(STDERR, "enrich $addr: trace points " . (is_array($trace) ? count($trace) : 0) . " <= anchors $nA, skipped\n");
                $totalSkip++;
                continue;
            }
            // Cumulative distance along the trace for distance-weighted time.
            $cum = [0.0];
            for ($i = 1; $i < count($trace); $i++) {
                $cum[$i] = $cum[$i - 1] + fmHavM((float)$trace[$i - 1][0], (float)$trace[$i - 1][1], (float)$trace[$i][0], (float)$trace[$i][1]);
            }
            // Monotonic match: argmin over a bounded forward horizon. A pure
            // greedy descent stalls when the anchor is far ahead of the
            // pointer (distance along the trace is not monotonic); a full
            // forward scan risks jumping to a later circling loop over the
            // same spot, so cap the horizon (anchors are seconds apart, the
            // trace is ~1 Hz — 4000 points is minutes of slack).
            $match = [];
            $j = 0; $nT = count($trace);
            $cosLat = cos(deg2rad((float)$trace[$j][0]));
            foreach ($anchors as $ai => $an) {
                if ($j >= $nT) { $match[$ai] = -1; continue; }
                $alat = (float)$an['lat']; $alon = (float)$an['lon'];
                $best = INF; $bj = $j;
                $lim = min($nT, $j + 4000);
                for ($k = $j; $k < $lim; $k++) {
                    $dx = ((float)$trace[$k][1] - $alon) * $cosLat;
                    $dy = (float)$trace[$k][0] - $alat;
                    $d2 = $dx * $dx + $dy * $dy;
                    if ($d2 < $best) { $best = $d2; $bj = $k; }
                }
                $bestM = fmHavM((float)$trace[$bj][0], (float)$trace[$bj][1], $alat, $alon);
                if ($bestM <= 300.0) { $match[$ai] = $bj; $j = $bj; } else $match[$ai] = -1;
            }
            $inserted = 0;
            for ($ai = 0; $ai + 1 < $nA; $ai++) {
                $a = $match[$ai]; $b = $match[$ai + 1];
                if ($a < 0 || $b <= $a) continue;
                $t0 = (int)$anchors[$ai]['ts_ms']; $t1 = (int)$anchors[$ai + 1]['ts_ms'];
                if ($t1 <= $t0) continue;
                $d0 = $cum[$a]; $dSpan = $cum[$b] - $d0;
                if ($dSpan <= 0) continue;
                for ($k = $a + 1; $k < $b; $k++) {
                    $frac = ($cum[$k] - $d0) / $dSpan;
                    $ts = (int)round($t0 + $frac * ($t1 - $t0));
                    if ($ts <= $t0 || $ts >= $t1) continue;
                    $alt = (float)$anchors[$ai]['alt'] + $frac * ((float)$anchors[$ai + 1]['alt'] - (float)$anchors[$ai]['alt']);
                    $lerp = static function ($key) use ($anchors, $ai, $frac) {
                        $v0 = $anchors[$ai][$key]; $v1 = $anchors[$ai + 1][$key];
                        if ($v0 === null || $v1 === null) return null;
                        return (float)$v0 + $frac * ((float)$v1 - (float)$v0);
                    };
                    $ins->bindValue(':a', $addr, SQLITE3_TEXT);
                    $ins->bindValue(':a2', $addr, SQLITE3_TEXT);
                    $ins->bindValue(':lat', (float)$trace[$k][0], SQLITE3_FLOAT);
                    $ins->bindValue(':lon', (float)$trace[$k][1], SQLITE3_FLOAT);
                    $ins->bindValue(':alt', $alt, SQLITE3_FLOAT);
                    $ins->bindValue(':ts', $ts, SQLITE3_INTEGER);
                    $ins->bindValue(':ts2', $ts, SQLITE3_INTEGER);
                    $spd = $lerp('speed'); $brg = $lerp('bearing'); $var = $lerp('vario');
                    $ins->bindValue(':spd', $spd, $spd === null ? SQLITE3_NULL : SQLITE3_FLOAT);
                    $ins->bindValue(':brg', $brg, $brg === null ? SQLITE3_NULL : SQLITE3_FLOAT);
                    $ins->bindValue(':var', $var, $var === null ? SQLITE3_NULL : SQLITE3_FLOAT);
                    $ins->execute();
                    if ($db->changes() > 0) $inserted++;
                }
            }
            $totalIn += $inserted;
            fwrite(STDERR, "enrich $addr: anchors=$nA trace=$nT inserted=$inserted\n");
        }
        fwrite(STDERR, "enrich done: inserted=$totalIn skippedPilots=$totalSkip\n");
        return 0;
    } finally {
        if (isset($db)) $db->close();
        if ($lock) { flock($lock, LOCK_UN); fclose($lock); }
    }
}

/** Checkpoint WAL so a restart (or a killed process) never leaves rows only in
 *  the -wal file. A busy reader is harmless: the WAL itself is also durable. */
function fmCheckpoint(SQLite3 $db): void {
    try { $db->exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
    catch (Throwable $e) { fwrite(STDERR, 'WAL checkpoint failed: ' . $e->getMessage() . "\n"); }
}

// --- Main loop ---------------------------------------------------------------
// Admin override (meta.flymaster_admin_config) takes precedence over the
// task-driven config so collection can start before a task is uploaded.
/** Group list from a decoded config row: `groups` (array or comma string)
 *  wins, falling back to the legacy single `group`. Returns [] when none. */
function fmGroupsFromJson(array $j): array {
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
function fmAdminConfig(?SQLite3 $db): ?array {
    if ($db === null) return null;
    if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) return null;
    $raw = @$db->querySingle("SELECT value FROM meta WHERE key='flymaster_admin_config'");
    if (!is_string($raw)) return null;
    $j = json_decode($raw, true);
    if (!is_array($j)) return null;
    // A deliberate stop is authoritative: it never falls back to the task
    // config or env (clear the row to hand control back).
    if (empty($j['enabled'])) return ['enabled' => false, 'group' => 0, 'groups' => []];
    $savedAt = (int)($j['saved_at'] ?? 0);
    $endsAt = (int)($j['ends_at'] ?? 0);
    if ($savedAt <= 0 || time() - $savedAt > 86400 || ($endsAt > 0 && time() > $endsAt)) return null;
    $groups = fmGroupsFromJson($j);
    return $groups ? ['enabled' => true, 'group' => $groups[0], 'groups' => $groups] : null;
}

// Per-task config written by the competitions panel (meta.flymaster_config).
// Null means no config has been written yet: fall back to the CLI group.
function fmConfig(?SQLite3 $db): ?array {
    $admin = fmAdminConfig($db);
    if ($admin !== null) return $admin;
    if ($db === null) return null;
    if (!$db->querySingle("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'")) return null;
    $raw = @$db->querySingle("SELECT value FROM meta WHERE key='flymaster_config'");
    if (!is_string($raw)) return null;
    $j = json_decode($raw, true);
    if (!is_array($j)) return null;
    $groups = fmGroupsFromJson($j);
    $savedAt = (int)($j['saved_at'] ?? 0);
    $endsAt = (int)($j['ends_at'] ?? 0);
    $fresh = $savedAt > 0 && time() - $savedAt <= 86400;
    $open = $endsAt <= 0 || time() <= $endsAt;
    return ['enabled' => !empty($j['enabled']) && $groups && $fresh && $open,
        'group' => $groups[0] ?? 0, 'groups' => $groups];
}

// No config row means the feed is OFF; an explicit env var is only a manual
// override for testing, not a default subscription.
function fmEffectiveConfig(?SQLite3 $db, int $cliGroup): array {
    $cfg = fmConfig($db);
    if ($cfg !== null) return $cfg;
    $env = getenv('OGN_FLYMASTER_GROUP');
    if ($env) {
        $groups = fmGroupsFromJson(['groups' => $env]);
        if ($groups) return ['enabled' => true, 'group' => $groups[0], 'groups' => $groups];
    }
    return ['enabled' => false, 'group' => 0, 'groups' => []];
}

if (isset($argv[1]) && $argv[1] === '--enrich') {
    try {
        exit(fmEnrich((int)($argv[2] ?? 8104), $argv[3] ?? null, $argv[4] ?? null));
    } catch (Throwable $e) {
        fwrite(STDERR, 'enrich error: ' . $e->getMessage() . "\n");
        exit(1);
    }
}

if (isset($argv[1]) && $argv[1] === '--backfill') {
    try {
        exit(fmBackfill((int)($argv[2] ?? 8104), $argv[3] ?? null, $argv[4] ?? null));
    } catch (Throwable $e) {
        fwrite(STDERR, 'backfill error: ' . $e->getMessage() . "\n");
        exit(1);
    }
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
fmHealthSet($db, ['state' => 'starting']);
// Deploying new daemon code must not need a manual kill/relaunch. Watch our own
// file, checkpoint, and re-exec in place (same PID/lock) when it changes.
$codeMtime = (int)@filemtime(__FILE__);
$nextCodeCheck = microtime(true) + 10;
$checkCode = function () use (&$codeMtime, &$nextCodeCheck, &$db, &$cfgDb, &$lock, &$lockPath, $argv): void {
    if (microtime(true) < $nextCodeCheck) return;
    $nextCodeCheck = microtime(true) + 10;
    clearstatcache(true, __FILE__);
    $mtime = (int)@filemtime(__FILE__);
    if (!$mtime || $mtime === $codeMtime) return;
    fwrite(STDERR, 'daemon code changed (mtime ' . $codeMtime . ' -> ' . $mtime . '); re-exec' . "\n");
    fmCheckpoint($db);
    $db->close();
    $db = null;
    if ($cfgDb) { $cfgDb->close(); $cfgDb = null; }
    if ($lock) { flock($lock, LOCK_UN); fclose($lock); $lock = null; }
    @unlink($lockPath);
    if (function_exists('pcntl_exec')) {
        pcntl_exec(PHP_BINARY, $argv);
    }
    // No pcntl_exec in this build: exit cleanly so cron relaunches us shortly.
    fwrite(STDERR, "pcntl_exec unavailable; exiting for cron relaunch\n");
    exit(0);
};
$stop = false;
if (function_exists('pcntl_async_signals')) {
    pcntl_async_signals(true);
    pcntl_signal(SIGTERM, function () use (&$stop) { $stop = true; });
    pcntl_signal(SIGINT, function () use (&$stop) { $stop = true; });
}
/** Per-group backfill windows [winStart, winEnd] (epoch seconds, winStart
 *  already shifted -1800 like the proxy spawn) from the stored config's
 *  per-task `windows` when present, else derived from competition rows
 *  matching the group (the same derivation --backfill with no args uses). */
function fmBackfillWindows(?SQLite3 $cfgDb, array $groups): array {
    $byGroup = [];
    if (!$cfgDb || !$groups) return $byGroup;
    try {
        $raw = @$cfgDb->querySingle("SELECT value FROM meta WHERE key='flymaster_config'");
        $j = is_string($raw) ? json_decode($raw, true) : null;
        if (is_array($j['windows'] ?? null)) {
            foreach ($j['windows'] as $w) {
                if (!is_array($w)) continue;
                $g = (int)($w['group'] ?? 0);
                if (!in_array($g, $groups, true)) continue;
                $ws = (int)($w['starts_at'] ?? 0);
                if ($ws <= 0) continue;
                $we = (int)($w['ends_at'] ?? 0);
                $byGroup[$g][] = [max(0, $ws - 1800), $we > 0 ? $we : $ws + 19800];
            }
        }
        if ($byGroup) return $byGroup;
        $rows = $cfgDb->query('SELECT starts_at, ends_at, task_json FROM competitions ORDER BY created_at DESC LIMIT 30');
        while ($r = $rows->fetchArray(SQLITE3_ASSOC)) {
            $task = json_decode((string)($r['task_json'] ?? ''), true);
            $g = (int)($task['flymaster']['group'] ?? 0);
            if (!in_array($g, $groups, true)) continue;
            $ws = max(0, (int)($r['starts_at'] ?? 0) - 1800);
            if ($ws <= 0) continue;
            $we = (int)($r['ends_at'] ?? 0);
            $byGroup[$g][] = [$ws, $we > 0 ? $we : $ws + 19800];
        }
    } catch (Throwable $e) {}
    return $byGroup;
}

/** Spawn at most one due backfill chunk per group (detached CLI child with
 *  its own flock + completion rows). The frontier comes from
 *  flymaster_backfill so restarts resume chunk-advanced instead of
 *  replaying whole windows, and the per-group timer bounds attempts to
 *  every 30 min. This replaces reliance on proxy spawns at config-push
 *  time: the union-window bug there starved today's window for a full
 *  race day (2026-12-14) while the daemon itself was healthy throughout. */
function fmSpawnDueBackfills(SQLite3 $db, ?SQLite3 $cfgDb, array $groups, array &$nextSpawn): void {
    $nowM = microtime(true);
    $due = [];
    foreach ($groups as $gid) {
        if ($nowM >= ($nextSpawn[$gid] ?? 0.0)) $due[] = $gid;
    }
    if (!$due) return;
    $windows = fmBackfillWindows($cfgDb, $due);
    $now = time();
    foreach ($due as $gid) {
        $nextSpawn[$gid] = $nowM + 1800;
        $wins = $windows[$gid] ?? [];
        if (!$wins) continue;
        usort($wins, static fn($a, $b) => $a[0] <=> $b[0]);
        $frontier = 0;
        try {
            $frontier = (int)$db->querySingle('SELECT COALESCE(MAX(end_ts),0) FROM flymaster_backfill WHERE group_id = ' . (int)$gid);
        } catch (Throwable $e) {}
        foreach ($wins as [$ws, $we]) {
            if ($now > $we + 7200) continue;
            if ($frontier >= $we - 600) continue;
            $chunkStart = max($ws, $frontier > 0 ? $frontier - 600 : $ws);
            $chunkEnd = min($we, $now, $chunkStart + 21600);
            if ($chunkEnd - $chunkStart < 60) continue;
            $log = rtrim(sys_get_temp_dir(), '/\\') . '/flymaster-backfill.log';
            $args = escapeshellarg(PHP_BINARY ?: 'php') . ' ' . escapeshellarg(__FILE__)
                . ' --backfill ' . (int)$gid . ' ' . $chunkStart . ' ' . $chunkEnd;
            fwrite(STDERR, "spawning flymaster backfill group $gid window " . gmdate('c', $chunkStart) . ' → ' . gmdate('c', $chunkEnd) . "\n");
            @exec($args . ' >> ' . escapeshellarg($log) . ' 2>&1 &');
            break;
        }
    }
}

$conns = []; // gid => ['ws','pilots','fragment','attempt','nextRetry','playDelay']
$cleared = false;
$nextCfgCheck = 0.0;
$nextBfSpawn = []; // gid => microtime of next backfill spawn attempt
while (!$stop) {
    $checkCode();
    $now = microtime(true);
    if ($now >= $nextCfgCheck) {
        $nextCfgCheck = $now + 10;
        $cfg = fmEffectiveConfig($cfgDb, $cliGroup);
        $desired = $cfg['enabled'] ? ($cfg['groups'] ?? [$cfg['group']]) : [];
        $desired = array_values(array_filter(array_map('intval', $desired), static fn($g) => $g > 0));
        if (!$desired) {
            foreach ($conns as $st) { if ($st['ws']) $st['ws']->close(); }
            $conns = [];
            if (!$cleared) {
                // Clear only the live snapshot. flymaster_tracks is the historical
                // replay/results source; wiping it here lost whole tasks whenever
                // the config expired or was toggled off.
                $db->exec('DELETE FROM flymaster_positions');
                fmPruneTracks($db);
                $cleared = true;
                fwrite(STDERR, "flymaster feed disabled; live rows cleared, history kept\n");
            }
            fmHealthSet($db, [
                'state' => 'disabled', 'config_seen_at' => time(), 'groups' => '',
                'last_error' => ($cfg['group'] ?? 0) > 0 ? 'config disabled or expired' : 'no config row',
            ]);
        } else {
            $cleared = false;
            foreach (array_keys($conns) as $gid) {
                if (!in_array($gid, $desired, true)) {
                    if ($conns[$gid]['ws']) $conns[$gid]['ws']->close();
                    unset($conns[$gid]);
                    fwrite(STDERR, "flymaster group $gid removed from config\n");
                }
            }
            foreach ($desired as $gid) {
                if (!isset($conns[$gid])) {
                    $delay = 240;
                    $meta = @file_get_contents('https://lb.flymaster.net/groupi.php?grp=' . $gid, false, stream_context_create(['http' => ['timeout' => 6]]));
                    if ($meta !== false) { $j = json_decode($meta, true); if (is_array($j) && isset($j['play_delay'])) $delay = (int)$j['play_delay']; }
                    $conns[$gid] = ['ws' => null, 'pilots' => [], 'fragment' => '', 'attempt' => 0, 'nextRetry' => 0.0, 'playDelay' => $delay];
                    fwrite(STDERR, "flymaster group $gid added to config (delay {$delay}s)\n");
                }
            }
            fmHealthSet($db, ['config_seen_at' => time(), 'groups' => implode(',', $desired), 'group_id' => $desired[0]]);
            fmSpawnDueBackfills($db, $cfgDb, $desired, $nextBfSpawn);
        }
    }
    // (Re)connect due groups without blocking the others.
    $anyUp = false;
    foreach ($conns as $gid => &$st) {
        if ($st['ws'] !== null) { $anyUp = true; continue; }
        if (microtime(true) < $st['nextRetry']) continue;
        try {
            $ws = new WsClient('lb.flymaster.net', 8081);
            $ws->connect();
            $ws->sendText(json_encode(['group_id' => $gid, 'd' => 0]));
            $st['ws'] = $ws; $st['attempt'] = 0; $anyUp = true;
            fmHealthSet($db, ['state' => 'connected', 'connected_at' => time(), 'groups' => implode(',', array_keys($conns)), 'last_error' => '']);
            fwrite(STDERR, "connected to flymaster group $gid\n");
        } catch (Throwable $e) {
            $st['attempt']++;
            $st['nextRetry'] = microtime(true) + min(30, max(1, 2 ** $st['attempt']));
            fwrite(STDERR, "flymaster group $gid connect error: " . $e->getMessage() . "\n");
            fmHealthSet($db, ['state' => $anyUp ? 'connected' : 'error', 'last_error' => $e->getMessage()]);
        }
    }
    unset($st);
    if (!$conns) { usleep(200000); continue; }
    $socks = []; $byFd = [];
    foreach ($conns as $gid => $st) {
        if ($st['ws'] !== null && $st['ws']->socket()) {
            $socks[] = $st['ws']->socket();
            $byFd[(int)$st['ws']->socket()] = $gid;
        }
    }
    if (!$socks) { usleep(100000); continue; }
    $r = $socks; $w = null; $e = null;
    $n = @stream_select($r, $w, $e, 0, 300000);
    if ($n === false || $n === 0) continue;
    foreach ($r as $sock) {
        $gid = $byFd[(int)$sock] ?? 0;
        if (!isset($conns[$gid])) continue;
        $st =& $conns[$gid];
        try {
            $st['ws']->fillOnce(0);
            while (!$stop) {
                $frame = $st['ws']->frameIfReady();
                if ($frame === null) break;
                [$op, $payload] = $frame;
                if ($op === 0x0) { $st['fragment'] .= $payload; $payload = $st['fragment']; }
                elseif ($st['fragment'] !== '') { $payload = $st['fragment'] . $payload; $st['fragment'] = ''; }
                $pilotsBefore = count($st['pilots']);
                foreach (fmUnpack($payload) as $msg) {
                    if (!is_array($msg)) continue;
                    if (getenv('OGN_FLYMASTER_DEBUG')) fwrite(STDERR, 'msg ' . (string)($msg['type'] ?? '?') . ' bytes=' . strlen($payload) . "\n");
                    fmStore($db, $msg, $st['pilots'], $gid, $st['playDelay']);
                    if (($msg['type'] ?? '') === 'tick' && is_array($msg['markers'] ?? null)) {
                        $tickFm = (int)($msg['tstamp'] ?? 0);
                        fmHealthTick($db, $tickFm, count($msg['markers']), $st['playDelay']);
                        // Lag watchdog: under host load this process can fall
                        // behind the live edge (tick tstamp lag grows past
                        // play_delay + 180s; Porterville 8106 drifted to
                        // 447s vs the 241s live edge, which also aged every
                        // position out of the proxy merge window). Reconnect
                        // with d=0 to resync to the live edge; stored
                        // positions/tracks are kept and dedup makes any
                        // overlap harmless.
                        $lagSec = $tickFm > 0 ? (time() - 946684800) - $tickFm : 0;
                        if ($lagSec > (int)($st['playDelay'] ?? 240) + 180) {
                            fwrite(STDERR, "flymaster group $gid tick lag {$lagSec}s exceeds play_delay+180s; reconnecting at live edge\n");
                            if ($st['ws']) $st['ws']->close();
                            $st['ws'] = null;
                            $st['fragment'] = '';
                            break 2;
                        }
                    }
                }
                if (count($st['pilots']) !== $pilotsBefore) fwrite(STDERR, "pilots group $gid: " . count($st['pilots']) . "\n");
            }
        } catch (Throwable $e) {
            fwrite(STDERR, "feed error group $gid: " . $e->getMessage() . "\n");
            if ($st['ws']) $st['ws']->close();
            $st['ws'] = null;
            $st['attempt']++;
            $st['nextRetry'] = microtime(true) + min(30, max(1, 2 ** $st['attempt']));
            fmHealthSet($db, ['state' => 'error', 'last_error' => $e->getMessage()]);
        }
        unset($st);
    }
}
fmCheckpoint($db);
$db->close();
if ($cfgDb) $cfgDb->close();
fclose($lock);
@unlink($lockPath);
