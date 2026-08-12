/**
 * One archive run: capture the wall, work out what changed, store it.
 *
 * @module archive
 */

import sharp from 'sharp';
import {
	captureWall,
	encodeCapture,
	extractPalette,
	diffCaptures,
	canonicalizeTransparent
} from './wall.js';
import { getFile, putFile } from './pixeldrain.js';
import { loadIndex, commitEntry, findPrevious } from './manifest.js';
import { config } from './config.js';
import { log } from './log.js';

/**
 * Filesystem-safe ISO timestamp: `2026-08-11T17-00-00Z`.
 *
 * Colons are legal on Pixeldrain but survive URLs, shells and Windows checkouts
 * badly, so they are swapped for dashes in filenames only. The canonical `ts`
 * on each manifest entry keeps real ISO 8601.
 *
 * @param {Date} date
 * @returns {string}
 */
function fileStamp(date) {
	return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
}

/**
 * Snap a capture to the minute it belongs to, so an 18:03:04 run and an 18:03:57
 * retry are the same archive slot rather than two near-identical snapshots.
 *
 * @param {Date} date
 * @returns {Date}
 */
function minuteSlot(date) {
	const d = new Date(date);
	d.setUTCSeconds(0, 0);
	return d;
}

/**
 * The entry this process committed last.
 *
 * The capture fast path can tell us the wall is unchanged without producing any
 * pixels, but an entry still needs a file to point at. That file is whatever the
 * previous slot resolved to, so it is remembered here rather than re-derived.
 *
 * @type {{ hash: string, file: string, bytes: number, indexed: boolean, colors: number }|null}
 */
let lastCommitted = null;

/**
 * Decode a stored snapshot back to raw pixels, for exact change counting.
 *
 * Canonicalised on the way in: a stored palette PNG decodes with whatever RGB
 * the quantiser parked under its transparent entry, and comparing that against
 * a fresh capture would report every unpainted pixel on the wall as changed.
 *
 * @param {string} file - Path relative to the archive root.
 * @returns {Promise<Buffer|null>}
 */
async function loadPixels(file) {
	const png = await getFile(file);
	if (!png) return null;
	return canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
}

/**
 * Capture the wall and archive it.
 *
 * Identical captures are not re-uploaded. The wall is quiet for long stretches,
 * and storing the same 2.5 MB every hour to represent "nothing happened" is
 * waste: the entry is still recorded on the hour, it just points at the bytes
 * that are already there. The timeline stays honest and hourly; the storage
 * bill tracks actual change.
 *
 * @param {{ at?: Date }} [options]
 * @returns {Promise<import('./manifest.js').SnapshotEntry>}
 */
export async function runArchive(options = {}) {
	const slot = minuteSlot(options.at ?? new Date());
	const ts = slot.toISOString().replace(/\.\d{3}Z$/, 'Z');

	const index = await loadIndex();
	const previous = await findPrevious(index, ts);

	let capture = await captureWall();

	// The fast path produced no pixels because nothing changed. That is only
	// usable if we can name a stored file already holding this exact canvas —
	// the slot we just committed, or the previous entry. If neither matches (a
	// fresh process, a gap in the archive), pay for a real capture rather than
	// invent a reference.
	if (!capture.rgba) {
		const known =
			lastCommitted?.hash === capture.hash
				? lastCommitted
				: previous?.hash === capture.hash
					? previous
					: null;

		if (!known) {
			log.info('unchanged tiles but no stored canvas to reference, capturing in full');
			capture = await captureWall({ force: true });
		} else {
			const entry = {
				ts,
				file: known.file,
				bytes: known.bytes,
				hash: capture.hash,
				indexed: known.indexed,
				colors: known.colors,
				changed: 0,
				prev: previous?.ts ?? null,
				bbox: null,
				dedup: true,
				captureMs: capture.durationMs,
				source: /** @type {const} */ ('live'),
				detail: /** @type {const} */ ('full')
			};

			await commitEntry(index, entry);
			lastCommitted = {
				hash: capture.hash,
				file: entry.file,
				bytes: entry.bytes,
				indexed: entry.indexed,
				colors: entry.colors
			};
			log.info('archive run complete', { ts, changed: 0, dedup: true, unchanged: true });
			return entry;
		}
	}

	const pixels = /** @type {Buffer} */ (capture.rgba);
	const palette = extractPalette(pixels);

	if (palette.length > 256) {
		log.warn('unexpected palette size; wall may have changed format', { colors: palette.length });
	}

	/** @type {import('./manifest.js').SnapshotEntry} */
	let entry;

	if (previous && previous.hash === capture.hash) {
		// Byte-identical to the last capture: reuse the stored file.
		log.info('no change since previous snapshot, deduplicating', { prev: previous.ts });
		entry = {
			ts,
			file: previous.file,
			bytes: previous.bytes,
			hash: capture.hash,
			indexed: previous.indexed,
			colors: palette.length,
			changed: 0,
			prev: previous.ts,
			bbox: null,
			dedup: true,
			captureMs: capture.durationMs,
			source: 'live',
			detail: 'full'
		};
	} else {
		const { png, indexed } = await encodeCapture(capture);
		// Foldered by day now: a month of minute captures is up to 44,000 files,
		// and a directory listing stops being usable long before that.
		const file = `snapshots/${ts.slice(0, 10)}/${fileStamp(slot)}.png`;

		await putFile(file, png, 'image/png');
		log.info('snapshot stored', { file, MB: (png.length / 1e6).toFixed(2), indexed });

		let changed = null;
		let bbox = null;
		if (previous) {
			const prevPixels = await loadPixels(previous.file);
			if (prevPixels) {
				const result = diffCaptures(prevPixels, pixels, capture.width);
				changed = result.changed;
				bbox = result.bbox;
			} else {
				log.warn('previous snapshot unreadable, skipping change stats', { prev: previous.ts });
			}
		}

		entry = {
			ts,
			file,
			bytes: png.length,
			hash: capture.hash,
			indexed,
			colors: palette.length,
			changed,
			prev: previous?.ts ?? null,
			bbox,
			dedup: false,
			captureMs: capture.durationMs,
			source: 'live',
			detail: 'full',
			sourceWidth: capture.width,
			sourceHeight: capture.height
		};
	}

	await commitEntry({ ...index, palette }, entry);
	lastCommitted = {
		hash: entry.hash,
		file: entry.file,
		bytes: entry.bytes,
		indexed: entry.indexed,
		colors: entry.colors
	};

	log.info('archive run complete', {
		ts: entry.ts,
		changed: entry.changed ?? 'n/a',
		dedup: entry.dedup,
		colors: entry.colors
	});

	return entry;
}
