// What is shown of every place of a plan beside its name: the street, so that two gas stations with the
// same name can be told apart, and when it is open on the day of the arrival.
// The HTTP routes add it once an answer is complete, like `hasPhoto`: the model, the digest, the
// trace, the logs and the database never see it. It comes from the place behind the ref, in memory:
// nothing here asks Google.
import type { PlanStop, PlanTurnResponse } from '@wayfinder/shared';
import { openDuring, openTimesOfDay, type VisitHours } from '../maps/hours.js';
import type { Place } from '../maps/types.js';
import type { RefStore } from '../refs/refStore.js';

/** Only an answer with plans has stops. Every other one is returned as it is. */
export function detailTurn(
  response: PlanTurnResponse,
  refs: RefStore,
  sessionId: string,
): PlanTurnResponse {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return response;
  const { timeZone } = response;
  const detailed = <T extends { stops: PlanStop[] }>(plan: T): T => ({
    ...plan,
    stops: plan.stops.map((stop) => details(stop, refs, sessionId, timeZone)),
  });
  return response.kind === 'plan'
    ? { ...detailed(response), alternatives: response.alternatives.map(detailed) }
    : { ...response, options: response.options.map(detailed) };
}

/** A copy with what is known of the place, or the stop as it is. Never throws. */
function details(stop: PlanStop, refs: RefStore, sessionId: string, timeZone: string): PlanStop {
  try {
    const place = refs.resolvePlace(stop.ref, sessionId);
    const openTimes = openTimesOf(stop, place, timeZone);
    return {
      ...stop,
      ...(place.shortAddress && { shortAddress: place.shortAddress }),
      ...(openTimes && { openTimes }),
    };
  } catch {
    return stop; // unknown, another session's or expired: all the same
  }
}

/** The status that the plan was judged by, as the hours of the place give it. */
const JUDGED: Readonly<Record<PlanStop['hours'], VisitHours>> = {
  open_for_visit: 'open',
  open_at_arrival: 'open',
  closed_at_arrival: 'closed_at_arrival',
  not_verified: 'unknown',
};

/** Null when the hours do not give the status that the plan shows. */
function openTimesOf(stop: PlanStop, { openingHours }: Place, timeZone: string) {
  const visit = [
    openingHours,
    Date.parse(stop.arrivalIso),
    stop.stopMinutes ?? 0,
    timeZone,
  ] as const;
  return openDuring(...visit) === JUDGED[stop.hours] ? openTimesOfDay(...visit) : null;
}
