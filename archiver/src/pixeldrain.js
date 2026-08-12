/**
 * Pixeldrain filesystem client.
 *
 * Auth and the verify-after-write habit are lifted from amq-plus
 * (`src/lib/server/pixeldrain.js` and `routes/api/pixeldrain/upload`): Basic
 * auth with an empty username and the API key as the password, and a size check
 * after every upload, because Pixeldrain can accept a write and still store a
 * truncated object.
 *
 * This project writes under its own catalogue (`PIXELDRAIN_ROOT`, default
 * `/wall_archive`) and never touches amq-plus's `/song_lists`.
 *
 * @module pixeldrain
 */

import { config } from './config.js';
import { log } from './log.js';

const API = 'https://pixeldrain.com/api/filesystem/me';

/**
 * @returns {string} Basic auth header value.
 */
function authHeader() {
	return `Basic ${Buffer.from(`:${config.pixeldrain.apiKey}`).toString('base64')}`;
}

/**
 * Build an absolute API URL for a path relative to the project root.
 *
 * Each segment is encoded separately so slashes stay structural.
 *
 * @param {string} relativePath - e.g. `snapshots/2026/08/foo.png`
 * @param {string} [query]
 * @returns {string}
 */
function urlFor(relativePath, query = '') {
	const full = `${config.pixeldrain.root}/${relativePath}`.replace(/\/+/g, '/');
	const encoded = full.split('/').filter(Boolean).map(encodeURIComponent).join('/');
	return `${API}/${encoded}${query}`;
}

/**
 * Upload bytes, then confirm the stored object is the size we sent.
 *
 * @param {string} relativePath
 * @param {Buffer} body
 * @param {string} contentType
 * @returns {Promise<{ path: string, bytes: number }>}
 */
export async function putFile(relativePath, body, contentType) {
	const response = await fetch(urlFor(relativePath, '?make_parents=true'), {
		method: 'PUT',
		headers: { 'Content-Type': contentType, Authorization: authHeader() },
		body,
		signal: AbortSignal.timeout(300000)
	});

	if (!response.ok) {
		const detail = await response.text().catch(() => '');
		throw new Error(`Pixeldrain upload failed for ${relativePath}: ${response.status} ${detail}`);
	}
	await response.json().catch(() => ({}));

	const stored = await stat(relativePath);
	if (stored === null) {
		throw new Error(`Pixeldrain verify failed for ${relativePath}: object missing after write`);
	}
	if (stored.file_size !== body.length) {
		throw new Error(
			`Pixeldrain verify failed for ${relativePath}: stored ${stored.file_size} bytes, expected ${body.length}`
		);
	}

	return { path: relativePath, bytes: body.length };
}

/**
 * @param {string} relativePath
 * @param {unknown} value
 * @returns {Promise<{ path: string, bytes: number }>}
 */
export async function putJson(relativePath, value) {
	return putFile(relativePath, Buffer.from(JSON.stringify(value), 'utf8'), 'application/json');
}

/**
 * Metadata for a stored node, or null when it does not exist.
 *
 * @param {string} relativePath
 * @returns {Promise<{ type: string, name: string, file_size: number, sha256_sum?: string, modified: string, children?: any[] } | null>}
 */
export async function stat(relativePath) {
	const response = await fetch(urlFor(relativePath, '?stat'), {
		headers: { Accept: 'application/json', Authorization: authHeader() },
		signal: AbortSignal.timeout(60000)
	});

	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(`Pixeldrain stat failed for ${relativePath}: ${response.status}`);
	}

	const body = await response.json();
	// A stat response describes the node at the end of `path`, with `children`
	// present for directories.
	const node = Array.isArray(body.path) ? body.path[body.path.length - 1] : body;
	return { ...node, children: body.children };
}

/**
 * @param {string} relativePath
 * @returns {Promise<Buffer|null>} File bytes, or null when absent.
 */
export async function getFile(relativePath) {
	const response = await fetch(urlFor(relativePath), {
		headers: { Authorization: authHeader() },
		signal: AbortSignal.timeout(300000)
	});

	if (response.status === 404) return null;
	if (!response.ok) {
		throw new Error(`Pixeldrain download failed for ${relativePath}: ${response.status}`);
	}

	return Buffer.from(await response.arrayBuffer());
}

/**
 * @template T
 * @param {string} relativePath
 * @param {T} fallback - Returned when the file does not exist yet.
 * @returns {Promise<T>}
 */
export async function getJson(relativePath, fallback) {
	const bytes = await getFile(relativePath);
	if (bytes === null) return fallback;

	try {
		return JSON.parse(bytes.toString('utf8'));
	} catch (err) {
		log.error('corrupt JSON in storage, using fallback', { path: relativePath });
		throw err;
	}
}
