// "Preview route" in a real browser, over a small stand-in for Google's map (fakeGoogle.ts): what is on
// the map stands clear of each other, the panel is out of reach, and everything comes back.
import { REQUESTS } from '../apps/server/e2e/model.js';
import { useFakeMap } from './fakeGoogle.js';
import { expect, test } from './fixtures.js';
import { WINDOWS } from './layout.js';
import { GAS, MALL, plan, review, standStill } from './steps.js';
import type { Page } from '@playwright/test';

const open = async (page: Page) => {
  await useFakeMap(page);
  await plan(page, REQUESTS.gas);
  await standStill(page);
};
const previewButton = (page: Page) => page.getByRole('button', { name: 'Preview route' });
const bar = (page: Page) => page.getByRole('region', { name: 'Previewing your route' });

/** Waits until the card with this start is there, and looks at everything in the same moment. */
const lookAt = (page: Page, when: string) =>
  page.evaluate(async (start) => {
    const nextFrame = () => new Promise((done) => requestAnimationFrame(done));
    const card = () => document.querySelector<HTMLElement>('.wf-place-card:not(.wf-leaving)');
    const until = performance.now() + 20_000;
    while (!card()?.textContent.startsWith(start) || card()?.getAnimations().length) {
      if (performance.now() > until) throw new Error(`no card "${start}"`);
      await nextFrame();
    }
    const found: string[] = [];
    const parts = Object.entries({
      card: '.wf-place-card',
      pill: '.wf-preview-back',
      bar: '.wf-preview-bar',
      // Of the place where the camera stands. The others are wherever the road leads.
      marker: start === 'Destination' ? '.wf-end-mark' : '.wf-stop-pin--focused',
      logo: '[data-google=logo]',
      terms: '[data-google=terms]',
      panel: '.wf-planning-card',
      links: '.wf-panel-links',
      request: '.wf-top-bar',
    }).flatMap(([name, selector]) =>
      [...document.querySelectorAll(selector)].map((part) => ({
        name,
        box: part.getBoundingClientRect(),
      })),
    );
    // On a phone the map lies over the page, which keeps its place below it.
    const phone = innerWidth < 768;
    const seen = parts.filter(
      ({ name }) => !phone || !['panel', 'links', 'request'].includes(name),
    );
    seen.forEach((a, i) =>
      seen.slice(i + 1).forEach((b) => {
        const across = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const down = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (across > 0.5 && down > 0.5) found.push(`${a.name} and ${b.name}`);
      }),
    );
    for (const { name, box } of seen.filter(({ name }) => /card|pill|bar|marker/.test(name))) {
      const inside =
        box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      if (!inside) found.push(`${name} is not in the window`);
    }
    const names = seen.map(({ name }) => name);
    for (const name of ['card', 'pill', 'bar', 'marker']) {
      if (!names.includes(name)) found.push(`no ${name}`);
    }
    const map = document.querySelector('.map-area')?.getBoundingClientRect();
    if (map?.width !== innerWidth || map.height !== innerHeight) found.push('the map is not all');
    if (!phone && document.documentElement.scrollHeight > innerHeight) found.push('page too tall');
    const labels = [...document.querySelectorAll('.wf-preview-label')]
      .filter((label) => getComputedStyle(label).opacity !== '0')
      .map((label) => label.getBoundingClientRect());
    labels.slice(1).forEach((box, i) => {
      if (box.left < (labels[i]?.right ?? 0)) found.push('two names in the bar');
    });
    return found;
  }, when);

for (const [width, height] of [...WINDOWS, [390, 844] as const]) {
  test(`stands clear at a stop and at the destination, ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    await previewButton(page).click();
    expect(await lookAt(page, 'Stop 1')).toEqual([]);
    await expect(bar(page)).toContainText('Previewing your route · 2 of 3');
    expect(await lookAt(page, 'Destination')).toEqual([]);
    await expect(bar(page)).toContainText('3 of 3');
    // It ends by itself, and everything is back.
    await expect(previewButton(page)).toBeFocused();
    await expect(page.getByRole('button', { name: 'Review trip' })).toBeInViewport({ ratio: 1 });
  });
}

test('puts the panel out of reach of the keyboard, and gives it back as it was', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page);
  const body = page.locator('.wf-planning-body');
  await body.evaluate((element) => element.scrollTo(0, 90));
  await previewButton(page).press('Enter');
  const skip = page.getByRole('button', { name: 'Skip preview' });
  await expect(skip).toBeFocused();
  // What a screen reader gets, from the browser itself: roles do not know `inert` in Playwright.
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const buttons = nodes
    .filter(({ ignored, role }) => !ignored && role?.value === 'button')
    .map(({ name }) => String(name?.value));
  expect(buttons).toEqual(expect.arrayContaining([`Back to plan · ${MALL}`, 'Skip preview']));
  for (const name of ['Review trip', 'History', 'Preferences', 'Edit']) {
    expect(buttons).not.toContain(name);
  }
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('main') ?? null)).toBeNull();
  }
  await page.keyboard.press('Escape');
  await expect(previewButton(page)).toBeFocused();
  await standStill(page);
  expect(await body.evaluate((element) => element.scrollTop)).toBe(90);
  await expect(page.getByRole('button', { name: 'Review trip' })).toBeInViewport({ ratio: 1 });
});

test('starts from Review and leads back there, with a touch of the map', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 });
  await open(page);
  await review(page);
  await standStill(page);
  await previewButton(page).click();
  await expect(bar(page)).toBeVisible();
  await page.mouse.click(1200, 300);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm and start' })).toBeInViewport({
    ratio: 1,
  });
  await expect(page.getByText('Review your trip')).toBeVisible();
});

test('ends when the size of the window changes in the middle', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 });
  await open(page);
  await previewButton(page).click();
  await expect(page.locator('.wf-place-card')).toContainText(GAS, { timeout: 10_000 });
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator('.wf-planning-card')).toBeInViewport({ ratio: 1 });
  await expect(previewButton(page)).toBeVisible();
});
