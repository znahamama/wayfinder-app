// In-memory entries under opaque 128-bit ids, each bound to the session that created it, with a
// TTL and caps. Single process: a restart or a second instance loses every entry.
import { randomBytes } from 'node:crypto';
import { systemClock, type Clock } from '../clock.js';

/** Longer than any request that the session can still have in flight. */
const CLOSED_KEPT_MS = 10 * 60_000;
const MAX_CLOSED = 10_000;

export interface SessionStoreOptions {
  clock?: Clock;
  ttlMs: number;
  maxPerSession: number;
  maxTotal: number;
}

interface Entry<T> {
  value: T;
  sessionId: string;
  expiresAt: number;
}

export class SessionStore<T> {
  /** All entries, oldest first: a Map iterates in insertion order. */
  private readonly entries = new Map<string, Entry<T>>();
  /** The ids of each session, oldest first. */
  private readonly sessions = new Map<string, Set<string>>();
  /** Sessions that may store nothing any more, oldest first, with the end of that. */
  private readonly closed = new Map<string, number>();
  private readonly clock: Clock;

  constructor(private readonly opts: SessionStoreOptions) {
    this.clock = opts.clock ?? systemClock;
  }

  add(prefix: string, value: T, sessionId: string): string {
    const id = prefix + randomBytes(16).toString('base64url');
    this.put(id, value, sessionId);
    return id;
  }

  /**
   * Stores under an id the caller chose, which must be unique across sessions. Does nothing for a
   * closed session.
   */
  put(id: string, value: T, sessionId: string): void {
    if (this.closed.has(sessionId)) return;
    const { ttlMs, maxPerSession, maxTotal } = this.opts;
    this.remove(id); // so that a renewed entry counts as the newest
    this.entries.set(id, { value, sessionId, expiresAt: this.clock() + ttlMs });
    let own = this.sessions.get(sessionId);
    if (!own) this.sessions.set(sessionId, (own = new Set()));
    own.add(id);
    if (own.size > maxPerSession) this.removeOldest(own);
    if (this.entries.size > maxTotal) this.removeOldest(this.entries);
  }

  /** Undefined when the id is unknown, expired or belongs to another session. */
  find(id: string, sessionId: string): T | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.sessionId !== sessionId || entry.expiresAt <= this.clock())
      return undefined;
    return entry.value;
  }

  /** Remove everything this session holds, or what `matches`. */
  forget(sessionId: string, matches: (value: T) => boolean = () => true): void {
    for (const id of [...(this.sessions.get(sessionId) ?? [])]) {
      const entry = this.entries.get(id);
      if (entry && matches(entry.value)) this.remove(id);
    }
  }

  /** The session was deleted: remove everything, and store nothing that a late request brings. */
  close(sessionId: string): void {
    this.forget(sessionId);
    this.closed.set(sessionId, this.clock() + CLOSED_KEPT_MS);
    if (this.closed.size > MAX_CLOSED) {
      const oldest = this.closed.keys().next();
      if (!oldest.done) this.closed.delete(oldest.value);
    }
  }

  /** Remove expired entries. Run periodically; find() already ignores them. */
  sweep(): void {
    const now = this.clock();
    for (const [id, until] of this.closed) if (until <= now) this.closed.delete(id);
    for (const [id, entry] of this.entries) if (entry.expiresAt <= now) this.remove(id);
  }

  /** Entries held, expired ones included until swept. */
  get size(): number {
    return this.entries.size;
  }

  private removeOldest(ids: { keys(): Iterator<string> }): void {
    const oldest = ids.keys().next();
    if (!oldest.done) this.remove(oldest.value);
  }

  /** Returns the session that held it. */
  remove(id: string): string | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.entries.delete(id);
    const own = this.sessions.get(entry.sessionId);
    own?.delete(id);
    if (own?.size === 0) this.sessions.delete(entry.sessionId);
    return entry.sessionId;
  }
}
