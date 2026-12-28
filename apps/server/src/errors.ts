// The single error envelope. Every failure response goes through here; no stacks or internals leak.
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { ErrorCode, ErrorEnvelope, FieldIssue } from '@wayfinder/shared';
import type { Logger } from 'pino';
import {
  ProviderError,
  ProviderInvalidResponse,
  ProviderRejected,
  ProviderUnavailable,
} from './maps/errors.js';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: FieldIssue[],
    public readonly retryable?: boolean,
    /** The trip that is in the way. Only ever one of the user's own. */
    public readonly tripId?: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function envelope(
  code: ErrorCode,
  message: string,
  details?: FieldIssue[],
  retryable?: boolean,
  tripId?: string,
): ErrorEnvelope {
  return {
    error: {
      code,
      message,
      ...(details && { details }),
      ...(retryable !== undefined && { retryable }),
      ...(tripId !== undefined && { tripId }),
    },
  };
}

export const notFound: RequestHandler = (req, res) => {
  res.status(404).json(envelope('not_found', `No route for ${req.method} ${req.path}`));
};

/**
 * Provider failures to HTTP. Messages are ours; nothing from the provider is passed on.
 * A provider rate limit is 503, never 429: 429 means OUR limiter rejected the client.
 */
export function providerFailure(err: ProviderError): { status: number; body: ErrorEnvelope } {
  const fail = (status: number, code: ErrorCode, message: string) => ({
    status,
    body: { error: { code, message, retryable: err.retryable } },
  });
  if (err instanceof ProviderUnavailable) {
    if (err.reason === 'timeout') {
      return fail(504, 'provider_timeout', 'The maps provider took too long to answer');
    }
    if (err.reason === 'rate_limited') {
      return fail(503, 'provider_rate_limited', 'The maps provider is busy, try again shortly');
    }
    return fail(502, 'provider_unavailable', 'The maps provider is unavailable');
  }
  if (err instanceof ProviderRejected) {
    return fail(502, 'provider_rejected', 'The maps provider rejected the request');
  }
  if (err instanceof ProviderInvalidResponse) {
    return fail(502, 'provider_invalid_response', 'The maps provider sent an unusable response');
  }
  return fail(502, 'provider_unavailable', 'The maps provider is unavailable');
}

/**
 * What Express says about a request it cannot read. Errors of express.json() carry `expose`, `type`
 * and a 4xx `status`; a path that cannot be decoded is a URIError. Their messages are not passed on.
 */
function unreadable(err: unknown): { status: number; type: unknown } | null {
  if (err instanceof URIError) return { status: 400, type: undefined };
  if (typeof err !== 'object' || err === null) return null;
  const { status, type, expose } = err as { status?: unknown; type?: unknown; expose?: unknown };
  const isClientError = typeof status === 'number' && status >= 400 && status < 500;
  return isClientError && expose === true ? { status, type } : null;
}

/** What the client is told about any failure, whatever form its answer has. */
export function errorAnswer(
  err: unknown,
  log: Pick<Logger, 'error'>,
): { status: number; body: ErrorEnvelope } {
  if (err instanceof AppError) {
    const { status, code, message, details, retryable, tripId } = err;
    return { status, body: envelope(code, message, details, retryable, tripId) };
  }
  if (err instanceof ProviderError) return providerFailure(err);
  const parser = unreadable(err);
  if (parser?.type === 'entity.too.large') {
    return { status: 413, body: envelope('payload_too_large', 'Request body exceeds 100kb') };
  }
  if (parser?.type === 'entity.parse.failed') {
    return { status: 400, body: envelope('bad_request', 'Request body is not valid JSON') };
  }
  if (parser?.status === 415) {
    const message = 'The encoding or charset of the request body is not supported';
    return { status: 415, body: envelope('unsupported_media_type', message) };
  }
  if (parser) {
    return { status: 400, body: envelope('bad_request', 'The request could not be read') };
  }
  // Unknown failure: log what may be known of it (see logger.ts), answer generically.
  log.error({ err }, 'unhandled error');
  return { status: 500, body: envelope('internal_error', 'Something went wrong') };
}

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const { status, body } = errorAnswer(err, req.log);
  res.status(status).json(body);
};
