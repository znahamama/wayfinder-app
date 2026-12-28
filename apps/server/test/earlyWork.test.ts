// The solver's provider calls start while the model decides. Nothing else may change: the calls,
// the attempts, the errors and the answer are those of a solver that starts them itself.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FakeStep } from '../src/ai/model/fake.js';
import { TurnState } from '../src/ai/turnState.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { SEARCH, SOLVE, expectKind, intent, planner, toolCodes } from './aiHelpers.js';

const TEXT = 'Take me to Puffin Plaza, get gas and coffee';
const OPEN = [intent(['fuel', 'coffee']), SEARCH];
/** The solver runs in the first reply, so there is no moment for early work. */
const AT_ONCE: FakeStep[] = [{ tools: [...OPEN, SOLVE] }];
/** The solver runs in the second reply, after the early work or during it. */
const LATER = (delayMs = 40): FakeStep[] => [{ tools: OPEN }, { tools: [SOLVE], delayMs }];
const GIVE_UP = { name: 'cannot_plan', input: { reason: 'no_verified_place' } };

type Method = 'computeRoute' | 'searchText' | 'computeMatrix';

/** Fails the call of `method` with this number, counted from 1, or every one from it on. */
class Failing extends FakeMapsAdapter {
  private readonly made: Partial<Record<Method, number>> = {};
  constructor(
    private readonly method: Method,
    private readonly from: number,
    private readonly forever = false,
  ) {
    super();
  }
  private check(method: Method): void {
    const count = (this.made[method] = (this.made[method] ?? 0) + 1);
    const hit = this.forever ? count >= this.from : count === this.from;
    if (method === this.method && hit) throw new ProviderUnavailable('http_5xx');
  }
  override async searchText(...args: Parameters<FakeMapsAdapter['searchText']>) {
    const places = await super.searchText(...args);
    this.check('searchText');
    return places;
  }
  override async computeRoute(...args: Parameters<FakeMapsAdapter['computeRoute']>) {
    const route = await super.computeRoute(...args);
    this.check('computeRoute');
    return route;
  }
  override async computeMatrix(...args: Parameters<FakeMapsAdapter['computeMatrix']>) {
    const elements = await super.computeMatrix(...args);
    this.check('computeMatrix');
    return elements;
  }
}

/** Without what is random or measured. */
function comparable(response: Awaited<ReturnType<ReturnType<typeof planner>['run']>>) {
  const random = new Set(['ref', 'routeRef', 'solveId', 'proposalId', 'digest', 'trace']);
  return JSON.parse(
    JSON.stringify(response, (key, value: unknown) => (random.has(key) ? undefined : value)),
  ) as unknown;
}

const unhandled: unknown[] = [];
const note = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', note);
});
afterEach(async () => {
  await sleep(5);
  process.off('unhandledRejection', note);
  expect(unhandled).toEqual([]);
});

describe('early work and the solver share one call', () => {
  it.each([
    ['finished before the solver', 0, 40],
    ['still running when the solver starts', 30, 0],
    ['running its second round when the solver starts', 30, 45],
  ])('%s', async (_, mapsDelayMs, modelDelayMs) => {
    const alone = planner({ script: AT_ONCE });
    const expected = await alone.run({ text: TEXT });
    expectKind(expected, 'plan');

    const maps = new FakeMapsAdapter();
    maps.delay(mapsDelayMs);
    const { run } = planner({ maps, script: LATER(modelDelayMs) });
    const response = await run({ text: TEXT });
    expect(comparable(response)).toEqual(comparable(expected));
    expect(maps.calls).toEqual(alone.maps.calls);
    expect(response.trace.mapsCalls).toEqual(expected.trace.mapsCalls);
  });

  it('has made the calls before the model answers', async () => {
    const maps = new FakeMapsAdapter();
    let before: string[] = [];
    const solve = () => {
      before = maps.calls.map(({ method }) => method);
      return [SOLVE];
    };
    const { run } = planner({ maps, script: [{ tools: OPEN }, { tools: solve, delayMs: 40 }] });
    expectKind(await run({ text: TEXT }), 'plan');
    // The destination, then the direct route, two kinds of stops and the matrix.
    expect(before).toEqual([
      'searchText',
      'computeRoute',
      'searchText',
      'searchText',
      'computeMatrix',
    ]);
  });

  it('never makes a second call for a key that is still running', async () => {
    const state = new TurnState({});
    let calls = 0;
    const work = async () => {
      calls += 1;
      await sleep(5);
      return calls;
    };
    expect(await Promise.all([state.run('a', work), state.run('a', work)])).toEqual([1, 1]);
    expect(await state.run('a', work)).toBe(1);
  });
});

