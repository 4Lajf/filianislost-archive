/**
 * Shared types and helpers for the archived Signal Archive.
 * @module signals
 */

/**
 * @typedef {Object} ArchivedSignal
 * @property {number} numId
 * @property {string} name
 * @property {string} location
 * @property {string} tag
 * @property {string} submittedAt - ISO 8601 UTC.
 * @property {string} imageFile
 * @property {string[]} sources - Which endpoints listed it: `fetch`, `highlights`.
 * @property {{ path: string, bytes: number, sha256: string, contentType: string }|null} media
 * @property {{ kind: string, id: string }|null} external
 * @property {string} firstSeen
 * @property {string} lastSeen
 * @property {boolean} missing - The site no longer lists it.
 */

/**
 * URL the viewer uses for a signal's archived media.
 * @param {ArchivedSignal} signal
 * @returns {string}
 */
export function signalMediaUrl(signal) {
	return `/api/signal-media/${encodeURIComponent(signal.imageFile)}`;
}

/**
 * Where an external embed points, for signals that reference a video platform
 * rather than an upload. Nothing is proxied for these — only the reference was
 * ever the site's to publish.
 *
 * @param {ArchivedSignal} signal
 * @returns {string|null}
 */
export function externalUrl(signal) {
	if (!signal.external) return null;
	if (signal.external.kind === 'youtube') {
		return `https://www.youtube.com/watch?v=${signal.external.id}`;
	}
	if (signal.external.kind === 'twitch') {
		return `https://clips.twitch.tv/${signal.external.id}`;
	}
	return null;
}
