// Deciding on a change of a trip under way: one more stop, or a way round a closed road. Both are
// proposals that are tied to the trip as it was. Confirming computes the route again, and saves only
// when the trip is still that one and the route is still about what the user saw. The locks, the
// order in which they are taken and the reading again are here, so that they exist once.
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { ProposalRef, RouteNotice } from '@wayfinder/shared';
import { digestOf } from '../canonicalJson.js';
import type { Clock } from '../clock.js';
import { inTransaction, lockUser, type Db, type Tx } from '../db.js';
import { AppError, envelope } from '../errors.js';
import type { Prisma, Proposal } from '../generated/prisma/client.js';
import type { Route } from '../maps/types.js';
import type { LiveRoute, LiveTrip, LiveTripStore } from '../refs/liveTripStore.js';
import { runOnce, storedOutcome, type KeyedRequest, type Outcome } from './idempotency.js';
import { lockPending, problem, proposalExpiry } from './proposals.js';
import type { RetentionService } from './retention.js';
import {
  WITH_STOPS,
  currentRoute,
  liveRoute,
  lockedTrips,
  type TripWithStops,
} from './tripNavigation.js';
import { isUuid, tripNotFound, type Owner } from './trips.js';

const CONFIRM_ROUTE = 'POST /trips/:id/changes/:proposalId/confirm';
const TRIP_CHANGED = 'The trip has changed. Ask again';
const CARD_LOST = 'These figures are out of date. Your trip has not changed. Ask again';

export interface TripDecisionDeps {
  db: Db;
  live: LiveTripStore;
  clock: Clock;
  retention: Pick<RetentionService, 'abandonOverdue' | 'isOverdue'>;
  /** For the route of a confirmation. */
  limitMs: number;
}

/** A proposal that can still be confirmed, with what the user saw and the route they are on. */
export interface Standing<Card> {
  trip: TripWithStops;
  current: LiveRoute;
  card: Card;
}

/** What is stored of a proposal says at least which stop the user was driving to. */
interface Stored {
  nextStopSeq: number;
}

/** Why a proposal is not saved, although nothing else has happened to the trip. */
export interface NotSaved {
  answer: Outcome;
  /**
   * The user was told no, in words of the app, and no new card takes the place of this one. The
   * proposal is over then, and the answer is stored: a repeat must not save it after all.
   */
  isFinal: boolean;
}

/** One kind of change. */
export interface TripDecision<Payload extends Stored, Card extends { proposalId: string }> {
  kind: 'change' | 'reroute';
  payload: z.ZodType<Payload>;
  /** What was shown last, in memory only. */
  cardIn: (entry: LiveTrip) => Card | null;
  /** The route from here, for the trip as it would be. */
  compute: (
    trip: TripWithStops,
    payload: Payload,
    entry: LiveTrip,
    signal: AbortSignal,
  ) => Promise<Route>;
  /**
   * The answer when that route is not what the user agreed to. Null when it is. One with a new card
   * is not stored under the key of the request, because it holds the words of Google.
   */
  review: (
    standing: Standing<Card>,
    found: { payload: Payload; route: Route },
    now: number,
  ) => Promise<NotSaved | null>;
  /** Writes the change and counts up `routeRevision`. */
  save: (tx: Tx, trip: TripWithStops, payload: Payload) => Promise<TripWithStops>;
  notice: RouteNotice | null;
  /** After the commit. Not for a repeated answer. */
  saved?: (entry: LiveTrip) => void;
}

export interface Confirmation {
  proposalId: string;
  planDigest: string;
  key: string;
}

export async function findTrip(db: Db, userId: string, id: string): Promise<TripWithStops> {
  const trip = isUuid(id)
    ? await db.trip.findFirst({ where: { id, userId }, include: WITH_STOPS })
    : null;
  if (!trip) throw tripNotFound();
  return trip;
}

/** Where the user is and the route they are on. Both are only in memory. */
export function located(
  live: LiveTripStore,
  { sessionId }: Owner,
  trip: TripWithStops,
): { entry: LiveTrip; route: LiveRoute } {
  const entry = live.get(trip.id, sessionId);
  const route = entry && currentRoute(trip, entry);
  if (entry && route) return { entry, route };
  throw locationRequired();
}

/** The trip is no longer the one with this revision, on the way to this stop. */
export function hasMovedOn(
  { retention }: Pick<TripDecisionDeps, 'retention'>,
  trip: TripWithStops,
  revision: number | null,
  nextStopSeq: number,
): boolean {
  return (
    trip.status !== 'active' ||
    trip.stopArrived ||
    trip.revision !== revision ||
    trip.nextStopSeq !== nextStopSeq ||
    retention.isOverdue(trip)
  );
}

export const tripChanged = () => new AppError(409, 'trip_changed', TRIP_CHANGED);

