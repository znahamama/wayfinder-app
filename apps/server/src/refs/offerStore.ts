// What the user was really offered. A selection counts only if it names an offer made to this
// session, for the same request text and slot, that contained the ref.
import { createHash } from 'node:crypto';
import type { Selection } from '@wayfinder/shared';
import type { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import { tokens } from '../ai/grounding.js';
import { SessionStore } from './sessionStore.js';

const TTL_MS = 15 * 60_000;
const MAX_PER_SESSION = 50;
const MAX_TOTAL = 10_000;

interface Offer {
  refs: readonly string[];
  requestKey: string;
  /** When the request was first made. "In 20 minutes" counts from then, also after the choice. */
  askedAtMs: number;
}

/** The user's verified choices. */
export interface Chosen {
  destination?: string;
  /** When the request was made that the choice belongs to. */
  askedAtMs?: number;
}

export class OfferStore {
  private readonly offers: SessionStore<Offer>;

  constructor(opts: { clock?: Clock; maxPerSession?: number; maxTotal?: number } = {}) {
    this.offers = new SessionStore({
      clock: opts.clock,
      ttlMs: TTL_MS,
      maxPerSession: opts.maxPerSession ?? MAX_PER_SESSION,
      maxTotal: opts.maxTotal ?? MAX_TOTAL,
    });
  }

  create(refs: readonly string[], text: string, sessionId: string, askedAtMs: number): string {
    const offer = { refs: [...refs], requestKey: requestKey(text), askedAtMs };
    return this.offers.add('of_', offer, sessionId);
  }

  /**
   * Throws the same 400 whatever is wrong with a selection. Only destinations are ever offered:
   * stops are chosen by the solver (D17), so a selection for a stop matches nothing.
   */
  resolve(selections: readonly Selection[], text: string, sessionId: string): Chosen {
    const key = requestKey(text);
    let destination: string | undefined;
    let askedAtMs: number | undefined;
    for (const { offerId, slot, ref } of selections) {
      const offer = this.offers.find(offerId, sessionId);
      const matches = offer?.requestKey === key && offer.refs.includes(ref);
      if (slot !== 'destination' || !matches || destination !== undefined) {
        throw invalidSelection();
      }
      destination = ref;
      askedAtMs = offer.askedAtMs;
    }
    return { destination, askedAtMs };
  }

  close(sessionId: string): void {
    this.offers.close(sessionId);
  }

  sweep(): void {
    this.offers.sweep();
  }
}

function invalidSelection(): AppError {
  return new AppError(400, 'invalid_selection', 'This choice is no longer valid, please ask again');
}

/** The same request, whatever its case, spacing or punctuation. */
function requestKey(text: string): string {
  return createHash('sha256').update(tokens(text).join(' ')).digest('base64url');
}
