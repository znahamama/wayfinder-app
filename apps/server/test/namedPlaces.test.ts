// Places the user names in words: the start that is already set, and one particular stop. The first
// describe is the request of the M3a browser check. Names are the user's; every location is invented.
import { describe, expect, it } from 'vitest';
import { namedStart, startPhrase } from '../src/ai/grounding.js';
import type { FakeStep } from '../src/ai/model/fake.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { SEARCH, SESSION, SOLVE, expectKind, intent, planner, toolCodes } from './aiHelpers.js';
import { fakeClock } from './helpers.js';

const REQUEST =
  'trip from Memorial University to Avalon Mall, with a gas stop at Irving Oil on Freshwater Road.';

function place(id: string, name: string, address: string, at: number, type: string): Place {
  return {
    placeId: `ChIJfake_${id}`,
    name,
    shortAddress: `${address}, St. John's`,
    location: { lat: 47.57 - at / 1000, lng: -52.73 - at / 1000 },
    primaryType: type,
    types: [type],
    openNow: true,
    openingHours: null,
    accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    fuelTypes: null,
  };
}
const START = place('start', 'Memorial University', '1 Campus Way', 0, 'university');
const MALL = place('end', 'Avalon Mall', '48 Kenmount Rd', 20, 'shopping_mall');
const ESSO = place('esso', 'Esso', '37 Anderson Ave', 5, 'gas_station');
const OTHER_IRVING = place('irving2', 'Irving Oil', '52 Kenmount Rd', 18, 'gas_station');
const IRVING = place('irving1', 'Irving Oil', '172 Freshwater Rd', 14, 'gas_station');
const ESSO_ON_ROAD = place('esso2', 'Esso', '90 Freshwater Rd', 12, 'gas_station');
const CAFE = place('cafe', 'Kittiwake Coffee', '12 Elm Rd', 10, 'coffee_shop');
const ALL = [START, MALL, ESSO, OTHER_IRVING, IRVING];

const NAME = 'Irving Oil on Freshwater Road';
const gasAt = (place_query: string | null, strength = 'must') => ({
  category: 'fuel',
  strength,
  place_query,
});
const record = (stops: object[] = [gasAt(NAME)]) => intent([], null, 'Avalon Mall', { stops });
const GIVE_UP = { name: 'cannot_plan', input: { reason: 'needs_more_info' } };
const PLAN: FakeStep[] = [{ tools: [record(), SEARCH] }, { tools: [SOLVE] }];

/** Start and destination are picked by hand, as in the app. */
function setup(script: FakeStep[], places: readonly Place[] = ALL, clock = fakeClock()) {
  // Like a real search, it also returns places that only resemble the words.
  const maps = new FakeMapsAdapter({
    places,
    matches: (p, query) =>
      p.types?.[0] ===
      (query === 'Avalon Mall'
        ? 'shopping_mall'
        : /coffee/i.test(query)
          ? 'coffee_shop'
          : 'gas_station'),
  });
  const env = planner({ script, maps, clock });
  const pick = (p: Place) => env.refs.issuePlace(p, SESSION, { userText: p.name });
  const ask = (text = REQUEST, start = START, picked: string | null = pick(MALL)) =>
    env.run({
      text,
      origin: { kind: 'place', ref: pick(start) },
      destinationRef: picked ?? undefined,
    });
  const told = () => {
    const [block] = env.model.requests[0]?.messages[0]?.content ?? [];
    return JSON.parse(block?.type === 'text' ? block.text : '{}') as Record<string, unknown>;
  };
  return { ...env, maps, ask, told, pick };
}

