// @vitest-environment jsdom
// The camera while a trip is planned: one slow move to the start, one to the start with the places
// that were found, and none once the user has moved the map. And which words have room there.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatLngPoint } from '@wayfinder/shared';
import { inRect, visibleMapRect, type Rect } from '../../src/map/mapInsets';
import { pixelOf, sameView, viewFor, wordRoom } from '../../src/map/planningCamera';
import { PlanningOverlay } from '../../src/map/PlanningOverlay';
import type { LiveMap, PlanningMapModel, ResultPin } from '../../src/map/planningMap';
import { AppShell } from '../../src/ui/AppShell';
import { MOTION_MS } from '../../src/ui/tokens';
import { cleanup, render } from '../ui/helpers';
import { fakeFrame } from './frame';

const SIZE = { width: 1456, height: 799 };
const map = vi.hoisted(() => ({
  view: { center: { lat: 47.5, lng: -52.8 }, zoom: 11 },
  type: 'VECTOR',
  div: null as HTMLElement | null,
  said: new Map<string, Set<() => void>>(),
  moves: 0,
  getZoom: () => map.view.zoom,
  getCenter: () => ({ lat: () => map.view.center.lat, lng: () => map.view.center.lng }),
  getProjection: () => undefined,
  getRenderingType: () => map.type,
  getDiv: () => map.div,
  moveCamera: (view: { center: { lat: number; lng: number }; zoom: number }) => {
    map.view = view;
    map.moves += 1;
  },
  fitBounds: vi.fn(),
  panTo: vi.fn(),
  addListener: (name: string, run: () => void) => {
    const runs = map.said.get(name) ?? new Set();
    map.said.set(name, runs.add(run));
    return { remove: () => runs.delete(run) };
  },
}));
vi.mock('@vis.gl/react-google-maps', async () =>
  (await import('./mapMock')).mapMock(undefined, () => map),
);

const START: LatLngPoint = { lat: 47.5738, lng: -52.7329 };
const HILL = { name: 'Signal Hill', position: { lat: 47.57, lng: -52.6819 } };
const MALL = { name: 'Avalon Mall', position: { lat: 47.5605, lng: -52.7541 } };
const FAR = { name: 'Far Mall', position: { lat: 46.5, lng: -53.9 } };

const model = (places: LiveMap['places'], extra: Partial<LiveMap> = {}): PlanningMapModel => ({
  routes: [],
  selected: 0,
  timeZone: '',
  origin: START,
  live: { startLabel: 'Start · Here', places, road: null, stops: [], comparing: false, ...extra },
});
const question = (places: LiveMap['places']): PlanningMapModel => ({
  routes: [],
  selected: 0,
  timeZone: '',
  origin: START,
  results: places.map((place, i): ResultPin => ({ ...place, number: i + 1 })),
});

/** What the frame measures. */
const PANEL = <div className="wf-planning-card" />;
let show: (next: PlanningMapModel | null) => void;
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(map, {
    view: { center: { lat: 47.5, lng: -52.8 }, zoom: 11 },
    type: 'VECTOR',
    moves: 0,
    div: Object.defineProperties(document.createElement('div'), {
      clientWidth: { value: SIZE.width },
      clientHeight: { value: SIZE.height },
    }),
  });
  map.said.clear();
  class LatLngBounds {
    extend() {}
  }
  vi.stubGlobal('google', { maps: { LatLngBounds } });
  fakeFrame({ topBarBottom: 65 });
  show = (next) =>
    void render(
      <AppShell layout="planning" panel={PANEL} map={next && <PlanningOverlay model={next} />} />,
    );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const at = (point: LatLngPoint) => pixelOf(point, map.view, SIZE);
/** Right of the panel and below the bar. */
const FREE: Rect = { left: 456, right: SIZE.width, top: 65, bottom: SIZE.height };

describe('viewFor', () => {
  const insets = { top: 100, right: 80, bottom: 60, left: 500 };
  const free = visibleMapRect(SIZE, insets);

  it('has every point in the free part, and no closer than a zoom of 15', () => {
    const points = [START, HILL.position, MALL.position, FAR.position];
    const view = viewFor(points, SIZE, insets)!;
    for (const point of points) {
      const { x, y } = pixelOf(point, view, SIZE);
      expect(
        inRect(
          { x, y },
          {
            left: free.left - 1,
            right: free.right + 1,
            top: free.top - 1,
            bottom: free.bottom + 1,
          },
        ),
      ).toBe(true);
    }
    const near = viewFor([START, { ...START, lat: START.lat + 1e-6 }], SIZE, insets);
    expect(near?.zoom).toBe(15);
  });

  it('has whole zooms for a raster map, and nothing without a point', () => {
    const view = viewFor([START, HILL.position], SIZE, insets, { whole: true });
    expect(Number.isInteger(view?.zoom)).toBe(true);
    expect(viewFor([], SIZE, insets)).toBeNull();
  });
});

