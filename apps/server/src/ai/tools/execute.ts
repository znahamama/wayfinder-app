// Runs validated tool calls on the same NavigationService the AI-free path uses. The model gets
// the minimal candidate fields only; coordinates, place IDs and polylines stay on the server.
import {
  CATEGORIES,
  Category,
  matchesCategory,
  type Candidate,
  type MapsCalls,
  type Origin,
  type PlanTurnResponse,
} from '@wayfinder/shared';
import { AppError, providerFailure } from '../../errors.js';
import { ProviderError } from '../../maps/errors.js';
import type { OfferStore } from '../../refs/offerStore.js';
import {
  NamedStopMissing,
  prepare,
  solveTrip,
  type Budget,
  type SolveDeps,
  type SolveInput,
} from '../../services/solve.js';
import { FAR_AWAY_M, NEARBY_M } from '../../maps/geo.js';
import { LatLngSchema, type Place } from '../../maps/types.js';
import type { UsualDestination } from '../../services/preferences.js';
import {
  isSameName,
  usePreferences,
  usualDestinationFor,
  type SavedPreferences,
} from '../../services/usedPreferences.js';
import type { Constraints, Wish } from '../../solver/types.js';
import { resolveClockDeadline, resolveRelativeDeadline, type Deadline } from '../deadlineCheck.js';
import {
  bestMatches,
  fullDestination,
  isMallByType,
  isNamedDestination,
  isWholeName,
  mergeDuplicates,
  namedOrMall,
  originalPhrase,
  preferLongestName,
  sharedWords,
  standsAlone,
  stopNameWords,
  withoutStopNames,
} from '../grounding.js';
import { MAX_STOPS, missingStopNotes, uncheckedNotes } from '../leftOut.js';
import type { FoundPlace, PlanSteps, Understood } from '../planSteps.js';
import { groundRequest, type GroundedRequest } from '../requestGrounding.js';
import {
  LEAVE_NOW_NOTE,
  NO_HOME_SAVED,
  cannotPlanMessage,
  missingPlaceNotes,
  namedStopLeftOutNote,
  namedStopMessage,
  namelessStopMessage,
  namelessStopNote,
  clarificationQuestion,
  departureNote,
  destinationNotFoundMessage,
  orderReadNote,
  otherPlacesQuestion,
  unusedTimeNote,
  usualDestinationGone,
  visitLimitNote,
  type NamedStopProblem,
} from '../templates.js';
import { categoriesOf, isCategory, kindsOf, type StopKind } from '../stopKind.js';
import { RetryLimit, type TurnState } from '../turnState.js';
import { withinMinutes, type ArgsOf, type Intent, type ToolCall } from './definitions.js';
import { failure, type ToolFailure } from './validate.js';

const MAX_CANDIDATES = 5;

type WithoutTrace<T> = T extends unknown ? Omit<T, 'trace'> : never;
/** A response before the trace is attached. */
export type TurnOutcome = WithoutTrace<PlanTurnResponse>;

export type ToolResult =
  { ok: true; data: Record<string, unknown> } | { ok: true; outcome: TurnOutcome } | ToolFailure;

export interface ToolContext extends SolveDeps {
  state: TurnState;
  offers: OfferStore;
  userId: string;
  sessionId: string;
  origin: Origin;
  /** The destination picked by hand. It settles a tie; the user's words come first. */
  pickedPlaceId?: string;
  /** What the user typed. Compared with, never shown or sent from here. */
  userText: string;
  /**
   * When the user asked: what "in 20 minutes" counts from. After a question it is still the time of
   * the first request. Departure and arrival are judged by the clock instead.
   */
  askedAtMs: number;
  /** For the solver only. The model is told neither about them nor about what they change. */
  preferences: SavedPreferences;
  guard: Budget;
  /** The maps requests of this turn so far. `navigation` adds to them. */
  mapsCalls: MapsCalls;
  /** Only when the browser hears each step. It gets the facts, and gives nothing back. */
  steps?: PlanSteps;
}

/** Provider and routing failures become structured results, so the model can react to them. */
export async function executeTool(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
  try {
    return await run(call, ctx);
  } catch (err) {
    if (err instanceof ProviderError) {
      const { code, message } = providerFailure(err).body.error;
      return failure(code, message, err.retryable);
    }
    if (err instanceof AppError) return failure(err.code, err.message);
    if (err instanceof RetryLimit) {
      return failure('retry_limit', 'This was tried too often in this turn. Do not repeat it.');
    }
    throw err;
  }
}

