// The order of plans under an objective. Lexicographic, no weights. Times count in whole minutes
// and distances as they are shown: compared to the second, two plans would never tie. A preference
// here decides only between equal plans. What it is worth in minutes is in preferred.ts.
import { shownMeters, type Objective } from '@wayfinder/shared';
import type { Constraints, Evaluation, PlanShape } from './types.js';

const minutes = (seconds: number) => Math.round(seconds / 60);

/** Smaller is better, the first difference decides. */
export function rankKey(
  shape: PlanShape,
  plan: Evaluation,
  objective: Objective,
  constraints: Constraints,
): number[] {
  const time = minutes(plan.totalSeconds);
  const distance = shownMeters(plan.distanceMeters);
  const primary = {
    fastest: [time],
    shortest_distance: [distance],
    accessible_first: [-plan.accessibleStops, time],
    fewest_stops: [shape.stops.length, time],
  }[objective];
  return [
    ...primary,
    ...preferences(plan, constraints),
    objective === 'shortest_distance' ? time : distance,
    plan.totalSeconds,
    plan.distanceMeters,
    shape.index, // provider order
  ];
}

/** In this fixed order: deadline, accessibility, fuel type, detour. */
function preferences(plan: Evaluation, constraints: Constraints): number[] {
  const { deadline, accessibility, fuelType, maxDetourMinutes } = constraints;
  const prefers = (wish: { strength: string } | null) => wish?.strength === 'prefer';
  return [
    prefers(deadline) ? Math.max(0, -(plan.deadline?.marginMinutes ?? 0)) : 0,
    prefers(accessibility) ? -plan.accessibleStops : 0,
    prefers(fuelType) ? -plan.fuelMatches : 0,
    maxDetourMinutes && prefers(maxDetourMinutes)
      ? Math.max(0, minutes(plan.detourSeconds) - maxDetourMinutes.value)
      : 0,
  ];
}

export function compareKeys(a: readonly number[], b: readonly number[]): number {
  for (const [i, value] of a.entries()) {
    const difference = value - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
