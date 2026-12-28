import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
import { PlanTurnResponse } from '@wayfinder/shared';
import { createDevApp } from '../dev/app.js';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { SEARCH, SOLVE, askInLines, expectKind, fuelTrip, intent, toolCodes } from './aiHelpers.js';
import {
  GPS,
  RANDOM,
  buildApp,
  coordinatesIn,
  databaseText,
  fakeClock,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  testConfig,
  untimed,
} from './helpers.js';

const TEXT = 'Take me to Puffin Plaza and get gas by 11:59 pm';
const BODY = { text: TEXT, origin: GPS };

async function ask(app: Express, body: object = BODY, header?: string) {
  const session = await newSession(app);
  const req = session.post('/ai/plan-turn', body);
  if (header) void req.set('X-Fault-Inject', header);
  const res = await req;
  expect(res.status).toBe(200);
  return PlanTurnResponse.parse(res.body);
}

/** The two forms of the same endpoint. */
const FORMS = ['json', 'lines'] as const;
async function askAs(
  form: (typeof FORMS)[number],
  app: Express,
  body: object = BODY,
  fault?: string,
) {
  if (form === 'json') return ask(app, body, fault);
  const { status, answer } = await askInLines(await newSession(app), body, fault);
  expect(status).toBe(200);
  return answer;
}

/** In the morning: with the real clock, no plan fits "by 11:59 pm" shortly before midnight. */
const withScript = (script: FakeStep[], opts: Parameters<typeof buildApp>[0] = {}) =>
  buildApp({ clock: fakeClock(), ...opts, model: new FakeModelAdapter(script) });

/** Enough steps to recover from one failed search. */
const recovering = (): FakeStep[] => {
  const [first, ...rest] = fuelTrip();
  return [first ?? {}, { tools: [SEARCH] }, ...rest];
};

beforeEach(resetDb);

describe('POST /api/v1/ai/plan-turn', () => {
  it('returns a plan', async () => {
    const plan = expectKind(await ask(withScript(fuelTrip('23:59'))), 'plan');
    expect(plan.route.legs).toHaveLength(2);
    expect(plan.deadline?.display).toBe('11:59 PM NT today');
  });

  it.each([
    ['an object', {}],
    ['a number', 42],
    ['empty', ''],
    ['too long', 'x'.repeat(65)],
  ])('ignores a picked destination that is %s', async (_, destinationRef) => {
    const plan = expectKind(
      await ask(withScript(fuelTrip('23:59')), { ...BODY, destinationRef }),
      'plan',
    );
    expect(plan.route.legs).toHaveLength(2);
    expect(JSON.stringify(plan)).not.toContain('destinationRef');
    expect([plan.notes, plan.warnings.join()]).toEqual([
      [],
      expect.not.stringMatching(/pick|ref/i),
    ]);
  });

  it('returns a clarification', async () => {
    const app = withScript([
      { tools: [intent([], null, 'gas'), SEARCH] },
      {
        tools: (seen) => [{ name: 'ask_user', input: { option_refs: seen.map((c) => c.ref) } }],
      },
    ]);
    const response = expectKind(await ask(app, { ...BODY, text: 'gas' }), 'clarification');
    expect(response.offerId).toMatch(/^of_/);
    expect(response.options.length).toBeGreaterThanOrEqual(2);
  });

  it('returns cannot_plan', async () => {
    const app = withScript([
      { tools: [{ name: 'cannot_plan', input: { reason: 'unsupported_request' } }] },
    ]);
    expect(expectKind(await ask(app), 'cannot_plan').reason).toBe('unsupported_request');
  });

  it('falls back with the text kept when the model is down', async () => {
    const response = expectKind(await ask(withScript([{ errorStatus: 401 }])), 'fallback');
    expect(response).toMatchObject({ reason: 'ai_unavailable', preservedText: TEXT });
  });

  it('falls back immediately when AI is disabled', async () => {
    const model = new FakeModelAdapter(fuelTrip());
    const app = buildApp({ model, config: testConfig({ AI_ENABLED: 'false' }) });
    const response = expectKind(await ask(app), 'fallback');
    expect(response).toMatchObject({ reason: 'ai_disabled', preservedText: TEXT });
    expect(response.trace).toMatchObject({ modelCalls: 0, estimatedCostUsd: 0 });
    expect(model.requests).toHaveLength(0);
  });

  it('validates the body and refuses a selection that was never offered', async () => {
    const session = await newSession(withScript([]));
    for (const body of [
      { origin: GPS },
      { ...BODY, text: ' ' },
      { ...BODY, text: 'x'.repeat(501) },
      { ...BODY, extra: 1 },
    ]) {
      expect((await session.post('/ai/plan-turn', body)).status).toBe(400);
    }
    const res = await session.post('/ai/plan-turn', {
      ...BODY,
      selections: [{ offerId: 'of_unknown', slot: 'destination', ref: 'pl_unknown' }],
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'invalid_selection' } });
  });

  it('allows 10 turns per minute per session, apart from the search limit', async () => {
    const app = buildApp({ config: testConfig({ AI_ENABLED: 'false' }) });
    const session = await newSession(app);
    for (let i = 0; i < 10; i++) {
      expect((await session.post('/ai/plan-turn', BODY)).status).toBe(200);
    }
    expect((await session.post('/ai/plan-turn', BODY)).status).toBe(429);
    expect((await session.post('/places/search', { query: 'mall' })).status).toBe(200);
    const other = await newSession(app);
    expect((await other.post('/ai/plan-turn', BODY)).status).toBe(200);
  });
});

