// @vitest-environment jsdom
// The trip map while driving: the grey road, the glide and the camera. The fakes stand for Google's
// objects and keep what is written to them.
import { act, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exactHaversineMeters, type LatLngPoint } from '@wayfinder/shared';
import { PLAIN_INSETS } from '../../src/map/mapInsets';
import { MapFrameContext, type MapFrame } from '../../src/map/useMapFrame';
import { NavigationOverlay, type NavigationMapData } from '../../src/NavigationOverlay';
import { GpsSimulator } from '../../src/gpsSimulator';
import { forgetRoad } from '../../src/trip/drivenRoad';
import { STREET_ZOOM, turnBetween } from '../../src/trip/drivingView';
import { pointAt, trackOf } from '../../src/trip/routeProgress';
import { COLOR } from '../../src/ui/tokens';
import { cleanup, css, render, rule } from '../ui/helpers';
import { at, encode, fixAt, metres, outAndBack, roadOf } from './tripMapHelpers';

interface Written {
  /** What useMap gives. */
  map: unknown;
  renders: number;
  lines: Map<string, { path: LatLngPoint[]; writes: number }>;
  dot: { position: LatLngPoint };
}
const google = vi.hoisted((): Written => ({
  map: null,
  renders: 0,
  lines: new Map(),
  dot: { position: { lat: 0, lng: 0 } },
}));
vi.mock('@vis.gl/react-google-maps', () => ({
  useMap: () => google.map,
  Polyline: (props: { path: LatLngPoint[]; strokeColor: string; ref?: Ref<object> }) => {
    google.renders += 1;
    const line = { path: props.path, writes: 0 };
    useImperativeHandle(
      props.ref,
      () => {
        google.lines.set(props.strokeColor, line);
        return {
          setPath: (path: LatLngPoint[]) => {
            line.path = path;
            line.writes += 1;
          },
        };
      },
      [],
    );
    return <i data-line={props.strokeColor} data-ends={JSON.stringify(props.path.at(-1))} />;
  },
  AdvancedMarker: (props: { title: string; children: ReactNode; ref?: Ref<object> }) => {
    useImperativeHandle(props.ref, () => google.dot, []);
    return <div data-marker={props.title}>{props.children}</div>;
  },
}));

type Listener = () => void;
function fakeMap() {
  const listeners = new Map<string, Set<Listener>>();
  const state = { centre: { lat: 0, lng: 0 }, zoom: 12, heading: 0, tilt: 0, type: 'RASTER' };
  const div = document.createElement('div');
  document.body.append(div);
  const fire = (name: string) => act(() => listeners.get(name)?.forEach((run) => run()));
  return {
    state,
    div,
    fire,
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    fitBounds: vi.fn(),
    moveCamera: vi.fn(
      (to: { center?: LatLngPoint; zoom?: number; heading?: number; tilt?: number }) => {
        if (to.center) state.centre = to.center;
        if (to.zoom !== undefined) state.zoom = to.zoom;
        // Google says it during the call.
        for (const name of ['heading', 'tilt'] as const) {
          const [before, now] = [state[name], to[name] ?? state[name]];
          state[name] = now;
          if (now !== before) listeners.get(`${name}_changed`)?.forEach((run) => run());
        }
      },
    ),
    getHeading: () => state.heading,
    getTilt: () => state.tilt,
    getRenderingType: () => state.type,
    getZoom: () => state.zoom,
    getCenter: () => {
      const { lat, lng } = state.centre;
      return {
        lat: () => lat,
        lng: () => lng,
        equals: (o: { lat: () => number; lng: () => number }) => o.lat() === lat && o.lng() === lng,
      };
    },
    getDiv: () => div,
    addListener: (name: string, run: Listener) => {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set.add(run));
      return { remove: () => set.delete(run) };
    },
  };
}

