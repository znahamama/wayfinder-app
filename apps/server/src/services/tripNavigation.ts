// A trip under way: start, GPS samples, rerouting, arrivals, the end. Deterministic, no model.
// Postgres holds the state without any coordinates. The route and the latest position live in
// LiveTripStore. Each trip has at most one reroute or refresh at a time, which runs on the server
// after the sample that caused it was answered. The ETA and the deadline are worked out for every
// view, from the time now and the way still ahead. That needs no call to Google.
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  GpsSample,
  LocationRequest,
  NavigationEta,
  NavigationView,
  TripStatus,
  TripTransition,
} from '@wayfinder/shared';
import {
  MAX_ACCURACY_M,
  OFF_ROUTE_M,
  advance,
  decodePolyline,
  stopsAlong,
  trackOf,
} from '@wayfinder/shared';
import type { Logger } from 'pino';
import type { DeadlineResult } from '../ai/deadlineCheck.js';
import { digestOf } from '../canonicalJson.js';
import type { Clock } from '../clock.js';
import { inTransaction, lockUser, type Db, type Tx } from '../db.js';
import { AppError } from '../errors.js';
import type { Prisma, Stop, Trip } from '../generated/prisma/client.js';
import { ProviderError, ProviderInvalidResponse } from '../maps/errors.js';
import { distanceToPathMeters, exactHaversineMeters, headingDegrees } from '../maps/geo.js';
import type { LatLng, MapsProvider, Route, RouteOrigin } from '../maps/types.js';
import type { LiveRoute, LiveTrip, LiveTripStore, Position } from '../refs/liveTripStore.js';
import { runOnce, storedOutcome, type Outcome } from './idempotency.js';
import { closureView } from './closureView.js';
import type { Through } from './closureDetour.js';
import {
  deadlineDisplay,
  deadlineStatus,
  drivingLeft,
  etaAtStop,
  etaOf,
  isWorse,
  nextStopEta,
  type FinalEta,
} from './navigationEta.js';
import type { PlaceNames } from './placeNames.js';
import type { RetentionService } from './retention.js';
import { isUuid, tripNotFound, type Owner } from './trips.js';

/** Two samples closer than this do not say which way the user is going. */
const MIN_MOVE_M = 10;
const OFF_ROUTE_SAMPLES = 3;
const ARRIVAL_M = 40;
const REROUTE_COOLDOWN_MS = 30_000;
const MAX_REROUTES = 10;
const REFRESH_RETRY_MS = 30_000;
/** A client counts by one. A larger jump would use up the numbers of the trip. */
const MAX_SEQ_JUMP = 10_000;
/** So many earlier times in a row, each later than the one before: the device clock was changed. */
const CLOCK_CHANGED_SAMPLES = 3;
/** How long the navigation view waits for a route that is being computed. */
const VIEW_WAIT_MS = 8_000;

export type TripWithStops = Trip & { stops: Stop[] };
type Job = 'reroute' | 'refresh';

export interface TripNavigationDeps {
  db: Db;
  maps: MapsProvider;
  live: LiveTripStore;
  /** Drops the plans and routes of a session that begin at the position of the user. */
  forgetPlanning: (sessionId: string) => void;
  names: PlaceNames;
  clock: Clock;
  logger: Logger;
  /** Ends the user's overdue trip before anything is done with it. */
  retention: Pick<RetentionService, 'abandonOverdue' | 'endOf' | 'isOverdue'>;
}

export class TripNavigationService {
  /** The route computation of each trip. A null promise: reserved by a sample about to commit. */
  private readonly jobs = new Map<string, Promise<void> | null>();
  /** Called before each view with what it is about, so that a closed road can be followed. */
  onView: ((owner: Owner, trip: TripWithStops) => void) | null = null;

  constructor(private readonly deps: TripNavigationDeps) {}

  // ---- transitions ----

