/**
 * Import the wall's history from the Wayback Machine.
 *
 * What is recoverable, and what is not:
 *
 * The site's overview render (`snapshot.png`, 1500x1050) was crawled regularly
 * and covers the whole wall, so the shape of the wall's history is recoverable
 * back to June 2026 — at a quarter of the canvas's linear resolution. Full
 * detail is not: the level-0 tiles were crawled too sparsely (18% of the grid on
 * the best day) to reconstruct a single complete frame.
 *
 * So backfilled snapshots are upscaled 4x to the canvas geometry and labelled
 * `detail: 'reduced'`. The upscale is nearest-neighbour and therefore exact and
 * reversible — it invents no colour that was not in the archived file, it only
 * puts each archived sample back over the 4x4 block of wall it stands for. The
 * label is what stops the viewer, and anyone reading the manifest, from
 * mistaking one of those blocks for a pixel someone placed.
 *
 * @module backfill
 */

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { canonicalizeTransparent, encodeCapture, countColors, diffCaptures } from './wall.js';
import { listSnapshotCaptures, fetchCapture, provenanceUrl } from './wayback.js';
import { putFile, getFile } from './pixeldrain.js';
import { loadIndex, iterateEntries, commitEntry, findPrevious } from './manifest.js';
import { config } from './config.js';
import { log } from './log.js';

/**
 * Decode an archived overview render and expand it to canvas geometry.
 *
 * Validation here is deliberately structural — dimensions and a complete decode
 * — and never a judgement about how much of the wall is painted. The wall was
 * wiped around 19 June 2026 and the capture right after it is a tenth the size
 * of its neighbours because the wall was nearly empty. A size or ink heuristic
 * would throw away the most interesting frame in the archive as "corrupt".
 *
 * @param {Buffer} png
 * @returns {Promise<{ rgba: Buffer, sourceWidth: number, sourceHeight: number, colors: number }>}
 */
export async function decodeArchivedSnapshot(png) {
	const image = sharp(png, { failOn: 'error' });
	const meta = await image.metadata();

	if (!meta.width || !meta.height) {
		throw new Error('archived file has no usable image header');
	}

	const scaleX = config.wall.width / meta.width;
	const scaleY = config.wall.height / meta.height;
	if (!Number.isInteger(scaleX) || !Number.isInteger(scaleY) || scaleX !== scaleY) {
		throw new Error(
			`archived render is ${meta.width}x${meta.height}, which is not a whole-number ` +
				`fraction of the ${config.wall.width}x${config.wall.height} canvas`
		);
	}

	// `failOn: 'error'` makes libvips reject a truncated stream rather than hand
	// back a half-decoded picture, which is exactly the corruption that matters.
	// Decoded at native size first, so the colour count describes what was
	// actually archived rather than the upscale of it.
	const source = canonicalizeTransparent(
		await sharp(png, { failOn: 'error' }).ensureAlpha().raw().toBuffer()
	);
	const expectedSource = meta.width * meta.height * 4;
	if (source.length !== expectedSource) {
		throw new Error(`decoded ${source.length} bytes, expected ${expectedSource} — truncated file`);
	}

	const data = replicateBlocks(source, meta.width, meta.height, scaleX);

	const expected = config.wall.width * config.wall.height * 4;
	if (data.length !== expected) {
		throw new Error(`upscaled to ${data.length} bytes, expected ${expected}`);
	}

	canonicalizeTransparent(data);
	return {
		rgba: data,
		sourceWidth: meta.width,
		sourceHeight: meta.height,
		colors: countColors(source)
	};
}

/**
 * Expand each source pixel into a `scale` x `scale` block of identical pixels.
 *
 * Done by hand rather than with a nearest-neighbour `resize`, because libvips
 * premultiplies by alpha before resampling and unpremultiplies afterwards. On
 * fully opaque or fully transparent pixels that round trip is exact — which is
 * precisely why it looks correct until you check. The archived overview render
 * turns out to contain partial alpha (247, 230, 156...), and there the round
 * trip loses a unit per channel: 22,26,26 comes back as 21,25,25.
 *
 * Pure memory copies cannot drift. There is no arithmetic here at all.
 *
 * @param {Buffer} source - Raw RGBA at the source resolution.
 * @param {number} width - Source width.
 * @param {number} height - Source height.
 * @param {number} scale - Whole-number magnification.
 * @returns {Buffer} Raw RGBA at `width * scale` by `height * scale`.
 */
export function replicateBlocks(source, width, height, scale) {
	const outWidth = width * scale;
	const out = Buffer.alloc(outWidth * height * scale * 4);
	const rowBytes = outWidth * 4;
	const row = Buffer.alloc(rowBytes);

	for (let y = 0; y < height; y++) {
		// Build one output row by repeating each source pixel `scale` times...
		for (let x = 0; x < width; x++) {
			const from = (y * width + x) * 4;
			for (let n = 0; n < scale; n++) {
				source.copy(row, (x * scale + n) * 4, from, from + 4);
			}
		}
		// ...then stamp that row `scale` times.
		for (let n = 0; n < scale; n++) {
			row.copy(out, (y * scale + n) * rowBytes);
		}
	}

	return out;
}

