// Roads for the tests of the trip map, in metres from a corner in St. John's.
import type { LatLngPoint, NavigationRoute } from '@wayfinder/shared';

const PER_DEGREE = 111_194.93;
const CORNER = { lat: 47.5, lng: -52.7 };
const SHRINK = Math.cos((CORNER.lat * Math.PI) / 180);

/** `east` and `north` in metres. */
export const at = (east: number, north: number): LatLngPoint => ({
  lat: CORNER.lat + north / PER_DEGREE,
  lng: CORNER.lng + east / (PER_DEGREE * SHRINK),
});
export const fixAt = (east: number, north: number, accuracyM = 8) => ({
  ...at(east, north),
  accuracyM,
});
export const metres = ({ lat, lng }: LatLngPoint) => ({
  east: (lng - CORNER.lng) * PER_DEGREE * SHRINK,
  north: (lat - CORNER.lat) * PER_DEGREE,
});

export function encode(path: readonly LatLngPoint[]): string {
  let text = '';
  let before = [0, 0];
  for (const { lat, lng } of path) {
    const now = [Math.round(lat * 1e5), Math.round(lng * 1e5)];
    now.forEach((value, i) => {
      const step = value - (before[i] ?? 0);
      let rest = step < 0 ? ~(step << 1) : step << 1;
      while (rest >= 0x20) {
        text += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
        rest >>= 5;
      }
      text += String.fromCharCode(rest + 63);
    });
    before = now;
  }
  return text;
}

export const roadOf = (
  revision: number,
  path: readonly LatLngPoint[],
  stops: readonly LatLngPoint[] = path.slice(-1),
): NavigationRoute => ({
  revision,
  encodedPolyline: encode(path),
  distanceMeters: 2000,
  source: 'google_routes_traffic_aware',
  stops: stops.map((stop, i) => ({ seq: i, ...stop })),
});

/** 500 m east, 300 m north to a gas station, back beside the way in, then 1000 m further east. */
export const outAndBack = (gap = 0) => ({
  path: [at(0, 0), at(500, 0), at(500, 300), at(500 + gap, 300), at(500 + gap, 0), at(1500, 0)],
  station: at(500 + gap / 2, 300),
  destination: at(1500, 0),
});
