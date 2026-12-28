// The simulated outages of dev/: each one must end in a useful answer with the input kept, and none
// of them can reach production. docs/DEMO_SCRIPT.md shows the same in the browser.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { createDevApp } from '../dev/app.js';
import { FaultName, Faults } from '../dev/faults.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { SEARCH, SOLVE, expectKind, fuelTrip, toolCodes } from './aiHelpers.js';
import {
  GPS,
  WEB_ORIGIN,
  buildApp,
  memoryStream,
  newSession,
  ownerDb,
  previewTo,
  resetDb,
  testConfig,
} from './helpers.js';
import { leaveRoute, routeCalls, savedTrip, setup, startedTrip } from './navigationHelpers.js';
import { outcome } from './tripHelpers.js';

const TEXT = 'Take me to Puffin Plaza and get gas';
const TURN = { text: TEXT, origin: GPS };

type App = ReturnType<typeof buildApp>;
const flip = (app: App, fault: string | null, origin: string | null = WEB_ORIGIN) => {
  const req = request(app).post('/dev/fault');
  if (origin) void req.set('Origin', origin);
  return req.send({ fault });
};
const currentFault = async (app: App) =>
  ((await request(app).get('/dev/fault')).body as { fault: string | null }).fault;

/** The development server with this fault turned on. */
async function broken(fault: FaultName, model = new FakeModelAdapter(fuelTrip())) {
  const { stream, output } = memoryStream();
  const app = buildApp({ build: createDevApp, model, logger: createLogger('info', stream) });
  expect((await flip(app, fault)).body).toEqual({ fault });
  return { app, model, output, session: await newSession(app) };
}
const turn = async (session: Awaited<ReturnType<typeof newSession>>) => {
  const res = await session.post('/ai/plan-turn', TURN);
  expect(res.status).toBe(200);
  return PlanTurnResponse.parse(res.body);
};

beforeEach(resetDb);

describe('a simulated outage', () => {
  it('model_timeout: falls back at 10 s, and the trip can be planned by hand', async () => {
    const { session, model } = await broken('model_timeout');
    const started = performance.now();
    const answer = expectKind(await turn(session), 'fallback');
    const tookMs = performance.now() - started;
    expect(tookMs).toBeGreaterThan(9_000);
    expect(tookMs).toBeLessThan(10_500);
    expect(answer).toMatchObject({ reason: 'ai_timeout', preservedText: TEXT });
    expect(answer.message).toBe(
      'The assistant took too long. You can still search for your destination below.',
    );
    expect(model.requests).toHaveLength(0);
    const { routeRef } = await previewTo(session, 'iceberg', 'mall');
    expect((await session.post('/proposals', { routeRef })).status).toBe(201);
  }, 20_000);

  it('model_error: falls back at once, and the trip can be planned by hand', async () => {
    const { session } = await broken('model_error');
    const answer = expectKind(await turn(session), 'fallback');
    expect(answer).toMatchObject({ reason: 'ai_unavailable', preservedText: TEXT });
    expect(answer.message).toBe(
      'The assistant is unavailable right now. You can still search for your destination below.',
    );
    const { routeRef } = await previewTo(session, 'iceberg', 'mall');
    expect((await session.post('/proposals', { routeRef })).status).toBe(201);
  });

  it('places_down: says so in words and in the search, and works again afterwards', async () => {
    const again = { tools: [SEARCH] };
    const script = [...fuelTrip().slice(0, 1), again, again, again];
    const { app, session } = await broken('places_down', new FakeModelAdapter(script));
    const answer = expectKind(await turn(session), 'cannot_plan');
    // The second failure ends the turn.
    expect(answer.trace).toMatchObject({ modelCalls: 2, mapsCalls: { requests: 2 } });
    expect(toolCodes(answer).filter((code) => code.startsWith('search'))).toHaveLength(2);
    expect(answer.message).toBe(
      'The maps service did not respond, so the places could not be checked. Your request is still here. Try again in a moment.',
    );
    const search = () => session.post('/places/search', { query: 'mall', near: GPS });
    const failed = await search();
    expect(outcome(failed)).toBe('502 provider_unavailable');
    expect(failed.body).toMatchObject({ error: { retryable: true } });
    await flip(app, null);
    expect((await search()).status).toBe(200);
  });

  it('routes_down: gives no route, no plan and nothing to confirm, and a retry works', async () => {
    const script = [...fuelTrip(), { tools: [SOLVE] }, { tools: [SOLVE] }];
    const { app, session } = await broken('routes_down', new FakeModelAdapter(script));
    const answer = await turn(session);
    expect(answer).toMatchObject({
      kind: 'cannot_plan',
      message:
        'The maps service did not respond, so no route could be computed. Your request is still here. Try again in a moment.',
    });
    expect(answer.trace).toMatchObject({ modelCalls: 3, mapsCalls: { routes: 2 } });
    expect(toolCodes(answer).slice(-2)).toEqual([
      'solve_constraints:provider_unavailable',
      'solve_constraints:provider_unavailable',
    ]);
    const found = await session.post('/places/search', { query: 'mall', near: GPS });
    const [mall] = (found.body as { candidates: { ref: string }[] }).candidates;
    const preview = () => session.post('/routes/preview', { origin: GPS, stops: [mall?.ref] });
    const failed = await preview();
    expect(outcome(failed)).toBe('502 provider_unavailable');
    expect(failed.body).toMatchObject({ error: { retryable: true } });
    expect(await ownerDb.proposal.count()).toBe(0);
    await flip(app, null);
    expect((await preview()).status).toBe(200);
  });

  it.each(['routes_down', 'routes_down_nav'] as const)(
    '%s during navigation: keeps the old route, and reroutes again afterwards',
    async (fault) => {
      const env = setup({ build: createDevApp });
      // The second name is for a server that starts with the fault: it waits for the Start.
      if (fault === 'routes_down_nav') await flip(env.app, fault);
      const driver = await startedTrip(env);
      if (fault === 'routes_down') await flip(env.app, fault);
      const { route } = await driver.view();
      await leaveRoute(driver);
      const failed = await driver.view();
      expect(failed).toMatchObject({ status: 'active', notice: 'reroute_failed', offRoute: true });
      expect(failed.route).toEqual(route);
      expect(routeCalls(env.maps)).toHaveLength(0);
      await flip(env.app, null);
      env.clock.advance(30_000);
      await leaveRoute(driver);
      expect((await driver.view()).routeRevision).toBe(2);
    },
  );

  it('routes_down at Start: the trip stays confirmed and can be started later', async () => {
    const env = setup({ build: createDevApp });
    const driver = await savedTrip(env);
    await flip(env.app, 'routes_down');
    expect(outcome(await driver.start())).toBe('502 provider_unavailable');
    await flip(env.app, null);
    expect((await driver.start()).status).toBe(200);
  });

  it('writes one line when it begins', async () => {
    const { app, session, output } = await broken('model_error');
    await turn(session);
    await flip(app, 'model_error'); // already on
    expect(output().match(/Simulated fault: model_error/g)).toHaveLength(1);
  });
});

