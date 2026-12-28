// @vitest-environment jsdom
// What a reload of the tab brings back: the trip on screen, or the words for the next one. With the
// real reload of a browser in e2e/reload.spec.ts.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fuelCafePlan } from './fixtures/increment2';
import {
  isDriving,
  TRIP,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  reloadApp,
  sent,
  text,
  unmountApp,
  type FakeServer,
} from './navigationHelpers';
import {
  composer,
  pickPlace,
  pickStart,
  plan,
  planningApi,
  type,
} from './planning/planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', ''); // no map, so Google's logo is needed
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
  vi.restoreAllMocks();
  unmountApp();
});

const stored = () => ({ ...sessionStorage });
const tripShown = () => document.querySelector('.wf-trip') !== null;
const CARD = 'is still running';
const card = () =>
  [...document.querySelectorAll('.wf-banner')].find((b) => b.textContent.includes(CARD)) ?? null;
const blockStorage = () => {
  const blocked = () => {
    throw new Error('SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
};
/** The trip list is the first request that each test changes. */
function onList(answer: () => Response | Promise<Response>): void {
  const others = globalThis.fetch.bind(globalThis);
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    path === '/api/v1/trips' ? Promise.resolve(answer()) : others(path, init),
  );
}

describe('a trip under way', () => {
  it('is open again after a reload, by itself, and is followed again', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await device.fix(47.5);
    expect(stored()).toEqual({ 'wayfinder.trip': TRIP });

    reloadApp();
    expect(tripShown()).toBe(true);
    await pass();
    expect(isDriving()).toBe(true);
    const before = sent(server, 'location').length;
    await pass(3_000);
    await device.fix(47.6);
    expect(sent(server, 'location').length).toBe(before + 1);
    // Again: what was kept is still kept.
    reloadApp();
    expect(tripShown()).toBe(true);
  });

  it('is not opened by a tab that shows something else: there Start leads to it', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await press('History');
    expect(stored()).toEqual({});
    reloadApp();
    await pass();
    expect(tripShown()).toBe(false);
    expect(card()?.textContent).toContain('Your trip to the mall is still running');
    await press('Continue trip');
    expect(tripShown()).toBe(true);
    expect(isDriving()).toBe(true);
    expect(stored()).toEqual({ 'wayfinder.trip': TRIP });
    // It is not kept behind the trip: it would be old news on the way back.
    expect(card()).toBeNull();
  });

  it('stands on top of Start, and with a name from Google also has its logo without a map', async () => {
    fakeServer('active');
    const trip = {
      id: TRIP,
      createdAt: '2026-12-19T19:00:00.000Z',
      status: 'active',
      destinationLabel: 'the mall',
      destinationName: 'Avalon Mall',
      stopCount: 1,
    };
    const older = { ...trip, id: `${TRIP.slice(0, -1)}0`, status: 'completed' };
    onList(() =>
      Response.json({ trips: [older, trip], timeZone: 'America/St_Johns', nextCursor: null }),
    );
    mountApp();
    await pass();
    expect(card()?.querySelector('q')?.textContent).toBe('Avalon Mall');
    // Above the title, and not in the card of the request.
    const first = document.querySelector('.wf-hero')?.firstElementChild;
    expect(first?.contains(card())).toBe(true);
    expect(first?.querySelector('.wf-maps-logo')).not.toBeNull();
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['the server is not there', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server refuses', () => refusal(429, 'rate_limited')],
  ])('shows nothing on Start when %s', async (_, answer) => {
    fakeServer('active');
    mountApp();
    await pass();
    expect(card()).not.toBeNull();
    onList(answer);
    reloadApp();
    await pass();
    expect(card()).toBeNull();
    expect(document.querySelector('.wf-start-column [role=alert]')).toBeNull();
  });

  it('that is over is neither opened nor offered', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await press('More trip actions');
    await press('Cancel trip');
    await press('Yes, cancel trip');
    expect(stored()).toEqual({});
    await press('Plan another trip');
    expect(card()).toBeNull();
    reloadApp();
    await pass();
    expect(tripShown()).toBe(false);
    expect(card()).toBeNull();
  });

  it('that is gone by then leaves a way on, and is not tried again', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    const others = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path.endsWith('/navigation')
        ? Promise.resolve(refusal(404, 'trip_not_found'))
        : others(path, init),
    );
    reloadApp();
    await pass();
    expect(text()).toContain('This trip no longer exists.');
    expect(stored()).toEqual({});
    await press('Back to planning');
    expect(text()).toContain('Where to?');
  });

  it('is only opened by an ID, and works without storage', async () => {
    fakeServer('active');
    sessionStorage.setItem('wayfinder.trip', '../me');
    mountApp();
    expect(tripShown()).toBe(false);
    unmountApp();

    fakeServer('active');
    blockStorage();
    mountApp();
    await openTrip('Open navigation');
    expect(isDriving()).toBe(true);
  });
});

