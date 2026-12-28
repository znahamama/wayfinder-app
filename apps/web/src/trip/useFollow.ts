// The trip map's camera. It follows the user until they move, turn or tilt the map themselves, and
// shows the whole route when there is no position to follow. While it follows, the map is tilted and
// turned with the road. The whole route is flat with north up, and so is everything under reduced
// motion and on a map that cannot tilt.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LatLngPoint } from '@wayfinder/shared';
import { useMapInsets } from '../map/useMapFrame';
import { prefersReducedMotion } from '../ui/reveal';
import {
  CAR_AT,
  centreFor,
  STREET_ZOOM,
  tiltAt,
  turnBetween,
  turnTowards,
  zoomAt,
  zoomTowards,
} from './drivingView';

/** Google moves the map with these when it has the focus. */
const PAN_KEYS = /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/;
const ZOOM_KEYS = /^[-+=_]$/;
/** The zoom is another one than ours. */
const ZOOMED = 0.01;
/** After a press on one of Google's buttons: long enough to see whether it pans or zooms. */
const PRESS_MS = 300;
/** The centre is where it should be when it is this close, in degrees (about 10 cm). */
const CLOSE = 1e-6;
/** The user has turned or tilted the map, in degrees. Two fingers that zoom always turn a little. */
const BY_HAND_DEG = 0.5;
const BY_FINGERS_DEG = 8;

interface Put {
  zoom: number;
  heading: number;
  tilt: number;
  /** The map has shown it. One that has just started does so a moment later. */
  reached: boolean;
}

/** The map is turned or tilted by more than `limit` from what was put. */
function differs(map: google.maps.Map, put: Put, limit: number): boolean {
  const turned = Math.abs(turnBetween(put.heading, map.getHeading() ?? 0)) > limit;
  // Zoomed out, Google takes some of the tilt away by itself.
  const tilted = map.getZoom() === put.zoom && Math.abs((map.getTilt() ?? 0) - put.tilt) > limit;
  return turned || tilted;
}

/** Only a vector map can. It says which it is once it has started. */
const canTilt = (map: google.maps.Map) =>
  map.getRenderingType() === 'VECTOR' && !prefersReducedMotion();

