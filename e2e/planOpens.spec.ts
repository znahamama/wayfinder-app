import { REQUESTS } from '../apps/server/e2e/model.js';
import { expect, test } from './fixtures.js';
import { MALL, openAllDay, plan, planHeading, review } from './steps.js';

for (const [name, size] of [
  ['a short window', { width: 1280, height: 480 }],
  ['a phone', { width: 390, height: 844 }],
] as const) {
  test(`a new plan opens at the top, and Tab goes on from its heading: ${name}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openAllDay(page);
    await plan(page, REQUESTS.gas);

    const heading = planHeading(page, MALL);
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.wf-trip-time')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(page.getByRole('combobox', { name: 'Order' })).toBeFocused();
    await page.keyboard.press('Tab');
    // The plans to choose from are one stop, where there is more than one.
    const plans = page.getByRole('radiogroup', { name: /^Choose one of/ });
    if (await plans.isVisible()) {
      await expect(plans.getByRole('radio', { checked: true })).toBeFocused();
      await page.keyboard.press('Tab');
    }
    await expect(page.getByRole('button', { name: /^Details of stop 1/ })).toBeFocused();

    await review(page);
    await page.getByRole('button', { name: 'Back to plans' }).click();
    await expect(heading).toBeVisible();
    await expect(heading).not.toBeFocused();
  });
}
