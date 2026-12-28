// Server-issued references (D13) over an in-memory TTL cache of provider content (D15).
// Clients hold opaque refs; names, addresses, coordinates and polylines live only here and in
// responses, never in Postgres.
import type { Category } from '@wayfinder/shared';
import type { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import type { Place, Route } from '../maps/types.js';
import { SessionStore } from './sessionStore.js';

const TTL_MS = 30 * 60_000;
const MAX_PER_SESSION = 500;
const MAX_TOTAL = 50_000;

/** How a place was found. It names the place in our own data, where provider names may not go. */
export interface FoundBy {
  /** What the user typed to find it. Never text from the model or the provider. */
  userText?: string;
  /** The category search that returned it, after verification. */
  category?: Category;
}

/** The trip a route was computed for, in terms that may be stored (D15). */
export interface PlannedTrip {
  originLabel: string;
  /** Travel order; the last one is the destination. */
  stops: readonly { placeId: string; category: Category | null; label: string }[];
  etaIso: string;
  /** The provider was asked to avoid tolls. Every later route of the trip asks again. */
  avoidTolls?: boolean;
}

type Content =
  | { kind: 'place'; value: Place; foundBy: FoundBy }
  | { kind: 'route'; value: Route; trip: PlannedTrip | undefined; fromGps: boolean };

export class RefStore {
  private readonly entries: SessionStore<Content>;

  constructor(
    opts: { clock?: Clock; ttlMs?: number; maxPerSession?: number; maxTotal?: number } = {},
  ) {
    this.entries = new SessionStore({
      clock: opts.clock,
      ttlMs: opts.ttlMs ?? TTL_MS,
      maxPerSession: opts.maxPerSession ?? MAX_PER_SESSION,
      maxTotal: opts.maxTotal ?? MAX_TOTAL,
    });
  }

  issuePlace(value: Place, sessionId: string, foundBy: FoundBy = {}): string {
    return this.entries.add('pl_', { kind: 'place', value, foundBy }, sessionId);
  }

  /** `fromGps`: the route begins at the position of the user, so its line shows it. */
  issueRoute(value: Route, sessionId: string, trip?: PlannedTrip, fromGps = false): string {
    return this.entries.add('rt_', { kind: 'route', value, trip, fromGps }, sessionId);
  }

  resolvePlace(ref: string, sessionId: string): Place {
    const content = this.entries.find(ref, sessionId);
    if (content?.kind !== 'place') throw refNotFound();
    return content.value;
  }

  resolveRoute(ref: string, sessionId: string): Route {
    const content = this.entries.find(ref, sessionId);
    if (content?.kind !== 'route') throw refNotFound();
    return content.value;
  }

  foundBy(ref: string, sessionId: string): FoundBy {
    const content = this.entries.find(ref, sessionId);
    if (content?.kind !== 'place') throw refNotFound();
    return content.foundBy;
  }

  resolveTrip(routeRef: string, sessionId: string): { route: Route; trip: PlannedTrip } {
    const content = this.entries.find(routeRef, sessionId);
    if (content?.kind !== 'route' || !content.trip) throw refNotFound();
    return { route: content.value, trip: content.trip };
  }

  /** Places stay, and routes that begin at a place. */
  forgetGpsRoutes(sessionId: string): void {
    this.entries.forget(sessionId, (content) => content.kind === 'route' && content.fromGps);
  }

  close(sessionId: string): void {
    this.entries.close(sessionId);
  }

  sweep(): void {
    this.entries.sweep();
  }

  /** Entries held, expired ones included until swept. */
  get size(): number {
    return this.entries.size;
  }
}

/** One result for unknown, foreign, expired and wrong-kind refs, so nothing leaks. */
export function refNotFound(): AppError {
  return new AppError(404, 'ref_not_found', 'This reference is unknown or has expired');
}
