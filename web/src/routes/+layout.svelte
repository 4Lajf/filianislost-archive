<script>
	import '../app.css';

	let { children } = $props();
</script>

<svelte:head>
	<title>The Wall — Archive</title>
	<meta
		name="description"
		content="An hourly, lossless archive of the filianislost.com wall. Browse any hour at full detail and diff one against another."
	/>
</svelte:head>

<div class="flex h-dvh flex-col overflow-hidden bg-zinc-950">
	{@render children()}
</div>
