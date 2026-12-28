// A trip under way. Coordinates arrive only in POST bodies, which are never logged.
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { ArrivalRequest, GpsSample, LocationRequest } from '@wayfinder/shared';
import { sessionRateLimit, tripRateLimit } from '../middleware/rateLimit.js';
import type { TripNavigationService } from '../services/tripNavigation.js';
import { idempotencyKey, parseRequest, validateBody } from '../validate.js';

export function tripNavigationRouter(
  navigation: TripNavigationService,
  limits: { samplesPerMinute: number; actionsPerMinute: number; nameLookups: RequestHandler },
): Router {
  const router = Router();
  const samples = tripRateLimit(limits.samplesPerMinute);
  const actions = sessionRateLimit(limits.actionsPerMinute); // one bucket for every change

  router.post('/trips/:id/start', actions, validateBody(GpsSample), async (req, res) => {
    const sample = req.body as GpsSample;
    const key = idempotencyKey(req);
    const { status, body } = await navigation.start(req.session, tripId(req), key, sample);
    res.status(status).json(body);
  });

  router.post('/trips/:id/location', samples, validateBody(LocationRequest), async (req, res) => {
    res.json(await navigation.sample(req.session, tripId(req), req.body as LocationRequest));
  });

  router.get('/trips/:id/navigation', limits.nameLookups, async (req, res) => {
    res.json(await navigation.get(req.session, tripId(req)));
  });

  const arrival = validateBody(ArrivalRequest);
  router.post('/trips/:id/stops/:seq/arrive', actions, arrival, async (req, res) => {
    const { stopId } = req.body as ArrivalRequest;
    res.json(await navigation.arrive(req.session, tripId(req), stopSeq(req), stopId));
  });

  router.post('/trips/:id/stops/:seq/complete', actions, async (req, res) => {
    res.json(await navigation.completeStop(req.session, tripId(req), stopSeq(req)));
  });

  router.post('/trips/:id/complete', actions, async (req, res) => {
    const key = idempotencyKey(req);
    const { status, body } = await navigation.complete(req.session, tripId(req), key);
    res.status(status).json(body);
  });

  router.post('/trips/:id/cancel', actions, async (req, res) => {
    const key = idempotencyKey(req);
    const { status, body } = await navigation.cancel(req.session, tripId(req), key);
    res.status(status).json(body);
  });

  return router;
}

/** The service answers 404 for an id that is malformed. Lower case, as the database returns it. */
const tripId = (req: Request): string => String(req.params.id).toLowerCase();

function stopSeq(req: Request): number {
  const path = z.string().regex(/^\d{1,4}$/, 'Use the number of a stop');
  const seq = parseRequest(path, req.params.seq, 'The stop', 'seq');
  return Number(seq);
}
