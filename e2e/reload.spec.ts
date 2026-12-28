import { positionOf } from '../apps/server/e2e/places.js';
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test, tripsOf } from './fixtures.js';
import { GAS, MALL, chooseStart, drive, plan, progress, review, startTrip, trip } from './steps.js';
import type { Page } from '@playwright/test';

const stored = (page: Page) => page.evaluate(() => ({ ...sessionStorage }));
const field = (page: Page) => page.getByRole('textbox', { name: 'Describe your trip' });
const card = (page: Page) => page.getByRole('status').filter({ hasText: 'is still running' });
const LINE = 'Your words are back. Set the start again: a reload does not keep it.';

test('a reload during a trip opens it again by itself, and it goes on', async ({
  page,
  db,
  user,
}) => {
  await startTrip(page, REQUESTS.gas);
  const [saved] = await tripsOf(db, await user());
  // Only the ID. The words went with the confirmation.
  expect(await stored(page)).toEqual({ 'wayfinder.trip': saved?.id });

  await page.reload();
  await expect(trip(page).getByRole('heading', { name: GAS })).toBeVisible();
  await expect(progress(page)).toHaveText([
    new RegExp(`${GAS}, next$`),
    new RegExp(`${MALL}, upcoming$`),
  ]);
  await drive(page, positionOf(GAS));
  await expect(trip(page).getByRole('heading', { name: `Arrived at ${GAS}` })).toBeVisible();

  // At a stop too.
  await page.reload();
  await expect(trip(page).getByRole('heading', { name: `Arrived at ${GAS}` })).toBeVisible();
  expect(await tripsOf(db, await user())).toHaveLength(1);
});

test('a running trip that is not on screen: Start leads back to it, also in another tab', async ({
  page,
  context,
}) => {
  await startTrip(page, REQUESTS.gas);
  const other = await context.newPage();
  await other.goto('/');
  await expect(card(other)).toContainText(MALL);
  await other.getByRole('button', { name: 'Continue trip' }).click();
  await expect(trip(other).getByRole('heading', { name: GAS })).toBeVisible();
  await other.close();

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.reload();
  await expect(card(page)).toContainText(MALL);
  await expect(trip(page)).toBeHidden();

  // A list that does not come shows nothing, and planning works.
  await page.route('**/api/v1/trips', (route) => route.fulfill({ status: 500, json: {} }));
  const failed = page.waitForResponse((response) => response.url().endsWith('/api/v1/trips'));
  await page.reload();
  expect((await failed).status()).toBe(500);
  await chooseStart(page);
  await expect(card(page)).toBeHidden();
  await expect(page.locator('.wf-start-column').getByRole('alert')).toHaveCount(0);
});

test('a reload before a trip keeps the words in this tab, and says that the start is gone', async ({
  page,
  context,
}) => {
  await plan(page, REQUESTS.gas);
  await expect(page.getByText(LINE)).toBeHidden();

  await page.reload();
  await expect(field(page)).toHaveValue(REQUESTS.gas);
  await expect(page.getByText(LINE)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review trip' })).toBeHidden();
  // The start is asked for again: this region is there only once one is chosen.
  await expect(page.getByRole('combobox', { name: 'Search for a starting place' })).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Start' })).toHaveCount(0);
  // Without a start nothing is sent, and the page says what it needs.
  let turns = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/ai/plan-turn')) turns += 1;
  });
  await page.getByRole('button', { name: 'Plan trip' }).click();
  await expect(page.getByText('Add where you are starting from.')).toBeVisible();
  expect(turns).toBe(0);

  // Another tab of the same browser has nothing of it, and this one still has its words.
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.getByRole('heading', { name: 'Where to?' })).toBeVisible();
  await expect(field(other)).toHaveValue('');
  await expect(other.getByText(LINE)).toBeHidden();
  expect(await stored(other)).toEqual({});
  await other.close();
  expect(await stored(page)).toEqual({ 'wayfinder.request': REQUESTS.gas });

  // One start later the same words give a plan. Confirming it removes them.
  await chooseStart(page);
  await expect(page.getByText(LINE)).toBeHidden();
  await page.getByRole('button', { name: 'Plan trip' }).click();
  await review(page);
  expect(await stored(page)).toEqual({ 'wayfinder.request': REQUESTS.gas });
  await page.getByRole('button', { name: 'Save for later' }).click();
  await expect(page.getByRole('button', { name: 'Start trip' })).toBeVisible();
  expect(await stored(page)).toEqual({});
  await page.reload();
  await expect(field(page)).toHaveValue('');
  await expect(page.getByText(LINE)).toBeHidden();
});

test('"Delete all my data" removes the words too', async ({ page }) => {
  await page.goto('/');
  await field(page).fill(REQUESTS.gas);
  expect(await stored(page)).toEqual({ 'wayfinder.request': REQUESTS.gas });
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Delete all my data' }).click();
  const loaded = page.waitForEvent('load');
  await page
    .getByRole('dialog', { name: 'Delete all my data?' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await loaded;
  await expect(field(page)).toHaveValue('');
  expect(await stored(page)).toEqual({});
});
