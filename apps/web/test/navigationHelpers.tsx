// The real App against a small fake server that speaks the navigation endpoints.
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import type { GpsSample, NavigationView, TripStatus } from '@wayfinder/shared';
import { App } from '../src/App';

export const TRIP = '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
export const OTHER = '8d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
/** The stops of the trip, by the id of their row. */
export const FUEL_STOP = '1d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
export const MALL_STOP = '2d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
export const NEW_STOP = '3d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const ZONE = 'America/St_Johns';

const LINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

export const view = (patch: Partial<NavigationView> = {}): NavigationView => ({
  tripId: TRIP,
  status: 'active',
  revision: 2,
  timeZone: ZONE,
  lastSeq: 1,
  routeRevision: 1,
  waitingForLocation: false,
  position: { lat: 47.5, lng: -52.7, accuracyM: 8 },
  nextStop: {
    id: FUEL_STOP,
    seq: 0,
    kind: 'stop',
    category: 'fuel',
    label: 'Gas station',
    name: 'Iceberg Fuels',
  },
  arrived: false,
  stopsLeft: 2,
  stopCount: 2,
  arrivedBy: null,
  offRoute: false,
  rerouting: false,
  reroutingPaused: false,
  notice: null,
  eta: {
    arrivalIso: '2026-12-19T19:57:00.000Z',
    asOfIso: '2026-12-19T19:30:20.000Z',
    drivingMinutes: 17,
    stopMinutes: 10,
    stopTimeUnknown: false,
    // As the server does it: nothing is left of the way while the user is at the stop.
    next: patch.arrived
      ? null
      : { arrivalIso: '2026-12-19T19:39:00.000Z', minutes: 8, meters: 2_860 },
  },
  deadline: null,
  ...patch,
});

export const route = (revision = 1, encodedPolyline = LINE) => ({
  revision,
  encodedPolyline,
  distanceMeters: 2000,
  source: 'google_routes_traffic_aware' as const,
  stops: [
    { seq: 0, lat: 40.7, lng: -120.95 },
    { seq: 1, lat: 43.252, lng: -126.453 },
  ],
});

const detail = (id: string, status: TripStatus, name: string) => ({
  id,
  status,
  revision: 1,
  originLabel: 'Current location',
  deadlineLocal: null,
  timeZone: ZONE,
  createdAt: '2026-12-19T19:00:00.000Z',
  confirmedAt: '2026-12-19T19:00:00.000Z',
  stops: [
    {
      kind: 'destination',
      category: null,
      label: 'mall',
      name,
      shortAddress: null,
      dwellMin: null,
    },
  ],
  namesAvailable: true,
});

/** Answers by "METHOD path-after-/trips/". A test replaces what it needs. */
export interface FakeServer {
  status: TripStatus;
  nav: NavigationView;
  onSample: (sample: GpsSample) => NavigationView | Response;
  onStart: (sample: GpsSample) => Response | null;
  onGet: () => Promise<NavigationView> | NavigationView;
  requests: { path: string; body: unknown; key: string | null }[];
}

export const refusal = (status: number, code: string, extra: object = {}) =>
  Response.json({ error: { code, message: code, ...extra } }, { status });

export function fakeServer(status: TripStatus = 'confirmed'): FakeServer {
  let nav = view(
    status === 'confirmed'
      ? { status, revision: 1, routeRevision: 0, lastSeq: null, nextStop: null, eta: null }
      : { status, route: route() },
  );
  const server: FakeServer = {
    status,
    get nav() {
      return nav;
    },
    // As the server does it: nothing is left of the way while the user is at the stop.
    set nav(next) {
      nav = next.arrived && next.eta ? { ...next, eta: { ...next.eta, next: null } } : next;
    },
    onSample: (sample) => ({ ...server.nav, lastSeq: sample.seq, route: undefined }),
    onStart: () => null,
    onGet: () => server.nav,
    requests: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      server.requests.push({ path, body, key: headers['Idempotency-Key'] ?? null });
      const ended = (to: TripStatus) => {
        server.status = to;
        server.nav = view({ status: to, revision: 9, nextStop: null, eta: null, position: null });
        return Response.json({ tripId: TRIP, status: to, revision: 9 });
      };
      const [, id, rest = ''] = /^\/api\/v1\/trips\/([^/?]+)\/?(.*)$/.exec(path) ?? [];
      if (path === '/api/v1/trips') {
        const trip = detail(TRIP, server.status, '');
        const summary = {
          ...trip,
          destinationLabel: 'the mall',
          destinationName: null,
          stopCount: 1,
        };
        return Response.json({ trips: [summary], timeZone: ZONE, nextCursor: null });
      }
      if (!id) return Response.json({}, { status: 503 });
      if (rest === '') {
        return Response.json(
          id === OTHER
            ? detail(OTHER, 'active', 'Codfish College')
            : detail(TRIP, server.status, 'Puffin Plaza Mall'),
        );
      }
      if (id === OTHER && rest === 'cancel') {
        return Response.json({ tripId: OTHER, status: 'cancelled', revision: 3 });
      }
      switch (rest) {
        case 'navigation':
          return Response.json(await server.onGet());
        case 'start': {
          const refused = server.onStart(body as GpsSample);
          if (refused) return refused;
          server.status = 'active';
          server.nav = view({ route: route(), lastSeq: (body as GpsSample).seq });
          return Response.json({ tripId: TRIP, status: 'active', revision: 2 });
        }
        case 'location': {
          const answer = server.onSample(body as GpsSample);
          return answer instanceof Response ? answer : Response.json(answer);
        }
        case 'stops/0/arrive':
          // As the server: only for the stop that the page was asked about.
          if ((body as { stopId?: string }).stopId !== server.nav.nextStop?.id) {
            return refusal(409, 'stop_not_next');
          }
          server.nav = { ...server.nav, revision: server.nav.revision + 1, arrived: true };
          return Response.json(server.nav);
        case 'stops/0/complete':
          server.nav = view({
            revision: server.nav.revision + 1,
            routeRevision: 2,
            route: { ...route(2), stops: route().stops.slice(1) },
            lastSeq: server.nav.lastSeq,
            nextStop: {
              id: MALL_STOP,
              seq: 1,
              kind: 'destination',
              category: null,
              label: 'mall',
              name: 'Puffin Plaza Mall',
            },
            stopsLeft: 1,
          });
          return Response.json(server.nav);
        case 'complete':
          return ended('completed');
        case 'cancel':
          return ended('cancelled');
        default:
          return Response.json({}, { status: 503 });
      }
    }),
  );
  return server;
}