  /** The route comes first: when it fails nothing is saved, and the same key can be sent again. */
  async start(owner: Owner, id: string, key: string, sample: GpsSample): Promise<Outcome> {
    const { db, live, clock } = this.deps;
    const { userId, sessionId } = owner;
    await this.deps.retention.abandonOverdue(userId); // it must not be in the way
    const request = {
      userId,
      key,
      route: 'POST /trips/:id/start',
      // Not the sample: a hash of coordinates is still about where the user is.
      fingerprint: digestOf({ id }),
      now: clock(),
    };
    const trip = await this.find(db, userId, id);
    const stored = await storedOutcome(db, request);
    if (stored) return stored;
    assertCanStart(trip, await activeTripOf(db, userId));

    const route = await this.computeRoute(trip, 0, sample);
    const computedAt = clock();
    let added = false;
    try {
      return await inTransaction(db, async (tx) => {
        // One start at a time for each user, or two trips could both become active.
        if (!(await lockUser(tx, userId, 'NO KEY UPDATE'))) throw tripNotFound();
        return runOnce(tx, request, async () => {
          const locked = await this.lock(tx, userId, id);
          assertCanStart(locked, await activeTripOf(tx, userId));
          const started = await tx.trip.update({
            where: { id },
            data: {
              status: 'active',
              revision: { increment: 1 },
              startedAt: new Date(computedAt),
              routeRevision: 1,
              nextStopSeq: 0,
              lastSeq: sample.seq,
              lastSampleAt: new Date(computedAt),
            },
          });
          const from = positionOf(sample);
          const first = liveRoute(locked, 0, route, { revision: 1, from, computedAt });
          live.put(
            id,
            {
              position: from,
              heading: null,
              recordedAt: Date.parse(sample.recordedAt),
              older: null,
              arrivedAt: null,
              route: first,
              notice: null,
              refreshFailedAt: null,
              card: null,
              closure: null,
            },
            sessionId,
          );
          added = true;
          return { status: 200, body: transition(started) };
        });
      });
    } catch (err) {
      if (added) live.remove(id);
      throw err;
    }
  }

  complete(owner: Owner, id: string, key: string): Promise<Outcome> {
    return this.end(owner, id, key, 'completed', 'POST /trips/:id/complete');
  }

  cancel(owner: Owner, id: string, key: string): Promise<Outcome> {
    return this.end(owner, id, key, 'cancelled', 'POST /trips/:id/cancel');
  }

  private async end(
    { userId, sessionId }: Owner,
    id: string,
    key: string,
    status: 'completed' | 'cancelled',
    route: string,
  ): Promise<Outcome> {
    const now = this.deps.clock();
    let endedNow = false;
    await this.deps.retention.abandonOverdue(userId);
    await this.find(this.deps.db, userId, id); // a 404 must not use up the key
    const outcome = await inTransaction(this.deps.db, async (tx) => {
      if (!(await lockUser(tx, userId, 'KEY SHARE'))) throw tripNotFound();
      const request = { userId, key, route, fingerprint: digestOf({ id }), now };
      return runOnce(tx, request, async () => {
        const trip = await this.lock(tx, userId, id);
        if (trip.status === status) return { status: 200, body: transition(trip) };
        if (trip.status !== 'active') throw invalidTransition(trip.status);
        const ended = await tx.trip.update({
          where: { id },
          data: {
            status,
            revision: { increment: 1 },
            endedAt: new Date(now),
            stopArrived: false,
            offRouteCount: 0,
          },
        });
        endedNow = true;
        return { status: 200, body: transition(ended) };
      });
    });
    if (outcome.status === 200) this.deps.live.remove(id);
    // Not for a repeated answer: what the session holds by then belongs to its next trip.
    if (endedNow) this.deps.forgetPlanning(sessionId);
    return outcome;
  }

  // ---- samples ----

