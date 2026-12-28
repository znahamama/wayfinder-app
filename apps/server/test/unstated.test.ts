// "Not in your request": what the model recorded and no word of the request shows.
import { describe, expect, it } from 'vitest';
import { readTimes } from '../src/ai/timeExpressions.js';
import { groundRequest } from '../src/ai/requestGrounding.js';
import { ToolArgs, type Intent } from '../src/ai/tools/definitions.js';
import { phraseTokens } from '../src/ai/grounding.js';
import { speaksAgainst, unstatedItems } from '../src/ai/unstated.js';
import {
  SEARCH,
  SOLVE,
  TIME_ZONE,
  expectKind,
  intent,
  planner,
  prefer,
  type FakeStop,
} from './aiHelpers.js';

const CHECK = 'Check this stop before you confirm.';
const NO_GAS = `You did not mention a gas station. ${CHECK}`;

/** One planning turn for a text, whatever the model recorded for it. */
async function turn(
  text: string,
  stops: (string | FakeStop)[],
  extra: Record<string, unknown> = {},
  destination = 'Puffin Plaza',
) {
  const context = planner({
    script: [
      { tools: [intent(stops, null, destination, extra), SEARCH] },
      { tools: [SOLVE] },
      { tools: [SOLVE] },
    ],
  });
  return { ...context, response: await context.run({ text }) };
}
const planFor = async (...args: Parameters<typeof turn>) =>
  expectKind((await turn(...args)).response, 'plan');

describe('a stop that the request does not mention', () => {
  it('is planned, marked and noted on the plan and on every alternative', async () => {
    const plan = await planFor('Take me to Puffin Plaza', ['fuel']);
    expect(plan.alternatives.length).toBeGreaterThan(0);
    for (const shown of [plan, ...plan.alternatives]) {
      expect(shown.stops.map((stop) => stop.notInRequest)).toEqual([true, undefined]);
      expect(shown.warnings).toContain(NO_GAS);
      expect(shown.checkBeforeConfirm).toEqual([NO_GAS]);
    }
  });

  it('is still marked after a rerank', async () => {
    const context = await turn('Take me to Puffin Plaza', ['fuel']);
    const { solveId } = expectKind(context.response, 'plan');
    const ranked = await context.again(solveId, 'shortest_distance');
    if (ranked.kind !== 'plan') throw new Error(`expected a plan, got ${ranked.kind}`);
    expect(ranked.stops[0]?.notInRequest).toBe(true);
    expect(ranked.checkBeforeConfirm).toEqual([NO_GAS]);
  });

  it('marks only the stop that is missing', async () => {
    const plan = await planFor('Puffin Plaza, with gas on the way', ['fuel', 'coffee']);
    const marks = plan.stops.map(({ category, notInRequest }) => [category, notInRequest]);
    expect(Object.fromEntries(marks.slice(0, -1))).toEqual({ fuel: undefined, coffee: true });
    expect(plan.checkBeforeConfirm).toEqual([`You did not mention a coffee stop. ${CHECK}`]);
  });

  it.each([
    ['Puffin Plaza, I need gas', 'fuel'],
    ['Puffin Plaza, I have to fill up', 'fuel'],
    ['Puffin Plaza and refuel', 'fuel'],
    ['Puffin Plaza, two coffees please', 'coffee'],
    ['Puffin Plaza with a CAFÉ stop', 'coffee'],
    ['Puffin Plaza, pick up a prescription', 'pharmacy'],
  ])('knows the words of "%s"', async (text, category) => {
    const plan = await planFor(text, [category]);
    expect(plan.stops[0]?.notInRequest).toBeUndefined();
    expect(plan.checkBeforeConfirm).toBeUndefined();
  });

  // The disclosed limit: a fair request in unusual words is planned, and flagged.
  it('flags a wording it does not know', async () => {
    const plan = await planFor('Puffin Plaza, and I need a caffeine fix', ['coffee']);
    expect(plan.stops[0]).toMatchObject({ category: 'coffee', notInRequest: true });
  });

  it('does not count the words of the destination', async () => {
    const plan = await planFor('Take me to Foghorn Gas', ['fuel'], {}, 'Foghorn Gas');
    expect(plan.stops[0]?.notInRequest).toBe(true);
  });

  it('says so when a plan leaves it out', async () => {
    const plan = await planFor('Take me to Puffin Plaza', [prefer('atm')]);
    expect(plan.stops).toHaveLength(1);
    expect(plan.checkBeforeConfirm).toEqual([
      'You did not mention an ATM. This plan leaves it out.',
    ]);
  });
});

