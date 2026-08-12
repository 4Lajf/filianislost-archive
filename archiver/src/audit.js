/**
 * Archive integrity audit.
 *
 * Every entry records the sha256 of the canvas pixels it was made from. This
 * walks the manifest, decodes each stored PNG and re-hashes it, which catches
 * the failure an archive actually dies of: a file that uploaded fine, still
 * exists, still has the right byte count, and no longer decodes to the picture
 * it claims to be.
 *
 * @module audit
 */

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { canonicalizeTransparent } from './wall.js';
import { getFile } from './pixeldrain.js';
import { loadIndex, iterateEntries } from './manifest.js';
import { log } from './log.js';

/**
 * @typedef {Object} AuditResult
 * @property {number} entries
 * @property {number} files - Distinct stored files checked.
 * @property {string[]} problems
 */

/**
 * @param {{ limit?: number }} [options]
 * @returns {Promise<AuditResult>}
 */
export async function auditArchive(options = {}) {
	const index = await loadIndex();
	/** @type {import('./manifest.js').SnapshotEntry[]} */
	const entries = [];
	for await (const entry of iterateEntries(index)) entries.push(entry);
	entries.sort((a, b) => a.ts.localeCompare(b.ts));

	const scope = options.limit ? entries.slice(-options.limit) : entries;
	/** @type {string[]} */
	const problems = [];
	/** @type {Map<string, string>} */
	const seen = new Map();

	for (const entry of scope) {
		const known = seen.get(entry.file);
		if (known !== undefined) {
			// Deduplicated entries share a file; the hash must agree too.
			if (known !== entry.hash) {
				problems.push(`${entry.ts}: shares ${entry.file} but claims a different hash`);
			}
			continue;
		}

		const png = await getFile(entry.file);
		if (!png) {
			problems.push(`${entry.ts}: ${entry.file} is missing`);
			continue;
		}
		if (png.length !== entry.bytes) {
			problems.push(`${entry.ts}: ${entry.file} is ${png.length} bytes, manifest says ${entry.bytes}`);
		}

		const pixels = canonicalizeTransparent(await sharp(png).ensureAlpha().raw().toBuffer());
		const hash = createHash('sha256').update(pixels).digest('hex');
		if (hash !== entry.hash) {
			problems.push(`${entry.ts}: ${entry.file} decodes to ${hash.slice(0, 12)}, expected ${entry.hash.slice(0, 12)}`);
		}

		seen.set(entry.file, entry.hash);
		log.info('audited', { ts: entry.ts, file: entry.file, ok: hash === entry.hash });
	}

	const result = { entries: scope.length, files: seen.size, problems };
	if (problems.length) {
		log.error('audit found problems', { count: problems.length });
		for (const p of problems) log.error('  ' + p);
	} else {
		log.info('audit clean', { entries: result.entries, files: result.files });
	}

	return result;
}
