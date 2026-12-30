// The steps of a planning turn, told while it runs. They say only what is true and still planned,
// and the turn itself is the same with and without them. No test here needs the database.
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ErrorEnvelope,
  PlanStep,
  PlanTurnLine,
  decodePolyline,
  type PlanTurnResponse,
} from '@wayfinder/shared';
import type { FakeStep } from '../src/ai/model/fake.js';
import type { PlanTurnInput } from '../src/ai/orchestrator.js';
import { PlanSteps } from '../src/ai/planSteps.js';
import { API_BASE } from '../src/apiBase.js';
import { AppError, errorHandler } from '../src/errors.js';
import { createHttpLogger, createLogger } from '../src/logger.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { requestId } from '../src/middleware/requestId.js';
import type { SavedPreference } from '../src/services/preferences.js';
import type { PhotoService } from '../src/services/photos.js';
import { aiRouter } from '../src/routes/ai.js';
import type { CandidatePool } from '../src/solver/types.js';
import {
  SEARCH,
  SESSION,
  SOLVE,
  TEXT,
  TIME_ZONE,
  expectKind,
  fuelTrip,
  intent,
  planner,
  toolCodes,
} from './aiHelpers.js';
import { GPS, coordinatesIn, memoryStream } from './helpers.js';

const [MALL] = FAKE_PLACES as [Place];
const TWIN: Place = {
  ...MALL,
  placeId: 'ChIJfake_twin',
  shortAddress: 'Elsewhere',
  location: { lat: MALL.location.lat + 0.05, lng: MALL.location.lng },
};
const GIVE_UP = { name: 'cannot_plan', input: { reason: 'no_verified_place' } };
const askAll = (seen: { ref: string }[]) => [
  { name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } },
];
const kinds = (steps: readonly PlanStep[]) => steps.map(({ kind }) => kind);
const only = <K extends PlanStep['kind']>(steps: readonly PlanStep[], kind: K) =>
  steps.filter((step): step is Extract<PlanStep, { kind: K }> => step.kind === kind);

/** Without what is random or measured. Which calls the turn made stays in. */
function comparable(value: unknown): unknown {
  const random = new Set(['ref', 'routeRef', 'solveId', 'offerId', 'proposalId', 'digest']);
  const measured = new Set(['traceId', 'latencyMs', 'startedAt']);
  const text = JSON.stringify(value, (key, inner: unknown) =>
    random.has(key) || measured.has(key) ? undefined : inner,
  );
  return JSON.parse(text.replace(/\b(pl|rt|of|sv)_[\w-]{22}/g, '$1_')) as unknown;
}

interface Scenario {
  script: () => FakeStep[];
  maps?: () => FakeMapsAdapter;
  preferences?: readonly SavedPreference[];
  deadlineMs?: number;
  input?: Partial<PlanTurnInput>;
}

