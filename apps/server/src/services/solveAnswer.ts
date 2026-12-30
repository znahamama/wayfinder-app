// Turns a solve into the response. Every sentence is a template over reason codes and numbers the
// server computed. Places are called "Stop 1", or what the user called them: provider names appear
// only in `name` fields.
import {
  CATEGORIES,
  OBJECTIVE_LABELS,
  PREFERENCE_EXTRA_MINUTES,
  formatArrival,
  formatDistance,
  type Category,
  type ConstraintSummary,
  type Objective,
  type PlanTurnResponse,
  type PlanVariant,
  type PreferenceKey,
  type ProposalRef,
  type RejectedCandidate,
  type RejectionReason,
  type RoutePreviewResponse,
  shownMeters,
  type AccessibilityNeed,
} from '@wayfinder/shared';
import { longDriveNote, planExplanation } from '../ai/templates.js';
import {
  NEED_NOUNS,
  unstatedFuelNote,
  unstatedNeedNote,
  unstatedStopNote,
} from '../ai/unstated.js';
import { isCategory, type StopKind } from '../ai/stopKind.js';
import type { Place } from '../maps/types.js';
import { accessibilityOf, categoryOf } from '../solver/candidates.js';
import { stopsShortOfPlaces } from '../solver/enumerate.js';
import { bindingViolations, knownViolations, uncheckedPlans } from '../solver/select.js';
import {
  MAX_VERIFICATIONS,
  type CandidatePool,
  type Constraints,
  type Evaluation,
  type PlanShape,
  type Rejected,
  type StopCandidate,
  type Violation,
} from '../solver/types.js';
import type { Itinerary } from './itinerary.js';
import { opensAgain } from './openingText.js';
import type { PreferenceCost } from './preferenceNotes.js';
import { preferenceReason } from './preferenceReason.js';
import type { Solve, SolvedPlan } from './solve.js';
import { accessibilityLabel, fuelLabel } from './usedPreferences.js';

type WithoutTrace<T> = T extends unknown ? Omit<T, 'trace'> : never;
export type SolveAnswer = WithoutTrace<
  Extract<PlanTurnResponse, { kind: 'plan' | 'no_feasible_plan' | 'stale' }>
>;

export interface Calls {
  searches: number;
  matrixElements: number;
  routes: number;
}

/** A plan that will be shown, with its real route. */
export interface Choice {
  shape: PlanShape;
  evaluation: Evaluation;
  /** What it was judged by: for an option, the changed request. */
  constraints: Constraints;
  constraintSummary: ConstraintSummary[];
  warnings: string[];
  /** Those of the warnings that the user must see again next to the button. */
  checkBeforeConfirm: string[];
  note?: string;
  /** It is not the fastest plan, because of what the user prefers. */
  cost?: PreferenceCost | null;
  route: RoutePreviewResponse;
  stops: { ref: string; name: string; category?: Category; notInRequest?: true }[];
  /** When each place is reached, from the same legs as `evaluation`. In the digest too. */
  itinerary: Itinerary;
}

export interface OptionChoice extends Choice {
  change: 'drop_stop' | 'relax_deadline';
  /** What the user said, when the option is for a later deadline. */
  askedDeadline?: string;
}

/** Why plans were left unchecked: the limit per answer, no time, or the one route of a rerank. */
export type Unchecked = 'limit' | 'time' | 'one_route';

export interface Report {
  solveId: string;
  objective: Objective;
  solve: Solve;
  /** The plans that count under this objective. */
  eligible: readonly SolvedPlan[];
  counts: { evaluated: number; verified: number };
  /** Plans whose real route was asked for and answered. */
  checked: number;
  calls: Calls;
  timeZone: string;
}

const REJECTED_PER_CATEGORY = 5;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const minutes = (seconds: number) => Math.round(seconds / 60);
/** A kind of stop in our words. One that has none is what the user called it. */
const kindOf = (kind: StopKind, constraints: Constraints): string =>
  isCategory(kind) ? CATEGORIES[kind].label : askedFor(constraints, kind);

export function presentPlan(
  report: Report,
  winner: Choice,
  alternatives: readonly Choice[],
  proposals: readonly ProposalRef[],
): SolveAnswer {
  const { solve, timeZone } = report;
  const { evaluation } = winner;
  return {
    kind: 'plan',
    ...variant(winner, proposals[0]),
    ...common(report),
    // Not kept with the solve: another ranking can put another plan first.
    notes: [...solve.notes, ...longDriveNote(evaluation)],
    timeZone,
    explanation: planExplanation({
      stops: winner.shape.stops.map(({ candidate: { category } }) =>
        isCategory(category) ? category : askedFor(solve.constraints, category),
      ),
      drivingSeconds: evaluation.drivingSeconds,
      visits: evaluation.visits,
      departMs: Date.parse(winner.itinerary.departIso),
      arrivalMs: evaluation.arrivalMs,
      timeZone,
      deadline: evaluation.deadline ?? undefined,
      deadlineOnAnotherDay: solve.constraints.deadline?.value.onAnotherDay,
    }),
    why: whyChosen(report, winner, alternatives[0]),
    ...notChosen(report, winner),
    alternatives: alternatives.map((plan, i) => ({
      ...variant(plan, proposals[i + 1]),
      totalMinutesDifference:
        minutes(plan.evaluation.totalSeconds) - minutes(evaluation.totalSeconds),
      distanceMetersDifference:
        shownMeters(plan.evaluation.distanceMeters) - shownMeters(evaluation.distanceMeters),
      summary: difference(plan.evaluation, evaluation),
    })),
    allStopsRequired: solve.constraints.stops.every(({ strength }) => strength === 'must'),
    ...(solve.canRemember.length > 0 && { canRemember: [...solve.canRemember] }),
  };
}

