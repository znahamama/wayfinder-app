// Moves the dot, the split of the route and the camera together. A real device: from one position to
// the next (glide.ts). The simulator: where its car is, for every frame. It writes to Google's objects
// itself: React draws where things end up, once for each answer, and nothing is rendered in between.
import { useCallback, useEffect, useRef } from 'react';
import { exactHaversineMeters, type LatLngPoint } from '@wayfinder/shared';
import { prefersReducedMotion } from '../ui/reveal';
import type { Heading } from './drivenRoad';
import { arrowTowards, carDirection, roadDirection, routeAhead } from './drivingView';
import { DUE_MS, glideOf, NEWS_DUE_MS } from './glide';
import { between, pointAt, splitAt, type Track } from './routeProgress';

/** A device that wakes up somewhere else. No car does this between two samples. */
const JUMP_M = 2_000;

/** A car whose road is known at every moment. Only the simulator has one. */
export interface DrivenCar {
  at: (now: number) => CarNow;
}
export interface CarNow {
  place: LatLngPoint;
  /** What it drives on, also beside the route, and how far along that it is. */
  road: Track;
  roadM: number;
  /** In metres a second. */
  speed: number;
  /** How far along the route of this revision it is. */
  revision: number;
  along: number;
}
export interface Drive {
  car: DrivenCar;
  /** False: Pause. The car comes to a stop and stays there. */
  playing: boolean;
}

export interface GlideTarget {
  track: Track | null;
  /** Of the route that `track` is. */
  revision: number | null;
  along: number;
  position: LatLngPoint | null;
  heading: Heading;
  /** At the next stop. The card says so, and the map must soon agree with it. */
  arrived: boolean;
  drive?: Drive | undefined;
}

interface Shown {
  track: Track | null;
  along: number;
  place: LatLngPoint;
  /** Of the arrow. Null: it is hidden. */
  heading: number | null;
}

export type OnMove = (
  at: LatLngPoint,
  direction: number | null,
  ahead: number | null,
  /** Null says nothing of it: the camera keeps its zoom. */
  speed: number | null,
) => boolean;

const NOWHERE: LatLngPoint = { lat: 0, lng: 0 };
const roadAt = (track: Track | null, along: number) => (track && pointAt(track, along)) ?? NOWHERE;
const minus = (a: LatLngPoint, b: LatLngPoint) => ({ lat: a.lat - b.lat, lng: a.lng - b.lng });
const plus = (a: LatLngPoint, b: LatLngPoint) => ({ lat: a.lat + b.lat, lng: a.lng + b.lng });

/**
 * `onMove` gets where the car is, which way the road goes there, which way the route goes on (for as
 * long as no direction is known) and the speed, all for the camera. It returns false while the camera
 * still moves: then it is called for the next frame too, also when the car stands.
 */
