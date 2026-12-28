import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { headingDegrees } from '../src/maps/geo.js';
import { expectKind, fuelTrip } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  sessionOn,
  testConfig,
  untimed,
} from './helpers.js';
import {
  Driver,
  FUEL,
  MALL,
  START,
  between,
  leaveRoute,
  routeCalls,
  savedTrip,
  setup,
  startedTrip,
} from './navigationHelpers.js';
import { confirm, outcome, saveTrip, userIdOf } from './tripHelpers.js';

const row = (id: string) => ownerDb.trip.findUniqueOrThrow({ where: { id } });
const MINUTE = 60_000;

beforeEach(resetDb);

describe('a whole journey', () => {
  it('start, on route, arrive, Continue, finish', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    env.maps.calls.length = 0;
    const started = await driver.start();
    expect(started.body).toEqual({ tripId: driver.id, status: 'active', revision: 2 });
    // From here, not from the origin that was planned, over the same stops in the same order.
    expect(routeCalls(env.maps)).toEqual([
      {
        origin: { location: START },
        intermediates: [{ placeId: 'ChIJfake_fuel1' }],
        destination: { placeId: 'ChIJfake_mall' },
      },
    ]);
    const first = await driver.view();
    expect(first).toMatchObject({
      status: 'active',
      routeRevision: 1,
      nextStop: { seq: 0, kind: 'stop', label: 'iceberg', name: 'Iceberg Fuels' },
      stopsLeft: 2,
      arrived: false,
      offRoute: false,
      waitingForLocation: false,
    });
    expect(first.route?.stops).toHaveLength(2);

    const onWay = await driver.drive(between(START, FUEL, 0.5));
    expect(onWay).toMatchObject({ offRoute: false, arrived: false, lastSeq: 1 });
    expect(onWay.route).toBeUndefined(); // the client has it already
    // Half of the first leg is driven, in 3 seconds of this test.
    expect(onWay.eta?.drivingMinutes).toBeLessThan(first.eta?.drivingMinutes ?? 0);

    expect(await driver.drive(FUEL)).toMatchObject({ arrived: true, nextStop: { seq: 0 } });
    const onward = driver.read(await driver.next(0));
    expect(onward).toMatchObject({
      arrived: false,
      stopsLeft: 1,
      routeRevision: 2,
      nextStop: { seq: 1, kind: 'destination', name: 'Puffin Plaza Mall' },
    });
    expect(onward.eta?.stopMinutes).toBe(0);
    expect(routeCalls(env.maps)[1]).toMatchObject({
      origin: { location: FUEL },
      intermediates: [],
    });

    expect(await driver.drive(MALL)).toMatchObject({ arrived: true, nextStop: { seq: 1 } });
    const done = await driver.complete();
    expect(done.body).toMatchObject({ status: 'completed' });
    expect(routeCalls(env.maps)).toHaveLength(2);
    const list = await driver.session.get('/trips');
    expect((list.body as { trips: object[] }).trips).toMatchObject([{ status: 'completed' }]);
    expect((await ownerDb.stop.findMany()).map((s) => s.arrivedBy)).toEqual(['gps', 'gps']);
  });

  it('a wrong turn is rerouted after exactly the 3rd sample, to the same stops', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(between(START, FUEL, 0.2));
    for (const part of [0.3, 0.35]) {
      const view = await driver.drive(between(START, FUEL, part, 150));
      expect(view).toMatchObject({ offRoute: false, rerouting: false, routeRevision: 1 });
      expect(routeCalls(env.maps)).toHaveLength(0);
    }
    const third = between(START, FUEL, 0.4, 150);
    const answer = await driver.drive(third);
    expect(answer).toMatchObject({ offRoute: true, rerouting: true, routeRevision: 1 });
    const after = await driver.view();
    expect(after).toMatchObject({
      routeRevision: 2,
      offRoute: false,
      rerouting: false,
      notice: 'rerouted',
      route: { revision: 2 },
      nextStop: { seq: 0 },
    });
    expect(routeCalls(env.maps)).toEqual([
      {
        origin: {
          location: third,
          heading: headingDegrees(between(START, FUEL, 0.35, 150), third),
        },
        intermediates: [{ placeId: 'ChIJfake_fuel1' }],
        destination: { placeId: 'ChIJfake_mall' },
      },
    ]);
    expect(await row(driver.id)).toMatchObject({ rerouteCount: 1, offRouteCount: 0 });
    await driver.drive(FUEL);
    expect((await driver.next(0)).status).toBe(200);
    await driver.drive(MALL);
    expect((await driver.complete()).status).toBe(200);
  });
});

