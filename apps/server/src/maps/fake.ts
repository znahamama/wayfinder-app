// MapsProvider for tests, evals and CI. Every place is INVENTED (D15: no recorded provider data);
// only the general area is real. Routes and matrices are deterministic and agree with each other:
// straight-line × 1.3 at 40 km/h.
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { PHOTO_IMAGE_ORIGIN, encodePolyline, type RouteSource } from '@wayfinder/shared';
import { ProviderRejected, ProviderUnavailable } from './errors.js';
import { haversineMeters } from './geo.js';
import { normalizePlacePhoto, normalizeStreetAddress, normalizeSuggestions } from './google.js';
import {
  MatrixElement,
  Place,
  PlaceName,
  Route,
  parseProvider,
  type AutocompleteArgs,
  type ComputeRouteArgs,
  type LatLng,
  type ComputeMatrixArgs,
  type MapsProvider,
  type PlacePhoto,
  type RoutePoint,
  type SearchNearbyArgs,
  type SearchTextArgs,
  type StreetAddress,
  type Suggestion,
} from './types.js';

const ROAD_FACTOR = 1.3;
const SPEED_MPS = 40_000 / 3600;

function place(
  id: string,
  name: string,
  lat: number,
  lng: number,
  types: string[] | null,
  extra: Partial<Place> = {},
): Place {
  return {
    placeId: `ChIJfake_${id}`,
    name,
    shortAddress: `${name} Road, Testville`,
    location: { lat, lng },
    ...(types?.[0] ? { primaryType: types[0] } : {}),
    types,
    openNow: true,
    openingHours: null,
    accessibility: { wheelchairParking: true, wheelchairEntrance: true },
    fuelTypes: null,
    ...extra,
  };
}

const UNKNOWN_ACCESS = { wheelchairParking: null, wheelchairEntrance: null };

export const FAKE_PLACES: readonly Place[] = [
  place('mall', 'Puffin Plaza Mall', 47.5605, -52.7535, ['shopping_mall'], { hasPhoto: true }),
  place('campus', 'Codfish College', 47.5738, -52.7329, ['university']),
  place('fuel1', 'Iceberg Fuels', 47.567, -52.742, ['gas_station', 'convenience_store'], {
    fuelTypes: ['regular_unleaded', 'diesel'],
    hasPhoto: true, // never shown: a gas station is not eligible
  }),
  place('fuel2', 'Foghorn Gas', 47.5645, -52.748, ['gas_station'], {
    openNow: null,
    accessibility: UNKNOWN_ACCESS,
  }),
  place('wash', 'Salty Dog Car Wash gas station lane', 47.566, -52.744, ['car_wash']),
  place('store', 'Gas Station Corner Store', 47.5655, -52.745, ['convenience_store']),
  place('untyped', 'Mystery Gas Station', 47.565, -52.746, null),
  place('coffee1', 'Kittiwake Coffee Shop', 47.569, -52.738, ['coffee_shop', 'cafe'], {
    hasPhoto: true,
  }),
  place('pharmacy1', 'Barnacle Pharmacy', 47.562, -52.7505, ['pharmacy'], { openNow: false }),
];

/** The first photo of a place, as Google's Place Details gives its credit. Invented. */
export interface FakePhoto {
  authors: { displayName: string; uri?: string }[];
  googleMapsUri?: string;
}

/** Photos of FAKE_PLACES, by place ID. The mall has one photo with two authors. */
export const FAKE_PHOTOS: ReadonlyMap<string, FakePhoto> = new Map([
  [
    'ChIJfake_mall',
    {
      authors: [
        {
          displayName: 'Ada Puffin',
          uri: 'https://maps.google.com/maps/contrib/100000000000000000001',
        },
        { displayName: 'Bert Gannet' },
      ],
      googleMapsUri: 'https://maps.google.com/maps/place//data=!3m4!1e2!3m2!1sfake-mall-photo',
    },
  ],
  [
    'ChIJfake_coffee1',
    {
      authors: [
        {
          displayName: 'Cora Tern',
          uri: 'https://maps.google.com/maps/contrib/100000000000000000002',
        },
      ],
      googleMapsUri: 'https://maps.google.com/maps/place//data=!3m4!1e2!3m2!1sfake-coffee-photo',
    },
  ],
  [
    'ChIJfake_fuel1',
    { authors: [{ displayName: 'Dan Eider' }], googleMapsUri: 'https://maps.google.com/x' },
  ],
]);

