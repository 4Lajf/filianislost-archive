/**
 * Tests for the pixel-level logic the archive's correctness rests on.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {
	canonicalizeTransparent,
	diffCaptures,
	extractPalette,
	encodeCapture
} from '../src/wall.js';

/**
 * Build a small RGBA buffer from a pixel list.
 * @param {number} width
 * @param {number} height
 * @param {(x: number, y: number) => [number, number, number, number]} fn
 * @returns {Buffer}
 */
function makeCanvas(width, height, fn) {
	const buf = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [r, g, b, a] = fn(x, y);
			const i = (y * width + x) * 4;
			buf[i] = r;
			buf[i + 1] = g;
			buf[i + 2] = b;
			buf[i + 3] = a;
		}
	}
	return buf;
}

/**
 * Wrap raw pixels as a Capture, for the encode helpers.
 * @param {Buffer} rgba
 * @param {number} width
 * @param {number} height
 * @returns {import('../src/wall.js').Capture}
 */
function capture(rgba, width, height) {
	return { rgba, width, height, hash: '', tiles: 0, bytesFetched: 0, durationMs: 0 };
}

test('canonicalizeTransparent zeroes RGB under alpha 0 and leaves the rest alone', () => {
	const buf = Buffer.from([
		76, 105, 113, 0, // transparent with junk RGB, as a quantiser leaves it
		10, 20, 30, 255, // opaque, must be untouched
		1, 2, 3, 128 // partially transparent, must be untouched
	]);

	canonicalizeTransparent(buf);

	assert.deepEqual([...buf.subarray(0, 4)], [0, 0, 0, 0]);
	assert.deepEqual([...buf.subarray(4, 8)], [10, 20, 30, 255]);
	assert.deepEqual([...buf.subarray(8, 12)], [1, 2, 3, 128]);
});

test('diffCaptures counts changed pixels and bounds them', () => {
	const width = 10;
	const height = 10;
	const before = makeCanvas(width, height, () => [0, 0, 0, 255]);
	const after = Buffer.from(before);

	// Two changed pixels at (3,4) and (7,8).
	for (const [x, y] of [
		[3, 4],
		[7, 8]
	]) {
		const i = (y * width + x) * 4;
		after[i] = 255;
	}

	const { changed, bbox } = diffCaptures(before, after, width);
	assert.equal(changed, 2);
	assert.deepEqual(bbox, { x: 3, y: 4, w: 5, h: 5 });
});

test('diffCaptures reports no change for identical captures', () => {
	const canvas = makeCanvas(8, 8, (x, y) => [x * 8, y * 8, 0, 255]);
	const { changed, bbox } = diffCaptures(canvas, Buffer.from(canvas), 8);
	assert.equal(changed, 0);
	assert.equal(bbox, null);
});

test('diffCaptures does not see phantom change across a palette round trip', async () => {
	// The real hazard: a stored palette PNG decodes with arbitrary RGB under its
	// transparent entry. Canonicalised on both sides, an unchanged wall must
	// still diff as unchanged.
	const width = 64;
	const height = 64;
	const original = makeCanvas(width, height, (x, y) =>
		x < 32 ? [200, 30, 40, 255] : [0, 0, 0, 0]
	);

	const { png } = await encodeCapture(capture(Buffer.from(original), width, height));

	const decoded = canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
	const { changed } = diffCaptures(original, decoded, width);
	assert.equal(changed, 0);
});

test('encodeCapture produces a losslessly decodable image', async () => {
	const width = 32;
	const height = 32;
	const rgba = makeCanvas(width, height, (x, y) => {
		const shade = ((x >> 3) + (y >> 3)) % 4;
		return shade === 0 ? [0, 0, 0, 0] : [shade * 60, 255 - shade * 40, 90, 255];
	});

	const { png, indexed } = await encodeCapture(capture(Buffer.from(rgba), width, height));

	assert.equal(indexed, true, 'a handful of colours should encode as a palette');
	const decoded = canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
	assert.ok(decoded.equals(rgba), 'decoded pixels must match the source exactly');
});

test('extractPalette orders colours by frequency', () => {
	// 3 red pixels, 1 green.
	const rgba = makeCanvas(2, 2, (x, y) => (x === 1 && y === 1 ? [0, 255, 0, 255] : [255, 0, 0, 255]));
	const palette = extractPalette(rgba);
	assert.deepEqual(palette, ['#ff0000ff', '#00ff00ff']);
});

test('diffCaptures refuses mismatched geometry rather than reporting nonsense', () => {
	const { changed } = diffCaptures(Buffer.alloc(16), Buffer.alloc(32), 2);
	assert.equal(changed, -1);
});
