// CP3 pass 1: every reproduction of the Codex review of M2b (docs/REVIEW_LOG.md, CP3) for
// F01-F04, F09-F11, F14-F17 and F19-F21. Each one goes through a whole turn on scripted roads, so it
// also runs, and fails, on the reviewed commit 85b73a1.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { createLogger } from '../src/logger.js';
import { ProviderInvalidResponse, ProviderUnavailable } from '../src/maps/errors.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { GoogleMapsAdapter } from '../src/maps/google.js';
import type { OpeningHours } from '../src/maps/hours.js';
import type {
  ComputeMatrixArgs,
  ComputeRouteArgs,
  MatrixElement,
  Place,
  RoutePoint,
} from '../src/maps/types.js';
import {
  SEARCH,
  SOLVE,
  expectKind,
  intent,
  planner,
  prefer,
  toolCodes,
  type FakeStop,
} from './aiHelpers.js';
import { fakeClock } from './helpers.js';

// ---- scripted roads ----

interface Drive {
  seconds: number;
  meters?: number;
}
/** Seconds, or seconds and metres. Metres are ten per second when not given. */
type Figure = number | Drive;
const drive = (figure: Figure) => {
  const { seconds, meters } = typeof figure === 'number' ? { seconds: figure } : figure;
  return { durationSeconds: seconds, distanceMeters: meters ?? seconds * 10 };
};
const shortId = (point: RoutePoint) =>
  'placeId' in point ? point.placeId.replace('ChIJfake_', '') : 'start';

/** Estimates by leg ("start>f") and real routes by path ("f>mall"), each with its own figures. */
class Roads extends FakeMapsAdapter {
  /** Paths of the routes asked for, in order. */
  readonly paths: string[] = [];
  constructor(
    places: readonly Place[],
    private readonly estimates: Record<string, Figure>,
    /** The legs of a real route; the estimates when undefined. */
    private readonly real: (path: string, args: ComputeRouteArgs) => Figure[] | undefined = () =>
      undefined,
  ) {
    super({ places });
  }
  private estimate(from: string, to: string): Figure {
    return this.estimates[`${from}>${to}`] ?? 300;
  }
  override async computeMatrix(
    args: ComputeMatrixArgs,
    signal?: AbortSignal,
  ): Promise<MatrixElement[]> {
    const elements = await super.computeMatrix(args, signal);
    return elements.map((element) => {
      const from = shortId(args.origins[element.originIndex] as RoutePoint);
      const to = shortId(args.destinations[element.destinationIndex] as RoutePoint);
      return { ...element, ...drive(this.estimate(from, to)) };
    });
  }
  override async computeRoute(args: ComputeRouteArgs, signal?: AbortSignal) {
    const ids = [...args.intermediates, args.destination].map(shortId);
    this.paths.push(ids.join('>'));
    const route = await super.computeRoute(args, signal);
    if (!route) return route;
    const legs = (
      this.real(ids.join('>'), args) ??
      ids.map((to, i) => this.estimate(i === 0 ? 'start' : (ids[i - 1] ?? ''), to))
    ).map(drive);
    const sum = (key: 'durationSeconds' | 'distanceMeters') =>
      legs.reduce((total, leg) => total + leg[key], 0);
    return {
      ...route,
      legs,
      durationSeconds: sum('durationSeconds'),
      distanceMeters: sum('distanceMeters'),
    };
  }
}

const at = (id: string, types: string[], extra: Partial<Place> = {}): Place => ({
  placeId: `ChIJfake_${id}`,
  name: `Name ${id}`,
  shortAddress: `${id} Road`,
  location: { lat: 47.565, lng: -52.745 },
  primaryType: types[0],
  types,
  openNow: null,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  ...extra,
});
const mall = (extra: Partial<Place> = {}) =>
  at('mall', ['shopping_mall'], { name: 'Puffin Plaza', ...extra });
