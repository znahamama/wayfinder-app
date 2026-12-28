// A simulated closed road, for development and the browser tests. app.ts mounts this only when the
// server that builds the app says so, and a production server never does. The notice is only in the
// POST body, which is never logged.
import { Router, type Request } from 'express';
import { SimulatedClosureRequest } from '@wayfinder/shared';
import { sessionRateLimit } from '../middleware/rateLimit.js';
import type { ClosureService } from '../services/closures.js';
import { validateBody } from '../validate.js';

export function closuresRouter(closures: ClosureService, actionsPerMinute: number): Router {
  const router = Router();
  const limit = sessionRateLimit(actionsPerMinute); // each of them can cost 4 routes

  router.post(
    '/trips/:id/simulated-closure',
    limit,
    validateBody(SimulatedClosureRequest),
    async (req, res) => {
      const body = req.body as SimulatedClosureRequest;
      res.json(await closures.simulate(req.session, tripId(req), body));
    },
  );
  router.delete('/trips/:id/simulated-closure', limit, async (req, res) => {
    res.json(await closures.remove(req.session, tripId(req)));
  });
  router.post('/trips/:id/closure/search', limit, async (req, res) => {
    res.json(await closures.searchAgain(req.session, tripId(req)));
  });

  return router;
}

const tripId = (req: Request): string => String(req.params.id).toLowerCase();
