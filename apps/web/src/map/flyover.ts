// The preview of a route: the camera tilts, follows the road from the start to the destination,
// stands still at each stop and at the destination, and goes back to the view from before. Loaded when it is
// first asked for (useFlyover.ts). It only moves the camera: nothing is asked of Google's services.
import {
  bearing,
  exactHaversineMeters,
  pointAt,
  trackOf,
  type LatLngPoint,
  type Track,
} from '@wayfinder/shared';
import { MOTION_MS } from '../ui/tokens';

export const TAKE_OFF_MS = 1_100;
/** On the road, however long it is. Each stop takes some of it, so that a trip with three is not long. */
const ROAD_MS = 7_000;
const ROAD_LESS_MS = 1_000;
/** At a stop, and at the destination: long enough to read the card. */
export const PAUSE_MS = 1_600;
export const HOLD_MS = 2_000;
export const LAND_MS = 1_000;
/** The map draws its markers a moment after the camera, so a card waits for that to be over. */
export const STEADY_MS = 100;

const roadMs = (stops: number) => ROAD_MS - stops * ROAD_LESS_MS;
/** All of it, from the first frame to the last. */
export const flightMs = (stops: number) =>
  TAKE_OFF_MS + roadMs(stops) + stops * PAUSE_MS + HOLD_MS + LAND_MS;

/** Google lowers it by itself where the zoom allows less. */
const TILT = 55;
/** The zoom that makes the road this long on the screen, so that no route rushes past. */
const ROAD_PX = 3_000;
const [MIN_ZOOM, MAX_ZOOM] = [11, 17];
/** Metres in a pixel at zoom 0 on the equator. */
const EQUATOR_M_PER_PX = 156_543;
/** The camera looks towards the road this far ahead, so that it does not turn at every corner. */
const LOOK_AHEAD_SHARE = 0.12;
const LOOK_AHEAD_MIN_M = 150;
/** How quickly it turns there. */
const TURN_MS = 350;
/** Of the time on the road, shared equally between the drives. The rest goes by their length. */
const EQUAL_SHARE = 0.3;

interface View {
  center: LatLngPoint;
  zoom: number;
  heading: number;
  tilt: number;
}
interface Phase {
  kind: 'take-off' | 'drive' | 'stand' | 'land';
  ms: number;
  /** Metres along the road. */
  from: number;
  to: number;
  /** On a drive its number, and while standing that of the place, both from 0. */
  place: number;
}

