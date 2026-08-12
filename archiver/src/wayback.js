/**
 * Wayback Machine client.
 *
 * Only one upstream artefact is worth importing: `ws.filianislost.com/snapshot.png`,
 * the site's own overview render. It is 1500x1050 — a quarter of the canvas's
 * linear resolution — but it covers the whole wall, every time.
 *
 * The level-0 tiles were crawled too, and they *are* full detail, but never
 * more than 18% of the grid on the best day and typically ~14 tiles clustered
 * around the top-left default viewport. Stitching those into an otherwise
 * reduced image would buy about 3.5% of the wall in exchange for a snapshot
 * whose provenance varies pixel by pixel. Not a trade an archive should make.
 *
 * @module wayback
 */

import { log } from './log.js';

const CDX = 'https://web.archive.org/cdx/search/cdx';
const WEB = 'https://web.archive.org/web';

/** The site's overview render, the one asset that covers the whole wall. */
export const SNAPSHOT_URL = 'ws.filianislost.com/snapshot.png';

/**
 * @typedef {Object} WaybackCapture
 * @property {string} timestamp - Wayback's 14-digit capture stamp.
 * @property {string} iso - Same instant, ISO 8601 UTC.
 * @property {string} original - The URL that was captured.
 * @property {string} digest - Wayback's content digest.
 * @property {string} status - HTTP status recorded, or `-` for a revisit record.
 */

/**
 * @param {string} timestamp - `YYYYMMDDHHMMSS`
 * @returns {string} ISO 8601 UTC.
 */
export function timestampToIso(timestamp) {
	const [, y, mo, d, h, mi, s] = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(timestamp) ?? [];
	if (!y) throw new Error(`Unrecognised Wayback timestamp: ${timestamp}`);
	return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
}

/**
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {number} [retries]
 * @returns {Promise<Response>}
 */
async function request(url, init = {}, retries = 4) {
	let lastError;

	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			const response = await fetch(url, {
				...init,
				headers: {
					'User-Agent': 'filianislost-archiver/1.0 (+archival backfill)',
					...(init.headers ?? {})
				},
				signal: AbortSignal.timeout(180000)
			});

			// Wayback answers a hammering client with 429/5xx rather than a ban;
			// backing off properly is the difference between a slow import and no
			// import at all.
			if (response.status === 429 || response.status >= 500) {
				throw new Error(`Wayback returned ${response.status}`);
			}

			return response;
		} catch (err) {
			lastError = err;
			if (attempt < retries) {
				const wait = Math.min(60000, 2000 * 2 ** attempt);
				log.warn('wayback request failed, backing off', {
					wait: `${wait}ms`,
					attempt: attempt + 1,
					error: err instanceof Error ? err.message : String(err)
				});
				await new Promise((r) => setTimeout(r, wait));
			}
		}
	}

	throw lastError;
}

/**
 * Every capture Wayback holds of the overview render.
 *
 * `matchType=prefix` rather than an exact match, because the site appends a
 * `?v=` cache-buster and those are separate CDX rows.
 *
 * Revisit rows (status `-`) are kept. They mark a capture whose bytes were
 * deduplicated against an earlier one, not a failed capture — the content
 * resolves normally on fetch, and dropping them would silently lose real
 * capture times from the timeline.
 *
 * @returns {Promise<WaybackCapture[]>} Ascending by time.
 */
export async function listSnapshotCaptures() {
	const query = new URLSearchParams({
		url: SNAPSHOT_URL,
		matchType: 'prefix',
		output: 'json',
		fl: 'timestamp,original,statuscode,digest'
	});

	const response = await request(`${CDX}?${query}`);
	if (!response.ok) {
		throw new Error(`Wayback CDX query failed: ${response.status}`);
	}

	const rows = await response.json();
	if (!Array.isArray(rows) || rows.length < 2) return [];

	const captures = rows.slice(1).map(([timestamp, original, status, digest]) => ({
		timestamp,
		iso: timestampToIso(timestamp),
		original,
		status,
		digest
	}));

	captures.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
	return captures;
}

/**
 * Download the exact bytes Wayback holds for a capture.
 *
 * The `id_` modifier asks for the original payload rather than the rewritten,
 * toolbar-injected version — essential for a binary, which rewriting corrupts.
 *
 * Wayback silently serves the *nearest* capture when the requested one cannot
 * be replayed. For an archive that is the worst possible failure: it files real
 * pixels under a date they do not belong to. So the response's own account of
 * when it was captured is checked against what was asked for, and a mismatch
 * beyond a small tolerance is refused.
 *
 * @param {WaybackCapture} capture
 * @param {{ toleranceSeconds?: number }} [options]
 * @returns {Promise<{ bytes: Buffer, servedIso: string }>}
 */
export async function fetchCapture(capture, options = {}) {
	const tolerance = options.toleranceSeconds ?? 120;
	const url = `${WEB}/${capture.timestamp}id_/https://${SNAPSHOT_URL}`;

	const response = await request(url);
	if (!response.ok) {
		throw new Error(`capture ${capture.timestamp} unavailable: ${response.status}`);
	}

	const bytes = Buffer.from(await response.arrayBuffer());

	// `x-archive-orig-date` is the origin's own Date header from the moment of
	// capture — a stronger claim than Memento-Datetime, which describes the
	// archived resource rather than the response.
	const origDate = response.headers.get('x-archive-orig-date');
	const memento = response.headers.get('memento-datetime');
	const servedAt = origDate ?? memento;

	if (servedAt) {
		const served = new Date(servedAt);
		const wanted = new Date(capture.iso);
		const drift = Math.abs(served.getTime() - wanted.getTime()) / 1000;
		if (Number.isFinite(drift) && drift > tolerance) {
			throw new Error(
				`capture ${capture.timestamp} resolved to ${served.toISOString()} ` +
					`(${Math.round(drift)}s away); refusing to file it under the wrong time`
			);
		}
		return { bytes, servedIso: served.toISOString().replace(/\.\d{3}Z$/, 'Z') };
	}

	log.warn('capture served without a datetime header, trusting the CDX time', {
		timestamp: capture.timestamp
	});
	return { bytes, servedIso: capture.iso };
}

/**
 * A page capture's replay URL, recorded as provenance.
 *
 * @param {string} timestamp
 * @returns {string}
 */
export function provenanceUrl(timestamp) {
	return `${WEB}/${timestamp}id_/https://${SNAPSHOT_URL}`;
}
