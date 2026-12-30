// The one set of rules for a plan, used on matrix estimates and again on verified routes.
import { compareDeadline } from '../ai/deadlineCheck.js';
import { arrivalAt, visitOf, type Visit } from '../ai/stopDuration.js';
import { categoryOfPlace } from '../ai/stopKind.js';
import { openDuring } from '../maps/hours.js';
import { accessibilityOf } from './candidates.js';
import type { Evaluation, Leg, PlanShape, TripFacts, Violation } from './types.js';

/**
 * `legs` are in travel order and end at the destination. `direct` comes from the same source.
 * `total` is what the provider gives for the whole route: it decides the final arrival, while the
 * legs decide when each stop is reached.
 */
export function evaluatePlan(
  { stops }: Pick<PlanShape, 'stops'>,
  legs: readonly Leg[],
  direct: Leg,
  { constraints, destination, departMs, timeZone }: TripFacts,
  total: Leg = sumOf(legs),
): Evaluation {
  if (legs.length !== stops.length + 1) throw new Error('a plan needs one leg per place');
  const { accessibility, fuelType, maxDetourMinutes, deadline } = constraints;

  let timeMs = departMs;
  const visits: Visit[] = [];
  const hours = stops.map(({ candidate, dwellMinutes }, i) => {
    timeMs += (legs[i]?.durationSeconds ?? 0) * 1000;
    const visit = visitOf(categoryOfPlace(candidate.category, candidate.place), dwellMinutes);
    visits.push(visit);
    const open = openDuring(candidate.place.openingHours, timeMs, visit.minutes, timeZone);
    timeMs += visit.minutes * 60_000;
    return open;
  });
  const drivingSeconds = Math.max(total.durationSeconds, sumOf(legs).durationSeconds);
  const { arrivalMs, stopMinutes } = arrivalAt(departMs, drivingSeconds, visits);
  // Without stops this is the direct drive itself, whatever an older one took.
  const detourSeconds =
    stops.length === 0 ? 0 : Math.max(0, drivingSeconds - direct.durationSeconds);
  const checked =
    deadline && compareDeadline(deadline.value, { nowMs: departMs, arrivalMs, drivingSeconds });

  const violations: Violation[] = [];
  const isMust = (wish: { strength: string } | null) => wish?.strength === 'must';
  if (isMust(deadline) && (checked?.status === 'late' || checked?.status === 'deadline_passed')) {
    violations.push('deadline');
  }
  if (hours.some((h) => h === 'closed_at_arrival' || h === 'closes_during_visit')) {
    violations.push('opening_hours');
  }
  if (maxDetourMinutes && isMust(maxDetourMinutes) && detourSeconds > maxDetourMinutes.value * 60) {
    violations.push('max_detour');
  }
  // Stops that do not qualify were filtered before. The destination cannot be exchanged.
  if (
    accessibility &&
    isMust(accessibility) &&
    accessibilityOf(destination, accessibility.value) === false
  ) {
    violations.push('accessibility');
  }

  const places = stops.map(({ candidate }) => candidate.place);
  const need = accessibility?.value ?? 'wheelchair_entrance';
  return {
    drivingSeconds,
    distanceMeters: total.distanceMeters,
    stopMinutes,
    visits,
    totalSeconds: drivingSeconds + stopMinutes * 60,
    arrivalMs,
    hours,
    destinationHours: openDuring(destination.openingHours, arrivalMs, 0, timeZone),
    detourSeconds,
    deadline: checked,
    accessibleStops: places.filter((place) => accessibilityOf(place, need) === true).length,
    fuelMatches: stops.filter(
      ({ candidate: { category, place } }) =>
        categoryOfPlace(category, place) === 'fuel' &&
        fuelType &&
        place.fuelTypes?.includes(fuelType.value),
    ).length,
    violations,
  };
}

function sumOf(legs: readonly Leg[]): Leg {
  return {
    distanceMeters: legs.reduce((sum, leg) => sum + leg.distanceMeters, 0),
    durationSeconds: legs.reduce((sum, leg) => sum + leg.durationSeconds, 0),
  };
}
