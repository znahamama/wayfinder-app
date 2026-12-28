// @vitest-environment jsdom
// The start before a plan, one fit around every plan, and the pills that are moved once after it.
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatLngPoint } from '@wayfinder/shared';
import { PlanningOverlay } from '../../src/map/PlanningOverlay';
import {
  framePoints,
  pillSide,
  placeBubbles,
  separateBubbles,
  type MapRoute,
  type PlanningMapModel,
} from '../../src/map/planningMap';
import { fuelCafePlan, mappedAlternatives, mappedPlan } from '../fixtures/increment2';
import { AppShell } from '../../src/ui/AppShell';
import { cleanup, css, render, rule } from '../ui/helpers';
import { mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { pickPlace, pickStart, planningApi } from '../planning/planningHelpers';
import { fakeFrame } from './frame';
import { bubbles, lines, marker } from './mapMock';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
/** One degree is 100 px at zoom 0, so places are easy to work out. */
const map = vi.hoisted(() => ({
  on: false,
  fitBounds: vi.fn(),
  panTo: vi.fn(),
  getZoom: () => 0,
  getCenter: () => ({ lat: 0, lng: 0 }),
  getProjection: () => ({
    fromLatLngToPoint: ({ lat, lng }: { lat: number; lng: number }) => ({
      x: lng * 100,
      y: -lat * 100,
    }),
  }),
  div: null as HTMLElement | null,
  getDiv: () => {
    map.div ??= Object.defineProperties(document.createElement('div'), {
      clientWidth: { value: 390 },
      clientHeight: { value: 300 },
    });
    return map.div;
  },
  said: new Map<string, () => void>(),
  addListener: (name: string, run: () => void) => {
    map.said.set(name, run);
    return { remove: () => map.said.delete(name) };
  },
}));
/** Around what is fitted where nothing floats over the map. */
const PLAIN = { top: 48, right: 48, bottom: 48, left: 48 };
const anchors = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@vis.gl/react-google-maps', async () => {
  const mock = (await import('./mapMock')).mapMock(undefined, () => (map.on ? map : null));
  const { AdvancedMarker } = mock;
  type Props = Parameters<typeof AdvancedMarker>[0] & { anchorPoint?: unknown };
  return {
    ...mock,
    AdvancedMarker: (props: Props) => {
      anchors.set(props.title ?? '', props.anchorPoint);
      return AdvancedMarker(props);
    },
  };
});

let listeners: { name: string; run: () => void }[] = [];
const fire = (name: string) =>
  act(() => {
    const now = listeners.filter((l) => l.name === name);
    listeners = listeners.filter((l) => l.name !== name);
    for (const { run } of now) run();
  });
