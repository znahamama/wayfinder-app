// Saved preferences in a planning turn: the request wins, only what is relevant counts, everything
// that counts is shown, and neither the model nor the log ever sees one.
import { describe, expect, it } from 'vitest';
import type { PlanTurnResponse, PreferenceInput } from '@wayfinder/shared';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import type { SolveAnswer } from '../src/services/solveAnswer.js';
import {
  SEARCH,
  SOLVE,
  TEXT,
  expectKind,
  fuelTrip,
  intent,
  planner as plannerOn,
  prefer,
  type FakeStop,
} from './aiHelpers.js';
import { memoryStream } from './helpers.js';

const DIESEL: PreferenceInput = { key: 'fuel_type', value: 'diesel', strength: 'must' };
const ENTRANCE: PreferenceInput = {
  key: 'accessibility_need',
  value: 'wheelchair_entrance',
  strength: 'must',
};
const asPreferred = (saved: PreferenceInput): PreferenceInput => ({ ...saved, strength: 'prefer' });

const change = (id: string, extra: Partial<Place>) => (place: Place) =>
  place.placeId === `ChIJfake_${id}` ? { ...place, ...extra } : place;
const REPORTS_NOTHING = {
  fuelTypes: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
};
const NEXT_TO_IT = FAKE_PLACES.find(({ placeId }) => placeId === 'ChIJfake_fuel2')?.location;
/** Minutes farther, so that a mere preference does not lead there. */
const OUT_OF_THE_WAY = { lat: 47.585, lng: -52.755 };
const REPORTS_ALL: Partial<Place> = {
  location: OUT_OF_THE_WAY,
  fuelTypes: ['regular_unleaded', 'diesel'],
  accessibility: { wheelchairParking: true, wheelchairEntrance: true },
};
/** The quicker station reports nothing. The other one lists diesel and has an entrance. */
const [QUICK, WITH_DIESEL] = ['Iceberg Fuels', 'Foghorn Gas'];
const PLACES = FAKE_PLACES.map(change('fuel1', REPORTS_NOTHING)).map(change('fuel2', REPORTS_ALL));
const REGULAR_ONLY: Partial<Place> = { fuelTypes: ['regular_unleaded'] };
const NO_DIESEL = PLACES.map(change('fuel1', REGULAR_ONLY)).map(change('fuel2', REGULAR_ONLY));

const planner = (opts: Parameters<typeof plannerOn>[0]) =>
  plannerOn({ maps: new FakeMapsAdapter({ places: PLACES }), ...opts });

const record = (stops: (string | FakeStop)[], extra: Record<string, unknown> = {}) => [
  { tools: [intent(stops, null, 'Puffin Plaza', extra), SEARCH] },
  { tools: [SOLVE] },
];
const fuel = (type: string, strength: string) => ({ fuel_type: { type, strength } });

type Answer = SolveAnswer | PlanTurnResponse;
const fromPreferences = (answer: Answer) =>
  'constraintSummary' in answer
    ? answer.constraintSummary.flatMap(({ preference, label, strength, status }) =>
        preference ? [{ preference, label, strength, status }] : [],
      )
    : [];
const firstStop = (answer: Answer) => expectKind(answer, 'plan').stops[0]?.name;

