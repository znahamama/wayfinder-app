// The arrival and the deadline of a trip under way move with the clock and with the road driven, and
// no call to Google is made for it.
import { beforeEach, describe, expect, it } from 'vitest';
import { encodePolyline, type NavigationView } from '@wayfinder/shared';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { LatLng } from '../src/maps/types.js';
import { newSession, ownerDb, resetDb, sessionOn } from './helpers.js';
import {
  FUEL,
  MALL,
  START,
  Driver,
  between,
  leaveRoute,
  placeAt,
  routeCalls,
  savedTrip,
  setup,
  startedTrip,
  type Setup,
} from './navigationHelpers.js';
import { saveTrip } from './tripHelpers.js';

const MINUTE = 60_000;
/** Of the fake gas station, from the fixed table. */
const VISIT = 7;

beforeEach(resetDb);

const arrival = (view: NavigationView) => Date.parse(view.eta?.arrivalIso ?? '');
/** The parts that are shown give the time that is shown. */
function addsUp({ eta }: NavigationView): void {
  if (!eta) throw new Error('no eta');
  const asOf = Math.floor(Date.parse(eta.asOfIso) / MINUTE) * MINUTE;
  expect(asOf + (eta.drivingMinutes + eta.stopMinutes) * MINUTE).toBe(Date.parse(eta.arrivalIso));
}

/** Over the gas station to the mall, with a deadline so many minutes from now. */
async function underWay(minutes = 60, env = setup()) {
  const driver = await savedTrip(env);
  const deadlineAt = new Date(env.clock() + minutes * MINUTE);
  await ownerDb.trip.update({
    where: { id: driver.id },
    data: { deadlineAt, deadlineLocal: '09:00' },
  });
  await ownerDb.stop.updateMany({
    where: { tripId: driver.id, seq: 0 },
    data: { category: 'fuel' },
  });
  await driver.start();
  const view = await driver.view();
  env.maps.calls.length = 0;
  return { env, driver, view };
}

/** Along these points at the pace Google gave for the whole of it, one sample every 3 s. */
async function driveAt(
  driver: Driver,
  path: readonly LatLng[],
  seconds: number,
  see: (view: NavigationView) => void,
): Promise<void> {
  const lengths = path.slice(1).map((to, i) => metres(path[i] ?? to, to));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  for (let t = 3; t <= seconds; t += 3) {
    let left = (total * t) / seconds;
    const i = lengths.findIndex((length) => {
      if (left <= length) return true;
      left -= length;
      return false;
    });
    const [a, b] = [path[i], path[i + 1]];
    const at = a && b ? between(a, b, left / (lengths[i] ?? 1)) : path.at(-1);
    if (at) see(await driver.drive(at));
  }
}
const metres = (a: LatLng, b: LatLng) => {
  const shrink = Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(b.lat - a.lat, (b.lng - a.lng) * shrink) * 111_195;
};
const secondsTo = (maps: FakeMapsAdapter, from: LatLng, placeId: string) =>
  maps
    .computeRoute({ origin: { location: from }, intermediates: [], destination: { placeId } })
    .then((route) => route?.durationSeconds ?? 0);

describe('a parked car', () => {
  it('gets later every minute and passes its deadline, without a call to Google', async () => {
    const { env, driver, view } = await underWay(20);
    const seen = [view.deadline?.status];
    for (let minute = 1; minute <= 25; minute++) {
      env.clock.advance(MINUTE - 3_000);
      const now = await driver.drive(START);
      expect(arrival(now) - arrival(view)).toBe(minute * MINUTE);
      expect(now.eta?.drivingMinutes).toBe(view.eta?.drivingMinutes);
      addsUp(now);
      if (now.deadline?.status !== seen.at(-1)) seen.push(now.deadline?.status);
    }
    expect(seen).toEqual(['on_time', 'at_risk', 'late', 'deadline_passed']);
    expect(routeCalls(env.maps)).toHaveLength(0);
  });

  it('gets later without any new position too, whenever the view is asked for', async () => {
    const { env, driver, view } = await underWay();
    env.clock.advance(5 * MINUTE);
    const later = await driver.view();
    expect(arrival(later) - arrival(view)).toBe(5 * MINUTE);
    expect(Date.parse(later.eta?.asOfIso ?? '')).toBe(env.clock());
    expect(later.lastSeq).toBe(view.lastSeq);
  });
});

