/**
 * The archive's shape, for the viewer.
 *
 * Only the per-hour rollups and the latest entry are sent. Entries are fetched
 * an hour at a time from the browser as the user moves around — see
 * `$lib/cursor.js` — because at minute cadence the full list is ~525,000 rows a
 * year and would arrive long after the user gave up.
 *
 * @module routes/+page.server
 */

import { getSummary, getTimelapses } from '$lib/server/archive.js';

/** @type {import('./$types').PageServerLoad} */
export async function load() {
	try {
		const { index, hours } = await getSummary();
		// Small, and it lets the page offer a jump into the video for any moment a
		// mirrored render covers.
		const timelapse = await getTimelapses().catch(() => ({ renders: [] }));

		return {
			wall: index.wall,
			palette: index.palette,
			updated: index.updated,
			count: index.count,
			latest: index.latest,
			hours,
			renders: timelapse.renders,
			error: null
		};
	} catch (err) {
		// An unreachable archive should render an explanation, not a 500.
		return {
			wall: { width: 6000, height: 4200, tileSize: 256 },
			palette: [],
			updated: null,
			count: 0,
			latest: null,
			hours: [],
			renders: [],
			error: err instanceof Error ? err.message : 'The archive could not be reached'
		};
	}
}