  async sample(owner: Owner, id: string, body: LocationRequest): Promise<NavigationView> {
    const { db, live, clock, retention } = this.deps;
    const { userId, sessionId } = owner;
    let job: Job | null = null;
    let trip: TripWithStops | null;
    await retention.abandonOverdue(userId);
    try {
      trip = await inTransaction(db, async (tx) => {
        const locked = await this.lock(tx, userId, id);
        assertActive(locked);
        if (retention.isOverdue(locked)) return null; // the limit passed while this waited
        if (locked.lastSeq !== null && body.seq <= locked.lastSeq) return locked;
        if (locked.lastSeq !== null && body.seq > locked.lastSeq + MAX_SEQ_JUMP) throw seqTooHigh();

        const known = live.get(id, sessionId);
        const recordedAt = Date.parse(body.recordedAt);
        if (known && isLate(known, recordedAt)) return locked;
        const entry: LiveTrip = {
          arrivedAt: null,
          route: null,
          notice: null,
          refreshFailedAt: null,
          card: null,
          closure: null,
          ...known,
          position: positionOf(body),
          heading: known && !locked.stopArrived ? headingAfter(known, body, recordedAt) : null,
          recordedAt,
          older: null,
        };
        live.put(id, entry, sessionId);

        const now = clock();
        const judged = this.judge(locked, entry, body, now);
        job = judged.job;
        if (job) this.jobs.set(id, null);
        const { arrivedSeq } = judged;
        if (arrivedSeq !== undefined) {
          await tx.stop.updateMany({
            where: { tripId: id, seq: arrivedSeq },
            data: { arrivedBy: 'gps' },
          });
        }
        return tx.trip.update({
          where: { id },
          data: { lastSeq: body.seq, lastSampleAt: new Date(now), ...judged.data },
          include: WITH_STOPS,
        });
      });
    } catch (err) {
      if (job) this.jobs.delete(id);
      throw err;
    }
    if (!trip) {
      await retention.abandonOverdue(userId);
      assertActive(await this.find(db, userId, id));
      throw new Error('an overdue trip was not ended');
    }
    if (job) this.launch(job, owner, trip);
    return this.view(owner, trip, { knownRevision: body.routeRevision });
  }

  /** What one new sample changes. Runs while the trip row is locked. */
  private judge(
    trip: TripWithStops,
    entry: LiveTrip,
    sample: GpsSample,
    now: number,
  ): { data: Prisma.TripUpdateInput; job: Job | null; arrivedSeq?: number } {
    const busy = this.jobs.has(trip.id);
    const route = currentRoute(trip, entry);
    if (!route) {
      // Any accuracy will do: a rough start is better than no route.
      const wait = entry.refreshFailedAt !== null && now - entry.refreshFailedAt < REFRESH_RETRY_MS;
      return { data: { offRouteCount: 0 }, job: busy || wait ? null : 'refresh' };
    }
    if (entry.notice === 'refreshed') entry.notice = null; // said once, with the route
    if (sample.accuracyM > MAX_ACCURACY_M || trip.stopArrived) return { data: {}, job: null };

    const next = route.stops.find(({ seq }) => seq === trip.nextStopSeq);
    if (next && exactHaversineMeters(sample, next) <= ARRIVAL_M) {
      entry.notice = null;
      entry.heading = null;
      entry.arrivedAt = now;
      route.from = null; // "Continue" computes a new route, so it is no longer needed
      const data = { revision: { increment: 1 }, stopArrived: true, offRouteCount: 0 };
      return { data, job: null, arrivedSeq: next.seq };
    }
    // Also while a new route is computed: it may come too late, and until then this one counts.
    route.onRoute = isOnRoute(route, sample);
    if (route.onRoute) route.drivenM = drivenAfter(route, sample);
    if (busy) return { data: {}, job: null };

    if (route.onRoute) {
      if (entry.notice === 'reroute_failed') entry.notice = null;
      return { data: { offRouteCount: 0 }, job: null };
    }
    const offRouteCount = Math.min(trip.offRouteCount + 1, OFF_ROUTE_SAMPLES);
    const cooling =
      trip.lastRerouteAt !== null && now - trip.lastRerouteAt.getTime() < REROUTE_COOLDOWN_MS;
    if (offRouteCount < OFF_ROUTE_SAMPLES || cooling || trip.rerouteCount >= MAX_REROUTES) {
      return { data: { offRouteCount }, job: null };
    }
    // Counted before the call, so that failures cannot lead to more calls than the limits allow.
    entry.notice = null;
    const data = { offRouteCount, rerouteCount: { increment: 1 }, lastRerouteAt: new Date(now) };
    return { data, job: 'reroute' };
  }