const fuel = (id: string, extra: Partial<Place> = {}) => at(id, ['gas_station'], extra);
const coffee = (id: string, extra: Partial<Place> = {}) => at(id, ['coffee_shop'], extra);
const accessible = { accessibility: { wheelchairParking: true, wheelchairEntrance: true } };
/** The clock starts on a Saturday at 8:30. Open from midnight until this many minutes later. */
const openFor = (minutes: number): OpeningHours => ({
  kind: 'weekly',
  periods: [{ open: 6 * 1440, close: 6 * 1440 + 510 + minutes, truncated: false }],
});
const ALWAYS: OpeningHours = {
  kind: 'weekly',
  periods: [{ open: 0, close: null, truncated: false }],
};

const within = (amount: number) => ({ arrival_within: { amount, unit: 'minutes' } });
const detour = (value: number, strength = 'must') => ({ max_detour_minutes: { value, strength } });

function ask(
  maps: FakeMapsAdapter,
  stops: (string | FakeStop)[],
  extra: Record<string, unknown> = {},
  opts: Parameters<typeof planner>[0] = {},
) {
  const script = [
    { tools: [intent(stops, null, undefined, extra), SEARCH] },
    ...[1, 2, 3].map(() => ({ tools: [SOLVE] })),
  ];
  const context = planner({ script, clock: fakeClock(), ...opts, maps });
  const amount = (extra.arrival_within as { amount: number } | undefined)?.amount;
  const limit = (extra.max_detour_minutes as { value: number } | undefined)?.value;
  const text = [
    'Take me to Puffin Plaza',
    amount && `in ${amount} minutes`,
    limit && `with at most ${limit} minutes of detour`,
  ];
  return { ...context, turn: () => context.run({ text: text.filter(Boolean).join(' ') }) };
}
const through = (plan: { stops: { name: string }[] }) =>
  plan.stops
    .slice(0, -1)
    .map(({ name }) => name.replace('Name ', ''))
    .join('>');
const statusOf = (plan: { constraintSummary?: { kind: string; status: string }[] }, kind: string) =>
  plan.constraintSummary?.find((constraint) => constraint.kind === kind)?.status;
/** Physical requests by method, as the provider saw them. */
const requested = (maps: FakeMapsAdapter) => ({
  stopSearches: maps.calls.filter((c) => c.method === 'searchText' && c.args.alongRoutePolyline)
    .length,
  destinationSearches: maps.calls.filter(
    (c) => c.method === 'searchText' && !c.args.alongRoutePolyline,
  ).length,
  matrixElements: maps.calls
    .flatMap((c) =>
      c.method === 'computeMatrix' ? [c.args.origins.length * c.args.destinations.length] : [],
    )
    .reduce((sum, n) => sum + n, 0),
  routes: maps.calls.filter((c) => c.method === 'computeRoute').length,
  placeLookups: maps.calls.filter((c) => c.method === 'getPlace').length,
  requests: maps.calls.length,
});

/** The real Google adapter on one scripted body. Nothing reaches Google. */
function google(body: unknown) {
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(body)));
  return new GoogleMapsAdapter({ apiKey: 'test-key', logger: createLogger('silent') });
}
afterEach(() => vi.unstubAllGlobals());

// ---- the findings ----

describe('[F01] an estimate never rules out a plan for good', () => {
  it('verifies the only plan although its estimated detour is too long', async () => {
    const maps = new Roads(
      [mall(), fuel('f')],
      { 'start>mall': 300, 'start>f': 200, 'f>mall': 170 },
      (path) => (path === 'f>mall' ? [200, 115] : undefined),
    );
    const plan = expectKind(await ask(maps, ['fuel'], detour(1)).turn(), 'plan');
    expect(maps.paths).toEqual(['mall', 'f>mall']);
    expect(statusOf(plan, 'max_detour')).toBe('satisfied');
  });

  it('verifies the only plan although its stop would close by estimate', async () => {
    const maps = new Roads(
      [mall(), fuel('f', { openingHours: openFor(11) })],
      { 'start>f': 300 }, // there until 8:42, after closing
      (path) => (path === 'f>mall' ? [200, 100] : undefined),
    );
    const plan = expectKind(await ask(maps, ['fuel']).turn(), 'plan');
    expect(maps.paths).toEqual(['mall', 'f>mall']);
    expect(statusOf(plan, 'opening_hours')).toBe('satisfied');
  });
});

