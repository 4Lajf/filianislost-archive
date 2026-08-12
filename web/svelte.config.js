import adapter from '@sveltejs/adapter-node';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter: adapter(),
		// The archiver and the viewer share one .env at the repo root. SvelteKit
		// resolves `$env/*` against its own env directory, separately from Vite's,
		// so both have to be pointed at it.
		env: { dir: '..' }
	}
};

export default config;
