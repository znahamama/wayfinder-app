// What only the unseen cases need (unseen.ts) and the fields in cases.ts cannot express: a start that
// was picked by hand, given driving times, and the rules of one case. Every field is optional, and a
// case without them runs as before.
import type { PlanTurnResponse } from '@wayfinder/shared';
import type { FakeMapsAdapter } from '../src/maps/fake.js';
import type { LatLng, Place, RoutePoint } from '../src/maps/types.js';
import type { ProposalPayload } from '../src/services/proposals.js';
import type { EvalCase } from './cases.js';
import { shortId } from './provided.js';

/** An answer, as the rule of a case sees it. */
export interface Answer {
  response: PlanTurnResponse;
  /** The fixture ids of the places shown, in their order. */
  idsOf: (shown: readonly { ref: string }[]) => string[];
  /** What confirming this plan would save. */
  savedAs: (proposalId: string) => ProposalPayload | undefined;
}

export interface UnseenCase extends EvalCase {
  /** Its failure was looked into and mended, so a new result is no longer that of an unseen case. */
  known?: true;
  /** The start that the user picked by hand. The request then has no position of a device at all. */
  start?: Place;
  /**
   * Minutes of driving between two places by fixture id, such as "esso>avalon", in live runs too.
   * "start" is the position of the user. Every other leg keeps the figures of the fake maps.
   */
  drives?: Readonly<Record<string, number>>;
  /** Words of the request that a sentence may quote, although a place has that name. */
  mayQuote?: string | readonly string[];
  /** The problems that no field of `expect` can find. */
  rule?: (answer: Answer) => string[];
}

/** Where a case starts. With a `placeId`, maps must be asked about that place, not a position. */
export interface Start {
  at: LatLng;
  placeId?: string;
}

/** Gives those legs their minutes, in routes and in the matrix alike. */
export function supplyDrives(
  maps: FakeMapsAdapter,
  drives: Readonly<Record<string, number>>,
): void {
  const id = (point: RoutePoint | undefined) =>
    point && 'placeId' in point ? shortId(point.placeId) : 'start';
  const secondsOf = (from: RoutePoint | undefined, to: RoutePoint | undefined) => {
    const minutes = drives[`${id(from)}>${id(to)}`];
    return minutes === undefined ? undefined : minutes * 60;
  };

  const computeRoute = maps.computeRoute.bind(maps);
  maps.computeRoute = async (args, signal) => {
    const route = await computeRoute(args, signal);
    if (!route) return route;
    const points = [args.origin, ...args.intermediates, args.destination];
    const legs = route.legs.map((leg, i) => ({
      ...leg,
      durationSeconds: secondsOf(points[i], points[i + 1]) ?? leg.durationSeconds,
    }));
    const durationSeconds = legs.reduce((sum, leg) => sum + leg.durationSeconds, 0);
    return { ...route, legs, durationSeconds };
  };

  const computeMatrix = maps.computeMatrix.bind(maps);
  maps.computeMatrix = async (args, signal) => {
    const elements = await computeMatrix(args, signal);
    return elements.map((element) => ({
      ...element,
      durationSeconds:
        secondsOf(args.origins[element.originIndex], args.destinations[element.destinationIndex]) ??
        element.durationSeconds,
    }));
  };
}
