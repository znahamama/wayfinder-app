// @vitest-environment jsdom
// The way home: the wordmark and "Plan another trip" lead to "Where to?" with the request and the
// start kept, never away from a trip that is not over. A trip that is over is never offered again.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { fuelCafePlan, mallClarification, winnerWithAlternatives } from '../fixtures/increment2';
import {
  isDriving,
  TRIP,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  pass,
  press,
  text,
  unmountApp,
  view,
  type FakeServer,
} from '../navigationHelpers';
import { composer, pickPlace, pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const HOME = 'Wayfinder, back to start';
const REQUEST = 'Avalon Mall with a gas stop';
let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(unmountApp);

type Handler = (path: string, init?: RequestInit) => Promise<Response>;
/** Both fake servers in one: trips from one, planning from the other. */
function servers(answer: PlanTurnResponse) {
  const trips: FakeServer = fakeServer('confirmed');
  const onTrips = globalThis.fetch as unknown as Handler;
  const api = planningApi(answer);
  const onPlanning = globalThis.fetch as unknown as Handler;
  const held = {
    rerank: null as Promise<Response> | null,
    confirm: null as Promise<Response> | null,
  };
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (path.startsWith('/api/v1/trips')) return onTrips(path, init);
    if (path.endsWith('/rerank') && held.rerank) return held.rerank;
    if (path.endsWith('/confirm') && held.confirm) return held.confirm;
    if (path.endsWith('/routes/preview'))
      return Promise.resolve(Response.json(fuelCafePlan().route));
    if (path.endsWith('/proposals')) {
      const { proposalId, planDigest, expiresAt } = fuelCafePlan();
      return Promise.resolve(Response.json({ proposalId, planDigest, expiresAt }));
    }
    return onPlanning(path, init);
  });
  return { api, trips, held };
}
const later = () => {
  let answer: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => (answer = resolve));
  return { promise, answer: (body: object) => (answer(Response.json(body)), pass()) };
};

async function start(answer: PlanTurnResponse = fuelCafePlan()) {
  const all = servers(answer);
  mountApp();
  await pickStart();
  return all;
}
const wordmark = () => document.querySelector('.wf-wordmark');
const shown = (selector: string) => {
  const found = document.querySelector(selector);
  return found !== null && found.closest('[hidden]') === null;
};
function expectHome(): void {
  const title = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'Where to?');
  expect(title?.closest('[hidden]')).toBeNull();
  expect(document.activeElement).toBe(title);
  expect(composer()?.value).toBe(REQUEST);
  expect(document.querySelector('.wf-origin-summary')?.textContent).toContain(
    'Memorial University',
  );
  expect(shown('.wf-plans')).toBe(false);
  expect(text()).not.toContain('Trip saved');
  expect(hasButton('Start trip')).toBe(false);
  expect(wordmark()?.tagName).toBe('P');
}

it('is plain text on Start, where it would do nothing', async () => {
  await start();
  expect(wordmark()?.tagName).toBe('P');
  expect(wordmark()?.textContent).toBe('wayfinder');
});

it('leads home from a clarification, the plans, Review and a saved trip', async () => {
  for (const [answer, steps] of [
    [mallClarification(), []],
    [winnerWithAlternatives(), []],
    [fuelCafePlan(), ['Review trip']],
    [fuelCafePlan(), ['Review trip', 'Save for later']],
  ] as const) {
    await start(answer);
    await plan(REQUEST);
    for (const step of steps) await press(step);
    await press(HOME);
    expectHome();
    unmountApp();
  }
});

