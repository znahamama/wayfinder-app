// The Google adapter against hand-written bodies through a stubbed fetch. Nothing reaches Google.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/logger.js';
import { ProviderInvalidResponse } from '../src/maps/errors.js';
import { GoogleMapsAdapter } from '../src/maps/google.js';
import { buildApp, GPS, memoryStream, newSession } from './helpers.js';

const { stream, output } = memoryStream();
const adapter = (timeoutMs?: number) =>
  new GoogleMapsAdapter({ apiKey: 'test-key', logger: createLogger('info', stream), timeoutMs });

function stubFetch(status: number, body: unknown) {
  const stub = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal('fetch', stub);
  return stub;
}
afterEach(() => vi.unstubAllGlobals());

const sparse = {
  id: 'place-1',
  displayName: { text: 'Invented Place' },
  location: { latitude: 47.5, longitude: -52.7 },
};
const search = { query: 'secret query text', maxResults: 5 };
const direct = {
  origin: { location: { lat: 47.512345, lng: -52.7 } },
  intermediates: [],
  destination: { placeId: 'place-1' },
};

describe('GoogleMapsAdapter normalization', () => {
  it('turns missing attributes into null, never false or empty', async () => {
    stubFetch(200, { places: [sparse] });
    const [place] = await adapter().searchText(search);
    expect(place).toMatchObject({
      openNow: null,
      types: null,
      fuelTypes: null,
      accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    });
    expect(place?.shortAddress).toBeUndefined();
  });

  it('keeps an explicit false, and nulls only the missing half of accessibility', async () => {
    stubFetch(200, {
      places: [
        {
          ...sparse,
          types: ['gas_station'],
          currentOpeningHours: { openNow: false },
          accessibilityOptions: { wheelchairAccessibleParking: false },
          fuelOptions: { fuelPrices: [{ type: 'DIESEL', price: { units: '1' } }, { type: 'E85' }] },
        },
      ],
    });
    const [place] = await adapter().searchText(search);
    expect(place?.openNow).toBe(false);
    expect(place?.accessibility).toEqual({ wheelchairParking: false, wheelchairEntrance: null });
    expect(place?.fuelTypes).toEqual(['diesel']); // E85 is not a type we check
  });

  it('requests types and photos (D18) but never reviews, summaries or prices', async () => {
    const stub = stubFetch(200, {});
    expect(await adapter().searchText(search)).toEqual([]); // no "places" key means zero results
    const headers = stub.mock.calls[0]?.[1]?.headers as Record<string, string>;
    const mask = headers['X-Goog-FieldMask'];
    expect(mask).toContain('places.types');
    expect(mask).toContain('places.currentOpeningHours.openNow');
    expect(mask).toContain('places.currentOpeningHours.periods');
    expect(mask).toContain('places.regularOpeningHours.periods');
    expect(mask).toContain('places.photos');
    expect(mask).not.toMatch(/editorialSummary|reviews|priceLevel/);
  });

  it('normalizes a route, and reads an omitted distance as 0 only for a 0 s leg', async () => {
    const polyline = { encodedPolyline: 'abc' };
    const leg = { distanceMeters: 900, duration: '120s' };
    stubFetch(200, { routes: [{ ...leg, polyline, legs: [leg] }] });
    expect(await adapter().computeRoute(direct)).toEqual({
      distanceMeters: 900,
      durationSeconds: 120,
      legs: [{ distanceMeters: 900, durationSeconds: 120 }],
      encodedPolyline: 'abc',
      source: 'google_routes_traffic_aware',
    });
    stubFetch(200, { routes: [{ duration: '0s', polyline, legs: [{ duration: '0s' }] }] });
    expect((await adapter().computeRoute(direct))?.distanceMeters).toBe(0);
    stubFetch(200, { routes: [{ duration: '60s', polyline, legs: [leg] }] });
    await expect(adapter().computeRoute(direct)).rejects.toBeInstanceOf(ProviderInvalidResponse);
  });

  it.each([
    [undefined, 'google_routes_traffic_aware'],
    [
      { routingMode: 'FALLBACK_TRAFFIC_AWARE', reason: 'SERVER_ERROR' },
      'google_routes_traffic_aware',
    ],
    [{ routingMode: 'FALLBACK_TRAFFIC_UNAWARE' }, 'google_routes_without_live_traffic'],
    [{ routingMode: 'FALLBACK_ROUTING_MODE_UNSPECIFIED' }, 'google_routes_estimate'],
    [{ routingMode: 'SOMETHING_NEW' }, 'google_routes_estimate'],
    [{}, 'google_routes_estimate'],
    ['unexpected', 'google_routes_estimate'],
  ])('[F13] labels a route with fallbackInfo %j as %s', async (fallbackInfo, source) => {
    const leg = { distanceMeters: 900, duration: '120s' };
    const route = { ...leg, polyline: { encodedPolyline: 'abc' }, legs: [leg] };
    const stub = stubFetch(200, { routes: [route], fallbackInfo });
    expect((await adapter().computeRoute(direct))?.source).toBe(source);
    const headers = stub.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['X-Goog-FieldMask']?.split(',')).toContain('fallbackInfo');
  });

  it('returns null when Google finds no route', async () => {
    stubFetch(200, {});
    expect(await adapter().computeRoute(direct)).toBeNull();
  });
});

