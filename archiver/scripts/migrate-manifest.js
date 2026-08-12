/**
 * Migrate the manifest from v1 (month shards) to v2 (hour shards + rollups).
 *
 * v1 kept every entry for a month in one file. That was right at hourly cadence
 * — 744 entries, rewritten once an hour — and wrong at minute cadence, where it
 * becomes 44,000 entries in a 13 MB file rewritten every 60 seconds.
 *
 * Reads the old shards, rewrites the entries into hour shards, rebuilds the
 * per-month rollups, and stamps the index. The old `months/*.json` files are
 * left in place: they are small, they are the only copy until this succeeds, and
 * deleting them buys nothing.
 *
 *   node --env-file=../.env scripts/migrate-manifest.js [--dry-run]
 *
 * Idempotent — running it twice produces the same result.
 *
 * @module scripts/migrate-manifest
 */

import { getJson, putJson } from '../src/pixeldrain.js';
import {
	INDEX_PATH,
	MANIFEST_VERSION,
	hourKey,
	hourPath,
	summaryPath,
	loadIndex
} from '../src/manifest.js';
import { log } from '../src/log.js';

const dryRun = process.argv.includes('--dry-run');

const index = await loadIndex();
log.info('migrating manifest', {
	from: `v${index.version ?? 1}`,
	to: `v${MANIFEST_VERSION}`,
	months: index.months.length,
	entries: index.count
});

/** @type {import('../src/manifest.js').SnapshotEntry[]} */
const all = [];
for (const month of index.months) {
	const shard = await getJson(`months/${month}.json`, { snapshots: [] });
	all.push(...shard.snapshots);
	log.info('read old shard', { month, entries: shard.snapshots.length });
}

all.sort((a, b) => a.ts.localeCompare(b.ts));

/** @type {Map<string, import('../src/manifest.js').SnapshotEntry[]>} */
const byHour = new Map();
for (const entry of all) {
	const hour = hourKey(entry.ts);
	if (!byHour.has(hour)) byHour.set(hour, []);
	/** @type {any} */ (byHour.get(hour)).push(entry);
}

log.info('regrouped', { entries: all.length, hours: byHour.size });

if (dryRun) {
	log.info('dry run, nothing written');
	process.exit(0);
}

/** @type {Map<string, import('../src/manifest.js').HourSummary[]>} */
const summaries = new Map();

for (const [hour, snapshots] of [...byHour].sort((a, b) => a[0].localeCompare(b[0]))) {
	await putJson(hourPath(hour), { hour, snapshots });

	const month = hour.slice(0, 7);
	if (!summaries.has(month)) summaries.set(month, []);
	/** @type {any} */ (summaries.get(month)).push({
		h: hour,
		n: snapshots.length,
		c: snapshots.reduce((sum, s) => sum + (s.changed ?? 0), 0),
		...(snapshots.every((s) => s.detail === 'reduced') ? { r: 1 } : {})
	});
}

for (const [month, hours] of summaries) {
	hours.sort((a, b) => a.h.localeCompare(b.h));
	await putJson(summaryPath(month), { month, hours });
	log.info('wrote rollup', { month, hours: hours.length });
}

await putJson(INDEX_PATH, {
	...index,
	version: MANIFEST_VERSION,
	updated: new Date().toISOString(),
	count: all.length,
	months: [...summaries.keys()].sort(),
	latest: all[all.length - 1] ?? null,
	coverage: { from: all[0]?.ts ?? null, to: all[all.length - 1]?.ts ?? null }
});

log.info('migration complete', {
	entries: all.length,
	hourShards: byHour.size,
	months: summaries.size
});
