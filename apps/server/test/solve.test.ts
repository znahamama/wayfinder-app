// The solver on the fake maps provider through a whole turn: limits, options, warnings, rerank.
import { describe, expect, it } from 'vitest';
import {
  PlanTurnResponse,
  shownMeters,
  type PlanTurnResponse as Response,
} from '@wayfinder/shared';
import { clockMinutes, type OpeningHours } from '../src/maps/hours.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { ComputeRouteArgs, Place } from '../src/maps/types.js';
import {
  SEARCH,
  SOLVE,
  expectKind,
  intent,
  planner,
  prefer,
  toolCodes,
  type FakeStop,
} from './aiHelpers.js';
import { GPS, fakeClock } from './helpers.js';

const NEVER: OpeningHours = { kind: 'dated', periods: [] };
/** On the straight line from GPS to the mall when `aside` is 0; each 0.01 is about 1.1 km off. */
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
const fuel = (id: string, along: number, aside = 0, extra: Partial<Place> = {}) =>
  at(id, ['gas_station'], along, aside, extra);
const coffee = (id: string, along: number, aside = 0, extra: Partial<Place> = {}) =>
  at(id, ['coffee_shop'], along, aside, extra);
const pharmacy = (id: string, along: number, aside = 0) => at(id, ['pharmacy'], along, aside);
const accessible = { accessibility: { wheelchairParking: true, wheelchairEntrance: true } };

function trip(
  places: Place[],
  stops: (string | FakeStop)[],
  extra: Record<string, unknown> = {},
  opts: Parameters<typeof planner>[0] = {},
) {
  const maps = opts.maps ?? new FakeMapsAdapter({ places: [MALL, ...places] });
  const script = [
    { tools: [intent(stops, null, undefined, extra), SEARCH] },
    { tools: [SOLVE] },
    { text: 'x' },
    { text: 'x' },
  ];
  const context = planner({ script, ...opts, maps });
  const count = (method: string) => maps.calls.filter((call) => call.method === method).length;
  return { ...context, maps, count };
}
const within = (amount: number, strength = 'must') => ({
  arrival_within: { amount, unit: 'minutes' },
  deadline_strength: strength,
});
const IN_20 = 'Take me to Puffin Plaza in 20 minutes';
const namesOf = (plan: { stops: { name: string }[] }) => plan.stops.map((stop) => stop.name);
/** Everything except provider names. */
const ourWords = (response: Response) =>
  JSON.stringify(response, (key, value: unknown) => (key === 'name' ? undefined : value));

