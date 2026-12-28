// @vitest-environment jsdom
// What the page gives up: a start that came from the device once a trip is over, with everything
// planned from it, and every plan that "Delete all history" removed on the server.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { fuelCafePlan, mallClarification, noFeasiblePlan } from '../fixtures/increment2';
import {
  isDriving,
  OTHER,
  TRIP,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  pass,
  press,
  refusal,
  text,
  unmountApp,
} from '../navigationHelpers';
import { chosen, composer, pickPlace, pickStart, plan, planningApi } from './planningHelpers';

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

const REQUEST = 'Avalon Mall with a gas stop';
const LAT = 47.5738;
let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
  Object.assign(navigator.geolocation, {
    getCurrentPosition: (ok: PositionCallback) =>
      ok({
        coords: { latitude: LAT, longitude: -52.7353, accuracy: 12 },
      } as GeolocationPosition),
  });
  // jsdom does not open dialogs.
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
});
afterEach(unmountApp);

type Handler = (path: string, init?: RequestInit) => Promise<Response>;
/**
 * Trips from one fake server, planning from the other. A deletion works unless a test says no.
 * `saved` is the trip that Confirm makes: the one in the list, unless a test says otherwise.
 */
function servers(answer: PlanTurnResponse, saved: string) {
  const trips = fakeServer('confirmed');
  const onTrips = globalThis.fetch as unknown as Handler;
  const api = planningApi(answer);
  const onPlanning = globalThis.fetch as unknown as Handler;
  const all = { api, trips, deletion: () => new Response(null, { status: 204 }), previews: 0 };
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return Promise.resolve(all.deletion());
    if (path.startsWith('/api/v1/trips')) return onTrips(path, init);
    if (path.endsWith('/confirm')) {
      return Promise.resolve(Response.json({ tripId: saved, revision: 1, status: 'confirmed' }));
    }
    if (path.endsWith('/routes/preview')) {
      all.previews += 1;
      return Promise.resolve(Response.json(fuelCafePlan().route));
    }
    if (path.endsWith('/proposals')) {
      const { proposalId, planDigest, expiresAt } = fuelCafePlan();
      return Promise.resolve(Response.json({ proposalId, planDigest, expiresAt }));
    }
    return onPlanning(path, init);
  });
  return all;
}

type Start = 'device' | 'typed';
async function open(start: Start, answer: PlanTurnResponse = fuelCafePlan(), saved = TRIP) {
  const all = servers(answer, saved);
  mountApp();
  if (start === 'device') await press('Use my location');
  else await pickStart();
  await pass();
  return all;
}
const visible = (selector: string) => {
  const found = document.querySelector(selector);
  return found !== null && found.closest('[hidden]') === null;
};
/** Null: there is no start. Its line is empty then. */
const startLine = () => document.querySelector('.wf-origin-chosen')?.textContent || null;
/** As on a first visit: nothing is chosen, and the page offers to use the location. */
function expectNoStart(): void {
  expect(startLine()).toBeNull();
  // Its icon is there only while there is no start.
  expect(document.querySelector('.wf-origin > button:has(svg)')?.textContent).toBe(
    'Use my location',
  );
  expect(text()).toContain('Search for a starting place');
  expect(text()).not.toMatch(/Your location|Finding your street/);
}
const expectDeviceStart = () => expect(startLine()).toMatch(/Your location|Finding your street/);

async function saveAndStart(): Promise<void> {
  await plan(REQUEST);
  await press('Review trip');
  await press('Save for later');
  await press('Start trip');
  await device.fix(47.5);
  expect(isDriving()).toBe(true);
}
async function finish(how: 'Complete trip' | 'Cancel trip'): Promise<void> {
  await press('More trip actions');
  await press(how);
  await press(how === 'Complete trip' ? 'Yes, complete trip' : 'Yes, cancel trip');
  await pass();
}
async function openRow(): Promise<void> {
  const row = document.querySelector<HTMLButtonElement>('button.wf-trip-row');
  act(() => row?.click());
  await pass();
}
async function deleteFromHistory(): Promise<void> {
  await openRow();
  await press('Delete trip');
  await press('Delete');
  await pass();
}
async function deleteAll(): Promise<void> {
  await press('History');
  await press('Delete all history');
  await press('Delete');
  await pass();
}

