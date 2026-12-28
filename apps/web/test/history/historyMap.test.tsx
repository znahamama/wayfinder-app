// @vitest-environment jsdom
// The map beside History. It has no route of the trips in the list, so it shows none.
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { winnerWithAlternatives } from '../fixtures/increment2';
import {
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  text,
  unmountApp,
} from '../navigationHelpers';
import { pickStart, plan, planningApi } from '../planning/planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());

type Handler = (path: string, init?: RequestInit) => Promise<Response>;
beforeEach(() => {
  fakeDevice();
  fakeServer('confirmed');
  const onTrips = globalThis.fetch as unknown as Handler;
  planningApi(winnerWithAlternatives());
  const onPlanning = globalThis.fetch as unknown as Handler;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    path.startsWith('/api/v1/trips') ? onTrips(path, init) : onPlanning(path, init),
  );
});
afterEach(unmountApp);

const lines = () => document.querySelectorAll('[data-map] [data-line]').length;
const markers = () => document.querySelectorAll('[data-map] [data-at]').length;

it('never shows the route of the plan behind it, and the plan has its route again after it', async () => {
  mountApp();
  await pickStart();
  await plan('Avalon Mall with a gas stop');
  const [before, places] = [lines(), markers()];
  expect(before).toBeGreaterThan(0);

  await press('History');
  expect([lines(), markers()]).toEqual([0, 0]);
  const row = document.querySelector<HTMLButtonElement>('button.wf-trip-row');
  act(() => row?.click());
  await pass();
  expect(text()).toContain('Puffin Plaza Mall'); // another trip than the plan
  expect([lines(), markers()]).toEqual([0, 0]);

  await press('Back to planning');
  expect([lines(), markers()]).toEqual([before, places]);
  // Preferences is not about a trip: the plan stays beside it.
  await press('Preferences');
  expect(lines()).toBe(before);
});

it('opens a trip of the list at the top, and the list again after it', async () => {
  mountApp();
  await press('History');
  const page = document.documentElement;
  page.scrollTop = 300;
  act(() => document.querySelector<HTMLButtonElement>('button.wf-trip-row')?.click());
  await pass();
  expect(hasButton('Delete trip')).toBe(true);
  expect(page.scrollTop).toBe(0);
  page.scrollTop = 300;
  await press('Back to the list');
  expect(hasButton('Delete trip')).toBe(false);
  expect(page.scrollTop).toBe(0);
});

it('nor the route of the trip that was open before it', async () => {
  fakeServer('active');
  mountApp();
  await openTrip('Open navigation');
  expect(lines()).toBeGreaterThan(0);
  await press('History');
  expect([lines(), markers()]).toEqual([0, 0]);
  expect(hasButton('Delete all history')).toBe(true);
});
