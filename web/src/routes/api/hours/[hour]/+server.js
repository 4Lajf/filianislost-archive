/**
 * The snapshots inside one hour — at most 60.
 *
 * @module api/hours
 */

import { error, json } from '@sveltejs/kit';
import { getHour } from '$lib/server/archive.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ params, setHeaders }) {
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(params.hour)) {
		throw error(400, 'Expected an hour of the form YYYY-MM-DDTHH');
	}

	const shard = await getHour(params.hour);

	// A completed hour never changes again; the one in progress does.
	const complete = params.hour < new Date().toISOString().slice(0, 13);
	setHeaders({
		'Cache-Control': complete ? 'public, max-age=86400, immutable' : 'public, max-age=30'
	});

	return json(shard);
}
