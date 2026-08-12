/**
 * Navigating an archive too large to hold.
 *
 * The viewer used to keep every entry in an array and address snapshots by
 * index. At minute cadence that array is ~525,000 entries a year, so it is
 * replaced by two things: the per-hour rollup, which is small enough to hold in
 * full and says which hours contain snapshots, and hour shards fetched on
 * demand.
 *
 * Everything here is expressed in timestamps rather than indices, because an
 * index into a list nobody holds is meaningless — and because a timestamp
 * survives new snapshots arriving while you are looking at an old one.
 *
 * @module cursor
 */

/** @typedef {import('$lib/archive.js').SnapshotEntry} SnapshotEntry */
/** @typedef {import('$lib/archive.js').HourSummary} HourSummary */

/** Hour shards kept decoded. Each is at most 60 entries. */
const MAX_HOURS_CACHED = 48;

export class ArchiveCursor {
	/**
	 * @param {HourSummary[]} hours - Ascending by `h`, only hours that exist.
	 * @param {(hour: string) => Promise<{ snapshots: SnapshotEntry[] }>} [load]
	 */
	constructor(hours, load) {
		/** @type {HourSummary[]} */
		this.hours = hours;
		/** @type {Map<string, SnapshotEntry[]>} */
		this.cache = new Map();
		/** @type {Map<string, Promise<SnapshotEntry[]>>} */
		this.inflight = new Map();

		this.load =
			load ??
			(async (hour) => {
				const response = await fetch(`/api/hours/${hour}`);
				if (!response.ok) throw new Error(`Could not load ${hour} (${response.status})`);
				return response.json();
			});
	}

	/** @returns {number} Total snapshots across the archive. */
	get total() {
		return this.hours.reduce((sum, h) => sum + h.n, 0);
	}

	/** @returns {string|null} */
	get firstHour() {
		return this.hours[0]?.h ?? null;
	}

	/** @returns {string|null} */
	get lastHour() {
		return this.hours[this.hours.length - 1]?.h ?? null;
	}

	/**
	 * Entries for an hour, fetched once and remembered.
	 *
	 * @param {string} hour - `YYYY-MM-DDTHH`
	 * @returns {Promise<SnapshotEntry[]>}
	 */
	async entries(hour) {
		const hit = this.cache.get(hour);
		if (hit) {
			// Refresh recency.
			this.cache.delete(hour);
			this.cache.set(hour, hit);
			return hit;
		}

		const pending = this.inflight.get(hour);
		if (pending) return pending;

		const promise = (async () => {
			const shard = await this.load(hour);
			const entries = shard.snapshots ?? [];
			this.cache.set(hour, entries);
			while (this.cache.size > MAX_HOURS_CACHED) {
				const oldest = this.cache.keys().next().value;
				if (oldest === undefined) break;
				this.cache.delete(oldest);
			}
			return entries;
		})();

		this.inflight.set(hour, promise);
		try {
			return await promise;
		} finally {
			this.inflight.delete(hour);
		}
	}

	/**
	 * Index into `hours` of the rollup at or after `hour`.
	 *
	 * @param {string} hour
	 * @returns {number} `hours.length` when past the end.
	 */
	hourIndex(hour) {
		let low = 0;
		let high = this.hours.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (this.hours[mid].h < hour) low = mid + 1;
			else high = mid;
		}
		return low;
	}

	/**
	 * The nearest hour that actually holds snapshots.
	 *
	 * @param {string} hour
	 * @param {1|-1} direction
	 * @returns {string|null}
	 */
	adjacentHour(hour, direction) {
		const at = this.hourIndex(hour);
		if (direction > 0) {
			const next = this.hours[at]?.h === hour ? at + 1 : at;
			return this.hours[next]?.h ?? null;
		}
		return this.hours[at - 1]?.h ?? null;
	}

	/**
	 * The snapshot nearest a given time.
	 *
	 * Looks in the hour containing `ts` and its neighbours, because the closest
	 * snapshot to 09:00 may well be 08:59.
	 *
	 * @param {string} ts - ISO 8601.
	 * @returns {Promise<SnapshotEntry|null>}
	 */
	async nearest(ts) {
		if (this.hours.length === 0) return null;

		const hour = ts.slice(0, 13);
		const at = this.hourIndex(hour);
		/** @type {string[]} */
		const candidates = [];
		for (const i of [at - 1, at, at + 1]) {
			if (this.hours[i]) candidates.push(this.hours[i].h);
		}
		if (candidates.length === 0) {
			candidates.push(/** @type {string} */ (this.lastHour));
		}

		const want = new Date(ts).getTime();
		/** @type {SnapshotEntry|null} */
		let best = null;
		let bestGap = Infinity;

		for (const candidate of candidates) {
			for (const entry of await this.entries(candidate)) {
				const gap = Math.abs(new Date(entry.ts).getTime() - want);
				if (gap < bestGap) {
					bestGap = gap;
					best = entry;
				}
			}
		}

		return best;
	}

	/**
	 * The snapshot immediately before or after `ts`.
	 *
	 * Walks into neighbouring hours when it runs off the end of one, skipping
	 * empty stretches — the rollup only lists hours that exist, so a week-long
	 * gap costs one step, not 168.
	 *
	 * @param {string} ts
	 * @param {1|-1} direction
	 * @returns {Promise<SnapshotEntry|null>}
	 */
	async step(ts, direction) {
		let hour = ts.slice(0, 13);

		// Within the starting hour, the next entry is the nearest one strictly
		// past `ts`.
		const here = await this.entries(hour);
		const ordered = direction > 0 ? here : [...here].reverse();
		const found = ordered.find((e) => (direction > 0 ? e.ts > ts : e.ts < ts));
		if (found) return found;

		// Beyond it, every entry qualifies, so take the first or last outright.
		// Comparing against a synthesised hour boundary here would skip an entry
		// landing exactly on it — the snapshot at :00:00 is the common case.
		for (let hops = 0; hops < 512; hops++) {
			const next = this.adjacentHour(hour, direction);
			if (!next) return null;
			hour = next;

			const entries = await this.entries(hour);
			if (entries.length) return direction > 0 ? entries[0] : entries[entries.length - 1];
		}

		return null;
	}

	/**
	 * Exact lookup.
	 *
	 * @param {string} ts
	 * @returns {Promise<SnapshotEntry|null>}
	 */
	async at(ts) {
		const entries = await this.entries(ts.slice(0, 13));
		return entries.find((e) => e.ts === ts) ?? null;
	}
}
