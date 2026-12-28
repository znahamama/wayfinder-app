// One more stop for a trip under way. The model, when there is one, only says which kind of stop and
// where it goes (ai/tripChange.ts). Everything else is code: the places along the current route, one
// real route for each from where the user is, the visit times, the opening hours and the deadline.
// The answer is a proposal: the trip changes only when the user confirms it, on a route computed
// again at that moment, and only if the trip is still the one the proposal was made for. When that
// route is clearly worse than the card, nothing is saved: the user gets a new card to decide on.
import { z } from 'zod';
import {
  CATEGORIES,
  Category,
  formatArrival,
  type ProposalRef,
  type TripChange,
  type TripChangeRequest,
  type TripChangeResponse,
} from '@wayfinder/shared';
import type { Logger } from 'pino';
import type { ModelAdapter, ModelTurn } from '../ai/model/types.js';
import { nameFits, phraseTokens } from '../ai/grounding.js';
import { visitOf } from '../ai/stopDuration.js';
import { fallbackMessage } from '../ai/templates.js';
import { readTimes } from '../ai/timeExpressions.js';
import { estimateCostUsd, type ModelPrices } from '../ai/trace.js';
import {
  CHANGE_PROMPT_VERSION,
  asksToRemove,
  readTripChange,
  type ChangeReading,
  type StopWish,
} from '../ai/tripChange.js';
import { speaksAgainst } from '../ai/unstated.js';
import type { Clock } from '../clock.js';
import type { Db, Tx } from '../db.js';
import { AppError } from '../errors.js';
import type { Stop } from '../generated/prisma/client.js';
import { ProviderError, ProviderUnavailable } from '../maps/errors.js';
import { exactHaversineMeters } from '../maps/geo.js';
import { neverOpenDuring, openDuring } from '../maps/hours.js';
import type { LatLng, Place, Route } from '../maps/types.js';
import type { LiveRoute, LiveTrip, LiveTripStore } from '../refs/liveTripStore.js';
import type { PlaceNameCache } from '../refs/placeNameCache.js';
import { clearlyWorse, type Worse } from './changeCheck.js';
import { wayOf } from './closureDetour.js';
import { conflictsWith } from './closureGeometry.js';
import type { Outcome } from './idempotency.js';
import type { NavigationService } from './navigation.js';
import { cardDeadline, etaOf } from './navigationEta.js';
import type { PlaceNames } from './placeNames.js';
import { problem } from './proposals.js';
import { opensAgain } from './openingText.js';
import { fewestOf, quoted } from './preferenceReason.js';
import { sorted, type PreferenceReader } from './preferences.js';
import type { RetentionService } from './retention.js';
import {
  WITH_STOPS,
  assertActive,
  timingOf,
  type TripNavigationService,
  type TripWithStops,
} from './tripNavigation.js';
import {
  NotPending,
  confirmDecision,
  findTrip,
  hasMovedOn,
  located,
  storeProposal,
  tripChanged,
  type NotSaved,
  type Confirmation,
  type Standing,
  type TripDecisionDeps,
} from './tripDecision.js';
import { tripNotFound, type Owner } from './trips.js';
import { checksForStop, savedWish, type StopCheck } from './usedPreferences.js';

/** For the model, the search and the routes together. */
export const CHANGE_LIMIT_MS = 10_000;
const MAX_STOPS_AHEAD = 3;
const MAX_PLACES = 3;
/** A visit may begin this much later than the current route says, because of the way to the place. */
const WINDOW_SLACK_MS = 30 * 60_000;

/** "gas station, coffee, … or ATM": the labels as they stand inside a sentence. */
const KINDS = Category.options
  .map((category) =>
    CATEGORIES[category].label.replace(/^\p{Lu}(?=\p{Ll})/u, (a) => a.toLowerCase()),
  )
  .join(', ')
  .replace(/, ([^,]+)$/, ' or $1');
const ONLY_ONE_STOP = `Only one stop can be added to a trip under way. Name one kind of stop, and where it goes: next, last, or before or after another stop. You can add: ${KINDS}.`;
const NOT_REMOVED =
  'A stop cannot be removed from a trip under way. To leave it out, cancel this trip and plan a new one.';
const otherKind = (name: string | undefined) =>
  `I can't add ${name === undefined ? 'this' : `"${name}"`}: it is not a kind of stop that I can look for. You can add: ${KINDS}.`;
const FIRST_PLAN =
  'Requirements of your first plan, such as accessibility, are not stored with the trip. They were not checked for this stop.';
/** When a saved accessibility need was checked. */
const FIRST_PLAN_OTHERS =
  'Other requirements of your first plan are not stored with the trip. They were not checked for this stop.';
