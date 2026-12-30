// A stop can be any place by its name (added after the submission; DECISIONS). It began with "Take me
// to Village Mall, stop at a coffee shop and take me to Best Buy": the model left the mall out, and
// nothing on the screen said so. All places are invented (D15), and nothing here asks Google.
import { describe, expect, it } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { isMallByType, placesOfName } from '../src/ai/grounding.js';
import type { FakeStep } from '../src/ai/model/fake.js';
import { groundRequest } from '../src/ai/requestGrounding.js';
import { ToolArgs } from '../src/ai/tools/definitions.js';
import type { Clock } from '../src/clock.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import type { SavedPreference } from '../src/services/preferences.js';
import {
  REGION,
  SEARCH,
  SOLVE,
  TIME_ZONE,
  expectKind,
  intent,
  planner,
  toolCodes,
} from './aiHelpers.js';

const NOW = Date.parse('2026-12-29T15:00:00Z');

function place(id: string, name: string, at: number, types: string[], extra = {}): Place {
  return {
    placeId: `ChIJfake_${id}`,
    name,
    shortAddress: `${id.length} Example Rd, Testville`,
    location: { lat: 47.57 - at / 1000, lng: -52.73 - at / 1000 },
    primaryType: types[0],
    types,
    openNow: true,
    openingHours: null,
    accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    fuelTypes: null,
    ...extra,
  };
}
/** Google's name for what people call Village Mall. */
const VILLAGE = place('village', 'Village Shopping Centre', 6, ['shopping_mall']);
const CAFE = place('cafe', 'Kittiwake Coffee', 10, ['coffee_shop', 'cafe']);
const BEST_BUY = place('bestbuy', 'Best Buy', 20, ['electronics_store']);
const TIMS = place('tims', 'Tim Hortons', 18, ['coffee_shop', 'cafe']);
const COSTCO = place('costco', 'Costco Wholesale', 12, ['warehouse_store', 'department_store']);
const COSTCO_GAS = place('costco-gas', 'Costco Gas', 12.2, ['gas_station']);
const ESSO = place('esso', 'Esso', 11, ['gas_station'], { fuelTypes: ['regular_unleaded'] });
const FAR = { location: { lat: 42.36, lng: -71.06 } };
const CITY = [VILLAGE, CAFE, BEST_BUY, TIMS, COSTCO];

const MALL_COFFEE = 'Take me to Village Mall, stop at a coffee shop and take me to Best Buy';
const NOTE = 'You mentioned "Village Mall", but it was not planned as a stop.';

type Stop = Record<string, unknown>;
const stop = (category: string, place_query: string | null = null, extra: Stop = {}): Stop => ({
  ...{ category, place_query, strength: 'must', ...extra },
});
const at = (name: string | null, extra: Stop = {}) => stop('other', name, extra);
const maybe = { strength: 'prefer' };

/** Any place with a word of the query comes back, so the server has to tell them apart. */
const sharesAWord = ({ name, types }: Place, query: string) => {
  const own = `${name} ${(types ?? []).join(' ')}`.toLowerCase().split(/[^a-z]+/);
  return query
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => word.length > 2 && own.includes(word));
};

const record = (destination: string, stops: Stop[], order_fixed = false) =>
  intent([], null, destination, { stops, order_fixed });
/** Records this, searches and solves. */
const plans = (...recorded: Parameters<typeof record>): FakeStep[] => [
  { tools: [record(...recorded), SEARCH] },
  { tools: [SOLVE] },
];

function setup(
  script: FakeStep[],
  opts: {
    places?: Place[];
    away?: Place;
    deadlineMs?: number;
    preferences?: SavedPreference[];
    clock?: Clock;
  } = {},
) {
  const { places = CITY, away, ...rest } = opts;
  const maps = new FakeMapsAdapter({ places, matches: sharesAWord });
  maps.isAlongRoutes = ({ placeId }) => placeId !== away?.placeId;
  const turn = planner({ script, maps, ...rest });
  const searches = () =>
    maps.calls.flatMap((call) =>
      call.method === 'searchText'
        ? [`${call.args.alongRoutePolyline ? 'along' : 'around'} ${call.args.query}`]
        : [],
    );
  return { ...turn, maps, searches };
}

const seen = (response: PlanTurnResponse) =>
  expectKind(response, 'plan').stops.map(({ name, category }) => [name, category]);
