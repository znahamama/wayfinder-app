// A closed road on a trip under way. The server compares it with the way still ahead, in code, for
// every view. When they meet, it looks for a way round by itself, and offers it as a proposal: the
// route changes only when the user takes it, on a route that is computed and checked again. So far
// a closure can only be simulated, on the development and the test server (routes/closures.ts).
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  ClosureSource,
  splitAt,
  stopsAlong,
  trackOf,
  type NavigationView,
  type SimulatedClosureRequest,
} from '@wayfinder/shared';
import { AppError } from '../errors.js';
import { distanceToPathMeters } from '../maps/geo.js';
import type { Route } from '../maps/types.js';
import type {
  ClosureDecision,
  DetourOffer,
  LiveClosure,
  LiveRoute,
  LiveTrip,
} from '../refs/liveTripStore.js';
import { clearlyWorse } from './changeCheck.js';
import {
  NO_LONGER,
  OUTAGE,
  STOPPED_LOOKING,
  STOP_CLOSED,
  changedText,
  detourOf,
  noneFound,
} from './closureCard.js';
import { findDetour, judgeDetour, wayOf, type Through } from './closureDetour.js';
import { CLEAR_M, stretchOf } from './closureGeometry.js';
import { MAX_SEARCHES, closedAhead } from './closureView.js';
import type { Outcome } from './idempotency.js';
import { problem } from './proposals.js';
import {
  NotPending,
  confirmDecision,
  findTrip,
  located,
  storeProposal,
  tripChanged,
  type NotSaved,
  type Confirmation,
  type Standing,
  type TripDecisionDeps,
} from './tripDecision.js';
import {
  assertActive,
  currentRoute,
  type TripNavigationService,
  type TripWithStops,
} from './tripNavigation.js';
import type { Owner } from './trips.js';

export const CLOSED_LENGTH_M = 200;
/** A closed part so near to the end of the trip would close the destination too. */
const BEFORE_END_M = 50;
const OFF_ROUTE_SAMPLES = 3;

/** What is stored. No place, no notice and no figures: those are only in memory (D15). */
const ReroutePayload = z.strictObject({
  change: z.literal('avoid_closure'),
  closureId: z.uuid(),
  source: ClosureSource,
  reportedAt: z.iso.datetime(),
  nextStopSeq: z.number().int().nonnegative(),
});
type ReroutePayload = z.infer<typeof ReroutePayload>;

export interface ClosureDeps extends TripDecisionDeps {
  navigation: Pick<TripNavigationService, 'computeRoute' | 'get'>;
  logger: Logger;
}

export class ClosureService {
  constructor(private readonly deps: ClosureDeps) {}

  // ---- the closure ----

  /** Closes a stretch of the current route. A closure that is there already is replaced. */
  async simulate(
    owner: Owner,
    id: string,
    { aheadM, notice }: SimulatedClosureRequest,
  ): Promise<NavigationView> {
    const trip = await this.driving(owner, id);
    const { entry, route } = located(this.deps.live, owner, trip);
    const fromM = route.drivenM + aheadM;
    const toM = fromM + CLOSED_LENGTH_M;
    if (toM > route.track.length - BEFORE_END_M) {
      const left = Math.max(0, Math.round(route.track.length - route.drivenM));
      const message = `Only ${left} m of the route are left, too few for a closure ${aheadM} m ahead`;
      throw new AppError(409, 'invalid_transition', message);
    }
    entry.closure = {
      id: randomUUID(),
      source: 'simulated',
      notice: notice ?? null,
      reportedAt: this.deps.clock(),
      closed: stretchOf(route.track, { fromM, toM }),
      searches: 0,
      decision: { kind: 'open' },
      searchedFor: null,
      on: null,
    };
    await this.search(owner, trip);
    return this.deps.navigation.get(owner, id);
  }

  async remove(owner: Owner, id: string): Promise<NavigationView> {
    const trip = await findTrip(this.deps.db, owner.userId, id);
    const entry = this.deps.live.get(trip.id, owner.sessionId);
    if (entry) entry.closure = null;
    return this.deps.navigation.get(owner, id);
  }

  /** The user asks for a way round, after none was found or after they had kept their route. */
  async searchAgain(owner: Owner, id: string): Promise<NavigationView> {
    const trip = await this.driving(owner, id);
    const { entry, route } = located(this.deps.live, owner, trip);
    const { closure } = entry;
    if (!closure || !closedAhead(closure, route)) {
      throw new AppError(409, 'invalid_transition', 'No closed road is ahead on your route');
    }
    const isSettled = closure.decision.kind === 'searching' || closure.decision.kind === 'offered';
    if (!isSettled && closure.searches >= MAX_SEARCHES) {
      const message = 'The app has looked for a way round as often as it can';
      throw new AppError(409, 'invalid_transition', message);
    }
    if (!isSettled) await this.search(owner, trip);
    return this.deps.navigation.get(owner, id);
  }

