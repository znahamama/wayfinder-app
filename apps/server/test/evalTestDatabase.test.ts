// The trip change cases write and delete. They may only ever reach the test database.
import { describe, expect, it } from 'vitest';
import { isCi, openTestDatabase, testDatabaseUrl } from '../eval/testDatabase.js';

const at = (rest: string) => ({
  TEST_DATABASE_URL: `postgresql://app:pw-secret@localhost:5432${rest}`,
});

describe('the database of the trip change cases', () => {
  it.each(['/wayfinder', '/wayfinder_test_old', '/wayfinder?x=_test', '/', '', '/_test/prod'])(
    'refuses to start with "%s", and does not say the address',
    async (rest) => {
      const refused = await openTestDatabase(at(rest)).catch((err: unknown) => String(err));
      expect(refused).toMatch(/^Error: Refusing to start: TEST_DATABASE_URL/);
      expect(refused).not.toContain('pw-secret');
    },
  );

  it('refuses what is no address', () => {
    expect(() => testDatabaseUrl({ TEST_DATABASE_URL: 'wayfinder_test' })).toThrow(/Refusing/);
  });

  it('takes no other variable in its place', async () => {
    const env = { DATABASE_URL: at('/wayfinder_test').TEST_DATABASE_URL };
    expect(await openTestDatabase(env)).toEqual({ missing: 'TEST_DATABASE_URL is not set.' });
    expect(testDatabaseUrl({ TEST_DATABASE_URL: '' })).toBeNull();
  });

  it('is missing when nothing answers', async () => {
    const env = { TEST_DATABASE_URL: 'postgresql://app:pw-secret@127.0.0.1:1/wayfinder_test' };
    const opened = await openTestDatabase(env);
    expect(opened).toHaveProperty('missing');
    expect(JSON.stringify(opened)).not.toContain('pw-secret');
  });

  it('opens the test database', async () => {
    const opened = await openTestDatabase(process.env);
    if (!('db' in opened)) throw new Error(opened.missing);
    await opened.db.$disconnect();
  });
});

it('knows CI, where a missing database is a failure', () => {
  expect([{ CI: 'true' }, { CI: '1' }, { CI: 'false' }, { CI: '' }, {}].map(isCi)).toEqual([
    ...[true, true],
    ...[false, false, false],
  ]);
});
