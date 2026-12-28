// Avoiding tolls, saved or typed: Google is asked for it with every route of the plan and of the
// trip, and nobody is told more than that. Google prefers such routes and promises none.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanTurnResponse, type PreferenceInput } from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { GoogleMapsAdapter, ROUTE_FIELD_MASK } from '../src/maps/google.js';
import { TEXT, expectKind, fuelTrip, planner } from './aiHelpers.js';
import { GPS, buildApp, fakeClock, newSession, ownerDb, resetDb } from './helpers.js';
import { Driver, leaveRoute, routeCalls } from './navigationHelpers.js';
import { outcome } from './tripHelpers.js';

const TOLLS: PreferenceInput = { key: 'avoid_tolls', value: true, strength: 'prefer' };
const NOTE =
  'Google was asked to avoid toll roads where reasonable. It does not promise a route without them, and this app did not check for tolls.';
const LINE = {
  kind: 'avoid_tolls',
  strength: 'prefer',
  status: 'unknown',
  label: 'Avoid toll roads',
  note: NOTE,
};
const asked = (maps: FakeMapsAdapter) =>
  routeCalls(maps).map(({ avoidTolls }) => avoidTolls === true);

describe('the request to Google', () => {
  afterEach(() => vi.unstubAllGlobals());
  const bodyFor = async (extra: object) => {
    const stub = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({})));
    vi.stubGlobal('fetch', stub);
    const adapter = new GoogleMapsAdapter({ apiKey: 'test-key', logger: createLogger('silent') });
    const place = { placeId: 'place-1' };
    await adapter.computeRoute({ origin: place, intermediates: [], destination: place, ...extra });
    return JSON.parse(stub.mock.calls[0]?.[1]?.body as string) as Record<string, unknown>;
  };

  it('has the route modifier only when it is wanted', async () => {
    expect((await bodyFor({ avoidTolls: true })).routeModifiers).toEqual({ avoidTolls: true });
    expect(await bodyFor({})).not.toHaveProperty('routeModifiers');
  });

  it('never asks for toll prices, which Google bills at a higher rate', async () => {
    expect(await bodyFor({ avoidTolls: true })).not.toHaveProperty('extraComputations');
    expect(ROUTE_FIELD_MASK).not.toContain('toll');
  });
});