  /**
   * Before every view. Starts a search when a closed road is ahead and nothing was looked for on
   * this route, or when what was offered no longer fits. After the user decided, only they ask.
   */
  follow(owner: Owner, trip: TripWithStops): void {
    const entry = this.deps.live.get(trip.id, owner.sessionId);
    const route = entry && currentRoute(trip, entry);
    const closure = entry?.closure;
    if (!closure || !route || trip.stopArrived || trip.offRouteCount >= OFF_ROUTE_SAMPLES) return;
    if (!closedAhead(closure, route)) return;
    if (this.isOutdated(closure, trip, route)) closure.decision = { kind: 'open' };
    if (closure.decision.kind !== 'open') return;
    if (closure.searches >= MAX_SEARCHES) {
      // Said, because the card would wait for a search that never comes.
      closure.decision = { kind: 'none', message: STOPPED_LOOKING, tooLate: false };
      return;
    }
    void this.search(owner, trip);
  }

  private isOutdated({ decision, searchedFor }: LiveClosure, trip: TripWithStops, on: LiveRoute) {
    if (decision.kind === 'none' || decision.kind === 'failed') {
      return (
        searchedFor?.revision !== trip.revision || searchedFor.routeRevision !== trip.routeRevision
      );
    }
    if (decision.kind !== 'offered') return false;
    const { offer } = decision;
    const passed = offer.routeRevision === on.revision && on.drivenM > offer.leavesAtM;
    const expired = Date.parse(offer.proposal.expiresAt) <= this.deps.clock();
    return searchedFor?.revision !== trip.revision || passed || expired;
  }

  // ---- the search ----

  /** Never throws: whatever goes wrong is told as a failed search, and the route stays. */
  private async search(owner: Owner, trip: TripWithStops): Promise<void> {
    const { entry, route } = located(this.deps.live, owner, trip);
    const { closure } = entry;
    if (!closure) return;
    closure.searches += 1;
    const searching: ClosureDecision = { kind: 'searching' };
    closure.decision = searching;
    closure.searchedFor = { revision: trip.revision, routeRevision: trip.routeRevision };
    try {
      await this.look(owner, trip, entry, route, closure);
    } catch (err) {
      // The trip moved on meanwhile: the next view starts again, for the trip as it is then.
      if (closure.decision !== searching) return; // "Keep my route" was faster
      const isOver = err instanceof AppError;
      if (!isOver) this.deps.logger.error({ err }, 'search for a way round failed');
      closure.decision = isOver ? { kind: 'open' } : { kind: 'failed', message: OUTAGE };
    }
  }

  private async look(
    owner: Owner,
    trip: TripWithStops,
    { position, heading }: LiveTrip,
    current: LiveRoute,
    closure: LiveClosure,
  ): Promise<void> {
    const { live, clock, logger, navigation, limitMs } = this.deps;
    const { closed } = closure;
    if (current.stops.some((stop) => distanceToPathMeters(stop, closed) < CLEAR_M)) {
      closure.decision = { kind: 'none', message: STOP_CLOSED, tooLate: false };
      return;
    }
    const signal = AbortSignal.timeout(limitMs);
    const drivenM = current.drivenM;
    const ahead = trackOf(splitAt(current.track, drivenM).ahead);
    let requests = 0;
    const found = await findDetour({
      ahead,
      stopsM: stopsAlong(ahead, current.stops),
      closed,
      ask: async (through) => {
        if (!live.get(trip.id, owner.sessionId)) return null; // deleted: the position goes nowhere
        requests += 1;
        return withoutRoute(
          navigation.computeRoute(
            trip,
            trip.nextStopSeq,
            position,
            heading ?? undefined,
            signal,
            through,
          ),
        );
      },
    });
    logger.info({ outcome: found.kind, requests, search: closure.searches }, 'way round');
    if (closure.decision.kind !== 'searching') return; // the user kept their route meanwhile
    if (found.kind !== 'found') {
      closure.decision =
        found.kind === 'none'
          ? { kind: 'none', message: noneFound(found), tooLate: found.tooLate }
          : { kind: 'failed', message: OUTAGE };
      return;
    }
    await this.offer(owner, trip, current, closure, {
      route: found.route,
      through: found.through,
      leavesAtM: drivenM + found.leavesAtM,
      now: clock(),
    });
  }

  private async offer(
    owner: Owner,
    trip: TripWithStops,
    current: LiveRoute,
    closure: LiveClosure,
    found: { route: Route; through: readonly Through[]; leavesAtM: number; now: number },
    again?: { replaces: string; changedFrom: (detour: DetourOffer['detour']) => string },
  ): Promise<DetourOffer> {
    const { route, through, leavesAtM, now } = found;
    const detour = detourOf(trip, current, route, now);
    // The user may decide, or the closure may be replaced, while this is being stored.
    const { id: closureId, source, reportedAt, decision: before } = closure;
    const payload: ReroutePayload = {
      change: 'avoid_closure',
      ...{ closureId, source, nextStopSeq: trip.nextStopSeq },
      reportedAt: new Date(reportedAt).toISOString(),
    };
    const proposal = await storeProposal(
      this.deps,
      owner,
      trip,
      { kind: 'reroute', payload, shown: detour, now },
      () => {
        const isOpen = this.deps.live.get(trip.id, owner.sessionId)?.closure === closure;
        if (!isOpen || closure.decision !== before) throw tripChanged();
      },
      again?.replaces,
    );
    const offer: DetourOffer = {
      ...{ proposalId: proposal.proposalId, proposal, detour, through, leavesAtM },
      routeRevision: current.revision,
      ...(again && { changed: again.changedFrom(detour) }),
    };
    closure.decision = { kind: 'offered', offer };
    return offer;
  }

