// The review page in a real browser: the last check before driving is in view, nothing overlaps, and
// the frame stays where it was on the plans, also when the trip is saved.
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { WINDOWS, problems } from './layout.js';
import { plan, review, standStill } from './steps.js';

const GROUPS = [
  '.wf-back, .wf-panel-links button, .wf-planning-card',
  '.wf-review-title, .wf-review-photo, .wf-trip-time, .wf-number-arrival, .wf-totals, .wf-deadline, ' +
    '.wf-know > *, .wf-review-row, .wf-leg, .wf-review-end > *',
  '.wf-review-mark, .wf-review-name, .wf-review-time, .wf-review-meta, .wf-review-status',
];
/** On a phone the buttons are a bar over the page, which scrolls below them. */
const FOOT = '.wf-planning-body, .wf-action-group > *';

test('has the whole last check in view, and nothing overlaps', async ({ page }) => {
  await plan(page, REQUESTS.gasWithDeadline);
  await review(page);
  for (const [width, height] of [...WINDOWS, [390, 844] as const]) {
    await test.step(`${width} x ${height}`, async () => {
      await page.setViewportSize({ width, height });
      const groups = width < 768 ? GROUPS : [...GROUPS, FOOT];
      expect(await problems(page, groups)).toEqual([]);
      await expect(page.locator('.wf-trip-time')).toBeInViewport({ ratio: 1 });
      for (const name of ['Confirm and start', 'Save for later', 'Back to plans']) {
        const button = page.getByRole('button', { name });
        await expect(button).toBeInViewport({ ratio: 1 });
        expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      }
      await expect(page.getByText(/^Nothing is saved yet/)).toBeInViewport({ ratio: 1 });
      if (width < 1440) return;
      // All of it, without scrolling.
      const body = page.locator('.wf-planning-body');
      expect(await body.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0);
    });
  }
});

test('keeps the frame of the plans, and "Trip saved" too', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 });
  await plan(page, REQUESTS.gas);
  const card = async () => {
    await standStill(page);
    const box = await page.locator('.wf-planning-card').boundingBox();
    return [box?.x, box?.y, box?.width];
  };
  const before = await card();
  await review(page);
  expect(await card()).toEqual(before);
  await page.getByRole('button', { name: 'Save for later' }).click();
  await expect(page.getByRole('heading', { name: 'Trip saved' })).toBeVisible();
  expect(await card()).toEqual(before);
});
