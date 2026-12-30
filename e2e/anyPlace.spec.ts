// A stop that is none of the kinds on the list, with the sentence of a trip that somebody else tried: the
// mall was missing from the plan, and nothing on the screen said so.
import { REQUESTS } from '../apps/server/e2e/model.js';
import { positionOf } from '../apps/server/e2e/places.js';
import { expect, test, tripsOf } from './fixtures.js';
import { problems } from './layout.js';
import { START, ask, chooseStart, moveTo, planHeading, progress, review, trip } from './steps.js';
import type { Page } from '@playwright/test';

const VILLAGE = 'Village Shopping Centre';
const COFFEE = 'Kittiwake Coffee Shop';
const BEST_BUY = 'Best Buy';
const NOTE = 'You mentioned "Village Mall", but it was not planned as a stop.';
const GROUPS = [
  '.wf-stop-media, .wf-stop-text, .wf-expand',
  '.wf-know > *, .wf-review-row, .wf-leg, .wf-review-end > *',
  '.wf-review-mark, .wf-review-name, .wf-review-time, .wf-review-meta, .wf-review-status',
];

async function planned(page: Page, request: string): Promise<void> {
  await page.goto('/');
  await chooseStart(page);
  await ask(page, request);
  await expect(planHeading(page, BEST_BUY)).toBeVisible();
}

test('the sentence that somebody else tried goes to the mall, then for coffee, then to Best Buy', async ({
  page,
  context,
  db,
  user,
}) => {
  await context.grantPermissions(['geolocation']);
  await moveTo(page, positionOf(START));
  await planned(page, REQUESTS.mallThenCoffee);

  const itinerary = page.getByRole('list', { name: 'Itinerary' }).getByRole('listitem');
  await expect(itinerary).toHaveText([
    /Leave now/,
    RegExp(VILLAGE),
    RegExp(COFFEE),
    RegExp(BEST_BUY),
  ]);
  // A stop, with the length of a stop, and not a second destination.
  const mall = itinerary.nth(1);
  await expect(mall.locator('.wf-stop-meta')).toHaveText(/^Stop · .*20 min stop \(app estimate\)$/);
  await expect(mall.locator('.wf-sr-only').first()).toHaveText('Stop 1, ');
  await expect(page.getByText(NOTE)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await problems(page, GROUPS)).toEqual([]);

  await review(page);
  const stops = page.getByRole('list', { name: 'Stops' }).getByRole('listitem');
  await expect(stops).toHaveText([RegExp(VILLAGE), RegExp(COFFEE), RegExp(BEST_BUY)]);
  await expect(stops.first().locator('.wf-review-meta')).toHaveText(/^Stop · /);
  expect(await problems(page, GROUPS)).toEqual([]);

  await page.getByRole('button', { name: 'Confirm and start' }).click();
  await expect(trip(page).getByRole('heading', { name: VILLAGE })).toBeVisible();
  await expect(progress(page)).toHaveText([/, next$/, /, upcoming$/, /, upcoming$/]);
  expect(await tripsOf(db, await user())).toMatchObject([
    {
      status: 'active',
      stops: [
        { kind: 'stop', category: null, dwellMin: 20 },
        { kind: 'stop', category: 'coffee' },
        { kind: 'destination', category: null },
      ],
    },
  ]);

  await page.getByRole('button', { name: 'History', exact: true }).first().click();
  await page.getByRole('button', { name: BEST_BUY }).click();
  await expect(page.locator('.wf-trip-detail-stops > li').first()).toContainText(
    /^Stop, about 20 min/,
  );
});

test('a place that is left out is named on the plan and beside Confirm', async ({ page }) => {
  await planned(page, REQUESTS.forgetful);
  await expect(page.getByText(NOTE)).toBeVisible();
  await review(page);
  await expect(page.locator('.wf-know-warning').getByText(NOTE)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm and start' })).toBeInViewport();
});
