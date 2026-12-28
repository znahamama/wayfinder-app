// How long the user wants to stay at a stop: in more words, and at a stop named only by its brand.
// A visit is never a deadline, and a deadline never a visit.
import { describe, expect, it } from 'vitest';
import { groundRequest } from '../src/ai/requestGrounding.js';
import { ToolArgs } from '../src/ai/tools/definitions.js';
import { SEARCH, SOLVE, TIME_ZONE, expectKind, intent, planner } from './aiHelpers.js';

const MORNING = Date.parse('2026-07-15T11:00:00Z');
const MALL = 'then take me to the Avalon Mall';
type Recorded = [category: string, name: string | null, minutes: number | null][];

function ground(text: string, stops: Recorded, extra: Record<string, unknown> = {}) {
  const { input } = intent([], null, 'Avalon Mall', {
    stops: stops.map(([category, place_query, dwell_minutes]) => ({
      category,
      strength: 'must',
      place_query,
      dwell_minutes,
    })),
    ...extra,
  });
  return groundRequest(ToolArgs.record_intent.parse(input), text, MORNING, TIME_ZONE);
}
const accepts = (...args: Parameters<typeof ground>) => ground(...args).ok;
const within = (amount: number) => ({
  arrival_within: { amount, unit: 'minutes' },
  deadline_strength: 'must',
});

const AMOUNTS = [
  ...['exactly', 'precisely', 'about', 'around', 'roughly', 'approximately', 'at least', 'at most'],
  ...['up to', 'a quick', 'just', 'only', 'maximum', 'no more than', 'no longer than', 'a short'],
];

describe('a length of visit', () => {
  it.each(AMOUNTS)('is read after "%s", at a kind and at a brand', (amount) => {
    expect(accepts(`Stop for gas for ${amount} 8 minutes, ${MALL}`, [['fuel', null, 8]])).toBe(
      true,
    );
    expect(accepts(`Stop at Esso for ${amount} 8 minutes, ${MALL}`, [['fuel', 'Esso', 8]])).toBe(
      true,
    );
    expect(accepts(`Spend ${amount} 8 minutes at Esso, ${MALL}`, [['fuel', 'Esso', 8]])).toBe(true);
  });

  it.each([
    'Stop at Tim Hortons for 8 minutes, then take me to the Avalon Mall',
    "Avalon Mall, Tim Horton's for 8 minutes",
    'Avalon Mall, 8 minutes at Tim Hortons',
    'Avalon Mall, an 8 minute Tim Hortons stop',
    'Avalon Mall with a quick 8-minute stop at Tim Hortons',
    'Avalon Mall, Tim Hortons (8 min)',
    'Avalon Mall, coffee at Tim Hortons for 8 minutes',
    'Avalon Mall, stop 8 minutes at the Tim Hortons',
  ])('is read at a brand: %s', (text) => {
    const name = text.includes("Horton's") ? "Tim Horton's" : 'Tim Hortons';
    expect(accepts(text, [['coffee', name, 8]])).toBe(true);
    expect(accepts(text, [['coffee', name, 9]])).toBe(false);
  });

  it('belongs to the stop it was said of', () => {
    const text = `Esso for 8 minutes and Tim Hortons for 15 minutes, ${MALL}`;
    const both = (fuel: number, coffee: number): Recorded => [
      ['fuel', 'Esso', fuel],
      ['coffee', 'Tim Hortons', coffee],
    ];
    expect(accepts(text, both(8, 15))).toBe(true);
    expect(accepts(text, both(15, 8))).toBe(false);
    expect(accepts(`Tim Hortons, and Esso for 8 minutes, ${MALL}`, both(8, 8))).toBe(false);
  });

  it('is no visit at a name that nobody recorded', () => {
    expect(accepts(`Stop at Esso for 8 minutes, ${MALL}`, [['fuel', null, 8]])).toBe(false);
  });
});

