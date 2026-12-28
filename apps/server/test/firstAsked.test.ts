// "In 20 minutes" counts from the first request, also when a question came in between.
import { describe, expect, it } from 'vitest';
import type { FakeStep } from '../src/ai/model/fake.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { SEARCH, SOLVE, expectKind, intent, planner } from './aiHelpers.js';
import { fakeClock } from './helpers.js';

const MINUTE = 60_000;
/** 14:00 in St. John's. */
const TWO = '2026-12-19T17:30:00.000Z';
const [PLAZA, , FUEL] = FAKE_PLACES as [Place, Place, Place];
const MALLS: Place[] = [
  { ...PLAZA, placeId: 'ChIJfake_east', name: 'East Mall' },
  { ...PLAZA, placeId: 'ChIJfake_west', name: 'West Mall', location: { lat: 47.55, lng: -52.74 } },
];
const within = (amount: number) => ({
  arrival_within: { amount, unit: 'minutes' },
  deadline_strength: 'prefer',
});

/** Asks at `from`, waits, and picks the first mall. */
async function askThenPick(
  opts: {
    text?: string;
    from?: string;
    waitMs?: number;
    record?: ReturnType<typeof intent>;
    minutes?: number;
    clock?: ReturnType<typeof fakeClock>;
    /** How long the model takes before it asks. */
    thinkingMs?: number;
  } = {},
) {
  const { from = TWO, waitMs = 5 * MINUTE, minutes = 20, thinkingMs = 0 } = opts;
  const { text = `Take me to the mall and get gas in ${minutes} minutes` } = opts;
  const record = opts.record ?? intent(['fuel'], null, 'the mall', within(minutes));
  const { clock = fakeClock(from) } = opts;
  const askAll: FakeStep = {
    tools: (seen) => {
      clock.advance(thinkingMs);
      return [{ name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } }];
    },
  };
  const context = planner({
    clock,
    maps: new FakeMapsAdapter({
      places: [...MALLS, FUEL],
      matches: ({ types }, query) =>
        (types ?? []).includes(query === 'the mall' ? 'shopping_mall' : 'gas_station'),
    }),
    script: [{ tools: [record, SEARCH] }, askAll, { tools: [record, SOLVE] }],
  });
  const asked = expectKind(await context.run({ text }), 'clarification');
  clock.advance(waitMs);
  const pick = { offerId: asked.offerId, slot: asked.slot, ref: asked.options[0]?.ref ?? '' };
  const response = await context.run({ text, selections: [pick] });
  const sent = context.model.requests.at(-1)?.messages[0]?.content[0];
  const told = JSON.parse(sent?.type === 'text' ? sent.text : '{}') as Record<string, unknown>;
  return { ...context, clock, asked, response, told };
}

describe('a pick that comes later', () => {
  it('does not move the deadline, and the times of the plan are those of now', async () => {
    const { response, clock, told } = await askThenPick();
    const plan = expectKind(response, 'plan');
    expect(plan.deadline).toMatchObject({ localTime: '14:20', display: '2:20 PM NT today' });
    expect(told.current_local_time).toBe('14:00');
    // Leaving at 14:05, not at 14:00.
    expect(plan.timing.departIso).toBe(new Date(clock()).toISOString());
    const margin = Date.parse(TWO) + 20 * MINUTE - Date.parse(plan.timing.arrivalIso);
    expect(plan.deadline?.marginMinutes).toBe(Math.floor(margin / MINUTE));
  });

  it('counts from the request, not from the moment the question was ready', async () => {
    const clock = fakeClock(TWO);
    const { asked, response } = await askThenPick({ clock, thinkingMs: 3 * MINUTE });
    expect(asked.options).toHaveLength(2);
    expect(expectKind(response, 'plan').deadline?.localTime).toBe('14:20');
  });

  it('says that a deadline has passed in the meantime', async () => {
    const { response } = await askThenPick({ waitMs: 14 * MINUTE, minutes: 10 });
    const plan = expectKind(response, 'plan');
    expect(plan.deadline).toMatchObject({ localTime: '14:10', status: 'deadline_passed' });
  });

  it('keeps a clock time of today that has passed since', async () => {
    const { response } = await askThenPick({
      text: 'Take me to the mall and get gas by 2:03 pm',
      record: intent(['fuel'], '14:03', 'the mall', { deadline_strength: 'prefer' }),
    });
    const plan = expectKind(response, 'plan');
    expect(plan.deadline).toMatchObject({ localTime: '14:03', status: 'deadline_passed' });
  });

  it('means the same day by "tomorrow" when midnight comes in between', async () => {
    const { response } = await askThenPick({
      from: '2026-12-20T03:28:00.000Z', // 23:58 on December 19 in St. John's
      text: 'Take me to the mall and get gas, arrive tomorrow by 9 am',
      record: intent(['fuel'], '09:00', 'the mall', { deadline_day: 'tomorrow' }),
    });
    // It is December 20 by now, so tomorrow of the request is today.
    expect(expectKind(response, 'plan').deadline?.display).toBe('9:00 AM NT today');
  });

  it('counts a new request without a choice from its own time', async () => {
    const clock = fakeClock(TWO);
    await askThenPick({ clock });
    const again = await askThenPick({ clock });
    expect(expectKind(again.response, 'plan').deadline?.localTime).toBe('14:25');
  });
});
