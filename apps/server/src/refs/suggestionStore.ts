// What the user may pick from a list of suggestions. A store of its own, so that typing never pushes
// out the places a user already has. It holds the place ID and what the user typed, never the texts
// of the provider.
import type { Clock } from '../clock.js';
import { refNotFound } from './refStore.js';
import { SessionStore } from './sessionStore.js';

const TTL_MS = 5 * 60_000;
/** The lists of the last 20 requests. */
const MAX_PER_SESSION = 100;
const MAX_TOTAL = 10_000;

export interface Suggested {
  placeId: string;
  /** What the user had typed when it was suggested. */
  typed: string;
  /** Of the typing session. A pick must name the same one. */
  sessionToken: string;
}

export class SuggestionStore {
  private readonly suggestions: SessionStore<Suggested>;

  constructor(opts: { clock?: Clock } = {}) {
    this.suggestions = new SessionStore({
      clock: opts.clock,
      ttlMs: TTL_MS,
      maxPerSession: MAX_PER_SESSION,
      maxTotal: MAX_TOTAL,
    });
  }

  issue(suggested: Suggested, sessionId: string): string {
    return this.suggestions.add('sg_', suggested, sessionId);
  }

  /** One 404 for unknown, expired and foreign refs and for another token, so nothing leaks. */
  resolve(ref: string, sessionToken: string, sessionId: string): Suggested {
    const found = this.suggestions.find(ref, sessionId);
    if (found?.sessionToken !== sessionToken) throw refNotFound();
    return found;
  }

  close(sessionId: string): void {
    this.suggestions.close(sessionId);
  }

  sweep(): void {
    this.suggestions.sweep();
  }
}
