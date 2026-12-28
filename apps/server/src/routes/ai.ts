// One AI planning turn. Stateless: no conversation is kept (D16).
import { Router, type Response } from 'express';
import { PlanTurnRequest, RerankRequest, type PlanTurnResponse } from '@wayfinder/shared';
import { runPlanTurn, type PlannerDeps } from '../ai/orchestrator.js';
import type { OnStep } from '../ai/planSteps.js';
import { errorAnswer } from '../errors.js';
import { hourlySessionRateLimit, sessionRateLimit } from '../middleware/rateLimit.js';
import { TraceRecorder } from '../ai/trace.js';
import { locateTurn } from '../services/candidateLocations.js';
import type { PhotoService } from '../services/photos.js';
import { rerank } from '../services/solve.js';
import { detailTurn } from '../services/stopDetails.js';
import { validateBody } from '../validate.js';
import { sendLine, wantsLines } from './planLines.js';

export function aiRouter(opts: {
  planner: PlannerDeps;
  limitPerMinute: number;
  turnsPerHour: number;
  /** Marks the places that have a photo, once the answer is complete (D18). */
  photos?: PhotoService;
}): Router {
  const router = Router();
  const { refs } = opts.planner;
  /** What only the user sees, added to a complete answer: photos, streets, opening times and pins. */
  const forDisplay = (response: PlanTurnResponse, sessionId: string): PlanTurnResponse => {
    const marked = opts.photos?.decorateTurn(response, sessionId) ?? response;
    return locateTurn(detailTurn(marked, refs, sessionId), refs, sessionId);
  };

  router.post(
    '/ai/plan-turn',
    sessionRateLimit(opts.limitPerMinute),
    hourlySessionRateLimit(opts.turnsPerHour), // second: a turn refused above is not counted
    validateBody(PlanTurnRequest),
    async (req, res) => {
      const { userId, sessionId } = req.session;
      const signal = whenGone(res);
      const answer = async (onStep?: OnStep): Promise<PlanTurnResponse> => {
        const input = { ...(req.body as PlanTurnRequest), userId, sessionId, signal, onStep };
        const response = await runPlanTurn(opts.planner, input);
        return forDisplay(response, sessionId);
      };
      if (!wantsLines(req)) {
        res.json(await answer());
        return;
      }
      try {
        const last = await answer((step) => sendLine(res, { type: 'step', step }));
        sendLine(res, { type: 'answer', answer: last });
      } catch (err) {
        if (!res.headersSent) throw err; // still an answer of its own, with its status
        sendLine(res, { type: 'error', ...errorAnswer(err, req.log).body });
      }
    },
  );

  // The same plans under another objective. No model is called, so it works with AI turned off.
  router.post(
    '/ai/solves/:solveId/rerank',
    sessionRateLimit(opts.limitPerMinute),
    validateBody(RerankRequest),
    async (req, res) => {
      const { planner } = opts;
      const trace = new TraceRecorder(planner.model.model, planner.prices);
      const answer = await rerank(planner, {
        userId: req.session.userId,
        sessionId: req.session.sessionId,
        solveId: String(req.params.solveId),
        objective: (req.body as RerankRequest).objective,
        signal: whenGone(res),
        mapsCalls: trace.mapsCalls,
      });
      res.json(forDisplay({ ...answer, trace: trace.snapshot() }, req.session.sessionId));
    },
  );

  return router;
}

/** Aborts when the client goes away before it got its answer. */
function whenGone(res: Response): AbortSignal {
  const gone = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) gone.abort();
  });
  return gone.signal;
}