const notChecked = (hasOtherStops: boolean) => [
  FIRST_PLAN,
  `The opening hours of ${hasOtherStops ? 'your other stops and the destination' : 'the destination'} were not checked again.`,
];
/** The stop is not refused for it. A way round is looked for once the stop is added. */
const THROUGH_CLOSURE = 'This route goes through the simulated closure.';
const TIMES_UNUSED =
  'Times in your sentence were not used. Visits take the usual time, and only the deadline of the trip counts.';

/** What is stored. As for a new trip: no names, addresses, coordinates or durations of Google. */
const ChangePayload = z.strictObject({
  change: z.literal('add_stop'),
  /** The place in the order that the new stop takes. */
  seq: z.number().int().nonnegative(),
  /** The stop the user was driving to. */
  nextStopSeq: z.number().int().nonnegative(),
  category: Category,
  providerPlaceId: z.string().min(1),
  dwellMin: z.number().int().nonnegative(),
});
type ChangePayload = z.infer<typeof ChangePayload>;

export interface TripChangeDeps {
  db: Db;
  live: LiveTripStore;
  model: ModelAdapter;
  aiEnabled: boolean;
  prices: ModelPrices;
  places: Pick<NavigationService, 'findAlongPath'>;
  routes: Pick<TripNavigationService, 'findRoute'>;
  names: PlaceNameCache;
  placeNames: Pick<PlaceNames, 'lookUp'>;
  clock: Clock;
  logger: Logger;
  retention: Pick<RetentionService, 'abandonOverdue' | 'isOverdue'>;
  preferences: PreferenceReader;
  /** Shortened in tests only. */
  limitMs?: number;
}

/** A place with its route, and what the trip looks like over it. */
interface Option {
  place: Place;
  route: Route;
}

type Card = NonNullable<LiveTrip['card']>;
type Judged = Option & ReturnType<TripChangeService['judge']>;

export class TripChangeService {
  private readonly decisions: TripDecisionDeps;

  constructor(private readonly deps: TripChangeDeps) {
    this.decisions = { ...deps, limitMs: deps.limitMs ?? CHANGE_LIMIT_MS };
  }

  // ---- the proposal ----

  async propose(
    owner: Owner,
    id: string,
    request: TripChangeRequest,
    gone?: AbortSignal,
  ): Promise<TripChangeResponse> {
    await this.deps.retention.abandonOverdue(owner.userId);
    const trip = await findTrip(this.deps.db, owner.userId, id);
    assertDriving(trip);
    located(this.deps.live, owner, trip); // before the model is asked for nothing
    const ahead = trip.stops.filter((s) => s.seq >= trip.nextStopSeq && s.kind === 'stop');
    if (ahead.length >= MAX_STOPS_AHEAD) {
      const message = `${ahead.length} stops are still ahead, and there is no room for one more. Try again after the next stop.`;
      return { kind: 'cannot_change', message };
    }
    const budget = startBudget(this.deps.limitMs ?? CHANGE_LIMIT_MS, gone);
    try {
      let wish: StopWish;
      let notes = notChecked(ahead.length > 0);
      if ('text' in request) {
        const reading = await this.read(request.text, budget);
        if (reading.kind === 'failed') {
          const { reason } = reading;
          return { kind: 'fallback', reason, message: FALLBACK[reason] ?? fallbackMessage(reason) };
        }
        if (reading.kind === 'unsupported') {
          const message = asksToRemove(request.text) ? NOT_REMOVED : ONLY_ONE_STOP;
          return { kind: 'cannot_change', message };
        }
        if (reading.kind === 'other_kind') {
          return { kind: 'cannot_change', message: otherKind(reading.name) };
        }
        wish = reading.wish;
        if (namesATime(request.text)) notes = [...notes, TIMES_UNUSED];
      } else {
        wish = { category: request.category, placement: request.position };
      }
      // The names first: they can take a moment too.
      const named =
        'anchorName' in wish
          ? await budget.within(this.stopNamed(owner, trip, wish.anchorName, wish.placement))
          : null;
      if (named && 'message' in named) return { kind: 'cannot_change', message: named.message };
      // Read again: a new route may have come in while the model was thinking.
      const latest = await findTrip(this.deps.db, owner.userId, id);
      if (hasMovedOn(this.deps, latest, trip.revision, trip.nextStopSeq)) throw tripChanged();
      const seq = named ? named.seq : seqOf(latest, wish);
      if (seq === null) {
        const kind = 'anchor' in wish ? CATEGORIES[wish.anchor].label : '';
        const message = `No stop of the kind "${kind}" is still ahead on this trip.`;
        return { kind: 'cannot_change', message };
      }
      const own = await budget.within(this.preferencesFor(owner, request, wish));
      const all = [
        ...own.notes,
        ...notes.map((note) =>
          note === FIRST_PLAN && own.checks.some(({ key }) => key === 'accessibility_need')
            ? FIRST_PLAN_OTHERS
            : note,
        ),
      ];
      return await budget.within(this.build(owner, latest, wish, seq, all, own.checks, budget));
    } catch (err) {
      if (err instanceof BudgetOver) throw new ProviderUnavailable('timeout');
      throw err;
    } finally {
      budget.stop();
    }
  }