describe('GoogleMapsAdapter failures (one upstream call each, no retries)', () => {
  it.each([
    ['500', 500, {}, { name: 'ProviderUnavailable', reason: 'http_5xx', retryable: true }],
    ['403', 403, {}, { name: 'ProviderRejected', status: 403, retryable: false }],
    ['429', 429, {}, { name: 'ProviderUnavailable', reason: 'rate_limited', retryable: true }],
    [
      'RESOURCE_EXHAUSTED',
      403,
      { error: { status: 'RESOURCE_EXHAUSTED' } },
      { name: 'ProviderUnavailable', reason: 'rate_limited', retryable: true },
    ],
    ['wrong shape', 200, { places: 'no' }, { name: 'ProviderInvalidResponse', retryable: false }],
  ])('maps %s to a typed error', async (_label, status, body, expected) => {
    const stub = stubFetch(status, body);
    await expect(adapter().searchText(search)).rejects.toMatchObject(expected);
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it('maps a network failure', async () => {
    const stub = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));
    vi.stubGlobal('fetch', stub);
    await expect(adapter().searchText(search)).rejects.toMatchObject({ reason: 'network' });
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it('times out while waiting for headers and while reading the body', async () => {
    const abortable = (signal: AbortSignal | null | undefined) =>
      new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason as Error));
      });
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => abortable(init.signal));
    await expect(adapter(20).searchText(search)).rejects.toMatchObject({ reason: 'timeout' });

    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      Promise.resolve({ status: 200, json: () => abortable(init.signal) }),
    );
    await expect(adapter(20).searchText(search)).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('a Google 429 reaches the client as 503 provider_rate_limited after one call', async () => {
    const stub = stubFetch(429, { error: { message: 'provider-secret-text' } });
    const session = await newSession(buildApp({ maps: adapter() }));
    const res = await session.post('/places/search', { query: 'mall', near: GPS });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: { code: 'provider_rate_limited', retryable: true } });
    expect(res.text).not.toContain('provider-secret-text');
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it('looks up one place by ID with the minimal field mask', async () => {
    const stub = stubFetch(200, {
      id: 'place-1',
      displayName: { text: 'Invented Place' },
      shortFormattedAddress: '1 Example Road',
    });
    expect(await adapter().getPlace('place-1')).toEqual({
      placeId: 'place-1',
      name: 'Invented Place',
      shortAddress: '1 Example Road',
    });
    const [url, init] = stub.mock.calls[0] ?? [];
    expect(url).toBe('https://places.googleapis.com/v1/places/place-1');
    expect(init).toMatchObject({
      method: 'GET',
      headers: { 'X-Goog-FieldMask': 'id,displayName,shortFormattedAddress' },
    });
    stubFetch(404, { error: { status: 'NOT_FOUND' } });
    await expect(adapter().getPlace('a/../b')).rejects.toMatchObject({ name: 'ProviderRejected' });
    stubFetch(200, { id: 'place-1' });
    await expect(adapter().getPlace('place-1')).rejects.toThrow(ProviderInvalidResponse);
  });

  it('asks for suggestions and for the picked place with one token and minimal masks', async () => {
    const stub = stubFetch(200, {
      suggestions: [
        {
          placePrediction: {
            placeId: 'place-1',
            structuredFormat: { mainText: { text: 'Invented Place' } },
          },
        },
      ],
    });
    const sessionToken = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const bias = { kind: 'circle', center: { lat: 47.5, lng: -52.7 }, radiusMeters: 20 } as const;
    expect(await adapter().autocomplete({ input: 'inv', sessionToken, bias })).toEqual([
      { placeId: 'place-1', mainText: 'Invented Place', secondaryText: null },
    ]);
    const [url, init] = stub.mock.calls[0] ?? [];
    expect(url).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['X-Goog-FieldMask']).toBe(
      'suggestions.placePrediction.placeId,' +
        'suggestions.placePrediction.structuredFormat.mainText.text,' +
        'suggestions.placePrediction.structuredFormat.secondaryText.text',
    );
    expect(JSON.parse(init?.body as string)).toEqual({
      input: 'inv',
      sessionToken,
      locationBias: { circle: { center: { latitude: 47.5, longitude: -52.7 }, radius: 20 } },
    });

    const body = { ...sparse, types: ['university'], photos: [{ name: 'dropped' }] };
    const details = stubFetch(200, body);
    const place = await adapter().getPlaceDetails('place-1', sessionToken);
    const [detailsUrl, detailsInit] = details.mock.calls[0] ?? [];
    expect(detailsUrl).toBe(
      `https://places.googleapis.com/v1/places/place-1?sessionToken=${sessionToken}`,
    );
    const mask = (detailsInit?.headers as Record<string, string>)['X-Goog-FieldMask'];
    const searching = stubFetch(200, { places: [body] });
    expect(await adapter().searchText(search)).toEqual([place]);
    const searched = searching.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(mask).not.toContain('places.');
    expect(mask?.split(',').map((field) => `places.${field}`)).toEqual(
      searched['X-Goog-FieldMask']?.split(','),
    );
    stubFetch(200, {});
    await expect(adapter().getPlaceDetails('place-1', sessionToken)).rejects.toThrow(
      ProviderInvalidResponse,
    );
  });

  it('logs calls without queries, names, coordinates, ids, keys or URLs', async () => {
    stubFetch(200, { places: [sparse] });
    await adapter().searchText(search);
    stubFetch(500, {});
    await adapter()
      .computeRoute(direct)
      .catch(() => undefined);
    stubFetch(404, {});
    await adapter()
      .getPlace('place-1')
      .catch(() => undefined);
    expect(output()).toContain('"operation":"places.searchText"');
    expect(output()).not.toMatch(
      /secret query|Invented|47\.5|-52\.7|place-1|test-key|googleapis|provider-secret/,
    );
  });
});

