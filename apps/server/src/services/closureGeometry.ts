// Does a route keep clear of a closed stretch of road? Pure geometry: the closed part and the routes
// are lines, and nothing here knows about traffic, junctions or Google. The three limits come from
// measurements on real routes (docs/DECISIONS.md, "A way round a closed road").
import type { LatLngPoint, Track } from '@wayfinder/shared';
import { bearing, pointAt, trackOf } from '@wayfinder/shared';
import { distanceToPathMeters, exactHaversineMeters } from '../maps/geo.js';

/** A route is off the closed part when it comes no closer than this. */
export const CLEAR_M = 25;
/** The first and the last metres of the closed part, where a way round leaves and joins the road. */
export const END_M = 30;
/** There it may come near or cross, but not go along the closed road for longer than this. */
export const ALONG_END_M = 10;
/** Shorter than this, a closed part would be little more than its two ends. */
export const MIN_CLOSED_M = 100;

const LOOK_EVERY_M = 5;
/** Two drawings of the same road differ by less. */
const SAME_ROAD_M = 8;
/** A route that goes back over itself: the two directions are drawn this close together. */
const SAME_WAY_BACK_M = 12;
/** Shorter ones are sharp corners. Google's own U-turns are looked at too. */
const MIN_DEAD_END_M = 30;
/** Two finds this close together are one dead end. */
const ONE_DEAD_END_M = 60;

/** From and to: metres from the start of a route. */
export interface Span {
  fromM: number;
  toM: number;
}

interface Look {
  atM: number;
  point: LatLngPoint;
}

/** One point every 5 m, and the last one. */
function looksAlong(track: Track, fromM = 0, toM = track.length): Look[] {
  const looks: Look[] = [];
  for (let atM = fromM; atM < toM; atM += LOOK_EVERY_M) {
    const point = pointAt(track, atM);
    if (point) looks.push({ atM, point });
  }
  const last = pointAt(track, toM);
  if (last) looks.push({ atM: toM, point: last });
  return looks;
}

/** The stretch of a route from `fromM` to `toM`. */
export function stretchOf(track: Track, { fromM, toM }: Span): LatLngPoint[] {
  const [a, b] = [pointAt(track, fromM), pointAt(track, toM)];
  if (!a || !b) return [];
  const between = track.points.filter((_, i) => {
    const at = track.metres[i] ?? 0;
    return at > fromM && at < toM;
  });
  return [a, ...between, b];
}

/**
 * Where a route goes through the closed part, in either direction: both sides of the road are
 * closed. Empty when the route keeps clear of it.
 */
export function conflictsWith(route: Track, closed: readonly LatLngPoint[]): Span[] {
  const road = trackOf(closed);
  const middle = pointAt(road, road.length / 2);
  if (!middle || route.points.length === 0) return [];
  // Nothing further away than this can be near any part of it.
  const reachM = road.length / 2 + CLEAR_M;
  const near = looksAlong(route).filter(
    ({ point }) => exactHaversineMeters(point, middle) <= reachM,
  );
  if (near.length === 0) return [];
  const inner = stretchOf(road, { fromM: END_M, toM: road.length - END_M });
  // Up to the last look before the inner part, which has a rule of its own.
  const endM = END_M - LOOK_EVERY_M;
  const ends = [
    stretchOf(road, { fromM: 0, toM: endM }),
    stretchOf(road, { fromM: road.length - endM, toM: road.length }),
  ].filter((end) => isDrivenAlong(end, route));
  return spansOf(
    near.filter(
      ({ point }) =>
        distanceToPathMeters(point, inner) < CLEAR_M ||
        ends.some((end) => distanceToPathMeters(point, end) < SAME_ROAD_M),
    ),
  );
}

/** Along it, and not only across: how much of the end the route is on, not how long it is there. */
function isDrivenAlong(end: readonly LatLngPoint[], { points }: Track): boolean {
  const on = looksAlong(trackOf(end)).filter(
    ({ point }) => distanceToPathMeters(point, points) < SAME_ROAD_M,
  );
  const [first, last] = [on[0], on.at(-1)];
  return first !== undefined && last !== undefined && last.atM - first.atM > ALONG_END_M;
}

function spansOf(looks: readonly Look[]): Span[] {
  const spans: Span[] = [];
  for (const { atM } of looks) {
    const last = spans.at(-1);
    if (last && atM - last.toM <= 2 * LOOK_EVERY_M) last.toM = atM;
    else spans.push({ fromM: atM, toM: atM });
  }
  return spans;
}

/** The first metre at which the route is no longer on the other one. Its length when it always is. */
export function leavesAt(route: Track, other: Track): number {
  const left = looksAlong(route).find(
    ({ point }) => distanceToPathMeters(point, other.points) >= CLEAR_M,
  );
  return left?.atM ?? route.length;
}

/** Where a route drives into a road and back out the same way. `fromM` is where it goes in. */
export interface DeadEnd {
  fromM: number;
  turnsAtM: number;
}