describe('a feasible trip', () => {
  const nine = [0, 1, 2].flatMap((i) => [
    fuel(`fuel${i}`, 0.2, i * 0.001),
    coffee(`coffee${i}`, 0.5, i * 0.001),
    pharmacy(`pharmacy${i}`, 0.8, i * 0.001),
  ]);

  it('stays within every limit with three stops and more candidates than it uses', async () => {
    const more = [3, 4].map((i) => fuel(`fuel${i}`, 0.2, i * 0.001));
    const { run, count, maps } = trip([...nine, ...more], ['fuel', 'coffee', 'pharmacy']);
    const response = await run();
    const plan = expectKind(response, 'plan');
    expect(PlanTurnResponse.parse(response)).toEqual(response);
    expect(namesOf(plan)).toEqual(['Name fuel0', 'Name coffee0', 'Name pharmacy0', 'Puffin Plaza']);
    expect(plan.counts).toEqual({ evaluated: 27 * 6, verified: 3 });
    expect(plan.calls).toEqual({ searches: 3, matrixElements: 100, routes: 4 });
    expect(count('computeMatrix')).toBe(1);
    expect(count('computeRoute')).toBe(4);
    const [matrix] = maps.calls.flatMap((c) => (c.method === 'computeMatrix' ? [c.args] : []));
    expect([matrix?.origins.length, matrix?.destinations.length]).toEqual([10, 10]);
    expect(plan.rejected.filter((r) => r.reasons.includes('beyond_candidate_limit'))).toHaveLength(
      2,
    );
  });

  it('gives every plan shown a proposal of its own, and full figures', async () => {
    const { run, proposals } = trip(nine, ['fuel']);
    const plan = expectKind(await run(), 'plan');
    expect(plan.alternatives).toHaveLength(2);
    const ids = [plan, ...plan.alternatives].map(({ proposalId }) => proposalId);
    expect(new Set(ids).size).toBe(3);
    expect(proposals.created).toHaveLength(3);
    for (const other of plan.alternatives) {
      expect(other.route.legs).toHaveLength(2);
      expect(other.route.durationSeconds).toBeGreaterThanOrEqual(plan.route.durationSeconds);
      expect(other.distanceMetersDifference).toBe(
        shownMeters(other.route.distanceMeters) - shownMeters(plan.route.distanceMeters),
      );
    }
  });

  it('keeps provider names out of every sentence', async () => {
    const response = await trip(nine, ['fuel', 'coffee']).run();
    expect(ourWords(response)).not.toMatch(/Name |Puffin/);
  });

  it('says when the destination is closed, without ranking or refusing anything', async () => {
    const closed = (openingHours: OpeningHours | null) =>
      new FakeMapsAdapter({ places: [{ ...MALL, openingHours }, ...nine] });
    const run = async (hours: OpeningHours | null) =>
      expectKind(await trip([], ['fuel'], {}, { maps: closed(hours) }).run(), 'plan');
    const [warned, unknown] = [await run(NEVER), await run(null)];
    const hours = 'Opening hours not verified for Stop 1.';
    expect(warned.warnings).toEqual([
      'The destination appears to be closed at your arrival time.',
      hours,
    ]);
    expect(warned.constraintSummary.map((c) => c.kind)).toContain('destination_hours');
    expect(unknown.warnings).toEqual([hours]);
    expect(unknown.constraintSummary.map((c) => c.kind)).not.toContain('destination_hours');
    expect(namesOf(warned)).toEqual(namesOf(unknown));
  });

  it('plans around wishes it cannot check, and says so', async () => {
    const extra = { unsupported: ['budget', 'scenic'] };
    const plan = expectKind(await trip(nine, ['fuel'], extra).run(), 'plan');
    const unsupported = plan.constraintSummary.filter((c) => c.strength === 'unsupported');
    expect(unsupported.map((c) => c.status)).toEqual(['not_applied', 'not_applied']);
    expect(unsupported[0]?.note).toBe('Budget is not supported yet, so it was not applied.');
    expect(unsupported[1]?.note).toContain("Scenic routes aren't supported");
  });

  it('leaves out an optional stop that has no place, and says so', async () => {
    const plan = expectKind(await trip([fuel('f', 0.5)], ['fuel', prefer('coffee')]).run(), 'plan');
    expect(namesOf(plan)).toEqual(['Name f', 'Puffin Plaza']);
    expect(plan.constraintSummary[1]).toEqual({
      kind: 'stop',
      strength: 'prefer',
      status: 'not_satisfied',
      label: 'Coffee stop',
      note: 'Optional, left out: no verified place was found on the way.',
    });
  });

  it('needs no matrix for a trip without stops', async () => {
    const { run, count } = trip([], []);
    const plan = expectKind(await run(), 'plan');
    expect(plan.counts).toEqual({ evaluated: 1, verified: 1 });
    expect([count('computeMatrix'), count('computeRoute')]).toEqual([0, 1]);
  });

  it('survives one failed verification', async () => {
    class OneBroken extends FakeMapsAdapter {
      override computeRoute(args: ComputeRouteArgs, signal?: AbortSignal) {
        if (JSON.stringify(args.intermediates).includes('fuel0')) this.failNext(1);
        return super.computeRoute(args, signal);
      }
    }
    const { run } = trip([], ['fuel'], {}, { maps: new OneBroken({ places: [MALL, ...nine] }) });
    const response = await run();
    expect(namesOf(expectKind(response, 'plan'))).toEqual(['Name fuel1', 'Puffin Plaza']);
    expect(toolCodes(response).at(-1)).toBe('solve_constraints:ok');
  });
});

describe('the day of a deadline', () => {
  const clock = fakeClock('2026-12-19T14:30:00.000Z'); // 11:00 in St. John's
  const ask = (text: string, time: string, day = 'today') => {
    const script = [
      { tools: [intent([], time, undefined, { deadline_day: day }), SEARCH] },
      { tools: [SOLVE] },
    ];
    return planner({ script, clock }).run({ text });
  };

  it('"by noon tomorrow" at 11:00 is noon of the next day', async () => {
    const response = await ask('Take me to Puffin Plaza by noon tomorrow', '12:00', 'tomorrow');
    const { deadline, timing, explanation } = expectKind(response, 'plan');
    expect(deadline).toMatchObject({ status: 'on_time', display: '12:00 PM tomorrow NT' });
    const noonTomorrow = Date.parse('2026-12-20T15:30:00.000Z');
    expect(deadline?.marginMinutes).toBe(
      Math.floor((noonTomorrow - Date.parse(timing.arrivalIso)) / 60_000),
    );
    expect(explanation).toMatch(
      /24 hours \d+ minutes? before your deadline of 12:00 PM tomorrow NT/,
    );
  });

  it('is refused as tomorrow when the user did not say so', async () => {
    const response = await ask('Take me to Puffin Plaza by noon', '12:00', 'tomorrow');
    expect(toolCodes(response)).toContain('record_intent:ungrounded_day');
    expect(response.kind).not.toBe('plan');
  });

  it('"by Monday at 3" is not checked, and the plan says so', async () => {
    const response = await ask('Take me to Puffin Plaza by Monday at 3', '15:00');
    const plan = expectKind(response, 'plan');
    expect(plan.deadline).toMatchObject({ status: 'unresolvable_time', marginMinutes: null });
    expect(plan.explanation).toContain(
      'Your deadline of 3:00 PM NT on another day could not be checked.',
    );
    expect(plan.constraintSummary.find(({ kind }) => kind === 'deadline')).toMatchObject({
      status: 'unknown',
      note: 'Only a deadline today or tomorrow can be checked.',
    });
  });
});

