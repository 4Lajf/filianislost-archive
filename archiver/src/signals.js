/**
 * Archive of the site's Signal Archive — the submitted sightings, not the wall.
 *
 * Two endpoints have to be read to get a complete picture, and neither is
 * sufficient alone:
 *
 *   /fetch       paginated feed, offset-based, capped at 10 per page
 *   /highlights  a curated list
 *
 * `/fetch` runs out after 31 entries while `/stats` reports 43 approved. The
 * missing 12 exist only in `/highlights` and cannot be reached by paging the
 * feed at all. Merging both, keyed on `num_id`, is the only way to see
 * everything the site is publishing.
 *
 * Media is stored alongside the metadata, because a list of filenames pointing
 * at someone else's server is not an archive of anything.
 *
 * @module signals
 */

import { createHash } from 'node:crypto';
import { config } from './config.js';
import { putFile, putJson, getJson, stat } from './pixeldrain.js';
import { log } from './log.js';

const BASE = 'https://signal.filianislost.com';

/** Server caps a page at 10 regardless of what is asked for. */
const PAGE = 10;

/** Offsets to walk before assuming the feed is misbehaving. */
const MAX_OFFSET = 5000;

export const SIGNALS_INDEX = 'signals/index.json';

/**
 * @typedef {Object} RawSignal
 * @property {number} num_id
 * @property {string} name
 * @property {string} location
 * @property {string} tag
 * @property {string} image_file
 * @property {string} submitted_at - Epoch milliseconds, as a string.
 */

/**
 * @typedef {Object} ArchivedSignal
 * @property {number} numId
 * @property {string} name
 * @property {string} location
 * @property {string} tag
 * @property {string} submittedAt - ISO 8601 UTC.
 * @property {string} imageFile - The site's filename, or an `embed:id` reference.
 * @property {string[]} sources - Which endpoints listed it: `fetch`, `highlights`.
 * @property {{ path: string, bytes: number, sha256: string, contentType: string }|null} media
 * @property {{ kind: string, id: string }|null} external - Set for YouTube/Twitch embeds.
 * @property {string} firstSeen - When this archive first saw it.
 * @property {string} lastSeen
 * @property {boolean} missing - True once the site stops listing it.
 */

/**
 * @param {string} url
 * @param {number} [retries]
 * @returns {Promise<Response>}
 */
async function request(url, retries = 4) {
	let lastError;

	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			const response = await fetch(url, {
				headers: {
					'User-Agent': config.capture.userAgent,
					Accept: '*/*'
				},
				signal: AbortSignal.timeout(90000)
			});
			if (response.status === 429 || response.status >= 500) {
				throw new Error(`signal archive returned ${response.status}`);
			}
			return response;
		} catch (err) {
			lastError = err;
			// The host drops connections outright when hit too fast, so this backs
			// off rather than retrying immediately into the same wall.
			if (attempt < retries) await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
		}
	}

	throw lastError;
}

/**
 * @param {string} path
 * @returns {Promise<any>}
 */
async function getJsonFrom(path) {
	const response = await request(`${BASE}${path}`);
	if (!response.ok) throw new Error(`GET ${path} failed: ${response.status}`);
	return response.json();
}

/**
 * Walk the paginated feed in one direction.
 *
 * @param {'0'|'1'} desc
 * @returns {Promise<RawSignal[]>}
 */
async function walkFeed(desc) {
	/** @type {RawSignal[]} */
	const out = [];
	let after = 0;

	while (after < MAX_OFFSET) {
		const page = await getJsonFrom(
			`/fetch?tag=&after=${after}&limit=${PAGE}&at=${Date.now()}&desc=${desc}`
		);
		if (!Array.isArray(page) || page.length === 0) break;

		out.push(...page);
		after += page.length;
		await new Promise((r) => setTimeout(r, 200));
	}

	return out;
}

/**
 * Every signal the site will show, from both endpoints.
 *
 * @returns {Promise<{ signals: Map<number, { raw: RawSignal, sources: Set<string> }>, stats: any }>}
 */
export async function fetchAllSignals() {
	const stats = await getJsonFrom('/stats');

	/** @type {Map<number, { raw: RawSignal, sources: Set<string> }>} */
	const merged = new Map();

	/**
	 * @param {RawSignal[]} list
	 * @param {string} source
	 */
	const absorb = (list, source) => {
		for (const raw of list) {
			const existing = merged.get(raw.num_id);
			if (existing) existing.sources.add(source);
			else merged.set(raw.num_id, { raw, sources: new Set([source]) });
		}
	};

	// Both orderings, because a feed that paginates by offset can drop entries
	// when the underlying list shifts between requests.
	absorb(await walkFeed('0'), 'fetch');
	absorb(await walkFeed('1'), 'fetch');
	absorb(await getJsonFrom('/highlights'), 'highlights');

	log.info('signals discovered', {
		total: merged.size,
		approvedPerStats: stats?.approved ?? 'unknown',
		signalsSubmitted: stats?.signals ?? 'unknown'
	});

	if (stats?.approved && merged.size < stats.approved) {
		log.warn('fewer signals reachable than the site reports approved', {
			reachable: merged.size,
			approved: stats.approved
		});
	}

	return { signals: merged, stats };
}

