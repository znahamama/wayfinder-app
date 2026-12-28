// Which plans to verify, which one wins, what stood in the way, and which changed requests are
// worth computing. Estimates only rank: what fits and what does not is decided on real routes.
import type { Objective } from '@wayfinder/shared';
import { exactHaversineMeters } from '../maps/geo.js';
import type { LatLng } from '../maps/types.js';
import { keyOf } from './enumerate.js';
import { countsMinutes, firstByPreference, metBy, preferredKinds } from './preferred.js';
import { compareKeys, rankKey } from './rank.js';
import {
  FIRST_VERIFICATIONS,
  MAX_VERIFICATIONS,
  type CandidatePool,
  type Constraints,
  type EvaluatedPlan,
  type Evaluation,
  type PlanShape,
  type PlanStopChoice,
  type Violation,
} from './types.js';

/** An estimate up to this many times the available time may still turn out to fit. */
const ESTIMATE_TOLERANCE = 1.2;

/** Only fewest_stops may leave out an optional stop that could be made. */
export function eligiblePlans<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
): P[] {
  return objective === 'fewest_stops'
    ? [...plans]
    : plans.filter(({ shape }) => shape.omitted.length === 0);
}

function sortBy<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P[] {
  return plans
    .map((plan) => {
      const evaluation = evaluationOf(plan);
      // Without any figures there is only the provider order.
      const key = evaluation
        ? rankKey(plan.shape, evaluation, objective, constraints)
        : [plan.shape.index];
      return { plan, key };
    })
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ plan }) => plan);
}

