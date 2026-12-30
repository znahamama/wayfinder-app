// The solver on synthetic matrices and routes. No network, no database, a fixed departure time.
import { describe, expect, it } from 'vitest';
import type { Category, Objective, Strength } from '@wayfinder/shared';
import { deadlineAt } from '../src/ai/deadlineCheck.js';
import type { StopKind } from '../src/ai/stopKind.js';
import type { OpeningHours } from '../src/maps/hours.js';
import type { Place } from '../src/maps/types.js';
import { arrivalWindow, buildPool } from '../src/solver/candidates.js';
import { enumeratePlans } from '../src/solver/enumerate.js';
import { evaluatePlan } from '../src/solver/evaluate.js';
import {
  bindingViolations,
  eligiblePlans,
  feasiblePlans,
  firstToVerify,
  leastLatePlan,
  nextToVerify,
  planWithNearerStop,
  planWithoutLastOptional,
  uncheckedPlans,
  verificationOrder,
} from '../src/solver/select.js';
import {
  MAX_PLANS,
  type Constraints,
  type EvaluatedPlan,
  type Leg,
  type PlanShape,
} from '../src/solver/types.js';

const ZONE = 'America/St_Johns';
const NOW = Date.parse('2026-12-19T17:30:00.000Z'); // Saturday 14:00
const MIN = 60_000;
const OBJECTIVES: Objective[] = [
  'fastest',
  'shortest_distance',
  'accessible_first',
  'fewest_stops',
];

const place = (id: string, extra: Partial<Place> = {}): Place => ({
  placeId: id,
  name: `Place ${id}`,
  location: { lat: 47.5, lng: -52.7 },
  types: [],
  openNow: null,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  ...extra,
});
const entrance = (value: boolean | null) => ({
  accessibility: { wheelchairParking: null, wheelchairEntrance: value },
});
/** Open today until this many minutes after the departure. */
const openUntil = (minutes: number): OpeningHours => ({
  kind: 'weekly',
  periods: [{ open: 6 * 1440, close: 6 * 1440 + 14 * 60 + minutes, truncated: false }],
});
const DESTINATION = place('end');

const stop = (category: Category, strength: Strength = 'must') => ({ category, strength });
const constraints = (extra: Partial<Constraints> = {}): Constraints => ({
  stops: [],
  orderFixed: false,
  deadline: null,
  accessibility: null,
  fuelType: null,
  maxDetourMinutes: null,
  unsupported: [],
  ...extra,
});
const due = (minutes: number, strength: Strength = 'must') => ({
  value: deadlineAt(NOW + minutes * MIN, NOW, ZONE),
  strength,
});

/** Minutes between two places, by id; "start" is the origin. 5 when not given. */
type Minutes = Record<string, number>;
const legsOf = (shape: Pick<PlanShape, 'stops'>, minutes: Minutes): Leg[] => {
  const ids = ['start', ...shape.stops.map((s) => s.candidate.place.placeId), 'end'];
  return ids.slice(1).map((to, i) => {
    const value = minutes[`${ids[i]}>${to}`] ?? 5;
    return { durationSeconds: value * 60, distanceMeters: value * 1000 };
  });
};

function problem(
  rules: Constraints,
  places: Partial<Record<StopKind, Place[]>>,
  estimates: Minutes = {},
  destination = DESTINATION,
) {
  const categories = [...new Set(rules.stops.map(({ category }) => category))];
  const pools = categories.map((category) => buildPool(category, places[category] ?? [], rules));
  const facts = { constraints: rules, destination, departMs: NOW, timeZone: ZONE };
  const evaluate = (shape: PlanShape, minutes: Minutes) =>
    evaluatePlan(shape, legsOf(shape, minutes), legsOf({ stops: [] }, minutes)[0] as Leg, facts);
  const plans: EvaluatedPlan[] = enumeratePlans(rules, pools).map((shape) => ({
    shape,
    routable: true,
    estimate: evaluate(shape, estimates),
    verified: null,
  }));
  /** The two rounds of verification, as the server runs them. */
  const verify = (real: Minutes = estimates, objective: Objective = 'fastest') => {
    const order = verificationOrder(plans, objective, rules);
    const run = (round: EvaluatedPlan[]) =>
      round.forEach((plan) => (plan.verified = evaluate(plan.shape, real)));
    run(firstToVerify(order));
    if (feasiblePlans(plans, objective, rules).length === 0) run(nextToVerify(order, rules, NOW));
    return plans.filter((plan) => plan.verified).length;
  };
  const winner = (objective: Objective = 'fastest') => {
    const [best] = feasiblePlans(plans, objective, rules);
    return best && ids(best.shape);
  };
  return { pools, plans, verify, winner };
}
const ids = (shape: PlanShape) => shape.stops.map((s) => s.candidate.place.placeId).join('>');
const three = (prefix: string, extra?: Partial<Place>) =>
  [1, 2, 3].map((n) => place(`${prefix}${n}`, extra));

