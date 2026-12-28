// The only values that the browser tests take from .env: the two addresses of the test database.
// The file is parsed here and never loaded into process.env, so no key reaches a test or a server.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

const FILE = path.resolve(import.meta.dirname, '../.env');
const DATABASE = 'wayfinder_test';

type Name = 'TEST_DATABASE_URL' | 'TEST_MIGRATION_DATABASE_URL';

/** CI sets both itself. Refuses any other database, because these tests write and delete. */
export function testDatabase(): Record<Name, string> {
  const file = existsSync(FILE) ? parseEnv(readFileSync(FILE, 'utf8')) : {};
  const read = (name: Name): string => {
    const value = process.env[name] || file[name];
    if (!value) throw new Error(`Missing environment variable: ${name} (see .env.example)`);
    if (!URL.canParse(value) || new URL(value).pathname !== `/${DATABASE}`) {
      throw new Error(`${name} must point to the database ${DATABASE}`);
    }
    return value;
  };
  return {
    TEST_DATABASE_URL: read('TEST_DATABASE_URL'),
    TEST_MIGRATION_DATABASE_URL: read('TEST_MIGRATION_DATABASE_URL'),
  };
}
