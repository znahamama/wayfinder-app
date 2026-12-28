// Start in a real browser: what jsdom cannot measure. Sizes, scrollbars and what lies over the map.
import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { positionOf } from '../apps/server/e2e/places.js';
import { MALL, START, chooseStart, moveTo, planHeading, standStill } from './steps.js';
import type { Page } from '@playwright/test';

const WINDOWS = [
  [768, 600],
  [1024, 768],
  [1440, 810],
  [1920, 993],
] as const;
/** Google's logo and terms are in the lowest 40 px of the map. */
const FREE_PX = 40;
const LONG = 'Drive me to the mall, and I need gas on the way. '.repeat(11).slice(0, 500);

const request = (page: Page) => page.getByRole('textbox', { name: 'Describe your trip' });
const planTrip = (page: Page) => page.getByRole('button', { name: 'Plan trip' });

/**
 * There is no real map here. Its message has a layout of its own, so this takes the class away:
 * what is left is laid out as over a map.
 */
async function open(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Where to?' })).toBeVisible();
  await page.evaluate(() => {
    for (const message of document.querySelectorAll('.wf-shell-map > .error-banner')) {
      message.classList.remove('error-banner');
    }
  });
}

/** The page is as high as the window, all of Start is in it, and Google's line stays free. */
async function expectFits(page: Page, [width, height]: readonly [number, number]): Promise<void> {
  await page.setViewportSize({ width, height });
  const at = `${width} x ${height}`;
  const over = page.locator('.wf-hero, .wf-hero > *, .wf-start-facts');
  await expect(async () => {
    const { page: length, window: high } = await page.evaluate(() => ({
      page: document.documentElement.scrollHeight,
      window: window.innerHeight,
    }));
    expect(length, at).toBeLessThanOrEqual(high);
    for (const part of await over.all()) {
      const box = await part.boundingBox();
      if (!box || box.height === 0) continue;
      expect(box.y, at).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, at).toBeLessThanOrEqual(height - FREE_PX);
    }
  }).toPass({ timeout: 5_000 });
}

test('Start is never taller than the window, and leaves the logo and terms of Google free', async ({
  page,
}) => {
  await open(page);
  for (const size of WINDOWS) {
    await expectFits(page, size);
    await expect(planTrip(page)).toBeInViewport({ ratio: 1 });
  }
  await chooseStart(page);
  await request(page).fill(LONG);
  for (const size of WINDOWS) {
    await expectFits(page, size);
    await expect(planTrip(page)).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Change' })).toBeInViewport({ ratio: 1 });
  }
  await page.getByRole('button', { name: 'Pick stops yourself' }).click();
  for (const size of WINDOWS) await expectFits(page, size);
});

test('the title and the top of the card stay when the way to plan is switched', async ({
  page,
}) => {
  await open(page);
  const tops = async () => ({
    title: (await page.getByRole('heading', { name: 'Where to?' }).boundingBox())?.y,
    card: (await page.locator('.wf-start-column').boundingBox())?.y,
  });
  const mode = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const expectSame = async (at: string) => {
    await standStill(page);
    const before = await tops();
    expect(before.card, at).toBeGreaterThan(0);
    await mode('Pick stops yourself');
    await expect(page.getByRole('combobox', { name: 'Search for a destination' })).toBeVisible();
    await standStill(page);
    expect(await tops(), at).toEqual(before);
    await mode('Describe your trip');
    await expect(planTrip(page)).toBeVisible();
    await standStill(page);
    expect(await tops(), at).toEqual(before);
  };
  const sizes = [...WINDOWS, [768, 1024] as const, [390, 844] as const];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await expectSame(`${width} x ${height}`);
  }
  // With a long request the card is higher, and in a low window the title smaller.
  await chooseStart(page);
  await request(page).fill(LONG);
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height });
    await expectSame(`${width} x ${height}, long`);
  }
});

