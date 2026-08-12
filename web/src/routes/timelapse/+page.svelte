<script>
	/**
	 * Mirrored timelapse renders.
	 *
	 * The frames carry a generated caption bar across the top with each frame's
	 * UTC time, which is genuinely useful — so it is shown by default and can be
	 * cropped away when you would rather see only the wall. `bannerHeight` from
	 * the manifest is what makes that exact rather than a guess.
	 *
	 * Zoom is a CSS transform on the video rather than a canvas, because the
	 * browser is already decoding 6000x4260 frames and there is no reason to copy
	 * every one of them through JavaScript to look closer at it.
	 */

	import { onMount } from 'svelte';
	import { formatTs, formatBytes, formatCount } from '$lib/archive.js';
	import { renderCovering, secondsForTime, timeAtSeconds } from '$lib/timelapse.js';

	/** @type {{ data: import('./$types').PageData }} */
	let { data } = $props();

	/** Wall time the archive sent us to, via `?t=`. */
	let arrivedAt = $state('');

	let selectedId = $state(data.renders[0]?.id ?? '');
	const render = $derived(data.renders.find((r) => r.id === selectedId) ?? data.renders[0]);

	/** @type {HTMLVideoElement|undefined} */
	let video = $state();
	/** @type {HTMLDivElement|undefined} */
	let stage = $state();

	let cropBanner = $state(false);
	let speed = $state(1);
	let zoom = $state(1);
	let panX = $state(0);
	let panY = $state(0);
	let dragging = $state(false);
	/** @type {{x:number,y:number}|null} */
	let dragFrom = null;

	/** Fraction of the frame height taken by the generated caption. */
	const bannerFraction = $derived(render ? render.bannerHeight / render.height : 0);

	$effect(() => {
		if (video) video.playbackRate = speed;
	});

	/**
	 * Zoom about the centre, keeping the pan within something sane.
	 * @param {number} next
	 */
	function setZoom(next) {
		zoom = Math.min(Math.max(next, 1), 8);
		if (zoom === 1) {
			panX = 0;
			panY = 0;
		}
	}

	/** @param {WheelEvent} event */
	function onWheel(event) {
		event.preventDefault();
		setZoom(zoom * Math.exp(-event.deltaY / 500));
	}

	/** @param {PointerEvent} event */
	function onPointerDown(event) {
		if (zoom === 1) return;
		dragging = true;
		dragFrom = { x: event.clientX - panX, y: event.clientY - panY };
		/** @type {HTMLElement} */ (event.currentTarget).setPointerCapture(event.pointerId);
	}

	/** @param {PointerEvent} event */
	function onPointerMove(event) {
		if (!dragging || !dragFrom) return;
		panX = event.clientX - dragFrom.x;
		panY = event.clientY - dragFrom.y;
	}

	function onPointerUp() {
		dragging = false;
		dragFrom = null;
	}

	/**
	 * Roughly where in the covered period the playhead sits.
	 * @param {number} seconds
	 * @returns {string}
	 */
	function stampAt(seconds) {
		if (!render) return '';
		return formatTs(timeAtSeconds(render, seconds));
	}

	let currentTime = $state(0);

	onMount(() => {
		// Arriving from a snapshot in the archive: pick the render covering that
		// moment and seek straight to it, so the two views stay in step.
		const wanted = new URLSearchParams(location.search).get('t');
		if (!wanted) return;

		const match = renderCovering(data.renders, wanted);
		if (!match) return;

		selectedId = match.id;
		arrivedAt = wanted;

		const seek = () => {
			if (!video) return;
			video.currentTime = secondsForTime(match, wanted);
		};

		if (video && video.readyState >= 1) seek();
		else video?.addEventListener('loadedmetadata', seek, { once: true });
	});
</script>

<svelte:head>
	<title>Timelapse — The Wall Archive</title>
</svelte:head>

<header
	class="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-zinc-800 px-4 py-2"
