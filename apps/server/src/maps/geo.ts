import type { LatLng } from './types.js';

export { distanceToPathMeters, exactHaversineMeters, haversineMeters } from '@wayfinder/shared';

/** In a straight line from the start. A place this near can be what the user means ... */
export const NEARBY_M = 300_000;
/** ... and then one this far away is not, whatever its name: "the mall" is not The Mall in Sofia. */
export const FAR_AWAY_M = 1_000_000;

/** The compass direction from `a` to `b` nearby, in whole degrees from 0 (north) to 359. */
export function headingDegrees(a: LatLng, b: LatLng): number {
  const east = (((b.lng - a.lng + 540) % 360) - 180) * Math.cos((a.lat * Math.PI) / 180);
  const degrees = Math.round((Math.atan2(east, b.lat - a.lat) * 180) / Math.PI);
  return (degrees + 360) % 360;
}