function drive(from: LatLng, to: LatLng): { distanceMeters: number; durationSeconds: number } {
  const distanceMeters = Math.round(haversineMeters(from, to) * ROAD_FACTOR);
  return { distanceMeters, durationSeconds: Math.round(distanceMeters / SPEED_MPS) };
}

export type FakeCall =
  | { method: 'searchText'; args: SearchTextArgs }
  | { method: 'searchNearby'; args: SearchNearbyArgs }
  | { method: 'geocode'; args: string }
  | { method: 'reverseGeocode'; args: LatLng }
  | { method: 'getPlace'; args: string }
  | { method: 'autocomplete'; args: AutocompleteArgs }
  | { method: 'getPlaceDetails'; args: { placeId: string; sessionToken?: string } }
  | { method: 'computeRoute'; args: ComputeRouteArgs }
  | { method: 'computeMatrix'; args: ComputeMatrixArgs }
  | { method: 'getPlacePhoto'; args: string }
  | { method: 'getPhotoUri'; args: { name: string; maxWidthPx: number } };

/** A reverse geocoding result of Google's shape. Invented. */
export function fakeAddress(
  street: string | null,
  houseNumber: string | null,
  location?: LatLng,
): object {
  const component = (name: string | null, type: string) =>
    name === null ? [] : [{ long_name: name, short_name: name, types: [type] }];
  return {
    formatted_address: 'Never read, Testville A1A 1A1',
    address_components: [
      ...component(houseNumber, 'street_number'),
      ...component(street, 'route'),
      ...component('Testville', 'locality'),
      ...component('A1A 1A1', 'postal_code'),
    ],
    ...(location && { geometry: { location } }),
  };
}

/** A prediction of Google's shape. Invented. */
export function fakePrediction(placeId: string, mainText: string, secondaryText?: string): object {
  return {
    placePrediction: {
      placeId,
      structuredFormat: {
        mainText: { text: mainText },
        ...(secondaryText !== undefined && { secondaryText: { text: secondaryText } }),
      },
    },
  };
}

/** Decides whether a text search for `query` finds a place. */
export type TextMatcher = (place: Place, query: string) => boolean;

const matchesEveryWord: TextMatcher = (place, query) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => place.name.toLowerCase().includes(word)) || hasType(place, query);

export class FakeMapsAdapter implements MapsProvider {
  /** Every call made, in order. */
  readonly calls: FakeCall[] = [];
  /** Set to false to make computeRoute find no route. */
  routable = true;
  routeSource: RouteSource = 'google_routes_traffic_aware';
  /** False for a place that a search along a route does not return. A search around a point does. */
  isAlongRoutes: (place: Place) => boolean = () => true;
  /** Multiplies the time of routes but not of matrices, so that estimates turn out wrong. */
  routeSlowdown: (args: ComputeRouteArgs) => number = () => 1;

  /** What Google answers about a position: one address right there, unless a test says otherwise. */
  addressesAt: (location: LatLng) => unknown = (location) => ({
    status: 'OK',
    results: [fakeAddress('Puffin Avenue', '12', location)],
  });

  /** What Google suggests: places with a word that begins with the input, unless a test says so. */
  suggestionsFor: (input: string) => unknown = (input) => ({
    suggestions: this.places
      .filter((p) => ` ${p.name.toLowerCase()}`.includes(` ${input.toLowerCase()}`))
      .map((p) => fakePrediction(p.placeId, p.name, p.shortAddress)),
  });

  private failures = 0;
  private delayMs = 0;
  private malformed = false;
  /** Where image links point. Another origin proves that the server refuses them. */
  photoOrigin = PHOTO_IMAGE_ORIGIN;
  private photoNames = 0;
  private readonly places: readonly Place[];
  private readonly photos: ReadonlyMap<string, FakePhoto>;
  private readonly timeoutMs: number;
  private readonly matches: TextMatcher;

