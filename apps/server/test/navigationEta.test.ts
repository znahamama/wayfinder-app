import { describe, expect, it } from 'vitest';
import { decodePolyline, encodePolyline, formatClock } from '@wayfinder/shared';
import { distanceToPathMeters } from '../src/maps/geo.js';
import {
  cardDeadline,
  deadlineDisplay,
  deadlineStatus,
  drivingLeft,
  etaAtStop,
  etaOf,
  isWorse,
  nextStopEta,
} from '../src/services/navigationEta.js';

const ZONE = 'America/St_Johns';
const MINUTE = 60_000;
const at = Date.parse('2026-12-19T19:30:00.000Z'); // 4:00 PM NT

describe('ETA of a trip under way', () => {
  it('is driving plus the planned minutes of the stops ahead, split so that it adds up', () => {
    const eta = etaOf(at, 17 * 60, [{ category: 'coffee', dwellMin: null }]);
    expect(formatClock(eta.arrivalIso, ZONE)).toBe('4:27 PM NT');
    expect(eta).toMatchObject({ drivingMinutes: 17, stopMinutes: 10, stopTimeUnknown: false });
  });

  it('prefers the minutes the user gave, and says when a stop has none', () => {
    expect(etaOf(at, 60, [{ category: 'coffee', dwellMin: 25 }]).stopMinutes).toBe(25);
    expect(etaOf(at, 60, [{ category: null, dwellMin: null }])).toMatchObject({
      stopMinutes: 0,
      stopTimeUnknown: true,
    });
  });

  it('never disagrees with the deadline status, whatever the seconds', () => {
    const seen = new Set<string>();
    let checked = 0;
    for (const second of [0, 1, 14, 30, 45, 59]) {
      for (const driving of [0, 1, 59, 60, 61, 299, 1049, 1200, 4000]) {
        for (const dwellMin of [1, 7, 30]) {
          const now = at + second * 1000;
          const eta = etaOf(now, driving, [{ category: 'fuel', dwellMin }]);
          const arrival = Date.parse(eta.arrivalIso);
          const exact = now + driving * 1000 + dwellMin * MINUTE;
          expect(arrival % MINUTE).toBe(0);
          expect(arrival).toBeGreaterThanOrEqual(exact);
          expect(arrival - exact).toBeLessThan(MINUTE);
          const asOf = Math.floor(now / MINUTE) * MINUTE;
          expect(asOf + (eta.drivingMinutes + eta.stopMinutes) * MINUTE).toBe(arrival);

          const buffer = Math.max(5 * MINUTE, driving * 100);
          for (let minutes = -45; minutes <= 45; minutes++) {
            const deadline = arrival + minutes * MINUTE;
            const { status, marginMinutes } = deadlineStatus(deadline, eta, driving, ZONE);
            const margin = deadline - arrival;
            let expected = 'on_time';
            if (deadline < now) expected = 'deadline_passed';
            else if (margin < 0) expected = 'late';
            else if (margin < buffer) expected = 'at_risk';
            expect(status).toBe(expected);
            expect(marginMinutes).toBe(minutes); // exactly the difference of the two shown times
            seen.add(status);
            checked += 1;
          }
        }
      }
    }
    expect([...seen].sort()).toEqual(['at_risk', 'deadline_passed', 'late', 'on_time']);
    expect(checked).toBe(6 * 9 * 3 * 91);
  });

  it('has the boundaries of the buffer right', () => {
    const eta = etaOf(at, 20 * 60, []); // 4:20, and the buffer is 5 minutes
    const status = (minutes: number) =>
      deadlineStatus(at + minutes * MINUTE, eta, 20 * 60, ZONE).status;
    expect([25, 24, 20, 19, 0, -1].map(status)).toEqual([
      'on_time',
      'at_risk',
      'at_risk',
      'late',
      'late',
      'deadline_passed',
    ]);
  });

  it('takes the later legs in full and the first one by what is left of it', () => {
    const route = { durationSeconds: 1_000, legs: [600, 300].map((s) => ({ durationSeconds: s })) };
    expect(drivingLeft(route, 0)).toBe(1_000); // all of Google's total, which is above the legs
    expect(drivingLeft(route, 0.5)).toBe(300 + 350);
    expect(drivingLeft(route, 1)).toBe(300);
    expect(drivingLeft({ durationSeconds: 640, legs: [{ durationSeconds: 600 }] }, 1)).toBe(0);
  });

  it('has the way to the next stop: the seconds left, rounded up, and at least 1 minute', () => {
    const route = { durationSeconds: 1_000, legs: [600, 300].map((s) => ({ durationSeconds: s })) };
    const minutes = (driven: number) => nextStopEta(at, route, driven, 0).minutes;
    expect([0, 0.14, 0.15, 0.5, 0.95, 1].map(minutes)).toEqual([12, 11, 10, 6, 1, 1]);
    const next = nextStopEta(at, route, 0.5, 2_899.6);
    expect(next).toMatchObject({ minutes: 6, meters: 2_900 });
    expect(formatClock(next.arrivalIso, ZONE)).toBe('4:06 PM NT');
    expect(nextStopEta(at, route, 1, -3).meters).toBe(0);
  });

  it('never counts the minutes up on one route, and agrees with the final arrival at the end', () => {
    const route = { durationSeconds: 605, legs: [{ durationSeconds: 600 }] };
    // Also when the car is faster or slower than Google thought.
    for (const pace of [0.5, 1, 3]) {
      let before = Infinity;
      for (let second = 0; second <= 605 * pace; second += 3) {
        const [now, driven] = [at + second * 1000, second / (605 * pace)];
        const { minutes, arrivalIso } = nextStopEta(now, route, driven, 0);
        expect(minutes).toBeLessThanOrEqual(before);
        expect(arrivalIso).toBe(etaOf(now, drivingLeft(route, driven), []).arrivalIso);
        before = minutes;
      }
      expect(before).toBe(1);
    }
  });

  it('stands still at a stop until the visit is over, and always adds up, whatever the seconds', () => {
    const stops = [
      { category: 'coffee' as const, dwellMin: null }, // 10 minutes
      { category: 'fuel' as const, dwellMin: null }, // 7 minutes, later
    ];
    for (const second of [0, 1, 29, 59]) {
      const arrived = at + second * 1000;
      const first = etaOf(arrived, 500, stops);
      let before = 0;
      for (let passed = 0; passed <= 20 * 60; passed += 7) {
        const now = arrived + passed * 1000;
        const eta = etaAtStop(arrived, now, 500, stops);
        const shown = Date.parse(eta.arrivalIso);
        if (passed < 600) expect(eta.arrivalIso).toBe(first.arrivalIso);
        else expect(eta).toEqual(etaOf(now, 500, stops.slice(1)));
        expect(eta.stopMinutes).toBeGreaterThanOrEqual(7);
        expect(eta.stopMinutes).toBeLessThanOrEqual(17);
        const asOf = Math.floor(now / MINUTE) * MINUTE;
        expect(asOf + (eta.drivingMinutes + eta.stopMinutes) * MINUTE).toBe(shown);
        expect(shown).toBeGreaterThanOrEqual(before); // it never jumps back
        before = shown;
      }
    }
    const unknown = [{ category: null, dwellMin: null }];
    expect(etaAtStop(at, at + MINUTE, 60, unknown)).toMatchObject({
      arrivalIso: new Date(at + 2 * MINUTE).toISOString(),
      stopTimeUnknown: true,
    });
  });

  it('knows when a status got worse', () => {
    expect(isWorse('at_risk', 'on_time')).toBe(true);
    expect(isWorse('deadline_passed', 'late')).toBe(true);
    expect(isWorse('late', 'late')).toBe(false);
    expect(isWorse('on_time', 'late')).toBe(false);
    expect(isWorse('late', undefined)).toBe(false);
  });

  it('names the day of the deadline as it is now', () => {
    const trip = { deadlineAt: new Date(at), deadlineLocal: '16:00', timezone: ZONE };
    expect(deadlineDisplay(trip, at - 60 * MINUTE)).toBe('4:00 PM NT today');
    expect(deadlineDisplay(trip, at - 24 * 60 * MINUTE)).toBe('4:00 PM tomorrow NT');
    expect(deadlineDisplay({ ...trip, deadlineAt: null }, at)).toBe('4:00 PM NT');
    expect(deadlineDisplay({ ...trip, deadlineAt: null, deadlineLocal: null }, at)).toBeNull();
  });
});

