// The camera while a trip is planned: one slow move towards the start, then one to the start with
// every place that can be the destination. A step that comes early does not wait for the first one.
// Once the user has moved the map, it is theirs.
import { useEffect, useRef, useState } from 'react';
import type { LatLngPoint } from '@wayfinder/shared';
import { prefersReducedMotion } from '../ui/reveal';
import { MOTION_MS } from '../ui/tokens';
import { visibleMapRect, type Rect, type Size } from './mapInsets';
import {
  allInRect,
  moveSoftly,
  sameView,
  startZoom,
  viewFor,
  viewOf,
  type View,
} from './planningCamera';
import { placeKey, withMinimumSpan, type LiveMap } from './planningMap';
import { useMapInsets } from './useMapFrame';
import type { useUserMoved } from './useUserMoved';

/** What the map shows, or will show when the camera has arrived. */
export interface Shown {
  view: View;
  size: Size;
  /** The part of the map that nothing covers. */
  free: Rect;
}

function isVector(map: google.maps.Map): boolean {
  try {
    return map.getRenderingType() === 'VECTOR';
  } catch {
    return false;
  }
}

export function usePlanningCamera(
  map: google.maps.Map | null,
  live: LiveMap | undefined,
  origin: LatLngPoint | null | undefined,
  moves: ReturnType<typeof useUserMoved>,
) {
  const { version, insets } = useMapInsets();
  const [shown, setShown] = useState<Shown | null>(null);
  const camera = useRef({
    planning: false,
    to: null as View | null,
    stop: () => undefined as void,
    /** The places it was moved to last, with the start. */
    places: new Set<string>(),
  });
  const isLive = live !== undefined;
  const found = live?.places ?? [];
  const foundKeys = found.map(({ position }) => placeKey(position)).join(' ');

  useEffect(() => {
    const now = camera.current;
    if (!map || !isLive) {
      now.stop();
      now.planning = false;
      now.to = null;
      return;
    }
    const isFirst = !now.planning;
    now.planning = true;
    const points = [...(origin ? [origin] : []), ...found.map(({ position }) => position)];
    now.places = new Set(points.map(placeKey));
    if (points.length === 0) return;

    const { clientWidth: width, clientHeight: height } = map.getDiv();
    const size = { width, height };
    const around = insets('planning');
    const free = visibleMapRect(size, around);
    const before = viewOf(map);
    if (!isFirst && moves.byUser()) {
      now.stop();
      if (before) setShown({ view: before, size, free });
      return;
    }
    const isStart = found.length === 0;
    const vector = isVector(map);
    const to = viewFor(isStart ? points : withMinimumSpan(points), size, around, {
      whole: !vector,
      ...(isStart && { zoom: startZoom(before?.zoom ?? 0) }),
    });
    if (!to || sameView(to, now.to)) return;
    now.stop();
    now.to = to;
    setShown({ view: to, size, free });
    moves.fitted();
    if (prefersReducedMotion()) return map.moveCamera(to);
    if (vector) {
      const ms = isStart ? MOTION_MS.toStart : MOTION_MS.toPlaces;
      now.stop = moveSoftly(map, to, ms, moves.ours);
      return;
    }
    // A raster map has no zooms in between: Google moves it, softly where it can.
    if (isStart) return map.panTo(to.center);
    const bounds = new google.maps.LatLngBounds();
    for (const point of withMinimumSpan(points)) bounds.extend(point);
    map.fitBounds(bounds, around);
  }, [map, isLive, origin?.lat, origin?.lng, foundKeys, version]);

  // The press itself, before Google sees it, so that a drag does not have to fight the camera.
  useEffect(() => {
    if (!map || !isLive) return;
    const quit = () => {
      camera.current.stop();
      moves.done();
    };
    const frame = map.getDiv();
    frame.addEventListener('pointerdown', quit, true);
    frame.addEventListener('wheel', quit, { capture: true, passive: true });
    frame.addEventListener('keydown', quit, true);
    return () => {
      quit();
      camera.current.to = null;
      frame.removeEventListener('pointerdown', quit, true);
      frame.removeEventListener('wheel', quit, true);
      frame.removeEventListener('keydown', quit, true);
    };
  }, [map, isLive]);

  /**
   * The question which place is meant has come, for places that are on the screen already: then the
   * camera stays. So it does when the user has moved the map to look at them.
   */
  function stays(places: readonly LatLngPoint[]): boolean {
    const known = camera.current.places;
    if (!map || !places.every((place) => known.has(placeKey(place)))) return false;
    if (moves.byUser()) return true;
    const { clientWidth: width, clientHeight: height } = map.getDiv();
    const size = { width, height };
    const free = visibleMapRect(size, insets('shown'));
    if (shown && allInRect(places, shown.view, size, free)) return true;
    known.clear(); // the map is fitted now, and its view is no longer this one
    return false;
  }

  return { shown: isLive ? shown : null, stays };
}
