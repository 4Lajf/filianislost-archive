<script>
	/**
	 * Comparison controls and results.
	 *
	 * The numbers are split by kind rather than lumped into one "changed" count:
	 * on a wall like this, 5,000 pixels painted onto empty brick and 5,000 pixels
	 * scrubbed off someone's drawing are opposite events, and a single total
	 * hides which one happened.
	 */

	import { formatTs, formatCount, isReduced, pixelScale } from '$lib/archive.js';
	import { fromLocalInput, toLocalInput } from '$lib/bucketing.js';

	/**
	 * @typedef {Object} Props
	 * @property {import('$lib/diff.js').DiffResult|null} diff
	 * @property {boolean} diffing
	 * @property {import('$lib/archive.js').SnapshotEntry} baseline
	 * @property {import('$lib/archive.js').SnapshotEntry} current
	 * @property {Array<{label: string, ts: string|null}>} offsets - Relative baseline
	 *   choices, already resolved to real snapshots; `null` where the archive does
	 *   not reach back that far.
	 * @property {'changes'|'swipe'|'onion'|'before'|'after'} overlayMode
	 * @property {number} overlayAlpha
	 * @property {boolean} dimUnchanged
	 * @property {() => void} onClose
	 * @property {(ts: string) => void} onPickTs
	 * @property {(box: {x:number,y:number,w:number,h:number}) => void} onJumpTo
	 * @property {{width:number,height:number}} wall
	 */

	/** @type {Props} */
	let {
		diff,
		diffing,
		baseline,
		current,
		offsets,
		overlayMode = $bindable(),
		overlayAlpha = $bindable(),
		dimUnchanged = $bindable(),
		onClose,
		onPickTs,
		onJumpTo,
		wall
	} = $props();

	/** Wall pixels per stored pixel; 4 for history recovered from the overview render. */
	const scale = $derived(Math.max(pixelScale(baseline, wall), pixelScale(current, wall)));

	/**
	 * Comparing a reduced snapshot against a full-detail one is not a like-for-like
	 * measurement — the two were recorded at different resolutions, so the
	 * anti-aliasing in the reduced one differs from the crisp original almost
	 * everywhere, for reasons that have nothing to do with anyone painting.
	 */
	const mixedDetail = $derived(isReduced(baseline) !== isReduced(current));
	const bothReduced = $derived(isReduced(baseline) && isReduced(current));

	/** @param {number} n */
	const inUnits = (n) => Math.round(n / (scale * scale));
	const unitLabel = $derived(scale === 1 ? 'px' : 'samples');

	/** @type {Array<{ id: typeof overlayMode, label: string, hint: string }>} */
	const modes = [
		{ id: 'changes', label: 'Changes', hint: 'Highlight what differs' },
		{ id: 'swipe', label: 'Swipe', hint: 'Drag a divider between the two' },
		{ id: 'onion', label: 'Fade', hint: 'Cross-fade one into the other' },
		{ id: 'before', label: 'Before', hint: 'Show the baseline alone' },
		{ id: 'after', label: 'After', hint: 'Show the selected hour alone' }
	];

	const stats = $derived(diff?.stats ?? null);
	const regions = $derived(diff?.regions ?? []);

	const percent = $derived(
		stats && stats.total ? ((stats.changed / stats.total) * 100).toFixed(4) : '0'
	);
</script>