/** The same turn twice, with and without steps. Everything but the steps must be equal. */
async function both({ script, maps, input, ...opts }: Scenario) {
  const plain = planner({ ...opts, script: script(), maps: maps?.() });
  const expected = await plain.run(input);
  const steps: PlanStep[] = [];
  const context = planner({ ...opts, script: script(), maps: maps?.() });
  const answer = await context.run({
    ...input,
    onStep: (step) => steps.push(PlanStep.parse(step)),
  });
  const before = steps.length;
  await sleep(5);
  expect(steps).toHaveLength(before); // nothing after the answer
  expect(comparable(answer)).toEqual(comparable(expected));
  expect(context.maps.calls).toEqual(plain.maps.calls);
  expect(comparable(context.model.requests)).toEqual(comparable(plain.model.requests));
  return { steps, answer, ...context };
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

describe('what is told', () => {
  it('a plan with a stop: every step once, in the order of the work', async () => {
    const text = 'Take me to puffin PLAZA and get gas by 11:59 pm';
    const { steps, answer } = await both({ script: () => fuelTrip('23:59'), input: { text } });
    expectKind(answer, 'plan');
    expect(steps.slice(0, 2)).toEqual([
      {
        kind: 'understood',
        destination: 'puffin PLAZA', // as typed, not as the model recorded it
        stops: [{ category: 'fuel' }],
        arriveByIso: '2026-12-20T03:29:00.000Z',
        timeZone: TIME_ZONE,
      },
      { kind: 'destination', places: [{ name: MALL.name, location: MALL.location }] },
    ]);
    expect(kinds(steps.slice(2))).toEqual(['direct_route', 'stop_places', 'comparing']);
    const [road] = only(steps, 'direct_route');
    const points = decodePolyline(road?.encodedPolyline ?? '');
    expect(points).toHaveLength(2);
    expect(points.at(-1)?.lat).toBeCloseTo(MALL.location.lat, 4);
    const fuel = FAKE_PLACES.filter(({ types }) => types?.includes('gas_station'));
    expect(only(steps, 'stop_places')).toEqual([
      {
        kind: 'stop_places',
        places: fuel.map(({ location }) => ({ category: 'fuel', location })),
      },
    ]);
  });

  it('the same when the solver runs in the first reply', async () => {
    const script = () => [{ tools: [intent(['fuel']), SEARCH, SOLVE] }];
    const { steps } = await both({ script });
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'direct_route',
      'stop_places',
      'comparing',
    ]);
  });

  it('a trip without stops has no stop places', async () => {
    const script = () => [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }];
    const { steps } = await both({ script, input: { text: 'Take me to Puffin Plaza' } });
    expect(steps[0]).toMatchObject({ stops: [], arriveByIso: null });
    expect(kinds(steps)).toEqual(['understood', 'destination', 'direct_route', 'comparing']);
  });

  it('nothing found along the road: no stop places', async () => {
    const maps = () => new FakeMapsAdapter({ places: [MALL] });
    const { steps, answer } = await both({ script: fuelTrip, maps });
    expectKind(answer, 'no_feasible_plan');
    expect(kinds(steps)).toEqual(['understood', 'destination', 'direct_route', 'comparing']);
  });

  it('a named stop, in the words of the user', async () => {
    const stop = { category: 'coffee', strength: 'must', place_query: 'Kittiwake Coffee' } as const;
    const script = () => [{ tools: [intent([stop, 'fuel']), SEARCH] }, { tools: [SOLVE] }];
    const text = 'Take me to Puffin Plaza, stop at KITTIWAKE coffee and get gas';
    const { steps } = await both({ script, input: { text } });
    expect(only(steps, 'understood')[0]?.stops).toEqual([
      { category: 'coffee', typed: 'KITTIWAKE coffee' },
      { category: 'fuel' },
    ]);
    const found = only(steps, 'stop_places')[0]?.places ?? [];
    expect(found.map(({ category }) => category)).toEqual(['coffee', 'fuel', 'fuel']);
  });

  it('a stop without a kind has its name, and its places say which stop they are for', async () => {
    const script = () => {
      const stops = [
        { category: 'coffee', strength: 'must' },
        { category: 'other', strength: 'must', place_query: 'Codfish College' },
      ];
      return [{ tools: [intent([], null, 'Puffin Plaza', { stops }), SEARCH] }, { tools: [SOLVE] }];
    };
    const text = 'Take me to Puffin Plaza, get coffee and stop at codfish college';
    const { steps } = await both({ script, input: { text } });
    expect(only(steps, 'understood')[0]?.stops).toEqual([
      { category: 'coffee' },
      { typed: 'codfish college' },
    ]);
    const { location } = FAKE_PLACES.find(({ name }) => name === 'Codfish College') as Place;
    expect(only(steps, 'stop_places')[0]?.places).toContainEqual({ location, stop: 2 });
  });

  it('a saved "home" has the word the user typed and never the name of the place', async () => {
    const preferences: SavedPreference[] = [
      { key: 'usual_destination', name: 'home', placeId: 'ChIJfake_coffee1' },
    ];
    const script = () => [{ tools: [intent([], null, 'home'), SEARCH] }, { tools: [SOLVE] }];
    const { steps } = await both({ script, preferences, input: { text: 'Take me Home' } });
    const { location } = FAKE_PLACES.find(({ placeId }) => placeId === 'ChIJfake_coffee1') as Place;
    expect(only(steps, 'destination')).toEqual([
      { kind: 'destination', places: [{ name: 'Home', location }] },
    ]);
    expect(JSON.stringify(steps)).not.toContain('Kittiwake');
  });

  it('a destination that is not decided has all that fit, and no road; the choice has one', async () => {
    const maps = () => new FakeMapsAdapter({ places: [...FAKE_PLACES, TWIN] });
    const record = intent(['fuel']);
    const script = [{ tools: [record, SEARCH] }, { tools: askAll }];
    const { steps, answer } = await both({ script: () => script, maps });
    expectKind(answer, 'clarification');
    expect(kinds(steps)).toEqual(['understood', 'destination']);
    const places = only(steps, 'destination')[0]?.places;
    expect(places?.map(({ location }) => location)).toEqual([MALL.location, TWIN.location]);

    // The next turn searches for nothing: the user has chosen.
    const context = planner({ maps: maps(), script: [...script, { tools: [record, SOLVE] }] });
    const asked = expectKind(await context.run(), 'clarification');
    const ref = asked.options[1]?.ref ?? '';
    const told: PlanStep[] = [];
    const choice = { offerId: asked.offerId, slot: 'destination', ref } as const;
    const plan = await context.run({ selections: [choice], onStep: (step) => told.push(step) });
    expectKind(plan, 'plan');
    expect(kinds(told).slice(0, 3)).toEqual(['understood', 'destination', 'direct_route']);
    expect(only(told, 'destination')[0]?.places).toEqual([
      { name: TWIN.name, location: TWIN.location },
    ]);
  });

  it.each([
    ['cannot plan at once', [{ tools: [GIVE_UP] }], 'cannot_plan', []],
    ['the model is down', [{ errorStatus: 401 }], 'fallback', []],
    [
      'the model fails later',
      [{ tools: [intent(['fuel']), SEARCH] }, { errorStatus: 401, delayMs: 20 }],
      'fallback',
      ['understood', 'destination', 'direct_route', 'stop_places'],
    ],
  ] as const)('%s', async (_, script, kind, expected) => {
    const copy = () => script.map((step) => ({ ...step }) as FakeStep);
    const { steps, answer } = await both({ script: copy });
    expectKind(answer, kind);
    expect(kinds(steps)).toEqual(expected);
  });

  it('a timeout is an answer, and the late work tells nothing', async () => {
    const { steps, answer } = await both({
      deadlineMs: 40,
      maps: () => {
        const maps = new FakeMapsAdapter();
        const search = maps.searchText.bind(maps);
        maps.searchText = async (...args) => {
          const found = await search(...args);
          if (args[0].alongRoutePolyline) await sleep(80); // whatever the signal says
          return found;
        };
        return maps;
      },
      script: () => [{ tools: [intent(['fuel']), SEARCH] }, { tools: [SOLVE], delayMs: 5_000 }],
    });
    expect(expectKind(answer, 'fallback').reason).toBe('ai_timeout');
    expect(kinds(steps)).toEqual(['understood', 'destination', 'direct_route']);
    await sleep(100);
    expect(steps).toHaveLength(3);
  });
});

