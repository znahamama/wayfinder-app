// [UX-04, UX-05] The margin of a deadline, one wording for the plan and the trip, and the lines
// that stand for the requirement chips.
import { expect, it } from 'vitest';
import type { DeadlineStatus } from '@wayfinder/shared';
import { automaticChecksPassed, deadlineMargin, requirementsMet } from '../../src/lib/copy';
import { deadlineText } from '../../src/navigationBanners';
import { tripViewArrived } from '../fixtures/increment2';

it.each<[DeadlineStatus, number | null, string | null]>([
  ['on_time', 16, '16 min to spare'],
  ['at_risk', 0, '0 min to spare'],
  ['late', -4, '4 min over'],
  ['on_time', 59, '59 min to spare'],
  ['on_time', 60, '1 h 0 min to spare'],
  ['on_time', 75, '1 h 15 min to spare'],
  ['late', -130, '2 h 10 min over'],
  ['unresolvable_time', null, null],
  ['deadline_passed', -20, null],
])('%s with %s minutes: %s', (status, marginMinutes, wording) => {
  expect(deadlineMargin({ status, marginMinutes })).toBe(wording);
  const deadline = { display: '4:30 PM NT today', status, marginMinutes, worseAfterReroute: false };
  const trip = deadlineText({ ...tripViewArrived(), deadline });
  expect(trip?.endsWith(wording ? `4:30 PM NT today, ${wording}` : '4:30 PM NT today')).toBe(true);
});

it('counts in the singular and the plural, and claims only what was checked', () => {
  expect(requirementsMet(1)).toBe('Your requirement is met');
  expect(requirementsMet(3)).toBe('Your 3 requirements are met');
  expect(automaticChecksPassed(1)).toBe('1 automatic check passed');
  expect(automaticChecksPassed(2)).toBe('2 automatic checks passed');
});
