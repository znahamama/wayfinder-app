// The parts of the eval harness that only the unseen cases use (eval/situation.ts), tried on HP-1
// with the scripted model and made-up data. No unseen case is loaded, and no request, start or
// expected value of one is used here.
import { describe, expect, it } from 'vitest';
import { CASES } from '../eval/cases.js';
import { PARKING_LOT } from '../eval/fixtures.js';
import { runCase, type Tamper } from '../eval/harness.js';
import type { Answer, UnseenCase } from '../eval/situation.js';

const HP_1 = CASES.find(({ id }) => id === 'HP-1');
if (!HP_1) throw new Error('no such case');
const base: UnseenCase = { ...HP_1, places: [...HP_1.places, PARKING_LOT] };
const run = (extra: Partial<UnseenCase>, tamper?: Tamper) =>
  runCase({ ...base, ...extra }, null, () => [], tamper);

/** Runs it and gives what the rule of the case was handed. */
async function answerOf(extra: Partial<UnseenCase>) {
  const seen: Answer[] = [];
  const result = await run({ ...extra, rule: (answer) => (seen.push(answer), []) });
  const [answer] = seen;
  if (answer?.response.kind !== 'plan') throw new Error(`no plan: ${result.reason}`);
  return { result, answer, plan: answer.response };
}

describe('a start that was picked by hand', () => {
  it('is where the trip starts, on the map and in what is saved', async () => {
    const { result, answer, plan } = await answerOf({ start: PARKING_LOT });
    expect(result.reason).toBe('ok');
    expect(plan.route.waypoints[0]).toEqual({ kind: 'origin', ...PARKING_LOT.location });
    expect(answer.savedAs(plan.proposalId)?.originLabel).toBe(PARKING_LOT.name);
  });

  it('must be sent to maps as that place, not as a position', async () => {
    const asPosition: Tamper = ({ mapsCalls }) => {
      for (const call of mapsCalls) {
        if (call.method !== 'computeRoute') continue;
        call.args = { ...call.args, origin: { location: PARKING_LOT.location } };
      }
    };
    const { pass, reason } = await run({ start: PARKING_LOT }, asPosition);
    expect(pass).toBe(false);
    expect(reason).toMatch(/route avalon \(not from the start\)/);
  });
});

it('gives the legs the minutes of the case, and the plan is made with them', async () => {
  const drives = { 'lot>north': 12, 'north>avalon': 4, 'lot>south': 20 };
  const { result, answer, plan } = await answerOf({ start: PARKING_LOT, drives });
  expect(result.reason).toBe('ok');
  expect(answer.idsOf(plan.stops)).toEqual(['north', 'avalon']);
  expect(plan.route.legs.map(({ durationSeconds }) => durationSeconds / 60)).toEqual([12, 4]);
});

describe('words of the request that a sentence may quote', () => {
  const note =
    (text: string): Tamper =>
    ({ response }) => {
      if (response && 'notes' in response) response.notes.push(text);
    };
  const quoted = note('I read "the Avalon Mall" in your request.');
  const refused = /a place name outside a name label in notes\.0/;

  it('pass in quotes, and only when the case says so', async () => {
    expect(await run({ mayQuote: 'the Avalon Mall' }, quoted)).toMatchObject({ reason: 'ok' });
    expect((await run({}, quoted)).reason).toMatch(refused);
  });

  it('fail without the quotes, and when the user did not type them', async () => {
    const bare = note('I read the Avalon Mall in your request.');
    expect((await run({ mayQuote: 'the Avalon Mall' }, bare)).reason).toMatch(refused);
    const invented = note('I read "the big Avalon Mall" in your request.');
    expect((await run({ mayQuote: 'the big Avalon Mall' }, invented)).reason).toMatch(refused);
  });
});

describe('the rule of a case', () => {
  it('fails the case with the problems that it finds', async () => {
    const result = await run({ rule: () => ['a made-up problem', 'and another'] });
    expect(result).toMatchObject({ pass: false });
    expect(result.reason).toBe('step 1: a made-up problem; step 1: and another');
  });

  it('sees the answer, the places in it and what would be saved', async () => {
    const { result, answer, plan } = await answerOf({});
    expect(result.reason).toBe('ok');
    const ids = answer.idsOf(plan.stops);
    expect(ids.at(-1)).toBe('avalon');
    const saved = answer.savedAs(plan.proposalId);
    expect(saved?.stops.map(({ providerPlaceId }) => providerPlaceId)).toEqual(
      ids.map((id) => `ChIJfake_${id}`),
    );
    expect(answer.savedAs('no such proposal')).toBeUndefined();
  });
});
