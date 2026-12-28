// What a user does in several journeys. Everything is found by its role and its visible name.
import { NavigationView, TripChangeResponse, type TripChange } from '@wayfinder/shared';
import { positionOf } from '../apps/server/e2e/places.js';
import type { LatLng } from '../apps/server/src/maps/types.js';
import { expect } from './fixtures.js';
import type { Page } from '@playwright/test';

/** Where every journey starts, unless it is about the start. */
export const START = 'Codfish College';
export const MALL = 'Puffin Plaza Mall';
/** The gas station that the solver takes from START to MALL. */
export const GAS = 'Foghorn Gas';

/** Types the name and takes the suggestion. */
export async function chooseStart(page: Page): Promise<void> {
  await page.getByRole('combobox', { name: 'Search for a starting place' }).fill(START);
  await page.getByRole('option', { name: START }).click();
  await expect(page.getByRole('region', { name: 'Start' })).toContainText(START);
}

export async function ask(page: Page, request: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Describe your trip' }).fill(request);
  await page.getByRole('button', { name: 'Plan trip' }).click();
}

export const planHeading = (page: Page, destination: string) =>
  page.getByRole('heading', { name: new RegExp(`^Your trip to .*${destination}`) });

/** From the first page to a plan. */
export async function plan(page: Page, request: string): Promise<void> {
  await page.goto('/');
  await chooseStart(page);
  await ask(page, request);
  await expect(planHeading(page, MALL)).toBeVisible();
}

export async function review(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Review trip' }).click();
  await expect(page.getByText('Review your trip')).toBeVisible();
}

/**
 * Every place of a plan is open all day, as far as the page knows. The invented places have no hours,
 * so their cards have nothing to open. Only what the page reads is changed, and not the plan.
 */
export async function openAllDay(page: Page): Promise<void> {
  await page.route('**/api/v1/ai/plan-turn', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll(
      /"hours":"not_verified"/g,
      '"hours":"open_for_visit","openTimes":[{}]',
    );
    await route.fulfill({ response, body });
  });
}

/** The device is at `at` from now on, for the browser's own geolocation. */
export async function moveTo(page: Page, { lat, lng }: LatLng): Promise<void> {
  await page.context().setGeolocation({ latitude: lat, longitude: lng, accuracy: 10 });
}

/** A trip under way from START, over GAS to MALL. */
export async function startTrip(page: Page, request: string): Promise<void> {
  await page.context().grantPermissions(['geolocation']);
  await moveTo(page, positionOf(START));
  await plan(page, request);
  await review(page);
  await page.getByRole('button', { name: 'Confirm and start' }).click();
  await expect(trip(page).getByRole('heading', { name: GAS })).toBeVisible();
}

/**
 * Waits until the page stands still: no animation runs, and what can be pressed or read has the same
 * place in several frames. Before every test that compares the places of two parts.
 */
export async function standStill(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const FRAMES = 5;
    const nextFrame = () => new Promise((done) => requestAnimationFrame(done));
    const moves = () =>
      document
        .getAnimations()
        .some(
          ({ playState, effect }) =>
            playState === 'running' && effect?.getComputedTiming().iterations !== Infinity,
        );
    const places = () =>
      [...document.querySelectorAll('button, input, select, textarea, h1, h2, h3, li, p')]
        .map((part) => part.getBoundingClientRect())
        .map(({ x, y, width, height }) => [x, y, width, height].join())
        .join(' ');
    let before = '';
    for (let same = 0; same < FRAMES;) {
      await nextFrame();
      const now = places();
      same = now === before && !moves() ? same + 1 : 0;
      before = now;
    }
  });
}

export const trip = (page: Page) => page.getByRole('region', { name: 'Trip' });
export const progress = (page: Page) =>
  page.getByRole('list', { name: 'Trip progress' }).getByRole('listitem');

/** The next stop that the server proposes to add, with the exact times behind the card. */
export async function nextProposal(page: Page): Promise<TripChange> {
  const answered = await page.waitForResponse((response) => response.url().endsWith('/changes'));
  const answer = TripChangeResponse.parse(await answered.json());
  if (answer.kind !== 'proposal') throw new Error(`no proposal, but ${answer.kind}`);
  return answer.change;
}

/**
 * Moves the device and waits until the server has answered this very position. The app sends at most
 * one position every 3 s.
 */
export async function drive(page: Page, to: LatLng): Promise<NavigationView> {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const answered = page.waitForResponse((response) => {
    const request = response.request();
    if (request.method() !== 'POST' || !request.url().endsWith('/location')) return false;
    const sent = request.postDataJSON() as LatLng;
    return near(sent.lat, to.lat) && near(sent.lng, to.lng);
  });
  await moveTo(page, to);
  const response = await answered;
  expect(response.status()).toBe(200);
  return NavigationView.parse(await response.json());
}
