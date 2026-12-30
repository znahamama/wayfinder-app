// Runs the solver on real data (D14, D17): fetches what it needs, verifies the plans it picks with
// real routes, and stores a proposal for every plan that is shown. The solver decides, this file
// only does the provider calls and keeps within their limits.
import type {
  MapsCalls,
  Objective,
  Origin,
  PreferenceInput,
  RoutePreviewResponse,
} from '@wayfinder/shared';
import type { Logger } from 'pino';
import { deadlineAt, relabel } from '../ai/deadlineCheck.js';
import { categoryOfPlace, isCategory, type StopKind } from '../ai/stopKind.js';
import type { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import { noMapsCalls } from '../maps/counting.js';
import { ProviderError, ProviderUnavailable } from '../maps/errors.js';
import { exactHaversineMeters } from '../maps/geo.js';
import type { Place } from '../maps/types.js';
import type { RefStore } from '../refs/refStore.js';
import type { SolveStore } from '../refs/solveStore.js';
import { arrivalWindow, buildPool, categoryOf } from '../solver/candidates.js';
import { enumeratePlans } from '../solver/enumerate.js';
import { evaluatePlan } from '../solver/evaluate.js';
import {
  bindingViolations,
  eligiblePlans,
  feasiblePlans,
  fitsByEstimate,
  firstToVerify,
  leastLatePlan,
  nextToVerify,
  planWithNearerStop,
  planWithoutLastOptional,
  planWithoutOptionals,
  verificationOrder,
} from '../solver/select.js';
import {
  CANDIDATES_PER_STOP,
  MAX_MATRIX_ELEMENTS,
  MAX_STOPS,
  MAX_VERIFICATIONS,
  type CandidatePool,
  type Constraints,
  type EvaluatedPlan,
  type Evaluation,
  type Leg,
  type PlanShape,
  type StopCandidate,
} from '../solver/types.js';
import { itineraryOf } from './itinerary.js';
import type { CallGuard, NavigationService } from './navigation.js';
import { preferenceNotes } from './preferenceNotes.js';
import type { ProposalCreator } from './proposals.js';
import {
  allClosed,
  assess,
  presentInfeasible,
  presentPlan,
  withOwnDeadline,
  type Choice,
  type OptionChoice,
  type SolveAnswer,
  type Unchecked,
} from './solveAnswer.js';

/** With less than this left, no further round of provider calls is started. */
const ROUND_RESERVE_MS = 2_000;
/** Traffic changes, so an older route no longer counts as verified. */
const VERIFICATION_TTL_MS = 5 * 60_000;
const ALTERNATIVES = 2;
/** Of the 5 s a rerank may take, what its one route call may use. */
const RERANK_DEADLINE_MS = 5_000;
const RERANK_ROUTE_MS = 4_000;
/** How much longer it waits for a COMMIT that began in time. */
const COMMIT_GRACE_MS = 2_000;

/** A plan with the provider data behind its evaluations. */
export interface SolvedPlan extends EvaluatedPlan {
  estimatedLegs: Leg[] | null;
  route: { preview: RoutePreviewResponse; atMs: number } | null;
}

/** The direct drive: what a detour is measured against. */
interface Baseline {
  /** From the matrix, for estimates. */
  estimated: Leg;
  /** From a real route, for verified plans while it is fresh. */
  verified: { leg: Leg; atMs: number };
}

/** Everything needed to rank the same plans again. */
export interface Solve {
  origin: Origin;
  destinationRef: string;
  destination: Place;
  constraints: Constraints;
  /** What the user should know about their request, for every answer about it. */
  notes: readonly string[];
  /** What every plan lacks and the user must see again before confirming it. */
  missing: readonly string[];
  /** Named in the request and not saved: the user may keep it for later trips. */
  canRemember: readonly PreferenceInput[];
  pools: CandidatePool[];
  plans: SolvedPlan[];
  direct: Baseline;
  /** Refs of the stops, issued when a plan with them is first verified. */
  stopRefs: Map<string, string>;
}

export interface Budget extends CallGuard {
  remainingMs(): number;
}

/** Runs provider operations with the limits and the memory of one turn. */
export interface Operations {
  /** Returns the earlier result when the same operation already succeeded. */
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
  /** The instant to judge the stops at: now, unless they were judged for this solve already. */
  poolsAt(nowMs: number): number;
  /**
   * False when no verification is left for the plans to this destination, given by its place ID. One
   * that already succeeded takes none.
   */
  takeVerification(key: string, destinationId: string): boolean;
  /** Verifications that failed at the provider and were not repeated with success, by key. */
  unverified: Map<string, ProviderError>;
}

export interface SolveDeps {
  navigation: NavigationService;
  refs: RefStore;
  solves: SolveStore;
  proposals: ProposalCreator;
  clock: Clock;
  logger: Logger;
  timeZone: string;
}

interface Owner {
  userId: string;
  sessionId: string;
}

/** Told what is known, the moment it is. It never throws, and nothing waits for it. */
export interface SolveProgress {
  directRoute(encodedPolyline: string): void;
  /** After every search along the road. */
  stopPlaces(pools: readonly CandidatePool[]): void;
  /** The plans are known. What is left is to check them with real routes and to choose. */
  comparing(): void;
}

/** No verified place is the one the user named for a required stop. */
export class NamedStopMissing extends Error {
  constructor(readonly category: StopKind) {
    super('named stop not found');
  }
}

export interface SolveInput extends Owner {
  origin: Origin;
  destinationRef: string;
  constraints: Constraints;
  notes: readonly string[];
  /** The sentence for an optional stop whose named place cannot be verified. Needed with a name. */
  notFound?: (category: StopKind) => string;
  missing: readonly string[];
  canRemember: readonly PreferenceInput[];
  objective: Objective;
  budget: Budget;
  operations: Operations;
  /** The maps requests made so far. `navigation` adds to them. */
  mapsCalls: MapsCalls;
  progress?: SolveProgress;
}

export async function solveTrip(deps: SolveDeps, input: SolveInput): Promise<SolveAnswer> {
  const { constraints, objective, budget } = input;
  const run = new SolveRun(deps, input, await prepare(deps, input));
  const { solve } = run;
  input.progress?.comparing();

  const order = verificationOrder(solve.plans, objective, constraints);
  await run.verifyAll(firstToVerify(order));
  let unchecked: Unchecked = 'limit';
  if (run.feasible(objective).length === 0) {
    if (budget.remainingMs() >= ROUND_RESERVE_MS) {
      await run.verifyAll(nextToVerify(order, constraints, deps.clock()));
    } else unchecked = 'time';
  }
  if (run.feasible(objective).length > 0) return run.answerPlan(objective);
  run.throwIfUnresolved(objective);

  const enoughTime = budget.remainingMs() >= ROUND_RESERVE_MS;
  const options = enoughTime ? await run.options(objective) : [];
  // A route computed for an option can turn out to meet the original request.
  if (run.feasible(objective).length > 0) return run.answerPlan(objective);
  deps.logger.info({ options: options.length }, 'no feasible plan');
  return run.answerInfeasible(
    objective,
    options,
    unchecked,
    options.length > 0
      ? undefined
      : enoughTime
        ? run.advice(objective)
        : 'There was no time left to compute other options. Ask again to try once more.',
  );
}

/**
 * Ranks the plans of an earlier answer by another objective, at the present time and without the
 * model. At most one route is computed: that of the best plan that may still fit. When the call
 * fails, the best plan that is still verified is returned, and without one the failure is thrown.
 * Earlier proposals are replaced only by a new plan, and the stored plans only by one in time.
 * The check just before the COMMIT decides what is in time: the answer then waits for the outcome,
 * up to a limit after which nobody knows it.
 */
export async function rerank(
  deps: SolveDeps,
  owner: Owner & {
    solveId: string;
    objective: Objective;
    signal?: AbortSignal;
    mapsCalls?: MapsCalls;
  },
): Promise<SolveAnswer> {
  const stored = deps.solves.resolve(owner.solveId, owner.sessionId);
  const solve: Solve = {
    ...stored,
    plans: stored.plans.map((plan) => ({ ...plan })),
    stopRefs: new Map(stored.stopRefs),
  };
  const budget = timeLimit(RERANK_DEADLINE_MS, owner.signal);
  const answer = await inTime(rankAgain(deps, owner, solve, budget), budget, COMMIT_GRACE_MS);
  budget.assertActive();
  const { plans, direct, stopRefs } = solve;
  if (answer.kind !== 'stale') Object.assign(stored, { plans, direct, stopRefs });
  return answer;
}

async function rankAgain(
  deps: SolveDeps,
  owner: Parameters<typeof rerank>[1],
  solve: Solve,
  budget: Budget,
): Promise<SolveAnswer> {
  const { objective, solveId, signal, mapsCalls = noMapsCalls() } = owner;
  const run = new SolveRun(
    { ...deps, navigation: deps.navigation.counting(mapsCalls) },
    {
      ...owner,
      ...solve,
      budget,
      mapsCalls,
      operations: {
        run: (_, work) => work(),
        poolsAt: (nowMs) => nowMs,
        takeVerification: () => true,
        unverified: new Map(),
      },
    },
    solve,
    solveId,
  );
  const [best] = verificationOrder(solve.plans, objective, solve.constraints);
  if (best && run.lacksBaseline(best)) {
    const message = 'Times are out of date. Plan again to recheck.';
    return { kind: 'stale', solveId, objective, message };
  }
  if (best && !best.verified) {
    // Less time than the whole, so that the fallback below can still be stored.
    await run.verifyAll([best], timeLimit(RERANK_ROUTE_MS, signal));
  }
  budget.assertActive();
  if (run.feasible(objective).length > 0) return run.answerPlan(objective);
  run.throwIfUnresolved(objective);
  return run.answerInfeasible(
    objective,
    [],
    'one_route',
    'Plan again: none of these plans is both recently verified and within your requirements.',
  );
}

/**
 * Stops waiting when the guard expires, also for a provider that ignores the signal. Once a COMMIT
 * was decided on in time, it waits `graceMs` longer for the outcome.
 */
function inTime<T>(work: Promise<T>, guard: CallGuard, graceMs = 0): Promise<T> {
  let grace: NodeJS.Timeout | undefined;
  return new Promise<T>((resolve, reject) => {
    const expire = () => {
      try {
        guard.assertActive();
        grace = setTimeout(() => {
          const message = 'The new ranking may or may not have been saved';
          reject(new AppError(504, 'rerank_outcome_unknown', message, undefined, true));
        }, graceMs);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('expired'));
      }
    };
    if (guard.signal.aborted) expire();
    guard.signal.addEventListener('abort', expire, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(grace);
      guard.signal.removeEventListener('abort', expire);
    });
  });
}