export function presentInfeasible(
  report: Report,
  options: readonly OptionChoice[],
  proposals: readonly ProposalRef[],
  unchecked: Unchecked,
  hint: string | undefined,
  closed: readonly ClosedKind[],
): SolveAnswer {
  const { solve, eligible, timeZone } = report;
  const binding = bindingViolations(eligible);
  const saved = preferenceReason(solve, {
    avoid_tolls: TOLLS_LABEL,
    usual_destination: '', // it rules nothing out
    fuel_type: solve.constraints.fuelType ? fuelLabel(solve.constraints.fuelType.value) : '',
    accessibility_need: needLabel(solve),
  });
  return {
    kind: 'no_feasible_plan',
    ...common(report),
    notes: [
      ...unstatedNotes(solve.constraints),
      ...solve.missing,
      ...solve.notes,
      ...options.slice(0, 1).flatMap((option) => longDriveNote(option.evaluation)),
    ],
    constraintSummary: constraintsWithoutPlan(
      solve,
      eligible,
      binding,
      saved?.isCertain ? saved.keys : [],
    ),
    timeZone,
    message: [
      ...(saved?.isCertain ? [saved.text] : []),
      ...closed.map((kind) => closedMessage(kind, solve.constraints, timeZone)),
      infeasibleMessage(report, unchecked),
      ...(saved && !saved.isCertain ? [saved.text] : []),
      ...searchLimit(report),
    ].join(' '),
    binding:
      eligible.length === 0 ? missingPlaces(solve) : binding.map((v) => requirement(v, solve)),
    ...notChosen(
      report,
      undefined,
      closed.map(({ nearest }) => nearest),
    ),
    options: options.map((option, i) => {
      const { deadline, ...plan } = variant(option, proposals[i]);
      return {
        ...plan,
        deadline: deadline && { ...deadline, askedFor: option.askedDeadline },
        change: option.change,
        summary: optionSummary(option, solve, timeZone),
      };
    }),
    hint: saved?.isCertain && options.length === 0 ? withoutHint(saved.keys) : hint,
    ...(saved && { blockedBy: saved.keys }),
  };
}

const withoutHint = (keys: readonly PreferenceKey[]) =>
  `You can plan the same trip without ${keys.length === 1 ? 'this preference' : 'these preferences'}.`;

function common({ solveId, objective, counts, calls, solve }: Report) {
  return { solveId, objective, counts, calls, notes: [...solve.notes] };
}

function variant(
  { stops, route, evaluation, constraintSummary, warnings, note, itinerary }: Choice,
  proposal: ProposalRef | undefined,
): PlanVariant {
  if (!proposal) throw new Error('a plan without a proposal');
  return {
    ...proposal,
    stops: stops.map((stop, i) => {
      const visit = evaluation.visits[i];
      const at = itinerary.stops[i];
      if (!at) throw new Error('a stop without a time');
      const timed = { ...stop, ...at };
      return visit ? { ...timed, stopMinutes: visit.minutes, stopTimeSource: visit.source } : timed;
    }),
    route,
    timing: {
      departIso: itinerary.departIso,
      drivingSeconds: evaluation.drivingSeconds,
      stopMinutes: evaluation.stopMinutes,
      arrivalIso: new Date(evaluation.arrivalMs).toISOString(),
    },
    deadline: evaluation.deadline ?? undefined,
    constraintSummary,
    warnings,
    note,
  };
}

// ---- why ----

