// UX-02: a street name for the user's position. For display only: nothing of it is kept or logged.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocationLabelResponse, PlanTurnResponse } from '@wayfinder/shared';
import { createDevApp } from '../dev/app.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import type { EnvSource } from '../src/env.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter, fakeAddress } from '../src/maps/fake.js';
import { exactHaversineMeters } from '../src/maps/geo.js';
import { GoogleMapsAdapter } from '../src/maps/google.js';
import type { MapsProvider } from '../src/maps/types.js';
import { TEXT, expectKind, fuelTrip } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  rowCounts,
  testConfig,
  type TestSession,
  untimed,
} from './helpers.js';
import { saveTrip } from './tripHelpers.js';

const HERE = { lat: 47.583219, lng: -52.718437 };
const at = (accuracyM: number) => ({ ...HERE, accuracyM });
/** That many metres north of the position. */
const north = (metres: number) => ({
  lat: HERE.lat + (metres / 6_371_000) * (180 / Math.PI),
  lng: HERE.lng,
});
const found = (...results: object[]) => ({ status: 'OK', results });
const address = (street: string | null, number: string | null = '230', where = HERE) =>
  fakeAddress(street, number, where);

function setup(opts: { answer?: unknown; env?: EnvSource; maps?: MapsProvider } = {}) {
  const { stream, output } = memoryStream();
  const maps = new FakeMapsAdapter();
  maps.addressesAt = () => opts.answer ?? found(address('Elizabeth Avenue'));
  const model = new FakeModelAdapter(fuelTrip());
  const app = buildApp({
    maps: opts.maps ?? maps,
    model,
    config: testConfig(opts.env ?? {}),
    logger: createLogger('trace', stream),
  });
  return { app, maps, model, logs: output };
}
const ask = (session: TestSession, body: object = at(20)) => session.post('/location/label', body);

/** The label for one answer of Google. */
async function labelFor(answer: unknown, accuracyM = 20): Promise<string | null> {
  const { app, maps } = setup({ answer });
  const res = await ask(await newSession(app), at(accuracyM));
  expect(res.status).toBe(200);
  expect(maps.calls).toEqual([{ method: 'reverseGeocode', args: HERE }]);
  return LocationLabelResponse.parse(res.body).label;
}

beforeEach(resetDb);
afterEach(() => vi.unstubAllGlobals());

describe('the label', () => {
  it.each([
    [0, '230 Elizabeth Avenue'],
    [50, '230 Elizabeth Avenue'],
    [50.1, 'Elizabeth Avenue'],
    [51, 'Elizabeth Avenue'],
    [200, 'Elizabeth Avenue'],
  ])('with an accuracy of %d m is "%s"', async (accuracyM, label) => {
    expect(await labelFor(found(address('Elizabeth Avenue')), accuracyM)).toBe(label);
  });

  it.each([200.1, 201])('is null at %d m, without a Google call', async (accuracyM) => {
    const { app, maps } = setup();
    const res = await ask(await newSession(app), at(accuracyM));
    expect([res.status, res.body]).toEqual([200, { label: null }]);
    expect(maps.calls).toEqual([]);
  });

  it.each([
    [100, '230 Elizabeth Avenue'],
    [100.1, 'Elizabeth Avenue'], // 100 when rounded, and still too far
    [101, 'Elizabeth Avenue'],
    [5_000, 'Elizabeth Avenue'], // the distance never takes the street away
  ])('for an address %d m away is "%s"', async (metres, label) => {
    // A nanometre less, so that floating point does not decide what "at 100 m" is.
    const where = north(metres - 1e-6);
    expect(exactHaversineMeters(HERE, where)).toBeCloseTo(metres, 4);
    expect(await labelFor(found(address('Elizabeth Avenue', '230', where)))).toBe(label);
  });

  it('has no number when Google does not say where the address is', async () => {
    expect(await labelFor(found(fakeAddress('Elizabeth Avenue', '230')))).toBe('Elizabeth Avenue');
  });

  const PLUS_CODE = {
    formatted_address: 'H7MJ+7V Testville',
    address_components: [{ long_name: 'H7MJ+7V', short_name: 'H7MJ+7V', types: ['plus_code'] }],
    geometry: { location: HERE },
  };
  it.each<[string, unknown, string | null]>([
    ['nothing there', { status: 'ZERO_RESULTS', results: [] }, null],
    ['a town without a street', found(address(null, null)), null],
    ['a number without a street', found(address(null)), null],
    ['a street without a number', found(address('Elizabeth Avenue', null)), 'Elizabeth Avenue'],
    ['a plus code only', { plus_code: { global_code: '87Q6' }, ...found(PLUS_CODE) }, null],
    ['a plus code first', found(PLUS_CODE, address('Elizabeth Avenue')), '230 Elizabeth Avenue'],
    ['a road without a name', found(address('Unnamed Road')), null],
    [
      'a number that belongs to another result',
      found(address('Elizabeth Avenue', null), address('Other Street', '9')),
      'Elizabeth Avenue',
    ],
  ])('for %s', async (_, answer, label) => {
    expect(await labelFor(answer)).toBe(label);
  });
});

