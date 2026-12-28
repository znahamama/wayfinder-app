// @vitest-environment jsdom
// [DEST-1] A trip that leaves at 11:50 PM: every arrival and leave time after midnight says its day,
// in every place that shows one, and the times before midnight stay as they were.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { NavigationView } from '@wayfinder/shared';
import { etaText } from '../../src/navigationBanners';
import { RouteSummary } from '../../src/RouteSummary';
import { TripTiming } from '../../src/trip/TripBar';
import type { Journey } from '../../src/useJourney';
import {
  fuelCafePlan,
  noFeasiblePlan,
  tripViewArrived,
  winnerWithAlternatives,
} from '../fixtures/increment2';
import { bubbles } from '../map/mapMock';
import { mountApp, press, unmountApp } from '../navigationHelpers';
import { cleanup, render } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());
afterEach(() => {
  unmountApp();
  cleanup();
});

const ISO = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/g;
/** The fixtures leave at 3:30 PM on Saturday 19 December. This moves every time in them. */
const later = <T,>(value: T, minutes = 500): T =>
  JSON.parse(
    JSON.stringify(value).replace(ISO, (iso) =>
      new Date(Date.parse(iso) + minutes * 60_000).toISOString(),
    ),
  ) as T;
const all = (selector: string) =>
  [...document.querySelectorAll(selector)].map((element) => element.textContent);
/** A time after midnight that does not say its day. */
const BARE = /(?<!Sun )12:\d\d AM/;

async function show(answer: Parameters<typeof planningApi>[0]) {
  planningApi(answer);
  mountApp();
  await pickStart();
  await plan('Avalon Mall with a gas stop and a coffee');
}

it('says the day in the summary, the itinerary and Review', async () => {
  await show(later(fuelCafePlan()));
  expect(all('.wf-number-arrival dd')).toEqual(['Sun 12:16 AM NT']);
  expect(all('.wf-trip-time')).toEqual(['26 min']);
  expect(all('.wf-stop-times')).toEqual([
    '11:54 PM to Sun 12:01 AM',
    'Sun 12:04 to 12:14 AM',
    'Arrive Sun 12:16 AM',
  ]);
  const heard = all('.wf-itinerary .wf-sr-only').join(' ');
  expect(heard).toContain('arrive 11:54 PM NT');
  expect(heard).toContain('leave Sun 12:01 AM NT');
  expect(heard).toContain('arrive Sun 12:16 AM NT');
  expect(heard).not.toMatch(BARE);
  await press('Review trip');
  expect(all('.wf-review-time')).toEqual([
    '11:50 PM',
    '11:54 PM to Sun 12:01 AM',
    'Sun 12:04 to 12:14 AM',
    'Sun 12:16 AM',
  ]);
  const read = all('.wf-review-name').join(' ');
  expect(read).toContain('arrive Sun 12:16 AM NT');
  expect(read).not.toMatch(BARE);
  expect(all('.wf-number-arrival dd')).toEqual(['Sun 12:16 AM NT']);
});

it('says the day in the list, the titles of the bubbles and the announcement', async () => {
  await show(later(winnerWithAlternatives()));
  expect(all('.wf-plan-row')).toHaveLength(3);
  for (const row of all('.wf-plan-row')) expect(row).toMatch(/, arrives Sun 12:\d\d AM NT$/);
  expect(bubbles()).toHaveLength(3);
  for (const bubble of bubbles()) {
    expect(bubble.textContent).toMatch(/^2\d min$/);
    expect(bubble.title).toMatch(/arrives Sun 12:\d\d AM NT$/);
  }
  act(() => document.querySelectorAll<HTMLButtonElement>('[role=radio]')[2]?.click());
  expect(document.getElementById('wf-announce')?.textContent).toMatch(/arrives Sun 12:\d\d AM NT/);
});

it('says the day on the options when no plan fits', async () => {
  // Its option takes 13 minutes, so this one leaves at 11:55 PM.
  await show(later(noFeasiblePlan(), 505));
  expect(all('.wf-option-title')[0]).toMatch(/^Arrive at Sun 12:\d\d AM$/);
});

it('says the day on the route made by hand, but not when it was calculated', () => {
  const route = later(fuelCafePlan().route);
  const etaIso = new Date(Date.parse(route.computedAtIso) + 20 * 60_000).toISOString();
  const journey = {
    picks: { origin: null, stop: null, destination: null },
    preview: { route: { ...route, etaIso }, proposal: null, stale: false, loading: false },
  } as unknown as Journey;
  render(<RouteSummary journey={journey} onOpenHistory={() => undefined} />);
  expect(all('.wf-route-arrival p')).toEqual(['Arrive Sun 12:10 AM NT, driving only']);
  expect(document.body.textContent).toContain('Calculated at 11:50 PM NT');
});

it('compares with the time of the ETA in the trip view', () => {
  const eta = {
    arrivalIso: '2026-12-20T03:40:00.000Z',
    asOfIso: '2026-12-20T03:20:00.000Z',
    drivingMinutes: 20,
    stopMinutes: 0,
    stopTimeUnknown: false,
    next: null,
  };
  const view: NavigationView = { ...tripViewArrived(), timeZone: 'America/St_Johns', eta };
  expect(etaText(view)).toBe('ETA Sun 12:10 AM NT (20 min driving, as of 11:50 PM NT)');
  // After midnight the ETA is of the same day again.
  const after = { ...eta, asOfIso: '2026-12-20T03:31:00.000Z' };
  expect(etaText({ ...view, eta: after })).toMatch(/^ETA 12:10 AM NT/);
  render(<TripTiming view={view} names={null} />);
  expect(all('.wf-trip-arrive > .wf-sr-only')).toEqual(['Final arrival Sun 12:10 AM NT']);
  expect(all('.wf-trip-arrive > .wf-trip-short')).toEqual(['Final arrival Sun 12:10 AM']);
});
