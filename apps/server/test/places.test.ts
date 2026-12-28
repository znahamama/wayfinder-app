import { describe, expect, it } from 'vitest';
import { PlacesSearchResponse, RoutePreviewResponse } from '@wayfinder/shared';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import {
  GPS,
  RANDOM,
  buildApp,
  coordinatesIn,
  fakeClock,
  findRef,
  memoryStream,
  newSession,
  testConfig,
} from './helpers.js';

describe('POST /places/search', () => {
  it('returns refs only: no provider ids or raw provider fields', async () => {
    const session = await newSession(buildApp());
    const res = await session.post('/places/search', { query: 'mall', near: GPS });
    expect(res.status).toBe(200);
    const [candidate] = PlacesSearchResponse.parse(res.body).candidates;
    expect(candidate?.ref).toMatch(/^pl_/);
    expect(candidate?.distanceFromOriginM).toBeGreaterThan(0);
    const TRACES = /placeId|(?<![\w-])ChIJ|displayName|primaryType|"types"/;
    expect(res.text).not.toMatch(TRACES);
    expect(`${res.text}"ChIJfake_mall"`).toMatch(TRACES);
    expect(`${res.text}"pl_${RANDOM}"`).not.toMatch(TRACES);
    // The raw body: parsing would drop a field that does not belong there.
    const { candidates } = res.body as { candidates: { location: object }[] };
    expect(candidates.map(({ location }) => Object.keys(location).sort())).toEqual([
      ['lat', 'lng'],
    ]);
  });

  it('returns 200 and an empty list for zero results', async () => {
    const session = await newSession(buildApp());
    const res = await session.post('/places/search', { query: 'zzz nowhere', near: GPS });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ candidates: [] });
  });

  it('keeps unknown attributes as null', async () => {
    const session = await newSession(buildApp());
    const res = await session.post('/places/search', { query: 'foghorn', near: GPS });
    expect(PlacesSearchResponse.parse(res.body).candidates[0]).toMatchObject({
      openNow: null,
      fuelTypes: null,
      accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    });
  });

  it('without near, biases to the configured service area and omits the distance', async () => {
    const maps = new FakeMapsAdapter();
    const config = testConfig({ SERVICE_AREA_BIAS: '1,2,3,4' });
    const session = await newSession(buildApp({ maps, config }));
    const res = await session.post('/places/search', { query: 'mall' });
    expect(PlacesSearchResponse.parse(res.body).candidates[0]).not.toHaveProperty(
      'distanceFromOriginM',
    );
    expect(maps.calls[0]?.args).toMatchObject({
      regionCode: 'CA',
      bias: { kind: 'rectangle', low: { lat: 1, lng: 2 }, high: { lat: 3, lng: 4 } },
    });
  });

  it('rejects a category search with neither near nor alongRouteRef', async () => {
    const session = await newSession(buildApp());
    const res = await session.post('/places/search', { category: 'fuel' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'validation_error' } });
  });

  // This adapter ignores every type filter, as a provider might.
  class UnfilteredMaps extends FakeMapsAdapter {
    override searchText() {
      return Promise.resolve([...FAKE_PLACES]);
    }
    override searchNearby() {
      return Promise.resolve(FAKE_PLACES.filter((p) => !p.types?.includes('pharmacy')));
    }
  }

  it('verifies category membership itself, nearby and along a route', async () => {
    const session = await newSession(buildApp({ maps: new UnfilteredMaps() }));
    const stops = [await findRef(session, 'mall')];
    const preview = await session.post('/routes/preview', { origin: GPS, stops });
    const { routeRef } = RoutePreviewResponse.parse(preview.body);

    for (const where of [{ near: GPS }, { alongRouteRef: routeRef }]) {
      const res = await session.post('/places/search', { category: 'fuel', ...where });
      const names = PlacesSearchResponse.parse(res.body).candidates.map((c) => c.name);
      expect(names).toEqual(['Iceberg Fuels', 'Foghorn Gas']);
    }
  });

  it('returns an empty list when verification removes everything', async () => {
    const session = await newSession(buildApp({ maps: new UnfilteredMaps() }));
    const res = await session.post('/places/search', { category: 'pharmacy', near: GPS });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ candidates: [] });
  });

  it('searches along the route polyline for the session that owns it, 404 for another', async () => {
    const maps = new FakeMapsAdapter();
    const app = buildApp({ maps });
    const a = await newSession(app);
    const b = await newSession(app);
    const stops = [await findRef(a, 'mall')];
    const preview = RoutePreviewResponse.parse(
      (await a.post('/routes/preview', { origin: GPS, stops })).body,
    );
    const body = { category: 'fuel', near: GPS, alongRouteRef: preview.routeRef };

    expect((await a.post('/places/search', body)).status).toBe(200);
    expect(maps.calls.at(-1)?.args).toMatchObject({
      alongRoutePolyline: preview.encodedPolyline,
      includedType: 'gas_station',
    });

    const foreign = await b.post('/places/search', body);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toMatchObject({ error: { code: 'ref_not_found' } });
  });

  it('searches along the route for a name too, and makes up no kind for what it finds', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    const stops = [await findRef(session, 'mall')];
    const preview = RoutePreviewResponse.parse(
      (await session.post('/routes/preview', { origin: GPS, stops })).body,
    );
    const body = { query: 'iceberg', near: GPS, alongRouteRef: preview.routeRef };
    const res = await session.post('/places/search', body);
    expect(maps.calls.at(-1)?.args).toMatchObject({
      query: 'iceberg',
      alongRoutePolyline: preview.encodedPolyline,
    });
    const [found] = PlacesSearchResponse.parse(res.body).candidates;
    expect(found?.name).toBe('Iceberg Fuels');
    expect(found?.category).toBeUndefined();
  });

  it('shares one per-session bucket across search and preview, 429 when exceeded', async () => {
    const app = buildApp({ config: testConfig({ SEARCH_RATE_LIMIT_PER_MIN: '2' }) });
    const session = await newSession(app);
    const ref = await findRef(session, 'mall');
    expect((await session.post('/routes/preview', { origin: GPS, stops: [ref] })).status).toBe(200);
    const third = await session.post('/places/search', { query: 'mall' });
    expect(third.status).toBe(429);
    expect(third.body).toMatchObject({ error: { code: 'rate_limited' } });

    const other = await newSession(app);
    expect((await other.post('/places/search', { query: 'mall' })).status).toBe(200);
  });
});