describe('transitions', () => {
  it('refuses what the state does not allow', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    expect(outcome(await driver.complete())).toBe('409 invalid_transition');
    expect(outcome(await driver.cancel())).toBe('409 invalid_transition');
    expect(outcome(await driver.post(START))).toBe('409 trip_not_active');
    expect(outcome(await driver.arrive(0))).toBe('409 trip_not_active');
    await driver.start();
    expect(outcome(await driver.start())).toBe('409 invalid_transition');
    expect(outcome(await driver.next(0))).toBe('409 stop_not_arrived');
    expect(outcome(await driver.next(1))).toBe('409 stop_not_next');
    await driver.complete();
    expect(outcome(await driver.cancel())).toBe('409 invalid_transition');
    expect(outcome(await driver.start())).toBe('409 invalid_transition');
    expect(outcome(await driver.send(START))).toBe('409 trip_not_active');
  });

  it('cannot Continue past the destination', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(FUEL);
    await driver.next(0);
    await driver.drive(MALL);
    expect(outcome(await driver.next(1))).toBe('409 invalid_transition');
  });

  it('hides the trips of another session on every call', async () => {
    const env = setup();
    const owner = await startedTrip(env);
    const other = new Driver(await newSession(env.app), owner.id, env.clock);
    other.seq = 5;
    const answers = [
      await other.start(),
      await other.post(START),
      await other.arrive(0),
      await other.next(0),
      await other.complete(),
      await other.cancel(),
      await other.session.get(`/trips/${owner.id}/navigation`),
      await owner.session.get(`/trips/${randomUUID()}/navigation`),
      await owner.session.get('/trips/nonsense/navigation'),
    ];
    expect(answers.map(outcome)).toEqual(Array(9).fill('404 trip_not_found'));
    expect(JSON.stringify(answers.map((a) => a.body as object))).not.toContain(String(START.lat));
    expect(await row(owner.id)).toMatchObject({ status: 'active', lastSeq: 0 });
    expect(env.maps.calls).toHaveLength(0);
  });

  it('allows one active trip, and names the one in the way', async () => {
    const env = setup();
    const first = await startedTrip(env);
    const second = new Driver(
      first.session,
      await saveTrip(first.session, 'foghorn', 'mall'),
      env.clock,
    );
    env.maps.calls.length = 0;
    const refused = await second.start();
    expect(outcome(refused)).toBe('409 another_trip_active');
    expect(refused.body).toMatchObject({ error: { tripId: first.id } });
    expect(env.maps.calls).toHaveLength(0);
    await first.cancel();
    expect((await second.start()).status).toBe(200);
  });

  it('lets one of two trips win when both are started at once', async () => {
    const env = setup();
    const session = await newSession(env.app);
    const drivers: Driver[] = [];
    for (const stop of ['iceberg', 'foghorn']) {
      drivers.push(new Driver(session, await saveTrip(session, stop, 'mall'), env.clock));
    }
    const results = await Promise.all(drivers.map((d) => d.start()));
    expect(results.map(outcome).sort()).toEqual(['200', '409 another_trip_active']);
    expect(await ownerDb.trip.count({ where: { status: 'active' } })).toBe(1);
    expect(env.live.size).toBe(1);
  });

  it('replays start, complete and cancel under the same key', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    env.maps.calls.length = 0;
    const key = randomUUID();
    const [a, b] = await Promise.all([driver.start(START, key), driver.start(START, key)]);
    expect(b.body).toEqual(a.body);
    expect((await driver.start(START, key)).body).toEqual(a.body);
    expect(routeCalls(env.maps).length).toBeLessThanOrEqual(2); // the two at the same time
    expect(outcome(await driver.complete(key))).toBe('422 idempotency_key_reused');
    expect((await row(driver.id)).revision).toBe(2);

    const cancelKey = randomUUID();
    const cancelled = await driver.cancel(cancelKey);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', revision: 3 });
    expect((await driver.cancel(cancelKey)).body).toEqual(cancelled.body);
    expect((await driver.cancel()).body).toEqual(cancelled.body); // also under a new key
    expect((await row(driver.id)).revision).toBe(3);
  });

  it('needs a key, and a valid sample', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    const path = `/trips/${driver.id}`;
    const bare = await driver.session.post(`${path}/start`, driver.body(START));
    expect(outcome(bare)).toBe('400 validation_error');
    expect(outcome(await driver.start({ lat: 91, lng: 0 }))).toBe('400 validation_error');
    await driver.start();
    const good = { ...driver.body(START), seq: 1, routeRevision: 1 };
    for (const bad of [
      { lng: 181 },
      { seq: -1 },
      { seq: 1.5 },
      { accuracyM: -1 },
      { recordedAt: 'yesterday' },
      { extra: true },
    ]) {
      const res = await driver.session.post(`${path}/location`, { ...good, ...bad });
      expect(outcome(res)).toBe('400 validation_error');
    }
    const stopId = randomUUID();
    for (const [stop, body] of [
      ['x', { stopId }],
      ['0', {}],
      ['0', { stopId: 'x' }],
      ['0', { stopId, extra: true }],
    ] as const) {
      const res = await driver.session.post(`${path}/stops/${stop}/arrive`, body);
      expect(outcome(res)).toBe('400 validation_error');
    }
  });

  it('stays confirmed when the first route fails, and the same key works afterwards', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    const key = randomUUID();
    env.maps.failNext(1);
    const failed = await driver.start(START, key);
    expect(outcome(failed)).toBe('502 provider_unavailable');
    expect(failed.body).toMatchObject({ error: { retryable: true } });
    expect(await row(driver.id)).toMatchObject({ status: 'confirmed', routeRevision: 0 });
    expect(env.live.size).toBe(0);
    expect((await driver.start(START, key)).status).toBe(200);
  });
});

