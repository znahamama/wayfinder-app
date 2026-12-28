// MapsProvider on Google Maps Platform. Each method makes exactly one HTTP call with a minimal
// field mask, maps failures to ProviderError and normalizes the body.
// Logs carry operation, outcome, latency and counts only: no queries, names, coordinates or URLs.
import type { FuelType, RouteSource } from '@wayfinder/shared';
import type { Logger } from 'pino';
import { z } from 'zod';
import * as google from '../providers/google/client.js';
import {
  ProviderError,
  ProviderInvalidResponse,
  ProviderRejected,
  ProviderUnavailable,
} from './errors.js';
import { clockMinutes, type OpeningHours } from './hours.js';
import { sanitizePlaceText } from './sanitize.js';
import {
  MatrixElement,
  Place,
  PlaceName,
  Route,
  StreetAddress,
  parseProvider,
  type AutocompleteArgs,
  type ComputeMatrixArgs,
  type ComputeRouteArgs,
  type LatLng,
  type MapsProvider,
  type PlacePhoto,
  type SearchNearbyArgs,
  type SearchTextArgs,
  type Suggestion,
} from './types.js';

const TIMEOUT_MS = 8_000;

// Never add editorialSummary, reviews or priceLevel. Photos are allowed for
// display only (D18): a search keeps only whether a photo exists, and photo names and credits are
// asked for again for each photo request, never kept and never given to the model.
export const PLACE_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.shortFormattedAddress',
  'places.location',
  'places.primaryType',
  'places.types',
  'places.currentOpeningHours.openNow',
  'places.currentOpeningHours.periods',
  'places.regularOpeningHours.periods',
  'places.accessibilityOptions',
  'places.fuelOptions',
  'places.photos',
].join(',');

/** The same fields for Place Details, whose answer is the place itself. */
export const PLACE_DETAILS_FIELD_MASK = PLACE_FIELD_MASK.replaceAll('places.', '');

/** What a line of the list shows, and the ID to look the place up with. */
export const SUGGESTION_FIELD_MASK = [
  'suggestions.placePrediction.placeId',
  'suggestions.placePrediction.structuredFormat.mainText.text',
  'suggestions.placePrediction.structuredFormat.secondaryText.text',
].join(',');

/** Place Details billed as Essentials (IDs Only): the photos with their credits, nothing else. */
export const PLACE_PHOTO_FIELD_MASK = 'photos';

/** Photo requests must never keep anything waiting for long: a failure is a category tile. */
const PHOTO_TIMEOUT_MS = 3_000;

export const PLACE_NAME_FIELD_MASK = 'id,displayName,shortFormattedAddress';

export const ROUTE_FIELD_MASK = [
  'routes.distanceMeters',
  'routes.duration',
  'routes.polyline.encodedPolyline',
  'routes.legs.distanceMeters',
  'routes.legs.duration',
  'routes.legs.endLocation.latLng',
  'fallbackInfo',
].join(',');

/** The steps are asked for only where a U-turn matters: they make the answer much larger. */
const U_TURN_FIELD_MASK = `${ROUTE_FIELD_MASK},routes.legs.steps.navigationInstruction.maneuver`;

const MATRIX_FIELD_MASK = 'originIndex,destinationIndex,status,condition,distanceMeters,duration';

// ---- raw Google shapes (only the fields we read) ----

const HoursPoint = z.object({
  /** Present in currentOpeningHours only. */
  date: z.object({ year: z.number(), month: z.number(), day: z.number() }).optional(),
  truncated: z.boolean().optional(),
  day: z.number().int().min(0).max(6).default(0), // zero values are omitted
  hour: z.number().int().min(0).max(23).default(0),
  minute: z.number().int().min(0).max(59).default(0),
});
type HoursPoint = z.infer<typeof HoursPoint>;
const HoursPeriods = z
  .array(z.object({ open: HoursPoint, close: HoursPoint.optional() }))
  .optional();