  // ---- new routes ----

  private launch(job: Job, owner: Owner, trip: TripWithStops): void {
    const running = this.replaceRoute(job, owner, trip)
      .catch((err: unknown) => this.deps.logger.error({ err, job }, 'route job failed'))
      .finally(() => this.jobs.delete(trip.id));
    this.jobs.set(trip.id, running);
  }

  /**
   * The same stops in the same order: only the way there changes. Nothing changes when the trip has
   * moved on meanwhile, whether the route was found or not. For a reroute an arrival is enough: the
   * route would begin where the user no longer is. So is being back on the current route. A lost
   * route is needed at a stop too.
   */
  private async replaceRoute(
    job: Job,
    { userId, sessionId }: Owner,
    trip: TripWithStops,
  ): Promise<void> {
    const { db, live, clock } = this.deps;
    const start = live.get(trip.id, sessionId);
    if (!start) return; // the trip has just ended
    const from = start.position;
    const heading = job === 'reroute' ? start.heading : null;
    const stillKnown = () => live.get(trip.id, sessionId) !== undefined;
    const route = await this.findRoute(trip, trip.nextStopSeq, from, heading, stillKnown).catch(
      (err: unknown) => {
        if (err instanceof ProviderError || err instanceof AppError) return null;
        throw err;
      },
    );
    const computedAt = clock();
    await inTransaction(db, async (tx) => {
      const [locked] = await lockedTrips(tx, userId, trip.id);
      const entry = live.get(trip.id, sessionId);
      const outdated =
        locked?.status !== 'active' ||
        locked.routeRevision !== trip.routeRevision ||
        locked.nextStopSeq !== trip.nextStopSeq ||
        (job === 'reroute' && locked.stopArrived);
      if (outdated || !entry) return;
      const current = currentRoute(locked, entry);
      if (job === 'reroute' && current?.onRoute) {
        await tx.trip.update({ where: { id: trip.id }, data: { offRouteCount: 0 } });
        return;
      }
      if (!route) {
        entry.notice = job === 'reroute' ? 'reroute_failed' : 'refresh_failed';
        if (job === 'refresh') entry.refreshFailedAt = computedAt;
        return;
      }
      const revision = trip.routeRevision + 1;
      const next = liveRoute(locked, locked.nextStopSeq, route, { revision, from, computedAt });
      if (locked.stopArrived) {
        next.from = null;
        entry.arrivedAt ??= computedAt; // not known after a restart
      }
      if (job === 'reroute' && current) {
        // Both at the same moment, so that only the new route can make a difference.
        const statusOn = (live: LiveRoute) =>
          timingOf(locked, live, null, computedAt).deadline?.status;
        next.worseAfterReroute = isWorse(statusOn(next), statusOn(current));
      }
      await tx.trip.update({
        where: { id: trip.id },
        data: { routeRevision: revision, offRouteCount: 0 },
      });
      entry.route = next;
      entry.notice = job === 'reroute' ? 'rerouted' : 'refreshed';
      entry.refreshFailedAt = null;
    });
  }

  /** With a direction first, when there is one. Only "no route" is asked again, without it. */
  async findRoute(
    trip: TripWithStops,
    fromSeq: number,
    from: LatLng,
    heading: number | null,
    stillKnown: () => boolean,
    signal?: AbortSignal,
  ): Promise<Route> {
    if (heading === null) return this.computeRoute(trip, fromSeq, from, undefined, signal);
    try {
      return await this.computeRoute(trip, fromSeq, from, heading, signal);
    } catch (err) {
      const noRoute = err instanceof AppError && err.code === 'no_route';
      // A position that was cleared meanwhile is not sent again.
      if (!noRoute || !stillKnown()) throw err;
      return this.computeRoute(trip, fromSeq, from, undefined, signal);
    }
  }