  /** What the user saved, as it is now. The model has done its part and is told nothing of it. */
  private async preferencesFor({ userId }: Owner, request: TripChangeRequest, wish: StopWish) {
    const { category, name } = wish;
    const { saved } = sorted(await this.deps.preferences.load(userId));
    const reading = readTimes('text' in request ? request.text : '');
    const names = [name, 'anchorName' in wish ? wish.anchorName : undefined].flatMap((typed) =>
      typed ? phraseTokens(typed, reading) : [],
    );
    const against = speaksAgainst(reading, names, savedWish(saved, 'fuel_type')?.value ?? null);
    return checksForStop(category, { saved, without: request.withoutPreferences ?? [] }, against);
  }

  /**
   * Where the new stop goes, next to the stop of this trip with the name. Only stops that are still
   * ahead count, and only one may fit, unless one of them has exactly this name. A stop whose name
   * cannot be loaded could fit too, so then nothing is chosen. The names of Google are compared here
   * and never quoted.
   */
  private async stopNamed(
    owner: Owner,
    trip: TripWithStops,
    typed: string,
    placement: 'after' | 'before',
  ): Promise<{ seq: number } | { message: string }> {
    const ahead = trip.stops.filter(({ seq }) => seq >= trip.nextStopSeq);
    const names = await this.deps.placeNames.lookUp(
      ahead.map(({ providerPlaceId }) => providerPlaceId),
      owner.sessionId,
    );
    const fits = ahead.map((stop, i) => ({
      stop,
      fit: nameFits(typed, stop.category, names[i] ?? null, stop.userLabel),
    }));
    const whole = fits.filter(({ fit }) => fit === 'whole');
    const [found, another] = whole.length > 0 ? whole : fits.filter(({ fit }) => fit !== null);
    if (another) {
      const count = whole.length || fits.filter(({ fit }) => fit !== null).length;
      return {
        message: `"${typed}" fits ${count} stops that are still ahead on this trip. Use the full name, or say next or last.`,
      };
    }
    if (!found) {
      return {
        message: names.includes(null)
          ? `${namesMissing(typed)} Name its kind instead, such as "after the gas station".`
          : `No stop with the name "${typed}" is still ahead on this trip. Still ahead: ${ahead.map(({ userLabel }) => userLabel).join(', ')}.`,
      };
    }
    if (ahead.some((stop, i) => names[i] === null && stop !== found.stop)) {
      return { message: `${namesMissing(typed)} Say next or last, or try again in a moment.` };
    }
    const { seq, kind } = found.stop;
    if (placement === 'before') return { seq };
    return kind === 'stop'
      ? { seq: seq + 1 }
      : { message: `"${typed}" is your destination, and a stop can only go before it.` };
  }

  private async read(text: string, budget: Budget): Promise<ChangeReading> {
    const { model, aiEnabled, logger, prices } = this.deps;
    if (!aiEnabled) return { kind: 'failed', reason: 'ai_disabled' };
    const turns: ModelTurn[] = [];
    // The race matters: a provider that ignores the cancellation must not delay the answer.
    const reading = await budget
      .within(readTripChange(model, text, budget.signal, (turn) => turns.push(turn)))
      .catch((err: unknown): ChangeReading => {
        if (err instanceof BudgetOver) return { kind: 'failed', reason: 'ai_timeout' };
        throw err;
      });
    const cost = turns.reduce((sum, { usage }) => sum + estimateCostUsd(usage, prices), 0);
    logger.info(
      {
        promptVersion: CHANGE_PROMPT_VERSION,
        model: model.model,
        modelLatenciesMs: turns.map(({ latencyMs }) => latencyMs),
        estimatedCostUsd: cost,
        outcome: reading.kind,
        reason: 'reason' in reading ? reading.reason : undefined,
      },
      'trip change read',
    );
    return reading;
  }