describe('samples', () => {
  it('two away from the route and one back on it cause no reroute', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    for (const offset of [150, 150, 0, 150, 150, 0]) {
      const view = await driver.drive(between(START, FUEL, 0.4, offset));
      expect(view.offRoute).toBe(false);
    }
    expect(routeCalls(env.maps)).toHaveLength(0);
  });

  it('counts at more than 50 m, not at less', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(between(START, FUEL, 0.1)); // on the route: only the route counts now
    for (let i = 0; i < 4; i++) await driver.drive(between(START, FUEL, 0.5, 48));
    expect((await row(driver.id)).offRouteCount).toBe(0);
    await driver.drive(between(START, FUEL, 0.5, 52));
    expect((await row(driver.id)).offRouteCount).toBe(1);
  });

  it('poor accuracy moves the position and decides nothing', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    for (let i = 0; i < 5; i++) {
      const at = between(START, FUEL, 0.4, 150);
      const view = await driver.drive(at, 51);
      expect(view.position).toEqual({ ...at, accuracyM: 51 });
    }
    expect((await driver.drive(FUEL, 80)).arrived).toBe(false);
    expect(await row(driver.id)).toMatchObject({ offRouteCount: 0, rerouteCount: 0, lastSeq: 6 });
    // It does not reset the count either.
    await driver.drive(between(START, FUEL, 0.4, 150));
    await driver.drive(START, 200);
    expect((await row(driver.id)).offRouteCount).toBe(1);
    expect((await driver.drive(FUEL, 50)).arrived).toBe(true); // 50 m still counts
  });

  it('a repeated or older sample changes nothing', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    driver.seq = 9;
    const at = between(START, FUEL, 0.2);
    await driver.drive(at);
    const before = await row(driver.id);
    for (const seq of [10, 9, 0]) {
      driver.seq = seq;
      const res = await driver.post(FUEL);
      expect(res.status).toBe(200);
      expect(driver.read(res)).toMatchObject({ lastSeq: 10, arrived: false, position: at });
    }
    expect(await row(driver.id)).toEqual(before);
  });

  it('judges a sample sent for an old route against the current one', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await leaveRoute(driver);
    await driver.view();
    const turn = between(START, FUEL, 0.4, 150);
    driver.revision = 1;
    const view = await driver.drive(between(turn, FUEL, 0.5));
    expect(view).toMatchObject({ offRoute: false, route: { revision: 2 } });
    expect((await row(driver.id)).offRouteCount).toBe(0);
  });

  it('limits the samples of one trip, and leaves other trips alone', async () => {
    const env = setup({ config: testConfig({ LOCATION_RATE_LIMIT_PER_MIN: '3' }) });
    const [a, b] = [await startedTrip(env), await startedTrip(env)];
    for (let i = 0; i < 3; i++) expect((await a.send(START)).status).toBe(200);
    expect(outcome(await a.send(START))).toBe('429 rate_limited');
    expect((await b.send(START)).status).toBe(200);
    expect((await row(a.id)).lastSeq).toBe(3);
  });

  it('takes 30 samples a minute by default', () => {
    expect(testConfig().LOCATION_RATE_LIMIT_PER_MIN).toBe(30);
  });
});

/** Google snaps the start of a route to a road, which may be far from the user. */
class RoadMaps extends FakeMapsAdapter {
  snapM = 0;
  override async computeRoute(...[args, signal]: Parameters<FakeMapsAdapter['computeRoute']>) {
    if (!this.snapM || !('location' in args.origin)) return super.computeRoute(args, signal);
    const { lat, lng } = args.origin.location;
    const location = { lat: lat + this.snapM / 111_195, lng };
    return super.computeRoute({ ...args, origin: { location } }, signal);
  }
}

