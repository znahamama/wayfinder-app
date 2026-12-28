import { Router, type Request, type Response } from 'express';
import type { MeResponse } from '@wayfinder/shared';
import type { Db } from '../db.js';

export function meRouter(opts: {
  db: Db;
  /** Drops what the server holds in memory for a session, and keeps nothing for it any more. */
  closeSession: (sessionId: string) => void;
  clearCookie: (res: Response) => void;
}): Router {
  const router = Router();
  router.get('/me', (req, res) => {
    const body: MeResponse = {
      userId: req.session.userId,
      sessionExpiresAt: req.session.expiresAt.toISOString(),
    };
    res.json(body);
  });

  /** Everything of this user. One statement: the foreign keys delete the rest with the user. */
  router.delete('/me', async (req: Request, res: Response) => {
    const { userId, sessionId } = req.session;
    await opts.db.user.deleteMany({ where: { id: userId } });
    opts.closeSession(sessionId); // at once: a request in flight may be about to store something
    opts.clearCookie(res);
    res.status(204).end();
  });
  return router;
}
