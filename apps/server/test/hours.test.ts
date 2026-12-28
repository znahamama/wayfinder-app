import { describe, expect, it } from 'vitest';
import { normalizePlaces } from '../src/maps/google.js';
import {
  clockMinutes,
  neverOpenDuring,
  nextOpening,
  openDuring,
  openTimesOfDay,
  type OpeningHours,
} from '../src/maps/hours.js';

const ZONE = 'America/St_Johns';
/** Saturday 2026-12-19 in St. John's (UTC-3:30). */
const at = (hour: number, minute = 0) => Date.UTC(2026, 11, 19, hour + 3, minute + 30);
const SATURDAY = 6 * 24 * 60;
const weekly = (...periods: [number, number | null][]): OpeningHours => ({
  kind: 'weekly',
  periods: periods.map(([open, close]) => ({ open, close, truncated: false })),
});
const nineToFive = weekly([SATURDAY + 9 * 60, SATURDAY + 17 * 60]);

/** Through the real normalizer, as Google would send it. */
function fromGoogle(hours: object): OpeningHours | null {
  const place = { id: 'x', displayName: { text: 'x' }, location: { latitude: 1, longitude: 1 } };
  return normalizePlaces({ places: [{ ...place, ...hours }] })[0]?.openingHours ?? null;
}
const today = { year: 2026, month: 12, day: 19 };
const tomorrow = { year: 2026, month: 12, day: 20 };

describe('openDuring', () => {
  it('needs the place open from arrival until departure', () => {
    const visit = (ms: number) => openDuring(nineToFive, ms, 10, ZONE);
    expect(visit(at(8, 59))).toBe('closed_at_arrival');
    expect(visit(at(9))).toBe('open');
    expect(visit(at(16, 50))).toBe('open'); // leaves exactly at closing time
    expect(visit(at(16, 50) + 1_000)).toBe('closes_during_visit');
    expect(visit(at(17))).toBe('closed_at_arrival');
    expect(openDuring(nineToFive, at(17), 0, ZONE)).toBe('closed_at_arrival');
  });

  it('keeps unknown apart from closed', () => {
    expect(openDuring(null, at(12), 10, ZONE)).toBe('unknown');
    expect(openDuring(weekly(), at(12), 10, ZONE)).toBe('closed_at_arrival'); // never opens
    expect(openDuring(weekly([0, null]), at(3), 600, ZONE)).toBe('open'); // always open
  });

  it('follows periods past midnight and the end of the week', () => {
    const late = weekly([SATURDAY + 22 * 60, 2 * 60]); // Saturday 22:00 to Sunday 02:00
    expect(openDuring(late, at(23, 55), 10, ZONE)).toBe('open');
    expect(openDuring(late, at(25, 55), 10, ZONE)).toBe('closes_during_visit');
    expect(openDuring(late, at(26), 10, ZONE)).toBe('closed_at_arrival');
  });

  it('joins periods that touch', () => {
    const split = weekly([SATURDAY, SATURDAY + 720], [SATURDAY + 720, SATURDAY + 1_000]);
    expect(openDuring(split, at(11, 55), 10, ZONE)).toBe('open');
  });
});

describe('nextOpening', () => {
  const next = (hours: OpeningHours | null, ms: number) => nextOpening(hours, ms, ZONE);
  const dated = (...periods: OpeningHours['periods']): OpeningHours => ({ kind: 'dated', periods });
  const on = (day: number, from: number, to: number, truncated = false) => ({
    open: clockMinutes(2026, 12, day, from, 0),
    close: clockMinutes(2026, 12, day, to, 0),
    truncated,
  });

  it('is the start of the next period, on the clock of the place', () => {
    const hours = dated(on(19, 9, 12), on(21, 10, 17));
    expect(next(hours, at(8))).toEqual({ minutes: clockMinutes(2026, 12, 19, 9, 0), usual: false });
    expect(next(hours, at(11, 55))?.minutes).toBe(clockMinutes(2026, 12, 21, 10, 0));
    expect(next(hours, at(13))?.minutes).toBe(clockMinutes(2026, 12, 21, 10, 0));
  });

  it('marks the usual week, which knows no holidays', () => {
    expect(next(nineToFive, at(18))).toEqual({
      minutes: clockMinutes(2026, 12, 26, 9, 0),
      usual: true,
    });
  });

  it('is null when Google does not say', () => {
    expect(next(null, at(12))).toBeNull();
    expect(next(dated(), at(12))).toBeNull();
    expect(next(weekly([0, null]), at(12))).toBeNull(); // always open
    expect(next(dated(on(19, 9, 12)), at(13))).toBeNull(); // nothing after that
    // Cut off by Google: it may open again before the next period that is known.
    expect(next(dated(on(19, 9, 12, true), on(21, 10, 17)), at(13))).toBeNull();
  });
});