describe('text from Google', () => {
  it.each<[string, string | null]>([
    ['Elm https://evil.example/x Street', 'Elm Street'],
    ['Elm evil.com Street', 'Elm Street'],
    ['Elm me@evil.example Street', 'Elm Street'],
    ['Elm 47.583219, -52.718437 Street', 'Elm Street'],
    ['Elm\u202e\u0000\n Street', 'Elm Street'],
    ['https://evil.example/x', null], // and not "230"
    [' \u202e ', null],
  ])('%j is cleaned', async (street, clean) => {
    expect(await labelFor(found(address(street)))).toBe(clean && `230 ${clean}`);
  });

  it('is at most 80 characters, with the number', async () => {
    const label = await labelFor(found(address('Long '.repeat(40))));
    expect(label).toMatch(/^230 Long Long/);
    expect(label?.length).toBeLessThanOrEqual(80);
    expect(label?.length).toBeGreaterThan(70);
  });

  it.each(['12A', '14-16', '7 1/2'])('takes %s as a house number', async (number) => {
    expect(await labelFor(found(address('Elm Street', number)))).toBe(`${number} Elm Street`);
  });
  it.each(['Call now', '1'.repeat(11), '1 evil.com', ''])(
    'does not take %j as a house number',
    async (number) => {
      expect(await labelFor(found(address('Elm Street', number)))).toBe('Elm Street');
    },
  );
});

describe('without an answer from Google the label is null', () => {
  const expectNull = async (session: TestSession) => {
    const res = await ask(session);
    expect([res.status, res.body]).toEqual([200, { label: null }]);
  };

  it('after 2.5 s', async () => {
    const { app, maps } = setup();
    maps.delay(6_000);
    const session = await newSession(app);
    const started = performance.now();
    await expectNull(session);
    const took = performance.now() - started;
    expect(took).toBeGreaterThan(2_400);
    expect(took).toBeLessThan(4_000);
    expect(maps.calls).toHaveLength(1);
  });

  it('when it is down or its body has the wrong shape, with one call each', async () => {
    const { app, maps } = setup();
    const session = await newSession(app);
    maps.failNext(1);
    await expectNull(session);
    maps.malformedNext();
    await expectNull(session);
    expect(maps.calls).toHaveLength(2);
    expect((await ask(session)).body).toEqual({ label: '230 Elizabeth Avenue' });
  });

  it.each(['REQUEST_DENIED', 'OVER_QUERY_LIMIT', 'UNKNOWN_ERROR', 'INVALID_REQUEST'])(
    'when it answers %s',
    async (status) => {
      expect(await labelFor({ status, error_message: 'provider-secret-text' })).toBeNull();
    },
  );

  it('during the simulated outage places_down', async () => {
    const config = testConfig({ FAULT_INJECT: 'places_down' });
    await expectNull(await newSession(buildApp({ config, build: createDevApp })));
  });

  it('when labels are switched off, without a call', async () => {
    const { app, maps } = setup({ env: { LOCATION_LABELS_ENABLED: 'false' } });
    const session = await newSession(app);
    await expectNull(session);
    expect((await ask(session, { ...at(20), lat: 91 })).status).toBe(400);
    expect(maps.calls).toEqual([]);
  });
});

