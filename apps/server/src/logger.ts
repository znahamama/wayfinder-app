// Structured logging. The HTTP log is an allow-list: no headers, query strings or bodies. Redaction
// stays as a second barrier for anything logged elsewhere. An error is logged as `err`, without its
// message, its cause and whatever a library attached to it: all of these can quote the user.
import { pino, type DestinationStream, type Logger } from 'pino';
import { pinoHttp, type HttpLogger } from 'pino-http';
import { API_BASE } from './apiBase.js';

export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.body',
  'res.headers["set-cookie"]',
];

export function createLogger(level: string, destination?: DestinationStream): Logger {
  const redact = { paths: REDACT_PATHS, censor: '[REDACTED]' };
  const options = { level, redact, serializers: { err: describeError } };
  return destination ? pino(options, destination) : pino(options);
}

/** The name of a class or function, as code writes it. Never free text. */
const IDENTIFIER = /^[A-Za-z_$][\w$]{0,79}$/;
/** "P2002", "ECONNREFUSED", "23505". No key looks like this. */
const ERROR_CODE = /^[A-Z0-9_]{1,40}$/;
/** "at name (file:line:column)", or one of the few places without a file. */
const FRAME =
  /^\s*(at (?:async )?(?:[\w$#.<>[\] ]+ \()?(?:(?:file:\/\/|node:|\/|[A-Z]:\\)[^()\n]*:\d+:\d+|<anonymous>|index \d+)\)?)$/;

/** What may be known of an unexpected error: its type, its code and where it happened. */
export function describeError(logged: unknown): { type: string; code?: string; stack?: string } {
  // pino-http hands over its own copy, with the error in `raw`.
  const err = logged instanceof Error ? logged : (logged as { raw?: unknown } | undefined)?.raw;
  if (!(err instanceof Error)) return { type: 'unknown' };
  const { code } = err as { code?: unknown };
  const stack = framesOf(err);
  return {
    type: IDENTIFIER.test(err.name) ? err.name : 'Error',
    ...(typeof code === 'string' && ERROR_CODE.test(code) && { code }),
    ...(stack && { stack }),
  };
}

/** The stack begins with the message, which can have lines that look like frames. */
function framesOf({ stack = '', message }: Error): string {
  const at = stack.indexOf(message);
  const rest = at < 0 ? stack : stack.slice(at + message.length);
  return rest
    .split('\n')
    .flatMap((line) => FRAME.exec(line)?.[1] ?? [])
    .join('\n');
}

export function createHttpLogger(logger: Logger): HttpLogger {
  // The route is known only once the request has been handled, so `req` is logged at the end and
  // lines written in between carry just the request id.
  const withRequest = (req: object, fields: object) => ({ req, ...fields });
  return pinoHttp({
    logger,
    quietReqLogger: true,
    quietResLogger: true,
    customSuccessObject: (req, _res, fields: object) => withRequest(req, fields),
    customErrorObject: (req, _res, _err, fields: object) => withRequest(req, fields),
    // Reuse the id set by the requestId middleware so logs and X-Request-Id match.
    genReqId: (req) => req.requestId,
    serializers: {
      err: describeError,
      req: (req: { id: unknown; method: string; raw: { route?: { path: string } } }) => ({
        id: req.id,
        method: req.method,
        path: routePattern(req.raw.route),
      }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
    customLogLevel: (_req, res, err) =>
      err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
  });
}

/** The pattern, such as /api/v1/trips/:id, because the concrete path holds ids. */
function routePattern(route: { path: string } | undefined): string {
  return route ? API_BASE + route.path : 'unmatched';
}