function whyChosen(
  { objective, counts, solve }: Report,
  { shape, evaluation, cost }: Choice,
  next: Choice | undefined,
): string[] {
  const { constraints } = solve;
  const sentences = [
    cost
      ? `It takes ${count(cost.minutes, 'minute')} longer than ${cost.than}. It comes first because ${cost.reason}, which may cost up to ${PREFERENCE_EXTRA_MINUTES} minutes in total.`
      : `It ranks first for "${OBJECTIVE_LABELS[objective]}" among the verified plans that meet your requirements.`,
    `${count(counts.evaluated, 'plan')} evaluated by estimate, ${counts.verified} of them verified with a real route.`,
  ];
  if (next) {
    sentences.push(
      `Compared with it, the next verified plan is ${difference(next.evaluation, evaluation)}.`,
    );
  }
  if (objective === 'accessible_first' && shape.stops.length > 0) {
    const what =
      constraints.accessibility?.value === 'wheelchair_parking'
        ? 'wheelchair-accessible parking'
        : 'a wheelchair-accessible entrance';
    sentences.push(
      `${evaluation.accessibleStops} of ${count(shape.stops.length, 'stop')} report ${what}.`,
    );
  }
  if (shape.omitted.length > 0) {
    const left = shape.omitted.map((slot) =>
      kindOf(constraints.stops[slot]?.category ?? 'fuel', constraints),
    );
    sentences.push(`It leaves out what you marked as optional: ${left.join(', ')}.`);
  }
  return sentences;
}

/** How `plan` differs from `base`, in the figures people see. */
function difference(plan: Evaluation, base: Evaluation): string {
  const time = minutes(plan.totalSeconds) - minutes(base.totalSeconds);
  const distance = shownMeters(plan.distanceMeters) - shownMeters(base.distanceMeters);
  const compare = (value: number, text: string, more: string, less: string, same: string) =>
    value === 0 ? same : `${text} ${value > 0 ? more : less}`;
  return [
    compare(time, count(Math.abs(time), 'minute'), 'longer', 'shorter', 'equally long'),
    compare(distance, formatDistance(Math.abs(distance)), 'farther', 'less far', 'equally far'),
  ].join(' and ');
}

// ---- nothing fits ----

/** Claims only what was checked with a real route, or cannot change. */
function infeasibleMessage(
  { counts, checked, eligible, solve }: Report,
  reason: Unchecked,
): string {
  const { evaluated, verified } = counts;
  if (evaluated === 0) {
    return stopsShortOfPlaces(solve.constraints, solve.pools).slots.length > 0 &&
      stopsWithoutPlace(solve).length === 0
      ? 'No plan could be made, because there are not enough different places for the stops you asked for.'
      : 'No plan could be made, because a required stop has no usable place.';
  }
  const { mayFit, unlikely } = uncheckedPlans(eligible);
  if (mayFit + unlikely > 0) {
    const none =
      checked === 1
        ? 'The only plan checked with a real route does not meet every requirement.'
        : `None of the ${checked} plans checked with real routes meets every requirement.`;
    const one = (mayFit || unlikely) === 1;
    const others = count(mayFit || unlikely, 'other plan');
    return mayFit > 0
      ? `${none} ${others} may fit by estimate but ${one ? "wasn't" : "weren't"} checked (${UNCHECKED[reason]}).`
      : `${none} ${others} ${one ? "wasn't" : "weren't"} checked; by estimate ${one ? "it doesn't" : "they don't"} fit either.`;
  }
  return evaluated === 1
    ? `The only plan evaluated (${verified} verified) does not meet every requirement.`
    : `None of the ${evaluated} plans evaluated (${verified} verified) meets every requirement.`;
}

const TOO_MANY = 'because three others came first';
const CLOSED_LAST = `${TOO_MANY}, with places not open for the visit put last`;
const PREFERRED_FIRST = `${TOO_MANY}, one of them for what you prefer`;

/**
 * Was one of these behind only because its hours rule the visit out, or because a later one meets a
 * preference? Then "first" needs saying how.
 */
function whyLeftOut(places: readonly StopCandidate[], pools: readonly CandidatePool[]): string {
  const movedBack = (closed: boolean) => (candidate: StopCandidate) =>
    (candidate.cannotBeOpen === true) === closed &&
    pools.some(
      ({ category, kept }) =>
        category === candidate.category && kept.some(({ rank }) => rank > candidate.rank),
    );
  if (places.some(movedBack(true))) return CLOSED_LAST;
  return places.some(movedBack(false)) ? PREFERRED_FIRST : TOO_MANY;
}

/** Part of the headline whenever places were left out, so that it never claims a full search. */
function searchLimit({ solve }: Report): string[] {
  const compared = comparedIn(solve);
  const places = solve.pools.flatMap(({ surplus }) => surplus).filter((c) => !compared.has(c));
  const left = places.length;
  // "In full": for one of them, a nearer one, a route may have been computed.
  return left > 0
    ? [
        `Not every place was checked in full: ${left} more ${left === 1 ? 'was' : 'were'} not compared, ${whyLeftOut(places, solve.pools)}.`,
      ]
    : [];
}

const UNCHECKED: Readonly<Record<Unchecked, string>> = {
  limit: `limit: ${MAX_VERIFICATIONS} route checks`,
  time: 'no time was left',
  one_route: 'limit: 1 new route check',
};

function requirement(violation: Violation, solve: Solve): string {
  switch (violation) {
    case 'no_route':
      return 'A driving route through every place';
    case 'deadline':
      return deadlineLabel(solve);
    case 'opening_hours':
      return OPEN_LABEL;
    case 'max_detour':
      return detourLabel(solve);
    case 'accessibility':
      return `${needLabel(solve)} (the destination reports that it has none)`;
  }
}

