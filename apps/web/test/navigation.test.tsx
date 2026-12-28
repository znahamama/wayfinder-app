// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GpsSample, LocationRequest } from '@wayfinder/shared';
import { bannersOf, deadlineText, etaText } from '../src/navigationBanners';
import { merge } from '../src/useNavigation';
import {
  askArrived,
  MALL_STOP,
  NEW_STOP,
  OTHER,
  TRIP,
  addStyles,
  etaInMenu,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  route,
  sent,
  text,
  unmountApp,
  view,
} from './navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false'); // a developer's .env may turn it on
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div data-testid="map">{props.children}</div>,
  AdvancedMarker: (props: { title: string; position: { lat: number } }) => (
    <i data-marker={props.title} data-lat={props.position.lat} />
  ),
  Polyline: (props: { path: unknown[] }) => <i data-line={props.path.length} />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

/** The eyebrow and the name of the trip card, the stop ahead. */
function nextStopCard(): { eyebrow?: string | null; name?: string | null } {
  const card = document.querySelector('.wf-trip-card');
  return {
    eyebrow: card?.querySelector('.wf-eyebrow')?.textContent,
    name: card?.querySelector('.wf-trip-name q')?.textContent,
  };
}
const buttonName = (b: Element) => b.getAttribute('aria-label') ?? b.textContent;

let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(unmountApp);