describe('when nothing fits', () => {
  const places = [fuel('f', 0.3), coffee('c', 0.5), pharmacy('p', 0.7)];

  it('reports what was checked, and an option with a later arrival', async () => {
    const { run } = trip(places, ['fuel', 'coffee', 'pharmacy'], within(20));
    const response = await run({ text: IN_20 });
    const none = expectKind(response, 'no_feasible_plan');
    expect(PlanTurnResponse.parse(response)).toEqual(response);
    expect(none.counts).toEqual({ evaluated: 6, verified: 3 });
    expect(none.message).toBe(
      "None of the 3 plans checked with real routes meets every requirement. 3 other plans weren't checked; by estimate they don't fit either.",
    );
    expect(none.binding).toEqual([expect.stringMatching(/^Arrive by /)]);
    expect(none.options.map((option) => option.change)).toEqual(['relax_deadline']);
    const [later] = none.options;
    expect(later?.deadline?.status).toBe('at_risk');
    expect(later?.deadline?.marginMinutes).toBe(0);
    expect(later?.proposalId).toBeTruthy();
    // [second review, M6] The later time is ours. Theirs is said with it, also among the requirements.
    const [asked] = none.binding;
    const theirs = asked?.replace('Arrive by ', '');
    expect(later?.deadline?.askedFor).toBe(theirs);
    expect(later?.deadline?.display).not.toBe(theirs);
    expect(later?.constraintSummary.find(({ kind }) => kind === 'deadline')?.note).toContain(
      `Your own deadline was ${theirs ?? ''}.`,
    );
    expect(ourWords(response)).not.toMatch(/impossible|minimal/i);
  });

  it('offers no change that cannot fit, and stays within the route limit', async () => {
    // Gas and coffee alone are 17 minutes of stops, so dropping the pharmacy does not help enough.
    // Dropping both does.
    const stops = ['fuel', prefer('coffee'), prefer('pharmacy')];
    const { run, count } = trip(places, stops, within(16));
    const none = expectKind(
      await run({ text: 'Take me to Puffin Plaza in 16 minutes' }),
      'no_feasible_plan',
    );
    expect(none.options.map((option) => option.change)).toEqual(['drop_stop', 'relax_deadline']);
    expect(none.calls.routes).toBe(count('computeRoute'));
    expect(none.calls.routes).toBeLessThanOrEqual(1 + 5 + 3);
  });

  it('drops an optional stop when that is what makes the trip fit', async () => {
    const { run } = trip(places, ['fuel', prefer('pharmacy')], within(14));
    const none = expectKind(
      await run({ text: 'Take me to Puffin Plaza in 14 minutes' }),
      'no_feasible_plan',
    );
    const drop = none.options.find((option) => option.change === 'drop_stop');
    expect(drop && namesOf(drop)).toEqual(['Name f', 'Puffin Plaza']);
    expect(['on_time', 'at_risk']).toContain(drop?.deadline?.status);
  });

  describe('"arrive later" when some stops were only optional', () => {
    const ask = async (amount: number, stops: (string | FakeStop)[]) => {
      const { run, count } = trip(places, stops, within(amount));
      const text = `Take me to Puffin Plaza in ${amount} minutes`;
      const none = expectKind(await run({ text }), 'no_feasible_plan');
      expect(count('computeRoute')).toBeLessThanOrEqual(1 + 5 + 3);
      return none;
    };

    it('leaves them out, says so, and arrives no later than needed', async () => {
      const none = await ask(8, ['fuel', prefer('coffee'), prefer('pharmacy')]);
      const alone = await ask(8, ['fuel']);
      expect(none.options.map(({ change }) => change)).toEqual(['relax_deadline']);
      const [later] = none.options;
      expect(later && namesOf(later)).toEqual(['Name f', 'Puffin Plaza']);
      expect(later?.timing.arrivalIso).toBe(alone.options[0]?.timing.arrivalIso);
      expect(later?.summary).toMatch(
        /^Arrive by .+ instead of .+ \(\d+ minutes? later\), without the optional stops \(Coffee, Pharmacy\)\. That leaves no spare time\.$/,
      );
      expect(
        later?.constraintSummary.filter(({ note }) => note === 'Optional, left out.'),
      ).toHaveLength(2);
    });

    it('keeps the stop out when the real route is too slow for that as well', async () => {
      const maps = new FakeMapsAdapter({ places: [MALL, ...places] });
      maps.routeSlowdown = ({ intermediates }) => (intermediates.length > 0 ? 2 : 1);
      const { run } = trip([], ['fuel', prefer('pharmacy')], within(14), { maps });
      const text = 'Take me to Puffin Plaza in 14 minutes';
      const none = expectKind(await run({ text }), 'no_feasible_plan');
      expect(none.options.map(({ change }) => change)).toEqual(['relax_deadline']);
      expect(none.options[0] && namesOf(none.options[0])).toEqual(['Name f', 'Puffin Plaza']);
      expect(none.options[0]?.summary).toContain('without the optional stop (Pharmacy)');
    });

    it('offers to leave out all of them when that alone makes the trip fit', async () => {
      // Without the pharmacy alone it is still too late.
      const none = await ask(16, ['fuel', prefer('coffee'), prefer('pharmacy')]);
      const [drop, later] = none.options;
      expect(drop?.change).toBe('drop_stop');
      expect(drop && namesOf(drop)).toEqual(['Name f', 'Puffin Plaza']);
      expect(drop?.summary).toMatch(
        /^Leave out the optional stops \(Coffee, Pharmacy\) and arrive/,
      );
      // Arriving later is then for those who want every stop.
      expect(later?.change).toBe('relax_deadline');
      expect(later && namesOf(later)).toHaveLength(4);
      expect(later?.summary).toMatch(/^Keep every stop and arrive by/);
    });
  });

  it('plans with a nearer place from beyond the first three when that fits', async () => {
    const far = [0, 1, 2].map((i) => fuel(`far${i}`, 0.5, 0.04 + i * 0.001));
    const { run } = trip([...far, fuel('near', 0.5)], ['fuel'], within(20));
    const plan = expectKind(await run({ text: IN_20 }), 'plan');
    expect(namesOf(plan)).toEqual(['Name near', 'Puffin Plaza']);
    expect(plan.note).toBe('Found when rechecking a nearer place.');
  });

  it('names the stop that has no usable place, and claims no plans', async () => {
    const { run, proposals, count } = trip([coffee('c', 0.5)], ['fuel', 'coffee']);
    const none = expectKind(await run(), 'no_feasible_plan');
    expect(none.constraintSummary[0]).toMatchObject({
      label: 'Gas station stop',
      status: 'not_satisfied',
    });
    expect(none.rejected.map(({ category }) => category)).not.toContain('fuel');
    expect(proposals.created).toHaveLength(0);
    expect(count('computeRoute')).toBe(1); // the direct route, and none through a made-up stop
    expect(none.counts).toEqual({ evaluated: 0, verified: 0 });
    expect(none.message).toContain('a required stop has no usable place');
    expect(none.binding).toEqual(['Gas station: no verified place was found on the way']);
    expect(none.options).toEqual([]);
    expect(none.hint).toBeTruthy();
  });

  describe('[second review, M3] when no place meets what is required', () => {
    const DIESEL = { fuel_type: { type: 'diesel', strength: 'must' } };
    const unknown = (id: string) => fuel(id, 0.5);
    const without = (id: string) => fuel(id, 0.5, 0, { fuelTypes: ['regular_unleaded'] });
    const ask = async (places: Place[]) => {
      const { run } = trip(places, ['fuel'], DIESEL);
      const text = 'Take me to Puffin Plaza and get diesel on the way';
      return expectKind(await run({ text }), 'no_feasible_plan');
    };

    it.each([
      [
        'all of them say that they do not',
        [without('a'), without('b')],
        'none of the 2 places found on the way meets your requirements',
        'not_satisfied',
      ],
      [
        'none of them says it',
        [unknown('a'), unknown('b')],
        'none of the 2 places found on the way reports everything that you require',
        'unknown',
      ],
      [
        'the only one does not say it',
        [unknown('a')],
        'the only place found on the way does not report everything that you require',
        'unknown',
      ],
      [
        'some do not say it',
        [without('a'), unknown('b'), unknown('c')],
        'of the 3 places found on the way, 1 does not meet your requirements, and 2 do not report everything that you require',
        'unknown',
      ],
    ])('%s', async (_, places, says, status) => {
      const none = await ask(places);
      expect(none.binding).toEqual([`Gas station: ${says}`]);
      expect(none.constraintSummary[0]).toMatchObject({
        label: 'Gas station stop',
        status,
        note: `${says}.`,
      });
    });

    it('names no later time, and no other version that was not tried', async () => {
      const none = await ask([unknown('a')]);
      expect(none.hint).toBe('Try another place, or leave out a requirement.');
    });
  });

  it('[second review, M3] says that another version was tried when it was', async () => {
    // The fourth is nearer than the first three, and still too far away.
    const far = [0, 1, 2].map((i) => fuel(`far${i}`, 0.5, 0.06 + i * 0.001));
    const { run } = trip([...far, fuel('nearer', 0.5, 0.04)], ['fuel'], {
      max_detour_minutes: { value: 1, strength: 'must' },
    });
    const text = 'Take me to Puffin Plaza and get gas, at most 1 minute of detour';
    const none = expectKind(await run({ text }), 'no_feasible_plan');
    expect(none.binding).toEqual(['At most 1 minute of extra driving']);
    expect(none.hint).toBe(
      'No changed version of this trip could be verified either. Try another place, or leave out a requirement.',
    );
  });

  it('refuses by must and only notes by prefer that access is not reported', async () => {
    const extra = (strength: string) => ({
      accessibility: { need: 'wheelchair_entrance', strength },
    });
    const none = expectKind(
      await trip([fuel('f', 0.5)], ['fuel'], extra('must')).run(),
      'no_feasible_plan',
    );
    expect(none.rejected).toMatchObject([{ reasons: ['accessibility_unknown'] }]);
    const plan = expectKind(await trip([fuel('f', 0.5)], ['fuel'], extra('prefer')).run(), 'plan');
    expect(plan.constraintSummary.find((c) => c.kind === 'accessibility')?.status).toBe('unknown');
  });

  it('verifies two more when the first three turn out late', async () => {
    const maps = new FakeMapsAdapter({
      places: [MALL, fuel('a', 0.3), fuel('b', 0.5), fuel('c', 0.6), coffee('d', 0.4)],
    });
    maps.routeSlowdown = ({ intermediates }) => (intermediates.length > 0 ? 4 : 1);
    const { run, count } = trip([], ['fuel', 'coffee'], within(22), { maps });
    const none = expectKind(
      await run({ text: 'Take me to Puffin Plaza in 22 minutes' }),
      'no_feasible_plan',
    );
    expect(none.counts.verified).toBe(5);
    expect(count('computeRoute')).toBeLessThanOrEqual(1 + 5 + 3);
  });
});

