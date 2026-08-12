/**
 * Tests for navigating an archive too large to hold in memory.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveCursor } from '../src/lib/cursor.js';

/**
 * A fake archive: `minutes` snapshots per listed hour, served by a loader that
 * counts how often it is asked. Nothing here touches the network.
 *
 * @param {string[]} hourKeys - `YYYY-MM-DDTHH`, ascending.
 * @param {number} [perHour]
 */
function fakeArchive(hourKeys, perHour = 60) {
	const loads = [];
	const hours = hourKeys.map((h) => ({ h, n: perHour, c: 1 }));

	const cursor = new ArchiveCursor(hours, async (hour) => {
		loads.push(hour);
		if (!hourKeys.includes(hour)) return { snapshots: [] };
		return {
			snapshots: Array.from({ length: perHour }, (_, i) => ({
				ts: `${hour}:${String(i).padStart(2, '0')}:00Z`,
				file: `${hour}-${i}.png`,
				hash: `${hour}-${i}`,
				bytes: 1,
				indexed: true,
				colors: 35,
				changed: i,
				prev: null,
				bbox: null,
				dedup: false,
				captureMs: 0
			}))
		};
	});

	return { cursor, loads };
}

test('total comes from the rollup, without loading anything', async () => {
	const { cursor, loads } = fakeArchive(['2026-01-01T00', '2026-01-01T01'], 60);
	assert.equal(cursor.total, 120);
	assert.equal(loads.length, 0, 'counting must not fetch entries');
});

test('an hour is fetched once and remembered', async () => {
	const { cursor, loads } = fakeArchive(['2026-01-01T00']);

	await cursor.entries('2026-01-01T00');
	await cursor.entries('2026-01-01T00');
	await cursor.at('2026-01-01T00:05:00Z');

	assert.equal(loads.length, 1, 'repeat access must not refetch');
});

test('concurrent requests for the same hour share one fetch', async () => {
	const { cursor, loads } = fakeArchive(['2026-01-01T00']);

	await Promise.all([
		cursor.entries('2026-01-01T00'),
		cursor.entries('2026-01-01T00'),
		cursor.entries('2026-01-01T00')
	]);

	assert.equal(loads.length, 1);
});

test('stepping walks within an hour', async () => {
	const { cursor } = fakeArchive(['2026-01-01T00']);

	const next = await cursor.step('2026-01-01T00:05:00Z', 1);
	assert.equal(next?.ts, '2026-01-01T00:06:00Z');

	const prev = await cursor.step('2026-01-01T00:05:00Z', -1);
	assert.equal(prev?.ts, '2026-01-01T00:04:00Z');
});

test('stepping crosses into the next hour that exists', async () => {
	const { cursor } = fakeArchive(['2026-01-01T00', '2026-01-01T01'], 3);

	const next = await cursor.step('2026-01-01T00:02:00Z', 1);
	assert.equal(next?.ts, '2026-01-01T01:00:00Z');

	const back = await cursor.step('2026-01-01T01:00:00Z', -1);
	assert.equal(back?.ts, '2026-01-01T00:02:00Z');
});

test('stepping skips a gap in one hop rather than walking empty hours', async () => {
	// A week of downtime must not cost 168 fetches.
	const { cursor, loads } = fakeArchive(['2026-01-01T00', '2026-01-08T00'], 2);

	const next = await cursor.step('2026-01-01T00:01:00Z', 1);
	assert.equal(next?.ts, '2026-01-08T00:00:00Z');
	assert.ok(loads.length <= 2, `expected at most 2 loads, got ${loads.length}`);
});

test('stepping past the ends returns nothing', async () => {
	const { cursor } = fakeArchive(['2026-01-01T00'], 2);

	assert.equal(await cursor.step('2026-01-01T00:01:00Z', 1), null);
	assert.equal(await cursor.step('2026-01-01T00:00:00Z', -1), null);
});

test('nearest looks into neighbouring hours, not just the one containing the time', async () => {
	// The closest snapshot to 01:00 is 00:59, in the previous hour entirely.
	const { cursor } = fakeArchive(['2026-01-01T00', '2026-01-01T02'], 60);

	const found = await cursor.nearest('2026-01-01T01:00:00Z');
	assert.equal(found?.ts, '2026-01-01T00:59:00Z');
});

test('nearest clamps to the archive when asked for a time outside it', async () => {
	const { cursor } = fakeArchive(['2026-01-01T00'], 5);

	assert.equal((await cursor.nearest('2020-01-01T00:00:00Z'))?.ts, '2026-01-01T00:00:00Z');
	assert.equal((await cursor.nearest('2030-01-01T00:00:00Z'))?.ts, '2026-01-01T00:04:00Z');
});

test('an empty archive answers without throwing', async () => {
	const { cursor } = fakeArchive([]);
	assert.equal(await cursor.nearest('2026-01-01T00:00:00Z'), null);
	assert.equal(cursor.total, 0);
	assert.equal(cursor.firstHour, null);
});

test('the hour cache is bounded so long scrubbing cannot grow without limit', async () => {
	const keys = Array.from({ length: 120 }, (_, i) =>
		new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString().slice(0, 13)
	);
	const { cursor } = fakeArchive(keys, 1);

	for (const key of keys) await cursor.entries(key);

	assert.ok(cursor.cache.size <= 48, `cache grew to ${cursor.cache.size}`);
});
