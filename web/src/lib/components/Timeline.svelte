<script>
	/**
	 * Snapshot navigation, in two tiers, over an archive too large to hold.
	 *
	 * The overview is drawn entirely from the per-hour rollup — no entries — so
	 * it costs the same whether the archive holds a day or a decade. It buckets
	 * into ~90 bars whatever the span, stepping hour → day → week → month.
	 *
	 * The detail strip shows the snapshots inside the current hour, which is the
	 * only slice of entries actually loaded. At minute cadence that is at most
	 * 60 controls; per-snapshot controls across the whole archive would be half a
	 * million of them.
	 */

	import { describeChange, formatTs, isReduced } from '$lib/archive.js';
	import {
		bucketHours,
		bucketLabel,
		chooseBucket,
		fromLocalInput,
		toLocalInput
	} from '$lib/bucketing.js';

	/**
	 * @typedef {Object} Props
	 * @property {import('$lib/archive.js').HourSummary[]} hours - Ascending.
	 * @property {import('$lib/archive.js').SnapshotEntry|null} current
	 * @property {import('$lib/archive.js').SnapshotEntry[]} hourEntries - The loaded hour.
	 * @property {string|null} [compareTs]
	 * @property {boolean} [playing]
	 * @property {boolean} [loading]
	 * @property {number} total
	 * @property {{width:number}} [wall]
	 * @property {(ts: string) => void} onPick - Jump to (or near) a timestamp.
	 */

	/** @type {Props} */
	let {
		hours,
		current,
		hourEntries,
		compareTs = null,
		playing = false,
		loading = false,
		total,
		wall = { width: 6000 },
		onPick
	} = $props();

	const span = $derived(
		hours.length < 2
			? 0
			: new Date(`${hours[hours.length - 1].h}:00:00Z`).getTime() -
				new Date(`${hours[0].h}:00:00Z`).getTime()
	);

	const size = $derived(chooseBucket(span));
	const buckets = $derived(bucketHours(hours, size));

	const activeKey = $derived(
		current ? buckets.find((b) => b.key === bucketKeyOf(current.ts))?.key : undefined
	);

	/**
	 * @param {string} ts
	 * @returns {string}
	 */
	function bucketKeyOf(ts) {
		// Mirrors bucketKey without importing it twice for one call.
		if (size.unit === 'hour') return ts.slice(0, 13);
		if (size.unit === 'day') return ts.slice(0, 10);
		if (size.unit === 'month') return ts.slice(0, 7);
		const date = new Date(ts);
		date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
		return date.toISOString().slice(0, 10);
	}

	const peakBucket = $derived(Math.max(1, ...buckets.map((b) => b.changed)));
	const peakDetail = $derived(Math.max(1, ...hourEntries.map((s) => s.changed ?? 0)));

	/**
	 * Activity spans orders of magnitude — a few pixels one minute, a whole mural
	 * over an hour. Log scaling keeps small edits visible instead of flattening
	 * them against the busiest moment in the archive.
	 *
	 * @param {number} value
	 * @param {number} peak
	 * @returns {number} 0..1
	 */
	function intensity(value, peak) {
		if (!value) return 0;
		return Math.log10(1 + value) / Math.log10(1 + peak);
	}

	/**
	 * @param {number} heat
	 * @param {boolean} reduced
	 * @returns {string}
	 */
	function shade(heat, reduced) {
		if (heat === 0) return 'rgb(63 63 70)';
		const hue = reduced ? 'rgb(129 140 248)' : 'rgb(251 191 36)';
		return `color-mix(in oklab, ${hue} ${20 + heat * 80}%, rgb(63 63 70))`;
	}

	/** @param {string} value */
	function jumpToDate(value) {
		const iso = fromLocalInput(value);
		if (iso) onPick(iso);
	}
</script>