/** A kind of stop for which places were found, and every one of them is closed. */
export interface ClosedKind {
  category: StopKind;
  found: number;
  /** Some more were found that do not meet another requirement. */
  someUnfit: boolean;
  nearest: StopCandidate;
  /** One of them at least is still open on arrival, and closes before the visit would end. */
  soon: boolean;
  departMs: number;
}

/**
 * The kinds of which no place is open: by its hours at every plausible arrival, or on the real route
 * of every plan with it. One place about which that is not certain is enough to say nothing.
 */
export function allClosed(
  { pools, plans }: Solve,
  wayRound: (place: Place) => number,
  departMs: number,
): ClosedKind[] {
  const isClosed = (candidate: StopCandidate) =>
    candidate.cannotBeOpen === true || reasonFor(candidate, plans) !== 'ranked_lower';
  return pools.flatMap(({ category, kept, surplus, rejected }) => {
    const all = [...kept, ...surplus];
    const [nearest] = all.toSorted((a, b) => wayRound(a.place) - wayRound(b.place));
    if (!nearest || !all.every(isClosed)) return [];
    const soon = all.some((candidate) => reasonFor(candidate, plans) === 'closes_during_visit');
    const someUnfit = rejected.length > 0;
    return [{ category, found: all.length, someUnfit, nearest, soon, departMs }];
  });
}

/** What the user asked for there: the name they typed, or the kind of stop. */
function askedFor({ stops }: Constraints, category: StopKind): string {
  const typed = stops.find((stop) => stop.category === category && stop.typed)?.typed;
  if (typed) return `"${typed}"`;
  return isCategory(category) ? CATEGORIES[category].label : 'Stop';
}

/** The nearest one comes first in the list of places below. */
function closedMessage(
  { category, found, someUnfit, nearest, soon, departMs }: ClosedKind,
  constraints: Constraints,
  timeZone: string,
): string {
  const asked = askedFor(constraints, category);
  const place = `${someUnfit ? 'suitable ' : ''}place`;
  const { openingHours } = nearest.place;
  return found === 1
    ? `${asked}: the only ${place} found on the way ${soon ? 'closes before your visit would end' : 'is closed when you would arrive'}. ${opensAgain('it', openingHours, departMs, timeZone)}`
    : `${asked}: all ${found} ${place}s found on the way are closed when you would arrive${soon ? ' or close before your visit would end' : ''}. ${opensAgain('the nearest one', openingHours, departMs, timeZone)}`;
}

/** What keeps every plan from being made at all. */
function missingPlaces(solve: Solve): string[] {
  const without = stopsWithoutPlace(solve);
  if (without.length > 0) return without;
  const { constraints, pools } = solve;
  const { slots, places } = stopsShortOfPlaces(constraints, pools);
  const names = slots.map((slot) =>
    kindOf(constraints.stops[slot]?.category ?? 'fuel', constraints),
  );
  return slots.length > 0 ? [`${names.join(', ')}: ${tooFewPlaces(slots.length, places)}`] : [];
}

const tooFewPlaces = (stops: number, places: number) =>
  `${stops} stops need different places, and only ${places} ${places === 1 ? 'was' : 'were'} found`;

function stopsWithoutPlace({ constraints, pools }: Solve): string[] {
  return pools
    .filter(
      ({ category, kept }) =>
        kept.length === 0 &&
        constraints.stops.some((s) => s.category === category && s.strength === 'must'),
    )
    .map(({ category, rejected }) => `${kindOf(category, constraints)}: ${withoutPlace(rejected)}`);
}

/** Google does not say whether it meets a requirement, and nothing says that it does not. */
const isUnreported = ({ reasons }: Rejected) =>
  reasons.every((reason) => reason.endsWith('_unknown'));

/** Not known is not the same as not met, so each is said of the places it is true for. */
function withoutPlace(rejected: readonly Rejected[]): string {
  const all = rejected.length;
  if (all === 0) return 'no verified place was found on the way';
  const unknown = rejected.filter(isUnreported).length;
  const unmet = all - unknown;
  if (unknown > 0 && unmet > 0) {
    return `of the ${all} places found on the way, ${unmet} ${unmet === 1 ? 'does' : 'do'} not meet your requirements, and ${unknown} ${unknown === 1 ? 'does' : 'do'} not report everything that you require`;
  }
  const [one, none] =
    unknown > 0
      ? ['does not report everything that you require', 'reports everything that you require']
      : ['does not meet your requirements', 'meets your requirements'];
  return all === 1
    ? `the only place found on the way ${one}`
    : `none of the ${all} places found on the way ${none}`;
}

const withoutPlaceStatus = (rejected: readonly Rejected[]): Status =>
  rejected.some(isUnreported) ? 'unknown' : 'not_satisfied';