  private async build(
    owner: Owner,
    trip: TripWithStops,
    { category, name }: Pick<StopWish, 'category' | 'name'>,
    seq: number,
    notes: readonly string[],
    checks: readonly StopCheck[],
    budget: Budget,
  ): Promise<TripChangeResponse> {
    const { live, clock, places, logger, names } = this.deps;
    const { entry, route: current } = located(this.deps.live, owner, trip);
    const { label } = CATEGORIES[category];
    const plainKind = name === undefined ? `of the kind "${label}"` : `with the name "${name}"`;
    const everyPlace = await places.findAlongPath(
      category,
      current.route.encodedPolyline,
      budget.signal,
      name,
    );
    if (name !== undefined && everyPlace.length === 0) {
      const message = `I could not verify "${name}" along your route (${label}). Check its name or road, or ask for this kind of stop without a name.`;
      return { kind: 'cannot_change', message };
    }
    // Before the limit of three, so that the fourth can be the one that fits.
    const { found, ruledOut, blockedBy } = withRequired(everyPlace, trip, checks);
    if (blockedBy && found.length === 0) {
      return {
        kind: 'cannot_change',
        message: noneFits(ruledOut, plainKind, blockedBy),
        blockedBy: blockedBy.map(({ key }) => key),
      };
    }
    const blocked = blockedBy && { blockedBy: blockedBy.map(({ key }) => key) };
    const kind = blockedBy ? `${plainKind} that fits your saved preferences` : plainKind;
    const minutes = visitOf(category, null).minutes;
    const { near, closed, soon, afterMs } = pickPlaces(found, {
      ...{ trip, entry, current, seq, minutes },
      now: clock(),
    });
    if (near.length === 0) {
      const [nearest] = closed;
      const message = nearest
        ? `${foundButClosed(closed.length, kind, soon)} ${opensAgain(closed.length === 1 ? 'it' : 'the nearest one', nearest.openingHours, afterMs, trip.timezone)}`
        : found.length > 0
          ? `Every place ${kind} that was found along your route is on your trip already.`
          : `No place ${kind} was found along your route.`;
      return { kind: 'cannot_change', message, ...blocked };
    }

    const newStop = { category, dwellMin: minutes };
    const { position, heading } = entry;
    const stillKnown = () => live.get(trip.id, owner.sessionId) !== undefined;
    if (!stillKnown()) throw tripNotFound(); // deleted meanwhile: the position goes nowhere
    const tried = await Promise.all(
      near.map(async (place): Promise<Option | ProviderError | null> => {
        const longer = withStop(trip, seq, { ...newStop, providerPlaceId: place.placeId });
        try {
          const route = await this.deps.routes.findRoute(
            longer,
            trip.nextStopSeq,
            position,
            heading,
            stillKnown,
            budget.signal,
          );
          return { place, route };
        } catch (err) {
          if (err instanceof ProviderError) return err;
          if (err instanceof AppError && err.code === 'no_route') return null;
          throw err;
        }
      }),
    );
    const now = clock();
    const failed = tried.find((result) => result instanceof ProviderError);
    const routed = tried.filter(
      (result): result is Option => result !== null && !(result instanceof ProviderError),
    );
    const judged = routed
      .map((option) => ({ ...option, ...this.judge(trip, option, seq, newStop, now) }))
      .sort((a, b) => a.route.durationSeconds - b.route.durationSeconds);
    const open = judged.filter(({ hours }) => hours === 'open' || hours === 'unknown');
    logger.info(
      { found: found.length, routes: near.length, routed: routed.length, open: open.length },
      'trip change compared',
    );
    // The visit takes the same time everywhere, so the shortest drive arrives first. When that one
    // misses the deadline, every other one does.
    const best = preferredOf(open, checks);
    const missed =
      best?.deadline?.status === 'late' || best?.deadline?.status === 'deadline_passed';
    // An outage is never shown as "nothing fits".
    if (failed && (!best || missed)) throw failed;
    if (!best) {
      const [quickest] = judged;
      const message = quickest
        ? `${nearestClosed(judged, kind)} ${opensAgain(judged.length === 1 ? 'it' : 'the nearest one', quickest.place.openingHours, quickest.stopArrivalMs, trip.timezone)}`
        : `No driving route leads over a place ${kind} here.`;
      return { kind: 'cannot_change', message, ...blocked };
    }

    const { place } = best;
    const compared = (display: string) =>
      open.length === 1
        ? `The one place that was compared does not keep your deadline of ${display}.`
        : `None of the ${open.length} places that were compared keeps your deadline of ${display}. This one is the least late.`;
    const allNotes = [
      ...(this.meetsClosure(owner, trip, best.route) ? [THROUGH_CLOSURE] : []),
      ...checks.map((check) => check.note(place)),
      ...notes,
    ];
    const stop = { category, seq, minutes, notes: allNotes, compared };
    const change = cardOf(trip, current, best, stop, now);
    const payload: ChangePayload = {
      change: 'add_stop',
      seq,
      nextStopSeq: trip.nextStopSeq,
      category,
      providerPlaceId: place.placeId,
      dwellMin: minutes,
    };
    const proposal = await this.store(owner, trip, { payload, place, change, now }, () =>
      budget.assertActive(),
    );
    names.set(place.placeId, place, owner.sessionId);
    return { kind: 'proposal', proposal, change };
  }

