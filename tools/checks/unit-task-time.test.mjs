// Unit tests: task-local wall clock -> epoch with IANA zones.
import assert from 'node:assert/strict';
import { taskLocalToEpochMs } from '../../js/comp-scoring.js';

const eq = (a, b, msg) => assert.equal(a, b, msg);

// Winter (CET, UTC+1) and summer (CEST, UTC+2) in Warsaw.
eq(taskLocalToEpochMs('2026-12-10', '13:30', 'Europe/Warsaw'), Date.UTC(2026, 11, 10, 12, 30), 'winter +1');
eq(taskLocalToEpochMs('2026-07-10', '13:30', 'Europe/Warsaw'), Date.UTC(2026, 6, 10, 11, 30), 'summer +2');
// Half-hour and western zones.
eq(taskLocalToEpochMs('2026-12-10', '13:30', 'Asia/Kolkata'), Date.UTC(2026, 11, 10, 8, 0), 'India +5:30');
eq(taskLocalToEpochMs('2026-12-10', '13:30', 'America/New_York'), Date.UTC(2026, 11, 10, 18, 30), 'New York -5');
// No zone keeps the historical browser-local interpretation.
eq(taskLocalToEpochMs('2026-12-10', '13:30'), new Date(2026, 11, 10, 13, 30).getTime(), 'browser local default');
// Invalid zone falls back to browser local instead of NaN.
eq(taskLocalToEpochMs('2026-12-10', '13:30', 'Not/AZone'), new Date(2026, 11, 10, 13, 30).getTime(), 'invalid zone fallback');

console.log('unit-task-time: OK');