describe('the deadline on a card that stays open (review 13)', () => {
  const [HOUR, midnight] = [60 * MINUTE, Date.parse('2026-12-27T03:30:00.000Z')];
  const shown = (deadlineMs: number, nowMs: number, zone = ZONE) =>
    cardDeadline(deadlineMs, etaOf(nowMs, 60, []), 60, zone).display;

  it('is still right after midnight', () => {
    const asked = midnight - MINUTE; // Saturday, 11:59 PM
    expect(shown(midnight + HOUR / 2, asked)).toBe('Sun 12:30 AM NT');
    expect(shown(midnight + HOUR / 2, midnight + MINUTE)).toBe('12:30 AM NT today');
    expect(shown(midnight - 12 * HOUR, midnight - 13 * HOUR)).toBe('12:00 PM NT today');
  });

  it('is in the zone of the trip', () => {
    // 11:59 PM in Halifax is half past midnight in St. John's.
    const now = midnight + HOUR / 2 - MINUTE;
    expect(shown(midnight + HOUR, now, 'America/Halifax')).toMatch(/^Sun 12:30 AM /);
    expect(shown(midnight + HOUR, now)).toBe('1:00 AM NT today');
  });

  it('keeps the rest of the sentence and the status', () => {
    // The clocks go back in the night to 1 November 2026, so 1:30 AM comes twice.
    const twice = Date.parse('2026-11-01T04:00:00.000Z');
    expect(shown(twice, twice - 3 * HOUR)).toBe(
      'Sun 1:30 AM NT (first of two, because the clocks go back)',
    );
    const eta = etaOf(midnight - MINUTE, 60, []);
    expect(cardDeadline(midnight + HOUR, eta, 60, ZONE)).toEqual({
      ...deadlineStatus(midnight + HOUR, eta, 60, ZONE),
      display: 'Sun 1:00 AM NT',
    });
  });
});

