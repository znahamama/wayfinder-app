// How far along the route the user is, for the ETA of the server and the driven road on the map, so
// that the two agree. Pure geometry: nothing here draws, stores or sends anything.
import { exactHaversineMeters } from './geo.js';
import type { LatLngPoint } from './polyline.js';

/** Beyond these limits a position decides nothing. */
export const MAX_ACCURACY_M = 50;
export const OFF_ROUTE_M = 50;
/** How far ahead of the split a position is looked for at least. */
export const LOOK_AHEAD_M = 150;
/** More after a gap: this many times the straight distance since the last position on the route. */
const GAP_FACTOR = 2;
/** Two stretches of road this close to equally near: the first one counts. Above GPS noise. */
const SAME_ROAD_M = 15;
/** The road's direction is taken over this much of it to each side. */
const HEADING_SPAN_M = 8;

/** A line with the distance from its start to each of its points. */
export interface Track {
  points: readonly LatLngPoint[];
  metres: readonly number[];
  length: number;
}

export function trackOf(path: readonly LatLngPoint[]): Track {
  const points: LatLngPoint[] = [];
  const metres: number[] = [];
  let length = 0;
  for (const point of path) {
    const before = points.at(-1);
    const step = before ? exactHaversineMeters(before, point) : 0;
    if (before && step === 0) continue;
    length += step;
    points.push(point);
    metres.push(length);
  }
  return { points, metres, length };
}

export const between = (a: LatLngPoint, b: LatLngPoint, t: number): LatLngPoint => ({
  lat: a.lat + (b.lat - a.lat) * t,
  lng: a.lng + (b.lng - a.lng) * t,
});

/** The first point of the track at or after `along`. */
function indexAt({ metres }: Track, along: number): number {
  let [low, high] = [0, metres.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((metres[middle] ?? 0) < along) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function pointAt(track: Track, along: number): LatLngPoint | null {
  const { points, metres } = track;
  const i = indexAt(track, along);
  const [a, b] = [points[i - 1], points[i]];
  if (!a) return points[0] ?? null;
  if (!b) return points.at(-1) ?? null;
  const from = metres[i - 1] ?? 0;
  return between(a, b, (along - from) / ((metres[i] ?? from) - from));
}

/** The road up to `along`, and the road from there. Each is empty when it has no length. */
export function splitAt(
  track: Track,
  along: number,
): { driven: LatLngPoint[]; ahead: LatLngPoint[] } {
  const { points, length } = track;
  const at = pointAt(track, along);
  if (!at || along <= 0) return { driven: [], ahead: [...points] };
  if (along >= length) return { driven: [...points], ahead: [] };
  const i = indexAt(track, along);
  const next = track.metres[i] === along ? i + 1 : i;
  return { driven: [...points.slice(0, i), at], ahead: [at, ...points.slice(next)] };
}

/** Degrees clockwise from north. */
export function bearing(a: LatLngPoint, b: LatLngPoint): number {
  const shrink = Math.cos((a.lat * Math.PI) / 180);
  const degrees = (Math.atan2((b.lng - a.lng) * shrink, b.lat - a.lat) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

/** Which way the road goes at `along`. Null where the track has no length. */
export function headingAt(track: Track, along: number): number | null {
  const a = pointAt(track, Math.max(0, along - HEADING_SPAN_M));
  const b = pointAt(track, Math.min(track.length, along + HEADING_SPAN_M));
  return a && b && exactHaversineMeters(a, b) > 1 ? bearing(a, b) : null;
}

/** Where on the segment `p` is nearest to it: 0 at `a`, 1 at `b`. Flat, as in the shared geometry. */
function nearestPart(p: LatLngPoint, a: LatLngPoint, b: LatLngPoint): number {
  const shrink = Math.cos((p.lat * Math.PI) / 180);
  const [dx, dy] = [(b.lng - a.lng) * shrink, b.lat - a.lat];
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) return 0;
  const part = ((p.lng - a.lng) * shrink * dx + (p.lat - a.lat) * dy) / length2;
  return Math.min(1, Math.max(0, part));
}

/**
 * The place on the track between `from` and `to` where the point is. A road that goes in and out
 * again is there twice: of the places that are about equally near, the first is taken.
 */
export function locate(
  track: Track,
  point: LatLngPoint,
  from: number,
  to: number,
): { along: number; distance: number } | null {
  const found: { along: number; distance: number }[] = [];
  const { points, metres } = track;
  for (let i = Math.max(1, indexAt(track, from)); i < points.length; i++) {
    const [start, end] = [metres[i - 1] ?? 0, metres[i] ?? 0];
    if (start > to) break;
    const [low, high] = [Math.max(start, from), Math.min(end, to)];
    const [a, b] = [pointAt(track, low), pointAt(track, high)];
    if (!a || !b || high < low) continue;
    const part = nearestPart(point, a, b);
    const distance = exactHaversineMeters(point, between(a, b, part));
    found.push({ along: low + (high - low) * part, distance });
  }
  const best = Math.min(...found.map(({ distance }) => distance));
  return (
    found.find(({ distance }, i) => {
      const next = found[i + 1];
      return distance <= best + SAME_ROAD_M && (!next || next.distance >= distance);
    }) ?? null
  );
}

/** How far along each stop is, in travel order: each is looked for after the one before it. */
export function stopsAlong(track: Track, stops: readonly LatLngPoint[]): number[] {
  let from = 0;
  return stops.map((stop) => {
    from = locate(track, stop, from, track.length)?.along ?? from;
    return from;
  });
}

export interface Fix extends LatLngPoint {
  accuracyM: number;
}
export interface Progress {
  /** Metres of the route that are driven. It never goes down. */
  along: number;
  /** The last position that was found on the route. Without it, the place at `along` is used. */
  last: LatLngPoint | null;
  /** From that position to the route, in metres. */
  distance: number;
}

/**
 * The progress after one more position. Null when the position is not on the stretch ahead, or is
 * too rough: then the split stays. `limit` is the next stop, until the server has seen the arrival.
 */
export function advance(track: Track, before: Progress, fix: Fix, limit: number): Progress | null {
  if (fix.accuracyM > MAX_ACCURACY_M) return null;
  const last = before.last ?? pointAt(track, before.along);
  if (!last) return null;
  const reach = Math.max(LOOK_AHEAD_M, GAP_FACTOR * exactHaversineMeters(last, fix));
  const to = Math.max(before.along, Math.min(before.along + reach, limit, track.length));
  const found = locate(track, fix, before.along, to);
  if (!found || found.distance > OFF_ROUTE_M) return null;
  return {
    along: Math.max(before.along, found.along),
    last: { lat: fix.lat, lng: fix.lng },
    distance: found.distance,
  };
}
