// Names of saved places. They are not stored (D15), so they are fetched again by place ID.
import { ProviderError } from '../maps/errors.js';
import { sanitizePlace } from '../maps/sanitize.js';
import type { MapsProvider, PlaceName } from '../maps/types.js';
import type { PlaceNameCache } from '../refs/placeNameCache.js';

/** A view must open quickly even when the provider does not answer. */
const NAMES_TIMEOUT_MS = 3_000;

export class PlaceNames {
  constructor(private readonly deps: { maps: MapsProvider; names: PlaceNameCache }) {}

  /** In the order given. Null where the provider cannot say. */
  lookUp(placeIds: readonly string[], sessionId: string): Promise<(PlaceName | null)[]> {
    const signal = AbortSignal.timeout(NAMES_TIMEOUT_MS);
    return Promise.all(placeIds.map((placeId) => this.nameOf(placeId, sessionId, signal)));
  }

  /** Without asking the provider. */
  cached(placeId: string, sessionId: string): PlaceName | null {
    return this.deps.names.get(placeId, sessionId) ?? null;
  }

  private async nameOf(
    placeId: string,
    sessionId: string,
    signal: AbortSignal,
  ): Promise<PlaceName | null> {
    const cached = this.cached(placeId, sessionId);
    if (cached) return cached;
    try {
      const name = sanitizePlace(await this.deps.maps.getPlace(placeId, signal));
      this.deps.names.set(placeId, name, sessionId);
      return name;
    } catch (err) {
      if (err instanceof ProviderError) return null; // logged by the adapter
      throw err;
    }
  }
}
