// What the app forgets by itself (docs/DECISIONS.md, D9). Runs with the app role, which has DML only.
// The purge never waits for a user's request: a row somebody is working on is left for the next run.
// Only the check for one user waits, because that user is about to be told the result.
// Children of a deleted row go with it, through the foreign keys. Logs hold counts only.
import type { Logger } from 'pino';
import type { TripEndReason } from '@wayfinder/shared';
import type { Clock } from '../clock.js';
import type { Db, Tx } from '../db.js';
import { Prisma, type Trip } from '../generated/prisma/client.js';
import type { LiveTripStore } from '../refs/liveTripStore.js';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const PROPOSAL_KEPT_MS = DAY_MS;
const TRIP_KEPT_MS = 90 * DAY_MS;
const USER_KEPT_MS = 30 * DAY_MS;
/** A user without a session or trip may be one that is just being created. */
const EMPTY_USER_KEPT_MS = HOUR_MS;

/** One big number. The locks of idempotency.ts have two small ones, a separate space in Postgres. */
export const PURGE_LOCK = 4_821_907_355_001n;
const PURGE_TIMEOUT_MS = 60_000;

export interface PurgeCounts {
  tripsAbandoned: number;
  proposals: number;
  idempotencyKeys: number;
  sessions: number;
  trips: number;
  users: number;
}

export class RetentionService {
  constructor(
    private readonly deps: {
      db: Db;
      live: LiveTripStore;
      /** Drops the plans and routes of a session that begin at the position of the user. */
      forgetPlanning?: (sessionId: string) => void;
      clock: Clock;
      logger: Logger;
      abandonAfterMin: number;
    },
  ) {}

  /** Ends the overdue trip of one user, so that nobody has to wait for the next run of the job. */
  async abandonOverdue(userId: string): Promise<void> {
    this.forget(await this.abandon(this.deps.db, userId));
  }

  /** For a caller that has the row locked: it may have waited for the lock past the limit. */
  isOverdue(trip: Pick<Trip, 'lastSampleAt' | 'startedAt' | 'confirmedAt'>): boolean {
    const last = trip.lastSampleAt ?? trip.startedAt ?? trip.confirmedAt;
    return last.getTime() <= this.limit();
  }

  /** Why a trip ended without the user, with the sentence for it. Empty for every other trip. */
  endOf({ endReason }: { endReason: TripEndReason | null }): {
    endReason?: TripEndReason;
    endMessage?: string;
  } {
    if (!endReason) return {};
    const after = duration(this.deps.abandonAfterMin);
    return { endReason, endMessage: `Ended automatically after ${after} without location` };
  }

