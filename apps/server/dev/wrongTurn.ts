// Development only, like the rest of dev/: real roads for the simulated wrong turn. It aims beside
// the route ahead of the car, asks maps for the way there, and judges what comes back. Positions
// are used for the request that brought them and for nothing else.
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import { decodePolyline, type LatLngPoint } from '@wayfinder/shared';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { distanceToPathMeters, exactHaversineMeters } from '../src/maps/geo.js';
import type { MapsProvider } from '../src/maps/types.js';

export const MAX_AHEAD_M = 1_000;
export const MAX_AHEAD_POINTS = 300;
/** The browser gives up after 3 s, so an answer after this would be for nobody. */
const ANSWER_WITHIN_MS = 2_800;

/** Beside the route, this far ahead of the car, on both sides: four route calls. */
const AIM_AHEAD_M = [150, 400];
/** An aim is at least this far before the next stop. */
const BEFORE_STOP_M = 50;
/** The first of these that is far enough from all of the route ahead, or else the furthest. */
const ASIDE_M = [300, 250, 350, 400];
const AIM_CLEAR_M = 200;

/** One sample at 1x. The car may drive this far while the answer is on its way. */
const STEP_M = 42;
const LEAVES_BEFORE_M = 600;
/** Closer than this is the route itself: two drawings of one road differ by a few metres. */
const ON_ROUTE_M = 15;
/** The server's limits for off route and for an arrival. */
const CLEAR_M = 50;
const ARRIVAL_M = 40;
/** However the samples fall, three are on a stretch of this length. */
const CLEAR_FOR_M = 3 * STEP_M;
/** A road that runs beside the route for longer than this is no use. */
const CLEAR_WITHIN_M = 200;
/** The server waits 30 s between two reroutes. So long a drive, and three samples, outlast that. */
const LONG_ENOUGH_M = 13 * STEP_M;
/** Long enough for a reroute, also a slow one. */
const DRIVE_ON_M = 700;
const LOOK_EVERY_M = 5;

const Point = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export const WrongTurnRequest = z.strictObject({
  position: Point,
  /** The direction of the route at the car, in degrees from north. */
  heading: z.number().int().min(0).max(359),
  /** The route from the car on. */
  ahead: z
    .array(Point)
    .min(2)
    .max(MAX_AHEAD_POINTS)
    // One metre for the rounding of whoever cut it.
    .refine((path) => lengthOf(path) <= MAX_AHEAD_M + 1, 'must be at most 1 km long'),
  /** How far along `ahead` the next stop is, or its length when the stop is further away. */
  stopM: z
    .number()
    .min(0)
    .max(MAX_AHEAD_M + 1),
});
type WrongTurnRequest = z.infer<typeof WrongTurnRequest>;

export type Refusal =
  | 'turned back'
  | 'too close to the route'
  | 'passes the stop'
  | 'too short'
  | 'no answer'
  | 'too slow'
  | 'rate limited';
/** A road that fits: where it leaves the route, and how long the drive after that is. */
interface Fit {
  leavesAtM: number;
  driveM: number;
}

/** Answers `{roads}`: every road that fits, each from the car on, the best one first. */
export function wrongTurn(maps: MapsProvider, logger: Logger): RequestHandler {
  return async (req, res) => {
    const { position, heading, ahead, stopM } = req.body as WrongTurnRequest;
    const signal = AbortSignal.timeout(ANSWER_WITHIN_MS);
    const found = await Promise.allSettled(
      aims(ahead, stopM).map((location) =>
        maps.computeRoute(
          {
            origin: { location: position, heading },
            intermediates: [],
            destination: { location },
          },
          signal,
        ),
      ),
    );
    const refused: Partial<Record<Refusal, number>> = {};
    const refuse = (why: Refusal) => (refused[why] = (refused[why] ?? 0) + 1);
    const answered: LatLngPoint[][] = [];
    for (const answer of found) {
      if (answer.status === 'rejected') refuse(whyNoAnswer(answer.reason, signal.aborted));
      else if (!answer.value) refuse('no answer');
      else answered.push(decodePolyline(answer.value.encodedPolyline));
    }
    const roads = chooseRoads(answered, ahead, stopM, refuse);
    logger.info({ routeCalls: found.length, roads: roads.length, refused }, 'wrong turn');
    res.json({ roads });
  };
}

function whyNoAnswer(err: unknown, outOfTime: boolean): Refusal {
  if (!(err instanceof ProviderUnavailable)) return 'no answer';
  if (err.reason === 'rate_limited') return 'rate limited';
  return outOfTime || err.reason === 'timeout' ? 'too slow' : 'no answer';
}

/** Points to the left and to the right of the route, at each distance ahead before the stop. */
export function aims(ahead: readonly LatLngPoint[], stopM: number): LatLngPoint[] {
  const reachM = Math.min(stopM, lengthOf(ahead));
  const before = AIM_AHEAD_M.filter((metres) => metres <= reachM - BEFORE_STOP_M);
  return (before.length > 0 ? before : [reachM / 2]).flatMap((at) => {
    const [from, a, b] = [pointAt(ahead, at), pointAt(ahead, at - 20), pointAt(ahead, at + 20)];
    const heading = Math.atan2((b.lng - a.lng) * shrinkAt(a), b.lat - a.lat);
    return [-1, 1].map((side) => {
      const options = ASIDE_M.map((metres) => moved(from, heading + (side * Math.PI) / 2, metres));
      const clearance = options.map((point) => distanceToPathMeters(point, ahead));
      const best = Math.max(...clearance);
      const chosen = clearance.findIndex((metres) => metres >= Math.min(AIM_CLEAR_M, best));
      return options[chosen] ?? from;
    });
  });
}