describe('early work that fails is the first attempt of the solver', () => {
  it.each([
    ['computeRoute', 1],
    ['searchText', 2],
    ['searchText', 3],
    ['computeMatrix', 1],
  ] as const)('%s, call %i, then a retry', async (method, call) => {
    const alone = new Failing(method, call);
    const expected = await planner({
      maps: alone,
      script: [...AT_ONCE, { tools: [SOLVE] }],
    }).run({ text: TEXT });
    for (const delayMs of [0, 40]) {
      const maps = new Failing(method, call);
      const context = planner({ maps, script: [...LATER(delayMs), { tools: [SOLVE] }] });
      const response = await context.run({ text: TEXT });
      expectKind(response, 'plan');
      expect(comparable(response)).toEqual(comparable(expected));
      expect(toolCodes(response)).toEqual(toolCodes(expected));
      expect(toolCodes(response)).toContain('solve_constraints:provider_unavailable');
      expect(maps.calls).toEqual(alone.calls);
      expect(response.trace.mapsCalls).toEqual(expected.trace.mapsCalls);
    }
  });

  it('is not repeated before the solver asks again', async () => {
    const maps = new Failing('computeRoute', 1);
    let atRetry = 0;
    const retry = () => {
      atRetry = maps.calls.length;
      return [SOLVE];
    };
    const script = [...LATER(), { tools: retry, delayMs: 40 }];
    expectKind(await planner({ maps, script }).run({ text: TEXT }), 'plan');
    expect(atRetry).toBe(2); // the destination and the failed route
  });

  it('provider down: the second failure ends the turn', async () => {
    const maps = new Failing('computeRoute', 1, true);
    const { run, model } = planner({
      maps,
      script: [...LATER(), { tools: [SOLVE] }, { tools: [SOLVE] }],
    });
    const response = expectKind(await run({ text: TEXT }), 'cannot_plan');
    expect(response.message).toContain('The maps service did not respond');
    expect(model.requests).toHaveLength(3);
    expect(maps.calls.map(({ method }) => method)).toEqual([
      'searchText',
      'computeRoute',
      'computeRoute',
    ]);
  });
});

