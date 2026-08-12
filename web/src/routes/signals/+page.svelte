<script>
	/**
	 * The archived Signal Archive — the sightings people submitted to the site.
	 *
	 * Media is served from our own copy rather than hotlinked, which is the whole
	 * point of archiving it: the record survives the source going away.
	 */

	import { formatTs, formatBytes, formatCount } from '$lib/archive.js';
	import { signalMediaUrl, externalUrl } from '$lib/signals.js';

	/** @type {{ data: import('./$types').PageData }} */
	let { data } = $props();

	/** @type {'newest'|'oldest'|'id'} */
	let order = $state('newest');
	let query = $state('');

	const filtered = $derived.by(() => {
		const needle = query.trim().toLowerCase();
		const list = data.signals.filter(
			(s) =>
				!needle ||
				s.name.toLowerCase().includes(needle) ||
				s.location.toLowerCase().includes(needle) ||
				String(s.numId).includes(needle)
		);

		const sorted = [...list];
		if (order === 'newest') sorted.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
		else if (order === 'oldest') sorted.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
		else sorted.sort((a, b) => a.numId - b.numId);
		return sorted;
	});

	const highlightsOnly = $derived(
		data.signals.filter((s) => s.sources.length === 1 && s.sources[0] === 'highlights').length
	);
	const totalBytes = $derived(
		data.signals.reduce((sum, s) => sum + (s.media?.bytes ?? 0), 0)
	);
</script>

<svelte:head>
	<title>Signal Archive — The Wall Archive</title>
</svelte:head>

<header
	class="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-zinc-800 px-4 py-2"
>
	<div class="flex items-baseline gap-3">
		<h1 class="text-sm font-semibold tracking-wide text-zinc-100">Signal Archive</h1>
		<span class="text-xs text-zinc-500">
			{formatCount(data.signals.length)} signals · {formatBytes(totalBytes)}
			{#if data.updated && data.signals.length}
				· captured {formatTs(data.updated)}
			{/if}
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
			href="/"
			class="rounded border border-zinc-700 px-2 py-1 text-zinc-300 transition hover:border-zinc-500"
		>
			← The Wall
		</a>
	</div>
</header>

<div class="min-h-0 flex-1 overflow-y-auto">
	{#if data.signals.length === 0}
		<div class="flex h-full items-center justify-center p-8">
			<div class="max-w-md text-center">
				<p class="text-zinc-300">No signals archived yet.</p>
				<p class="mt-2 text-sm text-zinc-500">
					{#if data.error}
						{data.error}
					{:else}
						Run <code class="text-zinc-400">npm run signals</code> in the archiver to capture them.
					{/if}
				</p>
			</div>
		</div>
	{:else}
		<div class="mx-auto max-w-6xl p-4">
			{#if data.stats}
				<dl class="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-xs">
					<div>
						<dt class="text-zinc-500">Painters</dt>
						<dd class="text-lg text-zinc-100">{formatCount(data.stats.users)}</dd>
					</div>
					<div>
						<dt class="text-zinc-500">Signals submitted</dt>
						<dd class="text-lg text-zinc-100">{formatCount(data.stats.signals)}</dd>
					</div>
					<div>
						<dt class="text-zinc-500">Approved &amp; published</dt>
						<dd class="text-lg text-zinc-100">{formatCount(data.stats.approved)}</dd>
					</div>
					<div>
						<dt class="text-zinc-500">Archived here</dt>
						<dd class="text-lg text-amber-300">{formatCount(data.signals.length)}</dd>
					</div>
				</dl>

				{#if highlightsOnly > 0}
					<p
						class="mb-4 rounded border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px] leading-relaxed text-zinc-400"
					>
						{highlightsOnly} of these appear only in the site's <em>highlights</em> list and cannot be
						reached by paging its feed at all — that feed runs out after 31. Both endpoints have to be
						read to see everything the site publishes.
					</p>
				{/if}
			{/if}

			<div class="mb-4 flex flex-wrap items-center gap-2">
				<input
					type="search"
					placeholder="Search name, location or #id…"
					bind:value={query}
					class="min-w-52 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-zinc-200"
				/>
				<div class="flex gap-1">
					{#each /** @type {const} */ (['newest', 'oldest', 'id']) as option (option)}
						<button
							type="button"
							onclick={() => (order = option)}
							class="rounded border px-2 py-1 text-[11px] transition"
							class:border-amber-400={order === option}
							class:text-amber-200={order === option}
							class:border-zinc-700={order !== option}
							class:text-zinc-400={order !== option}
						>
							{option === 'id' ? 'by #' : option}
						</button>
					{/each}
				</div>
				<span class="text-[11px] text-zinc-500">{filtered.length} shown</span>
			</div>

			<ul class="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
				{#each filtered as signal (signal.numId)}
					{@const link = externalUrl(signal)}
					<li
						class="flex flex-col overflow-hidden rounded border border-zinc-800 bg-zinc-900/40 transition hover:border-zinc-700"
						class:opacity-60={signal.missing}
					>
						<div class="relative aspect-4/3 bg-zinc-950">
							{#if signal.media}
								<img
									src={signalMediaUrl(signal)}
									alt={signal.name || `Signal #${signal.numId}`}
									loading="lazy"
									decoding="async"
									class="h-full w-full object-contain"
								/>
							{:else if link}
								<a
									href={link}
									target="_blank"
									rel="noreferrer"
									class="flex h-full w-full items-center justify-center text-xs text-sky-300 underline decoration-dotted"
								>
									{signal.external?.kind} clip ↗
								</a>
							{:else}
								<div class="flex h-full w-full items-center justify-center text-xs text-zinc-600">
									no media archived
								</div>
							{/if}

							{#if signal.sources.includes('highlights')}
								<span
									class="absolute top-1.5 right-1.5 rounded bg-zinc-950/80 px-1.5 py-0.5 text-[10px] text-amber-300"
								>
									highlighted
								</span>
							{/if}
						</div>

						<div class="flex flex-1 flex-col gap-1 p-3">
							<p class="text-xs leading-snug font-medium text-zinc-100">
								{signal.name || `Signal #${signal.numId}`}
							</p>
							<p class="text-[11px] text-zinc-400">{signal.location || 'unknown location'}</p>
							<p class="mt-auto pt-1 text-[11px] text-zinc-500">
								#{signal.numId} · {formatTs(signal.submittedAt).replace(', ', ' ')}
								{#if signal.media}· {formatBytes(signal.media.bytes)}{/if}
							</p>
							{#if signal.missing}
								<p class="text-[11px] text-red-300/80">
									No longer listed by the site — kept here.
								</p>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
