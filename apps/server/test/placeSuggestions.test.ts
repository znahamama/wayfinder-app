// UX-03: suggestions while the user types, and the place they pick. Every place is invented.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Candidate,
  PlaceSuggestResponse,
  PlacesSearchResponse,
  PlanTurnResponse,
  RoutePreviewResponse,
} from '@wayfinder/shared';
import { createDevApp } from '../dev/app.js';
import { isNamedBy } from '../src/ai/grounding.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import type { EnvSource } from '../src/env.js';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter, fakePrediction } from '../src/maps/fake.js';
import { GoogleMapsAdapter } from '../src/maps/google.js';
import type { MapsProvider, Place } from '../src/maps/types.js';
import { TEXT, expectKind, fuelTrip } from './aiHelpers.js';
import {
  GPS,
  RANDOM,
  buildApp,
  fakeClock,
  findRef,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  rowCounts,
  testConfig,
  type TestSession,
  untimed,
} from './helpers.js';
import { confirm, outcome } from './tripHelpers.js';

const UNIVERSITY: Place = {
  placeId: 'ChIJfake_memorial',
  name: 'Memorial University',
  shortAddress: "230 Elizabeth Avenue, St. John's",
  location: { lat: 47.573819, lng: -52.732917 },
  types: ['university'],
  openNow: null,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  hasPhoto: true,
};
const PLACES = [...FAKE_PLACES, UNIVERSITY];
const TOKEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_TOKEN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function setup(opts: { env?: EnvSource; answer?: unknown; maps?: MapsProvider } = {}) {
  const { stream, output } = memoryStream();
  const clock = fakeClock();
  const maps = new FakeMapsAdapter({ places: PLACES });
  if ('answer' in opts) maps.suggestionsFor = () => opts.answer;
  const model = new FakeModelAdapter(fuelTrip());
  const app = buildApp({
    maps: opts.maps ?? maps,
    model,
    clock,
    config: testConfig({ SUGGEST_RATE_LIMIT_PER_MIN: '1000', ...opts.env }),
    logger: createLogger('trace', stream),
  });
  return { app, maps, model, clock, logs: output };
}
const type = (session: TestSession, input: string, more: object = {}) =>
  session.post('/places/suggest', { input, sessionToken: TOKEN, ...more });
const pick = (session: TestSession, suggestionRef: string, sessionToken = TOKEN) =>
  session.post('/places/suggest/pick', { suggestionRef, sessionToken });
const suggestions = async (session: TestSession, input: string, more?: object) => {
  const res = await type(session, input, more);
  expect(res.status).toBe(200);
  return PlaceSuggestResponse.parse(res.body).suggestions;
};
const firstRef = async (session: TestSession, input: string) => {
  const ref = (await suggestions(session, input))[0]?.suggestionRef;
  if (!ref) throw new Error(`nothing suggested for "${input}"`);
  return ref;
};
const picked = async (session: TestSession, input: string) =>
  Candidate.parse((await pick(session, await firstRef(session, input))).body);

beforeEach(resetDb);
afterEach(() => vi.unstubAllGlobals());

