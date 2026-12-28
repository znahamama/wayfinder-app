import { afterEach, describe, expect, it } from 'vitest';
import { follow, forgetRoad } from '../../src/trip/drivenRoad';
import { headingAt, splitAt, trackOf } from '../../src/trip/routeProgress';
import { at, fixAt, outAndBack, roadOf } from './tripMapHelpers';

const TRIP = 'trip';
afterEach(() => {
  forgetRoad(TRIP);
});
const ahead = { seq: 0, arrived: false };
const there = { seq: 0, arrived: true };

describe('the split of a road', () => {
  const track = trackOf([at(0, 0), at(0, 0), at(100, 0), at(100, 100)]);
  it('joins at the split and loses nothing', () => {
    expect(track.points).toHaveLength(3);
    const { driven, ahead: rest } = splitAt(track, 150);
    expect(driven).toHaveLength(3);
    expect(rest).toHaveLength(2);
    expect(driven.at(-1)).toEqual(rest[0]);
    expect(splitAt(track, 0).driven).toEqual([]);
    expect(splitAt(track, track.length + 1).ahead).toEqual([]);
    expect(splitAt(track, track.metres[1] ?? 0).ahead).toHaveLength(2);
  });
  it('knows the direction of the road', () => {
    expect(headingAt(track, 50)).toBeCloseTo(90, 0);
    expect(headingAt(track, 180)).toBeCloseTo(0, 0);
    expect(headingAt(trackOf([at(0, 0)]), 0)).toBeNull();
  });
});

