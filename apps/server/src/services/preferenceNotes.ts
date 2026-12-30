// What the plan shown first says about a preferred fuel type or accessibility need: how much longer
// it takes because of one, or why none is met. Minutes come from real routes only, and each sentence
// claims no more than what was found, estimated or checked.
import { PREFERENCE_EXTRA_MINUTES, type Objective } from '@wayfinder/shared';
import {
  concerns,
  countsMinutes,
  extraMinutes,
  metBy,
  placeMeets,
  preferredKinds,
  tooDear,
  type PreferredKind,
} from '../solver/preferred.js';
import { categoryOf } from '../solver/candidates.js';
import { eligiblePlans, feasibleByObjective } from '../solver/select.js';
import type { Constraints, Evaluation, PlanShape, StopCandidate } from '../solver/types.js';
import type { Solve, SolvedPlan } from './solve.js';

export interface PreferenceCost {
  minutes: number;
  /** After "because". */
  reason: string;
  /** What it is compared with. That plan is always the next one shown. */
  than: string;
}

export interface PreferenceNotes {
  cost: PreferenceCost | null;
  /** To add to the line of the plan about each. */
  notes: Partial<Record<PreferredKind, string>>;
}

const WITHIN = `within ${PREFERENCE_EXTRA_MINUTES} minutes of the fastest plan`;

export function preferenceNotes(
  solve: Pick<Solve, 'plans' | 'pools' | 'constraints'>,
  objective: Objective,
  winner: { shape: PlanShape; evaluation: Evaluation },
): PreferenceNotes {
  const { constraints, plans } = solve;
  const [fastest] = feasibleByObjective(plans, objective, constraints);
  const kinds = preferredKinds(constraints);
  if (!countsMinutes(objective) || !fastest?.verified) return { cost: null, notes: {} };

  const base = fastest.verified;
  const minutes = extraMinutes(winner.evaluation, base);
  const better = kinds.filter((kind) => metBy(kind, winner.evaluation) > metBy(kind, base));
  const notes: PreferenceNotes['notes'] = {};
  let cost: PreferenceCost | null = null;
  const [first] = better;
  if (minutes > 0 && first) {
    const than =
      objective === 'fewest_stops'
        ? 'the fastest alternative with as few stops'
        : 'the fastest alternative';
    cost = { minutes, reason: reasonFor(better, winner, constraints), than };
    notes[first] = `${minutes} min longer than ${than}, because ${cost.reason}.`;
  }
  for (const kind of kinds) {
    if (better.includes(kind)) continue;
    const missing = winner.shape.stops.some(
      ({ candidate }) =>
        concerns(kind, categoryOf(candidate)) && !meets(kind, candidate, constraints),
    );
    if (missing) notes[kind] = whyNotMet(kind, solve, objective, winner.shape, fastest);
  }
  return { cost, notes };
}

const meets = (kind: PreferredKind, { place }: StopCandidate, constraints: Constraints) =>
  placeMeets(kind, place, constraints) === true;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "diesel", "a wheelchair-accessible entrance" */
function nounOf(kind: PreferredKind, { accessibility, fuelType }: Constraints): string {
  if (kind === 'fuel_type') return (fuelType?.value ?? '').replaceAll('_', ' ');
  return accessibility?.value === 'wheelchair_parking'
    ? 'wheelchair-accessible parking'
    : 'a wheelchair-accessible entrance';
}

/** A need that only some of the stops meet is not called met. */
function reasonFor(
  kinds: readonly PreferredKind[],
  { shape }: { shape: PlanShape },
  constraints: Constraints,
): string {
  const everywhere = (kind: PreferredKind) =>
    shape.stops.every(
      ({ candidate }) =>
        !concerns(kind, categoryOf(candidate)) || meets(kind, candidate, constraints),
    );
  const nouns = kinds.filter(everywhere).map((kind) => nounOf(kind, constraints));
  return [
    ...kinds
      .filter((kind) => !everywhere(kind))
      .map((kind) =>
        kind === 'fuel_type'
          ? `more of its gas stations list ${nounOf(kind, constraints)}`
          : `more of its stops report ${nounOf(kind, constraints)}`,
      ),
    ...(nouns.length > 0 ? [`you prefer ${nouns.join(' and ')}`] : []),
  ].join(' and ');
}

