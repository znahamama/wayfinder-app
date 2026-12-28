// "Prefer" may cost up to 3 minutes. What the page then says: met at a cost, met without one, and
// not met, each claiming only what was compared.
import { describe, expect, it } from 'vitest';
import type { PlanTurnResponse, PreferenceInput } from '@wayfinder/shared';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { ComputeRouteArgs, Place } from '../src/maps/types.js';
import { SEARCH, SOLVE, expectKind, intent, planner } from './aiHelpers.js';
import { GPS } from './helpers.js';

const at = (id: string, types: string[], along: number, aside = 0, extra: Partial<Place> = {}) => ({
  placeId: `ChIJfake_${id}`,
  name: `Name ${id}`,
  shortAddress: `${id} Road`,
  location: {
    lat: GPS.lat + (47.5605 - GPS.lat) * along + aside,
    lng: GPS.lng + (-52.7535 - GPS.lng) * along,
  },
  primaryType: types[0],
  types,
  openNow: null,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  ...extra,
});
const MALL = at('mall', ['shopping_mall'], 1, 0, { name: 'Puffin Plaza' });
/** `aside` in degrees north of the way. */
const station = (id: string, aside: number, extra: Partial<Place> = {}) =>
  at(id, ['gas_station'], 0.5, aside, extra);
const REGULAR: Partial<Place> = { fuelTypes: ['regular_unleaded'] };
const DIESEL: Partial<Place> = { fuelTypes: ['regular_unleaded', 'diesel'] };
const access = (value: boolean | null): Partial<Place> => ({
  accessibility: { wheelchairParking: null, wheelchairEntrance: value },
});
/** On the straight way a trip takes 11 minutes with the stop, and this far aside 13, 14 and 16. */
const [ON_THE_WAY, TWO_MORE, THREE_MORE, FIVE_MORE] = [0, 0.01, 0.015, 0.02];

const SAVED: PreferenceInput = { key: 'fuel_type', value: 'diesel', strength: 'prefer' };
const SAVED_ENTRANCE: PreferenceInput = {
  key: 'accessibility_need',
  value: 'wheelchair_entrance',
  strength: 'prefer',
};
const TEXT = 'Take me to Puffin Plaza and get gas';
const ASKED = `${TEXT}, diesel if they have it`;
const inRequest = { fuel_type: { type: 'diesel', strength: 'prefer' } };

function ask(
  places: Place[],
  opts: {
    preferences?: PreferenceInput[];
    text?: string;
    extra?: Record<string, unknown>;
    stops?: string[];
    maps?: (maps: FakeMapsAdapter) => void;
  } = {},
) {
  const maps = new FakeMapsAdapter({ places: [MALL, ...places] });
  opts.maps?.(maps);
  const script = [
    { tools: [intent(opts.stops ?? ['fuel'], null, undefined, opts.extra), SEARCH] },
    { tools: [SOLVE] },
  ];
  const world = planner({ script, maps, preferences: opts.preferences ?? [SAVED] });
  const run = async () => expectKind(await world.run({ text: opts.text ?? TEXT }), 'plan');
  return { ...world, maps, run };
}
type Plan = Extract<PlanTurnResponse, { kind: 'plan' }>;
const first = (plan: Pick<Plan, 'stops'>) => plan.stops[0]?.name;
const line = (plan: Pick<Plan, 'constraintSummary'>, kind = 'fuel_type') => {
  const found = plan.constraintSummary.find((one) => one.kind === kind);
  return found && { status: found.status, note: found.note };
};
const QUICK = station('quick', ON_THE_WAY, REGULAR);