describe('openTimesOfDay', () => {
  const HOUR = 60;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const times = (hours: OpeningHours | null, hour: number, minute = 0, length = 10) =>
    openTimesOfDay(hours, at(hour, minute), length, ZONE);
  /** Usual hours, in minutes since Saturday 00:00. */
  const usual = (...periods: [number, number][]) =>
    weekly(
      ...periods.map(([open, close]): [number, number] => [
        (SATURDAY + open) % WEEK,
        (SATURDAY + close) % WEEK,
      ]),
    );
  const dated = (...periods: [number, number, 'cut'?][]): OpeningHours => ({
    kind: 'dated',
    periods: periods.map(([open, close, cut]) => ({
      open: clockMinutes(2026, 12, 19, 0, 0) + open,
      close: clockMinutes(2026, 12, 19, 0, 0) + close,
      truncated: cut === 'cut',
    })),
  });

  it('gives the time of the day, before, in and after it', () => {
    for (const hour of [8, 12, 20]) {
      expect(times(nineToFive, hour)).toEqual([{ opens: '09:00', closes: '17:00' }]);
    }
  });

  it('gives every time of a day with several, in order', () => {
    const lunch = usual([13 * HOUR, 17 * HOUR], [9 * HOUR, 12 * HOUR + 30]);
    const both = [
      { opens: '09:00', closes: '12:30' },
      { opens: '13:00', closes: '17:00' },
    ];
    expect(times(lunch, 10)).toEqual(both);
    expect(times(lunch, 12, 45)).toEqual(both); // closed between them
  });

  it('is empty on a day without any', () => {
    expect(times(nineToFive, 24 + 12)).toEqual([]);
    expect(times(weekly(), 12)).toEqual([]); // never opens
  });

  it('is one time without ends when the place is open all day', () => {
    expect(times(weekly([0, null]), 12)).toEqual([{}]);
    expect(times(usual([0, DAY]), 12)).toEqual([{}]);
    // Open from Friday to Monday, without a break.
    expect(times(usual([6 * DAY + 9 * HOUR, 2 * DAY + 17 * HOUR]), 12)).toEqual([{}]);
    // As Google cuts it off at the end of the coming days.
    expect(times(dated([0, 2 * DAY, 'cut']), 12)).toEqual([{}]);
  });

  it('follows a night over midnight, on the evening and on the next day', () => {
    const night = usual([17 * HOUR, DAY + 2 * HOUR]);
    expect(times(night, 23, 30)).toEqual([{ opens: '17:00', closes: '02:00' }]);
    expect(times(night, 24, 30)).toEqual([{ closes: '02:00' }]);
    expect(times(night, 24 + 3)).toEqual([{ closes: '02:00' }]); // was open on Sunday, until 2:00
    // Until midnight is not over it.
    expect(times(usual([17 * HOUR, DAY]), 18)).toEqual([{ opens: '17:00', closes: '00:00' }]);
  });

  it('leaves the night before out once it is over, when the day has its own times', () => {
    const nights = usual([17 * HOUR, DAY + 2 * HOUR], [DAY + 17 * HOUR, 2 * DAY + 2 * HOUR]);
    const own = { opens: '17:00', closes: '02:00' };
    expect(times(nights, 24 + 1)).toEqual([{ closes: '02:00' }, own]);
    expect(times(nights, 24 + 15)).toEqual([own]);
  });

  it('is for the day of the arrival, on the clock of the trip', () => {
    const hours = usual([9 * HOUR, 17 * HOUR], [DAY + 11 * HOUR, DAY + 15 * HOUR]);
    expect(times(hours, 23, 59, 0)).toEqual([{ opens: '09:00', closes: '17:00' }]);
    expect(times(hours, 24)).toEqual([{ opens: '11:00', closes: '15:00' }]);
    // The same moment is still Saturday evening in St. John's and Sunday morning in Tokyo.
    expect(openTimesOfDay(hours, at(20), 10, 'Asia/Tokyo')).toEqual([
      { opens: '11:00', closes: '15:00' },
    ]);
  });

  it('takes the special hours of the date, and the usual ones without them', () => {
    const point = (hour: number) => ({ date: today, day: 6, hour });
    const regularOpeningHours = {
      periods: [{ open: { day: 6, hour: 9 }, close: { day: 6, hour: 17 } }],
    };
    const currentOpeningHours = { periods: [{ open: point(10), close: point(14) }] };
    const special = fromGoogle({ regularOpeningHours, currentOpeningHours });
    expect(times(special, 12)).toEqual([{ opens: '10:00', closes: '14:00' }]);
    expect(times(fromGoogle({ regularOpeningHours }), 12)).toEqual([
      { opens: '09:00', closes: '17:00' },
    ]);
    // Closed for the holiday: the next day has times, today has none.
    expect(times(dated([DAY + 9 * HOUR, DAY + 17 * HOUR]), 12)).toEqual([]);
  });

  it('is null when nothing is known, and after the dates that Google gives', () => {
    expect(times(null, 12)).toBeNull();
    expect(times(dated([9 * HOUR, 17 * HOUR]), 24 + 12)).toBeNull();
  });

  it('never names a closing time that Google cut off', () => {
    // Cut at the end of the day: it may go on after midnight.
    expect(times(dated([17 * HOUR, DAY, 'cut']), 18)).toEqual([{ opens: '17:00' }]);
    // Cut in the middle of it: the rest of the day is not known.
    const cut = dated([9 * HOUR, 12 * HOUR, 'cut'], [15 * HOUR, 17 * HOUR]);
    expect(times(cut, 10)).toBeNull();
    expect(times(cut, 16)).toBeNull();
  });

  it('names no closing time that is a day or more after the opening', () => {
    expect(times(usual([5 * HOUR, 2 * DAY + 23 * HOUR]), 12)).toEqual([{ opens: '05:00' }]);
  });

  it('when the clocks change: null for a visit with the change in it, else the times', () => {
    // 2026-11-01, 02:00 is 01:00 again: 04:30 UTC. 2026-03-08, 02:00 is 03:00: 05:30 UTC.
    const hours = weekly([0, 17 * HOUR]);
    const autumn = (hour: number, minute: number) => Date.UTC(2026, 10, 1, hour, minute);
    const spring = (hour: number, minute: number) => Date.UTC(2026, 2, 8, hour, minute);
    const day = (ms: number) => openTimesOfDay(hours, ms, 10, ZONE);
    expect(day(autumn(4, 25))).toBeNull();
    expect(day(spring(5, 25))).toBeNull();
    for (const ms of [autumn(4, 0), autumn(4, 40), autumn(16, 0), spring(5, 0), spring(16, 0)]) {
      expect(day(ms)).toEqual([{ closes: '17:00' }]);
    }
  });

  it('never says something else than the status of the visit', () => {
    const night = usual([17 * HOUR, DAY + 2 * HOUR]);
    const split = dated([9 * HOUR, 12 * HOUR], [15 * HOUR, DAY + HOUR]);
    const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
    for (const hours of [nineToFive, night, split, weekly(), weekly([0, null])]) {
      for (let minute = 0; minute < 2 * DAY; minute += 15) {
        const status = openDuring(hours, at(0, minute), 0, ZONE);
        const shown = openTimesOfDay(hours, at(0, minute), 0, ZONE);
        expect(shown === null, `${minute}`).toBe(status === 'unknown');
        if (!shown) continue;
        const now = minute % DAY;
        const open = shown.some(({ opens, closes }) => {
          const from = opens ? minutes(opens) : 0;
          const to = closes ? minutes(closes) : DAY;
          return from <= now && (now < to || (opens !== undefined && to <= from));
        });
        expect(open, `${minute}`).toBe(status === 'open');
      }
    }
  });
});

