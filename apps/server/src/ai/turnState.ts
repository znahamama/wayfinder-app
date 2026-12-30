// Everything the server remembers during one turn. The model cannot read or change it directly.
import type { Candidate } from '@wayfinder/shared';
import { canonicalJson } from '../canonicalJson.js';
import { providerFailure } from '../errors.js';
import { ProviderError } from '../maps/errors.js';
import type { Chosen } from '../refs/offerStore.js';
import type { Budget, Operations } from '../services/solve.js';
import { MAX_VERIFICATIONS } from '../solver/types.js';
import { EarlyWork } from './earlyWork.js';
import { MAX_PROVIDER_FAILURES } from './limits.js';
import type { SearchEvidence } from './templates.js';
import { refsIn, type Intent, type ToolCall } from './tools/definitions.js';

/** The first attempt and two retries. */
const MAX_ATTEMPTS = 3;

/** Operations that are about routes, by their keys. The solver's own one fails with any of them. */
const ABOUT_ROUTES = /^(?:route|matrix|verify|without|again|nearer|solve_constraints):/;

/** An operation inside a tool has no attempts left. */
export class RetryLimit extends Error {}

export class TurnState implements Operations {
  intent: Intent | null = null;
  /** The candidates of the latest destination search, by ref. */
  readonly destinations = new Map<string, Candidate>();
  /** Those that match the user's words best. Only a single one can be the destination. */
  bestDestinations: readonly string[] = [];
  /** Set when the destination is one that the user saved under this word of theirs. */
  usualDestination: { ref: string; name: string } | undefined;
  /** How many entries the latest search merged into another one for the same place. */
  mergedDuplicates = 0;
  /** Result count of the latest successful search. Absent means not searched successfully. */
  private destinationCount: number | undefined;
  private readonly attempts = new Map<string, number>();
  /** Operations whose latest attempt failed, with the error code. */
  private readonly failed = new Map<string, string>();
  /** Results of provider operations that succeeded, so that a retry repeats only what failed. */
  private readonly done = new Map<string, unknown>();
  /** Provider operations of the solver that have not finished, so that nobody starts them twice. */
  private readonly running = new Map<string, Promise<unknown>>();
  /** The solver's work for the latest settled request, started before the solver. */
  private early: EarlyWork | undefined;
  /** Requests that early work or the solver has begun. Early work is only ever a first attempt. */
  private readonly begun = new Set<string>();
  /** By the place ID of the destination: another one starts with none of its plans checked. */
  private readonly verifications = new Map<string, number>();
  /** Verifications that failed at the provider and were not repeated with success. */
  readonly unverified = new Map<string, ProviderError>();

  private startReminded = false;
  private placeReminded = false;
  /** Set by the loop after each reply: there are replies and time for a new record and the solver. */
  canRecordAgain = false;
  private outages = 0;

  constructor(
    readonly chosen: Chosen,
    /** The user's words for the start, when they name the one that is already set. */
    readonly namedStart?: string,
  ) {}

  /**
   * True once, when the model should know that the start it misses is set. A turn always has one, also
   * when the user's words for it could not be read.
   */
  remindOfStart(): boolean {
    if (this.startReminded) return false;
    this.startReminded = true;
    return true;
  }

  /** True once: a place that the record leaves out is sent back a single time, and noted after that. */
  remindOfPlace(): boolean {
    if (this.placeReminded || !this.canRecordAgain) return false;
    this.placeReminded = true;
    return true;
  }

  setDestinations(candidates: readonly Candidate[], best: readonly Candidate[]): void {
    this.destinations.clear();
    for (const candidate of candidates) this.destinations.set(candidate.ref, candidate);
    this.bestDestinations = best.map(({ ref }) => ref);
    this.destinationCount = candidates.length;
  }

  /** Issued by the server in this turn, or chosen by the user from a real offer. */
  isKnownRef(ref: string): boolean {
    return this.destinations.has(ref) || ref === this.chosen.destination;
  }

