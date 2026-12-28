// Where things stand during a trip, in a real browser over the small stand-in for Google's map: one
// card, its lines, the bar, the window "Add a stop" and the car, with the longest names. What the trip
// does is in trip.spec.ts. Here the browser is told what the API would say (fakeTrip.ts), so this needs
// neither the server nor the database.
import { arrivedAt, closureOf, openFakeTrip, stopOf, viewOf, type Names } from './fakeTrip.js';
import { WINDOWS } from './layout.js';
import { standStill } from './steps.js';
import { problems } from './tripPlaces.js';
import type { DeadlineStatus, NavigationView } from '@wayfinder/shared';
import { expect, test, type Page } from '@playwright/test';

const SIZES = [...WINDOWS, [390, 844]] as const;

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => {
    throw error;
  });
});

const addStop = (page: Page) => page.getByRole('button', { name: 'Add a stop' }).first();
async function propose(page: Page): Promise<void> {
  await addStop(page).click();
  await page.getByRole('textbox', { name: 'Which stop, and where?' }).fill('A pharmacy');
  await page.getByRole('button', { name: 'Find a stop' }).click();
  await expect(page.getByRole('button', { name: 'Add this stop' })).toBeVisible();
}

const LATE = {
  ...{ display: '5:00 PM NT today', status: 'late' as const, marginMinutes: -12 },
  worseAfterReroute: true,
};
const TROUBLE = { offRoute: true, notice: 'reroute_failed' as const, deadline: LATE };
const menu = (page: Page) => page.getByRole('button', { name: 'More trip actions' }).click();
const UNKNOWN = { ...viewOf().eta!, stopTimeUnknown: true };
/** Under way to a stop this far away. */
const next = (minutes: number, meters: number) => ({
  eta: { ...viewOf().eta!, next: { ...viewOf().eta!.next!, minutes, meters } },
});
const due = (
  status: DeadlineStatus,
  marginMinutes: number | null,
  display = '5:00 PM NT today',
) => ({
  deadline: { display, status, marginMinutes, worseAfterReroute: false },
});
const NEAR = next(1, 140);
const HOURS = next(72, 84_300);
const TOMORROW = '12:30 AM tomorrow NT';
const details = (page: Page) => page.locator('.wf-closure-card summary').click();
const NO_WAY = {
  offer: null,
  state: 'none' as const,
  canSearch: true,
  message: 'No way round was found. Each of the 3 routes checked goes through the closed part.',
};
const states: [string, Names, Partial<NavigationView>, ((page: Page) => Promise<void>)?][] = [
  ['the next stop', 'short', {}],
  ['the longest names', 'long', {}],
  ['the destination', 'long', { nextStop: stopOf(1, 'long'), stopsLeft: 1 }],
  ['two messages', 'long', TROUBLE],
  ['off the route', 'long', { offRoute: true }],
  ['an arrival with messages', 'long', { ...arrivedAt(0, 'long'), ...TROUBLE }],
  ['the last arrival', 'long', arrivedAt(1, 'long')],
  ['a closure', 'long', { closure: closureOf() }],
  ['a closure with messages', 'long', { closure: closureOf(), ...TROUBLE }],
  ['a closed road that was kept', 'long', { closure: closureOf({ state: 'kept', offer: null }) }],
  ['a stop whose time is not known', 'long', { eta: UNKNOWN, ...TROUBLE }],
  ['no deadline', 'short', { deadline: null }],
  ['near the stop', 'long', NEAR],
  [
    'near the stop, late, and a closure',
    'long',
    { ...NEAR, ...due('late', -72), closure: closureOf() },
  ],
  ['no position from the server', 'long', { waitingForLocation: true, eta: null }],
  ['more than an hour, due tomorrow', 'long', { ...HOURS, ...due('on_time', 75, TOMORROW) }],
  ['the deadline has passed', 'long', due('deadline_passed', -9)],
  [
    ...(['a deadline that is not checked', 'long'] as const),
    { ...due('unresolvable_time', null, '4:30 PM NT on another day'), eta: UNKNOWN },
  ],
  ['a closure with its details', 'long', { closure: closureOf() }, details],
  [
    'a way round is looked for',
    'long',
    { closure: closureOf({ offer: null, state: 'searching' }) },
  ],
  ['no way round', 'long', { closure: closureOf(NO_WAY) }],
  ['the menu near a stop', 'long', NEAR, menu],
  ['the menu', 'long', {}, menu],
  ['the menu with messages', 'long', TROUBLE, menu],
  ['the menu at a stop', 'long', arrivedAt(0, 'long'), menu],
  ['"Add a stop"', 'long', {}, (page) => addStop(page).click()],
  ['a proposal', 'long', {}, propose],
  ['a closure and "Add a stop"', 'long', { closure: closureOf() }, (page) => addStop(page).click()],
  ['a closure, messages and a proposal', 'long', { closure: closureOf(), ...TROUBLE }, propose],
  [
    'a closure, a message and a proposal',
    'long',
    { closure: closureOf(), offRoute: true },
    propose,
  ],
];

