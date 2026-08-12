/**
 * The archived Signal Archive.
 * @module routes/signals/+page.server
 */

import { getSignals } from '$lib/server/archive.js';

/** @type {import('./$types').PageServerLoad} */
export async function load() {
	try {
		const index = await getSignals();
		return {
			signals: index.signals,
			stats: index.stats,
			updated: index.updated,
			source: index.source,
			error: null
		};
	} catch (err) {
		return {
			signals: [],
			stats: null,
			updated: null,
			source: 'https://signal.filianislost.com',
			error: err instanceof Error ? err.message : 'The archive could not be reached'
		};
	}
}
