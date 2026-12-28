import { afterEach, describe, expect, it } from 'vitest';
import { formatDistance, formatDuration, formatTime, formatWait } from '../../src/lib/format';

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe('formatTime', () => {
  it.each(['UTC', 'Asia/Tokyo', 'America/St_Johns'])(
    'shows the plan zone in a browser in %s, across midnight',
    (browser) => {
      process.env.TZ = browser;
      // 02:20 UTC on Dec 20 is 10:50 PM on Dec 19 in St. John's (UTC-3:30).
      expect(formatTime('2026-12-20T02:20:00.000Z', 'America/St_Johns')).toBe('10:50 PM NT');
      expect(formatTime('2026-12-20T03:40:00.000Z', 'America/St_Johns')).toBe('12:10 AM NT');
    },
  );
});

describe('formatWait', () => {
  it.each([
    [1, '1 second'],
    [42, '42 seconds'],
    [45, '45 seconds'],
    [720, '12 minutes'],
    [3540, 'about an hour'],
  ])('%i s reads "%s"', (seconds, words) => {
    expect(formatWait(seconds)).toBe(words);
  });
});

describe('durations and distances', () => {
  it('keeps the existing forms', () => {
    expect(formatDuration(30)).toBe('under 1 min');
    expect(formatDuration(540)).toBe('9 min');
    expect(formatDuration(3900)).toBe('1 h 5 min');
    expect(formatDistance(850)).toBe('850 m');
    expect(formatDistance(2440)).toBe('2.4 km');
  });
});
