// Loads the single repo-root .env. Only entry points call this; library code takes values as arguments.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from 'dotenv';

/** The monorepo root: the nearest ancestor holding package-lock.json (works from src/ and dist/). */
export function repoRoot(): string {
  let dir = import.meta.dirname;
  while (!existsSync(path.join(dir, 'package-lock.json'))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Could not locate the repository root');
    dir = parent;
  }
  return dir;
}

export function loadRootDotenv(): void {
  config({ path: path.join(repoRoot(), '.env'), quiet: true });
}