describe('a saved fuel type', () => {
  it('that is always required decides which gas station is used, and every plan shows it', async () => {
    expect(firstStop(await planner({ script: fuelTrip() }).run())).toBe(QUICK);

    const { run } = planner({ script: fuelTrip(), preferences: [DIESEL] });
    const plan = expectKind(await run(), 'plan');
    expect(firstStop(plan)).toBe(WITH_DIESEL);
    for (const variant of [plan, ...plan.alternatives]) {
      expect(variant.constraintSummary).toContainEqual({
        kind: 'fuel_type',
        strength: 'must',
        status: 'satisfied',
        label: 'Fuel: diesel',
        preference: 'fuel_type',
      });
    }
    expect(plan.rejected).toMatchObject([{ name: QUICK, reasons: ['fuel_type_unknown'] }]);
    expect(plan.canRemember).toBeUndefined();
  });

  it('that is only preferred rules nothing out, and is shown with what is known', async () => {
    const { run } = planner({ script: fuelTrip(), preferences: [asPreferred(DIESEL)] });
    const plan = expectKind(await run(), 'plan');
    expect(firstStop(plan)).toBe(QUICK);
    expect(fromPreferences(plan)).toEqual([
      { preference: 'fuel_type', label: 'Fuel: diesel', strength: 'prefer', status: 'unknown' },
    ]);
  });

  it('that is only preferred decides between stations that take the same time', async () => {
    const places = PLACES.map(change('fuel2', { location: NEXT_TO_IT }));
    const best = async (preferences: PreferenceInput[]) =>
      firstStop(
        await planner({
          script: fuelTrip(),
          maps: new FakeMapsAdapter({ places }),
          preferences,
        }).run(),
      );
    expect(await best([])).toBe(QUICK);
    expect(await best([asPreferred(DIESEL)])).toBe(WITH_DIESEL);
  });

  it('is not used, and not shown, when no gas station is asked for', async () => {
    const script = record(['coffee']);
    const text = 'Take me to Puffin Plaza and get coffee';
    const plan = expectKind(await planner({ script, preferences: [DIESEL] }).run({ text }), 'plan');
    expect(fromPreferences(plan)).toEqual([]);
  });

  it('is not shown on the plan that leaves the optional gas station out', async () => {
    const world = planner({
      script: record([prefer('fuel')]),
      preferences: [asPreferred(DIESEL)],
    });
    const text = 'Take me to Puffin Plaza, and maybe get gas';
    const plan = expectKind(await world.run({ text }), 'plan');
    const direct = expectKind(await world.again(plan.solveId, 'fewest_stops'), 'plan');
    expect(direct.stops).toHaveLength(1);
    expect(fromPreferences(direct)).toEqual([]);
  });

  it('is shown when it ruled out every optional gas station, although the plan has none', async () => {
    const maps = new FakeMapsAdapter({ places: NO_DIESEL });
    const { run } = planner({ script: record([prefer('fuel')]), maps, preferences: [DIESEL] });
    const text = 'Take me to Puffin Plaza, and maybe get gas';
    const plan = expectKind(await run({ text }), 'plan');
    expect(plan.stops).toHaveLength(1);
    expect(fromPreferences(plan)).toMatchObject([
      { preference: 'fuel_type', status: 'not_applied' },
    ]);
  });
});

describe('the request wins', () => {
  it('"regular gas" beats a saved diesel, whatever the strengths', async () => {
    const text = 'Take me to Puffin Plaza and get regular gas';
    for (const strength of ['must', 'prefer']) {
      const script = record(['fuel'], fuel('regular_unleaded', strength));
      const plan = expectKind(
        await planner({ script, preferences: [DIESEL] }).run({ text }),
        'plan',
      );
      expect(fromPreferences(plan)).toEqual([]);
      const shown = plan.constraintSummary.filter(({ kind }) => kind === 'fuel_type');
      expect(shown).toMatchObject([{ label: 'Fuel: regular unleaded', strength }]);
      // The saved one is another one, and it stays: nothing is offered that would replace it.
      expect(plan.canRemember).toBeUndefined();
    }
  });

  it('also with the same value: "diesel if possible" is no requirement', async () => {
    const text = 'Take me to Puffin Plaza and get gas, diesel if possible';
    const script = record(['fuel'], fuel('diesel', 'prefer'));
    const plan = expectKind(await planner({ script, preferences: [DIESEL] }).run({ text }), 'plan');
    expect(firstStop(plan)).toBe(QUICK);
    expect(fromPreferences(plan)).toEqual([]);
  });

  it.each([
    ['Take me to Puffin Plaza and get regular gas', DIESEL, 'You mentioned a fuel type'],
    ['Take me to Puffin Plaza and get gas, not diesel', DIESEL, 'You mentioned a fuel type'],
    [
      "Take me to Puffin Plaza and get gas, I don't need wheelchair access today",
      ENTRANCE,
      'You mentioned accessibility',
    ],
  ])('and when the assistant did not record it: %s', async (text, saved, note) => {
    const { run } = planner({ script: fuelTrip(), preferences: [saved] });
    const plan = expectKind(await run({ text }), 'plan');
    expect(firstStop(plan)).toBe(QUICK);
    expect(fromPreferences(plan)).toEqual([]);
    expect(plan.notes.join(' ')).toContain(note);
  });

  it('but what the assistant recorded without a word for it is not the request', async () => {
    const script = record(['fuel'], fuel('premium', 'must'));
    const plan = expectKind(await planner({ script, preferences: [DIESEL] }).run(), 'plan');
    expect(fromPreferences(plan)).toMatchObject([{ label: 'Fuel: diesel' }]);
    expect(plan.warnings.join(' ')).not.toContain('premium');
  });

  it('but a word for something else is no fuel type', async () => {
    const text = 'Take me to Puffin Plaza, get gas and my regular coffee';
    const { run } = planner({ script: record(['fuel', 'coffee']), preferences: [DIESEL] });
    expect(fromPreferences(await run({ text }))).toMatchObject([{ preference: 'fuel_type' }]);
  });
});