  /** Whether a route from here goes through the closed road of this trip, as the view will say. */
  private meetsClosure(owner: Owner, trip: TripWithStops, route: Route): boolean {
    const closure = this.deps.live.get(trip.id, owner.sessionId)?.closure;
    return !!closure && conflictsWith(wayOf(route), closure.closed).some(({ toM }) => toM > 0);
  }

  /** The trip over one place, with the arithmetic of navigation, so that both show the same. */
  private judge(
    trip: TripWithStops,
    { place, route }: Option,
    seq: number,
    newStop: { category: Category; dwellMin: number },
    now: number,
  ) {
    const stops = withStop(trip, seq, { ...newStop, providerPlaceId: place.placeId }).stops.filter(
      (stop) => stop.seq >= trip.nextStopSeq && stop.kind === 'stop',
    );
    const eta = etaOf(now, route.durationSeconds, stops);
    const index = seq - trip.nextStopSeq;
    const drivingMs = route.legs
      .slice(0, index + 1)
      .reduce((sum, leg) => sum + leg.durationSeconds * 1000, 0);
    const stopArrivalMs = now + drivingMs + visitsMs(stops.slice(0, index));
    const { deadlineAt, timezone } = trip;
    return {
      eta,
      stopArrivalMs,
      hours: openDuring(place.openingHours, stopArrivalMs, newStop.dwellMin, timezone),
      deadline:
        deadlineAt && cardDeadline(deadlineAt.getTime(), eta, route.durationSeconds, timezone),
    };
  }

  /** The figures of the card stay in memory (D15), next to the route they come from. */
  private async store(
    owner: Owner,
    trip: TripWithStops,
    shown: { payload: ChangePayload; place: Place; change: TripChange; now: number },
    assertInTime?: () => void,
    replaces?: string,
  ): Promise<ProposalRef> {
    const { place, change, now } = shown;
    const payload = ChangePayload.parse(shown.payload);
    const proposal = await storeProposal(
      this.decisions,
      owner,
      trip,
      { kind: 'change', payload, shown: change, now },
      assertInTime,
      replaces,
    );
    const entry = this.deps.live.get(trip.id, owner.sessionId);
    if (entry) entry.card = { proposalId: proposal.proposalId, place, change };
    return proposal;
  }

  // ---- the confirmation ----

  confirm(owner: Owner, id: string, confirmation: Confirmation): Promise<Outcome> {
    const { live, routes } = this.deps;
    return confirmDecision<ChangePayload, Card>(this.decisions, owner, id, confirmation, {
      kind: 'change',
      payload: ChangePayload,
      cardIn: ({ card }) => card,
      compute: (trip, payload, { position, heading }, signal) =>
        routes.findRoute(
          withStop(trip, payload.seq, payload),
          trip.nextStopSeq,
          position,
          heading,
          () => live.get(id, owner.sessionId) !== undefined,
          signal,
        ),
      review: (standing, found, now) => this.askAgain(owner, standing, found, now),
      save: insertStop,
      notice: null,
    });
  }

  /**
   * The answer when the route of this moment is not what the user agreed to: a new card, or that the
   * place is closed by now, which is final. Null when it is. A new card is not stored under the key
   * of the request, because it holds the words of Google. The key is of no more use anyway: its
   * proposal is replaced.
   */
  private async askAgain(
    owner: Owner,
    { trip, current, card }: Standing<Card>,
    { payload, route }: { payload: ChangePayload; route: Route },
    now: number,
  ): Promise<NotSaved | null> {
    const { place } = card;
    const { seq, category, dwellMin: minutes } = payload;
    const judged: Judged = {
      place,
      route,
      ...this.judge(trip, { place, route }, seq, { category, dwellMin: minutes }, now),
    };
    if (judged.hours === 'closed_at_arrival' || judged.hours === 'closes_during_visit') {
      const soon = judged.hours === 'closes_during_visit';
      const body: TripChangeResponse = { kind: 'cannot_change', message: closedByNow(soon) };
      return { answer: { status: 200, body }, isFinal: true };
    }
    const isThrough = this.meetsClosure(owner, trip, route);
    const isNews = isThrough && !card.change.notes.includes(THROUGH_CLOSURE);
    const notes = [
      ...(isThrough ? [THROUGH_CLOSURE] : []),
      ...card.change.notes.filter((note) => note !== THROUGH_CLOSURE),
    ];
    const compared = (display: string) => `This place does not keep your deadline of ${display}.`;
    const change = cardOf(trip, current, judged, { category, seq, minutes, notes, compared }, now);
    const worse = clearlyWorse(card.change, change);
    if (!worse && !isNews) return null;
    this.deps.logger.info({ why: worse?.why ?? 'closure' }, 'trip change shown again');
    try {
      const stored = { payload, place, change, now };
      const proposal = await this.store(owner, trip, stored, undefined, card.proposalId);
      const changed = worse
        ? [changedText(worse, card.change, change), ...(isNews ? [THROUGH_CLOSURE] : [])].join(' ')
        : NOW_THROUGH;
      const body: TripChangeResponse = { kind: 'proposal', proposal, change, changed };
      return { answer: { status: 200, body }, isFinal: false };
    } catch (err) {
      if (err instanceof NotPending) return { answer: problem(err.code), isFinal: false };
      throw err;
    }
  }
}

