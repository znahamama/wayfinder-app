// What the request asks for and the plan does not have: a kind of stop that was not recorded, and
// wishes that nothing can check. The model has no part in it.
import { describe, expect, it } from 'vitest';
import type { FakeStep } from '../src/ai/model/fake.js';
import { leftOut, missingStopNotes, uncheckedNotes } from '../src/ai/leftOut.js';
import { readTimes } from '../src/ai/timeExpressions.js';
import { ToolArgs } from '../src/ai/tools/definitions.js';
import { groundRequest } from '../src/ai/requestGrounding.js';
import { isCategoryInsteadOfDestination, isGrounded } from '../src/ai/grounding.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { CASES } from '../eval/cases.js';
import { SEARCH, SOLVE, expectKind, intent, planner, type FakeStop } from './aiHelpers.js';

type Stops = (string | FakeStop)[];
const read = (text: string, stops: Stops = [], destination = 'Puffin Plaza', extra = {}) =>
  leftOut(
    ToolArgs.record_intent.parse(intent(stops, null, destination, extra).input),
    readTimes(text),
  );

const NO_PHARMACY = 'You mentioned a pharmacy, but this plan has no pharmacy stop.';
const FULL = 'Trips can have up to 3 stops.';

describe('a kind of stop without a recorded stop', () => {
  it.each<[string, string[], string[]]>([
    [
      'Puffin Plaza with gas, coffee, groceries and a pharmacy',
      ['fuel', 'coffee'],
      ['grocery', 'pharmacy'],
    ],
    ['Take me to Puffin Plaza and stop for gas', [], ['fuel']],
    ['Take me to Puffin Plaza, fill my prescription on the way', [], ['pharmacy']],
    ['Can you take me to Puffin Plaza and stop at a pharmacy?', [], ['pharmacy']],
    ['Is there a pharmacy on the way to Puffin Plaza?', [], ['pharmacy']],
    ['Will you stop for gas on the way to Puffin Plaza?', [], ['fuel']],
    ['Would you stop for gas on the way to Puffin Plaza?', [], ['fuel']],
    ['Can you stop for gas on the way to Puffin Plaza?', [], ['fuel']],
    ['Could you stop for gas on the way to Puffin Plaza?', [], ['fuel']],
    ['When we go to Puffin Plaza, would you stop at a pharmacy?', [], ['pharmacy']],
    ['Is Puffin Plaza open, and will you stop for gas?', [], ['fuel']],
    ['Puffin Plaza, stop for lunch', [], ['restaurant']],
    ['Puffin Plaza, no coffee and get gas', [], ['fuel']],
    ["Don't be late and stop for gas, Puffin Plaza", [], ['fuel']],
    ['Be at Puffin Plaza no later than 5 and stop for gas', [], ['fuel']],
    ['Puffin Plaza, somewhere to park and an ATM', [], ['parking', 'atm']],
    ['Puffin Plaza, charge the car', [], ['ev_charging']],
    ['Get a snack from the gas station, then Puffin Plaza', [], ['fuel']],
    ['Take me to Puffin Plaza for gas on the way', [], ['fuel']],
    ["I'm at Codfish College, take me to Puffin Plaza and get gas", [], ['fuel']],
    ['Puffin Plaza, I need to be at the pharmacy first', [], ['pharmacy']],
    ["I'm in a hurry get gas then take me to Puffin Plaza", [], ['fuel']],
  ])('is found: %s', (text, recorded, missing) =>
    expect(read(text, recorded).stops).toEqual(missing),
  );

  it.each<[why: string, text: string, recorded?: string[], destination?: string]>([
    ['recorded', 'Puffin Plaza, stop for gas', ['fuel']],
    ['recorded once, asked for twice', 'Puffin Plaza with two coffees', ['coffee']],
    ['the destination', 'Take me to the pharmacy', [], 'the pharmacy'],
    [
      'the destination, named again',
      'Take me to the pharmacy. The pharmacy closes soon',
      [],
      'the pharmacy',
    ],
    ['in its name', 'Take me to Barnacle Coffee House', [], 'Barnacle Coffee House'],
    ['in a name that was cut short', 'Take me to Barnacle Food Hall', [], 'Barnacle'],
    ['in the name of a stop', 'Puffin Plaza, gas at Bank Road Irving', ['fuel']],
    ['the start', 'Trip from the coffee shop on Water Street to Puffin Plaza'],
    ['the start, first', 'From the gas station on Main Road to Puffin Plaza'],
    ['the start, last', 'Take me to Puffin Plaza from the pharmacy'],
    ['the start', "I'm at the coffee shop on Water Street, take me to Puffin Plaza"],
    ['the start', "I'm in the gas station on Main Road. Take me to Puffin Plaza"],
    ['the start', 'Starting at the pharmacy, take me to Puffin Plaza'],
    ['the start', 'Leaving the restaurant now, take me to Puffin Plaza'],
    ['refused with no', 'Puffin Plaza, no gas'],
    ['refused with not', 'Puffin Plaza, not the pharmacy'],
    ["refused with don't", "Take me to Puffin Plaza, don't stop for gas"],
    ['refused with a curly apostrophe', 'Take me to Puffin Plaza, don’t stop for gas'],
    ['refused with do not', 'Do not stop for gas or coffee, Puffin Plaza'],
    ['refused with without', 'Puffin Plaza without stopping for coffee'],
    ['refused in a list', 'Puffin Plaza, no gas, coffee or food'],
    ['had already', 'I already got gas, take me to Puffin Plaza'],
    ['accessible parking', 'Puffin Plaza, a cafe with accessible parking', ['coffee']],
    ['wheelchair parking', 'Puffin Plaza, I need wheelchair parking'],
    ['parking of a place', 'Puffin Plaza, a cafe with free parking', ['coffee']],
    ['a question about the place', 'Take me to Puffin Plaza. Is parking verified?'],
    ['a question with will', 'Take me to Puffin Plaza. Will the pharmacy be open?'],
    ['a question with would you', 'Take me to Puffin Plaza. Which pharmacy would you take?'],
    ['a refused request', "Will you take me to Puffin Plaza and don't stop for gas?"],
    ['a time of day', 'Get me to Puffin Plaza before dinner'],
    ['a time of day', 'Puffin Plaza at lunch time'],
    ['what the destination is for', 'Take me to Puffin Plaza for lunch'],
    ['what the destination is for', 'Take me to Puffin Plaza to buy groceries'],
    ['one stop said twice', 'Puffin Plaza, breakfast at a cafe', ['coffee']],
    ['one stop said twice', 'Puffin Plaza, groceries for dinner', ['grocery']],
    ['no stop at all', 'Take my EV to Puffin Plaza and save fuel'],
    ['no stop at all', 'Puffin Plaza, I only have cash, by the food court'],
  ])('says nothing (%s): %s', (_, text, recorded = [], destination = 'Puffin Plaza') => {
    const stops = recorded.map((category) => ({
      category,
      strength: 'must' as const,
      ...(text.includes('Bank Road') && { place_query: 'Bank Road Irving' }),
    }));
    expect(read(text, stops, destination).stops).toEqual([]);
  });

  it('says nothing about parking when accessible parking was recorded', () => {
    const extra = { accessibility: { need: 'wheelchair_parking', strength: 'must' } };
    expect(read('Puffin Plaza, I need parking', [], 'Puffin Plaza', extra).stops).toEqual([]);
  });

  it('is one sentence each, with the limit once and only when it is reached', () => {
    expect(missingStopNotes(['pharmacy'], 1)).toEqual([NO_PHARMACY]);
    expect(missingStopNotes(['pharmacy'], 3)).toEqual([`${NO_PHARMACY} ${FULL}`]);
    expect(missingStopNotes(['pharmacy', 'atm'], 3)).toEqual([
      NO_PHARMACY,
      `You mentioned an ATM, but this plan has no ATM stop. ${FULL}`,
    ]);
    expect(missingStopNotes([], 3)).toEqual([]);
  });
});