describe('the way to the first point of a route', () => {
  it('counts as route until the user has been on the route itself', async () => {
    const maps = new RoadMaps();
    maps.snapM = 200;
    const env = setup({ maps });
    const driver = await startedTrip(env);
    const road = { lat: START.lat + 200 / 111_195, lng: START.lng };
    for (let i = 0; i < 4; i++) await driver.drive(START);
    await driver.drive(between(START, road, 0.5));
    expect(await row(driver.id)).toMatchObject({ offRouteCount: 0, rerouteCount: 0 });
    await driver.drive(road); // on the route from now on
    await driver.drive(START);
    await driver.drive(START);
    expect((await driver.drive(START)).offRoute).toBe(true);
    // The new route starts here, so the same holds again for its own starting position.
    expect(await driver.view()).toMatchObject({ routeRevision: 2 });
    env.clock.advance(31_000);
    for (let i = 0; i < 3; i++) await driver.drive(START);
    expect(await row(driver.id)).toMatchObject({ offRouteCount: 0, rerouteCount: 1 });
  });
});

describe('rerouting', () => {
  it('keeps the route when Google fails, says so, and tries again after 30 s', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const before = (await driver.view()).route;
    env.maps.failNext(1);
    await leaveRoute(driver);
    const failed = await driver.view();
    expect(failed).toMatchObject({ notice: 'reroute_failed', offRoute: true, rerouting: false });
    expect(failed.route).toEqual(before);
    const away = between(START, FUEL, 0.45, 150);
    await driver.drive(away); // 3 s later
    expect(routeCalls(env.maps)).toHaveLength(1);
    env.clock.advance(30_000);
    await driver.drive(away);
    expect(await driver.view()).toMatchObject({ notice: 'rerouted', routeRevision: 2 });
    expect((await row(driver.id)).rerouteCount).toBe(2); // the failed one counts
  });

  it('drops the failure text once the user is back on the route', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.maps.failNext(1);
    await leaveRoute(driver);
    await driver.view();
    expect(await driver.drive(between(START, FUEL, 0.5))).toMatchObject({
      notice: null,
      offRoute: false,
    });
  });

  it('waits 30 s between reroutes', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await leaveRoute(driver);
    await driver.view();
    const far = between(START, FUEL, 0.4, 600);
    let view = await driver.drive(far);
    for (let i = 0; i < 3; i++) view = await driver.drive(far);
    expect(view).toMatchObject({ offRoute: true, rerouting: false, reroutingPaused: false });
    expect(routeCalls(env.maps)).toHaveLength(1);
    env.clock.advance(20_000);
    expect((await driver.drive(far)).rerouting).toBe(true);
    expect((await driver.view()).routeRevision).toBe(3);
  });

  it('stops after 10 and keeps the last route', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    let offset = 0;
    for (let i = 0; i < 10; i++) {
      env.clock.advance(30_000);
      offset = offset === 800 ? 1600 : 800;
      for (let n = 0; n < 3; n++) await driver.drive(between(START, FUEL, 0.4, offset));
      expect((await driver.view()).routeRevision).toBe(i + 2);
    }
    env.clock.advance(60_000);
    for (let n = 0; n < 3; n++) await driver.drive(between(START, FUEL, 0.4, -900));
    const view = await driver.view();
    expect(view).toMatchObject({ reroutingPaused: true, rerouting: false, routeRevision: 11 });
    expect(view.route?.revision).toBe(11);
    expect(routeCalls(env.maps)).toHaveLength(10);
  });

  it('runs one at a time: samples meanwhile start nothing and count nothing', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.maps.delay(700);
    await leaveRoute(driver);
    env.clock.advance(60_000); // no cooldown to hide behind
    for (let i = 0; i < 4; i++) {
      const at = between(START, FUEL, 0.42, 700);
      const view = await driver.drive(at);
      expect(view).toMatchObject({ rerouting: true, position: at });
    }
    expect(routeCalls(env.maps)).toHaveLength(1);
    expect((await driver.view()).routeRevision).toBe(2);
    expect(await row(driver.id)).toMatchObject({ offRouteCount: 0, rerouteCount: 1 });
    env.maps.delay(0);
    // Counting starts again at 1 with the new route.
    await driver.drive(between(START, FUEL, 0.42, 700));
    expect((await row(driver.id)).offRouteCount).toBe(1);
  });

  it('still notices an arrival while a route is being computed', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.maps.delay(400);
    await leaveRoute(driver);
    expect(await driver.drive(FUEL)).toMatchObject({ arrived: true, rerouting: true });
    expect(await driver.view()).toMatchObject({ arrived: true, rerouting: false });
  });

  it.each([
    ['succeeds', 'gps'],
    ['succeeds', 'user'],
    ['fails', 'gps'],
    ['fails', 'user'],
  ])('[CP4 F08] changes nothing when it %s after an arrival by %s', async (result, by) => {
    const env = setup();
    const driver = await startedTrip(env);
    const before = await driver.view();
    env.maps.delay(400);
    if (result === 'fails') env.maps.failNext(1);
    await leaveRoute(driver);
    const arrived = by === 'gps' ? await driver.drive(FUEL) : driver.read(await driver.arrive(0));
    expect(await driver.view()).toMatchObject({
      arrived: true,
      rerouting: false,
      routeRevision: 1,
      notice: null,
      route: before.route,
      eta: arrived.eta,
    });
    expect(routeCalls(env.maps)).toHaveLength(1);
    env.maps.delay(0);
    expect(driver.read(await driver.next(0))).toMatchObject({ routeRevision: 2, stopsLeft: 1 });
  });

  it('[CP4 F08] a lost route still comes back after an arrival', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    driver.session = sessionOn(env.restarted().app, driver.session.cookie);
    env.maps.delay(400);
    await driver.drive(START);
    await driver.arrive(0);
    expect(await driver.view()).toMatchObject({
      arrived: true,
      notice: 'refreshed',
      routeRevision: 2,
      route: { revision: 2 },
    });
  });

  it('drops a route that comes after the trip was cancelled', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.maps.delay(300);
    await leaveRoute(driver);
    await driver.cancel();
    expect(await driver.view()).toMatchObject({ status: 'cancelled', position: null });
    await new Promise((done) => setTimeout(done, 500));
    expect(await row(driver.id)).toMatchObject({ status: 'cancelled', routeRevision: 1 });
    expect(env.live.size).toBe(0);
  });

  it('the view waits at most 8 s for a route', async () => {
    const env = setup({ maps: new FakeMapsAdapter({ timeoutMs: 60_000 }) });
    const driver = await startedTrip(env);
    env.maps.delay(9_500);
    await leaveRoute(driver);
    const from = performance.now();
    const view = await driver.view();
    const waited = performance.now() - from;
    expect(view).toMatchObject({ rerouting: true, offRoute: true, routeRevision: 1 });
    expect(waited).toBeGreaterThan(7_900);
    expect(waited).toBeLessThan(9_000);
    expect((await driver.view()).routeRevision).toBe(2);
  });
});

