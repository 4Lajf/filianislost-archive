/**
 * Capture of the wall canvas from the upstream tile pyramid.
 *
 * Level 0 of the pyramid is 1:1 with the canvas (the site derives every coarser
 * level from it), so fetching the full level-0 grid and stitching it yields a
 * bit-exact copy of what the site can display at maximum zoom. Nothing is
 * downscaled and nothing is resampled.
 *
 * @module wall
 */

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { log } from './log.js';

// The canvas is large enough that libvips' default pixel ceiling is worth
// raising explicitly; concurrency is capped so a capture cannot eat the box.
sharp.cache(false);
sharp.concurrency(2);

/**
 * A stitched capture of the whole wall.
 * @typedef {Object} Capture
 * @property {Buffer|null} rgba - width*height*4 raw pixels, or null when every
 *   tile came back unchanged and there was nothing to composite.
 * @property {number} width
 * @property {number} height
 * @property {string} hash - sha256 of the raw pixels, used for dedup.
 * @property {number} tiles - Tiles checked.
 * @property {number} bytesFetched - Raw bytes pulled from the origin.
 * @property {number} [changedTiles]
 * @property {number} durationMs
 */

/**
 * Last-seen bytes and validator for each tile, so a capture can ask the origin
 * "has this changed?" instead of "send it again".
 *
 * 408 tiles of PNG is about 3 MB resident — cheap next to what it saves. Only
 * the encoded bytes are kept, never the decoded canvas, which would be 100 MB.
 *
 * @type {Map<string, { etag: string, png: Buffer }>}
 */
const tileCache = new Map();

/**
 * Fetch one tile, conditionally when we have seen it before.
 *
 * At minute cadence an unconditional capture would pull 3.3 MB off the origin
 * every 60 seconds forever, nearly all of it bytes we already have. The tiles
 * are served with ETags, so `If-None-Match` turns an unchanged tile into a ~200
 * byte 304 instead of an 11 KB body — and, more usefully, tells us it did not
 * change without our having to decode it to find out.
 *
 * @param {number} x - Tile column.
 * @param {number} y - Tile row.
 * @returns {Promise<{ png: Buffer, changed: boolean, bytes: number }>}
 */
async function fetchTile(x, y) {
	const key = `${x}/${y}`;
	const url = `${config.wall.tileBase}/tiles/0/${x}/${y}.png`;
	const cached = tileCache.get(key);
	let lastError;

	for (let attempt = 0; attempt <= config.capture.tileRetries; attempt++) {
		try {
			/** @type {Record<string, string>} */
			const headers = {
				'User-Agent': config.capture.userAgent,
				Accept: 'image/png,image/*'
			};
			if (cached) headers['If-None-Match'] = cached.etag;
			else headers['Cache-Control'] = 'no-cache';

			const response = await fetch(url, {
				headers,
				signal: AbortSignal.timeout(config.capture.tileTimeoutMs)
			});

			if (response.status === 304 && cached) {
				return { png: cached.png, changed: false, bytes: 0 };
			}

			if (!response.ok) {
				throw new Error(`tile ${x}/${y}: ${response.status} ${response.statusText}`);
			}

			const png = Buffer.from(await response.arrayBuffer());
			const etag = response.headers.get('etag');
			if (etag) tileCache.set(key, { etag, png });
			else tileCache.delete(key);

			// A tile can come back 200 with bytes identical to what we hold, when
			// the origin rotates its validator without the picture moving.
			const changed = !cached || !cached.png.equals(png);
			return { png, changed, bytes: png.length };
		} catch (err) {
			lastError = err;
			if (attempt < config.capture.tileRetries) {
				// Back off before retrying; the origin sits behind Cloudflare and a
				// burst of retries is the wrong way to treat a wobbling edge node.
				await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
			}
		}
	}

	throw lastError;
}

/**
 * Hash of the most recent fully composited capture, so an all-unchanged capture
 * can be recognised without rebuilding the canvas.
 * @type {string|null}
 */
let lastCanvasHash = null;

/**
 * Forget everything cached about the origin. Only used by tests.
 * @returns {void}
 */
export function resetTileCache() {
	tileCache.clear();
	lastCanvasHash = null;
}

/**
 * Decode a tile and blit it into the canvas buffer.
 *
 * Edge tiles overhang the canvas (24x17 tiles of 256px cover 6144x4352 for a
 * 6000x4200 wall), so both axes are clipped rather than assumed to fit.
 *
 * @param {Buffer} canvas - Destination raw RGBA buffer.
 * @param {Buffer} png - Encoded tile.
 * @param {number} tx - Tile column.
 * @param {number} ty - Tile row.
 * @returns {Promise<void>}
 */