export function locationRequired(): AppError {
  const message = 'Waiting for your location. Try again in a moment';
  return new AppError(409, 'location_required', message, undefined, true);
}

/** The proposal is still open, so the same request may come again. */
function routeJustChanged(): AppError {
  const message = 'Your route has just changed. Your trip has not changed. Try again';
  return new AppError(409, 'location_required', message, undefined, true);
}

/** Another request decided on the proposal first. */
export class NotPending extends Error {
  constructor(readonly code: Parameters<typeof problem>[0]) {
    super(code);
  }
}

/** Saves a proposal for this trip, in the place of the last one of its kind. */
export async function storeProposal(
  deps: TripDecisionDeps,
  { userId }: Owner,
  trip: TripWithStops,
  {
    kind,
    payload,
    shown,
    now,
  }: {
    kind: TripDecision<Stored, { proposalId: string }>['kind'];
    payload: Prisma.InputJsonObject;
    /** The figures of the card. Only their digest is stored (D15). */
    shown: object;
    now: number;
  },
  /** The last step before the commit. Throws when it is too late. */
  assertInTime: () => void = () => undefined,
  /** The proposal that this one takes the place of. It must still be open. */
  replaces?: string,
): Promise<ProposalRef> {
  const { id: tripId, revision: baseRevision } = trip;
  const planDigest = digestOf({ tripId, baseRevision, payload, change: shown });
  const expiresAt = proposalExpiry(now);
  const proposalId = await inTransaction(deps.db, async (tx) => {
    // The user, the trip, the proposal: the order in which deleting a trip locks them too.
    if (!(await lockUser(tx, userId, 'NO KEY UPDATE'))) throw tripNotFound();
    const [locked] = await lockedTrips(tx, userId, tripId);
    if (!locked) throw tripNotFound();
    if (hasMovedOn(deps, locked, trip.revision, trip.nextStopSeq)) throw tripChanged();
    if (replaces !== undefined) {
      const pending = await lockPending(tx, { userId, proposalId: replaces, clock: deps.clock });
      if ('problem' in pending) throw new NotPending(pending.problem);
    }
    await tx.proposal.updateMany({
      where: { userId, kind, status: 'pending' },
      data: { status: 'superseded' },
    });
    const id = randomUUID();
    await tx.proposal.create({
      data: {
        ...{ id, userId, tripId, kind, baseRevision, payload, planDigest, expiresAt },
        createdAt: new Date(now),
      },
    });
    assertInTime();
    return id;
  });
  return { proposalId, planDigest, expiresAt: expiresAt.toISOString() };
}

