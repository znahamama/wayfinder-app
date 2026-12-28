// Typed answers of the server for UI increment 2: B1 plan data and place photos (D18). Every one is
// parsed with its shared schema in fixtures.test.ts, so they cannot drift from the contract. Places,
// names and links are invented.
import type {
  Candidate,
  NavigationView,
  PhotoCredit,
  PhotoCreditWithImage,
  PlanStop,
  PlanTurnResponse,
  PlanVariant,
  RoutePreviewResponse,
  TurnTrace,
} from '@wayfinder/shared';

type PlanAnswer = Extract<PlanTurnResponse, { kind: 'plan' }>;
type NoPlanAnswer = Extract<PlanTurnResponse, { kind: 'no_feasible_plan' }>;
type Clarification = Extract<PlanTurnResponse, { kind: 'clarification' }>;

const ZONE = 'America/St_Johns';
const DEPART = '2026-12-19T19:00:00.000Z';
const at = (minutes: number, seconds = 0) =>
  new Date(Date.parse(DEPART) + minutes * 60_000 + seconds * 1000).toISOString();

export const trace = (): TurnTrace => ({
  traceId: '0b6c5a8e-2f0d-4b8a-9a55-0d6f5d1a2c3e',
  promptVersion: 'planner.v3.2',
  model: 'claude-sonnet-5-5',
  modelCalls: 2,
  toolCalls: [
    { name: 'record_intent', ok: true, latencyMs: 2 },
    { name: 'search_places', ok: true, latencyMs: 310 },
    { name: 'solve_constraints', ok: true, latencyMs: 1400 },
  ],
  merged_duplicates: 0,
  mapsCalls: {
    destinationSearches: 1,
    stopSearches: 2,
    matrixElements: 6,
    routes: 3,
    placeLookups: 0,
    requests: 7,
  },
  latencyMs: 4200,
  inputTokens: 5100,
  outputTokens: 420,
  estimatedCostUsd: 0.0216,
  usageComplete: true,
});

/** Legs in travel order: one per place, the last one ends at the destination. */
const route = (ref: string, legsSeconds: number[]): RoutePreviewResponse => {
  const driving = legsSeconds.reduce((sum, s) => sum + s, 0);
  return {
    routeRef: ref,
    distanceMeters: driving * 11,
    durationSeconds: driving,
    etaIso: at(0, driving),
    legs: legsSeconds.map((s) => ({ distanceMeters: s * 11, durationSeconds: s })),
    waypoints: [],
    encodedPolyline: '_p~iF~ps|U_ulLnnqC',
    computedAtIso: DEPART,
    source: 'google_routes_traffic_aware',
    timeZone: ZONE,
  };
};

// ---- places ----

const OPEN_TIMES = [{ opens: '08:00', closes: '22:00' }];

/** Fuel: never shows a photo, so it has no hasPhoto. */
const FUEL: PlanStop = {
  ref: 'pl_fuel_A',
  name: 'Iceberg Fuels',
  category: 'fuel',
  stopMinutes: 7,
  stopTimeSource: 'estimate',
  arrivalIso: at(4),
  leaveIso: at(11),
  hours: 'open_for_visit',
  openTimes: OPEN_TIMES,
};
const CAFE: PlanStop = {
  ref: 'pl_cafe_A',
  name: 'Kittiwake Coffee',
  category: 'coffee',
  stopMinutes: 10,
  stopTimeSource: 'estimate',
  arrivalIso: at(14),
  leaveIso: at(24),
  hours: 'open_for_visit',
  openTimes: OPEN_TIMES,
  hasPhoto: true,
};
const MALL: PlanStop = {
  ref: 'pl_mall',
  name: 'Avalon Mall',
  arrivalIso: at(30),
  hours: 'open_at_arrival',
  openTimes: OPEN_TIMES,
  hasPhoto: true,
};