  /**
   * `through`: points on the way to a stop, for a way round a closed road. The route then says where
   * it makes a U-turn.
   */
  async computeRoute(
    trip: TripWithStops,
    fromSeq: number,
    from: LatLng,
    heading?: number,
    signal?: AbortSignal,
    through: readonly Through[] = [],
  ): Promise<Route> {
    const points = trip.stops
      .filter(({ seq }) => seq >= fromSeq)
      .map(({ providerPlaceId }) => ({ placeId: providerPlaceId }));
    const before = (leg: number) =>
      through.flatMap((t) => (t.leg === leg ? [{ location: t.point, via: true as const }] : []));
    const legs = points.length;
    const destination = points.pop();
    if (!destination) throw new Error('a trip needs a destination');
    const origin: RouteOrigin = { location: { lat: from.lat, lng: from.lng } };
    if (heading !== undefined) origin.heading = heading;
    const route = await this.deps.maps.computeRoute(
      {
        origin,
        intermediates: [
          ...points.flatMap((point, leg) => [...before(leg), point]),
          ...before(legs - 1),
        ],
        destination,
        ...(trip.avoidTolls && { avoidTolls: true }),
        ...(through.length > 0 && { uTurns: true }),
      },
      signal,
    );
    if (!route) throw new AppError(422, 'no_route', 'No driving route connects these places');
    // Without them no arrival could ever be noticed.
    if (route.legEnds?.length !== legs) throw new ProviderInvalidResponse(true);
    return route;
  }

  // ---- stops ----

  /**
   * The user says so, where GPS does not: the same state as an arrival by GPS. `stopId` is the stop
   * they saw. When another one was put before it meanwhile, its number belongs to that one.
   */
  async arrive(owner: Owner, id: string, seq: number, stopId: string): Promise<NavigationView> {
    await this.deps.retention.abandonOverdue(owner.userId);
    const trip = await inTransaction(this.deps.db, async (tx) => {
      const locked = await this.lock(tx, owner.userId, id);
      assertActive(locked);
      if (locked.stops.find((stop) => stop.seq === seq)?.id !== stopId) throw notNext();
      if (seq < locked.nextStopSeq || (seq === locked.nextStopSeq && locked.stopArrived)) {
        return locked; // a repeat
      }
      if (seq !== locked.nextStopSeq) throw notNext();
      const entry = this.deps.live.get(id, owner.sessionId);
      if (entry) {
        entry.heading = null; // all as in an arrival by GPS
        entry.arrivedAt = this.deps.clock();
        if (entry.route) entry.route.from = null;
      }
      await tx.stop.updateMany({ where: { tripId: id, seq }, data: { arrivedBy: 'user' } });
      return tx.trip.update({
        where: { id },
        data: { revision: { increment: 1 }, stopArrived: true, offRouteCount: 0 },
        include: WITH_STOPS,
      });
    });
    return this.view(owner, trip, { lookUpName: true });
  }

  /**
   * Continue: the stop is done, and the rest of the trip gets a route from here. The number is
   * enough here: no stop is added while the user is at one, or before one that is done.
   */
  async completeStop(owner: Owner, id: string, seq: number): Promise<NavigationView> {
    const { db, live, clock } = this.deps;
    const { userId, sessionId } = owner;
    await this.deps.retention.abandonOverdue(userId);
    const trip = await this.find(db, userId, id);
    if (!needsContinue(trip, seq)) return this.view(owner, trip, { lookUpName: true });
    const from = live.get(id, sessionId)?.position;
    if (!from) {
      const message = 'Waiting for your location. Try again in a moment';
      throw new AppError(409, 'location_required', message, undefined, true);
    }
    const route = await this.computeRoute(trip, seq + 1, from);
    const computedAt = clock();
    const updated = await inTransaction(db, async (tx) => {
      const locked = await this.lock(tx, userId, id);
      if (!needsContinue(locked, seq)) return locked; // another Continue was faster
      const revision = locked.routeRevision + 1;
      const entry = live.get(id, sessionId);
      if (entry) {
        entry.route = liveRoute(locked, seq + 1, route, { revision, from, computedAt });
        entry.heading = null;
        entry.arrivedAt = null;
        entry.notice = null;
        entry.refreshFailedAt = null;
      }
      return tx.trip.update({
        where: { id },
        data: {
          revision: { increment: 1 },
          routeRevision: revision,
          nextStopSeq: seq + 1,
          stopArrived: false,
          offRouteCount: 0,
        },
        include: WITH_STOPS,
      });
    });
    return this.view(owner, updated, { lookUpName: true });
  }