for (const [width, height] of SIZES) {
  test(`everything stands clear, ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const [what, names, patch, then] of states) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await openFakeTrip(page, viewOf(names, patch), names);
      await expect(page.locator('.wf-trip-bar')).toBeVisible();
      await standStill(page); // what comes later has to move the map again
      await then?.(page);
      const follows = patch.closure === undefined;
      expect.soft(await problems(page, { follows }), what).toEqual([]);
    }
  });

  test(`the end of a trip is one calm card, ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFakeTrip(page, viewOf('long', arrivedAt(1, 'long')), 'long');
    await page.getByRole('button', { name: 'Finish trip' }).click();
    await expect(page.getByRole('button', { name: 'Plan another trip' })).toBeInViewport({
      ratio: 1,
    });
    expect(await problems(page, { follows: false })).toEqual([]);
  });
}

test('on a phone the map ends above the sheet, and is as it was when that is closed', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFakeTrip(page, viewOf('short'));
  const height = () => page.evaluate(() => document.querySelector('.map-area')!.clientHeight);
  const car = async () => {
    const box = await page.locator('.wf-pin--position').boundingBox();
    return box && [Math.round(box.x), Math.round(box.y)];
  };
  await standStill(page);
  const before = [await height(), await car()];
  await addStop(page).click();
  await standStill(page);
  const sheet = await page.locator('.wf-trip-window').boundingBox();
  const map = await page.locator('.map-area').boundingBox();
  expect(Math.abs(map!.y + map!.height - sheet!.y)).toBeLessThan(1);
  expect(await height()).toBeLessThan(before[0] as number);
  await page.getByRole('button', { name: 'Close' }).click();
  await standStill(page);
  expect([await height(), await car()]).toEqual(before);
});

test('the names of the next stop and of the destination are always there, and apart', async ({
  page,
}) => {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    for (const [count, seq] of [
      ...[[2, 0] as const, [2, 1] as const, [3, 0] as const, [3, 1] as const],
      ...[[5, 0] as const, [5, 3] as const, [8, 6] as const, [8, 7] as const],
    ]) {
      const last = seq === count - 1;
      const next = { ...stopOf(last ? 1 : 0), seq };
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await openFakeTrip(page, viewOf('short', { stopCount: count, nextStop: next }));
      // The names come after the trip. With more than two stops this trip has none.
      const end = count === 2 ? 'Signal Hill' : 'Destination';
      await expect(page.locator('.wf-trip-progress')).toContainText(end);
      await standStill(page);
      const names = await page.evaluate(() =>
        [...document.querySelectorAll('.wf-trip-progress-label, .wf-trip-progress-ends span')]
          .filter((name) => name.checkVisibility() && name.childElementCount === 0)
          .map((name) => {
            const { left, right } = name.getBoundingClientRect();
            return { words: name.textContent, left, right };
          })
          .sort((a, b) => a.left - b.left),
      );
      const at = `${width} x ${height}, ${seq + 1} of ${count}`;
      const words = names.map((name) => name.words);
      if (count > 2) expect(words, at).toContain('Destination');
      expect(words, at).toContain(count === 2 ? ['Irving Oil', 'Signal Hill'][seq] : words.at(-1));
      if (!last && count > 2) expect(words, at).toContain(`Stop ${seq + 1}`);
      names.slice(1).forEach((name, i) => {
        expect(name.left, at).toBeGreaterThanOrEqual(names[i]!.right);
      });
    }
  }
});

test('the whole route fits between the card and the bar, and back to the car', async ({ page }) => {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await openFakeTrip(page, viewOf('short'));
    await page.getByRole('button', { name: 'Show whole route' }).click();
    await standStill(page);
    const free = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
      const pins = ['.wf-pin--stop', '.wf-pin--destination'].map((pin) => box(pin));
      const [top, bottom] = [box('.wf-trip-now')?.bottom ?? 0, box('.wf-trip-bar')?.top ?? 0];
      return pins.map((pin) => pin && pin.top >= top && pin.bottom <= bottom && pin.left >= 0);
    });
    expect(free, `${width} x ${height}`).toEqual([true, true]);
    await page.getByRole('button', { name: 'Re-centre' }).click();
    expect(await problems(page, { follows: true }), `${width} x ${height}`).toEqual([]);
  }
});