<section class="flex flex-col gap-3 border-t border-zinc-800 pt-3">
	<div class="flex items-center justify-between">
		<h2 class="text-xs font-semibold tracking-wide text-zinc-400 uppercase">Compare</h2>
		<button
			type="button"
			onclick={onClose}
			class="text-[11px] text-zinc-500 transition hover:text-zinc-300"
		>
			Close
		</button>
	</div>

	<!--
		Relative picks rather than a list of every snapshot. "A minute ago" is what
		people actually want, and at minute cadence a full list would be half a
		million options within the year — a chooser that gets worse the longer the
		archive runs is the wrong shape for an archive.
	-->
	<div class="flex flex-col gap-1">
		<span class="text-[11px] text-zinc-500">Compare against</span>
		<div class="flex flex-wrap gap-1">
			{#each offsets as offset (offset.label)}
				<button
					type="button"
					disabled={offset.ts === null}
					onclick={() => offset.ts && onPickTs(offset.ts)}
					class="rounded border px-1.5 py-0.5 text-[11px] transition disabled:opacity-30"
					class:border-sky-500={offset.ts === baseline.ts}
					class:text-sky-300={offset.ts === baseline.ts}
					class:border-zinc-700={offset.ts !== baseline.ts}
					class:text-zinc-400={offset.ts !== baseline.ts}
				>
					{offset.label}
				</button>
			{/each}
		</div>
		<input
			type="datetime-local"
			value={toLocalInput(baseline.ts)}
			onchange={(e) => {
				const iso = fromLocalInput(/** @type {HTMLInputElement} */ (e.currentTarget).value);
				if (iso) onPickTs(iso);
			}}
			class="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-1 text-xs text-zinc-200"
		/>
	</div>

	<p class="text-[11px] leading-relaxed text-zinc-500">
		<span class="text-sky-300">{formatTs(baseline.ts)}</span>
		→
		<span class="text-amber-300">{formatTs(current.ts)}</span>
	</p>

	{#if mixedDetail}
		<p
			class="rounded border border-amber-900/60 bg-amber-950/40 px-2 py-1.5 text-[11px] leading-relaxed text-amber-200/90"
		>
			These two were recorded at different resolutions — one live at full detail, one recovered
			from the site's 1500×1050 overview. Almost every pixel differs because of that, not because
			of anything anyone painted. Treat the numbers below as unusable; the swipe and fade views
			are still worth looking at.
		</p>
	{:else if bothReduced}
		<p class="text-[11px] leading-relaxed text-zinc-500">
			Both recovered at 1500×1050. Counts are in archived samples — one sample covers a 4×4 block
			of wall.
		</p>
	{/if}

	<div class="grid grid-cols-2 gap-1">
		{#each modes as mode (mode.id)}
			<button
				type="button"
				title={mode.hint}
				onclick={() => (overlayMode = mode.id)}
				class="rounded border px-2 py-1 text-[11px] transition"
				class:border-zinc-700={overlayMode !== mode.id}
				class:text-zinc-400={overlayMode !== mode.id}
				class:border-amber-400={overlayMode === mode.id}
				class:text-amber-200={overlayMode === mode.id}
			>
				{mode.label}
			</button>
		{/each}
	</div>

	{#if overlayMode === 'changes'}
		<label class="flex items-center gap-2 text-[11px] text-zinc-400">
			<input type="checkbox" bind:checked={dimUnchanged} class="accent-amber-400" />
			Dim the unchanged wall
		</label>
	{/if}

	{#if overlayMode === 'onion' || overlayMode === 'changes'}
		<label class="flex flex-col gap-1 text-[11px] text-zinc-500">
			{overlayMode === 'onion' ? 'Blend' : 'Highlight strength'}
			<input type="range" min="0" max="1" step="0.01" bind:value={overlayAlpha} />
		</label>
	{/if}

	{#if diffing}
		<p class="text-xs text-zinc-400">Comparing 25 million pixels…</p>
	{:else if stats}
		{#if stats.changed === 0}
			<p class="rounded border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs text-zinc-400">
				Nothing changed between these two hours. Every pixel is identical.
			</p>
		{:else}
			<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs" class:opacity-50={mixedDetail}>
				<dt class="text-zinc-500">Changed</dt>
				<dd class="text-zinc-100">
					{formatCount(inUnits(stats.changed))}
					{unitLabel} ({percent}%)
				</dd>

				<dt class="flex items-center gap-1.5 text-zinc-500">
					<span class="inline-block h-2.5 w-2.5 rounded-sm bg-green-400"></span> Painted
				</dt>
				<dd class="text-zinc-200">{formatCount(inUnits(stats.added))}</dd>

				<dt class="flex items-center gap-1.5 text-zinc-500">
					<span class="inline-block h-2.5 w-2.5 rounded-sm bg-amber-400"></span> Recoloured
				</dt>
				<dd class="text-zinc-200">{formatCount(inUnits(stats.recolored))}</dd>

				<dt class="flex items-center gap-1.5 text-zinc-500">
					<span class="inline-block h-2.5 w-2.5 rounded-sm bg-red-400"></span> Erased
				</dt>
				<dd class="text-zinc-200">{formatCount(inUnits(stats.removed))}</dd>
			</dl>

			{#if stats.bbox}
				<button
					type="button"
					onclick={() => stats.bbox && onJumpTo(stats.bbox)}
					class="self-start rounded border border-zinc-700 px-2 py-1 text-[11px] transition hover:border-zinc-500"
				>
					Zoom to all changes
				</button>
			{/if}

			{#if regions.length}
				<div class="flex flex-col gap-1">
					<h3 class="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
						{regions.length === 200 ? 'Busiest areas' : `${regions.length} changed area${regions.length === 1 ? '' : 's'}`}
					</h3>
					<ul class="flex max-h-64 flex-col gap-0.5 overflow-y-auto pr-1">
						{#each regions as region, i (i)}
							<li>
								<button
									type="button"
									onclick={() => onJumpTo(region)}
									class="flex w-full items-baseline justify-between gap-2 rounded px-2 py-1 text-left text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
								>
									<span class="tabular-nums">
										{region.x + Math.floor(region.w / 2)}, {region.y + Math.floor(region.h / 2)}
									</span>
									<span class="tabular-nums text-zinc-500">
										{formatCount(inUnits(region.count))}
										{unitLabel}
									</span>
								</button>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		{/if}
	{/if}
</section>
