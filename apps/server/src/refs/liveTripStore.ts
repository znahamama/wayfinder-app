// What navigation holds in memory for each active trip: its route (provider content, D15) and the
// user's latest GPS position with the direction of travel, which are never written to Postgres or to
// a log. One position per trip, no trail, and until the user has joined the route the place where it
// began. For the ETA also how many metres of the route are driven, and when the user got to the stop
// they are at. An entry expires 30 minutes after the last sample. Single process: a restart or a
// second instance does not have it, and the next sample computes the route again.
import type {
  ClosureSource,
  Detour,
  ProposalRef,
  RouteNotice,
  Track,
  TripChange,
} from '@wayfinder/shared';
import type { Clock } from '../clock.js';
import type { LatLng, Place, Route } from '../maps/types.js';
import type { Through } from '../services/closureDetour.js';
import type { Span } from '../services/closureGeometry.js';
import { SessionStore } from './sessionStore.js';

const TTL_MS = 30 * 60_000;
const MAX_PER_SESSION = 5;
const MAX_TOTAL = 10_000;

export interface Position extends LatLng {
  accuracyM: number;
}

export interface LiveRoute {
  revision: number;
  route: Route;
  path: readonly LatLng[];
  /**
   * Where the user was when it was computed: up to its first point, that line counts as route.
   * Null once the user has been within reach of the route itself, or has arrived at a stop.
   */
  from: LatLng | null;
  stops: readonly { seq: number; lat: number; lng: number }[];
  /** The path with its distances, and where on it the next stop is, in metres. */
  track: Track;
  legEndM: number;
  /** Metres of the way to the next stop that are driven, for the ETA. It never goes down. */
  drivenM: number;
  /** The latest accurate position was on this route. False until there is one. */
  onRoute: boolean;
  /** The reroute that brought this route made the deadline status worse. */
  worseAfterReroute: boolean;
}

/** A way round that the user was shown, and what it was computed for. */
export interface DetourOffer {
  proposalId: string;
  proposal: ProposalRef;
  detour: Detour;
  changed?: string;
  /** Confirming asks for the route through the same points again. */
  through: readonly Through[];
  /** Where it turns off the route it was compared with, in metres from the start of that route. */
  leavesAtM: number;
  /** That route. */
  routeRevision: number;
}

export type ClosureDecision =
  | { kind: 'open' | 'searching' | 'kept' | 'taken' }
  | { kind: 'offered'; offer: DetourOffer }
  | { kind: 'none'; message: string; tooLate: boolean }
  | { kind: 'failed'; message: string };

/** A closed road. Where it is and its notice are not stored anywhere else (D15). */
export interface LiveClosure {
  id: string;
  source: ClosureSource;
  notice: string | null;
  reportedAt: number;
  closed: readonly LatLng[];
  /** So many times a way round was looked for. */
  searches: number;
  decision: ClosureDecision;
  /** The trip and the route that the last search was for. */
  searchedFor: { revision: number; routeRevision: number } | null;
  /** Where the route with this revision goes through it, so that it is worked out once. */
  on: { routeRevision: number; spans: readonly Span[] } | null;
}

export interface LiveTrip {
  position: Position;
  /** The direction of travel in whole degrees, 0 to 359. Null until it is known. Used by a reroute. */
  heading: number | null;
  /** When the device measured it, by its own clock. Compared with its other times only. */
  recordedAt: number;
  /** Samples in a row that were measured earlier than that, each later than the one before. */
  older: { count: number; recordedAt: number } | null;
  /** When the user got to the stop they are at. Null while driving. */
  arrivedAt: number | null;
  route: LiveRoute | null;
  notice: RouteNotice | null;
  /** When computing a lost route again last failed. */
  refreshFailedAt: number | null;
  /** The added stop that was proposed last, as the user saw it. Compared when they confirm it. */
  card: { proposalId: string; place: Place; change: TripChange } | null;
  closure: LiveClosure | null;
}

export class LiveTripStore {
  private readonly trips: SessionStore<LiveTrip>;

  constructor(opts: { clock?: Clock } = {}) {
    this.trips = new SessionStore({
      clock: opts.clock,
      ttlMs: TTL_MS,
      maxPerSession: MAX_PER_SESSION,
      maxTotal: MAX_TOTAL,
    });
  }

  get(tripId: string, sessionId: string): LiveTrip | undefined {
    return this.trips.find(tripId, sessionId);
  }

  /** Call it for a new sample only: this is what starts the 30 minutes again. */
  put(tripId: string, live: LiveTrip, sessionId: string): void {
    this.trips.put(tripId, live, sessionId);
  }

  /** Returns the session that navigated it. */
  remove(tripId: string): string | undefined {
    return this.trips.remove(tripId);
  }

  forget(sessionId: string): void {
    this.trips.forget(sessionId);
  }

  close(sessionId: string): void {
    this.trips.close(sessionId);
  }

  sweep(): void {
    this.trips.sweep();
  }

  /** Entries held, expired ones included until swept. */
  get size(): number {
    return this.trips.size;
  }
}
