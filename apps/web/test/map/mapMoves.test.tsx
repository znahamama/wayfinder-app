// @vitest-environment jsdom
// How the planning overlay moves the map: it fits what is shown once, and makes room for a callout
// once for each click, never again after the user has dragged the map.
import { act, StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlanningOverlay } from '../../src/map/PlanningOverlay';
import type { PlanningMapModel, StopFocus } from '../../src/map/planningMap';
import { locatedClarification, mappedPlan } from '../fixtures/increment2';
import { cleanup, render } from '../ui/helpers';
import { marker } from './mapMock';

const map = vi.hoisted(() => ({
  panBy: vi.fn(),
  panTo: vi.fn(),
  fitBounds: vi.fn(),
  setCenter: vi.fn(),
  getCenter: () => ({ x: 100, y: 100 }),
  getZoom: () => 2,
  getProjection: () => ({
    fromLatLngToPoint: (at: unknown) => at,
    fromPointToLatLng: (at: unknown) => at,
  }),
  addListener: () => ({ remove: () => undefined }),
  div: null as HTMLElement | null,
  getDiv: () => {
    map.div ??= Object.assign(document.createElement('div'), {
      getBoundingClientRect: () => ({ left: 0, right: 390, top: 0, bottom: 300 }),
    });
    return map.div;
  },
}));
vi.mock('@vis.gl/react-google-maps', async () =>
  (await import('./mapMock')).mapMock(undefined, () => map),
);

beforeEach(() => {
  class LatLngBounds {
    points: unknown[] = [];
    extend(point: unknown) {
      this.points.push(point);
    }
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
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A stop of 32 px with this middle, and its callout of 100 x 70 px. */
const stopAt = (x: number, y: number) =>
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches('.wf-callout')
      ? new DOMRect(0, 0, 100, 70)
      : new DOMRect(x - 16, y - 16, 32, 32);
  });
const sides = () =>
  [...(document.querySelector('.wf-callout')?.classList ?? [])].filter((c) => c !== 'wf-callout');

const plan = mappedPlan();
let redraw: () => void = () => undefined;
function Planned() {
  const [focus, setFocus] = useState<StopFocus | null>(null);
  const [, setDrawn] = useState(0);
  redraw = () => setDrawn((n) => n + 1);
  const model: PlanningMapModel = {
    routes: [
      {
        key: 'p',
        encodedPolyline: plan.route.encodedPolyline,
        waypoints: plan.route.waypoints,
        arrivalIso: plan.timing.arrivalIso,
        departIso: plan.timing.departIso,
        stops: plan.stops.slice(0, -1),
      },
    ],
    selected: 0,
    timeZone: plan.timeZone,
    focus,
    onStop: (index) => setFocus({ pinned: { index }, hovered: null }),
  };
  return <PlanningOverlay model={model} />;
}
/** As main.tsx renders it: effects of a new component run twice. */
const show = () =>
  render(
    <StrictMode>
      <Planned />
    </StrictMode>,
  );

it('makes room for a cut-off callout once per click', () => {
  // Past the right edge: also to the left of the stop there is not enough room.
  stopAt(400, 150);
  show();
  map.fitBounds.mockClear();
  act(() => marker('Stop 1').click());
  expect(map.panBy.mock.calls).toEqual([[34, 0]]);
  // The user drags the map, and the overlay draws again.
  act(redraw);
  expect(map.panBy).toHaveBeenCalledTimes(1);
  act(() => marker('Stop 1').click());
  expect(map.panBy).toHaveBeenCalledTimes(2);
  expect(map.fitBounds).not.toHaveBeenCalled();
});

it.each([
  ['above the stop', 195, 150, []],
  ['to the left at the right edge', 360, 150, ['wf-callout--left']],
  ['to the right at the left edge', 30, 150, ['wf-callout--right']],
  ['below at the top', 195, 40, ['wf-callout--below']],
  ['in a corner', 30, 40, ['wf-callout--right', 'wf-callout--below']],
])('leaves the map alone when the callout has room: %s', (_, x, y, opened) => {
  stopAt(x, y);
  show();
  act(() => marker('Stop 1').click());
  expect(sides()).toEqual(opened);
  expect(map.panBy).not.toHaveBeenCalled();
});

it('moves at once, without animation, when the user asked for less motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  stopAt(195, -48); // above the map: opened below it, 40 px are missing
  show();
  act(() => marker('Stop 1').click());
  expect(map.panBy).not.toHaveBeenCalled();
  expect(map.setCenter.mock.calls).toEqual([[{ x: 100, y: 90 }]]);
});

it('fits the start and every located result with room on every side, once', () => {
  const results = locatedClarification().options.flatMap(({ name, location }, i) =>
    location ? [{ number: i + 1, name, position: location }] : [],
  );
  const origin = { lat: 47.6, lng: -52.7 };
  const draw = (activeResult: number | null): PlanningMapModel => ({
    routes: [],
    selected: 0,
    timeZone: '',
    origin,
    results,
    activeResult,
  });
  let highlight: (n: number) => void = () => undefined;
  function Asked() {
    const [active, setActive] = useState<number | null>(null);
    highlight = setActive;
    return <PlanningOverlay model={draw(active)} />;
  }
  render(<Asked />);
  act(() => highlight(3));
  expect(map.fitBounds).toHaveBeenCalledTimes(1);
  expect(map.fitBounds).toHaveBeenCalledWith(
    { points: [origin, ...results.map(({ position }) => position)] },
    { top: 48, right: 48, bottom: 48, left: 48 },
  );
  cleanup();
  render(<PlanningOverlay model={{ ...draw(null), results: [] }} />);
  expect(map.panTo).toHaveBeenCalledWith(origin);
});