async function run(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
  switch (call.name) {
    case 'record_intent':
      ctx.state.intent = call.args;
      ctx.steps?.understood(() => understood(call.args, ctx));
      ctx.steps?.destination(() => possibleDestinations(ctx)); // one that the user chose before
      return namelessStop(call.args, ctx) ?? { ok: true, data: { recorded: true } };
    case 'search_places':
      return searchPlaces(ctx);
    case 'solve_constraints':
      return solve(ctx);
    case 'ask_user':
      return { ok: true, outcome: clarification(call.args, ctx) };
    case 'cannot_plan': {
      const { reason } = call.args;
      const message = cannotPlanMessage(reason, ctx.state.evidence);
      return { ok: true, outcome: { kind: 'cannot_plan', reason, message } };
    }
  }
}

/** "Stop at a mall": which one is for the user to say. Nothing is searched or guessed for it. */
function namelessStop(intent: Intent, ctx: ToolContext): ToolResult | null {
  const isAsked = intent.stops.some((stop) => isNameless(stop) && stop.strength === 'must');
  if (!isAsked) return null;
  const [typed] = grounded(intent, ctx).asked.nameless;
  const message = namelessStopMessage(typed);
  return { ok: true, outcome: { kind: 'cannot_plan', reason: 'needs_more_info', message } };
}

const isNameless = (stop: Intent['stops'][number]) =>
  stop.category === 'other' && stopName(stop) === undefined;

/** The same reading that accepted the record. */
function grounded(
  intent: Intent,
  { userText, askedAtMs, timeZone }: Pick<ToolContext, 'userText' | 'askedAtMs' | 'timeZone'>,
): GroundedRequest {
  const grounding = groundRequest(intent, userText, askedAtMs, timeZone);
  if (!grounding.ok) throw new Error('record_intent was not validated');
  return grounding.request;
}

/** What was recorded, in the user's own words. */
function understood(intent: Intent, ctx: ToolContext): Understood {
  const { userText, askedAtMs, timeZone } = ctx;
  const request = grounded(intent, ctx);
  const { instantMs = null } = readDeadline(intent, request, askedAtMs, timeZone) ?? {};
  const kinds = kindsOf(intent.stops);
  return {
    destination: originalPhrase(intent.destination_query, userText) ?? null,
    stops: intent.stops.flatMap((stop, i) => {
      if (isNameless(stop)) return []; // nothing is looked for
      const { category } = stop;
      const typed = stopName(stop) && typedNameOf(kinds[i], intent, userText);
      return { ...(category !== 'other' && { category }), typed };
    }),
    arriveByIso: instantMs === null ? null : new Date(instantMs).toISOString(),
    timeZone,
  };
}

/** The settled destination, or all that the user would have to choose between. */
function possibleDestinations({
  state,
  refs,
  sessionId,
  userText,
}: ToolContext): readonly FoundPlace[] {
  const { destination, bestDestinations, intent, usualDestination: usual } = state;
  return (destination ? [destination] : bestDestinations).map((ref) => {
    const { placeId, name, location } = refs.resolvePlace(ref, sessionId);
    if (ref !== usual?.ref) return { placeId, name, location };
    const typed = intent && originalPhrase(intent.destination_query, userText);
    return { placeId, name: typed ?? usual.name, location };
  });
}

/**
 * Searches for the destination that was recorded and nothing else. When places are found but none
 * has every word of its name, the turn ends here: the model never gets to choose one of them.
 */
