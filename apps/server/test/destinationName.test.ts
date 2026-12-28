// [DEST-1] A destination the user named is never swapped for another place, and what they called it
// is stored only for a place it is true for. Every place is invented, also under a real name.
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfirmProposalResponse, PlanTurnResponse, type Selection } from '@wayfinder/shared';
import { destinationNameWords, hasWords } from '../src/ai/grounding.js';
import { FakeModelAdapter, type FakeStep, type SeenCandidate } from '../src/ai/model/fake.js';
import { longDriveNote, planExplanation } from '../src/ai/templates.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import {
  SEARCH,
  SESSION,
  SOLVE,
  TIME_ZONE,
  expectKind,
  intent,
  planner,
  toolCodes,
} from './aiHelpers.js';
import { GPS, buildApp, fakeClock, newSession, ownerDb, resetDb } from './helpers.js';
import { confirm } from './tripHelpers.js';

let placed = 0;
const place = (name: string, address = 'Torbay Rd', extra: Partial<Place> = {}): Place => {
  placed += 1;
  return {
    placeId: `ChIJfake_d${placed}`,
    name,
    shortAddress: `${address}, St. John's`,
    location: { lat: 47.55 + (placed % 40) / 100, lng: -52.75 },
    types: ['point_of_interest'],
    openNow: null,
    openingHours: null,
    accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    fuelTypes: null,
    ...extra,
  };
};
const TORBAY = place('Torbay Road Mall');
const AVALON = place('Avalon Mall', 'Kenmount Rd');
const VILLAGE = place('Village Mall', 'Topsail Rd');
const MALLS = [TORBAY, AVALON, VILLAGE];

const askAll = (seen: SeenCandidate[]) => [
  { name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } },
];
/** A turn in which maps answers any search with exactly `places`. */
function go(
  destination: string,
  places: Place[],
  script: FakeStep[] = [
    { tools: [intent([], null, destination), SEARCH] },
    { tools: [SOLVE] },
    { tools: askAll },
  ],
) {
  const maps = new FakeMapsAdapter({ places, matches: () => true });
  const text = `Take me to ${destination}`;
  const env = planner({ maps, script });
  return { ...env, maps, text, response: env.run({ text }) };
}
/** The question about the only place found, which does not have the name. Nothing is planned. */
const expectOnly = (answer: PlanTurnResponse, name: string, place: Place) => {
  const asked = expectKind(answer, 'clarification');
  expect(asked.question).toBe(`I could not find "${name}". Did you mean this place?`);
  expect(asked.options.map((option) => [option.name, option.shortAddress])).toEqual([
    [place.name, place.shortAddress],
  ]);
  return asked;
};
const routes = (maps: FakeMapsAdapter) =>
  maps.calls.filter(({ method }) => method === 'computeRoute');

describe('the words that name a destination', () => {
  it.each([
    ['Zzqqxx Mall', ['zzqqxx', 'mall']],
    ['Signal Hill Hotel', ['signal', 'hill', 'hotel']],
    ['the Avalon Mall by 4:30', ['avalon', 'mall']],
    ['Foghorn gas station', ['foghorn']],
    ['48 Kenmount Road', ['48', 'kenmount', 'rd']],
    ["St. John's airport", ['st', 'johns', 'airport']],
    ['Avalon Mall, Newfoundland, Canada', ['avalon', 'mall']],
    ['Labrador City', ['labrador', 'city']],
  ])('of %j are %j', (query, words) => expect(destinationNameWords(query)).toEqual(words));

  it.each([
    ...['the supermarket', 'a gas station', 'the airport', 'the mall', 'the train station'],
    ...['the shopping centre', 'the shopping center', 'the theatre', 'the theater'],
  ])('are none when it is only a kind of place: %s', (query) =>
    expect(destinationNameWords(query)).toEqual([]),
  );

  it.each([
    ['McDonalds', "McDonald's"],
    ["McDonald's", 'McDonalds'],
    ['St Johns airport', "St. John's International Airport"],
    ['Saint Clares Hospital', "St. Clare's Mercy Hospital"],
    ['Health Sciences Center', 'Health Sciences Centre'],
    ['Health Sciences Centre', 'Health Sciences Center'],
    ['Arts Theater', 'Arts Theatre'],
    ['Mt Pearl Square', 'Mount Pearl Sq'],
    ['10 Elizabeth Avenue', '10 Elizabeth Ave'],
    ['3 Hamlyn Dr', '3 Hamlyn Drive'],
    ['Cafe Montreal', 'Café Montréal'],
  ])('match another spelling: %s is %s', (query, name) =>
    expect(hasWords({ name }, destinationNameWords(query))).toBe(true),
  );
});

