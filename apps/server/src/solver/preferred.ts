// What a preferred fuel type or accessibility need is worth: under the objectives that go by time, a
// plan that meets one comes first even when it takes a few minutes longer than the fastest plan.
import { PREFERENCE_EXTRA_MINUTES, type Category, type Objective } from '@wayfinder/shared';
import type { Place } from '../maps/types.js';
import { accessibilityOf } from './candidates.js';
import type { Constraints, Evaluation, PlanShape } from './types.js';

/** In the order in which they count. */
export type PreferredKind = 'accessibility' | 'fuel_type';

/**
 * Only what the user asked for or saved is worth minutes. A wish that their words do not show still
 * decides between plans that take the same time.
 */
export function preferredKinds({ accessibility, fuelType }: Constraints): PreferredKind[] {
  const counts = (wish: { strength: string; notInRequest?: true } | null) =>
    wish?.strength === 'prefer' && !wish.notInRequest;
  return [
    ...(counts(accessibility) ? (['accessibility'] as const) : []),
    ...(counts(fuelType) ? (['fuel_type'] as const) : []),
  ];
}

/**
 * Fewest stops goes by time between plans with the same stops, so the rule holds there too: with
 * every stop required, both objectives must give the same plan. The other two ask for something
 * else before time.
 */
export const countsMinutes = (objective: Objective) =>
  objective === 'fastest' || objective === 'fewest_stops';

/** What one place says about a wish. Null when it says nothing. */
export function placeMeets(
  kind: PreferredKind,
  place: Place,
  { accessibility, fuelType }: Constraints,
): boolean | null {
  if (kind === 'accessibility') {
    return accessibility && accessibilityOf(place, accessibility.value);
  }
  return fuelType && place.fuelTypes && place.fuelTypes.includes(fuelType.value);
}

/** Is this wish about a stop of this kind? */
export const concerns = (kind: PreferredKind, category: Category | undefined) =>
  kind === 'accessibility' || category === 'fuel';

/** How many stops meet it. */
export const metBy = (kind: PreferredKind, plan: Evaluation) =>
  kind === 'accessibility' ? plan.accessibleStops : plan.fuelMatches;

const minutes = (seconds: number) => Math.round(seconds / 60);
/** In whole minutes, as they are shown. */
export const extraMinutes = (plan: Evaluation, fastest: Evaluation) =>
  minutes(plan.totalSeconds) - minutes(fastest.totalSeconds);

/** Why a plan is not worth it, or null when it is. */
export type TooDear = 'minutes' | 'deadline' | 'detour';

/**
 * Compared with the fastest plan. The minutes are the user's to spend only while no time that they
 * named suffers: not the buffer before a deadline, and no preferred deadline or detour. Required
 * rules do not appear here, because a plan that breaks one is never ranked.
 */
export function tooDear(
  plan: Evaluation,
  fastest: Evaluation,
  { maxDetourMinutes: detour }: Constraints,
): TooDear | null {
  if (extraMinutes(plan, fastest) > PREFERENCE_EXTRA_MINUTES) return 'minutes';
  const wasOnTime = fastest.deadline?.status === 'on_time';
  const lateBy = ({ deadline }: Evaluation) => Math.max(0, -(deadline?.marginMinutes ?? 0));
  if ((wasOnTime && plan.deadline?.status !== 'on_time') || lateBy(plan) > lateBy(fastest)) {
    return 'deadline';
  }
  const over = ({ detourSeconds }: Evaluation) =>
    detour ? Math.max(0, minutes(detourSeconds) - detour.value) : 0;
  return over(plan) > over(fastest) ? 'detour' : null;
}

interface Ranked {
  shape: PlanShape;
  evaluation: Evaluation;
}

/**
 * Of plans in their usual order, the one that comes first because of what the user prefers. The
 * fastest one itself when no other meets more within the limit.
 */
export function firstByPreference<P extends Ranked>(
  plans: readonly P[],
  constraints: Constraints,
): P | undefined {
  const [fastest] = plans;
  if (!fastest) return undefined;
  const kinds = preferredKinds(constraints);
  const meetsMore = (a: P, b: P) => {
    const kind = kinds.find((k) => metBy(k, a.evaluation) !== metBy(k, b.evaluation));
    return kind !== undefined && metBy(kind, a.evaluation) > metBy(kind, b.evaluation);
  };
  return plans
    .filter(
      ({ shape, evaluation }) =>
        shape.stops.length === fastest.shape.stops.length &&
        !tooDear(evaluation, fastest.evaluation, constraints),
    )
    .reduce((best, plan) => (meetsMore(plan, best) ? plan : best), fastest);
}