describe('a request that changes', () => {
  it('a refused record tells nothing, and neither does one after the accepted', async () => {
    const wrong = intent(['fuel'], null, 'Dory Mall');
    const second = intent([], null, 'Puffin');
    const { steps, answer } = await both({
      script: () => [
        { tools: [wrong] },
        { tools: [intent(['fuel']), SEARCH] },
        { tools: [second, SOLVE], delayMs: 20 },
      ],
    });
    expect(toolCodes(answer).filter((code) => code.startsWith('record_intent'))).toEqual([
      'record_intent:ungrounded_query',
      'record_intent:ok',
      'record_intent:intent_already_recorded',
    ]);
    expect(only(steps, 'understood')).toMatchObject([
      { destination: 'Puffin Plaza', stops: [{ category: 'fuel' }] },
    ]);
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'direct_route',
      'stop_places',
      'comparing',
    ]);
  });

  /** What each search for the destination finds, by place ID. The last one stays. */
  class Changing extends FakeMapsAdapter {
    private searches = 0;
    constructor(private readonly results: readonly (readonly string[])[]) {
      super({ places: [...FAKE_PLACES, TWIN] });
    }
    override async searchText(...args: Parameters<FakeMapsAdapter['searchText']>) {
      const found = await super.searchText(...args);
      if (args[0].alongRoutePolyline) return found;
      const wanted = this.results[this.searches++] ?? this.results.at(-1) ?? [];
      return found.filter(({ placeId }) => wanted.includes(placeId));
    }
  }
  const [ONE, OTHER] = [[MALL.placeId], [TWIN.placeId]];
  const roadEnds = (steps: readonly PlanStep[]) =>
    only(steps, 'direct_route').map((step) => decodePolyline(step.encodedPolyline).at(-1)?.lat);
  const again = (last: FakeStep, delayMs = 40) => [
    { tools: [intent(['fuel']), SEARCH] },
    { tools: [SEARCH], delayMs },
    last,
  ];

  it('another destination replaces the first and starts its own road', async () => {
    const { steps } = await both({
      maps: () => new Changing([ONE, OTHER]),
      script: () => again({ tools: [SOLVE], delayMs: 40 }),
    });
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'direct_route',
      'stop_places',
      'destination',
      'direct_route',
      'stop_places',
      'comparing',
    ]);
    const [first, second] = roadEnds(steps);
    expect(first).toBeCloseTo(MALL.location.lat, 4);
    expect(second).toBeCloseTo(TWIN.location.lat, 4);
  });

  it('early work that was cancelled tells nothing, also when its provider goes on', async () => {
    class Deaf extends Changing {
      override async computeRoute(...[args]: Parameters<FakeMapsAdapter['computeRoute']>) {
        const route = await super.computeRoute(args);
        const isOld = 'placeId' in args.destination && args.destination.placeId === MALL.placeId;
        if (isOld) await sleep(40);
        return route;
      }
    }
    const { steps } = await both({
      maps: () => new Deaf([ONE, OTHER]),
      script: () => again({ tools: [SOLVE], delayMs: 100 }, 0),
    });
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'destination',
      'direct_route',
      'stop_places',
      'comparing',
    ]);
    expect(roadEnds(steps)).toEqual([expect.closeTo(TWIN.location.lat, 4)]);
  });

  it('the same place found again is no change, so its road stays', async () => {
    const { steps } = await both({
      maps: () => new Changing([ONE]),
      script: () => again({ tools: [SOLVE] }),
    });
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'direct_route',
      'stop_places',
      'comparing',
    ]);
  });

  it('a second place that fits as well opens the question again', async () => {
    const { steps } = await both({
      maps: () => new Changing([ONE, [...ONE, ...OTHER]]),
      script: () => again({ tools: (seen) => askAll(seen.slice(-2)) }),
    });
    expect(kinds(steps).at(-1)).toBe('destination');
    expect(only(steps, 'destination').map(({ places }) => places.length)).toEqual([1, 2]);
  });

  it('a destination that is no longer found is cleared by the request, told again', async () => {
    const { steps, answer } = await both({
      maps: () => new Changing([ONE, []]),
      script: () => again({ tools: [GIVE_UP] }),
    });
    expectKind(answer, 'cannot_plan');
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'direct_route',
      'stop_places',
      'understood',
    ]);
    expect(steps.at(-1)).toEqual(steps[0]);
  });

  it('a retry of the solver tells only what is new', async () => {
    class OneMatrixFails extends FakeMapsAdapter {
      private failed = false;
      override async computeMatrix(...args: Parameters<FakeMapsAdapter['computeMatrix']>) {
        const elements = await super.computeMatrix(...args);
        if (this.failed) return elements;
        this.failed = true;
        throw new ProviderUnavailable('http_5xx');
      }
    }
    const { steps } = await both({
      maps: () => new OneMatrixFails(),
      script: () => [...fuelTrip(), { tools: [SOLVE] }],
    });
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'direct_route',
      'stop_places',
      'comparing',
    ]);
  });
});

