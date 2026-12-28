// Places far from the start: a name on another continent never wins over the places around, and a
// single place without the typed name is offered only when it is near. Every place is invented.
import { describe, expect, it } from 'vitest';
import type { Selection } from '@wayfinder/shared';
import type { FakeStep, SeenCandidate } from '../src/ai/model/fake.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { haversineMeters } from '../src/maps/geo.js';
import type { Place } from '../src/maps/types.js';
import { GPS } from './helpers.js';
import { SEARCH, SESSION, SOLVE, expectKind, intent, planner, toolCodes } from './aiHelpers.js';

const KM_PER_DEGREE = 111.195;
/** A place this many kilometres north of the start. */
const at = (km: number, name: string, id = name): Place => ({
  ...(FAKE_PLACES[0] as Place),
  placeId: `ChIJfake_${id.replaceAll(' ', '_')}`,
  name,
  shortAddress: `${name} Road`,
  location: { lat: GPS.lat + km / KM_PER_DEGREE, lng: GPS.lng },
});
const AVALON = at(3, 'Avalon Mall');
const TORBAY = at(5, 'Torbay Mall');
const THE_MALL = at(4_000, 'The Mall');

const askAll = (seen: SeenCandidate[]) => [
  { name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } },
];
/** Maps answers any search with exactly `places`, in this order. */
function go(
  name: string,
  places: Place[],
  then: FakeStep[] = [{ tools: [SOLVE] }],
  text = `Take me to ${name}`,
) {
  const maps = new FakeMapsAdapter({ places, matches: () => true });
  const script = [{ tools: [intent([], null, name), SEARCH] }, ...then];
  const env = planner({ maps, script });
  return { ...env, maps, text, response: env.run({ text }) };
}
const QUESTION = 'I could not find "the mall". Did you mean this place?';

it('measures as the app does', () => {
  for (const km of [299, 301, 999, 1_001]) {
    const metres = haversineMeters(GPS, at(km, 'X').location);
    expect(Math.abs(metres - km * 1000)).toBeLessThan(500);
  }
});