test('the focus frame shows after the keyboard, and not after the mouse', async ({ page }) => {
  await open(page);
  const frame = () =>
    page.evaluate(() => {
      const at = document.activeElement;
      return at ? getComputedStyle(at).outlineStyle : null;
    });
  const field = page.getByRole('combobox', { name: 'Search for a starting place' });
  const change = page.getByRole('button', { name: 'Change' });

  // With the mouse: in the field, then on "Change", then in the field again. The app moves it.
  await field.click();
  expect(await frame()).toBe('none');
  await field.pressSequentially(START);
  await page.getByRole('option', { name: START }).click();
  await expect(change).toBeFocused();
  expect(await frame()).toBe('none');
  await change.click();
  await expect(field).toBeFocused();
  expect(await frame()).toBe('none');

  // The same with the keyboard.
  await field.pressSequentially(START);
  await expect(page.getByRole('option', { name: START })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(change).toBeFocused();
  expect(await frame()).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  expect(await frame()).toBe('solid');
  // Its frame touches neither "From" nor "Use my location".
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height });
    await standStill(page);
    const [from, box, locate] = await Promise.all([
      page.locator('.wf-origin > .wf-origin-from').boundingBox(),
      field.boundingBox(),
      page.getByRole('button', { name: 'Use my location' }).boundingBox(),
    ]);
    if (!from || !box || !locate) throw new Error('not on screen');
    expect(box.x - 2 - (from.x + from.width), `${width} px`).toBeGreaterThanOrEqual(6);
    expect(locate.x - (box.x + box.width + 2), `${width} px`).toBeGreaterThanOrEqual(6);
  }
});

test('the row of a GPS start does not move when its street name comes', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['geolocation']);
  await moveTo(page, positionOf(START));
  let arrive: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route('**/location/label', async (route) => {
    await held;
    await route.continue();
  });
  await open(page);
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.getByText('Finding your street…')).toBeVisible();
  await expect(planTrip(page)).toBeEnabled();
  const middle = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    return box ? box.y + box.height / 2 : NaN;
  };
  const row = async () => (await page.locator('.wf-origin').boundingBox())?.height;
  await standStill(page);
  const before = await row();
  const line = await middle('.wf-origin-finding');
  arrive();
  await expect(page.locator('.wf-origin-near')).toContainText('Near 12 Puffin Avenue');
  await standStill(page);
  expect(await row()).toBe(before);
  const near = await middle('.wf-origin-near');
  expect(Math.abs(near - line)).toBeLessThanOrEqual(1);
  for (const other of ['.wf-origin-dot', '.wf-origin-change', '.wf-action-group .wf-button']) {
    expect(Math.abs((await middle(other)) - near), other).toBeLessThanOrEqual(1);
  }
});

test('the request has no scrollbar until it is longer than four lines', async ({ page }) => {
  await open(page);
  const measure = () =>
    request(page).evaluate((field: HTMLTextAreaElement) => ({
      scrolls: field.scrollHeight > field.clientHeight,
      bar: field.offsetWidth - field.clientWidth,
      lines: Math.round(field.clientHeight / parseFloat(getComputedStyle(field).lineHeight)),
    }));
  for (const [width, height] of [...WINDOWS, [390, 844] as const]) {
    await page.setViewportSize({ width, height });
    await request(page).fill('');
    // On a phone the example needs a third line.
    const lines = width < 768 ? 3 : 2;
    expect(await measure(), `${width} px`).toEqual({ scrolls: false, bar: 0, lines });
    await request(page).fill('one\ntwo\nthree\nfour');
    expect(await measure(), `${width} px`).toEqual({ scrolls: false, bar: 0, lines: 4 });
    await request(page).fill(LONG);
    expect(await measure(), `${width} px`).toMatchObject({ scrolls: true, lines: 4 });
  }
});