describe('where the legs end', () => {
  const polyline = { encodedPolyline: 'abc' };
  const leg = { distanceMeters: 900, duration: '120s' };
  const endLocation = { latLng: { latitude: 47.5, longitude: -52.7 } };

  it('asks for it and reads it', async () => {
    const stub = stubFetch(200, {
      routes: [{ ...leg, polyline, legs: [{ ...leg, endLocation }] }],
    });
    const route = await adapter().computeRoute(direct);
    expect(route?.legEnds).toEqual([{ lat: 47.5, lng: -52.7 }]);
    expect(route?.legs).toEqual([{ distanceMeters: 900, durationSeconds: 120 }]);
    const headers = stub.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['X-Goog-FieldMask']).toContain('routes.legs.endLocation.latLng');
  });
});

describe('the street at a position (UX-02)', () => {
  const position = { lat: 47.5738, lng: -52.7329 };

  it('is one request to the Geocoding API, with the position and the key', async () => {
    const stub = stubFetch(200, { status: 'ZERO_RESULTS', results: [] });
    expect(await adapter().reverseGeocode(position)).toBeNull();
    expect(stub).toHaveBeenCalledTimes(1);
    const url = new URL(stub.mock.calls[0]?.[0] as string);
    expect(url.origin + url.pathname).toBe('https://maps.googleapis.com/maps/api/geocode/json');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latlng: '47.5738,-52.7329',
      language: 'en',
      key: 'test-key',
    });
  });

  it('is read from the address components, never from the formatted address', async () => {
    stubFetch(200, {
      status: 'OK',
      results: [
        {
          formatted_address: "230 Elizabeth Ave, St. John's, NL A1A 1A1, Canada",
          address_components: [
            { long_name: '230', short_name: '230', types: ['street_number'] },
            { long_name: 'Elizabeth Avenue', short_name: 'Elizabeth Ave', types: ['route'] },
            { long_name: 'A1A 1A1', short_name: 'A1A 1A1', types: ['postal_code'] },
          ],
          geometry: { location: position, location_type: 'ROOFTOP' },
        },
      ],
    });
    expect(await adapter().reverseGeocode(position)).toEqual({
      street: 'Elizabeth Avenue',
      houseNumber: '230',
      location: position,
    });
  });

  it.each([
    ['REQUEST_DENIED', 'ProviderRejected'],
    ['OVER_QUERY_LIMIT', 'ProviderUnavailable'],
    ['UNKNOWN_ERROR', 'ProviderUnavailable'],
  ])('reads %s in a 200 as %s', async (status, name) => {
    stubFetch(200, { status });
    await expect(adapter().reverseGeocode(position)).rejects.toMatchObject({ name });
  });
});