const GooglePlace = z.object({
  id: z.string(),
  displayName: z.object({ text: z.string() }),
  shortFormattedAddress: z.string().optional(),
  location: z.object({ latitude: z.number(), longitude: z.number() }),
  primaryType: z.string().optional(),
  types: z.array(z.string()).optional(),
  currentOpeningHours: z
    .object({ openNow: z.boolean().optional(), periods: HoursPeriods })
    .optional(),
  regularOpeningHours: z.object({ periods: HoursPeriods }).optional(),
  accessibilityOptions: z
    .object({
      wheelchairAccessibleParking: z.boolean().optional(),
      wheelchairAccessibleEntrance: z.boolean().optional(),
    })
    .optional(),
  fuelOptions: z
    .object({ fuelPrices: z.array(z.object({ type: z.string() })).optional() })
    .optional(),
  // Read for their number only. The rest is dropped here (D18).
  photos: z.array(z.unknown()).optional(),
});
const GooglePlaces = z.object({
  places: z.array(GooglePlace).optional(), // Google omits the array when nothing matches
});

const Text = z.object({ text: z.string().optional() }).optional();
const GoogleSuggestions = z.object({
  suggestions: z
    .array(
      z.object({
        placePrediction: z
          .object({
            placeId: z.string().optional(),
            structuredFormat: z.object({ mainText: Text, secondaryText: Text }).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const GooglePlacePhotos = z.object({
  photos: z
    .array(
      z.object({
        name: z.string().regex(google.PHOTO_NAME),
        authorAttributions: z
          .array(z.object({ displayName: z.string().optional(), uri: z.string().optional() }))
          .optional(),
        googleMapsUri: z.string().optional(),
      }),
    )
    .optional(),
});

const GooglePhotoMedia = z.object({ photoUri: z.string() });

/** A link Google gave, kept only when it is https. Anything else is not shown. */
function httpsOrNull(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function normalizePlacePhoto(body: unknown): PlacePhoto | null {
  const first = parseProvider(GooglePlacePhotos, body).photos?.[0];
  if (!first) return null;
  return {
    name: first.name,
    authors: (first.authorAttributions ?? []).flatMap(({ displayName, uri }) => {
      // Shown as plain text: links, addresses and control characters are taken out.
      const name = displayName && sanitizePlaceText(displayName);
      return name ? [{ name, uri: httpsOrNull(uri) }] : [];
    }),
    googleMapsUri: httpsOrNull(first.googleMapsUri),
  };
}

const GooglePlaceName = z.object({
  id: z.string(),
  displayName: z.object({ text: z.string() }),
  shortFormattedAddress: z.string().optional(),
});

/** Rounded up: a fraction of a second must never turn a late arrival into one in time. */
const Duration = z
  .string()
  .regex(/^\d+(\.\d+)?s$/)
  .transform((value) => Math.ceil(parseFloat(value)));

/**
 * Google's JSON omits zero-valued numbers. A missing distance therefore means 0, but only when
 * the duration is also zero; otherwise the distance is really missing and the body is invalid.
 */
const Segment = z
  .object({ distanceMeters: z.number().optional(), duration: Duration })
  .transform(({ distanceMeters, duration }, ctx) => {
    if (distanceMeters === undefined && duration !== 0) {
      ctx.addIssue({ code: 'custom', message: 'distance missing' });
      return z.NEVER;
    }
    return { distanceMeters: distanceMeters ?? 0, durationSeconds: duration };
  });

const LegEnd = z
  .object({ latLng: z.object({ latitude: z.number(), longitude: z.number() }) })
  .optional();

const Steps = z
  .array(
    z.object({
      navigationInstruction: z.object({ maneuver: z.string().optional() }).optional(),
    }),
  )
  .optional();

const GoogleRoutes = z.object({
  routes: z
    .array(
      z.intersection(
        Segment,
        z.object({
          polyline: z.object({ encodedPolyline: z.string() }),
          legs: z.array(z.intersection(Segment, z.object({ endLocation: LegEnd, steps: Steps }))),
        }),
      ),
    )
    .optional(), // omitted when no route exists
  /** Present only when Google did not compute the route the way we asked. */
  fallbackInfo: z.unknown().optional(),
});

const GoogleMatrixElement = z.object({
  originIndex: z.number().default(0), // zero values are omitted
  destinationIndex: z.number().default(0),
  status: z.object({ code: z.number().optional() }).optional(),
  condition: z.string().optional(),
  distanceMeters: z.number().optional(),
  duration: Duration.optional(),
});
type GoogleMatrixElement = z.infer<typeof GoogleMatrixElement>;
const GoogleMatrix = z.array(GoogleMatrixElement);

const GoogleGeocode = z.object({
  status: z.string(),
  results: z
    .array(
      z.object({
        place_id: z.string(),
        formatted_address: z.string(),
        geometry: z.object({ location: z.object({ lat: z.number(), lng: z.number() }) }),
        types: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

const GoogleReverseGeocode = z.object({
  status: z.string(),
  results: z
    .array(
      z.object({
        address_components: z
          .array(z.object({ long_name: z.string(), types: z.array(z.string()) }))
          .default([]),
        geometry: z
          .object({ location: z.object({ lat: z.number(), lng: z.number() }).optional() })
          .optional(),
      }),
    )
    .optional(),
});

const GoogleError = z.object({ error: z.object({ status: z.string() }) });

// ---- normalization ----

type Periods = z.infer<typeof HoursPeriods>;

/** The hours of the coming days when Google has them, else the usual week. */
function normalizeHours(current: Periods, regular: Periods): OpeningHours | null {
  const dated = current?.every(({ open, close }) => open.date && (!close || close.date));
  if (current && dated) return { kind: 'dated', periods: readPeriods(current, onDate) };
  const weekly = regular ?? current;
  return weekly ? { kind: 'weekly', periods: readPeriods(weekly, inWeek) } : null;
}

function readPeriods(
  periods: NonNullable<Periods>,
  minutes: (point: HoursPoint) => number,
): OpeningHours['periods'] {
  return periods.map(({ open, close }) => ({
    open: minutes(open),
    close: close ? minutes(close) : null,
    truncated: close?.truncated ?? false,
  }));
}

const inWeek = ({ day, hour, minute }: HoursPoint) => (day * 24 + hour) * 60 + minute;

const onDate = ({ date, hour, minute, truncated }: HoursPoint) =>
  date
    ? // A cut-off close is given as 23:59 and stands for the end of that day.
      clockMinutes(date.year, date.month, date.day, hour, minute) +
      (truncated && hour === 23 && minute === 59 ? 1 : 0)
    : 0;

/** Google's other types (racing fuel, truck diesel, gas mixtures) are not ours to interpret. */
const FUEL_TYPES: Readonly<Record<string, FuelType>> = {
  REGULAR_UNLEADED: 'regular_unleaded',
  MIDGRADE: 'midgrade',
  PREMIUM: 'premium',
  DIESEL: 'diesel',
};

export function normalizePlaces(body: unknown): Place[] {
  const raw = parseProvider(GooglePlaces, body).places ?? [];
  return parseProvider(
    z.array(Place),
    raw.map((p) => ({
      placeId: p.id,
      name: p.displayName.text,
      shortAddress: p.shortFormattedAddress,
      location: { lat: p.location.latitude, lng: p.location.longitude },
      primaryType: p.primaryType,
      types: p.types ?? null,
      openNow: p.currentOpeningHours?.openNow ?? null,
      openingHours: normalizeHours(p.currentOpeningHours?.periods, p.regularOpeningHours?.periods),
      accessibility: {
        wheelchairParking: p.accessibilityOptions?.wheelchairAccessibleParking ?? null,
        wheelchairEntrance: p.accessibilityOptions?.wheelchairAccessibleEntrance ?? null,
      },
      fuelTypes: p.fuelOptions?.fuelPrices?.flatMap(({ type }) => FUEL_TYPES[type] ?? []) ?? null,
      hasPhoto: (p.photos?.length ?? 0) > 0,
    })),
  );
}

/** One that names no place, or has nothing to show, is left out. */
export function normalizeSuggestions(body: unknown): Suggestion[] {
  const { suggestions = [] } = parseProvider(GoogleSuggestions, body);
  return suggestions.flatMap(({ placePrediction }) => {
    const { placeId, structuredFormat } = placePrediction ?? {};
    const mainText = structuredFormat?.mainText?.text;
    if (!placeId || !mainText) return [];
    return [{ placeId, mainText, secondaryText: structuredFormat.secondaryText?.text ?? null }];
  });
}

/** The answer of Place Details, read exactly as one result of a search. */
export function normalizePlaceDetails(body: unknown): Place {
  const [place] = normalizePlaces({ places: [body] });
  if (!place) throw new ProviderInvalidResponse();
  return place;
}

/** What Google calls a road without a name (in English, the language we ask for). */
const NO_NAME = /^unnamed road$/i;

/**
 * The street of the first result that has one, and the number of that same result: a number from
 * another result could belong to another street. The formatted address is never read.
 */
export function normalizeStreetAddress(body: unknown): StreetAddress | null {
  const { status, results = [] } = parseProvider(GoogleReverseGeocode, body);
  // This API reports failures in the body of a 200 response.
  if (status === 'OVER_QUERY_LIMIT') throw new ProviderUnavailable('rate_limited');
  if (status === 'UNKNOWN_ERROR') throw new ProviderUnavailable('http_5xx');
  if (status !== 'OK' && status !== 'ZERO_RESULTS') throw new ProviderRejected(200);
  for (const { address_components: components, geometry } of results) {
    const named = (type: string) => components.find(({ types }) => types.includes(type))?.long_name;
    const street = named('route');
    if (!street) continue;
    if (NO_NAME.test(street.trim())) return null;
    return parseProvider(StreetAddress, {
      street,
      houseNumber: named('street_number') ?? null,
      location: geometry?.location ?? null,
    });
  }
  return null;
}

/** We always ask for TRAFFIC_AWARE. A mode we do not know supports no claim about traffic. */
function routeSource(fallbackInfo: unknown): RouteSource {
  if (fallbackInfo === undefined) return 'google_routes_traffic_aware';
  const parsed = z.object({ routingMode: z.string() }).safeParse(fallbackInfo);
  switch (parsed.data?.routingMode) {
    case 'FALLBACK_TRAFFIC_AWARE':
      return 'google_routes_traffic_aware';
    case 'FALLBACK_TRAFFIC_UNAWARE':
      return 'google_routes_without_live_traffic';
    default:
      return 'google_routes_estimate';
  }
}

const isUTurn = ({ navigationInstruction }: NonNullable<z.infer<typeof Steps>>[number]) =>
  /^UTURN_(LEFT|RIGHT)$/.test(navigationInstruction?.maneuver ?? '');

export function normalizeRoute(body: unknown, expectedLegs: number): Route | null {
  const { routes, fallbackInfo } = parseProvider(GoogleRoutes, body, true);
  const raw = routes?.[0];
  if (!raw) return null;
  if (raw.legs.length !== expectedLegs) throw new ProviderInvalidResponse(true);
  const ends = raw.legs.flatMap(({ endLocation }) =>
    endLocation ? [{ lat: endLocation.latLng.latitude, lng: endLocation.latLng.longitude }] : [],
  );
  return parseProvider(
    Route,
    {
      // All of them or none: a missing one would shift the others to the wrong stop.
      legEnds: ends.length === raw.legs.length ? ends : undefined,
      distanceMeters: raw.distanceMeters,
      durationSeconds: raw.durationSeconds,
      legs: raw.legs,
      uTurnLegs: raw.legs.some(({ steps }) => steps)
        ? raw.legs.flatMap(({ steps }, leg) => (steps?.some(isUTurn) ? [leg] : []))
        : undefined,
      encodedPolyline: raw.polyline.encodedPolyline,
      source: routeSource(fallbackInfo),
    },
    true,
  );
}

/** Only an explicit ROUTE_NOT_FOUND means that no route exists. */
function matrixStatus({ status, condition }: GoogleMatrixElement): MatrixElement['status'] {
  if ((status?.code ?? 0) !== 0) return 'unavailable';
  if (condition === 'ROUTE_EXISTS') return 'ok';
  return condition === 'ROUTE_NOT_FOUND' ? 'no_route' : 'unavailable';
}

export function normalizeMatrix(body: unknown): MatrixElement[] {
  const elements = parseProvider(GoogleMatrix, body, true).map((e) => {
    const status = matrixStatus(e);
    const distance = e.distanceMeters ?? (e.duration === 0 ? 0 : undefined);
    if (status === 'ok' && (distance === undefined || e.duration === undefined)) {
      throw new ProviderInvalidResponse(true);
    }
    return {
      originIndex: e.originIndex,
      destinationIndex: e.destinationIndex,
      status,
      distanceMeters: status === 'ok' ? distance : null,
      durationSeconds: status === 'ok' ? e.duration : null,
    };
  });
  return parseProvider(z.array(MatrixElement), elements, true);
}

function assertOk(res: google.ProviderResponse): void {
  if (res.failure === 'timeout') throw new ProviderUnavailable('timeout');
  if (res.failure || res.status === null) throw new ProviderUnavailable('network');
  if (res.status >= 200 && res.status < 300) return;
  const error = GoogleError.safeParse(res.body);
  if (res.status === 429 || (error.success && error.data.error.status === 'RESOURCE_EXHAUSTED')) {
    throw new ProviderUnavailable('rate_limited');
  }
  if (res.status >= 500) throw new ProviderUnavailable('http_5xx');
  throw new ProviderRejected(res.status);
}

export class GoogleMapsAdapter implements MapsProvider {
  private readonly timeoutMs: number;

  constructor(private readonly opts: { apiKey: string; logger: Logger; timeoutMs?: number }) {
    this.timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  }

  searchText(args: SearchTextArgs, signal?: AbortSignal): Promise<Place[]> {
    return this.run(
      'places.searchText',
      { alongRoute: Boolean(args.alongRoutePolyline), typed: Boolean(args.includedType) },
      () =>
        google.textSearch(this.opts.apiKey, {
          textQuery: args.query,
          fieldMask: PLACE_FIELD_MASK,
          alongRoutePolyline: args.alongRoutePolyline,
          bias: args.bias,
          regionCode: args.regionCode,
          includedType: args.includedType,
          pageSize: args.maxResults,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      normalizePlaces,
    );
  }

  searchNearby(args: SearchNearbyArgs, signal?: AbortSignal): Promise<Place[]> {
    return this.run(
      'places.searchNearby',
      { typeCount: args.includedTypes.length },
      () =>
        google.nearbySearch(this.opts.apiKey, {
          includedTypes: args.includedTypes,
          center: args.center,
          radiusMeters: args.radiusMeters,
          maxResultCount: args.maxResults,
          fieldMask: PLACE_FIELD_MASK,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      normalizePlaces,
    );
  }

  /** The Geocoding API returns addresses, not names, so `name` is the formatted address. */
  geocode(query: string, signal?: AbortSignal): Promise<Place[]> {
    return this.run(
      'geocode',
      {},
      () => google.geocode(this.opts.apiKey, query, this.timeoutMs, signal),
      (body) => {
        const { status, results = [] } = parseProvider(GoogleGeocode, body);
        // This API reports failures in the body of a 200 response.
        if (status === 'OVER_QUERY_LIMIT') throw new ProviderUnavailable('rate_limited');
        if (status === 'UNKNOWN_ERROR') throw new ProviderUnavailable('http_5xx');
        if (status !== 'OK' && status !== 'ZERO_RESULTS') throw new ProviderRejected(200);
        return parseProvider(
          z.array(Place),
          results.map((r) => ({
            placeId: r.place_id,
            name: r.formatted_address,
            location: r.geometry.location,
            types: r.types ?? null,
            openNow: null,
            openingHours: null,
            accessibility: { wheelchairParking: null, wheelchairEntrance: null },
            fuelTypes: null,
          })),
        );
      },
    );
  }

  reverseGeocode(location: LatLng, signal?: AbortSignal): Promise<StreetAddress | null> {
    return this.run(
      'reverseGeocode',
      {},
      () => google.reverseGeocode(this.opts.apiKey, location, this.timeoutMs, signal),
      normalizeStreetAddress,
    );
  }

  getPlace(placeId: string, signal?: AbortSignal): Promise<PlaceName> {
    return this.run(
      'places.get',
      {},
      () =>
        google.placeDetails(this.opts.apiKey, {
          placeId,
          fieldMask: PLACE_NAME_FIELD_MASK,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      (body) => {
        const raw = parseProvider(GooglePlaceName, body);
        return parseProvider(PlaceName, {
          placeId: raw.id,
          name: raw.displayName.text,
          shortAddress: raw.shortFormattedAddress,
        });
      },
    );
  }

  autocomplete(args: AutocompleteArgs, signal?: AbortSignal): Promise<Suggestion[]> {
    return this.run(
      'places.autocomplete',
      {},
      () =>
        google.autocomplete(this.opts.apiKey, {
          ...args,
          fieldMask: SUGGESTION_FIELD_MASK,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      normalizeSuggestions,
    );
  }

  getPlaceDetails(
    placeId: string,
    sessionToken: string | undefined,
    signal?: AbortSignal,
  ): Promise<Place> {
    return this.run(
      'places.get.picked',
      {},
      () =>
        google.placeDetails(this.opts.apiKey, {
          placeId,
          ...(sessionToken && { sessionToken }),
          fieldMask: PLACE_DETAILS_FIELD_MASK,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      normalizePlaceDetails,
    );
  }

  computeRoute(args: ComputeRouteArgs, signal?: AbortSignal): Promise<Route | null> {
    return this.run(
      'routes.computeRoutes',
      { intermediates: args.intermediates.length },
      () =>
        google.computeRoutes(this.opts.apiKey, {
          ...args,
          fieldMask: args.uTurns ? U_TURN_FIELD_MASK : ROUTE_FIELD_MASK,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      (body) => normalizeRoute(body, args.intermediates.filter((p) => !('via' in p)).length + 1),
    );
  }

  getPlacePhoto(placeId: string, signal?: AbortSignal): Promise<PlacePhoto | null> {
    return this.run(
      'places.get.photos',
      {},
      () =>
        google.placeDetails(this.opts.apiKey, {
          placeId,
          fieldMask: PLACE_PHOTO_FIELD_MASK,
          timeoutMs: Math.min(this.timeoutMs, PHOTO_TIMEOUT_MS),
          signal,
        }),
      normalizePlacePhoto,
    );
  }

  getPhotoUri(name: string, maxWidthPx: number, signal?: AbortSignal): Promise<string> {
    return this.run(
      'places.photos.media',
      { maxWidthPx },
      () =>
        google.placePhotoMedia(this.opts.apiKey, {
          name,
          maxWidthPx,
          timeoutMs: Math.min(this.timeoutMs, PHOTO_TIMEOUT_MS),
          signal,
        }),
      (body) => {
        const uri = httpsOrNull(parseProvider(GooglePhotoMedia, body).photoUri);
        if (!uri) throw new ProviderInvalidResponse(false);
        return uri;
      },
    );
  }

  computeMatrix(args: ComputeMatrixArgs, signal?: AbortSignal): Promise<MatrixElement[]> {
    return this.run(
      'routes.computeRouteMatrix',
      { origins: args.origins.length, destinations: args.destinations.length },
      () =>
        google.computeRouteMatrix(this.opts.apiKey, {
          ...args,
          fieldMask: MATRIX_FIELD_MASK,
          timeoutMs: this.timeoutMs,
          signal,
        }),
      normalizeMatrix,
    );
  }

  private async run<T>(
    operation: string,
    argSummary: Record<string, number | boolean>,
    send: () => Promise<google.ProviderResponse>,
    read: (body: unknown) => T,
  ): Promise<T> {
    const res = await send();
    const entry = {
      provider: 'google',
      operation,
      ...argSummary,
      status: res.status,
      latencyMs: res.latencyMs,
    };
    try {
      assertOk(res);
      const value = read(res.body);
      const results = Array.isArray(value) ? value.length : value === null ? 0 : 1;
      this.opts.logger.info({ ...entry, outcome: 'ok', results }, 'maps provider call');
      return value;
    } catch (err) {
      const outcome = err instanceof ProviderError ? err.name : 'error';
      const reason = err instanceof ProviderUnavailable ? err.reason : undefined;
      this.opts.logger.warn({ ...entry, outcome, reason }, 'maps provider call');
      throw err;
    }
  }
}