describe('a start from the device', () => {
  it.each(['Complete trip', 'Cancel trip'] as const)(
    'is asked for again after "%s"',
    async (how) => {
      const { api } = await open('device');
      await saveAndStart();
      expect(api.sent('/ai/plan-turn')[0]?.body).toMatchObject({ origin: { lat: LAT } });
      await finish(how);
      await press('Plan another trip');
      expectNoStart();
      expect(composer()?.value).toBe(REQUEST); // the words stay
      expect(visible('.wf-plans')).toBe(false);
      // Nothing goes to the server from the old position.
      await press('Plan trip');
      expect(text()).toContain('Add where you are starting from.');
      expect(api.sent('/ai/plan-turn')).toHaveLength(1);
      await press('Use my location');
      await press('Plan trip');
      expect(api.sent('/ai/plan-turn')).toHaveLength(2);
    },
  );

  it('is asked for again when the trip under way is deleted in History', async () => {
    await open('device');
    await saveAndStart();
    await press('History');
    await deleteFromHistory();
    await press('Back to planning');
    expectNoStart();
    expect(text()).not.toContain('Trip saved');
  });

  it('goes with the saved trip that is deleted before it was started', async () => {
    await open('device');
    await plan(REQUEST);
    await press('Review trip');
    await press('Save for later');
    await press('History');
    await deleteFromHistory();
    await press('Back to planning');
    expectNoStart();
    expect(text()).not.toContain('Trip saved');
  });

  it('goes when a trip is deleted and nothing is planned from it', async () => {
    await open('device');
    await press('History');
    await deleteFromHistory();
    await press('Back to planning');
    expectNoStart();
  });

  it('goes with the route made by hand from it, and the destination stays', async () => {
    const all = await open('device');
    await press('Pick stops yourself');
    await pickPlace('Search for a destination', 'Avalon Mall');
    await press('Confirm trip');
    await press('Start trip');
    await device.fix(47.5);
    await finish('Complete trip');
    await press('Plan another trip');
    expectNoStart();
    expect(text()).not.toContain('Your route');
    expect(chosen('destination')).toBe('Avalon Mall');
    expect(all.previews).toBe(1);
    await press('Use my location');
    await pass();
    expect(all.previews).toBe(2);
    expect(text()).toContain('Your route');
  });

  it('goes when the other trip in the way is cancelled, and the new one can still begin', async () => {
    const { trips } = await open('device');
    await plan(REQUEST);
    await press('Review trip');
    await press('Save for later');
    trips.onStart = () => refusal(409, 'another_trip_active', { tripId: OTHER });
    await press('Start trip');
    await device.fix(47.5);
    expect(text()).toContain('Another trip is active');
    trips.onStart = () => null;
    await press('End trip');
    expect(hasButton('Cancel')).toBe(false);
    expect(hasButton('Keep the active trip')).toBe(true);
    await press('Yes, end trip');
    await pass();
    await device.fix(47.5);
    expect(isDriving()).toBe(true);
  });

  it('goes at the end of a trip, and the end is still said to a screen reader', async () => {
    const heard = () => document.getElementById('wf-announce')?.textContent;
    await open('device');
    await saveAndStart();
    await finish('Cancel trip');
    expect(heard()).toBe('Trip cancelled.');
  });

  it('stays while the trip is under way, and when a deletion fails', async () => {
    const all = await open('device');
    all.deletion = () => refusal(500, 'internal_error');
    await press('History');
    await deleteFromHistory();
    await press('Back to planning');
    expectDeviceStart();
  });
});

it('keeps a start that was typed, whatever ends the trip', async () => {
  for (const how of ['Complete trip', 'Cancel trip'] as const) {
    await open('typed');
    await saveAndStart();
    await finish(how);
    await press('Plan another trip');
    expect(startLine()).toContain('Memorial University');
    unmountApp();
    device = fakeDevice();
  }
  await open('typed');
  await deleteAll();
  await press('Back to planning');
  expect(startLine()).toContain('Memorial University');
});

describe('"Delete all history"', () => {
  it.each<[string, PlanTurnResponse, string, string[]]>([
    ['the plans', fuelCafePlan(), '.wf-plans', []],
    ['Review', fuelCafePlan(), '.wf-review', ['Review trip']],
    ['a question', mallClarification(), '.wf-candidate', []],
  ])('takes %s off the screen and keeps the words', async (_, answer, stage, steps) => {
    for (const start of ['typed', 'device'] as const) {
      await open(start, answer);
      await plan(REQUEST);
      for (const step of steps) await press(step);
      expect(visible(stage)).toBe(true);
      await deleteAll();
      await press('Back to planning');
      expect(document.querySelector(stage)).toBeNull();
      expect(hasButton('Review trip') || hasButton('Save for later')).toBe(false);
      expect(composer()?.value).toBe(REQUEST);
      expect(visible('.wf-start-card')).toBe(true);
      unmountApp();
    }
  });

  it('takes what a screen reader was told about the plans, too', async () => {
    const heard = () => document.getElementById('wf-announce')?.textContent;
    await open('typed', noFeasiblePlan());
    await plan(REQUEST);
    expect(heard()).toContain('We found no way to arrive by 3:10 PM');
    await deleteAll();
    expect(heard()).toBe('');
    await press('Back to planning');
    expect(heard()).toBe('');
  });

  it('nor does a trip begin with what was said about the plans', async () => {
    const heard = () => document.getElementById('wf-announce')?.textContent;
    await open('typed', noFeasiblePlan());
    await plan(REQUEST);
    expect(heard()).toContain('We found no way to arrive by 3:10 PM');
    await press('History');
    await openRow();
    await press('Start trip');
    expect(heard()).toBe('');
  });

  it('takes the route made by hand, and one can be made again', async () => {
    const all = await open('typed');
    await press('Pick stops yourself');
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(hasButton('Confirm trip')).toBe(true);
    await deleteAll();
    await press('Back to planning');
    expect(hasButton('Confirm trip')).toBe(false);
    expect(text()).not.toContain('Your route');
    expect(chosen('destination')).toBeNull();
    expect(all.previews).toBe(1); // and no new proposal for the old route
    expect(all.api.sent('/proposals')).toHaveLength(0);
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(hasButton('Confirm trip')).toBe(true);
  });

  it('changes nothing in the page when it fails', async () => {
    const all = await open('device');
    all.deletion = () => refusal(500, 'internal_error');
    await plan(REQUEST);
    await deleteAll();
    await press('Back to planning');
    expect(visible('.wf-plans')).toBe(true);
    expect(hasButton('Review trip')).toBe(true);
  });
});

it.each<Start>(['typed', 'device'])(
  'keeps an open plan when one other trip is deleted, with a %s start',
  async (start) => {
    await open(start, fuelCafePlan(), OTHER);
    await plan(REQUEST);
    await press('History');
    await deleteFromHistory();
    await press('Back to planning');
    expect(visible('.wf-plans')).toBe(true);
    await press('Review trip');
    await press('Save for later');
    expect(text()).toContain('Trip saved');
    expect(hasButton('Start trip')).toBe(true);
  },
);