describe('opening hours from Google', () => {
  const regular = {
    regularOpeningHours: {
      periods: [{ open: { day: 6, hour: 9 }, close: { day: 6, hour: 17, minute: 0 } }],
    },
  };

  it('prefers the hours of the coming days, which include special ones', () => {
    const special = {
      currentOpeningHours: {
        periods: [
          { open: { date: today, day: 6, hour: 9 }, close: { date: today, day: 6, hour: 12 } },
        ],
      },
    };
    const hours = fromGoogle({ ...regular, ...special });
    expect(openDuring(hours, at(11), 10, ZONE)).toBe('open');
    expect(openDuring(hours, at(14), 10, ZONE)).toBe('closed_at_arrival');
  });

  it('falls back to the usual week, then to unknown', () => {
    const hours = fromGoogle({ ...regular, currentOpeningHours: { openNow: true } });
    expect(hours).toEqual(nineToFive);
    expect(fromGoogle({ currentOpeningHours: { openNow: true } })).toBeNull();
    expect(fromGoogle({})).toBeNull();
  });

  it('reads omitted zeros, an always open place and a place that never opens', () => {
    const always = fromGoogle({ regularOpeningHours: { periods: [{ open: {} }] } });
    expect(openDuring(always, at(4), 60, ZONE)).toBe('open');
    const never = fromGoogle({ currentOpeningHours: { periods: [] } });
    expect(openDuring(never, at(12), 10, ZONE)).toBe('closed_at_arrival');
  });

  it('does not claim that a place closes where Google cut the period off', () => {
    const open = { date: today, day: 6, hour: 0, truncated: true };
    const close = { date: tomorrow, day: 0, hour: 23, minute: 59, truncated: true };
    const hours = fromGoogle({ currentOpeningHours: { periods: [{ open, close }] } });
    expect(openDuring(hours, at(24 + 23, 30), 10, ZONE)).toBe('open');
    expect(openDuring(hours, at(24 + 23, 55), 10, ZONE)).toBe('unknown');
  });
});

