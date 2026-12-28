// Where a label goes, so that it lies beside a short line on the map and not on it.
import type { LatLngPoint } from '@wayfinder/shared';
import { pointAt, trackOf } from './routeProgress';

/** From the middle of the line to the nearest corner of the label. The line is 10 px wide. */
const GAP = '10px';
const LOOKS = 20;

/** On the screen. To the right first, so that the label reads away from the line. */
const CORNERS: readonly { right: 1 | -1; up: 1 | -1; anchor: [string, string] }[] = [
  { right: 1, up: -1, anchor: [`-${GAP}`, `-${GAP}`] },
  { right: 1, up: 1, anchor: [`-${GAP}`, `calc(100% + ${GAP})`] },
  { right: -1, up: -1, anchor: [`calc(100% + ${GAP})`, `-${GAP}`] },
  { right: -1, up: 1, anchor: [`calc(100% + ${GAP})`, `calc(100% + ${GAP})`] },
];

/**
 * The middle of the line, and which corner of the label is next to it: the one whose side of the
 * map has the least of the line. `anchor` is what AdvancedMarker calls `anchorPoint`. `mapHeading` is
 * the compass direction that is up on the map. A tilt changes nothing: it moves no point to another side.
 */
export function besideLine(
  line: readonly LatLngPoint[],
  mapHeading = 0,
): { at: LatLngPoint; anchor: [string, string] } | null {
  const track = trackOf(line);
  const at = pointAt(track, track.length / 2);
  if (!at) return null;
  const shrink = Math.cos((at.lat * Math.PI) / 180);
  const turned = (mapHeading * Math.PI) / 180;
  const [sin, cos] = [Math.sin(turned), Math.cos(turned)];
  const looks = Array.from({ length: LOOKS + 1 }, (_, i) => {
    const point = pointAt(track, (track.length * i) / LOOKS) ?? at;
    const [east, north] = [(point.lng - at.lng) * shrink, point.lat - at.lat];
    return { right: east * cos - north * sin, up: east * sin + north * cos };
  });
  /** How deep the line goes into that side. A line along its edge does not count. */
  const inTheWay = CORNERS.map(({ right, up }) =>
    looks.reduce((sum, look) => sum + Math.max(0, Math.min(look.right * right, look.up * up)), 0),
  );
  // Without the rounding, the noise of an even line would choose.
  const rounded = inTheWay.map((degrees) => Math.round(degrees * 1e4));
  const corner = CORNERS[rounded.indexOf(Math.min(...rounded))];
  return corner ? { at, anchor: corner.anchor } : null;
}