export function useGlide(
  target: GlideTarget,
  onMove: OnMove,
  /** The compass direction that is up on the map. The arrow is drawn on the screen. */
  mapHeading: () => number,
) {
  const parts = useRef({
    marker: null as google.maps.marker.AdvancedMarkerElement | null,
    driven: null as google.maps.Polyline | null,
    ahead: null as google.maps.Polyline | null,
    arrow: null as HTMLElement | null,
  });
  const shown = useRef<Shown | null>(null);
  const last = useRef({
    position: null as LatLngPoint | null,
    /** Until then the glide holds its speed. */
    dueAt: 0,
    speed: 0,
    arrived: false,
    frameAt: 0,
  });
  const moved = useRef(onMove);
  moved.current = onMove;
  const up = useRef(mapHeading);
  up.current = mapHeading;

  const drawRoad = useCallback(() => {
    const now = shown.current;
    if (!now?.track) return;
    const { driven, ahead } = splitAt(now.track, now.along);
    parts.current.driven?.setPath(driven);
    parts.current.ahead?.setPath(ahead);
  }, []);
  const drawDot = useCallback(() => {
    const now = shown.current;
    if (!now) return;
    const { marker, arrow } = parts.current;
    if (marker) marker.position = now.place;
    if (!arrow) return;
    arrow.hidden = now.heading === null;
    if (now.heading === null) return;
    const onScreen = Math.round(now.heading - up.current() + 360) % 360;
    arrow.style.transform = `rotate(${onScreen}deg)`;
  }, []);

  const { track, revision, along, position, heading, arrived } = target;
  // A production build leaves out all that is only for the simulator.
  const drive = import.meta.env.DEV ? target.drive : undefined;
  const { lat, lng } = position ?? {};
  useEffect(() => {
    const start = performance.now();
    const before = last.current;
    if (lat === undefined || lng === undefined) {
      shown.current = null;
      last.current = { ...before, position: null, speed: 0, arrived };
      return;
    }
    const calm = prefersReducedMotion();
    let frame = 0;
    /** Draws one frame. True when there must be another one. */
    const draw = (
      now: Shown,
      camera: { direction: number | null; speed: number | null },
      atOnce = false,
    ): boolean => {
      const drawn = shown.current;
      const time = performance.now();
      const ms = time - last.current.frameAt;
      last.current.frameAt = time;
      const goal = now.heading;
      const from = atOnce ? null : (drawn?.heading ?? null);
      const arrow = goal === null || from === null ? goal : arrowTowards(from, goal, ms);
      shown.current = { ...now, heading: arrow };
      // The first frame puts back what React has just set.
      if (frame === 0 || drawn?.along !== now.along) drawRoad();
      // The camera first: the arrow is drawn for the map as it is turned now.
      const ahead = now.track && routeAhead(now.track, now.along);
      const still = moved.current(now.place, camera.direction, ahead, camera.speed);
      drawDot();
      return !still || arrow !== goal;
    };

    if (drive && !calm) {
      const step = () => {
        const { place, road, roadM, speed, ...on } = drive.car.at(performance.now());
        const drawn = shown.current;
        // A new route is on the map a moment after the car has got it.
        const split =
          on.revision === revision ? on.along : drawn?.track === track ? drawn.along : 0;
        const facing = carDirection(road, roadM, speed) ?? drawn?.heading ?? null;
        const more = draw(
          { track, along: split, place, heading: facing },
          {
            direction: roadDirection(road, roadM, speed),
            // Pause is no slow traffic: the map stays as it is.
            speed: drive.playing ? speed : null,
          },
        );
        if (drive.playing || speed > 0 || more) frame = requestAnimationFrame(step);
      };
      last.current = { ...before, position: { lat, lng }, speed: 0, arrived };
      step();
      return () => cancelAnimationFrame(frame);
    }

    const to = { lat, lng };
    const from = shown.current?.place ?? null;
    const newPlace = before.position?.lat !== lat || before.position.lng !== lng;
    const news = arrived && !before.arrived;
    let dueAt = newPlace ? start + DUE_MS : before.dueAt;
    if (news) dueAt = Math.min(dueAt, start + NEWS_DUE_MS);
    const atOnce = !from || calm || document.hidden || exactHaversineMeters(from, to) > JUMP_M;
    const splitFrom = shown.current?.track === track ? shown.current.along : 0;
    const offsetFrom = minus(from ?? to, roadAt(track, splitFrom));
    const offsetTo = minus(to, roadAt(track, along));
    // Along the road it can be further than in a straight line.
    const metres = atOnce ? 0 : Math.max(exactHaversineMeters(from, to), along - splitFrom);
    const glide = glideOf(metres, before.speed, dueAt - start, news);
    last.current = { ...before, position: to, dueAt, arrived };
    const step = () => {
      const ms = performance.now() - start;
      const { metres: gone, speed } = glide.at(ms);
      const part = ms >= glide.ms ? 1 : gone / metres;
      const split = part === 1 ? along : splitFrom + (along - splitFrom) * part;
      const place = plus(roadAt(track, split), between(offsetFrom, offsetTo, part));
      last.current.speed = part === 1 ? 0 : speed;
      const onRoad = heading === 'road';
      const direction = onRoad ? track && roadDirection(track, split, speed) : heading;
      const facing = onRoad ? track && carDirection(track, split, speed) : heading;
      const more = draw(
        { track, along: split, place: part === 1 ? to : place, heading: facing },
        { direction, speed: last.current.speed },
        atOnce,
      );
      if (part < 1 || more) frame = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [track, revision, along, lat, lng, heading, arrived, drive]);

  /** Google's objects come after the first render: each takes its place in the glide at once. */
  return {
    marker: useCallback((marker: google.maps.marker.AdvancedMarkerElement | null) => {
      parts.current.marker = marker;
      drawDot();
    }, []),
    arrow: useCallback((arrow: HTMLElement | null) => {
      parts.current.arrow = arrow;
      drawDot();
    }, []),
    driven: useCallback((line: google.maps.Polyline | null) => {
      parts.current.driven = line;
      drawRoad();
    }, []),
    ahead: useCallback((line: google.maps.Polyline | null) => {
      parts.current.ahead = line;
      drawRoad();
    }, []),
    /** Draws the arrow again when the map was turned. */
    redraw: drawDot,
    /** Where the dot is now. */
    place: useCallback(() => shown.current && shown.current.place, []),
  };
}
