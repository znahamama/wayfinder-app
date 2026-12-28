import type { NavigationView } from '@wayfinder/shared';

/**
 * The 1-based position of the next stop among all stops, the destination included, for
 * "Stop {n} of {stopCount}". `nextStop.seq` is 0-based, and `stopsLeft` counts the next stop and
 * every one after it, so n = stopCount - stopsLeft + 1, which is seq + 1. Null without a next stop.
 */
export function stopPosition(
  view: Pick<NavigationView, 'nextStop' | 'stopCount' | 'stopsLeft'>,
): number | null {
  if (!view.nextStop) return null;
  return view.stopCount - view.stopsLeft + 1;
}
