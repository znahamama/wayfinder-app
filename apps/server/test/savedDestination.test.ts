// A plan is saved with the route to the places it shows, whatever happened earlier in the turn.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveRelativeDeadline } from '../src/ai/deadlineCheck.js';
import type { FakeStep } from '../src/ai/model/fake.js';
import { TurnState } from '../src/ai/turnState.js';
import { createLogger } from '../src/logger.js';
import { noMapsCalls } from '../src/maps/counting.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { ComputeRouteArgs, Place, SearchTextArgs } from '../src/maps/types.js';
import { NavigationService } from '../src/services/navigation.js';
import { solveTrip } from '../src/services/solve.js';
import {
  SEARCH,
  SESSION,
  SOLVE,
  TIME_ZONE,
  expectKind,
  intent,
  planner,
  toolCodes,
} from './aiHelpers.js';
import { GPS, RANDOM, fakeClock, memoryStream } from './helpers.js';

const place = (id: string, name: string, lat: number, lng: number, type: string): Place => ({
  placeId: `ChIJfake_${id}`,
  name,
  shortAddress: `${id} Road, Testville`,
  location: { lat, lng },
  primaryType: type,
  types: [type],
  openNow: true,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
});
const FIRST = place('first', 'Puffin Plaza', 47.5605, -52.7535, 'shopping_mall');
/** Another place of that name, farther away. */
const SECOND = place('second', 'Puffin Plaza', 47.53, -52.8, 'shopping_mall');
const OTHER = place('other', 'Dory Mall', 47.55, -52.74, 'shopping_mall');
const [A, B] = [
  place('a', 'Iceberg Fuels', 47.567, -52.742, 'gas_station'),
  place('b', 'Foghorn Gas', 47.5645, -52.748, 'gas_station'),
];

const TEXT = 'Take me to Puffin Plaza and get gas, with at most 5 minutes of detour';
const recorded = intent(['fuel'], null, 'Puffin Plaza', {
  max_detour_minutes: { value: 5, strength: 'must' },
});
/** The first solve fails, so the model searches again and then solves. */
const AGAIN: FakeStep[] = [
  { tools: [recorded, SEARCH] },
  { tools: [SOLVE] },
  { tools: [SEARCH] },
  { tools: [SOLVE] },
];

const id = (point: ComputeRouteArgs['destination']) =>
  'placeId' in point ? point.placeId.replace('ChIJfake_', '') : '?';
const pathOf = ({ intermediates, destination }: ComputeRouteArgs) =>
  [...intermediates, destination].map(id).join('>');

/** The first search finds FIRST and every later one SECOND. `route` says how each path turns out. */
class TwoSearches extends FakeMapsAdapter {
  private searches = 0;
  constructor(route: (path: string) => number, more: Place[] = []) {
    super({ places: [FIRST, SECOND, A, B, ...more] });
    this.routeSlowdown = (args) => route(pathOf(args));
  }
  override async searchText(args: SearchTextArgs, signal?: AbortSignal) {
    const found = await super.searchText(args, signal);
    if (args.query !== 'Puffin Plaza') return found;
    this.searches += 1;
    return found.filter((p) => p.placeId === (this.searches === 1 ? FIRST : SECOND).placeId);
  }
  paths() {
    return this.calls.flatMap((call) => (call.method === 'computeRoute' ? pathOf(call.args) : []));
  }
}
const down = (): never => {
  throw new ProviderUnavailable('http_5xx');
};

const placeIds = (stops: { providerPlaceId: string }[]) => stops.map((s) => s.providerPlaceId);

