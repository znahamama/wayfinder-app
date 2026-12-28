// A street name for the user's position, for display only (UX-02). Neither the position nor the
// label is stored, cached or logged, and nothing else in the server reads them.
import type { LocationLabelRequest } from '@wayfinder/shared';
import { ProviderError } from '../maps/errors.js';
import { exactHaversineMeters } from '../maps/geo.js';
import { sanitizePlaceText } from '../maps/sanitize.js';
import type { MapsProvider, StreetAddress } from '../maps/types.js';

const TIMEOUT_MS = 2_500;
/** Up to here the position is good enough for a house number. */
const HOUSE_ACCURACY_M = 50;
/** Up to here it is good enough for a street. */
const STREET_ACCURACY_M = 200;
/** Google gives the nearest address it knows, so a number from further away is another house. */
const HOUSE_DISTANCE_M = 100;
/** "230", "12A", "14-16", "7 1/2". Anything else is not shown as a number. */
const HOUSE_NUMBER = /^\d[\p{L}\d /-]{0,9}$/u;

export class LocationLabels {
  constructor(private readonly deps: { maps: MapsProvider; enabled: boolean }) {}

  /** Null for every reason not to have a label, a failing provider included. */
  async label({ lat, lng, accuracyM }: LocationLabelRequest): Promise<string | null> {
    const { maps, enabled } = this.deps;
    if (!enabled || accuracyM > STREET_ACCURACY_M) return null;
    const position = { lat, lng };
    let address: StreetAddress | null;
    try {
      address = await maps.reverseGeocode(position, AbortSignal.timeout(TIMEOUT_MS));
    } catch (err) {
      if (err instanceof ProviderError) return null;
      throw err;
    }
    if (!address) return null;
    // Cleaned by itself first: a number must never be left without its street.
    const street = sanitizePlaceText(address.street);
    if (!street) return null;
    const { houseNumber, location } = address;
    // Only the number depends on the distance. A street's own location can be far along it.
    const isThisHouse =
      accuracyM <= HOUSE_ACCURACY_M &&
      location !== null &&
      exactHaversineMeters(position, location) <= HOUSE_DISTANCE_M;
    if (!isThisHouse || !houseNumber || !HOUSE_NUMBER.test(houseNumber)) return street;
    return sanitizePlaceText(`${houseNumber} ${street}`);
  }
}