<div class="flex flex-col gap-2">
	<div class="flex items-baseline justify-between gap-4 text-sm">
		<div class="flex items-baseline gap-3">
			<span class="font-medium text-zinc-100">{current ? formatTs(current.ts) : '—'}</span>
			{#if current}
				<span class="text-xs text-zinc-400">{describeChange(current, wall)}</span>
			{/if}
		</div>
		<span class="text-xs tabular-nums text-zinc-500">
			{total.toLocaleString('en-GB')} total
		</span>
	</div>

	<!-- Overview: drawn from the rollup alone, so its cost never grows. -->
	<div class="flex flex-col gap-1">
		<div class="flex items-baseline justify-between text-[11px] text-zinc-500">
			<span>whole archive · 1 bar per {size.unit}</span>
			<span>{buckets.length} {size.unit}s</span>
		</div>
		<div class="flex h-10 items-end gap-px" role="group" aria-label="Archive overview">
			{#each buckets as bucket (bucket.key)}
				{@const heat = intensity(bucket.changed, peakBucket)}
				<button
					type="button"
					title={`${bucketLabel(bucket, size)} — ${bucket.count} snapshot${bucket.count === 1 ? '' : 's'}`}
					aria-label={bucketLabel(bucket, size)}
					aria-current={bucket.key === activeKey}
					onclick={() => onPick(bucket.start)}
					class="min-w-px flex-1 rounded-t transition-[height,background-color] duration-150 hover:brightness-150"
					class:ring-1={bucket.key === activeKey}
					class:ring-amber-300={bucket.key === activeKey}
					style:height={`${Math.max(10, heat * 100)}%`}
					style:background-color={shade(heat, bucket.reduced)}
				></button>
			{/each}
		</div>
		<div class="flex justify-between text-[11px] text-zinc-500">
			<span>{hours[0] ? formatTs(`${hours[0].h}:00:00Z`).slice(0, 11) : ''}</span>
			<span>
				{hours.at(-1) ? formatTs(`${/** @type {any} */ (hours.at(-1)).h}:00:00Z`).slice(0, 11) : ''}
			</span>
		</div>
	</div>

	<!-- Detail: the loaded hour, the only entries the page actually holds. -->
	{#if hourEntries.length > 1 && current}
		<div class="flex flex-col gap-1 border-t border-zinc-800 pt-2">
			<div class="flex items-baseline justify-between text-[11px] text-zinc-500">
				<span class="text-zinc-400">{formatTs(`${current.ts.slice(0, 13)}:00:00Z`)}</span>
				<span>{hourEntries.length} in this hour</span>
			</div>
			<div class="flex h-8 items-end gap-px" role="group" aria-label="Snapshots in this hour">
				{#each hourEntries as entry (entry.ts)}
					{@const heat = intensity(entry.changed ?? 0, peakDetail)}
					<button
						type="button"
						title={`${formatTs(entry.ts)} — ${describeChange(entry, wall)}${isReduced(entry) ? ' (recovered)' : ''}`}
						aria-label={formatTs(entry.ts)}
						aria-current={entry.ts === current.ts}
						onclick={() => onPick(entry.ts)}
						class="min-w-[3px] flex-1 rounded-t transition-[height,background-color] duration-150 hover:brightness-150"
						class:ring-1={entry.ts === current.ts || entry.ts === compareTs}
						class:ring-amber-300={entry.ts === current.ts}
						class:ring-sky-400={entry.ts === compareTs && entry.ts !== current.ts}
						style:height={`${Math.max(14, heat * 100)}%`}
						style:background-color={shade(heat, isReduced(entry))}
					></button>
				{/each}
			</div>
		</div>
	{/if}

	<div class="flex items-center gap-2">
		<label class="flex flex-1 items-center gap-2 text-[11px] text-zinc-500">
			Jump to
			<input
				type="datetime-local"
				value={current ? toLocalInput(current.ts) : ''}
				min={hours[0] ? toLocalInput(`${hours[0].h}:00:00Z`) : undefined}
				max={hours.at(-1)
					? toLocalInput(`${/** @type {any} */ (hours.at(-1)).h}:59:00Z`)
					: undefined}
				onchange={(e) => jumpToDate(/** @type {HTMLInputElement} */ (e.currentTarget).value)}
				class="flex-1 rounded border border-zinc-700 bg-zinc-900 px-1.5 py-1 text-xs text-zinc-200"
			/>
		</label>
		{#if loading}
			<span class="text-[11px] text-zinc-500">loading…</span>
		{:else if playing}
			<span class="text-[11px] text-amber-400">playing…</span>
		{/if}
	</div>

	{#if hours.some((h) => h.r)}
		<div class="flex items-center gap-3 text-[11px] text-zinc-500">
			<span class="flex items-center gap-1.5">
				<span class="inline-block h-2 w-2 rounded-sm bg-amber-400"></span> captured live
			</span>
			<span class="flex items-center gap-1.5">
				<span class="inline-block h-2 w-2 rounded-sm bg-indigo-400/70"></span> recovered, reduced
			</span>
		</div>
	{/if}
</div>