describe('a plan', () => {
  it('with the saved preference: every route asks for it, and every plan says what that means', async () => {
    const { run, maps, proposals } = planner({ script: fuelTrip(), preferences: [TOLLS] });
    const plan = expectKind(await run(), 'plan');
    expect(asked(maps).length).toBeGreaterThan(1);
    expect(asked(maps)).not.toContain(false);
    for (const shown of [plan, ...plan.alternatives]) {
      expect(shown.constraintSummary).toContainEqual({ ...LINE, preference: 'avoid_tolls' });
    }
    expect(proposals.created.every(({ avoidTolls }) => avoidTolls === true)).toBe(true);
    expect(plan.canRemember).toBeUndefined();
  });

  it('without it: no route asks, and nothing is shown or stored', async () => {
    const { run, maps, proposals } = planner({ script: fuelTrip() });
    const plan = expectKind(await run(), 'plan');
    expect(asked(maps)).not.toContain(true);
    expect(JSON.stringify(plan)).not.toMatch(/toll/i);
    expect(proposals.created.some((payload) => 'avoidTolls' in payload)).toBe(false);
  });

  it.each([`${TEXT}, avoid tolls`, `${TEXT}, no toll roads`, `${TEXT} on a toll-free route`])(
    'when the request says so: %s',
    async (text) => {
      const { run, maps } = planner({ script: fuelTrip() });
      const plan = expectKind(await run({ text }), 'plan');
      expect(asked(maps)).not.toContain(false);
      expect(plan.constraintSummary).toContainEqual(LINE);
      expect(plan.notes.join(' ')).not.toContain('Not checked');
      expect(plan.canRemember).toEqual([TOLLS]);
    },
  );

  it('a request that says so is not said to come from the preferences', async () => {
    const { run } = planner({ script: fuelTrip(), preferences: [TOLLS] });
    const plan = expectKind(await run({ text: `${TEXT}, avoid tolls` }), 'plan');
    expect(plan.constraintSummary).toContainEqual(LINE);
    expect(plan.canRemember).toBeUndefined();
  });

  it.each([`${TEXT}, tolls are fine`, `${TEXT}, I don't mind tolls`, `${TEXT}, don't avoid tolls`])(
    'the request wins over the saved one: %s',
    async (text) => {
      const { run, maps } = planner({ script: fuelTrip(), preferences: [TOLLS] });
      const plan = expectKind(await run({ text }), 'plan');
      expect(asked(maps)).not.toContain(true);
      expect(plan.constraintSummary.some(({ kind }) => kind === 'avoid_tolls')).toBe(false);
      expect(plan.notes).toContain(
        'You mentioned tolls, so your saved preference to avoid them was not used.',
      );
    },
  );

  it('without it for one trip, with one tap', async () => {
    const { run, maps } = planner({ script: fuelTrip(), preferences: [TOLLS] });
    const plan = expectKind(await run({ withoutPreferences: ['avoid_tolls'] }), 'plan');
    expect(asked(maps)).not.toContain(true);
    expect(plan.notes).toContain(
      'Not used for this trip, as you asked: your saved preference to avoid tolls.',
    );
  });

  it('that does not fit says that avoiding tolls can take longer', async () => {
    const { run } = planner({ script: fuelTrip('08:35'), preferences: [TOLLS] });
    const none = expectKind(await run({ text: `${TEXT} by 8:35` }), 'no_feasible_plan');
    expect(none.constraintSummary).toContainEqual({
      ...LINE,
      preference: 'avoid_tolls',
      note: 'Google was asked to avoid toll roads where reasonable, which can take longer.',
    });
    expect(none.blockedBy).toBeUndefined();
  });

  it('the model hears nothing of it', async () => {
    const one = planner({ script: fuelTrip() });
    const other = planner({ script: fuelTrip(), preferences: [TOLLS] });
    await one.run();
    await other.run();
    expect(JSON.stringify(other.model.requests)).not.toMatch(/toll/i);
  });
});

describe('the trip', () => {
  beforeEach(resetDb);

  it('keeps asking at the start and on a new route, also when the preference is gone', async () => {
    const [clock, maps] = [fakeClock(), new FakeMapsAdapter()];
    const app = buildApp({ clock, maps, model: new FakeModelAdapter(fuelTrip()) });
    const session = await newSession(app);
    const saved = await session.post('/preferences', { key: 'avoid_tolls', value: true });
    expect(saved.status).toBe(201);
    const res = await session.post('/ai/plan-turn', { text: TEXT, origin: GPS });
    const { proposalId, planDigest } = expectKind(PlanTurnResponse.parse(res.body), 'plan');
    await session.delete(`/preferences/${(saved.body as { id: string }).id}`);
    const confirmed = await session
      .post(`/proposals/${proposalId}/confirm`, { planDigest })
      .set('Idempotency-Key', randomUUID());
    expect(confirmed.status).toBe(201);
    const [trip] = await ownerDb.trip.findMany();
    expect(trip?.avoidTolls).toBe(true);

    maps.calls.length = 0;
    const driver = new Driver(session, trip?.id ?? '', clock);
    expect((await driver.start()).status).toBe(200);
    await leaveRoute(driver);
    await driver.view();
    expect(asked(maps).length).toBeGreaterThan(1);
    expect(asked(maps)).not.toContain(false);
  });

  it('there is no "always required" for it, because nobody can keep that', async () => {
    const session = await newSession(buildApp());
    const body = { key: 'avoid_tolls', value: true };
    for (const wrong of [{ strength: 'must' }, { value: false }, { value: 'yes' }]) {
      const res = await session.post('/preferences', { ...body, ...wrong });
      expect(outcome(res)).toBe('400 validation_error');
    }
  });
});
