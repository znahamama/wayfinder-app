// What is left of the map between the card at the top and what stands below it: the bar, and on a phone
// also the sheet "Add a stop" and the open menu. It is measured, for the car and for the whole route.
import { useLayoutEffect, useRef } from 'react';
import { useMapInsets } from '../map/useMapFrame';

export function FreeMap() {
  const { tripFree } = useMapInsets();
  const box = useRef<HTMLDivElement>(null);
  // On a phone the map ends here too, so that Google's logo and terms are always seen (trip.css).
  useLayoutEffect(() => {
    const [free, trip] = [box.current, box.current?.parentElement];
    if (!free || !trip) return;
    tripFree(free);
    const root = document.documentElement.style;
    const measure = () => {
      const [end, bottom] = [free, trip].map((part) => part.getBoundingClientRect().bottom);
      root.setProperty('--wf-trip-below', `${Math.max(0, (bottom ?? 0) - (end ?? 0))}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    // Its place can change and not its size: then the card above it has another height.
    for (const part of [free, trip, free.previousElementSibling]) if (part) observer?.observe(part);
    return () => {
      observer?.disconnect();
      root.removeProperty('--wf-trip-below');
      tripFree(null);
    };
  }, [tripFree]);
  return <div ref={box} className="wf-trip-free" />;
}
