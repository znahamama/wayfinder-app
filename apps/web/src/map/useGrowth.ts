import { useEffect, useState } from 'react';
import { prefersReducedMotion } from '../ui/reveal';
import { easeOut } from './planningCamera';

/**
 * From 0 to 1 in `ms`, frame by frame, once from the first render on. It is 1 at once when `growing`
 * ends earlier, and from the beginning without it or with less motion. Nothing runs after that.
 */
export function useGrowth(ms: number, growing: boolean): number {
  const [share, setShare] = useState(() => (growing && !prefersReducedMotion() ? 0 : 1));
  useEffect(() => {
    if (!growing || prefersReducedMotion()) return;
    const startedAt = performance.now();
    let frame = requestAnimationFrame(function step() {
      const t = Math.min(1, (performance.now() - startedAt) / ms);
      setShare(easeOut(t));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [ms, growing]);
  return growing ? share : 1;
}