const names = (response: PlanTurnResponse) =>
  expectKind(response, 'plan').stops.map(({ name }) => name);

describe('a place that the model leaves out', () => {
  const forgets = record('Best Buy', [stop('coffee')]);

  it('goes back to the model once, and is planned', async () => {
    const all = record('Best Buy', [at('Village Mall'), stop('coffee')], true);
    const script = [{ tools: [forgets] }, { tools: [all, SEARCH] }, { tools: [SOLVE] }];
    const response = await setup(script).run({ text: MALL_COFFEE });
    expect(toolCodes(response)[0]).toBe('record_intent:place_left_out');
    expect(names(response)).toEqual([
      'Village Shopping Centre',
      expect.stringMatching(/Kittiwake|Tim/),
      'Best Buy',
    ]);
    expect(expectKind(response, 'plan').checkBeforeConfirm ?? []).toEqual([]);
  });

  it('is named on the plan, beside Confirm and in what is saved when it stays out', async () => {
    const { run, proposals, resultsBefore } = setup([
      { tools: [forgets] },
      ...plans('Best Buy', [stop('coffee')]),
    ]);
    const plan = expectKind(await run({ text: MALL_COFFEE }), 'plan');
    expect(resultsBefore(1)).toMatchObject([
      { code: 'place_left_out', message: expect.stringContaining('"Village Mall"') as string },
    ]);
    expect(plan.trace.modelCalls).toBe(3);
    expect(plan.warnings).toContain(NOTE);
    expect(plan.checkBeforeConfirm).toEqual([NOTE]);
    for (const other of plan.alternatives) expect(other.checkBeforeConfirm).toEqual([NOTE]);
    // Stored with the proposal, and the digest is over the warnings.
    expect(proposals.created.length).toBeGreaterThan(0);
    for (const payload of proposals.created) expect(payload.checkBeforeConfirm).toEqual([NOTE]);
  });

  it('is only noted when there is no time for another round', async () => {
    const script = plans('Best Buy', [stop('coffee')]);
    const response = await setup(script, { deadlineMs: 5_000 }).run({ text: MALL_COFFEE });
    expect(response.trace.modelCalls).toBe(2);
    expect(expectKind(response, 'plan').checkBeforeConfirm).toEqual([NOTE]);
  });

  it('is only noted when too few replies are left', async () => {
    const script = [
      { tools: [SEARCH] },
      { tools: [SEARCH] },
      ...plans('Best Buy', [stop('coffee')]),
    ];
    const response = await setup(script).run({ text: MALL_COFFEE });
    expect(response.trace.modelCalls).toBe(4);
    expect(expectKind(response, 'plan').checkBeforeConfirm).toEqual([NOTE]);
  });

  it('is only noted when the trip is full, with the reason', async () => {
    const text = 'Stop at Kittiwake, Tim Hortons, Costco and Village Mall on the way to Best Buy';
    const stops = [at('Kittiwake'), at('Tim Hortons'), at('Costco')];
    const response = await setup(plans('Best Buy', stops)).run({ text });
    expect(response.trace.modelCalls).toBe(2);
    expect(expectKind(response, 'plan').checkBeforeConfirm).toEqual([
      `${NOTE} Trips can have up to 3 stops.`,
    ]);
  });

  it('is noted without a plan too', async () => {
    const text = `${MALL_COFFEE} by 11:31 am`;
    const late = intent([], '11:31', 'Best Buy', { stops: [stop('coffee')] });
    const script = [{ tools: [late] }, { tools: [late, SEARCH] }, { tools: [SOLVE] }];
    const { run } = setup(script, { clock: () => NOW }); // 11:30 am
    expect(expectKind(await run({ text }), 'no_feasible_plan').notes).toContain(NOTE);
  });
});

/** The names that are missing, or the code of the refusal. */
function read(text: string, destination: string, stops: Stop[] = [], inOrder = false) {
  const input = ToolArgs.record_intent.parse(record(destination, stops, inOrder).input);
  const grounding = groundRequest(input, text, NOW, TIME_ZONE);
  return grounding.ok
    ? grounding.request.asked.missing.map((one) => one.text)
    : `refused: ${grounding.code}`;
}