/**
 * Import every Wayback capture that is not already in the archive.
 *
 * @param {{ limit?: number, from?: string, to?: string, dryRun?: boolean, force?: boolean }} [options]
 * @returns {Promise<{ imported: number, skipped: number, failed: number, problems: string[] }>}
 */
export async function runBackfill(options = {}) {
	const captures = await listSnapshotCaptures();
	log.info('wayback captures discovered', {
		total: captures.length,
		first: captures[0]?.iso ?? 'none',
		last: captures.at(-1)?.iso ?? 'none'
	});

	let index = await loadIndex();

	// Everything already stored, by content hash and by timestamp, so a rerun is
	// cheap and does not re-upload what is already there.
	/** @type {Set<string>} */
	const knownHashes = new Set();
	/** @type {Set<string>} */
	const knownTimes = new Set();
	/** @type {Map<string, import('./manifest.js').SnapshotEntry>} */
	const byHash = new Map();
	for await (const entry of iterateEntries(index)) {
		knownHashes.add(entry.hash);
		knownTimes.add(entry.ts);
		if (!byHash.has(entry.hash)) byHash.set(entry.hash, entry);
	}

	let selected = captures;
	if (options.from) selected = selected.filter((c) => c.iso >= options.from);
	if (options.to) selected = selected.filter((c) => c.iso <= options.to);
	if (options.limit) selected = selected.slice(0, options.limit);

	let imported = 0;
	let skipped = 0;
	let failed = 0;
	/** @type {string[]} */
	const problems = [];

	for (const capture of selected) {
		if (!options.force && knownTimes.has(capture.iso)) {
			skipped++;
			continue;
		}

		try {
			const { bytes, servedIso } = await fetchCapture(capture);
			const { rgba, sourceWidth, sourceHeight, colors } = await decodeArchivedSnapshot(bytes);
			const hash = createHash('sha256').update(rgba).digest('hex');

			if (options.dryRun) {
				log.info('would import', {
					ts: servedIso,
					source: `${sourceWidth}x${sourceHeight}`,
					colors,
					hash: hash.slice(0, 12)
				});
				imported++;
				continue;
			}

			const previous = await findPrevious(index, servedIso);

			/** @type {import('./manifest.js').SnapshotEntry} */
			let entry;
			const twin = byHash.get(hash) ?? null;

			if (twin) {
				// Identical to something already stored: record the hour, reuse the file.
				entry = {
					...twin,
					ts: servedIso,
					changed: 0,
					prev: previous?.ts ?? null,
					bbox: null,
					dedup: true,
					source: 'wayback',
					sourceUrl: provenanceUrl(capture.timestamp),
					waybackTimestamp: capture.timestamp
				};
			} else {
				const { png, indexed } = await encodeCapture({
					rgba,
					width: config.wall.width,
					height: config.wall.height,
					hash,
					tiles: 0,
					bytesFetched: bytes.length,
					durationMs: 0
				});

				const file = `snapshots/${servedIso.slice(0, 7)}/${servedIso.replace(/:/g, '-')}.png`;
				await putFile(file, png, 'image/png');

				// Change counts only mean something between snapshots of the same
				// resolution. A reduced frame against a full one differs almost
				// everywhere for reasons that have nothing to do with the wall.
				let changed = null;
				let bbox = null;
				if (previous && previous.detail === 'reduced') {
					const prevPixels = await loadStoredPixels(previous.file);
					if (prevPixels) {
						const result = diffCaptures(prevPixels, rgba, config.wall.width);
						changed = result.changed;
						bbox = result.bbox;
					}
				}

				entry = {
					ts: servedIso,
					file,
					bytes: png.length,
					hash,
					indexed,
					colors,
					changed,
					prev: previous?.ts ?? null,
					bbox,
					dedup: false,
					captureMs: 0,
					source: 'wayback',
					detail: 'reduced',
					sourceWidth,
					sourceHeight,
					sourceUrl: provenanceUrl(capture.timestamp),
					waybackTimestamp: capture.timestamp
				};
			}

			// The index palette describes the wall's own fixed colours. A reduced
			// snapshot's thousands of interpolated shades are an artefact of the
			// downscale, not the wall, and must not overwrite it.
			index = await commitEntry(index, entry);
			knownHashes.add(hash);
			knownTimes.add(entry.ts);
			imported++;

			log.info('imported', {
				ts: entry.ts,
				MB: (entry.bytes / 1e6).toFixed(2),
				changed: entry.changed ?? 'n/a',
				dedup: entry.dedup
			});
		} catch (err) {
			failed++;
			const message = err instanceof Error ? err.message : String(err);
			problems.push(`${capture.timestamp}: ${message}`);
			log.error('capture could not be imported', { ts: capture.iso, error: message });
		}
	}

	log.info('backfill complete', { imported, skipped, failed });
	for (const problem of problems) log.warn('  ' + problem);

	return { imported, skipped, failed, problems };
}

/**
 * @param {string} file
 * @returns {Promise<Buffer|null>}
 */
async function loadStoredPixels(file) {
	const png = await getFile(file);
	if (!png) return null;
	return canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
}