describe('the model still decides', () => {
  it.each([
    ['worked', new FakeMapsAdapter()],
    ['failed', new Failing('computeRoute', 1, true)],
  ])('it gives up after early work that %s', async (_, maps) => {
    const script = [{ tools: OPEN }, { tools: [GIVE_UP], delayMs: 40 }];
    const { run, model, proposals } = planner({ maps, script });
    const response = expectKind(await run({ text: TEXT }), 'cannot_plan');
    // Not "the maps service did not respond": no tool of the turn has failed.
    expect(response.message).toContain('I could not confirm a place');
    expect(toolCodes(response)).toEqual(['record_intent:ok', 'search_places:ok', 'cannot_plan:ok']);
    expect(proposals.created).toHaveLength(0);
    expect(model.requests[1]?.messages).toHaveLength(3); // the request, the reply and its results
    expect(maps.calls.length).toBeGreaterThan(1);
    expect(response.trace.mapsCalls.requests).toBe(maps.calls.length);
  });

  it('it asks a question once a new search finds two places', async () => {
    const [mall] = FAKE_PLACES as [Place];
    class Twins extends FakeMapsAdapter {
      private searches = 0;
      override async searchText(...args: Parameters<FakeMapsAdapter['searchText']>) {
        const places = await super.searchText(...args);
        if (args[0].alongRoutePolyline || ++this.searches === 1) return places;
        const location = { lat: mall.location.lat + 0.05, lng: mall.location.lng };
        return [
          ...places,
          { ...mall, placeId: 'ChIJfake_twin', shortAddress: 'Elsewhere', location },
        ];
      }
    }
    const maps = new Twins();
    const ask = (seen: { ref: string }[]) => [
      { name: 'ask_user', input: { option_refs: seen.slice(-2).map(({ ref }) => ref) } },
    ];
    const script = [{ tools: OPEN }, { tools: [SEARCH], delayMs: 40 }, { tools: ask }];
    const { run, proposals } = planner({ maps, script });
    const response = expectKind(await run({ text: TEXT }), 'clarification');
    expect(response.options).toHaveLength(2);
    expect(proposals.created).toHaveLength(0);
    expect(response.trace.mapsCalls.requests).toBe(maps.calls.length);
  });
});

describe('a changed request', () => {
  /** The first search finds one mall and every later one another. */
  class Moved extends FakeMapsAdapter {
    readonly signals: (AbortSignal | undefined)[] = [];
    private searches = 0;
    constructor() {
      const [mall] = FAKE_PLACES as [Place];
      const location = { lat: mall.location.lat + 0.01, lng: mall.location.lng };
      super({ places: [...FAKE_PLACES, { ...mall, placeId: 'ChIJfake_second', location }] });
    }
    override async searchText(...args: Parameters<FakeMapsAdapter['searchText']>) {
      const places = await super.searchText(...args);
      if (args[0].alongRoutePolyline) return places;
      const wanted = ++this.searches === 1 ? 'ChIJfake_mall' : 'ChIJfake_second';
      return places.filter(({ placeId }) => placeId === wanted);
    }
    override computeRoute(...args: Parameters<FakeMapsAdapter['computeRoute']>) {
      this.signals.push(args[1]);
      return super.computeRoute(...args);
    }
  }
  const destinations = (maps: FakeMapsAdapter) =>
    maps.calls.flatMap((call) =>
      call.method === 'computeRoute' && 'placeId' in call.args.destination
        ? [call.args.destination.placeId]
        : [],
    );

  it.each([
    ['after the early work', 0, 40],
    ['during the early work', 60, 0],
  ])('another destination %s: old results are not used', async (_, mapsDelayMs, modelDelayMs) => {
    const maps = new Moved();
    const context = planner({
      maps,
      script: [
        {
          tools: () => {
            maps.delay(0);
            return OPEN;
          },
        },
        {
          tools: [SEARCH],
          delayMs: modelDelayMs,
        },
        { tools: [SOLVE], delayMs: 80 },
      ],
    });
    maps.delay(mapsDelayMs);
    const response = expectKind(await context.run({ text: TEXT }), 'plan');
    const [first, ...others] = destinations(maps);
    expect(first).toBe('ChIJfake_mall');
    expect(new Set(others)).toEqual(new Set(['ChIJfake_second']));
    expect(maps.signals[0]?.aborted).toBe(true);
    expect(response.trace.mapsCalls.requests).toBe(maps.calls.length);
  });

  it('the same place found again is no change', async () => {
    const maps = new FakeMapsAdapter();
    const script = [{ tools: OPEN }, { tools: [SEARCH], delayMs: 40 }, { tools: [SOLVE] }];
    expectKind(await planner({ maps, script }).run({ text: TEXT }), 'plan');
    const direct = maps.calls.filter(
      (call) => call.method === 'computeRoute' && call.args.intermediates.length === 0,
    );
    expect(direct).toHaveLength(1);
    expect(maps.calls.filter(({ method }) => method === 'computeMatrix')).toHaveLength(1);
  });

  // The tools refuse a second record_intent, so this can be shown on the state only.
  it('another intent: old results are not used', async () => {
    const turn = {
      signal: new AbortController().signal,
      remainingMs: () => 1_000,
      assertActive: () => undefined,
    };
    const state = new TurnState({});
    const early = state.settle('first', turn);
    await early?.run('route', () => Promise.resolve('old'));
    early?.poolsAt(1);
    state.beginSolve('second');
    expect(early?.budget.signal.aborted).toBe(true);
    expect(await state.run('route', () => Promise.resolve('new'))).toBe('new');
    expect(state.poolsAt(2)).toBe(2);
    await expect(early?.run('more', () => Promise.resolve('x'))).rejects.toThrow();
  });
});

