// Request properties added by Wayfinder middleware.
import 'express';

declare module 'http' {
  interface IncomingMessage {
    /** Set by middleware/requestId.ts; also used as the pino-http request id. */
    requestId: string;
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by session/middleware.ts on every request after the session middleware. */
    session: {
      userId: string;
      sessionId: string;
      expiresAt: Date;
    };
  }
}
