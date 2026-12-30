// The MapsProvider contract: normalized, validated types that hide which provider is behind them.
// `null` always means "the provider did not say". It is never replaced by a default.
import { z } from 'zod';
import { FuelType, RouteSource } from '@wayfinder/shared';
import type { LatLng, LocationBias } from '../providers/google/client.js';
import { ProviderInvalidResponse } from './errors.js';
import { OpeningHours } from './hours.js';

export type { LatLng, LocationBias };

export const LatLngSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const Place = z.object({
  placeId: z.string().min(1),
  name: z.string().min(1),
  shortAddress: z.string().optional(),
  location: LatLngSchema,
  primaryType: z.string().optional(),
  types: z.array(z.string()).nullable(),
  openNow: z.boolean().nullable(),
  openingHours: OpeningHours.nullable(),
  accessibility: z.object({
    wheelchairParking: z.boolean().nullable(),
    wheelchairEntrance: z.boolean().nullable(),
  }),
  /** Null when nothing is known. A type that is missing from a list is not sold there. */
  fuelTypes: z.array(FuelType).nullable(),
  /**
   * The provider has at least one photo of it. Only this fact is kept: photo names and credits are
   * fetched again for each request (D18), never held.
   */
  hasPhoto: z.boolean().optional(),
});
export type Place = z.infer<typeof Place>;

/** The first photo of a place, as one Place Details request gave it. Used for that request only. */
export interface PlacePhoto {
  /** "places/…/photos/…". It expires, and it is never kept (D18). */
  name: string;
  authors: { name: string; uri: string | null }[];
  /** The photo on Google Maps. */
  googleMapsUri: string | null;
}

/** What a saved trip needs to show a place again. */
export const PlaceName = Place.pick({ placeId: true, name: true, shortAddress: true });
export type PlaceName = z.infer<typeof PlaceName>;

/** The street at a position, in the provider's own words: clean it before it is shown. */
export const StreetAddress = z.object({
  street: z.string().min(1),
  houseNumber: z.string().nullable(),
  /** Where the address is. It can be far from the position that was asked about. */
  location: LatLngSchema.nullable(),
});
export type StreetAddress = z.infer<typeof StreetAddress>;

/** One line of a suggestion list, in the provider's own words: clean it before it is shown. */
export const Suggestion = z.object({
  placeId: z.string().min(1),
  mainText: z.string(),
  secondaryText: z.string().nullable(),
});
export type Suggestion = z.infer<typeof Suggestion>;

const Metres = z.number().int().nonnegative();
const Seconds = z.number().int().nonnegative();

/** A total further than this from the sum of its legs makes the whole route unusable. */
const MAX_LEG_GAP_SECONDS = 60;

/**
 * `durationSeconds` is the one driving total: the longer of what the provider gives for the route
 * and the sum of its legs. Everything that is shown or decided uses it.
 */
export const Route = z
  .object({
    distanceMeters: Metres,
    durationSeconds: Seconds,
    legs: z.array(z.object({ distanceMeters: Metres, durationSeconds: Seconds })).min(1),
    encodedPolyline: z.string().min(1),
    source: RouteSource,
    /** Where each leg ends on the road. Navigation needs it; it is not part of a route preview. */
    legEnds: z.array(LatLngSchema).optional(),
    /** The leg of each U-turn that the provider names. Only when `uTurns` was asked for. */
    uTurnLegs: z.array(z.number().int().nonnegative()).optional(),
  })
  .transform((route, ctx) => {
    const legs = route.legs.reduce((sum, leg) => sum + leg.durationSeconds, 0);
    if (Math.abs(legs - route.durationSeconds) > MAX_LEG_GAP_SECONDS) {
      ctx.addIssue({ code: 'custom', message: 'the legs do not add up' });
      return z.NEVER;
    }
    return { ...route, durationSeconds: Math.max(legs, route.durationSeconds) };
  });
export type Route = z.infer<typeof Route>;

/**
 * One origin/destination pair, with figures only when `status` is `ok`. `no_route`: the provider
 * says that none exists. `unavailable`: it could not say, which proves nothing.
 */
export const MatrixElement = z.object({
  originIndex: z.number().int().nonnegative(),
  destinationIndex: z.number().int().nonnegative(),
  status: z.enum(['ok', 'no_route', 'unavailable']),
  distanceMeters: Metres.nullable(),
  durationSeconds: Seconds.nullable(),
});
export type MatrixElement = z.infer<typeof MatrixElement>;

