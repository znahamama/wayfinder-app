import type { Db } from '../apps/server/src/db.js';
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test, tripsOf } from './fixtures.js';
import { MALL, chooseStart, plan, review } from './steps.js';

/** The number of rows of one user in every table that holds any. */
async function rowsOf(db: Db, userId: string): Promise<Record<string, number>> {
  const owned = await db.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY 1`;
  const rows: Record<string, number> = {
    users: await db.user.count({ where: { id: userId } }),
    stops: await db.stop.count({ where: { trip: { userId } } }),
  };
  for (const { name } of owned) {
    const [found] = await db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${name}" WHERE user_id = $1::uuid`,
      userId,
    );
    rows[name] = found?.n ?? -1;
  }
  return rows;
}

test('deletes one trip, then all data of this user and of nobody else', async ({
  page,
  db,
  user,
  leftovers,
}) => {
  const now = new Date();
  const other = await db.user.create({
    data: {
      sessions: { create: { expiresAt: new Date(now.getTime() + 3_600_000) } },
      trips: {
        create: {
          originLabel: 'Somewhere',
          timezone: 'America/St_Johns',
          confirmedAt: now,
          stops: {
            create: {
              seq: 0,
              kind: 'destination',
              providerPlaceId: 'ChIJfake_mall',
              userLabel: 'mall',
            },
          },
        },
      },
    },
  });
  leftovers.push(other.id);
  const theirs = await rowsOf(db, other.id);

  // Two trips: one with a gas stop, one made by hand without a stop.
  await plan(page, REQUESTS.gas);
  await review(page);
  await page.getByRole('button', { name: 'Save for later' }).click();
  await expect(page.getByRole('button', { name: 'Start trip' })).toBeVisible();
  await page.reload();
  await chooseStart(page);
  await page.getByRole('button', { name: 'Pick stops yourself' }).click();
  await page.getByRole('combobox', { name: 'Search for a destination' }).fill('dory');
  await page.getByRole('option', { name: 'Dory Mall' }).click();
  await page.getByRole('button', { name: 'Confirm trip' }).click();
  await expect(page.getByText('Trip saved.')).toBeVisible();
  const me = await user();
  expect(await tripsOf(db, me)).toHaveLength(2);

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('button', { name: MALL })).toBeVisible();
  await page.getByRole('button', { name: 'Dory Mall' }).click();
  await page.getByRole('button', { name: 'Delete trip' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete this trip?' });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: MALL })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dory Mall' })).toBeHidden();
  const kept = await tripsOf(db, me);
  expect(kept).toHaveLength(1);
  expect(kept[0]?.stops.map(({ kind }) => kind)).toEqual(['stop', 'destination']);

  // With a saved preference, every table holds something of this user.
  await page.getByRole('button', { name: 'Back to planning' }).click();
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  const fuel = page.locator('form').filter({ hasText: 'Fuel type' });
  await fuel.getByRole('combobox').selectOption('Diesel');
  await fuel.getByRole('button', { name: 'Save' }).click();
  await expect(fuel).toContainText('Saved: Diesel, preferred');
  await page.getByRole('button', { name: 'Back to planning' }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const before = await rowsOf(db, me);
  expect(Object.keys(before)).toContain('sessions');
  for (const [table, count] of Object.entries(before)) expect(count, table).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Delete all my data' }).click();
  await page
    .getByRole('dialog', { name: 'Delete all my data?' })
    .getByRole('button', { name: 'Delete' })
    .click();
  // The page starts again, without a start and as somebody else.
  await expect(page.getByRole('heading', { name: 'Where to?' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Search for a starting place' })).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Start' })).toHaveCount(0);
  for (const [table, count] of Object.entries(await rowsOf(db, me))) expect(count, table).toBe(0);
  expect(await rowsOf(db, other.id)).toEqual(theirs);

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('No saved trips.')).toBeVisible();
  expect(await user()).not.toBe(me);
});