  // ---- the decision ----

  /** Whether this proposal is a way round, and not another change of the trip. */
  async owns({ userId }: Owner, proposalId: string): Promise<boolean> {
    const where = { id: proposalId, userId, kind: 'reroute' as const };
    return (await this.deps.db.proposal.count({ where })) > 0;
  }

  confirm(owner: Owner, id: string, confirmation: Confirmation): Promise<Outcome> {
    const { navigation, live } = this.deps;
    const offerIn = ({ closure }: LiveTrip) =>
      closure?.decision.kind === 'offered' ? closure.decision.offer : null;
    return confirmDecision<ReroutePayload, DetourOffer>(this.deps, owner, id, confirmation, {
      kind: 'reroute',
      payload: ReroutePayload,
      cardIn: offerIn,
      compute: (trip, _, entry, signal) => {
        const { position, heading } = entry;
        // Without the offer the points are lost. The proposal is refused after this, with the reason.
        const through = offerIn(entry)?.through ?? [];
        return navigation.computeRoute(
          trip,
          trip.nextStopSeq,
          position,
          heading ?? undefined,
          signal,
          through,
        );
      },
      review: (standing, { route }, now) =>
        this.review(owner, standing, route, live.get(id, owner.sessionId)?.closure ?? null, now),
      save: (tx, trip) =>
        tx.trip.update({
          where: { id: trip.id },
          data: { routeRevision: { increment: 1 }, offRouteCount: 0 },
          include: { stops: { orderBy: { seq: 'asc' } } },
        }),
      notice: 'way_round',
      saved: ({ closure }) => {
        if (closure) closure.decision = { kind: 'taken' };
      },
    });
  }

  /** The route of this moment: does it still keep clear, and is it still about what was shown? */
  private async review(
    owner: Owner,
    { trip, current, card }: Standing<DetourOffer>,
    route: Route,
    closure: LiveClosure | null,
    now: number,
  ): Promise<NotSaved | null> {
    const final = { answer: notTaken(NO_LONGER), isFinal: true };
    if (!closure) return final;
    const { closed } = closure;
    if (
      !closedAhead(closure, current) ||
      judgeDetour(route, wayOf(route), { closed, through: card.through }).kind !== 'good'
    ) {
      closure.decision = { kind: 'open' }; // the next view looks again, from here
      return final;
    }
    const figures = ({ arrivalIso, deadline }: DetourOffer['detour']) => ({
      arrivalAfterIso: arrivalIso,
      deadline,
    });
    const detour = detourOf(trip, current, route, now);
    const worse = clearlyWorse(figures(card.detour), figures(detour));
    if (!worse) return null;
    try {
      const { through, leavesAtM } = card;
      const offer = await this.offer(
        owner,
        trip,
        current,
        closure,
        { route, through, leavesAtM, now },
        {
          replaces: card.proposalId,
          changedFrom: (later) => changedText(worse, card.detour, later, trip.timezone),
        },
      );
      return { answer: notTaken(offer.changed ?? ''), isFinal: false };
    } catch (err) {
      if (err instanceof NotPending) return { answer: problem(err.code), isFinal: false };
      throw err;
    }
  }

  /** "Keep my route": the proposal was rejected, so nothing is offered or looked for any more. */
  async kept(owner: Owner, proposalId: string): Promise<void> {
    const proposal = await this.deps.db.proposal.findFirst({
      where: { id: proposalId, userId: owner.userId, kind: 'reroute' },
    });
    const closure =
      proposal?.tripId && this.deps.live.get(proposal.tripId, owner.sessionId)?.closure;
    if (!closure) return;
    const { decision } = closure;
    // While the app looks again, the card that was refused is the last one that was shown.
    const isAbout =
      decision.kind === 'searching' ||
      (decision.kind === 'offered' && decision.offer.proposalId === proposalId);
    if (isAbout) closure.decision = { kind: 'kept' };
  }

  private async driving(owner: Owner, id: string): Promise<TripWithStops> {
    await this.deps.retention.abandonOverdue(owner.userId);
    const trip = await findTrip(this.deps.db, owner.userId, id);
    assertActive(trip);
    if (trip.stopArrived) {
      throw new AppError(409, 'invalid_transition', 'You are at a stop. Continue the trip first');
    }
    return trip;
  }
}

const notTaken = (message: string): Outcome => ({
  status: 200,
  body: { kind: 'not_taken', message },
});

/** Null when Google says that no route exists. */
function withoutRoute(route: Promise<Route>): Promise<Route | null> {
  return route.catch((err: unknown) => {
    if (err instanceof AppError && err.code === 'no_route') return null;
    throw err;
  });
}
