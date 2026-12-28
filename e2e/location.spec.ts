import { positionOf } from '../apps/server/e2e/places.js';
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { MALL, START, ask, chooseStart, moveTo, planHeading } from './steps.js';

test('location denied: says so, and a typed start works', async ({ page }) => {
  // Without a permission the browser refuses, as after "Block".
  await page.goto('/');
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Location access was denied.' }),
  ).toContainText('Search for a starting place instead.');

  await chooseStart(page);
  await expect(page.getByText('Location access was denied.')).toBeHidden();
  await ask(page, REQUESTS.gas);
  await expect(planHeading(page, MALL)).toBeVisible();
});

test('location allowed: the plan starts at the position of the device', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  const here = positionOf(START);
  await moveTo(page, here);
  await page.goto('/');
  await page.getByRole('button', { name: 'Use my location' }).click();
  // The fake address of every position.
  await expect(page.getByRole('region', { name: 'Start' })).toContainText('Near 12 Puffin Avenue');

  const sent = page.waitForRequest((request) => request.url().endsWith('/ai/plan-turn'));
  await ask(page, REQUESTS.gas);
  expect((await sent).postDataJSON()).toMatchObject({
    origin: { kind: 'coords', ...here, accuracyM: 10 },
  });
  await expect(planHeading(page, MALL)).toBeVisible();
});