/** The plan that comes first because of what the user prefers, then the others as they were. */
function preferredFirst<P extends EvaluatedPlan>(
  sorted: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P[] {
  if (!countsMinutes(objective)) return [...sorted];
  const known = sorted.flatMap((plan) => {
    const evaluation = evaluationOf(plan);
    return evaluation ? [{ plan, shape: plan.shape, evaluation }] : [];
  });
  const first = firstByPreference(known, constraints)?.plan;
  return first ? [first, ...sorted.filter((plan) => plan !== first)] : [...sorted];
}

/**
 * The plans of the first round, when none of them would meet a wish as well as another plan does:
 * then the quickest of those takes the last place. Without a real route nobody could say how much
 * longer it takes, and an estimate just above the limit could be wrong.
 */
function withOneToCompare<P extends EvaluatedPlan>(
  order: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P[] {
  if (!countsMinutes(objective)) return [...order];
  const first = order.slice(0, FIRST_VERIFICATIONS);
  for (const kind of preferredKinds(constraints)) {
    const met = (plan: P) => {
      const evaluation = evaluationOf(plan);
      return evaluation ? metBy(kind, evaluation) : 0;
    };
    const most = Math.max(...first.map(met));
    const better = order.slice(FIRST_VERIFICATIONS).filter((plan) => met(plan) > most);
    const time = (plan: P) => evaluationOf(plan)?.totalSeconds ?? Infinity;
    const [quickest] = better.toSorted((a, b) => time(a) - time(b));
    if (quickest) {
      const others = order.filter((plan) => plan !== quickest);
      return others.toSpliced(FIRST_VERIFICATIONS - 1, 0, quickest);
    }
  }
  return [...order];
}

/** Real figures where there are any, estimates otherwise. */
const evaluationOf = ({ verified, estimate }: EvaluatedPlan): Evaluation | null =>
  verified ?? estimate;

/** What rules a plan out whatever the traffic and the time. Places were filtered before. */
function lastingViolation(plan: EvaluatedPlan): Violation | undefined {
  if (!plan.routable) return 'no_route';
  return evaluationOf(plan)?.violations.includes('accessibility') ? 'accessibility' : undefined;
}

/**
 * The one order in which plans are considered, for the first answer and for ranking again: those
 * that fit as far as is known, then those that fail by estimate, which may be wrong, then those
 * without an estimate. The objective decides within each group. Only what cannot change rules a
 * plan out, or a real route that failed.
 */
export function verificationOrder<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P[] {
  const [fitting, late, unknown] = orderedGroups(plans, objective, constraints);
  const first = preferredFirst(fitting, objective, constraints);
  return [...withOneToCompare(first, objective, constraints), ...late, ...unknown];
}

function orderedGroups<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
): [fitting: P[], late: P[], unknown: P[]] {
  const possible = eligiblePlans(plans, objective).filter(
    (plan) => !lastingViolation(plan) && !plan.verified?.violations.length,
  );
  const group = (plan: P) => {
    const evaluation = evaluationOf(plan);
    if (!evaluation) return 2;
    return evaluation.violations.length > 0 ? 1 : 0;
  };
  const sorted = sortBy(possible, objective, constraints);
  const of = (wanted: number) => sorted.filter((plan) => group(plan) === wanted);
  return [of(0), of(1), of(2)];
}

export function firstToVerify<P extends EvaluatedPlan>(order: readonly P[]): P[] {
  return order.slice(0, FIRST_VERIFICATIONS).filter((plan) => !plan.verified);
}

/**
 * A second, smaller round for when none of the first ones fits: the next plans in the same order,
 * without those that are far too late by estimate.
 */
export function nextToVerify<P extends EvaluatedPlan>(
  order: readonly P[],
  constraints: Constraints,
  departMs: number,
): P[] {
  const limitSeconds = availableSeconds(constraints, departMs) * ESTIMATE_TOLERANCE;
  return order
    .slice(FIRST_VERIFICATIONS)
    .filter((plan) => !plan.verified && (plan.estimate?.totalSeconds ?? 0) <= limitSeconds)
    .slice(0, MAX_VERIFICATIONS - FIRST_VERIFICATIONS);
}

/** Verified plans that meet every requirement, the best one first. */
export const feasiblePlans = <P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P[] =>
  preferredFirst(feasibleByObjective(plans, objective, constraints), objective, constraints);

/** The same by the objective alone: under "Fastest", the fastest one first. */
export function feasibleByObjective<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P[] {
  const feasible = eligiblePlans(plans, objective).filter(
    ({ verified }) => verified?.violations.length === 0,
  );
  return sortBy(feasible, objective, constraints);
}

/** What is known for certain to stand in the way of a plan. Empty when it was not checked. */
export function knownViolations(plan: EvaluatedPlan): Violation[] {
  const lasting = lastingViolation(plan);
  return plan.verified?.violations ?? (lasting ? [lasting] : []);
}

/**
 * The requirements that fail in every plan of which that is known. When no single one does, all
 * that fail in some plan, because then they only conflict together.
 */
export function bindingViolations(plans: readonly EvaluatedPlan[]): Violation[] {
  const failing = plans.map(knownViolations).filter((set) => set.length > 0);
  const seen = [...new Set(failing.flat())];
  const everywhere = seen.filter((violation) => failing.every((set) => set.includes(violation)));
  return everywhere.length > 0 ? everywhere : seen;
}

/** Plans about which nothing is known for certain: they may fit, or only estimates say they do not. */
export function uncheckedPlans(plans: readonly EvaluatedPlan[]): {
  mayFit: number;
  unlikely: number;
} {
  const unchecked = plans.filter((plan) => !plan.verified && !lastingViolation(plan));
  const unlikely = unchecked.filter(({ estimate }) => estimate?.violations.length).length;
  return { mayFit: unchecked.length - unlikely, unlikely };
}

// ---- options ----

/** Seconds until a required deadline; Infinity without one. */
function availableSeconds({ deadline }: Constraints, departMs: number): number {
  if (deadline?.strength !== 'must' || deadline.value.instantMs === null) return Infinity;
  return (deadline.value.instantMs - departMs) / 1000;
}

/** The best plan without the optional stop that the user named last. */
export function planWithoutLastOptional<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
  departMs: number,
): P | undefined {
  const mention = (slot: number) => constraints.stops[slot]?.mention ?? slot;
  const last = plans
    .flatMap(({ shape }) => shape.omitted)
    .reduce((a, b) => ((mention(b) - mention(a) || b - a) > 0 ? b : a), -1);
  const without = plans
    .filter(({ shape }) => shape.omitted.length === 1 && shape.omitted[0] === last)
    .filter(
      ({ estimate }) =>
        estimate && estimate.stopMinutes * 60 <= availableSeconds(constraints, departMs),
    );
  return objective === 'fewest_stops' ? undefined : quickestOf(without, constraints);
}