let map: ReturnType<typeof fakeMap>;
let calm = false;
beforeEach(() => {
  vi.useFakeTimers();
  map = fakeMap();
  google.map = map;
  google.renders = 0;
  google.lines.clear();
  calm = false;
  vi.stubGlobal('matchMedia', () => ({ matches: calm }));
  vi.stubGlobal('google', {
    maps: {
      LatLngBounds: class {
        points: LatLngPoint[] = [];
        extend(point: LatLngPoint) {
          this.points.push(point);
        }
      },
    },
  });
});
afterEach(() => {
  leave();
  forgetRoad('t');
  map.div.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const { path, station, destination } = outAndBack();
const route = roadOf(1, path, [station, destination]);
type TripNews = NonNullable<NavigationMapData['trip']>;
const data = (
  position: NavigationMapData['position'],
  trip: Partial<TripNews> = {},
  on: NavigationMapData['route'] = route,
): NavigationMapData => ({
  route: on,
  position,
  trip: { id: 't', nextSeq: 0, arrived: false, offRoute: false, over: false, ...trip },
});
let shown: HTMLElement;
/** What floats over the map. Null: nothing. */
let frame: MapFrame | null = null;
let update: ((next: NavigationMapData) => void) | null = null;
function Trip({ first }: { first: NavigationMapData }) {
  const [now, setNow] = useState(first);
  update = setNow;
  const overlay = <NavigationOverlay navigation={now} />;
  return frame ? <MapFrameContext value={frame}>{overlay}</MapFrameContext> : overlay;
}
/** The same map again, with what is new. */
const show = (next: NavigationMapData) => {
  if (update) return act(() => update?.(next));
  shown = render(<Trip first={next} />);
  document.body.append(map.div);
};
const leave = () => {
  cleanup();
  frame = null;
  update = null;
};
const pass = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const dot = () => metres(google.dot.position);
const green = () => google.lines.get(COLOR.accent)?.path ?? [];
const grey = () => google.lines.get(COLOR.placeholder)?.path ?? [];
const button = () => shown.querySelector<HTMLButtonElement>('.wf-map-button');
const press = () => act(() => button()?.click());
const arrow = () => shown.querySelector<HTMLElement>('.wf-pin-arrow');
/** A glide goes on for a moment after the next position is due, and has ended after this time. */
const GLIDE_MS = 5_000;
/** Drives, and lets each glide end. */
const drive = (...points: [number, number][]) => {
  for (const [east, north] of points) {
    show(data(fixAt(east, north)));
    pass(GLIDE_MS);
  }
};

describe('the glide', () => {
  it('moves the dot, the split and the camera together', () => {
    drive([0, 0], [100, 0]);
    show(data(fixAt(200, 0)));
    expect(dot().east).toBeCloseTo(100, 0);
    pass(2_500);
    expect(dot().east).toBeGreaterThan(145);
    expect(dot().east).toBeLessThan(160);
    for (const place of [grey().at(-1), green()[0], map.state.centre]) {
      expect(exactHaversineMeters(place ?? at(0, 0), google.dot.position)).toBeLessThan(1);
    }
    pass(2_500);
    expect(dot().east).toBeCloseTo(200, 0);
    expect(metres(green()[0] ?? at(0, 0)).east).toBeCloseTo(200, 0);
  });

  it('takes the bend of the road', () => {
    drive([400, 0], [480, 0]);
    show(data(fixAt(500, 60)));
    for (let i = 0; i < 48; i++) {
      pass(100);
      const { east, north } = dot();
      expect(Math.min(Math.abs(north), Math.abs(east - 500))).toBeLessThan(1);
    }
  });

  it('renders nothing between two positions, and no frame is left when it ends', () => {
    drive([0, 0], [100, 0]);
    show(data(fixAt(200, 0)));
    const renders = google.renders;
    const writes = google.lines.get(COLOR.accent)?.writes ?? 0;
    const page = vi.fn();
    const watch = new MutationObserver(page);
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    pass(1_000);
    expect(google.renders).toBe(renders);
    expect(google.lines.get(COLOR.accent)?.writes).toBeGreaterThan(writes + 20);
    expect(watch.takeRecords()).toEqual([]);
    watch.disconnect();
    pass(4_500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('catches up with an arrival in about a second, without a jump', () => {
    drive([500, 0], [500, 100]);
    show(data(fixAt(500, 290), { arrived: true }));
    let before = dot().north;
    for (let ms = 0; ms < 1_000; ms += 100) {
      pass(100);
      expect(dot().north - before).toBeLessThan(45); // 190 m in a second, and not in 0.3 s
      before = dot().north;
    }
    pass(100);
    expect(dot().north).toBeCloseTo(290, 0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['a reroute', () => data(fixAt(500, 140), {}, roadOf(2, [at(500, 140), at(900, 140)]))],
    ['going off the route', () => data(fixAt(500, 140), { offRoute: true })],
  ])('does not hurry or stop on %s: the car is still on its way', (_, next) => {
    drive([500, 0], [500, 60]);
    show(data(fixAt(500, 100)));
    pass(3_000);
    show(next());
    let before = dot().north;
    for (let ms = 0; ms < 3_500; ms += 250) {
      pass(250);
      expect(dot().north - before).toBeGreaterThan(1.5);
      expect(dot().north - before).toBeLessThan(5);
      before = dot().north;
    }
    pass(1_500);
    expect(dot().north).toBeCloseTo(140, 0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hurries a glide that is under way when only the arrival is new', () => {
    drive([500, 0], [500, 100]);
    show(data(fixAt(500, 200)));
    pass(300);
    show(data(fixAt(500, 200), { arrived: true }));
    expect(dot().north).toBeLessThan(120);
    pass(1_020);
    expect(dot().north).toBeCloseTo(200, 0);
  });

  it('never stops between positions that come every 3 s, 0.1 to 0.8 s late', () => {
    // 14 m/s. The answers have these delays, in milliseconds.
    const delays = [100, 800, 300, 100, 700, 800, 100, 500, 100, 800];
    /** Five whole frames. Otherwise one part has more frames than the next, and seems faster. */
    const PART_MS = 80;
    show(data(fixAt(0, 0)));
    let [now, known, before] = [0, 0, 0];
    const speeds: number[] = [];
    const until = (ms: number) => {
      for (; now < ms; now += PART_MS) {
        pass(PART_MS);
        const { east } = dot();
        expect(east).toBeGreaterThanOrEqual(before - 0.01);
        expect(east).toBeLessThanOrEqual(known + 0.01); // never where nobody has seen it
        speeds.push((east - before) / (PART_MS / 1000));
        before = east;
      }
    };
    delays.forEach((delay, i) => {
      until((i + 1) * 3_000 + delay);
      known = (i + 1) * 42;
      show(data(fixAt(known, 0)));
    });
    // From 2 s after the first movement to the last position.
    const moving = speeds.slice(Math.ceil((3_100 + 2_000) / PART_MS));
    expect(Math.min(...moving)).toBeGreaterThan(9);
    expect(Math.max(...moving)).toBeLessThan(18);
    // No new one comes: it slows down over a second, and stands at the last one.
    const ending = speeds.length;
    until(now + 5_000);
    speeds.slice(ending).forEach((speed, i) => {
      expect(Math.abs(speed - (speeds[ending + i - 1] ?? 0))).toBeLessThan(2);
    });
    expect(dot().east).toBeCloseTo(known, 1);
    expect(speeds.at(-1)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('goes to the real position on a wrong turn, while the split stays', () => {
    drive([100, 0], [200, 0]);
    show(data(fixAt(200, 150)));
    pass(2_500);
    expect(dot().north).toBeGreaterThan(65);
    expect(dot().north).toBeLessThan(90);
    pass(2_500);
    expect(dot().north).toBeCloseTo(150, 0);
    expect(metres(grey().at(-1) ?? at(0, 0)).east).toBeCloseTo(200, 0);
  });

  it('moves at once with reduced motion', () => {
    calm = true;
    show(data(fixAt(0, 0)));
    show(data(fixAt(100, 0)));
    expect(dot().east).toBeCloseTo(100, 0);
    expect(metres(map.state.centre).east).toBeCloseTo(100, 0);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('with the car of the simulator', () => {
    let car: GpsSimulator;
    const driven = (playing: boolean, next = data(fixAt(0, 0))) =>
      show({ ...next, drive: { car, playing } });
    /** Play and Pause, as the button does it. */
    const play = (next?: NavigationMapData) => {
      car.play(performance.now());
      driven(true, next);
    };
    const pause = (next?: NavigationMapData) => {
      car.pause(performance.now());
      driven(false, next);
    };
    beforeEach(() => {
      car = new GpsSimulator(at(0, 0));
      car.follow(route);
    });

    it('draws it where the simulator is, for every frame, and not where the last answer was', () => {
      driven(false);
      play();
      pass(5_000);
      expect(dot().east).toBeGreaterThan(60);
      const before = dot().east;
      // An answer: older than what is on the map, and nothing moves back to it.
      play(data(fixAt(42, 0)));
      expect(dot().east).toBeGreaterThanOrEqual(before);
      expect(dot().east - before).toBeLessThan(0.3); // less than one frame further
      pass(1_000);
      expect(dot().east - before).toBeGreaterThan(13);
      expect(dot().east - before).toBeLessThan(15);
      for (const place of [grey().at(-1), green()[0], map.state.centre]) {
        expect(exactHaversineMeters(place ?? at(9, 9), google.dot.position)).toBeLessThan(0.1);
      }
    });

    it('stops at once on Pause, with the split and the camera, and no frame is left', () => {
      driven(false);
      play();
      pass(5_000);
      const before = dot().east;
      pause();
      pass(200);
      const stopped = dot().east;
      expect(stopped - before).toBeLessThan(3);
      expect(vi.getTimerCount()).toBe(0);
      const moves = map.moveCamera.mock.calls.length;
      pass(5_000);
      expect(dot().east).toBe(stopped);
      expect(map.moveCamera.mock.calls.length).toBe(moves);
      expect(exactHaversineMeters(green()[0] ?? at(9, 9), google.dot.position)).toBeLessThan(0.1);
    });

    it('goes on from there on Play, at once and gently', () => {
      driven(false);
      play();
      pass(5_000);
      pause();
      pass(60_000);
      const before = dot().east;
      play();
      pass(200);
      const eased = dot().east - before;
      expect(eased).toBeGreaterThan(0.1);
      expect(eased).toBeLessThan(1);
      pass(1_000);
      expect(dot().east - before).toBeGreaterThan(7);
      expect(dot().east - before).toBeLessThan(14);
    });

    it('stays where it is when an answer, an arrival or a new route comes during a pause', () => {
      driven(false);
      play();
      pass(5_000);
      pause();
      pass(1_000);
      const before = dot().east;
      driven(false, data(fixAt(42, 0)));
      driven(false, data(fixAt(42, 0), { arrived: true }));
      const other = roadOf(2, [at(42, 0), at(500, 0), at(500, 900)]);
      car.follow(other);
      driven(false, data(fixAt(42, 0), { nextSeq: 0 }, other));
      pass(1_000);
      expect(dot().east).toBeCloseTo(before, 3);
      // The new route is on the map, and is split at the car.
      expect(metres(green()[0] ?? at(0, 0)).east).toBeCloseTo(before, 0);
      expect(metres(green().at(-1) ?? at(0, 0)).north).toBeCloseTo(900, 0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stands at the stop, never beyond it, also when the arrival is known later', () => {
      car.speed = 10;
      driven(false);
      play();
      let furthest = 0;
      for (let ms = 0; ms < 15_000; ms += 100) {
        pass(100);
        furthest = Math.max(furthest, dot().north);
      }
      expect(furthest).toBeLessThan(300.1);
      // The points of a drawn route are rounded to about a metre.
      const stopped = google.dot.position;
      expect(exactHaversineMeters(stopped, station)).toBeLessThan(1);
      play(data(fixAt(500, 290), { arrived: true }));
      pass(2_000);
      expect(google.dot.position).toEqual(stopped);
    });

    it('moves only with the answers under reduced motion', () => {
      calm = true;
      driven(false);
      play();
      pass(5_000);
      expect(dot().east).toBeCloseTo(0, 3);
      play(data(fixAt(42, 0)));
      expect(dot().east).toBeCloseTo(42, 1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('leaves no frame, timer or listener behind', () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    drive([0, 0]);
    show(data(fixAt(100, 0)));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    expect(map.count()).toBe(7);
    leave();
    expect(vi.getTimerCount()).toBe(0);
    expect(map.count()).toBe(0);
    expect(removed.mock.calls.map(([name]) => name)).toEqual(
      expect.arrayContaining(['pointerup', 'pointercancel']),
    );
    const moves = map.moveCamera.mock.calls.length;
    vi.advanceTimersByTime(3_000);
    expect(map.moveCamera).toHaveBeenCalledTimes(moves);
  });
});

describe('the road driven', () => {
  const lines = (colour: string) => shown.querySelectorAll(`[data-line="${colour}"]`);

  it('goes at the moment the new route after a wrong turn appears', () => {
    drive([100, 0], [300, 0]);
    show(data(fixAt(300, 100), { offRoute: true }));
    expect(lines(COLOR.placeholder)).toHaveLength(1);
    show(data(fixAt(300, 100), {}, roadOf(2, [at(300, 100), at(300, 900)])));
    expect(lines(COLOR.placeholder)).toHaveLength(0);
    expect(lines(COLOR.accent)).toHaveLength(1);
  });

  it('stays after Continue at a stop, and is gone when the trip is over', () => {
    const onward = roadOf(2, [at(300, 0), at(300, 900)]);
    drive([100, 0], [300, 0]);
    show(data(fixAt(300, 0), {}, onward));
    expect(lines(COLOR.placeholder)).toHaveLength(1);
    show(data(null, { over: true }, onward));
    expect(lines(COLOR.placeholder)).toHaveLength(0);
    expect(lines(COLOR.accent)).toHaveLength(1);
    expect(button()).toBeNull();
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('comes back after a visit to History', () => {
    drive([100, 0], [300, 0]);
    leave();
    show(data(fixAt(300, 0)));
    expect(metres(grey().at(-1) ?? at(0, 0)).east).toBeCloseTo(300, 0);
  });

  it('is one piece with the way ahead', () => {
    drive([0, 0], [450, 0], [500, 100]);
    const track = trackOf(path);
    expect(exactHaversineMeters(grey().at(-1) ?? at(0, 0), green()[0] ?? at(9, 9))).toBeLessThan(1);
    expect(trackOf(grey()).length + trackOf(green()).length).toBeCloseTo(track.length, -1);
  });
});

describe('the camera', () => {
  it('follows at street level, not the whole route, also after a reroute', () => {
    show(data(fixAt(100, 0)));
    expect(map.state.zoom).toBe(STREET_ZOOM);
    expect(metres(map.state.centre).east).toBeCloseTo(100, 0);
    pass(3_000);
    show(data(fixAt(150, 0), {}, roadOf(2, [at(150, 0), at(900, 0)])));
    pass(GLIDE_MS);
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(metres(map.state.centre).east).toBeCloseTo(150, 0);
    expect(button()?.textContent).toBe('Show whole route');
  });

  it('stops at a drag, and comes back with the same button and the zoom of the user', () => {
    drive([0, 0], [50, 0]);
    map.state.zoom = 15;
    map.fire('zoom_changed');
    expect(button()?.textContent).toBe('Show whole route');
    drive([100, 0]);
    expect(map.state.zoom).toBe(15);
    const same = button();
    map.fire('dragstart');
    expect(button()?.textContent).toBe('Re-centre');
    const moves = map.moveCamera.mock.calls.length;
    drive([200, 0]);
    show(data(fixAt(220, 0), {}, roadOf(2, [at(220, 0), at(900, 0)])));
    pass(GLIDE_MS);
    expect(map.moveCamera).toHaveBeenCalledTimes(moves);
    expect(map.fitBounds).not.toHaveBeenCalled();
    press();
    expect(button()).toBe(same);
    expect(button()?.textContent).toBe('Show whole route');
    expect(metres(map.state.centre).east).toBeCloseTo(220, 0);
    expect(map.state.zoom).toBe(15);
  });

  it('shows the whole route, then goes back to street level', () => {
    drive([0, 0], [50, 0]);
    // Google says the new zoom at once, before React has drawn anything.
    map.fitBounds.mockImplementation(() => {
      map.state.zoom = 11;
      map.fire('zoom_changed');
    });
    press();
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    expect(map.state.zoom).toBe(11);
    press();
    expect(map.state.zoom).toBe(STREET_ZOOM);
  });

  it('takes the arrow keys and the pan buttons of Google for a drag, and zooming not', () => {
    map.div.innerHTML = '<div class="gm-style"><button>any language</button></div>';
    const google = map.div.querySelector('button');
    const key = (name: string) =>
      act(() => {
        map.div.dispatchEvent(new KeyboardEvent('keydown', { key: name }));
      });
    show(data(fixAt(0, 0)));
    key('+');
    act(() => google?.click());
    map.state.zoom = 18;
    map.fire('zoom_changed');
    pass(300);
    expect(button()?.textContent).toBe('Show whole route');
    act(() => google?.click());
    map.state.centre = at(500, 500);
    pass(300);
    expect(button()?.textContent).toBe('Re-centre');
    press();
    key('ArrowLeft');
    expect(button()?.textContent).toBe('Re-centre');
  });

  it('keeps following while two fingers zoom', () => {
    show(data(fixAt(0, 0)));
    const finger = (type: string, pointerId: number) =>
      map.div.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), { pointerId, pointerType: 'touch' }),
      );
    finger('pointerdown', 1);
    finger('pointerdown', 2);
    map.fire('dragstart');
    expect(button()?.textContent).toBe('Show whole route');
    finger('pointerup', 1);
    map.fire('dragstart');
    expect(button()?.textContent).toBe('Re-centre');
  });

  it('comes back to the user after a zoom around the pointer', () => {
    show(data(fixAt(0, 0)));
    map.state.centre = at(40, 40);
    map.fire('idle');
    expect(metres(map.state.centre).east).toBeCloseTo(0, 1);
    const moves = map.moveCamera.mock.calls.length;
    map.fire('idle');
    expect(map.moveCamera).toHaveBeenCalledTimes(moves);
  });

  it('shows the whole route without a position, once for each route', () => {
    show(data(null));
    show(data(null));
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    expect(button()).toBeNull();
    show(data(fixAt(0, 0)));
    expect(map.state.zoom).toBe(STREET_ZOOM);
  });

  it.each(['desktop', 'phone'] as const)(
    'fits a whole trip in what is free, also when it is over: %s',
    (band) => {
      const free = { top: 200, right: 96, bottom: 180, left: 96 };
      frame = {
        band,
        version: 0,
        insets: (scene) => (scene === 'car' ? PLAIN_INSETS : free),
        startSpots: () => null,
        calloutInsets: () => PLAIN_INSETS,
        topBar: () => undefined,
        composer: () => undefined,
        tripFree: () => undefined,
      };
      show(data(fixAt(0, 0)));
      press();
      show(data(null, { over: true }));
      const calls = map.fitBounds.mock.calls as unknown as [unknown, unknown][];
      expect(calls.map(([, padding]) => padding)).toEqual([free, free]);
    },
  );

  it('fits it again when the card or the bar changes, until the user touches the map', () => {
    const framed = (top: number): MapFrame => ({
      ...{ band: 'phone', version: top, startSpots: () => null, tripFree: () => undefined },
      insets: (scene) => (scene === 'car' ? PLAIN_INSETS : { ...PLAIN_INSETS, top }),
      calloutInsets: () => PLAIN_INSETS,
      ...{ topBar: () => undefined, composer: () => undefined },
    });
    const change = (top: number) => {
      frame = framed(top);
      show(data(fixAt(0, 0)));
    };
    const tops = () =>
      (map.fitBounds.mock.calls as unknown as [unknown, { top: number }][]).map(([, p]) => p.top);
    change(100);
    change(110); // following: nothing is shown as a whole
    expect(tops()).toEqual([]);
    press();
    change(300);
    change(300);
    expect(tops().at(-1)).toBe(300);
    const before = tops().length;
    map.div.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    change(400);
    expect(tops()).toHaveLength(before);
  });

  it('puts the car right at once when the map gets another height, and not when it keeps it', () => {
    let height = 700;
    const tell: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(run: () => void) {
          tell.push(run);
        }
        observe = () => undefined;
        unobserve = () => undefined;
        disconnect = () => undefined;
      },
    );
    Object.defineProperty(map.div, 'clientHeight', { configurable: true, get: () => height });
    show(data(fixAt(0, 0)));
    const told = () => {
      map.moveCamera.mockClear();
      act(() => tell.forEach((run) => run()));
      return map.moveCamera.mock.calls.length;
    };
    expect(told()).toBe(0);
    height = 300; // the sheet "Add a stop" on a phone
    expect(told()).toBeGreaterThan(0);
    expect(told()).toBe(0);
    height = 700;
    expect(told()).toBeGreaterThan(0);
  });

  it('has a round button of 48 px at the right edge, above what Google has there', () => {
    const look = rule(css('styles/trip.css'), '.wf-map-button.wf-camera-button');
    expect(look).toContain('height: var(--wf-button-height)');
    expect(look).toContain('top: auto');
    expect(look).toContain('bottom: var(--wf-trip-camera)');
    show(data(fixAt(0, 0)));
    expect(button()?.type).toBe('button');
    expect(button()?.tabIndex).toBe(0);
    expect([button()?.title, button()?.textContent]).toEqual([
      'Show whole route',
      'Show whole route',
    ]);
  });
});

describe('the driving view', () => {
  beforeEach(() => {
    map.state.type = 'VECTOR';
    Object.defineProperty(map.div, 'clientHeight', { value: 700 });
  });
  const camera = () => ({ heading: Math.round(map.state.heading), tilt: map.state.tilt });
  /** The most that the map turned from one move to the next. */
  const fastest = () => {
    const headings = map.moveCamera.mock.calls.flatMap(([{ heading }]) => heading ?? []);
    return Math.max(
      ...headings.slice(1).map((now, i) => Math.abs(turnBetween(headings[i] ?? now, now))),
    );
  };

  it('is tilted, looks along the road, and has the car below the middle', () => {
    drive([100, 0], [200, 0]);
    expect(camera()).toEqual({ heading: 90, tilt: 50 });
    // The middle of the map is ahead of the car, which is on the way east.
    const [centre, car] = [metres(map.state.centre), dot()];
    expect(centre.east - car.east).toBeGreaterThan(100);
    expect(centre.north).toBeCloseTo(car.north, 0);
    expect(arrow()?.style.transform).toBe('rotate(0deg)');
  });

  it('takes a corner without a jump, and ends the turn when the car stands', () => {
    drive([400, 0], [470, 0]);
    map.moveCamera.mockClear();
    drive([500, 30], [500, 90]);
    expect(camera().heading % 360).toBe(0);
    expect(fastest()).toBeLessThan(2);
    pass(5_000);
    expect(vi.getTimerCount()).toBe(0);
    drive([500, 90], [500, 91]);
    expect(camera().heading % 360).toBe(0);
  });

  it('does not spin on a new route that starts the other way', () => {
    drive([100, 0], [200, 0]);
    map.moveCamera.mockClear();
    show(data(fixAt(200, 0), {}, roadOf(2, [at(200, 0), at(-800, 0)])));
    pass(1_000);
    expect(fastest()).toBeLessThan(2);
    expect(Math.abs(turnBetween(90, map.state.heading))).toBeLessThan(75);
  });

  it('keeps its direction where neither the road nor the movement gives one', () => {
    drive([100, 0], [200, 0]);
    show(data({ ...at(230, 90), accuracyM: 120 }));
    pass(3_000);
    expect(arrow()?.hidden).toBe(true);
    expect(camera()).toEqual({ heading: 90, tilt: 50 });
  });

  it.each([
    ['beside the road', fixAt(100, 60)],
    ['not accurate', { ...at(100, 0), accuracyM: 120 }],
  ])('looks along the route ahead until a direction is known: %s', (_, first) => {
    show(data(first));
    expect(camera()).toEqual({ heading: 90, tilt: 50 });
    expect(arrow()?.hidden).toBe(true); // which way the car faces is still not claimed
    pass(3_000);
    expect(camera()).toEqual({ heading: 90, tilt: 50 });
    // A route that starts the other way, and still nothing is known of the car.
    show(data(first, {}, roadOf(2, [at(100, 0), at(-900, 0)])));
    pass(6_000);
    expect(camera().heading).toBe(270);
    // The car moves to the north. From now on that counts, also when it is not known any more.
    show(data(fixAt(100, 120)));
    show(data(fixAt(100, 180)));
    pass(6_000);
    expect(camera().heading % 360).toBe(0);
    show(data({ ...at(100, 190), accuracyM: 120 }));
    pass(6_000);
    expect(camera().heading % 360).toBe(0);
  });

  it.each(['heading', 'tilt'] as const)('stops when the user changes the %s', (what) => {
    drive([100, 0], [200, 0]);
    map.state[what] += 5;
    map.fire(`${what}_changed`);
    expect(button()?.textContent).toBe('Re-centre');
    press();
    expect(camera()).toEqual({ heading: 90, tilt: 50 });
  });

  it('goes on when two fingers that zoom turn the map a little, and stops when they turn it', () => {
    drive([100, 0], [200, 0]);
    for (const pointerId of [1, 2]) {
      const down = new Event('pointerdown', { bubbles: true });
      map.div.dispatchEvent(Object.assign(down, { pointerId, pointerType: 'touch' }));
    }
    map.state.heading += 4;
    map.fire('heading_changed');
    expect(button()?.textContent).toBe('Show whole route');
    map.state.heading += 10;
    map.fire('heading_changed');
    expect(button()?.textContent).toBe('Re-centre');
  });

  it('goes on when Google takes tilt away from a map that is zoomed out', () => {
    drive([100, 0], [200, 0]);
    map.state.zoom = 13;
    map.state.tilt = 41.25;
    map.fire('tilt_changed');
    map.fire('zoom_changed');
    map.fire('idle');
    expect(button()?.textContent).toBe('Show whole route');
    expect(map.state.tilt).toBe(41.25);
  });

  it.each([
    ['reduced motion', () => (calm = true)],
    ['a map that cannot tilt', () => (map.state.type = 'RASTER')],
  ])('is flat with north up with %s', (_, set) => {
    set();
    drive([100, 0], [200, 0]);
    expect(camera()).toEqual({ heading: 0, tilt: 0 });
    expect(metres(map.state.centre).east).toBeCloseTo(200, 0);
    expect(arrow()?.style.transform).toBe('rotate(90deg)');
  });

  it('starts when the map says that it can tilt', () => {
    map.state.type = 'UNINITIALIZED';
    show(data(fixAt(100, 0)));
    expect(camera().tilt).toBe(0);
    map.state.type = 'VECTOR';
    map.fire('renderingtype_changed');
    expect(camera()).toEqual({ heading: 90, tilt: 50 });
  });

  it('is not stopped by a new map, which tilts a moment after it was told to', () => {
    map.state.type = 'UNINITIALIZED';
    show(data(fixAt(100, 0)));
    map.state.type = 'VECTOR';
    map.moveCamera.mockImplementationOnce(() => undefined);
    map.fire('renderingtype_changed');
    // As Google did it: first the old values, then the new ones.
    map.fire('heading_changed');
    map.fire('tilt_changed');
    Object.assign(map.state, { heading: 90, tilt: 50 });
    map.fire('tilt_changed');
    expect(button()?.textContent).toBe('Show whole route');
    map.state.tilt = 20;
    map.fire('tilt_changed');
    expect(button()?.textContent).toBe('Re-centre');
  });

  describe('with a car at 1x, 3x, 5x and 10x', () => {
    const long = roadOf(1, [at(0, 0), at(6_000, 0), at(6_000, 6_000)]);
    /** At this speed, `beforeM` metres before the corner. */
    const under = (speed: number, startM = 0) => {
      const car = new GpsSimulator(at(startM, 0));
      car.speed = speed;
      car.follow(long);
      car.play(performance.now());
      const next = { ...data(fixAt(startM, 0), {}, long), drive: { car, playing: true } };
      show(next);
      return next;
    };

    it.each([
      [1, 17],
      [3, 16.5],
      [5, 16],
      [10, 15.5],
    ])('at %ix it gets to zoom %d, little by little', (speed, zoom) => {
      under(speed);
      let before = map.state.zoom;
      for (let ms = 0; ms < 10_000; ms += 100) {
        pass(100);
        expect(Math.abs(map.state.zoom - before)).toBeLessThan(0.07);
        before = map.state.zoom;
      }
      expect(map.state.zoom).toBeCloseTo(zoom, 2);
      expect(button()?.textContent).toBe('Show whole route');
    });

    it('goes back to the streets for a slow car, and keeps its zoom during a pause', () => {
      const next = under(10);
      pass(8_000);
      const { car } = next.drive;
      car.pause(performance.now());
      show({ ...next, drive: { car, playing: false } });
      pass(5_000);
      expect(map.state.zoom).toBeCloseTo(15.5, 2);
      car.speed = 1;
      car.play(performance.now());
      show({ ...next, drive: { car, playing: true } });
      pass(8_000);
      expect(map.state.zoom).toBeCloseTo(STREET_ZOOM, 2);
    });

    it.each([
      ['the wheel', () => map.div.dispatchEvent(new Event('wheel', { bubbles: true }))],
      ['a key', () => map.div.dispatchEvent(new KeyboardEvent('keydown', { key: '-' }))],
      ['a button of Google', () => undefined],
    ])('keeps the zoom that the user has chosen with %s, at every speed', (_, by) => {
      const next = under(10);
      pass(1_000);
      act(() => {
        by();
      });
      map.state.zoom = 14.25;
      map.fire('zoom_changed');
      pass(4_000);
      expect(map.state.zoom).toBe(14.25);
      next.drive.car.speed = 1;
      pass(6_000);
      expect(map.state.zoom).toBe(14.25);
      // Also after a look at something else.
      map.fire('dragstart');
      press();
      pass(1_000);
      expect(map.state.zoom).toBe(14.25);
    });

    it.each([1, 3, 5, 10])('takes a corner at %ix as one calm turn that begins before it', (x) => {
      under(x, 6_000 - 60 - 14 * x * 4);
      let began: number | null = null;
      let before = map.state.heading;
      expect(before).toBeCloseTo(90, 0);
      for (let i = 0; i < 1_000 && Math.abs(turnBetween(map.state.heading, 0)) > 1; i++) {
        pass(16);
        const turned = turnBetween(before, map.state.heading);
        // One way only, and never quick.
        expect(turned).toBeLessThan(0.01);
        expect(turned).toBeGreaterThan(-1.5);
        before = map.state.heading;
        if (turnBetween(90, before) < -2) began ??= 6_000 - dot().east;
      }
      expect(began).toBeGreaterThan(x === 1 ? 5 : 14 * x * 0.4);
      expect(map.state.heading === 0 || map.state.heading > 358 || map.state.heading < 1.1).toBe(
        true,
      );
    });
  });

  it('leaves a flat map for the next view', () => {
    drive([100, 0], [200, 0]);
    leave();
    expect(camera()).toEqual({ heading: 0, tilt: 0 });
  });
});

describe('the arrow', () => {
  it('points along the road, with the movement beside it, and is hidden when neither is known', () => {
    show(data(fixAt(200, 150)));
    expect(arrow()?.hidden).toBe(true);
    drive([100, 0], [200, 0]);
    expect(arrow()?.hidden).toBe(false);
    expect(arrow()?.style.transform).toBe('rotate(90deg)');
    drive([500, 100]);
    expect(arrow()?.style.transform).toMatch(/rotate\((0|360)deg\)/);
    show(data({ ...at(600, 200), accuracyM: 120 }));
    expect(arrow()?.hidden).toBe(true);
    expect(pointAt(trackOf(path), 0)).not.toBeNull();
  });
});

describe('a closed road', () => {
  const closure = {
    closed: encode([at(700, 0), at(900, 0)]),
    detour: encode([at(0, 0), at(0, 400)]),
  };
  const fits = () => map.fitBounds.mock.calls as unknown as [{ points: LatLngPoint[] }][];

  it('shows the whole way round while the user decides, and then follows them again', () => {
    show(data(fixAt(0, 0)));
    pass(3_000);
    expect(map.fitBounds).not.toHaveBeenCalled();
    show({ ...data(fixAt(0, 0)), closure });
    expect(shown.querySelector(`[data-line="${COLOR.origin}"]`)).not.toBeNull();
    const corners = fits()[0]?.[0].points.map((point) => Math.round(metres(point).north));
    expect(corners).toEqual([0, 400, 0, 0]);
    map.moveCamera.mockClear();
    show({ ...data(fixAt(40, 0)), closure });
    pass(3_000);
    expect(map.moveCamera).not.toHaveBeenCalled();
    expect(fits()).toHaveLength(1); // the user can move the map meanwhile
    show({ ...data(fixAt(40, 0)), closure: { ...closure, detour: null } });
    pass(100);
    expect(map.moveCamera).toHaveBeenCalled();
    expect(button()?.textContent).toBe('Show whole route');
    expect(shown.querySelector(`[data-line="${COLOR.origin}"]`)).toBeNull();
    expect(shown.querySelector(`[data-line="${COLOR.warning}"]`)).not.toBeNull();
  });

  it('leaves the map alone afterwards when the user had moved it before', () => {
    show(data(fixAt(0, 0)));
    map.fire('dragstart');
    show({ ...data(fixAt(0, 0)), closure });
    show({ ...data(fixAt(0, 0)), closure: { ...closure, detour: null } });
    expect(button()?.textContent).toBe('Re-centre');
  });
});
