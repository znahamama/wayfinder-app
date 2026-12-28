// @vitest-environment jsdom
// Review of an AI plan: "Confirm and start" saves and opens the trip, "Save for later" only saves.
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenTripContext } from '../../src/openTrip';
import { SolvedFlow } from '../../src/planning/SolvedFlow';
import { forgetNames, namesFor } from '../../src/trip/confirmedNames';
import { fuelCafePlan } from '../fixtures/increment2';
import {
  OTHER,
  TRIP,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  pass,
  press,
  refusal,
  route,
  sent,
  text,
  unmountApp,
  view,
  type FakeServer,
} from '../navigationHelpers';
import { pickStart, plan, planningApi } from './planningHelpers';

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

const START = 'Confirm and start';
const SAVE = 'Save for later';
const BACK = 'Back to plans';
type Handler = (path: string, init?: RequestInit) => Promise<Response>;
type Confirm = () => Response | Promise<Response>;

let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(() => {
  unmountApp();
  forgetNames();
});

const saved = () =>
  Response.json({ tripId: TRIP, revision: 1, status: 'confirmed' }, { status: 201 });

/** The real App on Review, with the trip server and the planning server together. */
async function review() {
  const trips: FakeServer = fakeServer('confirmed');
  const onTrips = globalThis.fetch as unknown as Handler;
  planningApi(fuelCafePlan());
  const onPlanning = globalThis.fetch as unknown as Handler;
  const server = { trips, confirm: saved as Confirm, keys: [] as (string | null)[] };
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path.startsWith('/api/v1/trips')) return onTrips(path, init);
    if (path.endsWith('/confirm')) {
      server.keys.push(new Headers(init?.headers).get('Idempotency-Key'));
      return server.confirm();
    }
    return onPlanning(path, init);
  });
  mountApp();
  await pickStart();
  await plan('Avalon Mall with a gas stop and a coffee');
  await press('Review trip');
  return server;
}
/** Holds the answer to the confirm request. */
function hold(server: { confirm: Confirm }) {
  let answer: (response: Response) => void = () => undefined;
  server.confirm = () => new Promise((resolve) => (answer = resolve));
  return async () => {
    answer(saved());
    await pass();
  };
}
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const tripOpen = () => document.querySelector('.wf-trip') !== null;
/** "Trip saved" is the planning stage behind an open trip too, so it has to be visible. */
const savedShown = () => {
  const title = [...document.querySelectorAll('h2')].find((h) => h.textContent === 'Trip saved');
  return title !== undefined && title.closest('[hidden]') === null;
};