describe('the sender', () => {
  const at = (id: string, lat = 47) => ({ placeId: id, name: id, location: { lat, lng: -52 } });
  const REQUEST = { destination: 'x', stops: [], arriveByIso: null, timeZone: TIME_ZONE };
  function sender() {
    const steps: PlanStep[] = [];
    const over = new AbortController();
    const sent = new PlanSteps((step) => steps.push(step), createLogger('silent'), over.signal);
    return { steps, over, sent };
  }
  const live = new AbortController().signal;

  it('says nothing for an older request, cancelled work or a turn that is over', () => {
    const { steps, over, sent } = sender();
    sent.understood(() => REQUEST);
    sent.destination(() => [at('a')]);
    const old = sent.progress(live);
    sent.understood(() => ({ ...REQUEST, destination: 'y' }));
    old.directRoute('old');
    sent.destination(() => [at('a')]); // told again, because the new request cleared it
    const cancelled = new AbortController();
    const work = sent.progress(cancelled.signal);
    cancelled.abort();
    work.directRoute('cancelled');
    const current = sent.progress(live);
    current.directRoute('new');
    over.abort();
    current.comparing();
    sent.understood(() => REQUEST);
    expect(kinds(steps)).toEqual([
      'understood',
      'destination',
      'understood',
      'destination',
      'direct_route',
    ]);
    expect(only(steps, 'direct_route')[0]?.encodedPolyline).toBe('new');
  });

  it('sends at most 12 stop places, and those that are compared first', () => {
    const { steps, sent } = sender();
    const pool = (category: 'fuel' | 'coffee'): CandidatePool => {
      const all = Array.from({ length: 10 }, (_, rank) => ({
        category,
        letter: 'A',
        rank,
        place: { ...MALL, location: { lat: rank, lng: 0 } },
      }));
      return { category, kept: all.slice(0, 3), surplus: all.slice(3), rejected: [] };
    };
    sent.progress(live).stopPlaces([pool('fuel'), pool('coffee')]);
    const [step] = only(steps, 'stop_places');
    expect(step?.places).toHaveLength(12);
    expect(step?.places.slice(0, 6).map(({ category }) => category)).toEqual([
      ...['fuel', 'fuel', 'fuel'],
      ...['coffee', 'coffee', 'coffee'],
    ]);
    expect(PlanStep.parse(step)).toEqual(step);
  });

  it('sends no place without a valid location, and clears the one before', () => {
    const { steps, sent } = sender();
    sent.understood(() => REQUEST);
    sent.destination(() => [at('a')]);
    sent.destination(() => [at('b', 91)]);
    expect(kinds(steps)).toEqual(['understood', 'destination', 'understood']);
  });
});