/**
 * Six plans in a fixed order that all meet 24 minutes by estimate. By distance, and by
 * accessibility too, b>y ranks fourth, and it is the slowest. Only it is in time for real.
 */
function sixPlans(feasible = 'b>y') {
  const times: Record<string, Figure> = {
    'start>a': { seconds: 100, meters: 1000 },
    'start>b': { seconds: 100, meters: 3000 },
    'start>c': { seconds: 100, meters: 5000 },
    'a>x': { seconds: 200, meters: 1000 },
    'a>y': { seconds: 205, meters: 2000 },
    'b>x': { seconds: 210, meters: 1000 },
    'b>y': { seconds: 215, meters: 2000 },
    'c>x': { seconds: 150, meters: 1000 },
    'c>y': { seconds: 155, meters: 2000 },
    'x>mall': { seconds: 50, meters: 1000 },
    'y>mall': { seconds: 50, meters: 1000 },
  };
  return new Roads(
    [
      mall(),
      fuel('a', accessible),
      fuel('b', accessible),
      fuel('c'),
      coffee('x', accessible),
      coffee('y', accessible),
    ],
    times,
    (path) =>
      path === 'mall' || path === `${feasible}>mall`
        ? undefined
        : [{ seconds: 400 }, { seconds: 400 }, { seconds: 400 }],
  );
}
const SIX = { ...within(24), order_fixed: true };

describe('[F02] both rounds of verification follow the objective', () => {
  it.each(['shortest_distance', 'accessible_first'])(
    'finds the plan that ranks fourth under %s, although it is the slowest',
    async (objective) => {
      const maps = sixPlans();
      const response = await ask(maps, ['fuel', 'coffee'], { ...SIX, objective }).turn();
      expect(maps.paths.slice(1, 5)).toContain('b>y>mall');
      expect(through(expectKind(response, 'plan'))).toBe('b>y');
      expect(maps.paths.length).toBeLessThanOrEqual(1 + 5);
    },
  );
});

describe('[F11] ranking again uses its one route where it can matter', () => {
  it.each(['shortest_distance', 'accessible_first'] as const)(
    'skips plans that were verified as late under %s',
    async (objective) => {
      const maps = sixPlans();
      // With less than 2 s left, the first answer has no second round.
      const extra = { ...SIX, objective: 'shortest_distance' };
      const { turn, again } = ask(maps, ['fuel', 'coffee'], extra, { deadlineMs: 1_900 });
      const first = expectKind(await turn(), 'no_feasible_plan');
      expect(first.counts.verified).toBe(3);
      const before = maps.paths.length;
      const second = await again(first.solveId, objective);
      expect(maps.paths.slice(before)).toEqual(['b>y>mall']);
      expect(second.kind === 'plan' && through(second)).toBe('b>y');
    },
  );
});

describe('[CP3] the headline claims only what was checked', () => {
  it('says that the limit of route checks was reached', async () => {
    const none = expectKind(
      await ask(sixPlans('nothing'), ['fuel', 'coffee'], SIX).turn(),
      'no_feasible_plan',
    );
    expect(none.message).toBe(
      "None of the 5 plans checked with real routes meets every requirement. 1 other plan may fit by estimate but wasn't checked (limit: 5 route checks).",
    );
  });

  it('says that the time ran out when the second round was skipped', async () => {
    const context = ask(sixPlans('nothing'), ['fuel', 'coffee'], SIX, { deadlineMs: 1_900 });
    const none = expectKind(await context.turn(), 'no_feasible_plan');
    expect(none.message).toBe(
      "None of the 3 plans checked with real routes meets every requirement. 3 other plans may fit by estimate but weren't checked (no time was left).",
    );
  });

  it('speaks of all plans only when every one that could fit was checked', async () => {
    const maps = new Roads([mall(), fuel('a'), fuel('b')], {}, (path) =>
      path === 'mall' ? undefined : [900, 900],
    );
    const none = expectKind(await ask(maps, ['fuel'], within(20)).turn(), 'no_feasible_plan');
    expect(none.message).toBe(
      'None of the 2 plans evaluated (2 verified) meets every requirement.',
    );
  });
});

