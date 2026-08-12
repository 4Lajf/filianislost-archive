/**
 * Mirrored timelapse renders.
 * @module routes/timelapse/+page.server
 */

import { getTimelapses } from '$lib/server/archive.js';

/** @type {import('./$types').PageServerLoad} */
export async function load() {
	try {
		const index = await getTimelapses();
		return { renders: index.renders, error: null };
	} catch (err) {
		return {
			renders: [],
			error: err instanceof Error ? err.message : 'The archive could not be reached'
		};
	}
}
