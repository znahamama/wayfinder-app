// Thin Google Maps Platform client: raw HTTP, a timeout per call (default 10 s), NO retries.
// Returns status, latency and the unparsed JSON body; callers validate with zod.
// maps/google.ts wraps these calls in the MapsProvider adapter. Keys are sent in headers where the API allows it
// and are never logged; request URLs are never logged (Geocoding carries the key in its query).

const DEFAULT_TIMEOUT_MS = 10_000;

export interface ProviderResponse {
  status: number | null; // null when no HTTP response arrived
  latencyMs: number;
  body: unknown;
  failure?: 'timeout' | 'network_error';
}

export interface LatLng {
  lat: number;
  lng: number;
}

export type Waypoint = { placeId: string } | { address: string } | { location: LatLng };
/** Google passes through it without a stop, and makes no leg for it. For intermediates only. */
export type ViaWaypoint = { location: LatLng; via: true };
/** Only the origin of a route can say which way the car is going. */
export type OriginWaypoint = Waypoint | { location: LatLng; heading?: number };

export type LocationBias =
  | { kind: 'circle'; center: LatLng; radiusMeters: number }
  | { kind: 'rectangle'; low: LatLng; high: LatLng };

async function call(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<ProviderResponse> {
  const started = performance.now();
  const timeout = AbortSignal.timeout(timeoutMs);
  const cancel = signal ? AbortSignal.any([timeout, signal]) : timeout;
  try {
    const res = await fetch(url, { ...init, signal: cancel });
    // Only non-JSON text becomes null. A timeout or dropped connection while reading the body
    // must reach the outer catch, or it would look like a malformed response.
    const body: unknown = await res.json().catch((err: unknown) => {
      if (err instanceof SyntaxError) return null;
      throw err;
    });
    return { status: res.status, latencyMs: Math.round(performance.now() - started), body };
  } catch (err) {
    // Running out of the caller's budget is a timeout too.
    const timedOut =
      signal?.aborted || (err instanceof DOMException && err.name === 'TimeoutError');
    return {
      status: null,
      latencyMs: Math.round(performance.now() - started),
      body: null,
      failure: timedOut ? 'timeout' : 'network_error',
    };
  }
}

function postJson(
  url: string,
  apiKey: string,
  fieldMask: string,
  body: unknown,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<ProviderResponse> {
  return call(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': fieldMask,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    signal,
  );
}

function toLatLng(point: LatLng): { latitude: number; longitude: number } {
  return { latitude: point.lat, longitude: point.lng };
}

function toLocationBias(bias: LocationBias): unknown {
  return bias.kind === 'circle'
    ? { circle: { center: toLatLng(bias.center), radius: bias.radiusMeters } }
    : { rectangle: { low: toLatLng(bias.low), high: toLatLng(bias.high) } };
}

/** Places API (New) Text Search, optionally restricted to a corridor along an encoded polyline. */
export function textSearch(
  apiKey: string,
  args: {
    textQuery: string;
    fieldMask: string;
    alongRoutePolyline?: string;
    bias?: LocationBias;
    regionCode?: string;
    /** Return only places of this type (strict filtering). */
    includedType?: string;
    pageSize?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ProviderResponse> {
  const body = {
    textQuery: args.textQuery,
    ...(args.alongRoutePolyline
      ? { searchAlongRouteParameters: { polyline: { encodedPolyline: args.alongRoutePolyline } } }
      : {}),
    ...(args.bias ? { locationBias: toLocationBias(args.bias) } : {}),
    ...(args.regionCode ? { regionCode: args.regionCode } : {}),
    ...(args.includedType ? { includedType: args.includedType, strictTypeFiltering: true } : {}),
    ...(args.pageSize ? { pageSize: args.pageSize } : {}),
  };
  return postJson(
    'https://places.googleapis.com/v1/places:searchText',
    apiKey,
    args.fieldMask,
    body,
    args.timeoutMs,
    args.signal,
  );
}

/** Places API (New) Nearby Search: places of the given types inside a circle, nearest first. */
export function nearbySearch(
  apiKey: string,
  args: {
    includedTypes: readonly string[];
    center: LatLng;
    radiusMeters: number;
    maxResultCount: number;
    fieldMask: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ProviderResponse> {
  return postJson(
    'https://places.googleapis.com/v1/places:searchNearby',
    apiKey,
    args.fieldMask,
    {
      includedTypes: args.includedTypes,
      maxResultCount: args.maxResultCount,
      rankPreference: 'DISTANCE',
      locationRestriction: {
        circle: { center: toLatLng(args.center), radius: args.radiusMeters },
      },
    },
    args.timeoutMs,
    args.signal,
  );
}

/** Places API (New) Autocomplete: predictions of places, never of queries. */
export function autocomplete(
  apiKey: string,
  args: {
    input: string;
    sessionToken: string;
    bias: LocationBias;
    regionCode?: string;
    fieldMask: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ProviderResponse> {
  return postJson(
    'https://places.googleapis.com/v1/places:autocomplete',
    apiKey,
    args.fieldMask,
    {
      input: args.input,
      sessionToken: args.sessionToken,
      locationBias: toLocationBias(args.bias),
      ...(args.regionCode ? { regionCode: args.regionCode } : {}),
    },
    args.timeoutMs,
    args.signal,
  );
}

/**
 * Places API (New) Place Details for one place ID. A session token ends the Autocomplete session it
 * belongs to. It is part of the URL: never log it.
 */
export function placeDetails(
  apiKey: string,
  args: {
    placeId: string;
    fieldMask: string;
    sessionToken?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ProviderResponse> {
  const { sessionToken } = args;
  const query = sessionToken ? `?${new URLSearchParams({ sessionToken }).toString()}` : '';
  return call(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(args.placeId)}${query}`,
    {
      method: 'GET',
      headers: { 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': args.fieldMask },
    },
    args.timeoutMs,
    args.signal,
  );
}

/** A photo name as Google gives it. Anything else never becomes part of a URL. */
export const PHOTO_NAME = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;

/**
 * Places API (New) Place Photos: with skipHttpRedirect the answer is JSON holding `photoUri`, a
 * short-lived link to the image, instead of a redirect to it.
 */
export function placePhotoMedia(
  apiKey: string,
  args: { name: string; maxWidthPx: number; timeoutMs?: number; signal?: AbortSignal },
): Promise<ProviderResponse> {
  if (!PHOTO_NAME.test(args.name)) throw new Error('not a photo name');
  const query = new URLSearchParams({
    maxWidthPx: String(args.maxWidthPx),
    skipHttpRedirect: 'true',
  });
  return call(
    `https://places.googleapis.com/v1/${args.name}/media?${query.toString()}`,
    { method: 'GET', headers: { 'X-Goog-Api-Key': apiKey } },
    args.timeoutMs,
    args.signal,
  );
}

function toRoutesWaypoint(w: Waypoint | ViaWaypoint): unknown {
  if ('placeId' in w) return { placeId: w.placeId };
  if ('address' in w) return { address: w.address };
  return { location: { latLng: toLatLng(w.location) }, ...('via' in w && { via: true }) };
}

function toRoutesOrigin(w: OriginWaypoint): unknown {
  if (!('heading' in w) || w.heading === undefined) return toRoutesWaypoint(w);
  return { location: { latLng: toLatLng(w.location), heading: w.heading } };
}

/** Routes API computeRoutes (DRIVE, TRAFFIC_AWARE), with optional intermediate waypoints. */
export function computeRoutes(
  apiKey: string,
  args: {
    origin: OriginWaypoint;
    destination: Waypoint;
    intermediates?: (Waypoint | ViaWaypoint)[];
    /** "Avoids toll roads where reasonable": a preference of Google's, and no promise. */
    avoidTolls?: boolean;
    fieldMask: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ProviderResponse> {
  return postJson(
    'https://routes.googleapis.com/directions/v2:computeRoutes',
    apiKey,
    args.fieldMask,
    {
      origin: toRoutesOrigin(args.origin),
      destination: toRoutesWaypoint(args.destination),
      ...(args.intermediates ? { intermediates: args.intermediates.map(toRoutesWaypoint) } : {}),
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE',
      ...(args.avoidTolls && { routeModifiers: { avoidTolls: true } }),
    },
    args.timeoutMs,
    args.signal,
  );
}

/** Routes API computeRouteMatrix (DRIVE, TRAFFIC_AWARE). The response body is a JSON array. */
export function computeRouteMatrix(
  apiKey: string,
  args: {
    origins: Waypoint[];
    destinations: Waypoint[];
    fieldMask: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<ProviderResponse> {
  const wrap = (w: Waypoint) => ({ waypoint: toRoutesWaypoint(w) });
  return postJson(
    'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix',
    apiKey,
    args.fieldMask,
    {
      origins: args.origins.map(wrap),
      destinations: args.destinations.map(wrap),
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE',
    },
    args.timeoutMs,
    args.signal,
  );
}

/** Geocoding API (address → results with place_id). This API takes the key only as a query parameter. */
export function geocode(
  apiKey: string,
  address: string,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<ProviderResponse> {
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('address', address);
  url.searchParams.set('key', apiKey);
  return call(url.toString(), { method: 'GET' }, timeoutMs, signal);
}

/** Geocoding API (position → addresses). The URL holds the position and the key: never log it. */
export function reverseGeocode(
  apiKey: string,
  location: LatLng,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<ProviderResponse> {
  const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  url.searchParams.set('latlng', `${location.lat},${location.lng}`);
  url.searchParams.set('language', 'en');
  url.searchParams.set('key', apiKey);
  return call(url.toString(), { method: 'GET' }, timeoutMs, signal);
}
