// The direction of travel: worked out from two samples, sent with a reroute and with nothing else,
// and gone when the position is gone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { headingDegrees } from '../src/maps/geo.js';
import { GoogleMapsAdapter } from '../src/maps/google.js';
import type { ComputeRouteArgs, LatLng, Route } from '../src/maps/types.js';
import { GPS, memoryStream, newSession, ownerDb, resetDb, sessionOn } from './helpers.js';
import {
  Driver,
  FUEL,
  START,
  between,
  leaveRoute,
  routeCalls,
  savedTrip,
  setup,
  startedTrip,
  type Setup,
} from './navigationHelpers.js';
import { outcome } from './tripHelpers.js';

beforeEach(resetDb);

/** This many metres to the north and to the east. */
const moved = (from: LatLng, north: number, east: number): LatLng => ({
  lat: from.lat + north / 111_195,
  lng: from.lng + east / 111_195 / Math.cos((from.lat * Math.PI) / 180),
});
/** 150 m beside the road, so that three samples here bring a reroute. */
const AWAY = between(START, FUEL, 0.4, 150);
/** The only entry in memory. */
async function held(env: Setup, driver: Driver) {
  const { id } = driver;
  const session = await ownerDb.session.findFirstOrThrow();
  return env.live.get(id, session.id);
}
const origins = (env: Setup) => routeCalls(env.maps).map(({ origin }) => origin);

describe('the direction between two positions', () => {
  it.each([
    [30, 30, 45],
    [-30, 30, 135],
    [-30, -30, 225],
    [30, -30, 315],
    [30, 0, 0],
    [0, 30, 90],
    [-30, 0, 180],
    [0, -30, 270],
  ])('%s m north and %s m east is %s degrees', (north, east, degrees) => {
    expect(headingDegrees(START, moved(START, north, east))).toBe(degrees);
  });

  it('goes from 359 to 0 across north, never to 360', () => {
    const at = (degrees: number) => {
      const angle = (degrees * Math.PI) / 180;
      return headingDegrees(START, moved(START, 1000 * Math.cos(angle), 1000 * Math.sin(angle)));
    };
    expect([358.8, 359.3, 359.7, 0.2, 0.8].map(at)).toEqual([359, 359, 0, 0, 1]);
    expect(Object.is(at(359.7), 0)).toBe(true); // not -0
  });
});

