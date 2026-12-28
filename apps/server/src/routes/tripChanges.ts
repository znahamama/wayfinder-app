// One more stop for a trip under way: ask for it, and confirm it. Refusing it is the reject of any
// proposal. The text of the user is only in the POST body, which is never logged.
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { ConfirmProposalRequest, TripChangeRequest } from '@wayfinder/shared';
import { hourlySessionRateLimit, sessionRateLimit } from '../middleware/rateLimit.js';
import type { ClosureService } from '../services/closures.js';
import { problem } from '../services/proposals.js';
import type { TripChangeService } from '../services/tripChanges.js';
import { idempotencyKey, validateBody } from '../validate.js';

export function tripChangesRouter(
  changes: TripChangeService,
  /** The numbers of planning, in buckets of their own. */
  limits: { perMinute: number; perHour: number; decisionsPerMinute: number },
  /** Confirms a way round a closed road, which is a proposal of another kind. */
  closures: Pick<ClosureService, 'owns' | 'confirm'>,
): Router {
  const router = Router();
  const hourly = hourlySessionRateLimit(limits.perHour);
  // Only a sentence asks the model. A tap costs no more than ranking plans again, which has no
  // hourly limit either.
  const sentences: RequestHandler = (req, res, next) =>
    'text' in (req.body as TripChangeRequest) ? hourly(req, res, next) : next();

  router.post(
    '/trips/:id/changes',
    sessionRateLimit(limits.perMinute),
    validateBody(TripChangeRequest),
    sentences,
    async (req, res) => {
      const id = String(req.params.id).toLowerCase();
      const body = req.body as TripChangeRequest;
      res.json(await changes.propose(req.session, id, body, whenGone(res)));
    },
  );

  router.post(
    '/trips/:id/changes/:proposalId/confirm',
    sessionRateLimit(limits.decisionsPerMinute),
    validateBody(ConfirmProposalRequest),
    async (req, res) => {
      const key = idempotencyKey(req);
      const { planDigest } = req.body as ConfirmProposalRequest;
      const id = String(req.params.id).toLowerCase();
      const proposalId = z.uuid().safeParse(req.params.proposalId);
      if (!proposalId.success) {
        const { status, body } = problem('proposal_not_found');
        return void res.status(status).json(body);
      }
      const confirmation = { proposalId: proposalId.data.toLowerCase(), planDigest, key };
      const isWayRound = await closures.owns(req.session, confirmation.proposalId);
      const service = isWayRound ? closures : changes;
      const { status, body } = await service.confirm(req.session, id, confirmation);
      res.status(status).json(body);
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
