// ETA and deadline status of a trip under way. One whole-minute arrival is both shown and compared
// with the deadline, so the two can never disagree.
import type { Category, NavigationEta } from '@wayfinder/shared';
import { twelveHour, zoneLabel } from '@wayfinder/shared';
import { compareDeadline, deadlineAt, type DeadlineResult } from '../ai/deadlineCheck.js';
import { arrivalAt, visitOf } from '../ai/stopDuration.js';

const MINUTE_MS = 60_000;

export interface StopAhead {
  category: Category | null;
  dwellMin: number | null;
}

/** The arrival at the destination. A route that is only offered has no next stop yet. */
export type FinalEta = Omit<NavigationEta, 'next'>;

const visitAt = ({ category, dwellMin }: StopAhead) =>
  category ? visitOf(category, dwellMin) : { minutes: dwellMin ?? 0 };
const isUnknown = ({ category, dwellMin }: StopAhead) => !category && dwellMin === null;
const minuteOf = (ms: number) => Math.floor(ms / MINUTE_MS);

/**
 * Google's driving time for what is left of the route: the legs after the next stop in full, and the
 * way to that stop by the distance still ahead. Traffic is only as new as the route.
 */
export function drivingLeft(
  route: { durationSeconds: number; legs: readonly { durationSeconds: number }[] },
  /** How much of the way to the next stop is driven, from 0 to 1. */
  driven: number,
): number {
  return laterLegs(route) + nextLegLeft(route, driven);
}

type Timed = Parameters<typeof drivingLeft>[0];
const laterLegs = ({ legs }: Timed) =>
  legs.slice(1).reduce((sum, leg) => sum + leg.durationSeconds, 0);
/** Of that, the way to the next stop. */
const nextLegLeft = (route: Timed, driven: number) =>
  (route.durationSeconds - laterLegs(route)) * (1 - driven);

/**
 * The way to the next stop. The minutes are the seconds left and not the difference of two times
 * that are shown: that one can go up again while the car drives.
 */
export function nextStopEta(
  nowMs: number,
  route: Timed,
  driven: number,
  meters: number,
): NonNullable<NavigationEta['next']> {
  const seconds = nextLegLeft(route, driven);
  return {
    arrivalIso: etaOf(nowMs, seconds, []).arrivalIso,
    minutes: Math.max(1, Math.ceil(seconds / 60)),
    meters: Math.max(0, Math.round(meters)),
  };
}

/** `stops` are the stops not completed yet, without the destination. */
export function etaOf(
  nowMs: number,
  drivingSeconds: number,
  stops: readonly StopAhead[],
): FinalEta {
  const { arrivalMs, stopMinutes } = arrivalAt(nowMs, drivingSeconds, stops.map(visitAt));
  // Rounded up, so it is never better than the real one. Driving is the rest of the line, counted
  // from the minute that is shown for "as of", so that the parts add up.
  const shownMs = Math.ceil(arrivalMs / MINUTE_MS) * MINUTE_MS;
  return {
    arrivalIso: new Date(shownMs).toISOString(),
    asOfIso: new Date(nowMs).toISOString(),
    drivingMinutes: shownMs / MINUTE_MS - minuteOf(nowMs) - stopMinutes,
    stopMinutes,
    stopTimeUnknown: stops.some(isUnknown),
  };
}

/**
 * The user is at the first of `stops` since `arrivedAtMs`. The arrival stays the one from that moment
 * until the planned visit is over, and moves with the clock from then on. The minutes of this visit
 * run down meanwhile, so that the parts still add up.
 */
export function etaAtStop(
  arrivedAtMs: number,
  nowMs: number,
  drivingSeconds: number,
  stops: readonly StopAhead[],
): FinalEta {
  const [here, ...later] = stops;
  const visitMs = here ? visitAt(here).minutes * MINUTE_MS : 0;
  if (nowMs >= arrivedAtMs + visitMs) {
    const stopTimeUnknown = stops.some(isUnknown);
    return { ...etaOf(nowMs, drivingSeconds, later), stopTimeUnknown };
  }
  const planned = etaOf(arrivedAtMs, drivingSeconds, stops);
  return {
    ...planned,
    asOfIso: new Date(nowMs).toISOString(),
    stopMinutes: planned.stopMinutes - (minuteOf(nowMs) - minuteOf(arrivedAtMs)),
  };
}

/** The existing check, on the arrival that is shown. */
export function deadlineStatus(
  deadlineMs: number,
  eta: FinalEta,
  drivingSeconds: number,
  timeZone: string,
): DeadlineResult {
  const nowMs = Date.parse(eta.asOfIso);
  return compareDeadline(deadlineAt(deadlineMs, nowMs, timeZone), {
    nowMs,
    arrivalMs: Date.parse(eta.arrivalIso),
    drivingSeconds,
  });
}

/**
 * The same for a card that waits for a decision. It can stay open past midnight, so it names the
 * weekday where the page of the trip says "tomorrow", as it does for an arrival.
 */
export function cardDeadline(...args: Parameters<typeof deadlineStatus>): DeadlineResult {
  const [deadlineMs, , , timeZone] = args;
  const result = deadlineStatus(...args);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
  const display = result.display.replace(
    /^(.*) tomorrow /,
    (_, time: string) => `${weekday.format(deadlineMs)} ${time} `,
  );
  return { ...result, display };
}

/** The deadline in the words of this moment: "tomorrow" becomes "today" after midnight. */
export function deadlineDisplay(
  trip: { deadlineAt: Date | null; deadlineLocal: string | null; timezone: string },
  nowMs: number,
): string | null {
  const { deadlineAt: instant, deadlineLocal, timezone } = trip;
  if (instant) return deadlineAt(instant.getTime(), nowMs, timezone).display;
  return deadlineLocal && `${twelveHour(deadlineLocal)} ${zoneLabel(timezone)}`;
}

const SEVERITY: Partial<Record<DeadlineResult['status'], number>> = {
  on_time: 0,
  at_risk: 1,
  late: 2,
  deadline_passed: 3,
};

export function isWorse(
  now: DeadlineResult['status'] | undefined,
  before: DeadlineResult['status'] | undefined,
): boolean {
  const [a, b] = [now && SEVERITY[now], before && SEVERITY[before]];
  return a !== undefined && b !== undefined && a > b;
}
