import type { LatLngPoint } from '@wayfinder/shared';

/** Google's encoding of a line, for roads that a test can read. */
export function encode(path: readonly LatLngPoint[]): string {
  let text = '';
  const put = (value: number) => {
    let rest = value < 0 ? ~(value << 1) : value << 1;
    for (; rest >= 32; rest >>= 5) text += String.fromCharCode((32 | (rest & 31)) + 63);
    text += String.fromCharCode(rest + 63);
  };
  let before = [0, 0];
  for (const { lat, lng } of path) {
    const now = [Math.round(lat * 1e5), Math.round(lng * 1e5)];
    now.forEach((value, i) => put(value - (before[i] ?? 0)));
    before = now;
  }
  return text;
}
