// Proposals (D12): an immutable, server-side copy of a plan the user was shown, and the only way to
// commit one. Both journeys create them here, from a route this session computed.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  Category,
  type ConfirmProposalResponse,
  type ConstraintSummary,
  type DeadlineStatus,
  type ErrorCode,
  type ProposalRef,
  type RejectProposalResponse,
  wallClock,
} from '@wayfinder/shared';
import type { Visit } from '../ai/stopDuration.js';
import type { Itinerary } from './itinerary.js';
import { digestOf } from '../canonicalJson.js';
import type { Clock } from '../clock.js';
import { inTransaction, lockUser, type Db, type Tx } from '../db.js';
import { AppError, envelope } from '../errors.js';
import type { Proposal } from '../generated/prisma/client.js';
import type { RefStore } from '../refs/refStore.js';
import { runOnce, type Outcome } from './idempotency.js';
import { labelFor } from './labels.js';
import type { CallGuard } from './navigation.js';

const PROPOSAL_TTL_MS = 15 * 60_000;
export const CONFIRM_ROUTE = 'POST /proposals/:id/confirm';

/**
 * What is stored. Strict, so that nothing else from a route can slip in: no names, addresses,
 * coordinates, polylines or durations (D15).
 */
export const ProposalPayload = z.strictObject({
  stops: z
    .array(
      z.strictObject({
        kind: z.enum(['stop', 'destination']),
        category: Category.nullable(),
        providerPlaceId: z.string().min(1),
        userLabel: z.string().min(1).max(80),
        /** The time at the stop that the plan showed. Null when it showed none. */
        dwellMin: z.number().int().nonnegative().nullable(),
        /** The assistant added this stop, and the user's words do not show it. */
        notInRequest: z.literal(true).optional(),
      }),
    )
    .min(1),
  originLabel: z.string().min(1).max(80),
  deadlineLocal: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable(),
  /** The moment the deadline means. Absent without one, or when its day was not worked out. */
  deadlineAt: z.iso.datetime().optional(),
  timezone: z.string(),
  /** Every route of the trip asks to avoid tolls. Absent when it does not. */
  avoidTolls: z.literal(true).optional(),
  /** Our own sentences to show next to the confirm button. Absent when there are none. */
  checkBeforeConfirm: z.array(z.string().min(1).max(200)).min(1).optional(),
  source: z.enum(['ai', 'manual']),
});
export type ProposalPayload = z.infer<typeof ProposalPayload>;

export interface ProposalInput {
  userId: string;
  sessionId: string;
  routeRef: string;
  /** What the AI plan shows on top of the route. Absent on the AI-free path. */
  aiPlan?: {
    /** Includes the time at stops. */
    arrivalIso: string;
    deadline: {
      localTime: string | null;
      display: string;
      status: DeadlineStatus;
      /** Null when it could not be resolved. */
      instantMs: number | null;
    } | null;
    /** The time at each stop, without the destination. */
    visits: readonly Visit[];
    /** How this very plan does on what was asked for, and what it warns about. */
    constraintSummary: readonly ConstraintSummary[];
    warnings: readonly string[];
    checkBeforeConfirm?: readonly string[];
    /** For each stop: the user's words do not show it. */
    notInRequest?: readonly boolean[];
    /** When each place is reached, and what is known of it then (B1). Part of the digest. */
    itinerary?: Itinerary;
  };
}

/** What a planning turn needs. Evals use a version without a database. */
export interface ProposalCreator {
  /** Throws, and stores nothing, when the guard is no longer active. */
  createFromRoute(input: ProposalInput, guard?: CallGuard): Promise<ProposalRef>;
  /** The plans of one answer: all can be confirmed until one of them is. In the order given. */
  createGroup(
    owner: { userId: string; sessionId: string },
    plans: readonly Omit<ProposalInput, 'userId' | 'sessionId'>[],
    guard?: CallGuard,
  ): Promise<ProposalRef[]>;
}

