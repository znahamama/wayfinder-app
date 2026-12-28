// A planning turn told in lines: one JSON object on each, written at once (see PlanTurnLine).
import type { Request, Response } from 'express';
import { PLAN_TURN_LINES_TYPE, type PlanTurnLine } from '@wayfinder/shared';

/** The client named the type. A wildcard is no such wish: it gets the one JSON answer. */
export function wantsLines(req: Request): boolean {
  const types = (req.get('accept') ?? '').split(',').map((range) => range.split(';')[0]?.trim());
  return types.some((type) => type?.toLowerCase() === PLAN_TURN_LINES_TYPE);
}

/** Writes one line, and ends the response with the last. Does nothing once the client is gone. */
export function sendLine(res: Response, line: PlanTurnLine): void {
  if (res.destroyed || res.writableEnded) return;
  const text = `${JSON.stringify(line)}\n`; // JSON has no line break of its own
  // The response opens with the first line, so that a failure before it keeps its own status.
  if (!res.headersSent) {
    res.status(200);
    res.setHeader('Content-Type', PLAN_TURN_LINES_TYPE);
    // no-transform: nothing on the way may compress it, which would hold lines back.
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no'); // the same for nginx, which has its own buffer
  }
  // Node sends every write by itself. There is nothing to flush.
  if (line.type === 'step') res.write(text);
  else res.end(text);
}
