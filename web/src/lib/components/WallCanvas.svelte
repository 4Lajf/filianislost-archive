<script>
	/**
	 * The interactive wall.
	 *
	 * Draws a snapshot at native resolution with nearest-neighbour sampling, so
	 * zooming in shows the archived pixels themselves rather than a smoothed
	 * approximation of them. Everything is one `drawImage` of a full-size
	 * ImageBitmap under a transform — the GPU handles it, and there is no tile
	 * pyramid to keep in sync or to blur the moment you pass its top level.
	 *
	 * An optional overlay bitmap is composited on top at the same scale; diff
	 * mode uses it to paint changed pixels.
	 */

	import { onMount } from 'svelte';
	import {
		MAX_SCALE,
		clampView,
		fitScale,
		screenFromWall,
		wallFromScreen,
		zoomAt
	} from '$lib/viewport.js';

	/**
	 * @typedef {Object} Props
	 * @property {ImageBitmap|null} bitmap - The snapshot being displayed.
	 * @property {ImageBitmap|null} [overlay] - Composited above `bitmap`.
	 * @property {number} [overlayAlpha]
	 * @property {number} [dimBase] - 0..1 veil drawn between `bitmap` and `overlay`.
	 * @property {{width:number,height:number}} wall
	 * @property {import('$lib/viewport.js').View} view
	 * @property {{x:number,y:number,color:string}|null} [hover]
	 * @property {number} [clipX] - Screen x to clip `bitmap` at, for swipe compare.
	 * @property {ImageBitmap|null} [clipBitmap] - Drawn to the left of `clipX`.
	 */

	/** @type {Props} */
	let {
		bitmap,
		overlay = null,
		overlayAlpha = 1,
		dimBase = 0,
		wall,
		view = $bindable(),
		hover = $bindable(null),
		clipX = -1,
		clipBitmap = null
	} = $props();

	/** @type {HTMLCanvasElement} */
	let canvas;
	/** @type {CanvasRenderingContext2D|null} */
	let ctx = null;

	let width = $state(0);
	let height = $state(0);
	let dpr = $state(1);

	let dragging = $state(false);
	let dragMoved = false;
	/** @type {Map<number, {x:number,y:number}>} */
	const pointers = new Map();
	let pinchDistance = 0;

	let frame = 0;

	/** Re-render whenever anything the picture depends on changes. */
	$effect(() => {
		// Touch the reactive inputs so the effect re-runs for each of them.
		void [bitmap, overlay, overlayAlpha, dimBase, view, width, height, dpr, clipX, clipBitmap];
		schedule();
	});

	function schedule() {
		if (frame) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			draw();
		});
	}

	function draw() {
		if (!ctx || !width || !height) return;

		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, canvas.width, canvas.height);
		if (!bitmap) return;

		ctx.save();
		ctx.scale(dpr, dpr);

		// Zoomed out, one screen pixel covers many wall pixels and nearest
		// neighbour turns fine detail into noise; smoothing is the honest
		// rendering there. Zoomed in, smoothing would invent detail that is not
		// in the archive, so it goes off.
		ctx.imageSmoothingEnabled = view.scale < 1;
		ctx.imageSmoothingQuality = 'high';

		ctx.translate(width / 2, height / 2);
		ctx.scale(view.scale, view.scale);
		ctx.translate(-view.x, -view.y);

		ctx.drawImage(bitmap, 0, 0);

		if (clipBitmap && clipX >= 0) {
			// Swipe compare: the "before" image, clipped to the left of the handle.
			ctx.save();
			ctx.beginPath();
			const topLeft = wallFromScreen(view, 0, 0, width, height);
			const bottomRight = wallFromScreen(view, clipX, height, width, height);
			ctx.rect(
				topLeft.x,
				topLeft.y,
				bottomRight.x - topLeft.x,
				bottomRight.y - topLeft.y
			);
			ctx.clip();
			ctx.drawImage(clipBitmap, 0, 0);
			ctx.restore();
		}

		// The veil goes under the overlay, not over the whole canvas: dimming the
		// highlight along with the wall it is meant to stand out from would defeat
		// the point. Confined to the wall's own bounds so the surround stays put.
		if (dimBase > 0) {
			ctx.fillStyle = `rgba(9, 9, 11, ${dimBase})`;
			ctx.fillRect(0, 0, wall.width, wall.height);
		}

		if (overlay) {
			ctx.globalAlpha = overlayAlpha;
			ctx.drawImage(overlay, 0, 0);
			ctx.globalAlpha = 1;
		}

		drawPixelGrid();
		ctx.restore();
	}

	/**
	 * A faint lattice once pixels are big enough to count, so it is obvious where
	 * one wall pixel ends and the next begins.
	 */
	function drawPixelGrid() {
		if (!ctx || view.scale < 12) return;

		const topLeft = wallFromScreen(view, 0, 0, width, height);
		const bottomRight = wallFromScreen(view, width, height, width, height);
		const x0 = Math.max(0, Math.floor(topLeft.x));
		const y0 = Math.max(0, Math.floor(topLeft.y));
		const x1 = Math.min(wall.width, Math.ceil(bottomRight.x));
		const y1 = Math.min(wall.height, Math.ceil(bottomRight.y));

		ctx.lineWidth = 1 / view.scale;
		ctx.strokeStyle = 'rgba(255,255,255,0.14)';
		ctx.beginPath();
		for (let x = x0; x <= x1; x++) {
			ctx.moveTo(x, y0);
			ctx.lineTo(x, y1);
		}
		for (let y = y0; y <= y1; y++) {
			ctx.moveTo(x0, y);
			ctx.lineTo(x1, y);
		}
		ctx.stroke();
	}

	/**
	 * Colour of a wall pixel, read back from the rendered canvas.
	 * @param {number} screenX
	 * @param {number} screenY
	 * @returns {string}
	 */
	function sampleColor(screenX, screenY) {
		if (!ctx) return '';
		const data = ctx.getImageData(screenX * dpr, screenY * dpr, 1, 1).data;
		if (data[3] === 0) return 'transparent';
		return (
			'#' +
			[data[0], data[1], data[2]].map((c) => c.toString(16).padStart(2, '0')).join('')
		);
	}

	/**
	 * @param {PointerEvent} event
	 */
	function onPointerDown(event) {
		canvas.setPointerCapture(event.pointerId);
		pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		dragging = true;
		dragMoved = false;
	}

	/**
	 * @param {PointerEvent} event
	 */
	function onPointerMove(event) {
		const rect = canvas.getBoundingClientRect();
		const localX = event.clientX - rect.left;
		const localY = event.clientY - rect.top;

		if (!dragging) {
			updateHover(localX, localY);
			return;
		}

		const previous = pointers.get(event.pointerId);
		pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (!previous) return;

		if (pointers.size >= 2) {
			pinch(rect);
			return;
		}

		const dx = event.clientX - previous.x;
		const dy = event.clientY - previous.y;
		if (Math.abs(dx) > 1 || Math.abs(dy) > 1) dragMoved = true;

		view = clampView(
			{ x: view.x - dx / view.scale, y: view.y - dy / view.scale, scale: view.scale },
			wall,
			width,
			height
		);
	}

	/**
	 * @param {DOMRect} rect
	 */
	function pinch(rect) {
		const [a, b] = [...pointers.values()];
		const distance = Math.hypot(a.x - b.x, a.y - b.y);
		if (pinchDistance) {
			const midX = (a.x + b.x) / 2 - rect.left;
			const midY = (a.y + b.y) / 2 - rect.top;
			view = zoomAt(view, distance / pinchDistance, midX, midY, wall, width, height);
		}
		pinchDistance = distance;
		dragMoved = true;
	}

	/**
	 * @param {PointerEvent} event
	 */
	function onPointerUp(event) {
		pointers.delete(event.pointerId);
		if (pointers.size < 2) pinchDistance = 0;
		if (pointers.size === 0) dragging = false;
	}

	/**
	 * @param {WheelEvent} event
	 */
	function onWheel(event) {
		event.preventDefault();
		const rect = canvas.getBoundingClientRect();
		// Normalise line- and page-mode deltas so a trackpad and a mouse wheel
		// zoom by comparable amounts.
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
		const factor = Math.exp((-event.deltaY * unit) / 400);
		view = zoomAt(
			view,
			factor,
			event.clientX - rect.left,
			event.clientY - rect.top,
			wall,
			width,
			height
		);
	}

	/**
	 * @param {MouseEvent} event
	 */
	function onDoubleClick(event) {
		const rect = canvas.getBoundingClientRect();
		view = zoomAt(
			view,
			event.shiftKey ? 0.5 : 2,
			event.clientX - rect.left,
			event.clientY - rect.top,
			wall,
			width,
			height
		);
	}

	/**
	 * @param {number} localX
	 * @param {number} localY
	 */
	function updateHover(localX, localY) {
		const point = wallFromScreen(view, localX, localY, width, height);
		const x = Math.floor(point.x);
		const y = Math.floor(point.y);

		if (x < 0 || y < 0 || x >= wall.width || y >= wall.height) {
			hover = null;
			return;
		}

		hover = { x, y, color: sampleColor(localX, localY) };
	}

	/**
	 * @param {KeyboardEvent} event
	 */
	function onKeyDown(event) {
		const step = event.shiftKey ? 100 : 10;
		/** @type {Record<string, [number, number]>} */
		const moves = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step]
		};

		if (moves[event.key]) {
			event.preventDefault();
			const [dx, dy] = moves[event.key];
			view = clampView(
				{ x: view.x + dx / view.scale, y: view.y + dy / view.scale, scale: view.scale },
				wall,
				width,
				height
			);
			return;
		}

		if (event.key === '+' || event.key === '=' || event.key === '-') {
			event.preventDefault();
			const factor = event.key === '-' ? 0.5 : 2;
			view = zoomAt(view, factor, width / 2, height / 2, wall, width, height);
		}
	}

	/**
	 * @param {number} nextWidth
	 * @param {number} nextHeight
	 */
	function resize(nextWidth, nextHeight) {
		if (!nextWidth || !nextHeight) return;
		dpr = window.devicePixelRatio || 1;
		width = nextWidth;
		height = nextHeight;
		canvas.width = Math.round(width * dpr);
		canvas.height = Math.round(height * dpr);
		view = clampView(view, wall, width, height);
	}

	onMount(() => {
		ctx = canvas.getContext('2d', { willReadFrequently: true });

		// Size once from layout before observing. ResizeObserver only delivers
		// during the rendering steps, which a hidden document skips entirely — so
		// a tab restored from the background would otherwise come back with a
		// default 300x150 canvas and nothing drawn on it.
		const box = canvas.getBoundingClientRect();
		resize(box.width, box.height);

		const observer = new ResizeObserver(([entry]) => {
			resize(entry.contentRect.width, entry.contentRect.height);
		});
		observer.observe(canvas);

		return () => {
			observer.disconnect();
			if (frame) cancelAnimationFrame(frame);
		};
	});

	/**
	 * Frame the whole wall.
	 * @returns {void}
	 */
	export function reset() {
		view = clampView(
			{ x: wall.width / 2, y: wall.height / 2, scale: fitScale(wall, width, height) },
			wall,
			width,
			height
		);
	}

	/**
	 * Centre on a wall coordinate, optionally changing zoom.
	 * @param {number} x
	 * @param {number} y
	 * @param {number} [scale]
	 * @returns {void}
	 */
	export function goTo(x, y, scale) {
		const min = fitScale(wall, width, height);
		view = clampView(
			{ x, y, scale: Math.min(Math.max(scale ?? view.scale, min), MAX_SCALE) },
			wall,
			width,
			height
		);
	}

	/**
	 * Frame a rectangle of the wall with a little breathing room.
	 * @param {{x:number,y:number,w:number,h:number}} box
	 * @returns {void}
	 */
	export function frameBox(box) {
		const padding = 1.35;
		const scale = Math.min(width / (box.w * padding), height / (box.h * padding));
		goTo(box.x + box.w / 2, box.y + box.h / 2, scale);
	}

	/** @returns {{ width: number, height: number }} */
	export function viewportSize() {
		return { width, height };
	}
</script>

<canvas
	bind:this={canvas}
	class="h-full w-full touch-none select-none outline-none"
	class:cursor-grabbing={dragging}
	class:cursor-grab={!dragging}
	tabindex="0"
	aria-label="Archived wall. Drag to pan, scroll to zoom, arrow keys to move."
	onpointerdown={onPointerDown}
	onpointermove={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={onPointerUp}
	onpointerleave={() => (hover = null)}
	onwheel={onWheel}
	ondblclick={onDoubleClick}
	onkeydown={onKeyDown}
></canvas>