describe('[F13] hours that do not cover the visit', () => {
  const DAY = 24 * 60;
  const SATURDAY_DATE = clockMinutes(2026, 12, 19, 0, 0);
  /** Minutes from Saturday 00:00; a third value marks a close that the provider cut off. */
  const dated = (...periods: [number, number, 'cut'?][]): OpeningHours => ({
    kind: 'dated',
    periods: periods.map(([open, close, cut]) => ({
      open: SATURDAY_DATE + open,
      close: SATURDAY_DATE + close,
      truncated: cut === 'cut',
    })),
  });
  const visit = (hours: OpeningHours | null, hour: number, minute = 0, length = 10) =>
    openDuring(hours, at(hour, minute), length, ZONE);

  it('is unknown from a cut-off close until the next period starts', () => {
    const hours = dated([9 * 60, 12 * 60, 'cut'], [15 * 60, 17 * 60]);
    expect(visit(hours, 11, 50)).toBe('open'); // ends exactly at the boundary
    expect(visit(hours, 11, 55)).toBe('unknown');
    expect(visit(hours, 12)).toBe('unknown');
    expect(visit(hours, 12, 1)).toBe('unknown');
    expect(visit(hours, 15)).toBe('open');
    expect(visit(hours, 17)).toBe('closed_at_arrival'); // a real closing time
    expect(visit(hours, 8)).toBe('closed_at_arrival');
  });

  it('is unknown after the last date that Google gives', () => {
    const open = { date: today, day: 6, hour: 0, truncated: true };
    const close = { date: tomorrow, day: 0, hour: 23, minute: 59, truncated: true };
    const always = fromGoogle({ currentOpeningHours: { periods: [{ open, close }] } });
    expect(visit(always, 12, 0, 600)).toBe('open');
    expect(visit(always, 24 + 23, 49)).toBe('open');
    expect(visit(always, 48)).toBe('unknown');
    expect(visit(always, 48 + 12)).toBe('unknown');
  });

  it('is unknown on a day after the last one given, and closed until that day ends', () => {
    const hours = dated([9 * 60, 17 * 60]);
    expect(visit(hours, 23, 59)).toBe('closed_at_arrival');
    expect(visit(hours, 24)).toBe('unknown');
    expect(visit(hours, 24 + 12)).toBe('unknown');
    expect(visit(dated([9 * 60, DAY]), 24)).toBe('unknown'); // closes at midnight
  });

  it('never calls a visit open that runs past a real closing time', () => {
    const hours = dated([9 * 60, 17 * 60]);
    expect(visit(hours, 16, 50)).toBe('open'); // leaves exactly at closing time
    expect(visit(hours, 16, 51)).toBe('closes_during_visit');
  });

  it('takes a day without periods inside the range for a closed day', () => {
    const closedSunday = dated([9 * 60, 17 * 60], [2 * DAY + 9 * 60, 2 * DAY + 17 * 60]);
    expect(visit(closedSunday, 24 + 12)).toBe('closed_at_arrival');
    const closedToday = dated([DAY + 9 * 60, DAY + 17 * 60]);
    expect(visit(closedToday, 12)).toBe('closed_at_arrival');
    expect(visit(nineToFive, 24 + 12)).toBe('closed_at_arrival'); // the usual week, Sunday closed
  });

  it('follows a dated period across midnight', () => {
    const late = dated([22 * 60, DAY + 2 * 60]);
    expect(visit(late, 23, 55)).toBe('open');
    expect(visit(late, 25, 50)).toBe('open');
    expect(visit(late, 25, 55)).toBe('closes_during_visit');
    expect(visit(late, 26)).toBe('closed_at_arrival');
    expect(visit(late, 48)).toBe('unknown');
  });

  it('keeps a place that is always open in the usual week open on any day', () => {
    const always = weekly([0, null]);
    expect(visit(always, 24 * 10, 0, 600)).toBe('open');
  });
});