describe('a drive at the pace Google gave', () => {
  it('keeps the arrival steady within a minute, over the stop and to the end', async () => {
    const { env, driver, view } = await underWay();
    const steady = (now: NavigationView) => {
      expect(Math.abs(arrival(now) - arrival(view))).toBeLessThanOrEqual(MINUTE);
      addsUp(now);
    };
    const toStop = await secondsTo(env.maps, START, 'ChIJfake_fuel1');
    const onward = await secondsTo(env.maps, FUEL, 'ChIJfake_mall');
    env.maps.calls.length = 0;
    await driveAt(driver, [START, FUEL], toStop, steady);
    expect((await driver.drive(FUEL)).arrived).toBe(true);
    env.clock.advance(VISIT * MINUTE);
    steady(driver.read(await driver.next(0)));
    await driveAt(driver, [FUEL, MALL], onward, steady);
    const there = await driver.drive(MALL);
    expect(there.arrived).toBe(true);
    expect(Math.abs(env.clock() - arrival(view))).toBeLessThanOrEqual(MINUTE);
    expect(routeCalls(env.maps)).toHaveLength(1); // Continue, as before
  });

  it('counts only the way still ahead', async () => {
    const { env, driver, view } = await underWay();
    const toStop = await secondsTo(env.maps, START, 'ChIJfake_fuel1');
    const half = await driver.drive(between(START, FUEL, 0.5)); // in 3 seconds
    const saved = (arrival(view) - arrival(half)) / 1000;
    expect(Math.abs(saved - (toStop / 2 - 3))).toBeLessThanOrEqual(60);
  });
});

describe('the figures for the next stop', () => {
  const SECOND = placeAt('fuel2');
  /** Over the two gas stations to the mall. */
  const threeLegs = async () => {
    const env = setup();
    const session = await newSession(env.app);
    const id = await saveTrip(session, 'iceberg', 'foghorn', 'mall');
    const driver = new Driver(session, id, env.clock);
    expect((await driver.start()).status).toBe(200);
    expect((await driver.view()).stopCount).toBe(3);
    return { env, driver };
  };
  const nextOf = (view: NavigationView) => {
    if (!view.eta?.next) throw new Error('no figures for the next stop');
    return view.eta.next;
  };

  it('are right on the first, a middle and the last leg, and only go down on each', async () => {
    const { env, driver } = await threeLegs();
    const ways = [
      [START, FUEL, 'ChIJfake_fuel1'],
      [FUEL, SECOND, 'ChIJfake_fuel2'],
      [SECOND, MALL, 'ChIJfake_mall'],
    ] as const;
    for (const [seq, [from, to, placeId]] of ways.entries()) {
      const seconds = await secondsTo(env.maps, from, placeId);
      const first = nextOf(await driver.view());
      env.maps.calls.length = 0;
      expect(Math.abs(first.minutes - Math.ceil(seconds / 60))).toBeLessThanOrEqual(1);
      let before = first;
      await driveAt(driver, [from, to], seconds, (view) => {
        if (view.arrived) return;
        expect(view.nextStop?.seq).toBe(seq);
        const now = nextOf(view);
        expect(now.minutes).toBeLessThanOrEqual(before.minutes);
        expect(now.meters).toBeLessThanOrEqual(before.meters);
        // The time of the arrival does not move while the car drives as Google thought.
        expect(Math.abs(Date.parse(now.arrivalIso) - Date.parse(first.arrivalIso))).toBeLessThan(
          MINUTE + 1,
        );
        const isLast = seq === ways.length - 1;
        expect(now.arrivalIso === view.eta?.arrivalIso).toBe(isLast);
        before = now;
      });
      expect(before.minutes).toBe(1);
      expect(routeCalls(env.maps)).toHaveLength(0);
      const there = await driver.drive(to);
      expect(there).toMatchObject({ arrived: true, eta: { next: null } });
      env.clock.advance(MINUTE);
      expect((await driver.view()).eta?.next).toBeNull();
      if (seq < ways.length - 1) driver.read(await driver.next(seq));
    }
  });

  it('are gone with a lost route, and start again on a new one', async () => {
    const { env, driver } = await underWay();
    const before = nextOf(await driver.drive(between(START, FUEL, 0.2)));
    await leaveRoute(driver);
    const after = await driver.view();
    expect(after).toMatchObject({ notice: 'rerouted', routeRevision: 2 });
    const seconds = await secondsTo(env.maps, between(START, FUEL, 0.4, 150), 'ChIJfake_fuel1');
    expect(nextOf(after).minutes).toBe(Math.max(1, Math.ceil(seconds / 60)));
    expect(nextOf(after).meters).not.toBe(before.meters);

    driver.session = sessionOn(env.restarted().app, driver.session.cookie);
    expect((await driver.view()).eta).toBeNull();
  });

  it('stay off the route, and do not count up when the car goes back', async () => {
    const { driver } = await underWay();
    const before = nextOf(await driver.drive(between(START, FUEL, 0.5)));
    for (const at of [between(START, FUEL, 0.6, 150), between(START, FUEL, 0.3)]) {
      const now = nextOf(await driver.drive(at));
      expect(now).toMatchObject({ minutes: before.minutes, meters: before.meters });
    }
  });
});

