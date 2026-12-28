// What a plan is called: its stops, and what tells two plans with the same stops apart.
import { expect, it } from 'vitest';
import { fullName, planNames } from '../../src/lib/planNames';

type Named = Parameters<typeof planNames>[0][number];
/** Stops as "ref:name" or "ref:name:address", with the meters to each. The destination comes last. */
const plan = (stops: string[], meters: number[] = []): Named => ({
  stops: [...stops, 'd:Signal Hill'].map((stop) => {
    const [ref = '', name = '', shortAddress] = stop.split(':');
    return { ref, name, ...(shortAddress !== undefined && { shortAddress }) };
  }),
  route: {
    legs: [...stops, ''].map((_, i) => ({
      distanceMeters: meters[i] ?? 1000,
      durationSeconds: 60,
    })),
  },
});
const told = (...plans: Named[]) => planNames(plans).map(fullName);

it('names the stops in their order, without the destination', () => {
  expect(told(plan(['a:Irving Oil']), plan(['a:Irving Oil', 'c:Costa']))).toEqual([
    'Irving Oil',
    'Irving Oil + Costa',
  ]);
  expect(told(plan([]))).toEqual(['Without a stop']);
});

it('says the street of the stop, where two have the same name', () => {
  const kenmount = plan(["a:Irving Oil:52 Kenmount Rd, St. John's"], [1400]);
  const topsail = plan(['b:Irving Oil:656 Topsail Rd'], [2600]);
  expect(told(kenmount, topsail, plan(['c:Costa:1 Water St']))).toEqual([
    'Irving Oil, 52 Kenmount Rd',
    'Irving Oil, 656 Topsail Rd',
    'Costa',
  ]);
  // The first stop is the same one: the street of the second.
  expect(
    told(
      plan(['a:Irving Oil:52 Kenmount Rd', 'b:Costa:1 Water St']),
      plan(['a:Irving Oil:52 Kenmount Rd', 'c:Costa:9 Duckworth St']),
    ),
  ).toEqual(['Irving Oil + Costa, 1 Water St', 'Irving Oil + Costa, 9 Duckworth St']);
});

it('says the way where the street is the same, or is not known', () => {
  const street = '52 Kenmount Rd';
  expect(
    told(plan([`a:Irving Oil:${street}`], [1400]), plan([`b:Irving Oil:${street}`], [2600])),
  ).toEqual(['Irving Oil, 1.4 km away', 'Irving Oil, 2.6 km away']);
  // One is enough to tell two apart. An address of nothing but a comma is none.
  expect(
    told(plan([`a:Irving Oil:${street}`], [1400]), plan(["b:Irving Oil:, St. John's"], [2600])),
  ).toEqual(['Irving Oil, 52 Kenmount Rd', 'Irving Oil, 2.6 km away']);
});

it('says how far along the way the stop is, where two have the same name', () => {
  expect(told(plan(['a:Irving Oil'], [1400]), plan(['b:Irving Oil'], [2600]))).toEqual([
    'Irving Oil, 1.4 km away',
    'Irving Oil, 2.6 km away',
  ]);
  // The first stop is the same one: the second tells them apart, over both drives.
  expect(
    told(plan(['a:Irving Oil', 'b:Costa'], [1000, 500]), plan(['a:Irving Oil', 'c:Costa'])),
  ).toEqual(['Irving Oil + Costa, 1.5 km away', 'Irving Oil + Costa, 2.0 km away']);
});

it('falls back to the place in the list: the same stop, or the same way as shown', () => {
  const same = plan(['a:Irving Oil'], [1400]);
  expect(told(same, plan(['c:Costa']), same)).toEqual([
    'Irving Oil, plan 1',
    'Costa',
    'Irving Oil, plan 3',
  ]);
  expect(told(same, plan(['b:Irving Oil'], [1410]))).toEqual([
    'Irving Oil, plan 1',
    'Irving Oil, plan 2',
  ]);
});