/** Throws unless there is exactly one element for every pair. */
export function assertCompleteMatrix(
  elements: readonly MatrixElement[],
  origins: number,
  destinations: number,
): void {
  const pairs = new Set(
    elements
      .filter((e) => e.originIndex < origins && e.destinationIndex < destinations)
      .map((e) => e.originIndex * destinations + e.destinationIndex),
  );
  const expected = origins * destinations;
  if (elements.length !== expected || pairs.size !== expected) {
    throw new ProviderInvalidResponse(true);
  }
}

export type RoutePoint = { placeId: string } | { location: LatLng };
/** `heading` is the direction of travel, a whole number of degrees from 0 (north) to 359. */
export type RouteOrigin = { placeId: string } | { location: LatLng; heading?: number };

export interface SearchTextArgs {
  query: string;
  bias?: LocationBias;
  regionCode?: string;
  alongRoutePolyline?: string;
  /** Around the start, and yet for a stop. For counting only: the provider is not told. */
  forStop?: true;
  /** Narrowing only. Callers must still verify category membership from `types`. */
  includedType?: string;
  maxResults: number;
}

export interface AutocompleteArgs {
  /** What the user has typed so far. */
  input: string;
  /** The same for the whole typing session, and for the Details call that ends it. */
  sessionToken: string;
  bias: LocationBias;
  regionCode?: string;
}

export interface SearchNearbyArgs {
  /** Narrowing only. Callers must still verify category membership from `types`. */
  includedTypes: readonly string[];
  center: LatLng;
  radiusMeters: number;
  maxResults: number;
}

/** A point to drive through without a stop. It makes no leg of its own. */
export type ThroughPoint = { location: LatLng; via: true };

export interface ComputeRouteArgs {
  origin: RouteOrigin;
  intermediates: (RoutePoint | ThroughPoint)[];
  destination: RoutePoint;
  /** The provider is asked to avoid toll roads. It may use one all the same, and does not say so. */
  avoidTolls?: boolean;
  /** Ask for the U-turns of the route too. */
  uTurns?: boolean;
}

/** Without `avoidTolls`: Google's guide says that a matrix does not support it. */
export interface ComputeMatrixArgs {
  origins: RoutePoint[];
  destinations: RoutePoint[];
}

/**
 * Every method makes one provider call, never retries, and throws only ProviderError.
 * An aborted `signal` cancels the call, which then fails as a timeout.
 */
export interface MapsProvider {
  searchText(args: SearchTextArgs, signal?: AbortSignal): Promise<Place[]>;
  searchNearby(args: SearchNearbyArgs, signal?: AbortSignal): Promise<Place[]>;
  geocode(query: string, signal?: AbortSignal): Promise<Place[]>;
  /** The nearest address with a street. Null when the provider knows none. */
  reverseGeocode(location: LatLng, signal?: AbortSignal): Promise<StreetAddress | null>;
  /** Looks up one place by its ID, with the minimal fields for showing it. */
  getPlace(placeId: string, signal?: AbortSignal): Promise<PlaceName>;
  /** Suggestions for an unfinished text. */
  autocomplete(args: AutocompleteArgs, signal?: AbortSignal): Promise<Suggestion[]>;
  /**
   * One place by its ID, with the fields of a search. With the token of a typing session, it ends
   * that session.
   */
  getPlaceDetails(
    placeId: string,
    sessionToken: string | undefined,
    signal?: AbortSignal,
  ): Promise<Place>;
  /** Null when the provider answered but no route connects the points. */
  computeRoute(args: ComputeRouteArgs, signal?: AbortSignal): Promise<Route | null>;
  computeMatrix(args: ComputeMatrixArgs, signal?: AbortSignal): Promise<MatrixElement[]>;
  /** The first photo of a place and its credit. Null when it has none. Place Details, `photos`. */
  getPlacePhoto(placeId: string, signal?: AbortSignal): Promise<PlacePhoto | null>;
  /** A short-lived link to the image of a photo that `getPlacePhoto` just returned. */
  getPhotoUri(name: string, maxWidthPx: number, signal?: AbortSignal): Promise<string>;
}

/** Validate provider data. The zod issues are dropped: they could describe provider content. */
export function parseProvider<S extends z.ZodType>(
  schema: S,
  value: unknown,
  retryable = false,
): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ProviderInvalidResponse(retryable);
  return result.data;
}