describe('the direction in memory', () => {
  it('follows the last two samples, across north too', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    expect((await held(env, driver))?.heading).toBeNull(); // one position has no direction
    let at = START;
    for (const [north, east, degrees] of [
      [30, 1, 2],
      [30, -1, 358],
      [0, 30, 90],
      [-30, 0, 180],
      [0, -30, 270],
    ] as const) {
      at = moved(at, north, east);
      await driver.drive(at);
      expect((await held(env, driver))?.heading).toBe(degrees);
    }
  });

  it('stays while the car stands still or moves less than 10 m', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const at = moved(START, 0, 30);
    await driver.drive(at);
    await driver.drive(at);
    await driver.drive(moved(at, 9, 0));
    expect((await held(env, driver))?.heading).toBe(90);
    await driver.drive(moved(at, 20, 0));
    expect((await held(env, driver))?.heading).toBe(0);
  });

  it('is not changed by a poor sample, nor by the good one after it', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(START, 0, 30));
    await driver.drive(moved(START, 60, 30), 51);
    expect((await held(env, driver))?.heading).toBe(90);
    await driver.drive(moved(START, 0, 0), 50);
    expect((await held(env, driver))?.heading).toBe(90);
    await driver.drive(moved(START, 30, 0), 50); // 50 m still counts
    expect((await held(env, driver))?.heading).toBe(0);
  });

  it('is not changed by a late or a repeated sample', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(START, 0, 30));
    await driver.post(moved(START, 60, 30)); // the same number again
    env.clock.advance(-10_000);
    await driver.drive(moved(START, 90, 30)); // measured 7 s before the last one
    env.clock.advance(20_000);
    expect(await held(env, driver)).toMatchObject({ heading: 90, position: moved(START, 0, 30) });
    await driver.drive(moved(START, 0, 60));
    expect((await held(env, driver))?.heading).toBe(90);
  });

  it('is cleared by a device clock that was changed, and starts again', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(START, 0, 30));
    env.clock.advance(-60 * 60_000);
    for (const north of [30, 60]) await driver.drive(moved(START, north, 30));
    expect((await held(env, driver))?.heading).toBe(90); // not believed yet
    await driver.drive(moved(START, 90, 30));
    expect((await held(env, driver))?.heading).toBeNull();
    await driver.drive(moved(START, 120, 30));
    expect((await held(env, driver))?.heading).toBe(0);
  });

  it.each(['gps', 'user'])('is cleared by an arrival (%s) and by Continue', async (by) => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(FUEL, 0, -80));
    await driver.drive(moved(FUEL, 0, -50));
    expect((await held(env, driver))?.heading).toBe(90);
    if (by === 'gps') await driver.drive(FUEL);
    else await driver.arrive(0);
    expect((await held(env, driver))?.heading).toBeNull();
    await driver.drive(moved(FUEL, 30, 0)); // looking for a pump is no direction either
    expect((await held(env, driver))?.heading).toBeNull();
    await driver.next(0);
    expect((await held(env, driver))?.heading).toBeNull();
  });

  it('goes when the position goes', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(START, 0, 30));
    env.clock.advance(31 * 60_000);
    expect(await held(env, driver)).toBeUndefined();
    await driver.cancel();
    expect(env.live.size).toBe(0);
  });
});

/** Google with no route for a car that must not turn around. */
class DeadEnd extends FakeMapsAdapter {
  between: () => Promise<unknown> = () => Promise.resolve();
  override async computeRoute(args: ComputeRouteArgs, signal?: AbortSignal): Promise<Route | null> {
    const route = await super.computeRoute(args, signal);
    if (!('heading' in args.origin)) return route;
    await this.between();
    return null;
  }
}

