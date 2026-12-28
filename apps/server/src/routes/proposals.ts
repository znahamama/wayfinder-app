// The only way to commit a plan: create (AI-free path), confirm, reject.
import { Router } from 'express';
import { z } from 'zod';
import { ConfirmProposalRequest, CreateProposalRequest } from '@wayfinder/shared';
import { AppError } from '../errors.js';
import { sessionRateLimit } from '../middleware/rateLimit.js';
import type { ProposalService } from '../services/proposals.js';
import type { Owner } from '../services/trips.js';
import { idempotencyKey, validateBody } from '../validate.js';

export function proposalsRouter(
  proposals: ProposalService,
  limits: { creationsPerMinute: number; decisionsPerMinute: number },
  /** After a rejection, before its answer. */
  onRejected: (owner: Owner, proposalId: string) => Promise<void>,
): Router {
  const router = Router();
  // Apart, so that looking at many routes never stops the user from confirming one.
  const creations = sessionRateLimit(limits.creationsPerMinute);
  const decisions = sessionRateLimit(limits.decisionsPerMinute);

  router.post('/proposals', creations, validateBody(CreateProposalRequest), async (req, res) => {
    const { routeRef } = req.body as CreateProposalRequest;
    const { userId, sessionId } = req.session;
    res.status(201).json(await proposals.createFromRoute({ userId, sessionId, routeRef }));
  });

  router.post(
    '/proposals/:id/confirm',
    decisions,
    validateBody(ConfirmProposalRequest),
    async (req, res) => {
      const key = idempotencyKey(req);
      const { planDigest } = req.body as ConfirmProposalRequest;
      const { status, body } = await proposals.confirm({
        userId: req.session.userId,
        proposalId: proposalIdOf(req.params.id),
        key,
        planDigest,
      });
      res.status(status).json(body);
    },
  );

  router.post('/proposals/:id/reject', decisions, async (req, res) => {
    const id = proposalIdOf(req.params.id);
    const { status, body } = await proposals.reject(req.session.userId, id);
    if (status === 200) await onRejected(req.session, id);
    res.status(status).json(body);
  });

  return router;
}

/** A malformed id is simply a proposal that does not exist. */
function proposalIdOf(id: unknown): string {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) throw new AppError(404, 'proposal_not_found', 'This plan does not exist');
  return parsed.data.toLowerCase();
}