describe('met', () => {
  it('at a cost: the plan says how much longer and why, and the fastest one comes next', async () => {
    const plan = await ask([QUICK, station('diesel', TWO_MORE, DIESEL)]).run();
    expect(first(plan)).toBe('Name diesel');
    expect(line(plan)).toEqual({
      status: 'satisfied',
      note: '2 min longer than the fastest alternative, because you prefer diesel.',
    });
    const [fastest] = plan.alternatives;
    expect(fastest && first(fastest)).toBe('Name quick');
    expect(fastest?.totalMinutesDifference).toBe(-2);
    expect(fastest && line(fastest)).toEqual({
      status: 'not_satisfied',
      note: 'The gas station does not list diesel.',
    });
    expect(plan.why[0]).toBe(
      'It takes 2 minutes longer than the fastest alternative. It comes first because you prefer diesel, which may cost up to 3 minutes in total.',
    );
  });

  it('is the same for a wish in the request', async () => {
    const places = [QUICK, station('diesel', THREE_MORE, DIESEL)];
    const plan = await ask(places, { preferences: [], text: ASKED, extra: inRequest }).run();
    expect(line(plan)?.note).toBe(
      '3 min longer than the fastest alternative, because you prefer diesel.',
    );
    expect(plan.constraintSummary.some(({ preference }) => preference)).toBe(false);
  });

  it('without a cost: nothing is said about time', async () => {
    const plan = await ask([QUICK, station('diesel', ON_THE_WAY, DIESEL)]).run();
    expect(first(plan)).toBe('Name diesel');
    expect(line(plan)).toEqual({ status: 'satisfied', note: undefined });
    expect(plan.why[0]).toMatch(/^It ranks first for "Fastest"/);
  });

  it('by two preferences at once: the minutes are named once', async () => {
    const both = station('both', THREE_MORE, { ...DIESEL, ...access(true) });
    const plan = await ask([QUICK, both], { preferences: [SAVED, SAVED_ENTRANCE] }).run();
    const notes = plan.constraintSummary.flatMap(({ note }) => note ?? []);
    expect(notes.filter((note) => note.includes('longer'))).toEqual([
      'Not reported for: the destination. 3 min longer than the fastest alternative, because you prefer a wheelchair-accessible entrance and diesel.',
    ]);
  });

  it('by more of the stops, and not by all of them', async () => {
    const cafe = at('cafe', ['coffee_shop'], 0.5, 0, access(null));
    const places = [station('a', ON_THE_WAY), station('b', TWO_MORE, access(true)), cafe];
    const stops = ['fuel', 'coffee'];
    const text = 'Take me to Puffin Plaza, get gas and coffee';
    const plan = await ask(places, { preferences: [SAVED_ENTRANCE], stops, text }).run();
    expect(line(plan, 'accessibility')).toMatchObject({ status: 'unknown' });
    expect(line(plan, 'accessibility')?.note).toMatch(
      /^Not reported for: .+\. 2 min longer than the fastest alternative, because more of its stops report a wheelchair-accessible entrance\.$/,
    );
  });

  it('when another ranking is asked for: the claim is gone with the rule', async () => {
    const world = ask([QUICK, station('diesel', TWO_MORE, DIESEL)]);
    const plan = await world.run();
    const shortest = expectKind(await world.again(plan.solveId, 'shortest_distance'), 'plan');
    expect(first(shortest)).toBe('Name quick');
    expect(line(shortest)?.note).toBe('The gas station does not list diesel.');
    const fewest = expectKind(await world.again(plan.solveId, 'fewest_stops'), 'plan');
    expect(first(fewest)).toBe('Name diesel'); // "All your stops are required, so this matches Fastest."
  });
});

