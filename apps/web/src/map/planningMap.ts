// What the planning map draws, worked out without the map: the routes of the plans, where each
// time bubble sits, and the markers of the selected plan. Pure, so it is tested without Google.
import {
  decodePolyline,
  splitAt,
  stopsAlong,
  trackOf,
  type Category,
  type LatLngPoint,
  type PlanStop,
  type RoutePreviewResponse,
  type RouteWaypoint,
} from '@wayfinder/shared';
import { inRect, type Rect, type Size } from './mapInsets';

/** A stop before the destination, as the plan has it. */
export interface MapStop {
  name: string;
  category: Category;
  arrivalIso: string;
}

/** One plan on the map. */
export interface MapRoute {
  key: string;
  encodedPolyline: string;
  waypoints: readonly RouteWaypoint[];
  arrivalIso: string;
  /** The departure: an arrival on a later date says its day. Without it, only the time shows. */
  departIso?: string;
  /** How long the whole trip takes: the words of its bubble. The manual route has no bubble. */
  tripTime?: string;
  /** The plan's name, for the title of its bubble. */
  label?: string;
  /** The destination's name from Google, shown as text in its pill. */
  destinationName?: string;
  /** The stops before the destination. The manual route has none: its stops are plain numbers. */
  stops?: readonly (Omit<MapStop, 'category'> & { category?: Category | undefined })[];
  /** Every place of the plan with the destination, for the cards of its preview. */
  places?: readonly PlanStop[];
}

/** A place to choose from in a clarification. `number` is that of its row. */
export interface ResultPin {
  number: number;
  name: string;
  position: LatLngPoint;
}

/**
 * The stop the user is looking at, shared by the marker, its callout and the itinerary card.
 * `pinned` comes from a click on the marker and is a new object for each click.
 */
export interface StopFocus {
  pinned: { index: number } | null;
  /** The stop whose card is hovered or focused. */
  hovered: number | null;
}

/** What is known so far of a trip that is being planned. Each part is there once it is settled. */
export interface LiveMap {
  /** "Start · Memorial University". */
  startLabel: string;
  /** Every place that can be the destination. One: that is it. */
  places: readonly { name: string; position: LatLngPoint }[];
  /** The road straight to it, encoded. */
  road: string | null;
  /** Places along that road that can be a stop. */
  stops: readonly { category: Category; position: LatLngPoint }[];
  comparing: boolean;
}

/** The map of a planning stage. Null: nothing of planning is drawn. */
export interface PlanningMapModel {
  routes: readonly MapRoute[];
  /** Index into `routes` of the plan shown in the panel. */
  selected: number;
  timeZone: string;
  /** Selecting a plan from its time bubble. Absent where the plan cannot be changed (Review). */
  onSelect?: (index: number) => void;
  /** A start that is known by position, drawn while no route is shown. For display only. */
  origin?: LatLngPoint | null;
  /** While the trip is planned. */
  live?: LiveMap;
  /** A new answer has just come: its route draws itself. False again as soon as the user acts. */
  entering?: boolean;
  /** The places to choose from, while no route is shown. */
  results?: readonly ResultPin[];
  /** The number of the highlighted result. */
  activeResult?: number | null;
  onResult?: (number: number) => void;
  focus?: StopFocus | null;
  /** The drive of the selected plan that the user looks at in the itinerary, from 0. */
  leg?: number | null;
  /** The camera follows the selected route. */
  flying?: boolean;
  /** Starts and ends that. Absent where there is no plan, and once it is saved. */
  onFly?: (on: boolean) => void;
  /** Clicking a stop. Absent where there are no itinerary cards (Review, Confirmed). */
  onStop?: (index: number) => void;
  /** Clicking the empty map. */
  onClear?: () => void;
}

export type MapMarker =
  | { kind: 'origin'; position: LatLngPoint; title: string }
  | {
      kind: 'stop';
      position: LatLngPoint;
      title: string;
      number: number;
      /** Only when the plan's stops line up with the waypoints. */
      stop?: MapStop;
    }
  | { kind: 'destination'; position: LatLngPoint; title: string; name: string | null };