describe('a visit and a deadline', () => {
  it.each([
    'Stop at Esso for exactly 8 minutes, then take me to the Avalon Mall',
    'Esso for at most 8 minutes, then the Avalon Mall',
    'Spend up to 8 minutes at Esso, then the Avalon Mall',
    'Avalon Mall with a quick 8 minutes at Esso',
  ])('a visit is no deadline: %s', (text) => {
    expect(accepts(text, [['fuel', 'Esso', null]], within(8))).toBe(false);
    // Not recorded, it is said to be unused.
    const left = ground(text, [['fuel', 'Esso', null]]);
    expect(left.ok && left.request.unused).toHaveLength(1);
  });

  it.each([
    'Stop at Esso and be at the Avalon Mall in 20 minutes',
    'Avalon Mall in exactly 20 minutes with a stop at Esso',
    'Avalon Mall within at most 20 minutes, stop at Esso',
    'Avalon Mall via Esso, I need to arrive within 20 minutes',
    'Avalon Mall via Esso, get there in about 20 minutes',
    'Stop at Esso, I have at most 20 minutes to get to the Avalon Mall',
  ])('a deadline is no visit: %s', (text) => {
    expect(accepts(text, [['fuel', 'Esso', 20]])).toBe(false);
    expect(accepts(text, [['fuel', 'Esso', null]], within(20))).toBe(true);
  });

  it('both in one request', () => {
    const text =
      'Stop at Esso for exactly 8 minutes, then take me to Avalon Mall. I need to arrive within 25 minutes.';
    expect(accepts(text, [['fuel', 'Esso', 8]], within(25))).toBe(true);
    expect(accepts(text, [['fuel', 'Esso', 25]], within(8))).toBe(false);
  });

  it.each([
    'Avalon Mall via Esso, which is 20 minutes away',
    'Avalon Mall, the Esso 20 minutes from here',
    'Avalon Mall via Esso, open for 20 minutes',
    'Avalon Mall, Esso is only open for 20 minutes',
    'Drive for 20 minutes then stop at Esso, then the Avalon Mall',
    'Avalon Mall, Esso closes in 20 minutes',
    'Avalon Mall, Esso 20 minutes before the mall',
    'Avalon Mall via Esso, at most 20 minutes of detour',
  ])('something else is neither: %s', (text) => {
    expect(accepts(text, [['fuel', 'Esso', 20]])).toBe(false);
  });

  it('the time of an optional detour stays one', () => {
    const detour = { max_detour_minutes: { value: 5, strength: 'must' } };
    expect(
      accepts('Avalon Mall via Esso, add at most 5 minutes', [['fuel', 'Esso', null]], detour),
    ).toBe(true);
    expect(accepts('Avalon Mall, add at most 5 minutes at Esso', [['fuel', 'Esso', 5]])).toBe(true);
    expect(
      accepts('Avalon Mall, add at most 5 minutes at Esso', [['fuel', 'Esso', null]], detour),
    ).toBe(false);
  });
});

describe('a limit is no exact promise', () => {
  const plan = async (words: string, recorded: number | null = 8) => {
    const text = `Puffin Plaza, stop at Iceberg Fuels for ${words}`;
    const stop = {
      category: 'fuel',
      strength: 'must',
      place_query: 'Iceberg Fuels',
      dwell_minutes: recorded,
    };
    const script = [
      { tools: [intent([], null, 'Puffin Plaza', { stops: [stop] }), SEARCH] },
      { tools: [SOLVE] },
    ];
    return expectKind(await planner({ script }).run({ text }), 'plan');
  };
  const LONGER = (words: string) =>
    `You asked for '${words}' (Gas station). The plan counts 8 minutes there, so a longer visit makes you arrive later.`;
  const SHORTER = (words: string) =>
    `You asked for '${words}' (Gas station). The plan counts 8 minutes there, the longest you gave.`;

  it.each([
    'at least 8 minutes',
    'no less than 8 minutes',
    'more than 8 minutes',
    '8 minutes or more',
    '8 minutes at least',
    'a minimum of 8 minutes',
  ])('"%s" is planned with the shortest visit, and says so', async (words) => {
    const { stops, notes } = await plan(words);
    expect(stops[0]?.stopMinutes).toBe(8);
    expect(notes).toEqual([LONGER(words)]);
  });

  it.each([
    'at most 8 minutes',
    'up to 8 minutes',
    'no more than 8 minutes',
    'no longer than 8 minutes',
    'less than 8 minutes',
    'under 8 minutes',
    'max 8 minutes',
    '8 minutes max',
    '8 minutes or less',
    '8 minutes at most',
    'a maximum of 8 minutes',
  ])('"%s" is planned with the longest visit, and says so', async (words) => {
    const { stops, notes } = await plan(words);
    expect(stops[0]?.stopMinutes).toBe(8);
    expect(notes).toEqual([SHORTER(words)]);
  });

  it.each(['exactly 8 minutes', 'about 8 minutes', 'a quick 8 minutes', '8 minutes'])(
    '"%s" needs no note',
    async (words) => expect((await plan(words)).notes).toEqual([]),
  );
});
