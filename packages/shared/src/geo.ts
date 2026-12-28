// Distances on the ground, for the server and the GPS simulator.
import type { LatLngPoint } from './polyline.js';

const EARTH_RADIUS_M = 6_371_000;

/** Straight-line (great-circle) distance in metres, not rounded: use this to apply a limit. */
export function exactHaversineMeters(a: LatLngPoint, b: LatLngPoint): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The same distance in whole metres. */
export function haversineMeters(a: LatLngPoint, b: LatLngPoint): number {
  return Math.round(exactHaversineMeters(a, b));
}

/** Distance to the nearest point of a line through `path`, in metres. Infinite for an empty path. */
export function distanceToPathMeters(point: LatLngPoint, path: readonly LatLngPoint[]): number {
  const [only] = path;
  if (path.length === 1 && only) return exactHaversineMeters(point, only);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    if (a && b) best = Math.min(best, exactHaversineMeters(point, nearestOnSegment(point, a, b)));
  }
  return best;
}

/** Flat around `p`, which is exact enough for the few kilometres of a road segment. */
function nearestOnSegment(p: LatLngPoint, a: LatLngPoint, b: LatLngPoint): LatLngPoint {
  const shrink = Math.cos((p.lat * Math.PI) / 180); // a degree of longitude is shorter up north
  const [dx, dy] = [(b.lng - a.lng) * shrink, b.lat - a.lat];
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) return a;
  const along = ((p.lng - a.lng) * shrink * dx + (p.lat - a.lat) * dy) / length2;
  const t = Math.min(1, Math.max(0, along));
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}
