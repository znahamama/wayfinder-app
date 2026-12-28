// Suggestions while the user types a place, and the place they pick (UX-03). Nothing here is stored
// in PostgreSQL or logged, and the model has no part in it.
import type {
  Candidate,
  PlacePickRequest,
  PlaceSuggestRequest,
  PlaceSuggestResponse,
} from '@wayfinder/shared';
import { isNamedBy } from '../ai/grounding.js';
import { ProviderError } from '../maps/errors.js';
import { sanitizePlace, sanitizePlaceText } from '../maps/sanitize.js';
import type { MapsProvider, Suggestion } from '../maps/types.js';
import type { SuggestionStore } from '../refs/suggestionStore.js';
import type { NavigationService } from './navigation.js';

/** Later than this the user has typed on. */
const TIMEOUT_MS = 2_500;
const MAX_SUGGESTIONS = 5;

export interface SuggestionDeps {
  maps: MapsProvider;
  navigation: NavigationService;
  suggestions: SuggestionStore;
  enabled: boolean;
}

export class PlaceSuggestions {
  constructor(private readonly deps: SuggestionDeps) {}

  /** Empty when switched off and when the provider fails: the user can still search. */
  async suggest(
    { input, sessionToken, near }: PlaceSuggestRequest,
    sessionId: string,
  ): Promise<PlaceSuggestResponse> {
    const { maps, navigation, suggestions, enabled } = this.deps;
    if (!enabled) return { suggestions: [] };
    const bias = navigation.textBias(near && navigation.locationOf(near, sessionId));
    let found: Suggestion[];
    try {
      const signal = AbortSignal.timeout(TIMEOUT_MS);
      found = await maps.autocomplete({ input, sessionToken, ...bias }, signal);
    } catch (err) {
      if (err instanceof ProviderError) return { suggestions: [] }; // logged by the adapter
      throw err;
    }
    const shown = found.flatMap(({ placeId, ...texts }) => {
      const mainText = sanitizePlaceText(texts.mainText);
      const secondaryText = sanitizePlaceText(texts.secondaryText ?? '') || null;
      return mainText ? [{ placeId, mainText, secondaryText }] : [];
    });
    return {
      suggestions: shown.slice(0, MAX_SUGGESTIONS).map(({ placeId, ...texts }) => ({
        suggestionRef: suggestions.issue({ placeId, typed: input, sessionToken }, sessionId),
        ...texts,
      })),
    };
  }

  /** The picked place, as a search would give it. The suggestion stays, so a failure can be retried. */
  async pick(
    { suggestionRef, sessionToken }: PlacePickRequest,
    sessionId: string,
  ): Promise<Candidate> {
    const { maps, navigation, suggestions } = this.deps;
    const { placeId, typed } = suggestions.resolve(suggestionRef, sessionToken, sessionId);
    const place = sanitizePlace(await maps.getPlaceDetails(placeId, sessionToken));
    // What was typed may be stored as the label of the place, so it must be true for it (D15).
    const userText = isNamedBy(typed, place) ? typed : undefined;
    return navigation.issueCandidate(place, sessionId, { userText });
  }
}
