import type { Page } from '@playwright/test';
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { GAS, MALL, ask, chooseStart, plan, planHeading } from './steps.js';

/** The one station that reports diesel. It takes longer than GAS, which reports nothing. */
const DIESEL_STATION = 'Iceberg Fuels';

const itinerary = (page: Page) => page.getByRole('list', { name: 'Itinerary' });
const fromPreferences = (page: Page) => page.getByRole('region', { name: 'From your preferences' });
const card = (page: Page, title: string) =>
  page.locator('form').filter({ has: page.getByRole('heading', { name: title }) });

async function saveFuel(
  page: Page,
  fuel: string,
  strength: 'Prefer' | 'Always required' = 'Always required',
): Promise<void> {
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  const form = card(page, 'Fuel type');
  await expect(form).toContainText('Not saved');
  await form.getByRole('combobox').selectOption(fuel);
  await form.getByRole('radio', { name: strength }).check();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toContainText(
    `Saved: ${fuel}, ${strength === 'Prefer' ? 'preferred' : 'always required'}`,
  );
}

const back = (page: Page) => page.getByRole('button', { name: 'Back to planning' }).click();

test('a saved preference shapes a later plan, is left out with one tap, and is deleted', async ({
  page,
  db,
  user,
}) => {
  await page.goto('/');
  await saveFuel(page, 'Diesel');
  const me = await user();
  expect(await db.preference.findMany({ where: { userId: me } })).toMatchObject([
    { key: 'fuel_type', value: 'diesel', strength: 'must' },
  ]);

  // It is still there for a later visit, and the plan shows that it was used.
  await plan(page, REQUESTS.gas);
  await expect(itinerary(page)).toContainText(DIESEL_STATION);
  await expect(fromPreferences(page)).toContainText('Fuel: diesel (required): Met');

  // Without it, for this trip only.
  await page.getByRole('button', { name: 'Plan again without it' }).click();
  await expect(itinerary(page)).toContainText(GAS);
  await expect(fromPreferences(page)).toBeHidden();
  await expect(
    page.getByText('Not used for this trip, as you asked: your saved fuel type.').first(),
  ).toBeVisible();
  expect(await db.preference.count({ where: { userId: me } })).toBe(1);

  // Deleted: the same request no longer knows of it.
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  const form = card(page, 'Fuel type');
  await form.getByRole('button', { name: 'Delete' }).click();
  await expect(form).toContainText('Not saved');
  expect(await db.preference.count({ where: { userId: me } })).toBe(0);
  await plan(page, REQUESTS.gas);
  await expect(itinerary(page)).toContainText(GAS);
  await expect(fromPreferences(page)).toBeHidden();
});

test('a preferred fuel: met without extra time, and not met with the reason', async ({ page }) => {
  await page.goto('/');
  await saveFuel(page, 'Diesel', 'Prefer');
  await plan(page, REQUESTS.gas);
  await expect(itinerary(page)).toContainText(DIESEL_STATION);
  await expect(fromPreferences(page)).toContainText('Fuel: diesel (preferred): Met');
  await expect(fromPreferences(page)).not.toContainText('longer');
  await page.getByRole('button', { name: 'Plan again without it' }).click();
  await expect(itinerary(page)).toContainText(GAS);

  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  const form = card(page, 'Fuel type');
  await form.getByRole('button', { name: 'Delete' }).click();
  await expect(form).toContainText('Not saved');
  await back(page);
  await saveFuel(page, 'Premium', 'Prefer');
  await plan(page, REQUESTS.gas);
  await expect(itinerary(page)).toContainText(GAS);
  await expect(fromPreferences(page)).toContainText(
    'None of the 2 gas stations found lists premium, and 1 of them does not report its fuel types.',
  );
});

test('a required preference that no place meets: named as the reason, and planned without it', async ({
  page,
}) => {
  await page.goto('/');
  await saveFuel(page, 'Premium');
  await back(page);
  await chooseStart(page);
  await ask(page, REQUESTS.gas);

  await expect(page.getByText('Fuel: premium, required. This is the reason.')).toBeVisible();
  // In full in "How we chose".
  await page.locator('.wf-how > summary').click();
  await expect(
    page.getByText(
      'The reason is your saved preference "Fuel: premium" (always required). It rules out both places found for your gas stop.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review trip' })).toBeHidden();
  await page.getByRole('button', { name: 'Plan again without it' }).click();
  await expect(planHeading(page, MALL)).toBeVisible();
  await expect(itinerary(page)).toContainText(GAS);
});

test('a fuel named in a request is remembered only after the tap', async ({ page, db, user }) => {
  await plan(page, REQUESTS.diesel);
  await expect(itinerary(page)).toContainText(DIESEL_STATION);
  await expect(page.getByText('Use “Diesel” for later trips too?')).toBeVisible();
  const me = await user();
  expect(await db.preference.count({ where: { userId: me } })).toBe(0);

  await page.getByRole('button', { name: 'Remember this' }).click();
  await expect(page.getByText('Saved for later trips: Diesel, preferred.')).toBeVisible();
  expect(await db.preference.findMany({ where: { userId: me } })).toMatchObject([
    { key: 'fuel_type', value: 'diesel', strength: 'prefer' },
  ]);
});

test('avoiding tolls: saved with one tap, and the plan promises nothing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  const tolls = card(page, 'Avoid tolls');
  await tolls.getByRole('button', { name: 'Save' }).click();
  await expect(tolls).toContainText('Saved: Avoid toll roads');
  await plan(page, REQUESTS.gas);
  await expect(fromPreferences(page)).toContainText('Avoid toll roads (preferred): Unknown');
  await expect(fromPreferences(page)).toContainText('It does not promise a route without them');
});

test('"Take me home" goes to the place that was saved as home', async ({ page, db, user }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  await page.getByRole('button', { name: 'Add a place' }).click();
  await page.getByRole('combobox', { name: 'Search for the place' }).fill('Dory');
  await page.getByRole('option', { name: 'Dory Mall' }).click();
  await page.getByRole('textbox', { name: 'Your word for it' }).fill('home');
  await page.getByRole('button', { name: 'Save place' }).click();
  await expect(page.getByRole('button', { name: 'Delete home' })).toBeVisible();
  const [row] = await db.preference.findMany({ where: { userId: await user() } });
  expect(row).toMatchObject({ label: 'home', value: { placeId: 'ChIJfake_mall2' } });

  await back(page);
  await chooseStart(page);
  await ask(page, REQUESTS.home);
  await expect(planHeading(page, 'Dory Mall')).toBeVisible();
  await expect(fromPreferences(page)).toContainText('Destination "home" (required): Met');
});