describe('places that cannot be open come last', () => {
  /** Saturday 14:00, with a direct drive of 10 minutes: coffee may be reached until 15:30. */
  const poolOf = (
    hours: (OpeningHours | null)[],
    rules = constraints({ stops: [stop('coffee')] }),
  ) => {
    const places = hours.map((openingHours, i) => place(`c${i + 1}`, { openingHours }));
    const { kept, surplus, rejected } = buildPool(
      'coffee',
      places,
      rules,
      arrivalWindow(rules, NOW, 600, ZONE),
    );
    expect(rejected).toEqual([]);
    return [...kept, ...surplus].map(({ letter }) => letter).join('');
  };
  /** Minutes after the departure, on every Saturday. */
  const from = (open: number, close: number, truncated = false): OpeningHours => ({
    kind: 'weekly',
    periods: [{ open: 6 * 1440 + 840 + open, close: (6 * 1440 + 840 + close) % 10_080, truncated }],
  });
  const CLOSED = from(-300, -60);
  const OPEN = from(-300, 300);

  it('keeps the provider order when all are closed, all unknown or all open', () => {
    for (const hours of [CLOSED, null, OPEN])
      expect(poolOf([1, 2, 3, 4, 5].map(() => hours))).toBe('ABCDE');
  });

  it('puts only the closed ones behind, each group in provider order', () => {
    expect(poolOf([CLOSED, OPEN, CLOSED, null, OPEN])).toBe('BDEAC');
    expect(poolOf([{ kind: 'dated', periods: [] }, null])).toBe('BA'); // never opens
  });

  it('moves a place that closes during every visit, but not one that may just fit', () => {
    expect(poolOf([from(-300, 9), OPEN])).toBe('BA'); // coffee takes 10 minutes
    expect(poolOf([from(-300, 10), OPEN])).toBe('AB');
  });

  it('keeps a place that opens during the window', () => {
    expect(poolOf([from(90, 300), OPEN])).toBe('AB'); // at its very end
    expect(poolOf([from(91, 300), OPEN])).toBe('BA');
    expect(poolOf([from(20, 29), OPEN])).toBe('BA'); // open for less than a visit
  });

  it('reads a night that began the day before', () => {
    const night = (open: number, close: number) => from(open - 1440, close);
    expect(poolOf([night(480, 60), OPEN])).toBe('AB');
    expect(poolOf([night(480, 5), OPEN])).toBe('BA');
  });

  it('keeps a place whose hours are cut off or end within the window', () => {
    expect(poolOf([from(-300, 5, true), OPEN])).toBe('AB');
    const today = Date.UTC(2026, 11, 19) / MIN;
    const cut = { open: today, close: today + 845, truncated: true };
    expect(poolOf([{ kind: 'dated', periods: [cut] }, OPEN])).toBe('AB');
  });

  it('counts the shortest visit when two stops share the kind', () => {
    const two = [30, 5].map((dwellMinutes) => ({ ...stop('coffee'), dwellMinutes }));
    expect(poolOf([from(-300, 6), OPEN], constraints({ stops: two }))).toBe('AB');
    expect(poolOf([from(-300, 6), OPEN], constraints({ stops: two.slice(0, 1) }))).toBe('BA');
  });

  it('ends the window at a required deadline, unless that cannot be met anyway', () => {
    const last = (deadline: Constraints['deadline']) =>
      (arrivalWindow({ stops: [stop('coffee')], deadline }, NOW, 600, ZONE).lastMs - NOW) / MIN;
    expect(last(null)).toBe(90);
    expect(last(due(40))).toBe(40);
    expect(last(due(40, 'prefer'))).toBe(90);
    expect(last(due(600))).toBe(90);
    expect(last(due(5))).toBe(20); // the direct drive and the visit
  });
});