describe('the places in a sentence', () => {
  it.each([
    [MALL_COFFEE, ['Village Mall']],
    [MALL_COFFEE.toLowerCase(), ['village mall']],
    [MALL_COFFEE.toUpperCase(), ['VILLAGE MALL']],
    ['take me to village mall stop at a coffee shop and take me to best buy', ['village mall']],
    ['Take me to Best Buy with a stop at Village Mall', ['Village Mall']],
    ['Take me to Best Buy and stop for 10 minutes at Village Mall', ['Village Mall']],
    ['Can you take me to Best Buy? I want to stop at Village Mall first', ['Village Mall']],
    ['Drive to Best Buy via Village Mall', ['Village Mall']],
    ['Take me to Best Buy after Village Mall', ['Village Mall']],
    [
      'Visit Village Mall, Costco and Tim Hortons, then take me to Best Buy',
      ['Village Mall', 'Costco', 'Tim Hortons'],
    ],
    ["Take me to Best Buy and swing by St. John's City Hall", ["St. John's City Hall"]],
  ])('misses what is not recorded: %s', (text, missing) => {
    const destination = /best buy/i.exec(text)?.[0] ?? '';
    const coffee = /coffee shop/i.test(text) ? [stop('coffee')] : [];
    expect(read(text, destination, coffee)).toEqual(missing);
  });

  it.each([
    ['Take me to Best Buy, not to Village Mall'],
    ['Take me to Best Buy but do not stop at Village Mall'],
    ['I am at Village Mall, take me to Best Buy'],
    ['From Village Mall take me to Best Buy'],
    ['Setting out at Village Mall, take me to Best Buy'],
    ['Take me to the Best Buy at Village Mall'],
    ['Take me to Best Buy, I have a meeting at Village Mall tomorrow'],
    ['Take me to Best Buy, stop at the red lights'],
    ['I need to go to Best Buy to return a phone before Sarah calls'],
    ['Take me to Best Buy before Monday'],
    ['Is there parking at Best Buy? Take me to Best Buy'],
  ])('misses nothing: %s', (text) => {
    expect(read(text, 'Best Buy')).toEqual([]);
  });
});

describe('a place at the beginning of a list', () => {
  const LISTS = [
    'Village Mall, coffee shop, Best Buy',
    'First Village Mall, then coffee, then Best Buy',
  ];
  const destinationOf = (text: string) =>
    /best buy|avalon mall|signal hill|airport/i.exec(text)?.[0] ?? '';
  /** The model has to record the order that "first" and "then" state. */
  const isOrdered = (text: string) => text.startsWith('First');
  const missingOf = (text: string) =>
    read(text, destinationOf(text), /coffee/i.test(text) ? [stop('coffee')] : []);

  it.each(LISTS)('goes back to the model once, and is planned: %s', async (text) => {
    const all = record('Best Buy', [at('Village Mall'), stop('coffee')], isOrdered(text));
    const forgets = record('Best Buy', [stop('coffee')]);
    const script = [{ tools: [forgets] }, { tools: [all, SEARCH] }, { tools: [SOLVE] }];
    const response = await setup(script).run({ text });
    expect(toolCodes(response)[0]).toBe('record_intent:place_left_out');
    expect(names(response)).toContain('Village Shopping Centre');
    expect(expectKind(response, 'plan').checkBeforeConfirm ?? []).toEqual([]);
  });

  it.each(LISTS)('is noted when it stays out: %s', async (text) => {
    const forgets = record('Best Buy', [stop('coffee')]);
    const script = [{ tools: [forgets] }, ...plans('Best Buy', [stop('coffee')])];
    const plan = expectKind(await setup(script).run({ text }), 'plan');
    expect(plan.trace.modelCalls).toBe(3);
    expect(plan.warnings).toContain(NOTE);
    expect(plan.checkBeforeConfirm).toEqual([NOTE]);
  });

  it.each(LISTS)('costs nothing when it is recorded: %s', async (text) => {
    const script = plans('Best Buy', [at('Village Mall'), stop('coffee')], isOrdered(text));
    const response = await setup(script).run({ text });
    expect(response.trace.modelCalls).toBe(2);
    expect(expectKind(response, 'plan').checkBeforeConfirm ?? []).toEqual([]);
  });

  it.each([
    ...LISTS.flatMap((text) => [
      [text, 'Village Mall'],
      [text.toLowerCase(), 'village mall'],
      [text.toUpperCase(), 'VILLAGE MALL'],
    ]),
    ['Hi, Village Mall, coffee shop, Best Buy please', 'Village Mall'],
    ['Tomorrow, Village Mall for 20 minutes, coffee, Best Buy by 5 pm', 'Village Mall'],
    ['Village Mall, get coffee, then take me to Best Buy', 'Village Mall'],
    ['Village Mall first, then coffee, then Best Buy', 'Village Mall'],
    ['Village Mall then Best Buy', 'Village Mall'],
    ['Coffee, Village Mall, Best Buy', 'Village Mall'],
    ['The Rooms, coffee, Best Buy', 'The Rooms'],
    ["St. John's City Hall, coffee, Best Buy", "St. John's City Hall"],
    ['Costco, coffee, Best Buy', 'Costco'],
    ['first costco, then coffee, then best buy', 'costco'],
  ])('is read in: %s', (text, name) => {
    expect(missingOf(text)).toEqual([name]);
  });

  const QUIET = [
    'Hi, take me to Avalon Mall',
    'Sarah, my sister, wants to go to Signal Hill',
    'Tomorrow, take me to the airport',
    'Avalon Mall, please',
    'Sarah, take me to Signal Hill',
    'Sarah, Tom, take me to Signal Hill',
    'Sarah, get coffee, then take me to Best Buy',
    'Hi Sarah, coffee, then Best Buy',
    'Hi, get coffee, then take me to Best Buy',
    'Errands, coffee, Best Buy',
    'First of all, coffee, then Best Buy',
    'First get coffee, then Best Buy',
    'From Village Mall, coffee, Best Buy',
    "I'm at Village Mall, coffee, Best Buy",
    'Not Village Mall, coffee, Best Buy',
    "Avalon Mall, Kenmount Road, St. John's",
  ];
  it.each([...QUIET, ...QUIET.map((text) => text.toLowerCase())])('is not read in: %s', (text) => {
    expect(missingOf(text)).toEqual([]);
  });

  // Known limits: here a place looks the same as a person, or as the address of the next one.
  it.each([
    'costco, coffee, best buy',
    'Costco, get coffee, then take me to Best Buy',
    'Village Mall, Best Buy',
  ])('is not noticed in: %s', (text) => {
    expect(missingOf(text)).toEqual([]);
  });
});