describe('a point to drive through', () => {
  const via = { location: { lat: 47.55, lng: -52.75 }, via: true } as const;
  const step = (maneuver?: string) => ({ navigationInstruction: maneuver ? { maneuver } : {} });
  const answer = (steps: object[]) => ({
    routes: [
      {
        distanceMeters: 900,
        duration: '90s',
        polyline: { encodedPolyline: 'abc' },
        legs: [{ distanceMeters: 900, duration: '90s', steps }],
      },
    ],
  });
  const ask = (steps: object[], uTurns = true) => {
    const stub = stubFetch(200, answer(steps));
    const args = { ...direct, intermediates: [via], ...(uTurns && { uTurns }) };
    return { stub, route: adapter().computeRoute(args) };
  };

  it('is sent as a pass-through point and makes no leg', async () => {
    const { stub, route } = ask([step('DEPART')]);
    expect(await route).toMatchObject({ legs: [{ distanceMeters: 900 }], uTurnLegs: [] });
    const [, init] = stub.mock.calls[0] ?? [];
    const body = JSON.parse(init?.body as string) as { intermediates: object[] };
    expect(body.intermediates).toEqual([
      { location: { latLng: { latitude: 47.55, longitude: -52.75 } }, via: true },
    ]);
  });

  it('reads the U-turns that Google names, and asks for the steps only then', async () => {
    const maskOf = (stub: ReturnType<typeof stubFetch>) =>
      (stub.mock.calls[0]?.[1]?.headers as Record<string, string>)['X-Goog-FieldMask'];
    const turned = ask([step('DEPART'), step('UTURN_LEFT'), step()]);
    expect((await turned.route)?.uTurnLegs).toEqual([0]);
    expect(maskOf(turned.stub)).toContain('routes.legs.steps.navigationInstruction.maneuver');
    const plain = ask([], false);
    await plain.route;
    expect(maskOf(plain.stub)).not.toContain('steps');
  });
});