  // ---- the view ----

  async get(owner: Owner, id: string): Promise<NavigationView> {
    await this.deps.retention.abandonOverdue(owner.userId);
    await this.find(this.deps.db, owner.userId, id); // ownership before any waiting
    const job = this.jobs.get(id);
    if (job) {
      const stop = new AbortController();
      const timeout = sleep(VIEW_WAIT_MS, undefined, { signal: stop.signal }).catch(
        () => undefined,
      );
      await Promise.race([job, timeout]);
      stop.abort();
    }
    return this.view(owner, await this.find(this.deps.db, owner.userId, id), { lookUpName: true });
  }

  private async view(
    owner: Owner,
    trip: TripWithStops,
    { knownRevision, lookUpName }: { knownRevision?: number; lookUpName?: boolean },
  ): Promise<NavigationView> {
    const { live, names, clock } = this.deps;
    const { sessionId } = owner;
    const active = trip.status === 'active';
    const stop = active ? trip.stops.find(({ seq }) => seq === trip.nextStopSeq) : undefined;
    let name: string | null = null;
    if (stop) {
      const found = lookUpName
        ? (await names.lookUp([stop.providerPlaceId], sessionId))[0]
        : names.cached(stop.providerPlaceId, sessionId);
      name = found?.name ?? null;
    }
    const busy = active && this.jobs.has(trip.id);
    if (active && !busy) this.onView?.(owner, trip);
    // Read last, after everything that waits, so that the parts belong together.
    const entry = active ? live.get(trip.id, sessionId) : undefined;
    const route = entry && currentRoute(trip, entry);
    const offRoute = active && trip.offRouteCount >= OFF_ROUTE_SAMPLES;
    const now = clock();
    const display = active ? deadlineDisplay(trip, now) : null;
    const arrivedAt = trip.stopArrived ? (entry?.arrivedAt ?? now) : null;
    const timing = route && timingOf(trip, route, arrivedAt, now);
    return {
      tripId: trip.id,
      status: trip.status,
      ...this.deps.retention.endOf(trip),
      revision: trip.revision,
      timeZone: trip.timezone,
      lastSeq: trip.lastSeq,
      routeRevision: trip.routeRevision,
      ...(route &&
        route.revision !== knownRevision && {
          route: {
            revision: route.revision,
            encodedPolyline: route.route.encodedPolyline,
            distanceMeters: route.route.distanceMeters,
            source: route.route.source,
            stops: [...route.stops],
          },
        }),
      waitingForLocation: active && !route && !busy,
      position: entry?.position ?? null,
      nextStop: stop
        ? {
            id: stop.id,
            seq: stop.seq,
            kind: stop.kind,
            category: stop.category,
            label: stop.userLabel,
            name,
          }
        : null,
      arrived: active && trip.stopArrived,
      stopsLeft: active ? trip.stops.length - trip.nextStopSeq : 0,
      stopCount: trip.stops.length,
      arrivedBy: arrivedBy(trip),
      offRoute,
      rerouting: busy,
      reroutingPaused: offRoute && !busy && trip.rerouteCount >= MAX_REROUTES,
      notice: entry?.notice ?? null,
      eta: timing?.eta ?? null,
      deadline:
        display && route
          ? {
              display,
              status: timing?.deadline?.status ?? 'unresolvable_time',
              marginMinutes: timing?.deadline?.marginMinutes ?? null,
              worseAfterReroute: route.worseAfterReroute,
            }
          : null,
      ...(entry?.closure && { closure: closureView(entry.closure, route ?? null, trip) }),
    };
  }

