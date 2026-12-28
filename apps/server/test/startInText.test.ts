// The start in the sentence is looked up by code, and the assistant then finds it settled. With the
// fake maps and the fake model. All places are invented.
import { describe, expect, it } from 'vitest';
import type { StartInTextResponse } from '@wayfinder/shared';
import type { FakeStep } from '../src/ai/model/fake.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import type { Place } from '../src/maps/types.js';
import type { SavedPreference } from '../src/services/preferences.js';
import { StartReader } from '../src/services/startInText.js';
import { SEARCH, SESSION, SOLVE, expectKind, intent, planner, toolCodes } from './aiHelpers.js';
import { GPS } from './helpers.js';

function place(id: string, name: string, at: number, type: string, extra: Partial<Place> = {}) {
  return {
    placeId: `ChIJfake_${id}`,
    name,
    shortAddress: `${id} Road, Testville`,
    location: { lat: 47.57 - at / 1000, lng: -52.73 - at / 1000 },
    primaryType: type,
    types: [type],
    openNow: true,
    openingHours: null,
    accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    fuelTypes: null,
    ...extra,
  } satisfies Place;
}
const CAMPUS = place('campus', 'Memorial University', 0, 'university');
const STADIUM = place('stadium', 'Memorial Stadium', 3, 'stadium');
const MALL = place('mall', 'Avalon Mall', 20, 'shopping_mall');
const HOUSE = place('house', '12 Elm Rd', 8, 'premise');
const SOFIA = { location: { lat: 42.7, lng: 23.3 } };
const HOME: SavedPreference = { key: 'usual_destination', name: 'home', placeId: HOUSE.placeId };

/** Every search gives all of `places`, as a search that also returns what only resembles the words. */
function setup(
  places: readonly Place[],
  { saved = [], script = [] }: { saved?: SavedPreference[]; script?: FakeStep[] } = {},
) {
  const isGoal = (query: string) => /avalon/i.test(query);
  const maps = new FakeMapsAdapter({
    places: [...places, MALL],
    matches: (p, query) => (p === MALL) === isGoal(query),
  });
  const env = planner({ maps, preferences: saved, script });
  const { navigation, preferences, refs } = env.deps;
  const reader = new StartReader({ navigation, preferences, refs });
  const read = (text: string) => reader.read(text, { userId: 'user-a', sessionId: SESSION });
  const told = () => {
    const [block] = env.model.requests[0]?.messages[0]?.content ?? [];
    return JSON.parse(block?.type === 'text' ? block.text : '{}') as Record<string, unknown>;
  };
  return { ...env, maps, read, told };
}
const names = (answer: StartInTextResponse) =>
  answer.kind === 'several'
    ? answer.places.map(({ name }) => name)
    : 'place' in answer
      ? [answer.place.name]
      : [];
const from = (name: string) => `Take me from ${name} to the Avalon Mall`;