describe('the name of a stop is not the request (review 8)', () => {
  it('"Premium Coffee" does not beat a saved diesel that is always required', async () => {
    const cafe = { name: 'Premium Coffee' };
    const places = PLACES.map(change('coffee1', cafe));
    const stops = [
      { category: 'coffee', strength: 'must' as const, place_query: 'Premium Coffee' },
      'fuel',
    ];
    const { run } = planner({
      script: record(stops, fuel('premium', 'must')),
      maps: new FakeMapsAdapter({ places }),
      preferences: [DIESEL],
    });
    const text = 'Stop for coffee at Premium Coffee, get gas and go to Puffin Plaza';
    expect(fromPreferences(await run({ text }))).toMatchObject([{ label: 'Fuel: diesel' }]);
  });
});

describe('a destination that does not report the need (review 20)', () => {
  const WARNING =
    'Google does not say whether your destination has a wheelchair-accessible entrance. Check before you go.';
  const mall = (wheelchairEntrance: boolean | null) =>
    new FakeMapsAdapter({
      places: PLACES.map(
        change('mall', { accessibility: { wheelchairParking: null, wheelchairEntrance } }),
      ),
    });
  const answer = (entrance: boolean | null, saved: PreferenceInput = ENTRANCE) =>
    planner({ script: fuelTrip(), maps: mall(entrance), preferences: [saved] }).run();

  it('is used, and the plan and every alternative warn about it', async () => {
    const plan = expectKind(await answer(null), 'plan');
    for (const shown of [plan, ...plan.alternatives]) expect(shown.warnings).toContain(WARNING);
    // A stop has to report it.
    expect(firstStop(plan)).toBe(WITH_DIESEL);
  });

  it('is not warned about when it reports the need, or the need is only preferred', async () => {
    expect(expectKind(await answer(true), 'plan').warnings).not.toContain(WARNING);
    const preferred = expectKind(await answer(null, asPreferred(ENTRANCE)), 'plan');
    expect(preferred.warnings).not.toContain(WARNING);
  });

  it('is no plan when it reports that it has none', async () => {
    expectKind(await answer(false), 'no_feasible_plan');
  });
});

describe('a saved accessibility need', () => {
  it('counts for the stops and the destination, also on a trip without stops', async () => {
    const { run } = planner({ script: fuelTrip(), preferences: [ENTRANCE] });
    expect(firstStop(await run())).toBe(WITH_DIESEL);

    const direct = planner({ script: record([]), preferences: [ENTRANCE] });
    const plan = expectKind(await direct.run({ text: 'Take me to Puffin Plaza' }), 'plan');
    expect(fromPreferences(plan)).toEqual([
      {
        preference: 'accessibility_need',
        label: 'Wheelchair-accessible entrance',
        strength: 'must',
        status: 'satisfied',
      },
    ]);
    expect(plan.stops[0]?.accessibility).toEqual([{ need: 'wheelchair_entrance', status: 'yes' }]);
  });
});

describe('a required preference that makes the trip impossible', () => {
  const noDiesel = () => new FakeMapsAdapter({ places: NO_DIESEL });

  it('is named as the reason, and the trip can be planned without it', async () => {
    const { run } = planner({ script: fuelTrip(), maps: noDiesel(), preferences: [DIESEL] });
    const answer = expectKind(await run(), 'no_feasible_plan');
    expect(answer.message).toMatch(
      /^The reason is your saved preference "Fuel: diesel" \(always required\)\. It rules out both places found for your gas stop\./,
    );
    expect(answer.hint).toBe('You can plan the same trip without this preference.');
    expect(answer.blockedBy).toEqual(['fuel_type']);
    expect(fromPreferences(answer)).toMatchObject([
      { preference: 'fuel_type', status: 'not_satisfied' },
    ]);

    const without = planner({ script: fuelTrip(), maps: noDiesel(), preferences: [DIESEL] });
    const plan = expectKind(await without.run({ withoutPreferences: ['fuel_type'] }), 'plan');
    expect(firstStop(plan)).toBe(QUICK);
    expect(fromPreferences(plan)).toEqual([]);
    expect(plan.notes).toContain('Not used for this trip, as you asked: your saved fuel type.');
  });

  it('is named for a destination that reports to have no entrance', async () => {
    const access = { wheelchairParking: true, wheelchairEntrance: false };
    const places = PLACES.map(change('mall', { accessibility: access }));
    const { run } = planner({
      script: fuelTrip(),
      maps: new FakeMapsAdapter({ places }),
      preferences: [ENTRANCE, DIESEL],
    });
    const answer = expectKind(await run(), 'no_feasible_plan');
    expect(answer.message).toContain(
      'your saved preference "Wheelchair-accessible entrance" (always required). The destination reports that it has none.',
    );
    // The fuel type is met by one station, so leaving it out is not offered as the way out ...
    expect(answer.blockedBy?.[0]).toBe('accessibility_need');
    expect(fromPreferences(answer).map(({ preference }) => preference)).toEqual([
      'accessibility_need',
      'fuel_type',
    ]);
  });

  it('is not blamed for what the request itself requires', async () => {
    const text = 'Take me to Puffin Plaza and get diesel, it must be diesel';
    const { run } = planner({
      script: record(['fuel'], fuel('diesel', 'must')),
      maps: noDiesel(),
      preferences: [DIESEL],
    });
    const answer = expectKind(await run({ text }), 'no_feasible_plan');
    expect(answer.blockedBy).toBeUndefined();
    expect(answer.message).not.toContain('saved preference');
  });

  it('leaves out only the one that the user names', async () => {
    const { run } = planner({ script: fuelTrip(), preferences: [DIESEL, ENTRANCE] });
    const plan = expectKind(await run({ withoutPreferences: ['fuel_type'] }), 'plan');
    expect(fromPreferences(plan).map(({ preference }) => preference)).toEqual([
      'accessibility_need',
    ]);
  });
});