describe('the order of several places', () => {
  const VILLAGE_FIRST = [at('Village Mall')];
  const BEST_BUY_FIRST = [at('Best Buy')];

  it.each([
    'Take me to Village Mall and take me to Best Buy',
    'Take me to Best Buy, but first take me to Village Mall',
    'Take me to Best Buy but take me to Village Mall first',
    'Take me to Best Buy. Before that, take me to Village Mall',
    'Before you take me to Best Buy, take me to Village Mall',
    'Take me to Best Buy after you take me to Village Mall',
    'Take me to Village Mall before you take me to Best Buy',
    'Take me to Village Mall first, then take me to Best Buy',
    'Take me to Village Mall, then Best Buy',
    'Take me to Village Mall and after that to Best Buy',
    'Take me to Village Mall. After that, take me to Best Buy',
    'Take me to Village Mall and finally take me to Best Buy',
  ])('ends at Best Buy: %s', (text) => {
    expect(read(text, 'Best Buy', VILLAGE_FIRST)).toEqual([]);
    expect(read(text, 'Village Mall', BEST_BUY_FIRST)).toBe('refused: wrong_destination');
  });

  it('keeps the stated order, also when the model does not call it one', async () => {
    const text = 'Take me to Costco, then take me to Village Mall and take me to Best Buy';
    const stops = [at('Costco'), at('Village Mall')];
    expect(read(text, 'Best Buy', [...stops].reverse())).toBe('refused: wrong_stop_order');
    const plan = expectKind(await setup(plans('Best Buy', stops)).run({ text }), 'plan');
    expect(names(plan)).toEqual(['Costco Wholesale', 'Village Shopping Centre', 'Best Buy']);
    expect(plan.alternatives).toEqual([]);
  });

  it('says how it was read when the words contradict each other', async () => {
    const text =
      'Take me to Costco, first take me to Village Mall and then take me to Best Buy please';
    const script = plans('Best Buy', [at('Village Mall'), at('Costco')], true);
    const plan = expectKind(await setup(script).run({ text }), 'plan');
    expect(plan.notes).toContain(
      'The order in your request was not clear. It was read as "Village Mall", then "Costco", then "Best Buy".',
    );
  });
});