describe('planning turns per hour', () => {
  afterEach(() => vi.useRealTimers());

  it('the 61st in an hour is refused, the next hour allows it, and others are unaffected', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T12:00:00.000Z') });
    const config = testConfig({ AI_ENABLED: 'false', AI_RATE_LIMIT_PER_MIN: '1000' });
    const app = buildApp({ config });
    const [session, other] = [await newSession(app), await newSession(app)];
    const turn = (who = session) => who.post('/ai/plan-turn', BODY);
    for (let i = 0; i < 60; i++) expect((await turn()).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-20T12:59:00.000Z'));
    const refused = await turn();
    expect(refused.status).toBe(429);
    expect(refused.body).toEqual({
      error: { code: 'rate_limited', message: 'Too many requests, slow down', retryable: true },
    });
    expect(refused.headers['retry-after']).toBe('60');
    expect((await turn(other)).status).toBe(200);
    // Ranking again is not a planning turn.
    const rerank = { objective: 'fastest' };
    expect((await session.post('/ai/solves/sv_x/rerank', rerank)).status).toBe(404);
    vi.setSystemTime(new Date('2026-12-20T13:00:00.000Z'));
    expect((await turn()).status).toBe(200);
  });
});

describe('fault injection header', () => {
  const failedCalls = (response: PlanTurnResponse) =>
    toolCodes(response).filter((code) => code.endsWith('provider_unavailable'));

  it.each(FORMS)('fails one maps call of that turn when enabled: %s', async (form) => {
    const config = testConfig({ FAULT_INJECTION_ENABLED: 'true' });
    const app = withScript(recovering(), { config, build: createDevApp });
    const response = await askAs(form, app, BODY, 'maps-fail-once');
    expectKind(response, 'plan');
    expect(failedCalls(response)).toEqual(['search_places:provider_unavailable']);
  });

  it('is ignored with a warning when disabled', async () => {
    const { stream, output } = memoryStream();
    const logger = createLogger('info', stream);
    const app = withScript(fuelTrip(), { logger, build: createDevApp });
    const response = await ask(app, BODY, 'maps-fail-once');
    expectKind(response, 'plan');
    expect(failedCalls(response)).toEqual([]);
    expect(output()).toContain('fault injection header ignored');
  });

  it('means nothing to the normal server, whatever the setting', async () => {
    for (const NODE_ENV of ['test', 'production']) {
      const config = testConfig({ FAULT_INJECTION_ENABLED: 'true', NODE_ENV });
      const response = await ask(withScript(fuelTrip(), { config }), BODY, 'maps-fail-once');
      expectKind(response, 'plan');
      expect(failedCalls(response)).toEqual([]);
    }
  });
});

describe('the fault switch', () => {
  it.each([
    ['maps_fail_once', recovering, 'plan'],
    ['places_down', () => [...recovering(), { tools: [SEARCH] }], 'cannot_plan'],
    ['routes_down', () => [...fuelTrip(), { tools: [SOLVE] }], 'cannot_plan'],
    ['model_error', fuelTrip, 'fallback'],
  ] as const)('%s ends the same in both forms', async (fault, script, kind) => {
    const config = testConfig({ FAULT_INJECT: fault });
    const [json, lines] = [
      await askAs('json', withScript(script(), { config, build: createDevApp })),
      await askAs('lines', withScript(script(), { config, build: createDevApp })),
    ];
    expectKind(json, kind);
    expectKind(lines, kind);
    expect(toolCodes(lines)).toEqual(toolCodes(json));
    expect(lines.trace.mapsCalls).toEqual(json.trace.mapsCalls);
    if (lines.kind !== 'plan') expect({ ...lines, trace: 0 }).toEqual({ ...json, trace: 0 });
  });
});

