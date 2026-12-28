// The camera while a trip is planned, as numbers: where the map has to be so that some points are in
// its free part, where they are then on the screen, and how it gets there. Google's own moves jump
// or take the time they like, so on a vector map this one goes frame by frame.
import type { LatLngPoint } from '@wayfinder/shared';
import { inRect, visibleMapRect, type Insets, type Rect, type Size } from './mapInsets';

export interface View {
  center: LatLngPoint;
  zoom: number;
}
interface Pixel {
  x: number;
  y: number;
}

const TILE_PX = 256;
/** Closer than this to two places says nothing about the way between them. */
const MAX_ZOOM = 15;
/** The start alone: a little closer than before, and never closer than the streets around it. */
const START_ZOOM = { min: 12, max: 14, closer: 0.6 };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Slow at the end: most of the way is behind it early. */
export const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** Web Mercator, in widths of the world. */
function toWorld({ lat, lng }: LatLngPoint): Pixel {
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: lng / 360 + 0.5,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
}
const fromWorld = ({ x, y }: Pixel): LatLngPoint => ({
  lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI,
  lng: (x - 0.5) * 360,
});

/**
 * The view with all points in the free part of the map. A raster map has whole zooms only. `zoom`
 * is for a single point.
 */
export function viewFor(
  points: readonly LatLngPoint[],
  size: Size,
  insets: Insets,
  { zoom, whole = false }: { zoom?: number; whole?: boolean } = {},
): View | null {
  const world = points.map(toWorld);
  if (world.length === 0) return null;
  const [xs, ys] = [world.map(({ x }) => x), world.map(({ y }) => y)];
  const [left, right] = [Math.min(...xs), Math.max(...xs)];
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  const free = visibleMapRect(size, insets);
  const fits = (room: number, length: number) => Math.log2(room / (length * TILE_PX));
  const fitting = Math.min(
    zoom ?? MAX_ZOOM,
    fits(free.right - free.left, right - left),
    fits(free.bottom - free.top, bottom - top),
  );
  const chosen = whole ? Math.floor(fitting) : fitting;
  const scale = TILE_PX * 2 ** chosen;
  return {
    center: fromWorld({
      x: (left + right) / 2 - ((free.left + free.right) / 2 - size.width / 2) / scale,
      y: (top + bottom) / 2 - ((free.top + free.bottom) / 2 - size.height / 2) / scale,
    }),
    zoom: chosen,
  };
}

/** For the start alone. A map that is already closer stays so. */
export const startZoom = (now: number): number =>
  now >= START_ZOOM.max
    ? now
    : Math.min(START_ZOOM.max, Math.max(START_ZOOM.min, now) + START_ZOOM.closer);

/** Where a place is on the screen in this view, from the top left corner of the map. */
export function pixelOf(at: LatLngPoint, { center, zoom }: View, { width, height }: Size): Pixel {
  const scale = TILE_PX * 2 ** zoom;
  const [point, middle] = [toWorld(at), toWorld(center)];
  return {
    x: (point.x - middle.x) * scale + width / 2,
    y: (point.y - middle.y) * scale + height / 2,
  };
}

export const allInRect = (
  points: readonly LatLngPoint[],
  view: View,
  size: Size,
  free: Rect,
): boolean => points.every((point) => inRect(pixelOf(point, view, size), free));

export const sameView = (a: View | null, b: View | null): boolean =>
  a !== null &&
  b !== null &&
  Math.abs(a.zoom - b.zoom) < 0.01 &&
  Math.abs(a.center.lat - b.center.lat) < 1e-6 &&
  Math.abs(a.center.lng - b.center.lng) < 1e-6;

/** The view of the map now. Null before it has one. */
export function viewOf(map: google.maps.Map): View | null {
  const center = map.getCenter();
  const zoom = map.getZoom();
  return center && zoom !== undefined
    ? { center: { lat: center.lat(), lng: center.lng() }, zoom }
    : null;
}

/** Moves the map in `ms`. Returns what stops it where it is. `onFrame` comes before every move. */
export function moveSoftly(
  map: google.maps.Map,
  to: View,
  ms: number,
  onFrame: () => void,
): () => void {
  const from = viewOf(map);
  if (!from) {
    onFrame();
    map.moveCamera(to);
    return () => undefined;
  }
  const [a, b] = [toWorld(from.center), toWorld(to.center)];
  const startedAt = performance.now();
  let frame = requestAnimationFrame(step);
  function step(): void {
    const t = Math.min(1, (performance.now() - startedAt) / ms);
    const part = easeOut(t);
    onFrame();
    map.moveCamera(
      t === 1
        ? to
        : {
            center: fromWorld({ x: mix(a.x, b.x, part), y: mix(a.y, b.y, part) }),
            zoom: mix(from?.zoom ?? to.zoom, to.zoom, part),
          },
    );
    if (t < 1) frame = requestAnimationFrame(step);
  }
  return () => cancelAnimationFrame(frame);
}

/* ---- What has room beside a place ---- */

