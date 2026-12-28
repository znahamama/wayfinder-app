// Request validation with zod. Failures become 400 validation_error with per-field details.
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from './errors.js';

/** `what` starts the message, for example "Request body". */
export function parseRequest<S extends z.ZodType>(
  schema: S,
  value: unknown,
  what: string,
  root = '(body)',
): z.infer<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => ({
    path: issue.path.join('.') || root,
    message: issue.message,
  }));
  throw new AppError(400, 'validation_error', `${what} is invalid`, details);
}

export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    req.body = parseRequest(schema, req.body, 'Request body');
    next();
  };
}

const KEY_HEADER = 'Idempotency-Key';

/** The required key of a replay-safe request. */
export function idempotencyKey(req: Request): string {
  const what = `The ${KEY_HEADER} header`;
  return parseRequest(z.uuid(), req.get(KEY_HEADER), what, KEY_HEADER).toLowerCase();
}