/** Throws a 404 unless the route belongs to this session and is still known. */
export function buildProposal(
  refs: RefStore,
  timeZone: string,
  { sessionId, routeRef, aiPlan }: ProposalInput,
): { payload: ProposalPayload; planDigest: string } {
  const { route, trip } = refs.resolveTrip(routeRef, sessionId);
  const deadline = aiPlan?.deadline ?? null;
  const payload = ProposalPayload.parse({
    stops: trip.stops.map(({ placeId, category, label }, i) => {
      const isDestination = i === trip.stops.length - 1;
      return {
        kind: isDestination ? 'destination' : 'stop',
        category,
        providerPlaceId: placeId,
        // Checked where the label was made, and again here, before it can be stored.
        userLabel: labelFor(
          { userText: label, category: category ?? undefined },
          isDestination ? 'Destination' : 'Stop',
        ),
        dwellMin: isDestination ? null : (aiPlan?.visits[i]?.minutes ?? null),
        ...(aiPlan?.notInRequest?.[i] && { notInRequest: true }),
      };
    }),
    originLabel: labelFor({ userText: trip.originLabel }, 'Start'),
    deadlineLocal: deadline?.localTime ?? null,
    ...(deadline?.instantMs != null && {
      deadlineAt: new Date(deadline.instantMs).toISOString(),
    }),
    timezone: timeZone,
    ...(trip.avoidTolls && { avoidTolls: true }),
    ...(aiPlan?.checkBeforeConfirm?.length && { checkBeforeConfirm: aiPlan.checkBeforeConfirm }),
    source: aiPlan ? 'ai' : 'manual',
  });
  // Everything the user decides on. Only the hash is kept, because most of it is provider content.
  const planDigest = digestOf({
    stops: payload.stops.map(({ kind, providerPlaceId, category, dwellMin, notInRequest }, i) => ({
      kind,
      providerPlaceId,
      category,
      dwellMin,
      dwellSource: dwellMin === null ? null : (aiPlan?.visits[i]?.source ?? null),
      notInRequest: notInRequest === true,
    })),
    distanceMeters: route.distanceMeters,
    durationSeconds: route.durationSeconds,
    arrivalIso: aiPlan?.arrivalIso ?? trip.etaIso,
    deadline: deadline && {
      instantMs: deadline.instantMs,
      localDate: localDate(deadline.instantMs, timeZone),
      display: deadline.display,
      status: deadline.status,
    },
    constraints: (aiPlan?.constraintSummary ?? []).map(
      ({ kind, strength, label, status, preference }) => ({
        kind,
        strength,
        label,
        status,
        ...(preference && { preference }),
      }),
    ),
    warnings: aiPlan?.warnings ?? [],
    timeZone,
    ...(payload.avoidTolls && { avoidTolls: true }),
    // Only with an AI plan, so that the digest of the AI-free path stays what it was.
    ...(aiPlan?.itinerary && { itinerary: aiPlan.itinerary }),
  });
  return { payload, planDigest };
}

function localDate(instantMs: number | null, timeZone: string) {
  if (instantMs === null) return null;
  const { year, month, day } = wallClock(instantMs, timeZone);
  return { year, month, day };
}

export function proposalExpiry(now: number): Date {
  return new Date(now + PROPOSAL_TTL_MS);
}

/** What the client gets: the sentences come from what was stored, not from the plan beside it. */
export function proposalRef(
  proposalId: string,
  { payload, planDigest }: ReturnType<typeof buildProposal>,
  expiresAt: Date,
): ProposalRef {
  const { checkBeforeConfirm } = payload;
  return {
    proposalId,
    planDigest,
    expiresAt: expiresAt.toISOString(),
    ...(checkBeforeConfirm && { checkBeforeConfirm }),
  };
}

export interface ProposalDeps {
  db: Db;
  refs: RefStore;
  clock: Clock;
  timeZone: string;
}

const PROBLEMS = {
  proposal_not_found: [404, 'This plan does not exist'],
  proposal_consumed: [409, 'This plan was already confirmed'],
  proposal_superseded: [409, 'A newer plan replaced this one'],
  proposal_rejected: [409, 'This plan was rejected'],
  proposal_expired: [409, 'This plan has expired'],
  plan_mismatch: [409, 'This is not the plan that was shown'],
} as const satisfies Partial<Record<ErrorCode, readonly [number, string]>>;

/** Returned, not thrown: throwing would roll back a proposal that was just marked expired. */
export function problem(code: keyof typeof PROBLEMS): Outcome {
  const [status, message] = PROBLEMS[code];
  return { status, body: envelope(code, message) };
}

export class ProposalService implements ProposalCreator {
  constructor(private readonly deps: ProposalDeps) {}

  async createFromRoute(input: ProposalInput, guard?: CallGuard): Promise<ProposalRef> {
    const [created] = await this.createGroup(input, [input], guard);
    if (!created) throw new Error('no proposal was created');
    return created;
  }

  async createGroup(
    { userId, sessionId }: { userId: string; sessionId: string },
    plans: readonly Omit<ProposalInput, 'userId' | 'sessionId'>[],
    guard?: CallGuard,
  ): Promise<ProposalRef[]> {
    const { db, refs, clock, timeZone } = this.deps;
    const built = plans.map((plan) =>
      buildProposal(refs, timeZone, { ...plan, userId, sessionId }),
    );
    const now = clock();
    return inTransaction(db, async (tx) => {
      // One creation at a time per user, or two could each miss the other and both stay pending.
      // NO KEY UPDATE, so that a confirmation inserting rows for this user is not blocked.
      if (!(await lockUser(tx, userId, 'NO KEY UPDATE'))) {
        throw new AppError(404, 'ref_not_found', 'This session has ended');
      }
      await lockProposals(tx, userId);
      await supersedePending(tx, userId);
      const expiresAt = proposalExpiry(now);
      const rows = built.map((proposal) => ({ id: randomUUID(), ...proposal }));
      await tx.proposal.createMany({
        data: rows.map((row) => ({
          ...row,
          userId,
          kind: 'new_trip' as const,
          createdAt: new Date(now),
          expiresAt,
        })),
      });
      // The last step before the commit: a late plan is rolled back, and the old ones stay valid.
      if (guard?.decide) guard.decide();
      else guard?.assertActive();
      return rows.map(({ id, ...proposal }) => proposalRef(id, proposal, expiresAt));
    });
  }

