import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { START, chooseStart, plan, review, standStill, startTrip } from './steps.js';
import type { Page } from '@playwright/test';

// Google has its logo and its terms at the bottom of the map. There is no real map here, so this
// checks that nothing of ours reaches the lowest 40 px, whatever Google draws there.
const FREE_PX = 40;
/** Everything that floats over the map. */
const OVERLAYS =
  '.wf-shell--floating .wf-shell-panel, .wf-shell--planning .wf-planning-card, .wf-preview, ' +
  '.wf-shell--start .wf-shell-panel, .wf-shell--start .wf-hero, .wf-shell--start .wf-start-facts';
const WINDOWS = [
  [768, 1024],
  [1024, 768],
  [1280, 720],
  [1456, 827],
] as const;

for (const [width, height] of WINDOWS) {
  test(`nothing floats over the bottom of the map at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');

    const check = async () => {
      await standStill(page);
      const map = await page.locator('.wf-shell-map').boundingBox();
      if (!map) throw new Error('no map');
      expect([map.x, map.width]).toEqual([0, width]);
      const overlays = await page.locator(OVERLAYS).all();
      expect(overlays.length).toBeGreaterThan(0);
      const boxes = await Promise.all(overlays.map((overlay) => overlay.boundingBox()));
      for (const box of boxes) {
        if (box) expect(box.y + box.height).toBeLessThanOrEqual(map.y + map.height - FREE_PX);
      }
    };
    await expect(page.locator('.wf-shell--start')).toBeVisible();
    await check();
    // Also with the list of places open, and with all the parts of a trip made by hand.
    await page.getByRole('combobox', { name: 'Search for a starting place' }).fill(START);
    await expect(page.getByRole('option', { name: START })).toBeInViewport({ ratio: 1 });
    await check();
    await page.getByRole('button', { name: 'Pick stops yourself' }).click();
    await check();
    await plan(page, REQUESTS.gas);
    await check();
    await review(page);
    await check();
  });
}

/** So low that every panel is longer than the window. Start makes room before its card scrolls. */
const LOW = 480;
const LOW_START = 360;

/** The page has the height of the window, and what scrolls holds the words for a screen reader. */
async function expectNoLongerPage(page: Page, low = LOW, scrolls = true): Promise<void> {
  for (const [width, height] of WINDOWS) {
    for (const size of [
      { width, height },
      { width, height: low },
    ]) {
      await page.setViewportSize(size);
      await standStill(page);
      const found = await page.evaluate(() => {
        const panel = document.querySelector('.wf-shell-panel');
        const body = document.querySelector('.wf-shell-panel-body');
        const floats = document.querySelector('.wf-shell--floating') !== null;
        // On Start and with a plan: the part of the card that scrolls.
        const part =
          document.querySelector('.wf-shell--trip .wf-trip') ??
          document.querySelector('.wf-shell--planning .wf-planning-body') ??
          document.querySelector('.wf-shell--start .wf-start-column');
        const scroller = part ?? (floats ? body : panel);
        // The line for announcements and the request stand above that part, and never scroll.
        const words = [...((part ?? panel)?.querySelectorAll<HTMLElement>('.wf-sr-only') ?? [])];
        return {
          page: document.documentElement.scrollHeight,
          window: window.innerHeight,
          long: scroller !== null && scroller.scrollHeight > scroller.clientHeight,
          outside: words.filter(
            // Hidden with its view, an element has no offsetParent.
            ({ offsetParent }) => offsetParent !== null && !scroller?.contains(offsetParent),
          ).length,
        };
      });
      expect(found.page, `${width} x ${size.height}`).toBeLessThanOrEqual(found.window);
      expect(found.outside, `${width} x ${size.height}`).toBe(0);
      if (scrolls && size.height === low) expect(found.long, `${width} x ${low}`).toBe(true);
    }
  }
}

test('the page is never taller than the window with the panel over the map', async ({ page }) => {
  await plan(page, REQUESTS.gas);
  await expectNoLongerPage(page);
  await review(page);
  await expectNoLongerPage(page);
});

test('the page is never taller than the window during a trip', async ({ page }) => {
  await startTrip(page, REQUESTS.gas);
  await expect(page.locator('.wf-shell--trip')).toBeVisible();
  // There is no long panel here: only a card or a window that needs it scrolls (tripLayout.spec.ts).
  await expectNoLongerPage(page, LOW, false);
});

test('the page is never taller than the window on Start', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.wf-shell--start')).toBeVisible();
  await expectNoLongerPage(page, LOW_START);
  await chooseStart(page);
  await expectNoLongerPage(page, LOW_START);
});

test('a confirmation stands in the middle of the window', async ({ page }) => {
  await startTrip(page, REQUESTS.gas);
  for (const [width, height] of WINDOWS) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: 'More trip actions' }).click();
    await page.getByRole('menuitem', { name: 'Cancel trip' }).click();
    const dialog = page.getByRole('dialog', { name: 'Cancel this trip?' });
    await standStill(page);
    const box = await dialog.boundingBox();
    if (!box) throw new Error('no dialog');
    expect(Math.abs(box.x + box.width / 2 - width / 2), `${width} px`).toBeLessThanOrEqual(1);
    expect(Math.abs(box.y + box.height / 2 - height / 2), `${width} px`).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
});
