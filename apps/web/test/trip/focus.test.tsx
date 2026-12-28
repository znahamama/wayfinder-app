// @vitest-environment jsdom
// A trip takes the focus once, when it opens. Nothing that happens during the trip moves it again.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NavigationView } from '@wayfinder/shared';
import { fuelCafePlan } from '../fixtures/increment2';
import {
  OTHER,
  fakeDevice,
  fakeServer,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  route,
  text,
  unmountApp,
  view,
} from '../navigationHelpers';
import { pickStart, plan, planningApi } from '../planning/planningHelpers';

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

let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(() => {
  unmountApp();
  vi.restoreAllMocks();
});
const section = () => document.querySelector<HTMLElement>('.wf-trip');
const onTrip = () => section() !== null && document.activeElement === section();
/** Counts how often a trip section was given the focus. */
function countFocus() {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  return () => focus.mock.contexts.filter((e) => (e as Element).matches('.wf-trip')).length;
}

it('after "Confirm and start"', async () => {
  fakeServer('confirmed');
  const onTrips = globalThis.fetch;
  planningApi(fuelCafePlan());
  const onPlanning = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    (path.startsWith('/api/v1/trips') ? onTrips : onPlanning)(path, init),
  );
  mountApp();
  await pickStart();
  await plan('to the mall');
  await press('Review trip');
  await press('Confirm and start');
  expect(onTrip()).toBe(true);
});

it('after "Start trip" from History, and it stays when the trip has loaded and starts', async () => {
  const server = fakeServer('confirmed');
  let loaded: (nav: NavigationView) => void = () => undefined;
  const nav = server.nav;
  server.onGet = () => new Promise((resolve) => (loaded = resolve));
  const times = countFocus();
  mountApp();
  await openTrip('Start trip');
  expect(section()?.textContent).toContain('Loading…');
  expect(onTrip()).toBe(true);
  server.onGet = () => server.nav;
  loaded(nav);
  await pass();
  expect(text()).toContain('Starting from your current location');
  await device.fix(47.5);
  expect(text()).toContain('Add a stop');
  expect(onTrip()).toBe(true);
  expect(times()).toBe(1);
});

it('never again on a position, a reroute or an arrival', async () => {
  const server = fakeServer('active');
  const times = countFocus();
  mountApp();
  await openTrip('Open navigation');
  const menu = document.querySelector<HTMLElement>('[aria-label="More trip actions"]');
  act(() => menu?.focus());
  let lat = 47.5;
  for (const patch of [
    {},
    { routeRevision: 2, route: route(2) },
    { arrived: true, arrivedBy: 'location' as const },
  ]) {
    server.onSample = (sample) => {
      server.nav = view({ ...server.nav, ...patch, lastSeq: sample.seq });
      return server.nav;
    };
    await device.fix((lat += 0.001));
    await pass(3_000);
  }
  expect(text()).toContain('Continue');
  expect(times()).toBe(1);
  expect(onTrip()).toBe(false);
  // Under way, arrived and done: the map has the whole window, and the trip is a layer over it.
  expect(document.querySelector('.wf-shell--trip .wf-trip')).not.toBeNull();
});

it('leaves the focus in an open dialog', async () => {
  fakeServer('active');
  mountApp();
  await pass();
  const dialog = document.createElement('dialog');
  dialog.open = true;
  const inside = document.createElement('button');
  dialog.append(inside);
  document.body.append(dialog);
  await press('History');
  const row = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.includes('the mall'),
  );
  act(() => row?.click());
  await pass();
  inside.focus();
  await press('Open navigation');
  expect(section()).not.toBeNull();
  expect(document.activeElement).toBe(inside);
});

it('keeps the focus when another trip turns out to be active', async () => {
  const server = fakeServer('confirmed');
  server.onStart = () => refusal(409, 'another_trip_active', { tripId: OTHER });
  mountApp();
  await openTrip('Start trip');
  await device.fix(47.5);
  expect(text()).toContain('Another trip is active');
  expect(onTrip()).toBe(true);
});

it('is called "Trip" from the moment it opens until it is over', async () => {
  const server = fakeServer('active');
  let loaded: (nav: NavigationView) => void = () => undefined;
  const nav = server.nav;
  server.onGet = () => new Promise((resolve) => (loaded = resolve));
  mountApp();
  await openTrip('Open navigation');
  const first = section();
  expect(first?.getAttribute('aria-label')).toBe('Trip');
  server.onGet = () => server.nav;
  loaded(nav);
  await pass();
  await press('More trip actions');
  await press('Cancel trip');
  await press('Yes, cancel trip');
  expect(text()).toContain('Trip cancelled');
  expect(section()).toBe(first);
  expect(section()?.getAttribute('aria-label')).toBe('Trip');
});