/** East, around a block and across the first stretch again, then on to the gas station. */
class LoopMaps extends FakeMapsAdapter {
  readonly crossing = between(START, FUEL, 0.3);
  readonly loop: LatLng[] = [
    START,
    between(START, FUEL, 0.6),
    between(START, FUEL, 0.6, 500),
    between(START, FUEL, 0.3, 500),
    this.crossing,
    between(START, FUEL, 0.3, -500),
    between(START, FUEL, 0.9, -500),
    FUEL,
  ];
  override async computeRoute(...[args, signal]: Parameters<FakeMapsAdapter['computeRoute']>) {
    const route = await super.computeRoute(args, signal);
    if (!route || args.intermediates.length === 0) return route;
    const [first, ...rest] = route.legs;
    if (!first) return route;
    const legs = [{ ...first, durationSeconds: 600 }, ...rest];
    const durationSeconds = legs.reduce((sum, leg) => sum + leg.durationSeconds, 0);
    return {
      ...route,
      legs,
      durationSeconds,
      encodedPolyline: encodePolyline([...this.loop, MALL]),
    };
  }
}

describe('a route that crosses itself', () => {
  it('takes the crossing for the right pass both times', async () => {
    const maps = new LoopMaps();
    const { driver, view } = await underWay(60, setup({ maps }));
    let samples = 0;
    await driveAt(driver, maps.loop, 600, (now) => {
      samples += 1;
      expect(now.offRoute).toBe(false);
      // Either wrong pass would be minutes away from this.
      expect(Math.abs(arrival(now) - arrival(view))).toBeLessThanOrEqual(MINUTE);
    });
    expect(samples).toBe(200);
  });

  it('never counts an earlier part again', async () => {
    const maps = new LoopMaps();
    const { env, driver } = await underWay(60, setup({ maps }));
    let last: NavigationView | undefined;
    await driveAt(driver, maps.loop.slice(0, 4), 360, (now) => (last = now));
    const driven = last?.eta?.drivingMinutes ?? NaN;
    env.clock.advance(MINUTE - 3_000);
    const back = await driver.drive(between(START, FUEL, 0.1)); // on the first stretch again
    expect(back.offRoute).toBe(false);
    expect(back.eta?.drivingMinutes).toBe(driven);
    expect(arrival(back) - arrival(last as NavigationView)).toBe(MINUTE);
  });
});

describe('what does not count as driven', () => {
  it.each([
    ['off the route', between(START, FUEL, 0.6, 150), 10],
    ['a rough position', between(START, FUEL, 0.6), 120],
  ])(
    '%s: the driving left stays, and the arrival moves with the clock',
    async (_, at, accuracy) => {
      const { env, driver } = await underWay();
      const before = await driver.drive(between(START, FUEL, 0.2));
      env.clock.advance(3 * MINUTE - 3_000);
      const after = await driver.drive(at, accuracy);
      expect(after.eta?.drivingMinutes).toBe(before.eta?.drivingMinutes);
      expect(arrival(after) - arrival(before)).toBe(3 * MINUTE);
    },
  );
});

