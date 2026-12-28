// @vitest-environment jsdom
// The one card at the top of a trip and the lines under it, in the real App: which card is up for
// every state of the trip, that nothing is lost while another card is up, and the order of the lines.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationView, RoadClosure } from '@wayfinder/shared';
import { currentCard } from '../../src/trip/currentCard';
import {
  menuNotes,
  FUEL_STOP,
  MALL_STOP,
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
  text,
  unmountApp,
  view,
  type FakeServer,
} from '../navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div>{props.children}</div>,
  AdvancedMarker: (props: { title: string }) => <i data-marker={props.title} />,
  Polyline: (props: { strokeColor: string }) => <i data-line={props.strokeColor} />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const PROPOSAL = '9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const LINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const NOTICE = 'Water main <img src=x onerror=alert(1)>';
const closure = (patch: Partial<RoadClosure> = {}): RoadClosure => ({
  id: '6d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
  source: 'simulated',
  reportedIso: '2026-12-19T19:30:20.000Z',
  notice: NOTICE,
  encodedPolyline: LINE,
  place: 'ahead',
  aheadM: 1_400,
  state: 'offered',
  message: null,
  tooLate: false,
  canSearch: false,
  offer: {
    proposal: {
      proposalId: PROPOSAL,
      planDigest: 'a'.repeat(64),
      expiresAt: '2026-12-19T20:00:00.000Z',
    },
    turnOffInM: 950,
    detour: {
      asOfIso: '2026-12-19T19:30:20.000Z',
      arrivalIfOpenIso: '2026-12-19T19:57:00.000Z',
      arrivalIso: '2026-12-19T19:59:00.000Z',
      extraMinutes: 2,
      extraMeters: 1_040,
      deadline: { display: '5:00 PM NT today', status: 'on_time', marginMinutes: 31 },
      encodedPolyline: LINE,
      notes: ['Your stops and their order stay the same.'],
    },
  },
  ...patch,
});

const STATES = ['open', 'searching', 'offered', 'none', 'failed', 'kept', 'taken'] as const;
const DECIDE = ['open', 'searching', 'offered', 'none', 'failed'];
const NO_WAY = 'No way round was found.';
const closed = (state: RoadClosure['state'], place: RoadClosure['place'] = 'ahead') =>
  closure({
    ...{ state, place, aheadM: place === 'ahead' ? 1_400 : null },
    ...(state !== 'offered' && { offer: null }),
    ...((state === 'none' || state === 'failed') && { message: NO_WAY, canSearch: true }),
    ...(state === 'kept' && { canSearch: true }),
  });

const STOP = view().nextStop;
const MALL: NavigationView['nextStop'] = {
  ...{ id: MALL_STOP, seq: 1, kind: 'destination', category: null },
  ...{ label: 'mall', name: 'Puffin Plaza Mall' },
};

describe('which card is up', () => {
  const closures = [
    undefined,
    ...STATES.flatMap((state) =>
      (['ahead', 'behind', 'off_route', 'unknown'] as const).map((place) => closed(state, place)),
    ),
  ];
  it('is the arrival, then a road to decide about, then the next stop, in every combination', () => {
    for (const nextStop of [STOP, MALL, null]) {
      for (const arrived of [true, false]) {
        for (const road of closures) {
          const decide = road?.place === 'ahead' && DECIDE.includes(road.state);
          const wanted =
            arrived && nextStop ? 'arrived' : !arrived && decide ? 'closed' : nextStop && 'next';
          const now = { nextStop, arrived, ...(road && { closure: road }) };
          expect(currentCard(now), JSON.stringify([nextStop?.kind, arrived, road])).toBe(wanted);
        }
      }
    }
  });
});

let server: FakeServer;
let device: ReturnType<typeof fakeDevice>;
async function open(patch: Partial<NavigationView> = {}) {
  server.nav = { ...server.nav, ...patch };
  mountApp();
  await openTrip('Open navigation');
  await vi.dynamicImportSettled();
  await pass();
}
beforeEach(() => {
  device = fakeDevice();
  server = fakeServer('active');
});
afterEach(unmountApp);