describe('no early work', () => {
  const early = async (tools: FakeStep['tools'], text: string) => {
    const maps = new FakeMapsAdapter();
    const script = [{ tools }, { tools: [SOLVE], delayMs: 40 }];
    const response = await planner({ maps, script }).run({ text });
    return { response, calls: maps.calls.map(({ method }) => method) };
  };

  it('for a named stop that is unclear', async () => {
    const named = { category: 'fuel', strength: 'must', place_query: 'Iceberg' } as const;
    const text = 'Take me to Puffin Plaza, get gas at Iceberg and then gas again';
    const { response, calls } = await early([intent([named, 'fuel']), SEARCH], text);
    expect(expectKind(response, 'cannot_plan').reason).toBe('unsupported_request');
    expect(calls).toEqual(['searchText']);
  });

  it('when no further reply can call the solver', async () => {
    const maps = new FakeMapsAdapter();
    const wait = { tools: [{ name: 'nothing', input: {} }] };
    const script = [wait, wait, wait, { tools: OPEN }];
    const response = await planner({ maps, script }).run({ text: TEXT });
    expect(expectKind(response, 'fallback').reason).toBe('ai_invalid_output');
    await sleep(20);
    expect(maps.calls).toHaveLength(1);
  });
});

describe('the end of the turn', () => {
  /** Answers late and whatever the signal says. */
  class Deaf extends FakeMapsAdapter {
    override async computeRoute(...[args]: Parameters<FakeMapsAdapter['computeRoute']>) {
      const route = await super.computeRoute(args);
      await sleep(60);
      return route;
    }
  }
  const STUCK = { tools: [SOLVE], delayMs: 5_000 };

  it.each([
    ['a timeout', { ...STUCK }, 30, 'fallback'],
    [
      'a timeout, and the model ignores it',
      { ...STUCK, delayMs: 90, ignoreAbort: true },
      30,
      'fallback',
    ],
    ['a decision of the model', { tools: [GIVE_UP] }, undefined, 'cannot_plan'],
  ] as const)('nothing runs after %s', async (_, step, deadlineMs, kind) => {
    const maps = new Deaf();
    const { run, refs, proposals } = planner({
      maps,
      deadlineMs,
      script: [{ tools: OPEN }, { ...step, tools: [...step.tools] }],
    });
    const response = expectKind(await run({ text: TEXT }), kind);
    expect(maps.calls).toHaveLength(2); // the destination, and the direct route that is running
    expect(response.trace.mapsCalls.requests).toBe(2);
    const [before, held] = [structuredClone(response), refs.size];
    await sleep(150);
    expect(maps.calls).toHaveLength(2);
    expect(refs.size).toBe(held);
    expect(response).toEqual(before);
    expect(proposals.created).toHaveLength(0);
  });
});

it('judges the stops at the instant of the early work, once', () => {
  const turn = {
    signal: new AbortController().signal,
    remainingMs: () => 1_000,
    assertActive: () => undefined,
  };
  const state = new TurnState({});
  expect(state.settle('trip', turn)?.poolsAt(100)).toBe(100);
  state.beginSolve('trip');
  expect(state.poolsAt(200)).toBe(100); // so the matrix is for the same places
  expect(state.poolsAt(300)).toBe(300); // a retry looks again, as before
});