describe('a wish that nothing can check', () => {
  it.each<[string, string[]]>([
    ['a quiet coffee shop', ['quiet']],
    ['somewhere quieter with a patio and wifi', ['quiet', 'patio', 'wifi']],
    ['a cafe with Wi-Fi', ['wifi']],
    ['avoid tolls and highways', ['avoiding highways']],
    ['avoid tolls, highways', ['avoiding highways']],
    ['without the highway', ['avoiding highways']],
    ['stay off the highway', ['avoiding highways']],
    ["don't take the highway", ['avoiding highways']],
    ['coffee at a drive-through', ['drive-through']],
    ['a drive thru', ['drive-through']],
    ['a drive through coffee shop', ['drive-through']],
  ])('is found: %s', (wish, found) =>
    expect(read(`Take me to Puffin Plaza, ${wish}`, ['coffee']).wishes).toEqual(found),
  );

  it.each([
    ...['avoid tolls', 'no toll roads', 'a toll-free route'],
    ...['avoid tolls and highways', 'avoid tolls, highways'],
  ])('avoiding tolls is something Google can be asked for: %s', (wish) => {
    const found = read(`Take me to Puffin Plaza, ${wish}`, ['coffee']);
    expect(found.avoidsTolls).toBe(true);
    expect(found.wishes).not.toContain('avoiding tolls');
  });

  it.each(["I don't mind tolls", "don't avoid tolls", 'tolls are fine', 'a quiet cafe'])(
    'no wish to avoid tolls: %s',
    (words) => expect(read(`Take me to Puffin Plaza, ${words}`).avoidsTolls).toBe(false),
  );

  it.each([
    ...['not a quiet place', 'it does not need to be quiet', 'without a patio', 'no wifi needed'],
    ...['take the highway', 'just off the highway', "I don't mind tolls", "don't avoid tolls"],
    ...['avoid downtown, the highway is fine', 'already on the highway'],
    ...['no later than 5 on the highway', 'drive through the park', 'a drive through downtown'],
  ])('is not there: %s', (words) =>
    expect(read(`Take me to Puffin Plaza, ${words}`, ['coffee']).wishes).toEqual([]),
  );

  it.each([
    ['Take me to Quiet Harbour', 'Quiet Harbour'],
    ['Take me to the Patio Cafe', 'Patio Cafe'],
    ['Go from Quiet Street to Puffin Plaza', 'Puffin Plaza'],
  ])('is not a word of a name: %s', (text, destination) =>
    expect(read(text, [], destination).wishes).toEqual([]),
  );

  it('is told in our own words', () => {
    expect(uncheckedNotes(['quiet', 'avoiding highways'])).toEqual([
      'Not checked: quiet, avoiding highways.',
    ]);
    expect(uncheckedNotes([])).toEqual([]);
  });
});

