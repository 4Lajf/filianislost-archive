/**
 * Per-pixel diff between two snapshots, off the main thread.
 *
 * A 6000x4200 comparison is 25.2 million pixels. That is quick in a tight typed
 * array loop but nowhere near quick enough to run between animation frames, so
 * it happens here and the UI stays responsive while it does.
 *
 * Changes are classified rather than merely counted, because "this pixel is
 * different" is much less useful on pixel art than "someone painted over empty
 * wall here, and erased that". Three kinds:
 *
 *   added     — was unpainted, now painted
 *   removed   — was painted, now unpainted
 *   recolored — painted in both, different colour
 *
 * @module workers/diff
 */

/** Wall pixels per clustering cell. Coarse enough to group a drawing, fine
 * enough to separate two drawings that merely sit near each other. */
const CELL = 24;

/** Overlay colours, matched to the legend in the UI. */
const PAINT = {
	added: [74, 222, 128, 255], // green-400
	removed: [248, 113, 113, 255], // red-400
	recolored: [251, 191, 36, 255] // amber-400
};

/**
 * @param {ImageBitmap} bitmap
 * @returns {Uint32Array} One packed RGBA value per pixel.
 */
function toPixels(bitmap) {
	const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
	const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
		canvas.getContext('2d', { willReadFrequently: true })
	);
	ctx.drawImage(bitmap, 0, 0);
	const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
	return new Uint32Array(data.buffer);
}

/**
 * Group changed cells into contiguous regions, largest first.
 *
 * Flood fill over a coarse cell grid rather than over pixels: an archive-wide
 * per-pixel union-find would cost more than the diff itself, and the point is to
 * answer "where should I look", which cells answer perfectly well.
 *
 * @param {Uint32Array} cellCounts - Changed pixels per cell.
 * @param {number} cols
 * @param {number} rows
 * @param {Uint32Array} cellMinX
 * @param {Uint32Array} cellMinY
 * @param {Uint32Array} cellMaxX
 * @param {Uint32Array} cellMaxY
 * @returns {Array<{x:number,y:number,w:number,h:number,count:number}>}
 */
function clusterCells(cellCounts, cols, rows, cellMinX, cellMinY, cellMaxX, cellMaxY) {
	const seen = new Uint8Array(cols * rows);
	/** @type {Array<{x:number,y:number,w:number,h:number,count:number}>} */
	const regions = [];
	const stack = new Int32Array(cols * rows);

	for (let start = 0; start < cellCounts.length; start++) {
		if (seen[start] || cellCounts[start] === 0) continue;

		let top = 0;
		stack[top++] = start;
		seen[start] = 1;

		let count = 0;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -1;
		let maxY = -1;

		while (top > 0) {
			const cell = stack[--top];
			count += cellCounts[cell];
			if (cellMinX[cell] < minX) minX = cellMinX[cell];
			if (cellMinY[cell] < minY) minY = cellMinY[cell];
			if (cellMaxX[cell] > maxX) maxX = cellMaxX[cell];
			if (cellMaxY[cell] > maxY) maxY = cellMaxY[cell];

			const cx = cell % cols;
			const cy = (cell / cols) | 0;
			// 8-connected: diagonal neighbours belong to the same drawing.
			for (let dy = -1; dy <= 1; dy++) {
				for (let dx = -1; dx <= 1; dx++) {
					const nx = cx + dx;
					const ny = cy + dy;
					if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
					const neighbour = ny * cols + nx;
					if (seen[neighbour] || cellCounts[neighbour] === 0) continue;
					seen[neighbour] = 1;
					stack[top++] = neighbour;
				}
			}
		}

		regions.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, count });
	}

	regions.sort((a, b) => b.count - a.count);
	return regions.slice(0, 200);
}

/**
 * @param {MessageEvent<{ before: ImageBitmap, after: ImageBitmap }>} event
 */
self.onmessage = async (event) => {
	const { before, after } = event.data;

	try {
		if (before.width !== after.width || before.height !== after.height) {
			throw new Error('snapshots have different dimensions');
		}

		const width = before.width;
		const height = before.height;
		const a = toPixels(before);
		const b = toPixels(after);
		before.close();
		after.close();

		const overlay = new Uint8ClampedArray(width * height * 4);
		const cols = Math.ceil(width / CELL);
		const rows = Math.ceil(height / CELL);
		const cellCounts = new Uint32Array(cols * rows);
		const cellMinX = new Uint32Array(cols * rows).fill(0xffffffff);
		const cellMinY = new Uint32Array(cols * rows).fill(0xffffffff);
		const cellMaxX = new Uint32Array(cols * rows);
		const cellMaxY = new Uint32Array(cols * rows);

		let added = 0;
		let removed = 0;
		let recolored = 0;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -1;
		let maxY = -1;

		// Alpha occupies the top byte of each packed pixel on little-endian
		// hardware, which is everywhere this runs.
		const OPAQUE = 0xff000000;

		for (let i = 0; i < a.length; i++) {
			const before32 = a[i];
			const after32 = b[i];
			if (before32 === after32) continue;

			const wasPainted = (before32 & OPAQUE) !== 0;
			const isPainted = (after32 & OPAQUE) !== 0;

			/** @type {number[]} */
			let paint;
			if (!wasPainted && isPainted) {
				added++;
				paint = PAINT.added;
			} else if (wasPainted && !isPainted) {
				removed++;
				paint = PAINT.removed;
			} else if (wasPainted && isPainted) {
				recolored++;
				paint = PAINT.recolored;
			} else {
				// Both unpainted but not bit-identical. The archiver canonicalises
				// transparent pixels precisely so this cannot happen; if it does,
				// the difference is invisible and not worth reporting as change.
				continue;
			}

			const o = i * 4;
			overlay[o] = paint[0];
			overlay[o + 1] = paint[1];
			overlay[o + 2] = paint[2];
			overlay[o + 3] = paint[3];

			const x = i % width;
			const y = (i / width) | 0;
			if (x < minX) minX = x;
			if (x > maxX) maxX = x;
			if (y < minY) minY = y;
			if (y > maxY) maxY = y;

			const cell = ((y / CELL) | 0) * cols + ((x / CELL) | 0);
			cellCounts[cell]++;
			if (x < cellMinX[cell]) cellMinX[cell] = x;
			if (y < cellMinY[cell]) cellMinY[cell] = y;
			if (x > cellMaxX[cell]) cellMaxX[cell] = x;
			if (y > cellMaxY[cell]) cellMaxY[cell] = y;
		}

		const changed = added + removed + recolored;
		const regions = changed
			? clusterCells(cellCounts, cols, rows, cellMinX, cellMinY, cellMaxX, cellMaxY)
			: [];

		const overlayBitmap = await createImageBitmap(new ImageData(overlay, width, height));

		self.postMessage(
			{
				ok: true,
				overlay: overlayBitmap,
				stats: {
					changed,
					added,
					removed,
					recolored,
					total: width * height,
					bbox: changed ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null
				},
				regions
			},
			[overlayBitmap]
		);
	} catch (err) {
		self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
	}
};