function timeLimit(ms: number, client?: AbortSignal): Budget {
  const endsAt = performance.now() + ms;
  const limit = AbortSignal.timeout(ms);
  const signal = client ? AbortSignal.any([limit, client]) : limit;
  const remainingMs = () => endsAt - performance.now();
  let decided = false;
  const assertActive = () => {
    if (!decided && (signal.aborted || remainingMs() <= 0)) {
      throw new AppError(504, 'provider_timeout', 'Ranking the plans again took too long');
    }
  };
  return {
    signal,
    remainingMs,
    assertActive,
    decide: () => {
      decided = false; // a transaction that runs again is judged again
      assertActive();
      decided = true;
    },
  };
}

// ---- data ----

/**
 * Direct route, then the stops along it, then one matrix over all of them. A turn may run it ahead of
 * the solver, which then finds the results in its `operations`.
 */
export async function prepare(
  { navigation, refs, clock, timeZone }: SolveDeps,
  {
    origin,
    destinationRef,
    constraints: asked,
    notes,
    notFound: notFoundNote,
    missing,
    canRemember,
    sessionId,
    budget,
    operations,
    progress,
  }: SolveInput,
): Promise<Solve> {
  const destination = refs.resolvePlace(destinationRef, sessionId);
  const end = destination.placeId;

  const avoidTolls = Boolean(asked.avoidTolls);
  const direct = await operations.run(`route:${end}${avoidTolls ? ':no tolls' : ''}`, () =>
    navigation.previewRoute({ origin, stops: [destinationRef] }, sessionId, budget, { avoidTolls }),
  );
  const directLeg = legOf(direct);
  progress?.directRoute(direct.encodedPolyline);

  const categories = [...new Set(asked.stops.map(({ category }) => category))];
  const named = (category: StopKind) =>
    asked.stops.find((stop) => stop.category === category && stop.query);
  const notFound: StopKind[] = [];
  // The destination is no stop on the way to itself, also when both have the same name.
  const onTheWay = (places: readonly Place[]) => places.filter(({ placeId }) => placeId !== end);
  /** Known by its name alone: along the route, and only without a result once around the start. */
  const findNamed = async (kind: StopKind, name: string) => {
    const along = await operations.run(`stops:${kind}:${name}:${end}`, () =>
      navigation.findNamedAlongRoute(name, direct.routeRef, sessionId, budget),
    );
    if (onTheWay(along).length > 0) return along;
    return operations.run(`stops around:${kind}:${name}`, () =>
      navigation.findNamedAround(name, origin, sessionId, budget),
    );
  };
  const found = await settleAll(
    categories.map(async (category) => {
      const { query, strength } = named(category) ?? {};
      const places = onTheWay(
        isCategory(category)
          ? await operations.run(`stops:${category}:${query ?? ''}:${end}`, () =>
              navigation.findAlongRoute(category, direct.routeRef, sessionId, budget, query),
            )
          : await findNamed(category, query ?? ''),
      );
      if (query && places.length === 0) {
        if (strength === 'must') throw new NamedStopMissing(category);
        notFound.push(category);
      }
      return places;
    }),
  );
  // A saved fuel type says nothing when no stop turned out to be a gas station.
  const mayRefuel = categories.some(
    (category, i) =>
      category === 'fuel' || found[i]?.some((place) => categoryOfPlace(category, place) === 'fuel'),
  );
  const constraints: Constraints =
    asked.fuelType?.isPreference && !mayRefuel ? { ...asked, fuelType: null } : asked;
  const nowMs = operations.poolsAt(clock());
  const window = arrivalWindow(constraints, nowMs, directLeg.durationSeconds, timeZone);
  const pools = categories.map((category, i) =>
    buildPool(category, found[i] ?? [], constraints, window),
  );
  progress?.stopPlaces(pools);

  const placeIds = [
    ...new Set(
      // Always in provider order: which places come first in a plan does not matter here.
      pools.flatMap(({ kept }) =>
        kept.toSorted((a, b) => a.rank - b.rank).map(({ place }) => place.placeId),
      ),
    ),
  ].slice(0, MAX_STOPS * CANDIDATES_PER_STOP);
  const shapes = enumeratePlans(constraints, pools);
  const legs = new Map<string, Leg>([[`>${end}`, directLeg]]);
  const impossible = new Set<string>();
  if (placeIds.length > 0 && shapes.length > 0) {
    const size = (placeIds.length + 1) ** 2;
    if (size > MAX_MATRIX_ELEMENTS) throw new Error('the matrix limit was exceeded');
    const elements = await operations.run(`matrix:${end}:${placeIds.join()}`, () =>
      navigation.estimateLegs({ origin, placeIds, destination: end }, sessionId, budget),
    );
    const from = ['', ...placeIds];
    const to = [...placeIds, end];
    for (const element of elements) {
      const { status, distanceMeters, durationSeconds } = element;
      const key = `${from[element.originIndex] ?? '?'}>${to[element.destinationIndex] ?? '?'}`;
      if (status === 'no_route') impossible.add(key);
      // Anything else without figures leaves the leg without an estimate, which proves nothing.
      if (status !== 'ok' || distanceMeters === null || durationSeconds === null) continue;
      legs.set(key, { distanceMeters, durationSeconds });
    }
  }

  const plans = shapes.map((shape): SolvedPlan => {
    const ids = ['', ...shape.stops.map(({ candidate }) => candidate.place.placeId), end];
    const keys = ids.slice(1).map((to, i) => `${ids[i] ?? ''}>${to}`);
    const own = keys.flatMap((key) => legs.get(key) ?? []);
    return {
      shape,
      // The direct drive was computed, whatever the matrix says about it.
      routable: shape.stops.length === 0 || !keys.some((key) => impossible.has(key)),
      estimatedLegs: own.length === keys.length ? own : null,
      estimate: null,
      verified: null,
      // The direct route is a real one already, so a plan without stops needs no other.
      route: shape.stops.length === 0 ? timed(direct) : null,
    };
  });
  return {
    origin,
    destinationRef,
    destination,
    constraints,
    notes: [...notes, ...notFound.flatMap((category) => notFoundNote?.(category) ?? [])],
    missing,
    canRemember,
    pools,
    plans,
    direct: {
      estimated: legs.get(`>${end}`) ?? directLeg,
      verified: { leg: directLeg, atMs: timed(direct).atMs },
    },
    stopRefs: new Map(),
  };
}

