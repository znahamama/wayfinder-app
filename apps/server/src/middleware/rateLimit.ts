// The general limit is keyed on client IP only and applied BEFORE the session middleware,
// so a client that drops its cookie cannot reset its bucket or create unbounded user rows.
// Session buckets sit behind it, after the session middleware.
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { envelope } from '../errors.js';

const MINUTE_MS = 60_000;

function limiter(
  limit: number,
  keyGenerator: (req: Request) => string,
  windowMs = MINUTE_MS,
): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator,
    // The limiter has set Retry-After by now: the seconds until this bucket is empty again.
    handler: (_req, res) => {
      const message = 'Too many requests, slow down';
      res.status(429).json(envelope('rate_limited', message, undefined, true));
    },
  });
}

export function generalRateLimit(limitPerMinute: number): RequestHandler {
  return limiter(limitPerMinute, (req) => ipKeyGenerator(req.ip ?? 'unknown'));
}

/** Each call creates one bucket per session; mount the same instance to share it across routes. */
export function sessionRateLimit(limitPerMinute: number): RequestHandler {
  return limiter(limitPerMinute, (req) => req.session.sessionId);
}

/** The same for an hour. */
export function hourlySessionRateLimit(limitPerHour: number): RequestHandler {
  return limiter(limitPerHour, (req) => req.session.sessionId, 60 * MINUTE_MS);
}

/** One bucket per user and trip, so that nobody can use up the bucket of another user's trip. */
export function tripRateLimit(limitPerMinute: number): RequestHandler {
  return limiter(limitPerMinute, (req) => `${req.session.userId}:${String(req.params.id)}`);
}

/** The one answer of the photo routes to every failure, a reached limit included (D18). */
export const NO_PHOTO = envelope('not_found', 'No photo');

/**
 * A session bucket of the photo routes. When it is used up the answer is the plain 404 of any photo
 * failure, so that the page shows its category tile and nothing else. `billedOnly` counts only the
 * requests that make a Place Photos call and succeed (a failed one is not charged).
 */
export function photoRateLimit(
  limit: number,
  windowMs: number,
  billedOnly?: { makesMediaCall: (req: Request) => boolean },
): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    // Only the minute bucket tells its state; the hourly one would overwrite it.
    standardHeaders: billedOnly ? false : 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => req.session.sessionId,
    ...(billedOnly && {
      skip: (req: Request) => !billedOnly.makesMediaCall(req),
      skipFailedRequests: true,
    }),
    handler: (_req, res) => {
      res.status(404).json(NO_PHOTO);
    },
  });
}
