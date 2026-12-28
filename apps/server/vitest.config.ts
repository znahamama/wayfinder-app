import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'vitest/config';

// Load the repo-root .env (if present) before workers fork, so they inherit TEST_* variables.
loadDotenv({ path: path.resolve(import.meta.dirname, '../../.env'), quiet: true });

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/globalSetup.ts'],
    // Tests share one database; run files one at a time.
    fileParallelism: false,
    env: { NODE_ENV: 'test' },
    testTimeout: 15_000,
  },
});
