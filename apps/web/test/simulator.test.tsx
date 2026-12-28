// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodePolyline,
  distanceToPathMeters,
  exactHaversineMeters,
  type LatLngPoint,
} from '@wayfinder/shared';
import {
  GpsSimulator,
  MAX_TRIES,
  STAY_OFF_SAMPLES,
  TRY_EVERY_MS,
  type RoadQuestion,
} from '../src/gpsSimulator';
import type { CarNow } from '../src/trip/useGlide';
import {
  addStyles,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  sent,
  text,
  unmountApp,
  view,
} from './navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'true');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div data-testid="map">{props.children}</div>,
  AdvancedMarker: (props: { title: string; position: { lat: number } }) => (
    <i data-marker={props.title} data-lat={props.position.lat} />
  ),
  Polyline: (props: { path: unknown[] }) => <i data-line={props.path.length} />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

// About 1.1 km north, then 0.75 km east, then 1.1 km north.
const SHORT = '_}cbHnor`I_}@??_}@_}@?';
const path = decodePolyline(SHORT);
const [first, , corner, last] = path;
if (!first || !corner || !last) throw new Error('bad fixture');
const drive = (revision = 1) => ({
  revision,
  encodedPolyline: SHORT,
  distanceMeters: 3000,
  source: 'google_routes_traffic_aware' as const,
  stops: [
    { seq: 0, ...corner },
    { seq: 1, ...last },
  ],
});

/** A car that plays. */
const carAt = (point: LatLngPoint) => {
  const simulator = new GpsSimulator(point);
  simulator.play(0);
  return simulator;
};
/** 3 s of driving, and the sample that is sent then. */
const step = (simulator: GpsSimulator) => {
  simulator.drive(3_000);
  return simulator.sample();
};
/** Drives for so long, frame by frame, with a sample every 3 s, and gives the place in each frame. */
const FRAME_MS = 50;
const sinceSample = new WeakMap<GpsSimulator, number>();
const frames = (simulator: GpsSimulator, ms: number): LatLngPoint[] =>
  Array.from({ length: ms / FRAME_MS }, () => {
    simulator.drive(FRAME_MS);
    const since = (sinceSample.get(simulator) ?? 0) + FRAME_MS;
    if (since >= 3_000) simulator.sample();
    sinceSample.set(simulator, since % 3_000);
    return simulator.current();
  });
/** The most it moves from one frame to the next, in metres a second. */
const fastest = (from: LatLngPoint, places: LatLngPoint[]) =>
  Math.max(...places.map((place, i) => exactHaversineMeters(places[i - 1] ?? from, place))) /
  (FRAME_MS / 1000);

describe('GpsSimulator', () => {
  it('follows the route and waits at the next stop, at any speed', () => {
    for (const speed of [1, 3, 5, 10]) {
      const simulator = carAt(first);
      simulator.follow(drive());
      simulator.speed = speed;
      let before = simulator.current();
      for (let i = 0; i < 80; i++) {
        const fix = step(simulator);
        expect(distanceToPathMeters(fix, path)).toBeLessThan(1);
        expect(exactHaversineMeters(before, fix)).toBeLessThanOrEqual(42 * speed + 1);
        expect(fix.accuracyM).toBe(8);
        before = fix;
      }
      expect(exactHaversineMeters(before, corner)).toBeLessThan(2);
    }
  });

  it('goes on with the route that Continue brings', () => {
    const simulator = carAt(corner);
    simulator.follow({ ...drive(2), stops: [{ seq: 1, ...last }] });
    for (let i = 0; i < 40; i++) step(simulator);
    expect(exactHaversineMeters(simulator.current(), last)).toBeLessThan(11);
  });

  it('can report poor accuracy', () => {
    const simulator = carAt(first);
    simulator.poorAccuracy = true;
    expect(step(simulator).accuracyM).toBeGreaterThan(50);
  });
});

// Flat ground around `first`, in metres to the north and to the east.
const STEP_M = 42;
const shrink = Math.cos((first.lat * Math.PI) / 180);
const at = (north: number, east: number): LatLngPoint => ({
  lat: first.lat + north / 111_195,
  lng: first.lng + east / 111_195 / shrink,
});
const encode = (points: LatLngPoint[]) => {
  let previous = [0, 0];
  return points
    .map(({ lat, lng }) => {
      const now = [Math.round(lat * 1e5), Math.round(lng * 1e5)];
      const parts = now.map((value, i) => {
        const change = value - (previous[i] ?? 0);
        let rest = change < 0 ? ~(change << 1) : change << 1;
        let out = '';
        for (; rest >= 0x20; rest >>= 5) out += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
        return out + String.fromCharCode(rest + 63);
      });
      previous = now;
      return parts.join('');
    })
    .join('');
};
const routeOf = (revision: number, points: LatLngPoint[]) => ({
  ...drive(revision),
  encodedPolyline: encode(points),
  stops: [{ seq: 1, ...(points.at(-1) ?? first) }],
});
const apart = exactHaversineMeters;

describe('GpsSimulator, a new route', () => {
  const old = [at(0, 0), at(3000, 0)];
  /** Three samples along the old route, then a wrong turn to the east, three samples along it. */
  const lost = async (speed = 1) => {
    const simulator = carAt(first);
    simulator.follow(routeOf(1, old));
    for (let i = 0; i < 3; i++) step(simulator);
    await simulator.askWrongTurn(() => Promise.resolve([[at(0, 0), at(200, 0), at(200, 900)]]));
    for (let i = 0; i < 5; i++) step(simulator);
    expect(simulator.turn).toBe('taken');
    simulator.speed = speed;
    return { simulator, car: simulator.current() };
  };
  /** `north` and `east` in metres from the car. */
  const from = (car: LatLngPoint, north: number, east: number): LatLngPoint => ({
    lat: car.lat + north / 111_195,
    lng: car.lng + east / 111_195 / shrink,
  });

  /** Drives until the car is on the route. Never a jump on the way there. */
  const joins = (simulator: GpsSimulator, points: LatLngPoint[]): LatLngPoint => {
    let before: LatLngPoint = simulator.current();
    for (let i = 0; i < 1_000; i++) {
      const [now] = frames(simulator, FRAME_MS);
      if (!now) break;
      const most = 14 * simulator.speed * (FRAME_MS / 1000) + 0.01;
      expect(apart(before, now)).toBeLessThanOrEqual(most);
      if (distanceToPathMeters(now, points) < 0.5) return now;
      before = now;
    }
    throw new Error('never on the route');
  };

  it('drops the rest of the wrong turn: it drives to the new route, and then along it', async () => {
    for (const speed of [1, 3, 5, 10]) {
      const { simulator, car } = await lost(speed);
      const points = [from(car, 60, 0), from(car, 60, 5000)];
      simulator.follow(routeOf(2, points));
      expect(simulator.turning).toBe(false);
      expect(apart(simulator.current(), car)).toBeLessThan(0.01);
      expect(apart(joins(simulator, points), points[0] ?? car)).toBeLessThan(1 + speed);
      let before = simulator.current();
      for (let i = 1; i <= 5; i++) {
        const fix = step(simulator);
        expect(distanceToPathMeters(fix, points)).toBeLessThan(2);
        expect(fix.lng).toBeGreaterThan(before.lng);
        expect(apart(before, fix)).toBeLessThan(STEP_M * speed + 1);
        if (i > 1) expect(apart(before, fix)).toBeGreaterThan(STEP_M * speed - 1);
        before = fix;
      }
    }
  });

  it('joins near the start, not where the route later passes close to the car', async () => {
    const { simulator, car } = await lost();
    // It starts 70 m away, goes round a block and comes back right past the car.
    const points = [
      ...[from(car, 70, 0), from(car, 70, 600), from(car, 0, 600)],
      ...[from(car, 0, 0), from(car, 0, -600)],
    ];
    simulator.follow(routeOf(2, points));
    const places = frames(simulator, 20_000);
    const start = places.findIndex((place) => apart(place, points[0] ?? car) < 1);
    expect(start).toBeGreaterThan(0);
    // To the start in a straight line, and from there to the east.
    for (const place of places.slice(0, start)) {
      expect(distanceToPathMeters(place, [car, points[0] ?? car])).toBeLessThan(1);
    }
    expect(apart(places.at(-1) ?? car, points[1] ?? car)).toBeLessThan(450);
    expect(fastest(car, places)).toBeLessThan(14.1);
  });

  it('joins at the nearest point within the first 100 m, and never beyond', async () => {
    for (const [startsWestM, alongM] of [
      [60, 60],
      [400, 100],
    ] as const) {
      const { simulator, car } = await lost();
      const points = [from(car, 50, -startsWestM), from(car, 50, 3000)];
      simulator.follow(routeOf(2, points));
      const along = apart(joins(simulator, points), points[0] ?? car);
      expect(along).toBeLessThan(alongM + 5); // it gets there at a flat angle
      expect(along).toBeGreaterThan(alongM - 11);
    }
  });

  it('ends a wrong turn at any moment of it, and joins a route close by', async () => {
    for (const speed of [1, 10]) {
      const { simulator, car } = await lost(speed);
      const points = [from(car, 20, 0), from(car, 20, 5000)];
      simulator.follow(routeOf(2, points));
      expect(simulator.turning).toBe(false);
      expect(apart(joins(simulator, points), points[0] ?? car)).toBeLessThan(10);
      for (const place of frames(simulator, 6_000)) {
        expect(distanceToPathMeters(place, points)).toBeLessThan(1);
      }
    }
    // Also at the end of its road.
    const { simulator } = await lost();
    for (let i = 0; i < 1_200 && apart(simulator.current(), at(200, 900)) > 2; i++) {
      frames(simulator, FRAME_MS);
    }
    const end = simulator.current();
    expect(apart(end, at(200, 900))).toBeLessThan(3);
    const next = [from(end, 60, 0), from(end, 60, 5000)];
    simulator.follow(routeOf(2, next));
    expect(simulator.turning).toBe(false);
    expect(apart(joins(simulator, next), next[0] ?? end)).toBeLessThan(2);
  });

  it('Continue at a stop, and a refresh on the way, do not move the car ahead', () => {
    for (const speed of [1, 5, 10]) {
      const simulator = carAt(first);
      simulator.speed = speed;
      simulator.follow({ ...routeOf(1, old), stops: [{ seq: 0, ...at(1000, 0) }] });
      for (let i = 0; i < 30; i++) step(simulator);
      let before = simulator.current();
      expect(apart(before, at(1000, 0))).toBeLessThan(11);
      // Both routes start at the car, go round and pass it again. The second is the refresh.
      for (const revision of [2, 3]) {
        const points = [
          ...[from(before, 0, 0), from(before, 1500, 0), from(before, 1500, 15)],
          ...[from(before, -900, 15)],
        ];
        simulator.follow(routeOf(revision, points));
        expect(apart(simulator.current(), before)).toBeLessThan(0.01);
        for (let i = 1; i <= 2; i++) {
          const fix = step(simulator);
          expect(fix.lat).toBeGreaterThan(before.lat);
          expect(apart(before, fix)).toBeLessThan(STEP_M * speed + 1);
          before = fix;
        }
      }
    }
  });

  it('finds the middle of the first route, as after a reload', () => {
    const simulator = carAt(at(1500, 0));
    simulator.follow(routeOf(7, old));
    const fix = step(simulator);
    // The search is exact to about 10 m, and it never puts the car ahead.
    expect(Math.abs(apart(fix, at(1500, 0)) - STEP_M)).toBeLessThan(11);
    expect(fix.lat).toBeGreaterThan(at(1500, 0).lat);
  });
});

