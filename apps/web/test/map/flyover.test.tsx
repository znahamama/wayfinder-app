// @vitest-environment jsdom
// "Preview route": the camera follows the selected route, stands at each stop, and always gives the
// view from before back. First the camera alone, then everything that ends it, in the real App.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LatLngPoint, PlanTurnResponse } from '@wayfinder/shared';
import {
  HOLD_MS,
  LAND_MS,
  PAUSE_MS,
  TAKE_OFF_MS,
  flightMs,
  fly,
  type Flight,
} from '../../src/map/flyover';
import { mappedAlternatives } from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { pickStart, plan, planningApi } from '../planning/planningHelpers';
import { css, rule } from '../ui/helpers';
import { encode } from './encode';
import { MOTION_MS } from '../../src/ui/tokens';
import { fakeFrame } from './frame';
import { bubbles, lines, marker } from './mapMock';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});

/** The trip of these tests has two stops. */
const FLIGHT_MS = flightMs(2);

interface Camera {
  center: LatLngPoint;
  zoom: number;
  heading: number;
  tilt: number;
}
/** What the user was looking at: moved and zoomed by hand, so that no fit gives the same. */
const BEFORE: Camera = { center: { lat: 47.55, lng: -52.75 }, zoom: 12.4, heading: 7, tilt: 3 };

/** A map with a camera that can be read. */
const world = vi.hoisted((): { map: unknown } => ({ map: null }));
vi.mock('@vis.gl/react-google-maps', async () =>
  (await import('./mapMock')).mapMock(undefined, () => world.map),
);
function fakeMap(kind = 'VECTOR') {
  const div = document.createElement('div');
  let camera = { ...BEFORE };
  const listeners = new Map<string, () => void>();
  const map = {
    kind,
    div,
    moves: [] as Camera[],
    refuses: false,
    now: () => camera,
    say: (event: string) => act(() => listeners.get(event)?.()),
    getRenderingType: () => map.kind,
    addListener: (event: string, run: () => void) => {
      listeners.set(event, run);
      return { remove: () => listeners.delete(event) };
    },
    getCenter: () => ({ lat: () => camera.center.lat, lng: () => camera.center.lng }),
    getZoom: () => camera.zoom,
    getHeading: () => camera.heading,
    getTilt: () => camera.tilt,
    getProjection: () => null,
    getDiv: () => div,
    moveCamera: vi.fn((to: Camera) => {
      if (map.refuses) throw new Error('refused');
      camera = { ...camera, ...to };
      map.moves.push(camera);
    }),
    fitBounds: vi.fn(),
    panTo: vi.fn(),
    panBy: vi.fn(),
  };
  return map;
}
let map = fakeMap();
let frame: ReturnType<typeof fakeFrame>;
beforeEach(() => {
  map = fakeMap();
  world.map = map;
  class LatLngBounds {
    extend() {}
  }
  vi.stubGlobal('google', { maps: { LatLngBounds } });
  frame = fakeFrame();
});
afterEach(() => void vi.restoreAllMocks());

/** Hundredths of a degree from a corner of St. John's: north, then east. */
const at = (north: number, east: number): LatLngPoint => ({
  lat: Number((47.5 + north / 100).toFixed(5)),
  lng: Number((-52.8 + east / 100).toFixed(5)),
});
const near = (a: LatLngPoint | undefined, b: LatLngPoint) =>
  a !== undefined && Math.abs(a.lat - b.lat) < 1e-4 && Math.abs(a.lng - b.lng) < 1e-4;
const PLACES = [at(0, 0), at(0, 2), at(3, 2), at(3, 6)] as const;
const LEGS = [
  [PLACES[0], PLACES[1]],
  [PLACES[1], PLACES[2]],
  [PLACES[2], at(3, 4), PLACES[3]],
];