describe('a far place with exactly the typed name', () => {
  it('leaves the choice between the places around, and never reaches the model', async () => {
    const env = go('the mall', [THE_MALL, AVALON, TORBAY], [{ tools: askAll }]);
    const asked = expectKind(await env.response, 'clarification');
    expect(asked.question).toMatch(/^More than one verified place matches/);
    expect(asked.options.map(({ name }) => name)).toEqual(['Avalon Mall', 'Torbay Mall']);
    expect(toolCodes(asked)).toEqual(['record_intent:ok', 'search_places:ok', 'ask_user:ok']);
    expect(JSON.stringify(env.model.requests)).not.toContain('The Mall');
  });

  it('gives a question when a single other place is left, and a plan after the answer', async () => {
    const record = { tools: [intent([], null, 'the mall'), SEARCH] };
    const env = go('the mall', [THE_MALL, AVALON], [record, { tools: [SOLVE] }]);
    const asked = expectKind(await env.response, 'clarification');
    expect(asked.question).toBe(QUESTION);
    expect(asked.options.map(({ name }) => name)).toEqual(['Avalon Mall']);
    expect(env.model.requests).toHaveLength(1);
    expect(env.maps.calls.some(({ method }) => method === 'computeRoute')).toBe(false);

    const ref = asked.options[0]?.ref ?? '';
    const selections: Selection[] = [{ offerId: asked.offerId, slot: 'destination', ref }];
    const plan = expectKind(await env.run({ text: env.text, selections }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe('Avalon Mall');
  });

  it('changes nothing for a place around with exactly that name too', async () => {
    const near = at(3, 'The Mall', 'near');
    const plan = expectKind(await go('the mall', [THE_MALL, near]).response, 'plan');
    expect(plan.route.distanceMeters).toBeLessThan(10_000);
  });

  it('changes nothing when the far places have other names', async () => {
    const plan = expectKind(
      await go('the mall', [at(4_000, 'Mall of Elsewhere'), AVALON]).response,
      'plan',
    );
    expect(plan.stops.at(-1)?.name).toBe('Avalon Mall');
  });

  it.each([
    ['a place around that fits is needed', 301, 4_000, 'The Mall'],
    ['the far one is not far enough', 3, 999, 'The Mall'],
  ])('stays the destination: %s', async (_, nearKm, farKm, name) => {
    const places = [at(farKm, 'The Mall'), at(nearKm, 'Avalon Mall')];
    const plan = expectKind(await go('the mall', places).response, 'plan');
    expect(plan.stops.at(-1)?.name).toBe(name);
  });

  it('is dropped from 1,000 km, for a place within 300 km', async () => {
    const places = [at(1_001, 'The Mall'), at(299, 'Avalon Mall')];
    expect(expectKind(await go('the mall', places).response, 'clarification').question).toBe(
      QUESTION,
    );
  });

  it('is never dropped when the user picked it', async () => {
    const maps = new FakeMapsAdapter({ places: [THE_MALL, AVALON], matches: () => true });
    const script = [{ tools: [intent([], null, 'the mall'), SEARCH] }, { tools: [SOLVE] }];
    const env = planner({ maps, script });
    const destinationRef = env.refs.issuePlace(THE_MALL, SESSION);
    const answer = await env.run({ text: 'Take me to the mall', destinationRef });
    expect(expectKind(answer, 'plan').stops.at(-1)?.name).toBe('The Mall');
  });
});

describe('a far place that fits better than the only one left', () => {
  const SOFIA = at(4_000, 'Sofia Mall');
  const PARKING = at(3, 'Water Street Parking');

  it.each([
    ['', 'Take me to the mall'],
    [', also when the start has the words of the other', 'Take me from Water Street to the mall'],
  ])('gives a question instead of a plan%s', async (_, text) => {
    const record = { tools: [intent([], null, 'the mall'), SEARCH] };
    const env = go('the mall', [SOFIA, PARKING], [record, { tools: [SOLVE] }], text);
    const asked = expectKind(await env.response, 'clarification');
    expect(asked.question).toBe(QUESTION);
    expect(asked.options.map(({ name }) => name)).toEqual(['Water Street Parking']);
    expect(env.maps.calls.some(({ method }) => method === 'computeRoute')).toBe(false);

    const ref = asked.options[0]?.ref ?? '';
    const selections: Selection[] = [{ offerId: asked.offerId, slot: 'destination', ref }];
    const plan = expectKind(await env.run({ text, selections }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe('Water Street Parking');
  });

  it('counts the words of the whole request too', async () => {
    const text = 'Take me to the mall, the one in Sofia';
    const env = go('the mall', [SOFIA, AVALON], undefined, text);
    expect(expectKind(await env.response, 'clarification').question).toBe(QUESTION);
  });

  it.each([
    ['the university', at(4_000, 'University of Elsewhere'), 'Memorial University'],
    ['the mall', SOFIA, 'Avalon Mall'],
    ['the mall', SOFIA, 'The Mall'],
    ['Signal Hill', at(4_000, 'Signal Hill Park'), 'Signal Hill'],
  ])('changes nothing when the near one fits as well: %s', async (typed, far, near) => {
    const plan = expectKind(await go(typed, [far, at(5, near)]).response, 'plan');
    expect(plan.stops.at(-1)?.name).toBe(near);
  });

  it('leaves the choice between several as before', async () => {
    const places = [SOFIA, PARKING, at(4, 'Harbour Parking')];
    const env = go('the mall', places, [{ tools: askAll }]);
    const asked = expectKind(await env.response, 'clarification');
    expect(asked.question).toMatch(/^More than one verified place matches/);
    expect(asked.options).toHaveLength(2);
  });

  it('is not asked about a place that the user picked by hand', async () => {
    const maps = new FakeMapsAdapter({ places: [SOFIA, PARKING], matches: () => true });
    const script = [{ tools: [intent([], null, 'the mall'), SEARCH] }, { tools: [SOLVE] }];
    const env = planner({ maps, script });
    const destinationRef = env.refs.issuePlace(PARKING, SESSION);
    const answer = await env.run({ text: 'Take me to the mall', destinationRef });
    expect(expectKind(answer, 'plan').stops.at(-1)?.name).toBe('Water Street Parking');
  });
});

describe('a single place without the typed name', () => {
  it('is offered within 300 km', async () => {
    const asked = expectKind(
      await go('Avlaon Mall', [at(299, 'Avalon Mall')]).response,
      'clarification',
    );
    expect(asked.question).toBe('I could not find "Avlaon Mall". Did you mean this place?');
    expect(asked.options).toHaveLength(1);
    expect(asked.options[0]?.shortAddress).toBe('Avalon Mall Road');
  });

  it('is not offered farther away', async () => {
    const answer = await go('Avlaon Mall', [at(301, 'Avalon Mall')]).response;
    expect(expectKind(answer, 'cannot_plan')).toMatchObject({
      reason: 'no_verified_place',
      message: 'I could not find "Avlaon Mall". Check the name, or use Pick stops yourself.',
      suggestedQuery: 'Avlaon Mall',
    });
  });

  it('is no choice for the model: ask_user still needs two', async () => {
    const env = go('the mall', [AVALON], [{ tools: askAll }, { tools: [SOLVE] }]);
    expect(toolCodes(await env.response)).toContain('ask_user:invalid_arguments');
  });
});