/** The one route of the manual journey. */
export function manualRoute(route: RoutePreviewResponse, destinationName?: string): MapRoute {
  return {
    key: route.routeRef,
    encodedPolyline: route.encodedPolyline,
    waypoints: route.waypoints,
    arrivalIso: route.etaIso,
    departIso: route.computedAtIso,
    ...(destinationName !== undefined && { destinationName }),
  };
}

/** The same place has the same key, while planning and in the question which one is meant. */
export const placeKey = ({ lat, lng }: LatLngPoint): string => `${lat},${lng}`;

const RADIUS_M = 6_371_000;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle metres between two points. */
export function metresBetween(a: LatLngPoint, b: LatLngPoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The point at this share of a path by length, not by vertex count. Null for an empty path. */
function pointAtShare(path: readonly LatLngPoint[], share: number): LatLngPoint | null {
  const [first] = path;
  if (!first) return null;
  const lengths = path.slice(1).map((point, i) => metresBetween(path[i] ?? point, point));
  const total = lengths.reduce((sum, m) => sum + m, 0);
  if (total === 0) return first;
  let left = total * share;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] ?? 0;
    const a = path[i];
    const b = path[i + 1];
    if (!a || !b) break;
    if (left <= length) {
      const t = length === 0 ? 0 : left / length;
      return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    }
    left -= length;
  }
  return path.at(-1) ?? first;
}

export const midpointByLength = (path: readonly LatLngPoint[]) => pointAtShare(path, 0.5);

/** Where a bubble may sit along its own route, best first. */
const BUBBLE_SHARES = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8];
/**
 * Bubbles stay this share of the first route's larger side apart, when their routes allow it.
 * Measured on a 390 px screen: at 0.20 bubbles covered each other, at 0.25 one hid the destination.
 */
const BUBBLE_GAP = 0.22;

function boxOf(path: readonly LatLngPoint[]) {
  const [first] = path;
  if (!first) return null;
  const box = { south: first.lat, north: first.lat, west: first.lng, east: first.lng };
  for (const { lat, lng } of path) {
    box.south = Math.min(box.south, lat);
    box.north = Math.max(box.north, lat);
    box.west = Math.min(box.west, lng);
    box.east = Math.max(box.east, lng);
  }
  return box;
}

/** The larger side of the box around a path, in metres. */
function largerSide(path: readonly LatLngPoint[]): number {
  const box = boxOf(path);
  if (!box) return 0;
  const corner = { lat: box.south, lng: box.west };
  return Math.max(
    metresBetween(corner, { lat: box.north, lng: box.west }),
    metresBetween(corner, { lat: box.south, lng: box.east }),
  );
}

/**
 * The place of every plan's time bubble, in plan order, each on its own route. A bubble takes the
 * first share that is far enough from those before it, or else the share furthest from them. It
 * does not know which plan is selected, so no bubble moves when another plan is chosen.
 */
export function placeBubbles(paths: readonly (readonly LatLngPoint[])[]): (LatLngPoint | null)[] {
  const gap = largerSide(paths[0] ?? []) * BUBBLE_GAP;
  const placed: LatLngPoint[] = [];
  return paths.map((path) => {
    let best: LatLngPoint | null = null;
    let bestDistance = -1;
    for (const share of BUBBLE_SHARES) {
      const at = pointAtShare(path, share);
      if (!at) return null;
      const nearest = Math.min(...placed.map((other) => metresBetween(at, other)));
      if (nearest > bestDistance) [best, bestDistance] = [at, nearest];
      if (nearest >= gap) break;
    }
    if (best) placed.push(best);
    return best;
  });
}

/** A place on the map's box, in pixels from its top left corner. */
export interface Pixel {
  x: number;
  y: number;
}
export type { Size };

/** Room between two bubbles, and between the destination's pill and the edge of what is free. */
const PILL_ROOM_PX = 4;
/**
 * Where a bubble that would cover another pill may go, along its own route, first choice first. On a
 * phone, 35 and 65 % are both taken on the way to Avalon Mall and to the airport.
 */