export function useFollow(
  map: google.maps.Map | null,
  path: readonly LatLngPoint[],
  /** There is a position, and the trip is not over. */
  followable: boolean,
  place: () => LatLngPoint | null,
  /** Shown as a whole as long as it is there. Then the camera does what it did before. */
  area: readonly LatLngPoint[] | null = null,
) {
  const [wanted, setWanted] = useState(true);
  /** What the user wanted before `area`. Null without one. */
  const before = useRef<boolean | null>(null);
  const following = wanted && followable;
  const camera = useRef({
    following,
    zoom: STREET_ZOOM,
    /** The user has chosen the zoom. From then on it does not change with the speed. */
    zoomByHand: false,
    touches: new Set<number>(),
    held: false,
  });
  camera.current.following = following;
  const { insets } = useMapInsets();
  const insetsNow = useRef(insets);
  insetsNow.current = insets;
  /** The free part of the map, as it was measured last. */
  const room = useRef({ x: 0, flatY: 0, drivingY: 0, height: 0 });
  const view = useRef({
    /** Which way the road goes. It stays when the car stands still. */
    direction: null as number | null,
    /** Which way the route goes on. It counts until a direction is known. */
    ahead: null as number | null,
    heading: 0,
    /** For the speed of the car. The camera gets there little by little. */
    zoom: STREET_ZOOM,
    /** The camera has turned and zoomed up to this time. */
    turnedAt: 0,
    /** We are moving the map: a change now is ours. */
    moving: false,
    /** As it was put last. Null: another view, such as the whole route. */
    put: null as Put | null,
    /** Shown as a whole, for these insets. Null once the user has touched the map, or we follow. */
    fit: null as { points: readonly LatLngPoint[]; insets: typeof insets } | null,
  });

  const show = useCallback(
    (points: readonly LatLngPoint[]) => {
      if (!map || points.length === 0) return;
      const bounds = new google.maps.LatLngBounds();
      for (const point of points) bounds.extend(point);
      // On a vector map this also ends the tilt and the turn.
      map.fitBounds(bounds, insetsNow.current('shown'));
      view.current.put = null;
      view.current.fit = { points, insets: insetsNow.current };
    },
    [map],
  );
  const showRoute = useCallback(() => show(path), [show, path]);
  // Once for each route, and once when the trip is over, so that the user can move the map.
  useEffect(() => {
    if (!followable) showRoute();
  }, [showRoute, followable]);

  useEffect(() => {
    if (area) {
      before.current ??= wanted;
      camera.current.following = false; // at once, as below
      setWanted(false);
      show(area);
    } else if (before.current !== null) {
      const again = before.current;
      before.current = null;
      setWanted((now) => now || again);
    }
  }, [area, show]);

  /** What the camera should be for a car at `at`. */
  const aim = useCallback((shown: google.maps.Map, at: LatLngPoint, zoom: number) => {
    const { x, flatY, drivingY, height } = room.current;
    const driving = canTilt(shown);
    const [heading, tilt] = driving ? [view.current.heading, tiltAt(zoom)] : [0, 0];
    const y = driving ? drivingY : flatY;
    const center = centreFor(at, { zoom, heading, tilt }, { x, y }, height);
    return { driving, center, heading, tilt };
  }, []);

  const put = useCallback(
    (shown: google.maps.Map, at: LatLngPoint, newZoom?: number) => {
      const now = view.current;
      const zoom = newZoom ?? shown.getZoom() ?? STREET_ZOOM;
      const { driving, center, heading, tilt } = aim(shown, at, zoom);
      now.moving = true;
      try {
        shown.moveCamera({
          center,
          ...(newZoom !== undefined && { zoom }),
          // On a flat map nothing is said of the two, except to end them.
          ...((driving || shown.getHeading() || shown.getTilt()) && { heading, tilt }),
        });
      } finally {
        now.moving = false;
      }
      now.fit = null;
      now.put = { zoom, heading, tilt, reached: false };
      now.put.reached = !differs(shown, now.put, BY_HAND_DEG);
    },
    [aim],
  );

  /** At once, looking along the road. */
  const jump = useCallback(() => {
    const at = place();
    if (!map || !camera.current.following || !at) return;
    const now = view.current;
    now.heading = now.direction ?? now.ahead ?? now.heading;
    put(map, at, camera.current.zoom);
  }, [map, put]);

  /** Puts the car in what is free now. */
  const settle = useCallback(() => {
    if (!map) return;
    const { top, right, bottom, left } = insetsNow.current('car');
    const height = map.getDiv().clientHeight;
    const free = height - top - bottom;
    room.current = {
      x: (left - right) / 2,
      flatY: (top - bottom) / 2,
      drivingY: top + free * CAR_AT - height / 2,
      height,
    };
    jump();
  }, [map, jump]);
  // At once when the map gets another height, as on a phone with the sheet "Add a stop": the car must
  // not first go to one place with the map and a moment later to another.
  useEffect(() => {
    if (!map || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (map.getDiv().clientHeight !== room.current.height) settle();
    });
    observer.observe(map.getDiv());
    return () => observer.disconnect();
  }, [map, settle]);
  // Again when the card, the bar or the window needs the place of the car.
  useEffect(() => {
    if (!map) return;
    settle();
    // What is shown as a whole stays between the card and the bar when these change.
    const { fit } = view.current;
    if (fit && fit.insets !== insets) show(fit.points);
  }, [map, insets, settle, show]);
  useEffect(jump, [jump, following]);

  /**
   * Called for every frame of a glide. Two fingers are zooming: the map is theirs meanwhile. False
   * while the camera has not turned all the way yet, or has not the zoom for this speed.
   */
  const moveTo = useCallback(
    (
      at: LatLngPoint,
      direction: number | null,
      ahead: number | null = null,
      speed: number | null = null,
    ): boolean => {
      const now = view.current;
      now.direction = direction ?? now.direction;
      now.ahead = ahead ?? now.ahead;
      const { following: on, touches, held, zoom, zoomByHand } = camera.current;
      if (!map || !on) return true;
      const driving = canTilt(map);
      const to = driving ? (now.direction ?? now.ahead ?? now.heading) : now.heading;
      // Only a vector map has a zoom between two whole numbers.
      if (speed !== null && driving) now.zoom = zoomAt(speed);
      const zoomTo = driving && !zoomByHand ? now.zoom : zoom;
      const time = performance.now();
      if (held || touches.size >= 2) return now.heading === to;
      now.heading = turnTowards(now.heading, to, time - now.turnedAt);
      camera.current.zoom = zoomTowards(zoom, zoomTo, time - now.turnedAt);
      now.turnedAt = time;
      put(map, at, camera.current.zoom === zoom ? undefined : camera.current.zoom);
      return now.heading === to && camera.current.zoom === zoomTo;
    },
    [map, put],
  );

  // The next view of this map, a plan for example, is flat again.
  useEffect(() => {
    if (!map) return;
    return () => {
      view.current.put = null; // first, or it would look like a turn by hand
      if (map.getTilt() || map.getHeading()) map.moveCamera({ heading: 0, tilt: 0 });
    };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    const { touches } = camera.current;
    const release = () => {
      if (camera.current.following) setWanted(false);
    };
    const byHand = () => {
      const { put: ours, moving } = view.current;
      if (moving || !ours || !camera.current.following) return;
      const limit = touches.size >= 2 ? BY_FINGERS_DEG : BY_HAND_DEG;
      if (!ours.reached) ours.reached = !differs(map, ours, BY_HAND_DEG);
      else if (differs(map, ours, limit)) release();
    };
    const listeners = [
      map.addListener('dragstart', () => {
        if (touches.size < 2) release();
      }),
      map.addListener('zoom_changed', () => {
        const zoom = map.getZoom() ?? STREET_ZOOM;
        // Before we have put the map anywhere it still has the zoom of the view before this one.
        if (!camera.current.following || !view.current.put) return;
        if (Math.abs(zoom - camera.current.zoom) < ZOOMED) return; // ours
        camera.current.zoom = zoom;
        camera.current.zoomByHand = true;
      }),
      // A zoom around the pointer moves the centre. While the car stands still nothing else would
      // bring the user back to the middle.
      map.addListener('idle', () => {
        const [at, centre] = [place(), map.getCenter()];
        if (!at || !centre || !camera.current.following) return;
        const to = aim(map, at, map.getZoom() ?? STREET_ZOOM).center;
        const off = Math.max(Math.abs(centre.lat() - to.lat), Math.abs(centre.lng() - to.lng));
        if (off > CLOSE) moveTo(at, null);
      }),
      map.addListener('heading_changed', byHand),
      map.addListener('tilt_changed', byHand),
      map.addListener('renderingtype_changed', jump),
    ];
    const frame = map.getDiv();
    /** At once: Google zooms over several frames, and a zoom of ours would end that. */
    const zoomsByHand = () => {
      if (camera.current.following) camera.current.zoomByHand = true;
    };
    const onKey = (event: KeyboardEvent) => {
      view.current.fit = null;
      if (PAN_KEYS.test(event.key)) release();
      if (ZOOM_KEYS.test(event.key)) zoomsByHand();
    };
    const onWheel = () => {
      view.current.fit = null;
      zoomsByHand();
    };
    // Google's buttons are named in the browser's language, so what they do tells them apart: one
    // that moves the map and not its zoom is like dragging. The camera waits to see it.
    let press: number | undefined;
    const onClick = ({ target }: MouseEvent) => {
      if (!camera.current.following) return;
      if (!(target instanceof Element) || !target.closest('.gm-style button')) return;
      const [centre, zoom] = [map.getCenter(), map.getZoom()];
      camera.current.held = true;
      window.clearTimeout(press);
      press = window.setTimeout(() => {
        camera.current.held = false;
        const now = map.getCenter();
        const moved = centre && now && !now.equals(centre);
        const at = place();
        if (moved && map.getZoom() === zoom) release();
        else if (at) moveTo(at, null);
      }, PRESS_MS);
    };
    const onDown = (event: PointerEvent) => {
      view.current.fit = null;
      if (event.pointerType === 'touch') touches.add(event.pointerId);
    };
    const onUp = (event: PointerEvent) => touches.delete(event.pointerId);
    frame.addEventListener('keydown', onKey, true);
    frame.addEventListener('click', onClick, true);
    frame.addEventListener('pointerdown', onDown, true);
    frame.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    return () => {
      for (const listener of listeners) listener.remove();
      frame.removeEventListener('keydown', onKey, true);
      frame.removeEventListener('click', onClick, true);
      frame.removeEventListener('pointerdown', onDown, true);
      frame.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.clearTimeout(press);
      camera.current.held = false;
      touches.clear();
    };
  }, [map, moveTo, aim, jump]);

  return {
    following,
    moveTo,
    toggle: () => {
      setWanted(!following);
      if (!following) return;
      // At once: Google reports the zoom of the fit before the next render, and it is not the user's.
      camera.current.following = false;
      showRoute();
    },
  };
}
