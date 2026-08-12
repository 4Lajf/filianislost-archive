/**
 * Camera maths for the wall canvas.
 *
 * Kept free of DOM so the awkward parts — zoom-to-cursor, clamping, hash
 * round-tripping — can be reasoned about and tested on their own.
 *
 * A view is `{ x, y, scale }`: the wall coordinate sitting at the centre of the
 * viewport, and how many screen pixels one wall pixel occupies.
 *
 * @module viewport
 */

/**
 * Deepest zoom, in screen pixels per wall pixel.
 *
 * 200 is not arbitrary: it is the limit the live site enforces (`r7` in its
 * bundle). Matching it is the difference between "an archive of the wall" and
 * "an archive you cannot inspect as closely as the original".
 */
export const MAX_SCALE = 200;

/**
 * @typedef {Object} View
 * @property {number} x - Wall x at viewport centre.
 * @property {number} y - Wall y at viewport centre.
 * @property {number} scale - Screen pixels per wall pixel.
 */

/**
 * @typedef {Object} WallSize
 * @property {number} width
 * @property {number} height
 */

/**
 * Scale at which the whole wall is visible inside the viewport.
 *
 * The live site uses a *cover* fit, which crops the wall's long axis. An archive
 * should be able to show the whole artefact at once, so this contains instead —
 * and doubles as the zoom-out limit.
 *
 * @param {WallSize} wall
 * @param {number} viewWidth
 * @param {number} viewHeight
 * @returns {number}
 */
export function fitScale(wall, viewWidth, viewHeight) {
	if (!viewWidth || !viewHeight) return 0.1;
	return Math.min(viewWidth / wall.width, viewHeight / wall.height);
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
	return Math.min(Math.max(value, min), max);
}

/**
 * Keep the camera pointed at the wall.
 *
 * When the wall is smaller than the viewport on an axis it is centred on that
 * axis; otherwise the centre is held far enough inside the edges that the
 * viewport never fills with void.
 *
 * @param {View} view
 * @param {WallSize} wall
 * @param {number} viewWidth
 * @param {number} viewHeight
 * @returns {View}
 */
export function clampView(view, wall, viewWidth, viewHeight) {
	const halfW = viewWidth / 2 / view.scale;
	const halfH = viewHeight / 2 / view.scale;

	const x = halfW * 2 >= wall.width ? wall.width / 2 : clamp(view.x, halfW, wall.width - halfW);
	const y = halfH * 2 >= wall.height ? wall.height / 2 : clamp(view.y, halfH, wall.height - halfH);

	return { x, y, scale: view.scale };
}

/**
 * Wall coordinate under a point in viewport space.
 *
 * @param {View} view
 * @param {number} screenX - Relative to the canvas's top-left.
 * @param {number} screenY
 * @param {number} viewWidth
 * @param {number} viewHeight
 * @returns {{ x: number, y: number }}
 */
export function wallFromScreen(view, screenX, screenY, viewWidth, viewHeight) {
	return {
		x: (screenX - viewWidth / 2) / view.scale + view.x,
		y: (screenY - viewHeight / 2) / view.scale + view.y
	};
}

/**
 * Viewport position of a wall coordinate.
 *
 * @param {View} view
 * @param {number} wallX
 * @param {number} wallY
 * @param {number} viewWidth
 * @param {number} viewHeight
 * @returns {{ x: number, y: number }}
 */
export function screenFromWall(view, wallX, wallY, viewWidth, viewHeight) {
	return {
		x: (wallX - view.x) * view.scale + viewWidth / 2,
		y: (wallY - view.y) * view.scale + viewHeight / 2
	};
}

/**
 * Zoom while pinning the wall point under `(screenX, screenY)` in place.
 *
 * This is what makes wheel-zoom feel like a map instead of a slider: the pixel
 * you are pointing at stays under the cursor.
 *
 * @param {View} view
 * @param {number} factor - >1 zooms in.
 * @param {number} screenX
 * @param {number} screenY
 * @param {WallSize} wall
 * @param {number} viewWidth
 * @param {number} viewHeight
 * @returns {View}
 */
export function zoomAt(view, factor, screenX, screenY, wall, viewWidth, viewHeight) {
	const min = fitScale(wall, viewWidth, viewHeight);
	const scale = clamp(view.scale * factor, min, MAX_SCALE);
	if (scale === view.scale) return view;

	const anchor = wallFromScreen(view, screenX, screenY, viewWidth, viewHeight);
	const next = {
		scale,
		x: anchor.x - (screenX - viewWidth / 2) / scale,
		y: anchor.y - (screenY - viewHeight / 2) / scale
	};

	return clampView(next, wall, viewWidth, viewHeight);
}

/**
 * Serialise a view for the URL hash: `#x,y,scale`.
 *
 * The live site uses `#x,y`, so its links paste in here and land in the right
 * place; the extra field is optional on the way back in.
 *
 * @param {View} view
 * @returns {string}
 */
export function viewToHash(view) {
	const round = (n) => Math.round(n);
	// Two decimals is finer than any wheel step and keeps the hash readable.
	return `${round(view.x)},${round(view.y)},${Number(view.scale.toFixed(2))}`;
}

/**
 * Parse `#x,y[,scale]`. Returns null for anything that is not a location.
 *
 * @param {string} hash
 * @param {WallSize} wall
 * @returns {{ x: number, y: number, scale: number | null } | null}
 */
export function viewFromHash(hash, wall) {
	const parts = hash.replace(/^#/, '').split(',');
	if (parts.length < 2) return null;

	const x = Number(parts[0]);
	const y = Number(parts[1]);
	if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

	const rawScale = parts.length > 2 ? Number(parts[2]) : NaN;
	const scale = Number.isFinite(rawScale) && rawScale > 0 ? Math.min(rawScale, MAX_SCALE) : null;

	return {
		x: clamp(x, 0, wall.width),
		y: clamp(y, 0, wall.height),
		scale
	};
}