const namesMissing = (typed: string) =>
  `I could not load the names of all your stops, so I cannot tell which one is "${typed}".`;

const closedByNow = (soon: boolean) =>
  `Not added: this place ${soon ? 'now closes before your visit would end' : 'will be closed when you get there now'}. Your trip has not changed. Ask again for another place.`;

const NOW_THROUGH =
  'Not added yet: with this stop your route would now go through the simulated closure.';

function changedText(worse: Worse, card: TripChange, now: TripChange): string {
  const what =
    worse.why === 'deadline' ? 'miss your deadline' : `arrive ${worse.minutes} minutes later`;
  // Each as its own card shows it.
  const [before, after] = [card, now].map(({ arrivalAfterIso, asOfIso, timeZone }) =>
    formatArrival(arrivalAfterIso, asOfIso, timeZone),
  );
  return `Not added yet: with this stop you would now ${what}. When you asked, the arrival was ${before ?? ''}. Now it is ${after ?? ''}.`;
}

/** The sentences of the planning turn point to its own screen, so these say it for this one. */
const FALLBACK: Readonly<Record<string, string>> = {
  ai_timeout: 'The assistant took too long. Choose the stop below instead.',
  ai_unavailable: 'The assistant is not available. Choose the stop below instead.',
  ai_invalid_output: 'The assistant could not read this. Choose the stop below instead.',
  ai_disabled: 'The assistant is turned off. Choose the stop below instead.',
};

function assertDriving(trip: TripWithStops): void {
  assertActive(trip);
  if (trip.stopArrived) {
    const message = 'You are at a stop. Continue the trip first, then add a stop';
    throw new AppError(409, 'invalid_transition', message);
  }
}

/** The place in the order for the new stop. Null when the stop it refers to is not ahead. */
function seqOf(trip: TripWithStops, wish: StopWish): number | null {
  if (!('anchor' in wish)) {
    return wish.placement === 'next' ? trip.nextStopSeq : trip.stops.length - 1;
  }
  const anchor = trip.stops.find(
    ({ seq, kind, category }) =>
      seq >= trip.nextStopSeq && kind === 'stop' && category === wish.anchor,
  );
  if (!anchor) return null;
  return wish.placement === 'after' ? anchor.seq + 1 : anchor.seq;
}

/** The trip as it would be. The stops from `seq` on move back by one. */
function withStop(
  trip: TripWithStops,
  seq: number,
  {
    category,
    providerPlaceId,
    dwellMin,
  }: Pick<ChangePayload, 'category' | 'providerPlaceId' | 'dwellMin'>,
): TripWithStops {
  const added: Stop = {
    id: '',
    tripId: trip.id,
    seq,
    kind: 'stop',
    category,
    providerPlaceId,
    userLabel: CATEGORIES[category].label,
    dwellMin,
    arrivedBy: null,
  };
  const later = trip.stops.filter((stop) => stop.seq >= seq);
  return {
    ...trip,
    stops: [
      ...trip.stops.filter((stop) => stop.seq < seq),
      added,
      ...later.map((stop) => ({ ...stop, seq: stop.seq + 1 })),
    ],
  };
}

async function insertStop(
  tx: Tx,
  trip: TripWithStops,
  payload: ChangePayload,
): Promise<TripWithStops> {
  const { seq, category, providerPlaceId, dwellMin } = payload;
  // From the end, because two stops of a trip never have the same number, not even for a moment.
  for (const stop of trip.stops.filter((s) => s.seq >= seq).reverse()) {
    await tx.stop.update({ where: { id: stop.id }, data: { seq: stop.seq + 1 } });
  }
  await tx.stop.create({
    data: {
      tripId: trip.id,
      seq,
      kind: 'stop',
      category,
      providerPlaceId,
      // Our own word for it. What the user typed is not kept.
      userLabel: CATEGORIES[category].label,
      dwellMin,
    },
  });
  return tx.trip.update({
    where: { id: trip.id },
    data: { revision: { increment: 1 }, routeRevision: { increment: 1 }, offRouteCount: 0 },
    include: WITH_STOPS,
  });
}