/** Says exactly what differs from the request, including every stop that is left out. */
function optionSummary(
  { change, evaluation, shape, constraints, itinerary }: OptionChoice,
  solve: Solve,
  timeZone: string,
) {
  const left = solve.constraints.stops
    .filter((_, slot) => !shape.stops.some((stop) => stop.slot === slot))
    .map(({ category }) => kindOf(category, solve.constraints));
  const leftOut = `the optional ${left.length === 1 ? 'stop' : 'stops'} (${left.join(', ')})`;
  if (change === 'drop_stop') {
    const arrival = formatArrival(evaluation.arrivalMs, itinerary.departIso, timeZone);
    return `Leave out ${leftOut} and arrive at ${arrival}.`;
  }
  const [now, before] = [constraints.deadline?.value, solve.constraints.deadline?.value];
  const later = ((now?.instantMs ?? 0) - (before?.instantMs ?? 0)) / 60_000;
  const arrive = `rrive by ${now?.display ?? ''} instead of ${before?.display ?? ''} (${count(later, 'minute')} later)`;
  const stops =
    left.length > 0 ? `A${arrive}, without ${leftOut}` : `Keep every stop and a${arrive}`;
  return `${shape.stops.length + left.length === 0 ? `A${arrive}` : stops}. That leaves no spare time.`;
}

/** The later deadline of an option is ours, so the user's own one is said with it. */
export const withOwnDeadline = (
  summary: readonly ConstraintSummary[],
  own: string,
): ConstraintSummary[] =>
  summary.map((line) =>
    line.kind === 'deadline'
      ? { ...line, note: [`Your own deadline was ${own}.`, line.note].filter(Boolean).join(' ') }
      : line,
  );

// ---- constraints ----

const OPEN_LABEL = 'Stops open for the whole visit';
const deadlineLabel = ({ constraints }: Solve) =>
  `Arrive by ${constraints.deadline?.value.display ?? ''}`;
const detourLabel = ({ constraints }: Solve) =>
  `At most ${count(constraints.maxDetourMinutes?.value ?? 0, 'minute')} of extra driving`;
const needLabel = ({ constraints }: Solve) =>
  accessibilityLabel(constraints.accessibility?.value ?? 'wheelchair_entrance');

/** Exactly what Google says about its route modifier, and no more. */
const TOLLS_LABEL = 'Avoid toll roads';
const TOLLS_ASKED = 'Google was asked to avoid toll roads where reasonable';

type Status = ConstraintSummary['status'];
type Judged = Pick<ConstraintSummary, 'status' | 'note'>;

/** One unfavourable fact decides; what is not known is never called satisfied. */
function worst(facts: readonly (boolean | null)[]): Status {
  if (facts.includes(false)) return 'not_satisfied';
  return facts.includes(null) ? 'unknown' : 'satisfied';
}

/** Every constraint of the request, judged by `judge`. */
function summarize(
  solve: Solve,
  judge: (kind: ConstraintSummary['kind'], slot: number) => Judged,
): ConstraintSummary[] {
  const { constraints } = solve;
  const list: ConstraintSummary[] = constraints.stops.map(({ category, strength }, slot) => ({
    kind: 'stop',
    strength,
    label: isCategory(category)
      ? `${kindOf(category, constraints)} stop`
      : `Stop at ${kindOf(category, constraints)}`,
    ...judge('stop', slot),
  }));
  const add = (
    kind: ConstraintSummary['kind'],
    strength: ConstraintSummary['strength'],
    label: string,
    preference?: PreferenceKey | false,
  ) => {
    list.push({ kind, strength, label, ...judge(kind, -1), ...(preference && { preference }) });
  };

  if (constraints.orderFixed && constraints.stops.length > 1) {
    add('stop_order', 'must', 'Stops in the order you gave');
  }
  if (constraints.deadline) add('deadline', constraints.deadline.strength, deadlineLabel(solve));
  if (constraints.stops.length > 0) add('opening_hours', 'always', OPEN_LABEL);
  const { accessibility, fuelType } = constraints;
  if (accessibility) {
    const saved = accessibility.isPreference && 'accessibility_need';
    add('accessibility', accessibility.strength, needLabel(solve), saved);
  }
  if (fuelType) {
    const saved = fuelType.isPreference && 'fuel_type';
    add('fuel_type', fuelType.strength, fuelLabel(fuelType.value), saved);
  }
  if (constraints.maxDetourMinutes) {
    add('max_detour', constraints.maxDetourMinutes.strength, detourLabel(solve));
  }
  if (constraints.usualDestination) {
    const label = `Destination "${constraints.usualDestination}"`;
    add('usual_destination', 'must', label, 'usual_destination');
  }
  if (constraints.avoidTolls) {
    const { strength, isPreference } = constraints.avoidTolls;
    add('avoid_tolls', strength, TOLLS_LABEL, isPreference && 'avoid_tolls');
  }
  for (const kind of constraints.unsupported) {
    list.push({
      kind,
      strength: 'unsupported',
      status: 'not_applied',
      label: kind === 'budget' ? 'Budget' : 'Scenic route',
      note:
        kind === 'budget'
          ? 'Budget is not supported yet, so it was not applied.'
          : "Scenic routes aren't supported.",
    });
  }
  return list;
}

