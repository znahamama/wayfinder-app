// "Pick stops yourself" in a real browser: the rows of the trip, and the card beside the route.
import { expect, test, tripsOf } from './fixtures.js';
import { GAS, MALL, chooseStart, standStill } from './steps.js';
import type { Locator, Page } from '@playwright/test';

const WINDOWS = [
  [1024, 768],
  [1440, 810],
  [1920, 993],
] as const;
/** The line of Google at the bottom of the map stays free. */
const FREE_PX = 40;

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function boxOf(part: Locator) {
  const box = await part.boundingBox();
  if (!box) throw new Error('not on the page');
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}
async function chooseMall(page: Page): Promise<void> {
  await page.getByRole('combobox', { name: 'Search for a destination' }).fill('puffin pl');
  await page.getByRole('option', { name: MALL }).click();
  await expect(button(page, 'Confirm trip')).toBeVisible();
}
async function openRoute(page: Page): Promise<void> {
  await page.goto('/');
  await button(page, 'Pick stops yourself').click();
  await chooseStart(page);
  await chooseMall(page);
}
/** There is no map here. Below 1192 px its message takes the middle, and the card stands aside. */
async function withoutMessage(page: Page): Promise<void> {
  await page.locator('.wf-shell-map .error-banner').evaluate((message) => {
    message.removeAttribute('class');
    message.closest('.map-unavailable')?.classList.remove('map-unavailable');
  });
}
/** The card once its short move is over. */
async function cardOf(page: Page) {
  await standStill(page);
  return boxOf(page.locator('.wf-start-column'));
}

for (const [width, height] of WINDOWS) {
  test(`the card stands beside the route at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await withoutMessage(page);
    await button(page, 'Pick stops yourself').click();
    await chooseStart(page);
    const middle = await cardOf(page);
    expect(Math.abs(middle.x + middle.width / 2 - width / 2)).toBeLessThanOrEqual(1);

    /** At the left, over nothing at the bottom, with more than half of the map free beside it. */
    const expectBeside = async () => {
      const card = await cardOf(page);
      expect(card.x).toBe(20);
      expect(width - card.right).toBeGreaterThan(width / 2);
      expect(card.bottom).toBeLessThanOrEqual(height - FREE_PX);
      const brand = await boxOf(page.locator('.wf-wordmark').first());
      expect(card.y).toBeGreaterThanOrEqual(brand.bottom);
      const page_ = await page.evaluate(() => document.documentElement.scrollHeight);
      expect(page_).toBeLessThanOrEqual(height);
    };
    const expectConfirm = async () => {
      const card = await cardOf(page);
      const confirm = await boxOf(button(page, 'Confirm trip'));
      expect(confirm.y).toBeGreaterThan(card.y);
      expect(confirm.bottom).toBeLessThan(card.bottom);
      expect(confirm.width).toBeGreaterThan(card.width - 40);
      await expect(button(page, 'Confirm trip')).toBeInViewport({ ratio: 1 });
    };
    await chooseMall(page);
    await expectBeside();
    await expectConfirm();
    // Also with everything open, when the rows scroll.
    await button(page, 'Add a stop on the way').click();
    await expectBeside();
    await expectConfirm();
    await button(page, 'Gas station').click();
    await expect(page.getByRole('button', { name: GAS })).toBeVisible();
    await expectBeside();
    await expectConfirm();
    await page.getByRole('button', { name: GAS }).click();
    await expect(page.getByText('Time spent at the stop is not included.')).toBeVisible();
    await expect(button(page, 'Confirm trip')).toBeVisible();
    await expectBeside();
    await expectConfirm();
    await button(page, 'Describe your trip').click();
    await expectBeside();
    await expect(button(page, 'Plan trip')).toBeInViewport({ ratio: 1 });

    // Without a destination there is no route, and the card is in the middle again.
    await button(page, 'Pick stops yourself').click();
    await button(page, 'Change destination').click();
    const back = await cardOf(page);
    expect(Math.abs(back.x + back.width / 2 - width / 2)).toBeLessThanOrEqual(1);
    await expect(page.getByRole('combobox', { name: 'Search for a destination' })).toBeFocused();
  });
}

test('a stop is added, removed and added again by hand, and the trip is saved with it', async ({
  page,
  db,
  user,
}) => {
  await openRoute(page);
  const stop = page.getByRole('region', { name: 'Stop', exact: true });
  for (const again of [false, true]) {
    await button(page, 'Add a stop on the way').click();
    await button(page, 'Gas station').click();
    await page.getByRole('button', { name: GAS }).click();
    await expect(stop.getByRole('status')).toContainText(GAS);
    if (!again) await button(page, 'Remove stop').click();
  }
  await button(page, 'Confirm trip').click();
  await expect(page.getByText('Trip saved.')).toBeVisible();
  expect(await tripsOf(db, await user())).toMatchObject([
    { status: 'confirmed', stops: [{ kind: 'stop' }, { kind: 'destination' }] },
  ]);
});

test('a stop by its name is added from a suggestion and saved without a kind', async ({
  page,
  db,
  user,
}) => {
  await openRoute(page);
  await button(page, 'Add a stop on the way').click();
  const search = page.getByRole('combobox', { name: 'Search for a stop' });
  await expect(search).toBeFocused();
  await search.fill(GAS);
  await page.getByRole('option', { name: GAS }).click();
  const stop = page.getByRole('region', { name: 'Stop', exact: true });
  await expect(stop.getByRole('status')).toContainText(GAS);
  await expect(page.getByText('Time spent at the stop is not included.')).toBeVisible();
  await button(page, 'Confirm trip').click();
  await expect(page.getByText('Trip saved.')).toBeVisible();
  expect(await tripsOf(db, await user())).toMatchObject([
    { stops: [{ kind: 'stop', category: null, dwellMin: null }, { kind: 'destination' }] },
  ]);
});

test('the results of a search are picked with the arrow keys', async ({ page }) => {
  await openRoute(page);
  await button(page, 'Add a stop on the way').click();
  const search = page.getByRole('combobox', { name: 'Search for a stop' });
  await search.fill('gas');
  await search.press('Enter');
  const results = page.locator('.candidates button');
  await expect(results.nth(1)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(results.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(results.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const name = (await results.first().locator('strong').textContent()) ?? '';
  await page.keyboard.press('Enter');
  const stop = page.getByRole('region', { name: 'Stop', exact: true });
  await expect(stop.getByRole('status')).toContainText(name);
  await expect(button(page, 'Change stop')).toBeFocused();
});

test('on a phone "Confirm trip" is at the bottom of the window, and the rows fit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRoute(page);
  await expect(button(page, 'Confirm trip')).toBeInViewport({ ratio: 1 });
  await button(page, 'Add a stop on the way').click();
  await button(page, 'Gas station').click();
  await page.getByRole('button', { name: GAS }).click();
  await expect(button(page, 'Remove stop')).toBeVisible();
  await standStill(page);
  const change = await boxOf(button(page, 'Change stop'));
  const remove = await boxOf(button(page, 'Remove stop'));
  expect(remove.y).toBe(change.y);
  expect(remove.right).toBeLessThanOrEqual(390);
  for (const { height } of [change, remove]) expect(height).toBeGreaterThanOrEqual(44);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide).toBeLessThanOrEqual(390);
});
