// Who each figure comes from, in one wording for the AI and AI-free views.
import type { RouteSource, StopTimeSource } from './schemas.js';

const DRIVING: Readonly<Record<RouteSource, string>> = {
  google_routes_traffic_aware: 'Driving time: Google estimate (with live traffic).',
  google_routes_without_live_traffic: 'Driving time: Google estimate (without live traffic).',
  google_routes_estimate: 'Driving time: Google driving estimate.',
};

/** For a route without stop times. */
export function routeSourceNote(source: RouteSource): string {
  return `Places from Google. ${DRIVING[source]}`;
}

/** For a plan, with the origin of each of its stop times. */
export function planSourceNote(
  source: RouteSource,
  stopTimes: readonly StopTimeSource[] = [],
): string {
  const asked = stopTimes.filter((origin) => origin === 'user').length;
  let times = 'fixed app estimates';
  if (asked > 0) {
    times = asked === stopTimes.length ? 'as you asked' : 'as you asked, or fixed app estimates';
  }
  return `${routeSourceNote(source)} Stop times: ${times}. Plan ranking: app calculation.`;
}