describe('a listener that fails', () => {
  it.each<[string, () => unknown]>([
    [
      'throws',
      () => {
        throw new Error('Planted Name at 47.123456');
      },
    ],
    ['rejects', () => Promise.reject(new Error('Planted Name at 47.123456'))],
  ])('%s: the answer and the calls are the same, and the log has no message', async (_, onStep) => {
    const plain = planner({ script: fuelTrip() });
    const expected = await plain.run();
    const { stream, output } = memoryStream();
    const context = planner({ script: fuelTrip(), logger: createLogger('trace', stream) });
    const answer = await context.run({ onStep });
    expectKind(answer, 'plan');
    expect(comparable(answer)).toEqual(comparable(expected));
    expect(context.maps.calls).toEqual(plain.maps.calls);
    await sleep(5);
    expect(output()).toContain('a planning step was not sent');
    expect(output()).not.toMatch(/Planted|47\.123/);
  });
});

// ---- over real HTTP ----

/** The verification of plans waits until it is let go. */
class Held extends FakeMapsAdapter {
  letGo: () => void = () => undefined;
  readonly signals: (AbortSignal | undefined)[] = [];
  private readonly gate = new Promise<void>((resolve) => (this.letGo = resolve));
  override async computeRoute(...args: Parameters<FakeMapsAdapter['computeRoute']>) {
    if (args[0].intermediates.length > 0) {
      this.signals.push(args[1]);
      await this.gate;
    }
    return super.computeRoute(...args);
  }
}

