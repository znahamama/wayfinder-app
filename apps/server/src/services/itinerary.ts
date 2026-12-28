// When the plan reaches each place, and what is known about it then (B1). Built once per plan from
// the evaluation that judged it, on the same legs, so that what is shown and what is digested are
// one object.
import type {
  AccessibilityCheck,
  AccessibilityNeed,
  DestinationHours,
  StopHours,
} from '@wayfinder/shared';
import type { VisitHours } from '../maps/hours.js';
import type { Place } from '../maps/types.js';
import { accessibilityOf } from '../solver/candidates.js';
import type { Evaluation, Leg } from '../solver/types.js';

export interface ItineraryStop {
  arrivalIso: string;
  /** Stops only. */
  leaveIso?: string;
  hours: StopHours | DestinationHours;
  accessibility?: AccessibilityCheck[];
}

export interface Itinerary {
  departIso: string;
  /** Travel order; the last entry is the destination. */
  stops: ItineraryStop[];
}

const iso = (ms: number) => new Date(ms).toISOString();

function stopHours(hours: VisitHours | undefined): StopHours {
  if (hours === 'open') return 'open_for_visit';
  if (hours === 'unknown') return 'not_verified';
  // A plan that is shown breaks no requirement, and a closed stop would break one.
  throw new Error(`a shown plan has a stop that is ${String(hours)}`);
}

function destinationHours(hours: VisitHours): DestinationHours {
  if (hours === 'open') return 'open_at_arrival';
  if (hours === 'closed_at_arrival') return 'closed_at_arrival';
  // `closes_during_visit` cannot happen for a visit of 0 minutes.
  return 'not_verified';
}

function checks(
  place: Place,
  need: AccessibilityNeed | undefined,
): AccessibilityCheck[] | undefined {
  if (!need) return undefined;
  const reported = accessibilityOf(place, need);
  return [{ need, status: reported === null ? 'unknown' : reported ? 'yes' : 'no' }];
}

/**
 * `legs` are those the evaluation was computed on: stop i is reached after legs 0..i and the visits
 * before it. The destination is reached at `evaluation.arrivalMs`, which uses the longer of the
 * route's total and the sum of its legs.
 */
export function itineraryOf({
  departMs,
  legs,
  evaluation,
  places,
  destination,
  need,
}: {
  departMs: number;
  legs: readonly Leg[];
  evaluation: Evaluation;
  /** The places of the stops, in travel order. */
  places: readonly Place[];
  destination: Place;
  /** The accessibility need of the request, if it had one. */
  need: AccessibilityNeed | undefined;
}): Itinerary {
  if (legs.length !== places.length + 1) throw new Error('a plan needs one leg per place');
  let timeMs = departMs;
  const stops = places.map((place, i): ItineraryStop => {
    timeMs += (legs[i]?.durationSeconds ?? 0) * 1000;
    const arrivalMs = timeMs;
    timeMs += (evaluation.visits[i]?.minutes ?? 0) * 60_000;
    const accessibility = checks(place, need);
    return {
      arrivalIso: iso(arrivalMs),
      leaveIso: iso(timeMs),
      hours: stopHours(evaluation.hours[i]),
      ...(accessibility && { accessibility }),
    };
  });
  const accessibility = checks(destination, need);
  stops.push({
    arrivalIso: iso(evaluation.arrivalMs),
    hours: destinationHours(evaluation.destinationHours),
    ...(accessibility && { accessibility }),
  });
  return { departIso: iso(departMs), stops };
}