describe('looking the start up', () => {
  it('finds the one place that has the name', async () => {
    const { read, refs, maps } = setup([CAMPUS, HOUSE]);
    const answer = await read(from('memorial university'));
    expect(answer).toMatchObject({ kind: 'place', typed: 'memorial university' });
    expect(names(answer)).toEqual(['Memorial University']);
    if (answer.kind !== 'place') throw new Error('no place');
    // The words go with the ref, as for a search.
    expect(refs.foundBy(answer.place.ref, SESSION).userText).toBe('memorial university');
    expect(maps.calls).toHaveLength(1);
    expect(maps.calls[0]).toMatchObject({ args: { query: 'memorial university', maxResults: 5 } });
  });

  it('knows a name without its accents, and a short form of its address', async () => {
    const cafe = place('cafe', 'Café Montréal', 2, 'cafe');
    expect(names(await setup([cafe]).read(from('cafe montreal')))).toEqual(['Café Montréal']);
    const house = place('street', '120 Water St', 2, 'street_address');
    expect(names(await setup([house, HOUSE]).read(from('120 Water Street')))).toEqual([
      '120 Water St',
    ]);
  });

  it('asks nobody when the text names no start', async () => {
    const { read, maps } = setup([CAMPUS]);
    expect(await read('a gift from Costco')).toEqual({ kind: 'none' });
    expect(await read(from('here'))).toEqual({ kind: 'device' });
    expect(maps.calls).toEqual([]);
  });

  it('gives all that fit, five at most, and nothing that does not', async () => {
    const { read } = setup([CAMPUS, HOUSE, STADIUM]);
    const answer = await read(from('Memorial'));
    expect(answer).toMatchObject({ kind: 'several', typed: 'Memorial' });
    expect(names(answer)).toEqual(['Memorial University', 'Memorial Stadium']);
    const shops = [1, 2, 3, 4, 5, 6, 7].map((n) => place(`shop${n}`, 'Tim Hortons', n * 5, 'cafe'));
    expect(names(await setup(shops).read(from('Tim Hortons')))).toHaveLength(5);
  });

  it('takes the place that is typed in full before one that has more words', async () => {
    const school = place('school', 'Memorial University School of Music', 1, 'university');
    expect(names(await setup([school, CAMPUS]).read(from('Memorial University')))).toEqual([
      'Memorial University',
    ]);
  });

  it('merges two entries for the same place', async () => {
    const twin = place('twin', 'Memorial University', 1, 'bus_stop');
    const answer = await setup([twin, CAMPUS]).read(from('Memorial University'));
    expect(answer).toMatchObject({ kind: 'place', place: { shortAddress: CAMPUS.shortAddress } });
  });

  it('leaves out one that is far away, when another one is near', async () => {
    const far = place('far', 'Memorial University', 0, 'university', SOFIA);
    const answer = await setup([far, CAMPUS]).read(from('Memorial University'));
    expect(answer).toMatchObject({ kind: 'place', place: { shortAddress: CAMPUS.shortAddress } });
    // Alone it is what the user typed.
    expect((await setup([far]).read(from('Memorial University'))).kind).toBe('place');
    // Only the far one has the very name: the near one would be a guess.
    const mall = place('themall', 'The Mall', 0, 'shopping_mall', SOFIA);
    const near = place('lot', 'Mall Parking', 0, 'parking');
    expect(await setup([mall, near]).read(from('The Mall'))).toEqual({
      kind: 'not_found',
      typed: 'The Mall',
    });
  });

  it('says that nothing has the name, and never takes what only resembles it', async () => {
    expect(await setup([CAMPUS]).read(from('Zzqqxx Hall'))).toEqual({
      kind: 'not_found',
      typed: 'Zzqqxx Hall',
    });
  });

  it.each([
    ['Port to Port Pharmacy', 'Port Hotel'],
    ['Bed and Breakfast Inn', 'Bed Shop'],
  ])('finds a name with such a word in it: %s', async (name, other) => {
    const { read, maps } = setup([place('o', other, 1, 'store'), place('n', name, 2, 'store')]);
    expect(names(await read(from(name)))).toEqual([name]);
    expect(maps.calls.length).toBeLessThanOrEqual(2);
  });

  it('takes a town for a start only after "from"', async () => {
    const town = place('town', "St. John's", 0, 'locality');
    expect((await setup([town]).read("Take me from St. John's to the Avalon Mall")).kind).toBe(
      'place',
    );
    expect(await setup([town]).read("I'm in St. John's, take me to the Avalon Mall")).toEqual({
      kind: 'none',
    });
    expect(await setup([CAMPUS]).read("I'm in trouble, take me to the Avalon Mall")).toEqual({
      kind: 'none',
    });
  });

  it('looks nothing up for a trip that would end at the device', async () => {
    const { read, maps } = setup([CAMPUS]);
    expect(await read('Take me from Memorial University to my location')).toEqual({
      kind: 'to_device',
    });
    expect(maps.calls).toEqual([]);
  });

  it('passes a failure of Google on', async () => {
    const { read, maps } = setup([CAMPUS]);
    maps.failNext(1);
    await expect(read(from('Memorial University'))).rejects.toThrow(ProviderUnavailable);
  });
});