async function blitTile(canvas, png, tx, ty) {
	const { width, height, tileSize } = config.wall;
	const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

	const originX = tx * tileSize;
	const originY = ty * tileSize;
	const copyWidth = Math.min(info.width, width - originX);
	const copyHeight = Math.min(info.height, height - originY);
	if (copyWidth <= 0 || copyHeight <= 0) return;

	const rowBytes = copyWidth * 4;
	for (let row = 0; row < copyHeight; row++) {
		const src = row * info.width * 4;
		const dst = ((originY + row) * width + originX) * 4;
		data.copy(canvas, dst, src, src + rowBytes);
	}
}

/**
 * Run `tasks` with bounded parallelism, preserving fail-fast semantics.
 *
 * @template T
 * @param {Array<() => Promise<T>>} tasks
 * @param {number} limit
 * @param {number} batchDelayMs
 * @returns {Promise<T[]>}
 */
async function pool(tasks, limit, batchDelayMs) {
	const results = new Array(tasks.length);
	let cursor = 0;

	const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
		while (cursor < tasks.length) {
			const index = cursor++;
			results[index] = await tasks[index]();
			if (batchDelayMs) await new Promise((r) => setTimeout(r, batchDelayMs));
		}
	});

	await Promise.all(workers);
	return results;
}

/**
 * Force every fully transparent pixel to a single canonical value, in place.
 *
 * The wall is a fixed palette of ~35 entries, one of which is "unpainted"
 * (alpha 0). RGB underneath alpha 0 is invisible and nobody agrees on what to
 * put there: the origin sends 0,0,0,0 and libimagequant rewrites it to whatever
 * palette slot it picked. Left alone that costs us twice — the lossless check
 * fails on pixels no one can see, and two snapshots of an unchanged wall could
 * diff as different.
 *
 * Collapsing them makes RGBA a faithful stand-in for the palette index, which
 * is the thing actually being archived. Partially transparent pixels are left
 * exactly as they arrived; if the wall ever grows them, the encode check
 * downstream will notice and fall back rather than quietly approximate.
 *
 * @param {Buffer} rgba
 * @returns {Buffer} The same buffer, for chaining.
 */
export function canonicalizeTransparent(rgba) {
	for (let i = 0; i < rgba.length; i += 4) {
		if (rgba[i + 3] === 0) {
			rgba[i] = 0;
			rgba[i + 1] = 0;
			rgba[i + 2] = 0;
		}
	}
	return rgba;
}

/**
 * Fetch and stitch the entire wall at full resolution.
 *
 * @param {{ force?: boolean }} [options] - `force` refetches every tile in full.
 * @returns {Promise<Capture>}
 */
export async function captureWall(options = {}) {
	const started = Date.now();
	const { width, height, cols, rows } = config.wall;
	let bytesFetched = 0;
	let changedTiles = 0;

	// A forced capture throws away the validators so every tile is re-fetched in
	// full. The caller asks for this when it cannot resolve the fast path's hash
	// to stored bytes, where guessing would be worse than paying for a refetch.
	if (options.force) tileCache.clear();

	/** @type {Map<string, Buffer>} */
	const fetched = new Map();

	/** @type {Array<() => Promise<void>>} */
	const tasks = [];
	for (let x = 0; x < cols; x++) {
		for (let y = 0; y < rows; y++) {
			tasks.push(async () => {
				const result = await fetchTile(x, y);
				bytesFetched += result.bytes;
				if (result.changed) changedTiles++;
				fetched.set(`${x}/${y}`, result.png);
			});
		}
	}

	await pool(tasks, config.capture.concurrency, config.capture.batchDelayMs);

	// Nothing moved and we already know what the wall looked like: there is
	// nothing to composite, nothing to hash and nothing to encode. This is the
	// common case at minute cadence, and skipping ~100 MB of pixel work is what
	// makes the cadence affordable rather than merely possible.
	if (changedTiles === 0 && lastCanvasHash) {
		const durationMs = Date.now() - started;
		log.info('capture complete (nothing changed)', {
			tiles: tasks.length,
			fetchedKB: (bytesFetched / 1e3).toFixed(0),
			seconds: (durationMs / 1000).toFixed(1)
		});
		return {
			rgba: null,
			width,
			height,
			hash: lastCanvasHash,
			tiles: tasks.length,
			bytesFetched,
			changedTiles,
			durationMs
		};
	}

	const canvas = Buffer.alloc(width * height * 4);
	for (let x = 0; x < cols; x++) {
		for (let y = 0; y < rows; y++) {
			const png = fetched.get(`${x}/${y}`);
			if (png) await blitTile(canvas, png, x, y);
		}
	}

	canonicalizeTransparent(canvas);
	const hash = createHash('sha256').update(canvas).digest('hex');
	lastCanvasHash = hash;

	const durationMs = Date.now() - started;
	log.info('capture complete', {
		tiles: tasks.length,
		changedTiles,
		fetchedKB: (bytesFetched / 1e3).toFixed(0),
		seconds: (durationMs / 1000).toFixed(1),
		hash: hash.slice(0, 12)
	});

	return {
		rgba: canvas,
		width,
		height,
		hash,
		tiles: tasks.length,
		bytesFetched,
		changedTiles,
		durationMs
	};
}