async function searchPlaces(ctx: ToolContext): Promise<ToolResult> {
  const { state } = ctx;
  const { intent } = state;
  if (!intent) return failure('intent_required', 'A successful record_intent must come first.');
  const typed = originalPhrase(intent.destination_query, ctx.userText);
  const stopCategories = categoriesOf(intent.stops);
  const { destination_query: query } = intent;
  // The names of the stops say nothing about where the trip ends.
  const stopNames = intent.stops.flatMap(({ place_query }) => place_query ?? []);
  const goalText = withoutStopNames(ctx.userText, stopNames, query);
  const fullName = fullDestination(query, ctx.userText, stopCategories);
  const usual = usualDestinationIn(intent, ctx);
  if (usual && !ctx.preferences.without.includes('usual_destination')) {
    return useUsualDestination(usual, typed ?? query, ctx);
  }
  // Shops with "home" in their name are not what "take me home" asks for.
  if (!usual && isSameName(fullName, 'home') && standsAlone(fullName, ctx.userText)) {
    const reason = 'no_verified_place';
    return { ok: true, outcome: { kind: 'cannot_plan', reason, message: NO_HOME_SAVED } };
  }
  const nameAndAfter = fullDestination(query, ctx.userText, stopCategories, 'after');
  // "Locate Avalon Mall": where the phrase is the whole name, a word before it is not part of it.
  const hasEveryWord = (place: Place) =>
    isNamedDestination(fullName, place) ||
    (isWholeName(query, place) && isNamedDestination(nameAndAfter, place));
  // "Village Mall" is called Village Shopping Centre: its type stands for the word "mall".
  const isNamed = (place: Place) => hasEveryWord(place) || isMallByType(fullName, place);
  const { candidates: found } = await ctx.navigation.searchPlaces(
    { query, near: ctx.origin, maxResults: MAX_CANDIDATES },
    ctx.sessionId,
    // The user's own words, not the model's copy of them: they may be stored as a label.
    // A place without them is not what they name, and never carries them.
    { userText: typed, isNamed, guard: ctx.guard },
  );
  const factsOf = ({ ref }: Candidate) => ctx.refs.resolvePlace(ref, ctx.sessionId);
  const chosen = state.chosen.destination;
  const chosenId = chosen && ctx.refs.resolvePlace(chosen, ctx.sessionId).placeId;
  // A location out of range says nothing about the distance.
  const isFarAway = (candidate: Candidate) =>
    LatLngSchema.safeParse(factsOf(candidate).location).success &&
    (candidate.distanceFromOriginM ?? 0) > FAR_AWAY_M &&
    ![ctx.pickedPlaceId, chosenId].includes(factsOf(candidate).placeId);
  const hasNearby = found.some((candidate) => isNearby(candidate) && isNamed(factsOf(candidate)));
  const candidates = hasNearby ? found.filter((candidate) => !isFarAway(candidate)) : found;
  // Every word always wins over the type.
  const named = namedOrMall(
    candidates.map((candidate) => ({ candidate, ...factsOf(candidate) })),
    hasEveryWord,
    fullName,
  ).map(({ candidate }) => candidate);
  // With no place of that name, there is nothing better than what the user picked.
  const best = named.length > 0 ? bestMatches(candidates, goalText, stopCategories) : candidates;
  const picked = best
    .filter((candidate) => factsOf(candidate).placeId === ctx.pickedPlaceId)
    .slice(0, 1);
  // What the user picked, by hand or from an offer, is not questioned again.
  const settled = picked.length > 0 || state.chosen.destination !== undefined;
  if (candidates.length > 0 && named.length === 0 && !settled) {
    return { ok: true, outcome: notNamed(candidates, originalPhrase(fullName, ctx.userText), ctx) };
  }
  const tied = bestMatches(settled ? candidates : named, goalText, stopCategories);
  const places = mergeDuplicates(tied, factsOf);
  const eligible = picked.length > 0 ? picked : preferLongestName(places, goalText);
  // A place that is too far away has the typed name, or more of the user's words than the only one
  // that is left. That one is a guess then: "the mall" is no parking lot, but Google returned it. The
  // destination counts by itself too: "from Water Street" says nothing for Water Street Parking.
  const isExact = (candidate: Candidate) =>
    [query, fullName].some((name) => isWholeName(name, factsOf(candidate)));
  const fitsBetter = (one: Candidate, other: Candidate) =>
    isNamed(factsOf(one)) &&
    [goalText, fullName].some(
      (text) => sharedWords(one, text, stopCategories) > sharedWords(other, text, stopCategories),
    );
  const [only, ...more] = eligible;
  const isGuess =
    only !== undefined &&
    more.length === 0 &&
    !isExact(only) &&
    found.some(
      (place) => !candidates.includes(place) && (isExact(place) || fitsBetter(place, only)),
    );
  if (!settled && isGuess) {
    return { ok: true, outcome: notNamed(eligible, originalPhrase(fullName, ctx.userText), ctx) };
  }
  state.setDestinations(candidates, eligible);
  state.mergedDuplicates = tied.length - places.length;
  ctx.steps?.destination(() => possibleDestinations(ctx));
  const shown = candidates.map((candidate) => ({
    ...forModel(candidate, ctx),
    eligible: state.bestDestinations.includes(candidate.ref),
  }));
  return { ok: true, data: { candidates: shown } };
}