describe('"Remember this"', () => {
  it('is offered for what the request names and is not saved, always as "prefer"', async () => {
    const text = 'Take me to Puffin Plaza and get diesel, with a wheelchair entrance';
    const script = () =>
      record(['fuel'], {
        ...fuel('diesel', 'must'),
        accessibility: { need: 'wheelchair_entrance', strength: 'must' },
      });
    const offered = async (preferences: PreferenceInput[]) =>
      expectKind(await planner({ script: script(), preferences }).run({ text }), 'plan')
        .canRemember;
    expect(await offered([])).toEqual([asPreferred(DIESEL), asPreferred(ENTRANCE)]);
    expect(await offered([DIESEL])).toEqual([asPreferred(ENTRANCE)]);
    expect(await offered([DIESEL, ENTRANCE])).toBeUndefined();
  });

  it('is never offered for what the assistant recorded and the user did not say', async () => {
    const script = record(['fuel'], fuel('diesel', 'prefer'));
    const plan = expectKind(await planner({ script }).run({ text: TEXT }), 'plan');
    expect(plan.canRemember).toBeUndefined();
  });
});

describe('what a plan on the screen says', () => {
  it('stays the same when it is ranked again after the preference was deleted', async () => {
    const saved = [DIESEL];
    const world = planner({ script: fuelTrip(), preferences: saved });
    const plan = expectKind(await world.run(), 'plan');
    saved.length = 0;
    const again = expectKind(await world.again(plan.solveId, 'shortest_distance'), 'plan');
    expect(firstStop(again)).toBe(WITH_DIESEL);
    expect(fromPreferences(again)).toEqual(fromPreferences(plan));
  });

  it('is part of the digest that a confirmation needs', async () => {
    // The same trip to the same station, once because of the request and once because of the preference.
    const script = record(['fuel'], fuel('diesel', 'must'));
    const text = 'Take me to Puffin Plaza and get diesel';
    const asked = expectKind(await planner({ script }).run({ text }), 'plan');
    const saved = expectKind(
      await planner({ script: fuelTrip(), preferences: [DIESEL] }).run(),
      'plan',
    );
    expect(saved.stops.map(({ name }) => name)).toEqual(asked.stops.map(({ name }) => name));
    expect(saved.planDigest).not.toBe(asked.planDigest);
  });
});

describe('nobody else sees one', () => {
  /** Their values, and the reasons of the solver that would give them away. */
  const WORDS = /preference|diesel|wheelchair|fuel_type_|accessibility_/i;

  it('the model gets the same messages with and without them', async () => {
    const sent = async (preferences: PreferenceInput[]) => {
      const world = planner({ script: fuelTrip(), preferences });
      await world.run();
      // Refs are random in every run.
      return JSON.stringify(world.model.requests.map(({ messages }) => messages)).replace(
        /pl_[\w-]{22}/g,
        'pl_',
      );
    };
    const [withThem, without] = [await sent([DIESEL, ENTRANCE]), await sent([])];
    expect(withThem).toBe(without);
    expect(withThem).not.toMatch(WORDS);
  });

  it('the log says nothing about them, not even through the reasons of the solver', async () => {
    for (const places of [PLACES, NO_DIESEL]) {
      const { stream, output } = memoryStream();
      const { run } = planner({
        script: fuelTrip(),
        maps: new FakeMapsAdapter({ places }),
        preferences: [DIESEL, ENTRANCE],
        logger: createLogger('trace', stream),
      });
      await run();
      expect(output()).toContain('trip solved');
      expect(output()).not.toMatch(WORDS);
    }
  });
});

it('a turn whose preferences cannot be read makes no plan that ignores them', async () => {
  const world = planner({ script: fuelTrip() });
  world.deps.preferences = { load: () => Promise.reject(new Error('database')) };
  expect((await world.run()).kind).toBe('fallback');
  expect(world.model.requests).toHaveLength(0);
});
