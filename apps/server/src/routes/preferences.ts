// The saved preferences of the user of the session. What is saved is only in the bodies, which are
// never logged, and the paths hold nothing but an id.
import { Router } from 'express';
import { ReplacePreferenceRequest, SavePreferenceRequest } from '@wayfinder/shared';
import { sessionRateLimit } from '../middleware/rateLimit.js';
import type { PreferenceService } from '../services/preferences.js';
import { validateBody } from '../validate.js';

export function preferencesRouter(preferences: PreferenceService, limitPerMinute: number): Router {
  const router = Router();
  const limit = sessionRateLimit(limitPerMinute);

  router.get('/preferences', limit, async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await preferences.list(req.session));
  });

  router.post('/preferences', limit, validateBody(SavePreferenceRequest), async (req, res) => {
    const saved = await preferences.save(req.session, req.body as SavePreferenceRequest);
    res.status(201).json(saved);
  });

  router.put(
    '/preferences/:id',
    limit,
    validateBody(ReplacePreferenceRequest),
    async (req, res) => {
      const id = String(req.params.id);
      res.json(await preferences.replace(req.session, id, req.body as ReplacePreferenceRequest));
    },
  );

  router.delete('/preferences/:id', limit, async (req, res) => {
    await preferences.delete(req.session.userId, String(req.params.id));
    res.status(204).end();
  });

  return router;
}