describe('POST /routes/preview', () => {
  it('one stop gives one leg, and the ETA is the fake clock plus the duration', async () => {
    const clock = fakeClock();
    const session = await newSession(buildApp({ clock }));
    const stops = [await findRef(session, 'mall')];
    const res = await session.post('/routes/preview', { origin: GPS, stops });
    expect(res.status).toBe(200);
    const route = RoutePreviewResponse.parse(res.body);
    expect(route.legs).toHaveLength(1);
    expect(route.durationSeconds).toBeGreaterThan(0);
    expect(route.computedAtIso).toBe('2026-12-19T12:00:00.000Z');
    expect(Date.parse(route.etaIso)).toBe(clock() + route.durationSeconds * 1000);
    expect(route.waypoints.map((w) => w.kind)).toEqual(['origin', 'destination']);
    expect(res.text).not.toMatch(/placeId|(?<![\w-])ChIJ/);
  });

  it('an intermediate stop gives two legs that add up, from a searched origin', async () => {
    const session = await newSession(buildApp());
    const origin = { kind: 'place', ref: await findRef(session, 'college') };
    const stops = [await findRef(session, 'iceberg'), await findRef(session, 'mall')];
    const res = await session.post('/routes/preview', { origin, stops });
    const route = RoutePreviewResponse.parse(res.body);
    expect(route.legs).toHaveLength(2);
    expect(route.legs.reduce((sum, leg) => sum + leg.durationSeconds, 0)).toBe(
      route.durationSeconds,
    );
    expect(route.waypoints.map((w) => w.kind)).toEqual(['origin', 'stop', 'destination']);
  });

  it('five stops gives 400', async () => {
    const session = await newSession(buildApp());
    const ref = await findRef(session, 'mall');
    const res = await session.post('/routes/preview', { origin: GPS, stops: Array(5).fill(ref) });
    expect(res.status).toBe(400);
  });

  it('foreign, unknown and expired refs give the same 404', async () => {
    const clock = fakeClock();
    const app = buildApp({ clock });
    const a = await newSession(app);
    const b = await newSession(app);
    const ref = await findRef(a, 'mall');
    const foreign = await b.post('/routes/preview', { origin: GPS, stops: [ref] });
    const unknown = await a.post('/routes/preview', { origin: GPS, stops: ['pl_nope'] });
    clock.advance(30 * 60_000);
    const expired = await a.post('/routes/preview', { origin: GPS, stops: [ref] });
    for (const res of [foreign, unknown, expired]) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual(foreign.body);
      expect(res.body).toMatchObject({ error: { code: 'ref_not_found' } });
    }
  });

  it('gives 422 no_route when the provider finds no route', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    const ref = await findRef(session, 'mall');
    maps.routable = false;
    const res = await session.post('/routes/preview', { origin: GPS, stops: [ref] });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: { code: 'no_route' } });
  });

  it('leaves no coordinates, names or queries in the logs', async () => {
    const { stream, output } = memoryStream();
    const session = await newSession(buildApp({ logger: createLogger('trace', stream) }));
    const ref = await findRef(session, 'puffin');
    await session.post('/places/search', { category: 'fuel', near: GPS });
    await session.post('/routes/preview', { origin: GPS, stops: [ref] });
    expect(output()).toContain('/api/v1/routes/preview');
    expect(output()).not.toMatch(/accuracyM|puffin/i);
    expect(coordinatesIn(output(), [FAKE_PLACES, GPS])).toEqual([]);
  });
});

describe('provider faults', () => {
  it.each([
    ['unavailable', 502, 'provider_unavailable', true, (m: FakeMapsAdapter) => m.failNext(1)],
    ['timeout', 504, 'provider_timeout', true, (m: FakeMapsAdapter) => m.delay(60)],
    [
      'malformed',
      502,
      'provider_invalid_response',
      false,
      (m: FakeMapsAdapter) => m.malformedNext(),
    ],
  ])(
    '%s is reported on both endpoints and leaks nothing',
    async (_l, status, code, retryable, arm) => {
      const maps = new FakeMapsAdapter({ timeoutMs: 40 });
      const session = await newSession(buildApp({ maps }));
      const ref = await findRef(session, 'mall');
      const requests = [
        ['/places/search', { query: 'mall', near: GPS }],
        ['/routes/preview', { origin: GPS, stops: [ref] }],
      ] as const;
      for (const [path, body] of requests) {
        arm(maps);
        const before = maps.calls.length;
        const res = await session.post(path, body);
        expect(res.status).toBe(status);
        expect(res.body).toMatchObject({ error: { code, retryable } });
        expect(res.text).not.toMatch(/stack|\.ts:|provider-secret-text|ChIJ|google/i);
        expect(maps.calls.length).toBe(before + 1); // no silent retry
      }
    },
  );

  it('recovers when the caller repeats the request after a failure', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    maps.failNext(1);
    const body = { query: 'mall', near: GPS };
    expect((await session.post('/places/search', body)).status).toBe(502);
    expect((await session.post('/places/search', body)).status).toBe(200);
  });
});