/** The best plan that makes only the required stops. Undefined when that leaves nothing out. */
export function planWithoutOptionals<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
  constraints: Constraints,
): P | undefined {
  if (objective === 'fewest_stops') return undefined; // it leaves them out by itself
  const most = Math.max(0, ...plans.map(({ shape }) => shape.omitted.length));
  const without = plans.filter(({ shape }) => most > 0 && shape.omitted.length === most);
  return quickestOf(without, constraints);
}

/**
 * As fewest_stops, because these plans leave something out. They all make the same stops. Without
 * what a preference is worth: such a plan is made to fit, and has no minute to give away.
 */
const quickestOf = <P extends EvaluatedPlan>(plans: readonly P[], constraints: Constraints) =>
  orderedGroups(plans, 'fewest_stops', constraints).flat()[0];

/** It may still fit, as far as is known. Without an estimate nothing is. */
export const fitsByEstimate = (plan: EvaluatedPlan | undefined): boolean =>
  plan?.estimate?.violations.length === 0;

/** The verified plan that is only late, and by the least. */
export function leastLatePlan<P extends EvaluatedPlan>(
  plans: readonly P[],
  objective: Objective,
): P | undefined {
  return eligiblePlans(plans, objective)
    .filter(
      ({ verified }) => verified?.violations.length === 1 && verified.violations[0] === 'deadline',
    )
    .sort((a, b) => (a.verified?.arrivalMs ?? 0) - (b.verified?.arrivalMs ?? 0))[0];
}

/**
 * The quickest plan with one stop exchanged for a place beyond the candidate limit that lies
 * closer to the way, in a straight line. One that cannot be open is taken only when no other is
 * closer. Undefined when there is none, or it cannot fit anyway.
 */
export function planWithNearerStop(
  plans: readonly EvaluatedPlan[],
  pools: readonly CandidatePool[],
  objective: Objective,
  constraints: Constraints,
  trip: { origin: LatLng; destination: LatLng; departMs: number },
): PlanShape | undefined {
  const time = (plan: EvaluatedPlan) => evaluationOf(plan)?.totalSeconds ?? Infinity;
  const [base] = eligiblePlans(plans, objective).sort((a, b) => time(a) - time(b));
  const evaluation = base && evaluationOf(base);
  if (!evaluation) return undefined;
  if (evaluation.stopMinutes * 60 > availableSeconds(constraints, trip.departMs)) return undefined;

  const { stops } = base.shape;
  const used = new Set(stops.map(({ candidate }) => candidate.place.placeId));
  const points = [
    trip.origin,
    ...stops.map(({ candidate }) => candidate.place.location),
    trip.destination,
  ];
  let best: { saved: number; closed: boolean; stops: PlanStopChoice[] } | undefined;
  stops.forEach((stop, i) => {
    const [before, after] = [points[i], points[i + 2]];
    if (!before || !after) return;
    const via = (point: LatLng) =>
      exactHaversineMeters(before, point) + exactHaversineMeters(point, after);
    const surplus = pools.find((p) => p.category === stop.candidate.category)?.surplus ?? [];
    for (const candidate of surplus) {
      if (used.has(candidate.place.placeId)) continue;
      const saved = via(stop.candidate.place.location) - via(candidate.place.location);
      const closed = candidate.cannotBeOpen === true;
      const better = !best || (closed === best.closed ? saved > best.saved : best.closed);
      if (saved > 0 && better) {
        best = { saved, closed, stops: stops.with(i, { ...stop, candidate }) };
      }
    }
  });
  return best && { ...base.shape, stops: best.stops, key: keyOf(best.stops), index: plans.length };
}
