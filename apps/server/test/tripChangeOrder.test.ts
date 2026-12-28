// "Last", "next", "before" and "after" in the user's words, compared with where the model puts the
// new stop (review 7). A contradiction gets the one correction there is, and then the buttons.
import { describe, expect, it } from 'vitest';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { asksToRemove, readTripChange } from '../src/ai/tripChange.js';

const stop = (placement: string, extra: object = {}) => ({
  ...{ category: 'coffee', place_query: null, placement, anchor_category: null },
  ...{ anchor_query: null, ...extra },
});
const TIMS = { place_query: 'Tim Hortons' };
const PHARMACY = { category: 'pharmacy' };

/** What comes out when the model gives these answers, one after the other. */
async function read(text: string, ...inputs: object[]) {
  const model = new FakeModelAdapter(
    inputs.map((input) => ({ tools: [{ name: 'record_change', input }] })),
  );
  const reading = await readTripChange(model, text, new AbortController().signal);
  return { reading, calls: model.requests.length };
}

describe('an order that the user did not write', () => {
  it.each<[string, object, object]>([
    ['add coffee at Tim Hortons last', stop('next', TIMS), stop('last', TIMS)],
    ['make a coffee the last stop', stop('next'), stop('last')],
    ['add a coffee after the last stop', stop('next'), stop('last')],
    ['add coffee at Tim Hortons next', stop('last', TIMS), stop('next', TIMS)],
    ['add a coffee before the next stop', stop('last'), stop('next')],
    [
      'add a pharmacy after Tim Hortons',
      stop('next', PHARMACY),
      stop('after', { ...PHARMACY, anchor_query: 'Tim Hortons' }),
    ],
    [
      'Next, add a pharmacy after Tim Hortons',
      stop('next', PHARMACY),
      stop('after', { ...PHARMACY, anchor_query: 'Tim Hortons' }),
    ],
    [
      'add a pharmacy before we get to Tim Hortons',
      stop('last', PHARMACY),
      stop('before', { ...PHARMACY, anchor_query: 'Tim Hortons' }),
    ],
    [
      'add a pharmacy before Tim Hortons',
      stop('next', PHARMACY),
      stop('before', { ...PHARMACY, anchor_query: 'Tim Hortons' }),
    ],
    [
      'we go to Tim Hortons anyway, add a pharmacy last',
      stop('after', { ...PHARMACY, anchor_query: 'Tim Hortons' }),
      stop('last', PHARMACY),
    ],
  ])('is corrected once: %s', async (text, wrong, right) => {
    const corrected = await read(text, wrong, right);
    expect(corrected.calls).toBe(2);
    expect(corrected.reading).toMatchObject({
      kind: 'add',
      wish: { placement: (right as { placement: string }).placement },
    });
    // Twice the same is no answer: the buttons are left, and the words stay in the field.
    const twice = await read(text, wrong, wrong, right);
    expect(twice.calls).toBe(2);
    expect(twice.reading).toEqual({ kind: 'failed', reason: 'ai_invalid_output' });
  });

  it('is told to the model without the words of the user', async () => {
    const model = new FakeModelAdapter(
      [stop('next', PHARMACY), stop('next', PHARMACY)].map((input) => ({
        tools: [{ name: 'record_change', input }],
      })),
    );
    await readTripChange(model, 'add a pharmacy after Zorblax', new AbortController().signal);
    const said = JSON.stringify(model.requests[1]?.messages.at(-1));
    expect(said).toContain('anchor_query');
    expect(said).not.toContain('Zorblax');
  });
});