describe('a need or a fuel type that the request does not mention', () => {
  const need = { accessibility: { need: 'wheelchair_entrance', strength: 'prefer' } };
  const diesel = { fuel_type: { type: 'diesel', strength: 'prefer' } };

  it('is noted on every plan', async () => {
    const plan = await planFor('Puffin Plaza with gas', ['fuel'], { ...need, ...diesel });
    const notes = [
      'You did not mention a wheelchair-accessible entrance. Check this requirement before you confirm.',
      'You did not mention diesel fuel. Check this requirement before you confirm.',
    ];
    for (const shown of [plan, ...plan.alternatives]) {
      expect(shown.checkBeforeConfirm).toEqual(notes);
      expect(shown.stops[0]?.notInRequest).toBeUndefined();
    }
  });

  it('is not noted when the words are there', async () => {
    const text = 'Puffin Plaza, stop for diesel somewhere wheelchair accessible';
    const plan = await planFor(text, ['fuel'], { ...need, ...diesel });
    expect(plan.checkBeforeConfirm).toBeUndefined();
  });
});

describe('the name of a stop is no wish (review 8)', () => {
  const stop = (category: string, place_query: string) => ({
    ...{ category, strength: 'must' as const, place_query },
  });
  const wants = { fuel_type: { type: 'premium', strength: 'must' } };

  it('"Premium Coffee" asks for no premium fuel', () => {
    const unstated = (text: string) => {
      const record = intent([stop('coffee', 'Premium Coffee'), 'fuel'], null, 'Avalon Mall', wants);
      const grounding = groundRequest(
        ToolArgs.record_intent.parse(record.input),
        text,
        Date.parse('2026-12-19T12:00:00.000Z'),
        TIME_ZONE,
      );
      return grounding.ok ? grounding.request.unstated : grounding.message;
    };
    const text = 'Stop for coffee at Premium Coffee, get gas and go to Avalon Mall';
    expect(unstated(text)).toEqual({
      stops: [false, false],
      accessibility: false,
      fuelType: true,
    });
    expect(unstated(`${text}, premium please`)).toMatchObject({ fuelType: false });
  });

  /** What a sentence says against saved preferences, when it adds a stop. */
  const against = (text: string, names: string[], saved: 'diesel' | null = 'diesel') => {
    const reading = readTimes(text);
    return speaksAgainst(
      reading,
      names.flatMap((name) => phraseTokens(name, reading)),
      saved,
    );
  };

  it('"No Frills" is no "no"', () => {
    const text = 'Add No Frills for groceries with wheelchair access';
    expect(against(text, ['No Frills'])).toMatchObject({ accessibility: false });
    expect(against('Add gas after No Frills, diesel', ['No Frills'])).toMatchObject({
      fuelType: false,
    });
    // A "no" outside the name still counts.
    expect(against(`${text}? No, without it`, ['No Frills'])).toMatchObject({
      accessibility: true,
    });
  });

  it('a fuel in a name is not the saved fuel, said again', () => {
    const text = 'Add gas at Diesel Depot, premium';
    expect(against(text, ['Diesel Depot'])).toMatchObject({ fuelType: true });
  });

  describe('[second review, R1] a "no" counts only against what it stands with', () => {
    it.each([
      'Add a pharmacy with wheelchair access and no detour',
      'Add a pharmacy with wheelchair access, no more than 5 minutes away',
      'Add a pharmacy, no detour, with wheelchair access',
      'Add a pharmacy with no detour and wheelchair access',
      "Add a pharmacy with a ramp, don't go far",
      "I don't want a detour, add a wheelchair accessible pharmacy",
      'Add an accessible pharmacy, not the one on Water Street',
      'Add a pharmacy with wheelchair access, not necessary to be close',
      // It is not certain what is meant, or the "no" is turned around.
      'Add a pharmacy, no, it needs to be wheelchair accessible',
      'Add a pharmacy no it needs to be wheelchair accessible',
      "Don't add a pharmacy without wheelchair access",
      'Avoid pharmacies without a ramp',
      "Add a pharmacy, I can't go in without a ramp",
      "Add a pharmacy, don't forget the wheelchair access",
      'Add a pharmacy, no wheelchair parking needed but a wheelchair entrance',
    ])('the need stays: %s', (text) =>
      expect(against(text, [])).toMatchObject({ accessibility: false }),
    );

    it.each([
      'Add a pharmacy, no wheelchair access today',
      'Add a pharmacy, no wheelchair accessible entrance and no detour',
      "Add a pharmacy, I don't need wheelchair access",
      'Add a pharmacy, it does not have to be wheelchair accessible',
      'Add a pharmacy, no need for a ramp',
      'Add a pharmacy without wheelchair access',
      'Add a pharmacy, wheelchair access is not needed today',
      "Add a pharmacy, accessibility doesn't matter",
      'Add a pharmacy, wheelchair access not necessary, no detour',
    ])('the need goes: %s', (text) =>
      expect(against(text, [])).toMatchObject({ accessibility: true }),
    );

    it.each([
      'Add diesel fuel with no detour',
      'Add gas, diesel, no more than 5 minutes away',
      "Add gas, diesel, and don't go far",
      'Add gas, no premium, diesel',
      // It names no other fuel to take.
      'Add gas, not premium',
    ])('the saved diesel stays: %s', (text) =>
      expect(against(text, [])).toMatchObject({ fuelType: false }),
    );

    it.each([
      'Add gas, not diesel',
      "Add gas, I don't need diesel this time",
      'Add gas, no diesel and no detour',
      'Add gas, regular',
      'Add gas, premium, no detour',
      'Add gas, regular and not diesel',
    ])('the saved diesel goes: %s', (text) =>
      expect(against(text, [])).toMatchObject({ fuelType: true }),
    );
  });
});

