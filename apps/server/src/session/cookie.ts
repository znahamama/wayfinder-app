// Session cookie value: "<sessionId>.<HMAC-SHA256(sessionId) as base64url>".
// The HMAC proves the server issued the id; the database decides whether it is still valid.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CookieOptions } from 'express';

export const SESSION_COOKIE = 'wf_sid';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Clearing the cookie needs the same attributes as setting it. */
export function cookieOptions(secure: boolean): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure, path: '/' };
}

function hmac(sessionId: string, secret: string): string {
  return createHmac('sha256', secret).update(sessionId).digest('base64url');
}

export function signSessionId(sessionId: string, secret: string): string {
  return `${sessionId}.${hmac(sessionId, secret)}`;
}

/** Returns the session id if the signature is valid, otherwise null. Constant-time comparison. */
export function verifySessionCookie(value: string | undefined, secret: string): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const sessionId = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(hmac(sessionId, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return sessionId;
}
