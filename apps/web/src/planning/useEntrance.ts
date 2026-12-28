import { useEffect, useState } from 'react';
import { prefersReducedMotion } from '../ui/reveal';
import { MOTION_MS } from '../ui/tokens';

/** Whatever the user does. A drag of the map begins with a press. */
const INPUTS = ['pointerdown', 'click', 'keydown', 'wheel'] as const;

/**
 * True for the moment in which the route of a new answer draws itself. It ends by itself and with
 * the first thing the user does, and it never comes back for this answer.
 */
export function useEntrance(isNew: boolean): boolean {
  const [entering, setEntering] = useState(() => isNew && !prefersReducedMotion());
  useEffect(() => {
    if (!entering) return;
    const end = () => setEntering(false);
    const timer = window.setTimeout(end, MOTION_MS.route);
    for (const input of INPUTS) {
      window.addEventListener(input, end, { capture: true, passive: true });
    }
    return () => {
      window.clearTimeout(timer);
      for (const input of INPUTS) window.removeEventListener(input, end, true);
    };
  }, [entering]);
  return entering;
}