describe('a trip in the browser', () => {
  it('starts with the first position, follows it, arrives, continues and finishes', async () => {
    const server = fakeServer();
    mountApp();
    await openTrip('Start trip');
    expect(sent(server, 'start')).toHaveLength(0); // no position yet
    await device.fix(47.5);
    expect(sent(server, 'start')).toMatchObject([
      { body: { seq: 1, lat: 47.5, lng: -52.7, accuracyM: 8 } },
    ]);
    expect(sent(server, 'start')[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(text()).toContain('8 minutes to Iceberg Fuels, 2.9 kilometres, arrival 4:09 PM NT');
    expect(text()).toContain('8 min2.9 km4:09 PM');
    expect(text()).toContain('Final arrival 4:27 PM');
    expect(await etaInMenu()).toBe(
      'ETA 4:27 PM NT (17 min driving + 10 min at stops, as of 4:00 PM NT)',
    );
    expect(nextStopCard()).toEqual({ eyebrow: 'Next stop', name: 'Iceberg Fuels' });
    expect(text()).toContain('Stop 1 of 2');
    expect(document.querySelector('[data-line="3"]')).not.toBeNull();
    expect(document.querySelector('[data-marker="Your position"]')).not.toBeNull();
    expect(
      document.querySelectorAll('[data-marker="Stop 1"], [data-marker=Destination]'),
    ).toHaveLength(2);

    server.onSample = (sample) => {
      server.nav = { ...server.nav, revision: 3, arrived: true, lastSeq: sample.seq };
      return { ...server.nav, route: undefined, nextStop: view().nextStop };
    };
    await device.fix(47.6);
    await pass(3_000);
    expect(sent(server, 'location')).toMatchObject([{ body: { seq: 2, routeRevision: 1 } }]);
    expect(text()).toContain('Arrived at Iceberg Fuels');
    expect(hasButton('Mark as arrived')).toBe(false);
    await press('Continue to next stop');
    expect(nextStopCard()).toEqual({ eyebrow: 'Destination', name: 'Puffin Plaza Mall' });

    server.nav = { ...server.nav, revision: 5, arrived: true };
    server.onSample = (sample) => ({ ...server.nav, lastSeq: sample.seq, route: undefined });
    await device.fix(47.7);
    await pass(3_000);
    expect(text()).toContain('Arrived at Puffin Plaza Mall');
    await press('Finish trip');
    expect(text()).toContain('Trip completed.');
    expect(device.geolocation.clearWatch).toHaveBeenCalledWith(7);
    await press('History');
    expect(text()).toContain('Completed');
  });

  it('sends at most one sample every 3 s, and only the newest position', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    for (let i = 0; i < 30; i++) {
      await device.fix(47.5 + i / 1000);
      await pass(500);
    }
    const bodies = sent(server, 'location').map(({ body }) => body as { seq: number; lat: number });
    expect(bodies.length).toBeLessThanOrEqual(6); // in 15 s
    expect(bodies.length).toBeGreaterThanOrEqual(5);
    expect(bodies.map(({ seq }) => seq)).toEqual(bodies.map((_, i) => i + 2)); // after the server's 1
    expect(bodies[1]?.lat).toBeCloseTo(47.505, 3);
  });

  it('shows that a route is being found while the server works on it, then the new one', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    let finish = () => {};
    server.onSample = (sample) => {
      server.onGet = () =>
        new Promise((done) => {
          const next = { lastSeq: sample.seq, routeRevision: 2, notice: 'rerouted' as const };
          finish = () => done(view({ ...next, route: route(2) }));
        });
      return view({ lastSeq: sample.seq, offRoute: true, rerouting: true });
    };
    await device.fix(47.9);
    expect(text()).toContain('Off route. Finding a new route…');
    finish();
    await pass();
    expect(text()).not.toContain('Off route.');
    expect(text()).toContain('New route ready');
    await pass(10_000);
    expect(text()).not.toContain('New route ready');
  });

  it('says "Route refreshed" when a lost route is back, until the next normal update', async () => {
    const server = fakeServer('active');
    // After a restart of the server, or 30 minutes without a sample.
    server.nav = view({ waitingForLocation: true, position: null, eta: null, lastSeq: 4 });
    mountApp();
    await openTrip('Open navigation');
    expect(text()).toContain('Waiting for location to refresh route');
    expect(text()).not.toContain('Route refreshed');
    server.onSample = (sample) => {
      const lastSeq = sample.seq;
      server.nav = view({ lastSeq, routeRevision: 2, notice: 'refreshed', route: route(2) });
      return view({ lastSeq, rerouting: true, eta: null });
    };
    await device.fix(47.5);
    expect(text()).toContain('Route refreshed');
    expect(text()).not.toContain('Waiting for location');

    server.onSample = (sample) => view({ lastSeq: sample.seq, routeRevision: 2 });
    await device.fix(47.501);
    await pass(3_000);
    expect(sent(server, 'location')).toHaveLength(2);
    expect(text()).not.toContain('Route refreshed');
    expect(nextStopCard().name).toBe('Iceberg Fuels');
  });

  it('[CP4 F03] sends when a position was measured, not when it is sent, and no other field', async () => {
    const server = fakeServer();
    mountApp();
    await openTrip('Start trip');
    const measured = Date.now() - 7_000;
    await device.fix(47.5, 8, measured);
    const [start] = sent(server, 'start');
    expect(GpsSample.parse(start?.body).recordedAt).toBe(new Date(measured).toISOString());
    await device.fix(47.6, 8, measured + 1_000);
    await pass(3_000);
    const [location] = sent(server, 'location');
    expect(LocationRequest.parse(location?.body).recordedAt).toBe(
      new Date(measured + 1_000).toISOString(),
    );
  });

  it('[CP4 F16] asks nothing more about a new route once the trip is closed', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    server.nav = view({ lastSeq: 2, offRoute: true, rerouting: true });
    server.onSample = () => server.nav;
    await device.fix(47.9);
    const asked = sent(server, 'navigation').length;
    await pass(500);
    expect(sent(server, 'navigation')).toHaveLength(asked + 1); // it does follow
    await press('History');
    await pass(5_000);
    expect(sent(server, 'navigation')).toHaveLength(asked + 1);
  });

  it('[CP4 F16] has at most one follow-up request waiting', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    server.nav = view({ lastSeq: 2, offRoute: true, rerouting: true });
    server.onSample = () => server.nav;
    await device.fix(47.9);
    await pass(200);
    // A second answer that says the same, while the first follow-up is still waiting.
    await askArrived();
    await press('Mark as arrived'); // in the dialog
    expect(sent(server, 'stops/0/arrive')).toHaveLength(1);
    server.nav = { ...server.nav, rerouting: true };
    const asked = sent(server, 'navigation').length;
    await pass(2_000);
    expect(sent(server, 'navigation').length - asked).toBeLessThanOrEqual(4); // one each 500 ms
    await press('History');
    const closed = sent(server, 'navigation').length;
    await pass(5_000);
    expect(sent(server, 'navigation')).toHaveLength(closed);
  });

  it('says why a trip ended without the user', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    server.onSample = () => refusal(409, 'trip_not_active');
    server.nav = view({
      status: 'cancelled',
      endReason: 'abandoned',
      endMessage: 'Ended automatically after 7 minutes without location',
      revision: 9,
      nextStop: null,
    });
    await device.fix(47.5);
    expect(text()).toContain('Ended automatically after 7 minutes without location.');
    expect(hasButton('Mark as arrived')).toBe(false);
  });

  it('marks a stop by hand only after the question', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await askArrived();
    expect(text()).toContain('Mark Iceberg Fuels as arrived?');
    await press('Cancel');
    expect(sent(server, 'stops/0/arrive')).toHaveLength(0);
    await askArrived();
    await press('Mark as arrived'); // in the dialog
    expect(sent(server, 'stops/0/arrive')).toHaveLength(1);
    expect(text()).toContain('Arrived at Iceberg Fuels');
    await press('Continue to next stop');
    expect(sent(server, 'stops/0/complete')).toHaveLength(1);
  });

  it('asks before cancelling, and shows the final state in the history', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await press('More trip actions');
    await press('Cancel trip');
    expect(text()).toContain('Cancel this trip?');
    expect(sent(server, 'cancel')).toHaveLength(0);
    await press('Yes, cancel trip');
    expect(text()).toContain('Trip cancelled.');
    await press('History');
    expect(text()).toContain('Cancelled');
  });

  it('asks before completing away from the destination', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await press('More trip actions');
    await press('Complete trip');
    expect(sent(server, 'complete')).toHaveLength(0);
    await press('Yes, complete trip');
    expect(text()).toContain('Trip completed.');
  });

  it('keeps the trip when starting fails, and tries again with the same key', async () => {
    const server = fakeServer();
    server.onStart = () => refusal(502, 'provider_unavailable', { retryable: true });
    mountApp();
    await openTrip('Start trip');
    await device.fix(47.5);
    await device.fix(47.5);
    await pass(10_000);
    expect(sent(server, 'start')).toHaveLength(1); // not again and again
    expect(hasButton('Retry')).toBe(true);
    server.onStart = () => null;
    await press('Retry');
    await pass();
    const keys = sent(server, 'start').map(({ key }) => key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(nextStopCard().name).toBe('Iceberg Fuels');
  });

  it('offers to open or end the trip that is in the way', async () => {
    const server = fakeServer();
    server.onStart = () => refusal(409, 'another_trip_active', { tripId: OTHER });
    mountApp();
    await openTrip('Start trip');
    await device.fix(47.5);
    expect(text()).toContain('Another trip is active');
    expect(text()).toContain('Codfish College');
    expect(hasButton('Open')).toBe(true);
    await press('End trip');
    expect(server.requests.some(({ path }) => path.endsWith('/cancel'))).toBe(false);
    server.onStart = () => null;
    await press('Yes, end trip');
    await pass(3_000);
    expect(server.requests.some(({ path }) => path.includes(`${OTHER}/cancel`))).toBe(true);
    expect(nextStopCard().name).toBe('Iceberg Fuels'); // the chosen trip started
  });

  it('opens the other trip', async () => {
    const server = fakeServer();
    server.onStart = () => refusal(409, 'another_trip_active', { tripId: OTHER });
    mountApp();
    await openTrip('Start trip');
    await device.fix(47.5);
    server.nav = view({ tripId: OTHER, route: route() });
    await press('Open');
    expect(sent(server, 'navigation').at(-1)?.path).toContain(`${OTHER}/navigation`);
    expect(nextStopCard().name).toBe('Iceberg Fuels');
  });

  it('says so when the trip was deleted', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    server.onSample = () => refusal(404, 'trip_not_found');
    await device.fix(47.5);
    expect(text()).toContain('This trip no longer exists.');
    await press('Back to planning');
    expect(text()).toContain('Search for a starting place');
  });

  it('keeps Complete and Cancel in the menu, apart from the buttons used while driving', async () => {
    const server = fakeServer('active');
    mountApp();
    addStyles();
    await openTrip('Open navigation');
    const actions = () => document.querySelector('.wf-trip-actions');
    const shown = () => [...(actions()?.querySelectorAll('button') ?? [])].map(buttonName);
    const menuItems = () =>
      [...document.querySelectorAll('[role=menu] [role=menuitem]')].map((b) => b.textContent);
    // Driving to a stop: this one in the bar, everything else behind ⋯.
    expect(shown()).toEqual(['Add a stop', 'More trip actions']);
    const { display, gap } = getComputedStyle(actions() as Element);
    expect({ display, gap }).toEqual({ display: 'flex', gap: '8px' });
    await press('More trip actions');
    expect(menuItems()).toEqual(['Mark as arrived', 'Complete trip', 'Cancel trip']);
    await press('More trip actions');
    expect(menuItems()).toEqual([]);

    // At a stop: Continue is the arrival's primary, in its own card, away from ⋯.
    server.onSample = (sample) => view({ revision: 3, arrived: true, lastSeq: sample.seq });
    await device.fix(47.5);
    expect(shown()).toEqual(['More trip actions']);
    const primary = document.querySelector('.wf-arrival-card .wf-button--arrival');
    expect(primary?.textContent).toBe('Continue to next stop');
    expect(primary?.closest('.wf-trip-actions')).toBeNull();

    // At the destination: Finish trip is the primary, and the menu holds only Cancel trip.
    const destination = { id: MALL_STOP, seq: 1, kind: 'destination' as const, category: null };
    server.onSample = (sample) =>
      view({
        revision: 5,
        arrived: true,
        lastSeq: sample.seq,
        stopsLeft: 1,
        nextStop: { ...destination, label: 'the mall', name: 'Puffin Plaza Mall' },
      });
    await device.fix(47.6);
    await pass(3_000);
    expect(document.querySelector('.wf-button--arrival')?.textContent).toBe('Finish trip');
    await press('More trip actions');
    expect(menuItems()).toEqual(['Cancel trip']);
    expect(hasButton('Complete trip')).toBe(false);
    expect(hasButton('End trip')).toBe(false);
  });

  it('has no simulator without the flag', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    expect(text()).not.toContain('Simulated');
    expect(hasButton('Play')).toBe(false);
    expect(device.geolocation.watchPosition).toHaveBeenCalled();
  });
});