const visitsMs = (stops: readonly Pick<Stop, 'category' | 'dwellMin'>[]) =>
  stops.reduce(
    (sum, { category, dwellMin }) =>
      sum + (category ? visitOf(category, dwellMin).minutes : (dwellMin ?? 0)) * 60_000,
    0,
  );

/**
 * The places to compute a route for: the shortest way round between the stops before and after, as
 * the crow flies. Not one that is part of the trip already, or that is closed whenever the user
 * could get there. Those are in `closed`, in the same order, for arrivals from `afterMs` on.
 */
function pickPlaces(
  found: readonly Place[],
  at: {
    trip: TripWithStops;
    entry: LiveTrip;
    current: LiveRoute;
    seq: number;
    minutes: number;
    now: number;
  },
): { near: Place[]; closed: Place[]; soon: boolean; afterMs: number } {
  const { trip, entry, current, seq, minutes, now } = at;
  const index = seq - trip.nextStopSeq;
  const { legs } = current.route;
  const driven = current.legEndM > 0 ? Math.min(1, current.drivenM / current.legEndM) : 0;
  const legMs = (i: number) => (legs[i]?.durationSeconds ?? 0) * 1000 * (i === 0 ? 1 - driven : 1);
  const stopsBefore = trip.stops.filter((stop) => stop.seq >= trip.nextStopSeq && stop.seq < seq);
  const firstMs = stopsBefore.reduce((sum, _, i) => sum + legMs(i), now + visitsMs(stopsBefore));
  const lastMs = firstMs + legMs(index) + WINDOW_SLACK_MS;

  const known = new Set(trip.stops.map(({ providerPlaceId }) => providerPlaceId));
  const locationOf = (stopSeq: number): LatLng | undefined =>
    current.stops.find((stop) => stop.seq === stopSeq);
  const from = index === 0 ? entry.position : locationOf(seq - 1);
  const to = locationOf(seq);
  if (!from || !to) throw new Error('the route does not have the stops of the trip');
  const wayRound = ({ location }: Place) =>
    exactHaversineMeters(from, location) + exactHaversineMeters(location, to);
  const isClosed = ({ openingHours }: Place) =>
    neverOpenDuring(openingHours, firstMs, lastMs, minutes, trip.timezone);
  const others = found
    .filter(({ placeId }) => !known.has(placeId))
    .map((place) => ({ place, metres: wayRound(place) }))
    .sort((a, b) => a.metres - b.metres)
    .map(({ place }) => place);
  const closed = others.filter(isClosed);
  const zone = trip.timezone;
  return {
    near: others.filter((place) => !isClosed(place)).slice(0, MAX_PLACES),
    closed,
    soon: closed.some((p) => !neverOpenDuring(p.openingHours, firstMs, lastMs, 0, zone)),
    afterMs: firstMs,
  };
}

/** The places that meet what is always required. `blockedBy`: what ruled the others out. */
function withRequired(
  places: readonly Place[],
  trip: TripWithStops,
  checks: readonly StopCheck[],
): { found: Place[]; ruledOut: Place[]; blockedBy?: StopCheck[] } {
  const required = checks.filter(({ isRequired }) => isRequired);
  const failedBy = (place: Place) => required.filter((check) => check.meets(place) !== true);
  const found = places.filter((place) => failedBy(place).length === 0);
  // One that is on the trip already could not be added anyway.
  const onTrip = new Set(trip.stops.map(({ providerPlaceId }) => providerPlaceId));
  const ruledOut = places.filter((place) => !found.includes(place) && !onTrip.has(place.placeId));
  if (ruledOut.length === 0) return { found, ruledOut };
  const keys = fewestOf(ruledOut.map((place) => new Set(failedBy(place).map(({ key }) => key))));
  return { found, ruledOut, blockedBy: required.filter(({ key }) => keys.has(key)) };
}

function noneFits(
  { length }: readonly Place[],
  kind: string,
  blockedBy: readonly StopCheck[],
): string {
  const one = blockedBy.length === 1;
  const places =
    length === 1
      ? `the only place ${kind} that was`
      : `${length === 2 ? 'both' : `all ${length}`} places ${kind} that were`;
  return `The ${one ? 'reason is' : 'reasons are'} ${quoted(blockedBy.map(({ label }) => label))}. ${one ? 'It rules' : 'They rule'} out ${places} found along your route. You can look again without ${one ? 'it' : 'them'}.`;
}

/**
 * The quickest place. Of those with the same arrival in whole minutes, the one that meets the most
 * saved preferences. Unlike in planning, a preference costs no minutes here: the trip is under way,
 * and its deadline was agreed on without this stop.
 */
function preferredOf(open: readonly Judged[], checks: readonly StopCheck[]): Judged | undefined {
  const [quickest] = open;
  const met = ({ place }: Judged) => checks.filter((check) => check.meets(place) === true).length;
  const minute = ({ route }: Judged) => Math.round(route.durationSeconds / 60);
  return open
    .filter(
      (option) =>
        quickest &&
        minute(option) === minute(quickest) &&
        option.deadline?.status === quickest.deadline?.status,
    )
    .toSorted((a, b) => met(b) - met(a))[0];
}

