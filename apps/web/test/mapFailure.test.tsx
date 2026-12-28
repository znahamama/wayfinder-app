// @vitest-environment jsdom
// A map that fails must never take the rest of the page with it. The real App, with a fake Google
// library and a fake server.
import { StrictMode, act, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import packageJson from '../package.json';
import { App } from '../src/App';
import { MAP_RETRY_TIMEOUT_MS, resetMapLibrary } from '../src/mapRetry';

const map = vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  return { mounts: 0, throws: false, resets: 0, onError: () => {}, onDrawn: () => {} };
});

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => (map.resets += 1),
  APIProvider: (props: { children: ReactNode; onError: () => void }) => {
    useEffect(() => {
      map.mounts += 1;
      map.onError = props.onError;
    }, []);
    return props.children;
  },
  Map: (props: { children: ReactNode; onTilesLoaded: () => void }) => {
    useEffect(() => {
      map.onDrawn = props.onTilesLoaded;
    }, [props.onTilesLoaded]);
    return <div data-testid="map">{props.children}</div>;
  },
  AdvancedMarker: () => {
    if (map.throws) throw new Error('google.maps.marker is undefined');
    return null;
  },
  Polyline: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const place = (ref: string, name: string) => ({
  ref,
  name,
  shortAddress: '1 Example Road',
  openNow: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
});
const route = {
  routeRef: 'r',
  distanceMeters: 2000,
  durationSeconds: 420,
  etaIso: '2026-12-19T19:34:00.000Z',
  legs: [{ distanceMeters: 2000, durationSeconds: 420 }],
  waypoints: [
    { kind: 'origin', lat: 47.5, lng: -52.7 },
    { kind: 'destination', lat: 47.6, lng: -52.8 },
  ],
  encodedPolyline: 'x',
  computedAtIso: '2026-12-19T19:27:00.000Z',
  source: 'google_routes_traffic_aware',
  timeZone: 'America/St_Johns',
};
const proposal = {
  proposalId: '5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
  planDigest: 'a'.repeat(64),
  expiresAt: '2026-12-19T19:42:00.000Z',
};
const plan = {
  ...proposal,
  kind: 'plan',
  // B1 (increment 2): the arrival and hours of each place, and the departure.
  stops: [{ ref: 'b', name: 'Puffin Plaza', arrivalIso: route.etaIso, hours: 'open_at_arrival' }],
  route,
  timeZone: route.timeZone,
  timing: {
    departIso: '2026-12-19T19:27:00.000Z',
    drivingSeconds: 420,
    stopMinutes: 0,
    arrivalIso: route.etaIso,
  },
  explanation: 'Estimated arrival is 4:04 PM NT.',
  solveId: 'sv_1',
  objective: 'fastest',
  constraintSummary: [],
  why: [],
  warnings: [],
  rejected: [],
  notes: [],
  alternatives: [],
  counts: { evaluated: 1, verified: 1 },
  calls: { searches: 0, matrixElements: 0, routes: 1 },
  allStopsRequired: true,
  trace: {
    traceId: '0b8f6a52-5d0c-4c53-9f0e-2f4f3f1f7a11',
    promptVersion: 'v',
    model: 'm',
    modelCalls: 1,
    toolCalls: [],
    merged_duplicates: 0,
    mapsCalls: {
      destinationSearches: 1,
      stopSearches: 1,
      matrixElements: 16,
      routes: 4,
      placeLookups: 0,
      requests: 7,
    },
    latencyMs: 1,
    inputTokens: 1,
    outputTokens: 1,
    estimatedCostUsd: 0.01,
    usageComplete: true,
  },
};
const ANSWERS: Record<string, unknown> = {
  '/api/v1/places/search': {
    candidates: [place('a', 'Harbour Start'), place('b', 'Puffin Plaza')],
  },
  '/api/v1/routes/preview': route,
  '/api/v1/proposals': proposal,
  '/api/v1/ai/plan-turn': plan,
  [`/api/v1/proposals/${proposal.proposalId}/confirm`]: {
    tripId: '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
    revision: 1,
    status: 'confirmed',
  },
  '/api/v1/trips': { trips: [], timeZone: route.timeZone, nextCursor: null },
};

let root: Root;
const text = () => document.body.textContent;
const hasMap = () => document.querySelector('[data-testid=map]') !== null;