beforeEach(() => {
  listeners = [];
  class LatLngBounds {
    points: LatLngPoint[] = [];
    extend(point: LatLngPoint) {
      this.points.push(point);
    }
  }
  const event = {
    addListenerOnce: (_: unknown, name: string, run: () => void) => {
      const listener = { name, run };
      listeners.push(listener);
      return listener;
    },
    removeListener: (listener: (typeof listeners)[number]) => {
      listeners = listeners.filter((l) => l !== listener);
    },
  };
  vi.stubGlobal('google', { maps: { LatLngBounds, event } });
});
afterEach(() => {
  map.on = false;
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('the start before a plan', () => {
  const AT = { lat: 47.5738, lng: -52.7329 };
  const open = (location?: LatLngPoint) => {
    const api = planningApi(fuelCafePlan(), location);
    mountApp();
    return api;
  };
  const pill = () => document.querySelector('.wf-start-pill');
  afterEach(unmountApp);

  it('shows as soon as a searched start with a location is picked, and takes no click', async () => {
    map.on = true;
    const api = open(AT);
    expect(pill()).toBeNull();
    await pickStart();
    expect(marker('Start').dataset.at).toBe('47.5738,-52.7329');
    expect(marker('Start').getAttribute('role')).toBeNull();
    expect(map.panTo).toHaveBeenLastCalledWith(AT);
    expect(JSON.stringify(api.calls)).not.toContain('47.5738');
  });

  it('shows for a GPS start', async () => {
    const coords = { latitude: 47.5, longitude: -52.7, accuracy: 8 };
    Object.defineProperty(navigator, 'geolocation', {
      value: { getCurrentPosition: (ok: (p: object) => void) => ok({ coords }) },
      configurable: true,
    });
    open();
    await press('Use my location');
    expect(marker('Start').dataset.at).toBe('47.5,-52.7');
  });

  it('is as before without a location', async () => {
    open();
    await pickStart();
    expect(pill()).toBeNull();
  });

  it('leaves the map to a route made by hand, with its own markers', async () => {
    open(AT);
    const planning = globalThis.fetch as unknown as (
      p: string,
      i?: RequestInit,
    ) => Promise<Response>;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path.endsWith('/routes/preview')
        ? Promise.resolve(Response.json(mappedPlan().route))
        : planning(path, init),
    );
    await pickStart();
    await press('Pick stops yourself');
    await pickPlace('Search for a destination', 'Avalon Mall');
    await pass();
    expect(lines()).toHaveLength(1);
    expect(document.querySelectorAll('.wf-start-pill')).toHaveLength(1);
    expect(document.querySelector('.wf-pin--destination')).not.toBeNull();
  });
});

const answer = mappedAlternatives();
const routes: MapRoute[] = [answer, ...answer.alternatives].map((variant) => ({
  key: variant.proposalId,
  encodedPolyline: variant.route.encodedPolyline,
  waypoints: variant.route.waypoints,
  arrivalIso: variant.timing.arrivalIso,
  departIso: variant.timing.departIso,
  destinationName: 'Avalon Mall',
}));
const model = (patch: Partial<PlanningMapModel> = {}): PlanningMapModel => ({
  routes,
  selected: 0,
  timeZone: answer.timeZone,
  onSelect: () => undefined,
  ...patch,
});
let set: (patch: Partial<PlanningMapModel>) => void = () => undefined;
function Plans() {
  const [patch, setPatch] = useState<Partial<PlanningMapModel>>({});
  set = (next) => act(() => setPatch(next));
  return <PlanningOverlay model={model(patch)} />;
}

describe('the fit', () => {
  it('holds every plan with its waypoints, and on Review only the plan under review', () => {
    const all = framePoints(model());
    for (const route of routes) {
      for (const { lat, lng } of route.waypoints) expect(all).toContainEqual({ lat, lng });
    }
    const [, second] = routes;
    if (!second) throw new Error('fixture');
    const one = framePoints(model({ routes: [second] }));
    expect(one.length).toBeLessThan(all.length);
    expect(all).toEqual(expect.arrayContaining(one));
  });

  it('runs once per answer: not for another plan, a focused stop or a redraw', () => {
    map.on = true;
    render(<Plans />);
    expect(map.fitBounds.mock.calls).toEqual([[{ points: framePoints(model()) }, PLAIN]]);
    fire('idle');
    set({ selected: 1 });
    set({ selected: 2, focus: { pinned: { index: 0 }, hovered: null } });
    set({ selected: 2 });
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    set({ routes: routes.slice(1, 2) }); // Review
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });

  it('runs once more when the map has a new size, not when an address bar slides away', () => {
    vi.useFakeTimers();
    map.on = true;
    const { set: resize } = fakeFrame({ window: 390, map: { width: 390, height: 338 } });
    render(<AppShell layout="floating" panel={null} map={<Plans />} />);
    const pause = () =>
      act(() => {
        vi.advanceTimersByTime(300);
      });
    resize({ map: { width: 390, height: 338 } });
    resize({ map: { width: 390, height: 370 } });
    pause();
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    for (const width of [500, 600, 700]) resize({ window: width, map: { width, height: 338 } });
    pause();
    expect(map.fitBounds).toHaveBeenCalledTimes(2);
  });
});

describe('the ring of a new start', () => {
  const pill = () => document.querySelector('.wf-start-pill');
  const ringing = () => pill()?.classList.contains('wf-start-ring');
  // React listens for the prefixed name where the browser has no AnimationEvent, as jsdom.
  const send = (name: string) =>
    act(() => {
      pill()?.dispatchEvent(new Event(name, { bubbles: true }));
    });
  const end = () => ['animationend', 'webkitAnimationEnd'].forEach(send);
  const [origin] = answer.route.waypoints;
  const at = { lat: origin?.lat ?? 0, lng: origin?.lng ?? 0 };

  it('plays once: not for the plans, another plan, a focused stop or a resize', () => {
    render(<Plans />);
    set({ routes: [], origin: at });
    const first = pill();
    expect(ringing()).toBe(true);
    end();
    expect(ringing()).toBe(false);
    set({}); // the plans of the same start
    set({ selected: 1 });
    set({ selected: 2, focus: { pinned: { index: 0 }, hovered: null } });
    set({ routes: routes.slice(1, 2) }); // Review
    expect(pill()).toBe(first);
    expect(ringing()).toBe(false);
    expect(document.querySelectorAll('.wf-start-pill')).toHaveLength(1);
  });

  it('plays for another start', () => {
    render(<Plans />);
    set({ routes: [], origin: at });
    end();
    set({ routes: [], origin: { lat: at.lat + 1, lng: at.lng } });
    expect(ringing()).toBe(true);
  });

  it('does not start again when the map hid the pill while it was ringing', () => {
    render(<Plans />);
    set({ routes: [], origin: at });
    send('webkitAnimationStart');
    expect(ringing()).toBe(true);
    send('webkitAnimationStart');
    expect(ringing()).toBe(false);
  });

  it('is drawn outside the layout, takes no click, stops after three, and is off when asked', () => {
    const sheet = css('styles/planning.css');
    const ring = rule(sheet, '.wf-start-ring::after');
    expect(ring).toContain('position: absolute');
    expect(ring).toContain('pointer-events: none');
    expect(ring).toMatch(/opacity: 0;/);
    expect(ring).toContain('wf-start-ring var(--wf-duration-ring) ease-out 3');
    expect(css('styles/tokens.css')).toContain('--wf-duration-ring: 1500ms;');
    const calm = sheet.slice(sheet.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    expect(rule(calm, '.wf-start-ring::after')).toContain('animation: none');
    expect(rule(sheet, '.wf-start-pill')).toContain('border: 1px solid var(--wf-origin)');
  });
});

describe('the time bubbles', () => {
  const size = { width: 80, height: 28 };
  const toPixel = ({ lat, lng }: LatLngPoint) => ({ x: lng * 1000, y: -lat * 1000 });
  const road = (lat: number, length = 1): LatLngPoint[] => [
    { lat, lng: 0 },
    { lat, lng: length },
  ];
  const separate = (...paths: LatLngPoint[][]) => {
    const middles = paths.map(([a, b]) => ({
      lat: a?.lat ?? 0,
      lng: ((a?.lng ?? 0) + (b?.lng ?? 0)) / 2,
    }));
    return separateBubbles(
      paths.map((path, i) => ({ at: middles[i] ?? null, path, size })),
      toPixel,
    );
  };

  it('stay where the 22 % rule put them when none covers another', () => {
    const paths = [road(0), road(0.1), road(0.2)];
    const at = placeBubbles(paths);
    const same = separateBubbles(
      paths.map((path, i) => ({ at: at[i] ?? null, path, size })),
      toPixel,
    );
    expect(same).toEqual(at);
  });

  it('move only when they cover an earlier one, to 35 and then 65 % of their own route', () => {
    const [a, b, c, d] = separate(road(0), road(0.01), road(0.02), road(0.5));
    expect(a?.lng).toBeCloseTo(0.5);
    expect(b?.lng).toBeCloseTo(0.35);
    expect(b?.lat).toBeCloseTo(0.01);
    expect(c?.lng).toBeCloseTo(0.65);
    expect(c?.lat).toBeCloseTo(0.02);
    expect(d?.lng).toBeCloseTo(0.5);
  });

  it('keep clear of the pills at the two ends, which never move', () => {
    const end = { x: 500, y: 0, width: 120, height: 28 };
    const [a] = separateBubbles([{ at: { lat: 0, lng: 0.5 }, path: road(0), size }], toPixel, [
      end,
    ]);
    expect(a?.lng).toBeCloseTo(0.35);
  });

  it('try 20 and then 80 % when 35 and 65 % are both taken', () => {
    const taken = (...xs: number[]) => xs.map((x) => ({ x, y: 0, width: 80, height: 28 }));
    const only = [{ at: { lat: 0, lng: 0.5 }, path: road(0), size }];
    const at = (...xs: number[]) => separateBubbles(only, toPixel, taken(...xs))[0]?.lng;
    expect(at(500, 350, 650)).toBeCloseTo(0.2);
    expect(at(500, 350, 650, 200)).toBeCloseTo(0.8);
    expect(at(500, 350, 650, 200, 800)).toBeCloseTo(0.5);
  });

  describe('and the pins of the stops', () => {
    const everywhere = { left: 0, right: 1000, top: -500, bottom: 500 };
    const pin = (x: number, y = 0) => ({ x, y, width: 40, height: 40 });
    const places = (paths: LatLngPoint[][], stops: ReturnType<typeof pin>[][]) =>
      separateBubbles(
        paths.map((path) => ({
          at: { lat: path[0]?.lat ?? 0, lng: 0.5 },
          path,
          size,
        })),
        toPixel,
        [],
        everywhere,
        stops,
      ).map((place) => place?.lng);

    it('a bubble goes to a free place when a stop of its plan is there', () => {
      expect(places([road(0)], [[pin(500)]])[0]).toBeCloseTo(0.35);
      expect(places([road(0)], [[pin(500), pin(350)]])[0]).toBeCloseTo(0.65);
      expect(places([road(0)], [[pin(300)]])[0]).toBeCloseTo(0.5);
    });

    it('it keeps clear of the stops of the other plans too, which are there when they are chosen', () => {
      expect(places([road(0), road(0.2)], [[], [pin(500)]])[0]).toBeCloseTo(0.35);
    });

    it('it takes the place of a later bubble before it stays under a stop, and that one moves', () => {
      // Only 35 % is free of the pins, and the second bubble begins there.
      const pins = [240, 430, 500, 570, 650, 730, 800].map((x) => pin(x));
      const [first, second] = separateBubbles(
        [
          { at: { lat: 0, lng: 0.5 }, path: road(0), size: { width: 60, height: 28 } },
          { at: { lat: 0.01, lng: 0.35 }, path: road(0.01), size: { width: 60, height: 28 } },
        ],
        toPixel,
        [],
        everywhere,
        [pins, []],
      );
      expect(first?.lng).toBeCloseTo(0.35);
      expect(second?.lng).not.toBeCloseTo(0.35);
    });

    it('its own stops come first when there is no place clear of all', () => {
      const others = [50, 150, 250, 350, 450, 550, 650, 750, 850, 950].map((x) => pin(x));
      expect(places([road(0), road(0.2)], [[pin(500)], others])[0]).toBeCloseTo(0.35);
    });
  });

  it('stay in the free part of the map, and are not drawn when their route has no place there', () => {
    const at = (left: number, right: number) =>
      separateBubbles([{ at: { lat: 0, lng: 0.5 }, path: road(0), size }], toPixel, [], {
        left,
        right,
        top: -100,
        bottom: 100,
      })[0];
    expect(at(0, 1000)?.lng).toBeCloseTo(0.5);
    expect(at(600, 1000)?.lng).toBeCloseTo(0.65);
    expect(at(900, 1000)).toBeNull();
  });

  it('keep the first place when nothing is free', () => {
    const [, b] = separate(road(0, 0.1), road(0.01, 0.1));
    expect(b?.lng).toBeCloseTo(0.05);
    expect(separateBubbles([{ at: null, path: [], size }], toPixel)).toEqual([null]);
  });

  /** Two plans on one short road: about 22 % apart, which is too close on the screen. */
  const near = routes.slice(0, 2).map((r) => ({ ...r, encodedPolyline: '??_ibE_ibE' }));
  const at = () => bubbles().map((b) => b.dataset.at);

  it('are checked once, after the fit, and never again', () => {
    map.on = true;
    render(<Plans />);
    set({ routes: near });
    const before = at();
    fire('idle');
    const after = at();
    expect(after[0]).toBe(before[0]);
    expect(listeners).toEqual([]); // a later zoom or drag finds nothing to run
    set({ routes: near, selected: 1 });
    expect(at()).toEqual(after);
    expect(listeners).toEqual([]);
  });

  it('are left alone when the user drags before the fit has ended', () => {
    map.on = true;
    render(<Plans />);
    const before = at();
    fire('dragstart');
    expect(listeners).toEqual([]);
    expect(at()).toEqual(before);
  });
});

describe("the destination's pill", () => {
  it('stands beside its point near an edge, and is centred otherwise', () => {
    const map = { left: 0, right: 390 };
    expect(pillSide(195, 120, map)).toBe('centre');
    expect(pillSide(342, 120, map)).toBe('left');
    expect(pillSide(48, 120, map)).toBe('right');
    expect(pillSide(342, 80, map)).toBe('centre');
    // The edges of what is free, not of the map: the panel covers the left.
    expect(pillSide(520, 120, { left: 504, right: 1408 })).toBe('right');
  });

  it('is turned once the fit has ended', () => {
    map.on = true;
    const end = (lng: number) =>
      routes.slice(0, 1).map((r) => ({
        ...r,
        waypoints: r.waypoints.map((w) => (w.kind === 'destination' ? { ...w, lat: 0, lng } : w)),
      }));
    render(<Plans />);
    for (const [lng, x] of [
      [1.5, '100%'],
      [-1.5, '0%'],
      [0, '50%'],
    ] as const) {
      set({ routes: end(lng).map((r) => ({ ...r, key: `to ${lng}` })) });
      fire('idle');
      expect(anchors.get('Destination')).toEqual([x, '100%']);
    }
  });
});
