// A way round a closed stretch. Google cannot avoid an area and does not know about the closure, so
// it is asked for the same trip through a point beside the closed part, once on the left and once on
// the right. Code then checks every leg of what comes back. At most 4 requests: when a point leads
// into a dead end or round a block, that side is asked once more, with the point where that begins.
import { decodePolyline, pointAt, stopsAlong, trackOf, type Track } from '@wayfinder/shared';
import { ProviderError } from '../maps/errors.js';
import type { LatLng, Route } from '../maps/types.js';
import {
  besideClosed,
  conflictsWith,
  deadEndsIn,
  leavesAt,
  loopAround,
  type DeadEnd,
  type Span,
} from './closureGeometry.js';

export const MAX_DETOUR_REQUESTS = 4;
/** The new point is a little before the dead end or loop, on the road the route is on anyway. */
const BEFORE_M = 20;

/** Drive through this point on the way to stop number `leg`, counted from the next one. */
export interface Through {
  leg: number;
  point: LatLng;
}

export interface DetourQuestion {
  /** The way still ahead, from the car on. */
  ahead: Track;
  /** Where each stop ahead is on it, in metres. */
  stopsM: readonly number[];
  closed: readonly LatLng[];
  /** The trip from the car over all its stops, through these points. Null: Google has no route. */
  ask: (through: readonly Through[]) => Promise<Route | null>;
}

export type DetourAnswer =
  | { kind: 'found'; route: Route; through: readonly Through[]; leavesAtM: number }
  | {
      kind: 'none';
      /** The routes that were looked at. */
      checked: number;
      /** The closed part is before the next stop, and none of them turns off before it. */
      tooLate: boolean;
    }
  | { kind: 'failed'; error: ProviderError };

type Verdict =
  | { kind: 'good' }
  | { kind: 'closed'; before: boolean }
  | { kind: 'turns_back'; deadEnd: DeadEnd | null; leg: number };

export const wayOf = (route: Route): Track => trackOf(decodePolyline(route.encodedPolyline));

/** Is this route a way round? Used for the search, and again when the user takes it. */
export function judgeDetour(
  route: Route,
  way: Track,
  {
    closed,
    through,
    ahead,
  }: Pick<DetourQuestion, 'closed'> & {
    through: readonly Through[];
    /** The way it replaces, to tell whether it is too late to turn off. */
    ahead?: Track;
  },
): Verdict {
  const [conflict] = conflictsWith(way, closed);
  if (conflict) {
    return { kind: 'closed', before: ahead !== undefined && conflict.fromM < leavesAt(way, ahead) };
  }
  const legs = legsOf(way, stopsAlong(way, route.legEnds ?? []));
  // Only where our own point can be the reason. Elsewhere it is Google's choice, as on any route.
  for (const { leg } of through) {
    const [deadEnd] = legs[leg] ? deadEndsIn(way, legs[leg]) : [];
    if (deadEnd || route.uTurnLegs?.includes(leg)) {
      return { kind: 'turns_back', deadEnd: deadEnd ?? null, leg };
    }
  }
  return { kind: 'good' };
}

/** The legs on which the way ahead goes through the closed part. */
export function closedLegs({
  ahead,
  stopsM,
  closed,
}: Pick<DetourQuestion, 'ahead' | 'stopsM' | 'closed'>): number[] {
  const conflicts = conflictsWith(ahead, closed);
  return legsOf(ahead, stopsM).flatMap(({ fromM, toM }, leg) =>
    conflicts.some((c) => c.toM > fromM && c.fromM < toM) ? [leg] : [],
  );
}

export async function findDetour(question: DetourQuestion): Promise<DetourAnswer> {
  const { ahead, closed, ask } = question;
  const legs = closedLegs(question);
  const sides = await Promise.all(
    ([-1, 1] as const).map(async (side) => {
      const point = besideClosed(closed, side, ahead);
      const tries: Try[] = [];
      if (!point) return tries;
      const first = await attempt(
        question,
        ask,
        legs.map((leg) => ({ leg, point })),
      );
      tries.push(first);
      const moved = 'route' in first ? movedPoint(first) : null;
      if (moved) tries.push(await attempt(question, ask, moved));
      return tries;
    }),
  );
  const tries = sides.flat();
  const [best] = tries
    .flatMap((t) => ('route' in t && t.verdict.kind === 'good' ? [t] : []))
    // A loop is wasteful but not wrong, so it only loses against a way that is not slower.
    .sort(
      (a, b) =>
        a.route.durationSeconds - b.route.durationSeconds ||
        Number(a.loop !== null) - Number(b.loop !== null),
    );
  if (best) {
    const { route, through, way } = best;
    return { kind: 'found', route, through, leavesAtM: leavesAt(way, ahead) };
  }
  // An outage is never told as "no way round": the route that was not computed may be one.
  const failed = tries.find((t) => 'error' in t);
  if (failed) return { kind: 'failed', error: failed.error };
  const checked = tries.flatMap((t) => ('route' in t ? [t] : []));
  return {
    kind: 'none',
    checked: checked.length,
    tooLate:
      legs.includes(0) &&
      checked.length > 0 &&
      checked.every(({ verdict }) => verdict.kind === 'closed' && verdict.before),
  };
}

interface Checked {
  route: Route;
  way: Track;
  through: readonly Through[];
  verdict: Verdict;
  /** Our point makes the route leave a place and come back to it. */
  loop: { leg: number; fromM: number } | null;
}
type Try = Checked | { error: ProviderError } | { noRoute: true };

async function attempt(
  { closed, ahead }: DetourQuestion,
  ask: DetourQuestion['ask'],
  through: readonly Through[],
): Promise<Try> {
  let route: Route | null;
  try {
    route = await ask(through);
  } catch (error) {
    if (error instanceof ProviderError) return { error };
    throw error;
  }
  if (!route) return { noRoute: true };
  const way = wayOf(route);
  const verdict = judgeDetour(route, way, { closed, through, ahead });
  const loop = verdict.kind === 'closed' ? null : loopOf(route, way, through);
  return { route, way, through, verdict, loop };
}

/** Only on the legs with a point of ours, and only when the route comes back after that point. */
function loopOf(route: Route, way: Track, through: readonly Through[]): Checked['loop'] {
  const legs = legsOf(way, stopsAlong(way, route.legEnds ?? []));
  for (const { leg, point } of through) {
    const loop = legs[leg] && loopAround(way, legs[leg], point);
    if (loop) return { leg, fromM: loop.fromM };
  }
  return null;
}

/** The same points, but the one in a dead end or loop is moved to where the route goes into it. */
function movedPoint({ verdict, way, through, loop }: Checked): Through[] | null {
  const deadEnd =
    verdict.kind === 'turns_back' && verdict.deadEnd
      ? { leg: verdict.leg, fromM: verdict.deadEnd.fromM }
      : null;
  const from = deadEnd ?? loop;
  const point = from && pointAt(way, Math.max(0, from.fromM - BEFORE_M));
  if (!point) return null;
  return through.map((t) => (t.leg === from.leg ? { ...t, point } : t));
}

function legsOf(way: Track, endsM: readonly number[]): Span[] {
  return endsM.map((toM, i) => ({ fromM: endsM[i - 1] ?? 0, toM }));
}