describe('ranking the same plans again', () => {
  // A is quicker. B is a little off the way, and accessible.
  const two = [fuel('a', 0.5), fuel('b', 0.5, 0.01, accessible)];
  const minute = 60_000;

  it('uses another objective without the model and without a new route', async () => {
    const { run, again, model, count, proposals } = trip(two, ['fuel']);
    const first = expectKind(await run(), 'plan');
    expect(namesOf(first)[0]).toBe('Name a');
    const [asked, routes] = [model.requests.length, count('computeRoute')];
    const second = await again(first.solveId, 'accessible_first');
    if (second.kind !== 'plan') throw new Error(second.kind);
    expect(namesOf(second)[0]).toBe('Name b');
    expect(second.solveId).toBe(first.solveId);
    expect(second.proposalId).not.toBe(first.proposalId);
    expect([model.requests.length, count('computeRoute')]).toEqual([asked, routes]);
    expect(proposals.created).toHaveLength(4);
  });

  it('makes fewer stops under fewest_stops, and never drops a required one', async () => {
    const { run, again, model } = trip(
      [fuel('a', 0.5), coffee('c', 0.3)],
      ['fuel', prefer('coffee')],
    );
    const first = expectKind(await run(), 'plan');
    expect(namesOf(first)).toEqual(['Name c', 'Name a', 'Puffin Plaza']);
    expect(first.allStopsRequired).toBe(false);
    const asked = model.requests.length;
    const second = await again(first.solveId, 'fewest_stops');
    if (second.kind !== 'plan') throw new Error(second.kind);
    expect(namesOf(second)).toEqual(['Name a', 'Puffin Plaza']);
    expect(second.counts.evaluated).toBeGreaterThan(first.counts.evaluated);
    expect(model.requests).toHaveLength(asked);
  });

  it('computes one route at most once the old ones are stale', async () => {
    const clock = fakeClock();
    const { run, again, count } = trip(two, ['fuel'], {}, { clock });
    const first = expectKind(await run(), 'plan');
    clock.advance(6 * minute);
    const before = count('computeRoute');
    const second = await again(first.solveId, 'accessible_first');
    expect(second.kind).toBe('plan');
    expect(count('computeRoute')).toBe(before + 1);
    if (second.kind === 'plan') {
      expect(second.alternatives).toEqual([]); // the others are no longer verified
      expect(Date.parse(second.timing.arrivalIso)).toBeGreaterThan(
        Date.parse(first.timing.arrivalIso),
      );
    }
  });

  /** Only quick plans are verified at first. The accessible station is the slowest by far. */
  function unverifiedWinner(slowdown = 1) {
    const slow = fuel('slow', 0.5, 0.02, accessible);
    const quick = [fuel('quick0', 0.5), fuel('quick1', 0.5, 0.0001)];
    const maps = new FakeMapsAdapter({
      places: [MALL, ...quick, slow, coffee('x', 0.5), coffee('y', 0.5, 0.0001)],
    });
    maps.routeSlowdown = (args) =>
      JSON.stringify(args.intermediates).includes('slow') ? slowdown : 1;
    return trip([], ['fuel', 'coffee'], within(40), { maps });
  }
  const IN_40 = { text: 'Take me to Puffin Plaza in 40 minutes' };

  it('verifies a new winner with one route', async () => {
    const { run, again, count } = unverifiedWinner();
    const first = expectKind(await run(IN_40), 'plan');
    const before = count('computeRoute');
    const second = await again(first.solveId, 'accessible_first');
    expect(second.kind === 'plan' && namesOf(second).join()).toContain('slow');
    expect(count('computeRoute')).toBe(before + 1);
  });

  it.each(['its route fails', 'it turns out too late'])(
    'falls back to the best verified plan when %s',
    async (why) => {
      const fails = why === 'its route fails';
      const { run, again, count, maps } = unverifiedWinner(fails ? 1 : 20);
      const first = expectKind(await run(IN_40), 'plan');
      const before = count('computeRoute');
      if (fails) maps.failNext(1);
      const second = await again(first.solveId, 'accessible_first');
      expect(second.kind === 'plan' && namesOf(second).join()).toContain('quick');
      expect(count('computeRoute')).toBe(before + 1);
    },
  );

  it('reports the maps failure when no verified plan is left, and replaces nothing', async () => {
    const clock = fakeClock();
    const context = trip(two, ['fuel'], {}, { clock });
    const first = expectKind(await context.run(), 'plan');
    const stored = context.proposals.created.length;
    clock.advance(6 * minute);
    context.maps.failNext(99);
    await expect(context.again(first.solveId, 'accessible_first')).rejects.toMatchObject({
      name: 'ProviderUnavailable',
      retryable: true,
    });
    expect(context.proposals.created).toHaveLength(stored);
    context.maps.failNext(0); // and once maps answers again, so does the ranking
    expect((await context.again(first.solveId, 'accessible_first')).kind).toBe('plan');
  });

  it('says to plan again only when the route was computed and failed', async () => {
    const clock = fakeClock();
    const maps = new FakeMapsAdapter({ places: [MALL, ...two] });
    const context = trip([], ['fuel'], within(20), { clock, maps });
    const first = expectKind(await context.run({ text: IN_20 }), 'plan');
    const stored = context.proposals.created.length;
    clock.advance(6 * minute);
    maps.routeSlowdown = () => 20;
    const second = await context.again(first.solveId, 'accessible_first');
    if (second.kind !== 'no_feasible_plan') throw new Error(second.kind);
    expect(second.options).toEqual([]);
    expect(second.hint).toMatch(/^Plan again/);
    expect(second.message).toMatch(/^The only plan checked with a real route does not meet/);
    expect(context.proposals.created).toHaveLength(stored);
  });

  it('is refused for another session and after 15 minutes', async () => {
    const clock = fakeClock();
    const { run, again } = trip(two, ['fuel'], {}, { clock });
    const { solveId } = expectKind(await run(), 'plan');
    const missing = { status: 404, code: 'solve_not_found' };
    await expect(again(solveId, 'fastest', 'someone-else')).rejects.toMatchObject(missing);
    await expect(again('sv_unknown', 'fastest')).rejects.toMatchObject(missing);
    clock.advance(15 * minute);
    await expect(again(solveId, 'fastest')).rejects.toMatchObject(missing);
  });
});

