/**
 * Main-thread wrapper around the diff worker.
 *
 * One worker is kept alive across comparisons; spinning one up per diff would
 * add startup cost to an operation users repeat constantly while scrubbing.
 *
 * @module diff
 */

import DiffWorker from '$lib/workers/diff.worker.js?worker';

/**
 * @typedef {Object} DiffStats
 * @property {number} changed
 * @property {number} added - Pixels painted on previously empty wall.
 * @property {number} removed - Pixels returned to empty wall.
 * @property {number} recolored - Pixels painted a different colour.
 * @property {number} total
 * @property {{x:number,y:number,w:number,h:number}|null} bbox
 */

/**
 * @typedef {Object} DiffResult
 * @property {ImageBitmap} overlay
 * @property {DiffStats} stats
 * @property {Array<{x:number,y:number,w:number,h:number,count:number}>} regions
 */

/** @type {Worker|null} */
let worker = null;

/**
 * Compare two snapshots.
 *
 * The bitmaps are drawn into an OffscreenCanvas inside the worker, so they are
 * cloned rather than transferred and the caller keeps its own usable copies.
 *
 * @param {ImageBitmap} before
 * @param {ImageBitmap} after
 * @returns {Promise<DiffResult>}
 */
export function diffSnapshots(before, after) {
	if (!worker) worker = new DiffWorker();
	const active = worker;

	return new Promise((resolve, reject) => {
		/** @param {MessageEvent} event */
		const onMessage = (event) => {
			cleanup();
			if (event.data.ok) resolve(event.data);
			else reject(new Error(event.data.error));
		};

		/** @param {ErrorEvent} event */
		const onError = (event) => {
			cleanup();
			// A crashed worker cannot be reused.
			active.terminate();
			if (worker === active) worker = null;
			reject(new Error(event.message || 'The diff worker failed'));
		};

		function cleanup() {
			active.removeEventListener('message', onMessage);
			active.removeEventListener('error', onError);
		}

		active.addEventListener('message', onMessage);
		active.addEventListener('error', onError);
		active.postMessage({ before, after });
	});
}