describe('GpsSimulator, the direction after a reroute', () => {
  const old = [at(0, 0), at(3000, 0)];
  /** On the route to 260 m, then east. The car is `steps` samples along it. */
  const side = [at(0, 0), at(260, 0), at(260, 900)];
  const eastbound = async (steps: number) => {
    const simulator = carAt(first);
    simulator.follow(routeOf(1, old));
    await simulator.askWrongTurn(() => Promise.resolve([side]));
    let asked = 0;
    for (let i = 1; i <= steps; i++) {
      const fix = step(simulator);
      // The third sample off the route: the server computes the new one from there.
      if (i === 11) asked = east(fix);
    }
    return { simulator, asked, car: east(simulator.current()) };
  };
  const east = (point: LatLngPoint) => (point.lng - first.lng) * 111_195 * shrink;

  it.each([0, 1, 2, 3])(
    'never moves back when it joins a route that goes ahead, %s samples after the question',
    async (late) => {
      for (const speed of [1, 3, 5, 10]) {
        for (const aside of [0, 8, -8]) {
          const { simulator, asked, car } = await eastbound(11 + late);
          simulator.speed = speed;
          simulator.follow(routeOf(2, [at(260 + aside, asked), at(260 + aside, 6000)]));
          let before = car;
          const places = frames(simulator, 15_000);
          for (const place of places) {
            expect(east(place)).toBeGreaterThan(before);
            before = east(place);
          }
          expect(fastest(at(260, car), places)).toBeLessThan(14 * speed + 0.1);
          expect(apart(places.at(-1) ?? first, at(260 + aside, before))).toBeLessThan(1);
        }
      }
    },
  );

  it('joins ahead of it where the nearest point of the new route is behind it', async () => {
    const { simulator, asked, car } = await eastbound(12);
    // The nearest point is 5 m behind the car and 5 m aside. Then the route bends away.
    const route = [at(265, asked), at(265, car - 5), at(280, car - 5), at(280, car + 900)];
    simulator.follow(routeOf(2, route));
    for (const place of frames(simulator, 9_000)) expect(east(place)).toBeGreaterThan(car - 2.1);
    expect(distanceToPathMeters(simulator.current(), route)).toBeLessThan(1);
  });

  it.each([0, 1])('turns around where the route itself does, %s samples later', async (late) => {
    const { simulator, asked, car } = await eastbound(11 + late);
    // A dead end: the only way is back.
    simulator.follow(routeOf(2, [at(260, asked), at(260, 0), at(3000, 0)]));
    const places = frames(simulator, 6_000);
    // It needs a few metres to turn around, and stays on its road for that.
    const furthest = Math.max(...places.map(east));
    expect(furthest).toBeGreaterThan(car + 2);
    expect(furthest).toBeLessThan(car + 12);
    for (const place of places) expect(distanceToPathMeters(place, side)).toBeLessThan(1);
    expect(east(places.at(-1) ?? first)).toBeLessThan(car - 38);
    expect(fastest(at(260, car), places)).toBeLessThan(14.1);
  });

  it('goes back to the junction where the new route has turned off behind it', async () => {
    const { simulator, asked, car } = await eastbound(12);
    // To the north, 20 m after the place where the question was asked. The car is past it.
    const junction = asked + 20;
    const route = [at(260, asked), at(260, junction), at(2000, junction)];
    simulator.follow(routeOf(2, route));
    const places = frames(simulator, 12_000);
    for (const place of places) {
      expect(distanceToPathMeters(place, east(place) > junction + 1 ? side : route)).toBeLessThan(
        1,
      );
    }
    expect(places.some((place) => apart(place, at(260, junction)) < 1)).toBe(true);
    expect(Math.max(...places.map(east))).toBeLessThan(car + 12);
    expect(distanceToPathMeters(places.at(-1) ?? first, route)).toBeLessThan(1);
  });

  it('drives to the end of a dead end before it turns, and skips neither', async () => {
    const { simulator, asked, car } = await eastbound(12);
    const end = car + 60;
    simulator.follow(routeOf(2, [at(260, asked), at(260, end), at(260, -900)]));
    const places = frames(simulator, 15_000).map(east);
    const turned = places.indexOf(Math.max(...places));
    expect(Math.abs((places[turned] ?? 0) - end)).toBeLessThan(1.5);
    places.slice(1, turned).forEach((place, i) => expect(place).toBeGreaterThan(places[i] ?? 0));
    expect(places.at(-1)).toBeLessThan(car);
  });

  it('does not hide a turn at the start by joining where the route comes back', async () => {
    const { simulator, asked } = await eastbound(12);
    const back = asked - 60;
    const route = [at(260, asked), at(260, back), at(268, back), at(268, 6000)];
    simulator.follow(routeOf(2, route));
    const places = frames(simulator, 15_000);
    expect(Math.min(...places.map((place) => apart(place, at(260, back))))).toBeLessThan(1);
    expect(apart(places.at(-1) ?? first, at(268, east(places.at(-1) ?? first)))).toBeLessThan(1);
  });
});