describe('a stop without a kind', () => {
  it('is planned by its name, for 20 minutes that the app estimates', async () => {
    const text = 'Take me to Tim Hortons and stop at Costco on the way';
    const { run, proposals } = setup(plans('Tim Hortons', [at('Costco')]));
    const plan = expectKind(await run({ text }), 'plan');
    expect(seen(plan)).toEqual([
      ['Costco Wholesale', undefined],
      ['Tim Hortons', undefined],
    ]);
    expect(plan.stops[0]).toMatchObject({ stopMinutes: 20, stopTimeSource: 'estimate' });
    expect(plan.explanation).toContain('Stop 1 ("Costco")');
    expect(plan.constraintSummary[0]?.label).toBe('Stop at "Costco"');
    // What the history keeps: the user's words, and never the name from Google.
    expect(proposals.created[0]?.stops[0]).toMatchObject({ category: null, userLabel: 'Costco' });
  });

  it('keeps the length of the visit that the user gave for it', async () => {
    const text = 'Stop at Village Mall for 45 minutes and take me to Best Buy';
    const stops = [at('Village Mall', { dwell_minutes: 45 })];
    const plan = expectKind(await setup(plans('Best Buy', stops)).run({ text }), 'plan');
    expect(plan.stops[0]).toMatchObject({ stopMinutes: 45, stopTimeSource: 'user' });
  });

  it('works beside another one, each with its own place', async () => {
    const text = 'Stop at Village Mall and Costco on the way to Best Buy';
    const plan = expectKind(
      await setup(plans('Best Buy', [at('Village Mall'), at('Costco')])).run({ text }),
      'plan',
    );
    expect(names(plan).slice(0, 2).sort()).toEqual(['Costco Wholesale', 'Village Shopping Centre']);
    expect(plan.alternatives).toHaveLength(1); // the other order
  });

  it('is never replaced or dropped when it cannot be verified', async () => {
    const text = 'Take me to Best Buy and stop at Cormorant Mall on the way';
    const answer = await setup(plans('Best Buy', [at('Cormorant Mall')])).run({ text });
    expect(expectKind(answer, 'cannot_plan').message).toBe(
      'I could not verify "Cormorant Mall" as a stop. Check the name, or use Pick stops yourself.',
    );
  });

  it('is left out with a note when it was optional', async () => {
    const text = 'Take me to Best Buy and maybe stop at Cormorant Mall';
    const plan = expectKind(
      await setup(plans('Best Buy', [at('Cormorant Mall', maybe)])).run({ text }),
      'plan',
    );
    expect(plan.notes).toContain(
      'I could not verify "Cormorant Mall" as a stop, so no plan has this stop.',
    );
  });

  it('gets the rest of a name that the model cut short', async () => {
    const western = place('western', 'Best Western', 5, ['hotel']);
    const text = 'Take me to Tim Hortons and stop at Best Buy on the way';
    const script = plans('Tim Hortons', [at('Best')]);
    const response = await setup(script, { places: [western, ...CITY] }).run({ text });
    expect(names(response)).toEqual(['Best Buy', 'Tim Hortons']);
  });

  it('has the kind that Google gives it, with what is checked for that kind', async () => {
    const text = 'Take me to Best Buy and stop at Esso on the way';
    const diesel: SavedPreference = { key: 'fuel_type', value: 'diesel', strength: 'must' };
    const opts = { places: [ESSO, BEST_BUY], preferences: [diesel] };
    const without = setup(plans('Best Buy', [at('Esso')]), { places: opts.places });
    expect(seen(await without.run({ text }))[0]).toEqual(['Esso', 'fuel']);
    const refused = await setup(plans('Best Buy', [at('Esso')]), opts).run({ text });
    expect(expectKind(refused, 'no_feasible_plan').rejected).toMatchObject([
      { category: 'fuel', reasons: ['fuel_type_not_listed'] },
    ]);
  });

  it('brings no saved fuel type into a trip without a gas station', async () => {
    const diesel: SavedPreference = { key: 'fuel_type', value: 'diesel', strength: 'must' };
    const text = 'Take me to Best Buy and stop at Village Mall on the way';
    const script = plans('Best Buy', [at('Village Mall')]);
    const plan = expectKind(await setup(script, { preferences: [diesel] }).run({ text }), 'plan');
    expect(JSON.stringify(plan)).not.toMatch(/diesel|fuel/);
  });
});

