/**
 * The archive index.
 *
 * Sharded around the write pattern, because at minute cadence the manifest is
 * rewritten 1,440 times a day and gains ~525,000 entries a year. Two things
 * follow from that, and they pull in opposite directions:
 *
 *   Detail shards must be small, because every capture rewrites one. An hour
 *   holds at most 60 entries (~20 KB). A day would be 430 KB rewritten every
 *   minute — 600 MB of manifest churn a day to record that nothing happened.
 *
 *   The overview must be small, because the viewer loads all of it. So each
 *   month also carries a per-hour rollup: counts and change totals only, no
 *   entries. A year of those is a few hundred kilobytes, which is the
 *   difference between a timeline that opens and one that downloads 150 MB of
 *   JSON first.
 *
 * `index.json` stays tiny: geometry, palette, coverage, and the latest entry.
 *
 * @module manifest
 */

import { getJson, putJson } from './pixeldrain.js';
import { config } from './config.js';

export const INDEX_PATH = 'index.json';

/** Manifest layout version. 1 was month shards, before minute cadence. */
export const MANIFEST_VERSION = 2;

/**
 * One archived capture.
 * @typedef {Object} SnapshotEntry
 * @property {string} ts - Capture time, ISO 8601 UTC.
 * @property {string} file - Path of the PNG relative to the archive root.
 * @property {number} bytes
 * @property {string} hash - sha256 of the raw canvas pixels.
 * @property {boolean} indexed - Whether the PNG is palette-encoded.
 * @property {number} colors - Distinct colours in the capture.
 * @property {number|null} changed - Pixels differing from `prev`.
 * @property {string|null} prev - `ts` of the snapshot this was compared against.
 * @property {{x:number,y:number,w:number,h:number}|null} bbox - Bounds of the change.
 * @property {boolean} dedup - True when `file` points at an earlier, identical capture.
 * @property {number} captureMs
 * @property {'live'|'wayback'} [source] - Absent means live.
 * @property {'full'|'reduced'} [detail] - `reduced` marks a snapshot recovered from
 *   the site's 1500x1050 overview render and upscaled to canvas geometry; each of
 *   its "pixels" is a 4x4 block, not something a person placed. Absent means full.
 * @property {number} [sourceWidth] - Resolution the pixels were recovered at.
 * @property {number} [sourceHeight]
 * @property {string} [sourceUrl] - Provenance: where a backfilled snapshot came from.
 * @property {string} [waybackTimestamp]
 */

/**
 * Per-hour rollup. Deliberately terse — this is the part the viewer downloads
 * in full, and every byte is multiplied by 8,760 a year.
 *
 * @typedef {Object} HourSummary
 * @property {string} h - `YYYY-MM-DDTHH`.
 * @property {number} n - Snapshots in the hour.
 * @property {number} c - Total changed pixels across the hour.
 * @property {number} [r] - 1 when every snapshot in the hour is reduced-detail.
 */

/**
 * Archive head.
 * @typedef {Object} ArchiveIndex
 * @property {number} version
 * @property {{width:number,height:number,tileSize:number}} wall
 * @property {string} updated
 * @property {string[]} months - `YYYY-MM`, ascending.
 * @property {number} count
 * @property {string[]} palette
 * @property {SnapshotEntry|null} latest
 * @property {{from: string|null, to: string|null}} [coverage]
 */

/**
 * @param {string} ts
 * @returns {string} `YYYY-MM-DDTHH`
 */
export function hourKey(ts) {
	return ts.slice(0, 13);
}

/**
 * @param {string} hour - `YYYY-MM-DDTHH`
 * @returns {string}
 */
export function hourPath(hour) {
	return `hours/${hour.slice(0, 7)}/${hour}.json`;
}

/**
 * @param {string} month - `YYYY-MM`
 * @returns {string}
 */
export function summaryPath(month) {
	return `summary/${month}.json`;
}

/**
 * @returns {ArchiveIndex}
 */
function emptyIndex() {
	return {
		version: MANIFEST_VERSION,
		wall: {
			width: config.wall.width,
			height: config.wall.height,
			tileSize: config.wall.tileSize
		},
		updated: new Date().toISOString(),
		months: [],
		count: 0,
		palette: [],
		latest: null,
		coverage: { from: null, to: null }
	};
}

/**
 * @returns {Promise<ArchiveIndex>}
 */
export async function loadIndex() {
	return getJson(INDEX_PATH, emptyIndex());
}

/**
 * @param {string} hour - `YYYY-MM-DDTHH`
 * @returns {Promise<{ hour: string, snapshots: SnapshotEntry[] }>}
 */
export async function loadHour(hour) {
	return getJson(hourPath(hour), { hour, snapshots: [] });
}

