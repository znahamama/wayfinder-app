// A trip under way without a server: the browser is told what the API would say, so that every card and
// every message can be on screen at once, with the longest names. What a trip does is tested against
// the real API in trip.spec.ts. This is for where things stand.
import {
  encodePolyline,
  type NavigationView,
  type RoadClosure,
  type TripChange,
} from '@wayfinder/shared';
import { HOSTILE_NAME } from '../apps/server/e2e/places.js';
import { useFakeMap } from './fakeGoogle.js';
import type { Page, Route } from '@playwright/test';

const TRIP = '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const PROPOSAL = '9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const ZONE = 'America/St_Johns';
const AT = '2026-12-19T19:30:20.000Z';
const at = (minutes: number) => new Date(Date.parse(AT) + minutes * 60_000).toISOString();

const START = { lat: 47.5738, lng: -52.7329 };
/** Metres to the east and to the north of the start. */
const point = (east: number, north: number) => ({
  lat: START.lat + north / 111_195,
  lng: START.lng + east / (111_195 * Math.cos((START.lat * Math.PI) / 180)),
});
const PATH = [
  point(0, 0),
  point(300, -80),
  point(620, 40),
  point(980, 60),
  point(1500, 420),
  point(1900, 500),
  point(2300, 900),
  point(2900, 1000),
];
const CAR = point(620, 40);

export const NAMES = {
  short: ['Irving Oil', 'Signal Hill'],
  long: [
    HOSTILE_NAME,
    'The Newfoundland and Labrador Centre for Health Information and Community Services',
  ],
} as const;
export type Names = keyof typeof NAMES;

export const stopOf = (seq: 0 | 1, names: Names = 'short') => ({
  id: `${seq + 1}d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f`,
  seq,
  kind: seq === 0 ? ('stop' as const) : ('destination' as const),
  category: seq === 0 ? ('fuel' as const) : null,
  label: seq === 0 ? 'Gas station' : 'Destination',
  name: NAMES[names][seq],
});
const DEADLINE = { display: '5:00 PM NT today', status: 'on_time' as const, marginMinutes: 9 };

export const viewOf = (
  names: Names = 'short',
  patch: Partial<NavigationView> = {},
): NavigationView => ({
  tripId: TRIP,
  status: 'active',
  revision: 2,
  timeZone: ZONE,
  lastSeq: 1,
  routeRevision: 1,
  route: {
    revision: 1,
    encodedPolyline: encodePolyline(PATH),
    distanceMeters: 3400,
    source: 'google_routes_traffic_aware',
    stops: [
      { seq: 0, ...PATH[4]! },
      { seq: 1, ...PATH[7]! },
    ],
  },
  waitingForLocation: false,
  position: { ...CAR, accuracyM: 8 },
  nextStop: stopOf(0, names),
  arrived: false,
  stopsLeft: 2,
  stopCount: 2,
  arrivedBy: null,
  offRoute: false,
  rerouting: false,
  reroutingPaused: false,
  notice: null,
  eta: {
    arrivalIso: at(51),
    asOfIso: AT,
    drivingMinutes: 19,
    stopMinutes: 7,
    stopTimeUnknown: false,
    next: patch.arrived ? null : { arrivalIso: at(9), minutes: 8, meters: 2_860 },
  },
  deadline: { ...DEADLINE, worseAfterReroute: false },
  ...patch,
});

export const arrivedAt = (seq: 0 | 1, names: Names = 'short'): Partial<NavigationView> => ({
  arrived: true,
  arrivedBy: 'location',
  nextStop: stopOf(seq, names),
  stopsLeft: 2 - seq,
});

