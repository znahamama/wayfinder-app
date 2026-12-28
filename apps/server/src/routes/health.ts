import { Router } from 'express';
import type { HealthResponse } from '@wayfinder/shared';
import type { Db } from '../db.js';
import { AppError } from '../errors.js';

/** Liveness plus a database round-trip. Mounted before the session middleware: probes create no rows. */
export function healthRouter(db: Db): Router {
  const router = Router();
  router.get('/health', async (req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
    } catch (err) {
      req.log.warn({ err }, 'health check: database unreachable');
      throw new AppError(503, 'db_unavailable', 'Database is unavailable');
    }
    const body: HealthResponse = { status: 'ok', db: 'ok' };
    res.json(body);
  });
  return router;
}