/** The names under the pins, as in the styles, and the narrowest one that still says something. */
const NAME = { widest: 160, narrowest: 56, top: 8, bottom: 34 };
/** A pin reaches this far to each side of its place, and above it. */
const PIN = { side: 18, above: 42 };
/** The one destination: its pill above its dot. */
const PILL = { widest: 180, above: 46 };
/** Half of the dot of the start or the destination. */
const DOT = 12;
const GAP = 6;
/** The label of the start stands above its dot, to one side of it. */
const LABEL = { widest: 220, narrowest: 64, bottom: 12, top: 46 };
/** Words may come this much nearer to the edge than the places themselves (AROUND_PLACES). */
const NEARER = 62;
/** The type of the labels: a letter on average, and what is around the words. */
const LETTER_PX = 5.9;
const PADDING_PX = { label: 24, pill: 40 };
const lengthOf = (words: string, kind: keyof typeof PADDING_PX) =>
  words.length * LETTER_PX + PADDING_PX[kind];
/** A label may lose this much of its end before it changes sides. */
const ENOUGH = 0.9;

const overlapDown = (a: Rect, b: Rect) => a.top < b.bottom && b.top < a.bottom;

/** Where the words around the places can stand, so that none covers another or a place. */
export interface WordRoom {
  start: { side: 'left' | 'right'; width: number } | null;
  /** The width of the one destination's pill. Null for none, or more than one. */
  pill: number | null;
  /** The width of the name under each pin. Null: no room for one. */
  names: (number | null)[];
}

export function wordRoom(
  start: { at: Pixel; label: string } | null,
  places: readonly { at: Pixel; name: string }[],
  free: Rect,
): WordRoom {
  const edges = { ...free, left: free.left - NEARER, right: free.right + NEARER };
  const [only] = places.length === 1 ? places : [];
  const pill =
    only &&
    Math.floor(
      Math.min(PILL.widest, 2 * Math.min(only.at.x - edges.left, edges.right - only.at.x)),
    );
  /** What is there whatever the words do. */
  const fixed: Rect[] = only
    ? [around(only.at, Math.min(pill ?? 0, lengthOf(only.name, 'pill')) / 2, PILL.above, DOT)]
    : places.flatMap(({ at }) => [
        around(at, PIN.side, PIN.above, 0),
        // At least a short name.
        around(at, NAME.narrowest / 2, -NAME.top, NAME.bottom),
      ]);
  const label = start && labelOf(start.at, start.label, fixed, edges);
  if (only) return { start: label, pill: pill ?? null, names: [] };

  const taken: Rect[] = start ? [around(start.at, DOT, DOT, DOT)] : [];
  if (start && label) {
    const { x, y } = start.at;
    const [left, right] = label.side === 'right' ? [x, x + label.width] : [x - label.width, x];
    taken.push({ left, right, top: y - LABEL.top, bottom: y - LABEL.bottom });
  }
  const names = places.map(({ at }, i) => {
    let half = Math.min(NAME.widest / 2, at.x - edges.left, edges.right - at.x);
    const mine = around(at, 0, -NAME.top, NAME.bottom);
    for (const box of taken) {
      if (overlapDown(mine, box)) half = Math.min(half, awayFrom(at.x, box) - GAP);
    }
    places.forEach(({ at: other }, j) => {
      if (i === j) return;
      const pin = around(other, PIN.side, PIN.above, 0);
      if (overlapDown(mine, pin)) half = Math.min(half, awayFrom(at.x, pin) - GAP);
      // Two names in one line share the space between them.
      const name = around(other, 0, -NAME.top, NAME.bottom);
      if (overlapDown(mine, name)) half = Math.min(half, Math.abs(other.x - at.x) / 2 - GAP / 2);
    });
    return half * 2 >= NAME.narrowest ? Math.floor(half * 2) : null;
  });
  return { start: label, pill: null, names };
}

const around = ({ x, y }: Pixel, half: number, above: number, below: number): Rect => ({
  left: x - half,
  right: x + half,
  top: y - above,
  bottom: y + below,
});
/** From `x` to the nearer side of a box. Below 0 inside it. */
const awayFrom = (x: number, { left, right }: Rect) => Math.max(left - x, x - right);

/** On the right, or on the left when only that has room, or else where there is more of it. */
function labelOf(
  { x, y }: Pixel,
  label: string,
  others: readonly Rect[],
  edges: Rect,
): NonNullable<WordRoom['start']> {
  const row = { left: x, right: x, top: y - LABEL.top, bottom: y - LABEL.bottom };
  const near = others.filter((box) => overlapDown(row, box));
  const right = Math.min(
    edges.right - x,
    ...near.filter((box) => box.right > x).map((box) => box.left - x - GAP),
  );
  const left = Math.min(
    x - edges.left,
    ...near.filter((box) => box.left < x).map((box) => x - box.right - GAP),
  );
  const wanted = ENOUGH * Math.min(LABEL.widest, lengthOf(label, 'label'));
  const side = right >= wanted || (left < wanted && right >= left) ? 'right' : 'left';
  const room = side === 'right' ? right : left;
  return { side, width: Math.floor(Math.min(LABEL.widest, Math.max(LABEL.narrowest, room))) };
}
