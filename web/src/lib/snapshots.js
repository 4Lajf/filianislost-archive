/**
 * Client-side snapshot loading.
 *
 * Decoded snapshots are big — a 6000x4200 bitmap is ~100 MB of GPU-backed
 * memory — so they are cached deliberately and in small numbers rather than
 * left to accumulate. Scrubbing a timeline would otherwise decode the same
 * handful of images over and over, or hoard every one it ever touched.
 *
 * @module snapshots
 */

import { snapshotUrl } from '$lib/archive.js';

/** Bitmaps kept decoded. Enough for a scrub back and forth plus a comparison. */
const MAX_CACHED = 6;

/** @type {Map<string, ImageBitmap>} */
const cache = new Map();
/** @type {Map<string, Promise<ImageBitmap>>} */
const inflight = new Map();

/**
 * Decode a snapshot, reusing a cached bitmap when there is one.
 *
 * Deduplicated hours share a hash, and therefore share a decode: an unchanged
 * wall costs one download and one bitmap however many hours it spans.
 *
 * @param {string} ts
 * @param {string} hash - Canvas hash; the real cache key.
 * @returns {Promise<ImageBitmap>}
 */
export async function loadSnapshot(ts, hash) {
	const hit = cache.get(hash);
	if (hit) {
		// Refresh recency.
		cache.delete(hash);
		cache.set(hash, hit);
		return hit;
	}

	const pending = inflight.get(hash);
	if (pending) return pending;

	const promise = (async () => {
		const response = await fetch(snapshotUrl(ts));
		if (!response.ok) {
			throw new Error(`Could not load the snapshot for ${ts} (${response.status})`);
		}

		const bitmap = await createImageBitmap(await response.blob());
		cache.set(hash, bitmap);
		evict();
		return bitmap;
	})();

	inflight.set(hash, promise);
	try {
		return await promise;
	} finally {
		inflight.delete(hash);
	}
}

/**
 * Drop the least recently used bitmaps, closing them so the memory is actually
 * released rather than left for the GC to notice eventually.
 * @returns {void}
 */
function evict() {
	while (cache.size > MAX_CACHED) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) return;
		cache.get(oldest)?.close();
		cache.delete(oldest);
	}
}

/**
 * @returns {void}
 */
export function clearSnapshots() {
	for (const bitmap of cache.values()) bitmap.close();
	cache.clear();
}
