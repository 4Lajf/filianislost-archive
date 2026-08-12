<script>
	/**
	 * The archive viewer.
	 *
	 * Navigation is by timestamp, not by index into a list: at minute cadence the
	 * archive holds ~525,000 entries a year, and the page only ever loads the
	 * hour it is looking at. {@link ArchiveCursor} does the fetching; the
	 * per-hour rollup that arrives with the page tells it which hours exist.
	 */

	import { onMount, untrack } from 'svelte';
	import WallCanvas from '$lib/components/WallCanvas.svelte';
	import Timeline from '$lib/components/Timeline.svelte';
	import ComparePanel from '$lib/components/ComparePanel.svelte';
	import { ArchiveCursor } from '$lib/cursor.js';
	import { loadSnapshot } from '$lib/snapshots.js';
	import { diffSnapshots } from '$lib/diff.js';
	import { formatTs, formatBytes, formatCount, describeChange, isReduced } from '$lib/archive.js';
	import { renderCovering, frameSpacingMinutes } from '$lib/timelapse.js';
	import { MAX_SCALE, fitScale, viewFromHash, viewToHash } from '$lib/viewport.js';

	/** @type {{ data: import('./$types').PageData }} */
	let { data } = $props();

	const wall = $derived(data.wall);
	const cursor = new ArchiveCursor(data.hours);

	/** @type {WallCanvas|undefined} */
	let canvasComponent = $state();

	/** @type {import('$lib/archive.js').SnapshotEntry|null} */
	let currentEntry = $state(untrack(() => data.latest));
	/** @type {import('$lib/archive.js').SnapshotEntry|null} */
	let baselineEntry = $state(null);
	/** @type {import('$lib/archive.js').SnapshotEntry[]} */
	let hourEntries = $state([]);

	/** @type {'changes'|'swipe'|'onion'|'before'|'after'} */
	let overlayMode = $state('changes');
	let overlayAlpha = $state(0.9);
	let dimUnchanged = $state(true);

	/** @type {ImageBitmap|null} */
	let currentBitmap = $state(null);
	/** @type {ImageBitmap|null} */
	let baselineBitmap = $state(null);
	/** @type {import('$lib/diff.js').DiffResult|null} */
	let diff = $state(null);

	let loading = $state(false);
	let diffing = $state(false);
	/** @type {string|null} */
	let errorMessage = $state(untrack(() => data.error));

	let view = $state(
		untrack(() => ({ x: data.wall.width / 2, y: data.wall.height / 2, scale: 0.1 }))
	);
	/** @type {{x:number,y:number,color:string}|null} */
	let hover = $state(null);

	let playing = $state(false);
	let swipeX = $state(0);
	let hashApplied = false;

	const comparing = $derived(!!baselineEntry && baselineEntry.ts !== currentEntry?.ts);

	/**
	 * A mirrored render covering the selected moment, if there is one.
	 *
	 * For 3–19 June the video holds a frame every few minutes at full canvas
	 * width, where this archive only has a handful of reduced Wayback captures a
	 * day. Rather than unpack 50 GB of lossy frames into the timeline, the
	 * timeline points at the video and seeks it to the matching moment.
	 */
	const coveringRender = $derived(renderCovering(data.renders ?? [], currentEntry?.ts));

	// Each compare mode is a different stack of layers over the same camera.
	const baseBitmap = $derived(
		comparing && (overlayMode === 'before' || overlayMode === 'onion')
			? baselineBitmap
			: currentBitmap
	);

	const activeOverlay = $derived(
		!comparing
			? null
			: overlayMode === 'changes'
				? (diff?.overlay ?? null)
				: overlayMode === 'onion'
					? currentBitmap
					: null
	);

	const swipeBitmap = $derived(comparing && overlayMode === 'swipe' ? baselineBitmap : null);

	const dimBase = $derived(
		comparing && overlayMode === 'changes' && dimUnchanged && diff ? 0.62 : 0
	);

	/**
	 * Baselines offered as offsets from the selected snapshot. Resolved lazily —
	 * the page cannot know which snapshot is "an hour ago" without asking the
	 * cursor, and asking for six of them on every step would be six fetches.
	 *
	 * @type {Array<{label: string, ts: string|null}>}
	 */
	let offsets = $state([]);

	/**
	 * @param {string} ts
	 * @returns {Promise<void>}
	 */
	async function selectTs(ts) {
		loading = true;
		errorMessage = null;
		try {
			const entry = (await cursor.at(ts)) ?? (await cursor.nearest(ts));
			if (!entry) {
				errorMessage = 'No snapshot archived near that time';
				return;
			}
			currentEntry = entry;
			hourEntries = await cursor.entries(entry.ts.slice(0, 13));
		} catch (err) {
			errorMessage = err instanceof Error ? err.message : 'Could not load that hour';
		} finally {
			loading = false;
		}
	}

	/**
	 * @param {1|-1} direction
	 * @returns {Promise<void>}
	 */
	async function step(direction) {
		if (!currentEntry) return;
		const next = await cursor.step(currentEntry.ts, direction);
		if (next) {
			currentEntry = next;
			hourEntries = await cursor.entries(next.ts.slice(0, 13));
		} else if (playing) {
			playing = false;
		}
	}

	/** Recompute the relative baseline choices for the current snapshot. */
	async function refreshOffsets() {
		if (!currentEntry) return;
		const at = new Date(currentEntry.ts).getTime();
		const first = cursor.firstHour ? `${cursor.firstHour}:00:00Z` : null;

		/** @type {Array<{label: string, ts: string|null}>} */
		const next = [];

		const previous = await cursor.step(currentEntry.ts, -1);
		next.push({ label: 'previous', ts: previous?.ts ?? null });

		for (const [label, ms] of /** @type {Array<[string, number]>} */ ([
			['1m', 60_000],
			['1h', 3_600_000],
			['1d', 86_400_000],
			['1w', 604_800_000],
			['1mo', 2_592_000_000]
		])) {
			const target = new Date(at - ms).toISOString();
			if (first && target < first) {
				next.push({ label, ts: null });
				continue;
			}
			const found = await cursor.nearest(target);
			next.push({ label, ts: found && found.ts !== currentEntry.ts ? found.ts : null });
		}

		next.push({ label: 'oldest', ts: first });
		offsets = next;
	}

	/**
	 * Load the pixels for whichever snapshots the current mode needs.
	 * @returns {Promise<void>}
	 */
	async function syncBitmaps() {
		if (!currentEntry) return;

		loading = true;
		try {
			currentBitmap = await loadSnapshot(currentEntry.ts, currentEntry.hash);
			baselineBitmap = baselineEntry
				? await loadSnapshot(baselineEntry.ts, baselineEntry.hash)
				: null;
		} catch (err) {
			errorMessage = err instanceof Error ? err.message : 'Could not load that snapshot';
		} finally {
			loading = false;
		}
	}

	/**
	 * @returns {Promise<void>}
	 */
	async function runDiff() {
		if (!comparing || !currentBitmap || !baselineBitmap) {
			diff = null;
			return;
		}

		diffing = true;
		try {
			diff = await diffSnapshots(baselineBitmap, currentBitmap);
		} catch (err) {
			errorMessage = err instanceof Error ? err.message : 'The comparison failed';
			diff = null;
		} finally {
			diffing = false;
		}
	}

	$effect(() => {
		void [currentEntry, baselineEntry];
		syncBitmaps();
	});

	$effect(() => {
		void [currentEntry];
		refreshOffsets();
	});

	$effect(() => {
		void [currentBitmap, baselineBitmap, comparing];
		runDiff();
	});

	// Keep the URL pointing at what is on screen, so a link restores it.
	$effect(() => {
		if (!hashApplied || typeof window === 'undefined' || !currentEntry) return;
		const params = new URLSearchParams();
		params.set('t', currentEntry.ts);
		if (baselineEntry) params.set('c', baselineEntry.ts);
		history.replaceState(history.state, '', `${location.pathname}?${params}#${viewToHash(view)}`);
	});

	/**
	 * @param {KeyboardEvent} event
	 */
	function onKeyDown(event) {
		const target = /** @type {HTMLElement} */ (event.target);
		if (target.tagName === 'INPUT' || target.tagName === 'SELECT') return;

		// Arrow keys belong to the canvas for panning, so stepping through time
		// gets its own pair of keys.
		if (event.key === ',' || event.key === '[') step(-1);
		else if (event.key === '.' || event.key === ']') step(1);
		else if (event.key === ' ') {
			event.preventDefault();
			playing = !playing;
		} else if (event.key === 'f') canvasComponent?.reset();
		else if (event.key === 'c') toggleCompare();
	}

	async function toggleCompare() {
		if (comparing) {
			baselineEntry = null;
			return;
		}
		if (!currentEntry) return;
		baselineEntry = await cursor.step(currentEntry.ts, -1);
	}

	// Timelapse playback.
	$effect(() => {
		if (!playing) return;
		const timer = setInterval(() => step(1), 700);
		return () => clearInterval(timer);
	});

	onMount(async () => {
		const params = new URLSearchParams(location.search);
		const wanted = params.get('t');
		const baseline = params.get('c');

		if (wanted) await selectTs(wanted);
		else if (data.latest) await selectTs(data.latest.ts);

		if (baseline) baselineEntry = await cursor.nearest(baseline);

		const size = canvasComponent?.viewportSize();
		const parsed = viewFromHash(location.hash, data.wall);
		const fit = fitScale(
			data.wall,
			size?.width || window.innerWidth,
			size?.height || window.innerHeight
		);

		view = parsed
			? { x: parsed.x, y: parsed.y, scale: parsed.scale ?? Math.max(fit, 1) }
			: { x: data.wall.width / 2, y: data.wall.height / 2, scale: fit };

		swipeX = (size?.width || window.innerWidth) / 2;
		hashApplied = true;
	});
