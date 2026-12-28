// What makes a plan special in the list. Only what the numbers show.
import { describe, expect, it } from 'vitest';
import type { PlanVariant } from '@wayfinder/shared';
import { planTag } from '../../src/lib/planTags';
import { fuelCafePlan } from '../fixtures/increment2';

type Status = NonNullable<PlanVariant['deadline']>['status'];
/** Minutes of driving, kilometres, how many places with the destination, and the deadline. */
function plan(minutes: number, km: number, places = 2, status?: Status): PlanVariant {
  const base = fuelCafePlan();
  return {
    ...base,
    stops: base.stops.slice(3 - places),
    route: { ...base.route, distanceMeters: km * 1000 },
    timing: { ...base.timing, drivingSeconds: minutes * 60, stopMinutes: 7 },
    ...(status && {
      deadline: { localTime: '16:00', display: '4:00 PM NT today', status, marginMinutes: 1 },
    }),
  };
}
const tags = (...plans: PlanVariant[]) => plans.map((_, i) => planTag(plans, i)?.text ?? null);

describe('the tag of a plan', () => {
  it('is "Best" for the first one, whatever else it is', () => {
    expect(tags(plan(9, 4), plan(12, 8))).toEqual(['Best', '8.0 km']);
  });

  it('is "Shortest" only for the one with fewer km than every other', () => {
    expect(tags(plan(9, 5), plan(12, 4), plan(14, 4.5))).toEqual(['Best', 'Shortest', '4.5 km']);
    // A tie of two, and a tie as it is shown.
    expect(tags(plan(9, 5), plan(12, 4), plan(14, 4))).toEqual(['Best', '4.0 km', '4.0 km']);
    expect(tags(plan(9, 4.01), plan(10, 4))).toEqual(['Best', '4.0 km']);
  });

  it('is "Fewer stops" before the distance', () => {
    expect(tags(plan(9, 4, 3), plan(12, 5, 2))).toEqual(['Best', 'Fewer stops']);
  });

  it('is the distance for a tie in minutes too', () => {
    expect(tags(plan(9, 4), plan(9, 5))).toEqual(['Best', '5.0 km']);
  });

  it('is the minutes for a plan without a stop, which shows its distance already', () => {
    expect(tags(plan(9, 4), plan(74, 80, 1))).toEqual(['Best', '1 h 5 min longer']);
    expect(tags(plan(9, 4), plan(7, 5, 1))).toEqual(['Best', '2 min faster']);
    expect(tags(plan(9, 4), plan(9, 5, 1))).toEqual(['Best', null]);
  });

  it.each([
    ['late', 'Late'],
    ['at_risk', 'At risk'],
    ['deadline_passed', 'Deadline passed'],
  ] as const)('says "%s" before anything else, also for the best one', (status, words) => {
    const plans = [plan(9, 5, 2, status), plan(12, 4, 2, status)];
    expect(plans.map((_, i) => planTag(plans, i))).toEqual([
      { text: words, kind: 'risk' },
      { text: words, kind: 'risk' },
    ]);
  });

  it('has no word for a deadline that is met', () => {
    expect(tags(plan(9, 4, 2, 'on_time'), plan(12, 5, 2, 'on_time'))).toEqual(['Best', '5.0 km']);
  });
});
