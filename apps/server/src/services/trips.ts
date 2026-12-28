// Saved trips. Every query is scoped to the user. Place names are not stored (D15): the detail view
// and the list fetch them again by place ID and fall back to the user's own labels.
import { z } from 'zod';
import type { TripDetail, TripsQuery, TripsResponse } from '@wayfinder/shared';
import { inTransaction, lockUser, type Db } from '../db.js';
import { AppError } from '../errors.js';
import type { LiveTripStore } from '../refs/liveTripStore.js';
import type { PlaceNames } from './placeNames.js';
import type { RetentionService } from './retention.js';

export interface TripDeps {
  db: Db;
  names: PlaceNames;
  /** Deleting a trip ends its navigation too. */
  live: LiveTripStore;
  /** Drops the plans and routes of a session that begin at the position of the user. */
  forgetPlanning: (sessionId: string) => void;
  timeZone: string;
  retention: Pick<RetentionService, 'abandonOverdue' | 'endOf'>;
}

/** The session owns the name cache entries, the user owns the trips. */
export interface Owner {
  userId: string;
  sessionId: string;
}

export class TripService {
  constructor(private readonly deps: TripDeps) {}

  async list({ userId, sessionId }: Owner, { limit, cursor }: TripsQuery): Promise<TripsResponse> {
    const { retention } = this.deps;
    const after = cursor === undefined ? undefined : decodeCursor(cursor);
    await retention.abandonOverdue(userId); // the list must not call it active
    const found = await this.deps.db.trip.findMany({
      where: {
        userId,
        ...(after && {
          OR: [
            { createdAt: { lt: after.createdAt } },
            { createdAt: after.createdAt, id: { lt: after.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1, // one more, to know whether another page exists
      include: { stops: { select: { kind: true, userLabel: true, providerPlaceId: true } } },
    });
    const page = found.slice(0, limit);
    const last = page.at(-1);
    const rows = page.map((trip) => ({
      ...trip,
      destination: trip.stops.find(({ kind }) => kind === 'destination'),
    }));
    const names = await this.namesOf(
      rows.flatMap(({ destination }) => destination?.providerPlaceId ?? []),
      sessionId,
    );
    return {
      trips: rows.map(({ id, createdAt, status, endReason, stops, destination }) => ({
        id,
        createdAt: createdAt.toISOString(),
        status,
        ...retention.endOf({ endReason }),
        destinationLabel: destination?.userLabel ?? '',
        destinationName: (destination && names.get(destination.providerPlaceId)) ?? null,
        stopCount: stops.filter(({ kind }) => kind === 'stop').length,
      })),
      timeZone: this.deps.timeZone,
      nextCursor: last && found.length > limit ? encodeCursor(last) : null,
    };
  }

  /** Each place is looked up once, however often it occurs. */
  private async namesOf(
    placeIds: readonly string[],
    sessionId: string,
  ): Promise<ReadonlyMap<string, string | null>> {
    const distinct = [...new Set(placeIds)];
    const found = await this.deps.names.lookUp(distinct, sessionId);
    return new Map(distinct.map((placeId, i) => [placeId, found[i]?.name ?? null]));
  }

  async get({ userId, sessionId }: Owner, id: string): Promise<TripDetail> {
    const { retention } = this.deps;
    await retention.abandonOverdue(userId);
    const trip = isUuid(id)
      ? await this.deps.db.trip.findFirst({
          where: { id, userId },
          include: { stops: { orderBy: { seq: 'asc' } } },
        })
      : null;
    if (!trip) throw tripNotFound();

    const placeIds = trip.stops.map(({ providerPlaceId }) => providerPlaceId);
    const names = await this.deps.names.lookUp(placeIds, sessionId);
    return {
      id: trip.id,
      status: trip.status,
      ...retention.endOf(trip),
      revision: trip.revision,
      originLabel: trip.originLabel,
      deadlineLocal: trip.deadlineLocal,
      timeZone: trip.timezone,
      createdAt: trip.createdAt.toISOString(),
      confirmedAt: trip.confirmedAt.toISOString(),
      stops: trip.stops.map(({ kind, category, userLabel, dwellMin }, i) => ({
        kind,
        category,
        label: userLabel,
        name: names[i]?.name ?? null,
        shortAddress: names[i]?.shortAddress ?? null,
        dwellMin,
      })),
      namesAvailable: names.every((name) => name !== null),
    };
  }

  /** The proposal it came from goes with it, through the foreign key. */
  async delete({ userId, sessionId }: Owner, id: string): Promise<void> {
    const { count } = isUuid(id)
      ? await this.deps.db.trip.deleteMany({ where: { id, userId } })
      : { count: 0 };
    if (count === 0) throw tripNotFound();
    this.deps.live.remove(id.toLowerCase());
    this.deps.forgetPlanning(sessionId);
  }

  /** Trips, and every proposal and stored answer, which are traces of trips too. */
  async deleteAll({ userId, sessionId }: Owner): Promise<void> {
    await inTransaction(this.deps.db, async (tx) => {
      await lockUser(tx, userId, 'UPDATE'); // waits for a confirmation that is under way
      await tx.proposal.deleteMany({ where: { userId } });
      await tx.trip.deleteMany({ where: { userId } });
      await tx.idempotencyKey.deleteMany({ where: { userId } });
    });
    this.deps.live.forget(sessionId);
    this.deps.forgetPlanning(sessionId);
  }
}

export function tripNotFound(): AppError {
  return new AppError(404, 'trip_not_found', 'This trip does not exist');
}

export function isUuid(id: string): boolean {
  return z.uuid().safeParse(id).success;
}

// The cursor is opaque to clients: the position of the last trip of a page.
const Cursor = z.tuple([z.iso.datetime(), z.uuid()]);

function encodeCursor({ createdAt, id }: { createdAt: Date; id: string }): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const parsed = Cursor.safeParse(Buffer.from(cursor, 'base64url').toString().split('|'));
  if (!parsed.success) {
    throw new AppError(400, 'validation_error', 'Query is invalid', [
      { path: 'cursor', message: 'Use the nextCursor of the previous page' },
    ]);
  }
  return { createdAt: new Date(parsed.data[0]), id: parsed.data[1] };
}