describe('the request', () => {
  it.each<[string, object]>([
    ['nothing', {}],
    ['no accuracy', HERE],
    ['a latitude out of range', { ...at(20), lat: 90.1 }],
    ['a longitude out of range', { ...at(20), lng: -180.1 }],
    ['a negative accuracy', at(-1)],
    ['text for a number', { ...at(20), lat: '47.5' }],
    ['null', { ...at(20), accuracyM: null }],
    ['an extra field', { ...at(20), label: 'x' }],
  ])('with %s is a 400, without a call', async (_, body) => {
    const { app, maps } = setup();
    const res = await ask(await newSession(app), body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'validation_error' } });
    expect(maps.calls).toEqual([]);
  });

  it('gives only the label, and nobody may keep it', async () => {
    const res = await ask(await newSession(setup().app));
    expect(res.body).toEqual({ label: '230 Elizabeth Avenue' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('has a bucket of its own', async () => {
    const { app } = setup({ env: { SEARCH_RATE_LIMIT_PER_MIN: '1' } });
    const session = await newSession(app);
    const search = () => session.post('/places/search', { query: 'Puffin Plaza' });
    expect((await ask(session)).status).toBe(200);
    const second = await ask(session);
    expect(second.status).toBe(429);
    expect(second.body).toMatchObject({ error: { code: 'rate_limited', retryable: true } });
    expect(Number(second.headers['retry-after'])).toBeGreaterThan(0);
    expect((await search()).status).toBe(200);
    expect((await search()).status).toBe(429);
    const other = await newSession(app);
    expect((await other.post('/places/search', { query: 'Puffin Plaza' })).status).toBe(200);
    expect((await ask(other)).status).toBe(200);
  });
});

describe('privacy', () => {
  /** The position, the label, and the distance to an address 87.654 m away. */
  const TRACES = /47\.58|52\.71|Elizabeth|87\.65|accuracyM/;

  it('nothing is logged at trace level, with the real adapter', async () => {
    const answers: (() => Promise<Response>)[] = [
      () =>
        Promise.resolve(Response.json(found(address('Elizabeth Avenue', '230', north(87.654))))),
      () =>
        Promise.resolve(Response.json({ status: 'REQUEST_DENIED', error_message: 'secret-text' })),
      () => Promise.resolve(Response.json({}, { status: 500 })),
      () => Promise.reject(new TypeError('failed https://maps.googleapis.com/?key=server-key-1')),
    ];
    const stub = vi.fn<typeof fetch>(() =>
      (answers.shift() ?? (() => Promise.reject(new Error())))(),
    );
    vi.stubGlobal('fetch', stub);
    const { stream, output } = memoryStream();
    const logger = createLogger('trace', stream);
    const maps = new GoogleMapsAdapter({ apiKey: 'server-key-1', logger });
    const session = await newSession(buildApp({ maps, logger }));
    const labels = [];
    for (let i = 0; i < 4; i++) labels.push((await ask(session)).body as unknown);
    expect(labels).toEqual([
      { label: '230 Elizabeth Avenue' },
      { label: null },
      { label: null },
      { label: null },
    ]);
    expect((await ask(session, { ...at(20), lat: 'x' })).status).toBe(400);
    expect(stub).toHaveBeenCalledTimes(4);
    const logs = output();
    expect(logs).toContain('"operation":"reverseGeocode"');
    expect(logs).toContain('/api/v1/location/label');
    expect(untimed(logs)).not.toMatch(TRACES);
    for (const leaked of [HERE.lat, HERE.lng]) {
      expect(untimed(`${logs}{"value":${leaked}}`)).toMatch(TRACES);
    }
    expect(logs).not.toMatch(/server-key-1|googleapis|latlng|secret-text/);
  });

  it('nothing reaches a table, the model, a plan or a trip', async () => {
    const { app, model, maps, logs } = setup();
    const session = await newSession(app);
    expect((await ask(session)).body).toEqual({ label: '230 Elizabeth Avenue' });
    const turn = await session.post('/ai/plan-turn', { text: TEXT, origin: GPS });
    expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    const tripId = await saveTrip(session, 'mall');
    const views = [turn.body, (await session.get(`/trips/${tripId}`)).body] as unknown[];
    views.push((await session.get('/trips')).body);

    const counts = await rowCounts();
    expect(counts).toMatchObject({ trips: 1 });
    const rows: unknown[] = [];
    for (const table of Object.keys(counts)) {
      rows.push(
        await ownerDb.$queryRawUnsafe(`SELECT row_to_json(t)::text AS row FROM "${table}" t`),
      );
    }
    expect(model.requests.length).toBeGreaterThan(0);
    const kept: [string, string][] = [
      ['tables', JSON.stringify(rows)],
      ['the model', JSON.stringify(model.requests)],
      ['the answers', JSON.stringify(views)],
      ['the maps calls of the turn', JSON.stringify(maps.calls.slice(1))],
      ['logs', logs()],
    ];
    for (const [where, text] of kept) {
      expect(untimed(text), where).not.toMatch(/47\.5832|52\.7184|Elizabeth/);
    }
  });

  it('no other endpoint accepts a label', async () => {
    const session = await newSession(setup().app);
    const label = '230 Elizabeth Avenue';
    const origin = { ...GPS, label };
    const bodies: [string, object][] = [
      ['/places/search', { query: 'mall', near: origin }],
      ['/places/search', { query: 'mall', label }],
      ['/routes/preview', { origin, stops: ['pl_x'] }],
      ['/routes/preview', { origin: GPS, stops: ['pl_x'], label }],
      ['/ai/plan-turn', { text: TEXT, origin }],
      ['/ai/plan-turn', { text: TEXT, origin: GPS, label }],
      [`/ai/solves/${randomUUID()}/rerank`, { objective: 'fastest', label }],
      ['/proposals', { routeRef: 'rt_x', label }],
      [`/proposals/${randomUUID()}/confirm`, { planDigest: 'a'.repeat(64), label }],
      [`/trips/${randomUUID()}/start`, { ...at(20), label }],
      [`/trips/${randomUUID()}/location`, { ...at(20), seq: 1, label }],
    ];
    for (const [path, body] of bodies) {
      const res = await session.post(path, body);
      expect(res.status, path).toBe(400);
      expect(JSON.stringify(res.body), path).toMatch(/Unrecognized key[^"]*\\"label/);
    }
  });
});
