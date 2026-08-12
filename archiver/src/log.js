/**
 * Minimal structured logging. Container stdout is the only sink.
 * @module log
 */

/**
 * @param {string} level
 * @param {string} msg
 * @param {Record<string, unknown>} [fields]
 * @returns {void}
 */
function emit(level, msg, fields) {
	const parts = [`${new Date().toISOString()} ${level} ${msg}`];
	if (fields) {
		for (const [k, v] of Object.entries(fields)) parts.push(`${k}=${v}`);
	}
	console.log(parts.join(' '));
}

export const log = {
	/** @param {string} m @param {Record<string, unknown>} [f] */
	info: (m, f) => emit('INFO ', m, f),
	/** @param {string} m @param {Record<string, unknown>} [f] */
	warn: (m, f) => emit('WARN ', m, f),
	/** @param {string} m @param {Record<string, unknown>} [f] */
	error: (m, f) => emit('ERROR', m, f)
};
