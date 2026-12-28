// Anonymous sessions (D8). A valid signed cookie for an unexpired session reuses it;
// anything else (missing, tampered, unknown, expired) creates a new user and session.
import type { RequestHandler } from 'express';
import type { Clock } from '../clock.js';
import type { Db } from '../db.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  cookieOptions,
  signSessionId,
  verifySessionCookie,
} from './cookie.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sessionMiddleware(opts: {
  db: Db;
  secret: string;
  secureCookie: boolean;
  clock: Clock;
}): RequestHandler {
  const { db, secret, secureCookie, clock } = opts;

  return async (req, res, next) => {
    const cookies = req.cookies as Record<string, string | undefined>;
    const sessionId = verifySessionCookie(cookies[SESSION_COOKIE], secret);
    const now = new Date(clock());

    if (sessionId && UUID.test(sessionId)) {
      const existing = await db.session.findUnique({ where: { id: sessionId } });
      if (existing && existing.expiresAt > now) {
        const { count } = await db.user.updateMany({
          where: { id: existing.userId },
          data: { lastSeenAt: now },
        });
        // No row to update means the user was deleted a moment ago: start afresh below.
        if (count > 0) {
          req.session = {
            userId: existing.userId,
            sessionId: existing.id,
            expiresAt: existing.expiresAt,
          };
          return next();
        }
      }
    }

    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    const user = await db.user.create({
      data: {
        createdAt: now,
        lastSeenAt: now,
        sessions: { create: { createdAt: now, expiresAt } },
      },
      include: { sessions: true },
    });
    const session = user.sessions[0];
    if (!session) throw new Error('session was not created');

    res.cookie(SESSION_COOKIE, signSessionId(session.id, secret), {
      ...cookieOptions(secureCookie),
      expires: expiresAt,
    });
    req.session = { userId: user.id, sessionId: session.id, expiresAt };
    next();
  };
}