it('answers in time when the model ignores the cancellation', async () => {
  const model = new FakeModelAdapter([{ delayMs: 14_000, ignoreAbort: true }]);
  const session = await newSession(buildApp({ model }));
  const started = performance.now();
  expect(expectKind(await turn(session), 'fallback').reason).toBe('ai_timeout');
  expect(performance.now() - started).toBeLessThan(10_500);
}, 20_000);

describe('the switch', () => {
  const dev = () => buildApp({ build: createDevApp });

  it('is turned on and off by the web app', async () => {
    const app = dev();
    expect(await currentFault(app)).toBeNull();
    for (const fault of [...FaultName.options, null]) {
      expect((await flip(app, fault)).status).toBe(200);
      expect(await currentFault(app)).toBe(fault);
    }
  });

  it.each(['https://evil.example', 'http://localhost:5174', 'null', null])(
    'refuses the Origin %s and changes nothing',
    async (origin) => {
      const app = dev();
      await flip(app, 'places_down');
      for (const wanted of ['routes_down', null]) {
        expect(outcome(await flip(app, wanted, origin))).toBe('403 forbidden_origin');
      }
      expect(await currentFault(app)).toBe('places_down');
    },
  );

  it('refuses a form post and an unknown fault', async () => {
    const app = dev();
    const form = request(app).post('/dev/fault').set('Origin', WEB_ORIGIN).type('form');
    expect((await form.send({ fault: 'places_down' })).status).toBe(415);
    expect((await flip(app, 'everything_down')).status).toBe(400);
    expect(await currentFault(app)).toBeNull();
  });

  it('does not exist on the normal server', async () => {
    const app = buildApp();
    expect((await request(app).get('/dev/fault')).status).toBe(404);
    expect((await flip(app, 'places_down')).status).toBe(404);
  });
});

