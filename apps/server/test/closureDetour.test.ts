// A way round a closed road: which routes keep clear of it, which turn back, and what the search
// asks Google for. The roads are invented: a street to the east, with others beside it.
import { describe, expect, it } from 'vitest';
import { exactHaversineMeters, trackOf } from '@wayfinder/shared';
import { ProviderUnavailable } from '../src/maps/errors.js';
import type { Route } from '../src/maps/types.js';
import {
  MAX_DETOUR_REQUESTS,
  findDetour,
  judgeDetour,
  wayOf,
  type Through,
} from '../src/services/closureDetour.js';
import {
  besideClosed,
  conflictsWith,
  deadEndsIn,
  leavesAt,
  loopAround,
  stretchOf,
} from '../src/services/closureGeometry.js';
import { at, road, routeOver, type Point } from './closureHelpers.js';

/** 2 km to the east, closed from 600 m to 800 m. */
const STREET: Point[] = [
  [0, 0],
  [2000, 0],
];
const CLOSED = road([600, 0], [800, 0]);
const conflicts = (...points: Point[]) => conflictsWith(trackOf(road(...points)), CLOSED);

describe('a route and the closed part', () => {
  it('finds where the route goes through, and in both directions', () => {
    const [there, ...more] = conflicts(...STREET);
    expect(more).toEqual([]);
    expect(there?.fromM).toBeGreaterThan(590);
    expect(there?.fromM).toBeLessThanOrEqual(610);
    expect(there?.toM).toBeGreaterThanOrEqual(790);
    expect(conflicts([2000, 0], [0, 0])).toHaveLength(1);
    // There, to a stop, and back.
    expect(conflicts([0, 0], [1000, 0], [1000, 5], [0, 5])).toHaveLength(2);
  });

  it('is clear 25 m away, and not closer', () => {
    expect(conflicts([0, 26], [2000, 26])).toEqual([]);
    expect(conflicts([0, 24], [2000, 24])).toHaveLength(1);
  });

  it('refuses a route that crosses the middle, which may be a bridge', () => {
    expect(conflicts([700, -300], [700, 300])).toHaveLength(1);
  });

  it('allows a way round that leaves and joins the road exactly at the two ends', () => {
    expect(conflicts([0, 0], [600, 0], [600, 200], [800, 200], [800, 0], [2000, 0])).toEqual([]);
  });

  it('does not allow one that goes along the closed road at an end', () => {
    expect(conflicts([0, 0], [620, 0], [620, 200], [800, 200], [800, 0], [2000, 0])).toHaveLength(
      1,
    );
    expect(conflicts([0, 0], [600, 0], [600, 200], [780, 200], [780, 0], [2000, 0])).toHaveLength(
      1,
    );
  });

  it('allows a road that crosses it at an end', () => {
    expect(conflicts([605, -300], [605, 300])).toEqual([]);
  });

  it('has none for a route without length or a closed part without a middle', () => {
    expect(conflictsWith(trackOf([]), CLOSED)).toEqual([]);
    expect(conflictsWith(trackOf(road(...STREET)), [])).toEqual([]);
  });
});

describe('the geometry around it', () => {
  it('cuts the closed part out of a route', () => {
    const cut = stretchOf(trackOf(road([0, 0], [700, 0], [700, 500])), { fromM: 600, toM: 800 });
    expect(cut).toHaveLength(3);
    expect(trackOf(cut).length).toBeCloseTo(200, 0);
  });

  it('puts the point on the side that was asked for, far from the route', () => {
    const [left, right] = [
      besideClosed(CLOSED, -1, trackOf(road(...STREET))),
      besideClosed(CLOSED, 1, trackOf(road(...STREET))),
    ];
    expect(exactHaversineMeters(left ?? at(0, 0), at(700, 300))).toBeLessThan(2);
    expect(exactHaversineMeters(right ?? at(0, 0), at(700, -300))).toBeLessThan(2);
    // The route comes back 300 m to the left, so the point goes nearer than that.
    const back = trackOf(road([0, 0], [1000, 0], [1000, 460], [0, 460]));
    expect(
      exactHaversineMeters(besideClosed(CLOSED, -1, back) ?? at(0, 0), at(700, 250)),
    ).toBeLessThan(2);
  });

  it('says where a route turns off', () => {
    const way = trackOf(road([0, 0], [400, 0], [400, 300], [1000, 300]));
    const metres = leavesAt(way, trackOf(road(...STREET)));
    expect(metres).toBeGreaterThanOrEqual(425);
    expect(metres).toBeLessThanOrEqual(430);
  });

  it('finds a dead end, and where it begins', () => {
    const way = trackOf(road([0, 0], [500, 0], [500, 200], [505, 200], [505, 0], [900, 0]));
    const [deadEnd, ...more] = deadEndsIn(way, { fromM: 0, toM: way.length });
    expect(more).toEqual([]);
    expect(deadEnd?.turnsAtM).toBeGreaterThan(695);
    expect(deadEnd?.turnsAtM).toBeLessThan(710);
    expect(deadEnd?.fromM).toBeGreaterThan(490);
    expect(deadEnd?.fromM).toBeLessThan(515);
    const corner = trackOf(road([0, 0], [500, 0], [500, 400]));
    expect(deadEndsIn(corner, { fromM: 0, toM: corner.length })).toEqual([]);
  });
});