describe('limits', () => {
  const all = { fuel: three('f'), coffee: three('c'), pharmacy: three('p') };

  it('evaluates all 162 plans for three required stops', () => {
    const stops = [stop('fuel'), stop('coffee'), stop('pharmacy')];
    expect(problem(constraints({ stops }), all).plans).toHaveLength(162);
    expect(problem(constraints({ stops, orderFixed: true }), all).plans).toHaveLength(27);
  });

  it('never exceeds 256 plans, whatever is optional and however much is found', () => {
    const stops = (['fuel', 'coffee', 'pharmacy'] as const).map((c) => stop(c, 'prefer'));
    const many = { ...all, fuel: [...three('f'), ...three('g'), ...three('h')] };
    const { plans, pools } = problem(constraints({ stops }), many);
    expect(plans).toHaveLength(226); // 27 x 6 + 3 x 9 x 2 + 3 x 3 + 1
    expect(plans.length).toBeLessThanOrEqual(MAX_PLANS);
    expect(pools[0]?.kept).toHaveLength(3);
    expect(pools[0]?.surplus).toHaveLength(6);
  });

  it('uses each place once, and counts two stops of one kind only once per order', () => {
    const { plans } = problem(constraints({ stops: [stop('fuel'), stop('fuel')] }), all);
    expect(plans.map(({ shape }) => ids(shape)).sort()).toEqual([
      'f1>f2',
      'f1>f3',
      'f2>f1',
      'f2>f3',
      'f3>f1',
      'f3>f2',
    ]);
  });

  it('verifies at most five plans', () => {
    const rules = constraints({ stops: [stop('fuel'), stop('coffee')], deadline: due(30) });
    const { verify, winner, plans } = problem(rules, all);
    const slow: Minutes = Object.fromEntries(
      plans.map(({ shape }) => [`start>${shape.stops[0]?.candidate.place.placeId}`, 60]),
    );
    expect(verify(slow)).toBe(5);
    expect(winner()).toBeUndefined();
  });
});

describe('finding the plan that fits', () => {
  it('finds the 4th plan by estimate when it is the only feasible one', () => {
    const fuel = [place('a'), place('b'), place('c')];
    const coffee = [place('x'), place('y')];
    const rules = constraints({
      stops: [stop('fuel'), stop('coffee')],
      orderFixed: true,
      deadline: due(40),
    });
    // By estimate a>x, a>y, b>x, b>y, c>x, c>y. In reality only b>y is fast enough.
    const estimates = { 'start>a': 1, 'start>b': 2, 'start>c': 3, 'a>y': 5.4, 'b>y': 5.4 };
    const { plans, verify, winner } = problem(rules, { fuel, coffee }, estimates);
    const order = verificationOrder(plans, 'fastest', rules).map(({ shape }) => ids(shape));
    expect(order[3]).toBe('b>y');
    const verified = verify({ 'start>a': 60, 'b>x': 60, 'start>c': 60, 'start>b': 2 });
    expect(verified).toBeLessThanOrEqual(5);
    expect(winner()).toBe('b>y');
  });

  it('verifies plans that fit by estimate before better ranked ones that do not', () => {
    // Four plans through the slow stations rank first by access: more than the first round takes.
    const fuel = [
      place('slow1', entrance(true)),
      place('slow2', entrance(true)),
      place('quick', entrance(false)),
    ];
    const rules = constraints({
      stops: [stop('fuel'), stop('coffee')],
      orderFixed: true,
      deadline: due(40),
    });
    const { plans, verify, winner } = problem(
      rules,
      { fuel, coffee: [place('x'), place('y')] },
      { 'start>slow1': 60, 'start>slow2': 60 },
    );
    const order = verificationOrder(plans, 'accessible_first', rules);
    expect(order).toHaveLength(6);
    expect(order.slice(0, 2).map(({ shape }) => ids(shape))).toEqual(['quick>x', 'quick>y']);
    expect(verify(undefined, 'accessible_first')).toBe(3);
    expect(winner('accessible_first')).toBe('quick>x');
  });

  it('does not take an estimate for a verified plan', () => {
    const { plans, winner } = problem(constraints({ stops: [stop('fuel')] }), { fuel: three('f') });
    expect(plans.every(({ estimate }) => estimate?.violations.length === 0)).toBe(true);
    expect(winner()).toBeUndefined();
  });

  it('accepts an arrival exactly at the deadline as at risk, and the full buffer as on time', () => {
    const run = (deadline: number) => {
      const p = problem(constraints({ deadline: due(deadline) }), {}, { 'start>end': 20 });
      p.verify();
      return { winner: p.winner(), status: p.plans[0]?.verified?.deadline?.status };
    };
    expect(run(20)).toEqual({ winner: '', status: 'at_risk' });
    expect(run(25)).toEqual({ winner: '', status: 'on_time' });
    expect(run(19)).toEqual({ winner: undefined, status: 'late' });
  });

  it('plans late under a preferred deadline, with the least lateness first in a tie', () => {
    const p = problem(constraints({ deadline: due(10, 'prefer') }), {}, { 'start>end': 20 });
    p.verify();
    expect(p.winner()).toBe('');
    expect(p.plans[0]?.verified?.deadline?.status).toBe('late');
  });
});