describe('not met', () => {
  const noteOf = async (...args: Parameters<typeof ask>) => line(await ask(...args).run());

  it('says how far the quickest one that was checked is beyond the limit', async () => {
    expect(await noteOf([QUICK, station('diesel', FIVE_MORE, DIESEL)])).toEqual({
      status: 'not_satisfied',
      note: 'The gas station does not list diesel. No station that lists diesel was found within 3 minutes of the fastest plan. The quickest one checked takes 5 min longer.',
    });
  });

  it('tells a station that does not report its fuel types from one that does not list it', async () => {
    const quiet = station('quiet', ON_THE_WAY);
    expect(await noteOf([quiet, station('diesel', FIVE_MORE, DIESEL)])).toEqual({
      status: 'unknown',
      note: 'The gas station does not report its fuel types. No station that lists diesel was found within 3 minutes of the fastest plan. The quickest one checked takes 5 min longer.',
    });
    expect(await noteOf([QUICK, station('quiet', TWO_MORE), station('c', TWO_MORE)])).toEqual({
      status: 'not_satisfied',
      note: 'The gas station does not list diesel. None of the 3 gas stations found lists diesel, and 2 of them do not report their fuel types.',
    });
    expect((await noteOf([QUICK]))?.note).toBe(
      'The gas station does not list diesel. It is the only gas station found.',
    );
  });

  it('claims nothing about stations that were not compared', async () => {
    const far = [1, 2, 3].map((n) => station(`diesel${n}`, FIVE_MORE + n * 0.0001, DIESEL));
    const others = [station('b', 0.001, REGULAR), station('c', 0.002, REGULAR)];
    const plan = await ask([QUICK, ...others, ...far]).run();
    expect(line(plan)?.note).toBe(
      'The gas station does not list diesel. Among those compared, no station that lists diesel is within 3 minutes of the fastest plan. The quickest one checked takes 5 min longer. 2 more that list diesel were not compared.',
    );
    // One of them took the place of the third station, and the list says so.
    const [third] = plan.rejected.filter(({ name }) => name === 'Name c');
    expect(third?.explanation).toBe(
      'not compared, because three others came first, one of them for what you prefer',
    );
  });

  it('says when the route to it could not be checked', async () => {
    const isDiesel = ({ intermediates: [stop] }: ComputeRouteArgs) =>
      stop !== undefined && 'placeId' in stop && stop.placeId.endsWith('diesel');
    const note = await noteOf([QUICK, station('diesel', TWO_MORE, DIESEL)], {
      maps: (maps) => {
        const real = maps.computeRoute.bind(maps);
        maps.computeRoute = (args, signal) =>
          isDiesel(args) ? Promise.reject(new ProviderUnavailable('timeout')) : real(args, signal);
      },
    });
    expect(note?.note).toBe(
      'The gas station does not list diesel. By estimate, a station that lists diesel is within 3 minutes of the fastest plan, but its route was not checked.',
    );
  });

  it('names the deadline when that is the reason, and not the minutes', async () => {
    const text = 'Take me to Puffin Plaza in 17 minutes and get gas';
    const extra = { arrival_within: { amount: 17, unit: 'minutes' }, deadline_strength: 'must' };
    const note = await noteOf([QUICK, station('diesel', TWO_MORE, DIESEL)], { text, extra });
    expect(note?.note).toBe(
      'The gas station does not list diesel. The quickest one checked that lists diesel takes 2 min longer, which would leave too little time before your deadline.',
    );
  });

  it('says when every one breaks a requirement', async () => {
    const closed = { ...DIESEL, openingHours: { kind: 'dated' as const, periods: [] } };
    expect((await noteOf([QUICK, station('diesel', TWO_MORE, closed)]))?.note).toBe(
      'The gas station does not list diesel. Every station that lists diesel breaks another rule of this trip, such as opening hours or a deadline.',
    );
    // A closed one is near, so it must not say that none was found there.
    const near = station('closed', TWO_MORE, closed);
    expect((await noteOf([QUICK, near, station('diesel', FIVE_MORE, DIESEL)]))?.note).toBe(
      'The gas station does not list diesel. No suitable station that lists diesel was found within 3 minutes of the fastest plan. The quickest one checked takes 5 min longer.',
    );
  });

  it('says that accessibility came first', async () => {
    const places = [
      QUICK,
      station('diesel', 0.001, DIESEL),
      station('ramp', TWO_MORE, access(true)),
    ];
    const plan = await ask(places, { preferences: [SAVED, SAVED_ENTRANCE] }).run();
    expect(first(plan)).toBe('Name ramp');
    expect(line(plan)?.note).toBe(
      'The gas station does not report its fuel types. One that lists diesel is within 3 minutes of the fastest plan, but accessibility counts before fuel.',
    );
  });

  it('for an accessibility need, of the places for the stop', async () => {
    const preferences = [SAVED_ENTRANCE];
    const note = async (...places: Place[]) =>
      line(await ask(places, { preferences }).run(), 'accessibility')?.note;
    const no = station('no', ON_THE_WAY, access(false));
    expect(await note(no, station('ramp', FIVE_MORE, access(true)))).toMatch(
      / No place that reports a wheelchair-accessible entrance was found within 3 minutes of the fastest plan\. The quickest one checked takes 5 min longer\.$/,
    );
    expect(await note(no, station('quiet', TWO_MORE))).toMatch(
      / None of the 2 places found for this stop reports a wheelchair-accessible entrance, and 1 of them says nothing about it\.$/,
    );
  });

  it('keeps the warning short: the comparison is said once', async () => {
    const plan = await ask([QUICK, station('diesel', FIVE_MORE, DIESEL)]).run();
    expect(plan.warnings).toContain(
      'Preference not met: Fuel: diesel. The gas station does not list diesel.',
    );
  });
});
