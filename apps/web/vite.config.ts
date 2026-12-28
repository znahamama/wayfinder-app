/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { POLICY } from './csp.ts';

/** The development server needs inline scripts for hot reloading, so only a build has the policy. */
function contentSecurityPolicy(): Plugin {
  const content = Object.entries(POLICY)
    .map(([directive, sources]) => `${directive} ${sources}`)
    .join('; ');
  const charset = '<meta charset="UTF-8" />';
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      if (!html.includes(charset))
        throw new Error('index.html has no charset to put the CSP after');
      // Before every script and style, which a policy in a meta tag would otherwise not cover.
      const policy = `<meta http-equiv="Content-Security-Policy" content="${content}" />`;
      return html.replace(charset, `${charset}\n    ${policy}`);
    },
  };
}

// envDir points at the repo root so the single .env is shared. Vite exposes only
// VITE_-prefixed variables to the browser, so server secrets never reach the bundle.
export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  envDir: path.resolve(import.meta.dirname, '../..'),
  build: {
    // Fonts are always separate files: font-src allows 'self' but not data: URLs.
    assetsInlineLimit: (filePath) => (/\.woff2?$/.test(filePath) ? false : undefined),
  },
  test: {
    // IntersectionObserver for jsdom, which has none.
    setupFiles: ['test/setup.ts'],
  },
  server: {
    port: 5173,
    strictPort: true,
    // Same-origin /api in development, so the session cookie needs no CORS.
    // The two under /dev exist on the development server only.
    proxy: {
      '/api': 'http://localhost:3000',
      '/dev/fault': 'http://localhost:3000',
      '/dev/wrong-turn': 'http://localhost:3000',
    },
  },
});