describe('arriving', () => {
  it('needs 40 m, and nothing is off route until Continue', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const before = { lat: FUEL.lat + 45 / 111_195, lng: FUEL.lng };
    expect((await driver.drive(before)).arrived).toBe(false);
    const near = { lat: FUEL.lat + 38 / 111_195, lng: FUEL.lng };
    expect((await driver.drive(near)).arrived).toBe(true);
    for (let i = 0; i < 4; i++) await driver.drive(between(START, FUEL, 1, 300));
    expect(await driver.view()).toMatchObject({ arrived: true, offRoute: false });
    expect(routeCalls(env.maps)).toHaveLength(0);
  });

  it('does not take a later stop for the next one', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    expect(await driver.drive(MALL)).toMatchObject({ arrived: false, nextStop: { seq: 0 } });
  });

  it('can be said by hand, which is recorded and changes no stop', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const stops = () => ownerDb.stop.findMany({ orderBy: { seq: 'asc' } });
    const before = await stops();
    expect(outcome(await driver.arrive(1))).toBe('409 stop_not_next');
    expect(outcome(await driver.arrive(7))).toBe('409 stop_not_next');
    expect(driver.read(await driver.arrive(0))).toMatchObject({
      arrived: true,
      nextStop: { seq: 0, name: 'Iceberg Fuels' },
    });
    const [first, ...rest] = before;
    expect(await stops()).toEqual([{ ...first, arrivedBy: 'user' }, ...rest]);
    const once = await row(driver.id);
    expect(driver.read(await driver.arrive(0)).arrived).toBe(true); // again: no change
    await driver.drive(FUEL); // nor does GPS claim it afterwards
    expect(await row(driver.id)).toEqual({
      ...once,
      lastSeq: 1,
      lastSampleAt: new Date(env.clock()),
    });
    expect((await stops())[0]?.arrivedBy).toBe('user');
    expect(await ownerDb.proposal.count()).toBe(1);

    expect(driver.read(await driver.next(0)).nextStop?.seq).toBe(1);
    expect(driver.read(await driver.arrive(0))).toMatchObject({ arrived: false }); // long done
    expect(driver.read(await driver.arrive(1)).arrived).toBe(true);
    expect((await driver.complete()).status).toBe(200);
  });

  it('a repeated Continue completes one stop, and a failed one changes nothing', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(FUEL);
    env.maps.failNext(1);
    expect(outcome(await driver.next(0))).toBe('502 provider_unavailable');
    expect(await driver.view()).toMatchObject({ arrived: true, nextStop: { seq: 0 } });
    const both = await Promise.all([driver.next(0), driver.next(0)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(await row(driver.id)).toMatchObject({ nextStopSeq: 1, routeRevision: 2 });
  });
});