describe('[F13] hours that end before the visit', () => {
  it('plans a stop past the cut-off with the warning, not as closed', async () => {
    const cut: OpeningHours = {
      kind: 'dated',
      periods: [{ open: 0, close: 60, truncated: true }],
    };
    const { run } = trip([fuel('f', 0.5, 0, { openingHours: cut })], ['fuel']);
    const plan = expectKind(await run(), 'plan');
    expect(plan.warnings).toEqual(['Opening hours not verified for Stop 1.']);
  });
});

describe('[D14] places that were never compared', () => {
  const yes = accessible;
  const no = { accessibility: { wheelchairParking: false, wheelchairEntrance: false } };
  const need = { accessibility: { need: 'wheelchair_entrance', strength: 'must' } };
  const MUST = `${IN_20}. It must have a wheelchair accessible entrance.`;
  const mall = { ...MALL, ...yes };
  const slow = [0, 1, 2].map((i) => fuel(`slow${i}`, 0.5, 0.05 + i * 0.01, yes));
  const unfit = [0, 1].map((i) => fuel(`unfit${i}`, 0.5, i * 0.001, no));
  /** The nearest to the way, and in reality the slowest. */
  const jam = fuel('jam', 0.5, 0, yes);
  const quick = [0, 1].map((i) => fuel(`quick${i}`, 0.5, 0.002 + i * 0.001, yes));
  const jammed = (places: Place[]) => {
    const maps = new FakeMapsAdapter({ places: [mall, ...places] });
    maps.routeSlowdown = ({ intermediates: [via] }) =>
      via && 'placeId' in via && via.placeId === jam.placeId ? 20 : 1;
    return maps;
  };
  const ask = async (places: Place[]) => {
    const { run } = trip([], ['fuel'], { ...within(20), ...need }, { maps: jammed(places) });
    return run({ text: MUST });
  };

  it('counts them in the headline and at the end of a list that was cut', async () => {
    const none = expectKind(await ask([...slow, ...unfit, jam, ...quick]), 'no_feasible_plan');
    expect(none.message).toBe(
      'None of the 3 plans evaluated (3 verified) meets every requirement. Not every place was checked in full: 3 more were not compared, because three others came first.',
    );
    expect(none.rejected).toHaveLength(5);
    expect(none.notCompared).toEqual([
      'Gas station: and 3 more not compared, because three others came first.',
    ]);
  });

  it('counts only what the list does not show', async () => {
    const none = expectKind(await ask([...slow, jam, ...quick]), 'no_feasible_plan');
    expect(none.message).toContain('3 more were not compared');
    expect(none.notCompared).toEqual([
      'Gas station: and 1 more not compared, because three others came first.',
    ]);
  });

  it('speaks of one place in the singular, and lists it without an extra line', async () => {
    const none = expectKind(await ask([...slow, jam]), 'no_feasible_plan');
    expect(none.message).toContain('1 more was not compared');
    expect(none.notCompared).toBeUndefined();
  });

  it('says nothing when every place was compared', async () => {
    const none = expectKind(await ask(slow), 'no_feasible_plan');
    expect(none.message).not.toContain('Not every place');
    expect(none.notCompared).toBeUndefined();
  });
});

