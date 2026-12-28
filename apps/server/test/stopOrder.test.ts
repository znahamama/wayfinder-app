// Which stop must come before which, read from explicit words only.
import { describe, expect, it } from 'vitest';
import type { Category } from '@wayfinder/shared';
import { destinationTokens } from '../src/ai/grounding.js';
import { followsOrder, readStopOrder } from '../src/ai/stopOrder.js';
import { readTimes } from '../src/ai/timeExpressions.js';

const ALL: Category[] = ['fuel', 'coffee', 'pharmacy', 'grocery'];
const read = (text: string, destination = 'Mall', categories = ALL) => {
  const reading = readTimes(text);
  return readStopOrder(reading, destinationTokens(destination, reading), categories);
};
const pairs = (text: string, destination?: string) => [
  ...new Set(read(text, destination).precedence.map((pair) => pair.join('>'))),
];

describe('stated orders', () => {
  it.each<[string, string[]]>([
    ['get coffee after gas', ['fuel>coffee']],
    ['get coffee after getting gas', ['fuel>coffee']],
    ['after gas, get coffee', ['fuel>coffee']],
    ['after gas get coffee', ['fuel>coffee']],
    ['get coffee before gas', ['coffee>fuel']],
    ['before coffee, get gas', ['fuel>coffee']],
    ['gas, then coffee', ['fuel>coffee']],
    ['gas and then coffee', ['fuel>coffee']],
    ['gas followed by coffee', ['fuel>coffee']],
    ['first gas, then coffee', ['fuel>coffee']],
    ['first get gas and coffee', ['fuel>coffee']],
    ['coffee, but gas first', ['fuel>coffee']],
    ['get gas and coffee afterwards', ['fuel>coffee']],
    ['get gas and a coffee after', ['fuel>coffee']],
    ['coffee for half an hour then gas', ['coffee>fuel']],
    ['coffee 10 minutes after gas', ['fuel>coffee']],
    ['gas, and after that coffee', ['fuel>coffee']],
    ['gas and coffee before the pharmacy', ['fuel>pharmacy', 'coffee>pharmacy']],
    ['gas, then coffee, then a pharmacy', ['fuel>coffee', 'coffee>pharmacy']],
    ['gas after coffee and the pharmacy', ['coffee>fuel', 'pharmacy>fuel']],
  ])('%j', (text, expected) =>
    expect(pairs(`Take me to the Mall, ${text}`).sort()).toEqual(expected.sort()),
  );

  it.each([
    'get gas and coffee',
    'get gas, coffee and a pharmacy',
    'gas before 5 and coffee',
    'get coffee after work and gas',
    'get gas, then go home',
  ])('none in %j', (text) => expect(pairs(`Take me to the Mall, ${text}`)).toEqual([]));

  it('does not take the destination for a stop', () => {
    expect(pairs('Get gas, then take me to the supermarket', 'supermarket')).toEqual([]);
  });

  it('contradicts itself visibly', () => {
    const { precedence } = read('coffee before gas, gas before coffee');
    expect(followsOrder(['coffee', 'fuel'], precedence)).toBe(false);
    expect(followsOrder(['fuel', 'coffee'], precedence)).toBe(false);
  });
});

describe('the order of mention', () => {
  it('is the order of the first mentions', () => {
    expect(read('coffee after gas, and coffee to go').mentioned).toEqual(['coffee', 'fuel']);
  });
  it('covers only what was recorded', () => {
    expect(read('coffee after gas', 'Mall', ['fuel']).mentioned).toEqual(['fuel']);
  });
});
