/**
 * Streams a snapshot's PNG bytes to the browser.
 *
 * Pixeldrain will not serve these to an anonymous request, so this is the only
 * way the pixels reach the client. The body is piped rather than buffered: a
 * snapshot is ~2.5 MB and there is no reason to hold it in the server's heap.
 *
 * @module api/snapshot
 */

import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { findSnapshot } from '$lib/server/archive.js';
import { fetchRaw } from '$lib/server/pixeldrain.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ params, setHeaders }) {
	const entry = await findSnapshot(params.ts);
	if (!entry) throw error(404, `No snapshot archived for ${params.ts}`);

	const upstream = await fetchRaw(entry.file);
	if (!upstream.ok || !upstream.body) {
		throw error(502, `Archive storage returned ${upstream.status} for ${entry.file}`);
	}

	// A snapshot is immutable once written, and its hash is its identity, so it
	// can be cached hard. The ETag is the canvas hash rather than the file's, so
	// deduplicated hours correctly share a cache entry.
	setHeaders({
		'Content-Type': 'image/png',
		'Content-Length': String(entry.bytes),
		'Cache-Control': `public, max-age=${env.SNAPSHOT_CACHE_SECONDS || 31536000}, immutable`,
		ETag: `"${entry.hash}"`
	});

	return new Response(upstream.body);
}