describe('Confirm and start', () => {
  it('saves and opens the trip with one press, with all its names on its first screen', async () => {
    const server = await review();
    server.trips.onStart = () => {
      server.trips.nav = view({ route: route(), stopCount: 3, stopsLeft: 3 });
      return Response.json({ tripId: TRIP, status: 'active', revision: 2 });
    };
    expect(server.keys).toHaveLength(0);
    await press(START);
    expect(server.keys).toHaveLength(1);
    expect(tripOpen()).toBe(true);
    expect(savedShown()).toBe(false);
    expect(sent(server.trips, 'start')).toHaveLength(0); // it waits for the first position
    await device.fix(47.5);
    expect(sent(server.trips, 'start')).toHaveLength(1);
    const names = fuelCafePlan().stops.map(({ name }) => name);
    const trip = document.querySelector('.wf-trip')?.textContent ?? '';
    // The server names only the stop ahead. The later ones come from the plan.
    for (const name of names.slice(1)) expect(trip).toContain(name);
  });

  it('knows the names when the trip is opened, before anything is drawn', async () => {
    const answer = fuelCafePlan();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.stubGlobal('fetch', () => Promise.resolve(saved()));
    const container = document.createElement('div');
    document.body.replaceChildren(container);
    const root = createRoot(container);
    const none = () => undefined;
    const opened: unknown[] = [];
    const ranking = {
      rerank: none,
      reranking: false,
      rerankProblem: null,
      retryRerank: null,
      rerankStale: false,
      rankedAgain: false,
    };
    act(() =>
      root.render(
        <OpenTripContext value={(id) => opened.push([id, namesFor(id, answer.stops.length)])}>
          <SolvedFlow
            answer={answer}
            ranking={ranking}
            onEdit={none}
            onPlanAgain={none}
            onLeavePlans={none}
            onOpenHistory={none}
            announce={none}
          />
        </OpenTripContext>,
      ),
    );
    await press('Review trip');
    await press(START);
    const names = answer.stops.map(({ name, category }) => ({ name, category: category ?? null }));
    expect(opened).toEqual([[TRIP, names]]);
    act(() => root.unmount());
  });

  it('shows the existing prompt when another trip is active, and saves the trip once', async () => {
    const server = await review();
    server.trips.onStart = () => refusal(409, 'another_trip_active', { tripId: OTHER });
    await press(START);
    await device.fix(47.5);
    expect(text()).toContain('Another trip is active');
    expect(server.keys).toHaveLength(1);
    await press('Back to planning');
    expect(savedShown()).toBe(true);
    expect(hasButton('Start trip')).toBe(true);
  });

  it('only saves when the user went to History meanwhile, also after coming back', async () => {
    for (const comeBack of [false, true]) {
      const server = await review();
      const answer = hold(server);
      await press(START);
      await press('History');
      if (comeBack) await press('Back to planning');
      await answer();
      expect(tripOpen()).toBe(false);
      if (!comeBack) {
        expect(document.querySelector('.wf-history')).not.toBeNull();
        await press('Back to planning');
      }
      expect(savedShown()).toBe(true);
      expect(server.keys).toHaveLength(1);
      unmountApp();
    }
  });

  it('starts nothing when the plan has expired', async () => {
    const server = await review();
    server.confirm = () => refusal(409, 'proposal_expired');
    await press(START);
    expect(text()).toContain('This plan changed or expired');
    expect(tripOpen()).toBe(false);
    expect(savedShown()).toBe(false);
    expect([button(START).disabled, button(SAVE).disabled]).toEqual([true, true]);
    expect(button(BACK).disabled).toBe(false);
    // Start asked for the list. Nothing was asked about a trip of it.
    expect(server.trips.requests.filter(({ path }) => path !== '/api/v1/trips')).toEqual([]);
  });
});

describe('while it is being saved', () => {
  it.each([
    [START, SAVE],
    [SAVE, START],
  ])('only "%s" says so, and all three wait', async (used, other) => {
    const server = await review();
    const answer = hold(server);
    await press(used);
    const saving = button('Saving…');
    expect(saving.getAttribute('aria-busy')).toBe('true');
    expect(button(other).getAttribute('aria-busy')).toBeNull();
    expect([saving, button(other), button(BACK)].map((b) => b.disabled)).toEqual([
      true,
      true,
      true,
    ]);
    await answer();
  });

  // Both clicks come before the next render, so no button is disabled yet.
  it.each([
    [START, START, true],
    [SAVE, SAVE, false],
    [START, SAVE, true],
    [SAVE, START, false],
  ])('"%s" and then quickly "%s": one request, and the first one counts', async (a, b, opens) => {
    const server = await review();
    const answer = hold(server);
    const [first, second] = [button(a), button(b)];
    act(() => {
      first.click();
      second.click();
    });
    await pass(); // the request is on its way
    await answer();
    expect(server.keys).toHaveLength(1);
    expect(tripOpen()).toBe(opens);
    expect(savedShown()).toBe(!opens);
  });
});

it.each([
  [START, SAVE, true],
  [SAVE, START, false],
])('Retry repeats "%s", not the ignored press of "%s"', async (used, ignored, opens) => {
  const server = await review();
  server.confirm = () => refusal(503, 'internal');
  const [first, second] = [button(used), button(ignored)];
  act(() => {
    first.click();
    second.click();
  });
  await pass();
  server.confirm = saved;
  await press('Retry');
  expect(server.keys).toHaveLength(2);
  expect(tripOpen()).toBe(opens);
  expect(savedShown()).toBe(!opens);
});

it.each([
  [START, true],
  [SAVE, false],
])('Retry after an error repeats "%s", with the same key', async (choice, opens) => {
  const server = await review();
  server.confirm = () => refusal(503, 'internal');
  await press(choice);
  expect(tripOpen()).toBe(false);
  expect(savedShown()).toBe(false);
  server.confirm = saved;
  await press('Retry');
  expect(server.keys).toHaveLength(2);
  expect(server.keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(server.keys[1]).toBe(server.keys[0]);
  expect(tripOpen()).toBe(opens);
  expect(savedShown()).toBe(!opens);
});