export const sent = (server: FakeServer, rest: string) =>
  server.requests.filter(({ path }) => path.endsWith(`/${rest}`));

export const text = () => document.body.textContent;

/** Lets promises and timers of this many fake milliseconds run. */
export const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A button's name: its words, or the label of a button that shows only an icon. */
const nameOf = (b: HTMLButtonElement) => b.getAttribute('aria-label') ?? b.textContent;

export async function press(label: string): Promise<void> {
  // The last one: a dialog comes after the button that opened it.
  const found = [...document.querySelectorAll('button')].filter((b) => nameOf(b) === label);
  const target = found.at(-1);
  if (!target) throw new Error(`No button "${label}" in: ${text()}`);
  if (target.disabled) throw new Error(`"${label}" is disabled`);
  act(() => target.click());
  await pass();
}
export const hasButton = (label: string) =>
  [...document.querySelectorAll('button')].some((b) => nameOf(b) === label);

let root: Root | undefined;
export function mountApp(): void {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  // jsdom does not open dialogs.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  act(() => root?.render(<App />));
}
export function unmountApp(): void {
  act(() => root?.unmount());
  sessionStorage.clear(); // the next test has a tab of its own
  vi.unstubAllGlobals();
  vi.useRealTimers();
}

/** The tab loads the page again: only what it stored is still there. */
export function reloadApp(): void {
  act(() => root?.unmount());
  mountApp();
}

/** Every sentence in the menu, which is closed again. */
export async function menuNotes(): Promise<string[]> {
  await press('More trip actions');
  const notes = [...document.querySelectorAll('.wf-menu-note')].map((note) => note.textContent);
  await press('More trip actions');
  return notes;
}
/** The one with the "as of". Null: there is none. */
export const etaInMenu = async (): Promise<string | null> =>
  (await menuNotes()).find((note) => note.startsWith('ETA ')) ?? null;

/** "Mark as arrived" from the menu, up to the question. */
export async function askArrived(): Promise<void> {
  await press('More trip actions');
  await press('Mark as arrived');
}
/** On the way to a stop. Only then a stop can be added. */
export const isDriving = (): boolean => hasButton('Add a stop');

/** What is seen of a part of the page while its "Details" are closed. */
export function withoutDetails(part: Element | null): string {
  const copy = part?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll('.wf-trip-details-body').forEach((body) => body.remove());
  return copy?.textContent ?? '';
}
export const inDetails = (part: Element | null): string =>
  part?.querySelector('.wf-trip-details-body')?.textContent ?? '';

/** Through the history, as a user does it. */

export async function openTrip(button: 'Start trip' | 'Open navigation'): Promise<void> {
  await pass();
  await press('History');
  const trip = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.includes('the mall'),
  );
  act(() => trip?.click());
  await pass();
  await press(button);
}

/** jsdom applies the real style sheet once it is in the page. */
export function addStyles(): void {
  const style = document.createElement('style');
  // jsdom does not resolve custom properties, so the token values go in first.
  const tokens = new Map(
    [...readFileSync('src/styles/tokens.css', 'utf8').matchAll(/(--wf-[\w-]+):\s*([^;]+);/g)].map(
      ([, name, value]) => [name, value] as [string, string],
    ),
  );
  style.textContent = [
    'styles/base.css',
    'styles.css',
    'styles/planning.css',
    'styles/trip.css',
    'styles/live.css',
  ]
    .map((path) => readFileSync(`src/${path}`, 'utf8'))
    .join('\n')
    .replace(/var\((--wf-[\w-]+)\)/g, (_, name: string) => tokens.get(name) ?? '');
  document.body.append(style);
}

/** A device whose GPS the test controls. */
export function fakeDevice() {
  let onFix: PositionCallback | undefined;
  let onError: PositionErrorCallback | null | undefined;
  const geolocation = {
    watchPosition: vi.fn((ok: PositionCallback, bad?: PositionErrorCallback | null) => {
      [onFix, onError] = [ok, bad];
      return 7;
    }),
    clearWatch: vi.fn(),
    getCurrentPosition: vi.fn(),
  };
  Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });
  return {
    geolocation,
    fix: async (lat: number, accuracy = 8, timestamp = Date.now()) => {
      const coords = { latitude: lat, longitude: -52.7, accuracy };
      act(() => onFix?.({ coords, timestamp } as GeolocationPosition));
      await pass();
    },
    fail: async (code: 1 | 2 | 3) => {
      const error = { code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
      act(() => onError?.(error as GeolocationPositionError));
      await pass();
    },
  };
}
