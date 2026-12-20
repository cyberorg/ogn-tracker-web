// Unit tests for the pure text helpers in utils.js.
import assert from 'node:assert/strict';
import { esc, NAME_COLLATOR, HMS_FORMAT, cleanName, extractStreamName, cleanAlertStatus } from '../../js/utils.js';

console.log('== unit tests (text utils) ==');

// HTML escaping covers every special character and nullish input.
assert.equal(esc('a&b<c>"d\''), 'a&amp;b&lt;c&gt;&quot;d&#39;');
assert.equal(esc(null), '');
assert.equal(esc(undefined), '');
assert.equal(esc(0), '0');
assert.equal(esc('plain'), 'plain');

// Names: whitespace folded, control/replacement characters rejected.
assert.equal(cleanName('  Foo\t Bar  '), 'Foo Bar');
assert.equal(cleanName('Ivan\tAnissimov'), 'Ivan Anissimov');
assert.equal(cleanName('bad\u0001name'), '');
assert.equal(cleanName('bad\uFFFDname'), '');
assert.equal(cleanName(''), '');
assert.equal(cleanName(null), '');

// The APRS Name="..." field wins; it is cleaned like any other name.
assert.equal(extractStreamName('id1abc Name="Foo  Bar" other'), 'Foo Bar');
assert.equal(extractStreamName('no name field'), '');
assert.equal(extractStreamName('Name="bad\u0002name"'), '');

// Alert status keeps only the part before the first colon.
assert.equal(cleanAlertStatus('Emergency: engine out'), 'Emergency');
assert.equal(cleanAlertStatus('  Landed well  '), 'Landed well');
assert.equal(cleanAlertStatus(null), '');

// Shared formatters exist and behave.
assert.equal(NAME_COLLATOR.compare('a', 'A'), 0);
assert.equal(typeof HMS_FORMAT.format(new Date()), 'string');