describe('the direction in a request', () => {
  it('is sent with a reroute, and with neither the start nor Continue', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    env.maps.calls.length = 0;
    await driver.start();
    await driver.drive(moved(AWAY, 0, -60));
    await driver.drive(moved(AWAY, 0, -30));
    await driver.drive(AWAY);
    expect(await driver.view()).toMatchObject({ notice: 'rerouted' });
    await driver.drive(FUEL);
    await driver.next(0);
    expect(origins(env)).toEqual([
      { location: START },
      { location: AWAY, heading: 90 },
      { location: FUEL },
    ]);
  });

  it('is left out of a reroute while it is not known', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(START); // on the way
    await driver.drive(between(START, FUEL, 0.2), 51); // moves the position, without a direction
    for (let i = 0; i < 3; i++) await driver.drive(AWAY);
    expect(await driver.view()).toMatchObject({ notice: 'rerouted' });
    expect(origins(env)).toEqual([{ location: AWAY }]);
  });

  it('is left out when a lost route is computed again', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(START, 0, 30));
    driver.session = sessionOn(env.restarted().app, driver.session.cookie);
    await driver.drive(moved(START, 0, 60));
    expect(await driver.view()).toMatchObject({ notice: 'refreshed' });
    expect(origins(env)).toEqual([{ location: moved(START, 0, 60) }]);
  });

  it('is left out of planning, previews and the matrix', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(moved(START, 0, 30));
    const session = driver.session;
    const found = await session.post('/places/search', { query: 'mall', near: GPS });
    const ref = JSON.stringify(found.body).match(/"ref":"([^"]+)"/)?.[1];
    expect(ref).toBeDefined();
    const preview = await session.post('/routes/preview', { origin: GPS, stops: [ref] });
    expect(preview.status).toBe(200);
    await (await newSession(env.app)).get('/me');
    expect(env.maps.calls.some(({ method }) => method === 'computeRoute')).toBe(true);
    expect(JSON.stringify(env.maps.calls)).not.toContain('heading');
  });

  it('is dropped for one more try when Google finds no route with it', async () => {
    const maps = new DeadEnd();
    const env = setup({ maps });
    const driver = await startedTrip(env);
    await leaveRoute(driver);
    expect(await driver.view()).toMatchObject({ notice: 'rerouted', routeRevision: 2 });
    const [first, second, ...more] = routeCalls(maps);
    expect(more).toEqual([]);
    expect(first?.origin).toHaveProperty('heading');
    const { location } = first?.origin as { location: LatLng };
    expect(second).toEqual({ ...first, origin: { location } });
    const trip = await ownerDb.trip.findUniqueOrThrow({ where: { id: driver.id } });
    expect(trip.rerouteCount).toBe(1); // one reroute, two questions
  });

  it('is asked about twice at most, and never again after a provider error', async () => {
    for (const [breakMaps, calls] of [
      [(maps: FakeMapsAdapter) => (maps.routable = false), 2],
      [(maps: FakeMapsAdapter) => maps.failNext(1), 1],
    ] as const) {
      const env = setup();
      const driver = await startedTrip(env);
      breakMaps(env.maps);
      await leaveRoute(driver);
      expect(await driver.view()).toMatchObject({ notice: 'reroute_failed', routeRevision: 1 });
      expect(routeCalls(env.maps)).toHaveLength(calls);
      await driver.cancel();
    }
  });

  it('brings no second try once the trip has ended', async () => {
    const maps = new DeadEnd();
    const env = setup({ maps });
    const driver = await startedTrip(env);
    maps.between = () => driver.cancel();
    await leaveRoute(driver);
    await vi.waitFor(() => expect(env.live.size).toBe(0));
    await new Promise((done) => setTimeout(done, 200));
    expect(routeCalls(maps)).toHaveLength(1);
    expect(outcome(await driver.send(START))).toBe('409 trip_not_active');
  });
});

describe('the request to Google', () => {
  afterEach(() => vi.unstubAllGlobals());
  const to = { intermediates: [{ placeId: 'stop' }], destination: { placeId: 'end' } };
  const position = { lat: 47.512345, lng: -52.7 };
  const latLng = { latitude: 47.512345, longitude: -52.7 };
  const rest = {
    intermediates: [{ placeId: 'stop' }],
    destination: { placeId: 'end' },
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
  };

  it.each([
    ['with a direction', { heading: 127 }, { latLng, heading: 127 }],
    ['with a direction due north', { heading: 0 }, { latLng, heading: 0 }],
    ['without one', {}, { latLng }],
  ])('%s', async (_, extra, location) => {
    const stub = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({})));
    vi.stubGlobal('fetch', stub);
    const { stream, output } = memoryStream();
    const google = new GoogleMapsAdapter({
      apiKey: 'test-key',
      logger: createLogger('trace', stream),
    });
    await google.computeRoute({ origin: { location: position, ...extra }, ...to });
    expect(stub).toHaveBeenCalledTimes(1);
    const body: unknown = JSON.parse(stub.mock.calls[0]?.[1]?.body as string);
    expect(body).toEqual({ origin: { location }, ...rest });
    expect(output()).toContain('routes.computeRoutes');
    // Without the numbers of the logger itself: a time stamp can hold these digits by chance.
    const own = (text: string) =>
      text.replace(/"(?:time|responseTime|latencyMs|pid)":\d+(?:\.\d+)?/g, '');
    expect(own(output())).not.toMatch(/heading|127/);
    expect(own(`${output()}{"msg":"turned to 127"}`)).toMatch(/127/);
    expect(own(`${output()}{"time":1798021270127,"latencyMs":127}`)).not.toMatch(/127/);
  });
});