/** How one plan does on everything asked for, and what to know before confirming it. */
export function assess(
  solve: Solve,
  shape: PlanShape,
  evaluation: Evaluation,
  objective: Objective,
): Pick<Choice, 'constraintSummary' | 'warnings' | 'checkBeforeConfirm'> {
  const constraintSummary = constraintsOf(solve, shape, evaluation, objective);
  const warnings = constraintSummary.flatMap(({ kind, strength, status, label, note = '' }) => {
    if (kind === 'opening_hours' && status === 'unknown') return [note];
    if (strength === 'prefer' && status === 'not_satisfied') {
      return [`Preference not met: ${label}. ${note}`.trim()];
    }
    return [];
  });
  if (evaluation.destinationHours === 'closed_at_arrival') {
    warnings.unshift('The destination appears to be closed at your arrival time.');
  }
  // The user chose it by name, and Google often has no data, so this rules nothing out.
  const { accessibility } = solve.constraints;
  if (
    accessibility?.strength === 'must' &&
    accessibilityOf(solve.destination, accessibility.value) === null
  ) {
    warnings.unshift(destinationNotReported(accessibility.value));
  }
  const checkBeforeConfirm = [...unstatedNotes(solve.constraints, shape), ...solve.missing];
  return {
    constraintSummary,
    warnings: [...checkBeforeConfirm, ...warnings],
    checkBeforeConfirm,
  };
}

const destinationNotReported = (need: AccessibilityNeed) =>
  `Google does not say whether your destination has ${NEED_NOUNS[need]}. Check before you go.`;

/** One sentence for everything that the user's words do not show. Without `shape`, there is no plan. */
function unstatedNotes(
  { stops, accessibility, fuelType }: Constraints,
  shape?: PlanShape,
): string[] {
  const where = shape ? 'in_plan' : 'no_plan';
  const notes = stops.flatMap(({ category, notInRequest }, slot) => {
    if (!notInRequest) return [];
    const leftOut = shape && !shape.stops.some((stop) => stop.slot === slot);
    const isExtra = stops.some((stop) => stop.category === category && !stop.notInRequest);
    return [unstatedStopNote(category, leftOut ? 'left_out' : where, isExtra)];
  });
  if (accessibility?.notInRequest) notes.push(unstatedNeedNote(accessibility.value, where));
  if (fuelType?.notInRequest) notes.push(unstatedFuelNote(fuelType.value, where));
  return [...new Set(notes)];
}

