import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { GAS, startTrip, trip } from './steps.js';
import type { Page } from '@playwright/test';

const field = (page: Page) => page.getByRole('textbox', { name: 'Describe your trip' });
const open = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const back = (page: Page) => page.getByRole('button', { name: 'Back to planning' });

test('the browser goes back from History and Preferences to planning', async ({ page }) => {
  await page.goto('/');
  await field(page).fill(REQUESTS.gas);
  for (const name of ['History', 'Preferences']) {
    await open(page, name);
    await expect(back(page)).toBeVisible();
    await page.goBack();
    await expect(back(page)).toBeHidden();
    await expect(field(page)).toHaveValue(REQUESTS.gas);
  }
  await page.goForward();
  await expect(back(page)).toBeVisible();
  await back(page).click();
  await expect(field(page)).toHaveValue(REQUESTS.gas);

  // Quick clicks, and nothing is left of them: one "back" leaves the app, as it did before.
  await page.evaluate(() => {
    const click = (label: string) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === label)?.click();
    return ['History', 'Back to planning', 'Preferences', 'Back to planning'].reduce(
      (before, label) => before.then(() => (click(label), new Promise(requestAnimationFrame))),
      Promise.resolve<unknown>(null),
    );
  });
  await expect(field(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state as unknown)).toBeNull();
  await page.goBack();
  expect(page.url()).toBe('about:blank');
});

test('the browser goes back from Preferences to the trip', async ({ page }) => {
  await startTrip(page, REQUESTS.gas);
  await open(page, 'Preferences');
  await expect(trip(page)).toBeHidden();
  await page.goBack();
  await expect(trip(page).getByRole('heading', { name: GAS })).toBeVisible();
});