  /** Null when another run is under way. */
  async runPurge(): Promise<PurgeCounts | null> {
    const { db, clock, logger } = this.deps;
    const now = clock();
    const before = (ms: number) => new Date(now - ms).toISOString();
    const done = await db.$transaction(
      async (tx) => {
        const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${PURGE_LOCK}::bigint) AS acquired`;
        if (!lock?.acquired) return null;

        // First, so that a trip nobody drives any more does not keep its user.
        const abandoned = await this.abandon(tx);
        // They end at their expiry at the latest. The trip a proposal became does not depend on it.
        const proposals = await tx.$executeRaw`
          DELETE FROM proposals WHERE id IN (
            SELECT id FROM proposals WHERE expires_at <= ${before(PROPOSAL_KEPT_MS)}::timestamptz
            FOR UPDATE SKIP LOCKED)`;
        const idempotencyKeys = await tx.$executeRaw`
          DELETE FROM idempotency_keys WHERE id IN (
            SELECT id FROM idempotency_keys WHERE expires_at <= ${before(0)}::timestamptz
            FOR UPDATE SKIP LOCKED)`;
        const sessions = await tx.$executeRaw`
          DELETE FROM sessions WHERE id IN (
            SELECT id FROM sessions WHERE expires_at <= ${before(0)}::timestamptz
            FOR UPDATE SKIP LOCKED)`;
        // With the user, as every other transaction locks the user first.
        const trips = await tx.$executeRaw`
          DELETE FROM trips WHERE id IN (
            SELECT t.id FROM trips t JOIN users u ON u.id = t.user_id
            WHERE t.status <> 'active' AND t.created_at <= ${before(TRIP_KEPT_MS)}::timestamptz
            FOR UPDATE OF t, u SKIP LOCKED)`;
        const users = await purgeUsers(tx, before(USER_KEPT_MS), before(EMPTY_USER_KEPT_MS));
        return { abandoned, proposals, idempotencyKeys, sessions, trips, users };
      },
      { isolationLevel: 'ReadCommitted', timeout: PURGE_TIMEOUT_MS },
    );
    if (!done) {
      logger.info('purge skipped: another run is under way');
      return null;
    }
    const { abandoned, ...deleted } = done;
    this.forget(abandoned);
    const counts = { tripsAbandoned: abandoned.length, ...deleted };
    logger.info(counts, 'purge done');
    return counts;
  }

  /** An active trip whose last sample is not after this is overdue. */
  private limit(): number {
    return this.deps.clock() - this.deps.abandonAfterMin * 60_000;
  }

  private async abandon(db: Db | Tx, userId: string | null = null): Promise<string[]> {
    const now = this.deps.clock();
    const limit = new Date(this.limit()).toISOString();
    // After the wait Postgres looks at the row again, so a trip with a new sample is not ended.
    const whenLocked = userId === null ? Prisma.sql`SKIP LOCKED` : Prisma.empty;
    const rows = await db.$queryRaw<{ id: string }[]>`
      UPDATE trips SET status = 'cancelled', end_reason = 'abandoned', revision = revision + 1,
        ended_at = ${new Date(now).toISOString()}::timestamptz, stop_arrived = false,
        off_route_count = 0
      WHERE id IN (
        SELECT id FROM trips
        WHERE status = 'active'
          AND COALESCE(last_sample_at, started_at, confirmed_at) <= ${limit}::timestamptz
          AND (${userId}::uuid IS NULL OR user_id = ${userId}::uuid)
        FOR UPDATE ${whenLocked})
      RETURNING id`;
    return rows.map(({ id }) => id);
  }

  /** Only after the commit: a trip that was not ended keeps its route and position. */
  private forget(tripIds: readonly string[]): void {
    for (const id of tripIds) {
      // Without an entry the trip was silent for 30 minutes, and what was planned before it is gone.
      const sessionId = this.deps.live.remove(id);
      if (sessionId !== undefined) this.deps.forgetPlanning?.(sessionId);
    }
  }
}

/** "2 hours", or minutes when it is not a number of whole hours. */
function duration(minutes: number): string {
  const [count, unit] = minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

async function purgeUsers(tx: Tx, unseenSince: string, emptySince: string): Promise<number> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM users u
    WHERE last_seen_at <= ${unseenSince}::timestamptz
      OR (created_at <= ${emptySince}::timestamptz
        AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.user_id = u.id))
    FOR UPDATE SKIP LOCKED`;
  if (locked.length === 0) return 0;
  // Asked again now that nothing can be added: the first look may have missed a trip just saved.
  return tx.$executeRaw`
    DELETE FROM users u
    WHERE id = ANY(${locked.map(({ id }) => id)}::uuid[])
      AND (last_seen_at <= ${unseenSince}::timestamptz
        OR (NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.user_id = u.id)))`;
}

/** Runs now and then at every interval. A failed run is logged and the next one tries again. */
export function startPurgeJob(
  retention: RetentionService,
  intervalMin: number,
  logger: Logger,
): void {
  const run = () =>
    void retention.runPurge().catch((err: unknown) => {
      logger.error({ err }, 'purge failed');
    });
  run();
  setInterval(run, intervalMin * 60_000).unref();
}
