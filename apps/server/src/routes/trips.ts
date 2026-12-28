// Trip history: list, detail and deletion.
import { Router, type RequestHandler } from 'express';
import { TripsQuery } from '@wayfinder/shared';
import type { TripService } from '../services/trips.js';
import { parseRequest } from '../validate.js';

export function tripsRouter(trips: TripService, nameLookups: RequestHandler): Router {
  const router = Router();

  router.get('/trips', nameLookups, async (req, res) => {
    const query = parseRequest(TripsQuery, req.query, 'Query', '(query)');
    res.json(await trips.list(req.session, query));
  });

  router.get('/trips/:id', nameLookups, async (req, res) => {
    res.json(await trips.get(req.session, String(req.params.id)));
  });

  router.delete('/trips/:id', async (req, res) => {
    await trips.delete(req.session, req.params.id);
    res.status(204).end();
  });

  router.delete('/trips', async (req, res) => {
    await trips.deleteAll(req.session);
    res.status(204).end();
  });

  return router;
}