it('drops a plan and a ranking that are still on their way', async () => {
  const { api, held } = await start(winnerWithAlternatives());
  const turn = later();
  const usual = api.answer;
  api.answer = () => turn.promise;
  await plan(REQUEST);
  expect(text()).toContain('Planning your trip');
  await press(HOME);
  await turn.answer(winnerWithAlternatives());
  expectHome();

  api.answer = usual;
  await press('Plan trip');
  const ranking = later();
  held.rerank = ranking.promise;
  const select = document.querySelector<HTMLSelectElement>('.wf-optimize select');
  act(() => {
    if (select) select.value = 'shortest_distance';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(text()).toContain('Ranking the plans again…');
  await press(HOME);
  await ranking.answer(fuelCafePlan());
  expectHome();
});

it('leads home from History, over the start and over plans', async () => {
  await start();
  await press('History');
  await press(HOME);
  expect(document.activeElement?.textContent).toBe('Where to?');
  await plan(REQUEST);
  await press('History');
  await press(HOME);
  expectHome();
});

it('does nothing while the trip is being saved', async () => {
  const { held } = await start();
  await plan(REQUEST);
  await press('Review trip');
  const confirm = later();
  held.confirm = confirm.promise;
  await press('Save for later');
  expect(hasButton('Saving…')).toBe(true);
  expect(wordmark()?.tagName).toBe('P');
  await confirm.answer({ tripId: TRIP, revision: 1, status: 'confirmed' });
  expect(text()).toContain('Trip saved');
  await press(HOME);
  expectHome();
});

/** Plans, saves and starts a trip, and leaves it under way. */
async function drive() {
  const all = await start();
  await plan(REQUEST);
  await press('Review trip');
  await press('Save for later');
  await press('Start trip');
  expect(wordmark()?.tagName).toBe('P'); // saved, and not started yet
  await device.fix(47.5);
  expect(isDriving()).toBe(true);
  expect(wordmark()?.tagName).toBe('P');
  return all;
}
async function end(): Promise<void> {
  await press('More trip actions');
  await press('Complete trip');
  await press('Yes, complete trip');
  await pass();
  expect(text()).toContain('You made it to');
}

it('leads home from Done, and so does "Plan another trip"', async () => {
  for (const way of [HOME, 'Plan another trip']) {
    await drive();
    await end();
    await press(way);
    expectHome();
    unmountApp();
    device = fakeDevice();
  }
});

it('leads home from "Trip saved" with its own button', async () => {
  await start();
  await plan(REQUEST);
  await press('Review trip');
  await press('Save for later');
  expect(text()).toContain('Trip saved');
  await press('Plan another trip');
  expectHome();
});

it('leads home from a Done trip that was opened over other plans', async () => {
  const { trips } = await start();
  await plan(REQUEST);
  trips.nav = view({ status: 'completed', nextStop: null, eta: null });
  await press('History');
  const row = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.includes('the mall'),
  );
  act(() => row?.click());
  await pass();
  await press('Start trip');
  await press('Plan another trip');
  expectHome();
});

it('goes back from History to the plans, but never to "Trip saved" of an ended trip', async () => {
  await start();
  await plan(REQUEST);
  await press('History');
  await press('Back to planning');
  expect(shown('.wf-plans')).toBe(true);
  unmountApp();

  device = fakeDevice();
  await drive();
  await end();
  await press('See your trips');
  await press('Back to planning');
  expect(text()).toContain('Where to?');
  expect(text()).not.toContain('Trip saved');
  expect(hasButton('Start trip')).toBe(false);
  expect(composer()?.value).toBe(REQUEST);
});

it('still shows "Trip saved" for a trip that has not ended', async () => {
  await start();
  await plan(REQUEST);
  await press('Review trip');
  await press('Save for later');
  await press('Open history');
  await press('Back to planning');
  expect(text()).toContain('Trip saved');
  expect(hasButton('Start trip')).toBe(true);
});

it('does not offer an ended trip that was planned by hand either', async () => {
  await start();
  await press('Pick stops yourself');
  await pickPlace('Search for a destination', 'Avalon Mall');
  await press('Confirm trip');
  expect(text()).toContain('Trip saved.');
  await press('Start trip');
  await device.fix(47.5);
  await end();
  await press('Plan another trip');
  expect(document.activeElement?.textContent).toBe('Where to?');
  expect(text()).not.toContain('Trip saved');
  expect(hasButton('Start trip')).toBe(false);
  expect(text()).toContain('Your route');
});