/** Only when the word stands by itself: "home depot" is not "home", whatever the model recorded. */
const usualDestinationIn = (
  { destination_query: query, stops }: Intent,
  { preferences, userText }: ToolContext,
) => {
  const named = fullDestination(query, userText, categoriesOf(stops));
  const usual = usualDestinationFor(preferences.destinations ?? [], named);
  return usual && standsAlone(named, userText) ? usual : undefined;
};

/**
 * The place that the user saved under the word they typed, instead of a search. The model gets a
 * ref and that same word: neither the name of the place nor that anything was saved.
 */
async function useUsualDestination(
  { name, placeId }: UsualDestination,
  typed: string,
  ctx: ToolContext,
): Promise<ToolResult> {
  const { navigation, state, sessionId, guard } = ctx;
  const place = await navigation.placeById(placeId, guard);
  if (!place) {
    const message = usualDestinationGone(name);
    return { ok: true, outcome: { kind: 'cannot_plan', reason: 'no_verified_place', message } };
  }
  const found = navigation.issueCandidate(place, sessionId, { userText: typed });
  state.setDestinations([found], [found]);
  state.mergedDuplicates = 0;
  state.usualDestination = { ref: found.ref, name };
  ctx.steps?.destination(() => possibleDestinations(ctx));
  const shown = { ref: found.ref, name: typed, shortAddress: null, primaryCategory: null };
  return { ok: true, data: { candidates: [{ ...shown, openNow: null, eligible: true }] } };
}

const isNearby = ({ distanceFromOriginM }: Candidate) =>
  distanceFromOriginM !== undefined && distanceFromOriginM <= NEARBY_M;

/**
 * The places that were found instead of the one the user named: theirs to choose from. A single one
 * is offered only when it is near, as a wrong letter would explain it.
 */
function notNamed(
  candidates: readonly Candidate[],
  typed: string | undefined,
  { refs, state, offers, sessionId, userText, askedAtMs }: ToolContext,
): TurnOutcome {
  const options = mergeDuplicates(candidates, ({ ref }) => refs.resolvePlace(ref, sessionId));
  state.mergedDuplicates = candidates.length - options.length;
  if (options.length === 1 && !options.every(isNearby)) {
    const message = destinationNotFoundMessage(typed);
    return { kind: 'cannot_plan', reason: 'no_verified_place', message };
  }
  const offered = options.map(({ ref }) => ref);
  return {
    kind: 'clarification',
    offerId: offers.create(offered, userText, sessionId, askedAtMs),
    slot: 'destination',
    question: otherPlacesQuestion(typed, options.length === 1 ? 'one' : 'several'),
    options,
  };
}

type SolverRequest =
  | { ok: true; key: string; input: SolveInput }
  /** Refused before any provider call. */
  | { ok: false; refusal: ToolResult };