describe('requirements', () => {
  it('excludes a stop that closes during the visit or is closed on arrival', () => {
    const fuel = [
      place('closing', { openingHours: openUntil(8) }), // arrives at 5, needs until 12
      place('closed', { openingHours: openUntil(3) }),
      place('open', { openingHours: openUntil(12) }),
    ];
    const p = problem(constraints({ stops: [stop('fuel')] }), { fuel }, { 'start>open': 5 });
    p.verify();
    expect(p.winner()).toBe('open');
    expect(p.plans.map(({ estimate }) => estimate?.hours[0])).toEqual([
      'closes_during_visit',
      'closed_at_arrival',
      'open',
    ]);
  });

  it('checks the hours again on the verified times', () => {
    const fuel = [place('tight', { openingHours: openUntil(13) })];
    const p = problem(constraints({ stops: [stop('fuel')] }), { fuel });
    p.verify({ 'start>tight': 9 });
    expect(p.winner()).toBeUndefined();
    expect(bindingViolations(p.plans)).toEqual(['opening_hours']);
  });

  it('allows unknown hours and says so', () => {
    const p = problem(constraints({ stops: [stop('fuel')] }), { fuel: [place('f')] });
    p.verify();
    expect(p.winner()).toBe('f');
    expect(p.plans[0]?.verified?.hours).toEqual(['unknown']);
  });

  it('excludes unknown accessibility under must, and ranks it lower under prefer', () => {
    const coffee = [place('unknown', entrance(null)), place('no', entrance(false))];
    const yes = place('yes', entrance(true));
    const wish = (strength: Strength) =>
      constraints({
        stops: [stop('coffee')],
        accessibility: { value: 'wheelchair_entrance', strength },
      });
    const must = problem(wish('must'), { coffee: [...coffee, yes] });
    expect(must.pools[0]?.rejected.map((r) => r.reasons)).toEqual([
      ['accessibility_unknown'],
      ['accessibility_not_available'],
    ]);
    expect(must.plans.map(({ shape }) => ids(shape))).toEqual(['yes']);
    // 20 s slower, which is the same whole minute.
    const prefer = problem(wish('prefer'), { coffee: [...coffee, yes] }, { 'start>yes': 5.3 });
    prefer.verify();
    expect(prefer.winner()).toBe('yes');
  });

  it('looks beyond the first three places for one that meets the requirements', () => {
    const coffee = [...three('no', entrance(false)), place('yes', entrance(true))];
    const accessibility = { value: 'wheelchair_entrance', strength: 'must' } as const;
    const { pools } = problem(constraints({ stops: [stop('coffee')], accessibility }), { coffee });
    expect(pools[0]?.kept.map((c) => `${c.letter} ${c.place.placeId}`)).toEqual(['D yes']);
  });

  it('cannot exchange the destination: a reported no rules out every plan, unknown does not', () => {
    const accessibility = { value: 'wheelchair_entrance', strength: 'must' } as const;
    const run = (value: boolean | null) => {
      const p = problem(constraints({ accessibility }), {}, {}, place('end', entrance(value)));
      return { verified: p.verify(), winner: p.winner(), binding: bindingViolations(p.plans) };
    };
    expect(run(null)).toMatchObject({ verified: 1, winner: '' });
    expect(run(false)).toMatchObject({
      verified: 0,
      winner: undefined,
      binding: ['accessibility'],
    });
  });

  it('excludes a station without fuel data, or without the fuel, under must', () => {
    const fuel = [
      place('unknown'),
      place('regular', { fuelTypes: ['regular_unleaded'] }),
      place('diesel', { fuelTypes: ['diesel'] }),
    ];
    const fuelType = { value: 'diesel', strength: 'must' } as const;
    const stops = [stop('fuel'), stop('coffee')];
    const p = problem(constraints({ stops, fuelType }), { fuel, coffee: [place('c')] });
    expect(p.pools[0]?.rejected.map((r) => r.reasons)).toEqual([
      ['fuel_type_unknown'],
      ['fuel_type_not_listed'],
    ]);
    expect(p.pools[1]?.kept).toHaveLength(1); // a coffee shop needs no diesel
  });

  it('limits the extra driving under must, and only ranks by it under prefer', () => {
    const run = (strength: Strength) => {
      const maxDetourMinutes = { value: 5, strength };
      const rules = constraints({ stops: [stop('fuel')], maxDetourMinutes });
      const p = problem(rules, { fuel: [place('f')] }, { 'start>end': 4 }); // 6 min extra
      p.verify();
      return p.winner();
    };
    expect(run('must')).toBeUndefined();
    expect(run('prefer')).toBe('f');
  });

  it('keeps a stated order, and reorders freely without one', () => {
    const stops = [stop('fuel'), stop('coffee')];
    const places = { fuel: [place('f')], coffee: [place('c')] };
    const times = { 'start>f': 20, 'start>c': 1, 'c>f': 1 };
    const run = (orderFixed: boolean) => {
      const p = problem(constraints({ stops, orderFixed }), places, times);
      p.verify();
      return p.winner();
    };
    expect(run(true)).toBe('f>c');
    expect(run(false)).toBe('c>f');
  });
});