describe('the request of the browser check', () => {
  it('plans over the Irving Oil that was named, not over a faster station', async () => {
    const { ask, told, maps } = setup(PLAN);
    const plan = expectKind(await ask(), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual(['Irving Oil', 'Avalon Mall']);
    const routes = maps.calls.flatMap((c) => (c.method === 'computeRoute' ? [c.args] : []));
    expect(routes.at(-1)?.intermediates).toEqual([{ placeId: IRVING.placeId }]);
    expect(plan.rejected).toEqual([]); // the other stations were never an answer to this
    expect(told()).toMatchObject({ user_request: REQUEST, selected_start: 'Memorial University' });
    expect(maps.calls).toContainEqual(
      expect.objectContaining({ args: expect.objectContaining({ query: NAME }) as unknown }),
    );
  });

  it('goes on when the model gives up because of the start, as it did', async () => {
    // Word for word what the real model called.
    const { ask } = setup([
      { tools: [record(), GIVE_UP] },
      { tools: [SEARCH] },
      { tools: [SOLVE] },
    ]);
    const answer = await ask();
    expect(toolCodes(answer)).toContain('cannot_plan:start_already_set');
    expect(expectKind(answer, 'plan').stops[0]?.name).toBe('Irving Oil');
  });

  it('asks about the very stop when it cannot be verified, and plans nothing', async () => {
    const { ask, proposals } = setup(PLAN, [START, MALL, ESSO, OTHER_IRVING]);
    const answer = expectKind(await ask(), 'cannot_plan');
    expect(answer.message).toBe(
      `I could not verify "${NAME}" on the way (Gas station). Check its name or road, or ask for this kind of stop without a name.`,
    );
    expect(answer.reason).toBe('no_verified_place');
    expect(JSON.stringify(proposals)).not.toContain('planDigest');
  });
});

describe('a named stop', () => {
  it('is not replaced by an Esso on that road or an Irving on another one', async () => {
    const { ask, maps } = setup(PLAN, [START, MALL, ESSO_ON_ROAD, OTHER_IRVING]);
    const answer = expectKind(await ask(), 'cannot_plan');
    expect(answer.message).toContain(`I could not verify "${NAME}"`);
    expect(maps.calls.filter(({ method }) => method === 'computeMatrix')).toEqual([]);
  });

  // Until now a name worked for gas stations only. The other kinds are in namedStops.test.ts.
  it.each(['must', 'prefer'])('may be of any kind (%s)', async (strength) => {
    const text = 'trip to Avalon Mall, with a stop at Kittiwake Coffee on Elm Road';
    const stop = { category: 'coffee', strength, place_query: 'Kittiwake Coffee on Elm Road' };
    const script = [{ tools: [record([stop]), SEARCH] }, { tools: [SOLVE] }];
    const plan = expectKind(await setup(script, [START, MALL, CAFE]).ask(text), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual(['Kittiwake Coffee', 'Avalon Mall']);
  });

  it('of another kind is planned next to a named gas station', async () => {
    const text = `${REQUEST} Then Kittiwake Coffee.`;
    const coffee = { category: 'coffee', strength: 'must', place_query: 'Kittiwake Coffee' };
    const stops = intent([], null, 'Avalon Mall', {
      stops: [gasAt(NAME), coffee],
      order_fixed: true,
    });
    const script = [{ tools: [stops, SEARCH] }, { tools: [SOLVE] }];
    const plan = expectKind(await setup(script, [...ALL, CAFE]).ask(text), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual([
      'Irving Oil',
      'Kittiwake Coffee',
      'Avalon Mall',
    ]);
  });

  it('that is only a kind, as in "coffee shop", goes back to the model', async () => {
    const text = 'trip to Avalon Mall, with a stop at a coffee shop';
    const coffee = (place_query: string | null) =>
      record([{ category: 'coffee', strength: 'must', place_query }]);
    const script = [
      { tools: [coffee('coffee shop')] },
      { tools: [coffee(null), SEARCH] },
      { tools: [SOLVE] },
    ];
    const answer = await setup(script, [...ALL, CAFE]).ask(text);
    expect(toolCodes(answer)[0]).toBe('record_intent:kind_as_place');
    expect(expectKind(answer, 'plan').stops[0]?.name).toBe('Kittiwake Coffee');
  });

  it('that is optional is left out, and the plan says so', async () => {
    const script = [{ tools: [record([gasAt(NAME, 'prefer')]), SEARCH] }, { tools: [SOLVE] }];
    const plan = expectKind(await setup(script, [START, MALL, ESSO]).ask(), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual(['Avalon Mall']);
    expect(plan.constraintSummary[0]).toMatchObject({ kind: 'stop', status: 'not_satisfied' });
  });

  it('must be in the words of the user', async () => {
    const script = [{ tools: [record([gasAt('Esso on Anderson Avenue')])] }, { tools: [GIVE_UP] }];
    const { ask, maps } = setup([...script, { tools: [GIVE_UP] }]);
    expect(toolCodes(await ask())[0]).toBe('record_intent:ungrounded_query');
    expect(maps.calls).toEqual([]);
  });

  it('is any of the kind when only the kind was said', async () => {
    const text = 'trip to Avalon Mall, with a stop at a gas station';
    const script = [{ tools: [record([gasAt('gas station')]), SEARCH] }, { tools: [SOLVE] }];
    const plan = expectKind(await setup(script).ask(text), 'plan');
    expect(plan.stops).toHaveLength(2);
    expect(plan.rejected.length).toBeGreaterThan(0);
  });

  it('is not planned next to another stop of its kind', async () => {
    const stops = [gasAt(NAME), gasAt(null)];
    const answer = await setup([{ tools: [record(stops), SEARCH] }, { tools: [SOLVE] }]).ask();
    expect(expectKind(answer, 'cannot_plan').message).toContain('only one stop of a kind');
  });
});

describe('a start in the text', () => {
  it.each([
    ['from Memorial University to Avalon Mall', 'Memorial University'],
    ['To Avalon Mall from the memorial university.', 'memorial university'],
    ["from St. John's Airport, then the mall", "St. John's Airport"],
    ['from MUN campus to Avalon Mall', 'MUN campus'],
    ["I'm at Memorial University. Take me to Avalon Mall", 'Memorial University'],
    ['I’m at the memorial university, take me to Avalon Mall', 'memorial university'],
    ['Im at Memorial University and need to get to Avalon Mall', 'Memorial University'],
    ['Hi, I am at Memorial University, Avalon Mall please', 'Memorial University'],
    ['Avalon Mall please, I am currently at MUN campus', 'MUN campus'],
    ["We're at Memorial University, take us to Avalon Mall", 'Memorial University'],
    ["I'm in Memorial University now, Avalon Mall", 'Memorial University'],
    ["Starting at St. John's Airport, take me to the mall", "St. John's Airport"],
    ['a trip starting from Memorial University to Avalon Mall', 'Memorial University'],
    ['Leaving Memorial University, going to Avalon Mall', 'Memorial University'],
    ["I'm leaving Memorial University for Avalon Mall", 'Memorial University'],
    ['Leaving from Memorial University to Avalon Mall', 'Memorial University'],
  ])('is settled when it is the one that is set: %s', (text, words) => {
    expect(namedStart(text, ['Memorial University', "St. John's Airport", 'MUN campus'])).toBe(
      words,
    );
  });

  it.each([
    'from Memorial University Signal Hill Campus to Avalon Mall',
    'from Avalon Mall to Memorial University',
    'from the airport to Avalon Mall',
    'to Memorial University',
    'Meet me at Memorial University',
    'I need to be at Memorial University by 5',
    "I'll be at Memorial University",
    'I have to be at Memorial University, stop for gas',
    "I'm at Memorial University by 5, stop for gas",
    "I'm at Memorial University at 5",
    "I'm not at Memorial University, take me to Avalon Mall",
    'I was at Memorial University, take me to Avalon Mall',
    'We were at Memorial University, take us to Avalon Mall',
    "Stop for gas when I'm at Memorial University",
    'She is at Memorial University, take me to Avalon Mall',
    'My brother is leaving Memorial University, take me to Avalon Mall',
    'Stop at Memorial University',
    'in Memorial University',
    "I'm at Memorial University Signal Hill Campus, take me to Avalon Mall",
    'Leaving Memorial University Residence, take me to Avalon Mall',
    "I'm at Avalon Mall, take me to Memorial University",
    'Take me home before leaving Memorial University',
  ])('is not when it is another place: %s', (text) => {
    expect(namedStart(text, ['Memorial University'])).toBeUndefined();
  });

  it.each(["I'm at Memorial University. Take me", 'Leaving Memorial University, take me'])(
    'reaches the model as the settled start: %s',
    async (words) => {
      const text = `${words} to Avalon Mall, with a gas stop at ${NAME}.`;
      const { ask, told } = setup(PLAN);
      expect(expectKind(await ask(text), 'plan').stops[0]?.name).toBe('Irving Oil');
      expect(told()).toMatchObject({ selected_start: 'Memorial University' });
      const other = setup([{ tools: [record(), GIVE_UP] }, { tools: [GIVE_UP] }]);
      const answer = expectKind(await other.ask(text, ESSO), 'cannot_plan');
      expect(answer.message).toBe(
        'Say where you want to go. Leave the start out of the sentence: it is already set under From.',
      );
      expect(other.told()).not.toHaveProperty('selected_start');
    },
  );

  it('still asks when another start is set', async () => {
    const { ask, told } = setup([{ tools: [record(), GIVE_UP] }, { tools: [GIVE_UP] }]);
    expect(expectKind(await ask(REQUEST, ESSO), 'cannot_plan').reason).toBe('needs_more_info');
    expect(told()).not.toHaveProperty('selected_start');
  });

  // The user has set the start by hand, and the words for it cannot be read: this ended here for ever.
  it.each([
    'Setting out at Puffin Hall, get me to Avalon Mall',
    'Je pars de Puffin Hall, je veux aller à Avalon Mall',
    'Take me to Avalon Mall',
  ])('is no question when the user has set one: %s', async (text) => {
    expect(startPhrase(text)).toBeUndefined();
    const { ask, told, resultsBefore } = setup([
      { tools: [GIVE_UP] },
      { tools: [intent([], null, 'Avalon Mall'), SEARCH] },
      { tools: [SOLVE] },
    ]);
    const plan = expectKind(await ask(text, ESSO), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual(['Avalon Mall']);
    expect(told()).not.toHaveProperty('selected_start');
    expect(resultsBefore(1)[0]).toMatchObject({
      code: 'start_already_set',
      message: expect.stringMatching(
        /settled: they are neither a stop nor the destination/,
      ) as string,
    });
  });

  it('is said only once, so a request without a destination ends', async () => {
    const { ask } = setup([{ tools: [GIVE_UP] }, { tools: [GIVE_UP] }]);
    const answer = await ask('a trip from Memorial University');
    expect(expectKind(answer, 'cannot_plan').reason).toBe('needs_more_info');
  });
});

describe('the destination picked by hand', () => {
  const FAR = { ...MALL, placeId: 'ChIJfake_far', location: { lat: 47.4, lng: -52.9 } };

  it('settles a tie', async () => {
    const plan = expectKind(await setup(PLAN, [FAR, ...ALL]).ask(), 'plan');
    expect(plan.route.waypoints.at(-1)).toMatchObject(MALL.location);
  });

  it('gives way to another one in the words', async () => {
    const { ask } = setup(PLAN, [...ALL.filter((p) => p !== MALL), FAR]);
    const plan = expectKind(await ask(), 'plan');
    expect(plan.route.waypoints.at(-1)).toMatchObject(FAR.location);
  });

  // Refs of the wrong shape are dropped by the request schema: see aiEndpoint.
  it.each(['of another session', 'that has expired', 'of a route', 'that never existed'])(
    'is ignored without a word when it is a ref %s',
    async (which) => {
      const clock = fakeClock();
      const env = setup(PLAN, [FAR, ...ALL], clock);
      const bad: Record<string, () => string> = {
        'of another session': () => env.refs.issuePlace(MALL, 'session-b'),
        'that has expired': () => {
          const ref = env.pick(MALL);
          clock.advance(31 * 60_000);
          return ref;
        },
        'of a route': () => `rt_${'x'.repeat(22)}`,
        'that never existed': () => `pl_${'x'.repeat(22)}`,
      };
      const ref = bad[which]?.() ?? '';
      const answer = await env.ask(REQUEST, START, ref);
      const without = await setup(PLAN, [FAR, ...ALL]).ask(REQUEST, START, null);
      // Two malls of one name: without a valid pick nothing settles the tie.
      expect(toolCodes(answer)).toEqual(toolCodes(without));
      expect(toolCodes(answer)).toContain('solve_constraints:ambiguous_destination');
      expect(answer.kind).toBe(without.kind);
      expect('message' in answer && answer.message).toBe('message' in without && without.message);
      expect(JSON.stringify(answer)).not.toContain(ref);
      expect(JSON.stringify(env.model.requests)).not.toContain(ref);
    },
  );

  it('never reaches the model', async () => {
    const { ask, pick, model } = setup(PLAN, [FAR, ...ALL]);
    const ref = pick(MALL);
    expectKind(await ask(REQUEST, START, ref), 'plan');
    expect(model.requests).toHaveLength(2);
    expect(JSON.stringify(model.requests)).not.toContain(ref);
  });
});
