// The camera of the driving view, as numbers only: which way it looks, how quickly it turns, how much of
// the map it shows, and where the middle of the map has to be so that the car is seen at a given place.
import { exactHaversineMeters, type LatLngPoint } from '@wayfinder/shared';
import { bearing, pointAt, type Track } from './routeProgress';

/** Degrees from straight down. */
export const DRIVING_TILT = 50;
/** Where the car is, from the top of the free part of the map: in the lower third, looking ahead. */
export const CAR_AT = 0.75;

/** The road counts from this far behind the car to this far ahead: a corner is one long turn. */
const LOOK_M = 25;
/**
 * A fast car looks as far ahead as it comes in this time. The camera needs about a second for a corner,
 * so it begins before the car is there, and corners close to each other are one turn.
 */
const LOOK_AHEAD_S = 0.9;
/** The arrow points along this much of the road, or as far as the car comes in this time. */
const ARROW_M = 8;
const ARROW_S = 0.15;
/** The most the arrow turns in a second: turning around is seen, and not a jump. */
const ARROW_PER_S = 540;
/** Where the road turns back on itself its two ends meet, and they say nothing. */
const MIN_CHORD_M = 10;
/** How quickly the camera turns, and the most it turns in a second. */
const TURN_MS = 500;
const MAX_TURN_PER_S = 70;
/** Longer than this between two frames is a pause and no time to turn in: it counts as one frame. */
const PAUSE_MS = 100;
const FRAME_MS = 16;
/** Closer than this it has arrived. */
const ARRIVED_DEG = 0.2;
/** Google's camera, measured: a lens of 25 degrees from the top to the bottom of the map. */
const LENS = 0.5 / Math.tan((12.5 * Math.PI) / 180);
const TILE_PX = 256;

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The short way round, from -180 to 180. */
export const turnBetween = (from: number, to: number): number =>
  ((((to - from) % 360) + 540) % 360) - 180;

/** Which way the road goes around the car, at this many metres a second. Null where it does not say. */
export function roadDirection(track: Track, along: number, speed = 0): number | null {
  return directionBetween(track, along - LOOK_M, along + Math.max(LOOK_M, speed * LOOK_AHEAD_S));
}

/** Which way the car itself is facing. */
export function carDirection(track: Track, along: number, speed: number): number | null {
  const span = Math.max(ARROW_M, speed * ARROW_S);
  return directionBetween(track, along - span, along + span, 1);
}

/** Which way the route goes on from here, for a car of which no direction is known. */
export function routeAhead(track: Track, along: number): number | null {
  return directionBetween(track, along, along + LOOK_M);
}

function directionBetween(track: Track, from: number, to: number, chord = MIN_CHORD_M) {
  const a = pointAt(track, Math.max(0, from));
  const b = pointAt(track, Math.min(track.length, to));
  return a && b && exactHaversineMeters(a, b) >= chord ? bearing(a, b) : null;
}

/** The heading `ms` later. It is `to` itself once it has arrived. */
export function turnTowards(from: number, to: number, ms: number): number {
  const time = ms > PAUSE_MS ? FRAME_MS : Math.max(0, ms);
  const most = (MAX_TURN_PER_S * time) / 1000;
  const left = turnBetween(from, to);
  if (Math.abs(left) <= ARRIVED_DEG) return to;
  return (from + within(left * (1 - Math.exp(-time / TURN_MS)), -most, most) + 360) % 360;
}

/** The heading of the arrow `ms` later. */
export function arrowTowards(from: number, to: number, ms: number): number {
  const most = (ARROW_PER_S * Math.max(0, ms)) / 1000;
  const left = turnBetween(from, to);
  return Math.abs(left) <= most ? to : (from + Math.sign(left) * most + 360) % 360;
}

/** The streets around the user, with their names. */
export const STREET_ZOOM = 17;
/** From this many metres a second on, this zoom. In a city it is always the first one. */
const ZOOMS = [
  [20, STREET_ZOOM],
  [42, 16.5],
  [70, 16],
  [140, 15.5],
] as const;

/** A faster car needs to see more of the road ahead. */
export function zoomAt(speed: number): number {
  let [below, zoom] = [0, STREET_ZOOM];
  for (const [mps, at] of ZOOMS) {
    if (speed <= mps) return zoom + ((at - zoom) * (speed - below)) / (mps - below);
    [below, zoom] = [mps, at];
  }
  return zoom;
}

/** How quickly the zoom changes, and the most it does in a second. */
const ZOOM_MS = 900;
const MAX_ZOOM_PER_S = 0.6;
const ZOOM_THERE = 0.003;

/** The zoom `ms` later. It is `to` itself once it has arrived. */
export function zoomTowards(from: number, to: number, ms: number): number {
  const time = ms > PAUSE_MS ? FRAME_MS : Math.max(0, ms);
  const most = (MAX_ZOOM_PER_S * time) / 1000;
  const left = to - from;
  if (Math.abs(left) <= ZOOM_THERE) return to;
  return from + within(left * (1 - Math.exp(-time / ZOOM_MS)), -most, most);
}

/** Google allows less tilt when the map is zoomed out. The numbers are from its documentation. */
export const tiltAt = (zoom: number): number =>
  Math.min(DRIVING_TILT, 30 + 3.75 * within(zoom - 10, 0, 4) + 15 * within(zoom - 14, 0, 1.5));

export interface CameraView {
  zoom: number;
  heading: number;
  tilt: number;
}

/**
 * The centre of the map that shows `at` this many pixels right of the middle and below it. `height`
 * is that of the whole map: the camera is further away from a taller one.
 */
export function centreFor(
  at: LatLngPoint,
  { zoom, heading, tilt }: CameraView,
  off: { x: number; y: number },
  height: number,
): LatLngPoint {
  if (off.x === 0 && off.y === 0) return at;
  const distance = height * LENS;
  const [sin, cos] = [Math.sin(radians(tilt)), Math.cos(radians(tilt))];
  const depth = tilt === 0 ? 1 : (distance * cos + off.y * sin) / distance;
  // On the ground, in pixels of the flat map: how far `at` is right of the centre and ahead of it.
  const [right, ahead] = [(off.x * cos) / depth, -off.y / depth];
  const [hSin, hCos] = [Math.sin(radians(heading)), Math.cos(radians(heading))];
  const degrees = 360 / (TILE_PX * 2 ** zoom);
  return {
    lat: at.lat - (ahead * hCos - right * hSin) * degrees * Math.cos(radians(at.lat)),
    lng: at.lng - (ahead * hSin + right * hCos) * degrees,
  };
}