/** Off the avenue at 500 m, round a block of two streets 120 m apart, and back to the corner. */
const BLOCK: Point[] = [
  [500, 300],
  [500, 460],
  [620, 460],
  [620, 300],
  [500, 300],
];
/** Points on a circle, counted from the east against the clock. */
const arc = (centre: Point, radius: number, fromDeg: number, toDeg: number): Point[] =>
  Array.from({ length: 13 }, (_, i): Point => {
    const angle = ((fromDeg + ((toDeg - fromDeg) * i) / 12) * Math.PI) / 180;
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)];
  });
const loop = (way: Point[], point: Point) => {
  const track = trackOf(road(...way));
  return loopAround(track, { fromM: 0, toM: track.length }, at(...point));
};

describe('a needless loop', () => {
  const behind = (from: Point, to: Point): Point[] => [from, ...BLOCK, to];

  it.each<[string, Point[], Point]>([
    ['goes on straight', behind([0, 300], [500, -300]), [560, 470]],
    ['goes on along the avenue', [[0, 300], ...BLOCK.toReversed(), [500, 800]], [560, 470]],
  ])('round a block, then %s', (_, way, point) => {
    const found = loop(way, point);
    // Up to 25 m before the corner, where the two ways part.
    expect(found?.fromM).toBeGreaterThanOrEqual(470);
    expect(found?.fromM).toBeLessThanOrEqual(505);
    expect((found?.toM ?? 0) - (found?.fromM ?? 0)).toBeGreaterThan(540);
    expect((found?.toM ?? 0) - (found?.fromM ?? 0)).toBeLessThan(620);
  });

  it('with a street that both ways share, which no dead end explains', () => {
    // North on one street, round the block at its end, and back down the same street.
    const way: Point[] = [
      ...([
        [0, 300],
        [500, 300],
        [500, 400],
        [440, 400],
        [440, 520],
      ] as Point[]),
      ...([
        [560, 520],
        [560, 400],
        [500, 400],
        [500, 300],
        [1000, 300],
      ] as Point[]),
    ];
    const track = trackOf(road(...way));
    expect(deadEndsIn(track, { fromM: 0, toM: track.length })).toEqual([]);
    const found = loop(way, [500, 540]);
    expect(found?.fromM).toBeGreaterThanOrEqual(470);
    expect(found?.fromM).toBeLessThanOrEqual(505);
  });

  it('to a roundabout, once round, and back the same way', () => {
    const way: Point[] = [[-300, 0], ...arc([0, 0], 28, 180, 530), [-300, 8]];
    const track = trackOf(road(...way));
    expect(deadEndsIn(track, { fromM: 0, toM: track.length })).toEqual([]);
    expect(loop(way, [28, 0])?.fromM).toBe(0);
  });

  it('is none when our point is not in it', () => {
    expect(loop(behind([0, 300], [500, -300]), [200, 320])).toBeNull();
    expect(loop(behind([0, 300], [500, -300]), [500, -200])).toBeNull();
  });

  it.each<[string, Point[], Point]>([
    [
      'the way round itself',
      [...STREET.slice(0, 1), [400, 0], [400, 300], [1000, 300], [1000, 0], [2000, 0]],
      [700, 300],
    ],
    [
      'a roundabout, all but once round',
      [[-300, 0], ...arc([0, 0], 20, 180, 450), [0, 300]],
      [20, 0],
    ],
    [
      'a large roundabout, three quarters round',
      [[-300, 0], ...arc([0, 0], 45, 180, 450), [0, 300]],
      [45, 0],
    ],
    [
      'a ramp that turns three quarters round and crosses its own road on a bridge',
      [[0, 0], [600, 0], ...arc([600, -60], 60, 90, -180), [540, 400]],
      [650, -80],
    ],
    [
      'a second pass over a crossing road, on the way round',
      [
        [0, 0],
        [700, 0],
        [700, 300],
        [300, 300],
        [300, -500],
      ],
      [500, 300],
    ],
    [
      'the same crossing at a slant',
      [
        [0, 0],
        [700, 0],
        [700, 300],
        [500, 300],
        [100, -300],
      ],
      [600, 300],
    ],
    [
      'two parallel streets, one after the other',
      [
        [0, 0],
        [600, 0],
        [600, 40],
        [0, 40],
      ],
      [600, 20],
    ],
    [
      'off a main road by a ramp and on again further along',
      [
        [0, 0],
        [300, 0],
        [400, -40],
        [600, -40],
        [700, 0],
        [1200, 0],
      ],
      [500, -40],
    ],
  ])('is not %s', (_, way, point) => {
    expect(loop(way, point)).toBeNull();
  });

  it('is found behind a crossing that is none', () => {
    // Crosses its own way at (300, 0) later, and goes round a block before that.
    const way: Point[] = [
      ...([
        [0, 0],
        [900, 0],
        [900, 300],
        [500, 300],
      ] as Point[]),
      ...([
        [500, 460],
        [620, 460],
        [620, 300],
        [300, 300],
        [300, -500],
      ] as Point[]),
    ];
    const found = loop(way, [560, 470]);
    expect(found?.fromM).toBeGreaterThanOrEqual(1450);
    expect(found?.toM).toBeLessThan(2200);
  });
});

