// UX-08: the coordinates of the places a user chooses between are in the HTTP answer and nowhere
// else: not in the turn's own answer, what the model gets, the logs or the database.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  Candidate,
  PlacesSearchResponse,
  PlanTurnResponse,
  type Selection,
} from '@wayfinder/shared';
import { FakeModelAdapter, type FakeStep, type SeenCandidate } from '../src/ai/model/fake.js';
import type { ModelMessage } from '../src/ai/model/types.js';
import { createApp } from '../src/app.js';
import type { EnvSource } from '../src/env.js';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { OfferStore } from '../src/refs/offerStore.js';
import { RefStore } from '../src/refs/refStore.js';
import { locateSearch } from '../src/services/candidateLocations.js';
import { SEARCH, SOLVE, askInLines, expectKind, intent, planner } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  fakeClock,
  memoryStream,
  newSession,
  ownerDb,
  previewTo,
  resetDb,
  testConfig,
} from './helpers.js';
import { confirm } from './tripHelpers.js';

beforeEach(resetDb);

const place = (id: string, name: string, lat: number, lng: number): Place => ({
  placeId: `ChIJfake_${id}`,
  name,
  shortAddress: `${id} Road, Testville`,
  location: { lat, lng },
  types: ['point_of_interest'],
  openNow: null,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  hasPhoto: true,
});
const WEST = place('west', 'Dory Mall', 47.551357, -52.783579);
const EAST = place('east', 'Dory Mall', 47.592468, -52.694682);
const TIE = [WEST, EAST];
const DIGITS = TIE.flatMap(({ location }) => [location.lat, location.lng]).map((n) =>
  String(Math.abs(n)),
);

type Block = ModelMessage['content'][number];

const askAll = (seen: SeenCandidate[]) => [
  { name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } },
];
const record = intent([], null, 'Dory Mall');
const tieScript = (): FakeStep[] => [{ tools: [record, SEARCH] }, { tools: askAll }];
const unnamedScript = (): FakeStep[] => [{ tools: [intent([], null, 'Zzqqxx Mall'), SEARCH] }];
const TIE_TEXT = 'Take me to Dory Mall';
const UNNAMED_TEXT = 'Take me to Zzqqxx Mall';

function setup(
  opts: { script?: FakeStep[]; places?: readonly Place[]; env?: EnvSource; any?: boolean } = {},
) {
  const { stream, output } = memoryStream();
  const clock = fakeClock();
  const maps = new FakeMapsAdapter({
    places: opts.places ?? TIE,
    ...(opts.any && { matches: () => true }),
  });
  const model = new FakeModelAdapter(opts.script ?? []);
  const refs = new RefStore({ clock });
  const offers = new OfferStore({ clock });
  const app = buildApp({
    maps,
    model,
    clock,
    config: testConfig(opts.env ?? {}),
    logger: createLogger('trace', stream),
    build: (deps) => createApp({ ...deps, refs, offers }),
  });
  return { app, maps, model, refs, offers, logs: output };
}

