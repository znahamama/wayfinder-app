// Names re-fetched for trip history (D15). In memory only, with a TTL, and separate for every
// session: one user's lookups are never served to another.
import type { Clock } from '../clock.js';
import type { PlaceName } from '../maps/types.js';
import { SessionStore } from './sessionStore.js';

const TTL_MS = 30 * 60_000;
const MAX_PER_SESSION = 500;
const MAX_TOTAL = 50_000;

export class PlaceNameCache {
  private readonly names: SessionStore<PlaceName>;

  constructor(opts: { clock?: Clock } = {}) {
    this.names = new SessionStore({
      clock: opts.clock,
      ttlMs: TTL_MS,
      maxPerSession: MAX_PER_SESSION,
      maxTotal: MAX_TOTAL,
    });
  }

  get(placeId: string, sessionId: string): PlaceName | undefined {
    return this.names.find(cacheKey(placeId, sessionId), sessionId);
  }

  set(placeId: string, name: PlaceName, sessionId: string): void {
    this.names.put(cacheKey(placeId, sessionId), name, sessionId);
  }

  forget(sessionId: string): void {
    this.names.forget(sessionId);
  }

  close(sessionId: string): void {
    this.names.close(sessionId);
  }

  sweep(): void {
    this.names.sweep();
  }
}

function cacheKey(placeId: string, sessionId: string): string {
  return `${sessionId}:${placeId}`;
}