describe('FAULT_INJECT', () => {
  it('sets the fault that the development server starts with', async () => {
    const config = testConfig({ FAULT_INJECT: 'routes_down' });
    expect(await currentFault(buildApp({ config, build: createDevApp }))).toBe('routes_down');
  });

  it('is refused in production, and may be empty', () => {
    const env = { NODE_ENV: 'production' };
    expect(() => testConfig({ ...env, FAULT_INJECT: 'places_down' })).toThrow('FAULT_INJECT');
    expect(testConfig({ ...env, FAULT_INJECT: '' }).FAULT_INJECT).toBeUndefined();
    expect(() => buildApp({ config: testConfig(env), build: createDevApp })).toThrow('production');
  });

  /** Starts an entry point that must refuse to start. Nothing listens, so it ends by itself. */
  const run = (entry: string, env: Record<string, string>) => {
    const cwd = path.resolve(import.meta.dirname, '..');
    const inherited = { ...process.env };
    delete inherited.NODE_ENV; // vitest sets it to "test"
    const { status, stderr } = spawnSync('npx', ['tsx', entry], {
      cwd,
      encoding: 'utf8',
      timeout: 12_000,
      env: {
        ...inherited,
        PORT: '39471',
        LOG_LEVEL: 'silent',
        DATABASE_URL: process.env.TEST_DATABASE_URL,
        SESSION_SECRET: 'test-only-session-secret-0123456789abcdef',
        WEB_ORIGIN,
        GOOGLE_MAPS_SERVER_KEY: 'unused-in-tests',
        ANTHROPIC_API_KEY: 'unused-in-tests',
        AI_ENABLED: 'false',
        ...env,
      },
    });
    return { status, stderr };
  };

  it.each([
    ['src/index.ts', 'production', 'FAULT_INJECT (invalid)'],
    ['src/index.ts', 'development', 'works with the development server only'],
    ['dev/index.ts', 'production', 'FAULT_INJECT (invalid)'],
  ])('stops %s in %s before it listens', (entry, NODE_ENV, message) => {
    const { status, stderr } = run(entry, { NODE_ENV, FAULT_INJECT: 'model_timeout' });
    expect(stderr).toContain(message);
    expect(status).toBe(1);
  });

  it('must name a fault that exists', () => {
    const { status, stderr } = run('dev/index.ts', { FAULT_INJECT: 'everything_down' });
    expect(stderr).toContain('must be one of: model_timeout');
    expect(status).toBe(1);
  });
});

describe('maps_fail_once', () => {
  const failedCalls = (answer: PlanTurnResponse) =>
    toolCodes(answer).filter((code) => code.endsWith('provider_unavailable'));

  it('fails the first Google call of the next planning turn, then turns itself off', async () => {
    const [first, ...rest] = fuelTrip();
    const script = [first ?? {}, { tools: [SEARCH] }, ...rest, ...fuelTrip()];
    const { app, session, output } = await broken('maps_fail_once', new FakeModelAdapter(script));
    // Only a planning turn uses it up: a search by hand works, and it stays on.
    const byHand = await session.post('/places/search', { query: 'mall', near: GPS });
    expect(byHand.status).toBe(200);
    expect(await currentFault(app)).toBe('maps_fail_once');

    const answer = expectKind(await turn(session), 'plan');
    expect(failedCalls(answer)).toEqual(['search_places:provider_unavailable']);
    expect(await currentFault(app)).toBeNull();
    expect(output()).toContain('Simulated fault: maps_fail_once');
    expect(failedCalls(expectKind(await turn(session), 'plan'))).toEqual([]);
  });

  it('stays on after a turn that asked Google nothing', async () => {
    const { app, session } = await broken('maps_fail_once', new FakeModelAdapter([{}, {}]));
    expect((await turn(session)).kind).toBe('fallback');
    expect(await currentFault(app)).toBe('maps_fail_once');
  });

  it('fails one call only when two turns run at once', async () => {
    const faults = new Faults(createLogger('silent'));
    const maps = faults.maps(new FakeMapsAdapter());
    faults.set('maps_fail_once');
    let go = () => {};
    const both = new Promise<void>((done) => (go = done));
    const search = async () => {
      await both; // each turn has begun before either asks Google
      await maps.searchText({ query: 'mall', maxResults: 5 });
      await maps.searchText({ query: 'mall', maxResults: 5 });
    };
    const turns: Promise<void>[] = [];
    for (let i = 0; i < 2; i++) faults.planningTurn(() => turns.push(search()));
    go();
    const ended = (await Promise.allSettled(turns)).map(({ status }) => status);
    expect(ended.sort()).toEqual(['fulfilled', 'rejected']);
    expect(faults.current).toBeNull();
  });
});