describe('[F03] a detour is measured against a fresh direct route', () => {
  const SIX_MINUTES = 6 * 60_000;
  function later(before: [number, number], after: [number, number], stops = ['fuel']) {
    const clock = fakeClock();
    const started = clock();
    const estimates = {
      'start>mall': before[0],
      'start>f': before[0] / 2,
      'f>mall': before[0] / 2,
    };
    const maps = new Roads([mall(), fuel('f')], estimates, (path) => {
      const [direct, viaStop] = clock() - started < SIX_MINUTES ? before : after;
      return path === 'mall' ? [direct] : [viaStop / 2, viaStop / 2];
    });
    const context = ask(maps, stops, detour(1), { clock });
    const run = async () => {
      const first = expectKind(await context.turn(), 'plan');
      clock.advance(SIX_MINUTES);
      const [calls, stored] = [maps.paths.length, context.proposals.created.length];
      const second = await context.again(first.solveId, 'shortest_distance');
      return {
        second,
        calls: maps.paths.length - calls,
        stored: context.proposals.created.length - stored,
      };
    };
    return run();
  }

  it.each([
    ['claims no limit as met when the direct drive became quicker', [480, 500], [300, 500]],
    ['claims no limit as missed when the direct drive became slower', [480, 530], [660, 700]],
  ] as [string, [number, number], [number, number]][])('%s', async (_name, before, after) => {
    const { second, calls, stored } = await later(before, after);
    expect(second).toMatchObject({
      kind: 'stale',
      message: 'Times are out of date. Plan again to recheck.',
    });
    expect([calls, stored]).toEqual([0, 0]); // the old plan and its proposal stay
  });

  it('never fails a trip without stops, whose detour is zero', async () => {
    const { second, calls } = await later([300, 0], [420, 0], []);
    expect(second.kind).toBe('plan');
    expect(second.kind === 'plan' && statusOf(second, 'max_detour')).toBe('satisfied');
    expect(calls).toBe(1);
  });
});

describe('[F04] options are judged at one instant, after their routes arrived', () => {
  it('withholds an option that became late while it was computed', async () => {
    const clock = fakeClock();
    // Without coffee: 180 s of driving and 7 minutes at the station, exactly the 10 minutes.
    const maps = new Roads(
      [mall(), fuel('f'), coffee('c')],
      { 'start>f': 100, 'f>mall': 80, 'start>c': 100, 'c>f': 10, 'f>c': 10, 'c>mall': 100 },
      (path) => {
        if (path === 'f>mall') clock.advance(3_000);
        return undefined;
      },
    );
    const { turn } = ask(maps, ['fuel', prefer('coffee')], within(10), { clock });
    const none = expectKind(await turn(), 'no_feasible_plan');
    expect(maps.paths).toContain('f>mall');
    expect(none.options.map(({ change }) => change)).toEqual(['relax_deadline']);
    for (const option of none.options) {
      const arrival =
        clock() + option.timing.drivingSeconds * 1000 + option.timing.stopMinutes * 60_000;
      expect(Date.parse(option.timing.arrivalIso)).toBe(arrival);
    }
  });
});

describe('[F09] the digest tells siblings with the same route apart', () => {
  it('differs when two stops swap their roles', async () => {
    const both = ['gas_station', 'coffee_shop'];
    const maps = new Roads([mall(), at('a', both), at('b', both)], {
      'start>a': 100,
      'a>b': 100,
      'b>mall': 100,
    });
    const plan = expectKind(await ask(maps, ['fuel', 'coffee']).turn(), 'plan');
    const twins = [plan, ...plan.alternatives].filter((variant) => through(variant) === 'a>b');
    expect(twins.map(({ stops }) => stops[0]?.category).sort()).toEqual(['coffee', 'fuel']);
    expect(twins[0]?.timing).toEqual(twins[1]?.timing);
    expect(twins[0]?.planDigest).not.toBe(twins[1]?.planDigest);
  });
});

