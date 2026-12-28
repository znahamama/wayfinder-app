// Migrates the TEST database as the owner role before any test runs, with the script that every
// other database gets.
import { execFileSync } from 'node:child_process';

export default function setup(): void {
  const url = process.env.TEST_MIGRATION_DATABASE_URL;
  if (!url || !process.env.TEST_DATABASE_URL) {
    throw new Error(
      'Missing or invalid environment variables: TEST_DATABASE_URL, TEST_MIGRATION_DATABASE_URL (see .env.example)',
    );
  }
  execFileSync('npm', ['run', 'db:migrate'], {
    stdio: 'ignore',
    env: { ...process.env, MIGRATION_DATABASE_URL: url },
  });
}