const NORTH: Point[] = [
  [0, 0],
  [400, 0],
  [400, 300],
  [1000, 300],
  [1000, 0],
  [2000, 0],
];
const SOUTH: Point[] = [
  [0, 0],
  [300, 0],
  [300, -400],
  [1200, -400],
  [1200, 0],
  [2000, 0],
];
/** Through the closed part, and back to the point from behind. */
const BEHIND: Point[] = [
  [0, 0],
  [1000, 0],
  [1000, 300],
  [700, 300],
  [700, 500],
  [2000, 500],
  [2000, 0],
];
/** Off the street before the closure, but into a road without a way out. */
const DEAD_END: Point[] = [
  ...([
    [0, 0],
    [400, 0],
    [400, 200],
    [700, 200],
    [700, 300],
    [705, 300],
  ] as Point[]),
  ...([
    [705, 200],
    [1000, 200],
    [1000, 0],
    [2000, 0],
  ] as Point[]),
];

/** Clear of the closed part, but round a block to reach the point. */
const LOOPED: Point[] = [
  ...([
    [0, 0],
    [400, 0],
    [400, 300],
    [650, 300],
    [650, 400],
  ] as Point[]),
  ...([
    [770, 400],
    [770, 280],
    [650, 280],
    [650, 200],
    [1000, 200],
    [1000, 0],
    [2000, 0],
  ] as Point[]),
];