describe('when no plan fits', () => {
  it('names the unstated need in the answer and on each option', async () => {
    const { response } = await turn('Puffin Plaza in 1 minute, with gas', ['fuel'], {
      arrival_within: { amount: 1, unit: 'minutes' },
      accessibility: { need: 'wheelchair_entrance', strength: 'prefer' },
    });
    const answer = expectKind(response, 'no_feasible_plan');
    expect(answer.notes).toContain(
      'You did not mention a wheelchair-accessible entrance. It was taken as part of your request.',
    );
    expect(answer.options.length).toBeGreaterThan(0);
    for (const option of answer.options) {
      expect(option.checkBeforeConfirm).toEqual([
        'You did not mention a wheelchair-accessible entrance. Check this requirement before you confirm.',
      ]);
    }
  });
});

describe('[CP4 F12] the same kind of stop more often than the request says', () => {
  const ANOTHER = `You did not mention another gas station. ${CHECK}`;
  const at = (category: string, place_query: string): FakeStop & { place_query: string } => ({
    category,
    strength: 'must',
    place_query,
  });
  /** What is marked, as recorded. Several named stops of a kind are refused before a plan. */
  const flags = (text: string, stops: (string | FakeStop)[], destination = 'Puffin Plaza') => {
    const intentOf = intent(stops, null, destination).input as unknown as Intent;
    return unstatedItems(intentOf, readTimes(text)).stops;
  };

  it('marks the extra one on every variant, in the note and in the digest', async () => {
    const { response, proposals } = await turn('Get gas and take me to Puffin Plaza', [
      'fuel',
      'fuel',
    ]);
    const plan = expectKind(response, 'plan');
    expect(plan.alternatives.length).toBeGreaterThan(0);
    for (const shown of [plan, ...plan.alternatives]) {
      const marks = shown.stops.map(({ notInRequest }) => notInRequest === true);
      expect(marks.filter(Boolean)).toHaveLength(1);
      expect(marks.at(-1)).toBe(false);
      expect(shown.warnings).toContain(ANOTHER);
      expect(shown.checkBeforeConfirm).toEqual([ANOTHER]);
    }
    for (const { stops } of proposals.created) {
      expect(stops.filter(({ notInRequest }) => notInRequest)).toHaveLength(1);
    }
    // The same two stations, both asked for: the digest is another one.
    const asked = await planFor('Get gas twice and take me to Puffin Plaza', ['fuel', 'fuel']);
    expect(asked.stops.map(({ name }) => name)).toEqual(plan.stops.map(({ name }) => name));
    expect(asked.checkBeforeConfirm).toBeUndefined();
    expect(asked.planDigest).not.toBe(plan.planDigest);
  });

  it('keeps the first sentence when nothing of the kind was mentioned', async () => {
    const plan = await planFor('Take me to Puffin Plaza', ['fuel', 'fuel']);
    expect(plan.stops.map(({ notInRequest }) => notInRequest)).toEqual([true, true, undefined]);
    expect(plan.checkBeforeConfirm).toEqual([NO_GAS]);
  });

  it.each([
    'Puffin Plaza with two gas stations',
    'Puffin Plaza with 2 gas stops',
    'Puffin Plaza, two different gas stations',
    'Puffin Plaza, two stops for gas',
    'Puffin Plaza, a couple of gas stations',
    'Puffin Plaza, both gas stations on the way',
    'Puffin Plaza, stop at gas stations on the way',
    'Puffin Plaza, gas and then another gas station',
    'Puffin Plaza, get gas and another on the way back',
    'Puffin Plaza, get gas now and a second time later',
    'Puffin Plaza, a gas station, then a second gas station',
    'Gas, then Puffin Plaza, then gas',
    'Puffin Plaza, gas before lunch and fuel after',
    'Puffin Plaza, get gas twice',
  ])('counts what was asked for: %s', (text) =>
    expect(flags(text, ['fuel', 'fuel'])).toEqual([false, false]),
  );

  it.each([
    'Puffin Plaza with gas',
    'Puffin Plaza, fill up with gas',
    'Puffin Plaza, one gas station',
    'Puffin Plaza, another gas station',
    'Puffin Plaza by 2, gas on the way',
    'Be at Puffin Plaza by 2 pm with gas',
    'Puffin Plaza in two hours with gas',
    'Puffin Plaza, gas and two coffees',
    'Puffin Plaza, gas on Second Street',
  ])('marks the second one: %s', (text) =>
    expect(flags(text, ['fuel', 'fuel'])).toEqual([false, true]),
  );

  it.each([
    'Puffin Plaza. Get gas two times',
    'Puffin Plaza. Make two stops to get gas',
    'Puffin Plaza. Get gas at 2 stations',
    'Puffin Plaza. Get gas a couple of times',
    'Puffin Plaza. Get gas on the way, twice',
    'Puffin Plaza. Stop for coffee once and get fuel twice',
  ])('[R03] gives a quantity to the nearest stop: %s', (text) =>
    expect(flags(text, ['fuel', 'fuel'])).toEqual([false, false]),
  );

  it.each([
    'Puffin Plaza. Get fuel once and stop for coffee twice',
    'Puffin Plaza. Stop for coffee twice and get fuel',
    'Puffin Plaza. Get fuel, and coffee at 2 shops',
    'Puffin Plaza. Get fuel, then make two stops to get coffee',
    'Puffin Plaza. Get fuel, then coffee and another on the way back',
    'Puffin Plaza. Get gas once and coffee once, so stop twice',
    'Puffin Plaza. Make two stops, one for gas and one for coffee',
  ])('[R03] and to no other: %s', (text) => {
    expect(flags(text, ['fuel', 'fuel'])).toEqual([false, true]);
  });

  it('[R03] uses each quantity once', () => {
    const both = ['fuel', 'fuel', 'coffee', 'coffee'];
    expect(flags('Puffin Plaza. Get fuel once and stop for coffee twice', both)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(flags('Puffin Plaza. Two stops for gas and coffee', both)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it('counts up to the number', () => {
    const three = ['coffee', 'coffee', 'coffee'];
    expect(flags('Puffin Plaza, two coffees', three)).toEqual([false, false, true]);
    expect(flags('Puffin Plaza, three coffees', three)).toEqual([false, false, false]);
    expect(flags('Puffin Plaza, coffee', three)).toEqual([false, true, true]);
  });

  it('gives each name to its own stop', () => {
    const text = 'Puffin Plaza, gas at Iceberg Fuels and at Foghorn Gas';
    const both = [at('fuel', 'Iceberg Fuels'), at('fuel', 'Foghorn Gas')];
    expect(flags(text, both)).toEqual([false, false]);
    expect(flags('Puffin Plaza, gas at Iceberg Fuels', [both[0] ?? 'fuel', 'fuel'])).toEqual([
      false,
      true,
    ]);
    // The unnamed one is the extra one, also when it was recorded first.
    expect(flags('Puffin Plaza, gas at Iceberg Fuels', ['fuel', both[0] ?? 'fuel'])).toEqual([
      true,
      false,
    ]);
    // One brand, said once and recorded twice.
    const iceberg = at('fuel', 'Iceberg');
    expect(flags('Puffin Plaza via Iceberg', [iceberg, iceberg])).toEqual([false, true]);
    expect(flags('Iceberg, Puffin Plaza, Iceberg', [iceberg, iceberg])).toEqual([false, false]);
  });

  it('does not count a kind in the name of the destination', () => {
    expect(flags('Take me to Foghorn Gas', ['fuel', 'fuel'], 'Foghorn Gas')).toEqual([true, true]);
    const text = 'Gas, then take me to Foghorn Gas';
    expect(flags(text, ['fuel', 'fuel'], 'Foghorn Gas')).toEqual([false, true]);
  });
});