describe('objectives', () => {
  it('change the winner on the same evaluated plans', () => {
    const coffee = [place('quick', entrance(false)), place('accessible', entrance(true))];
    const p = problem(
      constraints({ stops: [stop('coffee')] }),
      { coffee },
      { 'start>accessible': 9 },
    );
    p.verify();
    expect(p.winner('fastest')).toBe('quick');
    expect(p.winner('accessible_first')).toBe('accessible');
  });

  it('break a full tie by provider order', () => {
    const p = problem(constraints({ stops: [stop('fuel')] }), { fuel: three('f') });
    p.verify();
    for (const objective of OBJECTIVES) expect(p.winner(objective)).toBe('f1');
  });

  it('apply preferences within the same minute, deadline before accessibility before fuel', () => {
    const fuel = [
      place('plain', { fuelTypes: [] }),
      place('diesel', { fuelTypes: ['diesel'] }),
      place('ramp', { ...entrance(true), fuelTypes: [] }),
    ];
    const rules = (extra: Partial<Constraints>) =>
      constraints({
        stops: [stop('fuel')],
        fuelType: { value: 'diesel', strength: 'prefer' },
        ...extra,
      });
    const run = (extra: Partial<Constraints> = {}, times: Minutes = {}) => {
      const p = problem(rules(extra), { fuel }, times);
      p.verify();
      return p.winner();
    };
    const accessibility = { value: 'wheelchair_entrance', strength: 'prefer' } as const;
    expect(run()).toBe('diesel');
    expect(run({ accessibility })).toBe('ramp');
    expect(run({ accessibility }, { 'start>ramp': 7 })).toBe('ramp'); // 2 minutes longer
    expect(run({ accessibility }, { 'start>ramp': 9 })).toBe('diesel'); // 4 are too many
  });
});