</script>

<svelte:window onkeydown={onKeyDown} />

<header
	class="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-zinc-800 px-4 py-2"
>
	<div class="flex items-baseline gap-3">
		<h1 class="text-sm font-semibold tracking-wide text-zinc-100">The Wall — Archive</h1>
		<span class="text-xs text-zinc-500">
			{formatCount(data.count)} snapshots
			{#if data.updated}· updated {formatTs(data.updated)}{/if}
		</span>
	</div>

	<div class="flex items-center gap-2 text-xs">
		<a
			href="/timelapse"
			class="rounded border border-zinc-700 px-2 py-1 text-zinc-300 transition hover:border-zinc-500"
		>
			Timelapse
		</a>
		<a
			href="/signals"
			class="rounded border border-zinc-700 px-2 py-1 text-zinc-300 transition hover:border-zinc-500"
		>
			Signals
		</a>
		<button
			type="button"
			onclick={toggleCompare}
			disabled={data.count < 2}
			class="rounded border border-zinc-700 px-2 py-1 transition hover:border-zinc-500 disabled:opacity-40"
			class:border-sky-500={comparing}
			class:text-sky-300={comparing}
		>
			{comparing ? 'Comparing' : 'Compare'}
		</button>
		<button
			type="button"
			onclick={() => (playing = !playing)}
			disabled={data.count < 2}
			class="rounded border border-zinc-700 px-2 py-1 transition hover:border-zinc-500 disabled:opacity-40"
		>
			{playing ? 'Pause' : 'Play'}
		</button>
		<button
			type="button"
			onclick={() => canvasComponent?.reset()}
			class="rounded border border-zinc-700 px-2 py-1 transition hover:border-zinc-500"
		>
			Fit
		</button>
	</div>
</header>

{#if data.hours.length === 0}
	<div class="flex flex-1 items-center justify-center p-8">
		<div class="max-w-md text-center">
			<p class="text-zinc-300">The archive is empty.</p>
			<p class="mt-2 text-sm text-zinc-500">
				{#if data.error}
					{data.error}
				{:else}
					Nothing has been captured yet. The archiver writes a snapshot every minute; the first
					one will appear here once it runs.
				{/if}
			</p>
		</div>
	</div>
{:else}
	<div class="flex min-h-0 flex-1">
		<main class="relative min-w-0 flex-1">
			<WallCanvas
				bind:this={canvasComponent}
				bitmap={baseBitmap}
				overlay={activeOverlay}
				{overlayAlpha}
				{dimBase}
				clipBitmap={swipeBitmap}
				clipX={overlayMode === 'swipe' && comparing ? swipeX : -1}
				{wall}
				bind:view
				bind:hover
			/>

			{#if comparing && overlayMode === 'onion' && currentEntry}
				<div class="pointer-events-none absolute inset-0 flex items-start justify-center pt-3">
					<span class="rounded bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-300">
						{Math.round(overlayAlpha * 100)}% {formatTs(currentEntry.ts)}
					</span>
				</div>
			{/if}

			{#if overlayMode === 'swipe' && comparing && currentEntry && baselineEntry}
				<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
				<div
					role="separator"
					aria-label="Comparison position"
					class="absolute inset-y-0 z-10 w-1 cursor-ew-resize bg-sky-400/80"
					style:left={`${swipeX}px`}
					onpointerdown={(e) => {
						const el = /** @type {HTMLElement} */ (e.currentTarget);
						el.setPointerCapture(e.pointerId);
					}}
					onpointermove={(e) => {
						if (!(/** @type {HTMLElement} */ (e.currentTarget).hasPointerCapture(e.pointerId)))
							return;
						const parent = /** @type {HTMLElement} */ (e.currentTarget).parentElement;
						if (parent) swipeX = e.clientX - parent.getBoundingClientRect().left;
					}}
				>
					<div
						class="absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-sky-400 text-xs font-bold text-zinc-950"
					>
						↔
					</div>
				</div>
				<div class="pointer-events-none absolute inset-x-0 top-3 flex justify-between px-4">
					<span class="rounded bg-zinc-900/80 px-2 py-1 text-[11px] text-sky-300">
						{formatTs(baselineEntry.ts)}
					</span>
					<span class="rounded bg-zinc-900/80 px-2 py-1 text-[11px] text-amber-300">
						{formatTs(currentEntry.ts)}
					</span>
				</div>
			{/if}

			{#if loading || diffing}
				<div class="pointer-events-none absolute inset-x-0 top-3 flex justify-center" role="status">
					<span class="rounded bg-zinc-900/90 px-3 py-1 text-xs text-zinc-300">
						{diffing ? 'Comparing…' : 'Loading snapshot…'}
					</span>
				</div>
			{/if}

			{#if errorMessage}
				<div class="absolute inset-x-0 top-3 flex justify-center px-4">
					<p class="rounded bg-red-950/90 px-3 py-1 text-xs text-red-200">{errorMessage}</p>
				</div>
			{/if}

			<div
				class="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded bg-zinc-900/85 px-3 py-1.5 text-[11px] tabular-nums text-zinc-300"
			>
				{#if hover}
					<span>{hover.x}, {hover.y}</span>
					<span class="flex items-center gap-1.5">
						<span
							class="inline-block h-3 w-3 rounded-sm border border-zinc-600"
							style:background-color={hover.color === 'transparent' ? 'transparent' : hover.color}
						></span>
						{hover.color}
					</span>
				{:else}
					<span class="text-zinc-500">move over the wall</span>
				{/if}
				<span class="text-zinc-500">·</span>
				<span>
					{view.scale >= 1 ? `${view.scale.toFixed(1)}×` : `${(view.scale * 100).toFixed(0)}%`}
				</span>
			</div>
		</main>

		<aside
			class="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l border-zinc-800 p-4 text-sm"
		>
			<Timeline
				hours={data.hours}
				current={currentEntry}
				{hourEntries}
				compareTs={baselineEntry?.ts ?? null}
				{playing}
				{loading}
				total={data.count}
				{wall}
				onPick={selectTs}
			/>

			<div class="flex gap-2">
				<button
					type="button"
					onclick={() => step(-1)}
					class="flex-1 rounded border border-zinc-700 py-1 text-xs transition hover:border-zinc-500"
				>
					← Previous
				</button>
				<button
					type="button"
					onclick={() => step(1)}
					class="flex-1 rounded border border-zinc-700 py-1 text-xs transition hover:border-zinc-500"
				>
					Next →
				</button>
			</div>

			{#if comparing && baselineEntry && currentEntry}
				<ComparePanel
					{diff}
					{diffing}
					baseline={baselineEntry}
					current={currentEntry}
					{offsets}
					{wall}
					bind:overlayMode
					bind:overlayAlpha
					bind:dimUnchanged
					onClose={() => (baselineEntry = null)}
					onPickTs={async (ts) => (baselineEntry = await cursor.nearest(ts))}
					onJumpTo={(box) => canvasComponent?.frameBox(box)}
				/>
			{:else if currentEntry}
				<section class="flex flex-col gap-2 border-t border-zinc-800 pt-3">
					<h2 class="text-xs font-semibold tracking-wide text-zinc-400 uppercase">Snapshot</h2>
					<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
						<dt class="text-zinc-500">Captured</dt>
						<dd class="text-zinc-200">{formatTs(currentEntry.ts)}</dd>
						<dt class="text-zinc-500">Change</dt>
						<dd class="text-zinc-200">{describeChange(currentEntry, wall)}</dd>
						<dt class="text-zinc-500">Detail</dt>
						<dd class="text-zinc-200">
							{#if isReduced(currentEntry)}
								{currentEntry.sourceWidth} × {currentEntry.sourceHeight}
							{:else}
								{wall.width} × {wall.height} (full)
							{/if}
						</dd>
						<dt class="text-zinc-500">Size</dt>
						<dd class="text-zinc-200">
							{formatBytes(currentEntry.bytes)}{currentEntry.dedup ? ' (shared)' : ''}
						</dd>
						<dt class="text-zinc-500">Colours</dt>
						<dd class="text-zinc-200">{formatCount(currentEntry.colors)}</dd>
					</dl>

					{#if isReduced(currentEntry)}
						<p
							class="rounded border border-indigo-900/60 bg-indigo-950/40 px-2 py-1.5 text-[11px] leading-relaxed text-indigo-200/90"
						>
							Recovered from the Wayback Machine, not captured live. The site only ever
							published a {currentEntry.sourceWidth}×{currentEntry.sourceHeight} overview of the
							wall, so each pixel here is a 4×4 block averaged down before it was archived —
							zooming in will not reveal individual placements.
							{#if currentEntry.sourceUrl}
								<a
									href={currentEntry.sourceUrl}
									target="_blank"
									rel="noreferrer"
									class="underline decoration-dotted underline-offset-2 hover:text-indigo-100"
								>
									View the original capture.
								</a>
							{/if}
						</p>
					{/if}

					{#if coveringRender}
						<a
							href={`/timelapse?t=${encodeURIComponent(currentEntry.ts)}`}
							class="rounded border border-sky-900/60 bg-sky-950/40 px-2 py-1.5 text-[11px] leading-relaxed text-sky-200/90 transition hover:border-sky-700"
						>
							The phase 1 timelapse covers this moment at full canvas width, roughly every
							{Math.round(frameSpacingMinutes(coveringRender))} minutes —
							<span class="underline decoration-dotted underline-offset-2">watch from here →</span>
						</a>
					{/if}

					{#if currentEntry.bbox}
						<button
							type="button"
							onclick={() => canvasComponent?.frameBox(/** @type {any} */ (currentEntry.bbox))}
							class="mt-1 self-start rounded border border-zinc-700 px-2 py-1 text-[11px] transition hover:border-zinc-500"
						>
							Zoom to what changed
						</button>
					{/if}

					<p class="mt-2 text-[11px] leading-relaxed text-zinc-500">
						Drag to pan, scroll to zoom (up to {MAX_SCALE}×, the same depth as the live wall).
						<span class="text-zinc-400">,</span> and <span class="text-zinc-400">.</span> step
						through time, <span class="text-zinc-400">c</span> compares with the previous
						snapshot, <span class="text-zinc-400">space</span> plays.
					</p>
				</section>
			{/if}
		</aside>
	</div>
{/if}