test('"Plan trip" pressed too early sends nothing and goes to what is missing', async ({
  page,
}) => {
  let turns = 0;
  page.on('request', (sent) => {
    if (sent.url().endsWith('/ai/plan-turn')) turns += 1;
  });
  await open(page);
  await planTrip(page).click();
  await expect(page.getByText('Say where you want to go.')).toBeVisible();
  await expect(request(page)).toBeFocused();

  await page
    .getByRole('button', { name: 'Take me to The Rooms and stop at a pharmacy on the way' })
    .click();
  await expect(request(page)).toHaveValue('Take me to The Rooms and stop at a pharmacy on the way');
  await expect(page.getByText('Say where you want to go.')).toBeHidden();
  await planTrip(page).click();
  await expect(page.getByText('Add where you are starting from.')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Search for a starting place' })).toBeFocused();

  await chooseStart(page);
  await expect(page.getByText('Add where you are starting from.')).toBeHidden();
  expect(turns).toBe(0);
});

test('a start in the sentence: from an empty page to the plan with one press', async ({ page }) => {
  await page.goto('/');
  await request(page).fill(REQUESTS.startInWords);
  await planTrip(page).click();
  await expect(planHeading(page, MALL)).toBeVisible();
});

test('"Change" after a start that was set by itself opens the list of the other entries', async ({
  page,
}) => {
  // The server of these tests has no institution with two entries, so its answer gets one more.
  await page.route('**/places/start', async (route) => {
    const response = await route.fetch();
    const found = (await response.json()) as { place: { ref: string } };
    const other = { ...found.place, shortAddress: '100 Example Avenue' };
    await route.fulfill({ response, json: { ...found, others: [other] } });
  });
  await open(page);
  await request(page).fill(REQUESTS.startInWords);
  const row = page.getByRole('region', { name: 'Start' });
  await expect(row).toContainText('from your words');
  // With the mouse: the same press must not close what it opens.
  await row.getByRole('button', { name: 'Change' }).click();
  const other = page.getByRole('option', { name: '100 Example Avenue' });
  await expect(other).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Search for a starting place' })).toBeFocused();
  await other.click();
  await expect(row).toContainText(START);
});

test('a trip to the live location is refused in one line, and never planned', async ({ page }) => {
  let turns = 0;
  page.on('request', (sent) => {
    if (sent.url().endsWith('/ai/plan-turn')) turns += 1;
  });
  await open(page);
  await request(page).fill('Take me from Codfish College to my location');
  await planTrip(page).click();
  const line = page.getByText("A trip can't end at your live location yet.");
  await expect(line).toBeVisible();
  await expect(request(page)).toBeFocused();
  for (const size of WINDOWS) await expectFits(page, size);
  await request(page).fill('Take me from Codfish College to Puffin Plaza Mall');
  await expect(line).toBeHidden();
  await expect(page.getByRole('region', { name: 'Start' })).toContainText(START);
  expect(turns).toBe(0);
});

test('a start in the sentence fills the row of the start while the user looks', async ({
  page,
}) => {
  let turns = 0;
  page.on('request', (sent) => {
    if (sent.url().endsWith('/ai/plan-turn')) turns += 1;
  });
  await open(page);
  await request(page).fill(REQUESTS.startInWords);
  const row = page.getByRole('region', { name: 'Start' });
  await expect(row).toContainText(START);
  await expect(row).toContainText('from your words');
  await expect(request(page)).toBeFocused();
  await expectFits(page, [1440, 810]);
  await request(page).fill('Take me to Puffin Plaza Mall');
  await expect(page.getByRole('combobox', { name: 'Search for a starting place' })).toBeVisible();
  expect(turns).toBe(0);
});

test('the dotted line runs beside the places that were found, and not through them', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Pick stops yourself' }).click();
  const row = page.locator('.wf-origin');
  await row.getByRole('combobox').fill('Mall');
  await row.getByRole('combobox').press('Enter');
  const places = row.locator('.candidates');
  await expect(places).toBeVisible();
  for (const [width, height] of [
    [1440, 810],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    const [line, list] = await row.evaluate((element) => {
      const { left, width: thick } = getComputedStyle(element, '::after');
      const box = element.getBoundingClientRect();
      return [
        box.left + parseFloat(left) + parseFloat(thick),
        element.querySelector('.candidates')?.getBoundingClientRect().left ?? 0,
      ];
    });
    expect(line, `${width} x ${height}`).toBeGreaterThan(0);
    expect(list, `${width} x ${height}`).toBeGreaterThan(line ?? Infinity);
  }
});