export const closureOf = (patch: Partial<RoadClosure> = {}): RoadClosure => ({
  id: '4d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
  source: 'simulated',
  reportedIso: AT,
  notice: 'Bridge work on the way to the harbour. Please follow the signs at the side of the road.',
  encodedPolyline: encodePolyline([point(1000, 74), point(1180, 199)]),
  place: 'ahead',
  aheadM: 600,
  state: 'offered',
  message: null,
  canSearch: false,
  tooLate: false,
  offer: {
    proposal: { proposalId: PROPOSAL, planDigest: 'a'.repeat(64), expiresAt: at(30) },
    turnOffInM: 200,
    detour: {
      asOfIso: AT,
      arrivalIfOpenIso: at(51),
      arrivalIso: at(52),
      extraMinutes: 1,
      extraMeters: 405,
      deadline: { ...DEADLINE, marginMinutes: 8 },
      encodedPolyline: encodePolyline([CAR, point(800, 330), point(1250, 480), PATH[4]!]),
      notes: [
        'Your stops and their order stay the same.',
        'Tolls on the way were not checked.',
        'The opening hours of your stops and the destination were not checked again.',
      ],
    },
  },
  ...patch,
});

const changeOf = (names: Names): TripChange => ({
  category: 'pharmacy',
  name: names === 'short' ? 'Barnacle Pharmacy' : HOSTILE_NAME,
  shortAddress: '1 Barnacle Road, St. John’s',
  seq: 1,
  after: 'Gas station',
  before: 'Destination',
  stopMinutes: 10,
  asOfIso: AT,
  stopArrivalIso: at(30),
  hours: 'not_verified',
  arrivalBeforeIso: at(51),
  arrivalAfterIso: at(65),
  extraMinutes: 14,
  deadline: { ...DEADLINE, status: 'late', marginMinutes: -5 },
  conflict:
    names === 'short' ? null : 'None of the 3 places that were compared keeps your deadline.',
  notes: [
    'This route goes through the simulated closure.',
    'Not used for this stop, as you asked: your saved accessibility need.',
    'Requirements of your first plan, such as accessibility, were not checked.',
    'The opening hours of your other stops and the destination were not checked again.',
  ],
  timeZone: ZONE,
});

/** The page as it is when the tab is loaded again during this trip. */
export async function openFakeTrip(
  page: Page,
  view: NavigationView,
  names: Names = 'short',
): Promise<{ now: (patch: Partial<NavigationView>) => void }> {
  let current = view;
  await useFakeMap(page);
  await page.context().grantPermissions(['geolocation']);
  const place = view.position ?? CAR;
  await page.context().setGeolocation({ latitude: place.lat, longitude: place.lng, accuracy: 10 });
  await page.addInitScript((id) => sessionStorage.setItem('wayfinder.trip', id), TRIP);
  const answer = (route: Route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const rest = pathname.replace(`/api/v1/trips/${TRIP}`, '');
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (rest === '/navigation') return json(current);
    if (rest === '/location') {
      const { seq } = request.postDataJSON() as { seq: number };
      return json({ ...current, route: undefined, lastSeq: seq });
    }
    if (rest === '/start') return new Promise<void>(() => undefined); // it waits for a position
    if (rest === '/complete') {
      const ended = { status: 'completed' as const, nextStop: null, eta: null, deadline: null };
      current = { ...current, ...ended, position: null, arrived: false, stopsLeft: 0, revision: 9 };
      return json({ tripId: TRIP, status: 'completed', revision: 9 });
    }
    if (rest === '/changes') {
      const proposal = { proposalId: PROPOSAL, planDigest: 'b'.repeat(64), expiresAt: at(30) };
      return json({ kind: 'proposal', proposal, change: changeOf(names) });
    }
    if (rest === '') {
      const stops = ([0, 1] as const).map((seq) => {
        const { kind, category, label, name } = stopOf(seq, names);
        return { kind, category, label, name, shortAddress: null, dwellMin: null };
      });
      return json({
        ...{ id: TRIP, status: current.status, revision: 2, originLabel: 'Current location' },
        ...{ deadlineLocal: null, timeZone: ZONE, createdAt: AT, confirmedAt: AT },
        ...{ stops, namesAvailable: true },
      });
    }
    if (pathname === '/api/v1/health') return json({ status: 'ok', db: 'ok' });
    if (pathname === '/api/v1/me') return json({ userId: TRIP, sessionExpiresAt: at(600) });
    return json({}, 503);
  };
  await page.route(({ pathname }) => pathname.startsWith('/api/'), answer);
  await page.goto('/');
  return { now: (patch) => (current = { ...current, ...patch }) };
}
