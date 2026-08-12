/**
 * Shared archive types and formatting helpers.
 * @module archive
 */

/**
 * @typedef {Object} SnapshotEntry
 * @property {string} ts - Capture time, ISO 8601 UTC.
 * @property {string} file - Path of the PNG relative to the archive root.
 * @property {number} bytes
 * @property {string} hash - sha256 of the raw canvas pixels.
 * @property {boolean} indexed
 * @property {number} colors
 * @property {number|null} changed - Pixels differing from `prev`.
 * @property {string|null} prev
 * @property {{x:number,y:number,w:number,h:number}|null} bbox
 * @property {boolean} dedup - True when `file` is shared with an earlier entry.
 * @property {number} captureMs
 * @property {'live'|'wayback'} [source] - Absent means live.
 * @property {'full'|'reduced'} [detail] - Absent means full.
 * @property {number} [sourceWidth] - Resolution the pixels were recovered at.
 * @property {number} [sourceHeight]
 * @property {string} [sourceUrl]
 * @property {string} [waybackTimestamp]
 */

/**
 * How many wall pixels one stored pixel of this snapshot stands for, per axis.
 *
 * 1 for anything captured live. 4 for history recovered from the site's
 * 1500x1050 overview render, where each stored pixel is one corner of a 4x4
 * block that was averaged down to a single sample before anyone archived it.
 *
 * @param {SnapshotEntry} entry
 * @param {{width:number}} wall
 * @returns {number}
 */
export function pixelScale(entry, wall) {
	if (!entry.sourceWidth || entry.sourceWidth === wall.width) return 1;
	return wall.width / entry.sourceWidth;
}

/**
 * @param {SnapshotEntry} entry
 * @returns {boolean}
 */
export function isReduced(entry) {
	return entry.detail === 'reduced';
}

/**
 * Per-hour rollup. Deliberately terse: this is the only whole-archive payload
 * the viewer downloads, so every byte is multiplied by 8,760 a year.
 *
 * @typedef {Object} HourSummary
 * @property {string} h - `YYYY-MM-DDTHH`.
 * @property {number} n - Snapshots in the hour.
 * @property {number} c - Total changed pixels across the hour.
 * @property {number} [r] - 1 when every snapshot in the hour is reduced-detail.
 */

/**
 * @typedef {Object} ArchiveIndex
 * @property {number} version
 * @property {{width:number,height:number,tileSize:number}} wall
 * @property {string} updated
 * @property {string[]} months
 * @property {number} count
 * @property {string[]} palette
 * @property {SnapshotEntry|null} latest
 */

/**
 * URL the viewer uses to fetch a snapshot's pixels.
 * @param {string} ts
 * @returns {string}
 */
export function snapshotUrl(ts) {
	return `/api/snapshot/${encodeURIComponent(ts)}`;
}

/**
 * @param {string} ts
 * @returns {string} e.g. `11 Aug 2026, 17:00 UTC`
 */
export function formatTs(ts) {
	const d = new Date(ts);
	return (
		d.toLocaleString('en-GB', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			timeZone: 'UTC'
		}) + ' UTC'
	);
}

/**
 * @param {string} ts
 * @returns {string} e.g. `17:00`
 */
export function formatHour(ts) {
	return ts.slice(11, 16);
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * @param {number} n
 * @returns {string}
 */
export function formatCount(n) {
	return n.toLocaleString('en-GB');
}

/**
 * Human summary of how much a snapshot changed.
 *
 * Reduced snapshots are reported in the units they were actually recorded in.
 * One changed wall pixel moves a whole 4x4 block in a downscaled render, so
 * quoting the raw pixel count would overstate the activity sixteenfold.
 *
 * @param {SnapshotEntry} entry
 * @param {{width:number}} [wall]
 * @returns {string}
 */
export function describeChange(entry, wall = { width: 6000 }) {
	if (entry.changed === null || entry.changed === undefined) return 'first snapshot';
	if (entry.changed === 0) return 'no change';

	const scale = pixelScale(entry, wall);
	if (scale === 1) return `${formatCount(entry.changed)} px changed`;

	const samples = Math.round(entry.changed / (scale * scale));
	return `${formatCount(samples)} samples changed`;
}
