/**
 * Streams an archived signal's media to the browser.
 *
 * Same reason the wall snapshots are proxied: Pixeldrain will not serve these
 * to an anonymous request, so the server is the only path to the bytes.
 *
 * The requested filename is resolved against the manifest rather than pasted
 * into a storage path. This route turns a URL parameter into a server-side
 * fetch, and without that check it would relay anything a caller could name
 * inside the storage account.
 *
 * @module api/signal-media
 */

import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { findSignalMedia } from '$lib/server/archive.js';
import { fetchRaw } from '$lib/server/pixeldrain.js';

/** @type {import('./$types').RequestHandler} */
export async function GET({ params, setHeaders }) {
	const media = await findSignalMedia(params.file);
	if (!media) throw error(404, 'No archived media for that signal');

	const upstream = await fetchRaw(media.path);
	if (!upstream.ok || !upstream.body) {
		throw error(502, `Archive storage returned ${upstream.status}`);
	}

	// Uploads are UUID-named and never rewritten, so they cache indefinitely.
	setHeaders({
		'Content-Type': media.contentType || 'application/octet-stream',
		'Content-Length': String(media.bytes),
		'Cache-Control': `public, max-age=${env.SNAPSHOT_CACHE_SECONDS || 31536000}, immutable`
	});

	return new Response(upstream.body);
}
