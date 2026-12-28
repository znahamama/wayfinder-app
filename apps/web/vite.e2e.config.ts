// The production build for the browser tests (e2e/), next to the API of apps/server/e2e. It reads no
// .env and has no VITE_ value, so there is no Google key and no map. With `--mode map` it is built once
// more with a word in the place of a key, for the tests that bring a map of their own (fakeGoogle.ts).
import path from 'node:path';
import { defineConfig, mergeConfig } from 'vite';
import { API_PORT, WEB_PORT } from '../../e2e/ports.ts';
import normal from './vite.config.ts';

for (const name of Object.keys(process.env)) {
  if (name.startsWith('VITE_')) delete process.env[name];
}

export default defineConfig(({ mode }) =>
  mergeConfig(normal, {
    envDir: false,
    ...(mode === 'map' && {
      define: { 'import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY': JSON.stringify('not-a-key') },
    }),
    build: {
      // Not dist/, which belongs to `npm run build`.
      outDir: path.resolve(
        import.meta.dirname,
        `../../node_modules/.cache/wayfinder-e2e${mode === 'map' ? '-map' : ''}`,
      ),
      emptyOutDir: true,
    },
    preview: {
      port: WEB_PORT,
      strictPort: true,
      proxy: { '/api': `http://localhost:${API_PORT}` },
    },
  }),
);