export interface Flight {
  path: readonly LatLngPoint[];
  /** The road of each drive. Empty: the stops are not known, and there are no pauses. */
  legs: readonly (readonly LatLngPoint[])[];
  /**
   * The place whose card can be read, from 0, the destination last. Null: its card goes, before the
   * camera moves on.
   */
  onPlace: (index: number | null) => void;
  /** With every frame, how much of the way is behind the camera. Every drive is an equal part of it. */
  onProgress: (share: number) => void;
  /** It has ended by itself, with the view from before. */
  onEnd: () => void;
  /** The map refused a move. */
  onFail: () => void;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
/** The shorter way round, in degrees from -180 to 180. */
const turn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
const mixViews = (a: View, b: View, t: number): View => ({
  center: {
    lat: mix(a.center.lat, b.center.lat, t),
    lng: mix(a.center.lng, b.center.lng, t),
  },
  zoom: mix(a.zoom, b.zoom, t),
  heading: a.heading + turn(a.heading, b.heading) * t,
  tilt: mix(a.tilt, b.tilt, t),
});

function viewOf(map: google.maps.Map): View {
  const center = map.getCenter();
  const zoom = map.getZoom();
  if (!center || zoom === undefined) throw new Error('The map has no view yet');
  return {
    center: { lat: center.lat(), lng: center.lng() },
    zoom,
    heading: map.getHeading() ?? 0,
    tilt: map.getTilt() ?? 0,
  };
}

function phasesOf(track: Track, legs: Flight['legs']): Phase[] {
  let along = 0;
  const cuts = legs
    .slice(0, -1)
    .map((leg) => (along = Math.min(track.length, along + trackOf(leg).length)));
  const ends = [...cuts, track.length];
  const onTheRoad = roadMs(cuts.length);
  const still = (kind: Phase['kind'], ms: number, at: number, place: number): Phase => ({
    kind,
    ms,
    from: at,
    to: at,
    place,
  });
  return [
    still('take-off', TAKE_OFF_MS, 0, 0),
    ...ends.flatMap((to, i): Phase[] => {
      const from = ends[i - 1] ?? 0;
      const share = track.length > 0 ? (to - from) / track.length : 0;
      const ms = onTheRoad * mix(share, 1 / ends.length, EQUAL_SHARE);
      return [
        { kind: 'drive', ms, from, to, place: i },
        still('stand', i < cuts.length ? PAUSE_MS : HOLD_MS, to, i),
      ];
    }),
    still('land', LAND_MS, track.length, cuts.length),
  ];
}

/** Starts with the next frame. Returns what ends it: at once, and with the view from before. */
export function fly(map: google.maps.Map, flight: Flight): () => void {
  const before = viewOf(map);
  const track = trackOf(flight.path);
  const phases = phasesOf(track, flight.legs);
  const drives = phases.filter(({ kind }) => kind === 'drive').length;
  const ahead = Math.max(LOOK_AHEAD_MIN_M, track.length * LOOK_AHEAD_SHARE);
  const shrink = Math.cos((before.center.lat * Math.PI) / 180);
  const fitting = Math.log2((EQUATOR_M_PER_PX * shrink * ROAD_PX) / Math.max(1, track.length));
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fitting));
  const roadAt = (along: number) => pointAt(track, along) ?? before.center;
  /** Null where the road ahead comes back to the same place, and at its end. */
  const towards = (along: number): number | null => {
    const [here, there] = [roadAt(along), roadAt(Math.min(track.length, along + ahead))];
    return exactHaversineMeters(here, there) > 1 ? bearing(here, there) : null;
  };

  let heading = towards(0) ?? before.heading;
  let shown: number | null = null;
  let over = false;
  let frame = 0;
  const startedAt = performance.now();
  let last = startedAt;

  function stop(): void {
    if (over) return;
    over = true;
    cancelAnimationFrame(frame);
    if (shown !== null) flight.onPlace(null);
    map.moveCamera(before);
  }

  function step(): void {
    const now = performance.now();
    let left = now - startedAt;
    const phase = phases.find(({ ms }) => {
      if (left < ms) return true;
      left -= ms;
      return false;
    });
    if (!phase) {
      stop();
      return flight.onEnd();
    }
    const part = ease(left / phase.ms);
    const along = mix(phase.from, phase.to, part);
    if (phase.kind === 'drive') {
      const to = towards(along);
      if (to !== null) heading += turn(heading, to) * (1 - Math.exp((last - now) / TURN_MS));
    }
    last = now;
    const onRoad = { center: roadAt(along), zoom, heading, tilt: TILT };
    map.moveCamera(
      phase.kind === 'take-off'
        ? mixViews(before, onRoad, part)
        : phase.kind === 'land'
          ? mixViews(onRoad, before, part)
          : onRoad,
    );
    const behind = {
      'take-off': 0,
      drive: phase.place + part,
      stand: phase.place + 1,
      land: drives,
    };
    flight.onProgress(behind[phase.kind] / drives);
    const readable =
      phase.kind === 'stand' && left >= STEADY_MS && left < phase.ms - MOTION_MS.leave;
    const place = readable ? phase.place : null;
    if (place !== shown) {
      shown = place;
      flight.onPlace(place);
    }
    frame = requestAnimationFrame(guarded);
  }

  function guarded(): void {
    try {
      step();
    } catch {
      try {
        stop();
      } catch {
        // The map takes no moves at all, so there is nothing to put back.
      }
      flight.onFail();
    }
  }
  frame = requestAnimationFrame(guarded);
  return stop;
}
