// The solver's provider calls, started while the model is still deciding. Nothing here counts as an
// attempt, a failure or a result of the turn until the solver asks for the same operation.
import type { Budget, Operations } from '../services/solve.js';

/** Early work may start nothing more: the solver has taken over, or the work was cancelled. */
class EarlyWorkOver extends Error {}

export class EarlyWork implements Operations {
  readonly unverified: Operations['unverified'] = new Map();
  readonly budget: Budget;
  private readonly calls = new Map<string, Promise<unknown>>();
  private readonly controller = new AbortController();
  private readonly turn: Budget;
  private preparedAtMs: number | undefined;
  private open = true;

  constructor(
    /** What is being planned. Holds a place ID and user text, so it stays on the server. */
    readonly request: string,
    turn: Budget,
  ) {
    this.turn = turn;
    this.budget = {
      signal: AbortSignal.any([turn.signal, this.controller.signal]),
      remainingMs: () => turn.remainingMs(),
      assertActive: () => this.assertActive(),
    };
  }

  private assertActive(): void {
    this.turn.assertActive();
    if (this.controller.signal.aborted) throw new EarlyWorkOver();
  }

  /** `async`, so that whatever `work` throws becomes a rejection of the one shared promise. */
  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    this.assertActive();
    if (!this.open) throw new EarlyWorkOver();
    const call = work();
    call.catch(() => undefined); // the solver may never ask for it
    this.calls.set(key, call);
    return call;
  }

  /** Only real routes of whole plans are verifications. Those are never computed early. */
  takeVerification(): boolean {
    return false;
  }

  poolsAt(nowMs: number): number {
    this.preparedAtMs = nowMs;
    return nowMs;
  }

  // ---- for the solver ----

  /** The call for this operation, running or finished. Given once: a retry is a new call. */
  takeCall(key: string): Promise<unknown> | undefined {
    const call = this.calls.get(key);
    this.calls.delete(key);
    return call;
  }

  /** The instant the early stops were judged at, once. The same instant gives the same matrix. */
  takePreparedAt(): number | undefined {
    const preparedAtMs = this.preparedAtMs;
    this.preparedAtMs = undefined;
    return preparedAtMs;
  }

  /** The solver goes on by itself. Calls that are running go on for it. */
  close(): void {
    this.open = false;
  }

  /** The request has changed: nothing of this is used. */
  cancel(): void {
    this.close();
    this.calls.clear();
    this.preparedAtMs = undefined;
    this.controller.abort();
  }
}