function button(label: string, nth = 0): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')].filter((b) => b.textContent.includes(label));
  const found = all[nth];
  if (!found) throw new Error(`No button "${label}" in: ${text()}`);
  return found;
}
const click = (label: string, nth = 0) =>
  act(async () => {
    button(label, nth).click();
    await new Promise((done) => setTimeout(done, 0));
  });

function type(label: string, value: string): void {
  const field = [...document.querySelectorAll('label')]
    .find((l) => l.textContent.includes(label))
    ?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!field) throw new Error(`No field "${label}"`);
  act(() => {
    // React ignores a value set through its own patched property.
    const proto = Object.getPrototypeOf(field) as object;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pickStart(): Promise<void> {
  type('Search for a starting place', 'harbour');
  await click('Search', 0);
  await click('Harbour Start');
}
async function previewRoute(): Promise<void> {
  await pickStart();
  type('Search for a destination', 'plaza');
  await click('Search', 0); // the start has folded to one line, so this is the only Search
  await click('Puffin Plaza');
}
const refuseKey = () => act(() => window.gm_authFailure?.());

function expectFallback(): void {
  expect(hasMap()).toBe(false);
  expect(text()).toContain('The map could not be loaded. Your route details are still shown.');
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) =>
      Promise.resolve(
        path in ANSWERS ? Response.json(ANSWERS[path]) : Response.json({}, { status: 503 }),
      ),
    ),
  );
  Object.assign(map, { mounts: 0, throws: false, resets: 0 });
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  // An error that no boundary catches empties the page; React also reports caught ones here.
  root = createRoot(container, { onCaughtError: () => undefined });
  act(() => root.render(<App />));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps the AI-free route and confirming when drawing the route throws', async () => {
  map.throws = true;
  expect(hasMap()).toBe(true);
  await previewRoute();
  expectFallback();
  expect(text()).toContain('Arrive 4:04 PM NT, driving only');
  await click('Confirm trip');
  expect(text()).toContain('Trip saved.');
  await click('Open History');
  expect(text()).toContain('No saved trips.');
});

it('keeps the assistant plan and confirming when drawing the route throws', async () => {
  map.throws = true;
  await pickStart();
  type('Describe your trip', 'to the plaza');
  await click('Plan trip');
  expectFallback();
  expect(text()).toContain('Estimated arrival is 4:04 PM NT.');
  await click('Review trip');
  await click('Save for later');
  expect(text()).toContain('Trip saved');
});

it('replaces the map when Google refuses the key, and planning still works', async () => {
  refuseKey();
  expectFallback();
  await previewRoute();
  expectFallback();
  expect(button('Confirm trip').disabled).toBe(false);
});

it('replaces the map when the script does not load', () => {
  act(() => map.onError());
  expectFallback();
  expect(text()).toContain('Describe your trip');
});

it('mounts the map again once for each "Try map again", and never by itself', async () => {
  refuseKey();
  await previewRoute();
  expect(map.mounts).toBe(1);

  await click('Try map again');
  expect(hasMap()).toBe(true);
  expect(map).toMatchObject({ mounts: 2, resets: 1 });
  expect(text()).not.toContain('The map could not be loaded');
  expect(text()).toContain('Confirm trip'); // the route is still there

  refuseKey(); // refused again: back to the message, with no further attempt
  expectFallback();
  expect(map.mounts).toBe(2);
});

it.each([
  ['stays empty, because Google reports a refusal only once', false],
  ['draws', true],
])('after a retry, a map that %s', (_, draws) => {
  vi.useFakeTimers();
  refuseKey();
  act(() => button('Try map again').click());
  if (draws) act(() => map.onDrawn());
  act(() => {
    vi.advanceTimersByTime(MAP_RETRY_TIMEOUT_MS);
  });
  if (draws) expect(hasMap()).toBe(true);
  else expectFallback();
  expect(map.mounts).toBe(2);
});

it('reloads the page when the library has no reset function', () => {
  const reload = vi.fn();
  expect(resetMapLibrary(undefined, reload)).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);
  const reset = vi.fn();
  expect(resetMapLibrary(reset, reload)).toBe(true);
  expect(reset).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('has the internal reset function in the real library, at the exact pinned version', async () => {
  const name = '@vis.gl/react-google-maps';
  const library = await vi.importActual<Record<string, unknown>>(name);
  expect(packageJson.dependencies[name]).toBe(library.VERSION); // a range would not be equal
  expect(library.__resetModuleState).toBeTypeOf('function');
});

it('still hears a refusal in StrictMode, which mounts everything twice', () => {
  act(() =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
  refuseKey();
  expectFallback();
});
