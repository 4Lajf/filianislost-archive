/**
 * Seed a throwaway archive with two deliberately different snapshots.
 *
 * The wall can sit unchanged for hours, which makes the viewer's compare mode
 * impossible to develop or test against the real archive — there is nothing to
 * diff. This takes one real capture, applies known edits of each kind, and
 * writes both as a normal two-entry archive under its own root.
 *
 * Because the edits are known, it is also a test oracle: the viewer's reported
 * counts must match the numbers printed here exactly.
 *
 *   node --env-file=../.env scripts/seed-demo.js [--root /wall_archive_demo]
 *
 * Never point this at the real archive root.
 *
 * @module scripts/seed-demo
 */

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { config } from '../src/config.js';
import { captureWall, encodeCapture, extractPalette, canonicalizeTransparent } from '../src/wall.js';
import { putFile, putJson } from '../src/pixeldrain.js';
import { log } from '../src/log.js';

const rootIndex = process.argv.indexOf('--root');
const root = rootIndex >= 0 ? process.argv[rootIndex + 1] : '/wall_archive_demo';

if (root.replace(/\/+$/, '') === config.pixeldrain.root) {
	throw new Error(`refusing to seed demo data into the live archive root (${root})`);
}
config.pixeldrain.root = '/' + root.replace(/^\/+|\/+$/g, '');

/**
 * Paint a filled rectangle into a raw RGBA buffer.
 *
 * @param {Buffer} rgba
 * @param {number} width
 * @param {{x:number,y:number,w:number,h:number}} box
 * @param {[number,number,number,number]} color
 * @returns {number} Pixels whose value actually changed.
 */
function fillRect(rgba, width, box, color) {
	let changed = 0;
	for (let y = box.y; y < box.y + box.h; y++) {
		for (let x = box.x; x < box.x + box.w; x++) {
			const i = (y * width + x) * 4;
			if (
				rgba[i] === color[0] &&
				rgba[i + 1] === color[1] &&
				rgba[i + 2] === color[2] &&
				rgba[i + 3] === color[3]
			) {
				continue;
			}
			rgba[i] = color[0];
			rgba[i + 1] = color[1];
			rgba[i + 2] = color[2];
			rgba[i + 3] = color[3];
			changed++;
		}
	}
	return changed;
}

/**
 * @param {Buffer} rgba
 * @param {number} width
 * @param {number} height
 * @param {string} ts
 * @param {string|null} prev
 * @param {number|null} changed
 * @param {{x:number,y:number,w:number,h:number}|null} bbox
 * @returns {Promise<import('../src/manifest.js').SnapshotEntry>}
 */
async function store(rgba, width, height, ts, prev, changed, bbox) {
	const { png, indexed } = await encodeCapture({
		rgba,
		width,
		height,
		hash: '',
		tiles: 0,
		bytesFetched: 0,
		durationMs: 0
	});

	const file = `snapshots/${ts.slice(0, 7)}/${ts.replace(/:/g, '-')}.png`;
	await putFile(file, png, 'image/png');

	return {
		ts,
		file,
		bytes: png.length,
		hash: createHash('sha256').update(rgba).digest('hex'),
		indexed,
		colors: extractPalette(rgba).length,
		changed,
		prev,
		bbox,
		dedup: false,
		captureMs: 0
	};
}

const capture = await captureWall();
const { width, height } = capture;

const before = Buffer.from(capture.rgba);
const after = Buffer.from(capture.rgba);

// One edit of each kind the viewer distinguishes. Coordinates sit inside the
// painted area of the wall so "erased" and "recoloured" really are those.
const painted = fillRect(after, width, { x: 5400, y: 3800, w: 120, h: 90 }, [255, 0, 255, 255]);
const erased = fillRect(after, width, { x: 1200, y: 900, w: 60, h: 60 }, [0, 0, 0, 0]);
const recoloured = fillRect(after, width, { x: 3000, y: 1500, w: 200, h: 40 }, [0, 255, 0, 255]);

canonicalizeTransparent(after);

let addedCount = 0;
let removedCount = 0;
let recolouredCount = 0;
let minX = Infinity;
let minY = Infinity;
let maxX = -1;
let maxY = -1;

for (let i = 0; i < before.length; i += 4) {
	const sameColor =
		before[i] === after[i] &&
		before[i + 1] === after[i + 1] &&
		before[i + 2] === after[i + 2] &&
		before[i + 3] === after[i + 3];
	if (sameColor) continue;

	const wasPainted = before[i + 3] !== 0;
	const isPainted = after[i + 3] !== 0;
	if (!wasPainted && isPainted) addedCount++;
	else if (wasPainted && !isPainted) removedCount++;
	else if (wasPainted && isPainted) recolouredCount++;

	const p = i / 4;
	const x = p % width;
	const y = (p / width) | 0;
	if (x < minX) minX = x;
	if (x > maxX) maxX = x;
	if (y < minY) minY = y;
	if (y > maxY) maxY = y;
}

const changed = addedCount + removedCount + recolouredCount;
const bbox = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };

const first = await store(before, width, height, '2026-08-11T20:00:00Z', null, null, null);
const second = await store(after, width, height, '2026-08-11T21:00:00Z', first.ts, changed, bbox);

await putJson('months/2026-08.json', { month: '2026-08', snapshots: [first, second] });
await putJson('index.json', {
	version: 1,
	wall: { width, height, tileSize: config.wall.tileSize },
	updated: new Date().toISOString(),
	months: ['2026-08'],
	count: 2,
	palette: extractPalette(after),
	latest: second
});

log.info('demo archive seeded', { root: config.pixeldrain.root });
log.info('expected diff', {
	changed,
	added: addedCount,
	recolored: recolouredCount,
	removed: removedCount,
	bbox: JSON.stringify(bbox)
});
log.info('raw edit sizes', { painted, erased, recoloured });