const DEADLINE = {
  ...{ display: '5:00 PM NT today', status: 'on_time' as const, marginMinutes: 33 },
  worseAfterReroute: false,
};
const CARDS = { arrived: '.wf-arrival-card', closed: '.wf-closure-card', next: '.wf-trip-card' };
const shown = () =>
  Object.entries(CARDS).flatMap(([name, selector]) =>
    [...document.querySelectorAll(selector)].map(() => name),
  );
const lines = () =>
  [...document.querySelectorAll('.wf-trip-messages > * > *')].map((line) => line.textContent);
const card = () => document.querySelector('.wf-trip-now')?.textContent ?? '';
const bar = () => document.querySelector('.wf-trip-bar')?.textContent ?? '';

describe('nothing that is known is lost', () => {
  it.each(
    [false, true].flatMap((arrived) =>
      ([null, ...STATES] as const).flatMap((state) =>
        (['stop', 'destination'] as const).map((kind) => [arrived, state, kind] as const),
      ),
    ),
  )('arrived %s, closure %s, next %s', async (arrived, state, kind) => {
    const nextStop = kind === 'stop' ? STOP : MALL;
    const name = kind === 'stop' ? 'Iceberg Fuels' : 'Puffin Plaza Mall';
    await open({
      ...{ nextStop, stopsLeft: kind === 'stop' ? 2 : 1, deadline: DEADLINE },
      ...(arrived && { arrived, arrivedBy: 'location' as const }),
      ...(state && { closure: closed(state) }),
    });
    const wanted = arrived ? 'arrived' : state && DECIDE.includes(state) ? 'closed' : 'next';
    expect(shown()).toEqual([wanted]);

    // The bar says the same whatever the card says. At the destination no time is left to say.
    const there = arrived && kind === 'destination';
    const ifOpen = state ? ', if the road were open' : '';
    const due = `On time: arrive by 5:00 PM NT today, 33 min to spare${ifOpen}`;
    expect(bar().includes(`Final arrival 4:27 PM NT${ifOpen}`)).toBe(kind === 'stop');
    const end = document.querySelector('.wf-trip-final, .wf-trip-arrive');
    expect(end?.querySelector('.wf-trip-short')?.textContent).toBe(
      kind === 'stop' ? 'Final arrival 4:27 PM' : undefined,
    );
    expect(bar().includes(due)).toBe(!there); // for a screen reader
    expect(bar().includes('On time, 33 min to spare')).toBe(!there);
    expect(bar().includes('8 min2.9 km4:09 PM')).toBe(!arrived);
    expect(bar().includes('Times if the road were open')).toBe(state !== null && !there);
    expect((await menuNotes()).includes(due)).toBe(!there);
    expect(await etaInMenu()).toBe(
      there
        ? null
        : 'ETA 4:27 PM NT (17 min driving + 10 min at stops, as of 4:00 PM NT)' +
            (state ? ', if the road were open' : ''),
    );
    await press('More trip actions');
    expect(hasButton('Mark as arrived')).toBe(!arrived);
    await press('More trip actions');
    expect(hasButton('More trip actions')).toBe(true);
    const steps = [...document.querySelectorAll('.wf-trip-progress .wf-sr-only')];
    expect(steps.map((step) => step.textContent)).toEqual(
      kind === 'stop'
        ? ['Stop 1, next', 'Destination, upcoming']
        : ['Stop 1, done', 'Destination, next'],
    );

    if (wanted === 'arrived') {
      expect(card()).toContain(`Arrived at ${name}`);
      expect(card()).toContain('Detected from your location');
      expect(hasButton(kind === 'stop' ? 'Continue to next stop' : 'Finish trip')).toBe(true);
    }
    if (wanted === 'next') {
      expect(card()).toContain(kind === 'stop' ? 'Next stop' : 'Destination');
      expect(card()).toContain(name);
    }
    if (wanted === 'closed') {
      expect(card()).toContain('Simulated for testing, not real');
      expect(card()).toContain('Road closed in 1.4 km');
      expect(card()).toContain('Its notice says: “');
      expect(card()).toContain('This closure was made for testing. It is not real.');
      expect(card().includes('Looking for a way round')).toBe(
        state === 'open' || state === 'searching',
      );
      expect(card().includes(NO_WAY)).toBe(state === 'none' || state === 'failed');
      expect(card().includes('Not while driving')).toBe(state === 'offered');
      for (const label of ['Take the way round', 'Keep my route']) {
        expect(hasButton(label)).toBe(state === 'offered');
      }
      expect(hasButton('Look again')).toBe(state === 'none');
      expect(hasButton('Try again')).toBe(state === 'failed');
      expect(lines()).toEqual([]);
    } else {
      // Without its card the closed road is still told, in one line.
      const through = 'Your route goes through a simulated closure, 1.4 km ahead.';
      expect(lines().map((line) => line.startsWith(through))).toEqual(state ? [true] : []);
    }
  });
});

