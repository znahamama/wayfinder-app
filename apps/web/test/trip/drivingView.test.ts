// The numbers of the driving camera. Roads in metres.
import { describe, expect, it } from 'vitest';
import {
  arrowTowards,
  carDirection,
  centreFor,
  roadDirection,
  routeAhead,
  tiltAt,
  turnBetween,
  turnTowards,
  zoomAt,
  zoomTowards,
} from '../../src/trip/drivingView';
import { trackOf } from '../../src/trip/routeProgress';
import { at, metres, outAndBack } from './tripMapHelpers';

describe('the direction of the road', () => {
  const corner = trackOf([at(0, 0), at(200, 0), at(200, 200)]);
  it('turns a corner little by little, over the road before and after it', () => {
    expect(roadDirection(corner, 0)).toBeCloseTo(90, 0);
    expect(roadDirection(corner, 170)).toBeCloseTo(90, 0);
    expect(roadDirection(corner, 200)).toBeCloseTo(45, 0);
    expect(roadDirection(corner, 230)).toBeCloseTo(0, 0);
    let before = 90;
    for (let along = 170; along <= 230; along += 1) {
      const now = roadDirection(corner, along) ?? NaN;
      expect(turnBetween(before, now)).toBeLessThanOrEqual(0.01);
      expect(turnBetween(before, now)).toBeGreaterThan(-5);
      before = now;
    }
  });

  it('looks further ahead for a faster car, so that the turn begins before the corner', () => {
    /** Metres before the corner where the direction begins to change. */
    const begins = (speed: number) => {
      for (let along = 0; along < 200; along += 1) {
        if (turnBetween(90, roadDirection(corner, along, speed) ?? NaN) < -1) return 200 - along;
      }
      return 0;
    };
    const all = [14, 42, 70, 140].map(begins);
    expect(all).toEqual([...all].sort((a, b) => a - b));
    // In time that is about the same for all of them that are fast.
    for (const [i, speed] of [42, 70, 140].entries()) {
      expect((all[i + 1] ?? 0) / speed).toBeGreaterThan(0.7);
      expect((all[i + 1] ?? 0) / speed).toBeLessThan(1);
    }
    // The arrow is the car itself: it turns at the corner.
    expect(carDirection(corner, 170, 14)).toBeCloseTo(90, 0);
    expect(carDirection(corner, 230, 14)).toBeCloseTo(0, 0);
  });

  it('is the last one at the end of the road', () => {
    expect(roadDirection(corner, corner.length)).toBeCloseTo(0, 0);
    expect(roadDirection(trackOf([at(0, 0)]), 0)).toBeNull();
  });

  it('does not turn back before the car has reached a stop at the end of a side road', () => {
    const track = trackOf(outAndBack().path);
    for (let along = 540; along <= 800; along += 1) {
      const direction = roadDirection(track, along);
      if (direction !== null) expect(Math.abs(turnBetween(0, direction))).toBeLessThan(1);
    }
    expect(roadDirection(track, 800)).toBeNull();
  });
});

it('the route ahead goes on from the car, also where the road turns back, and ends at its end', () => {
  const track = trackOf(outAndBack().path);
  expect(routeAhead(track, 0)).toBeCloseTo(90, 0);
  expect(routeAhead(track, 500)).toBeCloseTo(0, 0);
  expect(routeAhead(track, 800)).toBeCloseTo(180, 0);
  expect(routeAhead(track, track.length)).toBeNull();
});

describe('a turn', () => {
  const over = (from: number, to: number, seconds: number) => {
    const seen = [from];
    for (let i = 0; i < seconds * 60; i++) seen.push(turnTowards(seen.at(-1) ?? 0, to, 1000 / 60));
    return seen;
  };
  it.each([
    [350, 10, 1],
    [10, 350, -1],
    [90, 200, 1],
    [90, 280, -1],
  ])('goes from %i to %i the short way round, and arrives', (from, to, side) => {
    const seen = over(from, to, 6);
    seen.slice(1).forEach((heading, i) => {
      const step = turnBetween(seen[i] ?? 0, heading);
      expect(step * side).toBeGreaterThanOrEqual(0);
      expect(Math.abs(step)).toBeLessThan(70 / 60 + 0.01);
    });
    expect(seen.at(-1)).toBe(to);
  });

  it('does not make up for the time that the car stood still', () => {
    expect(turnTowards(0, 170, 60_000)).toBeCloseTo(1.1, 1);
    expect(turnTowards(0, 170, -5)).toBe(0);
  });
});

describe('the middle of the map', () => {
  const street = { zoom: 17, heading: 0, tilt: 50 };
  // Measured on Google's map: a marker at these metres from the centre was seen at these pixels.
  it.each<[string, typeof street, number, [number, number], [number, number]]>([
    ['flat', { ...street, tilt: 0 }, 692, [80, 100], [99, -124]],
    ['far ahead', street, 692, [0, 200], [0, -142]],
    ['behind', street, 692, [0, -100], [0, 85]],
    ['behind and left', street, 692, [-80, -80], [-104, 67]],
    ['turned to the east', { ...street, heading: 90 }, 692, [80, 100], [-118, -61]],
    ['on a taller map', street, 799, [0, 200], [0, -144]],
    ['on a phone', street, 243, [0, -100], [0, 97]],
    ['on a phone, turned', { ...street, heading: 90 }, 243, [-80, -80], [115, 74]],
    ['zoomed out', { zoom: 14, heading: 0, tilt: 45 }, 692, [80, 100], [12, -11]],
  ])('is where Google has it: %s', (_, view, height, [east, north], [x, y]) => {
    const centre = metres(centreFor(at(east, north), view, { x, y }, height));
    // The pixels are whole ones, and further away one is more metres.
    const pixel = view.zoom === 14 ? 9 : 2.5;
    expect(Math.abs(centre.east)).toBeLessThan(pixel);
    expect(Math.abs(centre.north)).toBeLessThan(pixel);
  });

  it('is the car itself without an offset, and with a map that has no size', () => {
    const car = at(10, 20);
    expect(centreFor(car, street, { x: 0, y: 0 }, 0)).toBe(car);
  });
});

it('tilts as far as Google allows at each zoom', () => {
  expect([10, 12, 14, 14.5, 17].map(tiltAt)).toEqual([30, 37.5, 45, 50, 50]);
});

it('shows more of the map to a faster car, and changes the zoom gently', () => {
  // 1x, 3x, 5x and 10x of the simulator, and what is slower or faster than that.
  expect([0, 14, 42, 70, 140, 300].map(zoomAt)).toEqual([17, 17, 16.5, 16, 15.5, 15.5]);
  let zoom = 17;
  for (let ms = 0; ms < 8_000; ms += 16) {
    const next = zoomTowards(zoom, 15.5, 16);
    expect(next).toBeLessThanOrEqual(zoom);
    expect(zoom - next).toBeLessThan(0.0097); // 0.6 in a second
    zoom = next;
  }
  expect(zoom).toBe(15.5);
  // A tab that was hidden for a minute goes on from there, and not with a jump.
  expect(17 - zoomTowards(17, 15.5, 60_000)).toBeLessThan(0.05);
});

it('turns the arrow the short way round, and never past its goal', () => {
  expect(arrowTowards(350, 10, 16)).toBeCloseTo(358.64, 2);
  expect(arrowTowards(10, 350, 16)).toBeCloseTo(1.36, 2);
  expect(arrowTowards(0, 5, 16)).toBe(5);
});
