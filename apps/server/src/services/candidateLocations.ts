// Coordinates of the places a user chooses between, for pins on the map (UX-08). The HTTP routes add
// them once a search or a turn has finished, so the model, the trace and the database never see them.
// They come from the place behind the ref, in memory: nothing here asks Google.
import type { Candidate, PlacesSearchResponse, PlanTurnResponse } from '@wayfinder/shared';
import { LatLngSchema } from '../maps/types.js';
import type { RefStore } from '../refs/refStore.js';

export function locateSearch(
  response: PlacesSearchResponse,
  refs: RefStore,
  sessionId: string,
): PlacesSearchResponse {
  return { candidates: response.candidates.map((c) => locate(c, refs, sessionId)) };
}

/** Only a clarification has candidates. Every other answer is returned as it is. */
export function locateTurn(
  response: PlanTurnResponse,
  refs: RefStore,
  sessionId: string,
): PlanTurnResponse {
  if (response.kind !== 'clarification') return response;
  return { ...response, options: response.options.map((c) => locate(c, refs, sessionId)) };
}

/** A copy with the location, or the candidate as it is when there is no valid one. Never throws. */
function locate(candidate: Candidate, refs: RefStore, sessionId: string): Candidate {
  try {
    const { location } = refs.resolvePlace(candidate.ref, sessionId);
    const valid = LatLngSchema.safeParse(location);
    return valid.success ? { ...candidate, location: valid.data } : candidate;
  } catch {
    return candidate; // unknown, another session's or expired: all the same
  }
}
