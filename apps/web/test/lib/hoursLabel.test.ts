// The label about the hours of a place. The status of the visit decides it, the times only add to it.
import { describe, expect, it } from 'vitest';
import type { OpenTime, PlanStop } from '@wayfinder/shared';
import {
  DESTINATION_CLOSES_SOON_MINUTES,
  STOP_CLOSES_SOON_MINUTES,
  hoursLabel,
} from '../../src/lib/hoursLabel';

const ZONE = 'America/St_Johns';
/** Saturday 2026-12-19, on the clock of St. John's (UTC-3:30). From 24 on it is Sunday. */
const at = (hour: number, minute = 0, second = 0) =>
  Date.UTC(2026, 11, 19, hour + 3, minute + 30, second);
const iso = (ms: number) => new Date(ms).toISOString();

/** A stop of 10 minutes, or the destination. */
function place(hours: PlanStop['hours'], openTimes: OpenTime[] | undefined, arrival = at(12)) {
  const stop = hours === 'open_for_visit' && {
    category: 'coffee' as const,
    leaveIso: iso(arrival + 10 * 60_000),
  };
  return { ref: 'a', name: 'A', arrivalIso: iso(arrival), hours, openTimes, ...stop };
}
/** The label, with plain spaces. */
function say(stop: PlanStop, depart = at(0), zone = ZONE) {
  const label = hoursLabel(stop, iso(depart), zone);
  const plain = (text: string | null) => text?.replaceAll('\u00a0', ' ') ?? null;
  return {
    ...label,
    detail: plain(label.detail),
    times: label.day ? plain(label.day.times) : 'no times',
  };
}
const day = { opens: '08:30', closes: '20:00' };
const night = { opens: '17:00', closes: '02:00' };

describe('open', () => {
  it('says until when, for a stop and for the destination', () => {
    expect(say(place('open_for_visit', [day]))).toMatchObject({
      tone: 'open',
      words: 'Open',
      detail: 'until 8:00 PM',
      spoken: 'Open for your whole visit, until 8:00 PM',
      times: 'Today 8:30 AM to 8:00 PM',
    });
    expect(say(place('open_at_arrival', [day])).spoken).toBe('Open when you arrive, until 8:00 PM');
  });

  it('takes the time in which the visit is, and has all of them for the open card', () => {
    const times = [
      { opens: '07:00', closes: '09:00' },
      { opens: '11:00', closes: '14:00' },
      { opens: '17:00', closes: '00:00' },
    ];
    expect(say(place('open_for_visit', times))).toMatchObject({
      detail: 'until 2:00 PM',
      times: 'Today 7:00 AM to 9:00 AM, 11:00 AM to 2:00 PM and 5:00 PM to 12:00 AM',
    });
    expect(say(place('open_for_visit', times, at(18))).detail).toBe('until 12:00 AM');
  });

  it('24 hours: the open card has nothing to add but whose hours they are', () => {
    expect(say(place('open_for_visit', [{}]))).toMatchObject({
      tone: 'open',
      words: 'Open',
      detail: '24 hours',
      spoken: 'Open for your whole visit, 24 hours',
      day: { times: null },
    });
  });

  it('past midnight, in the evening and in the night', () => {
    const evening = say(place('open_for_visit', [night], at(18)));
    expect(evening).toMatchObject({ detail: 'until 2:00 AM', times: 'Today 5:00 PM to 2:00 AM' });
    // The night began on the day before, and the label says all that is known of this day.
    const later = say(place('open_at_arrival', [{ closes: '02:00' }], at(0, 30)));
    expect(later).toMatchObject({ tone: 'open', detail: 'until 2:00 AM', times: null });
    const both = say(place('open_at_arrival', [{ closes: '02:00' }, night], at(0, 30)));
    expect(both.times).toBe('Today until 2:00 AM and 5:00 PM to 2:00 AM');
  });
});

