// What the navigation view says about the route, in one place.
import { formatArrival, formatClock, type NavigationView } from '@wayfinder/shared';
import { deadlineMargin } from './lib/copy';
import { shortDeadline } from './trip/tripWords';

export interface Banner {
  text: string;
  tone: 'success' | 'warning' | 'error';
}

/** The banner and the live region say the same. */
export const WAY_ROUND_TAKEN = 'New route: it goes round the closed part';

export const stopName = (stop: NonNullable<NavigationView['nextStop']>) => stop.name ?? stop.label;

/** `fresh`: the latest route arrived a moment ago. */
export function bannersOf(view: NavigationView, fresh: boolean): Banner[] {
  const { notice, deadline } = view;
  const banners: Banner[] = [];
  const add = (tone: Banner['tone'], text: string) => banners.push({ tone, text });
  if (view.status !== 'active') return banners;

  if (view.arrived && view.nextStop) add('success', `Arrived at ${stopName(view.nextStop)}`);
  if (view.waitingForLocation) add('warning', 'Waiting for location to refresh route');
  if (view.reroutingPaused) add('warning', 'Rerouting paused');
  else if (view.offRoute && notice !== 'reroute_failed') {
    add('warning', 'Off route. Finding a new route…');
  }
  if (notice === 'reroute_failed') {
    add(
      'error',
      view.offRoute
        ? // After the last try nothing is tried: "Rerouting paused" is said too.
          `Off route. No new route found${view.reroutingPaused ? '' : ', trying again'}. Go back to the shown route if you can.`
        : "Couldn't update the route. Keep following the current one.",
    );
  }
  if (notice === 'refresh_failed' && !view.rerouting) {
    add('error', "Couldn't refresh the route. Trying again shortly.");
  }
  if (fresh && notice === 'rerouted') add('success', 'New route ready');
  if (fresh && notice === 'way_round') add('success', WAY_ROUND_TAKEN);
  if (fresh && notice === 'refreshed') add('success', 'Route refreshed');
  // The status goes on after the reroute. Once the trip is on time again, this is no longer true.
  if (deadline?.worseAfterReroute && deadline.status !== 'on_time') {
    add(
      'warning',
      `With the new route you may arrive after ${shortDeadline(deadline.display, view.timeZone)}.`,
    );
  }
  return banners;
}

/** "ETA 4:27 PM NT (17 min driving + 10 min at stops, as of 4:00 PM NT)" */
export function etaText({ eta, timeZone }: NavigationView): string | null {
  if (!eta) return null;
  const arrival = formatArrival(eta.arrivalIso, eta.asOfIso, timeZone);
  const asOf = formatClock(eta.asOfIso, timeZone);
  const stops = eta.stopMinutes > 0 ? ` + ${eta.stopMinutes} min at stops` : '';
  return `ETA ${arrival} (${eta.drivingMinutes} min driving${stops}, as of ${asOf})`;
}

const DEADLINE_TEXT = {
  on_time: 'On time',
  at_risk: 'At risk',
  late: 'Late',
  deadline_passed: 'Deadline passed',
  unresolvable_time: 'Deadline not checked',
} as const;

export function deadlineText({
  deadline,
}: {
  deadline: Omit<NonNullable<NavigationView['deadline']>, 'worseAfterReroute'> | null;
}): string | null {
  if (!deadline) return null;
  const margin = deadlineMargin(deadline);
  const text = deadlineChange(deadline);
  return margin ? `${text}, ${margin}` : text;
}

/** The status without the margin, which is another one every minute. */
export const deadlineChange = ({
  status,
  display,
}: Pick<NonNullable<NavigationView['deadline']>, 'status' | 'display'>) =>
  `${DEADLINE_TEXT[status]}: arrive by ${display}`;
