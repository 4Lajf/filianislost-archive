/**
 * Prove that backfilled snapshots lost nothing on the way into the archive.
 *
 * Recovered history is stored upscaled to canvas geometry so that it shares one
 * coordinate system with live captures. That is only defensible if the upscale
 * is exactly reversible — if the bytes Wayback holds can still be reconstructed
 * from what was stored. This checks that claim against the real archive:
 *
 *   for each backfilled entry, decimate the stored 6000x4200 image back to its
 *   source resolution and compare it, pixel for pixel, with a fresh download of
 *   the original capture.
 *
 *   node --env-file=../.env scripts/verify-backfill.js [--limit N]
 *
 * @module scripts/verify-backfill
 */

import sharp from 'sharp';
import { canonicalizeTransparent } from '../src/wall.js';
import { getFile } from '../src/pixeldrain.js';
import { loadIndex, loadMonth } from '../src/manifest.js';
import { config } from '../src/config.js';
import { log } from '../src/log.js';

const limitIndex = process.argv.indexOf('--limit');
const limit = limitIndex >= 0 ? Number(process.argv[limitIndex + 1]) : Infinity;

const index = await loadIndex();
/** @type {import('../src/manifest.js').SnapshotEntry[]} */
const entries = [];
for (const month of index.months) entries.push(...(await loadMonth(month)).snapshots);

const backfilled = entries
	.filter((e) => e.source === 'wayback' && !e.dedup && e.sourceWidth)
	.sort((a, b) => a.ts.localeCompare(b.ts))
	.slice(0, limit);

log.info('verifying backfilled snapshots', { count: backfilled.length });

let exact = 0;
/** @type {string[]} */
const problems = [];

for (const entry of backfilled) {
	try {
		const stored = await getFile(entry.file);
		if (!stored) throw new Error('stored file missing');

		const scale = config.wall.width / /** @type {number} */ (entry.sourceWidth);

		// Decimate: take one pixel per scale x scale block. Not an average — the
		// upscale replicated each sample, so the original is sitting in there.
		const upscaled = canonicalizeTransparent(
			await sharp(stored).ensureAlpha().raw().toBuffer()
		);
		const w = /** @type {number} */ (entry.sourceWidth);
		const h = /** @type {number} */ (entry.sourceHeight);
		const recovered = Buffer.alloc(w * h * 4);
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < w; x++) {
				const from = ((y * scale) * config.wall.width + x * scale) * 4;
				upscaled.copy(recovered, (y * w + x) * 4, from, from + 4);
			}
		}

		const original = await fetch(/** @type {string} */ (entry.sourceUrl), {
			headers: { 'User-Agent': 'filianislost-archiver/1.0 (+integrity check)' },
			signal: AbortSignal.timeout(180000)
		});
		if (!original.ok) throw new Error(`origin capture returned ${original.status}`);

		const originalPixels = canonicalizeTransparent(
			await sharp(Buffer.from(await original.arrayBuffer())).ensureAlpha().raw().toBuffer()
		);

		if (recovered.equals(originalPixels)) {
			exact++;
			log.info('exact', { ts: entry.ts, size: `${w}x${h}` });
		} else {
			let differing = 0;
			for (let i = 0; i < recovered.length; i += 4) {
				if (recovered.readUInt32BE(i) !== originalPixels.readUInt32BE(i)) differing++;
			}
			problems.push(`${entry.ts}: ${differing} of ${w * h} pixels differ from the original`);
			log.error('not exact', { ts: entry.ts, differing });
		}
	} catch (err) {
		problems.push(`${entry.ts}: ${err instanceof Error ? err.message : err}`);
		log.error('check failed', { ts: entry.ts, error: err instanceof Error ? err.message : err });
	}
}

log.info('verification complete', { exact, checked: backfilled.length, problems: problems.length });
for (const p of problems) log.warn('  ' + p);
if (problems.length) process.exitCode = 1;
