// CSRF controls for cookie-authenticated mutations (docs/DECISIONS.md, D8):
// a JSON content type (forces a CORS preflight for cross-site requests) and an exact Origin match.
import type { RequestHandler } from 'express';
import { AppError } from '../errors.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function csrfGuard(webOrigin: string): RequestHandler {
  const allowed = new URL(webOrigin).origin;
  return (req, _res, next) => {
    if (!MUTATING.has(req.method)) return next();
    if (!isJson(req.get('content-type'))) {
      return next(
        new AppError(415, 'unsupported_media_type', 'Content-Type must be application/json'),
      );
    }
    if (req.get('origin') !== allowed) {
      return next(new AppError(403, 'forbidden_origin', 'Origin not allowed'));
    }
    next();
  };
}

/**
 * Reads the header itself. `req.is()` answers "no" for any request without a body, which would
 * refuse every DELETE. A browser needs a CORS preflight for this media type, with or without a body.
 */
function isJson(contentType: string | undefined): boolean {
  return contentType?.split(';')[0]?.trim().toLowerCase() === 'application/json';
}