describe('progress on a road in and out of a gas station', () => {
  const { path, station, destination } = outAndBack();
  const route = roadOf(1, path, [station, destination]);
  const go = (east: number, north: number, next = ahead, accuracy = 8) =>
    follow(TRIP, route, fixAt(east, north, accuracy), next).along;

  it('follows the way in, waits at the stop, then follows the way out, and never goes back', () => {
    const seen: number[] = [];
    for (let x = 0; x <= 500; x += 50) seen.push(go(x, 0));
    for (let y = 50; y <= 300; y += 50) seen.push(go(500, y));
    expect(seen.at(-2)).toBeCloseTo(750, -1);
    expect(seen.at(-1)).toBeCloseTo(800, -1);
    seen.push(go(500, 300, there));
    for (let y = 250; y >= 0; y -= 50) seen.push(go(500, y, there));
    expect(seen.at(-1)).toBeCloseTo(1100, -1);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('does not take the way out for the way in', () => {
    go(500, 0);
    expect(go(500, 240)).toBeCloseTo(740, -1);
    expect(go(500, 200)).toBeCloseTo(740, -1); // back a little: the split stays
  });

  it('catches up after a gap, and after a reload in the middle of the route', () => {
    expect(go(450, 0)).toBeCloseTo(450, -1);
    forgetRoad(TRIP);
    for (let x = 0; x <= 500; x += 100) go(x, 0);
    go(500, 300);
    go(500, 300, there);
    expect(go(1300, 0, there)).toBeCloseTo(1900, -1);
  });

  it('stays off the route and with a poor accuracy', () => {
    go(200, 0);
    expect(go(260, 80)).toBeCloseTo(200, -1);
    expect(go(300, 0, ahead, 120)).toBeCloseTo(200, -1);
    expect(go(300, 0)).toBeCloseTo(300, -1);
  });

  it('changes nothing for the same position twice', () => {
    const first = follow(TRIP, route, fixAt(430, 12), ahead);
    expect(follow(TRIP, route, fixAt(430, 12), ahead)).toEqual(first);
  });
});

describe('a stop with the way in and the way out 10 m apart', () => {
  const { path, station, destination } = outAndBack(10);
  const route = roadOf(1, path, [station, destination]);
  /** Up to 14 m to each side, the same on every run. */
  const noise = [9, -6, 14, 12, -3, 13, 8, 14, -9, 11];

  it('never passes the stop before the arrival, whatever the noise says', () => {
    let before = 0;
    noise.forEach((off, i) => {
      const now = follow(TRIP, route, fixAt(500 + off, 30 * (i + 1)), ahead).along;
      expect(now).toBeLessThanOrEqual(806);
      expect(Math.abs(now - (500 + 30 * (i + 1)))).toBeLessThan(35);
      expect(now).toBeGreaterThanOrEqual(before);
      before = now;
    });
    // Really beyond the stop, on the way out: the split waits there.
    for (const y of [250, 150, 50, 0]) {
      expect(follow(TRIP, route, fixAt(510, y), ahead).along).toBeLessThanOrEqual(806);
    }
    expect(follow(TRIP, route, fixAt(700, 0), ahead).along).toBeLessThanOrEqual(806);
    expect(follow(TRIP, route, fixAt(701, 0), there).along).toBeCloseTo(1301, -1);
  });
});

describe('a new route', () => {
  const first = roadOf(1, [at(0, 0), at(1000, 0)]);
  const onward = roadOf(2, [at(1000, 0), at(1000, 800)]);
  const drive = (route: typeof first, ...points: [number, number][]) =>
    points.map(([east, north]) => follow(TRIP, route, fixAt(east, north), ahead)).at(-1);

  it('has no grey behind it after a wrong turn, and the old grey stays until it is there', () => {
    drive(first, [100, 0], [250, 0], [300, 100]);
    const waiting = follow(TRIP, null, fixAt(300, 100), ahead);
    expect(waiting.track).toBeNull();
    expect(waiting.trail).toHaveLength(1);
    expect(waiting.trail[0]?.at(-1)?.lng).toBeCloseTo(at(250, 0).lng, 4);
    const rerouted = roadOf(2, [at(300, 100), at(300, 600)]);
    const now = drive(rerouted, [300, 100]);
    expect(now?.trail).toEqual([]);
    expect(now?.along).toBeCloseTo(0, 0);
    expect(drive(rerouted, [300, 200])?.along).toBeCloseTo(100, -1); // grey again as it is driven
  });

  it('keeps the grey after Continue at a stop, where it goes on from the road driven', () => {
    drive(first, [500, 0], [1000, 0]);
    const now = drive(onward, [1000, 0]);
    expect(now?.trail).toHaveLength(1);
    expect(now?.trail[0]?.at(-1)?.lng).toBeCloseTo(at(1000, 0).lng, 4);
    forgetRoad(TRIP);
    expect(drive(onward, [1000, 0])?.trail).toEqual([]);
  });

  it.each([
    [20, 1],
    [30, 0],
  ])('that starts %i m from the end of the road driven keeps %i parts', (gap, parts) => {
    drive(first, [500, 0], [1000, 0]);
    const now = drive(roadOf(2, [at(1000, gap), at(1000, 800)]), [1000, gap]);
    expect(now?.trail).toHaveLength(parts);
  });

  it('drops both parts on a wrong turn after a Continue', () => {
    drive(first, [500, 0], [1000, 0]);
    drive(onward, [1000, 0], [1000, 200], [1100, 250]);
    expect(follow(TRIP, null, fixAt(1100, 250), ahead).trail).toHaveLength(2);
    expect(drive(roadOf(3, [at(1100, 250), at(1100, 900)]), [1100, 250])?.trail).toEqual([]);
  });
});

describe('the direction of the arrow', () => {
  const route = roadOf(1, [at(0, 0), at(1000, 0)]);
  const heading = (east: number, north: number, accuracy = 8) =>
    follow(TRIP, route, fixAt(east, north, accuracy), ahead).heading;

  it('is that of the road, of the movement beside it, or not known', () => {
    expect(heading(0, 0)).toBe('road');
    expect(heading(100, 5)).toBe('road');
    expect(heading(100, 100)).toBeCloseTo(0, 0); // left the road to the north
    expect(heading(104, 100)).toBeNull(); // too little to tell
    expect(heading(204, 100)).toBeCloseTo(90, 0);
    expect(heading(300, 100, 120)).toBeNull();
    expect(heading(300, 0)).toBe('road');
    expect(heading(240, 0)).toBeCloseTo(270, 0); // turned round on the road
  });
  it('is not known for a first position beside the road', () => {
    expect(heading(100, 100)).toBeNull();
  });
});