describe('[F10] a provider failure is never infeasibility', () => {
  class NoRoutesThroughStops extends Roads {
    left = Infinity;
    override computeRoute(args: ComputeRouteArgs, signal?: AbortSignal) {
      if (args.intermediates.length > 0 && this.left > 0) {
        this.left -= 1;
        this.calls.push({ method: 'computeRoute', args });
        return Promise.reject(new ProviderUnavailable('http_5xx'));
      }
      return super.computeRoute(args, signal);
    }
  }

  it('says that maps did not respond when no plan could be verified', async () => {
    const maps = new NoRoutesThroughStops([mall(), fuel('a'), fuel('b'), coffee('c')], {});
    const response = await ask(maps, ['fuel', 'coffee']).turn();
    expect(response.kind).not.toBe('no_feasible_plan');
    expect(toolCodes(response).filter((code) => code.startsWith('solve'))).toEqual(
      Array(2).fill('solve_constraints:provider_unavailable'), // the second one ends the turn
    );
    expect(expectKind(response, 'cannot_plan').message).toContain(
      'The maps service did not respond',
    );
    expect(requested(maps).routes).toBe(1 + 5);
    expect(response.trace).toMatchObject({ mapsCalls: requested(maps) });
  });

  it('reports every call of the turn after a recovery', async () => {
    const maps = new NoRoutesThroughStops([mall(), fuel('a')], {});
    maps.left = 1;
    const plan = expectKind(await ask(maps, ['fuel']).turn(), 'plan');
    expect(toolCodes(plan).slice(-2)).toEqual([
      'solve_constraints:provider_unavailable',
      'solve_constraints:ok',
    ]);
    expect(plan.calls).toEqual({ searches: 1, matrixElements: 4, routes: 3 });
    expect(plan.trace).toMatchObject({ mapsCalls: requested(maps) });
  });

  it('does not use up the limit of verifications with routes it already has', async () => {
    // Two of the first three are late and one fails. The retry needs only that one.
    const maps = new NoRoutesThroughStops([mall(), fuel('a'), fuel('b'), fuel('c')], {}, (path) =>
      path === 'mall' || path === 'a>mall' ? undefined : [900, 900],
    );
    maps.left = 1;
    const plan = expectKind(await ask(maps, ['fuel'], within(20)).turn(), 'plan');
    expect(through(plan)).toBe('a');
    expect(plan.counts.verified).toBe(3);
    expect(maps.paths.filter((path) => path !== 'mall')).toHaveLength(3); // plus the failed one
  });
});

describe('[F14] every plan that can be confirmed carries its own assessment', () => {
  it('warns on the alternative that arrives after closing, not on the winner', async () => {
    const maps = new Roads(
      [mall({ openingHours: openFor(15) }), fuel('a', { openingHours: ALWAYS }), fuel('b')],
      { 'start>a': 120, 'a>mall': 120, 'start>b': 360, 'b>mall': 360 },
    );
    const plan = expectKind(await ask(maps, ['fuel']).turn(), 'plan');
    const [other] = plan.alternatives;
    // The request does not mention gas, so both plans say so. Only the other one has more to say.
    const unstated = 'You did not mention a gas station. Check this stop before you confirm.';
    expect(plan.warnings).toEqual([unstated]);
    expect(plan.stops[0]?.notInRequest).toBe(true);
    expect(statusOf(plan, 'opening_hours')).toBe('satisfied');
    expect(other?.warnings).toEqual([
      unstated,
      'The destination appears to be closed at your arrival time.',
      'Opening hours not verified for Stop 1.',
    ]);
    expect(other && statusOf(other, 'opening_hours')).toBe('unknown');
    expect(other && statusOf(other, 'destination_hours')).toBe('not_satisfied');
  });

  it('names a preference that only the alternative misses', async () => {
    const maps = new Roads(
      [
        mall(accessible),
        fuel('a', accessible),
        fuel('b', {
          accessibility: { wheelchairParking: false, wheelchairEntrance: false },
        }),
      ],
      {},
    );
    const wish = { accessibility: { need: 'wheelchair_entrance', strength: 'prefer' } };
    const plan = expectKind(await ask(maps, ['fuel'], wish).turn(), 'plan');
    const missed = expect.stringMatching(
      /^Preference not met: Wheelchair-accessible entrance/,
    ) as string;
    expect(plan.warnings).not.toContainEqual(missed);
    expect(plan.alternatives[0]?.warnings ?? []).toContainEqual(missed);
  });
});

