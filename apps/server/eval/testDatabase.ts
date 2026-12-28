// The database of the trip change cases. They write and delete, so this opens the test database and
// nothing else. The planning and closure cases never come here.
import { createDb, type Db } from '../src/db.js';

export interface TestDatabase {
  db: Db;
  url: string;
}
export type Opened = TestDatabase | { missing: string };

const SUFFIX = '_test';
const REFUSED = `Refusing to start: TEST_DATABASE_URL must point to a database with a name that ends in "${SUFFIX}"`;

/** The address, or null when there is none. Throws for any other database. Never quotes the value. */
export function testDatabaseUrl(env: Record<string, string | undefined>): string | null {
  const url = env.TEST_DATABASE_URL;
  if (!url) return null;
  if (!URL.canParse(url) || !new URL(url).pathname.endsWith(SUFFIX)) throw new Error(REFUSED);
  return url;
}

export async function openTestDatabase(env: Record<string, string | undefined>): Promise<Opened> {
  const url = testDatabaseUrl(env);
  if (url === null) return { missing: 'TEST_DATABASE_URL is not set.' };
  const db = createDb(url);
  let name: string | undefined;
  try {
    // The server's own word for it: the parameters of an address can lead somewhere else.
    [{ name } = { name: undefined }] = await db.$queryRaw<{ name: string }[]>`
      SELECT current_database()::text AS name`;
    if (name?.endsWith(SUFFIX)) await db.trip.findFirst({ select: { id: true } });
  } catch {
    await db.$disconnect();
    return { missing: 'It does not answer, or it has no tables yet: npm test creates them.' };
  }
  if (!name?.endsWith(SUFFIX)) {
    await db.$disconnect();
    throw new Error(REFUSED);
  }
  return { db, url };
}

/** In CI there is always a database, so a missing one is a failure there. */
export const isCi = (env: Record<string, string | undefined>) =>
  Boolean(env.CI) && env.CI !== 'false';