describe('the camera', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function start(legs: LatLngPoint[][] = LEGS, path = legs.flat()) {
    const told: (number | null | 'end' | 'fail')[] = [];
    const shares: number[] = [];
    const flight: Flight = {
      path,
      legs,
      onPlace: (index) => told.push(index),
      onProgress: (share) => shares.push(share),
      onEnd: () => told.push('end'),
      onFail: () => told.push('fail'),
    };
    return { stop: fly(map as unknown as google.maps.Map, flight), told, shares };
  }

  it('takes off, drives, stands at each stop, holds at the destination and goes back', () => {
    const { told, shares } = start();
    expect(map.moves).toEqual([]);
    vi.advanceTimersByTime(TAKE_OFF_MS + 20);
    expect(near(map.now().center, PLACES[0])).toBe(true);
    expect(map.now().tilt).toBeGreaterThan(30);
    vi.advanceTimersByTime(FLIGHT_MS - TAKE_OFF_MS - LAND_MS - 40);
    expect(near(map.now().center, PLACES[3])).toBe(true);
    // In the order of the trip, and only then the way back.
    const seen = PLACES.map((place) => map.moves.findIndex(({ center }) => near(center, place)));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen).not.toContain(-1);
    // The card of the destination goes too, before the camera leaves it.
    expect(told).toEqual([0, null, 1, null, 2, null]);
    vi.advanceTimersByTime(LAND_MS + 60);
    expect(map.now()).toEqual(BEFORE);
    expect(told).toEqual([0, null, 1, null, 2, null, 'end']);
    // The line only grows, and every drive is a third of it.
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
    expect([shares[0], shares.at(-1)]).toEqual([0, 1]);
    for (const third of [1 / 3, 2 / 3]) {
      expect(shares.filter((share) => share === third).length * 16).toBeGreaterThan(PAUSE_MS - 32);
    }
    const moves = map.moves.length;
    vi.advanceTimersByTime(5_000);
    expect(map.moves).toHaveLength(moves);
  });

  it('does not move at all while it stands', () => {
    start();
    vi.advanceTimersByTime(FLIGHT_MS + 100);
    const frames = (place: LatLngPoint) =>
      map.moves.filter(({ center }) => center.lat === place.lat && center.lng === place.lng);
    for (const place of [PLACES[1], PLACES[2]]) {
      const still = map.moves.filter(({ center }) => near(center, place));
      // At 16 ms a frame. The road there is slow, so some frames beside the pause count as well.
      expect(still.length * 16).toBeGreaterThanOrEqual(PAUSE_MS - 32);
      expect(still.length * 16).toBeLessThan(PAUSE_MS + 400);
      expect(new Set(still.map(({ zoom, tilt }) => `${zoom} ${tilt}`)).size).toBe(1);
    }
    expect(frames(PLACES[3]).length * 16).toBeGreaterThanOrEqual(HOLD_MS - 32);
  });

  it('shows a card only while the camera stands, and lets it go before it moves on', () => {
    const { told } = start();
    for (let i = 0; told.length === 0 && i < 1_000; i++) vi.advanceTimersByTime(16);
    const at = map.now();
    const shown = map.moves.length;
    while (told.length === 1) vi.advanceTimersByTime(16);
    // Long enough to read, and it still stands while the card goes.
    expect((map.moves.length - shown) * 16).toBeGreaterThan(1_200);
    vi.advanceTimersByTime(MOTION_MS.leave - 40);
    expect(map.now()).toEqual(at);
  });

  it.each([
    ['300 m', 0.003, 0],
    ['6 km', 0.06, 1],
    ['60 km', 0.6, 3],
  ])('takes no longer for a long road than for a short one: %s', (_, degrees, stops) => {
    const points = Array.from({ length: stops + 2 }, (__, i) => ({
      lat: 47.5 + (degrees * i) / (stops + 1),
      lng: -52.8,
    }));
    const legs = points.slice(1).map((point, i) => [points[i] ?? point, point]);
    const { told } = start(legs);
    const all = flightMs(stops);
    vi.advanceTimersByTime(all - 20);
    expect(told).not.toContain('end');
    vi.advanceTimersByTime(60);
    expect(told.at(-1)).toBe('end');
    expect(told.filter((stop) => typeof stop === 'number')).toHaveLength(stops + 1);
    // On the road and in the air as before. What a stop adds is the time to read its card.
    expect(all - HOLD_MS - stops * PAUSE_MS).toBe(TAKE_OFF_MS + LAND_MS + (7 - stops) * 1_000);
  });

  it('is further from a long road than from a short one', () => {
    const zoomOf = (degrees: number) => {
      map = fakeMap();
      start([[at(0, 0), { lat: 47.5 + degrees, lng: -52.8 }]]);
      vi.advanceTimersByTime(TAKE_OFF_MS + 100);
      return map.now().zoom;
    };
    const [short, middle, long] = [zoomOf(0.001), zoomOf(0.05), zoomOf(5)];
    expect([short, long]).toEqual([17, 11]);
    expect(middle).toBeGreaterThan(long);
    expect(middle).toBeLessThan(short);
  });

  it('turns the shorter way, a little at a time', () => {
    // North west, then north east: across north, where 359 degrees are followed by 0.
    start([[at(0, 4), at(3, 2), at(6, 4)]]);
    vi.advanceTimersByTime(FLIGHT_MS + 100);
    for (const [i, { heading }] of map.moves.slice(1).entries()) {
      const turned = Math.abs(heading - (map.moves[i]?.heading ?? 0)) % 360;
      expect(Math.min(turned, 360 - turned)).toBeLessThan(15);
    }
  });

  it('flies without pauses when the stops are not known, and over a road without length', () => {
    const { told } = start([], [...PLACES]);
    vi.advanceTimersByTime(flightMs(0) + 100);
    expect(told).toEqual([0, null, 'end']);
    start([], [PLACES[0], PLACES[0]]);
    vi.advanceTimersByTime(FLIGHT_MS + 100);
    expect(map.now()).toEqual(BEFORE);
    expect(JSON.stringify(map.moves)).not.toContain('null');
  });

  it('ends at once and once, with the exact view from before', () => {
    const { stop, told } = start();
    vi.advanceTimersByTime(3_000);
    expect(map.now()).not.toEqual(BEFORE);
    stop();
    expect(map.now()).toEqual(BEFORE);
    const moves = map.moves.length;
    stop();
    vi.advanceTimersByTime(FLIGHT_MS);
    expect(map.moves).toHaveLength(moves);
    expect(told).not.toContain('end');
  });

  it('says so when the map refuses a move, also in the middle', () => {
    const { told } = start();
    vi.advanceTimersByTime(500);
    map.refuses = true;
    vi.advanceTimersByTime(100);
    expect(told).toEqual(['fail']);
    const calls = map.moveCamera.mock.calls.length;
    vi.advanceTimersByTime(1_000);
    expect(map.moveCamera.mock.calls).toHaveLength(calls);
  });
});

