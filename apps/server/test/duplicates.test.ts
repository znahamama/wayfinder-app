// [A7] Two provider entries for one physical place are one destination, not a question.
import { describe, expect, it } from 'vitest';
import { mergeDuplicates, preferLongestName } from '../src/ai/grounding.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { haversineMeters } from '../src/maps/geo.js';
import type { Place } from '../src/maps/types.js';
import { SEARCH, expectKind, intent, planner, SOLVE, toolCodes } from './aiHelpers.js';

const BASE = FAKE_PLACES[0] as Place;
const HOME = { lat: 47.5605, lng: -52.7535 };
const METRES_PER_DEGREE = (6_371_000 * Math.PI) / 180;
const north = (metres: number) => ({ ...HOME, lat: HOME.lat + metres / METRES_PER_DEGREE });

const entry = (id: string, extra: Partial<Place> = {}): Place => ({
  ...BASE,
  placeId: `ChIJfake_${id}`,
  name: 'Avalon Mall',
  shortAddress: `${id} Road`,
  location: HOME,
  primaryType: 'shopping_mall',
  types: ['shopping_mall'],
  ...extra,
});
const bus = (id: string, metres: number, type = 'bus_stop') =>
  entry(id, { location: north(metres), primaryType: type, types: [type, 'point_of_interest'] });
const merged = (...places: Place[]) =>
  mergeDuplicates(places, (place) => place).map(({ placeId }) => placeId.replace('ChIJfake_', ''));

describe('mergeDuplicates', () => {
  it('merges up to 300 m and not beyond', () => {
    const [near, far] = [north(299), north(301)];
    expect([haversineMeters(HOME, near), haversineMeters(HOME, far)]).toEqual([299, 301]);
    expect(merged(entry('a'), entry('b', { location: near }))).toEqual(['a']);
    expect(merged(entry('a'), entry('b', { location: far }))).toEqual(['a', 'b']);
  });

  it('measures metres on the ground, not degrees', () => {
    // 0.003 degrees is 334 m to the north but only 225 m to the east at this latitude.
    const [up, across] = [
      { ...HOME, lat: HOME.lat + 0.003 },
      { ...HOME, lng: HOME.lng + 0.003 },
    ];
    expect(merged(entry('a'), entry('b', { location: up }))).toEqual(['a', 'b']);
    expect(merged(entry('a'), entry('b', { location: across }))).toEqual(['a']);
  });

  it('ignores case and spacing in names, and nothing else', () => {
    expect(merged(entry('a'), entry('b', { name: ' AVALON   mall ' }))).toEqual(['a']);
    expect(merged(entry('a'), entry('b', { name: 'Avalon Mall East' }))).toEqual(['a', 'b']);
  });

  it('does not chain neighbours', () => {
    const [b, c] = [entry('b', { location: north(250) }), entry('c', { location: north(500) })];
    expect(merged(entry('a'), b, c)).toEqual(['a', 'c']);
  });

  it.each([
    'bus_stop',
    'bus_station',
    'transit_station',
    'train_station',
    'subway_station',
    'light_rail_station',
  ])('prefers a place over a %s, whatever the order', (type) => {
    expect(merged(bus('stop', 81, type), entry('mall'))).toEqual(['mall']);
    expect(merged(entry('mall'), bus('stop', 81, type))).toEqual(['mall']);
    const onlyInTypes = { ...bus('stop', 81, type), primaryType: undefined };
    expect(merged(onlyInTypes, entry('mall'))).toEqual(['mall']);
  });

  it('keeps the first when all are transit stops', () => {
    expect(merged(bus('one', 0), bus('two', 50, 'bus_station'))).toEqual(['one']);
  });

  it.each([
    ['missing', undefined],
    ['NaN', { lat: Number.NaN, lng: -52.75 }],
    ['infinite', { lat: 47.56, lng: Number.POSITIVE_INFINITY }],
    ['out of range', { lat: 91, lng: -52.75 }],
  ])('does not merge when a location is %s', (_label, location) => {
    const broken = entry('b', { location: location as Place['location'] });
    expect(merged(entry('a'), broken)).toEqual(['a', 'b']);
    expect(merged(broken, entry('a'))).toEqual(['b', 'a']);
    expect(merged(broken, { ...broken, placeId: 'ChIJfake_c' })).toEqual(['b', 'c']);
  });
});

describe('the longest full name that the user typed', () => {
  const pick = (text: string, ...names: string[]) =>
    preferLongestName(
      names.map((name) => ({ name })),
      text,
    ).map(({ name }) => name);
  const [MALL, COURT] = ['Avalon Mall', 'Avalon Mall Food Court'];

  it.each(['Avalon Mall', 'to the avalon mall by 4', 'AVALON  MALL', 'Ａvalon Mall'])(
    'wins a tie for %j',
    (text) => {
      expect(pick(text, COURT, MALL)).toEqual([MALL]);
      expect(pick(text, 'Mall', MALL)).toEqual([MALL]);
    },
  );

  it('may be the longer one', () => {
    expect(pick('to the Avalon Mall Food Court', MALL, COURT)).toEqual([COURT]);
  });

  it('ignores a leading "the" in the name, and nothing else', () => {
    expect(pick('to Rooms', 'The Rooms', 'Rooms Cafe')).toEqual(['The Rooms']);
    expect(pick('to Avalon Mall', 'Avalon the Mall', COURT)).toEqual(['Avalon the Mall', COURT]);
    expect(pick('to Avalon Mall', 'A Avalon Mall', COURT)).toEqual(['A Avalon Mall', COURT]);
  });

  it('keeps "&" inside a word', () => {
    expect(pick('to A&W', 'W', 'A&W')).toEqual(['A&W']);
    expect(pick('to A & W', 'W', 'A&W')).toEqual(['A&W']);
    expect(pick('to A&W', 'W', 'A')).toEqual(['W', 'A']);
  });

  it.each([
    ['none was typed', 'to the mall', [MALL, 'Village Mall']],
    ['two are equally long', 'to Avalon Mall', [MALL, 'avalon mall', COURT]],
    ['only an article was typed', 'the', ['The', MALL]],
    ['a removed link interrupts it', 'to Avalon http://evil.example/ Mall', [MALL, COURT]],
  ])('leaves the tie when %s', (_why, text, names) => {
    expect(pick(text, ...names)).toEqual(names);
  });
});

