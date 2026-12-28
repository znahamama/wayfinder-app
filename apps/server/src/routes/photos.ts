// Place photos for display (D18). Every failure is the same quick 404, so that the page shows its
// category tile: unknown, foreign or expired refs, a place that may not show one, photos switched
// off, no photo, a limit reached, and Google failing.
import { Router, type Request } from 'express';
import { z } from 'zod';
import { PhotoQuery, PhotoSize } from '@wayfinder/shared';
import { NO_PHOTO, photoRateLimit } from '../middleware/rateLimit.js';
import type { PhotoService } from '../services/photos.js';
import { parseRequest } from '../validate.js';

const HOUR_MS = 60 * 60_000;
const ImageQuery = z.strictObject({ size: PhotoSize });

export function photosRouter(
  photos: PhotoService,
  limits: { perMinute: number; mediaCallsPerHour: number },
): Router {
  const router = Router();
  const minute = photoRateLimit(limits.perMinute, 60_000); // both routes, every request
  const billed = photoRateLimit(limits.mediaCallsPerHour, HOUR_MS, {
    makesMediaCall: (req: Request) => req.path.endsWith('/photo') || req.query.size !== undefined,
  });

  router.get('/places/:ref/photo', minute, billed, async (req, res) => {
    const { size } = parseRequest(ImageQuery, req.query, 'The query');
    const uri = await photos.image(String(req.params.ref), req.session.sessionId, size);
    if (!uri) return void res.status(404).json(NO_PHOTO);
    // The user's own browser may reuse it. The server keeps nothing.
    res.set('Cache-Control', 'private, max-age=900').redirect(302, uri);
  });

  router.get('/places/:ref/photo/credit', minute, billed, async (req, res) => {
    const { size } = parseRequest(PhotoQuery, req.query, 'The query');
    const credit = await photos.credit(String(req.params.ref), req.session.sessionId, size);
    res.set('Cache-Control', 'no-store');
    if (!credit) return void res.status(404).json(NO_PHOTO);
    res.json(credit);
  });

  return router;
}
