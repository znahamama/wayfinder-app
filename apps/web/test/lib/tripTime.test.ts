// The minutes of a trip: the parts always add up to the whole, however the driving is rounded.
import { expect, it } from 'vitest';
import { tripParts } from '../../src/lib/copy';
import { formatShortArrival, formatVisit } from '../../src/lib/format';
import { minutesText, tripMinutes, tripTime } from '../../src/lib/tripTime';

it.each([
  ['without a stop', 540, 0, '9 min'],
  ['with a stop', 540, 7, '16 min'],
  ['over an hour', 3480, 7, '1 h 5 min'],
  ['a full hour', 3180, 7, '1 h 0 min'],
])('%s', (_, drivingSeconds, stopMinutes, shown) => {
  expect(tripTime({ drivingSeconds, stopMinutes })).toBe(shown);
});

it('rounds once, so that the parts and the whole agree at every second', () => {
  for (let drivingSeconds = 60; drivingSeconds < 7200; drivingSeconds += 1) {
    const driving = Math.round(drivingSeconds / 60);
    expect(tripMinutes({ drivingSeconds, stopMinutes: 7 })).toBe(driving + 7);
  }
  expect(tripTime({ drivingSeconds: 569, stopMinutes: 7 })).toBe('16 min');
  expect(tripTime({ drivingSeconds: 570, stopMinutes: 7 })).toBe('17 min');
  expect(tripParts(minutesText(10), minutesText(7), 1)).toBe('10 min driving + 7 min at the stop');
});

it('names the parts only with a stop, and one or more of them', () => {
  expect(tripParts('9 min', 'under 1 min', 0)).toBeNull();
  expect(tripParts('9 min', '17 min', 2)).toBe('9 min driving + 17 min at the stops');
});

it('writes a visit and an arrival short, with the day where it is another one', () => {
  const zone = 'America/St_Johns';
  const at = (time: string) => `2026-12-${time}:00.000Z`;
  const depart = at('27T07:49');
  expect(formatVisit(at('27T07:53'), at('27T08:00'), depart, zone)).toBe('4:23 to 4:30');
  expect(formatVisit(at('27T15:25'), at('27T15:35'), depart, zone)).toBe('11:55 AM to 12:05 PM');
  expect(formatVisit(at('27T07:53'), undefined, depart, zone)).toBe('4:23 AM');
  expect(formatShortArrival(at('27T08:05'), depart, zone)).toBe('4:35 AM');
  expect(formatShortArrival(at('28T08:05'), depart, zone)).toBe('Mon 4:35 AM');
});
