/**
 * Mapping between wall time and position in a mirrored render.
 *
 * The renders are constant-rate: 5,507 frames evenly spanning 3–19 June, so a
 * wall timestamp maps to a playback offset by simple proportion. That is enough
 * to jump from a snapshot in the archive straight to the same moment on video —
 * which is the useful half of "split it into frames" without storing any.
 *
 * @module timelapse
 */

/** @typedef {import('$lib/server/archive.js').TimelapseRender} TimelapseRender */

/**
 * Does this render cover a given moment?
 *
 * @param {{coversFrom: string, coversTo: string}} render
 * @param {string} ts - ISO 8601.
 * @returns {boolean}
 */
export function covers(render, ts) {
	return ts >= render.coversFrom && ts <= render.coversTo;
}

/**
 * The first mirrored render covering a moment, if any.
 *
 * @param {Array<{coversFrom: string, coversTo: string}>} renders
 * @param {string|null|undefined} ts
 * @returns {any}
 */
export function renderCovering(renders, ts) {
	if (!ts) return null;
	return renders.find((r) => covers(r, ts)) ?? null;
}

/**
 * Playback offset, in seconds, for a wall timestamp.
 *
 * Clamped to the render rather than extrapolated: a timestamp outside the
 * covered period has no position in the video, and guessing one would seek
 * confidently to the wrong moment.
 *
 * @param {{coversFrom: string, coversTo: string, durationSeconds: number}} render
 * @param {string} ts
 * @returns {number}
 */
export function secondsForTime(render, ts) {
	const from = new Date(render.coversFrom).getTime();
	const to = new Date(render.coversTo).getTime();
	const at = new Date(ts).getTime();
	if (!(to > from)) return 0;

	const fraction = (at - from) / (to - from);
	return Math.min(Math.max(fraction, 0), 1) * render.durationSeconds;
}

/**
 * The wall time a playback offset corresponds to.
 *
 * @param {{coversFrom: string, coversTo: string, durationSeconds: number}} render
 * @param {number} seconds
 * @returns {string} ISO 8601.
 */
export function timeAtSeconds(render, seconds) {
	const from = new Date(render.coversFrom).getTime();
	const to = new Date(render.coversTo).getTime();
	const fraction = render.durationSeconds ? seconds / render.durationSeconds : 0;
	const at = from + (to - from) * Math.min(Math.max(fraction, 0), 1);
	return new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * How far apart consecutive frames are, in wall time.
 *
 * @param {{coversFrom: string, coversTo: string, frames: number}} render
 * @returns {number} Minutes.
 */
export function frameSpacingMinutes(render) {
	const from = new Date(render.coversFrom).getTime();
	const to = new Date(render.coversTo).getTime();
	return (to - from) / Math.max(1, render.frames) / 60000;
}