const variant = (
  id: string,
  stops: PlanStop[],
  legs: number[],
  stopMinutes: number,
): PlanVariant => {
  const driving = legs.reduce((sum, s) => sum + s, 0);
  // Times follow from the departure, these legs and the visits, as the server computes them.
  let ms = Date.parse(DEPART);
  stops = stops.map((stop, i) => {
    ms += (legs[i] ?? 0) * 1000;
    const arrivalIso = new Date(ms).toISOString();
    if (stop.category === undefined) return { ...stop, arrivalIso };
    ms += (stop.stopMinutes ?? 0) * 60_000;
    return { ...stop, arrivalIso, leaveIso: new Date(ms).toISOString() };
  });
  return {
    proposalId: `5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1${id}`,
    planDigest: id.repeat(64).slice(0, 64),
    expiresAt: at(15),
    stops,
    route: route(`rt_${id}`, legs),
    timing: {
      departIso: DEPART,
      drivingSeconds: driving,
      stopMinutes,
      arrivalIso: at(stopMinutes, driving),
    },
    constraintSummary: [
      { kind: 'stop', strength: 'must', status: 'satisfied', label: 'Gas station stop' },
      { kind: 'stop', strength: 'must', status: 'satisfied', label: 'Coffee stop' },
      { kind: 'opening_hours', strength: 'always', status: 'satisfied', label: 'Stops open' },
    ],
    warnings: [],
  };
};

const report = {
  solveId: 'sv_1',
  objective: 'fastest' as const,
  rejected: [],
  notes: [],
  counts: { evaluated: 4, verified: 3 },
  calls: { searches: 2, matrixElements: 6, routes: 3 },
  timeZone: ZONE,
};

const planAnswer = (winner: PlanVariant, alternatives: PlanAnswer['alternatives']) =>
  ({
    kind: 'plan',
    ...winner,
    ...report,
    constraintSummary: winner.constraintSummary,
    explanation: 'Stop 1 is a gas station and Stop 2 is coffee. Estimated arrival is 3:30 PM NT.',
    why: ['It ranks first for "Fastest" among the verified plans that meet your requirements.'],
    alternatives,
    allStopsRequired: true,
    trace: trace(),
  }) satisfies PlanAnswer;

/** Fuel then café then the mall. 240 s + 180 s + 120 s of driving, 7 + 10 min of stops. */
export function fuelCafePlan(): PlanAnswer {
  const fuel = { ...FUEL };
  const cafe = { ...CAFE, arrivalIso: at(11, 180), leaveIso: at(21, 180) };
  const mall = { ...MALL, arrivalIso: at(17, 540) };
  return planAnswer(variant('a', [fuel, cafe, mall], [240, 180, 120], 17), []);
}

/** The café's photo with its credit, chosen once (credit?size=large). */
export const cafeLargeCredit = (): PhotoCreditWithImage => ({
  authors: [
    { name: 'Cora Tern', uri: 'https://maps.google.com/maps/contrib/100000000000000000002' },
  ],
  photoMapsUri: 'https://www.google.com/maps/place//data=!3m4!1e2!3m2!1sfake-cafe-photo',
  imageUri: 'https://lh3.googleusercontent.com/place-photos/fake-cafe=w800',
});

/** The destination's photo, with two authors (credit?size=large). */
export const mallLargeCredit = (): PhotoCreditWithImage => ({
  authors: [
    { name: 'Ada Puffin', uri: 'https://maps.google.com/maps/contrib/100000000000000000001' },
    { name: 'Bert Gannet', uri: null },
  ],
  photoMapsUri: 'https://www.google.com/maps/place//data=!3m4!1e2!3m2!1sfake-mall-photo',
  imageUri: 'https://lh3.googleusercontent.com/place-photos/fake-mall=w800',
});

/** credit without size: no image, so it must never be shown with another image. */
export const mallCreditOnly = (): PhotoCredit => {
  const { authors, photoMapsUri } = mallLargeCredit();
  return { authors, photoMapsUri };
};