/** The names and the two positions of the university are what Google really gave. */
describe("what Google answers in St. John's", () => {
  const at = (lat: number, lng: number, shortAddress: string) => ({
    location: { lat, lng },
    shortAddress,
  });
  const TOWN = at(47.57411, -52.73521, "St. John's");
  const MUN = place('mun', 'Memorial University', 0, 'university', TOWN);
  const ELIZABETH = at(47.58119, -52.71572, "100 Elizabeth Ave, St. John's");
  const MUN_2 = place('mun2', 'Memorial University', 0, 'university', ELIZABETH);
  const SIGNAL_HILL_CAMPUS = place(
    'hillcampus',
    'Memorial University of Newfoundland - Signal Hill Campus',
    0,
    'university',
    at(47.5722, -52.6896, "100 Signal Hill Rd, St. John's"),
  );
  const WAR_MEMORIAL = place('war', 'National War Memorial', 2, 'historical_landmark');
  const AIRPORT = place('yyt', "St. John's International Airport", 0, 'international_airport', {
    ...at(47.6186, -52.7519, "100 World Pkwy, St. John's"),
    types: ['international_airport', 'airport'],
  });

  it('takes the first entry for the university, and keeps the other one', async () => {
    const answer = await setup([MUN, MUN_2, SIGNAL_HILL_CAMPUS]).read(from('Memorial University'));
    expect(answer).toMatchObject({
      kind: 'place',
      typed: 'Memorial University',
      place: { shortAddress: TOWN.shortAddress },
      others: [{ name: 'Memorial University', shortAddress: ELIZABETH.shortAddress }],
    });
    if (answer.kind !== 'place') throw new Error('no place');
    expect(answer.others).toHaveLength(1);
  });

  it('never sets a campus for the whole university, and offers the university first', async () => {
    const typed = 'Memorial University of Newfoundland';
    const { read, refs } = setup([SIGNAL_HILL_CAMPUS, MUN, MUN_2]);
    const answer = await read(from(typed));
    expect(answer).toMatchObject({ kind: 'several', typed });
    expect(names(answer)).toEqual([MUN.name, MUN.name, SIGNAL_HILL_CAMPUS.name]);
    if (answer.kind !== 'several') throw new Error('not asked');
    // Whichever is chosen, the assistant finds it settled.
    for (const { ref } of answer.places) {
      expect(refs.foundBy(ref, SESSION).userText).toBe(typed);
    }
    const alone = await setup([SIGNAL_HILL_CAMPUS]).read(from(typed));
    expect(alone.kind).toBe('several');
    expect(names(alone)).toEqual([SIGNAL_HILL_CAMPUS.name]);
  });

  it('asks for "Memorial", without a place of our own', async () => {
    const answer = await setup([WAR_MEMORIAL, SIGNAL_HILL_CAMPUS]).read(from('Memorial'));
    expect(answer.kind).toBe('several');
    expect(names(answer)).toEqual([WAR_MEMORIAL.name, SIGNAL_HILL_CAMPUS.name]);
  });

  it('asks for a chain', async () => {
    const shops = [1, 2, 3, 4, 5].map((n) => place(`tim${n}`, 'Tim Hortons', n * 5, 'coffee_shop'));
    const answer = await setup(shops).read(from('Tim Hortons'));
    expect(answer.kind).toBe('several');
    expect(names(answer)).toHaveLength(5);
  });

  it.each([
    ['the airport', AIRPORT],
    ["St. John's Airport", AIRPORT],
    ['the airport', { ...AIRPORT, name: 'Halifax Stanfield International Airport' }],
    ['the airport', { ...AIRPORT, name: 'YYT Terminal' }],
    ['Signal Hill', place('hill', 'Signal Hill', 1, 'tourist_attraction')],
    ['Signal Hill', place('hill', 'Signal Hill National Historic Site', 1, 'national_park')],
    ['the Avalon Mall', { ...MALL, placeId: 'ChIJfake_mall2' }],
    ['Memorial University', { ...MUN, name: 'Memorial University of Newfoundland' }],
    ['Memorial University of Newfoundland', MUN],
    ['Costco', place('costco', 'Costco Wholesale', 5, 'warehouse_store')],
    ['The Rooms', place('rooms', 'The Rooms', 5, 'museum')],
  ])('sets by itself: %s', async (typed, only) => {
    const maps = new FakeMapsAdapter({ places: [only], matches: () => true });
    const { navigation, preferences, refs } = planner({ maps, preferences: [], script: [] }).deps;
    const reader = new StartReader({ navigation, preferences, refs });
    const text = `Take me from ${typed} to Costco`;
    const answer = await reader.read(text, { userId: 'user-a', sessionId: SESSION });
    expect(answer).toMatchObject({ kind: 'place', place: { name: only.name } });
    expect(answer).not.toHaveProperty('others');
  });

  it.each([
    ['Memorial University', 'Memorial University School of Music', 'university'],
    ['Memorial University', 'Memorial University Library', 'library'],
    ['Signal Hill', 'Signal Hill Hotel', 'hotel'],
    ['the airport', 'Airport Plaza Hotel', 'hotel'],
    ['the hospital', "St. Clare's Mercy Hospital", 'hospital'],
    ['Signal Hill', 'Cabot Tower, Signal Hill', 'historical_landmark'],
  ])('asks with the only place, which has a longer name: %s, %s', async (typed, name, type) => {
    const answer = await setup([place('one', name, 1, type)]).read(from(typed));
    expect(answer.kind).toBe('several');
    expect(names(answer)).toEqual([name]);
  });

  it('asks nothing about words that may be no place at all', async () => {
    const bar = place('bar', 'Trouble Brewing Bar', 1, 'bar');
    expect(await setup([bar]).read("I'm in trouble, take me to the Avalon Mall")).toEqual({
      kind: 'none',
    });
  });

  const twins = (type: string, km: number, extra: Partial<Place> = {}) =>
    [0, km / 111.2].map((north, i) =>
      place(`twin${i}`, 'Puffin House', 0, type, {
        ...at(47.57 + north, -52.73, `${i} Elm Rd, St. John's`),
        ...extra,
      }),
    );
  it.each<[string, Place[], string]>([
    ['the same institution, 2.9 km apart', twins('hospital', 2.9), 'place'],
    ['the same institution, 3.1 km apart', twins('hospital', 3.1), 'several'],
    ['the same institution, 10 km apart', twins('university', 10), 'several'],
    ['two hotels, 1 km apart', twins('hotel', 1), 'several'],
    ['two shops, 1 km apart', twins('store', 1), 'several'],
    ['two hotels in a park', twins('hotel', 1, { types: ['hotel', 'park'] }), 'several'],
    [
      'no primary type, and a hotel too',
      twins('x', 1, { primaryType: undefined, types: ['park', 'lodging'] }),
      'several',
    ],
    [
      'no primary type',
      twins('x', 1, { primaryType: undefined, types: ['museum', 'point_of_interest'] }),
      'place',
    ],
    ['no types at all', twins('x', 1, { primaryType: undefined, types: null }), 'several'],
  ])('of one name: %s', async (_, places, kind) => {
    expect((await setup(places).read(from('Puffin House'))).kind).toBe(kind);
  });

  it('asks when the first one is no institution, whatever the second is', async () => {
    const stop = place('stop', MUN.name, 0, 'bus_stop', TOWN);
    expect((await setup([stop, MUN_2]).read(from(MUN.name))).kind).toBe('several');
  });
});