function constraintsOf(
  solve: Solve,
  shape: PlanShape,
  evaluation: Evaluation,
  objective: Objective,
): ConstraintSummary[] {
  const { constraints, destination, pools } = solve;
  const places = shape.stops.map(({ candidate }) => candidate.place);
  const numbersOf = (flags: readonly boolean[]) => flags.flatMap((yes, i) => (yes ? [i + 1] : []));

  const summary = summarize(solve, (kind, slot): Judged => {
    switch (kind) {
      case 'stop': {
        if (shape.stops.some((stop) => stop.slot === slot)) return { status: 'satisfied' };
        if (shape.omitted.includes(slot)) {
          return {
            status: 'not_satisfied',
            note:
              objective === 'fewest_stops'
                ? 'Optional, left out to make fewer stops.'
                : 'Optional, left out.',
          };
        }
        const category = constraints.stops[slot]?.category;
        const rejected = pools.find((pool) => pool.category === category)?.rejected ?? [];
        return { status: 'not_satisfied', note: `Optional, left out: ${withoutPlace(rejected)}.` };
      }
      case 'stop_order':
      case 'usual_destination':
        return { status: 'satisfied' };
      case 'deadline':
        switch (evaluation.deadline?.status) {
          case 'on_time':
            return { status: 'satisfied' };
          case 'at_risk':
            return { status: 'satisfied', note: 'A small delay would make you late.' };
          case 'unresolvable_time':
            return {
              status: 'unknown',
              note: constraints.deadline?.value.onAnotherDay
                ? 'Only a deadline today or tomorrow can be checked.'
                : 'The clocks skip this time on that day.',
            };
          default:
            return { status: 'not_satisfied' };
        }
      case 'opening_hours': {
        if (places.length === 0) return { status: 'not_applied', note: 'This plan has no stops.' };
        const unknown = numbersOf(evaluation.hours.map((hours) => hours === 'unknown'));
        return unknown.length === 0
          ? { status: 'satisfied' }
          : {
              status: 'unknown',
              note: `Opening hours not verified for Stop ${unknown.join(', ')}.`,
            };
      }
      case 'accessibility': {
        const need = constraints.accessibility?.value ?? 'wheelchair_entrance';
        const reported = [...places, destination].map((place) => accessibilityOf(place, need));
        const names = reported.map((_, i) =>
          i === places.length ? 'the destination' : `Stop ${i + 1}`,
        );
        const which = (value: boolean | null) => names.filter((_, i) => reported[i] === value);
        const notes = [
          which(false).length > 0 && `Reported as missing: ${which(false).join(', ')}.`,
          which(null).length > 0 && `Not reported for: ${which(null).join(', ')}.`,
        ].filter((note) => note !== false);
        return { status: worst(reported), note: notes.join(' ') || undefined };
      }
      case 'fuel_type': {
        const stations = shape.stops
          .map(({ candidate }) => candidate)
          .filter((candidate) => categoryOf(candidate) === 'fuel');
        if (stations.length === 0) {
          const note = noFuelLeft(solve)
            ? 'It rules out every gas station that was found, so this plan has none.'
            : 'This plan has no gas station.';
          return { status: 'not_applied', note };
        }
        const wanted = constraints.fuelType?.value;
        const listed = stations.map(({ place }) =>
          place.fuelTypes && wanted ? place.fuelTypes.includes(wanted) : null,
        );
        const status = worst(listed);
        if (status === 'satisfied' || !wanted) return { status };
        const which = stations.length === 1 ? 'The gas station' : 'One of the gas stations';
        return {
          status,
          note:
            status === 'unknown'
              ? `${which} does not report its fuel types.`
              : `${which} does not list ${wanted.replaceAll('_', ' ')}.`,
        };
      }
      case 'avoid_tolls':
        return {
          status: 'unknown',
          note: `${TOLLS_ASKED}. It does not promise a route without them, and this app did not check for tolls.`,
        };
      case 'max_detour': {
        const limit = (constraints.maxDetourMinutes?.value ?? 0) * 60;
        const extra = `${count(minutes(evaluation.detourSeconds), 'minute')} of extra driving.`;
        return {
          status: evaluation.detourSeconds <= limit ? 'satisfied' : 'not_satisfied',
          note: extra,
        };
      }
      default:
        return { status: 'not_applied' };
    }
  });
  // Nobody asked for this one, so it is mentioned only when there is something to warn about.
  if (evaluation.destinationHours === 'closed_at_arrival') {
    summary.push({
      kind: 'destination_hours',
      strength: 'always',
      status: 'not_satisfied',
      label: 'Destination open at your arrival',
      note: 'It appears to be closed then. This did not affect the ranking.',
    });
  }
  // A saved fuel type that played no part in this plan is not shown with it.
  const hasStation = shape.stops.some(({ candidate }) => categoryOf(candidate) === 'fuel');
  return hasStation || noFuelLeft(solve)
    ? summary
    : summary.filter(({ preference }) => preference !== 'fuel_type');
}

/** A saved fuel type is required, and no gas station that was found has it. */
function noFuelLeft({ constraints, pools }: Solve): boolean {
  const fuel = pools.find(
    ({ category, rejected }) =>
      category === 'fuel' || rejected.some(({ candidate }) => categoryOf(candidate) === 'fuel'),
  );
  return (
    constraints.fuelType?.isPreference === true &&
    fuel?.kept.length === 0 &&
    fuel.rejected.length > 0 &&
    fuel.rejected.every(({ reasons }) => reasons.some((reason) => reason.startsWith('fuel_type')))
  );
}

/** Without a plan there is nothing to judge but the requirements themselves. */
function constraintsWithoutPlan(
  solve: Solve,
  eligible: readonly SolvedPlan[],
  binding: readonly Violation[],
  /** The saved preferences that are the reason. */
  saved: readonly PreferenceKey[],
): ConstraintSummary[] {
  const { constraints, pools } = solve;
  const noPlan: Judged = { status: 'not_applied', note: 'No plan was chosen.' };
  const short =
    eligible.length === 0 && stopsWithoutPlace(solve).length === 0
      ? stopsShortOfPlaces(constraints, pools)
      : { slots: [], places: 0 };
  const summary = summarize(solve, (kind, slot): Judged => {
    if (kind === 'stop') {
      const pool = pools.find(({ category }) => category === constraints.stops[slot]?.category);
      if (short.slots.includes(slot)) {
        return {
          status: 'not_satisfied',
          note: `${tooFewPlaces(short.slots.length, short.places)}.`,
        };
      }
      return pool && pool.kept.length === 0
        ? { status: withoutPlaceStatus(pool.rejected), note: `${withoutPlace(pool.rejected)}.` }
        : noPlan;
    }
    if (kind === 'avoid_tolls') {
      return { status: 'unknown', note: `${TOLLS_ASKED}, which can take longer.` };
    }
    if (!binding.some((violation) => violation === kind)) return noPlan;
    const known = eligible.map(knownViolations).filter((violations) => violations.length > 0);
    const everywhere = known.every((set) => set.some((violation) => violation === kind));
    const all = known.length === eligible.length;
    return {
      status: 'not_satisfied',
      note: !everywhere
        ? 'Not met by some of the plans.'
        : `Not met by any plan ${all ? 'evaluated' : 'that was checked'}.`,
    };
  });
  for (const line of summary) {
    if (line.preference && saved.includes(line.preference) && line.status === 'not_applied') {
      const status = isUnreportedOnly(line.preference, solve) ? 'unknown' : 'not_satisfied';
      Object.assign(line, { status, note: 'It leaves no place to choose.' });
    }
  }
  return summary;
}