describe('location permission', () => {
  it('denied: says that navigation needs it and planning does not', async () => {
    const server = fakeServer();
    mountApp();
    await openTrip('Start trip');
    await device.fail(1);
    expect(text()).toContain('Navigation needs your location');
    expect(text()).toContain('You can still plan a trip with a typed start');
    expect(sent(server, 'start')).toHaveLength(0);
    await press('Try again');
    expect(device.geolocation.watchPosition).toHaveBeenCalledTimes(2);
    await device.fix(47.5);
    expect(text()).not.toContain('Navigation needs your location');
    expect(sent(server, 'start')).toHaveLength(1);
  });

  it('unavailable and timeout: waits, and goes on with the next fix', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await device.fail(2);
    expect(text()).toContain('Your location is unavailable');
    await device.fail(3);
    expect(text()).toContain('taking long');
    await device.fix(47.5);
    expect(text()).not.toContain('taking long');
  });

  it('prompt: says what the browser is asking', async () => {
    const query = () => Promise.resolve({ state: 'prompt' });
    Object.defineProperty(navigator, 'permissions', { value: { query }, configurable: true });
    fakeServer();
    mountApp();
    await openTrip('Start trip');
    expect(text()).toContain('Your browser is asking to share your location');
    await device.fix(47.5);
    expect(text()).not.toContain('Your browser is asking');
    Reflect.deleteProperty(navigator, 'permissions');
  });

  it('no GPS at all', async () => {
    Reflect.deleteProperty(navigator, 'geolocation');
    fakeServer();
    mountApp();
    await openTrip('Start trip');
    expect(text()).toContain('This browser cannot share a location');
  });
});

