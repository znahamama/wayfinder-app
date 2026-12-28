// @vitest-environment jsdom
// "Change" takes the start away: from the state, the map and the route made by hand from it. An answer
// that was still on its way does not bring it back.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fuelCafePlan } from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { chosen, composer, field, pickPlace, planningApi, type } from './planningHelpers';

vi.hoisted(() => vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key'));
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());

const REQUEST = 'Avalon Mall with a gas stop';
const HERE = { lat: 47.5738, lng: -52.7353 };
type Start = 'device' | 'typed';
type Mode = 'Describe your trip' | 'Pick stops yourself';
const EVERY = (['device', 'typed'] as const).flatMap((start) =>
  (['Describe your trip', 'Pick stops yourself'] as const).map((mode) => [start, mode] as const),
);

let api: ReturnType<typeof planningApi>;
/** Requests that wait for the test: the street name, and a route when `holdRoute` is on. */
let waiting: { path: string; answer: (body: unknown) => Promise<void> }[];
let holdRoute: boolean;
let fixes: (() => void)[];

beforeEach(() => {
  api = planningApi(fuelCafePlan(), HERE);
  waiting = [];
  holdRoute = false;
  fixes = [];
  const planning = globalThis.fetch as unknown as (
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  const later = (path: string) =>
    new Promise<Response>((resolve) => {
      const answer = async (body: unknown) => {
        resolve(Response.json(body));
        await pass();
      };
      waiting.push({ path, answer });
    });
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (path.endsWith('/location/label')) return later(path);
    if (path.endsWith('/routes/preview')) {
      return holdRoute ? later(path) : Promise.resolve(Response.json(fuelCafePlan().route));
    }
    if (path.endsWith('/proposals')) {
      const { proposalId, planDigest, expiresAt } = fuelCafePlan();
      return Promise.resolve(Response.json({ proposalId, planDigest, expiresAt }));
    }
    return planning(path, init);
  });
  const geolocation = {
    getCurrentPosition: (ok: PositionCallback) => {
      const coords = { latitude: HERE.lat, longitude: HERE.lng, accuracy: 12 };
      fixes.push(() => act(() => ok({ coords } as GeolocationPosition)));
    },
  };
  Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });
});
afterEach(unmountApp);

const search = () => field('Search for a starting place');
const pin = () => document.querySelector('[data-marker="Start"]');
const turns = () => api.sent('/ai/plan-turn').length;
const answer = async (end: string, body: unknown) => {
  const call = waiting.find(({ path }) => path.endsWith(end));
  if (!call) throw new Error(`nothing waits for ${end}`);
  await call.answer(body);
};

async function open(start: Start, mode: Mode): Promise<void> {
  mountApp();
  await pass();
  if (mode !== 'Describe your trip') await press(mode);
  if (start === 'device') {
    await press('Use my location');
    fixes[0]?.();
    await pass();
  } else await pickPlace('Search for a starting place', 'Memorial University');
}

function expectStart(): void {
  expect(hasButton('Change')).toBe(true);
  expect(pin()).not.toBeNull();
  expect(document.querySelector('.wf-origin-dot--hollow')).toBeNull();
}
/** As on a first visit. */
function expectNoStart(): void {
  expect(hasButton('Change')).toBe(false);
  expect(pin()).toBeNull();
  expect(document.querySelector('.wf-origin-dot--hollow')).not.toBeNull();
  expect(document.querySelector('.wf-origin-chosen')?.textContent).toBe('');
  expect(document.querySelector('.wf-origin > button:has(svg)')?.textContent).toBe(
    'Use my location',
  );
  expect(text()).not.toMatch(/Starting from|your location|Your location|Finding your street/);
}

describe('"Change"', () => {
  it.each(EVERY)('removes a start from the %s in "%s"', async (start, mode) => {
    await open(start, mode);
    expectStart();
    await press('Change');
    expectNoStart();
    expect(search().value).toBe('');
    expect(document.activeElement).toBe(search());
    // Nor is it there in the other mode, where "Plan trip" asks for one.
    await press('Pick stops yourself');
    expectNoStart();
    await press('Describe your trip');
    expectNoStart();
    type(composer(), REQUEST);
    await press('Plan trip');
    expect(text()).toContain('Add where you are starting from.');
    expect(document.activeElement).toBe(search());
    expect(turns()).toBe(0);
  });

  it('lets another start be chosen, and that one is planned from', async () => {
    await open('device', 'Describe your trip');
    await press('Change');
    await pickPlace('Search for a starting place', 'Memorial University');
    expectStart();
    type(composer(), REQUEST);
    await press('Plan trip');
    expect(api.sent('/ai/plan-turn')[0]?.body).toMatchObject({ origin: { kind: 'place' } });
  });
});

describe('a route made by hand', () => {
  it.each(['device', 'typed'] as const)('goes with its start from the %s', async (start) => {
    await open(start, 'Pick stops yourself');
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(hasButton('Confirm trip')).toBe(true);
    expect(document.querySelector('[data-line]')).not.toBeNull();
    await press('Change');
    expectNoStart();
    expect(hasButton('Confirm trip')).toBe(false);
    expect(text()).not.toContain('Your route');
    expect(document.querySelector('[data-line]')).toBeNull();
    // The destination stays, and the next start makes a new route to it.
    expect(chosen('destination')).toBe('Avalon Mall');
    await pickPlace('Search for a starting place', 'Memorial University');
    expect(hasButton('Confirm trip')).toBe(true);
  });

  it('does not come back when it was still on its way', async () => {
    holdRoute = true;
    await open('typed', 'Pick stops yourself');
    await pickPlace('Search for a destination', 'Avalon Mall');
    await press('Change');
    await answer('/routes/preview', fuelCafePlan().route);
    expectNoStart();
    expect(hasButton('Confirm trip')).toBe(false);
    expect(document.querySelector('[data-line]')).toBeNull();
  });
});

describe('a late answer', () => {
  it.each([
    ['the street name', () => answer('/location/label', { label: '230 Elizabeth Avenue' })],
    ['no street name', () => answer('/location/label', { label: null })],
    ['the end of the wait for it', () => pass(5_000)],
    // Some browsers call back again for the same request.
    ['the same position again', () => Promise.resolve(fixes[0]?.())],
  ])('does not bring the start back: %s', async (_, late) => {
    await open('device', 'Describe your trip');
    await press('Change');
    await late();
    await pass();
    expectNoStart();
    expect(text()).not.toContain('Elizabeth');
  });

  it('with an older position does not bring it back after a typed start was removed', async () => {
    mountApp();
    await pass();
    await press('Use my location');
    await pickPlace('Search for a starting place', 'Memorial University');
    await press('Change');
    fixes[0]?.();
    await pass();
    expectNoStart();
    expect(waiting).toHaveLength(0); // no street name was asked for either
  });
});