/**
 * Classify an `image_file`. Most are uploads; some are references to a video
 * platform, which are recorded but obviously not downloadable.
 *
 * @param {string} imageFile
 * @returns {{ kind: string, id: string }|null}
 */
export function parseExternal(imageFile) {
	const match = /^(youtube|twitch):(.+)$/.exec(imageFile ?? '');
	return match ? { kind: match[1], id: match[2] } : null;
}

/**
 * Download and store one signal's media, unless it is already stored.
 *
 * @param {string} imageFile
 * @param {ArchivedSignal|undefined} previous
 * @returns {Promise<ArchivedSignal['media']>}
 */
async function archiveMedia(imageFile, previous) {
	const path = `signals/media/${imageFile}`;

	// Uploads are UUID-named, so a filename that is already stored at the same
	// size is the same file. Re-downloading 33 MB on every run to prove that
	// would be rude to a host that already drops connections when pushed.
	if (previous?.media?.path === path) {
		const stored = await stat(path);
		if (stored && stored.file_size === previous.media.bytes) return previous.media;
	}

	const response = await request(`${BASE}/static/uploads/${encodeURIComponent(imageFile)}`);
	if (!response.ok) throw new Error(`media ${imageFile}: ${response.status}`);

	const bytes = Buffer.from(await response.arrayBuffer());
	if (bytes.length === 0) throw new Error(`media ${imageFile}: empty response`);

	await putFile(path, bytes, response.headers.get('content-type') ?? 'application/octet-stream');

	return {
		path,
		bytes: bytes.length,
		sha256: createHash('sha256').update(bytes).digest('hex'),
		contentType: response.headers.get('content-type') ?? 'application/octet-stream'
	};
}

/**
 * Capture the current state of the signal archive.
 *
 * Incremental and idempotent. Media already stored is not fetched again,
 * `firstSeen` is preserved across runs, and a signal the site stops listing is
 * marked `missing` rather than deleted — an archive that quietly drops things
 * when the source does is not much of an archive.
 *
 * @param {{ dryRun?: boolean }} [options]
 * @returns {Promise<{ total: number, stored: number, failed: number, missing: number }>}
 */
export async function runSignalArchive(options = {}) {
	const { signals, stats } = await fetchAllSignals();

	/** @type {{ signals: ArchivedSignal[] }} */
	const existingIndex = await getJson(SIGNALS_INDEX, { signals: [] });
	/** @type {Map<number, ArchivedSignal>} */
	const previous = new Map(existingIndex.signals.map((s) => [s.numId, s]));

	const now = new Date().toISOString();
	/** @type {ArchivedSignal[]} */
	const archived = [];
	let stored = 0;
	let failed = 0;

	for (const [numId, { raw, sources }] of [...signals].sort((a, b) => a[0] - b[0])) {
		const before = previous.get(numId);
		const external = parseExternal(raw.image_file);

		/** @type {ArchivedSignal} */
		const entry = {
			numId,
			name: raw.name ?? '',
			location: raw.location ?? '',
			tag: raw.tag ?? '',
			submittedAt: new Date(Number(raw.submitted_at)).toISOString(),
			imageFile: raw.image_file ?? '',
			sources: [...sources].sort(),
			media: null,
			external,
			firstSeen: before?.firstSeen ?? now,
			lastSeen: now,
			missing: false
		};

		if (!external && raw.image_file) {
			if (options.dryRun) {
				entry.media = before?.media ?? null;
			} else {
				try {
					entry.media = await archiveMedia(raw.image_file, before);
					if (entry.media !== before?.media) stored++;
				} catch (err) {
					failed++;
					log.error('media could not be archived', {
						numId,
						error: err instanceof Error ? err.message : err
					});
					// Keep whatever was stored on an earlier run rather than
					// downgrading the record to nothing.
					entry.media = before?.media ?? null;
				}
			}
			await new Promise((r) => setTimeout(r, 250));
		}

		archived.push(entry);
	}

	// Anything the site no longer lists stays in the archive, flagged.
	let missing = 0;
	for (const [numId, before] of previous) {
		if (signals.has(numId)) continue;
		missing++;
		archived.push({ ...before, missing: true });
	}
	archived.sort((a, b) => a.numId - b.numId);

	if (options.dryRun) {
		log.info('dry run, nothing written', { total: archived.length, missing });
		return { total: archived.length, stored: 0, failed, missing };
	}

	await putJson(SIGNALS_INDEX, {
		version: 1,
		updated: now,
		source: BASE,
		stats,
		count: archived.filter((s) => !s.missing).length,
		signals: archived
	});

	log.info('signal archive updated', {
		total: archived.length,
		mediaStored: stored,
		failed,
		missing
	});

	return { total: archived.length, stored, failed, missing };
}