/** A stop whose hours are not verified, and an accessibility need the provider does not report. */
export function uncertainPlan(): PlanAnswer {
  const need = 'wheelchair_entrance' as const;
  const fuel: PlanStop = {
    ...FUEL,
    hours: 'not_verified',
    accessibility: [{ need, status: 'unknown' }],
  };
  const mall: PlanStop = {
    ...MALL,
    arrivalIso: at(7, 360),
    hours: 'not_verified',
    accessibility: [{ need, status: 'yes' }],
  };
  const plan = variant('b', [fuel, mall], [240, 120], 7);
  plan.constraintSummary = [
    { kind: 'stop', strength: 'must', status: 'satisfied', label: 'Gas station stop' },
    {
      kind: 'opening_hours',
      strength: 'always',
      status: 'unknown',
      label: 'Stops open for the whole visit',
      note: 'Opening hours not verified for Stop 1.',
    },
    {
      kind: 'accessibility',
      strength: 'prefer',
      status: 'unknown',
      label: 'Wheelchair-accessible entrance',
      note: 'Not reported for: Stop 1.',
    },
  ];
  plan.warnings = ['Opening hours not verified for Stop 1.'];
  return planAnswer(plan, []);
}

/** A winner and two alternatives. The second alternative has another gas station (another ref). */
export function winnerWithAlternatives(): PlanAnswer {
  const winner = fuelCafePlan();
  const same = variant('c', winner.stops, [240, 200, 120], 17);
  same.timing.arrivalIso = at(17, 560);
  const otherFuel: PlanStop = { ...FUEL, ref: 'pl_fuel_B', name: 'Foghorn Gas' };
  const other = variant('d', [otherFuel, ...winner.stops.slice(1)], [300, 180, 120], 17);
  const extra = (plan: PlanVariant, minutes: number, meters: number, summary: string) => ({
    ...plan,
    totalMinutesDifference: minutes,
    distanceMetersDifference: meters,
    summary,
  });
  return planAnswer(winner, [
    extra(same, 0, 200, 'equally long and 0.2 km farther'),
    extra(other, 1, 700, '1 minute longer and 0.7 km farther'),
  ]);
}

/** The same plan as `plan`, with a waypoint for the start and for each of its stops. */
function withWaypoints<T extends PlanVariant>(plan: T): T {
  const last = plan.stops.length;
  const waypoints = [plan.route.waypoints, ...plan.stops].map((_, i) => ({
    kind: i === 0 ? ('origin' as const) : i === last ? ('destination' as const) : ('stop' as const),
    lat: 47.57 + i / 100,
    lng: -52.73 - i / 100,
  }));
  return { ...plan, route: { ...plan.route, waypoints } };
}

/** fuelCafePlan with waypoints, as a real answer has them. */
export const mappedPlan = (): PlanAnswer => withWaypoints(fuelCafePlan());

/** winnerWithAlternatives with waypoints. */
export function mappedAlternatives(): PlanAnswer {
  const answer = withWaypoints(winnerWithAlternatives());
  return { ...answer, alternatives: answer.alternatives.map(withWaypoints) };
}

/** Nothing fits the deadline; one option arrives later. */
export function noFeasiblePlan(): NoPlanAnswer {
  const option = variant('e', [{ ...FUEL }, { ...MALL, arrivalIso: at(7, 360) }], [240, 120], 7);
  return {
    kind: 'no_feasible_plan',
    ...report,
    constraintSummary: [
      {
        kind: 'deadline',
        strength: 'must',
        status: 'not_satisfied',
        label: 'Arrive by 3:10 PM NT',
      },
    ],
    message: 'The only plan checked with a real route does not meet every requirement.',
    binding: ['Arrive by 3:10 PM NT'],
    options: [
      {
        ...option,
        change: 'relax_deadline',
        summary:
          'Keep every stop and arrive by 3:13 PM NT instead of 3:10 PM NT (3 minutes later).',
      },
    ],
    trace: trace(),
  };
}