/**
 * The roads that fit, each up to where the drive on it ends. Those that are long enough for the
 * time between two reroutes come first, and of these the one that leaves the route first.
 */
export function chooseRoads(
  roads: readonly LatLngPoint[][],
  ahead: readonly LatLngPoint[],
  stopM: number,
  refuse: (why: Refusal) => void = () => undefined,
): LatLngPoint[][] {
  const fitting = roads.flatMap((road) => {
    const fit = judge(road, ahead, stopM);
    if (typeof fit !== 'string') return [{ road, ...fit, short: fit.driveM < LONG_ENOUGH_M }];
    refuse(fit);
    return [];
  });
  return fitting
    .sort((a, b) => Number(a.short) - Number(b.short) || a.leavesAtM - b.leavesAtM)
    .map(({ road, leavesAtM }) => cut(road, leavesAtM + DRIVE_ON_M));
}

/** Where `road` leaves the route ahead, or why it is not a wrong turn to drive. */
function judge(
  road: readonly LatLngPoint[],
  ahead: readonly LatLngPoint[],
  stopM: number,
): Fit | Refusal {
  const total = lengthOf(road);
  /** The distance from the route of each point looked at. */
  const looks: { atM: number; asideM: number }[] = [];
  for (let atM = 0; atM < total; atM += LOOK_EVERY_M) {
    looks.push({ atM, asideM: distanceToPathMeters(pointAt(road, atM), ahead) });
  }
  const left = looks.findIndex(({ asideM }) => asideM > ON_ROUTE_M);
  if (left < 0) return 'too close to the route';
  const last = looks[left - 1];
  // It also counts when the road leaves before the answer can be there.
  if (!last || last.atM < STEP_M) return 'turned back';
  // On the route, but not forward: it turned back somewhere before it left.
  const drivenM = alongOf(ahead, pointAt(road, last.atM));
  if (Math.abs(drivenM - last.atM) > ON_ROUTE_M * 2) return 'turned back';
  if (last.atM > LEAVES_BEFORE_M) return 'too close to the route';

  const beside = looks.slice(left);
  const clear = beside.findIndex(({ asideM }) => asideM > CLEAR_M);
  const start = beside[clear];
  if (!start || start.atM - last.atM > CLEAR_WITHIN_M) return 'too close to the route';
  if (beside.slice(0, clear).some(({ asideM }) => asideM <= ON_ROUTE_M)) {
    return 'too close to the route';
  }
  if (total - start.atM < CLEAR_FOR_M) return 'too short';
  const noticedM = start.atM + CLEAR_FOR_M;
  const drive = beside.filter(({ atM }) => atM >= start.atM && atM <= noticedM);
  if (drive.some(({ asideM }) => asideM <= CLEAR_M)) return 'too close to the route';

  const stop = pointAt(ahead, stopM);
  const passes = looks
    .filter(({ atM }) => atM <= noticedM)
    .some(({ atM }) => exactHaversineMeters(pointAt(road, atM), stop) <= ARRIVAL_M);
  // The end of `ahead` is not a stop when the stop is further away, but the route goes on there.
  if (passes) return 'passes the stop';
  const back = beside.find(({ atM, asideM }) => atM > noticedM && asideM <= CLEAR_M);
  return { leavesAtM: last.atM, driveM: (back?.atM ?? total) - last.atM };
}

const shrinkAt = ({ lat }: LatLngPoint) => Math.cos((lat * Math.PI) / 180);

function moved(from: LatLngPoint, heading: number, metres: number): LatLngPoint {
  const degrees = metres / 111_195;
  return {
    lat: from.lat + Math.cos(heading) * degrees,
    lng: from.lng + (Math.sin(heading) * degrees) / shrinkAt(from),
  };
}

function lengthOf(path: readonly LatLngPoint[]): number {
  return path.slice(1).reduce((sum, b, i) => sum + exactHaversineMeters(path[i] ?? b, b), 0);
}

/** The path as far as `metres` along it. */
function cut(path: readonly LatLngPoint[], metres: number): LatLngPoint[] {
  const kept = path.slice(0, 1);
  let left = metres;
  for (const b of path.slice(1)) {
    const a = kept.at(-1) ?? b;
    const lengthM = exactHaversineMeters(a, b);
    if (lengthM >= left) {
      const part = lengthM === 0 ? 0 : Math.max(0, left) / lengthM;
      kept.push({ lat: a.lat + (b.lat - a.lat) * part, lng: a.lng + (b.lng - a.lng) * part });
      return kept;
    }
    kept.push(b);
    left -= lengthM;
  }
  return kept;
}

function pointAt(path: readonly LatLngPoint[], metres: number): LatLngPoint {
  const point = cut(path, metres).at(-1);
  if (!point) throw new Error('an empty path');
  return point;
}

/** How far along the path the point nearest to `point` is, to a few metres. */
function alongOf(path: readonly LatLngPoint[], point: LatLngPoint): number {
  let best = { atM: 0, metres: Infinity };
  for (let atM = 0; atM < lengthOf(path); atM += LOOK_EVERY_M) {
    const metres = exactHaversineMeters(point, pointAt(path, atM));
    if (metres < best.metres) best = { atM, metres };
  }
  return best.atM;
}