describe('[F15] a recomputed route is first judged by the original request', () => {
  it('gives a plan when the late route turns out to be in time', async () => {
    let asked = 0;
    const maps = new Roads([mall(), fuel('f')], { 'start>f': 90, 'f>mall': 90 }, (path) => {
      if (path !== 'f>mall') return undefined;
      asked += 1;
      return asked === 1 ? [100, 100] : [65, 65]; // 10:20, then 9:10
    });
    const { turn, proposals } = ask(maps, ['fuel'], within(10));
    const plan = expectKind(await turn(), 'plan');
    expect(plan.timing.drivingSeconds).toBe(130);
    expect(plan.deadline?.status).toBe('at_risk');
    expect(plan.note).toBe('Found when rechecking the route.');
    expect(plan.counts).toEqual({ evaluated: 1, verified: 1 }); // the same plan, not a second one
    expect(plan.calls.routes).toBe(3);
    expect(proposals.created).toHaveLength(1);
  });

  it('names the stop that a later arrival still leaves out', async () => {
    const maps = new Roads([mall(), fuel('f'), coffee('c')], {});
    const extra = { ...within(2), objective: 'fewest_stops' };
    const response = await ask(maps, ['fuel', prefer('coffee')], extra).turn();
    const [option] = expectKind(response, 'no_feasible_plan').options;
    expect(option && through(option)).toBe('f');
    expect(option?.summary).not.toContain('Keep every stop');
    expect(option?.summary).toBe(
      'Arrive by 8:47 AM NT today instead of 8:32 AM NT today (15 minutes later), without the optional stop (Coffee). That leaves no spare time.',
    );
  });

  it('turns a nearer place that fits into a plan', async () => {
    const near = fuel('near', { location: { lat: 47.566, lng: -52.742 } });
    const far = ['a', 'b', 'c'].map((id) => fuel(id, { location: { lat: 47.7, lng: -52.742 } }));
    const maps = new Roads([mall(), ...far, near], {}, (path) =>
      path === 'near>mall' ? [100, 100] : path === 'mall' ? undefined : [900, 900],
    );
    const { turn, proposals } = ask(maps, ['fuel'], within(20));
    const plan = expectKind(await turn(), 'plan');
    expect(through(plan)).toBe('near');
    expect(plan.note).toBe('Found when rechecking a nearer place.');
    expect(plan.counts).toEqual({ evaluated: 4, verified: 4 });
    expect(plan.rejected.map(({ name }) => name)).not.toContain('Name near');
    expect(proposals.created).toHaveLength(1);
  });
});

describe('[F16] the matrix is checked before it is believed', () => {
  const ok = { condition: 'ROUTE_EXISTS', distanceMeters: 1000, duration: '100s' };
  const cell = (originIndex: number, destinationIndex: number, extra: object = ok) => ({
    originIndex,
    destinationIndex,
    ...extra,
  });
  const full = [cell(0, 0), cell(0, 1), cell(1, 0), cell(1, 1)];
  class GoogleMatrix extends Roads {
    constructor(private readonly body: unknown) {
      super([mall(), fuel('f')], {});
    }
    override computeMatrix(args: ComputeMatrixArgs, signal?: AbortSignal) {
      this.calls.push({ method: 'computeMatrix', args });
      return google(this.body).computeMatrix(args, signal);
    }
  }

  it.each([
    ['empty', []],
    ['incomplete', full.slice(1)],
    ['duplicated', [...full.slice(1), cell(1, 1)]],
    ['out of bounds', [...full.slice(1), cell(0, 7)]],
  ])('a matrix that is %s is an invalid answer that may be retried', async (_name, body) => {
    const { turn, resultsBefore } = ask(new GoogleMatrix(body), ['fuel']);
    const response = await turn();
    expect(response.kind).not.toBe('no_feasible_plan');
    expect(toolCodes(response)).toContain('solve_constraints:provider_invalid_response');
    expect(resultsBefore(2)[0]).toMatchObject({ retryable: true });
  });

  it.each([
    ['failed', { status: { code: 14 } }],
    ['has no condition', { distanceMeters: 1000, duration: '100s' }],
  ])('a leg whose element %s is not estimated, and the plan is still verified', async (_n, bad) => {
    const maps = new GoogleMatrix([cell(0, 0, bad), ...full.slice(1)]);
    const response = await ask(maps, ['fuel']).turn();
    expect(through(expectKind(response, 'plan'))).toBe('f');
  });

  it('believes an explicit "no route", and computes nothing through it', async () => {
    const none = { condition: 'ROUTE_NOT_FOUND' };
    const maps = new GoogleMatrix([cell(0, 0, none), ...full.slice(1)]);
    const response = await ask(maps, ['fuel']).turn();
    expect(expectKind(response, 'no_feasible_plan').binding).toEqual([
      'A driving route through every place',
    ]);
    expect(maps.paths).toEqual(['mall']);
  });
});