describe('a second search that finds another destination', () => {
  it('saves the route to the destination on the screen', async () => {
    // By A it is too far out of the way to FIRST, and by B maps fails: no plan can be verified.
    const maps = new TwoSearches((path) => (path === 'a>first' ? 3 : path[0] === 'b' ? down() : 1));
    const { run, refs, proposals } = planner({ maps, script: AGAIN });
    const response = await run({ text: TEXT });
    const plan = expectKind(response, 'plan');
    expect(toolCodes(response)).toEqual([
      'record_intent:ok',
      'search_places:ok',
      'solve_constraints:provider_unavailable',
      'search_places:ok',
      'solve_constraints:ok',
    ]);
    const shown = plan.stops.map(({ ref }) => refs.resolvePlace(ref, SESSION).placeId);
    expect(shown).toEqual([A.placeId, SECOND.placeId]);
    expect(proposals.created.map(({ stops }) => placeIds(stops))).toEqual([shown]);
    expect(plan.route.waypoints.at(-1)).toMatchObject(SECOND.location);
    expect(maps.paths()).toContain('a>second');
  });

  it('has route checks of its own, although the first destination used all of them', async () => {
    const cafes = [
      place('c', 'Kittiwake Coffee', 47.569, -52.738, 'coffee_shop'),
      place('d', 'Razorbill Coffee', 47.563, -52.7505, 'coffee_shop'),
    ];
    const stops = (path: string) => path.split('>').length > 1;
    const maps = new TwoSearches(
      (path) => (stops(path) && path.endsWith('first') ? down() : 1),
      cafes,
    );
    const record = intent(['fuel', 'coffee']);
    const script = [{ tools: [record, SEARCH] }, ...AGAIN.slice(1)];
    const { run, proposals } = planner({ maps, script });
    const plan = expectKind(
      await run({ text: 'Take me to Puffin Plaza, get gas and coffee' }),
      'plan',
    );
    expect(maps.paths().filter((path) => stops(path) && path.endsWith('first'))).toHaveLength(5);
    expect(plan.counts.verified).toBeGreaterThan(0);
    for (const { stops: saved } of proposals.created) {
      expect(placeIds(saved).at(-1)).toBe(SECOND.placeId);
    }
  });

  it('gives the options of the second destination too', async () => {
    const cafe = place('c', 'Kittiwake Coffee', 47.569, -52.738, 'coffee_shop');
    const clock = fakeClock();
    const maps = new TwoSearches(() => 1, [cafe]);
    const { deps, refs, proposals } = planner({ maps, clock });
    const operations = new TurnState({});
    const solve = (to: Place, minutes: number) =>
      solveTrip(deps, {
        userId: 'user-a',
        sessionId: SESSION,
        origin: GPS,
        destinationRef: refs.issuePlace(to, SESSION),
        constraints: {
          stops: [
            { category: 'fuel', strength: 'must', dwellMinutes: null, mention: 0 },
            { category: 'coffee', strength: 'prefer', dwellMinutes: null, mention: 1 },
          ],
          orderFixed: false,
          deadline: {
            value: resolveRelativeDeadline(minutes, clock(), TIME_ZONE),
            strength: 'must',
          },
          accessibility: null,
          fuelType: null,
          maxDetourMinutes: null,
          unsupported: [],
        },
        notes: [],
        missing: [],
        canRemember: [],
        objective: 'fastest',
        budget: {
          signal: new AbortController().signal,
          assertActive: () => undefined,
          remainingMs: () => 9_000,
        },
        operations,
        mapsCalls: noMapsCalls(),
      });
    for (const [to, minutes] of [
      [FIRST, 16],
      [SECOND, 26],
    ] as const) {
      const before = proposals.created.length;
      const answer = await solve(to, minutes);
      if (answer.kind !== 'no_feasible_plan') throw new Error(answer.kind);
      expect(answer.options.map(({ change }) => change)).toEqual(['drop_stop', 'relax_deadline']);
      const saved = proposals.created.slice(before);
      expect(saved).toHaveLength(2);
      for (const { stops } of saved) expect(placeIds(stops).at(-1)).toBe(to.placeId);
    }
  });
});

describe('a route that does not have the places of its plan', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Every route with a stop is computed for other places than those asked for. */
  function wrongRoutes(wrong: (stops: string[], elsewhere: string) => string[]) {
    const { stream, output } = memoryStream();
    const context = planner({
      maps: new FakeMapsAdapter({ places: [FIRST, OTHER, A] }),
      script: [{ tools: [intent(['fuel']), SEARCH] }, { tools: [SOLVE] }],
      logger: createLogger('info', stream),
    });
    const elsewhere = context.refs.issuePlace(OTHER, SESSION);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own `this`
    const compute = NavigationService.prototype.previewRoute;
    vi.spyOn(NavigationService.prototype, 'previewRoute').mockImplementation(function (
      this: NavigationService,
      trip,
      ...rest
    ) {
      const stops = trip.stops.length > 1 ? wrong(trip.stops, elsewhere) : trip.stops;
      return compute.call(this, { ...trip, stops }, ...rest);
    });
    return { ...context, output };
  }

  it.each<[string, (stops: string[], elsewhere: string) => string[]]>([
    ['another destination', ([stop = ''], elsewhere) => [stop, elsewhere]],
    ['another order', (stops) => [...stops].reverse()],
    ['another stop', ([, end = ''], elsewhere) => [elsewhere, end]],
  ])('is not stored: %s', async (_, wrong) => {
    const { run, proposals, output } = wrongRoutes(wrong);
    const answer = expectKind(
      await run({ text: 'Take me to Puffin Plaza and get gas' }),
      'fallback',
    );
    expect(answer.reason).toBe('ai_unavailable');
    expect(proposals.created).toEqual([]);
    expect(output()).toContain('a plan and its route have different places');
    const TRACES = /Puffin Plaza|Iceberg|Dory|(?<![\w-])(ChIJ|pl_|rt_)/;
    expect(output()).not.toMatch(TRACES);
    for (const leaked of ['pl_', 'rt_']) expect(`${output()}"${leaked}${RANDOM}"`).toMatch(TRACES);
    expect(`${output()}"of_${RANDOM}"`).not.toMatch(TRACES);
  });

  it('is stored when the places are the same', async () => {
    const { run, proposals, output } = wrongRoutes((stops) => stops);
    expectKind(await run({ text: 'Take me to Puffin Plaza and get gas' }), 'plan');
    expect(proposals.created).toHaveLength(1);
    expect(output()).not.toContain('different places');
  });
});