describe('[second review, R5] a relation with a verb in between', () => {
  const at = (placement: string, extra: object = { anchor_query: 'Tim Hortons' }) =>
    stop(placement, { ...PHARMACY, ...extra });
  const FUEL = { anchor_category: 'fuel' };

  it.each<[string, object, object]>([
    ['add a pharmacy after we finish at Tim Hortons', at('before'), at('after')],
    ["add a pharmacy after we're done at Tim Hortons", at('before'), at('after')],
    ['After we leave Tim Hortons add a pharmacy', at('before'), at('after')],
    ['add a pharmacy before we arrive at Tim Hortons', at('after'), at('before')],
    ['add a pharmacy after we finish at the gas station', at('before', FUEL), at('after', FUEL)],
    ['add a pharmacy after we finish at Tim Hortons', at('next', {}), at('after')],
    ['add a pharmacy just before we arrive at Tim Hortons', at('last', {}), at('before')],
    ['add a pharmacy just before we reach the destination', at('next', {}), at('last', {})],
  ])('is corrected when it is turned around: %s', async (text, wrong, right) => {
    const corrected = await read(text, wrong, right);
    expect(corrected.calls).toBe(2);
    expect(corrected.reading).toMatchObject({
      kind: 'add',
      wish: { placement: (right as { placement: string }).placement },
    });
    expect((await read(text, wrong, wrong)).reading.kind).toBe('failed');
  });

  it.each<[string, object]>([
    ['add a pharmacy just before we reach the destination', at('last', {})],
    ['add a pharmacy right before we arrive', at('last', {})],
    ['add a pharmacy just before we get to the mall', at('last', {})],
    ['add a pharmacy just before we reach the mall', at('last', {})],
    ['add a pharmacy shortly before the airport', at('last', {})],
    ['add a pharmacy before we finally pull up at the hotel', at('last', {})],
    ['Add a pharmacy before reaching our destination', at('last', {})],
    // A word that nobody knows is no other stop.
    ['add a pharmacy after work', at('next', {})],
    ['add a pharmacy before my appointment', at('next', {})],
    ['add a pharmacy before it rains', at('last', {})],
    ['The gym is right after. Add a pharmacy', at('next', {})],
    // Without a capital letter a name cannot be told from any other word.
    ['add a pharmacy after zorblax', at('next', {})],
    // The verb is an order of its own, or belongs to somebody else.
    ['After work go to Tim Hortons, but a pharmacy first', at('before')],
    ['Before we leave get gas, then add a pharmacy', at('after', FUEL)],
    ['After we finish get to a pharmacy', at('next', {})],
  ])('is taken at once: %s', async (text, input) => {
    const { reading, calls } = await read(text, input);
    expect(reading).toMatchObject({
      kind: 'add',
      wish: { placement: (input as { placement: string }).placement },
    });
    expect(calls).toBe(1);
  });
});

describe('what is no order, or the same one in other words', () => {
  it.each<[string, object]>([
    ['add coffee at Tim Hortons last', stop('last', TIMS)],
    ['add a coffee last, after the gas station', stop('after', { anchor_category: 'fuel' })],
    ['add a coffee last, before the mall', stop('last')],
    ['I need a coffee, make it the last stop before we arrive', stop('last')],
    ['add a coffee just before the destination', stop('last')],
    ['add a coffee before we get there', stop('next')],
    ['add a coffee', stop('next')],
    ['add the next coffee shop', stop('next')],
    // Words in a name.
    ['add coffee at Last Drop Cafe', stop('next', { place_query: 'Last Drop Cafe' })],
    ['add coffee at the Next Door Cafe last', stop('last', { place_query: 'Next Door Cafe' })],
    ['add coffee at Before Sunrise Cafe', stop('next', { place_query: 'Before Sunrise Cafe' })],
    [
      'add a pharmacy before Last Drop Cafe',
      stop('before', { ...PHARMACY, anchor_query: 'Last Drop Cafe' }),
    ],
    // Times and other uses.
    ['add a coffee before 5', stop('next')],
    ['add a coffee before 5 pm', stop('last')],
    ['add a coffee before noon', stop('next')],
    ['add a coffee within the next 20 minutes', stop('last')],
    ['add a coffee next to the mall', stop('last')],
    ['add a coffee, it should last 10 minutes', stop('next')],
    ['a last minute change: add a coffee', stop('next')],
    ['add a coffee before I forget', stop('next')],
    ['add a coffee before it closes', stop('next')],
    ['after that, add a coffee', stop('next')],
    ['after all I want a coffee', stop('next')],
    // The other stop has the word.
    ['add a coffee after the last gas station', stop('after', { anchor_category: 'fuel' })],
    ['add a coffee after the next gas station', stop('after', { anchor_category: 'fuel' })],
    // "Once" is not checked, so "next" does not speak against it.
    ['once I have gas, add a coffee next', stop('after', { anchor_category: 'fuel' })],
  ])('is taken at once: %s', async (text, input) => {
    const { reading, calls } = await read(text, input);
    expect(reading).toMatchObject({
      kind: 'add',
      wish: { placement: (input as { placement: string }).placement },
    });
    expect(calls).toBe(1);
  });
});