describe('[D14] stops that are open come before those that cannot be', () => {
  /** Saturday 19:16 in St. John's, which is UTC-3:30. */
  const EVENING = '2026-12-19T22:46:00.000Z';
  const until = (hour: number): OpeningHours => ({
    kind: 'weekly',
    periods: [{ open: 6 * 1440 + 420, close: 6 * 1440 + hour * 60, truncated: false }],
  });
  const closed = { openingHours: until(19) };
  /** Twenty in provider order, of which only the fourth is open. */
  const cafes = (aside: (i: number) => number) =>
    Array.from({ length: 20 }, (_, i) =>
      coffee(`cafe${i}`, 0.5, aside(i), i === 3 ? { openingHours: until(22) } : closed),
    );
  const ask = async (places: Place[]) => {
    const { run, count } = trip(places, ['coffee'], {}, { clock: fakeClock(EVENING) });
    return { response: await run(), count };
  };

  it.each([
    ['no other place is nearer', (i: number) => 0.001 * (i + 1)],
    ['the nearest other place is closed', (i: number) => 0.001 * (20 - i)],
  ])('finds the open fourth of 20 cafes when %s', async (_, aside) => {
    const { response, count } = await ask(cafes(aside));
    const plan = expectKind(response, 'plan');
    expect(namesOf(plan)).toEqual(['Name cafe3', 'Puffin Plaza']);
    expect(plan.note).toBeUndefined();
    expect(count('searchText')).toBe(2); // the destination and the cafes
    expect(count('computeMatrix')).toBe(1);
    expect(plan.calls).toEqual({ searches: 1, matrixElements: 16, routes: 4 });
    // In provider order, and only the third was moved back over the limit.
    const why = 'not compared, because three others came first';
    expect(plan.rejected.map(({ name, explanation }) => [name, explanation])).toEqual([
      ['Name cafe0', 'closed when you would arrive'],
      ['Name cafe1', 'closed when you would arrive'],
      ['Name cafe2', `${why}, with places not open for the visit put last`],
      ['Name cafe4', why],
      ['Name cafe5', why],
    ]);
    expect(plan.notCompared).toEqual([
      'Coffee: and 14 more not compared, because three others came first.',
    ]);
  });

  it('says that closed places were put last when none of the open ones fits either', async () => {
    const shut = coffee('shut', 0.5, 0, closed);
    const slow = [0, 1, 2].map((i) => coffee(`slow${i}`, 0.5, 0.05 + i * 0.01));
    const opts = { clock: fakeClock(EVENING) };
    const { run } = trip([shut, ...slow], ['coffee'], within(20), opts);
    const none = expectKind(await run({ text: IN_20 }), 'no_feasible_plan');
    expect(none.message).toBe(
      'None of the 3 plans evaluated (3 verified) meets every requirement. Not every place was checked in full: 1 more was not compared, because three others came first, with places not open for the visit put last.',
    );
    expect(none.binding).toEqual([expect.stringContaining('Arrive by')]);
  });

  it('still says that nothing fits when all of them are closed, without more calls', async () => {
    const all = cafes((i) => 0.001 * (i + 1)).map((place) => ({ ...place, ...closed }));
    const { response } = await ask(all);
    const none = expectKind(response, 'no_feasible_plan');
    expect(none.binding).toEqual(['Stops open for the whole visit']);
    expect(none.message).toMatch(/17 more were not compared, because three others came first\.$/);
    expect(none.calls).toEqual({ searches: 1, matrixElements: 16, routes: 4 });
  });

  describe('when all of them are closed', () => {
    /** Today is Saturday the 19th. They open on Sunday, by the hours of these very days. */
    const sunday = (hour: number): { openingHours: OpeningHours } => ({
      openingHours: {
        kind: 'dated',
        periods: [
          {
            open: clockMinutes(2026, 12, 20, hour, 0),
            close: clockMinutes(2026, 12, 20, 18, 0),
            truncated: false,
          },
        ],
      },
    });
    const messageFor = async (places: Place[]) =>
      expectKind((await ask(places)).response, 'no_feasible_plan');

    it('says that they were found, and when the nearest one opens', async () => {
      // The nearest of all is the fifth of the search, so it is not even compared.
      const places = [0.01, 0.02, 0.03, 0.04, 0.001].map((aside, i) =>
        coffee(`c${i}`, 0.5, aside, sunday(8 + i)),
      );
      const none = await messageFor(places);
      expect(none.message).toMatch(
        /^Coffee: all 5 places found on the way are closed when you would arrive\. The nearest one opens on Sun, Dec 20 at 12:00 PM NT\. /,
      );
      expect(none.rejected[0]).toMatchObject({ label: 'Coffee', name: 'Name c4' });
      expect(ourWords((await ask(places)).response)).not.toMatch(/Name /);
    });

    it('says it of a single place, and that only its usual hours are known', async () => {
      const usual: OpeningHours = {
        kind: 'weekly',
        periods: [{ open: 540, close: 1020, truncated: false }], // Sunday from 9 to 5
      };
      const none = await messageFor([coffee('one', 0.5, 0, { openingHours: usual })]);
      expect(none.message).toMatch(
        /^Coffee: the only place found on the way is closed when you would arrive\. By its usual hours, it opens on Sun, Dec 20 at 9:00 AM NT\. /,
      );
    });

    it('[second review, M3] uses the words of the user for a stop that they named', async () => {
      const place = coffee('bean', 0.5, 0, { name: 'Jumping Bean', ...sunday(9) });
      const stop = { category: 'coffee', strength: 'must', place_query: 'jumping bean' };
      const { run } = trip([place], [stop as FakeStop], {}, { clock: fakeClock(EVENING) });
      const none = expectKind(
        await run({ text: 'Take me to Puffin Plaza and stop at Jumping BEAN' }),
        'no_feasible_plan',
      );
      expect(none.message).toMatch(
        /^"Jumping BEAN": the only place found on the way is closed when you would arrive\. It opens on Sun, Dec 20 at 9:00 AM NT\. /,
      );
      expect(none.rejected).toMatchObject([{ label: '"Jumping BEAN"', name: 'Jumping Bean' }]);
      expect(none.hint).toContain('Try a later time');
    });

    it('invents no opening time', async () => {
      const none = await messageFor([coffee('one', 0.5, 0, { openingHours: NEVER })]);
      expect(none.message).toMatch(
        /is closed when you would arrive\. Google does not say when it opens next\. /,
      );
    });

    it('says nothing of the kind while one of them may be open', async () => {
      const slow = coffee('slow', 0.5, 0.05); // its hours are not known
      const { run } = trip([coffee('shut', 0.5, 0, closed), slow], ['coffee'], within(20), {
        clock: fakeClock(EVENING),
      });
      const none = expectKind(await run({ text: IN_20 }), 'no_feasible_plan');
      expect(none.message).toMatch(/^None of/);
    });
  });

  it('gives the one try for a nearer place to one that may be open', async () => {
    // The nearest of all is closed, and was moved behind the limit.
    const shut = coffee('shut', 0.5, 0, closed);
    const slow = [0, 1, 2].map((i) => coffee(`slow${i}`, 0.5, 0.05 + i * 0.01));
    const opts = { clock: fakeClock(EVENING) };
    const { run } = trip(
      [shut, ...slow, coffee('quick', 0.5, 0.002)],
      ['coffee'],
      within(20),
      opts,
    );
    const plan = expectKind(await run({ text: IN_20 }), 'plan');
    expect(namesOf(plan)).toEqual(['Name quick', 'Puffin Plaza']);
    expect(plan.note).toBe('Found when rechecking a nearer place.');
  });

  it('fills each of two stops with open places', async () => {
    const shut = [0, 1, 2].flatMap((i) => [
      coffee(`shutC${i}`, 0.5, i * 0.001, closed),
      fuel(`shutF${i}`, 0.3, i * 0.001, closed),
    ]);
    const places = [...shut, coffee('openC', 0.5, 0.004), fuel('openF', 0.3, 0.004)];
    const { run } = trip(places, ['fuel', 'coffee'], {}, { clock: fakeClock(EVENING) });
    const plan = expectKind(await run(), 'plan');
    expect(namesOf(plan)).toEqual(['Name openF', 'Name openC', 'Puffin Plaza']);
    expect(plan.calls).toEqual({ searches: 2, matrixElements: 49, routes: 4 });
  });
});

describe('a deadline tomorrow', () => {
  const NOTE = "Departure-time planning isn't supported. Times assume you leave now.";
  const notesFor = async (text: string, extra: Record<string, unknown>) =>
    expectKind(await trip([], [], extra).run({ text }), 'plan').notes;
  const clock = (arrival_deadline_local: string, deadline_day: string) => ({
    arrival_deadline_local,
    deadline_day,
  });

  it('says that the times are those of leaving now', async () => {
    const noon = 'Take me to Puffin Plaza by noon tomorrow';
    expect(await notesFor(noon, clock('12:00', 'tomorrow'))).toEqual([NOTE]);
  });

  it('says nothing of it for today or a length of time', async () => {
    const six = 'Take me to Puffin Plaza by 6 pm';
    expect(await notesFor(six, clock('18:00', 'today'))).toEqual([]);
    expect(await notesFor(IN_20, within(20))).toEqual([]);
    const overnight = 'Take me to Puffin Plaza in 20 hours';
    const hours = { arrival_within: { amount: 20, unit: 'hours' } };
    expect(await notesFor(overnight, hours)).toEqual([]);
  });
});