// ---- clarification ----

const candidate = (ref: string, name: string, hasPhoto?: boolean): Candidate => ({
  ref,
  name,
  shortAddress: `${name.length} Example Road, St. John's`,
  openNow: true,
  accessibility: { wheelchairParking: null, wheelchairEntrance: true },
  fuelTypes: null,
  distanceFromOriginM: 2400,
  ...(hasPhoto !== undefined && { hasPhoto }),
});

/** "Take me to the mall": one candidate has a photo, one has none. */
export function mallClarification(): Clarification {
  return {
    kind: 'clarification',
    offerId: 'of_1',
    slot: 'destination',
    question: 'Which one do you mean?',
    options: [
      candidate('pl_mall', 'Avalon Mall', true),
      candidate('pl_mall2', 'Harbour Mall', false),
    ],
    trace: trace(),
  };
}

/** Three places: the second has no location. */
export function locatedClarification(): Clarification {
  const at = (place: Candidate, lat: number, lng: number): Candidate => ({
    ...place,
    location: { lat, lng },
  });
  return {
    ...mallClarification(),
    options: [
      at(candidate('pl_mall', 'Avalon Mall'), 47.5605, -52.7541),
      candidate('pl_mall2', 'Harbour Mall'),
      at(candidate('pl_mall3', 'Avalon Mall Food Court'), 47.5606, -52.7542),
    ],
  };
}

/** The thumbnail of the candidate with a photo and its one-line credit (credit?size=thumb). */
export const candidateThumbCredit = (): PhotoCreditWithImage => ({
  authors: [
    { name: 'Ada Puffin', uri: 'https://maps.google.com/maps/contrib/100000000000000000001' },
  ],
  photoMapsUri: 'https://www.google.com/maps/place//data=!3m4!1e2!3m2!1sfake-mall-photo',
  imageUri: 'https://lh3.googleusercontent.com/place-photos/fake-mall=w128',
});

// ---- photos switched off ----

/** PLACE_PHOTOS_ENABLED=false: no hasPhoto anywhere, and every photo request answers 404. */
export function photosOffPlan(): PlanAnswer {
  const plan = fuelCafePlan();
  const strip = ({ hasPhoto: _, ...stop }: PlanStop): PlanStop => stop;
  return { ...plan, stops: plan.stops.map(strip) };
}
export function photosOffClarification(): Clarification {
  const asked = mallClarification();
  return { ...asked, options: asked.options.map(({ hasPhoto: _, ...option }) => option) };
}

// ---- the trip view ----

/** Arrived at the café, noticed by GPS. */
export function tripViewArrived(): NavigationView {
  return {
    tripId: '7a3c1f9e-0d2b-4e6a-8f1c-5b9d2e4a6c8f',
    status: 'active',
    revision: 3,
    timeZone: ZONE,
    lastSeq: 40,
    routeRevision: 2,
    waitingForLocation: false,
    position: { lat: 47.56, lng: -52.74, accuracyM: 8 },
    nextStop: {
      id: '4d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
      seq: 1,
      kind: 'stop',
      category: 'coffee',
      label: 'Coffee',
      name: 'Kittiwake Coffee',
    },
    arrived: true,
    stopsLeft: 2,
    stopCount: 3,
    arrivedBy: 'location',
    offRoute: false,
    rerouting: false,
    reroutingPaused: false,
    notice: null,
    eta: {
      arrivalIso: at(22),
      asOfIso: at(12),
      drivingMinutes: 2,
      stopMinutes: 10,
      stopTimeUnknown: false,
      next: null,
    },
    deadline: null,
  };
}

/** Completed after the user said they had arrived at the destination. */
export function tripViewDone(): NavigationView {
  return {
    ...tripViewArrived(),
    status: 'completed',
    revision: 5,
    position: null,
    nextStop: null,
    arrived: false,
    stopsLeft: 0,
    arrivedBy: 'manual',
    eta: null,
  };
}