describe('what the view says', () => {
  const texts = (patch: Parameters<typeof view>[0], fresh = false) =>
    bannersOf(view(patch), fresh).map((b) => b.text);

  it('has a banner for every situation', () => {
    expect(texts({})).toEqual([]);
    expect(texts({ offRoute: true })).toEqual(['Off route. Finding a new route…']);
    expect(texts({ offRoute: true, reroutingPaused: true })).toEqual(['Rerouting paused']);
    expect(texts({ offRoute: true, notice: 'reroute_failed' })).toEqual([
      'Off route. No new route found, trying again. Go back to the shown route if you can.',
    ]);
    // After the last try nothing is tried again.
    expect(texts({ offRoute: true, notice: 'reroute_failed', reroutingPaused: true })).toEqual([
      'Rerouting paused',
      'Off route. No new route found. Go back to the shown route if you can.',
    ]);
    expect(texts({ notice: 'reroute_failed' })).toEqual([
      "Couldn't update the route. Keep following the current one.",
    ]);
    expect(texts({ notice: 'rerouted' }, true)).toEqual(['New route ready']);
    expect(texts({ notice: 'rerouted' })).toEqual([]);
    const taken = 'New route: it goes round the closed part';
    expect(texts({ notice: 'way_round' }, true)).toEqual([taken]);
    expect(texts({ notice: 'way_round' })).toEqual([]);
    expect(texts({ notice: 'refreshed' }, true)).toEqual(['Route refreshed']);
    expect(texts({ waitingForLocation: true })).toEqual(['Waiting for location to refresh route']);
    expect(texts({ arrived: true })).toEqual(['Arrived at Iceberg Fuels']);
    expect(texts({ status: 'completed', offRoute: true })).toEqual([]);
  });

  it('warns when a reroute made the deadline worse', () => {
    const deadline = {
      display: '4:30 PM NT today',
      status: 'late' as const,
      marginMinutes: -3,
      worseAfterReroute: true,
    };
    expect(texts({ deadline })).toEqual(['With the new route you may arrive after 4:30 PM.']);
    expect(texts({ deadline: { ...deadline, worseAfterReroute: false } })).toEqual([]);
    // The status goes on: once the trip is on time again, the warning would contradict it.
    expect(texts({ deadline: { ...deadline, status: 'on_time' } })).toEqual([]);
    expect(deadlineText(view({ deadline }))).toBe('Late: arrive by 4:30 PM NT today, 3 min over');
  });

  it('leaves stop minutes out when there are none', () => {
    const eta = view().eta;
    if (!eta) throw new Error('no eta');
    const driving = { ...eta, drivingMinutes: 27, stopMinutes: 0 };
    expect(etaText(view({ eta: driving }))).toBe(
      'ETA 4:27 PM NT (27 min driving, as of 4:00 PM NT)',
    );
    expect(etaText(view({ eta: null }))).toBeNull();
  });
});

