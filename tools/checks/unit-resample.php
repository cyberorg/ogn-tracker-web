<?php
declare(strict_types=1);
require_once dirname(__DIR__, 2) . '/track-resample.php';

$failures = 0;
function ok(string $name, bool $cond): void {
    global $failures;
    if ($cond) echo "ok    $name\n";
    else { echo "FAIL  $name\n"; $failures++; }
}

$pts = resample_points_1hz([
    [10, 20, 100, 100],
    [20, 40, 200, 110],
]);
ok('1 Hz count', count($pts) === 11);
ok('endpoints kept', abs($pts[0][0] - 10) < 1e-9 && $pts[0][3] === 100 && abs($pts[10][1] - 40) < 1e-9 && $pts[10][3] === 110);
ok('midpoint interpolated', abs($pts[5][0] - 15.0) < 1e-9 && abs($pts[5][1] - 30.0) < 1e-9 && abs($pts[5][2] - 150.0) < 1e-9);
ok('timestamps are one-second grid', $pts[3][3] === 103 && $pts[9][3] === 109);

$withNull = resample_points_1hz([[0, 0, null, 1], [10, 10, 50, 3]]);
ok('null altitude carries known end', $withNull[1][2] !== null && abs($withNull[1][2] - 50) < 1e-9);

$gapped = resample_points_1hz([[0, 0, 1, 100], [1, 1, 2, 500]]);
ok('long gap not fabricated', count($gapped) === 2);

$unsorted = resample_points_1hz([[2, 2, 2, 200], [1, 1, 1, 100]]);
ok('input sorted by time', count($unsorted) === 101 && $unsorted[0][3] === 100 && $unsorted[100][3] === 200);

if ($failures) { fwrite(STDERR, "unit-resample: $failures failure(s)\n"); exit(1); }
echo "unit-resample: OK\n";
