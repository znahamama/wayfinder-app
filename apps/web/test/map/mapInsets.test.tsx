// @vitest-environment jsdom
// How much of the map is free, and when the map is fitted to it again.
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MIN_FREE_PX,
  PLAIN_INSETS,
  inRect,
  insetsFor,
  safeInsets,
  visibleMapRect,
  startInsets,
  startSpots,
} from '../../src/map/mapInsets';
import { COMPOSER_CENTRED_FROM } from '../../src/ui/breakpoints';
import { PlanningOverlay } from '../../src/map/PlanningOverlay';
import type { PlanningMapModel } from '../../src/map/planningMap';
import { useMapInsets, type MapFrame, type ShellLayout } from '../../src/map/useMapFrame';
import { AppShell } from '../../src/ui/AppShell';
import { mappedAlternatives } from '../fixtures/increment2';
import { cleanup, render } from '../ui/helpers';
import { fakeFrame, type Boxes } from './frame';

const map = vi.hoisted(() => ({
  said: new Map<string, (() => void)[]>(),
  div: null as HTMLElement | null,
  zoom: 0,
  fitBounds: vi.fn(),
  panTo: vi.fn(),
  getZoom: () => map.zoom,
  getCenter: () => ({ x: 0, y: 0 }),
  getProjection: () => ({
    fromLatLngToPoint: (at: { lat?: number; lng?: number }) => ({
      x: at.lng ?? 0,
      y: -(at.lat ?? 0),
    }),
    fromPointToLatLng: (at: { x: number; y: number }) => at,
  }),
  getDiv: () => map.div,
  addListener: (name: string, run: () => void) => {
    map.said.set(name, [...(map.said.get(name) ?? []), run]);
    return { remove: () => map.said.delete(name) };
  },
}));
vi.mock('@vis.gl/react-google-maps', async () =>
  (await import('./mapMock')).mapMock(undefined, () => map),
);
const say = (name: string) => act(() => map.said.get(name)?.forEach((run) => run()));

