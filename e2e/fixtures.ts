// What every browser test gets: its own session, a guard on the network and on errors in the page,
// and the test database. What a test stored is deleted when it ends.
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { createDb, type Db } from '../apps/server/src/db.js';
import { testDatabase } from './env.js';
import { WEB_ORIGIN } from './ports.js';

export { expect };

declare global {
  interface Window {
    blockedByPolicy: (uri: string) => Promise<void>;
  }
}

/** Behind the session cookie, which holds the id of the session and a signature. */
export async function userOf(context: BrowserContext, db: Db): Promise<string | null> {
  const cookies = await context.cookies(WEB_ORIGIN);
  const id = cookies.find(({ name }) => name === 'wf_sid')?.value.split('.')[0];
  return id ? ((await db.session.findUnique({ where: { id } }))?.userId ?? null) : null;
}

export const test = base.extend<{ leftovers: string[]; user: () => Promise<string> }, { db: Db }>({
  /** As the role of the app, which may read and write rows and nothing else. */
  db: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const db = createDb(testDatabase().TEST_DATABASE_URL);
      await use(db);
      await db.$disconnect();
    },
    { scope: 'worker' },
  ],

  /** Users to delete. Set up before the context, so this ends after the browser is gone. */
  leftovers: async ({ db }, use) => {
    const users: string[] = [];
    await use(users);
    await db.user.deleteMany({ where: { id: { in: users } } });
  },

  context: async ({ leftovers, db, context }, use) => {
    const problems: string[] = [];
    await context.route(
      ({ origin, protocol }) => origin !== WEB_ORIGIN && /^(https?|wss?):$/.test(protocol),
      (route) => {
        problems.push(`request to another host: ${route.request().url()}`);
        return route.abort();
      },
    );
    // The app's own policy stops most hosts before the rule above can see the request.
    await context.exposeFunction('blockedByPolicy', (uri: string) => {
      problems.push(`blocked by the content security policy: ${uri}`);
    });
    await context.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', ({ blockedURI }) => {
        void window.blockedByPolicy(blockedURI);
      });
    });
    context.on('weberror', (error) => problems.push(`error in the page: ${error.error().message}`));
    await use(context);
    const user = await userOf(context, db);
    if (user) leftovers.push(user);
    expect(problems).toEqual([]);
  },

  /** The user of this test. Known once the page has made its first request. */
  user: async ({ context, db }, use) => {
    await use(async () => {
      const id = await userOf(context, db);
      if (!id) throw new Error('the page has no session yet');
      return id;
    });
  },
});

/** The trips of a user with their stops, in order. */
export const tripsOf = (db: Db, userId: string) =>
  db.trip.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    include: { stops: { orderBy: { seq: 'asc' } } },
  });

/** Every POST that would save a trip or change one. */
export function confirmations(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/confirm')) sent.push(request.url());
  });
  return sent;
}
