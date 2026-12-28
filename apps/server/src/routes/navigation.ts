// AI-free search, suggestions and route preview. Coordinates arrive only in POST bodies, which are never logged.
import { Router } from 'express';
import {
  PlacePickRequest,
  PlaceSuggestRequest,
  PlacesSearchRequest,
  RoutePreviewRequest,
  type PlacesSearchResponse,
} from '@wayfinder/shared';
import { sessionRateLimit } from '../middleware/rateLimit.js';
import type { RefStore } from '../refs/refStore.js';
import { locateSearch } from '../services/candidateLocations.js';
import type { NavigationService } from '../services/navigation.js';
import type { PhotoService } from '../services/photos.js';
import type { PlaceSuggestions } from '../services/placeSuggestions.js';
import { validateBody } from '../validate.js';

export function navigationRouter(
  navigation: NavigationService,
  refs: RefStore,
  suggestions: PlaceSuggestions,
  limits: { searchesPerMinute: number; suggestionsPerMinute: number },
  photos: PhotoService,
): Router {
  const router = Router();
  // One bucket for searches, picks and previews. Typing has its own and cannot use it up.
  const limit = sessionRateLimit(limits.searchesPerMinute);
  const typing = sessionRateLimit(limits.suggestionsPerMinute);
  /** What a page needs besides the verified facts: whether there is a photo, and where it is. */
  const forDisplay = (found: PlacesSearchResponse, sessionId: string) =>
    locateSearch(photos.decorateSearch(found, sessionId), refs, sessionId);

  router.post('/places/search', limit, validateBody(PlacesSearchRequest), async (req, res) => {
    const body = req.body as PlacesSearchRequest;
    const { sessionId } = req.session;
    const found = await navigation.searchPlaces(body, sessionId, { userText: body.query });
    res.json(forDisplay(found, sessionId));
  });

  router.post('/places/suggest', typing, validateBody(PlaceSuggestRequest), async (req, res) => {
    const body = req.body as PlaceSuggestRequest;
    const found = await suggestions.suggest(body, req.session.sessionId);
    res.set('Cache-Control', 'no-store').json(found);
  });

  router.post('/places/suggest/pick', limit, validateBody(PlacePickRequest), async (req, res) => {
    const { sessionId } = req.session;
    const picked = await suggestions.pick(req.body as PlacePickRequest, sessionId);
    const { candidates } = forDisplay({ candidates: [picked] }, sessionId);
    res.set('Cache-Control', 'no-store').json(candidates[0]);
  });

  router.post('/routes/preview', limit, validateBody(RoutePreviewRequest), async (req, res) => {
    const body = req.body as RoutePreviewRequest;
    res.json(await navigation.previewByHand(body, req.session.sessionId));
  });

  return router;
}
