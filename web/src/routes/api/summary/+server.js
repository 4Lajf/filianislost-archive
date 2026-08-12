/**
 * The archive's shape: one compact row per hour, no entries.
 *
 * This is the only whole-archive payload the viewer downloads. Entries live
 * behind `/api/hours/[hour]` and are fetched as the user navigates.
 *
 * @module api/summary
 */

import { json } from '@sveltejs/kit';
import { getSummary } from '$lib/server/archive.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ setHeaders }) {
	const { index, hours } = await getSummary();

	// A new row can appear at most once a minute.
	setHeaders({ 'Cache-Control': 'public, max-age=30' });

	return json({
		wall: index.wall,
		palette: index.palette,
		count: index.count,
		coverage: index.coverage ?? null,
		latest: index.latest,
		hours
	});
}