/** Everything the solver needs was recorded and checked before. The model adds nothing here. */
function solverRequest(intent: Intent, destination: string, ctx: ToolContext): SolverRequest {
  const request = grounded(intent, ctx);
  const { constraints, ...used } = usePreferences(
    toConstraints(intent, request, ctx.askedAtMs, ctx.timeZone),
    ctx.preferences,
    request.speaksOf,
    ctx.preferences.without.includes('usual_destination') &&
      usualDestinationIn(intent, ctx) !== undefined,
  );
  const { usualDestination: usual } = ctx.state;
  if (usual && usual.ref === destination) constraints.usualDestination = usual.name;
  const { stops } = constraints;
  // The place, not its ref: a second search gives the same place another ref.
  const { placeId, primaryType } = ctx.refs.resolvePlace(destination, ctx.sessionId);
  const { leftOut, departures, day, asked } = request;
  // "Take me to Boston Pizza for dinner": the destination is the restaurant.
  const missingKinds = leftOut.stops.filter(
    (category) => !matchesCategory(category, { types: null, primaryType }),
  );
  const refused = (category: StopKind, problem: NamedStopProblem): SolverRequest => ({
    ok: false,
    refusal: namedStopRefused(category, intent, ctx, problem),
  });
  // One search serves all stops of a kind, so a name could end up at the wrong one of them.
  const unclear = stops.find(
    ({ category, query }) =>
      query && stops.filter((other) => other.category === category).length > 1,
  );
  if (unclear) return refused(unclear.category, 'several');
  const typed = (category: StopKind) => typedNameOf(category, intent, ctx.userText);
  const input: SolveInput = {
    userId: ctx.userId,
    sessionId: ctx.sessionId,
    origin: ctx.origin,
    destinationRef: destination,
    constraints: {
      ...constraints,
      stops: stops.map((stop) => {
        if (!stop.query) return stop;
        const { category, query } = stop;
        // A stop without a kind has nothing but its name, so a record that cut it short gets its other
        // words back, as for a destination: "Best" would find Best Western.
        const whole = isCategory(category) ? query : fullDestination(query, ctx.userText, []);
        return { ...stop, query: whole, typed: typed(category) };
      }),
    },
    notes: [
      ...departures.map(departureNote),
      ...request.unused.map(unusedTimeNote),
      // The note about a time of leaving says the same.
      ...(intent.arrival_deadline_local && day === 'tomorrow' && departures.length === 0
        ? [LEAVE_NOW_NOTE]
        : []),
      ...request.visitLimits.map(visitLimitNote),
      ...uncheckedNotes(leftOut.wishes),
      ...used.notes,
      ...(asked.route?.isUnclear ? [orderReadNote(orderOf(intent, ctx.userText))] : []),
    ],
    canRemember: used.canRemember,
    notFound: (category) => namedStopLeftOutNote(category, typed(category)),
    missing: [
      // A place that was named comes first: it is what the user can check at once.
      ...missingPlaceNotes(asked.missing, intent.stops.length, MAX_STOPS),
      ...(intent.stops.some(isNameless) ? [namelessStopNote(asked.nameless[0])] : []),
      ...missingStopNotes(missingKinds, intent.stops.length),
    ],
    objective: intent.objective,
    budget: ctx.guard,
    operations: ctx.state,
    mapsCalls: ctx.mapsCalls,
  };
  return { ok: true, key: JSON.stringify([placeId, intent]), input };
}

async function solve(ctx: ToolContext): Promise<ToolResult> {
  const { intent, destination } = ctx.state;
  if (!intent || !destination) throw new Error('solve_constraints was not validated');
  const request = solverRequest(intent, destination, ctx);
  if (!request.ok) return request.refusal;
  ctx.state.beginSolve(request.key);
  const progress = ctx.steps?.progress(ctx.guard.signal);
  const answer = await solveTrip(ctx, { ...request.input, progress }).catch((err: unknown) => {
    if (err instanceof NamedStopMissing) return err;
    throw err;
  });
  if (answer instanceof NamedStopMissing) {
    return namedStopRefused(answer.category, intent, ctx, 'not_found');
  }
  return { ok: true, outcome: answer };
}

/**
 * Starts the solver's provider calls while the model decides, once it is settled what the solver
 * would plan. Only the solver uses the results, and only it reports a failure: the same call is then
 * its own first attempt.
 */
export function prepareAhead(ctx: ToolContext): void {
  const { state } = ctx;
  const { intent, destination } = state;
  let settled: Extract<SolverRequest, { ok: true }> | undefined;
  try {
    const request = intent && destination ? solverRequest(intent, destination, ctx) : undefined;
    if (request?.ok) settled = request;
  } catch {
    // For example a ref that has just expired. The solver meets it too, and answers for it.
  }
  const early = state.settle(settled?.key, ctx.guard);
  if (!settled || !early) return;
  const { budget } = early;
  const progress = ctx.steps?.progress(budget.signal);
  prepare(ctx, { ...settled.input, operations: early, budget, progress }).catch(() => undefined);
}

/** The name of the stop of this kind, as the user typed it. */
function typedNameOf(
  kind: StopKind | undefined,
  { stops }: Intent,
  userText: string,
): string | undefined {
  const kinds = kindsOf(stops);
  const query = stops.find((s, i) => kinds[i] === kind && s.place_query)?.place_query;
  if (!query || !kind) return undefined;
  const whole = isCategory(kind) ? query : fullDestination(query, userText, []);
  return originalPhrase(whole, userText);
}

/** The places of the record in the order of travel, in the user's words where there are any. */
function orderOf(intent: Intent, userText: string): string[] {
  const { stops, destination_query: destination } = intent;
  return [
    ...kindsOf(stops).map(
      (kind) =>
        typedNameOf(kind, intent, userText) ??
        (isCategory(kind) ? CATEGORIES[kind].label.toLowerCase() : 'a place'),
    ),
    originalPhrase(destination, userText) ?? 'your destination',
  ];
}

