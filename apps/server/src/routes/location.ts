// A street name for the user's position (UX-02). The position arrives in the body, which is never
// logged, and the answer may not be kept by anybody on the way.
import { Router, type RequestHandler } from 'express';
import { LocationLabelRequest, type LocationLabelResponse } from '@wayfinder/shared';
import type { LocationLabels } from '../services/locationLabel.js';
import { validateBody } from '../validate.js';

export function locationRouter(labels: LocationLabels, limit: RequestHandler): Router {
  const router = Router();

  router.post('/location/label', limit, validateBody(LocationLabelRequest), async (req, res) => {
    const label = await labels.label(req.body as LocationLabelRequest);
    res.set('Cache-Control', 'no-store').json({ label } satisfies LocationLabelResponse);
  });

  return router;
}
