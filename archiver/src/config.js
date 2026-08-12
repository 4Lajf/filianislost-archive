/**
 * Runtime configuration for the archiver.
 *
 * Wall geometry defaults come from the site's own bundle (`chunk-*.js`): the
 * canvas is 6000x4200 and tiles are 256px. Level 0 of the tile pyramid is 1:1
 * with the canvas, so a full level-0 fetch is a lossless capture.
 *
 * @module config
 */

/**
 * @param {string} name
 * @param {string} fallback
 * @returns {string}
 */
function str(name, fallback) {
	const v = process.env[name];
	return v === undefined || v === '' ? fallback : v;
}

/**
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function num(name, fallback) {
	const v = Number(process.env[name]);
	return Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * @param {string} name
 * @param {boolean} fallback
 * @returns {boolean}
 */
function bool(name, fallback) {
	const v = process.env[name];
	if (v === undefined || v === '') return fallback;
	return v === '1' || v.toLowerCase() === 'true';
}

const width = num('WALL_WIDTH', 6000);
const height = num('WALL_HEIGHT', 4200);
const tileSize = num('WALL_TILE_SIZE', 256);

export const config = {
	pixeldrain: {
		apiKey: str('PIXELDRAIN_API_KEY', ''),
		/** Root catalogue, normalised to have a leading and no trailing slash. */
		root: '/' + str('PIXELDRAIN_ROOT', '/wall_archive').replace(/^\/+|\/+$/g, '')
	},
	wall: {
		tileBase: str('WALL_TILE_BASE', 'https://ws.filianislost.com').replace(/\/+$/, ''),
		width,
		height,
		tileSize,
		cols: Math.ceil(width / tileSize),
		rows: Math.ceil(height / tileSize)
	},
	capture: {
		concurrency: num('TILE_CONCURRENCY', 12),
		batchDelayMs: Number(process.env.TILE_BATCH_DELAY_MS) || 0,
		userAgent: str('ARCHIVE_USER_AGENT', 'filianislost-archiver/1.0'),
		tileTimeoutMs: num('TILE_TIMEOUT_MS', 30000),
		tileRetries: num('TILE_RETRIES', 3)
	},
	schedule: {
		cron: str('ARCHIVE_CRON', '* * * * *'),
		tz: str('ARCHIVE_TZ', 'UTC'),
		onBoot: bool('ARCHIVE_ON_BOOT', true),
		// The Signal Archive is captured once, by hand (`npm run signals`), not on
		// a schedule: it is a small, slow-moving, moderated collection and its host
		// drops connections when polled. Set SIGNALS_ENABLED=true to re-enable the
		// recurring run if that ever changes.
		signalsCron: str('SIGNALS_CRON', '17 4 * * *'),
		signalsEnabled: bool('SIGNALS_ENABLED', false)
	}
};

/**
 * Fail fast on missing credentials rather than discovering it after a 30s capture.
 * @returns {void}
 */
export function assertConfigured() {
	if (!config.pixeldrain.apiKey) {
		throw new Error('PIXELDRAIN_API_KEY is not set. Copy .env.example to .env and fill it in.');
	}
}