describe('the words for the next trip', () => {
  const REQUEST = 'Avalon Mall with a gas stop';
  const LINE = 'Your words are back. Set the start again: a reload does not keep it.';
  async function start() {
    const api = planningApi(fuelCafePlan());
    mountApp();
    await pickStart();
    return api;
  }

  it('are there after a reload. The start and the plan are not, and one line says so', async () => {
    await start();
    expect(text()).not.toContain(LINE);
    await plan(REQUEST);
    expect(hasButton('Review trip')).toBe(true);
    expect(stored()).toEqual({ 'wayfinder.request': REQUEST });

    reloadApp();
    await pass();
    expect(composer()?.value).toBe(REQUEST);
    expect(document.querySelector('.wf-origin-summary')?.textContent).toBe('');
    expect(hasButton('Review trip')).toBe(false);
    expect(text()).toContain(LINE);
    await pickStart();
    expect(text()).not.toContain(LINE);
    await press('Plan trip');
    expect(hasButton('Review trip')).toBe(true);
  });

  it('go when the user empties the field', async () => {
    await start();
    type(composer(), REQUEST);
    type(composer(), '');
    expect(stored()).toEqual({});
    reloadApp();
    expect(composer()?.value).toBe('');
    expect(text()).not.toContain(LINE);
  });

  it('go when the trip is confirmed, and come back with the next request', async () => {
    await start();
    await plan(REQUEST);
    await press('Review trip');
    expect(stored()).toEqual({ 'wayfinder.request': REQUEST });
    await press('Save for later');
    expect(text()).toContain('Trip saved');
    expect(stored()).toEqual({});
    // The same words are still on the page, and are asked again.
    await press('Plan another trip');
    expect(stored()).toEqual({});
    await press('Plan trip');
    expect(stored()).toEqual({ 'wayfinder.request': REQUEST });
  });

  it('stay when the trip could not be confirmed', async () => {
    await start();
    await plan(REQUEST);
    await press('Review trip');
    const others = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path.endsWith('/confirm')
        ? Promise.resolve(refusal(500, 'internal_error'))
        : others(path, init),
    );
    await press('Save for later');
    expect(stored()).toEqual({ 'wayfinder.request': REQUEST });
  });

  it('go with "Delete all my data"', async () => {
    const server: FakeServer = fakeServer('confirmed');
    mountApp();
    type(composer(), REQUEST);
    const others = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? Promise.resolve(new Response(null, { status: 204 }))
        : others(path, init),
    );
    const here = window.location;
    const reload = vi.fn(() => expect(stored()).toEqual({}));
    Object.defineProperty(window, 'location', {
      value: { ...here, reload },
      configurable: true,
    });
    await press('History');
    expect(text()).toContain('Delete all my data');
    await press('Delete all my data');
    expect(text()).toContain('the words you typed for a trip in this tab');
    await press('Delete');
    expect(reload).toHaveBeenCalledOnce();
    expect(stored()).toEqual({});
    expect(server.requests.length).toBeGreaterThan(0);
    Object.defineProperty(window, 'location', { value: here, configurable: true });
  });

  it.each(['Take me to 47.5738, -52.7353 and get gas', 'Take me to 47° 34′ N, 52° 44′ W'])(
    'are not kept with a position in them: %s',
    async (request) => {
      await start();
      type(composer(), REQUEST);
      type(composer(), request);
      expect(stored()).toEqual({});
      expect(composer()?.value).toBe(request);
    },
  );

  it('are kept with other numbers in them', async () => {
    await start();
    const request = 'Avalon Mall by 4:30, at most 2.5 km of detour';
    type(composer(), request);
    expect(stored()).toEqual({ 'wayfinder.request': request });
  });

  it('hold nothing of the start, the plan or Google', async () => {
    await start();
    await pickPlace('Search for a destination', 'Avalon Mall');
    await plan('to the mall');
    expect(stored()).toEqual({ 'wayfinder.request': 'to the mall' });
    expect({ ...localStorage }).toEqual({});
  });

  it('can still be typed when nothing can be stored', async () => {
    blockStorage();
    await start();
    await plan(REQUEST);
    expect(hasButton('Review trip')).toBe(true);
  });
});