  constructor(
    opts: {
      places?: readonly Place[];
      photos?: ReadonlyMap<string, FakePhoto>;
      timeoutMs?: number;
      matches?: TextMatcher;
    } = {},
  ) {
    this.matches = opts.matches ?? matchesEveryWord;
    this.places = opts.places ?? FAKE_PLACES;
    this.photos = opts.photos ?? FAKE_PHOTOS;
    this.timeoutMs = opts.timeoutMs ?? 8_000;
  }

  // ---- fault injection ----

  /** The next `n` calls throw ProviderUnavailable. */
  failNext(n: number): void {
    this.failures = n;
  }
  /** Every call takes `ms`; at or past the adapter timeout it fails as a timeout. */
  delay(ms: number): void {
    this.delayMs = ms;
  }
  /** The next call receives a body of the wrong shape, rejected by the real validation. */
  malformedNext(): void {
    this.malformed = true;
  }

  // ---- MapsProvider ----

  async searchText(args: SearchTextArgs, signal?: AbortSignal): Promise<Place[]> {
    this.calls.push({ method: 'searchText', args });
    return this.respond(signal, z.array(Place), () =>
      this.places
        .filter((p) => this.matches(p, args.query))
        .filter((p) => !args.alongRoutePolyline || this.isAlongRoutes(p))
        .filter((p) => !args.includedType || (p.types ?? []).includes(args.includedType))
        .slice(0, args.maxResults),
    );
  }

  async searchNearby(args: SearchNearbyArgs, signal?: AbortSignal): Promise<Place[]> {
    this.calls.push({ method: 'searchNearby', args });
    return this.respond(signal, z.array(Place), () =>
      this.places
        .filter((p) => (p.types ?? []).some((type) => args.includedTypes.includes(type)))
        .map((p) => ({ p, d: haversineMeters(args.center, p.location) }))
        .filter(({ d }) => d <= args.radiusMeters)
        .sort((a, b) => a.d - b.d)
        .slice(0, args.maxResults)
        .map(({ p }) => p),
    );
  }

  async geocode(query: string, signal?: AbortSignal): Promise<Place[]> {
    this.calls.push({ method: 'geocode', args: query });
    const needle = query.toLowerCase();
    return this.respond(signal, z.array(Place), () =>
      this.places.filter((p) => p.shortAddress?.toLowerCase().includes(needle)),
    );
  }

  /** Through the real normalization. */
  async reverseGeocode(location: LatLng, signal?: AbortSignal): Promise<StreetAddress | null> {
    this.calls.push({ method: 'reverseGeocode', args: location });
    const body = await this.respond(signal, z.looseObject({ status: z.string() }), () =>
      this.addressesAt(location),
    );
    return normalizeStreetAddress(body);
  }

  async getPlace(placeId: string, signal?: AbortSignal): Promise<PlaceName> {
    this.calls.push({ method: 'getPlace', args: placeId });
    return this.respond(signal, PlaceName, () => {
      const found = this.places.find((p) => p.placeId === placeId);
      if (!found) throw new ProviderRejected(404);
      return found;
    });
  }

  /** Through the real normalization. */
  async autocomplete(args: AutocompleteArgs, signal?: AbortSignal): Promise<Suggestion[]> {
    this.calls.push({ method: 'autocomplete', args });
    const shape = z.looseObject({ suggestions: z.array(z.unknown()).optional() });
    const read = shape.refine((body) => !('unexpected' in body));
    const body = await this.respond(signal, read, () => this.suggestionsFor(args.input));
    return normalizeSuggestions(body);
  }

  async getPlaceDetails(
    placeId: string,
    sessionToken: string | undefined,
    signal?: AbortSignal,
  ): Promise<Place> {
    const args = { placeId, ...(sessionToken && { sessionToken }) };
    this.calls.push({ method: 'getPlaceDetails', args });
    return this.respond(signal, Place, () => {
      const found = this.places.find((p) => p.placeId === placeId);
      if (!found) throw new ProviderRejected(404);
      return found;
    });
  }