describe('deadline', () => {
  const startBy = async (minutes: number) => {
    const env = setup();
    const driver = await savedTrip(env);
    const deadlineAt = new Date(env.clock() + minutes * MINUTE);
    await ownerDb.trip.update({
      where: { id: driver.id },
      data: { deadlineAt, deadlineLocal: '09:00' },
    });
    const kind = { where: { tripId: driver.id, seq: 0 }, data: { category: 'fuel' as const } };
    await ownerDb.stop.updateMany(kind); // as if it was found as a gas station
    await driver.start();
    return { env, driver, deadlineAt, view: await driver.view() };
  };

  it('is judged with the ETA that is shown, at the start, after a reroute and after Continue', async () => {
    const { env, driver, deadlineAt, view } = await startBy(20);
    const agrees = ({ eta, deadline }: typeof view) => {
      const margin = deadlineAt.getTime() - Date.parse(eta?.arrivalIso ?? '');
      expect(deadline?.marginMinutes).toBe(margin / MINUTE);
      expect(['late', 'deadline_passed'].includes(deadline?.status ?? '')).toBe(margin < 0);
    };
    agrees(view);
    expect(view.deadline).toMatchObject({ status: 'on_time', worseAfterReroute: false });
    expect(view.eta?.stopMinutes).toBe(7); // the gas station, from the fixed table

    env.maps.routeSlowdown = () => 4;
    await leaveRoute(driver);
    const rerouted = await driver.view();
    agrees(rerouted);
    expect(rerouted.deadline).toMatchObject({ status: 'late', worseAfterReroute: true });

    env.maps.routeSlowdown = () => 1;
    await driver.drive(FUEL);
    const onward = driver.read(await driver.next(0));
    agrees(onward);
    expect(onward.deadline).toMatchObject({ status: 'on_time', worseAfterReroute: false });
  });

  it('a reroute that keeps the status is not called worse', async () => {
    const { driver } = await startBy(60);
    await leaveRoute(driver);
    expect((await driver.view()).deadline).toMatchObject({
      status: 'on_time',
      worseAfterReroute: false,
    });
  });

  it('that was never worked out is not checked against today', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    await ownerDb.trip.update({ where: { id: driver.id }, data: { deadlineLocal: '09:00' } });
    await driver.start();
    expect((await driver.view()).deadline).toEqual({
      display: '9:00 AM NT',
      status: 'unresolvable_time',
      marginMinutes: null,
      worseAfterReroute: false,
    });
  });

  it('keeps the moment the plan was checked against', async () => {
    const env = setup();
    const app = buildApp({ clock: env.clock, model: new FakeModelAdapter(fuelTrip('23:59')) });
    const session = await newSession(app);
    const turn = await session.post('/ai/plan-turn', {
      text: 'Take me to Puffin Plaza and get gas by 11:59 pm',
      origin: GPS,
    });
    await confirm(session, expectKind(PlanTurnResponse.parse(turn.body), 'plan'));
    const trip = await ownerDb.trip.findFirstOrThrow();
    expect(trip.deadlineAt?.toISOString()).toBe('2026-12-20T03:29:00.000Z');
  });
});