function nearestClosed(judged: readonly Judged[], kind: string): string {
  const soon = judged.some(({ hours }) => hours === 'closes_during_visit');
  return judged.length === 1
    ? `The nearest place ${kind} ${soon ? 'closes before your visit would end' : 'will be closed when you get there'}.`
    : `The ${judged.length} nearest places ${kind} will be closed when you get there${soon ? ' or close before your visit would end' : ''}.`;
}

/** `soon`: at least one is still open on arrival, and closes before the visit would end. */
const foundButClosed = (count: number, kind: string, soon: boolean) =>
  count === 1
    ? `I found 1 place ${kind} along your route, but it ${soon ? 'closes before your visit would end' : 'is closed when you would get there'}.`
    : `I found ${count} places ${kind} along your route, but all of them are closed when you would get there${soon ? ' or close before your visit would end' : ''}.`;

/** Everything the card shows, for the route in `judged` at this moment. */
function cardOf(
  trip: TripWithStops,
  current: LiveRoute,
  { place, eta, deadline, hours, stopArrivalMs }: Judged,
  stop: {
    category: Category;
    seq: number;
    minutes: number;
    notes: readonly string[];
    /** Says which places miss the deadline. */
    compared: (deadline: string) => string;
  },
  now: number,
): TripChange {
  const { category, seq, minutes, notes, compared } = stop;
  const before = timingOf(trip, current, null, now).eta;
  const [after, next] = [trip.stops[seq - 1], trip.stops[seq]];
  const missed = deadline?.status === 'late' || deadline?.status === 'deadline_passed';
  return {
    category,
    name: place.name,
    ...(place.shortAddress && { shortAddress: place.shortAddress }),
    seq,
    after: seq > trip.nextStopSeq ? (after?.userLabel ?? null) : null,
    before: next?.userLabel ?? '',
    stopMinutes: minutes,
    asOfIso: new Date(now).toISOString(),
    stopArrivalIso: new Date(stopArrivalMs).toISOString(),
    hours: hours === 'open' ? 'open_for_visit' : 'not_verified',
    arrivalBeforeIso: before.arrivalIso,
    arrivalAfterIso: eta.arrivalIso,
    extraMinutes: Math.round((Date.parse(eta.arrivalIso) - Date.parse(before.arrivalIso)) / 60_000),
    deadline: deadline && {
      display: deadline.display,
      status: deadline.status,
      marginMinutes: deadline.marginMinutes,
    },
    conflict: missed
      ? conflictOf(
          deadline,
          eta.arrivalIso,
          before.arrivalIso,
          compared(deadline.display),
          trip,
          now,
        )
      : null,
    notes: [...notes],
    timeZone: trip.timezone,
  };
}

function conflictOf(
  { marginMinutes }: { marginMinutes: number | null },
  afterIso: string,
  beforeIso: string,
  which: string,
  { timezone, deadlineAt }: TripWithStops,
  now: number,
): string {
  const late = -(marginMinutes ?? 0);
  const arrival = `You would arrive at ${formatArrival(afterIso, now, timezone)}, ${late} min after the deadline.`;
  const already =
    deadlineAt && Date.parse(beforeIso) > deadlineAt.getTime()
      ? ` Without a stop you arrive at ${formatArrival(beforeIso, now, timezone)}, which is late too.`
      : '';
  return `${which} ${arrival}${already}`;
}

const namesATime = (text: string) =>
  readTimes(text).spans.some(({ type }) => type === 'clock' || type === 'duration');

// ---- the time limit ----

class BudgetOver extends Error {}

interface Budget {
  signal: AbortSignal;
  /** Throws once the time is up or the client has gone. */
  assertActive(): void;
  /** The result, unless the time is up first. */
  within<T>(work: Promise<T>): Promise<T>;
  stop(): void;
}

function startBudget(ms: number, gone?: AbortSignal): Budget {
  const own = new AbortController();
  const endsAt = performance.now() + ms;
  const timer = setTimeout(() => own.abort(), ms);
  const signal = gone ? AbortSignal.any([own.signal, gone]) : own.signal;
  const over = new Promise<never>((_, reject) => {
    const fail = () => reject(new BudgetOver());
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
  over.catch(() => undefined); // the race may already be over
  return {
    signal,
    assertActive: () => {
      if (performance.now() >= endsAt) own.abort();
      if (signal.aborted) throw new BudgetOver();
    },
    within: (work) => Promise.race([work, over]),
    stop: () => {
      clearTimeout(timer);
      own.abort();
    },
  };
}
