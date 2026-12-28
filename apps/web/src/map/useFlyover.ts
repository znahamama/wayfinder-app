// When the route can be previewed, and everything that ends a preview. The camera itself is in
// flyover.ts, which is loaded with the first press.
import { useEffect, useRef, useState } from 'react';
import type { LatLngPoint } from '@wayfinder/shared';
import { prefersReducedMotion } from '../ui/reveal';
import { legSegments, type MapRoute, type PlanningMapModel } from './planningMap';

/** Maps that refused a camera move: they are not asked again. */
const grounded = new WeakSet<google.maps.Map>();

/** Only a vector map can tilt and turn. It says which it is once it has started. */
function useIsVector(map: google.maps.Map | null): boolean {
  const [vector, setVector] = useState(false);
  useEffect(() => {
    if (!map) return;
    const read = () => setVector(map.getRenderingType() === 'VECTOR');
    try {
      read();
      const listener = map.addListener('renderingtype_changed', read);
      return () => listener.remove();
    } catch {
      // A map that cannot say it has no preview, and nothing else changes.
      setVector(false);
    }
  }, [map]);
  return vector;
}

export function useFlyover(
  map: google.maps.Map | null,
  model: PlanningMapModel,
  route: MapRoute | undefined,
  path: readonly LatLngPoint[],
  /** Goes up when the free part of the map changes: the view from before then fits no more. */
  resizes: number,
) {
  const { flying: wanted = false, onFly } = model;
  const vector = useIsVector(map);
  /** The place whose card is shown, from 0, the destination last. */
  const [place, setPlace] = useState<number | null>(null);
  /** The places behind the camera. The start is the first one. */
  const [reached, setReached] = useState(1);
  /** The line that fills. It changes with every frame, so not through React. */
  const line = useRef<HTMLSpanElement>(null);
  const possible =
    map !== null &&
    vector &&
    onFly !== undefined &&
    path.length > 1 &&
    !grounded.has(map) &&
    !prefersReducedMotion();
  const flying = possible && wanted;
  const tell = useRef(onFly);
  tell.current = onFly;
  const size = useRef(resizes);

  useEffect(() => {
    if (wanted && !possible) tell.current?.(false);
  }, [wanted, possible]);

  useEffect(() => {
    const resized = size.current !== resizes;
    size.current = resizes;
    if (!map || !route || !flying) return;
    if (resized) return tell.current?.(false);
    let over = false;
    let land: (() => void) | null = null;
    const end = () => {
      if (over) return;
      over = true;
      land?.();
      setPlace(null);
      setReached(1);
    };
    const quit = () => {
      if (over) return;
      end();
      tell.current?.(false);
    };
    const fail = () => {
      grounded.add(map);
      quit();
    };
    import('./flyover')
      .then(({ fly }) => {
        if (over) return;
        const legs = legSegments(route);
        land = fly(map, {
          path,
          legs,
          onPlace: (index) => {
            setPlace(index);
            if (index !== null) setReached(index + 2);
          },
          onProgress: (share) => {
            if (line.current) line.current.style.transform = `scaleX(${share})`;
          },
          onEnd: quit,
          onFail: fail,
        });
      })
      .catch(() => {
        if (!over) fail();
      });
    // The press itself, before Google sees it: a drag then begins from the view from before.
    const frame = map.getDiv();
    const onKey = ({ key }: KeyboardEvent) => {
      if (key !== 'Tab' && key !== 'Shift') quit();
    };
    frame.addEventListener('pointerdown', quit, true);
    frame.addEventListener('wheel', quit, { capture: true, passive: true });
    frame.addEventListener('keydown', onKey, true);
    return () => {
      frame.removeEventListener('pointerdown', quit, true);
      frame.removeEventListener('wheel', quit, true);
      frame.removeEventListener('keydown', onKey, true);
      end();
    };
  }, [map, flying, route?.key, resizes]);

  return { possible, flying, place, reached, line };
}