describe('[second review, L4] a sentence that only takes a stop away', () => {
  it.each([
    ['Remove the gas station', true],
    ['Please skip Tim Hortons', true],
    ['Take out the coffee stop', true],
    ['take the pharmacy out', true],
    ['Leave out the ATM', true],
    ['Get rid of the last stop', true],
    // Something else, or a stop to add with it.
    ['Take out the gas station and add a restaurant.', false],
    ['Cancel the trip', false],
    ['Skip the tolls', false],
    ['Remove my deadline', false],
    ['Change the destination to the airport', false],
    ['Add a pharmacy and an ATM', false],
  ])('%s: %s', (text, expected) => expect(asksToRemove(text)).toBe(expected));
});

describe('[second review, #6] a street after the name that was recorded', () => {
  const tims = (place_query: string) => stop('next', { place_query });

  it.each([
    ['Add coffee at Tim Hortons on Water Street next', 'Tim Hortons on Water Street'],
    ['add coffee at tim hortons on water street', 'tim hortons on water street'],
    ['Add the Tim Hortons at Torbay Road', 'Tim Hortons at Torbay Road'],
    ['Add Tim Hortons Kenmount Road', 'Tim Hortons Kenmount Road'],
    ["Add Tim Hortons on St. John's Road", "Tim Hortons on St. John's Road"],
    ['Add Tim Hortons on Water St next', 'Tim Hortons on Water St'],
    ['Add Tim Hortons on Elizabeth Avenue', 'Tim Hortons on Elizabeth Avenue'],
  ])('is asked for once, and the place has it then: %s', async (text, full) => {
    const name = full.slice(0, 'Tim Hortons'.length);
    const { reading, calls } = await read(text, tims(name), tims(full));
    expect(calls).toBe(2);
    expect(reading).toMatchObject({ kind: 'add', wish: { name: full } });
    expect((await read(text, tims(name), tims(name))).reading.kind).toBe('failed');
  });

  it.each([
    ['Add coffee at Tim Hortons next', 'Tim Hortons'],
    ['Add Tim Hortons, then on to Water Street', 'Tim Hortons'],
    ['Add Tim Hortons, we are on Water Street', 'Tim Hortons'],
    ['Add Tim Hortons near Water Street', 'Tim Hortons'],
    ['Add Tim Hortons next and avoid Water Street', 'Tim Hortons'],
    ["Add Tim Hortons in St. John's", 'Tim Hortons'],
    ['Add Tim Hortons at Avalon Mall St Johns', 'Tim Hortons'],
    ['Add Tim Hortons, a short drive', 'Tim Hortons'],
    ['Add Tim Hortons on the drive home', 'Tim Hortons'],
    ['Add Tim Hortons on Water Street', 'Tim Hortons on Water Street'],
  ])('is not seen where there is none, or it is recorded: %s', async (text, name) => {
    const { reading, calls } = await read(text, tims(name));
    expect(calls).toBe(1);
    expect(reading).toMatchObject({ kind: 'add', wish: { name } });
  });
});
