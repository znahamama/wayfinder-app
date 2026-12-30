// How long a visit to a stop takes, as a server function. It is deliberately not a model tool:
// the model never does arithmetic on times. Values are fixed estimates.
import type { Category, StopTimeSource } from '@wayfinder/shared';
import { isCategory, type StopKind } from './stopKind.js';

const STOP_MINUTES: Readonly<Record<Category, number>> = {
  fuel: 7,
  coffee: 10,
  pharmacy: 10,
  grocery: 15,
  restaurant: 30,
  ev_charging: 25,
  parking: 0,
  atm: 3,
};

/** For a place that is none of these kinds, such as a mall. */
const OTHER_MINUTES = 20;

export function estimateStopDuration(kind: StopKind | undefined): number {
  return kind && isCategory(kind) ? STOP_MINUTES[kind] : OTHER_MINUTES;
}

/** The time at one stop, and who says so. */
export interface Visit {
  minutes: number;
  source: StopTimeSource;
}

/** What the user gave counts. The table is only for the rest. */
export function visitOf(kind: StopKind | undefined, given: number | null | undefined): Visit {
  return given
    ? { minutes: given, source: 'user' }
    : { minutes: estimateStopDuration(kind), source: 'estimate' };
}

/** Departure plus driving plus every visit: the one sum behind plans, ETAs and deadlines. */
export function arrivalAt(
  departMs: number,
  drivingSeconds: number,
  visits: readonly Pick<Visit, 'minutes'>[],
): { arrivalMs: number; stopMinutes: number } {
  const stopMinutes = visits.reduce((sum, { minutes }) => sum + minutes, 0);
  return { arrivalMs: departMs + drivingSeconds * 1000 + stopMinutes * 60_000, stopMinutes };
}