describe('GpsSimulator, a wrong turn on a real road', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  const straight = [at(0, 0), at(3000, 0)];
  /** On the route to a junction after 260 m, then a road with two bends. */
  const side = [at(0, 0), at(260, 0), at(260, 100), at(360, 100), at(360, 600)];
  const driven = (route = straight, speed = 1) => {
    const simulator = carAt(first);
    simulator.speed = speed;
    simulator.follow(routeOf(1, route));
    return simulator;
  };
  /** All samples from here to the way back onto the route. */
  const drive = (simulator: GpsSimulator) => {
    const fixes: LatLngPoint[] = [];
    while (simulator.turning) {
      const fix = step(simulator);
      if (simulator.turning) fixes.push(fix);
    }
    return fixes;
  };
  /** Where it turns around, one frame can end where it began, but not two. */
  const stands = (seen: { movedM: number }[]) =>
    seen.some(({ movedM }, i) => Math.max(movedM, seen[i - 1]?.movedM ?? 1) < 0.1);
  /** The same in frames, with the time in milliseconds, up to 3 s after it is over. */
  const driveFrames = (simulator: GpsSimulator) => {
    const seen: { place: LatLngPoint; turn: string; sampled: boolean; movedM: number }[] = [];
    let before = simulator.current();
    let left = 3_000;
    for (let ms = FRAME_MS; left > 0; ms += FRAME_MS) {
      simulator.drive(FRAME_MS);
      const place = simulator.current();
      const sampled = ms % 3_000 === 0;
      if (sampled) simulator.sample();
      seen.push({ place, turn: simulator.turn, sampled, movedM: apart(before, place) });
      before = place;
      if (!simulator.turning) left -= FRAME_MS;
    }
    return seen;
  };
  /** One sample, 3 s after the one before it, and the answer that it may bring. */
  const next = async (simulator: GpsSimulator) => {
    vi.advanceTimersByTime(3_000);
    const fix = step(simulator);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    return fix;
  };
  const north = (point: LatLngPoint) => (point.lat - first.lat) * 111_195;

  it('asks with the car, its direction, the next 1 km of the route and the next stop', async () => {
    const simulator = driven([at(0, 0), at(500, 0), at(500, 3000)]);
    const find = vi.fn((_: RoadQuestion) => Promise.resolve([]));
    for (const [steps, heading, corners] of [
      [5, 0, (car: LatLngPoint) => [at(500, 0), at(500, 1000 - (500 - north(car)))]],
      [10, 90, (car: LatLngPoint) => [{ ...car, lng: car.lng + at(0, 1000).lng - first.lng }]],
    ] as const) {
      simulator.dropQuestion();
      for (let i = 0; i < steps; i++) step(simulator);
      await simulator.askWrongTurn(find);
      const question = find.mock.lastCall?.[0];
      if (!question) throw new Error('no question');
      expect(apart(question.position, simulator.current())).toBeLessThan(1);
      expect(Math.abs(question.heading - heading)).toBeLessThanOrEqual(1);
      const [car, ...rest] = question.ahead;
      expect(apart(car ?? first, question.position)).toBeLessThan(1);
      expect(rest).toHaveLength(corners(question.position).length);
      for (const [i, corner] of corners(question.position).entries()) {
        expect(apart(rest[i] ?? first, corner)).toBeLessThan(2);
      }
      expect(Math.abs(question.stopM - 1000)).toBeLessThan(1);
    }
    simulator.follow({ ...routeOf(2, straight), stops: [{ seq: 0, ...at(700, 0) }] });
    await simulator.askWrongTurn(find);
    const near = find.mock.lastCall?.[0];
    expect(near?.stopM).toBeLessThan(701);
  });

  it.each([1, 3, 5, 10])(
    'drives the road, turns around at its end, and comes back the same way, at %sx',
    async (x) => {
      const simulator = driven(straight, x);
      await simulator.askWrongTurn(() => Promise.resolve([side]));
      const seen = driveFrames(simulator);
      for (const { place, turn } of seen) {
        expect(distanceToPathMeters(place, turn === 'none' ? straight : side)).toBeLessThan(1);
        expect(distanceToPathMeters(place, straight) > 16).toBe(
          turn === 'taken' && distanceToPathMeters(place, straight) > 16,
        );
      }
      const samples = seen.filter(({ sampled }) => sampled).map(({ place }) => place);
      const isOff = samples.map((place) => distanceToPathMeters(place, straight) > 50);
      const [arrives, leaves] = [isOff.indexOf(true), isOff.lastIndexOf(true)];
      expect(leaves - arrives + 1).toBeGreaterThanOrEqual(STAY_OFF_SAMPLES);
      expect(isOff.slice(arrives, leaves + 1)).not.toContain(false);
      // To the very end, and back to the junction.
      const end = Math.min(...seen.map(({ place }) => apart(place, at(360, 600))));
      expect(end).toBeLessThan(6);
      const home = seen.findLastIndex(({ turn }) => turn === 'taken') + 1;
      expect(apart(seen[home]?.place ?? first, at(260, 0))).toBeLessThan(1 + x);
      // It moves in every frame, and never faster than the speed says.
      expect(stands(seen.slice(20))).toBe(false);
      const most = Math.max(...seen.map(({ movedM }) => movedM));
      expect(most).toBeLessThan(14 * x * (FRAME_MS / 1000) + 0.01);
      // Then on along the old route, from there.
      expect(north(simulator.current())).toBeGreaterThan(260 + 30);
    },
  );

  it('drives to and fro on a short road, for the 30 s between two reroutes', async () => {
    const simulator = driven();
    await simulator.askWrongTurn(() => Promise.resolve([[at(0, 0), at(100, 0), at(100, 200)]]));
    const seen = driveFrames(simulator);
    const isOff = seen
      .filter(({ sampled }) => sampled)
      .map(({ place }) => distanceToPathMeters(place, straight) > 50);
    expect(isOff.filter(Boolean).length).toBeGreaterThanOrEqual(STAY_OFF_SAMPLES);
    expect(isOff.slice(isOff.indexOf(true), isOff.lastIndexOf(true))).not.toContain(false);
    expect(stands(seen.slice(20))).toBe(false);
    // Not once and home: it gets near the end again.
    const near = seen.map(({ place }) => apart(place, at(100, 200)) < 10);
    const visits = near.filter((is, i) => is && !near[i - 1]).length;
    expect(visits).toBeGreaterThan(1);
  });

  it('turns around before the road comes back to the route', async () => {
    const simulator = driven();
    const loop = [at(0, 0), at(100, 0), at(100, 400), at(500, 400), at(500, 0), at(900, 0)];
    await simulator.askWrongTurn(() => Promise.resolve([loop]));
    const seen = driveFrames(simulator).filter(({ turn }) => turn !== 'none');
    for (const { place } of seen) expect(distanceToPathMeters(place, loop)).toBeLessThan(1);
    // It never gets to the second junction: it comes back at the first one.
    for (const { place } of seen) expect(apart(place, at(500, 0))).toBeGreaterThan(50);
    expect(apart(seen.at(-1)?.place ?? first, at(100, 0))).toBeLessThan(2);
  });

  it('joins the route first when the car is still beside it', async () => {
    for (const aside of [26, 70]) {
      const simulator = carAt(at(0, aside));
      simulator.follow(routeOf(1, straight));
      const find = vi.fn((_: RoadQuestion) => Promise.resolve([side]));
      await simulator.askWrongTurn(find);
      const asked = find.mock.calls[0]?.[0].position ?? at(0, aside);
      expect(apart(asked, at(0, 0))).toBeLessThan(2);
      const places = driveFrames(simulator).filter(({ turn }) => turn !== 'none');
      const joined = places.findIndex(({ place }) => apart(place, at(0, 0)) < 1);
      expect(joined).toBeGreaterThan(0);
      for (const [i, { place }] of places.entries()) {
        const road = i < joined ? [at(0, aside), at(0, 0)] : side;
        expect(distanceToPathMeters(place, road)).toBeLessThan(1);
      }
    }
  });

  it.each([1, 3, 5, 10])(
    'takes the road from where the car is when the answer comes 3 s later, at %sx',
    async (x) => {
      const simulator = driven([at(0, 0), at(9000, 0)], x);
      for (let i = 0; i < 3; i++) step(simulator);
      const find = vi.fn(
        (_: RoadQuestion) => new Promise<LatLngPoint[][]>((done) => (answer = done)),
      );
      let answer: (roads: LatLngPoint[][]) => void = () => undefined;
      const pressed = north(simulator.current());
      const asked = simulator.askWrongTurn(find);
      const askedM = north(find.mock.calls[0]?.[0].position ?? first);
      // The faster the car, the further ahead: it must slow down for the side road.
      const brakesM = (14 * (x * x - 1)) / (2 * x) + (x > 1 ? 7 * x : 0);
      expect(Math.abs(askedM - pressed - brakesM)).toBeLessThan(1);
      step(simulator);
      const now = north(simulator.current());
      expect(now - askedM).toBeLessThan(STEP_M + 1); // slow since then, also at 10x
      const junction = askedM + 60;
      answer([[at(askedM, 0), at(junction, 0), at(junction, 600)]]);
      await asked;
      expect(simulator.turn).toBe('coming');
      const places = frames(simulator, 9_000);
      expect(Math.max(...places.map(north))).toBeLessThan(junction + 1);
      expect(simulator.turn).toBe('taken');
      expect(fastest(at(now, 0), places)).toBeLessThan(x > 1 ? 33 : 14.1); // no sprint up to it
    },
  );

  /** Metres along the road from the car to each sample, whatever the speed is at each of them. */
  const samplesOf = async (road: LatLngPoint[], speedAt: (i: number) => number, stop?: number) => {
    const simulator = driven();
    if (stop) simulator.follow({ ...routeOf(2, straight), stops: [{ seq: 0, ...at(stop, 0) }] });
    await simulator.askWrongTurn(() => Promise.resolve([road]));
    if (simulator.turn !== 'coming') return null;
    const samples = [];
    for (let i = 0; i < 60 && simulator.turning; i++) {
      const before = simulator.current();
      simulator.speed = speedAt(i);
      const fix = step(simulator);
      const offM = distanceToPathMeters(fix, straight);
      const { speed } = simulator;
      samples.push({ fix, offM, movedM: apart(before, fix), speed, over: !simulator.turning });
    }
    return samples;
  };

  it('is at the reroute four samples after the press at 10x, and at 1x as before', async () => {
    const long = [at(0, 0), at(260, 0), at(260, 700)];
    const third = async (speed: number) => {
      const samples = (await samplesOf(long, () => speed)) ?? [];
      return samples.findIndex(({ offM }) => offM > 50) + 3;
    };
    // One to the junction and three on the side road: 12 s at 3 s each.
    expect([await third(10), await third(5), await third(3), await third(1)]).toEqual([
      4, 4, 5, 10,
    ]);
  });

  it('gives three moving samples off the route for certain, also when the speed changes', async () => {
    const random = randomNumbers(7);
    const between = (from: number, to: number) => from + random() * (to - from);
    let taken = 0;
    for (let round = 0; round < 400; round++) {
      const [junctionM, asideM] = [between(30, 600), between(60, 700)];
      const road = [at(0, 0), at(junctionM, 0), at(junctionM, asideM)];
      // Some of them come back to the route.
      if (random() < 0.3) road.push(at(junctionM + between(60, 300), asideM), at(1500, 0));
      const changes = random() < 0.5;
      const fixed = [1, 3, 5, 10][round % 4] ?? 1;
      const pick = () => [1, 3, 5, 10][Math.floor(random() * 4)] ?? 1;
      const samples = await samplesOf(road, () => (changes ? pick() : fixed));
      if (!samples) continue;
      taken += 1;
      const from = samples.findIndex(({ offM }) => offM > 50);
      const three = samples.slice(from, from + 3);
      for (const { offM, movedM } of three) {
        expect(offM).toBeGreaterThan(50);
        expect(movedM).toBeGreaterThan(STEP_M / 2);
      }
      // 1x from the first of them on, so that a new route still begins beside the car.
      for (const { movedM } of three.slice(1)) expect(movedM).toBeLessThan(STEP_M + 2);
      // In a row for as long as the server may still wait for a reroute.
      for (const { offM } of samples.slice(from, from + STAY_OFF_SAMPLES)) {
        expect(offM).toBeGreaterThan(50);
      }
      for (const [i, { fix, movedM, speed, over }] of samples.entries()) {
        expect(distanceToPathMeters(fix, over ? straight : road)).toBeLessThan(1);
        // It slows down from the speed before.
        const most = Math.max(speed, samples[i - 1]?.speed ?? 1);
        expect(movedM).toBeLessThan(STEP_M * most + 1);
      }
      if (changes) continue;
      // Up to the junction it is slower than the speed says only where it starts, and where it brakes.
      for (const { fix, movedM, speed } of samples.slice(1, from)) {
        const short = movedM < STEP_M * speed - 1;
        if (short) expect(north(fix)).toBeGreaterThan(junctionM - 7 * speed);
      }
    }
    expect(taken).toBeGreaterThan(200);
  });

  it('never gets within reach of the next stop, at any speed', async () => {
    // The road goes round the stop, which is 700 m along the route, and passes it on the far side.
    const road = [at(0, 0), at(300, 0), at(300, 300), at(700, 300), at(700, 20), at(700, -400)];
    for (const speed of [1, 3, 5, 10]) {
      const simulator = driven(straight, speed);
      simulator.follow({ ...routeOf(2, straight), stops: [{ seq: 0, ...at(700, 0) }] });
      await simulator.askWrongTurn(() => Promise.resolve([road]));
      const seen = driveFrames(simulator).filter(({ turn }) => turn !== 'none');
      expect(seen.filter(({ sampled }) => sampled).length).toBeGreaterThan(STAY_OFF_SAMPLES);
      // In no frame, and so in no sample.
      for (const { place } of seen) expect(apart(place, at(700, 0))).toBeGreaterThan(40);
    }
    // Here the stop comes before three samples would fit.
    const near = [at(0, 0), at(340, 0), at(340, 70), at(420, 70), at(420, 0)];
    expect(await samplesOf(near, () => 1, 420)).toBeNull();
  });

  it('says that it is slower exactly when it is, at the moment when that changes', async () => {
    const road = [at(0, 0), at(700, 0), at(700, 500)];
    for (const speed of [1, 10]) {
      const simulator = driven(straight, speed);
      step(simulator);
      await simulator.askWrongTurn(({ position }) =>
        Promise.resolve([[position, ...road.slice(1)]]),
      );
      expect(simulator.turn).toBe('coming');
      const told: boolean[] = [];
      simulator.onTurn = () => told.push(simulator.slower);
      const seen = new Set<boolean>();
      while (simulator.turning) {
        const before = simulator.current();
        const wasSlower = simulator.slower;
        const [now] = frames(simulator, FRAME_MS);
        const mps = apart(before, now ?? before) / (FRAME_MS / 1000);
        // It speeds up again for about a second after that.
        if (wasSlower && simulator.slower) expect(mps).toBeLessThan(14 * speed);
        if (mps > 14 * speed - 0.1) expect(simulator.slower && wasSlower).toBe(false);
        seen.add(simulator.slower);
        if (simulator.slower !== wasSlower) expect(told.at(-1)).toBe(simulator.slower);
      }
      expect(seen.has(true)).toBe(speed > 1);
      expect(seen.has(false)).toBe(true);
    }
  });

  it('is slow while it looks, after half a second for a quick answer', () => {
    const simulator = driven([at(0, 0), at(9000, 0)], 10);
    for (let i = 0; i < 2; i++) step(simulator);
    expect(simulator.slower).toBe(false);
    void simulator.askWrongTurn(() => new Promise(() => undefined));
    const speeds = () => {
      const before = simulator.current();
      const [now] = frames(simulator, FRAME_MS);
      return apart(before, now ?? before) / (FRAME_MS / 1000);
    };
    for (let ms = 0; ms < 450; ms += FRAME_MS) expect(speeds()).toBeGreaterThan(139);
    frames(simulator, 1_200);
    expect(simulator.slower).toBe(true);
    expect(speeds()).toBeLessThan(14.1);
    simulator.dropQuestion();
    expect(simulator.slower).toBe(false);
    frames(simulator, 1_100);
    expect(speeds()).toBeGreaterThan(139);
  });

  it('does nothing on a second press until the turn is over', async () => {
    const simulator = driven();
    const find = vi.fn(() => Promise.resolve([side]));
    const asked = simulator.askWrongTurn(find);
    await simulator.askWrongTurn(find);
    await asked;
    while (simulator.turning) {
      await simulator.askWrongTurn(find);
      step(simulator);
    }
    expect(find).toHaveBeenCalledTimes(1);
    await simulator.askWrongTurn(find);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('takes the first road that passes its own checks', async () => {
    const simulator = driven();
    const other = [at(0, 0), at(150, 0), at(150, 600)];
    const near = [at(0, 0), at(100, 0), at(100, 45)];
    await simulator.askWrongTurn(() => Promise.resolve([near, side, other]));
    for (const fix of drive(simulator)) expect(distanceToPathMeters(fix, side)).toBeLessThan(1);
  });

  it('counts a road behind the car where the server would', async () => {
    // Down one street and up the next, 130 m apart. The server knows all of it.
    const block = [at(600, -130), at(0, -130), at(0, 0), at(3000, 0)];
    const simulator = driven(block);
    while (simulator.current().lng < at(0, -1).lng) step(simulator);
    for (let i = 0; i < 4; i++) step(simulator);
    const car = simulator.current();
    // Along the first street it would be on the route. Across it, it is off on the other side.
    const along = [car, at(300, 0), at(300, -130), at(550, -130)];
    const across = [car, at(300, 0), at(300, -700)];
    await simulator.askWrongTurn(() => Promise.resolve([along, across]));
    const fixes = drive(simulator);
    for (const fix of fixes) expect(distanceToPathMeters(fix, across)).toBeLessThan(1);
    const off = fixes.filter((fix) => distanceToPathMeters(fix, block) > 50);
    expect(off.length).toBeGreaterThanOrEqual(STAY_OFF_SAMPLES);
  });

  const useless: Record<string, () => Promise<LatLngPoint[][]>> = {
    'there is none': () => Promise.resolve([]),
    'the request fails': () => Promise.reject(new Error('down')),
    'the road is empty': () => Promise.resolve([[]]),
    'the road does not pass the car': () => Promise.resolve([[at(9000, 0), at(9000, 600)]]),
    'the road stays near the route': () => Promise.resolve([[at(0, 0), at(900, 0), at(900, 45)]]),
  };
  it.each(Object.entries(useless))(
    'drives on, asks again further on 5 times in all, and gives up when %s',
    async (_, answer) => {
      const simulator = driven();
      step(simulator); // it has its speed
      const places: number[] = [];
      const times: number[] = [];
      const [noRoad, changed] = [vi.fn(), vi.fn()];
      simulator.onNoRoad = noRoad;
      simulator.onTurn = changed;
      const find = vi.fn(({ position }: RoadQuestion) => {
        places.push(north(position));
        times.push(Date.now());
        return answer();
      });
      await simulator.askWrongTurn(find);
      while (simulator.turning) {
        expect(simulator.turn).toBe('looking');
        expect(distanceToPathMeters(await next(simulator), straight)).toBeLessThan(1);
      }
      expect(find).toHaveBeenCalledTimes(MAX_TRIES);
      expect([noRoad.mock.calls.length, changed.mock.calls.length]).toEqual([1, 1]);
      for (let i = 1; i < MAX_TRIES; i++) {
        expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(TRY_EVERY_MS);
        expect((places[i] ?? 0) - (places[i - 1] ?? 0)).toBeGreaterThan(80);
      }
      const from = north(simulator.current());
      for (let i = 1; i <= 5; i++) {
        expect(north(await next(simulator)) - from).toBeCloseTo(i * STEP_M, 0);
      }
      expect(find).toHaveBeenCalledTimes(MAX_TRIES);
    },
  );

  it('takes a road that a later try brings', async () => {
    const simulator = driven();
    const later = [at(0, 0), at(400, 0), at(400, 700)];
    let tries = 0;
    await simulator.askWrongTurn(() => Promise.resolve(++tries < 3 ? [] : [later]));
    while (simulator.turn === 'looking') await next(simulator);
    expect([tries, simulator.turn]).toEqual([3, 'coming']);
    const fixes = drive(simulator);
    for (const fix of fixes) expect(distanceToPathMeters(fix, later)).toBeLessThan(1);
    expect(Math.max(...fixes.map((fix) => distanceToPathMeters(fix, straight)))).toBeGreaterThan(
      600,
    );
  });

  it('never looks past the next stop, nor for a road that leaves only there', async () => {
    const simulator = driven();
    simulator.follow({ ...routeOf(2, straight), stops: [{ seq: 0, ...at(330, 0) }] });
    const noRoad = vi.fn();
    simulator.onNoRoad = noRoad;
    const late = [at(0, 0), at(320, 0), at(320, 700)];
    const find = vi.fn((_: RoadQuestion) => Promise.resolve([late]));
    await simulator.askWrongTurn(find);
    while (simulator.turning) await next(simulator);
    expect(find.mock.calls.length).toBeLessThan(MAX_TRIES);
    for (const [{ position }] of find.mock.calls) expect(north(position)).toBeLessThan(170);
    expect(noRoad).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 10; i++) await next(simulator);
    expect(apart(simulator.current(), at(330, 0))).toBeLessThan(11);
    const asked = find.mock.calls.length;
    await simulator.askWrongTurn(find); // at the stop: no question at all
    expect(find).toHaveBeenCalledTimes(asked);
    expect([noRoad.mock.calls.length, simulator.turning]).toEqual([2, false]);
  });

  it('can be cancelled while it looks, also between two tries', async () => {
    const simulator = driven();
    const noRoad = vi.fn();
    simulator.onNoRoad = noRoad;
    const find = vi.fn(() => Promise.resolve([]));
    await simulator.askWrongTurn(find);
    await next(simulator);
    simulator.dropQuestion();
    for (let i = 0; i < 10; i++) {
      expect(distanceToPathMeters(await next(simulator), straight)).toBeLessThan(1);
    }
    expect(find).toHaveBeenCalledTimes(1);
    expect(noRoad).not.toHaveBeenCalled();
  });

  it.each(['a new route', 'a drop'])('ignores an answer that comes after %s', async (what) => {
    const simulator = driven();
    let answer: (roads: LatLngPoint[][]) => void = () => undefined;
    for (const late of [[side], []]) {
      const asked = simulator.askWrongTurn(() => new Promise((done) => (answer = done)));
      expect(simulator.turning).toBe(true);
      if (what === 'a drop') simulator.dropQuestion();
      else simulator.follow(routeOf(late.length > 0 ? 2 : 3, straight));
      expect(simulator.turning).toBe(false);
      answer(late);
      await asked;
      expect(simulator.turning).toBe(false);
      expect(distanceToPathMeters(step(simulator), straight)).toBeLessThan(1);
    }
  });

  it.each([1, 3, 5, 10])(
    'a reroute halfway drops the rest and joins near the start at %sx',
    async (x) => {
      const simulator = driven(straight, x);
      await simulator.askWrongTurn(() => Promise.resolve([side]));
      for (let i = 0; i < 11; i++) step(simulator);
      const car = simulator.current();
      expect(distanceToPathMeters(car, straight)).toBeGreaterThan(50);
      // The new route starts beside the car and passes it again much later.
      const points = [
        ...[{ ...car, lat: car.lat + 0.0002 }, at(1500, 100), at(1500, 120)],
        ...[{ lat: car.lat, lng: at(0, 120).lng }, at(-900, 120)],
      ];
      simulator.follow(routeOf(2, points));
      expect(simulator.turning).toBe(false);
      const places = frames(simulator, 6_000);
      const start = Math.min(...places.map((place) => apart(place, points[0] ?? car)));
      expect(start).toBeLessThan(4 * x);
      expect(fastest(car, places)).toBeLessThan(14 * x + 0.1);
      expect(distanceToPathMeters(places.at(-1) ?? car, points.slice(0, 2))).toBeLessThan(2);
    },
  );

  it('a new route before the junction ends it, and the car drives on', async () => {
    const simulator = driven();
    await simulator.askWrongTurn(() => Promise.resolve([side]));
    const before = step(simulator);
    simulator.follow(routeOf(2, straight));
    expect(simulator.turning).toBe(false);
    expect(apart(simulator.current(), before)).toBeLessThan(0.01);
    expect(north(step(simulator)) - north(before)).toBeCloseTo(STEP_M, 0);
  });
});

