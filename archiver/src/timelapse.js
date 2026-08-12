/**
 * Mirroring the community timelapse renders.
 *
 * Someone else did work worth keeping: the-wall.vai-rice.space rendered the
 * whole of phase 1 — 3 to 19 June 2026, ending hours before the wall was wiped
 * — as a 6000x4260 video, 5,507 frames at roughly one every four minutes. That
 * is far finer than anything the Wayback Machine preserved of the same period,
 * where the best we can do is a couple of captures a day.
 *
 * It is mirrored as a video rather than unpacked into snapshots, deliberately:
 *
 *   H.264 at yuv420p is lossy, and lossy in exactly the way that hurts here.
 *   The wall has 35 flat colours; a sampled frame decodes to between 200,000
 *   and 700,000, because chroma subsampling and DCT ringing smear every hard
 *   edge in a canvas made entirely of hard edges. Those frames cannot be
 *   compared against a real capture, and filing them in the snapshot timeline
 *   would put pixels nobody placed next to pixels somebody did.
 *
 * As a video it is honest about what it is, costs 819 MB instead of several
 * gigabytes of re-encoded frames, and plays the way a timelapse should.
 *
 * @module timelapse
 */

import { config } from './config.js';
import { putJson, getJson, stat } from './pixeldrain.js';
import { log } from './log.js';

export const TIMELAPSE_INDEX = 'timelapse/index.json';

/**
 * @typedef {Object} TimelapseSource
 * @property {string} id
 * @property {string} title
 * @property {string} url - Where the render lives.
 * @property {string} pageUrl - The human page presenting it, for attribution.
 * @property {string} attribution
 * @property {string} coversFrom - First frame's stamp, ISO 8601 UTC.
 * @property {string} coversTo - Last frame's stamp.
 * @property {number} frames
 * @property {number} fps
 * @property {number} width
 * @property {number} height
 * @property {number} bannerHeight - Rows of generated caption above the wall.
 * @property {string} note
 */

/**
 * The renders worth mirroring.
 *
 * Geometry and coverage were read off the file itself rather than assumed: the
 * frames are 6000x4260, which is the 6000x4200 canvas with a 60-row caption bar
 * generated on top. The viewer crops that off so the wall lines up with every
 * other view in this archive.
 *
 * @type {TimelapseSource[]}
 */
export const SOURCES = [
	{
		id: 'phase1',
		title: 'Phase 1 — the wall before the wipe',
		url: 'https://the-wall.vai-rice.space/assets/wall-phase-1-master.mp4',
		pageUrl: 'https://the-wall.vai-rice.space/phase1-timelapse.html',
		attribution: 'the-wall.vai-rice.space',
		coversFrom: '2026-06-03T18:34:00Z',
		coversTo: '2026-06-19T17:24:00Z',
		frames: 5507,
		fps: 8,
		width: 6000,
		height: 4260,
		bannerHeight: 60,
		note: 'Ends hours before the wall was wiped on 19 June 2026.'
	}
];

/**
 * Copy a render into the archive without ever holding it in memory.
 *
 * The file is 819 MB and the container runs with a 768 MB heap, so buffering it
 * is not a performance question — it is the difference between working and
 * dying. The source response body is piped straight into the upload request.
 *
 * @param {TimelapseSource} source
 * @returns {Promise<{ path: string, bytes: number, contentType: string, skipped: boolean }>}
 */