describe('a named destination', () => {
  it.each([
    ['Avalon Mall', 'Avalon Mall'],
    ['Signal Hill', 'Signal Hill National Historic Site'],
    ['the airport', "St. John's International Airport"],
    ['St Johns airport', "St. John's International Airport"],
    ['Memorial University', 'Memorial University of Newfoundland'],
    ['Health Sciences Centre', 'General Hospital, Health Sciences Centre'],
    ['The Rooms', 'The Rooms'],
    ['48 Kenmount Road', '48 Kenmount Rd'],
    ['the supermarket', 'Capelin Foods'],
  ])('still plans: %s', async (query, name) => {
    const plan = expectKind(await go(query, [place(name)]).response, 'plan');
    expect(plan.stops.map((stop) => stop.name)).toEqual([name]);
  });

  it('is a question when none of several places has all its words', async () => {
    const { response, maps, model } = go('Zzqqxx Mall', MALLS);
    const asked = expectKind(await response, 'clarification');
    expect(asked.question).toBe('I could not find "Zzqqxx Mall". Did you mean one of these?');
    expect(asked.options.map(({ name }) => name)).toEqual(MALLS.map(({ name }) => name));
    expect(model.requests).toHaveLength(1);
    expect(routes(maps)).toEqual([]);
  });

  it('is a question about the only place when it lacks one of its words', async () => {
    const { response, maps, model } = go('Avalon Mal', [AVALON]);
    expectOnly(await response, 'Avalon Mal', AVALON);
    expect(model.requests).toHaveLength(1);
    expect(routes(maps)).toEqual([]);
  });

  it('counts two entries for one place as one', async () => {
    const twin = { ...AVALON, placeId: 'ChIJfake_twin' };
    const answer = expectOnly(
      await go('Zzqqxx Mall', [AVALON, twin]).response,
      'Zzqqxx Mall',
      AVALON,
    );
    expect(answer.trace.merged_duplicates).toBe(1);
  });

  it('beside a kind is not the place without it', async () => {
    const hill = place('Signal Hill');
    expectOnly(await go('Signal Hill Hotel', [hill]).response, 'Signal Hill Hotel', hill);
  });

  it('offers only places with all its words when some have them', async () => {
    const other = place('Avalon Mall', 'Elsewhere');
    const { response, maps } = go(
      'Avalon Mall',
      [VILLAGE, AVALON, other],
      [
        { tools: [intent([], null, 'Avalon Mall'), SEARCH] },
        { tools: (seen) => askAll(seen.filter(({ name }) => name === 'Avalon Mall')) },
      ],
    );
    const asked = expectKind(await response, 'clarification');
    expect(asked.question).toMatch(/^More than one verified place matches/);
    expect(asked.options).toHaveLength(2);
    expect(routes(maps)).toEqual([]);
  });

  it.each([
    ['ask_user', { name: 'ask_user', input: { option_refs: [] } }],
    ['cannot_plan', { name: 'cannot_plan', input: { reason: 'unsupported_request' } }],
    ['solve_constraints', SOLVE],
  ])('is answered by the server, also when the model calls %s with the search', async (_, call) => {
    const { response } = go('Zzqqxx Mall', MALLS, [
      { tools: [intent([], null, 'Zzqqxx Mall'), SEARCH, call] },
    ]);
    const asked = await response;
    expect(expectKind(asked, 'clarification').question).toContain('I could not find');
    expect(toolCodes(asked)).toEqual(['record_intent:ok', 'search_places:ok']);
  });

  it('is not questioned again after a choice, even when the model searches again', async () => {
    const first = { tools: [intent([], null, 'Zzqqxx Mall'), SEARCH] };
    const { response, run, text } = go('Zzqqxx Mall', MALLS, [first, first, { tools: [SOLVE] }]);
    const { offerId, options } = expectKind(await response, 'clarification');
    const ref = options[2]?.ref ?? '';
    const selections: Selection[] = [{ offerId, slot: 'destination', ref }];
    const plan = expectKind(await run({ text, selections }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe('Village Mall');
  });

  it('is not questioned when the place was picked by hand', async () => {
    const campus = place('Memorial University');
    const maps = new FakeMapsAdapter({ places: [campus, VILLAGE], matches: () => true });
    const script = [{ tools: [intent([], null, 'MUN'), SEARCH] }, { tools: [SOLVE] }];
    const env = planner({ maps, script });
    const destinationRef = env.refs.issuePlace(campus, SESSION);
    const plan = expectKind(await env.run({ text: 'Take me to MUN', destinationRef }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe('Memorial University');
  });
});

describe('the label that is stored', () => {
  beforeEach(resetDb);

  /** Asks, picks the option called `name`, confirms, and reads what was saved and is listed. */
  async function saved(destination: string, places: Place[], name: string, address: string) {
    const record = intent([], null, destination);
    const model = new FakeModelAdapter([
      { tools: [record, SEARCH] },
      ...(address === '' ? [] : [{ tools: askAll }]),
      { tools: [record, SOLVE] },
    ]);
    const maps = new FakeMapsAdapter({ places, matches: () => true });
    const session = await newSession(buildApp({ maps, model, clock: fakeClock() }));
    const body = { text: `Take me to ${destination}`, origin: GPS };
    const ask = async (more: object = {}) =>
      PlanTurnResponse.parse((await session.post('/ai/plan-turn', { ...body, ...more })).body);
    const asked = expectKind(await ask(), 'clarification');
    const pick = asked.options.find(
      (option) => option.name === name && option.shortAddress?.startsWith(address),
    );
    const selections = [{ offerId: asked.offerId, slot: 'destination', ref: pick?.ref }];
    const plan = expectKind(await ask({ selections }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe(name);
    const { tripId } = ConfirmProposalResponse.parse((await confirm(session, plan)).body);
    const stops = await ownerDb.stop.findMany({ where: { tripId } });
    const list = (await session.get('/trips')).body as {
      trips: { destinationLabel: string; destinationName: string | null }[];
    };
    const { payload } = await ownerDb.proposal.findUniqueOrThrow({
      where: { id: plan.proposalId },
    });
    return {
      question: asked.question,
      stored: stops.map(({ userLabel }) => userLabel),
      listed: list.trips.map(({ destinationLabel }) => destinationLabel),
      names: list.trips.map(({ destinationName }) => destinationName),
      // The name in the list is fetched for the answer (UX-03). Everything else is stored.
      everything: JSON.stringify([
        stops,
        list.trips.map(({ destinationName: _, ...trip }) => trip),
        payload,
      ]),
      list: JSON.stringify(list),
    };
  }

  it('is "Destination" for a place without the words of the user', async () => {
    const trip = await saved('Zzqqxx Mall', MALLS, 'Torbay Road Mall', '');
    expect(trip.question).toContain('I could not find "Zzqqxx Mall"');
    expect(trip.stored).toEqual(['Destination']);
    expect(trip.listed).toEqual(['Destination']);
    // Neither the words that are not true for it, nor the provider's name (D15).
    expect(trip.everything).not.toMatch(/Zzqqxx|Torbay/);
    expect(trip.list).not.toContain('Zzqqxx');
    expect(trip.names).toEqual(['Torbay Road Mall']);
  });

  it('is the phrase of the user when they settle a tie between places that have it', async () => {
    const twins = [AVALON, place('Avalon Mall', 'Elsewhere')];
    const trip = await saved('avalon mall', twins, 'Avalon Mall', 'Elsewhere');
    expect(trip.question).toMatch(/^More than one verified place matches/);
    expect(trip.stored).toEqual(['avalon mall']);
    expect(trip.listed).toEqual(['avalon mall']);
  });
});

describe('a long drive', () => {
  const NARNIA = 'This is a long drive: 2,635 km, 35 h 15 min. Check that it is the right place.';

  it('is pointed out from 3 hours of driving', () => {
    const distanceMeters = 2_635_040;
    expect(longDriveNote({ drivingSeconds: 126_900, distanceMeters })).toEqual([NARNIA]);
    expect(longDriveNote({ drivingSeconds: 10_800, distanceMeters })).toHaveLength(1);
    expect(longDriveNote({ drivingSeconds: 10_799, distanceMeters })).toEqual([]);
  });

  it.each([
    [119, '119 minutes'],
    [120, '2 hours'],
    [2115, '35 hours 15 minutes'],
  ])('of %d minutes is explained as %s', (total, words) => {
    const departMs = Date.parse('2026-12-21T22:52:00.000Z'); // Monday, 7:22 PM NT
    const drivingSeconds = total * 60;
    const arrivalMs = departMs + drivingSeconds * 1000;
    const trip = { stops: [], visits: [], timeZone: TIME_ZONE };
    const said = planExplanation({ ...trip, drivingSeconds, departMs, arrivalMs });
    expect(said).toContain(`Driving time is about ${words}.`);
    if (total === 2115) expect(said).toContain('Estimated arrival is Wed 6:37 AM NT.');
  });

  /** Two stations: `direct` is on the way and very slow, `around` is farther and less slow. */
  const slowTrip = (
    extra: Record<string, unknown> = {},
    text = 'Take me to Puffin Plaza and get gas',
  ) => {
    const at = (id: string, lat: number, type: string, name: string) =>
      place(name, 'Quay', {
        placeId: `ChIJfake_${id}`,
        location: { lat, lng: -52.742 },
        primaryType: type,
        types: [type],
      });
    const maps = new FakeMapsAdapter({
      places: [
        at('end', 47.56, 'shopping_mall', 'Puffin Plaza'),
        at('direct', 47.565, 'gas_station', 'Iceberg Fuels'),
        at('around', 47.6, 'gas_station', 'Foghorn Gas'),
      ],
    });
    maps.routeSlowdown = ({ intermediates }) =>
      JSON.stringify(intermediates).includes('direct') ? 400 : 25;
    const script = [
      { tools: [intent(['fuel'], null, undefined, extra), SEARCH] },
      { tools: [SOLVE] },
    ];
    const env = planner({ maps, script });
    return { ...env, response: env.run({ text }) };
  };
  const long = (notes: string[]) => notes.filter((note) => note.startsWith('This is a long drive'));

  it('is described again when another plan comes first', async () => {
    const { response, again } = slowTrip();
    const first = expectKind(await response, 'plan');
    const second = await again(first.solveId, 'shortest_distance');
    if (second.kind !== 'plan') throw new Error(second.kind);
    expect(second.stops[0]?.name).not.toBe(first.stops[0]?.name);
    for (const plan of [first, second]) {
      const { drivingSeconds } = plan.timing;
      const { distanceMeters } = plan.route;
      expect(long(plan.notes)).toEqual(longDriveNote({ drivingSeconds, distanceMeters }));
      expect(long(plan.notes)).toHaveLength(1);
    }
    expect(long(second.notes)).not.toEqual(long(first.notes));
  });

  it('is pointed out for the first option when no plan fits', async () => {
    const by = { arrival_within: { amount: 20, unit: 'minutes' }, deadline_strength: 'must' };
    const { response } = slowTrip(by, 'Take me to Puffin Plaza in 20 minutes and get gas');
    const none = expectKind(await response, 'no_feasible_plan');
    expect(none.options.length).toBeGreaterThan(0);
    expect(long(none.notes)).toHaveLength(1);
  });
});

describe('[CP4 F02] a kind of stop beside a name', () => {
  const typed = (name: string, type: string) =>
    place(name, 'Torbay Rd', { primaryType: type, types: [type, 'point_of_interest'] });
  const PLAZA = typed('Puffin Plaza Mall', 'shopping_mall');
  /** The request `text`, for which the model records `recorded` and maps finds `places`. */
  const ask = (text: string, recorded: string, places: Place[]) => {
    const maps = new FakeMapsAdapter({ places, matches: () => true });
    const script = [
      { tools: [intent([], null, recorded), SEARCH] },
      { tools: [SOLVE] },
      { tools: askAll },
    ];
    return planner({ maps, script }).run({ text });
  };
  const goal = async (...args: Parameters<typeof ask>) =>
    expectKind(await ask(...args), 'plan').stops.at(-1)?.name;

  it.each([
    'Puffin Plaza Pharmacy',
    'Puffin Plaza Drug Store',
    'Puffin Plaza Cafe',
    'Puffin Plaza Coffee Shop',
    'Puffin Plaza Restaurant',
    'Puffin Plaza Gas Station',
    'Puffin Plaza Supermarket',
    'Puffin Plaza ATM',
    'puffin plaza parking',
  ])('is not the mall of that name: %s', async (name) => {
    const text = `Drive to ${name}`;
    expectOnly(await ask(text, name, [PLAZA]), name, PLAZA);
    const other = typed('Puffin Plaza Tower', 'point_of_interest');
    const asked = expectKind(await ask(text, name, [PLAZA, other]), 'clarification');
    expect(asked.question).toBe(`I could not find "${name}". Did you mean one of these?`);
  });

  it.each([
    ['Shell gas station', typed('Shell', 'gas_station')],
    ['Barnacle pharmacy', typed('Barnacle Drug Mart', 'drugstore')],
    ['Kittiwake cafe', typed('Kittiwake', 'coffee_shop')],
    ['Razorbill restaurant', typed('Razorbill Grill', 'restaurant')],
    ['Capelin supermarket', typed('Capelin Foods', 'grocery_store')],
    ['Puffin Plaza Pharmacy', typed('Puffin Plaza Pharmacy', 'store')],
    ['Puffin Plaza Café', typed('Cafe Puffin Plaza', 'store')],
  ])('is found by its category or its name: %s', async (name, there) => {
    expect(await goal(`Take me to ${name}`, name, [PLAZA, there])).toBe(there.name);
  });

  it('is not needed when the destination is only a kind', async () => {
    const pharmacy = typed('Barnacle Drugs', 'store');
    expect(await goal('Take me to the pharmacy', 'the pharmacy', [pharmacy])).toBe(pharmacy.name);
  });

  it.each([
    ['Take me to Ghost Plaza Mall', 'Plaza Mall'],
    ['Ghost Plaza Mall', 'Plaza Mall'],
    ['Take me to Ghost Plaza Mall', 'Mall'],
    ['Take me to Grand Ghost Puffin Plaza', 'Puffin Plaza'],
    ['Take me to Puffin Plaza Ghost Tower', 'Puffin Plaza'],
    ['Take me to Puffin Plaza Pharmacy', 'Puffin Plaza'],
    ['Take me to the Ghost Plaza Mall, please', 'Plaza Mall'],
  ])('a name that was cut short is not another place: %s as %s', async (text, recorded) => {
    const full = /(?:Grand |Ghost |Puffin )[^,]*/.exec(text)?.[0] ?? '';
    expectOnly(await ask(text, recorded, [PLAZA]), full, PLAZA);
  });

  it.each([
    ['TAKE ME TO THE AVALON MALL FAST', 'AVALON MALL'],
    ['TAKE ME TO THE AVALON MALL FAST', 'Avalon Mall'],
    ['GO AVALON MALL QUICK RUN 123', 'AVALON MALL'],
  ])('capital letters say nothing where there are no others: %s', async (text, recorded) => {
    expect(await goal(text, recorded, [AVALON, VILLAGE])).toBe('Avalon Mall');
  });

  it.each([
    ['Take me to Avalon Mall Coffee on the way', 'coffee', 'cafe'],
    ['Take me to Avalon Mall Coffee Shop on the way', 'coffee', 'cafe'],
    ['Take me to Avalon Mall Gas Station on the way', 'fuel', 'gas_station'],
    ['Pharmacy Avalon Mall', 'pharmacy', 'pharmacy'],
  ])('a word for a recorded stop is not part of the name: %s', async (text, category, type) => {
    const stop = typed('Kittiwake', type);
    const maps = new FakeMapsAdapter({ places: [AVALON, stop], matches: () => true });
    const script = [
      { tools: [intent([category], null, 'Avalon Mall'), SEARCH] },
      { tools: [SOLVE] },
    ];
    const plan = expectKind(await planner({ maps, script }).run({ text }), 'plan');
    expect(plan.stops.map(({ name }) => name)).toEqual(['Kittiwake', 'Avalon Mall']);
  });

  it('a word for a kind of stop that was not recorded still is', async () => {
    const text = 'Take me to Avalon Mall Coffee on the way';
    expectOnly(await ask(text, 'Avalon Mall', [AVALON]), 'Avalon Mall Coffee', AVALON);
  });

  it('a name that was cut short still finds its own place', async () => {
    const ghost = typed('Ghost Plaza Mall', 'shopping_mall');
    expect(await goal('Take me to Ghost Plaza Mall', 'Plaza Mall', [PLAZA, ghost])).toBe(
      ghost.name,
    );
  });

  it.each([
    'Visit Puffin Plaza',
    'Please Navigate to Puffin Plaza',
    'Hi, Puffin Plaza Please',
    'Head to Puffin Plaza ASAP',
    "I'm late. Puffin Plaza Tomorrow",
    'Puffin Plaza Thanks',
    'Puffin Plaza, Thanks',
    "Puffin Plaza I'll be late",
    'Puffin Plaza Friday',
    'Puffin Plaza Canada',
    'Ghost, Puffin Plaza',
    'I am at Ghost. Puffin Plaza now',
    'From Ghost to Puffin Plaza',
    'Puffin Plaza via Ghost',
    'Ghost\nPuffin Plaza\nThanks',
    'Take Me To Puffin Plaza And Hurry',
    'Take me to Puffin Plaza http://Evil.example/X',
    'Take me to Puffin Plaza 47.12345 / -52.12345',
    'Is Ghost Puffin Plaza open? Take me to Puffin Plaza',
    'Get gas at Puffin Plaza Gas, then go to Puffin Plaza',
    // The disclosed limit: lower case does not show where a name begins.
    'take me to ghost puffin plaza',
  ])('ordinary words around the name change nothing: %s', async (text) =>
    expect(await goal(text, 'Puffin Plaza', [PLAZA])).toBe(PLAZA.name),
  );

  const AIRPORT = place("St. John's International Airport", 'World Pkwy');
  it.each([
    ['Airport Pharmacy', AIRPORT],
    ['Airport Pharmacy', typed('Barnacle Drugs', 'pharmacy')],
    ['University Pharmacy', place('Memorial University')],
    ['University Pharmacy', typed('Barnacle Drugs', 'pharmacy')],
  ])('[R02] a kind of place with a kind of stop is a name: %s is not %o', async (name, other) => {
    expectOnly(await ask(`Take me to ${name}`, name, [other]), name, other);
  });

  it.each([
    ['Airport Pharmacy', typed('Airport Pharmacy', 'store')],
    ['University Pharmacy', typed('University Drug Mart', 'pharmacy')],
    ['the airport', AIRPORT],
    ['the pharmacy', typed('Barnacle Drugs', 'pharmacy')],
    // Not a name: another word stands between the two.
    ['the pharmacy near the airport', typed('Barnacle Drugs', 'pharmacy')],
  ])('[R02] %s is found', async (name, there) =>
    expect(await goal(`Take me to ${name}`, name, [there])).toBe(there.name),
  );

  it('[R02] a stop that is mentioned elsewhere leaves its word in the name', async () => {
    const drugs = typed('Barnacle Drugs', 'pharmacy');
    const run = (places: Place[]) => {
      const maps = new FakeMapsAdapter({ places, matches: () => true });
      const script = [
        { tools: [intent(['pharmacy'], null, 'Puffin Plaza'), SEARCH] },
        { tools: [SOLVE] },
      ];
      return planner({ maps, script }).run({
        text: 'Stop at a pharmacy, then Puffin Plaza Pharmacy',
      });
    };
    const asked = expectKind(await run([PLAZA, drugs]), 'clarification');
    expect(asked.question).toContain('I could not find "Puffin Plaza Pharmacy".');
    const there = typed('Puffin Plaza Pharmacy', 'pharmacy');
    const plan = expectKind(await run([PLAZA, there, drugs]), 'plan');
    expect(plan.stops.at(-1)?.name).toBe(there.name);
  });

  it.each([
    'Locate Avalon Mall',
    'Visiting Avalon Mall today',
    'Kindly Locate The Avalon Mall',
    'Take me to Avalon Mall ETA',
    'Take me to Avalon Mall Fastest Route',
    'Take me to Avalon Mall Directions',
    'Take me to Avalon Mall Right Now',
    'Locate Avalon Mall Right Now',
  ])('[R02] the whole name of a place needs nothing around it: %s', async (text) =>
    expect(await goal(text, 'Avalon Mall', [AVALON, VILLAGE])).toBe('Avalon Mall'),
  );

  it.each([
    ['Take me to Avalon Mall Hotel', 'Avalon Mall', AVALON],
    ['Locate Avalon Mall Hotel', 'Avalon Mall', AVALON],
    ['Take me to Ghost Plaza Mall', 'Plaza Mall', PLAZA],
    ['Locate Plaza Mall', 'Plaza Mall', PLAZA],
    ['Take me to Right Plaza Mall', 'Plaza Mall', PLAZA],
  ])('[R02] other words still count: %s', async (text, recorded, other) => {
    const asked = expectKind(await ask(text, recorded, [other]), 'clarification');
    expect(asked.question).toMatch(/^I could not find ".*"\. Did you mean this place\?$/);
    expect(asked.options.map(({ name }) => name)).toEqual([other.name]);
  });

  it('is not questioned after a choice', async () => {
    const other = typed('Puffin Plaza Tower', 'point_of_interest');
    const maps = new FakeMapsAdapter({ places: [PLAZA, other], matches: () => true });
    const first = { tools: [intent([], null, 'Puffin Plaza'), SEARCH] };
    const env = planner({ maps, script: [first, first, { tools: [SOLVE] }] });
    const text = 'Take me to Puffin Plaza Pharmacy';
    const { offerId, options } = expectKind(await env.run({ text }), 'clarification');
    const ref = options.find(({ name }) => name === PLAZA.name)?.ref ?? '';
    const selections: Selection[] = [{ offerId, slot: 'destination', ref }];
    const plan = expectKind(await env.run({ text, selections }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe(PLAZA.name);
  });

  it.each([
    ['Puffin Plaza Pharmacy', 'Puffin Plaza Pharmacy'],
    ['Puffin Plaza Pharmacy', 'Puffin Plaza'],
  ])('is not questioned when picked by hand, %s as %s', async (name, recorded) => {
    // Another place shares more words with the request, and still not all of them.
    const picked = typed('Plaza One', 'shopping_mall');
    const maps = new FakeMapsAdapter({ places: [PLAZA, picked], matches: () => true });
    const script = [{ tools: [intent([], null, recorded), SEARCH] }, { tools: [SOLVE] }];
    const env = planner({ maps, script });
    const destinationRef = env.refs.issuePlace(picked, SESSION);
    const plan = expectKind(await env.run({ text: `Take me to ${name}`, destinationRef }), 'plan');
    expect(plan.stops.at(-1)?.name).toBe(picked.name);
  });
});
