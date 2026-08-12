/**
 * Archive reads, with a small in-process cache.
 *
 * The manifest changes at most once an hour but the viewer touches it on every
 * navigation, so a short TTL keeps Pixeldrain out of the request path without
 * ever serving anything meaningfully stale. Snapshot PNGs are immutable once
 * written and are not cached here — they are streamed and cached by the browser.
 *
 * @module server/archive
 */

import { fetchJson } from './pixeldrain.js';

/** @typedef {import('$lib/archive.js').SnapshotEntry} SnapshotEntry */
/** @typedef {import('$lib/archive.js').ArchiveIndex} ArchiveIndex */

const TTL_MS = 30_000;

/** @type {Map<string, { at: number, value: any }>} */
const cache = new Map();

/**
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} load
 * @returns {Promise<T>}
 */
async function cached(key, load) {
	const hit = cache.get(key);
	if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

	const value = await load();
	cache.set(key, { at: Date.now(), value });
	return value;
}

/** @type {ArchiveIndex} */
const EMPTY_INDEX = {
	version: 1,
	wall: { width: 6000, height: 4200, tileSize: 256 },
	updated: new Date(0).toISOString(),
	months: [],
	count: 0,
	palette: [],
	latest: null
};

/**
 * @returns {Promise<ArchiveIndex>}
 */
export function getIndex() {
	return cached('index', () => fetchJson('index.json', EMPTY_INDEX));
}

/**
 * Per-hour rollup for a month.
 *
 * @param {string} month - `YYYY-MM`
 * @returns {Promise<{ month: string, hours: import('$lib/archive.js').HourSummary[] }>}
 */
export function getMonthSummary(month) {
	return cached(`summary:${month}`, () =>
		fetchJson(`summary/${month}.json`, { month, hours: [] })
	);
}

/**
 * Every snapshot in one hour — at most 60 of them.
 *
 * @param {string} hour - `YYYY-MM-DDTHH`
 * @returns {Promise<{ hour: string, snapshots: SnapshotEntry[] }>}
 */
export function getHour(hour) {
	return cached(`hour:${hour}`, () =>
		fetchJson(`hours/${hour.slice(0, 7)}/${hour}.json`, { hour, snapshots: [] })
	);
}

/**
 * The whole archive's shape, without any of its entries.
 *
 * At minute cadence the archive gains ~525,000 entries a year. Shipping them
 * all so the page can draw a timeline would be ~150 MB of JSON before the first
 * pixel appears. The per-hour rollups say the same thing about *shape* — when
 * there were snapshots, and how busy each hour was — in a few hundred kilobytes
 * a year. The entries themselves are fetched an hour at a time, as needed.
 *
 * @returns {Promise<{ index: ArchiveIndex, hours: import('$lib/archive.js').HourSummary[] }>}
 */
export async function getSummary() {
	const index = await getIndex();
	const months = await Promise.all(index.months.map((m) => getMonthSummary(m)));
	const hours = months.flatMap((m) => m.hours).sort((a, b) => a.h.localeCompare(b.h));

	return { index, hours };
}

/**
 * @typedef {Object} SignalsIndex
 * @property {number} version
 * @property {string} updated
 * @property {string} source
 * @property {{users:number,signals:number,approved:number}|null} stats
 * @property {number} count
 * @property {import('$lib/signals.js').ArchivedSignal[]} signals
 */

/** @type {SignalsIndex} */
const EMPTY_SIGNALS = {
	version: 1,
	updated: new Date(0).toISOString(),
	source: 'https://signal.filianislost.com',
	stats: null,
	count: 0,
	signals: []
};

/**
 * @returns {Promise<SignalsIndex>}
 */
export function getSignals() {
	return cached('signals', () => fetchJson('signals/index.json', EMPTY_SIGNALS));
}

/**
 * Resolve a stored media filename to its archived path.
 *
 * Only filenames the manifest actually lists resolve. The proxy route is a
 * server-side fetch driven by a URL parameter, so without this it would happily
 * relay anything a caller could name inside the storage account.
 *
 * @param {string} file
 * @returns {Promise<{ path: string, contentType: string, bytes: number }|null>}
 */
export async function findSignalMedia(file) {
	const index = await getSignals();
	const match = index.signals.find((s) => s.media && s.imageFile === file);
	return match?.media
		? { path: match.media.path, contentType: match.media.contentType, bytes: match.media.bytes }
		: null;
}

/**
 * @typedef {Object} TimelapseRender
 * @property {string} id
 * @property {string} title
 * @property {string} path
 * @property {number} bytes
 * @property {string} contentType
 * @property {number} width
 * @property {number} height
 * @property {number} bannerHeight - Rows of generated caption above the wall.
 * @property {number} frames
 * @property {number} fps
 * @property {number} durationSeconds
 * @property {string} coversFrom
 * @property {string} coversTo
 * @property {string} note
 * @property {string} sourceUrl
 * @property {string} pageUrl
 * @property {string} attribution
 * @property {string} mirroredAt
 */

/**
 * @returns {Promise<{ version: number, updated: string, renders: TimelapseRender[] }>}
 */
export function getTimelapses() {
	return cached('timelapse', () =>
		fetchJson('timelapse/index.json', {
			version: 1,
			updated: new Date(0).toISOString(),
			renders: []
		})
	);
}

/**
 * Resolve a render id to its stored object.
 *
 * Same reasoning as the signal media lookup: the proxy turns a URL parameter
 * into a server-side fetch, so only ids the manifest lists may resolve.
 *
 * @param {string} id
 * @returns {Promise<TimelapseRender|null>}
 */
export async function findTimelapse(id) {
	const index = await getTimelapses();
	return index.renders.find((r) => r.id === id) ?? null;
}

/**
 * Resolve a timestamp to its stored file.
 *
 * @param {string} ts
 * @returns {Promise<SnapshotEntry|null>}
 */
export async function findSnapshot(ts) {
	const shard = await getHour(ts.slice(0, 13));
	return shard.snapshots.find((s) => s.ts === ts) ?? null;
}