/** Mulberry32: the same numbers in every run. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('GpsSimulator, long drives through a city', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  const BLOCK_M = 160;
  type Node = readonly [number, number];
  const WAYS: readonly Node[] = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  const place = ([n, e]: Node) => at(n * BLOCK_M, e * BLOCK_M);
  const metres = (point: LatLngPoint): [number, number] => [
    (point.lat - first.lat) * 111_195,
    (point.lng - first.lng) * 111_195 * shrink,
  ];

  /** Streets every 160 m, both ways. The server and Google in a few lines, with the real limits. */
  async function longDrive(seed: number, samples: number) {
    const random = randomNumbers(seed);
    const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;
    /** The junction that a car on a street comes to next. */
    const junctionAhead = (car: LatLngPoint, before: LatLngPoint): Node => {
      const [n, e] = metres(car);
      const [n0, e0] = metres(before);
      const next = (value: number, was: number) =>
        Math.abs(value - was) < 2
          ? Math.round(value / BLOCK_M)
          : value > was
            ? Math.ceil((value - 2) / BLOCK_M)
            : Math.floor((value + 2) / BLOCK_M);
      return [next(n, n0), next(e, e0)];
    };
    const wander = (from: Node, blocks: number, last?: Node): Node[] => {
      const nodes: Node[] = [];
      let [at, way] = [from, last];
      for (let i = 0; i < blocks; i++) {
        const [n, e] = way ?? [0, 0];
        way = pick(WAYS.filter(([a, b]) => a !== -n || b !== -e || (n === 0 && e === 0)));
        at = [at[0] + way[0], at[1] + way[1]];
        nodes.push(at);
      }
      return nodes;
    };
    const simulator = carAt(place([0, 0]));
    let revision = 0;
    let path: LatLngPoint[] = [];
    let roads: LatLngPoint[][] = [];
    let before: LatLngPoint = place([0, 0]);
    /** Also the last ones: the car drives on along its road until it is on the new route. */
    let known: LatLngPoint[][] = [];
    const give = (car: LatLngPoint) => {
      known = [path, ...roads, ...known].slice(0, 12);
      const node = junctionAhead(car, before);
      const points = [car, place(node), ...wander(node, 15 + Math.floor(random() * 20)).map(place)];
      const route = routeOf(++revision, points);
      path = decodePolyline(route.encodedPolyline);
      simulator.follow(route);
    };
    give(simulator.current());

    const find = ({ position, ahead }: RoadQuestion) => {
      const kind = random();
      if (kind < 0.1) return Promise.reject(new Error('down'));
      if (kind < 0.3) return Promise.resolve([]);
      roads = [1, 2, 3, 4].map(() => {
        const follows = 1 + Math.floor(random() * 4);
        const nodes = ahead.slice(1, 1 + follows);
        const [n, e] = metres(nodes.at(-1) ?? position);
        const from: Node = [Math.round(n / BLOCK_M), Math.round(e / BLOCK_M)];
        const walk = wander(from, 1 + Math.floor(random() * 6)).map(place);
        return [position, ...nodes, ...walk];
      });
      return Promise.resolve(roads);
    };
    const seen = {
      turns: 0,
      reroutes: 0,
      returns: 0,
      noRoad: 0,
      worstM: 0,
      stood: 0,
      soonest: Infinity,
    };
    simulator.onNoRoad = () => (seen.noRoad += 1);
    let [offRoute, reroutedAt] = [0, -Infinity];
    /** The place that a new route is computed from. */
    let coming: LatLngPoint | null = null;
    let wasOff = false;
    let down = false;
    for (let i = 0; i < samples; i++) {
      if (random() < 0.02) down = !down;
      const lastSpeed = simulator.speed;
      if (random() < 0.05) simulator.speed = pick([1, 3, 5, 10]);
      if (random() < 0.01) simulator.dropQuestion();
      if (!simulator.turning && random() < 0.4) await simulator.askWrongTurn(find);
      vi.advanceTimersByTime(3_000);
      const old = simulator.current();
      // In between, too: on a road, and never faster than the speed says.
      let last = old;
      let still = 0;
      for (let ms = 0; ms < 3_000; ms += 100) {
        simulator.drive(100);
        const now = simulator.current();
        const offM = Math.min(
          ...[path, ...roads, ...known].map((road) => distanceToPathMeters(now, road)),
        );
        seen.worstM = Math.max(seen.worstM, offM);
        const movedM = apart(last, now);
        expect(movedM).toBeLessThan(1.4 * Math.max(lastSpeed, simulator.speed) + 0.01);
        const end = path.at(-1) ?? now;
        const canStand = apart(now, end) < 2 || ms < 1_000;
        // Where it turns around, one frame can end where it began, but not two.
        still = !canStand && movedM < 0.05 ? still + 1 : 0;
        if (still > 1) seen.stood += 1;
        last = now;
      }
      const fix = simulator.sample();
      for (let k = 0; k < 5; k++) await Promise.resolve();
      if (apart(old, fix) > 1) before = old;

      if (simulator.turn === 'taken' && !wasOff) seen.turns += 1;
      if (wasOff && !(simulator.turn === 'taken')) seen.returns += 1;
      wasOff = simulator.turn === 'taken';
      if (coming) {
        // The answer to a reroute comes one sample later. The car has driven on meanwhile.
        const asked = coming;
        coming = null;
        // As the server does it: no new route for a car that is back on this one.
        if (!down && distanceToPathMeters(fix, path) > 50) {
          seen.reroutes += 1;
          give(asked);
          expect(apart(simulator.current(), fix)).toBeLessThan(0.01);
          wasOff = false;
          offRoute = 0;
          continue;
        }
      }
      offRoute = distanceToPathMeters(fix, path) > 50 ? offRoute + 1 : 0;
      if (offRoute >= 3 && i - reroutedAt >= 10) {
        seen.soonest = Math.min(seen.soonest, i - reroutedAt);
        [coming, reroutedAt] = [fix, i];
      }
      const end = path.at(-1) ?? fix;
      if (!(simulator.turn === 'taken') && apart(fix, end) < 12) give(fix); // Continue at a stop
    }
    return seen;
  }

  it.each([1, 2, 3, 4])(
    'is on the route or on a returned road in every sample, drive %s',
    async (seed) => {
      const seen = await longDrive(seed, 1_500);
      expect(seen.worstM).toBeLessThan(2);
      expect(seen.stood).toBe(0);
      expect(seen.turns).toBeGreaterThan(15);
      expect(seen.reroutes).toBeGreaterThan(8);
      expect(seen.returns).toBeGreaterThan(2);
      expect(seen.soonest).toBe(10); // a second turn had to wait for the 30 s
    },
  );
});

