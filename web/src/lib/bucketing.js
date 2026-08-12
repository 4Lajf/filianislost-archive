/**
 * Grouping the timeline so it survives its own success.
 *
 * At hourly cadence the archive gains ~8,760 entries a year. One control per
 * snapshot stops working long before that: a few hundred bars are already
 * sub-pixel, and a `<select>` with four figures of options is not a chooser,
 * it is a wall.
 *
 * So the timeline is two tiers. An overview bucketed coarsely enough to stay
 * readable at any archive size, and a detail strip covering only the bucket you
 * are inside. The bucket size is chosen from the span rather than fixed, so the
 * same component reads well for a day of snapshots and for a decade of them.
 *
 * @module bucketing
 */

/** @typedef {import('$lib/archive.js').SnapshotEntry} SnapshotEntry */

/**
 * @typedef {Object} BucketSize
 * @property {'hour'|'day'|'week'|'month'} unit
 * @property {number} ms - Nominal length, for choosing between sizes.
 */

/** Coarsest first is not useful; ascending lets the chooser stop at the first fit. */
const SIZES = /** @type {BucketSize[]} */ ([
	{ unit: 'hour', ms: 3_600_000 },
	{ unit: 'day', ms: 86_400_000 },
	{ unit: 'week', ms: 604_800_000 },
	{ unit: 'month', ms: 2_592_000_000 }
]);

/**
 * Pick the finest bucket that keeps the overview under `target` bars.
 *
 * @param {number} spanMs - Oldest to newest.
 * @param {number} [target] - Roughly how many bars should fit.
 * @returns {BucketSize}
 */
export function chooseBucket(spanMs, target = 90) {
	for (const size of SIZES) {
		if (spanMs / size.ms <= target) return size;
	}
	return SIZES[SIZES.length - 1];
}

/**
 * The bucket a timestamp belongs to, as a sortable key.
 *
 * Weeks start Monday, matching how people talk about "this week" rather than
 * how `Date` numbers its days.
 *
 * @param {string} ts - ISO 8601 UTC.
 * @param {BucketSize} size
 * @returns {string}
 */
export function bucketKey(ts, size) {
	switch (size.unit) {
		case 'hour':
			return ts.slice(0, 13);
		case 'day':
			return ts.slice(0, 10);
		case 'month':
			return ts.slice(0, 7);
		case 'week': {
			const date = new Date(ts);
			const weekday = (date.getUTCDay() + 6) % 7;
			date.setUTCDate(date.getUTCDate() - weekday);
			return date.toISOString().slice(0, 10);
		}
	}
}

/**
 * @typedef {Object} Bucket
 * @property {string} key
 * @property {string} start - `ts` of the first snapshot in the bucket.
 * @property {number} firstIndex - Index into the full snapshot list.
 * @property {number} count
 * @property {number} changed - Total change across the bucket, in stored pixels.
 * @property {boolean} reduced - True when every snapshot in it is recovered.
 */

/**
 * Group per-hour rollups into buckets.
 *
 * Built from the summary rather than from entries, so the overview costs the
 * same whether the archive holds a day or a decade. `start` carries the hour to
 * jump to, because navigation is by timestamp — there is no array to index into.
 *
 * @param {import('$lib/archive.js').HourSummary[]} hours - Ascending.
 * @param {BucketSize} size
 * @returns {Bucket[]}
 */
export function bucketHours(hours, size) {
	/** @type {Bucket[]} */
	const buckets = [];
	/** @type {Map<string, Bucket>} */
	const byKey = new Map();

	for (const hour of hours) {
		// Rollup keys are `YYYY-MM-DDTHH`; bucketKey wants a full timestamp.
		const ts = `${hour.h}:00:00Z`;
		const key = bucketKey(ts, size);
		let bucket = byKey.get(key);

		if (!bucket) {
			bucket = { key, start: ts, firstIndex: -1, count: 0, changed: 0, reduced: true };
			byKey.set(key, bucket);
			buckets.push(bucket);
		}

		bucket.count += hour.n;
		bucket.changed += hour.c;
		if (!hour.r) bucket.reduced = false;
	}

	return buckets;
}

/**
 * Human label for a bucket.
 *
 * @param {Bucket} bucket
 * @param {BucketSize} size
 * @returns {string}
 */
export function bucketLabel(bucket, size) {
	const date = new Date(bucket.start);
	const opts = /** @type {Intl.DateTimeFormatOptions} */ ({ timeZone: 'UTC' });

	switch (size.unit) {
		case 'hour':
			return date.toLocaleString('en-GB', {
				...opts,
				day: 'numeric',
				month: 'short',
				hour: '2-digit',
				minute: '2-digit'
			});
		case 'day':
			return date.toLocaleDateString('en-GB', {
				...opts,
				day: 'numeric',
				month: 'short',
				year: 'numeric'
			});
		case 'week':
			return `week of ${date.toLocaleDateString('en-GB', { ...opts, day: 'numeric', month: 'short' })}`;
		case 'month':
			return date.toLocaleDateString('en-GB', { ...opts, month: 'long', year: 'numeric' });
	}
}

/**
 * `<input type="datetime-local">` wants `YYYY-MM-DDTHH:mm` with no zone.
 *
 * @param {string} ts - ISO 8601 UTC.
 * @returns {string}
 */
export function toLocalInput(ts) {
	return ts.slice(0, 16);
}

/**
 * @param {string} value - From a `datetime-local` input, with or without seconds.
 * @returns {string} ISO 8601 UTC, or '' if the input is incomplete.
 */
export function fromLocalInput(value) {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return '';
	return value.length === 16 ? `${value}:00Z` : `${value.slice(0, 19)}Z`;
}
