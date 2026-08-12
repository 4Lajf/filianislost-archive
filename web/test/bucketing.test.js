/**
 * Tests for timeline grouping — the part that has to keep working when the
 * archive holds half a million entries rather than a few dozen.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
	bucketHours,
	bucketKey,
	chooseBucket,
	fromLocalInput,
	toLocalInput
} from '../src/lib/bucketing.js';

/**
 * `count` consecutive hour rollups starting at `start`.
 * @param {number} count
 * @param {string} [start] - `YYYY-MM-DDTHH`
 * @param {(i: number) => Partial<import('../src/lib/archive.js').HourSummary>} [shape]
 * @returns {import('../src/lib/archive.js').HourSummary[]}
 */
function hours(count, start = '2026-01-01T00', shape = () => ({})) {
	const base = new Date(`${start}:00:00Z`).getTime();
	return Array.from({ length: count }, (_, i) => ({
		h: new Date(base + i * 3_600_000).toISOString().slice(0, 13),
		n: 60,
		c: i % 7,
		...shape(i)
	}));
}

test('bucket size grows with the archive so the overview stays readable', () => {
	const hour = 3_600_000;
	assert.equal(chooseBucket(24 * hour).unit, 'hour');
	assert.equal(chooseBucket(30 * 24 * hour).unit, 'day');
	assert.equal(chooseBucket(365 * 24 * hour).unit, 'week');
	assert.equal(chooseBucket(10 * 365 * 24 * hour).unit, 'month');
});

test('a decade still fits in a readable overview', () => {
	const tenYears = 10 * 365 * 24 * 3_600_000;
	const size = chooseBucket(tenYears);
	assert.ok(tenYears / size.ms <= 130, 'overview must stay bounded');
});

test('a year of minute captures draws from 8,760 rollups, not 525,600 entries', () => {
	// The whole point of the summary: bar count tracks hours, and the entries
	// themselves are never loaded to draw this.
	const list = hours(24 * 365);
	const span =
		new Date(`${list.at(-1).h}:00:00Z`).getTime() - new Date(`${list[0].h}:00:00Z`).getTime();
	const buckets = bucketHours(list, chooseBucket(span));

	assert.ok(buckets.length < 60, `expected under 60 bars, got ${buckets.length}`);
	assert.equal(
		buckets.reduce((sum, b) => sum + b.count, 0),
		24 * 365 * 60,
		'bucket counts must add up to every snapshot the rollups describe'
	);
});

test('bucketHours sums activity and carries a jump target', () => {
	const list = hours(48, '2026-01-01T00', (i) => ({ n: 10, c: i }));
	const buckets = bucketHours(list, { unit: 'day', ms: 86_400_000 });

	assert.equal(buckets.length, 2);
	assert.equal(buckets[0].key, '2026-01-01');
	assert.equal(buckets[0].count, 240);
	assert.equal(
		buckets[0].changed,
		Array.from({ length: 24 }, (_, i) => i).reduce((a, b) => a + b)
	);
	assert.equal(buckets[0].start, '2026-01-01T00:00:00Z', 'start must be a usable timestamp');
});

test('a bucket is reduced only when every hour in it is', () => {
	const list = hours(48, '2026-01-01T00', (i) => (i < 24 ? { r: 1 } : {}));
	const buckets = bucketHours(list, { unit: 'day', ms: 86_400_000 });

	assert.equal(buckets[0].reduced, true, 'a day of only recovered hours is reduced');
	assert.equal(buckets[1].reduced, false, 'a day with any live hour is not');
});

test('gaps in the archive cost nothing — absent hours are simply absent', () => {
	// The rollup only lists hours that exist, so a week-long outage is two
	// adjacent rollups rather than 168 empty ones.
	const list = [
		{ h: '2026-01-01T00', n: 60, c: 5 },
		{ h: '2026-01-08T00', n: 60, c: 9 }
	];
	const buckets = bucketHours(list, { unit: 'day', ms: 86_400_000 });
	assert.equal(buckets.length, 2);
	assert.deepEqual(
		buckets.map((b) => b.key),
		['2026-01-01', '2026-01-08']
	);
});

test('weeks start on Monday', () => {
	// 2026-08-11 is a Tuesday; its week starts on the 10th.
	const size = { unit: /** @type {const} */ ('week'), ms: 604_800_000 };
	assert.equal(bucketKey('2026-08-11T17:00:00Z', size), '2026-08-10');
	assert.equal(bucketKey('2026-08-10T00:00:00Z', size), '2026-08-10');
	assert.equal(bucketKey('2026-08-09T23:00:00Z', size), '2026-08-03');
});

test('datetime-local values round-trip', () => {
	assert.equal(toLocalInput('2026-08-11T17:00:00Z'), '2026-08-11T17:00');
	assert.equal(fromLocalInput('2026-08-11T17:00'), '2026-08-11T17:00:00Z');
	assert.equal(fromLocalInput('2026-08-11T17:00:30'), '2026-08-11T17:00:30Z');
	assert.equal(fromLocalInput(''), '', 'an incomplete input must not become a date');
	assert.equal(fromLocalInput('nonsense'), '');
});