const FREE_SHARES = [0.35, 0.65, 0.2, 0.8, 0.28, 0.42, 0.58, 0.72];

/** What a pill covers on the screen, around its middle. */
export type PillBox = Pixel & Size;

const touch = (a: PillBox, b: PillBox): boolean =>
  Math.abs(a.x - b.x) < (a.width + b.width) / 2 + PILL_ROOM_PX &&
  Math.abs(a.y - b.y) < (a.height + b.height) / 2 + PILL_ROOM_PX;

/**
 * The places of the bubbles, moved only where one would cover an earlier one, or one of the pills
 * that never move (`fixed`), on the screen: that one goes to the first free share of its own route.
 * When none is free it keeps its place. With `free`, the part of the map that nothing covers, a
 * bubble goes nowhere else, and one that has no place in it is not drawn (null). `stops` are the pins
 * of the stops of each plan, which stand above the bubbles. Choosing a plan moves no bubble, so each
 * keeps clear of all of them, or at least of those of its own plan.
 */
export function separateBubbles(
  bubbles: readonly { at: LatLngPoint | null; path: readonly LatLngPoint[]; size: Size }[],
  toPixel: (at: LatLngPoint) => Pixel,
  fixed: readonly PillBox[] = [],
  free?: Rect,
  stops: readonly (readonly PillBox[])[] = [],
): (LatLngPoint | null)[] {
  const places = bubbles.map(({ at }) => at);
  const boxAt = (i: number, at: LatLngPoint | null | undefined): PillBox | null => {
    const size = bubbles[i]?.size;
    return at && size ? { ...toPixel(at), ...size } : null;
  };
  /** Free of the fixed pills, of these pins and of these other bubbles. */
  const isFree = (
    i: number,
    at: LatLngPoint,
    pins: readonly PillBox[],
    others: (j: number) => boolean,
  ): boolean => {
    const mine = boxAt(i, at);
    if (mine && free && !inRect(mine, free)) return false;
    const boxes = places.map((place, j) => (j !== i && others(j) ? boxAt(j, place) : null));
    const taken = [...fixed, ...pins, ...boxes];
    return mine !== null && !taken.some((box) => box !== null && touch(mine, box));
  };
  bubbles.forEach(({ path }, i) => {
    const at = places[i];
    if (!at) return;
    const own = stops[i] ?? [];
    const earlier = (j: number) => j < i;
    const freeShare = (pins: readonly PillBox[], others: (j: number) => boolean) =>
      FREE_SHARES.map((share) => pointAtShare(path, share)).find(
        (point) => point !== null && isFree(i, point, pins, others),
      );
    for (const pins of [stops.flat(), own]) {
      if (isFree(i, at, pins, earlier)) return;
      const better = freeShare(pins, () => true);
      if (better) {
        places[i] = better;
        return;
      }
    }
    // Rather over a later bubble, which still can move, than half under a stop of its own.
    const mine = boxAt(i, at);
    if (mine && own.some((pin) => touch(mine, pin))) places[i] = freeShare(own, earlier) ?? at;
  });
  if (!free) return places;
  return places.map((at) => (at && inRect(toPixel(at), free) ? at : null));
}

/** On which side of its point the destination's pill stands. */
export type PillSide = 'centre' | 'left' | 'right';

/** Centred, or beside its point where it would cross an edge of what is free of the map. */
export function pillSide(
  x: number,
  pillWidth: number,
  free: Pick<Rect, 'left' | 'right'>,
): PillSide {
  if (x + pillWidth / 2 > free.right - PILL_ROOM_PX) return 'left';
  if (x - pillWidth / 2 < free.left + PILL_ROOM_PX) return 'right';
  return 'centre';
}

export function decodeRoute(route: MapRoute): LatLngPoint[] {
  return decodePolyline(route.encodedPolyline);
}

/** The map never frames less than this, so points close together do not zoom to street level. */
export const MIN_SPAN_M = 1200;