describe('merging answers', () => {
  const now = merge(
    { view: null, route: null },
    view({ route: route(2), routeRevision: 2, lastSeq: 8 }),
  );

  it('keeps the route, and the name an answer left out', () => {
    const next = view({ routeRevision: 2, lastSeq: 9 });
    if (next.nextStop) next.nextStop.name = null;
    const merged = merge(now, next);
    expect(merged.route?.revision).toBe(2);
    expect(merged.view?.nextStop?.name).toBe('Iceberg Fuels');
  });

  it('does not give the name of one stop to another with its number', () => {
    const next = view({ revision: 3, routeRevision: 2, lastSeq: 9 });
    if (next.nextStop) next.nextStop = { ...next.nextStop, id: NEW_STOP, name: null };
    expect(merge(now, next).view?.nextStop?.name).toBeNull();
  });

  it('drops what is older, but not a Continue with an older sample number', () => {
    expect(merge(now, view({ routeRevision: 1, lastSeq: 9 }))).toBe(now);
    expect(merge(now, view({ routeRevision: 2, lastSeq: 7 }))).toBe(now);
    expect(merge(now, view({ revision: 3, routeRevision: 3, lastSeq: 7 })).view?.revision).toBe(3);
  });

  it('shows no route while the server waits for a position', () => {
    const waiting = view({ routeRevision: 2, lastSeq: 8, waitingForLocation: true, tripId: TRIP });
    expect(merge(now, waiting).route).toBeNull();
  });
});
