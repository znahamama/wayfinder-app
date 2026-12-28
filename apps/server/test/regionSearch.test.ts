// A name that Google finds only with its region, as "Cape Spear" is. The second search never turns
// what does not exist into another place. All places here are invented, but for the names.
import { describe, expect, it } from 'vitest';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { StartReader } from '../src/services/startInText.js';
import { GPS } from './helpers.js';
import { REGION, SEARCH, SESSION, SOLVE, expectKind, intent, planner } from './aiHelpers.js';

const place = (id: string, name: string, lat: number): Place => ({
  placeId: `ChIJfake_${id}`,
  name,
  shortAddress: `${id} Road, Testville`,
  location: { lat, lng: -52.7 },
  primaryType: 'tourist_attraction',
  types: ['tourist_attraction'],
  openNow: true,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
});
const CAPE = { ...place('cape', 'Cape Spear', 47.52), shortAddress: "St. John's" };
const MUSEUM = place('museum', 'Puffin Museum', 47.55);
const MALL = place('mall', 'Avalon Mall', 47.56);

/** The mall is found by its name. With the region in the text come the other places, whatever it says. */
function setup() {
  const maps = new FakeMapsAdapter({
    places: [MUSEUM, CAPE, MALL],
    matches: ({ name }, query) =>
      name === 'Avalon Mall' ? query === name : query.endsWith(`, ${REGION}`),
  });
  const trip = (destination: string) => [
    { tools: [intent([], null, destination), SEARCH] },
    { tools: [SOLVE] },
  ];
  const queries = () =>
    maps.calls.flatMap(({ method, args }) =>
      method === 'searchText' ? [(args as { query: string }).query] : [],
    );
  return { maps, trip, queries };
}

describe('a name that is found only with its region', () => {
  it('is the destination, and both searches are counted', async () => {
    const { maps, trip, queries } = setup();
    const { run } = planner({ maps, script: trip('Cape Spear') });
    const plan = expectKind(await run({ text: 'Take me to Cape Spear' }), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual([CAPE.name]);
    expect(queries()).toEqual(['Cape Spear', `Cape Spear, ${REGION}`]);
    expect(plan.trace.mapsCalls.destinationSearches).toBe(2);
  });

  it('is the start in the sentence', async () => {
    const { maps, queries } = setup();
    const { navigation, preferences, refs } = planner({ maps }).deps;
    const reader = new StartReader({ navigation, preferences, refs });
    const read = (from: string) =>
      reader.read(`from ${from} to Avalon Mall`, { userId: 'user-a', sessionId: SESSION });
    // It has exactly the typed name, so it is set without a question.
    expect(await read('Cape Spear')).toMatchObject({
      kind: 'place',
      place: { name: 'Cape Spear', shortAddress: "St. John's" },
    });
    expect(queries()).toEqual(['Cape Spear', `Cape Spear, ${REGION}`]);
    expect((await read('Zzqqxx Hall')).kind).toBe('not_found');
  });

  const byHand = async (query: string, near?: typeof GPS) => {
    const { maps, queries } = setup();
    const { navigation } = planner({ maps }).deps;
    const found = await navigation.searchPlaces(
      { query, maxResults: 5, ...(near && { near }) },
      SESSION,
      { userText: query },
    );
    return { names: found.candidates.map(({ name }) => name), queries: queries() };
  };

  it('is found by hand, with a start in the area or none', async () => {
    for (const near of [undefined, GPS]) {
      expect((await byHand('Cape Spear', near)).names).toEqual([CAPE.name]);
    }
  });

  it('is searched once outside the area, and when the region is typed', async () => {
    const far = await byHand('Cape Spear', { ...GPS, lat: 43.6, lng: -79.4 } as never);
    expect(far).toEqual({ names: [], queries: ['Cape Spear'] });
    expect((await byHand(`Zzqqxx, ${REGION}`)).queries).toHaveLength(1);
  });

  it('is searched once when the first search finds it', async () => {
    expect(await byHand('Avalon Mall')).toEqual({ names: [MALL.name], queries: [MALL.name] });
  });

  it('stays not found when it does not exist, and becomes no other place', async () => {
    expect(await byHand('Zzqqxx Hall')).toMatchObject({ names: [] });
    const { maps, queries } = setup();
    const script = [
      { tools: [intent([], null, 'Zzqqxx Hall'), SEARCH] },
      { tools: [{ name: 'cannot_plan', input: { reason: 'no_verified_place' } }] },
    ];
    const { run } = planner({ maps, script });
    const answer = expectKind(await run({ text: 'Take me to Zzqqxx Hall' }), 'cannot_plan');
    expect(answer.reason).toBe('no_verified_place');
    expect(queries()).toHaveLength(2);
  });

  it('has the same time as any other call', async () => {
    const { maps, trip } = setup();
    maps.delay(80);
    const { run } = planner({ maps, script: trip('Cape Spear'), deadlineMs: 120 });
    const answer = expectKind(await run({ text: 'Take me to Cape Spear' }), 'fallback');
    expect(answer.reason).toBe('ai_timeout');
  });
});