  // ---- rows ----

  private async find(db: Db, userId: string, id: string): Promise<TripWithStops> {
    const trip = isUuid(id)
      ? await db.trip.findFirst({ where: { id, userId }, include: WITH_STOPS })
      : null;
    if (!trip) throw tripNotFound();
    return trip;
  }

  private async lock(tx: Tx, userId: string, id: string): Promise<TripWithStops> {
    const [trip] = isUuid(id) ? await lockedTrips(tx, userId, id) : [];
    if (!trip) throw tripNotFound();
    return trip;
  }
}

export const WITH_STOPS = { stops: { orderBy: { seq: 'asc' } } } as const;

/** Read after the lock was granted, so a change by the transaction we waited for is seen. */
export async function lockedTrips(tx: Tx, userId: string, id: string): Promise<TripWithStops[]> {
  await tx.$queryRaw`
    SELECT id FROM trips WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`;
  return tx.trip.findMany({ where: { id, userId }, include: WITH_STOPS });
}

async function activeTripOf(db: Db | Tx, userId: string): Promise<string | null> {
  const active = await db.trip.findFirst({
    where: { userId, status: 'active' },
    select: { id: true },
  });
  return active?.id ?? null;
}

function assertCanStart(trip: Trip, activeId: string | null): void {
  if (trip.status !== 'confirmed') throw invalidTransition(trip.status);
  if (activeId) {
    const message = 'Another trip is active. End it before you start this one';
    throw new AppError(409, 'another_trip_active', message, undefined, undefined, activeId);
  }
}

export function assertActive(trip: Trip): void {
  if (trip.status !== 'active') {
    throw new AppError(409, 'trip_not_active', `This trip is ${trip.status}, not active`);
  }
}

function invalidTransition(status: TripStatus): AppError {
  return new AppError(409, 'invalid_transition', `This cannot be done: the trip is ${status}`);
}

function seqTooHigh(): AppError {
  const message = `Must be at most ${MAX_SEQ_JUMP} above the last one`;
  return new AppError(400, 'validation_error', 'Request body is invalid', [
    { path: 'seq', message },
  ]);
}

const notNext = () => new AppError(409, 'stop_not_next', 'This is not the next stop');

/** False for a repeat. Throws when this stop cannot be completed. */
function needsContinue(trip: TripWithStops, seq: number): boolean {
  assertActive(trip);
  if (seq < trip.nextStopSeq) return false;
  if (seq > trip.nextStopSeq) throw notNext();
  if (seq === trip.stops.length - 1) {
    throw new AppError(409, 'invalid_transition', 'The destination ends the trip: complete it');
  }
  if (!trip.stopArrived) {
    throw new AppError(409, 'stop_not_arrived', 'You have not arrived at this stop yet');
  }
  return true;
}

const transition = ({ id, status, revision }: Trip): TripTransition => ({
  tripId: id,
  status,
  revision,
});

const positionOf = ({ lat, lng, accuracyM }: GpsSample) => ({ lat, lng, accuracyM });

/**
 * Measured before the last accepted sample, so it says nothing about where the user is now. Counts
 * such samples, because a device clock that was set back makes every new one look like this.
 */
function isLate(live: LiveTrip, recordedAt: number): boolean {
  if (recordedAt >= live.recordedAt) return false;
  const rises = live.older !== null && recordedAt > live.older.recordedAt;
  live.older = { count: rises && live.older ? live.older.count + 1 : 1, recordedAt };
  return live.older.count < CLOCK_CHANGED_SAMPLES;
}

/**
 * The direction after a new sample, from the one before it to this one. A sample that says nothing
 * keeps the last direction. A device clock that was changed (see `isLate`) clears it.
 */
