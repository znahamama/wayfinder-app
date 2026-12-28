// [CP4 F05] Which positions of the user stay in memory, and when they go.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { RefStore } from '../src/refs/refStore.js';
import { TEXT, expectKind, fuelTrip } from './aiHelpers.js';
import { GPS, fakeClock, findRef, newSession, previewTo, resetDb } from './helpers.js';
import { Driver, FUEL, START, between, setup, startedTrip } from './navigationHelpers.js';
import { appWithStores } from './storeHelpers.js';
import { confirm, saveTrip } from './tripHelpers.js';

beforeEach(resetDb);

const HOUR = 60 * 60_000;

describe('[CP4 F05] the start of a route', () => {
  it('is forgotten once the user has joined the route', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const [sessionId = ''] = driver.session.cookie.replace('wf_sid=', '').split('.');
    const route = () => env.live.get(driver.id, sessionId)?.route;
    expect(route()?.from).toMatchObject(START);
    await driver.drive(between(START, FUEL, 0.3));
    expect(route()).toBeDefined();
    expect(route()?.from).toBeNull();
  });

  it.each<[string, (d: Driver) => Promise<unknown>]>([
    ['by GPS', (d) => d.drive(FUEL)],
    ['by hand', (d) => d.arrive(0)],
  ])('is forgotten with an arrival %s', async (_, arrive) => {
    const env = setup();
    const driver = await startedTrip(env);
    const [sessionId = ''] = driver.session.cookie.replace('wf_sid=', '').split('.');
    const route = () => env.live.get(driver.id, sessionId)?.route;
    expect(route()?.from).toMatchObject(START);
    await arrive(driver);
    expect((await driver.view()).arrived).toBe(true);
    expect(route()).toBeDefined();
    expect(route()?.from).toBeNull();
  });

  it('is not kept for a lost route that comes back at a stop', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const [sessionId = ''] = driver.session.cookie.replace('wf_sid=', '').split('.');
    await driver.arrive(0);
    const entry = env.live.get(driver.id, sessionId);
    if (!entry) throw new Error('not live');
    entry.route = null;
    await driver.drive(FUEL);
    expect((await driver.view()).routeRevision).toBe(2);
    expect(env.live.get(driver.id, sessionId)?.route).toMatchObject({ revision: 2, from: null });
  });
});

describe('[CP4 F05] a plan made from the position of the user', () => {
  /** An AI plan from GPS, confirmed. Beside it a route from a place, which holds no position. */
  async function planned() {
    const [clock, maps] = [fakeClock(), new FakeMapsAdapter()];
    const env = appWithStores({ clock, maps, model: new FakeModelAdapter(fuelTrip()) });
    const session = await newSession(env.app);
    const turn = await session.post('/ai/plan-turn', { text: TEXT, origin: GPS });
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    const saved = await confirm(session, plan);
    const { tripId } = saved.body as { tripId: string };
    await previewTo(session, 'mall'); // by hand, from GPS
    const [from, to] = [await findRef(session, 'iceberg'), await findRef(session, 'mall')];
    const origin = { kind: 'place', ref: from };
    await session.post('/routes/preview', { origin, stops: [to] });
    const kinds = () => {
      const all = env.held('refs') as { kind: string }[];
      const count = (kind: string) => all.filter((entry) => entry.kind === kind).length;
      return { places: count('place'), routes: count('route'), solves: env.held('solves').length };
    };
    return { ...env, clock, session, driver: new Driver(session, tripId, clock), kinds };
  }

  it.each<[string, boolean, (d: Driver) => PromiseLike<{ status: number }>]>([
    ['is completed', true, (d) => d.complete()],
    ['is cancelled', true, (d) => d.cancel()],
    ['is deleted', true, (d) => d.session.delete(`/trips/${d.id}`)],
    ['is deleted before it was started', false, (d) => d.session.delete(`/trips/${d.id}`)],
    ['goes with the whole history', true, (d) => d.session.delete('/trips')],
    [
      'ends by itself',
      true,
      (d) => {
        d.clock.advance(2 * HOUR);
        return d.session.get('/trips');
      },
    ],
  ])('is gone when the trip %s, and the places stay', async (_, isStarted, end) => {
    const { driver, kinds, held } = await planned();
    if (isStarted) expect((await driver.start()).status).toBe(200);
    const before = kinds();
    expect(before.solves).toBe(1);
    expect(before.routes).toBeGreaterThan(2);
    expect((await end(driver)).status).toBeLessThan(300);
    // Only the route that begins at a place is left.
    expect(kinds()).toEqual({ places: before.places, routes: 1, solves: 0 });
    expect(JSON.stringify([held('refs'), held('solves')])).not.toContain(String(GPS.lat));
  });

  it.each(['complete', 'cancel'] as const)(
    '[R05] made after the trip ended stays when the old "%s" is sent again',
    async (how) => {
      const { driver, kinds, session } = await planned();
      await driver.start();
      const key = randomUUID();
      const first = await driver[how](key);
      expect(first.status).toBe(200);
      expect(kinds().routes).toBe(1); // this one did end the trip
      await previewTo(session, 'mall');
      const { routes } = kinds();
      expect(routes).toBeGreaterThan(1);
      // The stored answer, and a new request for a trip that has ended this way already.
      for (const again of [key, randomUUID()]) {
        const repeated = await driver[how](again);
        expect(repeated.status).toBe(200);
        expect(repeated.body).toEqual(first.body);
        expect(kinds().routes).toBe(routes);
      }
    },
  );

  it('stays for a request that ended nothing, and for other sessions', async () => {
    const { app, driver, kinds, session } = await planned();
    const before = kinds();
    expect((await driver.cancel()).status).toBe(409);
    const other = await newSession(app);
    const theirs = await saveTrip(other, 'mall');
    const now = kinds();
    expect((await other.delete(`/trips/${theirs}`)).status).toBe(204);
    expect(kinds()).toMatchObject({ solves: before.solves, routes: now.routes - 1 });
    expect((await session.delete(`/trips/${theirs}`)).status).toBe(404);
    expect(kinds().solves).toBe(before.solves);
  });
});

it('[CP4 F05] a ref store forgets only the routes from a position', () => {
  const refs = new RefStore();
  const route = {
    distanceMeters: 1,
    durationSeconds: 1,
    legs: [],
    encodedPolyline: 'x',
    source: 'google_routes_traffic_aware' as const,
  };
  const trip = { originLabel: 'Start', stops: [], etaIso: '' };
  const [gps, place] = [true, false].map((fromGps) => refs.issueRoute(route, 'a', trip, fromGps));
  const theirs = refs.issueRoute(route, 'b', trip, true);
  refs.forgetGpsRoutes('a');
  expect(() => refs.resolveRoute(gps ?? '', 'a')).toThrow();
  expect(refs.resolveRoute(place ?? '', 'a')).toEqual(route);
  expect(refs.resolveRoute(theirs, 'b')).toEqual(route);
});
