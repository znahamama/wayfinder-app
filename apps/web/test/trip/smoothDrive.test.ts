// A whole trip of the simulated car, frame by frame, with the server's part played by the test: a wrong
// turn on a side road, the new route, Pause, a stop, Continue and the end.
import { describe, expect, it } from 'vitest';
import { distanceToPathMeters, exactHaversineMeters, type LatLngPoint } from '@wayfinder/shared';
import { GpsSimulator } from '../../src/gpsSimulator';
import { turnBetween } from '../../src/trip/drivingView';
import { bearing } from '../../src/trip/routeProgress';
import { at, metres, roadOf } from './tripMapHelpers';

const station = at(2500, 1200);
const destination = at(4000, 1200);
const toStation = [at(2500, 0), station, destination];
const apart = exactHaversineMeters;

/** Frames as a browser gives them: mostly 60 a second, some late, and now and then a long one. */
function* frameTimes(): Generator<number> {
  let seed = 7;
  for (;;) {
    seed = (seed * 16_807) % 2_147_483_647;
    const luck = seed / 2_147_483_647;
    yield luck < 0.005 ? 350 : luck < 0.1 ? 50 : 16.7;
  }
}

async function trip(speed: number) {
  const car = new GpsSimulator(at(0, 0));
  car.speed = speed;
  const first = [at(0, 0), ...toStation];
  const roads: LatLngPoint[][] = [first];
  car.follow(roadOf(1, first, [station, destination]));

  const events: string[] = [];
  let side: LatLngPoint[] = [];
  let [now, playing, goes, sampledAt] = [0, true, 0, 0];
  let [offRoute, stoodFor, pausedAt] = [0, 0, 0];
  let newRouteAt = Infinity;
  let asked: LatLngPoint | null = null;
  let last = car.at(now);
  let course: number | null = null;
  const seen = { slowest: Infinity, fastest: 0, offRoadM: 0, turned: 0, offAfter: 0, frames: 0 };
  car.play(now);

  for (const ms of frameTimes()) {
    now += ms;
    const next = car.at(now);
    const seconds = ms / 1000;
    const movedM = apart(last.place, next.place);
    const mps = movedM / seconds;
    const goal = events.includes('continue') ? destination : station;
    const isThere = apart(next.place, goal) < 1.5; // a drawn route is exact to about a metre
    seen.frames += 1;

    // Never a jump, and no change of the speed that is not gentle.
    expect(movedM).toBeLessThanOrEqual(14 * speed * seconds + 0.01);
    if (playing && !isThere) {
      expect(Math.abs(next.speed - last.speed)).toBeLessThan(1.6 * 14 * speed * seconds + 0.01);
      expect(next.speed).toBeLessThanOrEqual(14 * speed + 0.01);
    }
    // Never a standstill, but at the stop and in the first moment after Play.
    if (playing && !isThere) {
      expect(movedM).toBeGreaterThan(0);
      if (now - goes > 1_000) seen.slowest = Math.min(seen.slowest, mps);
    }
    seen.fastest = Math.max(seen.fastest, mps);
    // Never backwards. No road of this trip turns around.
    if (movedM > 0.05) {
      const to = bearing(last.place, next.place);
      if (course !== null) seen.turned = Math.max(seen.turned, Math.abs(turnBetween(course, to)));
      course = to;
    }
    if (next.revision === last.revision) expect(next.along).toBeGreaterThanOrEqual(last.along);
    seen.offRoadM = Math.max(
      seen.offRoadM,
      Math.min(...roads.map((road) => distanceToPathMeters(next.place, road))),
    );
    last = next;

    if (now - sampledAt >= 3_000 && playing) {
      sampledAt = now;
      const fix = car.sample();
      const off = distanceToPathMeters(fix, roads.at(-1) ?? []) > 50;
      offRoute = off ? offRoute + 1 : 0;
      if (off && events.includes('new route')) seen.offAfter += 1;
      if (offRoute === 3 && !asked) {
        asked = fix;
        newRouteAt = now + 1_500;
        events.push('off route');
      }
    }
    if (now > 3_000 && side.length === 0) {
      await car.askWrongTurn(({ position }) => {
        const { east } = metres(position);
        const corners = [at(east + 100, 0), at(east + 100, 300), at(east + 600, 300)];
        side = [position, ...corners];
        roads.push(side, first);
        return Promise.resolve([side]);
      });
      events.push('wrong turn');
    }
    if (asked && now >= newRouteAt) {
      newRouteAt = Infinity;
      const [, , corner = station, end = station] = side;
      const back = at(metres(end).east, 0);
      const isPast = metres(asked).north > 299;
      const route = [asked, ...(isPast ? [] : [corner]), end, back, ...toStation];
      roads.push(route);
      car.follow(roadOf(2, route, [station, destination]));
      events.push('new route');
      pausedAt = now + 4_000;
    }
    if (pausedAt > 0 && now >= pausedAt && playing) {
      car.pause(now);
      [playing, pausedAt] = [false, now];
      events.push('pause');
    } else if (!playing) {
      if (now - pausedAt > 200) expect(next.speed).toBe(0);
      if (now - pausedAt > 2_500) {
        car.play(now);
        [playing, pausedAt, goes] = [true, 0, now];
        events.push('play');
      }
    }
    stoodFor = isThere && movedM === 0 ? stoodFor + ms : 0;
    if (stoodFor > 3_000) {
      if (goal === destination) break;
      const route = [station, destination];
      roads.push(route);
      car.follow(roadOf(3, route));
      [goes, stoodFor] = [now, 0];
      events.push('continue');
    }
    if (now > 900_000) throw new Error(`not at the end: ${events.join(', ')}`);
  }
  return { events, seen };
}

describe('a whole trip of the simulated car', () => {
  it.each([1, 3, 5, 10])('never stops, jumps, or leaves its road at %ix', async (speed) => {
    const { events, seen } = await trip(speed);
    expect(events).toEqual([
      ...['wrong turn', 'off route', 'new route', 'pause', 'play', 'continue'],
    ]);
    expect(seen.frames).toBeGreaterThan(1_000);
    // A second after Play it is at 1x at the least, and stays so up to the last metre before a stop.
    expect(seen.slowest).toBeGreaterThan(3);
    expect(seen.fastest).toBeGreaterThan(14 * speed - 0.5);
    expect(seen.offRoadM).toBeLessThan(1.5);
    expect(seen.turned).toBeLessThan(100); // a corner, and never back
    expect(seen.offAfter).toBe(0); // the server never calls it off the new route
  });
});