describe('[F17] one driving total decides and is shown', () => {
  const polyline = { encodedPolyline: 'abc' };
  const body = (total: number, ...legs: number[]) => ({
    routes: [
      {
        distanceMeters: 2000,
        duration: `${total}s`,
        polyline,
        legs: legs.map((leg) => ({ distanceMeters: 1000, duration: `${leg}s` })),
      },
    ],
  });
  class GoogleRoutes extends Roads {
    constructor(private readonly through: unknown) {
      super([mall(), fuel('f')], { 'start>f': 60, 'f>mall': 60 });
    }
    override computeRoute(args: ComputeRouteArgs, signal?: AbortSignal) {
      if (args.intermediates.length === 0) return super.computeRoute(args, signal);
      this.calls.push({ method: 'computeRoute', args });
      return google(this.through).computeRoute(args, signal);
    }
  }
  /** Ten minutes, of which seven at the station: 180 s of driving are just in time. */
  const turn = (total: number, ...legs: number[]) =>
    ask(new GoogleRoutes(body(total, ...legs)), ['fuel'], within(10)).turn();
  const agrees = (
    plan:
      | Extract<PlanTurnResponse, { kind: 'plan' }>['alternatives'][number]
      | Extract<PlanTurnResponse, { kind: 'plan' }>,
  ) => {
    const { route, timing } = plan;
    expect(timing.drivingSeconds).toBe(route.durationSeconds);
    expect(Date.parse(timing.arrivalIso) - Date.parse(route.etaIso)).toBe(
      timing.stopMinutes * 60_000,
    );
  };

  it('is in time just below the deadline, with the same figures everywhere', async () => {
    const plan = expectKind(await turn(179.2, 89.6, 89.6), 'plan');
    agrees(plan);
    expect(plan.timing.drivingSeconds).toBe(180);
    expect(plan.deadline).toMatchObject({ status: 'at_risk', marginMinutes: 0 });
  });

  it('is late just above the deadline', async () => {
    const none = expectKind(await turn(180.8, 90.4, 90.4), 'no_feasible_plan');
    expect(none.binding).toEqual([expect.stringMatching(/^Arrive by/)]);
    for (const option of none.options) {
      agrees(option as never);
      expect(option.timing.drivingSeconds).toBeGreaterThanOrEqual(181);
    }
  });

  it('refuses a total that is more than a minute away from its legs', async () => {
    const args = {
      origin: { placeId: 'a' },
      intermediates: [{ placeId: 'b' }],
      destination: { placeId: 'c' },
    };
    await expect(google(body(261, 100, 100)).computeRoute(args)).rejects.toBeInstanceOf(
      ProviderInvalidResponse,
    );
    expect(await google(body(260, 100, 100)).computeRoute(args)).toMatchObject({
      durationSeconds: 260,
    });
  });
});

