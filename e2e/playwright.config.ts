// Browser tests of the key journeys: npm run test:e2e. Real are the browser, the production build of
// the web app, the API and PostgreSQL. The model and the maps are fakes (apps/server/e2e).
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { testDatabase } from './env.js';
import { API_PORT, WEB_ORIGIN } from './ports.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: '.',
  outputDir: '.output/results',
  reporter: [['list'], ['html', { outputFolder: '.output/report', open: 'never' }]],
  fullyParallel: true,
  workers: CI ? 2 : 4,
  forbidOnly: CI,
  // A test that passes only the second time hides a problem.
  retries: 0,
  // A drive sends one position every 3 s, and the model timeout alone takes 10 s.
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: WEB_ORIGIN,
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', testMatch: 'core.spec.ts', use: { ...devices['Desktop Firefox'] } },
    // Not WebKit: the location that Playwright simulates there has a time 1000 times too large (the
    // year 58951), which the server refuses. Checked with 1.66.1 on a page without the app.
  ],
  webServer: [
    {
      name: 'api',
      command: 'npx tsx e2e/index.ts',
      cwd: path.join(ROOT, 'apps/server'),
      env: testDatabase(),
      url: `http://localhost:${API_PORT}/api/v1/health`,
      stdout: 'pipe',
      reuseExistingServer: false,
    },
    {
      name: 'web',
      command:
        'npx vite build -c vite.e2e.config.ts --logLevel warn && ' +
        'npx vite build -c vite.e2e.config.ts --mode map --logLevel warn && ' +
        'npx vite preview -c vite.e2e.config.ts',
      cwd: path.join(ROOT, 'apps/web'),
      url: WEB_ORIGIN,
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