/** The points, with the corners of a square of MIN_SPAN_M around them when they are closer. */
export function withMinimumSpan(points: readonly LatLngPoint[]): LatLngPoint[] {
  const box = boxOf(points);
  if (!box || largerSide(points) >= MIN_SPAN_M) return [...points];
  const lat = (box.south + box.north) / 2;
  const lng = (box.west + box.east) / 2;
  const dLat = MIN_SPAN_M / 2 / metresBetween({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  const dLng = dLat / Math.cos(rad(lat));
  return [...points, { lat: lat - dLat, lng: lng - dLng }, { lat: lat + dLat, lng: lng + dLng }];
}

/**
 * What the map must show: every route drawn with its waypoints, or the start and the results. Plans
 * draws all of its routes, Review only the one under review.
 */
export function framePoints(model: PlanningMapModel): LatLngPoint[] {
  if (model.routes.length > 0) {
    return model.routes.flatMap((route) => [
      ...decodeRoute(route),
      ...route.waypoints.map(({ lat, lng }) => ({ lat, lng })),
    ]);
  }
  return [
    ...(model.origin ? [model.origin] : []),
    ...(model.results ?? []).map(({ position }) => position),
  ];
}

/** From this distance on, a place and the end of the route's line are joined by a dotted line. */
export const GAP_M = 60;

/**
 * The gaps between a place and the road: from the start to the first point of the route, and from
 * its last point to the destination. Only those over GAP_M. For display: nothing is measured from
 * them, and no total includes them.
 */
export function roadGaps(route: MapRoute): [LatLngPoint, LatLngPoint][] {
  const path = decodeRoute(route);
  const start = route.waypoints.find(({ kind }) => kind === 'origin');
  const destination = route.waypoints.find(({ kind }) => kind === 'destination');
  const first = path[0];
  const last = path.at(-1);
  const gaps: [LatLngPoint, LatLngPoint][] = [];
  if (start && first) gaps.push([{ lat: start.lat, lng: start.lng }, first]);
  if (destination && last) gaps.push([last, { lat: destination.lat, lng: destination.lng }]);
  return gaps.filter(([a, b]) => metresBetween(a, b) > GAP_M);
}

/** Whether there is exactly one waypoint for each stop of the plan, and one at each end. */
function inLine({ waypoints, stops = [] }: MapRoute): boolean {
  const kinds = ['origin', ...stops.map(() => 'stop'), 'destination'];
  return waypoints.length === kinds.length && waypoints.every(({ kind }, i) => kind === kinds[i]);
}

/**
 * The road of each drive, in travel order: the route, cut where it is nearest to each stop, as the
 * trip map cuts it. None when the waypoints are not those of the plan: then no cut is certain.
 */
export function legSegments(route: MapRoute): LatLngPoint[][] {
  if (!inLine(route)) return [];
  let rest = trackOf(decodeRoute(route));
  let from = 0;
  const legs = stopsAlong(rest, route.waypoints.slice(1, -1)).map((along) => {
    const { driven, ahead } = splitAt(rest, along - from);
    rest = trackOf(ahead);
    from = along;
    return driven;
  });
  return [...legs, [...rest.points]];
}

/** The plan's stops by waypoint, when there is exactly one for each. Otherwise none are used. */
function stopsInLine(route: MapRoute): MapStop[] {
  const { stops = [] } = route;
  const known = stops.flatMap(({ category, ...stop }) => (category ? [{ ...stop, category }] : []));
  return inLine(route) && known.length === stops.length ? known : [];
}

/** Waypoint 0 is the origin, so a stop's position in the list is also its number. */
export function markersOf(route: MapRoute): MapMarker[] {
  const stops = stopsInLine(route);
  return route.waypoints.map(({ kind, lat, lng }, i) => {
    const position = { lat, lng };
    if (kind === 'origin') return { kind, position, title: 'Start' };
    if (kind === 'destination') {
      return { kind, position, title: 'Destination', name: route.destinationName ?? null };
    }
    const stop = stops[i - 1];
    return { kind, position, title: `Stop ${i}`, number: i, ...(stop && { stop }) };
  });
}