export async function mirrorSource(source) {
	const path = `timelapse/${source.id}.mp4`;

	const head = await fetch(source.url, {
		method: 'HEAD',
		headers: { 'User-Agent': config.capture.userAgent },
		signal: AbortSignal.timeout(120000)
	});
	if (!head.ok) throw new Error(`source HEAD failed: ${head.status}`);

	const expected = Number(head.headers.get('content-length'));
	const contentType = head.headers.get('content-type') ?? 'video/mp4';
	if (!Number.isFinite(expected) || expected <= 0) {
		throw new Error('source did not report a size; refusing to stream blind');
	}

	const stored = await stat(path);
	if (stored && stored.file_size === expected) {
		log.info('already mirrored, skipping', { id: source.id, MB: (expected / 1e6).toFixed(0) });
		return { path, bytes: expected, contentType, skipped: true };
	}

	log.info('mirroring render', {
		id: source.id,
		MB: (expected / 1e6).toFixed(0),
		from: source.attribution
	});

	const response = await fetch(source.url, {
		headers: { 'User-Agent': config.capture.userAgent },
		// Generous: this is hundreds of megabytes over someone's hobby host.
		signal: AbortSignal.timeout(3600000)
	});
	if (!response.ok || !response.body) {
		throw new Error(`source GET failed: ${response.status}`);
	}

	let transferred = 0;
	let lastLogged = 0;
	const progress = new TransformStream({
		transform(chunk, controller) {
			transferred += chunk.length;
			if (transferred - lastLogged >= 100_000_000) {
				lastLogged = transferred;
				log.info('mirroring progress', {
					id: source.id,
					percent: ((transferred / expected) * 100).toFixed(0)
				});
			}
			controller.enqueue(chunk);
		}
	});

	const target =
		`https://pixeldrain.com/api/filesystem/me` +
		`${config.pixeldrain.root}/${path}`.replace(/\/+/g, '/') +
		'?make_parents=true';

	const upload = await fetch(target, {
		method: 'PUT',
		headers: {
			'Content-Type': contentType,
			'Content-Length': String(expected),
			Authorization: `Basic ${Buffer.from(`:${config.pixeldrain.apiKey}`).toString('base64')}`
		},
		body: response.body.pipeThrough(progress),
		// Required by undici when the body is a stream: we finish sending before
		// we start reading the reply.
		duplex: 'half',
		signal: AbortSignal.timeout(3600000)
	});

	if (!upload.ok) {
		const detail = await upload.text().catch(() => '');
		throw new Error(`upload failed: ${upload.status} ${detail}`);
	}
	await upload.json().catch(() => ({}));

	// Same verify-after-write habit as every other upload here: a stored object
	// that is the wrong size is worse than a failed one, because it looks fine.
	const check = await stat(path);
	if (!check) throw new Error('object missing after upload');
	if (check.file_size !== expected) {
		throw new Error(`verify failed: stored ${check.file_size} bytes, expected ${expected}`);
	}

	log.info('mirrored', { id: source.id, MB: (expected / 1e6).toFixed(0) });
	return { path, bytes: expected, contentType, skipped: false };
}

/**
 * Mirror every known render and record what was captured.
 *
 * @param {{ only?: string }} [options]
 * @returns {Promise<{ mirrored: number, skipped: number, failed: number }>}
 */
export async function runTimelapseMirror(options = {}) {
	const existing = await getJson(TIMELAPSE_INDEX, { renders: [] });
	/** @type {Map<string, any>} */
	const byId = new Map(existing.renders.map((/** @type {any} */ r) => [r.id, r]));

	let mirrored = 0;
	let skipped = 0;
	let failed = 0;

	for (const source of SOURCES) {
		if (options.only && source.id !== options.only) continue;

		try {
			const result = await mirrorSource(source);
			if (result.skipped) skipped++;
			else mirrored++;

			byId.set(source.id, {
				id: source.id,
				title: source.title,
				path: result.path,
				bytes: result.bytes,
				contentType: result.contentType,
				width: source.width,
				height: source.height,
				bannerHeight: source.bannerHeight,
				frames: source.frames,
				fps: source.fps,
				durationSeconds: source.frames / source.fps,
				coversFrom: source.coversFrom,
				coversTo: source.coversTo,
				note: source.note,
				sourceUrl: source.url,
				pageUrl: source.pageUrl,
				attribution: source.attribution,
				mirroredAt: byId.get(source.id)?.mirroredAt ?? new Date().toISOString(),
				lastChecked: new Date().toISOString()
			});
		} catch (err) {
			failed++;
			log.error('mirror failed', {
				id: source.id,
				error: err instanceof Error ? err.message : err
			});
		}
	}

	await putJson(TIMELAPSE_INDEX, {
		version: 1,
		updated: new Date().toISOString(),
		renders: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
	});

	log.info('timelapse mirror complete', { mirrored, skipped, failed });
	return { mirrored, skipped, failed };
}
