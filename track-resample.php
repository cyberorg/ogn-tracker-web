<?php
declare(strict_types=1);

/** Resample display tracks to a 1 Hz grid by linear interpolation between
 *  received fixes. Scoring must keep using the raw rows in the DB — callers
 *  use this only for ?track=1 / ?tracks_bin=1 / ?track_bin=1 payloads.
 *  Gaps longer than $maxGapSec are left as real gaps (endpoint timestamps are
 *  simply not emitted inside them) rather than fabricating a long glide. */
function resample_points_1hz(array $points, int $maxGapSec = 300, int $maxOut = 20000): array {
    $pts = [];
    foreach ($points as $p) {
        if (!is_array($p) || count($p) < 4) continue;
        if (!is_numeric($p[0]) || !is_numeric($p[1]) || !is_numeric($p[3])) continue;
        $pts[] = $p;
    }
    if (count($pts) < 2) return $pts;
    usort($pts, static fn($a, $b) => (int)$a[3] <=> (int)$b[3]);
    $out = [];
    $last = count($pts) - 1;
    for ($i = 0; $i < $last; $i++) {
        $a = $pts[$i];
        $b = $pts[$i + 1];
        $t0 = (int)$a[3];
        $t1 = (int)$b[3];
        $out[] = $a;
        // Budget for fabricated points: callers thin to ~1500 afterwards, so a
        // pathological sparse track must not expand ~299x per gap into
        // millions of points. Real fixes are still all emitted below.
        if (count($out) >= $maxOut) continue;
        if ($t1 <= $t0 + 1 || $t1 - $t0 > $maxGapSec) continue;
        $span = $t1 - $t0;
        for ($t = $t0 + 1; $t < $t1; $t++) {
            $alpha = ($t - $t0) / $span;
            $alt = ($a[2] !== null && $b[2] !== null)
                ? $a[2] + ($b[2] - $a[2]) * $alpha
                : ($b[2] ?? $a[2] ?? null);
            $out[] = [
                $a[0] + ($b[0] - $a[0]) * $alpha,
                $a[1] + ($b[1] - $a[1]) * $alpha,
                $alt,
                $t,
            ];
        }
    }
    $out[] = $pts[$last];
    return $out;
}
