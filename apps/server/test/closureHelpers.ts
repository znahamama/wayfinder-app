// Invented roads for the tests of closures, in metres from a corner in St. John's. No line and no
// position here comes from a map or from Google.
import { encodePolyline } from '@wayfinder/shared';
import type { LatLng, Route } from '../src/maps/types.js';

const CORNER = { lat: 47.55, lng: -52.75 };
const SHRINK = Math.cos((CORNER.lat * Math.PI) / 180);

/** Metres to the east and to the north of the corner. */
export const at = (east: number, north: number): LatLng => ({
  lat: CORNER.lat + north / 111_195,
  lng: CORNER.lng + east / 111_195 / SHRINK,
});
export type Point = readonly [east: number, north: number];
export const road = (...points: Point[]): LatLng[] => points.map(([e, n]) => at(e, n));

/** A route over these legs, at 10 m a second. */
export function routeOver(legs: readonly Point[][], extra: Partial<Route> = {}): Route {
  const lengths = legs.map((leg) =>
    Math.round(
      leg.slice(1).reduce((sum, [e, n], i) => {
        const [e0, n0] = leg[i] ?? [e, n];
        return sum + Math.hypot(e - e0, n - n0);
      }, 0),
    ),
  );
  const total = lengths.reduce((sum, m) => sum + m, 0);
  return {
    distanceMeters: total,
    durationSeconds: lengths.reduce((sum, m) => sum + Math.round(m / 10), 0),
    legs: lengths.map((m) => ({ distanceMeters: m, durationSeconds: Math.round(m / 10) })),
    encodedPolyline: encodePolyline(legs.flat().map(([e, n]) => at(e, n))),
    source: 'google_routes_traffic_aware',
    legEnds: legs.map((leg) => {
      const [e, n] = leg.at(-1) ?? [0, 0];
      return at(e, n);
    }),
    uTurnLegs: [],
    ...extra,
  };
}