>
	<div class="flex items-baseline gap-3">
		<h1 class="text-sm font-semibold tracking-wide text-zinc-100">Timelapse</h1>
		{#if render}
			<span class="text-xs text-zinc-500">
				{formatCount(render.frames)} frames · {formatBytes(render.bytes)}
			</span>
		{/if}
	</div>
	<div class="flex items-center gap-2 text-xs">
		<a
			href="/signals"
			class="rounded border border-zinc-700 px-2 py-1 text-zinc-300 transition hover:border-zinc-500"
		>
			Signals
		</a>
		<a
			href="/"
			class="rounded border border-zinc-700 px-2 py-1 text-zinc-300 transition hover:border-zinc-500"
		>
			← The Wall
		</a>
	</div>
</header>

{#if !render}
	<div class="flex flex-1 items-center justify-center p-8">
		<div class="max-w-md text-center">
			<p class="text-zinc-300">No timelapse mirrored yet.</p>
			<p class="mt-2 text-sm text-zinc-500">
				{#if data.error}
					{data.error}
				{:else}
					Run <code class="text-zinc-400">npm run timelapse</code> in the archiver to mirror it.
				{/if}
			</p>
		</div>
	</div>
{:else}
	<div class="flex min-h-0 flex-1 flex-col lg:flex-row">
		<main class="flex min-h-0 min-w-0 flex-1 flex-col">
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				bind:this={stage}
				class="relative min-h-0 flex-1 overflow-hidden bg-black"
				class:cursor-grab={zoom > 1 && !dragging}
				class:cursor-grabbing={dragging}
				onwheel={onWheel}
				onpointerdown={onPointerDown}
				onpointermove={onPointerMove}
				onpointerup={onPointerUp}
				onpointercancel={onPointerUp}
				role="application"
				aria-label="Timelapse playback"
			>
				<div
					class="absolute inset-0 flex items-center justify-center"
					style:transform={`translate(${panX}px, ${panY}px) scale(${zoom})`}
					style:transition={dragging ? 'none' : 'transform 120ms ease-out'}
				>
					<!-- Cropping hides the caption strip by scaling the frame up by
					     exactly its share of the height and pushing it off the top. -->
					<div class="relative overflow-hidden" style:max-height="100%">
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							bind:this={video}
							bind:currentTime
							src={`/api/timelapse/${render.id}`}
							controls
							preload="metadata"
							playsinline
							class="max-h-full max-w-full object-contain"
							style:margin-top={cropBanner ? `-${bannerFraction * 100}%` : '0'}
							style:clip-path={cropBanner
								? `inset(${bannerFraction * 100}% 0 0 0)`
								: 'none'}
						></video>
					</div>
				</div>
			</div>

			<div
				class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-800 px-4 py-2 text-xs"
			>
				<label class="flex items-center gap-2 text-zinc-400">
					<input type="checkbox" bind:checked={cropBanner} class="accent-amber-400" />
					Crop the caption bar
				</label>

				<div class="flex items-center gap-1">
					<span class="text-zinc-500">Speed</span>
					{#each [0.5, 1, 2, 4] as option (option)}
						<button
							type="button"
							onclick={() => (speed = option)}
							class="rounded border px-1.5 py-0.5 text-[11px] transition"
							class:border-amber-400={speed === option}
							class:text-amber-200={speed === option}
							class:border-zinc-700={speed !== option}
							class:text-zinc-400={speed !== option}
						>
							{option}×
						</button>
					{/each}
				</div>

				<div class="flex items-center gap-1">
					<span class="text-zinc-500">Zoom</span>
					<button
						type="button"
						onclick={() => setZoom(zoom / 2)}
						disabled={zoom <= 1}
						class="rounded border border-zinc-700 px-1.5 py-0.5 text-[11px] text-zinc-400 transition disabled:opacity-30"
					>
						−
					</button>
					<span class="w-10 text-center tabular-nums text-zinc-300">{zoom.toFixed(1)}×</span>
					<button
						type="button"
						onclick={() => setZoom(zoom * 2)}
						disabled={zoom >= 8}
						class="rounded border border-zinc-700 px-1.5 py-0.5 text-[11px] text-zinc-400 transition disabled:opacity-30"
					>
						+
					</button>
				</div>

				<span class="ml-auto tabular-nums text-zinc-400">≈ {stampAt(currentTime)}</span>
			</div>
		</main>

		<aside
			class="flex shrink-0 flex-col gap-3 overflow-y-auto border-t border-zinc-800 p-4 text-sm lg:w-80 lg:border-t-0 lg:border-l"
		>
			{#if data.renders.length > 1}
				<label class="flex flex-col gap-1 text-[11px] text-zinc-500">
					Render
					<select
						bind:value={selectedId}
						class="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200"
					>
						{#each data.renders as option (option.id)}
							<option value={option.id}>{option.title}</option>
						{/each}
					</select>
				</label>
			{/if}

			<div>
				<h2 class="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
					{render.title}
				</h2>
				<p class="mt-1 text-[11px] leading-relaxed text-zinc-500">{render.note}</p>
			</div>

			{#if arrivedAt}
				<p
					class="rounded border border-sky-900/60 bg-sky-950/40 px-2 py-1.5 text-[11px] leading-relaxed text-sky-200/90"
				>
					Seeked to {formatTs(arrivedAt)}, the moment you were looking at in the archive.
					<a
						href={`/?t=${encodeURIComponent(arrivedAt)}`}
						class="underline decoration-dotted underline-offset-2 hover:text-sky-100"
					>
						Back to that snapshot →
					</a>
				</p>
			{/if}

			<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
				<dt class="text-zinc-500">Covers</dt>
				<dd class="text-zinc-200">
					{formatTs(render.coversFrom)}<br />→ {formatTs(render.coversTo)}
				</dd>
				<dt class="text-zinc-500">Frames</dt>
				<dd class="text-zinc-200">
					{formatCount(render.frames)} at {render.fps} fps
				</dd>
				<dt class="text-zinc-500">Cadence</dt>
				<dd class="text-zinc-200">
					~1 frame per {Math.round(
						(new Date(render.coversTo).getTime() - new Date(render.coversFrom).getTime()) /
							render.frames /
							60000
					)} min
				</dd>
				<dt class="text-zinc-500">Frame</dt>
				<dd class="text-zinc-200">
					{render.width} × {render.height}
					<span class="text-zinc-500">({render.bannerHeight}px caption)</span>
				</dd>
				<dt class="text-zinc-500">Size</dt>
				<dd class="text-zinc-200">{formatBytes(render.bytes)}</dd>
				<dt class="text-zinc-500">Mirrored</dt>
				<dd class="text-zinc-200">{formatTs(render.mirroredAt)}</dd>
			</dl>

			<p
				class="rounded border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px] leading-relaxed text-zinc-400"
			>
				Rendered by
				<a
					href={render.pageUrl}
					target="_blank"
					rel="noreferrer"
					class="text-sky-300 underline decoration-dotted underline-offset-2"
				>
					{render.attribution}
				</a>, mirrored here so it survives. It covers a period the Wayback Machine only caught a
				couple of times a day.
			</p>

			<p class="text-[11px] leading-relaxed text-zinc-500">
				This is video, not capture. H.264 smears a canvas of flat colours into hundreds of
				thousands of shades, so these frames are for watching, not for measuring — they are
				deliberately kept out of the snapshot timeline and its diffs.
			</p>
		</aside>
	</div>
{/if}