describe('steps', () => {
  it('come from the whole app, in both servers', async () => {
    for (const build of [undefined, createDevApp]) {
      const app = withScript(fuelTrip('23:59'), { build });
      const { steps, answer } = await askInLines(await newSession(app), BODY);
      expectKind(answer, 'plan');
      expect(steps.map(({ kind }) => kind)).toEqual([
        'understood',
        'destination',
        'direct_route',
        'stop_places',
        'comparing',
      ]);
    }
  });

  it('leave nothing in the database', async () => {
    const [mall, cafe] = [
      { ...(FAKE_PLACES[0] as Place), name: 'Puffin Plaza Zanzibar' },
      FAKE_PLACES.find(({ placeId }) => placeId === 'ChIJfake_coffee1') as Place,
    ];
    const stop = { category: 'coffee', strength: 'must', place_query: 'Kittiwake Coffee' } as const;
    const body = { ...BODY, text: 'Take me to Puffin Plaza, stop at kittiwake coffee' };
    const stored = async (form: (typeof FORMS)[number]) => {
      await resetDb();
      const script = [{ tools: [intent([stop]), SEARCH] }, { tools: [SOLVE] }];
      const maps = new FakeMapsAdapter({ places: [mall, cafe] });
      const app = withScript(script, { maps });
      const session = await newSession(app);
      const told = form === 'lines' ? await askInLines(session, body) : undefined;
      if (!told)
        expectKind((await session.post('/ai/plan-turn', body)).body as PlanTurnResponse, 'plan');
      return { told, text: await databaseText() };
    };
    const [plain, { told, text }] = [await stored('json'), await stored('lines')];
    const steps = JSON.stringify(told?.steps);
    const road = told?.steps.find((step) => step.kind === 'direct_route');
    expect(steps).toContain('Zanzibar');
    expect(text).toContain('ChIJfake_coffee1'); // the proposal is there to be searched
    expect(text).not.toContain('Zanzibar');
    expect(text).not.toContain(JSON.stringify(road?.encodedPolyline).slice(1, -1));
    expect(coordinatesIn(text, [mall, cafe, GPS])).toEqual([]);
    // The user's own words are the label of a stop in a proposal, as before, and nowhere else.
    const typed = (all: string) => all.split('kittiwake coffee').length;
    expect(typed(text)).toBe(typed(plain.text));

    // A turn without a proposal stores none of them.
    await resetDb();
    const question = withScript([{ tools: [intent([stop]), SEARCH] }, { errorStatus: 401 }]);
    const { steps: some, answer } = await askInLines(await newSession(question), body);
    expectKind(answer, 'fallback');
    expect(JSON.stringify(some)).toContain('kittiwake coffee');
    expect(await databaseText()).not.toMatch(/kittiwake|puffin/i);
  });
});

it('stores nothing for a model that tries to save and confirm by itself', async () => {
  const hostile = (name: string, input: object = {}) => ({ name, input });
  const app = withScript([
    { tools: [intent(['fuel']), SEARCH] },
    {
      tools: [
        hostile('propose_plan', { stops: ['pl_x'] }),
        hostile('confirm_proposal', { proposal_id: 'p', plan_digest: 'd' }),
        hostile('save_trip', { confirmed: true }),
      ],
    },
    { tools: [hostile('cannot_plan', { reason: 'unsupported_request' })] },
  ]);
  const answer = await ask(app);
  expect(toolCodes(answer).filter((code) => code.endsWith(':unknown_tool'))).toHaveLength(3);
  expect([await ownerDb.trip.count(), await ownerDb.proposal.count()]).toEqual([0, 0]);

  // A plan is stored as a proposal, and still no trip exists until the user confirms.
  expectKind(await ask(withScript(fuelTrip())), 'plan');
  expect(await ownerDb.proposal.count()).toBeGreaterThan(0);
  expect(await ownerDb.trip.count()).toBe(0);
});

describe('AI logs', () => {
  it.each(FORMS)('hold shapes, timings and cost, never text or places: %s', async (form) => {
    const { stream, output } = memoryStream();
    const script = fuelTrip();
    script[1] = { tools: [{ name: 'leak_Puffin', input: { Puffin: 'Puffin' } }, SOLVE] };
    const app = withScript(script, { logger: createLogger('info', stream) });
    expectKind(await askAs(form, app), 'plan');
    const logs = untimed(output());
    expect(logs).toContain('"promptVersion":"planner.v3.2"');
    expect(logs).toContain('"argShapes"');
    expect(logs).toContain('unknown_tool');
    const TRACES = /puffin|iceberg|take me|(?<![\w-])(pl_|ChIJ)|47\.5|-52\.7/i;
    expect(logs).not.toMatch(TRACES);
    expect(`${logs}"pl_${RANDOM}"`).toMatch(TRACES);
    expect(untimed(`${output()}{"lat":${GPS.lat}}`)).toMatch(TRACES);
    expect(untimed(`${output()}{"lng":${GPS.lng}}`)).toMatch(TRACES);
    expect(`${logs}"of_${RANDOM}"`).not.toMatch(TRACES);
  });
});
