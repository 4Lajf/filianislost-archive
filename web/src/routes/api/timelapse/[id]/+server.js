/**
 * Streams a mirrored timelapse render, byte ranges intact.
 *
 * Range handling is the whole job here. A `<video>` element seeks by asking for
 * byte ranges, and several browsers will not begin playback at all unless the
 * server proves it supports them. So the request's Range header goes upstream,
 * and the upstream's 206 — status, Content-Range, Content-Length — comes back
 * unflattened. Buffering is never an option: the file is 819 MB.
 *
 * @module api/timelapse
 */

import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { findTimelapse } from '$lib/server/archive.js';
import { fetchRaw } from '$lib/server/pixeldrain.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ params, request, setHeaders }) {
	const render = await findTimelapse(params.id);
	if (!render) throw error(404, 'No mirrored timelapse with that id');

	const range = request.headers.get('range');
	const upstream = await fetchRaw(render.path, { range });

	if (!upstream.ok || !upstream.body) {
		throw error(502, `Archive storage returned ${upstream.status}`);
	}

	/** @type {Record<string, string>} */
	const headers = {
		'Content-Type': render.contentType || 'video/mp4',
		'Accept-Ranges': 'bytes',
		// A mirrored render never changes once written.
		'Cache-Control': `public, max-age=${env.SNAPSHOT_CACHE_SECONDS || 31536000}, immutable`
	};

	const contentRange = upstream.headers.get('content-range');
	if (contentRange) headers['Content-Range'] = contentRange;

	const length = upstream.headers.get('content-length');
	if (length) headers['Content-Length'] = length;
	else if (!contentRange) headers['Content-Length'] = String(render.bytes);

	setHeaders(headers);

	// Preserve 206 rather than collapsing every response to 200; a seek that
	// answers 200 with partial bytes makes the player think the file is corrupt.
	return new Response(upstream.body, { status: upstream.status === 206 ? 206 : 200 });
}