describe('the lines under the card', () => {
  const FAILED =
    'Off route. No new route found, trying again. Go back to the shown route if you can.';
  const WAITING = 'Waiting for location to refresh route';
  const OFF = 'Off route. Finding a new route…';
  const LATE = 'With the new route you may arrive after 5:00 PM.';
  const late = { ...DEADLINE, status: 'late' as const, marginMinutes: -4, worseAfterReroute: true };

  it.each<[string, Partial<NavigationView>, string, string]>([
    ['off the route', { offRoute: true, rerouting: true }, OFF, 'warning'],
    ['rerouting paused', { offRoute: true, reroutingPaused: true }, 'Rerouting paused', 'warning'],
    ['no new route', { offRoute: true, notice: 'reroute_failed' }, FAILED, 'error'],
    [
      ...(['no refresh', { notice: 'refresh_failed' }] as const),
      ...(["Couldn't refresh the route. Trying again shortly.", 'error'] as const),
    ],
    ['no position', { waitingForLocation: true }, WAITING, 'warning'],
    ['late after a new route', { deadline: late }, LATE, 'warning'],
  ])('%s, under each of the three cards', async (_, patch, words, tone) => {
    for (const other of [{}, { closure: closed('offered') }, { arrived: true }]) {
      await open({ ...patch, ...other });
      expect(lines()).toEqual([words]);
      const line = document.querySelector('.wf-trip-messages .wf-banner');
      expect(line?.classList).toContain(`wf-banner--${tone}`);
      expect(line?.getAttribute('role')).toBe(tone === 'error' ? 'alert' : 'status');
      // Right under the card, and not in it.
      expect(document.querySelector('.wf-trip-now + .wf-trip-messages')).not.toBeNull();
      expect(card()).not.toContain(words);
      unmountApp();
      device = fakeDevice();
      server = fakeServer('active');
    }
  });

  it('a new route is good news for a moment', async () => {
    await open();
    server.nav = { ...server.nav, notice: 'rerouted', routeRevision: 2, route: route(2) };
    server.onSample = (sample) => ({ ...server.nav, lastSeq: sample.seq });
    await device.fix(47.51);
    expect(lines()).toEqual(['New route ready']);
  });

  it('two at once: the most serious is first, whatever came first', async () => {
    await open({ waitingForLocation: true, notice: 'reroute_failed', offRoute: true });
    expect(lines()).toEqual([FAILED, WAITING]);
  });

  it('with a refused location, a road that the user drives into, and a stop', async () => {
    await open({ ...{ arrived: true, offRoute: true, rerouting: true }, closure: closed('kept') });
    await device.fail(1);
    const [first, ...others] = lines();
    expect(first).toContain('Location access is denied.');
    expect(others).toHaveLength(2);
    expect(others).toContain(OFF);
    expect(others.join()).toContain('Your route goes through a simulated closure');
    expect(shown()).toEqual(['arrived']);
    await press('Try again');
    expect(device.geolocation.watchPosition).toHaveBeenCalledTimes(2);
  });

  it('a request that failed is a line with its button, and goes away with it', async () => {
    await open({ arrived: true });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) =>
      path.endsWith('/complete') ? refusal(503, 'maps_unavailable') : real(path, init),
    );
    await press('Continue to next stop');
    expect(lines()).toHaveLength(1);
    expect(text()).toContain('Arrived at Iceberg Fuels');
    vi.stubGlobal('fetch', real);
    await press('Retry');
    expect(lines()).toEqual([]);
    expect(shown()).toEqual(['next']);
    expect(server.nav.nextStop?.id).not.toBe(FUEL_STOP);
  });
});