describe('a kind on the list', () => {
  it.each([
    ['Get gas at Costco and take me to Best Buy', 'Costco'],
    ['Get gas at the Costco and take me to Best Buy', 'Costco'],
    ['Stop at Costco for gas on the way to Best Buy', 'Costco'],
    ['Stop at Costco to get gas on the way to Best Buy', 'Costco'],
    ['Stop at the Costco gas station on the way to Best Buy', 'Costco'],
    ['Stop at the Costco gas station on the way to Best Buy', 'Costco gas station'],
    ['Stop at the pharmacy in Village Mall and take me to Best Buy', 'Village Mall'],
    // A known limit: the first word is one of ours for a cash machine.
    ['Stop at Cash Converters on the way to Best Buy', 'Cash Converters'],
  ])('is never recorded as a place without one: %s', (text, name) => {
    expect(read(text, 'Best Buy', [at(name)])).toBe('refused: kind_on_the_list');
  });

  it.each([
    [MALL_COFFEE, 'Village Mall'],
    ['Get gas, then stop at Costco and take me to Best Buy', 'Costco'],
    ['Stop at Costco and get gas on the way to Best Buy', 'Costco'],
  ])('beside such a place changes nothing: %s', (text, name) => {
    const other = /gas/.test(text) ? 'fuel' : 'coffee';
    const isFirst = text.indexOf(name) < text.search(/gas|coffee/);
    const stops = [at(name), stop(other)];
    expect(read(text, 'Best Buy', isFirst ? stops : stops.reverse(), true)).toEqual([]);
  });

  it('keeps its check by the types of the place', async () => {
    const text = 'Get gas at Costco and take me to Best Buy';
    const script = plans('Best Buy', [stop('fuel', 'Costco')]);
    const refused = await setup(script).run({ text });
    expect(expectKind(refused, 'cannot_plan').message).toContain(
      '"Costco" on the way (Gas station)',
    );
    const places = [...CITY, COSTCO_GAS];
    expect(seen(await setup(script, { places }).run({ text }))[0]).toEqual(['Costco Gas', 'fuel']);
  });
});

describe('a kind of place without a name', () => {
  it.each([
    ['Stop at a mall and take me to Best Buy', 'mall', 'Which mall? '],
    ['Stop at a mall and take me to Best Buy', null, 'Which mall? '],
    ['Stop at the train station and take me to Best Buy', 'train station', 'Which train station? '],
    [
      'Stop at my office and take me to Best Buy',
      'my office',
      'I cannot tell which place "my office" is. ',
    ],
  ])('is asked for: %s (%s)', async (text, name, which) => {
    const { run, maps } = setup(plans('Best Buy', [at(name)]));
    const answer = expectKind(await run({ text }), 'cannot_plan');
    expect(answer.message).toBe(`${which}Write its name, and I can plan the stop.`);
    expect(answer.reason).toBe('needs_more_info');
    expect(maps.calls).toEqual([]);
  });

  it('is left out with a note when it was optional', async () => {
    const text = 'Take me to Best Buy and maybe stop at a mall';
    const plan = expectKind(
      await setup(plans('Best Buy', [at('mall', maybe)])).run({ text }),
      'plan',
    );
    expect(plan.checkBeforeConfirm).toEqual([
      'You mentioned "mall" without its name, so no plan has this stop.',
    ]);
  });

  it('is noted when the model leaves it out', async () => {
    const text = 'Stop at a mall and take me to Best Buy';
    const plan = expectKind(await setup(plans('Best Buy', [])).run({ text }), 'plan');
    expect(plan.trace.modelCalls).toBe(2);
    expect(plan.checkBeforeConfirm).toEqual([
      'You mentioned "mall", but it was not planned as a stop. Write its name to add it.',
    ]);
  });
});

