// The page of the plans in a real browser: what is in view without scrolling, and that nothing overlaps.
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { WINDOWS, problems } from './layout.js';
import { MALL, ask, chooseStart, openAllDay, plan, planHeading, standStill } from './steps.js';

/** The parts of the page that must not touch each other, group by group. */
const GROUPS = [
  // Over the map, then inside of the card.
  '.wf-wordmark, .wf-panel-links button, .wf-top-bar, .wf-planning-card',
  '.wf-screen-head, .wf-trip-title, .wf-trip-aside, .wf-numbers > *, .wf-totals, .wf-deadline, ' +
    '.wf-plan-notices > *, .wf-optimize-line > *, .wf-plan-row, .wf-option, .wf-your-trip, ' +
    '.wf-it-start, .wf-leg, .wf-stop-card, .wf-plan-end > *, .wf-candidate',
  '.wf-plan-circle, .wf-plan-row-time, .wf-plan-row-way, .wf-plan-tag, .wf-option-title, .wf-option-line, .wf-option-open',
  '.wf-no-plan-title, .wf-no-plan > p, .wf-no-plan li',
  '.wf-trip-time, .wf-number-arrival, .wf-totals',
  '.wf-stop-times, .wf-stop-name, .wf-stop-meta, .wf-hours-tag, .wf-stop-opening',
];

test('nothing overlaps with a plan, and what decides is in view', async ({ page }) => {
  await plan(page, REQUESTS.gasWithDeadline);
  const stops = page.locator('.wf-stop-card');
  for (const [width, height] of [...WINDOWS, [390, 844] as const]) {
    await test.step(`${width} x ${height}`, async () => {
      await page.setViewportSize({ width, height });
      expect(await problems(page, GROUPS)).toEqual([]);
      const button = page.getByRole('button', { name: 'Review trip' });
      await expect(button).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.wf-trip-time')).toBeInViewport({ ratio: 1 });
      if (width < 1440) return;
      const plans = await page.getByRole('radio').all();
      expect(plans.length).toBeGreaterThan(1);
      for (const part of [
        planHeading(page, MALL),
        page.locator('.wf-number-arrival'),
        page.locator('.wf-totals'),
        page.locator('.wf-deadline'),
        page.getByRole('combobox', { name: 'Order' }),
        ...plans,
        page.getByRole('heading', { name: 'Your trip', exact: true }),
        stops.first(),
      ]) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
      if (width === 1920) await expect(stops.last()).toBeInViewport({ ratio: 1 });
    });
  }
});

test('an open card moves nothing out of its place', async ({ page }) => {
  await openAllDay(page);
  await plan(page, REQUESTS.gasWithDeadline);
  const button = page.getByRole('button', { name: 'Review trip' });
  for (const [width, height] of [...WINDOWS, [390, 844] as const]) {
    await test.step(`${width} x ${height}`, async () => {
      await page.setViewportSize({ width, height });
      await standStill(page);
      const before = await button.boundingBox();
      const details = await page.getByRole('button', { name: /^Details of/ }).all();
      expect(details).toHaveLength(2);
      for (const one of details) await one.click();
      expect(await problems(page, GROUPS)).toEqual([]);
      await expect(button).toBeInViewport({ ratio: 1 });
      const after = await button.boundingBox();
      expect([after?.x, after?.width]).toEqual([before?.x, before?.width]);
      expect(after?.y).toBeGreaterThanOrEqual(before?.y ?? Infinity);
      for (const one of details) await one.click();
    });
  }
});

for (const [name, request, heading] of [
  ['when no plan fits', REQUESTS.tooMuch, /^(You can't make it|We found no way to arrive) by/],
  ['when a place has to be picked', REQUESTS.whichMall, /Which one are you going to\?$/],
] as const) {
  test(`nothing overlaps ${name}`, async ({ page }) => {
    await page.goto('/');
    await chooseStart(page);
    await ask(page, request);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    for (const [width, height] of [...WINDOWS, [390, 844] as const]) {
      await page.setViewportSize({ width, height });
      expect(await problems(page, GROUPS), `${width} x ${height}`).toEqual([]);
    }
  });
}

test('the frame stays where it was while planning', async ({ page }) => {
  await page.goto('/');
  await chooseStart(page);
  await ask(page, REQUESTS.stepByStep);
  const places = () =>
    page.evaluate(() =>
      ['.wf-top-bar-place', '.wf-planning-card'].map((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return [box?.x, box?.y, box?.width];
      }),
    );
  await expect(page.getByRole('heading', { name: 'Reading your request' })).toBeVisible();
  const before = await places();
  await expect(planHeading(page, 'Lupin Lookout')).toBeVisible();
  await standStill(page);
  expect(await places()).toEqual(before);
});

test('the order of the plans works with the keyboard, keeps the focus, and moves nothing', async ({
  page,
}) => {
  await plan(page, REQUESTS.gas);
  await standStill(page);
  const select = page.getByRole('combobox', { name: 'Order' });
  const top = async () => (await select.boundingBox())?.y;
  const before = await top();
  await select.focus();
  const answered = page.waitForResponse((response) => response.url().endsWith('/rerank'));
  await select.selectOption({ label: 'Shortest first (fuel-use proxy)' });
  expect((await answered).ok()).toBe(true);
  await expect(page.locator('.wf-optimize').getByRole('status')).toHaveCount(0);
  await expect(select).toBeFocused();
  await standStill(page);
  expect(await top()).toBe(before);
  await page.locator('details.wf-how > summary').click();
  await expect(page.getByText('Ranked again without AI')).toBeVisible();
});

test('a request that is cut opens in full, and closes again', async ({ page }) => {
  await plan(page, REQUESTS.gasWithDeadline);
  const request = page.getByRole('region', { name: 'Your request' });
  await page.setViewportSize({ width: 768, height: 600 });
  const long = request.getByRole('button', { name: REQUESTS.gasWithDeadline });
  await expect(long).toHaveAttribute('aria-expanded', 'false');
  const height = async () => {
    await standStill(page);
    return (await request.locator('.wf-top-bar').boundingBox())?.height ?? 0;
  };
  const low = await height();
  await long.click();
  await expect(long).toHaveAttribute('aria-expanded', 'true');
  expect(await height()).toBeGreaterThan(low);
  await long.click();
  expect(await height()).toBe(low);
  await request.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('textbox', { name: 'Describe your trip' })).toHaveValue(
    REQUESTS.gasWithDeadline,
  );
});