describe('POST /places/suggest', () => {
  it('gives texts and a ref, and nothing else', async () => {
    const { app, maps } = setup();
    const res = await type(await newSession(app), '  mem ');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      suggestions: [
        {
          suggestionRef: expect.stringMatching(/^sg_[\w-]{22}$/) as string,
          mainText: 'Memorial University',
          secondaryText: "230 Elizabeth Avenue, St. John's",
        },
      ],
    });
    expect(maps.calls).toMatchObject([
      { method: 'autocomplete', args: { input: 'mem', sessionToken: TOKEN } },
    ]);
  });

  it('expects places near the user, or in the service area, as a search does', async () => {
    const { app, maps } = setup();
    const session = await newSession(app);
    const start = await findRef(session, 'codfish');
    for (const near of [undefined, GPS, { kind: 'place', ref: start }]) {
      maps.calls.length = 0;
      await suggestions(session, 'mem', { near });
      await session.post('/places/search', { query: 'mem', near });
      const [typed, searched] = maps.calls;
      if (typed?.method !== 'autocomplete' || searched?.method !== 'searchText') {
        throw new Error('other calls');
      }
      expect(typed.args.bias).toEqual(searched.args.bias);
      expect(typed.args.regionCode).toBe(searched.args.regionCode);
      expect(Object.keys(typed.args).join()).not.toMatch(/restrict/i);
    }
    const lost = await type(session, 'mem', { near: { kind: 'place', ref: 'pl_unknown' } });
    expect(outcome(lost)).toBe('404 ref_not_found');
  });

  it('gives at most 5', async () => {
    const many = Array.from({ length: 8 }, (_, i) => fakePrediction(`id${i}`, `Place ${i}`));
    const { app } = setup({ answer: { suggestions: many } });
    const shown = await suggestions(await newSession(app), 'place');
    expect(shown.map((s) => s.mainText)).toEqual([0, 1, 2, 3, 4].map((i) => `Place ${i}`));
  });

  it('leaves out what is no place, and has null for a missing second line', async () => {
    const answer = {
      suggestions: [
        { queryPrediction: { text: { text: 'memes' } } },
        { placePrediction: { placeId: 'id1' } },
        fakePrediction('', 'No ID'),
        fakePrediction('id2', 'Memory Lane'),
        fakePrediction('id3', 'Memo', ' \u202e '),
      ],
    };
    const shown = await suggestions(await newSession(setup({ answer }).app), 'mem');
    expect(shown.map((s) => [s.mainText, s.secondaryText])).toEqual([
      ['Memory Lane', null],
      ['Memo', null],
    ]);
  });

  it('cleans hostile text, and drops a suggestion that has no other', async () => {
    const answer = {
      suggestions: [
        fakePrediction(
          'id1',
          'Mem https://evil.example/x Hall',
          'Elm\u202e\u0000 47.583219, -52.71',
        ),
        fakePrediction('id2', 'https://evil.example/x', 'Elm Street'),
        fakePrediction('id3', 'Mem ChIJabcdefgh sg_abcdefgh', 'M'.repeat(300)),
      ],
    };
    const shown = await suggestions(await newSession(setup({ answer }).app), 'mem');
    expect(shown).toHaveLength(2);
    expect(shown[0]).toMatchObject({ mainText: 'Mem Hall', secondaryText: 'Elm' });
    expect(shown[1]?.mainText).not.toContain('ChIJ');
    expect(shown[1]?.secondaryText).toHaveLength(80);
  });

  it.each<[string, object]>([
    ['2 characters', { input: 'me' }],
    ['2 characters between spaces', { input: '   me   ' }],
    ['81 characters', { input: 'm'.repeat(81) }],
    ['no input', { input: undefined }],
    ['no token', { sessionToken: undefined }],
    ['a token that is no UUID', { sessionToken: 'mem' }],
    ['a UUID of another version', { sessionToken: 'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa' }],
    ['a bad position', { near: { ...GPS, lat: 91 } }],
    ['an extra field', { label: 'x' }],
  ])('with %s is a 400, without a Google call', async (_, body) => {
    const { app, maps } = setup();
    const res = await type(await newSession(app), 'mem', body);
    expect(outcome(res)).toBe('400 validation_error');
    expect(maps.calls).toEqual([]);
  });

  it.each(['mem', 'm'.repeat(80), ` ${'m'.repeat(80)} `])('asks Google for %j', async (input) => {
    const { app, maps } = setup();
    await suggestions(await newSession(app), input);
    expect(maps.calls).toHaveLength(1);
  });
});