describe('the word "mall" and the type of a place', () => {
  const mall = (name: string, extra = {}) => place('m', name, 5, ['shopping_mall'], extra);

  it.each([
    ['Village Mall', mall('Village Shopping Centre'), true],
    ['the Village Mall', mall('Village Shopping Centre'), true],
    ['Village Mall', mall('The Village'), true],
    ['Village Mall', mall('Harbour Shopping Centre'), false],
    ['Village Mall', place('v', 'Village Shopping Centre', 5, ['store']), false],
    ['the mall', mall('Village Shopping Centre'), false],
    ['shopping mall', mall('Village Shopping Centre'), false],
    ['Newfoundland mall', mall('Village', { shortAddress: 'Newfoundland' }), false],
    // Only its address has the word.
    ['Kenmount Mall', mall('Avalon Centre', { shortAddress: '9 Kenmount Rd' }), false],
    // Only "mall" has another word: "Village Centre" is asked for as it stands.
    ['Village Centre', mall('Village Plaza'), false],
  ])('%s for %o is %s', (typed, candidate, expected) => {
    expect(isMallByType(typed, candidate)).toBe(expected);
  });

  it('counts only when no place has every word', () => {
    const whole = place('w', 'Village Mall', 30, ['shopping_mall']);
    expect(placesOfName([VILLAGE, whole], 'Village Mall')).toEqual([whole]);
    expect(placesOfName([VILLAGE], 'Village Mall')).toEqual([VILLAGE]);
  });

  it('takes no shop in the mall for the mall', () => {
    const shop = place('s', 'Puffin Barber', 6, ['barber'], { shortAddress: 'Village Mall' });
    expect(placesOfName([shop, VILLAGE], 'Village Mall')).toEqual([VILLAGE]);
    expect(placesOfName([shop], 'Village Mall')).toEqual([]);
  });

  it('finds the destination too', async () => {
    const response = await setup(plans('Village Mall', [])).run({
      text: 'Take me to Village Mall',
    });
    expect(names(response)).toEqual(['Village Shopping Centre']);
  });

  it('asks about a destination when the one with every word is far away', async () => {
    const far = place('far', 'Village Mall', 0, ['shopping_mall'], FAR);
    const { run } = setup(plans('Village Mall', []), { places: [far, VILLAGE] });
    const answer = expectKind(await run({ text: 'Take me to Village Mall' }), 'clarification');
    expect(answer.options.map(({ name }) => name)).toEqual(['Village Shopping Centre']);
  });
});

describe('the second search for a stop without a kind', () => {
  const text = 'Take me to Best Buy and stop at Village Mall on the way';
  const script = plans('Best Buy', [at('Village Mall')]);
  const REGIONAL = `around Village Mall, ${REGION}`;

  it('is not made when the first one finds the place', async () => {
    const { run, searches } = setup(script);
    expect(names(await run({ text }))[0]).toBe('Village Shopping Centre');
    expect(searches()).toEqual(['around Best Buy', 'along Village Mall']);
  });

  it('finds a mall away from the route, once and around the start', async () => {
    const { run, searches, maps } = setup(script, { away: VILLAGE });
    const plan = expectKind(await run({ text }), 'plan');
    expect(names(plan)).toEqual(['Village Shopping Centre', 'Best Buy']);
    expect(searches()).toEqual(['around Best Buy', 'along Village Mall', REGIONAL]);
    const last = maps.calls.findLast(({ method }) => method === 'searchText');
    expect(last?.args).toMatchObject({ bias: { kind: 'circle' } });
    expect(plan.calls.searches).toBe(2);
    expect(plan.trace.mapsCalls).toMatchObject({ destinationSearches: 1, stopSearches: 2 });
  });

  it('is one for each stop that was not found, and none for a kind on the list', async () => {
    const wanted = [at('Cormorant Mall', maybe), at('Costco'), stop('pharmacy', null, maybe)];
    const { run, searches } = setup(plans('Best Buy', wanted));
    await run({ text: 'Stop at Costco, maybe Cormorant Mall and maybe a pharmacy, then Best Buy' });
    expect(searches().sort()).toEqual([
      'along Cormorant Mall',
      'along Costco',
      'along pharmacy',
      'around Best Buy',
      `around Cormorant Mall, ${REGION}`,
    ]);
  });

  it('leaves out a place that is far away, as for a destination', async () => {
    const far = place('far', 'Village Mall', 0, ['shopping_mall'], FAR);
    const away = (places: Place[]) => {
      const turn = setup(script, { places });
      turn.maps.isAlongRoutes = () => false;
      return turn;
    };
    // Both have the very name: the near one is meant.
    const near = place('near', 'Village Mall', 6, ['shopping_mall']);
    const planned = away([far, near, BEST_BUY]);
    expectKind(await planned.run({ text }), 'plan');
    expect(planned.proposals.created[0]?.stops[0]?.providerPlaceId).toBe(near.placeId);
    // The near one is only a mall by its type, and the far one has the very name: none is certain.
    const refused = expectKind(await away([far, VILLAGE, BEST_BUY]).run({ text }), 'cannot_plan');
    expect(refused.message).toContain('I could not verify "Village Mall" as a stop.');
  });
});
