/**
 * Tests for recovering history from web archives.
 * Run with: npm test
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { timestampToIso } from '../src/wayback.js';
import { decodeArchivedSnapshot } from '../src/backfill.js';
import { countColors, canonicalizeTransparent } from '../src/wall.js';
import { config } from '../src/config.js';

/**
 * A stand-in for the site's overview render, at a given size.
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Buffer>}
 */
function makeOverview(width, height) {
	const rgba = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			// A pattern that would betray any interpolation during upscaling.
			const on = (x + y) % 2 === 0;
			rgba[i] = on ? 255 : 22;
			rgba[i + 1] = on ? 64 : 26;
			rgba[i + 2] = x % 251;
			// Partial alpha, deliberately. The real overview render contains it,
			// and it is the only place where an alpha-premultiplying resize loses
			// precision — a fixture of pure 0/255 alpha round-trips perfectly and
			// hides the bug completely.
			rgba[i + 3] = on ? 255 : 100 + ((x * 7 + y * 13) % 150);
		}
	}
	return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

test('Wayback timestamps convert to ISO 8601', () => {
	assert.equal(timestampToIso('20260602092649'), '2026-06-02T09:26:49Z');
	assert.equal(timestampToIso('20260801022454'), '2026-08-01T02:24:54Z');
});

test('malformed Wayback timestamps are rejected', () => {
	assert.throws(() => timestampToIso('2026060209264'), /Unrecognised/);
	assert.throws(() => timestampToIso('nonsense'), /Unrecognised/);
});

test('an archived overview upscales to canvas geometry without interpolating', async () => {
	const width = config.wall.width / 4;
	const height = config.wall.height / 4;
	const png = await makeOverview(width, height);

	const { rgba, sourceWidth, sourceHeight, colors } = await decodeArchivedSnapshot(png);

	assert.equal(sourceWidth, width);
	assert.equal(sourceHeight, height);
	assert.equal(rgba.length, config.wall.width * config.wall.height * 4);

	// Nearest-neighbour means the upscale introduces no colour that was not in
	// the archived file. Any blending would show up as extra colours.
	//
	// The source is canonicalised first, to compare like with like: the decoder
	// collapses every transparent pixel to one value, so a raw decode of this
	// fixture — whose transparent pixels carry varying RGB — counts colours that
	// are invisible and, by design, not part of the archive.
	const source = canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
	assert.equal(colors, countColors(source));
	assert.ok(countColors(rgba) <= colors, 'upscaling must not invent colours');
});

test('each archived sample becomes an exact 4x4 block', async () => {
	const width = config.wall.width / 4;
	const height = config.wall.height / 4;
	const { rgba } = await decodeArchivedSnapshot(await makeOverview(width, height));

	const at = (/** @type {number} */ x, /** @type {number} */ y) => {
		const i = (y * config.wall.width + x) * 4;
		return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]].join(',');
	};

	// The 4x4 block standing for source pixel (10, 7) must be uniform.
	const expected = at(40, 28);
	for (let dy = 0; dy < 4; dy++) {
		for (let dx = 0; dx < 4; dx++) {
			assert.equal(at(40 + dx, 28 + dy), expected, `block not uniform at +${dx},+${dy}`);
		}
	}
	// And its neighbour must differ, or the pattern was smeared away.
	assert.notEqual(at(44, 28), expected);
});

test('the upscale is exactly reversible back to the archived pixels', async () => {
	// The claim that justifies storing recovered history at canvas geometry: the
	// original file is still in there, recoverable byte for byte. Decimating the
	// stored image must reproduce the archived one exactly — not approximately.
	const width = config.wall.width / 4;
	const height = config.wall.height / 4;
	const png = await makeOverview(width, height);

	const { rgba } = await decodeArchivedSnapshot(png);
	const original = canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());

	const recovered = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const from = (y * 4 * config.wall.width + x * 4) * 4;
			rgba.copy(recovered, (y * width + x) * 4, from, from + 4);
		}
	}

	assert.ok(recovered.equals(original), 'decimating the stored image must return the original');
});

test('an overview that is not a whole fraction of the canvas is refused', async () => {
	// Better to skip a capture than to stretch it and file the result as history.
	const png = await makeOverview(1234, 567);
	await assert.rejects(() => decodeArchivedSnapshot(png), /not a whole-number fraction/);
});

test('a truncated archived file is refused', async () => {
	const png = await makeOverview(config.wall.width / 4, config.wall.height / 4);
	const truncated = png.subarray(0, Math.floor(png.length * 0.4));
	await assert.rejects(() => decodeArchivedSnapshot(truncated));
});

test('countColors does not stop counting early', () => {
	// extractPalette gives up past a few thousand; this must not, or a heavily
	// anti-aliased overview reports its own cap as a fact.
	const pixels = 20000;
	const rgba = Buffer.alloc(pixels * 4);
	for (let i = 0; i < pixels; i++) {
		rgba.writeUInt32BE(((i * 7919) >>> 8) * 256 + 255, i * 4);
	}
	assert.ok(countColors(rgba) > 4096, 'should count well past the palette cap');
});
