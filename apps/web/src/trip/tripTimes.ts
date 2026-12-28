// The words of the bar for what is left of the way and for when it ends. Every number comes from the
// server: here it is only written.
import { formatDistance, type NavigationView } from '@wayfinder/shared';
import { formatArrivalTime, formatDuration, formatShortArrival } from '../lib/format';
import { deadlineText, etaText, stopName } from '../navigationBanners';
import { atTime } from './tripWords';

/** While a closed road is ahead, nothing in the bar may look certain. */
export const IF_OPEN = 'if the road were open';
export const TIMES_IF_OPEN = `Times ${IF_OPEN}`;
export const STOP_TIME_UNKNOWN = 'The time at some stops is not known and not included.';
export const WITHOUT_STOP_TIME = 'Without the time at some stops.';
export const isClosed = ({ closure }: NavigationView) => closure?.place === 'ahead';
/** Off the route nothing more counts as driven, so every figure is from there. */
export const FROM_LAST_POINT = 'from your last point on the route';
export const NOT_KNOWN = 'Not known if on time';
/** What a time depends on is said with it. */
export const withLimits = (view: NavigationView, line: string | null) =>
  line &&
  [line, ...(isClosed(view) ? [IF_OPEN] : []), ...(view.offRoute ? [FROM_LAST_POINT] : [])].join(
    ', ',
  );
/** Off the route "On time" would be a claim. A warning that is there stays. */
export const isUnsure = ({ offRoute, deadline }: NavigationView) =>
  offRoute && deadline?.status === 'on_time';
/** Green would be a claim: off the route, and as long as the road ahead is closed. */
export const isInDoubt = (view: NavigationView) =>
  isUnsure(view) || (isClosed(view) && view.deadline?.status === 'on_time');
export const deadlineLine = (view: NavigationView) =>
  view.deadline && isUnsure(view)
    ? `${NOT_KNOWN}: arrive by ${view.deadline.display}`
    : withLimits(view, deadlineText(view));

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const inWords = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return count(minutes, 'minute');
  const rest = minutes % 60;
  return rest === 0 ? count(hours, 'hour') : `${count(hours, 'hour')} ${count(rest, 'minute')}`;
};

/** Below 1 km in steps of 10 m: it changes with every position. */
export const roughDistance = (meters: number) =>
  formatDistance(meters < 1000 ? Math.round(meters / 10) * 10 : meters);

/** The way to the next stop. Null while the user is at one, or when no route is known. */
export function wayLeft(view: NavigationView) {
  const { eta, nextStop, timeZone } = view;
  if (!eta?.next || !nextStop) return null;
  const { minutes, meters, arrivalIso } = eta.next;
  const name = stopName(nextStop);
  const distance = roughDistance(meters);
  const arrival = formatArrivalTime(arrivalIso, eta.asOfIso, timeZone);
  const far = distance.replace(' km', ' kilometres').replace(' m', ' metres');
  return {
    name,
    minutes: formatDuration(minutes * 60),
    distance,
    arrival: formatShortArrival(arrivalIso, eta.asOfIso, timeZone),
    /** For a screen reader. */
    full: withLimits(view, `${inWords(minutes)} to ${name}, ${far}, arrival ${arrival}`),
  };
}

/** The user is at the destination: nothing is left of the way. */
export const isThere = ({ arrived, nextStop }: NavigationView) =>
  arrived && nextStop?.kind === 'destination';

/** The end of the trip: "Avalon Mall at 6:01 PM". The name can be shortened, and the time never. */
export function finalArrival(view: NavigationView, name: string | null) {
  const { eta, timeZone } = view;
  if (!eta) return null;
  const { arrivalIso, asOfIso } = eta;
  const full = formatArrivalTime(arrivalIso, asOfIso, timeZone);
  return {
    label: name ?? 'Final arrival',
    time: name
      ? atTime(arrivalIso, asOfIso, timeZone)
      : formatShortArrival(arrivalIso, asOfIso, timeZone),
    /** For a screen reader. */
    full: withLimits(view, name ? `Final arrival at ${name}, ${full}` : `Final arrival ${full}`),
  };
}

export type Doing = 'good' | 'risk' | 'late' | 'open';
/**
 * How the trip is doing, for the colour of the minutes. The words are in the bar too. Nothing is good
 * while a closed road is ahead, off the route or when the deadline could not be checked.
 */
export function doing(view: NavigationView): Doing {
  switch (view.deadline?.status) {
    case 'late':
    case 'deadline_passed':
      return 'late';
    case 'at_risk':
      return view.offRoute ? 'open' : 'risk';
    case 'unresolvable_time':
      return 'open';
    default:
      return isClosed(view) || view.offRoute ? 'open' : 'good';
  }
}

/** Closer than this to the stop, the user may be there before the app notices. */
export const NEAR_M = 200;
/** "Mark as arrived" is likely to be needed: the stop is near, or no position is coming in. */
export function mayHaveArrived(view: NavigationView, noPosition: boolean): boolean {
  const meters = view.eta?.next?.meters;
  const lost = noPosition || view.waitingForLocation || view.position === null;
  return lost || (meters !== undefined && meters < NEAR_M);
}

/** The full sentences behind the short ones of the bar. For the menu. */
export function menuNotes(view: NavigationView): string[] {
  if (isThere(view)) return [];
  return [
    withLimits(view, etaText(view)),
    // Where the times are from is said once, in the line above.
    deadlineLine({ ...view, offRoute: view.offRoute && (isUnsure(view) || !view.eta) }),
    view.eta?.stopTimeUnknown ? STOP_TIME_UNKNOWN : null,
  ].filter((note) => note !== null);
}