  /** Commits the plan at most once. `key` is the client's Idempotency-Key. */
  confirm(args: {
    userId: string;
    proposalId: string;
    key: string;
    planDigest: string;
  }): Promise<Outcome> {
    const { userId, proposalId, key, planDigest } = args;
    const now = this.deps.clock();
    const fingerprint = digestOf({ proposalId, body: { planDigest } });
    return inTransaction(this.deps.db, async (tx) => {
      // Locks the user before the proposal, the same order as everywhere else.
      if (!(await lockUser(tx, userId, 'KEY SHARE'))) return problem('proposal_not_found');
      return runOnce(tx, { userId, key, route: CONFIRM_ROUTE, fingerprint, now }, async () => {
        // Its siblings too: two of them confirmed at once would otherwise wait for each other.
        await lockProposals(tx, userId, proposalId);
        const { clock } = this.deps;
        const locked = await lockPending(tx, { userId, proposalId, clock });
        if ('problem' in locked) return problem(locked.problem);
        // A change of a trip is confirmed on that trip (tripChanges.ts). It makes no new one.
        if (locked.proposal.kind !== 'new_trip') return problem('proposal_not_found');
        if (locked.proposal.planDigest !== planDigest) return problem('plan_mismatch');
        const trip = await createTrip(tx, locked.proposal, now);
        await supersedePending(tx, userId);
        return { status: 201, body: trip };
      });
    });
  }

  reject(userId: string, proposalId: string): Promise<Outcome> {
    const { clock } = this.deps;
    const rejected: RejectProposalResponse = { proposalId, status: 'rejected' };
    return inTransaction(this.deps.db, async (tx) => {
      const locked = await lockPending(tx, { userId, proposalId, clock });
      if ('problem' in locked) {
        return locked.problem === 'proposal_rejected'
          ? { status: 200, body: rejected }
          : problem(locked.problem);
      }
      await tx.proposal.update({ where: { id: proposalId }, data: { status: 'rejected' } });
      return { status: 200, body: rejected };
    });
  }
}

/** Every pending proposal of the user, and `also`, always in the same order. */
async function lockProposals(tx: Tx, userId: string, also?: string): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM proposals
    WHERE user_id = ${userId}::uuid AND (status = 'pending' OR id = ${also ?? null}::uuid)
    ORDER BY id FOR UPDATE`;
}

async function supersedePending(tx: Tx, userId: string): Promise<void> {
  await tx.proposal.updateMany({
    where: { userId, kind: 'new_trip', status: 'pending' },
    data: { status: 'superseded' },
  });
}

type Locked = { proposal: Proposal } | { problem: keyof typeof PROBLEMS };

/** Locks the user's proposal for this transaction and says why it can no longer be decided on. */
export async function lockPending(
  tx: Tx,
  { userId, proposalId, clock }: { userId: string; proposalId: string; clock: Clock },
): Promise<Locked> {
  await tx.$queryRaw`
    SELECT id FROM proposals WHERE id = ${proposalId}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  // Read after the lock was granted, so a change by the transaction we waited for is seen.
  const proposal = await tx.proposal.findFirst({ where: { id: proposalId, userId } });
  if (!proposal) return { problem: 'proposal_not_found' };
  if (proposal.status !== 'pending') return { problem: `proposal_${proposal.status}` };
  // The time now, and not of the request: it can expire while this waits for the lock.
  if (proposal.expiresAt.getTime() <= clock()) {
    await tx.proposal.update({ where: { id: proposalId }, data: { status: 'expired' } });
    return { problem: 'proposal_expired' };
  }
  return { proposal };
}

async function createTrip(
  tx: Tx,
  proposal: Proposal,
  now: number,
): Promise<ConfirmProposalResponse> {
  if (proposal.kind !== 'new_trip') throw new Error('unsupported proposal kind');
  const payload = ProposalPayload.parse(proposal.payload);
  const at = new Date(now);
  const { id, revision, status } = await tx.trip.create({
    data: {
      userId: proposal.userId,
      originLabel: payload.originLabel,
      deadlineLocal: payload.deadlineLocal,
      deadlineAt: payload.deadlineAt ? new Date(payload.deadlineAt) : null,
      timezone: payload.timezone,
      avoidTolls: payload.avoidTolls === true,
      createdAt: at,
      confirmedAt: at,
      stops: {
        create: payload.stops.map(({ notInRequest: _, ...stop }, seq) => ({ seq, ...stop })),
      },
    },
  });
  await tx.proposal.update({
    where: { id: proposal.id },
    // The link makes deleting the trip delete this copy of it too.
    data: { status: 'consumed', tripId: id },
  });
  return { tripId: id, revision, status };
}
