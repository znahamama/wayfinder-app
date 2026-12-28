// "Take me home": a place that the user picked and named. It is used only when the request names it,
// and only its ID and the user's own word are stored. The model never hears which place it is.
import { beforeEach, describe, expect, it } from 'vitest';
import { PlacesSearchResponse, Preference, PreferencesResponse } from '@wayfinder/shared';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import type { SavedPreference } from '../src/services/preferences.js';
import { SEARCH, SOLVE, expectKind, intent, planner } from './aiHelpers.js';
import {
  buildApp,
  coordinatesIn,
  newSession,
  ownerDb,
  resetDb,
  type TestSession,
} from './helpers.js';
import { outcome } from './tripHelpers.js';

const HOME: SavedPreference = {
  key: 'usual_destination',
  name: 'home',
  placeId: 'ChIJfake_coffee1',
};
const PLACE = 'Kittiwake Coffee Shop';
const goTo = (destination: string, stops: string[] = []) => [
  { tools: [intent(stops, null, destination), SEARCH] },
  { tools: [SOLVE] },
];
const methods = (maps: FakeMapsAdapter) => new Set(maps.calls.map(({ method }) => method));

describe('a request that names it', () => {
  it.each([
    ['Take me home', 'home', []],
    ['Take me Home', 'Home', []],
    ['Drive me home and get gas', 'home', ['fuel']],
    ['Take me to my home', 'my home', []],
    ['I want to go home, stop for gas', 'home', ['fuel']],
  ])('goes there, and the plan says so: %s', async (text, recorded, stops) => {
    const { run, maps, proposals } = planner({
      script: goTo(recorded, stops),
      preferences: [HOME],
    });
    const plan = expectKind(await run({ text }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe(PLACE);
    for (const shown of [plan, ...plan.alternatives]) {
      expect(shown.constraintSummary).toContainEqual({
        kind: 'usual_destination',
        strength: 'must',
        status: 'satisfied',
        label: 'Destination "home"',
        preference: 'usual_destination',
      });
    }
    // The user's own word is what a trip keeps, as for every destination.
    expect(proposals.created[0]?.stops.at(-1)?.userLabel.toLowerCase()).toContain('home');
    expect(methods(maps).has('getPlaceDetails')).toBe(true);
  });

  it('the model is told only the word that the user typed', async () => {
    const { run, model } = planner({ script: goTo('home'), preferences: [HOME] });
    await run({ text: 'Take me home' });
    const heard = JSON.stringify(model.requests.map(({ messages }) => messages));
    expect(model.requests).toHaveLength(2);
    expect(heard).not.toMatch(/Kittiwake|Testville|ChIJ|preference|usual|saved/i);
  });

  it('without it for this one trip, the word is searched like any other', async () => {
    const { run, maps } = planner({ script: goTo('home'), preferences: [HOME] });
    const text = 'Take me home';
    const answer = await run({ text, withoutPreferences: ['usual_destination'] });
    expect(answer.kind).not.toBe('plan');
    expect(methods(maps)).toEqual(new Set(['searchText']));
  });

  it('says so when Google no longer knows the place', async () => {
    const maps = new FakeMapsAdapter({ places: [] });
    const { run } = planner({ script: goTo('home'), maps, preferences: [HOME] });
    expect(await run({ text: 'Take me home' })).toMatchObject({
      kind: 'cannot_plan',
      message:
        'The place that you saved as "home" could not be found any more. Choose it again under Preferences.',
    });
  });

  it('an outage is not a place that is gone', async () => {
    const { run, maps } = planner({
      script: [
        { tools: [intent([], null, 'home'), SEARCH] },
        { tools: [SEARCH] },
        { tools: [SOLVE] },
      ],
      preferences: [HOME],
    });
    maps.failNext(1);
    expect(expectKind(await run({ text: 'Take me home' }), 'plan').stops.at(-1)?.name).toBe(PLACE);
  });
});

describe('[second review, M8] home, with no home saved', () => {
  const SHOPS = ['Home Hardware', 'The Home Depot'].map((name, i) => ({
    ...(FAKE_PLACES[0] as Place),
    ...{ placeId: `ChIJfake_shop${i}`, name },
  }));
  const ask = (text: string, recorded: string, preferences: SavedPreference[] = []) => {
    const maps = new FakeMapsAdapter({ places: [...SHOPS, ...FAKE_PLACES] });
    const env = planner({ script: goTo(recorded), maps, preferences });
    return env.run({ text }).then((answer) => ({ answer, maps }));
  };

  it.each([
    ['Take me home and stop for gas', 'home'],
    ['take me to my home', 'my home'],
    ['drive me home instead', 'home'],
  ])('says where it can be saved, and offers no shop: %s', async (text, recorded) => {
    for (const saved of [[], [{ ...HOME, name: 'work' }]]) {
      const { answer, maps } = await ask(text, recorded, saved);
      expect(answer).toMatchObject({
        kind: 'cannot_plan',
        message:
          'You have not saved a home yet. Save it under Preferences, or write its address in your request.',
      });
      expect(maps.calls).toEqual([]);
    }
  });

  it.each([
    ['Take me to Home Depot', 'Home Depot'],
    ['take me to home hardware', 'home'],
    ['Take me to the funeral home', 'funeral home'],
  ])('is not what a longer name means: %s', async (text, recorded) => {
    const { answer, maps } = await ask(text, recorded);
    expect(JSON.stringify(answer)).not.toContain('under Preferences');
    expect(methods(maps).has('searchText')).toBe(true);
  });
});

describe('a request that does not name it', () => {
  it.each([
    ['Take me to Puffin Plaza', 'Puffin Plaza'],
    ['Take me to Puffin Plaza, then I go home', 'Puffin Plaza'],
    ['Take me to Home Depot', 'Home Depot'],
    ['Take me to Home Depot', 'Home'],
    ['Take me to the home of my friend at Puffin Plaza', 'Puffin Plaza'],
  ])('does not use it: %s (%s)', async (text, recorded) => {
    const { run, maps } = planner({ script: goTo(recorded), preferences: [HOME] });
    const answer = await run({ text });
    expect(methods(maps).has('getPlaceDetails')).toBe(false);
    expect(JSON.stringify(answer)).not.toContain('usual_destination');
  });
});

describe('a longer name with the saved word in it (review 5)', () => {
  const methodsFor = async (text: string, recorded: string) => {
    const { run, maps } = planner({ script: goTo(recorded), preferences: [HOME] });
    const answer = await run({ text });
    return { isSaved: methods(maps).has('getPlaceDetails'), answer: JSON.stringify(answer) };
  };

  // The model cut the name short. Capital letters say nothing here.
  it.each([
    'take me to home depot',
    'TAKE ME TO HOME DEPOT',
    'take me to home-depot',
    'take me to home & garden',
    'take me to the funeral home',
    'take me to the home of my friend',
    "I'm at home, take me to home depot",
    "I'm at home, take me to Home Depot",
    'drive from home to home depot',
  ])('is never the saved place: %s', async (text) => {
    const { isSaved, answer } = await methodsFor(text, text.includes('HOME') ? 'HOME' : 'home');
    expect(isSaved).toBe(false);
    expect(answer).not.toContain('usual_destination');
  });

  it.each([
    'take me home',
    'TAKE ME HOME',
    'take me home by 5 pm',
    'take me home tomorrow by 5 pm',
    'take me home in 40 minutes',
    'take me home without tolls',
    'take me straight home please',
    'drive me back home, gas on the way',
    'drive me home instead', // second review, R4
    'take me home\ngas on the way',
    'get paint at home depot and then take me home',
    'Get paint at Home Depot and then take me home',
  ])('but the word alone still is: %s', async (text) => {
    expect((await methodsFor(text, text.includes('HOME') ? 'HOME' : 'home')).isSaved).toBe(true);
  });
});

describe('the endpoints', () => {
  beforeEach(resetDb);
  const pick = async (session: TestSession, query: string) => {
    const found = await session.post('/places/search', { query });
    return PlacesSearchResponse.parse(found.body).candidates[0]?.ref ?? '';
  };
  const body = async (session: TestSession, name: string, query = 'kittiwake') => ({
    key: 'usual_destination',
    name,
    placeRef: await pick(session, query),
  });
  const list = async (session: TestSession) =>
    PreferencesResponse.parse((await session.get('/preferences')).body).preferences;

  it('store the place ID and the word, and no name, address or coordinates', async () => {
    const session = await newSession(buildApp());
    const res = await session.post('/preferences', await body(session, ' Home '));
    expect(res.status).toBe(201);
    const saved = Preference.parse(res.body);
    const place = { name: PLACE, shortAddress: `${PLACE} Road, Testville` };
    expect(saved).toMatchObject({ key: 'usual_destination', name: 'Home', place });
    const [row] = await ownerDb.preference.findMany();
    expect(row).toMatchObject({
      key: 'usual_destination',
      label: 'Home',
      value: { placeId: 'ChIJfake_coffee1' },
    });
    expect(JSON.stringify(row)).not.toMatch(/Kittiwake|Testville/);
    expect(coordinatesIn(JSON.stringify(row), FAKE_PLACES)).toEqual([]);
    expect(await list(session)).toEqual([saved]);
  });

  it('keep several, but one for each word', async () => {
    const session = await newSession(buildApp());
    await session.post('/preferences', await body(session, 'home'));
    expect((await session.post('/preferences', await body(session, 'work', 'mall'))).status).toBe(
      201,
    );
    expect(outcome(await session.post('/preferences', await body(session, 'HOME', 'mall')))).toBe(
      '409 preference_exists',
    );
    expect((await list(session)).map((one) => 'name' in one && one.name)).toEqual(['home', 'work']);
  });

  it('change the word alone, or the place too, and delete one', async () => {
    const session = await newSession(buildApp());
    const first = await body(session, 'home');
    const { id } = (await session.post('/preferences', first)).body as Preference;
    const { id: other } = (await session.post('/preferences', { ...first, name: 'work' }))
      .body as Preference;
    const renamed = { key: 'usual_destination', name: 'my flat' };
    expect((await session.put(`/preferences/${id}`, renamed)).status).toBe(200);
    expect(outcome(await session.put(`/preferences/${id}`, { ...renamed, name: 'Work' }))).toBe(
      '409 preference_exists',
    );
    const moved = await session.put(`/preferences/${id}`, await body(session, 'my flat', 'mall'));
    expect(moved.body).toMatchObject({ name: 'my flat', place: { name: 'Puffin Plaza Mall' } });
    const wrongKind = { key: 'fuel_type', value: 'diesel' };
    expect(outcome(await session.put(`/preferences/${id}`, wrongKind))).toBe(
      '404 preference_not_found',
    );
    expect((await session.delete(`/preferences/${id}`)).status).toBe(204);
    expect((await list(session)).map((one) => one.id)).toEqual([other]);
  });

  it('refuse a place of another session, a missing one and a word that is none', async () => {
    const app = buildApp();
    const [session, stranger] = [await newSession(app), await newSession(app)];
    const good = await body(session, 'home');
    expect(outcome(await stranger.post('/preferences', good))).toBe('404 ref_not_found');
    const wrong = [
      { key: 'usual_destination', name: 'home' },
      ...['', '  ', '<b>home</b>', 'x'.repeat(31), '...'].map((name) => ({ ...good, name })),
      { ...good, address: '1 Water Street' },
    ];
    for (const one of wrong) {
      expect(outcome(await session.post('/preferences', one))).toBe('400 validation_error');
    }
    expect(await ownerDb.preference.count()).toBe(0);
  });

  it('[review 16] refuse coordinates, links and IDs as a word, also when renaming', async () => {
    const session = await newSession(buildApp());
    const good = await body(session, 'home');
    const { id } = (await session.post('/preferences', good)).body as Preference;
    const renamed = { key: 'usual_destination' };
    for (const name of ["10deg02'03''N 20deg04'05''E", '47deg N 52deg W', 'ChIJabc']) {
      for (const res of [
        await session.post('/preferences', { ...good, name }),
        await session.put(`/preferences/${id}`, { ...renamed, name }),
        await session.put(`/preferences/${id}`, { ...good, name }),
      ]) {
        expect(outcome(res)).toBe('400 validation_error');
        expect(JSON.stringify(res.body)).toContain(
          'This word has coordinates or a link in it. Choose a word such as \\"home\\"',
        );
        expect(JSON.stringify(res.body)).not.toContain(name);
      }
    }
    for (const name of ['www.evil.example', 'evil.example/x', '47.5, -52.7']) {
      const res = await session.put(`/preferences/${id}`, { ...renamed, name });
      expect(JSON.stringify(res.body)).toContain('Use letters, numbers and spaces only');
    }
    const rows = await ownerDb.preference.findMany();
    expect(rows.map(({ label }) => label)).toEqual(['home']);
  });

  it('keep at most ten', async () => {
    const session = await newSession(buildApp());
    const good = await body(session, 'home');
    for (let i = 0; i < 10; i++) {
      expect((await session.post('/preferences', { ...good, name: `place ${i}` })).status).toBe(
        201,
      );
    }
    expect(outcome(await session.post('/preferences', good))).toBe('409 preference_limit');
  });
});