describe('the camera', () => {
  it('moves slowly to the start, once, into the free part of the map', async () => {
    show(model([]));
    await wait(200);
    const early = map.view;
    await wait(MOTION_MS.toStart);
    expect(sameView(early, map.view)).toBe(false);
    expect(inRect(at(START), FREE)).toBe(true);
    const { moves } = map;
    await wait(5000);
    expect(map.moves).toBe(moves);
  });

  it('does not wait for that move when a place comes, and shows the start and all places', async () => {
    let setModel: (next: PlanningMapModel) => void = () => undefined;
    const { useState } = await import('react');
    const Screen = () => {
      const [now, set] = useState(model([]));
      setModel = set;
      return <AppShell layout="planning" panel={PANEL} map={<PlanningOverlay model={now} />} />;
    };
    render(<Screen />);
    await wait(300);
    act(() => setModel(model([HILL, MALL])));
    await wait(MOTION_MS.toPlaces + 50);
    for (const point of [START, HILL.position, MALL.position]) {
      expect(inRect(at(point), FREE)).toBe(true);
    }
    // The road and the stops move nothing.
    const { moves } = map;
    act(() =>
      setModel(model([HILL, MALL], { road: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', comparing: true })),
    );
    await wait(2000);
    expect(map.moves).toBe(moves);
    // The question about the same places leaves it there too.
    act(() => setModel(question([HILL, MALL])));
    await wait(2000);
    expect(map.moves).toBe(moves);
    expect(map.fitBounds).not.toHaveBeenCalled();
    // Other places have to be shown.
    act(() => setModel(question([HILL, FAR])));
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  it.each(['pointerdown', 'wheel', 'keydown'])(
    'stops at once for a %s on the map',
    async (name) => {
      show(model([]));
      await wait(300);
      act(() => void map.div?.dispatchEvent(new Event(name)));
      const { moves } = map;
      await wait(4000);
      expect(map.moves).toBe(moves);
    },
  );

  it('leaves the map alone after the user has moved it, also when a place comes', async () => {
    let setModel: (next: PlanningMapModel) => void = () => undefined;
    const { useState } = await import('react');
    const Screen = () => {
      const [now, set] = useState(model([]));
      setModel = set;
      return <AppShell layout="planning" panel={PANEL} map={<PlanningOverlay model={now} />} />;
    };
    render(<Screen />);
    await wait(300);
    act(() => {
      map.div?.dispatchEvent(new Event('pointerdown'));
      map.said.get('dragstart')?.forEach((run) => run());
    });
    const { moves } = map;
    act(() => setModel(model([HILL])));
    await wait(3000);
    expect(map.moves).toBe(moves);
    expect(document.querySelector('.wf-spot--destination')).not.toBeNull();
  });

  it('is there at once with reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    show(model([HILL]));
    expect(map.moves).toBe(1);
    expect(inRect(at(HILL.position), FREE)).toBe(true);
  });

  it('leaves the moves of a raster map to Google', async () => {
    map.type = 'RASTER';
    show(model([]));
    await wait(100);
    expect(map.panTo).toHaveBeenCalledTimes(1);
    expect(map.moves).toBe(0);
  });

  it('leaves no frame, timer or listener behind', async () => {
    show(model([HILL], { road: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' }));
    await wait(50);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
    expect([...map.said.values()].every((runs) => runs.size === 0)).toBe(true);
    const { moves } = map;
    await wait(3000);
    expect(map.moves).toBe(moves);
  });
});

describe('wordRoom', () => {
  const free: Rect = { left: 500, right: 1300, top: 100, bottom: 700 };
  const start = (x: number, y: number) => ({ at: { x, y }, label: 'Start · Memorial University' });
  const place = (x: number, y: number, name = 'Village Shopping Centre') => ({
    at: { x, y },
    name,
  });

  it('puts the label of the start on the right, and on the left when only that has room', () => {
    expect(wordRoom(start(700, 300), [], free).start?.side).toBe('right');
    expect(wordRoom(start(1290, 300), [], free).start?.side).toBe('left');
    // A pin just right of the start.
    expect(wordRoom(start(900, 300), [place(950, 290), place(700, 600)], free).start?.side).toBe(
      'left',
    );
  });

  it('gives a name its whole width only where nothing is near it', () => {
    const { names } = wordRoom(null, [place(700, 300), place(1000, 500)], free);
    expect(names).toEqual([160, 160]);
  });

  it('shares the space of two places in one line, and drops a name without room', () => {
    const [left, right] = wordRoom(null, [place(700, 300), place(800, 300)], free).names;
    expect(left).toBeLessThanOrEqual(100);
    expect(left).toBe(right);
    expect(wordRoom(null, [place(700, 300), place(730, 300)], free).names).toEqual([null, null]);
  });

  it('keeps the pill of the one destination on the map', () => {
    expect(wordRoom(null, [place(900, 300)], free).pill).toBe(180);
    const { pill } = wordRoom(null, [place(1300, 300)], free);
    expect(pill).toBeLessThan(180);
    expect(1300 + pill! / 2).toBeLessThanOrEqual(free.right + 62);
  });
});