/**
 * @param {string} month - `YYYY-MM`
 * @returns {Promise<{ month: string, hours: HourSummary[] }>}
 */
export async function loadSummary(month) {
	return getJson(summaryPath(month), { month, hours: [] });
}

/**
 * The most recent entry strictly older than `ts`.
 *
 * Not simply `index.latest`: re-running a slot (a retry after a failure, or a
 * backfill) makes the newest entry the very slot being written, and comparing a
 * capture against itself would report zero change and a self-referential `prev`.
 *
 * Walks backwards an hour at a time. Bounded so a long gap in the archive — the
 * service was off for a week — cannot turn into thousands of lookups.
 *
 * @param {ArchiveIndex} index
 * @param {string} ts
 * @param {number} [maxHoursBack]
 * @returns {Promise<SnapshotEntry|null>}
 */
export async function findPrevious(index, ts, maxHoursBack = 48) {
	const cursor = new Date(`${hourKey(ts)}:00:00Z`);

	for (let i = 0; i <= maxHoursBack; i++) {
		const hour = cursor.toISOString().slice(0, 13);
		const shard = await loadHour(hour);
		const older = shard.snapshots.filter((s) => s.ts < ts);
		if (older.length) return older[older.length - 1];
		cursor.setUTCHours(cursor.getUTCHours() - 1);
	}

	// Nothing nearby. Fall back to the head, which is correct whenever the gap
	// is longer than the walk above.
	if (index.latest && index.latest.ts < ts) return index.latest;
	return null;
}

/**
 * Every entry in the archive, oldest first.
 *
 * Walks the month rollups to learn which hours exist, then loads only those
 * shards — so a year of minute captures costs 8,760 reads rather than 525,600,
 * and empty stretches cost nothing at all.
 *
 * @param {ArchiveIndex} index
 * @returns {AsyncGenerator<SnapshotEntry>}
 */
export async function* iterateEntries(index) {
	for (const month of [...index.months].sort()) {
		const summary = await loadSummary(month);
		for (const hour of [...summary.hours].sort((a, b) => a.h.localeCompare(b.h))) {
			const shard = await loadHour(hour.h);
			for (const entry of shard.snapshots) yield entry;
		}
	}
}

/**
 * Recompute a month's rollup from the hour shards it references.
 *
 * @param {string} month
 * @param {HourSummary} touched - The hour that just changed.
 * @returns {Promise<void>}
 */
async function updateSummary(month, touched) {
	const summary = await loadSummary(month);
	const at = summary.hours.findIndex((h) => h.h === touched.h);

	if (at >= 0) summary.hours[at] = touched;
	else summary.hours.push(touched);
	summary.hours.sort((a, b) => a.h.localeCompare(b.h));

	await putJson(summaryPath(month), summary);
}

/**
 * Commit a new entry: write its hour shard, refresh the month rollup, then the
 * head.
 *
 * Order matters. The shard holds the only copy of the entry, so it is written
 * first; a crash after it leaves a snapshot that is stored and listed, and the
 * next run repairs the rollup and head. The reverse order would advertise an
 * entry no shard contains.
 *
 * @param {ArchiveIndex} index
 * @param {SnapshotEntry} entry
 * @returns {Promise<ArchiveIndex>}
 */
export async function commitEntry(index, entry) {
	const hour = hourKey(entry.ts);
	const month = entry.ts.slice(0, 7);
	const shard = await loadHour(hour);

	const existing = shard.snapshots.findIndex((s) => s.ts === entry.ts);
	if (existing >= 0) shard.snapshots[existing] = entry;
	else shard.snapshots.push(entry);
	shard.snapshots.sort((a, b) => a.ts.localeCompare(b.ts));

	await putJson(hourPath(hour), shard);

	await updateSummary(month, {
		h: hour,
		n: shard.snapshots.length,
		c: shard.snapshots.reduce((sum, s) => sum + (s.changed ?? 0), 0),
		...(shard.snapshots.every((s) => s.detail === 'reduced') ? { r: 1 } : {})
	});

	const months = index.months.includes(month) ? index.months : [...index.months, month].sort();
	const coverage = index.coverage ?? { from: null, to: null };

	const next = {
		...index,
		version: MANIFEST_VERSION,
		wall: emptyIndex().wall,
		updated: new Date().toISOString(),
		months,
		count: index.count + (existing >= 0 ? 0 : 1),
		latest: !index.latest || entry.ts >= index.latest.ts ? entry : index.latest,
		coverage: {
			from: !coverage.from || entry.ts < coverage.from ? entry.ts : coverage.from,
			to: !coverage.to || entry.ts > coverage.to ? entry.ts : coverage.to
		}
	};

	await putJson(INDEX_PATH, next);
	return next;
}
