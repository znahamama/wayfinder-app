// [F11] One zone for every time shown, whatever the zone of the machine or browser.
import { afterEach, describe, expect, it } from 'vitest';
import { formatArrival, formatClock, zoneLabel } from '@wayfinder/shared';

const original = process.env.TZ;
afterEach(() => {
  if (original === undefined) delete process.env.TZ;
  else process.env.TZ = original;
});

describe('formatClock', () => {
  it.each([
    ['UTC', 0],
    ['Asia/Tokyo', -540],
    ['America/St_Johns', 210],
    ['Pacific/Auckland', -780],
  ])('shows Newfoundland time on a machine in %s', (zone, offset) => {
    process.env.TZ = zone;
    const instant = '2026-12-19T19:41:00.000Z';
    expect(new Date(instant).getTimezoneOffset()).toBe(offset); // the zone really changed
    expect(formatClock(instant, 'America/St_Johns')).toBe('4:11 PM NT');
    expect(formatClock(Date.parse('2026-07-01T02:35:00Z'), 'America/St_Johns')).toBe('12:05 AM NT');
  });

  it('labels other zones too', () => {
    expect(zoneLabel('America/Toronto')).not.toBe('');
  });
});

describe('formatArrival', () => {
  const show = (arrival: string, departure: string) =>
    formatArrival(arrival, departure, 'America/St_Johns');

  it.each([
    ['the same day', '2026-12-19T19:41:00Z', '2026-12-19T19:27:00Z', '4:11 PM NT'],
    // 11:50 PM on Saturday to 12:10 AM on Sunday, both on one UTC date.
    ['after midnight', '2026-12-20T03:40:00Z', '2026-12-20T03:20:00Z', 'Sun 12:10 AM NT'],
    [
      'before midnight, over a UTC date',
      '2026-12-20T00:10:00Z',
      '2026-12-19T23:50:00Z',
      '8:40 PM NT',
    ],
    ['two days later', '2026-12-23T10:07:00Z', '2026-12-21T22:52:00Z', 'Wed 6:37 AM NT'],
    // 8 March 2026: 2:00 AM becomes 3:00 AM.
    [
      'into the night the clocks go forward',
      '2026-03-08T04:30:00Z',
      '2026-03-08T03:20:00Z',
      'Sun 1:00 AM NT',
    ],
    ['over the skipped hour', '2026-03-08T05:45:00Z', '2026-03-08T04:30:00Z', '3:15 AM NT'],
    // 1 November 2026: 2:00 AM becomes 1:00 AM.
    [
      'into the night the clocks go back',
      '2026-11-01T03:00:00Z',
      '2026-11-01T02:20:00Z',
      'Sun 12:30 AM NT',
    ],
    ['over the repeated hour', '2026-11-01T05:00:00Z', '2026-11-01T04:00:00Z', '1:30 AM NT'],
  ])('%s', (_, arrival, departure, shown) => {
    expect(show(arrival, departure)).toBe(shown);
  });
});