describe('at a stop', () => {
  it.each(['gps', 'user'])(
    'the arrival waits until the planned visit is over (%s), then moves with the clock',
    async (by) => {
      const { env, driver } = await underWay();
      await driver.drive(between(START, FUEL, 0.9));
      const there = by === 'gps' ? await driver.drive(FUEL) : driver.read(await driver.arrive(0));
      expect(there).toMatchObject({ arrived: true, eta: { stopMinutes: VISIT } });
      for (let minute = 1; minute <= VISIT; minute++) {
        env.clock.advance(MINUTE);
        const now = await driver.view();
        expect(arrival(now)).toBe(arrival(there));
        expect(now.eta?.stopMinutes).toBe(VISIT - minute);
        expect(now.eta?.drivingMinutes).toBe(there.eta?.drivingMinutes);
        addsUp(now);
      }
      env.clock.advance(4 * MINUTE);
      const over = await driver.drive(FUEL);
      expect(arrival(over) - arrival(there)).toBe(4 * MINUTE);
      expect(over.eta?.stopMinutes).toBe(0);
      addsUp(over);
      const onward = driver.read(await driver.next(0));
      expect(Math.abs(arrival(onward) - arrival(over))).toBeLessThanOrEqual(MINUTE);
    },
  );

  it('at the destination it is the time of the arrival, also after the deadline', async () => {
    const { env, driver } = await underWay(30);
    await driver.drive(FUEL);
    await driver.next(0);
    const there = await driver.drive(MALL);
    expect(there).toMatchObject({
      arrived: true,
      eta: { drivingMinutes: expect.any(Number) as number, stopMinutes: 0 },
      deadline: { status: 'on_time' },
    });
    expect(arrival(there) - env.clock()).toBeLessThan(MINUTE);
    env.clock.advance(20 * MINUTE);
    await driver.drive(MALL);
    env.clock.advance(20 * MINUTE);
    const later = await driver.drive(MALL);
    expect(later.eta).toEqual(there.eta);
    expect(later.deadline).toEqual({ ...there.deadline, display: later.deadline?.display });
  });

  it('counts the visit from the new route when a restart lost the time of the arrival', async () => {
    const { env, driver } = await underWay();
    await driver.arrive(0);
    env.clock.advance(5 * MINUTE);
    driver.session = sessionOn(env.restarted().app, driver.session.cookie);
    await driver.drive(FUEL);
    const back = await driver.view();
    expect(back).toMatchObject({ arrived: true, eta: { stopMinutes: VISIT } });
    env.clock.advance(2 * MINUTE);
    expect(arrival(await driver.view())).toBe(arrival(back));
  });
});

describe('the deadline after a reroute', () => {
  const reroutedAfterWaiting = async (slowdown: number) => {
    const { env, driver, view } = await underWay(20);
    expect(view.deadline?.status).toBe('on_time');
    env.clock.advance(14 * MINUTE); // parked: late by now, whatever the route
    expect((await driver.drive(START)).deadline?.status).toBe('late');
    env.maps.routeSlowdown = () => slowdown;
    await leaveRoute(driver);
    return driver.view();
  };

  it('is not called worse for the time that had passed before', async () => {
    expect(await reroutedAfterWaiting(1)).toMatchObject({
      notice: 'rerouted',
      deadline: { status: 'late', worseAfterReroute: false },
    });
  });
});

/** Off the route with a reroute that takes a while, then back on the route before it is there. */
describe('a reroute that comes late', () => {
  const row = (id: string) => ownerDb.trip.findUniqueOrThrow({ where: { id } });
  const onRoad = between(START, FUEL, 0.45);
  const away = between(START, FUEL, 0.45, 150);
  const leave = async (env: Setup) => {
    const driver = await startedTrip(env);
    await driver.drive(between(START, FUEL, 0.2));
    env.maps.delay(400);
    expect((await leaveRoute(driver)).rerouting).toBe(true);
    return driver;
  };

  it('is dropped without a word when the car is back on the route', async () => {
    const env = setup();
    const driver = await leave(env);
    await driver.drive(onRoad);
    const after = await driver.view();
    expect(after).toMatchObject({
      routeRevision: 1,
      rerouting: false,
      offRoute: false,
      notice: null,
    });
    expect(after.route?.revision).toBe(1);
    expect(routeCalls(env.maps)).toHaveLength(1);
    // Counted as before: the limits for reroutes are the same.
    expect(await row(driver.id)).toMatchObject({ offRouteCount: 0, rerouteCount: 1 });
    env.maps.delay(0);
    env.clock.advance(31_000);
    await leaveRoute(driver);
    expect(await driver.view()).toMatchObject({ notice: 'rerouted', routeRevision: 2 });
  });

  it('is dropped too when a rough position came after the one on the route', async () => {
    const driver = await leave(setup());
    await driver.drive(onRoad);
    await driver.drive(away, 120);
    expect(await driver.view()).toMatchObject({ routeRevision: 1, notice: null, offRoute: false });
  });

  it('says nothing either when Google failed', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.maps.delay(400);
    env.maps.failNext(1);
    await leaveRoute(driver);
    await driver.drive(onRoad);
    expect(await driver.view()).toMatchObject({ routeRevision: 1, notice: null, offRoute: false });
  });

  it.each([
    ['the car left the route again', [onRoad, away], 10],
    ['only a rough position was on the route', [onRoad], 120],
  ])('is used when %s', async (_, spots, accuracy) => {
    const driver = await leave(setup());
    for (const at of spots) await driver.drive(at, accuracy);
    expect(await driver.view()).toMatchObject({ routeRevision: 2, notice: 'rerouted' });
  });
});