  /** Through the real normalization. The name is new each time, as Google's names may be. */
  async getPlacePhoto(placeId: string, signal?: AbortSignal): Promise<PlacePhoto | null> {
    this.calls.push({ method: 'getPlacePhoto', args: placeId });
    const photo = this.photos.get(placeId);
    this.photoNames += 1;
    const body = photo
      ? {
          photos: [
            {
              name: `places/${placeId}/photos/fake${this.photoNames}`,
              authorAttributions: photo.authors,
              googleMapsUri: photo.googleMapsUri,
            },
          ],
        }
      : {};
    await this.respond(signal, z.unknown(), () => body);
    return normalizePlacePhoto(body);
  }

  async getPhotoUri(name: string, maxWidthPx: number, signal?: AbortSignal): Promise<string> {
    this.calls.push({ method: 'getPhotoUri', args: { name, maxWidthPx } });
    const id = name.split('/').at(-1) ?? '';
    return this.respond(signal, z.url(), () => `${this.photoOrigin}/fake/${id}=w${maxWidthPx}`);
  }

  async computeRoute(args: ComputeRouteArgs, signal?: AbortSignal): Promise<Route | null> {
    this.calls.push({ method: 'computeRoute', args });
    return this.respond(signal, Route.nullable(), () => {
      if (!this.routable) return null;
      const places = [args.origin, ...args.intermediates, args.destination];
      const points = places.map((p) => this.locate(p));
      const slowdown = this.routeSlowdown(args);
      // As Google does it: a point to drive through makes no leg.
      const legs = [{ distanceMeters: 0, durationSeconds: 0 }];
      const legEnds: LatLng[] = [];
      points.slice(1).forEach((to, i) => {
        const part = drive(points[i] ?? to, to);
        const leg = legs.at(-1);
        if (!leg) return;
        leg.distanceMeters += part.distanceMeters;
        leg.durationSeconds += Math.round(part.durationSeconds * slowdown);
        const place = places[i + 1];
        if (place && 'via' in place) return;
        legEnds.push(to);
        if (i < points.length - 2) legs.push({ distanceMeters: 0, durationSeconds: 0 });
      });
      const sum = (key: 'distanceMeters' | 'durationSeconds') =>
        legs.reduce((total, leg) => total + leg[key], 0);
      return {
        distanceMeters: sum('distanceMeters'),
        durationSeconds: sum('durationSeconds'),
        legs,
        encodedPolyline: encodePolyline(points),
        source: this.routeSource,
        legEnds,
        ...(args.uTurns && { uTurnLegs: [] }),
      };
    });
  }

  async computeMatrix(args: ComputeMatrixArgs, signal?: AbortSignal): Promise<MatrixElement[]> {
    this.calls.push({ method: 'computeMatrix', args });
    return this.respond(signal, z.array(MatrixElement), () =>
      args.origins.flatMap((origin, originIndex) =>
        args.destinations.map((destination, destinationIndex) => ({
          originIndex,
          destinationIndex,
          ...(this.routable
            ? { status: 'ok', ...drive(this.locate(origin), this.locate(destination)) }
            : { status: 'no_route', distanceMeters: null, durationSeconds: null }),
        })),
      ),
    );
  }

  private locate(point: RoutePoint): LatLng {
    if ('location' in point) return point.location;
    const found = this.places.find((p) => p.placeId === point.placeId);
    if (!found) throw new ProviderRejected(400);
    return found.location;
  }

  private async respond<S extends z.ZodType>(
    signal: AbortSignal | undefined,
    schema: S,
    produce: () => unknown,
  ): Promise<z.infer<S>> {
    if (this.delayMs > 0) {
      const wait = Math.min(this.delayMs, this.timeoutMs);
      await sleep(wait, undefined, { signal }).catch(() => undefined);
    }
    if (signal?.aborted || this.delayMs >= this.timeoutMs) throw new ProviderUnavailable('timeout');
    if (this.failures > 0) {
      this.failures -= 1;
      throw new ProviderUnavailable('http_5xx');
    }
    if (this.malformed) {
      this.malformed = false;
      return parseProvider(schema, { unexpected: 'provider-secret-text' });
    }
    return parseProvider(schema, produce());
  }
}

/** "gas station" also finds places typed gas_station, as a real text search would. */
function hasType(p: Place, query: string): boolean {
  return (p.types ?? []).includes(query.toLowerCase().replaceAll(' ', '_'));
}
