import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// One .env at the repo root serves both the archiver and the viewer; they
	// share the same Pixeldrain credentials and archive path, and keeping two
	// copies in sync is a bug waiting to happen. In production the values come
	// from the container environment instead.
	envDir: '..',
	plugins: [tailwindcss(), sveltekit()]
});