describe('the simulator in the app', () => {
  afterEach(() => {
    unmountApp();
    vi.restoreAllMocks();
  });

  it('is labelled, replaces the GPS and posts to the same endpoint', async () => {
    const device = fakeDevice();
    device.geolocation.getCurrentPosition.mockImplementation((ok: PositionCallback) =>
      ok({ coords: { latitude: first.lat, longitude: first.lng } } as GeolocationPosition),
    );
    const server = fakeServer('active');
    server.nav = { ...server.nav, route: drive() };
    mountApp();
    await openTrip('Open navigation');
    await vi.waitFor(async () => {
      await pass(50);
      expect(text()).toContain('Simulated GPS');
    });
    expect(device.geolocation.watchPosition).not.toHaveBeenCalled();
    addStyles();
    const box = document.querySelector('input[type=checkbox]');
    expect(box && getComputedStyle(box).width).toBe('auto'); // not as wide as a text field
    await press('Play');
    await pass(12_100);
    const samples = sent(server, 'location');
    expect(samples.length).toBeGreaterThanOrEqual(4);
    expect(samples.length).toBeLessThanOrEqual(6);
    await press('Pause');
    await pass(3_100);
    const paused = sent(server, 'location').length;
    await pass(9_000);
    expect(sent(server, 'location')).toHaveLength(paused);
  });

  /** In the app on a straight road, with the requests one second behind the simulated drive. */
  async function driving() {
    const start = at(0, 0);
    const device = fakeDevice();
    device.geolocation.getCurrentPosition.mockImplementation((ok: PositionCallback) =>
      ok({ coords: { latitude: start.lat, longitude: start.lng } } as GeolocationPosition),
    );
    const server = fakeServer('active');
    // No position yet, so the drive begins with the route.
    server.nav = { ...server.nav, position: null, route: routeOf(1, [at(0, 0), at(5000, 0)]) };
    const answer = globalThis.fetch;
    let slow = 2;
    const times: number[] = [];
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path.endsWith('/location')) {
        times.push(Date.now());
        slow -= 1;
        if (slow === 0) await new Promise((done) => setTimeout(done, 4_000));
      }
      return answer(path, init);
    });
    mountApp();
    await openTrip('Open navigation');
    await vi.waitFor(async () => {
      await pass(50);
      expect(text()).toContain('Simulated GPS');
    });
    await press('Play');
    const places = () => sent(server, 'location').map(({ body }) => body as LatLngPoint);
    /** Until a position has been made that is not sent yet. */
    const untilWaiting = async () => {
      const before = places().length;
      while (places().length === before) await pass(100);
      await pass(2_300);
    };
    await pass(12_000);
    /** Every request at least 3 s after the one before it. */
    const spaced = () => times.slice(1).every((time, i) => time - (times[i] ?? 0) >= 3_000);
    return { server, places, untilWaiting, spaced };
  }
  /** Gives the app a new route, as the server does with an answer to a position. */
  async function reroute(app: Awaited<ReturnType<typeof driving>>, points: LatLngPoint[]) {
    let bring: () => void = () => undefined;
    const next = { ...app.server.nav, routeRevision: 2, route: routeOf(2, points) };
    app.server.onGet = () =>
      new Promise((done) => {
        bring = () => done({ ...next, lastSeq: app.places().length + 1 });
      });
    app.server.onSample = (sample) => ({
      ...app.server.nav,
      lastSeq: sample.seq,
      route: undefined,
      rerouting: true,
    });
    await app.untilWaiting();
    app.server.nav = next;
    app.server.onSample = (sample) => ({ ...next, lastSeq: sample.seq, route: undefined });
    return async () => {
      bring();
      await pass();
    };
  }

  it('is never off the new route for three samples after a reroute during a wrong turn', async () => {
    const app = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    questions[0]?.answer([sideRoad(questions[0])]);
    await pass(24_000);
    expect(onRoute(app.places().slice(-1))).toBe(false);
    const car = app.places().at(-1) ?? first;
    // It turns off where the car was when it was asked for. The car has gone on, away from it.
    const points = [car, { ...car, lat: car.lat + 0.03 }];
    const bring = await reroute(app, points);
    const before = app.places().length;
    await bring();
    expect(app.places()).toHaveLength(before);
    await pass(15_000);
    const after = app.places().slice(before);
    expect(after.length).toBeGreaterThanOrEqual(4);
    const road = sideRoad(questions[0]);
    const off = after.map((place) => distanceToPathMeters(place, points));
    for (const place of after) {
      expect(Math.min(...[points, road].map((on) => distanceToPathMeters(place, on)))).toBeLessThan(
        2,
      );
    }
    expect(off.filter((metres) => metres > 50).length).toBeLessThan(3);
    expect(off.at(-1)).toBeLessThan(2);
    expect(app.spaced()).toBe(true);
  });

  it.each(
    [1, 10].flatMap((speed) =>
      ['slow', 'late', 'failed', 'out of order', 'late, with a new route'].map((how) => ({
        speed,
        how,
      })),
    ),
  )('goes on smoothly at $speed x when the answers are $how', async ({ speed, how }) => {
    sessionStorage.setItem('wayfinder.simulator.speed', String(speed));
    const looks: { now: number; place: LatLngPoint }[] = [];
    const realAt = Object.getOwnPropertyDescriptor(GpsSimulator.prototype, 'at')?.value as (
      this: GpsSimulator,
      now: number,
    ) => CarNow;
    vi.spyOn(GpsSimulator.prototype, 'at').mockImplementation(function (this: GpsSimulator, now) {
      const seen = realAt.call(this, now);
      looks.push({ now, place: seen.place });
      return seen;
    });
    const app = await driving();
    // The server knows a place of the car by now, so it is on the map.
    app.server.nav = { ...app.server.nav, position: { ...at(100, 0), accuracyM: 8 } };
    await pass(4_000);
    const inTime = globalThis.fetch;
    let count = 0;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await inTime(path, init);
      if (!path.endsWith('/location')) return answer;
      count += 1;
      const wait = { slow: 2_000, late: count % 3 === 0 ? 7_000 : 100 }[how.split(',')[0] ?? ''];
      if (wait) await new Promise((done) => setTimeout(done, wait));
      if (how !== 'failed' || count % 3 === 0) return answer;
      if (count % 3 === 1) throw new TypeError('Failed to fetch');
      return refusal(500, 'internal_error');
    });
    if (how === 'out of order') {
      // Every second answer is an old one, from another place and another route.
      app.server.onSample = (sample) =>
        sample.seq % 2 === 0
          ? { ...app.server.nav, lastSeq: sample.seq, route: undefined }
          : {
              ...app.server.nav,
              position: { ...at(0, 300), accuracyM: 8 },
              lastSeq: sample.seq - 3,
              routeRevision: 0,
              offRoute: true,
              route: undefined,
            };
    }
    looks.length = 0;
    const before = app.places().length;
    if (how.endsWith('new route')) {
      await (
        await reroute(app, [at(0, 0), at(5000, 0)])
      )();
    }
    await pass(15_000);

    expect(looks.length).toBeGreaterThan(15 * 50); // for every frame
    for (const [i, { now, place }] of looks.entries()) {
      const last = looks[i - 1];
      if (!last || now === last.now) continue;
      const mps = exactHaversineMeters(last.place, place) / ((now - last.now) / 1000);
      expect(place.lat).toBeGreaterThan(last.place.lat);
      expect(mps).toBeGreaterThan(14 * speed - 0.5);
      expect(mps).toBeLessThan(14 * speed + 0.5);
    }
    const posted = app.places().slice(before);
    expect(posted.length).toBeGreaterThanOrEqual(2);
    // The car really was at each place, and most were not old when they were sent.
    const begin = looks[0]?.place ?? at(0, 0);
    for (const { lat, lng } of posted.filter((place) => place.lat >= begin.lat)) {
      expect(looks.some(({ place }) => place.lat === lat && place.lng === lng)).toBe(true);
    }
    expect(app.spaced()).toBe(true);
  });

  it('sends nothing extra with the route of a refresh', async () => {
    const app = await driving();
    const bring = await reroute(app, [at(0, 0), at(5000, 0)]);
    const before = app.places().length;
    await bring();
    expect(app.places()).toHaveLength(before);
    await pass(12_000);
    expect(app.places().length - before).toBeLessThanOrEqual(5);
    expect(app.spaced()).toBe(true);
  });

  it('sends nothing extra with the route of Continue', async () => {
    const app = await driving();
    app.server.onSample = (sample) => {
      app.server.nav = { ...app.server.nav, revision: 3, arrived: true, lastSeq: sample.seq };
      return { ...app.server.nav, route: undefined };
    };
    await app.untilWaiting();
    const follow = vi.spyOn(GpsSimulator.prototype, 'follow');
    const before = app.places().length;
    await press('Continue to next stop');
    expect(follow).toHaveBeenCalledTimes(1);
    expect(app.places()).toHaveLength(before);
    await pass(6_000);
    expect(app.spaced()).toBe(true);
  });

  it.each([
    ['no longer exists', 'This trip no longer exists.', () => refusal(404, 'trip_not_found')],
    [
      'is completed',
      'Trip completed.',
      () => view({ status: 'completed', revision: 9, nextStop: null, eta: null }),
    ],
  ])('stops for good when the trip %s, also while it looks for a road', async (_, said, end) => {
    const { server } = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    expect(questions).toHaveLength(1);
    server.onSample = end;
    await pass(4_000);
    expect(text()).toContain(said);
    expect(text()).not.toContain('Simulated GPS');
    const before = server.requests.length;
    await pass(10 * 60_000);
    expect(server.requests).toHaveLength(before);
    expect(questions).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends nothing for a new route while it is paused', async () => {
    const app = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    questions[0]?.answer([sideRoad(questions[0])]);
    await pass(24_000);
    const car = app.places().at(-1) ?? first;
    const bring = await reroute(app, [{ ...car, lat: car.lat + 0.002 }, at(5000, 3000)]);
    await press('Pause');
    await pass(4_000); // the one that was waiting goes out, as before
    const before = app.places().length;
    await bring();
    await pass(12_000);
    expect(app.places()).toHaveLength(before);
    await press('Play'); // more than 3 s after the last one, so the next one goes at once
    await pass(100);
    expect(app.places()).toHaveLength(before + 1);
    await pass(2_800);
    expect(app.places()).toHaveLength(before + 1);
  });

  it('takes the first step at once, and never two within 3 s, however often Play is pressed', async () => {
    const app = await driving();
    await press('Pause');
    await pass(10_000);
    let before = app.places().length;
    await press('Play');
    await pass(10);
    expect(app.places()).toHaveLength(before + 1);
    for (let i = 0; i < 40; i++) {
      await press(i % 2 === 0 ? 'Pause' : 'Play');
      await pass(130);
    }
    expect(app.spaced()).toBe(true);
    // 5.2 s of clicks: at most one more.
    expect(app.places().length - before).toBeLessThanOrEqual(2);
    before = app.places().length;
    await pass(12_000);
    expect(app.places().length - before).toBeGreaterThanOrEqual(3);
    expect(app.places().length - before).toBeLessThanOrEqual(4);
    expect(app.spaced()).toBe(true);
  });

  it('comes as soon as the 3 s are over when the last position was sent less than 3 s ago', async () => {
    const app = await driving();
    let before = app.places().length;
    while (app.places().length === before) await pass(10);
    before = app.places().length;
    await press('Pause');
    await pass(1_000);
    await press('Play');
    await pass(1_900);
    expect(app.places()).toHaveLength(before);
    await pass(120);
    expect(app.places()).toHaveLength(before + 1);
  });

  it('drives a wrong turn at 10x: a reroute after 12 s, and a line while it is slower', async () => {
    const app = await driving();
    const line = () => text().includes('Slower during the wrong turn');
    const questions = roads();
    const select = document.querySelector<HTMLSelectElement>('.wf-sim select');
    if (!select) throw new Error('no speed');
    act(() => {
      select.value = '10';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    let before = app.places().length;
    while (app.places().length === before) await pass(10);
    expect(line()).toBe(false);
    await press('Wrong turn (simulated)');
    // The answer after 0.3 s, as on the real app.
    await pass(300);
    const [question] = questions;
    const { position } = question?.body as { position: LatLngPoint };
    const m = (position.lat - first.lat) * 111_195;
    question?.answer([[position, at(m + 200, 0), at(m + 200, -700)]]);
    before = app.places().length;
    let passed = 300;
    const off = () => app.places().filter((place) => !onRoute([place])).length;
    while (off() < 3) {
      await pass(100);
      passed += 100;
      // On every step of this turn: the junction is nearer than a step, the side road shorter.
      expect(line()).toBe(app.places().length > before);
      if (passed > 20_000) throw new Error('no three samples');
    }
    expect(passed).toBeLessThanOrEqual(12_200);
    await pass(120_000);
    expect(hasButton('Wrong turn (simulated)')).toBe(true);
    expect(line()).toBe(false);
    expect(app.spaced()).toBe(true);
  });

  it('sends its position in time, also while the answer about a road is on its way', async () => {
    const app = await driving();
    const questions = roads();
    let before = app.places().length;
    while (app.places().length === before) await pass(10);
    await pass(2_800);
    before = app.places().length;
    await press('Wrong turn (simulated)');
    await pass(400);
    expect(app.places()).toHaveLength(before + 1);
    questions[0]?.answer([sideRoad(questions[0])]);
    await pass(100);
    expect(hasButton('Wrong turn coming… (simulated)')).toBe(true);
    expect(app.places()).toHaveLength(before + 1);
    expect(app.spaced()).toBe(true);
  });

  /** The road service, whose answer the test controls. */
  function roads() {
    const questions: { body: unknown; answer: (roads: LatLngPoint[][]) => void }[] = [];
    const others = globalThis.fetch;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (path !== '/dev/wrong-turn') return others(path, init);
      return new Promise<Response>((done) => {
        const answer = (roads: LatLngPoint[][]) => done(Response.json({ roads }));
        questions.push({ body: JSON.parse(init?.body as string), answer });
      });
    });
    return questions;
  }
  /** From where the car was asked about: 200 m on the route, then a road to the west. */
  const sideRoad = (question: { body: unknown } | undefined) => {
    const { position } = question?.body as { position: LatLngPoint };
    const north = (position.lat - first.lat) * 111_195;
    return [position, at(north + 200, 0), at(north + 200, -500)];
  };
  const onRoute = (places: LatLngPoint[]) =>
    places.every((place) => distanceToPathMeters(place, [at(0, 0), at(5000, 0)]) < 2);

  it('says that a wrong turn is coming, drives the real road, and says when it is over', async () => {
    const app = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    expect(hasButton('Looking for a side road…')).toBe(true);
    const road = sideRoad(questions[0]);
    questions[0]?.answer([road]);
    await pass(100);
    await press('Wrong turn coming… (simulated)'); // nothing more happens
    expect(questions).toHaveLength(1);
    await pass(9_000);
    expect(hasButton('Wrong turn coming… (simulated)')).toBe(true);
    await pass(12_000);
    expect(hasButton('On the wrong road (simulated)')).toBe(true);
    const off = app.places().filter((place) => !onRoute([place]));
    expect(off.length).toBeGreaterThanOrEqual(2);
    for (const place of off) expect(distanceToPathMeters(place, road)).toBeLessThan(2);
    await pass(90_000);
    expect(hasButton('Wrong turn (simulated)')).toBe(true);
    for (const place of app.places()) {
      if (!onRoute([place])) expect(distanceToPathMeters(place, road)).toBeLessThan(2);
    }
    expect(onRoute(app.places().slice(-1))).toBe(true);
    expect(questions).toHaveLength(1);
    expect(app.spaced()).toBe(true);
  });

  it('drives on when the answer takes longer than 3 s, and asks again further on', async () => {
    const app = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    await pass(3_100);
    questions[0]?.answer([sideRoad(questions[0])]); // too late
    await pass(2_800);
    expect(questions).toHaveLength(1);
    expect(hasButton('Looking for a side road…')).toBe(true);
    for (let i = 0; i < 31 && questions.length < 2; i++) await pass(100);
    expect(questions).toHaveLength(2);
    expect(onRoute(app.places())).toBe(true);
    const road = sideRoad(questions[1]);
    questions[1]?.answer([road]);
    await pass(21_000);
    expect(hasButton('On the wrong road (simulated)')).toBe(true);
    for (const place of app.places()) {
      if (!onRoute([place])) expect(distanceToPathMeters(place, road)).toBeLessThan(2);
    }
  });

  it('says for a few seconds that there is no road, and drives on', async () => {
    const app = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    const sorry = 'No side road here. Try again further on.';
    for (let i = 0; i < 60 && !hasButton(sorry); i++) {
      expect(hasButton('Looking for a side road…')).toBe(true);
      questions.at(-1)?.answer([]);
      await pass(1_000);
    }
    expect(questions).toHaveLength(MAX_TRIES);
    expect(hasButton(sorry)).toBe(true);
    await pass(3_000);
    expect(hasButton(sorry)).toBe(true);
    await pass(3_000);
    expect(hasButton('Wrong turn (simulated)')).toBe(true);
    expect(questions).toHaveLength(MAX_TRIES);
    expect(onRoute(app.places())).toBe(true);
  });

  it('is cancelled by a press while it looks, and can start again', async () => {
    const app = await driving();
    const questions = roads();
    await press('Wrong turn (simulated)');
    await press('Looking for a side road…');
    expect(hasButton('Wrong turn (simulated)')).toBe(true);
    questions[0]?.answer([sideRoad(questions[0])]);
    await pass(30_000);
    expect(questions).toHaveLength(1);
    expect(onRoute(app.places())).toBe(true);
    await press('Wrong turn (simulated)');
    expect(questions).toHaveLength(2);
    expect(hasButton('Looking for a side road…')).toBe(true);
  });

  it.each(['Pause', 'Mark as arrived', 'the end of the trip', 'a new route', 'Continue'])(
    'drops an answer that comes after: %s',
    async (what) => {
      const app = await driving();
      const questions = roads();
      const step = vi.spyOn(GpsSimulator.prototype, 'sample');
      const arrive = async () => {
        await press('Mark as arrived');
        await press('Mark as arrived'); // in the dialog
      };
      if (what === 'Continue') await arrive();
      await press('Wrong turn (simulated)');
      if (what === 'Continue') await press('Continue to next stop');
      if (what === 'Pause') await press('Pause');
      if (what === 'Mark as arrived') await arrive();
      if (what === 'the end of the trip') {
        await press('More trip actions');
        await press('Cancel trip');
        await press('Yes, cancel trip');
      }
      if (what === 'a new route') {
        const next = { routeRevision: 2, route: routeOf(2, [at(0, 0), at(5000, 0)]) };
        app.server.onSample = (sample) => ({ ...app.server.nav, ...next, lastSeq: sample.seq });
        await pass(2_900);
      }
      const before = app.places().length;
      questions[0]?.answer([sideRoad(questions[0])]);
      await pass(100);
      if (what === 'the end of the trip') {
        step.mockClear();
        await pass(30_000);
        expect(step).not.toHaveBeenCalled();
        expect(app.places()).toHaveLength(before);
      } else {
        expect(hasButton('Wrong turn (simulated)')).toBe(true);
        if (what === 'Pause') await press('Play');
        await pass(30_000);
        expect(app.places().length).toBeGreaterThan(before);
        // The route after Continue is somewhere else.
        if (what !== 'Continue') expect(onRoute(app.places())).toBe(true);
      }
      expect(questions).toHaveLength(1);
    },
  );
});
