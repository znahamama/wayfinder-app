// The road already driven, for the map only. It is kept in this module's memory while the trip is
// under way, so that a visit to History or a map that failed does not lose it. It is never stored or
// sent, it is gone after a reload, and `forgetRoad` drops it when the trip ends.
import {
  decodePolyline,
  exactHaversineMeters,
  type LatLngPoint,
  type NavigationRoute,
} from '@wayfinder/shared';
import {
  advance,
  bearing,
  headingAt,
  MAX_ACCURACY_M,
  pointAt,
  splitAt,
  stopsAlong,
  trackOf,
  type Fix,
  type Progress,
  type Track,
} from './routeProgress';

/** A position this far from the one before says which way the user is going. Less can be noise. */
const MOVED_M = 15;

/** Further from the road than this, the road does not say which way the user is facing. */
const BESIDE_M = 25;

/** A new route that starts this close to the end of the road driven goes on from there. */
const JOINS_M = 25;

/** Degrees from north, `road` for the direction of the road, null when it is not known. */
export type Heading = number | 'road' | null;

interface Road {
  /** What was driven of the routes before this one, while each went on from the last. */
  trail: readonly LatLngPoint[][];
  revision: number;
  track: Track;
  stops: number[];
  progress: Progress;
  /** The last position, and what was known with it. The same again is not judged twice. */
  fix: Fix | null;
  judged: string;
  heading: Heading;
}

/** Where everything on the trip map is, for one position. */
export interface Whereabouts {
  trail: readonly LatLngPoint[][];
  /** Null while there is no route. What was driven of the last one is then part of the trail. */
  track: Track | null;
  along: number;
  heading: Heading;
}

const START: Progress = { along: 0, last: null, distance: 0 };
const roads = new Map<string, Road>();

/** Called for every trip that is seen to be over. */
export const forgetRoad = (tripId: string): boolean => roads.delete(tripId);

function trailOf({ trail, track, progress }: Road): readonly LatLngPoint[][] {
  const { driven } = splitAt(track, progress.along);
  return driven.length > 1 ? [...trail, driven] : trail;
}

/**
 * What stays grey with a new route: all of it after Continue at a stop, where the route goes on from
 * the road driven. After a wrong turn it starts elsewhere, and grey cut off from it would only confuse.
 */
function keptTrail(road: Road, next: Track): readonly LatLngPoint[][] {
  const [end, start] = [pointAt(road.track, road.progress.along), next.points[0]];
  return end && start && exactHaversineMeters(end, start) <= JOINS_M ? trailOf(road) : [];
}

/** Which way the user is facing. No arrow is better than a wrong one. */
function headingOf(road: Road, found: Progress | null, fix: Fix): Heading {
  const before = road.fix;
  const sure = before && Math.max(before.accuracyM, fix.accuracyM) <= MAX_ACCURACY_M;
  const moved = sure && exactHaversineMeters(before, fix) >= MOVED_M ? bearing(before, fix) : null;
  if (!found || found.distance > BESIDE_M) return moved;
  const along = headingAt(road.track, found.along);
  if (along === null) return moved;
  const turned = moved === null ? 0 : Math.abs(((moved - along + 540) % 360) - 180);
  return turned > 90 ? moved : 'road';
}

/** Puts one position on the route. The same input again changes nothing: it is safe in a render. */
export function follow(
  tripId: string,
  route: NavigationRoute | null,
  fix: Fix | null,
  next: { seq: number | null; arrived: boolean },
): Whereabouts {
  let road: Road = roads.get(tripId) ?? {
    trail: [],
    revision: 0,
    track: trackOf([]),
    stops: [],
    progress: START,
    fix: null,
    judged: '',
    heading: null,
  };
  if (route && route.revision !== road.revision) {
    const track = trackOf(decodePolyline(route.encodedPolyline));
    road = {
      ...road,
      trail: keptTrail(road, track),
      revision: route.revision,
      track,
      stops: stopsAlong(track, route.stops),
      progress: START,
    };
  }
  if (fix) {
    const i = route?.stops.findIndex(({ seq }) => seq === next.seq) ?? -1;
    // Not past the next stop before the server has seen the arrival: the road out may be nearer.
    const limit = (i < 0 ? null : road.stops[next.arrived ? i + 1 : i]) ?? road.track.length;
    const judged = [fix.lat, fix.lng, fix.accuracyM, route?.revision, limit].join();
    if (judged !== road.judged) {
      const found = route ? advance(road.track, road.progress, fix, limit) : null;
      const same = fix.lat === road.fix?.lat && fix.lng === road.fix.lng;
      const heading = headingOf(road, found, fix);
      road = {
        ...road,
        progress: found ?? road.progress,
        fix,
        judged,
        // The same place says nothing about the movement: keep what it was.
        heading: same && heading === null ? road.heading : heading,
      };
    }
  }
  roads.set(tripId, road);
  return route
    ? { trail: road.trail, track: road.track, along: road.progress.along, heading: road.heading }
    : { trail: trailOf(road), track: null, along: 0, heading: numeric(road.heading) };
}

const numeric = (heading: Heading) => (heading === 'road' ? null : heading);