const timed = (preview: RoutePreviewResponse) => ({
  preview,
  atMs: Date.parse(preview.computedAtIso),
});

const legOf = ({ distanceMeters, durationSeconds }: RoutePreviewResponse): Leg => ({
  distanceMeters,
  durationSeconds,
});

/** Waits for all of them, so that a retry never overlaps with work that is still running. */
async function settleAll<T>(work: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(work);
  return settled.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

// ---- one answer ----

class SolveRun {
  private departMs: number;
  /** Plans whose real route was asked for in this run. */
  private readonly attempted = new Set<SolvedPlan>();
  /** A version with fewer stops or a nearer place was tried. */
  private triedOthers = false;
  /** Why a plan was found only by computing a route again. */
  private readonly notes = new Map<SolvedPlan, string>();

  constructor(
    private readonly deps: SolveDeps,
    private readonly input: SolveInput,
    readonly solve: Solve,
    private solveId?: string,
  ) {
    this.departMs = deps.clock();
    this.evaluateAll();
  }

  feasible(objective: Objective): SolvedPlan[] {
    return feasiblePlans(this.solve.plans, objective, this.solve.constraints);
  }

  /**
   * Applies the rules to every plan for a departure now. Called after provider calls return, never
   * between them, so that everything in one answer holds for the same instant.
   */
  evaluateAll(): void {
    this.departMs = this.deps.clock();
    const { plans, direct, constraints } = this.solve;
    if (constraints.deadline) {
      // "Tomorrow" may have become "today" since the deadline was read.
      const value = relabel(constraints.deadline.value, this.departMs, this.deps.timeZone);
      this.solve.constraints = { ...constraints, deadline: { ...constraints.deadline, value } };
    }
    for (const plan of plans) {
      const { estimatedLegs, route, shape } = plan;
      plan.estimate = estimatedLegs && this.evaluate(shape, estimatedLegs, direct.estimated);
      const fresh = route && this.isFresh(route.atMs) && !this.lacksBaseline(plan);
      plan.verified = fresh ? this.evaluateRoute(shape, route.preview) : null;
    }
  }

  private isFresh(atMs: number): boolean {
    return this.departMs - atMs < VERIFICATION_TTL_MS;
  }

  /** Its detour would be judged, but the direct drive it is compared with is out of date. */
  lacksBaseline({ shape }: SolvedPlan): boolean {
    const { constraints, direct } = this.solve;
    return (
      shape.stops.length > 0 &&
      constraints.maxDetourMinutes !== null &&
      !this.isFresh(direct.verified.atMs)
    );
  }

  private evaluate(
    shape: PlanShape,
    legs: readonly Leg[],
    direct: Leg,
    constraints = this.solve.constraints,
    total?: Leg,
  ): Evaluation {
    const { departMs } = this;
    const { destination } = this.solve;
    const { timeZone } = this.deps;
    const facts = { constraints, destination, departMs, timeZone };
    return evaluatePlan(shape, legs, direct, facts, total);
  }

  private evaluateRoute(shape: PlanShape, route: RoutePreviewResponse, constraints?: Constraints) {
    const { leg } = this.solve.direct.verified;
    return this.evaluate(shape, route.legs, leg, constraints, legOf(route));
  }

  /**
   * Under which a real route, or its failure, is remembered in the turn. The shape holds only the
   * stops, and a second search in the same turn can find another destination.
   */
  private routeKey(purpose: 'verify' | 'without' | 'again' | 'nearer', { key }: PlanShape) {
    const tolls = this.solve.constraints.avoidTolls ? ':no tolls' : '';
    return `${purpose}:${this.solve.destination.placeId}:${key}${tolls}`;
  }

  /** Computes real routes at once. A failed one leaves its plan unverified. */
  async verifyAll(plans: readonly SolvedPlan[], guard: CallGuard = this.input.budget) {
    const routes = await settleAll(
      plans.map(async (plan) => {
        const key = this.routeKey('verify', plan.shape);
        const destinationId = this.solve.destination.placeId;
        if (!this.input.operations.takeVerification(key, destinationId)) return null;
        this.attempted.add(plan);
        return this.tryRoute(plan.shape, guard, key);
      }),
    );
    plans.forEach((plan, i) => this.setRoute(plan, routes[i] ?? null));
    this.evaluateAll();
  }

  private setRoute(plan: SolvedPlan, route: RoutePreviewResponse | 'no_route' | null): void {
    if (route === 'no_route') {
      Object.assign(plan, { routable: false, estimatedLegs: null, route: null });
    } else if (route) {
      plan.route = timed(route);
      if (plan.shape.stops.length === 0) {
        const { direct } = this.solve;
        this.solve.direct = { ...direct, verified: { leg: legOf(route), atMs: plan.route.atMs } };
      }
    }
  }

  /** A plan that the provider failed to verify may fit, so nothing can be called infeasible. */
  throwIfUnresolved(objective: Objective): void {
    for (const { shape, verified } of eligiblePlans(this.solve.plans, objective)) {
      const failure = this.input.operations.unverified.get(this.routeKey('verify', shape));
      if (failure && !verified) throw failure;
    }
  }

  private async tryRoute(
    shape: PlanShape,
    guard: CallGuard,
    key: string,
  ): Promise<RoutePreviewResponse | 'no_route' | null> {
    const { origin, destinationRef } = this.solve;
    const { navigation } = this.deps;
    const { operations, sessionId, budget } = this.input;
    const stops = shape.stops.map(({ candidate }) => this.refOf(candidate));
    const trip = { origin, stops: [...stops, destinationRef] };
    const avoidTolls = Boolean(this.solve.constraints.avoidTolls);
    const failed = (err: ProviderError) => {
      operations.unverified.set(key, err);
      return null;
    };
    try {
      const route = await operations.run(key, () =>
        inTime(navigation.previewRoute(trip, sessionId, guard, { avoidTolls }), guard).catch(
          (err: unknown) => {
            // An answer like any other: it is kept, and asking again would not change it.
            if (err instanceof AppError && err.code === 'no_route') return 'no_route' as const;
            throw err;
          },
        ),
      );
      operations.unverified.delete(key);
      return route;
    } catch (err) {
      budget.assertActive(); // running out of time is not a failure of this one plan
      if (err instanceof ProviderError) return failed(err);
      // The shorter limit of a rerank, whether the timer or the clock noticed it first.
      if (guard !== budget && err instanceof AppError && err.code === 'provider_timeout')
        return failed(new ProviderUnavailable('timeout'));
      throw err;
    }
  }

  private refOf(candidate: StopCandidate): string {
    const { place, category } = candidate;
    const { stopRefs, constraints } = this.solve;
    const key = `${category}:${place.placeId}`;
    let ref = stopRefs.get(key);
    if (!ref) {
      this.input.budget.assertActive();
      ref = this.deps.refs.issuePlace(place, this.input.sessionId, {
        category: categoryOf(candidate),
        // Without a kind of ours, the user's own words are the only name for it that is kept.
        userText: isCategory(category)
          ? undefined
          : constraints.stops.find((stop) => stop.category === category)?.typed,
      });
      stopRefs.set(key, ref);
    }
    return ref;
  }

  // ---- answers ----

  private choice(
    objective: Objective,
    shape: PlanShape,
    preview: RoutePreviewResponse,
    evaluation: Evaluation,
    constraints = this.solve.constraints,
  ): Choice {
    const itinerary = itineraryOf({
      departMs: this.departMs,
      legs: preview.legs,
      evaluation,
      places: shape.stops.map(({ candidate }) => candidate.place),
      destination: this.solve.destination,
      need: constraints.accessibility?.value,
    });
    const judged = assess({ ...this.solve, constraints }, shape, evaluation, objective);
    return {
      shape,
      evaluation,
      constraints,
      itinerary,
      ...judged,
      warnings: [...judged.warnings, ...(preview.warnings ?? [])],
      // Leaving now, also when the route was computed a few minutes ago.
      route: {
        ...preview,
        etaIso: new Date(this.departMs + evaluation.drivingSeconds * 1000).toISOString(),
      },
      stops: [
        ...shape.stops.map(({ slot, candidate }) => ({
          ref: this.refOf(candidate),
          name: candidate.place.name,
          category: categoryOf(candidate),
          ...(constraints.stops[slot]?.notInRequest && { notInRequest: true as const }),
        })),
        { ref: this.solve.destinationRef, name: this.solve.destination.name },
      ],
    };
  }

  async answerPlan(objective: Objective): Promise<SolveAnswer> {
    const choices = this.feasible(objective)
      .slice(0, 1 + ALTERNATIVES)
      .flatMap((plan): Choice[] => {
        const { shape, route, verified } = plan;
        if (!route || !verified) return [];
        const note = this.notes.get(plan);
        return [{ ...this.choice(objective, shape, route.preview, verified), note }];
      });
    const [winner, ...alternatives] = choices;
    if (!winner) throw new Error('a plan without a verified route');
    // Before anything is stored, so that confirming saves what is shown.
    const { cost, notes } = preferenceNotes(this.solve, objective, winner);
    winner.cost = cost;
    winner.constraintSummary = winner.constraintSummary.map((line) => {
      const more = (line.kind === 'accessibility' || line.kind === 'fuel_type') && notes[line.kind];
      return more ? { ...line, note: [line.note, more].filter(Boolean).join(' ') } : line;
    });
    const proposals = await this.propose(choices);
    return presentPlan(this.report(objective), winner, alternatives, proposals);
  }

  async answerInfeasible(
    objective: Objective,
    options: OptionChoice[],
    unchecked: Unchecked,
    hint: string | undefined,
  ): Promise<SolveAnswer> {
    const proposals = options.length > 0 ? await this.propose(options) : [];
    const { origin, destination } = this.solve;
    const start = this.deps.navigation.locationOf(origin, this.input.sessionId);
    /** In a straight line, from the start over the place to the destination. */
    const wayRound = ({ location }: Place) =>
      exactHaversineMeters(start, location) + exactHaversineMeters(location, destination.location);
    const closed = allClosed(this.solve, wayRound, this.departMs);
    return presentInfeasible(this.report(objective), options, proposals, unchecked, hint, closed);
  }

  /** What may help when no other version of the trip fits either. */
  advice(objective: Objective): string {
    const binding = bindingViolations(eligiblePlans(this.solve.plans, objective));
    const isAboutTime = binding.includes('deadline') || binding.includes('opening_hours');
    return [
      ...(this.triedOthers ? ['No changed version of this trip could be verified either.'] : []),
      isAboutTime
        ? 'Try a later time or other stops.'
        : 'Try another place, or leave out a requirement.',
    ].join(' ');
  }

  private propose(choices: readonly Choice[]) {
    this.assertRoutesMatch(choices);
    return this.deps.proposals.createGroup(
      this.input,
      choices.map((choice) => {
        const { route, evaluation, constraints, constraintSummary, warnings } = choice;
        const { arrivalMs, deadline, visits } = evaluation;
        const instantMs = constraints.deadline?.value.instantMs ?? null;
        return {
          routeRef: route.routeRef,
          aiPlan: {
            arrivalIso: new Date(arrivalMs).toISOString(),
            deadline: deadline && { ...deadline, instantMs },
            visits,
            constraintSummary,
            warnings,
            checkBeforeConfirm: choice.checkBeforeConfirm,
            notInRequest: choice.stops.map((stop) => stop.notInRequest === true),
            itinerary: choice.itinerary,
          },
        };
      }),
      this.input.budget,
    );
  }

  /**
   * The last look before anything is stored: what is saved comes from the route, and what the user
   * reads comes from the plan. A difference is a mistake of ours, so nothing is stored.
   */
  private assertRoutesMatch(choices: readonly Choice[]): void {
    const { refs, logger } = this.deps;
    const end = this.solve.destination.placeId;
    for (const { shape, route } of choices) {
      const shown = [...shape.stops.map(({ candidate }) => candidate.place.placeId), end];
      const { stops } = refs.resolveTrip(route.routeRef, this.input.sessionId).trip;
      if (stops.length === shown.length && stops.every(({ placeId }, i) => placeId === shown[i])) {
        continue;
      }
      logger.error('a plan and its route have different places, so nothing was stored');
      throw new Error('route mismatch');
    }
  }

  private report(objective: Objective) {
    const { solve, attempted } = this;
    const { stopSearches: searches, matrixElements, routes } = this.input.mapsCalls;
    const calls = { searches, matrixElements, routes };
    const { logger, solves, timeZone } = this.deps;
    this.solveId ??= solves.add(solve, this.input.sessionId);
    const eligible = eligiblePlans(solve.plans, objective);
    const counts = {
      evaluated: eligible.length,
      verified: eligible.filter(({ verified }) => verified).length,
    };
    logger.info({ objective, counts, calls, trace: traceOf(solve, objective) }, 'trip solved');
    // Those without any route count as checked too: the answer was "no route".
    const checked = eligible.filter(
      (plan) => plan.verified ?? (attempted.has(plan) && !plan.routable),
    ).length;
    return { solveId: this.solveId, objective, solve, eligible, counts, checked, calls, timeZone };
  }

  /**
   * Up to three further routes: with fewer optional stops, the least late plan, and with a nearer
   * place. "Fewer" is without the last one, or without any when only that fits by estimate. When
   * leaving them out does not make the trip fit either, the least late plan is one without them:
   * nobody has to arrive later for a stop that was only a wish. Otherwise it keeps every stop. That
   * one and the nearer place change nothing that was asked for, so when they fit they become plans.
   * The others are options, and only those that fit their changed request are kept.
   */
  async options(objective: Objective): Promise<OptionChoice[]> {
    const { solve, departMs } = this;
    const { constraints, plans, pools, origin, destination } = solve;
    const { timeZone, navigation } = this.deps;

    const lastOut = planWithoutLastOptional(plans, objective, constraints, departMs);
    const allOut = planWithoutOptionals(plans, objective, constraints);
    const fewer = !fitsByEstimate(lastOut) && fitsByEstimate(allOut) ? allOut : lastOut;
    const lateAnyway = allOut !== undefined && !fitsByEstimate(fewer);
    const late = lateAnyway ? allOut : leastLatePlan(plans, objective);
    const without = fewer === late ? undefined : fewer?.shape;
    const nearer = planWithNearerStop(plans, pools, objective, constraints, {
      origin: navigation.locationOf(origin, this.input.sessionId),
      destination: destination.location,
      departMs,
    });
    this.triedOthers = without !== undefined || nearer !== undefined;
    const compute = async (
      purpose: 'without' | 'again' | 'nearer',
      shape: PlanShape | undefined,
    ) => {
      if (!shape) return null;
      const route = await this.tryRoute(shape, this.input.budget, this.routeKey(purpose, shape));
      return route === 'no_route' ? null : route;
    };
    const [withoutRoute, lateRoute, nearerRoute] = await Promise.all([
      compute('without', without),
      compute('again', late?.shape),
      compute('nearer', nearer),
    ]);
    if (late && lateRoute) this.setRoute(late, lateRoute);
    this.evaluateAll(); // the one instant at which all of them are judged

    if (!lateAnyway && late?.verified?.violations.length === 0) {
      this.notes.set(late, 'Found when rechecking the route.');
    }
    if (nearer && nearerRoute) {
      const verified = this.evaluateRoute(nearer, nearerRoute);
      if (verified.violations.length === 0) {
        const { legs } = nearerRoute;
        const estimate = this.evaluate(nearer, legs, solve.direct.estimated);
        const plan: SolvedPlan = {
          shape: nearer,
          routable: true,
          estimatedLegs: legs,
          estimate,
          verified,
          route: timed(nearerRoute),
        };
        plans.push(plan);
        this.notes.set(plan, 'Found when rechecking a nearer place.');
      }
    }

    const options: OptionChoice[] = [];
    const offer = (
      change: OptionChoice['change'],
      shape: PlanShape,
      route: RoutePreviewResponse,
      rules = solve.constraints, // with the labels of that instant
    ) => {
      const evaluation = this.evaluateRoute(shape, route, rules);
      if (evaluation.violations.length > 0) return;
      const choice = this.choice(objective, shape, route, evaluation, rules);
      const own = solve.constraints.deadline?.value.display;
      options.push({
        ...choice,
        change,
        ...(change === 'relax_deadline' &&
          own !== undefined && {
            askedDeadline: own,
            constraintSummary: withOwnDeadline(choice.constraintSummary, own),
          }),
      });
    };
    if (without && withoutRoute) offer('drop_stop', without, withoutRoute);
    // By the real route it is in time after all. It still leaves something out, so it is no plan.
    const inTime = lateAnyway && late?.verified?.violations.length === 0;
    if (inTime && lateRoute && options.length === 0) offer('drop_stop', late.shape, lateRoute);
    const current = solve.constraints;
    const isOnlyLate = (evaluation: Evaluation | null | undefined) =>
      evaluation?.violations.join() === 'deadline';
    let relaxed =
      late && lateRoute && isOnlyLate(late.verified)
        ? { shape: late.shape, route: lateRoute, arrivalMs: late.verified?.arrivalMs ?? 0 }
        : undefined;
    if (without && withoutRoute && options.length === 0) {
      // Leaving it out was expected to be enough. It is not, but it still arrives earlier.
      const evaluation = this.evaluateRoute(without, withoutRoute);
      const { arrivalMs } = evaluation;
      if (isOnlyLate(evaluation) && arrivalMs < (relaxed?.arrivalMs ?? Infinity)) {
        relaxed = { shape: without, route: withoutRoute, arrivalMs };
      }
    }
    if (relaxed && current.deadline) {
      // The arrival on the new route, up to the next whole minute.
      const instantMs = Math.ceil(relaxed.arrivalMs / 60_000) * 60_000;
      const value = deadlineAt(instantMs, this.departMs, timeZone);
      const deadline = { ...current.deadline, value };
      offer('relax_deadline', relaxed.shape, relaxed.route, { ...current, deadline });
    }
    return options;
  }
}

/**
 * What a user needs or saved says something about them, so a log has one code for all of it: the
 * accessibility they need, the fuel they use.
 */
const forLog = <T extends string>(codes: readonly T[]) => [
  ...new Set(codes.map((code) => (/^(accessibility|fuel_type)/.test(code) ? 'requirement' : code))),
];

/** Reason codes only: no names, refs, coordinates or place IDs, so it can be logged. */
export function traceOf({ pools, plans, constraints }: Solve, objective: Objective) {
  const label = ({ category, letter }: StopCandidate) => `${category}:${letter}`;
  // By estimate alone, because plans that failed on a real route leave the order.
  const estimates = plans.map((plan) => ({ ...plan, verified: null }));
  const order = verificationOrder(estimates, objective, constraints);
  return {
    candidates: pools.map(({ category, kept, surplus, rejected }) => ({
      category: category satisfies StopKind,
      kept: kept.map(({ letter }) => letter),
      beyondLimit: surplus.length,
      rejected: rejected.map(({ candidate, reasons }) => ({
        letter: candidate.letter,
        reasons: forLog(reasons),
      })),
    })),
    plans: eligiblePlans(plans, objective)
      .filter(({ verified }) => verified)
      .map(({ shape, verified, estimate }) => ({
        rank: order.findIndex((plan) => plan.shape === shape) + 1,
        stops: shape.stops.map(({ candidate }) => label(candidate)),
        estimatedViolations: estimate ? forLog(estimate.violations) : ['not_estimated'],
        violations: forLog(verified?.violations ?? []),
      })),
    limits: { verifications: MAX_VERIFICATIONS },
  };
}