describe('a saved place', () => {
  it.each(['home', 'my home', 'my house', 'our place'])('is %s', async (word) => {
    const { read, maps, refs } = setup([HOUSE], { saved: [HOME] });
    const answer = await read(from(word));
    expect(answer).toMatchObject({ kind: 'saved', typed: word, place: { name: '12 Elm Rd' } });
    if (answer.kind !== 'saved') throw new Error('not saved');
    expect(refs.foundBy(answer.place.ref, SESSION).userText).toBe(word);
    // By its ID, and not by a search.
    expect(maps.calls.map(({ method }) => method)).toEqual(['getPlaceDetails']);
  });

  it('is any other word that was saved', async () => {
    const work: SavedPreference = { ...HOME, name: 'Work' };
    const gym: SavedPreference = { ...HOME, name: 'the gym' };
    expect((await setup([HOUSE], { saved: [work] }).read(from('work'))).kind).toBe('saved');
    expect((await setup([HOUSE], { saved: [gym] }).read(from('the gym'))).kind).toBe('saved');
  });

  it.each(['home', 'my house', 'work', "my mom's house"])(
    'that is missing is told, and never searched for: %s',
    async (word) => {
      const { read, maps } = setup([place('shop', "My Mom's House", 1, 'restaurant')]);
      expect(await read(from(word))).toEqual({ kind: 'not_saved', typed: word });
      expect(maps.calls).toEqual([]);
    },
  );

  it('that Google no longer has is not found', async () => {
    expect(await setup([], { saved: [HOME] }).read(from('home'))).toEqual({
      kind: 'not_found',
      typed: 'home',
    });
  });
});