describe('a preferred fuel type or accessibility need may cost up to 3 minutes', () => {
  const lists = (...fuelTypes: Place['fuelTypes'] & object) => ({ fuelTypes });
  const plain = place('plain', lists('regular_unleaded'));
  const diesel = place('diesel', lists('diesel'));
  const DIESEL = { value: 'diesel', strength: 'prefer' } as const;
  const ENTRANCE = { value: 'wheelchair_entrance', strength: 'prefer' } as const;
  const rules = (extra: Partial<Constraints> = {}) =>
    constraints({ stops: [stop('fuel')], fuelType: DIESEL, ...extra });
  /** `plain` takes 10 minutes of driving, and each other place this many more. */
  const world = (extra: Partial<Constraints>, more: Minutes, fuel = [plain, diesel]) => {
    const times = Object.entries(more).map(([id, n]) => [`start>${id}`, 5 + n] as const);
    const p = problem(rules(extra), { fuel }, Object.fromEntries(times));
    p.verify();
    return p;
  };

  it('up to the limit and no further, in whole minutes', () => {
    expect(world({}, { diesel: 3 }).winner()).toBe('diesel');
    expect(world({}, { diesel: 3.4 }).winner()).toBe('diesel'); // shown as 3
    expect(world({}, { diesel: 3.6 }).winner()).toBe('plain');
  });

  it('puts the fastest plan next, so that the user can still take it', () => {
    const p = world({}, { b: 1, diesel: 2 }, [plain, place('b'), diesel]);
    const order = feasiblePlans(p.plans, 'fastest', rules()).map(({ shape }) => ids(shape));
    expect(order).toEqual(['diesel', 'plain', 'b']);
  });

  it('in total, and not for each preference', () => {
    const both = place('both', { ...entrance(true), ...lists('diesel') });
    const fuel = [plain, diesel, both];
    const accessibility = ENTRANCE;
    expect(world({ accessibility }, { diesel: 1, both: 3 }, fuel).winner()).toBe('both');
    expect(world({ accessibility }, { diesel: 2, both: 4 }, fuel).winner()).toBe('diesel');
  });

  it('decides on the real routes, not on the estimates', () => {
    const p = problem(rules(), { fuel: [plain, diesel] }, { 'start>diesel': 7 });
    p.verify({ 'start>diesel': 9 });
    expect(p.winner()).toBe('plain');
  });

  it('never at the price of a required rule', () => {
    const late = { deadline: due(18) }; // 10 of driving, 7 at the station
    expect(world(late, { diesel: 2 }).winner()).toBe('plain');
    const detour = { maxDetourMinutes: { value: 6, strength: 'must' } } as const;
    expect(world(detour, { diesel: 2 }).winner()).toBe('plain');
    const closed = place('diesel', { ...lists('diesel'), openingHours: openUntil(8) });
    expect(world({}, { diesel: 2 }, [plain, closed]).winner()).toBe('plain');
  });

  it('nor of the time that is left before a deadline, or of a preferred time', () => {
    expect(world({ deadline: due(23) }, { diesel: 2 }).winner()).toBe('plain'); // on time, not at risk
    expect(world({ deadline: due(30) }, { diesel: 2 }).winner()).toBe('diesel');
    expect(world({ deadline: due(18, 'prefer') }, { diesel: 2 }).winner()).toBe('plain');
    const detour = { maxDetourMinutes: { value: 6, strength: 'prefer' } } as const;
    expect(world(detour, { diesel: 2 }).winner()).toBe('plain');
  });

  it('not for a wish that the words of the user do not show', () => {
    const fuelType = { ...DIESEL, notInRequest: true } as const;
    expect(world({ fuelType }, { diesel: 2 }).winner()).toBe('plain');
    expect(world({ fuelType }, {}).winner()).toBe('diesel'); // a tie, as before
  });

  it('also under fewest stops, which goes by time too, and not under the other objectives', () => {
    const p = world({}, { diesel: 2 });
    expect(OBJECTIVES.map((objective) => p.winner(objective))).toEqual([
      'diesel',
      'plain',
      'plain',
      'diesel',
    ]);
    const optional = rules({ stops: [stop('fuel', 'prefer')] });
    const direct = problem(optional, { fuel: [diesel] }, { 'start>end': 10 });
    direct.verify(undefined, 'fewest_stops');
    expect(direct.winner('fewest_stops')).toBe(''); // no stop is added for it
  });

  it('gets a real route for one that meets it, although three others are faster', () => {
    const fuel = [plain, place('b'), diesel];
    const coffee = [place('c1'), place('c2')];
    const stops = [stop('fuel'), stop('coffee')];
    const p = problem(
      rules({ stops }),
      { fuel, coffee },
      { 'start>diesel': 25, 'c1>diesel': 25, 'c2>diesel': 25 },
    );
    const first = firstToVerify(verificationOrder(p.plans, 'fastest', rules({ stops })));
    expect(first).toHaveLength(3);
    expect(first.filter(({ shape }) => ids(shape).includes('diesel'))).toHaveLength(1);
    const [fastest] = verificationOrder(p.plans, 'fastest', constraints({ stops }));
    expect(first).toContain(fastest);
  });

  it('is among the places compared, although three others were found before it', () => {
    const fuel = [plain, place('b'), place('c'), place('d'), diesel, place('diesel2', diesel)];
    const kept = (extra: Partial<Constraints>) => {
      const [pool] = problem(rules(extra), { fuel }).pools;
      return pool?.kept.map((c) => `${c.letter} ${c.place.placeId}`);
    };
    expect(kept({})).toEqual(['A plain', 'B b', 'E diesel']);
    expect(kept({ fuelType: null })).toEqual(['A plain', 'B b', 'C c']);
    expect(kept({ fuelType: { ...DIESEL, notInRequest: true } })).toEqual([
      'A plain',
      'B b',
      'C c',
    ]);
    const [pool] = problem(rules(), { fuel }).pools;
    expect(pool?.surplus.map(({ letter }) => letter)).toEqual(['C', 'D', 'F']);

    const ramp = place('ramp', entrance(true));
    const two = problem(rules({ accessibility: ENTRANCE }), {
      fuel: [plain, place('b'), place('c'), diesel, ramp],
    });
    expect(two.pools[0]?.kept.map((c) => c.place.placeId)).toEqual(['plain', 'diesel', 'ramp']);
  });
});