/** No place says that it fails this preference: Google only does not say that they meet it. */
function isUnreportedOnly(preference: PreferenceKey, { pools }: Solve): boolean {
  const about = preference === 'fuel_type' ? 'fuel_type' : 'accessibility';
  const reasons = pools
    .filter(({ kept }) => kept.length === 0)
    .flatMap(({ rejected }) => rejected.flatMap((place) => place.reasons))
    .filter((reason) => reason.startsWith(about));
  return reasons.length > 0 && reasons.every((reason) => reason.endsWith('_unknown'));
}

// ---- not chosen ----

const REASONS: Readonly<Record<Exclude<RejectionReason, 'beyond_candidate_limit'>, string>> = {
  accessibility_unknown: 'the accessibility you need is not reported',
  accessibility_not_available: 'it reports that the accessibility you need is missing',
  fuel_type_unknown: 'its fuel types are not reported',
  fuel_type_not_listed: 'it does not list the fuel you need',
  closed_at_arrival: 'closed when you would arrive',
  closes_during_visit: 'closes before the visit would end',
  ranked_lower: 'plans with it rank lower or do not fit',
};

/** Usually the places within the limit, and a nearer one when that became a plan. */
const comparedIn = ({ plans }: Solve): ReadonlySet<StopCandidate> =>
  new Set(plans.flatMap(({ shape }) => shape.stops.map(({ candidate }) => candidate)));

/**
 * The places that were found and not used, at most five of each kind, the closest calls first.
 * Where that cuts off places that were never compared, a line says how many. `mentioned` ones come
 * first, because the message speaks of them by their label.
 */
function notChosen(
  { solve, eligible }: Report,
  winner: Choice | undefined,
  mentioned: readonly StopCandidate[] = [],
): { rejected: RejectedCandidate[]; notCompared?: string[] } {
  const used = new Set(winner?.shape.stops.map(({ candidate }) => candidate));
  const compared = comparedIn(solve);
  const notCompared: string[] = [];
  const rejected = solve.pools.flatMap(({ category, kept, rejected: unfit, surplus }) => {
    const all: { candidate: StopCandidate; reasons: RejectionReason[] }[] = [
      ...[...kept, ...surplus.filter((candidate) => compared.has(candidate))]
        .filter((candidate) => !used.has(candidate))
        .map((candidate) => ({ candidate, reasons: [reasonFor(candidate, eligible)] })),
      ...unfit,
      ...surplus
        .filter((candidate) => !compared.has(candidate))
        .map((candidate) => ({
          candidate,
          // One that is mentioned is mentioned as closed.
          reasons: [
            mentioned.includes(candidate) ? 'closed_at_arrival' : 'beyond_candidate_limit',
          ] as RejectionReason[],
        })),
    ].sort(
      (a, b) => Number(mentioned.includes(b.candidate)) - Number(mentioned.includes(a.candidate)),
    );
    const hidden = all
      .slice(REJECTED_PER_CATEGORY)
      .filter(({ reasons }) => reasons.includes('beyond_candidate_limit'))
      .map(({ candidate }) => candidate);
    if (hidden.length > 0) {
      const why = whyLeftOut(hidden, solve.pools);
      notCompared.push(
        `${kindOf(category, solve.constraints)}: and ${hidden.length} more not compared, ${why}.`,
      );
    }
    return all.slice(0, REJECTED_PER_CATEGORY).map(({ candidate, reasons }) => ({
      label: askedFor(solve.constraints, category),
      name: candidate.place.name,
      category: categoryOf(candidate),
      reasons,
      explanation: reasons
        .map((reason) =>
          reason === 'beyond_candidate_limit'
            ? `not compared, ${whyLeftOut([candidate], solve.pools)}`
            : REASONS[reason],
        )
        .join('; '),
    }));
  });
  return notCompared.length > 0 ? { rejected, notCompared } : { rejected };
}

/** Its hours, when those ruled out every plan that uses it on a real route. */
function reasonFor(candidate: StopCandidate, plans: readonly SolvedPlan[]): RejectionReason {
  const visits = plans.flatMap(({ shape, verified }) => {
    const at = shape.stops.findIndex((stop) => stop.candidate === candidate);
    return at < 0 ? [] : [verified?.hours[at]];
  });
  const closed = visits.filter(
    (hours) => hours === 'closed_at_arrival' || hours === 'closes_during_visit',
  );
  const [first] = closed;
  return first && closed.length === visits.length ? first : 'ranked_lower';
}
