// The start that a request names in its words. The text arrives in the body, which is never logged,
// and the answer may not be kept by anybody on the way.
import { Router, type RequestHandler } from 'express';
import { StartInTextRequest, type Candidate, type StartInTextResponse } from '@wayfinder/shared';
import type { RefStore } from '../refs/refStore.js';
import { locateSearch } from '../services/candidateLocations.js';
import type { StartReader } from '../services/startInText.js';
import { validateBody } from '../validate.js';

export function startRouter(starts: StartReader, refs: RefStore, limit: RequestHandler): Router {
  const router = Router();

  router.post('/places/start', limit, validateBody(StartInTextRequest), async (req, res) => {
    const { text } = req.body as StartInTextRequest;
    const { userId, sessionId } = req.session;
    const found = await starts.read(text, { userId, sessionId });
    /** With its position, for the pin on the map. */
    const located = (candidates: Candidate[]) =>
      locateSearch({ candidates }, refs, sessionId).candidates;
    const answer = (): StartInTextResponse => {
      if (found.kind === 'several') return { ...found, places: located(found.places) };
      if (found.kind !== 'place' && found.kind !== 'saved') return found;
      const place = located([found.place])[0] ?? found.place;
      if (found.kind === 'saved' || !found.others) return { ...found, place };
      return { ...found, place, others: located(found.others) };
    };
    res.set('Cache-Control', 'no-store').json(answer());
  });

  return router;
}