/** Every key at any depth, also inside JSON text such as a tool result. */
function keysOf(value: unknown, keys = new Set<string>()): Set<string> {
  if (typeof value === 'string' && /^[[{]/.test(value)) {
    try {
      keysOf(JSON.parse(value), keys);
    } catch {
      // plain text that starts with a bracket
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      if (!Array.isArray(value)) keys.add(key);
      keysOf(inner, keys);
    }
  }
  return keys;
}

function expectNoCoordinates(value: unknown, what: string) {
  const text = JSON.stringify(value);
  for (const digits of DIGITS) expect(text, what).not.toContain(digits);
  const found = [...keysOf(value)].filter((key) => /^(location|lat|lng)$/.test(key));
  expect(found, what).toEqual([]);
}

const locations = (candidates: readonly Candidate[]) => candidates.map((c) => c.location);

describe('the answer has the location of', () => {
  it('every search result, by name and by category, photo or not', async () => {
    const { app, maps } = setup({ places: FAKE_PLACES });
    const session = await newSession(app);
    const search = async (body: object) => {
      const res = await session.post('/places/search', body);
      return PlacesSearchResponse.parse(res.body).candidates;
    };
    const found = [
      ...(await search({ query: 'Puffin Plaza' })),
      ...(await search({ category: 'fuel', near: GPS })),
    ];
    expect(found.map(({ name }) => name).sort()).toEqual([
      'Foghorn Gas',
      'Iceberg Fuels',
      'Puffin Plaza Mall',
    ]);
    for (const { name, location } of found) {
      expect(location).toEqual(FAKE_PLACES.find((p) => p.name === name)?.location);
    }
    expect(maps.calls.map(({ method }) => method)).toEqual(['searchText', 'searchNearby']);
  });

  it.each([
    ['a tie', tieScript, TIE_TEXT, /^More than one verified place matches/],
    ['the question about a name', unnamedScript, UNNAMED_TEXT, /^I could not find "Zzqqxx Mall"/],
  ])('every option of %s, with one Google call', async (_, script, text, question) => {
    const { app, maps } = setup({ script: script(), any: true });
    const res = await (await newSession(app)).post('/ai/plan-turn', { text, origin: GPS });
    const asked = expectKind(PlanTurnResponse.parse(res.body), 'clarification');
    expect(asked.question).toMatch(question);
    expect(locations(asked.options)).toEqual([WEST.location, EAST.location]);
    expect(maps.calls.map(({ method }) => method)).toEqual(['searchText']);
    expectNoCoordinates(asked.trace, 'trace');
  });

  it('the same places when photos are switched off', async () => {
    const env = { PLACE_PHOTOS_ENABLED: 'false' };
    const session = await newSession(setup({ env, script: tieScript() }).app);
    const found = await session.post('/places/search', { query: 'Dory Mall', near: GPS });
    const asked = await session.post('/ai/plan-turn', { text: TIE_TEXT, origin: GPS });
    const shown = [
      PlacesSearchResponse.parse(found.body).candidates,
      expectKind(PlanTurnResponse.parse(asked.body), 'clarification').options,
    ];
    for (const candidates of shown) {
      expect(locations(candidates)).toEqual([WEST.location, EAST.location]);
      for (const candidate of candidates) expect(candidate).not.toHaveProperty('hasPhoto');
    }
  });
});

describe('the field is left out, and the answer still works,', () => {
  /** The store gives `broken` instead of the location of the first place, or loses its ref. */
  function breakFirst(refs: RefStore, broken: unknown) {
    const resolve = refs.resolvePlace.bind(refs);
    refs.resolvePlace = (ref, sessionId) => {
      const found = resolve(ref, sessionId);
      if (found.placeId !== WEST.placeId) return found;
      if (broken === 'gone') return resolve('pl_gone', sessionId);
      return { ...found, location: broken as Place['location'] };
    };
  }

  it.each([
    ['the ref is gone', 'gone'],
    ['the latitude is out of range', { lat: 91, lng: -52.7 }],
    ['the longitude is out of range', { lat: 47.5, lng: -181 }],
    ['a number is NaN', { lat: NaN, lng: -52.7 }],
    ['a number is missing', { lat: 47.5 }],
    ['there is no location', undefined],
  ])('when %s: search', async (_, broken) => {
    const { app, refs } = setup();
    breakFirst(refs, broken);
    const session = await newSession(app);
    const res = await session.post('/places/search', { query: 'Dory Mall', near: GPS });
    expect(res.status).toBe(200);
    const [west, east] = PlacesSearchResponse.parse(res.body).candidates;
    expect(west?.name).toBe('Dory Mall');
    expect(west).not.toHaveProperty('location');
    expect(east?.location).toEqual(EAST.location);
  });

  it.each([
    ['the ref is gone', 'gone'],
    ['the coordinates are invalid', { lat: 91, lng: -52.7 }],
  ])('when %s: clarification', async (_, broken) => {
    const env = setup({ script: tieScript() });
    // Broken only when the offer is made, the last step of the turn, which needs its refs before.
    const create = env.offers.create.bind(env.offers);
    env.offers.create = (...args) => {
      breakFirst(env.refs, broken);
      return create(...args);
    };
    const session = await newSession(env.app);
    const res = await session.post('/ai/plan-turn', { text: TIE_TEXT, origin: GPS });
    expect(res.status).toBe(200);
    const { options } = expectKind(PlanTurnResponse.parse(res.body), 'clarification');
    expect(options[0]).not.toHaveProperty('location');
    expect(options[1]?.location).toEqual(EAST.location);
  });

  it('when the ref has expired or belongs to another session', () => {
    const clock = fakeClock();
    const refs = new RefStore({ clock });
    const { name, openNow, accessibility, fuelTypes } = WEST;
    const ref = refs.issuePlace(WEST, 'mine');
    const found = { candidates: [{ ref, name, openNow, accessibility, fuelTypes }] };
    expect(locateSearch(found, refs, 'mine').candidates[0]?.location).toEqual(WEST.location);
    expect(locateSearch(found, refs, 'theirs')).toEqual(found);
    clock.advance(31 * 60_000);
    expect(locateSearch(found, refs, 'mine')).toEqual(found);
  });
});

describe('a request that sends a location back', () => {
  const location = WEST.location;
  const origin = { kind: 'place', ref: 'pl_x' };
  const selection = { offerId: 'of_x', slot: 'destination', ref: 'pl_x' };
  const turn = { text: TIE_TEXT, origin: GPS };
  it.each([
    ['a selection', '/ai/plan-turn', { ...turn, selections: [{ ...selection, location }] }],
    ['a turn', '/ai/plan-turn', { ...turn, location }],
    ['the start of a turn', '/ai/plan-turn', { ...turn, origin: { ...origin, location } }],
    ['a search', '/places/search', { query: 'mall', location }],
    ['the start of a search', '/places/search', { query: 'mall', near: { ...origin, location } }],
    ['a route', '/routes/preview', { origin: GPS, stops: ['pl_x'], location }],
    ['a stop of a route', '/routes/preview', { origin: GPS, stops: [{ ref: 'pl_x', location }] }],
    ['a proposal', '/proposals', { routeRef: 'rt_x', location }],
  ])('is refused: %s', async (_, path, body) => {
    const { app, maps, model } = setup();
    const res = await (await newSession(app)).post(path, body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'validation_error' } });
    expect([maps.calls, model.requests]).toEqual([[], []]);
  });

  it('is refused also with a real offer, which stays valid', async () => {
    const script = [...tieScript(), { tools: [record, SOLVE] }];
    const session = await newSession(setup({ script }).app);
    const ask = (more: object = {}) =>
      session.post('/ai/plan-turn', { text: TIE_TEXT, origin: GPS, ...more });
    const asked = expectKind(PlanTurnResponse.parse((await ask()).body), 'clarification');
    const choice = { offerId: asked.offerId, slot: 'destination', ref: asked.options[0]?.ref };
    const refused = await ask({ selections: [{ ...choice, location }] });
    expect(refused.status).toBe(400);
    expectKind(PlanTurnResponse.parse((await ask({ selections: [choice] })).body), 'plan');
  });
});

