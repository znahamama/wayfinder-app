// Place photos for display only (D18). Nothing from Google's photo answers outlives the request that
// asked for them: every request makes its own Place Details call for the photos and, for an image,
// one Place Photos call. The model never sees any of it, and Postgres never stores it.
import {
  PHOTO_IMAGE_ORIGIN,
  photoEligible,
  type Category,
  type Candidate,
  type PhotoCredit,
  type PhotoCreditWithImage,
  type PhotoSize,
  type PlanStop,
  type PlanTurnResponse,
  type PlacesSearchResponse,
} from '@wayfinder/shared';
import type { Logger } from 'pino';
import type { MapsProvider, Place } from '../maps/types.js';
import type { RefStore } from '../refs/refStore.js';

export const PHOTO_WIDTH_PX: Readonly<Record<PhotoSize, number>> = { thumb: 128, large: 800 };

/** Every Google call for photos, by kind. Details with `photos` is free; media calls are billed. */
export class PhotoCalls {
  details = 0;
  media = 0;
}

export interface PhotoDeps {
  maps: MapsProvider;
  refs: RefStore;
  logger: Logger;
  enabled: boolean;
  calls: PhotoCalls;
}

export class PhotoService {
  constructor(private readonly deps: PhotoDeps) {}

  get enabled(): boolean {
    return this.deps.enabled;
  }

  /** A link to the image, for a redirect. Null for every kind of failure. */
  async image(ref: string, sessionId: string, size: PhotoSize): Promise<string | null> {
    const found = await this.fresh(ref, sessionId, size, 'image');
    return found?.imageUri ?? null;
  }

  /** The credit alone, or one photo chosen once with its credit and its image. Null on failure. */
  async credit(
    ref: string,
    sessionId: string,
    size?: PhotoSize,
  ): Promise<PhotoCredit | PhotoCreditWithImage | null> {
    const found = await this.fresh(ref, sessionId, size, size ? 'credit_image' : 'credit');
    if (!found) return null;
    const credit = { authors: found.photo.authors, photoMapsUri: found.photo.googleMapsUri };
    return found.imageUri ? { ...credit, imageUri: found.imageUri } : credit;
  }

  /** Sets `hasPhoto` on every place shown in a planning answer. Synchronous: nothing waits. */
  decorateTurn(response: PlanTurnResponse, sessionId: string): PlanTurnResponse {
    if (!this.enabled) return response;
    if (response.kind === 'plan' || response.kind === 'no_feasible_plan') {
      const variants = response.kind === 'plan' ? [response, ...response.alternatives] : [];
      const options = response.kind === 'no_feasible_plan' ? response.options : [];
      for (const variant of [...variants, ...options]) {
        variant.stops = variant.stops.map((stop) => this.mark(stop, sessionId));
      }
    }
    if (response.kind === 'clarification') {
      response.options = response.options.map((option) => this.mark(option, sessionId));
    }
    return response;
  }

  decorateSearch(response: PlacesSearchResponse, sessionId: string): PlacesSearchResponse {
    if (!this.enabled) return response;
    return { candidates: response.candidates.map((c) => this.mark(c, sessionId)) };
  }

  private mark<T extends PlanStop | Candidate>(shown: T, sessionId: string): T {
    const place = this.eligible(shown.ref, sessionId, shown.category);
    return place ? { ...shown, hasPhoto: place.hasPhoto === true } : shown;
  }

  /** The place behind an own, live ref that may show a photo. */
  private eligible(ref: string, sessionId: string, shownAs?: Category): Place | null {
    try {
      const place = this.deps.refs.resolvePlace(ref, sessionId);
      const category = shownAs ?? this.deps.refs.foundBy(ref, sessionId).category;
      return photoEligible(category) ? place : null;
    } catch {
      return null; // unknown, another session's or expired: all the same
    }
  }

  private async fresh(
    ref: string,
    sessionId: string,
    size: PhotoSize | undefined,
    operation: 'image' | 'credit' | 'credit_image',
  ) {
    const { maps, logger, calls } = this.deps;
    const counts = { detailsCalls: 0, mediaCalls: 0 };
    const done = (outcome: string) =>
      logger.info({ operation: `photo.${operation}`, ...counts, outcome }, 'place photo');
    if (!this.enabled) {
      done('disabled');
      return null;
    }
    const place = this.eligible(ref, sessionId);
    if (!place || place.hasPhoto !== true) {
      done('not_offered');
      return null;
    }
    try {
      counts.detailsCalls += 1;
      calls.details += 1;
      const photo = await maps.getPlacePhoto(place.placeId);
      // A photo is shown only with its credit, so one without an author is not shown at all.
      if (!photo || photo.authors.length === 0) {
        done('no_photo');
        return null;
      }
      if (!size) {
        done('ok');
        return { photo, imageUri: null };
      }
      counts.mediaCalls += 1;
      calls.media += 1;
      const imageUri = await maps.getPhotoUri(photo.name, PHOTO_WIDTH_PX[size]);
      if (!imageUri.startsWith(`${PHOTO_IMAGE_ORIGIN}/`)) {
        done('other_host');
        return null;
      }
      done('ok');
      return { photo, imageUri };
    } catch (err) {
      done(err instanceof Error ? err.name : 'error');
      return null;
    }
  }
}