describe('privacy and recovery', () => {
  const spots = [START, FUEL, MALL, between(START, FUEL, 0.4, 150)];
  const digits = (value: number) => String(value).slice(0, 7);
  /** Of the drive in `leaveRoute`, as a JSON value. Its name is looked for as well. */
  const course = headingDegrees(between(START, FUEL, 0.35, 150), between(START, FUEL, 0.4, 150));
  const direction = new RegExp(
    `heading|bearing|"(?!responseTime|latencyMs)\\w+":${course}[,}\\]]`,
    'i',
  );

  it('has no column for coordinates, polylines or durations in any table', async () => {
    const columns = await ownerDb.$queryRaw<{ t: string; c: string }[]>`
      SELECT table_name AS t, column_name AS c FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'`;
    expect(columns.length).toBeGreaterThan(50);
    const suspicious =
      /(^|_)(lat|lng|lon|latitude|longitude|accuracy|position|location|coord\w*|geo\w*|point|polyline|path|duration\w*|distance\w*|eta|heading|bearing|direction|course)(_|$)/;
    expect(columns.filter(({ c }) => suspicious.test(c))).toEqual([]);
  });

  it('never saves a coordinate, through a whole trip', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const check = async () => {
      const tables = [ownerDb.trip, ownerDb.stop, ownerDb.idempotencyKey, ownerDb.proposal];
      const stored: unknown[] = [];
      for (const table of tables) {
        stored.push(await (table as { findMany: () => Promise<unknown> }).findMany());
      }
      const text = JSON.stringify(stored);
      expect(text).not.toMatch(direction);
      for (const { lat, lng } of spots) {
        expect(text).not.toContain(digits(lat));
        expect(text).not.toContain(digits(lng));
      }
    };
    await leaveRoute(driver);
    await driver.view();
    await check();
    await driver.drive(FUEL);
    await driver.next(0);
    await driver.drive(MALL);
    await check();
    await driver.complete();
    await check();
  });

  it('logs no coordinate, also when things fail', async () => {
    const { stream, output } = memoryStream();
    const env = setup({ logger: createLogger('trace', stream) });
    const driver = await savedTrip(env);
    env.maps.failNext(1);
    await driver.start();
    await driver.start();
    env.maps.failNext(1);
    await leaveRoute(driver);
    await driver.view();
    await driver.session.post(`/trips/${driver.id}/location`, { ...START, seq: 'x' });
    await driver.drive(FUEL);
    await driver.next(0);
    await driver.cancel();
    const logs = output();
    expect(logs).toContain('/api/v1/trips/:id/location');
    expect(logs).toContain('/api/v1/trips/:id/stops/:seq/complete');
    // Without the timers of the logger, whose decimals can hold these digits by chance.
    const own = untimed(logs);
    for (const { lat, lng } of spots) {
      expect(own).not.toContain(digits(lat));
      expect(own).not.toContain(digits(lng));
      const leaked = untimed(logs + JSON.stringify({ lat, lng }));
      expect(leaked).toContain(digits(lat));
      expect(leaked).toContain(digits(lng));
    }
    expect(logs).not.toMatch(/"(lat|lng|accuracyM|position|encodedPolyline)"/);
    expect(logs).not.toMatch(direction);
    expect(logs).not.toContain(driver.id);
  });

  it("shows the position in the owner's navigation view and in no other response", async () => {
    const env = setup();
    const driver = await savedTrip(env);
    const { session, id } = driver;
    const waiting = new Driver(session, await saveTrip(session, 'mall'), env.clock);
    const stranger = await newSession(env.app);
    const responses: [string, { status: number; body: unknown }][] = [];
    const see = async (name: string, res: PromiseLike<{ status: number; body: unknown }>) => {
      responses.push([name, await res]);
    };

    await see('200 start', driver.start());
    const at = between(START, FUEL, 0.2);
    expect((await driver.drive(at)).position).toEqual({ ...at, accuracyM: 10 });
    await see('200 trips', session.get('/trips'));
    await see('200 trip', session.get(`/trips/${id}`));
    await see('200 me', session.get('/me'));
    await see('409 another start', waiting.start(at));
    await see('409 Continue too early', driver.next(0));
    await see('409 not the next stop', driver.arrive(1));
    await see('400 bad sample', session.post(`/trips/${id}/location`, { ...at, seq: 'x' }));
    await see('404 stranger view', stranger.get(`/trips/${id}/navigation`));
    await see(
      '404 stranger sample',
      stranger.post(`/trips/${id}/location`, { ...driver.body(at), routeRevision: 1 }),
    );
    // Not even the owner's view has the direction, also while a reroute uses it.
    const views = [await leaveRoute(driver), await driver.view()];
    expect(views[1]?.notice).toBe('rerouted');
    expect(routeCalls(env.maps).at(-1)?.origin).toMatchObject({ heading: course });
    expect(JSON.stringify(views)).not.toMatch(direction);
    await see('200 cancel', driver.cancel());
    await see('409 sample after the end', driver.send(at));
    await see('200 view after the end', session.get(`/trips/${id}/navigation`));

    for (const [name, { status, body }] of responses) {
      expect(`${status}`, name).toBe(name.slice(0, 3));
      const text = JSON.stringify(body);
      expect(text, name).not.toMatch(direction);
      for (const { lat, lng } of [at, START]) {
        expect(text, name).not.toContain(digits(lat));
        expect(text, name).not.toContain(digits(lng));
      }
      expect(text, name).not.toMatch(/"(lat|lng|accuracyM)":/); // a 400 may name a field
      expect((body as { position?: unknown }).position ?? null, name).toBeNull();
    }
  });

  it('forgets the position when the trip ends or is deleted', async () => {
    const endings: [string, (d: Driver) => Promise<{ status: number }>][] = [
      ['complete', (d) => d.complete()],
      ['cancel', (d) => d.cancel()],
      ['delete', (d) => d.session.delete(`/trips/${d.id}`).then((r) => r)],
      ['history', (d) => d.session.delete('/trips').then((r) => r)],
      ['data', (d) => d.session.delete('/me').then((r) => r)],
    ];
    for (const [name, end] of endings) {
      const env = setup();
      const driver = await startedTrip(env);
      await driver.drive(between(START, FUEL, 0.2));
      expect(env.live.size, name).toBe(1);
      expect((await end(driver)).status, name).toBeLessThan(300);
      expect(env.live.size, name).toBe(0);
    }
  });

  it('a deleted active trip is gone, and another can start', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.maps.delay(200);
    await leaveRoute(driver);
    expect((await driver.session.delete(`/trips/${driver.id}`)).status).toBe(204);
    env.maps.delay(0);
    expect(outcome(await driver.send(START))).toBe('404 trip_not_found');
    await new Promise((done) => setTimeout(done, 300)); // the reroute under way ends quietly
    expect(env.live.size).toBe(0);
    const next = new Driver(driver.session, await saveTrip(driver.session, 'mall'), env.clock);
    expect((await next.start()).status).toBe(200);
  });

  it('forgets the position 30 minutes after the last sample, whatever is asked', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.clock.advance(20 * MINUTE);
    await driver.drive(between(START, FUEL, 0.2));
    env.clock.advance(20 * MINUTE);
    expect((await driver.view()).position).not.toBeNull();
    env.clock.advance(11 * MINUTE);
    expect(await driver.view()).toMatchObject({ position: null, waitingForLocation: true });
    env.live.sweep();
    expect(env.live.size).toBe(0);
  });

  it('after a restart waits for a sample, and takes a rough one', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const userId = await userIdOf(driver.session);
    await driver.drive(between(START, FUEL, 0.1));
    const { app, live } = env.restarted();
    driver.session = sessionOn(app, driver.session.cookie);
    const waiting = await driver.view();
    expect(waiting).toMatchObject({
      status: 'active',
      waitingForLocation: true,
      rerouting: false,
      position: null,
      eta: null,
      nextStop: { seq: 0 },
      lastSeq: 1,
    });
    expect(waiting.route).toBeUndefined();
    expect(routeCalls(env.maps)).toHaveLength(0);

    // An old sample is not a new position.
    const repeated = driver.read(await driver.post(FUEL));
    expect(repeated).toMatchObject({ waitingForLocation: true, position: null });
    expect(routeCalls(env.maps)).toHaveLength(0);

    env.maps.delay(300);
    const at = between(START, FUEL, 0.3, 150);
    expect(await driver.drive(at, 400)).toMatchObject({
      rerouting: true,
      waitingForLocation: false,
    });
    for (let i = 0; i < 3; i++) await driver.drive(between(START, FUEL, 0.3, 900));
    expect(routeCalls(env.maps)).toHaveLength(1);
    expect(routeCalls(env.maps)[0]).toMatchObject({ origin: { location: at } });
    expect(await driver.view()).toMatchObject({
      notice: 'refreshed',
      routeRevision: 2,
      route: { revision: 2 },
      offRoute: false,
    });
    expect(await row(driver.id)).toMatchObject({ userId, rerouteCount: 0, offRouteCount: 0 });
    expect(live.size).toBe(1);
    // Said once: the next normal update no longer has it.
    expect(await driver.drive(between(START, FUEL, 0.31, 150))).toMatchObject({ notice: null });
  });

  it('tries a failed recovery again after 30 s, not with every sample', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    driver.session = sessionOn(env.restarted().app, driver.session.cookie);
    env.maps.failNext(1);
    await driver.drive(START);
    expect(await driver.view()).toMatchObject({ notice: 'refresh_failed', rerouting: false });
    for (let i = 0; i < 5; i++) await driver.drive(START);
    expect(routeCalls(env.maps)).toHaveLength(1);
    env.clock.advance(20_000);
    await driver.drive(START);
    expect(await driver.view()).toMatchObject({ notice: 'refreshed', routeRevision: 2 });
  });

  it('Continue without a position asks for one', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.arrive(0);
    driver.session = sessionOn(env.restarted().app, driver.session.cookie);
    expect(outcome(await driver.next(0))).toBe('409 location_required');
    await driver.drive(FUEL);
    expect((await driver.next(0)).status).toBe(200);
  });
});