describe('in the app', () => {
  afterEach(() => {
    unmountApp();
    map.div.remove();
  });

  function answer(): PlanTurnResponse {
    const plans = mappedAlternatives();
    const encodedPolyline = encode(LEGS.flat());
    const waypoints = PLACES.map((place, i) => ({
      kind: i === 0 ? ('origin' as const) : i === 3 ? ('destination' as const) : ('stop' as const),
      ...place,
    }));
    const place = <T extends { route: typeof plans.route }>(variant: T): T => ({
      ...variant,
      route: { ...variant.route, encodedPolyline, waypoints },
    });
    return { ...place(plans), alternatives: plans.alternatives.map(place) };
  }
  async function start() {
    const api = planningApi(answer());
    mountApp();
    document.querySelector('[data-map]')?.append(map.div);
    await pickStart();
    expect(hasButton('Preview route')).toBe(false);
    await plan('Avalon Mall with a gas stop and a coffee');
    await pass(300); // the panel is new, and the map has been fitted beside it
    return api;
  }
  /** The code of the camera is loaded with the press, outside of the fake time. */
  async function preview() {
    await press('Preview route');
    await act(() => vi.dynamicImportSettled());
    await pass();
  }
  const flying = () => hasButton('Skip preview');
  /** To the pause at the first stop: a drive takes at least 0.3 / 3 of the time on the road. */
  async function untilPlace(when: string) {
    for (let i = 0; i < 60 && !card()?.[0]?.startsWith(when); i++) await pass(100);
    expect(card()?.[0]).toContain(when);
  }
  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
  /** The card that is not on its way out. */
  const card = () => {
    const box = document.querySelector('.wf-place-card:not(.wf-leaving) .wf-place-card-text');
    return (
      box &&
      [...box.children].map((line) => line.textContent.replace('Place name from Google: ', ''))
    );
  };
  const cards = () => all('.wf-place-card, .wf-callout').length;
  const bar = () => ({
    title: document.querySelector('.wf-preview-title')?.textContent,
    dots: all('.wf-preview-dot').map((dot) => dot.textContent.replaceAll('\u00a0', ' ')),
    current: document.querySelector('.wf-preview-dot[aria-current=step]')?.textContent,
  });
  const panel = () => document.querySelector<HTMLElement>('main');
  const heard = () => document.querySelector('#wf-announce')?.textContent;

  it('never starts by itself, and ends by itself with the view from before', async () => {
    const api = await start();
    // Photos are asked for with the start, with a session. Not /dev/fault: that is the development bar.
    const asked = () =>
      api.calls.filter(({ path }) => /^\/api\/(?!v1\/me$|.*\/photo\/)/.test(path)).length;
    const calls = asked();
    await pass(20_000);
    expect(map.moveCamera).not.toHaveBeenCalled();
    await preview();
    expect(flying()).toBe(true);
    expect(hasButton('Preview route')).toBe(false);
    await pass(3_000);
    expect(map.now().tilt).toBeGreaterThan(30);
    await pass(FLIGHT_MS - 2_900);
    expect(flying()).toBe(false);
    expect(hasButton('Preview route')).toBe(true);
    expect(map.now()).toEqual(BEFORE);
    expect(cards()).toBe(0);
    expect(asked()).toBe(calls);
    // And again.
    await preview();
    await pass(3_000);
    expect(map.now()).not.toEqual(BEFORE);
  });

  it('shows each place in the order of the trip, one card at a time, and the bar follows', async () => {
    await start();
    await preview();
    expect(cards()).toBe(0);
    const dots = [
      'Start',
      expect.stringMatching(/^Iceberg Fuels · 3:34$/),
      expect.stringMatching(/^Kittiwake Coffee · 3:44$/),
      expect.stringMatching(/^Avalon Mall · 3:56$/),
    ];
    expect(bar()).toEqual({ title: 'Previewing your route · 1 of 4', dots, current: 'Start' });
    expect(all('.wf-preview-dot').map(({ style }) => parseFloat(style.left).toFixed(1))).toEqual([
      '0.0',
      '33.3',
      '66.7',
      '100.0',
    ]);
    const places = [
      ['Stop 1 · 3:34', 'Iceberg Fuels', PLACES[1]],
      ['Stop 2 · 3:44', 'Kittiwake Coffee', PLACES[2]],
      ['Destination · Arrive 3:56 PM NT', 'Avalon Mall', PLACES[3]],
    ] as const;
    for (const [i, [when, name, place]] of places.entries()) {
      await untilPlace(when);
      expect(card()?.[1]).toBe(name);
      expect(cards()).toBe(1);
      expect(near(map.now().center, place)).toBe(true);
      expect(bar().title).toBe(`Previewing your route · ${i + 2} of 4`);
      expect(bar().current).toContain(name);
      const line = document.querySelector<HTMLElement>('.wf-preview-line > span');
      expect(parseFloat(line?.style.transform.slice(7) ?? '')).toBeCloseTo((i + 1) / 3);
    }
    expect(map.panBy).not.toHaveBeenCalled();
  });

  it('puts the panel out of reach, and leaves only the way back and the bar', async () => {
    await start();
    expect(panel()?.hasAttribute('inert')).toBe(false);
    expect(lines().length).toBeGreaterThan(1);
    await preview();
    expect(panel()?.hasAttribute('inert')).toBe(true);
    expect(document.querySelector('.wf-shell')?.className).toContain('wf-shell--preview');
    const reachable = all('button, a[href], [tabindex="0"]').filter((e) => !e.closest('[inert]'));
    // The marks of the stops stay on the map, and touching the map ends the preview.
    expect(
      reachable
        .filter((e) => !e.closest('[data-map] [data-clickable]') && !e.matches('[data-clickable]'))
        .map((e) => e.textContent),
    ).toEqual([expect.stringMatching(/^Back to plan · Avalon Mall$/), 'Skip preview']);
    // Only the chosen route, wider, and no times on the map.
    expect(lines().map(({ dataset }) => dataset.weight)).toEqual(['11']);
    expect(bubbles()).toEqual([]);
    await press('Skip preview');
    expect(panel()?.hasAttribute('inert')).toBe(false);
    expect(lines().length).toBeGreaterThan(1);
    expect(bubbles().length).toBeGreaterThan(0);
  });

  it('says when it starts and ends, and moves the focus there and back', async () => {
    await start();
    // Outside of the panel, which is silent for so long.
    expect(document.querySelector('#wf-announce')?.closest('main')).toBeNull();
    await preview();
    expect(document.activeElement?.textContent).toBe('Skip preview');
    expect(heard()).toBe('Preview started');
    await untilPlace('Stop 2');
    expect(heard()).toBe('Preview started');
    await pass(FLIGHT_MS);
    expect(heard()).toBe('Preview ended');
    expect(document.activeElement?.textContent).toBe('Preview route');
  });

  it('keeps the plan and the place in what scrolls', async () => {
    await start();
    act(() => bubbles()[1]?.click());
    await pass(300);
    const chosen = () => document.querySelector('[role=radio][aria-checked=true]');
    const [plan, body] = [chosen(), document.querySelector('.wf-planning-body')];
    if (body) body.scrollTop = 120;
    await preview();
    await pass(2_500);
    await press('Skip preview');
    expect(chosen()).toBe(plan);
    expect(document.querySelector('.wf-planning-body')).toBe(body);
    expect(body?.scrollTop).toBe(120);
  });

  it('starts from Review too, and leads back there', async () => {
    const api = await start();
    await press('Review trip');
    await preview();
    await untilPlace('Stop 1');
    act(() => document.querySelector<HTMLElement>('.wf-preview-back')?.click());
    expect(flying()).toBe(false);
    expect(map.now()).toEqual(BEFORE);
    expect(hasButton('Confirm and start')).toBe(true);
    expect(document.activeElement?.textContent).toBe('Preview route');
    expect(api.sent('/confirm')).toEqual([]);
    // Not after the trip is saved.
    await press('Save for later');
    await pass(300);
    expect(document.body.textContent).toContain('Trip saved');
    expect(hasButton('Preview route')).toBe(false);
  });

  const on = (event: Event) => () => void act(() => map.div.dispatchEvent(event));
  const bubble = { bubbles: true };
  it.each<[string, () => unknown]>([
    ['Skip preview', () => press('Skip preview')],
    ['the way back', () => act(() => all('.wf-preview-back')[0]?.click())],
    ['a click or a drag on the map, from the press on', on(new MouseEvent('pointerdown', bubble))],
    ['zooming the map', on(new WheelEvent('wheel', bubble))],
    ['a key on the map', on(new KeyboardEvent('keydown', { key: 'ArrowUp', ...bubble }))],
    [
      'Escape',
      () => act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))),
    ],
    ['a stop on the map', () => act(() => marker('Stop 2').click())],
    ['Review', () => press('Review trip')],
    ['History', () => press('History')],
    ['a new request', () => press('Edit')],
    ['closing the page', () => unmountApp()],
  ])('ends at once with %s', async (_, end) => {
    await start();
    await preview();
    await untilPlace('Stop 1');
    expect(map.now()).not.toEqual(BEFORE);
    await end();
    expect(map.now()).toEqual(BEFORE);
    expect(flying()).toBe(false);
    const moves = map.moves.length;
    if (_ !== 'closing the page') await pass(FLIGHT_MS);
    expect(map.moves).toHaveLength(moves);
    expect(document.querySelector('.wf-preview-stage')).toBeNull();
  });

  it('gives the view back before Google sees the press, so that a drag begins there', async () => {
    await start();
    await preview();
    await pass(2_500);
    let seen: Camera | null = null;
    // Google listens on elements inside the map.
    const google = map.div.appendChild(document.createElement('div'));
    google.addEventListener('pointerdown', () => (seen = map.now()));
    act(() => void google.dispatchEvent(new MouseEvent('pointerdown', bubble)));
    expect(seen).toEqual(BEFORE);
  });

  it('does not start when it was ended while its code was on the way', async () => {
    await start();
    act(() => {
      [...document.querySelectorAll('button')]
        .find((b) => b.textContent === 'Preview route')
        ?.click();
    });
    on(new MouseEvent('pointerdown', bubble))();
    await act(() => vi.dynamicImportSettled());
    await pass(3_000);
    expect(map.moveCamera).not.toHaveBeenCalled();
  });

  it('is there on Review, gone in History, and back with the plans, not flying', async () => {
    await start();
    await preview();
    await press('Review trip');
    expect([hasButton('Preview route'), flying()]).toEqual([true, false]);
    await press('Back to plans');
    expect(hasButton('Preview route')).toBe(true);
    await preview();
    await press('History');
    expect(hasButton('Preview route')).toBe(false);
    await press('Back to planning');
    expect(hasButton('Preview route')).toBe(true);
  });

  it('ends when the size of the map changes, and the routes are fitted again', async () => {
    await start();
    await preview();
    await pass(2_500);
    map.fitBounds.mockClear();
    const order = map.moveCamera.mock.calls.length;
    frame.set({ window: 1200, map: { width: 1200, height: 799 }, panelRight: 416 });
    await pass(300);
    expect(flying()).toBe(false);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    expect(map.moveCamera.mock.calls.length).toBeGreaterThan(order);
    expect(map.fitBounds.mock.invocationCallOrder[0]).toBeGreaterThan(
      map.moveCamera.mock.invocationCallOrder.at(-1) ?? 0,
    );
  });

  it('closes an open callout first: two cards never show', async () => {
    await start();
    act(() => marker('Stop 2').click());
    expect(cards()).toBe(1);
    await preview();
    expect(cards()).toBe(0);
  });

  it('is offered on a tablet too, because the panel goes away', async () => {
    await start();
    await preview();
    await pass(2_500);
    frame.set({ window: 800, map: { width: 800, height: 1000 }, panelRight: 372 });
    await pass(300);
    // The size has changed, so it ended.
    expect([hasButton('Preview route'), flying()]).toEqual([true, false]);
    expect(map.now()).toEqual(BEFORE);
    await preview();
    expect(flying()).toBe(true);
  });

  it('has no button under reduced motion', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    await start();
    expect(hasButton('Preview route')).toBe(false);
  });

  it('has no button on a map that is not a vector map, or not yet', async () => {
    map.kind = 'UNINITIALIZED';
    await start();
    expect(hasButton('Preview route')).toBe(false);
    map.kind = 'VECTOR';
    map.say('renderingtype_changed');
    expect(hasButton('Preview route')).toBe(true);
    await preview();
    await pass(2_500);
    map.kind = 'RASTER';
    map.say('renderingtype_changed');
    expect(hasButton('Preview route') || flying()).toBe(false);
    expect(map.now()).toEqual(BEFORE);
    // It does not go on by itself.
    map.kind = 'VECTOR';
    map.say('renderingtype_changed');
    expect(hasButton('Preview route')).toBe(true);
  });

  it('takes the button away when the map refuses a move, and the plans stay', async () => {
    await start();
    map.refuses = true;
    await preview();
    await pass(100);
    expect(hasButton('Preview route') || flying()).toBe(false);
    expect(document.querySelector('.map-unavailable')).toBeNull();
    expect(hasButton('Review trip')).toBe(true);
    act(() => bubbles()[1]?.click());
    expect(hasButton('Preview route')).toBe(false);
  });
});

it("keeps the button at the top of the map, away from Google's logo and attribution", () => {
  const button = rule(css('styles/planning.css'), '.wf-map-button');
  expect(button).toContain('top: var(--wf-space-3)');
  expect(button).not.toContain('bottom');
});
