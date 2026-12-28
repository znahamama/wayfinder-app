// Replay-safe commits. The key, the work and the stored answer belong to one transaction, so a crash
// leaves either all of them or none, and no key can stay "in progress".
import type { ErrorEnvelope } from '@wayfinder/shared';
import type { Db, Tx } from '../db.js';
import { envelope } from '../errors.js';

const KEY_TTL_MS = 24 * 60 * 60_000;

/** An answer to send. The body holds app-owned fields only, because it is stored. */
export interface Outcome {
  status: number;
  body: object;
}

const IN_PROGRESS: Outcome = {
  status: 409,
  body: {
    error: {
      code: 'idempotency_in_progress',
      message: 'The same request is still being processed',
      retryable: true,
    },
  } satisfies ErrorEnvelope,
};

export interface KeyedRequest {
  userId: string;
  key: string;
  route: string;
  fingerprint: string;
  now: number;
}

/** The stored answer to this request, or the refusal of a reused key. Null when there is none. */
export async function storedOutcome(db: Db | Tx, req: KeyedRequest): Promise<Outcome | null> {
  const { userId, key, route, fingerprint, now } = req;
  const stored = await db.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });
  if (!stored || stored.expiresAt.getTime() <= now) return null;
  if (stored.route !== route || stored.requestFingerprint !== fingerprint) {
    const message = 'This Idempotency-Key was used for a different request';
    return { status: 422, body: envelope('idempotency_key_reused', message) };
  }
  const { state, responseStatus, responseBody } = stored;
  if (state !== 'completed' || responseStatus === null) return IN_PROGRESS;
  return { status: responseStatus, body: responseBody as object };
}

/**
 * Runs `work` once per user and key and stores its outcome, whatever it is. A repeat gets the stored
 * outcome; a different request under the same key is refused. When `work` throws, nothing is stored
 * and the key can be used again.
 */
export async function runOnce(
  tx: Tx,
  req: KeyedRequest,
  work: () => Promise<Outcome>,
): Promise<Outcome> {
  const { userId, key, route, fingerprint, now } = req;
  // Held until this transaction ends. Two different keys may hash to the same lock: the second
  // request then gets a retryable 409 although nothing is wrong. It can never cause a wrong commit,
  // because the rows below are found by the real user and key.
  const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`
    SELECT pg_try_advisory_xact_lock(hashtext(${userId}::text), hashtext(${key}::text)) AS acquired`;
  if (!lock?.acquired) return IN_PROGRESS;

  const unique = { userId_key: { userId, key } };
  const stored = await storedOutcome(tx, req);
  if (stored) return stored;
  await tx.idempotencyKey.deleteMany({ where: { userId, key } }); // an expired one
  await tx.idempotencyKey.create({
    data: {
      userId,
      key,
      route,
      requestFingerprint: fingerprint,
      state: 'in_progress',
      createdAt: new Date(now),
      expiresAt: new Date(now + KEY_TTL_MS),
    },
  });

  const outcome = await work();
  await tx.idempotencyKey.update({
    where: unique,
    data: {
      state: 'completed',
      responseStatus: outcome.status,
      responseBody: outcome.body,
    },
  });
  return outcome;
}
