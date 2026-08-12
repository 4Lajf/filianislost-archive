/**
 * Read-only Pixeldrain access for the viewer.
 *
 * Same credential shape as amq-plus and the archiver: Basic auth, empty
 * username, API key as password. Pixeldrain does not serve these files to
 * anonymous requests (a direct GET is a 401 even at mode 644), so every byte the
 * browser sees is proxied through this server. The key never leaves it.
 *
 * @module server/pixeldrain
 */

import { env } from '$env/dynamic/private';

const API = 'https://pixeldrain.com/api/filesystem/me';

/**
 * @returns {string}
 */
function root() {
	return '/' + (env.PIXELDRAIN_ROOT || '/wall_archive').replace(/^\/+|\/+$/g, '');
}

/**
 * @returns {string}
 */
function authHeader() {
	if (!env.PIXELDRAIN_API_KEY) {
		throw new Error('PIXELDRAIN_API_KEY is not configured');
	}
	return `Basic ${Buffer.from(`:${env.PIXELDRAIN_API_KEY}`).toString('base64')}`;
}

/**
 * @param {string} relativePath
 * @returns {string}
 */
function urlFor(relativePath) {
	const full = `${root()}/${relativePath}`.replace(/\/+/g, '/');
	return `${API}/${full.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
}

/**
 * Fetch a stored object as a stream, for proxying straight to the browser.
 *
 * `range` is passed through when given. A video element cannot seek — and in
 * some browsers will not play at all — unless byte ranges survive the trip, and
 * a proxy that quietly drops the header turns an 819 MB timelapse into a file
 * you can only watch from the beginning.
 *
 * @param {string} relativePath
 * @param {{ range?: string | null }} [options]
 * @returns {Promise<Response>} The upstream response, body unread.
 */
export async function fetchRaw(relativePath, options = {}) {
	/** @type {Record<string, string>} */
	const headers = { Authorization: authHeader() };
	if (options.range) headers.Range = options.range;

	return fetch(urlFor(relativePath), {
		headers,
		signal: AbortSignal.timeout(600000)
	});
}

/**
 * @template T
 * @param {string} relativePath
 * @param {T} fallback - Returned when the object does not exist yet.
 * @returns {Promise<T>}
 */
export async function fetchJson(relativePath, fallback) {
	const response = await fetch(urlFor(relativePath), {
		headers: { Accept: 'application/json', Authorization: authHeader() },
		signal: AbortSignal.timeout(60000)
	});

	if (response.status === 404) return fallback;
	if (!response.ok) {
		throw new Error(`Pixeldrain read failed for ${relativePath}: ${response.status}`);
	}

	return response.json();
}