const LINES = { accept: 'application/x-ndjson' };
const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** The real route behind a real server. Only the session is made up, so no database is needed. */
async function serve(
  opts: Parameters<typeof planner>[0] & { photos?: PhotoService; perMinute?: number } = {},
) {
  const { stream, output } = memoryStream();
  const logger = createLogger('trace', stream);
  const context = planner({ ...opts, logger });
  const app = express();
  app.use(requestId, createHttpLogger(logger), express.json());
  app.use((req, _res, next) => {
    req.session = { userId: 'user-a', sessionId: SESSION, expiresAt: new Date() };
    next();
  });
  const limits = { limitPerMinute: opts.perMinute ?? 100, turnsPerHour: 100 };
  app.use(API_BASE, aiRouter({ planner: context.deps, ...limits, photos: opts.photos }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  stops.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${API_BASE}/ai/plan-turn`;
  const ask = (headers: Record<string, string> = {}, body: object = {}, signal?: AbortSignal) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ text: TEXT, origin: GPS, ...body }),
      signal,
    });
  return { ...context, ask, logs: output };
}

/** Each line as it arrives, checked against the shared schema. */
async function* linesOf(response: Response): AsyncGenerator<PlanTurnLine> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split('\n');
    rest = parts.pop() ?? '';
    for (const part of parts) yield PlanTurnLine.parse(JSON.parse(part));
  }
  expect(rest).toBe(''); // the last line ends like every other
}
async function allLines(response: Response): Promise<PlanTurnLine[]> {
  const lines: PlanTurnLine[] = [];
  for await (const line of linesOf(response)) lines.push(line);
  return lines;
}
const kindOf = (line: PlanTurnLine) => (line.type === 'step' ? line.step.kind : line.type);

describe('the answer in lines', () => {
  it('arrives step by step, before the solver has finished', async () => {
    const maps = new Held();
    const { ask } = await serve({ maps, script: fuelTrip() });
    const response = await ask(LINES);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/x-ndjson');
    expect(response.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    for (const name of ['content-encoding', 'content-length', 'etag']) {
      expect(response.headers.get(name)).toBeNull();
    }
    const lines = linesOf(response);
    const seen: string[] = [];
    const next = async () => {
      const { value } = (await lines.next()) as { value: PlanTurnLine };
      seen.push(kindOf(value));
      return value;
    };
    while (seen.at(-1) !== 'comparing') await next();
    expect(seen).toEqual(['understood', 'destination', 'direct_route', 'stop_places', 'comparing']);
    const last = next();
    expect(await Promise.race([last, sleep(50, 'held')])).toBe('held');
    maps.letGo();
    expect(await last).toMatchObject({ type: 'answer', answer: { kind: 'plan' } });
    expect((await lines.next()).done).toBe(true);
  });

  const tie = () => new FakeMapsAdapter({ places: [...FAKE_PLACES, TWIN] });
  it.each<[string, () => FakeStep[], PlanTurnResponse['kind'], (() => FakeMapsAdapter)?]>([
    ['a plan with a stop', fuelTrip, 'plan'],
    ['a plan', () => [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }], 'plan'],
    ['a question', () => [{ tools: [intent(), SEARCH] }, { tools: askAll }], 'clarification', tie],
    ['cannot plan', () => [{ tools: [GIVE_UP] }], 'cannot_plan'],
    ['a fallback', () => [{ errorStatus: 401 }], 'fallback'],
  ])('ends with the one answer of the JSON form: %s', async (_, script, kind, maps) => {
    const plain = await serve({ script: script(), maps: maps?.() });
    const json = await plain.ask();
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(json.headers.get('x-accel-buffering')).toBeNull();
    const expected = (await json.json()) as PlanTurnResponse;
    expect(expected.kind).toBe(kind);
    const told = await serve({ script: script(), maps: maps?.() });
    const lines = await allLines(await told.ask(LINES));
    expect(lines.map(({ type }) => type).filter((type) => type !== 'step')).toEqual(['answer']);
    const last = lines.at(-1);
    expect(comparable(last)).toEqual(comparable({ type: 'answer', answer: expected }));
    expect(told.maps.calls).toEqual(plain.maps.calls);
    if (kind !== 'clarification') return;
    expect(JSON.stringify(last)).toContain('"location"'); // the pins of the options
  });

  it.each([
    ['none', {}, false],
    ['a wildcard', { accept: '*/*' }, false],
    ['JSON', { accept: 'application/json' }, false],
    ['both', { accept: 'application/json, Application/X-NDJSON; q=0.9' }, true],
  ])('is sent only to who asks for it by name: %s', async (_, headers, isLines) => {
    const { ask } = await serve({ script: [{ tools: [GIVE_UP] }] });
    const type = (await ask(headers)).headers.get('content-type');
    expect(type?.startsWith('application/x-ndjson')).toBe(isLines);
  });
});

describe('errors', () => {
  it.each([
    ['a bad body', { text: ' ' }, 400, 'validation_error'],
    [
      'a choice that was never offered',
      { selections: [{ offerId: 'of_x', slot: 'destination', ref: 'pl_x' }] },
      400,
      'invalid_selection',
    ],
    ['an unknown start', { origin: { kind: 'place', ref: 'pl_x' } }, 404, 'ref_not_found'],
  ])('before the first line keep status and body: %s', async (_, body, status, code) => {
    const { ask, model } = await serve();
    const [json, lines] = [await ask({}, body), await ask(LINES, body)];
    for (const response of [json, lines]) {
      expect(response.status).toBe(status);
      expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    }
    const text = await json.text();
    expect(await lines.text()).toBe(text);
    expect(ErrorEnvelope.parse(JSON.parse(text)).error.code).toBe(code);
    expect(model.requests).toEqual([]);
  });

  it('both forms share one rate limit', async () => {
    const script = [{ tools: [GIVE_UP] }, { tools: [GIVE_UP] }];
    const { ask } = await serve({ script, perMinute: 2 });
    expect((await ask()).status).toBe(200);
    expect((await ask(LINES)).status).toBe(200);
    const refused = await ask(LINES);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect((await ask()).status).toBe(429);
  });

  /** Fails when the answer is complete, the only place left where a turn can. */
  const failing = (err: Error) =>
    ({
      decorateTurn: () => {
        throw err;
      },
    }) as unknown as PhotoService;

  it.each([
    ['ours', new AppError(404, 'ref_not_found', 'Unknown place', undefined, false)],
    ['of the provider', new ProviderUnavailable('timeout')],
    ['unknown', new Error('secret internal detail, postgres://x')],
  ])('after the first line are the last one, as the error handler says it: %s', async (_, err) => {
    const plain = await serve({ script: fuelTrip(), photos: failing(err) });
    const expected = (await (await plain.ask()).json()) as ErrorEnvelope;
    const told = await serve({ script: fuelTrip(), photos: failing(err) });
    const response = await told.ask(LINES);
    expect(response.status).toBe(200);
    const lines = await allLines(response);
    expect(lines.map(({ type }) => type).filter((type) => type !== 'step')).toEqual(['error']);
    expect(lines.at(-1)).toEqual({ type: 'error', ...expected });
    expect(JSON.stringify(lines)).not.toMatch(/secret|postgres/);
    expect(told.logs()).not.toMatch(/secret|postgres/);
  });

  it('without any line keep their status too', async () => {
    const photos = failing(new Error('secret'));
    const { ask } = await serve({ script: [{ tools: [GIVE_UP] }], photos });
    const response = await ask(LINES);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: 'internal_error' } });
  });
});

it('a client that leaves in the middle stops the work', async () => {
  const maps = new Held();
  const { ask, proposals, logs } = await serve({ maps, script: fuelTrip() });
  const leaving = new AbortController();
  const lines = linesOf(await ask(LINES, {}, leaving.signal));
  for await (const line of lines) if (kindOf(line) === 'comparing') break;
  expect(maps.signals.length).toBeGreaterThan(0);
  expect(maps.signals.every((signal) => signal?.aborted === false)).toBe(true);
  leaving.abort();
  await expect.poll(() => maps.signals.every((signal) => signal?.aborted)).toBe(true);
  await expect.poll(logs).toContain('"outcome":"fallback"');
  const made = maps.calls.length;
  maps.letGo();
  await sleep(30);
  // The held calls finish, and nothing follows them.
  expect(maps.calls.length - made).toBeLessThanOrEqual(maps.signals.length);
  expect(proposals.created).toHaveLength(0);
  expect(logs()).not.toContain('unhandled');
});

it('steps leave no trace in the logs, the trace or what the model gets', async () => {
  const planted = {
    ...MALL,
    name: 'Puffin Plaza Zanzibar',
    location: { lat: 47.56789, lng: -52.75432 },
  };
  const cafe = FAKE_PLACES.find(({ placeId }) => placeId === 'ChIJfake_coffee1') as Place;
  const stop = { category: 'coffee', strength: 'must', place_query: 'Kittiwake Coffee' } as const;
  const script = () => [{ tools: [intent([stop]), SEARCH] }, { tools: [SOLVE] }];
  const body = { text: 'Take me to Puffin Plaza, stop at kittiwake coffee' };
  const maps = () => new FakeMapsAdapter({ places: [planted, cafe] });
  const plain = await serve({ script: script(), maps: maps() });
  await plain.ask({}, body);
  const told = await serve({ script: script(), maps: maps() });
  const lines = await allLines(await told.ask(LINES, body));
  const steps = lines.flatMap((line) => (line.type === 'step' ? [line.step] : []));
  const [road] = only(steps, 'direct_route');
  const sent = JSON.stringify(steps);
  // All of it was in the steps, so there is something to look for.
  const secrets = ['Zanzibar', 'kittiwake coffee', road?.encodedPolyline ?? '?'];
  for (const secret of secrets) expect(sent).toContain(JSON.stringify(secret).slice(1, -1));
  expect(coordinatesIn(sent, [planted])).not.toEqual([]);

  const last = lines.at(-1);
  const trace = last?.type === 'answer' ? JSON.stringify(last.answer.trace) : '';
  expect(trace).toContain('mapsCalls');
  for (const text of [told.logs(), trace]) {
    for (const secret of [...secrets, 'Puffin', 'Kittiwake']) expect(text).not.toContain(secret);
    expect(coordinatesIn(text, [planted, cafe, GPS])).toEqual([]);
  }
  // The model gets exactly what it gets without steps, and no coordinates or road.
  expect(comparable(told.model.requests)).toEqual(comparable(plain.model.requests));
  const heard = JSON.stringify(told.model.requests);
  expect(coordinatesIn(heard, [planted, cafe, GPS])).toEqual([]);
  expect(heard).not.toContain(road?.encodedPolyline);
});
