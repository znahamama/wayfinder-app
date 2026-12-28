// Google's encoded polyline algorithm: reading a line, and writing one.

export interface LatLngPoint {
  lat: number;
  lng: number;
}

export function decodePolyline(encoded: string): LatLngPoint[] {
  const points: LatLngPoint[] = [];
  let at = 0;
  let [lat, lng] = [0, 0];
  const next = (): number => {
    let [bits, shift] = [0, 0];
    while (at < encoded.length) {
      const chunk = encoded.charCodeAt(at++) - 63;
      bits |= (chunk & 0x1f) << shift;
      shift += 5;
      if (chunk < 0x20) break; // the last chunk of this number
    }
    return bits & 1 ? ~(bits >> 1) : bits >> 1;
  };
  while (at < encoded.length) {
    lat += next();
    if (at >= encoded.length) break; // cut off in the middle of a point
    lng += next();
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

export function encodePolyline(points: readonly LatLngPoint[]): string {
  let out = '';
  let prev = [0, 0];
  for (const point of points) {
    const current = [Math.round(point.lat * 1e5), Math.round(point.lng * 1e5)];
    current.forEach((value, i) => {
      const delta = value - (prev[i] ?? 0);
      let bits = delta < 0 ? ~(delta << 1) : delta << 1;
      while (bits >= 0x20) {
        out += String.fromCharCode((0x20 | (bits & 0x1f)) + 63);
        bits >>= 5;
      }
      out += String.fromCharCode(bits + 63);
    });
    prev = current;
  }
  return out;
}