beforeEach(() => {
  vi.useFakeTimers();
  map.div = Object.defineProperties(document.createElement('div'), {
    clientWidth: { value: 1456 },
    clientHeight: { value: 799 },
  });
  class LatLngBounds {
    extend() {}
  }
  class Point {
    constructor(
      readonly x: number,
      readonly y: number,
    ) {}
  }
  vi.stubGlobal('google', { maps: { LatLngBounds, Point } });
});
afterEach(() => {
  cleanup();
  map.said.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('the insets', () => {
  it.each([
    ['desktop', 'shown', { top: 140, right: 48, bottom: 104, left: 504 }],
    ['desktop', 'planning', { top: 204, right: 96, bottom: 96, left: 552 }],
    ['tablet', 'shown', { top: 136, right: 40, bottom: 96, left: 496 }],
    ['tablet', 'planning', { top: 200, right: 72, bottom: 88, left: 528 }],
  ] as const)('on a %s, %s, follow the panel and the bar', (band, scene, expected) => {
    expect(insetsFor(band, scene, { panelRight: 456, topBarBottom: 100 })).toEqual(expected);
  });

  it.each([
    ['desktop', { top: 96, right: 48, bottom: 72, left: 504 }],
    ['tablet', { top: 88, right: 40, bottom: 64, left: 496 }],
  ] as const)('on a %s, for a trip, have no bar to keep clear of', (band, expected) => {
    expect(insetsFor(band, 'shown', { panelRight: 456, topBarBottom: 0 })).toEqual(expected);
  });

  it('are the plain ones when they would leave too little of the map', () => {
    const insets = { top: 96, right: 48, bottom: 72, left: 504 };
    const least = { width: 552 + MIN_FREE_PX, height: 168 + MIN_FREE_PX };
    expect(safeInsets(insets, least)).toBe(insets);
    expect(safeInsets(insets, { ...least, width: least.width - 1 })).toEqual(PLAIN_INSETS);
    expect(safeInsets(insets, { ...least, height: least.height - 1 })).toEqual(PLAIN_INSETS);
  });

  describe('on Start', () => {
    /** The card is 760 px wide, in the middle or 20 px from the left. */
    const card = (width: number, top: number, bottom: number, left = (width - 760) / 2) => ({
      left,
      top,
      right: left + 760,
      bottom,
    });
    const at = (width: number, height: number, bottom: number, left?: number) =>
      startInsets(width < 1024 ? 'tablet' : 'desktop', card(width, 84, bottom, left), {
        width,
        height,
      });

    it.each([
      ['right of the card', at(1456, 799, 735), { top: 88, right: 48, bottom: 96, left: 1156 }],
      [
        'right of a short one too',
        at(1456, 999, 400),
        { top: 88, right: 48, bottom: 96, left: 1156 },
      ],
      ['below it on a tablet', at(768, 996, 508), { top: 540, right: 40, bottom: 88, left: 40 }],
      ['plain where nothing is free', at(768, 996, 932), PLAIN_INSETS],
    ])('are %s', (_, insets, expected) => expect(insets).toEqual(expected));

    it('need the card on the left below the width in the styles', () => {
      const from = COMPOSER_CENTRED_FROM;
      expect(at(from, 772, 700)).not.toEqual(PLAIN_INSETS);
      expect(at(from - 1, 772, 700)).toEqual(PLAIN_INSETS);
      expect(at(from - 1, 772, 700, 20)).not.toEqual(PLAIN_INSETS);
      expect(at(1024, 740, 700, 20)).toMatchObject({ left: 828 });
    });

    // The sizes are those of the card with a start, as measured in Chrome.
    it.each([
      ['1456 x 827', 1456, 799, 183, 616],
      ['1280 x 720', 1280, 692, 130, 563],
      ['1280 x 600', 1280, 572, 72, 491],
      ['1024 x 768', 1024, 740, 154, 587],
      ['768 x 1024', 768, 996, 282, 715],
      ['1024 x 768 with a card as tall as it gets', 1024, 740, 84, 676],
    ])(
      'leave a place where all of the start marker is seen: %s',
      (_, width, height, top, bottom) => {
        const covered = card(width, top, bottom);
        const spots = startSpots(covered, { width, height });
        expect(spots.length).toBeGreaterThan(0);
        for (const spot of spots) {
          for (const x of [spot.left, spot.right]) {
            for (const y of [spot.top, spot.bottom]) {
              // The marker is up to 76 px wide and 30 px high, with its point in the middle.
              const seen = { left: x - 38, right: x + 38, top: y - 15, bottom: y + 15 };
              expect(seen.left >= 0 && seen.right <= width && seen.bottom <= height - 40).toBe(
                true,
              );
              expect(
                seen.left >= covered.right ||
                  seen.right <= covered.left ||
                  seen.top >= covered.bottom ||
                  seen.bottom <= covered.top,
              ).toBe(true);
            }
          }
        }
      },
    );
  });

  it.each([
    ['1440 x 810', 1440, 810, [420, 113, 1020, 621]],
    ['1920 x 993', 1920, 993, [620, 170, 1300, 713]],
    ['a width that is not even', 1441, 810, [420.5, 113, 1020.5, 621]],
  ] as const)(
    'have the right side first when both are equally free: %s',
    (_, width, height, box) => {
      const [left, top, right, bottom] = box;
      const spots = startSpots({ left, top, right, bottom }, { width, height });
      expect(spots[0]?.left).toBeGreaterThan(right);
      // More room on the left still wins.
      const moved = { left: left + 200, top, right: right + 200, bottom };
      expect(startSpots(moved, { width, height })[0]?.right).toBeLessThan(left + 200);
    },
  );

  // The title with the card and the examples, and the facts, as measured in Chromium.
  it.each([
    ['1440 x 810', 1440, 810, [440, 124, 1000, 632], 726],
    ['1920 x 993', 1920, 993, [620, 183, 1300, 726], 909],
    ['1024 x 768', 1024, 768, [232, 107, 792, 615], 684],
    ['768 x 1024', 768, 1024, [104, 198, 664, 706], 912],
  ] as const)(
    'keep the start marker off the title and the facts: %s',
    (_, width, height, box, facts) => {
      const [left, top, right, bottom] = box;
      const spots = startSpots({ left, top, right, bottom, factsTop: facts }, { width, height });
      expect(spots.length).toBeGreaterThan(0);
      for (const spot of spots) {
        expect(spot.bottom + 15).toBeLessThanOrEqual(facts);
        const beside = spot.right + 38 <= left || spot.left - 38 >= right;
        expect(beside || spot.top - 15 >= bottom || spot.bottom + 15 <= top).toBe(true);
      }
    },
  );

  it('leave a rectangle of the map', () => {
    const rect = visibleMapRect(
      { width: 1456, height: 799 },
      { top: 96, right: 48, bottom: 72, left: 504 },
    );
    expect(rect).toEqual({ left: 504, top: 96, right: 1408, bottom: 727 });
    expect(inRect({ x: 504, y: 727 }, rect)).toBe(true);
    expect(inRect({ x: 503, y: 400 }, rect)).toBe(false);
    expect(inRect({ x: 900, y: 728 }, rect)).toBe(false);
  });

  let frame: MapFrame | null = null;
  function Read() {
    frame = useMapInsets();
    return null;
  }
  it.each<[string, ShellLayout, Partial<Boxes>, object, object]>([
    ['a wide desktop', 'floating', {}, { left: 504, top: 96 }, { left: 488, top: 80 }],
    [
      'a tablet',
      'floating',
      { window: 768, map: { width: 768, height: 996 }, panelRight: 372 },
      { left: 412, top: 88, right: 40, bottom: 64 },
      { left: 396, top: 72 },
    ],
    [
      'a phone, as before',
      'floating',
      { window: 390, map: { width: 390, height: 338 }, panelRight: 390 },
      PLAIN_INSETS,
      { left: 8, top: 8 },
    ],
    ['a panel beside the map, as before', 'beside', {}, PLAIN_INSETS, { left: 8, top: 8 }],
  ])('are measured on the page: %s', (_, layout, boxes, fit, callout) => {
    fakeFrame(boxes);
    render(<AppShell layout={layout} panel={null} map={<Read />} />);
    expect(frame?.insets('shown')).toMatchObject(fit);
    expect(frame?.calloutInsets()).toMatchObject(callout);
  });
});

const answer = mappedAlternatives();
const routes = [answer, ...answer.alternatives].map((variant) => ({
  key: variant.proposalId,
  encodedPolyline: variant.route.encodedPolyline,
  waypoints: variant.route.waypoints,
  arrivalIso: variant.timing.arrivalIso,
}));
const planned: PlanningMapModel = {
  routes,
  selected: 0,
  timeZone: answer.timeZone,
  onSelect: () => undefined,
};

describe('fitting again', () => {
  let show: (layout: ShellLayout, model?: PlanningMapModel | null) => void;
  function Shell() {
    const [[layout, model], set] = useState<[ShellLayout, PlanningMapModel | null]>([
      'floating',
      planned,
    ]);
    show = (next, what = planned) => act(() => set([next, what]));
    return (
      <AppShell
        layout={layout}
        panel={<div className="wf-planning-card" />}
        map={model && <PlanningOverlay model={model} />}
      />
    );
  }
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const lefts = () =>
    map.fitBounds.mock.calls.map(([, padding]) => (padding as { left: number }).left);
  /** The first fit has ended. */
  function open(boxes: Partial<Boxes> = {}) {
    const page = fakeFrame(boxes);
    render(<Shell />);
    say('idle');
    wait(1_000);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    return page;
  }

  it('happens once, 150 ms after the panel has its new width', () => {
    const page = open();
    expect(lefts()).toEqual([504]);
    page.set({ window: 1200, map: { width: 1200, height: 799 }, panelRight: 420 });
    wait(100);
    page.set({ panelRight: 416 });
    wait(149);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    wait(1);
    expect(lefts()).toEqual([504, 464]);
    wait(5_000);
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });

  it('happens when the panel goes away and when it comes back', () => {
    open();
    show('beside');
    wait(150);
    show('floating');
    wait(150);
    expect(lefts()).toEqual([504, 48, 504]);
  });

  it('does not happen for History over the plans, whose panel is 4 px narrower', () => {
    const page = open();
    show('planning');
    page.set({ panelRight: 460 });
    wait(1_000);
    show('floating');
    page.set({ panelRight: 456 });
    wait(1_000);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('happens when only the height changes, as with the status bar of development', () => {
    const page = open();
    page.set({ map: { width: 1456, height: 827 } });
    wait(150);
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });

  it('does not happen when nothing has changed, or for another plan', () => {
    const page = open();
    page.set({});
    show('floating', { ...planned, selected: 1 });
    wait(1_000);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  const wheel = () => act(() => void map.div?.dispatchEvent(new WheelEvent('wheel')));
  const key = (name: string) =>
    act(() => void map.div?.dispatchEvent(new KeyboardEvent('keydown', { key: name })));
  it.each([
    ['dragged it', () => say('dragstart')],
    ["zoomed with Google's buttons", () => say('zoom_changed')],
    ['zoomed with the wheel', wheel],
    ['moved it with the keyboard', () => key('ArrowLeft')],
  ])('does not happen after the user has %s, until the next answer', (_, move) => {
    const page = open();
    move();
    page.set({ panelRight: 416 });
    wait(150);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    show('floating', { ...planned, routes: routes.slice(1) });
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
    say('idle');
    page.set({ panelRight: 456 });
    wait(150);
    expect(map.fitBounds).toHaveBeenCalledTimes(3);
  });

  it('is not stopped by the zoom of a fit, or by the Tab key', () => {
    const page = fakeFrame();
    render(<Shell />);
    say('zoom_changed'); // before the fit has ended
    say('idle');
    key('Tab');
    page.set({ panelRight: 416 });
    wait(150);
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });
});

describe('the start alone', () => {
  const at = (x: number, y: number): PlanningMapModel => ({
    routes: [],
    selected: 0,
    timeZone: '',
    origin: { lat: -y, lng: x },
  });
  const show = (model: PlanningMapModel) => {
    fakeFrame({ topBarBottom: 100 });
    render(<AppShell layout="floating" panel={null} map={<PlanningOverlay model={model} />} />);
  };

  it('moves nothing when it is in the free part of the map', () => {
    show(at(100, 100));
    expect(map.panTo).not.toHaveBeenCalled();
  });

  it('goes to the middle of the free part when the panel would cover it', () => {
    show(at(-500, 0));
    // Free: 552 to 1360 and 104 to 703. Its middle is 228 px right of the map's and 4 px below it.
    expect(map.panTo.mock.calls).toEqual([[{ x: -728, y: -4 }]]);
    expect(map.fitBounds).not.toHaveBeenCalled();
  });
});