describe('the notes', () => {
  const TEXT = 'Take me to Puffin Plaza, stop for gas, find a quiet cafe and a pharmacy';
  const script = (stops: Stops, extra = {}): FakeStep[] => [
    { tools: [intent(stops, null, 'Puffin Plaza', extra), SEARCH] },
    { tools: [SOLVE] },
  ];

  it('are on every plan, to check before confirming, and stay after a rerank', async () => {
    const env = planner({ script: script(['fuel', 'coffee']) });
    const plan = expectKind(await env.run({ text: TEXT }), 'plan');
    expect(plan.alternatives.length).toBeGreaterThan(0);
    const ranked = await env.again(plan.solveId, 'shortest_distance');
    if (ranked.kind !== 'plan') throw new Error(ranked.kind);
    for (const answer of [plan, ranked]) {
      expect(answer.notes).toContain('Not checked: quiet.');
      for (const shown of [answer, ...answer.alternatives]) {
        expect(shown.checkBeforeConfirm).toEqual([NO_PHARMACY]);
        expect(shown.warnings).toContain(NO_PHARMACY);
      }
    }
  });

  it('are on "no feasible plan" and on each of its options', async () => {
    const extra = { arrival_within: { amount: 9, unit: 'minutes' }, deadline_strength: 'must' };
    const env = planner({ script: script(['fuel'], extra) });
    const text = 'Take me to Puffin Plaza in 9 minutes, stop for gas and a pharmacy, no highways';
    const none = expectKind(await env.run({ text }), 'no_feasible_plan');
    expect(none.notes).toEqual(
      expect.arrayContaining([NO_PHARMACY, 'Not checked: avoiding highways.']),
    );
    expect(none.options.length).toBeGreaterThan(0);
    for (const option of none.options) expect(option.checkBeforeConfirm).toEqual([NO_PHARMACY]);
  });

  it('do not name the kind of place that the destination is', async () => {
    const diner = {
      ...(FAKE_PLACES[0] as Place),
      placeId: 'ChIJfake_diner',
      name: 'Razorbill Diner',
      types: ['restaurant'],
      primaryType: 'restaurant',
    };
    const env = planner({
      maps: new FakeMapsAdapter({ places: [diner] }),
      script: [{ tools: [intent([], null, 'Razorbill Diner'), SEARCH] }, { tools: [SOLVE] }],
    });
    const plan = expectKind(
      await env.run({ text: 'I want dinner, take me to Razorbill Diner' }),
      'plan',
    );
    expect(plan.checkBeforeConfirm).toBeUndefined();
    expect(plan.notes).toEqual([]);
  });
});

describe('over every request text of the evals', () => {
  const NOW = Date.parse('2026-12-19T17:30:00.000Z');
  /** What the scripts record for each text, without the records that the server refuses. */
  const records = CASES.flatMap(({ id, steps }) =>
    steps.flatMap(({ text, script }) =>
      script({ foreign: 'pl_f', earlierTurn: 'pl_e' })
        .flatMap(({ tools }) => (Array.isArray(tools) ? tools : []))
        .filter(({ name }) => name === 'record_intent')
        .flatMap(({ input }) => {
          const parsed = ToolArgs.record_intent.safeParse(input);
          if (!text || !parsed.success) return [];
          const record = parsed.data;
          const isAccepted =
            isGrounded(record.destination_query, text) &&
            !isCategoryInsteadOfDestination(
              record.destination_query,
              text,
              record.stops.map(({ category }) => category),
            ) &&
            groundRequest(record, text, NOW, 'America/St_Johns').ok;
          return isAccepted ? [{ id, text, record }] : [];
        }),
    ),
  );
  const noted = records.flatMap(({ id, text, record }) => {
    const { stops, wishes } = leftOut(record, readTimes(text));
    const notes = [...missingStopNotes(stops, record.stops.length), ...uncheckedNotes(wishes)];
    return notes.map((note) => `${id}: ${note}`);
  });

  it('gives no note but these', () => {
    expect(records.length).toBeGreaterThan(80);
    expect([...new Set(noted)].sort()).toEqual([
      `FOUR-1: ${NO_PHARMACY} ${FULL}`,
      // The script drops the gas stop, and then gives up: this one is right, and no plan shows it.
      'NEG-1: You mentioned a gas station, but this plan has no gas stop.',
      'QUIET-1: Not checked: quiet.',
    ]);
  });
});
