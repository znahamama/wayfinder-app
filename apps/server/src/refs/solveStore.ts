// Evaluated plans of earlier answers, so that another objective can rank them again without the
// model. In memory, bound to a session, with a TTL. It holds provider content, so it is never
// written to Postgres (D15).
import type { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import type { Solve } from '../services/solve.js';
import { SessionStore } from './sessionStore.js';

const TTL_MS = 15 * 60_000;
const MAX_PER_SESSION = 10;
const MAX_TOTAL = 5_000;

export class SolveStore {
  private readonly solves: SessionStore<Solve>;

  constructor(opts: { clock?: Clock } = {}) {
    this.solves = new SessionStore({
      clock: opts.clock,
      ttlMs: TTL_MS,
      maxPerSession: MAX_PER_SESSION,
      maxTotal: MAX_TOTAL,
    });
  }

  add(solve: Solve, sessionId: string): string {
    return this.solves.add('sv_', solve, sessionId);
  }

  /** The same 404 for an unknown, foreign or expired id. */
  resolve(id: string, sessionId: string): Solve {
    const solve = this.solves.find(id, sessionId);
    if (!solve) {
      throw new AppError(404, 'solve_not_found', 'These plans are no longer available');
    }
    return solve;
  }

  forget(sessionId: string): void {
    this.solves.forget(sessionId);
  }

  close(sessionId: string): void {
    this.solves.close(sessionId);
  }

  sweep(): void {
    this.solves.sweep();
  }
}
