// The label of a closed road lies beside the line, whichever way the road runs. Roads in metres.
import { describe, expect, it } from 'vitest';
import { besideLine } from '../../src/trip/besideLine';
import { at, metres } from './tripMapHelpers';

/** A label of this size at a street zoom, where a pixel is about a metre. */
const [WIDTH, HEIGHT] = [180, 28];
const px = (length: string, size: number) =>
  length.startsWith('calc') ? size + 10 : length === '-10px' ? -10 : NaN;

/** As it is seen when the map is turned: `heading` is up. */
function seen([east, north]: [number, number], heading: number): [number, number] {
  const [sin, cos] = [Math.sin, Math.cos].map((f) => f((heading * Math.PI) / 180));
  return [east * (cos ?? 1) - north * (sin ?? 0), east * (sin ?? 0) + north * (cos ?? 1)];
}

/** The corners of the label in metres on the screen, from what the map does with an anchor. */
function boxOf(line: ReturnType<typeof at>[], heading: number) {
  const label = besideLine(line, heading);
  if (!label) throw new Error('no label');
  const middle = metres(label.at);
  const [east, north] = seen([middle.east, middle.north], heading);
  const left = east - px(label.anchor[0], WIDTH);
  const top = north + px(label.anchor[1], HEIGHT);
  return { left, right: left + WIDTH, top, bottom: top - HEIGHT };
}

describe('a label beside a line', () => {
  it.each<[string, [number, number][]]>([
    [
      'east',
      [
        [0, 0],
        [200, 0],
      ],
    ],
    [
      'north',
      [
        [0, 0],
        [0, 200],
      ],
    ],
    [
      'north-east',
      [
        [0, 0],
        [140, 140],
      ],
    ],
    [
      'south-east',
      [
        [0, 0],
        [140, -140],
      ],
    ],
    [
      'almost east',
      [
        [0, 0],
        [200, 12],
      ],
    ],
    [
      'round a corner to the south',
      [
        [0, 0],
        [100, 0],
        [100, -100],
      ],
    ],
    [
      'round a corner to the north',
      [
        [0, 0],
        [100, 0],
        [100, 100],
      ],
    ],
    [
      'round a corner from the south',
      [
        [0, -100],
        [0, 0],
        [100, 0],
      ],
    ],
  ])('does not lie on a road that runs %s', (_, points) => {
    // Also when the map is turned: north is up only on the view of the whole route.
    for (const [road, heading] of [points, points.toReversed()].flatMap((way) =>
      [0, 90, 180, 270].map((up) => [way, up] as const),
    )) {
      const line = road.map(([east, north]) => at(east, north));
      const box = boxOf(line, heading);
      for (let i = 1; i < road.length; i++) {
        const none: [number, number] = [0, 0];
        const [a, b] = [road[i - 1] ?? none, road[i] ?? none];
        for (let part = 0; part <= 1; part += 0.02) {
          const [east, north] = seen(
            [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part],
            heading,
          );
          // Half of the line's own 10 px.
          const isUnder =
            east > box.left - 5 &&
            east < box.right + 5 &&
            north < box.top + 5 &&
            north > box.bottom - 5;
          expect(isUnder, `${heading}: ${east}, ${north}`).toBe(false);
        }
      }
    }
  });

  it('changes its side when the map turns', () => {
    const road = [at(0, 0), at(140, 140)];
    expect(besideLine(road, 0)?.anchor).not.toEqual(besideLine(road, 90)?.anchor);
    // The road runs straight up, as when it is driven: the label reads away from it.
    expect(besideLine(road, 45)?.anchor[0]).toBe('-10px');
  });

  it('is none without a line', () => {
    expect(besideLine([])).toBeNull();
  });
});
