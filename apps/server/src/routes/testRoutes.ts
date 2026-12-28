// Mounted ONLY when NODE_ENV=test. Gives tests a mutation (/echo) and a throwing route (/__boom).
import { Router } from 'express';
import { z } from 'zod';
import { validateBody } from '../validate.js';

const EchoBody = z.object({
  message: z.string().min(1).max(200),
  count: z.number().int().nonnegative().optional(),
});

export function testRouter(): Router {
  const router = Router();
  router.post('/echo', validateBody(EchoBody), (req, res) => {
    res.json(req.body);
  });
  router.get('/__boom', () => {
    throw new Error('secret internal detail: connection string postgres://should-not-leak');
  });
  return router;
}