describe('[F19] ranking again keeps its limit when the provider ignores it', () => {
  it('falls back to the fresh plan in time, and the late route changes nothing', async () => {
    let waitMs = 0;
    class Stubborn extends Roads {
      override async computeRoute(args: ComputeRouteArgs) {
        if (waitMs > 0) await sleep(waitMs); // the signal is ignored
        return super.computeRoute(args);
      }
    }
    const maps = new Stubborn([mall(), fuel('f'), coffee('c')], {});
    const { turn, again, proposals } = ask(maps, ['fuel', prefer('coffee')]);
    const first = expectKind(await turn(), 'plan');
    const before = maps.paths.length;

    waitMs = 5_500;
    const started = performance.now();
    const second = await again(first.solveId, 'fewest_stops');
    expect(performance.now() - started).toBeLessThanOrEqual(5_200);
    expect(second.kind === 'plan' && through(second).split('>').sort()).toEqual(['c', 'f']);
    const stored = proposals.created.length;

    await sleep(2_000); // the late route has arrived by now
    expect(maps.paths).toHaveLength(before + 1);
    expect(proposals.created).toHaveLength(stored);
    waitMs = 0;
    const third = await again(first.solveId, 'fewest_stops');
    expect(maps.paths).toHaveLength(before + 2); // it was not kept, so it is computed again
    expect(third.kind === 'plan' && through(third)).toBe('f');
  }, 15_000);
});

describe('[F20] distances are compared as they are shown', () => {
  /** Two stations: `a` is quicker, `b` is slower. */
  const two = (a: number, b: number) =>
    new Roads([mall(), fuel('a'), fuel('b')], {
      'start>a': { seconds: 60, meters: a - 400 },
      'a>mall': { seconds: 60, meters: 400 },
      'start>b': { seconds: 300, meters: b - 400 },
      'b>mall': { seconds: 300, meters: 400 },
    });

  it('901 m beats a quicker 949 m under shortest distance', async () => {
    const maps = two(949, 901);
    const response = await ask(maps, ['fuel'], { objective: 'shortest_distance' }).turn();
    expect(through(expectKind(response, 'plan'))).toBe('b');
  });

  it.each([
    [1049, 1051, '100 m farther'], // 1.0 km and 1.1 km
    [1051, 1099, 'equally far'],
    [949, 901, '48 m less far'],
    [980, 1040, '20 m farther'], // 980 m and 1.0 km
  ])('%i m and %i m: the second is %s', async (a, b, expected) => {
    const plan = expectKind(await ask(two(a, b), ['fuel']).turn(), 'plan');
    expect(through(plan)).toBe('a');
    expect(plan.alternatives[0]?.summary).toBe(`8 minutes longer and ${expected}`);
  });
});

describe('[F21] too few different places is not "no usable place"', () => {
  const MESSAGE =
    'No plan could be made, because there are not enough different places for the stops you asked for.';

  it('names two required stops that share one gas station', async () => {
    const response = await ask(new Roads([mall(), fuel('f')], {}), ['fuel', 'fuel']).turn();
    const none = expectKind(response, 'no_feasible_plan');
    expect(none.message).toBe(MESSAGE);
    expect(none.binding).toEqual([
      'Gas station, Gas station: 2 stops need different places, and only 1 was found',
    ]);
    expect(none.constraintSummary.map(({ status }) => status).slice(0, 2)).toEqual([
      'not_satisfied',
      'not_satisfied',
    ]);
  });

  it('says the same for a required and an optional one, and offers to leave that out', async () => {
    const maps = new Roads([mall(), fuel('f')], {});
    const none = expectKind(await ask(maps, ['fuel', prefer('fuel')]).turn(), 'no_feasible_plan');
    expect(none.message).toBe(MESSAGE);
    expect(none.options.map(({ change }) => change)).toEqual(['drop_stop']);
  });

  it('and for one place that would have to be both stops', async () => {
    const maps = new Roads([mall(), at('both', ['gas_station', 'coffee_shop'])], {});
    const none = expectKind(await ask(maps, ['fuel', 'coffee']).turn(), 'no_feasible_plan');
    expect(none.message).toBe(MESSAGE);
    expect(none.binding).toEqual([
      'Gas station, Coffee: 2 stops need different places, and only 1 was found',
    ]);
  });

  it('but still names a stop without any usable place', async () => {
    const maps = new Roads([mall(), fuel('f')], {});
    const none = expectKind(await ask(maps, ['fuel', 'coffee']).turn(), 'no_feasible_plan');
    expect(none.message).toContain('a required stop has no usable place');
  });
});