function headingAfter(last: LiveTrip, sample: GpsSample, recordedAt: number): number | null {
  if (recordedAt < last.recordedAt) return null;
  const poor = (at: Position) => at.accuracyM > MAX_ACCURACY_M;
  if (poor(last.position) || poor(sample)) return last.heading;
  if (exactHaversineMeters(last.position, sample) < MIN_MOVE_M) return last.heading;
  return headingDegrees(last.position, sample);
}

/** The route in memory, when it is the one the database speaks of. */
export function currentRoute(trip: Trip, { route }: LiveTrip): LiveRoute | null {
  return route?.revision === trip.routeRevision ? route : null;
}

function isOnRoute(live: LiveRoute, point: LatLng): boolean {
  if (distanceToPathMeters(point, live.path) <= OFF_ROUTE_M) {
    live.from = null; // no longer needed, so not kept
    return true;
  }
  const first = live.path[0];
  return (
    live.from !== null &&
    first !== undefined &&
    distanceToPathMeters(point, [live.from, first]) <= OFF_ROUTE_M
  );
}

export function liveRoute(
  trip: TripWithStops,
  fromSeq: number,
  route: Route,
  at: { revision: number; from: LatLng; computedAt: number },
): LiveRoute {
  const ahead = trip.stops.filter(({ seq }) => seq >= fromSeq);
  const path = decodePolyline(route.encodedPolyline);
  const track = trackOf(path);
  const stops = ahead.flatMap(({ seq }, i) => {
    const end = route.legEnds?.[i];
    return end ? [{ seq, ...end }] : [];
  });
  return {
    revision: at.revision,
    route,
    path,
    from: at.from,
    stops,
    track,
    legEndM: stopsAlong(track, stops.slice(0, 1))[0] ?? 0,
    drivenM: 0,
    onRoute: false,
    worseAfterReroute: false,
  };
}

/**
 * How far the user is after a position on the route. Only the stretch ahead is searched, so a place
 * that the route passes twice is not taken for the earlier or a much later one.
 */
function drivenAfter({ track, drivenM, legEndM }: LiveRoute, sample: GpsSample): number {
  const before = { along: drivenM, last: null, distance: 0 };
  return advance(track, before, sample, legEndM)?.along ?? drivenM;
}

/**
 * The ETA and the deadline at this moment. Off the route nothing more counts as driven, so the
 * arrival moves with the clock. At the destination it is the moment the user got there.
 */
export function timingOf(
  trip: TripWithStops,
  { route, drivenM, legEndM }: LiveRoute,
  arrivedAt: number | null,
  now: number,
): { eta: NavigationEta; deadline: DeadlineResult | null } {
  const stops = trip.stops.filter(({ seq, kind }) => seq >= trip.nextStopSeq && kind === 'stop');
  const driven = arrivedAt !== null ? 1 : legEndM > 0 ? Math.min(1, drivenM / legEndM) : 0;
  const driving = drivingLeft(route, driven);
  const next = arrivedAt === null ? nextStopEta(now, route, driven, legEndM - drivenM) : null;
  let final: FinalEta;
  if (arrivedAt === null) final = etaOf(now, driving, stops);
  else if (stops.length === 0) final = etaOf(arrivedAt, 0, []);
  else final = etaAtStop(arrivedAt, now, driving, stops);
  const eta: NavigationEta = { ...final, next };
  const { deadlineAt, timezone } = trip;
  return {
    eta,
    deadline: deadlineAt && deadlineStatus(deadlineAt.getTime(), eta, driving, timezone),
  };
}

/** At the next stop while the user is there, at the destination once the trip is completed. */
function arrivedBy(trip: TripWithStops): NavigationView['arrivedBy'] {
  const at =
    trip.status === 'active' && trip.stopArrived
      ? trip.stops.find(({ seq }) => seq === trip.nextStopSeq)
      : trip.status === 'completed'
        ? trip.stops.at(-1)
        : undefined;
  if (at?.arrivedBy === 'gps') return 'location';
  if (at?.arrivedBy === 'user') return 'manual';
  return null;
}