describe('the assistant afterwards', () => {
  const trip = { tools: [intent([], null, 'Avalon Mall'), SEARCH] };
  const GIVE_UP = { name: 'cannot_plan', input: { reason: 'needs_more_info' } };

  it.each([
    ['my house', 'saved'],
    ['Memorial', 'place'],
    ['here', 'device'],
  ])('finds "%s" settled, and plans', async (words, kind) => {
    const script = [trip, { tools: [SOLVE] }];
    const env = setup([words === 'Memorial' ? CAMPUS : HOUSE], { saved: [HOME], script });
    const answer = await env.read(from(words));
    expect(answer.kind).toBe(kind);
    const origin = 'place' in answer ? ({ kind: 'place', ref: answer.place.ref } as const) : GPS;
    expectKind(await env.run({ text: from(words), origin }), 'plan');
    expect(env.told()).toMatchObject({ selected_start: words });
    expect(env.model.requests).toHaveLength(2);
    // Neither the place nor that it was saved.
    expect(JSON.stringify(env.model.requests)).not.toMatch(/12 Elm Rd|Memorial University|47\.57/);
  });

  it('is not let off with a refusal because of it', async () => {
    const script = [
      { tools: [intent([], null, 'Avalon Mall'), GIVE_UP] },
      { tools: [SEARCH] },
      { tools: [SOLVE] },
    ];
    const env = setup([HOUSE], { script });
    const answer = await env.run({ text: from('here'), origin: GPS });
    expect(toolCodes(answer)).toContain('cannot_plan:start_already_set');
    expect(answer.kind).toBe('plan');
  });

  /** The start was found by hand, with other words than those of the request. No page is involved. */
  const byHand = async (start: Place, words: string, script: FakeStep[]) => {
    const env = setup([start], { script });
    const ref = env.refs.issuePlace(start, SESSION, { userText: start.name });
    const answer = await env.run({ text: from(words), origin: { kind: 'place', ref } });
    return { ...env, answer };
  };

  it.each([
    ['Memorial', CAMPUS],
    ['memorial', CAMPUS],
    ['the airport', place('yyt', "St. John's International Airport", 5, 'airport')],
  ])('finds "%s" settled when the start picked by hand has it in its name', async (words, one) => {
    const { answer, told, model } = await byHand(one, words, [trip, { tools: [SOLVE] }]);
    expectKind(answer, 'plan');
    expect(told()).toMatchObject({ selected_start: words.replace('the ', '') });
    expect(model.requests).toHaveLength(2);
    expect(JSON.stringify(model.requests)).not.toMatch(/Memorial University|International/);
  });

  it.each([
    ['Memorial', place('rooms', 'The Rooms', 3, 'museum')],
    // Only in its address.
    ['Memorial', place('shop', 'Puffin Shop', 3, 'store', { shortAddress: '1 Memorial Dr' })],
    ['Memorial Library', CAMPUS],
    ['the airport', CAMPUS],
    // A word of the user, and never a name.
    ['my house', place('fish', 'House of Fish', 3, 'restaurant')],
  ])('hears nothing of "%s" when the start has another name', async (words, one) => {
    const { answer, told } = await byHand(one, words, [
      { tools: [intent([], null, 'Avalon Mall'), GIVE_UP] },
      { tools: [GIVE_UP] },
    ]);
    expect(expectKind(answer, 'cannot_plan').message).toContain('already set under From');
    expect(told()).not.toHaveProperty('selected_start');
  });

  it('still hears of no start when the position is set and the text names a place', async () => {
    const env = setup([CAMPUS], {
      script: [{ tools: [intent([], null, 'Avalon Mall'), GIVE_UP] }, { tools: [GIVE_UP] }],
    });
    const answer = await env.run({ text: from('Memorial University'), origin: GPS });
    expect(expectKind(answer, 'cannot_plan').message).toContain('already set under From');
    expect(env.told()).not.toHaveProperty('selected_start');
  });
});