/** Answers by the side of the point. `asked` are the points of each request. */
function search(
  answers: { left: (Route | null | Error)[]; right: (Route | null | Error)[] },
  opts: { ahead?: Point[]; stopsM?: number[]; closed?: typeof CLOSED } = {},
) {
  const asked: (readonly Through[])[] = [];
  const left = [...answers.left];
  const right = [...answers.right];
  const answer = findDetour({
    ahead: trackOf(road(...(opts.ahead ?? STREET))),
    stopsM: opts.stopsM ?? [2000],
    closed: opts.closed ?? CLOSED,
    ask: (through) => {
      asked.push(through);
      const isLeft = (through[0]?.point.lat ?? 0) > at(0, 0).lat;
      const next = (isLeft ? left : right).shift();
      if (next === undefined) throw new Error('one request too many');
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  });
  return { answer, asked };
}
const over = (points: Point[], extra?: Partial<Route>) => routeOver([points], extra);

describe('the search', () => {
  it('asks once on each side and takes the quickest way that is clear', async () => {
    const { answer, asked } = search({ left: [over(NORTH)], right: [over(SOUTH)] });
    expect(await answer).toMatchObject({ kind: 'found', route: over(NORTH) });
    expect(asked).toHaveLength(2);
    const slow = over(NORTH, { durationSeconds: 900 });
    expect(await search({ left: [slow], right: [over(SOUTH)] }).answer).toMatchObject({
      kind: 'found',
      route: over(SOUTH),
    });
  });

  it('never takes a route through the closed part, however quick it is', async () => {
    const quick = over(BEHIND, { durationSeconds: 1 });
    expect(await search({ left: [quick], right: [over(SOUTH)] }).answer).toMatchObject({
      kind: 'found',
      route: over(SOUTH),
    });
  });

  it('says how many routes were checked, and that it is too late to turn off', async () => {
    const { answer } = search({ left: [over(BEHIND)], right: [over(STREET)] });
    expect(await answer).toEqual({ kind: 'none', checked: 2, tooLate: true });
    // This one does turn off, and comes to the closed part later.
    const later = over([
      [0, 0],
      [400, 0],
      [400, 100],
      [650, 100],
      [650, 0],
      [2000, 0],
    ]);
    expect(await search({ left: [later], right: [over(STREET)] }).answer).toEqual({
      kind: 'none',
      checked: 2,
      tooLate: false,
    });
  });

  it('moves a point out of a dead end, to the road where it began', async () => {
    const { answer, asked } = search({
      left: [over(DEAD_END), over(NORTH)],
      right: [over(BEHIND)],
    });
    expect(await answer).toMatchObject({ kind: 'found', route: over(NORTH) });
    expect(asked).toHaveLength(3);
    const moved = asked.at(-1)?.[0]?.point ?? at(0, 0);
    expect(exactHaversineMeters(moved, at(680, 200))).toBeLessThan(15);
  });

  it('stops after 4 requests, and offers no dead end', async () => {
    const mirrored = DEAD_END.map(([e, n]): Point => [e, -n]);
    const { answer, asked } = search({
      left: [over(DEAD_END), over(DEAD_END)],
      right: [over(mirrored), over(mirrored)],
    });
    expect(await answer).toEqual({ kind: 'none', checked: 4, tooLate: false });
    expect(asked).toHaveLength(MAX_DETOUR_REQUESTS);
  });

  describe('round a block', () => {
    const looped = over(LOOPED);

    it('asks once more, with the point where the loop begins, and takes the way without it', async () => {
      const { answer, asked } = search({ left: [looped, over(NORTH)], right: [over(BEHIND)] });
      expect(await answer).toMatchObject({ kind: 'found', route: over(NORTH) });
      expect(asked).toHaveLength(3);
      const moved = asked.at(-1)?.[0]?.point ?? at(0, 0);
      expect(exactHaversineMeters(moved, at(615, 300))).toBeLessThan(20);
    });

    it('takes the way without it also when it is as quick, but not when it is slower', async () => {
      const { durationSeconds } = looped;
      const answers = (seconds: number) => ({
        left: [looped, over(NORTH, { durationSeconds: seconds })],
        right: [over(BEHIND)],
      });
      const same = await search(answers(durationSeconds)).answer;
      expect(same).toMatchObject({ route: { distanceMeters: over(NORTH).distanceMeters } });
      const slower = await search(answers(durationSeconds + 1)).answer;
      expect(slower).toMatchObject({ kind: 'found', route: looped });
    });

    it.each<[string, Route | null | Error]>([
      ['goes through the closed part', over(BEHIND)],
      ['does not exist', null],
      ['turns back', over(DEAD_END)],
      ['cannot be computed', new ProviderUnavailable('http_5xx')],
    ])('keeps the first way when the second one %s', async (_, second) => {
      const { answer, asked } = search({ left: [looped, second], right: [over(BEHIND)] });
      expect(await answer).toMatchObject({ kind: 'found', route: looped });
      expect(asked).toHaveLength(3);
    });

    it('takes the quickest of all, and never asks more than 4 times', async () => {
      const mirrored = over(LOOPED.map(([e, n]): Point => [e, -n]));
      const quick = over(NORTH, { durationSeconds: 100 });
      const all = search({ left: [looped, quick], right: [mirrored, mirrored] });
      expect(await all.answer).toMatchObject({ kind: 'found', route: quick });
      expect(all.asked).toHaveLength(MAX_DETOUR_REQUESTS);
      const kept = search({ left: [looped, looped], right: [mirrored, mirrored] });
      expect(await kept.answer).toMatchObject({ kind: 'found' });
      expect(kept.asked).toHaveLength(MAX_DETOUR_REQUESTS);
    });

    it('asks nothing more for one on a leg without a point of ours', async () => {
      const route = routeOver([
        NORTH,
        [[2000, 0], [2500, 300], ...BLOCK.map(([e, n]): Point => [e + 2000, n]), [2500, 900]],
      ]);
      const { answer, asked } = search(
        { left: [route], right: [over(BEHIND)] },
        { ahead: [...STREET, [2500, 300]], stopsM: [2000, 2583] },
      );
      expect(await answer).toMatchObject({ kind: 'found', route });
      expect(asked).toHaveLength(2);
    });
  });

  // Found in the measurement: the two directions of a wide road are drawn too far apart for the
  // check of the line, and only Google's own step says that the route turns around.
  it('refuses a U-turn that only Google names, also when the second route has it', async () => {
    const wide: Point[] = [
      ...([
        [0, 0],
        [400, 0],
        [400, 300],
        [760, 300],
        [760, 316],
        [500, 316],
      ] as Point[]),
      ...([
        [500, 500],
        [1000, 500],
        [1000, 0],
        [2000, 0],
      ] as Point[]),
    ];
    const way = wayOf(over(wide));
    expect(deadEndsIn(way, { fromM: 0, toM: way.length })).toEqual([]);
    const named = over(wide, { uTurnLegs: [0] });
    const { answer, asked } = search({ left: [named, named], right: [over(BEHIND)] });
    expect(await answer).toEqual({ kind: 'none', checked: 3, tooLate: false });
    expect(asked).toHaveLength(3);
    // Without the name the line still shows a loop, which is asked for again and not refused.
    const unnamed = search({ left: [over(wide), over(NORTH)], right: [over(BEHIND)] });
    expect(await unnamed.answer).toMatchObject({ kind: 'found', route: over(NORTH) });
  });

  it('tells an outage from "no way round"', async () => {
    const down = new ProviderUnavailable('http_5xx');
    expect(await search({ left: [down], right: [over(BEHIND)] }).answer).toEqual({
      kind: 'failed',
      error: down,
    });
    expect(await search({ left: [down], right: [over(SOUTH)] }).answer).toMatchObject({
      kind: 'found',
    });
    expect(await search({ left: [null], right: [null] }).answer).toEqual({
      kind: 'none',
      checked: 0,
      tooLate: false,
    });
  });
});

describe('a trip with several stops', () => {
  /** To a stop on the street, and back along it. */
  const thereAndBack: Point[] = [
    [0, 0],
    [1000, 0],
    [0, 0],
  ];

  it('gives each leg that is closed its own point, and no other leg one', async () => {
    const [out, home]: Point[][] = [
      [
        [0, 0],
        [400, 0],
        [400, 300],
        [1000, 300],
        [1000, 0],
      ],
      [
        [1000, 0],
        [1000, 300],
        [400, 300],
        [400, 0],
        [0, 0],
      ],
    ];
    const round = routeOver([out ?? [], home ?? []]);
    const { answer, asked } = search(
      { left: [round], right: [round] },
      { ahead: thereAndBack, stopsM: [1000, 2000] },
    );
    expect(await answer).toMatchObject({ kind: 'found' });
    expect(asked[0]?.map(({ leg }) => leg)).toEqual([0, 1]);

    const once = search(
      { left: [round], right: [round] },
      {
        ahead: [
          [0, 500],
          [0, 0],
          [1000, 0],
        ],
        stopsM: [500, 1500],
      },
    );
    await once.answer;
    expect(once.asked[0]?.map(({ leg }) => leg)).toEqual([1]);
  });

  it('refuses a route whose second leg goes back through the closed part', async () => {
    const half = routeOver([
      [
        [0, 0],
        [400, 0],
        [400, 300],
        [1000, 300],
        [1000, 0],
      ],
      [
        [1000, 0],
        [0, 0],
      ],
    ]);
    const { answer } = search(
      { left: [half], right: [half] },
      { ahead: thereAndBack, stopsM: [1000, 2000] },
    );
    expect(await answer).toMatchObject({ kind: 'none', checked: 2 });
  });

  it('does not take the way back from a stop for a dead end', () => {
    const route = routeOver([
      [
        [0, 0],
        [400, 0],
        [400, 300],
        [1000, 300],
        [1000, 0],
      ],
      [
        [1000, 0],
        [1000, 300],
        [2000, 300],
      ],
    ]);
    const through = [{ leg: 0, point: at(700, 300) }];
    expect(judgeDetour(route, wayOf(route), { closed: CLOSED, through })).toEqual({ kind: 'good' });
  });
});