describe('optional stops', () => {
  const places = { fuel: [place('f')], coffee: [place('c')] };
  const oneOptional = constraints({ stops: [stop('fuel'), stop('coffee', 'prefer')] });

  it('are kept by every objective except fewest_stops', () => {
    const p = problem(oneOptional, places, { 'start>f': 1 });
    for (const objective of OBJECTIVES) p.verify(undefined, objective);
    expect(p.winner('fastest')?.split('>').sort()).toEqual(['c', 'f']);
    expect(p.winner('shortest_distance')?.split('>').sort()).toEqual(['c', 'f']);
    expect(p.winner('accessible_first')?.split('>').sort()).toEqual(['c', 'f']);
    expect(p.winner('fewest_stops')).toBe('f');
  });

  it('a required stop is never dropped', () => {
    const p = problem(oneOptional, places);
    expect(p.plans.every(({ shape }) => ids(shape).includes('f'))).toBe(true);
    const none = problem(oneOptional, { coffee: [place('c')] }); // no gas station found
    expect(none.plans).toEqual([]);
  });

  it('do not count as evaluated where the objective may not leave them out', () => {
    const { plans } = problem(oneOptional, places);
    expect(eligiblePlans(plans, 'fastest')).toHaveLength(2);
    expect(eligiblePlans(plans, 'fewest_stops')).toHaveLength(3);
  });

  it('without a usable place are left out of every plan', () => {
    const p = problem(oneOptional, { fuel: [place('f')] });
    p.verify();
    expect(p.winner('fastest')).toBe('f');
  });

  it('without any, fewest_stops gives the same as fastest', () => {
    const p = problem(
      constraints({ stops: [stop('fuel')] }),
      { fuel: three('f') },
      { 'f2>end': 1 },
    );
    p.verify();
    expect(p.winner('fewest_stops')).toBe('f2');
    expect(p.winner('fastest')).toBe('f2');
  });
});