  /** The user's choice, or the only best match. */
  get destination(): string | undefined {
    if (this.chosen.destination) return this.chosen.destination;
    return this.bestDestinations.length === 1 ? this.bestDestinations[0] : undefined;
  }

  /** True when Google was unavailable so often that the turn must end, whatever was asked. */
  outageEndsTurn(): boolean {
    this.outages += 1;
    return this.outages >= MAX_PROVIDER_FAILURES;
  }

  // ---- attempts per operation ----

  /** Counts an attempt. False when the operation has none left. */
  startAttempt(key: string): boolean {
    const used = this.attempts.get(key) ?? 0;
    if (used >= MAX_ATTEMPTS) return false;
    this.attempts.set(key, used + 1);
    return true;
  }

  /** Only a success of the same operation clears its failure. */
  finishAttempt(key: string, errorCode: string | undefined): void {
    if (errorCode === undefined) this.failed.delete(key);
    else this.failed.set(key, errorCode);
  }

  /** One provider operation of the solver. Keys hold place IDs, so they stay on the server. */
  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.done.has(key)) return this.done.get(key) as T;
    const running = this.running.get(key);
    if (running) return running as Promise<T>;
    if (!this.startAttempt(key)) throw new RetryLimit();
    const early = this.early?.takeCall(key) as Promise<T> | undefined;
    const attempt = this.attempt(key, early ? () => early : work);
    this.running.set(key, attempt);
    try {
      return await attempt;
    } finally {
      this.running.delete(key);
    }
  }

  private async attempt<T>(key: string, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      this.done.set(key, result);
      this.finishAttempt(key, undefined);
      return result;
    } catch (err) {
      this.finishAttempt(
        key,
        err instanceof ProviderError ? providerFailure(err).body.error.code : 'failed',
      );
      throw err;
    }
  }

  poolsAt(nowMs: number): number {
    return this.early?.takePreparedAt() ?? nowMs;
  }

  // ---- work before the solver ----

  /**
   * After each reply: `request` is what the solver would plan now, if that is settled. Work for
   * anything else is cancelled. Returns the operations for new early work, or nothing when this
   * request has been begun before.
   */
  settle(request: string | undefined, turn: Budget): EarlyWork | undefined {
    this.dropOther(request);
    if (request === undefined || this.begun.has(request)) return undefined;
    this.begun.add(request);
    this.early = new EarlyWork(request, turn);
    return this.early;
  }

  /** The solver begins, and takes over what was started for the same request. */
  beginSolve(request: string): void {
    this.dropOther(request);
    this.begun.add(request);
    this.early?.close();
  }

  private dropOther(request: string | undefined): void {
    if (!this.early || this.early.request === request) return;
    this.early.cancel();
    this.early = undefined;
  }

  takeVerification(key: string, destinationId: string): boolean {
    if (this.done.has(key)) return true; // known already, so nothing is computed
    if ((this.attempts.get(key) ?? 0) >= MAX_ATTEMPTS) return false;
    const taken = this.verifications.get(destinationId) ?? 0;
    if (taken >= MAX_VERIFICATIONS) return false;
    this.verifications.set(destinationId, taken + 1);
    return true;
  }

  get evidence(): SearchEvidence {
    const down = [...this.failed].filter(([, code]) => code.startsWith('provider_'));
    if (down.length > 0) {
      return down.every(([key]) => ABOUT_ROUTES.test(key)) ? 'routes_failed' : 'maps_failed';
    }
    return this.destinationCount === 0 ? 'nothing_found' : 'unproven';
  }
}

/**
 * The same tool with the same arguments, where two refs for one place are the same argument. The
 * key holds provider place IDs, so it must stay on the server.
 */
export function operationKey(call: ToolCall, placeIdOf: (ref: string) => string): string {
  const places = new Map(refsIn(call).map((ref) => [ref, placeIdOf(ref)]));
  return `${call.name}:${canonicalJson(call.args, places)}`;
}