describe('distance to a path', () => {
  const [a, b] = [
    { lat: 47.5, lng: -52.7 },
    { lat: 47.5, lng: -52.69 },
  ];
  it('measures to the nearest point of a segment, not to its ends', () => {
    expect(distanceToPathMeters({ lat: 47.5009, lng: -52.695 }, [a, b])).toBeCloseTo(100, 0);
    expect(distanceToPathMeters({ lat: 47.5, lng: -52.695 }, [a, b])).toBeLessThan(0.1);
  });
  it('measures to the end beyond it, and copes with one point, none and a repeat', () => {
    const beyond = distanceToPathMeters({ lat: 47.5, lng: -52.68 }, [a, b]);
    expect(beyond).toBeGreaterThan(740);
    expect(beyond).toBeLessThan(760);
    expect(distanceToPathMeters(a, [a])).toBe(0);
    expect(distanceToPathMeters(a, [a, a])).toBe(0);
    expect(distanceToPathMeters(a, [])).toBe(Infinity);
  });
});

describe('decodePolyline', () => {
  it('reads the example of the algorithm and undoes the encoder', () => {
    const google = [
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ];
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual(google);
    expect(decodePolyline(encodePolyline(google))).toEqual(google);
    expect(decodePolyline('')).toEqual([]);
    expect(decodePolyline('_p~iF')).toEqual([]); // cut off
  });
});