export function deadEndsIn(route: Track, { fromM, toM }: Span): DeadEnd[] {
  const looks = looksAlong(route, fromM, toM);
  const found: DeadEnd[] = [];
  looks.forEach(({ atM }, i) => {
    let steps = 0;
    for (;;) {
      const [before, after] = [looks[i - steps - 1], looks[i + steps + 1]];
      if (!before || !after) break;
      if (exactHaversineMeters(before.point, after.point) >= SAME_WAY_BACK_M) break;
      steps += 1;
    }
    const deepM = steps * LOOK_EVERY_M;
    if (deepM < MIN_DEAD_END_M) return;
    const last = found.at(-1);
    const deadEnd = { fromM: atM - deepM, turnsAtM: atM };
    if (!last || atM - last.turnsAtM >= ONE_DEAD_END_M) found.push(deadEnd);
    else if (deepM > last.turnsAtM - last.fromM) Object.assign(last, deadEnd);
  });
  return found;
}

/** A route is back at the same place when it comes this near to it again. */
const SAME_PLACE_M = 25;
/** Once round a roundabout is shorter, and round a block is longer. */
const MIN_LOOP_M = 200;
/** So far from where two roads cross, the route still belongs to that crossing. */
const CROSSING_M = 100;
/** A road that bends less than this goes straight on. */
const STRAIGHT_DEG = 35;

/**
 * Where a route leaves a place and comes back to it after it has passed `point`, for example round
 * a block. The two ways need not be on one street, so this is no dead end. The widest one counts.
 * Null when there is none. A route that only crosses its own way is none: see `isCrossing`.
 */
export function loopAround(route: Track, { fromM, toM }: Span, point: LatLngPoint): Span | null {
  const looks = looksAlong(route, fromM, toM);
  const away = looks.map((look) => exactHaversineMeters(look.point, point));
  const passed = away.indexOf(Math.min(...away));
  // More than the limit to the north or south is too far, whatever the east says. Cheap to check.
  const nearLat = SAME_PLACE_M / 111_000;
  const pairs: Span[] = [];
  for (const before of looks.slice(0, passed + 1)) {
    for (const after of looks.slice(passed)) {
      if (after.atM - before.atM < MIN_LOOP_M) continue;
      if (Math.abs(before.point.lat - after.point.lat) > nearLat) continue;
      if (exactHaversineMeters(before.point, after.point) < SAME_PLACE_M) {
        pairs.push({ fromM: before.atM, toM: after.atM });
      }
    }
  }
  pairs.sort((a, b) => b.toM - b.fromM - (a.toM - a.fromM));
  const crossings: Span[] = [];
  for (const pair of pairs) {
    const isKnown = crossings.some(
      (c) => Math.abs(c.fromM - pair.fromM) < CROSSING_M && Math.abs(c.toM - pair.toM) < CROSSING_M,
    );
    if (isKnown) continue;
    if (!isCrossing(route, pair)) return pair;
    crossings.push(pair);
  }
  return null;
}

/**
 * The route goes straight through the place both times, on two different roads: a bridge, a ramp
 * that turns under its own road, or a crossing where the way round comes by a second time. Turning
 * there may not be possible, so the way between is not called needless.
 */
function isCrossing(route: Track, { fromM, toM }: Span): boolean {
  // The two ways are nearest to each other where they cross.
  const [first, second] = [looksAlong(route, fromM, fromM + 60), looksAlong(route, toM - 60, toM)];
  let nearest = { metres: Infinity, a: fromM, b: toM };
  for (const { atM: a, point } of first) {
    for (const { atM: b, point: other } of second) {
      const metres = exactHaversineMeters(point, other);
      if (metres < nearest.metres) nearest = { metres, a, b };
    }
  }
  const [one, two] = [straightThrough(route, nearest.a), straightThrough(route, nearest.b)];
  if (one === null || two === null) return false;
  const angle = turnBetween(one, two);
  return angle > STRAIGHT_DEG && angle < 180 - STRAIGHT_DEG;
}

/** The direction of a route that does not turn at `atM`. Null when it does. */
function straightThrough(route: Track, atM: number): number | null {
  const [a, b, c, d] = [-30, -5, 5, 30].map((m) => pointAt(route, Math.max(0, atM + m)));
  if (!a || !b || !c || !d) return null;
  return turnBetween(bearing(a, b), bearing(c, d)) < STRAIGHT_DEG ? bearing(a, d) : null;
}

/** 0 to 180 degrees. */
function turnBetween(a: number, b: number): number {
  const degrees = Math.abs(a - b) % 360;
  return Math.min(degrees, 360 - degrees);
}

/** The first of these that is far enough from the route, or else the furthest. */
const ASIDE_M = [300, 250, 350, 400];
const ASIDE_CLEAR_M = 200;

/** A point to the left (-1) or to the right (1) of the middle of the closed part. */
export function besideClosed(
  closed: readonly LatLngPoint[],
  side: -1 | 1,
  route: Track,
): LatLngPoint | null {
  const road = trackOf(closed);
  const half = road.length / 2;
  const [at, a, b] = [half, half - 20, half + 20].map((atM) => pointAt(road, atM));
  if (!at || !a || !b) return null;
  const shrink = Math.cos((at.lat * Math.PI) / 180);
  const sideways = Math.atan2((b.lng - a.lng) * shrink, b.lat - a.lat) + (side * Math.PI) / 2;
  const options = ASIDE_M.map((metres) => {
    const degrees = metres / 111_195;
    return {
      lat: at.lat + Math.cos(sideways) * degrees,
      lng: at.lng + (Math.sin(sideways) * degrees) / shrink,
    };
  });
  const clearance = options.map((point) => distanceToPathMeters(point, route.points));
  const wanted = Math.min(ASIDE_CLEAR_M, Math.max(...clearance));
  return options[clearance.findIndex((metres) => metres >= wanted)] ?? null;
}