describe('a turn with entries of the same name', () => {
  const askAll = {
    tools: (seen: { ref: string }[]) => [
      { name: 'ask_user', input: { option_refs: seen.map((c) => c.ref) } },
    ],
  };
  const turn = (places: Place[], text: string, destination: string, then: object) => {
    const maps = new FakeMapsAdapter({ places });
    const script = [{ tools: [intent([], null, destination), SEARCH] }, then];
    const context = planner({ maps, script });
    return { ...context, maps, response: context.run({ text }) };
  };
  const toTheMall = 'Take me to the Avalon Mall';

  it('plans at once, and goes to the mall although its bus stop is ranked first', async () => {
    const places = [bus('stop', 81), entry('mall')];
    const { response, maps, resultsBefore } = turn(places, toTheMall, 'Avalon Mall', {
      tools: [SOLVE],
    });
    const { trace } = expectKind(await response, 'plan');
    expect(trace).toMatchObject({ modelCalls: 2, merged_duplicates: 1 });
    expect(resultsBefore(1)[1]).toMatchObject({
      candidates: [{ eligible: false }, { eligible: true }],
    });
    const route = maps.calls.find((call) => call.method === 'computeRoute');
    expect(JSON.stringify(route)).toContain('ChIJfake_mall');
    expect(JSON.stringify(route)).not.toContain('ChIJfake_stop');
    expect(JSON.stringify(trace)).not.toMatch(/Avalon|Road|47\.5|52\.7/);
  });

  const court = entry('court', { name: 'Avalon Mall Food Court', location: north(40) });

  it('goes to the mall without a question when its food court is found too', async () => {
    const places = [court, entry('mall')];
    const { response, maps } = turn(places, toTheMall, 'Avalon Mall', { tools: [SOLVE] });
    const plan = expectKind(await response, 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual(['Avalon Mall']);
    expect(plan.trace).toMatchObject({ modelCalls: 2, merged_duplicates: 0 });
    expect(JSON.stringify(maps.calls)).not.toContain('ChIJfake_court');
  });

  it('merges duplicates first, then compares the names', async () => {
    const places = [bus('stop', 81), court, entry('mall')];
    const { response, maps } = turn(places, toTheMall, 'Avalon Mall', { tools: [SOLVE] });
    expect(expectKind(await response, 'plan').trace.merged_duplicates).toBe(1);
    expect(JSON.stringify(maps.calls)).toContain('ChIJfake_mall');
  });

  it('still asks between two places with exactly that name, and offers the food court too', async () => {
    const places = [entry('1'), entry('2', { location: north(2000) }), court];
    const asked = await turn(places, toTheMall, 'Avalon Mall', askAll).response;
    expect(expectKind(asked, 'clarification').options).toHaveLength(3);
  });

  it('still asks for "the mall"', async () => {
    const places = [court, entry('mall')];
    const asked = await turn(places, 'Take me to the mall', 'mall', askAll).response;
    expect(expectKind(asked, 'clarification').options).toHaveLength(2);
  });

  it('does not offer the merged entry', async () => {
    const places = [entry('mall'), bus('stop', 81)];
    const response = await turn(places, toTheMall, 'Avalon Mall', askAll).response;
    expect(toolCodes(response)).toContain('ask_user:no_ambiguity');
  });

  it.each([
    ['are far apart', entry('2', { location: north(2000) }), 'Avalon Mall'],
    ['have different names', entry('2', { name: 'Village Mall' }), 'mall'],
  ])('asks, with both addresses, when they %s', async (_label, other, destination) => {
    const text = `Take me to the ${destination}`;
    const { response } = turn([entry('1'), other], text, destination, askAll);
    const asked = expectKind(await response, 'clarification');
    expect(asked.options.map((option) => option.shortAddress)).toEqual(['1 Road', '2 Road']);
    expect(asked.trace.merged_duplicates).toBe(0);
  });

  it('asks when a location is out of range, should one get past the adapter', async () => {
    // Both adapters refuse such a response, so this one skips that check.
    const places = [entry('1'), entry('2', { location: { lat: 91, lng: -52.75 } })];
    class Unchecked extends FakeMapsAdapter {
      override searchText = () => Promise.resolve(places);
    }
    const script = [{ tools: [intent([], null, 'Avalon Mall'), SEARCH] }, askAll];
    const { run } = planner({ maps: new Unchecked(), script });
    const asked = expectKind(await run({ text: toTheMall }), 'clarification');
    expect(asked.options).toHaveLength(2);
    expect(asked.trace.merged_duplicates).toBe(0);
  });

  it('neither merges nor counts entries that are not tied for the best match', async () => {
    const places = [
      entry('mall', { shortAddress: 'Kenmount Road' }),
      entry('twin', { shortAddress: 'Elsewhere' }),
    ];
    const text = 'Take me to Avalon Mall on Kenmount';
    const { run } = planner({
      maps: new FakeMapsAdapter({ places }),
      script: [{ tools: [intent([], null, 'Avalon Mall'), SEARCH] }, { tools: [SOLVE] }],
    });
    expect(expectKind(await run({ text }), 'plan').trace.merged_duplicates).toBe(0);
  });
});