describe('[CP4 F14] when the clocks change', () => {
  const SUNDAY = (hour: number, minute = 0) => hour * 60 + minute;
  // 2026-11-01, 02:00 is 01:00 again: 04:30 UTC. 2026-03-08, 02:00 is 03:00: 05:30 UTC.
  const autumn = (hour: number, minute: number, ms = 0) => Date.UTC(2026, 10, 1, hour, minute) + ms;
  const spring = (hour: number, minute: number, ms = 0) => Date.UTC(2026, 2, 8, hour, minute) + ms;
  const visit = (hours: OpeningHours, ms: number, length = 10) =>
    openDuring(hours, ms, length, ZONE);

  it('back: a place that opens in the repeated hour is not called closed all along', () => {
    const hours = weekly([SUNDAY(1, 5), SUNDAY(1, 30)]);
    expect(visit(hours, autumn(4, 40))).toBe('open');
    // From 01:50 to 02:10 on the clock, with the hour from 01:00 to 02:00 in between again.
    expect(neverOpenDuring(hours, autumn(4, 20), autumn(5, 40), 10, ZONE)).toBe(false);
  });

  it('forward: a visit over the skipped hour is unknown, not open', () => {
    const hours = weekly([SUNDAY(1), SUNDAY(3)]);
    expect(visit(hours, spring(5, 31))).toBe('closed_at_arrival');
    expect(visit(hours, spring(5, 25))).toBe('unknown');
  });

  it.each([
    ['back', autumn, 4],
    ['forward', spring, 5],
  ] as const)('%s: only a visit with the change in it is unknown', (_, at, hour) => {
    const always = weekly([0, null]);
    expect(visit(always, at(hour, 20))).toBe('open'); // ends at the very moment of the change
    expect(visit(always, at(hour, 20, 1))).toBe('unknown');
    expect(visit(always, at(hour, 29, 59_999))).toBe('unknown');
    expect(visit(always, at(hour, 30))).toBe('open');
    expect(visit(always, at(hour, 25), 0)).toBe('open');
  });

  it.each([
    ['back', autumn, 4],
    ['forward', spring, 5],
  ] as const)('%s: nothing is ruled out when the window has the change in it', (_, at, hour) => {
    const never = weekly();
    const ruledOut = (from: number, to: number) => neverOpenDuring(never, from, to, 10, ZONE);
    expect(ruledOut(at(hour - 2, 0), at(hour, 20))).toBe(true);
    expect(ruledOut(at(hour - 2, 0), at(hour, 25))).toBe(false); // the last visit goes over it
    expect(ruledOut(at(hour, 0), at(hour + 3, 0))).toBe(false);
    expect(ruledOut(at(hour, 30), at(hour + 3, 0))).toBe(true);
  });
});