test('the keyboard goes through a trip as it is on the screen', async ({ page }) => {
  await openFakeTrip(page, viewOf('short', { closure: closureOf() }));
  await expect(page.getByRole('button', { name: 'Take the way round' })).toBeVisible();
  const order: string[] = [];
  await page.getByRole('button', { name: 'History' }).focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(() => {
      const { activeElement: at } = document;
      return at?.closest('.wf-trip') && at.matches('button')
        ? at.getAttribute('aria-label') || at.textContent
        : null;
    });
    if (name && !order.includes(name)) order.push(name);
  }
  expect(order).toEqual([
    ...['Take the way round', 'Keep my route'],
    ...['Add a stop', 'More trip actions'],
  ]);
  // "Details" is a summary and not a button: it is after the buttons of its card.
  await page.getByRole('button', { name: 'Keep my route' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.wf-closure-card summary')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Figures of 4:00 PM NT.')).toBeVisible();
});

test('what was not checked for a new stop is seen above the buttons', async ({ page }) => {
  for (const [width, height] of [
    [1440, 810],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await openFakeTrip(page, viewOf(), 'short');
    await propose(page);
    await standStill(page);
    for (const note of [
      'This route goes through the simulated closure.',
      'Not used for this stop, as you asked: your saved accessibility need.',
      'Not checked: the requirements of your first plan, and the hours of your other stops and the destination.',
    ]) {
      await expect(page.getByText(note, { exact: true }), `${width}: ${note}`).toBeInViewport({
        ratio: 1,
      });
    }
    await expect(page.getByRole('button', { name: 'Add this stop' })).toBeInViewport({ ratio: 1 });
  }
});

for (const [width, height] of SIZES) {
  test(`nothing in the bar moves when the route is left and found again, ${width} x ${height}`, async ({
    page,
  }) => {
    const ON_TIME = { ...due('on_time', 9), offRoute: false };
    await page.setViewportSize({ width, height });
    for (const [names, patch] of [
      ['short', ON_TIME],
      ['long', ON_TIME],
      ['short', { ...due('on_time', 75, TOMORROW), offRoute: false }],
    ] as const) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      const trip = await openFakeTrip(page, viewOf(names, patch), names);
      await expect(page.locator('.wf-trip-bar')).toBeVisible();
      const places = async () => {
        await standStill(page);
        return page.evaluate(() =>
          [
            ...['.wf-trip-bar', '.wf-trip-minutes', '.wf-trip-beside', '.wf-trip-due'],
            ...['.wf-trip-bar .wf-chip', '.wf-trip-final', '.wf-trip-progress'],
            ...['.wf-add-stop-place', '.wf-menu-anchor'],
          ].map((part) => {
            const box = document.querySelector(part)?.getBoundingClientRect();
            return [part, ...(box ? [box.x, box.y, box.width, box.height].map(Math.round) : [])];
          }),
        );
      };
      const move = async (offRoute: boolean, metres: number) => {
        trip.now({ offRoute });
        const here = viewOf().position!;
        await page.context().setGeolocation({
          ...{ latitude: here.lat + metres / 111_195, longitude: here.lng, accuracy: 10 },
        });
      };
      const minutes = page.locator('.wf-trip-minutes');
      const at = `${width} x ${height}, ${names}, ${JSON.stringify(patch)}`;
      const before = await places();
      await move(true, 1);
      await expect(minutes).toHaveClass(/--open/);
      expect(await places(), at).toEqual(before);
      await move(false, 2);
      await expect(minutes).not.toHaveClass(/--open/);
      expect(await places(), at).toEqual(before);
    }
  });
}

test('"Mark as arrived" comes into the bar and goes again, and nothing there moves', async ({
  page,
}) => {
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const trip = await openFakeTrip(page, viewOf('short', next(3, 770)));
    const mark = page.locator('.wf-trip-bar').getByRole('button', { name: 'Mark as arrived' });
    await expect(page.locator('.wf-trip-bar')).toBeVisible();
    const places = async () => {
      await standStill(page);
      return page.evaluate(() =>
        [
          ...['.wf-trip-bar', '.wf-trip-minutes', '.wf-trip-beside', '.wf-trip-due'],
          ...['.wf-trip-progress', '.wf-add-stop-place', '.wf-menu-anchor'],
        ].map((part) => {
          const { x, y } = document.querySelector(part)!.getBoundingClientRect();
          return [part, Math.round(x), Math.round(y)].join(' ');
        }),
      );
    };
    const move = async (to: Partial<NavigationView>, metres: number) => {
      trip.now(to);
      const here = viewOf().position!;
      await page.context().setGeolocation({
        ...{ latitude: here.lat + metres / 111_195, longitude: here.lng, accuracy: 10 },
      });
    };
    await expect(mark).toHaveCount(0);
    const before = await places();
    await move(next(3, 190), 1);
    await expect(mark).toBeVisible();
    expect(await places(), `${width} x ${height}`).toEqual(before);
    await move(next(3, 770), 2);
    await expect(mark).toHaveCount(0);
    expect(await places(), `${width} x ${height}`).toEqual(before);
  }
});