describe('when nothing fits', () => {
  const stops = [stop('fuel'), stop('coffee', 'prefer')];
  const places = { fuel: [place('f')], coffee: [place('c')] };

  it('names the requirement that fails in every plan', () => {
    const p = problem(constraints({ stops, deadline: due(20) }), places);
    p.verify();
    const plans = eligiblePlans(p.plans, 'fastest');
    expect(bindingViolations(plans)).toEqual(['deadline']);
  });

  it('names all of them when they only conflict together', () => {
    const fuel = [place('late'), place('closed', { openingHours: openUntil(1) })];
    const rules = constraints({ stops: [stop('fuel')], deadline: due(20) });
    const p = problem(rules, { fuel }, { 'start>late': 30 });
    p.verify();
    expect(bindingViolations(p.plans)).toEqual(['deadline', 'opening_hours']);
  });

  it('names nothing on the strength of an estimate, and counts what was not checked', () => {
    const rules = constraints({ stops: [stop('fuel')], deadline: due(20) });
    const fuel = [place('fits'), place('late')];
    const { plans } = problem(rules, { fuel }, { 'start>late': 30 });
    expect(bindingViolations(plans)).toEqual([]);
    expect(uncheckedPlans(plans)).toEqual({ mayFit: 1, unlikely: 1 });
  });

  it('offers to drop only the optional stop that was named last', () => {
    const rules = constraints({
      stops: [stop('pharmacy', 'prefer'), stop('fuel'), stop('coffee', 'prefer')],
      deadline: due(40),
    });
    const { plans } = problem(rules, { ...places, pharmacy: [place('p')] });
    const option = planWithoutLastOptional(plans, 'fastest', rules, NOW);
    expect(option && ids(option.shape).split('>').sort()).toEqual(['f', 'p']);
    const required = constraints({ stops: [stop('fuel')], deadline: due(1) });
    const none = problem(required, places);
    expect(planWithoutLastOptional(none.plans, 'fastest', required, NOW)).toBeUndefined();
  });

  it('relaxes the deadline only from a plan that fails nothing else', () => {
    const rules = constraints({ stops: [stop('fuel')], deadline: due(15) });
    const late = problem(rules, { fuel: three('f') }, { 'start>f2': 4 });
    late.verify();
    const best = leastLatePlan(late.plans, 'fastest');
    expect(best && ids(best.shape)).toBe('f2');
    const closing = [place('f', { openingHours: openUntil(13) })];
    const closed = problem(rules, { fuel: closing });
    closed.verify({ 'start>f': 9 });
    expect(leastLatePlan(closed.plans, 'fastest')).toBeUndefined();
  });

  it('suggests a place beyond the limit only when it is closer to the way and could fit', () => {
    const at = (id: string, lat: number) => place(id, { location: { lat, lng: -52.7 } });
    const fuel = [
      at('f1', 47.9),
      at('f2', 47.9),
      at('f3', 47.9),
      at('far', 48.5),
      at('near', 47.5),
    ];
    const trip = {
      origin: at('o', 47.5).location,
      destination: at('d', 47.51).location,
      departMs: NOW,
    };
    const suggest = (minutes: number) => {
      const rules = constraints({ stops: [stop('fuel')], deadline: due(minutes) });
      const { plans, pools } = problem(rules, { fuel }, { 'start>f1': 30 });
      const shape = planWithNearerStop(plans, pools, 'fastest', rules, trip);
      return shape && ids(shape);
    };
    expect(suggest(15)).toBe('near');
    expect(suggest(6)).toBeUndefined(); // the stop alone takes 7 minutes
  });
});

describe('the destination hours', () => {
  it('are reported at the arrival and change nothing else', () => {
    const run = (openingHours: OpeningHours | null) => {
      const p = problem(constraints(), {}, {}, place('end', { openingHours }));
      p.verify();
      return { winner: p.winner(), hours: p.plans[0]?.verified?.destinationHours };
    };
    expect(run(openUntil(3))).toEqual({ winner: '', hours: 'closed_at_arrival' });
    expect(run(openUntil(6))).toEqual({ winner: '', hours: 'open' });
    expect(run(null)).toEqual({ winner: '', hours: 'unknown' });
  });
});