describe('closes soon', () => {
  const closing = { opens: '09:00', closes: '20:00' };
  const stopLeaving = (ms: number) => place('open_for_visit', [closing], ms - 10 * 60_000);
  const arriving = (ms: number) => place('open_at_arrival', [closing], ms);

  it('has the two limits', () => {
    expect(STOP_CLOSES_SOON_MINUTES).toBe(15);
    expect(DESTINATION_CLOSES_SOON_MINUTES).toBe(60);
  });

  it.each([
    ['just below', at(19, 46), 'soon', '8:00 PM, 14 min after you leave'],
    ['exactly at', at(19, 45), 'soon', '8:00 PM, 15 min after you leave'],
    ['just above', at(19, 44, 59), 'open', 'until 8:00 PM'],
    ['above', at(19, 44), 'open', 'until 8:00 PM'],
    ['as it closes', at(20), 'soon', '8:00 PM, when you leave'],
  ])('a stop, %s its limit', (_, leave, tone, detail) => {
    expect(say(stopLeaving(leave))).toMatchObject({ tone, detail });
  });

  it.each([
    ['just below', at(19, 1), 'soon', '8:00 PM, 59 min after you arrive'],
    ['exactly at', at(19), 'soon', '8:00 PM, 60 min after you arrive'],
    ['just above', at(18, 59, 59), 'open', 'until 8:00 PM'],
    ['above', at(18, 59), 'open', 'until 8:00 PM'],
  ])('the destination, %s its limit', (_, arrival, tone, detail) => {
    expect(say(arriving(arrival))).toMatchObject({ tone, detail });
  });

  it('is said in words too, and the open card has the whole day', () => {
    expect(say(arriving(at(19, 40)))).toMatchObject({
      words: 'Closes soon',
      spoken: 'Open when you arrive, closes soon, 8:00 PM, 20 min after you arrive',
      times: 'Today 9:00 AM to 8:00 PM',
    });
  });

  it('counts over midnight', () => {
    expect(say(place('open_at_arrival', [night], at(23, 30))).detail).toBe('until 2:00 AM');
    const late = { opens: '17:00', closes: '00:20' };
    expect(say(place('open_at_arrival', [late], at(23, 50)))).toMatchObject({
      tone: 'soon',
      detail: '12:20 AM, 30 min after you arrive',
    });
    expect(say(place('open_for_visit', [late], at(23, 55)))).toMatchObject({
      tone: 'soon',
      detail: '12:20 AM, 15 min after you leave',
    });
  });

  it('counts the minutes that pass when the clocks change before it closes', () => {
    // 2026-03-08, 02:00 is 03:00: at 05:30 UTC. 2026-11-01, 02:00 is 01:00 again: at 04:30 UTC.
    const closes = [{ closes: '03:30' }];
    const spring = place('open_at_arrival', closes, Date.UTC(2026, 2, 8, 5, 20));
    expect(say(spring, Date.UTC(2026, 2, 8, 5))).toMatchObject({
      tone: 'soon',
      detail: '3:30 AM, 40 min after you arrive',
    });
    const autumn = place('open_at_arrival', [{ closes: '02:30' }], Date.UTC(2026, 10, 1, 4, 20));
    expect(say(autumn, Date.UTC(2026, 10, 1, 4))).toMatchObject({
      tone: 'open',
      detail: 'until 2:30 AM',
    });
  });
});

describe('closed', () => {
  const closed = (openTimes: OpenTime[] | undefined, arrival = at(6), depart = at(0)) =>
    say(place('closed_at_arrival', openTimes, arrival), depart);

  it('says when it opens later that day, else "today"', () => {
    expect(closed([{ opens: '10:00', closes: '17:00' }])).toMatchObject({
      tone: 'closed',
      words: 'Closed',
      detail: 'opens 10:00 AM',
      spoken: 'Closed when you arrive, opens 10:00 AM',
      times: 'Today 10:00 AM to 5:00 PM',
    });
    // Between two times it is the next one.
    const lunch = [
      { opens: '09:00', closes: '12:00' },
      { opens: '13:30', closes: '17:00' },
    ];
    expect(closed(lunch, at(12, 30)).detail).toBe('opens 1:30 PM');
    expect(closed(lunch, at(18)).detail).toBe('today');
    expect(closed([])).toMatchObject({ detail: 'today', times: null });
  });

  it('names the day when the arrival is on another one', () => {
    const sunday = (openTimes: OpenTime[]) => closed(openTimes, at(24, 30), at(23));
    expect(sunday([]).detail).toBe('on Sunday');
    expect(sunday([day])).toMatchObject({
      detail: 'opens Sunday 8:30 AM',
      times: 'Sunday 8:30 AM to 8:00 PM',
    });
  });
});

it('not known: says so, whatever times came with it', () => {
  for (const openTimes of [undefined, [], [{}], [day]]) {
    expect(say({ ...place('not_verified', openTimes), category: 'fuel' })).toMatchObject({
      tone: 'unknown',
      words: 'Hours not known',
      detail: null,
      spoken: 'Hours not known',
      day: null,
    });
  }
});

describe('the status of the server stands alone', () => {
  const open = { tone: 'open', words: 'Open when you are there', detail: null };

  it.each<[string, OpenTime[] | undefined]>([
    ['no times came', undefined],
    ['they say closed all day', []],
    ['they begin after the arrival', [{ opens: '12:05', closes: '20:00' }]],
    ['they end during the visit', [{ opens: '09:00', closes: '12:05' }]],
  ])('when it is open and %s', (_, openTimes) => {
    expect(say(place('open_for_visit', openTimes))).toMatchObject({ ...open, day: null });
  });

  it.each<[string, OpenTime[] | undefined]>([
    ['no times came', undefined],
    ['they say open', [day]],
    ['they say open all day', [{}]],
  ])('when it is closed and %s', (_, openTimes) => {
    expect(say(place('closed_at_arrival', openTimes))).toMatchObject({
      tone: 'closed',
      words: 'Closed',
      detail: null,
      spoken: 'Closed when you arrive',
      day: null,
    });
  });

  it('when nobody gives the closing time, and the open card has the opening', () => {
    const stop = place('open_for_visit', [{ opens: '09:00' }]);
    expect(say(stop)).toMatchObject({ ...open, times: 'Today from 9:00 AM' });
  });
});

it('reads the times on the clock of the trip, whatever the browser has, and never breaks one', () => {
  // 11:50 PM on Saturday in St. John's is Sunday in UTC.
  const stop = place('open_at_arrival', [{ opens: '09:00', closes: '23:59' }], at(23, 50));
  expect(say(stop, at(23)).times).toBe('Today 9:00 AM to 11:59 PM');
  expect(hoursLabel(place('open_at_arrival', [day]), iso(at(0)), ZONE).detail).toBe(
    'until 8:00\u00a0PM',
  );
});