describe('without suggestions the list is empty', () => {
  it('when Google is down or answers in another shape, with one call each', async () => {
    const { app, maps } = setup();
    const session = await newSession(app);
    maps.failNext(1);
    expect(await suggestions(session, 'mem')).toEqual([]);
    maps.malformedNext();
    expect(await suggestions(session, 'mem')).toEqual([]);
    expect(maps.calls).toHaveLength(2);
    expect(await suggestions(session, 'mem')).toHaveLength(1);
  });

  it('when Google finds none', async () => {
    const { app } = setup({ answer: {} });
    expect(await suggestions(await newSession(app), 'mem')).toEqual([]);
  });

  it('after 2.5 s', async () => {
    const { app, maps } = setup();
    maps.delay(6_000);
    const session = await newSession(app);
    const started = performance.now();
    expect(await suggestions(session, 'mem')).toEqual([]);
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it('when they are switched off, without a Google call', async () => {
    const { app, maps } = setup({ env: { PLACE_SUGGESTIONS_ENABLED: 'false' } });
    const session = await newSession(app);
    expect(await suggestions(session, 'mem', { near: GPS })).toEqual([]);
    expect(outcome(await type(session, 'me'))).toBe('400 validation_error');
    expect(maps.calls).toEqual([]);
  });

  it('during the simulated outage places_down', async () => {
    const config = testConfig({ FAULT_INJECT: 'places_down' });
    const session = await newSession(buildApp({ config, build: createDevApp }));
    expect(await suggestions(session, 'puffin')).toEqual([]);
  });
});

describe('POST /places/suggest/pick', () => {
  it('gives what a search gives, with the token of the suggestion', async () => {
    const { app, maps } = setup();
    const session = await newSession(app);
    const res = await pick(session, await firstRef(session, 'mem'), TOKEN.toUpperCase());
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(maps.calls[1]).toEqual({
      method: 'getPlaceDetails',
      args: { placeId: UNIVERSITY.placeId, sessionToken: TOKEN },
    });
    const found = await session.post('/places/search', { query: 'Memorial University' });
    const [searched] = PlacesSearchResponse.parse(found.body).candidates;
    const { ref, ...facts } = Candidate.strict().parse(res.body);
    expect(ref).toMatch(/^pl_/);
    expect({ ...facts, ref: searched?.ref }).toEqual(searched);
    expect(facts).toMatchObject({ location: UNIVERSITY.location, hasPhoto: true });
    expect(res.text).not.toMatch(/(?<![\w-])ChIJ/);
  });

  it('cleans the place as a search does', async () => {
    const hostile = { ...UNIVERSITY, name: 'Memorial https://evil.example/x University' };
    const { app } = setup({ maps: new FakeMapsAdapter({ places: [hostile] }) });
    expect((await picked(await newSession(app), 'mem')).name).toBe('Memorial University');
  });

  it('gives one 404 for a ref that is unknown, foreign, expired, deleted or of another token', async () => {
    const { app, maps, clock } = setup();
    const [a, b] = [await newSession(app), await newSession(app)];
    const ref = await firstRef(a, 'mem');
    const place = await findRef(a, 'codfish');
    const calls = maps.calls.length;
    const answers = [
      await pick(a, 'sg_unknown'),
      await pick(a, place),
      await pick(b, ref),
      await pick(a, ref, OTHER_TOKEN),
    ];
    clock.advance(5 * 60_000 - 1);
    expect((await pick(a, ref)).status).toBe(200);
    clock.advance(1);
    answers.push(await pick(a, ref));
    const last = await firstRef(a, 'mem');
    expect((await a.delete('/me')).status).toBe(204);
    answers.push(await pick(a, last));
    expect(answers.map(outcome)).toEqual(Array(6).fill('404 ref_not_found'));
    expect(new Set(answers.map((res) => res.text)).size).toBe(1);
    expect(maps.calls).toHaveLength(calls + 2); // the good pick and the last suggestion
  });

  it('gives the usual error when Google fails, and can be tried again', async () => {
    const { app, maps } = setup();
    const session = await newSession(app);
    const ref = await firstRef(session, 'mem');
    maps.failNext(1);
    const failed = await pick(session, ref);
    expect(outcome(failed)).toBe('502 provider_unavailable');
    expect(failed.body).toMatchObject({ error: { retryable: true } });
    maps.malformedNext();
    expect(outcome(await pick(session, ref))).toBe('502 provider_invalid_response');
    expect((await pick(session, ref)).status).toBe(200);
  });

  it.each<[string, object]>([
    ['nothing', {}],
    ['no token', { suggestionRef: 'sg_x' }],
    ['a bad token', { suggestionRef: 'sg_x', sessionToken: 'x' }],
    ['a ref that is too long', { suggestionRef: 'x'.repeat(65), sessionToken: TOKEN }],
    ['an extra field', { suggestionRef: 'sg_x', sessionToken: TOKEN, input: 'mem' }],
  ])('with %s is a 400', async (_, body) => {
    const { app, maps } = setup();
    const res = await (await newSession(app)).post('/places/suggest/pick', body);
    expect(outcome(res)).toBe('400 validation_error');
    expect(maps.calls).toEqual([]);
  });
});

it('many suggestions do not push out the places a user already has', async () => {
  const many = Array.from({ length: 5 }, (_, i) => fakePrediction(`id${i}`, `Place ${i}`));
  const { app } = setup({ answer: { suggestions: many } });
  const session = await newSession(app);
  const stop = await findRef(session, 'codfish');
  const oldest = await firstRef(session, 'place');
  for (let i = 0; i < 110; i++) await suggestions(session, 'place'); // more than 500, the cap of refs
  expect(outcome(await pick(session, oldest))).toBe('404 ref_not_found');
  const route = await session.post('/routes/preview', { origin: GPS, stops: [stop] });
  expect(route.status).toBe(200);
});

describe('limits', () => {
  it('typing has its own, and a pick counts as a search', async () => {
    const env = { SUGGEST_RATE_LIMIT_PER_MIN: '2', SEARCH_RATE_LIMIT_PER_MIN: '1' };
    const { app } = setup({ env });
    const session = await newSession(app);
    const ref = await firstRef(session, 'mem');
    expect((await type(session, 'mem')).status).toBe(200);
    const third = await type(session, 'mem');
    expect(outcome(third)).toBe('429 rate_limited');
    expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
    expect((await pick(session, ref)).status).toBe(200);
    expect(outcome(await pick(session, ref))).toBe('429 rate_limited');
    const search = await session.post('/places/search', { query: 'mall' });
    expect(outcome(search)).toBe('429 rate_limited');
    expect((await type(await newSession(app), 'mem')).status).toBe(200);
  });

  it('are 20 a minute and switched on by default', () => {
    const { SUGGEST_RATE_LIMIT_PER_MIN, PLACE_SUGGESTIONS_ENABLED } = testConfig();
    expect([SUGGEST_RATE_LIMIT_PER_MIN, PLACE_SUGGESTIONS_ENABLED]).toEqual([20, true]);
  });
});

describe('the stored label', () => {
  /** What a trip from and to the picked place would be saved as. */
  async function labels(input: string) {
    const { app, maps } = setup();
    maps.suggestionsFor = () => ({ suggestions: [fakePrediction(UNIVERSITY.placeId, 'x')] });
    const session = await newSession(app);
    const { ref } = await picked(session, input);
    const origin = { kind: 'place', ref };
    const mall = await findRef(session, 'mall');
    const save = async (body: object) => {
      const route = RoutePreviewResponse.parse((await session.post('/routes/preview', body)).body);
      const res = await session.post('/proposals', { routeRef: route.routeRef });
      expect((await confirm(session, res.body as never)).status).toBe(201);
    };
    await save({ origin: GPS, stops: [ref] });
    await save({ origin, stops: [mall] });
    const there = await ownerDb.stop.findFirstOrThrow({
      where: { providerPlaceId: UNIVERSITY.placeId },
    });
    const fromThere = await ownerDb.trip.findFirstOrThrow({
      where: { originLabel: { not: 'Current location' } },
    });
    return [there.userLabel, fromThere.originLabel];
  }

  it.each([
    ['mem', 'Destination', 'Start'],
    ['memorial univ', 'Destination', 'Start'],
    ['memorial university', 'memorial university', 'memorial university'],
    ['230 elizabeth ave', '230 elizabeth ave', '230 elizabeth ave'],
  ])('for %j is %j, or %j for a start', async (input, destination, start) => {
    expect(await labels(input)).toEqual([destination, start]);
  });

  it.each<[string, boolean]>([
    ['Memorial University', true],
    ['the MEMORIAL university', true],
    ['university', true],
    ['Memorial University NL', true],
    ['st johns', true],
    ["Saint John's", true],
    ['mem', false],
    ['memorial hospital', false],
    ['gas', false], // DEST-1 has no word to check here, which would make it true
    ['mall', false],
    ['the the', false],
    ['...', false],
  ])('%j names the university: %j', (typed, named) => {
    expect(isNamedBy(typed, UNIVERSITY)).toBe(named);
  });
});

describe('privacy', () => {
  it('nothing is logged at trace level, with the real adapter, and both calls have the token', async () => {
    const prediction = fakePrediction('place-secret-1', 'Memorial University', '230 Elizabeth Ave');
    const details = {
      id: 'place-secret-1',
      displayName: { text: 'Memorial University' },
      location: { latitude: 47.573819, longitude: -52.732917 },
    };
    const answers: (() => Promise<Response>)[] = [
      () => Promise.resolve(Response.json({ suggestions: [prediction] })),
      () =>
        Promise.resolve(
          Response.json({ error: { status: 'x', message: 'secret-text' } }, { status: 400 }),
        ),
      () => Promise.reject(new TypeError(`failed ?sessionToken=${TOKEN}`)),
      () => Promise.resolve(Response.json(details)),
    ];
    const stub = vi.fn<typeof fetch>(() =>
      (answers.shift() ?? (() => Promise.reject(new Error())))(),
    );
    vi.stubGlobal('fetch', stub);
    const { stream, output } = memoryStream();
    const logger = createLogger('trace', stream);
    const maps = new GoogleMapsAdapter({ apiKey: 'server-key-1', logger });
    const session = await newSession(buildApp({ maps, logger }));
    const ref = await firstRef(session, 'memzz');
    expect(await suggestions(session, 'memzz')).toEqual([]);
    expect(outcome(await pick(session, ref))).toBe('502 provider_unavailable');
    expect((await pick(session, ref)).status).toBe(200);
    expect((await type(session, 'memzz', { near: 'x' })).status).toBe(400);
    expect(stub).toHaveBeenCalledTimes(4);
    expect(stub.mock.calls[0]?.[1]?.body).toContain(`"sessionToken":"${TOKEN}"`);
    expect(stub.mock.calls[3]?.[0]).toBe(
      `https://places.googleapis.com/v1/places/place-secret-1?sessionToken=${TOKEN}`,
    );
    const logs = output();
    expect(logs).toContain('"operation":"places.autocomplete"');
    expect(logs).toContain('/api/v1/places/suggest/pick');
    const TRACES =
      /memzz|Memorial|Elizabeth|place-secret|aaaaaaaa|(?<![\w-])sg_|(?<![\w-])pl_|47\.57|52\.73/;
    expect(untimed(logs)).not.toMatch(TRACES);
    const refs = [`"suggestionRef":"${ref}"`, `/places/pl_${RANDOM}/photo`];
    for (const leaked of [...refs, `{"lat":${GPS.lat}}`, `{"lng":${GPS.lng}}`]) {
      expect(untimed(logs + leaked)).toMatch(TRACES);
    }
    expect(logs).not.toMatch(/server-key-1|googleapis|secret-text/);
  });

  it('nothing reaches the model, and only the place ID and a true label reach a table', async () => {
    const { app, model, logs } = setup();
    const session = await newSession(app);
    const { ref } = await picked(session, 'mem');
    // The picked place as the start and as the hint for the destination.
    const body = { text: TEXT, origin: { kind: 'place', ref }, destinationRef: ref };
    expectKind(PlanTurnResponse.parse((await session.post('/ai/plan-turn', body)).body), 'plan');
    const route = await session.post('/routes/preview', { origin: GPS, stops: [ref] });
    const { routeRef } = RoutePreviewResponse.parse(route.body);
    const proposal = await session.post('/proposals', { routeRef });
    expect((await confirm(session, proposal.body as never)).status).toBe(201);

    const rows: unknown[] = [];
    for (const table of Object.keys(await rowCounts())) {
      rows.push(
        await ownerDb.$queryRawUnsafe(`SELECT row_to_json(t)::text AS row FROM "${table}" t`),
      );
    }
    expect(model.requests.length).toBeGreaterThan(0);
    const TRACES = /\bmem\b|Memorial|Elizabeth|aaaaaaaa|(?<![\w-])sg_/;
    expect(JSON.stringify([...rows, { ref: `sg_${RANDOM}` }])).toMatch(TRACES);
    expect(JSON.stringify([...rows, { ref: `pl_${RANDOM}` }])).not.toMatch(TRACES);
    expect(JSON.stringify(rows)).toContain(UNIVERSITY.placeId);
    expect(JSON.stringify(rows)).not.toMatch(TRACES);
    expect(JSON.stringify(model.requests)).not.toMatch(TRACES);
    expect(JSON.stringify(model.requests)).not.toContain(UNIVERSITY.placeId);
    expect(logs()).not.toMatch(TRACES);
    expect(logs()).not.toContain('ChIJ');
  });

  it('a token is not taken over from another session', async () => {
    const { app } = setup();
    const [a, b] = [await newSession(app), await newSession(app)];
    const token = randomUUID();
    const [mine] = await suggestions(a, 'mem', { sessionToken: token });
    await suggestions(b, 'mem', { sessionToken: token });
    expect(outcome(await pick(b, mine?.suggestionRef ?? '', token))).toBe('404 ref_not_found');
  });
});