/** Asks about the very stop, instead of going to another place of its kind. */
function namedStopRefused(
  category: StopKind,
  intent: Intent,
  { userText }: ToolContext,
  problem: NamedStopProblem,
): ToolResult {
  const message = namedStopMessage(category, typedNameOf(category, intent, userText), problem);
  const reason = problem === 'not_found' ? 'no_verified_place' : 'unsupported_request';
  return { ok: true, outcome: { kind: 'cannot_plan', reason, message } };
}

/** The name the user gave for a stop, as recorded. A kind alone, such as "gas station", is none. */
const stopName = ({ category, place_query }: Intent['stops'][number]): string | undefined =>
  place_query && stopNameWords(place_query, category).length > 0 ? place_query : undefined;

function readDeadline(
  { arrival_deadline_local: clock, arrival_within: within }: Intent,
  { day }: Pick<GroundedRequest, 'day'>,
  askedAtMs: number,
  timeZone: string,
): Deadline | null {
  return clock
    ? resolveClockDeadline(clock, askedAtMs, timeZone, day)
    : within && resolveRelativeDeadline(withinMinutes(within), askedAtMs, timeZone, day);
}

export function toConstraints(
  intent: Intent,
  request: GroundedRequest,
  askedAtMs: number,
  timeZone: string,
): Constraints {
  const { mentioned, unstated, leftOut } = request;
  const wish = <T>(
    value: T | null,
    strength: Wish<T>['strength'],
    notInRequest = false,
  ): Wish<T> | null =>
    value === null ? null : { value, strength, ...(notInRequest && { notInRequest }) };
  const deadline = readDeadline(intent, request, askedAtMs, timeZone);
  // The array is the order of travel. Which stop was named last comes from the text.
  const kinds = kindsOf(intent.stops);
  const ranks = kinds.map((kind) => mentioned.indexOf(kind));
  return {
    stops: intent.stops.flatMap((stop, i) => {
      const { strength, dwell_minutes } = stop;
      const category = kinds[i];
      const query = stopName(stop);
      // Only an optional one gets here without its name. The plan says that it is not in it.
      if (!category || isNameless(stop)) return [];
      return {
        category,
        strength,
        ...(unstated.stops[i] && { notInRequest: true as const }),
        dwellMinutes: dwell_minutes ?? null,
        mention: ranks.includes(-1) ? i : (ranks[i] ?? i),
        ...(query && { query }),
      };
    }),
    orderFixed: intent.order_fixed || request.isOrderStated,
    deadline: wish(deadline, intent.deadline_strength),
    accessibility: wish(
      intent.accessibility.need,
      intent.accessibility.strength,
      unstated.accessibility,
    ),
    fuelType: wish(intent.fuel_type.type, intent.fuel_type.strength, unstated.fuelType),
    maxDetourMinutes: wish(intent.max_detour_minutes.value, intent.max_detour_minutes.strength),
    // Read by code. The model has no field for it.
    avoidTolls: leftOut.avoidsTolls ? { value: true, strength: 'prefer' } : null,
    unsupported: intent.unsupported,
  };
}

/** The options were validated: exactly the eligible destinations of this turn. */
function clarification(
  { option_refs }: ArgsOf<'ask_user'>,
  { state, offers, sessionId, userText, askedAtMs }: ToolContext,
): TurnOutcome {
  return {
    kind: 'clarification',
    offerId: offers.create(option_refs, userText, sessionId, askedAtMs),
    slot: 'destination',
    question: clarificationQuestion(),
    options: option_refs.flatMap((ref) => state.destinations.get(ref) ?? []),
  };
}

/** The only facts about a place that the model ever sees. */
export function forModel(
  candidate: Pick<Candidate, 'ref'>,
  ctx: Pick<ToolContext, 'refs' | 'sessionId'>,
) {
  const place = ctx.refs.resolvePlace(candidate.ref, ctx.sessionId);
  return {
    ref: candidate.ref,
    name: place.name,
    shortAddress: place.shortAddress ?? null,
    // Our own enum only: the provider's type strings are untrusted text too.
    primaryCategory:
      Category.options.find((c) =>
        matchesCategory(c, { types: null, primaryType: place.primaryType }),
      ) ?? null,
    openNow: place.openNow,
  };
}