export async function confirmDecision<P extends Stored, C extends { proposalId: string }>(
  deps: TripDecisionDeps,
  owner: Owner,
  id: string,
  { proposalId, planDigest, key }: Confirmation,
  decision: TripDecision<P, C>,
): Promise<Outcome> {
  const { db, live, clock, retention } = deps;
  const { userId, sessionId } = owner;
  await retention.abandonOverdue(userId);
  // Read before the stored answer: a confirmation that was committed in between is then found.
  const trip = await findTrip(db, userId, id);
  const proposal = await db.proposal.findFirst({
    where: { id: proposalId, userId, tripId: id, kind: decision.kind },
  });
  const request = {
    userId,
    key,
    route: CONFIRM_ROUTE,
    fingerprint: digestOf({ id, proposalId, planDigest }),
    now: clock(),
  };
  const stored = await storedOutcome(db, request);
  if (stored) return stored;
  if (!proposal) return problem('proposal_not_found');
  /** Why a proposal does not fit the trip as it is now. */
  const refusal = (now: TripWithStops, asked: Proposal): Outcome | null => {
    if (asked.planDigest !== planDigest) return problem('plan_mismatch');
    const { nextStopSeq } = decision.payload.parse(asked.payload);
    return hasMovedOn(deps, now, asked.baseRevision, nextStopSeq)
      ? { status: 409, body: envelope('trip_changed', TRIP_CHANGED) }
      : null;
  };
  // Google is asked only for a proposal that can still be confirmed.
  const refused =
    proposal.status !== 'pending'
      ? problem(`proposal_${proposal.status}`)
      : proposal.expiresAt.getTime() <= clock()
        ? problem('proposal_expired')
        : refusal(trip, proposal);
  if (refused) return refused;

  const payload = decision.payload.parse(proposal.payload);
  const signal = AbortSignal.timeout(deps.limitMs);
  /** The way from here, and what the trip is once Google has answered. */
  const computeFor = async (now: TripWithStops) => {
    const entry = live.get(id, sessionId);
    if (!entry) throw locationRequired();
    const { position: from, route: current } = entry;
    const onRevision = current?.revision ?? now.routeRevision;
    const route = await decision.compute(now, payload, entry, signal);
    const computedAt = clock();
    const late = { ...request, now: computedAt };
    const standing = await stillStanding(deps, owner, now, {
      ...{ proposalId, request: late, refusal },
      cardIn: decision.cardIn,
    });
    return { from, onRevision, route, computedAt, late, standing };
  };
  let computed = await computeFor(trip);
  // A new route came in meanwhile: the user is on another road by now. Once more, from there.
  if ('trip' in computed.standing && computed.standing.current.revision !== computed.onRevision) {
    computed = await computeFor(computed.standing.trip);
  }
  const { from, onRevision, route, computedAt, late, standing } = computed;
  if ('status' in standing) return standing;
  const notSaved = await decision.review(standing, { payload, route }, computedAt);
  if (notSaved && !notSaved.isFinal) return notSaved.answer;
  let undo = () => undefined as void;
  let savedNow: LiveTrip | undefined;
  try {
    const outcome = await inTransaction(db, async (tx) => {
      // One at a time for each user, so that a second one gets the answer of the first.
      if (!(await lockUser(tx, userId, 'NO KEY UPDATE'))) throw tripNotFound();
      return runOnce(tx, late, async () => {
        const [locked] = await lockedTrips(tx, userId, id);
        if (!locked) throw tripNotFound();
        const pending = await lockPending(tx, { userId, proposalId, clock });
        if ('problem' in pending) return problem(pending.problem);
        const tooLate = refusal(locked, pending.proposal);
        if (tooLate) return tooLate;
        if (locked.routeRevision !== onRevision) throw routeJustChanged();
        if (notSaved) {
          await tx.proposal.update({ where: { id: proposalId }, data: { status: 'rejected' } });
          return notSaved.answer;
        }

        const updated = await decision.save(tx, locked, payload);
        await tx.proposal.update({ where: { id: proposalId }, data: { status: 'consumed' } });
        const known = live.get(id, sessionId);
        if (known) {
          const before = { ...known };
          undo = () => void Object.assign(known, routePart(before));
          const { routeRevision: revision, nextStopSeq } = updated;
          known.route = liveRoute(updated, nextStopSeq, route, { revision, from, computedAt });
          known.notice = decision.notice;
          known.refreshFailedAt = null;
          savedNow = known;
        }
        return {
          status: 200,
          body: { tripId: id, status: updated.status, revision: updated.revision },
        };
      });
    });
    if (savedNow) decision.saved?.(savedNow);
    return outcome;
  } catch (err) {
    undo(); // the old route stays
    throw err;
  }
}

/**
 * The trip with the card and the route that belong to this proposal, or why it cannot be confirmed
 * any more. While Google computed, another request may have decided on the proposal, replaced it or
 * brought a new route. What is in memory shows that something happened, and only the rows say what.
 */
async function stillStanding<C extends { proposalId: string }>(
  { db, live, clock }: TripDecisionDeps,
  owner: Owner,
  trip: TripWithStops,
  {
    proposalId,
    request,
    refusal,
    cardIn,
  }: {
    proposalId: string;
    request: KeyedRequest;
    refusal: (trip: TripWithStops, proposal: Proposal) => Outcome | null;
    cardIn: (entry: LiveTrip) => C | null;
  },
): Promise<Standing<C> | Outcome> {
  let latest = trip;
  // The second time is for a new route, which changes the trip but not what was proposed.
  for (let tries = 0; tries < 2; tries++) {
    const entry = live.get(trip.id, owner.sessionId);
    const card = entry && cardIn(entry);
    const current = entry && currentRoute(latest, entry);
    const isShown = card?.proposalId === proposalId;
    if (current && card && isShown) return { trip: latest, current, card };
    // Under the locks, so that a request that is still changing it has finished.
    const now = await inTransaction(db, async (tx) => {
      if (!(await lockUser(tx, owner.userId, 'NO KEY UPDATE'))) throw tripNotFound();
      const stored = await storedOutcome(tx, request);
      if (stored) return stored;
      const [locked] = await lockedTrips(tx, owner.userId, trip.id);
      if (!locked) throw tripNotFound();
      const pending = await lockPending(tx, { userId: owner.userId, proposalId, clock });
      if ('problem' in pending) return problem(pending.problem);
      return refusal(locked, pending.proposal) ?? locked;
    });
    if ('body' in now) return now;
    // Still open, but after a restart nobody knows what the user saw: nothing they can agree to.
    if (entry && !isShown) return { status: 409, body: envelope('proposal_expired', CARD_LOST) };
    latest = now;
  }
  throw locationRequired();
}

const routePart = ({ route, notice, refreshFailedAt }: LiveTrip) => ({
  route,
  notice,
  refreshFailedAt,
});