/**
 * Encode a capture as a palette PNG, and prove the encode was lossless.
 *
 * The wall uses a fixed ~35-colour palette, so an indexed PNG is exact and
 * about 25% smaller than truecolour. "About" is not good enough for an archive,
 * though: libvips quantises through libimagequant, which genuinely would be
 * lossy if the palette ever outgrew 256 entries. So the encoded file is decoded
 * again and compared against the source, and any mismatch falls back to
 * truecolour rather than silently archiving approximated art.
 *
 * The comparison canonicalises transparent pixels on both sides — see
 * {@link canonicalizeTransparent}. Without that, every unpainted pixel trips the
 * check over RGB that is invisible by definition, and a perfectly exact encode
 * gets thrown away for a file 33% larger.
 *
 * @param {Capture} capture
 * @returns {Promise<{ png: Buffer, palette: string[], indexed: boolean }>}
 */
export async function encodeCapture(capture) {
	const { rgba, width, height } = capture;
	const raw = { raw: { width, height, channels: 4 } };

	const png = await sharp(rgba, raw)
		.png({ palette: true, colours: 256, dither: 0, compressionLevel: 9, effort: 10 })
		.toBuffer();

	const roundTrip = canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
	if (roundTrip.equals(rgba)) {
		return { png, palette: extractPalette(rgba), indexed: true };
	}

	// Expected for anything recovered from the site's downscaled overview: that
	// render is anti-aliased into tens of thousands of shades, well past what a
	// palette can hold. `extractPalette` stops counting at 4096, so report the
	// bound rather than passing its cap off as a measurement.
	const sampled = extractPalette(rgba).length;
	log.warn('indexed encode was lossy, falling back to truecolour', {
		colours: sampled > 4096 ? '>4096' : sampled
	});
	const lossless = await sharp(rgba, raw).png({ palette: false, compressionLevel: 9 }).toBuffer();

	const verify = canonicalizeTransparent(await sharp(lossless).ensureAlpha().raw().toBuffer());
	if (!verify.equals(rgba)) {
		throw new Error('PNG encode was not lossless; refusing to archive an inexact snapshot');
	}

	return { png: lossless, palette: extractPalette(rgba), indexed: false };
}

/**
 * Distinct colours in a capture, as `#rrggbbaa`, most-used first.
 *
 * Doubles as the viewer's diff legend and as a cheap corruption canary: the
 * wall's palette is fixed, so a sudden jump in colour count means the capture
 * (or the upstream) went wrong.
 *
 * @param {Buffer} rgba
 * @returns {string[]}
 */
export function extractPalette(rgba) {
	/** @type {Map<number, number>} */
	const counts = new Map();
	for (let i = 0; i < rgba.length; i += 4) {
		const key = rgba.readUInt32BE(i);
		counts.set(key, (counts.get(key) ?? 0) + 1);
		// Bail out if this stops looking like pixel art; the caller only needs
		// enough to know something is wrong.
		if (counts.size > 4096) break;
	}

	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([key]) => '#' + key.toString(16).padStart(8, '0'));
}

/**
 * Exact count of distinct colours.
 *
 * Unlike {@link extractPalette} this does not give up partway: the wall itself
 * has 35 colours, but the site's downscaled overview render blends them into
 * thousands, and a capped count would report the cap as if it were a fact.
 * Intended for images small enough that an unbounded set is reasonable.
 *
 * @param {Buffer} rgba
 * @returns {number}
 */
export function countColors(rgba) {
	const seen = new Set();
	for (let i = 0; i < rgba.length; i += 4) seen.add(rgba.readUInt32BE(i));
	return seen.size;
}

/**
 * Per-pixel comparison of two captures.
 *
 * The archiver records this at capture time so the viewer's timeline can show
 * activity without downloading every snapshot to find out there was none.
 *
 * @param {Buffer} previous - Raw RGBA of the earlier capture.
 * @param {Buffer} current - Raw RGBA of the later capture.
 * @param {number} width
 * @returns {{ changed: number, bbox: { x: number, y: number, w: number, h: number } | null }}
 */
export function diffCaptures(previous, current, width) {
	if (previous.length !== current.length) {
		return { changed: -1, bbox: null };
	}

	const prev32 = new Uint32Array(previous.buffer, previous.byteOffset, previous.length / 4);
	const cur32 = new Uint32Array(current.buffer, current.byteOffset, current.length / 4);

	let changed = 0;
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -1;
	let maxY = -1;

	for (let i = 0; i < prev32.length; i++) {
		if (prev32[i] === cur32[i]) continue;
		changed++;
		const x = i % width;
		const y = (i / width) | 0;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}

	if (changed === 0) return { changed: 0, bbox: null };
	return { changed, bbox: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
}