function whyNotMet(
  kind: PreferredKind,
  { plans, pools, constraints }: Pick<Solve, 'plans' | 'pools' | 'constraints'>,
  objective: Objective,
  shown: PlanShape,
  fastest: SolvedPlan,
): string {
  const noun = nounOf(kind, constraints);
  const isFuel = kind === 'fuel_type';
  const score = ({ stops }: PlanShape) =>
    stops.filter(
      ({ candidate }) =>
        concerns(kind, categoryOf(candidate)) && meets(kind, candidate, constraints),
    ).length;

  // The places that could have been used where the plan shown has one that does not meet it.
  const lacking = new Set(
    shown.stops.flatMap(({ candidate }) =>
      concerns(kind, categoryOf(candidate)) && !meets(kind, candidate, constraints)
        ? [candidate.category]
        : [],
    ),
  );
  const own = pools.filter(({ category }) => lacking.has(category));
  const found = own.flatMap(({ kept, surplus, rejected }) => [
    ...kept,
    ...surplus,
    ...rejected.map(({ candidate }) => candidate),
  ]);
  if (!found.some((candidate) => meets(kind, candidate, constraints))) {
    const silent = found.filter(({ place }) => placeMeets(kind, place, constraints) === null);
    return noneFound(isFuel, noun, found.length, silent.length, lacking.size);
  }

  const inPlans = new Set(plans.flatMap(({ shape }) => shape.stops.map((stop) => stop.candidate)));
  const surplus = own
    .flatMap((pool) => pool.surplus)
    .filter((c) => !inPlans.has(c) && meets(kind, c, constraints));
  const others = surplus.filter((candidate) => !candidate.cannotBeOpen).length;
  const lists = isFuel ? 'lists' : 'reports';
  const notCompared =
    others > 0
      ? ` ${others} more that ${others === 1 ? lists : lists.slice(0, -1)} ${noun} ${others === 1 ? 'was' : 'were'} not compared.`
      : '';
  /** With several stops it is the whole plan that meets more or less of a need. */
  const isWhole = !isFuel && shown.stops.length > 1;
  const one = isWhole
    ? `plan with more stops that report ${noun}`
    : `${isFuel ? 'station' : 'place'} that ${lists} ${noun}`;
  const theChecked = isWhole
    ? `one checked with more such stops`
    : `one checked that ${lists} ${noun}`;

  const better = eligiblePlans(plans, objective).filter(
    ({ shape }) => shape.stops.length === shown.stops.length && score(shape) > score(shown),
  );
  const breaksRule = ({ routable, verified, estimate }: SolvedPlan) =>
    !routable || ((verified ?? estimate)?.violations.length ?? 0) > 0;
  const base = fastest.verified;
  const checked = better
    .flatMap(({ verified }) => (verified && verified.violations.length === 0 ? [verified] : []))
    .toSorted((a, b) => a.totalSeconds - b.totalSeconds);
  const unchecked = better.filter((plan) => !plan.verified && !breaksRule(plan));
  const byEstimate = unchecked.flatMap(({ estimate }) =>
    estimate && fastest.estimate ? [tooDear(estimate, fastest.estimate, constraints)] : [],
  );
  const mayBeNear = byEstimate.includes(null);
  /** One nearer than the limit may be closed, or not fit for another reason. */
  const isUnfit =
    better.some(breaksRule) ||
    surplus.length > others ||
    own.some(({ rejected }) =>
      rejected.some(({ candidate }) => meets(kind, candidate, constraints)),
    );
  const suitable = `${isUnfit ? 'suitable ' : ''}${one}`;
  const isComplete = others === 0 && byEstimate.length === unchecked.length;

  const [quickest] = checked;
  if (base && quickest) {
    const extra = extraMinutes(quickest, base);
    const longer = `takes ${extra} min longer`;
    const dear = tooDear(quickest, base, constraints);
    if (dear === null) {
      return `One that ${lists} ${noun} is ${WITHIN}, but accessibility counts before fuel.`;
    }
    if (dear !== 'minutes') {
      const harm =
        dear === 'deadline' ? pastDeadline(base) : 'be more extra driving than you prefer';
      return `The quickest ${theChecked} ${extra > 0 ? `${longer}, which ` : ''}would ${harm}.`;
    }
    if (mayBeNear) {
      return `The quickest ${theChecked} ${longer} than the fastest plan, and up to ${PREFERENCE_EXTRA_MINUTES} would count. By estimate, another is within that, but its route was not checked.${notCompared}`;
    }
    const none = isComplete
      ? `No ${suitable} was found ${WITHIN}.`
      : `Among those compared, no ${suitable} is ${WITHIN}.`;
    return `${none} The quickest one checked ${longer}.${notCompared}`;
  }
  if (mayBeNear) return `By estimate, a ${one} is ${WITHIN}, but its route was not checked.`;
  if (byEstimate.length > 0) return `By estimate, no ${suitable} is ${WITHIN}.${notCompared}`;
  if (unchecked.length > 0) return `The time to a ${one} could not be compared.`;
  const rule = 'breaks another rule of this trip, such as opening hours or a deadline.';
  return others > 0
    ? `Among those compared, every ${one} ${rule}${notCompared}`
    : `Every ${one} ${rule}`;
}

function noneFound(
  isFuel: boolean,
  noun: string,
  found: number,
  silent: number,
  stops: number,
): string {
  const where = isFuel ? 'found' : `found for ${stops === 1 ? 'this stop' : 'these stops'}`;
  const kind = isFuel ? 'gas station' : 'place';
  if (found === 1) return `It is the only ${kind} ${where}.`;
  const none = `None of the ${found} ${kind}s ${where}`;
  if (silent === found) {
    return `${none} ${isFuel ? 'reports its fuel types' : 'says anything about it'}.`;
  }
  const quiet = isFuel
    ? `${count(silent, 'of them does not report its fuel types', 'of them do not report their fuel types')}`
    : `${count(silent, 'of them says nothing about it', 'of them say nothing about it')}`;
  return `${none} ${isFuel ? 'lists' : 'reports'} ${noun}${silent > 0 ? `, and ${quiet}` : ''}.`;
}

function pastDeadline({ deadline }: Evaluation): string {
  if (deadline?.status === 'on_time') return 'leave too little time before your deadline';
  return (deadline?.marginMinutes ?? 0) < 0
    ? 'be even later after your deadline'
    : 'miss your deadline';
}
