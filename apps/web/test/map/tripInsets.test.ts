// What the camera of a trip may use, from what is measured on the screen.
import { describe, expect, it } from 'vitest';
import {
  MIN_FREE_PX,
  PLAIN_INSETS,
  carInsets,
  tripInsets,
  type TripPlaces,
} from '../../src/map/mapInsets';
import { CAR_AT } from '../../src/trip/drivingView';

/** The window "Add a stop" begins here. */
const WINDOW = 748;
const SIZE = { width: 1440, height: 810 };
const places = (top: number, bottom: number, patch: Partial<TripPlaces> = {}): TripPlaces => ({
  ...{ free: { left: 20, right: 1420, top, bottom }, calm: null },
  ...patch,
});
/** From the top of the map. */
const carAt = (at: TripPlaces, size = SIZE) => {
  const { top, bottom } = carInsets(at, size);
  return top + (size.height - top - bottom) * CAR_AT;
};

describe('the car', () => {
  it('is in the lower third of what is free, and in the middle between the sides', () => {
    const at = places(125, 672);
    expect(carAt(at)).toBeGreaterThan(125 + (672 - 125) * (2 / 3) - 1);
    expect(carAt(at)).toBeLessThan(672 - 28);
    expect(carInsets(at, SIZE)).toMatchObject({ left: 0, right: 0 });
    // Also with the window at its right.
    const beside = places(125, 672, { free: { left: 20, right: WINDOW, top: 125, bottom: 672 } });
    expect(carInsets(beside, SIZE)).toEqual(carInsets(at, SIZE));
  });

  it('does not jump when a line comes or a card changes', () => {
    const calm = carAt(places(125, 672));
    for (const top of [100, 170, 214]) expect(carAt(places(top, 672))).toBe(calm);
  });

  it('gives way to a card that needs the room, and never leaves what is free', () => {
    for (const [top, bottom] of [
      [480, 652],
      [320, 416],
      [125, 672],
      [510, 612],
    ] as const) {
      const at = carAt(places(top, bottom));
      expect(at).toBeGreaterThan(top);
      expect(at).toBeLessThan(bottom);
    }
    expect(carInsets(places(0, 0, { free: null }), SIZE)).toEqual(PLAIN_INSETS);
  });
});

describe('the whole route', () => {
  it('fits between the card and the bar, with room for its names', () => {
    expect(tripInsets('desktop', places(125, 672), SIZE)).toEqual({
      ...{ top: 125 + 64, right: 20 + 96, bottom: 810 - 672 + 40, left: 20 + 96 },
    });
  });

  it('stays left of the window', () => {
    const free = { left: 20, right: WINDOW, top: 125, bottom: 672 };
    const { left, right } = tripInsets('desktop', places(125, 672, { free }), SIZE);
    expect(SIZE.width - right).toBe(WINDOW - 96);
    expect(left).toBe(20 + 96);
  });

  it.each(['desktop', 'tablet', 'phone'] as const)(
    'in a small place its margins give way, but the car and a pin are never cut off: %s',
    (band) => {
      const [top, bottom] = [400, 400 + MIN_FREE_PX];
      const around = tripInsets(band, places(top, bottom), SIZE);
      expect(around.top - top).toBeGreaterThanOrEqual(28);
      expect(around.bottom - (SIZE.height - bottom)).toBeGreaterThanOrEqual(28);
      expect(SIZE.height - around.top - around.bottom).toBeGreaterThan(0);
    },
  );

  it('is right of the calm card, and below it on a phone', () => {
    const calm = { left: 480, right: 960, top: 280, bottom: 530 };
    expect(tripInsets('desktop', places(0, 0, { free: null, calm }), SIZE).left).toBeGreaterThan(
      960,
    );
    const phone = { width: 390, height: 844 };
    const card = { left: 12, right: 378, top: 320, bottom: 584 };
    const around = tripInsets('phone', places(0, 0, { free: null, calm: card }), phone);
    expect(around.top).toBeGreaterThan(584);
  });
});