describe('nothing else has it', () => {
  it.each([
    ['a tie', tieScript, TIE_TEXT],
    ['the question about a name', unnamedScript, UNNAMED_TEXT],
  ])("the turn's own answer: %s", async (_, script, text) => {
    const maps = new FakeMapsAdapter({ places: TIE, matches: () => true });
    const asked = expectKind(
      await planner({ maps, script: script() }).run({ text }),
      'clarification',
    );
    expect(asked.options).toHaveLength(2);
    expectNoCoordinates(asked, 'answer');
  });

  it('a plan, another ranking, a route, a proposal, and the trips', async () => {
    const script = [{ tools: [intent(['fuel']), SEARCH] }, { tools: [SOLVE] }];
    const session = await newSession(setup({ places: FAKE_PLACES, script }).app);
    const text = 'Take me to Puffin Plaza and get gas';
    const turn = await session.post('/ai/plan-turn', { text, origin: GPS });
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    const again = await session.post(`/ai/solves/${plan.solveId}/rerank`, {
      objective: 'shortest_distance',
    });
    const route = await previewTo(session, 'Puffin Plaza');
    const proposal = await session.post('/proposals', { routeRef: route.routeRef });
    const saved = await confirm(session, proposal.body as typeof plan);
    const { tripId } = saved.body as { tripId: string };
    const list = await session.get('/trips');
    const trip = await session.get(`/trips/${tripId}`);
    expect([again, proposal, saved, list, trip].map(({ status }) => status)).toEqual([
      200, 201, 201, 200, 200,
    ]);
    for (const body of [turn.body, again.body, route, proposal.body, saved.body] as unknown[]) {
      expect([...keysOf(body)]).not.toContain('location');
    }
    for (const body of [list.body, trip.body] as unknown[]) {
      expect([...keysOf(body)].filter((key) => /^(location|lat|lng)$/.test(key))).toEqual([]);
    }
  });

  it.each([
    ['one answer', false],
    ['lines', true],
  ])('the model, the logs and the database, from a tie to a saved trip: %s', async (_, isLines) => {
    const script = [...tieScript(), { tools: [record, SEARCH] }, { tools: [SOLVE] }];
    const { app, model, logs } = setup({ script });
    const session = await newSession(app);
    // By hand first, so that these places are already known when the turn runs.
    const found = await session.post('/places/search', { query: 'Dory Mall', near: GPS });
    expect(locations(PlacesSearchResponse.parse(found.body).candidates)[0]).toEqual(WEST.location);
    const ask = async (selections?: Selection[]) => {
      const body = { text: TIE_TEXT, origin: GPS, selections };
      if (isLines) {
        const { steps, answer } = await askInLines(session, body);
        expect(JSON.stringify(steps)).toContain(DIGITS[2]); // the steps do have them
        return answer;
      }
      return PlanTurnResponse.parse((await session.post('/ai/plan-turn', body)).body);
    };
    const { offerId, options } = expectKind(await ask(), 'clarification');
    expect(locations(options)).toEqual([WEST.location, EAST.location]);
    const plan = expectKind(
      await ask([{ offerId, slot: 'destination', ref: options[1]?.ref ?? '' }]),
      'plan',
    );
    expect((await confirm(session, plan)).status).toBe(201);

    // The model: four calls, two of them with candidates and two with the chosen place.
    expect(model.requests).toHaveLength(4);
    expectNoCoordinates(model.requests, 'model');
    const blocks = model.requests.flatMap(({ messages }) =>
      messages.flatMap((m): Block[] => [...m.content]),
    );
    const facts = ['name', 'openNow', 'primaryCategory', 'ref', 'shortAddress'];
    const seen = blocks.flatMap((block) =>
      block.type === 'tool_result'
        ? ((JSON.parse(block.content) as { candidates?: object[] }).candidates ?? [])
        : [],
    );
    expect(seen).toHaveLength(4);
    for (const candidate of seen) {
      expect(Object.keys(candidate).sort()).toEqual(['eligible', ...facts]);
    }
    const chosen = blocks.flatMap((block) => {
      if (block.type !== 'text') return [];
      const sent = JSON.parse(block.text) as { selected_destination?: object };
      return sent.selected_destination ? [sent.selected_destination] : [];
    });
    expect(chosen).toHaveLength(2);
    for (const shown of chosen) expect(Object.keys(shown).sort()).toEqual(facts);

    const lines = logs()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    expect(logs()).toContain('/api/v1/ai/plan-turn');
    expect(logs()).toContain('ai turn');
    expectNoCoordinates(lines, 'logs');

    const tables = await ownerDb.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY 1`;
    let rows = 0;
    for (const { name } of tables) {
      const all = await ownerDb.$queryRawUnsafe<{ row: string }[]>(
        `SELECT row_to_json(t)::text AS row FROM "${name}" t`,
      );
      rows += all.length;
      expectNoCoordinates(all, name);
    }
    expect(rows).toBeGreaterThan(3); // user, session, proposals, trip and stops were written
  });
});
